# Install tinybots on macOS

This page is for building and trying the macOS desktop app from source. The
build produces `tinybots.app` and a `.dmg` for Apple silicon Macs (arm64). The
pinned `cua-driver` is built into the app, so there is nothing else to install.

The app is not signed with an Apple Developer ID yet. The build signs it
ad-hoc by default, which is enough to try it on the Mac that built it. macOS
may ask for confirmation the first time the app opens.

## Build

You need:

- macOS 13 or newer
- an Apple silicon Mac (M-series)
- Rust (`cargo` and `rustc`)
- Node.js 22 or newer and pnpm 10 or newer

From the repository root, run:

```sh
pnpm install --frozen-lockfile
pnpm run package:macos
```

This one command downloads the official pinned `cua-driver` macOS release,
checks its SHA-256 against the value committed in
`crates/tinybots-node/cua-driver.pin.json`, and stops if it does not match. It
then builds the Tauri app, puts the `arm64` driver at
`tinybots.app/Contents/Helpers/cua-driver`, signs the driver first and the app
second, creates the dmg, and checks the result. A failed check prints a plain
message and exits non-zero.

The outputs are:

- `target/release/bundle/macos/tinybots.app`
- `target/release/bundle/dmg/tinybots_0.1.0_aarch64.dmg`

Plain `cargo build`, `cargo test` and the Linux CI job do not need the driver
and do not run this packaging step.

### Signing and notarization (for maintainers)

By default the build uses an ad-hoc signature. To sign with a real identity,
set `APPLE_SIGNING_IDENTITY` in the environment; the build then signs the
driver and app with the hardened runtime and the minimum entitlements in
`crates/tinybots-node/packaging/macos/entitlements.plist`. If notarization
credentials are also present in the environment, the build notarizes and
staples the app and the dmg. Otherwise it prints a message saying notarization
was skipped. Credentials are never printed.

Supported notarization environment variables are `APPLE_KEYCHAIN_PROFILE`, or
`APPLE_ID` with `APPLE_PASSWORD` and `APPLE_TEAM_ID`, or `APPLE_API_KEY` with
`APPLE_API_ISSUER` (and optionally `APPLE_API_KEY_PATH`).

When the same Developer ID certificate exists in more than one keychain, set
`APPLE_SIGNING_KEYCHAIN` to the path of the keychain file to use together with
`APPLE_SIGNING_IDENTITY`. The build then passes `--keychain` to every `codesign`
signing step (driver, app and dmg). The script does not unlock the keychain or
change the keychain search list, so unlock it yourself first; if `codesign`
fails with `errSecInternalComponent`, the keychain is probably locked. Setting
`APPLE_SIGNING_KEYCHAIN` without `APPLE_SIGNING_IDENTITY`, or pointing it at a
missing file, stops the build early. The path is never printed. Without either
variable the build stays ad-hoc.

Downloading the official pinned `cua-driver` release and verifying its
checksum is a deliberate v1 choice. Building the driver from source in every
package build is left for later.

## Install an ad-hoc build

1. Open `target/release/bundle/dmg/tinybots_0.1.0_aarch64.dmg`.
2. Drag `tinybots` into `Applications`.
3. Open `tinybots` from `Applications`. If macOS blocks it because it is not
   from an identified developer, open **System Settings → Privacy & Security**,
   scroll to the security message and choose **Open Anyway**.

Do not move the app out of `Applications` after granting permissions; macOS
records permissions against the app at that location.

## The window

The tinybots window is 820 by 540 pixels and can be resized down to 720 by
500. Its left side always shows the present state in one word and one colour:
mint when bots can use this Mac, honey when they are stopped, apricot when
something needs you, and neutral while tinybots connects. The one action that
helps sits at the bottom of that side, and **Stop all bots** stays reachable
there in every paired, running state.

The right side lists what bots can use as five tiles: **Screen**, **Files**,
**Commands**, **Codex** and **Claude**. Choose a tile to see its switch, its
rules and any missing macOS permission. The gear opens **Settings**. Below the
tiles, **What they did today** lists local actions in plain words, grouped by
day. Nothing in that list is uploaded.

On macOS the title bar is hidden and the state colour runs under the real
traffic lights. The left panel, the top band and empty space around the tiles
drag the window; controls and text you can copy keep working normally. Other
systems keep the normal title bar.

## Allow Full Disk Access on first launch

On first launch, before pairing, tinybots shows a short **Allow Full Disk
Access** first step. tinybots is not sandboxed: bots can open everything on the
Mac except folders you block, and without Full Disk Access macOS blocks bots
from some folders, such as Desktop, Documents and Mail. macOS has no API or
prompt that grants it, so the user does one action in System Settings.

1. Choose **Open System Settings** on the left. tinybots opens **System
   Settings → Privacy & Security → Full Disk Access**.
2. Switch on **tinybots**. If `tinybots` is not in the list, click **+** and
   choose `tinybots` from Applications (keep the app in Applications).
3. Return to the tinybots window. It checks again when the window comes to the
   front and continues by itself once granted. If macOS still shows
   **Missing**, click **Reopen tinybots**: macOS may need the app to reopen
   before the permission takes effect.

Click **Not now** to continue to pairing without Full Disk Access. The app
still works, and a **Full Disk Access** row with its state stays at the top of
the **Files** detail, including after pairing. A missing row there offers
**Open System Settings** and **Reopen tinybots**. Without Full Disk Access,
macOS blocks bots from some folders, such as Desktop, Documents and Mail, and a
file macOS refuses returns a message naming Full Disk Access to the bot and the
user. tinybots checks the state by opening a protected file read-only, without
raising any macOS prompt.

## Turn on Accessibility and Screen Recording

tinybots starts with screen control off. Turn it on from the app:

1. Open the tinybots window from the tray and choose the **Screen** tile.
2. Turn on the Screen switch. In the same detail view, click **Allow…** next to
   **Accessibility** and next to **Screen Recording**, and follow the prompts.
   You can also open **System Settings → Privacy & Security** yourself:
   - under **Accessibility**, turn on `tinybots`;
   - under **Screen Recording**, turn on `tinybots`.
   The **Full Disk Access** row at the top of the **Files** detail shows its own
   state; use **Open System Settings** if it says Missing.
3. Return to the tinybots window. It checks permissions again when it comes to
   the front and starts the driver once both are granted. If a permission still
   says **Off**, click **Allow…** again.

Only `tinybots` should appear in those lists. If a permission was granted before
you rebuilt the app, it may show as enabled but still not work until you turn
it off and on again or grant it again.

## Notifications

tinybots shows one macOS notification when a bot starts using this Mac after
more than ten quiet minutes: **tinybots** — “*bot name* is using this computer”.
Calls that are refused or arrive while tinybots is paused raise none, and the
notification never names a command, argument, path or file. Clicking it shows
the tinybots window. macOS asks once for notification permission the first time
tinybots runs paired; there is no tinybots setting for it, and denying it does not
block or delay any bot action.

## Upgrading from a pre-rebrand preview

The bundle identifier is now `ai.letsopen.tinybots` (previously
`ai.letsopen.tinybot`), so macOS treats this as a new app. After the first
launch, grant **Accessibility**, **Screen Recording** and **Full Disk Access**
once more; remove the old `tinyBot` entries if both names appear.

The node reads the old Keychain item (`ai.letsopen.tinybot`,
account `node-ed25519-private-key`) once and copies it to
`ai.letsopen.tinybots`. macOS may ask for permission to read the old item. If
you deny it, the app falls back to the 0600 key file and you can pair again.
An upgraded install keeps using its existing
`~/Library/Application Support/tinyBot` folder, so settings, the audit log and
the pairing survive; a fresh install uses `tinybots` instead.

The login item label is now `ai.letsopen.tinybots`. An old
`~/Library/LaunchAgents/ai.letsopen.tinybot.plist` still counts as enabled and is
replaced when you next toggle **Start at login**.

## Permissions after an ad-hoc rebuild

An ad-hoc signature changes every time the app is rebuilt. macOS ties
Accessibility, Screen Recording and Full Disk Access permission to the code
signature, so after each ad-hoc rebuild you may have to grant those permissions
to `tinybots` again. Move the app to `Applications`, open it, and repeat the
permission steps above.

## Uninstall

1. Open the tinybots window from the tray, choose **Settings** with the gear,
   and click **Unpair…**, then confirm. Unpair stops tinybots and the embedded
   screen driver on this computer. It deletes the node private key from the login keychain (service
   `ai.letsopen.tinybots`, account `node-ed25519-private-key`) and any file
   fallback at `~/Library/Application Support/tinybots/node.key`, and it deletes
   `~/Library/Application Support/tinybots/credentials.json`. It does not delete
   the rest of that folder: `settings.toml`, the audit log and the pause file
   stay. Also remove this computer in the tinybots web app; otherwise it will
   stay listed there.
2. If you turned on the login item in tinybots, turn it off now. Then choose
   **Quit** from the tray menu.
3. Drag `tinybots` from `Applications` to the Bin.
4. If you want to remove the remaining local files, delete
   `~/Library/Application Support/tinybots` (this removes settings, the audit
   log and any leftover credentials). To clear leftover permission entries,
   open **System Settings → Privacy & Security**, select **Accessibility**,
   **Screen Recording** and **Full Disk Access**, and remove the old `tinybots`
   entry if macOS still lists it.

If you already deleted the app without clicking **Unpair…**, its private key
may still be in your login keychain. Open **Keychain Access**, find the login
keychain item with service `ai.letsopen.tinybots` (or the old
`ai.letsopen.tinybot`) and account `node-ed25519-private-key`, and delete it.
Then delete `~/Library/Application Support/tinybots` or the older
`~/Library/Application Support/tinyBot` if it still exists, and remove the
computer in the tinybots web app. If you had turned on the login item, also
remove `~/Library/LaunchAgents/ai.letsopen.tinybots.plist` or the old
`ai.letsopen.tinybot.plist` if it is still there.

The app does not install a login item by default; if you turned it on in
tinybots, turn it off before deleting the app.
