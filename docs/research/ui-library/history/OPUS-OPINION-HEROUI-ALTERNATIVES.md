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
