//! Headless harness around the real `DesktopApp` for local rehearsals.
//!
//! It uses temporary config and home directories, a file key store, injected
//! no-prompt permission/autostart/picker fakes and an explicit PATH containing
//! only fake helper executables. It never touches the tray, the real keychain,
//! the real tinybots settings folder, login items or real Codex/Claude binaries.
//!
//! Run with:
//!   cargo run -p tinybots-node --example headless -- \
//!     --config-dir <dir> --home <dir> --bin-dir <dir> --hostname <name>
//!
//! It reads one JSON command per stdin line and writes one JSON response per
//! stdout line: pair, snapshot, settings, unpair, stop-local, resume-local,
//! activity, quit.

use std::ffi::OsString;
use std::path::PathBuf;
use std::sync::Arc;

use serde_json::{Value, json};
use tinybots_node::autostart::Autostart;
use tinybots_node::desktop::{AppPaths, DesktopApp, DesktopAppConfig};
use tinybots_node::hub_open::system_url_opener;
use tinybots_node::identity::FileKeyStore;
use tinybots_node::notify::NoopNotifier;
use tinybots_node::picker::FolderPicker;
use tinybots_node::proxy::ProxyMode;
use tinybots_node::screen::{PermissionRequester, PermissionsSnapshot, ScreenHostConfig};
use tinybots_protocol::Platform;
use tokio::io::{AsyncBufReadExt, AsyncWriteExt};
use tokio::sync::Mutex;

struct NoPromptRequester;

impl PermissionRequester for NoPromptRequester {
    fn snapshot(&self) -> PermissionsSnapshot {
        PermissionsSnapshot::default()
    }
    fn request_accessibility(&self) -> PermissionsSnapshot {
        PermissionsSnapshot::default()
    }
    fn request_screen_recording(&self) -> PermissionsSnapshot {
        PermissionsSnapshot::default()
    }
    fn open_full_disk_access_settings(&self) -> Result<(), String> {
        Ok(())
    }
    fn open_permission_settings(
        &self,
        _kind: tinybots_node::screen::PermissionKind,
    ) -> Result<(), String> {
        Ok(())
    }
    fn reopen_app(&self) -> Result<(), String> {
        Ok(())
    }
}

struct NoAutostart;

impl Autostart for NoAutostart {
    fn is_enabled(&self) -> Result<bool, String> {
        Ok(false)
    }
    fn set_enabled(&self, _enabled: bool) -> Result<(), String> {
        Ok(())
    }
}

struct NoPicker;

impl FolderPicker for NoPicker {
    fn pick_folder(&self) -> Result<Option<String>, String> {
        Ok(None)
    }
}

fn take_arg(args: &[String], name: &str) -> Option<String> {
    args.iter()
        .position(|arg| arg == name)
        .and_then(|index| args.get(index + 1).cloned())
}

#[tokio::main]
async fn main() {
    let args: Vec<String> = std::env::args().collect();
    let config_dir = PathBuf::from(take_arg(&args, "--config-dir").unwrap_or_else(|| {
        eprintln!("--config-dir is required");
        std::process::exit(2);
    }));
    let home_dir = PathBuf::from(take_arg(&args, "--home").unwrap_or_else(|| {
        eprintln!("--home is required");
        std::process::exit(2);
    }));
    let bin_dir = PathBuf::from(take_arg(&args, "--bin-dir").unwrap_or_else(|| {
        eprintln!("--bin-dir is required");
        std::process::exit(2);
    }));
    let hostname =
        take_arg(&args, "--hostname").unwrap_or_else(|| "rehearsal-computer".to_string());
    if let Err(err) = std::fs::create_dir_all(&config_dir) {
        eprintln!("could not create config dir: {err}");
        std::process::exit(2);
    }
    if let Err(err) = std::fs::create_dir_all(&home_dir) {
        eprintln!("could not create home dir: {err}");
        std::process::exit(2);
    }

    let paths = AppPaths::in_dir(&config_dir);
    let key_store = Arc::new(FileKeyStore::new(paths.fallback_key_path()));
    let search_path = OsString::from(bin_dir.as_os_str());
    let mut screen_config = ScreenHostConfig::new(
        Some(bin_dir.join("cua-driver")),
        "ai.letsopen.tinybots.rehearsal",
    );
    screen_config.isolated_home_dir = Some(config_dir.join("cua-driver-home"));
    screen_config.screen_support = Some(tinybots_node::screen::ScreenSupport::Supported);
    let config = DesktopAppConfig {
        paths,
        key_store,
        audit_clock: Arc::new(tinybots_node::clock::SystemClock),
        home_dir: Some(home_dir),
        start_settings_watcher: false,
        program_search_path: Some(search_path),
        screen_host_config: screen_config,
        permission_requester: Some(Arc::new(NoPromptRequester)),
        autostart: Arc::new(NoAutostart),
        folder_picker: Arc::new(NoPicker),
        // The rehearsal never posts notifications or opens a browser.
        notifier: Arc::new(NoopNotifier),
        url_opener: system_url_opener(),
        platform: tinybots_node::current_platform(),
        proxy_mode: ProxyMode::Direct,
        hostname: Some(hostname),
        test_build: false,
    };
    let app = Arc::new(DesktopApp::new(config));
    if let Err(err) = app.start().await {
        eprintln!("headless start failed: {err}");
        std::process::exit(1);
    }

    let stdout = Arc::new(Mutex::new(tokio::io::stdout()));
    let mut lines = tokio::io::BufReader::new(tokio::io::stdin()).lines();
    {
        let mut out = stdout.lock().await;
        let _ = out
            .write_all(
                format!(
                    "{}\n",
                    json!({ "ready": true, "platform": platform_key(tinybots_node::current_platform()) })
                )
                .as_bytes(),
            )
            .await;
        let _ = out.flush().await;
    }

    while let Ok(Some(line)) = lines.next_line().await {
        let trimmed = line.trim();
        if trimmed.is_empty() {
            continue;
        }
        let request: Value = match serde_json::from_str(trimmed) {
            Ok(value) => value,
            Err(err) => {
                let mut out = stdout.lock().await;
                let _ = out
                    .write_all(
                        format!(
                            "{}\n",
                            json!({ "ok": false, "error": format!("invalid JSON: {err}") })
                        )
                        .as_bytes(),
                    )
                    .await;
                let _ = out.flush().await;
                continue;
            }
        };
        let id = request.get("id").cloned().unwrap_or(Value::Null);
        let cmd = request.get("cmd").and_then(Value::as_str).unwrap_or("");
        let response = match cmd {
            "pair" => {
                let hub = request.get("hub").and_then(Value::as_str).unwrap_or("");
                let code = request.get("code").and_then(Value::as_str).unwrap_or("");
                match app.pair(hub, code).await {
                    Ok(()) => ok_response(id, json!({ "snapshot": app.snapshot().await })),
                    Err(err) => error_response(id, err),
                }
            }
            "snapshot" => ok_response(id, json!({ "snapshot": app.snapshot().await })),
            "settings" => {
                let settings_value = request.get("settings").cloned().unwrap_or(Value::Null);
                match serde_json::from_value::<tinybots_node::permissions::settings::Settings>(
                    settings_value,
                ) {
                    Ok(settings) => match app.save_settings(&settings, false) {
                        Ok(()) => ok_response(id, json!({ "snapshot": app.snapshot().await })),
                        Err(err) => error_response(id, err),
                    },
                    Err(err) => error_response(id, format!("invalid settings: {err}")),
                }
            }
            "unpair" => match app.unpair().await {
                Ok(()) => ok_response(id, json!({ "snapshot": app.snapshot().await })),
                Err(err) => error_response(id, err),
            },
            "stop-local" => match app.stop().await {
                Ok(()) => ok_response(id, json!({ "snapshot": app.snapshot().await })),
                Err(err) => error_response(id, err),
            },
            "resume-local" => match app.resume().await {
                Ok(()) => ok_response(id, json!({ "snapshot": app.snapshot().await })),
                Err(err) => error_response(id, err),
            },
            "activity" => match app.recent_activity() {
                Ok(items) => ok_response(id, json!({ "activity": items })),
                Err(err) => error_response(id, err),
            },
            "quit" => {
                app.shutdown().await;
                let mut out = stdout.lock().await;
                let _ = out
                    .write_all(format!("{}\n", ok_response(id, json!({ "bye": true }))).as_bytes())
                    .await;
                let _ = out.flush().await;
                break;
            }
            other => error_response(id, format!("unknown command '{other}'")),
        };
        let mut out = stdout.lock().await;
        let _ = out.write_all(format!("{response}\n").as_bytes()).await;
        let _ = out.flush().await;
    }
    app.shutdown().await;
}

fn platform_key(platform: Platform) -> &'static str {
    match platform {
        Platform::Macos => "macos",
        Platform::Windows => "windows",
        Platform::Linux => "linux",
    }
}

fn ok_response(id: Value, mut data: Value) -> String {
    if let Value::Object(map) = &mut data {
        map.insert("ok".to_string(), Value::Bool(true));
        map.insert("id".to_string(), id);
    }
    data.to_string()
}

fn error_response(id: Value, message: impl Into<String>) -> String {
    json!({ "ok": false, "id": id, "error": message.into() }).to_string()
}
