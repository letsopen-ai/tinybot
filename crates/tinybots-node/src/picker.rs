//! System folder picker used by the local Folders settings section. This runs
//! only when the owner clicks "Add folder"; tests inject a fake picker.

use std::sync::Arc;

pub trait FolderPicker: Send + Sync {
    /// Opens the system folder picker and returns the chosen path, or `None`
    /// when the owner cancels.
    fn pick_folder(&self) -> Result<Option<String>, String>;
}

pub fn system_folder_picker() -> Arc<dyn FolderPicker> {
    Arc::new(SystemFolderPicker)
}

#[derive(Debug, Default, Clone, Copy)]
pub struct SystemFolderPicker;

impl FolderPicker for SystemFolderPicker {
    fn pick_folder(&self) -> Result<Option<String>, String> {
        platform::pick_folder()
    }
}

#[cfg(target_os = "macos")]
mod platform {
    use std::process::Command;

    pub(super) fn pick_folder() -> Result<Option<String>, String> {
        let output = Command::new("/usr/bin/osascript")
            .arg("-e")
            .arg("POSIX path of (choose folder with prompt \"Choose a folder for tinybots\")")
            .output()
            .map_err(|err| format!("could not open the system folder picker: {err}"))?;
        if output.status.success() {
            let raw = String::from_utf8_lossy(&output.stdout).trim().to_string();
            if raw.is_empty() {
                return Ok(None);
            }
            Ok(Some(normalize_picked_path(&raw)))
        } else {
            let err = String::from_utf8_lossy(&output.stderr);
            if err.contains("-128") || err.to_ascii_lowercase().contains("cancel") {
                Ok(None)
            } else {
                Err(format!("the system folder picker failed: {}", err.trim()))
            }
        }
    }

    fn normalize_picked_path(raw: &str) -> String {
        let trimmed = raw.trim();
        if trimmed == "/" {
            "/".to_string()
        } else {
            trimmed.trim_end_matches('/').to_string()
        }
    }
}

#[cfg(target_os = "windows")]
mod platform {
    use std::os::windows::process::CommandExt;
    use std::process::Command;

    const CREATE_NO_WINDOW: u32 = 0x0800_0000;

    pub(super) fn pick_folder() -> Result<Option<String>, String> {
        let script = "Add-Type -AssemblyName System.Windows.Forms; \
$dialog = New-Object System.Windows.Forms.FolderBrowserDialog; \
$dialog.Description = 'Choose a folder for tinybots'; \
if ($dialog.ShowDialog() -eq [System.Windows.Forms.DialogResult]::OK) { [Console]::Out.Write($dialog.SelectedPath) }";
        let output = Command::new("powershell")
            .args(["-NoProfile", "-NonInteractive", "-STA", "-Command", script])
            .creation_flags(CREATE_NO_WINDOW)
            .output()
            .map_err(|err| format!("could not open the system folder picker: {err}"))?;
        if !output.status.success() {
            let err = String::from_utf8_lossy(&output.stderr);
            return Err(format!("the system folder picker failed: {}", err.trim()));
        }
        let raw = String::from_utf8_lossy(&output.stdout).trim().to_string();
        if raw.is_empty() {
            Ok(None)
        } else {
            Ok(Some(raw))
        }
    }
}

#[cfg(all(unix, not(target_os = "macos")))]
mod platform {
    use std::io::ErrorKind;
    use std::process::Command;

    pub(super) fn pick_folder() -> Result<Option<String>, String> {
        let mut last_error = None;
        for (program, args) in [
            (
                "zenity",
                vec![
                    "--file-selection",
                    "--directory",
                    "--title=Choose a folder for tinybots",
                ],
            ),
            (
                "kdialog",
                vec![
                    "--getexistingdirectory",
                    "--title",
                    "Choose a folder for tinybots",
                ],
            ),
        ] {
            match Command::new(program).args(&args).output() {
                Ok(output) => {
                    if output.status.success() {
                        let raw = String::from_utf8_lossy(&output.stdout).trim().to_string();
                        if raw.is_empty() {
                            return Ok(None);
                        }
                        let trimmed = if raw == "/" {
                            raw
                        } else {
                            raw.trim_end_matches('/').to_string()
                        };
                        return Ok(Some(trimmed));
                    }
                    let err = String::from_utf8_lossy(&output.stderr).to_string();
                    if output.status.code() == Some(1)
                        || err.to_ascii_lowercase().contains("cancel")
                    {
                        return Ok(None);
                    }
                    last_error = Some(format!("{program} failed: {}", err.trim()));
                }
                Err(err) if err.kind() == ErrorKind::NotFound => {
                    last_error = Some(format!("{program} not found"));
                }
                Err(err) => {
                    last_error = Some(format!("{program} failed: {err}"));
                }
            }
        }
        Err(last_error.unwrap_or_else(|| {
            "no system folder picker was found; install zenity or kdialog".to_string()
        }))
    }
}

#[cfg(not(any(target_os = "macos", target_os = "windows", unix)))]
mod platform {
    pub(super) fn pick_folder() -> Result<Option<String>, String> {
        Err("a system folder picker is not available on this platform".to_string())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    struct FakePicker(Option<String>);

    impl FolderPicker for FakePicker {
        fn pick_folder(&self) -> Result<Option<String>, String> {
            Ok(self.0.clone())
        }
    }

    #[test]
    fn fake_picker_returns_or_cancels() {
        assert_eq!(
            FakePicker(Some("/tmp/project".to_string()))
                .pick_folder()
                .expect("picked"),
            Some("/tmp/project".to_string())
        );
        assert_eq!(FakePicker(None).pick_folder().expect("cancelled"), None);
    }
}
