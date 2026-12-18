# tinyBot: Open UI vs AG-UI

Research and review · 15 December 2026

**Chen's request:** use Open UI for the UI where a bot talks to the user; check whether it fits and can meet all requirements; compare with Google's AG-UI. OpenCode with DeepSeek v4.1 Flash (1214) did the research, and Claude Opus 5.5 reviewed it and gave the opinion below.

**Contents:** Opus verdict and recommendation first, then the full research report, then the full Opus opinion.

## Opus verdict

Neither "Open UI" nor AG-UI can meet all of tinyBot's requirements. About four-fifths of what Chen specified is the app shell: bot cards, sessions, computer icons, pins, Computers, Settings, theme and the tray. No library in this space provides that shell, and the locked v7 design rules out adopting someone else's. The in-chat surfaces the documents actually describe are a fixed set: task card, memory receipt, itinerary, the check-in action, Pause/Stop and the blocked-send notice. They are best built as tinyBot's own React components, driven by run state from the Bot DO, not drawn by the model. My recommendation is to build those first and **not adopt OpenUI, AG-UI or A2UI as dependencies now**. If Chen wants the bot to compose new interfaces itself, run a time-boxed OpenUI spike for "content" cards only, gated by model. Never use it for controls that carry authority.

---

## Opus recommendation

**Choose Option F now, with three amendments. Hold Option B as a gated spike. Reject A and G. Defer C, D and E.**

**F′: fixed tinyBot components on Pi's own session stream.**
- Build TaskCard (multi-machine lines, step count, usage marks), MemoryReceipt (Undo/Restore), Itinerary, the CheckIn action, the Pause/Resume/Stop bar, BlockedSend, ApprovalPrompt and the TaskSource label as v7-styled React components. Each reads the active bot's accent from app state.
- Feed them from a small, versioned tinyBot event schema that the Bot DO derives from `PiHarness.watch()` and sends over the existing Worker → DO WebSocket. Replay on reconnect from DO SQLite, so a reload or a session switch rehydrates the card.

**Amendment 1: give the events AG-UI's shape without the AG-UI dependency.**
- Name and structure them like AG-UI events (`RUN_STARTED`, `STEP_*`, `TEXT_MESSAGE_*`, `TOOL_CALL_*`, `ACTIVITY_SNAPSHOT/DELTA`, `RUN_FINISHED`), plus tinyBot custom events for pause, resume, stop, memory and usage marks.
- This costs nothing today. It keeps the door open to a real AG-UI adapter later, if a second client (desktop, CLI or third-party) appears.
- Adopting the AG-UI SDK now would add a custom WebSocket binding and an RxJS client, and would bring no pause semantics.

**Amendment 2: write the authority rule into the PRD now.**
Controls and receipts that change or report run state, memory, approvals or access are rendered only from Bot DO and Hub events, never from model output. This holds whatever happens with generative UI later.

**Amendment 3: if Chen wants model-composed UI, add OpenUI (Option B) narrowly.**
- Use it only for content cards inside the assistant message, in inline mode.
- Load it with a tinyBot library of a few v7 components and no `Query`, `Mutation` or `toolProvider`.
- Disable `open_url` or allow-list it.
- Enable it per connection or model through a capability flag, falling back to plain text on parse errors.
- Do not use Gateway or Autofix, and set `DO_NOT_TRACK=1` in every install.

**Why OpenUI and not A2UI for that slot:**
- OpenUI's text DSL streams through Pi's ordinary assistant text without a server compile step.
- Its custom-chat-UI path keeps v7 untouched.
- Its packages are at 1.x, against A2UI's 0.x.

A2UI is a close second, and the Workers caveat should not be the deciding reason (finding 5). Choose A2UI instead if Chen values a Google-backed open standard, or future A2A/ADK interoperability, over simplicity.

### What to spike first (in order)

1. **Run-state spike (needed whatever is chosen; about 2–3 days).** `PiHarness` in a Bot DO streams to the PWA over WebSocket, and a TaskCard renders from events.
   - Test: reload mid-run and confirm it rehydrates.
   - Test: Pause holds at the next tool boundary. Can a Pi `beforeTool` gate implement Pause, or is a custom park needed?
   - Test: Stop → `abort` cancels the in-flight node call, leaves a receipt, and no late success message appears.
   - Test: the receipt reaches only the originating session.
   This is where the real risk lies, and none of the libraries addresses it.

2. **OpenUI fit spike (only if the answer to Q3 below is "yes"; about 2 days).**
   - Run `generateSystemPrompt` and `createStreamingParser` inside `wrangler dev`.
   - Render `<Renderer>` with three v7 components in the PWA.
   - Run about 40 representative prompts through each connection tinyBot will really use: an AI Gateway model, the ChatGPT legacy route, and one small custom model.
   - Record structural validity, extra prompt tokens per turn, time to first card, and fallback behaviour. Include at least one prompt-injection test with a fake "Approve" button.
   - **Exit bar:** at least 95% valid UI on the default models, clean plain-text fallback otherwise, and no measurable regression in tool-call accuracy from the added system prompt.

3. **Optional: an A2UI comparison spike** under the same bar, only if Chen prefers the Google ecosystem.

---

<div class="appendix"></div>

# "Open UI" vs "Google's AG-UI" for tinyBot's bot-to-user UI

**Research date:** 15 December 2026 (UTC)  
**Scope:** identification, architecture fit, design-v7 styling fit, requirements coverage, gaps, options. No option is selected here; a second reviewer gives the opinion.  
**Inputs read:** all files in `./inputs/` (`PRD.md`, `AGENTS-AND-MACHINES.md`, `BOT-COMPUTER-ICONS.md`, `BOT-SESSIONS.md`, `CHAT-PIN-AND-MACHINE-NOTES.md`, `MODEL-CONNECTIONS.md`, `NAVIGATION-BOTS-AND-SESSIONS.md`, `NOTES.md`, and `grok-bot-alternative-design-v7.html`). Nothing in `./inputs/` was modified.

---

## 1. Summary (phone-readable)

- **"Open UI" is ambiguous.** Three different things use the name: the **W3C Open UI Community Group** (a standards group for built-in web controls, not a bot-UI library), **W&B OpenUI** (`wandb/openui`, a standalone prompt-to-UI-code app), and **Thesys OpenUI** (`thesysdev/openui`, openui.com, an open-source generative-UI language + renderer). The one that fits "open-source library for the UI where a bot interacts with the user" is **Thesys OpenUI**. Confirm with Chen.
- **"Google's AG-UI" appears to be a mix-up.** AG-UI is the **CopilotKit-originated Agent-User Interaction Protocol** (`ag-ui-protocol/ag-ui`, MIT, v1.0). Google's Developer Blog does show **Google ADK + AG-UI** ([Google blog, 26 Sep 2025](https://developers.googleblog.com/delight-users-by-combining-adk-agents-with-fancy-frontends-using-ag-ui/)), and it says the CopilotKit team released AG-UI. Google's own generative-UI project is **A2UI**; Google's own agent protocol is **A2A**. No Google project named AG-UI was found.
- **No candidate meets all tinyBot requirements.** Most tinyBot requirements are **app shell**: sidebar, bot cards, sessions, computer icon rows, pin placement, Computers, Model/Memory/Theme settings, pairing, logo, colours and the desktop tray. Those are outside every generative-UI library's scope.
- **In-chat**, the requirements are text replies, a check-in action, an itinerary illustration, task/activity card with step count and machine names, Pause/Resume/Stop, memory receipt with Undo/Restore, blocked-send notices and cross-session task labels.
- **Thesys OpenUI fits the rendering layer** of those in-chat items: it can keep tinyBot's existing chat UI, render only the assistant message with a custom React component library, stream OpenUI Lang progressively, handle buttons/actions, and mix plain text with fenced UI ("inline mode"). It requires the **model** to emit **OpenUI Lang**, driven by a generated system prompt. tinyBot's three model connections can stream such text, and `@openuidev/lang-core` is explicitly Edge/serverless and has no Node built-ins, so it can run in Workers for prompt generation/parsing; the React renderer runs in the PWA.
- **OpenUI risks:** small/custom models may not follow the DSL (vendor benchmark: high-end models 96–99.5%, but 8B–26B models 15–47% structural validity), every UI turn spends system-prompt/context tokens, install-time telemetry runs by default (opt-out available), the hosted Gateway/Autofix would send data outside the owner's Cloudflare account, and OpenUI has no run-control/session/transport semantics. Do not use its browser-side `toolProvider`/Query path to bypass the Hub tool broker.
- **AG-UI is not a UI library.** It is a runtime event protocol (streaming text, tool calls, state, activity, interrupts, custom events) with SDKs. It has no components and no styling. It can run over HTTP+SSE (default) or a custom WebSocket binding, but the SSE binding has no resumption; Pause/Stop are not protocol semantics; interrupts are for input/approval and end the run. It could be a clean event layer between Bot DO and PWA, carrying OpenUI Lang or A2UI payloads.
- **A2UI** is Google-originated, now hosted at `a2ui-project/a2ui` (`google/A2UI` redirects), Apache-2.0, protocol v1.0 (1.0 announced 11 Nov 2026). It is a declarative JSON generative-UI protocol with custom catalogs and native renderers (React, Lit, Angular, Flutter, SwiftUI, Jetpack Compose), plus compact "Express" DSL and agent SDKs. Client owns styling; v1.0 removed theme from the protocol. Workers caveat: the TypeScript `@a2ui/agent` 0.4.0 package statically imports `fs`/`path`, so compiling agent output in a Worker needs a spike or a different compilation path. No chat shell or run controls.
- **W3C Open UI and W&B OpenUI are not viable for tinyBot's bot-to-user runtime.** W3C Open UI is a standards group; W&B OpenUI is a standalone UI-prototype generator with sparse 2026 activity and no releases found.
- **Scope split implied by the documents (not a recommendation):** tinyBot's own PWA shell would own everything in the app-shell layer; if dynamic model-composed UI is wanted, a generative-UI renderer (OpenUI or A2UI) would cover the assistant message only; AG-UI could be added separately as the event protocol between Bot DO and PWA. If all in-chat cards can be fixed tinyBot components fed by run events, a generative-UI library may be unnecessary.

---

## 2. Identification: what "Open UI" and "Google's AG-UI" refer to

### 2.1 "Open UI": candidates and which one fits

Chen said "Search for the Open UI **open-source library** and see if it's suitable" for "the UI where a bot interacts with the user". Three candidates were checked:

| Name | What it actually is | Open-source library for bot-to-user UI? |
| --- | --- | --- |
| **Thesys OpenUI** (`thesysdev/openui`, openui.com) | "The Open Standard for Generative UI": OpenUI Lang (a compact, streaming-first language for model-generated UI), a framework-agnostic core, renderers, chat surfaces, component libraries. | **Yes — the only candidate that is a library/framework for model-generated UI inside an app or chat.** |
| **W3C Open UI** (`openui/open-ui`, open-ui.org) | A W3C Community Group that proposes and specifies standardised built-in web UI controls (`<select>`, checkboxes, popovers, etc.) for HTML/CSS/JS. | No. It is a standards group/spec repository, not a runtime, has no model or generative-UI layer, and is not installed as a library. |
| **W&B OpenUI** (`wandb/openui`) | Standalone open-source app ("describe UI … see it rendered live"), like an open-source v0; generates/iterates HTML/React/Svelte UI from prompts; Docker/Python/LiteLLM backend. | No. It is a separate UI-prototype app, not an embeddable renderer for a bot chat. |

**Assessment:** For a library that renders the UI a bot composes for the user, the intended project is almost certainly **Thesys OpenUI**. Supporting evidence:

- Its own positioning: "OpenUI is a full-stack, framework-agnostic Generative UI framework built around a compact, streaming-first language" [S2].
- Its docs describe exactly the requested use case: define components, generate prompt instructions from them, stream model output into a renderer [S3][S4].
- It has a documented "Custom chat UI" path where only the assistant message changes and the existing chat shell, composer, state and transport stay [S8].
- It documents an integration with **Pi** (`@earendil-works/pi-coding-agent`), the agent harness tinyBot uses, over an OpenAI-compatible stream [S13].
- It is an installable npm library (`@openuidev/react-lang`, `@openuidev/lang-core`, etc.) [S16][S17].

**Ambiguity to state to Chen:** all three are commonly called "Open UI"/"OpenUI". The W3C group is not a library and does not generate UI with a model; W&B's project predates and is unrelated to Thesys's project; `open-ui.org` is not `openui.com`. If Chen meant the W3C group or W&B's app, the answer is "not applicable to bot-to-user generative UI." The rest of this report scores **Thesys OpenUI** as "Open UI"; W3C and W&B are described separately and not scored in the matrix.

### 2.2 "Google's AG-UI": what Google actually has

Findings:

1. **AG-UI itself is not a Google project.** The repository is `ag-ui-protocol/ag-ui`, and its README says "AG-UI was created by CopilotKit and is developed in the open with the community" [S19][S20]. Its docs say "AG-UI is not a generative UI specification — it's a User Interaction protocol" [S21].
2. **Why it may look like Google's:** Google's Developer Blog published "Delight users by combining ADK Agents with Fancy Frontends using AG-UI" on **26 September 2025**. The post says Google's Agent Development Kit (ADK) now works with AG-UI, and explicitly says "The CopilotKit team released AG-UI as an open protocol and UI layer" [S28]. The AG-UI README lists Google ADK and Google Antigravity among integrations and says AG-UI is adopted by Google, Microsoft, Amazon and Oracle (project's own claim) [S20].
3. **Google's own generative-UI project is A2UI.** Google announced A2UI publicly on **15 December 2025** ("Introducing A2UI: An open project for agent-driven interfaces", by the Google A2UI Team) [S29], and announced A2UI 1.0 on **11 November 2026** ("A2UI 1.0: Build delightful, fast, reliable, agentic experiences", by the Google A2UI Team) [S30]. The repo is now at `a2ui-project/a2ui`; `github.com/google/A2UI` returns a 301 redirect there. Google source files still carry Google LLC copyright headers, and the blog still attributes the project to the Google A2UI Team. The A2UI site also links AndroidX A2UI artifacts on Google Maven and a Google ADK integration [S35].
4. **Google's own agent-to-agent protocol is A2A**, announced **9 April 2025** [S43]. A2A is agent-to-agent, AG-UI is agent-to-user, MCP is agent-to-tools; they are complementary, not the same thing [S21].
5. **No Google project named "AG-UI" was found.** Google's blog uses "AG-UI" only for the CopilotKit protocol in the ADK integration. A Google search/Bing query was not reliable in this environment; this conclusion rests on the primary sources above (AG-UI repo/docs, Google blog, A2UI repo/docs).

**Assessment:** "Google's AG-UI" most likely means one of:
- (a) the CopilotKit **AG-UI** protocol as used with **Google ADK** — i.e., AG-UI, not Google-owned;
- (b) a conflation with Google's **A2UI** (agent-to-user generative UI) or **A2A** (agent-to-agent).

This report therefore compares **AG-UI** (CopilotKit protocol) and **A2UI** (Google-originated generative UI) as the two relevant "Google-adjacent" options.

### 2.3 Note on the v7 HTML file

Design v7, reviewed from its 10 December 2026 source (English translation: `docs/design/v7/design-v7.md`), is an architecture and decision document dated **2026-12-10**, not a visual mockup. It defines the Worker/PWA, Hub DO, one Bot DO per bot (Pi harness), Rust desktop nodes, memory, local permissions, tool broker, etc. For UI it states that the **PWA is "the only user interface"**, with Chats, Routines, Connections and Settings, and that a memory receipt appears in chat with Undo [S44]. The visual "Direction 3, Card Studio" requirements are in `PRD.md` and the addenda. Some v7 statements are explicitly superseded by the addenda (for example v7's no-AI-Gateway/BYOK-only stance is superseded by `MODEL-CONNECTIONS.md`; v7's "must not auto-pick a machine" and "one timeline per bot" are updated by the later pin/session decisions). This report follows the current PRD/addenda.

---

## 3. Candidate descriptions (layer, licence, maturity, framework support)

All figures captured on **15 December 2026 (UTC)**. Stars are from the public GitHub repository pages; versions from npm/PyPI registry metadata; commit dates from GitHub commit Atom feeds.

| Candidate | Layer it covers | Licence | Maturity on 15 Dec 2026 | Framework / platform support |
| --- | --- | --- | --- | --- |
| **Thesys OpenUI** (`thesysdev/openui`) | Generative-UI **language + renderer + prompt generation**; optional chat UI and built-in component libraries; client-side rendering. Not a transport, run-lifecycle, session or app-shell system. | **MIT** [S1][S16][S17] | **23,812 stars**; created 2024-12-02; last commit 2026-12-15; active releases. `@openuidev/lang-core` **1.3.0** (7 Dec 2026), `@openuidev/react-lang` **1.3.0** (7 Dec 2026), `@openuidev/react-ui` **0.20.5** (14 Dec 2026); Python `openui-server` 0.9.1 (14 Dec 2026). Language spec/package docs label current generation "1.0". Telemetry: install telemetry on by default, runtime telemetry off by default [S10]. | React (and React Native), Vue 3, Svelte 5, Angular, SwiftUI, Jetpack Compose; chat channels for Slack, Teams, Discord, Telegram, WhatsApp; browser bundle. `lang-core` is framework-agnostic. Optional hosted Gateway/Autofix is commercial and separate [S15]. |
| **AG-UI** (`ag-ui-protocol/ag-ui`) | **Runtime protocol** between agents and user-facing apps: one RunAgentInput in, ordered typed events out; SDKs and integrations. No components, design system or chat shell. | **MIT** [S19][S20] | **22,910 stars**; created 2025-05-07; last commit 2026-12-14. **1.0 stable/frozen spec** with JSON Schema; 1.1 draft exists. `@ag-ui/core` **1.0.5**, `@ag-ui/client` **1.0.5** (17 Nov 2026); Python `ag-ui-protocol` **1.0.0** (17 Sep 2026); .NET SDK. | TypeScript, Python, .NET SDKs; community Kotlin, Go, Java, Dart, Rust, Ruby, C++, Swift. Adapters for LangChain/LangGraph, CrewAI, Microsoft Agent Framework, Google ADK, AWS Strands, Mastra, Pydantic AI, LlamaIndex, Agno, AG2, Claude Agent SDK, OpenAI Agents, Cloudflare Agents (listed as community), etc. [S20]. |
| **A2UI** (`a2ui-project/a2ui`, redirect from `google/A2UI`) | **Declarative generative-UI protocol + agent SDK + renderer SDK**: agent sends streaming JSON messages (`createSurface`, `updateComponents`, `updateDataModel`, `deleteSurface`) that the client renders with its own native components. Also a compact "Express" inference syntax and optional agent SDK prompt/compile pipeline. Not a chat shell or run-control system. | **Apache-2.0** [S31] | **19,789 stars**; created 2025-09-24; last commit 2026-12-15. Protocol **v1.0** current (spec page: created 20 Nov 2025, last updated 8 Jun 2026) [S32]; Google announced A2UI 1.0 on 11 Nov 2026 [S30]. npm `@a2ui/react` **0.17.1**, `@a2ui/web_core` **0.18.0**, `@a2ui/agent` **0.4.0** (12 Dec 2026); Python `a2ui-core` 0.9.0 (9 Dec 2026), `a2ui-agent-sdk` 0.14.1 (11 Dec 2026). | Renderers: React, Lit, Angular, Flutter, SwiftUI, Jetpack Compose (AndroidX at v0.9.1 per blog); community renderers incl. ByteDance Lynx and others. Agent SDKs: Python, TypeScript, Dart. Integrations: Google ADK, A2A, MCP; custom catalogs for any design system. [S31][S35] |
| **W3C Open UI** (`openui/open-ui`) | **Web-platform design standard / proposals** for built-in UI controls and their styling/accessibility; polyfills/tests; recommendations to WHATWG/CSSWG/W3C/TC39. No generative UI. | Repo reports "Other"; governed by the **W3C Community License Agreement** [S40][S41] | **4,556 stars**; created 2019-05-16; active (commits Dec 2026); standards work, not a product release cadence. | Web platform (HTML/CSS/JS/ARIA) proposals; relevant to browser controls, not to bot-generated UI. |
| **W&B OpenUI** (`wandb/openui`) | **Standalone app** that turns a prompt into rendered UI and lets you iterate or convert output (e.g., HTML to React/Svelte/Web Components). Not an embeddable runtime/component renderer. | **Apache-2.0** [S42] | **22,972 stars**; created 2024-03-17; latest commits in feed: 30 Jun 2026 ("Pin dependencies"), 29 Jun 2026 (Renovate), prior Sep 2025; no releases in GitHub releases feed. Not archived on GitHub, but low activity. | Docker/self-hosted app; browser front end; LiteLLM for many providers plus OpenAI, Groq, Gemini, Anthropic, Cohere, Mistral, Ollama, OpenAI-compatible endpoints. |

**Popularity context (npm downloads, last week ending 15 Dec 2026, npm API):** `@ag-ui/core` ≈ 10.1M; `@ag-ui/client` ≈ 3.65M; `@openuidev/lang-core` ≈ 1.75M; `@openuidev/react-lang` ≈ 1.16M; `@openuidev/react-ui` ≈ 185k; `@a2ui/web_core` ≈ 2.61M; `@a2ui/react` ≈ 650k [S45]. Downloads include CI and transitive use.

### 3.1 Thesys OpenUI — what matters

- **OpenUI Lang** is a line-oriented language: `identifier = Component(args)` with positional args mapped from Zod schema key order; arrays, objects, strings, numbers, booleans, references; `root` is the entry point [S5][S6].
- A **component library** is built with `defineComponent(...)` (Zod props, description, React component) and `createLibrary(...)` [S5]. The prompt generator turns that library into component signatures and rules for the model [S4][S9].
- The **Renderer** takes `response` (accumulated OpenUI Lang text), `library`, `isStreaming`, `onAction`, `onError`, optional `toolProvider` [S6].
- **Inline mode** lets the model answer with either fenced code (create/change the UI) or text only; "Text outside fences is shown as chat" [S7]. This is important for tinyBot, where many replies are plain text and only some contain UI.
- **Actions:** `@ToAssistant(...)` sends a follow-up to the model; custom actions call `onAction`; `@Run`, `@Set`, `@Reset` run locally for Query/Mutation/reactive state [S7].
- **Custom chat UI** path: keep the existing message list, composer and transport; replace only the assistant message component with `<Renderer .../>` [S8]. The shadcn example shows that any design system can replace built-in components [S14].
- **Optional hosted pieces:** OpenUI Gateway (OpenAI-compatible endpoint at `api.thesys.dev` with streaming correction/failover) and Autofix API; docs mention free tier and paid plans [S15][S44]. These are not required for the open-source library path.
- **Telemetry:** installation telemetry is on by default (`postinstall` script in `lang-core`; random installation ID, project identifier, versions, CI/Docker flag); runtime telemetry is off unless `OPENUI_RUNTIME_TELEMETRY_ENABLED=1`; "Browser calls never send runtime telemetry"; opt out with `OPENUI_TELEMETRY_DISABLED=1` or `DO_NOT_TRACK=1` [S10]. Package `postinstall.cjs` was confirmed in the published tarball [S16].

### 3.2 AG-UI — what matters

- **Events:** 1.0 defines 31 event types in eight families: run lifecycle (`RUN_STARTED`, `RUN_FINISHED`, `RUN_ERROR`, `STEP_*`), text messages (`TEXT_MESSAGE_*`), tool calls, state (`STATE_SNAPSHOT`, `STATE_DELTA`, `MESSAGES_SNAPSHOT`), reasoning, activity (`ACTIVITY_SNAPSHOT`, `ACTIVITY_DELTA`), subagents, passthrough (`RAW`, `CUSTOM`) [S20].
- **Transport:** HTTP POST carrying `RunAgentInput`, response as `text/event-stream` with one protocol event per SSE `data:` payload is the default binding; HTTP+Protobuf is optional; custom transports (e.g., WebSockets) are allowed if they provide ordered, complete event delivery, terminate cleanly and distinguish truncation [S22][S23]. The SSE binding has **no stream resumption** (`Last-Event-ID` not used); a dropped stream is a truncated run; re-running is a new run with a new `runId` [S23].
- **Generative UI:** AG-UI explicitly says it is **not** a generative-UI spec; A2UI, Open-JSON-UI and MCP-UI are specs that can be carried by AG-UI [S21]. It can also carry custom generative UI standards.
- **Activity:** structured progress that a UI renders as its own widget, kept in the message sequence; snapshots/deltas by `messageId`, with an open `activityType` string [S24]. This maps naturally to tinyBot's "activity panel"/task progress, but the UI still has to be built.
- **Interrupts:** human-in-the-loop pause is modelled as the run **ending** with an interrupt outcome, then a new run carrying `resume` responses [S25]. That fits approval/input, not tinyBot's live Pause/Resume/Stop of a running desktop task.
- **Maturity:** 1.0 frozen spec/JSON Schema; 1.1 draft; active daily development; large npm download base; MIT.

### 3.3 A2UI — what matters

- **Protocol:** agent-to-renderer JSON messages `createSurface`, `updateComponents`, `updateDataModel`, `deleteSurface`; transport-agnostic; v1.0 added bidirectional function calls, per-component `@catalogId`, single-message `createSurface`, and removed hard-coded theme from the protocol (client owns styling) [S32].
- **Catalogs:** the client advertises supported catalogs; a catalog defines components, functions and instructions via JSON Schema; the agent can only use catalog components; clients can restyle or replace the basic catalog; custom domain catalogs (e.g., `FlightCard`) are first-class [S34].
- **Model output:** models write either **A2UI Express** (compact positional DSL inside `<a2ui>...</a2ui>`) or **Direct JSON** (inside `<a2ui-json>...</a2ui-json>`), with conversational prose outside the tags; the Agent SDK compiles/heals/validates and emits standard A2UI wire JSON. Custom inference formats are supported; server code can also construct A2UI messages directly without an LLM (deterministic/macro/classifier paths) [S33].
- **SDK layers:** Core (protocol/state), Agent (catalog negotiation, prompts, compilation, validation), Renderer (native components in the client) [S35].
- **Workers caveat:** `@a2ui/agent@0.4.0`'s published `src` statically imports `fs` and `path` in `src/skill/skill.js` and `src/processor/catalog-providers.js` [S36]. That is a portability risk in Cloudflare Workers (would need `nodejs_compat`/bundling or avoiding that SDK path). `@a2ui/web_core` is browser-oriented (Lit, signals, zod) [S38]. No workerd test was run for this report; this is static inspection only.

### 3.4 W3C Open UI and W&B OpenUI — short notes

- **W3C Open UI:** "The purpose of the Open UI, a W3C Community Group, is to allow web developers to style and extend built-in web UI components and controls" [S40]. Its scope is Research/Plan/Recommend proposals to standards bodies; out of scope includes novel UI patterns [S41]. It cannot render bot-generated interfaces and has no model/streaming/component-renderer layer.
- **W&B OpenUI:** "OpenUI let's you describe UI using your imagination, then see it rendered live. You can ask for changes and convert HTML to React, Svelte, Web Components, etc. It's like v0 but open source" [S42]. It runs as its own backend/frontend app (Docker or Python) and is a prototype/design tool, not a chat runtime. No releases were found in its GitHub releases feed; commit activity in 2026 is sparse (Jun 2026 security/renovate commits, prior Sep 2025). Its generated HTML/code approach would also raise content-trust questions if embedded in tinyBot.

---

## 4. Architecture fit for tinyBot

### 4.1 tinyBot baseline (from inputs)

- **Worker + PWA:** the Worker handles device login and serves the PWA for chat, connections and settings [PRD L51]. On desktop the sidebar sits beside the chat; on mobile the sidebar is hidden and a bottom bar holds Chat, Computers, Model and Memory [PRD L186–L192].
- **Hub DO:** one Durable Object holds shared memory, machine registry, machine notes and tool reports; it manages node connections and approvals; its tool broker is the sole dispatcher [PRD L52]. The Hub can call remote HTTP MCP services directly [PRD L56].
- **Bot DO:** each bot has one Durable Object and a Pi agent loop, with a separate conversation history per session; before a turn it checks the bot's selected cloud connection; the loop uses that connection for chat and dispatch; tool calls go through the Hub [PRD L53][PRD L202].
- **Desktop node:** Rust app on each computer, outbound secure WebSocket to the Hub over port 443, runs permitted local work and returns results via the Hub [PRD L54]. Local tools start off; only the desktop app changes them [PRD L67].
- **Models (exactly three connections):**
  1. **Cloudflare AI Gateway** via the Workers AI binding: `env.AI.run(model, input, { gateway: { id } })`, using provider keys stored in the gateway under `default`, or Cloudflare credits (Unified Billing) [MC L17–L27].
  2. **ChatGPT (legacy token):** direct OpenAI sign-in, subscription OAuth tokens encrypted at rest in the owner's Cloudflare account, calls the ChatGPT Codex backend through the Responses API; unofficial and can change [MC L29–L35].
  3. **Custom OpenAI-compatible API:** HTTPS base URL, API key in Workers Secrets, model ID; Worker sends Chat Completions or Responses-style requests; tool calling and vision depend on endpoint and model; endpoint must be reachable from Workers [MC L37–L43].
  - Before a turn, if the selected connection is unavailable, keep the draft, explain, and require an explicit resend; never auto-switch [MC L47].
- **Streaming in tinyBot:** the PRD does not mandate a specific PWA↔DO transport. The architecture is: model stream → Bot DO/Pi loop → PWA. Bot DO and Hub are Durable Objects, which can hold WebSockets (for nodes) and stream HTTP responses. A generative-UI layer must therefore be **transport-agnostic** or fit an SSE/WebSocket stream from the DO.

### 4.2 Thesys OpenUI in tinyBot

**What the model must output.** Each bot's model must emit **OpenUI Lang** as assistant text when it wants to render UI, according to a system prompt generated from tinyBot's registered component library. In **inline mode**, the model can answer with plain text, or fenced OpenUI Lang for UI; text outside fences is shown as chat [S7]. No native tool-calling or provider-specific mode is required for static UI; it is prompt-driven and works with any model in principle ("OpenUI Lang works with any model, agent framework, or chat UI" [S3]). The Pi example in OpenUI's docs connects Pi to OpenUI over an OpenAI-compatible text stream and injects `generateSystemPrompt(...)`; it says "Anything that can stream text can drive OpenUI's renderer" [S13].

**Fit with the three connections.**
- *Cloudflare AI Gateway:* Pi already turns `env.AI.run(...)` output into assistant deltas; OpenUI only consumes the resulting text. No extra gateway feature is needed. Caveat: OpenUI's hosted Gateway is a separate paid service and would bypass tinyBot's chosen connection; the open-source library path must be used.
- *ChatGPT legacy token:* Responses API output is text; a strong model is likely to follow OpenUI Lang, but the route is unofficial and its system-prompt/formatting behavior can change. OpenUI's Pi example uses a coding agent with OpenUI Gateway; there is no tinyBot-specific validation yet.
- *Custom OpenAI-compatible API:* works if the endpoint streams assistant text and respects a system prompt. If it does not stream, OpenUI can still render the complete response at the end (`isStreaming=false`), but there is no progressive UI. Endpoints/models with weak instruction-following are the main risk (see benchmark below).

**Small-model evidence (vendor-run, not independent).** Thesys publishes a language/model benchmark using its own parser (`lang-core 0.2.16`), 31 models, 46 briefs, four generations each [S11]:

| Model (examples) | Structural validity |
| --- | ---: |
| Grok 4.6 / GPT-5.6 Sol | 99.5% |
| Claude Opus 4.8 / Gemini 3.7 Flash | 98.9% |
| Kimi K3 / Claude Opus 5 / Muse Spark 1.2 | 96.2% |
| Claude Sonnet 4.6 | 92.9% |
| Qwen3.8 2.4T | 91.8% |
| GLM-5.3 | 90.8% |
| DeepSeek V4 Flash | 85.8% |
| DeepSeek V4 Pro | 84.2% |
| GPT-5.6 Luna | 83.7% |
| Qwen3.8 27B / Gemini 3.6 Flash | 78.8% |
| Gemini 3.5 Flash-Lite | 78.3% |
| Qwen3.6 27B | 68.5% |
| Qwen3.6 35B-A3B | 61.4% |
| Gemma 4 31B | 46.7% |
| Phi-4 | 44.0% |
| Gemma 4 26B-A4B | 29.9% |
| Ministral 8B | 27.2% |
| Granite 4.1 8B | 14.7% |
| DiffusionGemma 26B-A4B | 13.0% |
| LFM 2.5 2.6B | 3.3% |

The same vendor's framework benchmark (46 briefs × 6 models × 3 formats × 4 generations; scored by the OpenUI parser) reports structural validity OpenUI 96.9%, A2UI 95.6%, json-render 82.8%, with 1,104 runs per format; it also reports cost per 46-screen pass lower for OpenUI than A2UI in that setup [S12]. These are **vendor benchmarks with the OpenUI parser as scorer**; treat the relative numbers as directional, not independent validation. They do support the qualitative point: frontier models follow the DSL well; small/local models can fail badly and need a plain-text fallback.

**Streaming.** OpenUI is streaming-first: the Renderer accepts accumulated `response` text and `isStreaming`, parses partial output, and validates against the component library; `onError` exposes structured errors [S6]. The transport is not specified by OpenUI. tinyBot can keep its existing Bot DO → PWA stream (SSE or WebSocket), accumulate text deltas per assistant message, and pass them to the Renderer. OpenUI's own chat UI adapters include OpenAI, OpenAI Responses, AG-UI, Vercel AI, LangGraph and eve stream formats [S8], but tinyBot does not need its chat UI to use the Renderer directly.

**Cloudflare Workers.** OpenUI's docs say `generateSystemPrompt` from `@openuidev/lang-core` "has no React dependency, so it works in any Node, Edge, or serverless backend" [S9]. Static inspection of the published `@openuidev/lang-core@1.3.0` tarball found no Node built-in imports in `dist/index.mjs`, `dist/cloud.mjs` or `dist/runtime.mjs`; it has no runtime dependencies and peer-depends on `zod` (and optionally the MCP SDK) [S16]. The exports include `generateSystemPrompt`, `parse`, `createParser`, `createStreamingParser`, `buildMessage`, `parseMessage`; a quick Node import and `parse()` call succeeded with `zod@4`. The React renderer (`@openuidev/react-lang`) imports React and uses `document`, so it belongs in the PWA, not the Worker [S17]. The `lang-core` package does ship a `postinstall` script that runs `node ./postinstall.cjs` (telemetry) [S16]; set `OPENUI_TELEMETRY_DISABLED=1`/`DO_NOT_TRACK=1` in build/install if the project's "no telemetry" stance includes install-time telemetry [S10]. A workerd runtime test was not run; this is static inspection plus the vendor's Edge claim.

**Security/architecture cautions.**
- tinyBot's Hub tool broker is the sole dispatcher; model tool calls go through the Bot DO/Hub with Off/Ask/Allow and local checks [PRD L52][v7 §5]. OpenUI's `Query`/`Mutation` and `toolProvider` execute browser-side functions/MCP calls directly (through your API routes or an MCP client) [S6]. Wiring that to tinyBot tools would create a second dispatch path outside the broker. Safer: render **static** UI and surface actions through `onAction` to the app/Bot DO, or use custom actions for Pause/Stop/Undo, with authorization enforced server-side.
- The hosted **OpenUI Gateway/Autofix** sends generation content to Thesys (`api.thesys.dev`) [S15]. That conflicts with tinyBot's data boundary ("data stays in the owner's Cloudflare account", "project receives no telemetry" [PRD L130][v7 §10]). The open-source path is local; do not adopt Gateway/Autofix by default.
- OpenUI's install-time telemetry is build-time, not end-user runtime telemetry; still a supply-chain consideration for a privacy-focused open-source project [S10].
- OpenUI's `react-ui` built-in chat surfaces and component libraries are optional. Adopting `AgentInterface` would bring its own sidebar/thread layout and design, which conflicts with locked v7; the documented custom-chat-UI path is the compatible one [S8].

### 4.3 AG-UI in tinyBot

**Layer.** AG-UI would sit between the **Bot DO** (producer) and the **PWA** (consumer), replacing or wrapping tinyBot's own run-event format. It does not render UI and has no components, so it cannot by itself satisfy any visual or styling requirement.

**What the model must output.** Nothing AG-UI-specific. The model still produces whatever tinyBot asks it to produce (plain text, OpenUI Lang, A2UI, tool calls); the Bot DO maps its loop events into AG-UI events (`RUN_STARTED`, `STEP_*`, `TEXT_MESSAGE_*`, `TOOL_CALL_*`, `ACTIVITY_*`, `STATE_*`, `RUN_FINISHED`, etc.). This makes AG-UI model-provider-neutral and compatible with all three model connections. It also means AG-UI does not solve the "bot-to-user UI" rendering problem; it solves the runtime event/state contract.

**Streaming and transports.** Default is HTTP POST + SSE: client sends one `RunAgentInput` JSON; response is `text/event-stream` with one AG-UI event per `data:` payload; the producer closes the body after the terminal event [S22][S23]. Protobuf over HTTP is optional. Custom transports (WebSockets, message buses) are allowed if they satisfy ordered delivery, input delivery, clean termination vs truncation, and error paths [S22]. tinyBot's Bot DO could:
- return an SSE `Response` from a Worker/DO route for a run; or
- carry the events over a WebSocket (custom binding) between DO and PWA.

**Gaps that matter for tinyBot:**
- **No resumption in the SSE binding:** a dropped stream cannot be re-entered; the consumer must treat it as truncated and start a new run [S23]. tinyBot's runs can involve long desktop actions and a user who switches sessions/reloads the PWA; the Bot DO would have to persist run events and replay/hydrate the session itself. AG-UI does not provide this.
- **Pause/Resume/Stop:** AG-UI's interrupt pattern is for human input/approval: the run ends with an interrupt, and the client starts a new run with `resume` [S25]. tinyBot's Pause holds at the current step and Resume continues the same run; Stop cancels and leaves a receipt; local tray Stop pauses the node. These remain app/Bot DO semantics; AG-UI can carry informational/custom events about them but does not define live run pause/cancel.
- **Approvals:** AG-UI interrupts could model tool approval in the PWA, but tinyBot's approval is enforced by the Hub tool broker and can only narrow local access [PRD L126]; the protocol must not be treated as the authority.
- **Activity events fit well:** `ACTIVITY_SNAPSHOT`/`ACTIVITY_DELTA` are designed for structured progress rendered as a widget, and `STEP_*`/tool-call events can feed the activity panel and task card [S24][S20].

**Cloudflare Workers compatibility.** `@ag-ui/core@1.0.5` has no dependencies (peer `zod`); `@ag-ui/client@1.0.5` depends on RxJS, uuid, fast-json-patch, untruncate-json and AG-UI packages. Static inspection of the built `dist/index.mjs` showed no Node built-in imports (only `process.env` guards wrapped in `typeof process` checks), so core/client are plausible in Workers/browser; however, no official Cloudflare Workers binding or test was found, and no workerd test was run here. The Python SDK is not usable in a Worker. If tinyBot only needs PWA ↔ DO, a custom JSON event format may be simpler; AG-UI's benefit grows if multiple clients or external agents need the same event contract.

### 4.4 A2UI in tinyBot

**What the model must output.** The model writes A2UI UI blocks inside sentinel tags (`<a2ui>...</a2ui>` for Express, `<a2ui-json>...</a2ui-json>` for Direct JSON) alongside conversational prose; the Agent SDK compiles/heals/validates them into standard A2UI wire messages (`createSurface`, `updateComponents`, `updateDataModel`, `deleteSurface`) [S33]. A2UI supports custom inference formats and server-side construction of messages without a model; the client renderer draws the messages with registered native components [S33][S34]. A2UI Express is explicitly designed to be more compact than wire JSON and easier for smaller/faster models; the docs say JSON wire format is ~3× longer than positional constructor calls and deep nesting increases errors especially on smaller models [S33]. A2UI also has an experimental "decision model" path where a model picks components and a decision model builds the screen.

**Streaming.** A2UI is a streaming protocol by design: the renderer incrementally applies surface/component/data updates; the protocol is transport-agnostic (docs mention AG-UI, A2A, MCP, WebSockets, SSE) [S32][S35]. tinyBot could carry A2UI messages over its own DO→PWA stream or over AG-UI.

**Cloudflare Workers caveat.** The TypeScript Agent SDK (`@a2ui/agent@0.4.0`) is ESM with dependencies on `@a2ui/web_core` and `antlr4ng`, and its published source statically imports `fs` and `path` in `src/skill/skill.js` and `src/processor/catalog-providers.js` [S36]. That likely requires compatibility work in Workers (nodejs_compat/bundling, or avoiding filesystem-based catalog/skill loaders). `@a2ui/web_core` 0.18.0 depends on Lit/signals/zod and is designed for client renderers, not Workers [S38]. No workerd test was run. By contrast, OpenUI's `lang-core` explicitly targets Edge/serverless and is dependency-free [S9][S16]. A2UI Python agent SDKs are not for Workers.

**Styling.** A2UI v1.0 removed theme properties from `createSurface` and defers visual styling to the client's native theme [S32]. A custom catalog + custom React components can implement v7 exactly (active bot accent, Ink on fills, pill actions, Plus Jakarta Sans). This is a good architectural fit for per-bot theming, provided the renderer is tinyBot's own React code.

### 4.5 Summary of architecture fit

| Question | Thesys OpenUI | AG-UI | A2UI |
| --- | --- | --- | --- |
| What must the model output? | **OpenUI Lang** text (or text plus fenced OpenUI Lang in inline mode) | Nothing AG-UI-specific; backend maps loop events to AG-UI events | **A2UI Express** or **Direct JSON** inside sentinel tags (or server-generated messages with no model) |
| Required provider features | Streaming assistant text; system-prompt support; sufficient instruction-following | Any (protocol layer) | Streaming output; system-prompt/instruction-following if model generates; server compilation/validation helps |
| Where does rendering happen? | Browser/PWA (React renderer); prompt generation/parsing can run in Worker/Edge | None (app must render) | Browser/PWA native renderer; Agent SDK compiles on server (Worker caveat with `@a2ui/agent`) |
| Fits Cloudflare Workers? | Prompt/parse: yes per docs + static inspection; React renderer is client-side. Postinstall telemetry must be opted out if desired. | Core/client pure JS per static inspection; custom WS binding needed for DO WebSockets; no official Workers binding found; no workerd test | Agent SDK has `fs`/`path` static imports in v0.4.0 → needs spike; renderer client-side |
| Fits DO→PWA streaming? | Yes; transport-agnostic; accumulate text → Renderer `isStreaming` | Yes via SSE or custom WebSocket binding; SSE binding has no resumption | Yes; stream A2UI messages; transport-agnostic |
| Handles pause/stop/run state? | No; app/Bot DO must supply state and actions | No live pause/stop; interrupts are input/approval and end the run; run state is app-owned | No; app/Bot DO must supply state |
| Data boundary | Open-source core local; hosted Gateway/Autofix sends data to Thesys (avoid by default) | Open protocol/SDKs local; no hosted requirement | Open-source SDKs local; no hosted requirement |
| Licence | MIT | MIT | Apache-2.0 |

---

## 5. Custom styling fit with locked design v7

### 5.1 What the visual requirements actually say

The locked Direction 3 ("Card Studio") requirements in the current PRD/addenda [PRD L212–L229][BOT-SESSIONS L7–L20][BOT-COMPUTER-ICONS L7–L77]:

- **Composition:** rounded bot cards with subordinate session rows to the left of the desktop chat sheet; flat surfaces, pill actions, Plus Jakarta Sans; active task and large step count prominent in chat.
- **Identity:** flat lowercase "b" with round ink stroke, paper ring and circular accent core; lighter grey "tiny" + bold "Bot"; tagline "Your agent. Your machine."; no dimensional marks or campaign objects in product controls.
- **Colour:** Mint Deep `#17A673` (default accent), Apricot `#F6A35D`, Citron `#C0D956`, Honey `#E8BE47`; Ink `#1D2228`; Paper `#FFFFFF`; Frost `#F3F5F7`; Tiny Grey `#6E7781`. Chat, logo and itinerary illustration follow the active bot. In the sidebar and mobile picker, the **entire selected bot card** is filled with that bot's accent; other cards stay white with their own accent stamps. Sunny starts Apricot; Pip starts Mint Deep; new bots default to Mint Deep; pink, blue and Cash Green are excluded.
- **Selected card details/contrast:** stamp glyph on a light tint; Ink for name, role, session titles, chevrons, computer glyphs and counts; checked row is white with a bold title, a check and `aria-current="true"`; other session rows use a lighter tint of the card colour. Ink contrast on fills: Apricot 7.86:1, Mint Deep 5.14:1, Citron 10.14:1, Honey 9.06:1. Idle computer icons use light tiles; `+N` has a dashed ink border; working/paused icons use an ink outline and a dot with a white ring (paused uses a lighter tile and grey dot).
- **Sidebar/session behaviour:** bot cards appear in desktop sidebar and mobile "Bots and sessions" sheet. Collapsed shows one session; the selected bot shows its open session, others show the most recently opened. Multiple sessions show a button with chevron + "N more sessions", `aria-expanded`, accessible name "Show all sessions for Sunny"; single session omits the button. Expand shows all sessions most-recently-opened first; "Show fewer" restores one row; expansion is per-bot until reload; neither action changes the selection.
- **Computer icons:** one icon per accessible computer under each bot, max four in the bot's own recency order, then `+N` ("Show all computers for Sunny (+2 more)") opening "Computers for Sunny". macOS = laptop glyph, otherwise screen glyph; accessible name includes computer + bot; compact row of separate controls, not a tab strip/segmented control/full-width bar; selecting an icon opens that computer's detail and resumes that bot's last open session. Active state only while **that bot** is using the computer; working and paused both count; multiple icons can be active for one multi-machine task.
- **Pin:** only in "Computers for `<bot>`" (opened from header, icon, `+N` or session). Machine detail and account-wide Computers have no pin control or pin wording. Control says "Pin" or "Pinned"; accessible name "Unpin `<computer>` for `<bot>`"; status "Pinned for Sunny: MacBook Pro"; header may show the pin as status and opens the bot list. Pin belongs to the bot across its sessions (not "the chat"); one pin per bot; pin is a preference, not a lock. The interface must never say the pin belongs to the chat.
- **Task cards:** name every machine in use, one line per machine, with usage marks; Pause and Stop apply to the whole task; removing access to one machine removes it from the running task, continues on the others, and stops with an explanation if none remain.

### 5.2 App shell vs in-chat

The clean split for the library question:

| Layer | Requirements | Who owns it |
| --- | --- | --- |
| **App shell (outside any generative-UI library's scope)** | Desktop/mobile layout; sidebar + mobile bottom bar/sheet; bot cards; session rows/disclosure; selected-card full accent fill; per-bot theme switching; header; composer and drafts; computer icon rows and overflow; account-wide Computers; one-bot computer list; machine detail; pin controls; Manage agent access; pairing; Machine notes; Settings → Model/Memory/Theme; logo/brand; typography; contrast; responsive breakpoints; desktop tray. | tinyBot's own PWA/React app (and desktop Rust tray). None of OpenUI, AG-UI or A2UI provides this shell. OpenUI's optional `AgentInterface` does provide a chat shell, but it is a different shell and would replace v7, not implement it. |
| **In-chat (potential generative-UI scope)** | Assistant text replies and task outcomes; "Check me in" suggested action; flight/itinerary illustration; activity panel/task card with computer/app names, task title, step count and seat confirmation; multi-machine task card lines; Pause/Resume/Stop controls; task-source labels in other sessions; inline memory receipt with Undo/Restore; blocked-send/recovery notices; delegation indicator; shared-work usage marks; approval prompts. | The message container and fixed controls may be tinyBot React components; a generative-UI renderer can be used for **assistant-authored** components inside the message. Live state, controls and receipts come from the Bot DO/Hub, not from the model. |
| **Hybrid** | Task card appears in chat and activity panel; computer icon active state and Computers usage marks mirror the same run state; memory receipt in chat + Settings → Memory; machine notes in machine detail; theme affects chat + sidebar card. | Shared app state + components. No library can own the cross-surface consistency. |

**Implications for styling:**
- **Thesys OpenUI:** if tinyBot registers **its own components** (e.g., `TaskCard`, `MemoryReceipt`, `Itinerary`, `Button` using v7 tokens) and uses the custom-chat-UI path, v7 styling is fully achievable [S5][S8][S14]. Active-bot accent can be a CSS custom property / React context read by those components. The built-in `openuiLibrary`/`openuiChatLibrary` and `AgentInterface` styles would not match v7 and are not required. Per-bot theme changes must re-render components with the new accent; OpenUI has no theme system in the protocol, so this is ordinary app state.
- **A2UI:** v1.0 explicitly removed theme from the protocol and leaves styling to the target framework's native theme [S32]. Custom catalog + custom React components can implement v7 tokens and per-bot accents exactly; no conflict with the selected-card fill (which is shell).
- **AG-UI:** carries events only; styling is entirely the app's, so it neither helps nor conflicts. If AG-UI carries A2UI/OpenUI payloads, those renderers apply the styling.
- **W3C / W&B:** not applicable.

**One important scoping point:** the current tinyBot documents describe **fixed** in-chat surfaces (task card, memory receipt, itinerary, check-in action), not arbitrary model-composed forms, tables or charts. If that fixed set is all tinyBot needs, a generative-UI library is not required for requirements coverage: fixed React components driven by Bot DO/Hub events can implement all in-chat rows with less model risk. The value of OpenUI/A2UI is if the bot should **compose or vary interfaces dynamically** (e.g., a seat-picker form, comparison table, custom check-in flow), which is not currently specified as a requirement.

---

## 6. Requirements coverage matrix

**Legend and abbreviations.** Values are `Supported`, `Partial`, `Not`, `Out of scope`.
- `Open UI` = **Thesys OpenUI** (the W3C group and W&B app are not scored in this column; neither is a runtime for tinyBot's bot-to-user UI). `AG-UI` = CopilotKit AG-UI protocol. `A2UI` = Google-originated A2UI.
- `Out of scope` = the requirement is app-shell/chat-state/desktop-tray and outside the library's layer; the app must implement it. `Partial` = the library provides a piece (e.g., rendering primitive, event, action) but the requirement also needs app/Bot DO/Hub logic, or has a material limitation. `Not` = library layer could cover it in principle but it does not.
- Source abbreviations: `PRD` = `inputs/PRD.md`; `AM` = `AGENTS-AND-MACHINES.md`; `BCI` = `BOT-COMPUTER-ICONS.md`; `BS` = `BOT-SESSIONS.md`; `CP` = `CHAT-PIN-AND-MACHINE-NOTES.md`; `NAV` = `NAVIGATION-BOTS-AND-SESSIONS.md`; `MC` = `MODEL-CONNECTIONS.md`; `NOTES` = `NOTES.md`; `V7` = `grok-bot-alternative-design-v7.html`. `L…` are line numbers; `§` are section headings.

### 6.1 App shell, navigation, layout, visual identity (SH)

| ID | Requirement | Source | Layer | Open UI (Thesys) | AG-UI | A2UI | Notes |
| --- | --- | --- | --- | --- | --- | --- | --- |
| SH-01 | Responsive PWA: desktop at 1440×900 and mobile at 390×844, no horizontal scrolling. | PRD L235–L236; NOTES L86 | App shell | Out of scope | Out of scope | Out of scope | PWA/CSS layout. |
| SH-02 | Desktop: sidebar beside chat; sessions grouped under each bot; bot list scrolls independently; one **Computers** entry at bottom; composer alone in chat footer; compact computer icon row under each bot's sessions. | PRD L186; NOTES L7 | App shell | Out of scope | Out of scope | Out of scope | OpenUI `AgentInterface` has its own sidebar/thread layout; using it would replace this shell. Use custom chat UI [S8]. |
| SH-03 | Mobile ≤800 px: sidebar hidden; bottom bar has **Chat, Computers, Model, Memory**; header opens **Bots and sessions** as a bottom sheet (dialog on desktop for picker/settings); four tabs; no desktop tab bar. | PRD L190–L192, L236; NAV L15 | App shell | Out of scope | Out of scope | Out of scope | — |
| SH-04 | Shared bot cards in desktop sidebar and mobile Bots-and-sessions sheet; Direction 3 Card Studio: rounded bot cards with subordinate session rows left of the desktop chat sheet. | PRD L196, L214; BS L5 | App shell | Out of scope | Out of scope | Out of scope | — |
| SH-05 | Collapsed cards show one session (selected bot: open session; others: last opened). Multiple sessions show chevron + remaining count ("2 more sessions"), `aria-expanded`, accessible name ("Show all sessions for Sunny"); single session omits button. Expand shows all sessions most-recently-opened first; "Show fewer" restores one row; expansion per bot until reload; neither action changes selection/chat. | PRD L198–L200, L243; BS L29–L31 | App shell | Out of scope | Out of scope | Out of scope | — |
| SH-06 | Choosing a session selects its bot, moves it to top, restores its chat and draft, closes mobile sheet; header and composer stay in place while history scrolls; background reply does not reorder sessions. | PRD L201; BS L32 | App shell | Out of scope | Out of scope | Out of scope | — |
| SH-07 | Per-bot settings vs per-session state: theme, model, automatic memory, memory ownership, pin and computer recency belong to the bot; title, messages, draft and blocked-send notice belong to the session. | PRD L202; BS L33 | App shell / state | Out of scope | Partial | Out of scope | AG-UI has threads/messages/state but no notion of tinyBot bot vs session or per-bot settings. App/Bot DO owns it. |
| SH-08 | Running or paused task is visible across that bot's sessions; another session labels it with its source title and disables repeat submissions; result/stop receipt goes only to the originating session. | PRD L202, L246; BS L32, L34 | In-chat + app state | Partial | Partial | Partial | All three can render/carry a task card or events (OpenUI/A2UI custom components; AG-UI activity/custom events), but cross-session routing and single-run state are Bot DO/app logic. |
| SH-09 | Header identifies the bot and its computer preference/pin status; header Settings opens Model and Memory for the active bot; tapping the bot on mobile opens Bots and sessions. | PRD L188–L192, L202; BCI L63; NAV L13 | App shell | Out of scope | Out of scope | Out of scope | — |
| SH-10 | Settings reachable from desktop header and mobile bar for Model and Memory; Settings links to Computers and Theme; "Use a subscription" kept separate. | PRD L188–L192, L239; NAV L15 | App shell | Out of scope | Out of scope | Out of scope | — |
| SH-11 | **Settings → Theme** immediately updates selected card fill, stamp and chat accent; other bots keep their colours; persists across sessions until reload. | PRD L204, L261; BCI L67–L77; NOTES L11 | App shell | Out of scope | Out of scope | Out of scope | Chat accent must be supplied to in-chat components via app theme context/CSS variables. |
| SH-12 | Direction 3 visual language: flat surfaces, pill actions, Plus Jakarta Sans; active task and large step count prominent in chat. | PRD L214–L215 | App shell + in-chat | Out of scope | Out of scope | Out of scope | Typography/controls are app CSS; in-chat components can use these tokens. |
| SH-13 | Identity: flat lowercase "b" (round ink stroke, paper ring, circular accent core), lighter grey "tiny" + bold "Bot", tagline "Your agent. Your machine."; no dimensional marks/campaign objects in product controls. | PRD L216–L218 | App shell | Out of scope | Out of scope | Out of scope | — |
| SH-14 | Palette and per-bot accents: Mint Deep `#17A673` default, Apricot `#F6A35D`, Citron `#C0D956`, Honey `#E8BE47`; Ink `#1D2228`, Paper `#FFFFFF`, Frost `#F3F5F7`, Tiny Grey `#6E7781`. Chat, composer, activity panel, logo and itinerary illustration follow the active bot. Selected sidebar/mobile card is filled with that bot's accent; other cards stay white with their own stamps. Sunny Apricot, Pip Mint Deep; new bots default Mint Deep; exclude pink, blue, Cash Green. | PRD L220–L229; BCI L67–L77; NOTES L122 | App shell | Out of scope | Out of scope | Out of scope | In-chat custom components must read active accent rather than hard-code colours. A2UI v1.0 has no theme in protocol (client-owned) [S32]. |
| SH-15 | Selected-card details/contrast: stamp on light tint; Ink for name, role, session titles, chevrons, computer glyphs, counts; checked row white, bold, check, `aria-current="true"`; other rows lighter tint; idle icons light tiles; `+N` dashed ink border; working/paused icons ink outline + white-ring dot (paused lighter tile/grey dot); ≥4.5:1 text, ≥3:1 icons (Ink 5.14:1 on Mint Deep). | PRD L227–L229; BS L7–L20 | App shell | Out of scope | Out of scope | Out of scope | App CSS/component requirements. |
| SH-16 | Each sidebar/mobile bot card shows its own accent even when not active; app does not become a multi-accent theme; product logo may stay on active bot's accent. | BCI L67–L77 | App shell | Out of scope | Out of scope | Out of scope | — |
| SH-17 | Keyboard/accessibility: session disclosure focus stays on the control after toggle; accessible name and `aria-expanded` change; computer icon accessible names include computer and bot; buttons have names such as "Unpin `<computer>` for `<bot>`". | PRD L243, L255; BCI L10, L20, L61 | App shell | Out of scope | Out of scope | Out of scope | Custom OpenUI/A2UI components receive normal React accessibility props; the app must implement them. |
| SH-18 | Prototype-only deep links, capture states and "Simulate" affordances for screenshots. | NOTES L13–L110; BS L38 | Demo tooling | Out of scope | Out of scope | Out of scope | Not product requirements; listed so they are not confused with product UI. |

### 6.2 Bot computer icons, Computers, access, pins, notes, pairing (CO)

| ID | Requirement | Source | Layer | Open UI (Thesys) | AG-UI | A2UI | Notes |
| --- | --- | --- | --- | --- | --- | --- | --- |
| CO-01 | Each bot card has one icon per accessible computer: laptop glyph for macOS, screen glyph otherwise; compact row of separate controls (not tab strip/segmented/full-width bar); accessible name includes computer + bot (e.g., "MacBook Pro for Sunny"); restricted bot never shows an inaccessible computer. | PRD L71, L209, L255; BCI L5–L12; NAV L25 | App shell | Out of scope | Out of scope | Out of scope | — |
| CO-02 | Selecting a computer icon opens that computer's details and resumes that bot's most recently opened session; `+N` resumes the session and opens the bot's list. | PRD L209; BCI L12; NAV L25 | App shell | Out of scope | Out of scope | Out of scope | — |
| CO-03 | Cap of four icons after sorting; when more computers exist show **+N** with accessible name "Show all computers for Sunny (+2 more)"; opens **Computers for `<bot>`** containing every accessible computer, including offline and no-tool computers. | PRD L71, L209; BCI L16–L21; NAV L22 | App shell | Out of scope | Out of scope | Out of scope | — |
| CO-04 | Per-bot recency order: newest last-use first; never-used after used in pairing order; another bot's use does not reorder; starting a task updates last-use for every machine that task uses. | BCI L23–L33 | App shell / state | Out of scope | Out of scope | Out of scope | App/Hub data; icons are shell. |
| CO-05 | Icon active only while **this** bot is using the computer: working and paused both count; active fill uses bot accent + small ink dot; paused lighter fill/grey dot; another bot working does not activate; end returns idle without reordering; several icons can be active for one multi-machine task. | PRD L75; BCI L35–L52; BS L20 | App shell | Out of scope | Out of scope | Out of scope | — |
| CO-06 | Account-wide **Computers** list: cards show allowed bots, online/last-seen status, platform, reported tools, usage marks; labels "All bots (default) · Sunny, Pip", "Restricted to Pip", "No bots have access"; **Add computer** here; no pin controls. | PRD L208; NAV L21, L29–L35 | App shell | Out of scope | Out of scope | Out of scope | — |
| CO-07 | One bot's computers list: opened from icon, `+N`, header, or session; includes allowed offline/no-tool computers; shows explanation when empty; **All computers** opens the full list; **Pin/Pinned/Unpin** controls appear only here. | PRD L209; NAV L22–L25 | App shell | Out of scope | Out of scope | Out of scope | — |
| CO-08 | Machine detail (same from either list): **Manage agent access** separate from read-only local tool report; all four tool groups shown; no PWA switches, app lists, folder paths, command allowlists; **Machine notes** shown only when current bot has access; no pin control or pin wording; opening details never sets a pin; excluded bot sees "Unavailable to `<bot>`". | PRD L122, L210, L263, L270; BCI L58; NAV L25 | App shell | Out of scope | Out of scope | Out of scope | — |
| CO-09 | Pin control presence/wording: only in **Computers for `<bot>`**; says "Pin" or "Pinned"; accessible name "Unpin `<computer>` for `<bot>`"; status "Pinned for Sunny: MacBook Pro"; header may show pin as status and opens bot list; interface never says the pin belongs to the chat; machine detail and account-wide list have no pin. | PRD L79–L83; BCI L54–L65; CP L17 | App shell | Out of scope | Out of scope | Out of scope | Chronology: the 13 Dec pin note said "chat"; later 14–15 Dec decisions make it a bot-level preference across sessions. v7 shell is not involved. |
| CO-10 | Pin semantics: one pin per bot across all its sessions; pinning another replaces the pin; unpin returns free choice; pin is a preference, not a lock; show where the task actually runs; pin change does not move work or change access; only allowed machines can be pinned; access removal clears affected pin and explains why; offline machines stay pinned; required offline computer explains and runs nothing. | PRD L81–L83; CP L17–L19; BS L33 | App shell + state | Out of scope | Out of scope | Out of scope | Bot DO/Hub/agent logic; UI reflects. |
| CO-11 | Usage marks: list each working or paused agent on a computer separately from the pin; multiple agents can use the same machine simultaneously; never reject/queue; pause keeps the mark; stop/completion removes only the ending agent's mark. | PRD L85–L87; CP L21–L25 | App shell + in-chat | Partial | Partial | Partial | The rule and state are Hub/Bot DO; custom in-chat cards/AG-UI activity/A2UI components could display names/marks if given event data. |
| CO-12 | Machine notes: open via **Computer details → Machine notes**; stored by machine and authoring agent; author shown on every entry; check access on every read/write; allowed agents add own notes and read all authors' notes; excluded agents can do neither; notes stay out of bot Memory; demo labels examples and accepts short notes as current bot without sync; notes up to 300 characters. | PRD L89–L91, L130, L278; CP L27–L31; NOTES L130 | App shell | Out of scope | Out of scope | Out of scope | — |
| CO-13 | Manage agent access: computer details → checkboxes for agents; save; selecting everyone restores default (all current and future agents); restrictions are per computer; empty list keeps computer paired with no access; access enables no tools; copy for default/some/none states. | AM L19–L21, L29–L38; PRD L65–L67, L104; NAV L35 | App shell | Out of scope | Out of scope | Out of scope | — |
| CO-14 | Pairing UI: **Computers → Add computer** shows single-use code valid 10 minutes; demo **Simulate code entry**; confirm pending computer's unique short name (starts lowercase; up to 16 lowercase letters/digits/hyphens; duplicate rejected); **Allowed agents** starts with every agent checked; unchecking all pairs with no access; approve once; visible immediately to allowed agents; appears online with all four tool groups off. | PRD L100–L107, L263, L269–L271; AM L33–L38 | App shell | Out of scope | Out of scope | Out of scope | — |
| CO-15 | Approval/access UI: remote connectors start off; tools normally ask approval; approved computer tools default Allow; owner can restrict bots or require Ask for a bot×machine pair; cloud approval can only narrow local access; stale report cannot override local refusal. | PRD L126; V7 §5.1 | App shell + in-chat | Partial | Partial | Partial | OpenUI/A2UI can render an approval card/buttons; AG-UI interrupts can model approval; policy must remain in Hub broker. |
| CO-16 | Offline/disconnected states: show last-seen for a required offline computer; fail immediately without queuing or silently moving work; skip an offline routine step; a connection drop mid-action marks outcome unknown and avoids repeating a possible side effect. | PRD L144; CP L18–L19 | In-chat + state | Partial | Partial | Partial | Text/status can be rendered by any; state machine logic is Bot DO/Hub. |

### 6.3 In-chat UI (CH)

| ID | Requirement | Source | Layer | Open UI (Thesys) | AG-UI | A2UI | Notes |
| --- | --- | --- | --- | --- | --- | --- | --- |
| CH-01 | Assistant text replies and task outcomes in chat, including the check-in result naming seat 14A; clarification when needed; a stopped run must never display a later success message. | PRD L95–L98, L251–L254; V7 §2 | In-chat | Supported | Partial | Partial | OpenUI inline mode shows text outside fenced UI; AG-UI carries text via `TEXT_MESSAGE_*`, no renderer/layout; A2UI allows prose alongside surfaces but has no chat shell. "Stopped run never shows later success" is Bot DO run-state logic. |
| CH-02 | "Check me in" action/suggested prompt on the flight example sends the sample request with preferences (window seats, evening flights); shown on both layouts. | PRD L95, L250 | In-chat | Supported | Partial | Supported | OpenUI custom `Button` action / `@ToAssistant`; A2UI `Button` with `action` event; AG-UI can carry a frontend tool/custom event but has no component. App can also render this fixed button itself. |
| CH-03 | Flight itinerary illustration follows the active bot's accent colour. | PRD L227; NOTES L122 | In-chat | Supported | Out of scope | Supported | Custom React component (OpenUI/A2UI custom catalog) can consume active accent CSS variable; AG-UI has no renderer. |
| CH-04 | Activity panel/task card in chat: names computer and app, shows task title, step progress ("Checking in" at 2/3), identifies seat 14A; active task and large step count stay prominent; a request needing a local tool that is off shows the local enablement instruction. | PRD L96–L97, L214, L250–L256, L263 | In-chat | Partial | Partial | Partial | OpenUI/A2UI can render a custom `TaskCard` from app-supplied props/messages; AG-UI has step/tool/activity events suited to progress. Authoritative progress, seat data and tool-enablement messages must come from the Bot DO/Hub, not model text. |
| CH-05 | Multi-machine task card names every machine in use, one line per machine, with usage marks; Pause and Stop apply to the whole task; removing access to one machine removes it from the running task, the task continues on the remaining machines, and stops with an explanation if none remain. | PRD L75, L256; BCI L49–L52 | In-chat | Partial | Partial | Partial | Custom card rendering is possible in OpenUI/A2UI; data/actions are app/Bot DO. AG-UI can transport activity/custom events. |
| CH-06 | Pause/Resume/Stop in chat: Pause holds the run at the current step; Resume continues; Stop cancels, clears controls and leaves a receipt; repeat submissions disabled while running; composer enabled after stop; Pause and Stop side by side on mobile. | PRD L136, L192, L252–L253; BCI L50 | In-chat | Partial | Partial | Partial | Libraries can render pause/stop buttons and send an action (OpenUI custom action, A2UI action, AG-UI frontend tool/custom event), but none defines live run pause/stop. AG-UI interrupts end the run and resume as a new run; they are not this. |
| CH-07 | Task-source label and routing in other sessions: viewing another session shows "Task from Tokyo flight"; result or stop receipt appears only in the originating session; background reply leaves order alone. | PRD L246; BS L32, L34 | In-chat + state | Partial | Partial | Partial | Rendering a label/banner is possible; routing/ownership is app/Bot DO. |
| CH-08 | Chat starts unpinned; header shows who chooses ("Sunny chooses") or the pin status; "Open the folder on that computer." (no computer named) gets a clarification and no run; agent chooses a permitted machine per task and never defaults to list order/previous task. | PRD L251–L252; CP L9–L11 | In-chat + state | Partial | Partial | Partial | Clarification text is supported by OpenUI inline mode / AG-UI text / A2UI prose; machine-choice policy and no-default rule are agent/Bot DO logic, not library features. |
| CH-09 | Inline memory receipt: after a save show "Remembered" with the text and **Undo**; Undo removes it from active memory while preserving the chat and offers **Restore**. Blocked sends save no memory. | PRD L152, L172, L260; V7 §4 | In-chat | Partial | Partial | Partial | Custom component + action can render/trigger Undo/Restore; persistence and scope rules are Hub SQLite/Bot DO. |
| CH-10 | Blocked-send UI: keep the draft; show "Nothing ran" and **Open Model**; show the specific message for each failure (none, missing gateway, missing/expired ChatGPT, missing custom settings/key, endpoint unreachable, key rejected); require explicit resend; no automatic retry; blocked notice stays with its session. | PRD L172–L174, L201, L282–L288; MC L61–L72 | In-chat + shell | Out of scope | Out of scope | Out of scope | This is pre-run chat state; no run/stream exists yet. Must be app-rendered; see §9 of MODEL-CONNECTIONS for exact copy. |
| CH-11 | Model status/recovery in chat: identify the problem, offer recovery ("Open Model", reconnect/replace/remove), never reveal a saved key or token, demo shows "Demo only · no real credentials", no credential fields, no auto-switch to another connection. | PRD L172–L174, L283–L288; MC L74–L78 | In-chat + settings | Out of scope | Out of scope | Out of scope | Security/state UI owned by app; no run starts. |
| CH-12 | Local delegation indicator in activity panel names the CLI (Codex/Claude) and computer; offline PC cannot offer delegation; cloud model selection stays unchanged; CLI credentials stay local. | PRD L178–L180, L262; MC L49 | In-chat | Partial | Partial | Partial | Custom activity card can display CLI/computer; data/selection rules are Bot DO/app. |
| CH-13 | Shared work: two bots can work on the same computer; both usage marks appear in chat and on the computer card; pause keeps both marks; stop clears only the ending bot's mark; neither waits for the other. | PRD L277; CP L21–L25; NOTES L81 | In-chat + shell | Partial | Partial | Partial | Marks are Hub/Bot DO state; custom components/events can render them. |
| CH-14 | Tool approval prompt (Ask): asks the user to approve a cloud/remote tool call; approval can only narrow local access; approved computer tools default Allow; a local refusal cannot be overridden by a stale report. | PRD L126; V7 §5.1 | In-chat | Partial | Partial | Partial | AG-UI interrupts are the closest protocol fit for human approval, but end/resume runs; OpenUI/A2UI action buttons can ask; policy enforcement is Hub. |
| CH-15 | Composer is the only control in the chat footer on desktop; drafts, chat history and blocked notices are per session; header and composer remain in place while history scrolls. | PRD L186, L201; NOTES L7 | App shell | Out of scope | Out of scope | Out of scope | Existing chat shell must stay; this is why custom-chat-UI mode matters for OpenUI. |

### 6.4 Settings: Model, Memory, Theme (SE)

| ID | Requirement | Source | Layer | Open UI (Thesys) | AG-UI | A2UI | Notes |
| --- | --- | --- | --- | --- | --- | --- | --- |
| SE-01 | **Settings → Model** shows exactly three cloud connections (Cloudflare AI Gateway, ChatGPT legacy token, custom OpenAI-compatible API) with statuses and example summaries, a tick on the bot's selected connection, "Demo only · no real credentials", no credential fields, and one selection per bot; never switch automatically. | PRD L160–L174, L188, L283–L288; MC L51–L59 | App shell | Out of scope | Out of scope | Out of scope | — |
| SE-02 | Connection selection UI: tick marks selected connection even if expired/disconnected; opening details leaves selection intact; ready unselected connection offers "Use for Sunny/Pip"; changing a bot's selection affects its next turn; changing/disconnecting a shared connection affects every bot using it. | MC L7, L47, L51–L53 | App shell | Out of scope | Out of scope | Out of scope | — |
| SE-03 | Cloudflare AI Gateway detail: pick gateway ID and `provider/model`; show stored provider keys vs Cloudflare credits; show who pays; sample IDs; disconnect detaches gateway and leaves provider keys in Cloudflare; no key entry in tinyBot. | PRD L164, L284; MC L17–L27 | App shell | Out of scope | Out of scope | Out of scope | — |
| SE-04 | ChatGPT legacy token detail: **Connect ChatGPT** → **Simulate sign-in**; **Reconnect ChatGPT**; **Mark as expired**; **Disconnect**; statuses "Connected", "Expired · Reconnect needed", "Not connected"; no credential input; tokens are remote-encrypted; unofficial route. | PRD L165, L285–L287; MC L29–L35, L55–L59, L74–L78 | App shell | Out of scope | Out of scope | Out of scope | — |
| SE-05 | Custom API detail: HTTPS base URL, API key, model ID; **Key stored**, **Replace**, **Remove**; never return saved key; **Use sample settings** fills `https://llm.example.com/v1` and `sample-model`; **Simulate saving key**; test **Endpoint unreachable** and **Key rejected**; disconnect. | PRD L166, L286; MC L37–L43, L55–L59, L74–L78 | App shell | Out of scope | Out of scope | Out of scope | — |
| SE-06 | Sidebar/Settings summaries match model statuses: "AI Gateway · google/sample", "ChatGPT plan · legacy token", "Custom API · sample-model"; status strings include "Not configured", "Stored provider keys", "Cloudflare credits", "Not connected", "Connected", "Expired · Reconnect needed", "Key missing", "Key stored", "Endpoint unreachable", "Key rejected". | MC L55–L59; PRD L284–L285 | App shell | Out of scope | Out of scope | Out of scope | — |
| SE-07 | Local delegation UI: "Use a subscription"/**Delegate to Codex** (and Codex/Claude separately in product) in Model; demo sample Mac reports only Codex; offline PC cannot offer delegation; cloud selection unchanged; CLI credentials/quota stay on computer. | PRD L176–L180, L262; MC L49 | App shell | Out of scope | Out of scope | Out of scope | — |
| SE-08 | **Settings → Memory**: list scope, source message, allow edits and deletion; per-bot automatic memory switch (on by default); turning it off makes a new preference add no entry; removed state/restore; memory ownership per bot shared across sessions; notes are separate. | PRD L148–L156, L260; BS L33; V7 §4 | App shell | Out of scope | Out of scope | Out of scope | — |
| SE-09 | **Settings → Theme**: try Honey, Citron, Mint Deep, Apricot for the active bot; immediate card/chat update; readable text/stamp/check/session controls/icons/status dots/+N; other bot keeps its stamp; switch bots and back to check persistence. | PRD L204, L261; BCI L77 | App shell | Out of scope | Out of scope | Out of scope | — |
| SE-10 | Settings navigation: header **Settings** for Model and Memory; mobile bar has Model/Memory; Settings links to Computers and Theme; picker/settings use bottom sheet on phone, dialog on desktop. | PRD L188–L192, L239; NAV L15; NOTES L7 | App shell | Out of scope | Out of scope | Out of scope | — |
| SE-11 | Credentials/privacy UI: never display saved keys/tokens; exclude them from logs, chat, memory, tool payloads and errors; demo has no credential input or real network/auth/inference; data lives in owner's Cloudflare account; project gets no telemetry. | PRD L130, L174; MC L74–L78; V7 §10 | App shell + security | Out of scope | Out of scope | Out of scope | Note OpenUI install telemetry and hosted Gateway as third-party data/privacy considerations; not a tinyBot UI feature. |
| SE-12 | Memory vs notes separation: automatic memory belongs to bot/global scope; Machine notes belong to machine + author and are not in Memory; automatic memory switch is per bot. | PRD L91, L148–L152; CP L29; BS L33 | App shell / data | Out of scope | Out of scope | Out of scope | — |

### 6.5 Desktop tray (DT)

| ID | Requirement | Source | Layer | Open UI (Thesys) | AG-UI | A2UI | Notes |
| --- | --- | --- | --- | --- | --- | --- | --- |
| DT-01 | Tray/desktop status: tray names active bots and recent actions; local **Stop** aborts work on this machine, ends child processes and leaves node paused; only someone at that computer can resume; chat controls cannot clear this local pause. | PRD L109–L111, L138–L140; V7 §5.1 | Desktop tray | Out of scope | Out of scope | Out of scope | Rust GUI, outside web/generative UI. |
| DT-02 | Desktop local permission settings: Screen, Folders, Commands, Local agent CLI all off by default; only desktop app changes them; `settings.toml` read every call; missing/invalid closes access; tray toggles/reload; audit log/recent activity; macOS permission guidance. | PRD L67, L109–L118; V7 §5.1–5.2 | Desktop tray | Out of scope | Out of scope | Out of scope | — |
| DT-03 | Desktop pairing UI: enter the single-use code in the new computer's tinyBot tray; node generates key pair, keeps private key local, registers public key/platform/hostname; local unpair removes private key; recent activity/audit accessible in tray. | PRD L100–L107, L140; V7 §5.1 | Desktop tray | Out of scope | Out of scope | Out of scope | Demo uses **Simulate code entry** in PWA. |

**Matrix totals (64 rows: SH 18, CO 16, CH 15, SE 12, DT 3):**
- **Open UI (Thesys), in-chat CH rows:** 3 Supported (CH-01, CH-02, CH-03), 9 Partial (CH-04..CH-09, CH-12..CH-14), 0 Not, 3 Out of scope (CH-10, CH-11, CH-15).
- **AG-UI, CH rows:** 0 Supported, 11 Partial (CH-01, CH-02, CH-04..CH-09, CH-12..CH-14), 0 Not, 4 Out of scope (CH-03, CH-10, CH-11, CH-15).
- **A2UI, CH rows:** 2 Supported (CH-02, CH-03), 10 Partial (CH-01, CH-04..CH-09, CH-12..CH-14), 0 Not, 3 Out of scope (CH-10, CH-11, CH-15).
- **Pure app-shell, settings, tray and visual rows** (SH-01..SH-06, SH-09..SH-18; CO-01..CO-10, CO-12..CO-14; SE-01..SE-12; DT-01..DT-03) are **Out of scope for all three**. Rows that mix shell with run/agent state (SH-07, SH-08, CO-11, CO-15, CO-16) have Partial values where a protocol or component can display app-supplied state.

This is why "can it meet all our requirements" is **no** for any one library.

> Note on counting: the matrix is grouped; some rows combine sub-bullets from the same acceptance criterion (e.g., SH-05 covers collapsed/expanded sessions). Every distinct UI requirement found in the inputs is represented; prototype-only deep links/capture scripts are grouped in SH-18 and excluded as demo tooling. If the reviewer wants a one-bullet-per-sentence expansion, the source citations in each row identify the underlying lines.

---

## 7. Gaps and risks

### 7.1 Thesys OpenUI

| Area | Gap/risk | Evidence/notes |
| --- | --- | --- |
| Scope | Does not provide sessions, bot cards, computer icons, pin placement, settings, access management, pairing, theme switching of the shell, or desktop tray. | All SH/CO/SE/DT rows; OpenUI's own chat UI is a different shell [S8]. |
| Model dependence | Model must write valid OpenUI Lang; small/local models can fail structurally (vendor benchmark: 8B–26B models 15–47%; high-end 96–99.5%). A custom OpenAI-compatible endpoint may be such a model. | [S11]; [S12]. Benchmark is vendor-run; no tinyBot-specific test. |
| Provider variability | No native API requirement beyond streaming text/system prompt, but endpoints that don't stream or don't honor system prompts degrade to final-only or broken UI; ChatGPT legacy route is unofficial. | [S9][S13]; MC L29–L43. |
| System-prompt overhead | Every UI-capable turn needs component signatures/rules in context; inline mode reduces this by allowing plain text without UI, but the prompt still consumes tokens and may conflict with tinyBot's existing system prompt/memory/tool definitions. | [S4][S7][S9]; 4,000-token memory budget and tool definitions in v7 §4/§6. |
| Runtime semantics | No run lifecycle, pause/stop, tool approval, cross-session task visibility, memory persistence, drafts or blocked-send state. All app/Bot DO work. | Matrix CH rows; [S6][S7]. |
| Security/authority | Browser-side `toolProvider` / `Query` / `Mutation` can call functions or MCP directly, creating a path around the Hub tool broker and its Off/Ask/Allow + local checks. Use static UI/custom actions only, validated server-side. | [S6]; PRD L52, L126; v7 §3/§5. |
| Data boundary | Hosted Gateway/Autofix sends material to `api.thesys.dev`; this conflicts with the owner-Cloudflare data model. Must use the open-source local path and disable/avoid Gateway. | [S15]; PRD L130; v7 §10. |
| Telemetry | `lang-core` install telemetry on by default (`postinstall`); runtime telemetry off unless enabled; browser calls don't send runtime telemetry. For a "no telemetry" project, opt out at install/CI and document it. | [S10][S16]. |
| Maturity/churn | Packages are under active rapid release (`react-ui` 0.20.5, `lang-core` 1.3.0); OpenUI Lang 1.0 changed message/action syntax from earlier versions; pin versions and test upgrades. | [S1][S6][S16][S18]; docs evolution guide. |
| Styling | Built-in libraries/AgentInterface are not v7-styled; custom component library is required to meet Card Studio, per-bot accents, pill actions, Plus Jakarta Sans. | [S5][S8][S14]; PRD L214–L229. |
| Accessibility | No built-in guarantee for tinyBot's exact ARIA names/focus/contrast; custom components must implement them. | SH-15/SH-17. |

### 7.2 AG-UI

| Area | Gap/risk | Evidence/notes |
| --- | --- | --- |
| Not a UI library | No components, styling, chat shell or design system; every visual requirement remains app work. | [S20][S21]. |
| Stream resumption | HTTP+SSE binding explicitly has no resumption; dropped stream = truncated run; new run needs new `runId`. Long desktop tasks and mobile session switching require Bot DO replay/hydration or a custom transport. | [S23]. |
| Transports | Only HTTP+SSE and HTTP+Protobuf are standard bindings; WebSocket is allowed as a custom transport but tinyBot must implement the binding contract itself. | [S22]. |
| Pause/Stop semantics | No live pause/resume/stop events; interrupts end the run for input/approval and resume via a new run. Pause/Stop/local tray stop remain app/Bot DO logic. | [S25]; PRD L136–L140. |
| Extra layer | Adds an event protocol and SDK dependency if only the PWA consumes events; tinyBot's own Bot DO/PWA protocol may be simpler. Value increases with multiple clients (web, desktop, terminal) or external agents. | Architecture judgment based on docs; not an empirical result. |
| Workers support | Core/client look pure JS by static inspection, but no official Workers binding/test was found and no workerd test was run. Python SDK not usable in Worker. | [S26][S27]. |
| Spec evolution | 1.0 is frozen/stable, 1.1 is draft; SDKs/integrations move quickly. Pin versions. | [S19][S20]. |
| Governance confusion | Often attributed to Google because of the Google ADK blog; actually CopilotKit-originated. Ensure team/stakeholders use the right name. | [S19][S28]. |

### 7.3 A2UI

| Area | Gap/risk | Evidence/notes |
| --- | --- | --- |
| Workers portability | `@a2ui/agent@0.4.0` statically imports `fs` and `path`; compiling Express/Direct JSON in a Worker needs `nodejs_compat`/bundling or avoiding the filesystem-based paths. No workerd test was run. | [S36]. |
| Not a chat shell | No sidebar/sessions/composer/settings/run control; like OpenUI, only the UI protocol/render layer. | [S32][S35]. |
| Model output requirements | Model must produce Express or Direct JSON inside sentinel tags (unless server constructs messages); JSON wire format is verbose (~3× positional), and small-model reliability isn't documented in a per-model table like OpenUI's. Express and server validation/compile reduce this. | [S33]. |
| Verbosity/cost | OpenUI's vendor benchmark puts A2UI at ~3× tokens vs OpenUI and lower render success/structural validity in that setup; treat as vendor-run directional evidence. | [S12]. |
| Package/protocol versioning | Protocol is 1.0 (Nov 2026), but npm packages are 0.x (`@a2ui/react` 0.17.1, `@a2ui/agent` 0.4.0, `web_core` 0.18.0); API churn possible. | [S36]–[S38]. |
| Styling | No issue for v7: v1.0 removed theme from the protocol; client controls styling. Requires custom catalog + React components. | [S32][S34]. |
| Governance | Repo now at `a2ui-project/a2ui`, but Google remains the lead author/announcer; if "neutral open standard" matters, check governance details beyond this research. | [S29]–[S31]. |

### 7.4 W3C Open UI, W&B OpenUI

- **W3C Open UI:** wrong layer; no bot/model/streaming/rendering runtime. Not a candidate for "UI where a bot interacts with the user". Could only inform accessibility/component semantics for tinyBot's own React controls.
- **W&B OpenUI:** standalone design/prototype app; not embeddable in tinyBot's chat; generated code/HTML would need sandboxing if ever used; low maintenance activity since mid-2026; no releases found. Its name causes ambiguity with Thesys OpenUI.

---

## 8. Options (factual descriptions; no option selected here)

These options are stated as "what it would mean / what it covers / what it costs". The second reviewer gives the opinion.

### Option A — Adopt Thesys OpenUI as-is (including its AgentInterface chat UI)

- **What:** Use OpenUI's full prebuilt chat surface and built-in component libraries for tinyBot's chat.
- **Covers:** Streaming chat, component rendering, OpenUI's own threads/sidebar, built-in cards/forms/charts/charts; OpenUI Lang.
- **Conflicts/costs:** Replaces or heavily restyles the locked v7 shell (sidebar, bot cards, session cards, per-bot fill, computer icons, pins, settings); its thread/sidebar model does not map to tinyBot's bots/sessions/computer state; still needs all shell and run logic; vendor built-in styling doesn't match v7.
- **Assessment facts:** Documented route, but incompatible with "keep the locked v7 shell" unless the shell is rebuilt around it.

### Option B — Use Thesys OpenUI only for assistant-message generative UI (custom chat UI + custom component library)

- **What:** Keep the existing v7 PWA shell. Register tinyBot components (`TaskCard`, `MemoryReceipt`, `Itinerary`, `PillButton`, etc.) with `defineComponent`/`createLibrary`. Generate the OpenUI system prompt in the Worker/Bot DO using `@openuidev/lang-core`. Stream OpenUI Lang from the model through the existing Bot DO → PWA stream. Use `<Renderer response isStreaming library onAction>` in the assistant message; use inline mode so normal replies stay text. Handle actions as app commands/messages; do not wire browser `toolProvider` to Hub tools. Disable install telemetry if desired; do not use hosted Gateway/Autofix.
- **Covers:** Dynamic/model-composed in-chat UI (CH-01..CH-06, CH-08, CH-09, CH-12..CH-14 as partial/rendered), with v7 styling.
- **Costs:** Model compliance risk for small/custom models; system-prompt/token overhead; component library work; dependency churn; fallback to plain text needed; no run/session logic from OpenUI.

### Option C — AG-UI as the Bot DO ↔ PWA event protocol, with OpenUI as the renderer for inline UI

- **What:** Bot DO emits AG-UI events (`RUN_STARTED`, `STEP_*`, `TEXT_MESSAGE_*`, `TOOL_CALL_*`, `ACTIVITY_*`, `STATE_*`, `CUSTOM`, `RUN_FINISHED`) over SSE or a custom WebSocket binding. The PWA consumes them; assistant text that contains OpenUI Lang (or fenced blocks) is rendered by OpenUI's Renderer; task/activity events feed tinyBot's own `TaskCard`/activity panel. Pause/Stop remain custom app messages/commands and Bot DO logic. OpenUI has an AG-UI adapter in its chat UI stack, though the custom Renderer approach can also be used [S8].
- **Covers:** A standardized runtime event contract plus generative UI rendering; useful if clients beyond the PWA (e.g., desktop app, terminal, integrations) may consume the same run stream. AG-UI provides activity/interrupt/state models that align with progress and approval.
- **Costs:** Two layers to integrate and version (AG-UI 1.0 + OpenUI 1.3/0.20); need custom WS binding or SSE + Bot DO replay because SSE has no resumption; no protocol pause semantics; more upfront work than Option B; model risk unchanged.

### Option D — AG-UI as runtime protocol, with A2UI as the declarative UI spec/renderer

- **What:** Bot DO emits AG-UI events; A2UI messages are carried as custom/raw/state events (or via AG-UI's A2UI middleware); the PWA uses `@a2ui/react` with a tinyBot custom catalog/renderer. Model output is A2UI Express/Direct JSON compiled by an A2UI Agent SDK (or server-generated A2UI messages).
- **Covers:** Standard-aligned protocol + declarative UI + custom design system; supports A2A/MCP/ADK ecosystem; client-owned styling fits v7 and per-bot themes.
- **Costs:** `@a2ui/agent` Workers portability needs a spike; package versions 0.x; more verbose generation (vendor benchmark); two standards to integrate; still no shell/run control. If using model-generated UI, need compile/validation on server.

### Option E — A2UI embedded directly (without AG-UI)

- **What:** Keep tinyBot's Bot DO → PWA stream; carry A2UI JSON messages alongside/replacing assistant content; PWA renders with `@a2ui/react` and a custom catalog. Could use A2UI Express compiled server-side or construct A2UI messages deterministically from run events.
- **Covers:** Declarative in-chat UI with client-owned styling; deterministic/server-generated UI avoids model DSL risk; no need for AG-UI if only PWA.
- **Costs:** Agent SDK Workers caveat; 0.x renderer packages; model verbosity/reliability; custom catalog work; no shell. Deterministic A2UI for fixed cards may be over-engineered compared with plain React components.

### Option F — Build tinyBot's in-chat UI as fixed React components driven by Bot DO/Hub events (no generative-UI library)

- **What:** Keep v7 shell; render assistant text, task card, memory receipt, itinerary, Pause/Stop, etc. with tinyBot's own React components. Bot DO/Hub emits structured events (existing or AG-UI-like); optionally let the model emit a small, strictly validated JSON schema for the few variable parts, or derive them from tool results.
- **Covers:** All fixed in-chat requirements with no model-DSL risk and no third-party runtime dependency; full styling/accessibility control.
- **Costs:** No arbitrary model-composed interfaces; each new UI shape requires app code/release. Does not deliver "the bot composes UI" unless later extended with OpenUI/A2UI.

### Option G — Adopt W3C Open UI or W&B OpenUI

- **What:** Use the W3C community group outputs or W&B's standalone generator.
- **Factual assessment:** Neither provides an embeddable bot-to-user generative UI runtime. W3C Open UI is a standards effort; W&B OpenUI is a separate app with sparse 2026 maintenance and no releases found. Not a match for the stated requirement.

### Cross-option open questions for Chen

1. **Which "Open UI"?** Thesys OpenUI (openui.com / `thesysdev/openui`), or W3C Open UI (open-ui.org), or W&B OpenUI (`wandb/openui`)? This report assumes Thesys.
2. **Which "Google's AG-UI"?** The CopilotKit AG-UI as used with Google ADK (Google blog), or Google's own A2UI, or Google's A2A?
3. **Is the goal dynamic model-composed UI inside chat, or fixed in-chat cards driven by run state?** The current docs specify fixed surfaces (task card, memory receipt, itinerary, check-in action); no requirement yet for arbitrary model-generated forms/tables/charts. If fixed, Option F may satisfy everything; if dynamic, OpenUI/A2UI becomes relevant.
4. **Which models must work?** All three connections, including arbitrary custom OpenAI-compatible endpoints and smaller local models? This is the largest determinant of OpenUI/A2UI viability.
5. **Is a model-written DSL acceptable for every bot?** Or should UI generation be opt-in/capability-gated per model/connection, with plain-text fallback?
6. **Is the runtime event layer needed beyond the PWA?** If only the PWA uses Bot DO events, AG-UI adds a protocol layer without a current second client; if multiple clients/external agents are planned, AG-UI's value increases.
7. **Does tinyBot's "project receives no telemetry / data stays in owner's Cloudflare account" rule also cover build-time telemetry and optional vendor services?** This affects OpenUI's postinstall telemetry and hosted Gateway/Autofix.

---

## 9. Sources (all consulted on 15 December 2026)

1. Thesys OpenUI GitHub repository — https://github.com/thesysdev/openui
2. Thesys OpenUI README (raw) — https://raw.githubusercontent.com/thesysdev/openui/main/README.md
3. OpenUI documentation introduction — https://www.openui.com/docs
4. OpenUI Lang overview — https://www.openui.com/docs/openui-lang/overview
5. OpenUI Defining Components — https://www.openui.com/docs/openui-lang/defining-components
6. OpenUI The Renderer — https://www.openui.com/docs/openui-lang/renderer
7. OpenUI Interactivity (inline mode, actions) — https://www.openui.com/docs/openui-lang/interactivity
8. OpenUI Custom chat UI — https://www.openui.com/docs/build-agents/custom-chat-ui
9. OpenUI System Prompts (Edge/serverless note) — https://www.openui.com/docs/openui-lang/system-prompts
10. OpenUI Telemetry — https://www.openui.com/docs/openui-lang/telemetry
11. OpenUI language and model benchmark — https://www.openui.com/benchmarks/language/agent.md
12. OpenUI generative-UI framework benchmark — https://www.openui.com/benchmarks/framework/agent.md
13. OpenUI Pi integration example — https://www.openui.com/docs/build-agents/frameworks/pi
14. OpenUI Shadcn custom component-library example — https://www.openui.com/docs/openui-lang/examples/design-systems/shadcn
15. OpenUI Gateway documentation — https://www.openui.com/docs/gateway
16. npm registry metadata and tarball, `@openuidev/lang-core@1.3.0` — https://registry.npmjs.org/@openuidev/lang-core
17. npm registry metadata, `@openuidev/react-lang@1.3.0` — https://registry.npmjs.org/@openuidev/react-lang
18. npm registry metadata, `@openuidev/react-ui@0.20.5` — https://registry.npmjs.org/@openuidev/react-ui
19. AG-UI GitHub repository — https://github.com/ag-ui-protocol/ag-ui
20. AG-UI README (raw) — https://raw.githubusercontent.com/ag-ui-protocol/ag-ui/main/README.md
21. AG-UI documentation, Generative UI specs and origin table — https://docs.ag-ui.com/concepts/generative-ui-specs
22. AG-UI 1.0 specification, Transports — https://docs.ag-ui.com/spec/1.0/basic/transports/index
23. AG-UI 1.0 specification, HTTP + Server-Sent Events — https://docs.ag-ui.com/spec/1.0/basic/transports/http-sse
24. AG-UI 1.0 specification, Activity events — https://docs.ag-ui.com/spec/1.0/events/activity
25. AG-UI documentation, Interrupts — https://docs.ag-ui.com/concepts/interrupts
26. npm registry metadata and tarball, `@ag-ui/core@1.0.5` — https://registry.npmjs.org/@ag-ui/core
27. npm registry metadata and tarball, `@ag-ui/client@1.0.5` — https://registry.npmjs.org/@ag-ui/client
28. Google Developers Blog, "Delight users by combining ADK Agents with Fancy Frontends using AG-UI" (26 Sep 2025) — https://developers.googleblog.com/delight-users-by-combining-adk-agents-with-fancy-frontends-using-ag-ui/
29. Google Developers Blog, "Introducing A2UI: An open project for agent-driven interfaces" (15 Dec 2025) — https://developers.googleblog.com/introducing-a2ui-an-open-project-for-agent-driven-interfaces/
30. Google Developers Blog, "A2UI 1.0: Build delightful, fast, reliable, agentic experiences" (11 Nov 2026) — https://developers.googleblog.com/a2ui-10-build-delightful-fast-reliable-agentic-experiences/
31. A2UI GitHub repository (formerly google/A2UI; redirects) — https://github.com/a2ui-project/a2ui and https://github.com/google/A2UI
32. A2UI v1.0 Protocol Specification — https://a2ui.org/specification/v1.0-a2ui/
33. A2UI Inference Formats — https://a2ui.org/concepts/inference-formats
34. A2UI Catalogs — https://a2ui.org/concepts/catalogs
35. A2UI SDKs — https://a2ui.org/concepts/sdks/
36. npm registry metadata and tarball, `@a2ui/agent@0.4.0` — https://registry.npmjs.org/@a2ui/agent
37. npm registry metadata, `@a2ui/react@0.17.1` — https://registry.npmjs.org/@a2ui/react
38. npm registry metadata and tarball, `@a2ui/web_core@0.18.0` — https://registry.npmjs.org/@a2ui/web_core
39. PyPI metadata, `a2ui-core` — https://pypi.org/pypi/a2ui-core/json
40. W3C Open UI website — https://open-ui.org/
41. W3C Open UI GitHub repository / charter — https://github.com/openui/open-ui
42. W&B OpenUI GitHub repository — https://github.com/wandb/openui
43. Google Developers Blog, "Announcing the Agent2Agent Protocol (A2A)" (9 Apr 2025) — https://developers.googleblog.com/en/a2a-a-new-era-of-agent-interoperability/
44. OpenUI pricing page (free tier / paid plans) and v7 design document `inputs/grok-bot-alternative-design-v7.html` (local input; not a URL)
45. npm downloads API (last-week counts queried 15 Dec 2026) — https://api.npmjs.org/downloads/point/last-week/@openuidev/react-lang (and equivalent endpoints for `@openuidev/lang-core`, `@openuidev/react-ui`, `@ag-ui/core`, `@ag-ui/client`, `@a2ui/react`, `@a2ui/web_core`)


<div class="appendix"></div>

# Opinion: "Open UI" vs "Google's AG-UI" for tinyBot

**Reviewer:** Claude Opus 5.5 · **Date:** 15 December 2026
**Reviewed:** `RESEARCH-OPENUI-VS-AGUI.md` (read in full), checked against `inputs/PRD.md`, `inputs/NOTES.md` and the v7 HTML.
**Spot checks run today:** npm registry metadata and published tarballs (`@openuidev/lang-core` 1.3.0, `react-lang` 1.3.0, `observability`, `devtools`, `@ag-ui/client` 1.0.5, `@a2ui/agent` 0.4.0); the GitHub API for six repositories; the OpenUI docs pages for telemetry, system prompts, custom chat UI, interactivity, the Pi example and the benchmark; the AG-UI pages on the SSE transport and interrupts; the three Google Developers Blog posts; and the Cloudflare docs for the Pi harness and `node:fs`. I modified nothing in the report, the inputs or the prototype.

---

## 1. Verdict

Neither "Open UI" nor AG-UI can meet all of tinyBot's requirements. About four-fifths of what Chen specified is the app shell: bot cards, sessions, computer icons, pins, Computers, Settings, theme and the tray. No library in this space provides that shell, and the locked v7 design rules out adopting someone else's. The in-chat surfaces the documents actually describe are a fixed set: task card, memory receipt, itinerary, the check-in action, Pause/Stop and the blocked-send notice. They are best built as tinyBot's own React components, driven by run state from the Bot DO, not drawn by the model. My recommendation is to build those first and **not adopt OpenUI, AG-UI or A2UI as dependencies now**. If Chen wants the bot to compose new interfaces itself, run a time-boxed OpenUI spike for "content" cards only, gated by model. Never use it for controls that carry authority.

---

## 2. Is the identification sound?

### "Open UI"

The identification is mostly sound. Among the three candidates the report considered, Thesys OpenUI (`thesysdev/openui`, openui.com) is the only embeddable library for UI that a bot composes. The W3C Open UI Community Group is a standards body. W&B OpenUI is a standalone prompt-to-UI app (I confirmed its last commits were in June 2026 and it has no releases or tags).

**The report missed one likely candidate: Open WebUI** (`open-webui/open-webui`, about 161k stars, roughly seven times any other candidate). Many people say "Open UI" when they mean Open WebUI. It is a complete self-hosted chat application (SvelteKit front end, Python back end) for Ollama and OpenAI-style APIs. It is not an embeddable component library, it cannot run on Workers, and it would replace the whole v7 shell. Its licence is a custom "Open WebUI License" with a branding clause that, above 50 users, forbids removing or replacing the "Open WebUI" branding. That would conflict directly with tinyBot's identity requirements. It is not a fit, but Chen should rule it out explicitly.

A less likely reading is OpenAI's ChatKit (`openai/chatkit-js`, Apache-2.0), a chat UI kit. If Chen heard "OpenAI UI", that is the thing. It is also a chat shell rather than a v7-compatible renderer.

**Chen should confirm:** the openui.com one (Thesys), Open WebUI, or something else seen in a demo.

### "Google's AG-UI"

This identification is sound and well evidenced. I confirmed the following:
- AG-UI is CopilotKit's protocol (`ag-ui-protocol/ag-ui`, MIT).
- The Google Developers Blog post of 26 Sep 2025, "Delight users by combining ADK Agents with Fancy Frontends using AG-UI", exists and says "The CopilotKit team released AG-UI".
- Google's own generative-UI project is A2UI. I verified the announcement posts of 15 Dec 2025 and 11 Nov 2026, and that `google/A2UI` now redirects to `a2ui-project/a2ui` (Apache-2.0).

"Google's AG-UI" is almost certainly either AG-UI as used with Google ADK, or a mix-up with A2UI.

**Chen should confirm** which one they meant, because the two are different layers. AG-UI is an event pipe between agent and app and has no components. A2UI is a component description format, which makes it the actual counterpart to OpenUI.

---

## 3. Can Open UI meet all tinyBot requirements?

**No.** The report's matrix is right on this, and the split is the key point for Chen:

| Layer | Examples from the PRD | Can a generative-UI library do it? |
| --- | --- | --- |
| **App shell** (most rows) | Sidebar and bot cards, the selected card filled with the accent, session disclosure with exact ARIA, computer icon rows capped at four with **+N**, Computers lists, pin placement rules, Manage agent access, pairing, Machine notes, Settings → Model/Memory/Theme, mobile bottom bar and sheet, logo, palette, contrast, tray | **No.** These are outside every library's scope. OpenUI's `AgentInterface` ships its *own* shell, which would replace v7 rather than implement it. |
| **In-chat, authoritative** | Pause/Resume/Stop, the stop receipt, "never show success after Stop", the task card's machines and step count, usage marks, memory receipt with Undo/Restore, tool approval (Ask), blocked-send notice with "Nothing ran", the cross-session "Task from Tokyo flight" label | **It should not.** The truth lives in the Bot DO and Hub. A library could *draw* these, but if the model authors them they can be wrong or spoofed (see §4, finding 3). Fixed components fed by run events are the correct design. |
| **In-chat, content** | The reply text, the itinerary card, and possibly future comparison tables, seat pickers or forms | **Yes, this is the only real fit.** Nothing in the current PRD requires these to be model-composed. |

So OpenUI could at most own the third row. The first two rows remain tinyBot code whichever library is chosen.

---

## 4. Errors, unsupported claims and weak spots in the report

Overall the report is careful and well sourced. Most of the facts I spot-checked are right (list at the end of this section). The problems are mainly omissions that tilt the comparison.

### Findings that change the conclusions

1. **It misses the runtime tinyBot will actually use.** v7 cites Cloudflare's Pi harness, and the Bot DO runs Pi Durable through the Agents SDK `PiHarness`. Cloudflare's docs say `PiHarness` "gives you a watch of each session's state, and you send it over WebSockets, HTTP, or RPC". Their Pi example streams sessions to a browser over WebSockets. Pi also provides `abort`, `steer`, queued inputs and `beforeTool` gates that can park a tool call "until a person approves it". So tinyBot already gets a session-state stream with durable replay, plus cancel and approval primitives, for free. That weakens the case for AG-UI (Options C and D) substantially. AG-UI's SSE binding has *no* resumption and its interrupts *end* the run, while Pi's own model is closer to what the PRD wants. None of the report's options is "use the PiHarness session watch over the existing WebSocket".

2. **It treats the transport as open when v7 has already chosen one.** The report says (§4.1) that "the PRD does not mandate a specific PWA↔DO transport" and discusses SSE as a first-class option. v7's component table, however, says the Worker "forwards the PWA's and the nodes' WebSockets to the Hub". The baseline is WebSocket. AG-UI's standard binding is SSE, so adopting AG-UI means writing a custom WebSocket binding, which is more work than the report's cost lines suggest.

3. **The security analysis stops at `toolProvider`; UI spoofing is the bigger risk.** The bot's context includes untrusted content: screenshots, web pages, files and tool output. If the model can render buttons, a prompt injection can make it draw a convincing **Approve**, **Stop** or **Undo** that does something else, or an `@OpenUrl` link to a phishing page. The report marks CH-14 (tool approval) "Partial" for OpenUI and A2UI, noting that "action buttons can ask". That should instead be a rule: approval prompts, Pause/Stop, Undo/Restore and the blocked-send notice are **never** model-authored, and any model-authored action goes to the Bot DO as a request that is checked there. `open_url` should be disabled or allow-listed.

4. **The OpenUI-plus-Pi evidence is weaker than §2.1 presents it.** The OpenUI Pi page uses `@earendil-works/pi-coding-agent` inside a Next.js route, calls **OpenUI Gateway** with `generateSystemPrompt({ cloud: true, ... })`, and renders through `AgentInterface`. tinyBot would use none of those. The OpenUI system-prompt docs also say the Gateway path **drops `inlineMode`**. The report's §4.2 does note the Gateway, but §2.1 lists this example as evidence of fit. In fact nobody has demonstrated OpenUI with Pi Durable inside a Durable Object.

5. **It overstates the A2UI Workers caveat.** I confirmed that `@a2ui/agent` 0.4.0's main entry re-exports `FileSystemCatalogProvider` and `skill/`, both of which statically `import * as fs from 'fs'`. However, tinyBot must already set `nodejs_compat` for `PiHarness`, and Cloudflare's docs say `node:fs` (an in-memory virtual filesystem) is available by default under `nodejs_compat` for compatibility dates from 2025-09-01. `InMemoryCatalogProvider` also exists. The import is therefore very likely harmless. It still needs a `wrangler dev` smoke test, but it is not a reason to prefer OpenUI over A2UI.

### Findings the report missed or understated (moderate)

6. **OpenUI's React renderer can load remote code in development.** `@openuidev/react-lang` 1.3.0 contains a top-level block: when `process.env.NODE_ENV === "development"`, it auto-mounts a devtools widget. That widget fetches `https://cdn.jsdelivr.net/npm/@openuidev/devtools@0/...` with a floating major version. Production bundles remove it when the bundler substitutes `NODE_ENV`. It still means dev builds run unpinned third-party code from a CDN, and the bare `process.env` reference will throw if the file is loaded without a bundler (as with the "open `prototype/index.html` directly" demo). This matters for a project whose stance is "no network, no telemetry".

7. **Runtime telemetry code is in the main bundle, though dormant.** The report's claim is correct: runtime telemetry is opt-in, gated on `OPENUI_RUNTIME_TELEMETRY_ENABLED=1` and overridden by `OPENUI_TELEMETRY_DISABLED` or `DO_NOT_TRACK`. Still, the PostHog client (endpoint `dgoeivjus9jfp.cloudfront.net`, with an embedded key) is imported by `index.mjs`, so it ships inside the Worker bundle. Install-time telemetry runs from `postinstall`, on by default. For tinyBot that means pinning versions, setting `DO_NOT_TRACK=1` in every install and CI step, and documenting both facts.

8. **The benchmark numbers need more caveats.** The figures match the vendor's page, but every row was scored with parser `lang-core 0.2.16`, which predates the "1.0" language, so the numbers may not reflect current syntax. The summary "8B–26B models 15–47%" includes the 31B Gemma at 46.7%. The most relevant datum goes unstated: **DeepSeek V4 Flash scores 85.8%**, and Cloudflare's own Pi example uses a DeepSeek V4.1 Flash model on Workers AI. A plausible default tinyBot model would therefore produce invalid UI on roughly 1 in 7 UI turns before any fallback.

### Minor issues

9. **The matrix over-credits the libraries.**
   - CH-01 is scored "Supported" for OpenUI even though it includes "a stopped run must never display a later success message", which no library can do.
   - CH-01 is "Supported" for OpenUI but "Partial" for A2UI, although both just pass prose through.
   - CH-02 (a fixed suggested action) and CH-03 (a fixed illustration) are trivially met by any React component.
   - The matrix needs a fourth column for "plain tinyBot React components (Option F)". That column would read "Supported" on nearly every CH row, and it is the comparison that actually decides this.

10. **Small errors.**
    - Source [S44] is used for two different things: the OpenUI pricing page and the v7 document.
    - Option B's coverage list omits CH-07, although the matrix scores it Partial.
    - `@openuidev/react-ui` has moved to 0.20.6 since the report was captured. That is not an error, but it shows how fast the 0.x packages move.

### Verified as correct

- **Licences:** OpenUI MIT, AG-UI MIT, A2UI Apache-2.0, W&B Apache-2.0, W3C "NOASSERTION".
- **Stars:** within a few dozen of the report's figures.
- **Versions and release dates:** `lang-core` 1.3.0 (7 Dec), `@ag-ui/core` and `client` 1.0.5 (17 Nov), `@a2ui/agent` 0.4.0 (12 Dec), `@a2ui/react` 0.17.1, `web_core` 0.18.0.
- **OpenUI telemetry:** the `postinstall` telemetry exists, and the opt-out variables match the docs.
- **OpenUI on Workers:** `lang-core` has no runtime dependencies and no Node built-in imports in its runtime entries. The MCP SDK appears only in a doc comment.
- **OpenUI Gateway:** confirmed that it drops options.
- **AG-UI transport:** the SSE binding states "No resumption … `Last-Event-ID` is not used".
- **AG-UI interrupts:** confirmed that "the run ends with an interrupt outcome" and that resuming starts a new run.
- **AG-UI client dependencies:** `@ag-ui/client` has no Node built-in imports.
- **Google blog posts:** all three titles and dates match.
- **A2UI repository:** the `google/A2UI` redirect works.
- **A2UI `fs` imports:** confirmed.

---

## 5. Recommendation

**Choose Option F now, with three amendments. Hold Option B as a gated spike. Reject A and G. Defer C, D and E.**

**F′: fixed tinyBot components on Pi's own session stream.**
- Build TaskCard (multi-machine lines, step count, usage marks), MemoryReceipt (Undo/Restore), Itinerary, the CheckIn action, the Pause/Resume/Stop bar, BlockedSend, ApprovalPrompt and the TaskSource label as v7-styled React components. Each reads the active bot's accent from app state.
- Feed them from a small, versioned tinyBot event schema that the Bot DO derives from `PiHarness.watch()` and sends over the existing Worker → DO WebSocket. Replay on reconnect from DO SQLite, so a reload or a session switch rehydrates the card.

**Amendment 1: give the events AG-UI's shape without the AG-UI dependency.**
- Name and structure them like AG-UI events (`RUN_STARTED`, `STEP_*`, `TEXT_MESSAGE_*`, `TOOL_CALL_*`, `ACTIVITY_SNAPSHOT/DELTA`, `RUN_FINISHED`), plus tinyBot custom events for pause, resume, stop, memory and usage marks.
- This costs nothing today. It keeps the door open to a real AG-UI adapter later, if a second client (desktop, CLI or third-party) appears.
- Adopting the AG-UI SDK now would add a custom WebSocket binding and an RxJS client, and would bring no pause semantics.

**Amendment 2: write the authority rule into the PRD now.**
Controls and receipts that change or report run state, memory, approvals or access are rendered only from Bot DO and Hub events, never from model output. This holds whatever happens with generative UI later.

**Amendment 3: if Chen wants model-composed UI, add OpenUI (Option B) narrowly.**
- Use it only for content cards inside the assistant message, in inline mode.
- Load it with a tinyBot library of a few v7 components and no `Query`, `Mutation` or `toolProvider`.
- Disable `open_url` or allow-list it.
- Enable it per connection or model through a capability flag, falling back to plain text on parse errors.
- Do not use Gateway or Autofix, and set `DO_NOT_TRACK=1` in every install.

**Why OpenUI and not A2UI for that slot:**
- OpenUI's text DSL streams through Pi's ordinary assistant text without a server compile step.
- Its custom-chat-UI path keeps v7 untouched.
- Its packages are at 1.x, against A2UI's 0.x.

A2UI is a close second, and the Workers caveat should not be the deciding reason (finding 5). Choose A2UI instead if Chen values a Google-backed open standard, or future A2A/ADK interoperability, over simplicity.

### What to spike first (in order)

1. **Run-state spike (needed whatever is chosen; about 2–3 days).** `PiHarness` in a Bot DO streams to the PWA over WebSocket, and a TaskCard renders from events.
   - Test: reload mid-run and confirm it rehydrates.
   - Test: Pause holds at the next tool boundary. Can a Pi `beforeTool` gate implement Pause, or is a custom park needed?
   - Test: Stop → `abort` cancels the in-flight node call, leaves a receipt, and no late success message appears.
   - Test: the receipt reaches only the originating session.
   This is where the real risk lies, and none of the libraries addresses it.

2. **OpenUI fit spike (only if the answer to Q3 below is "yes"; about 2 days).**
   - Run `generateSystemPrompt` and `createStreamingParser` inside `wrangler dev`.
   - Render `<Renderer>` with three v7 components in the PWA.
   - Run about 40 representative prompts through each connection tinyBot will really use: an AI Gateway model, the ChatGPT legacy route, and one small custom model.
   - Record structural validity, extra prompt tokens per turn, time to first card, and fallback behaviour. Include at least one prompt-injection test with a fake "Approve" button.
   - **Exit bar:** at least 95% valid UI on the default models, clean plain-text fallback otherwise, and no measurable regression in tool-call accuracy from the added system prompt.

3. **Optional: an A2UI comparison spike** under the same bar, only if Chen prefers the Google ecosystem.

---

## 6. Questions for Chen

1. **Which "Open UI" did you mean?** The openui.com library (Thesys), Open WebUI, or something seen in a demo? If you have the link or screenshot, please share it.
2. **By "Google's AG-UI", did you mean** the AG-UI protocol used with Google ADK, or Google's **A2UI**? They solve different problems: AG-UI carries events, A2UI describes components.
3. **Should the bot compose new interfaces itself** (forms, comparison tables, seat pickers), or is the current fixed set enough (task card, memory receipt, itinerary, check-in, Pause/Stop)? If the fixed set is enough, no generative-UI library is needed.
4. **Which models must render UI?** Is it acceptable that rich UI is enabled only for strong models, with small or custom models getting plain text?
5. **Do you agree with the authority rule?** That is: approvals, Pause/Stop, Undo/Restore and blocked-send notices are never drawn by the model.
6. **Does "the project receives no telemetry" also cover third-party install-time telemetry?** This applies to OpenUI's `postinstall` and to dev-mode CDN loads. Is "pinned, opted out and documented" acceptable, or is any such dependency disqualifying?
7. **Is a second client for the run stream planned** (desktop app, CLI, IM channels, external agents)? If so, a real AG-UI adapter becomes worth its cost. If not, the AG-UI-shaped internal schema is enough.
8. **Is spike 1 (run state over `PiHarness`) acceptable as the first engineering step,** before any UI-library decision is final?


---

*Models: research by OpenCode 1.19.5 with `ollama-cloud/deepseek-v4.1-flash:1214`. Opinion by Claude Code 2.1.336 on Chen's MacBook Pro, model `claude-opus-5-5` (confirmed in the session init event and every assistant message).*
