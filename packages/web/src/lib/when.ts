import type { ApiRoutine } from "@tinybots/protocol";

/** Short, plain times for the Deck, in this device's time zone. */

const DAY = 86_400_000;
const WEEKDAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

const clockFormat = new Intl.DateTimeFormat("en-US", { hour: "numeric", minute: "2-digit" });
const dayFormat = new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric" });

function clock(at: number): string {
  // Some engines put a narrow no-break space before AM and PM.
  return clockFormat.format(at).replace(/\s/g, " ");
}

function startOfDay(at: number): number {
  return new Date(at).setHours(0, 0, 0, 0);
}

/** Whole calendar days from `now` to `at`; rounding absorbs clock changes. */
function daysAway(at: number, now: number): number {
  return Math.round((startOfDay(at) - startOfDay(now)) / DAY);
}

function pastDay(at: number, now: number): string {
  const days = daysAway(at, now);
  if (days === -1) return "Yesterday";
  if (days > -7) return WEEKDAYS[new Date(at).getDay()]!;
  return dayFormat.format(at);
}

/** "Just now", "20m ago", "2h ago", "Yesterday", "Monday", "Dec 18". */
export function agoLabel(at: number, now: number): string {
  const minutes = Math.floor(Math.max(0, now - at) / 60_000);
  if (minutes < 1) return "Just now";
  if (minutes < 60) return `${minutes}m ago`;
  if (daysAway(at, now) === 0) return `${Math.floor(minutes / 60)}h ago`;
  return pastDay(at, now);
}

/** "9:00 AM" today, then "Yesterday", "Monday", "Dec 18". */
export function finishedLabel(at: number, now: number): string {
  return daysAway(at, now) >= 0 ? clock(at) : pastDay(at, now);
}

/** "Today at 4:00 PM", "Tomorrow at …", "Monday at …", "Jan 4 at …". */
export function momentLabel(at: number, now: number): string {
  const days = daysAway(at, now);
  const day =
    days === 0
      ? "Today"
      : days === 1
        ? "Tomorrow"
        : days === -1
          ? "Yesterday"
          : Math.abs(days) < 7
            ? WEEKDAYS[new Date(at).getDay()]!
            : dayFormat.format(at);
  return `${day} at ${clock(at)}`;
}

function wallTime(time: string): string {
  const [hour = 0, minute = 0] = time.split(":").map(Number);
  return clock(new Date(2026, 0, 5, hour, minute).getTime());
}

function every(minutes: number): string {
  if (minutes % 60 !== 0) return minutes === 1 ? "Every minute" : `Every ${minutes} minutes`;
  return minutes === 60 ? "Every hour" : `Every ${minutes / 60} hours`;
}

function weekdays(days: readonly number[]): string {
  const sorted = [...new Set(days)].sort((a, b) => a - b);
  if (sorted.length === 7) return "Every day";
  if (sorted.join() === "1,2,3,4,5") return "Weekdays";
  if (sorted.join() === "0,6") return "Weekends";
  if (sorted.length === 1) return `${WEEKDAYS[sorted[0]!]}s`;
  return sorted.map((day) => WEEKDAYS[day]!.slice(0, 3)).join(", ");
}

/** A routine's schedule: "Every day at 6:00 PM", "Fridays at 4:00 PM". */
export function repeatLabel(
  routine: Pick<ApiRoutine, "schedule" | "scheduleText" | "timeZone">,
  deviceZone = Intl.DateTimeFormat().resolvedOptions().timeZone,
): string {
  const { schedule, scheduleText, timeZone } = routine;
  // Times of day are kept in the routine's own zone, so another zone is named.
  const zone =
    timeZone && timeZone !== deviceZone
      ? ` (${(timeZone.split("/").at(-1) ?? timeZone).replaceAll("_", " ")})`
      : "";
  switch (schedule?.kind) {
    case "daily":
      return `Every day at ${wallTime(schedule.time)}${zone}`;
    case "weekdays":
      return `${weekdays(schedule.days)} at ${wallTime(schedule.time)}${zone}`;
    case "monthly":
      return `Day ${schedule.day} of each month at ${wallTime(schedule.time)}${zone}`;
    case "every":
      return every(schedule.minutes);
    default:
      return scheduleText.charAt(0).toUpperCase() + scheduleText.slice(1);
  }
}
