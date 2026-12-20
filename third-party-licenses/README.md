# Stored license texts

`pnpm run notices` writes the third-party notices from the lockfiles and the
installed packages. Some packages declare a license in their metadata but ship
no license file in the crate or npm tarball. Their texts are committed here so
that generating the notices never needs the network and no text has to be
invented.

Each directory is named `<name>@<version>` under `cargo/` or `npm/`. It holds
one or more text files and a `SOURCE.json` with the SPDX license identifier,
the source URL, and the tag or commit the text came from. For a scoped npm
package the path is `npm/@scope/name@version`.

If upstream declares a license but ships no text, the directory holds the
standard SPDX text and `SOURCE.json` records the copyright holder that upstream
states. No holder or year is added when upstream states none. A file that only
points at a license, such as the objc2 `LICENSE.md`, is kept as provenance, but
a second file holds the full license text that must travel with the app.

`pnpm run notices:check` rejects a package whose only text is a pointer or a
description. It checks the text against phrases from the declared license. It
also rejects an MPL-2.0 package without a generated link to the exact source
version, because MPL-2.0 section 3.2 requires telling binary recipients where to
obtain that source.

The store is keyed by version. When a package version changes, the old entry is
stale and `pnpm run notices:check` fails until the notices and the store entry
are regenerated or removed. The check also fails when a bundled package has no
license text or when a license outside the allow list in `scripts/notices.mjs`
appears.

Do not edit a generated notices file by hand. Run `pnpm run notices` after
changing a store entry, then run `pnpm run notices:check`.
