use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::Arc;
use std::time::Duration;

use futures_util::{SinkExt, StreamExt};
use rcgen::generate_simple_self_signed;
use rustls::pki_types::CertificateDer;
use serde_json::{json, Map};
use tinybot_g_net_wss_node::client::{
    dummy_call_request, sample_tool, spawn_node, MockToolExecutor, NodeConfig,
};
use tinybot_g_net_wss_node::crypto::NodeIdentity;
use tinybot_g_net_wss_node::proxy::{connect_outbound_ws, ProxyKind, ProxyMode, ProxySource};
use tinybots_protocol::{Frame, Origin, Platform, ResultStatus, ToolKind};
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};
use tokio::net::TcpListener;
use tokio_rustls::TlsAcceptor;
use tokio_tungstenite::accept_async;
use tokio_tungstenite::tungstenite::Message;

#[allow(deprecated)]
fn install_crypto_provider() {
    let _ = rustls::crypto::ring::default_provider().install_default();
}

#[allow(deprecated)]
#[tokio::test]
async fn test_wss_tls_over_http_connect_proxy_tunnel() {
    install_crypto_provider();

    // 1. Self-signed TLS cert for localhost
    let cert = generate_simple_self_signed(vec!["localhost".to_string()]).unwrap();
    let cert_der: CertificateDer<'static> = cert.cert.der().clone();
    let key_der = rustls::pki_types::PrivateKeyDer::try_from(cert.key_pair.serialize_der()).unwrap();

    let server_tls_cfg = rustls::ServerConfig::builder()
        .with_no_client_auth()
        .with_single_cert(vec![cert_der.clone()], key_der)
        .unwrap();
    let acceptor = TlsAcceptor::from(Arc::new(server_tls_cfg));

    let mut roots = rustls::RootCertStore::empty();
    roots.add(cert_der).unwrap();
    let client_tls_cfg = Arc::new(
        rustls::ClientConfig::builder()
            .with_root_certificates(roots)
            .with_no_client_auth(),
    );

    // 2. Start local WSS server
    let wss_listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let wss_port = wss_listener.local_addr().unwrap().port();
    let wss_task = tokio::spawn(async move {
        let (tcp, _) = wss_listener.accept().await.unwrap();
        let tls = acceptor.accept(tcp).await.unwrap();
        let mut ws = accept_async(tls).await.unwrap();
        if let Some(Ok(Message::Text(text))) = ws.next().await {
            ws.send(Message::Text(text)).await.unwrap();
        }
        let _ = tokio::time::timeout(Duration::from_millis(500), ws.close(None)).await;
    });

    // 3. Start local HTTP CONNECT proxy server
    let proxy_listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let proxy_port = proxy_listener.local_addr().unwrap().port();
    let connect_hits = Arc::new(AtomicUsize::new(0));
    let connect_hits_srv = Arc::clone(&connect_hits);

    let proxy_task = tokio::spawn(async move {
        let (stream, _) = proxy_listener.accept().await.unwrap();
        let mut reader = BufReader::new(stream);
        let mut req_line = String::new();
        reader.read_line(&mut req_line).await.unwrap();
        assert!(req_line.starts_with("CONNECT localhost:"));
        let target = req_line.split_whitespace().nth(1).unwrap().to_string();
        loop {
            let mut hdr = String::new();
            let n = reader.read_line(&mut hdr).await.unwrap();
            if n == 0 || hdr == "\r\n" || hdr == "\n" {
                break;
            }
        }
        connect_hits_srv.fetch_add(1, Ordering::SeqCst);
        let mut client_tcp = reader.into_inner();
        let target_port: u16 = target.split(':').nth(1).unwrap().parse().unwrap();
        let mut upstream = tokio::net::TcpStream::connect(("127.0.0.1", target_port))
            .await
            .unwrap();
        client_tcp
            .write_all(b"HTTP/1.1 200 Connection Established\r\n\r\n")
            .await
            .unwrap();
        let _ = tokio::io::copy_bidirectional(&mut client_tcp, &mut upstream).await;
    });

    // 4. Connect WSS through HTTP CONNECT proxy with explicit timeout
    let ws_url = format!("wss://localhost:{wss_port}/ws/node");
    let proxy_url = format!("http://127.0.0.1:{proxy_port}");
    let (mut ws, resolved) = tokio::time::timeout(
        Duration::from_secs(5),
        connect_outbound_ws(
            &ws_url,
            &ProxyMode::Explicit(proxy_url),
            Some(client_tls_cfg),
        ),
    )
    .await
    .expect("connect_outbound_ws timed out")
    .expect("connect wss over HTTP CONNECT proxy");

    assert_eq!(resolved.source, ProxySource::EnvHttpsProxy);
    assert_eq!(resolved.kind, Some(ProxyKind::HttpConnect));
    assert_eq!(connect_hits.load(Ordering::SeqCst), 1);

    let ping = Frame::Ping { ts: None }.to_json_string().unwrap();
    tokio::time::timeout(Duration::from_secs(5), ws.send(Message::Text(ping.clone().into())))
        .await
        .expect("ws send timed out")
        .unwrap();
    let echoed = tokio::time::timeout(Duration::from_secs(5), ws.next())
        .await
        .expect("ws recv timed out")
        .unwrap()
        .unwrap();
    assert_eq!(echoed.into_text().unwrap().as_str(), ping);

    let _ = tokio::time::timeout(Duration::from_millis(500), ws.close(None)).await;
    drop(ws);
    let _ = tokio::time::timeout(Duration::from_secs(2), wss_task).await;
    proxy_task.abort();
}

#[tokio::test]
async fn test_heartbeat_abort_in_flight_and_reconnect_backoff() {
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let port = listener.local_addr().unwrap().port();
    let identity = NodeIdentity::generate();
    let id_verify = identity.clone();

    // Mock server: on connection 1, authenticates, dispatches a slow 5s call, and blackholes pings
    // so the node aborts in-flight work after heartbeat_abort_timeout and reconnects on connection 2.
    let srv_task = tokio::spawn(async move {
        for conn_idx in 0..2 {
            let (tcp, _) = listener.accept().await.unwrap();
            let mut ws = accept_async(tcp).await.unwrap();

            // hello
            let hello = ws.next().await.unwrap().unwrap().into_text().unwrap();
            assert!(matches!(Frame::from_json_str(&hello).unwrap(), Frame::Hello { .. }));
            // challenge
            ws.send(Message::Text(
                Frame::Challenge {
                    nonce: format!("nonce_{conn_idx}"),
                }
                .to_json_string()
                .unwrap()
                .into(),
            ))
            .await
            .unwrap();
            // auth
            let auth_txt = ws.next().await.unwrap().unwrap().into_text().unwrap();
            if let Frame::Auth { sig } = Frame::from_json_str(&auth_txt).unwrap() {
                assert!(id_verify.verify_challenge(&format!("nonce_{conn_idx}"), "m_hb", "hub_main", &sig));
            } else {
                panic!("expected auth");
            }
            // status
            let status_txt = ws.next().await.unwrap().unwrap().into_text().unwrap();
            assert!(matches!(Frame::from_json_str(&status_txt).unwrap(), Frame::Status { .. }));

            if conn_idx == 0 {
                // Dispatch a 5000ms call and intentionally DO NOT respond to pings
                let mut args = Map::new();
                args.insert("sleep_ms".to_string(), json!(5000));
                let call = Frame::Call {
                    m: "m_hb".to_string(),
                    id: "run_hb:tc_1".to_string(),
                    bot: "bot_main".to_string(),
                    bot_name: None,
                    origin: Origin::Chat,
                    deadline_ms: Some(10_000),
                    mcp: dummy_call_request("click", args),
                };
                ws.send(Message::Text(call.to_json_string().unwrap().into()))
                    .await
                    .unwrap();
                // Drain until client drops the socket due to missing heartbeat pong
                while let Some(Ok(_)) = ws.next().await {}
            } else {
                // On connection 2, reply normally to one ping and hold open briefly
                if let Some(Ok(Message::Text(t))) = ws.next().await {
                    if let Ok(Frame::Ping { ts }) = Frame::from_json_str(&t) {
                        let _ = ws
                            .send(Message::Text(
                                Frame::Pong { ts }.to_json_string().unwrap().into(),
                            ))
                            .await;
                    }
                }
                tokio::time::sleep(Duration::from_millis(200)).await;
            }
        }
    });

    let mut cfg = NodeConfig::new("m_hb", Platform::Macos, format!("ws://127.0.0.1:{port}/ws/node"));
    cfg.proxy_mode = ProxyMode::Direct;
    cfg.idle_heartbeat = Duration::from_millis(80);
    cfg.active_heartbeat = Duration::from_millis(80);
    cfg.heartbeat_abort_timeout = Duration::from_millis(320);
    cfg.reconnect_initial_backoff = Duration::from_millis(60);

    let handle = spawn_node(
        cfg,
        identity,
        vec![sample_tool("click", "click screen", ToolKind::Screen, false)],
        Arc::new(MockToolExecutor::new("hb")),
    );

    handle.wait_connected(Duration::from_secs(3)).await.unwrap();

    // Wait for abort + reconnect (connect_count >= 2)
    let deadline = tokio::time::Instant::now() + Duration::from_secs(4);
    while tokio::time::Instant::now() < deadline {
        if handle.metrics.calls_aborted_heartbeat.load(Ordering::SeqCst) >= 1
            && handle.metrics.connect_count.load(Ordering::SeqCst) >= 2
        {
            break;
        }
        tokio::time::sleep(Duration::from_millis(25)).await;
    }

    assert_eq!(handle.metrics.calls_aborted_heartbeat.load(Ordering::SeqCst), 1);
    assert!(handle.metrics.connect_count.load(Ordering::SeqCst) >= 2);
    assert_eq!(handle.metrics.calls_executed.load(Ordering::SeqCst), 0);

    handle.shutdown().await;
    let _ = srv_task.await;
}

#[tokio::test]
async fn test_downstream_identity_check_cancel_and_idempotency() {
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let port = listener.local_addr().unwrap().port();
    let identity = NodeIdentity::generate();

    let srv_task = tokio::spawn(async move {
        let (tcp, _) = listener.accept().await.unwrap();
        let mut ws = accept_async(tcp).await.unwrap();

        let _ = ws.next().await; // hello
        ws.send(Message::Text(
            Frame::Challenge {
                nonce: "nonce_sec".to_string(),
            }
            .to_json_string()
            .unwrap()
            .into(),
        ))
        .await
        .unwrap();
        let _ = ws.next().await; // auth
        let _ = ws.next().await; // status

        // 1. Send call with WRONG machine_id -> must be rejected silently by node
        ws.send(Message::Text(
            Frame::Call {
                m: "m_other_machine".to_string(),
                id: "run_wrong:tc_1".to_string(),
                bot: "bot_main".to_string(),
                bot_name: None,
                origin: Origin::Chat,
                deadline_ms: None,
                mcp: dummy_call_request("click", Map::new()),
            }
            .to_json_string()
            .unwrap()
            .into(),
        ))
        .await
        .unwrap();

        // 2. Send valid call + duplicate call with same call_id -> executed strictly once
        let valid_call = Frame::Call {
            m: "m_sec".to_string(),
            id: "run_dup:tc_1".to_string(),
            bot: "bot_main".to_string(),
            bot_name: None,
            origin: Origin::Chat,
            deadline_ms: None,
            mcp: dummy_call_request("click", Map::new()),
        };
        ws.send(Message::Text(valid_call.to_json_string().unwrap().into()))
            .await
            .unwrap();
        let first_res = ws.next().await.unwrap().unwrap().into_text().unwrap();
        assert!(matches!(
            Frame::from_json_str(&first_res).unwrap(),
            Frame::Result { status: ResultStatus::Ok, .. }
        ));

        ws.send(Message::Text(valid_call.to_json_string().unwrap().into()))
            .await
            .unwrap();
        let second_res = ws.next().await.unwrap().unwrap().into_text().unwrap();
        assert_eq!(first_res, second_res);

        // 3. Send slow call then cancel -> must abort and return Cancelled
        let mut args = Map::new();
        args.insert("sleep_ms".to_string(), json!(5000));
        ws.send(Message::Text(
            Frame::Call {
                m: "m_sec".to_string(),
                id: "run_cancel:tc_1".to_string(),
                bot: "bot_main".to_string(),
                bot_name: None,
                origin: Origin::Chat,
                deadline_ms: None,
                mcp: dummy_call_request("click", args),
            }
            .to_json_string()
            .unwrap()
            .into(),
        ))
        .await
        .unwrap();
        tokio::time::sleep(Duration::from_millis(40)).await;
        ws.send(Message::Text(
            Frame::Cancel {
                m: "m_sec".to_string(),
                id: "run_cancel:tc_1".to_string(),
            }
            .to_json_string()
            .unwrap()
            .into(),
        ))
        .await
        .unwrap();
        let cancel_res = ws.next().await.unwrap().unwrap().into_text().unwrap();
        assert!(matches!(
            Frame::from_json_str(&cancel_res).unwrap(),
            Frame::Result { status: ResultStatus::Cancelled, .. }
        ));
    });

    let mut cfg = NodeConfig::new("m_sec", Platform::Macos, format!("ws://127.0.0.1:{port}/ws/node"));
    cfg.proxy_mode = ProxyMode::Direct;

    let handle = spawn_node(
        cfg,
        identity,
        vec![sample_tool("click", "click screen", ToolKind::Screen, false)],
        Arc::new(MockToolExecutor::new("sec")),
    );

    srv_task.await.unwrap();
    assert_eq!(handle.metrics.security_rejections.load(Ordering::SeqCst), 1);
    assert_eq!(handle.metrics.calls_executed.load(Ordering::SeqCst), 1);
    assert_eq!(handle.metrics.calls_cancelled.load(Ordering::SeqCst), 1);

    handle.shutdown().await;
}
