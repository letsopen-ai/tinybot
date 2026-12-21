# Phase 0 Spike: Gate `G-net` Outbound WSS & Two-Machine Tool Union

Self-contained validation spike for GitHub issue #5 (`[P0-4]`), implementing:

- **`hub/`** — Minimal Cloudflare Worker + SQLite `HubDO` (using DO WebSocket Hibernation API `ctx.acceptWebSocket` + `setWebSocketAutoResponse` + `@tinybots/protocol`):
  - Ed25519 challenge-response (`hello` → `challenge` → `auth` verifying `sig(nonce || machine_id || hub_id)` → `status`)
  - Strict identity binding (`m` checked on every frame; mismatch drops connection with `1008` and logs `security_events`)
  - Tool-list hash deduplication (`tool_sets(hash, tools)`) & `machines.tools_hash`
  - Two-machine union tool assembly (`cua_` prefix, `machine: string` without dynamic `enum`, `(only: ...)` partial annotations, `cua_` + `machine` stripping on forward, shared system-prompt/UI capability derivation)
  - WebSocket payload ceiling probe (`/ws/payload-probe`) and real 63-tool `cua-driver` token measurements
- **`node/`** — Standalone Rust outbound WSS node client reusing `crates/tinybots-protocol`:
  - Ed25519 challenge signing (`ed25519-dalek`), `tools_hash` reporting, downstream `m` validation, local permission check (`rejected_local` + immediate `status`), `call_id` idempotency cache
  - Idle 30s static `{"t":"ping"}` (zero-wakeup DO auto-response) / active 5s heartbeats, 5s missing-heartbeat in-flight abort, exponential reconnect backoff, permanent stop on `revoked`
  - Proxy detection (`HTTPS_PROXY` / `HTTP_PROXY` / `ALL_PROXY` / `NO_PROXY` + macOS `scutil --proxy` fallback) and outbound WSS tunneling over direct TLS, HTTP `CONNECT`, and SOCKS5 (`socks5h`)
- **`fixtures/cua-tools-list.json`** — Real 63-tool `cua-driver` MCP `tools/list` schema snapshot used for deterministic union-schema byte/token measurements.

## Running Locally

### 1. Hub DO (`workerd` + Vitest)

```sh
cd spikes/g-net-wss/hub
pnpm install
pnpm run typecheck
pnpm test
```

### 2. Rust Node Unit, TLS/HTTP CONNECT Proxy & Heartbeat Tests

```sh
cd spikes/g-net-wss/node
cargo test --lib --test node_unit_and_tls -- --nocapture
```

### 3. End-to-End Two-Node Rust ↔ Real `workerd` Hub DO (`wrangler dev`)

```sh
cd spikes/g-net-wss/node
cargo test --test e2e_workerd_hub -- --nocapture --test-threads=1
```

### 4. Live Proxy Inspection & Outbound WSS Probe

```sh
cd spikes/g-net-wss/node
cargo run -- probe-proxy wss://hub.example.com/ws/node
cargo run -- probe-wss wss://echo.websocket.org
cargo run -- probe-wss wss://echo.websocket.org --direct
```

See [docs/validation/g-net-wss-report.md](../../docs/validation/g-net-wss-report.md) for all measured results, billing math, and Phase 1/2 engineering recommendations.
