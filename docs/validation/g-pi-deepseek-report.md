# Phase 0 Validation Report: Gate `G-pi` & DeepSeek 4.1 Flash 1214 Three-Route Matrix

- **Issue:** `letsopen-ai/tinybot#3` (`[P0-2] Gate G-pi & DeepSeek 4.1 Flash 1214 three-route test matrix`)
- **Date:** 2026-12-18 (Asia/Shanghai)
- **Host:** Apple Mac mini M4 (macOS, `darwin-arm64`), Node `v26.14.0`, pnpm `10.33.0`, `workerd` via `@cloudflare/vitest-plugin@1.13.0` (`compatibility_date: "2026-12-01"`)
- **Spike code:** `spikes/g-pi-deepseek/pi-spike/` and `spikes/g-pi-deepseek/deepseek-matrix/`

---

## Executive Summary

| Workstream | Verdict | Summary |
| --- | --- | --- |
| **Package & License Verification (v7 §10)** | **PASS** | Official Cloudflare Agents SDK is unscoped `agents@0.37.1` (**MIT**); Pi Durable is `@earendil-works/pi-durable@1.10.0` (**MIT**). All direct and transitive runtime dependencies are permissive (MIT / Apache-2.0 / BSD-3-Clause) and compatible with tinyBot's MIT license. |
| **Part A — Gate `G-pi` (`agents` + `pi-durable`)** | **PASS (10/10)** | Every v7 §12 `G-pi` criterion and the 15 Dec multi-session addendum passed inside a real `workerd` SQLite Durable Object (`BotDO`), including real Miniflare DO eviction (`evictDurableObject`) during approval waits and long-running async node jobs, and 4× 1 MiB base64 screenshots well below the 128 MB DO memory limit. No `pi-ai` fallback rewrite is needed. |
| **Part B — DeepSeek 4.1 Flash 1214 Harness** | **HARNESS PASS (7/7) · LIVE ROUTES SKIPPED** | The three-route benchmark runner (`run-matrix.ts`) passed 7/7 unit + local mock HTTP server tests (30/30 mock probes across Routes A, B, and C + error `7003` capture + `@json-render/core@0.24.0` Bot DO security validation). Live calls to Routes A, B, and C were skipped because no provider API keys / active Wrangler auth are present in this environment. |

---

## 1. Package Names, Versions, and License Audit (Resolving v7 §10 `[Needs verification]`)

Verified against both the npm registry metadata and the upstream GitHub `LICENSE` files on 2026-12-18:

| Package | Resolved Version | License (npm) | Upstream GitHub `LICENSE` | Notes |
| --- | --- | --- | --- | --- |
| `agents` | `0.37.1` | **MIT** | `cloudflare/agents` (`LICENSE`: **MIT**) | **Official Cloudflare Agents SDK.** Exports `agents/lifecycle`, `agents/harness/pi` (`PiHarness`), and `agents/models/pi-ai` (`createAI`). Note: `@cloudflare/agents@0.0.16` (ISC) is an unrelated/legacy package — do **not** install `@cloudflare/agents`. |
| `@earendil-works/pi-durable` | `1.10.0` | **MIT** | `earendil-works/pi` (`LICENSE`: **MIT**) | **Official Pi Durable package.** Unscoped `pi-durable` returns `404 Not Found` on npm. |
| `@earendil-works/pi-ai` | `1.10.0` | **MIT** | `earendil-works/pi` (`LICENSE`: **MIT**) | Peer/direct dependency of `agents` & `pi-durable`. |
| `@earendil-works/pi-schema` | `1.10.0` | **MIT** | `earendil-works/pi` (`LICENSE`: **MIT**) | JSON Schema builders & validators used by `pi-durable`. |
| `@earendil-works/chord` | `1.10.0` | **MIT** | `earendil-works/pi` (`LICENSE`: **MIT**) | Context/watch/SQLite primitives for `pi-durable`. |
| `@earendil-works/pi-telemetry` | `1.10.0` | **MIT** | `earendil-works/pi` (`LICENSE`: **MIT**) | Telemetry schema & context. |
| `@earendil-works/pi-codemode` | `1.10.0` | **MIT** | `earendil-works/pi` (`LICENSE`: **MIT**) | Transitive dep of `pi-durable` (unused unless enabled). |
| `@earendil-works/pi-images` | `0.1.1` | **MIT** | `earendil-works/pi` (`LICENSE`: **MIT**) | Transitive dep of `pi-durable`. |
| `@silvia-odwyer/photon` | `0.3.3` | **Apache-2.0** | Transitive dep of `pi-durable` | Image processing dependency; include in `THIRD_PARTY_NOTICES`. |
| `diff` | `8.0.4` | **BSD-3-Clause** | Transitive dep of `pi-durable` | Text diff dependency; include in `THIRD_PARTY_NOTICES`. |
| `@json-render/core` | `0.24.0` | **Apache-2.0** | Vercel Labs `json-render` | Used in Part B for reply UI spec parsing/validation. |

**Conclusion for v7 §10:** Both `agents` and `@earendil-works/pi-durable` are **MIT-licensed** and safe to adopt and pin in tinyBot (`agents@0.37.1`, `@earendil-works/pi-durable@1.10.0`).

---

## 2. Part A — Gate `G-pi` Verification Results

All tests ran in real `workerd` with SQLite-backed Durable Objects (`new_sqlite_classes: ["BotDO"]`), `Lifecycle.install(this).use(this.pi)`, and `@earendil-works/pi-ai`'s `fauxProvider` so the suite executes deterministically with zero external network calls.

### Gate `G-pi` Criterion Matrix

| # | Gate `G-pi` Requirement | Status | Test Case & Concrete Evidence |
| --- | --- | --- | --- |
| 1 | **Broker-only tool surface** (no Workspace, no Container, no shell `env`) | **PASS** | `test/g-pi.test.ts` Test 1: `createRegistry()` starts empty (`RegistryState([])`); omitting `HarnessOptions.env` guarantees `api.env === undefined`. `getCurrentTools(ctx.messages)` confirmed the model saw **only** `[cua_screenshot, cua_click, fs_read, memory_save]`. A hallucinated `bash` tool call failed closed with `isError: true` (`Tool bash is not available`). |
| 2 | **Dynamic `ToolRegistration` per run before loop start** | **PASS** *(see caveat)* | `test/g-pi.test.ts` Test 2 & Test 2b: `registry.install(defineExtension({ name: "hub-broker", tools }))` hot-replaces the extension in place (`registry.js#L57-L63`) with zero `Harness` reopen. Run 1 offered 2 tools → Run 2 expanded to 4 tools (`+run_exec`, `+agent_codex`) → Run 3 removed `cua_screenshot` and rejected a subsequent `cua_screenshot` call as `tool_unavailable`. Test 2b further verified per-session `agent.modelTools` filtering without mutating the shared registry. |
| 3a | **Mid-call DO eviction on `replay: "unsafe"` tool** (no duplicate execution; stable `tool_call_id`) | **PASS** | `test/g-pi.test.ts` Test 3a: Verified `pi_tasks` in DO SQLite recorded `{ status: "running", checkpoint: { phase: "execute", replay: "unsafe" } }` before `tool.execute()`. After simulated mid-call eviction (`pi.dispose()`) and real DO alarm wake (`runDurableObjectAlarm`), `ToolTask.phases.execute` (`tool.js#L149-L183`) **did NOT re-run `execute()`** (`broker_audit` dispatch count = **strictly 1**) and returned an `isError: true` `interrupted` toolResult carrying the exact same `tool_call_id` (`call_unsafe_click_1`). |
| 3b | **Mid-call DO eviction on `replay: "safe"` tool** (automatic replay; stable `tool_call_id`) | **PASS** | `test/g-pi.test.ts` Test 3b: After mid-call eviction and alarm wake, `cua_screenshot` (`replay: "safe"`) re-executed automatically with the exact same `tool_call_id` (`call_safe_shot_1`) and recovered cleanly. |
| 3c | **DO eviction during approval wait** (hibernation + signal wake + no duplicate execution) | **PASS** | `test/g-pi.test.ts` Test 3c: `cua_click` parked via `ToolPark` (`{ kind: "sleep", signals: [ApprovalSignal.key(callId)] }`). Verified `pi.wake().active === false` (DO can hibernate with zero active timer/billing). Executed **real Miniflare DO eviction (`evictDurableObject`)**, confirmed a brand-new `BotDO` JS instance was constructed (`instanceIdAfter !== instanceIdBefore`), delivered `ApprovalSignal` via `bot.pi.signal(...)`, ran DO alarm wake, and confirmed `cua_click` executed **strictly once** with identical `tool_call_id` (`call_approval_1`). |
| 3d | **DO eviction during long-running async node job** (`agent_codex`, v7 §5.3) | **PASS** | `test/g-pi.test.ts` Test 3d: Dispatched `agent_codex` once, parked on `AsyncJobSignal`, ran real `evictDurableObject(stub)`, delivered `AsyncJobSignal` to reconstructed `BotDO`, woke via alarm, and verified single dispatch (`async_dispatched` → `async_completed`) with identical `tool_call_id` (`call_codex_long_1`). |
| 4 | **Run cancellation** | **PASS** | `test/g-pi.test.ts` Test 4: `bot.pi.abort()` aborted a parked run, invoked `tool.cancel()` (recorded in `broker_audit` so Bot DO can send `cancel` to Hub → node), withdrew queued `followUp` submissions (`status: "unanswered"`, `reason: "aborted"`), returned `busy() === false`, and immediately accepted a fresh prompt. |
| 5 | **Multi-session transcript isolation inside one Bot DO** (15 Dec addendum) | **PASS** | `test/g-pi.test.ts` Test 5: Root session `"1"` and two created sessions (`sessions.create()`) ran independent prompts inside one `BotDO`. Transcripts remained 100% isolated (`sessions.list()` tracked all 3), and `sessionA.reset()` left `sessionB` and root untouched. |
| 6 | **Memory headroom with 1 MiB base64 screenshots** (< 128 MB DO limit & DO SQLite row limit) | **PASS** *(see 2 MiB SQLite note)* | `test/g-pi.test.ts` Test 6: Executed 4 consecutive 1 MiB raw PNG screenshots (1,398,104 base64 chars each = ~5.33 MiB total base64 in one run, matching v7 §14 "1 MiB per frame, ≤ 4 in flight"). All 4 persisted cleanly in DO SQLite `pi_entries` and reached the final model turn intact in 93 ms with zero OOM or memory-limit resets. |

### Key Engineering Findings & Caveats for Phase 1

1. **Multi-session dynamic tool caveat (`tool.js#L130-L136`):**
   - `Registry` is shared across all sessions in a `BotDO`. When a parked tool wakes, `ToolTask.phases.parked` re-resolves the tool from the current `Registry` snapshot; if another session's `registry.install(...)` removed that tool while it was parked, the parked call fails with `tool_unavailable` and cannot even run `cancel()`.
   - **Recommended Phase 1 pattern:** Keep the bot's union tool set installed in `Registry` (only removing tools when a machine's `settings.toml` actually withdraws them, which should fail any stale call anyway), and use per-session `agent.modelTools` (verified in Test 2b) when restricting tools for an individual session or run.
2. **Hard SQLite row-size math for screenshots (v7 §6.5 & §14):**
   - Each 1 MiB (`1,048,576` B) raw screenshot expands to `1,398,104` base64 characters (~`1.40 MiB` serialized JSON row in `pi_entries`), leaving ~`698 KB` headroom below Cloudflare DO SQLite's **2 MiB per-row limit**.
   - A 1.5 MiB raw screenshot (~`2.0 MiB` base64 + JSON envelope) would breach DO SQLite's 2 MiB row limit. Therefore, the desktop node's v7 §6.5 rule (**downsample to ≤ 1600 px long edge and strictly ≤ 1 MiB raw, returning `too_large` above 1 MiB**) is a hard storage invariant, not merely a memory optimization.
3. **Long-running `agent_codex` / `agent_claude` & approval waits (resolves v7 §5.3 `[Needs verification]`):**
   - Never hold an open `fetch`/RPC promise inside `tool.execute()` across a multi-minute approval wait or local CLI run. Instead, dispatch idempotently to Hub (keyed by `call_id = run_id:tool_call_id`), immediately return a `ToolPark` (`{ kind: "sleep", checkpoint, signals }`), let the Bot DO hibernate at $0 duration cost, and wake it via `PiHarness.signal()` when Hub delivers the approval or node result.
4. **Built-in DO alarm memory-limit circuit breaker:**
   - `Lifecycle.install(this)` (`agents@0.37.1`) wraps DO alarm wake with `maxAlarmMemoryLimitStrikes` (default 3), preventing infinite crash-restart loops if an unexpected payload triggers a 128 MB DO memory reset.
5. **Comparison vs. minimal `pi-ai` loop fallback (v7 §12):**
   - Gate `G-pi` **passed completely without any upstream patch or blocker**. Writing a custom loop on `@earendil-works/pi-ai` would require re-implementing SQLite transcript/task migrations, `replay: safe|unsafe` intent checkpoints, durable signal parking, DO alarm wake scheduling, and multi-session isolation—all of which `agents@0.37.1` + `@earendil-works/pi-durable@1.10.0` already provide and passed under real `workerd` eviction tests. **Recommendation: keep `agents` + `@earendil-works/pi-durable`, pin exact versions, and re-run `pi-spike` in CI before any upgrade.**

---

## 3. Part B — DeepSeek 4.1 Flash 1214 Three-Route Benchmark Matrix

### Environment & Live Execution Status

A non-destructive check of environment variables and `wrangler whoami` on 2026-12-18 showed:
- `DEEPSEEK_API_KEY`: not set
- `CLOUDFLARE_ACCOUNT_ID`, `CLOUDFLARE_GATEWAY_ID`, `CLOUDFLARE_API_TOKEN`, `CF_AIG_TOKEN`: not set
- `wrangler whoami`: expired auth token in non-interactive environment

Per Phase 0 rigor, **no live latency or accuracy numbers were fabricated**. All three live routes are marked `SKIPPED (missing credentials)`, while the full benchmark harness was verified end-to-end against a local mock HTTP server (`7/7` tests passing, `30/30` mock probe runs).

### Three-Route Matrix Table

| Metric / Probe | Route A: Custom API → `api.deepseek.com` (`deepseek-flash`) | Route B: AI Gateway → Workers AI (`@cf/deepseek-ai/deepseek-v4.1-flash-1214`) | Route C: AI Gateway → DeepSeek BYOK (`deepseek/deepseek-flash`, `default` alias) |
| --- | --- | --- | --- |
| **Thinking-off wire param** | `thinking: { type: "disabled" }` | `reasoning_effort: "none"` *(sending `thinking` risks CF `7003`)* | `thinking: { type: "disabled" }` *(compat or provider-native `/deepseek`)* |
| **Harness mock verification** | **PASS (10/10)** | **PASS (10/10)** + `7003` capture verified | **PASS (10/10)** |
| **Live: Thinking disabled** | `SKIPPED (no DEEPSEEK_API_KEY)` | `SKIPPED (no CF creds)` | `SKIPPED (no CF creds)` |
| **Live: Vision (PNG screenshot)** | `SKIPPED (no DEEPSEEK_API_KEY)` | `SKIPPED (no CF creds)` | `SKIPPED (no CF creds)` |
| **Live: Native `tool_calls` + `parallel_tool_calls: false`** | `SKIPPED (no DEEPSEEK_API_KEY)` | `SKIPPED (no CF creds)` | `SKIPPED (no CF creds)` |
| **Live: Streaming (SSE + TTFT)** | `SKIPPED (no DEEPSEEK_API_KEY)` | `SKIPPED (no CF creds)` | `SKIPPED (no CF creds)` |
| **Live: `json-render` alongside tools** | `SKIPPED (no DEEPSEEK_API_KEY)` | `SKIPPED (no CF creds)` | `SKIPPED (no CF creds)` |
| **Live: Served model version** | `SKIPPED` *(alias may drift from 1214)* | `SKIPPED` *(pinned `1214`, ZDR)* | `SKIPPED` *(alias may drift from 1214)* |
| **Live: Median / p95 latency (peak vs off-peak Shanghai)** | `SKIPPED` | `SKIPPED` | `SKIPPED` |

### Static SDK Inspection Findings (`agents@0.37.1` & `@earendil-works/pi-ai@1.10.0`)

Inspecting the actual published model catalogs in `agents@0.37.1` (`dist/models/pi-ai/index.js`) and `@earendil-works/pi-ai@1.10.0` (`dist/providers/data/*.json`) uncovered three concrete facts directly impacting Phase 1 implementation and Chen's open `@cf/...` Gateway ID decision:

1. **Built-in `deepseek` catalog (`deepseek.json`):**
   - Already defines `deepseek-flash` (`baseUrl: "https://api.deepseek.com"`, `input: ["text", "image"]`, `contextWindow: 1_000_000`, `maxTokens: 384_000`, `cost: { input: 0.3, output: 1.2, cacheRead: 0.006 }`, `compat: { thinkingFormat: "deepseek", requiresReasoningContentOnAssistantMessages: true, supportsStrictMode: true, maxTokensField: "max_tokens" }`).
2. **Workers AI catalog lag (`cloudflare-workers-ai.json`) — safe to override:**
   - `@earendil-works/pi-ai@1.10.0` currently ships `@cf/deepseek-ai/deepseek-v4.1-flash-1017` (previous snapshot) rather than the newly released `@cf/deepseek-ai/deepseek-v4.1-flash-1214`.
   - However, `agents/models/pi-ai`'s `createAI({ binding: env.AI, id })` natively accepts **any** `@cf/...` string on the `env.AI.run` path with explicit metadata overrides (`input: ["text", "image"]`, `reasoning: true`, `contextWindow: 1_048_576`) and automatically maps `reasoning_effort` for Workers AI (`applyReasoning()`, `dist/models/pi-ai/index.js#L1049-L1052`).
3. **Route C (`deepseek/deepseek-flash`) is NOT in `pi-ai`'s `cloudflare-ai-gateway.json`:**
   - `cloudflare-ai-gateway.json` only lists OpenAI, Anthropic, and `workers-ai/@cf/...` models—**no `deepseek/*` entries**.
   - Calling `createAI(...)("deepseek/deepseek-flash")` throws a `TypeError` (`dist/models/pi-ai/index.js#L218-L219`). To route DeepSeek BYOK through AI Gateway in `agents/models/pi-ai`, tinyBot must pass the `deepseek` `Model` object (`ai(deepseekFlashModel)`) so `agents/models/pi-ai` dispatches via the binding's `fetch` to AI Gateway's provider-native `/deepseek` path (or call Gateway `/compat/chat/completions` directly).

### One-Line Command for Owner to Collect Live Three-Route Measurements

Run both inside Shanghai peak hours (`Mon–Fri 09:00–12:00 / 14:00–18:00 Asia/Shanghai`) and off-peak hours:

```sh
DEEPSEEK_API_KEY="..." CLOUDFLARE_ACCOUNT_ID="..." CLOUDFLARE_GATEWAY_ID="..." CLOUDFLARE_API_TOKEN="..." pnpm --dir spikes/g-pi-deepseek/deepseek-matrix bench -- --iterations=3 --out=results/live-matrix.jsonl
```

To test Route C via AI Gateway's provider-native `/deepseek` path if `/compat` rejects `thinking` or images, add `CLOUDFLARE_ROUTE_C_MODE=provider-native`.

---

## 4. Recommendations for Phase 0 Decisions

1. **Gate `G-pi` Verdict: PASS — Proceed to Phase 1 Bot DO implementation** using pinned `agents@0.37.1` + `@earendil-works/pi-durable@1.10.0` (`MIT` license confirmed).
   - Mount `PiHarness` via `Lifecycle.install(this).use(this.pi)` with zero `ExecutionEnv` / Workspace / Container.
   - Use `ToolPark` (`kind: "sleep"`, `signals`) + `PiHarness.signal()` for every approval wait and long-running local CLI call (`agent_codex`, `agent_claude`).
   - Enforce the desktop node's ≤ 1 MiB raw screenshot cap strictly so `pi_entries` rows stay under DO SQLite's 2 MiB row limit.
2. **Open Decision (`@cf/...` Gateway IDs — SkyDive v3 §9 #1): RECOMMEND ALLOWING `@cf/...` IDs alongside `provider/model`.**
   - `agents/models/pi-ai` (`createAI`) treats `@cf/...` as a first-class Workers AI model ID on `env.AI.run(..., { gateway: { id } })`, whereas `deepseek/deepseek-flash` is missing from both Cloudflare's third-party Unified Billing list and `pi-ai`'s `cloudflare-ai-gateway` catalog. Allowing `@cf/...` lets owners run pinned `@cf/deepseek-ai/deepseek-v4.1-flash-1214` with Zero Data Retention and no DeepSeek account/BYOK setup, while keeping Route C (BYOK via provider-native `ai(deepseekFlashModel)`) and Route A (Custom API) available for owners who want DeepSeek's 50% off-peak discount.
3. **Next Step before locking the default DeepSeek route:** Execute the one-line live benchmark command above with real credentials (peak + off-peak) and append the measured JSONL summary here to verify live vision, `tool_calls`, `parallel_tool_calls: false`, streaming, and `json-render` compliance on all three routes.

---

## 5. Exact Local Verification Output (Mac mini M4, 2026-12-18)

### Part A — `spikes/g-pi-deepseek/pi-spike` (`pnpm typecheck && pnpm test`)

```text
> tinybot-spike-g-pi@0.0.1 typecheck
> tsc --noEmit

> tinybot-spike-g-pi@0.0.1 test
> vitest run

 RUN  v4.1.12

 ✓ test/g-pi.test.ts (10 tests) 367ms
   ✓ Gate G-pi: Cloudflare agents + @earendil-works/pi-durable inside BotDO (10)
     ✓ 1. Broker-only surface: model sees ONLY broker stubs (no Workspace, Container, or shell) and unoffered tools fail closed 42ms
     ✓ 2. Dynamic ToolRegistration per run: hot-updating tools via registry.install() before each run without reopening Harness 27ms
     ✓ 2b. Per-session modelTools scoping isolates offered tools without mutating shared Registry under a parked sibling session 33ms
     ✓ 3a. Eviction during in-flight replay: 'unsafe' tool call NEVER executes twice and preserves tool_call_id 28ms
     ✓ 3b. Eviction during in-flight replay: 'safe' tool call automatically replays with identical tool_call_id 23ms
     ✓ 3c. REAL DO eviction (evictDurableObject) during approval wait: hibernates cleanly, reconstructs fresh BotDO, resumes on ApprovalSignal, executes ONCE 34ms
     ✓ 3d. REAL DO eviction (evictDurableObject) during long-running async node job (agent_codex): dispatches ONCE, resumes on AsyncJobSignal 43ms
     ✓ 4. Run cancellation: session.abort() invokes tool.cancel(), withdraws queued follow-ups, and leaves session reusable 28ms
     ✓ 5. Multi-session transcript isolation inside a single Bot DO (15 Dec addendum) 15ms
     ✓ 6. Memory headroom: 4x 1 MiB raw (~1.33 MiB base64 each) screenshots stay cleanly under DO SQLite 2 MiB row limit and 128 MB DO memory limit 93ms

 Test Files  1 passed (1)
      Tests  10 passed (10)
```

### Part B — `spikes/g-pi-deepseek/deepseek-matrix` (`pnpm typecheck && pnpm test && pnpm bench -- --dry-run`)

```text
> tinybot-spike-deepseek-matrix@0.0.1 typecheck
> tsc --noEmit

> tinybot-spike-deepseek-matrix@0.0.1 test
> vitest run

 RUN  v4.1.12

 ✓ test/matrix.test.ts (7 tests) 46ms
   ✓ DeepSeek 4.1 Flash 1214 three-route benchmark harness (7)
     ✓ classifies Shanghai peak vs off-peak windows accurately 14ms
     ✓ computes median and p95 latency stats accurately 0ms
     ✓ validates tinyBot json-render specs and rejects forbidden constructs (watch, onSuccess, reserved authority labels, multi-fence) 1ms
     ✓ generates a real valid PNG header for vision probes 1ms
     ✓ skips all routes cleanly when no credentials are set and never fabricates results 1ms
     ✓ runs all 5 probes across Routes A, B, and C against local mock HTTP server, logs JSONL, and never leaks secrets 26ms
     ✓ captures Cloudflare error 7003 cleanly when an unsupported parameter is sent to Route B 1ms

 Test Files  1 passed (1)
      Tests  7 passed (7)
```
