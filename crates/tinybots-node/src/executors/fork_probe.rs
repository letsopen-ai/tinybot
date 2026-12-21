//! Test-only helper that runs a child-spawn probe in its own process.
//!
//! The probe registers a `pthread_atfork` child handler that writes a marker
//! byte to an already-open file. A fork+exec spawn runs the handler in the
//! child before exec, while `posix_spawn` never forks from this process and
//! therefore never runs it. Running the probe in a separate test process keeps
//! the process-wide atfork registration and marker descriptor isolated from
//! the rest of the test binary.

use std::fs::File;
use std::io;
use std::os::fd::AsRawFd;
use std::process::Command;
use std::sync::atomic::{AtomicI32, Ordering};

static MARKER_FD: AtomicI32 = AtomicI32::new(-1);

extern "C" fn child_handler() {
    let fd = MARKER_FD.load(Ordering::SeqCst);
    if fd < 0 {
        return;
    }
    let bytes = b"forked\n";
    // SAFETY: write(2) is async-signal-safe and the fd stays open in the
    // parent for the whole probe.
    let _ = unsafe { libc::write(fd, bytes.as_ptr().cast(), bytes.len()) };
}

pub(crate) fn register(marker: &File) {
    MARKER_FD.store(marker.as_raw_fd(), Ordering::SeqCst);
    // SAFETY: the handler only performs an async-signal-safe write to a
    // descriptor opened before registration.
    let rc = unsafe { libc::pthread_atfork(None, None, Some(child_handler)) };
    assert_eq!(rc, 0, "pthread_atfork failed");
}

/// Runs the named helper test in a fresh test-binary process with the probe
/// environment set, and fails with the helper's output if it fails.
pub(crate) fn run_probe(test_filter: &str, case: &str) {
    let exe = std::env::current_exe().expect("current test executable");
    let output = Command::new(exe)
        .arg(test_filter)
        .arg("--test-threads=1")
        .arg("--nocapture")
        .env("TINYBOTS_FORK_PROBE", case)
        .output()
        .expect("run fork probe subprocess");
    assert!(
        output.status.success(),
        "fork probe '{case}' failed (status {:?})\nstdout:\n{}\nstderr:\n{}",
        output.status,
        String::from_utf8_lossy(&output.stdout),
        String::from_utf8_lossy(&output.stderr)
    );
}

pub(crate) fn probe_case(var: &str) -> Option<String> {
    match std::env::var(var) {
        Ok(value) => Some(value),
        Err(std::env::VarError::NotPresent) => None,
        Err(std::env::VarError::NotUnicode(_)) => {
            panic!("{var} is not valid unicode");
        }
    }
}

pub(crate) fn assert_no_fork(marker: &std::path::Path) -> io::Result<()> {
    let bytes = std::fs::read(marker)?;
    assert!(
        bytes.is_empty(),
        "child was spawned through fork: pthread_atfork child handler wrote {:?}",
        String::from_utf8_lossy(&bytes)
    );
    Ok(())
}
