//! Settings file watcher with atomic-replace/delete/recreate survival and
//! burst debouncing.
//!
//! Metadata is polled about once a second by default. The settings file is
//! read only when that metadata changes, and shutdown wakes the watcher
//! immediately through a stop channel. Correctness still never depends on
//! this watcher: `evaluate` and `snapshot` always re-read the live file.

use std::fs;
use std::io;
use std::path::{Path, PathBuf};
use std::sync::mpsc::{self, RecvTimeoutError};
use std::thread::{self, JoinHandle};
use std::time::{Duration, Instant, SystemTime};

#[cfg(unix)]
use std::os::unix::fs::MetadataExt;

#[derive(Debug, Clone, PartialEq, Eq)]
enum MetadataFingerprint {
    Missing,
    Unreadable(String),
    Present {
        len: u64,
        modified: Option<SystemTime>,
        identity: u64,
    },
}

#[derive(Debug, Clone, PartialEq, Eq)]
enum ContentFingerprint {
    Missing,
    Unreadable(String),
    Content {
        bytes: Vec<u8>,
        metadata: MetadataFingerprint,
    },
}

fn read_metadata(path: &Path) -> MetadataFingerprint {
    match fs::metadata(path) {
        Ok(metadata) => {
            #[cfg(unix)]
            let identity = metadata.ino();
            #[cfg(not(unix))]
            let identity = 0u64;
            MetadataFingerprint::Present {
                len: metadata.len(),
                modified: metadata.modified().ok(),
                identity,
            }
        }
        Err(err) if err.kind() == io::ErrorKind::NotFound => MetadataFingerprint::Missing,
        Err(err) => MetadataFingerprint::Unreadable(format!("{:?}", err.kind())),
    }
}

fn read_content(path: &Path) -> ContentFingerprint {
    let metadata = read_metadata(path);
    match fs::read(path) {
        Ok(bytes) => ContentFingerprint::Content { bytes, metadata },
        Err(err) if err.kind() == io::ErrorKind::NotFound => ContentFingerprint::Missing,
        Err(err) => ContentFingerprint::Unreadable(format!("{:?}", err.kind())),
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
            poll_interval: Duration::from_secs(1),
            debounce: Duration::from_millis(120),
        }
    }
}

/// Background watcher that bumps the `watch` sender once per debounced change.
pub struct SettingsWatcher {
    stop_tx: Option<mpsc::Sender<()>>,
    handle: Option<JoinHandle<()>>,
}

impl SettingsWatcher {
    pub fn spawn(
        path: PathBuf,
        version_tx: tokio::sync::watch::Sender<u64>,
        options: WatcherOptions,
    ) -> Self {
        let (stop_tx, stop_rx) = mpsc::channel();
        let handle = thread::Builder::new()
            .name("tinybots-settings-watch".to_string())
            .spawn(move || run(path, version_tx, options, stop_rx))
            .ok();
        Self {
            stop_tx: Some(stop_tx),
            handle,
        }
    }
}

fn run(
    path: PathBuf,
    version_tx: tokio::sync::watch::Sender<u64>,
    options: WatcherOptions,
    stop_rx: mpsc::Receiver<()>,
) {
    let poll_interval = options.poll_interval.max(Duration::from_millis(1));
    let debounce = options.debounce;
    let mut last_metadata = read_metadata(&path);
    let initial = read_content(&path);
    let mut published = initial.clone();
    let mut pending = initial;
    let mut pending_since = Instant::now();
    let mut next_poll = Instant::now() + poll_interval;

    loop {
        let now = Instant::now();
        let wait = if pending != published {
            let until_debounce = debounce.saturating_sub(pending_since.elapsed());
            let until_poll = next_poll.saturating_duration_since(now);
            until_debounce.min(until_poll)
        } else {
            next_poll.saturating_duration_since(now)
        }
        .max(Duration::from_millis(1));

        match stop_rx.recv_timeout(wait) {
            Ok(()) | Err(RecvTimeoutError::Disconnected) => break,
            Err(RecvTimeoutError::Timeout) => {}
        }

        let now = Instant::now();
        if now >= next_poll {
            let observed_metadata = read_metadata(&path);
            if observed_metadata != last_metadata {
                last_metadata = observed_metadata;
                let observed = read_content(&path);
                if observed != pending {
                    pending = observed;
                    pending_since = Instant::now();
                }
            }
            next_poll = now + poll_interval;
        }

        if pending != published && pending_since.elapsed() >= debounce {
            published = pending.clone();
            version_tx.send_modify(|version| {
                *version = version.wrapping_add(1);
            });
        }
    }
}

impl Drop for SettingsWatcher {
    fn drop(&mut self) {
        if let Some(stop_tx) = self.stop_tx.take() {
            let _ = stop_tx.send(());
        }
        if let Some(handle) = self.handle.take() {
            let _ = handle.join();
        }
    }
}
