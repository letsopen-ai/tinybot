# Install tinybots on Linux (preview)

This page builds and installs the **preview** package of the tinybots desktop
node on Linux x86_64. It is a preview because screen control is offered only on
X11 desktops; Files and Commands work on any session. The package includes the
pinned `cua-driver`, a systemd user unit, a desktop entry and a SHA-256
checksum. It is not code-signed.

The package is built for the Tauri v2 runtime and tested on Ubuntu 24.04 with
`libwebkit2gtk-4.1`. Other distributions that provide the same runtime should
work, but only Ubuntu 24.04 is checked in CI.

## Build

You need:

- Linux x86_64 (the preview package is amd64 only)
- Rust (`cargo` and `rustc`)
- Node.js 22 or newer
- the Tauri v2 build dependencies for your distribution, for example on
  Debian or Ubuntu:

```sh
sudo apt-get install -y --no-install-recommends \
  libwebkit2gtk-4.1-dev build-essential libssl-dev libgtk-3-dev \
  libayatana-appindicator3-dev librsvg2-dev pkg-config
```

Then, from the repository root:

```sh
node scripts/package-linux.mjs
```

The script downloads the official pinned `cua-driver` Linux release, checks the
archive SHA-256 against `crates/tinybots-node/cua-driver.pin.linux.json`, checks
each staged file again, builds the node, writes the package tree with the
systemd unit and desktop entry, and builds the `.deb` with `dpkg-deb`. It then
lists the package contents and refuses to continue if anything is missing.

The outputs are:

- `target/release/bundle/deb/tinybots_0.2.0_amd64.deb`
- `target/release/bundle/deb/tinybots_0.2.0_amd64.deb.sha256`

`package:linux` in `package.json` runs the same script through pnpm.

## Verify and install

Check the published checksum before installing:

```sh
cd target/release/bundle/deb
sha256sum -c tinybots_0.2.0_amd64.deb.sha256
```

Then install the package with your package manager so its dependencies resolve:

```sh
sudo apt-get install -y ./tinybots_0.2.0_amd64.deb
```

The package installs:

- `/usr/lib/tinybots/tinybots-node` and the pinned driver files beside it
- `/usr/bin/tinybots` (a symlink to the binary)
- `/usr/lib/systemd/user/tinybots.service`
- `/usr/share/applications/tinybots.desktop` and the icons
- `/usr/share/doc/tinybots/` licence and notice files

It does not enable or start the unit, so installing the package does not start
tinybots at login. Start tinybots from the application menu, or run `tinybots`.

The `.deb` is not signed. Check the SHA-256 file from the build you trust, or
build the package yourself.

## Start at login

The tinybots window has the same **Start at login** switch as on macOS. On Linux
it enables the packaged systemd user unit:

```sh
systemctl --user enable tinybots.service
```

You can also do that by hand. The unit starts `tinybots-node --hidden` inside
your session and restarts it if it exits unexpectedly:

```sh
systemctl --user daemon-reload
systemctl --user enable --now tinybots.service
systemctl --user status tinybots.service
```

If the package is not installed, the switch says so instead of writing a second
login item.

## Run the self-check

```sh
tinybots --self-check --self-check-out /tmp/tinybots-self-check.json
cat /tmp/tinybots-self-check.json
```

It exits non-zero when a required check fails. The JSON report covers:

- the app binary and a writable per-user data folder;
- a real write, read and delete in the **Secret Service**;
- the bundled `cua-driver` SHA-256 against the committed pin, its reported
  version and its tool list, with telemetry and update checks disabled;
- whether this session can host screen control, and the screen state that was
  actually checked.

No absolute path is printed.

## What the preview does

- **Files and Commands** start on. The deny list is checked after resolving
  symlinks, `..`, letter case and not-yet-existing targets. tinybots' own data
  folder is always refused.
- **Secrets** go in the Secret Service. If no Secret Service provider is
  running, tinybots says so plainly, refuses to save the pairing key and never
  falls back to a plain file. Start `gnome-keyring` or KWallet in the same
  desktop session and pair again.
- **Screen** starts off and is offered only on an X11 desktop. In a Wayland
  session the Screen tile reports that screen control is unavailable and Files
  and Commands keep working. The Wayland path in upstream `cua-driver` needs a
  GNOME Shell helper that this preview does not install, so nothing is claimed
  for it.
- **Codex and Claude** stay off by default, as on macOS.

There are no macOS permission steps on Linux: no Accessibility, Screen
Recording or Full Disk Access rows and no macOS first-run guide. The window uses
the normal decorated title bar.

## What a hosted runner does not prove

The Linux CI job builds the `.deb`, checks its checksum, installs it on the
runner, runs the installed app's self-check under `dbus-run-session` with a
`gnome-keyring` Secret Service, and runs the pairing path against a loopback
fake Hub. A hosted runner has no X11 desktop, so screen control is reported as
unavailable there and cannot be proven. After installing on a real computer:

1. Pair the computer in the tinybots web app.
2. Open **Screen** and turn it on. On X11 the tile should reach **On**.
3. Ask a bot for one screenshot and one click in a window you can see.

On a Wayland desktop, expect the Screen tile to say screen control is
unavailable; this preview does not offer it there.

## Upgrading from a pre-rebrand preview

The package is now named `tinybots` and declares `Provides`, `Conflicts` and
`Replaces: tinybot`, so installing the new `.deb` replaces the old preview
package instead of keeping both. The unit moved from `tinybot.service` to
`tinybots.service`, the binary to `/usr/lib/tinybots/tinybots-node`, and the
command to `/usr/bin/tinybots`.

If a preview build left `tinybot.service` enabled, disable it once:

```sh
systemctl --user disable --now tinybot.service
systemctl --user daemon-reload
```

An upgraded install keeps using `~/.config/tinyBot`, so settings, the audit log
and the pairing survive; a fresh install uses `~/.config/tinybots`.

## Uninstall

1. Open the tinybots window, choose **Settings** with the gear and **Unpair…**.
   This stops the node and driver, deletes the key from the Secret Service and
   deletes `~/.config/tinybots/credentials.json`.
2. Turn off **Start at login** if it is on, then quit tinybots.
3. Remove the unit and the package:

   ```sh
   systemctl --user disable --now tinybots.service
   sudo apt-get remove tinybots
   ```

4. To remove settings, the audit log and any leftover pause file, delete
   `~/.config/tinybots` or the older `~/.config/tinyBot` if you upgraded from a
   preview build. To remove the key by hand, delete the Secret Service entry
   with service `ai.letsopen.tinybots` (or older `ai.letsopen.tinybot`) and
   account `node-ed25519-private-key`.

## Troubleshooting

- **The self-check says the Secret Service is not available.** Start
  `gnome-keyring-daemon` or KWallet in the desktop session and run it again.
- **No tray icon.** The package needs an AppIndicator host. On GNOME, install
  the AppIndicator extension; the window still works without it.
- **Screen says unavailable.** Check that `DISPLAY` is set and that you are on
  X11 (`echo $XDG_SESSION_TYPE`). Wayland is not supported for screen control in
  this preview.
- **`apt-get install ./tinybots_...deb` cannot find `libwebkit2gtk-4.1-0`.**
  Install the Tauri runtime packages listed in **Build** for your distribution.
