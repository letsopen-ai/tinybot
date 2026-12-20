//! Direct child-process execution with bounded tail capture and whole-tree
//! termination on timeout, cancel, disconnect and future drop.
//!
//! Unix children run in their own session/process group (`setsid`), so
//! `kill(-pgid, SIGKILL)` reaches grandchildren. On macOS they are started with
//! `posix_spawn` and Darwin's `POSIX_SPAWN_SETSID`, never a fork from the
//! multi-threaded app. Windows children are assigned to a Job Object with
//! `JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE`. The killing guard lives in the future
//! itself, so dropping or aborting the future cleans up without waiting for
//! another poll.

use std::ffi::OsString;
use std::io;
use std::path::PathBuf;
#[cfg(not(target_os = "macos"))]
use std::process::Stdio;
use std::time::Duration;

#[cfg(target_os = "macos")]
use super::macos_spawn::{self, Child};
use tokio::io::{AsyncRead, AsyncReadExt, AsyncWriteExt};
#[cfg(not(target_os = "macos"))]
use tokio::process::{Child, Command};
use tokio::task::JoinHandle;

use crate::executor::CancelToken;

/// Per-stream output cap (v7 §6.5: truncate text to 64 KiB).
pub const DEFAULT_MAX_OUTPUT_BYTES: usize = 64 * 1024;

#[derive(Debug, Clone, Default)]
pub struct Tail {
    pub text: String,
    pub total_bytes: u64,
    pub truncated: bool,
}

impl Tail {
    /// Renders the kept tail with a clear marker when bytes were dropped.
    pub fn rendered(&self) -> String {
        if self.truncated {
            format!(
                "[truncated: showing last {} of {} bytes]\n{}",
                self.text.len(),
                self.total_bytes,
                self.text
            )
        } else {
            self.text.clone()
        }
    }
}

#[derive(Debug, Default)]
struct TailCapture {
    bytes: Vec<u8>,
    total_bytes: u64,
}

pub struct ProcessSpec {
    pub program: PathBuf,
    pub args: Vec<String>,
    pub cwd: PathBuf,
    pub path_env: OsString,
    pub stdin_data: Option<Vec<u8>>,
    pub timeout: Duration,
    pub max_output: usize,
}

#[derive(Debug)]
pub enum ProcessOutcome {
    Exited {
        exit_code: Option<i32>,
        stdout: Tail,
        stderr: Tail,
    },
    TimedOut,
    Cancelled,
}

#[derive(Debug)]
pub enum ProcessError {
    Spawn { source: io::Error },
}

/// Runs one program directly (never through a shell), capturing the end of
/// stdout and stderr up to `max_output` bytes per stream.
pub async fn run_process(
    spec: ProcessSpec,
    cancel: &CancelToken,
) -> Result<ProcessOutcome, ProcessError> {
    let child = spawn_child(&spec).map_err(|source| ProcessError::Spawn { source })?;
    let mut guard = ProcessGuard::new(child).map_err(|source| ProcessError::Spawn { source })?;

    let cap = spec.max_output.max(1);
    let stdin_pipe = guard.child_mut().stdin.take();
    let stdout_pipe = guard.child_mut().stdout.take();
    let stderr_pipe = guard.child_mut().stderr.take();

    let stdout_task = tokio::spawn(read_tail(stdout_pipe, cap));
    let stderr_task = tokio::spawn(read_tail(stderr_pipe, cap));
    let stdin_task = match (stdin_pipe, spec.stdin_data) {
        (Some(mut pipe), Some(data)) => Some(tokio::spawn(async move {
            let _ = pipe.write_all(&data).await;
            let _ = pipe.shutdown().await;
        })),
        _ => None,
    };

    enum WaitResult {
        Exited(io::Result<std::process::ExitStatus>),
        TimedOut,
        Cancelled,
    }

    let sleep = tokio::time::sleep(spec.timeout);
    tokio::pin!(sleep);

    let wait_result = tokio::select! {
        status = guard.child_mut().wait() => WaitResult::Exited(status),
        _ = &mut sleep => WaitResult::TimedOut,
        _ = cancel.cancelled() => WaitResult::Cancelled,
    };

    match &wait_result {
        WaitResult::Exited(_) => {
            // Even after a normal exit, make sure no background descendant
            // outlives the call.
            guard.kill_tree();
        }
        WaitResult::TimedOut | WaitResult::Cancelled => {
            guard.kill_tree();
            let _ = tokio::time::timeout(Duration::from_secs(2), guard.child_mut().wait()).await;
            guard.kill_tree();
        }
    }

    if let Some(mut stdin_task) = stdin_task {
        stdin_task.abort();
        let _ = (&mut stdin_task).await;
    }

    let stdout = finalize_tail(stdout_task, cap).await;
    let stderr = finalize_tail(stderr_task, cap).await;

    Ok(match wait_result {
        WaitResult::Exited(Ok(status)) => ProcessOutcome::Exited {
            exit_code: status.code(),
            stdout,
            stderr,
        },
        WaitResult::Exited(Err(_)) => ProcessOutcome::Exited {
            exit_code: None,
            stdout,
            stderr,
        },
        WaitResult::TimedOut => ProcessOutcome::TimedOut,
        WaitResult::Cancelled => ProcessOutcome::Cancelled,
    })
}

#[cfg(target_os = "macos")]
fn spawn_child(spec: &ProcessSpec) -> io::Result<Child> {
    let spawned = macos_spawn::spawn_setsid(
        spec.program.as_os_str(),
        &spec.args,
        Some(&spec.cwd),
        Some(&spec.path_env),
        if spec.stdin_data.is_some() {
            macos_spawn::ChildStdio::Piped
        } else {
            macos_spawn::ChildStdio::Null
        },
        macos_spawn::ChildStdio::Piped,
        macos_spawn::ChildStdio::Piped,
    )?;
    Child::from_spawned(spawned)
}

#[cfg(not(target_os = "macos"))]
fn spawn_child(spec: &ProcessSpec) -> io::Result<Child> {
    let mut command = Command::new(&spec.program);
    command
        .args(&spec.args)
        .current_dir(&spec.cwd)
        .stdin(if spec.stdin_data.is_some() {
            Stdio::piped()
        } else {
            Stdio::null()
        })
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .env("PATH", &spec.path_env)
        .kill_on_drop(false);

    #[cfg(unix)]
    {
        use std::os::unix::process::CommandExt;
        // SAFETY: `setsid` is async-signal-safe and only mutates the child.
        unsafe {
            command.pre_exec(|| {
                if libc::setsid() == -1 {
                    return Err(io::Error::last_os_error());
                }
                Ok(())
            });
        }
    }

    command.spawn()
}

/// Converts a byte slice into a UTF-8-safe tail no longer than `cap` bytes,
/// dropping leading bytes when needed. Used for agent final-message files too.
pub fn tail_from_bytes(bytes: &[u8], cap: usize) -> Tail {
    let cap = cap.max(1);
    let total = bytes.len() as u64;
    let truncated = bytes.len() > cap;
    let slice = if truncated {
        &bytes[bytes.len() - cap..]
    } else {
        bytes
    };
    let mut capture = TailCapture {
        bytes: slice.to_vec(),
        total_bytes: total,
    };
    capture_to_tail(&mut capture, cap)
}

async fn finalize_tail(mut handle: JoinHandle<TailCapture>, cap: usize) -> Tail {
    let mut capture = match tokio::time::timeout(Duration::from_secs(2), &mut handle).await {
        Ok(Ok(capture)) => capture,
        Ok(Err(_)) => TailCapture::default(),
        Err(_) => {
            handle.abort();
            TailCapture::default()
        }
    };
    capture_to_tail(&mut capture, cap)
}

fn capture_to_tail(capture: &mut TailCapture, cap: usize) -> Tail {
    if capture.bytes.len() > cap {
        let excess = capture.bytes.len() - cap;
        capture.bytes.drain(..excess);
    }
    let dropped_tail = capture.total_bytes > capture.bytes.len() as u64;
    let mut text = String::from_utf8_lossy(&capture.bytes).into_owned();

    // A tail cut in the middle of a multi-byte UTF-8 sequence starts with
    // replacement characters; drop one if our cut caused it.
    if dropped_tail
        && !capture.bytes.is_empty()
        && (capture.bytes[0] & 0xC0) == 0x80
        && let Some(rest) = text.strip_prefix('\u{FFFD}')
    {
        text = rest.to_string();
    }

    if text.len() > cap {
        let mut start = text.len() - cap;
        while start < text.len() && !text.is_char_boundary(start) {
            start += 1;
        }
        text.drain(..start);
    }

    Tail {
        text,
        total_bytes: capture.total_bytes,
        truncated: dropped_tail,
    }
}

async fn read_tail<R>(reader: Option<R>, cap: usize) -> TailCapture
where
    R: AsyncRead + Unpin,
{
    let Some(mut reader) = reader else {
        return TailCapture::default();
    };
    let mut capture = TailCapture {
        bytes: Vec::with_capacity(cap.min(8192)),
        total_bytes: 0,
    };
    let mut buf = [0u8; 8192];
    let soft_limit = cap.saturating_mul(2).max(cap.saturating_add(8192));
    loop {
        match reader.read(&mut buf).await {
            Ok(0) => break,
            Ok(n) => {
                capture.total_bytes = capture.total_bytes.saturating_add(n as u64);
                capture.bytes.extend_from_slice(&buf[..n]);
                if capture.bytes.len() > soft_limit {
                    let excess = capture.bytes.len() - cap;
                    capture.bytes.drain(..excess);
                }
            }
            Err(err) if err.kind() == io::ErrorKind::Interrupted => continue,
            Err(_) => break,
        }
    }
    capture
}

struct ProcessGuard {
    child: Option<Child>,
    tree: ProcessTree,
}

impl ProcessGuard {
    fn new(mut child: Child) -> io::Result<Self> {
        match ProcessTree::attach(&child) {
            Ok(tree) => Ok(Self {
                child: Some(child),
                tree,
            }),
            Err(err) => {
                let _ = child.start_kill();
                Err(err)
            }
        }
    }

    fn child_mut(&mut self) -> &mut Child {
        self.child.as_mut().expect("child is present until drop")
    }

    fn kill_tree(&mut self) {
        self.tree.kill();
    }
}

impl Drop for ProcessGuard {
    fn drop(&mut self) {
        self.tree.kill();
        if let Some(mut child) = self.child.take() {
            let _ = child.start_kill();
        }
    }
}

#[cfg(unix)]
struct ProcessTree {
    pgid: Option<u32>,
}

#[cfg(unix)]
impl ProcessTree {
    fn attach(child: &Child) -> io::Result<Self> {
        Ok(Self { pgid: child.id() })
    }

    fn kill(&mut self) {
        if let Some(pgid) = self.pgid.take()
            && pgid > 0
        {
            let pid = pgid as libc::pid_t;
            // SAFETY: signals are sent only to the process group created for
            // this child. The group kill already covers the child itself.
            unsafe {
                let _ = libc::kill(-pid, libc::SIGKILL);
            }
        }
    }
}

#[cfg(windows)]
struct ProcessTree {
    job: Option<isize>,
}

#[cfg(windows)]
impl ProcessTree {
    fn attach(child: &Child) -> io::Result<Self> {
        use core::ffi::c_void;
        use std::mem::size_of;
        use windows_sys::Win32::Foundation::CloseHandle;
        use windows_sys::Win32::System::JobObjects::{
            AssignProcessToJobObject, CreateJobObjectW, JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE,
            JOBOBJECT_EXTENDED_LIMIT_INFORMATION, JobObjectExtendedLimitInformation,
            SetInformationJobObject,
        };

        let process_handle = child
            .raw_handle()
            .ok_or_else(|| io::Error::other("child has no raw process handle"))?;

        // SAFETY: Win32 calls use null attributes/name and a valid child handle.
        unsafe {
            let job = CreateJobObjectW(std::ptr::null(), std::ptr::null());
            if job.is_null() {
                return Err(io::Error::last_os_error());
            }
            let mut info: JOBOBJECT_EXTENDED_LIMIT_INFORMATION = std::mem::zeroed();
            info.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
            if SetInformationJobObject(
                job,
                JobObjectExtendedLimitInformation,
                &info as *const _ as *const c_void,
                size_of::<JOBOBJECT_EXTENDED_LIMIT_INFORMATION>() as u32,
            ) == 0
            {
                let err = io::Error::last_os_error();
                CloseHandle(job);
                return Err(err);
            }
            if AssignProcessToJobObject(job, process_handle) == 0 {
                let err = io::Error::last_os_error();
                CloseHandle(job);
                return Err(err);
            }
            Ok(Self {
                job: Some(job as isize),
            })
        }
    }

    fn kill(&mut self) {
        use core::ffi::c_void;
        use windows_sys::Win32::Foundation::CloseHandle;
        use windows_sys::Win32::System::JobObjects::TerminateJobObject;

        if let Some(job) = self.job.take() {
            let handle = job as *mut c_void;
            // SAFETY: `handle` is a live Job Object owned by this guard.
            unsafe {
                let _ = TerminateJobObject(handle, 1);
                let _ = CloseHandle(handle);
            }
        }
    }
}

#[cfg(all(not(unix), not(windows)))]
struct ProcessTree;

#[cfg(all(not(unix), not(windows)))]
impl ProcessTree {
    fn attach(_child: &Child) -> io::Result<Self> {
        Ok(Self)
    }

    fn kill(&mut self) {}
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::Instant;

    fn grandchild_script(dir: &std::path::Path, pid_file: &std::path::Path) -> PathBuf {
        let script = dir.join("spawn-grandchild.sh");
        let body = format!(
            "#!/bin/sh\nsleep 60 &\necho $! > '{}'\nwait\n",
            pid_file.display()
        );
        std::fs::write(&script, body).expect("write script");
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            std::fs::set_permissions(&script, std::fs::Permissions::from_mode(0o755))
                .expect("chmod script");
        }
        script
    }

    #[cfg(unix)]
    fn pid_alive(pid: i32) -> bool {
        // SAFETY: signal 0 only probes existence.
        let rc = unsafe { libc::kill(pid, 0) };
        if rc == 0 {
            return true;
        }
        io::Error::last_os_error().raw_os_error() != Some(libc::ESRCH)
    }

    #[cfg(unix)]
    async fn wait_for_file(path: &std::path::Path) -> i32 {
        let deadline = Instant::now() + Duration::from_secs(5);
        while Instant::now() < deadline {
            if let Ok(raw) = std::fs::read_to_string(path)
                && let Ok(pid) = raw.trim().parse::<i32>()
            {
                return pid;
            }
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
        panic!("pid file was not written");
    }

    #[cfg(unix)]
    fn wait_dead(pid: i32) {
        let deadline = Instant::now() + Duration::from_secs(5);
        while Instant::now() < deadline {
            if !pid_alive(pid) {
                return;
            }
            std::thread::sleep(Duration::from_millis(20));
        }
        panic!("process {pid} is still alive");
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn timeout_kills_grandchild_process_tree() {
        let dir = tempfile::tempdir().expect("tempdir");
        let pid_file = dir.path().join("grandchild.pid");
        let script = grandchild_script(dir.path(), &pid_file);
        let spec = ProcessSpec {
            program: script,
            args: Vec::new(),
            cwd: dir.path().to_path_buf(),
            path_env: std::env::var_os("PATH").unwrap_or_default(),
            stdin_data: None,
            timeout: Duration::from_secs(5),
            max_output: 4096,
        };
        let cancel = CancelToken::new();
        let started = Instant::now();
        let outcome = run_process(spec, &cancel).await.expect("spawn");
        assert!(matches!(outcome, ProcessOutcome::TimedOut));
        assert!(started.elapsed() < Duration::from_secs(15));
        let pid = wait_for_file(&pid_file).await;
        wait_dead(pid);
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn cancel_and_abort_kill_grandchild_process_tree() {
        for abort in [false, true] {
            let dir = tempfile::tempdir().expect("tempdir");
            let pid_file = dir.path().join("grandchild.pid");
            let script = grandchild_script(dir.path(), &pid_file);
            let spec = ProcessSpec {
                program: script,
                args: Vec::new(),
                cwd: dir.path().to_path_buf(),
                path_env: std::env::var_os("PATH").unwrap_or_default(),
                stdin_data: None,
                timeout: Duration::from_secs(30),
                max_output: 4096,
            };
            let cancel = CancelToken::new();
            if abort {
                let handle = tokio::spawn(async move {
                    let _ = run_process(spec, &CancelToken::new()).await;
                });
                let pid = wait_for_file(&pid_file).await;
                handle.abort();
                let _ = handle.await;
                wait_dead(pid);
            } else {
                let cancel_for_task = cancel.clone();
                let handle = tokio::spawn(async move {
                    let _ = run_process(spec, &cancel_for_task).await;
                });
                let pid = wait_for_file(&pid_file).await;
                cancel.cancel();
                let _ = handle.await;
                wait_dead(pid);
            }
        }
    }
    #[cfg(target_os = "macos")]
    #[tokio::test]
    async fn process_spawn_does_not_fork_on_macos() {
        crate::executors::fork_probe::run_probe("atfork_probe_process", "process");
    }

    #[cfg(target_os = "macos")]
    #[tokio::test]
    async fn atfork_probe_process() {
        let Some(case) = crate::executors::fork_probe::probe_case("TINYBOTS_FORK_PROBE") else {
            return;
        };
        assert_eq!(case, "process");
        let dir = tempfile::tempdir().expect("tempdir");
        let marker = dir.path().join("fork-marker");
        let marker_file = std::fs::File::create(&marker).expect("create marker");
        crate::executors::fork_probe::register(&marker_file);

        let cwd = dir.path().join("work");
        std::fs::create_dir_all(&cwd).expect("create cwd");
        let script = dir.path().join("probe.sh");
        std::fs::write(
            &script,
            "#!/bin/sh\n\
             printf 'PROGRAM_OK\\n'\n\
             printf 'CWD=%s\\n' \"$PWD\"\n\
             printf 'PATH=%s\\n' \"$PATH\"\n\
             printf 'ARG=%s\\n' \"$1\"\n\
             IFS= read -r line\n\
             printf 'STDIN=%s\\n' \"$line\"\n",
        )
        .expect("write probe script");
        {
            use std::os::unix::fs::PermissionsExt;
            std::fs::set_permissions(&script, std::fs::Permissions::from_mode(0o755))
                .expect("chmod probe script");
        }
        let expected_cwd = std::fs::canonicalize(&cwd).expect("canonical cwd");
        let path_env = OsString::from("/tinybots/custom/path:/usr/bin:/bin");
        let spec = ProcessSpec {
            program: script,
            args: vec!["probe-arg".to_string()],
            cwd: cwd.clone(),
            path_env: path_env.clone(),
            stdin_data: Some(b"probe-stdin\n".to_vec()),
            timeout: Duration::from_secs(5),
            max_output: 4096,
        };
        let outcome = run_process(spec, &CancelToken::new()).await.expect("spawn");
        match outcome {
            ProcessOutcome::Exited {
                exit_code,
                stdout,
                stderr,
            } => {
                assert_eq!(exit_code, Some(0), "stderr: {}", stderr.text);
                assert!(stdout.text.contains("PROGRAM_OK"), "{}", stdout.text);
                assert!(
                    stdout
                        .text
                        .contains(&format!("CWD={}", expected_cwd.display())),
                    "{}",
                    stdout.text
                );
                assert!(
                    stdout
                        .text
                        .contains(&format!("PATH={}", path_env.to_string_lossy())),
                    "{}",
                    stdout.text
                );
                assert!(stdout.text.contains("ARG=probe-arg"), "{}", stdout.text);
                assert!(stdout.text.contains("STDIN=probe-stdin"), "{}", stdout.text);
            }
            other => panic!("unexpected outcome: {other:?}"),
        }
        drop(marker_file);
        crate::executors::fork_probe::assert_no_fork(&marker).expect("read marker");
    }
    #[cfg(target_os = "macos")]
    #[tokio::test]
    async fn process_spawn_runs_script_without_shebang_on_macos() {
        let dir = tempfile::tempdir().expect("tempdir");
        let script = dir.path().join("no-shebang.sh");
        std::fs::write(&script, "printf 'NO_SHEBANG_OK\\n'\n").expect("write script");
        {
            use std::os::unix::fs::PermissionsExt;
            std::fs::set_permissions(&script, std::fs::Permissions::from_mode(0o755))
                .expect("chmod script");
        }
        let spec = ProcessSpec {
            program: script,
            args: Vec::new(),
            cwd: dir.path().to_path_buf(),
            path_env: OsString::from("/usr/bin:/bin"),
            stdin_data: None,
            timeout: Duration::from_secs(5),
            max_output: 4096,
        };
        let outcome = run_process(spec, &CancelToken::new()).await.expect("spawn");
        match outcome {
            ProcessOutcome::Exited {
                exit_code,
                stdout,
                stderr,
            } => {
                assert_eq!(exit_code, Some(0), "stderr: {}", stderr.text);
                assert!(stdout.text.contains("NO_SHEBANG_OK"), "{}", stdout.text);
            }
            other => panic!("unexpected outcome: {other:?}"),
        }
    }
}
