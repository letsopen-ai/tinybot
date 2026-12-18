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
