# Neon Position — Round A: Skydive-Class Capability for tinyBot

**Author:** Antigravity Gemini 4 Neon  
**Date:** 16 December 2026 (Asia/Shanghai)  
**Status:** First-round recommendation for discussion with Claude Opus. **Recommendations only — not Chen's decisions.** All locked v7 + 16 Dec addendum decisions are respected and not reopened.

---

## 1. Product Framing: Absorb the Ergonomics Now, Defer True Live Streaming to an Opt-In Later Mode

**Position:** Full OpenAI Skydive parity (always-on desktop video feed + streaming duplex audio tokens + real-time voice barge-in) is **not a v1 goal** and should **not** reshape tinyBot's core identity. It belongs as an optional **Phase 2 foreground desktop mode**—and only if user demand and realtime-model economics justify it. However, **Skydive-class *computer-use ergonomics***—fast accessibility-first execution, watchable collaborative overlays, read-only Guide mode, and hard local interrupt/safety controls—**should be pulled directly into tinyBot's near-term roadmap (Phases 0–1)**.

### Why this split matters

Skydive, Freefall, and Opensky share a product shape that is fundamentally different from tinyBot's:

- **Their shape:** Single user, sitting physically in front of one desktop, using voice + live screen as a high-speed replacement for their own hands ("Talk, it clicks").
- **tinyBot's shape:** Cloud-hosted personal bots operating across a **fleet of paired computers**, reachable asynchronously from a **mobile PWA** ("traveller on a phone" checking in on a home Mac), with persistent per-bot memory, multiple sessions, and multiple bots sharing one computer concurrently.

Chasing full Skydive parity in v1 would actively harm tinyBot:

1. **Model mismatch:** tinyBot's locked main model, **DeepSeek 4.1 Flash 1214**, is a turn-based Chat Completions vision/tool model—not a native duplex audio-token + live-video streaming model like OpenAI's GPT-6 Skydive stack or Gemini Live.
2. **Transport & PRD conflict:** PRD explicitly lists **"remote desktop stream"** as a non-goal, and v7's Worker + Hub DO + Bot DO architecture is built around durable turn/tool orchestration, not continuous media streaming.
3. **Unit-economics mismatch:** Opensky's estimates put DeepSeek V4.1 Flash at **~$0.02/hr** (off-peak) versus **$0.63–$3.08/hr** for Gemini Live. For an always-available personal assistant, a 30×–150× cost jump for always-on streaming is a terrible default.

Conversely, ignoring the Skydive wave entirely would be a mistake. Roughly **80% of what makes Skydive/Freefall/Opensky feel magical**—non-disruptive background execution, low-latency step loops, transparent on-screen annotations ("show me where to click"), and instant human-wins interruption—**works over DeepSeek 4.1 Flash 1214 and tinyBot's locked architecture without a video stream**.

---

## 2. Capability Placement: Cloud Pi vs. Hub DO vs. Rust Node / Same-Process Tauri

Respecting the locked boundaries (TypeScript Pi loop in Bot DO; Hub DO as sole tool dispatcher and policy point; Rust only on each desktop node; Tauri GUI in the **same process** as the Rust node):

| Capability | Primary Home | Role of the Other Side | Key Invariant |
|---|---|---|---|
| **Live vision stream & capture** | **Rust node** (capture, change-gating, downscaling, timestamping, app/password masking) | **Bot DO / Pi** consumes frames on demand / post-action (Phases 0–1), or ephemeral stream chunks (Phase 2); **Hub DO** holds session start/stop lease | Never persist raw continuous frames in Hub/Bot DO storage |
| **Voice & barge-in** | **Rust node + Tauri** (desktop PTT hotkey, mic capture, optional loopback local STT); **PWA** (mobile PTT/dictation) | **Bot DO / Pi** handles transcribed prompts & conversational redirection; **Rust node** executes hard execution stop (<10 ms) immediately, then notifies Hub | Hard stop is always local-first; spoken TTS replies stay opt-in (off by default) |
| **Overlay annotations** | **Rust node + same-process Tauri** (rendering) + **`cua-driver`** (OS coordinate/AX geometry) | **Bot DO / Pi** emits semantic `cua_annotate` tool calls (`point`, `label`, `circle`, `highlight`, `arrow`, `clear`) via Hub DO | Every cursor/annotation displays the **bot's name and theme color** |
| **Local fast-path commands** | **Deferred / heavily restricted** — only *inside* cloud-dispatched tool calls (local AX control resolution) and local safety controls | **Hub DO + Bot DO** stay authoritative for all user-issued desktop actions in Phases 0–1 | Do not create a hidden second agent loop on the node that bypasses Hub/audit/context |
| **Safety pauses & guards** | **Split**: **Rust node** enforces hard local floor (`settings.toml`, password exclusion, Esc-twice, pointer yield, local confirmation pill) | **Hub DO** enforces cloud narrowing (`Allow`/`Ask`/`Off`), risk approval state, and cross-surface resolution (desktop pill **or** phone PWA) | **No auto-execute countdown**; irreversible actions require explicit confirmation |

### Key architectural calls inside this placement

1. **Keep capture hot locally, not streamed remotely (Phases 0–1):** During an active screen task, the Rust node keeps a change-gated, downscaled latest frame + compact accessibility (AX) tree in memory so observation calls don't pay cold capture latency—without sending a single unsolicited frame to Cloudflare.
2. **Be skeptical of Freefall/Opensky-style cloud-bypassing local fast-path commands:** In a local-only app, executing `"scroll down"` in ~1 ms without a model call is an obvious win. In tinyBot, silently mutating desktop state from the node *outside* the Hub and Bot DO breaks session context, bypasses Hub dispatch authority, and fragments the audit log. Instead, capture the speed win **inside** the tool contract: when the cloud emits `cua_click(element="#14")` or `cua_click(target="Search")`, the Rust node resolves and verifies the control locally via AX in milliseconds without an extra screenshot round trip.
3. **Tauri same-process overlay vs. native `cua-driver` overlay:** Running Tauri in the same process as the Rust node makes a transparent, click-through Tauri overlay window attractive for cross-platform Guide annotations (reusing tinyBot's Card Studio aesthetic and per-bot theme colors: Mint Deep, Apricot, Citron, Honey). **[Uncertainty]:** WebView-based transparent overlays frequently misbehave over macOS fullscreen spaces, multi-DPI monitors, and Wayland compositors; empirical testing may force keeping the overlay layer native in Rust inside `cua-driver` on macOS/Linux.
4. **Remote-safe safety pauses (reject countdown auto-confirm):** Freefall's 30-second countdown pill assumes a human is watching the monitor. In tinyBot, the owner may be on a phone at an airport while their home Mac executes a task—an auto-approving countdown would silently send emails or delete files to an empty room. Irreversible actions (send, delete, pay, credential entry) must **hard-pause** until explicitly approved via either the local Tauri pill or the Hub-backed PWA approval control (whichever answers first, arbitrated by Hub DO).

---

## 3. Freefall vs. Opensky: What to Learn, What to Reject, and Reuse Policy

**Reuse policy: Reference only—zero dependency wrapping, zero wholesale code porting.**  
Freefall (Swift + Python `.venv`) and Opensky (Node.js 24 + Electron) sit on stacks incompatible with tinyBot's locked Rust+Tauri node and Cloudflare Worker/DO cloud loop. Wrapping either as a sidecar would violate the single-process Rust+Tauri decision, bloat the desktop installer, and introduce a competing brain/permission authority. Both are MIT-licensed, so narrowly studying or porting small deterministic tables (e.g., localized macOS app-name resolution edge cases, risk-boundary heuristics, or prompt/tool schemas) with MIT attribution is acceptable, while all runtime implementation should be native Rust / TypeScript.

### What to learn from Freefall (`walidboulanouar/freefall`)
- **Four-mode discipline (`Dry-run`, `Background`, `Drive`, `Guide`):** `Background` (AX-first, real pointer untouched) matches v7's agent-cursor vision and makes shared multi-bot work viable; `Guide` (strictly read-only annotations, acting tools rejected in node code) is a high-trust differentiator; `Dry-run` makes onboarding safe.
- **AX element indexing (`#N`) with pre-action re-verification:** Passing numbered AX elements alongside screenshots lets models act semantically instead of guessing raw coordinates, and re-checking the element right before clicking prevents misclicks on shifted UIs.
- **Privacy primitives:** Private single-app capture (masking all other windows), `--exclude-app` bundle lists, non-overridable password/secure-field exclusion, loopback-only local STT (`127.0.0.1`/no redirects/pinned SHA-256), and explicit *"What leaves your computer"* status copy.
- **Six-clock observability + offline `FixtureApp` harness:** Separating observation, transport, inference, dispatch, app response, and feedback timestamps in local JSONL gives honest, repeatable latency telemetry.

### What NOT to copy from Freefall
- Local Python brain & competing local MCP server (conflicts with Hub as sole dispatcher).
- Auto-executing confirmation countdowns (unsafe for remote/unattended phone-driven tasks).
- Requiring a separate decision model (`--decider`) by default (complicates tinyBot's 3-connection model UX and adds billing/latency overhead).
- Shipping unsigned macOS builds (Freefall's own README highlights how ad-hoc rebuilds silently break macOS TCC permissions).

### What to learn from Opensky (`saadkamal/opensky`)
- **Cross-platform packaging rigor:** Signed and Apple-notarized macOS builds, signed Windows installers, SHA-256 checksums, explicit per-OS permission checklists, and honest documentation of Windows UAC/elevated-window and Linux Wayland/Hyprland limits.
- **Local-first control targeting:** Checking the active window locally before requesting a fresh cloud vision turn.
- **Strict native `tool_calls` enforcement:** Rejecting plain-text tool markup (`{"steps":...}`, `</tool_call>`) as actions—critical for custom OpenAI-compatible endpoints and aligned with tinyBot's authority rule.
- **Honest benchmark and cost framing:** Explicitly refusing apples-to-oranges comparisons against Skydive's self-reported 17×/26×/5× figures, and modeling real hourly costs (including DeepSeek peak vs. off-peak and Gemini Live idle sharing).
- **DeepSeek Flash tuning & assistive ergonomics:** Running `deepseek-flash` with **thinking off** for lower action latency; assistive pointer-drift tolerance so accessibility hardware doesn't falsely trigger user takeover.

### What NOT to copy from Opensky
- Electron/Node.js desktop runtime (ruled out by Rust + Tauri).
- 12+ provider connection types and local-only offline brain modes (keep tinyBot's 3 clean cloud connections; don't push provider credentials/orchestration into the node).
- *"Listen automatically on launch"* (severe privacy footgun on an always-on tray daemon).
- Premature documentation sprawl (74 README locales ahead of core UI localization).

---

## 4. Relationship to `cua-driver` + Hub Tool Broker: Evolve First, Parallel Live Channel Only in Phase 2

**Position: Both, strictly sequenced—evolve the existing `cua-driver` + Hub tool loop in Phases 0–1; add a parallel ephemeral media channel only in Phase 2 if Live Mode ships, and never bypass the Hub tool broker for actions.**

### Phases 0–1: Evolve the existing `cua_*` tool loop (no new transport)
Today's screenshot-per-step loop is slow mostly due to avoidable round trips and raw pixel targeting—not because HTTP/tool calling is inherently unusable:

1. **Piggybacked post-action observation:** Extend `cua_act` (`click`, `type`, `scroll`, `press`) so the node waits for brief UI settle / change detection and optionally returns the updated downscaled frame + AX delta in the **same tool response**. This cuts cloud LLM round trips roughly in half.
2. **AX-indexed semantic targeting + micro-batching:** Let `cua_observe` return numbered AX elements (`#N`) alongside a cached hot frame, and allow `cua_act` to accept short deterministic micro-sequences (e.g., `[focus #3, type "SFO", press Enter]`) evaluated step-by-step by the node safety gate with immediate abort on unexpected window/element change.
3. **Annotation & mode surface:** Add `cua_annotate` (`point`, `label`, `circle`, `highlight`, `arrow`, `clear`) and a node-enforced execution mode (`guide` | `background` | `drive`, defaulting to `background`, with `drive` requiring explicit local opt-in in `settings.toml`).

All of this runs cleanly over v7's existing node ↔ Hub DO ↔ Bot DO Pi tool path, respecting `settings.toml`, Hub approvals, per-machine tool reports, and DeepSeek 4.1 Flash 1214.

### Phase 2 (conditional): Parallel ephemeral media channel + Hub control plane
If Chen later approves true Skydive-like duplex voice + live video:
- **Media plane (parallel, ephemeral):** A dedicated transient WebSocket channel carries change-gated frames (~0.5–1 fps while active) and audio chunks from the Rust node through Worker/Bot DO to a realtime-capable model provider, with **zero storage persistence**, idle auto-pause, and hard session caps. **[Uncertainty]:** Sustained 1 fps image + audio relay costs, WebSocket Hibernation behavior, and memory/duration limits on a self-hosted owner's Cloudflare Workers/DO plan are unverified and must be benchmarked before committing to Phase 2.
- **Control & action plane (unchanged):** Tool calls emitted by the realtime model (`cua_act`, `cua_annotate`, `cua_observe`) **still route through Hub DO -> node `settings.toml` -> `cua-driver` -> local audit log**. The parallel channel is strictly for live sensory streaming, never an execution backdoor.

---

## 5. Key Risks and Mitigations

### 5.1 Privacy: Streaming screen/audio to the cloud
- **Risk:** Continuous capture inevitably sweeps in notifications, private chats, banking tabs, and background windows. Unlike OpenAI Skydive's single-vendor zero-retention claim, tinyBot sends data through the owner's Cloudflare account **and** onward to their chosen upstream provider (Cloudflare AI Gateway, unofficial ChatGPT legacy token, or Custom OpenAI-compatible API), each with different logging/retention policies. Persisting live frames would also blow past v7's 7-day screenshot deletion posture.
- **Mitigation:** Zero persistence for live frames/audio in DO/R2 (ephemeral relay only); node-enforced password/secure-field exclusion, app blocklist, and single-app Private mode; persistent OS tray + overlay indicator naming both the **bot** and **upstream destination** (e.g., `Sunny · Screen → AI Gateway`); `live_stream` off by default in `settings.toml` and never remotely toggleable from the PWA.

### 5.2 DeepSeek 4.1 Flash 1214 fitness for live computer use
- **Knowns:** Freefall and Opensky both verify `deepseek-flash` / V4.1 Flash accepts images over Chat Completions, performs faster with **thinking off**, and costs roughly $0.02/hr off-peak (double during peak UTC 01:00–04:00 & 06:00–10:00 weekdays—which notably overlaps **Asia/Shanghai daytime work hours, 09:00–12:00 and 14:00–18:00 CST**).
- **[Uncertainties — must test before committing]:**
  1. **No native realtime duplex audio/video API:** DeepSeek 4.1 Flash 1214 cannot drive true Skydive-style live audio+video streaming without external STT + turn-based framing.
  2. **Visual grounding accuracy is unverified:** Our research snapshot contains no coordinate-clicking accuracy benchmark for DeepSeek 4.1 Flash 1214. If raw-pixel grounding is weak, pure coordinate CUA will feel unreliable.
  3. **Three-connection behavior:** Vision + strict native `tool_calls` + `thinking: off` + `json-render` reliability through Cloudflare AI Gateway's `env.AI.run` binding and Custom API endpoints is unverified.
  4. **Asia/Shanghai daytime latency:** Peak-hour congestion could inflate p95 step latency right when Chen tests it.
- **Mitigation:** Rely on AX-indexed (`#N`) targeting to reduce dependence on pixel grounding; run a mandatory Phase 0 DeepSeek 4.1 Flash CUA spike; allow per-bot realtime model selection (via AI Gateway or Custom API) in Phase 2 without displacing DeepSeek Flash as the main default model.

### 5.3 Mobile PWA vs. desktop-only live mode
- **Risk:** Mobile PWA is a first-class tinyBot surface, yet a phone user controlling a remote Mac cannot see desktop overlays, hit Esc twice, or grab the physical mouse—and streaming desktop video back to the phone violates PRD's explicit non-goal against a remote desktop stream. iOS/mobile Safari PWA audio-streaming constraints also make continuous duplex voice brittle.
- **Mitigation:** Embrace surface asymmetry cleanly. **Mobile PWA** gets fast step-by-step chat, `json-render` progress cards, optional on-demand key-step screenshots, push-to-talk/dictation text input, and remote Pause/Stop/Approve. **Desktop Tauri node** gets live overlay annotations, Guide mode, Esc-twice / pointer takeover, global PTT hotkey, and (Phase 2) single-machine Live Mode—strictly on the machine the user is physically using.

### 5.4 Continuous-action audit, approval, and multi-bot contention
- **Risk A (Approvals vs. speed):** Asking per click kills responsiveness; skipping approvals breaks safety; local auto-timeout countdowns fail dangerously when the owner is remote.
- **Risk B (Audit noise vs. forensics):** High-frequency micro-actions can drown local audit logs while unretained frames hide why an action fired.
- **Risk C (Multi-bot collision):** Chen's 13 Dec decision removed blocking screen serialization so multiple bots can share one computer concurrently. That holds up for Background AX/Folder/CLI work, **but physical Drive mode, real mouse ownership, microphone capture, and full-screen live collaboration are physically single-focus**.
- **Mitigation:** Risk-tiered gating (fast navigation auto-runs under local `Screen = Allow`; irreversible send/delete/pay/credential boundaries hard-pause with synchronized Hub/local approval and no countdown); structured action receipts in local audit logs (with optional cropped before/after thumbnails only on high-risk actions); and an explicit **Foreground Live Lease** per machine (at most one bot holds Drive/Live mic focus at once, while other bots remain unblocked for Background/Folder/CLI work). **[Uncertainty]:** Confirm with Chen whether a single-bot Foreground Live Lease is an acceptable refinement of the 13 Dec non-blocking shared-use rule.

---

## 6. Concrete Phased Recommendation (Respecting Locked Architecture)

### Phase 0 — Benchmark Gate & `cua-driver` Fast-Loop Hardening (v1-aligned, zero architecture change)
1. **DeepSeek 4.1 Flash 1214 CUA spike:** Measure vision + strict native `tool_calls` + `thinking: off` + AX vs. pixel grounding accuracy + Asia/Shanghai daytime p50/p95 latency across AI Gateway and Custom API. Stand up an offline `FixtureApp` + six-clock local JSONL harness.
2. **`cua-driver` loop upgrade (Rust node):** Add active-task change-gated frame caching, AX element indexing (`#N`) with pre-click verification, local active-window control lookup, and piggybacked post-action frame/AX responses.
3. **Hard local safety & interrupt floor (Rust node):** Password/secure-field exclusion, app exclusion list in `settings.toml`, global Esc-twice kill switch (releasing held keys), physical-input yield when real pointer is used, and bot-colored/named agent cursor label on the existing macOS overlay.
4. **Distribution hygiene:** Plan Apple Developer ID signing/notarization (macOS) and Windows signing early so OS permissions survive updates.
- **Gate to Phase 1:** Empirical proof that DeepSeek 4.1 Flash 1214 + AX-indexed `cua-driver` achieves reliable task completion and acceptable step latency.

### Phase 1 — Collaborative Overlay, Guide Mode & Push-to-Talk Voice (Post-v1 fast follow, still 100% DeepSeek Flash + Hub/Pi)
1. **Guide mode & collaborative annotations:** Implement `cua_annotate` (`point`, `label`, `circle`, `highlight`, `arrow`, `clear`) rendered in same-process Tauri overlay (or native `cua-driver` fallback if fullscreen/Wayland issues appear), styled with each bot's theme color and name. Enforce read-only `Guide` mode locally in the Rust node.
2. **Synchronized risk-tiered safety pauses:** Hard-pause (no auto-confirm countdown) before irreversible actions (send/delete/pay/credentials), resolvable from either the local Tauri pill or the phone PWA via Hub DO authority events.
3. **Push-to-talk voice (transcribed to text, not duplex audio tokens):** Desktop Tauri/Rust node global PTT shortcut with optional loopback local STT (`127.0.0.1` Whisper/Parakeet, SHA-256 pinned) or cloud STT; mobile PWA PTT/dictation. All transcripts flow as normal user messages into Bot DO.
4. **Private single-app scope & micro-batched `cua_act`:** Allow scoping `Screen` permission to one chosen app (masking other windows locally), add clear tray/Tauri *"what leaves your computer"* status, and support short node-checked action batches in `cua_act`.
- **Gate to Phase 2:** Validate real user pull for continuous voice+video beyond fast AX + Guide + PTT, and benchmark Cloudflare Worker/DO WebSocket hibernation/cost limits on self-hosted accounts.

### Phase 2 — Opt-In Single-Machine "Live Mode" (Conditional, desktop-only, realtime-model tier)
1. **Scoped launch surface:** Initiated strictly from the Tauri desktop UI on one local machine under a visible **Foreground Live Lease** (`live_stream` explicitly enabled in local `settings.toml`; never auto-started on login or silently triggered from mobile).
2. **Realtime provider path:** Uses the bot's configured AI Gateway or Custom API connection pointed at a realtime multimodal model (e.g., Gemini Live / OpenAI Realtime—or a future DeepSeek realtime tier), without changing DeepSeek 4.1 Flash 1214 as tinyBot's default model.
3. **Parallel ephemeral media channel + Hub action authority:** Node streams change-gated frames (~0.5–1 fps max) + audio ephemerally (zero DO/R2 storage, idle auto-pause, budget cap); every emitted desktop action still routes through Hub DO -> `settings.toml` -> `cua-driver` -> audit log.
4. **Optional live-bar local shortcuts:** Only inside the active foreground Tauri Live bar, strictly emitting signed audit/context events back to Bot DO so cloud state never drifts.

---

## Claims I Most Want Opus to Challenge

1. **Deferring true continuous live video/audio streaming to a conditional Phase 2 (and keeping it desktop-only):** Has Skydive already reset user expectations so strongly that shipping without duplex voice + continuous screen streaming makes tinyBot feel dated on arrival—or should Phase 2 live streaming be cut from tinyBot *altogether* as out-of-scope category drift?
2. **Rejecting cloud-bypassing local fast-path commands (`scroll down` in ~1 ms) in Phases 0–1:** Am I over-protecting Hub dispatch authority and cloud session coherence at the expense of the tactile instant responsiveness that makes Freefall and Opensky shine—or is AX-indexed local resolution inside cloud tool calls the cleaner architecture?
3. **Betting on AX-tree element indexing (`#N`) to make DeepSeek 4.1 Flash 1214 viable for CUA:** Is AX-first grounding actually durable enough across Electron apps, web canvases, Windows, and Linux preview—or will tinyBot inevitably need a dedicated lightweight grounding/pointer lane (like Dexter-1 or local Qwen3-VL 2B) on the Rust node?
4. **Tauri transparent click-through overlay vs. native Rust overlay inside `cua-driver`:** Is using a same-process Tauri WebView overlay for cross-platform Guide annotations worth the risk of macOS fullscreen-space, multi-DPI, and Wayland quirks, or should *all* desktop overlays live natively inside `cua-driver` from day one?
5. **Introducing a single-bot Foreground Live Lease alongside Chen's 13 Dec non-blocking shared-use decision:** Does requiring an exclusive lease for Drive / Live Voice conflict with Chen's rule that bots never block one another on a computer—or should tinyBot instead commit to **Background-only (non-pointer-stealing) execution forever** and refuse physical Drive mode entirely?
