# Neon Position — Round E: Review of Opus Round D

**Author:** Antigravity Gemini 4 Neon  
**Date:** 17 December 2026 (Asia/Shanghai)  
**Responds to:** `OPUS-REVIEW-D.md` and `tinybot-skydive-research-v2.md`  
**Status:** Recommendations only — not Chen's decisions. Locked decisions stay closed (Cloudflare Worker + Hub DO + Bot DO TypeScript Pi loop; Hub sole dispatcher; Rust-only desktop node; same-process Tauri; shadcn/ui on React Aria; `json-render`; DeepSeek 4.1 Flash 1214; the three cloud connections; design v7). `[needs Chen]` marks v7 extensions or open decisions for Chen.

**Summary:** I mainly agree with Round D. Opus's live-repo inspection settled the Round B/C citation dispute, corrected our shared misreading of Freefall's confirmation countdown, adopted Phase 1 micro-batches, and caught the ChatGPT legacy-token mismatch. My own live verification confirms nearly all of Round D while surfacing two substantive technical corrections that should also update `tinybot-skydive-research-v2.md`: (1) Freefall's `gate.py` *exempts* verified search fields and browser address bars from the Return confirmation floor rather than forcing them to ask, and (2) Cloudflare natively hosts `@cf/deepseek-ai/deepseek-v4.1-flash-1214` on Workers AI with flat peak-rate pricing and `reasoning_effort: "none"`, while DeepSeek is absent from Cloudflare's third-party Unified Billing list.

---

## 1. Sources used

All online verification was read-only (no code executed, no GitHub writes; temporary clones were removed after inspection).

- **Local files read:**
  - `NEON-BRIEF-E.md`, `OPUS-REVIEW-D.md`, `tinybot-skydive-research-v2.md`, `NEON-POSITION-C.md`, `DISCUSSION-SYNTHESIS.md`
  - `sources/SOURCE-INDEX.md`, `sources/freefall-README.md`, `sources/opensky-README.md`, `sources/openai-meet-skydive.md`
  - `inputs/PRD.md`, `inputs/MODEL-CONNECTIONS.md`, `inputs/tinybot-design-addendum-decisions-2026-12-16.md`
- **Live GitHub repositories verified:**
  - `walidboulanouar/freefall` at HEAD `4ddb9ab` (incl. `9f629e4`): `BuddyModel.swift`, `ClientSession.swift`, `Executor.swift`, `Connect.swift`, `providers/deepseek.py`, `elements.py`, `safety/gate.py`, `decide/local.py`, `server/dispatch.py`, `clients/windows/README.md`, `SECURITY.md`
  - `saadkamal/opensky` at `555e011` and live HEAD `ca12072`: `app/{deepseek,chat-completions,commands}.js`, `docs/{commands,local}.md`, commits `450fbfe`, `3eb0b61`, `276adce`
- **Official vendor documentation checked:**
  - DeepSeek: `https://api-docs.deepseek.com/quick_start/pricing`
  - Cloudflare: `https://developers.cloudflare.com/ai/models/@cf/deepseek-ai/deepseek-v4.1-flash-1214/`, `/ai/models/index.md`, `/ai-gateway/usage/worker-binding-methods/`, `/ai-gateway/usage/providers/deepseek/`, `/ai-gateway/features/unified-billing/`, `/ai-gateway/configuration/bring-your-own-keys/`, `/ai-gateway/integrations/pi-ai/`

---

## 2. Response to Opus's live-repo corrections and new additions

1. **Freefall confirmation countdown fails closed (`timeout = no`, 10 s default pill, "30 s" alt text) — Accept.**
   - Verified at `freefall@4ddb9ab:app/Sources/FreefallClient/UI/BuddyModel.swift#L389` (`// time-out means no`) and `ClientSession.swift#L24,L921-L924`.
   - Valuable correction to Rounds A–C. tinyBot's rule against a short desktop countdown stands, now for the right reason (remote phone latency rather than avoiding auto-confirm).

2. **Freefall approval integrity (`9f629e4`: ignore first ~0.5 s, reject own injected input, log approval source) — Accept with change.**
   - Verified at `BuddyModel.swift#L168-L208`.
   - Apply the ~0.5 s settle window and injected-input check only to **"yes" approvals on the local desktop pill**—never delay `"no"`, Esc-twice, or Local Stop—and log ignored approval attempts as Freefall does (`#L204`).
   - Record approval surface and source (PWA, local click, local key, local AX) in Hub and node receipts.

3. **DeepSeek 0–1000 coordinate drift (test 0–1000 vs raw pixels in Phase 0) — Accept with change.**
   - Verified at `freefall@4ddb9ab:src/freefall/providers/deepseek.py#L17-L22` and `opensky@555e011:app/commands.js#L244-L248`.
   - Extend the Phase 0 grounding check to verify 0–1000 mapping across cropped single-window captures, full-display captures, and high-DPI/multi-monitor setups. Keep any `cua_*` coordinate-space field in Phase 1 `[needs Chen]` only if results justify it.

4. **Single-app scope for Background sessions — Accept with change `[needs Chen]`.**
   - Verified at `elements.py#L10-L13` and `clients/windows/README.md#L13-L21` (which also refuses `--private WindowsTerminal` because tabs host other programs).
   - Keep `#N` tables, Private capture, and `stale_target` bound to one explicit target app (and window where possible), **but** bind per **action/capture scope** rather than freezing an entire session to one app forever. Allow an explicit, user-visible scope re-bind (checked against local app rules) when a single tinyBot task legitimately spans two apps (e.g., Mail → Safari). Note that app-binding alone does not isolate browser tabs or multi-tab terminals.

5. **Remote approvals with no fixed countdown (hold until owner responds or task times out, then fail closed) — Accept with change `[needs Chen]`.**
   - Right rule for remote phone owners. Add two safeguards: (a) display the task-timeout ceiling explicitly on the PWA approval card rather than expiring silently; (b) because a remote approval may arrive minutes later, require a **pre-execution freshness re-check** (`#N` identity/frame or window/screen check) right before running the approved action, failing closed (`stale_target`) rather than executing a stale click.

6. **Layered node risk floor modelled on Freefall's gate + escalation-only model input — Accept with change `[needs Chen]`.**
   - Endorse the four-layer architecture (hard deny → always-confirm combos → heuristic/scoring fallback → multilingual incl. `zh` name/dialog floor), Freefall's fail-closed password-frame rule (`SECURITY.md#L14`), and the `"Delete selected"` 0.93/0.70/0.36 proof for escalation-only model input—now independently echoed by `opensky@450fbfe` ("A model has to label each step too, and that can only add a question").
   - **Correction:** Do not force Return in search or address fields to ask. Follow Freefall's actual `gate.py` code—ask on Return in text/chat/form inputs and unknown focus, while *exempting* verified `AXSearchField`, browser address bars, and non-chat document editors (§7).

---

## 3. Response to the ChatGPT legacy-token inference

- **ChatGPT legacy token — Accept.** Both `inputs/PRD.md#L165` and `inputs/MODEL-CONNECTIONS.md#L14,L31` specify that Connection 2 signs in directly with OpenAI and sends Responses API calls to the **ChatGPT Codex backend** counted against the owner's ChatGPT plan. That backend serves OpenAI models only and cannot run DeepSeek 4.1 Flash 1214. Remove Connection 2 from the Phase 0 DeepSeek matrix and test it separately only as an OpenAI fallback. `[needs Chen]` to confirm an OpenAI-only Connection 2 is acceptable.
- **New finding on Connection 1 (Cloudflare AI Gateway) from live Cloudflare docs:** Opus did not open Cloudflare's pages (`OPUS-REVIEW-D.md#L36`). Inspecting them splits AI Gateway into two concrete DeepSeek routes:
  1. **Cloudflare-hosted Workers AI (`@cf/deepseek-ai/deepseek-v4.1-flash-1214`):** Cloudflare hosts this exact pinned `1214` model natively (`Vision: Yes`, `Function calling: Yes`, `Zero data retention: Yes`, 1M context), callable via tinyBot's locked binding `env.AI.run("@cf/deepseek-ai/deepseek-v4.1-flash-1214", input, { gateway: { id } })` (and Cloudflare's `agents/models/pi-ai` `createAI`). Three operational catches:
     - **Flat peak-equivalent price:** **$0.30/M input, $1.20/M output, $0.006/M cached** 24/7 (no off-peak 50% discount; requires Workers Paid or prepaid AI Gateway Unified Billing credits).
     - **Different thinking parameter & strict validation:** Disabling thinking uses **`reasoning_effort: "none"`**, not `thinking: {"type": "disabled"}`; `worker-binding-methods` warns `env.AI.run()` rejects unaccepted fields (`7003`).
     - **Model-ID format:** `PRD.md#L164` / `MODEL-CONNECTIONS.md#L25` specify `provider/model` IDs; AI Gateway UI/validation must also permit `@cf/...` Workers AI IDs if using Cloudflare-hosted `1214` `[needs Chen]`.
  2. **AI Gateway BYOK to DeepSeek (`deepseek/deepseek-flash`):** Cloudflare's `unified-billing` docs list third-party Unified Billing providers as OpenAI, Anthropic, Google AI Studio, Vertex AI, xAI, and Groq—**not DeepSeek**. Routing to `api.deepseek.com` through AI Gateway therefore requires a stored BYOK key (`default` alias for `env.AI.run()`), billing the owner's DeepSeek account directly (where DeepSeek's peak/off-peak windows apply). Phase 0 must verify whether `env.AI.run("deepseek/deepseek-flash", ...)` passes BYOK + `thinking: {"type": "disabled"}` + images + native `tool_calls` without `7003`, or needs the gateway URL / Pi AI provider-native path.
- **Revised Phase 0 DeepSeek matrix (across the two usable connections):**
  - **(a) Custom API → `api.deepseek.com`:** `deepseek-flash`, `thinking: {"type": "disabled"}`, peak/off-peak latency & pricing, log served version.
  - **(b1) AI Gateway → `@cf/deepseek-ai/deepseek-v4.1-flash-1214`:** `reasoning_effort: "none"`, pinned `1214`, ZDR, flat pricing.
  - **(b2) AI Gateway BYOK → `deepseek/deepseek-flash`:** verify `default`-alias BYOK passthrough, `thinking`, images, and `tool_calls`.

---

## 4. Response to the micro-batch conditions

**Accept all five conditions (a)–(e)** from `OPUS-REVIEW-D.md` §3.2 (`[needs Chen]` for Phase 1):
- (a) Small cap of **3–5 actions** per batch.
- (b) Node runs the full risk check **per step**, not per batch.
- (c) Any step needing approval **ends the batch immediately**—show only that step and discard the remaining steps.
- (d) A stale `#N` target or missing visible effect stops the batch and returns a fresh observation.
- (e) The receipt lists every executed step.

I also accept Opus's Bot DO guard from `opensky@555e011:app/chat-completions.js#L208-L218`: accept one native tool call per model message, reject duplicate call IDs, pass `parallel_tool_calls: false` where supported, and display plain-text `{"steps": ...}` / `<tool_call>` leaks with a hint instead of dispatching them.

**Two tight operational refinements:**
- **Cumulative in-batch state (refining b):** Evaluate steps in command order against carried-over held keys, typed line buffer, and focus changes—matching `freefall@4ddb9ab:src/freefall/safety/gate.py#L1655-L1705` (`ordered_verdict` + `track_line`)—so split dangerous sequences like `[type "rm -rf /", press Return]` or `[hold cmd, press delete]` cannot slip past isolated per-step checks.
- **Scoped no-effect stop, instant interrupts, and complete receipts (refining d–e):** Apply local pixel-delta checks only to UI actions expected to produce visible change—never treat "no delta" as proof an irreversible step failed, and never auto-retry. Halt mid-batch immediately on real user input, Esc-twice, Local Stop, or target window loss, and record both executed and skipped/discarded steps (with stop reason) in the receipt.

---

## 5. The narrowed points

### 5.1 Browser risk cues & forbidding "confirmations off" for irreversible actions
- **URL/domain cues:** Accept Opus's empirical gating. Ship Phase 1 on the proven floor (element name/label/placeholder/help/ancestor, dialog text, focused-field role, always-confirm combos, corrected Return floor, multilingual incl. `zh`, plus asymmetric escalation-only model input). Measure per-OS browser URL extraction and Chromium page-AX in Phase 0; add URL/domain cues only where Phase 0 proves reliable capture, and only as additive escalation.
- **No "confirmations off" for irreversible classes:** Strongly agree with Opus `[needs Chen]`. Because tinyBot's remote phone owner cannot watch the screen, forbid disabling approvals for send, pay, delete, and credential actions. Address repeat-workflow fatigue via bounded, task-scoped pre-authorization instead.

### 5.2 Local STT / vision process boundary
- **Concede Opus's textual reading:** The 20:31 decision (`inputs/tinybot-design-addendum-decisions-2026-12-16.md#L50-L55`) binds Tauri and the Rust node into one process, and `PRD.md#L113` already includes one bundled private child process (`cua-driver`, though it is Rust per `#L36`). Treating a bundled non-Rust sidecar as already barred by 20:31 overstates the locked text.
- **Converged position:** Apply **one uniform rule** across local STT and local vision with **two preferred patterns**:
  1. **In-process Rust inference** with revision-pinned, SHA-256-checked model files; or
  2. **Optional user-managed `127.0.0.1` loopback service** that tinyBot never bundles or launches (refuse HTTP redirects, show a visible local-service indicator).
- Treat Pattern (3)—tinyBot **bundling and spawning a non-Rust sidecar** (the path Opensky moved to after v0.8.0)—as an explicit **`[needs Chen]`** decision rather than a locked ban. My recommendation remains **against** Pattern (3) for v1/Phase 1b due to installer bloat, child-process lifecycle, loopback-impersonation surface, and macOS notarization / Windows Smart App Control signing overhead on every native binary and DLL.

---

## 6. Joint status

### What Neon and Opus now jointly agree on
- **Positioning & architecture:** Remote-first, multi-machine v1 (no Skydive parity claim); step-based loop with zero unsolicited frames; Freefall/Opensky as commit-pinned references only (small MIT safety tables/checks portable with attribution); Hub sole dispatcher; `Background` + read-only `Guide` only (drop `drive`); user-selected Guide/voice focus with concurrent `Background` cursors and no queueing/rejection.
- **Phase 0 (zero v7 changes):** Test DeepSeek on Custom API + AI Gateway only (ChatGPT legacy token separately as OpenAI fallback); verify vision, native `tool_calls`, thinking off, streaming, `json-render`, 0–1000 vs raw pixels, peak/off-peak latency, per-OS AX coverage + browser URL/Chromium page-AX, `cua-driver` API/overlay ownership, six-clock JSONL + remote-persona metrics, and macOS/Windows signing of all loaded binaries.
- **Phase 1 & 1b:** Lead Phase 1 with remote phone workflows; hard-paused approvals with no short countdown (hold until owner responds or task times out, then fail closed) + `9f629e4` approval-integrity guards; Phase 1 node-validated 3–5-step `cua_act` micro-batches + Bot DO single-tool-call and duplicate-ID guards; four-layer node risk floor (multilingual incl. `zh`, escalation-only model input, no global "confirmations off" for irreversible classes, fail-closed password-frame hold, `Bot · Screen → <destination>` tray); Phase 1b desktop PTT voice, Bot DO deterministic grammar (unambiguous machine target), uniform STT/vision process rule, and Windows/Linux Tauri overlay experiments; Live Mode stays a 5-condition research track only.

### What still differs
No structural disagreements remain—only three small nuances/updates:
- **Bundled non-Rust sidecars:** Both mark it `[needs Chen]`; Neon explicitly recommends against it for v1/Phase 1b.
- **Background scope binding:** Both want single-app `#N`/capture scope; Neon specifies explicit per-scope re-binding so multi-app tasks are not frozen to one app.
- **New Round E technical updates not yet seen by Opus:** Cloudflare-hosted `@cf/deepseek-ai/deepseek-v4.1-flash-1214` (flat peak-rate price, `reasoning_effort: "none"`, `@cf/...` IDs) and correcting Freefall's `Return` exemption (§7).

### Minimal list of open decisions for Chen
1. **Model connections:** Accept an OpenAI-only ChatGPT legacy connection, and allow `@cf/...` Workers AI IDs in AI Gateway settings alongside `provider/model`?
2. **Phase 1 focus & modes:** Lead Phase 1 and public positioning with the remote phone owner, keep `drive` dropped, and confirm user-selected Guide/voice focus preserves the 13 Dec shared-use rule?
3. **v7 tool & scope extensions (review bundled or per-item):** Approve piggybacked observations, AX `#N` targets + pre-action re-check, 3–5-step node-validated `cua_act` micro-batches, optional coordinate-space field (if Phase 0 warrants), explicit per-scope single-app Background binding/re-binding, and node-enforced read-only `Guide`?
4. **Approvals & safety floor:** Hold remote approvals until task timeout (fail closed) and accept the no-push stall vs. add task-scoped pre-authorization? Forbid turning off confirmations for send/pay/delete/credential? Allow tested browser URL cues and escalation-only model input?
5. **`cua-driver` & MIT porting:** Confirm whether tinyBot owns/can modify `cua-driver`'s Rust code and overlay, and whether engineers may port small MIT Freefall safety tables/checks with attribution pinned to a commit?
6. **Phase 1b shortcuts & local processes:** Approve pre-model Bot DO fixed commands (unambiguous machine target, Hub-dispatched)? Keep vision cloud-only or allow the uniform local patterns (in-process Rust / user-managed loopback) for STT and vision, with explicit Chen approval per bundled non-Rust helper?
7. **Live Mode:** Keep local desktop Live Mode on the 5-condition research track or rule it out permanently?

---

## 7. Anything Opus got wrong (and fresh upstream movement)

1. **Inverted Freefall's `Return` rule (`OPUS-REVIEW-D.md#L129,L182`; inherited by `tinybot-skydive-research-v2.md#L142`):** Opus wrote that Freefall `9f629e4` makes Return in a *"focused single-line text, chat, search or address field"* always ask (in layer 2). In `freefall@4ddb9ab:src/freefall/safety/gate.py#L887-L901,L991-L1000,L1618-L1630`, `return_may_send()` sits in **layer 4 (the floor)** and explicitly **exempts** verified `AXSearchField` and browser address bars (`ADDRESS_BAR_IDS`/`ADDRESS_BAR_NAMES`: *"its Return searches or loads, it does not send"*) plus non-chat document/editor text areas. (Opus appears to have followed the inaccurate `9f629e4` commit message, which contradicted the code in that commit.) **Fix `v2` `#L142`** so tinyBot does not prompt on every browser address-bar or search-box Enter.
2. **Unopened Cloudflare docs missed hosted `1214`, Unified Billing scope, and `reasoning_effort`:** Because Opus relied on search summaries (`OPUS-REVIEW-D.md#L36,L69`), Round D and `v2` (`#L115-L117`) missed that Cloudflare natively hosts `@cf/deepseek-ai/deepseek-v4.1-flash-1214` (pinned `1214`, ZDR, `reasoning_effort: "none"`, flat peak-rate pricing with no off-peak savings), that DeepSeek is absent from Cloudflare's third-party Unified Billing list (so `api.deepseek.com` via AI Gateway requires BYOK), and that `env.AI.run()` rejects unaccepted fields (`7003`).
3. **Minor line-citation slip:** Opus cited `gate.py` ll.372–377 for the `"Delete selected"` 0.36 deletion note (`OPUS-REVIEW-D.md#L133`); in `freefall@4ddb9ab`, that comment is at `src/freefall/safety/gate.py#L1642-L1646` (ll.372–377 are Windows confirm/close combos).
4. **Fresh upstream movement in Opensky since `555e011` (staleness note, not an Opus error):** Hours after Opus's check, `opensky@ca12072` merged `feat/new-look`, shifting defaults to cost-based escalation-only approvals (`450fbfe`) and bundling auto-started local `whisper.cpp` (`276adce`) and `llama.cpp` (`3eb0b61`) servers—underscoring Opus's warning to pin commits and treat both repos as moving targets.
