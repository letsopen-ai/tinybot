# Gate `G-net` Validation Report — Outbound WSS, Hibernation & Two-Machine Tool Union

- **Date**: 2026-12-18
- **Host machine**: Mac mini M4 (Apple Silicon `arm64`), macOS, Node `v26.14.0`, pnpm `10.33.0`, Rust `1.100.0`, `workerd@1.20261216.1`, `wrangler@4.176.0`
- **Issue**: `letsopen-ai/tinybot#5` (`[P0-4] Gate G-net outbound WSS & two-machine tool-union spike`)
- **Spike code**: [`spikes/g-net-wss/`](../../spikes/g-net-wss/) (`hub/` Worker + SQLite `HubDO`, `node/` Rust WSS client)
- **Design references**: [`docs/design/v7/design-v7.md`](../design/v7/design-v7.md) (§6.1–§6.8, §9.2, §11, §12 Gate `G-net`, §14), [`docs/validation/g-cua-macos-report.md`](./g-cua-macos-report.md), [`docs/validation/g-pi-deepseek-report.md`](./g-pi-deepseek-report.md)

---

## 1. Executive Summary & Gate Verdict

**Overall Gate `G-net` Verdict**: **PASS (architecture, two-machine routing, WebSocket ceiling, DO Hibernation auto-response, proxy detection, and live Clash HTTP CONNECT / SOCKS5 / TUN outbound WSS over TCP 443 verified; 1 owner-side production soak item remains for a deployed custom Cloudflare domain + wake-from-sleep)**

Every core networking and multi-machine assumption of tinyBot design v7 §6.1–§6.8, §9.2, and §11 was validated end-to-end across a real `workerd` SQLite Durable Object (`HubDO`) and two simultaneous Rust desktop node clients reusing `@tinybot/protocol` and `tinybot-protocol`. The spike resolved all three v7 `[Needs verification]` items and surfaced **four high-impact engineering findings** for Phases 1–2:

1. **WebSocket Single-Message Limit is `32 MiB` (NOT `1 MiB`) — Keep the `1 MiB` Screenshot Cap Pre-Base64**: Empirical TCP WebSocket sweeps against real `workerd` (`wrangler dev`) passed cleanly up to **`32 MiB - 1 KiB` (`33,553,408 B`)** and rejected **`32 MiB + 1 KiB` (`33,555,456 B`)**. A `1 MiB` raw PNG (`1,048,576 B`) expands to `1,398,104` base64 chars (`1,398,296 B` full thin-envelope `ResultFrame` JSON = `~1.33 MiB`) and traversed Rust node → `workerd` Hub DO effortlessly. Because Gate `G-pi` already established Cloudflare DO SQLite's **2 MiB per-row limit** (`~1.40 MiB` JSON row leaves `~698 KB` headroom), the node's `1 MiB` cap should stay **pre-base64 raw image bytes** (`<= 1,048,576 B`), backed by a `<= 1.6 MiB` post-JSON frame guard.
2. **DO Hibernation `setWebSocketAutoResponse` Requires Static `{"t":"ping"}` (No `ts`)**: In real `workerd`, configuring `ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair('{"t":"ping"}', '{"t":"pong"}'))` answered 5/5 static `{"t":"ping"}` frames with **`0` `webSocketMessage` wakeups** (zero DO duration billing), whereas timestamped `{"t":"ping","ts":...}` frames woke `webSocketMessage()` every time. Idle 30s heartbeats **must** omit `ts` (already optional in `@tinybot/protocol` / `tinybot-protocol`) or use RFC 6455 protocol Pings. At 20:1 request billing, idle heartbeats cost at most **144 DO requests/day/machine (`4,320/month`, `0.43%` of the 1M Workers Paid allowance)** and **`$0` duration**.
3. **Union Addressing Overhead is Negligible (`+5.96 KB` / `+1.7k` BPE Tokens), but Upstream `cua-driver` Descriptions Breach v7 §9.2's `1 KB` Cap**: Adding `cua_` + `machine: string` (no dynamic `enum`) + `(only: ...)` across 60 screen tools adds only **`+5,964 B` (`99.4 B/tool`)**, independent of machine count `N`. However, **18 of 63** real `cua-driver` tools exceed v7 §9.2's `1,024 B` description limit (up to `4,321 B` for `start_recording`), and **34 of 63** carry MCP `outputSchema` (`49,321 B` unused by LLMs). Truncating descriptions to `<= 1 KB` (instead of rejecting `status`) and stripping `outputSchema`/`annotations` immediately cuts the 65-tool 2-machine union by **44.7% in BPE tokens** (`65,879` → `36,411` tokens) with zero lost tools.
4. **macOS GUI `.app` Proxy Detection Requires `scutil --proxy` Fallback**: When launched as a macOS login item (no shell env vars), `HTTPS_PROXY`/`ALL_PROXY` are unset. Unsetting all proxy env vars on this Mac mini M4 confirmed our Rust client cleanly falls back to `scutil --proxy` (`source: mac_os_scutil_https` → `http://127.0.0.1:7897`), while honoring `NO_PROXY` / `ExceptionsList` (`127.0.0.1`, RFC1918 CIDRs, `<local>`). Live outbound `wss://echo.websocket.org` over TCP 443 succeeded across **all three** Clash paths: HTTP `CONNECT`, SOCKS5 (`socks5h`), and direct through Clash TUN (`utun5 198.18.0.1`).

---

## 2. Gate `G-net` Checklist & Measured Results

All automated checks were executed on this Mac mini M4 via:

```sh
# 1. Hub DO in workerd (8 tests)
cd spikes/g-net-wss/hub && pnpm run typecheck && pnpm test

# 2. Rust node unit, local TLS + HTTP CONNECT proxy & heartbeat tests (5 tests)
cd spikes/g-net-wss/node && cargo test --lib --test node_unit_and_tls -- --nocapture

# 3. Real E2E: two Rust nodes <-> real wrangler dev workerd Hub DO (1 full suite)
cd spikes/g-net-wss/node && cargo test --test e2e_workerd_hub -- --nocapture --test-threads=1
```

| # | Gate `G-net` Criterion | Status | Measured Result |
| --- | --- | --- | --- |
| 1 | Ed25519 challenge-response (`hello` → `challenge` → `auth` `sig(nonce \|\| m \|\| hub_id)` → `status`) | **PASS** | Cross-language `ed25519-dalek` (Rust) ↔ Web Crypto `Ed25519` (`workerd`) verified. Wrong `hub_id` and forged signatures closed immediately with `1008` and logged in SQLite `security_events`. |
| 2 | Strict identity binding (`m` checked on every frame; unknown `call_id` discarded) | **PASS** | Forged `status` from `mbp` claiming `m="m_win_e2e"` closed `mbp` with `1008` (`identity_mismatch`), logged `identity_forgery`, left `win` uninterrupted, and `mbp` reconnected cleanly. Unknown `call_id` on `result` discarded and logged (`unexpected_result`). Downstream wrong `m` rejected by Rust node (`security_rejections = 1`). |
| 3 | `tool_sets` deduplication & live refresh on settings change / reconnect | **PASS** | Two nodes (`mbp`, `win`) reporting identical tools deduplicated into **1** SQLite `tool_sets` row. Calling `mbp.update_tools(+agent_codex)` pushed a fresh `status` frame and immediately updated Hub `/api/tools` union with `(only: mbp)`. |
| 4 | Two-machine union assembly & parallel routing | **PASS** | `screen` tools prefixed `cua_`, `machine: string` injected **without** dynamic `enum`, partial tools annotated `(only: mbp)` / `(only: win)`. Simultaneous calls to `mbp` & `win` executed in parallel with `cua_` and `machine` stripped on wire. Calling an `mbp`-only tool on `win` returned `tool_unavailable`. |
| 5 | Offline fail-fast & single-machine revocation | **PASS** | Disconnecting `win` caused immediate `machine_offline` carrying `onlineMachines: ["mbp"]` (no queueing or retargeting). Revoking `win` cleared `pubkey`, sent `revoked { m }`, closed `win` (`1008`), failed in-flight calls on `win` (`revoked`), stopped `win`'s reconnect loop permanently, and left `mbp` unaffected. |
| 6 | Heartbeat state machine & 5s missing-heartbeat abort + backoff | **PASS** | Verified idle static `{"t":"ping"}` → `{"t":"pong"}`, active heartbeat during in-flight calls, abort of in-flight slow call (`calls_aborted_heartbeat = 1`, `calls_executed = 0`) when server blackholed pongs, and automatic reconnect (`connect_count >= 2`). |
| 7 | Cloudflare Workers WebSocket single-message ceiling (v7 §6.5) | **PASS** | `workerd` TCP WS accepted up to **`32 MiB - 1 KiB` (`33,553,408 B`)** and rejected **`32 MiB + 1 KiB` (`33,555,456 B`)**. Authentic `1 MiB` raw PNG (`1,398,104` b64 chars, `1,398,296 B` JSON `ResultFrame`) delivered end-to-end Rust → `workerd` Hub DO. |
| 8 | DO WebSocket Hibernation & heartbeat accounting (v7 §11) | **PASS** | `setWebSocketAutoResponse('{"t":"ping"}', '{"t":"pong"}')` replied to 5/5 static pings (and real Rust node idle pings) with **`0` `webSocketMessage` wakeups**. Timestamped `{"t":"ping","ts":...}` caused 2/2 wakeups. |
| 9 | Proxy detection (`HTTPS_PROXY`/`ALL_PROXY`/`NO_PROXY` + macOS `scutil --proxy`) | **PASS** | Verified env precedence, `NO_PROXY`/`ExceptionsList` bypass (loopback & RFC1918 CIDRs), macOS `scutil --proxy` fallback when env vars unset, and deterministic local TLS + HTTP `CONNECT` proxy tunnel test. |
| 10 | Live outbound WSS over TCP 443 through active Clash stack (HTTP CONNECT, SOCKS5, TUN) | **PASS** | Live `wss://echo.websocket.org` round-trip succeeded over Clash HTTP `CONNECT` (`1598 ms` / `372 ms` RTT), Clash SOCKS5 (`1857 ms` / `469 ms` RTT), and direct via Clash TUN `utun5` (`991 ms` / `505 ms` RTT). |
| 11 | Multi-hour Clash stability & macOS wake-from-sleep soak on custom Cloudflare domain | **NEEDS OWNER LIVE SOAK** | Requires deploying `HubDO` to the owner's Cloudflare custom domain (`DOMAIN-SUFFIX,<domain>,PROXY`) and running a sleep/wake cycle on a personal MacBook/Windows host. |

### 2.1 Test rerun (2026-12-19)

`spikes/g-net-wss/node/tests/node_unit_and_tls.rs` stopped compiling after
`Frame::Call` gained the optional `bot_name` field. The three test frame
literals now set `bot_name: None`. Reran
`cd spikes/g-net-wss/node && cargo test --lib --test node_unit_and_tls`: all
5 tests passed (2 library unit tests and 3 `node_unit_and_tls` integration
tests). The spike remains outside CI.

---

## 3. WebSocket Single-Message Ceiling Findings (Resolving v7 §6.5 `[Needs verification]`)

Measured across both Vitest `workerd` (`WebSocketPair`) and real TCP WebSocket frames from the Rust `tokio-tungstenite` node client to `wrangler dev` (`workerd@1.20261216.1`, `compatibility_date: "2026-12-01"`):

| Payload Description | Frame Size (Bytes) | `workerd` Vitest (`WebSocketPair`) | Real Rust TCP WS → `workerd` (`wrangler dev`) |
| --- | ---: | --- | --- |
| `512 KiB` | `524,288` | PASS (bi-dir) | — |
| `1,000,000 B` (1 MB decimal) | `1,000,000` | PASS (bi-dir) | — |
| `1 MiB` raw | `1,048,576` | PASS (bi-dir) | **PASS** |
| `1.05 MiB` | `1,101,004` | PASS (bi-dir) | **PASS** |
| **1 MiB PNG base64 JSON `ResultFrame`** (`1,398,104` b64 chars) | **`1,398,296`–`1,398,360`** | **PASS** (authentic `HubDO` `result` & probe) | **PASS** (authentic Rust → `HubDO` `/api/call` & probe) |
| `2 MiB` | `2,097,152` | PASS (bi-dir) | **PASS** |
| `4 MiB` | `4,194,304` | PASS (bi-dir) | **PASS** |
| `16 MiB` | `16,777,216` | PASS | **PASS** |
| **`32 MiB - 1 KiB`** | **`33,553,408`** | — | **PASS** |
| **`32 MiB + 1 KiB`** | **`33,555,456`** | — | **REJECTED** (`Broken pipe`, connection closed by `workerd` above 32 MiB ceiling) |

### Decision: Pre-Base64 vs. Post-JSON-Frame Screenshot Cap

- Cloudflare Workers / Durable Objects raised the received WebSocket message limit from the historical `1 MiB` to **`32 MiB` (`33,554,432 B`)** (`1009 Message is too large` above 32 MiB).
- A `1 MiB` (`1,048,576 B`) raw PNG screenshot base64-encodes to `1,398,104` ASCII bytes, yielding a `~1,398,296 B` (`~1.33 MiB`) JSON `ResultFrame` — leaving **~30.67 MiB** of WebSocket transport headroom.
- As established in [`docs/validation/g-pi-deepseek-report.md`](./g-pi-deepseek-report.md), the **true binding constraint** is **Cloudflare DO SQLite's `2 MiB` per-row limit** (`pi_entries` row storing the base64 screenshot is `~1.40 MiB`, leaving `~698 KB` headroom; a `1.5 MiB` raw image would breach `2 MiB`).
- **Recommendation**: Keep the desktop node's screenshot downsampler cap at **`<= 1,048,576 B` (`1 MiB`) pre-base64 raw image bytes** (per v7 §6.5) and enforce a defensive **`<= 1,677,721 B` (`1.6 MiB`) post-JSON frame check** before `ws.send()` (returning `status: "too_large"` above either limit).

---

## 4. DO WebSocket Hibernation & Heartbeat Accounting (Resolving v7 §11 `[Needs verification]`)

### 4.1 Empirical `setWebSocketAutoResponse` Behavior in `workerd`

In `HubDO`'s constructor we registered:

```ts
this.ctx.setWebSocketAutoResponse(
  new WebSocketRequestResponsePair('{"t":"ping"}', '{"t":"pong"}'),
);
```

Measured results in `test/g-net-hub.test.ts` (Test 5) and `tests/e2e_workerd_hub.rs`:

| Heartbeat Frame Sent by Node | Reply Received | `webSocketMessage()` Invocations | Wakes Hibernating DO? |
| --- | --- | ---: | --- |
| 5× static `{"t":"ping"}` (Vitest) | 5× `{"t":"pong"}` | **`0`** | **No** (answered at edge, `$0` duration) |
| Real Rust `mbp` & `win` idle pings (`wrangler dev`) | `{"t":"pong"}` on both nodes | **`0`** (`ws_ping_wakeups = 0`) | **No** |
| 2× timestamped `{"t":"ping","ts":1797600000000}` | 2× `{"t":"pong","ts":...}` | **`2`** | **Yes** (dynamic JSON cannot match static pair) |

**Critical Protocol Guideline for Phase 1/2**:
- **Idle heartbeats (every 30s)** MUST send exact static `{"t":"ping"}` (omitting optional `ts`) so `setWebSocketAutoResponse` intercepts them without waking `HubDO` or accruing GB-s duration charges. (Alternatively, RFC 6455 WebSocket control-frame `Ping`/`Pong` is also zero-wakeup and free of request charges, though app-level `{"t":"ping"}` lets the node measure end-to-end app-layer liveness across proxies.)
- **Active heartbeats (every 5s during an in-flight call)** may include `ts` (`{"t":"ping","ts":...}`) for RTT diagnostics because `HubDO` is already awake tracking the active call.
- **Note on `last_seen` & offline detection**: Because auto-responded idle pings do not invoke `webSocketMessage()`, `HubDO` tracks online status from `this.ctx.getWebSockets("node")` (which the Cloudflare edge automatically tears down on TCP/TLS/RFC6455 close, firing `webSocketClose()`), and updates `machines.last_seen` on connect, `status`, `result`, and disconnect. Keep WebSocket `serializeAttachment()` payloads compact (well under Cloudflare's **16 KiB** per-socket attachment limit — our `NodeWsAttachment` is `~180 bytes`).

### 4.2 Exact 20:1 Request Billing Math for `N` Machines (Workers Paid Plan)

Cloudflare Durable Objects Workers Paid ($5/month base) includes **1,000,000 DO requests/month** and **400,000 GB-s/month** duration, with inbound WebSocket messages billed at a **20:1 ratio** (20 incoming WS messages = 1 billable request; outgoing messages and RFC 6455 protocol pings are free; hibernating idle connections accrue **0 GB-s duration**).

Assuming worst-case accounting where every 30s app-level `{"t":"ping"}` counts toward the 20:1 inbound message meter (`2 messages/min × 60 × 24 = 2,880 messages/day/machine`):

| Connected Machines (`N`) | Idle Pings / Day (30s) | Billed DO Requests / Day (20:1) | Billed DO Requests / 30-Day Month | % of 1M Included Quota | Idle Duration Billing (Hibernation) | Monthly Overage Cost |
| ---: | ---: | ---: | ---: | ---: | --- | ---: |
| **1** | 2,880 | **144** | **4,320** | **0.43%** | 0 GB-s (`$0`) | **$0.00** |
| **2** | 5,760 | **288** | **8,640** | **0.86%** | 0 GB-s (`$0`) | **$0.00** |
| **3** | 8,640 | **432** | **12,960** | **1.30%** | 0 GB-s (`$0`) | **$0.00** |
| **5** | 14,400 | **720** | **21,600** | **2.16%** | 0 GB-s (`$0`) | **$0.00** |
| **10** | 28,800 | **1,440** | **43,200** | **4.32%** | 0 GB-s (`$0`) | **$0.00** |

Even adding **2 hours/day of continuous active calls** per machine (5s active pings = `1,440` extra pings/day → `+72` billed requests/day = `+2,160`/month) keeps 10 heavy machines at `< 6.5%` of the included request quota. This confirms v7 §11's `~144 requests/day/machine` estimate exactly.

---

## 5. Two-Machine Tool-Union Schema Size & Token Count (Resolving v7 §6.3 `[Needs verification]`)

Measured using the real 63-tool `cua-driver` `tools/list` snapshot ([`spikes/g-net-wss/fixtures/cua-tools-list.json`](../../spikes/g-net-wss/fixtures/cua-tools-list.json), `212,310 B` compact JSON from `cua-driver 0.73.7`; for reference, `cua-driver 0.76.7` measured in `g-cua-macos-report.md` is `215,497 B`, `+3,187 B` / `+1.5%`) using the exact same two estimators as `g-cua-macos-report.md` (`bytes/4` and the `0.72×` JSON BPE heuristic).

Scenario: Two simultaneous machines — `mbp` (60 filtered screen tools + 5 native tools: `fs_list`, `fs_read`, `fs_write`, `run_exec`, `agent_codex`) and `win` (58 overlapping screen tools + 4 native tools, omitting `agent_codex` and 2 macOS-specific tools → 3 partial tools annotated `(only: mbp)`).

### 5.1 Isolated Multi-Machine Union Overhead (60 Screen Tools)

| Configuration (60 Screen Tools Only) | JSON Bytes | `bytes/4` Tokens | JSON BPE Tokens | Delta vs. Single Machine |
| --- | ---: | ---: | ---: | --- |
| Single machine, model-facing (`name` + `description` + `inputSchema`) | `143,578` | `35,895` | `39,130` | baseline |
| **2-machine union** (`cua_` prefix + `machine: string` w/o enum + `(only: mbp)`) | `149,542` | `37,386` | `40,865` | **`+5,964 B` (`+99.4 B/tool`, `+1,735` BPE tokens, `+4.4%`)** |
| *Contrast: naive per-machine namespace (`mbp__*` + `win__*`)* | *`~282,000`* | *`~70,500`* | *`~77,000`* | *`+96.4%` (grows linearly with `N` & breaks prompt cache)* |

### 5.2 Full 65-Tool 2-Machine Union & Compression Comparison

| Schema Variant | Tool Count | JSON Bytes | `bytes/4` Tokens | JSON BPE Tokens | Reduction vs. Verbatim Union |
| --- | ---: | ---: | ---: | ---: | ---: |
| Raw `cua-driver` `tools/list` (`0.73.7` fixture; `0.76.7` is `215,497 B`) | 63 | `212,310` | `53,078` | `64,582` | — |
| **A. Verbatim 2-machine union** (keeps MCP `outputSchema` & unlimited descriptions) | 65 | `216,366` | `54,092` | `65,879` | baseline (`0%`) |
| **B. Model-only union** (strips `outputSchema` + `annotations`; zero LLM semantic loss) | 65 | `150,997` | `37,750` | `41,358` | **`-30.2%` bytes / `-37.2%` BPE** |
| **C. Model-only + v7 §9.2 `1 KB` description cap** (truncates 18 descriptions > 1 KB) | 65 | `130,803` | `32,701` | `36,411` | **`-39.5%` bytes / `-44.7%` BPE** |
| **D. Compact union** (Model-only + `256 B` desc cap + strip nested property descriptions) | 65 | `45,421` | `11,356` | `15,493` | **`-79.0%` bytes / `-76.5%` BPE** |
| **E. Curated core subset** (16 core screen tools + 5 native tools, full 1 KB desc + param docs) | 21 | `49,055` | `12,264` | `13,705` | **`-77.3%` bytes / `-79.2%` BPE** |

### 5.3 Critical Findings & Phase 1/2 Recommendation

1. **Catch on v7 §9.2 (`description <= 1 KB`)**: **18 of 63** real upstream `cua-driver` tools have descriptions exceeding `1,024 B` (e.g., `start_recording`: `4,321 B`, `get_window_state`: `3,637 B`, `launch_app`: `1,879 B`, `click`: `1,645 B`, `list_apps`: `1,507 B`). The Hub MUST **UTF-8-safely truncate** descriptions to `<= 1,024 B` (reserving room for ` (only: ...)`) rather than rejecting the node's `status` frame.
2. **Immediate zero-cost win for Phase 1/2 (Variant C)**: Simply stripping MCP `outputSchema` (`49,321 B` across 34 tools, ignored by LLM tool-calling APIs) and `annotations`, plus enforcing the `1 KB` description cap, cuts the full 65-tool schema from **`~65.9k` to `~36.4k` BPE tokens** immediately without dropping a single tool or parameter description.
3. **Evaluation of compression vs. on-demand expansion**: Even at `~36.4k` BPE tokens (Variant C), shipping all 60 screen tools on every turn consumes ~28% of a 128k context window (and incurs repeated uncached input token cost whenever the prompt cache misses). **Recommendation**:
   - **Phase 1 / P2 MVP**: Ship **Variant C** (strip `outputSchema`/`annotations` + `1 KB` description cap) as the default, which keeps the full tool surface and exact parameter docs intact while saving 45% vs. verbatim.
   - **Phase 2 fast-follow**: Add a configurable **"curated core + on-demand `cua_more_tools`"** mode (Variant E, **`~13.7k` BPE tokens**) for 128k models and cost-sensitive BYOK users, while keeping full parameter descriptions (preferring Variant E over Variant D so models don't lose parameter semantics on complex tools like `drag` or `hotkey`).

---

## 6. Network & Proxy Behavior on Mac mini M4 (Clash System Proxy + TUN)

### 6.1 Active Host Network Stack Observed (Read-Only Inspection)

Inspected without modifying any system proxy or routing configuration:

- **Environment variables**: `HTTP_PROXY=http://127.0.0.1:7897`, `HTTPS_PROXY=http://127.0.0.1:7897`, `ALL_PROXY=http://127.0.0.1:7897`, `NO_PROXY=localhost,127.0.0.1,::1`.
- **macOS System Configuration (`scutil --proxy`)**: `HTTPEnable=1` (`127.0.0.1:7897`), `HTTPSEnable=1` (`127.0.0.1:7897`), `SOCKSEnable=1` (`127.0.0.1:7897`), `ProxyAutoConfigEnable=0`, `ExceptionsList=[127.0.0.1, 192.168.0.0/16, 10.0.0.0/8, 172.16.0.0/12, localhost, *.local, *.crashlytics.com, <local>]`.
- **Kernel Routing Table (`ifconfig` / `netstat -rn`)**: Clash TUN interface **`utun5` (`198.18.0.1`)** is simultaneously active and routing non-LAN unicast CIDR blocks (`1/8`, `2/7`, `4/6`, `8/5`, `16/4`, `32/3`, `64/2`, `128.0/1`).

### 6.2 Rust Node Proxy Precedence & Live Outbound WSS (TCP 443) Measurements

Implemented in [`spikes/g-net-wss/node/src/proxy.rs`](../../spikes/g-net-wss/node/src/proxy.rs):
1. Bypass if target host matches `NO_PROXY` or macOS `ExceptionsList` (exact host, `*.suffix`, `.suffix`, `<local>`, IPv4 CIDR) → `DirectNoProxy`.
2. `HTTPS_PROXY` (for `wss://`) / `HTTP_PROXY` (for `ws://`) → `ALL_PROXY`.
3. macOS `scutil --proxy` fallback (`HTTPSProxy` → `HTTPProxy` → `SOCKSProxy`) — **critical for signed GUI `.app` bundles** launched without shell env vars.
4. Direct TCP + `rustls` TLS (transparently routed by Clash TUN if TUN mode is enabled).

| Probe Target / Mode | Proxy Resolution Source | Transport Path | Connect + TLS + WS Upgrade | Echo RTT | Result |
| --- | --- | --- | ---: | ---: | --- |
| `wss://hub.example.com/ws/node` (default env) | `env_https_proxy` | `http://127.0.0.1:7897` (HTTP CONNECT) | — | — | Resolved OK |
| `wss://hub.example.com/ws/node` (**env unset**, GUI `.app` simulation) | **`mac_os_scutil_https`** | `http://127.0.0.1:7897` (HTTP CONNECT) | — | — | **Resolved OK** |
| `ws://127.0.0.1:8787/ws/node` (loopback) | `direct_no_proxy` | Direct TCP | — | — | Bypassed OK |
| **Live** `wss://echo.websocket.org` (Auto / Clash HTTP CONNECT) | `env_https_proxy` | HTTP `CONNECT` via `127.0.0.1:7897` → TCP 443 | `1,598 ms` | `372 ms` | **PASS** (`matched_echo: true`) |
| **Live** `wss://echo.websocket.org` (Explicit Clash SOCKS5) | `socks5h://127.0.0.1:7897` | SOCKS5 (`ATYP=DOMAIN`) via `127.0.0.1:7897` → TCP 443 | `1,857 ms` | `469 ms` | **PASS** (`matched_echo: true`) |
| **Live** `wss://echo.websocket.org` (`--direct`, bypassing proxy) | `direct` | Direct TLS over TCP 443 via Clash TUN (`utun5 198.18.0.1`) | `991 ms` | `505 ms` | **PASS** (`matched_echo: true`) |

### 6.3 Remaining Owner-Side Live Verification

- **Custom domain + wake-from-sleep soak**: Because no live Cloudflare custom domain (`hub.<user-domain>`) is deployed in this automated environment, the owner should run a brief soak check after Phase 1 deploy: keep 1–2 nodes connected to `wss://hub.<domain>/ws/node` under Clash (`DOMAIN-SUFFIX,<domain>,PROXY`) across a macOS lid-close/sleep → wake cycle and verify automatic reconnect + `status` re-sync within the backoff window (`<= 10 s`).

---

## 7. Concrete Architecture Recommendations for Phases 1–2

1. **Use DO WebSocket Hibernation + Static Idle Ping (`{"t":"ping"}`)**: Register `setWebSocketAutoResponse('{"t":"ping"}', '{"t":"pong"}')` in `packages/cloud/src/hub-do.ts` and send `Frame::Ping { ts: None }` on the 30s idle timer in `crates/tinybot-node`. Use `Frame::Ping { ts: Some(ms) }` only while calls are in flight (5s timer).
2. **Enforce Dual Screenshot Caps**: Keep the desktop node's `1 MiB` raw image cap pre-base64 (`<= 1,048,576 B`) to respect DO SQLite's `2 MiB` row limit, and add a `<= 1.6 MiB` post-JSON frame safety guard. No WebSocket chunking is needed (Workers WS ceiling is `32 MiB`).
3. **Sanitize Upstream Tool Schemas at Hub Ingest**: Truncate untrusted tool descriptions to `<= 1,024 B` (never reject `status` on long `cua-driver` descriptions), cap tool count at `<= 100`, and strip MCP `outputSchema` + `annotations` before constructing Pi `ToolRegistration` lists (instant 45% token reduction).
4. **Cross-Platform Proxy Support in `crates/tinybot-node`**: Keep the `NO_PROXY`/`ExceptionsList` → env → OS system proxy (`scutil --proxy` on macOS; WinHTTP/Registry on Windows; `gsettings`/env on Linux) → Direct/TUN precedence with HTTP `CONNECT` + `socks5h` tunneling over `rustls`. Add a PAC-URL warning in tray diagnostics if `ProxyAutoConfigEnable == 1` (v1 supports explicit HTTP/HTTPS/SOCKS system proxies and TUN).
5. **Challenge Payload Domain Separation**: In Phase 1 production code, keep `sig(nonce || machine_id || hub_id)` with fixed 32-byte base64url nonces (43 chars) and consider a `\0` delimiter or length prefix between fields in `@tinybot/protocol` / `tinybot-protocol` before locking the v1 wire handshake.
