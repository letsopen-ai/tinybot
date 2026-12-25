# tinybots documentation

Design, the clickable prototype, research, Phase 0 validation reports, and the decision record. Dates below use Asia/Shanghai.

## How to read this

Read the documents in this order. A later decision does not rewrite an earlier document.

1. **[Design v7](design/v7/design-v7.md)** (locked 10 December 2026) is the architecture. The file in this repository is a complete English translation. The Chinese source is not stored here. The translation does not change v7’s decisions.
2. **[Product requirements](design/prd.md)** carry the product through 15 December 2026, including the prototype.
3. **[Addendum, 16 December 2026](design/addendum-2026-12-16.md)** records Chen’s decisions since v7. Where a decision changes v7, the addendum takes precedence for that point only.
4. **[Phase 0 decisions](decisions/phase0-decisions.md)** (locked 18 December 2026) records the four decision groups adopted after the [Phase 0 validation reports](#validation-reports).

Research recommendations are not decisions unless a dated decision record adopts them. SkyDive v3 says Chen has made no decisions on its proposals; [Phase 0 decisions](decisions/phase0-decisions.md) later adopts only the v1 scope choice and keeps SkyDive v3 Phase 1 proposals staged for post-v1 and Live Mode in research.

## Decisions Chen has made

These come from design v7’s locked table and from the 16 December addendum. The addendum is the source for anything dated after 10 December.

### Still the locked v7 architecture

Confirmed again on 16 December at 20:28. See the [addendum](design/addendum-2026-12-16.md) and [v7 §§1 and 3](design/v7/design-v7.md).

- The agent loop stays in the cloud: a Cloudflare Worker, one Hub Durable Object, and one Bot Durable Object per bot running the TypeScript Pi harness.
- Rust stays on each computer: computer use, the tray, the Hub connection, pairing keys, the audit log, and `cua-driver`.
- On 16 December at 20:30 Chen chose **Tauri** as the desktop wrapper. At 20:31 he chose **one process** for Tauri and the Rust node.

### Where the addendum supersedes v7

The v7 text is left as it was locked. These points in the addendum win:

| Point | What v7 locked | What takes precedence |
| --- | --- | --- |
| Cloud model access | [v7 §8](design/v7/design-v7.md) requires a provider key in Workers Secrets for the cloud loop | [Three connections](prototype/notes/MODEL-CONNECTIONS.md), recorded in the [addendum](design/addendum-2026-12-16.md): Cloudflare AI Gateway, a ChatGPT legacy subscription token, and a custom OpenAI-compatible API. A direct provider key is optional. Local CLI delegation is unchanged |
| Shared screen work | [v7 §6.6](design/v7/design-v7.md) serialises screen use so one run occupies the screen | The [addendum](design/addendum-2026-12-16.md) replaces that blocking rule. Another bot may use the same computer at the same time. A mark reports who is working. It does not make the other bot wait |
| Which computer a chat uses | v7 can omit `machine` when only one machine is allowed, and a bot may set a default machine | The bot chooses for each task. A pin is a preference, not a lock. From 15 December the pin, theme colour, model and memory belong to the bot across its sessions. See the [addendum](design/addendum-2026-12-16.md) |
| One timeline per bot | [v7 L-timeline](design/v7/design-v7.md) locks one timeline per bot | On 15 December each bot can have several sessions. See [Bot sessions](prototype/notes/BOT-SESSIONS.md) and the [addendum](design/addendum-2026-12-16.md) |

### Phase 0 decisions (18 December 2026)

The owner authorized four locked decision groups in [Phase 0 decisions](decisions/phase0-decisions.md):

- **Interactive reply and control authority (Phase 1).** Approvals, Pause/Stop, Undo/Restore, blocked-send notices, task cards, and receipts render only from Bot DO and Hub DO events. The presentational-only `json-render` catalog is enforced in the Bot DO with prose fallback.
- **Desktop window, UI shell details, and platform order (Phase 2).** Tray-only Tauri v2 (`2.13.x`) single-process node with **Open tinybots** launching the owner’s live URL; direct Rust `cua-driver` host with hardened environment flags; React Aria `Sheet`; 4 icons + `+N`; macOS first, Windows second, Linux in preview.
- **Model connections and wire defaults (Phase 0 and Phase 1).** Allow `@cf/...` IDs; reserve the ChatGPT legacy token for OpenAI only; keep the 1 MiB pre-base64 and 1.6 MiB post-JSON screenshot caps; use static idle pings and trimmed tool-union schemas; harden the Codex CLI template and warn about its read-side scope.
- **SkyDive v3 scope for v1.** Ship v7, the addendum, and the Phase 0 locks first; stage SkyDive v3 Phase 1 proposals for immediate post-v1; keep Live Mode in research.

### Local permissions for v1 (19 December 2026)

After trying the Mac app, the owner chose [simple deny-list local permissions for v1](decisions/v1-local-permissions.md): everything the user has not explicitly forbidden is allowed. Files and Commands are separate switches on by default; folders bots can't open start with the credential paths as visible removable entries, and commands bots can't run start empty. tinybots' own data folder is always closed to the file tools. Screen, Codex and Claude keep their separate switches and off-by-default setting. A broken or missing `settings.toml` turns everything off, and an old-format file is backed up and converted once with a notice in the window. On macOS, first launch shows a Full Disk Access first step before pairing, with a persistent row at the top of the Files detail.

### Passkey-verified approvals (25 December 2026)

Every approval needs a passkey, checked by the Hub: each time, or once per 5 or 15 minutes on that device. Every change to passkeys needs a fresh check too, shows on every signed-in device and can be undone. [The decision record](decisions/passkey-approvals.md) has the protocol, the threat model and its limits.

### Other decisions in the addendum

- **Main model.** DeepSeek 4.1 Flash 1214, including interactive replies. The three connections stay.
- **Access.** Every bot can use every paired machine by default. Local rules live only in the desktop app on that computer; Files and Commands start on, while Screen, Codex and Claude start off.
- **Machine notes.** Bots with access can read and write notes on a computer. Each note names its author.
- **Where to pin.** Only that bot’s own computer list offers pinning.
- **Navigation.** The desktop sidebar lists bots and sessions, with one **Computers** entry at the bottom. Phones keep the bottom bar.
- **Computer icons.** One icon per accessible computer, sorted by that bot’s last use. An icon is active only while that bot is using the machine. One task may use several machines.
- **Selected card.** The selected bot’s card is filled with its theme colour.
- **Visual baseline.** Direction 3, “Card Studio”, chosen 10 December. Colours: Mint Deep `#17A673` (default), Apricot `#F6A35D`, Citron `#C0D956`, Honey `#E8BE47`. The wordmark is **tinybots**. The tagline is “Your agent. Your machine.” The logo is a flat 2D lowercase `b`.
- **UI, 16 December 20:30.** **shadcn/ui** on **React Aria** for the app shell. **Vercel `json-render`** for interactive content inside replies. This closes the comparisons with HeroUI, Thesys OpenUI, Meta Astryx and Radix.

## Recommendations, not decisions

Recommendations not adopted by the addendum or the [Phase 0 decisions](decisions/phase0-decisions.md) remain recommendations.

- **Adopted Phase 0 recommendations.** Opus round 6’s UI details (React Aria `Sheet`, Tauri v2 `2.13.x`, **Open tinybots** launching the live URL, direct Rust `cua-driver` hosting) and Opus’s authority rule and Bot DO reply validation are now decisions, recorded in [Phase 0 decisions](decisions/phase0-decisions.md). They are no longer open recommendations.
- **SkyDive research.** [v3](research/skydive/tinybot-skydive-research-v3.md) (17 December 2026) is the latest report. Its contents remain recommendations only except where [Phase 0 decisions §4](decisions/phase0-decisions.md#4-skydive-v3-scope-for-v1) locks the v1 scope: v7 plus addendum plus Phase 0 locks ship first, SkyDive v3 Phase 1 proposals are staged for immediate post-v1, and Live Mode stays in research. [v1](research/skydive/tinybot-skydive-research.md) and [v2](research/skydive/tinybot-skydive-research-v2.md) are earlier versions of that discussion.
- **UI library history.** Files under [research/ui-library/history/](research/ui-library/history/) and [research/skydive/history/](research/skydive/history/) are earlier working papers. The six `tinybot-*.md` reports are the final UI-library reports. Where Chen later chose a library, that choice is in the addendum above, not in the research paper.

## Open questions

[Open questions](decisions/open-questions.md) separates items resolved by [Phase 0 decisions](decisions/phase0-decisions.md) from the secondary items that remain genuinely open. Resolved items are listed only as cross-references, not as open questions.

## What is in this tree

```text
docs/
  README.md                          this index
  artifacts.md                       sandboxed HTML pages and diagrams in replies
  self-hosting.md                    complete self-host path from Cloudflare to a Mac
  deploy.md                          self-host deploy and device sign-in guide
  upgrade.md                         upgrade, export and rollback guide, pinned versions
  rehearsal.md                       local Worker + web + Rust node rehearsal script
  install-macos.md                   build, install, permissions and uninstall the macOS app
  install-windows.md                 build, install and uninstall the unsigned Windows preview
  install-linux.md                   build, install and uninstall the Linux preview package
  cua-driver-followup.md             daily cua-driver update check and dependency audits
  design/
    prd.md                           product requirements
    prd.pdf                          delivered rendering of the PRD
    addendum-2026-12-16.md           decisions since design v7
    addendum-2026-12-16.pdf          delivered rendering of the addendum
    v7/design-v7.md                  English translation of locked design v7
    v7/design-v7.pdf                 PDF of that translation
  prototype/
    app/                             open index.html in a browser; no build and no network
    screenshots/                     desktop and mobile captures
    notes/                           prototype change notes
  research/
    ui-library/                      six final reports, plus history/
    skydive/                         v3 is current; v1 and v2 are earlier
      history/                       discussion rounds
      sources/                       source snapshots used by the research
  decisions/
    phase0-decisions.md              locked decisions from the Phase 0 reports
    v1-local-permissions.md          simple v1 local permission model
    open-questions.md                 resolved cross-references and still-open items
  validation/
    g-pi-deepseek-report.md           Gate G-pi and DeepSeek three-route matrix
    g-cua-macos-report.md             Gate G-cua embedded cua-driver on macOS
    g-net-wss-report.md               Gate G-net outbound WSS and tool union
    g-agent-cli-report.md             Gate G-agent local CLI delegation
    desktop-platforms-report.md       Windows and Linux preview build, packaging and platform findings
```

The PRD and addendum PDFs are the delivered renderings. The Markdown next to them is the text in this repository, with links pointed at these files. A PDF of the English v7 translation is generated from `design/v7/design-v7.md`.

Open the prototype at [prototype/app/index.html](prototype/app/index.html). It runs in the current tab. Reload to reset it.

To deploy tinybots to your own Cloudflare account and sign in from your phone, follow [deploy.md](deploy.md).

For the complete path from an empty setup to a bot using your Mac, including costs, model connections, pairing, local permissions, routines, connectors, and troubleshooting, follow [self-hosting.md](self-hosting.md).

To upgrade the cloud Worker or the Mac app, export your data, understand rollback limits, and see the pinned versions, follow [upgrade.md](upgrade.md).

To build the macOS desktop app from source, install an ad-hoc build, grant Accessibility and Screen Recording, or uninstall it, follow [install-macos.md](install-macos.md).

To build the unsigned Windows installer (current user, no service) and run its self-check, follow [install-windows.md](install-windows.md).

To build and install the Linux preview package with its systemd user unit and SHA-256 checksum, follow [install-linux.md](install-linux.md).

The Windows and Linux preview findings, including what is still macOS-only and what the pinned cua-driver offers on each platform, are in [desktop-platforms-report.md](validation/desktop-platforms-report.md).

To run the cloud Worker, web app and real headless Rust node together on localhost before deploying, follow [rehearsal.md](rehearsal.md).

For the daily cua-driver update check, its local dry-run, and the dependency audit workflows, follow [cua-driver-followup.md](cua-driver-followup.md).

Third-party notices, including license identifiers and texts, are in [crates/tinybots-node/THIRD_PARTY_NOTICES.md](../crates/tinybots-node/THIRD_PARTY_NOTICES.md) for macOS, [crates/tinybots-node/packaging/windows/THIRD_PARTY_NOTICES.md](../crates/tinybots-node/packaging/windows/THIRD_PARTY_NOTICES.md) for Windows, [crates/tinybots-node/packaging/linux/THIRD_PARTY_NOTICES.md](../crates/tinybots-node/packaging/linux/THIRD_PARTY_NOTICES.md) for Linux, [packages/web/THIRD_PARTY_NOTICES.md](../packages/web/THIRD_PARTY_NOTICES.md) (also served by the web app at `/THIRD_PARTY_NOTICES.md`), and [packages/cloud/THIRD_PARTY_NOTICES.md](../packages/cloud/THIRD_PARTY_NOTICES.md). They are generated from `Cargo.lock`, `pnpm-lock.yaml`, the installed package metadata, and the committed license texts in [third-party-licenses/](../third-party-licenses/README.md) with `pnpm run notices`.

Run `pnpm run notices:check` to verify every bundled package has a full license text rather than only a pointer, every stored text still matches its package version, every MPL-2.0 package links to the exact source version, and every license is on the allowed list. It reads only the lockfiles, the store, and the committed notices, so it does not build Rust, read `node_modules`, or use the network. It also fails when a lockfile changed since the notices were generated.

The generated notices list conditional licenses under **License obligations**, including MPL-2.0, CC-BY-4.0, CDLA-Permissive-2.0, and the SIL Open Font License. Each entry says what distributing the apps requires.

### UI library reports

- [Open UI vs AG-UI](research/ui-library/tinybot-openui-vs-agui.md)
- [HeroUI and OpenUI](research/ui-library/tinybot-heroui-openui.md)
- [Alternatives to HeroUI](research/ui-library/tinybot-heroui-alternatives.md)
- [Meta Astryx, OpenUI vs json-render, AG-UI vs json-render](research/ui-library/tinybot-meta-jsonrender.md)
- [shadcn vs Astryx](research/ui-library/tinybot-shadcn-vs-astryx.md)
- [Radix vs Aria, and Rust desktop shells](research/ui-library/tinybot-radix-aria-rust-shell.md)

### SkyDive

- [v3, latest](research/skydive/tinybot-skydive-research-v3.md)
- [v2, earlier](research/skydive/tinybot-skydive-research-v2.md)
- [v1, earlier](research/skydive/tinybot-skydive-research.md)

## Validation reports

- [G-pi and DeepSeek 4.1 Flash 1214](validation/g-pi-deepseek-report.md) — package audit, Gate `G-pi` real-`workerd` results, and the three-route benchmark harness.
- [G-cua embedded cua-driver on macOS](validation/g-cua-macos-report.md) — direct Rust host, hardened environment, and macOS packaging findings.
- [G-net outbound WSS and tool union](validation/g-net-wss-report.md) — WebSocket ceiling, DO Hibernation heartbeats, proxying, and two-machine schema measurements.
- [G-agent local CLI delegation](validation/g-agent-cli-report.md) — `codex exec` and `claude -p` templates, confinement results, and subscription terms notes.

## Left out of this repository

- Design versions v1 through v6. v7 is the locked design.
- The Chinese design v7 HTML. It was the source for the English translation only.
- Brand-kit files, including the design-style note cited by the addendum.
- Agent logs.
- Briefs and task files cited by the addendum. The addendum names them and points at [Sources left out](design/addendum-2026-12-16.md#sources-left-out).
- The prototype zip. The runnable source is under `prototype/app/`.
- The workstream-memory summary cited by the addendum.

Older research papers mention an `inputs/` folder and, in a few places, a local scratch directory used for bundle measurements. Those paths record what the papers read. They are not paths on the machine that prepared this commit.
