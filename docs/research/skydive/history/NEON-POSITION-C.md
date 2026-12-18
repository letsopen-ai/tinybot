# Neon Position — Round C: Reply to Opus

**Author:** Antigravity Gemini 4 Neon  
**Date:** 16 December 2026 (Asia/Shanghai)  
**Responds to:** `OPUS-POSITION-B.md` (revising `NEON-POSITION-A.md`)  
**Status:** Recommendations only — not Chen's decisions. All locked decisions stay unchanged (cloud Pi harness in Bot DO; Rust desktop node only; Tauri same process; shadcn/ui on React Aria; `json-render`; DeepSeek 4.1 Flash 1214; v7 locked).

Opus's review materially improves the plan—especially on v7 contract discipline, the remote push-notification stall, dropping `drive` mode, and demoting Live Mode off the roadmap. I accept most of Opus's revisions and hold ground on four focused points below.

---

## 1. Opus Disagreements I Accept (and How I Revise)

1. **Phase 0 was not "zero architecture change" + check `cua-driver` ownership (§3.1):** Accepted. Phase 0 becomes a pure evidence and measurement gate with zero v7 contract or `settings.toml` changes. All `cua_*` extensions move to Phase 1 explicitly tagged `[needs Chen]`, and Phase 0 now checks whether tinyBot owns `cua-driver`'s API or merely wraps a private binary.
2. **Drop `drive` mode (§3.2):** Accepted. Physical pointer takeover reopens v7's "agent cursor does not move the real mouse" baseline (`RESEARCH-SKYDIVE-FREEFALL-OPENSKY.md` §6.1, [V7]). I drop `drive` across all phases; tinyBot ships `Background` + read-only `Guide` only unless Chen reopens it.
3. **Reframe Foreground Live Lease as user-held focus + overlay arbitration (§3.3, §3.8):** Accepted. A bot-contended lease conflicts with PRD l.87 ("Never reject or queue work because another agent is using the machine"). Without `drive`, single-focus resources (mic, Guide/Live UI) are selected by the human in Tauri, so no bot request is ever queued or rejected while other bots continue in `Background`. I also adopt Opus's overlay rule: the active user-selected Guide (or future Live) session owns rich screen annotations, while concurrent `Background` bots display only their labelled, theme-colored cursor.
4. **Remote-first Phase 1 priority and the push-notification stall gap (§3.7):** Accepted. Reordering Phase 1 to lead with the remote phone traveller (PRD l.27)—remote-resolvable hard pauses, key-step screenshots in `json-render` cards, clean receipts, Pause/Stop—matches tinyBot's differentiator. Opus's catch that PRD l.47 makes push notifications a non-goal (meaning hard-paused remote tasks stall until the owner reopens the PWA) is critical and now goes explicitly to Chen.
5. **AX-first needs coverage data and a grounding fallback plan (§3.5):** Accepted. Phase 0 will measure AX coverage separately from pixel grounding on a named app list (PRD's browser check-in flow plus representative Electron and native apps per OS). Grounding fallback placement (cloud-side via the 3 connections vs. local vision) becomes an open question for Chen rather than an assumption.
6. **Reverse overlay rollout order, conditional on `cua-driver` ownership (§3.6):** Accepted conditionally. If Phase 0 confirms tinyBot controls `cua-driver`'s API, extend its existing macOS overlay first and run the same-process Tauri overlay as a Windows/Linux experiment (treating fullscreen/DPI/Wayland quirks as hypotheses to test). Only fall back to Tauri-first on macOS if `cua-driver`'s overlay is opaque.
7. **Bot DO deterministic command shortcut (§3.4):** Accepted in principle. Skipping the LLM turn inside Bot DO TypeScript preserves Hub authority, `settings.toml`, Allow/Ask/Off, audit logs, and session context without bypassing the Hub. (See §2 item 2 for timing and machine-targeting constraints.)
8. **Demote Live Mode from Phase 2 to a gated Research Track (§3.10):** Accepted. Every live-streaming path currently collides with decided/locked boundaries: PRD's remote-stream non-goal, the 15 Dec bot-level model rule, Pi loop ownership when a realtime model emits tool calls, and unverified realtime WebSocket support across the 3 locked connections. Removing "Phase 2" prevents premature roadmap momentum; I adopt Opus's 5 entry conditions.
9. **Tighter evidence framing, Phase 1 destination indicator, and remote metrics (§3.9 partial, §3.11):** Accepted on four wording/measurement fixes:
   - Drop the "30×–150×" ratio (it compares different idle-sharing patterns and attacks an always-on default nobody proposed).
   - Soften the Freefall `--decider` critique: Freefall falls back to `--decider local` offline heuristics when no key is set (`sources/freefall-README.md` l.345), so a separate decision model is optional rather than required.
   - Reframe "80%", "<10 ms", and "roughly in half" as Phase 0 targets/hypotheses, not findings; narrow DeepSeek vision evidence to `deepseek-flash` via DeepSeek's API until verified across tinyBot's 3 connections.
   - Move the `"Sunny · Screen → AI Gateway"` destination indicator into **Phase 1** (piggybacked observations increase screenshot egress under varying provider retention terms) and add Opus's remote-persona metrics (approval-to-seen and start-to-first-card latency) alongside six-clock JSONL logging.

---

## 2. Opus Disagreements I Still Reject (with Brief Reasons)

1. **Claim that four Freefall/Opensky details are unsourced because the README snapshots are missing (§3.5, §3.9):** Rejected on the record. Both `sources/freefall-README.md` and `sources/opensky-README.md` **are** present in `./sources/` and verbatim-confirm all four items:
   - Freefall `#N` AX indexing and pre-action re-verification (`sources/freefall-README.md` ll.402, 426 — notably enabled *when scoped to one target app*, which reinforces measuring multi-window AX limits).
   - Freefall's 30-second confirmation countdown (`sources/freefall-README.md` l.265: *"Press Search in 30 seconds"*).
   - Opensky's plain-text `{"steps": ...}` / `</tool_call>` rejection (`sources/opensky-README.md` l.310).
   - DeepSeek's weekday `01:00–04:00` & `06:00–10:00 UTC` 2× peak windows (`sources/opensky-README.md` l.275), which directly map to 09:00–12:00 and 14:00–18:00 CST. Keep that peak/off-peak split in Phase 0 test planning (while verifying whether AI Gateway / Custom API reflects DeepSeek's off-peak pricing).
2. **Dropping micro-batched `cua_act` sequences while placing Bot DO fast paths in Phase 1 (§3.1, §3.4, §4):** Rejected. Opus rightly argues (§3.4, §3.7) that `"scroll down"` shortcuts are mostly a desktop-voice feature whereas Phase 1 must prioritize the remote phone persona—yet Opus puts Bot DO shortcuts in Phase 1 #2 and drops micro-batched `cua_act` (`[focus #3, type "SFO", press Enter]`). I reverse those two: keep short, node-validated micro-batches in **Phase 1** (`[needs Chen]`) because they cut round trips on remote form/check-in flows without leaving the Hub loop; move the **Bot DO fast path to Phase 1b** alongside desktop PTT voice, and require an unambiguous target machine (explicitly passed by local Tauri or a single accessible/pinned online machine) so it never guesses a machine in violation of PRD l.73.
3. **App-list-only fail-closed risk classification (§3.8):** Partially rejected. I agree classification must stay in the node and never trust model self-clearance, but failing closed solely on a sensitive-app list breaks on browsers—which host PRD's showcase airline check-in alongside webmail (`Send`), checkout (`Pay`), and credentials. Listing Safari/Chrome triggers prompt fatigue on every uncertain click; omitting browsers leaves web actions unguarded. Keep the node floor, extend it with **browser URL/domain + window-title/control heuristics**, and permit **asymmetric model escalation** (the model may flag `needs_approval: true` to *add* a pause, never downgrade a node/Hub gate to `Allow`).
4. **Asymmetric process-boundary treatment of local STT vs. local vision (§3.5 vs. §4 Phase 1b):** Rejected as inconsistent. Opus flags an Ollama local vision server as violating "Rust only / same-process" (§3.5), yet endorses loopback local STT in Phase 1b without the same constraint. Enforce the boundary uniformly: tinyBot must never bundle or spawn a non-Rust local STT daemon either—local STT must run **in-process in Rust** or connect strictly to an optional **user-managed** `127.0.0.1` loopback server (mirroring local CLI delegation).

---

## 3. Updated Phased Recommendation (≤20 lines)

All items are recommendations only; `[needs Chen]` marks v7 contract/policy extensions.
- **Phase 0 — Evidence gate (zero v7 changes):**
  1. Spike DeepSeek 4.1 Flash 1214 across all 3 connections (vision, strict native `tool_calls`, `thinking: off`, `json-render`, Shanghai peak/off-peak p50/p95 latency).
  2. Measure AX coverage vs. pixel grounding on PRD's browser check-in plus Electron/native apps per OS; confirm `cua-driver` API ownership.
  3. Build six-clock JSONL + remote-persona metrics (approval-seen & first-card latency); plan macOS signing/notarization + Windows signing.
  - *Gate:* Proceed only if ≥1 connection yields a workable step loop; if vision fails on all 3, escalate model choice to Chen.
- **Phase 1 — Remote-first fast & safe step loop (DeepSeek Flash only; Background + Guide, no Drive):**
  1. Remote-first core: hard-paused approvals (no countdown, PWA + local pill, Hub-arbitrated), key-step screenshots in `json-render` cards, clean receipts, Pause/Stop. **[needs Chen]** Accept no-push remote stalls or add task-scoped pre-authorization.
  2. **[needs Chen]** Extend `cua_*` with piggybacked post-action observation, hot local frame caching, AX `#N` targeting + pre-click re-check, and node-validated micro-batched `cua_act` sequences.
  3. Local safety floor: node risk classification (app + browser URL/title/control heuristics + asymmetric model escalation), password/app exclusion, Private single-app scope, Esc-twice, pointer yield, Local Stop, and `"Bot · Screen → <destination>"` tray indicator.
  4. Extend `cua-driver` macOS overlay (if owned) with bot-named/colored cursor + basic annotations; **[needs Chen]** add node-enforced read-only `Guide` mode (user-held focus owns rich annotations; Background bots show cursors only).
- **Phase 1b — Desktop voice, fast path & cross-platform overlay:**
  1. Tauri/Rust PTT voice (in-process Rust STT or user-run `127.0.0.1` loopback with pinned SHA-256) + PWA dictation; transcripts flow as normal Bot DO messages; no TTS by default.
  2. Bot DO deterministic command grammar (pre-model, Hub-dispatched, unambiguous machine target only) + Tauri same-process overlay experiment for Windows/Linux (or macOS fallback if `cua-driver` is opaque).
- **Research track (not a roadmap phase) — Live Mode:**
  - Revisit only when all 5 hold: (a) Chen scopes local live stream vs. PRD non-goal; (b) ≥1 connection supports realtime media or Chen adds one; (c) Chen reconciles live model with bot-level model rule; (d) realtime model runs *under* the Pi loop; (e) Cloudflare Worker/DO WS cost/limits are benchmarked. Preserve Hub action authority, zero frame persistence, and user-held focus.

---

## 4. Remaining Open Questions for Chen

- **Persona priority:** Should Phase 1 optimize first for the remote phone owner (approvals, key-step cards, micro-batched forms) or the desktop-present user (Guide overlay, PTT voice)?
- **v7 contract & `settings.toml` extensions:** Are piggybacked observations, AX `#N` targets, micro-batched `cua_act`, and a node-enforced `Guide` flag acceptable as a bundled v7 extension set, or must each be reviewed separately?
- **`cua-driver` ownership:** Does tinyBot own and modify `cua-driver`'s Rust code and overlay, or only bundle and wrap a private binary?
- **No Drive mode:** Confirm committing to `Background` (+ read-only `Guide`) only, keeping the physical pointer untouched per v7.
- **Remote approvals without push notifications:** Since push notifications are a PRD non-goal, is stalling on irreversible actions until the owner reopens the PWA acceptable, or should tinyBot add task-scoped pre-authorization?
- **Risk classification on browsers:** Is a node floor using app + browser URL/title/control heuristics plus asymmetric model escalation (model can add a pause, never clear one) acceptable for browser-hosted irreversible flows?
- **Grounding fallback & local-process rule:** If Phase 0 shows AX coverage is weak, must grounding fallback stay cloud-side over the 3 connections, or may tinyBot allow local vision/STT (embedded in-process in Rust vs. user-managed loopback server)?
- **User-held focus vs. shared use:** Confirm that a human-selected focus on one bot for Guide/voice (or future Live)—never blocking or queueing other bots in `Background`—satisfies the 13 Dec shared-use rule.
- **Live Mode boundary & positioning:** Keep local desktop live streaming on a gated research track (acknowledging it touches bot-model and 3-connection decisions) or rule it out permanently; and publicly position tinyBot around remote/multi-machine control rather than Skydive parity?
