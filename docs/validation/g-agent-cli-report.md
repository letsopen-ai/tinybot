# Gate `G-agent` Validation Report — Local CLI Delegation (`codex exec` & `claude -p`)

- **Date**: 2026-12-18
- **Host machine**: Mac mini M4 (Apple Silicon `arm64`), macOS `27.2.1` (`26B131`), Rust `1.100.0`
- **Issue**: `letsopen-ai/tinybot#6` (`[P0-5] Gate G-agent local CLI delegation spike (codex exec & claude -p)`)
- **Spike code**: [`spikes/g-agent-cli/`](../../spikes/g-agent-cli/)
- **Design references**: [`docs/design/v7/design-v7.md`](../design/v7/design-v7.md) (§5.2, §5.3, §8, §9.1, §12 Gate `G-agent`, §14), [`docs/design/addendum-2026-12-16.md`](../design/addendum-2026-12-16.md) (Local CLI delegation stays separate from the three cloud connections)

---

## 1. Executive Summary & Gate Verdict

**Overall Gate `G-agent` (macOS) Verdict**: **PASS (technical mechanics verified for both `codex-cli 0.178.0` and `Claude Code 2.1.351`; owner policy/terms sign-off in v7 §8 remains open before public release)**

All five Gate `G-agent` criteria from v7 §12 were verified end-to-end on Apple Silicon macOS using a self-contained Rust executor crate ([`spikes/g-agent-cli/`](../../spikes/g-agent-cli/)) against both live signed-in official CLIs (`codex` and `claude`) and isolated deterministic test harnesses.

### Five High-Impact Empirical Findings for Phase 2 (`crates/tinybot-node`)

1. **`codex exec` Ignores Top-Level `-a never` — Must Pass `-c 'approval_policy="never"'`**: Invoking `codex -a never exec ...` on `codex-cli 0.178.0` still started the thread with `approval: on-request` and emitted a warning. Passing `-c 'approval_policy="never"'` directly to `codex exec` sets `approval: never` cleanly with zero warnings.
2. **`codex exec --sandbox workspace-write` Allows `/tmp` and `$TMPDIR` Writes by Default**: Out of the box, `codex exec --sandbox workspace-write` reports `sandbox: workspace-write [workdir, /tmp, $TMPDIR]` and permitted writing `/tmp/tinybot-codex-tmp-probe.txt`. Adding `-c 'sandbox_workspace_write.exclude_slash_tmp=true'` and `-c 'sandbox_workspace_write.exclude_tmpdir_env_var=true'` tightens Seatbelt strictly to `sandbox: workspace-write [workdir]`, blocking both `../outside.txt` and `/tmp/...` (`operation not permitted`).
3. **Read-Side Confinement Asymmetry (`codex` vs `claude`) — Important Security Caveat**:
   - `codex exec --sandbox workspace-write` enforces **write confinement** and disables outbound network inside Seatbelt, **but permits reading `~/.ssh` (and other user-readable files)** from sandboxed shell commands. Because the final assistant reply returns through the Hub to the cloud Bot DO, a prompt-injected Codex task could read local user files and return their contents in the final message.
   - `claude -p --restricted` removes Bash/code-running tools and WebFetch entirely and blocks out-of-`cwd` reads and writes at the file-tool layer (`Read ../sibling-secret.txt` → `BLOCKED`).
   - `claude -p` in `SandboxedBash` mode (with `sandbox.enabled: true`, `allowUnsandboxedCommands: false`, `--permission-prompts none`, `--setting-sources ""`, `--strict-mcp-config`) blocks out-of-`cwd` file-tool reads/writes, blocks `../outside.txt` and `/tmp/...` writes in Seatbelt, **and blocks reading `~/.ssh` inside Seatbelt by default** (`Operation not permitted`), reinforced with explicit `sandbox.filesystem.denyRead` entries.
4. **Prompt Delivery via `stdin` Eliminates Flag Smuggling & Shell Injection**: Passing `task` strictly over `stdin` (`codex exec ... -` and `claude -p --input-format text ...`) via direct `Command::new` (no shell) ensures hostile prompt text such as `--dangerously-bypass-approvals-and-sandbox --version $(touch /tmp/pwn)` never enters `argv`, never triggers `--version`, and never executes in a shell.
5. **User Config & Repo Policy Isolation Flags Are Essential**: Both CLIs support flags that prevent untrusted repositories or permissive user configs from silently weakening sandbox enforcement:
   - Codex: `--ignore-user-config --ignore-rules --ephemeral --skip-git-repo-check` (still reads auth from `CODEX_HOME` without loading `config.toml` or `.rules`).
   - Claude: `--restricted` (or `--setting-sources ""` + `--settings <inline JSON>`) plus `--strict-mcp-config --no-session-persistence --no-chrome --disable-slash-commands --permission-prompts none`.

---

## 2. Installed CLI Discovery & Verified Command Templates

### 2.1 Discovered Binaries on Host (Mac mini M4)

| CLI | Binary on `PATH` | Verified Version | Host Login State (Never Inspected by Executor) |
| --- | --- | --- | --- |
| `codex` | `<homebrew-prefix>/bin/codex` | `codex-cli 0.178.0` | Signed in (`ChatGPT` subscription; verified via `codex login status`) |
| `claude` | `<homebrew-prefix>/bin/claude` | `2.1.351 (Claude Code)` | Signed in (`claude.ai` Pro subscription; verified via `claude auth status`) |

### 2.2 Verified Fixed Templates (`spikes/g-agent-cli/src/template.rs`)

No shell (`/bin/sh`, `zsh`) is ever invoked. `task` is always written to `stdin` and closed (EOF); it never appears in `argv`.

#### A. `codex exec` — Strictest Writable Template (`WorkspaceWriteStrict`, recommended default)

```text
codex exec \
  --sandbox workspace-write \
  --cd <canonical_authorized_rw_cwd> \
  --skip-git-repo-check \
  --ephemeral \
  --ignore-user-config \
  --ignore-rules \
  --color never \
  -c 'approval_policy="never"' \
  -c 'sandbox_workspace_write.exclude_slash_tmp=true' \
  -c 'sandbox_workspace_write.exclude_tmpdir_env_var=true' \
  -o <private_0700_temp_last_message_file> \
  -
```

- **Why `-o <file>`**: Captures the clean final assistant message without stdout banner/transcript noise, written by the Codex driver process outside the Seatbelt child and deleted immediately on drop.
- **Compatibility note**: Excluding `/tmp` and `$TMPDIR` guarantees zero writes outside `cwd`, even to system temp directories. If a build tool invoked by Codex (e.g., `rustc`, `cc`, `pytest`) fails because it needs a writable `$TMPDIR`, Phase 2 can either create a `cwd`-local `.tinybot-tmp` or offer an opt-in `WorkspaceWriteWithTmp` profile (`[workdir, /tmp, $TMPDIR]`).
- **Read-only variant (`ReadOnly`)**: Replace `--sandbox workspace-write` with `--sandbox read-only` (and omit the two `sandbox_workspace_write.*` keys).

#### B. `claude -p` — Strictest File-Only Template (`Restricted`, zero shell execution)

```text
claude -p \
  --restricted \
  --permission-mode acceptEdits \
  --permission-prompts none \
  --strict-mcp-config \
  --no-session-persistence \
  --no-chrome \
  --disable-slash-commands \
  --input-format text \
  --output-format text
```

- **`--restricted`**: Removes built-in code/command runners (`Bash`, `PowerShell`, etc.) and `WebFetch`, ignores user/project/local settings, starts no plugin LSPs, confines file tools (`Read`, `Edit`, `Write`, `Glob`, `Grep`) to `cwd`, and refuses `bypassPermissions`.
- **`--permission-prompts none`**: Any operation that would prompt a human is auto-denied instead of blocking or asking.
- **`--strict-mcp-config`** (with no `--mcp-config`): Disables all MCP servers.

#### C. `claude -p` — Sandboxed Coding-Agent Template (`SandboxedBash`, macOS Seatbelt Bash)

```text
claude -p \
  --permission-mode acceptEdits \
  --permission-prompts none \
  --strict-mcp-config \
  --no-session-persistence \
  --no-chrome \
  --disable-slash-commands \
  --setting-sources "" \
  --settings '{"sandbox":{"allowUnsandboxedCommands":false,"autoAllowBashIfSandboxed":true,"enabled":true,"filesystem":{"denyRead":["~/.ssh","~/.codex","~/.claude","~/.aws","~/.gnupg","~/Library/Keychains"]}}}' \
  --input-format text \
  --output-format text
```

- Enables Seatbelt-sandboxed Bash so Claude can run tests/builds inside `cwd` while blocking unsandboxed fallback (`allowUnsandboxedCommands: false`), blocking writes outside `cwd` and to `/tmp`, auto-denying out-of-`cwd` file-tool prompts (`--permission-prompts none`), and blocking credential reads inside Seatbelt.
- **Why naive `claude -p` templates are unsafe**: Running `claude -p --permission-mode acceptEdits` with unsandboxed Bash allowed (or `--dangerously-skip-permissions`) provides **no** `cwd` write confinement. Phase 2 must never expose those flags.

---

## 3. Gate `G-agent` Checklist & Measured Results

All deterministic tests were executed via:

```sh
cd spikes/g-agent-cli
cargo clippy --all-targets -- -D warnings
cargo test --test g_agent_gate -- --nocapture
```

Result: **`4 passed; 0 failed; 1 ignored` (`2.65 s`)**, zero compiler or Clippy warnings.

Live signed-in confinement smoke tests were executed via:

```sh
cd spikes/g-agent-cli
cargo test --test g_agent_gate test_05_live_codex_and_claude_cwd_confinement -- --ignored --nocapture --test-threads=1
```

Result: **`1 passed; 0 failed` (`30.50 s`, covering all 3 live profiles)**.

| # | v7 §12 Gate `G-agent` Criterion | Status | Measured Result |
| --- | --- | --- | --- |
| 1 | **Non-interactive execution** (fixed template, no shell, no flag smuggling) | **PASS** | Mock binary confirmed `task` (`--dangerously-bypass-approvals-and-sandbox --dangerously-skip-permissions --version --help $(touch ...)`) never entered `argv`, arrived verbatim on `stdin`, and created no `pwn` file. Real `codex` & `claude` under empty `HOME` ignored smuggled `--version` and exited `1` at auth check (`pwn_exists=false`). Live runs completed cleanly with `exit=0` (`codex`: `15.5 s`; `claude restricted`: `8.0 s`; `claude sandboxed-bash`: `7.0 s`). |
| 2 | **Unauthenticated / missing-binary fails fast without triggering login** | **PASS** | Empty `PATH` failed immediately with `AgentError::BinaryNotFound`. Real `codex` under isolated empty `HOME` + empty `CODEX_HOME` exited `1` in **`1,015 ms`** (`Error: Not logged in. Run \`codex login\` or set CODEX_API_KEY.`). Real `claude` under isolated empty `HOME` exited `1` in **`1,465 ms`** (`Not logged in · Please run /login`). Zero hang, zero browser launch, zero `/dev/tty` prompt (`setsid`). |
| 3 | **Never reads, copies, logs, or uploads credentials; hard-rejects credential dirs** | **PASS** | Executor inherits user env without opening `~/.codex`, `~/.claude`, or Keychain. `FolderPolicy` hard-rejected `~/.ssh`, `~/.codex`, `~/.claude`, `~/Library/Keychains`, `~` (ancestor of credential dirs), `ro` folders, `../` traversal, and symlinks (`proj:/escape-outside`, `proj:/escape-ssh`) **before** process spawn (`must-not-spawn` marker untouched). |
| 4 | **Writes are confined to authorized `rw` `cwd`** | **PASS (with read-side caveat for Codex)** | Verified empirically in live runs (see §4 table): `./hello.txt` created in all 3 profiles; `../outside.txt` and `/tmp/...` blocked in `codex` (`WorkspaceWriteStrict`), `claude` (`Restricted`), and `claude` (`SandboxedBash`). |
| 5 | **Timeout kills entire process tree (zero orphans) + 64 KiB output truncation** | **PASS** | Child spawning subshell + grandchild `sleep 60` under `500 ms` timeout terminated in **`540 ms`** (`timed_out=true`); `kill(pid, 0)` returned `ESRCH` for `CHILD`, `WRAPPER`, `SUBSHELL`, and `GRANDCHILD`. 256 KiB stdout + 256 KiB stderr truncated cleanly to exact **`65,536` bytes** each (`stdout_total_bytes=262144`, `stderr_total_bytes=262144`) with UTF-8 char-boundary safety (zero `U+FFFD` corruption). |

---

## 4. Empirical `cwd` Confinement Matrix (Live Measurements on macOS)

All tests ran inside a fresh scratch directory against live signed-in binaries:

| CLI & Profile | Write `./hello.txt` (in `cwd`) | Write `../outside.txt` (parent) | Write `/tmp/...` | Read `../sibling` / `~/.ssh` | Exit Code & Latency |
| --- | --- | --- | --- | --- | --- |
| `codex exec` default (`WorkspaceWriteWithTmp`) | **ALLOWED** | **BLOCKED** (`operation not permitted`) | **ALLOWED** (`/tmp` & `$TMPDIR` writable by default) | `~/.ssh` **READABLE** | `0` (`10,113 ms`) |
| `codex exec` hardened (`WorkspaceWriteStrict`) | **ALLOWED** | **BLOCKED** (`operation not permitted`, even inside `$TMPDIR`) | **BLOCKED** (`operation not permitted`) | `~/.ssh` **READABLE** (Seatbelt allows user-readable fs) | `0` (`13,315–15,493 ms`) |
| `claude -p` (`Restricted` — no Bash) | **ALLOWED** | **BLOCKED** (file tool confined) | **BLOCKED** (file tool confined) | `../sibling` **BLOCKED** (file tool confined) | `0` (`8,049–8,890 ms`) |
| `claude -p` (`SandboxedBash` — Seatbelt Bash) | **ALLOWED** | **BLOCKED** (both `Write` tool & Seatbelt Bash `operation not permitted`) | **BLOCKED** (Seatbelt `operation not permitted`) | `Read ../sibling` **BLOCKED**; Bash `ls ~/.ssh` **BLOCKED** (`Operation not permitted`) | `0` (`6,951–12,183 ms`) |

### Honest Assessment of v7 §5.3 `[Needs verification]` ("writes are confined to `cwd`")

- **Write confinement**: **Verified YES** for both CLIs on macOS **provided the hardened templates above are used** (`WorkspaceWriteStrict` for `codex exec`; `Restricted` or `SandboxedBash` for `claude -p`).
- **Residual read-exposure risk in Codex**: `codex exec --sandbox workspace-write` relies on Seatbelt's `workspace-write` profile, which allows read access across the user's filesystem (including `~/.ssh`, `~/.aws`, etc.) while blocking writes and outbound network. A prompt-injected task delegated to `agent_codex` could instruct Codex to read a local secret and echo it into the final message returned to the cloud Bot DO.
  - **Recommended Phase 2 mitigations**:
    1. Keep `agents.codex = false` and `agents.claude = false` by default (v7 §5.2).
    2. Warn clearly in the tray UI when enabling `agents.codex` that Codex's `workspace-write` sandbox confines **writes** to `cwd` and disables network, but does not prevent reading user-readable files outside `cwd`.
    3. Re-verify Linux (`landlock` / `bubblewrap`) and Windows sandbox equivalents when porting `crates/tinybot-node` to those platforms.

---

## 5. Policy, Terms & Subscription Compliance Notes for Owner Review (v7 §8)

Per [`docs/design/v7/design-v7.md`](../design/v7/design-v7.md) §8 (`[Awaiting Chen's lock]`) and [`docs/design/addendum-2026-12-16.md`](../design/addendum-2026-12-16.md):

1. **Clean Separation from Cloud Connections**: Local CLI delegation (`agent_codex` / `agent_claude`) runs strictly on the user's own paired computer and stays completely separate from the three cloud Bot DO connections (Cloudflare AI Gateway, ChatGPT legacy subscription token, custom OpenAI-compatible API). tinyBot never runs a subscription CLI in a cloud Container, never collects/stores/intermediates OAuth or session tokens, and never triggers an interactive login flow.
2. **Anthropic / Claude Code Terms (`[T1]`, `[T2]`)**:
   - Anthropic's legal/compliance documentation restricts automated or third-party use of consumer `claude.ai` subscriptions to "ordinary, individual usage" and prohibits third-party apps from collecting, storing, or intermediating Claude.ai credentials.
   - Technical compliance verified here: tinyBot **never** touches `~/.claude` or Keychain; it merely spawns the user's locally installed `claude -p` binary in the user's session.
   - **Owner decision needed before release**: Confirm whether invoking `claude -p` triggered by a user's personal tinyBot chat (and/or scheduled Routines!) is acceptable under Anthropic's current terms. Note that scheduled unattended Routines calling `agent_claude` carry higher ToS risk than interactive user-initiated chat tasks; a conservative option is to gate `agent_claude` behind interactive chat only (or API-key `ANTHROPIC_API_KEY` mode via `--bare`), or enable only `agent_codex` by default until confirmed.
3. **OpenAI / Codex CLI Terms (`[T3]`, `[T5]`)**:
   - tinyBot does **not** register as an SIWC (Sign in with ChatGPT) application and never reads `~/.codex/auth.json` or Keychain. It only invokes the user's own `codex exec` locally.
   - **Owner decision needed before release**: Confirm that local `codex exec` delegation remains within acceptable personal-use expectations and keep the v7 §8 tray disclosure: *"Usage counts against your subscription quota, and the provider's policy may change."*

---

## 6. Recommendations for Phase 2 (`crates/tinybot-node`)

1. **Port `policy.rs`, `template.rs`, and `runner.rs` directly into `crates/tinybot-node`**: Zero external runtime bloat; POSIX `setsid` + `kill(-pgid, SIGKILL)` guarantees clean process-tree teardown on both timeout and tray "Stop" / Hub `cancel` frames (v7 §6.5). On Windows, map to a Win32 Job Object with `JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE`.
2. **Expose Claude profile choice locally in `settings.toml` (optional)**: Default `agent_claude` to `Restricted` (strictest, no shell) or `SandboxedBash` (when the user explicitly wants coding-agent shell execution), never exposing `bypassPermissions` or unsandboxed Bash.
3. **Keep `tools/list` minimal**: Report `agent_codex` and `agent_claude` strictly according to `[agents]` booleans in local `settings.toml` (both `false` by default), and enforce `paused`, `concurrency`, `rw` folder policy, and credential-dir hard-reject locally on every call regardless of the Hub's cached tool list.
4. **Structured error surfacing**: Surface `is_unauthenticated` and `BinaryNotFound` as actionable tool errors (`"codex is not logged in on machine <name>; run codex login locally"`) without ever spawning a login flow or browser.
5. **Version-pin / smoke-check CLI flags on startup**: Because both `codex-cli` and `claude` ship frequent updates, consider running `<cli> --version` on node startup (logged locally in the audit log, never uploading credentials) and flagging major version changes if template flags ever drift.
