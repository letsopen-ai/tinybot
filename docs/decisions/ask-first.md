# Ask before spending, sending or deleting

Status: accepted (PR 2 of 2; follows [screen-lock.md](./screen-lock.md))

## Decision

A bot asks the owner before the last step of four irreversible or outward actions:
paying or booking (`pay`), sending or posting to other people (`send`), deleting
something that cannot be restored (`delete`), and changing an account or its
security (`account`). Ordinary work (reading, drafting, saving, working on its
own files) is never interrupted.

The computer's own local deny list ([v1-local-permissions.md](./v1-local-permissions.md))
stays the first gate and is never weakened: what it denies stays denied even
after an owner allow.

## How it works

1. **Tool (`ask_owner_first`):** The bot calls `ask_owner_first` right before the
   last step with `kind`, a one-line `question` (≤ 160 chars), up to 8 plain-text
   `facts` (`label` ≤ 40, `value` ≤ 120), the computer, and the `target` button or
   command name (≤ 120 chars). Everything supplied by the bot is shown as plain
   text and labeled **Bot's words**; the card's own headline (**Pay on MacBook Pro**)
   comes from the Hub's data so a misleading question cannot hide the step kind
   or computer.
2. **One approval system:** `ask_owner_first` creates a row of `kind = 'step'` in
   the existing `approvals` table (migration 27), using the same passkey proof,
   canonical digest over all shown facts, 24-hour expiry, push notification, Inbox
   entry, and chat card. There is no **Always allow** for `step` approvals on any
   layer (UI, API, proof service, or Hub store).
3. **One-step grant:** Answering **Allow once** creates a single-use grant bound
   to the exact bot, chat, run, computer, and kind. It lasts 10 minutes from when
   the bot resumes (not from when the owner taps), and resuming marks the screen
   as needing a fresh look (`needs_look = 1`) before any changing screen call is
   sent. The grant is spent atomically in the Hub transaction right before the
   call is dispatched, so two parallel calls cannot share one grant. A grant also
   ends when the bot asks a new question for the same computer, when the run
   stops, or when the run ends. If a pause lasts past the 10 minutes, the bot
   must ask again.
4. **Screen safety net (Hub):** Before dispatching a changing screen call, the Hub
   checks the target against the last look for that `(machine, run)`. Only button
   and menu-item rows whose labels match the word lists in
   `packages/cloud/src/ask-first/labels.ts` (EN, ZH, JA, ES, FR, DE, PT, KO) are
   stored — never page text, field values, or password fields. A label can imply
   more than one kind (for example `"Send payment"` is both `pay` and `send`), and
   a matching grant for any kind in the set satisfies it. `run_steps` checks every
   step in its list; one grant covers one matching step, so a batch with two or
   more matching steps is refused and told to split. Refusing the same call twice
   in a row tells the bot to stop and report instead of looping.
5. **Recursive delete net (Hub):** For `run_exec`, the Hub parses the argument
   list (`cmd` and `args`, never shell text) and checks `rm -r`/`-R`/`--recursive`,
   `find -delete`, `git clean` with `-f` and `-d`, and the wrappers `sudo`, `env`,
   `nice`, and `xargs`. Free without asking: temporary folders (`/tmp`, `/var/tmp`),
   folders created by this run, and well-known regenerated folders
   (`node_modules`, `dist`, `build`, `target`, `.next`, `.turbo`, `.cache`,
   `coverage`, `__pycache__`, `.venv`) when the path has no `..`, is not a known
   symlink target, and is not at the top of home or disk. This is a narrow
   exception to the deny-list rule in
   [v1-local-permissions.md](./v1-local-permissions.md).
6. **Routines:** Nobody is watching a scheduled run, so `ask_owner_first` waits in
   the Inbox with a push notification and releases the screen lease while waiting
   (per PR 1).
7. **Honest records:** The Deck and chat show **Allowed once, from this Mac** (or
   the answering device name). A step says **Allowed once — didn't use it** only
   when no changing screen call with an unknown target and no matching command
   went to that computer after the allow. Otherwise it shows **Allowed once**.
8. **Older computers:** All parsing, matching, and grant enforcement happen at the
   Hub from existing `tools/call` arguments and results, so older desktop nodes
   keep working without an update.

## Honest limits (what this does not catch)

This safety net is a net, not a wall:

- **Pixel-only `(x, y)` clicks without element frames:** When `get_window_state`
  returns `tree_markdown` (the driver's default) or `get_desktop_state` returns
  only a screenshot, `(x, y)` coordinates cannot be mapped to a button label. The
  call goes through and is recorded so the grant is never falsely marked unused.
- **`run_script`:** Arbitrary JavaScript passed to `cua-driver`'s `run_script`
  cannot be inspected statically by the Hub.
- **Truncated trees and unlabeled widgets:** `cua-driver` caps `get_window_state`
  at 250 elements by default; elements outside the tree, custom canvas buttons, or
  labels outside the word lists are not caught.
- **Symlinks on the computer:** The Hub cannot resolve symlinks on the remote
  filesystem. Paths containing `..` require a delete grant, but a symlink inside
  a seemingly safe path (or created before the run) cannot be resolved by the Hub.
- **Arbitrary scripts/programs:** `python -c ...`, `sh -c ...`, or a custom binary
  that deletes files or calls a payment API is not parsed as a recursive delete or
  screen click.
- **Shortcuts and Enter:** `get_window_state` exposes no explicit focused-element
  flag, so Enter / `cmd+Return` only trigger when the last look's app/window title
  and matched button labels clearly indicate a payment or message form.
- **Browser dialogs:** `browser_dialog` `accept` carries no button label from the
  page, so it is treated as an unknown target.
