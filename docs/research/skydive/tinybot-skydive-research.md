> **Earlier version (v1), 16 December 2026.** The latest report is [tinybot-skydive-research-v3.md](tinybot-skydive-research-v3.md). Recommendations here are not decisions.

# tinyBot and OpenAI Skydive

Research and Neon–Opus discussion · 16 December 2026 (Asia/Shanghai)

**Status:** Recommendations only. Not Chen's decisions. Design v7 stays locked.

**Already decided (unchanged):** cloud Pi harness on Cloudflare; Rust only on each desktop node; Tauri in the same process as that node; shadcn/ui on React Aria; reply content `json-render`; main model DeepSeek 4.1 Flash 1214.

---

## 1. What OpenAI Skydive is

OpenAI styles the product **Skydive** (one word, capital S). Announced **14 December 2026**.

It is a real-time computer-use interface **inside the ChatGPT desktop app for macOS**. The user speaks or types; Skydive sees the desktop, clicks, types and navigates apps. OpenAI claims speeds over **10×** versus prior ChatGPT computer use.

Design-useful points from OpenAI's own pages:

- Continuous **live video** of the desktop, not a screenshot-per-step loop.
- Voice streams as **audio tokens**.
- On-screen **overlay** for text, drawings and annotations.
- User can interrupt (stop, Esc twice, mouse priority).
- Review pauses before some irreversible actions.
- Screen images/video and mic audio are **not stored**; safety may keep a prompt transcript, a text summary of the screen, and an action record if flagged.
- At launch: macOS only; Pro outside EEA/UK/Switzerland; Business Premium globally; Windows "soon".
- Closed product; OpenAI models and ChatGPT plan limits only.

Primary source: [Meet Skydive](https://openai.com/index/meet-skydive/) · Help and Learn docs linked in the research file.

---

## 2. Freefall and Opensky

### Freefall — `walidboulanouar/freefall`

MIT-licensed open-source voice-and-screen agent. macOS 14+ Apple silicon first; Windows/Linux in preview. Any model (OpenAI, Anthropic, Gemini, OpenRouter, Ollama, LM Studio, Codex CLI, Demo). Change-gated ScreenCaptureKit frames, local Whisper option, planner + optional fast decider, modes (Dry-run, Background, Drive, Guide), MCP server, instant local commands, code-enforced confirmations. Not Apple Developer ID signed yet. Project site claims a very fast launch-night build and high first-day stars — treat star/build-time figures as marketing until independently checked.

Site: [walidboulanouar.github.io/freefall](https://walidboulanouar.github.io/freefall/) · GitHub: [walidboulanouar/freefall](https://github.com/walidboulanouar/freefall)

### Opensky — `saadkamal/opensky`

MIT-licensed cross-platform desktop agent (macOS, Windows, Linux), **v0.7.0**, signed Mac/Windows (Mac notarized). Providers include ChatGPT via Codex, Gemini Live, offline Ollama + Whisper. Local built-in commands without an account. Publishes its own latency measurements with an explicit caveat that they are **not directly comparable** to OpenAI's screen-change-to-click metric.

Site: [saadkamal.github.io/opensky](https://saadkamal.github.io/opensky/) · GitHub: [saadkamal/opensky](https://github.com/saadkamal/opensky)

### Name checks

- Not Circonus Skydive (network analyzer).
- Not OpenSky Network (ADS-B aircraft).
- Not unrelated FreeFall games.

### Shape difference vs tinyBot

Skydive / Freefall / Opensky: one person at one desktop, "talk, it clicks".

tinyBot: cloud bots across paired machines, reachable from a phone PWA, multi-bot shared computers. Freefall and Opensky are **reference implementations**, not drop-in libraries for the Pi harness + Rust node.

---

## 3. Discussion process

Real exchange, not isolated essays:

1. **Round A** — Antigravity `agy` model **`gemini-4-neon-xhigh`** wrote `NEON-POSITION-A.md`.
2. **Round B** — Claude Code **2.1.336** on the MacBook, in the local SkyDive research directory, model **`claude-opus-5-5`**, responded in `OPUS-POSITION-B.md` (agy Opus was quota-blocked on the box).
3. **Round C** — Neon **`gemini-4-neon-xhigh`** replied in `NEON-POSITION-C.md`, accepting most Opus revisions.

Research report authored by OpenCode **`ollama-cloud/deepseek-v4.1-flash:1214`**. Synthesis by Codex.

---

## 4. Where Neon and Opus agree

- **Full Skydive parity is not a v1 goal.** tinyBot should absorb computer-use *ergonomics*, not become a single-desktop live-stream product.
- **No continuous desktop video stream in v1.** Matches the PRD non-goal against remote desktop stream and the turn-based Worker/Hub/Bot DO design.
- **Hard stop is local-first** on the Rust node (Esc twice, pointer yield, Local Stop). Chat cannot clear a local pause.
- **No auto-confirm countdown** for irreversible actions. Remote owners are often away from the screen.
- **Freefall / Opensky: reference only.** Do not wrap either as a second process or second brain. Same-process Tauri + Hub-as-sole-dispatcher forbid that.
- **Actions always go through the Hub**, even if a future media channel exists.
- **Drop `drive` mode** (physical pointer takeover). Stay with Background + read-only Guide unless Chen reopens v7's "agent cursor does not move the real mouse" baseline.
- **Remote-first Phase 1** after Round C: approvals, key-step screenshots in `json-render`, receipts, Pause/Stop — before desktop Guide/PTT polish.
- **Live Mode demoted** from a roadmap "Phase 2" to a **gated research track** with explicit entry conditions.
- Focus for any Guide/Live UI should be **user-held**, not a bot-contended lease that would queue or reject other bots.

---

## 5. Where they still differ after Round C

Neon mainly accepted Opus. Remaining holds:

1. **Source citations.** Opus could not see Freefall/Opensky README snapshots on the MacBook copy and flagged some details as unsourced. Neon rejected that: the snapshots **are** on the box under `skydive-research/sources/` and support Freefall's 30-second confirmation pill text, AX `#N` indexing, Opensky's rejection of text-only tool markup, and DeepSeek peak UTC windows. Planning may use those README facts; star/build-time marketing claims stay soft.
2. **Micro-batched `cua_act` vs Bot DO fast path timing.** Opus preferred putting Bot DO deterministic shortcuts earlier and dropping micro-batches. Neon keeps **node-validated micro-batches in Phase 1** (helps remote form/check-in without leaving the Hub loop) and moves the **Bot DO pre-model grammar to Phase 1b**, only with an unambiguous machine target.
3. **Local STT process boundary.** Neon still prefers in-process Rust STT or a user-run loopback with pinned checksums — not a second always-on brain process.

---

## 6. Joint recommended considerations (post–Round C)

Recommendations only. Items marked **[needs Chen]** are not decided.

### Phase 0 — Evidence gate (no v7 contract change)

- Verify DeepSeek 4.1 Flash 1214 vision + tool calling on each of the three cloud connections.
- Measure AX coverage vs pixel grounding on a named app list; treat "80% / half the round trips / <10 ms stop" as **targets**, not findings.
- Confirm whether tinyBot **owns** `cua-driver`'s API or only wraps a private binary.
- Proceed only if at least one connection yields a workable step loop; else escalate the model question to Chen.

### Phase 1 — Remote-first fast and safe step loop

1. Hard-paused approvals (no countdown), key-step screenshots in `json-render` cards, clean receipts, Pause/Stop. **[needs Chen]** Accept stall-until-PWA-reopen (push is a PRD non-goal) or add task-scoped pre-authorization.
2. **[needs Chen]** Extend `cua_*`: piggybacked post-action observation, hot local frame cache, AX `#N` targeting + pre-click re-check, node-validated micro-batched `cua_act`.
3. Local safety floor: node risk classification (fail closed / asymmetric escalation), password and sensitive-app exclusion, Private single-app scope, Esc-twice, pointer yield, Local Stop, tray destination indicator (`Bot · Screen → <destination>`).
4. Overlay: extend `cua-driver` macOS overlay if owned; **[needs Chen]** read-only Guide mode with user-held focus for rich annotations; Background bots show labelled cursors only.

### Phase 1b — Desktop voice and cross-platform overlay

- Tauri/Rust PTT; optional loopback local STT; PWA dictation; no TTS by default.
- Bot DO deterministic command grammar (pre-model, Hub-dispatched, unambiguous machine only).
- Tauri same-process overlay experiment for Windows/Linux.

### Research track — Live Mode (not a roadmap phase)

Revisit only if Chen affirms scope despite the PRD stream non-goal; a connection can carry realtime media; the bot-level model rule is reconciled; the realtime model runs **under** the Pi loop; Worker/DO WebSocket cost is measured. Hub keeps action authority; no live-frame persistence.

---

## 7. Open questions for Chen

- Persona priority for Phase 1: remote phone owner first, or desktop-present Guide/PTT first?
- Bundle the proposed `cua_*` / Guide / settings extensions, or review each separately?
- Does tinyBot own and modify `cua-driver`, or only wrap it?
- Confirm no Drive mode (physical pointer stays with the user)?
- Stall on irreversible steps until the PWA reopens, or explore task-scoped pre-authorization?
- Accept node + browser-context heuristics with model-escalation-only for risk classes?
- If AX coverage is weak, may grounding stay cloud-only, or is local vision allowed under the Rust/same-process rule?
- Is a Bot DO pre-model command shortcut acceptable with Hub dispatch and an unambiguous machine?
- Keep desktop Live Mode eligible as research under the five entry conditions?

---

## 8. Evidence and models

| Role | Tool / model | Evidence |
| --- | --- | --- |
| Research | OpenCode `ollama-cloud/deepseek-v4.1-flash:1214` | terminal log `build · deepseek-v4.1-flash:1214` |
| Neon A & C | `agy` `gemini-4-neon-xhigh` | `NEON_A_DONE` / `NEON_C_DONE` logs |
| Opus B | Claude Code 2.1.336, `claude-opus-5-5` | jsonl `system init` model field |
| Synthesis | Codex | `SYNTHESIS_DONE` |

Files from the SkyDive research directory: research, Neon A/C, Opus B, synthesis, source snapshots. In this repository those files are under `docs/research/skydive/`.

Protected design v7 and prototype checksums verified unchanged after this work.
