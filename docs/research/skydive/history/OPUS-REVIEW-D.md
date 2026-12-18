# Opus Review — Round D: Citation re-check and reply to Neon Round C

**Author:** Claude Opus 5.5 (senior reviewer)
**Date:** 17 December 2026 (Asia/Shanghai)
**Responds to:** `NEON-POSITION-C.md`, with the live repositories as evidence
**Status:** Recommendations only. These are not Chen's decisions. Locked items stay closed: Cloudflare Worker + Hub DO + one Bot DO per bot with the TypeScript Pi loop; the Hub as sole dispatcher; Rust only on the desktop node; Tauri in the same process; shadcn/ui on React Aria; `json-render`; DeepSeek 4.1 Flash 1214; design v7. **[needs Chen]** marks anything that extends v7 or needs his decision.

**Summary.** I was wrong in Round B to say the README details were unsourced. The snapshots are in `./sources/`, and every line Neon cited is accurate. The live code adds three things that matter more than the README wording:

1. **Freefall's countdown never confirms itself.** If time runs out, the answer is "no". Rounds A–C and the synthesis implied the opposite.
2. **Both reference projects batch several actions per model turn,** and both validate each step locally. That settles the micro-batch question in Neon's favour.
3. **The DeepSeek API now serves `deepseek-flash` as DeepSeek-V4.1-Flash-1214,** with vision and tool calls. But tinyBot's ChatGPT legacy-token connection cannot reach DeepSeek at all, so the Phase 0 "test all three connections" gate needs rewording.

---

## 1. Sources inspected

| Source | Used for |
|---|---|
| `./OPUS-BRIEF-D.md` | Task definition |
| `./NEON-POSITION-C.md` (full) | Claims and line citations to re-check; disagreements to answer |
| `./NEON-POSITION-A.md` (§3, §5.2) | Round A claims (STT pattern, "both verify" DeepSeek, stack description) |
| `./OPUS-POSITION-B.md` (full) | My own Round B positions being revisited |
| `./DISCUSSION-SYNTHESIS.md` (full) | Current delivered summary and phase plan |
| `./RESEARCH-SKYDIVE-FREEFALL-OPENSKY.md` (§2–§3 excerpts) | Maturity and claim baseline |
| `./sources/freefall-README.md` (ll. 255–275, 335–350, 395–430, grep of whole file) | Verifying Neon's line citations 265, 345, 402, 426 |
| `./sources/opensky-README.md` (grep; ll. 234–310) | Verifying Neon's line citations 275, 310 |
| `./sources/SOURCE-INDEX.md` | Snapshot time (16 Dec ~20:45 CST = ~12:45 UTC) |
| `./inputs/PRD.md` ll. 47, 73, 113, 164–166 | Non-goals, machine choice rule, `cua-driver` process, the three connections |
| `./inputs/tinybot-design-addendum-decisions-2026-12-16.md` ll. 30–56, 60–77, 278–292 | Rust scope, 20:31 process boundary, connections, main model, driver launch |
| `git clone https://github.com/walidboulanouar/freefall` → `./live/freefall` (HEAD `4ddb9ab`, 2026-12-16 21:40 UTC) | README diff; `src/freefall/safety/gate.py`, `decide/local.py`, `decide/__init__.py`, `elements.py`, `providers/deepseek.py`, `providers/openai_compatible.py`, `brain/prompt.py`, `server/dispatch.py`, `config.py`, `cli.py`; `app/Sources/FreefallClient/{ClientSession,Executor}.swift`, `UI/{BuddyModel,BuddyViews,Overlay}.swift`, `freefall-client/Connect.swift`; `clients/core/src/transport.rs`, `clients/windows/README.md`; `SECURITY.md`; `protocol/freefall-protocol.v1.json`; commit `9f629e4` (diff and stat) and `git log` |
| `git clone https://github.com/saadkamal/opensky` → `./live/opensky` (HEAD `555e011`, 2026-12-17 03:04 UTC) | README diff; `app/chat-completions.js`, `app/deepseek.js`, `app/vercel.js`, `app/commands.js`, `app/workflows.js`, `app/providers.js`; `docs/commands.md` (numbering, target checks, review), `docs/costs.md`, `docs/local.md` |
| `gh api repos/{walidboulanouar/freefall,saadkamal/opensky}` and `/releases` | Stars, forks, open issues, licence, push dates, release dates, Opensky v0.8.0 notes |
| https://api-docs.deepseek.com/quick_start/pricing (curl; text extracted locally) | Official model ID mapping, feature matrix, peak windows |
| WebSearch: DeepSeek peak pricing (e.g. [getaiperks](https://www.getaiperks.com/en/ai/deepseek-api-pricing-2026), [thenextweb](https://thenextweb.com/news/deepseek-peak-hour-api-surcharge-v4-price-war), [deepakness clock](https://deepakness.com/deepseek/)) | Corroboration only. Official page is authoritative |
| WebSearch: Cloudflare AI Gateway DeepSeek provider ([CF docs](https://developers.cloudflare.com/ai-gateway/usage/providers/deepseek), [changelog](https://developers.cloudflare.com/changelog/2025-01-07-aig-provider-deepseek)) | Whether AI Gateway can route to DeepSeek. I did not open the pages; search summaries only |

I did not run any code from either project. I read files and git metadata only. I made no writes to GitHub.

**Snapshot vs live.** Both live repos are **newer** than the 16 Dec snapshots:

- **Freefall.** The live README adds a sponsor banner (commit `4fbea32`, 15:55 UTC), headless-Live wording and "spoken full stop" URL handling. This shifts later lines by +12. The safety commit `9f629e4` (16:58 UTC) also post-dates the snapshot.
- **Opensky.** The snapshot is v0.7.0. Live is **v0.8.0** (released 16 Dec 14:11 UTC, about 22:11 CST), which adds `show numbers` / `click N`, local workflows, approval-level settings and Windows signing fixes. Lines shift by +12 to +18.

---

## 2. Citation re-check

### 2.1 Claim-by-claim verdicts

| # | Claim | Verdict | Evidence |
|---|---|---|---|
| 1 | Freefall `#N` AX element indexing | **Confirmed** | Snapshot l.402 (`press #N`, `type #N "text"`, `focus #N`) and l.426. Live README ll.414, 438. Code: `src/freefall/elements.py` docstring ("numbered table (id, role, name, value, enabled, rect)… `press #12`, `type #7 "Jev"`"), `MAX_ELEMENTS = 150` in the prompt, `MAX_WIRE_ELEMENTS = 300`. Opensky v0.8.0 independently added a numbering feature (`show numbers` / `click 2`, up to 48 controls, always approval-gated; `docs/commands.md` §"Choose a control by number"). |
| 2 | Pre-action re-verification, only when scoped to one target app | **Confirmed, with a precision** | Snapshot l.426: "When the app limits itself to one target app, each turn also lists that app's accessibility elements as `#N`… The app checks the element again right before acting and refuses if it changed." Code: `elements.py` says tables "are accepted only from a client that limits capture and input to one target app", and the client returns `stale_target` when role, name or frame changed (`app/Sources/FreefallClient/Executor.swift` ll.856–878). **Precision:** the re-check is tied to `#N` element commands. Those only exist in single-target-app scope. It is not a general pre-click check for pixel clicks in full-screen mode. The Windows client also requires `--private APP` for Background (`clients/windows/README.md`). |
| 3 | `--decider local`; separate decision model optional | **Confirmed (optional), with a precision** | Snapshot l.345 (live l.357): "`local` (offline heuristics, used when no key is set)". Code: the default is `decider: str = "openai:gpt-6-luna"` (`config.py` l.181). `cli.py` l.481 says "The safety checker … has no key, so Freefall uses the offline 'local' checker". `gate.py` keeps `LocalDecider()` as the fallback whenever a remote decider times out (`timeout_s = 2.5`). **Precision:** a remote decider is the *default*, but it is optional, and the offline heuristic is always the floor. Neon Round A's "required by default" was wrong; Neon Round C's correction is right. |
| 4 | Freefall 30-second confirmation countdown ("Press Search in 30 seconds", l.265) | **Line confirmed; implied behaviour contradicted** | The text is real, but it is **image alt text** at snapshot l.265 (live l.277). The code says three things. (a) **Timeout means no.** `BuddyModel.swift` l.389: `if let c = confirm, c.remaining(at: t) <= 0 { answerConfirm(false) }  // time-out means no`. This has been the behaviour since the native app landed (`e03099e`, 15 Dec 00:48 UTC). The terminal path is `gate.py` `terminal_confirm`: 60 s, and a missing answer is "no". (b) **The default pill wait is 10 s, not 30.** `ClientSession.swift` ll.22–24 (`confirmCountdown: Double = 10`, "How long the confirmation pill waits before answering no"). The brain requests 60 s (`server/dispatch.py` l.186), and the pill uses the shorter of the two (`confirmWait`). The 30 s in the screenshot is one Settings value. (c) **Commit `9f629e4` (16 Dec 16:58 UTC), "the confirmation pill never approves itself".** It ignores approvals in the first 0.5 s and approvals produced by Freefall's own injected input. It removed Return as an approve key and logs the source of every approval. **It can be turned off:** "Settings > Safety turns confirmations off entirely" (snapshot l.454, live l.466). Code: `gate.py` l.41 and ll.1676–1681 turn `confirm` into `allow`, *except* quit and close shortcuts, which still ask. **Opt-in auto-confirm exists only headless:** `freefall-client connect --confirm yes` sets `autoConfirm` (`Connect.swift` l.33, `ClientSession.swift` l.932). It defaults to `false`. |
| 5 | DeepSeek peak windows 01:00–04:00 and 06:00–10:00 UTC weekdays at 2× (Opensky l.275) | **Confirmed** | Snapshot l.275 (live l.287) and `docs/costs.md` l.84. **The official DeepSeek pricing page** says: "Off-peak rates are half of the peak rates. Peak hours are 01:00 - 04:00 and 06:00 - 10:00 UTC, Monday through Friday, excluding Chinese public holidays. All other hours are off-peak, including weekends and Chinese public holidays in full." Flash prices: input (cache miss) $0.15 off-peak / $0.30 peak; output $0.60 / $1.20 per 1M tokens. In Shanghai time, peak is 09:00–12:00 and 14:00–18:00. |
| 6 | Opensky `{"steps": ...}` / `</tool_call>` text markup | **Confirmed; "rejection" is slightly loose** | Snapshot l.310 (live l.328). Code: `app/chat-completions.js` `desktopAsText()` detects a single-key `{"steps":[…]}` object or a `<tool_call>` wrapper and validates it. The comment says "This check only adds a hint to the displayed answer… Never dispatch it." The text is **displayed** with the hint "These steps came back as text and didn't run. Choose a model that supports native tool calls." Opensky also rejects malformed native calls: more than one call, wrong tool name or duplicate call IDs ("Unsupported tool request", "Paused · Duplicate tool request"). |
| 7 | DeepSeek Flash usage by both projects | **Confirmed; stronger than either reviewer said** | **Freefall:** `providers/deepseek.py` targets `https://api.deepseek.com` Chat Completions, streamed, with `thinking: {"type": "disabled"}`. Its docstring says "`deepseek:deepseek-flash` always names the newest Flash model, which reads images". Freefall also switches DeepSeek to the **0–1000 coordinate grid** because "Asked for pixels, deepseek-flash often misses vertically". Freefall's planner asks for **plain-text command lines** (`brain/prompt.py` l.47: "Reply with command lines ONLY"), not native `tool_calls`. **Opensky:** `app/deepseek.js` uses the same base URL with thinking disabled, lists only models whose `input_modalities` include `image`, and requires **native `tool_calls`** with a single `desktop` tool using 0–1000 coordinates. **Official API:** `deepseek-flash` is "now served by DeepSeek-V4.1-Flash-1214". Its feature matrix lists Tool Calls ✓, Vision ✓, Responses API ✓, JSON output ✓, thinking on by default, and a concurrency limit of 2500. So today both projects run **the exact model tinyBot must support, via DeepSeek's own API**, with thinking off. The model is reached through a moving alias, not a pinned ID. **What this tells us about tinyBot's connections:** see 2.2. |
| 8a | Neon A: Freefall local STT is "loopback-only (`127.0.0.1`/no redirects/pinned SHA-256)" | **Partly confirmed (two projects conflated)** | Freefall's local STT runs **in-process**. A bundled ONNX Runtime engine (~121 MB) ships in the DMG. Models are downloaded from Hugging Face "pinned to a revision and checked by SHA-256" (live README l.372). The **loopback server with redirects refused** pattern is **Opensky's** (`docs/local.md` ll.70, 101–106: Whisper at `127.0.0.1:8178`, "Opensky rejects redirects", "other programs on it could impersonate a service"). |
| 8b | Neon A/research: Freefall is "Swift + Python" | **Partly confirmed; now outdated** | macOS app in Swift, brain in Python. Since v0.2.0 there are also **Rust** Windows and Linux clients (`clients/core`, `clients/windows`, `clients/linux`) that talk to the brain over a versioned WebSocket protocol (`protocol/freefall-protocol.v1.json`). The transport refuses any non-loopback brain ("A remote brain over `wss://` is a later" step: `clients/core/src/transport.rs` ll.4, 50–51). |
| 8c | Opensky is "Node/Electron-style" (my Round B) | **Confirmed** | `app/main.js`, `koffi.node`, Electron packaging; Windows signing of `koffi.node` in v0.8.0 notes. |
| 8d | Research: "1,200+ stars first day" | **Superseded** | `gh api` today: Freefall 20,298 stars, 3,657 forks, **1,378 open issues**, created 15 Dec. Opensky 3,396 stars, 495 forks, 92 open issues, created 14 Dec. Both are MIT. Both are about 3 days old and still shipping several releases a day. |
| 8e | Neon A: "Freefall and Opensky both **verify** `deepseek-flash` accepts images" | **Partly confirmed** | Opensky filters the model list by advertised image modality, and Freefall relies on it. Neither project's `tested_models.json` or benchmark files list a DeepSeek pass (`freefall/src/freefall/tested_models.json` lists none for any provider). "Uses" is accurate; "verifies" is still too strong. |

### 2.2 What the DeepSeek evidence means for tinyBot's three connections

- **Custom OpenAI-compatible API → `https://api.deepseek.com`, model `deepseek-flash`.** This is exactly what both reference projects do: Chat Completions, images, thinking off, plus native tool calls (Opensky). It is the strongest-evidenced path. The open question is whether tinyBot's Worker sends `thinking: {"type": "disabled"}`, which is a non-standard body field. Because the alias moves, the receipt should log the served model version if the API returns one.
- **Cloudflare AI Gateway.** Cloudflare lists DeepSeek as a provider (`…/v1/{account}/{gateway}/deepseek`, added January 2025, per search summaries I did not open). But the PRD path is the Worker binding `env.AI.run(model, input, { gateway: { id } })` with a `provider/model` ID (PRD l.164). **Unverified:** whether that binding passes image parts, native `tool_calls` and the `thinking` field through to DeepSeek unchanged. Opensky's README warning applies directly here: "If you run the gateway, check that it forwards tool calls in the Chat Completions response."
- **ChatGPT legacy subscription token.** PRD l.165 says calls go to "the ChatGPT Codex backend" over the Responses API and count against the ChatGPT plan. That backend serves OpenAI's models. **DeepSeek 4.1 Flash 1214 cannot run over this connection** (my inference from the PRD; nothing suggests otherwise). Round B, Round C and the synthesis all said "test DeepSeek 4.1 Flash 1214 across all three connections". That is ill-posed for connection 2. See §5.
- **Peak hours.** I withdraw my Round B objection. Shanghai working hours fall on DeepSeek's 2× peak windows. Neon is right that Phase 0 should sample inside and outside those windows. Whether AI Gateway Unified Billing passes the off-peak rate through ("at provider token prices", PRD l.164) is a fair item to verify.

### 2.3 Accuracy of Neon's README line citations

| Neon citation | Snapshot (16 Dec) | Live (17 Dec) |
|---|---|---|
| Freefall l.265 "Press Search in 30 seconds" | Accurate (image alt text) | Now l.277 |
| Freefall l.345 `--decider local` | Accurate | Now l.357 |
| Freefall l.402 `#N` commands | Accurate | Now l.414 |
| Freefall l.426 single-app `#N` + re-check | Accurate | Now l.438 |
| Opensky l.275 peak windows | Accurate | Now l.287 |
| Opensky l.310 text-markup hint | Accurate | Now l.328 |

All six were accurate against the snapshots. None match the live files any more. Future documents should cite **commit hashes or tags** (for example `freefall@4ddb9ab:README.md#L438`, `opensky@v0.8.0`) rather than bare line numbers.

---

## 3. Response to Neon Round C

### 3.1 Where I now agree

- **The evidence dispute (Neon §2.1): Neon was right.** The snapshots exist and the citations are accurate. My Round B "unsourced" flags were wrong on the facts. I should have looked harder in `./sources/`. The synthesis §4 note "Neon's reported checks, without independent verification here" can now be removed: they are independently verified (§2).
- **All nine of Neon's Round C acceptances (§1)** match what I meant, including the Phase 0 / Phase 1 split, dropping Drive, user-held focus, the `cua-driver` ownership check and the Live Mode research track.
- **Peak/off-peak sampling** (above).

### 3.2 Micro-batched `cua_act` vs the Bot DO fast path

**I now agree with Neon's order:** short node-validated batches in Phase 1 **[needs Chen]**, and the Bot DO deterministic grammar in Phase 1b. I have two reasons, and the second is new evidence.

1. Neon's consistency argument holds. I prioritised the remote persona, and then put a mostly-desktop feature (scroll, next tab) in Phase 1.
2. **Both reference implementations batch.** Opensky's single native tool is `desktop` with "1–8 ordered actions per call… Inspect the new screen before the next batch" (`app/commands.js` ll.244–260). After an input that should change the screen, it checks the area near the click. If nothing changed, it "skips dependent steps and asks the model to inspect the new image" (`docs/commands.md` §"Reviewing an action"). Freefall streams several command lines per reply, and each line goes through the gate in command order (`gate.py` `ordered_verdict`). Updates are refused "mid-batch" (`9f629e4`). Neither project treats batching as risky in itself. Both make **each step individually gated, with an early stop**.

These are the conditions I would attach. They are what makes it "node-validated" and not just "batched":

- (a) Cap the batch at a small N. Opensky uses 8; I suggest 3–5 for remote flows.
- (b) The node runs the full risk check **per step**, not per batch.
- (c) Any step that needs approval **ends the batch there**. The approval card shows that step, and the rest of the batch is discarded, not queued behind the approval.
- (d) A stale `#N` target or no visible effect stops the batch and returns an observation.
- (e) The receipt lists every step that ran.

Condition (c) matters for the no-push stall. A batch must never carry an irreversible step across a pause the remote owner has not seen.

On the fast path, Freefall's instant commands go "through the same safety gate and mode" (snapshot ll.107, 409). Opensky keeps recognised number commands local even when unverifiable. That supports Neon's 1b placement and its unambiguous-target rule (PRD l.73).

### 3.3 Local STT process boundary

**I accept the inconsistency charge.** In Round B I questioned a local vision server and endorsed loopback STT without saying why they differ. They don't differ: the same rule should govern both. **But I disagree with the specific rule Neon proposes ("never bundle or spawn a non-Rust daemon") as a statement of what is already decided:**

- The 20:31 decision rules out a separate shell app or sibling process **for Tauri versus the node** (addendum ll.50–54). It does not forbid all child processes. tinyBot already "starts its bundled private cua-driver process" (PRD l.113), and the Rust main process launches it (addendum l.283). So "tinyBot never spawns a bundled non-Rust process" is a *new, stricter* rule. It would be **[needs Chen]**, and `cua-driver` would be an existing exception to it.
- The live repos show two concrete options, and they map cleanly onto choices for Chen. **Freefall: in-process inference.** It bundles an ONNX Runtime engine with Parakeet/Canary/Whisper models pinned to a revision and SHA-256-checked, and never installs packages later. The Rust equivalent is in-process inference in the node: no new process, a larger installer and more memory. **Opensky: a user-managed loopback server.** It never launches Whisper or Ollama itself. It refuses redirects and warns that other local programs could impersonate the port.

**My position:** one rule for STT and vision, offered to Chen as two acceptable patterns. (i) In-process Rust inference with pinned, checksummed model files. (ii) An optional, user-installed `127.0.0.1` service that tinyBot never launches, with redirects refused, and with a visible "local service" indicator. A third pattern, tinyBot bundling and spawning a non-Rust sidecar, should need explicit Chen approval, as `cua-driver` presumably got. Neon and I now differ only on whether that third pattern is "ruled out" or "requires a decision". That is a narrow difference.

### 3.4 Risk classification

**I largely agree with Neon now.** The Freefall gate is the best available evidence on the question I called "thin" in Round B. It uses exactly the layered, escalation-only design Neon proposes (`gate.py` docstring ll.1–48):

1. Hard deny rules (dangerous shell text).
2. Always-confirm rules: delete, send and close key combos, multi-line text, and, since `9f629e4`, **Return in a focused single-line text, chat, search or address field**.
3. A decider risk score, with the offline heuristic as fallback on timeout.
4. **A name floor.** A target element or dialog whose own name or text contains a risk word asks "even on a low score". The heuristic covers es/fr/de/pt/ru and ar/hi/**zh**/ja/ko as well as English (`decide/local.py` ll.52–55).

"A low risk score never overrides rules 1–2 or the floor." The code comment gives the reason, which I think should go to Chen verbatim. The same press on "Delete selected" scored 0.93, 0.70 and 0.36 across calls, and **at 0.36 a report was deleted without asking** (`gate.py` ll.372–377). That is direct evidence for Neon's asymmetric rule: the model may add a pause but never clear one.

Opensky shows the other approach: coarse class-based approval, where by default clicks, typing and most shortcuts all ask. For a remote phone owner that would mean a pause on nearly every step of a check-in flow, which is Neon's prompt-fatigue argument in practice.

I have two remaining refinements:

- **URL/domain heuristics are Neon's addition and are not proven by either project.** I found no URL or domain logic in Freefall's gate; the hits in `gate.py` are about `curl` in shell text. Reading the browser URL via AX is plausible on macOS, but whether it works on Windows UIA and Linux AT-SPI is unmeasured. Add it to the Phase 0 AX coverage spike. Until then, the floor is element name, dialog text and focused-field type, which the evidence supports.
- **No "confirmations off" switch for irreversible classes in tinyBot.** Both projects have one: Freefall's Settings > Safety (quit/close still ask) and Opensky's "Never ask". tinyBot's remote owner cannot watch the screen, so the switch should not exist for send, pay, delete and credential classes. Task-scoped pre-authorization (§6) is the safer answer to fatigue. **[needs Chen]**

### 3.5 Other points in Neon Round C

- **"Hard-paused approvals (no countdown…)".** Agreed as a tinyBot rule, but the reason has changed. Freefall's countdown is already a fail-safe deadline that answers no, so it is not an example of auto-confirm to avoid. For tinyBot, the problem with *any* deadline is the remote owner: a 10 s "no" would cancel most remote approvals before the PWA is even opened. Hold indefinitely or until task timeout, then fail closed. Show the hold on the local pill and in the PWA card. Two Freefall `9f629e4` lessons are worth porting: **ignore approvals in the first ~0.5 s** of a prompt appearing, and **never accept an approval generated by the node's own injected input**. Log the source of each approval (PWA, local click, local accessibility action) in the receipt.
- **Neon's Phase 0 item 1: "spike across all 3 connections".** Narrow this: DeepSeek is only reachable through two of them (§2.2).
- **Neon's tray indicator "Bot · Screen → destination".** Agreed. Freefall's SECURITY.md says it shows "what is sent and to whom while it runs" and sends no frame when it cannot tell whether the focused field is a password field. That fail-closed rule is worth adopting in the node.

---

## 4. New findings from the live repos

1. **Freefall's countdown answers no on timeout** (default 10 s pill, 60 s brain backstop). Self-approval has been blocked since `9f629e4`. This corrects the record in Rounds A–C and synthesis §4 (§2.1 #4).
2. **Both projects batch actions with per-step gating and early stop** (§3.2).
3. **`deepseek-flash` is DeepSeek-V4.1-Flash-1214 on the official API today, with vision and tool calls.** Both projects use it with thinking disabled.
4. **Coordinate space.** Freefall switched DeepSeek to a 0–1000 normalised grid because pixel coordinates "often miss vertically". Opensky uses 0–1000 for all providers. The Phase 0 grounding spike should test **normalised 0–1000 coordinates alongside raw pixels**, and the `cua_*` contract may need a coordinate-space field. **[needs Chen]** if it changes the v7 tool schema.
5. **Native tool calls versus text commands.** Opensky's DeepSeek path proves native `tool_calls` work against DeepSeek's API with images. Freefall's does not, because it uses text command lines. tinyBot needs native `tool_calls` through the Pi harness, so Opensky is the more relevant evidence. Opensky's rule of exactly one call per message, with duplicate call-ID detection ("Paused · Duplicate tool request"), is a cheap guard worth copying into the Bot DO.
6. **AX numbering converged independently.** Freefall's `#N` (150-element prompt cap, single-app scope, `stale_target` re-check) and Opensky v0.8.0's `show numbers` (48 controls, 20 s expiry, "a selection uses up the list", always approval-gated) are two separate implementations of the same idea. The details worth borrowing: list elements in the topmost layer (menu, popover, sheet, dialog) first, so the model targets what is on top (`elements.py` `LAYERS`); drop elements outside the frame; and cap the table size.
7. **Background acting effectively requires a bound target app.** Freefall Windows: "Background mode needs `--private APP`". On macOS, Background acts "in the app it is working on". For tinyBot's many-bots-per-machine Background model, each bot's Background session should bind to an explicit app (and window, where possible). This also makes the single-app `#N` scope available by default.
8. **Freefall's architecture is the closest analogue to tinyBot's,** and is useful as a protocol reference. Rust (Windows and Linux) and Swift (macOS) clients execute, capture and gate input. A separate brain plans. A versioned JSON protocol connects them, with messages such as `ax.elements`, `confirm.request` and `stale_target`. The brain is loopback-only today, and a remote `wss://` brain is described as "a later" step. tinyBot's Bot DO→Hub→node design is the remote version of that, and Freefall has not built it. The MIT licence allows porting small pieces with attribution. Candidates are the multilingual risk-word lists, the `ElementCheck.changed` logic and the always-confirm combo tables. This stays consistent with "reference only, no wrapping".
9. **Password handling detail (Freefall SECURITY.md):** password fields are blacked out in every frame. If the app cannot tell whether the focused element is a password field, it **sends no frame**. Chromium is asked to expose page AX, and that browser path is "not yet checked on a real Mac". This is a good, testable rule for the node, and a warning that browser AX coverage is the weak spot.
10. **Maturity and risk.** Both repos are 3 days old, MIT and shipping several times a day (Freefall `v0.2.0` with Windows MSI unsigned; Opensky `v0.8.0` with Mac signed and notarized and Windows signed). Freefall has 1,378 open issues. Opensky's Windows Smart App Control trouble with unsigned DLLs (issues #110, #157) shows that signing every loaded binary matters, not just the installer. That is relevant to tinyBot bundling `cua-driver` on Windows. Treat both as moving targets: pin to a commit when citing or porting.
11. **Nothing found** on screen-capture streaming costs, Skydive internals or Cloudflare realtime support that changes the Live Mode research track.

---

## 5. Revised phased recommendations (changes against synthesis §5)

Only the deltas are listed. Everything else in synthesis §5 stands.

**Phase 0 — Evidence gate**

- *Change:* "Test DeepSeek 4.1 Flash 1214 through AI Gateway, ChatGPT legacy token and custom API" becomes: **test DeepSeek 4.1 Flash 1214 through (a) Custom API → `api.deepseek.com` with `deepseek-flash`, and (b) the AI Gateway `env.AI.run` binding with the DeepSeek provider.** Check images, native `tool_calls`, `thinking` disabled, streaming and `json-render` passthrough. **Record that the ChatGPT legacy token cannot carry DeepSeek.** Test it separately only as an OpenAI-model fallback. **[needs Chen]** to confirm the reading.
- *Add:* log the served model version for each call, because `deepseek-flash` is a moving alias.
- *Add:* the grounding spike compares **0–1000 normalised coordinates with raw pixels** for DeepSeek.
- *Add:* the AX spike measures **browser URL/domain readability** per OS (for Neon's heuristic) and Chromium page-AX availability (for password masking).
- *Keep (now justified):* sample latency inside and outside DeepSeek's weekday peak windows (09:00–12:00 and 14:00–18:00 CST) and check whether AI Gateway passes off-peak pricing through.

**Phase 1 — Remote-first step loop**

- *Change, adopting Neon's order:* node-validated micro-batches **[needs Chen]** under the §3.2 conditions. Approval ends the batch, and each step is gated.
- *Add:* approval-integrity rules from Freefall `9f629e4`: a ~0.5 s settle time, no approvals from injected input, and the approval source recorded in the receipt. No deadline on remote approvals: hold, then fail closed at task timeout.
- *Add:* the node risk floor is modelled on Freefall's four layers. That includes multilingual (incl. zh) risk words on target and dialog names, and Return in single-line text, chat or address fields always asking. The model may only escalate. URL/domain cues are added only once Phase 0 shows they can be read. **[needs Chen]**
- *Add:* each Background session binds to an explicit target app (or window). `#N` tables stay limited to that app.
- *Add:* the node sends no frame when it cannot determine whether the focused field is a password field.
- *Add:* the Bot DO accepts exactly one native tool call per model message (or a declared maximum) and rejects duplicate call IDs.

**Phase 1b**

- *Keep:* Neon's ordering, with the Bot DO deterministic grammar here.
- *Change:* the local STT/vision boundary is offered as two patterns, in-process Rust or user-managed loopback. Any bundled non-Rust sidecar is a separate Chen decision (§3.3). **[needs Chen]**

**Live Mode research track:** unchanged.

---

## 6. Status of Neon↔Opus differences

| Topic | Status | Notes |
|---|---|---|
| README evidence / line citations | **Resolved (Neon right)** | All six citations accurate against snapshots. Live line numbers shifted. Cite commits from now on. |
| Implication that Freefall auto-confirms | **Resolved (new correction for both)** | Timeout means no. "No countdown" stays a tinyBot rule, for remote-owner reasons. |
| Peak/off-peak test windows | **Resolved (Neon right)** | Official DeepSeek page confirms them. |
| `--decider` required vs optional | **Resolved** | Optional. Remote by default, with a local heuristic floor. |
| Micro-batches vs Bot DO fast path order | **Resolved (Opus adopts Neon's order)** | With per-step gating, approval ends the batch, cap N. |
| Risk classification on browsers | **Narrowed** | Agree on a layered node floor and escalation-only model input. Open: whether URL/domain cues are feasible (Phase 0) and whether tinyBot forbids a "confirmations off" switch for irreversible classes. |
| Local STT/vision process boundary | **Narrowed** | Agree on one rule for both and on the two acceptable patterns. Open: whether a bundled non-Rust sidecar is "ruled out" (Neon) or "needs a Chen decision", given the `cua-driver` precedent (Opus). |
| "Test across all three connections" | **New, open** | Both of us carried this. The ChatGPT legacy token cannot serve DeepSeek. |
| Everything else in synthesis §3 | **Agreed** | Unchanged. |

---

## 7. Open questions for Chen

1. **Connections for the main model.** DeepSeek 4.1 Flash 1214 appears reachable only through Custom API and (if passthrough works) AI Gateway, not the ChatGPT legacy token. Is it acceptable that the main model is unavailable on one of the three connections, with that connection serving OpenAI models only?
2. **Micro-batches.** Approve node-validated `cua_act` batches (small cap, per-step gating, an approval ends the batch) as a v7 tool-contract extension in Phase 1?
3. **Coordinate space.** If Phase 0 shows DeepSeek grounds better on a 0–1000 grid, may the `cua_*` schema gain a coordinate-space field?
4. **Confirmations-off switch.** Should tinyBot forbid turning off approvals for send, pay, delete and credential classes? Both reference projects allow it.
5. **Remote approval timeout.** Hold until the owner responds or the task times out (then fail closed), or use a fixed deadline? And separately: accept the no-push stall, or design task-scoped pre-authorization?
6. **Process boundary for local STT and vision.** Allow in-process Rust inference and user-managed loopback services? Does a bundled non-Rust sidecar (like `cua-driver`) need a separate decision each time?
7. **Browser risk cues.** If Phase 0 shows browser URLs can be read reliably via AX, may the node use URL/domain cues in the risk floor?
8. **Background binding.** Should every Background session be bound to one target app (or window), matching both references and keeping `#N` tables scoped?
9. **Porting from Freefall (MIT).** May engineers port small tables and logic (multilingual risk words, element-change checks, always-confirm combos) with attribution, pinned to a commit?
10. Carried over unchanged from synthesis §6: persona priority, `cua-driver` ownership, Guide mode, user-held focus, Bot DO fast path, Live Mode scope and positioning.
