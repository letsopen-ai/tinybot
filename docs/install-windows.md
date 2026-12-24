# Install tinybots on Windows (unsigned preview)

This page builds and installs the unsigned Windows preview of the tinybots
desktop node on Windows 10 or 11, x86_64. The installer is for the current
user, runs inside the signed-in desktop session and never registers a Windows
service. The pinned `cua-driver` is included, so there is nothing else to
install.

The build is not code-signed yet. Windows SmartScreen will warn that the
publisher is unknown; the installer is otherwise a normal per-user package.

## Build

You need:

- Windows 10 or 11, x86_64
- Rust (`cargo` and `rustc`) with the MSVC toolchain
- Node.js 22 or newer
- NSIS (`choco install nsis`)

From the repository root, in PowerShell or Command Prompt:

```bat
node scripts\package-windows.mjs
```

The script downloads the official pinned `cua-driver` Windows release, checks
the archive SHA-256 against `crates/tinybots-node/cua-driver.pin.windows.json`,
checks every file it stages again, builds the node and creates the installer.
It stops with a plain message if a checksum does not match.

The output is:

- `target\release\bundle\nsis\tinybots_0.2.0_x64-setup.exe`

`package:windows` in `package.json` runs the same script through pnpm.

## Install or upgrade

1. Run `tinybots_0.2.0_x64-setup.exe`.
2. Keep the default folder or choose another folder under your own profile.
   The installer does not ask for administrator rights.
3. Choose **Install**. Start menu shortcuts are created for tinybots and its
   uninstaller.

You can install a newer build over a running copy. The installer asks the
running tinybots to quit, waits for it, and only then replaces the program files;
silent mode (`/S`) does the same. If a file still cannot be replaced, the
installer stops with a clear message and a non-zero exit code instead of
leaving a half-updated copy. Settings, the audit log and the pairing key are not
touched by an upgrade.

The installer writes:

- `%LOCALAPPDATA%\Programs\tinybots\tinybots.exe`
- `%LOCALAPPDATA%\Programs\tinybots\cua-driver.exe`, `cua_driver_sdk.dll` and
  `cua-cursor-theme.exe` (the pinned driver; the reserved
  `cua-driver-uia.exe` helper is deliberately not bundled)
- the licence and third-party notice files

It does not start the app, add a service, or add a login item. Start at login
is a switch in the tinybots window and off by default; it uses the per-user
`Run` key, still inside your session.

## Run the self-check

The installed app can check itself without opening a window:

```bat
"%LOCALAPPDATA%\Programs\tinybots\tinybots.exe" --self-check-out "%TEMP%\tinybots-self-check.json"
type "%TEMP%\tinybots-self-check.json"
```

It exits non-zero when a required check fails. The JSON report covers:

- the app binary and a writable per-user data folder;
- a real write, read and delete in the **Windows Credential Manager**;
- the bundled `cua-driver.exe` SHA-256 against the committed pin, its reported
  version and its tool list, with telemetry and update checks disabled;
- the Windows session used for screen control, and the screen permission state
  that was actually checked.

No absolute path is printed, so the report is safe to attach to a bug report.

## What the preview does

- **Files and Commands** start on, as on macOS. The deny list is checked after
  resolving symlinks, junctions, 8.3 short names, `..`, drive letters, UNC
  paths and letter case. tinybots' own data folder is always refused.
- **Screen** starts off. It needs tinybots to run in the same Windows session as
  the signed-in desktop. When that is not the case, the Screen tile says so and
  Files and Commands keep working. An elevated or UWP target is not supported in
  this preview.
- **Secrets** go in the Windows Credential Manager. If it is not available,
  tinybots says so and refuses to save the pairing key; it never falls back to a
  plain file.
- **Codex and Claude** stay off by default, as on macOS.

There are no macOS permission steps on Windows: no Accessibility, Screen
Recording or Full Disk Access rows and no macOS first-run guide.

## What a hosted runner does not prove

The Windows CI job builds the installer, installs it for the runner's user,
runs the self-check and runs the pairing path against a loopback fake Hub. Its
session probe can pass, but it cannot show that capture and input reach a real
desktop, so it cannot prove screen control works on your PC. After installing on
a real computer:

1. Pair the computer in the tinybots web app.
2. Open **Screen**, turn it on and check that the tile reaches **On**.
3. Ask a bot for one screenshot and one click in a window you can see.

## Upgrading from a pre-rebrand preview

The rebranded installer looks for the old per-user preview under
`%LOCALAPPDATA%\Programs\tinyBot`, runs its uninstaller when it is registered,
and removes leftover program files, shortcuts and registry entries. It does not
delete user data: an upgraded install keeps using
`%APPDATA%\tinyBot` (settings, audit log, pause file and the 0600 key
fallback), so the computer stays paired. A fresh install uses
`%APPDATA%\tinybots`.

The start-at-login value is now `tinybots`; the app removes the old `tinyBot`
value when you next toggle the switch, and the uninstaller removes both.

## Uninstall

You can uninstall while tinybots is running. The uninstaller asks the running
app to quit, ends it if it does not, and removes the start-at-login entry. It
does **not** delete your settings, audit log or pairing key, so reinstalling
keeps this computer paired. To remove those as well, unpair first:

1. Open the tinybots window and choose **Settings** with the gear, then
   **Unpair…**. This stops the node and the embedded driver, deletes the key
   from the Windows Credential Manager, and deletes
   `%APPDATA%\tinybots\credentials.json`.
2. Remove this computer in the tinybots web app as well.
3. Open **Settings → Apps → Installed apps**, find **tinybots**, and choose
   **Uninstall**. You can also run
   `%LOCALAPPDATA%\Programs\tinybots\uninstall.exe`.
4. To remove settings and the local audit log, delete `%APPDATA%\tinybots` or
   the older `%APPDATA%\tinyBot` if you upgraded from a preview build. If a
   credential entry is left behind, open **Credential Manager → Windows
   Credentials** and remove the `ai.letsopen.tinybots` (or older
   `ai.letsopen.tinybot`) entry.

If you skip **Unpair…**, the key stays in the Windows Credential Manager and
the computer stays listed in the web app until you remove it there. The
uninstaller also removes the start-at-login value, so tinybots does not come back
at login.

## Troubleshooting

- **SmartScreen blocks the installer.** Choose **More info**, then **Run
  anyway**. The build is unsigned on purpose in this preview.
- **The self-check says the Credential Manager is not available.** Sign in to
  Windows with this account and run it again. tinybots will not store the key in
  a plain file.
- **The Screen tile says screen control is not offered.** tinybots is not in the
  signed-in desktop session (for example it was started from a service session).
  Start it from the Start menu while signed in.
- **Nothing appears in the notification area.** The tray icon needs the normal
  Windows shell; check **Settings → Personalisation → Taskbar → Other system
  tray icons**.
