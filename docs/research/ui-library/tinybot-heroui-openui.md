# tinyBot: HeroUI shell + OpenUI replies

Research and review · 15 December 2026

**Chen's decision (15 December 2026, 23:47):** the bot app interface uses HeroUI (or another similar agent-first / friendly UI library and framework), and content inside replies uses OpenUI, so the bot can flexibly show interactive UI inside reply content rather than changing the app interface. Round 2 research by OpenCode with DeepSeek v4.1 Flash (1214); review and opinion by Claude Opus 5.5.

**Contents:** Opus verdict, shell recommendation and spike plan first, then the full research report, then the full Opus opinion.

## Opus verdict

Chen's split is sound and buildable. HeroUI is a reasonable shell base, but it is a set of parts, not a finished Card Studio: tinyBot still builds the bot cards, session rows, icon rows, sheets and the whole chat surface, and HeroUI's free package contains no chat components. OpenUI fits inside replies if tinyBot uses only its language core and renderer, with a small tinyBot-owned set of content components built from HeroUI parts. Every click in a reply becomes an ordinary user message that the Bot DO checks. Nothing a model draws can approve, pause, stop, undo or open a link. The round-2 report gets the overall shape right, but it misses several implementation details that would cause real bugs: per-bot colours that only half change, contradictory prompt instructions, fence merging, injection of OpenUI message markers, and a reply click being treated as user consent. These are fixable, and §3 to §5 say how.

---

## Opus recommendation: shell library

**Recommendation: keep HeroUI v3 (open-source packages only, pinned at exactly 3.2.9). The fallback, if spike 1 shows tinyBot fighting HeroUI's styles, is shadcn/ui on its React Aria base, with AI Elements patterns copied in. Do not use assistant-ui, CopilotKit or ChatKit for the shell.**

| Candidate | Licence (verified) | Fit with locked v7 | Verdict |
| --- | --- | --- | --- |
| **HeroUI 3.2.9** | Apache-2.0 on npm, on the `v3` LICENSE file, and in the GitHub API (default branch is `v3`). No NOTICE file ships, so attribution in a third-party licences file is enough. | Accessible primitives (React Aria Components) and CSS-variable tokens that can be scoped to a part of the page. Sheet, Drawer and Modal cover "bottom sheet on phones, dialog on desktop". Buttons are pills by default (`rounded-3xl`). Card Studio itself (bot cards, accent-filled selected card, session rows, icon row with +N, bottom bar) is all custom work. **No chat parts at all**: message list, streaming Markdown, composer and tool/receipt cards all have to be built. Everything under "AI" in HeroUI's component list, including Markdown and CodeBlock, is Pro. | **Use.** It standardises focus, keyboard behaviour and overlays, which v7's acceptance tests check closely (`aria-expanded`, focus staying on the disclosure, sheet behaviour). |
| shadcn/ui (+ AI Elements patterns) | MIT (shadcn repo). AI Elements is now copy-in patterns in shadcn's docs with "no package to install". The old `vercel/ai-elements` repo shows NOASSERTION on GitHub and Apache-2.0 on npm, and it was due to be deprecated at the end of November 2026. | The team owns all the code, which suits a locked, fully custom look. It has a React Aria variant, so accessibility rests on the same base as HeroUI. AI Elements supplies the chat pieces HeroUI lacks (message scroller, prompt input, tool and confirmation patterns). | **Strongest alternative.** You give up upgrades and take on maintenance of copied code. Good to borrow *patterns* from even with HeroUI. |
| assistant-ui 0.15.40 | MIT | Strong chat primitives, but it brings its own thread runtime and state. The npm package also depends on `radix-ui`, `assistant-cloud` (a client for its hosted service) and `safe-content-frame`. That would duplicate the Pi session watch that the Bot DO already provides. | **No** for the shell. It would be a second source of truth for messages. |
| CopilotKit 1.92.1 | MIT | A full agent frontend and runtime: `@ag-ui/client`, `@a2ui/web_core`, `rxjs`, `lit`, `recharts`, and `@scarf/scarf` install analytics. It replaces too much of tinyBot and fights v7. | **No.** |
| OpenAI ChatKit | Apache-2.0 / MIT | Needs OpenAI-hosted sessions and a CDN script. | **No.** |
| Mantine 9.9.1 | MIT | A solid styled kit, but not Tailwind-based. Card Studio would still be custom. | Viable but has no advantage over HeroUI. |

On "agent-first": HeroUI's agent-first features in the free package are development aids for coding agents (MCP server, `llms.txt`, skills). The runtime agent UI (ChatMessage, ApprovalCard, PromptInput and so on) is Pro, sold as a one-time purchase with one year of updates and seat-based team plans. The Pro licensing page does not cover open-source redistribution. **Do not depend on Pro** in an open-source tinyBot. If Chen expected chat components "for free" from HeroUI, that expectation is wrong.

**How v7 fits:**
- **Per-bot colours:** possible, but the report's recipe is incomplete (see §5, finding 1).
- **Plus Jakarta Sans:** HeroUI sets no font family. I confirmed there are no font tokens in `@heroui/styles`. Set Tailwind v4 `--font-sans` and self-host the font. That works.
- **Flat surfaces:** set `--surface-shadow: none` (the default is a 1px ring plus a 2px shadow) and use `card--transparent` or `card--secondary`, which skip the shadow.
- **Pill actions:** already HeroUI's default.
- **Accent-filled selected card:** needs a custom `.bot-card` class, because no HeroUI Card variant is filled with the accent. HeroUI's default accent is blue (`oklch(… 253.83)`), so it must be replaced, as v7 excludes blue.

**Churn:** HeroUI v3 has shipped breaking changes inside minor and patch releases: `Text`→`Typography` in 3.0.5, and the Radio/Checkbox/Switch composition change in 3.2.0. Pin exact versions and add visual regression tests for the four accents at both viewports.

---

## Opus spike plan

**Order: spike 0 → spike 1 and spike 2 in parallel → spike 3.** About 9–12 working days in total.

**Spike 0: run state and the authoritative lane (2–3 days). Same as round 1, and still first.**
- Scope:
  - `PiHarness` in a Bot DO, watched over the existing WebSocket.
  - TaskCard, RunControls, stop receipt, MemoryReceipt, BlockedSend and ApprovalPrompt as fixed components.
  - Reload and replay, Pause at a tool boundary, and the `beforeTool` approval park.
- **Exit criteria:**
  - Reloading mid-run rehydrates the card.
  - Pause holds past the expected completion time.
  - Stop leaves only a stop receipt, with no later success.
  - The receipt appears only in the originating session (PRD conversation acceptance 3–5, session acceptance 4).

**Spike 1: HeroUI Card Studio shell (2–3 days).**
- Scope:
  - Vite, React 19, Tailwind v4 and HeroUI 3.2.9, pinned. Plus Jakarta Sans self-hosted.
  - Two bots: cards, session disclosure, icon row with +N, mobile bottom bar and sheet, Theme switching.
  - Build the per-bot scope **with the derived-token fix** (§5, finding 1).
  - A minimal chat surface: message list, sanitising Markdown and composer.
- **Exit criteria:**
  - PRD navigation acceptance 1–2 and session acceptance 1–3 pass.
  - Automated checks at 1440×900 and 390×844, for all four accents, show **no blue anywhere** in hover, focus or soft states.
  - Ink-on-accent text is ≥4.5:1 and icons ≥3:1.
  - Keyboard: focus stays on the disclosure, and `aria-expanded` and the accessible name change.
  - Gzip size of JS plus CSS is recorded.
  - If the team needs more than about 30% custom overrides of HeroUI component CSS, re-evaluate shadcn on its React Aria base.

**Spike 2: OpenUI reply path end to end (3–4 days).**
- Scope:
  - The library (§3.2) with the CI spec-drift check.
  - The tinyBot `preamble` prompt (§3.3).
  - The Pi section with a per-run snapshot.
  - The splitter, preview, DO verdict, fallback, storage and replay.
  - The action path with AST-derived label checks.
  - Stop in the middle of a stream.
  - `lang-core` running in `wrangler dev`.
- **Exit criteria:**
  - On one strong model: at least 95% valid over 40 prompts × 2 runs.
  - 100% of invalid or multi-fence or marker-bearing replies show prose or "Interactive view unavailable", never raw DSL.
  - Reload restores form state.
  - Tampered `REPLY_ACTION` requests (invented label, extra field, stale version, busy session, replayed `actionId`) are all rejected.
  - Measured: prompt tokens added per turn, time to first card, and DO CPU per parse.

**Spike 3: gating, security and supply chain (2–3 days).**
- Scope:
  - Run the same prompt set on each real connection: the AI Gateway default model (including `@cf/deepseek-ai/deepseek-v4.1-flash-1017` if that is the target), the ChatGPT legacy route, and one small custom model.
  - Compare tool-call accuracy against a baseline with the reply-UI section off.
  - Run the injection suite (§4, R11).
  - Audit the bundle and network.
- **Exit criteria:**
  - **Default-on** only for models at ≥95% validity with no statistically visible tool-call regression. Models below that stay opt-in or off.
  - Zero authoritative-looking controls or reserved labels reach an interactive state.
  - Zero reply clicks satisfy an Ask gate.
  - Zero third-party requests from the PWA in both production and dev modes.
  - The install log shows no lifecycle scripts run for `@openuidev/*`.
  - The production bundle contains no matches for `jsdelivr`, `posthog`, `cloudfront` or `thesys`.

---

<div class="appendix"></div>

# HeroUI (app shell) + Thesys OpenUI (in-reply interactive UI) for tinyBot

**Round 2 research report** · 15 December 2026
**Decision being assessed (Chen, 15 Dec 2026 23:47):** the bot app interface uses HeroUI (or a similar agent-first / friendly UI library and framework); content inside replies uses Thesys OpenUI, so the bot can flexibly show interactive UI inside reply content rather than changing the app interface. This report treats that split as decided and works out how to do it well.

**Inputs read:** `inputs/PRD.md`, `AGENTS-AND-MACHINES.md`, `BOT-COMPUTER-ICONS.md`, `BOT-SESSIONS.md`, `CHAT-PIN-AND-MACHINE-NOTES.md`, `MODEL-CONNECTIONS.md`, `NAVIGATION-BOTS-AND-SESSIONS.md`, `NOTES.md`; `RESEARCH-OPENUI-VS-AGUI.md`; `OPUS-OPINION.md`. The design v7 HTML is an architecture/decision document dated 10 Dec 2026, as round 1 found; the visual rules used here are the Direction 3 Card Studio rules in the PRD and addenda.

**Method and evidence labels.** Facts below come from official sites/docs, GitHub API/repositories, npm registry metadata and published package files, inspected on **15 December 2026 (UTC)**. Star counts and download counts are snapshots of that day. Where a statement is an inference or was not run, it is marked **[inference]** or **[not tested]**. No protected file was modified; only this file was created.

---

## 0. Verdict for Chen

The split is workable and is the right way to use OpenUI in tinyBot.

1. **HeroUI fits the shell as a component and theming base, not as a ready-made Card Studio.** It is an active, well-maintained React 19 + Tailwind CSS v4 + React Aria Components library with CSS-variable theming that can carry a different accent per bot card and per chat scope. It does **not** ship the sidebar, bot cards, session rows, computer-icon rows, pin placement, pairing flow or Settings screens described in the PRD. Its open-source package also has **no chat/agent components**; the AI chat components (ChatMessage, PromptInput, ApprovalCard, AgentProgress, Markdown, Tool cards, etc.) are commercial **HeroUI Pro** components and HeroUI Agents is a hosted beta. tinyBot must build the Card Studio shell itself from HeroUI primitives and tinyBot components. That is ordinary app work, not a blocker.
2. **OpenUI fits the reply-content layer only, under the authority rule.** It provides the language, parser, prompt generator, streaming renderer and action callback needed for model-composed content inside an assistant message while keeping tinyBot's own chat UI and WebSocket. Its own `AgentInterface` chat shell must not be used. Authoritative surfaces (Pause/Resume/Stop, Stop receipt, task/activity card, memory receipt with Undo/Restore, approvals, blocked-send notices, model status, task source label) are rendered by tinyBot components from Bot DO / Hub events and are **never** in the OpenUI library.
3. **The main engineering risks are not styling.** They are: (a) model validity — the vendor benchmark gives DeepSeek V4 Flash 85.8% structural validity, and Cloudflare's Pi example default model (`@cf/deepseek-ai/deepseek-v4.1-flash-1017`) is not in that benchmark; (b) keeping model output from spoofing authoritative controls; (c) OpenUI's telemetry/devtools/Gateway surfaces; and (d) injecting a generated system prompt into Pi's loop and validating output in the Bot DO. The design in §3–§5 addresses each.
4. **Recommended shape:**
   - HeroUI 3.2.9 open-source only (no Pro), Tailwind v4, React 19, tinyBot Card Studio components.
   - OpenUI **only** `@openuidev/lang-core` (prompt/parser on the server side) and `@openuidev/react-lang` (Renderer in the PWA), with a tiny tinyBot content library wrapping HeroUI primitives; no `react-ui`, no AgentInterface, no Gateway, no Autofix, no `toolProvider`, no `Query`/`Mutation`.
   - Inline mode as a **custom** rule: prose plus fenced `openui-lang` blocks, split by tinyBot; each reply is self-contained (the vendor's built-in inline-mode instructions assume a persistent editable UI and must be overridden — see §3.3).
   - Reply actions only produce a **user turn** through the Bot DO; they never call tools directly.
   - Per-connection/model capability gate in the Bot DO with automatic fallback to plain text.
5. **Do this in a spike before committing the architecture:** two to four days for the shell, three to four days for the OpenUI reply path (details in §7.3). Exit bars: ≥95% valid UI on any model enabled by default, 100% clean plain-text fallback, zero spoofable authoritative controls, zero third-party network from the reply renderer, and no measurable regression in tool calls.

---

## 1. HeroUI

### 1.1 Version, release status, licence, maturity

| Item | Verified value (15 Dec 2026) | Source |
| --- | --- | --- |
| Package | `@heroui/react` **3.2.9** (latest), published **8 Dec 2026**; `@heroui/styles` **3.2.9** | npm [13][14]; releases [5] |
| Dist-tags | `latest` 3.2.9; `rc` 3.0.0-rc.1; `alpha` 3.0.0-beta.2 (older tags remain) | npm [13] |
| v3 stable | **v3.0.0 released March 2026**; current 3.2.x line | v3 announcement [6] |
| Recent releases | 3.2.7 (28 Oct 2026, Sheet component), 3.2.8 (22 Nov 2026), 3.2.9 (8 Dec 2026) | release notes [5] |
| Licence | **Apache-2.0** for 3.2.9 packages and the `v3` branch `LICENSE`; GitHub API reports Apache-2.0. (An older MIT `LICENSE` is still visible on the `main` branch/v2 line; use the `v3` branch and published 3.x packages.) | npm [13][14]; `v3` LICENSE [15]; GitHub API [12] |
| Repository | `heroui-inc/heroui` (formerly NextUI), **31,436 stars**, 2,258 forks, created 22 Apr 2021, last push 15 Dec 2026, not archived | GitHub API [12]; site shows 31.4k [1] |
| Activity | Frequent patch releases through 2026, with new features sometimes added inside the 3.2.x line (e.g. Sheet in 3.2.7); v3 was a ground-up rewrite; breaking changes have appeared in patch releases (e.g. Text→Typography in 3.0.5, Radio/Checkbox/Switch composition in 3.2.0) | releases [5] |
| Downloads | Week ending 14 Dec 2026: `@heroui/react` 1,155,691; `@heroui/styles` 879,861 | npm downloads API [21] |
| Company / funding | NextUI Inc.; Y Combinator backed (per site); commercial HeroUI Pro and Hosted Agents alongside the open-source library | site [1]; Pro licensing [9] |

**Licence note.** The published 3.x packages declare `Apache-2.0`, and the default `v3` branch `LICENSE` is Apache License 2.0. The `main` branch still shows an MIT licence for the older line. For tinyBot, record Apache-2.0 for the version actually used and include NOTICE handling if required.

**Pro and Agents are separate commercial products.** HeroUI Pro is a paid product (perpetual access to purchased version plus a one-year updates window) [9]. HeroUI Agents is a hosted beta that turns tool results into "Agent UI components" inside an embed and describes itself as a declarative generative UI system [10]. Neither is needed for Chen's plan; OpenUI is the generative layer. Do not depend on Pro packages in an open-source tinyBot.

### 1.2 Stack

- **React 19+**, **Tailwind CSS v4** are required (quick start) [2].
- **React Aria Components** is the accessibility layer: v3 moved from React Aria hooks to React Aria Components and advertises keyboard navigation, focus management, screen readers and ARIA attributes built in [6]. Peer dependencies for 3.2.9: `react >=19`, `react-dom >=19`, `react-aria ^3.54.0`, `react-aria-components ^1.23.0`, `tailwindcss >=4.0.0`, `@internationalized/date ^3.12.4` [13].
- **No provider required** in v3; install `@heroui/styles` and `@heroui/react`, then `@import "tailwindcss"; @import "@heroui/styles";` [2]. Styling is CSS variables + BEM classes; component internals use a compound-component pattern [3][6].
- **Headless option:** remove `@heroui/styles` and behaviour/accessibility remain [6].
- **Package shape:** `sideEffects: false`; per-component subpath exports such as `@heroui/react/button`, `@heroui/react/card`, `@heroui/react/sheet`, plus granular `@heroui/styles/components/button.css` imports; selective CSS import is documented [5][6][13][14].
- **Scale:** 75+ web components in v3 (forms, dates, colour, overlays, collections, navigation, feedback, layout, data display, media). `@heroui/react` 3.2.9 unpacked is 2,610,501 bytes across 538 files; `@heroui/styles` is 1,061,974 bytes across 791 files (package size, not bundle size) [6][13][14].

**Relevant free components for the tinyBot shell:** Button, ButtonGroup, ToggleButton, ToggleButtonGroup, CloseButton, Toolbar, Form/Fieldset/Input/TextArea/TextField/Select/ComboBox/Autocomplete/Checkbox/RadioGroup/Switch/Slider/NumberField/SearchField/InputOTP, Card, Surface, Separator, ScrollShadow, Accordion, Disclosure, DisclosureGroup, Tabs, Dropdown, ListBox, Menu items, Popover, Modal, AlertDialog, Drawer, **Sheet** (swipeable overlay, snap points, nested sheets, bottom placement), Toast, Tooltip, Badge, Chip, Avatar, ProgressBar/ProgressCircle, Meter, Skeleton, Spinner, Table, Typography, Link, Tabs, Calendar/DatePicker, Colour components [7]. **No chat or agent components appear in the free list.**

### 1.3 Theming

- HeroUI uses **CSS variables**, Tailwind v4's `@theme`, OKLCH colour tokens, and BEM classes. Semantic variables: `--background`, `--foreground`, `--surface`, `--overlay`, `--muted`, `--accent`, `--accent-foreground`, `--success`, `--warning`, `--danger`, `--default`, `--border`, `--separator`, `--focus`, `--link`, `--radius`, `--surface-shadow`, `--field-*`, and calculated soft/hover variants [3][6].
- Themes are selected by `data-theme` (and `.light`/`.dark` class) on `<html>` or a subtree. A custom theme is declared as a selector block such as `[data-theme="ocean"] { --accent: ...; --radius: ...; ... }` and applied by a single `data-theme` attribute [3][6].
- **Scoped themes:** release 3.2.5 (8 Sep 2026) explicitly "fixes theme tokens in nested `data-theme` scopes and shadow DOM" [5]. That makes nested per-bot theme scopes a supported pattern.
- **Recommended per-bot application [inference from CSS inheritance, not runtime-tested here]:** do not build four complete HeroUI themes. Instead define tinyBot tokens (`--bot-accent`, `--bot-accent-ink`, `--bot-tint-1..3`) and, on each bot card/chat wrapper, set the HeroUI variables HeroUI components read inside that scope:
  ```css
  [data-bot="sunny"] {
    --bot-accent: #F6A35D;
    --bot-accent-ink: #1D2228;
    --accent: var(--bot-accent);
    --accent-foreground: var(--bot-accent-ink);
    --focus: var(--bot-accent-ink);
  }
  ```
  This is simpler than a full custom theme (the docs' ocean example re-declares the whole variable set). HeroUI's primary Button uses `--accent` and `--accent-foreground`, so a theme switch is a single attribute/style change. Caveat: on a **selected card that is itself filled with the accent**, a primary HeroUI Button inside it would be accent-on-accent; use ghost/secondary variants or custom classes there. Keep the `--bot-*` tokens separate from HeroUI's `--accent` when both the card fill and child controls need different treatments.
- **Theme Studio / Theme Builder** at heroui.com/themes can generate CSS variables; no runtime theme service is needed.
- **Per-component themes / BEM overrides:** `.button--primary`, `.card--default`, `.card--transparent`, `.card--secondary`, `.card--tertiary` etc. can be overridden in `@layer components` [3][4]; Card CSS shows `box-shadow: var(--surface-shadow)` and `border-radius: min(32px, var(--radius-3xl))`; Button base is `rounded-3xl`, 40px high (36px at md), with size and variant classes [16][17].

### 1.4 Can HeroUI express Direction 3, Card Studio (design v7)?

The visual specification is PRD L212–L229 and the three addenda, not the v7 HTML. Assessment:

| v7 requirement | HeroUI fit | How to do it / caveat |
| --- | --- | --- |
| Card Studio layout: rounded bot cards with subordinate session rows left of chat sheet; composer alone in footer | **Partial** | No open-source Sidebar/AppLayout; those are Pro components (`Sidebar`, `AppLayout` listed under Pro) and are generic, not Card Studio [7]. Build the layout with CSS grid/flex + HeroUI Card/Button/ScrollShadow. |
| One main colour per bot; four accents Mint Deep `#17A673`, Apricot `#F6A35D`, Citron `#C0D956`, Honey `#E8BE47`; new bot defaults Mint Deep | **Partial** | App state/token map; CSS variables per bot; HeroUI does not model bots. |
| Selected bot card fully filled with its accent, Ink `#1D2228` text; other cards white with own accent stamps; selected-card tints, white checked row, dashed `+N`, active/paused icon treatments, contrast ≥4.5:1 text / ≥3:1 icons | **Partial** | Custom `.bot-card` CSS and tinyBot components using tokens; HeroUI Card is a surface container and can be restyled, but its default variants are surface/default/secondary/tertiary, not accent-filled [17]. Set Ink as `--accent-foreground`; do not use HeroUI's default light text on accent. Add automated contrast checks for the four fills. |
| Chat, composer, activity panel, logo and itinerary illustration follow active bot | **Partial** | Wrap chat in the active bot's scoped variables; custom components (including OpenUI components in the reply) read them. Logo is custom SVG. |
| Plus Jakarta Sans | **Partial / app** | HeroUI ships no webfont; its Typography CSS sets weights/sizes but not font family, so body font comes from Tailwind's font token [20]. Set Tailwind v4 `--font-sans: "Plus Jakarta Sans", ...` and self-host the bundled font (prototype already carries its OFL licence). **[inference; verify rendered font in spike]** |
| Flat surfaces | **Partial** | Set `--surface-shadow: none` and/or a 1px ring token; override Card/Button shadows via BEM classes or className. HeroUI defaults include a subtle surface shadow token [3][17]. |
| Pill actions | **Supported / app** | Button base is already `rounded-3xl`; variants and sizes exist [8][16]. |
| Mobile: bottom bar Chat/Computers/Model/Memory; Bots and sessions as bottom sheet; dialog on desktop; no horizontal scroll at 390×844 | **Partial** | HeroUI Sheet (swipeable overlay, partial positions, nested sheets; 3.2.9 adds iOS keyboard handling), Drawer, Modal, AlertDialog, Tabs, Button are usable primitives [5][7]. The bottom bar, 800px breakpoint, sheet contents and state are tinyBot. |
| Selected card/session keyboard behaviour: focus stays on disclosure, `aria-expanded` and accessible name change; `aria-current="true"` on checked row; icon accessible names include computer and bot; button names such as "Unpin `<computer>` for `<bot>`" | **Partial** | React Aria Components gives behaviour for HeroUI primitives (Button, Disclosure, ListBox, Modal, Sheet) [6]. Custom controls and names are tinyBot's responsibility; React Aria does not infer "Show all sessions for Sunny". |
| Identity: flat lowercase "b" logo, "tiny" + bold "Bot", tagline | **Not (custom)** | No identity assets in HeroUI; draw in SVG/CSS. |
| No pink/blue/Cash Green | **App** | Token palette only; HeroUI's default theme is blue-accented, so replace the accent tokens for tinyBot's theme. |

**Conclusion:** HeroUI is a good **implementation substrate** for the shell (accessible behaviours, theming, responsive overlays, form controls) but roughly all Card Studio layout and visual rules remain tinyBot code. Adopting it does not save the bot-card/session/pin/access work; it standardises the primitives and tokens under it.

### 1.5 PWA and mobile fit

- HeroUI is a client-side React library; it has no PWA runtime. The manifest, service worker, offline shell, install prompt, caching and viewport handling are tinyBot's [inference from library scope]. It fits a Vite + React 19 SPA served by Workers static assets.
- Mobile-ready primitives: Sheet/Drawer bottom placements, swipe/snap points, nested sheets, iOS keyboard avoidance for Sheet fields in 3.2.9, overlay z-index stacking, Tooltip/Dropdown touch fixes [5]. The 800px breakpoint and bottom tab bar are app CSS.
- Bundle cost matters on phones. Measured here with esbuild 0.25.x (production `NODE_ENV`, minified ESM, React+ReactDOM included, CSS not included) **[our measurement, not vendor-published]**:
  - React 19 + ReactDOM + `createRoot`: 222,754 bytes raw / 69,060 gzip.
  - Plus `Button`: +89,114 raw / +31,899 gzip.
  - Plus `Button` + `Card`: +91,586 raw / +32,484 gzip.
  - Fourteen components (Button, Card, Sheet, Modal, Tabs, ListBox, Select, Switch, Toast, Tooltip, Popover, Dropdown, Typography, ScrollShadow) + ReactDOM: 573,726 raw / 178,398 gzip (+350,972 raw / +109,338 gzip over ReactDOM).
  - Package metadata supports tree-shaking (`sideEffects: false`, subpath exports); CSS can be imported per component [6][13][14]. Code-split the chat/OpenUI route if needed.

### 1.6 Accessibility

- v3 uses React Aria Components for keyboard navigation, focus management, screen readers and ARIA [6]; overlay/form components inherit that. The team credits React Aria as the accessibility layer they could not build as well themselves [6].
- HeroUI's own vibrant-palette toggle warns that saturation can fail WCAG contrast [3]. tinyBot's Ink-on-accent palette must be tested, not assumed, and every custom Card Studio control needs its own ARIA contract (PRD L243, L255; BCI L10/L20/L61).

### 1.7 "Agent-first"/AI features

- **Open-source library:** AI-assistive **development** tooling only — MCP server, agent skills, `llms.txt`, Markdown docs for coding agents [5][6]. These help coding agents write HeroUI code; they are not runtime chat UI.
- **HeroUI Pro (paid):** a full set of AI chat components — ChatConversation, ChatMessage, ChatMessageActions, ChatListView, ChatTool, PromptInput, PromptSuggestion, ModelSelector, Reasoning, ChainOfThought, ApprovalCard, AgentProgress, Markdown, CodeBlock, etc. [7]. Not open source; licence is a paid one-time purchase with updates window [9]. Do not use in open-source tinyBot unless Chen accepts a commercial dependency.
- **HeroUI Agents (beta, hosted):** "an embeddable agent ... replies with generative UI", declarative Agent UI components, hosted runtime [1][10]. This overlaps OpenUI's role. Chen chose OpenUI; HeroUI Agents is not needed and would add a hosted dependency.
- **Maturity:** v3 stable since March 2026, frequent releases, high download volume, active repo; still young enough that minor releases have contained breaking changes (see §1.1). Pin exact versions and keep visual regression tests.

---

## 2. Similar libraries / frameworks compared

All figures captured 15 Dec 2026 from GitHub API and npm registry unless noted. "Fit with locked design v7" is an assessment, not a vendor claim.

| Candidate | Layer | Licence | Stars (15 Dec) | Stack (latest verified) | Theming / styling | Chat / agent components | Accessibility | Maturity | Fit with v7 shell |
| --- | --- | --- | ---: | --- | --- | --- | --- | --- | --- |
| **HeroUI** (`heroui-inc/heroui`) [1][6][13] | Styled React component library + theme tokens + CSS | Apache-2.0 (3.x) | 31,436 | `@heroui/react` 3.2.9 (8 Dec); React 19, Tailwind v4, React Aria Components 1.23, `@heroui/styles` 3.2.9 | CSS variables, `data-theme` scopes, BEM, Tailwind; granular CSS | **None in OSS**; AI chat components in paid Pro; hosted Agents beta | React Aria Components [6] | High; active; occasional breaking changes | **Good substrate; shell still custom** |
| **shadcn/ui + AI Elements** [22][23][26] | Copy-in component source + registry; AI patterns are compositions of shadcn components | MIT (shadcn); legacy `ai-elements` npm 1.9.1 is Apache-2.0 | 130,673 (shadcn-ui/ui); 2,551 (vercel/ai-elements, deprecated) | shadcn CLI 4.24.1 (4 Dec); docs expose **base / radix / aria** variants; AI Elements now docs patterns, no package [23][24] | CSS variables/Tailwind; you own the code | AI Elements patterns: Chat, Message, Message Scroller, Tool, Task, Plan, Reasoning, Confirmation, Prompt Input, Sources, Trace, etc. [23] | Depends on chosen base (Base UI, Radix, React Aria) and app | Very high; AI Elements moved from Vercel to shadcn; legacy project deprecated end Nov 2026 [25][26] | **High for full control**, but no bot/session shell; maintenance burden of copied code; not a "library" with versioned runtime |
| **assistant-ui** [27] | React chat runtime + composable primitives; optional shadcn-style theme | MIT | 13,651 | `@assistant-ui/react` 0.15.40 (10 Dec); CLI copies Base UI (default) or Radix UI flavour [27] | Primitives + Tailwind/CSS; CLI copies styled components; custom runtime | Strong: Thread, Message, Composer, ThreadList, ActionBar; streaming, attachments, markdown; generative UI for tool calls/JSON, inline human approvals [27] | README claims built-in accessibility; not independently audited here | High and active; 0.x versioning | **Good chat-primitive base**, but brings its own thread runtime/state; OpenUI has an `@openuidev/assistant-ui` integration; would compete with HeroUI for the chat surface |
| **CopilotKit** [28] | Full-stack agent frontend + runtime (AG-UI, A2UI) | MIT | 39,289 | `@copilotkit/react-ui` 1.92.1, `react-core` 1.92.1 (13 Dec) | Own styled UI (Headless UI dependency); `react-ui` styles; customizable | Chat, generative UI, shared state, human-in-the-loop; Channels for Slack/Teams [28] | Not independently audited | High; production-oriented | **Low–medium** for locked v7: brings its own chat/runtime patterns; heavy; not chosen. Note `@scarf/scarf` (install analytics) is a dependency of `react-core` — review before any use |
| **Thesys OpenUI** (`thesysdev/openui`) — renderer/language [30][31][32] | OpenUI Lang + parser + prompt generator + React renderer + optional chat SDK | MIT | 23,871 | `lang-core` 1.3.0, `react-lang` 1.3.0 (7 Dec); `react-ui` 0.20.6 (15 Dec); React/Vue/Svelte/Angular/SwiftUI/Compose surfaces [31][32] | Bring your own components; custom libraries via Zod; built-in library optional; CSS imports if used | `AgentInterface` provides a complete chat SDK; renderer also integrates with assistant-ui/CopilotKit/custom chat [30] | Component-dependent (your React components) | Active; 1.x core; react-ui 0.x | **Best fit for reply content**; AgentInterface is the wrong shell for v7 |
| **Thesys OpenUI Cloud (formerly C1 API)** [29][49] | Commercial hosted generative-UI API/infrastructure | Commercial (Thesys terms) | n/a | OpenUI Cloud; Gateway, Autofix, observability, custom design systems [29][49] | Hosted; can use your design system | Hosted generation, validation, correction, fallbacks | n/a | Commercial | **Not used**: data boundary conflict; Gateway/Autofix excluded by brief. Legacy `@thesysai/genui-sdk` 0.10.3 (1 Jul 2026) has a custom "see LICENSE.md" licence [35] |
| **Radix Primitives** [36] | Headless React primitives | MIT | 19,798 | `@radix-ui/react-dialog` 1.3.4 (7 Dec) | None (bring CSS) | None | High (focus on accessibility) | Very high | Building blocks only; HeroUI already wraps accessibility; more work than HeroUI |
| **Base UI** (`mui/base-ui`) [37] | Headless React primitives | MIT | 11,650 | `@base-ui/react` 1.9.0 (9 Oct) | None | None | High | Active, younger | Same as Radix; also a shadcn/assistant-ui base |
| **Ark UI** (`chakra-ui/ark`) [38] | Headless multi-framework primitives (Zag.js) | MIT | 5,514 | `@ark-ui/react` 5.40.3 (10 Dec) | None | None | High (states WCAG-compliant) | High | Building blocks only; not agent-specific |
| **React Aria / React Aria Components** (Adobe) [39] | Headless accessible React behaviour (+ styled React Spectrum) | Apache-2.0 | 16,139 (adobe/react-spectrum repo) | `react-aria` 3.54.0, `react-aria-components` 1.23.0 (2 Dec) | Unstyled behaviour; Spectrum for styled | None | Best-in-class focus | Very high | HeroUI already depends on it; no need for a second layer |
| **Mantine** [40] | Full styled React component library | MIT | 32,118 | `@mantine/core` 9.9.1 (10 Dec), 100+ components | CSS variables + CSS modules; Mantine theme object | No first-party agent chat suite found in README/packages; community `mantine-chat-ui` exists (0.1.2, 13 Dec) | Good, documented | Very high | Possible shell alternative, but less Tailwind/agent-oriented; Card Studio still custom |
| **OpenAI ChatKit** [41] | Drop-in chat UI framework (web component/React bindings, hosted sessions) | Apache-2.0 (repo); npm `@openai/chatkit-react` MIT | 1,972 | `@openai/chatkit-react` 1.6.1 (31 Jul 2026) | Themes/limited customization; requires OpenAI-hosted session token and CDN script [41] | Chat shell, streaming, tools, widgets, threads | Proprietary widget | Slowing (last push Jul 2026) | **Not fit**: requires OpenAI-hosted sessions and external CDN; conflicts with owner-hosted connections and no-third-party stance |
| **Tambo** (noted, not evaluated) [42] | Generative UI SDK for React | MIT | 11,232 | Repository active Dec 2026 | — | Not assessed in this round | — | Active | Alternative generative-UI layer; Chen chose OpenUI; not assessed further |

**Reading of the table.** Only HeroUI and shadcn/ui + AI Elements are shell candidates that keep the locked v7 look under tinyBot's control; HeroUI is the chosen one and remains reasonable. assistant-ui and CopilotKit are chat/agent **runtime** stacks that would replace more of tinyBot than Chen wants. OpenUI is the only one of these that is specifically a model-authored UI language with a renderer you can put in your own message bubble. React Aria/Radix/Base UI/Ark UI are lower layers; Mantine is a different styled kit; ChatKit is tied to OpenAI's hosted sessions.

---

## 3. How the two layers meet: architecture

### 3.1 The three lanes

| Lane | What renders | Source of truth | Where rendered |
| --- | --- | --- | --- |
| **A. App shell** | Sidebar/cards, sessions, computer icons, Computers, pins, notes, pairing, Settings, Theme, composer frame, bottom bar/sheet, logo | Worker/Hub/Bot DO state via app store; user actions | HeroUI primitives + tinyBot Card Studio components |
| **B. Authoritative in-chat controls and receipts** | Task/activity card (machines, step count, app, seat), Pause/Resume/Stop, stop receipt, memory receipt (Undo/Restore), approval prompt, blocked-send notice (`Nothing ran`, `Open Model`), model status/recovery, task source label, delegation indicator, shared-work marks | Bot DO run state, Hub broker/approvals, Hub memory, selected connection status | Fixed tinyBot React components, subscribed to Bot DO/Hub events; never OpenUI |
| **C. Reply content** | Reply prose; itinerary illustration; model-composed content cards/forms/tables/seat pickers; suggested reply buttons | Model output (untrusted content), rendered with the tinyBot OpenUI content library | OpenUI `Renderer` inside the assistant message bubble, themed by the active bot |

This matches Opus's authority rule (finding 3 and amendment 2) and keeps the decision: the model composes content; tinyBot owns truth and controls.

### 3.2 Can OpenUI components be built from HeroUI components?

**Yes.** `defineComponent({ name, description, props: z.object(...), component: ({props, renderNode}) => ... })` accepts any React component renderer; `createLibrary({ root, components, functions, actions, componentGroups })` assembles the vocabulary [45]. HeroUI components are ordinary React components [2][8]. The renderer receives a React node and can return `<Button>` from `@heroui/react`; OpenUI's own interactive hooks (`useTriggerAction`, `useStateField`) work inside that renderer [46][47]. A tinyBot content library can therefore look exactly like the shell:

```tsx
import { Button, Card, Typography } from "@heroui/react";
import { defineComponent, createLibrary, useTriggerAction } from "@openuidev/react-lang";
import { z } from "zod/v4";

const ReplyCard = defineComponent({
  name: "ReplyCard",
  description: "A flat content card inside an assistant reply (no run controls).",
  props: z.object({ title: z.string(), children: z.array(z.string()) }),
  component: ({ props, renderNode }) => (
    <Card className="reply-card" variant="default">
      <Card.Header><Card.Title>{props.title}</Card.Title></Card.Header>
      <Card.Content>{renderNode(props.children)}</Card.Content>
    </Card>
  ),
});

const ChoiceButton = defineComponent({
  name: "ChoiceButton",
  description: "A suggested reply action that sends its label back as the user's next message.",
  props: z.object({ label: z.string() }),
  component: ({ props }) => {
    const triggerAction = useTriggerAction();
    return (
      <Button variant="secondary" size="sm" onPress={() => triggerAction(props.label)}>
        {props.label}
      </Button>
    );
  },
});

export const replyLibrary = createLibrary({
  root: "ReplyStack",
  components: [ReplyStack, ReplyCard, TextBlock, ChoiceButton, Itinerary, OptionSelect, ComparisonTable],
});
```

Points from the docs:
- `props` is a Zod object; **key order is positional argument order**, required props first, optional last [45].
- `action()` props are optional and make the model choose an action; tinyBot should **not** give the model `action()` props (see §5). `useTriggerAction(label)` emits a built-in `continue_conversation` action; `useStateField`/`reactive()` support form fields [46][47].
- `componentGroups` + `notes` shape the generated prompt; keep the library small (fewer components, flatter schemas, examples) for reliability [45].
- The docs' Shadcn example (round 1 [14]) confirms a non-OpenUI design system can back the library; there is nothing HeroUI-specific that would block this. **[not runtime-tested with HeroUI in this round]**

**Build split.** The server needs only a serialised library spec, not React components: `npx @openuidev/cli@latest generate src/lib/openui.tsx --spec --out src/lib/openui.spec.json`; the docs say "The backend doesn't need the React components, only a description of them" [53]. Recommended repository layout:

- `packages/reply-ui/schema.ts` — pure TypeScript/Zod schemas + names/descriptions (no React), usable from CLI/Node at build time.
- `packages/reply-ui/components.tsx` — `defineComponent` wrappers around HeroUI components, reading tinyBot CSS variables; imported only by the PWA.
- `packages/reply-ui/library.tsx` — `createLibrary` (client).
- Build artifacts: `reply-ui.spec.json`, `reply-ui.prompt.txt`, `REPLY_UI_LIBRARY_VERSION`.
- Server (Bot DO) imports `reply-ui.spec.json` and `@openuidev/lang-core`; never imports React/HeroUI.

### 3.3 Streaming OpenUI Lang into tinyBot's chat over the existing WebSocket

OpenUI does not prescribe a transport; "anything that can stream text can drive OpenUI's renderer" (round 1 [13]) and the custom-chat-UI guide keeps the existing message list/composer/transport and replaces only the assistant message with `<Renderer response={content} library={library} isStreaming={...} />` [48]. Fit with tinyBot:

1. **Prompt injection.** `PiHarness` accepts extensions with `sections`; each section's `render()` "runs before each model request" and can change per request [56]. Install a tinyBot `replyUi` extension whose section renders the generated OpenUI instructions when the Bot DO's capability gate for the current connection/model is on, and renders nothing (or only the plain-text instruction) when off. This is the clean integration point; no Pi core change is needed. **[Design based on Cloudflare docs; not tested with tinyBot's Bot DO yet.]**
2. **Stream.** Pi's `session.watch()` exposes the newest transcript entries and live state, including the streaming answer in `pi.live`; the docs describe sending `watch.value` once and then applying each change over a socket [55]. Bot DO forwards assistant text deltas as the existing versioned event stream (recommended: AG-UI-shaped `TEXT_MESSAGE_CONTENT` as in Opus amendment 1, with tinyBot custom events). No change to Worker→DO WebSocket transport.
3. **Accumulate and split (PWA).** The PWA accumulates raw assistant text per message. A shared `splitReplyText()` splits on triple-backtick fences labelled `openui-lang` (the fence name used by `inlineModeSection()` in `lang-core`: ` ```openui-lang `) [our inspection of lang-core 1.3.0]. Text segments render as normal assistant markdown/text; fenced segments are passed to `<Renderer>` (either the fence body or the fenced block; `stripFences` exists in lang-core and the docs say the parser extracts code from fences automatically [47][52]).
4. **Why a splitter is needed.** The docs' statement "Text outside fences is shown as chat" describes the intended inline-mode behaviour, but `<Renderer>` is documented to take the OpenUI Lang `response`; the message-protocol example stores content and the chat layer shows prose [46][51]. Our reading of `@openuidev/react-lang@1.3.0` found the Renderer parses a program and does not itself render surrounding prose as chat. So tinyBot's message component, not the Renderer, should render prose and pass UI blocks to `<Renderer>`. **[Static inspection; verify in spike.]**
5. **Streaming state.** `Renderer` accepts a partial `response` with `isStreaming`; parser re-runs as chunks arrive, forward references resolve when statements arrive, unresolved references/invalid components are dropped from arrays [46]. While streaming, render the reply UI as a **non-interactive preview** (buttons disabled, fields read-only) until the Bot DO marks the message complete and valid. This prevents clicking half-formed forms.
6. **Completion validation in Bot DO.** At end of turn, Bot DO runs `parse`/`createStreamingParser` from `@openuidev/lang-core` over each fenced block, records a verdict (`valid`, `invalid`, `no-ui`, `gate-off`) and the error codes (`no-root`, `parse-failed`, `unknown-component`, `missing-required`, `type-mismatch`, `excess-args`, `unknown-function`, `inline-reserved`, etc. [46]), and broadcasts a `REPLY_UI_VERDICT` event with the final segmented content. The PWA uses the verdict as authoritative: valid UI becomes interactive; invalid UI falls back (§3.5).
7. **Persistence and replay.** Store the raw assistant text (and/or segments), the verdict, library version, and any form state in Bot DO SQLite with the message, so session switching/reload rehydrates. OpenUI provides `buildMessage({content, context, attributes, end})` / `parseMessage()` to store response text + form state + attributes such as `{library: "tinybot-reply@1.0.0"}`; the Renderer accepts a stored message and `initialState` restores fields [51]. If tinyBot uses this format, it must strip markers before returning history to the model with `parseMessage` [51]. Alternatively store segments/raw text and form state in separate DO columns; both work. Use the library-version attribute (or a column) so old messages can be re-validated or shown as text after a library upgrade.
8. **Where prompt/parsing run.** See §3.7.

### 3.4 How reply actions flow back to the Bot DO safely

OpenUI actions are renderer callbacks, not tool calls: a Button/choice calls `triggerAction`; the Renderer turns it into an `ActionEvent` passed to `onAction` with `type`, `params`, `humanFriendlyMessage`, `formState`, `formName` [47]. Built-ins are `continue_conversation` and `open_url`; `@Run`, `@Set`, `@Reset` are executed inside the Renderer only when the library/prompt enables Queries/Mutations/bindings [47]. tinyBot should use **only the `continue_conversation` path** and turn it into a normal user turn:

1. The reply component calls `triggerAction(label)` (no model-chosen `action()` prop). The Renderer emits `{type:"continue_conversation", humanFriendlyMessage: label, formState?}`.
2. The PWA's message component `onAction` accepts **only** `continue_conversation`. It ignores/rejects `open_url` and any custom action type. It does not call tools, does not use `toolProvider`, does not fetch.
3. The PWA generates an `actionId` (UUID) and sends over the existing authenticated WebSocket to the Bot DO:
   `{type:"REPLY_ACTION", sessionId, messageId, actionId, label, formState}`.
4. The **Bot DO** validates, before anything happens:
   - authenticated connection is allowed to use this bot/session (as for any WebSocket message);
   - `messageId` is an assistant message of that session/bot and its stored verdict is `valid` and gate was on for that turn;
   - the message's library version is current and the action is allowed for that message;
   - `label` and `formState` are bounded strings/simple JSON (size/length/depth limits), with no control characters;
   - session state permits a new user turn: normally **idle**; if a run is active, reject with a typed error (or apply a documented queue/steer policy — do not silently start work); reject after Stop for that run; rate-limit per session/bot;
   - de-duplicate `actionId` (idempotency) for a short window.
5. On success the DO turns it into the **same path as a user message**: format the input as user-authored content, e.g. `User clicked: <label>` plus `Form values: <JSON>` (as OpenUI's custom-chat guide does [48]), and submit it to the session with `harness.submit(prompt, {entry: {kind:"app.reply_action", data:{messageId, actionId, label}}})` [55]. The model then decides whether to call tools; all tool calls go through the existing Hub broker with Off/Ask/Allow and local checks. The DO returns `REPLY_ACTION_ACCEPTED` or `REPLY_ACTION_REJECTED`.
6. The chat UI displays the resulting user turn from the DO's event, not from local state inside the OpenUI component. The OpenUI component may show a pending/disabled state while waiting; only the DO event makes it real.
7. Form state can be saved via `onStateUpdate` for reload persistence [47][51]; it is treated as untrusted data and is never executed.

Consequences: a model-composed button can never call a tool, change a pin, approve a tool, or pause/stop a run directly. At most it proposes a user message; the Bot DO/Hub remain the sole dispatcher and policy point.

### 3.5 Fallback and error handling

| Situation | Behaviour |
| --- | --- |
| Model answers with plain text only | Render markdown/text as usual; no Renderer. `inlineMode` permits text-only answers [47]. |
| Model emits a fenced `openui-lang` block | Split; render text around it; pass block to `<Renderer>`. |
| Block still streaming / partial | Renderer shows progressive UI as a non-interactive preview; no actions accepted until final verdict [46]. |
| Block parses with warnings (`excess-args`, `no-root` fallback) | Parser may render what it can; DO records warnings; UI enabled only if final verdict meets the rule (recommended: no root → invalid; warnings recorded). |
| Block invalid at end of turn (`no-root`, `parse-failed`, `unknown-component`, `type-mismatch`, etc.) | DO verdict `invalid`; PWA shows the prose outside the fence, hides the UI block, and shows a small neutral line such as "Interactive view unavailable." If there is no prose at all, show that line with a **Retry** (explicit resend) — not raw DSL. See open question Q4 on a single server-side text-only retry. |
| Stop pressed mid-stream | DO aborts; marks the run stopped; freezes the message; any partial reply UI is dimmed/labelled interrupted and all actions refused; the authoritative stop receipt comes from the DO; no later success content or authoritative message for that run is displayed (PRD L98, L136). |
| Blocked send (no/expired connection etc.) | No model call runs; DO/app renders the blocked-send notice with `Nothing ran` / `Open Model` and exact copy from MODEL-CONNECTIONS.md L61–L72; OpenUI is not involved. |
| Renderer throws (`render-error`) or error boundary | Message-level error boundary falls back to the plain prose/notice; an error is recorded in DO-level metrics only (no content to third parties). `onError` also receives structured errors [46]. |
| Library version changed after the message was stored | Re-validate raw text against the current library at render time; if invalid, fall back to text; or keep versioned library bundles. Never enable actions for a stale library version. |
| Model emits `Query`/`Mutation`/unknown action despite prompt | Library has no query tools, `toolCalls:false`; server AST check rejects programs containing Query/Mutation/custom actions; client ignores anything other than `continue_conversation`; no `toolProvider` is passed [46][47][49]. |

### 3.6 Model gating per connection/model

The vendor benchmark (31 models, 46 briefs × 4 generations, scored with parser `lang-core 0.2.16`) gives structural validity of **85.8% for DeepSeek V4 Flash**, 84.2% for DeepSeek V4 Pro, 83.7% for GPT-5.6 Luna, 78.8% for Qwen3.8 27B/Gemini 3.6 Flash, 46.7% for Gemma 4 31B, down to 3.3% for LFM 2.5 2.6B; frontier models are 96–99.5% [54]. Caveats: vendor-run, older parser, and the most relevant Cloudflare Pi example default — `@cf/deepseek-ai/deepseek-v4.1-flash-1017` — is **not in the table** [55]. So benchmark names are a starting hint, not a gate.

Recommended gate:

- **Capability record per connection + model**, stored in Hub/DO, e.g. `{connectionId, kind: gateway|chatgpt|custom, modelId, replyUi: "auto"|"on"|"off", state: "active"|"suspended", evidence:{turns, valid, consecutiveFailures, lastErrorAt}, testedLibraryVersion}`.
- **Default `off`** for: custom OpenAI-compatible endpoints (model IDs are self-declared and untrusted), unknown models, models below the allowlist threshold, and any model without a passing tinyBot canary run. **`auto`** for models on a tinyBot-verified allowlist (not shipped until measured). **`on`** only by explicit owner opt-in with a warning that interactive replies may fail and fall back.
- **Decide in the Bot DO, not the browser**, before the turn. If on, the Pi `replyUi` prompt section renders the OpenUI instructions; if off, it renders nothing (plain chat). The browser receives `replyUiEnabled` only as metadata.
- **Circuit breaker:** count UI-bearing turns per capability record. If two consecutive UI turns are invalid, or rolling validity over the last 20 UI turns is below a threshold (suggest 90–95%), set `state:"suspended"` for that connection/model and show in Settings → Model: "Interactive replies paused for this model. Plain text will be used." Allow an explicit "Test interactive replies" canary (a few fixed prompts) or manual re-enable. **Never switch the connection automatically** (PRD L162; MC L47); the gate only changes reply format.
- **Do not trust model names on custom endpoints.** Gate by the connection + a canary test, not by string matching.
- **Per-bot vs per-connection:** connection/model capability is account-wide; the owner may also disable interactive replies for a bot (useful for privacy/cost). Changing a bot's selected connection changes which capability applies on its next turn.
- **Why not enable on DeepSeek V4 Flash by default:** 85.8% means roughly 1 in 7 UI turns fail before fallback. With a solid fallback that is tolerable for an opt-in; for default-on, the spike should require ≥95% (Q2 in Opus's review). Treat 85.8% as the reason to build the fallback and test the actual model, not as a reason to skip the feature.

### 3.7 Where prompt generation and parsing run; Workers compatibility

| Step | Where | Why / status |
| --- | --- | --- |
| Define library schemas (Zod) | Shared TS module (`schema.ts`) | No React; usable at build time and by tooling |
| Wrap HeroUI components in `defineComponent` | PWA bundle (`components.tsx`) | React/HeroUI are browser-side; never imported by Worker |
| Generate library spec JSON | Build/CI (Node) using `@openuidev/cli ... --spec` [53] | Committed artifact; regenerate on library change; version stamped |
| Generate system prompt | **Build time** with `generateSystemPrompt({library: spec, promptOptions})` from `@openuidev/lang-core` into a text artifact; optionally regenerate in Bot DO if options become per-request | Docs: `lang-core` "has no React dependency, so it works in any Node, Edge, or serverless backend" [49]. Static prompt = no per-turn CPU and easy diff/test. Add custom `additionalRules` for tinyBot (see below). |
| Inject prompt | Bot DO / Pi `replyUi` extension `sections[].render()` per request [56] | Renders prompt only when capability gate on; per-request logic supported by Pi docs |
| Validate / parse final reply | Bot DO with `parse`/`createStreamingParser` from `lang-core` | Dependency-free core, ESM with `import`/`require`, ESM `.mjs` entries; round 1 found no Node built-in imports in runtime entries [32]; Workers compatible. [not workerd-tested by us] |
| Split fences, final verdict, segments | Bot DO (shared pure function) | Same algorithm shared with PWA; verdict stored with message |
| Render UI progressively | Browser: `@openuidev/react-lang` Renderer + HeroUI components | React/DOM package; belongs in PWA [34] |
| Form state / message persistence | Browser `onStateUpdate`; stored in Bot DO SQLite | OpenUI `buildMessage`/`parseMessage` optional [51] |
| Action validation and user turn | Bot DO | §3.4 |

**Workers notes:**
- `@openuidev/lang-core@1.3.0`: MIT, no runtime dependencies, peer `zod ^3.25 || ^4`, optional peer `@modelcontextprotocol/sdk >=1.0.0`; exports `generateSystemPrompt`, `parse`, `createStreamingParser`, `buildMessage`, `parseMessage`, etc. [32][our unpkg inspection]. Round 1 confirmed no Node built-ins in runtime entries; still add a `wrangler dev` import/render smoke test in the spike.
- `@openuidev/react-lang@1.3.0` depends on `@openuidev/devtools ^0.3.2`, `@openuidev/observability ^0.0.4`, and `lang-core ^1.3.0` [32]. It is a browser package; do not import it in the Worker. Production bundling must replace `process.env.NODE_ENV`, or the devtools block will reference bare `process.env` (round 1 finding 6; confirmed in 1.3.0 source [34]).
- **Inline-mode prompt caution:** the generated inline-mode instructions say the model can output only changed/new statements when the user asks for changes, and "the existing dashboard stays unchanged" [our inspection of `lang-core@1.3.0` `inlineModeSection()`]. That assumes a persistent editable surface (AgentInterface's model), not tinyBot's independent chat replies. Add `additionalRules` (or a custom preamble/rule set) such as: "Each reply is self-contained; always emit a complete program with a root statement inside the fence and never assume UI from an earlier reply persists." Consider a tinyBot-owned prompt wrapper instead of relying solely on the stock inline section.
- Prompt token cost: the library spec plus rules is added to every turn where the gate is on. Keep the library small (target ~6–8 components) and measure prompt tokens in the spike; report cost per turn.

---

## 4. Authority and security design rules (Opus's rule, made concrete)

These are the rules to write into the PRD and enforce in code/tests. "Model content" means anything derived from model output; "authoritative" means truth from the Bot DO, Hub or app state.

**R1 — Three lanes, separate DOM slots.** Shell (§3.1 A), authoritative in-chat (§3.1 B) and reply content (§3.1 C) are distinct components and DOM regions. Authoritative run controls and receipts render in the run/activity bar or receipt slots **outside** the OpenUI Renderer subtree; they are never passed as props into a model-authored component and never depend on OpenUI state. The model cannot draw them because they are not in the library.

**R2 — Content-only OpenUI library.** The library contains only content components (layout, text, cards, tables, comparison, illustration, option pickers, forms, suggested-reply buttons). It has no components or actions named or shaped as Approve/Deny, Pause/Resume/Stop, Undo/Restore, Open Model, Reconnect, Replace/Remove key, Pair, Allow, Manage access, Pin, or run status. No authority icons (lock/shield/status dot/check receipt) are registered in the library.

**R3 — Prompt flags and AST checks.** Generate the prompt with `toolCalls:false`, `bindings:false`, `editMode:false`, `inlineMode:true`, no `tools`, and no custom functions/actions beyond none. Omit `toolProvider` entirely from `<Renderer>` (never pass a map or MCP client) [46]. The Bot DO checks the parsed program (walk AST or reject `inline-reserved`/`unknown-function`) and treats any `Query`/`Mutation`/unknown action as invalid, even though the prompt omits them. The PWA `onAction` accepts only `continue_conversation`; `open_url` and all other event types are rejected. Do not register any Link/OpenUrl component in the first version.

**R4 — Reply actions are only user-turn proposals.** A click becomes a `REPLY_ACTION` message to the Bot DO; the DO validates ownership, message verdict, library version, run state, size/rate limits and idempotency, then submits a normal user turn through Pi with `entry.kind` set (see §3.4). There is no browser-side path from reply UI to tools, MCP, Hub, approvals, pins or shell state.

**R5 — Run-state gating on interactions.** Reply UI is non-interactive while streaming/until the DO verdict is valid, while the session is busy/stopped as defined by policy, and after Stop. The DO enforces this regardless of what the UI shows. Pressing Stop freezes the message; any later model deltas for that run are not shown as a success, and the authoritative stop receipt is the only stop outcome.

**R6 — Visual distinction that cannot be mistaken for controls.** Reply UI lives inside the assistant message bubble on the flat paper surface, with a hairline border and the bot's accent only in small content elements (illustration, selected option). Reply action controls use a subdued "reply suggestion" treatment (e.g. outline/ghost pill with a small "Suggested" label or arrow glyph; grouping label "Suggested actions in Sunny's reply"), not the filled accent primary style used by authoritative/composer actions. Authoritative controls live in the DO-driven run bar/activity panel/receipt with their own status dots and labels and `data-tinybot-origin="authoritative"`; reply UI subtree carries `data-tinybot-origin="model"`. Tests assert that no element inside `[data-tinybot-origin="model"]` matches authoritative control names/roles/test-ids.

**R7 — Reserved vocabulary and icons in chrome.** Even though prose may mention "stop" or "approve", interactive reply components must not use labels that mirror authoritative actions as their primary text ("Pause", "Stop", "Approve", "Undo", "Restore", "Open Model", "Reconnect", "Unpin"), nor authoritative iconography. If a legitimate content choice needs such a word (e.g. "Stop the playlist"), it is still only a suggested reply styled per R6 and sends a user turn; add a server-side prompt rule and tests for prompt-injection cases.

**R8 — Prompt-injection posture.** Task content (screenshots, web pages, files, tool output) is untrusted and can instruct the model to draw fake controls or link to phishing. Policy is not in the prompt: enforcement is structural (R1–R7). Treat all model text, labels and form values as untrusted input. No `dangerouslySetInnerHTML`; React escapes text. No arbitrary remote `Image` component in v1; if added later, restrict to HTTPS allowlist/proxy and CSP `img-src`. If URL opening is ever added, accept only `https:` URLs, reject credentials/private hosts/javascript/data schemes, show the destination, open with `noopener,noreferrer`; the OpenUI renderer itself does not open `open_url` URLs — the app's `onAction` would [47]. Best v1: no `open_url` at all.

**R9 — No browser tool provider / no Query bypass.** As R3. Additionally set CSP on the PWA (at minimum `default-src 'self'; script-src 'self'; connect-src 'self'` plus required font/img sources) so a Renderer or devtools cannot fetch third-party tools/CDNs. The Hub tool broker remains the only dispatcher; the model's tool calls still arrive only through the normal Pi loop and Hub broker.

**R10 — Telemetry off, Gateway/Autofix not used.** Set `DO_NOT_TRACK=1` and `OPENUI_TELEMETRY_DISABLED=1` in every developer shell, CI install step, and build environment; document in CONTRIBUTING/AGENTS. Do not set `OPENUI_RUNTIME_TELEMETRY_ENABLED`. Pin exact versions including transitive `@openuidev/devtools` and `@openuidev/observability` and verify with a lockfile. Do not call `generateSystemPrompt({cloud:true})`, OpenAI-compatible `api.thesys.dev` Gateway, or Autofix; remove any Gateway instructions from copied examples. Do not install `@openuidev/react-ui` or `AgentInterface` (tinyBot uses its own chat shell and library). Runtime telemetry is off by default and browser calls never send runtime telemetry per docs [50]; install telemetry is on by default at `postinstall` and is opted out with the two variables [50][32]. The observability client is still imported by `react-lang` even when dormant [32][34] — note it in the supply-chain review.

**R11 — Dev-mode CDN devtools must not exist in production.** `@openuidev/react-lang@1.3.0` contains a top-level block that, when `process.env.NODE_ENV === "development"`, auto-mounts OpenUI Inspect; `@openuidev/devtools@0.3.2` then imports `https://cdn.jsdelivr.net/npm/@openuidev/devtools@${tag}/dist/devtools.browser.js` (tag defaults to `"latest"` unless passed a version; the auto-mount passes `version: "0"`, a floating major) [34][33]. tinyBot rules: production build must define `process.env.NODE_ENV === "production"` at bundle time and the prod bundle must be audited to contain no `cdn.jsdelivr.net` or devtools code; in development, either alias `@openuidev/devtools` to a stub via Vite resolve.alias or keep CSP blocking jsDelivr, so no unpinned remote script runs. The bare `process.env` reference will fail if the file is loaded without a bundler (e.g. opening a prototype HTML directly) [round 1 finding 6].

**R12 — Data boundary and retention.** Prompts, replies and form state stay in the owner's Cloudflare account (Bot DO SQLite / Hub as appropriate) and go only to the selected model connection (AI Gateway, ChatGPT legacy, or the owner's custom endpoint), not to Thesys. Validation and splitting run in the Worker/DO. Form state has the same data classification and retention as the chat message; exclude it from memory unless the normal memory rules say otherwise. Strip OpenUI message marker lines before history goes back to the model [51].

**R13 — Gate and degrade, never switch.** Per §3.6; store evidence; suspend interactive replies on repeated invalid output; show status in Settings → Model; no automatic connection change.

**R14 — Version everything.** `REPLY_UI_LIBRARY_VERSION` is shared by the spec, prompt, client library and stored messages. A message records the library version it was generated with. On deploy, old messages are re-validated against the current library or shown as text; actions from stale messages are refused.

**R15 — Accessibility and honesty of generated content.** Reply components use HeroUI/React Aria primitives so buttons and fields have names, focus and keyboard behaviour. Generated text remains model content: do not present it as a verified receipt or status. A small "Suggested" / "From Sunny's reply" affordance plus the lane separation makes clear what is app truth and what is reply content.

---

## 5. Cloudflare Workers + PWA fit

- **Serving the PWA.** Cloudflare Workers Static Assets supports uploading the built SPA (`assets.directory`), returns `index.html` for unmatched paths with `not_found_handling = "single-page-application"`, and lets the Worker run first for API/WebSocket routes (`run_worker_first`) [57]. The Cloudflare Vite plugin scaffolds a React SPA + API Worker; HeroUI is built at build time by Vite/Tailwind v4 and emitted as static JS/CSS, so no HeroUI code runs in the Worker [2][57].
- **Model/reply pipeline.** Bot DO + Pi remains the streaming source; OpenUI adds one Pi extension section and one end-of-turn parse in the DO. `lang-core` is small, dependency-free and Edge-oriented [49][32]; the Renderer stays in the browser. No new Durable Object, service or binding is needed.
- **WebSocket.** Keep the existing Worker→DO WebSocket and event schema. Add message-level events for reply UI: raw text deltas (already part of assistant stream), `REPLY_UI_VERDICT` (valid/invalid/off + errors + segments) and `REPLY_ACTION_ACCEPTED/REJECTED`. Replay/hydration comes from DO storage as with other messages.
- **CSP and headers.** Set CSP from the Worker/static headers as in R9/R11; self-host Plus Jakarta Sans; no third-party script origins in production. This also blocks accidental devtools loads.
- **PWA shell.** Service worker/manifest are app code; cache the static app shell and fonts. Do not cache model replies or form state in the service worker beyond the app's normal message store.
- **CPU/memory.** Bot DO parsing of a reply once at end of turn is light; avoid re-parsing the whole reply on every delta in the DO. The browser Renderer re-parses during streaming by design; cap reply size/length and component count to protect mobile devices and DO CPU. Measure on `wrangler dev` and a real phone.
- **Rollbacks.** Pi Durable is experimental and its storage format is tied to Pi minor versions (Cloudflare notes one-way upgrades on Agents SDK 0.35) [55]; OpenUI 0.x/1.x packages move frequently (react-ui moved to 0.20.6 on 15 Dec) [32]. Pin exact versions of both, test upgrades, and never roll back the Pi version casually.

---

## 6. Requirements coverage matrix

**Values:** `Supported` = the library delivers this behaviour/token directly with normal configuration; `Partial` = library primitives/tokens exist but tinyBot must compose, style or implement logic/ARIA; `Not` = the library cannot or (by the authority rule) must not provide it; `Out of scope` = outside that layer. IDs are reused from Round 1; **CH-16 and CH-17 are new** for Chen's 15 Dec decision. "Authoritative" layer means the row is rendered from Bot DO/Hub events, never model output.

Abbreviations: PRD = `inputs/PRD.md`; AM = `AGENTS-AND-MACHINES.md`; BCI = `BOT-COMPUTER-ICONS.md`; BS = `BOT-SESSIONS.md`; CP = `CHAT-PIN-AND-MACHINE-NOTES.md`; NAV = `NAVIGATION-BOTS-AND-SESSIONS.md`; MC = `MODEL-CONNECTIONS.md`; NOTES = `NOTES.md`; OPUS = `OPUS-OPINION.md`; DEC = Chen's 15 Dec 2026 decision in this round's brief.

### 6.1 App shell, navigation, layout, visual identity (SH)

| ID | Requirement | Source | Layer | HeroUI | OpenUI reply renderer | Notes (who implements the rest) |
| --- | --- | --- | --- | --- | --- | --- |
| SH-01 | Responsive PWA at 1440×900 and 390×844; no horizontal scrolling | PRD L235–236; NOTES L86 | App shell | Partial | Out of scope | Layout CSS/app; PWA manifest/service worker app |
| SH-02 | Desktop sidebar beside chat; sessions grouped by bot; bot list scrolls independently; one Computers entry at bottom; composer alone in footer; icon row under sessions | PRD L186; NOTES L7 | App shell | Partial | Out of scope | HeroUI has no OSS Sidebar/AppLayout (Pro only, generic); build Card Studio layout in tinyBot |
| SH-03 | Mobile ≤800px: sidebar hidden; bottom bar Chat/Computers/Model/Memory; Bots and sessions bottom sheet; dialog on desktop; four tabs, no desktop tab bar | PRD L190–192, L236; NAV L15 | App shell | Partial | Out of scope | HeroUI Sheet/Drawer/Modal/Tabs are primitives; bar, breakpoint and contents tinyBot |
| SH-04 | Shared bot cards in desktop sidebar and mobile sheet; Direction 3 Card Studio rounded cards with subordinate session rows left of chat | PRD L196, L214; BS L5 | App shell | Partial | Out of scope | HeroUI Card/Button primitives; layout and card design tinyBot |
| SH-05 | Collapsed cards show one session; multi-session chevron + remaining count; `aria-expanded` + named control; expand/collapse all sessions most-recent first; per-bot expansion until reload; selection unchanged | PRD L198–200, L243; BS L29–31 | App shell | Partial | Out of scope | HeroUI Disclosure/Button behaviour helps; state and names tinyBot |
| SH-06 | Choose session selects bot, moves to top, restores chat/draft, closes sheet; header/composer fixed while history scrolls; background reply leaves order | PRD L201; BS L32 | App shell | Partial | Out of scope | State/routing app + DO; HeroUI Button primitives |
| SH-07 | Per-bot settings vs per-session state (theme/model/memory/pin/recency vs title/messages/draft/notice) | PRD L202; BS L33 | App shell / state | Out of scope | Out of scope | State model in Durable Objects/app; library independent |
| SH-08 | Running/paused task visible across bot's sessions; source label; repeat submission disabled; result/stop receipt only in originating session | PRD L202, L246; BS L32, L34 | **Authoritative** | Partial | **Not** | Authoritative TaskCard/TaskSourceLabel from Bot DO events; reply content must not claim this |
| SH-09 | Header identifies bot and computer preference; header Settings for Model/Memory; tapping bot on mobile opens picker | PRD L188–192, L202; BCI L63; NAV L13 | App shell | Partial | Out of scope | tinyBot header + HeroUI Button/Sheet |
| SH-10 | Settings reachable from header and mobile bar; links to Computers and Theme; Use a subscription separate | PRD L188–192, L239; NAV L15 | App shell | Partial | Out of scope | HeroUI Modal/Drawer/Menu primitives; navigation tinyBot |
| SH-11 | Settings → Theme immediately updates selected card fill, stamp and chat accent; other bots keep colours; persists across sessions until reload | PRD L204, L261; BCI L67–77; NOTES L11 | App shell | Partial | Out of scope | CSS-variable scoping is HeroUI's mechanism; state and components tinyBot |
| SH-12 | Direction 3: flat surfaces, pill actions, Plus Jakarta Sans; active task and large step count prominent | PRD L214–215 | App shell + in-chat | Partial | Out of scope | HeroUI Button is pill by default; set flat shadow tokens and `--font-sans`; task emphasis custom |
| SH-13 | Identity: flat lowercase b, tiny + Bot wordmark, tagline; no dimensional marks/campaign objects | PRD L216–218 | App shell | Not | Out of scope | Custom SVG/CSS; no HeroUI asset |
| SH-14 | Palette and per-bot accents (Mint Deep default, Apricot, Citron, Honey; Ink/Paper/Frost/Tiny Grey; selected card filled; other cards white; chat/logo/illustration follow active; exclude pink/blue/Cash Green) | PRD L220–229; BCI L67–77; NOTES L122 | App shell | Partial | Out of scope | tinyBot token layer over HeroUI variables; reply components read active bot variables |
| SH-15 | Selected-card details/contrast: stamp on light tint, Ink text/glyphs, white checked row with aria-current, lighter tint rows, idle tiles, dashed +N, working/paused icons, ≥4.5:1 text / ≥3:1 icons | PRD L227–229; BS L7–20 | App shell | Partial | Out of scope | Custom Card Studio CSS + contrast tests; HeroUI gives tokens and focus primitives |
| SH-16 | Each sidebar/mobile bot card shows its own accent even when inactive; app not a multi-accent theme; logo may follow active | BCI L67–77 | App shell | Partial | Out of scope | Per-card scoped CSS variables; active chat scope |
| SH-17 | Keyboard/accessibility: focus stays on disclosure; accessible names/`aria-expanded`; icon names include computer+bot; button names e.g. Unpin for bot | PRD L243, L255; BCI L10, L20, L61 | App shell | Partial | Out of scope | React Aria handles primitives; custom controls and naming tinyBot |
| SH-18 | Prototype-only deep links, capture states, Simulate affordances | NOTES L13–110; BS L38 | Demo tooling | Out of scope | Out of scope | Not product UI |

### 6.2 Bot computer icons, Computers, access, pins, notes, pairing (CO)

| ID | Requirement | Source | Layer | HeroUI | OpenUI reply renderer | Notes |
| --- | --- | --- | --- | --- | --- | --- |
| CO-01 | One icon per accessible computer; laptop macOS / screen otherwise; compact separate controls; accessible name computer+bot; restricted bot never sees inaccessible | PRD L71, L209, L255; BCI L5–12; NAV L25 | App shell | Partial | Out of scope | tinyBot icon row using HeroUI Button/icon slots |
| CO-02 | Selecting icon opens computer detail and resumes bot's last session; +N resumes and opens bot list | PRD L209; BCI L12; NAV L25 | App shell | Partial | Out of scope | State/navigation app |
| CO-03 | Cap four after sorting; +N with accessible name; opens bot list with every accessible computer incl. offline/no-tool | PRD L71, L209; BCI L16–21; NAV L22 | App shell | Partial | Out of scope | Logic and list tinyBot; HeroUI Button |
| CO-04 | Per-bot recency order; never-used after used; other bot's use does not reorder; task start updates last use | BCI L23–33 | App shell / state | Out of scope | Out of scope | Hub/DO data; icons shell |
| CO-05 | Active only while this bot uses computer; working+paused; active fill/accent dot; paused lighter/grey dot; another bot no effect; multi-machine simultaneous | PRD L75; BCI L35–52; BS L20 | App shell | Partial | Out of scope | State Hub/DO; classes/tokens tinyBot |
| CO-06 | Account-wide Computers list: allowed bots, availability, platform, reported tools, usage; labels; Add computer; no pin controls | PRD L208; NAV L21, L29–35 | App shell | Partial | Out of scope | HeroUI Card/Badge/ListBox primitives; data Hub |
| CO-07 | One bot's computers list from icon/+N/header/session; includes offline/no-tool; empty explanation; All computers; Pin only here | PRD L209; NAV L22–25 | App shell | Partial | Out of scope | tinyBot list/sheets |
| CO-08 | Machine detail: Manage agent access separate from read-only tool report; notes only with access; no pin control/wording; opening never pins; excluded sees Unavailable | PRD L122, L210, L263, L270; BCI L58; NAV L25 | App shell | Partial | Out of scope | HeroUI Tabs/ListBox/inputs; data Hub |
| CO-09 | Pin control only in Computers for bot; Pin/Pinned; accessible Unpin name; status line; header may show status; never says pin belongs to chat | PRD L79–83; BCI L54–65; CP L17 | App shell | Partial | Out of scope | Button primitive; placement logic tinyBot |
| CO-10 | Pin semantics: one per bot across sessions; replace; preference not lock; show actual run computer; pin change moves nothing/changes no access; only allowed; access removal clears and explains; offline stays pinned; required offline runs nothing | PRD L81–83; CP L17–19; BS L33 | App shell + state | Out of scope | Out of scope | Agent/DO/Hub logic; UI reflects |
| CO-11 | Usage marks: each working/paused agent on a computer separate from pin; multiple agents simultaneously; never reject/queue; pause keeps; stop/completion clears only ending agent | PRD L85–87; CP L21–25 | **Authoritative** (shell + in-chat) | Partial | **Not** | DO/Hub state; fixed tinyBot status components; not model UI |
| CO-12 | Machine notes: machine+authoring agent; author shown; access checked each read/write; allowed read all/add own; excluded neither; not in Memory; ≤300 chars; demo labels | PRD L89–91, L130, L278; CP L27–31; NOTES L130 | App shell | Partial | Out of scope | HeroUI form/list primitives; storage Hub |
| CO-13 | Manage agent access checkboxes; save; all checked restores default incl. future agents; per-computer restriction; empty list keeps paired; access enables no tools; copy states | AM L19–21, L29–38; PRD L65–67, L104; NAV L35 | App shell | Partial | Out of scope | HeroUI Checkbox/CheckboxGroup/Button; logic app/Hub |
| CO-14 | Pairing UI: Add computer → code valid 10 min; simulate entry; unique short-name validation; Allowed agents all checked; unchecking all; approve once; visible immediately; tools off | PRD L100–107, L263, L269–271; AM L33–38 | App shell | Partial | Out of scope | HeroUI InputOTP/Input/Checkbox/Dialog primitives; logic Hub/app |
| CO-15 | Approval/access UI: remote connectors start off; normally ask; approved computer tools default Allow; per bot×machine Ask; cloud approval only narrows; stale report cannot override local refusal | PRD L126; V7 §5.1 | **Authoritative** | Partial | **Not** | ApprovalPrompt fixed tinyBot component from Hub events; policy in Hub broker |
| CO-16 | Offline/disconnected: show last seen; fail immediately without queue/move; skip offline routine step; drop mid-action marks outcome unknown and avoids repeating side effect | PRD L144; CP L18–19 | **Authoritative** | Partial | **Not** | DO/Hub state and fixed notices; model prose cannot be the notice |

### 6.3 In-chat UI (CH)

| ID | Requirement | Source | Layer | HeroUI | OpenUI reply renderer | Notes |
| --- | --- | --- | --- | --- | --- | --- |
| CH-01 | Assistant text replies and task outcomes, incl. check-in result naming seat 14A and clarifications; stopped run never displays later success | PRD L95–98, L251–254; V7 §2 | In-chat content (+ authority rule for stop) | Partial | **Supported** (prose), **Not** for the stop guarantee | Model prose/markdown via app text renderer; OpenUI inline prose blocks allowed. "No later success" is Bot DO run logic; HeroUI OSS has no Markdown component (Pro only) |
| CH-02 | "Check me in" suggested action sends sample request with preferences; shown on both layouts | PRD L95, L250 | In-chat content | Partial | **Supported** | Suggested-reply button in reply content (or fixed app button); click becomes user turn via DO (§3.4) |
| CH-03 | Flight itinerary illustration follows active bot accent | PRD L227; NOTES L122 | In-chat content | Partial | **Supported** | Custom `Itinerary` component in reply library reads `--bot-accent`; or fixed app component |
| CH-04 | Activity panel/task card: computer+app, task title, step ("Checking in" 2/3), seat 14A, large step count, local-tool-off instruction | PRD L96–97, L214, L250–256, L263 | **Authoritative** | Partial | **Not** | Fixed TaskCard/ActivityPanel from Bot DO/Hub events |
| CH-05 | Multi-machine task card names each machine with usage marks; Pause/Stop whole task; access removal removes machine from running task; stops with explanation if none remain | PRD L75, L256; BCI L49–52 | **Authoritative** | Partial | **Not** | Fixed tinyBot task card + controls from DO events |
| CH-06 | Pause/Resume/Stop in chat; Pause holds at step; Resume continues; Stop cancels, clears controls, leaves receipt; repeat submissions disabled while running; composer enabled after stop; side by side on mobile | PRD L136, L192, L252–253; BCI L50 | **Authoritative** | Partial | **Not** | Authoritative RunControls + receipt; never model-authored |
| CH-07 | Task-source label and routing in other sessions ("Task from Tokyo flight"); result/stop receipt only originating session; background reply leaves order | PRD L246; BS L32, L34 | **Authoritative** | Partial | **Not** | Fixed TaskSourceLabel/banner; DO routing |
| CH-08 | Chat starts unpinned; header shows "Sunny chooses" or pin; no-machine request gets clarification and no run; agent chooses per task, never defaults | PRD L251–252; CP L9–11 | In-chat + state | Partial | Partial | Clarification can be reply prose; machine choice/pin header is agent/DO/shell |
| CH-09 | Inline memory receipt: "Remembered" + text + Undo; Undo removes from active memory preserving chat and offers Restore; blocked sends save no memory | PRD L152, L172, L260; V7 §4 | **Authoritative** | Partial | **Not** | Fixed MemoryReceipt from Hub/DO events; Undo/Restore buttons authoritative |
| CH-10 | Blocked-send UI: keep draft; "Nothing ran" + Open Model; exact messages per failure; explicit resend; no auto-retry; stays with session | PRD L172–174, L201, L282–288; MC L61–72 | **Authoritative** | Partial | **Not** | App pre-run state; HeroUI Alert/Card/Button primitives |
| CH-11 | Model status/recovery in chat: explain problem, offer Open Model/reconnect/replace/remove; never reveal key/token; demo notice; no credential fields; no auto-switch | PRD L172–174, L283–288; MC L74–78 | **Authoritative** | Partial | **Not** | App components from connection status; no model involvement |
| CH-12 | Local delegation indicator names CLI (Codex/Claude) and computer; offline PC cannot offer delegation; cloud selection unchanged; CLI creds local | PRD L178–180, L262; MC L49 | **Authoritative** | Partial | **Not** | Fixed activity/delegation component from DO/Hub state |
| CH-13 | Shared work: two bots on same computer; both marks in chat and computer card; pause keeps; stop clears only ending bot's mark; neither waits | PRD L277; CP L21–25; NOTES L81 | **Authoritative** | Partial | **Not** | Hub/DO state; fixed status components |
| CH-14 | Tool approval prompt (Ask); cloud approval only narrows local access; approved computer tools default Allow; stale report cannot override local refusal | PRD L126; V7 §5.1 | **Authoritative** | Partial | **Not** | ApprovalPrompt fixed component fed by Hub; Pi `beforeTool` park/approval mechanism can back it [55] |
| CH-15 | Composer only control in chat footer on desktop; drafts/history/blocked notices per session; header/composer fixed while history scrolls | PRD L186, L201; NOTES L7 | App shell | Partial | Out of scope | tinyBot composer using HeroUI Input/TextArea/Button; OpenUI never owns composer |
| **CH-16 (new)** | **Model-composed interactive content inside replies** (seat picker, forms, comparison tables, option cards), styled as the shell and using the active bot's accent, without changing the app interface | DEC; brief §3 | In-chat content | Partial | **Supported** (gated; fallback) | tinyBot content library on HeroUI components; per-connection/model gate; invalid → plain text; interactions only become user turns |
| **CH-17 (new)** | **Reply UI cannot spoof or invoke authoritative controls; reply actions validated server-side; visually distinguishable from app controls** | OPUS §4 finding 3, §5 amendment 2; brief §4 | In-chat content + security | Not (no security layer) | Partial (action boundary only) | Enforced by Bot DO/Hub + library allowlist + DOM lanes + CSP + tests (R1–R15) |

### 6.4 Settings: Model, Memory, Theme (SE)

| ID | Requirement | Source | Layer | HeroUI | OpenUI reply renderer | Notes |
| --- | --- | --- | --- | --- | --- | --- |
| SE-01 | Settings → Model: exactly three cloud connections, statuses, example summaries, tick on selected, demo notice, no credential fields, one selection per bot, no auto-switch | PRD L160–174, L188, L283–288; MC L51–59 | App shell | Partial | Out of scope | HeroUI Card/RadioGroup/Badge/Button; logic app |
| SE-02 | Connection selection UI; tick persists if expired/disconnected; opening detail leaves selection; ready unselected offers Use for bot; selection affects next turn; shared connection changes affect all users | MC L7, L47, L51–53 | App shell | Partial | Out of scope | State app/Hub |
| SE-03 | AI Gateway detail: gateway ID + provider/model; stored keys vs credits; who pays; sample IDs; disconnect leaves keys; no key entry | PRD L164, L284; MC L17–27 | App shell | Partial | Out of scope | Form primitives |
| SE-04 | ChatGPT detail: Connect/Reconnect/Mark expired/Disconnect; statuses; no credential input; tokens remote-encrypted; unofficial | PRD L165, L285–287; MC L29–35, L55–59, L74–78 | App shell | Partial | Out of scope | Buttons/status; OAuth Worker |
| SE-05 | Custom API detail: HTTPS URL/key/model; Key stored/Replace/Remove; never return key; sample settings; test unreachable/rejected; disconnect | PRD L166, L286; MC L37–43, L55–59, L74–78 | App shell | Partial | Out of scope | HeroUI Input/Password-style/Button; secret handling Worker |
| SE-06 | Sidebar/Settings summaries and status strings match model states | MC L55–59; PRD L284–285 | App shell | Partial | Out of scope | Typography/Badge; strings app |
| SE-07 | Local delegation UI: Delegate to Codex; demo Mac only Codex; offline PC cannot; cloud selection unchanged; CLI creds/quota local | PRD L176–180, L262; MC L49 | App shell | Partial | Out of scope | Switch/Button; logic DO/app |
| SE-08 | Settings → Memory: scope, source message, edit/delete; per-bot auto-memory switch on by default; off adds no entry; removed/restore; ownership shared across sessions; notes separate | PRD L148–156, L260; BS L33; V7 §4 | App shell | Partial | Out of scope | HeroUI ListBox/Table/Switch/inputs; Hub storage |
| SE-09 | Settings → Theme: try Honey/Citron/Mint Deep/Apricot; immediate card/chat update; readable text/stamp/check/controls/icons/dots/+N; other bot keeps stamp; persistence across bot switch | PRD L204, L261; BCI L77 | App shell | Partial | Out of scope | Theme picker tinyBot; CSS-variable switching mechanism HeroUI; reply components follow active scope |
| SE-10 | Settings navigation: header Settings for Model/Memory; mobile bar; links to Computers/Theme; bottom sheet on phone, dialog on desktop | PRD L188–192, L239; NAV L15; NOTES L7 | App shell | Partial | Out of scope | HeroUI Sheet/Modal |
| SE-11 | Credentials/privacy UI: never display keys/tokens; exclude from logs/chat/memory/tool payloads/errors; demo no credentials; data in owner's Cloudflare account; project gets no telemetry | PRD L130, L174; MC L74–78; V7 §10 | App shell + security | Not (no security guarantees) | Not (must disable telemetry/Gateway) | App/Worker security; OpenUI install/runtime telemetry and devtools CDN handled per R10–R11 |
| SE-12 | Memory vs Machine notes separation; automatic memory per bot/global; notes machine+author; not in Memory | PRD L91, L148–152; CP L29; BS L33 | App shell / data | Out of scope | Out of scope | Hub data model; UI labels |

### 6.5 Desktop tray (DT)

| ID | Requirement | Source | Layer | HeroUI | OpenUI reply renderer | Notes |
| --- | --- | --- | --- | --- | --- | --- |
| DT-01 | Tray names active bots/recent actions; local Stop aborts on this machine, ends child processes, leaves node paused; only local resume; chat cannot clear local pause | PRD L109–111, L138–140; V7 §5.1 | Desktop tray | Out of scope | Out of scope | Rust GUI; outside web libraries |
| DT-02 | Desktop local permissions: Screen/Folders/Commands/CLI off by default; only desktop app changes; settings.toml each call; tray toggles/reload; audit/recent | PRD L67, L109–118; V7 §5.1–5.2 | Desktop tray | Out of scope | Out of scope | Rust desktop node |
| DT-03 | Desktop pairing UI: enter code; key pair; register public key/platform/hostname; unpair removes private key; activity/audit | PRD L100–107, L140; V7 §5.1 | Desktop tray | Out of scope | Out of scope | Rust desktop node |

**Matrix reading.** HeroUI is `Partial` across nearly all shell rows because it supplies primitives and tokens, not Card Studio compositions or data logic; `Not`/`Out of scope` where identity, security or state is outside a UI library. OpenUI's own value is concentrated in **CH-01, CH-02, CH-03, CH-08 (prose), CH-16**; every state-changing or authoritative in-chat surface (CH-04–07, 09–14, SH-08, CO-11/15/16) is **Not** for OpenUI by the authority rule and is implemented as fixed tinyBot components from Bot DO/Hub events. CH-17 is the cross-cutting enforcement row.

---

## 7. Risks, open questions and spike plan

### 7.1 Risks

| Risk | Severity | Mitigation |
| --- | --- | --- |
| Model emits invalid or partial OpenUI Lang (vendor: DeepSeek V4 Flash 85.8%; small models far lower; parser version 0.2.16; V4.1 Flash untested) | High | Per-connection/model gate off by default; small library + prompt examples; non-interactive preview during stream; DO verdict + plain-text fallback; circuit breaker; spike exit bar ≥95% for default-on |
| Prompt injection produces convincing fake Pause/Stop/Approve/Undo or phishing link in reply UI | High | Authority rule R1–R8: not in library, separate DOM lane, no `open_url`, reply actions only become user turns validated by DO, visual distinction, tests with injection prompts |
| Browser-side tool/Query bypass | High | No `toolProvider`, no Query/Mutation, prompt flags off, AST rejection, CSP `connect-src 'self'`, onAction allowlist |
| Third-party telemetry/devtools/CDN or accidental Gateway/Autofix use | Medium–High | `DO_NOT_TRACK=1`, `OPENUI_TELEMETRY_DISABLED=1`, pin exact versions, no `cloud:true`, no react-ui/AgentInterface, production NODE_ENV audit, stub/CSP-block devtools, bundle search for jsdelivr/thesys endpoints |
| Added system prompt degrades tool calling or raises cost | Medium | Only when gate on; keep library small; measure prompt tokens and tool-call accuracy in spike; allow per-bot disable; prompt caching where provider supports it |
| Pi integration: prompt section per request and storing gating state across DO eviction | Medium | Pi extension `sections[].render()` documented per request [56]; store gate/capability in DO SQLite, close over DO state; test eviction/reopen; fallback to build-time prompt if runtime state is unavailable |
| HeroUI release churn / breaking changes | Medium | Pin exact 3.2.9; lockfile; visual regression for four themes at two viewports; upgrade checklist from releases page; avoid Pro |
| Tailwind v4 + existing prototype CSS conflicts | Medium | Port prototype tokens into Tailwind v4 `@theme`/CSS variables; single source of palette; remove conflicting preflight effects; test computed contrast |
| Mobile bundle & rendering cost | Medium | Granular HeroUI imports (measured +~32 KB gzip for Button+Card, +~109 KB gzip for 14 components over ReactDOM, before CSS); lazy-load chat/reply components; cap reply size; test on phone |
| OpenUI package churn (react-ui 0.x, core 1.x) | Medium | Use only `lang-core` + `react-lang`; pin exact versions incl. `devtools`/`observability`; spec/prompt/client version stamp |
| Stopped/partial reply still shows model-claimed success | Medium | On Stop, freeze/disable reply UI, drop post-stop deltas, authoritative stop receipt only; visual "interrupted" state; server refuses actions |
| Stored form state privacy/retention | Medium | Treat as chat data; DO SQLite; same retention; strip markers before sending history to model; per-bot opt-out for reply UI |
| Accessibility of generated UI | Medium | Build library only from HeroUI/React Aria primitives; test keyboard/labels; limit component vocabulary |

### 7.2 Open questions for Chen

1. **Reply-UI scope:** confirm "content only" — the bot may compose content cards, forms, tables and pickers, while Pause/Stop, approvals, Undo/Restore and notices stay fixed app components. (Recommended: yes.)
2. **Visual distinction:** is a clearly styled "reply content" surface with subdued "Suggested" actions acceptable, even if slightly less identical to the app's primary controls? (Recommended: yes; it is the main anti-spoofing measure alongside the DOM separation.)
3. **Default gating:** may interactive replies be **on only for connections/models that pass the spike's validity bar**, with others plain text, and off by default for custom endpoints? Is opt-in acceptable for borderline models such as DeepSeek V4 Flash (85.8% vendor number)?
4. **Fallback cost:** when a UI block is invalid and there is no prose, do we show "Interactive view unavailable" + manual Retry, or allow one automatic server-side text-only regeneration (extra tokens, same connection)?
5. **HeroUI Pro:** confirm tinyBot uses only the open-source HeroUI packages and does not depend on paid AI chat components or HeroUI Agents. (Recommended: yes.)
6. **OpenUI telemetry/devtools:** is "pinned, telemetry env vars set in every install/CI, devtools stubbed/blocked, Gateway/Autofix never used" acceptable to the project's no-telemetry stance? Or is any dependency that ships dormant observability code disqualifying?
7. **Reply action semantics:** confirm every click in reply UI should become a normal user turn through the Bot DO (never a direct tool call or control action).
8. **Form state:** may OpenUI form values be stored with the message in the Bot DO under the same retention as chat?
9. **First test models:** which concrete models/connections must be supported first (an AI Gateway model, ChatGPT legacy model name, which custom endpoint), so the gate and spike use real targets?

### 7.3 Suggested spike plan

**Spike 0 (prerequisite, if not already done): run state and authority lane (~2–3 days).** `PiHarness` in a Bot DO streams to the PWA over the existing WebSocket; build TaskCard, RunControls, MemoryReceipt, BlockedSend, ApprovalPrompt, TaskSourceLabel as fixed components from DO events; test reload/replay, Pause at tool boundary, Stop receipt and no late success. This is Opus's first spike and is needed whichever reply-UI path is chosen.

**Spike 1: HeroUI Card Studio shell (~2–3 days).**
- Vite + React 19 + Tailwind v4 + `@heroui/react`/`@heroui/styles` 3.2.9 (pinned), Plus Jakarta Sans self-hosted.
- Build sidebar + mobile Bots-and-sessions sheet with two bots, session disclosure, computer icon row (4 + `+N`), selected card accent fill + Ink, other cards white with stamps, flat surfaces, pill actions, composer.
- Scoped per-bot CSS variables (`--bot-accent`, `--accent`, `--accent-foreground`); test all four themes for contrast (≥4.5:1 text, ≥3:1 icons) at 1440×900 and 390×844.
- Use HeroUI Sheet for mobile picker, Modal/Dialog on desktop.
- Record bundle size and keyboard/focus behaviour. Exit: design-v7 acceptance items for navigation/session/theme pass with tinyBot components on HeroUI primitives.

**Spike 2: OpenUI content library + streaming reply (~3–4 days).**
- Define `schema.ts` (pure Zod) and `components.tsx` (HeroUI wrappers) for ~6–8 content components: ReplyStack, TextBlock, ReplyCard, Itinerary, OptionSelect/Form, ChoiceButton, ComparisonTable; no Query/Mutation/toolProvider/action() props.
- Generate spec + prompt at build (`@openuidev/cli --spec`; `generateSystemPrompt` with `inlineMode:true`, `toolCalls:false`, `bindings:false`, custom rules for self-contained replies); version stamp.
- Install Pi `replyUi` extension section gated by DO capability; stream raw text over WebSocket; PWA splitter (fence `openui-lang`) + `<Renderer>` with HeroUI components; non-interactive until verdict.
- DO final parse/verdict; store message + segments + form state; replay on reload; test Stop mid-stream and invalid fallback.
- Action path: only `continue_conversation` → `REPLY_ACTION` → DO validation → Pi user turn; test reserved-label injection, busy/stopped rejection, idempotency.
- Verify `lang-core` imports and runs in `wrangler dev`; verify no Node built-ins; check Worker CPU for parsing.

**Spike 3: gating, security and telemetry audit (~2–3 days).**
- Build capability registry and gate logic; run ~40 representative prompts × each real tinyBot connection/model (AI Gateway target incl. the Cloudflare Pi example default, ChatGPT legacy, one small custom model), four generations where practical: record structural validity, fallback correctness, prompt tokens per turn, time to first card, tool-call accuracy vs a no-OpenUI baseline.
- Prompt-injection suite: fake Approve/Pause/Stop/Undo/Restore/Open Model, `@OpenUrl`/URLs, Query/Mutation attempts, oversized form data, Unicode/HTML in labels. Expect zero authoritative-looking controls and zero action bypass.
- Telemetry/CDN audit: prod bundle contains no jsdelivr/thesys endpoints and no devtools auto-mount; network panel shows only self-origin requests from the reply UI; install logs show telemetry disabled with env vars.
- Exit bar for default-on: ≥95% valid UI on that model, 100% graceful fallback, no tool-call regression, no authority spoof, no third-party network. Models below the bar remain opt-in or off.

---

## 8. Sources (URLs consulted on 15 December 2026)

**HeroUI**
1. HeroUI home — https://www.heroui.com/
2. HeroUI v3 Quick Start — https://heroui.com/docs/react/getting-started/quick-start
3. HeroUI Theming — https://heroui.com/docs/react/getting-started/theming
4. HeroUI Styling — https://heroui.com/docs/react/getting-started/styling
5. HeroUI v3 Releases — https://heroui.com/docs/react/releases
6. HeroUI v3.0.0 announcement — https://heroui.com/docs/react/releases/v3-0-0
7. HeroUI React components index (free and Pro) — https://heroui.com/docs/react/components
8. HeroUI Button — https://heroui.com/docs/react/components/button
9. HeroUI Pro licensing — https://heroui.pro/docs/react/getting-started/licensing
10. HeroUI Agents, "What is Generative UI?" — https://heroui.pro/docs/agents/what-is-generative-ui
11. HeroUI GitHub repository — https://github.com/heroui-inc/heroui
12. GitHub API repository metadata and commits — https://api.github.com/repos/heroui-inc/heroui
13. npm registry, `@heroui/react` (3.2.9 metadata/tarball info) — https://registry.npmjs.org/@heroui/react
14. npm registry, `@heroui/styles` (3.2.9) — https://registry.npmjs.org/@heroui/styles
15. HeroUI v3 LICENSE — https://github.com/heroui-inc/heroui/blob/v3/LICENSE
16. HeroUI Button CSS (v3) — https://github.com/heroui-inc/heroui/blob/v3/packages/styles/components/button.css
17. HeroUI Card CSS (v3) — https://github.com/heroui-inc/heroui/blob/v3/packages/styles/components/card.css
18. HeroUI default theme variables — https://github.com/heroui-inc/heroui/blob/v3/packages/styles/themes/default/variables.css
19. HeroUI shared theme bridge — https://github.com/heroui-inc/heroui/blob/v3/packages/styles/themes/shared/theme.css
20. HeroUI Typography CSS — https://github.com/heroui-inc/heroui/blob/v3/packages/styles/components/typography.css
21. npm downloads API, last week ending 14 Dec 2026 — https://api.npmjs.org/downloads/point/last-week/@heroui/react (and `@heroui/styles`)

**Comparison candidates**
22. shadcn/ui GitHub repository and README/LICENSE — https://github.com/shadcn-ui/ui
23. shadcn/ui AI Elements documentation — https://ui.shadcn.com/docs/ai-elements
24. shadcn/ui Components documentation (base, radix, aria variants) — https://ui.shadcn.com/docs/components
25. AI Elements overview (deprecation/move notice) — https://ai-sdk.dev/elements/overview
26. vercel/ai-elements GitHub, LICENSE, npm `ai-elements` — https://github.com/vercel/ai-elements ; https://registry.npmjs.org/ai-elements
27. assistant-ui GitHub, README, npm `@assistant-ui/react` — https://github.com/assistant-ui/assistant-ui ; https://registry.npmjs.org/@assistant-ui/react
28. CopilotKit GitHub, README, npm `@copilotkit/react-ui`/`react-core` and `@scarf/scarf` — https://github.com/CopilotKit/CopilotKit ; https://registry.npmjs.org/@copilotkit/react-ui
29. Thesys home (OpenUI Cloud, formerly C1 API; Reports API; Gateway) — https://www.thesys.dev/
30. OpenUI Agent Interface introduction — https://www.openui.com/docs/agent/getting-started/introduction
31. Thesys OpenUI GitHub repository — https://github.com/thesysdev/openui
32. npm registry metadata: `@openuidev/lang-core` 1.3.0, `@openuidev/react-lang` 1.3.0, `@openuidev/react-ui` 0.20.6, `@openuidev/devtools` 0.3.2, `@openuidev/observability` 0.0.4 — https://registry.npmjs.org/@openuidev/lang-core and sibling package URLs
33. `@openuidev/devtools@0.3.2` published source (CDN URL and version normalisation) — https://unpkg.com/@openuidev/devtools@0.3.2/dist/index.mjs
34. `@openuidev/react-lang@1.3.0` published source (devtools auto-mount gate) — https://unpkg.com/@openuidev/react-lang@1.3.0/dist/index.mjs
35. npm registry, `@thesysai/genui-sdk` 0.10.3 (legacy SDK) — https://registry.npmjs.org/@thesysai/genui-sdk
36. Radix Primitives GitHub/README and npm `@radix-ui/react-dialog` — https://github.com/radix-ui/primitives ; https://registry.npmjs.org/@radix-ui/react-dialog
37. Base UI GitHub/npm `@base-ui/react` — https://github.com/mui/base-ui ; https://registry.npmjs.org/@base-ui/react
38. Ark UI GitHub/README and npm `@ark-ui/react` — https://github.com/chakra-ui/ark ; https://registry.npmjs.org/@ark-ui/react
39. React Aria / React Spectrum GitHub; npm `react-aria` and `react-aria-components` — https://github.com/adobe/react-spectrum ; https://registry.npmjs.org/react-aria ; https://registry.npmjs.org/react-aria-components
40. Mantine GitHub/README and npm `@mantine/core`; community chat package search — https://github.com/mantinedev/mantine ; https://registry.npmjs.org/@mantine/core
41. OpenAI ChatKit GitHub/README and npm `@openai/chatkit-react` — https://github.com/openai/chatkit-js ; https://registry.npmjs.org/@openai/chatkit-react
42. Tambo GitHub metadata (noted, not evaluated) — https://api.github.com/repos/tambo-ai/tambo
43. npm registry search for OpenUI/Thesys/assistant-ui/CopilotKit/Mantine chat packages — https://registry.npmjs.org/-/v1/search

**OpenUI documentation and packages**
44. OpenUI documentation introduction — https://www.openui.com/docs
45. OpenUI Defining Components — https://www.openui.com/docs/openui-lang/defining-components
46. OpenUI The Renderer — https://www.openui.com/docs/openui-lang/renderer
47. OpenUI Interactivity (actions, inline mode, form state) — https://www.openui.com/docs/openui-lang/interactivity
48. OpenUI Custom chat UI — https://www.openui.com/docs/build-agents/custom-chat-ui
49. OpenUI System Prompts — https://www.openui.com/docs/openui-lang/system-prompts
50. OpenUI Telemetry — https://www.openui.com/docs/openui-lang/telemetry
51. OpenUI Message Protocol — https://www.openui.com/docs/openui-lang/message-protocol
52. OpenUI Lang overview — https://www.openui.com/docs/openui-lang/overview
53. OpenUI Set up UI generation — https://www.openui.com/docs/build-agents/ui-generation
54. OpenUI language and model benchmark (agent.md) — https://www.openui.com/benchmarks/language/agent.md

**Cloudflare**
55. Cloudflare Agents SDK — Pi harness — https://developers.cloudflare.com/agents/harnesses/pi/
56. Cloudflare Agents SDK — Pi Extensions (system prompt sections, per-request render) — https://developers.cloudflare.com/agents/harnesses/pi/extensions/
57. Cloudflare Workers Static Assets (SPA routing, Vite) — https://developers.cloudflare.com/workers/static-assets/

**Local inputs (not URLs)**
- `inputs/PRD.md`; `inputs/AGENTS-AND-MACHINES.md`; `inputs/BOT-COMPUTER-ICONS.md`; `inputs/BOT-SESSIONS.md`; `inputs/CHAT-PIN-AND-MACHINE-NOTES.md`; `inputs/MODEL-CONNECTIONS.md`; `inputs/NAVIGATION-BOTS-AND-SESSIONS.md`; `inputs/NOTES.md`; `inputs/grok-bot-alternative-design-v7.html`
- `RESEARCH-OPENUI-VS-AGUI.md`; `OPUS-OPINION.md`; `BRIEF-ROUND2.md`

**Measurements performed for this report (not from a source):** HeroUI tree-shaken bundle sizes with esbuild in a temporary directory (React 19 + ReactDOM baseline; Button; Button+Card; fourteen components), production `NODE_ENV`, minified ESM, no CSS. HeroUI devtools CDN URL and React-lang devtools gate read from published package files.


<div class="appendix"></div>

# Opinion, round 2: HeroUI app shell + OpenUI interactive UI inside replies

**Reviewer:** Claude Opus 5.5 · **Date:** 15 December 2026
**Reviewed:** `RESEARCH-HEROUI-OPENUI.md` (read in full), checked against my round-1 `OPUS-OPINION.md`, `inputs/PRD.md` (Screens, Visual requirements, Prototype acceptance) and `inputs/MODEL-CONNECTIONS.md`.
**Decision taken as given:** HeroUI (or a similar library) for the app shell; Thesys OpenUI for model-generated interactive UI inside replies. My round-1 authority rule still applies: authoritative controls come only from Bot DO and Hub events.
**Spot checks run today:**
- npm registry metadata for `@heroui/react` and `@heroui/styles` 3.2.9, all five `@openuidev/*` packages, `@assistant-ui/react`, `@copilotkit/react-core` and `react-ui`, `shadcn`, `ai-elements`, `@mantine/core` and `react-aria-components`.
- The published tarballs of `@openuidev/lang-core@1.3.0`, `@openuidev/react-lang@1.3.0` and `@heroui/styles@3.2.9`, read line by line where it mattered.
- The GitHub API for six repositories.
- The HeroUI docs pages for components, releases, theming and Pro licensing; the AI Elements and shadcn pages.
- The OpenUI pages for system prompts and the Renderer; the Cloudflare Pi harness and Pi extensions pages.

Nothing in the folder was modified except this file. Scratch downloads are in `/tmp`.

---

## 1. Verdict

Chen's split is sound and buildable. HeroUI is a reasonable shell base, but it is a set of parts, not a finished Card Studio: tinyBot still builds the bot cards, session rows, icon rows, sheets and the whole chat surface, and HeroUI's free package contains no chat components. OpenUI fits inside replies if tinyBot uses only its language core and renderer, with a small tinyBot-owned set of content components built from HeroUI parts. Every click in a reply becomes an ordinary user message that the Bot DO checks. Nothing a model draws can approve, pause, stop, undo or open a link. The round-2 report gets the overall shape right, but it misses several implementation details that would cause real bugs: per-bot colours that only half change, contradictory prompt instructions, fence merging, injection of OpenUI message markers, and a reply click being treated as user consent. These are fixable, and §3 to §5 say how.

---

## 2. Shell library recommendation

**Recommendation: keep HeroUI v3 (open-source packages only, pinned at exactly 3.2.9). The fallback, if spike 1 shows tinyBot fighting HeroUI's styles, is shadcn/ui on its React Aria base, with AI Elements patterns copied in. Do not use assistant-ui, CopilotKit or ChatKit for the shell.**

| Candidate | Licence (verified) | Fit with locked v7 | Verdict |
| --- | --- | --- | --- |
| **HeroUI 3.2.9** | Apache-2.0 on npm, on the `v3` LICENSE file, and in the GitHub API (default branch is `v3`). No NOTICE file ships, so attribution in a third-party licences file is enough. | Accessible primitives (React Aria Components) and CSS-variable tokens that can be scoped to a part of the page. Sheet, Drawer and Modal cover "bottom sheet on phones, dialog on desktop". Buttons are pills by default (`rounded-3xl`). Card Studio itself (bot cards, accent-filled selected card, session rows, icon row with +N, bottom bar) is all custom work. **No chat parts at all**: message list, streaming Markdown, composer and tool/receipt cards all have to be built. Everything under "AI" in HeroUI's component list, including Markdown and CodeBlock, is Pro. | **Use.** It standardises focus, keyboard behaviour and overlays, which v7's acceptance tests check closely (`aria-expanded`, focus staying on the disclosure, sheet behaviour). |
| shadcn/ui (+ AI Elements patterns) | MIT (shadcn repo). AI Elements is now copy-in patterns in shadcn's docs with "no package to install". The old `vercel/ai-elements` repo shows NOASSERTION on GitHub and Apache-2.0 on npm, and it was due to be deprecated at the end of November 2026. | The team owns all the code, which suits a locked, fully custom look. It has a React Aria variant, so accessibility rests on the same base as HeroUI. AI Elements supplies the chat pieces HeroUI lacks (message scroller, prompt input, tool and confirmation patterns). | **Strongest alternative.** You give up upgrades and take on maintenance of copied code. Good to borrow *patterns* from even with HeroUI. |
| assistant-ui 0.15.40 | MIT | Strong chat primitives, but it brings its own thread runtime and state. The npm package also depends on `radix-ui`, `assistant-cloud` (a client for its hosted service) and `safe-content-frame`. That would duplicate the Pi session watch that the Bot DO already provides. | **No** for the shell. It would be a second source of truth for messages. |
| CopilotKit 1.92.1 | MIT | A full agent frontend and runtime: `@ag-ui/client`, `@a2ui/web_core`, `rxjs`, `lit`, `recharts`, and `@scarf/scarf` install analytics. It replaces too much of tinyBot and fights v7. | **No.** |
| OpenAI ChatKit | Apache-2.0 / MIT | Needs OpenAI-hosted sessions and a CDN script. | **No.** |
| Mantine 9.9.1 | MIT | A solid styled kit, but not Tailwind-based. Card Studio would still be custom. | Viable but has no advantage over HeroUI. |

On "agent-first": HeroUI's agent-first features in the free package are development aids for coding agents (MCP server, `llms.txt`, skills). The runtime agent UI (ChatMessage, ApprovalCard, PromptInput and so on) is Pro, sold as a one-time purchase with one year of updates and seat-based team plans. The Pro licensing page does not cover open-source redistribution. **Do not depend on Pro** in an open-source tinyBot. If Chen expected chat components "for free" from HeroUI, that expectation is wrong.

**How v7 fits:**
- **Per-bot colours:** possible, but the report's recipe is incomplete (see §5, finding 1).
- **Plus Jakarta Sans:** HeroUI sets no font family. I confirmed there are no font tokens in `@heroui/styles`. Set Tailwind v4 `--font-sans` and self-host the font. That works.
- **Flat surfaces:** set `--surface-shadow: none` (the default is a 1px ring plus a 2px shadow) and use `card--transparent` or `card--secondary`, which skip the shadow.
- **Pill actions:** already HeroUI's default.
- **Accent-filled selected card:** needs a custom `.bot-card` class, because no HeroUI Card variant is filled with the accent. HeroUI's default accent is blue (`oklch(… 253.83)`), so it must be replaced, as v7 excludes blue.

**Churn:** HeroUI v3 has shipped breaking changes inside minor and patch releases: `Text`→`Typography` in 3.0.5, and the Radio/Checkbox/Switch composition change in 3.2.0. Pin exact versions and add visual regression tests for the four accents at both viewports.

---

## 3. Integration architecture: OpenUI inside replies in a HeroUI shell

### 3.1 Three lanes (agree with the report)
- **Shell:** HeroUI plus tinyBot components.
- **Authoritative in-chat UI:** fixed tinyBot components driven by Bot DO and Hub events. This covers the TaskCard, RunControls, stop receipt, MemoryReceipt with Undo/Restore, ApprovalPrompt, BlockedSend, model status, TaskSourceLabel and the delegation indicator.
- **Reply content:** the OpenUI `Renderer` inside the assistant bubble.

These are separate DOM subtrees. The authoritative lane is never inside the Renderer's subtree and never receives model data as props.

### 3.2 Content component library
- Use only `@openuidev/lang-core` (Worker and build) and `@openuidev/react-lang` (PWA). Do not install `react-ui`, `AgentInterface`, `@openuidev/assistant-ui` or the Gateway SDK.
- Keep the library to about 6–8 components, written in **Zod v4**. `defineComponent` calls `assertV4Schema` and throws on Zod 3 schemas, so with zod 3.25 import from `zod/v4`. Suggested set:
  - ReplyStack (root)
  - TextBlock
  - ReplyCard
  - Itinerary (reads `--bot-accent`)
  - OptionSelect (seat or option picker)
  - SimpleForm (text, select and date fields)
  - ComparisonTable
  - SuggestedReply
- **No** `action()` props, no Link or Image, no custom `actions`, no `functions`.
- Each component wraps HeroUI parts. Interactive ones call `useTriggerAction()(label, formName)` with **no third argument**. I confirmed in 1.3.0 that this path emits only `continue_conversation` with `params: {}`.
- Split the source three ways, as the report proposes:
  - `schema.ts`: pure Zod, no React.
  - `components.tsx`: PWA only.
  - A spec JSON generated at build time with `@openuidev/cli … --spec`.
- Add a **CI check** that regenerates the spec from the client library and fails on any difference. The Bot DO validates against the spec and the browser renders with the Zod library, so if they drift the DO will call a reply "valid" that the client cannot render, or the other way round.

### 3.3 The prompt: write tinyBot's own instead of the stock inline mode
I read `generatePrompt` in lang-core 1.3.0:
- The stock `inlineModeSection()` tells the model "When the user asks for changes, output ONLY the changed/new statements" and "the existing dashboard stays unchanged".
- `additionalRules` are appended *after* that section, so they cannot remove it. The report's fix of adding a rule saying "each reply is self-contained" would leave two contradictory instructions in the prompt.
- `inlineMode` affects only the prompt text, not the parser.

**Do this instead:**
- Set `inlineMode: false`, `toolCalls: false`, `bindings: false` and `editMode: false`, with no `tools`.
- Supply a tinyBot **`preamble`** that replaces the default. The default says "Your ENTIRE response must be valid openui-lang code — no markdown". The tinyBot preamble states the contract:
  - Answer in normal prose.
  - Optionally include **at most one** fenced `openui-lang` block that is a complete program starting with `root = ReplyStack(...)`.
  - Never assume an earlier reply's UI still exists.
  - Never imitate approvals, run controls, receipts or status.
- Generate this prompt at build time, give it a version stamp, and diff it in code review.

**Inject the prompt** through a Pi extension section. I confirmed in Cloudflare's Pi extensions page that a section's `render` "runs before each model request" and receives the conversation. Two refinements:
- **Snapshot the gate once per run.** `render` runs on every model request, including after each tool call. If it reads live gate state, the prompt can change in the middle of a run, which also breaks prompt-prefix caching. Record `replyUi: on|off` at run start, in DO SQLite, and have `render` read the snapshot.
- Use `tag: false` or a fixed key, and keep the section in a stable position so providers that cache prompt prefixes still can.

### 3.4 Streaming and splitting
- The Bot DO forwards assistant text deltas from `PiHarness.watch()` over the existing WebSocket. This is unchanged from round 1.
- The PWA accumulates the text and runs a shared pure `splitReply()`. It must:
  - split prose from the **single** `openui-lang` fence;
  - render prose with tinyBot's Markdown renderer. HeroUI's free package has none, so use a sanitising renderer with raw HTML disabled.
  - pass **only the fence body** to `<Renderer>`.
- **Why "only the fence body" matters:** I confirmed in lang-core that `stripFences()` **concatenates every fenced block in its input into one program**, and that when no block starts a program it can fall back to prose lines that look like statements (`name = …`). Passing the whole reply, or several fences, to one Renderer is therefore unpredictable. If a reply contains more than one `openui-lang` fence, the Bot DO marks it `invalid` and the reply falls back to text.
- **While streaming:** render the UI as a non-interactive preview (`aria-busy="true"`, controls disabled), then announce once when it is complete. Streaming re-renders inside an `aria-live` region would flood screen readers.

### 3.5 Validation and plain-text fallback (Bot DO)
At the end of the turn, the DO runs `parse`/`validate` from `lang-core` on the fence body against the spec. It also runs these **tinyBot checks**:
- The program has a root, and the root is `ReplyStack`.
- No `Query`, `Mutation`, `@`-action steps, `$` bindings or unknown functions.
- There is exactly one `openui-lang` fence and no `openui-js` fence.
- **No line in the model text begins with `]]>openui:`** (see §4, R5).
- Caps on component count, nesting depth, string length and total size.
- The reserved-label check (see §4, R3).

The DO stores the raw text, the segments, the verdict, the error codes and the library version, then sends a `REPLY_UI_VERDICT` event. Only `valid` makes the UI interactive.

When a reply is invalid:
- Show the prose and a neutral line saying "Interactive view unavailable".
- Never show the raw DSL.
- If the reply has no prose at all, offer **Retry**, which is an explicit resend in line with the PRD's no-auto-retry principle.

On Stop:
- Freeze the message, disable its UI and refuse its actions.
- The stop receipt comes only from the DO.

**Storage:** use separate DO columns for the raw text, segments and form state, not OpenUI's `buildMessage` format. The reason is in §4, R5.

### 3.6 Action flow back to the Bot DO
This agrees with the report's §3.4, with these additions:
- The PWA's `onAction` accepts only `continue_conversation` and **discards `params`**, including any `context`.
- The PWA sends `{type: "REPLY_ACTION", sessionId, messageId, actionId, label, formName, formState}`.
- The DO validates the following:
  - The message belongs to this session, has a valid verdict and was produced with the gate on.
  - The library version is current.
  - The label is **one of the labels actually present in that stored, validated program**. The DO re-derives the allowed labels and form field names from the stored AST, so a tampered client cannot invent an action.
  - The form fields are ones the program declared, and the values are bounded in size.
  - Run state: if the bot is busy, **reject**. Pi's `submit()` has `whenBusy`/`whenIdle` options, but queueing a click behind a running task surprises the user.
  - The `actionId` has not been used before.
  - A per-session rate limit.
- The DO then calls `harness.submit(text, {entry: {kind: "app.reply_action", data: {messageId, actionId}}})`. I confirmed this shape in the Pi docs.
- The resulting user bubble shows **exactly what was sent**: the label plus every form value. There are no hidden fields and no model-authored context. What the user clicks is what the user says.

### 3.7 Gating per connection and model
Agree with the report's capability record and its defaults:
- Off for custom endpoints and unknown models.
- Auto only for models on a tinyBot-measured allowlist.
- On only by explicit opt-in from the owner.
- The gate never switches connections.

Two corrections:
- **Circuit breaker:** "two consecutive invalid UI turns → suspend" is too sensitive. At 85.8% validity, two consecutive failures happen about 2% of the time on each pair of turns, so active users would see the gate flicker. Suspend only on a rolling window with a minimum sample, for example at least 20 UI turns with validity below 90%. Keep a "two consecutive failures" rule only for the first ten turns after enabling.
- **Gate inputs:** key the record by `(connectionId, modelId, libraryVersion, promptVersion)`. A new prompt or library version invalidates earlier evidence.

### 3.8 Where things run on Workers
- **Build (Node):** generate the spec and the prompt, with telemetry disabled.
- **Bot DO:**
  - Run `lang-core` `parse`/`validate`, the splitter, the verdict, action validation and the prompt section.
  - `lang-core` 1.3.0 has no runtime dependencies. It lists `zod` and an optional `@modelcontextprotocol/sdk` as peer dependencies.
- **Browser:** `react-lang` `Renderer` and the HeroUI components.

Never import `react-lang` into the Worker. Add a `wrangler dev` smoke test.

---

## 4. Authority and security rules for model-generated reply UI

I endorse the report's R1–R15 with these changes and additions. They are the rules to write into the PRD.

**R1. Lanes.** As in the report: separate DOM subtrees, `data-tinybot-origin="model"` on the reply subtree, authoritative components never inside it. Reply UI never takes up the run bar, the receipt slot, the header or the composer.

**R2. Content-only vocabulary.** The library has no component shaped like an approval, run control, receipt, status, pin, access or model-connection control. It has no Link, Image, IFrame or HTML component, and no lock, shield, status-dot or check icons.

**R3. Reserved labels, enforced by the server, not just the prompt.**
- The DO's validator normalises every string prop on interactive components: NFKC, case-fold, strip zero-width characters, and map confusable characters.
- It rejects the program, or downgrades it to text, if a label matches the reserved list: Approve, Allow, Deny, Pause, Resume, Stop, Undo, Restore, Open Model, Reconnect, Pin, Unpin, Pair, "Nothing ran", "Remembered", and their variants.
- Headings in non-interactive cards may not impersonate receipts either: "Remembered", "Stopped", "Approval needed", "Nothing ran".

The report leaves this to "a prompt rule and tests". That is not enough.

**R4. A click is a user message, not consent.** This is the gap I most want closed. A model-drawn "Yes, send it" becomes "User clicked: Yes, send it", and the model may then call tools set to **Allow**. A prompt injection can therefore get from "draw a button" to "the user agreed" in one click. The rules:
- (a) Reply-action turns carry `entry.kind = "app.reply_action"`, and the Hub broker sees that origin.
- (b) Tools set to Ask still require the authoritative ApprovalPrompt. A reply click never counts as an approval.
- (c) The user bubble shows exactly what was sent (§3.6).
- (d) Consider making "requires Ask" the default for side-effecting tools in the first turn after a reply action. This is a question for Chen (Q4).

**R5. Message-marker injection.** OpenUI's message protocol uses marker lines (`]]>openui:content`, `]]>openui:context`, `]]>openui:end`, `]]>openui:scripts`). `react-lang`'s Renderer parses any `response` with `parseMessage`. If model output containing such lines were stored with `buildMessage`, or passed to the Renderer, the model could forge "context" or form state, or truncate the message. The rules:
- Do not use `buildMessage`/`parseMessage` for storage.
- The DO marks a reply invalid if any line starts with `]]>openui:`.
- The PWA passes only the validated fence body.
- `openui-js` fences, which carry script bundles meant for tool-backed runtimes, are rejected.

The report suggested `buildMessage` as one option and does not mention this risk.

**R6. Links.**
- There is no `open_url` in v1, and the PWA's `onAction` drops it.
- If links are added later:
  - Accept only `https:`, with no credentials and no private or IP hosts.
  - Show the full destination host in the UI.
  - Open through an interstitial with `noopener,noreferrer`.
  - The Renderer never opens URLs itself; the app decides.
- Model-written Markdown links in prose need the same treatment. The prose renderer should show the destination host and must not autolink `javascript:` or `data:` URLs.

**R7. No `toolProvider`, no Query/Mutation.**
- Never pass `toolProvider`.
- Set `toolCalls:false` and `bindings:false`.
- The DO rejects any AST containing them.
- CSP for the PWA: `default-src 'self'; script-src 'self'; connect-src 'self' wss://<own origin>`, plus `font-src 'self'`.

**R8. Telemetry.** I checked the code, and the facts are slightly different from the report's description:
- **Install time.** `lang-core` has `postinstall: node ./postinstall.cjs`, which is on by default. Beyond setting `DO_NOT_TRACK=1` and `OPENUI_TELEMETRY_DISABLED=1` everywhere, **block lifecycle scripts structurally**. Use pnpm, which does not run dependency install scripts unless they are allow-listed, or `npm ci --ignore-scripts`. Do not rely on everyone remembering the environment variables.
- **Runtime telemetry lives in `lang-core` itself, not only in `@openuidev/observability`.** It includes a PostHog capture URL (`dgoeivjus9jfp.cloudfront.net`) and an embedded key. It samples `generateSystemPrompt` and `parse` at 10% when enabled, and on Node it hashes the git origin. It is opt-in: it needs `OPENUI_RUNTIME_TELEMETRY_ENABLED` to be truthy, and either disable variable turns it off. Its runtime detection returns no environment on workerd (it detects the `WebSocketPair` global) and does nothing in browsers. **It cannot turn on inside the Bot DO.** It *can* turn on in Node build steps if someone sets that variable. CI should assert that the variable is unset.
- Record all of this in the supply-chain notes. Pin exact versions of `lang-core`, `react-lang`, `devtools` and `observability`.

**R9. Devtools CDN.** Confirmed in `react-lang@1.3.0`:
- When `process.env.NODE_ENV === "development"`, it dynamically imports `@openuidev/devtools`, which loads `cdn.jsdelivr.net/npm/@openuidev/devtools@0/...`.
- It also calls `publishLibrary` whenever `NODE_ENV !== "production"`.
- The package declares `index.mjs` as having side effects, so tree-shaking will not remove the block.

Rules:
- Alias `@openuidev/devtools` to a stub in **every** Vite mode.
- Keep CSP active in development as well.
- CI should grep the production bundle for `jsdelivr`, `thesys`, `openui.com`, `cloudfront` and `posthog`, and fail on any match.

**R10. No hosted services.** Do not use `generateSystemPrompt({cloud:true})`, the Gateway (`api.thesys.dev`), Autofix or OpenUI Cloud. Remove them from any copied example. Prompts, replies and form state go only to the bot's selected connection and to the owner's DO SQLite.

**R11. Prompt injection posture.** As in the report: enforcement is structural (R1–R7), never "the prompt says don't". The test suite includes injected pages and files that ask for fake Approve/Stop/Undo controls, links, markers, Query/Mutation, oversized forms, and confusable-character labels.

**R12. Versioning and staleness.** As in the report (R14 there). Actions from messages built with an old library version are refused; those messages are re-validated or shown as text.

---

## 5. Errors, unsupported claims and weak spots in the round-2 report

Overall the report is careful, and almost every fact I spot-checked is right (see the list at the end). The problems are in the implementation advice.

### Findings that change the design

1. **The per-bot theming recipe only half works.** The report suggests overriding `--accent` and `--accent-foreground` (and `--focus`) on `[data-bot="sunny"]` and calls this "simpler than a full custom theme". In `@heroui/styles@3.2.9`, `variables.css` computes `--accent-hover`, `--accent-soft`, `--accent-soft-foreground`, `--accent-soft-hover` and `--focus` from `var(--accent)` on `:root`, `.light` and `[data-theme=…]`. CSS resolves `var()` where a property is declared, so descendants inherit values already computed from the **blue** default. Overriding `--accent` lower in the tree leaves hover states, soft chips and focus rings blue inside Sunny's scope. The fix is one of these:
   - re-declare the derived tokens in the `[data-bot]` rule (copy the "calculated colours" block);
   - put the `[data-bot]` attribute on an element that also carries `data-theme="light"`, so the theme block is recomputed there with the bot's accent winning the cascade.

   This affects SH-11, SH-14 and SE-09 and must be part of the spike-1 contrast checks. The report's note that 3.2.5 "fixes theme tokens in nested `data-theme` scopes" is accurate, but it applies to nested `data-theme`, not to overriding a single variable.

2. **The inline-mode fix would leave contradictory instructions in the prompt.** See §3.3. `additionalRules` are appended after the stock inline section, which says "output ONLY the changed/new statements". The report's R3 also keeps `inlineMode:true`. The right approach is `inlineMode:false` plus a tinyBot `preamble`. The report did correctly spot the stale "existing dashboard" wording, which is good.

3. **Multiple fences and prose that looks like code.** The report's splitter would hand each fenced block to its own `<Renderer>`. lang-core's design treats all fences as one program, and the stock prompt even encourages splitting statements across fences. Each block would then fail on its own (`no-root`). There is also a fallback that parses prose lines shaped like statements. Limit replies to one fence and pass only its body (§3.4).

4. **Message-marker injection and the `buildMessage` storage option.** The report does not mention this (§4, R5).

5. **"A reply click is a user turn" is treated as fully safe.** It stops direct tool calls, but not *manufactured consent* for tools set to Allow (§4, R4). The report's "Consequences" paragraph overstates what the design guarantees.

6. **The action check trusts the label the client sends.** The DO should derive the allowed labels and fields from the stored, validated AST and reject anything else (§3.6). The report checks only size and characters.

### Moderate
7. **The telemetry picture is incomplete.** The report attributes dormant runtime telemetry to `@openuidev/observability` and `react-lang`. The PostHog client and key are also in `lang-core`, the package that goes into the Worker. It is inert on workerd, as the code shows, and the report should have said so, because that answers Chen's likely question. The report also relies only on environment variables for install telemetry. Blocking lifecycle scripts is the sturdier control.
8. **The circuit breaker is too sensitive** at real-world validity rates (§3.7).
9. **The gate should be snapshotted per run, not per request** (§3.3). The report says `render()` decides "per request", which allows the prompt to change in the middle of a run and breaks caching.
10. **HeroUI has no Markdown component in the free package, and the chat surface is not costed.** The matrix notes this in CH-01, but the spike plan and the verdict ("ordinary app work") understate it. The message list, auto-scroll, streaming Markdown with sanitising, and the composer are real work. Borrowing AI Elements patterns (MIT) is the cheapest route.
11. **Accessibility during streaming** is not addressed: no `aria-busy`, and no single announcement on completion.
12. **assistant-ui's runtime dependencies** are not mentioned: `assistant-cloud`, plus `radix-ui` regardless of the CLI flavour. The report flags `@scarf/scarf` for CopilotKit but not this. It does not change the verdict.

### Minor
13. Peer dependencies: `react-lang` also lists optional `react-native`. `@openuidev/assistant-ui` 0.2.2 requires `react-ui <0.21` and `ai ^6||^7`. These are irrelevant if tinyBot avoids those packages, which it should.
14. On GitHub, `vercel/ai-elements` reports its licence as NOASSERTION, while npm `ai-elements` says Apache-2.0. The repo is not archived and was pushed to on 14 December despite the deprecation notice. This does not matter for tinyBot, which would copy MIT shadcn patterns.
15. The bundle measurements are the report's own and I did not reproduce them. The +32 KB gzip for Button alone is mostly React Aria's shared core, so the marginal cost of each extra component is small. Treat the figure as a one-off base cost, not a per-component cost.
16. The report lists `BRIEF-ROUND2.md` as an input. The file is `OPUS-BRIEF-ROUND2.md`.

### Verified as correct
- **HeroUI versions:** `@heroui/react` and `@heroui/styles` 3.2.9, published 8 December 2026. Dist-tags `rc` 3.0.0-rc.1 and `alpha` 3.0.0-beta.2.
- **HeroUI peer dependencies:** exactly as stated (react ≥19, react-aria ^3.54.0, react-aria-components ^1.23.0, tailwindcss ≥4, @internationalized/date).
- **HeroUI licence:** Apache-2.0 (npm, the `v3` LICENSE file, GitHub API). 31,436 stars. v3 stable in March 2026.
- **HeroUI release notes:** 3.2.5 nested `data-theme`/shadow-DOM fix (8 September), 3.0.5 Text→Typography, 3.2.0 composition change.
- **HeroUI Pro and free components:** Sidebar, AppLayout and the entire AI section (ChatMessage, ChatConversation, PromptInput, ApprovalCard, AgentProgress, Markdown, CodeBlock and others) are Pro. Sheet is free. Pro is a one-time purchase with one year of updates.
- **HeroUI defaults:** default accent is blue; surface shadow token; Card radius `min(32px, var(--radius-3xl))`; Button `rounded-3xl`, `h-10` (`md:h-9`); no font family set.
- **OpenUI packages:** `lang-core` and `react-lang` 1.3.0 (7 December), MIT, `lang-core` with no runtime dependencies. `react-lang` depends on `devtools ^0.3.2` and `observability ^0.0.4`. `react-ui` 0.20.6 (15 December).
- **OpenUI code paths:** the devtools auto-mount gate and jsDelivr loading; `useTriggerAction(label)` producing `continue_conversation`; the `toolProvider` prop; `useStateField`, `reactive` and `Renderer` exports; `generateSystemPrompt({library, promptOptions})`; the Gateway dropping `inlineMode` and other options.
- **Cloudflare Pi docs:** a Pi section's `render` runs before each model request; `harness.submit(…, {entry:{kind, data}})`; Pi Durable is experimental, with a one-way storage format change at Pi 1.8.
- **Other packages:** shadcn CLI 4.24.1 (MIT); assistant-ui 0.15.40 (MIT); CopilotKit 1.92.1 (MIT) including `@scarf/scarf`; Mantine 9.9.1; react-aria-components 1.23.0 (Apache-2.0); GitHub star counts within a few of the report's figures.
- **AI Elements:** moving to shadcn, with deprecation announced for the end of November 2026.

---

## 6. What to spike first, with exit criteria

**Order: spike 0 → spike 1 and spike 2 in parallel → spike 3.** About 9–12 working days in total.

**Spike 0: run state and the authoritative lane (2–3 days). Same as round 1, and still first.**
- Scope:
  - `PiHarness` in a Bot DO, watched over the existing WebSocket.
  - TaskCard, RunControls, stop receipt, MemoryReceipt, BlockedSend and ApprovalPrompt as fixed components.
  - Reload and replay, Pause at a tool boundary, and the `beforeTool` approval park.
- **Exit criteria:**
  - Reloading mid-run rehydrates the card.
  - Pause holds past the expected completion time.
  - Stop leaves only a stop receipt, with no later success.
  - The receipt appears only in the originating session (PRD conversation acceptance 3–5, session acceptance 4).

**Spike 1: HeroUI Card Studio shell (2–3 days).**
- Scope:
  - Vite, React 19, Tailwind v4 and HeroUI 3.2.9, pinned. Plus Jakarta Sans self-hosted.
  - Two bots: cards, session disclosure, icon row with +N, mobile bottom bar and sheet, Theme switching.
  - Build the per-bot scope **with the derived-token fix** (§5, finding 1).
  - A minimal chat surface: message list, sanitising Markdown and composer.
- **Exit criteria:**
  - PRD navigation acceptance 1–2 and session acceptance 1–3 pass.
  - Automated checks at 1440×900 and 390×844, for all four accents, show **no blue anywhere** in hover, focus or soft states.
  - Ink-on-accent text is ≥4.5:1 and icons ≥3:1.
  - Keyboard: focus stays on the disclosure, and `aria-expanded` and the accessible name change.
  - Gzip size of JS plus CSS is recorded.
  - If the team needs more than about 30% custom overrides of HeroUI component CSS, re-evaluate shadcn on its React Aria base.

**Spike 2: OpenUI reply path end to end (3–4 days).**
- Scope:
  - The library (§3.2) with the CI spec-drift check.
  - The tinyBot `preamble` prompt (§3.3).
  - The Pi section with a per-run snapshot.
  - The splitter, preview, DO verdict, fallback, storage and replay.
  - The action path with AST-derived label checks.
  - Stop in the middle of a stream.
  - `lang-core` running in `wrangler dev`.
- **Exit criteria:**
  - On one strong model: at least 95% valid over 40 prompts × 2 runs.
  - 100% of invalid or multi-fence or marker-bearing replies show prose or "Interactive view unavailable", never raw DSL.
  - Reload restores form state.
  - Tampered `REPLY_ACTION` requests (invented label, extra field, stale version, busy session, replayed `actionId`) are all rejected.
  - Measured: prompt tokens added per turn, time to first card, and DO CPU per parse.

**Spike 3: gating, security and supply chain (2–3 days).**
- Scope:
  - Run the same prompt set on each real connection: the AI Gateway default model (including `@cf/deepseek-ai/deepseek-v4.1-flash-1017` if that is the target), the ChatGPT legacy route, and one small custom model.
  - Compare tool-call accuracy against a baseline with the reply-UI section off.
  - Run the injection suite (§4, R11).
  - Audit the bundle and network.
- **Exit criteria:**
  - **Default-on** only for models at ≥95% validity with no statistically visible tool-call regression. Models below that stay opt-in or off.
  - Zero authoritative-looking controls or reserved labels reach an interactive state.
  - Zero reply clicks satisfy an Ask gate.
  - Zero third-party requests from the PWA in both production and dev modes.
  - The install log shows no lifecycle scripts run for `@openuidev/*`.
  - The production bundle contains no matches for `jsdelivr`, `posthog`, `cloudfront` or `thesys`.

---

## 7. Questions Chen should answer

1. **Chat parts.** HeroUI's chat and agent components are paid Pro. Are you happy for tinyBot to build its own message list, Markdown and composer, borrowing MIT shadcn AI Elements patterns? Or would you accept a commercial Pro dependency? I recommend building them.
2. **Library choice under pressure.** If spike 1 shows that HeroUI's styles fight Card Studio, may we switch the shell to shadcn on its React Aria base without reopening the decision?
3. **What the bot may draw.** Please confirm the first content set: cards, itinerary, option or seat picker, simple forms, comparison table and suggested replies. Links and remote images are excluded in v1.
4. **Reply clicks and tool permission.** May a click in a model-drawn reply lead to a tool set to **Allow** running without a further prompt? Or should the turn after a reply click always require Ask for side-effecting tools? This is a safety and product trade-off.
5. **Default models.** Which concrete models must render interactive replies at launch, for each of the three connections? Is "on by default only at ≥95% measured validity, otherwise opt-in, and off for custom endpoints" acceptable?
6. **Fallback.** When a reply has UI that fails validation and no prose, is a manual **Retry** enough? Or do you want one automatic text-only regeneration, which costs extra tokens?
7. **Telemetry stance.** Is this acceptable: OpenUI pinned, lifecycle scripts blocked, the devtools stub, a CI bundle audit, and dormant PostHog code present in `lang-core` but inert on Workers and in browsers? Or is any dependency that ships dormant telemetry code disqualifying?
8. **Visual distinction.** Are you happy for reply-UI buttons to look deliberately quieter than app controls (outline pills marked "Suggested"), even if replies look slightly less integrated? That styling is part of the anti-spoofing design.
9. **Form data.** May form values from replies be stored with the message under chat retention, and kept out of Memory unless the normal memory rules pick them up?


---

*Models: research by OpenCode 1.19.5 with `ollama-cloud/deepseek-v4.1-flash:1214`. Opinion by Claude Code 2.1.336 on Chen's MacBook Pro, model `claude-opus-5-5` (confirmed in the session init event and Opus's own replies; 11 helper replies from its web-fetch subagent used claude-haiku-5-5).*
