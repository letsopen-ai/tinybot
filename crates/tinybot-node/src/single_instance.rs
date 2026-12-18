//! Single-instance guard for the one-process desktop app. The first launch
//! listens on a loopback port written to a small port file; a second launch
//! sends `show`, causing the running app to open and focus its settings window.

use std::fs;
use std::io::{self, Read, Write};
use std::net::{SocketAddr, TcpListener, TcpStream};
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc::{self, Receiver};
use std::thread::{self, JoinHandle};
use std::time::Duration;

const SHOW_COMMAND: &[u8] = b"show\n";

pub struct SingleInstance {
    is_primary: bool,
    show_rx: Option<Receiver<()>>,
    stop: Arc<AtomicBool>,
    thread: Option<JoinHandle<()>>,
    port_path: Option<PathBuf>,
}

impl SingleInstance {
    pub fn acquire(port_path: impl Into<PathBuf>) -> io::Result<Self> {
        let port_path = port_path.into();

        if let Some(port) = read_port_file(&port_path)
            && let Ok(mut stream) = connect_loopback(port)
        {
            let _ = stream.write_all(SHOW_COMMAND);
            let _ = stream.shutdown(std::net::Shutdown::Write);
            return Ok(Self {
                is_primary: false,
                show_rx: None,
                stop: Arc::new(AtomicBool::new(false)),
                thread: None,
                port_path: None,
            });
        }

        let _ = fs::remove_file(&port_path);
        let listener = TcpListener::bind(("127.0.0.1", 0))?;
        let port = listener.local_addr()?.port();
        if let Some(parent) = port_path.parent()
            && !parent.as_os_str().is_empty()
        {
            fs::create_dir_all(parent)?;
        }
        fs::write(&port_path, format!("{port}\n"))?;
        listener.set_nonblocking(true)?;

        let stop = Arc::new(AtomicBool::new(false));
        let stop_thread = Arc::clone(&stop);
        let (show_tx, show_rx) = mpsc::channel::<()>();
        let thread = thread::Builder::new()
            .name("tinybot-single-instance".to_string())
            .spawn(move || {
                while !stop_thread.load(Ordering::SeqCst) {
                    match listener.accept() {
                        Ok((mut stream, _)) => {
                            let _ = stream.set_read_timeout(Some(Duration::from_millis(150)));
                            let mut buf = [0u8; 64];
                            let n = stream.read(&mut buf).unwrap_or(0);
                            if buf[..n].starts_with(b"show") {
                                let _ = show_tx.send(());
                            }
                        }
                        Err(err) if err.kind() == io::ErrorKind::WouldBlock => {
                            thread::sleep(Duration::from_millis(10));
                        }
                        Err(_) => break,
                    }
                }
            })?;

        Ok(Self {
            is_primary: true,
            show_rx: Some(show_rx),
            stop,
            thread: Some(thread),
            port_path: Some(port_path),
        })
    }

    pub fn is_primary(&self) -> bool {
        self.is_primary
    }

    pub fn take_show_receiver(&mut self) -> Option<Receiver<()>> {
        self.show_rx.take()
    }
}

impl Drop for SingleInstance {
    fn drop(&mut self) {
        self.stop.store(true, Ordering::SeqCst);
        if let Some(handle) = self.thread.take() {
            let _ = handle.join();
        }
        if let Some(path) = self.port_path.take() {
            let _ = fs::remove_file(path);
        }
    }
}

fn read_port_file(path: &Path) -> Option<u16> {
    let raw = fs::read_to_string(path).ok()?;
    raw.trim().parse::<u16>().ok()
}

fn connect_loopback(port: u16) -> io::Result<TcpStream> {
    let addr = SocketAddr::from(([127, 0, 0, 1], port));
    TcpStream::connect_timeout(&addr, Duration::from_millis(400))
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
        drop(primary);
        assert!(!path.exists(), "port file is removed on exit");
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
}
