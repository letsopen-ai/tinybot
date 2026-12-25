# Screen lock: one bot at a time on a computer's screen

Status: accepted (PR 1 of 2; PR 2 approval rules come later)

## Decision

The singleton Hub Durable Object owns one screen lease per computer. Every tool call of kind `screen` — including read-only calls — must hold the lease for that computer. Files, commands and agent tools never need the lease.

## Key rules

1. **Holder identity:** A lease belongs to one run (`botId`, `sessionId`, `runId`). Two chats of the same bot wait for each other; the UI names the holding chat instead of the bot.
2. **Atomic fencing:** Take, renew and release run in Hub SQLite transactions (migration 26). A per-computer fence counter (`screen_lease_fences`) increments for every new holder and never goes backwards. `HubDO.startMachineCall` enforces the lease when either side says `screen`, when a lease is supplied, or when the tool is unknown while a screen lease or in-flight call exists; it verifies holder and fence atomically right before sending and uses the Hub's own tool descriptor for `readonly`.
3. **Release & in-flight safety:** Leases release when a run finishes, fails, is stopped, is paused, or sits idle for 60 s without a screen call. Parking for an approval or secret releases held leases while keeping queued waits on other computers. A screen call already sent to the computer (including pre-upgrade `dispatching` calls seeded with `fence = 0` during migration 26) stays in `screen_lease_inflight` and keeps blocking the screen until its result or deadline, even if the run was stopped, the bot was deleted, or the computer reconnected.
4. **Fair durable waiting:** Contenders queue FIFO **by run** (`UNIQUE (machine_id, bot_id, session_id, run_id)`). Waiting parks the tool on a durable signal (`ScreenLeaseSignal`) with a 10-minute timeout measured from when the run joined the line; after recording the wait and before sleeping, the broker re-checks `getScreenWaitStatus` so a grant inside the gap is never lost. Waiting pauses the run's active clock (`active_ms` / `clock_started_at`) only when no other tool call in the run is moving (matching `#workItem`'s `waitingOn` rule). Hub wakes waiters through a bounded outbox (`screen_lease_wakeups`) with growing retry backoff (up to 5 min), evicting cosmetic `holder_changed` rows before actionable wakeups, deleting rows once taken, and dropping rows of finished runs. Any `granted` wakeup nobody is waiting for releases that exact fence. Paused and stopped runs leave the queue immediately.
5. **Look first:** Whenever a run gets a new lease and the previous holder (`last_run_id`) was a different run — whether or not the new run held the screen before — `needs_look` is set. The next mutating screen call returns a tool result asking for a fresh look and is not sent. Only a read-only screen call returning `status: "ok"` with a non-error `mcp.result` clears `needs_look`.
6. **No deadlock:** When a run holds one computer's screen and has to wait for another, the Hub releases its other idle lease inside the same transaction (or marks it `release_requested` if a call is in flight).
7. **Fail closed & short disconnects:** If the Hub cannot be reached, screen calls are not sent. A disconnected computer keeps its lease and queue for a 30 s grace window without promoting waiters while offline; reconnecting inside that window keeps both intact and promotes waiting runs once free. After 30 s (or immediately on revoke/remove), the queue clears with an `offline` wake and the lease releases once no in-flight call remains.

## Schema (Hub migration 26)

- `screen_lease_fences`: monotonic fence, last holder run, and 30 s offline-clear deadline per computer.
- `screen_leases`: active holder, fence, `needs_look`, `release_requested`, and 60 s idle deadline.
- `screen_lease_queue`: FIFO waiters keyed by `(machine_id, bot_id, session_id, run_id)` with 10-minute expiry.
- `screen_lease_inflight`: dispatched screen calls (seeded with `fence = 0` for in-flight pre-v26 calls) keeping the screen blocked until result or deadline.
- `screen_lease_wakeups`: bounded wake outbox (`granted`, `timeout`, `offline`, `holder_changed`), unique per `(machine_id, bot_id, session_id, run_id, kind)`, with `attempts` and `next_attempt_at`.

## UI & live updates

- `ApiWorkWaiting` gains `{ kind: "screen", ... }`. Work rows and the chat working card render `"Waiting for the screen. <Bot|Chat> is using it."` while keeping Pause and Stop active.
- `ApiMachine.screenLease` and the existing `/api/events` WebSocket (`screen.lease` app event) keep computer tiles in sync with the real screen lease holder.
