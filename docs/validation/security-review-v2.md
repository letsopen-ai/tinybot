# tinyBot v2 security review: changes after the v1 review

**20 December 2026.** Part of issue #22. This review covers only the work added
after `docs/validation/security-review-v1.md` and reachable from the public site
or from a connected service: passkey sign-in (#70), images in chat (#72),
connector sign-in for remote MCP servers (#75, #77), the approval waiting state
(#79), and Web Push (#80, #84). The v1 review and its passkey addendum are not
repeated in full; this report re-checked the passkey and approval paths that the
new work depends on.

Reviewed commit: `516f80d3911f1af2731a11d27e9ab95b98cc632a` (`origin/main`).

Everything was checked locally. No Cloudflare deployment or sign-in, no real
credentials, no request to `tinybots.letsopen.ai`, and no requests to third-party
services. Tests used fake local model, MCP, OAuth and push servers; the
rehearsal used `cf dev`, a temporary home, the headless Rust node and headless
Chrome.

## Commands run

- `pnpm run typecheck` (all workspaces)
- `pnpm run test` (cloud 309 tests, web 160, protocol 36)
- `pnpm run build` (protocol, web, cloud)
- `pnpm run rehearse` (twelve local steps, including the passkey and connector
  sign-in flows)
- `git diff` review of every changed file in the commits listed above
- Targeted failing-first tests for the two fixes below

Rust code was not changed, so the full Rust workspace suite was not rerun; the
rehearsal did build the headless node and exercised pairing, files, commands,
Stop, reconnect, routines and revocation against a real local node.

## Confirmed findings, fixed here

### 1. A late approval answer could run the tool and widen the policy (Medium)

**How it could happen.** `HubStore.decideApproval` checked that an approval was
still `pending`, but not that its `expiresAt` deadline was still in the future.
The connector runtime also checked expiry only while the approval was pending.
An answer that arrived after the deadline was therefore resolved as `approved`,
the parked connector call woke, ran, and `Always allow` updated that bot/tool
policy for every later call.

A deadline can pass while the answer is still on its way: a slow request, a
direct API client, or an open tab whose `ApprovalCard` has not re-rendered
(`isWaitingApproval` is evaluated at render time and the card does not set a
deadline timer). The web app hides the buttons once it re-renders, but the Hub is
the enforcement point and did not enforce it.

**Reproduced.** A local test parks an Ask approval, moves the stored deadline
just into the past while the Bot's expiry alarm has not run, then posts
`Always allow` through `POST /api/bots/:botId/approvals/:id`. Before the fix the
approval became `approved`; the test failed on the expected `expired` status.
With the rest of the test it would then also see the connector called and the
tool policy changed to `allow`.

**Fix.** `HubStore.decideApproval` records a past-deadline decision as `expired`,
clears the decision and decision maker, and never updates the tool policy.
`packages/cloud/test/connectors.test.ts` now asserts the expired answer, zero
connector calls and the unchanged `ask` policy, then runs the expiry alarm and
checks the run continues with an "expired" result. No HTTP status change was
needed: the API returns the expired approval, and the web app already treats a
resolved approval as such.

### 2. A connected MCP server could send an unbounded response (Low)

**How it could happen.** `StreamableHttpMcpClient` read JSON and event-stream
bodies into a string with only the 60-second call deadline as a limit. The
ordinary 64 KiB truncation in the connector runtime happens after the whole body
is already in the Bot Durable Object. A malicious or compromised MCP server could
stream an unbounded body and exhaust the bot's memory before the deadline, which
is a denial of service for that bot.

**Reproduced.** A fake connector returns a result just over 16 MiB. Before the
fix the client buffered it and the tool call did not produce the bounded
"too large" error the test expects.

**Fix.** `packages/cloud/src/connectors/client.ts` now rejects a declared
`Content-Length` above 16 MiB before reading, and counts streamed bytes for JSON
and event-stream bodies, cancelling the reader at the cap. The failure is an
ordinary `protocol_error`, so the run continues with a short connector error and
no duplicate call. The limit leaves room for image results (the shown-image cap
is 1 MiB per image and 4 per reply).

## Confirmed behaviour that is not fixed

These are real, reproduced or directly visible in the code, but fixing them would
change what the owner sees or does, or needs a product decision. They are listed
so they are not mistaken for missed checks.

### 1. A kept passkey still signs in after its device is revoked (Low–Medium)

**Reproduced.** Register a passkey from device A, revoke device A with
`DELETE /api/auth/devices/:id`, then sign in with the same passkey. The sign-in
returns `200` and creates a new device. `handleSignInVerify` looks the passkey up
by credential id and does not check that the passkey's `device_id` still belongs
to an active device. This was reproduced with a temporary local test and then
removed from the tree.

**Update after the review.** Removing a device now asks the owner what to do
with the passkeys that device added, every time. The question names the
passkeys and the other devices known to use them. Choosing **Remove device and
passkeys** deletes the device, its push subscriptions and exactly those
passkeys in one transaction, so the passkey can no longer sign in. The owner can
still choose **Remove device only**, which keeps today's behaviour: the device
is revoked but its passkeys keep working. The old dialog could not express that
choice, so this is a deliberate, visible decision rather than a silent gap.
Sign-in records which passkey created a device (schema v13). A conflict stops the
removal if a passkey was added, removed or used by another device after the
dialog opened. Devices created before v13 are marked as unknown instead of
guessing.

**What remains.** Refusing or deleting a kept passkey automatically would still
change owner-visible behaviour: a passkey synced through iCloud Keychain or
another passkey manager would stop working after an unrelated device row is
removed. The explicit choice leaves that decision with the owner. The sign-in
path still does not reject a passkey whose registering device was revoked, which
is what makes **Remove device only** work.

**Recommendation.** Keep the explicit choice and its conflict check. Recovery
stays the existing one-time setup link (`pnpm run deploy -- --new-bootstrap`) or
an invite link from a signed-in device, followed by a new passkey.

### 2. Push subscription keys are stored without encryption (Low)

The VAPID private key is encrypted with `CONNECTOR_MASTER_KEY` and never returned
or exported (checked in the code and in `test/push.test.ts`). The browser
subscription's `p256dh` and `auth` values in `push_subscriptions` are plaintext.
Someone who can already read the Hub database could use them to send encrypted
notifications to that browser; they could not read notifications or sign in to
tinyBot with them. This matches the v1 decision to protect connector and model
secrets with one Worker secret without inventing a second key system.

## What was checked, and how

### Passkeys

`packages/cloud/src/auth/passkey-routes.ts`, `webauthn.ts`, `auth/rate-limit.ts`,
`hub/store.ts`, `hub/schema.ts`, the browser passkey flow in
`packages/web/src/lib/live-store.ts`, and `packages/cloud/test/passkeys.test.ts`
and the web passkey tests.

- `rpID` and `origin` come from `PUBLIC_HOST` in production; only loopback
  development can derive them from the request, after the existing Host check.
- Registration and sign-in challenges are random, stored for at most five
  minutes, consumed in one transaction before verification, and bound to
  `register` or `signin`; registration also checks the signed-in device. Wrong
  purpose, wrong device, expiry and replay all fail the same way.
- `userVerification` is required, registration asks for a discoverable
  credential, and sign-in offers no `allowCredentials`.
- The counter check is the library's spec check: a stored 0 accepts a synced
  authenticator that reports 0 again, a lower non-zero counter is rejected.
- Adding, listing and removing passkeys require a valid device cookie. Responses
  omit credential ids and public keys. Removing a passkey does not revoke the
  devices that signed in with it, as the UI says.
- Sign-in and sign-in options share the per-IP sign-in limit. The
  registration-challenge cap is per device and public sign-in options cannot
  evict an owner's registration challenge. A distributed flood can still fill
  the 1,000 sign-in challenge cap and evict an older sign-in challenge; starting
  sign-in again fixes that.
- A kept passkey can still sign in after its device is revoked; the owner is
  now asked before that choice is made. This is the one confirmed limitation.

### Connector sign-in (OAuth, #75 and #77)

`packages/cloud/src/connectors/oauth.ts`, `service.ts`, `store.ts`, `client.ts`,
`api.ts`, `export/index.ts`, `packages/web/src/components/ConnectorScreens.tsx`,
and `test/connector-oauth.test.ts` plus the connector web tests.

- **State:** 32 random bytes, only the SHA-256 hash is stored, with the device,
  connector, issuer, generation, resource, redirect URI and a 10-minute expiry.
  It is taken with a delete in one transaction, so a replay or a wrong purpose
  burns it. The separate random binding value is in an `HttpOnly`, `Secure`,
  `SameSite=Lax` cookie scoped to `/oauth`; the callback needs both the state and
  that cookie, and the device must still be active.
- **PKCE:** S256 is required from discovery metadata; the verifier is 48 random
  bytes, encrypted at rest with the state and used once at the token endpoint.
- **Issuer and resource:** if the protected-resource document names a resource,
  it must match the connector URL; the stored resource is always the connector
  URL. The authorization-server metadata must have an `issuer` exactly equal to
  the named issuer. The callback compares the stored
  issuer and resource, the current connector generation, and `iss` when the
  server advertises RFC 9207 support; an advertised `iss` is required.
- **Discovery and token requests:** only public HTTPS addresses, no URL
  credentials or fragments, `redirect: "manual"`, a 6-second discovery timeout,
  a 10-second token timeout, 64 KiB metadata and 16 KiB token limits. Discovery
  reads the 401 challenge's `resource_metadata` when present, otherwise the
  well-known locations; each redirect response is refused.
- **Secrets:** access, refresh, client secrets and the PKCE verifier are
  encrypted with the existing AES-GCM helper. Connector API responses only
  report `hasSecret` and sign-in state; exports contain connector names, public
  addresses (query and user info stripped), status, a short error and tool
  counts, never tokens. Errors shown to the owner are generic; the connector
  client redacts the configured token or header value from tool results. No
  access token is put into the model context.
- **Refresh and races:** one refresh per connector is shared by concurrent
  callers; a rotated refresh token is stored once; a 401 after a refresh marks
  sign-in again; a changed connector generation makes an in-flight code exchange
  or refresh discard its result. Sign-out, address change or auth change bumps
  the generation, deletes pending states and revokes stored tokens, then drops
  local secrets. A late code exchange is checked against the generation.
- **Disconnect:** sign-out and deleting a connector revoke the access and refresh
  tokens when the server offers a revocation endpoint. An already-running
  connector call is not cancelled by sign-out; it is bounded by its deadline and
  the run's Stop. This is a small product decision, not a way in.
- **Accepted limits:** the authorization server may be any public host named by
  the connector's metadata, so the owner must check the sign-in host shown in
  Settings; discovery does not resolve DNS (the v1 limit); there is one
  Worker-wide master key and no per-connector rotation; the public client
  metadata document is, by design, public.

### Web Push (#80 and #84)

`packages/cloud/src/push/{service,crypto,endpoint,api}.ts`, the push tables in
`hub/schema.ts` and `hub/store.ts`, `packages/web/public/sw.js`,
`packages/web/src/lib/push.ts`, the notifications screen, and
`test/push.test.ts` plus the web push and navigation tests.

- **Endpoints:** a subscription is accepted only as a public HTTPS URL with no
  credentials or fragment; localhost, private IPv4, IPv6 private/mapped forms,
  `.local` and `.internal` names are rejected by the same address check as
  connectors. Redirects are refused, the request has a 4-second timeout and at
  most three attempts, and the response body is discarded. DNS is not resolved;
  a public name that later resolves to a private address is the same accepted
  v1 limit as for connectors and model endpoints. Only a signed-in device can
  add a subscription, so this is not a public SSRF surface.
- **Ownership and limits:** every subscription belongs to the signed-in device
  row; removing one only matches that device and endpoint. There are at most 10
  subscriptions for the owner and 5 per device. Sign-out and device revoke delete
  that device's subscriptions, and `push.test.ts` checks both. A known endpoint
  is updated rather than duplicated.
- **VAPID:** the P-256 private key is generated once, stored encrypted in
  `hub_settings`, and never returned, exported or logged. A failed first
  creation is not cached (#84), and a rotated master key forgets the old
  subscriptions rather than trying to use an unreadable key.
- **What a notification reveals:** the payload title is the bot name plus "needs
  your approval"; the body is a fixed "Open tinyBot to review it."; the tag and
  data carry ids only. No tool name, arguments, message text, connector address
  or session title is included; the test decrypts the body and checks those
  strings are absent. A lock screen therefore shows the owner-chosen bot name,
  not the action.
- **Click target:** `sw.js` builds the destination with
  `new URL("/", self.location.origin)`, adds only `bot`, `session` and
  `approval` query parameters, focuses an existing same-origin window and posts
  a typed message, or opens the same-origin URL. There is no attacker-chosen URL
  and no open redirect. The app accepts only the typed message shape.
- **Delivery:** one delivery row is claimed before each send, a restart marks a
  claimed-but-unfinished send as failed rather than retrying it, and the approval
  is re-read before every attempt, so an answered, stopped or expired approval
  does not start a new send. Push is best effort and never fails the approval.

### Images in chat

`packages/cloud/src/bot/images.ts`, the `bot_images` table and route in
`packages/cloud/src/bot-do.ts` and `api/index.ts`,
`packages/web/src/components/BotImages.tsx`, and `test/images.test.ts`,
`test/broker.test.ts` and `web/test/chat-images.test.tsx`.

- **Type and size:** `show_image` accepts only PNG, JPEG, WebP and GIF by
  sniffing the bytes, rejects SVG and other data, checks that a declared data-URL
  type matches, reads the dimensions from the image itself, and caps one shown
  image at 1 MiB, four per reply and 100 MiB per bot. Ordinary screenshots and
  connector images are kept only in the run's memory until `show_image` stores
  them.
- **Who can read them:** `GET /api/bots/:botId/images/:imageId` requires the
  signed-in device cookie; the image id is a random UUID and the Bot Durable
  Object is per bot. Any signed-in owner device can read any of that bot's shown
  images, which is the single-owner model. Revoking a device stops new reads.
- **Headers:** the response uses the sniffed image type, `Cache-Control:
  private, no-store`, `X-Content-Type-Options: nosniff`, `Cross-Origin-Resource-
  Policy: same-origin` and `Content-Security-Policy: default-src 'none';
  sandbox`, with a sanitized inline filename. Even if a browser were made to treat
  the bytes as a document, it could not run script, forms or plugins.
- **Lifetime:** bytes live in the Bot Durable Object's SQLite until the session
  is deleted, the bot is deleted, or the per-bot byte budget evicts the oldest
  image bytes. Eviction keeps the metadata row so the chat can say the image is
  no longer available. There is no separate TTL, and exports list image
  captions/ids but not bytes.
- **Model context:** an image is sent to the model only when the chosen model
  supports images, and `show_image` is the gate for storing it in the chat. A
  connector can return image content to the model without it being stored until
  the model calls `show_image`; the 16 MiB connector response cap now also
  bounds that path.

### Approvals and the waiting state (#79)

`packages/cloud/src/connectors/{runtime,service,approval,api}.ts`,
`packages/cloud/src/hub/store.ts`, `packages/web/src/components/ApprovalCard.tsx`,
`packages/web/src/lib/approvals.ts`, and the connector and web approval tests.

- **Binding:** an approval is created with the exact JSON arguments the model
  supplied. The card renders that stored JSON (React text, expandable), never a
  model-written summary. Before a connector call runs, the Hub re-checks
  connector, bot, run, tool name, approval status and decision, and compares the
  stored arguments to the execution arguments with a canonical JSON comparison.
  A mismatch does not run and tells the owner to ask again.
- **Repeated answers:** `decideApproval` is a single pending-to-resolved
  transaction; two simultaneous answers produce one run (`connectors.test.ts`).
  A second answer with the same decision only tries to wake the waiting tool,
  and a parked row is forgotten before execution, so it does not run the tool
  twice. A crash after an approved call starts was also exercised locally: the
  Bot restarted and the fake connector saw exactly one call, not a replay.
- **Late answers:** fixed in this review (finding 1). The Hub now records a
  past-deadline answer as expired and leaves the policy alone.
- **Waiting state:** the web derives "waiting for your approval" from pending,
  unexpired approvals for that bot and session, after reload, reconnect and
  while another chat is open. A resolved, stopped or expired approval stops
  counting. The server remains the enforcement point for expiry.

## Accepted limits and follow-ups

- Passkey device revocation and passkey removal are separate operations, but
  the device-removal dialog now offers to do both in one transaction. Choosing
  **Remove device only** still leaves the passkeys able to sign in; the
  revoked-device gap above is the most important follow-up.
- The passkey sign-in bucket is in Worker memory, not a global lockout; a large
  distributed flood can temporarily fill the 1,000 sign-in challenge cap. The
  registration challenge cap is per device and cannot be evicted by a stranger.
- The connector address check does not resolve DNS, and push endpoints share
  that limit. A public name that resolves to a private address is not stopped by
  the literal check; the platform's outbound fetch is the boundary. This is
  unchanged from v1.
- Connector, model and push secrets use one `CONNECTOR_MASTER_KEY`; there is no
  per-connector key rotation or salt. This is appropriate for the single-owner
  self-hosted model, not multi-tenant.
- An approval is bound to the connector id, tool and arguments, not to the
  connector URL or auth generation. Changing the URL while an approval is
  pending clears the tools and policies, so the old approval cannot run against
  the new server in the normal path; a contrived sequence that re-syncs an
  identical tool name was not reproduced. A future change could cancel pending
  approvals when a connector address or auth kind changes.
- Push subscription `p256dh`/`auth` values are plaintext in Hub SQLite (above).
- The Web Push payload is encrypted, but the push service learns the endpoint
  origin and timing; notification title contains the owner-chosen bot name.
- A push that is already in flight when the owner answers may still arrive after
  the answer. The delivery row is dropped, but the network request cannot be
  recalled.

## What was not tested

- No live Cloudflare deployment, custom domain, `PUBLIC_HOST` production Worker,
  Cloudflare Access, or real `cf` deployment; only local `cf dev`.
- No real OAuth authorization server, dynamic registration, ChatGPT sign-in or
  model provider; only fake local servers and the rehearsal's fake OAuth server.
- No real remote MCP service; only fake local servers.
- No real push service or phone lock screen. The tests decrypt the push body
  locally and the rehearsal stores a fake subscription; delivery to a browser
  push service was not exercised.
- No real Face ID or Touch ID hardware; passkey ceremonies used Chrome's virtual
  authenticator. The revocation/passkey test above used a test authenticator.
- No DNS-rebinding, production packet capture or DNS-resolution check on
  Cloudflare; those remain documented limits rather than verified controls.
- No full Rust workspace test run (Rust was not changed). The rehearsal built and
  exercised the headless node.
- No load, cost or long-running storage test for images, push deliveries or
  sign-in challenge buckets.

## Relation to PR #81

#81 renames display text in the web app. This review changes only cloud/API
behaviour and adds this document and cloud tests; it does not edit web display
text or styles, so the two should not conflict.
