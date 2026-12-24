//! Local tool executors: files, deny-listed commands, local agent CLIs and
//! the routing executor that sends native tools to the file/command executors
//! and everything else to the screen executor (#16).
//!
//! `LocalExecutor` reads `settings.toml` on every call (via the same live
//! settings file as `PermissionEngine`) so edits apply to the next call.

mod agents;
mod commands;
mod folders;
#[cfg(target_os = "macos")]
mod macos_spawn;
mod path_env;
mod process;

#[cfg(all(test, target_os = "macos"))]
mod fork_probe;

use std::ffi::OsString;
use std::path::PathBuf;

#[cfg(test)]
use serde_json::Value;
use serde_json::json;
use tinybots_protocol::{JsonRpcId, McpJsonRpcResponse};

use crate::executor::{
    ExecutionOutcome, ExecutionRequest, ExecutorFuture, NoToolsExecutor, ToolExecutor,
};
use crate::permissions::engine::{PermissionEngine, default_home_dir};
use crate::permissions::settings::{Settings, load_settings};
use crate::permissions::tools::{
    AGENT_ANTIGRAVITY, AGENT_CLAUDE, AGENT_CODEX, AGENT_OPENCODE, AGENT_PI, FS_LIST, FS_READ,
    FS_WRITE, RUN_EXEC,
};

pub use path_env::ProgramResolver;

/// Tool names implemented by the native local executor (v7 §5.2).
pub const NATIVE_TOOL_NAMES: &[&str] = &[
    FS_LIST,
    FS_READ,
    FS_WRITE,
    RUN_EXEC,
    AGENT_CODEX,
    AGENT_CLAUDE,
    AGENT_ANTIGRAVITY,
    AGENT_OPENCODE,
    AGENT_PI,
];

/// Native executor for folders, commands and local agent CLIs.
///
/// Construct with `LocalExecutor::from_engine` to share the live
/// `PermissionEngine`'s settings path and home directory and warm the login
/// PATH in the background. Isolated callers and tests can use
/// `new_with_search_path` / `from_engine_with_search_path` for an explicit PATH.
pub struct LocalExecutor {
    settings_path: PathBuf,
    home_dir: Option<PathBuf>,
    resolver: ProgramResolver,
}

impl LocalExecutor {
    pub fn new(settings_path: impl Into<PathBuf>) -> Self {
        let resolver = ProgramResolver::login_default();
        resolver.start_warmup();
        Self {
            settings_path: settings_path.into(),
            home_dir: default_home_dir(),
            resolver,
        }
    }

    /// Explicit PATH variant of `new`, mainly for tests and isolated callers.
    pub fn new_with_search_path(
        settings_path: impl Into<PathBuf>,
        path: impl Into<OsString>,
    ) -> Self {
        Self {
            settings_path: settings_path.into(),
            home_dir: default_home_dir(),
            resolver: ProgramResolver::explicit(path.into()),
        }
    }

    /// Uses the same settings file and home directory as a live engine.
    pub fn from_engine(engine: &PermissionEngine) -> Self {
        let resolver = ProgramResolver::login_default();
        resolver.start_warmup();
        Self {
            settings_path: engine.settings_path().to_path_buf(),
            home_dir: engine.home_dir().map(PathBuf::from),
            resolver,
        }
    }

    /// Explicit PATH variant of `from_engine`, mainly for tests and isolated callers.
    pub fn from_engine_with_search_path(
        engine: &PermissionEngine,
        path: impl Into<OsString>,
    ) -> Self {
        Self {
            settings_path: engine.settings_path().to_path_buf(),
            home_dir: engine.home_dir().map(PathBuf::from),
            resolver: ProgramResolver::explicit(path.into()),
        }
    }

    pub fn with_home_dir(mut self, home_dir: Option<PathBuf>) -> Self {
        self.home_dir = home_dir;
        self
    }

    /// Overrides PATH lookup and the child `PATH` with an explicit PATH-style
    /// value (used for deterministic tests, bypassing the login shell).
    pub fn with_search_path(mut self, path: impl Into<OsString>) -> Self {
        self.resolver = ProgramResolver::explicit(path.into());
        self
    }

    pub fn settings_path(&self) -> &std::path::Path {
        &self.settings_path
    }

    /// Whether a plain program name is found on the resolved PATH.
    pub async fn program_found(&self, name: &str) -> bool {
        self.resolver.resolve_async(name).await.is_some()
    }
}

impl ToolExecutor for LocalExecutor {
    fn execute(&self, request: ExecutionRequest) -> ExecutorFuture {
        let settings_path = self.settings_path.clone();
        let home_dir = self.home_dir.clone();
        let resolver = self.resolver.clone();
        Box::pin(async move {
            let config_dir = settings_path
                .parent()
                .filter(|parent| !parent.as_os_str().is_empty())
                .map(PathBuf::from);
            let settings =
                match tokio::task::spawn_blocking(move || load_settings(&settings_path)).await {
                    Ok(state) if state.valid => state.settings,
                    _ => Settings::all_off(),
                };
            let home = home_dir.as_deref();
            match request.tool_name.as_str() {
                FS_LIST | FS_READ | FS_WRITE => {
                    let blocking_request = request.clone();
                    let blocking_settings = settings.clone();
                    let blocking_home = home_dir.clone();
                    let blocking_config = config_dir.clone();
                    match tokio::task::spawn_blocking(move || {
                        folders::execute(
                            &blocking_request,
                            &blocking_settings,
                            blocking_home.as_deref(),
                            blocking_config.as_deref(),
                        )
                    })
                    .await
                    {
                        Ok(outcome) => outcome,
                        Err(_) => tool_error(&request, "folder operation failed"),
                    }
                }
                RUN_EXEC => {
                    commands::execute(&request, &settings, home, config_dir.as_deref(), &resolver)
                        .await
                }
                AGENT_CODEX | AGENT_CLAUDE | AGENT_ANTIGRAVITY | AGENT_OPENCODE | AGENT_PI => {
                    agents::execute(&request, &settings, home, config_dir.as_deref(), &resolver)
                        .await
                }
                other => tool_error(
                    &request,
                    format!("Tool '{other}' is not a native local tool"),
                ),
            }
        })
    }
}

/// Routes native local tools to the first executor and everything else (screen
/// tools) to the second. Until #16 merges, callers pass `NoToolsExecutor` as
/// the screen executor.
pub struct AppExecutor {
    native: std::sync::Arc<dyn ToolExecutor>,
    screen: std::sync::Arc<dyn ToolExecutor>,
}

impl AppExecutor {
    pub fn new(
        native: std::sync::Arc<dyn ToolExecutor>,
        screen: std::sync::Arc<dyn ToolExecutor>,
    ) -> Self {
        Self { native, screen }
    }

    /// Convenience constructor before the screen executor (#16) is wired in.
    pub fn with_no_screen(native: std::sync::Arc<dyn ToolExecutor>) -> Self {
        Self::new(native, std::sync::Arc::new(NoToolsExecutor))
    }
}

impl ToolExecutor for AppExecutor {
    fn execute(&self, request: ExecutionRequest) -> ExecutorFuture {
        if is_native_tool(&request.tool_name) {
            self.native.execute(request)
        } else {
            self.screen.execute(request)
        }
    }
}

pub fn is_native_tool(tool_name: &str) -> bool {
    NATIVE_TOOL_NAMES.contains(&tool_name)
}

pub(crate) fn respond(
    request: &ExecutionRequest,
    text: impl Into<String>,
    is_error: bool,
) -> ExecutionOutcome {
    respond_with_id(&request.mcp.id, text, is_error)
}

pub(crate) fn tool_error(
    request: &ExecutionRequest,
    message: impl Into<String>,
) -> ExecutionOutcome {
    respond(request, message, true)
}

fn respond_with_id(id: &JsonRpcId, text: impl Into<String>, is_error: bool) -> ExecutionOutcome {
    let response = McpJsonRpcResponse {
        jsonrpc: "2.0".to_string(),
        id: Some(id.clone()),
        result: Some(json!({
            "content": [{
                "type": "text",
                "text": text.into(),
            }],
            "isError": is_error,
        })),
        error: None,
        extra: Default::default(),
    };
    ExecutionOutcome::ok(response)
}

#[cfg(test)]
pub(crate) fn test_request(tool_name: &str, arguments: Value) -> ExecutionRequest {
    use crate::executor::CancelToken;
    use serde_json::Map;
    use tinybots_protocol::{McpToolsCallParams, McpToolsCallRequest, Origin};

    let arguments: Map<String, Value> = match arguments {
        Value::Object(map) => map,
        _ => Map::new(),
    };
    ExecutionRequest {
        call_id: "call:test".to_string(),
        bot: "bot_test".to_string(),
        origin: Origin::Chat,
        tool_name: tool_name.to_string(),
        arguments: Some(arguments.clone()),
        mcp: McpToolsCallRequest {
            jsonrpc: "2.0".to_string(),
            id: JsonRpcId::Number(1),
            method: "tools/call".to_string(),
            params: McpToolsCallParams {
                name: tool_name.to_string(),
                arguments: Some(arguments),
                extra: Default::default(),
            },
            extra: Default::default(),
        },
        cancel: CancelToken::new(),
    }
}
