# Selected bot cards and expandable sessions

**Chen Nie · 15 December 2026 · [Product requirements](../../design/prd.md)**

The [desktop sidebar](../app/index.html#sidebar) and the mobile [Bots and sessions sheet](../app/index.html#bots) use the same cards. This revision updates [navigation](NAVIGATION-BOTS-AND-SESSIONS.md) and [bot computer icons](BOT-COMPUTER-ICONS.md). It covers the selected card, session switching and how a bot’s settings and work carry across sessions.

## Selected card and contrast

Fill the entire card of the bot whose chat is open with its theme colour. **Settings → Theme** changes that fill immediately and updates the chat accent. Other cards stay white with their own accent stamps. On the selected card, place the stamp glyph on a light tint and use Ink (`#1D2228`) for the name, role, session titles, chevrons, computer glyphs and counts. The checked row is white with a bold title and **aria-current="true"**. The other session rows use a lighter tint of the card colour.

| Card fill | Hex | Ink contrast | White contrast |
| --- | --- | ---: | ---: |
| Apricot | `#F6A35D` | 7.86:1 | 2.04:1 |
| Mint Deep | `#17A673` | 5.14:1 | 3.12:1 |
| Citron | `#C0D956` | 10.14:1 | 1.58:1 |
| Honey | `#E8BE47` | 9.06:1 | 1.77:1 |

These ratios use relative luminance for each solid fill. Ink clears 4.5:1 for text and 3:1 for icons on all four, including Mint Deep. White tints behind ink increase the contrast.

On the selected card, idle computers use light tiles. **+N** has a dashed ink border. Working computers have an ink outline and a white-ringed ink dot. Paused computers keep the outline and use a lighter tile with a grey dot. Each bot still shows its four most recently used accessible computers first, filling unused places in pairing order. **+N** opens the rest of that bot’s list. Several icons can be active together.

## Sessions and demo data

| Bot | Starting theme | Sessions in initial order |
| --- | --- | --- |
| Sunny | Apricot | **Tokyo flight** (open), Hotel in Kyoto, Passport renewal |
| Pip | Mint Deep | **Project notes**, Weekly report |

- A collapsed card shows the open session for the selected bot and the last session opened for any other bot.
- Sunny starts with **2 more sessions** and Pip with **1 more session**. Use a button with `aria-expanded` and a name such as **Show all sessions for Sunny**. Omit it when there is only one session.
- Expand to show every session in last-opened order. **Show fewer** collapses the list. Both actions leave the chat, draft and selection alone. Each bot keeps its expansion state until reload.
- Choose a session to open it, move it to the top of its bot’s list and restore its draft and history. The phone sheet closes. A background reply leaves the order alone.
- Each session owns its title, messages, draft and blocked-send notice. Theme, model, automatic memory setting, memory ownership, computer preference and computer recency belong to the bot. **Pin**, **Pinned** and **Unpin** controls stay in the bot’s own computer list.
- Each bot can run one task across several computers. Its activity and controls remain visible in every session of that bot. Another session labels the task with its original title. Completion and stop receipts go to the session that started the work.

## Deep links and screenshots

Use 1440 × 900 for desktop and 390 × 844 for mobile. On 15 December 2026, **desktop 01–18 and 20–22** were reshot wherever the sidebar appears, including behind dialogs, and **mobile 19–21** were reshot with the sheet. For **mobile 21**, the sheet is open during [multi-machine work](../app/index.html#multi-machine) to capture both active icons. The other mobile chat and settings shots were reshot too. The six new files below were added.

| New view | Desktop | Mobile |
| --- | --- | --- |
| Sunny selected in Apricot, both collapsed | [#sidebar](../app/index.html#sidebar) · `desktop-23-selected-bot.png` | [#bots](../app/index.html#bots) · `mobile-23-selected-bot.png` |
| Sunny expanded, Tokyo flight checked | [#bot-sessions](../app/index.html#bot-sessions) · `desktop-24-bot-sessions.png` | [#bot-sessions](../app/index.html#bot-sessions) · `mobile-24-bot-sessions.png` |
| Pip selected in Mint Deep, both collapsed | [#selected-pip](../app/index.html#selected-pip) · `desktop-25-selected-pip.png` | [#selected-pip](../app/index.html#selected-pip) · `mobile-25-selected-pip.png` |

The two new links open the sheet automatically at 800 px and below. For existing capture scripts, `selectSession(0)` and `switch:0` resume Sunny. Index 1 resumes Pip. See the [capture notes](NOTES.md#screenshot-updates) for the earlier shots.
