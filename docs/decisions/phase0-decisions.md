# Phase 0 decisions

**Locked 18 December 2026 (Asia/Shanghai).** Authorized by the owner in issue #7 after the Phase 0 validation reports were reviewed. These decisions settle the four high-impact open decision groups carried in [open questions](open-questions.md). They do not edit the locked [design v7](../design/v7/design-v7.md), [PRD](../design/prd.md), or [16 December addendum](../design/addendum-2026-12-16.md); where an addendum recommendation is adopted below, this record is the acceptance of that recommendation.

All four decision groups are **ADOPTED**. Secondary items that were not part of these four groups remain open in [open questions](open-questions.md).

## Decision summary

| Group | Phase | Status | Locked outcome |
| --- | --- | --- | --- |
| [1. Interactive reply and control authority](#1-interactive-reply-and-control-authority-phase-1) | Phase 1 | **ADOPTED** | Authority controls render only from Bot DO and Hub DO events; the `json-render` catalog is presentational only and enforced in the Bot DO with prose fallback. |
| [2. Desktop window, UI shell details, and platform order](#2-desktop-window-ui-shell-details-and-platform-order-phase-2) | Phase 2 | **ADOPTED** | Tray-only Tauri v2 `2.13.x` single-process node launches the owner’s live tinybots URL; direct Rust `cua-driver` host with hardened environment; React Aria `Sheet`; 4 icons + `+N`; macOS, then Windows, then Linux preview. |
| [3. Model connections and wire defaults](#3-model-connections-and-wire-defaults-phase-0-and-phase-1) | Phase 0 and Phase 1 | **ADOPTED** | Allow `@cf/...` IDs; reserve the ChatGPT legacy token for OpenAI; keep the 1 MiB pre-base64 / 1.6 MiB post-JSON screenshot caps; use static idle pings and schema trimming; harden the local Codex template and warn about its read-side scope. |
| [4. SkyDive v3 scope for v1](#4-skydive-v3-scope-for-v1) | Phase 2 | **ADOPTED** | Ship v7, the 16 December addendum, and these Phase 0 locks first; stage SkyDive v3 Phase 1 proposals for immediate post-v1; keep Live Mode in research. |

## Phase 0 evidence used

These decisions cite the four Phase 0 empirical reports in this repository:

- [`G-pi` and DeepSeek 4.1 Flash 1214 report](../validation/g-pi-deepseek-report.md) — package and license audit, Gate `G-pi` real-`workerd` results, DO SQLite row math, and the DeepSeek three-route harness findings.
- [`G-cua` macOS report](../validation/g-cua-macos-report.md) — embedded `cua-driver` architecture, telemetry and update-check capture, direct Rust host comparison, and macOS packaging notes.
- [`G-net` WSS report](../validation/g-net-wss-report.md) — outbound WSS, WebSocket size ceiling, DO Hibernation auto-response, proxy detection, and two-machine tool-union measurements.
- [`G-agent` local CLI report](../validation/g-agent-cli-report.md) — fixed `codex exec` and `claude -p` templates, live confinement matrix, and subscription terms notes.

All four gate verdicts were PASS with the specific residual owner-side items listed in [open questions](open-questions.md#still-open).

## 1. Interactive reply and control authority (Phase 1)

**Status: ADOPTED.**

- **Authority rule.** Approvals, Pause/Stop, Undo/Restore, blocked-send notices, task cards, and receipts are rendered strictly from Bot DO and Hub DO events. The model never generates these controls or records.
- **Presentational `json-render` catalog.** Limit the catalog to presentational content only. In the Bot DO, reject `watch`, `onSuccess`, `onError` action chains, and every action except `REPLY_ACTION`. Validate clicks against the stored reply and treat them as user messages. If interactive rendering or validation fails, fall back cleanly to prose.
- **Phase 2 amendment: allowlisted `ConnectorSecret` setup card.** The catalog may additionally include one strictly typed, allowlisted component, `ConnectorSecret`, with exactly one prop: `provider`, a strict enum from the compile-time `MCP_SETUP_PROVIDERS` catalog (currently only `"github"`). It renders a masked token field that writes **browser → Hub** through the existing owner-authenticated connector API. The destination, host, auth type and least-privilege guidance come only from the compile-time catalog, never from model-authored props or prose. The secret never enters the reply spec, `REPLY_ACTION`, chat transcript, WebSocket stream, model context, tool arguments, store state, console logs or error strings; it stays in local component state, clears on save/unmount, and only a non-secret receipt returns to the UI. Existing connectors require explicit overwrite confirmation before a token is replaced, and connector writes keep tool approvals at the default Ask. Generic or free-form secret forms remain forbidden in model-authored replies; the only way to ask for any other secret is a Hub-created request shown on the trusted `SecretCard` (Phase 3 amendment below). Also forbidden on `ConnectorSecret` are arbitrary URLs, connector IDs, field names, headers, `state`/`$state`, `on` bindings, and silent token overwrites.
- **Phase 3 amendment (2026-12-25): generic secrets through Hub-created requests only.** A bot may call the `request_secret` tool. The Hub validates it, stores the request and emits `secret.requested`; the web app draws `SecretCard` outside the bot's bubble, strictly from that record. Nothing in a reply can create or change this card.
  - **Turn.** The tool returns `{ requestId, status: "pending" }` at once and never holds the turn. After a save, the Bot DO starts at most one follow-up turn, and only if the asking turn ended normally, the chat is idle, a run slot is free and the owner has not written since. Otherwise a non-secret note joins the next turn. Requests from routines stay pending and never continue on their own.
  - **Destination.** HTTPS only; no URL credentials, localhost or private networks. Built-in templates have a fixed address. Any other address is labelled "Suggested by the bot — not verified", and the Hub refuses the save until the owner sends its exact hostname. A key that looks like another provider's needs the same confirmation. It is a warning, not a block, because gateways and proxies legitimately take other providers' keys.
  - **Immutable origin.** Ciphertext is bound to its row, origin and key version (AES-GCM associated data). A stored secret is never sent to a new origin: moving a connector or custom model endpoint needs a new secret.
  - **Transport.** The value goes browser → Hub in one authenticated HTTPS request, never over a WebSocket. Events, notes, logs, exports, errors and model context carry only `{ requestId, targetLabel, targetOrigin, status, testedOk }`-style facts: no value, no last digits.
  - **Scope.** A new connector is enabled only for the bot that asked, with its tools at Ask. The owner shares it in Settings → Secrets. A saved model key does not change any bot's model.
  - **Not included.** There is no bare vault and no secrets for computers. Only a connector or model provider can use a saved secret; keys for arbitrary HTTP APIs wait for an `http_request` tool.

**Rationale.** Model output is untrusted input. Letting a reply generate approval prompts, stop controls, receipts, or task state would let prompt-injected content spoof the authority surface the owner relies on. Keeping authority controls tied to durable Bot DO and Hub DO state preserves a single auditable source of truth, while the Bot DO-side catalog and click revalidation prevent a model or client from invoking unintended actions. Prose fallback keeps the task usable without weakening the boundary. The Phase 2 amendment keeps that authority rule: a model reply still cannot approve, act, or receive a secret. It can only name an allowlisted provider on a typed setup card whose destination and field labels are compile-time constants, so a prompt-injected reply has no way to choose a host, ask for a generic secret, or observe the value the owner types.

**Phase 0 citations.** The authority rule and Bot DO validation pattern are the recommendations in [addendum, “Open recommendations (not decisions)”](../design/addendum-2026-12-16.md#open-recommendations-not-decisions), now accepted here. The `@json-render/core@0.24.0` package used for reply-spec parsing and validation is audited as Apache-2.0 in [G-pi report, §1 “Package Names, Versions, and License Audit”](../validation/g-pi-deepseek-report.md). The harness matrix exercises `json-render` alongside tools in [G-pi report, §3 “Part B — DeepSeek 4.1 Flash 1214 Three-Route Benchmark Matrix”](../validation/g-pi-deepseek-report.md), and its security test validates reply specs while rejecting `watch`, `onSuccess`, reserved authority labels, and multi-fence replies in [G-pi report, §5 “Part B — `deepseek-matrix`”](../validation/g-pi-deepseek-report.md).

## 2. Desktop window, UI shell details, and platform order (Phase 2)

**Status: ADOPTED.**

- **Desktop v1 window and tray.** Use a **tray-only** Tauri v2 (`2.13.x`) single-process node. The tray’s **Open tinybots** action launches the owner’s live tinybots URL in the browser or installed PWA. Do not bundle a chat UI in the desktop app and do not ship a desktop chat window in v1.
- **Driver host and launch environment.** Implement the `cua-driver` host directly in Rust. Do not use `cua-driver-sdk::EmbeddedCuaDriverHost` and do not add Tauri’s shell plugin. Launch the driver with `CUA_DRIVER_RS_UPDATE_CHECK=0` alongside `DO_NOT_TRACK=1` and `CUA_DRIVER_RS_TELEMETRY_ENABLED=0`.
- **Mobile bottom sheet.** Use React Aria’s own `Sheet`, not Vaul and not Base UI.
- **Computer icon row.** Cap the row at **4 icons + `+N`** overflow, matching the prototype.
- **Platform delivery order.** **macOS first**, **Windows second**, **Linux in preview**.

**Rationale.** A tray-only single-process node keeps v1’s desktop surface small and avoids synchronizing a bundled chat client with the Worker. Launching the owner’s live URL also follows the addendum’s pairing-time URL model, and one process matches Chen’s 16 December process-boundary decision. Direct Rust hosting avoids `EmbeddedCuaDriverHost`’s environment allowlist gaps and its omitted `--no-automation-prompts`; without `CUA_DRIVER_RS_UPDATE_CHECK=0`, `cua-driver` still makes outbound requests even when telemetry is disabled. React Aria’s `Sheet` keeps the mobile picker on the chosen React Aria base, and the 4 + `+N` cap settles the prototype detail Chen left unspecified. Platform order reflects where the Phase 0 empirical work was done and puts Linux behind the two primary desktop targets.

**Phase 0 citations.** `CUA_DRIVER_RS_UPDATE_CHECK=0` is mandatory to reach zero outbound connections (control run reached `cua.ai`, `api.github.com`, and `github.com`; hardened environment produced zero proxy hits and empty `lsof`) in [G-cua report, §1 finding 1](../validation/g-cua-macos-report.md) and [G-cua report, §4.2 “Environment Variables, Telemetry, and Update Check”](../validation/g-cua-macos-report.md). The gaps in `EmbeddedCuaDriverHost` (rejects `DO_NOT_TRACK`, empty MCP child environment, no `--no-automation-prompts`, full upstream dependency tree) are documented in [G-cua report, §1 finding 2](../validation/g-cua-macos-report.md) and [G-cua report, §4.1 “`EmbeddedCuaDriverHost` Rust API vs Direct Rust Spawn”](../validation/g-cua-macos-report.md); the single-process Tauri `2.13.x` layout and direct `tokio::process::Command` host are in [G-cua report, §5 items 1–2](../validation/g-cua-macos-report.md). The React Aria `Sheet` comparison, tray **Open tinybots** option, live-URL loading, and Tauri v2 `2.13.x` pin are the round 6 recommendations in [addendum, “Open recommendations (not decisions)”](../design/addendum-2026-12-16.md#open-recommendations-not-decisions). The 4 + `+N` cap and platform order resolve items listed in [addendum, “Implementation choices awaiting confirmation”](../design/addendum-2026-12-16.md#implementation-choices-awaiting-confirmation) and [addendum, “Open questions for Chen”](../design/addendum-2026-12-16.md#open-questions-for-chen). Cross-platform sandbox re-verification for Windows and Linux remains a Phase 2 implementation task per [G-agent report, §4](../validation/g-agent-cli-report.md).

## 3. Model connections and wire defaults (Phase 0 and Phase 1)

**Status: ADOPTED.**

- **Gateway model IDs.** Allow `@cf/...` model IDs alongside `provider/model` in Cloudflare AI Gateway settings.
- **ChatGPT legacy token scope.** Reserve the ChatGPT legacy subscription token for OpenAI models only, as a separate fallback.
- **Screenshot size caps.** Keep the screenshot downsampler cap at `<= 1 MiB` pre-base64 raw bytes plus a `<= 1.6 MiB` post-JSON frame guard.
- **Idle heartbeats and tool-union schema.** Idle 30-second heartbeats MUST send static `{"t":"ping"}` with no `ts` so DO Hibernation `setWebSocketAutoResponse` can answer them with zero wakeups. Hub union assembly strips `outputSchema` and `annotations` and truncates tool descriptions to `<= 1 KiB`.
- **Codex local CLI template and warning.** The Codex template must pass `-c 'approval_policy="never"'`, `-c 'sandbox_workspace_write.exclude_slash_tmp=true'`, `-c 'sandbox_workspace_write.exclude_tmpdir_env_var=true'`, and `--ignore-user-config --ignore-rules`. The tray UI must warn users that Codex’s Seatbelt `workspace-write` profile limits writes and disables network but still permits read-side access to user-readable files outside `cwd`.

**Rationale.** `agents/models/pi-ai` handles `@cf/...` IDs natively on the Workers AI binding, but its Cloudflare AI Gateway catalog does not contain `deepseek/deepseek-flash`; allowing `@cf/...` gives owners the pinned `@cf/deepseek-ai/deepseek-v4.1-flash-1214` route without a DeepSeek account or BYOK setup. Restricting the ChatGPT legacy token to OpenAI keeps that compatibility fallback scoped to the provider it belongs to. The screenshot caps are set by durable storage rather than transport: a 1 MiB raw image becomes a roughly 1.4 MiB base64/JSON row under the 2 MiB DO SQLite row limit, while the 32 MiB WebSocket ceiling leaves ample transport headroom and the 1.6 MiB post-JSON guard is a defensive backstop. Static idle pings keep hibernating Hub DOs at zero duration cost; stripping unused MCP metadata and capping descriptions yields a large token reduction without dropping tools. The Codex flags fix two measured default misbehaviours (`-a never` being ignored and `/tmp`/`$TMPDIR` remaining writable), and the read-side warning is required because Seatbelt `workspace-write` does not block reads of local secrets.

**Phase 0 citations.**

- `@cf/...` support and the missing `deepseek/deepseek-flash` catalog entry are in [G-pi report, §3 “Static SDK Inspection Findings”](../validation/g-pi-deepseek-report.md) and recommendation 2 in [G-pi report, §4](../validation/g-pi-deepseek-report.md). The 2 MiB DO SQLite row math and 1 MiB screenshot hard cap are in [G-pi report, §2 criterion 6 and “Key Engineering Findings & Caveats for Phase 1,” item 2](../validation/g-pi-deepseek-report.md). The legacy-token split follows the open recommendation in [addendum, “Open questions for Chen”](../design/addendum-2026-12-16.md#open-questions-for-chen) and SkyDive v3 §7/§9; local CLI delegation’s separation from cloud connections is documented in [G-agent report, §5](../validation/g-agent-cli-report.md).
- The 32 MiB WebSocket ceiling, 1.6 MiB post-JSON frame guard, and 1 MiB pre-base64 recommendation are in [G-net report, §1 findings 1–2](../validation/g-net-wss-report.md), [G-net report, §3 “WebSocket Single-Message Ceiling Findings”](../validation/g-net-wss-report.md), and [G-net report, §7 item 2](../validation/g-net-wss-report.md).
- Static `{"t":"ping"}` zero-wakeup evidence and billing math are in [G-net report, §4.1 “Empirical `setWebSocketAutoResponse` Behavior in `workerd`”](../validation/g-net-wss-report.md) and [§4.2](../validation/g-net-wss-report.md); the strip-metadata/truncate-to-1-KiB model-only union and 44.7% BPE reduction are in [G-net report, §5.2 “Full 65-Tool 2-Machine Union & Compression Comparison”](../validation/g-net-wss-report.md) and [§5.3](../validation/g-net-wss-report.md). The upstream 63-tool schema size (215,497 bytes, ~54k–65k tokens) is also recorded in [G-cua report, §1 finding 3](../validation/g-cua-macos-report.md).
- The Codex `-c 'approval_policy="never"'`, `/tmp` and `$TMPDIR` exclusion flags, `--ignore-user-config --ignore-rules` isolation, verified template, live confinement matrix, and Seatbelt read-side caveat are in [G-agent report, §1 findings 1, 2, 3, and 5](../validation/g-agent-cli-report.md), [§2.2 template A](../validation/g-agent-cli-report.md), [§4](../validation/g-agent-cli-report.md), and [§6 items 1–3](../validation/g-agent-cli-report.md).

## 4. SkyDive v3 scope for v1

**Status: ADOPTED.**

- **v1 scope.** Ship v7 plus the 16 December addendum plus these Phase 0 engineering locks first for v1, as the fastest path to a clean working release.
- **Post-v1 staging.** Keep SkyDive v3’s Phase 1 proposals — short 3–5 action `cua_act` batches, phone and desktop pill approvals, read-only Guide, and labelled Background cursors — staged as the immediate post-v1 iteration.
- **Live Mode.** Keep Live Mode in research.

**Rationale.** All four Phase 0 gates passed their core technical criteria, so the v1 build can proceed on the already locked v7 plus addendum architecture without waiting for a larger SkyDive redesign. Staging the SkyDive Phase 1 proposals preserves them as the next iteration without expanding v1 scope, and Live Mode’s unresolved collaboration, realtime transport, and model-scope conditions keep it out of v1. This is a scope decision: adopting the v1 scope does not silently accept every SkyDive v3 proposal as a v1 requirement.

**Phase 0 citations.** Gate `G-pi` passed 10/10 inside real `workerd` and the three-route harness passed 7/7 mock tests with live routes skipped for missing credentials in [G-pi report, “Executive Summary”](../validation/g-pi-deepseek-report.md). Gate `G-cua` passed its macOS architecture and mechanics checks (`6 passed; 0 failed`) with the manual Developer ID TCC sign-off still pending in [G-cua report, §1 and §3](../validation/g-cua-macos-report.md). Gate `G-net` passed WSS, two-machine routing, hibernation, proxy detection, and live Clash transports, with the deployed-domain sleep/wake soak still owner-side in [G-net report, §1 and §2](../validation/g-net-wss-report.md). Gate `G-agent` passed CLI mechanics and confinement for `codex-cli 0.178.0` and `Claude Code 2.1.351`, with subscription terms sign-off before public release still open in [G-agent report, §1, §3, and §5](../validation/g-agent-cli-report.md). SkyDive v3’s own status line and proposals are in [SkyDive research v3, §7–§9](../research/skydive/tinybot-skydive-research-v3.md).

## Phase 0 evidence and gate status

| Report | Gate | Phase 0 outcome | Residual item |
| --- | --- | --- | --- |
| [G-pi report](../validation/g-pi-deepseek-report.md) | `G-pi` and DeepSeek matrix | **PASS** for gate (10/10) and harness (7/7); live three-route calls skipped | Live DeepSeek peak/off-peak measurements need owner credentials |
| [G-cua report](../validation/g-cua-macos-report.md) | `G-cua` (macOS) | **PASS** for architecture and mechanics (6/6) | Manual Developer ID-signed `.app` TCC sign-off |
| [G-net report](../validation/g-net-wss-report.md) | `G-net` | **PASS** for WSS, routing, hibernation, proxy, and live Clash paths | Post-deploy custom-domain Clash soak and wake-from-sleep test |
| [G-agent report](../validation/g-agent-cli-report.md) | `G-agent` | **PASS** for mechanics and confinement | Consumer CLI subscription terms before public release |

## Change control

These locks are the baseline for Phase 1 and Phase 2 implementation. A later change must be recorded in a new dated decision entry rather than by editing the locked design documents in `docs/design/`. Items outside the four locked groups are tracked in [open questions](open-questions.md).
