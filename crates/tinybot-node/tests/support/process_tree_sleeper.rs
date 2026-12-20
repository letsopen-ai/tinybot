//! Tiny sleeper used only by the Windows process-tree tests (std only).
//!
//! The parent spawns one child and writes both process ids to the given file
//! before waiting. Both processes are ordinary Rust binaries, so the test does
//! not depend on PowerShell or shell start time. The child inherits the parent's
//! Job Object, which is what the product uses to end a whole process tree.

use std::env;
use std::fs;
use std::process::{self, Command, Stdio};
use std::thread;
use std::time::Duration;

const CHILD_LIFETIME: Duration = Duration::from_secs(300);

fn main() {
    let args: Vec<String> = env::args().collect();
    if args.iter().any(|arg| arg == "--child") {
        thread::sleep(CHILD_LIFETIME);
        return;
    }

    let pid_file = args
        .iter()
        .position(|arg| arg == "--pid-file")
        .and_then(|index| args.get(index + 1))
        .expect("process-tree sleeper needs --pid-file <path>");

    let exe = env::current_exe().expect("current executable");
    let mut child = Command::new(exe)
        .arg("--child")
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
        .expect("spawn the sleeper child");
    let child_id = child.id();
    let parent_id = process::id();

    // Publish atomically so the test never reads a partial line.
    let partial = format!("{pid_file}.tmp");
    fs::write(&partial, format!("{parent_id} {child_id}\n")).expect("write the pid file");
    fs::rename(&partial, pid_file).expect("publish the pid file");

    let status = child.wait().expect("wait for the sleeper child");
    process::exit(status.code().unwrap_or(1));
}
