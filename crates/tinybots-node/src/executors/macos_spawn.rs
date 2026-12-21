//! Darwin child spawning through `posix_spawn` with a fresh session.
//!
//! The desktop app is multi-threaded by the time it starts its login-shell
//! PATH lookup or a user command. Rust's `Command::pre_exec` forces the
//! fork+exec path, and a fork on a worker thread can inherit half-initialised
//! libplatform/libSystem state and abort in the child. `posix_spawn` does not
//! fork from the caller's address space, and Darwin's `POSIX_SPAWN_SETSID`
//! gives the child its own session and process group (`pgid == pid`), matching
//! `setsid` without any atfork work in the app.
//!
//! `std::process::Command` can only ask for a process group, not a session:
//! `CommandExt::setsid` is nightly-only and falls back to fork+exec on Darwin.
//! This module builds the small `posix_spawn` call directly for the two
//! executors that need a new session.

use std::ffi::{CString, OsStr, OsString};
use std::io;
use std::os::fd::{AsRawFd, FromRawFd, OwnedFd, RawFd};
use std::os::unix::ffi::OsStrExt;
use std::os::unix::process::ExitStatusExt;
use std::path::{Path, PathBuf};
use std::process::ExitStatus;

use tokio::net::unix::pipe;
use tokio::sync::oneshot;

/// Darwin's `POSIX_SPAWN_SETSID` (`sys/spawn.h`); libc's public Apple bindings
/// expose the setter but not this Darwin-specific flag constant.
const POSIX_SPAWN_SETSID: libc::c_short = 0x0400;
/// Darwin's `POSIX_SPAWN_CLOEXEC_DEFAULT` (`sys/spawn.h`): close every fd not
/// named by a spawn file action in the child, so concurrent spawns cannot
/// inherit each other's pipe ends even before they are marked close-on-exec.
const POSIX_SPAWN_CLOEXEC_DEFAULT: libc::c_short = 0x4000;

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(crate) enum ChildStdio {
    /// Connect the child's fd to `/dev/null`.
    Null,
    /// Create a pipe and return the parent's end in `Spawned`.
    Piped,
}

pub(crate) struct Spawned {
    pub pid: libc::pid_t,
    pub stdin: Option<OwnedFd>,
    pub stdout: Option<OwnedFd>,
    pub stderr: Option<OwnedFd>,
}

struct SpawnAttr {
    value: libc::posix_spawnattr_t,
}

impl SpawnAttr {
    fn new() -> io::Result<Self> {
        let mut value = std::mem::MaybeUninit::uninit();
        let rc = unsafe { libc::posix_spawnattr_init(value.as_mut_ptr()) };
        if rc != 0 {
            return Err(io::Error::from_raw_os_error(rc));
        }
        Ok(Self {
            value: unsafe { value.assume_init() },
        })
    }

    fn set_flags(&mut self, flags: libc::c_short) -> io::Result<()> {
        let rc = unsafe { libc::posix_spawnattr_setflags(&mut self.value, flags) };
        if rc == 0 {
            Ok(())
        } else {
            Err(io::Error::from_raw_os_error(rc))
        }
    }

    fn reset_sigpipe_default(&mut self) -> io::Result<()> {
        let mut defaults = std::mem::MaybeUninit::<libc::sigset_t>::uninit();
        // SAFETY: `defaults` is a valid, writable sigset_t for these calls.
        let rc = unsafe {
            let ptr = defaults.as_mut_ptr();
            let rc = libc::sigemptyset(ptr);
            if rc != 0 {
                return Err(io::Error::last_os_error());
            }
            let rc = libc::sigaddset(ptr, libc::SIGPIPE);
            if rc != 0 {
                return Err(io::Error::last_os_error());
            }
            libc::posix_spawnattr_setsigdefault(&mut self.value, ptr)
        };
        if rc == 0 {
            Ok(())
        } else {
            Err(io::Error::from_raw_os_error(rc))
        }
    }

    fn clear_sigmask(&mut self) -> io::Result<()> {
        let mut mask = std::mem::MaybeUninit::<libc::sigset_t>::uninit();
        // SAFETY: `mask` is a valid, writable sigset_t for these calls.
        let rc = unsafe {
            let ptr = mask.as_mut_ptr();
            let rc = libc::sigemptyset(ptr);
            if rc != 0 {
                return Err(io::Error::last_os_error());
            }
            libc::posix_spawnattr_setsigmask(&mut self.value, ptr)
        };
        if rc == 0 {
            Ok(())
        } else {
            Err(io::Error::from_raw_os_error(rc))
        }
    }
}

impl Drop for SpawnAttr {
    fn drop(&mut self) {
        unsafe {
            libc::posix_spawnattr_destroy(&mut self.value);
        }
    }
}

struct FileActions {
    value: libc::posix_spawn_file_actions_t,
}

impl FileActions {
    fn new() -> io::Result<Self> {
        let mut value = std::mem::MaybeUninit::uninit();
        let rc = unsafe { libc::posix_spawn_file_actions_init(value.as_mut_ptr()) };
        if rc != 0 {
            return Err(io::Error::from_raw_os_error(rc));
        }
        Ok(Self {
            value: unsafe { value.assume_init() },
        })
    }

    fn add_chdir(&mut self, cwd: &Path) -> io::Result<()> {
        let cwd = cstring_path(cwd)?;
        let rc =
            unsafe { libc::posix_spawn_file_actions_addchdir_np(&mut self.value, cwd.as_ptr()) };
        if rc == 0 {
            Ok(())
        } else {
            Err(io::Error::from_raw_os_error(rc))
        }
    }

    fn add_open_null(&mut self, target: RawFd, flags: libc::c_int) -> io::Result<()> {
        let rc = unsafe {
            libc::posix_spawn_file_actions_addopen(
                &mut self.value,
                target,
                c"/dev/null".as_ptr(),
                flags,
                0,
            )
        };
        if rc == 0 {
            Ok(())
        } else {
            Err(io::Error::from_raw_os_error(rc))
        }
    }

    fn add_dup_to(&mut self, source: RawFd, target: RawFd) -> io::Result<()> {
        let rc = unsafe { libc::posix_spawn_file_actions_adddup2(&mut self.value, source, target) };
        if rc != 0 {
            return Err(io::Error::from_raw_os_error(rc));
        }
        let rc = unsafe { libc::posix_spawn_file_actions_addclose(&mut self.value, source) };
        if rc == 0 {
            Ok(())
        } else {
            Err(io::Error::from_raw_os_error(rc))
        }
    }
}

impl Drop for FileActions {
    fn drop(&mut self) {
        unsafe {
            libc::posix_spawn_file_actions_destroy(&mut self.value);
        }
    }
}

/// Spawns `program` in a new session and process group through `posix_spawn`.
///
/// `path_override` replaces `PATH` in the inherited environment, matching
/// `Command::env("PATH", ...)`; `None` inherits the parent's environment.
pub(crate) fn spawn_setsid(
    program: &OsStr,
    args: &[String],
    cwd: Option<&Path>,
    path_override: Option<&OsStr>,
    stdin: ChildStdio,
    stdout: ChildStdio,
    stderr: ChildStdio,
) -> io::Result<Spawned> {
    let env = build_env(path_override)?;
    let env_path = env
        .iter()
        .find(|(key, _)| key == OsStr::new("PATH"))
        .map(|(_, value)| value.as_os_str());
    let executable = resolve_program(program, env_path, cwd)?;
    let executable_c = cstring_path(&executable)?;

    let display_program = CString::new(program.as_bytes())
        .map_err(|_| io::Error::new(io::ErrorKind::InvalidInput, "program contains a NUL byte"))?;
    let mut argv_owned = Vec::with_capacity(args.len() + 1);
    argv_owned.push(display_program);
    for arg in args {
        argv_owned.push(CString::new(arg.as_bytes()).map_err(|_| {
            io::Error::new(io::ErrorKind::InvalidInput, "argument contains a NUL byte")
        })?);
    }
    let mut argv: Vec<*mut libc::c_char> = argv_owned
        .iter()
        .map(|arg| arg.as_ptr().cast_mut())
        .collect();
    argv.push(std::ptr::null_mut());

    let mut envp_owned = Vec::with_capacity(env.len());
    for (key, value) in &env {
        let mut entry = key.as_bytes().to_vec();
        entry.push(b'=');
        entry.extend_from_slice(value.as_bytes());
        envp_owned.push(CString::new(entry).map_err(|_| {
            io::Error::new(
                io::ErrorKind::InvalidInput,
                "environment contains a NUL byte",
            )
        })?);
    }
    let mut envp: Vec<*mut libc::c_char> = envp_owned
        .iter()
        .map(|entry| entry.as_ptr().cast_mut())
        .collect();
    envp.push(std::ptr::null_mut());

    let mut actions = FileActions::new()?;
    if let Some(cwd) = cwd {
        actions.add_chdir(cwd)?;
    }

    // Keep the child-side pipe ends alive until after posix_spawn returns;
    // file actions dup them onto 0/1/2 and close the original descriptors.
    let mut child_fds: Vec<OwnedFd> = Vec::new();
    let parent_stdin = match stdin {
        ChildStdio::Null => {
            actions.add_open_null(0, libc::O_RDONLY)?;
            None
        }
        ChildStdio::Piped => {
            let (read, write) = make_pipe()?;
            actions.add_dup_to(read.as_raw_fd(), 0)?;
            child_fds.push(read);
            Some(write)
        }
    };
    let parent_stdout = match stdout {
        ChildStdio::Null => {
            actions.add_open_null(1, libc::O_WRONLY)?;
            None
        }
        ChildStdio::Piped => {
            let (read, write) = make_pipe()?;
            actions.add_dup_to(write.as_raw_fd(), 1)?;
            child_fds.push(write);
            Some(read)
        }
    };
    let parent_stderr = match stderr {
        ChildStdio::Null => {
            actions.add_open_null(2, libc::O_WRONLY)?;
            None
        }
        ChildStdio::Piped => {
            let (read, write) = make_pipe()?;
            actions.add_dup_to(write.as_raw_fd(), 2)?;
            child_fds.push(write);
            Some(read)
        }
    };

    let mut attr = SpawnAttr::new()?;
    attr.reset_sigpipe_default()?;
    attr.clear_sigmask()?;
    attr.set_flags(
        POSIX_SPAWN_SETSID
            | POSIX_SPAWN_CLOEXEC_DEFAULT
            | libc::POSIX_SPAWN_SETSIGDEF as libc::c_short
            | libc::POSIX_SPAWN_SETSIGMASK as libc::c_short,
    )?;

    let mut pid: libc::pid_t = 0;
    let rc = unsafe {
        libc::posix_spawnp(
            &mut pid,
            executable_c.as_ptr(),
            &actions.value,
            &attr.value,
            argv.as_ptr(),
            envp.as_ptr(),
        )
    };
    drop(child_fds);
    if rc != 0 {
        return Err(io::Error::from_raw_os_error(rc));
    }
    Ok(Spawned {
        pid,
        stdin: parent_stdin,
        stdout: parent_stdout,
        stderr: parent_stderr,
    })
}

fn build_env(path_override: Option<&OsStr>) -> io::Result<Vec<(OsString, OsString)>> {
    let mut env: Vec<(OsString, OsString)> = std::env::vars_os()
        .filter(|(key, _)| path_override.is_none() || key != OsStr::new("PATH"))
        .collect();
    if let Some(path) = path_override {
        env.push((OsString::from("PATH"), path.to_os_string()));
    }
    Ok(env)
}

fn cstring_path(path: &Path) -> io::Result<CString> {
    CString::new(path.as_os_str().as_bytes())
        .map_err(|_| io::Error::new(io::ErrorKind::InvalidInput, "path contains a NUL byte"))
}

fn resolve_program(
    program: &OsStr,
    path: Option<&OsStr>,
    cwd: Option<&Path>,
) -> io::Result<PathBuf> {
    let bytes = program.as_bytes();
    if bytes.is_empty() {
        return Err(io::Error::from_raw_os_error(libc::ENOENT));
    }
    if bytes.contains(&b'/') {
        let path = Path::new(program);
        if path.is_absolute() {
            return Ok(path.to_path_buf());
        }
        let base = match cwd {
            Some(cwd) if cwd.is_absolute() => cwd.to_path_buf(),
            Some(cwd) => std::env::current_dir()?.join(cwd),
            None => std::env::current_dir()?,
        };
        return Ok(base.join(path));
    }

    let Some(path) = path else {
        return Err(io::Error::from_raw_os_error(libc::ENOENT));
    };
    let cwd_base = match cwd {
        Some(cwd) if cwd.is_absolute() => Some(cwd.to_path_buf()),
        Some(cwd) => Some(std::env::current_dir()?.join(cwd)),
        None => None,
    };
    let mut saw_eacces = false;
    for dir in std::env::split_paths(path) {
        let dir = if dir.as_os_str().is_empty() {
            PathBuf::from(".")
        } else {
            dir
        };
        let dir = if dir.is_absolute() {
            dir
        } else if let Some(base) = &cwd_base {
            base.join(dir)
        } else {
            std::env::current_dir()?.join(dir)
        };
        let candidate = dir.join(program);
        let Ok(metadata) = std::fs::metadata(&candidate) else {
            continue;
        };
        if !metadata.is_file() {
            continue;
        }
        let candidate_c = cstring_path(&candidate)?;
        // SAFETY: `candidate_c` is a valid NUL-terminated path string.
        if unsafe { libc::access(candidate_c.as_ptr(), libc::X_OK) } == 0 {
            return Ok(candidate);
        }
        saw_eacces = true;
    }
    Err(io::Error::from_raw_os_error(if saw_eacces {
        libc::EACCES
    } else {
        libc::ENOENT
    }))
}

fn make_pipe() -> io::Result<(OwnedFd, OwnedFd)> {
    let mut fds = [0 as libc::c_int; 2];
    // SAFETY: `fds` is a valid array for pipe(2) to fill.
    if unsafe { libc::pipe(fds.as_mut_ptr()) } != 0 {
        return Err(io::Error::last_os_error());
    }
    let read = unsafe { OwnedFd::from_raw_fd(fds[0]) };
    let write = unsafe { OwnedFd::from_raw_fd(fds[1]) };
    let read = move_above_stdio(read)?;
    let write = move_above_stdio(write)?;
    set_cloexec(&read)?;
    set_cloexec(&write)?;
    Ok((read, write))
}

fn move_above_stdio(fd: OwnedFd) -> io::Result<OwnedFd> {
    if fd.as_raw_fd() > 2 {
        return Ok(fd);
    }
    // SAFETY: `fd` is a live descriptor; F_DUPFD_CLOEXEC returns a new one.
    let new_fd = unsafe { libc::fcntl(fd.as_raw_fd(), libc::F_DUPFD_CLOEXEC, 3) };
    if new_fd < 0 {
        return Err(io::Error::last_os_error());
    }
    Ok(unsafe { OwnedFd::from_raw_fd(new_fd) })
}

fn set_cloexec(fd: &OwnedFd) -> io::Result<()> {
    // SAFETY: `fd` is a live descriptor owned by this process.
    let flags = unsafe { libc::fcntl(fd.as_raw_fd(), libc::F_GETFD) };
    if flags < 0 {
        return Err(io::Error::last_os_error());
    }
    // SAFETY: setting FD_CLOEXEC on our private pipe endpoint.
    if unsafe { libc::fcntl(fd.as_raw_fd(), libc::F_SETFD, flags | libc::FD_CLOEXEC) } < 0 {
        return Err(io::Error::last_os_error());
    }
    Ok(())
}

/// Tokio-compatible child handle for the `posix_spawn` path. The public shape
/// mirrors the parts of `tokio::process::Child` used by `process.rs`.
pub(crate) struct Child {
    pid: libc::pid_t,
    status: Option<ExitStatus>,
    wait_rx: Option<oneshot::Receiver<io::Result<ExitStatus>>>,
    pub stdin: Option<pipe::Sender>,
    pub stdout: Option<pipe::Receiver>,
    pub stderr: Option<pipe::Receiver>,
}

impl Child {
    pub(crate) fn from_spawned(spawned: Spawned) -> io::Result<Self> {
        let pid = spawned.pid;
        let converted = (|| -> io::Result<Self> {
            let stdin = match spawned.stdin {
                Some(fd) => Some(pipe::Sender::from_owned_fd(fd)?),
                None => None,
            };
            let stdout = match spawned.stdout {
                Some(fd) => Some(pipe::Receiver::from_owned_fd(fd)?),
                None => None,
            };
            let stderr = match spawned.stderr {
                Some(fd) => Some(pipe::Receiver::from_owned_fd(fd)?),
                None => None,
            };
            let (tx, rx) = oneshot::channel();
            std::thread::Builder::new()
                .name("tinybots-reap".to_string())
                .spawn(move || {
                    let result = wait_for_pid(pid);
                    let _ = tx.send(result);
                })
                .map_err(io::Error::other)?;
            Ok(Self {
                pid,
                status: None,
                wait_rx: Some(rx),
                stdin,
                stdout,
                stderr,
            })
        })();
        if converted.is_err() {
            // Avoid leaving an unreaped child if pipe conversion or thread
            // creation failed after posix_spawn succeeded.
            unsafe {
                let _ = libc::kill(-pid, libc::SIGKILL);
            }
            waitpid_blocking(pid);
        }
        converted
    }

    pub(crate) fn id(&self) -> Option<u32> {
        self.status.is_none().then_some(self.pid as u32)
    }

    pub(crate) async fn wait(&mut self) -> io::Result<ExitStatus> {
        if let Some(status) = self.status {
            return Ok(status);
        }
        let Some(rx) = self.wait_rx.as_mut() else {
            return Err(io::Error::other("child wait already completed"));
        };
        let received = rx.await;
        self.wait_rx = None;
        let status = received.map_err(|_| io::Error::other("child wait thread stopped"))??;
        self.status = Some(status);
        Ok(status)
    }

    pub(crate) fn start_kill(&mut self) -> io::Result<()> {
        if self.status.is_some() {
            return Ok(());
        }
        // SAFETY: signal the child process we spawned, not a reused pid while
        // our unreaped child still owns this pid.
        let rc = unsafe { libc::kill(self.pid, libc::SIGKILL) };
        if rc == 0 {
            return Ok(());
        }
        let err = io::Error::last_os_error();
        if err.raw_os_error() == Some(libc::ESRCH) {
            Ok(())
        } else {
            Err(err)
        }
    }
}

fn wait_for_pid(pid: libc::pid_t) -> io::Result<ExitStatus> {
    loop {
        let mut status = 0;
        // SAFETY: waiting on our own child pid and a valid status pointer.
        let rc = unsafe { libc::waitpid(pid, &mut status, 0) };
        if rc == pid {
            return Ok(ExitStatus::from_raw(status));
        }
        if rc == -1 {
            let err = io::Error::last_os_error();
            if err.raw_os_error() == Some(libc::EINTR) {
                continue;
            }
            return Err(err);
        }
        return Err(io::Error::other("waitpid did not return the child pid"));
    }
}

fn waitpid_blocking(pid: libc::pid_t) {
    let _ = wait_for_pid(pid);
}
