# tinyBot: alternatives to HeroUI

Research and review · 15 December 2026

**Chen's question (16 December 2026, 15:31):** "Without HeroUI, what other options would be suitable? Has Cloudflare or Vercel released a new UI framework?" Round 3 research by OpenCode with DeepSeek v4.1 Flash (1214); review and opinion by Claude Opus 5.5.

**Contents:** Opus verdict, shell recommendation and spike plan first, then the full research report, then the full Opus opinion.

## Opus verdict

**Without HeroUI, the best option is shadcn/ui on its React Aria base. HeroUI is still a sound choice, but it is no longer clearly ahead.**
- shadcn on React Aria matches what tinyBot needs from HeroUI: accessible behaviour, Tailwind v4 and colour tokens you can scope to each bot.
- The code lives in tinyBot's repo, so the Card Studio look can be exact.
- It now ships free chat building blocks: Message, Bubble, Message Scroller, Attachment and Code Block. HeroUI keeps all of these behind its paid Pro tier.

**Cloudflare: yes.** Cloudflare has a new open-source component library, **Kumo** (`@cloudflare/kumo`, MIT).
- It went public on npm on 3 February 2026. Version 2.0 shipped on 30 April and 2.21.0 on 14 December.
- It is usable, but it is built around Cloudflare's own dashboard look. It forces white text on primary buttons and has no chat components, so it ranks below shadcn and HeroUI for tinyBot.

**Vercel: nothing tinyBot can install.**
- Vercel's Geist docs describe a React component package, `@vercel/geistcn`, but it is not on public npm.
- What Vercel Labs did ship are a beta behaviour toolkit (**UI SDK**), a generative-UI framework that competes with OpenUI (**json-render**), and, yesterday, a Swift desktop framework (**Serena**).
- None of these is a web app-shell library.

---

## Opus: ranked alternatives to HeroUI for the tinyBot shell

I read v7's locked requirements as follows:
- Card Studio layout.
- Four per-bot accents, all light enough to need **Ink text on fills**. White text is ruled out because Mint Deep with white is only 3.12:1.
- **No blue anywhere.**
- Flat surfaces, pill-shaped actions and Plus Jakarta Sans.
- A bottom sheet on mobile, checked with `aria-expanded` and `aria-current`.

### Ranking

| # | Option | Licence / maturity | v7 fit | Chat parts | OpenUI reply components |
| --- | --- | --- | --- | --- | --- |
| **1** | **shadcn/ui, React Aria base** (CLI 4.24.1) | MIT. About 130.7k stars. The CLI has about 19M weekly downloads. You own and maintain the copied code. | **High.** The default palette is neutral, with no blue to remove. Per-bot colours work by overriding `--primary`, `--primary-foreground` (set to Ink) and `--ring` on a bot wrapper; each is a single variable, read directly by utilities. Pills and flat cards are just edits to your own code. The Sidebar collapses into a Sheet on mobile. | **Best of all candidates, though thinner than the report suggests.**<br>• `Message` and `Bubble` are plain layout `div`s with only a `cn` dependency.<br>• The real value is in Message Scroller (scroll anchoring while text streams) and the AI Elements Prompt Input, Tool and Confirmation patterns.<br>• Streaming Markdown still has to come from Streamdown or a sanitising renderer. | Yes. The reply components reuse the shell's own code. |
| **2** | **HeroUI 3.2.9 (stay)** | Apache-2.0. 31.4k stars, 1.16M weekly downloads. Breaking changes have landed in minor and patch releases. | **Medium–high.** Accessible primitives and a good Sheet. The blue default has to be replaced, including the derived tokens, which is round-2 finding 1. | **None free.** Chat parts are Pro only. | Yes. Round-2 design. |
| **3** | **Cloudflare Kumo 2.21.0** | MIT. Public for about 10 months, with a major release (v2) already. APIs get deprecated and changed inside minor releases (details in §4). | **Medium.** It has a real Sidebar with a mobile drawer, LayerDialog with a mobile drawer, and a flat LayerCard. Against v7 it fights in four places, verified in the tarball:<br>• The **primary Button forces `!text-white`** on a background made by mixing the brand colour with 30% white. On Citron or Honey that is unreadable, and v7 requires Ink. You would have to override an `!important` rule or avoid the primary variant.<br>• `--color-kumo-brand-hover` is a **separate blue token** (`blue-700`), not derived from the brand colour. Overriding only the brand token leaves blue hover states. Link and info text are blue too, and `text-kumo-brand` is Cloudflare orange `#f6821f`.<br>• Text buttons are `rounded-lg`. There is no pill shape, only `circle` for icon-only buttons.<br>• The theme generator runs only inside Kumo's own repo. Consumers hand-write CSS against generated token names. | **None.** Its "Streaming UI" JSON catalog competes with OpenUI. | Yes. Leave the catalog unused. |
| **4** | **Mantine 9.9.1** | MIT. 32k stars, 4.5M weekly downloads. | **Medium.** Not Tailwind. Its provider must be used only once, at the root, so per-bot accents mean overriding CSS variables on each bot's wrapper. | None | Yes |
| — | Radix Themes 3.3.0 | MIT. No release since 31 Jan 2026. | No Drawer or Sheet, which is a PRD acceptance gap | None | Yes |
| — | React Aria Components, Base UI, Ark UI used directly | Strong behaviour layers | You build everything yourself. Only worth it if all three options above fail. | None | Yes |
| — | Chakra, MUI, Primer, Park UI | — | Their default looks or styling systems fight Card Studio | None | Yes |
| — | Geist components | Not public | Not assessable | — | — |

### Is HeroUI still the best choice?

It is still a **good** choice, and switching just because there are newer names would be churn. But round 2 recommended it at a time when shadcn's chat parts were "patterns to borrow". Now they are registry components on the same React Aria base. **The largest unbuilt piece of tinyBot is the chat surface**, and shadcn is the only option where that is free and in the same design system.

My position:
- If no HeroUI code exists yet, start with shadcn on React Aria.
- If HeroUI work has already started, stay on it and copy shadcn's Message Scroller and Prompt Input in.
- **When copying, rename tokens.** HeroUI's `--accent` is the brand colour. shadcn's `--accent` is the **hover/selected background**. Copied components will paint hover states in the bot's full accent unless the tokens are remapped.

Either way, decide with the one-day spike in §5, not on paper.

---

## Opus: what to spike or check first

My round-2 Spike 0 (run state and the authoritative lane) is still first and does not depend on the library. Then:

**Spike 1′: a one-day shell bake-off.** It replaces round-2 Spike 1 if no HeroUI code exists yet.

Build the **same slice** in shadcn (React Aria base) and in HeroUI 3.2.9, both with Tailwind v4 and self-hosted Plus Jakarta Sans:
- two bot cards (Sunny in Apricot, Pip in Mint Deep), with the selected card filled with its accent and Ink text;
- the session disclosure and the open row (`aria-current`);
- the icon row with +N;
- a chat header, a message list using Message Scroller and Streamdown with raw HTML off, and a composer;
- the mobile "Bots and sessions" bottom sheet at 390×844;
- one valid and one invalid OpenUI fence rendered with the same components.

Exit criteria (the same bar for both):
- PRD navigation acceptance 1–2 and session acceptance 1 pass.
- **An automated scan finds no blue** in hover, focus, soft or link states for all four accents at 1440×900 and 390×844.
- Ink on accent is at least 4.5:1, and icons at least 3:1.
- Focus stays on the disclosure.
- Count the lines of override CSS, the hours spent and the gzip size of JS plus CSS. Pick the lower-effort option. If they are close, prefer HeroUI, because Chen already chose it.

**Include Kumo only if Chen says Cloudflare alignment matters.** In that case, run a half-day check first: can the primary Button show Ink text on Citron, and can hover avoid blue, without `!important` overrides? If not, drop Kumo.

**Check (5 minutes):** whether the shadcn aria Drawer or the aria Sheet passes the bottom-sheet keyboard and focus checks, and use whichever does.

**Recheck in about a month:** whether `@vercel/geistcn` becomes public, and under what licence. It is not a blocker.

---

<div class="appendix"></div>

# Alternatives to HeroUI for the tinyBot app shell, and new UI from Cloudflare and Vercel

**Round 3 research report · 16 December 2026**
**Chen's question (16 Dec 2026 15:31, translated):** "Without HeroUI, what other options would be suitable? Has Cloudflare or Vercel released a new UI framework?"
**Context:** tinyBot's app shell is currently specified as HeroUI (or a similar agent-friendly UI library), with Thesys OpenUI for interactive UI inside bot replies; the reply-content layer is not being reopened here. The locked visual target is Direction 3, Card Studio (design v7 / PRD L212–L229 and addenda): rounded bot cards with subordinate session rows left of the chat sheet; one main colour per bot (Mint Deep `#17A673`, Apricot `#F6A35D`, Citron `#C0D956`, Honey `#E8BE47`); selected bot card fully filled with its accent and Ink `#1D2228` text; Plus Jakarta Sans; flat surfaces; pill actions; 390×844 mobile with bottom tabs and a "Bots and sessions" bottom sheet.

**Inputs read:** `RESEARCH-HEROUI-OPENUI.md`, `OPUS-OPINION-HEROUI-OPENUI.md`, `inputs/PRD.md` (Screens, Visual requirements, acceptance criteria), `inputs/BOT-SESSIONS.md`, and earlier-round files in this folder. The design v7 HTML and prototype were not modified; no file in `inputs/` was modified; only this report was added.

**Method and evidence labels.** Facts were checked on **16 December 2026 (UTC)** from primary sources: official docs/sites, official blogs/RSS/sitemaps, GitHub API/search and `ungh.cc` metadata, npm registry metadata and published tarballs, and licence files in tarballs. Stars, downloads and package versions are snapshots of that day. `[inference]` marks engineering judgement not run in a browser; `[unverified]` marks a claim I could not confirm from a primary source. Package size is unpacked npm package size, not bundle size. No benchmark or runtime test of these libraries was performed in this round.

---

## 0. Verdict for Chen

1. **Cloudflare has a new public UI component library: Kumo.** `@cloudflare/kumo` is **MIT-licensed**, built on **React + Base UI + Tailwind CSS v4**, with **54 component-registry entries (including charts/maps)**, three copy-in blocks, Figma plugin, CLI, AI schemas and a JSON "Streaming UI" catalog. Version **2.21.0** was published **14 December 2026**; the first public npm release (1.0.0) was **3 February 2026**, and 2.0.0 was **30 April 2026**; the GitHub repo has **4,386 stars** and about **977k weekly npm downloads** (8–14 Dec 2026). It is a **component library, not a full application framework**, and it has **no chat/message components**. I found no official Cloudflare blog post announcing it. [1][3][10][11][12][13][14]
2. **Vercel has not released a new publicly usable styled UI framework or component library as of 16 December 2026.**
   - Vercel's **Geist** docs now describe React components "published as `@vercel/geistcn`" (including Sheet, Drawer, Modal, Button, and about 80 `/geist/*` doc pages last modified 19–25 November 2026). But `@vercel/geistcn` is **not resolvable on public npm, unpkg or jsDelivr** (HTTP 404 on 16 Dec 2026), and there is no public GitHub repo, version, licence file or install evidence. It cannot be used or assessed for the shell today. [17][18][19][20]
   - What Vercel Labs does have that is new is adjacent, not a shell component library: **UI SDK** (`@ui-sdk/core`, `@ui-sdk/react` **0.1.0-beta.25**, 10 Dec 2026, Apache-2.0, 9,049 stars) is a beta "library of behaviors for agents" with framework adapters, not styled components; **json-render** (0.24.0, 9 Dec 2026, Apache-2.0, 20,126 stars) is a generative-UI framework competing with OpenUI, not a shell; **Serena** (repo created 15 Dec 2026, pre-1.0) is a Swift native desktop UI framework, not web; **AI Elements** is moving from Vercel to shadcn/ui (legacy package due for deprecation); **Streamdown** is a streaming Markdown renderer; **v0** is an app-building product, not a UI library. [25][26][27][28][30]
3. **If tinyBot moves off HeroUI, the best alternatives are:**
   - **#1 shadcn/ui on its React Aria base** (MIT; copy-in source; Tailwind v4; CSS-variable themes; 65–67 components per base; now includes message/chat primitives and AI Elements patterns; agent skills and MCP server). Best fit with locked v7 and the only candidate with strong, MIT-licensed chat/agent patterns. [32][33][34][35][36]
   - **#2 Cloudflare Kumo** (MIT; React 19 + Base UI + Tailwind v4; Sidebar with mobile drawer, responsive LayerDialog with mobile drawer, flat LayerCard; CLI and agent registry). The right choice if Chen wants Cloudflare's own library or an importable library with first-party tooling; caveats are its youth, frequent minor deprecations, no chat components, and a Cloudflare-flavoured default look. [1][4][6][7][8][9][10]
   - **#3 Mantine** (MIT; 9.9.1, 10 Dec 2026; 32,119 stars; mature, accessible, Drawer bottom sheet, but not Tailwind-based and its provider is root-only, so per-bot accents are a CSS-variable override exercise). [42]
4. **HeroUI remains a defensible choice.** Nothing found here invalidates round 2: HeroUI is still the most "batteries-included" accessible React component library of those examined, but its free package also has no chat components and all Card Studio work is custom. If Chen's reason for asking is a wish to avoid HeroUI's Pro paywall/churn or to align with Cloudflare, shadcn or Kumo answer that; if Chen simply wants a second opinion, the gap between HeroUI and the top alternatives is small, and shadcn is the strongest overall alternative.

---

## 1. Cloudflare and Vercel: new UI frameworks or component libraries?

### 1.1 How I looked

I checked, as of 16 Dec 2026: the official Cloudflare blog sitemap and post sitemaps (8,181 post URLs), Cloudflare blog search and RSS, the Cloudflare Developers sitemap, and GitHub orgs `cloudflare`, `vercel`, `vercel-labs`, `shadcn-ui` (repo search sorted by recent activity); npm registry metadata, tarballs and licence files; official docs/changelogs; and Vercel's sitemap and blog/changelog Atom feed. I also tried Bing for announcements. A "no post found" statement below means not found in those sources, not a guarantee that no private/internal announcement exists.

### 1.2 Cloudflare — Kumo is real, public and MIT-licensed

| Item | Verified value (16 Dec 2026) | Source |
| --- | --- | --- |
| What it is | "Cloudflare's component library for building modern web applications"; docs describe it as Kumo, Cloudflare's React component library | [1][10][11] |
| npm package | `@cloudflare/kumo` **2.21.0**, published **14 Dec 2026** | [11][12] |
| First release / majors | npm first version **1.0.0, 3 Feb 2026**; **2.0.0, 30 Apr 2026**; 64 published versions; roughly weekly-to-biweekly releases through 2.21.0 | [11][12] |
| Repository | `cloudflare/kumo`, created **30 Oct 2025**, last push **14 Dec 2026**, **4,386 stars**, 219 forks, not archived | [12] |
| Licence | **MIT** (npm metadata and `LICENSE`: "MIT License Copyright (c) 2026 Cloudflare, Inc."); GitHub API reports MIT | [10][11][12] |
| Downloads | **977,127** in week 8–14 Dec 2026 | [13] |
| Stack | **React 18/19**, **Base UI** (`@base-ui/react ^1.9.0`), **Tailwind CSS v4**, ESM-only; peers: `react`, `react-dom`, `@phosphor-icons/react`; optional peers `zod ^4`, `echarts ^6`; dependencies include `motion`, `shiki`, `d3-geo`, `react-day-picker`, `cn` | [10][11] |
| Components | **54 entries in the package's AI component registry** (including TimeseriesChart, GlobeMap, ChoroplethMap, SankeyChart, BubbleMap, Chart), plus 3 copy-in blocks (`PageHeader`, `ResourceListPage`, `DeleteResource`); the repo also has a Figma plugin with 37 component generators (AGENTS.md) | [10][11][12] |
| Theming | Semantic tokens (`bg-kumo-base`, `text-kumo-default`, `bg-kumo-brand`, `border-kumo-line`, etc.), Tailwind v4, CSS custom properties, `light-dark()` for mode; `data-mode="light|dark"` and `data-theme="kumo|fedramp"` on a parent element; themes can be applied to a section; theme generator config in repo | [2][10] |
| Mobile / overlays | `LayerDialog` is a responsive dialog with mobile drawer behaviour, nested drawers, sticky title, mobile action bar (2.14.0, 17 Sep 2026); `Sidebar` renders as a navigation drawer below `mobileBreakpoint` with inert/aria-hidden/Escape/focus handling, optional `fullScreenOnMobile`; Dialog was deprecated in favour of LayerDialog in 2.21.0; Toasty/Popover/Tooltip exist (LayerDialog uses Base UI's Drawer primitive) | [6][7][8] |
| Flat surfaces / fonts | `LayerCard` is the flat hairline card (tokens docs: `kumo-hairline` is "a border/ring colour to distinguish between flat surfaces where no shadow is present (i.e. LayerCard)"); no webfont is shipped, default standalone `--font-sans` is the system stack, so Plus Jakarta Sans must be set by the app | [2][9][10] |
| Accessibility | Base UI; Kumo docs state it handles ARIA roles/attributes, keyboard navigation and focus management, adhering to WAI-ARIA Authoring Practices; developer still supplies visible focus styling and labels | [5] |
| Agent / coding-agent features | CLI `npx @cloudflare/kumo` with `ls`, `doc`, `docs`, `add`, `migrate`, `ai`; shipped `ai/` usage guide and component registry; `@cloudflare/kumo/ai/schemas`; docs "Design skill" page; Figma plugin; "Streaming UI" JSON catalog with auto-generated Zod schemas and prompt generation | [3][4][10][11] |
| Chat components | **None found** in the registry/docs (no Message, Chat, Thread, Composer, PromptInput, Bubble, etc.). `CodeHighlighted` and Toast exist | [10][11] |
| Official launch blog | **Not found** in Cloudflare blog post sitemaps, blog search, RSS, Cloudflare Developers sitemap, or via Bing site search; announcement date/status **[unverified]** | [14] |
| Package weight | 2.21.0 tarball unpacked **7,717,835 bytes / 569 files** (includes charts, Shiki, Figma/CLI assets); supports subpath exports and CSS per component, `sideEffects` limited to CSS | [10][11] |

**What Kumo is, precisely.** It is Cloudflare's public React component library/design system implemented with Base UI behaviours and Tailwind v4 tokens — not a meta-framework, router, app shell, chat SDK, or hosted service. It ships primitives and some compositions (`Sidebar`, `LayerDialog`, `LayerCard`, `PageHeader` block, `ResourceListPage` block), not a Card Studio. Whether Kumo is the exact library behind every Cloudflare dashboard surface is not verified; the public README and docs only call it "Cloudflare's component library".

**Kumo's "Streaming UI" is a second generative-UI mechanism — not OpenUI.** Kumo has a catalog module (`createKumoCatalog`, `initCatalog`, `validateTree`, `resolveProps`, `evaluateVisibility`, `generatePrompt`) that validates an LLM-generated **JSON UI tree** against Zod schemas derived from Kumo's component types, supports dynamic data bindings, visibility conditions and actions with confirm dialogs. That is architecturally similar in purpose to OpenUI's language/renderer. If Kumo is chosen for the shell, tinyBot should use Kumo **only as a shell component library** and keep OpenUI as the reply-content layer; adopting both generative systems would create two authoring formats, two validators and two prompt contracts. [3]

**Fit for tinyBot.** Kumo is a credible shell substrate: React 19 + Tailwind v4, Base UI accessibility, a real responsive sidebar/drawer, a responsive dialog with mobile drawer, a flat card component, semantic tokens, and excellent coding-agent support (CLI registry + AI guide). The remaining Card Studio work (bot cards, session rows, icon rows, composer, chat messages, streaming Markdown, authoritative task/receipt components, Plus Jakarta Sans, exact four accents, accent-filled selected card with Ink text) is still tinyBot code, as with HeroUI. Kumo's default visual identity is Cloudflare's (blue brand token, grey surface hierarchy, FedRAMP theme available) and would need overriding; that is normal Tailwind token work, but it means the library's default theme is not the target design. Also Kumo is only ~10 months old at 1.0.0, has already had a major v2, and deprecates APIs inside minor releases (Dialog→LayerDialog in 2.21.0). Pin versions and run visual regressions. [6][10][11][12]

### 1.3 Cloudflare's other recent products — not shell UI frameworks

| Product | What it is / recent date | Why it is not a shell UI framework |
| --- | --- | --- |
| Cloudflare Agents SDK (`cloudflare/agents`, 6,271 stars) and `@cloudflare/ai-chat` **0.13.0** (15 Dec 2026) | Agent runtime on Durable Objects; AI chat persistence/resumable streaming/tools; React hooks `useAgent`, `useAgentChat`, `useVoiceAgent`; `@cloudflare/think` chat agent base | Backend + React state hooks, **no UI components or styles**; can pair with Kumo/shadcn. Relevant to tinyBot's Bot DO/Pi harness, not a visual library. [15][16] |
| Cloudflare OS (`cloudflare/cloudflare-os`, 11,983 stars, created 15 Apr 2026) | "Agent workspace built on Cloudflare Workers for creating documents, building apps, and running agents" | An application/product, not a reusable UI framework |
| vinext (`cloudflare/vinext`, 9,467 stars, created 24 Feb 2026) | Vite plugin reimplementing the Next.js API surface | Build/tooling, not a component library |
| Cloudflare computer (`cloudflare/computer`, 10,020 stars, created 5 Jun 2026) | Agent computer | Agent runtime/tool, not UI |
| RealtimeKit UI (`cloudflare/realtimekit-ui`, 79 stars) | Prebuilt UI components for Cloudflare RealtimeKit (video calls) | Niche real-time media UI, not a general app shell |
| Workers/Pages tooling | Hosting, runtime, static assets, Durable Objects | No new UI framework; deployment platform only |

No new Cloudflare **UI framework** beyond Kumo surfaced in the org search, npm search or docs sitemap.

### 1.4 Vercel — no new public styled UI framework/component library as of 16 Dec 2026

#### Geist: design system and fonts; React components documented but package not publicly resolvable

Vercel's **Geist** site has changed since round 2. Its introduction now says:

> "Geist provides the colors, typography, materials, layout, and React components behind Vercel's products. Components are published as `@vercel/geistcn`; icons, logos, and pixel icons as `@vercel/geistcn-assets`." [17]

The docs include component pages for Button, Modal, Sheet, **Drawer** ("renders as a bottom sheet on small viewports only"), Command Menu, Context Card, Context Menu, Copy Button, Destructive Action Modal, File Tree, JSON View, etc.; the sitemap has about 81 `/geist/*` URLs, with component pages last modified **19–25 Nov 2026**. The Sheet page documents `Sheet` with `side` and mobile guidance ("For a mobile-only bottom sheet, use Drawer"); the Drawer page documents tap-outside/swipe-down dismiss, focus trap, Escape/back handling. [17][18][19]

**But the package is not available on public npm.** On 16 Dec 2026: `https://registry.npmjs.org/@vercel%2Fgeistcn` returned 404 "Not found"; unpkg returned "Package not found"; jsDelivr failed to fetch version info; npm search for `geistcn` returned zero objects. There is no `vercel/geistcn` GitHub repo (404 via `ungh.cc`); `vercel/geist` also 404. Therefore, as of today, **version, release date, licence, install command and source availability for `@vercel/geistcn` are all [unverified]**. The only publicly verified Geist artefacts are the **fonts**: npm `geist` **1.10.0** (10 Dec 2026, **OFL-1.1**, repo `vercel/geist-font`, 3,833 stars); Geist Serif was announced 30 Oct 2026 and Geist Pixel 6 Feb 2026. The old third-party `@geist-ui/react` package is unrelated to Vercel and last published in 2022. [20][21][22]

**Assessment:** Vercel has documented a Geist React component library, including the exact mobile primitives tinyBot needs, but it is not publicly installable or licensable today. It cannot be recommended or used in a spike until the package, licence and support terms exist. If Vercel publishes it, it would be a serious design-system candidate (Vercel tokens, Sheet/Drawer, agent-readable `.md` docs), but it is also likely to carry Vercel's own visual identity, not Card Studio.

#### Vercel Labs UI SDK (a.k.a. UI SDK) — new, beta, behaviors-only, agent-first

| Item | Verified value | Source |
| --- | --- | --- |
| Packages | `@ui-sdk/core`, `@ui-sdk/react` (plus Vue/Svelte/Solid/Web Components/Angular adapters) **0.1.0-beta.25**, published **10 Dec 2026** | [26] |
| Licence / repo | **Apache-2.0**; `vercel-labs/ui`, created **26 Oct 2026**, last push 14 Dec 2026, **9,049 stars** (repo snapshot) | [26] |
| What it is | "A library of behaviors for agents to build and drive the next generation of user interfaces": focus/keyboard, selection, drag and drop, popups/layers, list virtualisation, stick-to-bottom, motion, gestures, preferences, canvas; adapters render parts in each framework; docs describe it as "in beta" | [26] |
| Agent features | README: "give your agent the UI SDK skill" (`npx skills@latest add vercel-labs/ui --skill ui-sdk`); docs "Work with Agents"; "made for agents" | [26] |
| Fit | **Not a component library**: no styled components, no Card Studio, no chat. It is a behavioural foundation on which agents write components. Beta APIs can change. Watch it; do not replace HeroUI/Kumo/shadcn with it for the shell now | [26] |

#### Vercel Labs json-render — generative UI framework (OpenUI's space, not the shell)

`@json-render/core` / `@json-render/react` **0.24.0**, published **9 Dec 2026**, **Apache-2.0**, repo `vercel-labs/json-render` created 14 Jan 2026, **20,126 stars**. It renders AI-generated JSON specs constrained to a catalog of components/actions across React/Vue/Svelte/Solid/React Native; catalog keeps generated UI predictable; no arbitrary code; streaming via SpecStream. It ships `@json-render/shadcn` with 36 prebuilt shadcn/ui components. This is a **generative-UI framework**, the same layer as Thesys OpenUI, not a shell component library. Chen has chosen OpenUI; do not add json-render to the shell, and do not run it alongside OpenUI. [27]

#### Everything else Vercel recently shipped — not a shell UI library

| Item | Verified value / date | Relation |
| --- | --- | --- |
| Vercel Labs Serena | `vercel-labs/serena`, created **15 Dec 2026**, 0 stars at snapshot; "pre-1.0 UI framework for building macOS, Linux, and Windows desktop apps in Swift" (Swift 6.4+, macOS 27+) | A **native desktop UI framework**, not web/React and not Rust; not applicable to the PWA or the Rust desktop node. [28] |
| Vercel AI Elements | `ai-elements` npm **1.9.1** (14 Oct 2026, Apache-2.0); repo 2,551 stars; README: "AI Elements is moving to shadcn/ui… will be deprecated at the end of November 2026 and replaced by AI Elements from shadcn/ui" | Moving to shadcn's copy-in patterns and not a Vercel package going forward; see §1 and §2. [25] |
| shadcn/ui | Separate `shadcn-ui` GitHub org/project (MIT); docs footer credits "shadcn at Vercel"; CLI 4.24.1 (4 Dec 2026) | Not a new Vercel-published framework (and not in the `vercel`/`vercel-labs` orgs), but the most UI-relevant project associated with Vercel; assessed as an independent shell candidate in §2. [33][36] |
| Vercel Streamdown | `streamdown` **2.8.3** (14 Dec 2026, Apache-2.0, 5,813 stars) | Drop-in `react-markdown` replacement for AI streaming Markdown; a useful companion for any shell's chat renderer, not a shell. [30] |
| Vercel AI SDK | AI SDK 7.1 in Vercel's feed, 3 Dec 2026 | Model/toolkit library, not UI. [23] |
| v0 | v0.app: "Build Full-Stack Web Apps with AI"; collaborative AI assistant to design/iterate/scale web apps | A product/design agent, not a UI framework or installable library. [24] |
| components.build | Repo `vercel/components.build`, 803 stars, created 18 Sep 2025, updated 10 Nov 2026; README says "open-source standard for building modern, composable, and accessible UI components", co-authored by Hayden Bleasel and shadcn, MIT per README | A specification, not a component library. [29] |
| vercel/eve, vercel/board, vercel/workflow | Agent framework (June 2026), agent message board (Oct 2026), workflow SDK | Agent/backend products, not UI component libraries. [31] |

**Answer to Chen's second question, plainly:** Cloudflare has released a new public UI component library (Kumo), not a complete framework. Vercel has not released a new publicly usable styled UI framework or component library as of 16 December 2026; its Geist React components are documented but not publicly installable, and its genuinely new UI-adjacent work (UI SDK, json-render, Serena) is not a replacement for the tinyBot shell.

---

## 2. Shell options compared

### 2.1 Versions, licences, adoption and stack

All package versions/dates are npm `latest` on 16 Dec 2026. Stars are GitHub repo snapshots (16 Dec); downloads are npm last-week 8–14 Dec 2026 [48]. `[inference]` assessments are marked in later tables.

| Candidate | Latest version & date | Licence | Stars / weekly downloads | Stack / styling layer |
| --- | --- | --- | --- | --- |
| **HeroUI** (current baseline) [47] | `@heroui/react` **3.2.9** (8 Dec 2026) | Apache-2.0 (3.x) | 31,438 / 1,155,691 | React 19, Tailwind CSS v4, React Aria Components 1.23, CSS vars/BEM, `data-theme`; Sheet/Drawer/Modal; no OSS chat |
| **shadcn/ui** [32][33][34][36] | CLI `shadcn` **4.24.1** (4 Dec 2026); `@shadcn/react` **0.3.1** (31 Aug 2026); `@shadcn/helpers` **0.3.0** (16 Oct 2026) | MIT (CLI, repo); @shadcn packages MIT | 130,722 / 19,082,717 (CLI) | Copy-in source + registry; **Base UI, Radix, or React Aria** bases; Tailwind v4 (v3 supported); CSS variables; Drawer, Sheet, Sidebar, Message Scroller, chat primitives; AI Elements patterns |
| **Cloudflare Kumo** [10][11][12][13] | `@cloudflare/kumo` **2.21.0** (14 Dec 2026) | **MIT** | 4,386 / 977,127 | React 18/19, **Base UI 1.9**, **Tailwind v4**; semantic CSS-var tokens; `data-theme` scoping; Sidebar, LayerDialog (mobile drawer), LayerCard, charts; no chat |
| **Radix Themes** [38] | `@radix-ui/themes` **3.3.0** (31 Jan 2026) | MIT | 8,935 / 1,968,129 | Styled Radix primitives (CSS + tokens, no Tailwind); nested `<Theme>`; React 16.8–19; no Sheet/Drawer; no chat; last release 11 months ago while `radix-ui` primitives are active |
| **React Aria Components** [39] | `react-aria-components` **1.23.0** (2 Dec 2026) | Apache-2.0 | 16,139 (adobe/react-spectrum) / 8,989,040 | Unstyled accessible React components; no CSS/themes/chat; Modal/Popover/Select/etc.; bottom-sheet drawer not a first-party primitive |
| **Ark UI** [40] | `@ark-ui/react` **5.40.3** (10 Dec 2026) | MIT | 5,514 / 1,657,564 | Unstyled, state-machine (Zag.js) components for React/Vue/Svelte/Solid; Drawer; no styling/chat |
| **Park UI** [46] | CLI `@park-ui/cli` **1.0.1** (20 Nov 2025); repo active Dec 2026 | MIT | 2,394 / — | Copy-in components built on **Ark UI + Panda CSS** (not Tailwind); `@park-ui/react` is private in repo, not npm; no chat |
| **Base UI** [41] | `@base-ui/react` **1.9.0** (9 Oct 2026) | MIT | 11,648 / 35,479,401 | Unstyled headless React primitives from MUI team; Drawer; used by Kumo and shadcn's Base base; no styling/chat |
| **Mantine** [42] | `@mantine/core` **9.9.1** (10 Dec 2026) | MIT | 32,119 / 4,491,654 | Styled React library, CSS modules + CSS vars, **not Tailwind**; Drawer (bottom), Modal; provider once at root; no first-party chat |
| **Chakra UI** [43] | `@chakra-ui/react` **3.38.0** (3 Nov 2026) | MIT | 40,802 / 2,577,639 | Styled components, Emotion runtime with a Panda-CSS-style theming API, CSS vars; Drawer; not Tailwind; no chat |
| **MUI (Material UI)** [44] | `@mui/material` **9.6.0** (23 Nov 2026) | MIT | 99,490 / 16,036,189 | Material Design, Emotion; nested `ThemeProvider`; Drawer/SwipeableDrawer; not Tailwind; no chat |
| **Primer React** [45] | `@primer/react` **38.49.0** (10 Dec 2026) | MIT | 3,957 / 59,772 | GitHub's design system; CSS modules/tokens; Dialog includes side-sheet/bottom-sheet examples; not Tailwind; no chat; small adoption |
| **Geist (Vercel)** [17][18][20][21] | Components `@vercel/geistcn` **not on public npm**; font `geist` **1.10.0** (10 Dec 2026) | Font OFL-1.1; component licence unknown/not published | Font repo 3,833 / — | Design system tokens + React components documented; Sheet/Drawer/Modal; Tailwind utility classes appear in docs examples; package unavailable |

### 2.2 shadcn/ui bases

shadcn docs expose three bases for (almost) the same component names. The `shadcn` skill reads `components.json` and detects the base library (`base`, `radix`, or `aria`). Each base compiles down to the corresponding primitive dependency and Tailwind classes; the code is copied into the app. [33][35][37]

| Base | Primitive dependency | Docs component count (sitemap entries) | Notable details (16 Dec 2026) |
| --- | --- | --- | --- |
| **base** | `@base-ui/react` (1.9.0, 9 Oct 2026) | 66 | New styles (`base-nova`); Drawer installs `@base-ui/react`; closest alignment with Kumo's Base UI foundation |
| **radix** | `radix-ui` (1.8.4, 7 Dec 2026) | 67 | Legacy/most familiar base; Drawer installs `vaul`; docs link per-component primitives |
| **aria** | `react-aria-components` (1.23.0, 2 Dec 2026) | 65 | Button, Sheet, Tooltip, Select, Sidebar etc. install `react-aria-components`; **the Drawer doc currently installs `@base-ui/react`** (and links Base UI's Drawer docs), i.e. the aria base is not 100% React Aria for bottom-sheet drawers as of 16 Dec 2026 |

shadcn's chat and agent layer:

- **Base components** now include `Message`, `Message Scroller`, `Bubble`, `Attachment`, `Code Block`, `Trace`, `Questionnaire`, `Marker`, plus `Drawer`, `Sheet`, `Sidebar`, `Dialog`, forms, etc. These are in the registry for each base. [32][36]
- **AI Elements** are copy-in *patterns* composed from shadcn components — Chat, Message, Prompt Input, Tool, Confirmation, Reasoning, Plan, Task, Queue, Context, Sources, Suggestion, Checkpoint, Subagent, etc.; "There is no package to install. The code is yours." The old Vercel `ai-elements` package is migrating here. [25][32]
- `@shadcn/react` **0.3.1** is an unstyled package (MIT, React >=19) exporting headless behaviour such as `MessageScroller` (scroll anchoring, following streamed output, preserving place on history load) and `Questionnaire`. It is a primitive, not a chat runtime. [35][36]
- Agent tooling: `npx skills add shadcn/ui`, CLI/MCP server, `llms.txt`, `shadcn info --json`, docs pages in `.md`, and registry support. [35]
- Theming: semantic CSS-variable pairs (`--background`/`--foreground`, `--primary`/`--primary-foreground`, `--card`, `--sidebar`, etc.) under `:root` and `.dark`, mapped into Tailwind utilities. Overriding those variables on an ancestor element (for example a bot card or chat wrapper) is standard CSS custom-property inheritance and should scope cleanly; I did not run this. [34]

### 2.3 Capability comparison

Ratings are my assessment against the PRD/design v7, not vendor claims. "Chat components" means first-party, open-source, currently available components for message lists/composer/streaming tools, excluding generic buttons/inputs.

| Candidate | Per-bot accent / nested scoped theming | Accessibility | PWA / mobile fit (bottom sheets/drawers) | Chat components (open source) | Maturity / activity | Fit with locked v7 (Card Studio) | OpenUI reply components |
| --- | --- | --- | --- | --- | --- | --- | --- |
| **HeroUI 3.2.9** | `data-theme` scopes supported; 3.2.5 fixed nested `data-theme` scopes; override `--accent`/`--accent-foreground`/`--focus` per bot; selected accent-filled card is custom CSS `[inference]` | **Strong** — React Aria Components | **Good** — Sheet (bottom, snap points, nested, iOS keyboard handling), Drawer, Modal, Tabs | **None in OSS**; Pro has ChatMessage, PromptInput, ApprovalCard, AgentProgress, Markdown, etc. (paid, not OSS) | High; weekly-ish patches; breaking changes have appeared in minor/patch; Apache-2.0 | **Medium** — accessible substrate + Tailwind; Card Studio, bot cards, session rows, chat all custom; default theme has shadows/blue accent to replace | **Yes** — round 2 design already wraps HeroUI primitives |
| **shadcn/ui (React Aria base; also Base/Radix)** | CSS vars override on any wrapper (`--primary`, `--primary-foreground`, `--card`, etc.); no provider/nesting API; straightforward per-bot scoping `[inference]`; selected accent card custom | **Strong** — React Aria Components for aria base; Base UI/Radix for others; Drawer on aria base pulls Base UI | **Excellent** — Sheet, Drawer (base/sheet/vaul), Sidebar with mobile sheet, Dialog; chat Message Scroller handles streaming anchors | **Yes** — `Message`, `Message Scroller`, `Bubble`, `Attachment`, `Code Block`, `Trace`, `Questionnaire`; AI Elements patterns: Chat, Message, Prompt Input, Tool, Confirmation, Reasoning, Plan, Task, Queue, etc.; MIT copy-in | Very high; CLI 19M weekly downloads; active; copy-in means app owns updates | **High** — Tailwind + tokens + full code ownership; exact Card Studio look achievable; no fighting library aesthetics; chat primitives/patterns available | **Yes** — copy-in components are ordinary React; easy small content library |
| **Cloudflare Kumo 2.21.0** | `data-theme` on a section is documented; themes override semantic tokens; per-bot accent via `--color-kumo-brand` etc. on wrapper or four custom themes `[inference]`; brand default is blue; `light-dark()` and selected card Ink text need care; focus token override | **Strong** — Base UI + WAI-ARIA practices; Kumo docs call out focus/contrast/labels as app responsibilities | **Excellent** — Sidebar mobile drawer (inert, Escape, focus, fullScreenOnMobile), LayerDialog mobile drawer + nested drawers + mobile action bar, Sheet-like overlays | **None** — no message/thread/composer; has CodeHighlighted, Toasty, Empty, Loader; JSON Streaming UI catalog is not a chat UI | Young but very active: public 1.0 Feb 2026, 2.0 Apr 2026, 2.21 Dec 2026; 4.4k stars, 977k weekly; minor-version deprecations | **Medium–High** — Tailwind v4 + Base UI + LayerCard (flat) + Sidebar/LayerDialog map well; but Cloudflare default identity and young API; Card Studio/chat still custom | **Yes** — Kumo components are React; wrap a small content library; **do not** also adopt Kumo's JSON catalog if OpenUI is the reply layer |
| **Radix Themes 3.3.0** | **Official nested `<Theme accentColor=...>`** with inheritance; accent colors are preset names, not arbitrary hex; exact accents need CSS-var overrides `[inference]`; no provider complexity | **Strong** — Radix primitives | **Weak/medium** — Dialog, AlertDialog, Popover, Select; **no Sheet/Drawer** in 3.3.0 package; mobile bottomsheet must be built | **None** | High historically, but 3.3.0 is 31 Jan 2026 and unchanged for ~11 months while primitives move; 8.9k stars | **Low–Medium** — no Tailwind, no drawer, preset palette; Card Studio custom; nested themes are its strongest point | **Yes** — React components; style overrides |
| **React Aria Components 1.23.0** | **None** — unstyled; you define all tokens/variables per bot | **Best-in-class** — Adobe React Aria behaviour/focus | **Medium** — Modal/Dialog/Popover/Menu/ListBox/Select etc.; no first-party bottom-sheet drawer; build it | **None** | Very high; active; 9M weekly; Apache-2.0 | **Medium** — maximum control and best accessibility, but you build *every* visual and overlay; large effort | **Yes** — style your own components; OpenUI wraps them |
| **Ark UI 5.40.3** | **None** — unstyled; CSS entirely yours | **Strong** — Zag.js state machines, ARIA | **Good** — Drawer with bottom placement, Dialog, Popover, Menu, etc. | **None** | Active; 5.5k stars; multi-framework | **Medium** — like RAC, a foundation not a shell; more work than HeroUI/Kumo/shadcn | **Yes** — unstyled React parts |
| **Park UI (CLI 1.0.1)** | Panda CSS tokens/semantic tokens; per-bot scoping via CSS vars/classes `[inference]`; no Tailwind | **Strong** — Ark UI | **Good** — Ark Drawer, Dialog etc.; copy-in components | **None** | Niche; 2.4k stars; CLI last published Nov 2025; repo active Dec 2026; Panda CSS not Tailwind | **Low–Medium** — different styling system (Panda), no chat, smaller ecosystem; would add a second styling approach | **Yes** — copy-in components |
| **Base UI 1.9.0** | **None** — unstyled; CSS yours | **Strong** — accessible headless primitives from MUI team; Kumo/shadcn use it | **Good** — Drawer, Dialog, Popover, Menu, Select; used under Kumo/shadcn | **None** | 11.6k stars; 35M weekly (dependency effect); latest release Oct 2026; active | **Medium** — foundation only; high effort; no visual identity | **Yes** — unstyled React |
| **Mantine 9.9.1** | Provider **once at root** ("should be used only once"); theme object/CSS vars; per-bot accent via overriding Mantine CSS vars on a subtree or per-component `color` props `[inference]`, not nested providers | **Good** — documented accessible components | **Good** — Drawer (bottom position), Modal, Overlay; mobile-friendly | **None first-party** in core; community chat packages exist (not evaluated) | Very high; 32k stars; 4.5M weekly; active Dec 2026 | **Medium** — mature and broad, but not Tailwind, root-only theme provider, Card Studio/chat custom; adds a separate CSS system | **Yes** — React components |
| **Chakra UI 3.38.0** | Root system (`defineConfig`/`createSystem`/`ChakraProvider`) and CSS vars on root (`cssVarsRoot`); no nested provider documented; per-bot accent by overriding CSS vars on subtree `[inference]` | **Good** — v3 accessible components, focus management | **Good** — Drawer component exists; Modal/Dialog; responsive props | **None** | Very high; 40.8k stars; 2.6M weekly; active Nov 2026 | **Medium–Low** — CSS-in-JS/Emotion, not Tailwind; root theming; custom still; no chat | **Yes** — React components |
| **MUI 9.6.0** | **Official nested `ThemeProvider`** ("You can nest multiple theme providers"); palette per theme | **Good** — mature, documented | **Good** — Drawer and SwipeableDrawer, Modal, BottomNavigation | **None** | Very high; 99.5k stars; 16M weekly; active Nov 2026 | **Low** — Material Design defaults and Emotion fight the flat Card Studio look; heavy; not Tailwind; custom still | **Yes** — React components |
| **Primer React 38.49.0** | Design tokens + `ThemeProvider`/color modes; nested scoping not verified; CSS modules/tokens | **Good** — GitHub design system; accessible Dialog/forms | **Medium** — Dialog docs include side-sheet and bottom-sheet examples; no dedicated Drawer found in package listing | **None** | Established but small outside GitHub; 4.0k stars; 60k weekly; active Dec 2026 | **Low** — GitHub product aesthetic, not Tailwind, low adoption; Card Studio custom | **Yes** — React components |
| **Geist (Vercel)** | Design tokens (`--ds-*`), fonts, materials; component theming docs not available (package missing) | Component docs mention focus traps/Escape, but package unverified | **Documented good** — Sheet (side/bottom/edge) and Drawer (mobile bottom sheet, swipe, focus trap); **unusable until package exists** | **None found** in docs | Design system/font mature; components [unverified] and not public | **Not assessable / unavailable** — package 404; licence unknown | n/a |

### 2.4 Candidate notes and v7 mapping

**shadcn/ui (React Aria base) — the strongest replacement.** It matches what round 2 identified as HeroUI's main advantage (React Aria Components accessibility) while giving tinyBot the source. Tailwind v4 utilities and CSS variables make the locked visuals straightforward: define `--bot-accent` and `--bot-ink` per bot wrapper, map `--primary`, `--primary-foreground`, `--ring` to them, use `font-sans` = Plus Jakarta Sans, flatten shadows, and custom `.bot-card` classes for the accent-filled selected state. The selected card can be a plain `<button>`/`Card` with full accent background and Ink foreground; the open session row uses white background, heavier title, check icon and `aria-current="true"` exactly as PRD L229/L235/L316 require. Mobile bottom sheet: use shadcn `Drawer` or `Sheet`; the docs' `Drawer` supports a bottom sheet and drag dismissal, and `Sidebar` has a mobile sheet variant. Chat: shadcn now has `Message`, `Message Scroller` (headless in `@shadcn/react` or styled registry component), `Bubble`, `Attachment`, `Code Block`, `Trace`, plus AI Elements patterns for Prompt Input, Tool, Confirmation, Reasoning, Plan, Task, Queue, etc. — enough to build tinyBot's chat UI. Caveats: you own copied code and must track upstream fixes; AI Elements patterns are compositions, not a supported runtime; pick the base (aria/base/radix) before installing components; the aria base's Drawer currently installs Base UI, so a "pure React Aria" claim needs a spike check; don't introduce a second message source of truth — Bot DO remains authoritative (round 2 §3.1). [32][33][34][35][36]

**Cloudflare Kumo — the credible Cloudflare-native library.** Kumo maps well onto the app shell: `Sidebar` (desktop rail + mobile drawer with focus/Escape/inert behaviour) can host bot cards/session rows; `LayerDialog` gives a responsive dialog with mobile drawer and nested drawer support (useful for pairing/Settings/approval dialogs); `LayerCard` is flat with a hairline; `Button`/`Tabs`/`Select`/`Switch`/`Toast` cover controls; charts are available but not needed for v7. `Tailwind v4` means the same styling approach as the rest of tinyBot. Kumo's semantic tokens are a single default `kumo` theme plus `fedramp`; per-bot colours would be implemented either as four custom theme blocks applied with `data-theme="bot-sunny"` on each wrapper (using Kumo's documented pattern of applying `data-theme` to a section and overriding only tokens that change) or by overriding `--color-kumo-brand` / `--color-kumo-focus` / text tokens on a wrapper; both are `[inference]` until tested. The Ink-on-accent selected card is custom CSS regardless. Kumo ships no chat components — tinyBot still builds message rows, Markdown/streaming rendering, composer and receipts, as with HeroUI (could borrow shadcn/Streamdown patterns, but keep one design system). Its `Streaming UI` catalog is a JSON generative-UI system and should not be used if OpenUI stays. Kumo's advantages over HeroUI: MIT vs Apache (no NOTICE friction either way), Base UI instead of React Aria, real Sidebar/LayerDialog compositions, CLI/agent docs; disadvantages: much younger, no chat components in any tier, Cloudflare default identity, 7.7 MB unpacked package with chart/Shiki dependencies (tree-shakable), API churn. [1][2][3][4][6][7][8][9][10][11][12]

**Mantine — mature third option.** Mantine 9.9.1 is a complete, accessible, well-documented library with a real bottom `Drawer`, Modal and many inputs; it would not block tinyBot. But it is CSS-modules/CSS-vars based rather than Tailwind, its provider is explicitly root-only (so per-bot theming is a CSS-variable override layer, not a nested provider), and there are no first-party chat components. Moving from HeroUI to Mantine would replace one styled system with another while still writing all Card Studio and chat components, and would split styling between Tailwind (if used for OpenUI/reply components) and Mantine. So it is a fallback, not a first pick. [42]

**Radix Themes — good nested theming, missing mobile/chat pieces.** Nested `<Theme accentColor="mint">` is a documented first-class feature, and Radix accessibility is strong. But the package has no Sheet/Drawer, accent colours are preset theme names (exact hex accents need variable overrides), it is not Tailwind, it has no chat components, and 3.3.0 is from 31 Jan 2026. For a PWA whose acceptance criteria explicitly test bottom sheets and dialogs, missing a drawer is a real gap. [38]

**Headless layers (React Aria Components, Ark UI, Base UI) — not shell alternatives on their own.** All three are excellent accessibility/behaviour layers, and HeroUI/Kumo/shadcn already sit on top of one of them. Choosing one directly means tinyBot writes every visual component, overlay and chat piece itself; that is more work than shadcn and gives no Card Studio shortcuts. They are still usable to build the OpenUI reply library, but there is no reason to add a second primitive layer alongside the shell library. React Aria Components has the strongest focus/keyboard reputation and no first-party bottom-sheet drawer; Ark UI has a good Drawer; Base UI has Drawer and is the foundation of Kumo and shadcn's base. [39][40][41]

**Park UI — niche.** Copy-in components on Ark UI + Panda CSS; MIT, 2.4k stars, repo active, but the CLI's last npm publish was Nov 2025, `@park-ui/react` is not published to npm (private workspace package), and it uses Panda CSS rather than Tailwind. It does not add chat components. Fine as a design reference for Ark UI; not a recommended shell move. [46]

**Chakra UI, MUI, Primer — not aligned with locked v7.** Chakra 3.38 and MUI 9.6 are big, mature libraries with Drawer components; MUI documents nested ThemeProviders. But Chakra's system is root-configured CSS-in-JS/Emotion (no nested provider), MUI's Material Design defaults and Emotion conflict with the flat, bespoke Card Studio look, and Primer is GitHub's product design system with low external adoption (~60k weekly downloads) and no dedicated drawer/Drawer component. All would require a custom Card Studio and chat layer anyway; none offers an advantage over shadcn/Kumo for this design. [43][44][45]

**Geist — cannot be assessed as a library yet.** The Geist docs show a thoughtful component set (Sheet with sides/edge, Drawer bottom sheet with swipe/focus trap, Button, Modal, etc.) and design tokens/materials; the docs even serve `.md` for agents. But without a public package, licence, version or source, none of that is deployable. Treat the component docs as a signal that Vercel is building a design system, not as an available option. The Geist font itself (OFL-1.1) is usable if wanted, but tinyBot already bundles Plus Jakarta Sans under OFL. [17][18][20][21]

### 2.5 Agent-friendly kits found

| Kit | Licence / version | What it actually gives tinyBot | Verdict |
| --- | --- | --- | --- |
| **shadcn/ui + AI Elements + skills** [32][35][36] | MIT; CLI 4.24.1; @shadcn/react 0.3.1 | Copy-in chat/agent components and patterns (Chat, Message, Message Scroller, Bubble, Attachment, Prompt Input, Tool, Confirmation, Reasoning, Plan, Task, Queue, Trace, etc.); `npx skills add shadcn/ui`; MCP server; CLI/`info --json`; llms.txt | **Best agent/chat pattern kit** for the shell if you accept copy-in maintenance |
| **Cloudflare Kumo CLI/AI** [3][4][10][11] | MIT; Kumo 2.21.0 | CLI `kumo ls/doc/docs/ai/add/migrate`; bundled AI usage guide; component registry; AI schemas; JSON catalog/Streaming UI; Figma plugin | **Excellent coding-agent ergonomics**; shell components only; do not use the JSON catalog alongside OpenUI |
| **Vercel Labs UI SDK** [26] | Apache-2.0; 0.1.0-beta.25 | Agent-first **behaviour** library (popups, layers, selection, lists, drag/drop, motion, gestures, stick-to-bottom) with React/Vue/Svelte/Solid/Web/Angular adapters and a skill; unstyled | Watch; **not** a shell/library replacement; beta |
| **Vercel Labs json-render** [27] | Apache-2.0; 0.24.0 | Generative-UI framework: catalogs, JSON specs, streaming SpecStream, React/Vue/Svelte/Solid/RN renderers, `@json-render/shadcn` (36 components) | Alternative to OpenUI, not the shell; Chen already chose OpenUI; don't mix |
| **HeroUI OSS dev aids / Pro runtime** [47] | Apache-2.0 OSS; Pro commercial | OSS: MCP server, agent skills, llms.txt, Markdown docs (development aids); Pro: runtime chat components; hosted Agents beta | Free package has **no chat UI**; Pro is commercial; unchanged from round 2 |
| **Cloudflare Agents chat hooks** [15] | Agents SDK OSS; `@cloudflare/ai-chat` 0.13.0 | `useAgentChat`/`useAgent`/`useVoiceAgent`, persistent messages, resumable streaming, tools; no visual components | Complements a shell; relevant to Bot DO/Pi harness; not a UI library |
| assistant-ui / CopilotKit / ChatKit | — | Rejected in round 2 for the shell (own chat runtimes/state or hosted sessions) | No change found that alters round 2's verdict; not re-evaluated as shell |

### 2.6 Can OpenUI reply components be built from these libraries?

**Yes, for every React option in the table** — OpenUI's `defineComponent` renderer accepts any React component, and the content library is meant to be a small set of tinyBot-owned components (round 2 §3.2). The differences are ergonomic, not architectural:

- **shadcn/ui:** wrap copied components; Tailwind classes and CSS variables read the active bot's tokens. Because the code is in the repo, the reply library can reuse the exact same primitives/styles as the shell. Good.
- **Kumo:** wrap `@cloudflare/kumo` components; they read Kumo tokens, so a bot-scoped token override themes both shell and reply card. Good, with the caveat not to use Kumo's JSON catalog for the same reply content.
- **HeroUI:** already designed in round 2 (`Card`, `Button`, `useTriggerAction`).
- **Radix Themes / Mantine / Chakra / MUI / Primer:** wrap their React components; styling and per-bot tokens vary, but no blocker.
- **RAC / Ark UI / Base UI:** wrap and style yourself; more work, full control.
- **Geist:** not buildable with the unavailable component package.

In all cases the round-2 rules stand: no `action()` props or Query/Mutation/bindings in the model library, no Link/Image, no authoritative controls inside the Renderer, and the Bot DO validates the fence against the same library spec. A shell change should not change OpenUI's server-side packages (`@openuidev/lang-core`) or the authority split.

---

## 3. Short ranked recommendation

**Recommendation if tinyBot leaves HeroUI: keep the decision reversible and pick one of these three. Ranking is for the locked Card Studio shell, not a general popularity ranking.**

1. **shadcn/ui on the React Aria base (with Base UI as the alternate base if Kumo's primitives are preferred).**
   - **Why:** It is the only option that combines (a) official React Aria accessibility with (b) Tailwind v4 + CSS-variable theming suitable for four per-bot accents, (c) full source ownership so Card Studio and the accent-filled selected card can be exact, and (d) a real open-source chat/agent layer (`Message`, `Message Scroller`, `Bubble`, `Attachment`, `Code Block`, `Trace`, AI Elements patterns). It has the largest community, MIT licence, agent skills/MCP, and no paid tier or runtime lock-in. [32][33][34][35][36]
   - **Cost/risks:** copy-in code is tinyBot's to maintain and update; choose the base before installing components; the aria base's Drawer currently pulls Base UI; AI Elements are patterns, not a supported chat runtime; `@shadcn/react` is 0.x. Run `shadcn diff`/upstream tracking in CI if possible. This is still "a library and framework" in the sense Chen asked (components + conventions + CLI), just sourced into the repo rather than imported.
   - **Why not default this as the only answer:** it is not from Cloudflare or Vercel and does not give a versioned component package; Chen asked about a "UI library and framework", and shadcn is a code-distribution model, which some teams prefer less than an installed package.

2. **Cloudflare Kumo (MIT, React 19 + Base UI + Tailwind v4).**
   - **Why:** It is the **only new, public, shell-capable UI library from Cloudflare or Vercel** as of 16 Dec 2026. It is MIT, actively released (2.21.0 on 14 Dec 2026), well adopted for its age (~977k weekly downloads), and has genuinely useful shell pieces: `Sidebar` with a proper mobile drawer, responsive `LayerDialog` with mobile/nested drawers, flat `LayerCard`, semantic tokens, and first-class coding-agent tooling (CLI registry, AI guide, AI schemas). If Chen's question is motivated by wanting Cloudflare's own library or an importable package with a vendor behind it, this is the answer. [1][3][4][6][7][8][9][10][11]
   - **Cost/risks:** no chat/message components at all; public only since Feb 2026 with a major v2 in Apr 2026 and deprecations in minor releases; Cloudflare default theme/brand is not Card Studio; per-bot theming via `data-theme`/token overrides needs a spike; the JSON catalog duplicates OpenUI's role and should be left unused; 7.7 MB unpacked package (tree-shaking required). [3][6][10][11][12]

3. **Mantine 9.9.1 (MIT).**
   - **Why:** The most mature and complete fallback among the remaining full component libraries: 32k stars, ~4.5M weekly downloads, active releases, documented accessibility, real bottom `Drawer`, Modal, inputs, tabs, menus. If the team does not want Tailwind-bound shadcn code or a young Cloudflare library, Mantine is the safest "boring" choice. [42]
   - **Cost/risks:** not Tailwind (CSS modules/CSS vars), provider must be used once at the root (no nested provider for per-bot accents; override Mantine variables on wrappers or pass per-component colour props `[inference]`), no first-party chat components, and Card Studio still fully custom. It adds a separate styling system if TinyBot uses Tailwind elsewhere.

**If Chen only wants a replacement that is "new from Cloudflare or Vercel":** Kumo is the only qualifying, usable library today; there is no Vercel equivalent (Geist components are documented but not on npm; UI SDK is beta behaviours; json-render is generative UI; Serena is native Swift desktop). **If Chen wants the lowest-risk overall switch from HeroUI:** shadcn/ui on React Aria is #1 and Kumo is #2; HeroUI itself remains a reasonable baseline, so a switch should be justified by a concrete dissatisfaction (licence/Pro adjacency, design control, Cloudflare alignment, or wanting chat primitives), not by the existence of newer names.

---

## 4. Risks and open questions for Chen

**Risks**

1. **Unclear reason for leaving HeroUI.** If the reason is the Pro paywall for chat components, note that **none** of the free shell libraries (HeroUI OSS, Kumo, Mantine, Chakra, MUI, Primer, Radix Themes) ships a full chat UI; only shadcn's MIT copy-in patterns/`@shadcn/react` MessageScroller and the AI Elements compositions fill that gap. Switching shell libraries for chat components alone will not remove the need to build the tinyBot chat surface.
2. **"Agent-first" can mean two different things.** Development-time agent support (CLI, registry, llms.txt, skills, MCP) is strongest in shadcn and Kumo; runtime agent UI is HeroUI Pro, assistant-ui, CopilotKit, AI Elements patterns, or OpenUI. tinyBot's runtime agent UI is already decided as OpenUI for replies; the shell is the app-owned surrounding UI. Confirm which meaning Chen intends.
3. **Kumo is young and moves quickly.** v1.0.0 Feb 2026 → v2.0.0 Apr 2026 → 2.21.0 Dec 2026; breaking changes at major and deprecations inside minor (Dialog→LayerDialog in 2.21.0). Pin exact versions, subscribe to changelog, and add visual regression tests for the four bot accents at 1440×900 and 390×844. No official blog announcement was found, so its support/longevity commitments are `[unverified]`.
4. **Kumo's per-bot theming is not tested here.** Scoped `data-theme` is documented for sections, and theme customisation is via generator config/CSS tokens, but the exact approach for four hex accents on cards, chat, focus rings and Ink-on-accent selected states must be prototyped. The default brand token is blue (excluded by PRD) and default focus/contrast tokens may need overriding. Same caution applies to any CSS-var override on shadcn/Mantine: verify in browser.
5. **Kumo's Streaming UI catalog competes with OpenUI.** Two generative-UI layers would duplicate prompts, validation and component schemas. If Kumo is adopted, use only its shell components and ignore `@cloudflare/kumo/catalog`/`ai/schemas` for reply rendering unless Chen reopens the OpenUI decision.
6. **Vercel Geist components are not a usable option today.** The docs advertise `@vercel/geistcn` but the package is 404 on public npm/unpkg/jsDelivr and no repo/licence/version exists. Do not plan around it; recheck later if Vercel announces it. Its licence and support model are unknown; do not vendor from docs.
7. **shadcn copy-in changes the maintenance model.** There is no runtime package to bump; security/accessibility fixes upstream must be merged. The base choice (React Aria vs Base UI vs Radix) should be made once; component docs show the aria base's Drawer using Base UI, so check the actual dependency tree. AI Elements are patterns, not a chat runtime; keep Bot DO/Pi as the source of truth and do not adopt assistant-ui/CopilotKit implicitly.
8. **Vercel Labs UI SDK and json-render are beta/overlapping.** UI SDK is 0.1.0-beta.25 and unstyled behaviours only; adopting it now adds a second behaviour layer and API churn. json-render is a generative-UI framework that would compete with OpenUI; switching or running both is out of scope and not recommended.
9. **Vercel Serena is irrelevant to the web shell.** It is a pre-1.0 Swift native desktop UI framework (created 15 Dec 2026); tinyBot's desktop node is Rust and the frontend is React/PWA. Do not let the "Vercel released a new UI framework" headline cause a detour.
10. **Licence/font hygiene.** Kumo is MIT (includes copyright notice); shadcn/Mantine are MIT; HeroUI 3.x is Apache-2.0 (attribution/NOTICE handling if used); Geist font is OFL-1.1; Plus Jakarta Sans is already bundled under OFL in the prototype. Record the chosen library's licence and copyright in the third-party notices; do not add a commercial Pro/Agents dependency without Chen's approval.

**Open questions for Chen**

- **Why move off HeroUI?** Licence, Pro paywall, release churn, inability to match v7, or a preference for Cloudflare/Vercel ownership? The answer changes the ranking: Cloudflare alignment → Kumo #1; design control/chat primitives → shadcn #1; "no copy-in, give me an importable mature kit" → Kumo or Mantine.
- **Does "framework" mean a component library (Kumo) or an app/meta-framework (Next.js-style)?** Neither Cloudflare nor Vercel has released a new public app/meta-framework for this purpose; Kumo is a component library, and Cloudflare's Agents SDK/vinext are backend/tooling.
- **Is a Cloudflare-first stack a requirement?** If yes, Kumo is the natural shell and can pair with `@cloudflare/ai-chat`/`useAgentChat` hooks while keeping the Bot DO/Pi harness. Confirm whether Kumo's Cloudflare visual identity is acceptable under the locked Card Studio styling.
- **What is the desired "agent-friendly" behaviour?** Coding-agent docs/CLI/skills (shadcn and Kumo are strong), or runtime agent/chat components inside the shell (only shadcn patterns or commercial HeroUI Pro; round 2 rejected assistant-ui/CopilotKit/ChatKit)? OpenUI remains the reply layer either way.
- **Are we willing to own copied component code?** If not, choose Kumo or Mantine. If yes, shadcn on React Aria is the best fit and gives the most control over the four accents and flat surfaces.
- **What are the acceptance bars for a switch?** Suggest a short spike (1–2 days) with one bot card + session row + chat header + composer + mobile "Bots and sessions" bottom sheet + Settings theme switch, rendered in all four accents with Ink text, at 1440×900 and 390×844, checking: contrast (Mint Deep 5.14:1 with Ink; others >7:1), focus visibility on accent, `aria-expanded`/`aria-current`/accessible names from PRD L235–L243, no horizontal scroll at 390px, and a valid/invalid OpenUI reply fence rendered with the same design system.

---

## 5. Sources (URLs consulted on 16 December 2026)

**Cloudflare — Kumo**
1. Kumo docs home — https://kumo-ui.com
2. Kumo Colors (tokens, mode, themes, theme generator) — https://kumo-ui.com/colors
3. Kumo Streaming UI (JSON catalog, schemas, validation, actions) — https://kumo-ui.com/streaming
4. Kumo CLI (registry, blocks, AI usage guide) — https://kumo-ui.com/cli
5. Kumo Accessibility — https://kumo-ui.com/accessibility
6. Kumo Changelog — https://kumo-ui.com/changelog
7. Kumo Sidebar — https://kumo-ui.com/components/sidebar
8. Kumo Layer Dialog — https://kumo-ui.com/components/layer-dialog
9. Kumo Layer Card — https://kumo-ui.com/components/layer-card
10. Kumo README, AGENTS.md, packaged LICENSE/package.json/CHANGELOG/registry via tarball — https://raw.githubusercontent.com/cloudflare/kumo/main/README.md ; https://raw.githubusercontent.com/cloudflare/kumo/main/AGENTS.md ; https://registry.npmjs.org/@cloudflare/kumo/-/kumo-2.21.0.tgz
11. npm registry, `@cloudflare/kumo` metadata (versions, dates, licence, dependencies, peer dependencies, size) — https://registry.npmjs.org/@cloudflare/kumo
12. GitHub API repository and releases — https://api.github.com/repos/cloudflare/kumo ; https://api.github.com/repos/cloudflare/kumo/releases?per_page=15 ; repository page https://github.com/cloudflare/kumo
13. npm downloads API, last week 8–14 Dec 2026 — https://api.npmjs.org/downloads/point/last-week/@cloudflare/kumo
14. Cloudflare blog and docs searches/sitemaps/RSS (no Kumo announcement found) — https://blog.cloudflare.com/sitemap.xml ; https://blog.cloudflare.com/sitemap-posts.xml ; https://blog.cloudflare.com/sitemap-posts-2.xml ; https://blog.cloudflare.com/sitemap-posts-3.xml ; https://blog.cloudflare.com/sitemap-posts-4.xml ; https://blog.cloudflare.com/sitemap-posts-5.xml ; https://blog.cloudflare.com/search/?q=kumo ; https://blog.cloudflare.com/rss/ ; https://developers.cloudflare.com/sitemap.xml ; https://developers.cloudflare.com/sitemap-0.xml
15. Cloudflare Agents SDK README (chat hooks, `@cloudflare/ai-chat`) — https://raw.githubusercontent.com/cloudflare/agents/main/README.md ; npm package search — https://registry.npmjs.org/-/v1/search?text=%40cloudflare&size=50
16. Cloudflare org repo snapshot and metadata — https://api.github.com/search/repositories?q=org:cloudflare+ui+in:name,description,readme&sort=updated&order=desc&per_page=12 ; https://ungh.cc/repos/cloudflare/agents ; https://ungh.cc/repos/cloudflare/cloudflare-os ; https://ungh.cc/repos/cloudflare/vinext

**Vercel — Geist, Labs products, adjacent items**
17. Geist Design System introduction — https://vercel.com/geist/introduction ; https://vercel.com/geist/introduction.md
18. Geist component docs — https://vercel.com/geist/sheet.md ; https://vercel.com/geist/drawer.md ; https://vercel.com/geist/button.md ; https://vercel.com/geist/colors.md ; https://vercel.com/geist/materials.md
19. Geist theming/installation and Vercel sitemap (lastmod dates; 81 `/geist/*` URLs) — https://vercel.com/geist/theming ; https://vercel.com/geist/installation ; https://vercel.com/sitemap.xml
20. `@vercel/geistcn` availability checks — https://registry.npmjs.org/@vercel%2Fgeistcn (404) ; https://unpkg.com/@vercel/geistcn/package.json (404) ; https://cdn.jsdelivr.net/npm/@vercel/geistcn/package.json (failed) ; npm search https://registry.npmjs.org/-/v1/search?text=geistcn
21. Geist font npm `geist` 1.10.0 (OFL-1.1), repo metadata, unrelated old package — https://registry.npmjs.org/geist ; https://ungh.cc/repos/vercel/geist-font ; https://registry.npmjs.org/@geist-ui/react
22. Vercel blog — "Introducing Geist Serif" (30 Oct 2026), "Introducing Geist Pixel" (6 Feb 2026) — https://vercel.com/blog/introducing-geist-serif ; https://vercel.com/blog/introducing-geist-pixel
23. Vercel blog/changelog Atom feed (recent posts; AI SDK 7.1 3 Dec 2026; no Geist components announcement) — https://vercel.com/blog/rss.xml
24. v0 product description — https://v0.app ; https://vercel.com/ai
25. AI Elements migration — https://raw.githubusercontent.com/vercel/ai-elements/main/README.md ; https://registry.npmjs.org/ai-elements ; shadcn AI Elements https://ui.shadcn.com/docs/ai-elements
26. Vercel Labs UI SDK — https://raw.githubusercontent.com/vercel-labs/ui/main/README.md ; https://ui-sdk.dev/docs ; https://registry.npmjs.org/@ui-sdk/core ; https://registry.npmjs.org/@ui-sdk/react ; https://api.github.com/repos/vercel-labs/ui ; https://ungh.cc/repos/vercel-labs/ui
27. Vercel Labs json-render — https://raw.githubusercontent.com/vercel-labs/json-render/main/README.md ; https://registry.npmjs.org/@json-render/core ; https://api.github.com/repos/vercel-labs/json-render ; https://ungh.cc/repos/vercel-labs/json-render
28. Vercel Labs Serena — https://raw.githubusercontent.com/vercel-labs/serena/main/README.md ; https://ungh.cc/repos/vercel-labs/serena
29. components.build — https://raw.githubusercontent.com/vercel/components.build/main/README.md ; https://api.github.com/repos/vercel/components.build
30. Streamdown — https://registry.npmjs.org/streamdown ; https://ungh.cc/repos/vercel/streamdown
31. Vercel/Vercel Labs/shadcn org repo snapshots — https://api.github.com/search/repositories?q=org:vercel+ui+in:name,description,readme&sort=updated&order=desc&per_page=12 ; https://api.github.com/search/repositories?q=org:vercel-labs+ui+in:name,description,readme&sort=updated&order=desc&per_page=12 ; https://api.github.com/search/repositories?q=org:shadcn-ui+ui+in:name,description,readme&sort=updated&order=desc&per_page=12

**shadcn/ui**
32. AI Elements overview and patterns — https://ui.shadcn.com/docs/ai-elements
33. shadcn component base docs (Base, Radix, React Aria; Button and Drawer examples) — https://ui.shadcn.com/docs/components/aria/button.md ; https://ui.shadcn.com/docs/components/radix/button.md ; https://ui.shadcn.com/docs/components/base/button.md ; https://ui.shadcn.com/docs/components/aria/drawer.md ; https://ui.shadcn.com/docs/components/radix/drawer.md ; https://ui.shadcn.com/docs/components/base/drawer.md
34. shadcn Theming — https://ui.shadcn.com/docs/theming.md
35. shadcn React/@shadcn, package imports, skills — https://ui.shadcn.com/docs/react/message-scroller.md ; https://ui.shadcn.com/docs/package-imports.md ; https://ui.shadcn.com/docs/skills ; https://ui.shadcn.com/sitemap.xml
36. npm registry `shadcn`, `@shadcn/react`, `@shadcn/helpers` ; GitHub repo metadata — https://registry.npmjs.org/shadcn ; https://registry.npmjs.org/@shadcn/react ; https://registry.npmjs.org/@shadcn/helpers ; https://ungh.cc/repos/shadcn-ui/ui
37. shadcn Changelog — https://ui.shadcn.com/docs/changelog

**Other libraries and comparisons**
38. Radix Themes — https://registry.npmjs.org/@radix-ui/themes ; https://registry.npmjs.org/radix-ui ; https://www.radix-ui.com/themes/docs/theme/overview ; https://www.radix-ui.com/themes/docs/components/theme ; repository https://ungh.cc/repos/radix-ui/themes
39. React Aria Components — https://registry.npmjs.org/react-aria-components ; https://ungh.cc/repos/adobe/react-spectrum
40. Ark UI — https://registry.npmjs.org/@ark-ui/react ; https://ungh.cc/repos/chakra-ui/ark
41. Base UI — https://registry.npmjs.org/@base-ui/react ; https://ungh.cc/repos/mui/base-ui
42. Mantine — https://registry.npmjs.org/@mantine/core ; https://mantine.dev/theming/mantine-provider/ ; https://ungh.cc/repos/mantinedev/mantine
43. Chakra UI — https://registry.npmjs.org/@chakra-ui/react ; https://chakra-ui.com/docs/theming/overview ; https://chakra-ui.com/sitemap.xml ; https://ungh.cc/repos/chakra-ui/chakra-ui
44. MUI — https://registry.npmjs.org/@mui/material ; https://mui.com/material-ui/customization/theming/ ; https://ungh.cc/repos/mui/material-ui
45. Primer React — https://registry.npmjs.org/@primer/react ; https://primer.style/product/components/dialog/ ; https://ungh.cc/repos/primer/react
46. Park UI — https://raw.githubusercontent.com/chakra-ui/park-ui/main/README.md ; https://raw.githubusercontent.com/chakra-ui/park-ui/main/package.json ; https://raw.githubusercontent.com/chakra-ui/park-ui/main/components/react/package.json ; https://raw.githubusercontent.com/chakra-ui/park-ui/main/packages/preset/package.json ; https://raw.githubusercontent.com/chakra-ui/park-ui/main/packages/cli/package.json ; https://registry.npmjs.org/@park-ui/cli ; https://registry.npmjs.org/@park-ui/panda-preset ; https://ungh.cc/repos/chakra-ui/park-ui
47. HeroUI baseline metadata — https://registry.npmjs.org/@heroui/react ; https://ungh.cc/repos/heroui-inc/heroui
48. npm downloads API (all candidates, week 8–14 Dec 2026) — https://api.npmjs.org/downloads/point/last-week/shadcn ; …/@mantine/core ; …/@chakra-ui/react ; …/@mui/material ; …/@primer/react ; …/@radix-ui/themes ; …/@base-ui/react ; …/@ark-ui/react ; …/@heroui/react ; …/react-aria-components ; …/@cloudflare/kumo ; …/geist ; …/@ui-sdk/core ; …/@shadcn/react ; …/@json-render/core

**Local inputs and earlier reports (not URLs)**
- `inputs/PRD.md` (Screens/Visual requirements/acceptance, L212–L229, L235, L243, L255, L261, L296–L316); `inputs/BOT-SESSIONS.md`; `inputs/AGENTS-AND-MACHINES.md`; `inputs/BOT-COMPUTER-ICONS.md`; `inputs/CHAT-PIN-AND-MACHINE-NOTES.md`; `inputs/MODEL-CONNECTIONS.md`; `inputs/NAVIGATION-BOTS-AND-SESSIONS.md`; `inputs/NOTES.md`; `inputs/grok-bot-alternative-design-v7.html`
- `RESEARCH-HEROUI-OPENUI.md`; `OPUS-OPINION-HEROUI-OPENUI.md`; `BRIEF-ROUND3.md`

**Note on facts not verified here:** no browser runtime tests were run; per-bot CSS-variable scoping for shadcn/Kumo/Mantine, Kumo theme overrides, contrast of the four accents, and bundle sizes for these libraries are `[inference]` or `[not tested]`. `@vercel/geistcn` version/licence/source are `[unverified]` because the package is not publicly resolvable. Kumo's official launch announcement was not found; release dates are from npm and GitHub.


<div class="appendix"></div>

# Opinion, round 3: alternatives to HeroUI, and new UI from Cloudflare or Vercel

**Reviewer:** Claude Opus 5.5 · **Date:** 16 December 2026
**Reviewed:** `RESEARCH-HEROUI-ALTERNATIVES.md` (read in full). Checked against my round-2 `OPUS-OPINION-HEROUI-OPENUI.md` and `inputs/PRD.md` (Visual requirements and Prototype acceptance).

**Spot checks run today (16 Dec 2026):**
- npm registry metadata for 18 packages: `@cloudflare/kumo`, `@vercel/geistcn`, `@vercel/geistcn-assets`, `@ui-sdk/core` and `/react`, `@json-render/core`, `/react` and `/shadcn`, `@heroui/react`, `shadcn`, `@shadcn/react`, `@mantine/core`, `@radix-ui/themes`, `@base-ui/react`, `react-aria-components`, `geist`, `streamdown`, `ai-elements` and `@cloudflare/ai-chat`.
- npm download counts for Kumo and HeroUI.
- The GitHub API, authenticated, for `cloudflare/kumo`, `vercel-labs/ui`, `vercel-labs/serena` and `vercel/geistcn`, plus a repository search for "geistcn". I also read the Serena README.
- The published `@cloudflare/kumo@2.21.0` tarball: theme CSS, button source, AI component registry and CHANGELOG.
- Geist docs (`/geist/introduction.md`), unpkg and npm search for `geistcn`.
- shadcn docs and registry JSON: the aria Drawer, Sheet, Message, Bubble and Sidebar, the sitemap component counts, and the theming page.
- Kumo's Colors page.
- Two web searches, for a Kumo announcement and for Geist components.

Nothing in the folder was changed except this file. Scratch files are in `/tmp/r3`.

---

## 1. Verdict

**Without HeroUI, the best option is shadcn/ui on its React Aria base. HeroUI is still a sound choice, but it is no longer clearly ahead.**
- shadcn on React Aria matches what tinyBot needs from HeroUI: accessible behaviour, Tailwind v4 and colour tokens you can scope to each bot.
- The code lives in tinyBot's repo, so the Card Studio look can be exact.
- It now ships free chat building blocks: Message, Bubble, Message Scroller, Attachment and Code Block. HeroUI keeps all of these behind its paid Pro tier.

**Cloudflare: yes.** Cloudflare has a new open-source component library, **Kumo** (`@cloudflare/kumo`, MIT).
- It went public on npm on 3 February 2026. Version 2.0 shipped on 30 April and 2.21.0 on 14 December.
- It is usable, but it is built around Cloudflare's own dashboard look. It forces white text on primary buttons and has no chat components, so it ranks below shadcn and HeroUI for tinyBot.

**Vercel: nothing tinyBot can install.**
- Vercel's Geist docs describe a React component package, `@vercel/geistcn`, but it is not on public npm.
- What Vercel Labs did ship are a beta behaviour toolkit (**UI SDK**), a generative-UI framework that competes with OpenUI (**json-render**), and, yesterday, a Swift desktop framework (**Serena**).
- None of these is a web app-shell library.

---

## 2. Did Cloudflare or Vercel ship a new UI framework or component library?

| Item | Owner | Status today (verified) | Dates | Licence | Usable for tinyBot shell? |
| --- | --- | --- | --- | --- | --- |
| **Kumo** (`@cloudflare/kumo`) | Cloudflare | Public component library. React 18/19, Base UI `^1.9.0`, Tailwind v4. 54 entries in the AI registry, including the charts and maps. Peer dependencies: `react`, `react-dom`, `@phosphor-icons/react`, and optional `zod ^4` and `echarts ^6`. 7.7 MB unpacked across 569 files. 977,127 downloads in 8–14 Dec. 4,386 stars. | Repo created 30 Oct 2025. npm 1.0.0 on 3 Feb 2026, 2.0.0 on 30 Apr 2026, **2.21.0 on 14 Dec 2026**. 64 versions. | **MIT** (npm and GitHub) | **Yes, with caveats** (§3) |
| Kumo launch post | Cloudflare | I found **no** official blog post either. The web results are the repo, DeepWiki and third-party write-ups. | — | — | — |
| **Geist components** (`@vercel/geistcn`) | Vercel | The Geist intro says "Components are published as `@vercel/geistcn`". In practice:<br>• npm returns **404**, unpkg says "Package not found" and npm search returns 0 results.<br>• `@vercel/geistcn-assets` also returns 404.<br>• `vercel/geistcn` returns 404 on GitHub, and a GitHub search for "geistcn" finds 0 repos.<br>Most likely it is published only to Vercel's private registry [inference]. | Docs updated Nov 2026. No public version. | **Unknown** | **No.** Recheck if Vercel announces it. |
| Geist font (`geist`) | Vercel | Font only | 1.10.0 on 10 Dec 2026 | OFL-1.1 | Not needed: v7 uses Plus Jakarta Sans |
| **UI SDK** (`@ui-sdk/core`, `@ui-sdk/react`) | Vercel Labs | Beta, unstyled "library of behaviors for agents". Repo `vercel-labs/ui` has about 9,050 stars. | Repo created 26 Oct 2026. First npm build 12 Nov 2026. **0.1.0-beta.25 on 10 Dec 2026.** | Apache-2.0 | **No.** It has no styled components and is beta. Worth watching. |
| **json-render** (`@json-render/*`) | Vercel Labs | "The Generative UI framework". 20,126 stars. Includes `@json-render/shadcn`. | Repo and npm first published 14 Jan 2026. **0.24.0 on 9 Dec 2026.** | Apache-2.0 | **No.** It does the same job as OpenUI; do not run both. |
| **Serena** | Vercel Labs | "pre-1.0 UI framework for building macOS, Linux, and Windows desktop apps in Swift". It needs Swift 6.4+ and macOS 27+. | Repo created **15 Dec 2026, 22:13 UTC**. 0 stars. | **Apache-2.0** (the report omits the licence) | **No.** It is a native Swift framework, not for the web. |
| `@cloudflare/ai-chat` | Cloudflare | Chat state and streaming hooks for the Agents SDK. No visual components. | 0.13.0 on 15 Dec 2026 | MIT | Not a UI library. Relevant to the Bot DO only. |
| AI Elements (`ai-elements`) | Vercel → shadcn | 1.9.1 on 14 Oct 2026. Moving into shadcn as copy-in patterns. | — | Apache-2.0 (npm) | Use the shadcn copy-in version |
| Streamdown | Vercel | Markdown renderer that handles streaming text | 2.8.3 on 14 Dec 2026 | Apache-2.0 | A useful extra in any shell |

**Plain answer for Chen:**
- **Cloudflare:** yes. Kumo is a component library, not an app framework.
- **Vercel:** it did ship "a new UI framework" in the literal sense (Serena, yesterday), but it is for Swift desktop apps. Nothing Vercel released this year is an installable web component library.

---

## 3. Ranked alternatives to HeroUI for the tinyBot shell

I read v7's locked requirements as follows:
- Card Studio layout.
- Four per-bot accents, all light enough to need **Ink text on fills**. White text is ruled out because Mint Deep with white is only 3.12:1.
- **No blue anywhere.**
- Flat surfaces, pill-shaped actions and Plus Jakarta Sans.
- A bottom sheet on mobile, checked with `aria-expanded` and `aria-current`.

### Ranking

| # | Option | Licence / maturity | v7 fit | Chat parts | OpenUI reply components |
| --- | --- | --- | --- | --- | --- |
| **1** | **shadcn/ui, React Aria base** (CLI 4.24.1) | MIT. About 130.7k stars. The CLI has about 19M weekly downloads. You own and maintain the copied code. | **High.** The default palette is neutral, with no blue to remove. Per-bot colours work by overriding `--primary`, `--primary-foreground` (set to Ink) and `--ring` on a bot wrapper; each is a single variable, read directly by utilities. Pills and flat cards are just edits to your own code. The Sidebar collapses into a Sheet on mobile. | **Best of all candidates, though thinner than the report suggests.**<br>• `Message` and `Bubble` are plain layout `div`s with only a `cn` dependency.<br>• The real value is in Message Scroller (scroll anchoring while text streams) and the AI Elements Prompt Input, Tool and Confirmation patterns.<br>• Streaming Markdown still has to come from Streamdown or a sanitising renderer. | Yes. The reply components reuse the shell's own code. |
| **2** | **HeroUI 3.2.9 (stay)** | Apache-2.0. 31.4k stars, 1.16M weekly downloads. Breaking changes have landed in minor and patch releases. | **Medium–high.** Accessible primitives and a good Sheet. The blue default has to be replaced, including the derived tokens, which is round-2 finding 1. | **None free.** Chat parts are Pro only. | Yes. Round-2 design. |
| **3** | **Cloudflare Kumo 2.21.0** | MIT. Public for about 10 months, with a major release (v2) already. APIs get deprecated and changed inside minor releases (details in §4). | **Medium.** It has a real Sidebar with a mobile drawer, LayerDialog with a mobile drawer, and a flat LayerCard. Against v7 it fights in four places, verified in the tarball:<br>• The **primary Button forces `!text-white`** on a background made by mixing the brand colour with 30% white. On Citron or Honey that is unreadable, and v7 requires Ink. You would have to override an `!important` rule or avoid the primary variant.<br>• `--color-kumo-brand-hover` is a **separate blue token** (`blue-700`), not derived from the brand colour. Overriding only the brand token leaves blue hover states. Link and info text are blue too, and `text-kumo-brand` is Cloudflare orange `#f6821f`.<br>• Text buttons are `rounded-lg`. There is no pill shape, only `circle` for icon-only buttons.<br>• The theme generator runs only inside Kumo's own repo. Consumers hand-write CSS against generated token names. | **None.** Its "Streaming UI" JSON catalog competes with OpenUI. | Yes. Leave the catalog unused. |
| **4** | **Mantine 9.9.1** | MIT. 32k stars, 4.5M weekly downloads. | **Medium.** Not Tailwind. Its provider must be used only once, at the root, so per-bot accents mean overriding CSS variables on each bot's wrapper. | None | Yes |
| — | Radix Themes 3.3.0 | MIT. No release since 31 Jan 2026. | No Drawer or Sheet, which is a PRD acceptance gap | None | Yes |
| — | React Aria Components, Base UI, Ark UI used directly | Strong behaviour layers | You build everything yourself. Only worth it if all three options above fail. | None | Yes |
| — | Chakra, MUI, Primer, Park UI | — | Their default looks or styling systems fight Card Studio | None | Yes |
| — | Geist components | Not public | Not assessable | — | — |

### Is HeroUI still the best choice?

It is still a **good** choice, and switching just because there are newer names would be churn. But round 2 recommended it at a time when shadcn's chat parts were "patterns to borrow". Now they are registry components on the same React Aria base. **The largest unbuilt piece of tinyBot is the chat surface**, and shadcn is the only option where that is free and in the same design system.

My position:
- If no HeroUI code exists yet, start with shadcn on React Aria.
- If HeroUI work has already started, stay on it and copy shadcn's Message Scroller and Prompt Input in.
- **When copying, rename tokens.** HeroUI's `--accent` is the brand colour. shadcn's `--accent` is the **hover/selected background**. Copied components will paint hover states in the bot's full accent unless the tokens are remapped.

Either way, decide with the one-day spike in §5, not on paper.

---

## 4. Errors, unsupported claims and weak spots in the round-3 report

Most facts check out:
- versions, dates and licences for Kumo, UI SDK, json-render, HeroUI, shadcn, Mantine, Radix Themes, Base UI, Streamdown, ai-elements and ai-chat;
- the `@vercel/geistcn` 404;
- Kumo's Base UI 1.9 dependency and its peer dependencies;
- the 54 registry entries and the 7,717,835-byte package;
- the 977,127 weekly downloads;
- shadcn's 65/66/67 components per base, and the aria Drawer installing `@base-ui/react`;
- the Serena description.

The weak spots are in judgement, not data.

### Findings that change the advice

1. **The Kumo per-bot theming advice is incomplete.** The report says per-bot accents work "via `--color-kumo-brand` etc. on wrapper". It misses that:
   - `brand-hover` is a separate blue token;
   - link and info text are blue;
   - the primary Button hardcodes `!text-white`, which breaks v7's Ink-on-accent rule for all four accents;
   - Kumo has no pill text-button shape;
   - the theme generator is internal to Kumo's repo.

   These make Kumo a worse v7 fit than "Medium–High". I rate it Medium, below HeroUI.
2. **shadcn's chat components are oversold.** The report calls shadcn "the only candidate with strong, MIT-licensed chat/agent patterns" and says the parts are "enough to build tinyBot's chat UI". `Message` and `Bubble` are about 10 lines of flex layout. The real savings are Message Scroller and the Prompt Input and Tool patterns. Streaming Markdown, sanitising, receipts and the composer's behaviour are still tinyBot work. The ranking still holds, but the effort saved is smaller than the report implies.
3. **"Vercel has not released a new UI framework" is too strong as a headline.** Serena is literally a new Vercel Labs UI framework, released 15 Dec 2026. The report does list it, but the verdict should say "yes, but it's Swift desktop" so Chen isn't surprised by a headline. The report also **omits Serena's licence** (Apache-2.0).
4. **It misses the clash between HeroUI and shadcn tokens.** The two libraries use `--accent` for different things. This matters for the realistic hybrid: a HeroUI shell with copied shadcn chat parts.
5. **Kumo's listed "advantages" over HeroUI are not advantages for tinyBot.**
   - "MIT vs Apache (no NOTICE friction either way)" is neutral by the report's own wording.
   - "Base UI instead of React Aria" is a different choice, not a better one. The report itself says React Aria has the stronger reputation for focus and keyboard behaviour.

### Moderate

6. **Kumo is built for the Cloudflare dashboard, and the report understates this.**
   - The registry includes a `CloudflareLogo` component, a FedRAMP theme, and `ResourceListPage` and `DeleteResource` blocks.
   - The CHANGELOG shows API churn driven by product needs. `LayerDialog.Actions.Primary` was removed after 2.14 and had to be restored as a deprecated alias in a later 2.x release "so dialogs written against 2.14 keep working". `MenuBar`, `Code` and `CodeBlock` are deprecated, and `Dialog` was deprecated in 2.21.
   - Its roadmap will follow Cloudflare's dashboard, not tinyBot's needs.
7. **The weekly download figure is a weak adoption signal for Kumo [inference].** 977k a week for a library with 4.4k stars, about 10 months after going public, probably includes a lot of Cloudflare internal CI and template installs. Do not read it as 977k of outside adoption.
8. **"Kumo ~10 months old at 1.0.0"** is garbled. 1.0.0 was about 10 months ago, and the repo is about 14 months old.
9. **Geist.** The report did not check `@vercel/geistcn-assets`; it is also 404. It also does not mention that an older Vercel Community thread had staff saying there were no plans to publish Geist components. That fits "internal package now documented publicly", which strengthens the report's own conclusion.
10. **The shadcn "React Aria base" is mixed.** The report flags that the aria Drawer uses Base UI. It does not draw the consequence: **the mobile "Bots and sessions" bottom sheet, which the PRD tests directly, would run on Base UI's drawer, not React Aria.** The aria Sheet is React Aria's `Modal`. The spike should try both and keep whichever passes navigation acceptance 2.

### Minor

11. The report cites `BRIEF-ROUND3.md`. The file is `OPUS-BRIEF-ROUND3.md`. This is the same slip as in round 2.
12. Star counts differ by a few between ungh.cc and the GitHub API (Kumo 4,343 vs 4,386). This is harmless.
13. Ranking Mantine #3 while saying it "adds a separate styling system" is fair. In practice, once HeroUI is in the comparison, Mantine is fourth.

---

## 5. What to spike or check first

My round-2 Spike 0 (run state and the authoritative lane) is still first and does not depend on the library. Then:

**Spike 1′: a one-day shell bake-off.** It replaces round-2 Spike 1 if no HeroUI code exists yet.

Build the **same slice** in shadcn (React Aria base) and in HeroUI 3.2.9, both with Tailwind v4 and self-hosted Plus Jakarta Sans:
- two bot cards (Sunny in Apricot, Pip in Mint Deep), with the selected card filled with its accent and Ink text;
- the session disclosure and the open row (`aria-current`);
- the icon row with +N;
- a chat header, a message list using Message Scroller and Streamdown with raw HTML off, and a composer;
- the mobile "Bots and sessions" bottom sheet at 390×844;
- one valid and one invalid OpenUI fence rendered with the same components.

Exit criteria (the same bar for both):
- PRD navigation acceptance 1–2 and session acceptance 1 pass.
- **An automated scan finds no blue** in hover, focus, soft or link states for all four accents at 1440×900 and 390×844.
- Ink on accent is at least 4.5:1, and icons at least 3:1.
- Focus stays on the disclosure.
- Count the lines of override CSS, the hours spent and the gzip size of JS plus CSS. Pick the lower-effort option. If they are close, prefer HeroUI, because Chen already chose it.

**Include Kumo only if Chen says Cloudflare alignment matters.** In that case, run a half-day check first: can the primary Button show Ink text on Citron, and can hover avoid blue, without `!important` overrides? If not, drop Kumo.

**Check (5 minutes):** whether the shadcn aria Drawer or the aria Sheet passes the bottom-sheet keyboard and focus checks, and use whichever does.

**Recheck in about a month:** whether `@vercel/geistcn` becomes public, and under what licence. It is not a blocker.

---

## 6. Questions Chen should answer

1. **Why look beyond HeroUI?** The answer decides the ranking:
   - avoiding the paid Pro chat parts or wanting full design control → shadcn;
   - a Cloudflare-first stack → Kumo, with its v7 conflicts accepted;
   - just a second opinion → stay on HeroUI.
2. **Has any HeroUI code been written?** If not, run the one-day bake-off above. If yes, stay and copy in shadcn's chat parts.
3. **Are you comfortable owning copied component code** (shadcn's model), rather than updating an installed package?
4. **If Kumo:** do you accept overriding its Cloudflare defaults (white primary text, blue hover and links, non-pill buttons), and its fast API churn?
5. **"Agent-friendly"** means coding-agent support (skills, MCP, `llms.txt`, CLI). shadcn, HeroUI and Kumo all have it. Is there any **runtime** agent-UI need beyond OpenUI replies and tinyBot's fixed authoritative components? If not, this factor does not separate the candidates.
6. **Vercel:** should we track Geist components and UI SDK and revisit at their first stable or public release, or close the Vercel question for v1?
7. **Generative UI:** please confirm OpenUI stays the only reply-UI layer. That means no json-render and no Kumo Streaming UI, even if the shell library offers one.

---

**Sources checked:**
- npm registry: `registry.npmjs.org/<pkg>` and the `@cloudflare/kumo-2.21.0.tgz` tarball
- npm downloads API
- GitHub API: `cloudflare/kumo`, `vercel-labs/ui`, `vercel-labs/serena`, `vercel/geistcn`, and a search for "geistcn"
- https://vercel.com/geist/introduction.md
- https://unpkg.com/@vercel/geistcn/package.json
- https://ui.shadcn.com/docs/components/aria/drawer.md, `…/aria/sheet.md`, `…/aria/message.md`, `/docs/theming.md`, `/sitemap.xml`
- https://ui.shadcn.com/r/styles/aria-nova/{drawer,message,bubble,sidebar}.json
- https://kumo-ui.com/colors
- Web search results for "Cloudflare Kumo announcement" (no official post found; third-party pages such as https://deepwiki.com/cloudflare/kumo) and for "Geist geistcn" (https://vercel.com/geist, https://community.vercel.com/t/vercel-geist-design-system/2313).


---

*Models: research by OpenCode 1.19.5 with `ollama-cloud/deepseek-v4.1-flash:1214`. Opinion by Claude Code 2.1.336 on Chen's MacBook Pro, model `claude-opus-5-5` (confirmed in the session init event and all assistant replies).*
