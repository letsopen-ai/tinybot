# @tinybot/cloud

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
`CONNECTOR_MASTER_KEY`, `CUSTOM_API_KEY`, `BOOTSTRAP_CODE_HASH`, and
`PUBLIC_HOST`. Never log or return them.

## HTTP API

All bodies are JSON. Errors are `{ "error": { "code", "message" } }`.

| Method and path | Purpose |
| --- | --- |
| `GET /api/bots` | List bots |
| `POST /api/bots` | Create a bot (`name`, optional `themeColor`, `modelConnectionId`, `modelId`, `autoMemory`) |
| `GET /api/bots/:botId` | One bot, including `activeRun` |
| `PATCH /api/bots/:botId` | Update name, theme, model connection/model, auto-memory, `pinnedMachineId` |
| `GET /api/bots/:botId/sessions` | Sessions in last-opened order |
| `POST /api/bots/:botId/sessions` | Create a session (`title`); `"New chat"` takes a short title from its first message |
| `GET /api/bots/:botId/sessions/:sessionId/messages` | History, the bot's active run, and `lastSeq` for reconnect |
| `POST /api/bots/:botId/sessions/:sessionId/messages` | Send `{ "text", "clientId"?, "timeZone"? }`; `202` accepted, `409` refused with a structured `blocked` result. A repeated `clientId` returns the original result |
| `POST /api/bots/:botId/sessions/:sessionId/stop` | Stop the active run |
| `POST /api/bots/:botId/sessions/:sessionId/pause` | Pause between steps |
| `POST /api/bots/:botId/sessions/:sessionId/resume` | Resume a paused run |
| `PATCH /api/bots/:botId/sessions/:sessionId` | Rename a session |
| `DELETE /api/bots/:botId/sessions/:sessionId` | Delete a session; `409 session_busy` while it owns the active run |
| `POST /api/bots/:botId/sessions/:sessionId/messages/:messageId/click` | Click `{ "elementId" }` in a stored, validated reply; it becomes a user message |
| `GET /api/bots/:botId/memories` | Bot and global active memories (`{ memories }`) |
| `POST /api/bots/:botId/memories` | Create a memory (`text`, `kind`, `scope`); filtered and deduplicated |
| `PATCH /api/memories/:id` | Edit memory text; goes through the same secret filter |
| `DELETE /api/memories/:id` | Soft-delete a memory; restore is available for 30 days |
| `POST /api/memories/:id/restore` | Restore a soft-deleted memory |
| `GET /api/bots/:botId/model` | The bot's selected connection and status (no secrets) |
| `GET /api/model/connections` | The three connections and their status |
| `PUT /api/model/connections/:id` | Configure `ai_gateway`, `chatgpt_legacy`, or `custom_openai` |
| `POST /api/model/connections/chatgpt_legacy/refresh` | Refresh an encrypted ChatGPT token |
| `DELETE /api/model/connections/:id` | Disconnect and clear the stored secret |

A refused send keeps the draft and starts no run, memory write, or tool call.
`blocked.reason` is one of `no_connection`, `gateway_missing`,
`gateway_unreachable`, `gateway_rejected`, `chatgpt_missing`,
`chatgpt_expired`, `custom_missing_settings`, `custom_missing_key`,
`endpoint_unreachable`, `key_rejected`, or `bot_busy`. A busy bot includes the
active run and its source session.

### Model connections

The three connections are built and checked in this order. There is no
automatic fallback.

1. **Cloudflare AI Gateway** — `gatewayId` and `modelId`, including `@cf/...`
   IDs, through the `AI` binding and `env.AI.run`.
2. **Custom OpenAI-compatible API** — HTTPS `baseUrl`, `modelId`, and the
   Worker secret `CUSTOM_API_KEY`. Keys are never stored in Hub SQLite.
3. **ChatGPT legacy token** — OAuth tokens encrypted with
   `CONNECTOR_MASTER_KEY`, refresh in the API, and an explicit `expired` state
   that requires reconnecting.

## Event stream

`GET /api/bots/:botId/events?after=<lastSeq>` upgrades to a WebSocket on the
Bot DO. Each event is one JSON text frame with a monotonic `seq`. On connect the
DO replays every event after `after`, then streams new ones. Reconnecting with
the last received `seq` neither loses nor repeats events. Without an upgrade
header the same path returns `{ "events": [...] }` for catch-up and tests.

Event types: `session.message`, `run.started`, `run.delta`, `run.tool`,
`run.paused`, `run.resumed`, `run.finished`, `run.blocked`,
`connection.status`, and `memory.changed`. History returns the same memory
receipts in `memoryReceipts`. Frequent deltas are combined, a run's delta rows are
removed once its final message is stored, and opening the stream flushes what
is buffered so a reconnect still sees the text so far. The shared types live in
`packages/protocol/src/api.ts` so the web app can import them without Worker
code. A failed or stopped run stores a short `outcome` on the user message
instead of inventing assistant prose.

## Bot DO loop

Each bot DO hosts the TypeScript Pi harness (`agents@0.37.1` +
`@earendil-works/pi-durable@1.10.0`, the versions proven in `spikes/g-pi-deepseek`).
Each Hub session maps to one Pi conversation, so transcripts are isolated.
Pi owns run recovery: a resumed run does not repeat a completed tool call, and
a parked tool resumes after eviction through the DO alarm.

There is one active task per bot. Every session sees it, and its result or stop
receipt is written to the session that started it. The registry is typed and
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

The presentational reply catalog and validator live in
`packages/protocol/src/reply.ts`, so the Bot DO and the web app accept exactly
the same Card, Stack, Text, Badge, KeyValue, List, Divider and ActionButton
trees, with the reserved-button-label check kept on the server and client.

## Tests

```sh
pnpm install --frozen-lockfile
pnpm run typecheck
pnpm run test
pnpm run build
```

Tests run in real `workerd` with a fake model and fake AI binding; they never
call a provider or the Cloudflare account. One test goes through the Worker
entry with a signed-in device cookie, creates a session, sends a message, reads
the streamed reply over the WebSocket, and confirms the same send without a
cookie is `401`. A live deployment still needs Cloudflare login/deploy, a real
`AI` gateway with provider keys or Unified Billing, OpenAI ChatGPT sign-in, and
a reachable custom HTTPS endpoint.
