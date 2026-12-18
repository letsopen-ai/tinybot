# tinyBot: shadcn vs Astryx

Research and review · 16 December 2026

**Decisions recorded:** reply content is json-render; the main model is DeepSeek 4.1 Flash 1214; copying shadcn source into the repo is fine. The shell choice is open. **Chen's request (16 December 2026, 16:57):** "Let's fully compare shadcn and Astryx before deciding." Round 5 research by OpenCode with DeepSeek v4.1 Flash (1214); review and opinion by Claude Opus 5.5.

**Contents:** Opus verdict, spot checks, flip conditions and spike plan first, then the full research report, then the full Opus opinion.

## Opus verdict

**shadcn/ui on its React Aria base (aria-nova style) still fits tinyBot's shell better than Astryx. But the margin is narrower than the report suggests, and some of the reasons are different.**

- **Why shadcn wins:**
  - **Ownership.** Card Studio is a custom look. With shadcn, the bot cards, session rows, pills and per-bot colours are tinyBot's own Tailwind code.
  - **Stability.** Astryx is Beta 0.x. It has had 62 stable releases in six months and ships breaking changes in minor versions. tinyBot would be tracking a moving dependency for its whole shell.
  - **Size.** shadcn is lighter, though by about 1.4×, not the 2–4× the report quotes, once Markdown is counted (§2.4).
- **Astryx's one real advantage is the iPhone chat composer.**
  - Its `ChatLayout` handles the software keyboard in Safari and in home-screen apps. That is exactly the PRD's "traveller on a phone" scenario.
  - Copying that behaviour into shadcn is **much harder** than the report (and my round-4 opinion) implied. The module is about 4,200 lines and depends on roughly 20 Astryx internals.
- **So the decision hinges on one question for Chen:** does v1 need Astryx-level polish for the iPhone composer, or is a simpler, tested "composer stays above the keyboard" good enough?
  - If good enough: shadcn.
  - If polish is a launch requirement and Chen accepts a Beta dependency: Astryx becomes a genuine option. Settle it with a two-day side-by-side spike on a real iPhone (§4), not on paper.

**Do not mix the two.** I agree with the report on this.

---

## Opus: spot checks

### 2.1 Verified as stated

| Claim | Result |
| --- | --- |
| `shadcn` CLI 4.24.1 (4 Dec 2026); 317 versions, 113 stable; `@shadcn/react` 0.3.1; MIT | ✅ |
| `@astryxdesign/core` 0.7.26 (15 Dec 2026, 23:36 UTC); 3,644 versions, 62 stable; MIT. Peers: React ≥19 and `@stylexjs/stylex ^0.19.0` | ✅ |
| Astryx core 39.75 MB / 5,592 files. CLI 27.0 MB. 186 export subpaths | ✅ |
| `astryx.css` 340.5 KB raw / 50.0 KB gzip; theme-neutral `theme.css` 4.4 KB gzip; `tailwind-theme.css` 3.0 KB gzip | ✅ Exact match |
| Stars and issues: shadcn 130,734 / 1,795; Astryx 36,403 / 903 | ✅ (one issue fewer today) |
| **Safari floor:** Tier 1 is Chrome/Edge 125+, **Safari 26+** and Firefox 147+. Tier 2 is Safari 17+ with anchored layers possibly unpositioned. A polyfill is the customer's job | ✅ Live page. I also confirmed in `Layer/useLayer.js` that Astryx positions layers with CSS anchor positioning only. There is **no JS fallback** in the package. |
| `ChatLayout` handles the keyboard in Safari iOS "in the browser and as a home-screen app". `AppShell` handles `viewport-fit=cover` and safe areas, and owns the skip link and landmarks | ✅ These are doc claims in the source. They are not device-tested by anyone in this project. |
| Astryx `--color-on-accent` stays baked from the seed unless you set it explicitly. `expandColorScale` asserts text ≥4.5:1 and borders ≥3:1 | ✅ (`defineTheme.ts` ~L398; `expandColorScale.ts` L25–36) |
| Contrast table (§4.1), including Mint Deep darkened by 12% Ink at 4.28:1 | ✅ Within 0.03 |
| `@json-render/shadcn` is Radix + vaul + Tailwind, not React Aria. There is no Astryx or React Aria integration in json-render | ✅ No hits for either in the repo. Its `packages/` folder has no Astryx or React Aria entry. |
| Bundle rows: Button 25.0 vs 71.4 KB gzip; chat slice 32.7 vs 122.7 KB gzip; AppShell + Button 110.3 KB gzip | ✅ I got 25.2, 34.6 / 122.6 and 110.1 |

**The raw facts are good.** The problems are in what was left out and how things were weighed.

### 2.2 Errors

1. **"shadcn has no library help for iPhone keyboard or bottom sheets" (§6.1, §7.1, §10.3 "highest implementation risk") is overstated.**
   - `react-aria-components` is the base the report recommends. It already does a lot of iOS work:
     - `ModalOverlay` exposes `--visual-viewport-height`, so a modal or sheet can size itself above the keyboard.
     - `usePreventScroll` has a long, explicit Mobile-Safari routine. It handles touch scrolling of the page, input-centring scrolls, keyboard prev/next and the Done button, and it carries a note about iOS 26.
   - `react-aria-components` **1.22.0 (8 Oct 2026) added a public `Sheet`**: swipeable, with snap points, iOS-toolbar padding and an enter animation that waits for the software keyboard. It also has a fallback for browsers without scroll timelines.
   - The report never mentions it. Instead it offers shadcn's `Sheet` (a plain React Aria `Modal`) or the Base UI `Drawer`.
   - **Correct picture:**
     - **Sheets and dialogs on iPhone are largely covered by React Aria.**
     - **The page-level chat composer is the real gap.** It is not inside a modal, so none of the above applies.
2. **The bundle comparison is skewed in two ways (§8.2).**
   - **Row 2 compares different components.** The shadcn figure matches React Aria `Sheet` (I measured 43 KB). The Astryx figure matches Astryx's side-panel **`Drawer`** (I measured 96.9 KB). The bottom-sheet versions tinyBot would actually use are:

     | Bottom sheet used | JS gzip |
     | --- | --- |
     | shadcn + React Aria `Sheet` | **46.8 KB** |
     | shadcn + Base UI `Drawer` | 82.9 KB |
     | Astryx + `BottomSheet` | **144.5 KB** |

   - **Markdown is left out, though the report cites Astryx's built-in Markdown as a strength.** These figures are for a realistic first chat screen: the shell, the chat parts, a bottom sheet and Markdown.

     | Markdown included | JS gzip |
     | --- | --- |
     | Astryx `Markdown` on its own | **291 KB** (it pulls in BottomSheet, gestures, Table, DropdownMenu, motion and the keyboard module) |
     | `streamdown` on its own | **188 KB** (mostly parse5, marked and rehype) |
     | shadcn path, first chat screen | **~243 KB** |
     | Astryx path, first chat screen | **~346 KB** |

   - **Result:** about **1.4×**, or roughly 100 KB gzip, **not "2–4×"**. That gap is real for a PWA on mobile data, but it is not decisive. Both paths should lazy-load Markdown and code highlighting.
   - **Also:** shadcn's path does not have to use Streamdown. A smaller Markdown renderer is an option.
3. **Copying behaviour from Astryx is presented as cheap (§7.1, §10.1).**
   - The report says porting ideas or MIT code from Astryx's keyboard module is "permitted and recommended".
   - In fact `src/keyboard/` is **4,241 lines** and imports about 20 internal modules (motion springs, an Android keyboard curve, the input stream, the click guard, the layout viewport, the press gesture and others). It also says that nothing in it is exported.
   - **That is a port measured in weeks, not an afternoon.** I made the same mistake in round 4 ("2 hours, optional").
   - **Realistic shadcn plan:** write a small composer that stays above the keyboard using `visualViewport` (on the order of 150 lines). Set `interactive-widget=resizes-content` for Android Chrome. Accept somewhat less polish than Astryx. Then test it on a real device.
4. **Minor factual errors:**
   - **§8.4:** Astryx core depends on `intl-messageformat` **`^11.2.9`**, not "12.x". (The latest release is 12.2.1, but the declared range excludes it.)
   - **§8.2, row 2:** the label "Sheet/Drawer" hides that the two columns use different components (finding 2).

### 2.3 Weak spots

5. **"shadcn's browser floor is Safari 16.4" depends on which style you choose.**
   - The `aria-rhea` Bubble uses relative colour syntax (`oklch(from var(--primary) …)`), which needs **Safari 18+**. On older Safari, bubble backgrounds would drop.
   - `aria-nova` does not use it. The report's own §4.1 quotes the rhea form while recommending nova.
   - The textarea uses `field-sizing-content`, and auto-grow needs a recent Safari [inference: it degrades to a fixed height].
   - **Fix:** pin `aria-nova` and add a modern-CSS grep to CI.
6. **The Safari 26 floor is still presented without scale (my round-4 point 3 stands).**
   - iOS 26 runs on the iPhone 11 and later.
   - Tier 2 only affects **anchored** layers: tooltips, menus and selects.
   - The PRD puts tinyBot's phone picker and settings in **bottom sheets**, which are not anchored.
   - For tinyBot's phone layout this is a small, testable issue, not a reason to rank one library first. The report lists it second among its reasons for shadcn; it should be last.
7. **One practical factor is missing: who writes the code** [inference].
   - shadcn's API is heavily represented in every coding model's training data.
   - Astryx is six months old and renamed props in 0.5, 0.6 and 0.7. AI-written Astryx code is likely to use stale APIs.
   - Astryx partly offsets this: it ships `docs.mjs`, and `astryx init` writes a guide into `AGENTS.md`/`CLAUDE.md`.
   - If tinyBot is mostly built with coding agents, this favours shadcn. It should be tested in the spike, not assumed.
8. **The two ownership costs are not set side by side.**
   - The report does describe them: shadcn means hand-merging upstream changes; Astryx means codemod upgrades.
   - It does not compare them. For a small team:
     - **shadcn's cost is opt-in.** Ignore upstream for months and nothing breaks.
     - **Astryx's cost is forced** as soon as you want any fix. Its breaking minors arrived roughly every one to two months (0.5.0 on 24 Aug, 0.6.0 on 10 Sep, 0.7.0 on 12 Oct).
   - This is the strongest structural argument for shadcn, and the report treats it as one bullet among many.
9. **Theming is a tie in practice.**
   - Astryx's theme machinery (nested `<Theme>`, HCT derivation, contrast guarantees) is better engineering.
   - But tinyBot has **four fixed accents**, and the derived tokens are already computed (§4.1). That is a one-time table plus a contrast test.
   - The report's conclusion ("both can express it") is right. Just don't count Astryx's theme system as a reason to choose it.
10. **json-render integration is a true tie, with one nuance.**
    - Either way, tinyBot writes its own catalog and registry and must not use `@json-render/shadcn`. I agree.
    - **Nuance:** on the shadcn path, the registry components are tinyBot's own files, and they share the same Tailwind tokens as the bot scope.
    - On the Astryx path, the `<Renderer>` must sit inside the bot's nested `<Theme>`. Any Astryx overlay a reply opens needs the same portal-theme check as the shell.
    - json-render's packages also include `chat`, but that renders cards for Slack, Teams and similar platforms. It is irrelevant here.

### 2.4 Corrected scorecard

| Axis | Winner | Strength |
| --- | --- | --- |
| Card Studio fidelity and code ownership | shadcn | Strong |
| Upgrade risk and maintenance for a small team | shadcn | Strong |
| iPhone page composer and keyboard (PRD's main scenario) | **Astryx** | **Strong** (only Astryx has built it; untested on a device) |
| Sheets and dialogs on iPhone | Roughly even (React Aria `Sheet` vs Astryx `BottomSheet`) | — |
| Desktop shell (sidebar, landmarks) | Astryx | Mild (Card Studio is custom either way) |
| Chat parts (list, bubbles, tool calls, code, Markdown) | Astryx | Moderate |
| JS size, first chat screen | shadcn | Moderate (~1.4×, ~100 KB gzip) |
| Browser floor | shadcn | Weak for tinyBot's layout |
| Per-bot theming | Even | — |
| json-render fit | Even | — |
| Coding-agent familiarity | shadcn | Moderate [inference] |

---

## Opus: what would flip the recommendation

Any **one** of these would flip it:

1. **Chen says a polished iPhone home-screen composer is a launch requirement.** That means no page jump on focus, the composer moves with the keyboard, and the transcript stays pinned. **And** in the spike, the simple shadcn composer misses that bar after about one day of work, while Astryx's `ChatLayout` meets it on the same device.
2. **Chen prefers adopting a design system over owning component code.** That would be a choice of governance over ownership. It also requires accepting a policy of pinning an exact version, upgrading monthly or quarterly, and running `astryx upgrade --apply` with a re-test each time.
3. **Astryx ships v1 with a stable-API promise** before tinyBot's shell build starts.

**Things that should *not* flip it on their own:**
- the Safari 26 floor;
- Astryx's theme system;
- json-render;
- GitHub stars or download counts.

**Things that make shadcn a firm choice:**
- full fidelity is required on iOS 17–25 without a polyfill;
- the first-chat-screen JS budget is under about 300 KB gzip;
- in the spike, the coding agents produce noticeably more broken Astryx code than shadcn code.

---

## Opus: what to spike or check first

**Order:** Spike 0 (run state and the authoritative lane, unchanged from round 2) → **Spike S (below)** → Spike 2 (json-render end-to-end).

### Spike S: side-by-side mobile chat screen, 2 days, on a real iPhone

Build **the same single screen twice**. Use the same tinyBot data and one json-render card rendered through a 2-component catalog. **Do not** use OpenCode/DeepSeek-generated code without review in either branch.

**The screen contains:**
- header with the bot name;
- transcript with ~40 messages, including one json-render itinerary card and one code block;
- composer;
- **Bots and sessions** bottom sheet with two Card Studio cards: Sunny selected in Apricot, Pip white with a Mint Deep stamp;
- a session expand/collapse control;
- a Settings sheet with one text field.

| Branch | Stack |
| --- | --- |
| **A: shadcn** | `aria-nova` Button, Card, Message Scroller, Message, Bubble; **React Aria `Sheet`** (not the Base UI Drawer); a hand-written `visualViewport` composer, time-boxed to 1 day; per-bot CSS variables from report §4.1 |
| **B: Astryx 0.7.26 (pinned exact)** | `AppShell` + `ChatLayout` + `ChatComposer` + `ChatMessageList` + `BottomSheet`; two local `defineTheme` themes with explicit `--color-on-accent: #1D2228`; Card Studio cards via `className`, with no swizzle |

**Test on:**
- iPhone with iOS 26 Safari, **and** the same app installed to the home screen;
- one iOS 17/18 device if available (Tier 2);
- Android Chrome.

**Pass checklist for each branch:**
1. Tapping the composer opens the keyboard. The composer sits directly above it, **the header does not scroll away**, and the newest message stays visible.
2. Typing a 5-line message lets the composer grow and keeps the transcript pinned.
3. Done or blur leaves no gap and no jumped page.
4. The sheet opens and swipes closed. Focus is trapped and Escape closes it. The Settings field inside the sheet stays above the keyboard.
5. Safe areas are respected in the PWA, at the top (status bar) and bottom (home indicator).
6. The selected card fill, Ink text, focus ring and expand control pass the PRD contrast and `aria-expanded`/`aria-current` checks. Portal content (the sheet) gets the right bot accent.
7. The Card Studio screenshot is close to the v7 prototype at 390 × 844 without fighting the library.

**Record for each branch:**
- hours spent;
- lines of tinyBot code;
- first-chat-screen JS and CSS gzip;
- the number of fixes needed on AI-generated code.

**Decision rule:**
- If A passes items 1–5, choose **shadcn**.
- If A fails 1–3 after its one-day time box and B passes, take that to Chen together with Q1 below.

### Quick checks (under an hour each, before or alongside Spike S)

1. **Pin the shadcn style to `aria-nova`.** Add a CI grep for `from var(`, `anchor`, `field-sizing` and `animation-timeline` without `@supports` in copied components.
2. **Use React Aria `Sheet`, not the Base UI `Drawer`, for the mobile sheet.** This avoids a second primitive library and its a11y model, and saves ~36 KB gzip. `Sheet` is new (Oct 2026), so read its docs and open issues first.
3. **Count anchored overlays in the PRD's phone screens.** Tooltips, menus and selects are the only things that degrade in Astryx Tier 2. If the count is near zero, drop the Safari floor from the decision entirely.
4. **Read Astryx 0.5/0.6/0.7 upgrade notes and codemods.** Estimate the hours per upgrade for a shell of tinyBot's size. That gives a concrete maintenance number for Q4.
5. **Pick the Markdown renderer for the shadcn path.** Streamdown is 188 KB gzip; check whether a lighter renderer with sanitisation is enough for DeepSeek replies. Lazy-load it either way.

---

<div class="appendix"></div>

# shadcn/ui vs Meta Astryx: full comparison for the tinyBot app shell

**Date:** 16 December 2026 (data collected 16 Dec 2026, ~09:00–17:00 UTC)
**Question:** Chen asked, at 16:57 on 16 December 2026, to compare shadcn/ui and Meta Astryx fully before deciding the app shell.

**Fixed inputs (not reopened here):**

- Reply content is **json-render** (Chen, 16 Dec 16:56), not OpenUI.
- The main model tinyBot must support is **DeepSeek 4.1 Flash 1214**.
- Copying shadcn component source into the repo is acceptable.
- The shell choice is **open**; shadcn is not treated as final in this report.
- Architecture: Cloudflare Worker + PWA frontend (React), Hub Durable Object, one Durable Object per bot (Pi harness over WebSockets), Rust desktop node.
- Locked visual target: Direction 3, Card Studio. Rounded bot cards with subordinate session rows; one main colour per bot (Mint Deep `#17A673` default, Apricot `#F6A35D`, Citron `#C0D956`, Honey `#E8BE47`); selected bot card fully filled with its accent and Ink `#1D2228` text; no blue; Plus Jakarta Sans; flat surfaces; pill actions; computer icons under each bot; pin; sessions expand/collapse; mobile bottom sheet; drawers/sheets. [53]

**Method.** Primary sources only: GitHub API metadata and main-branch files, npm registry metadata and published tarballs, official docs/changelogs, and the served shadcn registry JSON. I also ran a small esbuild comparison on both libraries' actual packages and computed contrast ratios for proposed per-bot tokens. Version numbers, star counts and download counts are point-in-time (16 Dec 2026). Anything I inferred rather than verified is marked **[inference]**; anything I could not verify is marked **[unverified]**.

---

## 0. Bottom line

Both are MIT-licensed, well-built React component systems. They are not the same kind of tool:

- **shadcn/ui** is a **copy-in source distribution** with several primitive bases; its React Aria base (available since 17 July 2026) gives tinyBot Tailwind v4, CSS-variable theming, React Aria accessibility, and full ownership of the component code. Its chat components and AI Elements patterns are substantial, but it has **no built-in iPhone keyboard-inset, safe-area or home-screen PWA handling**, and its composer is an assembled pattern.
- **Meta Astryx** is an **installed design system** on React 19 + StyleX, currently **Beta 0.x** (0.7.26, 15 December 2026). It has the most complete app-shell and mobile chat surface of any library reviewed in this project, including `AppShell`, `ChatLayout`, `ChatComposer`, `BottomSheet`, safe-area support and software-keyboard inset handling. The cost is Beta churn, a second styling/token architecture (StyleX, though Tailwind can sit alongside it), a larger JS/CSS footprint, and a documented **Safari 26+ full-fidelity browser floor**.

My ranked input to Chen (he decides):

1. **shadcn/ui on the React Aria base**, with tinyBot's own Card Studio layer and a small, tested mobile-chat foundation.
2. **Meta Astryx**, if the team would rather adopt a complete design system and use its `AppShell` + chat suite as-is, and accepts Beta/StyleX/Safari 26+ constraints after a bounded spike.

A hybrid (Astryx shell + shadcn components, or vice versa) is not recommended: two token systems, two styling models and visual drift. Details and flipping conditions are in §10.

---

## 1. Licence and ownership model

| | shadcn/ui | Meta Astryx |
|---|---|---|
| Licence | **MIT** (`Copyright (c) 2023 shadcn`). [1][2] | **MIT** (`Copyright (c) 2026 Meta Platforms, Inc.`). [28][30] |
| Default mode | Copy component source into the repo via CLI/registry. The copied `.tsx` becomes tinyBot's code. [3][9][18] | Install `@astryxdesign/core`, a `@astryxdesign/theme-*` package and peer `@stylexjs/stylex`; update via npm. [29][40][41] |
| What still comes from packages | React Aria base components import `react-aria-components`; most components import `cn`; Message Scroller imports headless `@shadcn/react/message-scroller`; globals import `shadcn/tailwind.css` (CLI is a devDependency). Drawer imports `@base-ui/react`; Code Block uses Shiki via an optional hook. [18][21][24][27] | The entire component library and theme system. The core package declares `intl-messageformat` as its only runtime dependency and React 19 / `@stylexjs/stylex ^0.19.0` as peers. [40] |
| "Eject / own source" | The default. `shadcn add` writes source into `components/ui`; edit it freely. Upstream changes are merged manually (`shadcn add --diff`, migration skills/commands). [3][9] | Optional `astryx swizzle <Component>`: copies the component plus every internal module it needs into the project, writes an `astryx-swizzle.json` receipt, and requires `@astryxdesign/build` (Babel/PostCSS/Vite or webpack) to compile the StyleX source below your theme. Tests/stories/docs are not copied. [45] |
| Theme ownership | CSS variables and Tailwind classes in tinyBot's own CSS; no package theme. [10] | Theme packages or local `defineTheme` themes; `theme add` keeps the package owner, `theme eject` forks the theme source permanently. Built theme CSS is the production path. [33] |
| Upgrade model | Re-add/merge copied files; no runtime package bump for components. CLI has `--diff`, presets and migration commands. [9] | `npm i` all stable `@astryxdesign/*` at the same version, then `npx @astryxdesign/cli upgrade --from <old> --apply` for codemods. Breaking changes ship in minor releases with codemods. [39] |

**Licence hygiene.** shadcn itself is MIT, but its React Aria base pulls **Apache-2.0** `react-aria-components` (1.23.0), Apache-2.0 `class-variance-authority`, MIT `@base-ui/react` (for the Drawer), and ISC `lucide-react`. Keep the React Aria Apache notice if distributing the PWA. [22][23][27] Astryx is MIT with transitive `intl-messageformat` (BSD-3-Clause), `lucide-react` (ISC) and peer StyleX (MIT). For either choice, add the library and transitive notices to tinyBot's third-party notices file. [40][41][47]

**What ownership means for tinyBot.** shadcn gives tinyBot the bot card, session row and pill code outright and lets it change any class without fighting a library. Astryx gives behaviour and accessibility centrally, but matching Card Studio means staying inside Astryx's token/theme vocabulary, adding `className`/`xstyle` overrides, or swizzling into StyleX source. Astryx's own docs say "the system controls behavior, accessibility, and quality, while themes control how it looks" — a good model, but not the copy-in model Chen accepted. [18][29][31][36][45]

---

## 2. Maturity and release cadence

### 2.1 Verified snapshot (16 Dec 2026)

| Item | shadcn/ui | Meta Astryx |
|---|---|---|
| Repository | `shadcn-ui/ui`, created 4 Jan 2023; last push 15 Dec 2026. [1] | `meta/astryx` (`facebook/astryx` redirects), created 9 Jan 2026; last push 16 Dec 2026. [28] |
| Stars / forks / open issues | **130,731** / 11,425 / 1,795. [1] | **36,403** / 2,804 / 904. [28] |
| Current version | `shadcn` CLI **4.24.1**, published **4 Dec 2026**; `@shadcn/react` **0.3.1**. [20][21] | `@astryxdesign/core` **0.7.26**, published **15 Dec 2026 23:36 UTC**; CLI/build/themes at 0.7.26. [40][41] |
| Release history | npm `shadcn`: 317 total versions, 113 stable, 204 pre-release/beta/rc since Jul 2024; 2 stable in Dec 2026 (4.24.0, 4.24.1). [20] | npm core: **3,644** versions since 24 Jun 2026 — **62 stable**, **3,582 pre-release/canary**; stable releases in every month Jun–Dec 2026 (4, 8, 12, 6, 11, 12, 9). [40] |
| Cadence | Slower CLI releases; active repo (commits on 15 Dec 2026). [1][20] | Median gap between stable releases **1.86 days**, mean 2.86 days, max gap 13.2 days; canary bursts up to **140 versions in one day** (1 Nov 2026), 12 canaries on 15 Dec 2026. [40] |
| Adoption | CLI ~**19.08M** downloads in 8–14 Dec 2026; `@shadcn/react` ~7.09M; `cn` ~29.27M. [20][21][24] | `@astryxdesign/core` ~**839k** downloads in 8–14 Dec 2026; CLI ~397k. [42] |
| Maturity label | Production project (CLI v4.x); `@shadcn/react` is 0.x (0.3.1). [20][21] | **Beta**, 0.x. README says "Currently in Beta"; launch post says Beta; v0.6.0 post calls the work a "specification-backed path toward v1". No v1 release found. [29][31][39] |
| Package size | `shadcn` CLI 213.8 KB unpacked (21 files); `@shadcn/react` 56.2 KB unpacked (9 files). Copied component files: Button 3.6 KB, Sheet 5.6 KB, Drawer 11.4 KB, Message Scroller 4.3 KB, Sidebar 22.7 KB, Code Block 8.7 KB (aria-nova sizes). [18][20][21] | Core **39.75 MB** unpacked (5,592 files); CLI **27.02 MB** (3,540 files); build 141 KB; theme-neutral 329 KB (47 files). Published tarball has 120 component entry folders with `index.js`; Meta claims 150+ components (the extra entries include hooks, variants and subcomponents). [40][41] |

### 2.2 What changed in 2026

**shadcn/ui** is not standing still. Major 2026 changes documented in its changelog:

- **6 Mar 2026** — CLI v4: agent skills, presets, `--dry-run`, `--diff`, `--view`, `init --base`, templates. [9]
- **26 Jun 2026** — chat components: `MessageScroller`, `Message`, `Bubble`, `Attachment`, `Marker`; headless Message Scroller in `@shadcn/react`. [5]
- **2 Jul 2026** — Base UI becomes the default base; Radix remains supported; new components ship for both. [6]
- **17 Jul 2026** — **React Aria becomes a first-class base** (`--base aria`), with all eight styles (Vega, Nova, Maia, Lyra, Mira, Luma, Rhea, Sera). [4]
- **3 Sep 2026** — all components import `cn` from the new `cn` package; migration command `shadcn migrate cn`. [8]
- **14 Oct 2026** — `Trace`, `Code Block`, and 21 AI Elements patterns; AI SDK Elements to be deprecated in favour of shadcn's copy-in patterns. [7]

The registry also shows API churn that copied code inherits if updated: the aria `Drawer` moved from Vaul to `@base-ui/react/drawer` with a migration section (`direction` → `swipeDirection`, `asChild` → `render`), and the repo's main-branch component source uses semantic `cn-*` classes in per-style CSS while the currently served registry JSON ships expanded, style-specific Tailwind utilities. These are manageable in copied code, but upgrades are real work. [14][18][19]

**Astryx** has moved very fast in six months:

- 0.1.x → 0.7.x between 24 June and 15 December 2026; 62 stable releases in under six months. [40]
- Breaking changes in minor versions are normal, with codemods: 0.5.0 (Banner `collapsible` replaces `defaultIsExpanded`; UMD removed; BottomSheet and Stepper promoted to core), 0.6.0 (removed deprecated focus-direction overrides, hooks-path `isImeKeyEvent` re-export, Resizable aliases; visual props move to `data-*` attributes), 0.7.0 (Banner live-region roles no longer derived from `status`; earlier 0.3.0/0.2.0/0.1.x renames). [38][39]
- The 0.7.0 post explicitly calls some prop moves breaking and says to run `astryx upgrade --from <previous> --apply` before updating; 0.6.0 requires installing Core 0.6.0 first, then running the upgrade. [39]
- Latest stable 0.7.26 contains fixes only (table resize cancel, focus trap, InputGroup error text, RadioList focus, TabList insets). [38]

**Read:** shadcn is mature but its chat/AI layer and bases are still evolving quickly; copying code lets tinyBot absorb changes on its own schedule. Astryx is a serious production-grade system (Meta says 13,000+ internal apps) but its public package is explicitly Beta and changes fast enough that pinning exact versions and budgeting upgrade time is mandatory. [31][39][40]

---

## 3. React and styling stack

| | shadcn/ui (aria base) | Meta Astryx |
|---|---|---|
| React | React 19 target; React Aria base works with React 19; `@shadcn/react` peer `react >=19`. [11][21] | React **>=19** and react-dom >=19 required (peers). [29][40] |
| Primitive layer | **React Aria Components** (`react-aria-components` 1.23.0, 2 Dec 2026, Apache-2.0) for Button, Dialog, Sheet, Sidebar, Tabs, Select, Tooltip, Popover, Collapsible. Card, Message, Bubble are plain semantic `div`s; **Drawer imports `@base-ui/react` even in the aria base**; Message Scroller behaviour lives in `@shadcn/react`. [11][12][14][18][22] |
| Styling | **Tailwind CSS v4** utilities in the copied source + CSS variables; `@theme inline` maps `--primary` etc. to utilities; eight visual styles; `shadcn/tailwind.css` (16.3 KB raw, 2.0 KB gzip) provides custom variants and utilities such as `scroll-fade` and `shimmer`. [10][18][19] | **StyleX** authored internally; consumers import **pre-built CSS** `@astryxdesign/core/astryx.css` (340.5 KB raw, **50.0 KB gzip**) and a built theme CSS (`theme-neutral` theme.css 37.2 KB raw, **4.4 KB gzip**). No build plugin needed for prebuilt usage; `@stylexjs/stylex` is still a declared peer. [29][40][41] |
| Tailwind coexistence | Native. | Documented **Tailwind v4 bridge** (`@astryxdesign/core/tailwind-theme.css`, 12.1 KB raw / 3.0 KB gzip) with a required layer order (`reset, theme, base, astryx-base, astryx-theme, components, utilities`). Components accept `className`; `xstyle` for StyleX overrides. [36][43] |
| Fonts | Font comes from the app; set Tailwind `--font-sans` / CSS to **Plus Jakarta Sans** (OFL), self-hosted. shadcn/create can generate font presets. [3][10] | Theme typography sets `--font-family-body`, `--font-family-heading`, `--font-family-code`; Astryx **never loads fonts itself**. Set body/heading family to Plus Jakarta Sans and load it in the app. First-party themes ship local woff2 files and a `fonts.css`; the app owns the font. [35][41] |
| Cloudflare Worker + PWA fit | Pure browser React; Tailwind compiled at build; no Node built-ins in copied components. No SSR requirement; PWA-friendly. | Pure browser React; core dist has **0** `node:` imports; prebuilt CSS/JS can be cached by a service worker. Built themes are SSR-safe; runtime `defineTheme` injects styles at hydration (docs warn about flash in SSR, less relevant to a client-rendered PWA). [33][40] |

**Tailwind does not block Astryx.** Astryx's README says StyleX is "invisible to consumers" and Tailwind `className` overrides work; its styling guide documents a layered Tailwind v4 bridge that resolves Tailwind semantic utilities to Astryx tokens. The real cost is not "Tailwind is incompatible": it is that Astryx's component internals are driven by **Astryx theme tokens and component theme targets**, so reproducing Card Studio's exact bot-card look means writing Astryx component overrides (in its theme schema) or swizzling StyleX source, not just editing Tailwind classes in owned code. [29][36][45]

**Plus Jakarta Sans fits both.** For shadcn, set `--font-sans` in the Tailwind theme or body CSS. For Astryx, set `typography.body.family` / `typography.heading.family` in `defineTheme` (for example `'Plus Jakarta Sans'`) with a fallback stack and load woff2 yourself; theme build warns if a named family is not loaded. [10][35]

**Browser floor of the stack itself:** Tailwind v4 core is tested on Chrome 111+, Safari 16.4+, Firefox 128+. React Aria works on modern browsers without requiring CSS anchor positioning. Astryx has a higher floor (§8). [25][32]

---

## 4. Theming for per-bot colours (Card Studio)

tinyBot needs four accent scopes (Mint Deep, Apricot, Citron, Honey), each with hover/soft/focus derivatives, plus an accent-filled selected card with Ink text. The design addendum gives the measured contrast of the four fills:

| Fill | Hex | Ink contrast | White contrast |
|---|---|---:|---:|
| Apricot | `#F6A35D` | 7.86:1 | 2.04:1 |
| Mint Deep | `#17A673` | 5.14:1 | 3.12:1 |
| Citron | `#C0D956` | 10.14:1 | 1.58:1 |
| Honey | `#E8BE47` | 9.06:1 | 1.77:1 |

Ink clears 4.5:1 for text on all four, including Mint Deep. White does not. [53]

### 4.1 shadcn/ui

shadcn's documented model is CSS variables overridden in CSS; with Tailwind v4 `@theme inline`, utilities reference the variables at use time, so overrides on any wrapper cascade to children. There is no provider or theme-object API. [10]

Recommended mapping **[inference, based on the documented tokens and component source; not browser-tested here]**:

- Scope each bot with a class or `data-bot` attribute. On that scope set:
  - `--primary: <accent>` and `--primary-foreground: #1D2228` so default shadcn Buttons, badges, selected states and default `Bubble` variant use the bot accent with Ink text;
  - `--ring: <derived focus colour>` so focus rings follow the bot;
  - custom tinyBot tokens for Card Studio: `--bot-accent`, `--bot-ink`, `--bot-accent-soft`, `--bot-accent-hover`, `--bot-focus`, `--bot-row-tint`.
- **Do not** map the bot accent to `--accent`: in shadcn, `--accent` is the neutral hover/selected surface, not the brand colour. This was a round-3 warning and is still true. [10]
- Sidebar-specific tokens (`--sidebar-primary`, `--sidebar-ring`, `--sidebar-accent`) are separate; Card Studio's cards are custom components, so using `--bot-*` classes avoids fighting sidebar defaults. [10]
- `Bubble` variants compute opacity/mixes from `var(--primary)` at the component (e.g. `bg-primary/80`, `oklch(from var(--primary) …)`), so scoped `--primary` recomputes correctly inside the wrapper. Components and overlays that portal outside the bot wrapper (Sheet/Dialog/Drawer) will **not** inherit the wrapper's variables unless the portal content is also given the bot scope; pass the bot class/tokens to portal content or set them at the portal root. **[inference; verify in the spike]** [10][13][14][18]

**Derived tokens (my computation).** WCAG contrast ratios from sRGB mixes, to show that the obvious derivations have traps:

| Token | Recipe | Measured against | Mint Deep | Apricot | Citron | Honey |
|---|---|---|---:|---:|---:|---:|
| accent | given hex | white / Ink | 3.12 / 5.14 | 2.04 / 7.86 | 1.58 / 10.14 | 1.77 / 9.06 |
| soft tint | 12% accent + 88% white | Ink | 14.06:1 | 14.76 | 15.12 | 14.96 |
| hover on accent | 10% white + 90% accent | Ink | 5.77:1 | 8.44 | 10.63 | 9.56 |
| hover by darkening | 12% Ink + 88% accent | Ink | **4.28:1 — fails 4.5** | 6.42 | 8.14 | 7.31 |
| focus ring on white | 45% Ink + 55% accent | white | 6.43:1 | 4.81 | 3.94 | 4.30 |

Two findings matter for Card Studio:

1. **Do not darken the selected accent fill on hover** unless the text colour changes. Mixing 12% Ink into Mint Deep drops Ink text to 4.28:1, below 4.5:1. Lighten the fill slightly, or use an outline/offset/scale cue instead of a colour change. **[inference from computed ratios]**
2. **The raw accent cannot be the focus ring on white** for Apricot (2.04:1), Citron (1.58:1) or Honey (1.77:1); it fails the 3:1 non-text contrast minimum. A darkened focus token (45% Ink mix gives 3.94–6.43:1 on white) works on light surfaces; on an accent-filled selected card, use an Ink or white ring with an offset. **[inference from computed ratios]**

shadcn has no built-in derived hover/soft/focus token family for brand accents; tinyBot writes these tokens once and tests them. [10]

### 4.2 Meta Astryx

Astryx's theme system is more capable:

- `<Theme theme={theme} mode="system|light|dark">` applies a theme; **nested `<Theme>` providers** scope different sections (e.g. dark sidebar inside light content). A theme is a set of token overrides. [33]
- `defineTheme` configures colors (accent seed or explicit tokens), typography, radius, motion, component overrides, and responsive `adaptations` rules (viewport, pointer, contrast, reduced motion). Built theme CSS (`astryx theme build`) is the production path; runtime themes inject a style tag at hydration. [33][39]
- Accent tokens include `--color-accent`, `--color-on-accent`, `--color-accent-muted`, `--color-text-accent`, `--color-icon-accent`, and focus is tokenised (`--focus-outline-width/style/color/offset`). [34][39]
- `expandColorScale({accent})` derives an HCT palette from a seed and documents WCAG guarantees: text tones ≥4.5:1 against their surfaces, emphasized/control borders ≥3:1, for any accent. It accepts a `[light, dark]` tuple. [43]
- **Caution from the docs:** when a theme uses `color.accent`, overriding `--color-accent` alone re-points `--color-accent-muted`, `--color-text-accent` and `--color-icon-accent`, but `--color-on-accent` stays baked from the seed; set both `color.accent` and explicit `--color-on-accent` (or explicit tokens including on-accent). [33]

For tinyBot, four local themes (`mint`, `apricot`, `citron`, `honey`) built with `defineTheme`, each setting the accent fill and `--color-on-accent: #1D2228`, would be applied with a nested `<Theme>` around each bot card/chat scope. That expresses the design cleanly and keeps contrast derivation in the system. The costs: four built theme CSS payloads or runtime theme injection, a new theme vocabulary, and the same portal question for overlays opened from a scoped card (the root theme syncs `data-theme` on `<html>` for portals; per-bot portal scoping must be verified). **[inference for portal scoping]**

**No blue:** shadcn's default chart tokens include blue, and Astryx's default `--color-info` is blue (`#0074E2` light). Neither is forced on tinyBot's bot cards, but both need an explicit "no blue" token audit if any status/info/chart surface is used. [10][34]

**Verdict on theming:** both can express Card Studio per-bot colours. shadcn is simpler and lighter, with tinyBot writing the derived tokens and contrast tests. Astryx is more systematic (theme objects, nested providers, HCT derivation, focus tokens) but adds a second theme model and more machinery for what is ultimately four fixed accents. [33][34][43]

---

## 5. Card Studio visual direction against each library

Neither library ships Card Studio. The table says what is supplied vs what tinyBot builds.

| Card Studio element | shadcn/ui (aria base) | Meta Astryx | Verdict |
|---|---|---|---|
| Rounded bot cards; selected card fully filled with accent + Ink; other cards white with accent stamps; white checked row with `aria-current`; lighter tint session rows | `Card` is a plain `div` with small classes; selected state is custom. Scoped CSS variables + Tailwind classes make the exact look direct and editable. `Button`/`Card` semantics need the right `aria-expanded`/`aria-current` attributes on custom controls. [11][18][53] | `Card`, `ClickableCard`, `SelectableCard`, `SelectableCardGroup` exist, plus theme targets and `xstyle`/`className`; default `Card` is flat and bordered, and selected/accent-filled styling is custom theme/override work. [36][43] | **Custom in both.** shadcn is more direct for exact pixel/class control; Astryx provides selection primitives and a theme target schema. |
| Sessions expand/collapse ("Show all sessions for Sunny" / "Show fewer", focus stays on control, `aria-expanded`) | `Collapsible` (React Aria Disclosure) or a plain button with `aria-expanded` in owned code; behaviour is trivially correct. [18] | `Collapsible` / `CollapsibleGroup`; accessible disclosure semantics built in. [43] | **Tie.** Both need the tinyBot-specific accessible names and focus-retention test. [53] |
| Computer icons under each bot, max 4 + `+N`, per-bot recency, active/paused states | Icons are custom buttons; `lucide-react` ships laptop/monitor glyphs. `aria-label`, active fill, dot, dashed `+N` all custom. [27] | Same custom row; `Icon`/icon sets and `IconButton`/`Button` primitives; icons via installed set (`lucide-react` in theme-neutral). [41][43] | **Tie.** Pure tinyBot component. |
| Pin control only in "Computers for <bot>" | Custom control; no library involvement beyond Button/Dialog primitives. [53] | Same. | **Tie.** |
| Mobile bottom sheet / drawers | `Sheet` uses React Aria `Modal`; `Drawer` (Base UI) has drag, snap points, nested/non-modal modes; `Drawer` docs require `body { position: relative; }` for iOS Safari overflow positioning. No safe-area helper. [13][14][18] | `BottomSheet` (native `<dialog>`, grab handle, snap points, focus-time keyboard handling, padding) and `Drawer` (side panel) are in core. [39][43] | **Astryx ahead** for out-of-box mobile sheet behaviour; shadcn has both Sheet and Base UI Drawer and needs testing. |
| Desktop sidebar | `Sidebar` composition: collapsible, mobile Sheet, keyboard shortcut, cookie state, React Aria primitives; 22.7 KB copied source. [15][18] | `AppShell` + `SideNav` / `TopNav` / `MobileNav`: responsive mobile nav, skip link, landmarks, safe-area handling, collapsible side nav. [43] | **Astryx ahead** in ready-made shell behaviour; shadcn's Sidebar is a strong composition but Card Studio layout is still custom. |
| Flat surfaces, pill actions, Plus Jakarta Sans, no blue | All directly editable Tailwind classes + tokens; `rounded-full` is documented for Button. [10][11] | Theme tokens + `className`; Button radius/pill is themeable; default ChatLayout dock is frosted glass, which must be overridden for "flat". [35][43] | **shadcn easier**; Astryx possible via theme overrides. |
| Mobile bottom bar (Chat, Computers, Model, Memory) | Custom layout + owned Tailwind. | Custom; `AppShell`/`MobileNav` primitives exist. | **Tie.** |

**Summary:** Astryx saves more work on shell mechanics (sidebar/mobile nav, bottom sheet, keyboard/safe areas), while shadcn saves nothing on Card Studio layout but makes the exact Card Studio *look* and ownership simplest. Both leave bot cards, session rows, icon rows, pin and the mobile bar as tinyBot code. [53]

---

## 6. Chat components (the shell owns the chat surface)

Even with json-render for reply content, tinyBot owns the transcript frame, composer, attachments, streaming indicator, errors, retry/stop controls and code blocks. [53]

### 6.1 shadcn/ui (React Aria base)

Current React Aria docs list **65 components** (my count from the repo tree) including:

- **`Message Scroller`** — real scroll behaviour: anchored turns, follow only at live edge, preserve position when loading history, jump-to-message, visibility tracking. The behaviour is headless in `@shadcn/react` (0.3.1); the registry wrapper is 4.3 KB. [5][12][18][21]
- **`Message`**, **`Bubble`**, **`Attachment`**, **`Marker`** — `Message` and `Bubble` are plain layout `div`s with flex/max-width styling; `Bubble` has 7 variants and aligns to message; `Attachment` covers media, upload states, sizes, actions and a scrolling group. [16][18]
- **`Code Block`** — header, line numbers, wrap, diff lines, copy button, optional Shiki highlighting via a hook (`shiki` 4.6.1, MIT), no WASM. [16][27]
- **`Trace`**, **`Questionnaire`**, **`Input Group`**, plus **21 AI Elements patterns** for agentic interfaces: Chat, Message, Prompt Input, Tool, Confirmation, Reasoning, Plan, Task, Queue, Sources, Suggestion, Checkpoint, Subagent, etc. AI Elements are **copy-in patterns, not a package/runtime**. [7][17]
- **Composer:** there is no single registry "ChatComposer". `Prompt Input` is an AI Element pattern built from `InputGroup` + `Textarea` + `Attachment` + `Button`: Enter sends, Shift+Enter newline, attach button opens a file input, attachments become chips. [17]
- **Markdown:** shadcn docs tell you to render replies with **Streamdown** (`streamdown` 2.8.3, Apache-2.0) and route fenced code to `Code Block`. Streaming Markdown is therefore a third-party dependency, not a shadcn component. [16][17][27]

**Gaps found:** no software-keyboard inset handling, no safe-area handling, no home-screen PWA behaviour, and no explicit iOS focus/scroll handling in shadcn's repo docs or registry components (grep of the main tree returned zero hits for `safe-area`, `viewport-fit`, `visualViewport`, `interactive-widget`, "software keyboard" and "PWA"). The composer's mobile behaviour, keyboard insets, safe areas and `100dvh` layout are tinyBot work in the shadcn path. [19]

### 6.2 Meta Astryx

Astryx has the most complete chat suite reviewed so far:

- **`ChatLayout`** — full chat shell: messages in page flow, composer fixed at the bottom in a dock, density presets, auto-scroll, "new messages" scroll button, frosted blur dock. Its doc states that where the visual viewport shrinks for the software keyboard, the composer stays above the keyboard and a conversation at its newest message stays there; Chrome Android follows Gboard's animation; Safari iOS (browser **and home-screen app**) and Firefox Android move above the keyboard when reported; on touch in a top-level page, every focus route to the composer avoids page scroll. [43]
- **`ChatComposer`** — shell with drawer, header, input, footer, send/stop, status message, controlled/uncontrolled draft, custom-input contract; **`ChatComposerDrawer`** for attachments/context chips; **`ChatComposerInput`**, send and dictation buttons. [43]
- **`ChatMessageList`** — `role="log"` + `aria-live="polite"`, density, infinite-scroll (`scrollToTopAction`), alignment. [43]
- **`ChatMessage`**, **`ChatMessageBubble`**, **`ChatMessageMetadata`**, **`ChatSystemMessage`**, **`ChatToolCalls`** — sender, metadata, system messages, and a tool-call component with grouped/collapsed calls, durations, result detail and code blocks. [43]
- **`Markdown`** — built-in Markdown renderer with `isStreaming` incremental parsing and fade-in, heading-level shifting, safe URL handling, custom node renderers, table scrolling. **`useStreamingText`** smooths bursty streams. [43]
- **`CodeBlock`** — built-in syntax highlighting for roughly two dozen languages (ts/js/tsx/jsx, json, html/xml/svg, css/scss/less, python, bash/sh/zsh/shell, php, hack, yaml, markdown, c/cpp, sql, rust, kotlin, swift, go, with more importable), title/language label, line numbers, copy, diff; no third-party Shiki required (the core package declares no Shiki dependency). [43]
- Templates: **`ai-chat`** and **`messaging-shell`**. [44][46]

**Verdict:** Astryx saves the most work on the chat surface, especially the mobile composer/keyboard behaviour and Markdown/tool-call components. shadcn has a strong scroll engine (`Message Scroller`) and comprehensive copy-in primitives and AI Element patterns, but tinyBot still assembles the composer, adds Streamdown/Shiki, and builds the mobile keyboard/safe-area behaviour. [12][17][43]

---

## 7. Mobile PWA behaviour and browser support

### 7.1 iPhone keyboard, safe areas and home-screen PWA

**Astryx (verified in source/docs):**

- `ChatLayout` uses a keyboard module that measures the visual-viewport shrinkage (layout viewport height minus visual viewport height × scale), handles Chrome Android's animated keyboard, Safari iOS in-browser and home-screen app, and Firefox Android; it keeps focus routes from scrolling the page and restores page position if Firefox pans. [32][43]
- `BottomSheet` with `height="tall"` uses the same keyboard model; the v0.5.0 notes say the mobile keyboard no longer shifts the page or moves detents. [32][39]
- `AppShell` documents `viewport-fit=cover` plus `apple-mobile-web-app-status-bar-style: black-translucent` for installed PWAs; it extends the header under the status bar and keeps header items and content ends inside safe areas. It renders a skip link, banner and main landmarks. [43]
- Browser-support page explicitly says Safari iOS in-browser and as a home-screen app are handled. [32]

**shadcn/ui:**

- I found no handling, utility or guidance for iPhone keyboard insets, `env(safe-area-inset-*)`, `viewport-fit=cover`, home-screen PWA, or visual-viewport tracking in the repo's docs or registry components. Default templates use `width=device-width, initial-scale=1` only. [19]
- The `Drawer` docs note one iOS Safari detail: the Base UI drawer overlay is absolutely positioned and needs `body { position: relative; }` to cover the viewport after page scroll on iOS Safari. This is a bug workaround, not keyboard/safe-area support. [14]
- `Sheet` is a fixed React Aria modal; bottom placement, padding and safe-area insets must be authored by tinyBot. [13][18]

If shadcn is chosen, tinyBot must own: `viewport-fit=cover` meta and `apple-mobile-web-app-status-bar-style`, safe-area padding on header/composer/sheets, `visualViewport` keyboard-inset logic (or ported ideas from Astryx's MIT implementation with attribution), focus/scroll retention while typing, and real-device tests in Safari and a home-screen PWA. This is the clearest functional gap in the shadcn path. [32][43][53]

### 7.2 Browser support: Astryx Safari 26+ claim verified and quantified

Astryx's browser-support page (fetched 16 Dec 2026) defines:

| Tier | Chrome/Edge | Safari | Firefox | Experience |
|---|---|---|---|---|
| **Tier 1 — full fidelity** (Baseline 2026) | 125+ | **26+** | 147+ | Everything works, including CSS anchor positioning. |
| **Tier 2 — functional** (Baseline − 2 years) | 114+ | **17+** | 125+ | Components open, dismiss and are usable; **anchor positioning is missing**, so tooltips, menus, popovers, selectors, date pickers and other layered surfaces may not be positioned next to their trigger. |
| Tier 3 — best-effort | older | older | older | Does not crash; `light-dark()` unavailable so theme colours may fall back. |

Only three platform features set the floor: CSS anchor positioning (the tightest, Baseline 2026 → Safari 26+), the Popover API (Baseline 2025 → Safari 17+), and CSS `light-dark()` (widely available since mid-2024). Everything else (`:has()`, `color-mix()`, container queries, `<dialog>`) needs no special handling. [32]

**Quantified answer to the round-4 note:** Yes, full fidelity requires **Safari 26+ / iOS·iPadOS 26+**. **Safari/iOS 17–25** is officially Tier 2 and functional, but any menu, popover, tooltip, dropdown, select, date picker, overflow menu or flyout may open **unpositioned**. Astryx offers three customer-side options for Tier 2: a conditional anchor-positioning polyfill, a JS positioning fallback (e.g. a floating-element positioner), or accepting degraded positioning. Its docs do not ship a polyfill or fallback. [32]

By contrast, shadcn's React Aria base does not depend on CSS anchor positioning, and Tailwind v4's core floor is Safari 16.4+ (Chrome 111+, Firefox 128+). React Aria positions layers with JavaScript. For an older iPhone/iPad PWA audience, shadcn has the lower browser floor. [25][26]

---

## 8. Accessibility, bundle size, maintenance and supply chain

### 8.1 Accessibility

- **shadcn/ui:** where it uses React Aria Components, it inherits WAI-ARIA/APG behaviour, keyboard/focus management, screen-reader support and testing across devices/browsers/screen readers from Adobe's React Aria. Component docs include accessibility guidance (e.g. do not use RAC Button for links; label icon-only actions; label attachment triggers). However, Card, Message, Bubble and the composer pattern are plain markup; the aria Drawer uses Base UI; and tinyBot's custom bot cards/session controls/icon rows need their own accessible names, roles and focus tests. [11][14][16][18][26]
- **Astryx:** component docs carry explicit accessibility sections with WCAG criteria (e.g. Button contrast criteria, icon-only labels; Switch track/thumb 1.4.11, 3:1), `ChatMessageList` provides `role="log"` and `aria-live="polite"`, shared dismissal stack handles Escape top-most layer, and the published dist includes compiled artifacts for browser a11y spec files. `AppShell` owns skip link, banner and main landmarks. Its default themes are built from contrast-checked derivations (`expandColorScale` guarantees text ≥4.5:1 and non-text borders ≥3:1). [37][38][43]

Neither library can supply the tinyBot-specific contracts: accessible names such as "MacBook Pro for Sunny", "Show all sessions for Sunny", "Unpin MacBook Pro for Sunny", `aria-current="true"` on the checked row, focus staying on the toggle, and the four-fill contrast rules. Those remain tinyBot tests in either shell. [53]

### 8.2 Bundle size (measured on 16 Dec 2026)

I bundled representative entry points with **esbuild 0.28** (ESM, minified, tree-shaking enabled, React and ReactDOM external), using the published `@astryxdesign/core@0.7.26` and the served `aria-nova` shadcn sources with their real dependencies (`react-aria-components@1.23.0`, `cn`, `@shadcn/react@0.3.1`, `@stylexjs/stylex`, `intl-messageformat`). These numbers exclude React (~45 KB gzip separately), fonts, and CSS; they are a relative comparison, not a full-app budget.

| Entry | shadcn/ui (JS gzip) | Astryx (JS gzip) |
|---|---:|---:|
| Single Button | **25.0 KB** (69 KB raw) | **71.4 KB** (212 KB raw) |
| Button + Card + Dialog + Sheet/Drawer | **38.7 KB** (113 KB raw) | **97.0 KB** (293 KB raw) |
| Chat surface: Message Scroller + Message + Bubble + Attachment + Button vs Astryx ChatLayout + ChatComposer + ChatMessageList + ChatMessage + ChatMessageBubble | **32.7 KB** (96 KB raw) | **122.7 KB** (359 KB raw) |
| AppShell + Button | n/a | **110.3 KB** (322 KB raw) |

Why Astryx is heavier in JS even for one Button: its Button imports Layer/useLayer, Tooltip, Spinner, hit-area/press helpers, and the i18n runtime (`intl-messageformat` / ICU parser accounted for ~30 KB raw in the Button bundle). shadcn's Button bundle is mostly React Aria's press/focus hooks plus the `cn` engine. [18][40]

CSS (measured from published files):

- Astryx: `astryx.css` **340.5 KB raw / 50.0 KB gzip** (all components); `theme-neutral/theme.css` **37.2 KB raw / 4.4 KB gzip**; `tailwind-theme.css` 12.1 KB raw / 3.0 KB gzip; `reset.css` 11.9 KB raw; theme `fonts.css` 3.75 KB raw / 0.73 KB gzip plus local woff2 files. [41][43]
- shadcn: Tailwind emits only used utilities; `shadcn/tailwind.css` is **16.3 KB raw / 2.0 KB gzip**; copied component source is small (see §2.1). Tailwind's output size depends on the app's utility usage. [18][19]

Caveat: Astryx ships per-component `exports` (186 subpaths) and tree-shakes, so actual results depend on what is imported; the table uses subpath imports. The trend is consistent though: **Astryx's client bundle is roughly 2–4× the gzip JS of the equivalent shadcn React Aria slice** in this test, plus a larger global CSS file. [40]

### 8.3 Maintenance and breaking-change risk

- **shadcn:** high activity and several 2026 architecture changes (bases, styles, `cn`, chat/AI additions, Drawer primitive migration, main-branch semantic style-class refactor). Copied code is yours, so upstream breaks are opt-in, but updates must be diffed/merged and AI Elements are patterns you copy, not a versioned runtime. `@shadcn/react` is 0.x (0.3.1). Pin the base/style at init and track upstream diffs in CI. [4][7][8][9][14][18][19][21]
- **Astryx:** Beta 0.x with breaking changes in minor versions and mandatory codemod runs (`astryx upgrade --from`). Strong tooling (codemods, specs, upgrade docs) reduces migration pain, but rapid stable cadence (median <2 days) and thousands of canaries mean version pinning and upgrade budgeting are essential. 904 open issues. v1 is not shipped. [28][38][39][40]

### 8.4 Supply chain, install scripts and telemetry

- **shadcn:** `shadcn@4.24.1` has npm provenance/SLSA attestations; the published CLI has no `postinstall`; grep of its published `dist` for telemetry/analytics/Sentry/PostHog returned nothing. It depends on many Node packages (Babel, recast, prompts, MCP server, etc.) as a dev-only CLI. The copied components have small runtime deps. [18][20]
- **Astryx:** core, CLI, build and theme packages publish with SLSA provenance attestations. Core `postinstall` only prints a local "run `astryx init`" nudge and loads a local state helper; I found no network call. Grep of the published core and CLI packages for telemetry/analytics/PostHog/Segment found no telemetry module (I cannot prove a negative for every code path; this is a code search, not a network audit). `astryx init` intentionally writes an Astryx guide into `AGENTS.md`/`CLAUDE.md`; that is a local file side effect to expect. Core has one runtime dependency (`intl-messageformat` 12.x, BSD-3-Clause); the CLI is large (27 MB, includes esbuild-wasm, jscodeshift, Babel). [40][41][43][47]
- **Fonts/offline:** both work with self-hosted Plus Jakarta Sans; Astryx theme packages ship woff2 + `fonts.css` locally, which is PWA-friendly. Avoid pulling Google Fonts at runtime for an offline PWA. [35][41]
- **json-render** (for completeness): Apache-2.0, `@json-render/core` depends on Zod; round 4 found no install script/telemetry in the published packages. Nothing in this round changes that. [51][54]

---

## 9. json-render reply UI as the component base

**Decision held:** reply content uses json-render. This section only checks how the shell choice interacts with that.

### 9.1 What json-render actually ships

- `@json-render/core` **0.24.0** (9 Dec 2026, Apache-2.0, 20,128 GitHub stars), `@json-render/react` 0.24.0, `@json-render/shadcn` 0.24.0. [48][51]
- `@json-render/shadcn` contains **36 prebuilt shadcn/ui components built on Radix UI + Tailwind CSS**; its dependencies include `radix-ui`, `vaul`, `lucide-react`, `clsx`, `tailwind-merge`, `class-variance-authority`, and it requires Tailwind CSS. [50][51]
- A json-render **catalog** is Zod schemas + descriptions (`defineCatalog`); a **registry** maps catalog names to arbitrary React components (`defineRegistry`). Custom components sit alongside or replace the prebuilt set. [49][50]

### 9.2 Does json-render have or support Astryx components?

- **No prebuilt Astryx catalog or integration exists.** A grep of the json-render repository (main, 16 Dec 2026) for "Astryx" returned 0 hits; "react-aria" also returned 0 hits. There is no `@json-render/astryx` package. [52]
- **Technically, yes, via a custom registry.** Because `defineRegistry` takes any React component function, tinyBot could write Zod definitions and registry wrappers that render Astryx components inside `<Renderer>`. Nothing in json-render requires Radix or shadcn; the prebuilt package is optional. [49][50]

### 9.3 What tinyBot must build either way

- The prebuilt `@json-render/shadcn` package does **not** match tinyBot's shadcn React Aria base either (it is Radix + Vaul + Tailwind, not React Aria), and it does not match Astryx. Using it would introduce a third visual/primitive stack. **Do not use `@json-render/shadcn` as the tinyBot registry.** [50][51]
- With **either** shell, tinyBot builds its own catalog/registry:
  - a small, static, presentational catalog of reply components (text/heading, card, stack/grid, badge, callout, table, code block, link/button-as-event, etc.) with Zod props and descriptions;
  - a tinyBot-owned registry mapping each to the shell's own components and Card Studio tokens;
  - the system prompt via `catalog.prompt()`, streaming adapter from the Bot DO WebSocket, validation/fallback to prose, URL sanitisation, and tests against **DeepSeek 4.1 Flash 1214**;
  - authority rules: no `Query`/`Mutation`/`toolProvider`-style authoritative controls; a reply button can only emit a normal user message that the Bot DO checks, never approve/pause/stop/undo. [49][50][53]
- If shadcn is the shell, the registry reuses tinyBot's copied React Aria components and CSS variables; if Astryx is the shell, the registry reuses Astryx components and its theme. In both cases, the catalog work is the same size; shadcn has the small advantage that the registry components are the same owned code as the shell, while Astryx has more chat primitives already styled to its theme. [18][43]

The choice of main model is library-neutral: neither shell nor json-render is model-specific; DeepSeek support lives in the Worker/Pi harness and in catalog prompt/validation testing. [49][53]

---

## 10. Ranked recommendation, risks and open questions

### 10.1 Ranked recommendation (input for Chen)

**1. shadcn/ui on its React Aria base, with tinyBot-owned Card Studio components and a tested mobile chat foundation.**

Why it ranks first:

- Matches the accepted copy-in ownership model and the locked Card Studio visual exactly: Tailwind classes and CSS variables in owned code, no library aesthetics to fight. [10][18]
- Lowest browser floor for an iPhone PWA audience (no CSS anchor-positioning dependency; Tailwind v4 Safari 16.4+, React Aria JS positioning). [25][26][32]
- Smaller client JS in my measurements (roughly 33 KB vs 123 KB gzip for the sampled chat slice), important for a PWA. [§8.2]
- Still supplies real chat building blocks: `Message Scroller` behaviour, `Message`, `Bubble`, `Attachment`, `Code Block`, `Trace`, `Questionnaire`, and 21 AI Elements patterns. [5][7][12][16][17]
- Its known gaps are concrete, bounded implementation work: composer assembly, Streamdown/Shiki, iPhone keyboard insets, safe areas, home-screen PWA focus/scroll behaviour, and portal-scoped bot tokens. These can be built and tested by tinyBot without adopting a Beta design system.

What must be true: a short real-device spike on an iPhone (Safari + home screen PWA) proves the shadcn `Sheet` or Base UI `Drawer` bottom sheet passes focus/Escape/keyboard/safe-area checks, and the composer handles the software keyboard acceptably. Borrowing behaviour (and, if copied, MIT-attributed code) from Astryx's `ChatLayout`/keyboard module is permitted and recommended as a reference.

**2. Meta Astryx.**

Why it might win:

- It is the only option that ships a complete `AppShell` + `ChatLayout` + `ChatComposer` + `BottomSheet` suite with iPhone Safari/home-screen keyboard handling, safe-area support and streaming Markdown/tool-call components out of the box. [32][43][44]
- Its theme system (nested `Theme`, `defineTheme`, explicit `--color-on-accent`, focus tokens, HCT contrast guarantees) is excellent for per-bot colours and design-system governance. [33][34][43]
- If the team would rather adopt a design system than own copied component code, Astryx is the stronger product.

What must be true: Chen accepts Beta 0.x with rapid breaking changes and codemods, a StyleX-based theme/component vocabulary alongside Tailwind (or replaces Tailwind with Astryx's model), a larger client bundle, and the Safari 26+ full-fidelity floor (or commissions a Tier-2 positioning fallback). Card Studio still requires theme overrides/swizzle and real-device testing. If Astryx is chosen, use it end-to-end (shell + chat + json-render registry), not as a partial mix.

**No hybrid.** Do not install Astryx next to copied shadcn components or use Astryx only for chat while the shell is shadcn: two token systems, two styling architectures, duplicated accessibility semantics and visual drift. [29][36]

### 10.2 What would flip the recommendation

- The team wants minimal chat/mobile work and is willing to accept Astryx Beta, StyleX/theme model and Safari 26+ (or polyfill) → **Astryx #1**.
- The iPhone PWA spike on shadcn's Sheet/Drawer/composer shows keyboard/safe-area/focus failures that cannot be fixed within the shell budget → **Astryx #1**.
- Astryx reaches v1 with a stable API and wider Tier-1 Safari coverage before tinyBot builds its chat surface → reconsider.
- tinyBot must support iOS 17–25 at full visual fidelity with no polyfill → **shadcn clearly #1**.

### 10.3 Risks

| Risk | shadcn path | Astryx path |
|---|---|---|
| Copy-in drift / upgrade work | Copied components diverge; upstream changes (`cn`, `render`, Drawer primitive, styles) need manual merges. Mitigate with pinned base/style, upstream diff checks and owning the files. [8][9][14][18] | Package updates are central, but Beta 0.x breaking changes require running codemods and retesting; canary/stable cadence is very fast. [38][39][40] |
| Mobile PWA keyboard/safe areas | Must build and test; no library help found. Highest implementation risk. [19] | Built into ChatLayout/AppShell/BottomSheet; still needs real-device verification for tinyBot's flows. [32][43] |
| Browser floor | Tailwind v4 Safari 16.4+; React Aria JS positioning. [25][26] | Safari 26+ for full fidelity; Safari 17–25 overlays may be unpositioned. [32] |
| Per-bot theming/contrast | Custom derived tokens; raw accent focus rings fail 3:1 for three of four colours; darkening selected fill breaks Ink contrast for Mint Deep. tinyBot owns tests. [§4.1] | Theme system derives/validates contrast, but `--color-on-accent` must be set explicitly; four theme scopes/portals must be verified. [33][43] |
| Styling-model mismatch | Tailwind + React Aria is the chosen foundation; nothing new. | Astryx is StyleX-authored with its own tokens and theme targets; exact Card Studio means theme overrides or swizzled StyleX code. [36][45] |
| Bundle/performance | Smaller in measured comparison; Streamdown/Shiki add weight for replies. | Roughly 2–4× JS gzip in the measured slices; global CSS ~50 KB gzip. [§8.2] |
| Beta/churn | CLI stable; chat/AI surface still young (`@shadcn/react` 0.x). | Explicitly Beta 0.x, v1 not shipped, 904 open issues. [28][29][39] |
| Supply chain / install side effects | CLI is dev-only, no telemetry found; copied code has Apache/MIT/ISC deps. [18][20] | Prebuilt CSS/theme packages; no telemetry found in code search; CLI writes AGENTS.md/CLAUDE.md on init; large CLI dependency tree. [41][43] |
| Mixing with json-render prebuilt shadcn | `@json-render/shadcn` is Radix+Tailwind, not React Aria; build tinyBot's own registry. [50] | No Astryx integration exists; build tinyBot catalog/registry over Astryx components. [52] |

### 10.4 Open questions for Chen

1. **Mobile chat build vs adoption:** Is tinyBot willing to own the iPhone PWA composer/keyboard/safe-area implementation in the shadcn path (with a 1–2 day real-device spike), or is Astryx's built-in `ChatLayout` behaviour the deciding factor?
2. **Oldest supported iPhone/iPad:** What is the minimum iOS/Safari version tinyBot must support at full visual fidelity? If it includes iOS 17–25, Astryx Tier 1 is not met without a polyfill/fallback.
3. **Styling model:** Is a second styling/token model (StyleX-authored components, Astryx theme objects, optional Tailwind bridge) acceptable, or does tinyBot want to stay all-in on Tailwind + owned code?
4. **Beta policy:** Is depending on a Beta 0.x design system with frequent minor breaking changes and codemods acceptable for the shell, or must the shell be on a stable release line?
5. **If Astryx:** Are we willing to adopt it end-to-end (shell + chat + json-render registry) and avoid mixing with shadcn? And do we accept a larger bundle?
6. **If shadcn:** Confirm the aria `Drawer` (Base UI) vs aria `Sheet` (React Aria) for the mobile bottom sheet after the iPhone spike; confirm portal-scoped per-bot tokens.
7. **Performance budget:** What JS/CSS gzip budget applies to the PWA shell and first chat screen?
8. **Fonts:** Confirm self-hosted Plus Jakarta Sans (OFL) for both paths, cached by the service worker.

---

## 11. Sources

All URLs were consulted on 16 December 2026. Registry/API values are point-in-time.

**shadcn/ui**

1. shadcn/ui GitHub repository metadata (stars, forks, issues, dates, licence) — https://api.github.com/repos/shadcn-ui/ui
2. shadcn/ui README and LICENSE — https://raw.githubusercontent.com/shadcn-ui/ui/main/README.md ; https://raw.githubusercontent.com/shadcn-ui/ui/main/LICENSE.md
3. shadcn/ui changelog index — https://ui.shadcn.com/docs/changelog
4. shadcn changelog, "July 2026 — React Aria" (17 Jul 2026) — https://ui.shadcn.com/docs/changelog/2026-07-react-aria
5. shadcn changelog, "June 2026 — Components for Chat Interfaces" (26 Jun 2026) — https://ui.shadcn.com/docs/changelog/2026-06-chat-components
6. shadcn changelog, "July 2026 — Base UI as the Default" (2 Jul 2026) — https://ui.shadcn.com/docs/changelog/2026-07-base-ui-default
7. shadcn changelog, "October 2026 — Trace, Code Block and AI Elements" (14 Oct 2026) — https://ui.shadcn.com/docs/changelog/2026-10-ai-elements
8. shadcn changelog, "September 2026 — cn" (3 Sep 2026) — https://ui.shadcn.com/docs/changelog/2026-09-cn
9. shadcn changelog, "March 2026 — shadcn/cli v4" (6 Mar 2026) — https://ui.shadcn.com/docs/changelog/2026-03-cli-v4
10. shadcn Theming (CSS variables, tokens, `@theme inline`, default theme) — https://ui.shadcn.com/docs/theming
11. shadcn React Aria Button docs — https://ui.shadcn.com/docs/components/aria/button
12. shadcn React Aria Message Scroller docs — https://ui.shadcn.com/docs/components/aria/message-scroller
13. shadcn React Aria Sheet docs — https://ui.shadcn.com/docs/components/aria/sheet
14. shadcn React Aria Drawer docs (Base UI; iOS Safari `body { position: relative; }`) — https://ui.shadcn.com/docs/components/aria/drawer
15. shadcn React Aria Sidebar docs — https://ui.shadcn.com/docs/components/aria/sidebar
16. shadcn React Aria Attachment and Code Block docs — https://ui.shadcn.com/docs/components/aria/attachment ; https://ui.shadcn.com/docs/components/aria/code-block
17. shadcn AI Elements (React Aria): Prompt Input, Chat, Message — https://ui.shadcn.com/docs/ai-elements/aria/prompt-input ; https://ui.shadcn.com/docs/ai-elements/aria/chat ; https://ui.shadcn.com/docs/ai-elements/aria/message
18. shadcn served registry JSON (aria-nova and aria-rhea items: button, card, dialog, sheet, drawer, sidebar, message-scroller, message, bubble, attachment, code-block, etc.) — https://ui.shadcn.com/r/styles/aria-nova/button.json (and sibling URLs under https://ui.shadcn.com/r/styles/aria-nova/ and /aria-rhea/)
19. shadcn/ui repository main tree (registry bases, docs, templates, CSS; grep for safe-area/keyboard/PWA), `packages/shadcn/src/tailwind.css` — https://github.com/shadcn-ui/ui ; https://raw.githubusercontent.com/shadcn-ui/ui/main/packages/shadcn/src/tailwind.css
20. npm registry `shadcn` (versions, dates, licence, size) and downloads — https://registry.npmjs.org/shadcn ; https://api.npmjs.org/downloads/point/last-week/shadcn
21. npm registry `@shadcn/react` and downloads — https://registry.npmjs.org/@shadcn/react ; https://api.npmjs.org/downloads/point/last-week/@shadcn/react
22. npm registry `react-aria-components` and downloads — https://registry.npmjs.org/react-aria-components ; https://api.npmjs.org/downloads/point/last-week/react-aria-components
23. npm registry `@base-ui/react` — https://registry.npmjs.org/@base-ui/react
24. npm registry `cn` and downloads — https://registry.npmjs.org/cn ; https://api.npmjs.org/downloads/point/last-week/cn
25. Tailwind CSS v4 browser compatibility — https://tailwindcss.com/docs/compatibility
26. React Aria Quality (accessibility, WAI-ARIA, screen readers, testing) — https://react-aria.adobe.com/quality
27. npm registry `streamdown`, `shiki`, `class-variance-authority`, `lucide-react` — https://registry.npmjs.org/streamdown ; https://registry.npmjs.org/shiki ; https://registry.npmjs.org/class-variance-authority ; https://registry.npmjs.org/lucide-react

**Meta Astryx**

28. Astryx GitHub repository metadata — https://api.github.com/repos/meta/astryx
29. Astryx README (Beta, React 19 + StyleX, packages) and core README — https://raw.githubusercontent.com/meta/astryx/main/README.md ; https://raw.githubusercontent.com/meta/astryx/main/packages/core/README.md
30. Astryx LICENSE — https://raw.githubusercontent.com/meta/astryx/main/LICENSE
31. Astryx launch post, "Introducing Astryx by Meta" (18 Jun 2026) — https://astryx.atmeta.com/blog/introducing-astryx
32. Astryx Browser support (Tier 1/2/3, CSS anchor positioning, on-screen keyboard, older browsers) — https://astryx.atmeta.com/docs/browser-support
33. Astryx Theming (Theme, defineTheme, nested themes, runtime vs built, theme add/eject) — https://astryx.atmeta.com/docs/theme
34. Astryx All Tokens (colour tokens, accent/on-accent, focus, typography) — https://astryx.atmeta.com/docs/tokens
35. Astryx Typography (font families, custom fonts, app-loaded fonts) — https://astryx.atmeta.com/docs/typography
36. Astryx Other styling libraries (Tailwind v4 bridge, layer order, className/xstyle) — https://astryx.atmeta.com/docs/styling-libraries
37. Astryx Principles — https://astryx.atmeta.com/docs/principles
38. Astryx changelog / release notes (core 0.7.26 and pages `/changelog/core/2` … `/changelog/core/15`) — https://astryx.atmeta.com/changelog
39. Astryx release posts: v0.7.0 (12 Oct 2026), v0.6.0 (10 Sep 2026), v0.5.0 (24 Aug 2026) — https://astryx.atmeta.com/blog/astryx-v0-7-0 ; https://astryx.atmeta.com/blog/astryx-v0-6-0 ; https://astryx.atmeta.com/blog/astryx-v0-5-0
40. npm registry `@astryxdesign/core` (versions/times, size, dependencies/peers, exports) and tarball — https://registry.npmjs.org/@astryxdesign/core ; https://registry.npmjs.org/@astryxdesign/core/-/core-0.7.26.tgz
41. npm registry `@astryxdesign/cli`, `@astryxdesign/build`, `@astryxdesign/theme-neutral` (sizes, files, dependencies, CSS/font assets) — https://registry.npmjs.org/@astryxdesign/cli ; https://registry.npmjs.org/@astryxdesign/build ; https://registry.npmjs.org/@astryxdesign/theme-neutral
42. npm downloads for `@astryxdesign/core` and `@astryxdesign/cli` — https://api.npmjs.org/downloads/point/last-week/@astryxdesign/core ; https://api.npmjs.org/downloads/point/last-week/@astryxdesign/cli
43. Astryx core source and docs: `ChatLayout.doc.mjs`, `ChatComposer.doc.mjs`, `ChatMessageList.doc.mjs`, `AppShell.doc.mjs`, `BottomSheet.doc.mjs`, `Drawer.doc.mjs`, `Card.doc.mjs`, `CodeBlock.doc.mjs`, `Markdown.doc.mjs`, `expandColorScale.ts`, `postinstall.mjs`, `keyboard/README.md`, `tailwind-theme.css` — https://raw.githubusercontent.com/meta/astryx/main/packages/core/src/Chat/ChatLayout.doc.mjs ; https://raw.githubusercontent.com/meta/astryx/main/packages/core/src/Chat/ChatComposer.doc.mjs ; https://raw.githubusercontent.com/meta/astryx/main/packages/core/src/AppShell/AppShell.doc.mjs ; https://raw.githubusercontent.com/meta/astryx/main/packages/core/src/BottomSheet/BottomSheet.doc.mjs ; https://raw.githubusercontent.com/meta/astryx/main/packages/core/src/theme/expandColorScale.ts ; https://raw.githubusercontent.com/meta/astryx/main/packages/core/scripts/postinstall.mjs ; https://raw.githubusercontent.com/meta/astryx/main/packages/core/src/keyboard/README.md ; https://raw.githubusercontent.com/meta/astryx/main/packages/core/src/tailwind-theme.css
44. Astryx component docs and templates: ChatLayout, ChatComposer, AppShell, BottomSheet, ai-chat, messaging-shell — https://astryx.atmeta.com/components/ChatLayout ; https://astryx.atmeta.com/components/ChatComposer ; https://astryx.atmeta.com/components/AppShell ; https://astryx.atmeta.com/components/BottomSheet ; https://astryx.atmeta.com/templates/ai-chat ; https://astryx.atmeta.com/templates/messaging-shell
45. Astryx CLI swizzle documentation — https://raw.githubusercontent.com/meta/astryx/main/packages/cli/clients/cli/commands/swizzle.doc.mjs ; https://astryx.atmeta.com/docs/cli
46. Astryx blog index and sitemap — https://astryx.atmeta.com/blog ; https://astryx.atmeta.com/sitemap.xml
47. npm registry `@stylexjs/stylex`, `intl-messageformat`, `lucide-react` (licences) — https://registry.npmjs.org/@stylexjs/stylex ; https://registry.npmjs.org/intl-messageformat ; https://registry.npmjs.org/lucide-react

**json-render**

48. json-render GitHub repository metadata (stars, licence, dates) — https://api.github.com/repos/vercel-labs/json-render
49. json-render README (catalog, registry, renderer, shadcn package) — https://raw.githubusercontent.com/vercel-labs/json-render/main/README.md
50. json-render `@json-render/shadcn` API (36 components, Radix UI + Tailwind, custom components) — https://json-render.dev/docs/api/shadcn
51. npm registry `@json-render/core`, `@json-render/react`, `@json-render/shadcn` — https://registry.npmjs.org/@json-render/core ; https://registry.npmjs.org/@json-render/react ; https://registry.npmjs.org/@json-render/shadcn
52. json-render repository main tree (searched for Astryx / React Aria references) — https://github.com/vercel-labs/json-render

**tinyBot project inputs and prior round**

53. Local tinyBot inputs in `./inputs/`: `PRD.md`, `BOT-SESSIONS.md`, `BOT-COMPUTER-ICONS.md`, `NAVIGATION-BOTS-AND-SESSIONS.md`, `CHAT-PIN-AND-MACHINE-NOTES.md`, `grok-bot-alternative-design-v7.html`
54. Round 4 research report in this folder, `./RESEARCH-META-AND-JSONRENDER.md` (previous json-render telemetry check and short Astryx note)

**Measurements in this report (not external sources)**

- Bundle figures in §8.2: my esbuild 0.28 build of published packages on 16 Dec 2026 (ESM, minified, tree-shaken, React/ReactDOM external).
- Contrast mixes in §4.1: my WCAG relative-luminance calculations on sRGB colour mixes of the four specified fills with Ink `#1D2228` and white.


<div class="appendix"></div>

# Opinion, round 5: shadcn/ui vs Meta Astryx for the tinyBot app shell

**Reviewer:** Claude Opus 5.5 · **Date:** 16 December 2026
**Reviewed:** `RESEARCH-SHADCN-VS-ASTRYX.md` (read in full). Checked against my round 3 and round 4 opinions, `RESEARCH-META-AND-JSONRENDER.md` and `inputs/PRD.md` (Mobile, Session behaviour, Visual requirements).
**Taken as given:** reply content is json-render. The main runtime model is DeepSeek 4.1 Flash 1214. Copying shadcn source into the repo is fine. The shell choice is open until Chen decides.

**Spot checks I ran today (16 Dec 2026):**
- **npm registry metadata** for `shadcn`, `@shadcn/react`, `@astryxdesign/core`, `/cli`, `/build` and `/theme-neutral`, `react-aria-components`, `@base-ui/react`, `@stylexjs/stylex`, `intl-messageformat`, `streamdown`, `cn` and `@json-render/core`, `/react` and `/shadcn`. I also pulled the full version histories of `shadcn` and `@astryxdesign/core`.
- **GitHub API** for `shadcn-ui/ui`, `meta/astryx` and `vercel-labs/json-render`. I listed json-render's `packages/` folder and ran code searches for "astryx" and "react-aria" in that repo.
- **Published tarballs:**
  - `@astryxdesign/core@0.7.26`: CSS sizes; the `keyboard/` module; the Layer engine (anchor positioning and fallbacks); the `ChatLayout` and `AppShell` docs; `defineTheme.ts` and `expandColorScale.ts`.
  - `@astryxdesign/theme-neutral@0.7.26`: CSS sizes.
  - `react-aria-components@1.23.0` and `react-aria`: Modal, Sheet and `usePreventScroll`.
- **Served shadcn registry JSON** (`aria-nova`, and `aria-rhea` for Bubble) for 15 items. I checked imports, declared dependencies and modern-CSS use.
- **Astryx browser-support page**, fetched live.
- **My own esbuild 0.28 bundle run** using the published packages and the served aria-nova sources (ESM, minified, React external), including the slices the report did not measure.
- **The report's contrast arithmetic**, recomputed.

I changed nothing in this folder except this file. Scratch files are in `/tmp/r5`.

---

## 1. Verdict

**shadcn/ui on its React Aria base (aria-nova style) still fits tinyBot's shell better than Astryx. But the margin is narrower than the report suggests, and some of the reasons are different.**

- **Why shadcn wins:**
  - **Ownership.** Card Studio is a custom look. With shadcn, the bot cards, session rows, pills and per-bot colours are tinyBot's own Tailwind code.
  - **Stability.** Astryx is Beta 0.x. It has had 62 stable releases in six months and ships breaking changes in minor versions. tinyBot would be tracking a moving dependency for its whole shell.
  - **Size.** shadcn is lighter, though by about 1.4×, not the 2–4× the report quotes, once Markdown is counted (§2.4).
- **Astryx's one real advantage is the iPhone chat composer.**
  - Its `ChatLayout` handles the software keyboard in Safari and in home-screen apps. That is exactly the PRD's "traveller on a phone" scenario.
  - Copying that behaviour into shadcn is **much harder** than the report (and my round-4 opinion) implied. The module is about 4,200 lines and depends on roughly 20 Astryx internals.
- **So the decision hinges on one question for Chen:** does v1 need Astryx-level polish for the iPhone composer, or is a simpler, tested "composer stays above the keyboard" good enough?
  - If good enough: shadcn.
  - If polish is a launch requirement and Chen accepts a Beta dependency: Astryx becomes a genuine option. Settle it with a two-day side-by-side spike on a real iPhone (§4), not on paper.

**Do not mix the two.** I agree with the report on this.

---

## 2. Spot checks: what holds, what's wrong, what's weak

### 2.1 Verified as stated

| Claim | Result |
| --- | --- |
| `shadcn` CLI 4.24.1 (4 Dec 2026); 317 versions, 113 stable; `@shadcn/react` 0.3.1; MIT | ✅ |
| `@astryxdesign/core` 0.7.26 (15 Dec 2026, 23:36 UTC); 3,644 versions, 62 stable; MIT. Peers: React ≥19 and `@stylexjs/stylex ^0.19.0` | ✅ |
| Astryx core 39.75 MB / 5,592 files. CLI 27.0 MB. 186 export subpaths | ✅ |
| `astryx.css` 340.5 KB raw / 50.0 KB gzip; theme-neutral `theme.css` 4.4 KB gzip; `tailwind-theme.css` 3.0 KB gzip | ✅ Exact match |
| Stars and issues: shadcn 130,734 / 1,795; Astryx 36,403 / 903 | ✅ (one issue fewer today) |
| **Safari floor:** Tier 1 is Chrome/Edge 125+, **Safari 26+** and Firefox 147+. Tier 2 is Safari 17+ with anchored layers possibly unpositioned. A polyfill is the customer's job | ✅ Live page. I also confirmed in `Layer/useLayer.js` that Astryx positions layers with CSS anchor positioning only. There is **no JS fallback** in the package. |
| `ChatLayout` handles the keyboard in Safari iOS "in the browser and as a home-screen app". `AppShell` handles `viewport-fit=cover` and safe areas, and owns the skip link and landmarks | ✅ These are doc claims in the source. They are not device-tested by anyone in this project. |
| Astryx `--color-on-accent` stays baked from the seed unless you set it explicitly. `expandColorScale` asserts text ≥4.5:1 and borders ≥3:1 | ✅ (`defineTheme.ts` ~L398; `expandColorScale.ts` L25–36) |
| Contrast table (§4.1), including Mint Deep darkened by 12% Ink at 4.28:1 | ✅ Within 0.03 |
| `@json-render/shadcn` is Radix + vaul + Tailwind, not React Aria. There is no Astryx or React Aria integration in json-render | ✅ No hits for either in the repo. Its `packages/` folder has no Astryx or React Aria entry. |
| Bundle rows: Button 25.0 vs 71.4 KB gzip; chat slice 32.7 vs 122.7 KB gzip; AppShell + Button 110.3 KB gzip | ✅ I got 25.2, 34.6 / 122.6 and 110.1 |

**The raw facts are good.** The problems are in what was left out and how things were weighed.

### 2.2 Errors

1. **"shadcn has no library help for iPhone keyboard or bottom sheets" (§6.1, §7.1, §10.3 "highest implementation risk") is overstated.**
   - `react-aria-components` is the base the report recommends. It already does a lot of iOS work:
     - `ModalOverlay` exposes `--visual-viewport-height`, so a modal or sheet can size itself above the keyboard.
     - `usePreventScroll` has a long, explicit Mobile-Safari routine. It handles touch scrolling of the page, input-centring scrolls, keyboard prev/next and the Done button, and it carries a note about iOS 26.
   - `react-aria-components` **1.22.0 (8 Oct 2026) added a public `Sheet`**: swipeable, with snap points, iOS-toolbar padding and an enter animation that waits for the software keyboard. It also has a fallback for browsers without scroll timelines.
   - The report never mentions it. Instead it offers shadcn's `Sheet` (a plain React Aria `Modal`) or the Base UI `Drawer`.
   - **Correct picture:**
     - **Sheets and dialogs on iPhone are largely covered by React Aria.**
     - **The page-level chat composer is the real gap.** It is not inside a modal, so none of the above applies.
2. **The bundle comparison is skewed in two ways (§8.2).**
   - **Row 2 compares different components.** The shadcn figure matches React Aria `Sheet` (I measured 43 KB). The Astryx figure matches Astryx's side-panel **`Drawer`** (I measured 96.9 KB). The bottom-sheet versions tinyBot would actually use are:

     | Bottom sheet used | JS gzip |
     | --- | --- |
     | shadcn + React Aria `Sheet` | **46.8 KB** |
     | shadcn + Base UI `Drawer` | 82.9 KB |
     | Astryx + `BottomSheet` | **144.5 KB** |

   - **Markdown is left out, though the report cites Astryx's built-in Markdown as a strength.** These figures are for a realistic first chat screen: the shell, the chat parts, a bottom sheet and Markdown.

     | Markdown included | JS gzip |
     | --- | --- |
     | Astryx `Markdown` on its own | **291 KB** (it pulls in BottomSheet, gestures, Table, DropdownMenu, motion and the keyboard module) |
     | `streamdown` on its own | **188 KB** (mostly parse5, marked and rehype) |
     | shadcn path, first chat screen | **~243 KB** |
     | Astryx path, first chat screen | **~346 KB** |

   - **Result:** about **1.4×**, or roughly 100 KB gzip, **not "2–4×"**. That gap is real for a PWA on mobile data, but it is not decisive. Both paths should lazy-load Markdown and code highlighting.
   - **Also:** shadcn's path does not have to use Streamdown. A smaller Markdown renderer is an option.
3. **Copying behaviour from Astryx is presented as cheap (§7.1, §10.1).**
   - The report says porting ideas or MIT code from Astryx's keyboard module is "permitted and recommended".
   - In fact `src/keyboard/` is **4,241 lines** and imports about 20 internal modules (motion springs, an Android keyboard curve, the input stream, the click guard, the layout viewport, the press gesture and others). It also says that nothing in it is exported.
   - **That is a port measured in weeks, not an afternoon.** I made the same mistake in round 4 ("2 hours, optional").
   - **Realistic shadcn plan:** write a small composer that stays above the keyboard using `visualViewport` (on the order of 150 lines). Set `interactive-widget=resizes-content` for Android Chrome. Accept somewhat less polish than Astryx. Then test it on a real device.
4. **Minor factual errors:**
   - **§8.4:** Astryx core depends on `intl-messageformat` **`^11.2.9`**, not "12.x". (The latest release is 12.2.1, but the declared range excludes it.)
   - **§8.2, row 2:** the label "Sheet/Drawer" hides that the two columns use different components (finding 2).

### 2.3 Weak spots

5. **"shadcn's browser floor is Safari 16.4" depends on which style you choose.**
   - The `aria-rhea` Bubble uses relative colour syntax (`oklch(from var(--primary) …)`), which needs **Safari 18+**. On older Safari, bubble backgrounds would drop.
   - `aria-nova` does not use it. The report's own §4.1 quotes the rhea form while recommending nova.
   - The textarea uses `field-sizing-content`, and auto-grow needs a recent Safari [inference: it degrades to a fixed height].
   - **Fix:** pin `aria-nova` and add a modern-CSS grep to CI.
6. **The Safari 26 floor is still presented without scale (my round-4 point 3 stands).**
   - iOS 26 runs on the iPhone 11 and later.
   - Tier 2 only affects **anchored** layers: tooltips, menus and selects.
   - The PRD puts tinyBot's phone picker and settings in **bottom sheets**, which are not anchored.
   - For tinyBot's phone layout this is a small, testable issue, not a reason to rank one library first. The report lists it second among its reasons for shadcn; it should be last.
7. **One practical factor is missing: who writes the code** [inference].
   - shadcn's API is heavily represented in every coding model's training data.
   - Astryx is six months old and renamed props in 0.5, 0.6 and 0.7. AI-written Astryx code is likely to use stale APIs.
   - Astryx partly offsets this: it ships `docs.mjs`, and `astryx init` writes a guide into `AGENTS.md`/`CLAUDE.md`.
   - If tinyBot is mostly built with coding agents, this favours shadcn. It should be tested in the spike, not assumed.
8. **The two ownership costs are not set side by side.**
   - The report does describe them: shadcn means hand-merging upstream changes; Astryx means codemod upgrades.
   - It does not compare them. For a small team:
     - **shadcn's cost is opt-in.** Ignore upstream for months and nothing breaks.
     - **Astryx's cost is forced** as soon as you want any fix. Its breaking minors arrived roughly every one to two months (0.5.0 on 24 Aug, 0.6.0 on 10 Sep, 0.7.0 on 12 Oct).
   - This is the strongest structural argument for shadcn, and the report treats it as one bullet among many.
9. **Theming is a tie in practice.**
   - Astryx's theme machinery (nested `<Theme>`, HCT derivation, contrast guarantees) is better engineering.
   - But tinyBot has **four fixed accents**, and the derived tokens are already computed (§4.1). That is a one-time table plus a contrast test.
   - The report's conclusion ("both can express it") is right. Just don't count Astryx's theme system as a reason to choose it.
10. **json-render integration is a true tie, with one nuance.**
    - Either way, tinyBot writes its own catalog and registry and must not use `@json-render/shadcn`. I agree.
    - **Nuance:** on the shadcn path, the registry components are tinyBot's own files, and they share the same Tailwind tokens as the bot scope.
    - On the Astryx path, the `<Renderer>` must sit inside the bot's nested `<Theme>`. Any Astryx overlay a reply opens needs the same portal-theme check as the shell.
    - json-render's packages also include `chat`, but that renders cards for Slack, Teams and similar platforms. It is irrelevant here.

### 2.4 Corrected scorecard

| Axis | Winner | Strength |
| --- | --- | --- |
| Card Studio fidelity and code ownership | shadcn | Strong |
| Upgrade risk and maintenance for a small team | shadcn | Strong |
| iPhone page composer and keyboard (PRD's main scenario) | **Astryx** | **Strong** (only Astryx has built it; untested on a device) |
| Sheets and dialogs on iPhone | Roughly even (React Aria `Sheet` vs Astryx `BottomSheet`) | — |
| Desktop shell (sidebar, landmarks) | Astryx | Mild (Card Studio is custom either way) |
| Chat parts (list, bubbles, tool calls, code, Markdown) | Astryx | Moderate |
| JS size, first chat screen | shadcn | Moderate (~1.4×, ~100 KB gzip) |
| Browser floor | shadcn | Weak for tinyBot's layout |
| Per-bot theming | Even | — |
| json-render fit | Even | — |
| Coding-agent familiarity | shadcn | Moderate [inference] |

---

## 3. What would flip the recommendation to Astryx

Any **one** of these would flip it:

1. **Chen says a polished iPhone home-screen composer is a launch requirement.** That means no page jump on focus, the composer moves with the keyboard, and the transcript stays pinned. **And** in the spike, the simple shadcn composer misses that bar after about one day of work, while Astryx's `ChatLayout` meets it on the same device.
2. **Chen prefers adopting a design system over owning component code.** That would be a choice of governance over ownership. It also requires accepting a policy of pinning an exact version, upgrading monthly or quarterly, and running `astryx upgrade --apply` with a re-test each time.
3. **Astryx ships v1 with a stable-API promise** before tinyBot's shell build starts.

**Things that should *not* flip it on their own:**
- the Safari 26 floor;
- Astryx's theme system;
- json-render;
- GitHub stars or download counts.

**Things that make shadcn a firm choice:**
- full fidelity is required on iOS 17–25 without a polyfill;
- the first-chat-screen JS budget is under about 300 KB gzip;
- in the spike, the coding agents produce noticeably more broken Astryx code than shadcn code.

---

## 4. What to spike or check first

**Order:** Spike 0 (run state and the authoritative lane, unchanged from round 2) → **Spike S (below)** → Spike 2 (json-render end-to-end).

### Spike S: side-by-side mobile chat screen, 2 days, on a real iPhone

Build **the same single screen twice**. Use the same tinyBot data and one json-render card rendered through a 2-component catalog. **Do not** use OpenCode/DeepSeek-generated code without review in either branch.

**The screen contains:**
- header with the bot name;
- transcript with ~40 messages, including one json-render itinerary card and one code block;
- composer;
- **Bots and sessions** bottom sheet with two Card Studio cards: Sunny selected in Apricot, Pip white with a Mint Deep stamp;
- a session expand/collapse control;
- a Settings sheet with one text field.

| Branch | Stack |
| --- | --- |
| **A: shadcn** | `aria-nova` Button, Card, Message Scroller, Message, Bubble; **React Aria `Sheet`** (not the Base UI Drawer); a hand-written `visualViewport` composer, time-boxed to 1 day; per-bot CSS variables from report §4.1 |
| **B: Astryx 0.7.26 (pinned exact)** | `AppShell` + `ChatLayout` + `ChatComposer` + `ChatMessageList` + `BottomSheet`; two local `defineTheme` themes with explicit `--color-on-accent: #1D2228`; Card Studio cards via `className`, with no swizzle |

**Test on:**
- iPhone with iOS 26 Safari, **and** the same app installed to the home screen;
- one iOS 17/18 device if available (Tier 2);
- Android Chrome.

**Pass checklist for each branch:**
1. Tapping the composer opens the keyboard. The composer sits directly above it, **the header does not scroll away**, and the newest message stays visible.
2. Typing a 5-line message lets the composer grow and keeps the transcript pinned.
3. Done or blur leaves no gap and no jumped page.
4. The sheet opens and swipes closed. Focus is trapped and Escape closes it. The Settings field inside the sheet stays above the keyboard.
5. Safe areas are respected in the PWA, at the top (status bar) and bottom (home indicator).
6. The selected card fill, Ink text, focus ring and expand control pass the PRD contrast and `aria-expanded`/`aria-current` checks. Portal content (the sheet) gets the right bot accent.
7. The Card Studio screenshot is close to the v7 prototype at 390 × 844 without fighting the library.

**Record for each branch:**
- hours spent;
- lines of tinyBot code;
- first-chat-screen JS and CSS gzip;
- the number of fixes needed on AI-generated code.

**Decision rule:**
- If A passes items 1–5, choose **shadcn**.
- If A fails 1–3 after its one-day time box and B passes, take that to Chen together with Q1 below.

### Quick checks (under an hour each, before or alongside Spike S)

1. **Pin the shadcn style to `aria-nova`.** Add a CI grep for `from var(`, `anchor`, `field-sizing` and `animation-timeline` without `@supports` in copied components.
2. **Use React Aria `Sheet`, not the Base UI `Drawer`, for the mobile sheet.** This avoids a second primitive library and its a11y model, and saves ~36 KB gzip. `Sheet` is new (Oct 2026), so read its docs and open issues first.
3. **Count anchored overlays in the PRD's phone screens.** Tooltips, menus and selects are the only things that degrade in Astryx Tier 2. If the count is near zero, drop the Safari floor from the decision entirely.
4. **Read Astryx 0.5/0.6/0.7 upgrade notes and codemods.** Estimate the hours per upgrade for a shell of tinyBot's size. That gives a concrete maintenance number for Q4.
5. **Pick the Markdown renderer for the shadcn path.** Streamdown is 188 KB gzip; check whether a lighter renderer with sanitisation is enough for DeepSeek replies. Lazy-load it either way.

---

## 5. Questions Chen should answer

1. **The main question: iPhone composer polish.**
   - Option (a): for v1, is "the composer stays above the keyboard and the transcript stays visible, with small rough edges" acceptable?
   - Option (b): must it behave like a native app (no page jumps, rides the keyboard animation, every focus route handled)?
   - (a) points to shadcn. (b) points to the Spike S result and possibly Astryx.
2. **Own versus adopt.** You accepted copying shadcn code. Do you *prefer* owning the shell's code? Or would you rather adopt Meta's design system and follow its rules and upgrades?
3. **Beta tolerance.** Can the shell depend on a Beta 0.x package, pinned exactly and upgraded on a schedule with codemods? Or must the shell avoid pre-1.0 dependencies?
4. **Oldest iPhone/iOS.** Is iOS 26+ an acceptable full-fidelity target, given that the phone layout uses sheets rather than popovers? Or must iOS 17–25 look identical?
5. **Performance budget.** Is there a JS budget for the first chat screen? The measured gap is about 243 versus 346 KB gzip including Markdown. Both figures exclude React and json-render.
6. **Who writes the code?** If mostly coding agents (OpenCode with DeepSeek, Claude), should "the agent gets it right first time" count as a criterion in Spike S?
7. **Spike or decide now?** May we spend two days on Spike S? If not, I recommend **shadcn (aria-nova + React Aria Sheet)**, with a one-day composer spike on a real iPhone as the first shell task.

---

**Sources checked today:** `registry.npmjs.org` for the packages listed at the top, plus `npm pack` of `@astryxdesign/core@0.7.26` and `@astryxdesign/theme-neutral@0.7.26`. `api.github.com/repos/{shadcn-ui/ui, meta/astryx, vercel-labs/json-render}` and `vercel-labs/json-render/contents/packages`. `https://ui.shadcn.com/r/styles/aria-nova/{button,card,dialog,sheet,drawer,sidebar,message-scroller,message,bubble,attachment,code-block,input-group,textarea,use-highlighted-code}.json` and `/aria-rhea/bubble.json`. `https://raw.githubusercontent.com/shadcn-ui/ui/main/packages/shadcn/src/tailwind.css`. `https://astryx.atmeta.com/docs/browser-support`. `https://unpkg.com/react-aria-components@{1.21.0,1.22.0}/dist/types/exports/index.d.ts`. Bundle figures are my esbuild 0.28 runs in `/tmp/r5/bench` (ESM, minified, tree-shaken, React and ReactDOM external, gzip -9).


---

*Models: research by OpenCode 1.19.5 with `ollama-cloud/deepseek-v4.1-flash:1214`. Opinion by Claude Code 2.1.336 on Chen's MacBook Pro, model `claude-opus-5-5` (confirmed in the session init event and all assistant replies).*
