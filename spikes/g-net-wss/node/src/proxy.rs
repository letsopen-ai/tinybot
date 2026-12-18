//! Outbound proxy detection (`HTTPS_PROXY` / `ALL_PROXY` / `NO_PROXY` + macOS `scutil --proxy`)
//! and WebSocket transport over direct TCP/TLS, HTTP CONNECT proxy, or SOCKS5 proxy.

use std::collections::HashMap;
use std::net::IpAddr;
use std::sync::Arc;

use anyhow::{anyhow, bail, Context, Result};
use rustls::pki_types::ServerName;
use serde::Serialize;
use tokio::io::{AsyncBufReadExt, AsyncRead, AsyncReadExt, AsyncWrite, AsyncWriteExt, BufReader};
use tokio::net::TcpStream;
use tokio_rustls::TlsConnector;
use tokio_tungstenite::tungstenite::client::IntoClientRequest;
use tokio_tungstenite::tungstenite::protocol::WebSocketConfig;
use tokio_tungstenite::{client_async_with_config, WebSocketStream};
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
    MacOsScutilHttps,
    MacOsScutilHttp,
    MacOsScutilSocks,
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

#[derive(Debug, Clone, Default)]
pub struct ProxyEnvSnapshot {
    pub https_proxy: Option<String>,
    pub http_proxy: Option<String>,
    pub all_proxy: Option<String>,
    pub no_proxy: Option<String>,
    pub scutil: Option<ScutilProxyInfo>,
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
            scutil: read_macos_scutil_proxy(),
        }
    }
}

/// Parses `scutil --proxy` output on macOS (pure function so unit tests run on Linux too).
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

pub fn read_macos_scutil_proxy() -> Option<ScutilProxyInfo> {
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
        Some(parse_scutil_proxy_output(&text))
    }
    #[cfg(not(target_os = "macos"))]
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
        } else if let Some(suffix) = pat.strip_prefix('.') {
            if host_l == suffix || host_l.ends_with(&format!(".{suffix}")) {
                return true;
            }
        }
        if let Some(IpAddr::V4(v4)) = parsed_ip {
            if pat.contains('/') && match_ipv4_cidr(v4, &pat) {
                return true;
            }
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
/// Precedence:
/// 1. `NO_PROXY` / macOS `ExceptionsList` bypass -> Direct
/// 2. `HTTPS_PROXY` (for `wss://`) / `HTTP_PROXY` (for `ws://`) -> `ALL_PROXY`
/// 3. macOS `scutil --proxy` (`HTTPSProxy` / `HTTPProxy` / `SOCKSProxy`)
/// 4. Direct (works seamlessly under Clash TUN)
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
    if let Some(scutil) = &snap.scutil {
        exceptions.extend(scutil.exceptions.iter().cloned());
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

    if let Some(scutil) = &snap.scutil {
        if is_tls && scutil.https_enabled {
            if let (Some(h), Some(p)) = (&scutil.https_host, scutil.https_port) {
                return ResolvedProxy {
                    source: ProxySource::MacOsScutilHttps,
                    kind: Some(ProxyKind::HttpConnect),
                    proxy_url: Some(format!("http://{h}:{p}")),
                };
            }
        }
        if !is_tls && scutil.http_enabled {
            if let (Some(h), Some(p)) = (&scutil.http_host, scutil.http_port) {
                return ResolvedProxy {
                    source: ProxySource::MacOsScutilHttp,
                    kind: Some(ProxyKind::HttpConnect),
                    proxy_url: Some(format!("http://{h}:{p}")),
                };
            }
        }
        if scutil.socks_enabled {
            if let (Some(h), Some(p)) = (&scutil.socks_host, scutil.socks_port) {
                return ResolvedProxy {
                    source: ProxySource::MacOsScutilSocks,
                    kind: Some(ProxyKind::Socks5),
                    proxy_url: Some(format!("socks5h://{h}:{p}")),
                };
            }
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
    /// Detect from env (`HTTPS_PROXY`/`ALL_PROXY`/`NO_PROXY`) + macOS `scutil --proxy`.
    Auto,
    /// Force direct TCP/TLS connection (e.g. to verify Clash TUN without HTTP proxy).
    Direct,
    /// Force an explicit proxy URL (`http://host:port` or `socks5h://host:port`).
    Explicit(String),
}

#[allow(deprecated)]
pub fn default_tls_client_config() -> Arc<rustls::ClientConfig> {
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
    if !status_line.contains(" 200 ") {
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

    // Greeting: VER=5, NMETHODS=1, METHOD=0x00 (No auth)
    stream.write_all(&[0x05, 0x01, 0x00]).await?;
    let mut method_resp = [0u8; 2];
    stream.read_exact(&mut method_resp).await?;
    if method_resp != [0x05, 0x00] {
        bail!("SOCKS5 proxy rejected no-auth greeting: {method_resp:?}");
    }

    // CONNECT request using domain name (ATYP=0x03) so DNS resolves through proxy (socks5h).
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
    // Drain bound address.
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

/// Connects an outbound WebSocket (`ws://` or `wss://`) honoring proxy settings,
/// supporting large frames (up to 64 MiB for ceiling probe tests).
pub async fn connect_outbound_ws(
    ws_url: &str,
    proxy_mode: &ProxyMode,
    custom_tls: Option<Arc<rustls::ClientConfig>>,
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
        let tls_cfg = custom_tls.unwrap_or_else(default_tls_client_config);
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
    ws_cfg.max_message_size = Some(64 * 1024 * 1024);
    ws_cfg.max_frame_size = Some(64 * 1024 * 1024);

    let req = ws_url.into_client_request()?;
    let (ws_stream, _resp) = client_async_with_config(req, boxed, Some(ws_cfg))
        .await
        .with_context(|| format!("WebSocket upgrade to {ws_url}"))?;

    Ok((ws_stream, resolved))
}

#[cfg(test)]
mod tests {
    use super::*;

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
            scutil: Some(parsed),
            ..Default::default()
        };

        // External custom hub domain routes through macOS scutil HTTPS proxy
        let hub_url = Url::parse("wss://hub.example.com/ws/node").unwrap();
        let resolved = resolve_proxy_for_url(&hub_url, &snap);
        assert_eq!(resolved.source, ProxySource::MacOsScutilHttps);
        assert_eq!(resolved.kind, Some(ProxyKind::HttpConnect));
        assert_eq!(resolved.proxy_url.as_deref(), Some("http://127.0.0.1:7897"));

        // Localhost and private LAN bypass proxy via ExceptionsList
        let local_url = Url::parse("ws://127.0.0.1:8787/ws/node").unwrap();
        assert_eq!(
            resolve_proxy_for_url(&local_url, &snap).source,
            ProxySource::DirectNoProxy
        );
        let lan_url = Url::parse("wss://192.168.10.5/ws/node").unwrap();
        assert_eq!(
            resolve_proxy_for_url(&lan_url, &snap).source,
            ProxySource::DirectNoProxy
        );

        // HTTPS_PROXY env overrides scutil
        let env_snap = ProxyEnvSnapshot {
            https_proxy: Some("socks5h://127.0.0.1:1080".to_string()),
            scutil: snap.scutil,
            ..Default::default()
        };
        let resolved_env = resolve_proxy_for_url(&hub_url, &env_snap);
        assert_eq!(resolved_env.source, ProxySource::EnvHttpsProxy);
        assert_eq!(resolved_env.kind, Some(ProxyKind::Socks5));
    }
}
