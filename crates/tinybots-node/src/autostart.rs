//! Start at login switch. Off by default because no login item exists until
//! the owner turns it on. The platform implementation writes/removes the
//! standard per-user login item; tests inject the `Autostart` trait instead.

use std::path::PathBuf;
use std::sync::Arc;

/// Passed by login items so a paired computer starts in the tray only.
pub const HIDDEN_FLAG: &str = "--hidden";

pub trait Autostart: Send + Sync {
    fn is_enabled(&self) -> Result<bool, String>;
    fn set_enabled(&self, enabled: bool) -> Result<(), String>;
}

pub fn system_autostart() -> Arc<dyn Autostart> {
    Arc::new(SystemAutostart::default())
}

#[cfg(target_os = "macos")]
mod platform {
    use super::*;
    use std::fs;

    pub const LAUNCH_AGENT_LABEL: &str = "ai.letsopen.tinybots";
    /// Label written by a pre-rebrand build. The older plist is removed when
    /// start-at-login is next toggled, and its presence still counts as enabled
    /// so an upgraded app does not silently lose the owner's choice.
    pub const LEGACY_LAUNCH_AGENT_LABEL: &str = "ai.letsopen.tinybot";

    #[derive(Debug, Clone)]
    pub struct SystemAutostart {
        plist_path: PathBuf,
        legacy_plist_path: PathBuf,
        program: PathBuf,
    }

    impl Default for SystemAutostart {
        fn default() -> Self {
            let dir = home_dir()
                .map(|home| home.join("Library").join("LaunchAgents"))
                .unwrap_or_default();
            let plist_path = dir.join(format!("{LAUNCH_AGENT_LABEL}.plist"));
            let legacy_plist_path = dir.join(format!("{LEGACY_LAUNCH_AGENT_LABEL}.plist"));
            let program = std::env::current_exe().unwrap_or_default();
            Self {
                plist_path,
                legacy_plist_path,
                program,
            }
        }
    }

    impl SystemAutostart {
        pub fn with_paths(plist_path: impl Into<PathBuf>, program: impl Into<PathBuf>) -> Self {
            let plist_path = plist_path.into();
            let legacy_plist_path =
                plist_path.with_file_name(format!("{LEGACY_LAUNCH_AGENT_LABEL}.plist"));
            Self {
                plist_path,
                legacy_plist_path,
                program: program.into(),
            }
        }

        fn remove_legacy_plist(&self) {
            match fs::remove_file(&self.legacy_plist_path) {
                Ok(()) => {}
                Err(err) if err.kind() == std::io::ErrorKind::NotFound => {}
                Err(_) => {}
            }
        }
    }

    impl Autostart for SystemAutostart {
        fn is_enabled(&self) -> Result<bool, String> {
            Ok(self.plist_path.is_file() || self.legacy_plist_path.is_file())
        }

        fn set_enabled(&self, enabled: bool) -> Result<(), String> {
            if enabled {
                let parent = self
                    .plist_path
                    .parent()
                    .ok_or_else(|| "login item path has no parent directory".to_string())?;
                fs::create_dir_all(parent)
                    .map_err(|err| format!("could not create login item folder: {err}"))?;
                let program = self.program.to_string_lossy();
                let plist = launch_agent_plist(&program);
                let result = fs::write(&self.plist_path, plist)
                    .map_err(|err| format!("could not write login item: {err}"));
                if result.is_ok() {
                    self.remove_legacy_plist();
                }
                result
            } else {
                self.remove_legacy_plist();
                match fs::remove_file(&self.plist_path) {
                    Ok(()) => Ok(()),
                    Err(err) if err.kind() == std::io::ErrorKind::NotFound => Ok(()),
                    Err(err) => Err(format!("could not remove login item: {err}")),
                }
            }
        }
    }

    fn home_dir() -> Option<PathBuf> {
        std::env::var_os("HOME")
            .filter(|value| !value.is_empty())
            .map(PathBuf::from)
    }

    fn xml_escape(input: &str) -> String {
        input
            .replace('&', "&amp;")
            .replace('<', "&lt;")
            .replace('>', "&gt;")
            .replace('"', "&quot;")
            .replace('\'', "&apos;")
    }

    pub fn launch_agent_plist(program: &str) -> String {
        format!(
            "<?xml version=\"1.0\" encoding=\"UTF-8\"?>\n\
<!DOCTYPE plist PUBLIC \"-//Apple//DTD PLIST 1.0//EN\" \"http://www.apple.com/DTDs/PropertyList-1.0.dtd\">\n\
<plist version=\"1.0\">\n\
<dict>\n\
  <key>Label</key>\n\
  <string>{label}</string>\n\
  <key>ProgramArguments</key>\n\
  <array>\n\
    <string>{program}</string>\n\
    <string>{hidden}</string>\n\
  </array>\n\
  <key>RunAtLoad</key>\n\
  <true/>\n\
  <key>ProcessType</key>\n\
  <string>Interactive</string>\n\
</dict>\n\
</plist>\n",
            label = LAUNCH_AGENT_LABEL,
            program = xml_escape(program),
            hidden = HIDDEN_FLAG
        )
    }
}

#[cfg(target_os = "linux")]
mod platform {
    use super::*;
    use std::fs;
    use std::path::Path;
    use std::process::Command;

    /// The systemd user unit installed by the Linux preview package.
    pub const UNIT_NAME: &str = "tinybots.service";
    pub const UNIT_PATH: &str = "/usr/lib/systemd/user/tinybots.service";
    pub const UNIT_CONTENT: &str = include_str!("../packaging/linux/tinybots.service");

    /// Start-at-login runs the packaged systemd user unit in the owner's
    /// session (design v7 §5.4). A dev build without the package says so
    /// plainly instead of writing a second, competing login item.
    #[derive(Debug, Clone, Default)]
    pub struct SystemAutostart;

    impl SystemAutostart {
        pub fn with_paths(_path: impl Into<PathBuf>, _program: impl Into<PathBuf>) -> Self {
            Self
        }
    }

    fn systemctl(args: &[&str]) -> Result<std::process::Output, String> {
        Command::new("systemctl")
            .arg("--user")
            .args(args)
            .output()
            .map_err(|err| {
                format!(
                    "could not run systemctl --user: {err}. Start at login on Linux needs systemd in this session."
                )
            })
    }

    fn legacy_desktop_paths() -> Vec<PathBuf> {
        let Some(base) = std::env::var_os("XDG_CONFIG_HOME")
            .filter(|value| !value.is_empty())
            .map(PathBuf::from)
            .or_else(|| {
                std::env::var_os("HOME")
                    .filter(|value| !value.is_empty())
                    .map(|home| PathBuf::from(home).join(".config"))
            })
        else {
            return Vec::new();
        };
        let autostart = base.join("autostart");
        vec![
            autostart.join("tinybot.desktop"),
            autostart.join("tinybots.desktop"),
        ]
    }

    /// Removes the XDG autostart entries used by older Linux dev builds, so a
    /// paired computer cannot start twice after switching to the unit.
    fn remove_legacy_autostart() {
        for path in legacy_desktop_paths() {
            let _ = fs::remove_file(path);
        }
    }

    impl Autostart for SystemAutostart {
        fn is_enabled(&self) -> Result<bool, String> {
            let output = systemctl(&["is-enabled", UNIT_NAME])?;
            Ok(output.status.success())
        }

        fn set_enabled(&self, enabled: bool) -> Result<(), String> {
            if !Path::new(UNIT_PATH).is_file() {
                return Err(
                    "Start at login on Linux needs the installed tinybots package, which provides /usr/lib/systemd/user/tinybots.service. Install the package first."
                        .to_string(),
                );
            }
            if enabled {
                let output = systemctl(&["enable", UNIT_NAME])?;
                if !output.status.success() {
                    return Err(format!(
                        "could not enable tinybots' systemd user unit: {}",
                        String::from_utf8_lossy(&output.stderr).trim()
                    ));
                }
                remove_legacy_autostart();
                Ok(())
            } else {
                let output = systemctl(&["disable", UNIT_NAME])?;
                remove_legacy_autostart();
                if output.status.success() || !self.is_enabled()? {
                    Ok(())
                } else {
                    Err(format!(
                        "could not disable tinybots' systemd user unit: {}",
                        String::from_utf8_lossy(&output.stderr).trim()
                    ))
                }
            }
        }
    }
}

#[cfg(target_os = "windows")]
mod platform {
    use super::*;
    use std::process::Command;

    const RUN_KEY: &str = r"HKCU\Software\Microsoft\Windows\CurrentVersion\Run";
    const VALUE_NAME: &str = "tinybots";
    /// Run value written by the pre-rebrand preview. It is removed when the
    /// start-at-login switch is next toggled so Windows does not start two copies.
    const LEGACY_VALUE_NAME: &str = "tinyBot";

    pub fn windows_run_value(program: &str) -> String {
        format!("\"{program}\" {HIDDEN_FLAG}")
    }

    #[derive(Debug, Clone, Default)]
    pub struct SystemAutostart {
        program: PathBuf,
    }

    impl SystemAutostart {
        pub fn with_paths(_path: impl Into<PathBuf>, program: impl Into<PathBuf>) -> Self {
            Self {
                program: program.into(),
            }
        }
    }

    impl Autostart for SystemAutostart {
        fn is_enabled(&self) -> Result<bool, String> {
            let output = Command::new("reg")
                .args(["query", RUN_KEY, "/v", VALUE_NAME])
                .output()
                .map_err(|err| format!("could not read the Windows login item: {err}"))?;
            if output.status.success() {
                Ok(true)
            } else {
                let legacy = Command::new("reg")
                    .args(["query", RUN_KEY, "/v", LEGACY_VALUE_NAME])
                    .output()
                    .map_err(|err| format!("could not read the Windows login item: {err}"))?;
                Ok(legacy.status.success())
            }
        }

        fn set_enabled(&self, enabled: bool) -> Result<(), String> {
            if enabled {
                let program = self.program.to_string_lossy();
                let value = windows_run_value(&program);
                let status = Command::new("reg")
                    .args([
                        "add", RUN_KEY, "/v", VALUE_NAME, "/t", "REG_SZ", "/d", &value, "/f",
                    ])
                    .status()
                    .map_err(|err| format!("could not write the Windows login item: {err}"))?;
                if status.success() {
                    let _ = Command::new("reg")
                        .args(["delete", RUN_KEY, "/v", LEGACY_VALUE_NAME, "/f"])
                        .status();
                    Ok(())
                } else {
                    Err("could not write the Windows login item".to_string())
                }
            } else {
                let _ = Command::new("reg")
                    .args(["delete", RUN_KEY, "/v", LEGACY_VALUE_NAME, "/f"])
                    .status();
                let status = Command::new("reg")
                    .args(["delete", RUN_KEY, "/v", VALUE_NAME, "/f"])
                    .status()
                    .map_err(|err| format!("could not remove the Windows login item: {err}"))?;
                if status.success() {
                    Ok(())
                } else {
                    // Deleting a value that does not exist is already off.
                    self.is_enabled().and_then(|enabled| {
                        if enabled {
                            Err("could not remove the Windows login item".to_string())
                        } else {
                            Ok(())
                        }
                    })
                }
            }
        }
    }
}

#[cfg(not(any(target_os = "macos", target_os = "linux", target_os = "windows")))]
mod platform {
    use super::*;

    #[derive(Debug, Clone, Default)]
    pub struct SystemAutostart;

    impl SystemAutostart {
        pub fn with_paths(_path: impl Into<PathBuf>, _program: impl Into<PathBuf>) -> Self {
            Self
        }
    }

    impl Autostart for SystemAutostart {
        fn is_enabled(&self) -> Result<bool, String> {
            Ok(false)
        }

        fn set_enabled(&self, _enabled: bool) -> Result<(), String> {
            Err("start at login is not supported on this platform".to_string())
        }
    }
}

pub use platform::SystemAutostart;

#[cfg(test)]
mod tests {
    use super::*;

    struct FakeAutostart {
        enabled: std::sync::atomic::AtomicBool,
    }

    impl Autostart for FakeAutostart {
        fn is_enabled(&self) -> Result<bool, String> {
            Ok(self.enabled.load(std::sync::atomic::Ordering::SeqCst))
        }

        fn set_enabled(&self, enabled: bool) -> Result<(), String> {
            self.enabled
                .store(enabled, std::sync::atomic::Ordering::SeqCst);
            Ok(())
        }
    }

    #[test]
    fn fake_autostart_defaults_off_and_toggles() {
        let fake = FakeAutostart {
            enabled: std::sync::atomic::AtomicBool::new(false),
        };
        assert!(!fake.is_enabled().expect("off"));
        fake.set_enabled(true).expect("enable");
        assert!(fake.is_enabled().expect("on"));
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn launch_agent_file_starts_off_and_round_trips() {
        let dir = tempfile::tempdir().expect("tempdir");
        let path = dir
            .path()
            .join("LaunchAgents")
            .join("ai.letsopen.tinybots.plist");
        let manager = SystemAutostart::with_paths(
            &path,
            "/Applications/tinybots.app/Contents/MacOS/tinybots",
        );
        assert!(!manager.is_enabled().expect("off by default"));
        manager.set_enabled(true).expect("enable");
        assert!(manager.is_enabled().expect("enabled"));
        let content = std::fs::read_to_string(&path).expect("plist");
        assert!(content.contains("ai.letsopen.tinybots"));
        assert!(content.contains("/Applications/tinybots.app/Contents/MacOS/tinybots"));
        assert!(content.contains("--hidden"));
        assert!(content.contains("RunAtLoad"));
        manager.set_enabled(false).expect("disable");
        assert!(!manager.is_enabled().expect("disabled"));
        assert!(!path.exists());
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn legacy_launch_agent_counts_as_enabled_and_is_replaced_on_toggle() {
        let dir = tempfile::tempdir().expect("tempdir");
        let path = dir
            .path()
            .join("LaunchAgents")
            .join("ai.letsopen.tinybots.plist");
        let legacy = dir
            .path()
            .join("LaunchAgents")
            .join("ai.letsopen.tinybot.plist");
        std::fs::create_dir_all(legacy.parent().expect("parent")).expect("dir");
        std::fs::write(&legacy, "old plist").expect("legacy plist");
        let manager = SystemAutostart::with_paths(
            &path,
            "/Applications/tinybots.app/Contents/MacOS/tinybots",
        );
        assert!(
            manager.is_enabled().expect("legacy counts as enabled"),
            "an upgraded app must not silently turn the login item off"
        );
        manager.set_enabled(true).expect("enable");
        assert!(path.is_file(), "the new label replaces the legacy plist");
        assert!(!legacy.exists(), "the legacy label is removed");
    }

    #[cfg(target_os = "windows")]
    #[test]
    fn windows_run_value_quotes_program_and_passes_hidden() {
        assert_eq!(
            platform::windows_run_value(r"C:\Program Files\tinybots\tinybots.exe"),
            "\"C:\\Program Files\\tinybots\\tinybots.exe\" --hidden"
        );
    }

    #[cfg(target_os = "linux")]
    #[test]
    fn the_linux_unit_runs_the_packaged_node_at_login() {
        assert_eq!(platform::UNIT_NAME, "tinybots.service");
        assert!(
            platform
                .UNIT_CONTENT
                .contains("ExecStart=/usr/lib/tinybots/tinybots-node --hidden")
        );
        assert!(platform::UNIT_CONTENT.contains("WantedBy=graphical-session.target"));
        assert!(platform::UNIT_CONTENT.contains("Restart=on-failure"));
    }
}
