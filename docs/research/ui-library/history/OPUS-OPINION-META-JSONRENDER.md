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
