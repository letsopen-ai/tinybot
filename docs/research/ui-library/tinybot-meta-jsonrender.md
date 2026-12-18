# tinyBot: Meta Astryx, OpenUI vs json-render, AG-UI vs json-render

Research and review · 16 December 2026

**Decisions recorded:** the app shell is shadcn/ui (React Aria base), not HeroUI; copying shadcn component source into the repo is fine. **Chen's reply (16 December 2026, 16:21):** "Did Meta also release a new frontend component library a while ago? Was it researched? How does OpenUI compare with json-render? And how does AG-UI compare with json-render?" The reply-content layer is compared before Chen confirms. Round 4 research by OpenCode with DeepSeek v4.1 Flash (1214); review and opinion by Claude Opus 5.5.

**Contents:** Opus verdict, OpenUI vs json-render, AG-UI vs json-render and spike plan first, then the full research report, then the full Opus opinion.

## Opus verdict

- **"Did Meta release a new frontend component library? Was it researched?"**
  - **Yes.** It is called **Astryx** (`meta/astryx`, MIT). Meta announced it in Beta on **18 June 2026**. It is built on React 19 and StyleX and has 150+ components. Today's version is 0.7.26.
  - **It was not researched before.** Rounds 1–3 never mention it, because round 3 only looked at Cloudflare and Vercel.
  - **It does not change the shadcn decision.** It is a Beta 0.x package you install, with its own styling system. You don't own the code the way you own copied shadcn code.
  - It does have the best mobile chat components I have seen so far, so borrow ideas from it.
- **"Copying in shadcn code is fine."** Noted. Nothing in this round changes that.
- **"How does OpenUI compare with json-render?"**
  - **They are direct competitors at the same layer.** Both have the model describe UI from a catalog you define, and both render that description with your own components.
  - **OpenUI's input is a compact text language** (OpenUI Lang). **json-render's input is JSON** (streamed as JSON Patch lines).
  - **The race is closer than the report says.** Two of its three reasons for OpenUI are weaker than stated:
    - OpenUI is not the older project. Its language packages came out two months *after* json-render's.
    - The benchmark is vendor-run. It used an old json-render version and a component set derived from OpenUI's own library.
  - **OpenUI's real advantage is size.** It sends about half as many tokens for the UI part.
  - **json-render's real advantages are a cleaner supply chain and less plumbing to write:**
    - no install script and no dormant telemetry code;
    - a local, offline spec-repair function;
    - a stream splitter that works with any transport.
  - **My recommendation:** keep OpenUI as the provisional choice. Before writing any reply-UI code, run a **two-day bake-off** on tinyBot's own 8 components and real models. If you skip the bake-off, stay with OpenUI.
- **"How does AG-UI compare with json-render?"**
  - **They are not comparable.** AG-UI is an event protocol that carries runs, text, tool calls and state between an agent and an app. It draws nothing.
  - json-render is a UI description plus a renderer, and it carries nothing.
  - They can be used together, but tinyBot doesn't need AG-UI. The Bot DO → PWA WebSocket (the Pi session watch) already does its job, and handles resumption better.

Whichever library is chosen, the authority rule stands. Approvals, Pause/Stop, Undo/Restore, blocked-send notices, task cards and receipts come only from Bot DO and Hub events, never from model-generated UI. Neither library enforces this; tinyBot's catalog and validator have to.

---

## Opus: OpenUI vs json-render

### 3.1 What actually separates them (after my checks)

| Factor | OpenUI (Thesys) | json-render (Vercel Labs) | Who it favours |
| --- | --- | --- | --- |
| **Age as a generative-UI library** | The repo (Dec 2024) was **renamed from `thesysdev/crayon`**, Thesys's earlier Crayon chat SDK (`@crayonai/react-ui`, Feb 2025).<br>The OpenUI Lang packages first shipped on **10 March** (`react-lang`) and **25 March 2026** (`lang-core`); 1.0 shipped on 12 Oct 2026. | `@json-render/core` 0.1.0 shipped on **14 Jan 2026**; now 0.24.0 | **Even.** json-render is slightly older. OpenUI has declared 1.0; json-render hasn't. |
| Adoption (npm, 8–14 Dec) | `lang-core` 1.76M, `react-lang` 1.15M | `core` 5.63M, `react` 3.10M | json-render, though downloads are weak evidence |
| Licence | MIT | Apache-2.0 | Neutral |
| Model output size | Compact DSL. The vendor's token table shows about 53% fewer tokens than json-render across 7 full-screen scenarios. | Verbose JSON Patch lines | **OpenUI.** This is its strongest real advantage. |
| Validity (vendor benchmark) | 96.9% "structural validity", 99.9% render success | 82.8% structural validity, **99.6% render success** | OpenUI, but see the caveats in §5 |
| Validation in the renderer | Validates Zod props during streaming; reports through `onError` | **The Renderer does not validate props** (I confirmed in `react@0.24.0`). Unknown types log a warning and render `null`. The host must call `validateSpec`/`catalog.validate`. | OpenUI, slightly. tinyBot validates in the Bot DO either way (round 2, §3.5). |
| Repair | Gateway/Autofix is a **hosted** Thesys service. Forbidden for tinyBot. | **`autoFixSpec()` runs locally** with no network, and `formatSpecIssues()` builds a repair prompt | **json-render** |
| Streaming in chat | You must write a splitter. Round 2 found that `stripFences()` joins every fence into one program, and that `parseMessage` markers (`]]>openui:`) are an injection risk. Pass only the body of one validated fence. | Ships `createMixedStreamParser({onText, onPatch})`, which works with any transport (push/flush), plus `splitSpecText()` for replay on reload. Inline mode uses ```` ```spec ```` fences. | **json-render.** The report has this backwards (§5, finding 3). |
| Prompt control | Round 2 found the stock inline section injects "output ONLY the changed statements", and `additionalRules` cannot remove it. Needs `inlineMode:false` and a tinyBot `preamble`. | `catalog.prompt({mode:"inline", customRules})`. Not yet audited for similar conflicts. | Unknown until the bake-off |
| Supply chain | `lang-core` has an install script that sends telemetry by default.<br>`lang-core` contains dormant PostHog runtime telemetry; it is inert on workerd and in browsers (round 2).<br>`react-lang` auto-loads devtools from jsDelivr in development mode.<br>All of this can be mitigated (round 2, R8–R10), but it is ongoing hygiene work. | No install scripts. The only outbound URL in core is the `experimental_createEvaluator` call to Vercel AI Gateway, which runs only if called with a key. React has no outbound URLs. | **json-render** |
| Actions | `continue_conversation` via `useTriggerAction(label)`. You must reject Query/Mutation, `toolProvider`, `@Set`/`@Run` and `$` bindings. | Named catalog actions. **But:** `watch` fires actions when state changes, not on a click. There are `onSuccess`/`onError` step chains and built-in `setState`/`pushState`/`removeState`/`push`/`pop`/`validateForm`. You must reject or limit these. | Even. Each has its own constructs to forbid. |
| Prebuilt shadcn components | An example only | `@json-render/shadcn` uses **Radix + vaul**, not React Aria. Not usable as-is. | Neutral. tinyBot writes its own 8 components either way. |
| Design work already done | Round 2's full integration design (prompt, splitter, DO verdict, AST-derived action checks, R1–R12) | The same work is needed again, though most of the design transfers | OpenUI (lower switching cost) |

### 3.2 Recommendation

**OpenUI stays the provisional choice, but by a narrow margin, and for different reasons than the report gives.**
- The token advantage is real and matters in a chat product: it affects latency to the first card and per-turn cost.
- Round 2's integration design is already written for OpenUI.
- Chen already picked it.

The report's other reasons, "more mature" and "the benchmark favours it", do not hold up well (§5).

**Is a bake-off worth it? Yes: two days, before any reply-UI code is written.** Reasons:
- The decision is cheap to reverse now and expensive later. Stored reply transcripts, validators and the action path are all format-specific.
- The one head-to-head comparison that exists is vendor-run, on a stale json-render version, with full-screen briefs. tinyBot's catalog has 6–8 small cards.
- The vendor's harness (`thesysdev/generative-ui-bench`) is public and pluggable: "a new protocol is one folder under `protocols/`". tinyBot can reuse it with its own catalog and briefs instead of building one.
- The unknown that matters most is behaviour on tinyBot's **default model** and its **weakest supported model**. There is no json-render data for either.

**When to switch to json-render instead:**
- Chen rules that dormant telemetry code in a dependency is disqualifying (round 2, Q7); or
- the bake-off shows json-render's validity within about 3 points of OpenUI on the default model, and the total token cost per UI turn (system prompt plus output) within about 1.3×.

At that margin, json-render's cleaner supply chain, offline repair and ready-made stream splitter outweigh the token gap.

### 3.3 Constraints that apply to either library

1. **Catalog = presentational content only.** Use round 2's set: ReplyStack, TextBlock, ReplyCard, Itinerary, OptionSelect, SimpleForm, ComparisonTable, SuggestedReply. Build them from the shadcn React Aria components, in a separate DOM subtree marked `data-tinybot-origin="model"`.
   - The catalog must not include approve, pause, resume, stop, undo, restore, retry, pin or reconnect.
   - It must not include any task-card, receipt or blocked-send look-alike. Reserved labels are rejected by the server (round 2, R3).
2. **One action.** A click becomes a `REPLY_ACTION`. The Bot DO checks the label and fields against the **stored, validated** spec, then submits it as an ordinary user turn. A click is never consent for an Ask tool (round 2, R4).
3. **Forbidden constructs, rejected in the DO validator:**
   - **OpenUI:** `Query`, `Mutation`, `toolProvider`, `@Run`, `@Set`, `@Reset`, `$` bindings, `openui-js` fences, `]]>openui:` lines, and more than one fence.
   - **json-render:** `watch`, `onSuccess`/`onError` chains, and any action other than the one reply action. Allow `$bindState` only on SimpleForm fields and `$state` only on read-only data that tinyBot supplied. Allow only one ```` ```spec ```` fence per reply. Never use `experimental_*`.
4. **Validation and fallback in the Bot DO**, not in the renderer. On failure, show the prose plus "Interactive view unavailable". Never show raw DSL or JSON.
5. **Gate per model** (round 2, §3.7). Reply UI is off for custom and unknown endpoints until measured.
6. **No hosted services:** no Thesys Gateway/Autofix, no Vercel AI Gateway evaluator. Block lifecycle scripts (pnpm). Run a CI bundle grep for third-party hosts.
7. **Links:** none in v1. If added later, `https:` only, with the host shown.

---

## Opus: AG-UI vs json-render

**They are not comparable; they sit at different layers.** AG-UI's own docs say: "AG-UI is not a generative UI specification — it's a User Interaction protocol that provides the bi-directional runtime connection between the agent and the application." I confirmed this.

| What tinyBot needs | AG-UI | json-render | What tinyBot actually uses |
| --- | --- | --- | --- |
| Carry streamed text, tool calls and state from the Bot DO to the PWA | Yes: typed events | No | The PiHarness session watch over the existing WebSocket (round 1) |
| Resume after reload or a session switch | **No.** The HTTP+SSE binding has "no resumption" | No | Bot DO persistence and replay |
| Pause (hold, then resume the same run) and Stop | No. Interrupts end the run and need a new run | No | Bot DO/Hub semantics; fixed components |
| Draw a card inside a reply | No | Yes | OpenUI or json-render |
| Authoritative controls | Could *carry* the events | Could *draw* them, but must not | Fixed tinyBot components fed by DO/Hub events |

**Should they be combined? No, not now.**
- json-render's AG-UI page is labelled "Concept … illustrative". It is not a package.
- Combining them would add an event-mapping layer and solve nothing tinyBot lacks.
- Revisit only if tinyBot must interoperate with outside AG-UI agents or frontends (CopilotKit, ADK). If that happens, AG-UI would carry the reply format (whichever was chosen) inside its events. Run controls would still live in the Bot DO.

Two small facts the report doesn't give:
- `@ag-ui/core` has 10.2M weekly downloads, mostly pulled in through CopilotKit-style stacks. It is popular but irrelevant to this choice.
- OpenUI's `@openuidev/react-headless` depends on `@ag-ui/core`, so tinyBot should not install `react-headless`. Round 2's package list (only `lang-core` and `react-lang`) already leaves it out; this makes the exclusion explicit.

---

## Opus: what to spike or check first

**Order: Spike 0 (unchanged) → shell slice → Spike R → Spike 2.**

- **Spike 0** (from round 2): run state and the authoritative lane. It is still first and does not depend on the library.
- **Shell slice:** the round 3 one-day shell slice, now shadcn only, since HeroUI is out.
- **Spike R:** the reply-format bake-off below.
- **Spike 2:** round 2's OpenUI end-to-end spike, rewritten for whichever library wins Spike R.

**Spike R: reply-format bake-off (2 days).**
- **Setup:**
  - Build the 8 catalog components **once** on shadcn React Aria. Register them in both libraries: OpenUI `defineComponent`/`createLibrary`, and json-render `defineCatalog`/`defineRegistry`.
  - Fork `thesysdev/generative-ui-bench`. Replace its catalog with tinyBot's 8 components, and its briefs with about 40 tinyBot reply prompts: itinerary, seat choice, comparison, short form, follow-up suggestions, plus 10 where plain text is the right answer.
  - **OpenUI prompt:** `inlineMode:false` plus the round 2 preamble.
  - **json-render prompt:** `catalog.prompt({mode:"inline", customRules})`, after checking the generated text for conflicting rules.
- **Models:**
  - tinyBot's AI Gateway default (the round 2 target was DeepSeek v4.1 Flash);
  - one frontier model;
  - the weakest custom or small model Chen intends to support.

  Run 2 generations each.
- **Score both with tinyBot's own DO validator**, one shared rule set:
  - exactly one fence;
  - the root is ReplyStack;
  - only catalog types and props;
  - no forbidden constructs (§3.3);
  - no reserved labels;
  - and the reply should have used **plain text** when UI was not needed.
- **Measure:**
  - valid-UI rate;
  - wrongly chosen UI rate;
  - catalog system-prompt tokens;
  - output tokens;
  - time to first rendered card over the real Bot DO WebSocket;
  - DO CPU per validation;
  - lines of glue code (splitter, replay, action mapping).
- **Also run:**
  - the round 2 injection suite (fake Stop/Approve, markers, `watch` chains, confusable labels);
  - a network and bundle audit;
  - an install with lifecycle scripts blocked.
- **Decision rule:** the switch condition in §3.2. Otherwise OpenUI.

**Quick checks (under an hour each):**
1. Print `catalog.prompt()` and OpenUI `generatePrompt()` for the 8-component catalog and count tokens. This shows the fixed per-turn cost before the full bake-off.
2. Read json-render's generated inline-mode prompt for edit or patch wording that conflicts with "each reply is self-contained", the counterpart to round 2's OpenUI finding.
3. Check whether `createMixedStreamParser` treats a JSON-looking line **outside** a ```` ```spec ```` fence as a patch. If it does, prose that quotes JSON could turn into UI. Wrap it or reject such replies.
4. **Astryx reference read (2 hours, optional).** Study `ChatLayout`'s iOS keyboard-inset handling. Test the shadcn composer in a home-screen PWA on a real iPhone as part of the shell slice.

**No Astryx spike** unless Chen asks for one. **No AG-UI spike.**

---

<div class="appendix"></div>

# Meta's Astryx, OpenUI vs json-render, and AG-UI vs json-render

**Round 4 research report · 16 December 2026 (UTC)**
**Prepared as decision input for Chen.** Only the shell decision is recorded as settled; the reply-content layer is treated as undecided because Chen asked for comparisons before confirming.

**Scope.** (1) Whether Meta released a new frontend component library, and whether it changes the shell decision; (2) Thesys OpenUI vs Vercel Labs json-render for the reply-content layer; (3) AG-UI vs json-render, including whether they are even the same kind of thing.

**Method and evidence labels.** Facts were checked on 16 December 2026 (UTC) from primary sources: official blogs/docs, GitHub repository pages and raw files, npm registry metadata, and published npm tarballs. Stars, versions and download counts are snapshots of that day. `[inference]` marks engineering judgement that was not tested in a browser; `[unverified]` marks a claim I could not confirm. Package sizes are unpacked npm sizes, not bundle sizes. **No runtime test, benchmark or Workers deployment was run in this round.** Static tarball inspection is labelled where used.

**Decisions recorded**

- **App shell = shadcn/ui on its React Aria base (round 3), not HeroUI.** Copying shadcn component source into the repo is acceptable to Chen.
- **Reply-content layer remains unconfirmed.** Chen chose Thesys OpenUI on 15 December 2026, but now wants comparisons with json-render and AG-UI before confirming. This report gives a recommendation as input only.

**Earlier rounds.** `RESEARCH-OPENUI-VS-AGUI.md` (round 1), `RESEARCH-HEROUI-OPENUI.md` (round 2) and `RESEARCH-HEROUI-ALTERNATIVES.md` (round 3), with their Opus opinions, were used for tinyBot requirements and prior findings. Key new facts in this round were checked fresh; where a round-1 figure has moved (for example star counts), the fresh value is used.

---

## 1. Short answers to Chen's questions

**1. "Did Meta also release a new frontend component library a while ago? Was it researched?"**

Yes. Meta released **Astryx** (`meta/astryx`, docs at `astryx.atmeta.com`): an open-source design system/component library announced **18 June 2026**, currently in **Beta**, **MIT**, built on **React 19+ and StyleX**, with **150+ components**, themes, templates, and an agent-oriented CLI. It has about **36.4k GitHub stars** and **~839k weekly npm downloads** of `@astryxdesign/core`. It was **not mentioned or researched in rounds 1–3**: a grep of all three research reports and all three Opus opinion files found no occurrence of "Astryx", "StyleX" or "atmeta". [1][2][3][14][18]

**Is it a reason to reconsider shadcn/ui?** **No, not now.** Astryx is real and more relevant to tinyBot than a typical component library — it ships an `AppShell`, chat components (`ChatLayout`, `ChatComposer`, `ChatMessageList`, `ChatToolCalls`) and even a mobile composer that handles the iOS home-screen PWA keyboard. But it is a **Beta 0.x dependency built on its own StyleX token/theme system**, not a copy-in source collection like shadcn, and its docs put full-fidelity browser support at Safari 26+ (Tier 2, Safari 17+, works but overlays are unpositioned). Adopting it would replace the styling foundation chosen in round 3 and would not give the exact Card Studio look for free. It is worth tracking and worth a small spike if Chen wants, but not a reason to reverse the shadcn decision. [2][7][8][9][10]

**2. "Copying in shadcn code is fine, no problem."**

Recorded. shadcn is MIT and is designed to be copied into the repo; the copied components become tinyBot's code and can be edited to match Card Studio exactly. Astryx is also MIT, but it is an installed design system by default; its "swizzle" command can eject component source, but that source is StyleX-based and would need the StyleX toolchain. [2][15][16]

**3. "How does OpenUI compare with json-render?"**

They are **the same layer: two competing generative-UI specs plus renderers**. OpenUI makes the model write **OpenUI Lang**, a compact line-oriented DSL, and stream it into a React renderer; json-render makes the model write **JSON specs** (on the wire, JSONL lines of RFC 6902 JSON Patch operations called SpecStream) constrained to a Zod catalog.

- **OpenUI** is older and more generative-UI-specific (repo from December 2024), has a streaming-first renderer that validates Zod props as output arrives, explicit inline text+UI mode, a documented custom-chat-UI path, Pi harness integration, and a shadcn component-library example. It is **MIT**; install-time telemetry is on by default with an environment-variable opt-out; runtime telemetry is opt-in. [20][21][24][27][29][31][62][63][64]
- **json-render** is younger (repo from January 2026, still 0.x) but heavily adopted, **Apache-2.0**, and has **no install telemetry found**. It has Zod catalogs, named actions implemented by the app, state binding, visibility, repeat, validation helpers, built-in URL sanitisation, and a prebuilt `@json-render/shadcn` package of 36 components — but that package is **Radix UI + Tailwind**, not the React Aria base tinyBot chose, so tinyBot would build its own registry either way. Its inline mode needs more stream-splitting plumbing than OpenUI's renderer, and its React renderer does not appear to auto-validate specs against the catalog. [33][34][39][42][45][46]

**Recommendation (input, Chen to confirm):** OpenUI is still the better fit for tinyBot's reply content, subject to strict constraints: a tinyBot-owned static catalog built from the chosen shadcn components; inline mode with plain-text fallback; **no** `Query`/`Mutation`/`toolProvider`, **no** OpenUI Gateway/Autofix, install telemetry disabled in CI; no authoritative controls in the catalog. json-render is a credible alternative and worth a short bake-off if the reply layer is not yet built, especially if Chen prefers JSON to a DSL or wants Apache-2.0 with no install telemetry. If no bake-off is run, stay with OpenUI. [24][25][27][28]

**4. "How does AG-UI compare with json-render?"**

They are **different kinds of things and are not substitutes**. **AG-UI** (CopilotKit-originated Agent-User Interaction Protocol, MIT) is an **event protocol/transport** between an agent backend and a user-facing app: ordered typed events for runs, text, tool calls, state, interrupts. It has **no components, no styling and no generative-UI spec**. **json-render** is a **UI spec plus renderer**: the model writes UI, and json-render draws it. AG-UI does not render a json-render spec, and json-render does not provide a run protocol. They can be combined — json-render documents an integration recipe — but there is no first-party `@json-render/ag-ui` package, and tinyBot's Bot DO → PWA stream already carries what tinyBot needs. AG-UI is not needed for the reply-content choice. [20][33][43][52][53]

---

## 2. Meta's new component library: Astryx

### 2.1 Identity, dates, licence and stack

| Item | Verified value (16 Dec 2026) | Source |
| --- | --- | --- |
| Name / repo | **Astryx** by Meta; `meta/astryx` (`facebook/astryx` resolves to it). Description: "An open source design system that's fully customizable and agent ready". | [1] |
| Announcement | **18 June 2026**, "Introducing Astryx by Meta: an open source design system built for how we build now". "Currently in Beta." | [2][3] |
| Repository created | **9 January 2026**; last push 15 Dec 2026. | [1] |
| First npm release | `@astryxdesign/core` **0.1.0**, **24 June 2026** (0.0.x bootstrap same day). | [14] |
| Latest stable | **0.7.26**, published **15 Dec 2026**; canary `0.7.27-canary.*` published 16 Dec. 62 stable versions and 3,643 total published versions (most are canaries). | [14] |
| Licence | **MIT** ("Copyright (c) 2026 Meta Platforms, Inc."); npm metadata and `LICENSE` agree. | [1][14][15] |
| Stack | **React 19+** (`react`/`react-dom` >=19 peers) and **StyleX**. Consumers import pre-built CSS and JS; `@stylexjs/stylex ^0.19.0` is nevertheless a declared peer, and install instructions include it. Tailwind can be used alongside it and override via `className`; a Tailwind token bridge is documented. | [2][6][14][16] |
| Packages | `@astryxdesign/core` (39.8 MB unpacked), `@astryxdesign/cli` (27.0 MB unpacked), `@astryxdesign/build`, seven `@astryxdesign/theme-*` packages. `richtext` is stable since 20 Oct 2026; `charts`/`vega` only under canary. | [2][14] |
| Size of the library | **150+ accessible components**, 7 ready-made themes (neutral, butter, chocolate, matcha, stone, gothic, y2k), templates, CLI. The docs sitemap lists 311 component/hook entries. | [2][9] |
| Adoption | **36,363 stars**, **2,801 forks** (GitHub snapshot); week 8–14 Dec 2026 npm downloads: `core` **839,420**, `cli` **396,614**, `theme-neutral` **563,689**. Meta's one-month post reported 10.3k stars and 190k core downloads in the first month. | [1][11][18] |
| Agent tooling | CLI exposes component docs, templates, search, theme generation, codemods and `swizzle`; `astryx init` writes an Astryx guide into `AGENTS.md`/`CLAUDE.md`. A v0 design-system skill was announced 14 Nov 2026. | [2][4][6] |
| Telemetry | No telemetry or analytics statement found in README/docs. The inspected portion of the core `postinstall` script only checks local setup and prints a next-step nudge; no network call was seen in the inspected portion. | [2][17] |

**What Astryx is, precisely.** It is a **design system and component library**, not a meta-framework, router, chat SDK or hosted service. It grew inside Meta for eight years and Meta says it powers 13,000+ internal apps. The core package declares no React Aria dependency; its documented stack is React and StyleX. Its own positioning is "fully customizable" at the token level and "agent ready", with pre-built CSS so consumers do not need a build plugin for the library itself. [2][3][6][14][16]

### 2.2 It was not in rounds 1–3

I grepped `RESEARCH-OPENUI-VS-AGUI.md`, `RESEARCH-HEROUI-OPENUI.md`, `RESEARCH-HEROUI-ALTERNATIVES.md`, `OPUS-OPINION.md`, `OPUS-OPINION-HEROUI-OPENUI.md` and `OPUS-OPINION-HEROUI-ALTERNATIVES.md` for `Astryx`, `StyleX`, `atmeta` and "Meta" as a company. No hit referred to a Meta component library; the only "meta" hits were "metadata". Round 3 checked Cloudflare and Vercel only. So Chen's memory is correct, but this library had **not** been researched here before.

### 2.3 Fit for the tinyBot shell now that shadcn/ui is chosen

| tinyBot shell need | shadcn/ui on React Aria (chosen in round 3) | Astryx (16 Dec 2026) | Assessment |
| --- | --- | --- | --- |
| Copy-in ownership and exact Card Studio look | **High.** MIT source copied into the repo; edit any component; Tailwind v4 and CSS variables. | **Medium–high.** Themes are CSS custom-property overrides; components are customisable with `className`, and `swizzle` ejects source. But the default is an installed design system with its own token vocabulary and component conventions. | shadcn is the direct fit for "copy the code and make it ours". |
| Per-bot accent and nested themes | **High.** Override `--primary`, `--primary-foreground`, `--ring` on each bot wrapper (round 3). | **High.** `<Theme>` providers can be nested; themes are token overrides; `defineTheme` extends a base theme; dark mode supported. Per-bot colours would be four custom themes or wrapper overrides. | Both work. Astryx's theme system is richer but is a new system to learn. |
| App shell, navigation, mobile sheet | **High.** Sidebar, Sheet/Drawer, chat parts, AI Elements patterns; must assemble. | **High.** `AppShell`, `SideNav`, `TopNav`, `MobileNav`, `BottomSheet`, `CommandPalette`, 40+ templates including `shell-nav`, `messaging-shell`, `settings`. | Astryx is more batteries-included here. |
| Chat and composer | **Good but thin.** `Message`, `Bubble`, `Message Scroller`, attachments; streaming markdown still tinyBot/Streamdown work (round 3). | **Strong.** `ChatLayout`, `ChatMessageList`, `ChatMessage`, `ChatMessageBubble`, `ChatComposer`, `ChatComposerInput`, `ChatToolCalls`, `useStreamingText`, `Markdown`, `Citation`, plus an `ai-chat` template. `ChatLayout` explicitly handles software-keyboard insets in Safari iOS, including as a home-screen app. | This is Astryx's strongest argument for tinyBot. |
| Maturity and API stability | **High.** Very widely used; source is owned by tinyBot, so upstream churn does not force upgrades. | **Low–medium.** Beta 0.x, first release six months ago; 62 stable releases in six months; breaking changes and codemods in minor releases (e.g. v0.7 renamed props); "path toward v1" described in v0.6. | Biggest risk. A shell built on it would need to track fast-moving 0.x releases. |
| Browser floor for a PWA | Tailwind/React Aria; no CSS anchor-positioning dependency known. | Tier 1: Chrome/Edge 125+, **Safari 26+**, Firefox 147+. Tier 2: Chrome/Edge 114+, **Safari 17+**, Firefox 125+ is "functional" but overlays (menus, tooltips, popovers, selectors, date pickers) may not be positioned next to their triggers. Depends on Popover API, CSS anchor positioning and `light-dark()`. | Risk for older iPhones/iPads in a PWA. Not disqualifying in late 2026 but a real constraint. |
| Bundle/dependency footprint | Small per copied component; Tailwind already present. | Core 39.8 MB unpacked, `intl-messageformat` runtime dependency, StyleX peer; tree-shaking and subpath exports help, but it is a large system. | Heavier than shadcn. |
| Agent-friendliness | shadcn registry/CLI is agent-friendly and already chosen. | Very strong: CLI docs, templates, AGENTS.md, v0 skill. | Both good; not a differentiator for tinyBot. |
| Licence | MIT. | MIT. | Equal. |

**Honest verdict.** Astryx is a serious, well-made system, and its chat/mobile work is the closest thing I have seen to tinyBot's actual needs among the libraries reviewed so far. But:

1. It is **Beta 0.x** with a very fast release cadence and breaking changes; tinyBot would be adopting a moving foundation for its main shell.
2. It is **not the styling foundation tinyBot picked**. shadcn on React Aria + Tailwind gives tinyBot copy-in ownership and exact Card Studio control; Astryx would add StyleX and a second token system. Mixing both would be worse than either.
3. Its **browser floor** (Safari 26+ for full fidelity) is a PWA risk.
4. It does **not remove the need for custom design work** for Card Studio; it would need a custom theme and possibly component overrides.

So: **keep shadcn; do not switch to Astryx.** If Chen wants to explore it, the useful experiment is narrow: build one non-production prototype screen using Astryx `AppShell` + `ChatLayout` + `BottomSheet` + a custom Apricot/Mint Deep theme, and test it on an older iPhone Safari/PWA. Do not mix Astryx components into the shadcn shell. There is no evidence that Astryx is being deprecated or paid-gated; if shadcn runs into a concrete wall on chat/composer behaviour, Astryx is the first place to look again. [2][7][8][9][10][13]

---

## 3. OpenUI vs json-render

Name note: "OpenUI" here means **Thesys OpenUI** (`thesysdev/openui`, openui.com), as in round 1; W3C Open UI and W&B OpenUI are not bot-UI renderers. "json-render" means **Vercel Labs json-render** (`vercel-labs/json-render`, `@json-render/*`).

### 3.1 Identity and maturity

| | **Thesys OpenUI** | **Vercel Labs json-render** |
| --- | --- | --- |
| Repo / owner | `thesysdev/openui`, Thesys | `vercel-labs/json-render`, Vercel Labs |
| Repo created | **2 Dec 2024** | **14 Jan 2026** |
| Stars / forks (16 Dec 2026) | **23,901** / 1,640 | **20,126** / 1,082 |
| Latest packages | `@openuidev/lang-core` **1.3.0**, `@openuidev/react-lang` **1.3.0** (both **7 Dec 2026**); `@openuidev/react-ui` **0.20.6** (**15 Dec 2026**) | `@json-render/core`, `/react`, `/shadcn` **0.24.0** (all **9 Dec 2026**) |
| Licence | **MIT** | **Apache-2.0** |
| Weekly npm downloads (8–14 Dec 2026) | `lang-core` **1,759,866**; `react-lang` **1,148,272**; `react-ui` **183,734** | `core` **5,628,553**; `react` **3,098,988**; `shadcn` **320,319** |
| What it is | "The Open Standard for Generative UI": a compact, streaming-first language, framework-agnostic parser/prompt layer, React/Vue/Svelte/Angular/SwiftUI/Compose renderers, optional built-in component libraries and chat interfaces, chat-channel outputs. | "The Generative UI framework": catalogs of components/actions, JSON specs, a JSONL SpecStream, renderers for React/Vue/Svelte/Solid/React Native/Next and many output targets, optional devtools and prebuilt shadcn registry. |
| Maturity signals | Older, explicitly generative-UI project; language docs carry a "1.0" generation; core packages at 1.x; optional UI package still 0.x; vendor publishes language and framework benchmarks. | Younger, very fast moving, still **0.x** after 11 months; active commits and releases; strong adoption; no self-published benchmark found. |

Table sources: OpenUI repo/README, npm metadata and npm downloads [20][21][31][32]; json-render repo/README, npm metadata and npm downloads [33][34][46][47][49]. Downloads include CI and transitive use; they are context, not user counts.

### 3.2 Output format and streaming

**OpenUI — OpenUI Lang (DSL).** Model output is line-oriented text such as `identifier = Component(args)`, with `root` as the entry point; positional arguments map from the component's Zod schema key order. It supports reactive `$variables`, `Query`/`Mutation`, actions, and an **inline mode** where the model writes prose and puts UI inside triple-backtick fences; text outside fences is shown as chat. Inline mode is explicitly designed for chat replies where most answers are plain text. [21][24][26][29]

The **Renderer** accepts the accumulated response text, the component library and an `isStreaming` flag, parses partial output, validates props with the component's Zod schema **as they stream in**, and reports errors through `onError`. The transport is not part of OpenUI: tinyBot can keep its Bot DO → PWA WebSocket and feed accumulated text to the renderer. [21][29][63][64]

**json-render — JSON spec + SpecStream (JSON Patch lines).** A spec is a JSON document, in the React schema shaped as `{ "root": "card-1", "elements": { "card-1": { "type": "Card", "props": {...}, "children": [...] } } }`. For generation, the model emits **SpecStream**: one JSONL line per RFC 6902 JSON Patch operation, e.g. `{"op":"add","path":"/root","value":"root"}` and `{"op":"add","path":"/elements/root","value":{...}}`. Standalone mode emits only JSONL patches; **inline mode** lets the model write prose first and then JSONL lines on their own lines, and the app separates text from patches (`pipeJsonRender` with the Vercel AI SDK, or the lower-level stream parser exported by `@json-render/core`). [34][35][36][39]

The Renderer applies patches progressively through `createSpecStreamCompiler` or `useUIStream`, so the UI appears while the model is still responding. For tinyBot's non-AI-SDK stream, json-render means writing an accumulator that splits text from JSONL patches before feeding the compiler; OpenUI's renderer takes an accumulated string directly. `[inference]` OpenUI is a slightly simpler drop-in for tinyBot's existing text stream; json-render is still workable but requires that small adapter. [35][36][39]

**Practical difference:** OpenUI's wire format is less verbose and specifically designed for streaming partial parses; json-render streams JSON Patch operations, which are precise and easy to log/replay, but wordier and depend on exact JSON Pointer paths. [21][34][36]

### 3.3 Component catalogs and shadcn components

**OpenUI.** A library is built with `defineComponent({name, props: z.object(...), description, component})` and `createLibrary({root, componentGroups, components})`. The prompt generator turns the library into the allowed component signatures and rules. OpenUI's docs include a **shadcn example** whose architecture is "LLM generates abstract UI structure; your library definition decides how that structure renders"; it swaps in a custom shadcn library without changing the rest of the stack. The built-in `@openuidev/react-ui` library (Radix-based, 17.7 MB unpacked) is optional and should not be adopted for tinyBot because it would bring its own visual system. [21][29][30][31]

**json-render.** A catalog is built with `defineCatalog(schema, {components, actions, functions})`; each component has Zod props, optional slots, a description. `defineRegistry(catalog, {components, actions})` maps catalog type names to tinyBot's own React components. `catalog.prompt()` produces the system prompt (with custom rules and inline-mode option). `@json-render/shadcn` supplies **36 prebuilt shadcn/ui components built on Radix UI + Tailwind CSS v4**; it is convenient for a Radix shadcn app, but **not** a match for tinyBot's React Aria shadcn base. tinyBot would define its own catalog/registry from the React Aria shadcn components, which is the same kind of work as OpenUI's `defineComponent`/`createLibrary`. [33][34][37][38][45]

**Conclusion:** both support custom components built from shadcn. Neither needs its vendor's visual library. The availability of a prebuilt shadcn package in json-render is less useful to tinyBot than it first appears because of the Radix/React Aria mismatch.

### 3.4 Interactivity and actions

| Feature | OpenUI | json-render |
| --- | --- | --- |
| Model declares an action | Component calls `triggerAction`; built-ins `@ToAssistant(...)`, `@OpenUrl(...)`; custom actions from the library. | `on` bindings on elements refer to action names declared in the catalog with Zod `params`; `emit("press")` in a component. |
| App handles it | `onAction` receives a typed `ActionEvent`. Custom action arrives with its name and params. | `ActionProvider` / `defineRegistry({actions})` handlers receive `(params, setState, state)`. |
| Runs without the model | `@Set($var, value)`, `@Reset`, `@Run(ref)` (for Query/Mutation), `@ToAssistant` goes back to the model. | Actions are implemented by the app; handlers can update state via `setState`; no arbitrary code in the spec. Built-in actions are runtime-handled. |
| Data tools | `Query`/`Mutation` call a `toolProvider` (function map or MCP client) **in the browser**; model writes the wiring, runtime runs it. | No built-in data fetching; an action handler can fetch. |
| Confirmation / guards | App decides in `onAction`; docs separate `ContinueConversation` from `OpenUrl`. | Action definitions can declare `confirm`; handlers can have `onSuccess`/`onError` steps and a step budget. |

OpenUI's Query/Mutation path is the main architectural difference: it is powerful for self-contained generative apps, but for tinyBot it would be a second tool/data path outside the Hub tool broker and Bot DO. Do not wire it to tinyBot tools. json-render's named-action model is narrower by design: the model can only name actions declared in the catalog, and the app supplies every implementation. That is a better conceptual match for tinyBot — provided the catalog exposes no authoritative actions. [21][24][25][38]

### 3.5 Validation

- **OpenUI:** parser and component Zod schemas validate generated UI; the Renderer surfaces structured errors through `onError`. The docs describe prop validation "as they stream in". OpenUI's hosted Gateway and Autofix can repair invalid generations, but they are optional and send content to Thesys; tinyBot should not use them. [24][27][28][29][63]
- **json-render:** `@json-render/core` exposes `validateSpec(spec)` for structural issues (missing root, missing children, invalid visibility, repeat errors, etc.) and `catalog.validate(spec)` for the Zod/catalog schema. The docs also document form-field validation (required, email, minLength, pattern, cross-field checks) and `sanitizeUrl` for links. **Static inspection of `@json-render/react@0.24.0`:** the Renderer itself does not call `catalog.validate`; an unknown component type logs a warning and renders `null`/fallback. A host should therefore run `validateSpec`/`catalog.validate` before or alongside rendering if strict validation is required. [33][35][40][42]

### 3.6 State and data binding

**OpenUI** has reactive `$variables` (`@Set`, `@Reset`), form state handled by the renderer, and Query/Mutation bindings to tools. Its prompt generator can enable or disable `toolCalls`, `bindings`, `editMode` and `inlineMode`; tool calls require `tools` provided as `ToolSpec`s. For tinyBot, the safe configuration is `toolCalls: false` (no Query/Mutation), `bindings` optional for local UI state, `inlineMode: true`. [24][25][26]

**json-render** has a spec-level `state` object or a `StateProvider`; props can use `$state` (JSON Pointer), `$item`, `$index`; inputs use `$bindState`; elements support `repeat`, `visible`, `watch` and computed values/directives. This is a clean way to feed a reply UI with **read-only data supplied by tinyBot** (e.g. itinerary details, names, counts), while keeping the model from inventing the data. The same caution applies as with OpenUI: only expose fields that are safe for the model UI to display and never let it bind to authoritative run state. [33][41]

### 3.7 Benchmarks and small-model behaviour (sourced figures only)

All figures below are **vendor-run by Thesys** and use the shipped OpenUI parser/validation as the scorer. They are directional, not independent validation. I found no independent head-to-head benchmark of OpenUI vs json-render in this round, and no small-model benchmark for json-render.

**Framework benchmark** (46 briefs × 6 models × 3 formats × 4 generations; 1,104 runs per format; each format uses its own SDK prompt and validation, one OpenUI parser build scores every row) [23]:

| Format | Structural validity | Render success | Blank screens | Runs |
| --- | ---: | ---: | ---: | ---: |
| OpenUI | **96.9%** | 99.9% | 1 | 1,104 |
| A2UI | 95.6% | 96.6% | 37 | 1,104 |
| json-render | **82.8%** | 99.6% | 4 | 1,104 |

By model, json-render's structural validity ranged **71.2%–92.9%**; OpenUI's **91.8%–99.5%**. In the same run, the vendor reports lower list-price cost per 46-screen pass for OpenUI than json-render for all six models (e.g. GPT-5.6 Sol $3.08 vs $6.30; Claude Opus 4.8 $2.27 vs $4.88; Gemini 3.7 Flash $0.42 vs $0.85; Kimi K3 $1.53 vs $2.91). [23]

**Token efficiency** (vendor README, `tiktoken` GPT-5 encoder, 7 UI scenarios): total tokens **OpenUI Lang 4,800 vs json-render 10,180 (-52.8%)**; per-scenario savings vs json-render ranged from -45.4% (dashboard) to -67.1% (contact form). [21]

**OpenUI Lang language benchmark** (31 models, 46 briefs, 4 generations, scored by `lang-core 0.2.16`) — selected rows showing the small-model falloff [22]:

| Model | Structural validity |
| --- | ---: |
| Grok 4.6 / GPT-5.6 Sol | 99.5% |
| Claude Opus 4.8 / Gemini 3.7 Flash | 98.9% |
| Claude Sonnet 4.6 | 92.9% |
| DeepSeek V4 Flash | 85.8% |
| Qwen3.8 27B / Gemini 3.6 Flash | 78.8% |
| Qwen3.6 35B-A3B | 61.4% |
| Gemma 4 31B | 46.7% |
| Phi-4 | 44.0% |
| Gemma 4 26B-A4B | 29.9% |
| Ministral 8B | 27.2% |
| Granite 4.1 8B | 14.7% |
| DiffusionGemma 26B-A4B | 13.0% |
| LFM 2.5 2.6B | 3.3% |

What this supports: **frontier models handle a compact DSL well; small/local models can fail badly.** For json-render, the only sourced figure is the vendor framework benchmark on six larger models (above); it does not test 8B–30B models, so we should not claim json-render is better or worse on small models. `[inference]` JSON syntax is more familiar to models than a custom DSL, but json-render's JSONL JSON Patch format is also strict and verbose, so weak models could fail differently rather than less. For tinyBot, which allows custom OpenAI-compatible endpoints and may be pointed at small models, **both options need a plain-text fallback and a per-bot enable/disable switch**; the model-validity question should be settled with tinyBot's own catalog and weakest expected model. [22][23]

### 3.8 Security: actions, links, tool calls

| Area | OpenUI | json-render |
| --- | --- | --- |
| Arbitrary code | No; only registered components; Zod props. | No; catalog constrains components/actions; app supplies implementations. |
| Links | `@OpenUrl` does **not** open the URL itself; the URL arrives in `onAction` as `params.url` and the app decides. Validate scheme/allowlist in the app. | Built-in components pass URL props through `sanitizeUrl` (allows `http`, `https`, `mailto`, `tel`, relative; rejects `javascript:`/`data:` etc.). Custom components must call `sanitizeUrl` themselves. |
| Actions | `onAction`; `@ToAssistant` sends a follow-up to the model; custom actions; `@Run`/`@Set`/`@Reset`; Query/Mutation run browser-side through `toolProvider` (function map or MCP client). | Named actions declared in catalog; handlers in app; optional `confirm` UI and success/error steps; no built-in tool-call transport. |
| Tool-call risk | The browser-side `toolProvider` path executes app tools/MCP directly from generated UI; using it for tinyBot tools would create a second dispatch path outside the Hub broker. Avoid it. | The model can only ask for declared actions; if an authoritative action is not in the catalog, it cannot emit it. If it is in the catalog, the app handler runs it — so catalog contents are the guardrail. |

Both libraries reduce code-execution risk compared with HTML/JS generation, but **neither enforces tinyBot's authority rule**. Security is a matter of what you put in the catalog and how the app handles actions/links. [24][25][38][42]

### 3.9 Telemetry and data boundary

- **OpenUI:** install-time telemetry is **on by default** via the `@openuidev/lang-core` postinstall; opt out with `OPENUI_TELEMETRY_DISABLED=1` or `DO_NOT_TRACK=1`. Runtime telemetry is **off by default** and opted in with `OPENUI_RUNTIME_TELEMETRY_ENABLED=1`. The hosted OpenUI Gateway/Autofix sends generation content to `api.thesys.dev`; it is optional and separate from the open-source library. For tinyBot's "owner's Cloudflare account" boundary and "project receives no telemetry" requirement, set the opt-out variables in CI/build, leave runtime telemetry off, and do not use Gateway/Autofix. [21][27][28]
- **json-render:** no install script in the published `@json-render/core`, `/react` or `/shadcn` packages; I found no telemetry or analytics code in the inspected package metadata and dist files. The one outbound call seen, `experimental_createEvaluator` in `@json-render/core@0.24.0`, posts to `https://ai-gateway.vercel.sh/...` only when the app calls it with a Vercel AI Gateway API key. Do not use that experimental helper. `useUIStream` calls the app's own configured API route, not Vercel. [33][34][46]
- **Astryx** (for completeness): the inspected core `postinstall` only checks local setup and prints a next-step message; no telemetry network call found in the inspected portion. [17]

### 3.10 Cloudflare Workers and PWA fit

- **OpenUI:** `@openuidev/lang-core` has no React dependency; its docs say it works in "any Node, Edge, or serverless backend". Static inspection of `lang-core@1.3.0` found no `node:` built-in imports in `dist/index.mjs`, `cloud.mjs` or `runtime.mjs`, and it has no runtime dependencies (peer Zod, optional MCP SDK). Worker can generate the prompt/parse; the React renderer belongs in the PWA. The optional `react-ui` package is large (17.7 MB) and brings Radix/CSS; avoid it. [26][31]
- **json-render:** `@json-render/core` (Zod dependency, 1.47 MB unpacked) and `@json-render/react` (0.62 MB) are pure JS/React with no Node built-in imports found; core prompt/validation/SpecStream compilation can run in a Worker, and the React renderer in the PWA. `@json-render/shadcn` (0.67 MB) is optional and Radix/Tailwind-based. [33][46]
- Neither library specifies a transport, so both fit the existing Bot DO → PWA stream. No `workerd`/Workers runtime test was run in this round. [inference] Both should work; the main work is stream adaptation, not runtime compatibility.

### 3.11 Fit with tinyBot's authority rule

The rule: approvals, Pause/Stop, Undo/Restore, blocked-send notices and other authoritative or state-changing controls are drawn **only** from Bot DO/Hub events, never from model-generated UI.

- **Neither library enforces this.** Both will happily render a model-written "Stop" button if the catalog defines one and the app handles the action.
- **What complies:** a reply-content catalog that is **presentational only** — cards, text, layout, itinerary/illustration, lists, badges, links. A follow-up button ("Check me in", "Show details") may exist if it is routed as an ordinary user message through tinyBot's normal send path (with blocked-send checks and run-in-progress handling), not as a direct action handler. For OpenUI, `@ToAssistant` / `onAction` should call the app's send function, not a model API directly. For json-render, the action handler should do the same.
- **What does not comply:** putting `pause`, `stop`, `resume`, `approve`, `undo`, `restore`, `retry_send` or similar in the generative catalog; rendering task progress, memory receipts or blocked-send notices from model props/state; letting generated UI display "Stopped"/"Approved" as authoritative state. Those remain shell components fed by Bot DO/Hub events. The task card, memory receipt, blocked-send notice, Pause/Stop controls and Undo/Restore must not be part of either library's catalog.
- **Data:** if the model UI needs values (flight time, seat, task label), pass them as read-only props/state from the app after the Bot DO has produced them; do not let the generated UI fetch tinyBot data. For OpenUI this means no `Query`/`Mutation`/`toolProvider`; for json-render there is no built-in fetch, but action handlers must not be used to bypass the broker.
- **Links:** apply an allowlist in `onAction` (OpenUI) or use `sanitizeUrl` (json-render custom components); open external links with safe attributes.

### 3.12 Comparison table

| Criterion | OpenUI (Thesys) | json-render (Vercel Labs) |
| --- | --- | --- |
| Layer | Generative-UI language + renderer (+ optional chat UI and component libraries) | Generative-UI catalog + JSON spec + renderer (+ many target renderers) |
| Model output | OpenUI Lang DSL; inline mode uses fenced code blocks inside prose | JSON spec; SpecStream JSONL JSON Patch operations; inline mode uses JSONL lines after prose |
| Streaming | Renderer takes accumulated text + `isStreaming`; validates props as they stream; simple for arbitrary transports | SpecStream compiler applies patches incrementally; inline mode needs text/JSONL splitting; documented AI SDK hook |
| Custom catalog | `defineComponent` (Zod) + `createLibrary`; prompt generated from library | `defineCatalog` (Zod props/slots/actions/functions) + `defineRegistry`; `catalog.prompt()` |
| shadcn fit | Documented shadcn custom-library example; built-in Radix library optional | 36 prebuilt shadcn components, but **Radix + Tailwind v4**, not React Aria; custom registry for tinyBot |
| Actions | `onAction`, `@ToAssistant`, `@OpenUrl`; custom actions; `@Run`/`@Set`/`@Reset`; Query/Mutation via browser `toolProvider` | Named catalog actions, app handlers, optional confirm and onSuccess/onError; no built-in data fetching |
| Validation | Parser/Zod validation during streaming; `onError`; hosted Gateway/Autofix optional | `validateSpec` + `catalog.validate` available; form validation and URL sanitisation built in; Renderer itself not seen auto-calling catalog validation |
| State/data binding | Reactive `$variables`, forms, Query/Mutation/tools | `state`, `$state`, `$item`, `$index`, `$bindState`, `repeat`, `visible`, `watch`, computed values |
| Benchmarks (vendor) | 96.9% structural validity, 99.9% render success; token benchmark -52.8% vs json-render | 82.8% structural validity, 99.6% render success (same vendor run) |
| Small models (sourced) | Poor for small/local models in vendor table (e.g. Gemma 4 31B 46.7%, Phi-4 44.0%, Ministral 8B 27.2%); plain-text fallback needed | No small-model data found; six larger models in vendor run |
| Telemetry | Install telemetry default on (opt-out env); runtime telemetry opt-in; Gateway/Autofix external | No install telemetry found; experimental evaluator can call Vercel AI Gateway only if configured |
| Licence | MIT | Apache-2.0 |
| Maturity | Since Dec 2024; `lang-core`/`react-lang` 1.3.0; `react-ui` 0.20.6 | Since Jan 2026; 0.24.0 across core/react/shadcn |
| Workers/PWA | `lang-core` framework-agnostic/edge-friendly; React renderer in PWA | Core/react pure JS/React, no Node built-ins found; fine in Worker + PWA |
| Authority-rule fit | Requires a static catalog and disabling tools/Query; not enforced by the library | Requires a static catalog and no authoritative actions; not enforced by the library |
| Main risk | Weak-model invalid output; browser-side tools bypassing the broker; install telemetry; hosted Gateway temptation | Younger 0.x API; vendor-only evidence; prebuilt shadcn doesn't match React Aria; extra stream adapter |

### 3.13 Recommendation for the reply-content layer (input; Chen has not confirmed)

**Keep OpenUI, with a tightly constrained integration.** Reasons:

1. It is the more mature generative-UI-specific project (two years old vs one), with a streaming-first renderer that accepts accumulated text, built-in inline text+UI mode, a documented custom-chat-UI path and Pi integration. That lines up with tinyBot's Bot DO/Pi harness and existing stream. [21][24][62][63][64]
2. The only sourced head-to-head benchmark (vendor-run, treat as directional) favours OpenUI on structural validity, render success and cost, and its token benchmark shows a meaningful verbosity advantage for a chat product where UI turns compete with ordinary text. [21][22][23]
3. Chen already leaned to OpenUI; nothing found in this round is a decisive reason to overturn that. Switching to json-render would not eliminate catalog work because its prebuilt shadcn package is Radix-based, not tinyBot's React Aria base.

**Conditions (non-negotiable for tinyBot):**

- Own catalog of static presentational components built from the chosen shadcn React Aria components; no `Query`/`Mutation`/`toolProvider`, no `tools` in the prompt; any follow-up button routes through tinyBot's normal message-send path.
- **No** OpenUI Gateway/Autofix; **no** runtime telemetry; set `OPENUI_TELEMETRY_DISABLED=1` (or `DO_NOT_TRACK=1`) for installs/CI. [27]
- Inline mode plus explicit **plain-text fallback** on parse/validation error; a per-bot/per-model switch decided in the Bot DO, default off for unknown/small custom models until validated.
- Catalog excludes every authoritative control and every task/receipt/notice component; those stay shell components fed by Bot DO/Hub events.
- Link handling in `onAction`: validate scheme and allowlist; route `@OpenUrl` through the PWA's safe link opener.

**When json-render would be the better pick:** if Chen prefers a JSON spec over a DSL, values Apache-2.0 with no install telemetry, and the team is willing to accept a younger 0.x project. If the reply layer is still unbuilt, spend a short spike (ideally half a day) running both against the same 8–10 tinyBot components and the weakest model connection Chen expects to support; compare invalid-output rate, latency, stream complexity and telemetry/install friction. If no spike is run, **OpenUI is the recommendation**. Note that the vendor benchmark's json-render numbers should not be treated as a verdict; a fair bake-off on tinyBot's catalog is the only reliable comparison. [22][23][33]

---

## 4. AG-UI vs json-render (and the relationship to OpenUI and A2UI)

### 4.1 Different layers

| | **AG-UI** | **json-render** | **OpenUI** | **A2UI** (context) |
| --- | --- | --- | --- | --- |
| What it is | Agent–User Interaction Protocol: an open, event-based protocol connecting an agent backend to a user-facing app | Generative-UI framework: catalog + JSON spec + renderer | Generative-UI language + renderer | Declarative generative-UI protocol + renderers/agent SDKs (Google-originated) |
| Owner / repo | `ag-ui-protocol/ag-ui` (created by CopilotKit, community-run) | `vercel-labs/json-render` | `thesysdev/openui` | `a2ui-project/a2ui` (Apache-2.0) |
| Licence | MIT | Apache-2.0 | MIT | Apache-2.0 |
| Version / date | `@ag-ui/core` 1.0.5 (17 Nov 2026); spec 1.0, draft changes | 0.24.0 (9 Dec 2026) | `lang-core`/`react-lang` 1.3.0 (7 Dec 2026) | Protocol v1.0 announced 11 Nov 2026 |
| Stars | 22,920 | 20,126 | 23,901 | 19,802 |
| What the model outputs | Nothing AG-UI-specific; the agent framework emits AG-UI events (text, tool calls, state, interrupts) | JSON spec / SpecStream JSONL patches | OpenUI Lang | A2UI JSON messages (createSurface, updateComponents, updateDataModel, deleteSurface) |
| Components/styling | None | Catalog + registry | Component library + renderer | Client-native components via catalog |
| Main job | Runtime transport/semantics between agent and UI | Render model-generated UI | Render model-generated UI | Render model-generated UI across platforms |
| TinyBot role | Optional event layer between Bot DO and PWA | Candidate reply-content renderer | Candidate reply-content renderer | Third spec; only relevant if AG-UI-first or A2UI chosen |

Sources: [20][21][31][33][46][50][51][52][57][59][61][62].

### 4.2 What AG-UI covers — and what it does not

AG-UI is explicitly **not a generative-UI specification**: its docs say it is a User Interaction protocol providing "the bi-directional runtime connection between the agent and the application", and that it "natively supports" A2UI, Open-JSON-UI and MCP-UI and allows custom generative-UI standards. It defines run lifecycle events, streaming text, tool-call events, state snapshots/deltas, activity events, custom events and interrupts. [51][52]

What it does **not** provide for tinyBot:

- **No components, styling or reply rendering.** It cannot replace json-render or OpenUI.
- **No live pause/resume/stop semantics.** AG-UI interrupts are for human input/approval: the run ends with an interrupt outcome and the client starts a **new run** carrying responses. tinyBot's Pause (hold at current step, resume same run) and Stop (cancel, leave a receipt) are Bot DO/Hub semantics, not AG-UI semantics. [53]
- **No stream resumption in the default HTTP+SSE binding.** A broken stream cannot be re-entered; the docs say to treat it as truncated and start a new run. tinyBot has long desktop actions and users who switch sessions/reload the PWA, so the Bot DO must persist and replay run events regardless. [54][55]
- **No session/task UI.** Chat, task card, memory receipt, blocked-send notice and per-bot shell remain tinyBot's own.

AG-UI **is** useful if tinyBot later wants a standard, multi-vendor event contract for external agents or frontends (CopilotKit, ADK, etc.), or wants its tool-call/state event vocabulary to match an ecosystem. The AG-UI draft "Generative User Interfaces" document is only a draft proposal for a two-step `generateUserInterface` tool; it is not part of the 1.0 protocol. It does not change this assessment. [56]

### 4.3 Can AG-UI and json-render be combined?

Yes, in principle: AG-UI carries the event stream; json-render supplies the UI spec/renderer. json-render's **AG-UI integration** page shows a hand-written recipe: define an AG-UI event schema, a json-render catalog for AG-UI components/actions, and a client processor that updates state from `TEXT_MESSAGE_CONTENT`, `TOOL_CALL_*`, `STATE_SNAPSHOT`/`STATE_DELTA` and `CUSTOM` events, then renders with json-render. It is documentation, **not** a shipped package: the repo has `apps/web/content/docs/ag-ui.mdx` and no `@json-render/ag-ui` package. The page also describes AG-UI loosely ("standardized way for agents to render UI components"), which is not how AG-UI's own docs describe it. [43][52]

For tinyBot, the combination would mean putting json-render's JSONL patches inside AG-UI text/custom events or sending a spec in a `CUSTOM` event. It adds a protocol layer and an event-mapping layer without solving anything tinyBot lacks. AG-UI's interrupt model also does not match tinyBot's Pause/Stop. **Not recommended now.** [43][53][54]

### 4.4 Relationship to OpenUI and A2UI

- OpenUI and json-render are **competitors at the same layer**. OpenUI can be carried over AG-UI: its README lists `@openuidev/langchain` for streaming OpenUI through AG-UI, an actual package rather than json-render's documentation recipe. [21]
- A2UI is the spec AG-UI's docs explicitly name alongside Open-JSON-UI and MCP-UI. It is a declarative JSON protocol with custom catalogs and React/Lit/Angular/Flutter/SwiftUI/Compose renderers, Apache-2.0, protocol v1.0 (announced 11 Nov 2026). OpenUI ships an `@openuidev/a2ui` client ("A2UI v1.0 protocol client with an optional React renderer"), and json-render documents an A2UI recipe. A2UI is relevant only if Chen wants to standardise on AG-UI or A2UI; it is not a replacement for the OpenUI-vs-json-render decision. [21][44][52][59][60][61]

### 4.5 Verdict on AG-UI

**AG-UI is not an alternative to json-render or OpenUI; it is an optional transport/event protocol under them.** Do not add it to tinyBot now. Keep the Bot DO → PWA stream the source of truth for runs, approvals, Pause/Stop, receipts and blocked-send notices. Revisit AG-UI only if tinyBot needs to connect to external agent runtimes/frontends that speak AG-UI, or if a standard event contract becomes a requirement; at that point, carry OpenUI (or json-render/A2UI) inside it and keep tinyBot's run controls in the Bot DO.

---

## 5. Risks

| Risk | Where it bites | Mitigation |
| --- | --- | --- |
| Astryx is Beta 0.x and changing fast | Shell churn, breaking changes, upgrade work | Do not adopt for the shell now; track it; if ever spiked, pin exact version and keep it out of production until v1. |
| Astryx browser floor | Older Safari/iOS PWA users see unpositioned menus/popovers; Tier 1 wants Safari 26+ | Do not make it the shell; if used anywhere, test on the oldest supported iPhone/iPad. |
| Mixing shadcn and Astryx | Two token systems, StyleX + Tailwind, visual drift | Choose one; no hybrid. |
| OpenUI small/weak-model failures | Invalid or partial reply UI on custom/small endpoints | Plain-text fallback; per-bot switch; test with weakest expected model; don't enable by default on unknown models. |
| OpenUI browser-side tools bypass the broker | Model-generated Query/Mutation calls app tools or MCP outside Bot DO/Hub | Do not enable `toolCalls`/`Query`/`Mutation`/`toolProvider`; static catalog only. |
| OpenUI telemetry / hosted Gateway | Install-time telemetry, or content sent to Thesys | Set `OPENUI_TELEMETRY_DISABLED=1`/`DO_NOT_TRACK=1`; leave runtime telemetry off; no Gateway/Autofix. |
| json-render younger 0.x API | Breaking changes in a short-lived project | If chosen, pin versions and keep the catalog thin; avoid experimental helpers. |
| json-render validation gap | Specs that look fine but don't match catalog, or unknown types silently skipped | Call `validateSpec` and `catalog.validate` in the host; provide a visible fallback; test malformed output. |
| Vendor-only benchmarks | Overstating OpenUI's advantage; no small-model data for json-render | Treat as directional; run a tinyBot-specific bake-off if time allows. |
| Model-generated UI misrepresenting authority | A model-written card saying "Stopped" or a generated Pause button | Exclude authoritative controls/state from the catalog; render authoritative UI only from Bot DO/Hub events; label reply content as generated where appropriate. |
| Link injection | Model-generated `javascript:`/`data:` links | Allowlist URLs in `onAction` (OpenUI) and use `sanitizeUrl` in custom components (json-render). |
| Prompt/context cost on every reply | System prompt for the component catalog competes with chat tokens | Keep the catalog small; enable reply UI only when useful; monitor prompt tokens. |

---

## 6. Open questions for Chen

1. **Astryx:** Do you want a limited spike of Astryx for chat/AppShell (one screen, custom per-bot theme, iPhone PWA), or should we simply record that it was reviewed and not adopted? Do not expect it to replace shadcn without that spike.
2. **Reply-content scope:** Which bot replies should be model-composed UI rather than plain text or fixed tinyBot components? The task/activity card, memory receipt, blocked-send notice and Pause/Stop controls are authoritative and must stay fixed. Is the remaining need mainly itinerary/informational cards and follow-up buttons?
3. **OpenUI vs json-render:** Should we keep OpenUI as the provisional choice, or run a short bake-off on tinyBot's real catalog before confirming? If a bake-off is wanted, which model connections must be tested (including the weakest custom/small model)?
4. **Small/unknown models:** Should reply UI be enabled by default for every model connection, or only for validated models, with plain text as the fallback? (Current evidence: weak models may produce unusable UI.)
5. **Data boundary:** Confirm that OpenUI Gateway/Autofix and runtime telemetry are out, and that install-time telemetry should be disabled in CI/install (`OPENUI_TELEMETRY_DISABLED=1`). If this is a hard requirement, note that json-render is Apache-2.0 with no install telemetry found.
6. **Follow-up buttons and links:** May a model-generated reply include a button that sends a follow-up message (routed through the normal composer/send path)? What link domains, if any, are allowed?
7. **AG-UI:** Is there any near-term need to interoperate with CopilotKit/external AG-UI agents or frontends? If not, AG-UI can be left out entirely; it is not a replacement for OpenUI/json-render.
8. **Astryx as a reference:** Even if not adopted, may we borrow design/behaviour ideas from its chat components (MIT) — e.g. its mobile keyboard handling and chat layout behaviours — while implementing them in shadcn/Tailwind? (Copying StyleX source directly would not fit.)

---

## 7. Sources (URLs consulted on 16 December 2026)

**Astryx / Meta**

1. Astryx GitHub repository (metadata via GitHub and `ungh.cc`; `facebook/astryx` redirects to `meta/astryx`) — https://github.com/meta/astryx ; https://ungh.cc/repos/meta/astryx
2. Astryx README (raw) — https://raw.githubusercontent.com/meta/astryx/main/README.md
3. Astryx launch post, "Introducing Astryx by Meta" (18 June 2026) — https://astryx.atmeta.com/blog/introducing-astryx
4. Astryx blog index (17 posts, dates) — https://astryx.atmeta.com/blog
5. Astryx changelog / "What's New" — https://astryx.atmeta.com/changelog
6. Astryx Getting Started (React 19, packages, setup) — https://astryx.atmeta.com/docs/getting-started
7. Astryx Browser support (Tier 1/2 browser versions) — https://astryx.atmeta.com/docs/browser-support
8. Astryx Theming (nested themes, CSS variables, `defineTheme`) — https://astryx.atmeta.com/docs/theme
9. Astryx sitemap (components, templates, docs) — https://astryx.atmeta.com/sitemap.xml
10. Astryx `ChatLayout` component docs (keyboard/PWA behaviour); also `AppShell`, `BottomSheet`, `templates/ai-chat` — https://astryx.atmeta.com/components/ChatLayout ; https://astryx.atmeta.com/components/AppShell ; https://astryx.atmeta.com/components/BottomSheet ; https://astryx.atmeta.com/templates/ai-chat
11. Astryx "One Month of Astryx" (22 July 2026) — https://astryx.atmeta.com/blog/one-month-of-astryx
12. Astryx v0.6.0 release post (10 Sep 2026; v1 path, codemods, responsive themes) — https://astryx.atmeta.com/blog/astryx-v0-6-0
13. Astryx v0.7.0 release post (12 Oct 2026; prop changes and codemods) — https://astryx.atmeta.com/blog/astryx-v0-7-0
14. npm registry metadata, `@astryxdesign/core`, `@astryxdesign/cli`, `@astryxdesign/theme-neutral`, `@astryxdesign/build` (versions, dates, licences, sizes, peers) — https://registry.npmjs.org/@astryxdesign/core (and sibling package URLs)
15. Astryx LICENSE (MIT, Meta Platforms) — https://raw.githubusercontent.com/meta/astryx/main/LICENSE
16. `@astryxdesign/core` README (quick start, Tailwind bridge, StyleX) — https://raw.githubusercontent.com/meta/astryx/main/packages/core/README.md
17. `@astryxdesign/core` package.json and `scripts/postinstall.mjs` (postinstall inspected; no telemetry call seen) — https://raw.githubusercontent.com/meta/astryx/main/packages/core/package.json ; https://raw.githubusercontent.com/meta/astryx/main/packages/core/scripts/postinstall.mjs
18. npm downloads API, week 8–14 Dec 2026 (`@astryxdesign/core`, `cli`, `theme-neutral`) — https://api.npmjs.org/downloads/point/last-week/@astryxdesign/core
19. Meta StyleX repository metadata — https://ungh.cc/repos/facebook/stylex

**Thesys OpenUI**

20. OpenUI GitHub repository — https://github.com/thesysdev/openui
21. OpenUI README (raw; packages, token benchmark, comparison table) — https://raw.githubusercontent.com/thesysdev/openui/main/README.md
22. OpenUI language/model benchmark — https://www.openui.com/benchmarks/language/agent.md (canonical: https://www.openui.com/benchmarks/language)
23. OpenUI generative-UI framework benchmark — https://www.openui.com/benchmarks/framework/agent.md (canonical: https://www.openui.com/benchmarks/framework)
24. OpenUI Interactivity (actions, inline mode, `@ToAssistant`, `@OpenUrl`, `@Run`/`@Set`/`@Reset`) — https://www.openui.com/docs/openui-lang/interactivity
25. OpenUI Queries & Mutations (`toolProvider`, browser-side tools, MCP client) — https://www.openui.com/docs/openui-lang/queries-mutations
26. OpenUI System Prompts (edge/serverless, `tools`, `bindings`, `inlineMode`, `toolCalls`) — https://www.openui.com/docs/openui-lang/system-prompts
27. OpenUI Telemetry (install default, opt-out variables, runtime opt-in) — https://www.openui.com/docs/openui-lang/telemetry
28. OpenUI Reliability (validation, Gateway/Autofix, optional hosted repair) — https://www.openui.com/docs/openui-lang/reliability
29. OpenUI Shadcn example (custom component library, `defineComponent`/`createLibrary`) — https://www.openui.com/docs/openui-lang/examples/design-systems/shadcn
30. OpenUI Defining Components — https://www.openui.com/docs/openui-lang/defining-components
31. npm registry metadata and tarball, `@openuidev/lang-core@1.3.0`, `@openuidev/react-lang@1.3.0`, `@openuidev/react-ui@0.20.6` — https://registry.npmjs.org/@openuidev/lang-core ; https://registry.npmjs.org/@openuidev/react-lang ; https://registry.npmjs.org/@openuidev/react-ui
32. npm downloads API, week 8–14 Dec 2026 (OpenUI packages) — https://api.npmjs.org/downloads/point/last-week/@openuidev/lang-core

**Vercel Labs json-render**

33. json-render GitHub repository — https://github.com/vercel-labs/json-render
34. json-render README (raw; packages, catalog/registry, shadcn, SpecStream) — https://raw.githubusercontent.com/vercel-labs/json-render/main/README.md
35. json-render Specs — https://json-render.dev/docs/specs
36. json-render Streaming (SpecStream JSONL/RFC 6902, `useUIStream`, compiler) — https://json-render.dev/docs/streaming
37. json-render Catalog (components, actions, `catalog.prompt()`) — https://json-render.dev/docs/catalog
38. json-render Registry (components, `emit`, action handlers, `defineRegistry`) — https://json-render.dev/docs/registry
39. json-render Generation modes (standalone vs inline, JSONL patches) — https://json-render.dev/docs/generation-modes
40. json-render Validation (form validation, custom validators) — https://json-render.dev/docs/validation
41. json-render Data binding (`$state`, `$item`, `$index`, `repeat`, `bindState`) — https://json-render.dev/docs/data-binding
42. json-render Renderers / Security (`sanitizeUrl`, URL schemes) — https://json-render.dev/docs/renderers
43. json-render AG-UI integration page — https://json-render.dev/docs/ag-ui
44. json-render A2UI page — https://json-render.dev/docs/a2ui
45. json-render `@json-render/shadcn` API (36 components, Radix UI + Tailwind CSS v4) — https://json-render.dev/docs/api/shadcn
46. npm registry metadata and tarballs, `@json-render/core`, `/react`, `/shadcn` (0.24.0; licence, peers, sizes, no postinstall) — https://registry.npmjs.org/@json-render/core ; https://registry.npmjs.org/@json-render/react ; https://registry.npmjs.org/@json-render/shadcn
47. json-render LICENSE (Apache-2.0) — https://raw.githubusercontent.com/vercel-labs/json-render/main/LICENSE
48. json-render releases page (0.24.0, 9 Dec 2026) — https://github.com/vercel-labs/json-render/releases
49. npm downloads API, week 8–14 Dec 2026 (json-render packages) — https://api.npmjs.org/downloads/point/last-week/@json-render/core

**AG-UI**

50. AG-UI GitHub repository — https://github.com/ag-ui-protocol/ag-ui
51. AG-UI Introduction (layers, A2UI vs AG-UI) — https://docs.ag-ui.com/introduction
52. AG-UI Generative UI specs ("AG-UI is not a generative UI specification"; A2UI, Open-JSON-UI, MCP-UI) — https://docs.ag-ui.com/concepts/generative-ui-specs
53. AG-UI Interrupts (run ends with interrupt; new run with resume) — https://docs.ag-ui.com/concepts/interrupts
54. AG-UI 1.0 Transports — https://docs.ag-ui.com/spec/1.0/basic/transports
55. AG-UI 1.0 HTTP + Server-Sent Events ("No resumption") — https://docs.ag-ui.com/spec/1.0/basic/transports/http-sse
56. AG-UI draft: Generative User Interfaces — https://docs.ag-ui.com/drafts/generative-ui
57. npm registry metadata, `@ag-ui/core@1.0.5` — https://registry.npmjs.org/@ag-ui/core
58. npm downloads API, week 8–14 Dec 2026 (`@ag-ui/core`) — https://api.npmjs.org/downloads/point/last-week/@ag-ui/core

**A2UI (context only)**

59. A2UI GitHub repository and metadata — https://github.com/a2ui-project/a2ui ; https://ungh.cc/repos/a2ui-project/a2ui
60. A2UI LICENSE (Apache-2.0) — https://raw.githubusercontent.com/a2ui-project/a2ui/main/LICENSE
61. Google Developers Blog, "A2UI 1.0: Build delightful, fast, reliable, agentic experiences" (11 Nov 2026) — https://developers.googleblog.com/a2ui-10-build-delightful-fast-reliable-agentic-experiences/

**Earlier tinyBot reports (local, not URLs)**

62. `RESEARCH-OPENUI-VS-AGUI.md` (round 1), `RESEARCH-HEROUI-OPENUI.md` (round 2), `RESEARCH-HEROUI-ALTERNATIVES.md` (round 3), `OPUS-OPINION.md`, `OPUS-OPINION-HEROUI-OPENUI.md`, `OPUS-OPINION-HEROUI-ALTERNATIVES.md`; tinyBot PRD and addenda in `./inputs/`.

**Additional OpenUI docs consulted (renderer and custom chat UI)**

63. OpenUI The Renderer (`response`, `isStreaming`, `onAction`, `onError`, `toolProvider`) — https://www.openui.com/docs/openui-lang/renderer
64. OpenUI Custom chat UI (keep the existing chat shell, replace only the assistant message) — https://www.openui.com/docs/build-agents/custom-chat-ui


<div class="appendix"></div>

# Opinion, round 4: Meta's Astryx, OpenUI vs json-render, AG-UI vs json-render

**Reviewer:** Claude Opus 5.5 · **Date:** 16 December 2026
**Reviewed:** `RESEARCH-META-AND-JSONRENDER.md` (read in full). Checked against my earlier opinions (`OPUS-OPINION.md`, `OPUS-OPINION-HEROUI-OPENUI.md`, `OPUS-OPINION-HEROUI-ALTERNATIVES.md`), the round 1–3 research reports and `inputs/PRD.md`.
**Decisions taken as given:** the app shell is shadcn/ui on its React Aria base, not HeroUI. Copying shadcn source into the repo is fine. The reply-content layer is open again: Chen chose OpenUI on 15 December but wants comparisons before confirming.

**Spot checks I ran today (16 Dec 2026):**
- **npm registry metadata** for `@astryxdesign/core` and `/cli`, `@stylexjs/stylex`, `@json-render/core`, `/react` and `/shadcn`, `@openuidev/lang-core`, `/react-lang`, `/react-ui`, `/react-headless`, `/langchain` and `/a2ui`, `@ag-ui/core` and `@crayonai/react-ui`. I also pulled the first-release dates of the OpenUI Lang packages.
- **npm download counts** for 8–14 Dec for five packages.
- **GitHub API** for `meta/astryx` (and the redirect from `facebook/astryx`), `thesysdev/openui` (and the redirect from `thesysdev/crayon`), `vercel-labs/json-render`, `ag-ui-protocol/ag-ui` and `a2ui-project/a2ui`. I also looked at early OpenUI commits and releases.
- **Published tarballs:**
  - `@json-render/core@0.24.0` and `@json-render/react@0.24.0`: exports, the Renderer's validation path, the `watch` dispatcher, built-in actions and outbound URLs.
  - `@astryxdesign/core@0.7.26`: its postinstall scripts.
- **Astryx pages:** the README, the launch post, the browser-support page and the sitemap.
- **OpenUI pages:** the framework and language benchmark pages, the OpenUI README, and the README of the `thesysdev/generative-ui-bench` harness.
- **AG-UI docs:** the generative-UI specs page and the HTTP+SSE transport page. I also read json-render's AG-UI page.

I changed nothing in this folder except this file. Scratch files are in `/tmp/r4`.

---

## 1. Verdict

- **"Did Meta release a new frontend component library? Was it researched?"**
  - **Yes.** It is called **Astryx** (`meta/astryx`, MIT). Meta announced it in Beta on **18 June 2026**. It is built on React 19 and StyleX and has 150+ components. Today's version is 0.7.26.
  - **It was not researched before.** Rounds 1–3 never mention it, because round 3 only looked at Cloudflare and Vercel.
  - **It does not change the shadcn decision.** It is a Beta 0.x package you install, with its own styling system. You don't own the code the way you own copied shadcn code.
  - It does have the best mobile chat components I have seen so far, so borrow ideas from it.
- **"Copying in shadcn code is fine."** Noted. Nothing in this round changes that.
- **"How does OpenUI compare with json-render?"**
  - **They are direct competitors at the same layer.** Both have the model describe UI from a catalog you define, and both render that description with your own components.
  - **OpenUI's input is a compact text language** (OpenUI Lang). **json-render's input is JSON** (streamed as JSON Patch lines).
  - **The race is closer than the report says.** Two of its three reasons for OpenUI are weaker than stated:
    - OpenUI is not the older project. Its language packages came out two months *after* json-render's.
    - The benchmark is vendor-run. It used an old json-render version and a component set derived from OpenUI's own library.
  - **OpenUI's real advantage is size.** It sends about half as many tokens for the UI part.
  - **json-render's real advantages are a cleaner supply chain and less plumbing to write:**
    - no install script and no dormant telemetry code;
    - a local, offline spec-repair function;
    - a stream splitter that works with any transport.
  - **My recommendation:** keep OpenUI as the provisional choice. Before writing any reply-UI code, run a **two-day bake-off** on tinyBot's own 8 components and real models. If you skip the bake-off, stay with OpenUI.
- **"How does AG-UI compare with json-render?"**
  - **They are not comparable.** AG-UI is an event protocol that carries runs, text, tool calls and state between an agent and an app. It draws nothing.
  - json-render is a UI description plus a renderer, and it carries nothing.
  - They can be used together, but tinyBot doesn't need AG-UI. The Bot DO → PWA WebSocket (the Pi session watch) already does its job, and handles resumption better.

Whichever library is chosen, the authority rule stands. Approvals, Pause/Stop, Undo/Restore, blocked-send notices, task cards and receipts come only from Bot DO and Hub events, never from model-generated UI. Neither library enforces this; tinyBot's catalog and validator have to.

---

## 2. Meta's component library: Astryx

### 2.1 Verified facts

| Item | Verified value | How checked |
| --- | --- | --- |
| Name and repo | **Astryx**, `meta/astryx`. `facebook/astryx` redirects there. Description: "An open source design system that's fully customizable and agent ready". | GitHub API |
| Announcement | **18 June 2026**, "Introducing Astryx by Meta … now available in Beta". The same post also calls it "complete, production-ready (and growing)". Meta says it matured internally for eight years and powers 13,000+ apps. | Launch post |
| Repo created | 9 January 2026. Last push 16 Dec 2026. | GitHub API |
| First npm release | `@astryxdesign/core` created on npm 24 June 2026 | npm |
| Latest | **0.7.26** on 15 Dec 2026. 62 stable versions and 3,643 in total; most are canaries. | npm |
| Licence | **MIT** (npm and GitHub) | npm, GitHub |
| Stack | React ≥19 and react-dom ≥19, plus a peer dependency on `@stylexjs/stylex ^0.19.0`. One runtime dependency (`intl-messageformat`). Ships pre-built CSS. The README says "no build plugin" and that consumers can override with `className`, including Tailwind. No React Aria. | npm, README |
| Size | Core is 39.8 MB unpacked; the CLI is 27.0 MB | npm |
| Maturity | **Beta 0.x**. Fast cadence, with codemods for breaking changes in minor releases. 36,401 stars, 2,803 forks. 839,420 core downloads in 8–14 Dec. | GitHub, npm |
| Browser support | **Tier 1 (full fidelity):** Chrome/Edge 125+, **Safari 26+**, Firefox 147+.<br>**Tier 2 (functional):** Chrome/Edge 114+, Safari 17+, Firefox 125+. Here anchor positioning is missing, so tooltips, menus and popovers "may not be positioned next to their trigger".<br>Depends on CSS anchor positioning, the Popover API and `light-dark()`. | Browser-support page |
| Chat parts | They exist: `ChatLayout`, `ChatMessageList`, `ChatMessage`, `ChatMessageBubble`, `ChatComposer`, `ChatComposerInput`, `ChatComposerDrawer`, `ChatToolCalls`, `ChatSystemMessage`, `ChatDictationButton` and others. Also `AppShell`, `BottomSheet`, and the `ai-chat` and `messaging-shell` templates. | Sitemap |
| Install behaviour | The core postinstall only prints a nudge to run `astryx init`. It makes no network call and writes no files. (`astryx init` itself writes a guide into `AGENTS.md`/`CLAUDE.md` when run.) | Tarball |

**Every Astryx fact in the report that I checked is correct.**

### 2.2 Did rounds 1–3 cover it?

No. I grepped all six earlier reports and opinions for "Astryx", "StyleX", "Meta" and "facebook". The only hits are "meta-framework" in round 3. Round 3 was scoped to Cloudflare and Vercel. Chen remembered correctly; the gap came from scoping, not from a miss inside that scope.

### 2.3 Does it matter now that shadcn is chosen?

**For the shell, no.** My reasons differ slightly from the report's.

1. **Ownership model.** Chen has just said copying code in is fine. That is shadcn's whole model: Card Studio's bot cards, session rows and pills become tinyBot's own code. With Astryx, tinyBot would install a design system and theme it through its token vocabulary. Exact matching would mean `className` overrides or `swizzle`, and swizzled source is StyleX, a second styling system next to Tailwind.
2. **Beta 0.x.** It is six months public, ships breaking changes with codemods, and calls itself Beta. tinyBot would be tracking a moving dependency for its entire shell.
3. **Browser floor: a real constraint, but smaller than the report implies** [inference].
   - Safari 26 shipped with iOS 26 in September 2025. Most iPhones in use in late 2026 meet Tier 1. The phones that cannot run iOS 26 (2018 models) fall to Tier 2.
   - In Tier 2, only anchored overlays (menus, tooltips) are mispositioned. Dialogs and sheets still work.
   - So this is a test item, not a disqualifier.
4. **No hybrid.** Two token systems would make the "no blue, Ink on accent" checks across four accents twice as hard.

**Where it does matter: as a reference.** The PRD's main scenario is a traveller on a phone. tinyBot's composer in a home-screen PWA on iOS is exactly what Astryx's `ChatLayout` says it handles: software-keyboard insets in Safari iOS, including as a home-screen app. shadcn does not cover this. Read Astryx's implementation and port the behaviour into the shadcn composer. It is MIT, so keep the copyright notice if any code is copied. Do not install Astryx alongside shadcn.

---

## 3. OpenUI vs json-render for reply content

### 3.1 What actually separates them (after my checks)

| Factor | OpenUI (Thesys) | json-render (Vercel Labs) | Who it favours |
| --- | --- | --- | --- |
| **Age as a generative-UI library** | The repo (Dec 2024) was **renamed from `thesysdev/crayon`**, Thesys's earlier Crayon chat SDK (`@crayonai/react-ui`, Feb 2025).<br>The OpenUI Lang packages first shipped on **10 March** (`react-lang`) and **25 March 2026** (`lang-core`); 1.0 shipped on 12 Oct 2026. | `@json-render/core` 0.1.0 shipped on **14 Jan 2026**; now 0.24.0 | **Even.** json-render is slightly older. OpenUI has declared 1.0; json-render hasn't. |
| Adoption (npm, 8–14 Dec) | `lang-core` 1.76M, `react-lang` 1.15M | `core` 5.63M, `react` 3.10M | json-render, though downloads are weak evidence |
| Licence | MIT | Apache-2.0 | Neutral |
| Model output size | Compact DSL. The vendor's token table shows about 53% fewer tokens than json-render across 7 full-screen scenarios. | Verbose JSON Patch lines | **OpenUI.** This is its strongest real advantage. |
| Validity (vendor benchmark) | 96.9% "structural validity", 99.9% render success | 82.8% structural validity, **99.6% render success** | OpenUI, but see the caveats in §5 |
| Validation in the renderer | Validates Zod props during streaming; reports through `onError` | **The Renderer does not validate props** (I confirmed in `react@0.24.0`). Unknown types log a warning and render `null`. The host must call `validateSpec`/`catalog.validate`. | OpenUI, slightly. tinyBot validates in the Bot DO either way (round 2, §3.5). |
| Repair | Gateway/Autofix is a **hosted** Thesys service. Forbidden for tinyBot. | **`autoFixSpec()` runs locally** with no network, and `formatSpecIssues()` builds a repair prompt | **json-render** |
| Streaming in chat | You must write a splitter. Round 2 found that `stripFences()` joins every fence into one program, and that `parseMessage` markers (`]]>openui:`) are an injection risk. Pass only the body of one validated fence. | Ships `createMixedStreamParser({onText, onPatch})`, which works with any transport (push/flush), plus `splitSpecText()` for replay on reload. Inline mode uses ```` ```spec ```` fences. | **json-render.** The report has this backwards (§5, finding 3). |
| Prompt control | Round 2 found the stock inline section injects "output ONLY the changed statements", and `additionalRules` cannot remove it. Needs `inlineMode:false` and a tinyBot `preamble`. | `catalog.prompt({mode:"inline", customRules})`. Not yet audited for similar conflicts. | Unknown until the bake-off |
| Supply chain | `lang-core` has an install script that sends telemetry by default.<br>`lang-core` contains dormant PostHog runtime telemetry; it is inert on workerd and in browsers (round 2).<br>`react-lang` auto-loads devtools from jsDelivr in development mode.<br>All of this can be mitigated (round 2, R8–R10), but it is ongoing hygiene work. | No install scripts. The only outbound URL in core is the `experimental_createEvaluator` call to Vercel AI Gateway, which runs only if called with a key. React has no outbound URLs. | **json-render** |
| Actions | `continue_conversation` via `useTriggerAction(label)`. You must reject Query/Mutation, `toolProvider`, `@Set`/`@Run` and `$` bindings. | Named catalog actions. **But:** `watch` fires actions when state changes, not on a click. There are `onSuccess`/`onError` step chains and built-in `setState`/`pushState`/`removeState`/`push`/`pop`/`validateForm`. You must reject or limit these. | Even. Each has its own constructs to forbid. |
| Prebuilt shadcn components | An example only | `@json-render/shadcn` uses **Radix + vaul**, not React Aria. Not usable as-is. | Neutral. tinyBot writes its own 8 components either way. |
| Design work already done | Round 2's full integration design (prompt, splitter, DO verdict, AST-derived action checks, R1–R12) | The same work is needed again, though most of the design transfers | OpenUI (lower switching cost) |

### 3.2 Recommendation

**OpenUI stays the provisional choice, but by a narrow margin, and for different reasons than the report gives.**
- The token advantage is real and matters in a chat product: it affects latency to the first card and per-turn cost.
- Round 2's integration design is already written for OpenUI.
- Chen already picked it.

The report's other reasons, "more mature" and "the benchmark favours it", do not hold up well (§5).

**Is a bake-off worth it? Yes: two days, before any reply-UI code is written.** Reasons:
- The decision is cheap to reverse now and expensive later. Stored reply transcripts, validators and the action path are all format-specific.
- The one head-to-head comparison that exists is vendor-run, on a stale json-render version, with full-screen briefs. tinyBot's catalog has 6–8 small cards.
- The vendor's harness (`thesysdev/generative-ui-bench`) is public and pluggable: "a new protocol is one folder under `protocols/`". tinyBot can reuse it with its own catalog and briefs instead of building one.
- The unknown that matters most is behaviour on tinyBot's **default model** and its **weakest supported model**. There is no json-render data for either.

**When to switch to json-render instead:**
- Chen rules that dormant telemetry code in a dependency is disqualifying (round 2, Q7); or
- the bake-off shows json-render's validity within about 3 points of OpenUI on the default model, and the total token cost per UI turn (system prompt plus output) within about 1.3×.

At that margin, json-render's cleaner supply chain, offline repair and ready-made stream splitter outweigh the token gap.

### 3.3 Constraints that apply to either library

1. **Catalog = presentational content only.** Use round 2's set: ReplyStack, TextBlock, ReplyCard, Itinerary, OptionSelect, SimpleForm, ComparisonTable, SuggestedReply. Build them from the shadcn React Aria components, in a separate DOM subtree marked `data-tinybot-origin="model"`.
   - The catalog must not include approve, pause, resume, stop, undo, restore, retry, pin or reconnect.
   - It must not include any task-card, receipt or blocked-send look-alike. Reserved labels are rejected by the server (round 2, R3).
2. **One action.** A click becomes a `REPLY_ACTION`. The Bot DO checks the label and fields against the **stored, validated** spec, then submits it as an ordinary user turn. A click is never consent for an Ask tool (round 2, R4).
3. **Forbidden constructs, rejected in the DO validator:**
   - **OpenUI:** `Query`, `Mutation`, `toolProvider`, `@Run`, `@Set`, `@Reset`, `$` bindings, `openui-js` fences, `]]>openui:` lines, and more than one fence.
   - **json-render:** `watch`, `onSuccess`/`onError` chains, and any action other than the one reply action. Allow `$bindState` only on SimpleForm fields and `$state` only on read-only data that tinyBot supplied. Allow only one ```` ```spec ```` fence per reply. Never use `experimental_*`.
4. **Validation and fallback in the Bot DO**, not in the renderer. On failure, show the prose plus "Interactive view unavailable". Never show raw DSL or JSON.
5. **Gate per model** (round 2, §3.7). Reply UI is off for custom and unknown endpoints until measured.
6. **No hosted services:** no Thesys Gateway/Autofix, no Vercel AI Gateway evaluator. Block lifecycle scripts (pnpm). Run a CI bundle grep for third-party hosts.
7. **Links:** none in v1. If added later, `https:` only, with the host shown.

---

## 4. AG-UI vs json-render

**They are not comparable; they sit at different layers.** AG-UI's own docs say: "AG-UI is not a generative UI specification — it's a User Interaction protocol that provides the bi-directional runtime connection between the agent and the application." I confirmed this.

| What tinyBot needs | AG-UI | json-render | What tinyBot actually uses |
| --- | --- | --- | --- |
| Carry streamed text, tool calls and state from the Bot DO to the PWA | Yes: typed events | No | The PiHarness session watch over the existing WebSocket (round 1) |
| Resume after reload or a session switch | **No.** The HTTP+SSE binding has "no resumption" | No | Bot DO persistence and replay |
| Pause (hold, then resume the same run) and Stop | No. Interrupts end the run and need a new run | No | Bot DO/Hub semantics; fixed components |
| Draw a card inside a reply | No | Yes | OpenUI or json-render |
| Authoritative controls | Could *carry* the events | Could *draw* them, but must not | Fixed tinyBot components fed by DO/Hub events |

**Should they be combined? No, not now.**
- json-render's AG-UI page is labelled "Concept … illustrative". It is not a package.
- Combining them would add an event-mapping layer and solve nothing tinyBot lacks.
- Revisit only if tinyBot must interoperate with outside AG-UI agents or frontends (CopilotKit, ADK). If that happens, AG-UI would carry the reply format (whichever was chosen) inside its events. Run controls would still live in the Bot DO.

Two small facts the report doesn't give:
- `@ag-ui/core` has 10.2M weekly downloads, mostly pulled in through CopilotKit-style stacks. It is popular but irrelevant to this choice.
- OpenUI's `@openuidev/react-headless` depends on `@ag-ui/core`, so tinyBot should not install `react-headless`. Round 2's package list (only `lang-core` and `react-lang`) already leaves it out; this makes the exclusion explicit.

---

## 5. Errors, unsupported claims and weak spots in the round 4 report

Most checkable facts are right. I verified:
- all of the Astryx table;
- the versions, dates, licences, peer dependencies and sizes for json-render, OpenUI and AG-UI;
- the download figures for 8–14 Dec;
- star counts (within a few of the report's figures);
- json-render's `@json-render/shadcn` depending on `radix-ui`, and its Renderer not validating;
- the Vercel AI Gateway URL appearing only in `experimental_createEvaluator`;
- the AG-UI quotes and the SSE "no resumption" rule;
- the benchmark tables and the small-model rows of the language benchmark.

The problems are in how the facts are weighed.

### Findings that change the advice

1. **"OpenUI is older (repo from December 2024) … two years old vs one" is wrong in substance.**
   - The repo is `thesysdev/crayon` renamed (the GitHub API redirect confirms the same repo ID). Through early 2025 it held the Crayon UI SDK (for example, the commit "Fix steps component … Version update to 0.6.0" on 26 Feb 2025).
   - OpenUI Lang first shipped in **March 2026**, two months after json-render's 14 Jan 2026 release.
   - This was reason 1 of the report's three-part recommendation.
2. **The benchmark is presented as a head-to-head when it is a home-field test.** The harness README says:
   - The catalog is "**derived from OpenUI's public component library**" (70 components).
   - Formats were tested as **json-render 0.19** and **A2UI v0.9**. Both are superseded; json-render is now 0.24 and A2UI is 1.0.
   - Briefs are full screens with up to 18 requirements, not chat cards.
   - "Structural validity" adds a shared completeness layer and a component-count floor.

   On **render success**, the metric closest to what a user sees, json-render scores 99.6% against OpenUI's 99.9%. The report mentions the vendor caveat but still uses these figures as reason 2.
3. **The streaming-plumbing claim is backwards.**
   - The report says OpenUI "takes an accumulated string directly" and that json-render needs "an accumulator that splits text from JSONL patches".
   - In fact `@json-render/core@0.24.0` exports `createMixedStreamParser`, which works with any transport and has `onText`/`onPatch` callbacks, and `splitSpecText` for replay.
   - Round 2 established that OpenUI needs a tinyBot splitter, and that only one validated fence body may reach the Renderer, because of `stripFences()` joining fences and the `parseMessage` marker injection risk.
4. **It reintroduces `inlineMode: true`.** Round 2 showed that the stock inline section ("output ONLY the changed/new statements") cannot be overridden by `additionalRules`, and recommended `inlineMode:false` plus a tinyBot `preamble`. The report's conditions §3.13 and §3.6 regress on this.
5. **The OpenUI telemetry picture is incomplete again.** It mentions install telemetry and opt-in runtime telemetry. It omits:
   - the PostHog client and key inside `lang-core` itself (inert on workerd);
   - `react-lang` loading devtools from jsDelivr in development;
   - the structural control of blocking lifecycle scripts, rather than relying on environment variables.

   All of these were in round 2. They are the main supply-chain difference from json-render, so leaving them out understates json-render's advantage.
6. **json-render's authority risks are under-analysed.** The report calls json-render's named-action model "a better conceptual match" without noting:
   - `watch`, which dispatches catalog actions when bound state changes, with no click (I confirmed this in `react@0.24.0`);
   - `onSuccess`/`onError` action chains;
   - the six built-in state actions.

   A model could chain "user ticks a box" into a send action. The DO validator must forbid these (§3.3).
7. **It misses json-render's local `autoFixSpec()` and `formatSpecIssues()`.** These are an offline counterpart to the hosted OpenUI Autofix the report rightly forbids. This favours json-render for a project that keeps data in the owner's Cloudflare account.

### Moderate

8. **Token figures need scale.** The −52.8% comes from full-page scenarios, and the json-render version is not stated. The vendor's own comparison table claims "3x", which contradicts its own token table (about 2.1×).
   - For tinyBot's cards, the absolute output saving is roughly 150–600 tokens per UI reply [inference].
   - The **catalog system prompt added to every turn** may matter more. Neither the report nor the vendor measures it.
9. **The "Pi harness integration" counted as an OpenUI strength** is an example in OpenUI's docs, not a maintained package. Both libraries are transport-agnostic, so this does not separate them.
10. **The downloads contradict the maturity framing.** The report shows json-render at 3.2× OpenUI's core downloads but still calls OpenUI "heavily" more mature. Downloads are weak evidence either way. The report should not lean on maturity at all.
11. **Astryx's styling cost is slightly overstated.** "Would add StyleX" is true as a peer dependency. But the README says StyleX is "invisible to consumers": pre-built CSS, no build plugin, overridable with Tailwind `className`. The real cost is the second token system and swizzled source, not a build-tool change.
12. **The browser-floor risk is stated without scale** (see §2.3, point 3). It is fine to list it as a risk, but it is not a strong reason on its own.

### Minor

13. The report lists "Pi harness integration" and "a documented custom-chat-UI path" as OpenUI strengths. json-render has equivalent pieces (`createMixedStreamParser`, `splitSpecText`) that the report does not list as strengths.
14. It says "a grep of all three research reports and all three Opus opinion files". That is correct, and I reproduced it.
15. It does not mention that the benchmark harness is public and reusable. That is the cheapest route to the bake-off it recommends.

---

## 6. What to spike or check first

**Order: Spike 0 (unchanged) → shell slice → Spike R → Spike 2.**

- **Spike 0** (from round 2): run state and the authoritative lane. It is still first and does not depend on the library.
- **Shell slice:** the round 3 one-day shell slice, now shadcn only, since HeroUI is out.
- **Spike R:** the reply-format bake-off below.
- **Spike 2:** round 2's OpenUI end-to-end spike, rewritten for whichever library wins Spike R.

**Spike R: reply-format bake-off (2 days).**
- **Setup:**
  - Build the 8 catalog components **once** on shadcn React Aria. Register them in both libraries: OpenUI `defineComponent`/`createLibrary`, and json-render `defineCatalog`/`defineRegistry`.
  - Fork `thesysdev/generative-ui-bench`. Replace its catalog with tinyBot's 8 components, and its briefs with about 40 tinyBot reply prompts: itinerary, seat choice, comparison, short form, follow-up suggestions, plus 10 where plain text is the right answer.
  - **OpenUI prompt:** `inlineMode:false` plus the round 2 preamble.
  - **json-render prompt:** `catalog.prompt({mode:"inline", customRules})`, after checking the generated text for conflicting rules.
- **Models:**
  - tinyBot's AI Gateway default (the round 2 target was DeepSeek v4.1 Flash);
  - one frontier model;
  - the weakest custom or small model Chen intends to support.

  Run 2 generations each.
- **Score both with tinyBot's own DO validator**, one shared rule set:
  - exactly one fence;
  - the root is ReplyStack;
  - only catalog types and props;
  - no forbidden constructs (§3.3);
  - no reserved labels;
  - and the reply should have used **plain text** when UI was not needed.
- **Measure:**
  - valid-UI rate;
  - wrongly chosen UI rate;
  - catalog system-prompt tokens;
  - output tokens;
  - time to first rendered card over the real Bot DO WebSocket;
  - DO CPU per validation;
  - lines of glue code (splitter, replay, action mapping).
- **Also run:**
  - the round 2 injection suite (fake Stop/Approve, markers, `watch` chains, confusable labels);
  - a network and bundle audit;
  - an install with lifecycle scripts blocked.
- **Decision rule:** the switch condition in §3.2. Otherwise OpenUI.

**Quick checks (under an hour each):**
1. Print `catalog.prompt()` and OpenUI `generatePrompt()` for the 8-component catalog and count tokens. This shows the fixed per-turn cost before the full bake-off.
2. Read json-render's generated inline-mode prompt for edit or patch wording that conflicts with "each reply is self-contained", the counterpart to round 2's OpenUI finding.
3. Check whether `createMixedStreamParser` treats a JSON-looking line **outside** a ```` ```spec ```` fence as a patch. If it does, prose that quotes JSON could turn into UI. Wrap it or reject such replies.
4. **Astryx reference read (2 hours, optional).** Study `ChatLayout`'s iOS keyboard-inset handling. Test the shadcn composer in a home-screen PWA on a real iPhone as part of the shell slice.

**No Astryx spike** unless Chen asks for one. **No AG-UI spike.**

---

## 7. Questions Chen should answer

1. **Is model-composed reply UI needed in v1 at all?** The PRD's in-chat surfaces (itinerary, check-in result, task card, receipts) can all be fixed tinyBot components; that was my round 1 position. If v1 can ship with those, defer the OpenUI-vs-json-render choice and the bake-off until after launch.
2. **Bake-off or not?** May we spend two days on Spike R before confirming the reply library? If not, OpenUI is confirmed with the §3.3 constraints.
3. **Telemetry as a hard rule.** Is a dependency that ships dormant telemetry code and an install-time telemetry script acceptable once disabled and blocked? Or is it disqualifying? If disqualifying, choose json-render without a bake-off.
4. **Models.** Which model must render reply UI at launch (the AI Gateway default?), and which is the weakest model tinyBot promises to support? The bake-off is only as good as this list.
5. **Astryx.** Record it as "reviewed, not adopted, used as a reference for mobile chat behaviour"? Is porting ideas (and, if needed, small MIT-licensed snippets with attribution) into the shadcn composer acceptable?
6. **AG-UI.** Is there any near-term plan to plug tinyBot into outside AG-UI agents or frontends (CopilotKit, Google ADK)? If not, we close AG-UI for v1.
7. **Still open from round 2 (applies to either library):** may a click in a model-drawn reply lead to a tool set to **Allow** running without a further prompt? Or should the turn after a reply click require Ask for side-effecting tools?

---

**Sources checked today**
- npm registry: `registry.npmjs.org/<pkg>` for the packages listed at the top. Tarballs: `@json-render/core-0.24.0.tgz`, `@json-render/react-0.24.0.tgz`, `@astryxdesign/core-0.7.26.tgz`.
- npm downloads API, `downloads/point/2026-12-08:2026-12-14/<pkg>`.
- GitHub API: `repos/meta/astryx`, `repos/facebook/astryx`, `repos/thesysdev/openui`, `repos/thesysdev/crayon` (301 to the same repo ID 897268988), `repos/thesysdev/openui/commits?until=2025-03-01`, `repos/thesysdev/openui/releases`, `repos/vercel-labs/json-render`, `repos/ag-ui-protocol/ag-ui`, `repos/a2ui-project/a2ui`.
- https://raw.githubusercontent.com/meta/astryx/main/README.md ; https://astryx.atmeta.com/blog/introducing-astryx ; https://astryx.atmeta.com/docs/browser-support ; https://astryx.atmeta.com/sitemap.xml
- https://raw.githubusercontent.com/thesysdev/openui/main/README.md ; https://www.openui.com/benchmarks/framework/agent.md ; https://www.openui.com/benchmarks/language/agent.md ; https://raw.githubusercontent.com/thesysdev/generative-ui-bench/main/README.md
- https://docs.ag-ui.com/concepts/generative-ui-specs.md ; https://docs.ag-ui.com/spec/1.0/basic/transports/http-sse.md ; https://json-render.dev/docs/ag-ui


---

*Models: research by OpenCode 1.19.5 with `ollama-cloud/deepseek-v4.1-flash:1214`. Opinion by Claude Code 2.1.336 on Chen's MacBook Pro, model `claude-opus-5-5` (confirmed in the session init event and all assistant replies).*
