#![cfg(unix)]

use std::collections::BTreeMap;
use std::fs;
use std::io::Cursor;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex as StdMutex, OnceLock};
use std::time::{Duration, Instant};

use base64::Engine as _;
use base64::engine::general_purpose::STANDARD;
use image::{ImageBuffer, ImageFormat, Rgb};
use serde_json::{Value, json};
use tempfile::TempDir;
use tinybot_node::executor::{
    CancelToken, ExecutionOutcome, ExecutionRequest, NoToolsExecutor, ToolExecutor,
};
use tinybot_node::executors::AppExecutor;
use tinybot_node::permissions::engine::{EngineOptions, PermissionEngine};
use tinybot_node::permissions::settings::{ScreenSettings, Settings, write_settings_atomic};
use tinybot_node::permissions::watcher::WatcherOptions;
use tinybot_node::policy::LocalPolicy;
use tinybot_node::screen::{
    MAX_FRAME_BYTES, MAX_LONG_EDGE_PX, PermissionRequester, PermissionsSnapshot, ScreenExecutor,
    ScreenHost, ScreenHostConfig, ScreenState, ScreenStatus,
};
use tinybot_protocol::{
    JsonRpcId, McpToolsCallParams, McpToolsCallRequest, Origin, ResultStatus, ToolKind,
};

fn fake_driver() -> &'static PathBuf {
    static PATH: OnceLock<PathBuf> = OnceLock::new();
    PATH.get_or_init(|| {
        let source = Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("tests")
            .join("support")
            .join("fake_cua_driver.rs");
        let output =
            std::env::temp_dir().join(format!("tinybot-fake-cua-driver-{}", std::process::id()));
        let status = Command::new("rustc")
            .arg("--edition")
            .arg("2021")
            .arg(&source)
            .arg("-o")
            .arg(&output)
            .status()
            .expect("run rustc for fake cua-driver");
        assert!(status.success(), "fake cua-driver failed to compile");
        output
    })
}

struct FakeRequester {
    state: StdMutex<PermissionsSnapshot>,
    grant_on_request: AtomicBool,
    accessibility_requests: AtomicUsize,
    screen_recording_requests: AtomicUsize,
}

impl FakeRequester {
    fn granted() -> Arc<Self> {
        Self::new(PermissionsSnapshot::granted())
    }

    fn missing() -> Arc<Self> {
        Self::new(PermissionsSnapshot::default())
    }

    fn new(state: PermissionsSnapshot) -> Arc<Self> {
        Arc::new(Self {
            state: StdMutex::new(state),
            grant_on_request: AtomicBool::new(false),
            accessibility_requests: AtomicUsize::new(0),
            screen_recording_requests: AtomicUsize::new(0),
        })
    }

    fn set(&self, state: PermissionsSnapshot) {
        *self.state.lock().expect("requester state") = state;
    }

    fn request_counts(&self) -> (usize, usize) {
        (
            self.accessibility_requests.load(Ordering::SeqCst),
            self.screen_recording_requests.load(Ordering::SeqCst),
        )
    }
}

impl PermissionRequester for FakeRequester {
    fn snapshot(&self) -> PermissionsSnapshot {
        *self.state.lock().expect("requester state")
    }

    fn request_accessibility(&self) -> PermissionsSnapshot {
        self.accessibility_requests.fetch_add(1, Ordering::SeqCst);
        if self.grant_on_request.load(Ordering::SeqCst) {
            self.state.lock().expect("requester state").accessibility = true;
        }
        self.snapshot()
    }

    fn request_screen_recording(&self) -> PermissionsSnapshot {
        self.screen_recording_requests
            .fetch_add(1, Ordering::SeqCst);
        if self.grant_on_request.load(Ordering::SeqCst) {
            self.state.lock().expect("requester state").screen_recording = true;
        }
        self.snapshot()
    }
}

fn screen_settings(enabled: bool) -> Settings {
    Settings {
        screen: ScreenSettings { enabled },
        ..Default::default()
    }
}

struct TestEnv {
    _temp: TempDir,
    control_dir: PathBuf,
    settings_path: PathBuf,
    engine: Arc<PermissionEngine>,
    host: Arc<ScreenHost>,
    executor: Arc<ScreenExecutor>,
}

impl TestEnv {
    fn new(
        binary: PathBuf,
        screen_enabled: bool,
        requester: Arc<FakeRequester>,
        tune: impl FnOnce(&mut ScreenHostConfig),
    ) -> Self {
        let temp = tempfile::tempdir().expect("tempdir");
        let home = temp.path().join("home");
        let control_dir = temp.path().join("control");
        fs::create_dir_all(&home).expect("create home");
        fs::create_dir_all(&control_dir).expect("create control dir");
        let settings_path = temp.path().join("settings.toml");
        write_settings_atomic(&settings_path, &screen_settings(screen_enabled))
            .expect("write settings");
        let engine = Arc::new(PermissionEngine::with_options(
            EngineOptions::new(&settings_path)
                .with_home_dir(Some(home))
                .with_watcher(WatcherOptions {
                    poll_interval: Duration::from_millis(20),
                    debounce: Duration::from_millis(10),
                }),
        ));
        let mut config = ScreenHostConfig::new(Some(binary), "ai.letsopen.tinybot.test");
        config.isolated_home_dir = Some(control_dir.clone());
        config.startup_timeout = Duration::from_secs(3);
        config.shutdown_timeout = Duration::from_millis(500);
        config.restart_delay = Duration::from_millis(80);
        config.crash_window = Duration::from_secs(10 * 60);
        config.max_crashes = 3;
        tune(&mut config);
        let host = ScreenHost::with_permission_requester(
            Arc::clone(&engine),
            config,
            Arc::clone(&requester) as Arc<dyn PermissionRequester>,
        );
        host.start();
        let executor = ScreenExecutor::new(Arc::clone(&host));
        Self {
            _temp: temp,
            control_dir,
            settings_path,
            engine,
            host,
            executor,
        }
    }

    fn set_screen(&self, enabled: bool) {
        write_settings_atomic(&self.settings_path, &screen_settings(enabled))
            .expect("write screen setting");
    }

    fn events(&self) -> Vec<String> {
        fs::read_to_string(self.control_dir.join("events.log"))
            .unwrap_or_default()
            .lines()
            .map(str::to_string)
            .collect()
    }

    fn daemon_starts(&self) -> Vec<String> {
        self.events()
            .into_iter()
            .filter(|line| line.starts_with("daemon_start "))
            .collect()
    }

    fn last_daemon_pid(&self) -> Option<u32> {
        let line = self.daemon_starts().pop()?;
        line.split_whitespace()
            .find_map(|part| part.strip_prefix("pid=")?.parse::<u32>().ok())
    }

    fn tool_calls(&self, name: &str) -> Vec<Value> {
        let prefix = format!("tool_call {name} ");
        self.events()
            .into_iter()
            .filter_map(|line| line.strip_prefix(&prefix).map(str::to_string))
            .filter_map(|args| serde_json::from_str::<Value>(&args).ok())
            .collect()
    }

    fn has_screen_tool(&self, name: &str) -> bool {
        self.engine
            .snapshot()
            .tools
            .iter()
            .any(|tool| tool.def.name == name && tool.kind == ToolKind::Screen)
    }
}

fn request(tool: &str, arguments: Value, cancel: CancelToken) -> ExecutionRequest {
    let arguments = match arguments {
        Value::Object(map) => Some(map),
        _ => None,
    };
    ExecutionRequest {
        call_id: "call-1".to_string(),
        bot: "bot-1".to_string(),
        origin: Origin::Chat,
        tool_name: tool.to_string(),
        arguments: arguments.clone(),
        mcp: McpToolsCallRequest {
            jsonrpc: "2.0".to_string(),
            id: JsonRpcId::String("call-1".to_string()),
            method: "tools/call".to_string(),
            params: McpToolsCallParams {
                name: tool.to_string(),
                arguments,
                extra: BTreeMap::new(),
            },
            extra: BTreeMap::new(),
        },
        cancel,
    }
}

async fn wait_for_state(
    host: &ScreenHost,
    timeout: Duration,
    predicate: impl Fn(&ScreenStatus) -> bool,
) -> ScreenStatus {
    let mut rx = host.watch();
    let deadline = Instant::now() + timeout;
    loop {
        let status = rx.borrow_and_update().clone();
        if predicate(&status) {
            return status;
        }
        let remaining = deadline.saturating_duration_since(Instant::now());
        assert!(
            !remaining.is_zero(),
            "timed out waiting for screen status; last={status:?}"
        );
        match tokio::time::timeout(remaining.min(Duration::from_millis(100)), rx.changed()).await {
            Ok(Ok(())) => {}
            Ok(Err(_)) => panic!("screen status watch closed"),
            Err(_) => {}
        }
    }
}

async fn wait_ready(host: &ScreenHost) -> ScreenStatus {
    wait_for_state(host, Duration::from_secs(5), |status| {
        status.state == ScreenState::Ready
    })
    .await
}

async fn wait_for_event(env: &TestEnv, needle: &str) -> String {
    let deadline = Instant::now() + Duration::from_secs(3);
    loop {
        if let Some(line) = env.events().into_iter().find(|line| line.contains(needle)) {
            return line;
        }
        assert!(
            Instant::now() < deadline,
            "timed out waiting for event containing {needle:?}; events={:?}",
            env.events()
        );
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
}

fn outcome_error_text(outcome: &ExecutionOutcome) -> String {
    if let Some(error) = &outcome.error {
        return error.clone();
    }
    if let Some(response) = &outcome.mcp
        && let Some(error) = &response.error
    {
        return error.message.clone();
    }
    String::new()
}

fn pid_alive(pid: u32) -> bool {
    Command::new("kill")
        .arg("-0")
        .arg(pid.to_string())
        .stderr(std::process::Stdio::null())
        .status()
        .map(|status| status.success())
        .unwrap_or(false)
}

#[tokio::test]
async fn starts_only_when_screen_on_normal_call_and_filters_tools() {
    let env = TestEnv::new(
        fake_driver().clone(),
        false,
        FakeRequester::granted(),
        |_| {},
    );
    tokio::time::sleep(Duration::from_millis(250)).await;
    assert_eq!(env.host.status().state, ScreenState::Off);
    assert!(env.daemon_starts().is_empty());

    env.set_screen(true);
    let status = wait_ready(&env.host).await;
    assert!(status.permissions.all_granted());
    assert!(env.has_screen_tool("click"));
    assert!(!env.has_screen_tool("check_for_update"));
    assert!(!env.has_screen_tool("install_ffmpeg"));

    let daemon = env.daemon_starts().remove(0);
    assert!(daemon.contains("--embedded"));
    assert!(daemon.contains("--parent-liveness-stdio"));
    assert!(daemon.contains("--no-automation-prompts"));
    assert!(daemon.contains("--permission-mode standard"));
    assert!(daemon.contains("env_do_not_track=1"));
    assert!(daemon.contains("env_update_check=0"));
    assert!(daemon.contains("env_telemetry=0"));
    assert!(daemon.contains("env_screencapture=1"));
    assert!(daemon.contains("env_embedded=1"));
    assert!(
        env.events()
            .iter()
            .any(|line| line.starts_with("proxy_start ") && line.contains("env_update_check=0"))
    );

    let outcome = env
        .executor
        .execute(request(
            "click",
            json!({"x": 10, "y": 20}),
            CancelToken::new(),
        ))
        .await;
    assert_eq!(outcome.status, ResultStatus::Ok);
    let response = outcome.mcp.expect("mcp response");
    assert!(response.error.is_none());
    let result = response.result.expect("result");
    assert_eq!(result.pointer("/structuredContent/ok"), Some(&json!(true)));
    assert_eq!(
        result.pointer("/structuredContent/name"),
        Some(&json!("click"))
    );

    fs::write(env.control_dir.join("huge_text"), "1").expect("write huge trigger");
    let outcome = env
        .executor
        .execute(request("run_script", json!({}), CancelToken::new()))
        .await;
    assert_eq!(outcome.status, ResultStatus::Ok);
    let result = outcome.mcp.expect("mcp response").result.expect("result");
    let text = result
        .pointer("/content/0/text")
        .and_then(Value::as_str)
        .expect("text content");
    assert!(text.len() <= 64 * 1024);
    assert!(text.len() > 60 * 1024);
    fs::remove_file(env.control_dir.join("huge_text")).expect("remove huge trigger");

    env.host.shutdown().await;
}

#[tokio::test]
async fn large_screenshot_is_downsampled_and_resized_coordinates_map_back() {
    let env = TestEnv::new(
        fake_driver().clone(),
        true,
        FakeRequester::granted(),
        |_| {},
    );
    wait_ready(&env.host).await;

    let mut image = ImageBuffer::<Rgb<u8>, Vec<u8>>::new(3200, 1800);
    let mut state: u32 = 0x1234_5678;
    for (x, y, pixel) in image.enumerate_pixels_mut() {
        state = state.wrapping_mul(1664525).wrapping_add(1013904223);
        let r = ((state >> 24) as u8).wrapping_add((x & 0xff) as u8);
        let g = ((state >> 16) as u8).wrapping_add((y & 0xff) as u8);
        let b = (state >> 8) as u8;
        *pixel = Rgb([r, g, b]);
    }
    let mut png = Cursor::new(Vec::new());
    image
        .write_to(&mut png, ImageFormat::Png)
        .expect("encode PNG");
    fs::write(env.control_dir.join("screenshot.png"), png.into_inner())
        .expect("write screenshot fixture");

    let outcome = env
        .executor
        .execute(request("get_desktop_state", json!({}), CancelToken::new()))
        .await;
    assert_eq!(outcome.status, ResultStatus::Ok);
    let result = outcome.mcp.expect("mcp response").result.expect("result");
    let data = result
        .pointer("/content/0/data")
        .and_then(Value::as_str)
        .expect("screenshot data");
    let decoded = STANDARD.decode(data).expect("decode screenshot");
    assert!(decoded.len() <= MAX_FRAME_BYTES);
    let loaded = image::load_from_memory(&decoded).expect("decode returned image");
    assert!(loaded.width().max(loaded.height()) <= MAX_LONG_EDGE_PX);
    assert_eq!((loaded.width(), loaded.height()), (1600, 900));

    let screenshot_calls = env.tool_calls("get_desktop_state");
    let args = screenshot_calls.last().expect("screenshot event");
    assert_eq!(args.get("max_image_dimension"), Some(&json!(1600)));

    let outcome = env
        .executor
        .execute(request(
            "click",
            json!({"x": 800, "y": 450}),
            CancelToken::new(),
        ))
        .await;
    assert_eq!(outcome.status, ResultStatus::Ok);
    let click_calls = env.tool_calls("click");
    let args = click_calls.last().expect("click event");
    assert_eq!(args.get("x").and_then(Value::as_f64), Some(1600.0));
    assert_eq!(args.get("y").and_then(Value::as_f64), Some(900.0));

    env.host.shutdown().await;
}

#[tokio::test]
async fn crash_restarts_with_a_new_generation() {
    let env = TestEnv::new(
        fake_driver().clone(),
        true,
        FakeRequester::granted(),
        |_| {},
    );
    let first = wait_ready(&env.host).await;
    let gen1 = first.generation.expect("generation 1");
    let pid1 = env.last_daemon_pid().expect("daemon pid 1");

    fs::write(env.control_dir.join("crash_once"), "1").expect("write crash trigger");
    let second = wait_for_state(&env.host, Duration::from_secs(5), |status| {
        status.state == ScreenState::Ready
            && status.generation.is_some()
            && status.generation != Some(gen1)
    })
    .await;
    let gen2 = second.generation.expect("generation 2");
    assert!(gen2 > gen1);
    let pid2 = env.last_daemon_pid().expect("daemon pid 2");
    assert_ne!(pid1, pid2);
    assert!(env.daemon_starts().len() >= 2);
    assert!(env.has_screen_tool("click"));

    let outcome = env
        .executor
        .execute(request(
            "click",
            json!({"x": 5, "y": 6}),
            CancelToken::new(),
        ))
        .await;
    assert_eq!(outcome.status, ResultStatus::Ok);
    assert!(outcome.mcp.expect("response").error.is_none());

    env.host.shutdown().await;
}

#[tokio::test]
async fn three_crashes_in_ten_minutes_stop_retrying_and_report_failed() {
    let env = TestEnv::new(
        fake_driver().clone(),
        true,
        FakeRequester::granted(),
        |config| {
            config.restart_delay = Duration::from_millis(50);
        },
    );
    fs::write(env.control_dir.join("crash_always"), "1").expect("write crash loop trigger");

    let failed = wait_for_state(&env.host, Duration::from_secs(5), |status| {
        matches!(&status.state, ScreenState::Failed { reason } if reason.contains("3 times"))
    })
    .await;
    let ScreenState::Failed { reason } = &failed.state else {
        unreachable!()
    };
    assert!(reason.contains("3 times"), "reason was {reason}");
    assert!(reason.contains("10 minutes"), "reason was {reason}");
    assert_eq!(env.daemon_starts().len(), 3);
    assert!(!env.has_screen_tool("click"));

    tokio::time::sleep(Duration::from_millis(300)).await;
    assert_eq!(env.daemon_starts().len(), 3);
    assert!(matches!(
        env.host.status().state,
        ScreenState::Failed { .. }
    ));

    env.host.shutdown().await;
}

#[tokio::test]
async fn switching_screen_off_during_a_call_stops_driver_and_unblocks_call() {
    let env = TestEnv::new(
        fake_driver().clone(),
        true,
        FakeRequester::granted(),
        |_| {},
    );
    wait_ready(&env.host).await;

    let executor = Arc::clone(&env.executor);
    let call = tokio::spawn(async move {
        executor
            .execute(request(
                "run_script",
                json!({"sleep_ms": 4000}),
                CancelToken::new(),
            ))
            .await
    });
    tokio::time::sleep(Duration::from_millis(150)).await;
    env.set_screen(false);
    wait_for_state(&env.host, Duration::from_secs(3), |status| {
        status.state == ScreenState::Off
    })
    .await;

    let outcome = tokio::time::timeout(Duration::from_secs(2), call)
        .await
        .expect("call must not hang when screen turns off")
        .expect("call task");
    assert!(
        !outcome_error_text(&outcome).is_empty(),
        "expected clear error outcome, got {outcome:?}"
    );
    assert!(!env.has_screen_tool("click"));

    env.host.shutdown().await;
}

#[tokio::test]
async fn stop_now_kills_current_generation_and_resume_starts_a_new_one() {
    let env = TestEnv::new(
        fake_driver().clone(),
        true,
        FakeRequester::granted(),
        |_| {},
    );
    let first = wait_ready(&env.host).await;
    let gen1 = first.generation.expect("generation 1");
    let pid1 = env.last_daemon_pid().expect("daemon pid");

    let executor = Arc::clone(&env.executor);
    let call = tokio::spawn(async move {
        executor
            .execute(request(
                "run_script",
                json!({"sleep_ms": 4000}),
                CancelToken::new(),
            ))
            .await
    });
    tokio::time::sleep(Duration::from_millis(150)).await;
    env.host.stop_now();
    assert_eq!(env.host.status().state, ScreenState::Off);
    assert!(env.host.is_paused());
    assert!(!env.has_screen_tool("click"));

    let outcome = tokio::time::timeout(Duration::from_secs(2), call)
        .await
        .expect("call must return after stop_now")
        .expect("call task");
    assert!(!outcome_error_text(&outcome).is_empty());

    let deadline = Instant::now() + Duration::from_secs(2);
    while pid_alive(pid1) && Instant::now() < deadline {
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
    assert!(!pid_alive(pid1), "stop_now must kill the daemon process");

    env.host.set_paused(false);
    let resumed = wait_for_state(&env.host, Duration::from_secs(5), |status| {
        status.state == ScreenState::Ready
            && status.generation.is_some()
            && status.generation != Some(gen1)
    })
    .await;
    let gen2 = resumed.generation.expect("generation 2");
    assert!(gen2 > gen1);
    assert!(env.daemon_starts().len() >= 2);
    assert!(env.has_screen_tool("click"));

    env.host.shutdown().await;
}

#[tokio::test]
async fn cancel_sends_notifications_cancelled_and_returns_cancelled() {
    let env = TestEnv::new(
        fake_driver().clone(),
        true,
        FakeRequester::granted(),
        |_| {},
    );
    wait_ready(&env.host).await;

    let cancel = CancelToken::new();
    let executor = Arc::clone(&env.executor);
    let task_cancel = cancel.clone();
    let call = tokio::spawn(async move {
        executor
            .execute(request(
                "run_script",
                json!({"sleep_ms": 4000}),
                task_cancel,
            ))
            .await
    });
    tokio::time::sleep(Duration::from_millis(150)).await;
    cancel.cancel();
    let outcome = tokio::time::timeout(Duration::from_secs(2), call)
        .await
        .expect("cancel must not hang")
        .expect("call task");
    assert_eq!(outcome.status, ResultStatus::Cancelled);

    let line = wait_for_event(&env, "notification_cancelled").await;
    assert!(line.contains("notifications/cancelled"), "line was {line}");
    assert!(line.contains("requestId"), "line was {line}");

    let follow_up = env
        .executor
        .execute(request(
            "click",
            json!({"x": 1, "y": 2}),
            CancelToken::new(),
        ))
        .await;
    assert_eq!(follow_up.status, ResultStatus::Ok);
    assert!(follow_up.mcp.expect("response").error.is_none());

    env.host.shutdown().await;
}

#[tokio::test]
async fn missing_binary_reports_failed_and_keeps_host_alive() {
    let temp = tempfile::tempdir().expect("tempdir");
    let missing = temp.path().join("definitely-missing-cua-driver");
    let env = TestEnv::new(missing, true, FakeRequester::granted(), |_| {});
    let failed = wait_for_state(&env.host, Duration::from_secs(3), |status| {
        matches!(status.state, ScreenState::Failed { .. })
    })
    .await;
    let ScreenState::Failed { reason } = &failed.state else {
        unreachable!()
    };
    assert!(reason.contains("not found"), "reason was {reason}");
    assert!(!env.has_screen_tool("click"));
    tokio::time::sleep(Duration::from_millis(250)).await;
    assert!(matches!(
        env.host.status().state,
        ScreenState::Failed { .. }
    ));
    assert!(env.daemon_starts().is_empty());

    env.host.shutdown().await;
}

#[tokio::test]
async fn missing_permission_reports_needs_permission_and_restarts_after_grant() {
    let requester = FakeRequester::missing();
    let env = TestEnv::new(fake_driver().clone(), true, Arc::clone(&requester), |_| {});
    fs::write(env.control_dir.join("permissions_missing"), "1").expect("write permission trigger");

    let needs = wait_for_state(&env.host, Duration::from_secs(4), |status| {
        status.state == ScreenState::NeedsPermission
    })
    .await;
    let gen1 = needs.generation.expect("generation 1");
    assert!(!needs.permissions.accessibility);
    assert!(!needs.permissions.screen_recording);
    assert_eq!(requester.request_counts(), (0, 0));
    assert!(!env.has_screen_tool("click"));
    assert!(env.events().iter().any(|line| {
        line.starts_with("check_permissions accessibility=false screen_recording=false")
    }));

    let after_request = env.host.request_permissions();
    assert!(!after_request.all_granted());
    assert_eq!(requester.request_counts(), (1, 1));
    assert_eq!(env.host.status().state, ScreenState::NeedsPermission);

    fs::remove_file(env.control_dir.join("permissions_missing"))
        .expect("remove permission trigger");
    requester.set(PermissionsSnapshot::granted());
    let refreshed = env.host.refresh_permissions();
    assert!(refreshed.all_granted());

    let ready = wait_for_state(&env.host, Duration::from_secs(5), |status| {
        status.state == ScreenState::Ready
            && status.generation.is_some()
            && status.generation != Some(gen1)
    })
    .await;
    assert!(ready.permissions.all_granted());
    assert!(env.has_screen_tool("click"));
    assert!(env.daemon_starts().len() >= 2);

    env.host.shutdown().await;
}

#[tokio::test]
async fn request_permissions_restarts_generation_when_explicit_prompt_grants() {
    let requester = FakeRequester::missing();
    let env = TestEnv::new(fake_driver().clone(), true, Arc::clone(&requester), |_| {});
    fs::write(env.control_dir.join("permissions_missing"), "1").expect("write permission trigger");
    let needs = wait_for_state(&env.host, Duration::from_secs(4), |status| {
        status.state == ScreenState::NeedsPermission
    })
    .await;
    let gen1 = needs.generation.expect("generation 1");
    assert_eq!(requester.request_counts(), (0, 0));

    fs::remove_file(env.control_dir.join("permissions_missing"))
        .expect("remove permission trigger");
    requester.grant_on_request.store(true, Ordering::SeqCst);
    let granted = env.host.request_permissions();
    assert!(granted.all_granted());
    assert_eq!(requester.request_counts(), (1, 1));

    let ready = wait_for_state(&env.host, Duration::from_secs(5), |status| {
        status.state == ScreenState::Ready
            && status.generation.is_some()
            && status.generation != Some(gen1)
    })
    .await;
    assert!(ready.permissions.all_granted());
    assert!(env.has_screen_tool("click"));
    env.host.shutdown().await;
}

#[tokio::test]
async fn screen_executor_routes_as_the_second_app_executor_argument() {
    let env = TestEnv::new(
        fake_driver().clone(),
        true,
        FakeRequester::granted(),
        |_| {},
    );
    wait_ready(&env.host).await;
    let native: Arc<dyn ToolExecutor> = Arc::new(NoToolsExecutor);
    let screen: Arc<dyn ToolExecutor> = env.executor.clone();
    let app = AppExecutor::new(native, screen);

    let outcome = app
        .execute(request(
            "click",
            json!({"x": 7, "y": 8}),
            CancelToken::new(),
        ))
        .await;
    assert_eq!(outcome.status, ResultStatus::Ok);
    assert!(outcome.mcp.expect("response").error.is_none());
    assert_eq!(env.tool_calls("click").len(), 1);

    let native_outcome = app
        .execute(request("fs_list", json!({}), CancelToken::new()))
        .await;
    let error = native_outcome
        .mcp
        .expect("native response")
        .error
        .expect("native NoToolsExecutor error");
    assert_eq!(error.code, -32601);
    assert_eq!(env.tool_calls("fs_list").len(), 0);

    env.host.shutdown().await;
}
