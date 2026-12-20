//! `run_exec`: run any command found on PATH or an absolute path directly (no
//! shell) with an optional working folder and a process-tree timeout. Denied
//! commands, arguments pointing inside denied folders, and denied words or
//! paths inside shell/env wrappers are refused before spawn.

use std::ffi::OsString;
use std::path::Path;
use std::time::Duration;

use serde_json::Value;
use tinybots_protocol::ResultStatus;

use crate::executor::{ExecutionOutcome, ExecutionRequest};
use crate::executors::path_env::ProgramResolver;
use crate::executors::process::{
    DEFAULT_MAX_OUTPUT_BYTES, ProcessError, ProcessOutcome, ProcessSpec, run_process,
};
use crate::executors::{respond, tool_error};
use crate::permissions::commands::{
    command_denied_reason, validate_command_argument, wrapper_denied_reason,
};
use crate::permissions::folders::{
    PathGuard, authorize_working_directory, looks_like_path, resolve_user_path,
};
use crate::permissions::settings::Settings;

pub async fn execute(
    request: &ExecutionRequest,
    settings: &Settings,
    home_dir: Option<&Path>,
    config_dir: Option<&Path>,
    resolver: &ProgramResolver,
) -> ExecutionOutcome {
    if !settings.commands.enabled {
        return tool_error(request, "Commands are turned off on this computer");
    }
    let cmd = match required_string(request, "cmd") {
        Ok(cmd) => cmd,
        Err(reason) => return tool_error(request, reason),
    };
    let args = match string_array(request, "args") {
        Ok(args) => args,
        Err(reason) => return tool_error(request, reason),
    };
    let cwd = match optional_cwd(request) {
        Ok(Some(cwd)) => cwd,
        Ok(None) => "~".to_string(),
        Err(reason) => return tool_error(request, reason),
    };
    if let Err(reason) = validate_command_argument(&cmd) {
        return tool_error(request, format!("command '{cmd}' is not valid: {reason}"));
    }
    for argument in &args {
        if argument.contains('\0') {
            return tool_error(request, "argument contains a NUL byte");
        }
    }

    // All filesystem checks for cwd, arguments and denied rules run on a
    // blocking worker, never on an async Tokio worker.
    let check_settings = settings.clone();
    let check_home = home_dir.map(Path::to_path_buf);
    let check_config = config_dir.map(Path::to_path_buf);
    let check_cmd = cmd.clone();
    let check_args = args.clone();
    let check_cwd = cwd.clone();
    let checked = tokio::task::spawn_blocking(
        move || -> Result<(std::path::PathBuf, PathGuard, Option<std::path::PathBuf>), String> {
            let home = check_home.as_deref();
            let config = check_config.as_deref();
            if let Some(reason) = command_denied_reason(&check_settings, home, &check_cmd, None) {
                return Err(reason);
            }
            let resolved_cwd = authorize_working_directory(&check_settings, home, &check_cwd)?;
            let guard = PathGuard::new(&check_settings, home, config);
            for argument in &check_args {
                guard.check_argument_path(home, &resolved_cwd, argument)?;
            }
            let path_target = if looks_like_path(&check_cmd) {
                Some(resolve_user_path(&check_cmd, home)?)
            } else {
                None
            };
            Ok((resolved_cwd, guard, path_target))
        },
    )
    .await;
    let (resolved_cwd, guard, path_target) = match checked {
        Ok(Ok(value)) => value,
        Ok(Err(reason)) => return tool_error(request, reason),
        Err(_) => return tool_error(request, "could not check command paths"),
    };

    let program = match path_target {
        Some(path) => path,
        None => match resolver.resolve_async(&cmd).await {
            Some(path) => path,
            None => {
                return tool_error(
                    request,
                    format!(
                        "command '{cmd}' was not found on PATH. Check that it is installed on this computer."
                    ),
                );
            }
        },
    };

    let wrapper_settings = settings.clone();
    let wrapper_home = home_dir.map(Path::to_path_buf);
    let wrapper_cmd = cmd.clone();
    let wrapper_args = args.clone();
    let wrapper_cwd = resolved_cwd.clone();
    let wrapper_program = program.clone();
    let wrapper_check = tokio::task::spawn_blocking(move || -> Result<(), String> {
        let home = wrapper_home.as_deref();
        if let Some(reason) = command_denied_reason(
            &wrapper_settings,
            home,
            &wrapper_cmd,
            Some(&wrapper_program),
        ) {
            return Err(reason);
        }
        if let Some(reason) = wrapper_denied_reason(
            &wrapper_settings,
            &guard,
            home,
            &wrapper_cwd,
            &wrapper_cmd,
            Some(&wrapper_program),
            &wrapper_args,
        ) {
            return Err(reason);
        }
        Ok(())
    })
    .await;
    match wrapper_check {
        Ok(Ok(())) => {}
        Ok(Err(reason)) => return tool_error(request, reason),
        Err(_) => return tool_error(request, "could not check command wrapper"),
    }

    let path_env = resolver.path_env();
    let timeout_min = settings.commands.timeout_min.max(1);
    let timeout = Duration::from_secs(u64::from(timeout_min) * 60);
    run_exec_with_timeout(
        request,
        &cmd,
        program,
        args,
        resolved_cwd,
        path_env,
        timeout,
        timeout_min,
    )
    .await
}

#[allow(clippy::too_many_arguments)]
async fn run_exec_with_timeout(
    request: &ExecutionRequest,
    cmd: &str,
    program: std::path::PathBuf,
    args: Vec<String>,
    cwd: std::path::PathBuf,
    path_env: OsString,
    timeout: Duration,
    timeout_min: u32,
) -> ExecutionOutcome {
    let spec = ProcessSpec {
        program,
        args,
        cwd,
        path_env,
        stdin_data: None,
        timeout,
        max_output: DEFAULT_MAX_OUTPUT_BYTES,
    };
    match run_process(spec, &request.cancel).await {
        Err(ProcessError::Spawn { source }) => {
            tool_error(request, format!("could not start '{cmd}': {source}"))
        }
        Ok(ProcessOutcome::TimedOut) => ExecutionOutcome::error(
            ResultStatus::Timeout,
            format!("command timed out after {timeout_min} minute(s) and was killed"),
        ),
        Ok(ProcessOutcome::Cancelled) => {
            ExecutionOutcome::error(ResultStatus::Cancelled, "command was cancelled and killed")
        }
        Ok(ProcessOutcome::Exited {
            exit_code,
            stdout,
            stderr,
        }) => {
            let code = exit_code
                .map(|code| code.to_string())
                .unwrap_or_else(|| "terminated by signal".to_string());
            let mut text = format!("exit_code: {code}\nstdout:\n{}", stdout.rendered());
            if !text.ends_with('\n') {
                text.push('\n');
            }
            text.push_str("stderr:\n");
            text.push_str(&stderr.rendered());
            respond(request, text, false)
        }
    }
}

fn required_string(request: &ExecutionRequest, key: &str) -> Result<String, String> {
    match request.arguments.as_ref().and_then(|args| args.get(key)) {
        Some(Value::String(value)) => Ok(value.clone()),
        Some(_) => Err(format!("argument '{key}' must be a string")),
        None => Err(format!("missing required argument '{key}'")),
    }
}

fn optional_cwd(request: &ExecutionRequest) -> Result<Option<String>, String> {
    match request.arguments.as_ref().and_then(|args| args.get("cwd")) {
        None | Some(Value::Null) => Ok(None),
        Some(Value::String(value)) => Ok(Some(value.clone())),
        Some(_) => Err("argument 'cwd' must be a string".to_string()),
    }
}

fn string_array(request: &ExecutionRequest, key: &str) -> Result<Vec<String>, String> {
    match request.arguments.as_ref().and_then(|args| args.get(key)) {
        None | Some(Value::Null) => Ok(Vec::new()),
        Some(Value::Array(items)) => {
            let mut values = Vec::with_capacity(items.len());
            for item in items {
                match item {
                    Value::String(value) => values.push(value.clone()),
                    _ => return Err(format!("argument '{key}' must be an array of strings")),
                }
            }
            Ok(values)
        }
        Some(_) => Err(format!("argument '{key}' must be an array of strings")),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::executor::ExecutionRequest;
    use crate::executors::test_request;
    use serde_json::json;
    use std::time::Instant;

    #[cfg(unix)]
    #[tokio::test]
    async fn timeout_min_execution_kills_grandchild_tree() {
        use std::os::unix::fs::PermissionsExt;

        let dir = tempfile::tempdir().expect("tempdir");
        let pid_file = dir.path().join("grandchild.pid");
        let script = dir.path().join("slow-command");
        std::fs::write(
            &script,
            format!(
                "#!/bin/sh\nsleep 60 &\necho $! > '{}'\nwait\n",
                pid_file.display()
            ),
        )
        .expect("write script");
        std::fs::set_permissions(&script, std::fs::Permissions::from_mode(0o755)).expect("chmod");
        let mut path_dirs = vec![dir.path().join("bin")];
        path_dirs.extend(std::env::split_paths(
            &std::env::var_os("PATH").unwrap_or_default(),
        ));
        let resolver =
            ProgramResolver::explicit(std::env::join_paths(path_dirs).expect("join test PATH"));
        let request: ExecutionRequest =
            test_request("run_exec", json!({"cmd": "slow", "args": [], "cwd": "~/"}));
        let timeout = Duration::from_secs(5);
        let started = Instant::now();
        let outcome = run_exec_with_timeout(
            &request,
            "slow",
            script,
            Vec::new(),
            dir.path().to_path_buf(),
            resolver.path_env(),
            timeout,
            1,
        )
        .await;
        assert!(started.elapsed() < Duration::from_secs(15));
        assert!(
            matches!(outcome.status, tinybots_protocol::ResultStatus::Timeout),
            "unexpected outcome: {outcome:?}"
        );
        let raw = std::fs::read_to_string(&pid_file).expect("pid file");
        let pid: i32 = raw.trim().parse().expect("pid");
        let deadline = Instant::now() + Duration::from_secs(5);
        let mut alive = true;
        while Instant::now() < deadline {
            let rc = unsafe { libc::kill(pid, 0) };
            if rc != 0 && std::io::Error::last_os_error().raw_os_error() == Some(libc::ESRCH) {
                alive = false;
                break;
            }
            std::thread::sleep(Duration::from_millis(20));
        }
        assert!(!alive, "grandchild survived command timeout");
    }
}
