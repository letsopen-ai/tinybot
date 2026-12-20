# Windows and Linux preview: platform findings

**Work in progress, part of issue #20.** This report records what was
macOS-only in the desktop node, what the pinned `cua-driver` 0.77.1 offers on
each platform, what this pull request changes, and what only a real computer can
still show. Later decisions win over v7; the deny-list rules in
[v1 local permissions](../decisions/v1-local-permissions.md) are used here.

## What was macOS-only

The node was already split by platform, but only macOS had a package and a
permission flow. The table lists the gaps found before this change and what
this pull request does about them.

| Area | macOS | Windows and Linux before | Now |
| --- | --- | --- | --- |
| Packaging | Ad-hoc or Developer ID `tinyBot.app` plus `.dmg`, driver signed first, notarization optional | Nothing: no installer, no package | Unsigned per-user NSIS installer; Linux preview `.deb` with a systemd user unit and a SHA-256 checksum |
| Bundled driver | `tinyBot.app/Contents/Helpers/cua-driver`, arm64, signed with the app | The code could find `cua-driver.exe` or `cua-driver` next to the executable, but no package supplied one | Pinned per-platform releases with archive and per-file SHA-256 checks; staged files checked again; installed binary checked by `--self-check` |
| Secret storage | Keychain, with a 0600-file fallback | `keyring` would select the Credential Manager or Secret Service, but a failure silently fell back to a plain file | Windows uses the Credential Manager and Linux the Secret Service only. A missing store is reported plainly and never replaced by a plain file. macOS keeps its existing fallback |
| Paths | `~/Library/Application Support/tinyBot` | `%APPDATA%\tinyBot` and `$XDG_CONFIG_HOME/tinyBot` already existed, but the default deny list still held macOS paths | Platform-specific credential defaults (including `AppData\Roaming\GitHub CLI`, `AppData\Roaming\gcloud` and `AppData\Roaming\gnupg` on Windows); Windows device-namespace and local-share aliases are refused before resolution; a writable-folder check in the self-check |
| Login start | LaunchAgent plist | Windows `HKCU\...\Run` already existed; Linux wrote an XDG autostart entry | Windows keeps the per-user Run key and the uninstaller removes it; Linux uses the packaged systemd user unit and removes the old XDG entry |
| Screen permission | TCC Accessibility and Screen Recording, Full Disk Access, System Settings hooks, generation restart | A missing `cfg` branch returned “everything granted” on other systems | A checked desktop-session probe: the process's own Windows session must be an active desktop (a Remote Desktop session counts; session 0 and disconnected sessions do not), or the Linux session needs X11. Wayland and headless sessions are reported as an `unavailable` state, not a failure, with no screen tools; nothing is claimed granted without the check |
| Window | Overlay title bar, Full Disk Access first step, macOS permission rows and Allow buttons | The window used the normal title bar but the screen panel still said “Allow it in macOS” | Full Disk Access and macOS permission steps stay macOS-only; the screen panel on Windows and Linux names the real reason and keeps Files and Commands working |
| Process handling | `posix_spawn` with `SETSID`, no fork from the GUI process | Windows Job Objects and Unix process groups already existed, but Windows command tests were missing | Windows executor tests now cover output and exit codes, a denied command, the process-tree timeout, local Stop killing the tree, and file read/write |
| Notifications | `UNUserNotificationCenter` | No-op | No change; not added in this preview |
| URL opener and folder picker | `/usr/bin/open`, `osascript` | `rundll32`, PowerShell folder dialog; `xdg-open`, `zenity`/`kdialog` | No change |
| Login-shell PATH | Login zsh/sh PATH read once with a deadline | Windows uses the process and per-user PATH locations; Linux reads the login shell | No change |
| Single instance | Loopback control port | Same portable implementation | No change |
| Driver environment | Allowlisted environment with telemetry and update checks off | The same short macOS allowlist would have hidden `DISPLAY`/`WAYLAND_DISPLAY` and the Windows system folders | Platform-specific allowlists add only the variables each platform needs; telemetry stays off |
| Driver socket | Private 0700 Unix socket directory | Windows named pipe path already existed | No change |

## What the pinned cua-driver 0.77.1 offers

The pin is `cua-driver-rs-v0.77.1` at commit
`d1e7dc7e4111cf2eaab6a021a9e7ea72574e6558`. The release publishes the same
version for macOS, Windows and Linux, so all platforms keep one revision and one
tool list.

| Platform | Assets used | What the driver offers | Limits |
| --- | --- | --- | --- |
| macOS arm64 | `darwin-arm64.tar.gz`, `ee6566…89a3` | Embedded daemon inside the app, TCC attributed to tinyBot, Accessibility and Screen Recording checks, `permissions status`, screen capture, background input, overlay | Needs a stable signature for TCC; unchanged by this pull request |
| Windows x86_64 | `windows-x86_64.zip`, `196df9…506d` | `serve --embedded` daemon over a named pipe, `mcp --embedded` stdio proxy, the platform's MCP tool surface (63 tools on the Windows runner), `doctor`, `list-tools`, screen capture and background input in the signed-in desktop session | An elevated or UWP target needs a High-IL daemon and is out of scope; the reserved `cua-driver-uia` helper is not bundled or connected; no per-app permission flow |
| Linux x86_64 preview | `linux-x86_64.tar.gz`, `e4d88e…3c3e` | The same embedded daemon, MCP proxy and platform tool surface on X11 (66 tools on the Linux runner), `doctor` reports the display server and AT-SPI bus | Wayland capture needs the upstream GNOME Shell helper, which this preview does not install; no per-app permission flow |

The packaged driver files are pinned by SHA-256 as well: `cua-driver.exe`,
`cua_driver_sdk.dll` and `cua-cursor-theme.exe` on Windows, and `cua-driver`,
`libcua_driver_sdk.so` and `cua-cursor-theme` on Linux. The Windows archive also
contains `cua-driver-uia.exe`; v7 says not to start or connect to the reserved
UIA pipe, so the installer deliberately leaves that helper out.

Upstream telemetry is on by default. The host already sets
`DO_NOT_TRACK=1`, `CUA_DRIVER_RS_TELEMETRY_ENABLED=0`, `CUA_TELEMETRY_ENABLED=0`,
`CUA_TELEMETRY=0` and `CUA_DRIVER_RS_UPDATE_CHECK=0` for the child; the
self-check runs `list-tools` with the same variables and a temporary
`CUA_DRIVER_RS_HOME`. A packet capture on each platform is still needed to prove
that no request leaves the machine; that is listed as not tested below.

## What CI proves

The `Desktop packages (Windows, Linux preview)` workflow builds each package,
installs it on a hosted runner, runs the installed app's `--self-check`, and
runs the same pairing path against a loopback fake Hub. The Rust job in `CI` now
runs on `windows-latest` as well as `ubuntu-latest`. No package is uploaded as
an artifact and no release is published.

The Windows self-check covers the installed binary, the Credential Manager, the
bundled driver digest, version and tool list, and the checked Windows session
state. The Linux self-check runs under `dbus-run-session` with a
`gnome-keyring` Secret Service and covers the same items plus the checked X11
state. Both jobs then launch the installed app normally (on Linux under a
virtual X display), wait for the window page's own `page_ready` signal, check
that it stays up for several seconds, and check that it exits cleanly. Both
runners reported `{"window_loaded":true}` and a zero exit code. The Windows job
also installs over a running copy and uninstalls while it runs with the
start-at-login value set, then checks that the app, the start-at-login value and
the program files are gone while settings remain. The Linux job started the
systemd user unit on its hosted runner; the manager reported the unit active
with a live main process. On the hosted runners the reports showed:

- Windows: `tinyBot.exe`, the Windows Credential Manager answered, the
  `cua-driver.exe` digest matched, the driver reported 0.77.1 and listed 63
  tools, and the desktop-session probe passed.
- Linux: `tinybot-node`, the Secret Service answered, the `cua-driver` digest
  matched, the driver reported 0.77.1 and listed 66 tools, and the session was
  reported as having no X11 display, so screen control was offered as
  unavailable while Files and Commands stayed on.
- Windows: the new executor tests passed for file read/write, command output
  and exit code, a denied command, the process-tree timeout, and local Stop
  ending the process tree.

The GitHub local-rehearsal job passes all twelve steps. On this Mac the
rehearsal currently stops earlier, at `DevTools Page.navigate timed out after
30000ms`, even after cherry-picking the rehearsal timeout commit; the step and
error are recorded here rather than hidden.

## What only a real computer can show

- **Windows screen control.** The runner's session probe can pass, but a hosted
  runner cannot show that capture and input reach a real desktop. One screenshot
  and one click on a real Windows PC still need checking, along with the High-IL
  limitation. A disconnected or locked session is reported as unavailable and
  is rechecked every second, so it recovers without restarting the app; a real
  RDP disconnect and reconnect still need checking by hand.
- **Linux X11 screen control.** The runner is headless, so the Screen tile is
  expected to say it is unavailable. The upstream `doctor` command on a real X11
  desktop is the right manual check.
- **Wayland.** Not offered by this preview. The upstream GNOME extension and its
  per-session consent flow remain future work.
- **Pairing through the installed window.** The package is installed, the window
  page is confirmed to load, and the pairing path is exercised against a
  loopback fake Hub, but pairing through the window's UI is not automated. The
  install pages list the manual steps.
- **Code signing and notarization.** Windows signing and Linux signing are not
  part of this change; issue #20 keeps that open for macOS notarization and the
  other platforms.
- **Telemetry packet capture.** The environment is set and the self-check shows
  the driver runs with it, but no packet capture is taken in CI.
