# Upgrade, export and roll back tinybots

tinybots has two parts that are upgraded separately: the cloud Worker in your
Cloudflare account and the Mac desktop app. You can upgrade either one first;
paired Macs may run different tinybots versions. Before you upgrade, read the
export and rollback limits below.

## Pinned versions

These are the exact versions in this repository. They are not ranges.

| Component | Pinned version | Source |
| --- | --- | --- |
| `agents` | `0.37.1` | `packages/cloud/package.json` and `pnpm-lock.yaml` |
| `@earendil-works/pi-durable` | `1.10.0` | `packages/cloud/package.json` and `pnpm-lock.yaml` |
| `@earendil-works/pi-ai` | `1.10.0` | `packages/cloud/package.json` and `pnpm-lock.yaml` |
| `@earendil-works/pi-schema` | `1.10.0` | `packages/cloud/package.json` and `pnpm-lock.yaml` |
| `@earendil-works/pi-telemetry` | `1.10.0` | `packages/cloud/package.json` and `pnpm-lock.yaml` |
| `@earendil-works/chord` | `1.10.0` | `packages/cloud/package.json` and `pnpm-lock.yaml` |
| `cua-driver` | `0.77.1`, tag `cua-driver-rs-v0.77.1`, commit `d1e7dc7e4111cf2eaab6a021a9e7ea72574e6558` | `crates/tinybots-node/cua-driver.pin.json` and `crates/tinybots-node/src/screen/host.rs` |

The Mac app puts the pinned `cua-driver` inside `tinybots.app`; you do not update
the driver separately. `pnpm run package:macos` downloads that exact release,
checks its SHA-256 against `cua-driver.pin.json`, checks its reported version,
and fails if either does not match.

For maintainers: change exact versions in `packages/cloud/package.json` and the
lockfile together, and rerun the G-pi checks described in
[validation/g-pi-deepseek-report.md](validation/g-pi-deepseek-report.md) before
upgrading `agents` or `@earendil-works/pi-durable`. A `cua-driver` change also
updates `cua-driver.pin.json` and the pinned constants in
`crates/tinybots-node/src/screen/host.rs`, then runs the macOS packaging
self-check.

## Export before you upgrade

In the web app open **Settings → Export data** and click **Download export**.
The browser downloads a file named like
`tinybots-export-YYYY-MM-DD.zip`. The screen also lists what is in it.

The zip contains:

- `README.txt`
- `bots.json`: bot settings (ID, name, colour, selected model connection and
  model ID, automatic memory, pinned computer, timestamps)
- `chats/<bot>/<chat>.md` and `chats/<bot>/<chat>.json`: every chat's messages
  and session details, one file per chat under its bot's folder
- `memories.json`: saved memories with scope, kind, text and timestamps
- `routines.json`: routines with schedule, time zone, prompt, state and last
  result
- `machine-notes.json`: computer notes with their computer and authoring bot

Shown images are named in chat transcripts with their caption and image id, but
their image files are **not included** in the export. Secrets, device data,
connection keys and tokens are never included. The export also does not include
model connection settings or keys, connector settings or secrets, usage records
and limits, action history, the computer registry or tool cache, shown image
files, or the Mac's local settings, pairing key and audit log.

**There is no restore or import feature.** The code has an export download only;
there is no route or screen that reads a zip back into tinybots. Treat the export
as a readable copy for your records or for moving data by hand, not as a backup
that can be loaded back. To restore individual memories or chats you would have
to recreate them yourself.

## Upgrade from a pre-rebrand preview

The Phase 2 rebrand changes the macOS bundle identifier from
`ai.letsopen.tinybot` to `ai.letsopen.tinybots`, the Rust crate and binary paths,
the npm package names, the Windows installer identifiers and the Linux package
and unit names. On the cloud side the rebrand moves to a fresh `tinybots-cloud`
Worker with fresh Durable Object namespaces (Option B, clean fresh start), so
the new hosted deployment starts empty with a new setup link; see
[deploy.md](deploy.md). Wire identifiers are unchanged.

- **macOS permissions.** macOS treats a new `CFBundleIdentifier` as a new app.
  After the first launch of the rebranded build, grant **Screen Recording**,
  **Accessibility** and **Full Disk Access** once more in System Settings. Remove
  the old `tinyBot` entries if both names appear.
- **macOS Keychain.** The node reads the existing
  `ai.letsopen.tinybot` / `node-ed25519-private-key` entry once, saves the same
  key under `ai.letsopen.tinybots`, and removes the old entry when macOS allows
  it. macOS may ask for permission to read the old item. If access is denied the
  app keeps using the 0600 fallback file, so you can also pair again.
- **Login item.** The LaunchAgent label is now `ai.letsopen.tinybots`. An
  existing `ai.letsopen.tinybot.plist` still counts as enabled; it is replaced
  the next time you toggle **Start at login**. The macOS installer does not
  create a login item.
- **Local data.** The app reuses an existing pre-rebrand data folder in place:
  `~/Library/Application Support/tinyBot`, `%APPDATA%\tinyBot` or
  `~/.config/tinyBot`. Nothing is moved or copied, so settings, the audit log,
  the pause marker, the key fallback and the pairing survive. New installs use
  `tinybots` instead.
- **Windows preview.** The rebranded installer removes the old
  `%LOCALAPPDATA%\Programs\tinyBot` program files, shortcuts and registry
  entries. It leaves `%APPDATA%\tinyBot` (or `%APPDATA%\tinybots`) in place.
  The start-at-login value is renamed from `tinyBot` to `tinybots`; the app
  removes the old value when you toggle the switch or uninstall.
- **Linux preview.** The package is now `tinybots` with `Provides`, `Conflicts`
  and `Replaces: tinybot`, so `apt-get install ./tinybots_...deb` replaces the
  old preview package. The unit is `tinybots.service`, the binary is
  `/usr/lib/tinybots/tinybots-node` and the command is `/usr/bin/tinybots`. If
  an old `tinybot.service` is still enabled from a preview build, run
  `systemctl --user disable --now tinybot.service` once, then enable
  `tinybots.service` again if you want start-at-login.
- **GitHub.** The repository may be renamed to
  `github.com/letsopen-ai/tinybots` at the same time. GitHub redirects the old
  URL, and `Cargo.toml` and the systemd unit already use the new URL.

## Upgrade the cloud Worker

1. Update your copy of the repository to the newer version.
2. From the repository root, run:

   ```sh
   pnpm install --frozen-lockfile
   ```

3. Sign in to Cloudflare if needed:

   ```sh
   pnpm exec cf auth login
   ```

   If your login has more than one account, set `CLOUDFLARE_ACCOUNT_ID` to the
   account you deploy to. `pnpm exec cf auth whoami` lists the account IDs.

4. Deploy with the same hostname as before:

   ```sh
   pnpm run deploy -- --host hub.example.com
   ```

   Re-running the deploy keeps existing secrets, including the bootstrap hash,
   and does not sign devices out. It builds the web app, deploys the Worker on
   the same custom domain, and prints no setup link. See
   [deploy.md](deploy.md) for the deploy flags and details.

5. Open `https://hub.example.com/healthz`. A working Worker returns JSON with
   `"ok": true`. Reload the web app. Existing bots, chats, paired computers and
   passkeys stay in your Cloudflare account as long as the hostname is the same.

Do not change the hostname during an upgrade. Passkeys are bound to the
hostname, so existing passkeys stop working on a new domain. The one-time setup
link is the way back in; see [self-hosting.md](self-hosting.md#changing-the-domain).

When you upgrade to the first version that asks for a passkey, answer or deny
waiting approvals first. An allow that has not run by then is closed, and the
bot asks again. If you already had passkeys, a notice lists them, because each
one can now approve. Remove any you do not recognise.

### What happens to the database during an upgrade

You do not run a migration command. The Durable Objects migrate their own
SQLite storage when new code first opens them:

- The Hub Durable Object runs `initializeSchema` in
  `packages/cloud/src/hub/schema.ts`. It records applied migrations in the
  `schema_migrations` table and applies each missing numbered migration once.
  The migrations in this repository are additive in the data they keep: they
  create tables with `CREATE TABLE IF NOT EXISTS` and add columns with `ALTER
  TABLE ... ADD COLUMN`. The only drop is the optional full-text search table
  `memories_fts`, which is rebuilt from the `memories` table when the trigram
  tokenizer changes or is unavailable. They do not delete chats, bots,
  memories, routines, machines or connectors. The sign-in migrations only add
  connector sign-in state and a write generation; existing no-auth, token and
  header connector rows keep working unchanged. The Web Push migration only
  adds the `push_subscriptions` and `push_deliveries` tables, so existing
  devices, bots, chats and approvals keep working. The Hub may create its VAPID
  key on first use and stores it encrypted.
- Each Bot Durable Object runs `#ensureSchema` in
  `packages/cloud/src/bot-do.ts`. It keeps no schema version table. It creates
  missing tables with `CREATE TABLE IF NOT EXISTS` and tries a short list of
  additive `ALTER TABLE ... ADD COLUMN` statements, ignoring the error when a
  column already exists.

Both paths keep your data in place. Running newer migrations is a one-way change
to the database; there are no down migrations.

### Deploy flags that change state

Use these only when you mean to (see [deploy.md](deploy.md)):

- `--new-bootstrap` prints a new one-time setup link and replaces the stored
  bootstrap hash.
- `--reset-passkeys` prints a 15-minute link that removes every passkey and signs
  every device out. It does not deploy.
- `--rotate-session-key` replaces `SESSION_SIGNING_KEY`, signing every browser
  device out.
- `--rotate-connector-key` replaces `CONNECTOR_MASTER_KEY`. Stored ChatGPT
  tokens, connector secrets, connector sign-in access/refresh tokens, client
  secrets and the Web Push VAPID private key were encrypted with the old key
  and can no longer be read; reconnect ChatGPT, re-enter connector secrets,
  choose **Sign in again** for sign-in connectors, and turn notifications on
  again for each device afterwards. The Hub creates a fresh VAPID key and drops
  the old push subscriptions when it finds the old private key unreadable.
- `--replace-custom-api-key` replaces `CUSTOM_API_KEY` when you provide a new
  key in the `CUSTOM_API_KEY` environment variable. Fill it from a hidden
  prompt (`read -rs CUSTOM_API_KEY; export CUSTOM_API_KEY`) instead of passing a
  key argument, then `unset CUSTOM_API_KEY` after the deploy.

### Pairing upgrade order (12-character codes)

Upgrade the cloud Worker and web app before installing the new Mac app. The
Worker and web app now issue 12-character pairing codes and a single
`https://<hub>/#pair=XXXX-XXXX-XXXX` link. An older Mac app can still pair
during the rollout by entering the new 12-character code with the Hub address
(its code field accepts letters); it cannot paste the new link yet. The new
Mac app validates the 12-character format locally, so it cannot pair against
an older Worker that only issues six-digit codes. For outstanding codes issued
just before the deploy, the new Worker keeps a 10-minute compatibility window
that still redeems legacy six-digit codes until they expire; no new six-digit
codes are issued.

## Upgrade the Mac app

### Automatic updates (0.2.0 and later)

tinybots 0.2.0 and later include automatic updates on the stable channel:
macOS arm64, Windows x86_64 (NSIS installer) and Linux x86_64 AppImage. The app
checks `https://github.com/letsopen-ai/tinybots/releases/latest/download/latest.json`
shortly after launch and every few hours. The tray menu also has **Check for
updates**.

When a new version exists, the app shows its version and lets you choose
**Install and restart** or **Later**. It never restarts without your choice,
either here or in the web app (below). A background check that fails or is
offline stays quiet; a manual check shows a clear error or says the app is up
to date, and stays on screen until you choose **OK**. .deb installs on Linux are updated with your package manager and
are not offered an in-app install.

An in-app update keeps the same app bundle identifier
(`ai.letsopen.tinybots`), signing identity and local data folder. Your pairing
key stays in the keychain, settings and other local data stay in
`~/Library/Application Support/tinybots` (or the existing `tinyBot` folder),
and macOS permissions stay granted because it is still the same signed app.

**If you have 0.1.0, install 0.2.0 by hand once.** 0.1.0 has no updater; use
the manual steps below for that first upgrade. After 0.2.0, later releases
update in the app.

### Update a paired computer from the web app

**Settings → Computers** shows the tinybots version each paired computer runs.
While a computer is offline it shows the last version it reported. When a newer
release exists that the computer can install, the signed-in owner can choose
**Update**, then **Update and restart**. Only the web app's signed-in session
can do this; bots, bot tools and MCP clients have no way to start it.

The Hub only asks the computer to update now. The app uses its own built-in
feed, signature check and signed-version check, exactly as for a local update,
so the request cannot choose a download, a key or an older version. The window
on that computer says the update was started from the web app.

| State shown | What it means |
| --- | --- |
| Waiting for current work | Bot work is running there. The app waits up to 10 minutes, then reports that it is busy and changes nothing. |
| Downloading, Installing, Restarting | The update is running. New bot work is refused while installing. |
| Updated | The computer reconnected and reported the new version. |
| Update failed | The reason is shown with **Retry**, which installs the newest release. The old version keeps running. A download that receives nothing for 2 minutes fails this way. On Windows, if the installer cannot start, tinybots reopens on the old version. |

If the computer does not come back with the new version in time, the web app
reports a failure; open tinybots on that computer. Pairing, settings and macOS
permissions are kept, as for a local update.

A computer cannot be updated from the web when its app is 0.2.0 or older, when
it was installed from a Linux `.deb`, or when the release has no build for it.
Update it on that computer instead: **Check for updates** in the tinybots menu,
your package manager or the `.deb` from GitHub, or a manual install.

The Hub reads the latest version from the same `latest.json` and keeps it for
30 minutes, so opening the page does not call GitHub each time. If GitHub cannot
be reached, the Hub keeps using the last answer and tries again after 5 minutes.

### Install a release by hand

Use these steps for 0.1.0 → 0.2.0, or whenever you prefer to install a release
yourself.

1. Quit tinybots from the tray with **Quit** so the node and embedded driver
   stop.
2. Update your copy of the repository to the newer version. From the repository
   root, run:

   ```sh
   pnpm install --frozen-lockfile
   pnpm run package:macos
   ```

   This builds `target/release/bundle/macos/tinybots.app` and a dmg such as
   `target/release/bundle/dmg/tinybots_0.2.0_aarch64.dmg`. See
   [install-macos.md](install-macos.md) for the build requirements, signing and
   notarization options. The build checks that the bundled `cua-driver` matches
   the pin and runs its self-check.

3. Open the new dmg, drag `tinybots` into **Applications**, and choose
   **Replace** when macOS asks.
4. Open tinybots. If the build is ad-hoc signed, macOS may treat it as a new
   app and require **Accessibility** and **Screen Recording** again. Follow the
   permission steps in [install-macos.md](install-macos.md). The pairing key in
   the login keychain and the files in the local data folder are kept; you do
   not need to pair again unless you unpair or remove this computer. A fresh
   install uses `~/Library/Application Support/tinybots`; an upgraded install
   keeps using the existing `tinyBot` folder described above.
5. Open **Settings** in the window to confirm the version. Check that the Mac
   shows **Online** in the web app's **Computers** screen.

For 0.2.0 and later, use **Check for updates** in the tray or wait for the
automatic check; you can still install any release by hand with these steps.

## Roll back

Read this part before you need it. tinybots does not have an automatic rollback
command, a database downgrade, or a data restore feature.

### Rolling back the cloud Worker

The repository has no rollback script. To put older Worker code online you
would deploy an older copy of the repository with `pnpm run deploy`. The
database is **not** rolled back.

What the code does if older Worker code runs against a newer database:

- The Hub Durable Object's `initializeSchema` reads the versions already in
  `schema_migrations`. It only applies migrations that are missing from its own
  list. A newer database has newer version rows and newer tables or columns; the
  older code skips its known migrations, leaves the newer tables and columns in
  place, and does not refuse to start because the database is newer.
- Each Bot Durable Object's `#ensureSchema` only creates missing tables and
  adds missing columns, ignoring errors for columns that already exist. It also
  leaves newer tables and columns in place.
- Because the migrations are additive, older code may start and keep serving
  old features. But it does not know about newer fields or tables, so newer
  features disappear from the old code, newer records may not be shown, and
  writes from the older code omit newer fields. Data written by newer code is
  not deleted just by running older code, but the code has no schema
  compatibility check and this is not a supported rollback path.

There is **no down migration** in the code. Do not delete the Durable Objects,
their storage, or your Cloudflare account to "reset" a rollback; that destroys
your data. The supported way to recover from a bad Worker release is to fix the
problem and deploy a corrected Worker version forward. An export zip cannot
restore the database because there is no import feature.

### Rolling back the Mac app

There is no automatic rollback command. Automatic updates move the app forward
and keep no previous app bundle, so keep the previous dmg, installer or
`tinybots.app` before you upgrade. To roll back, quit tinybots from the tray and
replace `Applications/tinybots.app` with the older copy. On Linux replace the
AppImage or install the older `.deb`; on Windows run the older per-user NSIS
installer. An ad-hoc rebuild may need **Accessibility** and **Screen Recording**
granted again. Local settings, the audit log and the pairing key stay on the
Mac.

Once 0.2.1 or later has saved `settings.toml`, 0.2.0 cannot read it (it rejects
the new agent switches) and turns every permission group off until you remove
the `antigravity`, `opencode` and `pi` lines.

An older Mac app may not understand newer features on the Hub, and a much older
app may need to be unpaired and paired again. If you also roll the Worker back,
the database stays at the newer schema as described above.

### Memory restore window

Turning memory off or deleting a memory in the web app is separate from export
and upgrade. A deleted memory can be restored from its chat receipt or from the
memory list for 30 days; old deleted memories are purged on Hub startup. This is
not a backup of chats, settings or the database.
