# tinyBot v1 security review

**18 December 2026.** Part of issue #22. This is the code-review and local-test
part of the review; the separate 7-day cost check is not included.

## Scope and method

Read the cloud Worker and Durable Objects, web app, Rust desktop node, cua host,
encrypted protocol, export and deployment scripts. Read
[`docs/decisions/v1-local-permissions.md`](../decisions/v1-local-permissions.md)
first and kept its simple v1 permission model: no per-app rules, no new
permission settings, and no new frameworks.

Everything below was checked against local copies only: unit and integration
tests in `workerd` and Rust, local fake servers, and the local `cf dev`
rehearsal. I did not deploy, sign in to Cloudflare, contact a live tinyBot
site, use real credentials, launch
the desktop app, touch the real keychain, or trigger macOS permission prompts.

Commands run on 18 December 2026 from a clean checkout with dependencies
installed offline:

- `pnpm run typecheck`, `pnpm run test` and `pnpm run build`
- `cargo test --workspace`
- `pnpm run rehearse` (the ten-step local `cf dev` + web + headless Rust node +
  headless Chrome walkthrough)
- `pnpm audit --prod --json` and `pnpm audit --json`
- `cargo audit`

## Findings

All fixes are in this pull request. Each has a regression test.

| Severity | Finding | Status |
| --- | --- | --- |
| Medium | A revoked or logged-out browser kept receiving events on an already-open WebSocket | Fixed |
| Medium | An invite created by a device remained redeemable after that device was revoked | Fixed |
| Medium | A custom model endpoint could redirect a streaming run, carrying the key and chat to another host | Fixed |
| Medium | Connector/model address checks accepted IPv4-mapped/compatible IPv6 and NAT64/6to4 private literals | Fixed |
| Medium | The desktop app accepted a plain `http://` Hub address on a real network | Fixed |

### 1. Revoked device kept its open event stream (Medium)

**How it could happen.** A browser signs in and opens
`/api/bots/:botId/events`. The Worker checks the device cookie at the WebSocket
upgrade and forwards the socket to the Bot DO. If the owner then revokes that
device (or that device logs out), the next HTTP request is refused, but the
existing event WebSocket stayed open. The revoked device could keep receiving
new chat messages, tool results, screenshots and approval events until the
socket happened to close. The event stream only stored `lastSeq`; it was not
associated with a device.

**What changed.** The Worker now attaches the authenticated device id to the
inner event request. Each event socket records that id, and the Bot DO exposes
`closeEventStreamsForDevice`. Device revoke and logout call it for every bot, so
open event sockets for the revoked device close with code 1008
(`device_revoked`). New requests are still refused by the existing cookie and
revocation check.

**Test.** `test/web-e2e.test.ts` opens an event WebSocket, revokes that device
with `DELETE /api/auth/devices/:id`, expects the socket to close with
`device_revoked`, and confirms a reconnect is `401`. Before the fix the socket
stayed open and the test timed out.

### 2. Revoked device could redeem an earlier invite (Medium)

**How it could happen.** A compromised device could call `POST /api/auth/invites`
before the owner noticed and revoked it. The invite is a ten-minute bearer
token. `consumeDeviceInvite` checked only the invite's expiry and used-at state,
not whether the device that created it was still active. After the original
device was revoked, the attacker could redeem the invite and issue themselves a
fresh valid device cookie.

**What changed.** `consumeDeviceInvite` now also requires the creating device to
exist and have `revoked_at IS NULL`; otherwise it throws
`device_invite_revoked`, which the sign-in route reports as the existing
`invalid_invite` 401.

**Test.** `test/auth.test.ts` creates an invite, revokes the creating device,
then tries to redeem the invite and expects `401` with no `Set-Cookie`. Before
the fix that redemption returned `200`.

### 3. Custom model endpoint redirects during a run (Medium)

**How it could happen.** The pre-flight `/models` probe already used
`redirect: "manual"`, but the actual chat request constructed by the custom and
ChatGPT model providers did not. A custom endpoint could answer the probe with
`200`, then answer the chat completion - or the ChatGPT token refresh - with a
`3xx` redirect. `fetch` would follow it; the custom request carries
`Authorization: Bearer <CUSTOM_API_KEY>` and the conversation. Even where a
redirect strips an auth header across origins, the conversation content would
still be sent to the new host.

**What changed.** `createModelRuntime` wraps the model fetch with a
`noRedirectFetch` helper that forces `redirect: "manual"` for every streaming
request on custom and ChatGPT connections. A redirect response now fails the
run through the existing generic model error path. `refreshChatGptSecret` also
sets `redirect: "manual"`.

**Tests.** `test/custom-endpoint.test.ts` runs a real Bot DO turn against a fake
custom endpoint that returns `307` to another host. It asserts the redirect is
never followed and no request reaches the other host. `test/connections.test.ts`
asserts the ChatGPT token refresh also sends `redirect: "manual"` and rejects a
`307`.

### 4. Address-check bypasses for IPv6 literal forms (Medium)

**How it could happen.** `validateRemoteUrl` rejected `localhost`, private IPv4
and the most common IPv6 forms, but the IPv6 check used text prefixes and only
matched a dotted IPv4-mapped suffix. WHATWG URL parsing canonicalises literals:
`https://[::ffff:127.0.0.1]/mcp` becomes `[::ffff:7f00:1]`, which did not match.
The same gap covered IPv4-compatible `::7f00:1`, NAT64
`64:ff9b::7f00:1`, 6to4 private literals, and IPv6 multicast. These addresses
are accepted by `POST /api/connectors` and the custom model connection as a
"public HTTPS address", allowing a connector token or model key to be sent to a
local/private literal if the network permits it.

**What changed.** Replaced the text matching in `connectors/address.ts` with a
small IPv6 group parser. It rejects unspecified, loopback, unique-local,
link-local, site-local, multicast, private IPv4-mapped, private
IPv4-compatible, private NAT64 and private 6to4 addresses, in both dotted and
canonical hex forms. Public IPv6 and public HTTPS addresses still pass.

**Test.** `test/address.test.ts` rejects all of those literal forms through
`validateRemoteUrl`. It fails on the old implementation for the mapped/compatible
and multicast cases.

### 5. Desktop accepted plain HTTP Hub addresses (Medium)

**How it could happen.** The desktop pairing address normaliser accepted
`http://` for any host, although the node's WebSocket connector already allows
plain `ws://` only for loopback. On a real network an owner who types an
`http://` Hub address sends the pairing code, public key and hostname in
plaintext. An on-path attacker could also tamper with the pairing response and
substitute a different `ws_url`; once paired, the node treats the server on that
socket as its Hub and executes the calls its local permissions allow. The node
does not have a separate Hub TLS identity check.

**What changed.** `normalize_hub_address` now requires `https://` except for
loopback hosts (`localhost`, `127.0.0.1`, `[::1]`), which local development uses.
Loopback HTTP still works, so the local tests and rehearsal are unchanged.

**Test.** The desktop unit test in `crates/tinybot-node/src/desktop.rs` now
accepts `http://127.0.0.1:8787`, `http://localhost:8787` and
`http://[::1]:8787`, but rejects `http://tinybot.example.com` and a LAN IPv4
HTTP address. It fails before the fix.

## What was checked, and how

### 1. Sign-in, devices, invites, Origin and route coverage

Checked by reading `src/index.ts`, `src/http/security.ts`, `src/auth/routes.ts`,
`src/auth/session.ts`, `src/auth/crypto.ts` and `src/hub/store.ts`, and by
running the auth, machine and web end-to-end suites plus the local rehearsal.

- **One-time setup code:** the Worker compares the SHA-256 hex digest with the
  configured `BOOTSTRAP_CODE_HASH` using a constant-time comparison, then claims
  it through a transaction in the Hub DO. Simultaneous claims produce one
  device (tested).
- **Invites:** random 32-byte codes hashed in SQLite, ten-minute expiry,
  single-use transaction, invite-link code is in the URL fragment so it is not
  sent in the page request or referrer. Revoked creators are now rejected too.
- **Cookies:** HMAC-signed v1 device cookie, random 32-byte token, `__Host-`
  name, `Path=/`, `HttpOnly`, `Secure`, `SameSite=Strict`, no `Domain`,
  `Cache-Control: no-store` on auth responses. Authenticate checks the signature
  and reloads the device row on every request; revoked rows are refused.
- **Logout and revoke:** revoke sets `revoked_at`, clears the cookie when
  revoking the current device, revokes on logout, and now closes that device's
  open event streams. Logout with no valid cookie is a harmless clear-cookie
  response.
- **Origin and Host:** every request, including WebSocket upgrades and static
  assets, goes through `checkHostAndOrigin`. With `PUBLIC_HOST` set, only that
  host and `https://<host>` Origin are accepted; without it only localhost
  hosts are accepted. Tests cover wrong Host, wrong Origin, and unauthenticated
  `/api` and WebSocket upgrade requests.
- **Rate limits:** sign-in endpoints are limited to 30 attempts per IP per
  minute in memory; pairing has a Hub DO counter of 10 failures per 10 minutes.
- **Every `/api` route:** the Worker authenticates all `/api/*` paths except the
  documented public `/api/auth/*` sign-in routes and `/api/machines/pair`.
  `/ws/node` is public by design and authenticates with the Ed25519 challenge.
  `/api/export` has a readable sign-in-required response, and the web app's
  download link is only reachable after sign-in. Tests exercise the Worker
  entry for protected API and WebSocket paths.

**Accepted v1 limits:** the per-IP sign-in bucket lives in Worker memory, not
in a Durable Object, so it is per isolate and not a global lockout; the
`cf-connecting-ip` header is trusted as Cloudflare sets it. The setup and invite
codes are high entropy, which is the actual guessing defence. The pairing
failure counter is global: ten wrong attempts can temporarily block pairing for
everyone for ten minutes (small denial-of-service, not a way in). Device
sessions are all equal owner sessions; any signed-in device can revoke another
device, and there are no roles. Cloudflare Access remains optional and off by
default.

### 2. Pairing and node connection

Checked by reading `src/machines/*`, `src/hub-do.ts`, `src/hub/rpc-auth.ts`,
`crates/tinybot-node/src/{pairing,identity,client,gate,dedup,proxy}.rs` and the
machine, node-core and desktop-app tests.

- **Code guessing and replay:** six-digit pairing codes are stored only as
  SHA-256 hashes, expire after ten minutes, are consumed inside the
  `pairMachine` transaction, and wrong guesses are limited to 10 per 10 minutes
  in the Hub DO. A used code returns `409` and a test rejects replay.
- **Ed25519 challenge:** the Hub accepts `hello` only for an active machine and
  matching `hub_id`, sends a fresh 32-byte nonce, and verifies
  `sig(nonce || machine_id || hub_id)` against that machine's public key. The
  node signs the same payload. Tests reject a signature from a different key.
- **Machine identity:** after authentication every inbound frame carrying `m`
  is bound to that socket's authenticated machine id; a forged `status` closes
  with `identity_mismatch`. Call results are accepted only for the socket's own
  connection and an in-flight call. A second connection for the same machine
  supersedes the old one.
- **Removed machine:** removing a machine sets `revoked`, clears its public
  key, fails in-flight calls, sends `revoked`, closes the node socket and refuses
  new `hello` connections. The node deletes its private key and credentials file
  on `revoked` and stops reconnecting. A removed node reconnecting is closed
  with `machine_not_active`. Tests cover both the live revoke and a later
  reconnect attempt.
- **One computer acting as another:** a node with another machine's id cannot
  complete the challenge without that machine's private key; a frame with
  another machine's `id` is rejected. Network tests cover wrong `m`, wrong
  direction and wrong stage.
- **Plaintext Hub address:** fixed as finding 5. `ws://` was already loopback-only
  in the WebSocket connector; now `http://` is loopback-only in the pairing
  address normaliser too. The node persists credentials with private `0600`
  permissions and prints no key material.

**Suggestions (not changed in this PR):** the Rust pairing HTTP client still
uses reqwest's default redirect behaviour; setting a no-redirect policy there
would match the cloud connector/model rule. A new pairing code currently
auto-approves the machine in `redeemPairingCode`, while design v7 §5.1 describes
a one-time PWA approval/name step; the code is high entropy and short-lived, and
the new machine still has all local permission groups off by default, so this is
left as a product-flow suggestion rather than a new approval system here. The
Hub's node WebSocket has no handshake timeout or connection cap for
unauthenticated sockets; a connection limit/timeout would reduce cost-abuse
risk. Rotating `SESSION_SIGNING_KEY` invalidates new requests; explicit
revoke/logout now closes live event sockets, but key rotation relies on the
deploy closing existing sockets - revalidating event sockets on a heartbeat
would be a larger follow-up.

### 3. Secrets: connector tokens, model keys and ChatGPT tokens

Checked by reading `src/connectors/*`, `src/models/*`, `src/api/index.ts`,
`src/export/*`, `src/bot-do.ts`, `src/hub/store.ts`, the node identity/audit
code and their tests.

- **Connector secrets:** tokens and custom header values are encrypted with
  AES-256-GCM using a key derived from `CONNECTOR_MASTER_KEY`, never returned by
  list/get/create/update/test responses (only `hasSecret`), not written to
  export, and redacted from connector error text, tool results and stored
  history. Tests cover encrypted storage, API responses, redirected/failed
  requests and echoed secrets in tool results.
- **Custom model key:** only `env.CUSTOM_API_KEY` in the Worker; it is not stored
  in Hub SQLite, not returned by the connection API, not included in exports,
  and errors are mapped to generic text. Streaming requests now refuse redirects
  (finding 3), and the `/models` probe already refused them.
- **ChatGPT tokens:** access and refresh tokens are stored as AES-GCM ciphertext,
  never returned by the API, only decrypted inside model/refresh paths; refresh
  errors carry only the HTTP status and now refuse redirects. The `accountId` is
  returned as connection metadata, not a token.
- **Logs and errors:** cloud source has no `console.*` logging; provider and
  connector failures are reduced to generic messages or redacted text; node
  logs are local `0600` JSONL audit records with content-free, allowlisted
  argument summaries (paths, command names, sizes/lengths, named non-printing
  keys or modifier chords; never file contents, typed text, printable key
  presses, agent prompts, command argument values, stdin or environment values;
  unknown tools and fields log names only). No connector/model secrets
  are injected into the node. The desktop app's stderr only prints
  startup/window errors.
- **Export:** `GET /api/export` streams a ZIP of bots, chats, memories, routines
  and machine notes only. It omits devices, invite/device hashes, connections
  and encrypted secrets, connectors, tokens and usage/admin data. File names are
  sanitized against traversal and collisions. Tests unzip an export containing
  real fixture secrets and assert none appear.
- **Connector and model URL checks:** HTTPS only, no URL credentials, no
  fragments, local/private host checks, redirects blocked in connectors and
  model requests. The IPv6 literal gap is fixed as finding 4.

**Accepted v1 limits:** `validateRemoteUrl` checks the literal hostname; it does
not resolve DNS. It does not claim to stop a public hostname that later resolves
to a private address; on Cloudflare the platform's outbound fetch is the
remaining boundary. Connector secrets are protected by one Worker secret; there
is no per-connector key rotation or key derivation salt, which is appropriate
for a single-owner self-hosted deployment but not multi-tenant. The model custom
key is one Worker-wide key. `CUSTOM_API_KEY` and connector/model requests must
not be pointed at a host the owner does not trust.

### 4. Content shown in the web app and CSP

Checked by reading `packages/web/src`, `src/components/Markdown.tsx`,
`ReplyContent.tsx`, `json-render.tsx`, `src/http/security.ts`, the setup page and
the web tests, and by rendering the app in the local rehearsal.

- **Markdown/XSS:** no `dangerouslySetInnerHTML`, `innerHTML`, `document.write`
  or `eval` in the web app or desktop UI. Raw HTML is shown as text; only
  `http:`, `https:` and `mailto:` links are turned into anchors with
  `rel="noreferrer noopener"`; images are not rendered from untrusted text.
  Tests feed script/event-handler payloads and unsafe `javascript:` links.
- **Rich replies:** presentational json-render payloads pass the shared protocol
  validator: only the fixed component catalog, bounded depth/children, no
  prototype-chain types or keys, no arbitrary state/watch/URL props, and only
  allow-listed `REPLY_ACTION` messages. Malformed payloads fall back to prose;
  the error boundary catches rendering exceptions. Tests cover prototype bombs,
  exponential DAGs, cycles and URL props.
- **Connector names, file names, tool output and messages:** all are rendered as
  React text nodes (or JSON arguments in `<pre>`), not HTML. Connector names are
  length-limited; file names in the export are sanitized. Desktop tray/settings
  UI uses `textContent` for state, bot names and audit rows.
- **CSP and headers:** every non-WebSocket response gets CSP
  `default-src 'self'`, `script-src 'self'` (or a nonce on the setup page),
  `object-src 'none'`, `base-uri 'none'`, `form-action 'self'`,
  `frame-ancestors 'none'`, plus `nosniff`, `no-referrer`, `X-Frame-Options:
  DENY` and a minimal permissions policy. Setup and invite pages use a random
  per-response script nonce and `no-store`; the setup code is only read from the
  fragment by the page script and posted once.

**Suggestions / accepted limits:** CSP `connect-src` allows `ws:` and `wss:` to
any host (needed because the event socket is chosen from the page origin) and
`style-src` allows inline styles for the React UI; I found no injection that
could use that. The setup page and app do not include third-party scripts. The
desktop Tauri window has no explicit CSP in `tauri.conf.json`; it serves local
assets only and I found no `innerHTML` usage, so adding a restrictive CSP there
is a low-value hardening follow-up.

### 5. Desktop node permissions, paths, commands and Stop

Checked by reading `crates/tinybot-node/src/**` and running the Rust workspace
tests, especially `g_node_permissions.rs`, `executors.rs`, `desktop_app.rs`,
`screen_host.rs` and `node_core.rs`; the local rehearsal also drives the
headless node through real frame/policy/executor paths.

- **`settings.toml`:** missing, unreadable, invalid TOML, unknown keys, wrong
  types, zero limits/timeouts, bad aliases, duplicate aliases, relative folder
  paths, and invalid command names all fail closed to every group off. The file
  is re-read per call and watched for status updates; a broken file is not
  overwritten by the tray without explicit confirmation. Tests cover these cases
  and mid-session tampering.
- **Folders:** paths are restricted to absolute/`~/` configuration, checked
  against canonicalised roots, reject `..` and backslashes after aliases,
  resolve symlinks and dangling symlinks before root comparison, handle
  case-insensitive on-disk names for nested read-only folders, reject writes to
  read-only roots, reject 1 MiB+ reads/writes, and reject credential roots and
  ancestors. Credential roots include `.ssh`, `.codex`, `.claude`, `.claude.json`,
  `.aws`, `.gnupg`, `.kube`, `.docker`, `.config/gh`, `.config/gcloud`,
  `.config/op`, `Library/Keychains`, `Library/Application Support/1Password`,
  `/Library/Keychains` and `/etc/ssh`. Tests include symlink escapes, dangling
  symlink writes, alias prefix sibling escapes, a symlink swapped after a
  policy check, and the home/credential roots.
- **Commands:** enabled only with a non-empty allowlist; `cmd` must be a plain
  name (no path separators, whitespace, control characters or shell
  metacharacters) matching an allowlist entry exactly; arguments are passed as
  argv unchanged except NUL rejection; `cwd` must be an existing directory
  inside a read-write folder; the child is spawned directly without a shell;
  stdout/stderr are bounded and timeout/cancel kill the process tree. Tests
  cover metacharacters as arguments, non-allowlisted names, tampered allowlists,
  NUL arguments, traversal and grandchild kill on timeout/cancel.
- **Local agents:** each CLI has its own switch, `cwd` must be a read-write
  folder, the task is passed only on stdin, NUL is rejected, the fixed argument
  templates are used (no task text in argv), the process tree is killed on
  timeout/cancel, and missing/unauthenticated CLIs produce short messages
  without triggering login.
- **Working directory and environment:** native commands/agents inherit the
  user's environment so Codex/Claude can find their own login state, as v7
  §5.3 requires; tinyBot injects no Hub, connector or model secrets into the
  node. The cua daemon and MCP proxy are spawned with a cleared environment and
  only the allowlisted base variables plus `CUA_DRIVER_EMBEDDED=1`,
  host bundle id, host pid, `standard` permission mode,
  `CUA_DRIVER_DISABLE_SCREENCAPTURE=1`, `DO_NOT_TRACK=1`,
  `CUA_DRIVER_RS_TELEMETRY_ENABLED=0`, `CUA_TELEMETRY* =0` and
  `CUA_DRIVER_RS_UPDATE_CHECK=0`. The fake-driver integration test asserts those
  values reach both daemon and proxy.
- **Screen/cua:** the four update/install/config tools (`check_for_update`,
  `install_ffmpeg`, `install_extension`, `set_config`) are filtered from the
  snapshot and rejected by the policy engine. Screen tools are all off until
  the local switch is on. The host starts the daemon only when screen is on and
  not paused, checks embedded metadata, pinned version, parent pid, socket
  directory mode `0700`, socket mode `0600` and host attribution, and downsamples
  screenshots to 1600 px / 1 MiB before sending. Tests cover tool filtering,
  startup/restart/crash limits, cancel, stop and screenshot limits. I verified
  the telemetry environment flags as received by the local fake driver; I did
  not run a live upstream packet capture against a real cua-driver binary in
  this review.
- **Stop and pause:** tray Stop pauses, cancels in-flight calls, kills running
  command/agent process trees and kills the current cua generation; pause state
  is persisted so an app restart stays paused, and only the local Resume clears
  it. In-flight calls stopped during execution are reported as `cancelled`
  (audit `stopped`) and the bot is told they may have partly finished and to
  check before repeating; calls refused before start are `paused` (audit
  `paused`, “was not run”). Tests verify running command, agent, file, screen
  calls all stop promptly and are distinct from paused refusals, including when
  the pause file cannot be saved, and that revocation stops the node and driver
  even if the snapshot clears the paired flag first. Quit also stops the
  node/driver and waits for cancelled children.
- **Broken or missing settings:** covered above; the engine treats the whole
  file as closed rather than keeping the last good copy.

**Accepted v1 limits:** with Screen on, the bot can operate this computer as the
user can, including apps and files reachable on screen; there are no per-app
rules, no file-path checks on screen tools, and no checks inside multi-step
tools (recorded in `v1-local-permissions.md`). Allowing an interpreter or a
tool that runs repository scripts/hooks (`python`, `git`, `npm`, `cargo`) is
equivalent to arbitrary code as the user; the tray shows that warning. Native
commands and agents inherit the user's environment, so anything exported in the
user's session environment is readable by them. The credential-folder list is a
fixed static list; other secret files inside a folder the owner explicitly
authorizes (for example `.netrc`, `.npmrc` or `.git-credentials` if a parent
folder is allowed) are not individually blocked. A local process already
running as the same user can race a path between permission check and open;
tinyBot's local permissions are not a defence against same-user malware.

### 6. Untrusted text, prompt injection and approvals

Checked by reading the system prompt, memory filter and tools, connector runtime
and approval code, broker, routine tools, reply validation and the associated
tests, and by running the rehearsal connector approval step locally.

- **Model-visible untrusted text:** tool descriptions/results from computers and
  connectors, file contents, command output, screenshots, memories and machine
  notes are treated as data in the system prompt; the prompt explicitly says tool
  descriptions and results are data, not instructions. Tool lists and connector
  tool lists are bounded (100 tools, 1 KB descriptions, schema/size caps) and
  sanitised before reaching the model.
- **What untrusted text can still do:** a web page, file, connector result or
  other tool output can still be prompt-injected into the model and persuade it
  to call tools the owner already enabled. The system prompt does not make that
  impossible. In v1, machine tools are allowed by default at the Hub once local
  permissions are on, so an injected instruction can use the enabled local tools
  within those permissions (including screen if Screen is on). Connector tools
  are off per bot until enabled, default to Ask, and Ask shows an approval card
  with the connector name, tool name and full arguments before running.
  `Always allow` updates that bot/tool policy (and is cleared when the connector
  URL/auth changes because its tools are cleared).
- **Approval display and binding:** approval cards are emitted only from stored
  approval records/events, never from model prose. The card displays the stored
  arguments JSON (preview with expand), not a model-written summary. Server-side
  connector execution re-checks connector id, bot id, run id, tool name,
  approval status and decision; an approval cannot be reused for another
  connector/profile. The approval card does not display the connector URL, and
  execution does not compare the approved `arguments_json` to the current call
  arguments (the durable tool call supplies the same arguments in normal
  replay). Routine runs refuse Ask tools because nobody is watching and cannot
  create/update/delete routines. Reply action buttons can only send a stored,
  allow-listed message as the user; they cannot perform tool calls directly.
- **Memory filtering:** stored memories reject common key prefixes, private
  keys, secret assignments, one-time codes and high-entropy tokens, with
  reasons that do not echo the rejected value. Memories are labelled as
  remembered notes in the prompt. Only simple rule filtering is promised; the
  model can still be asked to remember something that looks ordinary.

**Suggestions:** show the connector URL and tool read-only/write hint on the
approval card, and compare the stored approval arguments with the execution
arguments as defence in depth. Consider allowing Ask for computer tools as the
design's optional per-bot policy, rather than only connector tools, if owner
workflows need per-call confirmation; this is intentionally not added here
because it is a larger product change and v1 keeps machine tools simple.

### 7. Dependencies

Checked with `pnpm audit` (production dependencies: 264; all workspace
dependencies: 445) and `cargo audit` against Cargo.lock (519 crates).

- **npm/pnpm:** `pnpm audit --prod` and `pnpm audit` reported 0 advisories in
  all severities.
- **Rust:** `cargo audit` reported one vulnerability,
  `RUSTSEC-2026-0620` in transitive `curve25519-dalek` 4.1.3 (via
  `ed25519-dalek` 2.2.0). The advisory is specifically the AVX-512 backend;
  for 4.0.0-4.1.3 it requires a nightly compiler and an x86_64 CPU with
  `avx512ifma`/`avx512vl`. tinyBot's CI and documented build use the stable Rust
  toolchain, so the affected backend is not compiled in. Upgrade to
  `curve25519-dalek` >=5.1.0 / a compatible `ed25519-dalek` when available.
  `cargo audit` also printed unmaintained-package warnings for `zbus_names`,
  `zvariant` and `zvariant_derive` (Linux keyring dependencies) with no fixed
  upgrade; they had no security advisory.

**Suggested follow-up:** add `cargo audit` and `pnpm audit` to CI (with an
explicit ignore entry and rationale for RUSTSEC-2026-0620 until the dalek
upgrade), and re-check the Linux keyring alternatives when upstream releases a
replacement.

## Addendum, 19 December 2026: passkey sign-in

This addendum reviews the WebAuthn passkey addition. Everything was checked
locally on 19 December 2026 with the commands in the v1 review plus
`pnpm run rehearse` (including Chrome's virtual authenticator). No live
deployment, real Cloudflare account or physical Face ID/Touch ID sensor was
used.

**Library.** Server verification uses `@simplewebauthn/server` **14.2.1**
(MIT), pinned exactly in `packages/cloud/package.json`. The browser helpers use
`@simplewebauthn/browser` **14.2.0** (MIT), also pinned. The project does not
implement CBOR, COSE or attestation parsing itself. Third-party notices are
regenerated from the lockfile.

- **Relying party:** `rpID` and the expected origin come from `PUBLIC_HOST`
  (`rpID` is its hostname, origin is `https://<host>`). Request headers never
  choose them in production. With no `PUBLIC_HOST`, local development derives
  them from the request only after the existing loopback-only Host check, so
  `localhost` can use passkeys and a real hostname cannot.
- **Challenges:** 32-byte random values generated by the library; stored in Hub
  SQLite with a purpose (`register` or `signin`), an expiry of at most five
  minutes, and the signed-in device id for registration. Consumption deletes the
  row and checks purpose, device and expiry in one transaction, so a challenge
  is single-use even when verification fails or the caller sends the wrong
  purpose. Sign-in and registration are capped separately: 1,000 outstanding
  sign-in challenges, and 5 registration challenges per signed-in device. A
  public sign-in request only evicts the oldest sign-in challenge, so a stranger
  polling sign-in options cannot remove the owner's pending registration or
  sign-in ceremony.
- **Ceremony:** user verification is `required` on registration and sign-in;
  registration requires a discoverable credential (`residentKey: required`) and
  sends `excludeCredentials`; attestation is requested as `none`. A response
  that still carries self-attestation is verified by the library and accepted,
  because attestation is not used for trust. Sign-in offers no
  `allowCredentials`, so the browser uses discoverable credentials.
- **Counter:** the library's spec check is used. A credential stored at counter
  0 accepts a synced passkey that reports 0 again; a lower non-zero counter is
  rejected. Tests cover both cases.
- **Signed-out exposure:** `GET /api/auth/passkey/available` returns only a
  boolean. Sign-in options return no credential IDs and no count. Unknown
  credential, bad signature, wrong origin/rpID/challenge and missing user
  verification all return the same `401 {"error":"invalid_passkey"}` without a
  cookie. A cancelled or timed-out browser prompt (`NotAllowedError`, which the
  pinned browser library passes through with
  `ERROR_PASSTHROUGH_SEE_CAUSE_PROPERTY`) gets a clear cancelled/timeout message
  in both ceremonies.
- **Signed-in boundaries:** registering, listing and removing passkeys require a
  valid device cookie. Sign-in options and verification use the existing
  per-IP sign-in rate limit and the Worker-wide Host/Origin checks. Register and
  remove are not rate limited, because they already need the owner's cookie.
- **Storage and leakage:** the `passkeys` table stores the credential ID, COSE
  public key, owning device, name, counter, transports and timestamps. No
  private key or secret is stored. Passkey API responses omit credential IDs
  and public keys. There is no passkey logging; no event carries passkey data;
  the data export still omits device data and therefore passkeys. The device
  label shown after passkey sign-in comes from a short, display-only user-agent
  description ("Safari on iPhone", "Chrome on Mac", or "Passkey browser"); the
  server cleans it and never uses it for authentication. CSP is unchanged.
- **Removal:** deleting a passkey only deletes that row. Device cookies, event
  streams and paired computers are untouched. Deleting a device still revokes
  its cookie and closes its open event streams through the existing code path.
- **Migration:** additive Hub schema version 8 creates `passkeys` and
  `webauthn_challenges`; no existing table changes. Existing setup-link and
  invite tests are unchanged and pass.

**Tests.** `test/passkeys.test.ts` generates real attestation and assertion
responses with WebCrypto (including DER-wrapped ECDSA signatures) and covers
registration, sign-in, wrong origin, wrong rpID, wrong challenge, wrong purpose,
expired challenge, replayed response and counter, missing user verification,
unknown credential, bad signature, removed credential, unsigned
register/list/remove, the sign-in rate limit, challenge capping, and a Hub DO
restart. A flood of 100 public sign-in option requests from other IPs does not
remove a pending owner sign-in or registration challenge; separate cap tests
cover the 1,000 sign-in and 5-per-device registration limits. The browser tests
also pass a real `NotAllowedError` from `navigator.credentials` through the
pinned library and check the cancelled/timeout message, and check the
availability-failure Retry state. The local rehearsal adds a passkey in
**Settings → Devices**, signs
out, signs in with Chrome's virtual authenticator, checks the new device row and
cookie, and checks the unsupported-browser explanation. **Real Face ID and Touch
ID hardware was not tested.**

**Accepted limits:** the per-IP bucket is in Worker memory as before. A large
distributed flood could still fill the 1,000 sign-in challenge cap and evict an
older sign-in challenge, but it cannot evict a registration challenge; the
owner can start sign-in again. The `userID` is the fixed single-owner
identifier `tinybot-owner`; this is not an account system. Changing the hostname
invalidates existing passkeys because WebAuthn binds them to the RP ID; the
setup link remains the recovery path. Removing a passkey cannot selectively
revoke a device that already used it, so the UI says plainly that device
sign-in stays valid.

## What was not checked here

- No live Cloudflare deployment, custom domain, `PUBLIC_HOST` production Worker,
  Cloudflare Access, or real `cf` deployment; only local `cf dev` via the
  rehearsal.
- No real model providers, real ChatGPT sign-in, real AI Gateway or unified
  billing; only fake scripted model endpoints and test hooks.
- No real remote MCP connector or OAuth provider; only fake local MCP servers.
- No real cua-driver screen control, macOS Accessibility/Screen Recording
  prompts, tray app launch, real keychain, login item or real Codex/Claude
  runs.
- No real phone browser; the rehearsal uses headless Chrome and a phone-size
  viewport.
- No real Face ID or Touch ID hardware; passkey ceremonies used Chrome's
  virtual authenticator.
- No production network packet capture or DNS-rebinding test against Cloudflare;
  DNS-resolution behaviour is therefore documented as an accepted v1 limit
  rather than a verified control.
