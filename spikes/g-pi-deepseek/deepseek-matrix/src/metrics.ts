export type ShanghaiWindow = "peak" | "off-peak";

/**
 * Classifies a timestamp against DeepSeek's peak pricing window
 * (SkyDive v3 §7: weekdays 09:00-12:00 and 14:00-18:00 Asia/Shanghai;
 * Chinese public holidays are noted as a manual caveat).
 */
export function classifyShanghaiWindow(date: Date = new Date()): {
  readonly window: ShanghaiWindow;
  readonly shanghaiIso: string;
} {
  const formatter = new Intl.DateTimeFormat("en-GB", {
    timeZone: "Asia/Shanghai",
    weekday: "short",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hour12: false,
  });
  const parts = Object.fromEntries(
    formatter.formatToParts(date).map((p) => [p.type, p.value])
  );
  const weekday = parts.weekday;
  const hour = Number(parts.hour);
  const isWeekday = weekday !== "Sat" && weekday !== "Sun";
  const inPeakHour = (hour >= 9 && hour < 12) || (hour >= 14 && hour < 18);
  const window: ShanghaiWindow = isWeekday && inPeakHour ? "peak" : "off-peak";
  const shanghaiIso = `${parts.year}-${parts.month}-${parts.day}T${parts.hour}:${parts.minute}:${parts.second}+08:00`;
  return { window, shanghaiIso };
}

export interface LatencyStats {
  readonly count: number;
  readonly minMs: number;
  readonly medianMs: number;
  readonly p95Ms: number;
  readonly maxMs: number;
  readonly meanMs: number;
}

export function computeLatencyStats(samplesMs: readonly number[]): LatencyStats {
  if (samplesMs.length === 0) {
    return { count: 0, minMs: 0, medianMs: 0, p95Ms: 0, maxMs: 0, meanMs: 0 };
  }
  const sorted = [...samplesMs].sort((a, b) => a - b);
  const n = sorted.length;
  const mid = Math.floor(n / 2);
  const medianMs = n % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
  const p95Index = Math.min(n - 1, Math.ceil(0.95 * n) - 1);
  const p95Ms = sorted[p95Index];
  const meanMs = sorted.reduce((acc, v) => acc + v, 0) / n;
  return {
    count: n,
    minMs: Math.round(sorted[0] * 100) / 100,
    medianMs: Math.round(medianMs * 100) / 100,
    p95Ms: Math.round(p95Ms * 100) / 100,
    maxMs: Math.round(sorted[n - 1] * 100) / 100,
    meanMs: Math.round(meanMs * 100) / 100,
  };
}
