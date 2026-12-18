# tinyBot and OpenAI Skydive

Research and Neon–Opus discussion · updated 17 December 2026 (Asia/Shanghai)

**Status** — Recommendations only. Chen has made no decisions on these proposals. Design v7 stays locked.

**Already decided (unchanged)**

- Cloud Pi harness on Cloudflare
- Rust only on each desktop node
- Tauri in the same process as that node
- shadcn/ui on React Aria
- Reply content in `json-render`
- DeepSeek 4.1 Flash 1214 as the main model

---

## 1. What happened since v2

On 17 December Chen asked Neon to review Opus's Round D (“Neon, look again”). Antigravity Gemini 4 Neon used `agy gemini-4-neon-xhigh` to inspect the live repositories and Cloudflare docs. Both live reviews were read-only. Neither reviewer ran the projects.

**Start with the owner on a phone.** Let them see what a bot is about to do, approve one action and stop it. If they respond minutes later, Neon wants the node to check that the same target is still there.

Round E also changes the first experiment. Two connections give tinyBot three ways to try DeepSeek, each with its own billing or request details.

---

## 2. What OpenAI Skydive is

OpenAI announced [Skydive](https://openai.com/index/meet-skydive/) on 14 December 2026 inside the ChatGPT desktop app for macOS. Speak or type, and it can see the desktop, navigate apps, click and type. OpenAI claims over 10× the speed of earlier ChatGPT computer use.

Skydive takes continuous desktop video and streams voice as audio tokens. An overlay shows text, drawings and annotations. Users can stop it, press Esc twice or take priority with the mouse. Some irreversible actions pause for review.

OpenAI says it does not store screen images, video or mic audio. For flagged activity, safety records may include a prompt transcript, screen summary and action history.

---

## 3. Freefall and Opensky

Both projects were about three days old at Opus's 17 December check. Both use the MIT licence. Both live repositories had moved beyond the 16 December snapshots.

### [Freefall](https://github.com/walidboulanouar/freefall/tree/4ddb9ab) — Round D and E `4ddb9ab`

A voice-and-screen agent built first for Apple silicon Macs running macOS 14+. Windows and Linux are in preview. It captures frames when the screen changes, supports several model providers and checks commands before execution. Modes include Dry-run, Background, Drive and Guide.

### [Opensky](https://github.com/saadkamal/opensky/tree/v0.8.0) — v0.8.0 at Round D

A desktop agent for macOS, Windows and Linux with local commands, Codex, Gemini Live and offline options. Since the v0.7.0 snapshot it has added numbered controls, local workflows and approval settings. Its latency figures use a different measure from Skydive's screen-change-to-click time.

### What transfers to tinyBot

These products centre on someone sitting at one desktop. A tinyBot owner may be on a phone while several bots share a paired computer.

Use both projects as references. Keep planning in the cloud Pi loop and all action dispatch in the Hub. Avoid wrapping either agent or adding continuous desktop video to v1.

---

## 4. How the discussion ran

- **A** — Neon (`agy gemini-4-neon-xhigh`) proposed a tinyBot plan.
- **B** — Opus (Claude Code 2.1.336, `claude-opus-5-5` on the MacBook) challenged the evidence and prioritised remote use.
- **C** — Neon (`agy gemini-4-neon-xhigh`) defended the snapshot citations and early batches.
- **D** — Opus (Claude Code 2.1.336, `claude-opus-5-5` on the MacBook) checked snapshots and live code and adopted early batches.
- **E** — Neon (`agy gemini-4-neon-xhigh`) reviewed D, checked both repos again and investigated Gateway routes.

**Opus has not seen or replied to Round E.** The shared recommendations below reflect overlap through D that Neon endorsed in E. New details from E remain Neon's proposals.

---

## 5. What Neon accepted from Round D

**The citations held up.** Opus withdrew the sourcing objection. All six README references matched the snapshots. Pin future comparisons to commits or tags.

**Freefall times out to NO.** The desktop pill defaults to 10 seconds. The planner asks for 60 seconds and the shorter wait wins. The 30-second example was image alt text. A short refusal could still end a task before the owner opens the phone app.

**The legacy token goes to OpenAI.** Neon accepted Opus's reading of the PRD and model connections. The ChatGPT Codex backend uses the owner's ChatGPT plan. Reserve it for an OpenAI fallback.

**Short batches can come first.** Neon accepted all five conditions in D and the Bot DO checks below. Opensky gives Pi a useful example. It displays text resembling a tool call with a hint and executes only native calls.

### Where Neon would adjust D

- **Local yes only.** Apply Freefall's [approval guard](https://github.com/walidboulanouar/freefall/commit/9f629e4) to the desktop pill's yes. Ignore the first half-second and reject the node's own injected input. Log ignored attempts. Never delay No, double Esc or Local Stop.
- **Late approvals.** Show the task deadline on the phone card. Immediately before execution, recheck the numbered control's identity and frame or verify the window and screen. If the target changed, return `stale_target` and do nothing.
- **Coordinates.** Compare raw pixels and a 0–1000 grid on cropped windows, full displays, high-DPI screens and multiple monitors.
- **Background.** Bind each capture and action to one app, preferably one window. For Mail → Safari, show the change explicitly and check local app rules before binding again. One app can still contain several browser or terminal tabs.
- **Batches.** Carry held keys, typed text and focus forward in order. A modifier in one step can change the next key's meaning. Check for a missing visual effect only when the UI should visibly change. An unchanged screen cannot establish that a payment failed. Never retry automatically. Record skipped steps and the reason for stopping.

---

## 6. What Round E corrected

### Return can search or load a page

Round D and v2 overstated when Return must ask. The **17 December 2026 orchestrator spot-check** confirmed that Freefall's [search_or_address_field()](https://github.com/walidboulanouar/freefall/blob/4ddb9ab/src/freefall/safety/gate.py#L887-L901) recognises `AXSearchField` and browser address bars. Return there searches or loads a page.

Neon places this check in the final safety layer. Ask when Return may submit text, chat or a form, or when focus is unknown. Exempt verified search fields, address bars and non-chat document editors from this particular prompt.

### Cloudflare hosts the exact model

The same **orchestrator spot-check** confirmed the [Workers AI listing](https://developers.cloudflare.com/ai/models/@cf/deepseek-ai/deepseek-v4.1-flash-1214/) for `@cf/deepseek-ai/deepseek-v4.1-flash-1214`. Cloudflare lists vision, function calling, reasoning and zero data retention. Workers Free billing is unavailable.

- `reasoning_effort` accepts `none`, `low`, `high` (default) or `max`.
- Per million tokens, input costs $0.30, output $1.20 and cached input $0.006.

Neon reads these as flat rates equivalent to DeepSeek's peak prices. Neon also reports that DeepSeek is absent from the third-party Unified Billing list and that `env.AI.run()` rejects unsupported fields with error `7003`. The orchestrator did not verify those two claims.

### Two smaller updates from Neon

Neither was independently spot-checked.

- The “Delete selected” 0.36 note is at [gate.py lines 1642–1646](https://github.com/walidboulanouar/freefall/blob/4ddb9ab/src/freefall/safety/gate.py#L1642-L1646). Lines 372–377 cover Windows shortcuts.
- After Opus checked `555e011`, Neon found [Opensky at ca12072](https://github.com/saadkamal/opensky/tree/ca12072) with cost-based approvals that models can only escalate and bundled, auto-started `whisper.cpp` and `llama.cpp` servers. The earlier user-managed Whisper setup describes v0.8.0.

---

## 7. Recommended sequence after Round E

**[needs Chen]** marks open decisions. Design v7 stays locked.

### Phase 0 — Test the step loop

Keep the v7 contract and `settings.toml` unchanged. Both reviewers recommend Custom API and AI Gateway for DeepSeek. **Neon's revised test matrix** splits Gateway into two routes.

**A · Custom API → `api.deepseek.com`**

Use `deepseek-flash` with `thinking: {"type": "disabled"}`. At the [DeepSeek pricing check](https://api-docs.deepseek.com/quick_start/pricing) the alias served 1214. It can move. Peak rates double on weekdays excluding Chinese public holidays, **09:00–12:00 and 14:00–18:00 Shanghai time**.

**B · AI Gateway → Cloudflare-hosted Workers AI**

Try `@cf/deepseek-ai/deepseek-v4.1-flash-1214` via `env.AI.run` with a Gateway ID and `reasoning_effort: "none"`. Budget at the listed price throughout the day. **[needs Chen]** Allow `@cf/...` IDs alongside `provider/model` in Gateway settings.

**C · AI Gateway → DeepSeek with the owner's key (BYOK)**

Try `deepseek/deepseek-flash` with the stored `default` key alias. Verify direct DeepSeek billing, off-peak savings and whether the binding passes disabled thinking, images and native `tool_calls`. If validation fails, test the Gateway URL or Pi's provider-native path.

**Separate fallback [needs Chen].** Test the ChatGPT legacy token only with an OpenAI model.

### What to measure

- On each DeepSeek route check vision, native tool calls, thinking off, streaming and `json-render` alongside tools. Log the served version on every call.
- Measure median and p95 latency inside and outside peak hours. Log capture, transport, inference, dispatch, app response and feedback locally in JSONL. Time the first phone card and the wait until an approval is viewed.
- On each OS, test browser check-in and named Electron and native apps. Measure AX coverage separately from targeting accuracy. Compare raw pixels with a normalised 0–1000 grid. Test URL visibility and Chromium page accessibility for password masking.
- Check whether tinyBot controls the `cua-driver` API and overlay. Plan Mac signing and notarization and Windows signing for every loaded binary.

Publish methods and results. Proceed only if a DeepSeek route supports a workable loop. Otherwise **[needs Chen]** reopen the model question.

### Phase 1 — Remote owner first

**[needs Chen] Approval and control.** Show key screenshots in `json-render` cards, receipts and Pause/Stop. Show the hold on both the desktop pill and phone PWA. Let the Hub arbitrate explicit approvals from either surface.

**[needs Chen]** Hold until the owner responds or the task times out, then fail closed. Without push, work may stall until the PWA reopens. Consider task-scoped pre-authorization separately.

Use the approval guard with Neon's local-yes limit and late-target check above. Record the risk reason, surface and source (PWA, desktop click, key or AX) in Hub and node receipts.

**[needs Chen] Tool changes.** Return an optional observation with the action result. Cache frames locally during active work and send no unsolicited frames. Add a coordinate-space field only if testing warrants it.

For Background, test Neon's explicit scope changes above. Freefall rechecks each numbered accessibility (AX) target's role, name and frame. Full-screen pixel clicks lack that guarantee. Limit Private capture and `#N` targets to that scope. Cap the list, put topmost dialogs and menus first, omit off-frame elements and recheck before acting.

**[needs Chen] Short `cua_act` batches.** Cap batches at 3–5 actions. In the Bot DO, accept one native tool call per model message and reject duplicate call IDs. Set `parallel_tool_calls: false` where supported. Display text imitating tool calls without dispatching it. Within a call, the node should follow these rules.

1. Run the full risk check for each step.
2. If approval is needed, stop there. Show only that step for approval and discard the remaining steps.
3. If a target is stale or an expected visible change is missing, stop and return an observation.
4. List every executed step in the receipt.

Neon adds the cumulative checks, limited visual checks and skipped-step receipts in §5. Interrupt immediately on real user input, double Esc, Local Stop or loss of the target window.

**[needs Chen] Local safety rules.** Deny dangerous commands. Always ask for sensitive shortcuts. Use local heuristics if scoring fails. Finally check target names and dialog text for risk words in multiple languages, including Chinese. Apply Neon's corrected Return rule in §6.

The model may add a pause but cannot lift one. Use domain cues only to escalate and only if Phase 0 proves them reliable. Keep approvals mandatory for send, pay, delete and credential actions.

Exclude sensitive apps, mask passwords and send no frame if the focused field's password status is unknown. Show `Bot · Screen → <destination>` in the tray.

Keep double Esc, pointer yield and Local Stop on the node. Chat cannot clear a local pause. Leave the physical pointer with the user and omit Drive.

**[needs Chen] Guide and modes.** If accessible, extend the macOS driver overlay. Background bots get labelled, coloured cursors. Only the user's selected read-only Guide may point, label, highlight and clear annotations. Enforce read-only access on the node while other bots continue. Let the user choose Guide and voice focus without queueing or rejecting other bots.

### Phase 1b — Voice, shortcuts and overlays

- Add Tauri/Rust push-to-talk with partial transcripts and PWA dictation. Send transcripts as ordinary Bot DO messages. Leave spoken replies off by default.
- **[needs Chen]** Apply one rule to local speech and vision. Offer in-process Rust with pinned, checksummed models or a user-installed loopback service that tinyBot never starts. Refuse redirects and show a local-service indicator. Review any new bundled non-Rust helper separately.
- **[needs Chen]** Let Bot DO TypeScript match fixed commands before inference only with an explicit target or one unambiguous accessible or pinned online machine. Preserve Hub dispatch, Allow/Ask/Off, audit and session context.
- Test same-process Tauri overlays on Windows and Linux for fullscreen, DPI and Wayland behaviour. Try this on macOS if the driver overlay is inaccessible.

### Live Mode — Research only

Revisit only when all five conditions hold.

1. **[needs Chen]** Define desktop collaboration scope given the PRD's remote-streaming exclusion.
2. Verify realtime media on an existing connection or **[needs Chen]** approve another.
3. **[needs Chen]** Reconcile the realtime model with the bot-level model rule.
4. Keep realtime tool calls under the Pi loop.
5. Measure Worker and Durable Object WebSocket costs and duration limits.

Keep action authority in the Hub, focus with the user and live frames out of persistent storage.

---

## 8. Where Neon and Opus stand

### Shared recommendations

- Lead with remote control of paired machines. Keep planning in Pi, dispatch in the Hub and screen capture tied to steps.
- Test the two DeepSeek connections first. Keep the legacy token for OpenAI.
- Put phone approvals, Background, read-only Guide and short checked batches ahead of voice and fixed commands. Keep irreversible actions protected. Models can only add a pause.
- Prefer the same two local options for speech and vision. Keep Live Mode in research.

### Still separate

- **Bundled non-Rust helpers.** Both leave each helper to Chen. The same-process decision covers Tauri and the Rust node. The PRD already includes a private Rust `cua-driver` child. Neon advises against new bundled non-Rust helpers for v1/Phase 1b given installation, lifecycle, security and signing costs.
- **Background scope.** Opus proposed one app per session. Neon would let a task switch apps through a visible, checked change of scope.
- **Round E only.** Opus has yet to review the refinements in §5, the Return correction, Cloudflare findings and revised matrix, citation fix or newer Opensky commit.

---

## 9. Seven decisions for Chen

1. **Connections.** Accept an OpenAI-only legacy token and allow `@cf/...` Gateway IDs?
2. **Focus and modes.** Lead Phase 1 and public positioning with the phone owner, omit Drive and keep shared use with user-selected Guide and voice focus?
3. **v7 tools.** Review together or separately? Approve observations with action results, rechecked AX numbers, short batches, a coordinate field if justified, explicit Background scope changes and node-enforced read-only Guide?
4. **Approvals.** Hold until task timeout and accept the no-push stall, or add bounded pre-authorization? Require send, pay, delete and credential prompts? Allow tested URL cues and escalation-only model input?
5. **Driver and reuse.** Can tinyBot modify `cua-driver` and its overlay and port small MIT Freefall checks and tables with attribution and a pinned commit?
6. **Phase 1b.** Allow fixed Bot DO commands with a clear machine target and Hub dispatch? Keep vision in the cloud or allow the local speech options for both, reviewing each bundled non-Rust helper separately?
7. **Live Mode.** Keep local desktop collaboration on the five-condition research track or rule it out permanently?

---

## 10. Evidence and models

| Role and model | Evidence |
| --- | --- |
| OpenCode research · `ollama-cloud/deepseek-v4.1-flash:1214` | [Research report](history/RESEARCH-SKYDIVE-FREEFALL-OPENSKY.md) |
| Neon · `agy` · `gemini-4-neon-xhigh` | [A](history/NEON-POSITION-A.md) · [C](history/NEON-POSITION-C.md) · [E and live checks](history/NEON-POSITION-E.md) |
| Opus · Claude Code 2.1.336 · `claude-opus-5-5` | [B](history/OPUS-POSITION-B.md) · [D and live checks](history/OPUS-REVIEW-D.md) |
| Codex · A–C synthesis and v2 | [Synthesis](history/DISCUSSION-SYNTHESIS.md) · [v2](tinybot-skydive-research-v2.md) |
| 16 December snapshots | [Index](sources/SOURCE-INDEX.md) · [Freefall](sources/freefall-README.md) · [Opensky](sources/opensky-README.md) |

**Design sources** — [PRD](../../design/prd.md) · [Decisions addendum](../../design/addendum-2026-12-16.md) · [Model connections](../../prototype/notes/MODEL-CONNECTIONS.md)

**Orchestrator spot-check · 17 December 2026** — Freefall's search and address field exemption and Cloudflare's hosted model listing, as detailed in §6. Route behaviour still needs Phase 0 testing.
