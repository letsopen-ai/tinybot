# v1 local permissions

**19 December 2026 (Asia/Shanghai).**

After trying the Mac app, the owner replaced the earlier local permission model
with a deny list. Everything the user has not explicitly forbidden is allowed.
This entry replaces the 18 December entry and the corresponding rules in design
v7 §5.2 and §7.3.

## v1 model

- **Files:** one on/off switch, on by default. `fs_list`, `fs_read` and
  `fs_write` accept any absolute path or `~/` path. A path is refused only when
  it is inside a folder on the user's denied list, checked after resolving
  symlinks, `..`, letter case and not-yet-existing targets. Listing a parent
  such as `~` is allowed; a denied child can appear by name but cannot be
  opened. tinybots' own data folder, which holds its key and these settings, is
  a fixed rule that the file tools always refuse. No file deletion tool; one
  call stays within 1 MiB.
- **Denied folders:** start with the existing credential paths (`~/.ssh`,
  `~/.codex`, `~/.claude`, `~/.aws`, Keychains and the other credential
  folders) as ordinary visible entries the user can remove. There is no
  separate invisible hard-coded reject.
- **Commands:** one on/off switch, on by default. `run_exec` accepts any
  command found on PATH or an absolute path. `cwd` is optional, defaults to the
  home folder and may be any folder that is not denied. The denied command list
  starts empty. A command is refused by its name as given, its file name and
  its resolved target, so a symlink or absolute path does not get around it.
  An argument that is itself a path inside a denied folder is refused, and for
  `sh`/`bash`/`zsh`/`env`-style wrappers a denied command word or denied folder
  path in the script or arguments is refused. This is a guard against ordinary
  use, not a sandbox.
- **Refusals:** tell the bot plainly that the user has forbidden this on this
  computer and that it must not look for another way around it.
- **Screen, Codex, Claude:** keep their switches and current defaults (off).
  Codex and Claude may work in any folder that is not denied and keep their own
  sandbox options.
- **Settings:** a fresh install writes `settings.toml` with these defaults.
  A broken or unreadable file, or a file that disappears while the app runs,
  turns everything off with a clear message. An existing old-format file is
  backed up beside the new one and converted once: screen, Codex, Claude,
  limits and timeouts are kept; the old folder and command lists are dropped;
  Files and Commands are turned on. The window shows a one-time notice saying
  what changed. Rules are read on every call. Only the local window or a hand
  edit can change them; nothing from the Hub can.
- **Cloud and compatibility:** the existing per-bot Off/Ask/Allow choice in the
  web app, Stop, Pause, the audit log, output limits and timeouts keep working.
  A new node works with the currently deployed Hub and a new Hub works with the
  old node. Stop distinguishes a call stopped while running (reported as
  `cancelled`, logged as `stopped`, and described to the bot as possibly partly
  finished) from a call refused before it started (reported and logged as
  `paused`, “was not run”). The local audit log records a content-free summary
  using a per-tool allowlist: paths and command names, `fs_write` path and size,
  lengths for typed text and agent prompts, only named non-printing keys or
  modifier chords for key presses, and only the program name and argument count
  for `run_exec`.
- **macOS Full Disk Access:** tinybots is not sandboxed; bots can open
  everything on the Mac except the blocked folders. Without Full Disk Access,
  macOS blocks bots from some folders, such as Desktop, Documents and Mail. On
  first launch, before pairing, tinybots shows a short three-step first step
  explaining why it wants Full Disk Access. The user opens System Settings at
  Privacy & Security > Full Disk Access, switches tinybots on (or adds it with
  `+` from Applications), and returns; tinybots rechecks when the window comes
  to the front and continues by itself. A "Not now" option skips the step. If
  System Settings was opened from that step and access is still missing, the
  window says macOS may need tinybots to reopen and offers Reopen tinybots. A
  Full Disk Access row with its state stays at the top of the Files card,
  including for already paired computers. Without it the app works; a file
  refused by macOS gives the bot and the user a message naming Full Disk
  Access. The state is checked without raising any macOS prompt, behind the
  same injectable permission interface used by tests.

## Deferred: approval per bot and computer

The Off/Ask/Allow choice exists only for connector tools; computer tools do not
use it. A computer tool is allowed whenever the bot may use that computer and
that computer's local switches and deny lists permit the call. Asking for
approval separately for each bot and each computer is deferred for v1 under the
owner's “keep local permissions simple” decision.

**Narrow Hub exception (PR 2):** The Hub's ask-first gate
([ask-first.md](./ask-first.md)) requires an owner **Allow once** before
recursive deletes via `run_exec` (`rm -r`, `find -delete`, `git clean -fd`,
including through `sudo`/`env`/`nice`/`xargs`) outside temporary folders,
folders created by the run, and safe regenerated folders such as `node_modules`
or `dist`. Local deny lists still run first and are never weakened.

## Consequences

Turning Files or Commands on allows broad local access until the user lists
specific folders or commands to deny. A program a bot runs can still reach a
denied folder or start a denied command by itself, so the lists prevent
ordinary use and are not a lock. The settings window says this plainly.
