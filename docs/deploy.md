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

## Worker name and the tinybots rename

The Worker name is intentionally still `tinybot-cloud`, and the Durable Object
classes are still exported as `HubDO` and `BotDO`. Cloudflare binds a custom
domain and the Durable Object namespaces to the Worker name; renaming the
Worker in `packages/cloud/cloudflare.config.ts` creates a new Worker with empty
state and does not move the live domain or the existing namespaces. Leave the
name alone for the rebrand merge.

Renaming the live Worker later is a separate, controlled migration:

1. Deploy the current code to the existing `tinybot-cloud` Worker and confirm
   the custom domain and data are healthy.
2. Change the Worker name and the two `bindings.durableObject({ worker })`
   values in `packages/cloud/cloudflare.config.ts`, then deploy with the `cf`
   CLI to create the new Worker.
3. Re-bind the same Durable Object namespaces to the new Worker, move the custom
   domain, and verify before deleting the old Worker. Keep the old Worker and
   its storage until the new one has served real traffic.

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
   `HttpOnly`, `SameSite=Strict`). The link works once.

## Add or remove devices

An already signed-in browser can also add a **passkey** in
**Settings → Devices**. Passkeys use WebAuthn (Face ID, Touch ID or a security
key) and create a normal device row and cookie. They are bound to this hostname:
changing the domain makes existing passkeys unusable, and the setup link is the
way back in. tinybots still has one owner; there are no accounts, usernames or
emails.

An already signed-in browser can create a 10-minute single-use invite for
another device by calling `POST /api/auth/invites` with its cookie; the response
contains a one-time `https://<your-host>/invite#<code>` URL. Device management
uses the same signed-in cookie:

- `GET /api/auth/devices` lists devices.
- `POST /api/auth/devices/<id>/revoke` revokes a device.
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
`CUSTOM_API_KEY`.
