# Prototype notes

Open [the demo](../app/index.html) with no pin and choose **Check me in**. Sunny chooses MacBook Pro for the check-in. The activity panel and the Mac’s card in Computers show **Sunny is working**. Chat shows the seat preference receipt and the active computer. Step two lasts 40 seconds so you can pause or stop the task and undo the memory. Each bot card in the sidebar also shows a compact row of computer icons with its own theme colour. Refresh to reset the demo. No network connection or credentials are needed.

## Navigation demo links

On desktop, the collapsed sidebar starts with **Tokyo flight** under Sunny and **Project notes** under Pip. The composer is the only control in the chat footer. Use header **Settings** for **Model** and **Memory**. On mobile, tap the bot in the header to choose a session. The bottom bar keeps **Chat**, **Computers**, **Model** and **Memory**.

These links work at either viewport size. Opening a link or changing the hash resets the tab to that example. To see how an edit affects another bot, switch sessions within the same tab.

The selected card is filled with Sunny’s **Apricot** or Pip’s **Mint Deep**. Other cards stay white with their own accent stamps. Open **Settings → Theme** for Sunny and try **Honey** or **Citron**. Check the whole card, stamp and chat change while Pip keeps Mint Deep. Reopen the mobile sheet to see the change. Ink has [5.14:1 contrast on Mint Deep](BOT-SESSIONS.md#selected-card-and-contrast) and higher contrast on the other fills. A new bot still defaults to Mint Deep.

| Link | Starting state |
| --- | --- |
| [Desktop sidebar](../app/index.html#sidebar) | Sunny’s session is open. The sidebar ends with **Computers**. On a phone this opens chat with the bottom bar. |
| [Bots and sessions](../app/index.html#bots) | Header picker with the same sessions and computer icon rows. On a phone this opens a sheet. |
| [Sunny expanded](../app/index.html#bot-sessions) | Sunny’s Apricot card shows all three sessions with **Tokyo flight** checked. The phone sheet opens automatically. |
| [Pip selected](../app/index.html#selected-pip) | Pip’s Mint Deep card shows **Project notes** checked. Both cards are collapsed. The phone sheet opens automatically. |
| [Computer icons](../app/index.html#computer-icons) | Desktop shows the capped icon rows in the sidebar; a phone opens the **Bots and sessions** sheet. |
| [Computer overflow](../app/index.html#computer-overflow) | **Computers for Sunny** opened from the **+2** control. |
| [More than one machine](../app/index.html#multi-machine) | Sunny runs a draft search on MacBook Pro and Home PC with both icons active. |
| [Bot pin list](../app/index.html#bot-pin-list) | MacBook Pro is pinned for Sunny; the pin control appears only in **Computers for Sunny**. |
| [Sidebar theme colours](../app/index.html#sidebar-theme) | Sunny shows Apricot and Pip shows Mint Deep at the same time. |
| [Computers](../app/index.html#computers) | Every paired computer lists Sunny and Pip under **All bots (default)**. [The earlier link](../app/index.html#connections) still opens this view. |
| [Sunny’s computers](../app/index.html#bot/sunny/computers) and [Pip’s computers](../app/index.html#bot/pip/computers) | The chosen bot’s chat is active. Both lists include MacBook Pro and offline Studio PC, sorted by that bot’s own recent use. |
| [Computers with a restriction](../app/index.html#computers/restricted) | MacBook Pro allows both bots. Studio PC shows **Restricted to Pip**. |
| [Sunny with the restriction](../app/index.html#bot/sunny/computers/restricted) | Sunny sees only MacBook Pro. |
| [Pip with the restriction](../app/index.html#bot/pip/computers/restricted) | Pip sees both computers, including offline Studio PC. |

### Check session switching

1. Open [Sunny expanded](../app/index.html#bot-sessions). Check **Tokyo flight**, **Hotel in Kyoto** and **Passport renewal** in that order. Use **Show fewer** and **2 more sessions**. Verify the button announces the bot and expanded state, and the open session stays checked. Pip’s **1 more session** reveals **Weekly report** under **Project notes** without selecting Pip.
2. Leave a draft in **Tokyo flight**. Open **Hotel in Kyoto**, send “Hello” and leave a second draft. On phones, choosing a session closes the sheet. Reopen it from the header. Collapse Sunny, then open **Weekly report**. Check the Apricot fill moves off Sunny, Pip’s full card turns Mint Deep and Sunny still shows **Hotel in Kyoto**.
3. Return to each Sunny session. Check each draft and chat, including the flight ticket in **Tokyo flight**. The last session opened moves to the top. Expansion persists separately for each bot until reload. A bot with one session has no disclosure button.
4. Start **Check me in** in **Tokyo flight**. Pause, open **Passport renewal** and verify **Task from Tokyo flight** and the paused machine icon. Resume and stop there. Only **Tokyo flight** gets the stop receipt. Repeat with completion. Change the pin, model, automatic memory or theme in one Sunny session and check the others share it. Pip keeps its own settings.

### Walk through both directions

1. Open the restricted example. Close it and choose a computer icon under Sunny in the sidebar or header picker. Open MacBook Pro, then go back to Sunny’s list. **All computers** shows both machines.
2. Close the list and select one of Pip’s computer icons. This resumes Pip’s most recently opened session so a pin or new machine note belongs to the right bot. The header’s computer control opens the same filtered list. Browsing leaves both bots unpinned.
3. In **Computers → Studio PC → Manage agent access**, uncheck Pip and save. Go back to see **No bots have access**. Studio PC stays paired and disappears from both bots’ lists. Remove Sunny’s Mac access to try an empty icon row. Use **All computers** to restore access.
4. Open [computer icons](../app/index.html#computer-icons) and compare the two orders. Sunny shows MacBook Pro, Studio PC, Travel Mac and Office PC with **+2**. Pip shows Office PC, MacBook Pro, Studio PC and Travel Mac with **+2**. Each icon names its computer for the bot when focused.
5. Open [more than one machine](../app/index.html#multi-machine). On mobile, open the sheet. Both of Sunny’s active icons have an ink outline and a white-ringed dot on the Apricot card. Pause the task and verify both stay active with the paused state and the task card names both computers.

## Model demo links

| Shot | Link | Starting state |
| --- | --- | --- |
| 08 | [Model](../app/index.html#model) | Sunny’s three cloud choices and local CLI option |
| 09 | [Gateway](../app/index.html#model/gateway) | Stored provider keys and sample IDs |
| 10 | [ChatGPT](../app/index.html#model/chatgpt) | Connected and selected for Pip |
| 11 | [Custom API](../app/index.html#model/custom) | Sample endpoint, model and hidden key status |
| 12 | [Blocked chat](../app/index.html#blocked) | Pip’s attempted draft search after ChatGPT expiry |
| 13 | [None connected](../app/index.html#none) | Sunny’s attempted check-in with all three disconnected |

Tap a circle to choose a ready connection for the current bot. Tap its name to manage it. Disconnecting affects every bot using that connection. From blocked chat, choose **Open Model**, reconnect or select another connection, then send the retained draft. No request retries automatically.

## Agent and computer demo links

| Shot | Link | Starting state |
| --- | --- | --- |
| 01 | [Chat](../app/index.html#chat) or [plain start](../app/index.html) | Sunny chooses per task. Neither bot has a selected computer or pin. |
| 14 | [Approve computer](../app/index.html#pair/approve) | A pending Mac after simulated code entry. Sunny and Pip are both checked. |
| 06 | [Computers](../app/index.html#computers/restricted) | See both computers and their allowed bots. |
| 15 | [Computers for Sunny](../app/index.html#bot/sunny/computers/restricted) | Open a computer or use the pin control in this list. Studio PC is available only to Pip. |
| 16 | [Bot pin list](../app/index.html#bot-pin-list) | Sunny prefers MacBook Pro, shown in the header and in **Computers for Sunny**. Pip has no pin. Neither bot is working. |
| 17 | [Shared work](../app/index.html#working) | Sunny checks in and Pip searches for a draft on MacBook Pro. Both marks appear in chat and on the Mac in Computers at either size. |
| 18 | [Machine notes](../app/index.html#machine-notes) | MacBook Pro has an example from Sunny about Safari and one from Pip about project assets. |
| 20 | [Computer icons](../app/index.html#computer-icons) | Each bot’s four icons carry **+2** in a different order, and each stamp uses its own accent. |
| 23 | [Sidebar](../app/index.html#sidebar) or [Bots and sessions](../app/index.html#bots) | Sunny’s whole card is Apricot; both cards are collapsed. |
| 24 | [Sunny expanded](../app/index.html#bot-sessions) | Sunny’s Apricot card shows all three sessions with **Tokyo flight** checked. The phone sheet opens automatically. |
| 25 | [Pip selected](../app/index.html#selected-pip) | Pip’s whole card is Mint Deep. Both cards are collapsed. The phone sheet opens automatically. |
| 21 | [More than one machine](../app/index.html#multi-machine) | Sunny uses MacBook Pro and Home PC for one task, with both icons active. |

To check an approval across agents, compare the computer icon rows and lists on both bot cards. Leave both checked to share the new Mac, uncheck one to restrict it, or uncheck both to pair it with no agent access. In **Computers**, open the computer and choose **Manage agent access** to change the list later. Selecting everyone restores access for future agents too.

### Try the chat controls

- Open a computer card to inspect it. A machine detail page has no pin control. Pin or unpin only in **Computers for &lt;bot&gt;**, opened from the chat header, a computer icon, **+N**, or the bot’s session. Pinning a second computer replaces the first pin for that bot. Switch bots to check that the two bots are independent.
- Pin Studio PC in Pip’s own list and send “Find my draft on Studio PC.” The required PC is offline. Nothing runs or queues. Send “Open Safari on MacBook Pro.” The Mac can run this request while the PC stays pinned for Pip. Try “Open the folder on that computer” in an unpinned chat for a clarification.
- In shared work, pause Sunny and switch to Pip. Both names remain visible. Stop Pip, then return to Sunny and resume. Each task clears its own mark and its own active icons when it ends.
- Open **Computers → MacBook Pro → Machine notes**. Add a note as Sunny and read it as Pip. Check Studio PC and **Memory** separately. Removing an agent’s Mac access hides notes for that agent, clears its pin, explains the change and stops only that agent’s simulated work on the Mac.

### Screenshot updates

Use **1440 × 900** for desktop and **390 × 844** for mobile. All desktop PNGs and mobile 19–21 were reshot on 15 December 2026, and mobile 23–25 were added. Keep the numbered filenames, including the older `connections` suffix for 06 and 15.

- Reshoot **desktop 01–18 and 20–22** because the sidebar is visible behind chats and dialogs. Use [the sidebar](../app/index.html#sidebar) for 01. For 02 and 03, choose **Check me in** and capture step two before and after Pause. For 17, capture step two with both usage marks.
- Reshoot **mobile 19–21** with the updated sheet. Keep the other mobile captures.
- The six files below are new. The two new links open the sheet on phones. Existing scripts can still use `selectSession(0)` or `switch:0` for Sunny and `selectSession(1)` or `switch:1` for Pip. Each resumes the bot’s last open session.

| New view | Desktop | Mobile |
| --- | --- | --- |
| Sunny selected in Apricot, both collapsed | [#sidebar](../app/index.html#sidebar) · `desktop-23-selected-bot.png` | [#bots](../app/index.html#bots) · `mobile-23-selected-bot.png` |
| All three Sunny sessions, Tokyo flight checked | [#bot-sessions](../app/index.html#bot-sessions) · `desktop-24-bot-sessions.png` | [#bot-sessions](../app/index.html#bot-sessions) · `mobile-24-bot-sessions.png` |
| Pip selected in Mint Deep, both collapsed | [#selected-pip](../app/index.html#selected-pip) · `desktop-25-selected-pip.png` | [#selected-pip](../app/index.html#selected-pip) · `mobile-25-selected-pip.png` |

| Shot | How to capture |
| --- | --- |
| 04 | From [plain chat](../app/index.html), open **Settings → Memory**. |
| 05 | Open **Settings → Theme** for Sunny. Change **Apricot** to **Honey** and leave the Theme screen open. |
| 06 | Open [Computers](../app/index.html#computers/restricted) with both access summaries visible and no pin controls. |
| 07 | Open [Computers](../app/index.html#computers), then **MacBook Pro**. The detail has no pin control. |
| 08 | Open [Model](../app/index.html#model) for Sunny. |
| 15 | Open [Sunny’s filtered list](../app/index.html#bot/sunny/computers/restricted). This is the only place with the pin control. |
| 16 | Open [bot pin list](../app/index.html#bot-pin-list) so the pinned Mac is visible in **Computers for Sunny**. |
| 19 | On a phone, open [Bots and sessions](../app/index.html#bots). |
| 20 | Open [computer icons](../app/index.html#computer-icons). Show Sunny’s **+2** and the different Pip order. |
| 21 | Open [more than one machine](../app/index.html#multi-machine) and capture step two with both active icons. On mobile, tap Sunny to show the sheet first. |
| 22 | On desktop, open [computer overflow](../app/index.html#computer-overflow) to see all of Sunny’s computers. |

## Decisions

- **Sessions.** The [15 December decision](BOT-SESSIONS.md) fills the selected bot’s card and gives each session a title, history, draft and blocked-send notice. Computer pins and running tasks belong to the bot across its sessions.
- **Navigation.** Chen’s [13 December decision](NAVIGATION-BOTS-AND-SESSIONS.md) puts bots and their sessions first. One sidebar footer entry opens all paired computers. Each bot card opens only its accessible computers. The mobile bottom bar stays in place.
- **Agents and machines.** Chen’s [13 December clarification](AGENTS-AND-MACHINES.md) makes the many-to-many default explicit. Every new computer allows every agent by default. Every new agent can use all paired computers still set to `machines.bots = NULL`. Explicit lists, including `[]`, stay restricted until the owner changes them. Access never enables local tools.
- **Chat and computer use.** The [13 December addendum](CHAT-PIN-AND-MACHINE-NOTES.md) replaces remembered targets and v7’s blocking rule for shared screens. The pin marks a bot’s preferred computer. A usage mark reports ongoing work, including pauses. Multiple agents can work on the same computer without waiting. Machine notes are separate from Memory and retain each author’s identity. Only agents with access can read or add them.
- **Computer icons.** The [14 December decision](BOT-COMPUTER-ICONS.md) replaces the full-width computer row with one icon per accessible computer, capped at four with **+N**. Each bot sorts by its own last use, and an icon is active only for the bot using it. One task may use several machines. Pins live only in the bot’s own list; machine pages and the account-wide list have no pin. Each sidebar bot shows its own accent, while the chat follows the active bot.
- **Model.** Chen’s [13 December 2026 decision](MODEL-CONNECTIONS.md) supersedes the cloud part of v7 §8. Sunny starts on Cloudflare AI Gateway with stored provider keys. Pip uses the connected ChatGPT legacy token. The custom OpenAI-compatible API is ready for either bot. Local Codex delegation still uses the Mac’s CLI sign-in and quota and requires a working cloud connection. The sample Mac reports only Codex.
- **Control.** The activity panel summarizes a task. V7 excludes remote desktop viewing. Chat Pause holds the simulated run. V7 §§5–7 reserve machine-wide Stop and recovery for the local tray.
- **Permissions.** The PWA derives capability labels from reported tools. The demo represents a previously configured Mac, an offline PC and an optional new Mac with everything off. The pairing flow simulates the tray step. Only the tinyBot desktop app on each computer can change its local tool permissions.
- **Visuals.** Direction 3 Card Studio keeps the flat logo. A new bot starts with Mint Deep (`#17A673`), but the demo sets Sunny to Apricot and Pip to Mint Deep so both sidebar accents are visible. The selected card uses the full accent and a tinted stamp. Other cards keep their own accent stamps. The chat, logo and flat itinerary illustration follow the active bot.

## Simulation limits

The tab holds all state in memory. Message patterns select scripted examples and a few memory phrases. No language model, secret handling, real login, persistence, sync, remote tools, scheduling, OS permissions, time-based deletion or desktop automation runs. No data is sent.

The demo has two fixed bots and six paired computers. Sunny has three sessions and Pip has two. Each bot can run one task at a time across several computers. A paired name, short name or “the pinned computer” identifies a required machine. In these examples, “Mac” and “PC” narrow the choice to macOS and Windows respectively. The agent prefers a suitable pin or uses the only allowed online computer with the required tools. If the choice is unclear, it asks for the request again with a name. Each bot keeps its own last-use order, so the icon rows differ even though both bots can use the same computers.

MacBook Pro is the only computer with screen, folder and CLI tools enabled at startup. The other online computers report only Folders, Studio PC is offline and Archive Mac has no tools. Newly paired machines have empty notes and all tools off. Notes accept up to 300 characters.

The model screens use fixed sample values and status changes. To try setup, disconnect ChatGPT or the custom API and reopen its detail. **Simulate sign-in** and **Simulate saving key** never handle credentials. **Mark as expired**, **Endpoint unreachable** and **Key rejected** simulate failures. The unofficial ChatGPT route stores tokens remotely in the proposed product, outside the supported local sign-in route.

The travel details, model IDs and bot names are examples. Production validation still covers CLI terms, sandbox behavior, Pi recovery, platform-specific screen control and memory filtering. Plus Jakarta Sans is bundled under its [font license](../app/FONT-LICENSE.txt).
