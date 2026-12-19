# tinyBot

**Your agent. Your machine.**

Product requirements · Design v7 with product decisions through 15 December 2026

## Product promise

tinyBot is an open-source personal agent. Ask for help in one conversation, see which computer is acting, and step in at any time. Choose a cloud model connection for each bot. The project charges no subscription. The owner pays for infrastructure, a domain and any model usage or plans.

### Changes from v7

Chen’s [model connections decision](../prototype/notes/MODEL-CONNECTIONS.md) supersedes §8 only for the cloud loop. A provider key in Workers Secrets is no longer a setup requirement. The locked v7 design and local CLI delegation remain unchanged.

Chen Nie’s [agents and machines addendum](../prototype/notes/AGENTS-AND-MACHINES.md) of 13 December 2026 clarifies the default for v7’s existing many-to-many relationship. Every agent can use every paired machine by default. The three cloud model connections remain unchanged.

Chen’s [chat pin and machine notes decision](../prototype/notes/CHAT-PIN-AND-MACHINE-NOTES.md) replaces remembered computer targets and v7’s blocking screen serialization between agents. Each agent chooses per task. Users can pin a preferred computer for a bot, see everyone working on a machine and inspect notes shared by its allowed agents.

Chen’s [navigation decision](../prototype/notes/NAVIGATION-BOTS-AND-SESSIONS.md) puts bots and their sessions first in the desktop sidebar. A single **Computers** entry sits at the bottom. The bottom tab bar stays on phones. Owners can inspect access from either a bot or a computer.

Chen’s [bot computer icon, pin and sidebar colour decision](../prototype/notes/BOT-COMPUTER-ICONS.md) of 14 December 2026 replaces the full-width computer row with one icon per accessible computer, capped at four with a **+N** control. Each bot sorts its own icons by its own last use. An icon shows active work for that bot only, and one task may use several machines. Pins move into the bot’s own computer list, and each sidebar bot shows its own theme colour.

Chen’s [selected cards and sessions decision](../prototype/notes/BOT-SESSIONS.md) of 15 December 2026 fills the selected bot’s card with its theme colour. Each bot can have multiple sessions. Owners can expand a card to resume an earlier chat.

### Who uses it

- **A traveller on a phone** wants to check in from a signed-in browser at home, see the selected seat and stop before the next step.
- **A creator with several computers** wants to share a project folder on one machine while keeping screen control off on another.
- **A self-hosting owner** wants to choose how each bot accesses a model, control access and inspect what each bot remembers.

### Goals

Make a first task as approachable as messaging a personal assistant. Show the computer, action and progress together. Make memory reversible and keep each computer’s owner in control of access.

## Scope and boundaries

### Clickable prototype

Open [`docs/prototype/app/index.html`](../prototype/app/index.html) directly. The demo starts after login with two bots, five sessions, six paired computers and three simulated cloud connections. Try **Check me in** or type a request. Session switching, chat, progress, memory, model selection, pairing, approval and themes run in the current tab. No credentials or network access are needed. Reload to reset. Restricted examples reduce the list to the original two computers.

### Full product

Ship a responsive web app with bot sessions, routines, Computers and Settings. Integrate deployment, device login, durable conversations, approvals, remote HTTP MCP tools, routines, usage and budget tracking, export, desktop installers and local audit logs.

### Non-goals

Exclude a project-hosted service, project telemetry, cloud shell, remote editing of local tool permissions, remote desktop stream, direct computer links, native mobile clients and push notifications. The prototype cannot operate a computer, access files, charge an account or complete a booking.

## How a request travels

1. **Worker and PWA.** The owner deploys to their own Cloudflare account and domain. The Worker handles device login and serves the progressive web app for chat, connections and settings.
2. **Hub.** One Durable Object holds shared memory, the machine registry, machine notes and tool reports. It manages node connections and approvals. Its tool broker is the sole dispatcher.
3. **Bot.** Each bot has one Durable Object and Pi agent loop. Keep a separate conversation history for each session. Before a turn, check the bot’s selected cloud connection. The loop uses that connection for chat and dispatch. Tool calls go through the Hub, including calls to a local agent CLI.
4. **Desktop.** The tinyBot app on each computer opens an outbound secure WebSocket to the Hub over port 443. It checks local access, runs permitted work and returns the result through the Hub.

The Hub can call remote HTTP MCP services directly. Computers cannot contact each other. Cross-computer work passes through the bot’s context and both local permission checks.

## Chat and computer control

### Agents and machines

An agent (bot) may use any number of paired computers, and a computer may serve any number of agents. No assignment step is required.

- **New computer.** Every existing agent gets access on approval unless the owner unchecks it.
- **New agent.** By default it can use every already paired computer. In v7, `machines.bots = NULL` means all current and future agents. An explicit list contains only the IDs the owner allowed. Preserve that list when creating an agent. The owner can add the new agent later.
- **Optional restrictions.** In a computer’s details, choose **Manage agent access** to remove or restore one agent’s access to that computer. Other computers keep their own settings. An empty list allows no agents and keeps the computer paired.
- **Local tools.** Agent access enables no tools on its own. Files and Commands start on, while Screen, Codex and Claude start off. The local rules can change only in the tinyBot desktop app on that computer.

### Computer icons and choice

Each bot card in the desktop sidebar and the mobile **Bots and sessions** sheet shows one icon per computer that bot can access. Use a laptop glyph for macOS and a screen glyph otherwise. Give each icon an accessible name with the computer and bot names. Show at most four icons in the bot’s own recency order, newest use first, with never-used computers after used ones. When more computers are accessible, show a **+N** control that opens **Computers for &lt;bot&gt;**. Selecting an icon opens that computer’s details. A restricted bot never shows an icon for a computer it cannot access.

Every bot starts with no computer selected or pinned. The agent chooses an allowed computer for each desktop task based on the request, assets, connectivity and required tools. Send its short name with the tool call. The agent can use different machines across tasks. If it cannot tell which machine is needed, ask the user. Never use list order or a previous task as a default.

An icon is active only while that bot is using the computer. Working and paused both count. Another bot using the same computer does not activate this bot’s icon. One bot may use several computers for one task, so several icons can be active together. The task card names every machine in use.

### Bot pins

**Pin** exists only in the bot’s own computer list, **Computers for &lt;bot&gt;**, whether opened from the chat header, a computer icon, the **+N** control or the session. A machine detail page never offers pinning and contains only the machine. The account-wide **Computers** list has no pin controls.

The control says **Pin** or **Pinned**, and a pinned control has the accessible name **Unpin &lt;computer&gt; for &lt;bot&gt;**. The bot’s list shows a status such as **Pinned for Sunny: MacBook Pro**. Pinning another replaces the pin; unpinning returns to free choice. The chat header may show the pinned computer as status and opens the bot’s list.

A pin applies across all sessions of that bot. A pin gives a suitable machine priority, and the bot may still use another allowed machine when needed. Show where the task actually runs. A pin change neither moves active work nor changes access. Only allowed machines can be pinned. Access removal clears affected pins and explains why. Offline machines stay pinned. If the request needs a specific offline computer, explain that and run nothing.

### Usage marks

List each working or paused agent on the computer, separately from the bot’s pin. Sunny and Pip may use the same machine simultaneously, including for screen work. Never reject or queue work because another agent is using the machine. Pause keeps the mark and keeps that bot’s computer icon active. Resume updates it. Stop and completion remove only the ending agent’s mark.

### Machine notes

Open a computer’s details and choose **Machine notes**. Store each note by machine and authoring agent. Show the author with every entry. Check machine access on every read and write. Allowed agents can add their own notes and read all authors’ notes there. Excluded agents can do neither. Keep notes out of bot Memory. The demo labels examples, such as a signed-in app or a project folder, and accepts short notes as the current bot without syncing.

### Example journey

1. Sunny shows tomorrow’s San Francisco to Tokyo flight. Choose **Check me in** to send the sample request with a preference for window seats on evening flights.
2. Sunny chooses MacBook Pro for its signed-in Safari session and enabled Screen tool. The activity panel and the Mac’s card in Computers show **Sunny is working**. Chat shows Sunny’s reply and an inline memory receipt. The chat remains unpinned.
3. The activity panel names the computer and app, shows **Checking in** at **2/3**, and identifies seat 14A. Pause and Stop remain available.
4. On completion, show the outcome in chat and remove Sunny’s mark. If Pip is still working, Pip’s mark remains. A stopped run must never display a later success message.

## Pair a computer

1. Choose **Computers → Add computer**. The PWA displays a single-use code valid for ten minutes. The Hub stores its hash.
2. Enter the code in the new computer’s tinyBot tray. The node creates a key pair, keeps its private key locally and registers its public key, platform and hostname. The demo uses **Simulate code entry**.
3. In Computers, confirm the pending computer’s unique short name. Names start with a lowercase letter and use up to 16 lowercase letters, digits or hyphens. **Allowed agents** starts with every agent checked. Uncheck an agent to restrict its access. Unchecking everyone pairs the computer with no agent access until the owner allows one.
4. Approve once. Every allowed agent immediately sees the new computer, including agents whose chats are closed. It appears online with Files and Commands on and Screen, Codex and Claude off. Change the rules only in the desktop app on that computer.

Pairing persists until revoked. In v7, local unpairing removes the private key. Removing a computer in the PWA revokes its public key and connection. Other machines keep working.

## Local permissions

Each node reads its own `settings.toml` on every call. Everything the user has not explicitly forbidden is allowed. Missing, broken or disappearing settings close all access with a clear message. The window controls four groups: Files and Commands start on, Screen, Codex and Claude start off.

- **Screen.** tinyBot starts its bundled private cua-driver process for screenshots, clicks and typing. There are no per-app rules. On macOS grant Accessibility and Screen Recording to tinyBot.
- **Full Disk Access (macOS).** tinyBot is not sandboxed; bots can open everything on the Mac except blocked folders. Without Full Disk Access, macOS blocks bots from some folders, such as Desktop, Documents and Mail. On first launch before pairing, a short three-step first step explains why tinyBot wants it, opens System Settings → Privacy & Security → Full Disk Access, explains how to switch on tinyBot or add it with `+` if it is not listed, has a quieter "Not now" option, and shows Reopen tinyBot only after System Settings was opened from there and access is still missing. tinyBot rechecks when the window comes to the front and continues by itself once granted. A Full Disk Access row with its state sits at the top of the Files card, including for already paired computers; without it the app still works and a file refused by macOS names Full Disk Access to the bot and the user.
- **Files.** Open any absolute path or `~/` path unless it is inside a folder on the user's denied list, checked after resolving symlinks, `..`, letter case and not-yet-existing targets. Listing a parent is allowed; a denied child appears by name but cannot be opened. Denied folders start with the credential paths as visible removable entries. tinyBot's own data folder, which holds its key and settings, is always refused by the file tools. Limit transfers to 1 MiB; no file deletion tool.
- **Commands.** Run any command found on PATH or an absolute path, without a shell, with an optional working folder that defaults to home and may be any non-denied folder. The denied command list starts empty. Match the name given, its file name and its resolved target; refuse arguments that are paths inside denied folders, and refused command words or denied folder paths inside shell/`env`-style wrappers. Explain plainly that a program a bot runs can still reach a denied folder or start a denied command by itself, so the lists prevent ordinary use and are not a lock.
- **Codex and Claude.** Separate switches, off by default. Each needs an available, signed-in CLI and may work in any folder that is not denied, keeping its own sandbox and local timeouts.

A fresh install writes `settings.toml` with these defaults. An old-format file is backed up beside the new one and converted once: Screen, Codex, Claude, limits and timeouts are kept, the old folder and command lists are dropped, and Files and Commands are turned on. The window shows a one-time notice. Only the local window or a hand edit changes rules; nothing from the Hub can.

Windows needs a logged-in desktop. Linux screen control is preview-only and depends on platform validation.

## What the cloud can see

The node reports tools on connection, reconnection and capability changes. The Hub caches that list. The computer cards and the local permissions report derive their summaries from it. The PWA exposes no local permission switches, denied folder paths or denied command lists.

### Approval and access

Remote connectors start off and tools normally ask for approval. Approved computer tools default to Allow. The owner can restrict bots or require Ask for a bot and machine pair. Cloud approval can only narrow local access. A stale report cannot override a local refusal.

### Data handling

The owner’s Cloudflare account holds chats, memory, machine notes and registry data. Task content, including screenshots, files and tool output, can reach the chosen gateway, model service or custom endpoint and other computers involved in a task. V7 defaults to deleting topics containing screenshots after seven days. Node keys, local rules, audit logs and CLI credentials stay on their computer. The project receives no telemetry.

## Pause, stop and recovery

### In chat

**Pause** holds the demo at the current step. **Resume** continues with the remaining time. **Stop** cancels the run, clears its controls and leaves a receipt. Completed effects may remain. When a call was already running, the bot is told the user stopped it while it was running, that it may have partly finished, and to check before repeating it. V7 cancellation of an in-flight desktop action is best effort.

### At the computer

The tray names active bots and records recent actions. Local Stop aborts work on this machine, ends child processes and leaves the node paused. Calls stopped while running appear as `stopped` and may have partly finished; calls refused while paused appear as `paused` and were not run. Only someone at that computer can resume it. Chat controls cannot clear this pause.

### When work cannot proceed

Show last seen for a required offline computer. Fail immediately without queuing or silently moving work. Skip an offline routine step. If a connection drops mid-action, mark the outcome unknown and avoid repeating a possible side effect.

## Automatic memory

Memory starts on for each bot. The model may save a stable preference, fact or convention during a turn. Store one sentence of up to 300 characters, normally scoped to that bot. Global memories apply to all bots.

### Save and undo

After a save, show **Remembered** with the text and **Undo**. Undo removes it from active memory while preserving the chat. Offer **Restore**. In Settings → Memory, list the scope, show the source message, allow edits and deletion, and provide a per-bot automatic memory switch.

### V7 storage rules

The Hub filters secrets and identifiers, deduplicates entries and limits each scope to 200. Exclude one-off task details. Save third-party tool content only on explicit request. Store in Hub SQLite, include relevant global and bot entries at run start within roughly 4,000 tokens, and purge soft deletions after 30 days. The demo uses sample phrase matching and temporary state.

## Model and subscription

### Cloud connection

The first release offers exactly three connections in **Settings → Model**. Configure connections in the owner’s Cloudflare account and choose one per bot. A tick marks the choice for subsequent runs. Never switch automatically.

1. **Cloudflare AI Gateway.** Pick a gateway ID and a `provider/model` ID. One gateway can reach several providers. The same-account Worker calls `env.AI.run(model, input, { gateway: { id } })` without a separate Cloudflare API token. The binding uses only provider keys stored in the gateway under the `default` alias. Without a matching key, Unified Billing uses Cloudflare credits at provider token prices. Credit purchases carry a 5% fee. No key entry in tinyBot.
2. **ChatGPT (legacy token).** **Connect ChatGPT** signs the user in directly with OpenAI. The app stores subscription OAuth tokens encrypted at rest in the user’s Cloudflare account. Calls to the ChatGPT Codex backend use the Responses API and count against the ChatGPT plan. This unofficial connection can change or disappear at any time. OpenAI’s supported Sign in with ChatGPT route for locally hosted open-source apps requires local, user-controlled token storage. The Worker stores tokens remotely, outside that route. Refresh tokens as needed. On refresh failure, mark the connection expired and require reconnection.
3. **Custom OpenAI-compatible API.** Set an HTTPS base URL, API key and model ID. The Worker sends Chat Completions or Responses-style requests to OpenAI, OpenRouter, a self-run proxy or a tunnel to a local server. Only this option takes a user-entered key in tinyBot. Store it in Workers Secrets. Show **Key stored**, **Replace** and **Remove**. The endpoint URL and model ID are ordinary settings.

The custom endpoint must be reachable from Workers. Localhost and private LAN addresses need a public proxy or tunnel. Authenticate it because it exposes the server publicly. Choose an operator you trust with task content and screenshots. The operator bills for tokens. Tool calling and vision depend on the endpoint and model.

### Failure and privacy

If nothing is configured, explain how to connect in **Settings → Model**. If the selected connection is missing or expired, the endpoint is unreachable or the key is rejected, identify the problem and offer recovery. Keep the draft. Start no run, save no memory and dispatch no tool. Require an explicit resend.

Never display saved keys or tokens or include them in logs, chat, memory or error details. The demo shows **Demo only · no real credentials** and uses fixed examples and status changes. It has no credential fields or live sign-in.

### Local delegation

To use an existing subscription, choose an available delegate in Model. In the demo, turn on **Delegate to Codex** and send a project request. The agent chooses an allowed online computer with CLI access and a writable folder. The activity panel names the CLI and computer.

The cloud loop still needs one of the three connections. The desktop node runs Codex or Claude with the CLI’s own sign-in and quota. CLI credentials stay on that computer. If the computer is offline or the tool is missing, explain what is needed. Provider terms and sandbox behavior require validation before release.

## Screens and navigation

### Desktop

Above 800 px, show the [sidebar](../prototype/app/index.html#sidebar) alongside the chat. Group sessions under their bot. Let the bot list scroll independently and keep one **Computers** entry at the bottom. Below each bot’s sessions, show its compact computer icon row, capped at four with **+N** for overflow. The chat footer contains the composer alone.

Open **Settings** in the header for **Model** and **Memory**. Show the active bot’s cloud connection in Settings and all three statuses in Model. Keep **Use a subscription** separate for local CLI delegation. Settings also links to **Computers** and **Theme**.

### Mobile

At 800 px and below, hide the sidebar. Keep **Chat**, **Computers**, **Model** and **Memory** in the bottom bar. Tap the bot in the header to open [Bots and sessions](../prototype/app/index.html#bots). Use a bottom sheet for the picker and settings on phones and a dialog on desktop. Keep usage marks in the activity panel and task controls side by side.

### Session behavior

Sunny has **Tokyo flight** (open by default), **Hotel in Kyoto** and **Passport renewal**. Pip has **Project notes** and **Weekly report**. Use the same cards in both layouts.

- Collapsed cards show one row each. Show the open session on the selected bot and the most recently opened session on every other bot.
- For multiple sessions, show a button with a chevron and the remaining count, such as **2 more sessions** or **1 more session**. Give it `aria-expanded` and a name such as **Show all sessions for Sunny**. A single session needs no button.
- [Expand a card](../prototype/app/index.html#bot-sessions) to show every session, most recently opened first. **Show fewer** restores one row. Neither action changes the selection. Remember expansion per bot until reload.
- Choosing a session selects its bot, moves the session to the top, restores its chat and draft, and closes the mobile sheet. Keep blocked drafts and notices with their session. Keep the header and composer in place as history scrolls.
- Theme, model, memory ownership, automatic memory, pin and computer order belong to the bot. The header identifies the bot and its computer preference. Show a running or paused task across that bot’s sessions, identify its source when viewing another session and disable repeat submissions. Deliver the result or stop receipt to the originating session.

**Settings → Theme** immediately updates the selected card fill, stamp and chat accent. Other bots keep their own colours. Retain the choice across sessions until reload.

### Computers and bot access

- **All paired computers.** Open [Computers](../prototype/app/index.html#computers) from the sidebar footer or the mobile bar. Each card shows who has access, online or last-seen status, platform, reported tools and usage marks. List current names with **All bots (default)** for unrestricted computers, only the allowed names for restricted computers and **No bots have access** for an empty list. Keep **Add computer** here. Do not show pin controls in this account-wide list.
- **One bot’s computers.** A computer icon resumes the bot’s last open session and opens the machine detail. **+N** resumes the same session and lists all accessible computers in the bot’s own recency order. The chat header’s computer control opens the same list for the current bot. Include allowed offline machines and those without tools. Show an explanation when the list is empty. **All computers** always opens the full list. Show **Pin**, **Pinned** and **Unpin** only here.
- **Computer details.** Either list opens the same detail. Keep **Manage agent access** separate from the read-only local tool report. Show **Machine notes** only when the current bot has access. Do not show a pin control or pin wording on a machine detail page. Opening details never sets a pin.

## Visual requirements

Use Direction 3, Card Studio. Place rounded bot cards with subordinate session rows to the left of the desktop chat sheet. Keep the active task and large step count prominent in chat. Use flat surfaces, pill actions and Plus Jakarta Sans.

### Identity

Draw a flat lowercase **b** with a round ink stroke, paper ring and circular accent core. Pair lighter grey “tiny” with bold “Bot”. Use “Your agent. Your machine.” No dimensional marks or campaign objects in product controls.

### Colour

- **Mint Deep** `#17A673` is the default accent. The other stamps are **Apricot** `#F6A35D`, **Citron** `#C0D956` and **Honey** `#E8BE47`.
- **Ink** `#1D2228` anchors agent replies and the activity panel.
- **Paper** `#FFFFFF` and **Frost** `#F3F5F7` separate the chat canvas and user bubbles.
- **Tiny Grey** `#6E7781` supports secondary text.

The chat, logo and itinerary illustration follow the active bot. In the sidebar and mobile picker, fill the entire selected card with that bot’s accent. Other cards stay white with their own accent stamps. Sunny starts in Apricot and [Pip in Mint Deep](../prototype/app/index.html#selected-pip). Exclude pink, blue and Cash Green.

Use Ink for text and glyphs on all four fills. [Contrast measurements](../prototype/notes/BOT-SESSIONS.md#selected-card-and-contrast) give Ink 5.14:1 on Mint Deep compared with 3.12:1 for white. The other three fills exceed 7:1 with Ink. Aim for at least 4.5:1 for text and 3:1 for icons. Give the stamp and idle computer icons light tiles, **+N** a dashed ink border, and working and paused icons an ink outline and a dot with a white ring. Mark the open session with a white row, heavier title, check and `aria-current="true"`.

## Prototype acceptance

### Navigation

1. At 1440 × 900, open the [sidebar](../prototype/app/index.html#sidebar). Verify Sunny’s entire card is Apricot with **Tokyo flight** checked. Pip’s white card shows its Mint Deep stamp and **Project notes**. Check the counts, the different four-icon orders with **+2**, one **Computers** footer and no desktop tab bar.
2. At 390 × 844, confirm four bottom tabs, no sidebar and no horizontal scrolling. Open **Bots and sessions** from the header and verify the same card states. Choose **Project notes** and check the sheet closes. Reopen it to verify Pip’s Mint Deep fill and Sunny’s white card.
3. Open [Computers with restricted access](../prototype/app/index.html#computers/restricted). Check **All bots (default) · Sunny, Pip** on the Mac and **Restricted to Pip** on Studio PC. Close the list. Use Sunny’s computer icons and verify only the Mac appears with no Studio PC icon. Open Pip’s icons and verify both computers appear. Open Studio PC and verify its detail has no pin control. Neither bot gains a pin.
4. Remove the last bot from Studio PC. Confirm **No bots have access** in Computers. Remove Sunny’s Mac access as well. Verify Sunny’s icon row becomes empty and **All computers** still opens both machines. Restore all bots on both computers and verify both icon rows update.
5. Reach Model and Memory from header Settings for each bot on desktop. On mobile, also open both from the bottom bar.

### Session acceptance

1. Open [Sunny expanded](../prototype/app/index.html#bot-sessions) on both layouts. Confirm all three titles in order, one check, and the phone sheet already open. Toggle **Show fewer** and **2 more sessions** by keyboard. Verify focus stays on the control, its accessible name and `aria-expanded` change, and the chat stays open. Expand Pip without selecting it. Verify a one-session fixture omits the control.
2. Type a draft in **Tokyo flight**. Select **Hotel in Kyoto**, send “Hello” and type a different draft. Collapse Sunny and switch to **Weekly report**. Verify Sunny still lists **Hotel in Kyoto**. Return to both Sunny sessions and verify independent drafts and messages. Confirm only Tokyo shows the itinerary. Reload [the sidebar](../prototype/app/index.html#sidebar) to reset.
3. Open [Pip selected](../prototype/app/index.html#selected-pip). Check both cards are collapsed, only **Project notes** is checked and the phone sheet is open. Change Pip’s model, memory setting and pin. Verify **Weekly report** shares those choices while Sunny retains its own.
4. Start a task in **Tokyo flight**. Switch to **Passport renewal** and verify progress names the source session. Pause, switch back, resume and stop from another Sunny session. Verify the receipt appears only in **Tokyo flight**. Repeat through completion and check the result arrives there too.

### Conversation and activity

1. Open the file locally. Verify Sunny’s flight and the **Check me in** action on both layouts.
2. Verify both bots start unpinned. Open and close the Mac card. Confirm the header still says **Sunny chooses**. Ask “Open the folder on that computer.” Expect a clarification and no run.
3. Send “Check me in. I prefer window seats on evening flights.” Observe Sunny choosing the Mac, the memory receipt, **Sunny is working** and step 2/3.
4. Pause past the expected completion time. Verify progress holds. Resume, then Stop. Confirm a stopped receipt, an enabled composer and no later completion for that run.
5. Start a fresh check-in and let it finish. Confirm the result names seat 14A and the computer leaves its working state.
6. Open [Computer icons](../prototype/app/index.html#computer-icons). Verify each bot card shows separate computer icons, not a bar. Each bot shows four icons and **+2**, with a different order for each bot. Verify the macOS icon is a laptop and the Windows icon is a screen. Select an icon and confirm its computer detail opens.
7. Open [More than one machine](../prototype/app/index.html#multi-machine). Confirm Sunny’s MacBook Pro and Home PC icons are active together and the task card names both machines. Pause the task and confirm both icons stay active with the paused state.

### Settings acceptance

1. Undo a remembered preference. In Settings, verify its removed state, restore it, inspect the source and edit it. Turn automatic saves off and verify a new preference adds no entry.
2. In **Settings → Theme**, try Honey, Citron, Mint Deep and Apricot for Sunny. Check the entire card and chat update immediately, including after reopening the mobile sheet. Verify readable text, stamp, check, session controls, idle and active machines, status dots and **+N**. Pip keeps its own stamp. Switch bots and back to check persistence.
3. With no pin, enable **Delegate to Codex** and submit a project task. Verify the Mac and CLI appear in activity and the cloud selection stays unchanged. The offline PC cannot offer delegation.
4. Open the Mac’s read-only report. Verify all four groups are shown. Add a computer, reject a duplicate name, approve a unique name and confirm Files and Commands are on while Screen, Codex and Claude are off. Request a screen action naming the new computer and see a local enablement instruction.
5. Check both viewport sizes for visible controls, readable memory receipts and working settings across the [capture list](../prototype/notes/NOTES.md#screenshot-updates).

### Agent and computer acceptance

1. Open [Computers](../prototype/app/index.html#computers). Verify both agents have access to every paired computer by default. Studio PC is offline. Neither computer is pinned.
2. Open [Approve computer](../prototype/app/index.html#pair/approve). Verify Sunny and Pip are both checked and the default is explained. Approve without changing access. Switch bots in the same tab and confirm both can pin the new computer in their own list. Files and Commands are on; Screen, Codex and Claude remain off.
3. Pair another computer while chatting with Sunny. Uncheck Sunny and approve. Confirm Pip can pin it. Verify it is absent from Sunny’s icon row and list and the full Computers view shows **Restricted to Pip**. Its detail shows **Unavailable to Sunny**.
4. Uncheck both agents on a new approval. Verify the explanation, approve and confirm neither can pin the computer or open its notes. In **Manage agent access**, allow Pip, then remove Pip again. Verify other computers and local tools are unchanged.
5. Open [Computer overflow](../prototype/app/index.html#computer-overflow) or select **+N** on Sunny’s card. Verify the full **Computers for Sunny** list opens in Sunny’s recency order and includes computers that the four-icon row does not show. Open [Bot pin list](../prototype/app/index.html#bot-pin-list). Verify the pin control and pinned status appear only in this list.

### Pins, usage and notes

1. Open [Pinned](../prototype/app/index.html#pinned). Check **Pinned for Sunny** in Sunny’s header. Open **Computers for Sunny** from the header and verify the Mac shows **Pinned** with the status **Pinned for Sunny: MacBook Pro**. Open the Mac’s detail and verify it has no pin control. Open the account-wide Computers list and verify it has no pin controls. Switch to Pip, verify no pin, then pin Studio PC in Pip’s own list. Ask “Find my draft on Studio PC.” Expect an offline explanation, no run and no pin change. Ask “Open Safari on MacBook Pro.” Verify the Mac runs the task while Studio PC stays pinned for Pip. Return to Sunny, replace the Mac pin, then unpin in Sunny’s list. Pip’s pin remains.
2. Open [Shared work](../prototype/app/index.html#working). Check both agents on the Mac. Pause Sunny. Verify both marks remain. Stop Sunny and let Pip finish. Verify each mark clears separately. Repeat with two screen requests, one per bot. Neither waits for the other.
3. Open [Machine notes](../prototype/app/index.html#machine-notes). Verify both authors and example labels. Add a note as Sunny. Switch to Pip, read it and add another. Verify authorship, separate Studio PC notes and no change to Memory.
4. Pin the Mac for both bots. Remove Sunny’s access in **Manage agent access**. Verify an explanation, no Sunny pin, no notes for Sunny in the machine detail and no named-Mac execution. Pip keeps the pin, notes and access. Restoring access does not recreate Sunny’s pin.

## Model acceptance

1. Open **Settings → Model**. Confirm the demo notice, three statuses and Sunny’s tick on AI Gateway. Open each detail without changing the selection. Verify there are no credential fields.
2. Pick sample gateway and model IDs. Switch between **Stored provider keys** and **Cloudflare credits**. Check the model ID in Model and the Settings summary.
3. Select the custom API for Sunny. Verify **Custom API · sample-model**. Switch to Pip and confirm **ChatGPT plan · legacy token**. Change Pip’s selection and check that Sunny’s choice persists.
4. In Custom API, disconnect, choose **Use sample settings**, then **Simulate saving key**. Verify **Key stored**. Test **Endpoint unreachable** and **Key rejected** on the selected bot. Confirm blocked sends, retry, replace and remove without revealing a key.
5. Select ChatGPT and choose **Mark as expired**. Send a task. Verify **Nothing ran**, a retained draft and a reconnect prompt even with another connection available. Choose **Reconnect ChatGPT** and **Simulate sign-in**. Disconnect and repeat via **Connect ChatGPT**.
6. Disconnect all three. With Codex enabled, try a request containing a preference. Verify setup guidance, no activity and no new memory. Reconfigure AI Gateway, select it for Sunny, turn off delegation and complete **Check me in**.

## Prototype screenshots

These images show the selected-card and sessions revision of 15 December 2026. The desktop sidebar lists bots and sessions, with one Computers entry at the bottom. The selected bot’s whole card is filled with its theme colour, and each card that has more than one session shows a **N more sessions** control. The mobile bottom bar stays, and the sheet shows the same cards on a phone.

### Selected bot card and expanded sessions

Sunny is selected, so its whole card is Apricot. Collapsed cards show one session with **2 more sessions** under Sunny and **1 more session** under Pip. See [Sunny selected](../prototype/app/index.html#sidebar) and the phone [Bots and sessions](../prototype/app/index.html#bots) sheet.

![Desktop · Sunny selected, collapsed](../prototype/screenshots/desktop-23-selected-bot.png)

![Mobile · Sunny selected, collapsed](../prototype/screenshots/mobile-23-selected-bot.png)

[Sunny expanded](../prototype/app/index.html#bot-sessions) lists **Tokyo flight** (checked), **Hotel in Kyoto** and **Passport renewal**, with **Show fewer** to collapse again.

![Desktop · Sunny sessions expanded](../prototype/screenshots/desktop-24-bot-sessions.png)

![Mobile · Sunny sessions expanded](../prototype/screenshots/mobile-24-bot-sessions.png)

[Pip selected](../prototype/app/index.html#selected-pip) fills Pip’s card with Mint Deep, with dark ink text. Sunny’s card is white with its Apricot stamp.

![Desktop · Pip selected](../prototype/screenshots/desktop-25-selected-pip.png)

![Mobile · Pip selected](../prototype/screenshots/mobile-25-selected-pip.png)

### Idle chat

The [desktop sidebar](../prototype/app/index.html#sidebar) shows one session per collapsed card. On mobile, tap Sunny to open the [session picker](../prototype/app/index.html#bots). Both bots start unpinned. [Sidebar theme colours](../prototype/app/index.html#sidebar-theme) shows Sunny’s Apricot and Pip’s Mint Deep at the same time.

![Desktop · Idle chat](../prototype/screenshots/desktop-01-chat.png)

![Mobile · Idle chat](../prototype/screenshots/mobile-01-chat.png)

### Bots and sessions on a phone

![Mobile · Bots and sessions](../prototype/screenshots/mobile-19-bots-sessions.png)

### Computer icons and overflow

[Computer icons](../prototype/app/index.html#computer-icons) shows each bot’s four sorted icons with **+2**, a different order per bot, and both bot accents at once. [Computer overflow](../prototype/app/index.html#computer-overflow) opens the full **Computers for Sunny** list.

![Desktop · Computer icons](../prototype/screenshots/desktop-20-computer-icons.png)

![Mobile · Computer icons](../prototype/screenshots/mobile-20-computer-icons.png)

![Desktop · Computer overflow](../prototype/screenshots/desktop-22-computer-overflow.png)

### More than one machine in one task

[More than one machine](../prototype/app/index.html#multi-machine) starts a draft search on MacBook Pro and Home PC. Both of Sunny’s icons are active and the task card names both computers.

![Desktop · More than one machine](../prototype/screenshots/desktop-21-multi-machine.png)

![Mobile · More than one machine](../prototype/screenshots/mobile-21-multi-machine.png)

### Check-in in progress

![Desktop · Check-in in progress](../prototype/screenshots/desktop-02-working.png)

![Mobile · Check-in in progress](../prototype/screenshots/mobile-02-working.png)

### Paused task

![Desktop · Paused task](../prototype/screenshots/desktop-03-paused.png)

![Mobile · Paused task](../prototype/screenshots/mobile-03-paused.png)

### Memory settings

![Desktop · Memory settings](../prototype/screenshots/desktop-04-memory.png)

![Mobile · Memory settings](../prototype/screenshots/mobile-04-memory.png)

### Theme settings

![Desktop · Theme settings](../prototype/screenshots/desktop-05-theme.png)

![Mobile · Theme settings](../prototype/screenshots/mobile-05-theme.png)

### Computers and allowed bots

[Computers](../prototype/app/index.html#computers/restricted) shows the Mac shared by both bots and Studio PC restricted to Pip.

![Desktop · Computers and allowed bots](../prototype/screenshots/desktop-06-connections.png)

![Mobile · Computers and allowed bots](../prototype/screenshots/mobile-06-connections.png)

### Local permissions

![Desktop · Local permissions](../prototype/screenshots/desktop-07-permissions.png)

![Mobile · Local permissions](../prototype/screenshots/mobile-07-permissions.png)

### Model and subscription

![Desktop · Model and subscription](../prototype/screenshots/desktop-08-model.png)

![Mobile · Model and subscription](../prototype/screenshots/mobile-08-model.png)

### Cloudflare AI Gateway

![Desktop · Cloudflare AI Gateway](../prototype/screenshots/desktop-09-gateway.png)

![Mobile · Cloudflare AI Gateway](../prototype/screenshots/mobile-09-gateway.png)

### ChatGPT legacy token connected

![Desktop · ChatGPT connected](../prototype/screenshots/desktop-10-chatgpt.png)

![Mobile · ChatGPT connected](../prototype/screenshots/mobile-10-chatgpt.png)

### Custom OpenAI-compatible API

![Desktop · Custom API](../prototype/screenshots/desktop-11-custom.png)

![Mobile · Custom API](../prototype/screenshots/mobile-11-custom.png)

### Blocked chat after expiry

![Desktop · Expired ChatGPT connection](../prototype/screenshots/desktop-12-blocked.png)

![Mobile · Expired ChatGPT connection](../prototype/screenshots/mobile-12-blocked.png)

### No cloud connection

![Desktop · No cloud connection](../prototype/screenshots/desktop-13-none.png)

![Mobile · No cloud connection](../prototype/screenshots/mobile-13-none.png)

### Agents and machines

[Approve computer](../prototype/app/index.html#pair/approve) shows the default with Sunny and Pip both checked.

![Desktop · All agents selected on approval](../prototype/screenshots/desktop-14-agents-machines.png)

![Mobile · All agents selected on approval](../prototype/screenshots/mobile-14-agents-machines.png)

### Computers for the current bot

[Sunny’s computers](../prototype/app/index.html#bot/sunny/computers/restricted) shows only the Mac under the same restriction, with the pin control in this list. [Pip’s computers](../prototype/app/index.html#bot/pip/computers/restricted) includes Studio PC as well.

![Desktop · Computers for Sunny](../prototype/screenshots/desktop-15-connections.png)

![Mobile · Computers for Sunny](../prototype/screenshots/mobile-15-connections.png)

### Pinned computer

[Bot pin list](../prototype/app/index.html#bot-pin-list) shows MacBook Pro pinned for Sunny with no active task. The header shows the pin as status, and the pin control and **Pinned for Sunny** status appear only in **Computers for Sunny**, never on the machine page or the account-wide list.

![Desktop · Pinned computer](../prototype/screenshots/desktop-16-pinned.png)

![Mobile · Pinned computer](../prototype/screenshots/mobile-16-pinned.png)

### Shared computer in use

[Shared work](../prototype/app/index.html#working) shows Sunny and Pip using the same Mac.

![Desktop · Shared work](../prototype/screenshots/desktop-17-working-shared.png)

![Mobile · Shared work](../prototype/screenshots/mobile-17-working-shared.png)

### Machine notes

[MacBook Pro notes](../prototype/app/index.html#machine-notes) shows examples from both agents.

![Desktop · Machine notes](../prototype/screenshots/desktop-18-machine-notes.png)

![Mobile · Machine notes](../prototype/screenshots/mobile-18-machine-notes.png)
