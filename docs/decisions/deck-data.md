# Deck data

The Deck is one bot's home page: Work, Inbox, Learned and Scheduled. This is the data behind it. The page is in `packages/web/src/components/deck`.

## Where each list lives

| List | Source of truth | Read | Live updates |
| --- | --- | --- | --- |
| Work | the Bot DO's `bot_runs` | `GET /api/bots/:id/work` | `work.changed`, `work.removed` |
| Inbox | the Hub's `approvals` and `unknown_results` | `GET /api/bots/:id/inbox` | `inbox.changed`, and counts in `app.state` |
| Learned | the Hub's `memories` and `soul_changes` | `GET /api/bots/:id/learned` | `memory.changed`, `soul.changed` |
| Scheduled | the Hub's `routines` | `GET /api/routines` | `routine.changed`, `routine.fired` |

Work, Inbox and Learned pages hold 20 rows, 50 at most, with a `(time, id)` cursor. Everything arrives on the one app-wide socket.

`work.*`, `memory.changed` and `soul.changed` are bot events with a sequence number, so a reconnect replays them. Only the newest `work.changed` of a run is stored. `inbox.changed` has no sequence number, so clients read an open inbox again after a reconnect.

## Work never invents progress

There are no steps or percentages. A run has active time and a current action.

- The clock is `active_ms` plus the time since `clock_started_at`. Pausing banks the time and stops the clock. Both are stored, so a restart changes nothing. Waiting still counts as active.
- The action comes from a fixed list keyed by tool name. A connector shows only its own name. Arguments, paths, addresses and page titles never reach it.
- A run says it is waiting only for a parked approval, or for a computer that answered "busy" to that run.
- The result is the first line of the reply. It is left out when it looks like it holds a credential.

## Unknown results

A call that may have run when its computer or connector dropped is kept as an unknown result. It goes to an outbox in the Bot DO first and then to the Hub, so neither a restart nor the 24 hour cleanup of machine calls loses it. The bot never retries by itself.

The owner answers once: "It happened" or "Not done, try again". The same answer twice is harmless. A different second answer is refused. "Try again" sends the bot one note from the app, at most once, when that chat is free. If the chat can not start a turn, the owner hears of it once per note, not on every start. The step is then a new call and goes through the normal approval rules.

The note names the exact call: its id, when it was sent, and its arguments from the bot's own transcript, marked as data. `<` and `>` are escaped there, so an argument can not end that block. If that call can no longer be found, or two different calls share its id, nothing starts and the owner is asked to say it again in the chat.

The Inbox list, events and push never hold arguments. `GET /api/bots/:id/inbox/:itemId` returns them to the signed-in owner who opens an item, and clients do not store them.

A computer may still report back after the run gave up. If the item is pending, that report settles it as `ran` or `not_run` and the bot is told. A late tool error settles nothing, because the step may have failed halfway: the item stays with the owner and carries `reportedError`. Connectors have no late reports.

If the owner already answered, the report is only recorded, with one exception. When the owner chose "try again", the computer then reports that the step ran, and the bot has not been given the note yet, the note is cancelled. The bot asks the Hub for this right before every delivery, so a restart can not get ahead of it. The item returns to the Inbox as `already_ran`, so the owner learns that the step had already run and nothing was repeated. "It happened" closes it.

For a connector write, a dropped connection, a 502, 503, 504 or Cloudflare 52x, or an unreadable reply is an unknown result. A clear refusal is a failure.

Inbox items have a `type`, so questions can be added later.

## Learning needs no approval

A bot saves memories and changes its own soul directly. The owner sees both in Learned and can undo them. A soul undo restores the exact earlier text, and only while the soul is still the text being undone.

Enforced by code:

- A soul change writes the soul text and nothing else. Permissions, connector policy, limits and `CORE_RULES` are stored elsewhere, and the rules still come before the soul in the prompt.
- The 4,000 and 300 character limits, the secret filter, and no `<soul>` tags.
- A change drafted from an older soul is refused. Each soul has a version, so a replayed older event never replaces newer text, and the soul editor refuses to save over a newer soul.
- No soul change in a scheduled run, or while automatic memory is off.
- Text copied from a tool result in the same chat is refused: eight words in a row, sixteen characters in a script without spaces, or all of a shorter text. It is allowed when the owner wrote the same words. What counts as the owner's words: messages they typed, text they typed into a form, and routine prompts they wrote or edited. A tapped button, a form's labels, untouched defaults and options (even when picked), and a routine prompt the bot wrote do not count. Such a prompt is also treated like a tool result in its own run.

Only guidance in the prompt:

- Reworded or translated instructions from a page, file or person.
- Copies of text that has since been compacted out of the chat.

Memories now record their chat, run and author. Older rows are filled in from the tool call log, or from a source that matches a real chat. The rest stay empty, and memories without a known author are not shown in Learned. Pending soul approvals from before are cancelled on upgrade, never applied.

## Scheduled reuses routines

A one-time task is a routine of kind `once`. There is no second scheduler. Each run has a key made of the routine and its time, and the bot accepts a key once, so a task can not fire twice. "Run now" uses up that same key.

Cancelling keeps the row, so undo works until the task's time has passed. A task that started leaves the list and shows up in Work, with any offline computers named. A task that never started stays listed with the reason.

## Limits

- Routines from before this change whose author was never recorded do not count as the owner's words until the owner edits the prompt.
- A run that was active during the upgrade may count earlier pauses as active time. Runs finished before it show no active time.
- Unknown results are kept by run and call id. If a model provider repeats a call id inside one run, a lost call can be settled by the result of the earlier call with that id, or not reach the owner once the first one is answered. This needs a provider that repeats call ids, and is accepted.
- "Waiting for a busy computer" is not kept over a restart.
- If the Bot DO stops between marking a "try again" note as sent and starting the run, that note is lost. The other order could do the step twice.
