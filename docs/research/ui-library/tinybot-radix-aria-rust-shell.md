# tinyBot: Radix vs Aria, and Rust desktop shells

Research and review · 16 December 2026

**Decisions recorded:** reply content is json-render; the main model is DeepSeek 4.1 Flash 1214; copying shadcn source into the repo is fine. shadcn vs Astryx stays open with Chen (context only here). **Chen's request (16 December 2026, 18:55):** evaluate shadcn on Radix vs React Aria for tinyBot, and find lighter Rust ways to package the web UI as an app (preferably without Electron). Round 6 research by OpenCode with DeepSeek v4.1 Flash (1214); review and opinion by Claude Opus 5.5.

**Contents:** Opus verdicts, spot checks, flip conditions, spike plan and questions first, then the full research report, then the full Opus opinion.

## Opus verdicts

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

## Opus: spot checks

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

## Opus: what would flip either recommendation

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

## Opus: what to spike or check first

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

## Opus: questions for Chen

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

<div class="appendix"></div>

# shadcn/ui on Radix vs React Aria, and Rust desktop shells for tinyBot

**Date:** 16 December 2026 (sources collected 16 Dec 2026, ~10:55–11:45 UTC; Shanghai time 18:55–19:45)
**Request:** Chen asked at 18:55 on 16 December 2026 to evaluate shadcn Radix and Aria for tinyBot, and lighter Rust-based ways to package the web UI as a desktop app without Electron.

**Fixed inputs (not reopened here):**

- Reply content = **json-render** (Chen, 16 Dec 16:56), not OpenUI.
- Main model tinyBot must support = **DeepSeek 4.1 Flash 1214**.
- Copying shadcn component source into the repository is acceptable.
- Meta Astryx is **context only**; the shadcn-vs-Astryx choice is not reopened.
- Architecture: Cloudflare Worker + PWA frontend (React), Hub Durable Object, one Durable Object per bot (Pi harness over WebSockets), **Rust desktop node** for computer control.
- Locked visual target: Direction 3 Card Studio — Mint Deep `#17A673` (default), Apricot `#F6A35D`, Citron `#C0D956`, Honey `#E8BE47`; Ink `#1D2228`; Plus Jakarta Sans; sheets/drawers; computer icons; pin; sessions expand. [1][2][3][4]

**Method.** Primary sources only: official docs and changelogs, GitHub repositories/releases/source, npm and crates.io registry metadata, published tarballs, and registry JSON served by shadcn. I also ran a like-for-like esbuild measurement of the current shadcn Radix and Aria registries. Point-in-time data is marked as of 16 Dec 2026. Anything inferred is marked **[inference]**; anything not verified is marked **[unverified]**.

---

## 0. Bottom line

### Part A — shadcn on Radix vs shadcn on React Aria

1. **The origin story is correct, with a Base UI addition:** shadcn/ui launched in January 2023 built on Radix. React Aria became a first-class base on **17 July 2026**. **Base UI is also offered now and has been the default for new projects since 2 July 2026**; Radix remains fully supported, and React Aria is a first-class third base. [5][6][7]
2. **The “React Aria handles mobile better, with a swipeable Sheet added October 2026” claim is only partly true and must be corrected:**
   - React Aria Components **did** add a swipeable `Sheet` in **1.22.0, published 8 October 2026** (PR merged 2 Oct; blog 8 Oct): native swipe via CSS scroll snapping/view timelines, snap points, stacking, and visual-viewport padding for software keyboards. React Aria also has explicit iOS Safari scroll-lock/focus work in `usePreventScroll`, improved for keyboard open/close around that release. [8][9][10][11]
   - **But shadcn’s `aria` base `Sheet` is not that component.** As served on 16 Dec 2026 (and on `main`), shadcn’s Aria `Sheet` wraps React Aria `ModalOverlay` + `Modal` + `Dialog`, with **no swipe, no snap points, and no visual-viewport padding**. To use the new RAC `Sheet`, tinyBot must add/import it as its own component. [12][13]
   - **shadcn’s `aria` base `Drawer` is actually Base UI Drawer**, identical to the `base` base’s Drawer — not React Aria. It has swipe and snap points; Base UI has a `VirtualKeyboardProvider` (added in 1.6.0, 18 Jun 2026; improved in 1.9.0, 9 Oct 2026), but shadcn’s wrapper does not export it. [14][15][16]
   - **Radix’s `Sheet` is a Radix Dialog** (no swipe). Radix’s `Drawer` uses **Vaul 1.1.2** (latest npm release 14 Dec 2024), which does contain its own iOS scroll-lock and `visualViewport` keyboard code. [17][18][19]
   - **Neither shadcn base supplies the chat composer’s iPhone keyboard-inset, safe-area or home-screen PWA handling.** That remains tinyBot work in either case. [20][1]
3. **All the chat components exist on all three bases**, as do Sidebar, Sheet, Drawer, Dialog and Dropdown/Context menus. The remaining registry gaps are small: Aria lacks `menubar`, `navigation-menu` and `toast`; Radix lacks `toast`; Base UI has `toast`; Sonner exists on all three. AI Elements (21 patterns) has Base, Aria and Radix documentation pages. [21][22][23]
4. **Measured JS is smaller on Radix** for equivalent slices (esbuild 0.28, minified ESM, React external): chat slice **22.3 KB gzip (Radix) vs 34.5 KB (Aria)**; overlays (Button+Card+Dialog+Sheet+Drawer) **38.1 vs 82.9 KB**; a broad shell slice **66.3 vs 103.9 KB**. The Aria overlay figure is larger mainly because its Drawer brings Base UI alongside React Aria. [24]
5. **Ranked recommendation (between the two requested bases):**
   - **1. shadcn on React Aria — only with three conditions:** (a) integrate the **real RAC `Sheet` 1.22.x** and/or Base UI `Drawer.VirtualKeyboardProvider` for the mobile sheet and prove it on iPhone Safari + home-screen PWA; (b) build the json-render registry over tinyBot’s own Aria components and **do not install `@json-render/shadcn`**; (c) accept roughly 40–55% more gzipped JS in the shell slices measured and more agent-training friction. The case for Aria is accessibility, internationalisation, updated mobile scroll/focus primitives and access to the Base UI Drawer/RAC Sheet path — **not** that shadcn’s Aria `Sheet` is already swipeable.
   - **2. shadcn on Radix — the lower-risk, lower-weight choice.** Pick this if bundle size, coding-agent reliability, and primitive consistency with `@json-render/shadcn` (which is Radix) matter more, and if the mobile bottom sheet can pass a real-device spike with Radix `Sheet`/Vaul `Drawer` or by importing Base UI Drawer/RAC Sheet directly. Radix’s Drawer (Vaul) is the weakest maintenance point.
   - **Base UI remains the third option and shadcn’s default**, but it is outside the requested Radix-vs-Aria ranking. It has the strongest out-of-box Drawer (swipe, snap points, virtual keyboard provider) but, like Aria, its `@json-render/shadcn` package does not match.

### Part B — Rust wrappers for the web UI

- **Tauri v2 is the clear first choice** for a Rust desktop shell: stable **2.13.1** (12 Dec 2026; v3 is alpha only), system webviews (WKWebView, WebView2, WebKitGTK), Rust core process, official tray/menu/updater/capability security model, and it can load either bundled assets or a remote PWA URL. Official minimal size is **<600 KB**; independent empty-app builds are **~3–5 MB**, versus **~268–374 MB** for Electron. [25][26][27][28][29][30][77][78][79]
- **Wry + Tao directly** is the minimal fallback if tinyBot wants no framework: same system webviews, full Rust control, but you build packaging, updater, tray/menu, permissions and IPC security yourself. [31][32]
- **Electrobun** is a credible newer alternative with a **Rust main-process option**, system webviews and built-in static-host updates, but it is young (2.0.8 stable, 1 Dec 2026), its core is Zig/ObjC/C++, defaults to Bun, has no mobile and no official numeric size/memory benchmark found. [33][34][35]
- **Neutralino** is tiny (~2.4–3.1 MB per platform binary) but is **C++, not Rust**, runs a local HTTP server + WebSocket with a JS-native API, and uses Rust only as an extension process. It does not fit “Rust shell + Rust node” as cleanly. [36][37][38]
- **Dioxus desktop** is a Rust UI framework (Wry/Tao) that would require rewriting the React PWA in Rust; it is not a wrapper for an existing React app. [39][40]
- **Pake** is a quick Tauri-based website packager, but its CLI is GPL-3.0 (with an output exception), and it is not a foundation for integrating the Rust node. [41]
- **Electron** is the baseline to avoid: mature but 268–374 MB empty bundles and ~282–595 MB release RSS in the independent benchmark. **PWA install** is the zero-shell baseline and remains the right answer for phones; it gives no tray/menu/auto-update control and no native Rust access.
- **Shell vs node:** v7 already specifies **one Rust GUI main process per computer** that owns the tray, `settings.toml`, outbound WSS, key pair, audit log and bundled `cua-driver` child process. The cleanest fit is **one Tauri v2 core process = existing node + shell window**, with the webview granted **zero native IPC permissions** (especially if it loads the hosted PWA). Sibling processes are possible but add a second tray/updater/signing lifecycle and a local IPC surface; keep the phone PWA separate regardless. [1][2]

---

# Part A — shadcn/ui on Radix vs React Aria

## A.1 Origin, current bases, styles and registries

| Fact | Verified state (16 Dec 2026) | Source |
|---|---|---|
| Original base | shadcn/ui launched **January 2023 built on Radix Primitives** | Base UI changelog, 2 Jul 2026 [6] |
| Base UI added | `npx shadcn create` with both libraries in Dec 2025; Base UI docs Jan 2026; **Base UI became the default on 2 Jul 2026**; Radix remains fully supported; new components ship for both unless Base-UI-only | [6][7] |
| React Aria added | **17 Jul 2026** as a first-class base (`--base aria`), with all eight styles and base-specific dependencies/output; existing projects stay on their base | [5] |
| Current bases in CLI | `--base base\|radix\|aria`; `--preset`/style selection separate; `components.json` records the base (for example `"style": "base-nova"`) and the `style` cannot be changed after init | [42][43][44] |
| Eight styles | Vega, Nova, Maia, Lyra, Mira, Luma, Rhea, Sera. Luma (Mar 2026), Sera (Apr 2026), Rhea (May 2026) were added as geometry/spacing styles, not just colour themes | [5][45][46][47] |
| Registry selection | The CLI resolves registry items by base and style, e.g. `https://ui.shadcn.com/r/styles/aria-nova/<item>.json` vs `radix-nova` vs `base-nova`; style variants are also registries (`registry:style`) and custom registries can pin a base with `registry:base` | [21][44][48] |
| Default style/preset | CLI `--defaults` uses `--preset=nova` | [44] |
| Current versions | `shadcn` CLI **4.24.1** (4 Dec 2026); `@shadcn/react` **0.3.1** (31 Aug 2026); repo `shadcn-ui/ui` created 4 Jan 2023, pushed 15 Dec 2026, 130,743 stars, 1,798 open issues, MIT | [49][50][51] |

**What the base controls.** Only the primitive layer and its dependencies differ. Layout components such as `Card`, `Message`, `Bubble` and `Attachment` are mostly plain semantic markup with Tailwind classes; `Message Scroller` comes from the headless `@shadcn/react/message-scroller` on every base. The style (Nova, Rhea, etc.) controls geometry, spacing, radii and visual defaults. [12][14][21]

**Base UI context.** Base UI 1.9.0 (9 Oct 2026) is MIT, from the Radix/Floating UI/Material UI authors, and is now shadcn’s default. Its Drawer has swipe gestures, snap points, nested drawers and `VirtualKeyboardProvider`; its docs include iOS 26+ backdrop workarounds and `env(safe-area-inset-*)` bottom-sheet examples. [7][16][52][53] This matters because shadcn’s `aria` base Drawer is literally Base UI Drawer, so the Aria base is not a pure React Aria stack.

## A.2 Claim check: two earlier statements to Chen

| Earlier claim | Verdict | Detail |
|---|---|---|
| “shadcn originally used Radix and later added a React Aria version.” | **Correct, incomplete** | Radix from Jan 2023; React Aria first-class 17 Jul 2026. **Base UI was also added and became the default on 2 Jul 2026**, before React Aria. Radix is still supported, not deprecated. [5][6][7] |
| “The React Aria base handles mobile better (iOS Safari scrolling/keyboard; the swipeable Sheet added October 2026).” | **Partly correct; needs correction** | React Aria upstream **1.22.0 (8 Oct 2026)** added a swipeable `Sheet` with snap points, stacking, visual-viewport keyboard padding and iOS Safari positioning/focus fixes; its `usePreventScroll` has explicit Mobile WebKit scroll/keyboard work. **But shadcn’s Aria `Sheet` does not use RAC `Sheet`** — it is still `ModalOverlay` + `Dialog` (not swipeable, no snap points). shadcn’s Aria `Drawer` is Base UI Drawer (swipe/snap, Base UI `VirtualKeyboardProvider` exists but is not wrapped by shadcn). Radix’s Drawer is Vaul 1.1.2, which has its own iOS/`visualViewport` code. **Neither base handles the chat composer keyboard inset or safe areas.** [8][9][10][11][12][13][14][15][16][17][18][19][20] |

## A.3 Component coverage by base

I checked all **65** registry items in shadcn’s registry index against the served `radix-nova`, `aria-nova` and `base-nova` endpoints on 16 Dec 2026. Excluding the empty `form` meta-item (0 files on all bases), availability is:

| Component group | Radix | React Aria | Base UI | Notes |
|---|---|---|---|---|
| **Chat:** Message, Bubble, Message Scroller, Attachment, Marker | Yes | Yes | Yes | All three bases have working registry implementations and docs pages. Message/Bubble/Attachment/Marker are mostly layout/styling; `Message Scroller` is headless `@shadcn/react` on every base. [21][23][54] |
| **AI Elements** (21 patterns: Chat, Prompt Input, Tool, Reasoning, Plan, Task, Queue, Sources, etc.) | Yes | Yes | Yes | Copy-in patterns composed from shadcn components, not a package; docs exist per base and as Markdown. Examples use AI SDK message parts and `motion/react`, so tinyBot will adapt them to its Bot DO stream and json-render. [22][23][55] |
| **Code Block, Trace, Questionnaire** | Yes | Yes | Yes | Released Oct 2026 (Trace/Code Block) and Aug 2026 (Questionnaire); available across bases/styles. [22][56] |
| **Sidebar, Sheet, Drawer, Dialog, Alert Dialog** | Yes | Yes | Yes | `Sidebar` composes Button, Input, Separator, Sheet, Skeleton, Tooltip. Drawer differs sharply by base: Radix=Vaul; Aria=Base UI Drawer; Base=Base UI Drawer. [12][14][17] |
| **Dropdown Menu, Context Menu, Select, Popover, Tooltip, Command, Combobox** | Yes | Yes | Yes | Core menus/menus layers all present. [21] |
| **Menubar, Navigation Menu** | Yes | **No (404)** | Yes | Aria base does not ship these two registry items; Dropdown/Context menus still exist. [21] |
| **Toast** | **No (404)** | **No (404)** | Yes | Only Base UI has `toast`; `sonner` is present on all three bases and is the practical cross-base choice. [21] |

**Gaps that matter for tinyBot:** none of the chat parts are missing on Radix or Aria. The real differences are behavioural (Drawer/Sheet primitives, RAC vs Radix accessibility hooks) and bundle weight, not missing chat components. Menubar/Navigation Menu are not needed for Card Studio (bots/sessions sidebar, sheets/drawers); toast can use Sonner on either base.

**AI Elements caveat:** the October 2026 release says AI Elements replaces AI SDK Elements and is built from shadcn components; pages show how to render from AI SDK message parts. For tinyBot, treat them as copy-in layout/interaction patterns, not a runtime, and replace AI SDK-specific parts with tinyBot’s own streaming/store model. [22][55]

## A.4 Mobile PWA and iPhone keyboard / scroll behaviour

This is the area where the earlier guidance most needs precision.

### What React Aria actually provides

- **RAC `Sheet` 1.22.0 (8 Oct 2026):** a new component built on React Aria `Modal` using **native CSS scroll snapping and view timelines** rather than JS touch handlers. It supports swipe-to-dismiss in multiple directions, `snapPoints`, nested/stacked sheets, `preventDismissal`, `overscrollPadding`, gesture-synchronised animations and stacking. [8][9][10]
- **Software keyboard handling in RAC Sheet:** the sheet sets `--visual-viewport-height` and exposes `--sheet-scroll-padding-y` / `--sheet-scroll-padding-x`; the blog says it applies `padding-bottom: calc(100dvh - var(--visual-viewport-height))` to scrollable content so bottom content can be reached while the sheet scrolls behind the keyboard. The blog also says `usePreventScroll` was improved to reduce layout shifts when the keyboard opens/closes and to scroll a focused input into view without scrolling the entire page. The source contains iOS Safari-specific workarounds (absolute overlay positioning, deferred focus/enter until animation completes, Safari `scrollend` handling, a `VIEWPORT_PADDING` for iOS toolbars and `overscroll` behaviour). [10][11][9]
- **React Aria `usePreventScroll` generally:** the current `react-aria` package has a dedicated Mobile WebKit path with comments covering iOS toolbar/keyboard/page-scroll cases, `touchmove` prevention outside scrollable elements, `overscroll-behavior: contain`, focus overrides and keyboard-aware scroll-into-view. This applies to RAC modals/sheets, not just the new Sheet. [57][11]
- **What it does not do:** RAC Sheet handles the sheet’s own content padding and scroll; it does **not** implement tinyBot’s chat composer, fixed header/footer composition, `env(safe-area-inset-*)` layout, home-screen PWA viewport meta, or “keep composer above keyboard on all iOS versions”. The docs expose CSS variables for the app to use; the app still authors the layout. [10]

### What shadcn’s Aria base actually ships today

- **Aria `Sheet`** (registry `aria-nova/sheet.tsx`, 16 Dec 2026; same on `main`) imports `ModalOverlay`, `Modal`, `Dialog`, `DialogTrigger` from `react-aria-components`. It has `side` positioning and enter/exit transitions only — **no swipe, no snap points, no visual-viewport padding**. It inherits RAC Modal’s focus trap, dismiss handling and scroll lock/`usePreventScroll`, but not the new RAC Sheet. [12][13]
- **Aria `Drawer`** imports `@base-ui/react/drawer`, not React Aria. shadcn’s wrapper adds swipe handle, snap points and nested-drawer styling, but it does not export Base UI’s `Drawer.VirtualKeyboardProvider`; safe-area padding remains app CSS. Base UI’s docs say wrapping a bottom sheet in `VirtualKeyboardProvider` enables keyboard-aware focus/scroll handling and exposes `--drawer-keyboard-inset`; examples use `env(safe-area-inset-bottom)` and iOS 26+ backdrop rules. [14][16]
- **Takeaway:** if tinyBot chooses the Aria base, the best mobile sheet is either **RAC `Sheet` 1.22.x imported directly** (replacing shadcn’s Sheet wrapper) or **Base UI Drawer with `VirtualKeyboardProvider`** added to the copied wrapper. Either is a small, bounded integration, but it is not automatic. [9][16]

### What Radix + Vaul provide

- **Radix `Sheet`** is a Radix Dialog with side positioning; no drag/swipe, no snap points, no `visualViewport` keyboard-inset logic in `@radix-ui/react-dialog`. Dialog scroll locking comes through `react-remove-scroll`. [17][58]
- **Radix `Drawer`** wraps **Vaul 1.1.2** (latest npm release 14 Dec 2024; repo still has commits in Dec 2026). Vaul implements swipe/drag, snap points (passed through to the primitive), iOS scroll-lock workarounds and `visualViewport` keyboard detection in its source. It is the older of the two drawer implementations and has not had an npm release since 2024, so treat maintenance as a risk. [18][19][59]
- **Takeaway:** Radix’s Drawer is usable today (Vaul has mobile iOS code), but it is the weakest maintenance point of the Radix stack. If the iPhone spike finds Vaul inadequate, tinyBot would need to replace/import Base UI Drawer or RAC Sheet anyway.

### What neither base handles

- Chat composer staying above the iOS keyboard, visual-viewport resizing of the chat column, `viewport-fit=cover`, `apple-mobile-web-app-status-bar-style`, safe-area padding on header/composer/sheets, focus/scroll retention while typing, and home-screen PWA behaviour are **tinyBot-owned** in both stacks. Round 5 already found no safe-area/visualViewport/PWA handling in shadcn’s repo; this is unchanged by the RAC Sheet release because shadcn’s Aria Sheet does not use it. [20][1]

**Honest verdict on the mobile claim:** React Aria upstream is stronger than Radix on updated modal/scroll/focus accessibility and offers the best new sheet primitive, but **shadcn’s Aria base does not expose those benefits fully out of the box**. The mobile bottom sheet needs a deliberate integration and real-device testing in either base; do not tell Chen that choosing Aria alone solves iPhone keyboard handling.

## A.5 Accessibility

| | Radix | React Aria |
|---|---|---|
| Stated conformance | Follows WAI-ARIA Authoring Practices; handles ARIA/roles, focus management, keyboard navigation; tested in browsers/assistive tech (no named list of screen readers on docs page) [60][61] | WAI-ARIA/APG semantics, keyboard/pointer interactions, focus management, screen-reader announcements; explicitly tested with VoiceOver (macOS/iOS), JAWS, NVDA, TalkBack; 30+ language localisation and RTL [62][63] |
| Dialog/Sheet specifics | Focus trap, `aria-modal`, Escape, scroll lock, focus restore; `aria-describedby` must be handled when no description exists [61] | RAC Modal/Dialog focus management, dismiss handling, scroll lock, `Heading slot="title"`, `DialogTrigger`; RAC Sheet adds accessibility/sheet semantics, focus deferred until enter on iOS [9][12][57] |
| Drawer specifics | Vaul drawer built on Radix Dialog; focus/dialog behaviour from Radix [18] | Aria Drawer uses Base UI Drawer (focus trap, modal/non-modal, virtual keyboard focus handling); Base UI documents APG adherence and keyboard/focus management [14][16][64] |
| What tinyBot still owns | Bot-card/session/computer-icon accessible names, `aria-current`, `aria-expanded` focus retention, live-region announcements and contrast rules for the four Card Studio fills | Same; plus any custom composer/streaming UI and json-render output labels |

**Verdict:** React Aria has the stronger documented accessibility/testing story and better internationalisation hooks; Base UI (used for Aria’s Drawer) is also strong. Radix is solid and mature, but its docs give less explicit screen-reader test detail. For tinyBot’s custom chat surface, most required semantics are tinyBot’s own work in either stack. [1][3][60][62]

## A.6 Bundle size (measured 16 Dec 2026)

I installed the current registry sources and real dependencies and bundled equivalent entry points with **esbuild 0.28.0** (ESM, minified, tree-shaking, React/ReactDOM external). Versions: `radix-ui` 1.8.4, `react-aria-components` 1.23.0, `@base-ui/react` 1.9.0 (used by the Aria Drawer), `vaul` 1.1.2, `@shadcn/react` 0.3.1, `cn` 0.5.2, `class-variance-authority` 0.7.1. Styles measured: `nova` for both bases. React itself (~45 KB gzip separately), CSS, fonts and the real icon set are excluded; the `IconPlaceholder` used by copied registry files was stubbed identically for both. These are relative, not full-app budgets. [24]

| Entry slice | Radix (JS KB gzip) | Aria (JS KB gzip) | Aria/Radix |
|---|---:|---:|---:|
| Single Button | **13.6** | **25.8** | 1.90× |
| Overlays: Button + Card + Dialog + Sheet + Drawer | **38.1** | **82.9** | 2.18× |
| Chat: Message Scroller + Message + Bubble + Attachment + Button | **22.3** | **34.5** | 1.55× |
| Sidebar (pulls Sheet, Tooltip, Input, etc.) | **45.0** | **50.6** | 1.12× |
| Code Block | **15.1** | **26.5** | 1.76× |
| Trace | **17.1** | **26.1** | 1.53× |
| **Combined shell slice** (Button, Card, Dialog, Sheet, Drawer, Sidebar, chat parts, Code Block, Trace) | **66.3** | **103.9** | 1.57× |

**Why the gap:** every React Aria primitive pulls more hooks/interaction code than the corresponding Radix primitive (Button alone is ~12 KB gzip heavier). The largest single gap is overlays because the Aria base includes **both** React Aria (Dialog/Sheet) and **Base UI** (Drawer), whereas Radix uses Radix Dialog plus the much smaller Vaul. The shared `cn`/`tailwind-merge` cost (~11 KB gzip) appears in both. [24]

**Practical reading:** a ~37 KB gzip difference on the combined shell slice is real for a mobile PWA but not enormous; the chat-only difference (~12 KB gzip) is modest. Bundle alone should not decide the base, but it is a tie-breaker for Radix.

## A.7 Maturity, maintenance and breaking-change risk

| | Radix (via shadcn radix base) | React Aria (via shadcn aria base) |
|---|---|---|
| Repo and licence | `radix-ui/primitives`, created 19 Jun 2020, 19,803 stars, 250 open issues, pushed 15 Dec 2026; **MIT** [61][65] | `adobe/react-spectrum` (React Aria), created 13 Sep 2019, 16,143 stars, 727 open issues, pushed 16 Dec 2026; **Apache-2.0** [62][65] |
| Package | Unified `radix-ui` **1.8.4** (7 Dec 2026), 1.9.0-rc builds 9–15 Dec 2026; 55 sub-dependencies; weekly downloads **30.65M** (8–14 Dec) [65][66] | `react-aria-components` **1.23.0** (2 Dec 2026); regular minors through 2026 (1.22.0 8 Oct; 1.23.0 2 Dec); weekly downloads **8.99M** [65][67] |
| Release cadence / churn | Active commits and unified-package releases; primitives release notes page last entry Jul 2026 while npm 1.8.x shipped in Dec; shadcn supports both `@radix-ui/react-*` and unified `radix-ui` with a `shadcn migrate radix` command [44][61][65] | Frequent minor releases; new Sheet landed in 1.22.0 and shadcn’s Aria registry had not yet adopted it by 16 Dec (an example of upstream lag) [8][12][67] |
| shadcn-specific risk | Drawer depends on **Vaul 1.1.2** (npm release Dec 2024; repo commits Dec 2026); Sheet/Radix migration and base/style changes are copied-code diffs [18][19] | Aria base `Drawer` is Base UI (not React Aria); upstream RAC Sheet is not wired into shadcn; API changes in RAC (e.g., render/selection props) propagate through packages [14][8] |
| Overall | Mature, widely deployed, stable API; low risk except Vaul drawer maintenance and package churn | Mature, well-resourced, strong a11y; low-to-moderate risk from 1.x API growth and shadcn integration lag |

shadcn itself is MIT, CLI 4.24.1 (4 Dec 2026), repo pushed 15 Dec 2026, 130,743 stars, 1,798 open issues. Copying source means upstream breaking changes are opt-in, but 2026 saw multiple structural changes (Base UI default, React Aria base, `cn`, chat components, AI Elements, Drawer migration); budget time for re-diffing copied components. [6][7][21][49][51]

## A.8 Styling: Tailwind v4, CSS variables, per-bot tokens and Card Studio

Both Radix and Aria registries use the **same styling model**: Tailwind CSS v4 utilities in copied `.tsx` files plus semantic CSS variables (`--background`, `--foreground`, `--primary`, `--primary-foreground`, `--ring`, `--sidebar-*`, etc.) mapped with `@theme inline`; there is no provider/theme object. The base only changes primitive imports and data-attribute selectors (`data-open/closed` for Radix vs `data-entering/exiting` for Aria, Base UI `data-starting-style/ending-style`). [42][68]

**Recommended mapping for Card Studio (same for both bases; inference based on documented tokens and copied source):**

- Scope each bot with a class or `data-bot` wrapper and set:
  - `--primary: <accent>` and `--primary-foreground: #1D2228` (Ink) so default buttons/badges/selected states and default `Bubble` use the bot accent with Ink text;
  - `--ring: <derived focus colour>` plus custom `--bot-accent`, `--bot-ink`, `--bot-accent-soft`, `--bot-accent-hover`, `--bot-focus`, `--bot-row-tint`.
- **Do not map the accent to `--accent`**: in shadcn, `--accent` is the neutral hover/selected surface, not the brand colour. [68]
- **Portal scoping matters on both bases.** Dialog, Sheet and Drawer render through portals outside the bot wrapper, so they will not inherit the wrapper’s variables unless the portal content is given the bot class/tokens or the tokens are set at the portal root. This applies equally to Radix Dialog and RAC Modal/Base UI Drawer. **[inference; verify in spike]** [12][14][17]
- **Contrast traps from the locked Card Studio palette** (computed in round 5; still valid): Ink clears 4.5:1 on all four fills (Mint Deep 5.14:1 is the tightest; white on Mint Deep is 3.12:1 and white fails on the other three). Do **not** darken the accent fill on hover by mixing Ink: 12% Ink into Mint Deep drops Ink text to **4.28:1** (fails 4.5:1). Lighten or use outline/offset cues. The raw accent fails 3:1 as a focus ring on white for Apricot (2.04:1), Citron (1.58:1) and Honey (1.77:1); use a darkened/Ink-mixed focus token (~3.94–6.43:1) on light surfaces and an Ink/white offset ring on filled cards. [3][68]
- **Style choice:** Nova/Rhea/Luma change geometry and density, not just colour. Card Studio’s rounded cards, pill actions, flat surfaces and Plus Jakarta Sans will mostly be tinyBot classes/components on top of the chosen style; choose the style that starts closest to Card Studio and then override. Plus Jakarta Sans is app-owned (self-host woff2; set `--font-sans`). [45][46][47][68]
- **No blue audit:** shadcn’s default chart tokens include blue; Card Studio excludes blue/pink; audit any status/info/chart surface explicitly. [68][1]

**Fit verdict:** **tie** on styling capability. Both are equally direct for Card Studio because the copied components are Tailwind + CSS variables. Aria adds different data-attribute names and Base UI drawer classes; Radix uses `data-open/closed` and Vaul. No base has a built-in derived hover/soft/focus token family for per-bot accents — tinyBot writes and tests those tokens once. [68]

## A.9 Coding-agent familiarity

There is no public benchmark that measures “how often agents generate correct Radix vs Aria shadcn code”. What can be verified:

- shadcn ships a **Skills** package that reads `components.json` via `shadcn info --json` and injects the base library (`base`, `radix`, or `aria`), installed components and aliases, and instructs the agent to use `shadcn docs`/MCP before generating code. It explicitly claims correct base-specific APIs when the skill is loaded. [69]
- shadcn’s `llms.txt` still describes the library as “built with TypeScript, Tailwind CSS, and **Radix UI primitives**”, even though Base UI is now the default and Aria is first-class — evidence that the training/corpus framing still centres on Radix. [70]
- Weekly downloads (8–14 Dec 2026): **`radix-ui` 30.65M**, **`@base-ui/react` 35.48M**, **`react-aria-components` 8.99M**. Code volume and examples are much larger for Radix (and now Base UI) than RAC. Downloads are not correctness, but they correlate with the code agents have seen. [65][66]
- AI Elements and component docs exist for all three bases with Markdown endpoints, so an agent that reads the project’s base can get correct examples; the failure mode is an agent that assumes the old Radix-only shadcn corpus or the new Base-UI default. [22][23][69]

**[inference]** Radix-based shadcn code will be generated more reliably by coding agents today than Aria-based shadcn, and Base UI may increasingly compete as the default. **Recommendation:** before committing, run a small 15–20 prompt eval with tinyBot’s coding agent/model on the pinned base (Dialog, Sheet, Sidebar, chat components, scoped tokens, `aria-expanded` disclosures) and count first-pass typecheck/a11y failures. Treat this as unverified until measured.

## A.10 Fit with json-render reply UI

- `@json-render/shadcn` **0.24.0** (9 Dec 2026, Apache-2.0) advertises **36 prebuilt shadcn/ui components built on Radix UI + Tailwind CSS**; its dependencies include `radix-ui`, `vaul`, `lucide-react`, `clsx`, `tailwind-merge`, `class-variance-authority`, and it requires Tailwind CSS v4. Its docs state component implementations use **bundled shadcn/ui primitives, not your app’s `components/ui/`**. [71][72]
- **Implication for Aria shell:** using `@json-render/shadcn` as-is would add a **second primitive stack** (Radix + Vaul) on top of React Aria + Base UI Drawer, increasing bundle size and creating two Dialog/Sheet/Popover behaviour models and two sets of data-attribute/portal conventions. That is the wrong direction. Build a **tinyBot-owned json-render catalog/registry** over the shell’s copied components and Card Studio tokens; json-render supports arbitrary React components via `defineCatalog`/`defineRegistry`. This was already the round 4/5 conclusion and is unchanged. [71][72][73]
- **Implication for Radix shell:** the prebuilt package’s primitive stack matches Radix (and Vaul for drawer), so primitive consistency is simpler and you could prototype with `@json-render/shadcn` sooner. But its bundled components still do not use tinyBot’s `components/ui/` source, so a custom registry remains necessary for Card Studio styling and the authority rules (no authoritative actions; reply buttons only send normal user messages). [71][72]
- **Base UI shell (context):** same mismatch as Aria, because `@json-render/shadcn` is Radix, not Base UI. [71]

## A.11 Ranked recommendation for tinyBot’s shell (Radix vs Aria)

### 1. shadcn on React Aria — recommended with conditions

Choose Aria if tinyBot wants the strongest accessibility/localisation foundation and the best path to current mobile sheet primitives, and is willing to own the integration gap:

**Conditions / what must be true:**

1. **Mobile sheet is integrated deliberately.** Replace/augment shadcn’s plain RAC `Sheet` with **React Aria `Sheet` 1.22.x** (native swipe, snap points, stacking, visual-viewport padding, iOS Safari fixes) and/or use **Base UI Drawer with `VirtualKeyboardProvider`** (already the Aria base’s Drawer primitive). Prove the chosen one on a real iPhone in Safari and as a home-screen PWA: open/close by swipe, snap points, Escape/back, focus return, input focus with keyboard, scroll lock, safe areas. [9][10][16]
2. **Build a tinyBot json-render registry over Aria components**; do not add `@json-render/shadcn`/Radix to the PWA. [71][72][73]
3. **Accept the bundle cost:** ~34.5 KB gzip for the chat slice vs 22.3 KB on Radix; ~82.9 vs 38.1 KB for overlays; ~103.9 vs 66.3 KB for the combined shell slice measured here. If overlays are simplified (one Drawer, no duplicate modal systems) the gap narrows, so re-measure after choosing Sheet vs Drawer. [24]
4. **Budget for agent friction and RAC API updates:** pin `react-aria-components` and shadcn `aria` style; use shadcn Skills/MCP; run the coding-agent eval; track RAC minors (1.22 → 1.23 etc.). [67][69]
5. **Still implement tinyBot’s own composer/keyboard/safe-area/PWA shell behaviour** — Aria does not supply the chat composer. [10][20]

**Why it ranks first:** for a phone-first personal agent with explicit accessibility requirements (accessible names, `aria-current`, `aria-expanded`, focus retention, four-fill contrast), React Aria’s documented screen-reader testing, keyboard/pointer model, internationalisation and current mobile modal/scroll work are the strongest foundation among the two, and the new RAC Sheet is the best current sheet implementation reviewed here. The cost is integration work and ~40–55% more JS in measured slices.

### 2. shadcn on Radix — lower-risk/lower-weight alternative

Choose Radix if the team prioritises smallest JS, maximum coding-agent reliability, and a single Radix primitive stack shared with `@json-render/shadcn`:

- Chat components, Sidebar, Sheet, Dialog and menus all exist; measured JS is materially smaller. [21][24]
- Radix has the largest established code corpus and package downloads; agent-generated code is most likely to be correct. [65][69][70]
- json-render’s prebuilt shadcn package is Radix, so primitive-level consistency is simplest (still build a custom registry for Card Studio/tinyBot components). [71][72]

**Conditions / risks:**

1. **Mobile bottom sheet needs a spike and probably a replacement.** Radix `Sheet` is a plain Dialog; Radix `Drawer` is Vaul 1.1.2 (last npm release Dec 2024). If Vaul fails the iPhone tests or maintenance risk is unacceptable, import Base UI Drawer (with `VirtualKeyboardProvider`) or RAC Sheet directly — at which point the shell is no longer purely Radix. [17][18][19][16]
2. **Accessibility is still good but less documented than RAC**; tinyBot must own and test its custom controls and streaming/composer announcements. [60][62]
3. **Per-bot theming and Card Studio work is identical** to Aria; the token traps (no darkening Mint Deep hover; focus ring) remain tinyBot tests. [68]

**Flipping conditions:** If the iPhone spike shows Aria’s RAC Sheet/Base UI Drawer integration is too much work, or bundle/agent-eval results favour Radix, choose Radix. If the team cannot accept the Aria integration conditions above, Radix is the safer default. Base UI remains shadcn’s default and is worth a third spike only if the team is willing to reopen the base choice beyond Radix/Aria. [7][16]

---

# Part B — Rust wrappers for packaging the web UI

## B.1 Options at a glance

All versions/dates as of 16 Dec 2026. “Rust APIs” means whether the option is a Rust-native app/library or only supports Rust through a sidecar/extension. “System webview” means the OS-provided engine (WKWebView / WebView2 / WebKitGTK).

| Option | Engine / runtime | Typical bundle | Memory | Platforms (mobile?) | Maturity / licence | Security model | Native Rust APIs | Auto-update | Tray/menu | Fit with tinyBot |
|---|---|---|---|---|---|---|---|---|---|---|
| **Tauri v2** | System webview: WKWebView macOS/iOS, WebView2 Windows, WebKitGTK Linux, Android WebView; Rust core | **<600 KB minimal official**; ~3–5 MB empty app; real app + assets/sidecar larger | Empty app release ~**95–97 MB** macOS/Linux, ~**313 MB** Windows (main+children) | Win 10+, macOS 10.15+, Linux WebKitGTK 4.1, iOS/Android (v2); mobile not needed for tinyBot | Stable **2.13.1** (12 Dec 2026; 3.0 alpha); 113.7k stars; MIT/Apache-2.0 | Capabilities/ACL, permissions, CSP, isolation pattern, remote API off by default; OS webview patched by OS; no localhost server | First-class: Rust core, commands, plugins, sidecar, arbitrary Rust crates | Official updater plugin, mandatory signatures, desktop only | System tray + native window menu | **Best** |
| **Wry + Tao** | System webview (Wry) + windowing (Tao); Rust | Whatever you compile; small core, no bundler | Same webview class as Tauri; unmeasured directly | Win/macOS/Linux/iOS/Android (Wry/Tao) | Active, 0.x (Wry 0.58.2, Tao 0.38.0); Wry MIT/Apache-2.0, Tao Apache-2.0 | You own IPC, CSP, navigation, permissions; no built-in ACL | Yes, direct Rust library; manual JS bridge | None built in | Tao window/menu primitives; tray via extra crate (e.g. tray-icon) | Good minimal fallback; more work |
| **Electrobun** | System webview default (WKWebView, WebView2, WebKitGTK 4.1) or bundled CEF; Bun default, **Rust main process supported**; core Zig/ObjC/C++ | No official numeric figure found; system webview + Zstd self-extracting; Bun runtime unless native main | No official benchmark found [unverified] | macOS/Windows/Linux; no mobile | Stable 2.0.8 (1 Dec 2026), beta 2.0.9-beta.24; 13.1k stars; MIT | Main/webview isolation, RPC bridges; no Tauri-style ACL documented; update SHA-256 + platform code signing (metadata not signed) | Yes: Rust main process (`build.mainProcess: "rust"`, Cargo); platform core not Rust | Built-in static HTTPS updater, patches, transactional replace/rollback | App menu, context menu, tray APIs | Credible alternative; young; spike |
| **Neutralino** | System webview (window mode), Chrome/browser modes; **C++ core**; local HTTP server + WebSocket | **~2.4–3.1 MB** per platform binary (v6.11.0 release); ~2–3 MB app | Independent CI numbers look anomalous/unreliable; no official figure [unverified] | Linux/macOS/Windows + web/Chrome; no iOS/Android | Stable 6.11.0 (30 Nov 2026); 8.7k stars; MIT core (mixed third-party) | Local 127.0.0.1 server + WS native API with token; `commandAllowList`/`filesystemScopes` (v6.10); broad JS native API; no ACL/capability system like Tauri | **No** Rust library API; Rust via extension child process over IPC/WS | JS helper downloads `resources.neu`; not a signed binary updater | Tray + main menu APIs present | Light but C++, local-server model; not preferred |
| **Dioxus desktop** | Rust UI framework; desktop uses Wry/Tao system webview; experimental WGPU/Blitz/Freya | Desktop/mobile apps **<5 MB**; portable desktop binaries **<3 MB** (README) | No official benchmark [unverified] | macOS/Linux/Windows + iOS/Android + web | Stable 0.7.12 (10 Dec 2026); 0.8 alpha; 40.2k stars; MIT/Apache-2.0 | Rust-native app; no built-in capability ACL/updater found | Yes: app is Rust; direct native calls without IPC | Not built in (found none in desktop crate) | `tray-icon`, `muda` menus, global hotkey in desktop crate | Poor fit for existing React PWA (would rewrite UI) |
| **Pake** | Tauri v2 + system webview; Rust CLI/config | Installers **typically <10 MB** | Same class as Tauri; unmeasured | macOS/Windows/Linux; no mobile | CLI 3.22.0 (7 Dec 2026); 64.5k stars; **GPL-3.0** CLI with output exception | Inherits Tauri, but Pake’s webview wrapper config is fixed/limited; no node integration | Limited; fork to add Rust | Not included by default (Tauri updater could be added) | Tauri tray/shortcut plugins in Cargo | Quick prototype only; GPL fork risk |
| **Electron (baseline)** | Bundled Chromium + Node.js; JS/C++ | **~268–374 MB** empty app | Release ~**282–595 MB** (main+children) | Win/macOS/Linux; no mobile | Stable 45.x (npm 45.7.0, 9 Dec 2026; 46 beta); 124k stars; MIT | Chromium sandbox, context isolation, nodeIntegration off, CSP/permission handlers; large attack surface | Via Node native addons or sidecar (Rust via napi-rs/Neon/sidecar) | Built-in autoUpdater on macOS/Windows; no built-in Linux | Tray + Menu | Excluded by preference; heavy |
| **PWA install (baseline)** | User’s browser/system engine; service worker + manifest | **0 installer**; assets served by Worker | Part of browser; app memory not separately measured | All modern desktop/mobile browsers; iOS install via Share > Add to Home Screen | Mature browser feature; no app framework | Browser origin sandbox, HTTPS, service-worker scope; no native access | **None** (node remains separate Rust app) | Instant web deploy / service worker update | None (browser/PWA chrome only) | **Baseline for phones**; no desktop integration |

Sources: Tauri [25][26][27][28][29][30][74][75][76][77][78][79]; Wry/Tao [31][32]; Electrobun [33][34][35][80][81]; Neutralino [36][37][38][82][83][84]; Dioxus [39][40][85]; Pake [41][86]; Electron [87][88][89][90]; PWA [91]; memory/size benchmark [92].

## B.2 Tauri v2

**What it is.** Tauri v2 is a Rust application framework whose core process owns the OS integration and whose UI runs in an OS webview: WKWebView on macOS/iOS, WebView2 on Windows, WebKitGTK 4.1 on Linux, Android System WebView on Android. Tao handles window creation and Wry handles webview rendering; Tauri itself is a framework over those libraries, not a wrapper around a bundled browser. [28][25][26]

**Version and maturity.** Latest stable `tauri` / `tauri-cli` / `@tauri-apps/cli` is **2.13.1**, published **12 Dec 2026**; v3 is at `3.0.0-alpha.7` (13 Dec 2026) and should not be used for production. Repo `tauri-apps/tauri` has 113,698 stars, 4,294 forks, 1,508 open issues, MIT/Apache-2.0; active push 16 Dec 2026. [25][93]

**Size and memory.** Tauri’s official docs say a minimal Tauri app can be **less than 600 KB** because it uses the system webview; the independent Elanis benchmark builds empty apps at **~3 MB Windows, ~5 MB macOS arm64, ~4 MB Linux x64**; Pake reports Tauri installers typically under 10 MB. [26][92][86] Elanis’s release memory for the empty app is ~97 MB (macOS arm64), ~95 MB (Linux x64), ~313 MB (Windows x64) for main+children; Electron is ~368/595/282 MB on the same benchmark. These are empty-app CI numbers, not tinyBot with chat assets and `cua-driver`; use them for direction only. [92]

**Platforms.** Windows 10+, macOS 10.15+, Linux with WebKitGTK 4.1 (e.g. Ubuntu 22.04), iOS/iPadOS 9+ and Android 7+ (currently 8+) per README. The mobile targets are real (Tauri 2 mobile plugins/build docs), but tinyBot’s PRD lists native mobile clients as a non-goal; the phone story remains the PWA. [25][1][94]

**Security model.** Tauri’s security docs distinguish Rust core (trusted, full OS access) from webview content (untrusted, only IPC-exposed commands). Access is controlled by capabilities/permissions in `src-tauri/capabilities`; remote URLs do **not** get API access unless a capability explicitly lists `remote.urls` — “by default the API is only accessible to bundled code shipped with the Tauri App.” It supports CSP and an isolation pattern, does not create a localhost server (it uses a native webview protocol), and relies on the OS webview for browser-engine patching. Tauri says it undergoes security audits for major/minor releases. [27][29][74][28]

**Frontend hosting.** `build.frontendDist` can be a local asset directory (embedded into the binary) **or a remote URL** such as `https://site.com/app`; with a URL, no assets are embedded and the app loads that URL by default. `devUrl` is development-only. For tinyBot this means a Tauri shell can wrap the hosted PWA directly or embed a built copy for offline/versioned use. [75]

**Native Rust, node and sidecar.** The Tauri core process is Rust and can run the existing node logic directly: tokio/WSS client to the Hub, Ed25519 pairing keys, `settings.toml`, audit log, file/command executors and a child `cua-driver` process. Tauri also supports external binaries (“sidecars”) with target-triple naming if the node remains a separate binary; sidecar spawn requires shell-plugin permission, whereas spawning a child from Rust core code is ordinary Rust process management. [76][28]

**Updater, tray, menu.** Official `tauri-plugin-updater` supports desktop updates; **signature verification cannot be disabled** and requires a signing key pair; the docs mark the plugin `#[cfg(desktop)]`. System tray (`TrayIconBuilder`) and native window menus (`Menu`) are built-in APIs; menu docs note desktop-only menus and a Rust/JS API. [77][78][79]

**Fit with tinyBot.** Best overall: system webviews keep installers small; Rust core matches the planned node; remote URL hosting supports the Worker+PWA architecture without rebuilding the UI; capabilities let tinyBot give the webview **zero native permissions**, keeping computer control inaccessible to page JS; tray/menu/updater are already needed by v7. Caveats: OS webview differences (WebKitGTK on Linux, WKWebView on macOS/iOS, WebView2 on Windows) require real-device testing of the PWA; macOS TCC permissions for the bundled `cua-driver` and notarized sidecar/helper need validation; Tauri 3 alpha is not for production. [1][2][27][76]

## B.3 Wry + Tao directly

- **Versions:** Wry **0.58.2** (26 Nov 2026; MIT/Apache-2.0), Tao **0.38.0** (24 Nov 2026; Apache-2.0). Repos active; Wry 5.1k stars, Tao 2.25k stars. [31][32][95]
- **Engine/platforms:** Wry is a cross-platform WebView library using the system webview; its README lists Windows, macOS, iOS, Android and Linux (X11; Wayland via GTK build). Tao is the window/event-loop library supporting Windows, macOS, Linux, iOS, Android. [31][32]
- **What you get:** direct Rust control over `WebViewBuilder` (URL, IPC handler, custom protocol, navigation callbacks), event loop and windows. Tauri itself is built on these crates. [31][28]
- **What you do not get:** packaging/bundler, auto-updater, a tray/menu helper suite, capability ACL/CSP defaults, signing/notarisation workflow or plugin ecosystem. You implement IPC and security yourself; there is no Tauri-style permission boundary unless you build one. [31][32]
- **Fit:** good if tinyBot wants the smallest possible Rust binary/window layer and is willing to own packaging/updater/tray/security; otherwise Tauri already gives the same engine with the missing infrastructure. [25][28]

## B.4 Electrobun

- **What it is:** an MIT-licensed desktop app framework from Blackboard Technologies; latest stable npm **2.0.8** (1 Dec 2026), beta **2.0.9-beta.24** (9 Dec 2026); repo created Feb 2024, 13.1k stars, 142 open issues, pushed 15 Dec 2026. [33][80]
- **Engine:** system webviews by default (macOS WKWebView, Windows WebView2, Linux WebKitGTK 4.1); optional bundled CEF per view when consistency matters more than size. Default main-process runtime is **Bun**; an experimental JSC-based Cottontail is opt-in; the native platform layer is **Zig, Objective-C and C++**. [34][35]
- **Rust support:** Rust is a first-class **main-process runtime** option (`build.mainProcess: "rust"`, Cargo.toml / Rust 1.99.1 toolchain); docs say the same native core, windows, webviews, RPC, tray/menu and packaging work with Rust instead of Bun. That is closer to tinyBot’s Rust goal than Neutralino, although the framework core is not Rust. [81]
- **Packaging/updates:** Hutch produces self-extracting Zstandard-compressed bundles, update metadata and patches; updates can be served from static HTTPS storage (R2/S3/GitHub Releases/plain server), use BSdiff patches and transactional replacement/rollback. Docs state digest checks validate the payload but are **not a signature of release metadata**; serve over HTTPS and sign apps with platform code signing. [34][35]
- **Size/memory:** no official numeric bundle or memory figure found on the docs pages I read; the docs make qualitative claims (small self-extracting bundles, system webview). Treat size/memory as **[unverified]** and measure a template app before committing. [34][35]
- **Platforms/security:** macOS/Windows/Linux desktop only; no mobile. Process model isolates main process from isolated webviews with RPC/event bridges; page JS cannot reach privileged main APIs it was not given. No Tauri-style declarative capability/ACL system was documented; updates/security depend on HTTPS, code signing and the RPC surface you expose. [34][80]
- **Fit:** credible if tinyBot wants a Rust main process with system webviews and built-in static-host updates without Tauri’s plugin/ACL model. Risks: young 2.x line (many recent releases are betas), single-company/community governance, Bun/JS ecosystem by default, no security-audit/ACL story comparable to Tauri, and no published size/memory benchmark. [33][35][80]

## B.5 Neutralino

- **What it is:** a lightweight desktop framework with a **C++17 core** (CMake, websocketpp, httplib, Mbed TLS, webview/webview), JavaScript/HTML/CSS apps. README says it does not bundle Chromium and uses the OS webview library (e.g. GTK WebKit on Linux), runs a static web server and a WebSocket connection for native operations, and exposes a JS client library. [36][82][83]
- **Version/maturity:** stable **v6.11.0** (30 Nov 2026); repo created 2018, 8.7k stars, active. Core is MIT; the repo bundles third-party libraries under MIT/BSD/Apache/Boost/WTFPL (so GitHub reports NOASSERTION at repo level). [36][83][96]
- **Size:** release v6.11.0 platform binaries are about **2.91 MB** (Linux x64), **2.46 MB** (Windows x64), **2.84 MB** (macOS arm64), **2.37–3.12 MB** across the archive; Elanis’s empty app benchmark also reports ~2–3 MB. [84][92]
- **Memory:** no official figure; Elanis’s CI numbers for Neutralino (~515 MB Windows release, ~825 MB Linux release) are wildly out of line with the 2–3 MB bundle and with other system-webview frameworks, so I would not rely on them without re-measuring on target machines. **[unverified]** [92]
- **Platforms:** Linux/macOS/Windows plus web/browser and Chrome modes; no iOS/Android native target. [36][92]
- **Security:** native API is exposed over a WebSocket to a local static server bound to `127.0.0.1`; auth uses a generated token/connect token with one-time token security by default. Extensions are spawned processes that receive port/token info. v6.10 added `commandAllowList` and `filesystemScopes`, showing the model is allowlist/scopes on a broad JS API rather than Tauri-style capabilities. Remote content is not the intended model; the local server/WS surface and broad native API require careful review. [82][38][37]
- **Native Rust:** no embedded Rust API; Rust can be an extension (any language over extension IPC/child process), which means the node would be a sibling Rust process talking to the C++ shell rather than part of it. The JS client has an `updater` helper that fetches a manifest and writes `resources.neu`, then asks for a restart; it is not a signed native binary updater. [36][38][84]
- **Tray/menu:** `os.setTray` and `window.setMainMenu` exist in the C++ API/changelog. [83][97]
- **Fit:** lightest binary, but C++ core + local HTTP/WS + broad JS native API + Rust only as extension is the opposite of the planned single Rust node/GUI process. Not recommended unless bundle size dominates and the team accepts a C++ shell + Rust sidecar. [1][2][36]

## B.6 Dioxus desktop

- **What it is:** a Rust UI framework (RSX components/hooks, signals) that builds for web (WASM), desktop, mobile, server. Desktop uses **Wry + Tao** with the system webview; experimental WGPU/Blitz/Freya renderers also exist. [39][40]
- **Version/licence:** stable **0.7.12** (10 Dec 2026), 0.8.0-alpha.4 (27 Nov 2026); repo 40.2k stars, active; **MIT OR Apache-2.0**. [39][85][98]
- **Size/platforms:** README claims desktop/mobile apps **<5 MB** and portable desktop binaries **<3 MB**; supports macOS/Linux/Windows and iOS/Android, plus web. No official memory benchmark found. [39]
- **Native features:** `dioxus-desktop` depends on `wry`, `tao`, `muda` (menus), `tray-icon` and `global-hotkey`; as a Rust app it calls native APIs directly without IPC. No updater crate is present in `dioxus-desktop` and I found no built-in updater in its README/Cargo; plan to add one. [40]
- **Security:** Rust-native app with system webview; no Tauri-style capability/ACL layer found; if loading remote content, isolation/IPC is your responsibility. [40]
- **Fit:** **poor for tinyBot’s existing React PWA** — adopting Dioxus means rewriting the chat/sidebar UI in Rust/RSX rather than wrapping the web UI. Using only its Wry/Tao layer would effectively be using Wry/Tao directly (B.3). It is a good option only if Chen wants a native Rust UI rewrite, which is outside the stated request. [1][39][40]

## B.7 Pake (and other Rust-adjacent options)

- **Pake** is a CLI that turns a website into a desktop app using **Tauri v2** and the system webview. Latest npm `pake-cli` **3.22.0** (7 Dec 2026); repo 64.5k stars. README says installers are typically under 10 MB, supports macOS/Windows/Linux, shortcuts/immersive windows/drag-drop/style customisation. Its CLI is **GPL-3.0** with a Pake Output Exception stating apps built with Pake are yours to distribute; forking/modifying Pake itself remains GPL. It is a packaging tool, not a library for integrating the node; it does not include an updater dependency by default. [41][86][99]
- **Wails (Go)** is the closest non-Rust system-webview framework (Go backend, WebKit2GTK/WebView2/WKWebView); it is not Rust and would split the codebase across Go + Rust. [92] **[context only]**
- **Electron-alternatives that still bundle a browser** (CEF/WebKit bundles) do not meet the “lighter without Electron” goal. Native UI toolkits (egui, Slint, Freya) are not web-UI wrappers; they would require a Rust UI rewrite like Dioxus. [inference]

## B.8 Electron baseline and PWA install baseline

**Electron.** Latest npm stable **45.7.0** (9 Dec 2026), 46 beta; MIT; 124k stars. Electron bundles Chromium + Node.js; main process is Node, each window is a Chromium renderer with context isolation/sandbox defaults and security guidance to disable Node integration for remote content. Built-in `autoUpdater` supports macOS/Windows only (no built-in Linux), and Tray/Menu APIs exist. Empty-app size is **~268–374 MB** and release memory **~282–595 MB** in the independent benchmark. It is excluded by Chen’s preference, but remains the mature fallback. [87][88][89][90][92]

**PWA install.** The current architecture already ships a Workered PWA. A PWA needs HTTPS, a web app manifest and a service worker; desktop Chrome/Edge show an install prompt and create an app icon/window; iOS/iPadOS has **no browser install prompt** — users add it manually via Share → Add to Home Screen; macOS Safari does not support installability; Apple treats each home-screen install as isolated storage. There is no package, no tray/menu, no native Rust bridge, and no separate updater; web deploys update it, and the Rust node remains a separate desktop app. This is the zero-installer baseline for phones and for any desktop user who does not need an installer/tray integration. [91]

## B.9 Rust desktop shell vs the already-planned Rust desktop node

### What the node already is (v7 / PRD)

The design v7 node is already a **GUI Rust main process** on each computer: outbound WSS to the Hub on 443; pairing with an Ed25519 key pair, private key local; reads `settings.toml` on every call; tray controls four permission groups (Screen, Folders, Commands, Local agent CLI) all off by default; starts and watches the bundled private `cua-driver` daemon as a child process; runs allowed folders/commands/local CLIs; keeps audit logs; supports local Stop. It is a login item on macOS/Windows and a user unit on Linux. The PWA is the only user interface today. [1][2]

Chen’s request adds a **Rust shell that hosts the frontend web UI**. This is not a new kind of process in the architecture; it is a window/webview layer that can live inside the existing node GUI process or as a sibling.

### Option 1 — one process: Tauri v2 core = node + shell (recommended)

**Shape:** one signed binary (`tinyBot.app` / `tinyBot.exe` / AppImage/deb) whose Rust core runs the existing node tasks (tokio WSS to Hub, key management, `settings.toml`, audit, file/command executors, `cua-driver` child) and owns a Tauri window whose webview displays the tinyBot UI. Tray/menu/updater are Tauri APIs owned by the same core. The PWA stays the source of UI truth: either load the hosted Worker URL via `frontendDist: "https://…"`, or bundle the built PWA assets for offline/versioned UI.

**Why it is the cleanest fit:**

- Matches v7’s “one GUI main process per computer” and its tray/`cua-driver`/settings ownership; no new local server or IPC protocol to secure. [2]
- One installer, one code-signing/notarisation identity, one auto-updater, one tray, one login item, one audit log.
- Computer control stays in the Rust core; the webview receives **no Tauri commands and no remote capability** if it loads the hosted PWA, so an XSS in chat cannot reach `cua-driver`, files or commands. The webview only talks to the Worker/Hub over HTTPS/WSS exactly as the PWA does today; the node keeps its own outbound WSS to the Hub. [74][27]
- Tauri’s remote-URL support avoids duplicating the PWA build in the desktop binary (always current UI), while bundled assets remain an option if offline/versioned UI is required. [75]

**Conditions:**

- **Do not expose node functionality through Tauri IPC to the remote page.** No `remote.urls` capability, no shell/process/fs plugin permissions on that window. Local permission toggles (Screen/Folders/Commands/CLI) remain in the native tray/menu or a separate local-only window with its own tightly scoped capability. This preserves the PRD rule that only the desktop app changes local permissions and the PWA has no local switches. [1][2][74]
- **Process coupling:** a webview/rendering crash or an app update restarts the node connection; the node must reconnect and re-report tools as v7 already requires. If long-running computer actions must survive UI/app crashes, prefer Option 2 or isolate the node as a supervised sidecar/child.
- **macOS permissions:** `cua-driver` is a child of the signed/notarised app; verify TCC Accessibility/Screen Recording attribution and hardened-runtime/notarisation for the helper, and keep the private key in the app’s local keystore/Keychain-equivalent. **[verify in spike]** [1][2]
- **Remote vs bundled UI:** remote URL means no offline UI and depends on Worker availability; bundled UI means UI updates ship with the app (or service-worker caches). Test which fits tinyBot’s PWA service-worker/Worker deployment.

### Option 2 — sibling processes: shell + existing node binary

**Shape:** a Tauri (or Wry/Tao/Electrobun) shell binary hosts the web UI; the existing Rust node binary remains the computer-control process. They communicate over a local authenticated channel: Unix domain socket/named pipe with OS peer credentials, or loopback HTTP/WebSocket with a per-install random token stored in a user-only file. The shell owns tray/updater/permission UI and proxies permission changes to the node, or the node owns the tray and the shell is just a window.

**When to prefer it:** the node must run headless/independently (e.g., login item without opening a window), separate update cadences for shell and node, or crash isolation between webview UI and computer-control actions. **Costs:** two binaries to sign/notarise/update, two tray icons unless ownership is explicit, a new authenticated local IPC surface to secure, and duplicate lifecycle management. Given v7 already plans one GUI main process with tray and `cua-driver`, Option 2 adds complexity without a clear requirement today.

### Option 3 — keep PWA separate and talk to the node

This is the current architecture: phone/desktop browser or installed PWA talks to the Worker/Hub; the Rust node talks to the Hub; no desktop shell binary. It is the least work, works on iOS/Android via PWA install, and keeps a clean browser sandbox. It lacks a desktop window identity/tray-less install, a bundled desktop icon, and installer-managed updates. **Recommendation:** keep this for phones; add a Tauri shell on desktop only if Chen wants a packaged desktop app experience.

## B.10 Recommended answer to Chen’s question

**Yes — Tauri v2 is the lighter Rust-based way to package the existing web UI as a desktop app without Electron.** Use it as a **single Rust process combining the existing desktop node and the shell window**:

- Tauri v2 **2.13.1** (pin 2.x stable; ignore 3.0 alpha), system webviews, Rust core.
- Load the hosted PWA via `frontendDist` URL or bundle the PWA build; grant the webview zero native Tauri permissions; keep `settings.toml`, keys, audit, `cua-driver` and Hub WSS in the Rust core; keep local permission controls in tray/native UI.
- Use Tauri’s signed updater, tray and window menu; package `cua-driver` as a bundled helper/sidecar.
- Wry/Tao directly only if the team wants to own all framework concerns; Electrobun worth a spike only if Tauri’s ACL/plugin model is unwanted and a Rust-main-process, system-webview framework with built-in static updates is attractive; Neutralino/Dioxus/Pake are not recommended for this architecture (C++ shell/Rust rewrite/GPL packaging tool respectively).
- Keep the PWA install path as the mobile solution (and a desktop fallback if no installer is needed); PRD lists native mobile clients as a non-goal, so Tauri’s mobile targets are not needed now. [1][25][74][75][91]

---

## C. Risks and uncertainties

| Risk / uncertainty | Impact | Mitigation / status |
|---|---|---|
| Aria mobile gap: shadcn Aria Sheet is not swipeable; RAC Sheet not wired in | Mobile sheet work/uncertainty if Aria chosen | Import RAC Sheet 1.22.x or Base UI Drawer with `VirtualKeyboardProvider`; real iPhone Safari + home-screen PWA spike. [9][12][16] |
| Radix drawer maintenance: Vaul 1.1.2 (Dec 2024) is still latest | Long-term risk if Radix chosen | Test Vaul; be ready to swap to Base UI Drawer/RAC Sheet. [18][19] |
| Neither base handles chat composer keyboard inset/safe areas | Mobile UX risk in either choice | tinyBot-owned `visualViewport`, `env(safe-area-inset-*)`, `viewport-fit=cover`, focus/scroll tests; port/adapt ideas with attribution if needed. [20][10] |
| js-render prebuilt package is Radix + Vaul and uses bundled components | Dual stack / drift if used with Aria or for Card Studio | Custom tinyBot json-render catalog/registry over shell components; do not import `@json-render/shadcn` into an Aria shell. [71][72][73] |
| Per-bot tokens in portals | Overlays may lose bot colour scoping | Pass bot class/tokens to portal content or set at portal root; test Sheet/Drawer/Dialog opened from each bot. [12][14][17] |
| Contrast traps: hover darkening Mint Deep fails Ink 4.5:1; raw accents fail 3:1 focus ring on white | Accessibility failures | Use lighten/outline hover cues; darkened focus token on light, Ink/white offset ring on filled cards; automated contrast tests. [3][68] |
| Coding-agent accuracy unmeasured for Aria vs Radix | Wrong base-specific code | Use shadcn Skills/MCP; pin base; run a small prompt eval; prefer Radix if agent error rate is materially lower. [69][70] |
| Tauri OS webview differences / Linux WebKitGTK requirement | Rendering/input differences in PWA | Real-device/browser tests on WKWebView, WebView2, WebKitGTK 4.1; require Ubuntu 22.04-class Linux. [25] |
| Tauri remote URL + permissions | Remote page must not reach node APIs | No `remote.urls` capability; no shell/fs/process permissions; keep native APIs Rust-side/tray; CSP/navigation allowlist. [74][27] |
| Tauri updater key management | Cannot publish updates if private key lost; signatures mandatory | Store updater private key securely in CI; document recovery. [77] |
| macOS signing/notarisation with `cua-driver` helper and TCC | Screen/Accessibility permissions may attach differently to helper/app | Validate signed/notarised bundle + child TCC attribution early; keep helper inside app bundle. **[unverified]** [1][2] |
| Electrobun/Neutralino/Dioxus size, memory, security not independently verified | Unknowns if chosen | Build a template and measure; require security review; prefer Tauri’s audited/ACL model. [34][36][39] |
| Pake GPL-3.0 | Forking Pake could impose GPL | Use only via CLI under output exception or avoid for product; prefer Tauri directly. [41] |

## D. Open questions for Chen

1. **Base decision:** For the shell, is the priority (a) React Aria’s accessibility/mobile primitives (accepting ~1.5× JS on measured slices and the RAC Sheet/Base UI Drawer integration), or (b) Radix’s smaller bundle, larger agent corpus and primitive match with `@json-render/shadcn`? My input: Aria #1 with conditions; Radix #2 close behind; Base UI is shadcn’s default but outside this comparison.
2. **Mobile target:** Which oldest iPhone/iOS Safari version must work at full fidelity? This determines how much of the sheet/composer behaviour must be custom and what we test in the home-screen PWA.
3. **Desktop shell scope:** Should the Rust shell be added now, or is PWA install + existing Rust node enough until after first release? If added, should the desktop app load the hosted PWA live (always fresh, needs network) or bundle the PWA assets (offline, versioned with app)? [75]
4. **Process model:** Do you accept one Tauri core process = node + shell (one binary/tray/updater, webview has zero native IPC), or do you want the node to remain a separate headless/sibling process with authenticated local IPC?
5. **Platforms:** Confirm macOS + Windows first, Linux second? Linux requires WebKitGTK 4.1 and screen control is preview-only in the PRD; Windows needs a logged-in desktop session. [1][25]
6. **App size/memory budget:** Does a Tauri app of roughly 3–10 MB plus the bundled `cua-driver` and optional PWA assets fit the target? Is ~95–313 MB empty-app RSS acceptable? [26][92]
7. **Licences:** Confirm acceptance of Apache-2.0 notice obligations for React Aria (if Aria chosen) and MIT/Apache-2.0 for Tauri; avoid GPL Pake forks. [31][62][41]
8. **json-render registry ownership:** Confirm tinyBot builds its own catalog/registry over shell components rather than installing `@json-render/shadcn` (especially if Aria or Base UI is chosen). [71][72]

---

## Sources

All URLs consulted on 16 December 2026 unless noted. Registry values are point-in-time.

**Numbered sources used in the text**

1. `./inputs/PRD.md` — product requirements, desktop node, pairing, local permissions, model connections, visual requirements.
2. `./inputs/grok-bot-alternative-design-v7.html` — design v7: Cloudflare Worker/Hub/DO, desktop Rust node, bundled `cua-driver`, local settings, tray, WSS.
3. `./inputs/BOT-SESSIONS.md` — Card Studio fills/contrast, selected cards, sessions.
4. `./inputs/AGENTS-AND-MACHINES.md`; `CHAT-PIN-AND-MACHINE-NOTES.md`; `BOT-COMPUTER-ICONS.md`; `NAVIGATION-BOTS-AND-SESSIONS.md` — addenda and locked interactions.
5. shadcn changelog, “July 2026 — React Aria” (17 Jul 2026; first-class base, all eight styles) — https://ui.shadcn.com/docs/changelog/2026-07-react-aria
6. shadcn changelog, “July 2026 — Base UI as the Default” (2 Jul 2026; history Jan 2023 Radix, Base UI 1.6.0, default) — https://ui.shadcn.com/docs/changelog/2026-07-base-ui-default
7. shadcn changelog index and “Base UI Documentation” / `2026-01-base-ui` — https://ui.shadcn.com/docs/changelog ; https://ui.shadcn.com/docs/changelog/2026-01-base-ui
8. React Aria blog, “Scrolling is All You Need: Building a Swipeable Sheet” (8 Oct 2026) — https://react-aria.adobe.com/blog/sheet
9. React Aria Sheet documentation — https://react-aria.adobe.com/Sheet ; source MDX at https://github.com/adobe/react-spectrum/blob/main/packages/dev/s2-docs/pages/react-aria/Sheet.mdx
10. React Aria Sheet implementation (CSS scroll snap, snap points, iOS Safari positioning/deferred focus) — https://github.com/adobe/react-spectrum/blob/main/packages/react-aria-components/src/Sheet.tsx
11. React Aria Sheet PR #10674 (merged 2 Oct 2026) and `react-aria-components` 1.22.0 publish (8 Oct 2026) — https://github.com/adobe/react-spectrum/pull/10674 ; https://registry.npmjs.org/react-aria-components
12. shadcn served registry items (Aria): sheet, drawer, sidebar, message-scroller, message, bubble, attachment, marker, code-block, trace — https://ui.shadcn.com/r/styles/aria-nova/sheet.json ; https://ui.shadcn.com/r/styles/aria-nova/drawer.json ; sibling URLs under https://ui.shadcn.com/r/styles/aria-nova/
13. shadcn `main` branch Aria Sheet/Drawer and Radix Drawer source (same ModalOverlay+Dialog Sheet; Base UI Drawer) — https://github.com/shadcn-ui/ui/blob/main/apps/v4/registry/bases/aria/ui/sheet.tsx ; https://github.com/shadcn-ui/ui/blob/main/apps/v4/registry/bases/aria/ui/drawer.tsx ; https://github.com/shadcn-ui/ui/blob/main/apps/v4/registry/bases/radix/ui/drawer.tsx
14. shadcn served registry items (Base UI and Aria): drawer, sheet, chat parts — https://ui.shadcn.com/r/styles/base-nova/drawer.json ; https://ui.shadcn.com/r/styles/aria-nova/drawer.json ; https://ui.shadcn.com/r/styles/base-nova/sheet.json ; sibling URLs
15. Base UI release notes (1.6.0 VirtualKeyboardProvider, 1.9.0 Drawer fixes) — https://base-ui.com/react/overview/releases.md
16. Base UI Drawer documentation (swipe, snap points, VirtualKeyboardProvider, safe-area/iOS notes) — https://base-ui.com/react/components/drawer.md
17. shadcn served registry items (Radix): sheet, drawer, sidebar, message-scroller, message, bubble, attachment, marker — https://ui.shadcn.com/r/styles/radix-nova/sheet.json ; https://ui.shadcn.com/r/styles/radix-nova/drawer.json ; sibling URLs
18. Vaul repository and npm registry (1.1.2, latest 14 Dec 2024) — https://registry.npmjs.org/vaul ; https://github.com/emilkowalski/vaul
19. https://github.com/emilkowalski/vaul/blob/main/src/index.tsx
20. https://github.com/shadcn-ui/ui (round 5 grep: no safe-area/visualViewport/PWA handling in docs/registry)
21. https://ui.shadcn.com/r/index.json
22. https://ui.shadcn.com/docs/changelog/2026-10-ai-elements ; https://ui.shadcn.com/docs/ai-elements
23. https://ui.shadcn.com/docs/ai-elements/base/prompt-input.md ; .../aria/prompt-input.md ; .../radix/prompt-input.md
24. My esbuild 0.28.0 measurement of published registries on 16 Dec 2026 (method and versions in A.6; not an external source)
25. https://tauri.app/start/ (what is Tauri, <600 KB, security audits)
26. https://github.com/tauri-apps/tauri (README: platforms, WKWebView/WebView2/WebKitGTK, native protocol, updater)
27. https://tauri.app/concept/process-model/ ; https://tauri.app/security/
28. https://tauri.app/concept/architecture/
29. https://tauri.app/security/capabilities/ (remote API access, capabilities)
30. https://github.com/tauri-apps/tauri/releases ; https://registry.npmjs.org/@tauri-apps/cli ; https://crates.io/crates/tauri
31. https://github.com/tauri-apps/wry ; https://crates.io/crates/wry
32. https://github.com/tauri-apps/tao ; https://crates.io/crates/tao
33. https://github.com/blackboardsh/electrobun ; https://registry.npmjs.org/electrobun
34. https://docs.electrobun.dev/electrobun/guides/what-is-electrobun/ ; https://docs.electrobun.dev/electrobun/guides/architecture/overview/
35. https://docs.electrobun.dev/electrobun/guides/bundling-and-distribution/ ; https://docs.electrobun.dev/electrobun/guides/updates/
36. https://github.com/neutralinojs/neutralinojs (README, license list)
37. https://github.com/neutralinojs/neutralinojs/blob/main/auth/authbasic.cpp ; .../extensions_loader.cpp
38. https://github.com/neutralinojs/neutralino.js/blob/main/src/api/updater.ts
39. https://github.com/DioxusLabs/dioxus (README: platforms, <3–5 MB, native APIs)
40. https://github.com/DioxusLabs/dioxus/blob/main/packages/desktop/Cargo.toml
41. https://github.com/tw93/Pake ; https://github.com/tw93/Pake/blob/master/LICENSE ; README output exception
42. https://ui.shadcn.com/docs/theming
43. https://ui.shadcn.com/docs/components-json
44. https://ui.shadcn.com/docs/cli
45. https://ui.shadcn.com/docs/changelog/2026-03-luma
46. https://ui.shadcn.com/docs/changelog/2026-04-sera
47. https://ui.shadcn.com/docs/changelog/2026-05-rhea
48. https://ui.shadcn.com/docs/registry/registry-item-json
49. https://registry.npmjs.org/shadcn
50. https://registry.npmjs.org/@shadcn/react
51. https://api.github.com/repos/shadcn-ui/ui
52. https://base-ui.com/react/overview/releases.md
53. https://registry.npmjs.org/@base-ui/react
54. https://ui.shadcn.com/r/styles/radix-nova/message-scroller.json ; .../message.json ; .../bubble.json ; .../attachment.json ; .../marker.json (and aria/base siblings)
55. https://ui.shadcn.com/docs/ai-elements/base/chat.md
56. https://ui.shadcn.com/docs/changelog/2026-08-questionnaire
57. https://react-aria.adobe.com/quality ; React Aria `usePreventScroll` behavior as seen in `react-aria` shipped with `react-aria-components@1.23.0` (source inspection)
58. https://www.radix-ui.com/primitives/docs/components/dialog (Radix Dialog modal/focus/scroll behaviour)
59. https://registry.npmjs.org/vaul (1.1.2 latest, 14 Dec 2024)
60. https://www.radix-ui.com/primitives/docs/overview/accessibility
61. https://www.radix-ui.com/primitives/docs/overview/releases ; https://github.com/radix-ui/primitives
62. https://react-aria.adobe.com/quality
63. https://github.com/adobe/react-spectrum (README: accessibility, adaptive, international)
64. https://base-ui.com/react/overview/accessibility.md
65. https://api.github.com/repos/radix-ui/primitives ; https://api.github.com/repos/adobe/react-spectrum ; https://api.github.com/repos/mui/base-ui
66. https://registry.npmjs.org/radix-ui ; https://api.npmjs.org/downloads/point/last-week/radix-ui
67. https://registry.npmjs.org/react-aria-components ; https://api.npmjs.org/downloads/point/last-week/react-aria-components
68. https://ui.shadcn.com/docs/theming ; https://ui.shadcn.com/r/styles/aria-nova/bubble.json ; https://ui.shadcn.com/r/styles/radix-nova/bubble.json
69. https://ui.shadcn.com/docs/skills
70. https://ui.shadcn.com/llms.txt
71. https://json-render.dev/docs/api/shadcn
72. https://registry.npmjs.org/@json-render/shadcn
73. `./RESEARCH-META-AND-JSONRENDER.md` (round 4 custom catalog/registry analysis)
74. https://tauri.app/security/capabilities/ (remote API access off by default)
75. https://tauri.app/reference/config/ (frontendDist path or remote URL; devUrl)
76. https://tauri.app/develop/sidecar/
77. https://tauri.app/plugin/updater/ (signing mandatory, desktop)
78. https://tauri.app/learn/system-tray/
79. https://tauri.app/learn/window-menu/
80. https://api.github.com/repos/blackboardsh/electrobun ; https://github.com/blackboardsh/electrobun/releases
81. https://docs.electrobun.dev/electrobun/guides/native-main-process/
82. https://github.com/neutralinojs/neutralinojs/blob/main/server/neuserver.cpp ; https://github.com/neutralinojs/neutralinojs/blob/main/extensions_loader.cpp
83. https://github.com/neutralinojs/neutralinojs/blob/main/CHANGELOG.md ; https://github.com/neutralinojs/neutralinojs/blob/main/CMakeLists.txt
84. https://github.com/neutralinojs/neutralinojs/releases/tag/v6.11.0 ; https://github.com/neutralinojs/neutralinojs/releases/download/v6.11.0/neutralinojs-v6.11.0.zip
85. https://api.github.com/repos/DioxusLabs/dioxus/releases ; https://crates.io/crates/dioxus
86. https://github.com/tw93/Pake/blob/master/package.json ; https://github.com/tw93/Pake/blob/master/src-tauri/Cargo.toml
87. https://www.electronjs.org/docs/latest/tutorial/process-model
88. https://www.electronjs.org/docs/latest/tutorial/security
89. https://www.electronjs.org/docs/latest/api/auto-updater
90. https://registry.npmjs.org/electron ; https://github.com/electron/electron/releases
91. https://web.dev/learn/pwa/installation
92. https://github.com/Elanis/web-to-desktop-framework-comparison (README benchmarks, 16 Dec 2026)
93. https://github.com/tauri-apps/tauri/releases/tag/tauri-v2.13.1 ; https://crates.io/api/v1/crates/tauri/versions
94. https://tauri.app/develop/plugins/develop-mobile/ ; https://tauri.app/distribute/sign/ios/ ; https://tauri.app/distribute/sign/android/
95. https://github.com/tauri-apps/wry/blob/dev/README.md ; https://github.com/tauri-apps/tao/blob/dev/README.md
96. https://github.com/neutralinojs/neutralinojs/blob/main/LICENSE
97. https://github.com/neutralinojs/neutralinojs/blob/main/api/os/os.h ; .../api/window/window.h
98. https://github.com/DioxusLabs/dioxus/blob/main/Cargo.toml (MIT OR Apache-2.0)
99. https://github.com/tw93/Pake/releases

**Prior round reports consulted (context, not separately cited above):** `./RESEARCH-SHADCN-VS-ASTRYX.md` (round 5; also the source of the contrast derivations reused in A.8), `./OPUS-OPINION-SHADCN-ASTRYX.md`, `./RESEARCH-META-AND-JSONRENDER.md` and `./RESEARCH-HEROUI-ALTERNATIVES.md` (with their opinion files).


<div class="appendix"></div>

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


---

*Models: research by OpenCode 1.19.5 with `ollama-cloud/deepseek-v4.1-flash:1214`. Opinion by Claude Code 2.1.336 on Chen's MacBook Pro, model `claude-opus-5-5` (confirmed in the session init event and all 54 assistant replies). Write permission was refused at session end; the opinion text was recovered from the Write tool payload and saved unchanged.*
