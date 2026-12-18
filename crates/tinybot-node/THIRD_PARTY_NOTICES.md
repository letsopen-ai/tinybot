# tinyBot third-party notices

tinyBot is licensed under the MIT License. This desktop node embeds the
following third-party components and assets:

- **cua-driver** (pinned upstream tag `cua-driver-rs-v0.76.7`, commit
  `7c2380af8973b8359ef0691e505696370fcb0272`), MIT License. The macOS package
  bundles the official pinned release archive for Apple silicon, checked
  against the SHA-256 in `cua-driver.pin.json`; its `LICENSE` and notices are
  included in the app's Resources.
- **Tauri** and its runtime crates, Apache-2.0 OR MIT.
- **Tokio**, MIT License.
- **serde** / **serde_json**, Apache-2.0 OR MIT.
- **ed25519-dalek**, BSD-3-Clause.
- **reqwest**, Apache-2.0 OR MIT.
- **rustls**, Apache-2.0 OR MIT OR ISC.
- **tokio-tungstenite** / **tungstenite**, Apache-2.0 OR MIT.
- **url**, Apache-2.0 OR MIT.
- **image**, Apache-2.0 OR MIT.
- **keyring**, Apache-2.0 OR MIT.
- **toml**, Apache-2.0 OR MIT.
- **anyhow**, Apache-2.0 OR MIT.
- **base64**, Apache-2.0 OR MIT.
- **rand**, Apache-2.0 OR MIT.
- **sha2**, Apache-2.0 OR MIT.
- **futures-util**, Apache-2.0 OR MIT.
- **webpki-roots**, MPL-2.0.
- **windows-sys**, Apache-2.0 OR MIT.
- **libc**, Apache-2.0 OR MIT.
- **Plus Jakarta Sans** font (from the tinyBot brand kit), Copyright 2020 The
  Plus Jakarta Sans Project Authors, SIL Open Font License 1.1. The full font
  license is included in `ui/FONT-LICENSE.txt`.

Full license texts for these components are available from their respective
upstream projects and from `cargo metadata` for the exact resolved versions.
