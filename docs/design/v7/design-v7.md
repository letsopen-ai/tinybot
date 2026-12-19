> Repository note. This is a complete English translation of the locked design dated 10 December 2026. The translation does not change decisions, shorten the design, or bring it up to date. The Chinese source is not in this repository. Where the [16 December 2026 addendum](../addendum-2026-12-16.md) supersedes a point, the [docs index](../../README.md) says so. This translation leaves that point as it was locked.

# tinyBot design v7: Cloudflare cloud + multiple desktop nodes (embedded private cua-driver daemon) + local permission settings

An open-source, self-hosted personal assistant with multiple bots. The agent loop and the data live in the user’s own Cloudflare account. Each computer the bots should use (N machines; macOS, Windows and Linux may be mixed) runs one tinyBot desktop program (Rust, called the node below). That program connects outbound to the same Hub. cua-driver is packaged with the program. The program itself starts cua-driver as a private child process, and the child inherits the program’s system permissions. A bot names the machine it should act on with one `machine` parameter. What each machine can do is decided only by the permission settings on that computer. The Hub knows only the tool list each machine reports.

Markers: **[Recommended]** is this document’s default approach. **[Needs verification]** means the evidence is not strong enough to treat the item as an existing capability. **[Awaiting Chen’s lock]** means Chen needs to decide it (every L decision is already locked; see section 13). [E1] / [P1] / [T1] point at the [sources](#16-sources).

## 1. One-page conclusion

| Who | Where it runs | What it does |
| --- | --- | --- |
| Worker + PWA | The user’s Cloudflare account, on their own domain | HTTPS entry, device login, chat PWA |
| Hub DO | Same account, one singleton Durable Object | Primary data and memory (SQLite), the machine registry and a cache of each machine’s reported tool list, the Tool Broker (the only place that may dispatch a tool), N node connections and a queue per machine |
| Bot DO × N | Same account, one per bot | The Pi harness runs the agent loop. The model uses an API key the user brings (BYOK). Every tool is a stub that is sent to the Hub |
| Desktop node (the tinyBot desktop program, Rust) | One GUI program on each computer given to the bots, plus the cua child process it starts | Outbound WSS to the Hub. Enforces the local permission settings. **Starts and supervises the private cua-driver daemon** (click, type, screenshot, agent cursor). Reads and writes any path outside the user's denied folders. Runs any command outside the local denied list and the local agent CLI. Audit log. Tray indication and stop |

> **[Recommended]** — Trust boundary
>
> 1. **The Cloudflare account is the trust root.** Whoever holds the account can read every chat and every memory, and can operate online nodes within the range each machine’s local settings allow. Turn on two-factor authentication for the account. Use a least-privilege API token.
> 2. **The `settings.toml` on each computer is that computer’s only source of permission and its only enforcement point.** Files and Commands start on; Screen, Codex and Claude start off. Switches and deny lists can change only on that machine. The Hub stores no copy of any permission. It only caches the tool list the node reports (the result of `tools/list`). Even if the cache is stale, the node still rejects a call that is not open, locally. The protocol has no message that changes settings, and no arbitrary command.
> 3. **Machines cannot reach each other.** There is no node-to-node channel. The Hub only makes one-way “Pi → one node” calls. The `machine_id` on every frame must match the connection’s identity.
> 4. **The project operates no service, collects no telemetry, and never touches any subscription credential.**

> **[Recommended]** — Main decisions
>
> - **Multi-machine connection.** Each node has one outbound WSS (TCP 443 is enough). The Hub holds N connections. Do not use Tunnel, Tailscale, or an inbound endpoint (6.1).
> - **cua-driver embedding.** The official embedded private daemon. The tinyBot GUI program itself starts `cua-driver serve --embedded` and connects through a private socket and an MCP proxy. The tool set is complete, including the overlay. On macOS, permission is granted to tinyBot only once. Pin a git revision. On the development side, follow upstream daily (section 7).
> - **The tool list is the capability.** The node reports the tools that are currently open on connect, on reconnect, and when the local settings change. The Hub only caches that list in order to assemble tools and list machines (6.3).
> - **Addressing.** The model sees **one** tool definition. Each tool gains one extra `machine` parameter. The machine list and online status are written into the system prompt (6.3).
> - **Protocol.** A thin envelope (`t`, `m`, `id`) carries an unchanged MCP `tools/call`. The Hub does not interpret cua tool semantics (6.4).
> - **Memory is written automatically** (section 4). **Desktop permission is permanent.** Each machine is paired and approved once (section 5). **Models** are cloud BYOK. Subscription quota is used only through the local CLI (section 8). **The cloud gets no shell** [P1][P4].

## 2. System architecture

**Figure 1. Overview: one Hub, N machines.**

The PWA reaches the Hub DO and one Bot DO per bot through the Worker. The Bot DO calls the model with BYOK. The Hub calls remote HTTP MCP directly and only caches each machine’s tool list. On each of three machines, the tinyBot main process starts its own private cua-driver daemon and opens one outbound WSS to the Hub. There is no channel between machines.

| Piece | Labels in the figure |
| --- | --- |
| PWA | Phone or desktop browser |
| Model provider | BYOK · the main cost |
| The user’s own Cloudflare account | Trust root: the Cloudflare account (2FA · least-privilege token) |
| Worker | Own domain · PWA · login |
| Secrets | BYOK keys and similar |
| Bot DO × N | Pi harness. RPC to the Hub |
| Hub DO | SQLite · memory · machines table. Tool Broker · a queue per machine. Each machine’s reported tool list (cache only). No permission copy is stored |
| Remote HTTP MCP | Called directly by the Hub |
| mbp · macOS · tinyBot | node logic (Rust): `settings.toml` · audit · tray. Private cua-driver daemon (child): `serve --embedded` · inherits tinyBot’s permission |
| win · Windows · tinyBot | node logic (Rust): `settings.toml` · audit · tray. Private cua-driver daemon (child): a signed-in desktop session is required |
| nuc · Linux (preview) | node logic (Rust): `settings.toml` · audit · tray. Private cua-driver daemon (child): X11; on Wayland, a portal permission per session |
| Connections | Outbound WSS on port 443 · one per machine · reports the tool list. Green means the connection starts at the arrow’s origin (the PWA and the nodes are both outbound) |
| Crossed links | There is no channel between machines. A node connects only to the Hub. The Hub only makes one-way Pi → node calls |

Figure 1 caption. Overview. The cloud has no path into the user’s network. Each machine installs only one tinyBot (cua-driver is distributed with the package and is started directly by the tinyBot main process; an outside process cannot connect in). When one node is offline, only that machine’s tools are unavailable. Chat, memory, remote MCP, routines and the other machines continue as usual.

**One run.** The PWA sends a message (or a routine fires) → the Hub starts a run in the Bot DO, attaching memory, machine online status, and one tool definition merged from each machine’s tool list → the model requests a tool (with `machine`) → the Hub releases it or waits for approval under Off/Ask/Allow, and sends it to remote MCP or to that node → the node decides from the local settings and executes → the result returns along the same path, and the reply is pushed to the PWA.

## 3. Component list

| Component | Responsibility | Why it has to exist |
| --- | --- | --- |
| Worker | Entry on the user’s own domain. Static PWA. Device-cookie check. Forwards the PWA and node WebSockets to the Hub | The only HTTP entry on Cloudflare |
| Hub DO | SQLite: devices, bots, memory, routines, approvals, actions, usage, the machine registry and the tool-list cache. Tool Broker: Off/Ask/Allow, approval, routing by `machine`, a queue per machine. An alarm fires routines | One strongly consistent writer for primary data and for approval. One Hub is enough for a single user [F3] |
| Bot DO (Pi harness) | One per bot. Pi Durable runs the loop inside the DO. The transcript is stored in the DO SQLite `pi_*` tables. After eviction, an alarm wakes it and it continues [P1] | The agent loop must have somewhere to run. One object per bot isolates failure and context |
| Desktop node (Rust) | One GUI main process per machine: outbound WSS, pairing keys, local permission settings, the cua host (starts and supervises the private cua-driver daemon), file and command executors, audit log, tray | Workers cannot reach a computer behind NAT and cannot spawn a process [F1]. Computer use must run on the machine. The local line of defence must sit somewhere the cloud cannot change |
| cua-driver (library) | The computer-use engine. A `cua-driver` executable built from a pinned revision is signed and distributed inside the tinyBot installer. The tinyBot main process starts it with `serve --embedded` [E2][E6] | Writing desktop automation for three platforms ourselves is not realistic. It does not call a model API [U1] |
| PWA | Chats (one timeline per bot), Routines, Connections (remote MCP, the machine list), Settings (including memory management) | The only user interface |
| Keys | Workers Secrets: the BYOK key, the session-signing key, the bootstrap hash, the connector master key. Hub SQLite: connector tokens (encrypted), node public keys. Each machine’s key store: the node private key | A key stays on the side that uses it. Local CLI credentials are never touched |

### 3.1 Boundary of the cloud Pi harness

The Pi harness has no CLI or TUI [P1]. pi-durable’s read, write, edit and bash can run only through an `ExecutionEnv` supplied by the caller [P4]. `Workspace` is a virtual file system inside DO SQLite, and `exec` is not a shell [P2][P3]. **v1 does not use Workspace and does not add a Container.** Files on the user’s computer are reached through any path outside the local denied folders. Shell-like work is handed to commands on that node (any command not denied) or to the local agent CLI. The only model-visible tools Pi has are broker stubs (L-workspace).

**Explicitly not used:** Container / Sandbox, Workspace, D1, KV, Queues, Workflows, R2, Cron Triggers (a DO alarm is enough), a vector database, AI Gateway, Cloudflare Access (optional, off by default), any inbound tunnel or VPN, one DO per machine, and a separately installed CuaDriver.app.

## 4. Memory (automatic)

| Question | Approach |
| --- | --- |
| What is stored | Preferences (“reply in Chinese”), stable facts (“the main machine is mbp”), conventions (“this repository uses pnpm”). One sentence each, ≤ 300 characters |
| What is not stored | Passwords, keys, tokens, verification codes, card numbers or identity-document numbers. One-off task details. Third-party content inside screenshots, files or tool results (unless the user explicitly says “remember this”) |
| Who decides | **The model calls a tool during the turn:** `memory_save { text, kind: preference\|fact\|convention, scope: bot\|global, replaces? }` and `memory_forget { id }`. No separate extraction model is run |
| Who checks | The Hub. A rule filter (key prefixes, high-entropy strings, verification codes, the word “password” followed by a value) rejects on a hit **[Needs verification: false-positive rate]**. Canonical-form deduplication. ≤ 200 items per scope. Semantic deduplication is done by the model with `replaces` |
| Where it is stored / how it is injected | Hub SQLite `memories(id, scope, bot_id, kind, text, source_msg_id, created_at, updated_at, deleted_at)`, bot scope by default. At the start of a run, global memory plus this bot’s memory is placed in the system prompt, about 4k tokens. Above that, select with FTS5 **[Needs verification]**, otherwise take the most recent N. No vector database |
| Visibility and management | The chat shows “Remembered: … · Undo” and “Forgotten · Restore”. PWA Settings → Memory can list, edit, delete and show the source. Each bot has an automatic-memory switch (on by default). A soft delete is physically deleted after 30 days |

## 5. Desktop node: permanent authorization and local settings

Everything below is **independent per machine**. Each computer has its own pairing key, its own `settings.toml`, its own audit log, and its own tray “Stop”.

### 5.1 Permission lifecycle (each machine)

1. **Pairing.** PWA “Add machine” creates a one-time pairing short code (10 minutes, only the hash is stored) → the user types it into the tray on this machine → the node generates an Ed25519 key pair and submits the public key, platform and hostname.
2. **The PWA approves once.** Connections shows “Machine awaiting approval”. On approval, confirm the **name** (the hostname by default, normalised to a short name such as `mbp`, 6.2) and choose which bots may use it (all of them by default). This is the cloud’s only machine switch, and it can only make the range smaller.
3. **Review local rules in the tray.** Files and Commands start on; Screen, Codex and Claude start off. Denied folders start with the credential paths as visible removable entries; denied commands start empty. The first time Screen is turned on under macOS, tinyBot itself requests Accessibility and Screen Recording (7.4).
4. **It stays valid.** After that, whenever the machine is online and the node is running, an allowed bot may use the tools that are currently open. There is no lease and no per-action local confirmation. Machine tools default to Allow on the Hub (the user may change one bot × one machine to Ask).
5. **Revocation.** Turning a switch off or adding a denial on the machine takes effect immediately (the node rejects locally and reports the tool list again). Tray “Unpair” deletes the local private key. PWA “Remove machine” invalidates that public key and sends `revoked`. Only this machine is affected.

> **[Recommended]** — No lease: what stands in its place
>
> 1. **Local permission settings** (5.2). Files and Commands start on; Screen, Codex and Claude start off. Denied folders start with the credential paths; denied commands start empty. The cloud cannot change them and holds no copy.
> 2. **Local audit log.** One line per action, recording what was done (paths, command names, sizes and lengths), never file content, typed text, agent prompts or command arguments. The user can read it at any time in that machine’s tray under “Recent activity”.
> 3. **Visibility and one-action stop.** On macOS the agent-cursor overlay shows where the bot is clicking (it does not move the real mouse). While an action is running, the tray changes colour and shows “tinyBot is in control (bot name)”. The first action after more than 10 minutes idle raises a system notification. “Stop” cancels that machine’s in-flight actions, ends the child processes (including the cua daemon, 7.2), and enters **pause** until the user clicks “Resume” on that machine. A call refused before it starts is reported as `paused` (“was not run”); a call stopped while running is reported as `cancelled`, logged as `stopped`, and the bot is told it may have partly finished and to check before repeating it.
> 4. **The protocol has no shell.** Commands run directly with local deny-list checks, and the protocol cannot change any local rule.

> **[Recommended]** — Routines using a machine
>
> **Allowed**, under the same local settings. The audit record and the action are marked `origin=routine`. If the target machine is offline, that step is skipped and **not queued** (a delayed desktop action would land on a screen that has already changed).

### 5.2 Local permission settings

Each machine has one `settings.toml` (the operating system’s standard config directory), written with defaults on a fresh install. The tray reads and writes it. After a hand edit, click “Reload”. If it is missing, cannot be read, fails to parse or disappears while the app runs, **treat everything as off** with a clear message. An old-format file is backed up beside the new one and converted once, keeping Screen, Codex, Claude, limits and timeouts and turning Files and Commands on; the window shows a one-time notice. It is this machine’s **only source of permission and only enforcement point**. Every call is judged against the file as it stands. After a change, the node reports the tool list again (6.3). The Hub sees only “which tools are open”. It does not see paths, the denied folders or the denied commands, and there is no message that changes settings.

On macOS the first launch before pairing shows a short Full Disk Access first step: tinyBot is not sandboxed, so it explains that bots can open everything except blocked folders and that without Full Disk Access macOS blocks bots from some folders, such as Desktop, Documents and Mail. It gives three numbered steps: open System Settings at Privacy & Security > Full Disk Access, switch on tinyBot (or add it with `+` from Applications), then come back; it continues by itself once granted. “Not now” is quieter than the main button, and “Reopen tinyBot” appears only after System Settings was opened from there and access is still missing. A Full Disk Access row with its state sits at the top of the Files card, also for paired computers. Without it the app works, and a file refused by macOS names Full Disk Access to the bot and the user.

| Group | Fields (only what is necessary) | Meaning · effect on the tool list |
| --- | --- | --- |
| Screen | `enabled` (default false) | When on, tinyBot starts the private cua daemon and reports its cua tools (including overlay tools). When off, it stops the daemon and does not report them. There are no per-app rules in v1; macOS permissions are handled in 7.4. |
| Files | `enabled` (default true); `deny` (list of folders/files, default credential paths) | When on, report `fs_list`, `fs_read` and `fs_write`. Any absolute path or `~/` path is accepted unless it is inside a denied folder, checked after resolving symlinks, `..`, letter case and not-yet-existing targets. Listing a parent is allowed; a denied child appears by name but cannot be opened. Default entries are `~/.ssh`, `~/.codex`, `~/.claude`, `~/.aws`, Keychains and similar credential paths as ordinary visible entries the user can remove. tinyBot's own data folder, which holds its key and settings, is a fixed rule the file tools always refuse. One call is ≤ 1 MiB. Deletion is not offered |
| Commands | `enabled` (default true); `deny` (list of command names, default empty); `timeout_min` | Report `run_exec` when `enabled` is set. Any command found on PATH or an absolute path may run unless denied. See “Relationship to having no arbitrary command” below |
| Local agent CLI | `codex`, `claude` (one boolean each); `timeout_min` | Whichever is on is the one that is reported: `agent_codex`, `agent_claude` (5.3). Two separate tools. The tool list itself states the switches, so nothing else needs to be reported |
| Resources | `concurrency` | How many actions this machine may run at once, default 1. Screen actions are always serial. Above the limit, the node returns `busy` locally (6.6). No CPU or memory quota |

> **[Recommended]** — Relationship to “no arbitrary command”
>
> The only command tool is `run_exec { cmd, args[], cwd }`. Any command found on PATH or an absolute path runs unless refused by the local deny list. Matching covers the name as given, its file name and its resolved target, so an absolute path or symlink does not get around it. The node execs directly and **does not go through a shell**. An argument that is itself a path inside a denied folder is refused; for `sh`/`bash`/`zsh`/`env`-style wrappers, a denied command word or denied folder path in the script or arguments is refused. `cwd` is optional, defaults to the home folder and may be any folder that is not denied. On timeout, kill the process tree. stdout and stderr are returned truncated.
>
> Tell the user plainly that a program a bot runs can still reach a denied folder or start a denied command by itself, so the lists prevent ordinary use and are not a lock. Refusals tell the bot the user has forbidden it on this computer and not to look for another way around it. The window says this plainly.

```toml
# settings.toml — one per machine, editable only on that machine;
# the cloud can see only the tool list generated from it
[limits]
concurrency = 1

[screen]
enabled = false

[files]
enabled = true
deny    = ["~/.ssh", "~/.aws", "~/Library/Keychains", "/Library/Keychains"]

[commands]
enabled     = true
deny        = []                      # empty: everything not listed is allowed
timeout_min = 10

[agents]
codex       = false
claude      = false
timeout_min = 30
```

A fresh install writes these defaults. A broken, unreadable or disappearing
file turns everything off with a clear message. An old-format file is backed up
beside the new one and converted once: Screen, Codex, Claude, limits and
timeouts are kept, the old folder and command lists are dropped, and Files and
Commands are turned on. The window shows a one-time notice saying what
changed.

### 5.3 Local agent CLI tools

The bot sees `agent_codex { machine, task, cwd: "/absolute/path" }` and `agent_claude {…}` (present only on a machine where that tool is on). When the target machine’s node receives the call: (1) check the matching switch, that `cwd` is an existing folder that is not denied, that the node is not paused, and that concurrency is not exceeded; (2) find the official binary on PATH and run it non-interactively from a fixed template, `codex exec …` / `claude -p …` [C2][T1]. `task` is passed only as prompt text. Permission and sandbox parameters come from the local template and use the strictest non-interactive settings **[Needs verification: the exact flags, and “writes are confined to cwd”]**; (3) inherit the user environment so the CLI can find its own login state. The node **does not read, copy or upload** any credential, and it never triggers a login; (4) return the final output (truncated) and the exit code. The full log stays on the machine.

> **[Needs verification]**
>
> Once the work is delegated, the boundary is that CLI’s own sandbox and permission settings, not tinyBot’s folder list. How a long task (tens of minutes) resumes after the DO is evicted is part of G-pi.

### 5.4 Inside the node

**Figure 2. Inside the desktop node: the tinyBot main process and the cua child processes it starts directly.**

A cloud frame passes the protocol gate and the local permission settings first, then is dispatched to the file executor, the command executor or the cua host, and an audit line is written. The cua host lives inside the tinyBot main process and directly starts two child processes: a stdio MCP proxy and the private cua-driver daemon. The proxy connects to the daemon over a private socket. The daemon executes tools and operates the desktop. The tray changes settings only on this machine, shows status, and offers stop.

| Piece | Labels in the figure |
| --- | --- |
| Hub DO | Caches the tool list only |
| tinyBot main process (GUI program, Rust, inside the user session) | |
| WSS client | Signed challenge · heartbeat · reconnect · proxy |
| Protocol gate | `m` must be this machine · `call_id` deduplication |
| Local permission settings | The only source of permission · judged on every call. A change → report the tool list again. A failed read = everything off |
| Audit log (local) | |
| File executor | Absolute and ~/ paths · resolve symlinks, `..`, letter case and new targets · deny list · tinyBot data folder fixed refusal |
| Command executor | No shell · timeout · agent template |
| Tray UI | Settings · “being controlled” · Stop |
| cua host | `EmbeddedCuaDriverHost` · pinned revision. spawn · wait for the socket · restart a generation. Attribution self-check · telemetry off · MCP client |
| Denied folders | |
| git / cargo … | `codex exec` · `claude -p` |
| The person sitting at the computer | |
| `cua-driver mcp --embedded` | stdio MCP proxy · does not execute tools |
| `cua-driver serve --embedded` | Executes every tool · overlay · inherits permission |
| Desktop and app windows | AX · screenshot · background input · cursor |
| Child processes | Spawned directly by the tinyBot main process (not through `open` or LaunchServices). They exit when the main process exits |
| Links | stdio JSON-RPC between the host and the proxy. spawn · liveness pipe to the daemon. socket from the proxy to the daemon |

Figure 2 caption. Inside the node. A cloud frame can travel only “gate → local permission settings → executor”. Settings can be changed only by the tray on this machine. cua’s two child processes are started only directly by the tinyBot main process, and tools execute only inside the private daemon.

- **Run identity.** A GUI program inside the logged-in user session (on macOS, a signed and notarised `tinyBot.app`, started as a login item; on Windows, started at login; on Linux, a systemd user unit). The node logic, the tray and the cua host are in the same main process. cua child processes are started only by it (7.2). On Windows, cua-driver needs a signed-in desktop session [U2], so it is not a system service. If the main process exits unexpectedly, the login item or unit restarts it.
- **Audit log.** Local JSONL, kept for 30 days: time, bot, origin, `call_id`, tool, a content-free summary of the arguments (≤ 200 characters), the local decision, the result, and the duration. The summary uses a per-tool allowlist: paths and command names are kept; `fs_write` records path and content byte size; typed text and agent prompts record only their length; key presses record only named non-printing keys or chords that include cmd, ctrl or alt/option (printable keys, including with shift only, are omitted); `run_exec` records the program name and argument count, never argument values, stdin or environment values. Unknown tools and fields record only their names, never their values. Activity uses `paused` for a call refused before it starts and `stopped` for a call stopped while running. It is not uploaded. Existing log lines are not rewritten.
- **Keys and proxy.** The private key goes in the OS key store (otherwise a 0600 file). Read `HTTPS_PROXY` and the system proxy **[Needs verification on each platform]**.
- **Signing.** macOS Developer ID signature plus notarisation. The bundled `cua-driver` executable is signed on its own first, then the whole app is signed and notarised. The signing identity must be stable, because TCC permission is recorded against it (7.4) [K2]. Windows code signing. Linux checksums. A user may also build it themselves.

## 6. Multiple machines: connection, addressing and routing

### 6.1 How they connect

> **[Recommended]** — Outbound WSS
>
> Each node connects to the Hub on its own initiative. Only TCP 443 is required. N machines are N connections hanging off the same Hub. There is no inbound port and no reachability requirement. It does not depend on UDP, Tailscale or a beta product. Apart from the node private key there is no tunnel or VPN credential. Under Clash it is enough that “the user’s own domain goes through PROXY”. Each extra machine is only one more connection and one more row in the `machines` table.
>
> **Not used:** an inbound MCP endpoint (unreachable behind NAT, and Origin checks and authentication would have to be built [M2]); a reverse tunnel (one more relay per machine); Tunnel plus Workers VPC (UDP 7844 is unstable under Clash TUN, and VPC is beta [F5]); Tailscale (it needs a Container or the unofficial tailnet-do [F6]); one DO per machine (one extra hop); a Hub that only forwards bytes (approval, queues and the action record would be lost).

### 6.2 Machine registry and identity

```text
machines(
  id         TEXT PRIMARY KEY,  -- m_<ulid>, generated by the Hub at pairing, never changes; actions and the audit record use it
  name       TEXT UNIQUE,       -- short name for the model and the UI, ^[a-z][a-z0-9-]{0,15}$, may be changed
  state      TEXT,              -- pending | active | revoked
  pubkey     BLOB,              -- the node's Ed25519 public key; cleared on revocation
  platform   TEXT,              -- macos | windows | linux
  bots       TEXT,              -- JSON array of allowed bot_id; NULL = all (the cloud's only machine switch)
  tools_hash TEXT,              -- the most recently reported tool list → tool_sets.hash
  last_seen  INTEGER
)
tool_sets(hash TEXT PRIMARY KEY, tools TEXT)   -- tool-list cache; machines with the same content share one row
bots.default_machine TEXT NULL                 -- optional, see 6.8
```

- **There is no permission column.** The Hub does not store a summary of “what this machine has turned on”. When that is needed, derive it from `tool_sets` (6.3).
- **Online or offline is not stored.** It is whether the Hub currently holds an authenticated WSS for that `id`. `last_seen` is used for “last online”.
- **Authentication.** Each connection signs the challenge `sig(nonce ‖ machine_id ‖ hub_id)`. **Rename** takes effect on the next run. The old name returns `unknown_machine`. **Revocation:** clear the public key, send `revoked` and disconnect. Pending calls fail immediately.

### 6.3 Tool-list cache, and how Pi names the target machine

Chen measured it: a local pi attached to `cua-driver mcp` has 63 tools [H1]. One namespace per machine (`mbp__click` …) would be 63 × N definitions, and going online, going offline or renaming would change the tool list and break the prompt cache. So there is only one definition, plus one `machine` parameter.

> **[Recommended]**
>
> - **Reporting.** After connection authentication, after reconnect, after the local settings change, and after a new generation of the cua daemon starts, the node sends `status` with the tool list that is **actually open at that moment** (the locally allowed part of the private cua daemon’s `tools/list`, plus the native tools) and a hash. The Hub deduplicates into `tool_sets` by hash and updates `machines.tools_hash`. This is everything the Hub knows about what a machine “can do”.
> - **It is only a cache.** The cache can lag the machine (for example the settings were just changed and `status` is still in flight). The node always judges against the current `settings.toml`. A call that is not open returns `rejected_local`, and a `status` is sent immediately to catch up. A stale cache causes at most one rejected call. It never lets anything through.
> - **One definition plus a `machine` parameter.** cua tools are named `cua_<name>` inside Pi. The Hub adds `machine: string` to the `inputSchema` of every machine tool, strips the prefix and that parameter when forwarding, and hands the call to the node unchanged. The schema does not contain an enum of machines (otherwise a machine coming online or going offline would change the tool definition).
> - **The tool set** is the union of tools reported by every active machine this bot may use (offline machines use the cache), so the tool list does not change as machines come and go. A tool that exists on only some machines notes “only: mbp, nuc” at the end of its description. Calling it on the wrong machine returns `tool_unavailable`. When definitions of the same name disagree, use the definition from this bot’s default machine, otherwise the most recently reported one. Incompatible parameters are checked by the target node, which returns an MCP error.
> - **The machine list** goes in the system prompt and is derived from the tool list by `kind`. For example: “Available machines: `mbp` (macOS, online; screen · file read/write · commands · codex) · `win` (Windows, offline, last online 2 hours ago) · default `mbp`”. The model uses absolute or `~/` paths and `fs_list`. There is no `list_machines`. An offline error itself carries the current online list.
> - **The web page.** A machine row in Connections uses **the same derivation function** to show the same one line (online status plus the open groups). Nothing else is stored. Paths, denied lists and other details are visible only in the local window.
> - **Control tokens.** Report only tools the local side has allowed. Deduplicate the union. It does not depend on the number of machines. If it is still too large, consider “a common subset plus expand on demand”. v1 does not do that.

> **[Needs verification]**
>
> The actual token count of 63 cua tool definitions. Whether pi-durable can have the Hub generate the `ToolRegistration` list dynamically before each run starts [P4]. How stable cua-driver’s tool schema is across versions [R1].

### 6.4 Protocol: a thin envelope plus unchanged MCP

MCP itself is JSON-RPC with an `id`. The specification allows a custom transport that keeps the message format and the lifecycle [M1]. Do not relay a full MCP session (the Hub would have to maintain initialize, notifications and an id space for every machine). Use a **thin envelope**. The envelope carries only routing and control. Inside it is an unchanged MCP `tools/call` request and result. The node is the only MCP client. It handshakes with the private cua daemon through the proxy itself (7.2). Native tools are also reported and called as MCP tools. There is only one path.

Frame types (JSON text frames; common fields `t` for type, `m` for machine_id, `id` for call_id):

```text
node → hub  hello     { m, hub_id, platform, node_version }
hub  → node challenge { nonce }
node → hub  auth      { sig }
node → hub  status    { m, paused, tools_hash,
                        tools: [{ def: <MCP Tool>, kind: screen|fs|run|agent, readonly }] }
node ⇄ hub  ping/pong idle 30 s; 5 s while a call is in flight
hub  → node call      { m, id, bot, origin: chat|routine, deadline_ms?, mcp: <tools/call request> }
node → hub  result    { m, id, status, ms, mcp?: <JSON-RPC response>, error? }
hub  → node cancel    { m, id }
hub  → node revoked   { m }
```

- `status`: `ok` (including MCP `isError`) | `rejected_local` | `paused` | `busy` | `too_large` | `cancelled` | `timeout`. The node remaps the inner JSON-RPC `id` itself. `paused` means the call was refused before it started; `cancelled` covers a call stopped while running (including local Stop) and may have partly finished. The status set and frame shape are unchanged, so old and new nodes and Hubs interoperate; when the Hub cannot tell from an older node’s error whether a paused call was stopped while running, it does not claim the call was not run.
- `kind` and `readonly` are labelled by the node (the machine has a built-in list of read-only tools; anything unknown is `readonly=false`). The Hub uses them only to queue, to set the replay class, and to derive the machine list. It does not understand what a tool means. Whether an MCP tool annotation can supply the read-only bit directly is **[Needs verification]**.
- There is **no** frame that changes settings, adds or removes a denied entry, resumes from pause, turns telemetry on, or installs anything. `status` is sent only by the node.

### 6.5 Routing, timeout, cancellation and idempotency

| Question | Approach |
| --- | --- |
| Related IDs | `call_id = run_id:tool_call_id`, generated by the Hub, and kept the same when the Bot DO replays. Before the Hub sends, it writes the action as `dispatching` and records the `call_id` in that connection’s in-flight table |
| Timeout | Screen `deadline_ms` is 60 s, files 30 s. If the Hub’s deadline passes and there is still no result after another 10 s: send `cancel`, and record the action as `timeout` (for a non-read-only tool this is the same as unknown). Commands and agents do not carry `deadline_ms`. The limit is the local `timeout_min`. The node kills the process tree and returns `timeout`. The Hub discovers a disconnect only from the heartbeat. It does not need to know the local limit |
| Cancellation | The PWA stops the run, or a timeout fires → `cancel`. For a command or agent, the node kills the process tree. For a cua tool it sends MCP `notifications/cancelled` through the proxy and tries to abort (whether the daemon aborts the action because of that is **[Needs verification]**; if it does not, wait for it to return and then discard the result), and return `cancelled`. If the user presses “Stop”, end that generation of the daemon directly (7.2) and return `cancelled` for every in-flight call; the broker tells the bot the user stopped it while running, that it may have partly finished, and to check before repeating it. A call refused before it starts stays `paused` and “was not run”. |
| Large screenshots | An MCP image content block. The node downsamples locally so the long edge is ≤ 1600 px and one frame is ≤ 1 MiB. Over the limit, return `too_large`. Do not fragment. Truncate text to 64 KB **[Needs verification: the WebSocket single-message limit]** |
| Duplicate delivery | The node caches results by `call_id` for 10 minutes and never executes twice. If the Hub receives a `result` that is not in the in-flight table, it discards it and records a security event |
| Pi eviction and resume | `readonly` tools are registered as `replay: safe`, the rest as `unsafe` [P4]. A safe replay uses the same `call_id`, and the Hub returns the stored result. An unsafe call is not replayed. If there is no result, return `unknown`. Results are kept for 10 minutes **[Needs verification: `tool_call_id` stability]** |

### 6.6 Concurrency

- **Inside one machine, screen actions are strictly serial.** A desktop has one mouse, one keyboard and one focus. The cua daemon itself also accepts only one desktop action at a time from all clients [K1].
- **Screen occupancy.** After a run’s first screen-tool call on a machine, it occupies that machine’s screen until the run ends or 60 s pass with no new screen call. Other runs’ screen calls queue, so two bots do not interleave clicks.
- **Relationship between the Hub and the local side.** The Hub does not know the local `concurrency`. One FIFO queue per machine (length ≤ 8, wait ≤ 30 s; beyond that, return `machine_busy` with the occupying bot’s name). Screen actions are one at a time per machine. Everything else is sent straight through. When the node is over concurrency it returns `busy` (not executed). The Hub puts the call back at the head of the queue and sends it again after that machine’s next `result`.
- **Across machines,** fully parallel. **Per bot,** at most 4 machine calls in flight at once.

### 6.7 Offline

| Situation | Behaviour |
| --- | --- |
| Target machine offline | The tool call fails immediately: `machine_offline`, “`win` is offline, last online 2 hours ago; online: `mbp`”. **Do not queue**, and do not automatically retarget another machine. The system prompt states “when one machine is offline, do not switch to another and do the same thing unless the user agrees” |
| How it is decided | A closed WSS, or 90 s with no heartbeat, means offline, and that enters the next run’s system prompt. In a routine, that step is recorded as `skipped_machine_offline` |
| Disconnect while a call is in flight | The Hub marks every `dispatching` action for that machine as `unknown` and **does not automatically replay** a non-read-only call. After 5 seconds with no heartbeat the node aborts in-flight actions. The result is recorded only in the local audit log |
| Reconnect | Signed challenge → `status` (including the tool list) → the Hub updates `tool_sets`, `tools_hash` and `last_seen` |
| A person wants to take over | Background input does not use the user’s real mouse. That machine’s tray “Stop” aborts immediately and pauses (this machine only). In-flight calls are reported as stopped while running and may have partly finished; calls that arrive while paused are refused before they start and were not run. The PWA can also stop the run |

### 6.8 One task using several machines

Combining tools is several calls inside the same run, each with a different `machine`. Data that crosses machines flows **only through the Hub → the Bot DO’s model context**. A’s result comes back into the context, and the model then sends the part it needs as an argument to B. There is no direct connection between machines, and no “copy a file from A to B” tool. Moving a file is `fs_read` (A) plus `fs_write` (B), under each side’s own folder permission and the 1 MiB limit.

**Figure 3. One task across two machines.**

The Bot DO calls `cua_screenshot` (`machine=mbp`). The Hub sends it down mbp’s WSS. mbp checks locally, the private cua daemon takes the screenshot, and the result returns to the model context. Then it calls `cua_type_text` (`machine=win`) and that runs over the other WSS. If win is offline, step 5 fails immediately. It is not queued and not retargeted. There is no channel between the machines.

At the start of the run: machine status (mbp online · win online · default mbp) plus one definition merged from each machine’s tool list (each carrying a `machine` parameter).

| Step | What the figure shows |
| --- | --- |
| 1 | Bot DO → Hub: `cua_screenshot {machine: mbp}` |
| 2 | Hub checks: may this bot use mbp? Is it online? Enqueue on mbp · `dispatching`. Then `call {m, id, mcp: tools/call}` on mbp’s WSS |
| 3 | node mbp: local settings · audit · the private cua daemon takes the screenshot. `result` (an image content block) returns to the Hub |
| 4 | The screenshot enters the model context |
| 5 | Bot DO → Hub: `cua_type_text {machine: win, text}` |
| 6 | `call` on the other WSS |
| 7 | node win: local settings · audit · input. `result` returns |
| 8 | The result is handed back to the loop |
| If win is offline | Step 5 returns `machine_offline` immediately (including the last-online time). It is not queued and not retargeted to mbp. There is no channel between mbp and win. Data flows only through the Hub → Bot DO context |

Figure 3 caption. “Look at the price on the web page on mbp, and fill it into the spreadsheet on win.” Green is a frame on the WSS that the node opened. The two calls may belong to the same turn or to different turns.

> **[Recommended]** — Default machine
>
> **Do not group machines.** The `bots` allowlist on each machine already answers “which bot uses which machines”. The `machine` parameter may be omitted when this bot is allowed only one machine. A bot’s settings may optionally name one **default machine**, used when the parameter is omitted. Otherwise omitting it returns `machine_required` and lists the candidates. Do not “automatically pick one that is online”. The cost of clicking the wrong machine is higher than the cost of asking one more question.

## 7. Embedding cua-driver

cua-driver is an MIT-licensed Rust workspace [E1]. `cua-driver` is the binary package (daemon plus MCP server). Library crates such as `cua-driver-sdk` are not published to crates.io and can be depended on only by git revision [E2]. tinyBot uses the official **embedded private daemon**. The host GUI program directly starts `cua-driver serve --embedded`. The daemon stays in the host’s TCC responsibility chain, inherits the host’s permission, and never shows a dialog. The overlay, background input, screenshots and the full tool set are the same as the separately installed edition [E6].

### 7.1 Shape

> **Locked** — Private daemon
>
> - **Distributed with the package.** The installer includes a `cua-driver` built from a pinned revision and signed with the same identity (on macOS, inside `tinyBot.app/Contents/`, with the executable bit kept) [E6]. It does not touch a cua-driver the user has already installed.
> - **Two child processes.** The tinyBot main process directly spawns `serve --embedded --socket <private path>` (the daemon, the only process that checks TCC and executes tools). After the socket is ready it spawns `mcp --embedded --socket <the same path>` (a stdio proxy that does not execute tools). The node speaks newline-delimited JSON-RPC on the proxy’s stdin and stdout [E6].
> - **Host component.** The SDK’s `EmbeddedCuaDriverHost` manages startup, waiting for the socket, generational restart, cleanup and the liveness pipe [E6]. The documented examples are Node and Python bindings. The public API on the Rust side is **[Needs verification]**. If it is not public, implement these steps from the official reference host.
> - **The tradeoff.** The private daemon keeps the agent-cursor overlay [E5], the tool set is complete, and permission is granted only once. The cost is two extra child processes and one private socket.

### 7.2 Startup, self-check and shutdown

- **Started only by the tinyBot main process** (`posix_spawn` / `Process`). Never through `open`, `NSWorkspace`, an updater, or any helper process, or the daemon inherits someone else’s identity [E6][K2]. Start it when the screen group is turned on, stop it when the group is turned off, and do not run it while paused. The environment supplies only `CUA_DRIVER_EMBEDDED=1`, `CUA_DRIVER_HOST_BUNDLE_ID`, the permission mode, and the variables listed in 7.3 and 7.5.
- **Private socket.** In a directory only the current user can access (0700), with a random string in the name. On Windows, a named pipe. Whether another process of the same user can connect is **[Needs verification]**. If it can, that is equivalent to borrowing tinyBot’s permission.
- **Self-check of each generation** (if it does not pass, do not offer screen tools, and write the reason in the tray): `initialize` → `health_report(include=["bundle_identity"])` is pass and the parent process is tinyBot → `check_permissions` has `source.attribution = host` → `tools/list` → send `status` after filtering [K2].
- **Generations and unexpected exit.** After a restart, discard the old proxy and the old connections and reconnect from the new descriptor [E6]. If the daemon exits unexpectedly, mark in-flight cua calls `unknown` and **do not replay** them (6.7). The node itself is unaffected. Start a new generation after backoff. Three consecutive failures within 10 minutes withdraw the screen tools and report again.
- **tinyBot exits.** On a normal exit, close the proxy first and then stop the daemon. On an abnormal exit the liveness pipe closes and the daemon exits with it [E6].
- **Stop.** Tray “Stop” ends the current generation directly, so an in-flight action is certain to abort. A new generation starts when the machine “Resumes”.

### 7.3 The same MCP tool names and schema

The node’s MCP peer is the upstream `mcp --embedded` proxy. Tool names, schema and call semantics come from upstream unchanged. The node does not hand-write any mapping. The node’s **cua layer** only filters, downsamples screenshots, audits, cancels and times out. v1 has no per-app rules.

- **No app list in v1.** Screen is one on/off switch; when on, the bot operates the desktop as the user can. Per-app rules are deferred (v1 local permissions decision, 19 December 2026). The daemon has only the node as a client. Do not layer another cua policy file on top.
- **Permission mode.** Fixed to `standard` at startup. Never use `unrestricted`. The mode is not exposed through MCP [E8]. How residual permission (for example an already signed-in Chromium profile) is handed to the host in daemon mode is **[Needs verification]**. tinyBot refuses it in every case and shows no dialog.
- **Startup variables.** `CUA_DRIVER_DISABLE_SCREENCAPTURE=1`, so prompts such as the microphone are not raised in tinyBot’s name. Window observation and the key interval use the upstream defaults [E6].

### 7.4 macOS permission

- TCC is attributed to the **responsible process**. The daemon is a direct child of tinyBot and embedded mode does not disclaim, so it uses tinyBot’s permission. System Settings shows only the tinyBot entry [E6][K2].
- When the tray “turns screen on”, tinyBot itself calls `AXIsProcessTrustedWithOptions` and `CGRequestScreenCaptureAccess`. A version that does not raise the Screen Recording prompt opens the Settings pane and guides the user to add it [K2].
- After permission changes, **restarting this generation of the daemon** is enough (TCC is cached per process). tinyBot itself does not need to restart. Then verify pixels with one real screenshot (in embedded mode `check_permissions` is read-only) [E6][K2].
- **Full Disk Access** is a separate macOS permission. tinyBot is not sandboxed; without it, macOS blocks bots from some folders, such as Desktop, Documents and Mail. tinyBot checks it by opening a protected file read-only without prompting, offers **Open System Settings** for Privacy & Security > Full Disk Access and **Reopen tinyBot** when macOS needs a fresh process, and shows its state at the top of the Files card. Without it the app works; a macOS EPERM refusal returns a message naming Full Disk Access only when access is missing. The hooks use the same injectable permission interface as Accessibility and Screen Recording.
- Permission is recorded against the code-signing identity. A stable Developer ID is required [K2]. tinyBot is started by a login item and is its own responsible process.

### 7.5 Pinned version, daily follow-up, and licence

- **Pin.** `Cargo.toml` depends on `cua-driver-sdk` with `git = "https://github.com/trycua/cua", rev = "<sha>"`. The bundled `cua-driver` is built from **the same revision** [E2], corresponding to some stable tag (at the time of writing, `cua-driver-rs-v0.74.2`) [E11]. One tinyBot version corresponds to exactly one revision. Nodes of the same version have the same tool list, so `tool_sets` deduplicates naturally.
- **Daily follow-up (development / release process).** Upstream stable releases ship almost every day [E11]. CI checks the latest stable tag every day (`cua-driver-rs-v*`, skipping pre-releases). When there is a new version it bumps the revision automatically and regresses: build on three platforms → a G-cua subset on each platform (self-check, screenshot, AX, background input, overlay, stop, crash and restart) → the difference in `tools/list` between old and new → a packet capture for telemetry. If everything passes and the schema is compatible, merge it, and deliver it with the next tinyBot release. If it is incompatible, review it by hand and write it into the release notes. If it fails, keep the old revision and retry the next day. A security fix is released first. macOS regression needs a self-hosted Mac runner that already has TCC permission **[Needs verification]**.
- **The user’s machine does not replace cua-driver on its own.** It arrives only with a signed, notarised tinyBot package update. Replacing it alone would break “version ↔ revision ↔ regression result”, and it would also be an update channel that bypasses the signature. Machines may be on different versions. The Hub merges them as in 6.3.
- **Telemetry.** Send no cua telemetry, and offer no opt-in. Set `DO_NOT_TRACK=1` and `CUA_DRIVER_RS_TELEMETRY_ENABLED=0` on the child process [E9][U5]. The host component starts the child with an allowlisted environment. Whether these two variables can pass through is **[Needs verification]**. If they cannot, spawn it ourselves. The update check must not run **[Needs verification]**. A revision whose packet capture shows an upstream request is not merged.
- **Licence.** cua is MIT [E1]. The installer includes `THIRD_PARTY_NOTICES`, and the tray “About” can show it.

### 7.6 Other cua clients on the same machine

tinyBot’s private daemon and the daemon of a CuaDriver.app the user installed themselves [H1] are **different instances**. They do not share a session, an AX snapshot or permission. “One desktop action at a time” covers only the same daemon [K1]. There is no queue between two instances. Whether simultaneous background input, two agent cursors, and foreground delivery conflict is **[Needs verification]**, and G-cua measures it. tinyBot does not coordinate other clients. The tray says “while tinyBot is controlling the screen, do not let another agent on this machine operate at the same time”.

### 7.7 Windows and Linux

- Embedding works the same way on Windows and on Linux (X11). There is no per-app permission flow. The daemon must start inside the target interactive session [E7]. tinyBot already runs inside the login session (5.4).
- **Windows.** An elevated or UWP target needs a High-IL daemon started interactively [E7]. v1 does not support that kind of target. The call reports the error as it is **[Needs verification: the shape of the error]**. Do not start, and do not connect to, the reserved `cua-driver-uia` pipe.
- **Linux.** Preview [R2]. Wayland screenshots go through the XDG portal, with a dialog per session and no way to pre-authorise [E7]. The tray says so plainly. An environment that cannot meet G-cua does not offer the screen group **[Needs verification: each desktop environment]**.

## 8. Model authentication and subscription-driven use

**Do not** run a subscription CLI in a cloud Container. The Claude Code harness is Experimental, the examples use only an API key, and a snapshot can retain a token [C1]. A third party must not collect, store or intermediate Claude.ai credentials [T1][T2]. Codex can log in headless [C2], but SIWC requires the token to be persisted locally [T3], and third-party reuse is only “tolerated” [T5].

> **[Recommended]**
>
> **The cloud agent loop is BYOK in every case.** Without an API key the cloud loop cannot run, and the first-run setup says so plainly. **The only path for “use a subscription” is the local agent CLI tool.** It exists only when some machine is online and that machine has turned on `agents.codex` / `agents.claude`, and the `machine` parameter says where it runs. tinyBot provides no Claude.ai or ChatGPT login entry, and it does not connect as an SIWC application [T3].

> **[Awaiting Chen’s lock]**
>
> Whether calling the local `claude -p` / `codex exec` through tinyBot automation complies with each product’s terms (in particular Anthropic’s “ordinary, individual usage” [T1]) is for Chen to confirm. The tray says “usage counts against your subscription quota, and the policy may change”. If the risk is too high, open only Codex, or allow only a CLI that is logged in with an API key.

## 9. Security and privacy

### 9.1 The local line of defence (one set per machine, which the cloud cannot change)

1. **Files and Commands start on; Screen, Codex and Claude start off**, and switches and deny lists can change only on the machine (5.2). A failed settings read or a disappeared file = everything off. Every call is judged against the settings as they stand, independent of the Hub cache.
2. **No shell from the protocol.** Commands run directly with local deny-list checks for names, file names, resolved targets, argument paths and shell/`env` wrappers. A program can still reach a denied folder or start a denied command by itself: ordinary-use guard, not a sandbox.
3. **Credential folders are visible default denials** (`~/.ssh`, `~/.codex`, `~/.claude`, Keychains and similar) that the user can remove. tinyBot's own data folder is the one fixed rule the file tools always refuse.
4. **Visible.** The tray shows “being controlled”, and the first action after idle raises a notification. **Stop plus pause** can be resumed only on the machine.
5. **Audit.** Each machine has its own local log. **Telemetry.** cua telemetry is always off (7.5).
6. **System permission is concentrated.** On macOS, Accessibility and Screen Recording are granted to tinyBot in one place. The cua daemon inherits that permission as its direct child. If the user revokes it in System Settings, all of it stops working.
7. **The cua daemon is not exposed.** It is started only by the tinyBot main process, the socket is in a private directory, and there is no outward MCP endpoint (7.2).

### 9.2 Isolation between machines

- **Machines can never access each other.** There is no node-to-node channel. The protocol has only Hub → node `call` and node → Hub `result`. There is no forward, subscribe or broadcast.
- **Identity binding.** After authentication succeeds, the connection is stamped with `machine_id`. The `m` on every frame must equal it, or the connection is dropped and a security event is recorded. A `result`’s `id` must be in that connection’s in-flight table. The node also checks that `m` on a downstream frame is itself.
- **One compromised node** can see the arguments sent to it and can return a forged result, or a result carrying prompt injection, to induce the model to operate other machines (those machines are still constrained by their own local settings; a sensitive machine can be set to Ask). It can report a false tool list or a malicious description (the Hub treats these as untrusted input: each description ≤ 1 KB, ≤ 100 tools, and it affects only that machine’s row). It cannot initiate a call, impersonate another machine, see another machine’s calls, or see the chats and memory in the Hub.
- **A compromised Hub** can operate each online machine within the range that machine’s local settings allow. It cannot change any machine’s settings, deny lists or pause state. The Hub has no permission copy that could be tampered with. Changing the tool-list cache only creates extra calls that the local side rejects.
- **Revoking one machine** invalidates only its public key and its connection (6.2).

### 9.3 Authentication

- **The first browser.** The deploy script generates a one-time bootstrap code locally, writes only the hash into Secrets, and the terminal prints `https://hub.<domain>/setup#<code>`. **Other browsers.** An already logged-in device issues a one-time invite (10 minutes, only the hash is stored). After that, an `__Host-` device cookie (Secure, HttpOnly, SameSite=Strict).
- **Each node.** Pairing short code plus public key plus PWA approval. After that, every connection is a signed challenge (6.2). **Bot DO → Hub.** Inter-DO RPC, with one random credential per run, which can request only the tools and machines allowed for this run.
- Cloudflare Access is optional and off by default (it may be unreachable in mainland China [F8]). The public entry adds Origin and Host checks, CSP, and rate limiting.

### 9.4 Where data goes

| Data | Location |
| --- | --- |
| Chat, memory, bot settings, action records, the machine registry and the tool-list cache | The Hub DO in the user’s own Cloudflare account |
| Screenshots, file contents, command output and agent output | **They do leave the machine.** They pass through the Hub into the Bot DO context and are sent to the provider. In a cross-machine task they are also sent to the other machine. A topic that contains a screenshot is deleted after 7 days by default. Review the local switches and denied folders and commands |
| A local agent CLI’s session | Sent by that CLI to OpenAI or Anthropic. tinyBot receives only the final output |
| Local permission settings, subscription credentials, the audit log, the node private key | Only on that machine |
| Cloud logs | Do not record body text, arguments, screenshots or tokens. The scope of Cloudflare’s own request logs is **[Needs verification]** |

> **Shown images (addendum, 20 December 2026).** A bot can choose to show a
> screenshot or connector image in its chat reply with the `show_image` tool.
> Only those chosen images are stored, as rows in the Bot DO SQLite database:
> at most 1 MiB each, PNG/JPEG/WebP/GIF checked by their bytes, at most 4 per
> reply and 100 MB per bot, oldest removed first. The image bytes are served
> from an authenticated same-origin endpoint scoped to the bot and image id;
> they are never put in events, logs, the activity list or tool-call records.
> Deleting a chat or bot removes its images. This replaces the seven-day topic
> deletion rule for these explicitly shown images; screenshots that are only
> working steps stay in the run's memory and are not stored.

The interface says plainly: “Data is stored in your own Cloudflare account. Cloudflare is the processor. The project operates no service, receives no data, and collects no telemetry.”

## 10. Deployment and self-hosting

- **Prerequisites.** A Cloudflare account, Workers Paid (Free has only 10 ms of CPU per invocation [F1]), a domain of the user’s own that is hosted on Cloudflare, and an API key for at least one model provider.
- **Deploy script.** Check the account → interactive `wrangler secret put` → bind the custom domain → turn off the `workers.dev` route → prompt to set a spending limit [F1] → generate the bootstrap code and print the setup link only locally.
- **Network.** The only requirement is that the user’s own domain, as reached by the PWA and by every node, goes through a proxy (a Clash rule `DOMAIN-SUFFIX,<your domain>,PROXY`; either a system proxy or TUN is fine), using only TCP 443. The product only gives an example rule. It does not change Clash. `*.workers.dev` is blocked in mainland China [F8] and is not used as the entry. China Network requires Enterprise and an ICP filing [F9] and is out of consideration.
- **Each machine.** Install tinyBot (one installer per platform, already containing cua-driver; or build it yourself) → enter the pairing code → the PWA approves and names it → review the local rules in the tinyBot window (Files and Commands start on; Screen, Codex and Claude off). On macOS, when screen is turned on, follow the tray to grant tinyBot Accessibility and Screen Recording. tinyBot then automatically restarts the cua child process (7.4). There is no separate cua-driver to install.
- **Upgrades.** Pin exact versions of `agents` and `pi-durable`, and rerun G-pi before upgrading. cua is pinned to a revision with the tinyBot version. The development side follows the upstream stable release daily. The user receives it only by upgrading the whole tinyBot package (7.5). Machines may run different tinyBot versions (6.3 merges by definition).
- **Platform binding.** DOs, the Agents SDK and the Pi harness cannot be moved directly to another cloud. Export (Markdown/JSON) is the migration exit.
- **Licence.** tinyBot (including the node) is MIT. The bundled cua-driver is MIT, with a third-party notice [E1]. The licences of `agents` and `pi-durable` are **[Needs verification]**.

## 11. Cost posture

| Item | Included in the plan | Expected for one user |
| --- | --- | --- |
| Workers Paid | $5 per month; 10 million requests, 30 million CPU-ms [F2] | $5 per month, far below the included amount |
| DO requests / duration | 1 million requests, 400,000 GB-s. Sleep does not count toward duration. Inbound WebSocket messages are 20:1 [F3] | An idle heartbeat per machine is about 144 requests per day. N machines grow linearly and still sit far inside the included amount **[Needs verification: heartbeat accounting under Hibernation]** |
| Container / Workspace / Tunnel | — | **Not used, $0** |
| Model API (BYOK) | — | **The main cost.** Screenshots and tool definitions are the largest part. The Hub records usage and supports a daily soft budget |
| Domain / local agent CLI | — | Yearly / counted against the user’s own subscription quota |

The Cloudflare portion is aimed at “about $5 per month plus a domain”, and it barely depends on the number of machines. G-cost checks this against 7 days of real bills.

## 12. Phases and gates

| Phase | Contents | Done when |
| --- | --- | --- |
| P0 validation (about 2 weeks) | G-pi, G-net. An embedding spike (the host component on the Rust side, TCC attribution and the overlay, socket access control, telemetry variables). A minimal node prototype plus a local CLI spike. A prototype of two machines connected to one Hub | G-pi and G-net pass. The embedding spike confirms that 7.1–7.2 are feasible |
| P1 chat alpha (about 4–6 weeks) | Deploy script, bootstrap, device invites. Multiple bots. BYOK. Automatic memory. Approval. Routines. Remote HTTP MCP. Usage and a soft budget. Export | 7 days without a lost message, routines do not duplicate, and the memory-filter cases all pass |
| P2 desktop node (about 5–6 weeks) | Machine registry, pairing and approval, the thin-envelope protocol, tool-list reporting and cache, a queue per machine and screen occupancy, local settings and the tray, audit, pause/stop. The cua host (private daemon plus MCP proxy, self-check, generations). File and command executors. Local agent CLI. Installers for three platforms (including a signed `cua-driver`). The daily cua follow-up pipeline (7.5) | G-cua (per platform), G-node, G-multi and G-agent pass |
| P3 beta (about 2 weeks) | Self-hosting documentation, upgrade and rollback, signing, a security review, third-party notices, G-cost | Someone who did not work on the project deploys it successfully by following the documentation |

| Gate | What it tests | If it does not pass |
| --- | --- | --- |
| G-pi | The model sees only broker stubs. The tool list is generated dynamically for each run. During a long call and during approval, a DO eviction does not repeat the call, and `tool_call_id` is stable. Cancellation. Screenshot context under 128 MB. Alarms | Pause P1. Compare an upstream change against writing a minimal loop with `pi-ai`, for a limited time |
| G-net | Stability, reconnect and wake-from-sleep of the PWA and of several node WSS connections under Clash (system proxy and TUN) | Narrow the supported range and write it into the documentation |
| G-cua (each platform) | Each generation’s self-check passes (7.2). On macOS, System Settings shows only tinyBot, there is no second permission entry, a screenshot has pixels, and the overlay is visible. After tinyBot is killed the daemon exits. After the daemon crashes, a restart does not replay. Private-socket access control. Packet capture shows no telemetry and no update check. Focus conflict with the user’s CuaDriver.app. No action within 5 s after stop. Cancellation. Tool differences after a revision bump | That platform does not offer the screen group. Fix it and retest |
| G-node | A simulated malicious Hub: a tool from a group that is not on, a tool that was turned off and is then sent after the cache went stale, denied folders with symlinks, `..`, letter case and new targets, removed default entries, tinyBot's own data folder, denied commands by absolute path or symlink, denied argument paths and wrappers, shell metacharacters, a dispatch while paused, a repeated `call_id`, a wrong `m`. All of these are rejected locally and written to the audit log | Do not release the node |
| G-multi | Three platforms online at once: parallel across machines, serial screen use on one machine, one machine disconnecting, being revoked or being renamed does not affect the others, a forged `m` is rejected, the tool list refreshes after a settings change and after reconnect, offline fails fast, and the token count of the tool definitions | Fix and retest. Until then, support only a single machine |
| G-agent | The CLI runs non-interactively. When it is not logged in, it reports an error and does not trigger a login. It does not touch credentials. Writes are confined to cwd. Timeout kills the process tree | Do not offer that agent |
| G-cost | 7 days of bills, and whether DO sleep takes effect | Correct the estimate before publishing it |

## 13. L decision table

> **Locked**
>
> Every decision in the table below was locked by Chen on 2026-12-10 and is implemented according to the “Locked choice” column. Only the local-CLI terms in section 8 still need Chen to confirm them.

| # | Decision | Options | Locked choice |
| --- | --- | --- | --- |
| L-name | Product name | A. tinyBot B. A different formal name | **A as the working name**, to be confirmed again before public release |
| L-clients | Clients | A. A responsive PWA B. A native app C. Add an IM channel | **A.** Chats, Routines, Connections, Settings |
| L-timeline | Conversation structure | A. One timeline per bot B. Multiple sessions | **A** |
| L-permissions | Default permissions | A. Strict: connectors Off, tools Ask B. Read-only is automatically Allow | **A**, with an exception: local tools on an already approved machine default to Allow (the boundary is the local settings), and may be changed to Ask per bot × machine |
| L-memory | Memory writes | A. The user confirms B. Automatic C. Not provided | **B.** The model calls `memory_save`. The Hub filters secrets. “Remembered · Undo”. A switch per bot. SQLite, no vector database |
| L-desktop | Desktop permission | A. Permanent authorization B. A time-limited lease C. Defer it | **A.** Each machine is paired, the PWA approves once, and capabilities are turned on locally. Either the machine or the PWA can revoke |
| L-local-settings | Local permission settings | A. Deny-list local rules plus a concurrency limit, one file per machine, the only source of permission B. Finer resource quotas | **A.** Files and Commands on by default; Screen, Codex and Claude off. No CPU or memory quota |
| L-hub-capability-cache | How much the Hub knows about each machine’s capability | A. Store no permission copy. Only cache the tool list the node reports (the `tools/list` result). The machine list and the web display are both derived from it B. The Hub also stores a per-machine capability or permission summary C. The web page does not show what each machine has turned on | **A.** One set of data, zero synchronisation problems. A stale cache only causes one extra local rejection (6.3) |
| L-routine-desktop | Whether a routine may use local capabilities | A. Allowed, under the same local settings B. Not allowed | **A.** If the target machine is offline, skip and do not queue. The audit record is marked routine |
| L-multi-machine | How multiple machines connect | A. Outbound WSS per machine B. Tunnel / VPC C. Tailscale D. An inbound endpoint E. One DO per machine | **A.** No inbound, only TCP 443 is required (6.1) |
| L-machine-addressing | How the model names a machine | A. One tool definition plus a `machine` parameter, and the machine list goes in the system prompt B. One tool namespace per machine | **A.** Tool definitions do not grow with the number of machines, and coming online or going offline does not change the tool list (6.3). The token count is measured in G-multi |
| L-protocol | The protocol on the WSS | A. A thin envelope plus an unchanged MCP `tools/call` B. Relay a full MCP session unchanged C. Fully custom messages | **A.** 10 frame types (including ping/pong). The Hub does not interpret cua semantics (6.4) |
| L-machine-concurrency | Concurrency | A. Screen is serial per machine, plus run-level screen occupancy. The rest is decided by the local `concurrency` (over the limit, return busy). Parallel across machines. ≤ 4 per bot B. Everything serial per machine | **A** (6.6) |
| L-default-machine | When `machine` is omitted | A. It may be omitted when only one machine is allowed. A bot may set a default machine. No grouping B. Machine groups C. Automatically pick one that is online | **A.** Do not retarget automatically (6.8) |
| L-platforms | v1 desktop operating systems | A. macOS + Windows + Linux B. macOS only | **A.** Linux is marked preview [R2]. Each platform passes G-cua |
| L-node-lang | Node language | A. Rust B. Native on each platform C. Electron | **A.** The same language as cua-driver, so the SDK’s embedding host can be used directly, and the bundled `cua-driver` is built from the same revision |
| L-cua-embedding | cua-driver integration | An embedded private daemon. The GUI main process itself starts the bundled `serve --embedded` (`EmbeddedCuaDriverHost`) and connects through a private socket plus an MCP proxy | **Locked.** The private daemon keeps the overlay and the tool set is complete. Permission is granted to tinyBot only once. The schema is upstream’s, unchanged (section 7) |
| L-cua-update | Following cua versions | A. The development side checks the upstream stable release daily, bumps the revision and regresses when there is a new version, and delivers it only with the whole package B. Follow in periodic batches C. The user’s machine replaces it automatically | **A (locked).** Regression = a G-cua subset plus the `tools/list` difference plus a telemetry packet capture (7.5) |
| L-telemetry | cua telemetry | A. Always off, with no opt-in B. Off by default plus a local opt-in C. Follow upstream | **A.** A revision whose off state cannot be confirmed is not merged and not released (7.5) |
| L-model-auth | Model authentication | A. Cloud BYOK plus a local subscription CLI tool B. A cloud Container running a subscription CLI C. BYOK only | **A.** B conflicts with the terms [T1][T3]. Chen confirms whether the local CLI is compliant |
| L-workspace | Cloudflare Workspace | A. Not used in v1 B. A draft area per bot | **A.** Do B only if an offline-draft need appears, and do not turn on `exec` |
| L-teleframe | Teleframe | A. Not included B. An optional viewing tool | **A.** Tray indication and notification, plus a person can stop at any time. Remote viewing is not an MVP need |
| L-auth | How login works | A. The product’s device login, with Access optional and off by default B. Access on by default | **A** |
| L-deploy | How it is deployed | A. A wrangler script B. One-click deploy on the web | **A** |
| L-push | Push | A. v1 does not push B. Web Push | **A** |

## 14. Risks and [Needs verification]

| Risk | Impact | Measure |
| --- | --- | --- |
| The Cloudflare account is stolen | The attacker can operate every online machine within each machine’s local settings | 2FA, a least-privilege token. Capabilities default to off and only what is needed is turned on. Tray indication and notification. Audit. One-action stop on the machine. Revoke machine by machine |
| Prompt injection after one machine is compromised | A forged result or tool description induces the model to operate other machines | The other machines’ local settings are unaffected. Set a sensitive machine to Ask. Limit the length of tool descriptions and treat them as untrusted (9.2) |
| Another cua instance on the same machine | A fight over focus, and an action landing in the wrong window. The two instances have no shared queue | Say not to use them together. G-cua measures it (7.6) |
| Upstream changes quickly | Releases almost daily [E11], and may bring a regression or a schema change | Pin the revision. A daily regression that does not pass is not merged. An incompatible change is reviewed by hand (7.5) |
| The daemon leaves tinyBot’s responsibility chain | A second permission entry, and screenshot or AX failure | Spawned only directly by the GUI main process. Each generation self-checks, and screen is not offered if it does not pass (7.2) |
| Another local process connects to the private socket | It operates the desktop with tinyBot’s permission and bypasses the local settings | A 0700 private directory plus a random name. G-cua measures it. A security review |
| The cua daemon crashes | The result of an in-flight cua call is unknown | Mark `unknown` and do not replay. Restart a new generation. Withdraw the screen tools if it fails often (7.2) |
| Any command or the local agent CLI | Equivalent to arbitrary code execution unless the user denies it. Subscription terms may change [T2] | Denied commands start empty; wrappers and argument paths are checked as an ordinary-use guard, not a sandbox. The template takes the strictest settings. G-agent |
| Pi Durable is experimental / DO memory | Upstream changes [F4]. A screenshot can reach 128 MB [F1] | Pin the version and regress. Downsample, 1 MiB per frame, ≤ 4 in flight per bot |
| The node is a new security component | A vulnerability affects the machine directly. It holds system-level screen permission | Minimise the protocol. G-node. An external review before release |

> **[Needs verification]** — Summary
>
> 1. cua embedding: the `EmbeddedCuaDriverHost` API on the Rust side; telemetry variables and the update check [E9]; private-socket access control; residual permission [E8]; MCP cancellation; the read-only annotation; screenshot size; target-app parameters; conflict with an external cua instance; elevated Windows targets; Linux / Wayland; macOS TCC on CI.
> 2. The token count of 63 tool definitions [H1]. pi-durable’s dynamic tool list, the `replay` semantics and `tool_call_id` stability, and resume of a long call after eviction.
> 3. The Workers WebSocket single-message limit. Billing for several node connections and heartbeats under Hibernation [F3].
> 4. The sandbox flags and subscription policy of `codex exec` / `claude -p` [T2][T5]. FTS5. The false-positive rate of the memory filter. The node’s proxy reading, Secret Service, and the Linux tray. The scope of request logs, and the licences of `agents` and `pi-durable`.

## 15. Backlog

| Priority | Item | Notes |
| --- | --- | --- |
| P2 | A fallback to an external `cua-driver mcp` | Optionally, the machine can switch to the user’s own installed official `cua-driver mcp` (stdio) [N1], attached to the same cua layer. Used when a pinned revision has a long-running problem on some platform, or for an elevated Windows target [E7]. The cost: a separate install, macOS permission recorded under the name CuaDriver.app [E6], and a version and telemetry that tinyBot does not control [U5]. The first version does not implement it, and the settings have no corresponding field |

The P2 here is a priority. It is unrelated to the phase numbers in section 12.

## 16. Sources

Only the fact-summary files in this directory were used (2026-12-04 through 12-09, including `CUA_EMBEDDING.md`, `CUA_FACTS.md` and `CF_FACTS.md`) and the existing sources they cite. Where they conflict, the newer one wins. The network was not accessed while this was written.

| # | Source | Used for |
| --- | --- | --- |
| E1 | `https://github.com/trycua/cua` (main `fbb7442`) `LICENSE`; `libs/cua-driver/rust/Cargo.toml` | MIT |
| E2 | Same repository, `libs/cua-driver/rust/crates/` | Library crates have `publish = false` and are depended on by git revision |
| E5–E8 | Same repository, `EMBEDDING.md` (that is, `CUA_EMBEDDING.md` in this directory) | The overlay; `serve --embedded`, the host component and generations; platforms; permission mode and variables |
| E9 | Same as E1, a repository check | The CLI honours `DO_NOT_TRACK` |
| E11 | `https://github.com/trycua/cua/releases` | 0.73.7 (12-08), 0.74.2 (12-09) |
| K1 K2 | The per-call wait, macOS attribution, `check_permissions` and Troubleshooting sections inside E5 | One desktop action at a time; TCC attribution, cache and signature; the self-check |
| H1 | Chen’s own measurement on his MacBook (not a document) | pi attached to `cua-driver mcp`, 63 tools |
| N1 | `https://cua.ai/docs/cua-driver/reference/cli/serve-and-configure` | `cua-driver mcp` is stdio; Windows and Linux hold their own runtime; macOS proxies to the daemon |
| M1 M2 | `https://modelcontextprotocol.io/specification/2025-11-25/basic/transports` | A custom transport is allowed; Origin checks and authentication for Streamable HTTP |
| R1 | `https://github.com/trycua/cua/blob/main/libs/cua-driver/rust/CHANGELOG.md` | Version and schema changes |
| R2 | Release notes at `https://github.com/trycua/cua/releases` | Per-platform artifacts, Linux preview |
| P1 | `https://developers.cloudflare.com/agents/harnesses/pi/` | The shape of the Pi harness, no CLI, DO SQLite, alarm resume |
| P2 | `https://developers.cloudflare.com/agents/tools/filesystem/` | Workspace, and exec is not a shell |
| P3 | `cloudflare/agents` examples/next/harnesses/pi/README.md | A Pi plus Workspace example |
| P4 | `earendil-works/pi` packages/durable README | CodingTools needs an ExecutionEnv; `ToolRegistration` and `replay: safe\|unsafe` |
| C1 | `https://developers.cloudflare.com/agents/harnesses/codex/`; `…/claude-code/` | ContainerHarness, the API-key example, a token left in a snapshot |
| C2 | GitHub `openai/codex` PR #9333 | `codex login --device-auth` |
| T1 | `https://code.claude.com/docs/en/legal-and-compliance` | Commercial Terms, and credentials must not be collected, stored or intermediated |
| T2 | Anthropic Agent SDK documentation; secondary summaries sekin.in and appmorphy.com (2026-12-03) | Subscription limits and `claude -p` (needs verification) |
| T3 | `https://openai.com/policies/sign-in-with-chatgpt-terms/` | SIWC: the token is persisted locally |
| T5 | GitHub `alexander-zimmermann/lares` issue #1820 (secondary) | Third-party reuse of Codex OAuth is tolerated |
| U1 | `https://cua.ai/docs/cua-driver` | Background operation, and it does not call a model API |
| U2 | `https://cua.ai/docs/cua-driver/quickstart` | Install commands, the Windows desktop session |
| U5 | `https://cua.ai/docs/cua-driver/guides/operate` | CLI telemetry is on by default, and the command that turns it off |
| F1 | `https://developers.cloudflare.com/workers/platform/limits/` | CPU, 128 MB, cannot spawn |
| F2 | `…/workers/platform/pricing/` | Paid $5, and what is included |
| F3 | `…/durable-objects/platform/pricing/` | DO included amounts, sleep, WebSocket 20:1 |
| F4 | `…/agents/` | Pi Durable is experimental |
| F5 | `…/workers-vpc/` | VPC beta, UDP 7844 |
| F6 | `tailscale.com/docs/concepts/userspace-networking`; ivor.dev (2026-11-19); `littledivy/tailnet-do` | A Container userspace tailnet; tailnet-do is unofficial and has no licence |
| F8 | GreatFire (2026-12-01); the chendahuang.com Cloudflare handbook | `workers.dev` is blocked, and Access and Turnstile are unavailable |
| F9 | `https://developers.cloudflare.com/china-network/` | China Network requires Enterprise plus an ICP filing |

## Document note

| | |
| --- | --- |
| Model | `claude-opus-5-5-high` (Claude Opus 5.5) |
| Date | 2026-12-10 |
| Inputs | `V7_BRIEF.md`, the base design, and the fact-summary files in this directory (including `CUA_EMBEDDING.md`) |
| Not done | huashu-design was not run. The network was not accessed. No implementation code was written |
| Translation | English translation of that locked document. Decisions were not changed. The Chinese source is not stored in this repository |
