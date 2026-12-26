import type { ApiScreenLeaseHolder } from "@tinybots/protocol";
import type { SqlDatabase } from "./schema";

export const SCREEN_LEASE_IDLE_MS = 60_000;
export const SCREEN_LEASE_WAIT_TIMEOUT_MS = 10 * 60_000;
export const SCREEN_LEASE_OFFLINE_GRACE_MS = 30_000;
export const SCREEN_LEASE_WAKEUP_RETENTION_MS = 60 * 60_000;
export const SCREEN_LEASE_MAX_WAKEUPS = 500;
const WAKEUP_BACKOFF_MS = [2_000, 5_000, 15_000, 60_000, 300_000] as const;

export function wakeupBackoffMs(attempts: number): number {
  const index = Math.min(WAKEUP_BACKOFF_MS.length - 1, Math.max(0, attempts));
  return WAKEUP_BACKOFF_MS[index]!;
}

export type ScreenWakeKind = "granted" | "timeout" | "offline" | "holder_changed";

export interface ScreenLeaseRun {
  botId: string;
  sessionId: string;
  runId: string;
}

export interface ScreenWakeupRecord {
  id: string;
  machineId: string;
  botId: string;
  sessionId: string;
  runId: string;
  kind: ScreenWakeKind;
  fence: number | null;
  needsLook: boolean;
  reason: string | null;
  holder: ApiScreenLeaseHolder | null;
  createdAt: number;
}

export type AcquireScreenLeaseResult =
  | {
      status: "granted";
      fence: number;
      needsLook: boolean;
      idleExpiresAt: number;
      holder: ApiScreenLeaseHolder;
      changedMachines: string[];
    }
  | {
      status: "waiting";
      holder: ApiScreenLeaseHolder;
      expiresAt: number;
      changedMachines: string[];
    };

export type ScreenWaitStatus =
  | {
      status: "holding";
      fence: number;
      needsLook: boolean;
      idleExpiresAt: number;
      holder: ApiScreenLeaseHolder;
    }
  | {
      status: "waiting";
      holder: ApiScreenLeaseHolder | null;
      expiresAt: number;
    }
  | { status: "gone" };

interface LeaseRow extends Record<string, SqlStorageValue> {
  machine_id: string;
  bot_id: string;
  session_id: string;
  run_id: string;
  fence: number;
  needs_look: number;
  release_requested: number;
  acquired_at: number;
  last_activity_at: number;
  idle_expires_at: number;
  bot_name: string | null;
  session_title: string | null;
}

interface QueueRow extends Record<string, SqlStorageValue> {
  seq: number;
  machine_id: string;
  bot_id: string;
  session_id: string;
  run_id: string;
  tool_name: string;
  enqueued_at: number;
  expires_at: number;
}

interface WakeupRow extends Record<string, SqlStorageValue> {
  id: string;
  machine_id: string;
  bot_id: string;
  session_id: string;
  run_id: string;
  kind: ScreenWakeKind;
  fence: number | null;
  needs_look: number;
  reason: string | null;
  holder_json: string | null;
  created_at: number;
  attempts: number;
  next_attempt_at: number;
}

function sameRun(
  a: ScreenLeaseRun,
  b: { bot_id: string; session_id: string; run_id: string },
): boolean {
  return a.botId === b.bot_id && a.sessionId === b.session_id && a.runId === b.run_id;
}

function rowToHolder(row: LeaseRow): ApiScreenLeaseHolder {
  return {
    botId: row.bot_id,
    botName: row.bot_name ?? row.bot_id,
    sessionId: row.session_id,
    sessionTitle: row.session_title ?? "Another chat",
    runId: row.run_id,
    acquiredAt: row.acquired_at,
    idleExpiresAt: row.idle_expires_at,
  };
}

function rowToWakeup(row: WakeupRow): ScreenWakeupRecord {
  let holder: ApiScreenLeaseHolder | null = null;
  if (row.holder_json) {
    try {
      holder = JSON.parse(row.holder_json) as ApiScreenLeaseHolder;
    } catch {
      holder = null;
    }
  }
  return {
    id: row.id,
    machineId: row.machine_id,
    botId: row.bot_id,
    sessionId: row.session_id,
    runId: row.run_id,
    kind: row.kind,
    fence: row.fence,
    needsLook: row.needs_look === 1,
    reason: row.reason,
    holder,
    createdAt: row.created_at,
  };
}

export class ScreenLeaseStore {
  private readonly sql: SqlDatabase;
  private readonly tx: <T>(fn: () => T) => T;
  private readonly now: () => number;
  private idleMsOverride: number | null = null;
  private waitTimeoutMsOverride: number | null = null;
  private offlineGraceMsOverride: number | null = null;

  constructor(
    sql: SqlDatabase,
    options: { transactionSync: <T>(fn: () => T) => T; now: () => number },
  ) {
    this.sql = sql;
    this.tx = options.transactionSync;
    this.now = options.now;
  }

  setTimersForTests(timers: {
    idleMs?: number | null;
    waitTimeoutMs?: number | null;
    offlineGraceMs?: number | null;
  }): void {
    if (timers.idleMs !== undefined) {
      this.idleMsOverride =
        typeof timers.idleMs === "number" && Number.isFinite(timers.idleMs) && timers.idleMs > 0
          ? Math.floor(timers.idleMs)
          : null;
    }
    if (timers.waitTimeoutMs !== undefined) {
      this.waitTimeoutMsOverride =
        typeof timers.waitTimeoutMs === "number" &&
        Number.isFinite(timers.waitTimeoutMs) &&
        timers.waitTimeoutMs > 0
          ? Math.floor(timers.waitTimeoutMs)
          : null;
    }
    if (timers.offlineGraceMs !== undefined) {
      this.offlineGraceMsOverride =
        typeof timers.offlineGraceMs === "number" &&
        Number.isFinite(timers.offlineGraceMs) &&
        timers.offlineGraceMs >= 0
          ? Math.floor(timers.offlineGraceMs)
          : null;
    }
  }

  get idleMs(): number {
    return this.idleMsOverride ?? SCREEN_LEASE_IDLE_MS;
  }

  get waitTimeoutMs(): number {
    return this.waitTimeoutMsOverride ?? SCREEN_LEASE_WAIT_TIMEOUT_MS;
  }

  get offlineGraceMs(): number {
    return this.offlineGraceMsOverride ?? SCREEN_LEASE_OFFLINE_GRACE_MS;
  }

  private getLeaseRow(machineId: string): LeaseRow | null {
    return (
      this.sql
        .exec<LeaseRow>(
          `SELECT l.*, b.name AS bot_name, s.title AS session_title
             FROM screen_leases l
             LEFT JOIN bots b ON b.id = l.bot_id
             LEFT JOIN sessions s ON s.id = l.session_id
            WHERE l.machine_id = ?`,
          machineId,
        )
        .toArray()[0] ?? null
    );
  }

  getLease(machineId: string): ApiScreenLeaseHolder | null {
    const row = this.getLeaseRow(machineId);
    return row ? rowToHolder(row) : null;
  }

  listLeases(): Map<string, ApiScreenLeaseHolder> {
    const out = new Map<string, ApiScreenLeaseHolder>();
    const rows = this.sql
      .exec<LeaseRow>(
        `SELECT l.*, b.name AS bot_name, s.title AS session_title
           FROM screen_leases l
           LEFT JOIN bots b ON b.id = l.bot_id
           LEFT JOIN sessions s ON s.id = l.session_id`,
      )
      .toArray();
    for (const row of rows) {
      out.set(row.machine_id, rowToHolder(row));
    }
    return out;
  }

  listLeasesForBot(
    botId: string,
  ): Array<{ machineId: string; sessionId: string; runId: string; fence: number }> {
    return this.sql
      .exec<{ machine_id: string; session_id: string; run_id: string; fence: number }>(
        "SELECT machine_id, session_id, run_id, fence FROM screen_leases WHERE bot_id = ?",
        botId,
      )
      .toArray()
      .map((row) => ({
        machineId: row.machine_id,
        sessionId: row.session_id,
        runId: row.run_id,
        fence: row.fence,
      }));
  }

  listQueueForBot(botId: string): Array<{ machineId: string; sessionId: string; runId: string }> {
    return this.sql
      .exec<{ machine_id: string; session_id: string; run_id: string }>(
        "SELECT machine_id, session_id, run_id FROM screen_lease_queue WHERE bot_id = ?",
        botId,
      )
      .toArray()
      .map((row) => ({
        machineId: row.machine_id,
        sessionId: row.session_id,
        runId: row.run_id,
      }));
  }

  listWakeups(limit = 100): ScreenWakeupRecord[] {
    return this.sql
      .exec<WakeupRow>(
        "SELECT * FROM screen_lease_wakeups ORDER BY created_at ASC LIMIT ?",
        limit,
      )
      .toArray()
      .map(rowToWakeup);
  }

  listDueWakeups(limit = 50): ScreenWakeupRecord[] {
    const now = this.now();
    return this.sql
      .exec<WakeupRow>(
        "SELECT * FROM screen_lease_wakeups WHERE next_attempt_at <= ? ORDER BY next_attempt_at ASC, created_at ASC LIMIT ?",
        now,
        limit,
      )
      .toArray()
      .map(rowToWakeup);
  }

  recordWakeupFailure(id: string): void {
    const now = this.now();
    const row = this.sql
      .exec<{ attempts: number }>(
        "SELECT attempts FROM screen_lease_wakeups WHERE id = ?",
        id,
      )
      .toArray()[0];
    if (!row) return;
    const delay = wakeupBackoffMs(row.attempts);
    this.sql.exec(
      "UPDATE screen_lease_wakeups SET attempts = ?, next_attempt_at = ? WHERE id = ?",
      row.attempts + 1,
      now + delay,
      id,
    );
  }

  deleteWakeup(id: string): void {
    this.sql.exec("DELETE FROM screen_lease_wakeups WHERE id = ?", id);
  }

  deleteWakeupsForRun(run: ScreenLeaseRun | string): void {
    if (typeof run === "string") {
      this.sql.exec("DELETE FROM screen_lease_wakeups WHERE run_id = ?", run);
      return;
    }
    this.sql.exec(
      "DELETE FROM screen_lease_wakeups WHERE bot_id = ? AND session_id = ? AND run_id = ?",
      run.botId,
      run.sessionId,
      run.runId,
    );
  }

  /** True when a lease is currently held or an in-flight call is active on this screen. */
  hasActiveScreenOrInflight(machineId: string): boolean {
    return this.getLeaseRow(machineId) !== null || this.inflightCount(machineId) > 0;
  }

  /** True when a lease, in-flight call, or queued waiter needs this machine online. */
  hasPresenceDependency(machineId: string): boolean {
    if (this.hasActiveScreenOrInflight(machineId)) return true;
    const row = this.sql
      .exec<{ count: number }>(
        "SELECT COUNT(*) AS count FROM screen_lease_queue WHERE machine_id = ?",
        machineId,
      )
      .toArray()[0];
    return (row?.count ?? 0) > 0;
  }

  /** Seeds an in-flight guard for a live dispatching call restored after upgrade. */
  seedInflightIfMissing(callId: string, machineId: string, deadlineAt: number): void {
    this.tx(() => {
      this.sql.exec(
        `INSERT OR IGNORE INTO screen_lease_inflight (call_id, machine_id, fence, deadline_at)
         VALUES (?, ?, 0, ?)`,
        callId,
        machineId,
        deadlineAt,
      );
    });
  }

  private pruneWakeupsLocked(now: number): void {
    this.sql.exec(
      "DELETE FROM screen_lease_wakeups WHERE kind = 'holder_changed' AND created_at <= ?",
      now - SCREEN_LEASE_WAKEUP_RETENTION_MS,
    );
    const totalCount = (): number =>
      this.sql.exec<{ count: number }>("SELECT COUNT(*) AS count FROM screen_lease_wakeups").toArray()[0]
        ?.count ?? 0;
    let count = totalCount();
    if (count <= SCREEN_LEASE_MAX_WAKEUPS) return;

    // Finding 8: holder_changed is purely cosmetic — evict it first and never
    // drop granted, timeout, or offline wakeups because of holder_changed churn.
    const excess = count - SCREEN_LEASE_MAX_WAKEUPS;
    this.sql.exec(
      `DELETE FROM screen_lease_wakeups
        WHERE id IN (
          SELECT id FROM screen_lease_wakeups
           WHERE kind = 'holder_changed'
           ORDER BY created_at ASC
           LIMIT ?
        )`,
      excess,
    );
    count = totalCount();
    if (count <= SCREEN_LEASE_MAX_WAKEUPS) return;

    this.sql.exec(
      `DELETE FROM screen_lease_wakeups
        WHERE id IN (
          SELECT id FROM screen_lease_wakeups
           WHERE kind IN ('timeout', 'offline')
           ORDER BY created_at ASC
           LIMIT ?
        )`,
      count - SCREEN_LEASE_MAX_WAKEUPS,
    );
  }

  private enqueueWakeup(input: {
    machineId: string;
    botId: string;
    sessionId: string;
    runId: string;
    kind: ScreenWakeKind;
    fence?: number | null;
    needsLook?: boolean;
    reason?: string | null;
    holder?: ApiScreenLeaseHolder | null;
    now: number;
  }): void {
    // Keep at most one wakeup per (machine, bot, session, run, kind) and drop
    // stale holder_changed notices when a terminal/grant wakeup arrives.
    if (input.kind !== "holder_changed") {
      this.sql.exec(
        `DELETE FROM screen_lease_wakeups
          WHERE machine_id = ? AND bot_id = ? AND session_id = ? AND run_id = ? AND kind = 'holder_changed'`,
        input.machineId,
        input.botId,
        input.sessionId,
        input.runId,
      );
    }
    this.sql.exec(
      `INSERT INTO screen_lease_wakeups
         (id, machine_id, bot_id, session_id, run_id, kind, fence, needs_look, reason, holder_json, created_at, attempts, next_attempt_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?)
       ON CONFLICT(machine_id, bot_id, session_id, run_id, kind) DO UPDATE SET
         id = excluded.id,
         fence = excluded.fence,
         needs_look = excluded.needs_look,
         reason = excluded.reason,
         holder_json = excluded.holder_json,
         created_at = excluded.created_at,
         attempts = 0,
         next_attempt_at = excluded.next_attempt_at`,
      crypto.randomUUID(),
      input.machineId,
      input.botId,
      input.sessionId,
      input.runId,
      input.kind,
      input.fence ?? null,
      input.needsLook ? 1 : 0,
      input.reason ?? null,
      input.holder ? JSON.stringify(input.holder) : null,
      input.now,
      input.now,
    );
    this.pruneWakeupsLocked(input.now);
  }

  private inflightCount(machineId: string, fence?: number): number {
    if (fence === undefined) {
      return (
        this.sql
          .exec<{ count: number }>(
            "SELECT COUNT(*) AS count FROM screen_lease_inflight WHERE machine_id = ?",
            machineId,
          )
          .toArray()[0]?.count ?? 0
      );
    }
    return (
      this.sql
        .exec<{ count: number }>(
          "SELECT COUNT(*) AS count FROM screen_lease_inflight WHERE machine_id = ? AND fence = ?",
          machineId,
          fence,
        )
        .toArray()[0]?.count ?? 0
    );
  }

  private grantLocked(
    machineId: string,
    run: ScreenLeaseRun,
    now: number,
  ): { fence: number; needsLook: boolean; idleExpiresAt: number; holder: ApiScreenLeaseHolder } {
    const fenceRow = this.sql
      .exec<{ fence: number; last_run_id: string | null }>(
        "SELECT fence, last_run_id FROM screen_lease_fences WHERE machine_id = ?",
        machineId,
      )
      .toArray()[0];
    const fence = (fenceRow?.fence ?? 0) + 1;
    const lastRunId = fenceRow?.last_run_id ?? null;
    // Look first whenever the last holder was a different run, even if this run
    // has never held the screen before.
    const needsLook = lastRunId !== null && lastRunId !== run.runId;

    this.sql.exec(
      `INSERT INTO screen_lease_fences (machine_id, fence, last_run_id, offline_clear_at)
       VALUES (?, ?, ?, NULL)
       ON CONFLICT(machine_id) DO UPDATE SET
         fence = excluded.fence,
         last_run_id = excluded.last_run_id`,
      machineId,
      fence,
      run.runId,
    );
    const idleExpiresAt = now + this.idleMs;
    this.sql.exec(
      `INSERT OR REPLACE INTO screen_leases
         (machine_id, bot_id, session_id, run_id, fence, needs_look, release_requested,
          acquired_at, last_activity_at, idle_expires_at)
       VALUES (?, ?, ?, ?, ?, ?, 0, ?, ?, ?)`,
      machineId,
      run.botId,
      run.sessionId,
      run.runId,
      fence,
      needsLook ? 1 : 0,
      now,
      now,
      idleExpiresAt,
    );
    const holder = this.getLease(machineId)!;
    return { fence, needsLook, idleExpiresAt, holder };
  }

  private notifyWaitersLocked(
    machineId: string,
    holder: ApiScreenLeaseHolder | null,
    now: number,
  ): void {
    const waiters = this.sql
      .exec<QueueRow>(
        "SELECT * FROM screen_lease_queue WHERE machine_id = ? ORDER BY seq ASC",
        machineId,
      )
      .toArray();
    for (const waiter of waiters) {
      this.enqueueWakeup({
        machineId,
        botId: waiter.bot_id,
        sessionId: waiter.session_id,
        runId: waiter.run_id,
        kind: "holder_changed",
        holder,
        now,
      });
    }
  }

  private isMachineOfflineGraceLocked(machineId: string): boolean {
    const row = this.sql
      .exec<{ offline_clear_at: number | null }>(
        "SELECT offline_clear_at FROM screen_lease_fences WHERE machine_id = ?",
        machineId,
      )
      .toArray()[0];
    return typeof row?.offline_clear_at === "number";
  }

  private promoteNextLocked(machineId: string, now: number): void {
    // An in-flight call whose outcome is unknown (even after a reconnect) keeps
    // blocking the screen until its result or deadline.
    if (this.inflightCount(machineId) > 0) return;
    // Finding 12: never promote onto a computer inside its offline grace window.
    if (this.isMachineOfflineGraceLocked(machineId)) return;
    if (this.getLeaseRow(machineId) !== null) return;

    const next = this.sql
      .exec<QueueRow>(
        "SELECT * FROM screen_lease_queue WHERE machine_id = ? AND expires_at > ? ORDER BY seq ASC LIMIT 1",
        machineId,
        now,
      )
      .toArray()[0];
    if (!next) return;
    this.sql.exec("DELETE FROM screen_lease_queue WHERE seq = ?", next.seq);
    const granted = this.grantLocked(
      machineId,
      { botId: next.bot_id, sessionId: next.session_id, runId: next.run_id },
      now,
    );
    this.enqueueWakeup({
      machineId,
      botId: next.bot_id,
      sessionId: next.session_id,
      runId: next.run_id,
      kind: "granted",
      fence: granted.fence,
      needsLook: granted.needsLook,
      holder: granted.holder,
      now,
    });
    this.notifyWaitersLocked(machineId, granted.holder, now);
  }

  private releaseAndPromoteLocked(machineId: string, now: number): void {
    this.sql.exec("DELETE FROM screen_leases WHERE machine_id = ?", machineId);
    this.promoteNextLocked(machineId, now);
  }

  private clearOfflineMachineLocked(
    machineId: string,
    reason: "offline" | "revoked",
    now: number,
    changed: Set<string>,
  ): void {
    this.sql.exec(
      "UPDATE screen_lease_fences SET offline_clear_at = NULL WHERE machine_id = ?",
      machineId,
    );
    const waiters = this.sql
      .exec<QueueRow>(
        "SELECT * FROM screen_lease_queue WHERE machine_id = ? ORDER BY seq ASC",
        machineId,
      )
      .toArray();
    for (const waiter of waiters) {
      this.enqueueWakeup({
        machineId,
        botId: waiter.bot_id,
        sessionId: waiter.session_id,
        runId: waiter.run_id,
        kind: "offline",
        reason,
        now,
      });
    }
    this.sql.exec("DELETE FROM screen_lease_queue WHERE machine_id = ?", machineId);
    const lease = this.getLeaseRow(machineId);
    if (reason === "revoked") {
      this.sql.exec("DELETE FROM screen_lease_inflight WHERE machine_id = ?", machineId);
      if (lease) {
        this.sql.exec("DELETE FROM screen_leases WHERE machine_id = ?", machineId);
        changed.add(machineId);
      }
      return;
    }
    if (!lease) return;
    if (this.inflightCount(machineId) > 0) {
      // Keep the lease blocked until the in-flight call's result or deadline.
      this.sql.exec(
        "UPDATE screen_leases SET release_requested = 1 WHERE machine_id = ?",
        machineId,
      );
      return;
    }
    this.sql.exec("DELETE FROM screen_leases WHERE machine_id = ?", machineId);
    changed.add(machineId);
  }

  private processExpiriesLocked(now: number, changed: Set<string>): void {
    // 1. Remove expired in-flight calls and complete pending releases (including
    // unleased pre-upgrade calls with no screen_leases row).
    const expiredInflight = this.sql
      .exec<{ call_id: string; machine_id: string; fence: number }>(
        "SELECT call_id, machine_id, fence FROM screen_lease_inflight WHERE deadline_at <= ?",
        now,
      )
      .toArray();
    for (const row of expiredInflight) {
      this.sql.exec("DELETE FROM screen_lease_inflight WHERE call_id = ?", row.call_id);
      const lease = this.getLeaseRow(row.machine_id);
      if (this.inflightCount(row.machine_id) > 0) continue;
      if (!lease) {
        this.promoteNextLocked(row.machine_id, now);
        if (this.getLeaseRow(row.machine_id) !== null) changed.add(row.machine_id);
      } else if (lease.fence === row.fence && lease.release_requested === 1) {
        this.releaseAndPromoteLocked(row.machine_id, now);
        changed.add(row.machine_id);
      }
    }

    // 2. Clear leases & queues for machines offline longer than the grace window.
    const offlineExpired = this.sql
      .exec<{ machine_id: string }>(
        "SELECT machine_id FROM screen_lease_fences WHERE offline_clear_at IS NOT NULL AND offline_clear_at <= ?",
        now,
      )
      .toArray();
    for (const row of offlineExpired) {
      this.clearOfflineMachineLocked(row.machine_id, "offline", now, changed);
    }

    // 3. Expire queued waiters that hit the 10-minute wait limit.
    const expiredWaiters = this.sql
      .exec<QueueRow>(
        "SELECT * FROM screen_lease_queue WHERE expires_at <= ? ORDER BY seq ASC",
        now,
      )
      .toArray();
    for (const waiter of expiredWaiters) {
      this.sql.exec("DELETE FROM screen_lease_queue WHERE seq = ?", waiter.seq);
      const holder = this.getLease(waiter.machine_id);
      this.enqueueWakeup({
        machineId: waiter.machine_id,
        botId: waiter.bot_id,
        sessionId: waiter.session_id,
        runId: waiter.run_id,
        kind: "timeout",
        holder,
        reason: "wait_timeout",
        now,
      });
    }

    // 4. Release idle leases with no in-flight calls.
    const idleLeases = this.sql
      .exec<{ machine_id: string }>(
        "SELECT machine_id FROM screen_leases WHERE idle_expires_at <= ?",
        now,
      )
      .toArray();
    for (const lease of idleLeases) {
      if (this.inflightCount(lease.machine_id) > 0) continue;
      this.releaseAndPromoteLocked(lease.machine_id, now);
      changed.add(lease.machine_id);
    }

    this.pruneWakeupsLocked(now);
  }

  processExpiries(): string[] {
    return this.tx(() => {
      const changed = new Set<string>();
      this.processExpiriesLocked(this.now(), changed);
      return [...changed];
    });
  }

  /** Starts the 30s grace timer when a computer loses its socket. */
  markMachineOffline(machineId: string): string[] {
    return this.tx(() => {
      const now = this.now();
      const hasLease = this.getLeaseRow(machineId) !== null;
      const hasQueue =
        (this.sql
          .exec<{ count: number }>(
            "SELECT COUNT(*) AS count FROM screen_lease_queue WHERE machine_id = ?",
            machineId,
          )
          .toArray()[0]?.count ?? 0) > 0;
      if (!hasLease && !hasQueue) return [];

      const clearAt = now + this.offlineGraceMs;
      this.sql.exec(
        `INSERT INTO screen_lease_fences (machine_id, fence, last_run_id, offline_clear_at)
         VALUES (?, 0, NULL, ?)
         ON CONFLICT(machine_id) DO UPDATE SET
           offline_clear_at = COALESCE(screen_lease_fences.offline_clear_at, excluded.offline_clear_at)`,
        machineId,
        clearAt,
      );
      if (this.offlineGraceMs === 0) {
        const changed = new Set<string>();
        this.clearOfflineMachineLocked(machineId, "offline", now, changed);
        return [...changed];
      }
      return [];
    });
  }

  /** Cancels any pending offline clear when the computer reconnects in time, and promotes if free. */
  markMachineOnline(machineId: string): string[] {
    return this.tx(() => {
      const now = this.now();
      const changed = new Set<string>();
      // N1: expire in-flight calls, offline-grace windows, and timed-out waiters
      // BEFORE clearing offline_clear_at or promoting the next waiter.
      this.processExpiriesLocked(now, changed);
      this.sql.exec(
        "UPDATE screen_lease_fences SET offline_clear_at = NULL WHERE machine_id = ?",
        machineId,
      );
      const before = this.getLeaseRow(machineId)?.run_id ?? null;
      this.promoteNextLocked(machineId, now);
      const after = this.getLeaseRow(machineId)?.run_id ?? null;
      if (before !== after) changed.add(machineId);
      return [...changed];
    });
  }

  acquire(input: {
    machineId: string;
    botId: string;
    sessionId: string;
    runId: string;
    toolName: string;
  }): AcquireScreenLeaseResult {
    return this.tx(() => {
      const now = this.now();
      const changed = new Set<string>();
      this.processExpiriesLocked(now, changed);

      const run: ScreenLeaseRun = {
        botId: input.botId,
        sessionId: input.sessionId,
        runId: input.runId,
      };
      const existing = this.getLeaseRow(input.machineId);

      // Renew if this exact run already owns an active, non-releasing lease.
      if (existing && sameRun(run, existing) && existing.release_requested === 0) {
        const idleExpiresAt = now + this.idleMs;
        this.sql.exec(
          "UPDATE screen_leases SET last_activity_at = ?, idle_expires_at = ? WHERE machine_id = ?",
          now,
          idleExpiresAt,
          input.machineId,
        );
        this.sql.exec(
          "DELETE FROM screen_lease_queue WHERE machine_id = ? AND bot_id = ? AND session_id = ? AND run_id = ?",
          input.machineId,
          input.botId,
          input.sessionId,
          input.runId,
        );
        const holder = this.getLease(input.machineId)!;
        return {
          status: "granted",
          fence: existing.fence,
          needsLook: existing.needs_look === 1,
          idleExpiresAt,
          holder,
          changedMachines: [...changed],
        };
      }

      // Free lease: grant immediately if no in-flight call blocks the screen and
      // no earlier run is ahead in the FIFO queue.
      if (!existing && this.inflightCount(input.machineId) === 0) {
        const head = this.sql
          .exec<QueueRow>(
            "SELECT * FROM screen_lease_queue WHERE machine_id = ? ORDER BY seq ASC LIMIT 1",
            input.machineId,
          )
          .toArray()[0];
        if (!head || sameRun(run, head)) {
          if (head) {
            this.sql.exec("DELETE FROM screen_lease_queue WHERE seq = ?", head.seq);
          } else {
            this.sql.exec(
              "DELETE FROM screen_lease_queue WHERE machine_id = ? AND bot_id = ? AND session_id = ? AND run_id = ?",
              input.machineId,
              input.botId,
              input.sessionId,
              input.runId,
            );
          }
          const granted = this.grantLocked(input.machineId, run, now);
          changed.add(input.machineId);
          this.notifyWaitersLocked(input.machineId, granted.holder, now);
          return {
            status: "granted",
            fence: granted.fence,
            needsLook: granted.needsLook,
            idleExpiresAt: granted.idleExpiresAt,
            holder: granted.holder,
            changedMachines: [...changed],
          };
        }
      }

      // Must wait. Rule 8 (no deadlock): release any other screen lease held by this run.
      const otherLeases = this.sql
        .exec<LeaseRow>(
          `SELECT l.*, b.name AS bot_name, s.title AS session_title
             FROM screen_leases l
             LEFT JOIN bots b ON b.id = l.bot_id
             LEFT JOIN sessions s ON s.id = l.session_id
            WHERE l.bot_id = ? AND l.session_id = ? AND l.run_id = ? AND l.machine_id <> ?`,
          input.botId,
          input.sessionId,
          input.runId,
          input.machineId,
        )
        .toArray();
      for (const other of otherLeases) {
        if (this.inflightCount(other.machine_id) > 0) {
          this.sql.exec(
            "UPDATE screen_leases SET release_requested = 1 WHERE machine_id = ?",
            other.machine_id,
          );
        } else {
          this.releaseAndPromoteLocked(other.machine_id, now);
          changed.add(other.machine_id);
        }
      }

      // Queue by run: one slot per (machine, bot, session, run). Joining again never resets expires_at.
      const existingQueued = this.sql
        .exec<QueueRow>(
          "SELECT * FROM screen_lease_queue WHERE machine_id = ? AND bot_id = ? AND session_id = ? AND run_id = ?",
          input.machineId,
          input.botId,
          input.sessionId,
          input.runId,
        )
        .toArray()[0];
      const expiresAt = existingQueued ? existingQueued.expires_at : now + this.waitTimeoutMs;
      if (!existingQueued) {
        this.sql.exec(
          `INSERT INTO screen_lease_queue
             (machine_id, bot_id, session_id, run_id, tool_name, enqueued_at, expires_at)
           VALUES (?, ?, ?, ?, ?, ?, ?)`,
          input.machineId,
          input.botId,
          input.sessionId,
          input.runId,
          input.toolName,
          now,
          expiresAt,
        );
      }

      const currentHolder = existing ? rowToHolder(existing) : this.getLease(input.machineId);
      const holder: ApiScreenLeaseHolder = currentHolder ?? {
        botId: "",
        botName: "Another bot",
        sessionId: "",
        sessionTitle: "Another chat",
        runId: "",
        acquiredAt: now,
        idleExpiresAt: now,
      };
      return {
        status: "waiting",
        holder,
        expiresAt,
        changedMachines: [...changed],
      };
    });
  }

  renew(input: {
    machineId: string;
    botId: string;
    sessionId: string;
    runId: string;
    fence: number;
  }): { ok: boolean; idleExpiresAt?: number; needsLook?: boolean } {
    return this.tx(() => {
      const now = this.now();
      const row = this.getLeaseRow(input.machineId);
      if (
        !row ||
        !sameRun(input, row) ||
        row.fence !== input.fence ||
        row.release_requested === 1
      ) {
        return { ok: false };
      }
      if (row.idle_expires_at <= now && this.inflightCount(input.machineId) === 0) {
        this.releaseAndPromoteLocked(input.machineId, now);
        return { ok: false };
      }
      const idleExpiresAt = now + this.idleMs;
      this.sql.exec(
        "UPDATE screen_leases SET last_activity_at = ?, idle_expires_at = ? WHERE machine_id = ?",
        now,
        idleExpiresAt,
        input.machineId,
      );
      return { ok: true, idleExpiresAt, needsLook: row.needs_look === 1 };
    });
  }

  verifyAndBeginInflight(input: {
    machineId: string;
    botId: string;
    sessionId: string;
    runId: string;
    fence: number;
    callId: string;
    readonly: boolean;
    deadlineAt: number;
  }):
    | { ok: true; changedMachines: string[] }
    | {
        ok: false;
        code: "screen_lease_lost" | "screen_needs_look";
        error: string;
        changedMachines: string[];
      } {
    return this.tx(() => {
      const now = this.now();
      const changed = new Set<string>();
      const row = this.getLeaseRow(input.machineId);
      if (!row || !sameRun(input, row) || row.fence !== input.fence) {
        return {
          ok: false,
          code: "screen_lease_lost",
          error: "Screen lease was lost before dispatch; nothing was sent.",
          changedMachines: [...changed],
        };
      }
      if (row.release_requested === 1) {
        return {
          ok: false,
          code: "screen_lease_lost",
          error: "Screen lease is being released; nothing was sent.",
          changedMachines: [...changed],
        };
      }
      if (row.idle_expires_at <= now && this.inflightCount(input.machineId) === 0) {
        this.releaseAndPromoteLocked(input.machineId, now);
        changed.add(input.machineId);
        return {
          ok: false,
          code: "screen_lease_lost",
          error: "Screen lease expired while idle; nothing was sent.",
          changedMachines: [...changed],
        };
      }
      if (!input.readonly && row.needs_look === 1) {
        return {
          ok: false,
          code: "screen_needs_look",
          error:
            "Another run used this computer's screen since you last had it. Take a fresh look with a read-only screen call first; nothing was sent.",
          changedMachines: [...changed],
        };
      }
      const idleExpiresAt = now + this.idleMs;
      this.sql.exec(
        "UPDATE screen_leases SET last_activity_at = ?, idle_expires_at = ? WHERE machine_id = ?",
        now,
        idleExpiresAt,
        input.machineId,
      );
      this.sql.exec(
        `INSERT OR REPLACE INTO screen_lease_inflight (call_id, machine_id, fence, deadline_at)
         VALUES (?, ?, ?, ?)`,
        input.callId,
        input.machineId,
        input.fence,
        input.deadlineAt,
      );
      return { ok: true, changedMachines: [...changed] };
    });
  }

  completeInflight(callId: string, options: { readonlyOk?: boolean } = {}): string[] {
    return this.tx(() => {
      const inflight = this.sql
        .exec<{ machine_id: string; fence: number }>(
          "SELECT machine_id, fence FROM screen_lease_inflight WHERE call_id = ?",
          callId,
        )
        .toArray()[0];
      if (!inflight) return [];
      const now = this.now();
      this.sql.exec("DELETE FROM screen_lease_inflight WHERE call_id = ?", callId);
      const lease = this.getLeaseRow(inflight.machine_id);
      if (!lease || lease.fence !== inflight.fence) {
        if (this.inflightCount(inflight.machine_id) === 0 && !lease) {
          this.releaseAndPromoteLocked(inflight.machine_id, now);
          return [inflight.machine_id];
        }
        return [];
      }
      if (options.readonlyOk && lease.needs_look === 1) {
        this.sql.exec(
          "UPDATE screen_leases SET needs_look = 0 WHERE machine_id = ?",
          inflight.machine_id,
        );
      }
      if (lease.release_requested === 1) {
        if (this.inflightCount(inflight.machine_id) === 0) {
          this.releaseAndPromoteLocked(inflight.machine_id, now);
          return [inflight.machine_id];
        }
        return [];
      }
      this.sql.exec(
        "UPDATE screen_leases SET last_activity_at = ?, idle_expires_at = ? WHERE machine_id = ?",
        now,
        now + this.idleMs,
        inflight.machine_id,
      );
      return [];
    });
  }

  releaseForRun(input: ScreenLeaseRun & { ended?: boolean }): string[] {
    return this.tx(() => {
      const now = this.now();
      const changed = new Set<string>();
      this.sql.exec(
        "DELETE FROM screen_lease_queue WHERE bot_id = ? AND session_id = ? AND run_id = ?",
        input.botId,
        input.sessionId,
        input.runId,
      );
      if (input.ended) {
        this.sql.exec(
          "DELETE FROM screen_lease_wakeups WHERE bot_id = ? AND session_id = ? AND run_id = ?",
          input.botId,
          input.sessionId,
          input.runId,
        );
      } else {
        // Also drop any stale grant/holder_changed wakeup for a paused/stopped run.
        this.sql.exec(
          "DELETE FROM screen_lease_wakeups WHERE bot_id = ? AND session_id = ? AND run_id = ? AND kind IN ('granted', 'holder_changed')",
          input.botId,
          input.sessionId,
          input.runId,
        );
      }
      const held = this.sql
        .exec<{ machine_id: string }>(
          "SELECT machine_id FROM screen_leases WHERE bot_id = ? AND session_id = ? AND run_id = ?",
          input.botId,
          input.sessionId,
          input.runId,
        )
        .toArray();
      for (const lease of held) {
        if (this.inflightCount(lease.machine_id) > 0) {
          this.sql.exec(
            "UPDATE screen_leases SET release_requested = 1 WHERE machine_id = ?",
            lease.machine_id,
          );
        } else {
          this.releaseAndPromoteLocked(lease.machine_id, now);
          changed.add(lease.machine_id);
        }
      }
      return [...changed];
    });
  }

  /**
   * Finding 5: releases held leases for a run that parked for an approval or
   * secret, while leaving any queued waits on other computers intact.
   */
  releaseHeldForRun(input: ScreenLeaseRun): string[] {
    return this.tx(() => {
      const now = this.now();
      const changed = new Set<string>();
      const held = this.sql
        .exec<{ machine_id: string }>(
          "SELECT machine_id FROM screen_leases WHERE bot_id = ? AND session_id = ? AND run_id = ?",
          input.botId,
          input.sessionId,
          input.runId,
        )
        .toArray();
      for (const lease of held) {
        if (this.inflightCount(lease.machine_id) > 0) {
          this.sql.exec(
            "UPDATE screen_leases SET release_requested = 1 WHERE machine_id = ?",
            lease.machine_id,
          );
        } else {
          this.releaseAndPromoteLocked(lease.machine_id, now);
          changed.add(lease.machine_id);
        }
      }
      return [...changed];
    });
  }

  /** Cleans up leases, queue entries and wakeups left by runs that no longer exist. */
  clearStaleForBot(botId: string, activeRunIds: readonly string[]): string[] {
    return this.tx(() => {
      const now = this.now();
      const active = new Set(activeRunIds);
      const changed = new Set<string>();
      const queued = this.sql
        .exec<{ seq: number; run_id: string }>(
          "SELECT seq, run_id FROM screen_lease_queue WHERE bot_id = ?",
          botId,
        )
        .toArray();
      for (const row of queued) {
        if (!active.has(row.run_id)) {
          this.sql.exec("DELETE FROM screen_lease_queue WHERE seq = ?", row.seq);
        }
      }
      const wakeups = this.sql
        .exec<{ id: string; run_id: string }>(
          "SELECT id, run_id FROM screen_lease_wakeups WHERE bot_id = ?",
          botId,
        )
        .toArray();
      for (const row of wakeups) {
        if (!active.has(row.run_id)) {
          this.sql.exec("DELETE FROM screen_lease_wakeups WHERE id = ?", row.id);
        }
      }
      const held = this.sql
        .exec<{ machine_id: string; run_id: string }>(
          "SELECT machine_id, run_id FROM screen_leases WHERE bot_id = ?",
          botId,
        )
        .toArray();
      for (const lease of held) {
        if (active.has(lease.run_id)) continue;
        if (this.inflightCount(lease.machine_id) > 0) {
          this.sql.exec(
            "UPDATE screen_leases SET release_requested = 1 WHERE machine_id = ?",
            lease.machine_id,
          );
        } else {
          this.releaseAndPromoteLocked(lease.machine_id, now);
          changed.add(lease.machine_id);
        }
      }
      return [...changed];
    });
  }

  releaseForBot(botId: string): string[] {
    return this.tx(() => {
      const now = this.now();
      const changed = new Set<string>();
      this.sql.exec("DELETE FROM screen_lease_queue WHERE bot_id = ?", botId);
      this.sql.exec("DELETE FROM screen_lease_wakeups WHERE bot_id = ?", botId);
      const held = this.sql
        .exec<{ machine_id: string }>(
          "SELECT machine_id FROM screen_leases WHERE bot_id = ?",
          botId,
        )
        .toArray();
      for (const lease of held) {
        // Finding 3: keep in-flight calls blocking the screen until result or deadline.
        if (this.inflightCount(lease.machine_id) > 0) {
          this.sql.exec(
            "UPDATE screen_leases SET release_requested = 1 WHERE machine_id = ?",
            lease.machine_id,
          );
        } else {
          this.releaseAndPromoteLocked(lease.machine_id, now);
          changed.add(lease.machine_id);
        }
      }
      return [...changed];
    });
  }

  releaseMachine(machineId: string, reason: "offline" | "revoked"): string[] {
    return this.tx(() => {
      const changed = new Set<string>();
      this.clearOfflineMachineLocked(machineId, reason, this.now(), changed);
      return [...changed];
    });
  }

  revokeDisallowedBots(machineId: string, allowedBotIds: readonly string[]): string[] {
    return this.tx(() => {
      const now = this.now();
      const allowed = new Set(allowedBotIds);
      const changed = new Set<string>();
      const waiters = this.sql
        .exec<QueueRow>(
          "SELECT * FROM screen_lease_queue WHERE machine_id = ? ORDER BY seq ASC",
          machineId,
        )
        .toArray();
      for (const waiter of waiters) {
        if (allowed.has(waiter.bot_id)) continue;
        this.sql.exec("DELETE FROM screen_lease_queue WHERE seq = ?", waiter.seq);
        this.enqueueWakeup({
          machineId,
          botId: waiter.bot_id,
          sessionId: waiter.session_id,
          runId: waiter.run_id,
          kind: "offline",
          reason: "access_denied",
          now,
        });
      }
      const lease = this.getLeaseRow(machineId);
      if (lease && !allowed.has(lease.bot_id)) {
        if (this.inflightCount(machineId) > 0) {
          this.sql.exec(
            "UPDATE screen_leases SET release_requested = 1 WHERE machine_id = ?",
            machineId,
          );
        } else {
          this.releaseAndPromoteLocked(machineId, now);
          changed.add(machineId);
        }
      }
      return [...changed];
    });
  }

  getWaitStatus(machineId: string, run: ScreenLeaseRun): ScreenWaitStatus {
    return this.tx(() => {
      const now = this.now();
      const lease = this.getLeaseRow(machineId);
      if (lease && sameRun(run, lease) && lease.release_requested === 0) {
        return {
          status: "holding",
          fence: lease.fence,
          needsLook: lease.needs_look === 1,
          idleExpiresAt: lease.idle_expires_at,
          holder: rowToHolder(lease),
        };
      }
      const queued = this.sql
        .exec<QueueRow>(
          "SELECT * FROM screen_lease_queue WHERE machine_id = ? AND bot_id = ? AND session_id = ? AND run_id = ?",
          machineId,
          run.botId,
          run.sessionId,
          run.runId,
        )
        .toArray()[0];
      if (queued && queued.expires_at > now) {
        return {
          status: "waiting",
          holder: lease ? rowToHolder(lease) : null,
          expiresAt: queued.expires_at,
        };
      }
      return { status: "gone" };
    });
  }

  releaseIfMatch(machineId: string, run: ScreenLeaseRun, fence: number): string[] {
    return this.tx(() => {
      const now = this.now();
      const lease = this.getLeaseRow(machineId);
      if (!lease || !sameRun(run, lease) || lease.fence !== fence) return [];
      if (this.inflightCount(machineId) > 0) {
        this.sql.exec(
          "UPDATE screen_leases SET release_requested = 1 WHERE machine_id = ?",
          machineId,
        );
        return [];
      }
      this.releaseAndPromoteLocked(machineId, now);
      return [machineId];
    });
  }

  nextAlarmAt(): number | null {
    const candidates: number[] = [];
    const idle = this.sql
      .exec<{ at: number | null }>(
        `SELECT MIN(l.idle_expires_at) AS at
           FROM screen_leases l
          WHERE NOT EXISTS (
            SELECT 1 FROM screen_lease_inflight i
             WHERE i.machine_id = l.machine_id
          )`,
      )
      .toArray()[0]?.at;
    if (typeof idle === "number") candidates.push(idle);

    const offline = this.sql
      .exec<{ at: number | null }>(
        "SELECT MIN(offline_clear_at) AS at FROM screen_lease_fences WHERE offline_clear_at IS NOT NULL",
      )
      .toArray()[0]?.at;
    if (typeof offline === "number") candidates.push(offline);

    const queue = this.sql
      .exec<{ at: number | null }>("SELECT MIN(expires_at) AS at FROM screen_lease_queue")
      .toArray()[0]?.at;
    if (typeof queue === "number") candidates.push(queue);

    const inflight = this.sql
      .exec<{ at: number | null }>("SELECT MIN(deadline_at) AS at FROM screen_lease_inflight")
      .toArray()[0]?.at;
    if (typeof inflight === "number") candidates.push(inflight);

    const wakeup = this.sql
      .exec<{ at: number | null }>("SELECT MIN(next_attempt_at) AS at FROM screen_lease_wakeups")
      .toArray()[0]?.at;
    if (typeof wakeup === "number") candidates.push(Math.max(this.now(), wakeup));

    return candidates.length > 0 ? Math.min(...candidates) : null;
  }
}
