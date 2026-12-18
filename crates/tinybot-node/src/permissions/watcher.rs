//! Settings file watcher with atomic-replace/delete/recreate survival and
//! burst debouncing.
//!
//! This intentionally polls file state rather than relying on a single
//! platform inotify/FSEvents handle on the file itself. Watching the content
//! fingerprint means an atomic rename, a delete + recreate, or a missed
//! platform event cannot leave the engine with a stale notification stream.
//! Correctness still never depends on this watcher: `evaluate` and `snapshot`
//! always re-read the live file.

use std::fs;
use std::io;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};
use std::thread::{self, JoinHandle};
use std::time::{Duration, Instant, SystemTime};

#[cfg(unix)]
use std::os::unix::fs::MetadataExt;

#[derive(Debug, Clone, PartialEq, Eq)]
struct Fingerprint {
    kind: FingerprintKind,
}

#[derive(Debug, Clone, PartialEq, Eq)]
enum FingerprintKind {
    Missing,
    Unreadable(String),
    Content {
        bytes: Vec<u8>,
        modified: Option<SystemTime>,
        identity: u64,
    },
}

fn read_fingerprint(path: &Path) -> Fingerprint {
    let metadata = fs::metadata(path).ok();
    let modified = metadata.as_ref().and_then(|meta| meta.modified().ok());
    #[cfg(unix)]
    let identity = metadata.as_ref().map(MetadataExt::ino).unwrap_or(0);
    #[cfg(not(unix))]
    let identity = 0u64;
    match fs::read(path) {
        Ok(bytes) => Fingerprint {
            kind: FingerprintKind::Content {
                bytes,
                modified,
                identity,
            },
        },
        Err(err) if err.kind() == io::ErrorKind::NotFound => Fingerprint {
            kind: FingerprintKind::Missing,
        },
        Err(err) => Fingerprint {
            kind: FingerprintKind::Unreadable(format!("{:?}", err.kind())),
        },
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct WatcherOptions {
    pub poll_interval: Duration,
    pub debounce: Duration,
}

impl Default for WatcherOptions {
    fn default() -> Self {
        Self {
            poll_interval: Duration::from_millis(40),
            debounce: Duration::from_millis(120),
        }
    }
}

/// Background watcher that bumps the `watch` sender once per debounced change.
pub struct SettingsWatcher {
    stop: Arc<AtomicBool>,
    handle: Option<JoinHandle<()>>,
}

impl SettingsWatcher {
    pub fn spawn(
        path: PathBuf,
        version_tx: tokio::sync::watch::Sender<u64>,
        options: WatcherOptions,
    ) -> Self {
        let stop = Arc::new(AtomicBool::new(false));
        let thread_stop = Arc::clone(&stop);
        let handle = thread::Builder::new()
            .name("tinybot-settings-watch".to_string())
            .spawn(move || {
                let poll_interval = options.poll_interval.max(Duration::from_millis(1));
                let debounce = options.debounce;
                let initial = read_fingerprint(&path);
                let mut published = initial.clone();
                let mut pending = initial;
                let mut pending_since = Instant::now();

                while !thread_stop.load(Ordering::Relaxed) {
                    thread::sleep(poll_interval);
                    if thread_stop.load(Ordering::Relaxed) {
                        break;
                    }
                    let observed = read_fingerprint(&path);
                    if observed != pending {
                        pending = observed;
                        pending_since = Instant::now();
                        continue;
                    }
                    if pending != published && pending_since.elapsed() >= debounce {
                        published = pending.clone();
                        version_tx.send_modify(|version| {
                            *version = version.wrapping_add(1);
                        });
                    }
                }
            })
            .ok();

        Self { stop, handle }
    }
}

impl Drop for SettingsWatcher {
    fn drop(&mut self) {
        self.stop.store(true, Ordering::Relaxed);
        if let Some(handle) = self.handle.take() {
            let _ = handle.join();
        }
    }
}
