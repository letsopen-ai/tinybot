# Daily cua-driver follow-up and dependency audits

## cua-driver follow-up

[`.github/workflows/cua-driver-followup.yml`](../.github/workflows/cua-driver-followup.yml)
runs once a day and by hand on a macOS Apple silicon runner. It runs
[`scripts/cua-driver-followup.mjs`](../scripts/cua-driver-followup.mjs), which:

1. looks for the newest stable `cua-driver-rs-v*` release of `trycua/cua`
   (drafts and pre-releases are skipped; stable tags are exact
   `cua-driver-rs-vX.Y.Z` versions);
2. stops without changing anything when the pinned version is current;
3. downloads the `darwin-arm64` archive, checks it against the SHA-256 digest
   GitHub reports for the asset, and runs `cua-driver --version`;
4. compares the tool list and JSON input schemas with the pinned version using
   `cua-driver list-tools` and `cua-driver describe`, which need no macOS
   permissions (the runner uses an isolated `CUA_DRIVER_RS_HOME`, disables
   telemetry and update checks, and never starts the daemon or desktop app);
5. builds the macOS package with the new pin in the workspace only (the
   committed pin and `host.rs` constants are restored afterwards);
6. creates or updates one open issue titled **cua-driver update available** with
   the digest result, build result, and added/removed/changed tools.

The package build runs asynchronously so the GitHub client stays alive during
the long build. GitHub reads retry transient network errors and 5xx responses a
few times with a short wait, and failures include the underlying `error.cause`.
If an issue create fails after GitHub may have accepted it, the script looks
for the open issue again before retrying the create, and after retrying it
updates that issue instead, so it never duplicates the issue. The complete
result is written to the Actions step summary before the issue call; if the
issue still cannot be written, the job fails with that result already in the
summary.

The job never opens pull requests, changes the committed pin, or merges. A
person decides. Release names and notes are treated as untrusted data and are
never passed to a shell command.

Run it locally in dry-run mode (no workspace changes, package build, or issue):

```sh
node scripts/cua-driver-followup.mjs --dry-run
```

The script tests use saved fixtures under
`scripts/fixtures/cua-driver-followup/` (no update, update, pre-release
ignored, wrong digest, changed tools) and a local fake HTTP server for the
network failure, lost create response, and step-summary cases:

```sh
pnpm run test:scripts
```

`trycua/cua` marks every stable `cua-driver-rs-vX.Y.Z` release as a GitHub
"Pre-release" only to keep the monorepo's single "Latest" pointer from moving
between products; its release notes explain that. The script accepts a
`prerelease: true` release only when its tag is an exact stable version and the
notes contain that upstream explanation. Other prereleases and all drafts are
skipped.

## Dependency audits

[`.github/workflows/audit.yml`](../.github/workflows/audit.yml) runs `pnpm audit
--audit-level=high` and `cargo audit` once a day and on pull requests that
change `Cargo.lock` or `pnpm-lock.yaml`. New high or critical npm advisories
fail the `pnpm audit` job; `cargo audit` fails on any unignored vulnerability.

[`.cargo/audit.toml`](../.cargo/audit.toml) ignores `RUSTSEC-2026-0620` with
the reason from
[`validation/security-review-v1.md`](validation/security-review-v1.md): for
`curve25519-dalek` 4.1.3 the advisory affects only the AVX-512 backend, which
requires a nightly compiler and an x86_64 CPU with AVX-512 features; tinybots
uses stable Rust, so that backend is not compiled in. The ignore should be
removed when upgrading to `curve25519-dalek` >=5.1.0 or a compatible
`ed25519-dalek`.
