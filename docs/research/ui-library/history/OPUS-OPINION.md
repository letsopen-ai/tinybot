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
