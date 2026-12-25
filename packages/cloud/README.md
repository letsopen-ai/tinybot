# @tinybots/cloud

Cloudflare Worker, Hub Durable Object, and one Bot Durable Object per bot.
Design references: v7 §§3, 8, 9.3 and the 16 December addendum.

## Auth boundary

`src/index.ts` (owned by the Worker/auth task) authenticates a device and only
then calls:

```ts
handleApi(request, env, ctx, { deviceId }): Promise<Response>
```

from `src/api/index.ts`. `handleApi` owns every path under `/api/` except
`/api/auth/*`. `src/index.ts` authenticates first, calls `handleApi`, and runs
the result through `withSecurityHeaders`; WebSocket upgrade responses pass
through untouched. Every Hub access uses `getHub(env)` from
`src/auth/session.ts`, so auth and bots share the `"hub"` instance. A Bot DO is
`env.BOT.idFromName(botId)`.

Optional secrets and variables in `Env`: `SESSION_SIGNING_KEY`,
`CONNECTOR_MASTER_KEY`, `CUSTOM_API_KEY`, `BOOTSTRAP_CODE_HASH`, `PUBLIC_HOST`,
and optionally `AI_GATEWAY_ID` (plain text default Gateway ID), plus
`CLOUDFLARE_ACCOUNT_ID` (text variable) and `CLOUDFLARE_API_TOKEN` (secret). The
Cloudflare credentials are optional and used only by the gateway-name listing
call to `api.cloudflare.com`; AI Gateway models use the Worker AI binding (`AI`)
plus the public catalog and never require the API token. Never log or return
secrets, including the API token. The deploy config adds `CLOUDFLARE_ACCOUNT_ID`
and `AI_GATEWAY_ID` only when set in the deploy environment;
`CLOUDFLARE_API_TOKEN` is never required for deploy. Effective Gateway ID
precedence is explicit connection `gatewayId`, then `AI_GATEWAY_ID`, then
`default`.

Sign-in has three entries and one owner, never accounts, usernames or emails:
the one-time setup link, a ten-minute device invite, and WebAuthn passkeys
(screen lock, passkey manager or a security key). All three end in the same device row and
signed `__Host-` cookie. Passkey `rpID` and the expected origin come from
`PUBLIC_HOST`; only local development without it uses a loopback request host.

## HTTP API

All bodies are JSON. Errors are `{ "error": { "code", "message" } }`.

| Method and path | Purpose |
| --- | --- |
| `GET /api/auth/passkey/available` | `{ "available": boolean }`; no credential IDs or count |
| `POST /api/auth/passkey/signin/options` | Create a single-use sign-in challenge and discovery options |
| `POST /api/auth/passkey/signin/verify` | Verify an assertion and issue a normal device cookie |
| `POST /api/auth/passkey-reset` | Spend the code from `deploy --reset-passkeys` (`{ code, label }`): removes every passkey and sign-in, then signs in this device. `401 invalid_reset_code` when wrong, used or expired. Rate limited |
| `GET /api/auth/passkeys` | Passkey names and times, this device's passkey `step`, its approval window setting and the windows still open, and undismissed `notices` (signed in) |
| `POST /api/auth/passkeys/register/options` | Create a device-bound registration challenge (signed in) |
| `POST /api/auth/passkeys/register/verify` | Verify attestation. `201` stores the very first passkey or a setup-link recovery; `202 { confirm }` means an existing passkey must answer that challenge first |
| `POST /api/auth/passkey-changes/options` | Challenge for one exact `{ change }`: `check`, `approval-window`, `remove`, `sign-out` or `undo` |
| `POST /api/auth/passkey-notices/:id/dismiss` | Hide a passkey notice on this device. Needs no passkey |
| `POST /api/auth/passkey-changes` | Apply `{ change, response }`; also finishes `{ kind: "add" }`. Refused without a fresh passkey check |
| `DELETE /api/auth/passkeys/:id` | Remove one passkey (`{ response }`) without signing out devices. The last one cannot be removed |
| `POST /api/auth/approval-delegations/options` | Challenge for a temporary approval key (`{ publicKey, windowMinutes }`) |
| `POST /api/auth/approval-delegations` | Accept that key for 5 or 15 minutes after a passkey check |
| `GET /api/bots` | List bots |
| `POST /api/bots` | Create a bot (`name`, optional `themeColor`, `modelConnectionId`, `modelId`, `autoMemory`) |
| `GET /api/bots/:botId` | One bot, including `activeRuns` (one per running chat) |
| `PATCH /api/bots/:botId` | Update name, theme, model connection/model, auto-memory, `pinnedMachineId` |
| `GET /api/bots/:botId/sessions` | Sessions in last-opened order |
| `POST /api/bots/:botId/sessions` | Create a session (`title`); `"New chat"` takes a short title from its first message |
| `GET /api/bots/:botId/sessions/:sessionId/messages` | History, this chat's active run, and `lastSeq` for reconnect |
| `POST /api/bots/:botId/sessions/:sessionId/messages` | Send `{ "text", "clientId"?, "timeZone"? }`; `202` accepted, `409` refused with a structured `blocked` result. A repeated `clientId` returns the original result |
| `POST /api/bots/:botId/sessions/:sessionId/stop` | Stop this chat's active run |
| `POST /api/bots/:botId/sessions/:sessionId/pause` | Pause this chat's run between steps |
| `POST /api/bots/:botId/sessions/:sessionId/resume` | Resume this chat's paused run |
| `PATCH /api/bots/:botId/sessions/:sessionId` | Rename a session |
| `DELETE /api/bots/:botId/sessions/:sessionId` | Delete a session; `409 session_busy` while it has an active run |
| `POST /api/bots/:botId/sessions/:sessionId/messages/:messageId/click` | Click `{ "elementId" }` in a stored, validated reply; it becomes a user message |
| `GET /api/bots/:botId/memories` | Bot and global active memories (`{ memories }`) |
| `POST /api/bots/:botId/memories` | Create a memory (`text`, `kind`, `scope`); filtered and deduplicated |
| `PATCH /api/memories/:id` | Edit memory text; goes through the same secret filter |
| `DELETE /api/memories/:id` | Soft-delete a memory; restore is available for 30 days |
| `POST /api/memories/:id/restore` | Restore a soft-deleted memory |
| `GET /api/routines` | List all routines, or one bot's with `?botId=` |
| `GET /api/bots/:botId/routines` | List one bot's routines |
| `POST /api/bots/:botId/routines` | Create a routine (`name`, `schedule`, `prompt`, optional `timeZone`); `201` |
| `GET /api/routines/:routineId` | Read one routine |
| `PATCH /api/routines/:routineId` | Update name, schedule, prompt, time zone, or `enabled` |
| `DELETE /api/routines/:routineId` | Delete a routine |
| `POST /api/routines/:routineId/pause` | Pause a routine and clear its next run |
| `POST /api/routines/:routineId/resume` | Resume a routine and compute its next run |
| `POST /api/routines/:routineId/run` | Run a routine now (`202`, or `409` when the bot is busy) |
| `GET /api/bots/:botId/model` | The bot's selected connection and status (no secrets) |
| `GET /api/model/connections` | The five model connections, their status (never secrets), and `capabilities.ai_gateway` (`available`, optional notice when the Worker AI binding is missing, and `defaultGatewayId`) |
| `PUT /api/model/connections/:id` | Configure `ai_gateway`, `chatgpt_legacy`, `custom_openai`, `opencode_go`, or `openrouter`; an empty `gatewayId` saves as `AI_GATEWAY_ID` or `default` |
| `GET /api/model/connections/opencode_go/models` | Live OpenCode Go chat model catalog (includes `free` labels; `502` on failure, no bundled list) |
| `GET /api/model/connections/openrouter/models` | Live OpenRouter chat model catalog (`502` on failure, no bundled list) |
| `GET /api/model/connections/ai_gateway/gateways` | Optional live Cloudflare AI Gateway name list using `CLOUDFLARE_ACCOUNT_ID` and `CLOUDFLARE_API_TOKEN`; `400 cloudflare_api_not_configured` without them (non-blocking), token never returned |
| `GET /api/model/connections/ai_gateway/models` | Live Workers AI model list from the `AI` binding (`env.AI.models()`, paginated) + public Cloudflare model catalog; `400 ai_binding_not_configured` without the binding, `502` with Retry on failure, no bundled list, no API token needed |
| `POST /api/model/connections/chatgpt_legacy/refresh` | Refresh an encrypted ChatGPT token |
| `POST /api/model/connections/chatgpt_legacy/device/start` | Start ChatGPT device-code sign-in; returns `{ status: "pending", userCode, verificationUri, expiresAt, intervalSeconds }` (never the device code or tokens) |
| `GET /api/model/connections/chatgpt_legacy/device/status` | Poll device sign-in state: `pending`, `connected` (with the normal connection descriptor), `expired`, `failed`, or `not_started` |
| `POST /api/model/connections/chatgpt_legacy/device/cancel` | Cancel the pending device sign-in and clear its stored provider code |
| `DELETE /api/model/connections/:id` | Disconnect and clear the stored secret |

A refused send keeps the draft and starts no run, memory write, or tool call.
`blocked.reason` is one of `no_connection`, `gateway_missing`,
`gateway_unreachable`, `gateway_rejected`, `chatgpt_missing`,
`chatgpt_expired`, `custom_missing_settings`, `custom_missing_key`,
`opencode_go_missing_key`, `openrouter_missing_key`, `endpoint_unreachable`,
`key_rejected`, `bot_busy`, or `too_many_runs`. A busy chat (`bot_busy`)
includes the active run and its source session; other chats of the same bot can
still send, up to the per-bot cap of 3 concurrent runs. A fourth chat gets
`too_many_runs` with its own blocked result and draft, not `bot_busy`.

### Model connections

The five connections are built and checked independently. There is no
automatic fallback.

1. **Cloudflare AI Gateway** — `gatewayId` and `modelId`, including `@cf/...`
   IDs, through the `AI` binding and `env.AI.run`. An empty/unset Gateway ID
   resolves with precedence explicit connection `gatewayId` > `AI_GATEWAY_ID` >
   `default` in checks, saves, and runtime creation; stored custom Gateway IDs
   are preserved. When the binding exists, the model picker
   auto-loads the Workers AI models available to the account through
   `env.AI.models()` plus the live public Cloudflare model catalog without any
   Cloudflare API token. Optionally, `CLOUDFLARE_ACCOUNT_ID` and
   `CLOUDFLARE_API_TOKEN` enable live gateway-name listing only. Without the
   binding the connection reports `ai_binding_not_configured` and the web app
   disables it with a notice.
2. **Custom OpenAI-compatible API** — HTTPS `baseUrl`, `modelId`, and the
   Worker secret `CUSTOM_API_KEY`. Keys are never stored in Hub SQLite.
3. **OpenCode Go** — OpenAI-compatible `POST https://opencode.ai/inference/go/openai/v1/chat/completions` with the stored encrypted API key, `x-opencode-session`, and the tinybots User-Agent. New connections default to the recommended DeepSeek V4.1 Flash 1214 model when it is present live; the live catalog marks free chat models with a `free` flag.
4. **OpenRouter** — OpenAI-compatible `POST https://openrouter.ai/api/v1/chat/completions` with the stored encrypted API key, attribution headers, and a live searchable catalog. New connections default to the recommended DeepSeek V4.1 Flash 1214 model when it is present live.
5. **ChatGPT (device-code sign-in)** — the web UI starts the same OAuth
   device-code channel Codex CLI uses (`codex login --device-auth`):
   `https://auth.openai.com/api/accounts/deviceauth/usercode` and
   `/deviceauth/token`, with token exchange at
   `https://auth.openai.com/oauth/token` and redirect URI
   `https://auth.openai.com/deviceauth/callback`. The public Codex client
   metadata lives at `https://chatgpt.com/oauth/codex/client.json`; the
   usercode endpoint currently requires the Codex app client ID
   `app_EMoamEEZ73f0CkXaXp7hrann`. The Hub persists one pending login in
   `chatgpt_device_login` (generation, user code, interval, expiry, status)
   and polls from the Hub Durable Object alarm, honoring `interval` and
   `slow_down` and stopping on expiry, completion, failure, or cancellation.
   Starting a new login replaces the old one. On authorization the Worker
   exchanges the returned code, parses `account_id` and expiry from the token
   response/JWT claims when needed, encrypts the `ChatGptSecret` with
   `CONNECTOR_MASTER_KEY`, and stores it through the existing
   `chatgpt_legacy` connection path. Tokens, device codes, and provider error
   bodies never reach the browser or logs; refresh remains
   `POST /api/model/connections/chatgpt_legacy/refresh` and an explicit
   `expired` state still requires reconnecting. The raw-token
   `PUT /api/model/connections/chatgpt_legacy` remains only as a legacy
   fallback and is no longer exposed by the web UI; the web screen shows a
   one-time code, a link to the verification page, waiting/connected/expired/
   failed states, and a retry button.

## Remote connectors and approvals

Remote HTTP MCP connectors live in Hub SQLite (`connectors`, `connector_tools`,
`bot_connectors`, `bot_connector_tools`, and `connector_oauth_states`). A
connector has a name, a public HTTPS address, and optionally one access token,
one custom header, or the service's own browser sign-in. Secrets, access
tokens, refresh tokens, client secrets and PKCE verifiers are encrypted with
`CONNECTOR_MASTER_KEY`, never returned or logged. Address checks reuse the
custom OpenAI rules: HTTPS only, no credentials in the URL, no private or local
addresses, and redirects to another host are not followed.

Sign-in follows the current MCP authorization specification: the 401
`WWW-Authenticate` challenge and protected-resource metadata (with well-known
fallbacks), OAuth/OpenID authorization-server metadata, Client ID Metadata
Documents first and Dynamic Client Registration as the fallback, authorization
code with PKCE S256, the `resource` parameter on both requests, exact issuer
checks, least scope from the challenge, refresh with rotation (one shared
refresh per connector, no scope on refresh), registration reuse only while the
issuer and redirect address are unchanged, generation-bound token writes that
are discarded if the owner signs out or edits the connector meanwhile, and
best-effort revocation. A tool that needs more scope keeps the other tools
working and only offers sign-in for that tool. The public client metadata
document is served at `/oauth/client-metadata.json`; the same-tab callback is
`/oauth/callback`. The callback uses a short-lived single-use state and a
separate Lax binding cookie, never the Strict device cookie.

- `GET /api/connectors`, `POST /api/connectors` — list or add
  (`name`, `url`, `authKind: none|token|header`, `token`, or
  `headerName` + `headerValue`).
- `GET|PATCH|DELETE /api/connectors/:id` — inspect, edit, or remove.
- `POST /api/connectors/:id/test` — connect, page through `tools/list`, and
  store at most 100 tools with descriptions truncated to 1 KB. A 401 with
  usable discovery turns the connector into a sign-in connector.
- `POST /api/connectors/:id/sign-in` — start the same-tab sign-in; returns
  `{ "authorizationUrl": "..." }`.
- `POST /api/connectors/:id/sign-out` — revoke (best effort), delete the stored
  tokens and pending sign-in states, and keep the registration for a clean
  retry.
- `PUT /api/connectors/:id/bots/:botId` — switch the connector on or off for
  one bot (`{ "enabled": true }`). Connectors start off.
- `PUT /api/connectors/:id/bots/:botId/tools/:tool` — set `Off`, `Ask`, or
  `Allow` (`{ "policy": "off"|"ask"|"allow" }`); every tool defaults to `Ask`,
  including read-only tools.
- `GET /api/bots/:botId/approvals` and
  `POST /api/bots/:botId/approvals/:approvalId` — list or decide
  (`{ "decision": "allow_once"|"always_allow"|"deny", "proof" }`). Always allow
  updates that bot's tool policy to `Allow`. Allowing needs a `proof`; denying
  does not. `POST …/:approvalId/challenge` (`{ decision, argumentsDigest }`)
  starts a proof for that one approval.

## Passkeys

Passkeys live in the additive Hub schema v8 (`passkeys`,
`webauthn_challenges`). Only the credential ID, COSE public key, owning device,
name, counter, transports and timestamps are stored. Challenges are random,
purpose-bound (`register` or `signin`), at most five minutes old, bound to the
signed-in device for registration, and deleted in the same transaction that
validates them, so they are single-use even on failure. Sign-in and registration
are capped separately: 1,000 outstanding sign-in challenges, and 5 registration
challenges per signed-in device. Public sign-in requests evict only older
sign-in challenges, never a registration challenge. Server verification uses
the pinned `@simplewebauthn/server` 14.2.1 (MIT); registration requires
discoverable credentials and user verification, requests attestation `none`
(but accepts a verified self-attestation response) and sends
`excludeCredentials`; sign-in requires user verification and has no credential
allow-list. A stored counter of 0 accepts synced passkeys that report 0 again.
Unknown credentials and bad signatures return the same generic error. Removing a
passkey does not revoke devices or close their event streams; removing a device
still does.

Schema v24 makes passkeys the proof behind approvals. `HubStore.decideApproval`
is the only way to allow, and `HubStore.applyPasskeyChange` the only way to
change passkeys, a device's approval window, or another device's sign-in once
one exists. `HubStore.signOutThisDevice` is the only free sign-out. Add a new
signed-in passkey route to `PASSKEY_ROUTES`; `test/passkey-guard.test.ts` walks
that table. Schema v25 records every passkey change in `passkey_events`, which
each device sees until it dismisses it, and moves removed passkeys to
`removed_passkeys` for a seven-day Undo. It also records which device invited
which (`devices.invited_by_device_id`). `HubStore.resetPasskeys` is the only way
round the guard; it needs the code whose hash and expiry are in the
`PASSKEY_RESET_CODE` secret, and `/reset-passkeys` is its page. The protocol and its limits are in
[docs/decisions/passkey-approvals.md](../../docs/decisions/passkey-approvals.md).

The Hub's Streamable HTTP MCP client handles JSON and event-stream responses,
cursor paging, `mcp-session-id`, reinitializing an expired session once, a 60 s
deadline, and `notifications/cancelled`. Bot DO tools call connectors through
the Hub, truncate text at 64 KB, keep result images like computer tools, and
report a plain error (continuing the run) when a connector cannot be reached.
Ask tools park until the owner decides or 24 hours pass; Stop cancels pending
approvals; routine runs (`origin: "routine"`) refuse Ask tools at once. A
restart while waiting keeps the approval and never runs the tool twice.
Approval cards in the web app come only from `approval.requested` and
`approval.resolved` Bot events and persisted history, never from model prose.
Optional per-bot Ask for computer tools is not included in this change;
computer tools keep their existing default Allow.

## Event stream

The web app keeps one persistent `GET /api/events` WebSocket for the whole app,
terminated at `HubDO`. After opening, the client sends
`{ "type": "sync", "cursors": { [botId]: lastSeq } }`. The Hub replies with an
`app.state` frame containing the authoritative bot list and computer list once,
then replays every bot from its own cursor, then sends `{ "type": "ready" }` and
streams live events. Events carry no extra envelope: Bot events use the same
shape as before (`botId` + per-bot monotonic `seq`); app events (`app.state`,
`machine.status`, `machines.changed`, `bot.created`, `bot.deleted`) carry no bot
id or sequence. The heartbeat `{"t":"ping"}` matches the Durable Object
hibernation auto-response (`{"t":"pong"}`) so idle connections do not wake the
Hub.

Bot DOs push persisted events to the Hub with RPC batches from a durable
outbox (`hub_forward_seq`) while watched; no outgoing WebSocket is held. The Hub
buffers live pushes per bot while that bot's catch-up is in flight, then
delivers in sequence order, so there is no replay/live gap. A slow or failing
bot's catch-up is bounded and isolated and retried with bounded backoff while
the socket stays open (buffering live events and trimming the buffer through a
catch-up, not silent loss); the Bot outbox recovers persisted rows after its
cursor and retries after failure without needing a new event. The client
requires `ready` within a deadline even while heartbeat pongs keep arriving,
and a Hub instance waking with an unsynced app socket closes it so the client
reconnects. The
Hub's `app.state` is resent after every reconnect, and `machine.status` is sent
once per connection (not fanned out through every Bot DO). Bots created while a
connection is open start forwarding immediately; deleted bots stop and emit
`bot.deleted`. Device revocation closes both the Hub stream and legacy streams
by attachment device id.

The legacy `GET /api/bots/:botId/events?after=<lastSeq>` endpoint on each Bot DO
is **deprecated** and kept temporarily for already-open tabs and older clients
during rollout; remove it once clients have upgraded. It still replays events
after `after`, streams new ones and returns `{ "events": [...] }` without an
upgrade header, but it no longer receives `machine.status` (there is no per-bot
fan-out). Shared types live in `packages/protocol/src/api.ts` so the web app can
import them without Worker code.

Bot event types: `session.message`, `run.started`, `run.delta`, `run.tool`,
`run.paused`, `run.resumed`, `run.finished`, `run.blocked`,
`connection.status`, `memory.changed`, `routine.changed`, and `routine.fired`.
History returns the same memory receipts in `memoryReceipts`. Frequent deltas
are combined, a run's delta rows are removed once its final message is stored,
and opening a stream flushes what is buffered so a reconnect still sees the text
so far. A failed or stopped run stores a short `outcome` on the user message
instead of inventing assistant prose.

## Bot DO loop

Each bot DO hosts the TypeScript Pi harness (`agents@0.37.1` +
`@earendil-works/pi-durable@1.10.0`, the versions proven in `spikes/g-pi-deepseek`).
Each Hub session maps to one Pi conversation, so transcripts are isolated.
Pi owns run recovery: a resumed run does not repeat a completed tool call, and
a parked tool resumes after eviction through the DO alarm.

Each chat has at most one active run, and a bot runs at most 3 chats at once
by default; a further chat gets a per-chat `too_many_runs` refusal. Chats of the
same bot run in parallel against separate Pi conversations, so chat B stays
idle and can start its own run while chat A is working; run status, streaming,
stop, pause and resume are scoped to one chat. Each run installs its own
broker/connector Pi extension and uses its own usage document, run token, abort
control and delta buffer. Parked tool calls are keyed by `(run_id, call_id)` so
two chats using the same model tool-call id never clear each other's wait.
Bot settings and memories remain shared: memory writes go through the Hub's
transactional save/replace path, and memory receipts are written back to the
chat whose run made the change. The Hub checks the daily hard stop against
committed usage plus atomic in-flight run reservations, so parallel chats
cannot both pass the same remaining budget: admission reserves an estimate of
the remaining budget, ceiling checks only raise the hold to the observed usage
(max of estimate and actual), and recordUsage settles it on finish/stop/error
(if the usage save fails the hold stays until the startup sweep retries).
Terminal or crashed runs prune their parked tool and connector-approval rows
and release reservations only once usage is settled (or no run row exists).
A transient Hub approval read keeps parked rows for up to six backoff retries
and leaves them for the next startup if the Hub stays unavailable.
Scheduled routine starts still wait until no chat is running. The registry is
typed and
ships `current_time`, `memory_save` and `memory_forget` (the memory tools are
hidden when a bot's automatic memory is off), with remote MCP and computer
tools added later. At run start, global and bot memories are selected into
about 4,000 tokens (relevance to the message, then recency, with trigram FTS5
and the LIKE fallback for short Chinese terms) and marked as remembered notes,
not instructions. The system prompt lives in `src/bot/system-prompt.ts` and
includes the current date in that zone, the Hub's shared machine capability
list, and one presentational reply example. Each run issues a scoped Hub run
token and records its token usage in the Hub. The bot's `modelId` wins over the
connection's model id, which is only the default.

## Routines

A routine belongs to one bot and runs its prompt on a schedule without the
owner present. Schedules are stored as structured JSON in the `routines` table
with the owner's IANA time zone: `once` at a local `YYYY-MM-DDTHH:MM` in that
zone or an ISO time with an offset, `daily` at `HH:MM`,
`weekdays` on chosen days (0 = Sunday), `monthly` on a day from 1 to 31, or
`every` N minutes (minimum 15; hours are accepted as a convenience and stored as
minutes). A day that does not exist in a month is skipped. Next runs are
calculated in the stored time zone: a time skipped by daylight saving runs at
the transition's next valid moment, and a repeated time runs once at its first
occurrence. At most 50 routines exist per bot.

The Hub DO alarm starts due routines and re-arms for the earliest next run.
Each occurrence has a stable key of routine id plus scheduled time in
`routine_occurrences`, and the Bot DO also records it in
`bot_routine_occurrences`, so duplicate alarms and restarts start at most one
run. If the Hub was down, an occurrence less than an hour late runs once; an
older one is skipped with a reason and no backlog is replayed. A busy bot is
retried about every 30 seconds for up to 30 minutes, then the occurrence is
skipped. Temporary start errors retry a few times before recording a failure.
A paused routine does not fire; deleting a bot removes its routines. Finished
one-off routines do not count toward the limit, while paused routines do.
Occurrence and routine tool-call bookkeeping older than 30 days is purged with
old soft-deleted memories on Hub startup.

The first run creates a Hub session and Pi session titled with the routine's
name; later runs reuse it. The run is an ordinary run with `origin: "routine"`,
so history, events, memory, Stop and the tool broker (which receives
`origin: "routine"`) work as usual. In a routine run the system prompt states
that nobody is watching, to finish the task, not ask questions, and reply with
only the useful result. Routine runs cannot create or change routines.

The owner can also manage routines from chat with `routine_create`,
`routine_list`, `routine_update` (including `enabled: true/false` to resume or
pause) and `routine_delete`. Tools only see that bot's routines, return the
schedule in plain words plus the next run in the owner's time zone, and record
their effects through `routine_tool_calls` keyed by run id and call id so a
restart does not repeat them. Routine changes and fires emit `routine.changed`
and `routine.fired` events on the bot's existing event stream.

The presentational reply catalog and validator live in
`packages/protocol/src/reply.ts`, so the Bot DO and the web app accept exactly
the same Card, Stack, Text, Badge, KeyValue, List, Divider and ActionButton
trees, with the reserved-button-label check kept on the server and client.

## Run locally

Build the web app first so the Worker serves the real static assets:

```sh
pnpm run build:web
pnpm --filter @tinybots/cloud exec cf dev
```

`cf dev` reads development-only variables from `packages/cloud/.dev.vars`
(never commit it). For local sign-in, set `SESSION_SIGNING_KEY`,
`CONNECTOR_MASTER_KEY`, `BOOTSTRAP_CODE_HASH` (the SHA-256 hex digest of a
test bootstrap code), and optionally `CUSTOM_API_KEY`. `PUBLIC_HOST` is not
needed on localhost.

To run the app with the fake model and no AI binding, create a temporary entry
file `packages/cloud/dev-entry.ts` (ignored by git; do not commit it):

```ts
import worker, { BotDO as BaseBotDO, HubDO, type Env } from "./src/index";

export class BotDO extends BaseBotDO {
  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    ctx.blockConcurrencyWhile(async () => {
      await this.configureTestModel({
        turns: [{ kind: "text", text: "Hello from the fake model." }],
      });
    });
  }
}

export { HubDO };
export default worker;
```

Then start with that entry file:

```sh
TINYBOTS_ENTRY=dev-entry.ts pnpm --filter @tinybots/cloud exec cf dev
```

`cloudflare.config.ts` uses `TINYBOTS_ENTRY` only for local development and the
rehearsal mode, and still accepts the pre-rebrand `TINYBOT_ENTRY`;
`TINYBOTS_PERSIST_STATE` likewise falls back to `TINYBOT_PERSIST_STATE`. The
default entry is `src/index.ts`, and production keeps the `AI` binding for AI
Gateway. The rehearsal script uses a separate
`.dev.vars.rehearsal` file and `rehearsal-dev-entry.ts` so it never touches
`.dev.vars` or `dev-entry.ts`. The full local walk-through with a fake loopback
model/MCP server and the headless Rust node is in
[docs/rehearsal.md](../../docs/rehearsal.md).

## Usage, limits and export

Every finished, failed and stopped run records its token counts once in
`usage_records`, keyed idempotently by run id and attributed to `chat` or
`routine`. A Bot DO marks each run `usage_recorded` and sweeps terminal runs
after a restart, so a crash or eviction between finishing and recording does
not lose or duplicate tokens. Reported costs are stored only when the model
service reports a charge; owner-set prices per million input and output tokens
per connection are applied in the usage summary instead. Days group by the
owner's IANA time zone, including daylight-saving transitions. An optional
daily soft limit (`tokens`, or `money` when a price is set) creates at most one
80% and one 100% notice per local day and never blocks a run.

Routes: `GET /api/usage?timeZone=...` returns today, last 7 and last 30 days,
per-bot totals, routine share, costs, settings and unacknowledged notices;
`PUT /api/usage/settings` merges time zone, daily limit and prices;
`POST /api/usage/notices/ack` acknowledges notice ids. `GET /api/export`
streams a zip page by page with chats as Markdown and JSON, bot settings,
memories, routines, machine notes and a README, escaping file names. It never
includes connector secrets, connection keys or tokens, or device data.

## Tests

```sh
pnpm install --frozen-lockfile
pnpm run typecheck
pnpm run test
pnpm run build
```

Tests run in real `workerd` with a fake model and fake AI binding; they never
call a provider or the Cloudflare account. `test/passkeys.test.ts` uses a
test-only authenticator that generates real WebCrypto attestation and assertion
responses. One test goes through the Worker
entry with a signed-in device cookie, creates a session, sends a message, reads
the streamed reply over the WebSocket, and confirms the same send without a
cookie is `401`. A live deployment still needs Cloudflare login/deploy, a real
`AI` gateway with provider keys or Unified Billing, OpenAI ChatGPT sign-in, and
a reachable custom HTTPS endpoint.
