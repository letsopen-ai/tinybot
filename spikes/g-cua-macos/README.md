# Gate G-cua macOS Embedded `cua-driver` Spike

Self-contained single-process Rust + Tauri v2 spike validating **Gate `G-cua`** from [`docs/design/v7/design-v7.md`](../../docs/design/v7/design-v7.md) (§5.4, §7, §12) and the [16 Dec 2026 addendum](../../docs/design/addendum-2026-12-16.md).

- **Pinned upstream**: `trycua/cua` tag `cua-driver-rs-v0.77.1` (`d1e7dc7e4111cf2eaab6a021a9e7ea72574e6558`)
- **Process model**: Single-process Rust + Tauri v2 (`tauri 2.13.x`, **no** `tauri-plugin-shell`, **no** `open`/LaunchServices). Spawns `cua-driver serve --embedded` and `cua-driver mcp --embedded` directly via `tokio::process::Command` with a `0700` private socket directory, `0600` Unix socket, stdin liveness pipe (`--parent-liveness-stdio`), and strict `env_clear()` allowlist.
- **Validation report**: [`docs/validation/g-cua-macos-report.md`](../../docs/validation/g-cua-macos-report.md)

## Quick Start

1. Obtain the pinned `cua-driver` `0.77.1` binary (e.g. from the `cua-driver-rs-v0.77.1` GitHub release archive `cua-driver-rs-0.77.1-darwin-arm64.tar.gz`, verified against `SHA256SUMS`).
2. Run the automated Gate `G-cua` test suite:

```sh
cd spikes/g-cua-macos
CUA_DRIVER_BIN=/path/to/cua-driver \
  cargo test --test g_cua_gate -- --nocapture --test-threads=1
```

3. Run the single-process CLI self-check directly:

```sh
CUA_DRIVER_BIN=/path/to/cua-driver \
  cargo run -- --run-self-check
```

4. Optional: launch the Tauri v2 GUI window (same process as the Rust `EmbeddedDriverHost`):

```sh
CUA_DRIVER_BIN=/path/to/cua-driver cargo run
```

5. Optional: verify `bundle_identity: pass` (`identity_source: "parent_application"`) inside an ad-hoc signed `.app` bundle with `Contents/Helpers/cua-driver`:

```sh
cargo build
APP=/tmp/tinyBotSpike.app
rm -rf "$APP"
mkdir -p "$APP/Contents/MacOS" "$APP/Contents/Helpers"
cp target/debug/tinybot-g-cua-macos-spike "$APP/Contents/MacOS/tinybot-g-cua-macos-spike"
cp /path/to/cua-driver "$APP/Contents/Helpers/cua-driver"
cat > "$APP/Contents/Info.plist" <<'EOF'
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>CFBundleExecutable</key><string>tinybot-g-cua-macos-spike</string>
  <key>CFBundleIdentifier</key><string>ai.letsopen.tinybot.g-cua-spike</string>
  <key>CFBundleName</key><string>tinyBotSpike</string>
  <key>CFBundlePackageType</key><string>APPL</string>
</dict></plist>
EOF
codesign --force --sign - "$APP/Contents/Helpers/cua-driver"
codesign --force --sign - "$APP"
open -W -n "$APP" --args --run-self-check --output /tmp/tinybot-spike-bundle-check.json
cat /tmp/tinybot-spike-bundle-check.json
```
