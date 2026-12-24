//! Outbound proxy detection (`HTTPS_PROXY` / `NO_PROXY` + OS system proxy)
//! and WebSocket transport with TLS verification always enabled (v7 §5.4, §6.1).

use std::collections::HashMap;
use std::net::IpAddr;
use std::sync::Arc;

use anyhow::{Context, Result, anyhow, bail};
use rustls::pki_types::ServerName;
use serde::Serialize;
use tokio::io::{AsyncBufReadExt, AsyncRead, AsyncReadExt, AsyncWrite, AsyncWriteExt, BufReader};
use tokio::net::TcpStream;
use tokio_rustls::TlsConnector;
use tokio_tungstenite::tungstenite::client::IntoClientRequest;
use tokio_tungstenite::tungstenite::http::HeaderValue;
use tokio_tungstenite::tungstenite::protocol::WebSocketConfig;
use tokio_tungstenite::{WebSocketStream, client_async_with_config};
use url::Url;

pub trait AsyncStream: AsyncRead + AsyncWrite + Unpin + Send {}
impl<T: AsyncRead + AsyncWrite + Unpin + Send> AsyncStream for T {}
pub type BoxedStream = Box<dyn AsyncStream>;
pub type NodeWsStream = WebSocketStream<BoxedStream>;

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum ProxySource {
    EnvHttpsProxy,
    EnvHttpProxy,
    EnvAllProxy,
    SystemHttps,
    SystemHttp,
    SystemSocks,
    DirectNoProxy,
    Direct,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum ProxyKind {
    HttpConnect,
    Socks5,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct ResolvedProxy {
    pub source: ProxySource,
    pub kind: Option<ProxyKind>,
    pub proxy_url: Option<String>,
}

#[derive(Debug, Clone, Default, Serialize)]
pub struct ScutilProxyInfo {
    pub http_enabled: bool,
    pub http_host: Option<String>,
    pub http_port: Option<u16>,
    pub https_enabled: bool,
    pub https_host: Option<String>,
    pub https_port: Option<u16>,
    pub socks_enabled: bool,
    pub socks_host: Option<String>,
    pub socks_port: Option<u16>,
    pub pac_enabled: bool,
    pub pac_url: Option<String>,
    pub exceptions: Vec<String>,
}

impl ScutilProxyInfo {
    fn has_system_proxy(&self) -> bool {
        (self.http_enabled && self.http_host.is_some() && self.http_port.is_some())
            || (self.https_enabled && self.https_host.is_some() && self.https_port.is_some())
            || (self.socks_enabled && self.socks_host.is_some() && self.socks_port.is_some())
    }
}

#[derive(Debug, Clone, Default)]
pub struct ProxyEnvSnapshot {
    pub https_proxy: Option<String>,
    pub http_proxy: Option<String>,
    pub all_proxy: Option<String>,
    pub no_proxy: Option<String>,
    pub system: Option<ScutilProxyInfo>,
}

impl ProxyEnvSnapshot {
    pub fn from_system() -> Self {
        let get = |k: &str| {
            std::env::var(k)
                .ok()
                .or_else(|| std::env::var(k.to_ascii_lowercase()).ok())
                .filter(|v| !v.trim().is_empty())
        };
        Self {
            https_proxy: get("HTTPS_PROXY"),
            http_proxy: get("HTTP_PROXY"),
            all_proxy: get("ALL_PROXY"),
            no_proxy: get("NO_PROXY"),
            system: read_system_proxy(),
        }
    }
}

/// Parses `scutil --proxy` output on macOS (pure function for tests).
pub fn parse_scutil_proxy_output(output: &str) -> ScutilProxyInfo {
    let mut info = ScutilProxyInfo::default();
    let mut kv: HashMap<String, String> = HashMap::new();
    let mut in_exceptions = false;

    for raw_line in output.lines() {
        let line = raw_line.trim();
        if line.starts_with("ExceptionsList") && line.contains("<array>") {
            in_exceptions = true;
            continue;
        }
        if in_exceptions {
            if line == "}" {
                in_exceptions = false;
                continue;
            }
            if let Some((_, val)) = line.split_once(':') {
                let entry = val.trim();
                if !entry.is_empty() {
                    info.exceptions.push(entry.to_string());
                }
            }
            continue;
        }
        if let Some((k, v)) = line.split_once(':') {
            kv.insert(k.trim().to_string(), v.trim().to_string());
        }
    }

    info.http_enabled = kv.get("HTTPEnable").is_some_and(|v| v == "1");
    info.http_host = kv.get("HTTPProxy").cloned();
    info.http_port = kv.get("HTTPPort").and_then(|v| v.parse::<u16>().ok());

    info.https_enabled = kv.get("HTTPSEnable").is_some_and(|v| v == "1");
    info.https_host = kv.get("HTTPSProxy").cloned();
    info.https_port = kv.get("HTTPSPort").and_then(|v| v.parse::<u16>().ok());

    info.socks_enabled = kv.get("SOCKSEnable").is_some_and(|v| v == "1");
    info.socks_host = kv.get("SOCKSProxy").cloned();
    info.socks_port = kv.get("SOCKSPort").and_then(|v| v.parse::<u16>().ok());

    info.pac_enabled = kv.get("ProxyAutoConfigEnable").is_some_and(|v| v == "1");
    info.pac_url = kv.get("ProxyAutoConfigURLString").cloned();
    info
}

/// Parses `reg query` output for Windows WinINET proxy settings (pure function).
pub fn parse_windows_proxy_output(
    proxy_enable_output: &str,
    proxy_server_output: &str,
    proxy_override_output: &str,
) -> Option<ScutilProxyInfo> {
    let enabled = proxy_enable_output
        .lines()
        .find_map(|line| {
            let lower = line.to_ascii_lowercase();
            lower
                .split_once("proxyenable")
                .map(|(_, rest)| rest.contains("0x1"))
        })
        .unwrap_or(false);
    if !enabled {
        return None;
    }
    let server = proxy_server_output
        .lines()
        .find_map(|line| line.split_once("proxyServer"))
        .map(|(_, v)| v.trim().to_string())?;
    let mut info = ScutilProxyInfo {
        pac_enabled: false,
        ..Default::default()
    };
    if let Some((host, port)) = server.split_once(':')
        && let Ok(port) = port.parse::<u16>()
    {
        if server.to_ascii_lowercase().starts_with("https=") {
            info.https_enabled = true;
            info.https_host = Some(host.trim_start_matches("https=").to_string());
            info.https_port = Some(port);
        } else {
            info.http_enabled = true;
            info.http_host = Some(host.to_string());
            info.http_port = Some(port);
        }
    }
    if let Some((_, overrides)) = proxy_override_output
        .lines()
        .find_map(|l| l.split_once("proxyOverride"))
    {
        info.exceptions = overrides
            .split(';')
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_string)
            .collect();
    }
    Some(info)
}

pub fn read_system_proxy() -> Option<ScutilProxyInfo> {
    #[cfg(target_os = "macos")]
    {
        let out = std::process::Command::new("/usr/sbin/scutil")
            .arg("--proxy")
            .output()
            .ok()?;
        if !out.status.success() {
            return None;
        }
        let text = String::from_utf8_lossy(&out.stdout);
        let parsed = parse_scutil_proxy_output(&text);
        if parsed.has_system_proxy() || !parsed.exceptions.is_empty() {
            Some(parsed)
        } else {
            None
        }
    }
    #[cfg(target_os = "windows")]
    {
        let run = |args: &[&str]| -> Option<String> {
            let out = std::process::Command::new("reg").args(args).output().ok()?;
            Some(String::from_utf8_lossy(&out.stdout).to_string())
        };
        let key = r"HKCU\Software\Microsoft\Windows\CurrentVersion\Internet Settings";
        let enable = run(&["query", key, "/v", "ProxyEnable"])?;
        let server = run(&["query", key, "/v", "ProxyServer"]).unwrap_or_default();
        let overrides = run(&["query", key, "/v", "ProxyOverride"]).unwrap_or_default();
        parse_windows_proxy_output(&enable, &server, &overrides)
    }
    #[cfg(not(any(target_os = "macos", target_os = "windows")))]
    {
        None
    }
}

fn match_ipv4_cidr(ip: std::net::Ipv4Addr, cidr: &str) -> bool {
    let Some((net_str, prefix_str)) = cidr.split_once('/') else {
        return false;
    };
    let Ok(net) = net_str.parse::<std::net::Ipv4Addr>() else {
        return false;
    };
    let Ok(prefix) = prefix_str.parse::<u32>() else {
        return false;
    };
    if prefix > 32 {
        return false;
    }
    let mask = if prefix == 0 {
        0u32
    } else {
        !0u32 << (32 - prefix)
    };
    (u32::from(ip) & mask) == (u32::from(net) & mask)
}

pub fn host_matches_exception(host: &str, patterns: &[String]) -> bool {
    let host_l = host.trim_matches(['[', ']']).to_ascii_lowercase();
    let parsed_ip = host_l.parse::<IpAddr>().ok();

    for raw in patterns {
        let pat = raw.trim().to_ascii_lowercase();
        if pat.is_empty() {
            continue;
        }
        if pat == "*" {
            return true;
        }
        if pat == "<local>" && !host_l.contains('.') && parsed_ip.is_none() {
            return true;
        }
        if pat == host_l {
            return true;
        }
        if let Some(suffix) = pat.strip_prefix("*.") {
            if host_l == suffix || host_l.ends_with(&format!(".{suffix}")) {
                return true;
            }
        } else if let Some(suffix) = pat.strip_prefix('.')
            && (host_l == suffix || host_l.ends_with(&format!(".{suffix}")))
        {
            return true;
        }
        if let Some(IpAddr::V4(v4)) = parsed_ip
            && pat.contains('/')
            && match_ipv4_cidr(v4, &pat)
        {
            return true;
        }
    }
    false
}

fn classify_proxy_url(raw: &str) -> (ProxyKind, String) {
    let lower = raw.to_ascii_lowercase();
    if lower.starts_with("socks5://") || lower.starts_with("socks5h://") {
        (ProxyKind::Socks5, raw.to_string())
    } else if lower.starts_with("http://") || lower.starts_with("https://") {
        (ProxyKind::HttpConnect, raw.to_string())
    } else {
        (ProxyKind::HttpConnect, format!("http://{raw}"))
    }
}

/// Resolves the effective proxy for a target `ws://` or `wss://` URL.
///
/// Precedence:
/// 1. `NO_PROXY` / system exceptions bypass -> direct;
/// 2. `HTTPS_PROXY` (wss) or `HTTP_PROXY` (ws), then `ALL_PROXY`;
/// 3. OS system proxy (macOS `scutil --proxy`, Windows WinINET registry);
/// 4. direct TCP/TLS (works under a TUN proxy).
pub fn resolve_proxy_for_url(target_url: &Url, snap: &ProxyEnvSnapshot) -> ResolvedProxy {
    let host = target_url.host_str().unwrap_or("");
    let is_tls = matches!(target_url.scheme(), "wss" | "https");

    let mut exceptions: Vec<String> = Vec::new();
    if let Some(no_proxy) = &snap.no_proxy {
        exceptions.extend(
            no_proxy
                .split(',')
                .map(|s| s.trim().to_string())
                .filter(|s| !s.is_empty()),
        );
    }
    if let Some(system) = &snap.system {
        exceptions.extend(system.exceptions.iter().cloned());
    }
    if host_matches_exception(host, &exceptions) {
        return ResolvedProxy {
            source: ProxySource::DirectNoProxy,
            kind: None,
            proxy_url: None,
        };
    }

    if is_tls {
        if let Some(p) = &snap.https_proxy {
            let (kind, url) = classify_proxy_url(p);
            return ResolvedProxy {
                source: ProxySource::EnvHttpsProxy,
                kind: Some(kind),
                proxy_url: Some(url),
            };
        }
    } else if let Some(p) = &snap.http_proxy {
        let (kind, url) = classify_proxy_url(p);
        return ResolvedProxy {
            source: ProxySource::EnvHttpProxy,
            kind: Some(kind),
            proxy_url: Some(url),
        };
    }

    if let Some(p) = &snap.all_proxy {
        let (kind, url) = classify_proxy_url(p);
        return ResolvedProxy {
            source: ProxySource::EnvAllProxy,
            kind: Some(kind),
            proxy_url: Some(url),
        };
    }

    if let Some(system) = &snap.system {
        if is_tls
            && system.https_enabled
            && let (Some(h), Some(p)) = (&system.https_host, system.https_port)
        {
            return ResolvedProxy {
                source: ProxySource::SystemHttps,
                kind: Some(ProxyKind::HttpConnect),
                proxy_url: Some(format!("http://{h}:{p}")),
            };
        }
        if !is_tls
            && system.http_enabled
            && let (Some(h), Some(p)) = (&system.http_host, system.http_port)
        {
            return ResolvedProxy {
                source: ProxySource::SystemHttp,
                kind: Some(ProxyKind::HttpConnect),
                proxy_url: Some(format!("http://{h}:{p}")),
            };
        }
        if system.socks_enabled
            && let (Some(h), Some(p)) = (&system.socks_host, system.socks_port)
        {
            return ResolvedProxy {
                source: ProxySource::SystemSocks,
                kind: Some(ProxyKind::Socks5),
                proxy_url: Some(format!("socks5h://{h}:{p}")),
            };
        }
    }

    ResolvedProxy {
        source: ProxySource::Direct,
        kind: None,
        proxy_url: None,
    }
}

#[derive(Debug, Clone)]
pub enum ProxyMode {
    /// Detect from env + OS system proxy.
    Auto,
    /// Force direct TCP/TLS.
    Direct,
    /// Force an explicit proxy URL (`http://host:port` or `socks5h://host:port`).
    Explicit(String),
}

#[allow(deprecated)]
fn default_tls_client_config() -> Arc<rustls::ClientConfig> {
    let _ = rustls::crypto::ring::default_provider().install_default();
    let mut root_store = rustls::RootCertStore::empty();
    root_store.extend(webpki_roots::TLS_SERVER_ROOTS.iter().cloned());
    let cfg = rustls::ClientConfig::builder()
        .with_root_certificates(root_store)
        .with_no_client_auth();
    Arc::new(cfg)
}

async fn establish_http_connect_tunnel(
    proxy_url: &Url,
    target_host: &str,
    target_port: u16,
) -> Result<TcpStream> {
    let proxy_host = proxy_url
        .host_str()
        .ok_or_else(|| anyhow!("proxy URL missing host"))?;
    let proxy_port = proxy_url.port_or_known_default().unwrap_or(8080);

    let mut stream = TcpStream::connect((proxy_host, proxy_port))
        .await
        .with_context(|| format!("connect to HTTP proxy {proxy_host}:{proxy_port}"))?;

    let req = format!(
        "CONNECT {target_host}:{target_port} HTTP/1.1\r\nHost: {target_host}:{target_port}\r\nProxy-Connection: Keep-Alive\r\n\r\n"
    );
    stream.write_all(req.as_bytes()).await?;
    stream.flush().await?;

    let mut reader = BufReader::new(stream);
    let mut status_line = String::new();
    reader.read_line(&mut status_line).await?;
    let status_code = status_line.split_whitespace().nth(1).unwrap_or("");
    if !status_code.starts_with('2') {
        bail!("HTTP CONNECT proxy rejected tunnel: {}", status_line.trim());
    }
    loop {
        let mut line = String::new();
        let n = reader.read_line(&mut line).await?;
        if n == 0 || line == "\r\n" || line == "\n" {
            break;
        }
    }
    Ok(reader.into_inner())
}

async fn establish_socks5_tunnel(
    proxy_url: &Url,
    target_host: &str,
    target_port: u16,
) -> Result<TcpStream> {
    let proxy_host = proxy_url
        .host_str()
        .ok_or_else(|| anyhow!("SOCKS5 proxy URL missing host"))?;
    let proxy_port = proxy_url.port_or_known_default().unwrap_or(1080);

    let mut stream = TcpStream::connect((proxy_host, proxy_port))
        .await
        .with_context(|| format!("connect to SOCKS5 proxy {proxy_host}:{proxy_port}"))?;

    stream.write_all(&[0x05, 0x01, 0x00]).await?;
    let mut method_resp = [0u8; 2];
    stream.read_exact(&mut method_resp).await?;
    if method_resp != [0x05, 0x00] {
        bail!("SOCKS5 proxy rejected no-auth greeting: {method_resp:?}");
    }

    let host_bytes = target_host.as_bytes();
    if host_bytes.len() > 255 {
        bail!("target host too long for SOCKS5");
    }
    let mut req = Vec::with_capacity(7 + host_bytes.len());
    req.extend_from_slice(&[0x05, 0x01, 0x00, 0x03, host_bytes.len() as u8]);
    req.extend_from_slice(host_bytes);
    req.extend_from_slice(&target_port.to_be_bytes());
    stream.write_all(&req).await?;
    stream.flush().await?;

    let mut hdr = [0u8; 4];
    stream.read_exact(&mut hdr).await?;
    if hdr[0] != 0x05 || hdr[1] != 0x00 {
        bail!("SOCKS5 CONNECT failed with reply code 0x{:02x}", hdr[1]);
    }
    match hdr[3] {
        0x01 => {
            let mut b = [0u8; 6];
            stream.read_exact(&mut b).await?;
        }
        0x03 => {
            let mut len = [0u8; 1];
            stream.read_exact(&mut len).await?;
            let mut b = vec![0u8; len[0] as usize + 2];
            stream.read_exact(&mut b).await?;
        }
        0x04 => {
            let mut b = [0u8; 18];
            stream.read_exact(&mut b).await?;
        }
        other => bail!("unexpected SOCKS5 ATYP 0x{other:02x}"),
    }
    Ok(stream)
}

/// Whether `host` is a loopback literal or `localhost`.
pub fn is_loopback_host(host: &str) -> bool {
    let trimmed = host.trim_matches(['[', ']']);
    if trimmed.eq_ignore_ascii_case("localhost") {
        return true;
    }
    trimmed
        .parse::<IpAddr>()
        .map(|ip| ip.is_loopback())
        .unwrap_or(false)
}

/// Connects an outbound WebSocket (`ws://` or `wss://`) honoring proxy settings.
///
/// - `ws://` is allowed only for loopback hosts (local tests).
/// - `wss://` always verifies the server certificate against webpki roots.
pub async fn connect_outbound_ws(
    ws_url: &str,
    proxy_mode: &ProxyMode,
) -> Result<(NodeWsStream, ResolvedProxy)> {
    let url = Url::parse(ws_url).with_context(|| format!("invalid ws url '{ws_url}'"))?;
    let host = url
        .host_str()
        .ok_or_else(|| anyhow!("ws url missing host"))?
        .to_string();
    let is_tls = match url.scheme() {
        "wss" => true,
        "ws" => false,
        other => bail!("unsupported WebSocket scheme '{other}'"),
    };
    if !is_tls && !is_loopback_host(&host) {
        bail!("plain ws:// is allowed only for loopback hosts, got '{host}'");
    }
    let port = url
        .port_or_known_default()
        .unwrap_or(if is_tls { 443 } else { 80 });

    let resolved = match proxy_mode {
        ProxyMode::Direct => ResolvedProxy {
            source: ProxySource::Direct,
            kind: None,
            proxy_url: None,
        },
        ProxyMode::Explicit(raw) => {
            let (kind, normalized) = classify_proxy_url(raw);
            ResolvedProxy {
                source: ProxySource::EnvHttpsProxy,
                kind: Some(kind),
                proxy_url: Some(normalized),
            }
        }
        ProxyMode::Auto => {
            let snap = ProxyEnvSnapshot::from_system();
            resolve_proxy_for_url(&url, &snap)
        }
    };

    let tcp = match (&resolved.kind, &resolved.proxy_url) {
        (Some(ProxyKind::HttpConnect), Some(p)) => {
            let p_url = Url::parse(p).with_context(|| format!("invalid proxy url '{p}'"))?;
            establish_http_connect_tunnel(&p_url, &host, port).await?
        }
        (Some(ProxyKind::Socks5), Some(p)) => {
            let p_url = Url::parse(p).with_context(|| format!("invalid socks5 url '{p}'"))?;
            establish_socks5_tunnel(&p_url, &host, port).await?
        }
        _ => TcpStream::connect((host.as_str(), port))
            .await
            .with_context(|| format!("direct TCP connect to {host}:{port}"))?,
    };
    let _ = tcp.set_nodelay(true);

    let boxed: BoxedStream = if is_tls {
        let tls_cfg = default_tls_client_config();
        let connector = TlsConnector::from(tls_cfg);
        let server_name =
            ServerName::try_from(host.clone()).map_err(|_| anyhow!("invalid TLS SNI '{host}'"))?;
        let tls_stream = connector
            .connect(server_name, tcp)
            .await
            .with_context(|| format!("TLS handshake to {host}:{port}"))?;
        Box::new(tls_stream)
    } else {
        Box::new(tcp)
    };

    let mut ws_cfg = WebSocketConfig::default();
    ws_cfg.max_message_size = Some(8 * 1024 * 1024);
    ws_cfg.max_frame_size = Some(8 * 1024 * 1024);

    let mut req = ws_url.into_client_request()?;
    // Sent on the upgrade because neither side tolerates unknown frame fields:
    // an older Hub simply ignores the header.
    req.headers_mut().insert(
        tinybots_protocol::NODE_CAPS_HEADER,
        HeaderValue::from_static(tinybots_protocol::NODE_CAPS),
    );
    let (ws_stream, _resp) = client_async_with_config(req, boxed, Some(ws_cfg))
        .await
        .with_context(|| format!("WebSocket upgrade to {ws_url}"))?;

    Ok((ws_stream, resolved))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::{AtomicUsize, Ordering};
    use std::time::Duration;
    use tokio_tungstenite::accept_hdr_async;
    use tokio_tungstenite::tungstenite::handshake::server::{Request, Response};

    use futures_util::{SinkExt, StreamExt};
    use tokio::net::TcpListener;
    use tokio_tungstenite::accept_async;
    use tokio_tungstenite::tungstenite::Message;

    const SAMPLE_SCUTIL: &str = r#"
<dictionary> {
  ExceptionsList : <array> {
    0 : 127.0.0.1
    1 : 192.168.0.0/16
    2 : 10.0.0.0/8
    3 : 172.16.0.0/12
    4 : localhost
    5 : *.local
    6 : <local>
  }
  HTTPEnable : 1
  HTTPPort : 7897
  HTTPProxy : 127.0.0.1
  HTTPSEnable : 1
  HTTPSPort : 7897
  HTTPSProxy : 127.0.0.1
  ProxyAutoConfigEnable : 0
  SOCKSEnable : 1
  SOCKSPort : 7897
  SOCKSProxy : 127.0.0.1
}
"#;

    #[test]
    fn parses_macos_scutil_proxy_and_respects_exceptions() {
        let parsed = parse_scutil_proxy_output(SAMPLE_SCUTIL);
        assert!(parsed.https_enabled);
        assert_eq!(parsed.https_host.as_deref(), Some("127.0.0.1"));
        assert_eq!(parsed.https_port, Some(7897));
        assert!(parsed.socks_enabled);
        assert_eq!(parsed.exceptions.len(), 7);

        let snap = ProxyEnvSnapshot {
            system: Some(parsed),
            ..Default::default()
        };

        let hub_url = Url::parse("wss://hub.example.com/ws/node").expect("url");
        let resolved = resolve_proxy_for_url(&hub_url, &snap);
        assert_eq!(resolved.source, ProxySource::SystemHttps);
        assert_eq!(resolved.kind, Some(ProxyKind::HttpConnect));
        assert_eq!(resolved.proxy_url.as_deref(), Some("http://127.0.0.1:7897"));

        let local_url = Url::parse("ws://127.0.0.1:8787/ws/node").expect("url");
        assert_eq!(
            resolve_proxy_for_url(&local_url, &snap).source,
            ProxySource::DirectNoProxy
        );
        let lan_url = Url::parse("wss://192.168.10.5/ws/node").expect("url");
        assert_eq!(
            resolve_proxy_for_url(&lan_url, &snap).source,
            ProxySource::DirectNoProxy
        );

        let env_snap = ProxyEnvSnapshot {
            https_proxy: Some("socks5h://127.0.0.1:1080".to_string()),
            system: snap.system.clone(),
            ..Default::default()
        };
        let resolved_env = resolve_proxy_for_url(&hub_url, &env_snap);
        assert_eq!(resolved_env.source, ProxySource::EnvHttpsProxy);
        assert_eq!(resolved_env.kind, Some(ProxyKind::Socks5));
    }

    #[test]
    fn plain_ws_is_rejected_outside_loopback() {
        assert!(is_loopback_host("127.0.0.1"));
        assert!(is_loopback_host("localhost"));
        assert!(is_loopback_host("::1"));
        assert!(!is_loopback_host("example.com"));
        let rt = tokio::runtime::Runtime::new().expect("runtime");
        let err = rt
            .block_on(connect_outbound_ws(
                "ws://example.com:8080/ws",
                &ProxyMode::Direct,
            ))
            .err()
            .expect("non-loopback ws must be rejected");
        assert!(err.to_string().contains("loopback"));
    }

    #[tokio::test]
    #[allow(deprecated)]
    async fn tls_verification_rejects_self_signed_server() {
        #[allow(deprecated)]
        fn install() {
            let _ = rustls::crypto::ring::default_provider().install_default();
        }
        install();
        let cert = rcgen::generate_simple_self_signed(vec!["localhost".to_string()])
            .expect("self-signed cert");
        let cert_der = cert.cert.der().clone();
        let key_der = rustls::pki_types::PrivateKeyDer::try_from(cert.key_pair.serialize_der())
            .expect("key der");
        let server_cfg = rustls::ServerConfig::builder()
            .with_no_client_auth()
            .with_single_cert(vec![cert_der], key_der)
            .expect("server config");
        let acceptor = tokio_rustls::TlsAcceptor::from(Arc::new(server_cfg));
        let listener = TcpListener::bind("127.0.0.1:0").await.expect("listen");
        let port = listener.local_addr().expect("addr").port();
        let server = tokio::spawn(async move {
            let (tcp, _) = listener.accept().await.expect("accept");
            if let Ok(tls) = acceptor.accept(tcp).await {
                let _ = accept_async(tls).await;
            }
            tokio::time::sleep(Duration::from_millis(100)).await;
        });
        let url = format!("wss://localhost:{port}/ws/node");
        let result = tokio::time::timeout(
            Duration::from_secs(5),
            connect_outbound_ws(&url, &ProxyMode::Direct),
        )
        .await
        .expect("timeout");
        assert!(result.is_err(), "self-signed certificate must be rejected");
        let _ = server.await;
    }

    #[tokio::test]
    async fn connects_ws_loopback_through_http_connect_proxy() {
        let wss_listener = TcpListener::bind("127.0.0.1:0").await.expect("listen");
        let wss_port = wss_listener.local_addr().expect("addr").port();
        let wss_task = tokio::spawn(async move {
            let (tcp, _) = wss_listener.accept().await.expect("accept");
            // The Hub reads this header to decide whether to send `bot_avatar`.
            #[allow(clippy::result_large_err)]
            let check = |req: &Request, res: Response| {
                assert_eq!(
                    req.headers()
                        .get("x-tinybots-node-caps")
                        .and_then(|value| value.to_str().ok()),
                    Some("bot-avatar")
                );
                Ok(res)
            };
            let mut ws = accept_hdr_async(tcp, check).await.expect("ws");
            if let Some(Ok(Message::Text(text))) = ws.next().await {
                let _ = ws.send(Message::Text(text)).await;
            }
            tokio::time::sleep(Duration::from_millis(100)).await;
        });

        let proxy_listener = TcpListener::bind("127.0.0.1:0").await.expect("proxy");
        let proxy_port = proxy_listener.local_addr().expect("addr").port();
        let hits = Arc::new(AtomicUsize::new(0));
        let hits_srv = Arc::clone(&hits);
        let proxy_task = tokio::spawn(async move {
            let (stream, _) = proxy_listener.accept().await.expect("accept");
            let mut reader = BufReader::new(stream);
            let mut req_line = String::new();
            reader.read_line(&mut req_line).await.expect("line");
            assert!(req_line.starts_with("CONNECT 127.0.0.1:"));
            let target = req_line
                .split_whitespace()
                .nth(1)
                .expect("target")
                .to_string();
            loop {
                let mut hdr = String::new();
                let n = reader.read_line(&mut hdr).await.expect("hdr");
                if n == 0 || hdr == "\r\n" || hdr == "\n" {
                    break;
                }
            }
            hits_srv.fetch_add(1, Ordering::SeqCst);
            let mut client_tcp = reader.into_inner();
            let target_port: u16 = target
                .split(':')
                .nth(1)
                .and_then(|p| p.parse().ok())
                .expect("port");
            let mut upstream = TcpStream::connect(("127.0.0.1", target_port))
                .await
                .expect("upstream");
            client_tcp
                .write_all(b"HTTP/1.1 200 Connection Established\r\n\r\n")
                .await
                .expect("response");
            let _ = tokio::io::copy_bidirectional(&mut client_tcp, &mut upstream).await;
        });

        let ws_url = format!("ws://127.0.0.1:{wss_port}/ws/node");
        let proxy_url = format!("http://127.0.0.1:{proxy_port}");
        let (mut ws, resolved) = tokio::time::timeout(
            Duration::from_secs(5),
            connect_outbound_ws(&ws_url, &ProxyMode::Explicit(proxy_url)),
        )
        .await
        .expect("timeout")
        .expect("connect");
        assert_eq!(resolved.kind, Some(ProxyKind::HttpConnect));
        assert_eq!(hits.load(Ordering::SeqCst), 1);

        ws.send(Message::Text("hello".into())).await.expect("send");
        let echo = tokio::time::timeout(Duration::from_secs(5), ws.next())
            .await
            .expect("timeout")
            .expect("next")
            .expect("ok");
        assert_eq!(echo.into_text().expect("text").as_str(), "hello");
        drop(ws);
        proxy_task.abort();
        let _ = wss_task.await;
    }
}
