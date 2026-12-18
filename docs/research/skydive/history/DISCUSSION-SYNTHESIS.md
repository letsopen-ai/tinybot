# tinyBot and Skydive-class capability — discussion synthesis
Date: 16 December 2026 (Asia/Shanghai)  
Participants: Antigravity Gemini 4 Neon (xhigh); Claude Opus 5.5  
Status: Recommendations only. Not Chen's decisions. Design v7 locked.

## 1. What was researched

[OpenAI’s “Meet Skydive”](https://openai.com/index/meet-skydive/) (14 December 2026, research report [S1]) describes a feature of ChatGPT for macOS. Skydive sees continuous desktop video, receives speech as audio tokens, clicks, types and annotates the screen. Users can redirect or stop it mid-task.

Freefall (`walidboulanouar/freefall`) is a Mac-first desktop agent that sends frames as the screen changes. Opensky (`saadkamal/opensky`) is a cross-platform desktop agent with local commands and provider-dependent screen checks. Both are MIT-licensed and run their own interfaces and execution loops.

Under locked v7, tinyBot’s TypeScript Pi harness runs in the cloud Bot DO. The Hub dispatches to paired Rust desktop nodes, each enforcing local permissions and hosting Tauri in the same process. The phone PWA and desktop UI use text-first chat with `json-render` replies. The UI stack is shadcn/ui on React Aria. The main model is DeepSeek 4.1 Flash 1214.

## 2. Discussion process

- **Round A — Neon** (`agy gemini-4-neon-xhigh`) proposed improving step-by-step control, overlays and interrupts early, with optional desktop Live Mode in Phase 2.
- **Round B — Opus** (Claude Code `claude-opus-5-5` on MacBook) challenged the proposed contract changes, flagged remote approval delays and recommended putting the phone owner first.
- **Round C — Neon** (`agy gemini-4-neon-xhigh`) accepted that priority and most revisions, moved Live Mode off the roadmap and retained four differences.

## 3. Where they agree

- Position v1 around remote control of multiple paired computers. Full Skydive parity is outside its scope.
- Keep v1 step-based. Send observations with requested work and avoid continuous screen or microphone streaming.
- Study Freefall and Opensky for interaction patterns and measurements. Avoid wrapping either agent or porting its entire loop.
- Keep the Hub as sole dispatcher, including when a command skips model inference. The node enforces local permissions.
- Local Stop aborts work on that machine. Only someone there can resume it. Chat cannot clear the stop.
- Hard-pause irreversible actions for explicit approval. A countdown must never authorize an action.
- Lead Phase 1 with phone approvals, key-step screenshots, receipts and Pause/Stop controls.
- Drop Drive throughout. Background leaves the physical pointer alone. Proposed Guide is read-only.
- Let the human select one bot for the microphone and rich annotations. Other bots continue in Background with labelled cursors, without queueing or rejection.
- Keep Live Mode on a gated research track with no scheduled phase.

## 4. Where they still differ after Round C

### README evidence and test windows

Opus could not locate the README snapshots in the review directory. Neon reported both available and cited four details in Round C §2. These are Neon's reported checks, without independent verification here.

- Freefall lines 402 and 426 describe accessibility-tree (AX) `#N` targets and pre-action rechecks in single-app scope.
- Freefall line 265 gives a 30-second Search countdown example. Both reviewers oppose automatic confirmation for tinyBot.
- Opensky line 310 describes rejection of plain-text `{"steps": ...}` and `</tool_call>` markup.
- Opensky line 275 reports weekday DeepSeek 2× pricing windows of 01:00–04:00 and 06:00–10:00 UTC, or 09:00–12:00 and 14:00–18:00 in Shanghai.

Opus preferred day/night sampling without assuming a schedule. Neon would also sample those specific windows and verify whether AI Gateway and Custom API pass through off-peak pricing.

### Which shortcut comes first

Opus placed deterministic Bot DO commands in Phase 1 and omitted action batches. Neon would first reduce remote form round trips with short, node-validated `cua_act` sequences such as focus, type “SFO”, press Enter.

Neon pairs the Bot DO shortcut with desktop voice in Phase 1b. It requires an unambiguous machine target.

### Browser risk classification

Opus would fail closed on uncertain actions in user-listed sensitive apps. Neon argues a browser list alone either prompts throughout check-in or misses risky actions such as Send and Pay.

Neon adds URL or domain, window title and control cues to node checks. A model may request an extra pause via `needs_approval: true`. It can never clear a node or Hub gate.

### Local speech and vision processes

Opus questioned a separate local vision server under the Rust boundary while allowing loopback speech recognition. Neon applies one rule to both. Run in-process in Rust or connect to an optional user-managed loopback service. tinyBot would never bundle or launch a non-Rust daemon.

## 5. Joint recommended considerations for tinyBot (phased)

The sequence follows Round C. Where §4 records a difference, the proposal below reflects Neon's last position. **[needs Chen]** marks a decision still required.

### Phase 0 — Evidence gate

Make no v7 contract or `settings.toml` changes.

- Test DeepSeek 4.1 Flash 1214 through Cloudflare AI Gateway, ChatGPT legacy token and custom OpenAI-compatible API. Check images, strict native `tool_calls`, `thinking: off`, streaming and `json-render` alongside tools.
- Measure p50/p95 step latency across Shanghai daytime and night, including the reported peak and off-peak periods. Treat performance estimates as hypotheses.
- Measure AX coverage separately from pixel-targeting accuracy on browser check-in and named Electron and native apps per OS. Confirm whether tinyBot controls the `cua-driver` API or wraps a private binary.
- Log observation, transport, inference, dispatch, app response and feedback in local JSONL. Measure approval request to user viewing it and task start to first phone card. Publish the method with results.
- Plan macOS Developer ID signing and notarization plus Windows signing.

Proceed only if at least one connection supports a workable step loop. **[needs Chen]** If vision fails across all three, stop and escalate the model question.

### Phase 1 — Remote-first step loop with DeepSeek Flash

1. Show key-step screenshots in `json-render` cards, clear receipts and Pause/Stop controls. Let the Hub arbitrate explicit approvals from the PWA or desktop pill. Record the risk reason in the receipt.
2. **[needs Chen]** Push notifications are out of scope. A remote hard pause can stall until the owner reopens the PWA. Decide whether to accept that delay or design task-scoped pre-authorization.
3. **[needs Chen]** Extend `cua_*` to return optional post-action observations, cache frames locally during active work, target AX elements by `#N`, recheck before clicking and validate short `cua_act` batches in the node. Send no unsolicited frames.
4. Enforce node risk checks, password-field and app exclusions, optional Private single-app capture, double Escape, pointer yield and Local Stop. Display `Bot · Screen → <destination>` in the tray. **[needs Chen]** Review the browser and model escalation rules in §4.
5. If tinyBot controls the macOS driver overlay, extend it with named, colored cursors and point, label, highlight and clear actions. **[needs Chen]** Add node-enforced read-only Guide. The user-selected Guide owns rich annotations.

### Phase 1b — Voice, Bot DO shortcuts and overlays

- Add Tauri/Rust push-to-talk with partial transcripts and PWA dictation. Send transcripts as ordinary Bot DO messages. Leave spoken replies off by default.
- **[needs Chen]** Confirm the local processing boundary. Neon proposes in-process Rust speech recognition or user-managed `127.0.0.1` service with pinned SHA-256 checksums.
- **[needs Chen]** Match a small fixed command grammar in Bot DO TypeScript before inference. Require an explicit Tauri target or a single accessible or pinned online machine. Never guess. Preserve Hub dispatch, Allow/Ask/Off, audit and session context.
- Test same-process Tauri overlays on Windows and Linux, including fullscreen, DPI and Wayland behavior. Use this approach on macOS if the driver overlay is inaccessible.

### Live Mode — Gated research only

Revisit only when all five conditions hold.

1. **[needs Chen]** Define desktop collaboration scope against the remote-streaming non-goal.
2. Verify realtime media on an existing connection or obtain **[needs Chen]** approval for another.
3. **[needs Chen]** Resolve compatibility with the bot-level model rule.
4. Keep realtime tool calls under the Pi loop.
5. Benchmark Cloudflare Worker/DO WebSocket costs and duration limits.

Any experiment keeps Hub action authority, user-selected focus and zero live-frame persistence.

## 6. Open questions for Chen

- Should remote phone workflows lead Phase 1 and public positioning?
- Should the proposed tool results, AX targets, batches, Guide flag and settings changes be reviewed together or separately?
- Can tinyBot modify the Rust driver and overlay directly?
- Is waiting for the PWA to reopen acceptable, or should task-scoped pre-authorization be explored?
- Are browser context checks and escalation-only model input sufficient for irreversible actions?
- If AX coverage is weak, where may visual grounding run? Should speech and vision share the proposed process boundary?
- Does user-selected Guide or voice focus preserve shared use while Background bots continue?
- May Bot DO skip inference for fixed commands with an unambiguous target and normal Hub dispatch?
- Should desktop Live Mode remain eligible for research? If so, what scope, model and connection constraints must it meet?

## 7. Sources / evidence files

- `./RESEARCH-SKYDIVE-FREEFALL-OPENSKY.md`
- `./NEON-POSITION-A.md`
- `./OPUS-POSITION-B.md`
- `./NEON-POSITION-C.md`
