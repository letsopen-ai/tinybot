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
