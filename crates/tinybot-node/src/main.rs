#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

fn main() {
    let args: Vec<std::ffi::OsString> = std::env::args_os().collect();
    // The installer and uninstaller use this to ask a running tinyBot to quit
    // cleanly before replacing files.
    if args.iter().any(|arg| arg == "--request-quit") {
        let path = tinybot_node::desktop::AppPaths::system().instance_path();
        let requested = tinybot_node::single_instance::request_quit(&path);
        std::process::exit(if requested { 0 } else { 2 });
    }
    if let Some(out) = tinybot_node::selfcheck::from_args(&args) {
        // A GUI-subsystem Windows build has no console of its own. Attaching to
        // the parent console is best effort; `--self-check-out` always works.
        #[cfg(windows)]
        {
            use windows_sys::Win32::System::Console::{ATTACH_PARENT_PROCESS, AttachConsole};
            // SAFETY: no pointers and no shared state; a failure means there is
            // no parent console, which the report handles.
            unsafe {
                AttachConsole(ATTACH_PARENT_PROCESS);
            }
        }
        std::process::exit(tinybot_node::selfcheck::run_and_write(out.as_deref()));
    }
    tinybot_node::run();
}
