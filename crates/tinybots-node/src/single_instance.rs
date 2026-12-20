//! Single-instance guard for the one-process desktop app. The first launch
//! listens on a loopback port written to a small port file in the app's config
//! folder; a second launch sends `show`, waits for the tinybots reply, and only
//! then exits. A crash or another program on a stale port does not stop launch.

use std::fs;
use std::io::{self, Read, Write};
use std::net::{Shutdown, SocketAddr, TcpListener, TcpStream};
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc::{self, Receiver};
use std::thread::{self, JoinHandle};
use std::time::Duration;

const SHOW_COMMAND: &[u8] = b"show\n";
const QUIT_COMMAND: &[u8] = b"quit\n";
/// The reply written by a current instance.
const TINYBOTS_REPLY: &[u8] = b"tinybots\n";
/// Reply written by a pre-rebrand instance. A current launch still accepts it
/// so upgrading while the previous build is running hands over cleanly instead
/// of starting a second instance.
const LEGACY_TINYBOT_REPLY: &[u8] = b"tinybot\n";
const IO_TIMEOUT: Duration = Duration::from_millis(400);
const HANDOVER_GRACE: Duration = Duration::from_millis(100);

pub struct SingleInstance {
    is_primary: bool,
    show_rx: Option<Receiver<()>>,
    quit_rx: Option<Receiver<()>>,
    stop: Arc<AtomicBool>,
    thread: Option<JoinHandle<()>>,
    port: Option<u16>,
    port_path: Option<PathBuf>,
}

impl SingleInstance {
    pub fn acquire(port_path: impl Into<PathBuf>) -> io::Result<Self> {
        let port_path = port_path.into();

        loop {
            if let Some(port) = read_port_file(&port_path)
                && signal_existing(port)
            {
                // The previous instance may be on its way out during a reopen.
                // Wait briefly and check again; if it released the guard, take
                // over as the primary instead of exiting as a second launch.
                thread::sleep(HANDOVER_GRACE);
                if read_port_file(&port_path) == Some(port) && signal_existing(port) {
                    return Ok(Self {
                        is_primary: false,
                        show_rx: None,
                        quit_rx: None,
                        stop: Arc::new(AtomicBool::new(false)),
                        thread: None,
                        port: None,
                        port_path: None,
                    });
                }
                continue;
            }

            let listener = TcpListener::bind(("127.0.0.1", 0))?;
            let port = listener.local_addr()?.port();
            if let Some(parent) = port_path.parent()
                && !parent.as_os_str().is_empty()
            {
                fs::create_dir_all(parent)?;
            }
            fs::write(&port_path, format!("{port}\n"))?;

            let stop = Arc::new(AtomicBool::new(false));
            let stop_thread = Arc::clone(&stop);
            let (show_tx, show_rx) = mpsc::channel::<()>();
            let (quit_tx, quit_rx) = mpsc::channel::<()>();
            let thread = thread::Builder::new()
                .name("tinybots-single-instance".to_string())
                .spawn(move || {
                    loop {
                        let Ok((mut stream, _)) = listener.accept() else {
                            break;
                        };
                        if stop_thread.load(Ordering::SeqCst) {
                            break;
                        }
                        let _ = stream.set_read_timeout(Some(IO_TIMEOUT));
                        let _ = stream.set_write_timeout(Some(IO_TIMEOUT));
                        let mut buf = [0u8; 64];
                        let n = stream.read(&mut buf).unwrap_or(0);
                        if buf[..n].starts_with(QUIT_COMMAND) {
                            if stop_thread.load(Ordering::SeqCst) {
                                break;
                            }
                            let _ = stream.write_all(TINYBOTS_REPLY);
                            let _ = stream.flush();
                            let _ = quit_tx.send(());
                        } else if buf[..n].starts_with(b"show") {
                            if stop_thread.load(Ordering::SeqCst) {
                                break;
                            }
                            let _ = stream.write_all(TINYBOTS_REPLY);
                            let _ = stream.flush();
                            let _ = show_tx.send(());
                        }
                    }
                })?;

            return Ok(Self {
                is_primary: true,
                show_rx: Some(show_rx),
                quit_rx: Some(quit_rx),
                stop,
                thread: Some(thread),
                port: Some(port),
                port_path: Some(port_path),
            });
        }
    }

    pub fn is_primary(&self) -> bool {
        self.is_primary
    }

    pub fn take_show_receiver(&mut self) -> Option<Receiver<()>> {
        self.show_rx.take()
    }

    /// Receives a request from the installer or the running app to quit
    /// cleanly, so an upgrade or uninstall can replace files.
    pub fn take_quit_receiver(&mut self) -> Option<Receiver<()>> {
        self.quit_rx.take()
    }

    /// Stops the listener thread and removes the port file before another copy
    /// is started (for example during a permission-triggered reopen).
    pub fn release(&mut self) {
        self.stop.store(true, Ordering::SeqCst);
        if let Some(port) = self.port.take() {
            let addr = SocketAddr::from(([127, 0, 0, 1], port));
            let _ = TcpStream::connect_timeout(&addr, Duration::from_millis(200));
        }
        if let Some(handle) = self.thread.take() {
            let _ = handle.join();
        }
        if let Some(path) = self.port_path.take() {
            let _ = fs::remove_file(path);
        }
    }
}

impl Drop for SingleInstance {
    fn drop(&mut self) {
        self.release();
    }
}

fn read_port_file(path: &Path) -> Option<u16> {
    let raw = fs::read_to_string(path).ok()?;
    raw.trim().parse::<u16>().ok()
}

fn connect_loopback(port: u16) -> io::Result<TcpStream> {
    let addr = SocketAddr::from(([127, 0, 0, 1], port));
    TcpStream::connect_timeout(&addr, IO_TIMEOUT)
}

/// Asks an existing tinybots on `port` to show its window. Any other program
/// (or no reply) returns false so this launch becomes the primary instance.
fn signal_existing(port: u16) -> bool {
    signal_command(port, SHOW_COMMAND)
}

fn signal_command(port: u16, command: &[u8]) -> bool {
    let Ok(mut stream) = connect_loopback(port) else {
        return false;
    };
    let _ = stream.set_read_timeout(Some(IO_TIMEOUT));
    let _ = stream.set_write_timeout(Some(IO_TIMEOUT));
    if stream.write_all(command).is_err() {
        return false;
    }
    let _ = stream.shutdown(Shutdown::Write);
    let mut buf = [0u8; 64];
    let n = stream.read(&mut buf).unwrap_or(0);
    buf[..n].starts_with(TINYBOTS_REPLY) || buf[..n].starts_with(LEGACY_TINYBOT_REPLY)
}

/// Asks a running tinybots (from its port file) to quit cleanly. Returns true
/// only when a tinybots instance answered, so a script can tell the difference
/// from "no tinybots is running".
pub fn request_quit(port_path: &Path) -> bool {
    read_port_file(port_path).is_some_and(|port| signal_command(port, QUIT_COMMAND))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn first_launch_is_primary_and_second_launch_signals_show() {
        let dir = tempfile::tempdir().expect("tempdir");
        let path = dir.path().join("instance.port");
        let mut primary = SingleInstance::acquire(&path).expect("primary");
        assert!(primary.is_primary());
        let show_rx = primary.take_show_receiver().expect("receiver");

        let second = SingleInstance::acquire(&path).expect("secondary");
        assert!(!second.is_primary());

        show_rx
            .recv_timeout(Duration::from_secs(2))
            .expect("primary received show");
        drop(second);
        let started = std::time::Instant::now();
        drop(primary);
        assert!(started.elapsed() < Duration::from_secs(1));
        assert!(!path.exists(), "port file is removed on exit");
    }

    #[test]
    fn new_launch_takes_over_while_primary_is_exiting() {
        let dir = tempfile::tempdir().expect("tempdir");
        let path = dir.path().join("instance.port");
        let mut primary = SingleInstance::acquire(&path).expect("primary");
        let show_rx = primary.take_show_receiver().expect("receiver");
        let dropper = thread::spawn(move || {
            show_rx
                .recv_timeout(Duration::from_secs(2))
                .expect("primary saw the show signal");
            drop(primary);
        });

        let second = SingleInstance::acquire(&path).expect("second launch");
        dropper.join().expect("dropper thread");
        assert!(
            second.is_primary(),
            "a new launch must take over when the old primary is exiting instead of exiting as a second launch"
        );
        assert!(path.exists(), "the new primary owns the port file");
        drop(second);
        assert!(!path.exists());
    }

    #[test]
    fn release_stops_listener_and_removes_port_file() {
        let dir = tempfile::tempdir().expect("tempdir");
        let path = dir.path().join("instance.port");
        let mut primary = SingleInstance::acquire(&path).expect("primary");
        assert!(path.exists());
        primary.release();
        assert!(!path.exists(), "release removes the port file");
        let next = SingleInstance::acquire(&path).expect("next launch");
        assert!(next.is_primary(), "a released guard allows a new primary");
    }

    #[test]
    fn stale_port_file_does_not_block_primary_launch() {
        let dir = tempfile::tempdir().expect("tempdir");
        let path = dir.path().join("instance.port");
        let closed = TcpListener::bind(("127.0.0.1", 0)).expect("ephemeral port");
        let port = closed.local_addr().expect("addr").port();
        drop(closed);
        fs::write(&path, format!("{port}\n")).expect("stale port file");
        let primary = SingleInstance::acquire(&path).expect("primary");
        assert!(primary.is_primary());
    }

    #[test]
    fn installer_can_ask_the_primary_to_quit_cleanly() {
        let dir = tempfile::tempdir().expect("tempdir");
        let path = dir.path().join("instance.port");
        let mut primary = SingleInstance::acquire(&path).expect("primary");
        let quit_rx = primary.take_quit_receiver().expect("quit receiver");
        assert!(
            request_quit(&path),
            "a running tinybots answers the quit request"
        );
        quit_rx
            .recv_timeout(Duration::from_secs(2))
            .expect("primary received quit");
        assert!(
            !request_quit(&path.join("missing")),
            "no port file means no running tinybots"
        );
        drop(primary);
    }

    #[test]
    fn foreign_program_on_port_does_not_make_second_launch_exit() {
        let dir = tempfile::tempdir().expect("tempdir");
        let path = dir.path().join("instance.port");
        let foreign = TcpListener::bind(("127.0.0.1", 0)).expect("foreign port");
        let port = foreign.local_addr().expect("addr").port();
        fs::write(&path, format!("{port}\n")).expect("port file");
        let foreign_thread = thread::spawn(move || {
            let (mut stream, _) = foreign.accept().expect("foreign accept");
            let mut buf = [0u8; 64];
            let _ = stream.read(&mut buf);
            let _ = stream.write_all(b"not tinybot\n");
        });

        let primary = SingleInstance::acquire(&path).expect("primary");
        foreign_thread.join().expect("foreign thread");
        assert!(
            primary.is_primary(),
            "second launch must wait for a tinybots reply and not exit on a foreign port"
        );
    }

    #[test]
    fn legacy_reply_still_counts_as_a_running_instance() {
        let listener = TcpListener::bind(("127.0.0.1", 0)).expect("legacy port");
        let port = listener.local_addr().expect("addr").port();
        let legacy = thread::spawn(move || {
            let (mut stream, _) = listener.accept().expect("legacy accept");
            let mut buf = [0u8; 64];
            let _ = stream.read(&mut buf);
            let _ = stream.write_all(b"tinybot\n");
        });

        assert!(
            signal_command(port, SHOW_COMMAND),
            "a pre-rebrand instance must still be recognised during the upgrade launch"
        );
        legacy.join().expect("legacy thread");
    }
}
