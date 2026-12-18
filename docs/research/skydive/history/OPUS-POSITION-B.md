# Opus Position — Round B: Response to Neon on Skydive-Class Capability

**Author:** Claude Opus 5.5 (senior reviewer)
**Date:** 16 December 2026 (Asia/Shanghai)
**Responds to:** `NEON-POSITION-A.md`
**Status:** Recommendations only. These are not Chen's decisions. The locked items stay closed: cloud Pi harness in the Bot DO, Rust only on the desktop node, Tauri in the same process, shadcn/ui on React Aria, `json-render`, DeepSeek 4.1 Flash 1214 and design v7.

**Evidence base:** I read `RESEARCH-SKYDIVE-FREEFALL-OPENSKY.md`, `NEON-POSITION-A.md`, `sources/EXTRACTED-FACTS.md`, `sources/SOURCE-INDEX.md`, the 16 Dec addendum, and the relevant parts of `inputs/PRD.md`. The Freefall and Opensky README snapshots cited by the research (`sources/freefall-README.md`, `sources/opensky-README.md`) **are not in this directory**. So I can only check README-level details against the research report's summary of them. Where Neon goes beyond that summary, I say so.

---

## 1. Neon's position in brief

Neon says full Skydive parity (an always-on desktop video feed, duplex audio tokens and voice barge-in) should not be a v1 goal. tinyBot is a cloud bot that runs a fleet of paired computers and is reached from a phone. It is not a single-desktop "talk, it clicks" tool. Neon wants to bring Skydive's *ergonomics* in early, over the existing `cua_*` tool loop and DeepSeek Flash: hot local frame caching, accessibility-tree (AX) element targeting, observations returned with the action result, a `cua_annotate` overlay, a read-only Guide mode, local hard stop, password exclusion, and hard-paused approvals with no countdown that can be resolved from the desktop or the phone. Neon would reject cloud-bypassing local fast-path commands so the Hub stays the sole dispatcher, and treats Freefall and Opensky as reference only (no wrapping, no wholesale porting). It offers a "Foreground Live Lease" for single-focus resources. Under that plan, true Live Mode is a conditional, desktop-only Phase 2 that uses a separate realtime model over an ephemeral media channel, while actions still go through the Hub.

---

## 2. Where I agree

1. **The product framing is right.** The research supports Neon's central distinction. Skydive, Freefall and Opensky are all single-user, single-desktop, local-presence agents. tinyBot is a cloud bot with paired machines, reached from a phone (research §6.2 item 7). The PRD's lead persona is "a traveller on a phone" who wants to "see the selected seat and stop before the next step" (PRD l.27). Skydive parity is not the v1 bar.
2. **Continuous streaming should not be in v1.** The PRD lists "remote desktop stream" as a non-goal (PRD l.47). v7's thin tool envelope is not designed for continuous media (research §6.3). We don't yet know whether the main model can do the job (research §6.2 item 6).
3. **Hard stop is local-first.** This matches the PRD exactly: "Local Stop aborts work on this machine… Only someone at that computer can resume it. Chat controls cannot clear this pause" (PRD l.140). Esc-twice, pointer yield and password-field exclusion belong in the Rust node.
4. **No auto-confirm countdowns for irreversible actions.** This is Neon's strongest tinyBot-specific point. A countdown that confirms itself assumes someone is watching the screen. tinyBot's core scenario is an owner who is away from the machine. It is also worth noting that Freefall's Settings can turn confirmations off entirely (research §3.2). tinyBot should not copy that for irreversible classes.
5. **Reference only. Port small pieces at most, with MIT attribution.** Freefall is a Swift app with a Python brain. Opensky is Node/Electron-style. Wrapping either would add a second process and a second brain, which the 20:31 same-process decision and the Hub-as-sole-dispatcher rule rule out (PRD l.52).
6. **Actions go through the Hub, even in a future Live Mode.** A media channel must never become an execution backdoor. I endorse Neon's control/media split.
7. **Lessons worth taking.** I agree with Neon's picks: Freefall's mode discipline (especially Guide), Private single-app capture, loopback local STT with pinned checksums, six-clock latency logging, Opensky's signing and notarization rigor, its refusal of text-only tool markup, and both projects' honesty about benchmarks.
8. **Surface asymmetry.** The phone gets chat, progress, approvals, Pause/Stop and on-demand key screenshots. The desktop gets the overlay, Guide mode, the stop hotkey and push-to-talk (PTT). This is a clean split, and it respects the non-goal against streaming the desktop to the phone.

---

## 3. Where I disagree or would refine

### 3.1 "Zero architecture change" in Phase 0 overstates it

Neon calls Phase 0 "v1-aligned, zero architecture change." Yet it changes the `cua_act` return shape (observations returned with the result), adds AX `#N` indexing, adds micro-batched action sequences, adds an execution-mode enum to `settings.toml`, and adds a `drive` mode. These are **changes to the tool contract and the local settings schema in locked v7**. They may be good changes, but they need Chen's sign-off as v7 extensions. They should not be presented as free.

There is also an ownership question Neon skips. The PRD calls `cua-driver` a "bundled private" process (PRD l.113), and the research calls it "private cua daemon tools." Neither file says whether tinyBot controls `cua-driver`'s API or only wraps it. If tinyBot doesn't control it, AX indexing, re-verification before a click and a richer overlay might have to live in the Rust node *around* `cua-driver`, not inside it. That changes the cost of the plan. **Chen or the engineers need to answer this before Phase 0 is scoped.**

### 3.2 A `drive` mode contradicts v7. Drop it rather than add a lease for it

Neon proposes a node-enforced mode `guide | background | drive`, with `drive` behind a local opt-in. But the research records that in v7 "the agent cursor does not move the real mouse" (research §6.1, [V7]). A Drive mode that takes over the physical pointer reopens a locked design point. It is also the main reason Neon needs a Foreground Live Lease.

My refinement: **ship Background (AX/app-targeted, real pointer untouched) and Guide only. Do not ship Drive in any phase unless Chen reopens it.** This also answers Neon's Challenge 5 with "Background-only, at least until Chen decides otherwise."

### 3.3 The Foreground Live Lease conflicts with the PRD as written

Neon flags this as uncertain, but the PRD is stricter than Neon's summary. It says: "**Never reject or queue work** because another agent is using the machine" (PRD l.87). A lease that makes a second bot's Drive or Live request wait or fail is exactly queueing or rejecting.

My reframe: if Drive is dropped (3.2), the only single-focus resources left are the **microphone and a user-started Live session**. Those are held by the *human at the computer*, who starts the session with one bot from the Tauri UI. No bot ever asks for the lease, so no bot request is ever rejected. Other bots keep working in Background. This makes the lease a user-focus indicator rather than bot contention, and I think it fits the 13 Dec rule. The overlay is still a shared surface, so it needs a separate rule (3.8).

### 3.4 The local fast-path debate is a false choice. The cost is the model call, not the hop

Neon's Challenge 2 asks whether rejecting node-local fast paths over-protects Hub authority. I think the framing misses the main lever. In the Freefall and Opensky numbers, the speed of instant commands comes from **skipping the model call and the screenshot**. Opensky's 266 ms "scroll down" used "zero screenshots, zero model calls" (research §4.4). The network hop is a smaller part.

tinyBot can get most of that win **without bypassing the Hub**. Put a deterministic command grammar in the **Bot DO (TypeScript, before the Pi model turn)**. When a user message is exactly "scroll down", "next tab" or "open Downloads", the Bot DO sends the `cua_*` call through the Hub directly. It records it in the session like any other tool call and skips the model. That keeps Hub dispatch, `settings.toml`, Allow/Ask/Off, the audit log and session context intact. The research names this option ("or a cloud Pi shortcut", §6.2 item 4), and Neon does not consider it.

The remaining cost is the node→Hub→Bot DO round trip. That is **unmeasured** for tinyBot, and I won't guess a number. A node-local path only matters when the user is at that computer and speaking. Neon already allows a scoped version inside a Phase 2 Live bar. I would keep that, with a Hub-issued, session-scoped capability token and receipts sent back to the Bot DO.

Note also that most phone-originated commands ("scroll down") make little sense remotely. The fast path is mostly a desktop-voice feature, which is a further reason not to build node-local dispatch early.

### 3.5 AX-first is necessary but not sufficient. Neon's own source says so

Neon bets on AX element indexing to make DeepSeek Flash viable (Challenge 3). The research describes Freefall's `find` tool as "**accessibility tree first, grounding model fallback**" (research §3.2). So the reference implementation does *not* treat AX as sufficient. Opensky also ships local vision models for pointing (research §4.4).

The research does not cover AX coverage for Electron apps, web canvases, Windows UIA or Linux, so we have no evidence either way. Two refinements:

- The Phase 0 spike should measure **AX coverage on a named target-app list** (for example, the browser check-in flow the PRD uses as its showcase), not just DeepSeek's accuracy.
- Plan for a grounding fallback, and note that **where it runs is an architectural question**. A local vision model such as Qwen3-VL through Ollama is a separate non-Rust process on the node. That sits badly with "Rust only on the node" and the same-process rule. A cloud-side grounding call through one of the three connections fits the architecture better, but it costs a round trip and a second model. Neither option is free. This is an open question for Chen, not something to decide now.

On wording: the `#N` notation and "pre-action re-verification" do not appear in the research report's summary of Freefall. They may be in the README, which isn't in this directory. Treat them as a design proposal, not a documented Freefall feature.

### 3.6 Overlay order: start with what v7 already has

Neon prefers a same-process Tauri transparent overlay, with native `cua-driver` as a fallback. I would reverse that. v7 already anticipates a `cua-driver` agent-cursor overlay on macOS and says "the full tool set includes the overlay" (research §6.1). Extending that overlay with labels, a bot name and a bot colour is the smallest step that stays inside v7.

A Tauri overlay should be a **cross-platform experiment** for Windows and Linux, run after the macOS path works. Neon's warnings about fullscreen spaces, mixed DPI and Wayland are plausible, but **they are not supported by anything in the research**. Treat them as hypotheses for that experiment. Both options are acceptable under the same-process rule.

### 3.7 Guide mode is valuable, but not for tinyBot's lead persona

Guide mode ("show me where to click") only helps a person sitting at the computer. The PRD's lead persona is on a phone, away from it. I still support Guide because it is cheap and builds trust. But Phase 1 priorities should start with the remote case, which is tinyBot's differentiator and something none of the three products has (research §5, remote/multi-machine row):

- Reliable approvals that work from anywhere
- Key-step screenshots in `json-render` progress cards
- Clean receipts
- Pause/Stop

**Neon misses a major gap here.** Push notifications are a PRD non-goal (PRD l.47). Neon's hard-pause-until-approved design is correct, but for a remote owner it means **the task sits stalled until they happen to open the PWA**. That trade-off is acceptable, but Chen should accept it knowingly. It may also argue for "approve before you leave" pre-authorization scoped to one task and one action class. That would be a new design point and needs Chen.

### 3.8 Risk classification is the hard part, not the pill

Neon and the research both talk about hard-pausing "send, delete, pay, credential" actions. Neither says **who decides that an action is in one of those classes**:

- Under the authority rule (addendum, "Other recommendations"), the model labelling its own action as safe cannot count.
- A node heuristic based on AX (a button labelled "Send" or "Pay") misses icons, localized labels and canvas UIs.
- Freefall and Skydive both claim safety gates, but the research gives no detail on how they classify actions.

Recommendation: classify in the node (the "local floor"). Fail closed on uncertain cases where the target app is on a user-maintained sensitive-app list. Record the classification reason in the receipt. **The research is thin here, and I flag it as the main open engineering risk for safety pauses.**

On overlay contention, which ties to 3.3: per-bot names and colours on cursors and annotations (Neon's invariant) are good. Two bots annotating the same screen at once still needs a rule. I suggest the user's active Live or Guide session owns annotations, and Background bots show only their labelled cursor.

### 3.9 The cost comparison is used loosely, and some figures are unsourced

- Neon's "30×–150× cost jump" divides Opensky's DeepSeek V4.1 Flash **off-peak, screenshot-on-demand** estimate ($0.02/h) by Opensky's Gemini Live **continuous-sharing** range ($0.63–$3.08/h). These are different usage patterns, from project-computed estimates with their own assumptions (research §4.4). The arithmetic is right, but the comparison is not like for like. Nobody proposes always-on streaming as the default, so the "terrible default" argument attacks a position no one holds.
- The **peak-hour windows** ("UTC 01:00–04:00 & 06:00–10:00") and the mapping onto Shanghai working hours **are not in the research report or the extracted facts**. They may be in the missing Opensky README. Until someone verifies them, don't use them in planning.
- The **"30-second" countdown** for Freefall is not in the research, which says only "confirmation pill with countdown." The same goes for the specific text-markup examples attributed to Opensky (`{"steps":...}`, `</tool_call>`) and the claim that Freefall's decider is "required by default." The research lists offline heuristics as a decision backend, which suggests a separate model is not required.
- "Roughly **80%** of what makes Skydive feel magical works without video," "hard stop **<10 ms**" and "cuts LLM round trips **roughly in half**" are useful targets or intuitions. They are not findings. Present them as goals to measure in Phase 0.
- "Freefall and Opensky both **verify**" that DeepSeek Flash accepts images is too strong. The research shows both projects *use* `deepseek-flash` with screenshots (research §3.3, §4.3). That is good evidence for that model ID through DeepSeek's own API. It says nothing about **DeepSeek 4.1 Flash 1214 through Cloudflare AI Gateway, the ChatGPT legacy token or a custom endpoint**. The PRD itself says "Tool calling and vision depend on the endpoint and model" (PRD l.168). Neon's §5.2 uncertainty list acknowledges this, so it's a wording issue, but it matters for the Phase 0 gate.

### 3.10 Phase 2 Live Mode conflicts with "model belongs to the bot"

Neon's Phase 2 lets a bot use a realtime model "without changing DeepSeek 4.1 Flash 1214 as tinyBot's default." But the 15 Dec decision says **model**, along with pin, theme colour and memory, belongs to the bot across all its sessions. A Live session that silently swaps in a different model either breaks that rule or needs a new concept, such as a separate "live model" setting on the bot. That is a design change for Chen.

There are two further problems:

- **Which loop is in charge?** A realtime multimodal model that emits tool calls is effectively running its own agent loop. The architecture says the Pi harness in the Bot DO is *the* loop. Live Mode would therefore need the realtime model to work as a sub-agent behind the Pi loop, or as a Pi tool, not as a second brain. Neon's media/control split covers transport but not this.
- **Do the three connections support realtime at all?** Nothing in the research says AI Gateway, the ChatGPT legacy token or an OpenAI-compatible custom endpoint can carry a realtime audio/video session. If none can, Phase 2 would also need a new connection type, which reopens the 13 Dec connection decision.

On Neon's Challenge 1: I would **not put Live Mode on the roadmap, even as a conditional Phase 2**. I would make it a *research track* with explicit entry conditions (section 4). This is not because Skydive's expectations don't matter. It is because every route to Live Mode found so far touches a locked or decided point: the model, the connections, the single loop and the PRD non-goals. A phase on a roadmap creates momentum toward an outcome Chen hasn't chosen.

### 3.11 Smaller points

- **Neon's own "Opensky lesson" weakens its "don't copy the provider matrix" point.** I agree tinyBot should keep its three connections. Opensky's local vision and STT options are still the only researched path where speech and images never leave the machine (research §4.3). If Chen ever wants a "nothing leaves this Mac" mode, that is where the evidence points, subject to the same Rust-only/sidecar tension as 3.5.
- **Privacy wording.** Returning a frame with each action result (Neon's Phase 0 item) *increases* the number of screenshots sent to the gateway or model provider. That falls under the PRD's 7-day screenshot-topic deletion (PRD l.130) and each connection's retention terms. The ChatGPT legacy token route in particular has unknown retention. Neon's "`Sunny · Screen → AI Gateway`" indicator is good and should apply in Phase 0, not just to Live Mode.
- **Metrics.** I agree with Neon on six-clock logging. tinyBot should also define **remote-persona metrics**: time from approval request to the user seeing it, and time from task start to the first key-step card on the phone. Comparisons with Skydive's 17×/26×/5× figures should be avoided entirely, as Opensky itself advises (research §4.4).

---

## 4. Revised recommendation (phased, within the locked architecture)

Each phase is a recommendation. Items marked **[needs Chen]** change or extend a locked or decided point and should not proceed without his decision.

### Phase 0: Evidence gate (do this before building anything)

1. **Model and connection spike.** Test DeepSeek 4.1 Flash 1214 across **all three connections**: image input, strict native `tool_calls`, thinking off, streaming, and whether `json-render` still works alongside tool use. Measure p50/p95 step latency at Shanghai daytime and night-time hours, without assuming a peak schedule.
2. **Grounding spike.** On a named target-app list (the PRD check-in browser flow plus a few Electron and native apps per OS), measure AX coverage and DeepSeek's pixel-grounding accuracy separately. This decides whether a grounding fallback is needed (3.5).
3. **`cua-driver` ownership check.** Confirm whether tinyBot controls `cua-driver`'s API or wraps it (3.1). This decides where AX indexing and the overlay work happen.
4. **Measurement harness.** Six-clock local JSONL logging, plus the remote-persona metrics (3.11). Publish the method alongside the numbers.
5. **Distribution hygiene.** Plan Developer ID signing and notarization for macOS, plus Windows signing (agreeing with Neon), because TCC permissions break on unsigned rebuilds (research §3.1).

**Gate:** Phase 1 goes ahead only if the spike shows a workable step loop on at least one connection. If vision fails on all three, stop and take the model question to Chen. Do not work around it.

### Phase 1: Faster, safer, more visible step loop (v7 extensions, DeepSeek Flash only)

1. **[needs Chen: tool-contract extension]** Return an optional post-action observation with each action result. Add AX-indexed targets with a re-check before each click. Keep frames hot locally during an active task. Never send unsolicited frames.
2. **Bot DO deterministic fast path** (3.4). A small, fixed command grammar matched in TypeScript before the model turn and sent through the Hub as ordinary `cua_*` calls. It is fully audited and context-preserving, with no node-side dispatch.
3. **Remote-first approvals.** Hard pause with no auto-confirm for irreversible classes, resolvable locally or from the PWA, with the Hub arbitrating. Classification happens in the node and fails closed (3.8). **[needs Chen]** Accept that remote approvals stall without push notifications, or design task-scoped pre-authorization.
4. **Local safety floor** (agreeing with Neon): password-field exclusion, app exclusion list, Esc-twice, pointer yield, and Local Stop as the PRD defines it.
5. **Overlay v1** on the existing macOS `cua-driver` overlay: agent cursor labelled with bot name and colour, `point`/`label`/`highlight`/`clear`. **[needs Chen]** Add a read-only Guide mode enforced in the node. Background only; no Drive mode (3.2).
6. **Transparency.** A tray/Tauri indicator showing which bot is using the screen and where screen data goes. Optional Private single-app scope.

### Phase 1b: Desktop voice and a cross-platform overlay (once Phase 1 is solid)

1. Push-to-talk in the Tauri/Rust node with partial transcripts. Optional loopback local STT with pinned checksums. Transcripts become ordinary user messages to the Bot DO. PWA dictation on the phone. No spoken replies by default.
2. A Tauri same-process overlay experiment for Windows and Linux. Treat the fullscreen, DPI and Wayland concerns as things to test.

### Research track (not a roadmap phase): Live Mode

Revisit only when **all** of these hold:

- (a) Chen confirms that a desktop "watch and collaborate" mode is in scope despite the PRD's remote-stream non-goal.
- (b) At least one of the three connections can carry a realtime session, or Chen chooses to add one.
- (c) Chen decides how a live model coexists with the bot-level model rule.
- (d) There is a design where the realtime model works under the Pi loop, not beside it.
- (e) Cloudflare Worker/DO WebSocket cost and duration limits have been measured.

If it goes ahead, keep Neon's control-plane invariant, ephemeral media and the user-held (not bot-held) focus lease (3.3).

---

## 5. Open questions for Chen (not answered as decisions)

1. **Persona priority.** For Skydive-class features, is the priority the remote phone owner (approvals, receipts, key-step cards) or the person at the computer (Guide, voice, overlay)? The answer changes the order of Phase 1.
2. **v7 tool-contract extensions.** Are richer `cua_*` results, AX targets, a Guide mode flag and new `settings.toml` keys acceptable as v7 extensions, or does each one need its own review?
3. **`cua-driver` ownership.** Does tinyBot control `cua-driver`'s API, or only bundle and wrap it?
4. **Drive mode.** Should tinyBot stay Background-only (the agent never moves the real pointer, as v7 states), or is a physical-pointer mode ever acceptable?
5. **Single-focus resources.** If a Live or voice session ever exists, is a *user-held* focus on one bot and one machine compatible with the "never reject or queue" shared-use rule?
6. **Fast path.** Is a Bot DO deterministic command shortcut that skips the model acceptable? Should a node-local path ever exist, even in a foreground session?
7. **Remote approvals without push.** Is it acceptable that irreversible steps stall until the owner opens the PWA, or should tinyBot explore task-scoped pre-authorization?
8. **Grounding fallback.** If AX coverage is poor, may the node run a non-Rust local vision process, or must any fallback be cloud-side through the existing connections?
9. **Live model vs bot model.** If Live Mode is ever pursued, may a bot have a second "live" model, and may tinyBot add a realtime-capable connection type?
10. **Positioning.** Should tinyBot say anything publicly about Skydive, or stay quiet and compete on remote and multi-machine use, where none of the three researched products operate?

**Where the research is thin:** we have no tinyBot latency measurements, no DeepSeek 4.1 Flash 1214 vision or grounding data through tinyBot's connections, no AX coverage data, no detail on how Skydive or Freefall classify risky actions, no Cloudflare streaming cost data, and no local copies of the Freefall/Opensky READMEs to check finer claims against. Phase 0 exists to close these gaps before anyone commits.
