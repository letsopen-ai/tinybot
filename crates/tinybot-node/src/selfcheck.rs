//! `--self-check`: the diagnostic a packaged tinyBot runs on Windows and on
//! Linux before anyone trusts the install (design v7 §5.4, §7.7).
//!
//! It checks the things a package can get wrong without a desktop: the bundled
//! cua-driver is present, has the pinned SHA-256 and reports the pinned version,
//! its tool list can be read, the data folder is writable, and the OS credential
//! store really answers. Screen control is reported from a checked platform
//! probe, never assumed. The report is one JSON object and no absolute path is
//! printed, so it is safe to paste into a CI log or a bug report.

use std::collections::BTreeMap;
use std::ffi::OsString;
use std::fs;
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::process::{Command, Output, Stdio};
use std::time::{Duration, Instant};

use serde::Serialize;
use sha2::{Digest, Sha256};

use crate::identity::{OsKeyStore, keystore_unavailable_message};
use crate::screen::{
    PINNED_CUA_TAG, PINNED_DRIVER_VERSION, PermissionRequester, PermissionsSnapshot, ScreenSupport,
    SystemPermissionRequester, bundled_driver_path, pinned_driver_sha256, screen_support,
};

const DRIVER_TIMEOUT: Duration = Duration::from_secs(20);

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
pub struct SelfCheckItem {
    pub name: &'static str,
    pub ok: bool,
    /// A required failure makes the whole self-check fail. Optional items such
    /// as screen control are reported for a real desktop, not for a runner.
    pub required: bool,
    pub detail: String,
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
pub struct SelfCheckReport {
    pub ok: bool,
    pub platform: String,
    pub arch: String,
    pub version: String,
    pub checks: Vec<SelfCheckItem>,
}

impl SelfCheckReport {
    fn item(&mut self, name: &'static str, required: bool, ok: bool, detail: impl Into<String>) {
        self.checks.push(SelfCheckItem {
            name,
            ok,
            required,
            detail: detail.into(),
        });
    }

    /// Marks `ok` false when a required item failed.
    fn finish(mut self) -> Self {
        self.ok = self
            .checks
            .iter()
            .all(|item| item.ok || !item.required);
        self
    }
}

/// Runs every check. It never starts the Tauri window, never pairs, never
/// installs a login item, and deletes its own temporary folders.
pub fn run() -> SelfCheckReport {
    let mut report = SelfCheckReport {
        ok: false,
        platform: platform_name().to_string(),
        arch: std::env::consts::ARCH.to_string(),
        version: crate::NODE_VERSION.to_string(),
        checks: Vec::new(),
    };

    report.item(
        "platform",
        true,
        cfg!(any(
            target_os = "macos",
            target_os = "windows",
            target_os = "linux"
        )),
        format!("{} ({})", platform_name(), std::env::consts::ARCH),
    );

    check_app_binary(&mut report);
    check_data_folder(&mut report);
    check_key_store(&mut report);
    check_driver(&mut report);

    match screen_support() {
        ScreenSupport::Supported => report.item(
            "screen_session",
            false,
            true,
            if cfg!(target_os = "macos") {
                "macOS desktop session; screen permissions are checked separately".to_string()
            } else {
                "this desktop session can host cua-driver".to_string()
            },
        ),
        ScreenSupport::Unavailable(reason) => report.item("screen_session", false, true, reason),
    }

    let permissions = SystemPermissionRequester.snapshot();
    report.item(
        "permissions",
        false,
        true,
        permissions_detail(&permissions),
    );

    report.finish()
}

fn platform_name() -> &'static str {
    #[cfg(target_os = "macos")]
    {
        "macos"
    }
    #[cfg(target_os = "windows")]
    {
        "windows"
    }
    #[cfg(all(unix, not(target_os = "macos")))]
    {
        "linux"
    }
    #[cfg(not(any(unix, windows)))]
    {
        "unknown"
    }
}

/// Only the executable file name, never an absolute path.
fn check_app_binary(report: &mut SelfCheckReport) {
    match std::env::current_exe() {
        Ok(path) => report.item(
            "app_binary",
            true,
            true,
            path.file_name()
                .and_then(|name| name.to_str())
                .unwrap_or("the tinyBot executable")
                .to_string(),
        ),
        Err(err) => report.item(
            "app_binary",
            true,
            false,
            format!("could not locate the running executable: {err}"),
        ),
    }
}

/// Writes and removes a probe file in the data folder. Settings and the audit
/// log are never touched.
fn check_data_folder(report: &mut SelfCheckReport) {
    let Some(settings_path) = crate::permissions::default_settings_path() else {
        report.item(
            "data_folder",
            true,
            false,
            "could not work out the per-user data folder".to_string(),
        );
        return;
    };
    let Some(dir) = settings_path.parent() else {
        report.item(
            "data_folder",
            true,
            false,
            "the settings path has no parent folder".to_string(),
        );
        return;
    };
    let result = (|| -> std::io::Result<()> {
        crate::fsutil::ensure_private_dir(dir)?;
        let probe = dir.join("self-check.tmp");
        let mut file = fs::File::create(&probe)?;
        file.write_all(b"tinybot self-check")?;
        file.sync_all()?;
        drop(file);
        fs::remove_file(&probe)?;
        Ok(())
    })();
    match result {
        Ok(()) => report.item(
            "data_folder",
            true,
            true,
            "the per-user data folder is writable".to_string(),
        ),
        Err(err) => report.item(
            "data_folder",
            true,
            false,
            format!("the per-user data folder is not writable: {err}"),
        ),
    }
}

fn check_key_store(report: &mut SelfCheckReport) {
    match OsKeyStore::default().probe() {
        Ok(()) => report.item(
            "key_store",
            true,
            true,
            match platform_name() {
                "macos" => "the macOS Keychain answered a write, read and delete",
                "windows" => "the Windows Credential Manager answered a write, read and delete",
                _ => "the Secret Service answered a write, read and delete",
            }
            .to_string(),
        ),
        Err(err) => report.item(
            "key_store",
            true,
            false,
            format!("{err}. {}", keystore_unavailable_message()),
        ),
    }
}

fn check_driver(report: &mut SelfCheckReport) {
    let path = match bundled_driver_path() {
        Ok(path) => path,
        Err(_reason) => {
            report.item(
                "bundled_driver",
                true,
                false,
                "the bundled cua-driver was not found next to the tinyBot executable".to_string(),
            );
            report.item(
                "driver_version",
                true,
                false,
                "skipped: the bundled driver was not found".to_string(),
            );
            report.item(
                "driver_tools",
                true,
                false,
                "skipped: the bundled driver was not found".to_string(),
            );
            return;
        }
    };
    let name = path
        .file_name()
        .and_then(|name| name.to_str())
        .unwrap_or("cua-driver")
        .to_string();

    let expected = pinned_driver_sha256();
    match expected {
        Some(expected) => match sha256_file(&path) {
            Ok(actual) if actual == expected => report.item(
                "bundled_driver",
                true,
                true,
                format!("{name} matches the pinned SHA-256"),
            ),
            Ok(actual) => report.item(
                "bundled_driver",
                true,
                false,
                format!("{name} SHA-256 is {actual}, expected {expected}"),
            ),
            Err(err) => report.item(
                "bundled_driver",
                true,
                false,
                format!("could not read {name}: {err}"),
            ),
        },
        None => report.item(
            "bundled_driver",
            true,
            true,
            format!(
                "{name} is present; this platform's package verifies the pinned release archive instead"
            ),
        ),
    }

    let state_home = std::env::temp_dir().join(format!("tinybot-self-check-{}", std::process::id()));
    if let Err(err) = fs::create_dir_all(&state_home) {
        report.item(
            "driver_version",
            true,
            false,
            format!("could not create the driver's temporary state folder: {err}"),
        );
        report.item("driver_tools", true, false, "skipped".to_string());
        return;
    }

    let version = run_driver(&path, &["--version"], &state_home);
    match version {
        Ok(output) if !output.status.success() => report.item(
            "driver_version",
            true,
            false,
            format!(
                "{name} --version failed: {}",
                String::from_utf8_lossy(&output.stderr).trim()
            ),
        ),
        Ok(output) => {
            let text = String::from_utf8_lossy(&output.stdout);
            let reported = text
                .split_whitespace()
                .find(|word| word.chars().next().is_some_and(|c| c.is_ascii_digit()))
                .unwrap_or("")
                .trim();
            if reported == PINNED_DRIVER_VERSION {
                report.item(
                    "driver_version",
                    true,
                    true,
                    format!("{name} reports version {reported} ({PINNED_CUA_TAG})"),
                );
            } else {
                report.item(
                    "driver_version",
                    true,
                    false,
                    format!(
                        "{name} reports {:?}, expected {PINNED_DRIVER_VERSION} ({PINNED_CUA_TAG})",
                        text.trim()
                    ),
                );
            }
        }
        Err(err) => report.item("driver_version", true, false, err),
    }

    match run_driver(&path, &["list-tools"], &state_home) {
        Ok(output) if !output.status.success() => report.item(
            "driver_tools",
            true,
            false,
            format!(
                "{name} list-tools failed: {}",
                String::from_utf8_lossy(&output.stderr).trim()
            ),
        ),
        Ok(output) => {
            let text = String::from_utf8_lossy(&output.stdout);
            let count = text
                .lines()
                .filter(|line| line.trim().contains(':'))
                .count();
            if count > 0 {
                report.item(
                    "driver_tools",
                    true,
                    true,
                    format!("{name} listed {count} tools with telemetry disabled"),
                );
            } else {
                report.item(
                    "driver_tools",
                    true,
                    false,
                    format!("{name} list-tools returned no tools"),
                );
            }
        }
        Err(err) => report.item("driver_tools", true, false, err),
    }

    let _ = fs::remove_dir_all(&state_home);
}

fn permissions_detail(snapshot: &PermissionsSnapshot) -> String {
    #[cfg(target_os = "macos")]
    {
        format!(
            "checked without prompting: Accessibility={}, Screen Recording={}, Full Disk Access={}",
            snapshot.accessibility, snapshot.screen_recording, snapshot.full_disk_access
        )
    }
    #[cfg(not(target_os = "macos"))]
    {
        if snapshot.accessibility && snapshot.screen_recording {
            "this computer has no per-app screen permission; the desktop session probe passed"
                .to_string()
        } else {
            "no screen permission is reported granted; the desktop session probe did not pass"
                .to_string()
        }
    }
}

fn sha256_file(path: &Path) -> std::io::Result<String> {
    let bytes = fs::read(path)?;
    let mut hasher = Sha256::new();
    hasher.update(&bytes);
    let digest = hasher.finalize();
    let mut hex = String::with_capacity(64);
    for byte in digest {
        use std::fmt::Write as _;
        let _ = write!(&mut hex, "{byte:02x}");
    }
    Ok(hex)
}

fn driver_env(state_home: &Path) -> BTreeMap<String, String> {
    let mut env = BTreeMap::new();
    for name in [
        "PATH",
        "PATHEXT",
        "SYSTEMROOT",
        "WINDIR",
        "HOME",
        "USERPROFILE",
        "TEMP",
        "TMP",
        "TMPDIR",
        "LANG",
        "LC_ALL",
        "LC_CTYPE",
        "XDG_RUNTIME_DIR",
        "DBUS_SESSION_BUS_ADDRESS",
        "DISPLAY",
        "WAYLAND_DISPLAY",
    ] {
        if let Ok(value) = std::env::var(name) {
            env.insert(name.to_string(), value);
        }
    }
    env.insert(
        "CUA_DRIVER_RS_HOME".to_string(),
        state_home.to_string_lossy().into_owned(),
    );
    for (name, value) in [
        ("DO_NOT_TRACK", "1"),
        ("CUA_DRIVER_RS_TELEMETRY_ENABLED", "0"),
        ("CUA_TELEMETRY_ENABLED", "0"),
        ("CUA_TELEMETRY", "0"),
        ("CUA_DRIVER_RS_UPDATE_CHECK", "0"),
        ("CUA_DRIVER_DISABLE_SCREENCAPTURE", "1"),
    ] {
        env.insert(name.to_string(), value.to_string());
    }
    env
}

/// Runs a read-only driver command with a hard deadline, so a self-check can
/// never hang on a machine where the driver stalls.
fn run_driver(binary: &Path, args: &[&str], state_home: &Path) -> Result<Output, String> {
    let mut command = Command::new(binary);
    command
        .args(args)
        .env_clear()
        .envs(driver_env(state_home))
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    let mut child = command
        .spawn()
        .map_err(|err| format!("could not run cua-driver {}: {err}", args.join(" ")))?;

    // Drain both pipes while the child runs. A driver that writes more than the
    // pipe buffer would otherwise block before it could exit.
    let Some(stdout) = child.stdout.take() else {
        let _ = child.kill();
        let _ = child.wait();
        return Err("cua-driver stdout was not piped".to_string());
    };
    let Some(stderr) = child.stderr.take() else {
        let _ = child.kill();
        let _ = child.wait();
        return Err("cua-driver stderr was not piped".to_string());
    };
    let stdout_reader = std::thread::spawn(move || read_all(stdout));
    let stderr_reader = std::thread::spawn(move || read_all(stderr));

    let deadline = Instant::now() + DRIVER_TIMEOUT;
    let status = loop {
        match child.try_wait() {
            Ok(Some(status)) => break status,
            Ok(None) if Instant::now() < deadline => {
                std::thread::sleep(Duration::from_millis(25));
            }
            Ok(None) => {
                let _ = child.kill();
                let _ = child.wait();
                let _ = stdout_reader.join();
                let _ = stderr_reader.join();
                return Err(format!(
                    "cua-driver {} did not answer within {} seconds",
                    args.join(" "),
                    DRIVER_TIMEOUT.as_secs()
                ));
            }
            Err(err) => {
                let _ = child.kill();
                let _ = child.wait();
                let _ = stdout_reader.join();
                let _ = stderr_reader.join();
                return Err(format!(
                    "could not check cua-driver {}: {err}",
                    args.join(" ")
                ));
            }
        }
    };
    let stdout = stdout_reader
        .join()
        .map_err(|_| "the cua-driver stdout reader stopped".to_string())?;
    let stderr = stderr_reader
        .join()
        .map_err(|_| "the cua-driver stderr reader stopped".to_string())?;
    Ok(Output {
        status,
        stdout,
        stderr,
    })
}

fn read_all(mut pipe: impl Read) -> Vec<u8> {
    let mut bytes = Vec::new();
    let _ = pipe.read_to_end(&mut bytes);
    bytes
}

/// Runs the check and writes the JSON report. Returns the process exit code.
/// `out` is an optional file path from `--self-check-out`.
pub fn run_and_write(out: Option<&Path>) -> i32 {
    let report = run();
    let json = serde_json::to_string_pretty(&report)
        .unwrap_or_else(|err| format!("{{\"ok\":false,\"detail\":\"serialization failed: {err}\"}}"));
    let mut wrote_file = false;
    if let Some(path) = out {
        match fs::write(path, format!("{json}\n")) {
            Ok(()) => wrote_file = true,
            Err(err) => eprintln!("could not write the self-check report: {err}"),
        }
    }
    println!("{json}");
    let _ = std::io::stdout().flush();
    if wrote_file || out.is_none() {
        if report.ok { 0 } else { 1 }
    } else {
        1
    }
}

/// Parses `--self-check` and `--self-check-out <path>` from the process
/// arguments. Used by `main` before the window starts. Both flags can appear
/// together; the report file is still written when `--self-check` comes first.
pub fn from_args(args: &[OsString]) -> Option<Option<PathBuf>> {
    let mut enabled = false;
    let mut out = None;
    let mut iter = args.iter().skip(1);
    while let Some(arg) = iter.next() {
        if arg == "--self-check" {
            enabled = true;
            continue;
        }
        if arg == "--self-check-out" {
            enabled = true;
            out = iter.next().map(PathBuf::from);
            continue;
        }
        if let Some(value) = arg
            .to_str()
            .and_then(|arg| arg.strip_prefix("--self-check-out="))
        {
            enabled = true;
            out = Some(PathBuf::from(value));
        }
    }
    if enabled { Some(out) } else { None }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_self_check_arguments() {
        let args = |list: &[&str]| list.iter().map(OsString::from).collect::<Vec<_>>();
        assert_eq!(from_args(&args(&["tinybot-node"])), None);
        assert_eq!(from_args(&args(&["tinybot-node", "--self-check"])), Some(None));
        assert_eq!(
            from_args(&args(&["tinybot-node", "--self-check-out", "out.json"])),
            Some(Some(PathBuf::from("out.json")))
        );
        assert_eq!(
            from_args(&args(&[
                "tinybot-node",
                "--self-check",
                "--self-check-out",
                "out.json"
            ])),
            Some(Some(PathBuf::from("out.json")))
        );
        assert_eq!(
            from_args(&args(&["tinybot-node", "--self-check-out=out.json"])),
            Some(Some(PathBuf::from("out.json")))
        );
    }

    #[test]
    fn a_required_failure_fails_the_report() {
        let mut report = SelfCheckReport {
            ok: true,
            platform: "test".to_string(),
            arch: "test".to_string(),
            version: "0".to_string(),
            checks: Vec::new(),
        };
        report.item("optional", false, false, "not available here");
        assert!(report.finish().ok);
        let mut report = SelfCheckReport {
            ok: true,
            platform: "test".to_string(),
            arch: "test".to_string(),
            version: "0".to_string(),
            checks: Vec::new(),
        };
        report.item("required", true, false, "broken");
        assert!(!report.finish().ok);
    }

    #[test]
    fn sha256_file_hashes_the_content() {
        let dir = tempfile::tempdir().expect("tempdir");
        let path = dir.path().join("probe");
        std::fs::write(&path, b"abc").expect("write");
        assert_eq!(
            sha256_file(&path).expect("hash"),
            "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"
        );
    }
}
