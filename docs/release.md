# Release process

This is the one place to read for cutting a tinybots desktop release: what is
tagged, what runs, where the files land, how to retry, how to yank a bad
release, and which signing material the repository secrets provide.

The repository is `letsopen-ai/tinybots`. The desktop client is `tinybots`; the
Rust crate is `crates/tinybots-node` and the packages are scoped `@tinybots/*`.

The release workflow is `.github/workflows/release.yml`. It is the only path
that publishes. Nothing in this document is a substitute for the workflow; if
the two disagree, the workflow wins and this page is a bug.

## Decisions this process implements

Recorded by the owner on 21 December 2026, including the macOS runner choice
confirmed after the first dry run. They are final for this pipeline.

- **macOS is Apple silicon only (arm64).** No Intel build and no universal
  build.
- **The macOS runner is the hosted `macos-15` runner**, as decided by the
  owner. It is one `runs-on:` line, and changing that single line is how
  another runner would be used. The Developer ID certificate and notarization
  material come from repository secrets and are imported into a temporary
  keychain; there is no `MACOS_RELEASE_RUNNER` variable and no ad-hoc
  fallback.
- **Windows is an unsigned NSIS installer for now.** The release notes must
  tell users about the SmartScreen prompt.
- **Linux is not code-signed.** That is normal on Linux. Ship the AppImage and
  the `.deb`, plus a `SHA256SUMS` file so users can verify the download.
- **Mobile is the installable PWA built from `packages/web`.** It is not a
  native Tauri iOS or Android app, and no mobile target is built.
- **The version is semver and is `0.2.0` today.** Releases check for updates on
  the stable channel only; prereleases are not offered as updates.

The pipeline reflects these decisions. It does not add Intel or universal
macOS builds, a Windows signature, a Linux signature, or mobile targets.

## Version: one source of truth

`crates/*/tauri.conf.json` is the source of truth. Today that is
`crates/tinybots-node/tauri.conf.json` with `"version": "0.2.0"`.

Why the Tauri config and not `package.json`:

- The Tauri bundler reads `tauri.conf.json` to stamp the app and dmg.
- `scripts/package-macos.mjs` reads the version from `tauri.conf.json`
  directly, and `scripts/package-windows.mjs` and `scripts/package-linux.mjs`
  read it through `packageVersion()` in `scripts/cua-driver-release.mjs`.
- The root `package.json` is private and is not what the installers are built
  from. Choosing it would mean rewriting the packaging scripts to read it,
  which is a larger change and a second place for the two values to drift.

`scripts/sync-version.mjs` writes every other copy from that value:

- the root `package.json` `version`;
- `Cargo.toml` `[workspace.package] version`;
- any workspace crate that sets an explicit `version` in `[package]`
  (`version.workspace = true` is left alone);
- the matching local package entries in `Cargo.lock` (registry packages are
  never touched).

The script discovers the Tauri crate (`crates/*/tauri.conf.json`), the
workspace members in `Cargo.toml` (`crates/tinybots-protocol` and
`crates/tinybots-node` today) and their package names from the repository, so a
crate or product rename does not require editing it. That is why it kept
working across the `tinybot` → `tinybots` rename.

```sh
pnpm run version:sync     # write the other copies from tauri.conf.json
pnpm run version:check    # fail (exit 1) if anything differs; writes nothing
node scripts/sync-version.mjs --print        # print the version
node scripts/sync-version.mjs --check-tag v0.2.0
```

`version:check` runs in normal CI (`.github/workflows/ci.yml`) and in the
release gate. `--check-tag` also runs in the release gate on a tag push, so a
`v0.2.1` tag on a `0.2.0` tree fails before anything is built.

Do not edit the generated copies by hand. Edit `tauri.conf.json`, run
`version:sync`, and commit the result.

## Cutting a release

1. Start from an up-to-date `main` with a clean working tree.

2. Change the version in `crates/*/tauri.conf.json` only. For example:

   ```json
   "version": "0.1.1"
   ```

3. Sync and check:

   ```sh
   pnpm run version:sync
   pnpm run version:check
   ```

4. Run the checks the gate will run, as far as the machine allows:

   ```sh
   pnpm install --frozen-lockfile
   pnpm run notices:check
   pnpm run test:scripts
   pnpm test
   pnpm run typecheck
   cargo test --workspace
   ```

5. Commit, open a pull request and merge it to `main` with the version change
   included. A release tag must point at a commit that is on `main`.

6. Tag that commit and push the tag:

   ```sh
   git checkout main
   git pull --ff-only
   git tag -a v0.1.1 -m "tinybots 0.1.1"
   git push origin v0.1.1
   ```

   The tag must be exactly `v` plus the version in `tauri.conf.json`. The gate
   refuses anything else.

   Pushing the `v*` tag is the owner's action: only admin/write collaborators
   can push tags, and that push is the only trigger that publishes a release.
   There is no tag ruleset configured today.

7. Watch the **Release** workflow. Once every gate and the post-upload
   verification pass, a pushed `v*` tag builds and publishes without further
   manual steps; there is no approval or environment gate. The workflow
   creates a **draft** release, uploads every asset, verifies the uploaded set
   and the checksums, and only then publishes it.

8. After it publishes, install from the release page and check
   `SHA256SUMS` before installing. Confirm the macOS app opens and the window
   works, and that the Windows installer and Linux packages install on the
   platforms you can reach.

Releases from 0.2.0 on include automatic updates on the stable channel through
`latest.json`. The app checks after launch and every few hours and only installs
when the user chooses **Install and restart**, or when the signed-in owner
chooses **Update and restart** for that computer in the web app. The Hub reads
the same `latest.json` to show which computers have a newer version, so a
published release appears there within about 30 minutes and a yanked one stops
being offered within the same time. Users on 0.1.0 must install 0.2.0
by hand once; see [upgrade.md](upgrade.md) for the upgrade and rollback limits.

## What the workflow does

The workflow runs on a pushed `v*` tag. `workflow_dispatch` is a dry run and
never creates or publishes a release; see [Dry run](#dry-run).

```text
gate
  version:check, --check-tag, notices:check, test:scripts,
  pnpm test, cargo test --workspace
    |
    +--> macos    Apple silicon, package:macos on the hosted macos-15
    |             runner (the single runs-on line); Developer ID +
    |             notarization + updater app archive and .sig
    +--> windows  unsigned NSIS installer + updater .sig, package:windows
    +--> linux    .deb from package:linux, AppImage + updater .sig from the same tree
    |
    +--> assemble  verify assets and signatures, generate and verify latest.json,
                   SHA256SUMS, release notes, draft release, upload, verify, publish
```

Concurrency uses one group per run
(`release-<repo>-<ref>-<run id>`) with `cancel-in-progress: false`. A run
therefore cannot block a newer tag run, and an in-flight release is never
cancelled half way through.

### Gate

- Checks every copy of the version against `tauri.conf.json`.
- On a tag push, checks that the tag is `v<version>`.
- Checks that the third-party notices match the lockfiles.
- Runs the maintenance script tests, the pnpm workspace tests, and
  `cargo test --workspace`.

Any failure stops the release before a build starts.

### macOS

- `runs-on` is one literal line, `macos-15`, the runner the owner chose.
  That line is the only place to change to use another runner from
  [macOS runner options](#macos-runner-options). There is no
  `MACOS_RELEASE_RUNNER` variable and no conditional label expression. The
  signing material always comes from repository secrets.
- The job imports the Developer ID certificate from `MACOS_CERTIFICATE_P12`
  into a temporary keychain under `$RUNNER_TEMP`, adds it to the search list
  and passes it to `package:macos` as `APPLE_SIGNING_KEYCHAIN`. The keychain
  and the decoded certificate are discarded with the runner.
- If `APPLE_API_KEY_P8` is set, it is written to a temporary `AuthKey_*.p8`
  file and passed as `APPLE_API_KEY_PATH`.
- Before the build, the job requires a Developer ID identity and a complete
  notarization credential set and fails with a clear error if either is
  missing. It never falls back to ad-hoc signing on a release run.
- Builds with the existing `pnpm run package:macos`, which builds the app,
  injects the pinned `cua-driver`, signs the helper first and the app second,
  notarizes and staples the app, builds the dmg, signs it, notarizes and
  staples it, and runs the packaging self-check.
- After signing and stapling are complete, it archives that final app as
  `tinybots_0.2.0_aarch64.app.tar.gz` and signs the archive with the updater key
  (`.app.tar.gz.sig`). The archive therefore contains the signed, notarized and
  stapled app, not the earlier unsigned build.
- After the build, it verifies the Developer ID authority and timestamp on the
  app and dmg, runs `codesign --verify`, and runs `xcrun stapler validate` on
  both. It also extracts the updater archive and verifies the app inside it has
  the Developer ID signature, a secure timestamp, the stapled ticket and the
  bundled `cua-driver`.

### Windows

- Builds the unsigned per-user NSIS installer with the existing
  `pnpm run package:windows` and signs the installer as the updater artifact
  (`.exe.sig`) with the updater key. There is still no Authenticode signing.
- Tests the in-app update path by running the installer with the Tauri updater
  arguments (`/P /UPDATE /R /ARGS ...` passive and `/S /UPDATE /R /ARGS ...`
  silent), then checks that it installed in place and relaunched `tinybots.exe`
  with the forwarded self-check argument.
- The generated release notes carry the SmartScreen warning.

### Linux

- Builds the `.deb` with the existing `pnpm run package:linux`, which also
  stages the pinned driver, the systemd user unit, the desktop entry and the
  licence files. It writes a per-file `.deb.sha256` beside the `.deb` for
  local use.
- `pnpm run package:linux:appimage` repacks that same verified package tree
  (`target/linux-packaging/pkg`) into the AppImage. It does not compile the
  node again and does not download the driver again. It downloads the official
  `appimagetool` release and checks its SHA-256 before using it.
- Neither file is Authenticode/code-signed. The AppImage carries a Tauri
  updater signature (`.AppImage.sig`) so it can update itself; the `.deb` has no
  updater signature and the app never offers an in-app install for a `.deb`
  install. The assembled `SHA256SUMS` is the verification path. The per-file
  `.deb.sha256` is not uploaded; the release carries one `SHA256SUMS` over all
  released assets.

### Assembly

- Downloads the build artifacts and verifies there is exactly one dmg, one
  macOS updater `.app.tar.gz`, one NSIS `.exe`, one `.deb` and one AppImage,
  plus the updater `.sig` files for the macOS archive, Windows installer and
  Linux AppImage. Every name carries the version, signatures are non-empty
  base64, and nothing unexpected is in the directory.
- Generates `latest.json` for the stable endpoint
  `https://github.com/letsopen-ai/tinybots/releases/latest/download/latest.json`
  with `darwin-aarch64`, `windows-x86_64` and `linux-x86_64` entries pointing at
  the uploaded assets and carrying the matching signature contents.
- Verifies `latest.json` lists every platform, each URL points at an asset in
  the release directory, and each signature equals the matching `.sig` file.
- Writes `SHA256SUMS` over every released asset (including `latest.json` and
  the `.sig` files) and generates the release notes
  (`scripts/release-assets.mjs`).
- On a tag push: refuses to touch an already **published** release, removes a
  previous **draft** for the same tag, creates the draft, uploads all assets
  (including updater artifacts, `.sig` files and `latest.json`), verifies the
  uploaded names and sizes, downloads `SHA256SUMS` and `latest.json` and checks
  them against the built files, and only then publishes.
- Declares no environment and needs no reviewer approval: only a write-access
  collaborator can push the tag, and that push is the owner's publishing
  action.

## Where the files land

The exact file names come from the packaging scripts; they carry the product
name and the version from `tauri.conf.json`. For `0.2.0` they look like this:

| Platform | Asset |
| --- | --- |
| macOS arm64 | `tinybots_0.2.0_aarch64.dmg` |
| macOS arm64 updater | `tinybots_0.2.0_aarch64.app.tar.gz` and `.sig` |
| Windows x86_64 | `tinybots_0.2.0_x86_64-setup.exe` and `.sig` |
| Linux x86_64 | `tinybots_0.2.0_amd64.deb` |
| Linux x86_64 | `tinybots_0.2.0_x86_64.AppImage` and `.sig` |
| All updater | `latest.json` |
| All | `SHA256SUMS` |

Locally, the packaging scripts write under:

- `target/release/bundle/dmg/*.dmg` and
  `target/release/bundle/macos/*.app`
- `target/release/bundle/macos/*.app.tar.gz` and `.sig`
- `target/release/bundle/nsis/*.exe` and `.sig`
- `target/release/bundle/deb/*.deb` (with a local `.deb.sha256` beside it)
- `target/release/bundle/appimage/*.AppImage` and `.sig`

The assembly job runs on the hosted Ubuntu runner and does not keep a
long-lived copy. The published assets are on the GitHub Release page. On a
tag run, the per-platform artifacts also live on the workflow run for 14 days.

## Dry run

Run **Release** from the Actions tab on `main` (or on a branch) with
`workflow_dispatch`. It runs the same gate, the same three builds and the same
asset verification, updater signing, `latest.json` generation and checksum
generation, including the macOS signing and notarization preflight and the
updater signing preflight, so a missing secret fails the dry run too. It
uploads the bundle (including updater artifacts, `.sig` files and `latest.json`)
as the `release-dry-run` workflow artifact and writes a summary. It does **not**
create a draft release and does not publish anything.

The dry run derives the tag as `v<version>` from the checked-out tree. It does
not need a tag to exist, it declares no environment and it waits for no
approval. It never holds up a real release.

A dry run is the right way to test a packaging change, a signing secret, or
the macOS path before tagging.

## Retry a failed run

- **A build job failed.** Fix the problem on `main` in a new commit. If the
  version did not change, delete the tag and re-tag the fixed commit; if a
  release was already published, bump the version instead (never move a
  published tag).
- **The assembly or publish step failed after the builds.** Use **Re-run
  failed jobs** on the same run. The build artifacts from that run are reused.
  The assembly removes the previous draft for that tag and recreates it, so a
  half-uploaded draft is not left behind.
- **The workflow never started or the gate failed.** Nothing was published.
  Fix and push a new tag for a new version, or delete and re-push the tag if
  the tag itself was wrong.
- **The macOS job failed in the preflight.** Nothing was published. Add or fix
  the missing repository secret, then re-run the failed job (or push the tag
  again if the run is gone).
- **The release is already published.** The assembly refuses to overwrite it.
  Yank it (below) or bump the version. Never retag published content.

Re-running a workflow for a tag whose release is published will fail at the
"Refuse to overwrite a published release" step by design.

## Yank a bad release

Yanking a release removes its assets from the public release page, including
`latest.json` for that tag, so new update checks stop offering it. It does not
remove copies that people already installed, which keep running the old build.
Say so in the replacement release notes and, if the problem affects data, link
[upgrade.md](upgrade.md).

To yank a published release without deleting the tag:

```sh
gh release edit v0.1.1 --draft
```

That removes it from the public release page and keeps the tag and its assets
for investigation. To delete the release and its assets entirely (the tag
stays):

```sh
gh release delete v0.1.1 --yes
```

To remove the tag as well, and only if the release is gone:

```sh
git push origin :refs/tags/v0.1.1
git tag -d v0.1.1
```

Then fix the problem and publish the next version. Do not reuse the same
version for different content. The cloud Worker is deployed separately and
has no rollback command or database downgrade; read the limits in
[upgrade.md](upgrade.md) before deciding whether a backend rollback is
possible.

## Signing per platform

### macOS: Developer ID and notarization from secrets

The release workflow requires both a Developer ID Application signature and
notarization. If either is missing it stops before `package:macos` with an
error that names the missing material. An ad-hoc signature is accepted for
local builds but never for a release.

The signing steps are identical on every runner option: the certificate is
imported into a temporary keychain for the build, nothing is stored in the
repository or on a persistent runner, and the job fails instead of falling
back to an ad-hoc signature.

#### macOS runner options

The workflow has a single `runs-on:` value. The owner has decided on the
hosted `macos-15` runner (option 1); changing that one line is how another
runner would be used. These are the three honest options and their caveats.

1. **Hosted `macos-15` (chosen).** Zero maintenance, arm64, and the
   secrets-based certificate import works as written. This is what the
   workflow uses.
2. **GitHub-hosted `xcode-27` larger runner.** The TinyStats release setup
   already uses this: its run metadata shows
   `runner_group_name: "GitHub Actions"` and a `runner_name` of
   `GitHub Actions 1000002306`, so it is a GitHub-hosted larger runner, not a
   self-hosted machine. It is **not shared with `letsopen-ai/tinybots` yet**:
   those secret names do not exist there and a probe job asking for the
   `xcode-27` label stayed queued for this repository. Once the owner makes
   the runner available here, change the one `runs-on:` line to `xcode-27`.
3. **Self-hosted runner on the Mac mini.** This Mac mini already hosts
   self-hosted GitHub runners for the letsopen org and for teleframe under the
   `release-runner` user. To use it for tinybots, register a runner for this
   repository (or expose the existing one) and put its label in the one
   `runs-on:` line. Caveats: it must be an Apple-silicon Mac on macOS 13 or
   newer (the app's minimum), online and awake when the tag is pushed, and its
   runner user must be able to sign. The secrets-based import works on a
   self-hosted macOS runner too; if you instead keep the identity in the
   runner user's login keychain, the preflight still checks it and still
   refuses an ad-hoc signature. A small Mac mini is slower than a larger
   hosted runner, and the runner host must stay patched.

The hard failure does not change with the runner: without a Developer ID
identity and a complete notarization credential set, the job stops.

#### Secrets

The macOS job reads these secrets:

| Secret | What it is |
| --- | --- |
| `MACOS_CERTIFICATE_P12` | Base64 of the exported **Developer ID Application** certificate and its private key (a `.p12` file). Create it by exporting the certificate and key from Keychain Access, then `base64 -i certificate.p12`. |
| `MACOS_CERTIFICATE_PASSWORD` | The password chosen when exporting that `.p12`. |
| `MACOS_KEYCHAIN_PASSWORD` | Any random password for the temporary build keychain the job creates. It protects only that throwaway keychain. |
| `APPLE_SIGNING_IDENTITY` | The exact Developer ID identity string, for example `Developer ID Application: Example Corp (TEAMID)`. Use `security find-identity -v -p codesigning` to read it. |

Then set **one** notarization method:

| Method | Secrets | What they are |
| --- | --- | --- |
| Apple ID | `APPLE_ID`, `APPLE_PASSWORD`, `APPLE_TEAM_ID` | The Apple ID email, an app-specific password created at <https://account.apple.com> (never the Apple ID password), and the 10-character team ID. |
| App Store Connect API key | `APPLE_API_KEY`, `APPLE_API_ISSUER`, `APPLE_API_KEY_P8` | The key ID (`AuthKey_<id>.p8` file name), the issuer UUID from App Store Connect, and the contents of the `.p8` file. The workflow writes it to a temporary file. |
| Stored `notarytool` profile | `APPLE_KEYCHAIN_PROFILE` | The name of a profile created with `xcrun notarytool store-credentials`. A clean runner starts with no stored profile, so this works only when the profile is already present on the runner; Apple ID or the API key is the practical choice. |

Use one method, not several. The workflow also sets `APPLE_SIGNING_KEYCHAIN`
and `APPLE_API_KEY_PATH` internally; the owner does not create secrets for
those.

TinyStats already keeps the same material under different repository secret
names. The values can be reused here; only the names differ:

| This workflow | TinyStats | Material |
| --- | --- | --- |
| `MACOS_CERTIFICATE_P12` | `MACOS_CERTIFICATE_P12_BASE64` | Base64 Developer ID Application certificate and key. |
| `MACOS_CERTIFICATE_PASSWORD` | `MACOS_CERTIFICATE_PASS` | Password for that `.p12`. |
| `APPLE_API_KEY_P8` | `APPLE_NOTARY_API_KEY_P8` | App Store Connect `AuthKey_*.p8` contents. |
| `APPLE_API_KEY` | `APPLE_NOTARY_KEY_ID` | App Store Connect key ID. |
| `APPLE_API_ISSUER` | `APPLE_NOTARY_ISSUER_ID` | App Store Connect issuer UUID. |

This workflow additionally needs `APPLE_SIGNING_IDENTITY` and
`MACOS_KEYCHAIN_PASSWORD`, which are not part of the five TinyStats names.
The secrets are configured in this repository already, and adding them here is
independent of which runner the workflow uses.

The secrets are stored in the repository under **Settings → Secrets and
variables → Actions → Secrets**. The macOS job does not declare an
environment, so it reads repository secrets directly.

The workflow imports the `.p12` with `codesign` and `security` allowed to use
the key, sets the partition list, adds the temporary keychain to the search
list, and passes it to `package:macos` through `APPLE_SIGNING_KEYCHAIN`. The
certificate, its private key and the notarization credentials are never
printed.

#### Secrets are configured

The repository secrets are configured: `APPLE_SIGNING_IDENTITY`,
`MACOS_CERTIFICATE_P12`, `MACOS_CERTIFICATE_PASSWORD`,
`MACOS_KEYCHAIN_PASSWORD`, `APPLE_API_KEY`, `APPLE_API_ISSUER` and
`APPLE_API_KEY_P8`. The certificate, its private key and the notarization
credentials are stored only as repository secrets and never in the repository;
no secret values are written in this document. The configured notarization
method is the App Store Connect API key.

### Updater: one Tauri keypair for all three platforms

The updater keypair is a Tauri/minisign keypair generated with
`pnpm exec tauri signer generate`. The public key is committed in
`crates/tinybots-node/tauri.conf.json`:

```json
"plugins": {
  "updater": {
    "pubkey": "…",
    "requireSignedVersion": true,
    "endpoints": [
      "https://github.com/letsopen-ai/tinybots/releases/latest/download/latest.json"
    ]
  }
}
```

The private key and its password are stored only in the repository secrets
`TAURI_SIGNING_PRIVATE_KEY` and `TAURI_SIGNING_PRIVATE_KEY_PASSWORD`. They are
never committed, printed or passed as command-line arguments: the workflow
passes them through the environment, the packaging script pipes them to
`tauri signer sign` through its environment, and `gh secret set` reads them
from files on stdin. The backup outside the repository is in
`~/Library/Application Support/tinybots-release/` (directory mode `0700`, files
mode `0600`).

The key signs the macOS app update archive, the Windows NSIS installer and the
Linux AppImage with `--app-version` set to the release version. The `.sig`
files and the generated `latest.json` are uploaded with the draft.
`requireSignedVersion` is enabled in `tauri.conf.json`, so the updater rejects a
manifest version that does not match the version bound into the signed
artifact, preventing a tampered `latest.json` from pairing a newer version with
an older signed artifact. Losing the
private key or password means existing 0.2.0+ installs cannot verify future
updates with this public key; keep the backup safe and reuse an existing key
instead of generating another.

### Windows: unsigned on purpose

The NSIS installer is built without signing:

```sh
pnpm run package:windows
```

The release notes tell users that the installer is unsigned, that SmartScreen
shows **Windows protected your PC**, and how to check the SHA-256 before
choosing **More info → Run anyway**. Do not add a signing step, a certificate
or a timestamp server until an owner decision replaces the unsigned policy.

What is still missing: a Windows code-signing certificate (and its private
key, and a timestamp server choice). Until one exists, the checksum is the
integrity check.

### Linux: unsigned on purpose

Neither the `.deb` nor the AppImage is code-signed. That is the owner's
decision and is normal for this kind of Linux package. The release notes and
[install-linux.md](install-linux.md) tell users to verify `SHA256SUMS` or build
from source. No GPG signing key, repository signing key or AppImage signature
is part of this pipeline.

### Mobile: the PWA, not a native app

The mobile client is the installable PWA built from `packages/web`. It is
deployed with the Hub, not attached to this release. There is no iOS or
Android build job, no Tauri mobile target and no app-store artifact. The
release notes say to open the self-hosted Hub in a phone browser and use
**Share → Add to Home Screen**.

## The release notes

`scripts/release-assets.mjs` generates the release body. It always states:

- what the build is and which tag it came from;
- the macOS arm64-only, unsigned-Windows and unsigned-Linux situation;
- the SmartScreen prompt and how to check the hash before running the
  Windows installer;
- the full `SHA256SUMS` block and how to verify it;
- that the desktop client connects to a self-hosted Cloudflare backend, with a
  link to [self-hosting.md](self-hosting.md);
- that the mobile path is the installable PWA;
- which platforms update in the app (macOS arm64, Windows NSIS and Linux
  AppImage), that .deb does not offer an in-app install, and that 0.1.0 users
  must install 0.2.0 by hand once;
- that there is no automatic rollback and that upgrade and rollback limits are
  in [upgrade.md](upgrade.md).

Change the template in `scripts/release-assets.mjs`, not a published release
body, so the next release carries the change.

## What is configured before the first real tag

1. The macOS runner is decided: hosted `macos-15`. Changing the single
   `runs-on:` line is how another runner would be used.
2. A **Developer ID Application** certificate and its private key are stored
   in the repository secrets `MACOS_CERTIFICATE_P12`,
   `MACOS_CERTIFICATE_PASSWORD` and `MACOS_KEYCHAIN_PASSWORD`.
3. The exact identity string is stored in `APPLE_SIGNING_IDENTITY`.
4. The App Store Connect API key notarization set is stored in
   `APPLE_API_KEY`, `APPLE_API_ISSUER` and `APPLE_API_KEY_P8`.
5. The Tauri updater signing key and its password are stored in the repository
   secrets `TAURI_SIGNING_PRIVATE_KEY` and
   `TAURI_SIGNING_PRIVATE_KEY_PASSWORD`. The matching public key is in
   `crates/tinybots-node/tauri.conf.json` under `plugins.updater.pubkey`.
6. Recommended: tag protection for `v*` so only maintainers can push a release
   tag. There is no tag ruleset configured today; only admin/write
   collaborators can push tags, which is why the tag push itself is the
   owner's publishing action.

No Windows Authenticode or Linux code-signing material is needed, because those
packages are unsigned by decision. The updater key signs update artifacts on
all three platforms.

## Repository settings and configured secrets

| Setting | Kind | Used by |
| --- | --- | --- |
| `MACOS_CERTIFICATE_P12`, `MACOS_CERTIFICATE_PASSWORD`, `MACOS_KEYCHAIN_PASSWORD` | repository secrets | macOS: Developer ID certificate import into the temporary keychain. |
| `APPLE_SIGNING_IDENTITY` | repository secret | macOS: exact Developer ID identity to sign with. |
| `APPLE_ID`, `APPLE_PASSWORD`, `APPLE_TEAM_ID` | repository secrets | macOS notarization through Apple ID. |
| `APPLE_API_KEY`, `APPLE_API_ISSUER`, `APPLE_API_KEY_P8` | repository secrets | macOS notarization through an App Store Connect API key. |
| `APPLE_KEYCHAIN_PROFILE` | repository secret | macOS notarization through a stored `notarytool` profile (runner caveat above). |
| `TAURI_SIGNING_PRIVATE_KEY` | repository secret | Tauri updater signing key content for the macOS app archive, Windows NSIS installer and Linux AppImage. The public key is in `tauri.conf.json`. |
| `TAURI_SIGNING_PRIVATE_KEY_PASSWORD` | repository secret | Password for `TAURI_SIGNING_PRIVATE_KEY`. |
| macOS runner label | one `runs-on:` line in `.github/workflows/release.yml` | Hosted `macos-15`, decided by the owner. Changing that line is how another runner would be used. It is not a repository variable. |
There is no release environment and no required-reviewer approval gate. There
is no `MACOS_RELEASE_RUNNER` variable and no other repository variable;
the runner is the single `runs-on:` line above. The workflow needs
`contents: write` on the assembly job to create the release.
That permission is declared in the workflow; an organisation policy that
forbids it will stop publication.

Tag protection for `v*` is recommended so only maintainers can push a release
tag. There is no tag ruleset configured today; pushing a `v*` tag already
requires admin/write access, which only the repository owner holds. Protect
the tag, not the ability to create drafts.

## Limits of this pipeline

- It does not bump versions. A human edits `tauri.conf.json` and runs the sync.
- It does not deploy the Cloudflare Worker or create Hub secrets. That is
  [deploy.md](deploy.md).
- It does not Authenticode-sign Windows artifacts or code-sign Linux packages,
  build Intel or universal macOS, or build a native mobile app. It does sign
  the updater artifacts on all three platforms.
- The macOS runner is the hosted `macos-15` runner, set by one `runs-on:`
  line; changing that line is how `xcode-27` or a self-hosted runner would be
  used.
- It does not roll back an installed client; automatic updates move the app
  forward. It does not serve prereleases on the stable update channel.
- It does not publish on `workflow_dispatch`; that path is a dry run only.
- It does not keep a copy of the release outside GitHub Releases.

## Troubleshooting

- **`version:check` fails in CI.** Someone edited `package.json`,
  `Cargo.toml` or `Cargo.lock` by hand. Run `pnpm run version:sync` and commit
  the generated files.
- **The gate says the tag does not match.** The tag is not `v` plus
  `tauri.conf.json`'s version. Delete the tag and create it from the right
  commit, or bump the version.
- **macOS says the identity is missing.** Check that
  `MACOS_CERTIFICATE_P12` decodes to a `.p12` containing both the Developer ID
  Application certificate and its private key, that
  `MACOS_CERTIFICATE_PASSWORD` matches it, and that
  `APPLE_SIGNING_IDENTITY` matches the imported identity exactly.
- **macOS says the notarization material is missing.** Set exactly one method:
  `APPLE_ID`/`APPLE_PASSWORD`/`APPLE_TEAM_ID`, or
  `APPLE_API_KEY`/`APPLE_API_ISSUER`/`APPLE_API_KEY_P8`. A bare
  `APPLE_KEYCHAIN_PROFILE` does not work on a clean hosted runner.
- **`errSecInternalComponent` while signing.** The temporary keychain did not
  unlock. Re-run the job; if it repeats, check `MACOS_KEYCHAIN_PASSWORD` and
  that the exported `.p12` is not corrupt.
- **The macOS job stays queued.** The selected runner is not available to
  this repository. `xcode-27` is not shared with `letsopen-ai/tinybots` yet,
  and a self-hosted label needs a runner that is online for this repository.
  Use `macos-15` or fix the runner access.
- **Notarization hangs or fails.** Check the credential set and that the Apple
  Developer Program agreement is current. The notary log is printed by
  `package:macos` with secrets redacted.
- **The AppImage step cannot download `appimagetool`.** The download is
  SHA-256 checked. A proxy or firewall that blocks GitHub releases will stop
  it; set `APPIMAGE_TOOL` to a local copy of the pinned
  `appimagetool-x86_64.AppImage` if the build host has one.
- **Updater signing fails or a `.sig` is missing.** Check that
  `TAURI_SIGNING_PRIVATE_KEY` and `TAURI_SIGNING_PRIVATE_KEY_PASSWORD` are set
  and that the private key matches the public key in `tauri.conf.json`. The
  private key and password are never printed by the workflow.
- **Assembly says an expected asset is missing.** The build job produced a
  differently named file or did not upload it. Check that job's log and the
  `package:*` output.
- **Assembly refuses to publish.** The tag already has a published release.
  Yank it or bump the version; do not overwrite published content.
