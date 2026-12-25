# tinybots

Your bots. Your machines.

![Five shaggy-plush tinybots characters lined up in obsidian black, emerald green, apricot orange, citron lime and honey gold](docs/assets/family-5-lineup.webp)

Design documents, the prototype, research reports, and open questions are in [docs/](docs/README.md). The supported interactive reply cards, spec format, tests and model eval are documented in [docs/json-render-cards.md](docs/json-render-cards.md), and sandboxed pages and diagrams in [docs/artifacts.md](docs/artifacts.md).

To set up tinybots in your own Cloudflare account and use it with a Mac, start with [docs/self-hosting.md](docs/self-hosting.md). For upgrading, data export, rollback limits, and pinned versions, see [docs/upgrade.md](docs/upgrade.md). Third-party notices (including license identifiers and texts) are generated with `pnpm run notices` and checked with `pnpm run notices:check`; texts for packages that ship none are committed under [`third-party-licenses/`](third-party-licenses/README.md).

## Workspace layout

```text
packages/
  protocol/           Thin-envelope protocol types (14 frames), Zod schemas, and shared JSON test vectors
  cloud/              Cloudflare Worker + HubDO + BotDO Durable Objects skeleton
  web/                React + Vite + Tailwind CSS PWA shell (shadcn/ui on React Aria + Vercel json-render)
  desktop-ui/         Plain DOM tests for the Tauri node's local window
crates/
  tinybots-protocol/  Rust serde thin-envelope protocol types (wire-parity tested against shared vectors)
  tinybots-node/      Single-process Rust + Tauri v2 desktop node skeleton
docs/                 Locked design v7, PRD, addendum, prototype, and research reports
```

## Developer quickstart

### Prerequisites

- Node.js `>= 22` and `pnpm >= 10` (`corepack enable` or standalone `pnpm`)
- Rust toolchain (`cargo` / `rustc`)

### TypeScript workspaces

```sh
pnpm install --frozen-lockfile
pnpm run typecheck
pnpm run test
pnpm run build
```

Run individual workspaces:

```sh
pnpm --filter @tinybots/protocol test
pnpm --filter @tinybots/cloud test
pnpm --filter @tinybots/web build
```

### Rust workspaces & cross-language protocol parity

```sh
cargo check --workspace
cargo test --workspace
```

Both `packages/protocol` and `crates/tinybots-protocol` validate and round-trip the shared vectors in `packages/protocol/test-vectors/frames.json`.

The four update frames keep older builds working. The Hub sends `hub_features`
after sign-in, and an app sends `update_info` and `update_status` only after it
has seen that, because an older Hub closes the socket on a frame it does not
know. Older apps ignore `hub_features`, so the Hub never sends them `update`.

### macOS desktop app

On an Apple silicon Mac with Rust, Node.js 22+ and pnpm 10+, one command builds
`tinybots.app` and a `.dmg` with the pinned `cua-driver` inside, then runs the
self-check:

```sh
pnpm run package:macos
```

See [docs/install-macos.md](docs/install-macos.md) for installing the ad-hoc
build, turning on Accessibility and Screen Recording, and uninstalling it.

## Pinned UI & desktop versions

- `react-aria-components`: `1.23.0` (shadcn/ui on React Aria base)
- `@json-render/core`: `0.24.0` and `@json-render/react`: `0.24.0` (Vercel `json-render`)
- `tailwindcss`: `4.3.5` + `@tailwindcss/vite`: `4.3.5`
- `react`: `19.3.1`, `vite`: `8.4.4`, `zod`: `4.6.7`
- `tauri`: `2.13.1`, `tauri-build`: `2.8.1` (single-process desktop node, without `tauri-plugin-shell`)

