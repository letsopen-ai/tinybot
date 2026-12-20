//! End-to-end integration test:
//! Two real Rust desktop node clients (`mbp`, `win`) connected simultaneously over TCP WebSocket
//! to a real local `workerd` Hub Durable Object (`wrangler dev`).
//!
//! Run with:
//!   cargo test --test e2e_workerd_hub -- --nocapture --test-threads=1

use std::net::TcpListener;
#[cfg(unix)]
use std::os::unix::process::CommandExt;
use std::path::PathBuf;
use std::process::{Child, Command, Stdio};
use std::sync::atomic::Ordering;
use std::sync::Arc;
use std::time::Duration;

use futures_util::{SinkExt, StreamExt};
use serde_json::{json, Value};
use tinybot_g_net_wss_node::client::{sample_tool, spawn_node, MockToolExecutor, NodeConfig};
use tinybot_g_net_wss_node::crypto::NodeIdentity;
use tinybot_g_net_wss_node::proxy::{connect_outbound_ws, ProxyMode};
use tinybots_protocol::{Frame, Platform, ToolKind};
use tokio_tungstenite::tungstenite::Message;

struct WranglerGuard {
    child: Child,
    persist_dir: PathBuf,
}

impl Drop for WranglerGuard {
    fn drop(&mut self) {
        #[cfg(unix)]
        unsafe {
            // Kill the entire process group (pnpm -> node wrangler -> workerd) so zero orphans remain.
            libc::kill(-(self.child.id() as libc::pid_t), libc::SIGKILL);
        }
        let _ = self.child.kill();
        let _ = self.child.wait();
        let _ = std::fs::remove_dir_all(&self.persist_dir);
    }
}

fn free_local_port() -> u16 {
    let listener = TcpListener::bind("127.0.0.1:0").expect("bind ephemeral port");
    listener.local_addr().unwrap().port()
}

async fn start_workerd_hub() -> (WranglerGuard, u16) {
    let port = free_local_port();
    let hub_dir = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../hub");
    let inspector_port = free_local_port();
    let persist_dir = std::env::temp_dir().join(format!(
        "tinybot-g-net-wrangler-{}-{}",
        std::process::id(),
        port
    ));
    let _ = std::fs::create_dir_all(&persist_dir);

    let mut cmd = Command::new("pnpm");
    cmd.arg("exec")
        .arg("wrangler")
        .arg("dev")
        .arg("--ip")
        .arg("127.0.0.1")
        .arg("--port")
        .arg(port.to_string())
        .arg("--inspector-port")
        .arg(inspector_port.to_string())
        .arg("--persist-to")
        .arg(&persist_dir)
        .arg("--show-interactive-dev-session=false")
        .current_dir(&hub_dir)
        .env("NO_PROXY", "127.0.0.1,localhost")
        .stdout(Stdio::null())
        .stderr(Stdio::piped());
    #[cfg(unix)]
    cmd.process_group(0);

    let child = cmd.spawn().expect("spawn wrangler dev");

    let guard = WranglerGuard { child, persist_dir };
    let http = reqwest::Client::builder().no_proxy().build().unwrap();
    let health_url = format!("http://127.0.0.1:{port}/healthz");

    for _ in 0..120 {
        if let Ok(resp) = http.get(&health_url).send().await {
            if resp.status().is_success() {
                return (guard, port);
            }
        }
        tokio::time::sleep(Duration::from_millis(150)).await;
    }
    panic!("wrangler dev did not become healthy on port {port}");
}

#[tokio::test]
async fn test_two_rust_nodes_against_real_workerd_hub_do() {
    let (_wrangler, port) = start_workerd_hub().await;
    let base_http = format!("http://127.0.0.1:{port}");
    let ws_url = format!("ws://127.0.0.1:{port}/ws/node");
    let http = reqwest::Client::builder().no_proxy().build().unwrap();

    // 1. Generate Ed25519 keys & register mbp + win in Hub DO SQLite
    let mbp_id = NodeIdentity::generate();
    let win_id = NodeIdentity::generate();

    for (id, name, pubkey, platform) in [
        ("m_mbp_e2e", "mbp", mbp_id.pubkey_b64url(), "macos"),
        ("m_win_e2e", "win", win_id.pubkey_b64url(), "windows"),
    ] {
        let resp = http
            .post(format!("{base_http}/admin/machines"))
            .json(&json!({
                "id": id,
                "name": name,
                "pubkey": pubkey,
                "platform": platform,
                "bots": null
            }))
            .send()
            .await
            .unwrap();
        assert!(resp.status().is_success());
    }

    // 2. Connect TWO real Rust nodes simultaneously with identical initial tools -> tool_sets dedup!
    let shared_tools = vec![
        sample_tool("click", "Click on the desktop.", ToolKind::Screen, false),
        sample_tool("get_desktop_state", "Take a screenshot.", ToolKind::Screen, true),
        sample_tool("fs_read", "Read a file inside a permitted folder.", ToolKind::Fs, true),
    ];

    let mut mbp_cfg = NodeConfig::new("m_mbp_e2e", Platform::Macos, &ws_url);
    mbp_cfg.proxy_mode = ProxyMode::Direct;
    mbp_cfg.idle_heartbeat = Duration::from_millis(250);
    mbp_cfg.reconnect_initial_backoff = Duration::from_millis(100);

    let mut win_cfg = NodeConfig::new("m_win_e2e", Platform::Windows, &ws_url);
    win_cfg.proxy_mode = ProxyMode::Direct;
    win_cfg.idle_heartbeat = Duration::from_millis(250);
    win_cfg.reconnect_initial_backoff = Duration::from_millis(100);

    let mbp = spawn_node(
        mbp_cfg,
        mbp_id.clone(),
        shared_tools.clone(),
        Arc::new(MockToolExecutor::new("mbp")),
    );
    let win = spawn_node(
        win_cfg,
        win_id.clone(),
        shared_tools.clone(),
        Arc::new(MockToolExecutor::new("win")),
    );

    mbp.wait_connected(Duration::from_secs(5)).await.unwrap();
    win.wait_connected(Duration::from_secs(5)).await.unwrap();
    // Allow status frames + at least one idle auto-response ping/pong cycle.
    tokio::time::sleep(Duration::from_millis(450)).await;

    let state: Value = http
        .get(format!("{base_http}/admin/state"))
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(state["onlineMachines"], json!(["m_mbp_e2e", "m_win_e2e"]));
    // Identical tools_hash deduplicated into 1 SQLite row!
    assert_eq!(state["toolSets"].as_array().unwrap().len(), 1);
    // Idle static `{"t":"ping"}` answered by setWebSocketAutoResponse with 0 DO ping wakeups!
    assert!(mbp.metrics.pongs_received.load(Ordering::SeqCst) >= 1);
    assert!(win.metrics.pongs_received.load(Ordering::SeqCst) >= 1);
    assert_eq!(state["metrics"]["ws_ping_wakeups"].as_u64().unwrap_or(0), 0);
    println!(
        "[E2E Hibernation] Rust nodes received pongs (mbp={}, win={}) with ws_ping_wakeups=0!",
        mbp.metrics.pongs_received.load(Ordering::SeqCst),
        win.metrics.pongs_received.load(Ordering::SeqCst)
    );

    // 3. Parallel calls dispatched simultaneously across mbp and win
    let mbp_call = http
        .post(format!("{base_http}/api/call"))
        .json(&json!({
            "bot": "bot_main",
            "toolName": "cua_click",
            "arguments": { "machine": "mbp", "x": 111 },
            "callId": "run_e2e:tc_mbp",
            "deadlineMs": 10000
        }))
        .send();
    let win_call = http
        .post(format!("{base_http}/api/call"))
        .json(&json!({
            "bot": "bot_main",
            "toolName": "cua_click",
            "arguments": { "machine": "win", "x": 222 },
            "callId": "run_e2e:tc_win",
            "deadlineMs": 10000
        }))
        .send();
    let (mbp_resp, win_resp) = tokio::join!(mbp_call, win_call);
    let mbp_json: Value = mbp_resp.unwrap().json().await.unwrap();
    let win_json: Value = win_resp.unwrap().json().await.unwrap();
    assert_eq!(mbp_json["ok"], json!(true));
    assert_eq!(win_json["ok"], json!(true));
    assert_eq!(mbp_json["wireToolName"], json!("click"));
    assert_eq!(win_json["wireToolName"], json!("click"));
    let mbp_text = mbp_json["result"]["mcp"]["result"]["content"][0]["text"]
        .as_str()
        .unwrap();
    let win_text = win_json["result"]["mcp"]["result"]["content"][0]["text"]
        .as_str()
        .unwrap();
    assert!(mbp_text.contains("ok:mbp:click:") && !mbp_text.contains("machine"));
    assert!(win_text.contains("ok:win:click:") && !win_text.contains("machine"));
    println!("[E2E Parallel] mbp='{mbp_text}' | win='{win_text}'");

    // 4. Live settings refresh on mbp (+agent_codex) updates Hub tool_sets & union `(only: mbp)`
    let mut mbp_updated = shared_tools.clone();
    mbp_updated.push(sample_tool(
        "agent_codex",
        "Run local Codex CLI.",
        ToolKind::Agent,
        false,
    ));
    mbp.update_tools(mbp_updated, false).unwrap();
    tokio::time::sleep(Duration::from_millis(120)).await;

    let union: Value = http
        .get(format!("{base_http}/api/tools?bot=bot_main&default_machine=mbp"))
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    let codex_tool = union["tools"]
        .as_array()
        .unwrap()
        .iter()
        .find(|t| t["name"] == "agent_codex")
        .expect("agent_codex present after live settings refresh");
    assert!(codex_tool["description"]
        .as_str()
        .unwrap()
        .contains("(only: mbp)"));

    // 5. Real 1 MiB raw PNG screenshot (~1.33 MiB base64 JSON ResultFrame) over TCP WS -> workerd Hub DO
    let shot_resp: Value = http
        .post(format!("{base_http}/api/call"))
        .json(&json!({
            "bot": "bot_main",
            "toolName": "cua_get_desktop_state",
            "arguments": { "machine": "mbp", "screenshot_bytes": 1_048_576 },
            "callId": "run_e2e:tc_shot_1mib",
            "deadlineMs": 15000
        }))
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(shot_resp["ok"], json!(true));
    let b64_len = shot_resp["result"]["mcp"]["result"]["content"][0]["data"]
        .as_str()
        .unwrap()
        .len();
    assert_eq!(b64_len, 1_398_104);
    println!("[E2E 1 MiB Screenshot] Delivered 1,048,576 B raw PNG -> {b64_len} base64 chars (~1.33 MiB JSON frame) over real TCP WS -> workerd Hub DO!");

    // 6. Identity forgery from real Rust node mbp claiming m="m_win_e2e" -> Hub drops mbp, logs event, mbp reconnects!
    let connects_before = mbp.metrics.connect_count.load(Ordering::SeqCst);
    mbp.send_raw_frame(Frame::Status {
        m: "m_win_e2e".to_string(),
        paused: false,
        tools_hash: "sha256:forged".to_string(),
        tools: vec![],
    })
    .unwrap();

    // Wait for Hub to drop & mbp to auto-reconnect cleanly
    let deadline = tokio::time::Instant::now() + Duration::from_secs(5);
    while tokio::time::Instant::now() < deadline {
        if mbp.metrics.connect_count.load(Ordering::SeqCst) > connects_before
            && mbp.metrics.connected.load(Ordering::SeqCst)
        {
            break;
        }
        tokio::time::sleep(Duration::from_millis(30)).await;
    }
    assert!(mbp.metrics.connect_count.load(Ordering::SeqCst) > connects_before);
    let state_after_forgery: Value = http
        .get(format!("{base_http}/admin/state"))
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert!(state_after_forgery["securityEvents"]
        .as_array()
        .unwrap()
        .iter()
        .any(|e| e["event_type"] == "identity_forgery" && e["machine_id"] == "m_mbp_e2e"));
    assert_eq!(win.metrics.connect_count.load(Ordering::SeqCst), 1);

    // 7. Revocation of win drops ONLY win and stops its reconnect loop permanently
    let revoke_resp: Value = http
        .post(format!("{base_http}/admin/machines/m_win_e2e/revoke"))
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(revoke_resp["ok"], json!(true));
    assert_eq!(revoke_resp["disconnected"], json!(true));
    win.wait_revoked(Duration::from_secs(3)).await.unwrap();
    tokio::time::sleep(Duration::from_millis(250)).await;
    assert!(!win.metrics.connected.load(Ordering::SeqCst));
    assert!(mbp.metrics.connected.load(Ordering::SeqCst));

    // Offline fail-fast on revoked/offline win while mbp still executes cleanly
    let post_revoke_mbp: Value = http
        .post(format!("{base_http}/api/call"))
        .json(&json!({
            "bot": "bot_main",
            "toolName": "cua_click",
            "arguments": { "machine": "mbp", "x": 999 },
            "callId": "run_e2e:tc_after_revoke"
        }))
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(post_revoke_mbp["ok"], json!(true));

    // 8. Real TCP/WS payload ceiling sweep against workerd /ws/payload-probe
    let probe_url = format!("ws://127.0.0.1:{port}/ws/payload-probe");
    let (mut probe_ws, _) = connect_outbound_ws(&probe_url, &ProxyMode::Direct, None)
        .await
        .unwrap();
    for (label, size) in [
        ("1 MiB", 1_048_576usize),
        ("1.05 MiB", 1_101_004usize),
        ("1 MiB PNG b64 JSON (1.33 MiB)", 1_398_360usize),
        ("2 MiB", 2 * 1024 * 1024),
        ("4 MiB", 4 * 1024 * 1024),
        ("16 MiB", 16 * 1024 * 1024),
        ("32 MiB - 1 KiB", 32 * 1024 * 1024 - 1024),
    ] {
        let payload = "Z".repeat(size);
        probe_ws.send(Message::Text(payload.into())).await.unwrap();
        let reply = probe_ws.next().await.unwrap().unwrap().into_text().unwrap();
        let v: Value = serde_json::from_str(&reply).unwrap();
        assert_eq!(v["ok"], json!(true));
        assert_eq!(v["bytes"].as_u64(), Some(size as u64));
        println!("[E2E workerd TCP WS ceiling] {label} ({size} B): PASS");
    }

    // Probe > 32 MiB (32 MiB + 1 KiB) to observe exact workerd rejection behavior!
    let over_limit = 32 * 1024 * 1024 + 1024;
    let send_res = probe_ws
        .send(Message::Text("Z".repeat(over_limit).into()))
        .await;
    let over_outcome = match send_res {
        Ok(()) => match tokio::time::timeout(Duration::from_secs(5), probe_ws.next()).await {
            Ok(Some(Ok(Message::Close(frame)))) => format!("CLOSED_BY_SERVER({frame:?})"),
            Ok(Some(Ok(Message::Text(t)))) => format!("ACCEPTED({t})"),
            Ok(Some(Err(e))) => format!("WS_ERR({e})"),
            Ok(None) => "EOF".to_string(),
            Err(_) => "TIMEOUT".to_string(),
            other => format!("OTHER({other:?})"),
        },
        Err(e) => format!("SEND_ERR({e})"),
    };
    println!("[E2E workerd TCP WS ceiling] 32 MiB + 1 KiB ({over_limit} B): {over_outcome}");

    mbp.shutdown().await;
    win.shutdown().await;
}
