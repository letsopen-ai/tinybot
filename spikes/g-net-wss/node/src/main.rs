use std::time::Instant;

use anyhow::Result;
use futures_util::{SinkExt, StreamExt};
use tinybot_g_net_wss_node::proxy::{
    connect_outbound_ws, resolve_proxy_for_url, ProxyEnvSnapshot, ProxyMode,
};
use tokio_tungstenite::tungstenite::Message;
use url::Url;

#[tokio::main]
async fn main() -> Result<()> {
    let args: Vec<String> = std::env::args().collect();
    match args.get(1).map(String::as_str) {
        Some("probe-proxy") => {
            let target = args
                .get(2)
                .map(String::as_str)
                .unwrap_or("wss://hub.example.com/ws/node");
            let snap = ProxyEnvSnapshot::from_system();
            let url = Url::parse(target)?;
            let resolved = resolve_proxy_for_url(&url, &snap);
            println!(
                "{}",
                serde_json::to_string_pretty(&serde_json::json!({
                    "target": target,
                    "env": {
                        "HTTPS_PROXY": snap.https_proxy,
                        "HTTP_PROXY": snap.http_proxy,
                        "ALL_PROXY": snap.all_proxy,
                        "NO_PROXY": snap.no_proxy,
                    },
                    "macos_scutil": snap.scutil,
                    "resolved": resolved,
                }))?
            );
        }
        Some("probe-wss") => {
            let url = args
                .get(2)
                .map(String::as_str)
                .unwrap_or("wss://echo.websocket.org");
            let mode = match args.get(3).map(String::as_str) {
                Some("--direct") => ProxyMode::Direct,
                Some(p) if p.starts_with("http://") || p.starts_with("socks5") => {
                    ProxyMode::Explicit(p.to_string())
                }
                _ => ProxyMode::Auto,
            };
            let started = Instant::now();
            let (mut ws, resolved) = connect_outbound_ws(url, &mode, None).await?;
            let connect_ms = started.elapsed().as_millis();
            let ping_started = Instant::now();
            let payload = format!("tinybot-g-net-probe-{}", connect_ms);
            ws.send(Message::Text(payload.clone().into())).await?;
            let mut reply = None;
            for _ in 0..3 {
                if let Some(Ok(Message::Text(text))) = ws.next().await {
                    let s = text.to_string();
                    if s == payload {
                        reply = Some(s);
                        break;
                    }
                    // Some echo servers send an initial banner message first; keep reading.
                    reply = Some(s);
                }
            }
            let rtt_ms = ping_started.elapsed().as_millis();
            let _ = ws.close(None).await;
            println!(
                "{}",
                serde_json::to_string_pretty(&serde_json::json!({
                    "url": url,
                    "resolved_proxy": resolved,
                    "connect_ms": connect_ms,
                    "echo_rtt_ms": rtt_ms,
                    "matched_echo": reply.as_deref() == Some(payload.as_str()),
                    "sample_reply": reply,
                }))?
            );
        }
        _ => {
            eprintln!("Usage:");
            eprintln!("  tinybot-g-net-wss-node probe-proxy [target_wss_url]");
            eprintln!("  tinybot-g-net-wss-node probe-wss <wss_url> [--direct | <proxy_url>]");
        }
    }
    Ok(())
}
