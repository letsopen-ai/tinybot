import type { Env } from "../env";
import {
  BUSY_RETRY_MS,
  BUSY_WAIT_LIMIT_MS,
  HubError,
  START_RETRY_LIMIT,
  START_RETRY_MS,
  type HubStore,
  type RoutineRecord,
} from "../hub/store";
import { nextRoutineRunAfterOccurrence } from "./schedule";

export interface RoutineStartInput {
  botId: string;
  routineId: string;
  routineName: string;
  occurrenceKey: string;
  scheduledFor: number;
  prompt: string;
  /** Who wrote the prompt; null when that was never recorded. */
  promptAuthor?: "bot" | "owner" | null;
  timeZone: string;
  sessionId: string;
  sessionTitle: string;
}

export type RoutineStartResult =
  | { status: "started"; runId: string; sessionId: string }
  | { status: "busy" }
  | { status: "temporary"; reason: string }
  | { status: "failed"; reason: string };

export interface RoutineEventRpc {
  recordRoutineEvent(input: Record<string, unknown>): Promise<void>;
}

interface BotRoutineRpc extends RoutineEventRpc {
  startRoutineRun(input: RoutineStartInput): Promise<RoutineStartResult>;
}

export interface RoutineSchedulerDeps {
  store: HubStore;
  env: Env;
  storage: DurableObjectStorage;
  now(): number;
  /** Best-effort push when a routine fails before or after starting. */
  notifyOutcome?: (input: {
    botId: string;
    sessionId: string;
    runId: string;
    origin: "routine";
    outcome: "failed";
    reason?: string | null;
  }) => void;
}

export interface RunRoutineNowResult {
  started: boolean;
  routine: RoutineRecord;
  runId?: string;
  sessionId?: string;
  reason?: string;
}

export function routineOccurrenceKey(routineId: string, scheduledFor: number): string {
  return `${routineId}:${scheduledFor}`;
}

const MISSED_LIMIT_MS = 60 * 60 * 1000;

function shortReason(value: unknown, fallback: string): string {
  const text = typeof value === "string" ? value.replace(/\s+/g, " ").trim() : "";
  return (text || fallback).slice(0, 200);
}

export class RoutineScheduler {
  readonly #store: HubStore;
  readonly #env: Env;
  readonly #storage: DurableObjectStorage;
  readonly #now: () => number;
  readonly #notifyOutcome: RoutineSchedulerDeps["notifyOutcome"];

  constructor(deps: RoutineSchedulerDeps) {
    this.#store = deps.store;
    this.#env = deps.env;
    this.#storage = deps.storage;
    this.#now = deps.now;
    this.#notifyOutcome = deps.notifyOutcome;
  }

  #botStub(botId: string): BotRoutineRpc {
    return this.#env.BOT.get(this.#env.BOT.idFromName(botId)) as unknown as BotRoutineRpc;
  }

  async #emit(botId: string, data: Record<string, unknown>): Promise<void> {
    if (!this.#store.getBot(botId)) return;
    try {
      await this.#botStub(botId).recordRoutineEvent(data);
    } catch {
      // A missing or busy bot DO must not stop the schedule itself.
    }
  }

  #ensureSession(routine: RoutineRecord): RoutineRecord {
    if (routine.sessionId) {
      const existing = this.#store.getSession(routine.sessionId);
      if (existing && existing.botId === routine.botId) return routine;
    }
    const session = this.#store.createSession({
      botId: routine.botId,
      title: routine.name,
    });
    return this.#store.updateRoutine(routine.id, { sessionId: session.id });
  }

  #nextRunAt(routine: RoutineRecord, scheduledFor: number, now: number): number | null {
    if (!routine.schedule) return null;
    return nextRoutineRunAfterOccurrence(
      routine.schedule,
      routine.timezone,
      scheduledFor,
      now,
    );
  }

  /**
   * The next time after `used` was used up. The owner may have picked another
   * time, or paused it, while the start was in flight; that stays.
   */
  #advance(id: string, used: number | null, next: number | null): number | null {
    const current = this.#store.getRoutine(id)?.nextRunAt ?? null;
    return current === used ? next : current;
  }

  async #settle(
    routine: RoutineRecord,
    occurrenceKey: string,
    scheduledFor: number,
    status: "failed" | "skipped",
    reason: string,
    now: number,
    advance: boolean,
  ): Promise<RoutineRecord | null> {
    let updated: RoutineRecord | null = null;
    try {
      if (!this.#store.getRoutine(routine.id)) return null;
      const existing = this.#store.getRoutineOccurrence(occurrenceKey);
      if (!existing) {
        this.#store.createRoutineOccurrence({
          occurrenceKey,
          routineId: routine.id,
          botId: routine.botId,
          scheduledFor,
          status,
          firstAttemptAt: now,
        });
      }
      updated = this.#store.markRoutineRun(routine.id, {
        lastRunAt: scheduledFor,
        lastStatus: status,
        nextRunAt: this.#advance(
          routine.id,
          scheduledFor,
          advance ? this.#nextRunAt(routine, scheduledFor, now) : scheduledFor,
        ),
        lastOutcome: status,
        lastReason: reason,
        // A one-time task that never started stays listed, with this reason,
        // unless the owner has just given it another time.
        ...(routine.schedule?.kind === "once" &&
        this.#store.getRoutine(routine.id)?.nextRunAt === scheduledFor
          ? { missedAt: now }
          : {}),
      });
      this.#store.finishRoutineOccurrence({
        occurrenceKey,
        routineId: routine.id,
        status,
        reason,
      });
    } catch {
      return null;
    }
    await this.#emit(routine.botId, {
      type: "routine.fired",
      routineId: routine.id,
      sessionId: routine.sessionId,
      scheduledFor,
      status,
      reason,
    });
    if (status === "failed") {
      try {
        this.#notifyOutcome?.({
          botId: routine.botId,
          sessionId: routine.sessionId ?? "",
          runId: `routine-${occurrenceKey}`,
          origin: "routine",
          outcome: "failed",
          reason,
        });
      } catch {
        // Notifications are best effort.
      }
    }
    return updated;
  }

  async #processRoutine(initial: RoutineRecord, now: number): Promise<void> {
    if (!initial.enabled || initial.nextRunAt === null) return;
    const scheduledFor = initial.nextRunAt;
    if (scheduledFor > now) return;
    let routine = initial;
    const occurrenceKey = routineOccurrenceKey(routine.id, scheduledFor);
    let occurrence = this.#store.getRoutineOccurrence(occurrenceKey);

    // Reconcile a crash between accepting/recording an occurrence and advancing
    // the routine row.
    if (
      occurrence &&
      (occurrence.status === "finished" ||
        occurrence.status === "failed" ||
        occurrence.status === "skipped" ||
        occurrence.status === "skipped_machine_offline")
    ) {
      const nextRunAt = this.#nextRunAt(routine, scheduledFor, now);
      try {
        this.#store.markRoutineRun(routine.id, {
          lastRunAt: scheduledFor,
          lastStatus: occurrence.status,
          nextRunAt,
          lastOutcome: occurrence.status,
          lastReason: occurrence.reason,
        });
      } catch {
        // Routine may have been deleted concurrently.
      }
      return;
    }
    if (occurrence && occurrence.status === "started") {
      const nextRunAt = this.#nextRunAt(routine, scheduledFor, now);
      try {
        this.#store.markRoutineRun(routine.id, {
          lastRunAt: scheduledFor,
          lastStatus: "started",
          nextRunAt,
        });
      } catch {
        // Routine may have been deleted concurrently.
      }
      return;
    }
    if (
      occurrence &&
      (occurrence.status === "waiting_busy" || occurrence.status === "retrying") &&
      occurrence.retryAt !== null &&
      occurrence.retryAt > now
    ) {
      return;
    }

    // The Hub was down for this occurrence. Run one missed occurrence if it is
    // under an hour late; otherwise skip it and never build a backlog.
    const firstAttempt = !occurrence || occurrence.attempts === 0;
    if (firstAttempt && now - scheduledFor >= MISSED_LIMIT_MS) {
      await this.#settle(
        routine,
        occurrenceKey,
        scheduledFor,
        "skipped",
        "missed by more than an hour",
        now,
        true,
      );
      return;
    }

    if (!this.#store.getBot(routine.botId)) {
      this.#store.deleteRoutine(routine.id);
      return;
    }

    if (!occurrence) {
      occurrence = this.#store.createRoutineOccurrence({
        occurrenceKey,
        routineId: routine.id,
        botId: routine.botId,
        scheduledFor,
        status: "pending",
        firstAttemptAt: now,
      });
    }

    // Marks the start as in flight, so a cancel can not race it.
    if (occurrence.status !== "pending") {
      occurrence = this.#store.updateRoutineOccurrence(occurrenceKey, { status: "pending" });
    }

    let result: RoutineStartResult;
    try {
      routine = this.#ensureSession(routine);
      const session = routine.sessionId ? this.#store.getSession(routine.sessionId) : null;
      if (!session) {
        await this.#settle(
          routine,
          occurrenceKey,
          scheduledFor,
          "failed",
          "routine session could not be created",
          now,
          true,
        );
        return;
      }
      result = await this.#botStub(routine.botId).startRoutineRun({
        botId: routine.botId,
        routineId: routine.id,
        routineName: routine.name,
        occurrenceKey,
        scheduledFor,
        prompt: routine.prompt,
        promptAuthor: routine.promptAuthor,
        timeZone: routine.timezone,
        sessionId: session.id,
        sessionTitle: session.title,
      });
    } catch (error) {
      const reason = shortReason(
        error instanceof Error ? error.message : undefined,
        "could not start the run",
      );
      const attempts = occurrence.attempts + 1;
      if (attempts < START_RETRY_LIMIT) {
        this.#store.updateRoutineOccurrence(occurrenceKey, {
          status: "retrying",
          attempts,
          retryAt: now + START_RETRY_MS,
          reason,
        });
        return;
      }
      await this.#settle(routine, occurrenceKey, scheduledFor, "failed", reason, now, true);
      return;
    }

    if (result.status === "started") {
      const nextRunAt = this.#advance(
        routine.id,
        scheduledFor,
        this.#nextRunAt(routine, scheduledFor, now),
      );
      const updatedOccurrence = this.#store.updateRoutineOccurrence(occurrenceKey, {
        status: "started",
        attempts: occurrence.attempts + 1,
        runId: result.runId,
        retryAt: null,
        reason: null,
      });
      try {
        this.#store.markRoutineRun(routine.id, {
          lastRunAt: scheduledFor,
          lastStatus: "started",
          nextRunAt,
        });
      } catch {
        // Routine deleted while the run started; the bot run still finishes.
      }
      void updatedOccurrence;
      await this.#emit(routine.botId, {
        type: "routine.fired",
        routineId: routine.id,
        sessionId: result.sessionId,
        scheduledFor,
        status: "started",
        runId: result.runId,
      });
      return;
    }

    if (result.status === "busy") {
      const attempts = occurrence.attempts + 1;
      const deadline = occurrence.firstAttemptAt + BUSY_WAIT_LIMIT_MS;
      if (now >= deadline) {
        await this.#settle(
          routine,
          occurrenceKey,
          scheduledFor,
          "skipped",
          "bot was busy",
          now,
          true,
        );
        return;
      }
      this.#store.updateRoutineOccurrence(occurrenceKey, {
        status: "waiting_busy",
        attempts,
        retryAt: now + BUSY_RETRY_MS,
      });
      return;
    }

    if (result.status === "temporary") {
      const attempts = occurrence.attempts + 1;
      const reason = shortReason(result.reason, "could not start the run");
      if (attempts < START_RETRY_LIMIT) {
        this.#store.updateRoutineOccurrence(occurrenceKey, {
          status: "retrying",
          attempts,
          retryAt: now + START_RETRY_MS,
          reason,
        });
        return;
      }
      await this.#settle(routine, occurrenceKey, scheduledFor, "failed", reason, now, true);
      return;
    }

    await this.#settle(
      routine,
      occurrenceKey,
      scheduledFor,
      "failed",
      shortReason(result.reason, "could not start the run"),
      now,
      true,
    );
  }

  async tick(now = this.#now()): Promise<void> {
    const candidates = this.#store.listRoutines().filter((routine) => routine.enabled);
    for (const candidate of candidates) {
      // Re-read just before processing: a routine may have been paused, edited
      // or deleted while an earlier bot call was awaited.
      const routine = this.#store.getRoutine(candidate.id);
      if (!routine || !routine.enabled || routine.nextRunAt === null) continue;
      try {
        await this.#processRoutine(routine, now);
      } catch {
        // One broken routine must never stop the others.
      }
    }
  }

  async alarm(): Promise<void> {
    await this.tick(this.#now());
    await this.rearm();
  }

  /** Earliest routine alarm deadline, or null when no routine is scheduled. */
  nextAlarmAt(): number | null {
    let earliest: number | null = null;
    for (const routine of this.#store.listRoutines()) {
      if (!routine.enabled || routine.nextRunAt === null) continue;
      let at = routine.nextRunAt;
      const occurrence = this.#store.getRoutineOccurrence(
        routineOccurrenceKey(routine.id, routine.nextRunAt),
      );
      if (
        occurrence &&
        (occurrence.status === "waiting_busy" || occurrence.status === "retrying") &&
        occurrence.retryAt !== null
      ) {
        at = Math.max(at, occurrence.retryAt);
      } else if (
        occurrence &&
        (occurrence.status === "finished" ||
          occurrence.status === "failed" ||
          occurrence.status === "skipped" ||
          occurrence.status === "skipped_machine_offline" ||
          occurrence.status === "started")
      ) {
        // A settled/started occurrence whose routine row was not advanced waits
        // for the next alarm to reconcile immediately.
        at = this.#now();
      }
      if (earliest === null || at < earliest) earliest = at;
    }
    return earliest;
  }

  async rearm(): Promise<void> {
    const earliest = this.nextAlarmAt();
    if (earliest !== null) {
      await this.#storage.setAlarm(earliest);
    }
  }

  async runNow(routineId: string): Promise<RunRoutineNowResult> {
    const now = this.#now();
    let routine = this.#store.getRoutine(routineId);
    if (!routine) {
      throw new HubError("routine_not_found", `routine ${routineId} does not exist`);
    }
    if (routine.cancelledAt !== null) {
      throw new HubError("routine_invalid", "this task is cancelled; bring it back first");
    }
    if (!this.#store.getBot(routine.botId)) {
      this.#store.deleteRoutine(routine.id);
      throw new HubError("routine_not_found", `routine ${routineId} does not exist`);
    }
    // Running a waiting one-time task early uses up its one occurrence: the bot
    // accepts an occurrence key once, so the scheduled time can not run it again.
    const early = routine.schedule?.kind === "once" && routine.nextRunAt !== null;
    const usedAt = routine.nextRunAt;
    const occurrenceKey = routineOccurrenceKey(routine.id, early ? usedAt! : now);
    let previous = this.#store.getRoutineOccurrence(occurrenceKey);
    if (previous && previous.status === "started" && previous.runId) {
      return {
        started: true,
        routine,
        runId: previous.runId,
        sessionId: routine.sessionId ?? undefined,
      };
    }
    const before = previous;
    if (!previous) {
      previous = this.#store.createRoutineOccurrence({
        occurrenceKey,
        routineId: routine.id,
        botId: routine.botId,
        scheduledFor: now,
        status: "pending",
        firstAttemptAt: now,
      });
    } else if (previous.status === "waiting_busy" || previous.status === "retrying") {
      // Marks the start as in flight, so a cancel can not race it.
      this.#store.updateRoutineOccurrence(occurrenceKey, { status: "pending" });
    }
    // Not started: the task keeps its time, and its place in the queue.
    const putBack = () => {
      if (!before) this.#store.deleteRoutineOccurrence(occurrenceKey);
      else if (this.#store.getRoutineOccurrence(occurrenceKey)?.status === "pending") {
        this.#store.updateRoutineOccurrence(occurrenceKey, { status: before.status });
      }
    };
    try {
      routine = this.#ensureSession(routine);
      const session = routine.sessionId ? this.#store.getSession(routine.sessionId) : null;
      if (!session) throw new Error("routine session could not be created");
      const result = await this.#botStub(routine.botId).startRoutineRun({
        botId: routine.botId,
        routineId: routine.id,
        routineName: routine.name,
        occurrenceKey,
        scheduledFor: now,
        prompt: routine.prompt,
        promptAuthor: routine.promptAuthor,
        timeZone: routine.timezone,
        sessionId: session.id,
        sessionTitle: session.title,
      });
      if (result.status === "started") {
        this.#store.updateRoutineOccurrence(occurrenceKey, {
          status: "started",
          attempts: previous.attempts + 1,
          runId: result.runId,
        });
        this.#store.markRoutineRun(routine.id, {
          lastRunAt: now,
          lastStatus: "started",
          nextRunAt: this.#advance(routine.id, usedAt, early ? null : usedAt),
          missedAt: null,
        });
        await this.#emit(routine.botId, {
          type: "routine.fired",
          routineId: routine.id,
          sessionId: result.sessionId,
          scheduledFor: now,
          status: "started",
          runId: result.runId,
        });
        return {
          started: true,
          routine: this.#store.getRoutine(routine.id) ?? routine,
          runId: result.runId,
          sessionId: result.sessionId,
        };
      }
      if (early) {
        putBack();
        return {
          started: false,
          routine,
          reason:
            result.status === "busy"
              ? "bot_busy"
              : shortReason(result.reason, "could not start the run"),
        };
      }
      if (result.status === "busy") {
        this.#store.updateRoutineOccurrence(occurrenceKey, {
          status: "skipped",
          reason: "bot was busy",
          attempts: previous.attempts + 1,
        });
        return { started: false, routine, reason: "bot_busy" };
      }
      const reason = shortReason(result.reason, "could not start the run");
      try {
        this.#store.markRoutineRun(routine.id, {
          lastRunAt: now,
          lastStatus: "failed",
          lastOutcome: "failed",
          lastReason: reason,
        });
      } catch {
        // Routine may have been deleted concurrently.
      }
      this.#store.finishRoutineOccurrence({
        occurrenceKey,
        routineId: routine.id,
        status: "failed",
        reason,
      });
      const updated = this.#store.getRoutine(routine.id) ?? routine;
      await this.#emit(routine.botId, {
        type: "routine.fired",
        routineId: routine.id,
        sessionId: routine.sessionId,
        scheduledFor: now,
        status: "failed",
        reason,
      });
      try {
        this.#notifyOutcome?.({
          botId: routine.botId,
          sessionId: routine.sessionId ?? "",
          runId: `routine-${occurrenceKey}`,
          origin: "routine",
          outcome: "failed",
          reason,
        });
      } catch {
        // Notifications are best effort.
      }
      return { started: false, routine: updated, reason };
    } catch (error) {
      const reason = shortReason(
        error instanceof Error ? error.message : undefined,
        "could not start the run",
      );
      if (!this.#store.getRoutine(routine.id)) throw error;
      if (early) {
        putBack();
        return { started: false, routine, reason };
      }
      try {
        this.#store.markRoutineRun(routine.id, {
          lastRunAt: now,
          lastStatus: "failed",
          lastOutcome: "failed",
          lastReason: reason,
        });
      } catch {
        // Routine may have been deleted concurrently.
      }
      this.#store.finishRoutineOccurrence({
        occurrenceKey,
        routineId: routine.id,
        status: "failed",
        reason,
      });
      const updated = this.#store.getRoutine(routine.id) ?? routine;
      try {
        this.#notifyOutcome?.({
          botId: routine.botId,
          sessionId: routine.sessionId ?? "",
          runId: `routine-${occurrenceKey}`,
          origin: "routine",
          outcome: "failed",
          reason,
        });
      } catch {
        // Notifications are best effort.
      }
      return { started: false, routine: updated, reason };
    }
  }
}
