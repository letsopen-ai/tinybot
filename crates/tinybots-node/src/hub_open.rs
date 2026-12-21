//! The tray "Open tinybots" action: open the paired Hub address in the default
//! browser (design v7 §5.1; addendum 2026-12-16 tray decision).
//!
//! Only the address saved by pairing is used, and only after it parses as a
//! plain `http`/`https` URL with a host and no embedded credentials. The opener
//! starts the platform's URL handler directly: no shell, no command string, and
//! the validated URL as a single argument.

use std::io;
use std::process::{Command, Stdio};
use std::sync::Arc;

/// Longest Hub address the tray will hand to the browser. Pairing writes a much
/// shorter one; the limit only keeps a hand-edited file from being interesting.
pub const MAX_HUB_URL_LEN: usize = 2048;

/// Opens one already-validated URL externally. Tests inject a fake so no browser
/// is started.
pub trait UrlOpener: Send + Sync {
    fn open(&self, url: &str) -> Result<(), String>;
}

/// The default browser through the platform URL handler.
#[derive(Debug, Default, Clone, Copy)]
pub struct SystemUrlOpener;

impl UrlOpener for SystemUrlOpener {
    fn open(&self, url: &str) -> Result<(), String> {
        // Defence in depth: never start a handler for anything but the saved,
        // validated Hub address.
        let Some(url) = safe_hub_url(url) else {
            return Err("The saved Hub address is not a valid http(s) address.".to_string());
        };
        let mut command = platform_command(&url);
        command
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null());
        let label = format!("tinybots could not finish opening {url}");
        match spawn_and_reap(command, &label, |message| eprintln!("{message}")) {
            Ok(_pid) => Ok(()),
            Err(err) => Err(format!(
                "Could not open {url} in the browser: {err}. Open it yourself, or check the Hub address in the tinybots web app."
            )),
        }
    }
}

/// Starts `command` and hands the child to a short-lived named thread that
/// waits for it. The calling thread never waits, and no zombie stays behind for
/// the rest of the app's life. A non-zero exit is reported through `report` and
/// never reaches the tray.
fn spawn_and_reap(
    mut command: Command,
    label: &str,
    report: impl Fn(String) + Send + Sync + 'static,
) -> io::Result<u32> {
    let mut child = command.spawn()?;
    let pid = child.id();
    let label = label.to_string();
    let report: Arc<dyn Fn(String) + Send + Sync> = Arc::new(report);
    let thread_label = label.clone();
    let thread_report = Arc::clone(&report);
    let spawned = std::thread::Builder::new()
        .name("tinybots-open-hub".to_string())
        .spawn(move || match child.wait() {
            Ok(status) if status.success() => {}
            Ok(status) => thread_report(format!("{thread_label}: the opener exited with {status}")),
            Err(err) => thread_report(format!(
                "{thread_label}: could not wait for the opener: {err}"
            )),
        });
    if let Err(err) = spawned {
        // Nothing waits on the child then, but the browser still opened; a new
        // thread is a far bigger problem than one unreaped child.
        report(format!("{label}: could not start the reaper thread: {err}"));
    }
    Ok(pid)
}

/// The opener for this platform: `/usr/bin/open` on macOS, the URL handler on
/// Windows and `xdg-open` on Linux. None of them goes through a shell.
pub fn system_url_opener() -> Arc<dyn UrlOpener> {
    Arc::new(SystemUrlOpener)
}

fn platform_command(url: &str) -> Command {
    #[cfg(target_os = "macos")]
    {
        let mut command = Command::new("/usr/bin/open");
        command.arg(url);
        command
    }
    #[cfg(target_os = "windows")]
    {
        let mut command = Command::new("rundll32.exe");
        command.arg("url.dll,FileProtocolHandler").arg(url);
        command
    }
    #[cfg(not(any(target_os = "macos", target_os = "windows")))]
    {
        let mut command = Command::new("xdg-open");
        command.arg(url);
        command
    }
}

/// Returns the canonical URL when `raw` is a plain `http`/`https` address with a
/// host and no embedded credentials, otherwise `None`.
pub fn safe_hub_url(raw: &str) -> Option<String> {
    if raw.len() > MAX_HUB_URL_LEN {
        return None;
    }
    let trimmed = raw.trim();
    if trimmed.is_empty()
        || trimmed
            .chars()
            .any(|ch| ch.is_control() || ch.is_whitespace())
    {
        return None;
    }
    let url = url::Url::parse(trimmed).ok()?;
    if !matches!(url.scheme(), "http" | "https") {
        return None;
    }
    let host = url.host_str()?;
    if host.is_empty() {
        return None;
    }
    // Reject an embedded user info part (`https://user:password@host`): a
    // saved Hub address never carries credentials, and a hand-edited one must
    // not hand them to the browser.
    let authority = trimmed
        .split_once("://")
        .map(|(_scheme, rest)| rest)
        .unwrap_or(trimmed);
    let authority = authority.split(['/', '?', '#']).next().unwrap_or_default();
    if authority.contains('@') {
        return None;
    }
    Some(url.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn plain_http_and_https_addresses_are_accepted() {
        assert_eq!(
            safe_hub_url("https://tinybots.example.com").as_deref(),
            Some("https://tinybots.example.com/")
        );
        assert_eq!(
            safe_hub_url(" http://127.0.0.1:8787 ").as_deref(),
            Some("http://127.0.0.1:8787/")
        );
    }

    #[test]
    fn non_http_or_credentialed_addresses_are_refused() {
        for raw in [
            "",
            "   ",
            "javascript:alert(1)",
            "file:///etc/passwd",
            "ftp://example.com",
            "data:text/plain,hi",
            "https://user:hunter2@example.com",
            "https://user@example.com",
            "https://",
            "example.com",
            "https://example.com/with space",
            "https://example.com/\nsecond-line",
        ] {
            assert!(safe_hub_url(raw).is_none(), "accepted {raw:?}");
        }
        let too_long = format!("https://example.com/{}", "a".repeat(MAX_HUB_URL_LEN));
        assert!(safe_hub_url(&too_long).is_none());
    }

    #[test]
    fn the_system_opener_refuses_an_unvalidated_address_without_starting_anything() {
        let err = SystemUrlOpener
            .open("javascript:alert(1)")
            .expect_err("must refuse");
        assert!(err.contains("not a valid http(s) address"), "{err}");
    }

    #[cfg(unix)]
    fn child_is_gone(pid: u32) -> bool {
        // A zombie still answers a signal-0 probe, so this is only true once
        // the reaper thread has collected the child.
        let probe = unsafe { libc::kill(pid as libc::pid_t, 0) };
        probe == -1 && std::io::Error::last_os_error().raw_os_error() == Some(libc::ESRCH)
    }

    #[cfg(unix)]
    fn wait_until_gone(pid: u32) {
        let deadline = std::time::Instant::now() + std::time::Duration::from_secs(10);
        while std::time::Instant::now() < deadline {
            if child_is_gone(pid) {
                return;
            }
            std::thread::sleep(std::time::Duration::from_millis(10));
        }
        panic!("child {pid} was never reaped");
    }

    #[cfg(unix)]
    #[test]
    fn a_spawned_opener_child_is_reaped_off_the_calling_thread() {
        let logged = Arc::new(std::sync::Mutex::new(Vec::new()));
        let mut command = Command::new("/bin/sh");
        // A harmless stand-in for the browser: it runs for a moment and exits.
        command
            .arg("-c")
            .arg("sleep 1; exit 7")
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null());
        let sink = Arc::clone(&logged);
        let started = std::time::Instant::now();
        let pid = spawn_and_reap(command, "test opener", move |message| {
            sink.lock().expect("log").push(message);
        })
        .expect("spawn");
        assert!(
            started.elapsed() < std::time::Duration::from_millis(500),
            "the caller waited for the child: {:?}",
            started.elapsed()
        );

        // The named reaper thread ends the child, so no zombie is left behind.
        wait_until_gone(pid);
        let deadline = std::time::Instant::now() + std::time::Duration::from_secs(5);
        while logged.lock().expect("log").is_empty() && std::time::Instant::now() < deadline {
            std::thread::sleep(std::time::Duration::from_millis(10));
        }
        let messages = logged.lock().expect("log").clone();
        assert_eq!(messages.len(), 1, "one failure report: {messages:?}");
        assert!(messages[0].contains("exited with"), "{messages:?}");
    }

    #[cfg(unix)]
    #[test]
    fn a_clean_opener_exit_is_reaped_without_a_report() {
        let logged = Arc::new(std::sync::Mutex::new(Vec::new()));
        let sink = Arc::clone(&logged);
        let mut command = Command::new("/bin/sh");
        command
            .arg("-c")
            .arg("exit 0")
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null());
        let pid = spawn_and_reap(command, "test opener", move |message| {
            sink.lock().expect("log").push(message);
        })
        .expect("spawn");
        wait_until_gone(pid);
        assert!(
            logged.lock().expect("log").is_empty(),
            "a clean exit is not reported"
        );
    }
}
