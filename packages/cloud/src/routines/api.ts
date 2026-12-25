import type { ApiRoutine, ApiRoutineOutcome } from "@tinybots/protocol";
import type { RoutineRecord } from "../hub/store";
import { describeNextRun, describeRoutineSchedule } from "./schedule";

export function normalizedLastOutcome(record: RoutineRecord): ApiRoutineOutcome | null {
  if (
    record.lastOutcome === "finished" ||
    record.lastOutcome === "failed" ||
    record.lastOutcome === "skipped" ||
    record.lastOutcome === "skipped_machine_offline"
  ) {
    return record.lastOutcome;
  }
  if (
    record.lastStatus === "finished" ||
    record.lastStatus === "failed" ||
    record.lastStatus === "skipped" ||
    record.lastStatus === "skipped_machine_offline"
  ) {
    return record.lastStatus;
  }
  return null;
}

export function toApiRoutine(record: RoutineRecord): ApiRoutine {
  const enabled = record.enabled;
  return {
    id: record.id,
    botId: record.botId,
    name: record.name,
    schedule: record.schedule,
    scheduleText: describeRoutineSchedule(record.schedule, record.timezone),
    timeZone: record.timezone,
    prompt: record.prompt,
    enabled,
    nextRunAt: enabled ? record.nextRunAt : null,
    lastRunAt: record.lastRunAt,
    lastOutcome: normalizedLastOutcome(record),
    lastReason: record.lastReason,
    sessionId: record.sessionId,
    createdAt: record.createdAt,
    cancelledAt: record.cancelledAt,
    missedAt: record.missedAt,
  };
}

function routineLastOutcomeText(record: RoutineRecord): string {
  if (record.lastOutcome === "skipped_machine_offline") {
    return `finished, but ${record.lastReason ?? "a computer was offline"}`;
  }
  const outcome = record.lastOutcome ?? "unknown";
  return record.lastReason ? `${outcome}: ${record.lastReason}` : outcome;
}

export function routineToolText(record: RoutineRecord): string {
  const scheduleText = describeRoutineSchedule(record.schedule, record.timezone);
  const next = record.enabled
    ? `Next run: ${describeNextRun(record.nextRunAt, record.timezone)}.`
    : "Paused.";
  const last = record.lastRunAt
    ? ` Last run: ${describeNextRun(record.lastRunAt, record.timezone)} (${routineLastOutcomeText(record)}).`
    : "";
  return `${record.name} (id ${record.id}): ${scheduleText}. ${next}${last}`;
}

export function isRoutineOutcome(value: unknown): value is ApiRoutineOutcome {
  return (
    value === "finished" ||
    value === "failed" ||
    value === "skipped" ||
    value === "skipped_machine_offline"
  );
}
