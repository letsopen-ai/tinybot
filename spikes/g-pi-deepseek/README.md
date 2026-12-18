# Phase 0 Spike: Gate `G-pi` & DeepSeek 4.1 Flash 1214 Three-Route Matrix

Self-contained verification spikes for GitHub issue #3 (`[P0-2]`):

- **`pi-spike/`** — Runnable Cloudflare Worker + SQLite Durable Object (`BotDO`) verifying every Gate `G-pi` criterion (`agents@0.37.1` + `@earendil-works/pi-durable@1.10.0`) inside `workerd` via `@cloudflare/vitest-plugin`.
- **`deepseek-matrix/`** — Reusable TypeScript benchmark runner (`src/run-matrix.ts`) testing all three DeepSeek 4.1 Flash 1214 routes (Custom API, AI Gateway → Workers AI, AI Gateway → DeepSeek BYOK), including `@json-render/core@0.24.0` validation and local JSONL output.

## Running locally

### Part A — Gate `G-pi` (deterministic, no API keys required)

```sh
pnpm --dir spikes/g-pi-deepseek/pi-spike install --ignore-scripts
pnpm --dir spikes/g-pi-deepseek/pi-spike typecheck
pnpm --dir spikes/g-pi-deepseek/pi-spike test
```

### Part B — DeepSeek 4.1 Flash 1214 Matrix Harness

Unit & local mock HTTP server verification (no API keys required):

```sh
pnpm --dir spikes/g-pi-deepseek/deepseek-matrix install --ignore-scripts
pnpm --dir spikes/g-pi-deepseek/deepseek-matrix typecheck
pnpm --dir spikes/g-pi-deepseek/deepseek-matrix test
```

Dry-run route check:

```sh
pnpm --dir spikes/g-pi-deepseek/deepseek-matrix bench -- --dry-run
```

Live three-route run (supply credentials via env vars; never commit keys):

```sh
DEEPSEEK_API_KEY=... \
CLOUDFLARE_ACCOUNT_ID=... \
CLOUDFLARE_GATEWAY_ID=... \
CLOUDFLARE_API_TOKEN=... \
pnpm --dir spikes/g-pi-deepseek/deepseek-matrix bench -- --iterations=3 --out=results/live-matrix.jsonl
```

See [docs/validation/g-pi-deepseek-report.md](../../docs/validation/g-pi-deepseek-report.md) for full measured results and recommendations.
