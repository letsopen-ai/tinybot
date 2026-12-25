import { describe, expect, it } from "vitest";
import type { ApiRoutine } from "@tinybots/protocol";
import { computerArt } from "../src/lib/selectors";
import { agoLabel, finishedLabel, momentLabel, repeatLabel } from "../src/lib/when";

/** Wednesday, 15:30 on this device. */
const now = new Date(2026, 11, 23, 15, 30).getTime();
const at = (day: number, hour: number, minute = 0) => new Date(2026, 11, day, hour, minute).getTime();

describe("Deck times", () => {
  it("says how long ago, by calendar day", () => {
    expect(agoLabel(now + 5_000, now)).toBe("Just now");
    expect(agoLabel(at(23, 15, 10), now)).toBe("20m ago");
    expect(agoLabel(at(23, 13), now)).toBe("2h ago");
    // Less than 24 hours, but yesterday.
    expect(agoLabel(at(22, 23), now)).toBe("Yesterday");
    expect(agoLabel(at(21, 9), now)).toBe("Monday");
    expect(agoLabel(at(10, 9), now)).toBe("Dec 10");
    expect(finishedLabel(at(23, 9), now)).toBe("9:00 AM");
    expect(finishedLabel(at(22, 9), now)).toBe("Yesterday");
  });

  it("names a coming or missed moment", () => {
    expect(momentLabel(at(23, 16), now)).toBe("Today at 4:00 PM");
    expect(momentLabel(at(24, 9), now)).toBe("Tomorrow at 9:00 AM");
    expect(momentLabel(at(22, 9), now)).toBe("Yesterday at 9:00 AM");
    expect(momentLabel(at(28, 9), now)).toBe("Monday at 9:00 AM");
    expect(momentLabel(at(31, 9), now)).toBe("Dec 31 at 9:00 AM");
  });

  it("puts a repeat in words, with the zone only when it differs", () => {
    const label = (schedule: unknown, timeZone = "Asia/Tokyo", device = "Asia/Tokyo") =>
      repeatLabel({ schedule, scheduleText: "cron text", timeZone } as ApiRoutine, device);
    expect(label({ kind: "daily", time: "18:00" })).toBe("Every day at 6:00 PM");
    expect(label({ kind: "weekdays", days: [5], time: "16:00" })).toBe("Fridays at 4:00 PM");
    expect(label({ kind: "weekdays", days: [1, 2, 3, 4, 5], time: "08:30" })).toBe("Weekdays at 8:30 AM");
    expect(label({ kind: "weekdays", days: [1, 3], time: "08:30" })).toBe("Mon, Wed at 8:30 AM");
    expect(label({ kind: "monthly", day: 1, time: "09:00" })).toBe("Day 1 of each month at 9:00 AM");
    expect(label({ kind: "every", minutes: 60 })).toBe("Every hour");
    expect(label({ kind: "every", minutes: 90 })).toBe("Every 90 minutes");
    expect(label({ kind: "daily", time: "18:00" }, "America/New_York")).toBe(
      "Every day at 6:00 PM (New York)",
    );
    expect(label(null)).toBe("Cron text");
  });

  it("picks a drawing from the name, then the system", () => {
    const art = (name: string, os: string) => computerArt({ name, os } as never);
    expect(art("MacBook Pro", "macOS")).toBe("laptop");
    expect(art("Office iMac", "macOS")).toBe("desktop");
    expect(art("Mac Studio", "macOS")).toBe("desktop");
    expect(art("mac-pro", "macOS")).toBe("tower");
    expect(art("craft", "macOS")).toBe("laptop");
    expect(art("craft", "Windows")).toBe("tower");
    expect(art("ThinkPad X1", "Linux")).toBe("laptop");
  });
});
