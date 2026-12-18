# Bot computer icons, pins and sidebar colours

Addendum for the 14 December 2026 revision. It replaces the full-width computer row on a bot card with a compact icon row, moves the pin control into the bot's own computer list, and gives each sidebar bot its own theme colour.

## Computer icon row

Each bot in the desktop sidebar has one icon per computer that bot can access. The same cards appear in the mobile **Bots and sessions** sheet. The old **N computers** row is gone.

- A macOS computer uses the laptop glyph. Every other platform uses the screen glyph.
- Each icon has an accessible name that includes the computer name and the bot name, for example **MacBook Pro for Sunny**.
- The icons sit in a compact row of separate controls. They are not a horizontal tab strip, a segmented control or a full-width bar.
- Selecting an icon opens that computer's details for the bot. The machine detail page is only about the machine.

## Cap of four and overflow

A bot card shows at most four computer icons.

1. Icons are sorted first, then limited to the first four.
2. When more computers are available, a **+N** control follows the fourth icon.
3. The **+N** control has an accessible name such as **Show all computers for Sunny (+2 more)** and opens **Computers for Sunny**.
4. The bot's own list still includes every accessible computer, including offline computers and computers without tools.

## Per-bot recency

The order belongs to the bot, not to the account.

- Each bot records the last time it used each computer.
- The icon row shows the most recent use first.
- Computers this bot has never used come after its used computers. They keep pairing order.
- Another bot's recent use does not reorder this bot's icons.
- Starting a task updates the last-use time for every computer that task uses.

The demo makes the difference visible. Sunny starts with MacBook Pro, Studio PC, Travel Mac and Office PC as its four most recent computers, followed by Home PC and Archive Mac. Pip starts with Office PC, MacBook Pro and Studio PC, then its own never-used computers. Both bots can access all six computers by default, so both show four icons and **+2**, but the orders differ. In the restricted example, Sunny sees only the Mac while Pip sees the Mac and Studio PC.

## Active status

An icon shows an active state only when this bot is currently using that computer.

- Working and paused both count as in use.
- The active icon uses the bot's accent as a filled state with a small ink status dot.
- A paused task uses a lighter fill and a grey dot.
- Another bot working on the same machine does not make this bot's icon active.
- When a task ends, the icon returns to its idle state without changing the row order.

## More than one machine per task

One bot may use several computers for the same task. Several icons on that bot's card can be active at the same time.

- The task card names every machine in use, one line per machine, with the usage marks for each.
- Pause and stop apply to the whole task, not to one machine.
- Removing a bot's access to one machine removes it from the running task. The task continues on the remaining machines; if none remain, the task stops with an explanation.
- The demo link **#multi-machine** starts a draft search on MacBook Pro and Home PC so both of Sunny's icons are active together.

## Pin placement and wording

A pin is a preference for one bot in the current chat. It is not a lock. The bot may still use another allowed computer when the task needs it.

- **Machine detail pages** do not show a pin control and do not mention pinning. A machine page contains only the machine.
- **All computers**, opened from the sidebar **Computers** entry or the mobile **Computers** tab, does not show pin controls. That list is not the bot's own list.
- **Computers for &lt;bot&gt;** shows the pin control, whether the list is opened from the chat header, a computer icon, the **+N** control, or the bot's session.
- The control says **Pin** when the computer is not pinned. When pinned, it says **Pinned** and its accessible name is **Unpin &lt;computer&gt; for &lt;bot&gt;**.
- A status line in the bot's list reads **Pinned for Sunny: MacBook Pro**.
- The chat header may show the pinned computer as status; it opens the same bot list and does not pin anything from the machine page.

The interface never describes a pin as belonging to the chat. It names the bot and the computer instead.

## Sidebar theme colours

Each bot card in the desktop sidebar and in the mobile **Bots and sessions** sheet uses that bot's own theme colour.

- The bot stamp uses the bot's accent even when the bot is not active.
- The open session row may use the same bot accent.
- The chat, composer, activity panel and the rest of the screen still follow the active bot's accent. The app does not become a multi-accent theme.
- The product logo may stay on the active bot's accent.
- The demo sets Sunny to Apricot (`#F6A35D`) and Pip to Mint Deep (`#17A673`), so both colours are visible at once.
- New bots still default to Mint Deep.
- **Settings → Theme** changes only the active bot. The sidebar stamp for that bot updates immediately and the other bot keeps its own colour.

## Deep links

| Link | Starting state |
| --- | --- |
| [Computer icons](../app/index.html#computer-icons) | Desktop shows the icon rows in the sidebar. On a phone it opens the **Bots and sessions** sheet with the same rows. |
| [Computer overflow](../app/index.html#computer-overflow) | Sunny's own computer list, opened from the **+2** control. |
| [More than one machine](../app/index.html#multi-machine) | Sunny is running a draft search on MacBook Pro and Home PC, with both icons active. |
| [Bot pin list](../app/index.html#bot-pin-list) | MacBook Pro is pinned for Sunny, shown as status in the header and in **Computers for Sunny**. |
| [Sidebar theme colours](../app/index.html#sidebar-theme) | Sunny shows Apricot and Pip shows Mint Deep in the sidebar at the same time. |
| [Pinned](../app/index.html#pinned) | Sunny's header shows the pinned MacBook Pro with no active task. |
| [Sunny's computers](../app/index.html#bot/sunny/computers) | The bot's own list, including offline and unused computers. |
| [Pip's computers](../app/index.html#bot/pip/computers) | Pip's own list in its own recency order. |
| [Computers](../app/index.html#computers) | The account-wide list. No pin controls appear here. |

## Screenshots to reshoot

Do not treat the existing PNGs as current for these areas. Reshoot at **1440 × 900** for desktop and **390 × 844** for mobile.

- Reshoot desktop 01–18 because the revised sidebar is visible behind every chat and dialog.
- Reshoot mobile 06, 07, 15, 16 and 19 because these screens show the all-computers list, machine detail, bot list, pin state or bot sheet.
- Reshoot 06, 07 and 15 because the pin control has left the machine detail and the all-computers list.
- Reshoot 16 from **#bot-pin-list** so the pin appears only in **Computers for Sunny**, not on the machine page.
- Add a new desktop and mobile shot for the icon row with **+2** and different per-bot orders.
- Add a new desktop and mobile shot for two active icons from **#multi-machine**.
- Add a new shot of **Computers for Sunny** opened from **+N** if the existing 15 does not show the overflow entry.
- Keep the existing numbered filenames. Suggested new filenames are `desktop-20-computer-icons.png`, `mobile-20-computer-icons.png`, `desktop-21-multi-machine.png` and `mobile-21-multi-machine.png`.
