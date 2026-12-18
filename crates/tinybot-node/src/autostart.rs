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

    pub const LAUNCH_AGENT_LABEL: &str = "ai.letsopen.tinybot";

    #[derive(Debug, Clone)]
    pub struct SystemAutostart {
        plist_path: PathBuf,
        program: PathBuf,
    }

    impl Default for SystemAutostart {
        fn default() -> Self {
            let path = home_dir()
                .map(|home| {
                    home.join("Library")
                        .join("LaunchAgents")
                        .join(format!("{LAUNCH_AGENT_LABEL}.plist"))
                })
                .unwrap_or_else(|| PathBuf::from(format!("{LAUNCH_AGENT_LABEL}.plist")));
            let program = std::env::current_exe().unwrap_or_default();
            Self {
                plist_path: path,
                program,
            }
        }
    }

    impl SystemAutostart {
        pub fn with_paths(plist_path: impl Into<PathBuf>, program: impl Into<PathBuf>) -> Self {
            Self {
                plist_path: plist_path.into(),
                program: program.into(),
            }
        }
    }

    impl Autostart for SystemAutostart {
        fn is_enabled(&self) -> Result<bool, String> {
            Ok(self.plist_path.is_file())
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
                fs::write(&self.plist_path, plist)
                    .map_err(|err| format!("could not write login item: {err}"))
            } else {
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

    pub const DESKTOP_FILE_NAME: &str = "tinybot.desktop";

    #[derive(Debug, Clone)]
    pub struct SystemAutostart {
        desktop_path: PathBuf,
        program: PathBuf,
    }

    impl Default for SystemAutostart {
        fn default() -> Self {
            let base = std::env::var_os("XDG_CONFIG_HOME")
                .filter(|value| !value.is_empty())
                .map(PathBuf::from)
                .or_else(|| {
                    std::env::var_os("HOME")
                        .filter(|value| !value.is_empty())
                        .map(|home| PathBuf::from(home).join(".config"))
                });
            let path = base
                .map(|dir| dir.join("autostart").join(DESKTOP_FILE_NAME))
                .unwrap_or_else(|| PathBuf::from(DESKTOP_FILE_NAME));
            let program = std::env::current_exe().unwrap_or_default();
            Self {
                desktop_path: path,
                program,
            }
        }
    }

    impl SystemAutostart {
        pub fn with_paths(desktop_path: impl Into<PathBuf>, program: impl Into<PathBuf>) -> Self {
            Self {
                desktop_path: desktop_path.into(),
                program: program.into(),
            }
        }
    }

    impl Autostart for SystemAutostart {
        fn is_enabled(&self) -> Result<bool, String> {
            Ok(self.desktop_path.is_file())
        }

        fn set_enabled(&self, enabled: bool) -> Result<(), String> {
            if enabled {
                let parent = self
                    .desktop_path
                    .parent()
                    .ok_or_else(|| "autostart path has no parent directory".to_string())?;
                fs::create_dir_all(parent)
                    .map_err(|err| format!("could not create autostart folder: {err}"))?;
                let program = self.program.to_string_lossy();
                let entry = desktop_entry(&program);
                fs::write(&self.desktop_path, entry)
                    .map_err(|err| format!("could not write autostart entry: {err}"))
            } else {
                match fs::remove_file(&self.desktop_path) {
                    Ok(()) => Ok(()),
                    Err(err) if err.kind() == std::io::ErrorKind::NotFound => Ok(()),
                    Err(err) => Err(format!("could not remove autostart entry: {err}")),
                }
            }
        }
    }

    fn quote_exec(program: &str) -> String {
        let mut quoted = String::from("\"");
        for ch in program.chars() {
            if matches!(ch, '"' | '`' | '$' | '\\') {
                quoted.push('\\');
            }
            quoted.push(ch);
        }
        quoted.push('"');
        quoted
    }

    pub fn desktop_entry(program: &str) -> String {
        format!(
            "[Desktop Entry]\n\
Type=Application\n\
Name=tinyBot\n\
Comment=tinyBot desktop node\n\
Exec={} {}\n\
Terminal=false\n\
X-GNOME-Autostart-enabled=true\n",
            quote_exec(program),
            HIDDEN_FLAG
        )
    }
}

#[cfg(target_os = "windows")]
mod platform {
    use super::*;
    use std::process::Command;

    const RUN_KEY: &str = r"HKCU\Software\Microsoft\Windows\CurrentVersion\Run";
    const VALUE_NAME: &str = "tinyBot";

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
                Ok(false)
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
                    Ok(())
                } else {
                    Err("could not write the Windows login item".to_string())
                }
            } else {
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
            .join("ai.letsopen.tinybot.plist");
        let manager =
            SystemAutostart::with_paths(&path, "/Applications/tinyBot.app/Contents/MacOS/tinyBot");
        assert!(!manager.is_enabled().expect("off by default"));
        manager.set_enabled(true).expect("enable");
        assert!(manager.is_enabled().expect("enabled"));
        let content = std::fs::read_to_string(&path).expect("plist");
        assert!(content.contains("ai.letsopen.tinybot"));
        assert!(content.contains("/Applications/tinyBot.app/Contents/MacOS/tinyBot"));
        assert!(content.contains("--hidden"));
        assert!(content.contains("RunAtLoad"));
        manager.set_enabled(false).expect("disable");
        assert!(!manager.is_enabled().expect("disabled"));
        assert!(!path.exists());
    }

    #[cfg(target_os = "windows")]
    #[test]
    fn windows_run_value_quotes_program_and_passes_hidden() {
        assert_eq!(
            platform::windows_run_value(r"C:\Program Files\tinyBot\tinyBot.exe"),
            "\"C:\\Program Files\\tinyBot\\tinyBot.exe\" --hidden"
        );
    }

    #[cfg(target_os = "linux")]
    #[test]
    fn desktop_entry_starts_off_and_round_trips() {
        let dir = tempfile::tempdir().expect("tempdir");
        let path = dir.path().join("autostart").join("tinybot.desktop");
        let manager = SystemAutostart::with_paths(&path, "/opt/tinybot/tinybot-node");
        assert!(!manager.is_enabled().expect("off by default"));
        manager.set_enabled(true).expect("enable");
        assert!(manager.is_enabled().expect("enabled"));
        let content = std::fs::read_to_string(&path).expect("desktop");
        assert!(content.contains("X-GNOME-Autostart-enabled=true"));
        assert!(content.contains("/opt/tinybot/tinybot-node"));
        assert!(content.contains("--hidden"));
        manager.set_enabled(false).expect("disable");
        assert!(!manager.is_enabled().expect("disabled"));
    }
}
