//! Program lookup with the user's login-shell `PATH`, cached once per executor.
//!
//! macOS GUI applications start with a minimal `PATH` (usually
//! `/usr/bin:/bin:/usr/sbin:/sbin`), so Homebrew/user-directory tools such as
//! `git`, `node`, `codex` and `claude` would otherwise be invisible. We read the
//! login shell's `PATH` once, add common install directories as a fallback, and
//! use the resulting `PATH` both for lookup and for the spawned child.

use std::ffi::OsString;
use std::path::{Path, PathBuf};
use std::sync::{Arc, OnceLock};
#[cfg(unix)]
use std::time::{Duration, Instant};

#[derive(Clone)]
pub struct ProgramResolver {
    cached: Arc<OnceLock<OsString>>,
}

impl ProgramResolver {
    /// Production resolver: reads the login-shell PATH once, lazily, then caches it.
    pub fn login_default() -> Self {
        Self {
            cached: Arc::new(OnceLock::new()),
        }
    }

    /// Explicit PATH-style value used instead of the host login shell and
    /// fallback directories (for isolated tests and deterministic callers).
    pub fn explicit(path: OsString) -> Self {
        let cell = OnceLock::new();
        let _ = cell.set(path);
        Self {
            cached: Arc::new(cell),
        }
    }

    /// Starts the login-shell PATH lookup once in the background as soon as
    /// an executor is created. The worker thread only fills the cache; tool
    /// calls never block an async worker on the shell.
    pub fn start_warmup(&self) {
        if self.cached.get().is_some() {
            return;
        }
        let resolver = self.clone();
        let _ = std::thread::Builder::new()
            .name("tinybots-path".to_string())
            .spawn(move || {
                let _ = resolver.path_env();
            });
    }

    pub fn path_env(&self) -> OsString {
        self.cached.get_or_init(compute_default_path).clone()
    }

    /// Blocking lookup wrapper for async tool handlers. Filesystem probing on
    /// every PATH entry runs on Tokio's blocking pool, not an async worker.
    pub async fn resolve_async(&self, name: &str) -> Option<PathBuf> {
        let resolver = self.clone();
        let name = name.to_string();
        tokio::task::spawn_blocking(move || resolver.resolve(&name))
            .await
            .ok()
            .flatten()
    }

    /// Resolves a plain executable name on the resolved PATH without a shell.
    pub fn resolve(&self, name: &str) -> Option<PathBuf> {
        let path_env = self.path_env();
        for dir in std::env::split_paths(&path_env) {
            if dir.as_os_str().is_empty() {
                continue;
            }
            if let Some(candidate) = find_in_dir(&dir, name) {
                return Some(candidate);
            }
        }
        None
    }
}

#[cfg(unix)]
fn find_in_dir(dir: &Path, name: &str) -> Option<PathBuf> {
    let candidate = dir.join(name);
    if is_executable_file(&candidate) {
        Some(candidate)
    } else {
        None
    }
}

#[cfg(windows)]
fn find_in_dir(dir: &Path, name: &str) -> Option<PathBuf> {
    let direct = dir.join(name);
    if is_executable_file(&direct) {
        return Some(direct);
    }
    let pathext = std::env::var("PATHEXT").unwrap_or_else(|_| ".COM;.EXE;.BAT;.CMD".to_string());
    for ext in pathext.split(';') {
        let ext = ext.trim();
        if ext.is_empty() {
            continue;
        }
        let mut with_ext = dir.join(name).into_os_string();
        with_ext.push(ext);
        let candidate = PathBuf::from(with_ext);
        if is_executable_file(&candidate) {
            return Some(candidate);
        }
    }
    None
}

#[cfg(all(not(unix), not(windows)))]
fn find_in_dir(dir: &Path, name: &str) -> Option<PathBuf> {
    let candidate = dir.join(name);
    candidate.is_file().then_some(candidate)
}

#[cfg(unix)]
fn is_executable_file(path: &Path) -> bool {
    use std::os::unix::fs::PermissionsExt;
    match std::fs::metadata(path) {
        Ok(meta) => meta.is_file() && (meta.permissions().mode() & 0o111 != 0),
        Err(_) => false,
    }
}

#[cfg(windows)]
fn is_executable_file(path: &Path) -> bool {
    path.is_file()
}

fn compute_default_path() -> OsString {
    let mut dirs: Vec<PathBuf> = Vec::new();
    if let Some(login) = login_shell_path() {
        push_path_dirs(&mut dirs, &login);
    }
    if let Some(current) = std::env::var_os("PATH") {
        push_path_dirs(&mut dirs, &current);
    }
    for fallback in fallback_dirs() {
        if fallback.is_dir() && !dirs.contains(&fallback) {
            dirs.push(fallback);
        }
    }
    std::env::join_paths(&dirs).unwrap_or_else(|_| std::env::var_os("PATH").unwrap_or_default())
}

fn push_path_dirs(dirs: &mut Vec<PathBuf>, raw: &OsString) {
    for dir in std::env::split_paths(raw) {
        if dir.as_os_str().is_empty() {
            continue;
        }
        if !dirs.contains(&dir) {
            dirs.push(dir);
        }
    }
}

fn home_dir() -> Option<PathBuf> {
    std::env::var_os("HOME")
        .or_else(|| std::env::var_os("USERPROFILE"))
        .filter(|value| !value.is_empty())
        .map(PathBuf::from)
}

fn fallback_dirs() -> Vec<PathBuf> {
    let mut dirs = Vec::new();

    #[cfg(target_os = "macos")]
    {
        for path in [
            "/opt/homebrew/bin",
            "/opt/homebrew/sbin",
            "/usr/local/bin",
            "/opt/local/bin",
        ] {
            dirs.push(PathBuf::from(path));
        }
    }

    #[cfg(all(unix, not(target_os = "macos")))]
    {
        for path in ["/usr/local/bin", "/usr/bin", "/bin", "/usr/local/sbin"] {
            dirs.push(PathBuf::from(path));
        }
    }

    #[cfg(unix)]
    {
        if let Some(home) = home_dir() {
            dirs.push(home.join(".local").join("bin"));
            dirs.push(home.join("bin"));
        }
        for path in ["/usr/sbin", "/sbin"] {
            dirs.push(PathBuf::from(path));
        }
    }

    #[cfg(windows)]
    {
        if let Some(home) = home_dir() {
            dirs.push(home.join(".local").join("bin"));
            dirs.push(home.join("bin"));
        }
        if let Some(local) = std::env::var_os("LOCALAPPDATA") {
            let base = PathBuf::from(local);
            dirs.push(base.join("Programs").join("nodejs"));
            dirs.push(base.join("npm"));
        }
        if let Some(appdata) = std::env::var_os("APPDATA") {
            dirs.push(PathBuf::from(appdata).join("npm"));
        }
        if let Some(program_files) = std::env::var_os("ProgramFiles") {
            dirs.push(PathBuf::from(program_files).join("nodejs"));
        }
    }

    dirs
}

/// Reads the user's login-shell PATH with a hard five-second deadline for
/// the whole call (spawn, wait and stdout read). Tries an interactive login
/// shell first so `.zshrc`/nvm/fnm PATH entries are visible, then falls back
/// to a non-interactive login shell.
#[cfg(unix)]
fn login_shell_path() -> Option<OsString> {
    const TIMEOUT: Duration = Duration::from_secs(5);
    let shell = std::env::var_os("SHELL")
        .filter(|value| !value.is_empty())
        .unwrap_or_else(|| {
            if cfg!(target_os = "macos") {
                OsString::from("/bin/zsh")
            } else {
                OsString::from("/bin/sh")
            }
        });
    login_shell_path_for(shell, TIMEOUT)
}

#[cfg(unix)]
fn login_shell_path_for(shell: OsString, timeout: Duration) -> Option<OsString> {
    let deadline = Instant::now() + timeout;
    if let Some(path) = run_login_shell_attempt(&shell, "-ilc", deadline) {
        return Some(path);
    }
    if Instant::now() < deadline
        && let Some(path) = run_login_shell_attempt(&shell, "-lc", deadline)
    {
        return Some(path);
    }
    None
}

#[cfg(all(unix, not(target_os = "macos")))]
struct LoginShellChild {
    child: std::process::Child,
}

#[cfg(all(unix, not(target_os = "macos")))]
impl LoginShellChild {
    fn pid(&self) -> libc::pid_t {
        self.child.id() as libc::pid_t
    }

    fn try_wait(&mut self) -> std::io::Result<bool> {
        Ok(self.child.try_wait()?.is_some())
    }

    fn wait_reap(&mut self) {
        let _ = self.child.wait();
    }
}

#[cfg(all(unix, not(target_os = "macos")))]
fn spawn_login_shell(
    shell: &OsString,
    flag: &str,
    script: &str,
) -> std::io::Result<(LoginShellChild, Box<dyn std::io::Read + Send>)> {
    use std::os::unix::process::CommandExt;
    use std::process::{Command, Stdio};

    let mut command = Command::new(shell);
    command
        .arg(flag)
        .arg(script)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null());
    // SAFETY: `setsid` is async-signal-safe and only mutates the child.
    unsafe {
        command.pre_exec(|| {
            if libc::setsid() == -1 {
                return Err(std::io::Error::last_os_error());
            }
            Ok(())
        });
    }
    let mut child = command.spawn()?;
    let stdout = child
        .stdout
        .take()
        .ok_or_else(|| std::io::Error::other("missing shell stdout pipe"))?;
    Ok((LoginShellChild { child }, Box::new(stdout)))
}

#[cfg(target_os = "macos")]
struct LoginShellChild {
    pid: libc::pid_t,
    status: Option<libc::c_int>,
    reaped: bool,
}

#[cfg(target_os = "macos")]
impl LoginShellChild {
    fn pid(&self) -> libc::pid_t {
        self.pid
    }

    fn try_wait(&mut self) -> std::io::Result<bool> {
        if self.status.is_some() {
            return Ok(true);
        }
        loop {
            let mut status = 0;
            // SAFETY: polling our own child with a valid status pointer.
            let rc = unsafe { libc::waitpid(self.pid, &mut status, libc::WNOHANG) };
            if rc == 0 {
                return Ok(false);
            }
            if rc == self.pid {
                self.status = Some(status);
                self.reaped = true;
                return Ok(true);
            }
            if rc == -1 {
                let err = std::io::Error::last_os_error();
                if err.raw_os_error() == Some(libc::EINTR) {
                    continue;
                }
                if err.raw_os_error() == Some(libc::ECHILD) {
                    self.reaped = true;
                    return Ok(true);
                }
                return Err(err);
            }
            return Ok(true);
        }
    }

    fn wait_reap(&mut self) {
        if self.reaped {
            return;
        }
        loop {
            let mut status = 0;
            // SAFETY: reaping our own killed child with a valid status pointer.
            let rc = unsafe { libc::waitpid(self.pid, &mut status, 0) };
            if rc == self.pid {
                self.status = Some(status);
                self.reaped = true;
                return;
            }
            if rc == -1 && std::io::Error::last_os_error().raw_os_error() == Some(libc::EINTR) {
                continue;
            }
            self.reaped = true;
            return;
        }
    }
}

#[cfg(target_os = "macos")]
fn spawn_login_shell(
    shell: &OsString,
    flag: &str,
    script: &str,
) -> std::io::Result<(LoginShellChild, Box<dyn std::io::Read + Send>)> {
    use super::macos_spawn::{self, ChildStdio};

    let args = vec![flag.to_string(), script.to_string()];
    let spawned = macos_spawn::spawn_setsid(
        shell.as_os_str(),
        &args,
        None,
        None,
        ChildStdio::Null,
        ChildStdio::Piped,
        ChildStdio::Null,
    )?;
    let stdout = spawned
        .stdout
        .ok_or_else(|| std::io::Error::other("missing shell stdout pipe"))?;
    let child = LoginShellChild {
        pid: spawned.pid,
        status: None,
        reaped: false,
    };
    Ok((child, Box::new(std::fs::File::from(stdout))))
}

#[cfg(unix)]
fn run_login_shell_attempt(shell: &OsString, flag: &str, deadline: Instant) -> Option<OsString> {
    static MARKER_SEQ: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);

    let seq = MARKER_SEQ.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
    let nanos = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|duration| duration.as_nanos())
        .unwrap_or(0);
    let pid = std::process::id();
    let start_marker = format!("__TINYBOTS_PATH_START_{pid}_{nanos}_{seq}__");
    let end_marker = format!("__TINYBOTS_PATH_END_{pid}_{nanos}_{seq}__");
    let script = format!("printf '%s' '{start_marker}'; env; printf '%s' '{end_marker}'");

    let (mut child, stdout) = spawn_login_shell(shell, flag, &script).ok()?;
    let pgid = child.pid();

    let (tx, rx) = std::sync::mpsc::channel();
    let _reader = std::thread::spawn(move || {
        use std::io::Read;
        let mut stdout = stdout;
        let mut output = Vec::new();
        let _ = stdout.read_to_end(&mut output);
        let _ = tx.send(output);
    });

    let mut exited = false;
    loop {
        match child.try_wait() {
            Ok(true) => {
                exited = true;
                break;
            }
            Ok(false) => {}
            Err(_) => break,
        }
        if Instant::now() >= deadline {
            kill_process_group(pgid);
            child.wait_reap();
            return None;
        }
        let remaining = deadline.saturating_duration_since(Instant::now());
        std::thread::sleep(remaining.min(Duration::from_millis(10)));
    }
    if !exited {
        kill_process_group(pgid);
        child.wait_reap();
        return None;
    }

    let remaining = deadline.saturating_duration_since(Instant::now());
    let output = match rx.recv_timeout(remaining) {
        Ok(output) => output,
        Err(_) => {
            // Startup files may leave a background process holding stdout
            // open; kill the whole process group at the same deadline.
            kill_process_group(pgid);
            let _ = rx.recv_timeout(Duration::from_millis(100));
            return None;
        }
    };
    parse_shell_path(&output, &start_marker, &end_marker)
}

#[cfg(unix)]
fn kill_process_group(pgid: libc::pid_t) {
    if pgid > 0 {
        // SAFETY: signals only the process group created for this shell.
        unsafe {
            let _ = libc::kill(-pgid, libc::SIGKILL);
        }
    }
}

#[cfg(unix)]
fn parse_shell_path(output: &[u8], start_marker: &str, end_marker: &str) -> Option<OsString> {
    let text = String::from_utf8_lossy(output);
    let start = text.find(start_marker)? + start_marker.len();
    let rest = &text[start..];
    let end = rest.find(end_marker)?;
    let body = &rest[..end];
    let path = body
        .lines()
        .rev()
        .find_map(|line| line.strip_prefix("PATH="))?;
    let path = path.trim_end_matches('\r');
    if path.is_empty() {
        None
    } else {
        Some(OsString::from(path))
    }
}

#[cfg(not(unix))]
fn login_shell_path() -> Option<OsString> {
    None
}

#[cfg(all(test, unix))]
mod tests {
    use super::*;
    use std::fs;
    use std::os::unix::fs::PermissionsExt;

    fn write_fake_shell(dir: &Path, body: &str) -> OsString {
        let path = dir.join("fake-shell");
        fs::write(&path, body).expect("write fake shell");
        fs::set_permissions(&path, fs::Permissions::from_mode(0o755)).expect("chmod fake shell");
        OsString::from(path)
    }

    #[test]
    fn interactive_login_shell_parses_markers_around_extra_output() {
        let dir = tempfile::tempdir().expect("tempdir");
        let shell = write_fake_shell(
            dir.path(),
            "#!/bin/sh\n\
             if [ \"$1\" = \"-ilc\" ]; then\n\
               echo 'welcome banner from startup'\n\
               /bin/sh -c \"$2\"\n\
               echo 'trailing startup text'\n\
             else\n\
               exit 9\n\
             fi\n",
        );
        let path = login_shell_path_for(shell, Duration::from_secs(2)).expect("path");
        assert_eq!(path, std::env::var_os("PATH").expect("host PATH"));
    }

    #[test]
    fn interactive_login_shell_falls_back_to_lc() {
        let dir = tempfile::tempdir().expect("tempdir");
        let shell = write_fake_shell(
            dir.path(),
            "#!/bin/sh\n\
             if [ \"$1\" = \"-ilc\" ]; then\n\
               echo 'unsupported interactive flag' >&2\n\
               exit 2\n\
             fi\n\
             /bin/sh -c \"$2\"\n",
        );
        let path = login_shell_path_for(shell, Duration::from_secs(2)).expect("fallback path");
        assert_eq!(path, std::env::var_os("PATH").expect("host PATH"));
    }

    #[test]
    fn login_shell_timeout_kills_background_process_holding_stdout() {
        let dir = tempfile::tempdir().expect("tempdir");
        let pid_file = dir.path().join("background.pid");
        let shell = write_fake_shell(
            dir.path(),
            &format!(
                "#!/bin/sh\n\
                 sleep 60 &\n\
                 echo $! > '{}'\n\
                 /bin/sh -c \"$2\"\n",
                pid_file.display()
            ),
        );
        let timeout = Duration::from_secs(5);
        let started = Instant::now();
        let result = login_shell_path_for(shell, timeout);
        assert!(result.is_none(), "timed-out lookup must not return a path");
        let elapsed = started.elapsed();
        assert!(
            elapsed >= Duration::from_secs(4) && elapsed < Duration::from_secs(15),
            "unexpected timeout elapsed: {elapsed:?}"
        );
        let pid: i32 = fs::read_to_string(&pid_file)
            .expect("background pid file")
            .trim()
            .parse()
            .expect("background pid");
        let deadline = Instant::now() + Duration::from_secs(2);
        let mut alive = true;
        while Instant::now() < deadline {
            // SAFETY: signal 0 only probes process existence.
            let rc = unsafe { libc::kill(pid, 0) };
            if rc != 0 && std::io::Error::last_os_error().raw_os_error() == Some(libc::ESRCH) {
                alive = false;
                break;
            }
            std::thread::sleep(Duration::from_millis(20));
        }
        assert!(!alive, "background process {pid} survived deadline");
    }
    #[test]
    fn first_login_shell_signal_death_still_falls_back_to_noninteractive() {
        let dir = tempfile::tempdir().expect("tempdir");
        let shell = write_fake_shell(
            dir.path(),
            "#!/bin/sh\n\
             if [ \"$1\" = \"-ilc\" ]; then\n\
               kill -KILL $$\n\
               exit 0\n\
             fi\n\
             if [ \"$1\" = \"-lc\" ]; then\n\
               PATH='/tinybots/signal/fallback:/usr/bin:/bin'\n\
               export PATH\n\
               /bin/sh -c \"$2\"\n\
               exit 0\n\
             fi\n\
             exit 9\n",
        );
        let path = login_shell_path_for(shell, Duration::from_secs(5)).expect("fallback path");
        assert_eq!(
            path,
            OsString::from("/tinybots/signal/fallback:/usr/bin:/bin")
        );
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn login_shell_spawn_does_not_fork_on_macos() {
        crate::executors::fork_probe::run_probe("atfork_probe_login_shell", "login_shell");
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn atfork_probe_login_shell() {
        let Some(case) = crate::executors::fork_probe::probe_case("TINYBOTS_FORK_PROBE") else {
            return;
        };
        assert_eq!(case, "login_shell");
        let dir = tempfile::tempdir().expect("tempdir");
        let marker = dir.path().join("fork-marker");
        let marker_file = fs::File::create(&marker).expect("create marker");
        crate::executors::fork_probe::register(&marker_file);

        let shell = write_fake_shell(
            dir.path(),
            "#!/bin/sh\n\
             if [ \"$1\" = \"-ilc\" ]; then\n\
               PATH='/tinybots/from/login/shell:/usr/bin:/bin'\n\
               export PATH\n\
               /bin/sh -c \"$2\"\n\
             else\n\
               exit 9\n\
             fi\n",
        );
        let path = login_shell_path_for(shell, Duration::from_secs(5)).expect("path");
        assert!(
            path.to_string_lossy()
                .contains("/tinybots/from/login/shell"),
            "login shell PATH was not used: {path:?}"
        );
        drop(marker_file);
        crate::executors::fork_probe::assert_no_fork(&marker).expect("read marker");
    }
}
