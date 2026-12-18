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
