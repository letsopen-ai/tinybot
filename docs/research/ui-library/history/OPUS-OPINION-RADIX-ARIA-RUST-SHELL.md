# Opinion, round 6: shadcn on Radix vs React Aria, and a Rust desktop shell for tinyBot

**Reviewer:** Claude Opus 5.5 · **Date:** 16 December 2026
**Reviewed:** `RESEARCH-RADIX-ARIA-RUST-SHELL.md`, read in full. I checked it against my round 5 opinion (`OPUS-OPINION-SHADCN-ASTRYX.md`), `inputs/PRD.md` (architecture, non-goals, desktop app) and the v7 design (`inputs/grok-bot-alternative-design-v7.html`: §1 overview, §7 cua-driver embedding, decision L-node-lang).
**Taken as given:**
- Reply content is json-render.
- The main model is DeepSeek 4.1 Flash 1214.
- Copying shadcn source into the repo is fine.
- shadcn vs Astryx stays open with Chen. Astryx is context only here.

**Spot checks I ran today (16 Dec 2026):**
- **npm registry:** `shadcn`, `radix-ui`, `react-aria-components` (including the 1.22.0 publish time), `@base-ui/react` (including 1.6.0), `vaul`, `@json-render/shadcn` (declared dependencies), `@tauri-apps/cli` (latest and next tags), `electrobun`, `electron` and `pake-cli`.
- **crates.io:** `tauri`, `tauri-plugin-updater`, `wry`, `tao`, and `dioxus` with its full version list.
- **GitHub:** Dioxus releases. The Vaul README and repo state.
- **Served shadcn registry JSON:** `aria-nova` sheet and drawer, `base-nova` drawer, and the `radix-nova` sheet, drawer, button, card, dialog and chat parts. I checked imports and dependencies, and diffed the Aria Drawer against the Base UI Drawer.
- **shadcn changelog pages:** "July 2026 – React Aria" and "July 2026 – Base UI as the Default".
- **Tauri v2 docs, fetched live:** Start (the 600 KB figure and the audit statement), Capabilities (remote API access), Config reference (`frontendDist`) and Updater (mandatory signing).
- **Electrobun:** the "Main Process Runtimes" page.
- **The Elanis benchmark README:** size, memory and start-time tables.
- **My own esbuild 0.28 bundle run.** I used the published `radix-ui` 1.8.4, `vaul` 1.1.2, `react-aria-components` 1.23.0 and `@base-ui/react` 1.9.0 with the served `radix-nova` and `aria-nova` sources (ESM, minified, React external, gzip -9). It includes the slice the report did not measure.

I changed nothing in this folder except this file. Scratch files are in `/tmp/r6`.

---

## 1. Verdicts

### (A) Radix-based vs Aria-based shadcn for the tinyBot shell

**Use shadcn on React Aria (`aria-nova`). For the mobile bottom sheet, use React Aria's own `Sheet` component, not shadcn's Aria Drawer. The report ranks it the same way, but its numbers make the choice look costlier than it is, and Radix's weak point is worse than it says.**

- **The real size gap is small.** I bundled what tinyBot would actually ship: chat parts, Button, Card, Dialog, Sheet and one bottom sheet.
  - Aria with React Aria `Sheet`: **54.3 KB gzip**.
  - Radix with its Vaul Drawer: **45.8 KB gzip**.
  - That is about **8–9 KB**, not the ~37 KB the report headlines (§2.2, item 1).
- **Radix's mobile sheet rests on an unmaintained package.**
  - shadcn's Radix Drawer is Vaul.
  - Vaul's own README now opens: *"This repo is unmaintained. I might come back to it at some point, but not in the near future."*
  - If the iPhone spike makes a Radix shell borrow React Aria `Sheet` anyway, that mix weighs **60.1 KB**. That is heavier than plain Aria.
- **Radix's remaining advantages are real but small for tinyBot:**
  - **Coding agents know it better.** This is probably true, but nobody has measured it. Test it in the spike.
  - **It matches `@json-render/shadcn`.** This matters little, because tinyBot builds its own json-render component set either way (decided in rounds 4 and 5).
- **The stakes are low.** The source is copied into the repo. Moving to the other base later means re-copying about 15 components and their imports, not migrating a framework.

**In plain words:** both are fine. Aria is slightly heavier, has better accessibility testing and the better phone sheet. Radix is slightly lighter, but its phone drawer is orphaned. Choose Aria unless the coding-agent test (§4) shows agents get it clearly wrong.

### (B) Which Rust packaging approach fits, and how it relates to the desktop node

**Use Tauri v2 (pin 2.13.x) as the GUI framework of the Rust desktop node that v7 already plans. Do not build a separate "shell" app.**

- **v7 already decides there is one Rust GUI program per computer.** It owns the tray, `settings.toml`, the outbound WSS to the Hub, keys, the audit log and the private `cua-driver` child.
- **Tauri is the toolkit for that program.** It provides:
  - the tray and menus;
  - the signed updater;
  - a local settings window for the four permission groups;
  - optionally, a chat window that opens the owner's tinyBot web address.
- **That chat window gets no native permissions at all.** It is just a browser view of the PWA. Computer control stays in Rust, out of reach of page JavaScript.
- **For v1, the chat window is optional.** A tray item **Open tinyBot** that launches the owner's URL in the default browser (or the installed PWA) costs nothing and keeps the same architecture. Add the Tauri chat window when Chen wants a "real app" feel on the desktop.
- **Phones stay on the PWA.** The PRD lists native mobile clients as a non-goal.

**On "lighter":** be honest with Chen. The win over Electron is **download size** (about 3–10 MB versus about 270–370 MB) and **one Rust codebase**. It is not memory on Windows. Tauri uses WebView2 there, which is Chromium, and the cited benchmark puts Tauri's empty-app RAM on Windows slightly **above** Electron's (313 vs 282 MB). See §2.4.

**One thing the report does not address at all.** Chen wrote "Rust for the backend, **agent runtime** and computer-operation features". In v7 the agent runtime is a TypeScript Pi harness inside one Cloudflare Durable Object per bot. Only the desktop node is Rust. Whether Chen means "Rust on the desktop" or "move the agent loop to Rust" changes the shell design. That is Q1 in §5. I do not reopen it here; it needs Chen's answer before any Tauri code is written.

---

## 2. Spot checks: what holds, what's wrong, what's weak

### 2.1 Verified as stated

| Claim | Result |
| --- | --- |
| shadcn launched in January 2023 on Radix. Base UI became the default in July 2026, and Radix "remains fully supported". React Aria became a first-class base in July 2026, and Base UI stays the default | ✅ Both changelog pages say this verbatim. I confirmed the month, not the exact day; the 2 Jul and 17 Jul dates come from the report. |
| Base UI 1.6.0 published 18 Jun 2026; 1.9.0 on 9 Oct 2026; MIT | ✅ |
| `react-aria-components` 1.22.0 published 8 Oct 2026 (01:02 UTC); 1.23.0 on 2 Dec; Apache-2.0 | ✅ |
| shadcn's Aria `Sheet` = RAC `ModalOverlay` + `Modal` + `Dialog`, with no swipe, snap or visual-viewport code | ✅ It imports `Heading`, `ModalOverlay`, `Modal`, `Dialog` and `DialogTrigger`. None of swipe, snap, `visualViewport` or `safe-area` appears. |
| shadcn's Aria `Drawer` **is** Base UI Drawer, identical to the Base base's | ✅ The file content is byte-identical between `aria-nova` and `base-nova`. Its dependencies are `cn` and `@base-ui/react`. |
| Radix `Sheet` = Radix Dialog. Radix `Drawer` = Vaul 1.1.2, last published 14 Dec 2024 | ✅ |
| `@json-render/shadcn` 0.24.0 (9 Dec 2026, Apache-2.0) depends on `radix-ui`, `vaul`, `lucide-react` and Tailwind v4 | ✅ It also pulls **`embla-carousel-react`**, which the report omits. That is one more reason not to import it into the PWA. |
| Bundle figures for the slices the report measured | ✅ I got chat 21.9 vs 33.8 and overlays (with Drawer) 37.2 vs 81.0 KB gzip. The report has 22.3/34.5 and 38.1/82.9. The small differences come from the icon stub. |
| Tauri `@tauri-apps/cli` and `tauri` crate 2.13.1 (12 Dec 2026). `next` = 3.0.0-alpha.7 (13 Dec) | ✅ npm and crates.io agree. |
| Tauri docs: "a minimal Tauri app can be less than 600KB"; "undergoes a security audit for major and minor releases"; "By default the API is only accessible to bundled code"; remote access only via `remote.urls` in a capability; `frontendDist` may be a remote URL; updater signing "cannot be disabled" | ✅ All verbatim on the live docs. |
| Wry 0.58.2 (26 Nov), Tao 0.38.0 (24 Nov) | ✅ |
| Electrobun 2.0.8 stable (1 Dec), 2.0.9-beta.24; MIT; Rust is a `build.mainProcess` option | ✅ The docs list Cottontail (experimental), Bun (default), Zig, Rust, Go and Odin. |
| Electron 45.7.0 (9 Dec), 46 beta; Pake CLI 3.22.0, GPL-3.0-or-later | ✅ |
| Elanis benchmark: Tauri ≈3/5/4 MB, Electron ≈268–374 MB, Neutralino ≈2–3 MB; Neutralino's memory figures look anomalous | ✅ The size table matches, and I agree with the report's caution on Neutralino memory. |

**The raw facts are good again.** The problems are in what was measured, what was framed, and one large omission.

### 2.2 Errors

1. **The Aria bundle penalty is overstated about fourfold for what tinyBot would ship.**
   - The report's "overlays" and "combined shell" rows put **Base UI Drawer** in the Aria column. Base UI Drawer is a second primitive library that the Aria shell does not need.
   - The report's own recommendation (condition 1) is to use React Aria `Sheet`. It never measures that configuration.
   - I did:

     | Slice (all with Button, Card, Dialog, Sheet) | Radix | Aria | Gap |
     | --- | ---: | ---: | ---: |
     | + Drawer, as the report measured (Vaul vs Base UI) | 37.2 | 81.0 | +43.8 (2.18×) |
     | Mobile sheet as recommended (Vaul vs **RAC `Sheet`**) | 37.2 | **46.0** | **+8.8 (1.24×)** |
     | + chat parts (Message Scroller, Message, Bubble, Attachment) | 45.8 | **54.3** | **+8.5 (1.19×)** |
     | Radix shell that borrows RAC `Sheet` because Vaul fails | **60.1** | — | heavier than pure Aria |

   - (KB gzip, esbuild 0.28, React external. Figures exclude CSS, icons, Markdown and json-render.)
   - **Correct picture:** about **+9 KB gzip, roughly 1.2×**, on a phone first screen that will be 250 KB or more once Markdown is in (round 5). This is not a tie-breaker. The report's "accept roughly 40–55% more gzipped JS" (condition 1c) should be withdrawn.

2. **Vaul is not a "maintenance risk". Its author says it is unmaintained.**
   - The report says the "repo still has commits in Dec 2026" and calls it "the weakest maintenance point".
   - The README's first line says: *"This repo is unmaintained … I simply don't have the time or will to work on it right now."* The latest npm release is still 14 Dec 2024.
   - Vaul also pins its own `@radix-ui/react-dialog ^1.1.1`. That can install a second copy of Radix Dialog beside the unified `radix-ui` package [inference; check the lockfile].
   - **Consequence:** the Radix path's phone bottom sheet (the PRD's **Bots and sessions** sheet, Settings sheets) depends on an orphaned package. That is the strongest argument against Radix for tinyBot. The report weights it as a footnote.

3. **"Use `frontendDist: "https://…"`" does not fit tinyBot's deployment model.**
   - There is no project-hosted service (PRD non-goals). Every owner deploys tinyBot to **their own Cloudflare account and domain**. One signed installer cannot have the owner's URL baked in at build time.
   - **Correct pattern:**
     - The node already learns the owner's Hub during pairing.
     - At runtime, the Rust core opens a window on that origin, using `WebviewUrl::External`. The origin comes from the pairing record.
     - It grants that window **no capability**.
     - It adds a navigation handler that keeps the window on that origin and sends every other link to the system browser.
   - **The "bundled PWA assets" variant is worse than the report suggests.** A UI loaded from a `tauri://` origin talks cross-origin to the owner's Worker. That needs CORS and a token-based login instead of the Worker's cookie-based device login. It also creates version skew between the app and the owner's Worker. Prefer the live origin. Use bundled assets only for the **local settings window**, which never talks to the Worker.

4. **"Package `cua-driver` as a bundled helper/sidecar" (B.10) conflicts with a locked v7 rule unless it is worded carefully.**
   - v7 §7.2 says the daemon is started **only by the tinyBot main process itself** (`posix_spawn`/`Process`). It must never be started via `open`, NSWorkspace, the updater or any helper; otherwise it inherits someone else's TCC identity.
   - Tauri's "sidecar" docs describe spawning through the **shell plugin**. The binary can be bundled as a Tauri `externalBin`. But it must be spawned from Rust core code with `std::process`/`posix_spawn`, never via the JS shell plugin, and the window must **not** be granted `shell:allow-spawn`.
   - The report notes the difference in passing (B.2) but recommends "sidecar" without this caveat.

5. **Minor factual errors:**
   - **Dioxus "stable 0.7.12 (10 Dec 2026)".** GitHub has a `v0.7.12` release on that date, but crates.io's highest stable `dioxus` is **0.7.10** (30 Jul 2026). The 0.7.11 and 0.7.12 tags are not published there. This is irrelevant to the decision.
   - **A.10 omits `embla-carousel-react`** from `@json-render/shadcn`'s dependencies (see §2.1).
   - **Typo in §C:** "js-render prebuilt package".

### 2.3 Weak spots in Part A

6. **The report ranks Aria first for partly the wrong reasons.**
   - It leans on accessibility and internationalisation, which are real but secondary for a two-language personal app.
   - The decisive reasons are concrete:
     - React Aria `Sheet` is the only maintained, swipeable bottom sheet in a single primitive stack.
     - Radix's equivalent is orphaned.
     - The true size gap is about 9 KB.
   - Its "condition 1" also offers "and/or Base UI Drawer with `VirtualKeyboardProvider`". Choose one. **React Aria `Sheet` only.** That avoids a second primitive library, its accessibility model and roughly 35 KB (round 5, quick check 2).
7. **React Aria `Sheet` is ten weeks old.** The report presents it as "the best current sheet implementation". It is the most promising, but nobody in this project has run it on a device. Before relying on it, read its open issues on `adobe/react-spectrum`. Do not stack nested sheets in v1.
8. **The coding-agent point is fair but under-specified.**
   - shadcn's `llms.txt` still says "Radix UI primitives", and `radix-ui` downloads are 3.4× `react-aria-components` downloads. That makes it plausible that agents write Radix-shaped code by default.
   - The useful mitigation is concrete. Commit `components.json` with `"aria-nova"`, install the shadcn Skill, and add a lint rule that fails any `import … from "radix-ui"` or `"@radix-ui/*"` in the PWA. A model that "remembers" Radix then fails the build instead of shipping a mixed stack.
9. **json-render's Radix coupling is correctly analysed but over-weighted in the Radix case.** Rounds 4 and 5 already decided tinyBot builds its own catalog and registry over its own components. So "primitive match with `@json-render/shadcn`" helps only for an early throwaway prototype. Remove it from the ranking criteria.

### 2.4 Weak spots in Part B

10. **The "lighter" claim needs a memory caveat.**
    - The same Elanis table the report cites shows Tauri at **≈313 MB** release RSS on Windows versus Electron **≈282 MB**.
    - Its start-up times are also slower than Electron's on Windows and macOS (658 vs 193 ms; 1392 vs 248 ms). The Linux Tauri figure (≈30 s) is clearly anomalous.
    - The report quotes the ranges but never says Tauri loses on Windows RAM.
    - **What Tauri reliably wins:** installer and disk size, Rust in the same process as the node, and no bundled browser to patch. Set Chen's expectations on that basis.
11. **Webview differences are a real test cost for the PWA itself.**
    - On macOS the window is WKWebView. That is close to Safari but not identical in storage, service-worker and permission behaviour.
    - Its cookies and storage are **separate from the user's browser**. The owner will do device login again inside the app. That is acceptable, but say so in onboarding.
    - On Linux, WebKitGTK is noticeably slower with heavy CSS effects. shadcn overlays use `backdrop-blur` [inference; check in the spike].
    - None of these block Tauri. They are the reason the PRD's Linux "preview" label should also apply to the desktop window.
12. **Option 0 is missing: tray only, plus "Open in browser".**
    - The report's Option 3 ("keep PWA separate") is close, but it never states the cheapest form.
    - The node is a GUI process with a tray in either case. A menu item that opens the owner's URL in the default browser, with Chrome/Edge offering PWA install, needs no webview at all.
    - This lets v1 ship the node first and add the Tauri chat window later **without changing the process model**.
13. **The process-coupling worry is overstated, and needs a different mitigation.**
    - The report suggests the webview crashing could take down the node.
    - On all three platforms the webview renders in **separate OS processes**: WebKit's WebContent process, and WebView2's browser and renderer processes. A page crash does not kill the Rust core [inference from the engines' process models; verify on Windows].
    - The real coupling is **updates**. Updating the shell restarts the node and stops `cua-driver`. That is acceptable, because v7 already requires reconnecting and re-reporting tools, but the updater must not run during an active computer task. Gate installs on "no running task" or Local Stop.
14. **TCC attribution after an update or login-item launch is untested.** This is the biggest platform risk in Part B. When Tauri's updater relaunches the app, or macOS starts it as a login item, the new main process must still be the "responsible process" for `cua-driver`. The Accessibility and Screen Recording grants must also survive. They should, if the Team ID and bundle ID are unchanged, but this is **[verify on device]**. It belongs in the first Tauri spike, not later.
15. **Electrobun deserves one more line, not a promotion.**
    - Its docs include a "Wrap a Hosted Web App" guide and a Rust main-process runtime. That matches tinyBot's shape closely.
    - It remains young: 2.x since this year and many betas. Its core is not Rust. It has no declarative capability model, and its update metadata is unsigned (a digest check, not a signature).
    - Keep it as the named fallback if a Tauri spike hits a blocker, ahead of Wry + Tao.

---

## 3. What would flip either recommendation

### (A) Aria → Radix

Any **one** of these:

1. **The coding-agent eval (§4, check 3) shows the agents' Aria code failing clearly more often than their Radix code.** As a threshold: at least 2× more first-pass typecheck or accessibility failures across 15–20 prompts, even with the shadcn Skill and the import lint. This matters most if tinyBot is mostly written by OpenCode/DeepSeek.
2. **React Aria `Sheet` fails the iPhone checklist** (round 5, Spike S, items 4–5) and Vaul passes it. In that case, also plan to fork Vaul, since nobody upstream will fix it.
3. **Chen wants to demo json-render replies within days** using `@json-render/shadcn` as-is, before the custom catalog exists. Even then, this is a prototype-only reason.

**Things that should *not* flip it:**
- the ~9 KB size gap;
- GitHub stars or download counts;
- Radix's absence of `menubar` and `navigation-menu` gaps (Card Studio needs neither).

**What would make Aria firm:** the spike confirms RAC `Sheet` works on iOS 26 Safari and the home-screen PWA, and the agent eval shows no material gap.

### (B) Tauri-in-node → something else

1. **Chen means "move the agent runtime into the desktop app"** (Q1).
   - Tauri still fits.
   - But the "zero native permissions" rule breaks: the chat window would need IPC to a local agent loop.
   - That calls for a redesign of the trust boundary, which this report does not cover. Bring it back to review.
2. **Chen does not need a desktop chat window in v1** → Option 0: the node uses Tauri, or just `tray-icon` + `muda`, for the tray and a local settings window, and opens the browser. Same process model, less to test.
3. **The node must run headless** (servers, SSH-only Linux boxes, a Windows machine without a logged-in session) → separate the node as a headless binary plus an optional GUI companion. This is the report's Option 2. The PRD's "Windows needs a logged-in desktop session" and "Linux preview" suggest it is not needed for v1.
4. **The Tauri spike finds a blocker.** Examples: TCC attribution breaks after an update, or the WKWebView/WebView2 rendering of the PWA cannot be fixed. In order, the fallbacks are:
   - Electrobun with a Rust main process;
   - Wry + Tao with a hand-rolled updater;
   - Electrobun with bundled CEF, only if rendering consistency is the problem.
5. **Electron comes back only if** WebKit-family rendering is unacceptable **and** Electrobun with CEF also fails. I do not expect this.

---

## 4. What to spike or check first

**Order:** Q1 answered (no code) → check 1 → Spike T (Tauri node) **in parallel with** round 5's Spike S (iPhone, now Aria-only) → check 3 → json-render end-to-end.

### Check 1 (one hour): pin the shadcn base

- `npx shadcn init --base aria`, style `nova`. Commit `components.json`.
- Add the import lint that bans `radix-ui`, `@radix-ui/*` and `vaul` in the PWA.
- Copy React Aria `Sheet` into `components/ui/bottom-sheet.tsx`. Do **not** add shadcn's Aria `drawer`.
- Read the open issues labelled Sheet on `adobe/react-spectrum`.

### Spike S, revised from round 5 (≤2 days, real iPhone)

- Branch A only: `aria-nova` + React Aria `Sheet` + the hand-written `visualViewport` composer.
- Keep the round 5 pass checklist and decision rule.
- **Add:** run the same build inside the Tauri window from Spike T on a Mac. It must behave the same in WKWebView as in Safari.
- **Record:** first-screen JS gzip, which I expect to be about 55 KB for components before Markdown.

### Spike T: Tauri v2 node skeleton (2–3 days, macOS first, then Windows)

1. **App and tray.** A Tauri 2.13.x app with:
   - a tray showing the four permission groups (all off), read from `settings.toml`;
   - a stub outbound WSS client to a test Hub;
   - **Local Stop**.
2. **cua-driver spawn.**
   - Bundle `cua-driver` as `externalBin`.
   - **Spawn it from Rust core with `std::process`**, following v7 §7.2. Do not install `tauri-plugin-shell`.
3. **Sign and test TCC.** Sign and notarise the app. Grant Accessibility and Screen Recording. Then confirm `cua-driver` still holds them in each case:
   - launched from Finder;
   - launched as a login item;
   - relaunched by `tauri-plugin-updater` after a signed update from a static R2 URL.
4. **Chat window lockdown.**
   - Open a chat window on a **runtime** URL from a fake pairing record. Give it **no capability**.
   - In its console, call `window.__TAURI_INTERNALS__.invoke(...)` and any plugin command, and confirm they are rejected.
   - Confirm off-origin navigation opens the system browser.
5. **Local settings window.** Bundled assets, with exactly one capability: commands `get_settings` and `set_group(enabled)`. Confirm the chat window cannot call them.
6. **Measurements.** Record:
   - installer size;
   - idle RSS of the app and its webview processes, with no window and with the chat window open (macOS and Windows);
   - cold start time.
   - Compare the RSS against a Chrome-installed PWA. That is the number Chen will care about.
7. **Update gating.** Confirm an update does not install while a computer task is running.

### Check 3 (half a day): coding-agent eval

Before shell work scales up, run 15–20 prompts with the actual coding agent (OpenCode + DeepSeek 4.1 Flash 1214, and Claude):
- Sheet with a form inside;
- Sidebar with bot cards;
- `aria-expanded` sessions disclosure;
- per-bot tokens inside a portal;
- a json-render catalog entry.

Run them on `aria-nova` with and without the shadcn Skill. Count first-pass typecheck, lint and axe failures. If time allows, repeat on `radix-nova`. This is flip condition A1.

### Quick checks (under an hour each)

- **Workers in Rust**, only if Q1 says "backend in Rust": does `workers-rs` support Durable Objects with WebSocket hibernation, and what is the Wasm size limit? Is there any Rust port of the Pi harness? [unverified; I have not checked these today]
- **cua-driver's Rust host API.** Is `EmbeddedCuaDriverHost` public on the Rust side? v7 marks this **needs verification**. It decides how much of Spike T step 2 is hand-written.
- **WebView2 distribution.** Use the Evergreen bootstrapper and confirm the installer size. Fixed-version WebView2 adds ~150 MB and would erase the size win.

---

## 5. Questions Chen should answer

1. **What exactly should be Rust?** "Rust for the backend, agent runtime and computer-operation features" can mean three different things:
   - **(a) Rust on each computer only.** This is v7 today: the cloud stays Workers + Durable Objects with the TypeScript Pi harness.
   - **(b) Rewrite the cloud side in Rust** on Cloudflare (`workers-rs`). The same architecture, but the Pi harness would be replaced.
   - **(c) Run the agent loop locally in the desktop app.** This changes the v7 trust model, and phone access then depends on a desktop being on.
   - My shell recommendation assumes (a). Under (c) it needs another review.
2. **Does v1 need a desktop chat window?** Or is the tray plus **Open tinyBot** (browser or installed PWA) enough until after launch? The process model is the same either way.
3. **Live or bundled UI in the desktop window?** I recommend live: the owner's own tinyBot URL, learned at pairing, always matching their Worker. Bundled assets would mean offline UI but version skew and a different login flow. Do you agree?
4. **One process?** Do you accept one tinyBot desktop program (node, tray, settings window and optional chat window) with one installer and one updater? Or must the node also run headless without the GUI?
5. **Platforms.** Is the order macOS → Windows → Linux (preview) right? Is the Linux desktop window also "preview"?
6. **What does "lighter" mean to you?** If it means download size and no bundled browser, Tauri delivers (~3–10 MB plus `cua-driver`). If it means RAM, Tauri is roughly equal to Electron on Windows and better on macOS. Is that acceptable?
7. **shadcn base.** Do you accept `aria-nova` with React Aria `Sheet` as the bottom sheet and a lint ban on Radix imports? Or do you prefer Radix for coding-agent familiarity, accepting that its drawer (Vaul) is unmaintained?
8. **Who writes the shell code?** If mostly OpenCode with DeepSeek 4.1 Flash 1214, should the result of check 3 decide Aria vs Radix?

---

**Sources checked today:**
- `registry.npmjs.org/{shadcn, radix-ui, react-aria-components, @base-ui/react, vaul, @json-render/shadcn, @tauri-apps/cli, electrobun, electron, pake-cli}`.
- `crates.io/api/v1/crates/{tauri, tauri-plugin-updater, wry, tao, dioxus}` and `/dioxus/versions`.
- `api.github.com/repos/DioxusLabs/dioxus/releases` and `api.github.com/repos/emilkowalski/vaul`; `raw.githubusercontent.com/emilkowalski/vaul/main/README.md`.
- `ui.shadcn.com/r/styles/{aria-nova,base-nova}/drawer.json`, `aria-nova/sheet.json` and `radix-nova/{button,card,dialog,sheet,drawer,message-scroller,message,bubble,attachment}.json`.
- `ui.shadcn.com/docs/changelog/{2026-07-react-aria, 2026-07-base-ui-default}`.
- `v2.tauri.app/{start, security/capabilities, reference/config, plugin/updater}`.
- `docs.electrobun.dev/electrobun/guides/native-main-process/`.
- `raw.githubusercontent.com/Elanis/web-to-desktop-framework-comparison/main/README.md`.
- Bundle figures are my esbuild 0.28 runs in `/tmp/r6/bench`, reusing the round 5 `aria-nova` sources (ESM, minified, tree-shaken, React and ReactDOM external, gzip -9).
