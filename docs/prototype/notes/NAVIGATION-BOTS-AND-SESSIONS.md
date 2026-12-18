# Navigation for bots and sessions

**Chen Nie · 13 December 2026 · [Product requirements](../../design/prd.md)**

## Decision

Chen wants people to find a bot and resume a conversation first. On desktop, the sidebar groups sessions by bot and ends with one **Computers** entry. The bottom tab bar stays on mobile only. From a computer, the owner can see which bots have access. From a bot, the owner can open the computers it can use.

This decision replaces the computer cards and model shortcut in the old desktop sidebar. It also updates the navigation and screen labels in the earlier addenda. Locked design v7 stays unchanged.

## Resume a conversation

The [15 December revision](BOT-SESSIONS.md) adds multiple sessions per bot. The [desktop sidebar](../app/index.html#sidebar) starts with **Tokyo flight** under Sunny and **Project notes** under Pip. Expand a card to see every session, most recently opened first. A collapsed card shows the bot’s last open session. The selected card uses the bot’s full accent with a white, checked row for the open session. Each session restores its own history and draft. Running or paused work stays visible across that bot’s sessions.

On a phone, tap the bot in the header to open [Bots and sessions](../app/index.html#bots) as a sheet. The bottom bar keeps **Chat**, **Computers**, **Model** and **Memory**. The sidebar stays hidden. On both layouts, header **Settings** provides **Model** and **Memory** for the active bot.

## Inspect access in either direction

| Start | What opens |
| --- | --- |
| **Computers** at the bottom of the sidebar or in the mobile bar | [Every paired computer](../app/index.html#computers), including machines with no allowed bots. Each card names the allowed bots and shows availability, usage and reported tools. |
| **+N** under Sunny or Pip | [Sunny’s computers](../app/index.html#bot/sunny/computers) or [Pip’s computers](../app/index.html#bot/pip/computers). The icons and list include offline computers and computers with all tools off when the bot has access. |
| Chat header showing who chooses or the current pin | The same filtered list for the open chat. **All computers** leads to the full list for pairing and access management. |

Opening a computer icon or **+N** resumes that bot’s most recently opened session. The icon opens the machine detail and **+N** opens the bot’s list. This gives **Pin** and **Machine notes** a clear bot and chat context. Browsing either list or opening details leaves the computer choice unchanged. If a bot has no access, its card shows **No computer access** and the header opens an empty list with **All computers**.

The [access model](AGENTS-AND-MACHINES.md) applies in both directions.

| Computer access | What the owner sees in Computers | Which bots see the computer in their lists |
| --- | --- | --- |
| Default, `NULL` | **All bots (default) · Sunny, Pip** | Every current and future bot |
| Explicit list containing Pip | **Restricted to Pip** | Pip only |
| Empty list, `[]` | **No bots have access** | None |

Compare the [restricted computer list](../app/index.html#computers/restricted) with [Sunny’s list](../app/index.html#bot/sunny/computers/restricted) and [Pip’s list](../app/index.html#bot/pip/computers/restricted). Only Pip can access Studio PC in this example. Open a computer and choose **Manage agent access** to change the list. Saving with everyone checked restores the default.

## What stays the same

- [Chat pins, usage marks and machine notes](CHAT-PIN-AND-MACHINE-NOTES.md) follow the updated [session rules](BOT-SESSIONS.md). Bots start unpinned. The agent chooses per task. A pin expresses a preference for that bot across its sessions. Usage marks identify working and paused agents without blocking others.
- Each note belongs to its machine and retains its author. All bots with access can read it. Removing access hides notes and clears that bot’s pin on the machine.
- Local tool permissions start off per computer. The web app reports them. Only the tinyBot desktop app on that computer can change them.
- [Model](MODEL-CONNECTIONS.md) retains Cloudflare AI Gateway, ChatGPT (legacy token) and the custom OpenAI-compatible API.
- Direction 3 Card Studio keeps the flat logo and per-bot accent stamps. Each bot defaults to Mint Deep (`#17A673`). Choose a stamp in **Settings → Theme**. Other bot cards keep their own accent stamps.

See [prototype notes](NOTES.md#navigation-demo-links) for the walkthrough and [screenshot updates](NOTES.md#screenshot-updates) for the capture list.
