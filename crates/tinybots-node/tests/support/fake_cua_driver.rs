//! Minimal fake `cua-driver` used only by the screen integration tests.
//! Compiled at test time by the integration test with `rustc` (std only).

#![allow(dead_code)]

use std::fs::{self, OpenOptions};
use std::io::{BufRead, BufReader, Read, Write};
use std::path::PathBuf;
use std::process;
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::Duration;

const TINY_PNG_B64: &str =
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";

fn main() {
    let args: Vec<String> = std::env::args().collect();
    let home = std::env::var("CUA_DRIVER_RS_HOME").ok().map(PathBuf::from);
    match args.get(1).map(String::as_str) {
        Some("serve") => run_daemon(&args, home),
        Some("mcp") => run_mcp(&args, home),
        _ => {
            eprintln!("fake cua-driver expects 'serve' or 'mcp'");
            process::exit(2);
        }
    }
}

fn find_arg(args: &[String], name: &str) -> Option<String> {
    args.iter()
        .position(|arg| arg == name)
        .and_then(|idx| args.get(idx + 1).cloned())
}

fn env_or(name: &str) -> String {
    std::env::var(name).unwrap_or_else(|_| "<unset>".to_string())
}

fn ctrl_exists(home: &Option<PathBuf>, name: &str) -> bool {
    home.as_ref()
        .map(|dir| dir.join(name).exists())
        .unwrap_or(false)
}

fn ctrl_remove(home: &Option<PathBuf>, name: &str) {
    if let Some(dir) = home {
        let _ = fs::remove_file(dir.join(name));
    }
}

fn log_event(home: &Option<PathBuf>, line: &str) {
    let Some(dir) = home else { return };
    let _ = fs::create_dir_all(dir);
    if let Ok(mut file) = OpenOptions::new()
        .create(true)
        .append(true)
        .open(dir.join("events.log"))
    {
        let mut payload = line.to_string();
        payload.push('\n');
        let _ = file.write_all(payload.as_bytes());
        let _ = file.flush();
    }
}

#[cfg(unix)]
fn run_daemon(args: &[String], home: Option<PathBuf>) {
    use std::os::unix::fs::PermissionsExt;
    use std::os::unix::net::UnixListener;

    let socket = find_arg(args, "--socket").expect("--socket argument");
    let host_pid = env_or("CUA_DRIVER_EMBEDDED_HOST_PID");
    let bundle = find_arg(args, "--host-bundle-id").unwrap_or_default();
    log_event(
        &home,
        &format!(
            "daemon_start pid={} args={} env_do_not_track={} env_update_check={} env_telemetry={} env_permission_mode={} env_screencapture={} env_embedded={} env_bundle_id={}",
            process::id(),
            args.join(" "),
            env_or("DO_NOT_TRACK"),
            env_or("CUA_DRIVER_RS_UPDATE_CHECK"),
            env_or("CUA_DRIVER_RS_TELEMETRY_ENABLED"),
            env_or("CUA_DRIVER_PERMISSION_MODE"),
            env_or("CUA_DRIVER_DISABLE_SCREENCAPTURE"),
            env_or("CUA_DRIVER_EMBEDDED"),
            env_or("CUA_DRIVER_HOST_BUNDLE_ID"),
        ),
    );

    if ctrl_exists(&home, "crash_always") {
        log_event(&home, &format!("daemon_exit_crash_always pid={}", process::id()));
        process::exit(1);
    }
    if ctrl_exists(&home, "crash_once") {
        ctrl_remove(&home, "crash_once");
        log_event(&home, &format!("daemon_exit_crash_once pid={}", process::id()));
        process::exit(1);
    }

    let listener = UnixListener::bind(&socket).unwrap_or_else(|err| {
        eprintln!("fake daemon bind failed: {err}");
        process::exit(3);
    });
    let _ = fs::set_permissions(&socket, fs::Permissions::from_mode(0o600));

    let crash_home = home.clone();
    thread::spawn(move || loop {
        thread::sleep(Duration::from_millis(20));
        if ctrl_exists(&crash_home, "crash_once") {
            ctrl_remove(&crash_home, "crash_once");
            log_event(
                &crash_home,
                &format!("daemon_runtime_crash pid={}", process::id()),
            );
            process::exit(1);
        }
    });

    let liveness_home = home.clone();
    thread::spawn(move || {
        let stdin = std::io::stdin();
        let mut handle = stdin.lock();
        let mut buf = [0u8; 128];
        loop {
            match handle.read(&mut buf) {
                Ok(0) | Err(_) => break,
                Ok(_) => {}
            }
        }
        log_event(
            &liveness_home,
            &format!("daemon_liveness_eof pid={}", process::id()),
        );
        process::exit(0);
    });

    for incoming in listener.incoming() {
        match incoming {
            Ok(stream) => {
                let conn_home = home.clone();
                let host_pid = host_pid.clone();
                let bundle = bundle.clone();
                thread::spawn(move || handle_daemon_conn(stream, &conn_home, &host_pid, &bundle));
            }
            Err(_) => break,
        }
    }
}

#[cfg(unix)]
fn handle_daemon_conn(
    stream: std::os::unix::net::UnixStream,
    home: &Option<PathBuf>,
    host_pid: &str,
    bundle: &str,
) {
    let Ok(clone) = stream.try_clone() else { return };
    let mut reader = BufReader::new(clone);
    let mut line = String::new();
    if reader.read_line(&mut line).unwrap_or(0) == 0 {
        return;
    }
    let parsed = parse_json(line.trim()).unwrap_or(J::Null);
    let method = parsed.get_str("method").unwrap_or("");
    let response = if method == "metadata" {
        metadata_response(bundle)
    } else if method == "initialize" {
        jsonrpc_result(
            &id_of(&parsed),
            "{\"protocolVersion\":\"2025-11-25\",\"capabilities\":{\"tools\":{}},\"serverInfo\":{\"name\":\"fake-cua-driver\",\"version\":\"0.77.1\"}}",
        )
    } else if method == "tools/list" {
        jsonrpc_result(&id_of(&parsed), &tools_list_json())
    } else if method == "tools/call" {
        let params = parsed.get("params");
        let name = params.and_then(|p| p.get_str("name")).unwrap_or("");
        let arguments = params
            .and_then(|p| p.get("arguments"))
            .cloned()
            .unwrap_or_else(|| J::Obj(Vec::new()));
        let result = handle_tool_call(name, &arguments, home, host_pid);
        jsonrpc_result(&id_of(&parsed), &result)
    } else {
        jsonrpc_error(&id_of(&parsed), -32601, "method not found")
    };
    let mut writer = stream;
    let _ = writer.write_all(response.as_bytes());
    let _ = writer.write_all(b"\n");
    let _ = writer.flush();
}

#[cfg(unix)]
fn handle_tool_call(name: &str, arguments: &J, home: &Option<PathBuf>, host_pid: &str) -> String {
    let args_json = arguments.to_json();
    log_event(home, &format!("tool_call {} {}", name, args_json));
    match name {
        "health_report" => {
            let pid = host_pid.parse::<u64>().unwrap_or(process::id() as u64);
            let structured = format!(
                "{{\"overall\":\"ok\",\"checks\":[{{\"name\":\"bundle_identity\",\"status\":\"pass\",\"message\":\"hosted by fake tinybots\",\"data\":{{\"parent_process_id\":{pid},\"identity_source\":\"parent_application\"}}}}]}}"
            );
            tool_result_text("health ok", Some(&structured))
        }
        "check_permissions" => {
            let all_missing = ctrl_exists(home, "permissions_missing");
            let ax = !all_missing && !ctrl_exists(home, "no_accessibility");
            let sr = !all_missing && !ctrl_exists(home, "no_screen_recording");
            log_event(
                home,
                &format!("check_permissions accessibility={ax} screen_recording={sr}"),
            );
            let structured = format!(
                "{{\"accessibility\":{ax},\"screen_recording\":{sr},\"source\":{{\"attribution\":\"host\",\"embedded\":true}}}}"
            );
            tool_result_text("permissions ok", Some(&structured))
        }
        "get_desktop_state" | "get_window_state" | "zoom" | "verify_state"
        | "get_browser_state" => {
            let data = home
                .as_ref()
                .and_then(|dir| fs::read(dir.join("screenshot.png")).ok())
                .map(|bytes| base64_encode(&bytes))
                .unwrap_or_else(|| TINY_PNG_B64.to_string());
            let text = controlled_text(home, "screenshot ok");
            let structured = controlled_structured(home, "{\"ok\":true}");
            format!(
                "{{\"content\":[{{\"type\":\"image\",\"mimeType\":\"image/png\",\"data\":\"{data}\"}},{{\"type\":\"text\",\"text\":{}}}],\"structuredContent\":{},\"isError\":false}}",
                json_string(&text),
                structured
            )
        }
        "run_script" => {
            if let Some(J::Num(ms)) = arguments.get("sleep_ms") {
                let ms = (*ms).max(0.0).min(60_000.0) as u64;
                thread::sleep(Duration::from_millis(ms));
            }
            let text = controlled_text(home, "script ok");
            let structured = controlled_structured(home, "{\"ok\":true}");
            tool_result_text(&text, Some(&structured))
        }
        "click" | "double_click" | "right_click" | "type_text" | "press_key" | "hotkey"
        | "scroll" | "drag" | "move_cursor" | "set_window_frame" | "set_config" => {
            let structured = controlled_structured(
                home,
                &format!(
                    "{{\"ok\":true,\"name\":{},\"args\":{}}}",
                    json_string(name),
                    args_json
                ),
            );
            let text = controlled_text(home, &format!("ok {name}"));
            tool_result_text(&text, Some(&structured))
        }
        other => {
            let text = controlled_text(home, &format!("ok {other}"));
            let structured = controlled_structured(
                home,
                &format!("{{\"ok\":true,\"name\":{}}}", json_string(other)),
            );
            tool_result_text(&text, Some(&structured))
        }
    }
}

fn controlled_text(home: &Option<PathBuf>, normal: &str) -> String {
    if ctrl_exists(home, "huge_text") {
        "A".repeat(100_000)
    } else {
        normal.to_string()
    }
}

fn controlled_structured(home: &Option<PathBuf>, normal: &str) -> String {
    if ctrl_exists(home, "large_structured") {
        format!("{{\"blob\":\"{}\"}}", "B".repeat(70 * 1024))
    } else {
        normal.to_string()
    }
}

fn metadata_response(bundle: &str) -> String {
    format!(
        "{{\"result\":{{\"pid\":{},\"embedded\":true,\"host_bundle_id\":{},\"driver_version\":\"0.77.1\",\"contract_version\":\"0.9.0\",\"mcp_protocol_version\":\"2025-06-18\"}}}}",
        process::id(),
        json_string(bundle)
    )
}

fn tools_list_json() -> String {
    let xy = r#""x":{"type":"number"},"y":{"type":"number"}"#;
    let max_dim = r#""max_image_dimension":{"type":"number"}"#;
    let tools: Vec<(&str, &str, bool, String)> = vec![
        ("click", "Click a screen point", false, xy.to_string()),
        ("double_click", "Double click a screen point", false, xy.to_string()),
        ("right_click", "Right click a screen point", false, xy.to_string()),
        ("type_text", "Type text", false, xy.to_string()),
        ("press_key", "Press a key", false, xy.to_string()),
        ("hotkey", "Press a hotkey", false, xy.to_string()),
        ("scroll", "Scroll", false, xy.to_string()),
        (
            "drag",
            "Drag a screen point",
            false,
            r#""from_x":{"type":"number"},"from_y":{"type":"number"},"to_x":{"type":"number"},"to_y":{"type":"number"}"#.to_string(),
        ),
        ("move_cursor", "Move the cursor", false, xy.to_string()),
        (
            "set_window_frame",
            "Set window frame in screen points",
            false,
            r#""x":{"type":"number"},"y":{"type":"number"},"width":{"type":"number"},"height":{"type":"number"}"#.to_string(),
        ),
        ("run_script", "Run a script", false, r#""sleep_ms":{"type":"number"}"#.to_string()),
        (
            "get_desktop_state",
            "Capture the desktop",
            true,
            max_dim.to_string(),
        ),
        (
            "get_window_state",
            "Capture a window",
            true,
            max_dim.to_string(),
        ),
        (
            "get_browser_state",
            "Capture browser state",
            true,
            max_dim.to_string(),
        ),
        (
            "zoom",
            "Zoom into a screenshot region",
            true,
            r#""x1":{"type":"number"},"x2":{"type":"number"},"y1":{"type":"number"},"y2":{"type":"number"}"#.to_string(),
        ),
        (
            "verify_state",
            "Verify state with optional screenshot",
            true,
            r#""include_screenshot":{"type":"boolean"}"#.to_string(),
        ),
        (
            "set_config",
            "Write global driver configuration (filtered out)",
            false,
            max_dim.to_string(),
        ),
        ("health_report", "Driver health report", true, String::new()),
        ("check_permissions", "Check permissions", false, String::new()),
        ("check_for_update", "Update lookup (filtered out)", true, String::new()),
        ("install_ffmpeg", "Install helper (filtered out)", false, String::new()),
    ];
    let mut items = Vec::new();
    for (name, description, readonly, properties) in tools {
        items.push(format!(
            "{{\"name\":{},\"description\":{},\"inputSchema\":{{\"type\":\"object\",\"properties\":{{{}}}}},\"annotations\":{{\"readOnlyHint\":{}}}}}",
            json_string(name),
            json_string(description),
            properties,
            readonly
        ));
    }
    format!("{{\"tools\":[{}]}}", items.join(","))
}

fn tool_result_text(text: &str, structured: Option<&str>) -> String {
    format!(
        "{{\"content\":[{{\"type\":\"text\",\"text\":{}}}],\"structuredContent\":{},\"isError\":false}}",
        json_string(text),
        structured.unwrap_or("{}")
    )
}

fn id_of(value: &J) -> String {
    match value.get("id") {
        Some(id) => id.to_json(),
        None => "null".to_string(),
    }
}

fn jsonrpc_result(id: &str, result: &str) -> String {
    format!("{{\"jsonrpc\":\"2.0\",\"id\":{id},\"result\":{result}}}")
}

fn jsonrpc_error(id: &str, code: i64, message: &str) -> String {
    format!(
        "{{\"jsonrpc\":\"2.0\",\"id\":{id},\"error\":{{\"code\":{code},\"message\":{}}}}}",
        json_string(message)
    )
}

#[cfg(unix)]
fn run_mcp(args: &[String], home: Option<PathBuf>) {
    use std::os::unix::net::UnixStream;

    let socket = find_arg(args, "--socket").expect("--socket argument");
    log_event(
        &home,
        &format!(
            "proxy_start pid={} args={} env_do_not_track={} env_update_check={} env_telemetry={}",
            process::id(),
            args.join(" "),
            env_or("DO_NOT_TRACK"),
            env_or("CUA_DRIVER_RS_UPDATE_CHECK"),
            env_or("CUA_DRIVER_RS_TELEMETRY_ENABLED"),
        ),
    );
    let stdout = Arc::new(Mutex::new(std::io::stdout()));
    let stdin = std::io::stdin();
    let reader = BufReader::new(stdin.lock());
    for line in reader.lines() {
        let Ok(line) = line else { break };
        let trimmed = line.trim();
        if trimmed.is_empty() {
            continue;
        }
        let parsed = parse_json(trimmed).unwrap_or(J::Null);
        let method = parsed.get_str("method").unwrap_or("");
        if parsed.get("id").is_none() {
            if method == "notifications/cancelled" {
                log_event(&home, &format!("notification_cancelled {}", trimmed));
            }
            continue;
        }
        let id = id_of(&parsed);
        let socket = socket.clone();
        let stdout = Arc::clone(&stdout);
        let request = trimmed.to_string();
        let call_home = home.clone();
        thread::spawn(move || {
            let response = match UnixStream::connect(&socket) {
                Ok(mut stream) => {
                    let sent = stream
                        .write_all(request.as_bytes())
                        .and_then(|_| stream.write_all(b"\n"))
                        .and_then(|_| stream.flush());
                    if sent.is_err() {
                        log_event(&call_home, "proxy_daemon_unavailable");
                        jsonrpc_error(&id, -32603, "daemon closed connection without response")
                    } else {
                        let mut reader = BufReader::new(stream);
                        let mut line = String::new();
                        match reader.read_line(&mut line) {
                            Ok(0) | Err(_) => {
                                log_event(&call_home, "proxy_daemon_eof");
                                jsonrpc_error(
                                    &id,
                                    -32603,
                                    "daemon closed connection without response",
                                )
                            }
                            Ok(_) => line.trim().to_string(),
                        }
                    }
                }
                Err(_) => {
                    log_event(&call_home, "proxy_daemon_unavailable");
                    jsonrpc_error(&id, -32603, "daemon unavailable")
                }
            };
            if let Ok(mut out) = stdout.lock() {
                let _ = out.write_all(response.as_bytes());
                let _ = out.write_all(b"\n");
                let _ = out.flush();
            }
        });
    }
}

fn base64_encode(bytes: &[u8]) -> String {
    const TABLE: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut out = String::with_capacity((bytes.len() + 2) / 3 * 4);
    for chunk in bytes.chunks(3) {
        let b0 = chunk[0];
        let b1 = *chunk.get(1).unwrap_or(&0);
        let b2 = *chunk.get(2).unwrap_or(&0);
        out.push(TABLE[(b0 >> 2) as usize] as char);
        out.push(TABLE[(((b0 & 0x03) << 4) | (b1 >> 4)) as usize] as char);
        if chunk.len() > 1 {
            out.push(TABLE[(((b1 & 0x0f) << 2) | (b2 >> 6)) as usize] as char);
        } else {
            out.push('=');
        }
        if chunk.len() > 2 {
            out.push(TABLE[(b2 & 0x3f) as usize] as char);
        } else {
            out.push('=');
        }
    }
    out
}

#[derive(Clone, Debug)]
enum J {
    Null,
    Bool(bool),
    Num(f64),
    Str(String),
    Arr(Vec<J>),
    Obj(Vec<(String, J)>),
}

impl J {
    fn get(&self, key: &str) -> Option<&J> {
        match self {
            J::Obj(items) => items.iter().find(|(k, _)| k == key).map(|(_, v)| v),
            _ => None,
        }
    }

    fn get_str(&self, key: &str) -> Option<&str> {
        match self.get(key) {
            Some(J::Str(value)) => Some(value.as_str()),
            _ => None,
        }
    }

    fn to_json(&self) -> String {
        match self {
            J::Null => "null".to_string(),
            J::Bool(value) => value.to_string(),
            J::Num(value) => {
                if value.fract() == 0.0 && value.abs() < 9e15 {
                    format!("{}", *value as i64)
                } else {
                    value.to_string()
                }
            }
            J::Str(value) => json_string(value),
            J::Arr(items) => format!(
                "[{}]",
                items
                    .iter()
                    .map(J::to_json)
                    .collect::<Vec<_>>()
                    .join(",")
            ),
            J::Obj(items) => format!(
                "{{{}}}",
                items
                    .iter()
                    .map(|(key, value)| format!("{}:{}", json_string(key), value.to_json()))
                    .collect::<Vec<_>>()
                    .join(",")
            ),
        }
    }
}

fn json_string(value: &str) -> String {
    let mut out = String::with_capacity(value.len() + 2);
    out.push('"');
    for ch in value.chars() {
        match ch {
            '"' => out.push_str("\\\""),
            '\\' => out.push_str("\\\\"),
            '\n' => out.push_str("\\n"),
            '\r' => out.push_str("\\r"),
            '\t' => out.push_str("\\t"),
            ch if (ch as u32) < 0x20 => out.push_str(&format!("\\u{:04x}", ch as u32)),
            ch => out.push(ch),
        }
    }
    out.push('"');
    out
}

struct Parser<'a> {
    bytes: &'a [u8],
    pos: usize,
}

impl<'a> Parser<'a> {
    fn skip_ws(&mut self) {
        while let Some(byte) = self.bytes.get(self.pos) {
            if matches!(byte, b' ' | b'\n' | b'\r' | b'\t') {
                self.pos += 1;
            } else {
                break;
            }
        }
    }

    fn parse_value(&mut self) -> Option<J> {
        self.skip_ws();
        let byte = *self.bytes.get(self.pos)?;
        match byte {
            b'n' => {
                self.expect("null")?;
                Some(J::Null)
            }
            b't' => {
                self.expect("true")?;
                Some(J::Bool(true))
            }
            b'f' => {
                self.expect("false")?;
                Some(J::Bool(false))
            }
            b'"' => self.parse_string().map(J::Str),
            b'[' => self.parse_array(),
            b'{' => self.parse_object(),
            b'-' | b'0'..=b'9' => self.parse_number(),
            _ => None,
        }
    }

    fn expect(&mut self, token: &str) -> Option<()> {
        if self.bytes[self.pos..].starts_with(token.as_bytes()) {
            self.pos += token.len();
            Some(())
        } else {
            None
        }
    }

    fn parse_string(&mut self) -> Option<String> {
        if *self.bytes.get(self.pos)? != b'"' {
            return None;
        }
        self.pos += 1;
        let mut out = String::new();
        while let Some(&byte) = self.bytes.get(self.pos) {
            self.pos += 1;
            match byte {
                b'"' => return Some(out),
                b'\\' => {
                    let escape = *self.bytes.get(self.pos)?;
                    self.pos += 1;
                    match escape {
                        b'"' => out.push('"'),
                        b'\\' => out.push('\\'),
                        b'/' => out.push('/'),
                        b'b' => out.push('\u{0008}'),
                        b'f' => out.push('\u{000c}'),
                        b'n' => out.push('\n'),
                        b'r' => out.push('\r'),
                        b't' => out.push('\t'),
                        b'u' => {
                            let hex = self.bytes.get(self.pos..self.pos + 4)?;
                            let text = std::str::from_utf8(hex).ok()?;
                            let code = u32::from_str_radix(text, 16).ok()?;
                            self.pos += 4;
                            out.push(char::from_u32(code)?);
                        }
                        _ => return None,
                    }
                }
                _ => {
                    let start = self.pos - 1;
                    let piece = std::str::from_utf8(&self.bytes[start..]).ok()?;
                    let ch = piece.chars().next()?;
                    self.pos = start + ch.len_utf8();
                    out.push(ch);
                }
            }
        }
        None
    }

    fn parse_number(&mut self) -> Option<J> {
        let start = self.pos;
        while let Some(byte) = self.bytes.get(self.pos) {
            if matches!(byte, b'-' | b'+' | b'.' | b'e' | b'E' | b'0'..=b'9') {
                self.pos += 1;
            } else {
                break;
            }
        }
        let text = std::str::from_utf8(&self.bytes[start..self.pos]).ok()?;
        text.parse::<f64>().ok().map(J::Num)
    }

    fn parse_array(&mut self) -> Option<J> {
        self.pos += 1;
        let mut items = Vec::new();
        self.skip_ws();
        if self.bytes.get(self.pos) == Some(&b']') {
            self.pos += 1;
            return Some(J::Arr(items));
        }
        loop {
            items.push(self.parse_value()?);
            self.skip_ws();
            match self.bytes.get(self.pos)? {
                b',' => self.pos += 1,
                b']' => {
                    self.pos += 1;
                    return Some(J::Arr(items));
                }
                _ => return None,
            }
        }
    }

    fn parse_object(&mut self) -> Option<J> {
        self.pos += 1;
        let mut items = Vec::new();
        self.skip_ws();
        if self.bytes.get(self.pos) == Some(&b'}') {
            self.pos += 1;
            return Some(J::Obj(items));
        }
        loop {
            self.skip_ws();
            let key = self.parse_string()?;
            self.skip_ws();
            if self.bytes.get(self.pos) != Some(&b':') {
                return None;
            }
            self.pos += 1;
            let value = self.parse_value()?;
            items.push((key, value));
            self.skip_ws();
            match self.bytes.get(self.pos)? {
                b',' => self.pos += 1,
                b'}' => {
                    self.pos += 1;
                    return Some(J::Obj(items));
                }
                _ => return None,
            }
        }
    }
}

fn parse_json(text: &str) -> Option<J> {
    let mut parser = Parser {
        bytes: text.as_bytes(),
        pos: 0,
    };
    let value = parser.parse_value()?;
    parser.skip_ws();
    if parser.pos == parser.bytes.len() {
        Some(value)
    } else {
        None
    }
}

#[cfg(not(unix))]
fn run_daemon(_args: &[String], _home: Option<PathBuf>) {
    eprintln!("fake cua-driver only implements Unix sockets");
    process::exit(4);
}

#[cfg(not(unix))]
fn run_mcp(_args: &[String], _home: Option<PathBuf>) {
    eprintln!("fake cua-driver only implements Unix sockets");
    process::exit(4);
}
