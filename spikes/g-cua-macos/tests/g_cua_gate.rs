//! Automated Gate G-cua verification suite on macOS.
//!
//! Run with:
//!   CUA_DRIVER_BIN=/path/to/cua-driver cargo test --test g_cua_gate -- --nocapture --test-threads=1

use std::collections::BTreeMap;
use std::io::Cursor;
use std::path::PathBuf;
use std::process::Stdio;
use std::sync::Arc;
use std::time::{Duration, Instant};

use base64::Engine as _;
use image::{ImageBuffer, ImageFormat, Rgb};
use serde_json::{json, Value};
use tokio::io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader};
use tokio::net::TcpListener;
use tokio::process::Command;
use tokio::sync::Mutex;
use uuid::Uuid;

use tinybot_g_cua_macos_spike::host::{
    inspect_socket_security, is_pid_alive, probe_daemon_metadata, EmbeddedDriverHost,
    EmbeddedHostConfig, PINNED_CUA_TAG,
};
use tinybot_g_cua_macos_spike::mcp::McpError;
use tinybot_g_cua_macos_spike::policy::{
    analyze_tools_list, evaluate_app_policy, AppPolicyDecision,
};
use tinybot_g_cua_macos_spike::screenshot::{
    downsample_screenshot, MAX_FRAME_BYTES, MAX_LONG_EDGE_PX,
};

fn require_cua_bin() -> PathBuf {
    EmbeddedHostConfig::resolve_binary_from_env()
        .expect("set CUA_DRIVER_BIN to the pinned cua-driver 0.77.1 binary")
}

fn isolated_temp_home(label: &str) -> PathBuf {
    let dir = std::env::temp_dir().join(format!(
        "tinybot-g-cua-{label}-{}",
        &Uuid::new_v4().to_string()[..8]
    ));
    std::fs::create_dir_all(&dir).expect("create isolated home dir");
    dir
}

fn test_config(label: &str) -> (EmbeddedHostConfig, PathBuf) {
    let bin = require_cua_bin();
    let home = isolated_temp_home(label);
    let mut cfg = EmbeddedHostConfig::new(bin, "ai.letsopen.tinybot.g-cua-spike");
    cfg.isolated_home_dir = Some(home.clone());
    (cfg, home)
}

/// 1. Generation self-check + 2. Tool inventory, token count, readOnlyHint,
/// target-app parameters, overlay tools, and residual permission refusal.
#[tokio::test]
async fn test_01_self_check_tools_inventory_and_residual_policy() {
    let (cfg, home) = test_config("selfcheck");
    let mut host = EmbeddedDriverHost::new(cfg).unwrap();
    let desc = host.start().await.expect("start embedded daemon");

    println!("=== [G-cua 1] Generation Descriptor ===");
    println!("{}", serde_json::to_string_pretty(&desc).unwrap());
    assert_eq!(desc.socket_dir_mode, 0o700);
    assert_eq!(desc.socket_file_mode, 0o600);
    assert!(desc.metadata.embedded);
    assert_eq!(desc.metadata.driver_version, "0.77.1");

    let mcp = host.mcp_mut().unwrap();
    let init = mcp.initialize().await.expect("MCP initialize");
    println!("=== [G-cua 1] MCP initialize ===");
    println!("{}", serde_json::to_string_pretty(&init).unwrap());

    let health = mcp
        .call_tool(
            "health_report",
            json!({ "include": ["bundle_identity"] }),
            Duration::from_secs(10),
        )
        .await
        .expect("health_report");
    println!("=== [G-cua 1] health_report(include=['bundle_identity']) ===");
    println!("{}", serde_json::to_string_pretty(&health).unwrap());

    let perms = mcp
        .call_tool("check_permissions", json!({}), Duration::from_secs(10))
        .await
        .expect("check_permissions");
    println!("=== [G-cua 1] check_permissions ===");
    println!("{}", serde_json::to_string_pretty(&perms).unwrap());

    // Embedded mode must always attribute to `host` and never prompt.
    let attribution = perms
        .pointer("/structuredContent/source/attribution")
        .and_then(Value::as_str);
    assert_eq!(attribution, Some("host"), "expected source.attribution == host");

    // 2. tools/list inventory + token count + readOnlyHint + target-app params.
    let tools_res = mcp.tools_list().await.expect("tools/list");
    let analysis = analyze_tools_list(&tools_res);
    println!("=== [G-cua 2] Tool Inventory Summary (pinned {PINNED_CUA_TAG}) ===");
    println!("total_tools: {}", analysis.total_tools);
    println!("filtered_tools_count (after removing {:?}): {}", analysis.filtered_out_names, analysis.filtered_tools_count);
    println!("raw_json_bytes: {}", analysis.raw_json_bytes);
    println!("estimated_tokens (chars/4): {}", analysis.estimated_tokens_chars_div_4);
    println!("estimated_tokens (JSON BPE heuristic): {}", analysis.estimated_tokens_json_heuristic);
    println!(
        "readOnlyHint: true={}, false={}, missing={}",
        analysis.readonly_true_count, analysis.readonly_false_count, analysis.readonly_missing_count
    );
    println!(
        "target-app params: with_target={}, without_target={}",
        analysis.tools_with_target_params_count, analysis.tools_without_target_params_count
    );
    println!("overlay/cursor tools: {:?}", analysis.overlay_tools);

    println!("=== [G-cua 2] Per-tool table ===");
    for e in &analysis.entries {
        println!(
            "  {:<36} ro={:<5} dest={:<5} bytes={:<5} target_params={:?}",
            e.name,
            e.read_only_hint.map(|b| b.to_string()).unwrap_or_else(|| "none".into()),
            e.destructive_hint.map(|b| b.to_string()).unwrap_or_else(|| "none".into()),
            e.raw_json_bytes,
            e.target_params
        );
    }

    assert!(analysis.total_tools > 0);
    assert_eq!(analysis.readonly_missing_count, 0, "expected all tools to declare readOnlyHint");

    // Verify local app-policy helper behavior.
    assert_eq!(
        evaluate_app_policy(Some("com.agilebits.onepassword7"), &[], &["1password".into(), "onepassword".into()]),
        AppPolicyDecision::Deny {
            reason: "target 'com.agilebits.onepassword7' matches apps_deny entry 'onepassword'".into()
        }
    );
    assert_eq!(
        evaluate_app_policy(None, &[], &["1Password".into()]),
        AppPolicyDecision::UnidentifiableTarget
    );

    // Check cursor overlay state via MCP.
    let cursor_state = mcp
        .call_tool("get_agent_cursor_state", json!({}), Duration::from_secs(10))
        .await
        .expect("get_agent_cursor_state");
    println!("=== [G-cua 2] get_agent_cursor_state ===");
    println!("{}", serde_json::to_string_pretty(&cursor_state).unwrap());

    // Verify residual permission refusal in standard daemon mode (zero dialog, fail-closed).
    let residual = mcp
        .call_tool(
            "browser_prepare",
            json!({
                "pid": 1,
                "window_id": 1,
                "strategy": { "kind": "existing_profile" }
            }),
            Duration::from_secs(10),
        )
        .await
        .expect("browser_prepare call returned JSON-RPC result");
    println!("=== [G-cua 2] Residual permission (existing_profile) refusal in standard mode ===");
    println!("{}", serde_json::to_string_pretty(&residual).unwrap());
    assert_eq!(
        residual
            .pointer("/structuredContent/status")
            .and_then(Value::as_str),
        Some("refused"),
        "expected existing_profile residual permission to be refused in standard daemon mode"
    );
    assert_eq!(
        residual
            .pointer("/structuredContent/refusal/code")
            .and_then(Value::as_str),
        Some("browser_consent_required"),
        "expected browser_consent_required refusal code"
    );

    // Normal orderly shutdown closes proxy first then stops daemon cleanly.
    let daemon_pid = desc.daemon_pid;
    let proxy_pid = mcp.pid();
    let stop_elapsed = host.stop().await.expect("orderly stop");
    println!("=== [G-cua 4a] Orderly shutdown elapsed: {}ms ===", stop_elapsed.as_millis());
    tokio::time::sleep(Duration::from_millis(100)).await;
    assert!(!is_pid_alive(daemon_pid), "daemon must exit on orderly shutdown");
    if let Some(ppid) = proxy_pid {
        assert!(!is_pid_alive(ppid), "proxy must exit on orderly shutdown");
    }
    assert!(!desc.socket_path.exists(), "socket file must be cleaned up");
    assert!(!desc.socket_dir.exists(), "private socket dir must be cleaned up");

    let _ = std::fs::remove_dir_all(&home);
}

/// 3. Private socket permissions (0700 dir, 0600 socket) + empirical test of
/// whether another same-user process can connect if it knows the socket path.
#[tokio::test]
async fn test_02_private_socket_permissions_and_same_user_probe() {
    let (cfg, home) = test_config("socket");
    let mut host = EmbeddedDriverHost::new(cfg).unwrap();
    let desc = host.start().await.expect("start embedded daemon");

    let (dir_mode, sock_mode, dir_uid, sock_uid) =
        inspect_socket_security(&desc.socket_dir, &desc.socket_path).unwrap();
    println!(
        "=== [G-cua 3] Socket security: dir_mode={:04o} sock_mode={:04o} dir_uid={} sock_uid={} ===",
        dir_mode, sock_mode, dir_uid, sock_uid
    );
    assert_eq!(dir_mode, 0o700);
    assert_eq!(sock_mode, 0o600);
    let my_uid = unsafe { libc::geteuid() };
    assert_eq!(dir_uid, my_uid);
    assert_eq!(sock_uid, my_uid);

    // Spawn an independent same-user process (python3 one-liner) that knows the socket path
    // and tries to connect and call `metadata` and `list`.
    let sock_str = desc.socket_path.to_string_lossy().into_owned();
    let probe_script = r#"
import socket, sys, json
s = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
s.settimeout(3.0)
s.connect(sys.argv[1])
s.sendall(b'{"method":"metadata"}\n')
data = b""
while b"\n" not in data:
    chunk = s.recv(4096)
    if not chunk: break
    data += chunk
print("META_RESP:" + data.decode("utf-8", "replace").strip())
s.sendall(b'{"method":"list"}\n')
data2 = b""
while b"\n" not in data2:
    chunk = s.recv(65536)
    if not chunk: break
    data2 += chunk
print("LIST_BYTES:" + str(len(data2)))
s.close()
"#;
    let output = Command::new("/usr/bin/python3")
        .args(["-c", probe_script, &sock_str])
        .output()
        .await
        .expect("run same-user probe");
    let stdout = String::from_utf8_lossy(&output.stdout);
    let stderr = String::from_utf8_lossy(&output.stderr);
    println!("=== [G-cua 3] Same-user external process connect probe ===");
    println!("exit_status: {}", output.status);
    println!("stdout: {stdout}");
    if !stderr.is_empty() {
        println!("stderr: {stderr}");
    }
    // Document empirical truth: same-user process CAN connect if it knows the socket path
    // because serve.rs `authenticate_unix_peer` checks UID only (PID check is only for
    // trusted service sessions).
    assert!(
        output.status.success() && stdout.contains("META_RESP:"),
        "expected same-user connect probe to succeed and confirm UID-only UDS auth"
    );

    // Also verify another-socket isolation: connecting to our private socket hits OUR pid.
    let meta = probe_daemon_metadata(&desc.socket_path).await.unwrap();
    assert_eq!(meta.pid, desc.daemon_pid);

    host.stop().await.unwrap();
    let _ = std::fs::remove_dir_all(&home);
}

/// 4b. Killing parent process (SIGKILL) causes daemon to exit automatically via liveness pipe.
#[tokio::test]
async fn test_03_parent_sigkill_exits_daemon_via_liveness_pipe() {
    let bin = require_cua_bin();
    let home = isolated_temp_home("liveness");
    let helper_exe = env!("CARGO_BIN_EXE_tinybot-g-cua-macos-spike");

    let mut parent = Command::new(helper_exe)
        .arg("--liveness-parent-helper")
        .env("CUA_DRIVER_BIN", &bin)
        .env("CUA_ISOLATED_HOME", &home)
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .expect("spawn liveness parent helper");

    let stdout = parent.stdout.take().unwrap();
    let mut lines = BufReader::new(stdout).lines();
    let first_line = tokio::time::timeout(Duration::from_secs(15), lines.next_line())
        .await
        .expect("timeout waiting for helper startup")
        .expect("read helper line")
        .expect("helper exited before printing info");

    let info: Value = serde_json::from_str(&first_line).expect("parse helper JSON");
    let daemon_pid = info["daemon_pid"].as_u64().unwrap() as u32;
    let socket_dir = PathBuf::from(info["socket_dir"].as_str().unwrap());
    assert!(is_pid_alive(daemon_pid), "daemon must be alive before parent SIGKILL");

    // SIGKILL the parent helper abruptly (no Drop, no graceful stop).
    let kill_started = Instant::now();
    parent.kill().await.expect("SIGKILL parent helper");
    let _ = parent.wait().await;

    // Poll until daemon exits on its own via liveness-pipe EOF.
    let deadline = Instant::now() + Duration::from_secs(5);
    let exit_ms = loop {
        if !is_pid_alive(daemon_pid) {
            break kill_started.elapsed().as_millis() as u64;
        }
        assert!(
            Instant::now() < deadline,
            "daemon pid {daemon_pid} did not exit within 5s after parent SIGKILL!"
        );
        tokio::time::sleep(Duration::from_millis(20)).await;
    };

    println!(
        "=== [G-cua 4b] Parent SIGKILL -> daemon pid {} exited via liveness pipe in {}ms ===",
        daemon_pid, exit_ms
    );
    assert!(exit_ms < 5000);

    let _ = std::fs::remove_dir_all(&socket_dir);
    let _ = std::fs::remove_dir_all(&home);
}

/// 4c. Killing daemon triggers generational restart without replaying in-flight calls.
/// 4d. Sending MCP notifications/cancelled during an in-flight call.
/// 4e. Emergency Stop kills current generation within 5s.
#[tokio::test]
async fn test_04_daemon_crash_restart_cancellation_and_stop() {
    let (cfg, home) = test_config("lifecycle");
    let mut host = EmbeddedDriverHost::new(cfg).unwrap();
    let gen1 = host.start().await.expect("start gen1");
    host.mcp_mut().unwrap().initialize().await.expect("init gen1");

    // 4d. Test MCP `notifications/cancelled` during a genuinely slow in-flight call
    // (`run_script` sleeping 2000ms).
    let slow_args = json!({
        "script": "await cua.sleep(2000); return { slept: true };",
        "timeout_ms": 10000
    });
    println!("=== [G-cua 4d] Testing MCP notifications/cancelled during 2000ms `run_script` ===");
    let mcp = host.mcp_mut().unwrap();
    let call_started = Instant::now();
    let req_id = mcp
        .send_tool_call("run_script", slow_args.clone())
        .await
        .expect("send slow run_script call");
    tokio::time::sleep(Duration::from_millis(250)).await;
    mcp.send_cancelled(req_id, "user cancelled via G-cua spike")
        .await
        .expect("send notifications/cancelled");
    let cancel_resp = mcp.read_response(req_id, Duration::from_secs(10)).await;
    let cancel_elapsed_ms = call_started.elapsed().as_millis();
    println!(
        "=== [G-cua 4d] Response after notifications/cancelled (elapsed={}ms): {:?} ===",
        cancel_elapsed_ms,
        cancel_resp.as_ref().map(|v| {
            let s = v.to_string();
            if s.len() > 240 { format!("{}...", &s[..240]) } else { s }
        })
    );
    // Verify the session is still healthy after sending notifications/cancelled.
    let after_cancel = host
        .mcp_mut()
        .unwrap()
        .call_tool("check_permissions", json!({}), Duration::from_secs(5))
        .await
        .expect("proxy remains responsive after notifications/cancelled");
    assert_eq!(
        after_cancel
            .pointer("/structuredContent/source/attribution")
            .and_then(Value::as_str),
        Some("host")
    );

    // 4c. Kill daemon while a 3000ms `run_script` call is genuinely in-flight -> verify in-flight
    // call fails without replay, then trigger generational restart to a fresh PID + socket.
    let crash_args = json!({
        "script": "await cua.sleep(3000); return { should_never_complete: true };",
        "timeout_ms": 10000
    });
    let crash_started = Instant::now();
    let req_id2 = host
        .mcp_mut()
        .unwrap()
        .send_tool_call("run_script", crash_args)
        .await
        .expect("send in-flight call before crash");
    tokio::time::sleep(Duration::from_millis(300)).await;
    let killed_pid = host.simulate_daemon_crash().expect("SIGKILL daemon");
    let inflight_outcome = host
        .mcp_mut()
        .unwrap()
        .read_response(req_id2, Duration::from_secs(8))
        .await;
    let crash_elapsed_ms = crash_started.elapsed().as_millis();
    println!(
        "=== [G-cua 4c] In-flight call outcome after daemon SIGKILL (pid={}, elapsed={}ms): {:?} ===",
        killed_pid, crash_elapsed_ms, inflight_outcome
    );
    // Must fail (Err(Rpc) or Err(Closed)), never silently succeed via replay on a fresh daemon.
    assert!(
        matches!(inflight_outcome, Err(McpError::Rpc { .. }) | Err(McpError::Closed) | Err(McpError::Io(_)))
            || inflight_outcome
                .as_ref()
                .ok()
                .and_then(|v| v.get("isError"))
                .and_then(Value::as_bool)
                == Some(true),
        "expected in-flight call to fail when daemon is killed, got: {inflight_outcome:?}"
    );

    // Restart into generation 2 and confirm fresh PID, fresh socket, clean MCP handshake.
    let gen2 = host.restart_generation().await.expect("restart generation 2");
    println!(
        "=== [G-cua 4c] Generational restart: gen1(pid={}, sock={}) -> gen2(pid={}, sock={}) ===",
        gen1.daemon_pid,
        gen1.socket_path.display(),
        gen2.daemon_pid,
        gen2.socket_path.display()
    );
    assert_ne!(gen1.generation_id, gen2.generation_id);
    assert_ne!(gen1.daemon_pid, gen2.daemon_pid);
    assert_ne!(gen1.socket_path, gen2.socket_path);
    assert_eq!(gen2.generation_seq, 2);

    host.mcp_mut().unwrap().initialize().await.expect("init gen2");
    let perms2 = host
        .mcp_mut()
        .unwrap()
        .call_tool("check_permissions", json!({}), Duration::from_secs(5))
        .await
        .expect("gen2 check_permissions");
    assert_eq!(
        perms2
            .pointer("/structuredContent/source/attribution")
            .and_then(Value::as_str),
        Some("host")
    );

    // 4e. Emergency Stop must kill current generation well within 5s.
    let gen2_pid = gen2.daemon_pid;
    let stop_elapsed = host.emergency_stop().await.expect("emergency stop");
    println!(
        "=== [G-cua 4e] Emergency Stop elapsed: {}ms (budget <= 5000ms) ===",
        stop_elapsed.as_millis()
    );
    assert!(stop_elapsed < Duration::from_secs(5));
    tokio::time::sleep(Duration::from_millis(100)).await;
    assert!(!is_pid_alive(gen2_pid), "gen2 daemon must be dead after Stop");

    let _ = std::fs::remove_dir_all(&home);
}

/// Spawn a local HTTP proxy listener on 127.0.0.1:0 that records every incoming
/// request line (e.g. `CONNECT cua.ai:443 HTTP/1.1`, `GET ...`) and responds 503.
async fn start_proxy_trap() -> (u16, Arc<Mutex<Vec<String>>>, tokio::task::JoinHandle<()>) {
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let port = listener.local_addr().unwrap().port();
    let hits: Arc<Mutex<Vec<String>>> = Arc::new(Mutex::new(Vec::new()));
    let hits_clone = hits.clone();

    let task = tokio::spawn(async move {
        while let Ok((mut stream, _)) = listener.accept().await {
            let hits_inner = hits_clone.clone();
            tokio::spawn(async move {
                let mut buf = [0u8; 2048];
                if let Ok(n) = stream.read(&mut buf).await {
                    if n > 0 {
                        let text = String::from_utf8_lossy(&buf[..n]);
                        let first_line = text.lines().next().unwrap_or("").to_owned();
                        hits_inner.lock().await.push(first_line);
                    }
                }
                let _ = stream
                    .write_all(b"HTTP/1.1 503 Service Unavailable\r\nContent-Length: 0\r\nConnection: close\r\n\r\n")
                    .await;
            });
        }
    });

    (port, hits, task)
}

/// 5. Telemetry & update-check verification via local HTTP_PROXY/HTTPS_PROXY capture
/// AND `lsof -i` socket inspection AND `cua-driver telemetry status --json`.
#[tokio::test]
async fn test_05_telemetry_and_update_check_network_capture() {
    let bin = require_cua_bin();

    // Verify `cua-driver telemetry status --json` under hardened env.
    let home_cli = isolated_temp_home("tel-cli");
    let tel_out = Command::new(&bin)
        .args(["telemetry", "status", "--json"])
        .env_clear()
        .env("DO_NOT_TRACK", "1")
        .env("CUA_DRIVER_RS_TELEMETRY_ENABLED", "0")
        .env("CUA_TELEMETRY_ENABLED", "0")
        .env("CUA_DRIVER_RS_UPDATE_CHECK", "0")
        .env("CUA_DRIVER_RS_HOME", &home_cli)
        .output()
        .await
        .expect("run telemetry status");
    let tel_stdout = String::from_utf8_lossy(&tel_out.stdout);
    println!("=== [G-cua 5] `cua-driver telemetry status --json` (hardened env) ===");
    println!("{tel_stdout}");
    let tel_json: Value = serde_json::from_str(tel_stdout.trim()).expect("parse telemetry status");
    assert_eq!(tel_json["enabled"], Value::Bool(false));
    assert_eq!(tel_json["source"], Value::String("do_not_track".into()));
    let _ = std::fs::remove_dir_all(&home_cli);

    // Control Case A: DO_NOT_TRACK=1 + CUA_DRIVER_RS_TELEMETRY_ENABLED=0 WITHOUT CUA_DRIVER_RS_UPDATE_CHECK=0.
    // Proves whether update check attempts outbound network without CUA_DRIVER_RS_UPDATE_CHECK=0!
    let (port_a, hits_a, task_a) = start_proxy_trap().await;
    let proxy_url_a = format!("http://127.0.0.1:{port_a}");
    let (mut cfg_a, home_a) = test_config("net-control");
    cfg_a.disable_update_check = false;
    cfg_a.test_extra_env = BTreeMap::from([
        ("HOME".into(), home_a.to_string_lossy().into_owned()),
        ("HTTP_PROXY".into(), proxy_url_a.clone()),
        ("HTTPS_PROXY".into(), proxy_url_a.clone()),
        ("http_proxy".into(), proxy_url_a.clone()),
        ("https_proxy".into(), proxy_url_a.clone()),
    ]);
    let mut host_a = EmbeddedDriverHost::new(cfg_a).unwrap();
    let _desc_a = host_a.start().await.expect("start control host");
    host_a.mcp_mut().unwrap().initialize().await.unwrap();
    let _ = host_a.mcp_mut().unwrap().tools_list().await.unwrap();
    // Wait briefly for background update-check thread to fire.
    tokio::time::sleep(Duration::from_millis(1200)).await;
    host_a.stop().await.unwrap();
    let observed_a = hits_a.lock().await.clone();
    task_a.abort();
    println!(
        "=== [G-cua 5A] Control (DO_NOT_TRACK=1, TELEMETRY=0, UPDATE_CHECK unset) proxy hits: {:?} ===",
        observed_a
    );
    let _ = std::fs::remove_dir_all(&home_a);

    // Hardened Case B: DO_NOT_TRACK=1 + CUA_DRIVER_RS_TELEMETRY_ENABLED=0 + CUA_DRIVER_RS_UPDATE_CHECK=0.
    // Must produce ZERO proxy hits AND ZERO open inet sockets via lsof!
    let (port_b, hits_b, task_b) = start_proxy_trap().await;
    let proxy_url_b = format!("http://127.0.0.1:{port_b}");
    let (mut cfg_b, home_b) = test_config("net-hardened");
    cfg_b.disable_update_check = true;
    cfg_b.test_extra_env = BTreeMap::from([
        ("HOME".into(), home_b.to_string_lossy().into_owned()),
        ("HTTP_PROXY".into(), proxy_url_b.clone()),
        ("HTTPS_PROXY".into(), proxy_url_b.clone()),
        ("http_proxy".into(), proxy_url_b.clone()),
        ("https_proxy".into(), proxy_url_b.clone()),
    ]);
    let mut host_b = EmbeddedDriverHost::new(cfg_b).unwrap();
    let desc_b = host_b.start().await.expect("start hardened host");
    let proxy_pid_b = host_b.mcp_mut().unwrap().pid().unwrap();
    host_b.mcp_mut().unwrap().initialize().await.unwrap();
    let _ = host_b.mcp_mut().unwrap().tools_list().await.unwrap();
    let _ = host_b
        .mcp_mut()
        .unwrap()
        .call_tool("check_permissions", json!({}), Duration::from_secs(5))
        .await
        .unwrap();
    tokio::time::sleep(Duration::from_millis(1500)).await;

    // Inspect open inet sockets on both child processes using `lsof -nP -i -a -p <pids>`.
    let lsof_out = Command::new("/usr/sbin/lsof")
        .args([
            "-nP",
            "-i",
            "-a",
            "-p",
            &format!("{},{}", desc_b.daemon_pid, proxy_pid_b),
        ])
        .output()
        .await
        .expect("run lsof");
    let lsof_stdout = String::from_utf8_lossy(&lsof_out.stdout);
    println!(
        "=== [G-cua 5B] lsof -nP -i on daemon({}) + proxy({}): {:?} ===",
        desc_b.daemon_pid, proxy_pid_b, lsof_stdout
    );

    host_b.stop().await.unwrap();
    let observed_b = hits_b.lock().await.clone();
    task_b.abort();
    println!(
        "=== [G-cua 5B] Hardened (DO_NOT_TRACK=1, TELEMETRY=0, UPDATE_CHECK=0) proxy hits: {:?} ===",
        observed_b
    );

    assert!(
        observed_b.is_empty(),
        "hardened embedded daemon/proxy made unexpected outbound requests: {observed_b:?}"
    );
    assert!(
        lsof_stdout.trim().is_empty(),
        "hardened embedded daemon/proxy opened unexpected inet sockets: {lsof_stdout}"
    );
    let _ = std::fs::remove_dir_all(&home_b);
}

/// 6. Screenshot capture attempt + real or synthetic downsampling verification
/// (<= 1600px long edge, <= 1 MiB) + agent-cursor overlay test.
#[tokio::test]
async fn test_06_screenshot_downsampling_and_overlay() {
    // Part A: Unit-verify downsampler on a synthetic 3840x2160 high-entropy PNG (> 1 MiB).
    let mut img = ImageBuffer::<Rgb<u8>, Vec<u8>>::new(3840, 2160);
    let mut state: u32 = 0x1234_5678;
    for (x, y, pixel) in img.enumerate_pixels_mut() {
        state = state.wrapping_mul(1664525).wrapping_add(1013904223);
        let r = ((state >> 24) as u8).wrapping_add((x & 0xff) as u8);
        let g = ((state >> 16) as u8).wrapping_add((y & 0xff) as u8);
        let b = (state >> 8) as u8;
        *pixel = Rgb([r, g, b]);
    }
    let mut raw_png = Cursor::new(Vec::new());
    img.write_to(&mut raw_png, ImageFormat::Png).unwrap();
    let raw_bytes = raw_png.into_inner();
    assert!(raw_bytes.len() > MAX_FRAME_BYTES, "synthetic 4K PNG should exceed 1 MiB");

    let synthetic_down = downsample_screenshot(&raw_bytes, MAX_LONG_EDGE_PX, MAX_FRAME_BYTES)
        .expect("downsample synthetic 4K PNG");
    println!(
        "=== [G-cua 6A] Synthetic 4K downsample: {}x{} ({} bytes) -> {}x{} ({} bytes, {}, q={:?}) ===",
        synthetic_down.orig_width,
        synthetic_down.orig_height,
        synthetic_down.orig_bytes,
        synthetic_down.width,
        synthetic_down.height,
        synthetic_down.bytes.len(),
        synthetic_down.mime_type,
        synthetic_down.jpeg_quality
    );
    assert!(synthetic_down.width.max(synthetic_down.height) <= MAX_LONG_EDGE_PX);
    assert!(synthetic_down.bytes.len() <= MAX_FRAME_BYTES);

    // Part B: Attempt live screenshot + agent-cursor move via embedded daemon on this Mac mini M4.
    let (cfg, home) = test_config("capture");
    let mut host = EmbeddedDriverHost::new(cfg).unwrap();
    let _desc = host.start().await.expect("start embedded daemon");
    let mcp = host.mcp_mut().unwrap();
    mcp.initialize().await.unwrap();

    let perms = mcp
        .call_tool("check_permissions", json!({}), Duration::from_secs(10))
        .await
        .unwrap();
    let sr = perms
        .pointer("/structuredContent/screen_recording")
        .and_then(Value::as_bool)
        .unwrap_or(false);
    let ax = perms
        .pointer("/structuredContent/accessibility")
        .and_then(Value::as_bool)
        .unwrap_or(false);
    println!("=== [G-cua 6B] Live TCC state: accessibility={ax}, screen_recording={sr} ===");

    // Attempt `get_desktop_state` with `max_image_dimension: 0` (full-size raw capture)
    // to verify real pixels, raw dimensions/size, and local downsampling <= 1600px / <= 1 MiB.
    let shot = mcp
        .call_tool(
            "get_desktop_state",
            json!({ "max_image_dimension": 0 }),
            Duration::from_secs(15),
        )
        .await;
    match shot {
        Ok(res) => {
            let is_err = res.get("isError").and_then(Value::as_bool).unwrap_or(false);
            let images: Vec<&Value> = res
                .get("content")
                .and_then(Value::as_array)
                .map(|arr| {
                    arr.iter()
                        .filter(|c| c.get("type").and_then(Value::as_str) == Some("image"))
                        .collect()
                })
                .unwrap_or_default();
            if !is_err && !images.is_empty() {
                let b64 = images[0]["data"].as_str().unwrap_or("");
                let mime = images[0]["mimeType"].as_str().unwrap_or("unknown");
                let decoded = base64::engine::general_purpose::STANDARD
                    .decode(b64)
                    .expect("decode screenshot base64");
                let loaded = image::load_from_memory(&decoded).expect("decode live image");
                let rgb_sample = loaded.to_rgb8();
                let non_black_pixels = rgb_sample
                    .pixels()
                    .step_by(97)
                    .filter(|p| p[0] > 4 || p[1] > 4 || p[2] > 4)
                    .count();
                let down = downsample_screenshot(&decoded, MAX_LONG_EDGE_PX, MAX_FRAME_BYTES)
                    .expect("downsample live screenshot");
                println!(
                    "=== [G-cua 6B] LIVE SCREENSHOT CAPTURED: raw={}x{} ({} bytes, {}, non_black_samples={}) -> downsampled={}x{} ({} bytes, {}, q={:?}) ===",
                    down.orig_width,
                    down.orig_height,
                    down.orig_bytes,
                    mime,
                    non_black_pixels,
                    down.width,
                    down.height,
                    down.bytes.len(),
                    down.mime_type,
                    down.jpeg_quality
                );
                assert!(non_black_pixels > 0, "expected real non-black pixels in live screenshot");
                assert!(down.width.max(down.height) <= MAX_LONG_EDGE_PX);
                assert!(down.bytes.len() <= MAX_FRAME_BYTES);
            } else {
                println!(
                    "=== [G-cua 6B] Live screenshot did not return pixels (isError={is_err}): {} ===",
                    res
                );
            }
        }
        Err(err) => {
            println!("=== [G-cua 6B] Live screenshot RPC error: {err} ===");
        }
    }

    // Attempt `move_cursor` to verify agent-cursor overlay behavior.
    let cursor_move = mcp
        .call_tool("move_cursor", json!({ "x": 320, "y": 240 }), Duration::from_secs(10))
        .await;
    println!("=== [G-cua 6C] Live move_cursor(320, 240): {:?} ===", cursor_move);

    host.stop().await.unwrap();
    let _ = std::fs::remove_dir_all(&home);
}
