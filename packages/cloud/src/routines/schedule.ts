import type { ApiRoutineSchedule } from "@tinybots/protocol";

export class RoutineScheduleError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "RoutineScheduleError";
  }
}

export const MIN_EVERY_MINUTES = 15;

const formatters = new Map<string, Intl.DateTimeFormat>();

function formatterFor(timeZone: string): Intl.DateTimeFormat {
  let formatter = formatters.get(timeZone);
  if (!formatter) {
    formatter = new Intl.DateTimeFormat("en-US", {
      timeZone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
      hourCycle: "h23",
    });
    formatters.set(timeZone, formatter);
  }
  return formatter;
}

export function isValidTimeZone(timeZone: string): boolean {
  if (typeof timeZone !== "string" || timeZone.trim().length === 0) return false;
  try {
    formatterFor(timeZone).format(0);
    return true;
  } catch {
    return false;
  }
}

function localParts(utcMs: number, timeZone: string): {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
  second: number;
} {
  const parts = formatterFor(timeZone).formatToParts(new Date(utcMs));
  const get = (type: Intl.DateTimeFormatPartTypes): number =>
    Number(parts.find((part) => part.type === type)?.value ?? "0");
  return {
    year: get("year"),
    month: get("month"),
    day: get("day"),
    hour: get("hour") === 24 ? 0 : get("hour"),
    minute: get("minute"),
    second: get("second"),
  };
}

function localWallSeconds(utcMs: number, timeZone: string): number {
  const p = localParts(utcMs, timeZone);
  return Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second) / 1000;
}

function offsetSeconds(utcMs: number, timeZone: string): number {
  const utcSecond = Math.floor(utcMs / 1000);
  return localWallSeconds(utcSecond * 1000, timeZone) - utcSecond;
}

/**
 * Converts a local wall time in an IANA zone to the first matching UTC instant.
 *
 * A nonexistent time (spring forward) resolves to the first valid instant after
 * it, which is the transition instant. A repeated time (fall back) resolves to
 * its first occurrence, so the wall time runs once.
 */
export function zonedLocalToUtc(
  year: number,
  month: number,
  day: number,
  hour: number,
  minute: number,
  timeZone: string,
): number {
  const target = Date.UTC(year, month - 1, day, hour, minute, 0) / 1000;
  const offsets = new Set<number>();
  for (let k = -8; k <= 8; k += 1) {
    offsets.add(offsetSeconds((target + k * 6 * 3600) * 1000, timeZone));
  }
  const candidates = [...offsets].map((offset) => {
    const utc = target - offset;
    return { utc, wall: localWallSeconds(utc * 1000, timeZone) };
  });
  const exact = candidates
    .filter((candidate) => candidate.wall === target)
    .map((candidate) => candidate.utc)
    .sort((a, b) => a - b);
  if (exact.length > 0) return exact[0]! * 1000;

  // Nonexistent local time: find the first UTC second whose local wall clock is
  // at or after the requested wall time across the gap.
  const below = candidates
    .filter((candidate) => candidate.wall < target)
    .sort((a, b) => b.utc - a.utc)[0];
  const above = candidates
    .filter((candidate) => candidate.wall > target)
    .sort((a, b) => a.utc - b.utc)[0];
  if (below && above && below.utc < above.utc) {
    let lo = below.utc;
    let hi = above.utc;
    while (lo < hi) {
      const mid = Math.floor((lo + hi) / 2);
      if (localWallSeconds(mid * 1000, timeZone) < target) lo = mid + 1;
      else hi = mid;
    }
    return lo * 1000;
  }
  // Should be unreachable for real IANA zones; fall back to the earliest
  // candidate after the target.
  const chosen =
    above ??
    candidates
      .filter((candidate) => candidate.wall > target)
      .sort((a, b) => a.wall - b.wall)[0];
  if (chosen) return chosen.utc * 1000;
  const first = candidates.sort((a, b) => a.utc - b.utc)[0];
  return (first?.utc ?? target) * 1000;
}

function parseTime(value: unknown): { hour: number; minute: number; text: string } {
  if (typeof value !== "string") {
    throw new RoutineScheduleError("time must be HH:MM in 24-hour format");
  }
  const match = value.trim().match(/^(\d{1,2}):(\d{2})$/);
  if (!match) throw new RoutineScheduleError("time must be HH:MM in 24-hour format");
  const hour = Number(match[1]);
  const minute = Number(match[2]);
  if (!Number.isInteger(hour) || hour < 0 || hour > 23 || minute < 0 || minute > 59) {
    throw new RoutineScheduleError("time must be HH:MM in 24-hour format");
  }
  return { hour, minute, text: `${String(hour).padStart(2, "0")}:${String(minute).padStart(2, "0")}` };
}

const LOCAL_DATE_TIME_RE = /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})(?::(\d{2}))?$/;
const OFFSET_SUFFIX_RE = /(?:[zZ]|[+-]\d{2}:?\d{2})$/;

function parseOnceAt(rawAt: unknown, timeZone: string): number {
  if (typeof rawAt === "number") {
    if (!Number.isFinite(rawAt) || rawAt <= 0) {
      throw new RoutineScheduleError(
        "once schedule requires at as YYYY-MM-DDTHH:MM in the routine's time zone, an ISO date with an offset, or epoch milliseconds",
      );
    }
    if (rawAt < 1_000_000_000_000) {
      throw new RoutineScheduleError(
        "once schedule at numbers must be epoch milliseconds; numbers below 10^12 look like seconds, use a string time instead",
      );
    }
    return Math.floor(rawAt);
  }
  if (typeof rawAt !== "string" || rawAt.trim().length === 0) {
    throw new RoutineScheduleError(
      "once schedule requires at as YYYY-MM-DDTHH:MM in the routine's time zone, an ISO date with an offset, or epoch milliseconds",
    );
  }
  const text = rawAt.trim();
  const hasOffset = OFFSET_SUFFIX_RE.test(text);
  if (!hasOffset) {
    const local = text.match(LOCAL_DATE_TIME_RE);
    if (!local) {
      throw new RoutineScheduleError(
        "once schedule at must be YYYY-MM-DDTHH:MM in the routine's time zone, or include Z or an offset",
      );
    }
    const year = Number(local[1]);
    const month = Number(local[2]);
    const day = Number(local[3]);
    const hour = Number(local[4]);
    const minute = Number(local[5]);
    const second = local[6] === undefined ? 0 : Number(local[6]);
    if (
      month < 1 ||
      month > 12 ||
      hour < 0 ||
      hour > 23 ||
      minute < 0 ||
      minute > 59 ||
      second < 0 ||
      second > 59
    ) {
      throw new RoutineScheduleError("once schedule at has an invalid date or time");
    }
    const calendar = new Date(Date.UTC(year, month - 1, day));
    if (
      calendar.getUTCFullYear() !== year ||
      calendar.getUTCMonth() !== month - 1 ||
      calendar.getUTCDate() !== day
    ) {
      throw new RoutineScheduleError("once schedule at has an invalid date or time");
    }
    if (!isValidTimeZone(timeZone)) {
      throw new RoutineScheduleError(`unknown time zone: ${timeZone}`);
    }
    return zonedLocalToUtc(year, month, day, hour, minute, timeZone) + second * 1000;
  }
  const at = Date.parse(text);
  if (!Number.isFinite(at) || at <= 0) {
    throw new RoutineScheduleError("once schedule at is not a valid date");
  }
  return Math.floor(at);
}

/** Validates and normalises a schedule input for storage and API use. */
export function normalizeRoutineSchedule(value: unknown, timeZone = "UTC"): ApiRoutineSchedule {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new RoutineScheduleError("schedule must be an object");
  }
  const raw = value as Record<string, unknown>;
  const kind = raw.kind ?? raw.type;
  if (kind === "once") {
    return { kind: "once", at: parseOnceAt(raw.at, timeZone) };
  }
  if (kind === "daily") {
    return { kind: "daily", time: parseTime(raw.time).text };
  }
  if (kind === "weekdays") {
    const rawDays = raw.days ?? raw.weekdays;
    if (!Array.isArray(rawDays) || rawDays.length === 0) {
      throw new RoutineScheduleError("weekdays schedule requires a non-empty days array (0=Sunday..6=Saturday)");
    }
    const days = [...new Set(rawDays.map(Number))].sort((a, b) => a - b);
    if (days.some((day) => !Number.isInteger(day) || day < 0 || day > 6)) {
      throw new RoutineScheduleError("weekdays days must be integers from 0 (Sunday) to 6 (Saturday)");
    }
    return { kind: "weekdays", days, time: parseTime(raw.time).text };
  }
  if (kind === "monthly") {
    const day = Number(raw.day);
    if (!Number.isInteger(day) || day < 1 || day > 31) {
      throw new RoutineScheduleError("monthly schedule requires day from 1 to 31");
    }
    return { kind: "monthly", day, time: parseTime(raw.time).text };
  }
  if (kind === "every") {
    let minutes: number;
    if (raw.minutes !== undefined) {
      minutes = Number(raw.minutes);
    } else if (raw.hours !== undefined) {
      minutes = Number(raw.hours) * 60;
    } else {
      throw new RoutineScheduleError("every schedule requires minutes or hours");
    }
    if (!Number.isFinite(minutes) || !Number.isInteger(minutes) || minutes < MIN_EVERY_MINUTES) {
      throw new RoutineScheduleError(
        `every schedule must be at least ${MIN_EVERY_MINUTES} minutes`,
      );
    }
    return { kind: "every", minutes };
  }
  throw new RoutineScheduleError("schedule kind must be once, daily, weekdays, monthly, or every");
}

function parseCronNumber(value: string, min: number, max: number): number | null {
  if (!/^\d+$/.test(value)) return null;
  const n = Number(value);
  return Number.isInteger(n) && n >= min && n <= max ? n : null;
}

function parseCronList(value: string, min: number, max: number): number[] | null {
  const out = new Set<number>();
  for (const part of value.split(",")) {
    const range = part.match(/^(\d+)-(\d+)$/);
    if (range) {
      const start = parseCronNumber(range[1]!, min, max);
      const end = parseCronNumber(range[2]!, min, max);
      if (start === null || end === null || start > end) return null;
      for (let n = start; n <= end; n += 1) out.add(n);
      continue;
    }
    const single = parseCronNumber(part, min, max);
    if (single === null) return null;
    out.add(single);
  }
  return [...out].sort((a, b) => a - b);
}

/**
 * Best-effort parser for legacy five-field cron rows created before structured
 * schedules existed. Supports daily, weekday and monthly forms.
 */
export function parseLegacyCron(cron: string): ApiRoutineSchedule | null {
  const fields = cron.trim().split(/\s+/);
  if (fields.length !== 5) return null;
  const [minuteRaw, hourRaw, domRaw, monthRaw, dowRaw] = fields as [
    string,
    string,
    string,
    string,
    string,
  ];
  const minute = parseCronNumber(minuteRaw, 0, 59);
  const hour = parseCronNumber(hourRaw, 0, 23);
  if (minute === null || hour === null || monthRaw !== "*") return null;
  const time = `${String(hour).padStart(2, "0")}:${String(minute).padStart(2, "0")}`;
  if (domRaw === "*" && dowRaw === "*") return { kind: "daily", time };
  if (domRaw === "*" && dowRaw !== "*") {
    const rawDays = parseCronList(dowRaw, 0, 7);
    if (!rawDays) return null;
    const days = [...new Set(rawDays.map((day) => (day === 7 ? 0 : day)))].sort((a, b) => a - b);
    return { kind: "weekdays", days, time };
  }
  if (dowRaw === "*" && domRaw !== "*") {
    const day = parseCronNumber(domRaw, 1, 31);
    if (day === null) return null;
    return { kind: "monthly", day, time };
  }
  return null;
}

export function parseStoredSchedule(scheduleJson: string | null): ApiRoutineSchedule | null {
  if (!scheduleJson) return null;
  try {
    return normalizeRoutineSchedule(JSON.parse(scheduleJson));
  } catch {
    return null;
  }
}

export interface LocalDateParts {
  year: number;
  month: number;
  day: number;
}

export function localDateOf(utcMs: number, timeZone: string): LocalDateParts {
  const p = localParts(utcMs, timeZone);
  return { year: p.year, month: p.month, day: p.day };
}

function addDays(date: LocalDateParts, days: number): LocalDateParts {
  const d = new Date(Date.UTC(date.year, date.month - 1, date.day + days));
  return { year: d.getUTCFullYear(), month: d.getUTCMonth() + 1, day: d.getUTCDate() };
}

function weekdayOf(date: LocalDateParts): number {
  return new Date(Date.UTC(date.year, date.month - 1, date.day)).getUTCDay();
}

function daysInMonth(year: number, month: number): number {
  return new Date(Date.UTC(year, month, 0)).getUTCDate();
}

/** Next occurrence strictly after `afterMs`, or null for a past one-off. */
export function nextRoutineRun(
  schedule: ApiRoutineSchedule,
  timeZone: string,
  afterMs: number,
): number | null {
  if (!isValidTimeZone(timeZone)) {
    throw new RoutineScheduleError(`unknown time zone: ${timeZone}`);
  }
  switch (schedule.kind) {
    case "once":
      return schedule.at > afterMs ? schedule.at : null;
    case "every":
      return afterMs + schedule.minutes * 60_000;
    case "daily": {
      const { hour, minute } = parseTime(schedule.time);
      let date = localDateOf(afterMs, timeZone);
      for (let i = 0; i < 3; i += 1) {
        const candidate = zonedLocalToUtc(date.year, date.month, date.day, hour, minute, timeZone);
        if (candidate > afterMs) return candidate;
        date = addDays(date, 1);
      }
      return null;
    }
    case "weekdays": {
      const { hour, minute } = parseTime(schedule.time);
      const allowed = new Set(schedule.days);
      let date = localDateOf(afterMs, timeZone);
      for (let i = 0; i < 15; i += 1) {
        if (allowed.has(weekdayOf(date))) {
          const candidate = zonedLocalToUtc(date.year, date.month, date.day, hour, minute, timeZone);
          if (candidate > afterMs) return candidate;
        }
        date = addDays(date, 1);
      }
      return null;
    }
    case "monthly": {
      const { hour, minute } = parseTime(schedule.time);
      const local = localDateOf(afterMs, timeZone);
      let year = local.year;
      let month = local.month;
      for (let i = 0; i < 14; i += 1) {
        if (schedule.day <= daysInMonth(year, month)) {
          const candidate = zonedLocalToUtc(year, month, schedule.day, hour, minute, timeZone);
          if (candidate > afterMs) return candidate;
        }
        month += 1;
        if (month > 12) {
          month = 1;
          year += 1;
        }
      }
      return null;
    }
  }
}

/** Next run after a specific due occurrence, skipping any backlog. */
export function nextRoutineRunAfterOccurrence(
  schedule: ApiRoutineSchedule,
  timeZone: string,
  occurrenceAt: number,
  nowMs: number,
): number | null {
  if (schedule.kind === "once") return null;
  if (schedule.kind === "every") {
    const step = schedule.minutes * 60_000;
    let next = occurrenceAt + step;
    if (next <= nowMs) {
      const behind = Math.floor((nowMs - occurrenceAt) / step) + 1;
      next = occurrenceAt + behind * step;
    }
    return next;
  }
  return nextRoutineRun(schedule, timeZone, Math.max(nowMs, occurrenceAt));
}

export function formatLocalDateTime(ms: number, timeZone: string): string {
  const p = localParts(ms, timeZone);
  return `${p.year}-${String(p.month).padStart(2, "0")}-${String(p.day).padStart(2, "0")} ${String(p.hour).padStart(2, "0")}:${String(p.minute).padStart(2, "0")}`;
}

const WEEKDAY_NAMES = [
  "Sunday",
  "Monday",
  "Tuesday",
  "Wednesday",
  "Thursday",
  "Friday",
  "Saturday",
] as const;

export function describeRoutineSchedule(
  schedule: ApiRoutineSchedule | null,
  timeZone: string,
): string {
  if (!schedule) return "custom schedule";
  switch (schedule.kind) {
    case "once":
      return `once at ${formatLocalDateTime(schedule.at, timeZone)} (${timeZone})`;
    case "daily":
      return `every day at ${schedule.time} (${timeZone})`;
    case "weekdays":
      if (schedule.days.length === 7) return `every day at ${schedule.time} (${timeZone})`;
      return `every ${schedule.days.map((day) => WEEKDAY_NAMES[day]).join(", ")} at ${schedule.time} (${timeZone})`;
    case "monthly":
      return `on day ${schedule.day} of each month at ${schedule.time} (${timeZone})`;
    case "every": {
      if (schedule.minutes % 60 === 0) {
        const hours = schedule.minutes / 60;
        return `every ${hours} ${hours === 1 ? "hour" : "hours"}`;
      }
      return `every ${schedule.minutes} minutes`;
    }
  }
}

export function describeNextRun(nextRunAt: number | null, timeZone: string): string {
  if (nextRunAt === null) return "no next run";
  return `${formatLocalDateTime(nextRunAt, timeZone)} (${timeZone})`;
}
