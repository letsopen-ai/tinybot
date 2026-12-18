# Computer choice, chat pins, usage marks and machine notes

**Chen Nie · 13 December 2026 · [Product requirements](../../design/prd.md)**

This decision supersedes the remembered chat target in [Agents and machines](AGENTS-AND-MACHINES.md) and the parts of locked design v7 that default to a computer or serialize screen work between agents. The v7 document stays unchanged.

## Choose a computer for each task

Start every new chat with no computer selected or pinned. Opening a card shows details. Pairing a computer, inspecting its tools and finishing a task leave the chat preference unchanged.

For a desktop task, the agent considers the request, access, relevant assets, availability and local tools. A request that needs a specific computer must run there or get an explanation of what prevented it. Otherwise the agent can choose any suitable computer it can access. It can use different computers across tasks. If it cannot tell which computer the task needs, it asks the user. List order and the last run never supply a default.

## Pin one computer to a chat

**Pin** sets a preference for this bot in this chat. Pinning another allowed computer replaces the pin. **Unpin** returns to free choice. Other chats, agent access, local permissions and work already underway stay unchanged. The prototype has one chat per bot, so Sunny and Pip keep separate pins.

- Prefer the pinned computer when it fits. The agent may use another allowed computer when the task needs it. Show the actual computer in activity and leave the pin in place.
- Allow a pin only while the agent has access. If access is removed, clear the affected pin and tell the user which computer was unpinned and why.
- An offline computer stays pinned. If required, explain that it is offline. Do not queue the task, move it elsewhere or replace the pin.

## Show everyone using a computer

Show the pin icon and **Pinned** separately from agent names and work states. For example, MacBook Pro can show **Sunny is working** and **Pip is paused** together. A paused task still counts as use. Clear only the corresponding mark on stop or completion.

This replaces v7’s blocking behavior for agents sharing a screen. Another agent’s use never reserves the computer, refuses a new task or puts it in a waiting queue. Each agent still needs access and the appropriate local tools.

## Keep notes on the machine record

Check machine access on every read and write. Keep each note with its machine and authoring agent. An allowed agent can add its own notes and read every author’s notes there. Removing access ends both abilities. Keep authorship intact for remaining readers. Notes stay separate from bot Memory.

Open **Computer details → Machine notes**. On the sample Mac, Sunny records where the airline account is signed in and Pip describes the project assets. Both are labeled examples. Adding a short note uses the current agent’s identity. The demo keeps notes in the tab with no sync.

## Decisions that still apply

- Access remains many-to-many. Every agent can use every paired computer by default. Owners can restrict access per computer.
- Screen, Folders, Commands and Local agent CLI start off on each machine. Only that computer’s tinyBot desktop app can change them.
- The [three cloud connections](MODEL-CONNECTIONS.md) remain Cloudflare AI Gateway, ChatGPT (legacy token) and a custom OpenAI-compatible API.

## Open question

Should a future chat offer a separate “use only this computer” option? The current **Pin** always means a preference.
