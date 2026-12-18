# Gate `G-agent` Local Agent CLI Delegation Spike

Self-contained Rust spike implementing and validating tinyBot design v7 §5.2, §5.3, §8, and §12 Gate `G-agent` for non-interactive local CLI delegation (`codex exec` and `claude -p`).

## Architecture

- [`src/policy.rs`](src/policy.rs): Enforces local `[[folders]]` authorization (`alias:/relative-path`), `rw`-only requirement, `canonicalize()` symlink containment, and hard-rejection of credential directories (`~/.ssh`, `~/.codex`, `~/.claude`, `~/Library/Keychains`, etc.) and their ancestors (`~`, `/`).
- [`src/template.rs`](src/template.rs): Fixed shell-free command templates for `codex exec` (`WorkspaceWriteStrict`, `WorkspaceWriteWithTmp`, `ReadOnly`) and `claude -p` (`Restricted`, `SandboxedBash`). Prompt text is always piped via `stdin`, never interpolated into `argv`.
- [`src/runner.rs`](src/runner.rs): Direct process spawning (`Command::new`, no shell), inherited user environment without touching credential files, POSIX session/process-group isolation (`setsid`) + full process-tree kill (`kill(-pgid, SIGKILL)`), and UTF-8-safe 64 KiB bounded output truncation.

## Running Verification

### 1. Deterministic Gate `G-agent` Suite (offline, zero quota)

```sh
cd spikes/g-agent-cli
cargo clippy --all-targets -- -D warnings
cargo test --test g_agent_gate -- --nocapture
```

### 2. Live Signed-In `cwd` Confinement Smoke Tests

Requires locally logged-in `codex` and/or `claude` CLIs (uses the host's own login state without reading or logging credentials):

```sh
cd spikes/g-agent-cli
cargo test --test g_agent_gate -- --ignored --nocapture --test-threads=1
```

Optional: set `G_AGENT_TEST_TMP=/path/to/scratch/outside/tmpdir` to verify confinement outside macOS `$TMPDIR` as well.

### 3. CLI Discovery & Template Inspector

```sh
cd spikes/g-agent-cli
cargo run
```

See [`docs/validation/g-agent-cli-report.md`](../../docs/validation/g-agent-cli-report.md) for measured results and policy caveats.
