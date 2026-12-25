/**
 * Shared routine API types. Worker-free so both the cloud Worker and web app
 * can import them from `@tinybots/protocol`.
 */

/** Local wall-clock schedule kinds. All times use 24-hour "HH:MM". */
export type ApiRoutineSchedule =
  | { kind: "once"; at: number }
  | { kind: "daily"; time: string }
  | { kind: "weekdays"; days: number[]; time: string }
  | { kind: "monthly"; day: number; time: string }
  | { kind: "every"; minutes: number };

export const API_ROUTINE_OUTCOMES = [
  "finished",
  "failed",
  "skipped",
  "skipped_machine_offline",
] as const;
export type ApiRoutineOutcome = (typeof API_ROUTINE_OUTCOMES)[number];

export const API_ROUTINE_ACTIONS = [
  "created",
  "updated",
  "paused",
  "resumed",
  "deleted",
] as const;
export type ApiRoutineAction = (typeof API_ROUTINE_ACTIONS)[number];

export interface ApiRoutine {
  id: string;
  botId: string;
  name: string;
  schedule: ApiRoutineSchedule | null;
  /** The schedule in plain words, e.g. "every weekday at 08:00". */
  scheduleText: string;
  /** The owner's IANA time zone stored with the routine. */
  timeZone: string;
  prompt: string;
  enabled: boolean;
  nextRunAt: number | null;
  lastRunAt: number | null;
  lastOutcome: ApiRoutineOutcome | null;
  lastReason: string | null;
  sessionId: string | null;
  createdAt: number;
  /** Set while a one-time task is cancelled and can still be brought back. */
  cancelledAt?: number | null;
  /** Set when a one-time task never started; `lastReason` says why. */
  missedAt?: number | null;
}

export interface ApiCreateRoutineRequest {
  name: string;
  schedule: ApiRoutineSchedule;
  prompt: string;
  /** Owner IANA time zone; defaults to UTC. */
  timeZone?: string;
}

export interface ApiUpdateRoutineRequest {
  name?: string;
  schedule?: ApiRoutineSchedule;
  prompt?: string;
  timeZone?: string;
  enabled?: boolean;
}

export interface ApiRunRoutineResult {
  started: boolean;
  routine: ApiRoutine;
  runId?: string;
  sessionId?: string;
  reason?: string;
}
