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
   the existing `approvals` table (migration 27–28), using the same passkey proof,
   canonical digest over all shown facts, 24-hour expiry, push notification, Inbox
   entry, and chat card. There is no **Always allow** for `step` approvals on any
   layer (UI, API, proof service, or Hub store). A passkey reset cancels unused
   step grants and closes pending step approvals (dropping push notifications and
   updating Inbox). `consumeStepGrant` requires `proof_type IS NOT NULL`, and
   `closeUnprovenApproval` covers both `connector` and `step` approvals. Only one
   pending step approval is allowed per run (`one question at a time; wait for the
   answer`); a second ask while one is pending is refused atomically instead of
   orphaning the first. `createApproval` also refuses a step approval for a run
   already recorded in `step_ended_runs`, so a stop racing with an ask leaves no
   orphan card. Any step approval ended without a decision (`cancelled`,
   `expired`, or run end) closes the row, drops its push notification, updates
   Inbox, and wakes its parked tool. When the owner answers, `approval.resolved`
   is emitted immediately so other devices close the card (even if paused or if
   `activateStepGrant` fails), and updated again once `grantExpiresAt` is set.
3. **One-step grant:** Answering **Allow once** creates a single-use grant bound
   to the exact bot, chat, run, computer, and kind. It lasts 10 minutes from when
   the bot really resumes (never while the run is paused), and resuming marks the
   screen as needing a fresh look (`needs_look = 1`) before any changing screen
   call is sent. The grant is spent atomically in the Hub transaction right before
   the call is dispatched, so two parallel calls cannot share one grant. A grant
   also ends when the bot asks a new question for the same computer, when the run
   stops, when the run ends, or on a passkey reset. If a pause lasts past the
   10 minutes, the bot must ask again.
4. **Screen safety net (Hub):** Before dispatching a changing screen call, the Hub
   checks the target against stored looks for that `(machine, run, window)`
   (keeping the 5 most recent windows per run so switching windows does not wipe
   earlier matches). Only button, menu-item, and link rows whose labels match the
   word lists in `packages/cloud/src/ask-first/labels.ts` (EN, ZH, JA, ES, FR, DE,
   PT, KO) are stored — never page text, field values, or password fields. Links
   count only for strong `pay`, `delete`, and `account` phrases, never `send`
   words or single soft verbs. Strong action phrases run before false-alarm guards
   using Unicode-aware boundaries; verb plus short object phrases are covered
   across all 8 languages; curly apostrophes, trailing shortcuts (`⌘↩`, `⌘⌫`),
   counts (`(3)`), and currency tags (`(USD)`) are normalized; dialog/composer
   openers (`Reply`, `Forward`, `Share`, `Checkout`, `Book`, `Transfer`, `Tip`,
   `Drop`, including French `transférer`) and bare `Comment` do not trigger alone
   (`Post comment`, `Add comment`, and `Submit comment` do); and
   `Edit > Delete` is suppressed only when the app is known to be an exact
   text/code editor (never when `appName` is missing, never on standalone Delete
   buttons, and never on messaging apps). A label can imply more than one kind
   (for example `"Send payment"` is both `pay` and `send`), and a matching grant
   for any kind in the set satisfies it.
   - `since` diffs (including `run_steps` `observe` results) merge into the stored
     look for the same window instead of dropping earlier matched rows. A
     screenshot-only read (`include_accessibility_tree: false`) never replaces a
     stored tree. Only a full, untruncated, unfiltered read (no `query`,
     `max_depth`, `max_elements`, truncation, or `reindexed:` diff) can treat an
     unmapped token as `knownSafe`.
   - `run_steps` checks all three documented forms (`{tool, args}`, `{tool, ...}`,
     and `{<tool>: args}`), inherits batch defaults (`app`, `window`, `pid`,
     `window_id`), resolves the stored look per step (`token` snapshot →
     `window_id` → batch default; never falls back to another window when a
     snapshot or window is named and missing), matches `role`/`name`/`nth`
     targets (including case-insensitive substrings; differing `app`/`window`
     returns `unknown`), and marks unreadable forms `unknown`. One grant covers
     one matching step; a batch with two or more matching steps is refused and
     told to split.
   - Changing tools covered include `click`, `double_click`, `right_click`,
     `invoke_menu`, `set_value`, `drag`, `type_text` (any newline `/[\r\n]/`),
     `press_key`, `hotkey` (including bare `["enter"]`; known-safe focused
     elements stay free), `browser_click`, `browser_type` (any newline or submit
     option), `browser_pointer`, `browser_select`, `browser_dialog` (`accept`),
     `run_steps`, `run_script`, and `element_index` targets. Any unlisted
     non-readonly screen tool counts as `unknown` so `"didn't use it"` is never
     falsely shown.
   - Refusal counts are keyed per `(run, machine)` by normalized label and kinds,
     so alternating between `element_token`, `(x, y)`, and `role`/`name` still
     reaches the second-refusal stop-and-report message instead of looping.
   - Coordinate conversion: `cua-driver` element `frame` values (`x, y, w, h` in
     screen points) are converted to window-local screenshot pixels using
     `window_bounds` and `screenshot_scale` (preferring
     `screenshot_width / window_bounds.width` when both are present so
     `max_image_dimension` downscaling is reflected). When `screenshot_frame_valid`
     is `false`, bounds or scale are missing, or on `from_zoom` /
     `scope: "desktop"` clicks, `(x, y)` is treated as `unknown`.
5. **Recursive delete net (Hub):** For `run_exec`, the Hub parses the argument
   list (`cmd` and `args`) and also inspects simple `sh`/`bash`/`zsh`/`dash -c`
   (including `-lc`) scripts split on `;`, `&`, `|`, `&&`, `||`, and newlines.
   It strips leading shell keywords (`if`, `then`, `elif`, `else`, `do`, `while`,
   `until`, `for ... in`), `!`, `{`, `(`, and `VAR=val` assignments, looks inside
   `$(...)` and backticks, and parses `eval` arguments as scripts. `cd DIR`
   updates the working directory only when joined by `&&`; across `;`, `||`,
   `&`, `|`, or newlines, relative targets must be safe from both the previous
   and new folders. It checks `rm -r`/`-R`/`--recursive`,
   `find -delete`, `find -exec`/`-execdir`/`-ok`/`-okdir rm -r`, `git clean` with
   `-f` and `-d` (properly skipping `-e` / `--exclude` patterns), Windows
   `rmdir /s`, `rd /s`, `cmd.exe /c rmdir /s`, and
   `powershell -Command "Remove-Item -Recurse ..."`, and the wrappers `sudo`
   (skipping `KEY=VAL`), `doas`, `exec`, `env` (applying `-C`/`--chdir` and
   parsing `-S`), `nice`, `timeout`, `nohup`, `command`, `time`, and `xargs`
   (recursive `rm` under `xargs` always asks, even with prefix paths). Backslash
   path separators are normalized when checking `..`. If a recursive delete inside
   `-c` uses quotes, variables, globs, or command substitutions that hide its
   target, it asks. Free without asking: temporary folders (`/tmp`, `/var/tmp`),
   folders genuinely created by this run (`mkdir` without `-p` that exited with
   `exit_code: 0` — never `fs_write`, never home/disk/volume tops), well-known
   regenerated folders (`node_modules`, `dist`, `build`, `target`, `.next`,
   `.turbo`, `.cache`, `coverage`, `__pycache__`, `.venv`) and anything inside
   them (including a plain trailing `/*`) when the path has no `..`, is not a
   known symlink target, and the regenerated ancestor is not at the top of home,
   `/root`, disk, or a volume (`/Volumes/<vol>/...`, `/mnt/<vol>/...`,
   `/media/<vol>/...`, `C:\Users\<user>\...`), and exact lock files
   (`package-lock.json`, `pnpm-lock.yaml`, `yarn.lock`, `bun.lock`,
   `bun.lockb`, `Cargo.lock`) inside a project folder. Late look or `mkdir`
   results arriving after a run ends are ignored (`step_ended_runs`). This is a
   narrow exception to the deny-list rule in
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
- **Arbitrary scripts/programs:** `python -c ...`, `node -e ...`, complex shell
  scripts beyond plain pipelines (heredocs, functions, `eval`, command chains
  inside PowerShell beyond simple `Remove-Item -Recurse`), or custom binaries
  that delete files or call a payment API are not parsed statically. Simple
  `sh -c` recursive deletes with variables/globs/substitutions ask instead of
  guessing.
- **Unlisted Windows/shell delete aliases:** Less common commands (`robocopy
  /purge`, `shred`, `wipe`, `srm`, `gio trash`, `rm` invoked through a custom
  wrapper script) are not statically intercepted.
- **Shortcuts and Enter:** `get_window_state` exposes no explicit focused-element
  flag, so Enter / `cmd+Return` only trigger when the last look's app/window title
  and matched button labels clearly indicate a payment or message form (and the
  target token is not a known-safe non-submit element).
- **Multi-window `run_steps`:** Only the 5 most recent windows per `(machine,
  run)` are retained, and a `run_steps` call looks up the snapshot/window
  referenced by its call-level args or token.
- **Browser dialogs:** `browser_dialog` `accept` carries no button label from the
  page, so it is treated as an unknown target.
