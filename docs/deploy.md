# Deploy tinybots to your own Cloudflare account

This guide covers the one-command Worker deploy, the first-device sign-in link,
and optional Cloudflare Access. The deploy script runs from the repository root
and is safe to run again. Everything Cloudflare-related uses the official
`cf` CLI, pinned as a repository development dependency.

## Before you start

- A Cloudflare account with **Workers Paid** and a domain hosted on Cloudflare.
  Workers Free allows SQLite-backed Durable Objects, but caps CPU time at 10 ms
  per invocation and has daily Durable Object request and duration limits;
  tinybots' agent loop and Durable Objects need the paid limits (30-second
  default CPU per invocation, up to 5 minutes, and higher request/subrequest
  allocations). `*.workers.dev` is disabled and is blocked in some regions.
- A spending limit set in the Cloudflare dashboard under **Billing → Limits**.
- Node.js 22+ and pnpm 10 installed.
- Optionally, a custom OpenAI-compatible API endpoint and key.
- If your Cloudflare login has more than one account, set
  `CLOUDFLARE_ACCOUNT_ID` to the account ID you want to deploy to. The deploy
  script stops early without it because the CLI cannot prompt for an account in
  this mode. Run
  `pnpm exec cf auth whoami` to see account IDs.

## Worker name and domain

The Worker is `tinybots-cloud`. Its two Durable Object bindings (`HUB` and `BOT`)
point at the same Worker, and the classes are exported as `HubDO` and `BotDO`.
The rebrand uses a **fresh Worker and fresh Durable Object namespaces** (Option B,
clean fresh start): deployment does not copy the previous Worker's storage,
secrets or paired computers. Starting clean also gives the new deployment its
own namespaces, so existing stored state is never mixed with or wiped by the
new code.

The hosted site runs at `https://tinybots.letsopen.ai`. After the new Worker is
healthy, the legacy hostname serves a permanent web-only 301 redirect to
`https://tinybots.letsopen.ai/$1`, and the previous Worker is retired only once
that redirect is verified. A self-hosted deployment uses its own hostname with
`pnpm run deploy -- --host hub.example.com`.

The `cf` CLI is the only supported path for this repository; do not use the
legacy Cloudflare CLI against this account.

## Deploy

1. Install dependencies and sign in to Cloudflare:

   ```sh
   pnpm install --frozen-lockfile
   pnpm exec cf auth login
   ```

2. Run the deploy script from the repository root:

   ```sh
   pnpm run deploy
   ```

   The script checks your login and account, asks for the public hostname (for
   example `hub.example.com`), builds the web app, stores the generated Worker
   secrets, and deploys on that custom domain with `workers.dev` off. You can
   pass `--host hub.example.com` instead of typing it.

   To store an optional custom OpenAI-compatible API key, fill the
   `CUSTOM_API_KEY` environment variable from a hidden prompt instead of putting
   the key on the command line (flags appear in shell history and the process
   list). These commands work in bash and zsh:

   ```sh
   read -rs CUSTOM_API_KEY
   export CUSTOM_API_KEY
   pnpm run deploy -- --host hub.example.com
   unset CUSTOM_API_KEY
   ```

   Secrets are sent to the Cloudflare CLI through standard input or a private
   temporary secrets file that is always deleted; they are never passed in
   command arguments. On the first deploy, the new Worker is created with its initial
   required secrets in the same deploy.

   After the deploy succeeds, the script generates the one-time bootstrap code
   locally, stores `BOOTSTRAP_CODE_HASH` on the live Worker (no second deploy is
   needed), and prints the setup link. If the deploy fails, no bootstrap hash is
   stored, so you can rerun the same command normally and it will generate and
   print the link. If storing the bootstrap hash fails, rerun with
   `--new-bootstrap` to generate and store a fresh code.

   The generated secrets are `SESSION_SIGNING_KEY`, `CONNECTOR_MASTER_KEY`,
   optionally `CUSTOM_API_KEY`, and `BOOTSTRAP_CODE_HASH`. Only the bootstrap
   code's SHA-256 hash is stored; the code itself is generated locally.

3. Follow the spending-limit reminder, then open the one-time link the script
   prints locally:

   ```text
   https://<your-host>/setup#<one-time-code>
   ```

   Open it on your phone or computer, give the device a name, and sign in. The
   page posts the code once and sets an `__Host-` device cookie (`Secure`,
   `HttpOnly`, `SameSite=Strict`). The link works once. The next screen asks for
   a **passkey**, which every approval needs. When passkeys already exist, a new
   setup link lets that one device add one more within 15 minutes, without
   checking an old one. That is the recovery path. Every other signed-in device
   is told, and for 24 hours the new passkey cannot remove older ones or sign
   out other devices. If someone else may have a passkey, use
   `--reset-passkeys` below instead.

## Add or remove devices

Add more **passkeys** in **Settings → Sign-in & security**; each one needs a
check with a passkey you already have. Passkeys use WebAuthn (screen lock, passkey manager or a security
key) and create a normal device row and cookie. They are bound to this hostname:
changing the domain makes existing passkeys unusable, and the setup link is the
way back in. tinybots still has one owner; there are no accounts, usernames or
emails.

An already signed-in browser can create a 10-minute single-use invite for
another device by calling `POST /api/auth/invites` with its cookie; the response
contains a one-time `https://<your-host>/invite#<code>` URL. Device management
uses the same signed-in cookie:

- `GET /api/auth/devices` lists devices.
- `POST /api/auth/devices/<id>/revoke` revokes a device. Any device but your own
  needs a passkey check, so this is easiest in **Settings → Sign-in & security**.
- `POST /api/auth/logout` signs out and revokes the current device.

## Run it again

Running `pnpm run deploy` again keeps existing secrets, including
`BOOTSTRAP_CODE_HASH`, and does not sign devices out. It deploys the current
code on the same custom domain and prints no setup link. Use these flags only
when you mean to change state:

- `--dry-run` checks and prints the plan without building, storing secrets, or
  deploying.
- `--new-bootstrap` stores a new bootstrap hash after the deploy succeeds and
  prints a new one-time setup link.
- `--reset-passkeys` takes tinybots back when someone else may have a passkey. It
  asks you to type `reset passkeys`, then prints a link that works once, for 15
  minutes. Confirming it removes every passkey, signs out every device, cancels
  invites and setup links, and signs in that device. It stores one secret,
  `PASSKEY_RESET_CODE`, and does not build or deploy: Cloudflare makes a new
  version of the code that is already running with only that secret changed. The
  running version must already know this command. It cannot be combined with the
  other flags, except `--host` and `--dry-run`. See
  [self-hosting.md](self-hosting.md#if-someone-else-may-have-a-passkey).
- `--rotate-session-key` replaces `SESSION_SIGNING_KEY` and signs every device
  out.
- `--rotate-connector-key` replaces `CONNECTOR_MASTER_KEY`.
- `--replace-custom-api-key` replaces an existing `CUSTOM_API_KEY` when a new
  key is provided in the environment (use the hidden-prompt recipe above).

## Optional Cloudflare Access

Cloudflare Access is off by default and the deploy script does not configure
it. If you want an extra login layer in front of the Worker, you can put a
Cloudflare Access application on the same custom domain in your Cloudflare
dashboard; tinybots' own device cookie and sign-in checks still apply behind
it. Access is optional because it can be unreachable in some regions (see
design v7 §9.3), so it should not be required for the owner to reach tinybots.

## Cloudflare AI Gateway models and optional gateway-name discovery

The Cloudflare AI Gateway connection always loads models through the Worker
**AI binding** plus the live public Cloudflare catalog. A Cloudflare API token
or account ID is not required for Worker AI models or for running a bot. The
deploy config declares `AI` automatically for the production Worker, so the AI
Gateway screen loads models through the binding as soon as it opens.

- Workers AI models come from the binding (`env.AI.models({ task: "Text
  Generation" })`, paginated to exhaustion).
- Third-party `<author>/<model>` IDs come live from the public
  <https://developers.cloudflare.com/ai/models/> catalog.
- Workers AI models appear first. `@cf/deepseek-ai/deepseek-v4.1-flash-1214`
  is marked Recommended when it is present.
- An empty Gateway ID uses the effective default gateway: a saved connection
  Gateway ID wins, then the optional Worker variable `AI_GATEWAY_ID`, then
  Cloudflare's `default` (created or reused on first request). A saved custom
  Gateway ID is kept.
- If the deployment has no AI binding, the AI Gateway option is disabled with a
  clear notice instead of showing a broken form. Local development runs without
  the binding, so use a deployed Worker to try the live model list.

### Optional: default Gateway ID (`AI_GATEWAY_ID`)

Set the plain text Worker variable `AI_GATEWAY_ID` (for example
`AI_GATEWAY_ID=tinybot`) to choose the Gateway ID used when a connection has no
saved Gateway ID or saves an empty one. The deploy config adds `AI_GATEWAY_ID`
as a text binding only when it is set in the environment, in production and
local development. No Cloudflare API token is needed for this. Self-hosters can
omit it and use `default`. Precedence is: explicit connection Gateway ID, then
`AI_GATEWAY_ID`, then `default`. The web form shows and prefills the effective
default while still allowing an empty save that routes through it.

### Optional: list live gateway names

Named gateway discovery is optional. The AI binding cannot list gateways, so
listing them uses the Cloudflare API:

- Set the Worker variable `CLOUDFLARE_ACCOUNT_ID` to your Cloudflare account ID
  (for example export it before `pnpm run deploy`, which adds it as a text
  binding only when set).
- Store a secret `CLOUDFLARE_API_TOKEN` with the minimal **AI Gateway Metadata
  Read** permission. The Worker only sends it to `api.cloudflare.com` for
  `GET /api/model/connections/ai_gateway/gateways`, and never logs or returns
  it. It is optional and never required for deploy; add it as a Worker secret
  in the Cloudflare dashboard or with the Cloudflare CLI. It is not used to
  load models.
- Without both values, the Gateway ID picker shows a short non-blocking hint
  instead of an error, and the `default` gateway or a manually entered Gateway
  ID still saves and runs. Model loading is unaffected and keeps using the AI
  binding plus the public catalog.
- If the token is revoked or the API is temporarily unavailable, named
  discovery also degrades to the hint with Retry; manual/default entry remains.

## Local development only

`pnpm exec cf dev` runs on localhost without a custom domain or `PUBLIC_HOST`.
The Worker accepts localhost hosts in that case and refuses other hosts. Build
the web app first so static assets exist:

```sh
pnpm run build:web
pnpm run dev:cloud
```

The `dev:cloud` script runs `pnpm exec cf dev` for `@tinybots/cloud`; it runs
locally without signing in to Cloudflare. For local sign-in testing, put
development-only values in `packages/cloud/.dev.vars` (never commit it),
including `SESSION_SIGNING_KEY`, `CONNECTOR_MASTER_KEY`, the SHA-256 hex digest
of a test bootstrap code as `BOOTSTRAP_CODE_HASH`, and optionally
`CUSTOM_API_KEY`, optionally `AI_GATEWAY_ID` for a local default gateway, plus
`CLOUDFLARE_ACCOUNT_ID` and `CLOUDFLARE_API_TOKEN` if you want to try live
gateway-name discovery locally. Local development has no AI binding, so use a
deployed Worker for the live model list.
