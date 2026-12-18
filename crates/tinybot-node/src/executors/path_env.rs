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

    pub fn path_env(&self) -> OsString {
        self.cached.get_or_init(compute_default_path).clone()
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

/// Reads the user's login-shell PATH with a short timeout. Returns `None` if
/// the shell cannot be started or does not print the marker within two seconds.
#[cfg(unix)]
fn login_shell_path() -> Option<OsString> {
    use std::io::Read;
    use std::process::{Command, Stdio};
    use std::time::{Duration, Instant};

    let shell = std::env::var_os("SHELL")
        .filter(|value| !value.is_empty())
        .unwrap_or_else(|| {
            if cfg!(target_os = "macos") {
                OsString::from("/bin/zsh")
            } else {
                OsString::from("/bin/sh")
            }
        });

    let mut child = Command::new(shell)
        .arg("-lc")
        .arg("env")
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .ok()?;

    let started = Instant::now();
    loop {
        match child.try_wait() {
            Ok(Some(_)) => break,
            Ok(None) => {
                if started.elapsed() >= Duration::from_secs(2) {
                    let _ = child.kill();
                    let _ = child.wait();
                    return None;
                }
                std::thread::sleep(Duration::from_millis(10));
            }
            Err(_) => {
                let _ = child.kill();
                let _ = child.wait();
                return None;
            }
        }
    }

    let mut output = String::new();
    if let Some(mut stdout) = child.stdout.take() {
        let _ = stdout.read_to_string(&mut output);
    }
    let path = output
        .lines()
        .rev()
        .find_map(|line| line.strip_prefix("PATH="))?;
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
