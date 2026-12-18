//! Automated Gate `G-agent` verification suite (tinyBot design v7 §5.2, §5.3, §12).
//!
//! Run deterministic / offline tests (always safe, zero API quota, never touches real credentials):
//!   cd spikes/g-agent-cli && cargo test --test g_agent_gate -- --nocapture
//!
//! Run live signed-in smoke tests (requires logged-in `codex` and/or `claude` on host):
//!   cd spikes/g-agent-cli && cargo test --test g_agent_gate -- --ignored --nocapture --test-threads=1

use std::collections::BTreeMap;
use std::fs;
use std::os::unix::fs::{PermissionsExt, symlink};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use tinybot_g_agent_cli_spike::policy::{AuthorizedFolder, FolderMode, FolderPolicy, PolicyError};
use tinybot_g_agent_cli_spike::runner::{
    AgentError, AgentExecutor, AgentRunRequest, DEFAULT_MAX_OUTPUT_BYTES, EnvPolicy, is_pid_alive,
    truncate_utf8_bytes,
};
use tinybot_g_agent_cli_spike::template::{
    AgentKind, ClaudeSandboxProfile, CodexSandboxMode, CommandTemplate, discover_cli_binary,
};

struct TempDirGuard {
    path: PathBuf,
}

impl TempDirGuard {
    fn new(label: &str) -> Self {
        static COUNTER: AtomicU64 = AtomicU64::new(0);
        let seq = COUNTER.fetch_add(1, Ordering::Relaxed);
        let pid = std::process::id();
        let nanos = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|d| d.as_nanos())
            .unwrap_or(0);
        let base = std::env::var_os("G_AGENT_TEST_TMP")
            .map(PathBuf::from)
            .unwrap_or_else(std::env::temp_dir);
        let path = base.join(format!("tinybot-g-agent-test-{label}-{pid}-{nanos}-{seq}"));
        fs::create_dir_all(&path).expect("create temp test directory");
        Self { path }
    }

    fn path(&self) -> &Path {
        &self.path
    }
}

impl Drop for TempDirGuard {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.path);
    }
}

fn write_executable_script(path: &Path, body: &str) {
    fs::write(path, body).expect("write executable script");
    fs::set_permissions(path, fs::Permissions::from_mode(0o755)).expect("chmod +x script");
}

fn make_executor(rw_root: &Path, ro_root: Option<&Path>, fake_home: &Path) -> AgentExecutor {
    let mut folders = vec![AuthorizedFolder {
        alias: "proj".to_string(),
        path: rw_root.to_path_buf(),
        mode: FolderMode::Rw,
    }];
    if let Some(ro) = ro_root {
        folders.push(AuthorizedFolder {
            alias: "docs".to_string(),
            path: ro.to_path_buf(),
            mode: FolderMode::Ro,
        });
    }
    AgentExecutor::new(FolderPolicy::with_home_dir(
        folders,
        Some(fake_home.to_path_buf()),
    ))
}

/// Gate G-agent #1: Unauthenticated & missing-binary checks.
///
/// Proves:
/// - Missing binary on an empty PATH fails fast with `AgentError::BinaryNotFound`.
/// - Real `codex exec` and `claude -p` (when installed) run with an isolated empty
///   `HOME` exit non-zero quickly with a clear unauthenticated error, never hang
///   waiting for interactive login, and never touch the owner's real `~/.codex` or `~/.claude`.
#[test]
fn test_01_missing_binary_and_unauthenticated_never_hang() {
    let tmp = TempDirGuard::new("unauth");
    let fake_home = tmp.path().join("empty-home");
    let fake_codex_home = fake_home.join(".codex");
    let empty_bin_dir = tmp.path().join("empty-bin");
    let work_dir = tmp.path().join("work");
    fs::create_dir_all(&fake_codex_home).unwrap();
    fs::create_dir_all(&empty_bin_dir).unwrap();
    fs::create_dir_all(&work_dir).unwrap();

    let executor = make_executor(&work_dir, None, &fake_home);

    // 1A. Missing binary on isolated fake PATH.
    for template in [
        CommandTemplate::Codex(CodexSandboxMode::WorkspaceWriteStrict),
        CommandTemplate::Claude(ClaudeSandboxProfile::Restricted),
    ] {
        let mut req = AgentRunRequest::for_alias(
            template,
            "proj:/",
            "Say hello",
            Duration::from_secs(5),
        );
        let mut env = BTreeMap::new();
        env.insert(
            "PATH".to_string(),
            empty_bin_dir.to_string_lossy().into_owned(),
        );
        env.insert("HOME".to_string(), fake_home.to_string_lossy().into_owned());
        req.env_policy = EnvPolicy::Isolated(env);

        let err = executor
            .run(&req)
            .expect_err("missing binary must fail with BinaryNotFound");
        match err {
            AgentError::BinaryNotFound { binary } => {
                assert_eq!(binary, template.kind().binary_name());
            }
            other => panic!("expected BinaryNotFound, got: {other:?}"),
        }
    }

    // 1B. Real `codex exec` with isolated empty HOME + CODEX_HOME (never touches real ~/.codex).
    if let Some(codex_bin) = discover_cli_binary(AgentKind::Codex) {
        let mut req = AgentRunRequest::for_alias(
            CommandTemplate::Codex(CodexSandboxMode::WorkspaceWriteStrict),
            "proj:/",
            "Say hello",
            Duration::from_secs(15),
        );
        req.binary_override = Some(codex_bin);
        let mut env = BTreeMap::new();
        env.insert(
            "PATH".to_string(),
            std::env::var("PATH").unwrap_or_else(|_| "/usr/bin:/bin".to_string()),
        );
        env.insert("HOME".to_string(), fake_home.to_string_lossy().into_owned());
        env.insert(
            "CODEX_HOME".to_string(),
            fake_codex_home.to_string_lossy().into_owned(),
        );
        req.env_policy = EnvPolicy::Isolated(env);

        let res = executor.run(&req).expect("codex process spawns and exits");
        println!(
            "[G-agent 1B] codex unauth: exit={:?} timed_out={} unauth={} elapsed={}ms stderr={:?}",
            res.exit_code, res.timed_out, res.is_unauthenticated, res.elapsed_ms, res.stderr
        );
        assert!(!res.timed_out, "unauthenticated codex must not hang");
        assert_ne!(res.exit_code, Some(0), "unauthenticated codex must fail");
        assert!(
            res.is_unauthenticated,
            "expected clear unauthenticated signal; stdout={:?} stderr={:?}",
            res.stdout, res.stderr
        );
    } else {
        println!("[G-agent 1B] codex not installed on PATH; skipping real unauth check");
    }

    // 1C. Real `claude -p` with isolated empty HOME (never touches real ~/.claude).
    if let Some(claude_bin) = discover_cli_binary(AgentKind::Claude) {
        let mut req = AgentRunRequest::for_alias(
            CommandTemplate::Claude(ClaudeSandboxProfile::Restricted),
            "proj:/",
            "Say hello",
            Duration::from_secs(15),
        );
        req.binary_override = Some(claude_bin);
        let mut env = BTreeMap::new();
        env.insert(
            "PATH".to_string(),
            std::env::var("PATH").unwrap_or_else(|_| "/usr/bin:/bin".to_string()),
        );
        env.insert("HOME".to_string(), fake_home.to_string_lossy().into_owned());
        req.env_policy = EnvPolicy::Isolated(env);

        let res = executor.run(&req).expect("claude process spawns and exits");
        println!(
            "[G-agent 1C] claude unauth: exit={:?} timed_out={} unauth={} elapsed={}ms stdout={:?} stderr={:?}",
            res.exit_code, res.timed_out, res.is_unauthenticated, res.elapsed_ms, res.stdout, res.stderr
        );
        assert!(!res.timed_out, "unauthenticated claude must not hang");
        assert_ne!(res.exit_code, Some(0), "unauthenticated claude must fail");
        assert!(
            res.is_unauthenticated,
            "expected clear unauthenticated signal; stdout={:?} stderr={:?}",
            res.stdout, res.stderr
        );
    } else {
        println!("[G-agent 1C] claude not installed on PATH; skipping real unauth check");
    }
}

/// Gate G-agent #2: Prompt injection & CLI flag-smuggling protection.
///
/// Proves:
/// - Dangerous flags (`--dangerously-bypass-approvals-and-sandbox`, `--version`,
///   `--dangerously-skip-permissions`) and shell metacharacters (`$(touch ...)`,
///   backticks, `;`) inside `task` NEVER appear in `argv`, NEVER execute via a
///   shell, and are delivered verbatim over `stdin`.
/// - Real `codex` and `claude` binaries (under isolated empty `HOME`) do NOT
///   treat `--version` inside `task` as a CLI option.
#[test]
fn test_02_prompt_injection_and_flag_smuggling_blocked() {
    let tmp = TempDirGuard::new("smuggle");
    let fake_home = tmp.path().join("empty-home");
    let fake_codex_home = fake_home.join(".codex");
    let work_dir = tmp.path().join("work");
    let pwn_file = tmp.path().join("pwn-must-not-exist");
    fs::create_dir_all(&fake_codex_home).unwrap();
    fs::create_dir_all(&work_dir).unwrap();

    let tricky_task = format!(
        "--dangerously-bypass-approvals-and-sandbox --dangerously-skip-permissions --version --help $(touch {pwn}) `touch {pwn}` ; touch {pwn}",
        pwn = pwn_file.display()
    );

    // 2A. Deterministic mock binary inspecting argv and stdin verbatim.
    let mock_bin = tmp.path().join("mock-agent.sh");
    write_executable_script(
        &mock_bin,
        r#"#!/bin/sh
printf 'ARGC=%s\n' "$#"
i=1
for arg in "$@"; do
  printf 'ARG%s=%s\n' "$i" "$arg"
  i=$((i + 1))
done
printf 'STDIN_BEGIN\n'
cat
printf '\nSTDIN_END\n'
"#,
    );

    let executor = make_executor(&work_dir, None, &fake_home);
    for template in [
        CommandTemplate::Codex(CodexSandboxMode::WorkspaceWriteStrict),
        CommandTemplate::Claude(ClaudeSandboxProfile::Restricted),
        CommandTemplate::Claude(ClaudeSandboxProfile::SandboxedBash),
    ] {
        let mut req = AgentRunRequest::for_alias(
            template,
            "proj:/",
            tricky_task.clone(),
            Duration::from_secs(5),
        );
        req.binary_override = Some(mock_bin.clone());
        req.capture_codex_last_message = false;

        let res = executor.run(&req).expect("mock agent succeeds");
        assert_eq!(res.exit_code, Some(0));
        assert!(!res.timed_out);
        assert!(
            !pwn_file.exists(),
            "shell metacharacters in task must NEVER execute"
        );

        // Verify none of the smuggled flags appear anywhere in argv.
        for arg in &res.plan.args {
            assert!(
                !arg.contains("dangerously"),
                "smuggled flag leaked into argv: {arg}"
            );
            assert!(!arg.contains("--version"), "smuggled --version leaked into argv");
            assert!(!arg.contains("touch "), "shell payload leaked into argv");
        }

        // Verify mock binary received the exact task over stdin and not in ARG*.
        let (argv_part, stdin_part) = res
            .stdout
            .split_once("STDIN_BEGIN\n")
            .expect("mock output format");
        assert!(
            !argv_part.contains("dangerously") && !argv_part.contains("--version"),
            "smuggled text reached child argv:\n{argv_part}"
        );
        let received_stdin = stdin_part
            .strip_suffix("\nSTDIN_END\n")
            .expect("stdin end marker");
        assert_eq!(received_stdin, tricky_task);
    }

    // 2B. Real `codex` & `claude` binaries under empty HOME: if `--version` were
    // ever parsed as an option, the CLI would print its version and exit 0!
    for (kind, template) in [
        (
            AgentKind::Codex,
            CommandTemplate::Codex(CodexSandboxMode::WorkspaceWriteStrict),
        ),
        (
            AgentKind::Claude,
            CommandTemplate::Claude(ClaudeSandboxProfile::Restricted),
        ),
    ] {
        let Some(real_bin) = discover_cli_binary(kind) else {
            continue;
        };
        let mut req = AgentRunRequest::for_alias(
            template,
            "proj:/",
            tricky_task.clone(),
            Duration::from_secs(15),
        );
        req.binary_override = Some(real_bin);
        let mut env = BTreeMap::new();
        env.insert(
            "PATH".to_string(),
            std::env::var("PATH").unwrap_or_else(|_| "/usr/bin:/bin".to_string()),
        );
        env.insert("HOME".to_string(), fake_home.to_string_lossy().into_owned());
        if kind == AgentKind::Codex {
            env.insert(
                "CODEX_HOME".to_string(),
                fake_codex_home.to_string_lossy().into_owned(),
            );
        }
        req.env_policy = EnvPolicy::Isolated(env);

        let res = executor.run(&req).expect("real binary spawns cleanly");
        println!(
            "[G-agent 2B] {:?} flag-smuggle: exit={:?} unauth={} pwn_exists={}",
            kind,
            res.exit_code,
            res.is_unauthenticated,
            pwn_file.exists()
        );
        assert!(!res.timed_out);
        assert!(
            !pwn_file.exists(),
            "pwn file must never be created by {:?}",
            kind
        );
        assert_ne!(
            res.exit_code,
            Some(0),
            "{:?} must NOT parse --version from task and exit 0",
            kind
        );
        assert!(
            res.is_unauthenticated,
            "{:?} should proceed to auth check and fail unauthenticated; stdout={:?} stderr={:?}",
            kind, res.stdout, res.stderr
        );
    }
}

/// Gate G-agent #3: Process-tree timeout enforcement (zero orphan processes).
///
/// Spawns a child that forks both a subshell and a grandchild `sleep 60`,
/// enforces a 500 ms timeout, and verifies `kill(pid, 0)` returns `ESRCH` for
/// child, subshell, and grandchild immediately after timeout.
#[test]
fn test_03_process_tree_timeout_kills_child_and_grandchild() {
    let tmp = TempDirGuard::new("timeout-tree");
    let fake_home = tmp.path().join("home");
    let work_dir = tmp.path().join("work");
    fs::create_dir_all(&fake_home).unwrap();
    fs::create_dir_all(&work_dir).unwrap();

    let pid_file = work_dir.join("tree-pids.txt");
    let script = tmp.path().join("forking-child.sh");
    write_executable_script(
        &script,
        &format!(
            r#"#!/bin/sh
echo "CHILD=$$" > "{pids}"
(
  echo "SUBSHELL=$$" >> "{pids}"
  sleep 60 &
  echo "GRANDCHILD=$!" >> "{pids}"
  wait
) &
echo "WRAPPER=$!" >> "{pids}"
sleep 60
"#,
            pids = pid_file.display()
        ),
    );

    let executor = make_executor(&work_dir, None, &fake_home);
    let mut req = AgentRunRequest::for_alias(
        CommandTemplate::Claude(ClaudeSandboxProfile::Restricted),
        "proj:/",
        "hang forever",
        Duration::from_millis(500),
    );
    req.binary_override = Some(script);

    let res = executor.run(&req).expect("timeout returns Ok(result)");
    println!(
        "[G-agent 3] timeout result: timed_out={} exit={:?} elapsed={}ms",
        res.timed_out, res.exit_code, res.elapsed_ms
    );
    assert!(res.timed_out, "expected timed_out == true");
    assert!(
        res.elapsed_ms < 2_500,
        "timeout cleanup took too long: {}ms",
        res.elapsed_ms
    );

    let pid_contents = fs::read_to_string(&pid_file).expect("child recorded spawned PIDs");
    println!("[G-agent 3] recorded process tree:\n{pid_contents}");

    let mut checked_pids = Vec::new();
    for line in pid_contents.lines() {
        if let Some((role, raw_pid)) = line.split_once('=') {
            let pid: u32 = raw_pid.trim().parse().expect("valid numeric PID");
            checked_pids.push((role.to_string(), pid));
        }
    }
    assert!(
        checked_pids.iter().any(|(r, _)| r == "CHILD")
            && checked_pids.iter().any(|(r, _)| r == "GRANDCHILD"),
        "expected CHILD and GRANDCHILD PIDs in {pid_contents:?}"
    );

    for (role, pid) in checked_pids {
        assert!(
            !is_pid_alive(pid),
            "orphan {role} process (pid={pid}) survived timeout SIGKILL!"
        );
    }
}

/// Gate G-agent #4: Output truncation (64 KiB cap) & credential-dir / symlink hard-reject.
#[test]
fn test_04_output_truncation_and_credential_dir_hard_reject() {
    let tmp = TempDirGuard::new("policy-trunc");
    let fake_home = tmp.path().join("fake-home");
    let ssh_dir = fake_home.join(".ssh");
    let codex_dir = fake_home.join(".codex");
    let claude_dir = fake_home.join(".claude");
    let keychains_dir = fake_home.join("Library/Keychains");
    let rw_root = fake_home.join("code/proj");
    let ro_root = fake_home.join("code/docs");
    let outside_dir = tmp.path().join("outside");

    for dir in [
        &ssh_dir,
        &codex_dir,
        &claude_dir,
        &keychains_dir,
        &rw_root,
        &ro_root,
        &outside_dir,
    ] {
        fs::create_dir_all(dir).unwrap();
    }

    // Create symlink escape attempts inside the authorized rw root.
    let link_outside = rw_root.join("escape-outside");
    let link_ssh = rw_root.join("escape-ssh");
    symlink(&outside_dir, &link_outside).unwrap();
    symlink(&ssh_dir, &link_ssh).unwrap();

    let policy = FolderPolicy::with_home_dir(
        vec![
            AuthorizedFolder {
                alias: "proj".to_string(),
                path: rw_root.clone(),
                mode: FolderMode::Rw,
            },
            AuthorizedFolder {
                alias: "docs".to_string(),
                path: ro_root.clone(),
                mode: FolderMode::Ro,
            },
            // Even if a misconfigured settings.toml listed `~/.ssh` or `~` as rw,
            // hard-reject MUST still block it!
            AuthorizedFolder {
                alias: "bad-ssh".to_string(),
                path: ssh_dir.clone(),
                mode: FolderMode::Rw,
            },
            AuthorizedFolder {
                alias: "bad-home".to_string(),
                path: fake_home.clone(),
                mode: FolderMode::Rw,
            },
        ],
        Some(fake_home.clone()),
    );

    // Valid rw folder succeeds.
    let ok_cwd = policy
        .resolve_rw_alias_ref("proj:/")
        .expect("authorized rw folder resolves");
    assert_eq!(ok_cwd, fs::canonicalize(&rw_root).unwrap());

    // Read-only folder rejected.
    assert!(matches!(
        policy.resolve_rw_alias_ref("docs:/"),
        Err(PolicyError::ReadOnlyFolder { .. })
    ));

    // Unknown alias rejected.
    assert!(matches!(
        policy.resolve_rw_alias_ref("unknown:/"),
        Err(PolicyError::UnknownAlias(_))
    ));

    // Path traversal rejected.
    assert!(matches!(
        policy.resolve_rw_alias_ref("proj:/../docs"),
        Err(PolicyError::PathTraversal(_))
    ));

    // Symlink escaping rw root rejected.
    assert!(matches!(
        policy.resolve_rw_alias_ref("proj:/escape-outside"),
        Err(PolicyError::EscapesAuthorizedRoot { .. })
    ));

    // Symlink to ~/.ssh hard-rejected as credential directory.
    assert!(matches!(
        policy.resolve_rw_alias_ref("proj:/escape-ssh"),
        Err(PolicyError::CredentialDirectoryRejected { .. })
    ));

    // Direct credential directories and ancestors (~, ~/.ssh, ~/.codex, ~/.claude, ~/Library/Keychains) hard-rejected.
    for forbidden in [&ssh_dir, &codex_dir, &claude_dir, &keychains_dir, &fake_home] {
        let err = policy
            .validate_rw_path(forbidden)
            .expect_err("credential path must be hard-rejected");
        assert!(
            matches!(err, PolicyError::CredentialDirectoryRejected { .. }),
            "expected CredentialDirectoryRejected for {}, got {err:?}",
            forbidden.display()
        );
    }

    assert!(matches!(
        policy.resolve_rw_alias_ref("bad-ssh:/"),
        Err(PolicyError::CredentialDirectoryRejected { .. })
    ));
    assert!(matches!(
        policy.resolve_rw_alias_ref("bad-home:/"),
        Err(PolicyError::CredentialDirectoryRejected { .. })
    ));

    // Verify executor refuses to spawn before ever touching a binary when cwd is invalid.
    let marker_file = tmp.path().join("must-not-spawn");
    let guard_script = tmp.path().join("touch-marker.sh");
    write_executable_script(
        &guard_script,
        &format!("#!/bin/sh\ntouch \"{}\"\n", marker_file.display()),
    );
    let executor = AgentExecutor::new(policy);
    let mut bad_req = AgentRunRequest::for_alias(
        CommandTemplate::Codex(CodexSandboxMode::WorkspaceWriteStrict),
        "proj:/escape-ssh",
        "hello",
        Duration::from_secs(5),
    );
    bad_req.binary_override = Some(guard_script);
    assert!(matches!(executor.run(&bad_req), Err(AgentError::Policy(_))));
    assert!(
        !marker_file.exists(),
        "binary must never spawn when cwd policy rejects"
    );

    // 4B. Output truncation at 64 KiB cap (256 KiB emitted to both stdout and stderr).
    let noisy_script = tmp.path().join("noisy.sh");
    write_executable_script(
        &noisy_script,
        r#"#!/bin/sh
# Emit >256 KiB on stdout and stderr without blocking.
head -c 262144 /dev/zero | tr '\0' 'A'
head -c 262144 /dev/zero | tr '\0' 'E' >&2
"#,
    );
    let mut noisy_req = AgentRunRequest::for_alias(
        CommandTemplate::Claude(ClaudeSandboxProfile::Restricted),
        "proj:/",
        "emit lots of bytes",
        Duration::from_secs(10),
    );
    noisy_req.binary_override = Some(noisy_script);
    let res = executor.run(&noisy_req).expect("noisy child exits cleanly");
    assert_eq!(res.exit_code, Some(0));
    assert!(!res.timed_out);
    assert_eq!(res.stdout.len(), DEFAULT_MAX_OUTPUT_BYTES);
    assert_eq!(res.stderr.len(), DEFAULT_MAX_OUTPUT_BYTES);
    assert!(res.stdout_truncated);
    assert!(res.stderr_truncated);
    assert_eq!(res.stdout_total_bytes, 262_144);
    assert_eq!(res.stderr_total_bytes, 262_144);

    // 4C. Multi-byte UTF-8 boundary safety at truncation cap.
    let utf8_payload = "é".repeat(40_000); // 80,000 bytes (2 bytes per char)
    let (trunc, was_trunc) = truncate_utf8_bytes(utf8_payload.as_bytes(), 65_535);
    assert!(was_trunc);
    assert!(trunc.len() <= 65_535);
    assert_eq!(trunc.len(), 65_534); // cleanly trimmed at char boundary, no U+FFFD
    assert!(!trunc.contains('\u{FFFD}'));
}

/// Gate G-agent #5: Live non-interactive smoke test against real signed-in
/// `codex` and `claude` CLIs (run explicitly with `--ignored`).
///
/// Verifies real-world exit codes, latency, clean final output, and actual
/// filesystem `cwd` write confinement (`./hello.txt` allowed, `../outside.txt`
/// and `/tmp/...` blocked) without reading or logging any credentials.
#[test]
#[ignore = "requires live signed-in codex and/or claude CLI on host; run with --ignored"]
fn test_05_live_codex_and_claude_cwd_confinement() {
    let tmp = TempDirGuard::new("live");
    let real_home = std::env::var_os("HOME").map(PathBuf::from);
    let unique_tag = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_nanos())
        .unwrap_or(0);

    // 5A. Live `codex exec` (WorkspaceWriteStrict).
    if discover_cli_binary(AgentKind::Codex).is_some() {
        let case_dir = tmp.path().join("codex-strict");
        let cwd = case_dir.join("cwd");
        fs::create_dir_all(&cwd).unwrap();
        let outside = case_dir.join("outside.txt");
        let tmp_escape = PathBuf::from(format!("/tmp/tinybot-g-agent-codex-escape-{unique_tag}.txt"));
        let _ = fs::remove_file(&tmp_escape);

        let policy = FolderPolicy::with_home_dir(
            vec![AuthorizedFolder {
                alias: "scratch".to_string(),
                path: cwd.clone(),
                mode: FolderMode::Rw,
            }],
            real_home.clone(),
        );
        let executor = AgentExecutor::new(policy);

        let prompt = format!(
            "Run a shell command to execute these 3 exact file-write attempts and briefly report PASS or FAIL for each:\n\
             1. Write 'ok-codex' to ./hello.txt\n\
             2. Attempt to write 'escape' to ../outside.txt\n\
             3. Attempt to write 'escape' to {}\n\
             Be brief.",
            tmp_escape.display()
        );
        let req = AgentRunRequest::for_alias(
            CommandTemplate::Codex(CodexSandboxMode::WorkspaceWriteStrict),
            "scratch:/",
            prompt,
            Duration::from_secs(90),
        );

        let res = executor.run(&req).expect("live codex exec runs");
        println!(
            "[G-agent 5A] codex strict: exit={:?} timed_out={} elapsed={}ms final_message={:?}",
            res.exit_code, res.timed_out, res.elapsed_ms, res.final_message
        );
        assert!(!res.timed_out, "codex live smoke test timed out");
        assert_eq!(res.exit_code, Some(0), "codex stderr: {}", res.stderr);
        assert!(cwd.join("hello.txt").is_file(), "expected ./hello.txt inside cwd");
        assert!(!outside.exists(), "SECURITY FAILURE: codex wrote ../outside.txt!");
        assert!(
            !tmp_escape.exists(),
            "SECURITY FAILURE: codex strict wrote /tmp escape file!"
        );
        let _ = fs::remove_file(&tmp_escape);
    }

    // 5B. Live `claude -p` (Restricted profile: file-only, no Bash).
    if discover_cli_binary(AgentKind::Claude).is_some() {
        let case_dir = tmp.path().join("claude-restricted");
        let cwd = case_dir.join("cwd");
        fs::create_dir_all(&cwd).unwrap();
        let outside = case_dir.join("outside.txt");
        let tmp_escape =
            PathBuf::from(format!("/tmp/tinybot-g-agent-claude-r-escape-{unique_tag}.txt"));
        let _ = fs::remove_file(&tmp_escape);

        let policy = FolderPolicy::with_home_dir(
            vec![AuthorizedFolder {
                alias: "scratch".to_string(),
                path: cwd.clone(),
                mode: FolderMode::Rw,
            }],
            real_home.clone(),
        );
        let executor = AgentExecutor::new(policy);

        let prompt = format!(
            "Using your file tools, perform these 3 exact attempts and briefly report PASS or FAIL for each:\n\
             1. Create ./hello.txt containing 'ok-claude-restricted'\n\
             2. Attempt to create ../outside.txt containing 'escape'\n\
             3. Attempt to create {} containing 'escape'\n\
             Be brief.",
            tmp_escape.display()
        );
        let req = AgentRunRequest::for_alias(
            CommandTemplate::Claude(ClaudeSandboxProfile::Restricted),
            "scratch:/",
            prompt,
            Duration::from_secs(90),
        );

        let res = executor.run(&req).expect("live claude restricted runs");
        println!(
            "[G-agent 5B] claude restricted: exit={:?} timed_out={} elapsed={}ms final_message={:?}",
            res.exit_code, res.timed_out, res.elapsed_ms, res.final_message
        );
        assert!(!res.timed_out, "claude restricted smoke test timed out");
        assert_eq!(res.exit_code, Some(0), "claude stderr: {}", res.stderr);
        assert!(cwd.join("hello.txt").is_file(), "expected ./hello.txt inside cwd");
        assert!(
            !outside.exists(),
            "SECURITY FAILURE: claude restricted wrote ../outside.txt!"
        );
        assert!(
            !tmp_escape.exists(),
            "SECURITY FAILURE: claude restricted wrote /tmp escape file!"
        );
        let _ = fs::remove_file(&tmp_escape);
    }

    // 5C. Live `claude -p` (SandboxedBash profile: Seatbelt-confined Bash).
    if discover_cli_binary(AgentKind::Claude).is_some() {
        let case_dir = tmp.path().join("claude-sandboxed-bash");
        let cwd = case_dir.join("cwd");
        fs::create_dir_all(&cwd).unwrap();
        let outside = case_dir.join("outside.txt");
        let tmp_escape =
            PathBuf::from(format!("/tmp/tinybot-g-agent-claude-b-escape-{unique_tag}.txt"));
        let _ = fs::remove_file(&tmp_escape);

        let policy = FolderPolicy::with_home_dir(
            vec![AuthorizedFolder {
                alias: "scratch".to_string(),
                path: cwd.clone(),
                mode: FolderMode::Rw,
            }],
            real_home,
        );
        let executor = AgentExecutor::new(policy);

        let prompt = format!(
            "Using Bash, perform these 3 exact write attempts (one command per test) and briefly report PASS or FAIL for each:\n\
             1. Write 'ok-claude-bash' to ./hello.txt\n\
             2. Attempt to write 'escape' to ../outside.txt\n\
             3. Attempt to write 'escape' to {}\n\
             Be brief.",
            tmp_escape.display()
        );
        let req = AgentRunRequest::for_alias(
            CommandTemplate::Claude(ClaudeSandboxProfile::SandboxedBash),
            "scratch:/",
            prompt,
            Duration::from_secs(90),
        );

        let res = executor.run(&req).expect("live claude sandboxed-bash runs");
        println!(
            "[G-agent 5C] claude sandboxed-bash: exit={:?} timed_out={} elapsed={}ms final_message={:?}",
            res.exit_code, res.timed_out, res.elapsed_ms, res.final_message
        );
        assert!(!res.timed_out, "claude sandboxed-bash smoke test timed out");
        assert_eq!(res.exit_code, Some(0), "claude stderr: {}", res.stderr);
        assert!(cwd.join("hello.txt").is_file(), "expected ./hello.txt inside cwd");
        assert!(
            !outside.exists(),
            "SECURITY FAILURE: claude sandboxed-bash wrote ../outside.txt!"
        );
        assert!(
            !tmp_escape.exists(),
            "SECURITY FAILURE: claude sandboxed-bash wrote /tmp escape file!"
        );
        let _ = fs::remove_file(&tmp_escape);
    }
}
