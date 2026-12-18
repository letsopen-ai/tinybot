//! Single-process Rust + Tauri v2 Gate G-cua spike on macOS.
//!
//! Spawns `cua-driver serve --embedded` and `cua-driver mcp --embedded` directly
//! from this Rust process (no Tauri shell plugin, no LaunchServices `open`).

use std::path::PathBuf;
use std::sync::Arc;
use std::time::Duration;

use serde_json::{json, Value};
use tokio::sync::Mutex;

use tinybot_g_cua_macos_spike::host::{
    EmbeddedDriverHost, EmbeddedHostConfig, GenerationDescriptor, PINNED_CUA_SHA, PINNED_CUA_TAG,
};
use tinybot_g_cua_macos_spike::policy::analyze_tools_list;

const DEFAULT_BUNDLE_ID: &str = "ai.letsopen.tinybot.g-cua-spike";

struct AppState {
    host: Arc<Mutex<Option<EmbeddedDriverHost>>>,
}

fn resolve_bundle_id() -> String {
    std::env::var("CUA_HOST_BUNDLE_ID")
        .ok()
        .filter(|s| !s.trim().is_empty())
        .unwrap_or_else(|| DEFAULT_BUNDLE_ID.to_owned())
}

fn resolve_cua_binary() -> Result<PathBuf, String> {
    if let Ok(path) = EmbeddedHostConfig::resolve_binary_from_env() {
        return Ok(path);
    }
    // Check macOS app bundle `Contents/Helpers/cua-driver` relative to current_exe.
    if let Ok(exe) = std::env::current_exe() {
        if let Some(contents_dir) = exe.parent().and_then(|p| p.parent()) {
            let helper = contents_dir.join("Helpers").join("cua-driver");
            if helper.is_file() {
                return Ok(helper);
            }
        }
    }
    Err("CUA_DRIVER_BIN not set and Contents/Helpers/cua-driver not found".into())
}

#[tauri::command]
async fn start_driver(state: tauri::State<'_, AppState>) -> Result<GenerationDescriptor, String> {
    let bin = resolve_cua_binary()?;
    let config = EmbeddedHostConfig::new(bin, resolve_bundle_id());
    let mut host = EmbeddedDriverHost::new(config).map_err(|e| e.to_string())?;
    let desc = host.start().await.map_err(|e| e.to_string())?;
    if let Some(mcp) = host.mcp_mut() {
        mcp.initialize().await.map_err(|e| e.to_string())?;
    }
    let mut guard = state.host.lock().await;
    if let Some(mut old) = guard.take() {
        let _ = old.stop().await;
    }
    *guard = Some(host);
    Ok(desc)
}

#[tauri::command]
async fn stop_driver(state: tauri::State<'_, AppState>) -> Result<Value, String> {
    let mut guard = state.host.lock().await;
    if let Some(mut host) = guard.take() {
        let elapsed = host.emergency_stop().await.map_err(|e| e.to_string())?;
        Ok(json!({ "stopped": true, "elapsed_ms": elapsed.as_millis() }))
    } else {
        Ok(json!({ "stopped": false, "reason": "not running" }))
    }
}

#[tauri::command]
async fn run_self_check(state: tauri::State<'_, AppState>) -> Result<Value, String> {
    let mut guard = state.host.lock().await;
    let host = guard
        .as_mut()
        .ok_or_else(|| "driver not started; click Start Embedded Driver first".to_owned())?;
    let desc = host
        .descriptor()
        .cloned()
        .ok_or_else(|| "missing generation descriptor".to_owned())?;
    let mcp = host
        .mcp_mut()
        .ok_or_else(|| "MCP proxy client unavailable".to_owned())?;

    let health = mcp
        .call_tool(
            "health_report",
            json!({ "include": ["bundle_identity"] }),
            Duration::from_secs(10),
        )
        .await
        .map_err(|e| e.to_string())?;
    let permissions = mcp
        .call_tool("check_permissions", json!({}), Duration::from_secs(10))
        .await
        .map_err(|e| e.to_string())?;
    let tools = mcp.tools_list().await.map_err(|e| e.to_string())?;
    let summary = analyze_tools_list(&tools);

    Ok(json!({
        "pinned_tag": PINNED_CUA_TAG,
        "pinned_sha": PINNED_CUA_SHA,
        "host_pid": std::process::id(),
        "generation": desc,
        "health_report": health,
        "check_permissions": permissions,
        "tools_summary": {
            "total_tools": summary.total_tools,
            "filtered_tools_count": summary.filtered_tools_count,
            "raw_json_bytes": summary.raw_json_bytes,
            "estimated_tokens_chars_div_4": summary.estimated_tokens_chars_div_4,
            "estimated_tokens_json_heuristic": summary.estimated_tokens_json_heuristic,
            "readonly_true_count": summary.readonly_true_count,
            "readonly_false_count": summary.readonly_false_count,
            "readonly_missing_count": summary.readonly_missing_count,
        }
    }))
}

#[tauri::command]
async fn host_status(state: tauri::State<'_, AppState>) -> Result<Value, String> {
    let mut guard = state.host.lock().await;
    if let Some(host) = guard.as_mut() {
        Ok(json!({
            "running": host.is_running(),
            "descriptor": host.descriptor(),
        }))
    } else {
        Ok(json!({ "running": false }))
    }
}

/// CLI helper mode used by automated tests to test parent `SIGKILL` → daemon exit
/// via kernel EOF on the stdin liveness pipe.
fn run_liveness_parent_helper() -> i32 {
    let rt = tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()
        .expect("tokio runtime");
    rt.block_on(async {
        let bin = match resolve_cua_binary() {
            Ok(b) => b,
            Err(e) => {
                eprintln!("{e}");
                return 2;
            }
        };
        let mut config = EmbeddedHostConfig::new(bin, resolve_bundle_id());
        if let Ok(home) = std::env::var("CUA_ISOLATED_HOME") {
            config.isolated_home_dir = Some(PathBuf::from(home));
        }
        let mut host = match EmbeddedDriverHost::new(config) {
            Ok(h) => h,
            Err(e) => {
                eprintln!("host init error: {e}");
                return 3;
            }
        };
        let desc = match host.start().await {
            Ok(d) => d,
            Err(e) => {
                eprintln!("host start error: {e}");
                return 4;
            }
        };
        println!(
            "{}",
            json!({
                "parent_pid": std::process::id(),
                "daemon_pid": desc.daemon_pid,
                "socket_path": desc.socket_path,
                "socket_dir": desc.socket_dir,
            })
        );
        // Keep liveness pipe open forever until killed by test harness with SIGKILL.
        std::future::pending::<()>().await;
        0
    })
}

/// CLI self-check mode (can be run directly OR inside an ad-hoc signed `.app` bundle).
fn run_self_check_cli(output_path: Option<PathBuf>) -> i32 {
    let rt = tokio::runtime::Builder::new_multi_thread()
        .enable_all()
        .build()
        .expect("tokio runtime");
    rt.block_on(async {
        let bin = match resolve_cua_binary() {
            Ok(b) => b,
            Err(e) => {
                eprintln!("{e}");
                return 2;
            }
        };
        let mut config = EmbeddedHostConfig::new(bin, resolve_bundle_id());
        if let Ok(home) = std::env::var("CUA_ISOLATED_HOME") {
            config.isolated_home_dir = Some(PathBuf::from(home));
        }
        let mut host = match EmbeddedDriverHost::new(config) {
            Ok(h) => h,
            Err(e) => {
                eprintln!("host init error: {e}");
                return 3;
            }
        };
        let desc = match host.start().await {
            Ok(d) => d,
            Err(e) => {
                eprintln!("host start error: {e}");
                return 4;
            }
        };
        let mcp = host.mcp_mut().expect("mcp client");
        let init = mcp.initialize().await;
        let health = mcp
            .call_tool(
                "health_report",
                json!({ "include": ["bundle_identity"] }),
                Duration::from_secs(10),
            )
            .await;
        let perms = mcp
            .call_tool("check_permissions", json!({}), Duration::from_secs(10))
            .await;
        let tools = mcp.tools_list().await;
        let cursor_state = mcp
            .call_tool("get_agent_cursor_state", json!({}), Duration::from_secs(10))
            .await;
        let stop_ms = host
            .stop()
            .await
            .map(|d| d.as_millis() as u64)
            .unwrap_or(0);

        let payload = json!({
            "host_pid": std::process::id(),
            "host_exe": std::env::current_exe().ok().map(|p| p.display().to_string()),
            "generation": desc,
            "initialize": init.map_err(|e| e.to_string()),
            "health_report": health.map_err(|e| e.to_string()),
            "check_permissions": perms.map_err(|e| e.to_string()),
            "tools_count": tools.as_ref().ok().and_then(|v| v.get("tools")).and_then(Value::as_array).map(|a| a.len()),
            "cursor_state": cursor_state.map_err(|e| e.to_string()),
            "stop_ms": stop_ms,
        });
        let formatted = serde_json::to_string_pretty(&payload).unwrap();
        if let Some(path) = output_path {
            let _ = std::fs::write(path, &formatted);
        } else {
            println!("{formatted}");
        }
        0
    })
}

fn main() {
    let args: Vec<String> = std::env::args().collect();
    if args.iter().any(|a| a == "--liveness-parent-helper") {
        std::process::exit(run_liveness_parent_helper());
    }
    if let Some(pos) = args.iter().position(|a| a == "--run-self-check") {
        let output = args
            .get(pos + 1)
            .filter(|a| *a == "--output")
            .and_then(|_| args.get(pos + 2))
            .map(PathBuf::from);
        std::process::exit(run_self_check_cli(output));
    }

    // Standard single-process Tauri v2 GUI runtime sharing AppState with Rust EmbeddedDriverHost.
    let shared_host: Arc<Mutex<Option<EmbeddedDriverHost>>> = Arc::new(Mutex::new(None));
    let shutdown_host = shared_host.clone();

    let app = tauri::Builder::default()
        .manage(AppState { host: shared_host })
        .invoke_handler(tauri::generate_handler![
            start_driver,
            stop_driver,
            run_self_check,
            host_status
        ])
        .build(tauri::generate_context!())
        .expect("error while building Tauri v2 spike application");

    app.run(move |_app_handle, event| {
        if let tauri::RunEvent::Exit = event {
            // Ensure private embedded daemon and MCP proxy are torn down on app exit.
            let host_arc = shutdown_host.clone();
            tauri::async_runtime::block_on(async move {
                let mut guard = host_arc.lock().await;
                if let Some(mut host) = guard.take() {
                    let _ = host.stop().await;
                }
            });
        }
    });
}
