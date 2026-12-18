# Gate `G-cua` Validation Report — Embedded `cua-driver` on macOS

- **Date**: 2026-12-18
- **Host machine**: Mac mini M4 (Apple Silicon `arm64`), macOS `27.2.1` (`26B131`), Rust `1.100.0`, Tauri `2.13.1`
- **Issue**: `letsopen-ai/tinybot#4` (`[P0-3] Gate G-cua embedded cua-driver spike on macOS`)
- **Spike code**: [`spikes/g-cua-macos/`](../../spikes/g-cua-macos/)
- **Design references**: [`docs/design/v7/design-v7.md`](../design/v7/design-v7.md) (§5.4, §6.3, §6.5, §7.1–§7.6, §12 Gate `G-cua`, §14), [`docs/design/addendum-2026-12-16.md`](../design/addendum-2026-12-16.md), [`docs/research/skydive/tinybot-skydive-research-v3.md`](../research/skydive/tinybot-skydive-research-v3.md) (§7, §9)

---

## 1. Executive Summary & Gate Verdict

**Overall Gate `G-cua` (macOS) Verdict**: **PASS (architecture & mechanics verified; 1 manual Developer ID TCC sign-off item remains for production packaging)**

Every architectural assumption of tinyBot v7 §7.1–§7.5 and the 16 Dec 2026 single-process Rust + Tauri v2 addendum was verified against the live pinned `cua-driver` binary (`0.76.7`) and upstream Rust source on Apple Silicon macOS. The spike also uncovered **five high-impact operational findings** that directly shape Phase 2 (`crates/tinybot-node`):

1. **Mandatory `CUA_DRIVER_RS_UPDATE_CHECK=0` (Critical Privacy Catch)**: Setting only `DO_NOT_TRACK=1` and `CUA_DRIVER_RS_TELEMETRY_ENABLED=0` (as listed in v7 §7.5) is **insufficient** to guarantee zero outbound network traffic. In `cua-driver 0.76.7`, both `serve --embedded` and `mcp --embedded` invoke `version_check::maybe_announce_update()` unconditionally, which attempted `CONNECT cua.ai:443`, `CONNECT api.github.com`, and `CONNECT github.com` in our local HTTP proxy capture. Adding `CUA_DRIVER_RS_UPDATE_CHECK=0` (and bundling under `tinyBot.app/Contents/Helpers/cua-driver`) eliminates **100%** of outbound connections (`0` proxy hits, `0` open inet sockets in `lsof`).
2. **Direct Rust Host Preferred Over `cua-driver-sdk::EmbeddedCuaDriverHost`**: Although `EmbeddedCuaDriverHost` is a public Rust API in `cua-driver-sdk` (`pub use embedded::*;`), its internal `allowed_environment_name()` allowlist **rejects `DO_NOT_TRACK`**, its `mcp_configuration()` returns an **empty** environment for the MCP proxy child (leaving `mcp --embedded` without telemetry/update opt-outs unless the caller injects them), it omits `--no-automation-prompts`, and depending on `cua-driver-sdk` pulls in the entire driver core/UniFFI/macOS ObjC dependency tree. Implementing the thin spawn/`0700`-socket/liveness-pipe/MCP-stdio host directly in Rust (~350 LOC, zero `tauri-plugin-shell`) gives strict env control and minimal binary/build overhead.
3. **Tool Schema Token Footprint is Very Large (`215.5 KB` / `~54k–65k` tokens)**: Exact `tools/list` count matches v7 §6.3's **63 tools** (`60` after filtering `check_for_update`, `install_ffmpeg`, and `install_extension`). At `215,497 bytes` raw JSON (`~53,875` tokens at `chars/4`; `~65,346` tokens by JSON BPE heuristic), shipping all 63 raw schemas verbatim on every model turn consumes ~40–50% of a 128k context window. Phase 2 should strongly consider schema compression or curated/on-demand tool exposure.
4. **Private Socket Access Control (`0700` dir + `0600` socket ≠ same-user PID isolation)**: Confirmed empirically via an external same-user Python probe: another process running as the same macOS UID **can** connect and invoke `metadata`/`list`/`call` if it knows the randomized socket path, because `serve.rs::authenticate_unix_peer` checks `peer_cred().uid() == geteuid()` only (`peer_pid == getppid()` is checked only for trusted service sessions). Mitigate via `0700` directory + high-entropy filename + short-lived generation sockets (no predictable `/tmp` names, no socket path logged to world-readable logs).
5. **MCP `notifications/cancelled` is Ignored; Overlay Cannot Draw Arbitrary Guide Annotations**: `cua-driver`'s stdio proxy processes one request synchronously and drops all incoming JSON-RPC notifications (`proxy.rs:359-362`), so `notifications/cancelled` ran a 2000 ms `run_script` to full completion (`2004 ms`). Emergency Stop via generation kill completed in **`3–4 ms`**. For SkyDive v3 §9 #5, `cua-driver`'s macOS overlay already supports per-bot labelled, coloured multi-cursors via `session` + badges + themes, but has **no** API for bounding-box highlights (`ShowFocusRect` is retired) or Guide drawings/callouts — those belong in a same-process transparent Tauri/AppKit overlay window rather than forking `cua-driver`.

---

## 2. Upstream `trycua/cua` Pinning & Release Mechanics

| Field | Value |
| --- | --- |
| Upstream repository | `https://github.com/trycua/cua` |
| Pinned release tag | `cua-driver-rs-v0.76.7` (published `2026-12-17T04:29:03Z`) |
| Exact git commit SHA | `7c2380af8973b8359ef0691e505696370fcb0272` |
| macOS binary archive verified | `cua-driver-rs-0.76.7-darwin-arm64.tar.gz` (SHA256 verified against `SHA256SUMS`: `OK`) |
| Binary format & signing | Mach-O universal (`x86_64 arm64`), `55,481,712 bytes`, upstream Developer ID signed (`YCK386LBJ7`; must be re-signed with tinyBot's Developer ID when bundled) |
| Embedded `cua-driver` contract | `driver_version: 0.76.7`, `contract_version: 0.9.0`, `mcp_protocol_version: 2025-06-18` |
| License | MIT (`LICENSE` + `THIRD_PARTY_NOTICES.md` included in release archive) |

### Important CI Note for v7 §7.5 Daily Follow-up

In `trycua/cua` GitHub Releases, **every** `cua-driver-rs-v*` release (including stable releases `0.73.7` through `0.76.7`) has `"prerelease": true` in the GitHub Releases API (so they do not displace the monorepo's `cua-spaces-v*` "Latest" badge), while nightly builds are tagged `nightly-cua-driver-rs-v<ver>-nightly.<date>.<id>`. Daily CI automation **must** filter by tag regex `^cua-driver-rs-v\d+\.\d+\.\d+$` rather than `prerelease == false`.

---

## 3. Gate `G-cua` Checklist & Measured Results

All automated checks were executed via:

```sh
cd spikes/g-cua-macos
CUA_DRIVER_BIN=<path-to-pinned-0.76.7-cua-driver> \
  cargo test --test g_cua_gate -- --nocapture --test-threads=1
```

Result: **`6 passed; 0 failed` (`18.68s`)**, plus a standalone ad-hoc signed `.app` bundle verification (`tinyBotSpike.app` launched via `open -W -n`). Local user paths below are redacted to `<local-scratch>/...`.

| # | Gate `G-cua` Check | Status | Measured Result |
| --- | --- | --- | --- |
| 1a | Generation startup & UDS metadata handshake | **PASS** | `45–47 ms` to socket ready; `embedded: true`, `driver_version: 0.76.7`, `pid` matches spawned child |
| 1b | Generation self-check (`initialize` → `health_report(bundle_identity)` → `check_permissions` → `tools/list`) | **PASS** | **Signed `.app` bundle**: `bundle_identity = pass` (`overall: "ok"`, `identity_source: "parent_application"`, `parent_process_id == host_pid`), `check_permissions.source.attribution = "host"`, `responsible_bundle_id = "ai.letsopen.tinybot.g-cua-spike"`. **Unbundled cargo binary**: `bundle_identity = fail` (correctly flags non-app parent), `source.attribution = "host"` |
| 2 | MCP `tools/list` count, JSON size, token estimate, `readOnlyHint` | **PASS** | **`63` tools** (`60` after filtering `check_for_update`, `install_ffmpeg`, `install_extension`); **`215,497 bytes`**; **`~53,875` tokens** (`chars/4`) / **`~65,346` tokens** (JSON BPE heuristic); **`63/63`** declare `readOnlyHint` (`20` true, `43` false, `0` missing) |
| 3 | Private socket (`0700` dir, `0600` socket) & same-user probe | **PASS (caveat documented)** | `dir_mode = 0700`, `sock_mode = 0600`, owner UID matches host (`501`). External same-user Python process **can** connect and call `metadata`/`list` (`229,157 bytes`) if given the socket path (UID-only peer auth in `serve.rs`) |
| 4a | Normal orderly shutdown (close proxy → stop daemon) | **PASS** | **`3 ms`** (initial run `108 ms`); proxy & daemon both exited, socket file & `0700` dir removed, zero orphans |
| 4b | Parent `SIGKILL` → daemon exits via liveness pipe | **PASS** | Daemon exited automatically in **`23 ms`** after parent `SIGKILL` (`--parent-liveness-stdio`) |
| 4c | Daemon `SIGKILL` during in-flight call → no replay + generational restart | **PASS** | 3000 ms `run_script` failed at **`308 ms`** (8 ms after kill) with JSON-RPC `-32603` (`daemon closed connection without response`), zero replay; `restart_generation()` launched `gen2` with fresh PID + socket |
| 4d | MCP `notifications/cancelled` during in-flight call | **PASS (behavior documented)** | 2000 ms `run_script` ran to completion (**`2004 ms`**); stdio proxy drops notifications and blocks per-request. Session remained healthy afterward |
| 4e | Emergency "Stop" kills current generation within 5 s | **PASS** | **`3–4 ms`** (`budget <= 5000 ms`); zero lingering `cua-driver` child processes |
| 5 | Zero telemetry & zero update check (source + proxy trap + `lsof`) | **PASS (requires `CUA_DRIVER_RS_UPDATE_CHECK=0`)** | Control without `CUA_DRIVER_RS_UPDATE_CHECK=0` hit `["CONNECT cua.ai:443 HTTP/1.1", "CONNECT api.github.com:", "CONNECT github.com"]`. Hardened env (`DO_NOT_TRACK=1`, `CUA_DRIVER_RS_TELEMETRY_ENABLED=0`, `CUA_TELEMETRY_ENABLED=0`, `CUA_TELEMETRY=0`, `CUA_DRIVER_RS_UPDATE_CHECK=0`): **`0` proxy hits**, **`lsof -nP -i` empty**, `telemetry status --json` = `{"enabled":false,"source":"do_not_track"}` |
| 6a | Live screenshot pixels & downsampling (`<= 1600px` / `<= 1 MiB`) | **PASS (via inherited host TCC); Needs manual Developer ID TCC grant for `.app` bundle** | **Cargo test process (inherited Orca TCC `ax=true, sr=true`)**: `get_desktop_state(max_image_dimension=0)` returned real pixels (`1920x1080`, `925,026 bytes` PNG, `21,350` non-black sampled pixels) → downsampled to `1600x900` (`948,370 bytes` PNG). Synthetic 4K high-entropy PNG (`3840x2160`, `24,887,323 bytes`) → downsampled to `1600x900` (`855,578 bytes` JPEG `q=72`). **Ad-hoc signed `tinyBotSpike.app`**: `ax=false, sr=false` (needs manual System Settings grant to the signed `.app` bundle) |
| 6b | Agent-cursor overlay execution & extensibility | **PASS (partial for SkyDive Guide)** | `get_agent_cursor_state` (`enabled: true`, theme `cua.default`) and `move_cursor(320, 240)` succeeded with zero real pointer move; multi-cursor per session works natively; arbitrary Guide boxes/drawings not supported (see §4.3) |
| 7 | Residual permission refusal (`standard` mode, zero dialog) | **PASS** | `browser_prepare(strategy={kind:"existing_profile"})` refused fail-closed with zero dialog: `status: "refused"`, `refusal.code: "browser_consent_required"`, `authorization_host: null` |
| 8 | Coexistence with user's standalone `cua-driver serve` | **PASS** | Host had pre-existing standalone `cua-driver serve` running throughout all tests; private embedded daemon bound its isolated `0700` socket with zero conflict and left user processes untouched |

---

## 4. Answers to Every v7 §7 & SkyDive `[Needs verification]` Item

### 4.1 `EmbeddedCuaDriverHost` Rust API vs Direct Rust Spawn (v7 §7.1)

- **Verified**: `EmbeddedCuaDriverHost` **is** publicly exported from `cua-driver-sdk` (`libs/cua-driver/rust/crates/cua-driver-sdk/src/lib.rs:52`, `pub use embedded::*;`) with `new`, `with_options`, `start`, `stop`, `restart`, `state`, `connection`, `wait_for_exit`, and `last_diagnostics`.
- **Why tinyBot should NOT depend on `cua-driver-sdk` for spawning (Recommendation)**:
  1. `embedded.rs:1057-1106` (`allowed_environment_name`) explicitly **omits `DO_NOT_TRACK`**. Passing `DO_NOT_TRACK=1` in `EmbeddedDriverHostOptions.environment` fails with `EmbeddedDriverError::Configuration`, and `env_clear()` strips it from the parent process.
  2. `embedded.rs:883-899` (`mcp_configuration`) returns `environment: Vec::new()`, so callers spawning `cua-driver mcp --embedded` must still inject `DO_NOT_TRACK=1`, `CUA_DRIVER_RS_TELEMETRY_ENABLED=0`, and `CUA_DRIVER_RS_UPDATE_CHECK=0` themselves.
  3. `serve_args()` omits `--no-automation-prompts` (which prevents macOS AppleEvents/Automation consent dialogs from firing in tinyBot's name).
  4. `default_socket_path()` places sockets directly in `$TMPDIR` / `/tmp` unless the host creates and passes a `0700` private directory path.
  5. Depending on `cua-driver-sdk` via git revision compiles the full upstream workspace (UniFFI, CoreGraphics/ScreenCaptureKit/AppKit bindings, perception, browser engine helpers) into `tinybot-node`, even though `tinybot-node` never calls the in-process runtime and only spawns the bundled binary.
- **Decision for Phase 2**: Implement `EmbeddedDriverHost` directly in `crates/tinybot-node` (modeled on `spikes/g-cua-macos/src/host.rs`), following the exact upstream wire contract (`--embedded --parent-liveness-stdio --no-permissions-gate --no-automation-prompts --socket <0700-dir/d.sock> --host-bundle-id <id> --permission-mode standard` + UDS `{"method":"metadata"}` readiness probe + strict `env_clear()` allowlist).

### 4.2 Environment Variables, Telemetry, and Update Check (v7 §7.2, §7.3, §7.5)

Exact source-code behavior at `7c2380af8973b8359ef0691e505696370fcb0272`:

| Variable | Source location | Verified behavior |
| --- | --- | --- |
| `CUA_DRIVER_EMBEDDED=1` | `cua-driver-core/src/lib.rs:30` | Exact value `"1"` (or `--embedded`) disables responsibility disclaim re-exec and standalone app relaunch; forces `check_permissions` read-only. |
| `CUA_DRIVER_HOST_BUNDLE_ID` | `cua-driver-core/src/lib.rs:35` | Advisory label echoed in `check_permissions` and verified against macOS parent app's real bundle ID in `health_report(include=["bundle_identity"])`. |
| `CUA_DRIVER_EMBEDDED_HOST_PID` | `embedded.rs:661`, `serve.rs:2051` | Used on Windows named-pipe host PID verification (on Unix, `serve.rs` uses `getppid()`). Pass `std::process::id()` for cross-platform parity. |
| `CUA_DRIVER_DISABLE_SCREENCAPTURE=1` | `EMBEDDING.md:347-357` | Disables `/usr/sbin/screencapture` fallback (already defaults off in embedded mode; setting `"1"` makes it explicit). |
| `DO_NOT_TRACK=1` | `telemetry.rs:221-226` | Highest-precedence telemetry kill switch (`source: "do_not_track"`). **Does NOT disable update check.** |
| `CUA_DRIVER_RS_TELEMETRY_ENABLED=0` | `telemetry.rs:227-229` | Second-precedence telemetry kill switch. Also set `CUA_TELEMETRY_ENABLED=0` and `CUA_TELEMETRY=0` for belt-and-suspenders coverage (`telemetry.rs:230-237`). |
| `CUA_DRIVER_RS_UPDATE_CHECK=0` | `version_check.rs:57, 549-563` | **REQUIRED.** Without it, both `serve --embedded` (`main.rs:643`) and `mcp --embedded` (`main.rs:834`) trigger a background HTTP fetch to `https://cua.ai/driver/_install-rust.sh` and `https://api.github.com/repos/trycua/cua/releases` unless the executable resides at `<App>.app/Contents/Helpers/<name>`. |
| `CUA_DRIVER_RS_HOME` | `embedded.rs:1100` | Isolates driver state directory from a user's standalone `~/.cua-driver`. Note: `version_check.rs` falls back to `$HOME/.cua-driver/version_check.json` if `CUA_DRIVER_RS_UPDATE_CHECK` is not disabled. |
| `--permission-mode standard` | `main.rs:127-140`, `serve.rs:1108` | Fixed at launch; never exposed over MCP. Combined with `--no-permissions-gate` and `--no-automation-prompts`. |

**Measured network capture output (`test_05_telemetry_and_update_check_network_capture`)**:

```text
=== [G-cua 5] `cua-driver telemetry status --json` (hardened env) ===
{
  "enabled": false,
  "source": "do_not_track",
  "installation_id_present": false,
  "installation_id": null,
  "registration_recorded": false,
  "current_release_recorded": false
}
=== [G-cua 5A] Control (DO_NOT_TRACK=1, TELEMETRY=0, UPDATE_CHECK unset) proxy hits: ["CONNECT cua.ai:443 HTTP/1.1", "CONNECT api.github.com:", "CONNECT github.com"] ===
=== [G-cua 5B] lsof -nP -i on daemon(7191) + proxy(7192): "" ===
=== [G-cua 5B] Hardened (DO_NOT_TRACK=1, TELEMETRY=0, UPDATE_CHECK=0) proxy hits: [] ===
```

**macOS Packaging Tip**: Place the bundled binary at `tinyBot.app/Contents/Helpers/cua-driver` (not `Contents/Resources/` or `Contents/MacOS/`). Upstream `updater.rs:103-109` (`host_app()`) automatically detects `<App>.app/Contents/Helpers/<exe>` as `UpdateOwner::HostApp("tinyBot")`, disabling the updater and `check_for_update` at the binary level in addition to `CUA_DRIVER_RS_UPDATE_CHECK=0` and MCP tool filtering.

### 4.3 macOS Agent-Cursor Overlay Control & Extensibility (SkyDive v3 §7 / §9 #5)

- **What works natively via MCP (zero fork needed)**:
  - 7 cursor/overlay tools exposed: `get_cursor_position`, `move_cursor`, `set_agent_cursor_enabled`, `set_agent_cursor_motion`, `set_agent_cursor_theme`, `set_agent_cursor_badge`, `get_agent_cursor_state`.
  - `cursor-overlay/src/lib.rs` implements a keyed multi-cursor `CursorMap` / `RenderMap` driven by the `session` parameter (`start_session` / per-call `session`), with per-session sanitized text badges (`SetSessionLabel`), deterministic per-session tint (`session_fill_hex`), and custom compiled cursor themes (`cua-cursor-theme` / `set_agent_cursor_theme`).
  - This **already satisfies** SkyDive v3's requirement for background bots to have labelled, coloured cursors (passing each bot's name as `session` or installing one theme per bot theme colour).
- **What is NOT supported by `cua-driver`'s overlay**:
  - `OverlayCommand::ShowFocusRect` (`cursor-overlay/src/lib.rs:421-424`) is explicitly **retired** ("the cursor draws no action marks, so no platform paints a focus highlight any more and this command is ignored").
  - There are no MCP or SDK commands to draw bounding boxes, callout labels, arrows, or clear arbitrary Guide annotations.
- **Recommendation for SkyDive v3 §9 #5**: Do **not** fork `cua-driver` for Guide annotations (forking breaks v7 §7.5's daily upstream tracking). Use `cua-driver`'s native session-labelled cursor for active bots, and render SkyDive Guide highlights/callouts in a click-through, transparent Tauri/AppKit overlay window inside the same `tinyBot` process.

### 4.4 `readOnlyHint` Annotations & Target-App Parameters (`apps_allow` / `apps_deny`) (v7 §6.4, §7.3)

Measured live from `tools/list` on `cua-driver 0.76.7` (**63 tools total**, **`215,497 bytes`**):

- **`readOnlyHint` coverage**: **100% (`63/63`)** declare `annotations.readOnlyHint` (`20` `true`, `43` `false`, `0` missing).
  - **20 `readOnlyHint: true` tools**: `list_apps`, `list_windows`, `get_window_state`, `verify_state`, `clipboard_read`, `get_screen_size`, `get_desktop_state`, `get_cursor_position`, `get_agent_cursor_state`, `health_report`, `get_config`, `get_accessibility_tree`, `zoom`, `get_browser_state`, `get_recording_state`, `get_session`, `list_sessions`, `get_guide`, `check_for_update` *(filter out)*, `parse_visual_regions`.
  - **Subtlety**: `check_permissions` declares `readOnlyHint: false` (because standalone mode can prompt), even though it is read-only in embedded mode. `tinyBot`'s node layer can safely derive `readonly` from `annotations.readOnlyHint == Some(true)` (defaulting unknown/missing to `false` per v7 §6.4), while optionally excluding `check_for_update` entirely.
- **Tools that should be filtered out by tinyBot's cua layer**:
  - `check_for_update` (outbound GitHub/cua.ai lookup),
  - `install_ffmpeg` (downloads binaries from network),
  - `install_extension` (installs browser extensions outside tinyBot control).
  - Removing these 3 yields **60 exposed screen tools**.
- **Identifiable target-app parameters (`22` with explicit top-level target params vs `41` without)**:
  - `bundle_id` (**1**): `launch_app`
  - `pid` only (**1**): `kill_app`
  - `app`, `pid` (**1**): `list_windows`
  - `app`, `pid`, `window_id` (**1**): `run_steps` (plus nested `steps[].args`)
  - `pid`, `window_id` (**18**): `get_window_state`, `verify_state`, `bring_to_front`, `set_window_frame`, `invoke_menu`, `click`, `double_click`, `right_click`, `drag`, `type_text`, `press_key`, `hotkey`, `set_value`, `scroll`, `zoom`, `page`, `get_browser_state`, `browser_prepare`.
  - **Critical `apps_allow`/`apps_deny` Gaps (41 tools without top-level app target)**:
    1. **`run_script`** executes JavaScript (`await cua.getApp("1Password")`) inside the daemon — static top-level JSON inspection cannot see target apps! **Phase 2 rule**: when `apps_allow` or `apps_deny` is non-empty, either filter out `run_script` or enforce app policy inside a daemon capability manifest (`--capability-manifest`).
    2. **`browser_click` / `browser_type` / `browser_navigate` / `browser_select` / `browser_dialog` / `browser_set_input_files` / `browser_download` / `browser_pointer`** target an already-prepared browser session/tab rather than a `pid`/`bundle_id`; enforce `apps_allow`/`apps_deny` at `browser_prepare` time (and track allowed `session` / `pid` mappings in the node).
    3. **`get_desktop_state` / `clipboard_read` / `clipboard_write` / `move_cursor`**: screen-wide or system-wide; cannot be scoped to a single app via parameters alone (confirming v7 §7.3's disclosure: *"only an identifiable target is constrained"*).
    4. For `pid`-addressed tools, resolve `pid` → bundle ID / executable name via `NSRunningApplication(processIdentifier:)` or `proc_pidpath` on macOS before forwarding.

### 4.5 Residual Permission in Daemon Mode (v7 §7.3)

- **Source verification**: `main.rs:272-286` (`build_driver`) passes `authorization_host: None` to `CuaDriver::try_create_service_for_host`. In `cua-driver-core/src/consent.rs:197-198`, `ApprovalBroker::approve` returns `Err(ConsentError::Unavailable)` whenever `provider` is `None`.
- **Runtime verification**: Calling `browser_prepare` with `{"pid": 1, "window_id": 1, "strategy": {"kind": "existing_profile"}}` returned immediately with **zero UI prompt**:

```json
{
  "structuredContent": {
    "status": "refused",
    "refusal": {
      "code": "browser_consent_required",
      "detail": {
        "authorization_host": null,
        "authorization_required": true,
        "launch_grant": "existing-profile",
        "permission_mode": "standard",
        "reason": "launch_grant_required"
      }
    }
  }
}
```

- **Conclusion**: In `serve --embedded --permission-mode standard` (never passing `--grant existing-profile` and never using `unrestricted`), residual permissions such as signed-in Chromium profiles are **unconditionally refused with zero dialog**, exactly matching v7 §7.3.

### 4.6 Self-Check Raw JSON Outputs (Unbundled Dev Binary vs Signed `.app` Bundle)

**Case A — Ad-hoc signed `.app` bundle (`tinyBotSpike.app/Contents/MacOS/tinybot-g-cua-macos-spike` hosting `Contents/Helpers/cua-driver`, launched via `open -W -n`)**:

```json
// health_report(include=["bundle_identity"]) -> PASS
{
  "driver_version": "0.76.7",
  "overall": "ok",
  "platform": "darwin",
  "checks": [
    {
      "name": "bundle_identity",
      "status": "pass",
      "message": "Embedded daemon is directly hosted by ai.letsopen.tinybot.g-cua-spike.",
      "data": {
        "bundle_identifier": "ai.letsopen.tinybot.g-cua-spike",
        "configured_bundle_identifier": "ai.letsopen.tinybot.g-cua-spike",
        "identity_source": "parent_application",
        "parent_process_id": 7267
      }
    }
  ]
}

// check_permissions -> attribution = "host", responsible_bundle_id = tinyBotSpike.app
{
  "accessibility": false,
  "screen_recording": false,
  "screen_recording_capturable": null,
  "direct_capture_status": "not_checked",
  "source": {
    "attribution": "host",
    "embedded": true,
    "disclaim_env": false,
    "host_bundle_id": "ai.letsopen.tinybot.g-cua-spike",
    "pid": 7279,
    "parent_pid": 7267,
    "responsible_pid": 7267,
    "responsible_bundle_id": "ai.letsopen.tinybot.g-cua-spike"
  }
}
```

**Case B — Unbundled `cargo test` binary inside Orca's process tree**:

- `health_report(include=["bundle_identity"])`: `status: "fail"` (`"Embedded mode is set, but the parent process is not an identifiable macOS application."`) — confirming the v7 §7.2 generation self-check accurately detects unbundled / miswired parents.
- `check_permissions`: `accessibility: true`, `screen_recording: true`, `source.attribution: "host"`, `source.responsible_bundle_id: "com.stablyai.orca"` — inheriting the parent app's live TCC grants, which enabled live pixel verification (`1920x1080`, `925,026 bytes` → `1600x900`, `948,370 bytes`, `21,350` non-black sampled pixels) and live `move_cursor(320, 240)` verification.

**Manual macOS System Settings step required for final production `.app` sign-off**:
When `tinyBot.app` is built with a stable Apple Developer ID certificate and notarized in Phase 2, grant **Accessibility** and **Screen Recording** once to `tinyBot.app` in *System Settings → Privacy & Security*, restart the embedded daemon generation (no `tinyBot.app` restart needed), verify **only** `tinyBot` appears in System Settings (no `CuaDriver` entry), and confirm `get_desktop_state` returns live pixels and `move_cursor` visibly glides the overlay.

---

## 5. Concrete Architecture Notes for Phase 2 (`crates/tinybot-node`)

1. **Single-process Rust + Tauri v2 (`2.13.x`)**: Keep `EmbeddedDriverHost` in `crates/tinybot-node` managed as shared Tauri state (`Arc<tokio::sync::Mutex<...>>`). Do **not** add `tauri-plugin-shell`; spawn `cua-driver` directly via `tokio::process::Command` so the OS responsibility chain stays intact.
2. **macOS App Bundle Layout**: Ship the pinned `cua-driver` executable at `tinyBot.app/Contents/Helpers/cua-driver` (preserve `+x`, sign `cua-driver` first with hardened runtime, then sign and notarize `tinyBot.app`). This both passes `bundle_identity` and activates upstream `UpdateOwner::HostApp("tinyBot")`.
3. **Hardened Launch Contract**:
   - Args (daemon): `serve --embedded --parent-liveness-stdio --no-permissions-gate --no-automation-prompts --socket <0700-dir/d.sock> --host-bundle-id <bundle-id> --permission-mode standard`
   - Args (proxy): `mcp --embedded --socket <same-path> --host-bundle-id <bundle-id>`
   - Env (`env_clear()` on **both** children): `PATH`, `HOME`, `USER`, `LOGNAME`, `TMPDIR`, `LANG`, `LC_*`, `CUA_DRIVER_EMBEDDED=1`, `CUA_DRIVER_HOST_BUNDLE_ID=<id>`, `CUA_DRIVER_EMBEDDED_HOST_PID=<pid>`, `CUA_DRIVER_PERMISSION_MODE=standard`, `CUA_DRIVER_DISABLE_SCREENCAPTURE=1`, `DO_NOT_TRACK=1`, `CUA_DRIVER_RS_TELEMETRY_ENABLED=0`, `CUA_TELEMETRY_ENABLED=0`, `CUA_TELEMETRY=0`, `CUA_DRIVER_RS_UPDATE_CHECK=0`, `CUA_DRIVER_RS_HOME=<tinybot-data-dir/cua-state>`.
4. **Socket Hygiene**: Create a fresh `0700` directory with an unpredictable random suffix per generation (total socket path strictly `< 104` bytes on macOS), verify `0700` dir + `0600` socket + `metadata.pid == child.id()` before spawning the MCP proxy, and never print the socket path in world-readable diagnostics.
5. **Cancellation & Stop Semantics**: Because `cua-driver mcp` ignores `notifications/cancelled`, treat non-emergency Hub `cancel` by discarding the response upon return (or timing out locally) and treat tray **Stop** / disconnect-abort by immediately calling `emergency_stop()` (which kills the generation in `~4 ms`) and entering `paused`.
6. **Tool Filtering & Prompt Token Budget**:
   - Always strip `check_for_update`, `install_ffmpeg`, and `install_extension` from reported `tools/list`.
   - When `screen.apps_allow` or `screen.apps_deny` is configured, filter out `run_script` (opaque JS targets) or generate a launch-time capability manifest; resolve `pid` → bundle ID / app name before forwarding `pid`-scoped tools.
   - Address the **54k–65k token** footprint of 63 verbatim `cua-driver` schemas in Phase 1/2 (e.g., compact descriptions/schemas at the Hub or expose a curated core subset with on-demand expansion) before enabling full screen tool sets on smaller context windows.
7. **Screenshot Pipeline**: Prefer passing `max_image_dimension: 1600` on `get_desktop_state` / `get_window_state` so `cua-driver` handles coordinate-space mapping automatically, **and** enforce the node's local post-check downsampler (`<= 1600px`, PNG → progressive JPEG fallback `<= 1 MiB`, else `too_large`) as a hard backstop before sending frames over WSS.
8. **CI Regression Pinning**: In v7 §7.5 daily upstream checks, select releases matching `^cua-driver-rs-v\d+\.\d+\.\d+$` (ignoring GitHub's `prerelease` boolean), run the proxy-trap telemetry/update-check test (`test_05`) as a hard merge gate, and diff `tools/list` names/schemas/byte size on every bump.
