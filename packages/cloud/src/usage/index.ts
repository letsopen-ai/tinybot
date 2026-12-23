import type {
  ApiConnectionKind,
  ApiUsageBotSummary,
  ApiUsageDailyLimit,
  ApiUsageDaySummary,
  ApiUsageNotice,
  ApiUsageNoticeLevel,
  ApiUsagePeriod,
  ApiUsagePrice,
  ApiUsagePrices,
  ApiUsageSettings,
  ApiUsageSettingsPatch,
  ApiUsageSummary,
  ApiUsageTotals,
  Origin,
} from "@tinybots/protocol";
import type { BotRecord, UsageNoticeRecord, UsageRecord } from "../hub/store";
import { HubError, MODEL_CONNECTION_KINDS } from "../hub/store";
import {
  isValidTimeZone,
  localDateOf,
  zonedLocalToUtc,
  type LocalDateParts,
} from "../routines/schedule";

export const USAGE_SETTINGS_KEY = "usage_settings";

export interface StoredUsageSettings extends ApiUsageSettings {}

export function defaultUsageSettings(): StoredUsageSettings {
  return { timeZone: "UTC", dailyLimit: null, hardStop: false, prices: {} };
}

function normalizePrice(value: unknown, label: string): ApiUsagePrice {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new HubError("invalid_setting", `${label} price must be an object`);
  }
  const raw = value as Record<string, unknown>;
  const inputPerMillion = Number(raw.inputPerMillion);
  const outputPerMillion = Number(raw.outputPerMillion);
  for (const amount of [inputPerMillion, outputPerMillion]) {
    if (!Number.isFinite(amount) || amount < 0) {
      throw new HubError(
        "invalid_setting",
        `${label} prices must be non-negative numbers per million tokens`,
      );
    }
  }
  return { inputPerMillion, outputPerMillion };
}

function normalizeLimit(value: unknown): ApiUsageDailyLimit | null {
  if (value === null || value === undefined) return null;
  if (typeof value !== "object" || Array.isArray(value)) {
    throw new HubError("invalid_setting", "daily limit must be tokens, money, or empty");
  }
  const raw = value as Record<string, unknown>;
  if (raw.kind !== "tokens" && raw.kind !== "money") {
    throw new HubError("invalid_setting", "daily limit kind must be tokens or money");
  }
  const amount = Number(raw.amount);
  if (!Number.isFinite(amount) || amount <= 0) {
    throw new HubError("invalid_setting", "daily limit must be a positive number");
  }
  return { kind: raw.kind, amount };
}

export function normalizeUsageSettings(
  input: unknown,
  base: ApiUsageSettings = defaultUsageSettings(),
): StoredUsageSettings {
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    throw new HubError("invalid_setting", "usage settings must be an object");
  }
  const raw = input as Record<string, unknown>;
  let timeZone = base.timeZone;
  if (raw.timeZone !== undefined) {
    if (typeof raw.timeZone !== "string" || !isValidTimeZone(raw.timeZone.trim())) {
      throw new HubError("invalid_setting", "timeZone must be a valid IANA time zone");
    }
    timeZone = raw.timeZone.trim();
  }
  const dailyLimit =
    raw.dailyLimit !== undefined ? normalizeLimit(raw.dailyLimit) : base.dailyLimit;
  let hardStop = base.hardStop === true;
  if (raw.hardStop !== undefined) {
    if (typeof raw.hardStop !== "boolean") {
      throw new HubError("invalid_setting", "hardStop must be true or false");
    }
    hardStop = raw.hardStop;
  }
  let prices: ApiUsagePrices = { ...base.prices };
  if (raw.prices !== undefined) {
    if (!raw.prices || typeof raw.prices !== "object" || Array.isArray(raw.prices)) {
      throw new HubError("invalid_setting", "prices must be an object");
    }
    const next: ApiUsagePrices = {};
    for (const kind of MODEL_CONNECTION_KINDS) {
      const entry = (raw.prices as Record<string, unknown>)[kind];
      if (entry === undefined || entry === null) continue;
      next[kind] = normalizePrice(entry, kind);
    }
    prices = next;
  }
  if (dailyLimit?.kind === "money" && Object.keys(prices).length === 0) {
    throw new HubError(
      "invalid_setting",
      "set a price per million tokens for a connection before using a daily money limit",
    );
  }
  return { timeZone, dailyLimit, hardStop, prices };
}

export function mergeUsageSettings(
  current: unknown,
  patch: ApiUsageSettingsPatch,
): StoredUsageSettings {
  let base = defaultUsageSettings();
  try {
    base = normalizeUsageSettings(current ?? defaultUsageSettings());
  } catch {
    base = defaultUsageSettings();
  }
  return normalizeUsageSettings(patch, base);
}

function pad2(value: number): string {
  return String(value).padStart(2, "0");
}

export function localDayKey(ms: number, timeZone: string): string {
  const date = localDateOf(ms, timeZone);
  return `${date.year}-${pad2(date.month)}-${pad2(date.day)}`;
}

function addLocalDays(date: LocalDateParts, days: number): LocalDateParts {
  const next = new Date(Date.UTC(date.year, date.month - 1, date.day + days));
  return {
    year: next.getUTCFullYear(),
    month: next.getUTCMonth() + 1,
    day: next.getUTCDate(),
  };
}

export function localDayStartMs(date: LocalDateParts, timeZone: string): number {
  return zonedLocalToUtc(date.year, date.month, date.day, 0, 0, timeZone);
}

export interface LocalDayWindow {
  day: string;
  date: LocalDateParts;
  from: number;
  to: number;
}

export function localDayWindow(ms: number, timeZone: string): LocalDayWindow {
  const date = localDateOf(ms, timeZone);
  const next = addLocalDays(date, 1);
  return {
    day: `${date.year}-${pad2(date.month)}-${pad2(date.day)}`,
    date,
    from: localDayStartMs(date, timeZone),
    to: localDayStartMs(next, timeZone),
  };
}

function rangesOverlap(
  record: UsageRecord,
  filter: { botId?: string; dayUtc?: string; from?: number; to?: number; origin?: Origin },
): boolean {
  if (filter.botId !== undefined && record.botId !== filter.botId) return false;
  if (filter.dayUtc !== undefined && record.dayUtc !== filter.dayUtc) return false;
  if (filter.origin !== undefined && record.origin !== filter.origin) return false;
  if (filter.from !== undefined && record.createdAt < filter.from) return false;
  if (filter.to !== undefined && record.createdAt >= filter.to) return false;
  return true;
}

export function filterUsageRecords(
  records: readonly UsageRecord[],
  filter: { botId?: string; dayUtc?: string; from?: number; to?: number; origin?: Origin },
): UsageRecord[] {
  return records.filter((record) => rangesOverlap(record, filter));
}

export interface RecordCost {
  costUsd: number | null;
  source: "reported" | "price" | "none";
}

export function costForUsageRecord(
  record: Pick<UsageRecord, "reportedCostUsd" | "connectionKind" | "inputTokens" | "outputTokens" | "cachedTokens">,
  prices: ApiUsagePrices,
): RecordCost {
  if (record.reportedCostUsd !== null && record.reportedCostUsd !== undefined) {
    return { costUsd: record.reportedCostUsd, source: "reported" };
  }
  const price = prices[record.connectionKind as ApiConnectionKind];
  if (!price) return { costUsd: null, source: "none" };
  const inputTokens = record.inputTokens + record.cachedTokens;
  const costUsd =
    (inputTokens / 1_000_000) * price.inputPerMillion +
    (record.outputTokens / 1_000_000) * price.outputPerMillion;
  return { costUsd, source: "price" };
}

export function emptyUsageTotals(): ApiUsageTotals {
  return {
    inputTokens: 0,
    outputTokens: 0,
    cachedTokens: 0,
    totalTokens: 0,
    recordCount: 0,
    routineInputTokens: 0,
    routineOutputTokens: 0,
    routineCachedTokens: 0,
    routineTotalTokens: 0,
    routineRecordCount: 0,
    costUsd: 0,
    hasCost: false,
    reportedCostUsd: 0,
    pricedCostUsd: 0,
    missingCostCount: 0,
  };
}

export function computeUsageTotals(
  records: readonly UsageRecord[],
  prices: ApiUsagePrices,
): ApiUsageTotals {
  const totals = emptyUsageTotals();
  let knownCosts = 0;
  for (const record of records) {
    totals.recordCount += 1;
    totals.inputTokens += record.inputTokens;
    totals.outputTokens += record.outputTokens;
    totals.cachedTokens += record.cachedTokens;
    totals.totalTokens += record.inputTokens + record.outputTokens + record.cachedTokens;
    if (record.origin === "routine") {
      totals.routineRecordCount += 1;
      totals.routineInputTokens += record.inputTokens;
      totals.routineOutputTokens += record.outputTokens;
      totals.routineCachedTokens += record.cachedTokens;
      totals.routineTotalTokens += record.inputTokens + record.outputTokens + record.cachedTokens;
    }
    const cost = costForUsageRecord(record, prices);
    if (cost.costUsd === null) {
      totals.missingCostCount += 1;
    } else {
      knownCosts += 1;
      totals.costUsd += cost.costUsd;
      if (cost.source === "reported") totals.reportedCostUsd += cost.costUsd;
      else totals.pricedCostUsd += cost.costUsd;
    }
  }
  totals.hasCost = knownCosts > 0;
  return totals;
}

function periodFor(
  records: readonly UsageRecord[],
  from: number,
  to: number,
  prices: ApiUsagePrices,
): ApiUsagePeriod {
  const inRange = records.filter((record) => record.createdAt >= from && record.createdAt < to);
  return { from, to, ...computeUsageTotals(inRange, prices) };
}

export function summaryDayRange(
  now: number,
  timeZone: string,
  days: number,
): { today: LocalDayWindow; tomorrow: number; from: number } {
  const today = localDayWindow(now, timeZone);
  const startDate = addLocalDays(today.date, -(days - 1));
  return {
    today,
    tomorrow: today.to,
    from: localDayStartMs(startDate, timeZone),
  };
}

export function evaluateDailyLimit(
  records: readonly UsageRecord[],
  settings: ApiUsageSettings,
  createdAt: number,
): Array<{ level: ApiUsageNoticeLevel; threshold: number; used: number; limit: number; kind: "tokens" | "money"; day: string }> {
  const limit = settings.dailyLimit;
  if (!limit) return [];
  const window = localDayWindow(createdAt, settings.timeZone);
  const dayRecords = records.filter(
    (record) => record.createdAt >= window.from && record.createdAt < window.to,
  );
  const totals = computeUsageTotals(dayRecords, settings.prices);
  const used = limit.kind === "tokens" ? totals.totalTokens : totals.costUsd;
  if (limit.kind === "money" && !totals.hasCost) return [];
  const out: Array<{
    level: ApiUsageNoticeLevel;
    threshold: number;
    used: number;
    limit: number;
    kind: "tokens" | "money";
    day: string;
  }> = [];
  for (const [level, threshold] of [
    ["80", 0.8],
    ["100", 1],
  ] as const) {
    if (used >= limit.amount * threshold) {
      out.push({
        level,
        threshold,
        used,
        limit: limit.amount,
        kind: limit.kind,
        day: window.day,
      });
    }
  }
  return out;
}

export interface DailyLimitStatus {
  hardStop: boolean;
  limit: ApiUsageDailyLimit | null;
  kind: ApiUsageDailyLimit["kind"] | null;
  used: number;
  limitAmount: number | null;
  reached: boolean;
  hasCost: boolean;
  day: string;
  timeZone: string;
}

/** The owner's local-day total against the optional daily limit. */
export function dailyLimitStatus(
  records: readonly UsageRecord[],
  settings: ApiUsageSettings,
  now: number,
): DailyLimitStatus {
  const window = localDayWindow(now, settings.timeZone);
  const dayRecords = records.filter(
    (record) => record.createdAt >= window.from && record.createdAt < window.to,
  );
  const totals = computeUsageTotals(dayRecords, settings.prices);
  const limit = settings.dailyLimit;
  if (!limit) {
    return {
      hardStop: settings.hardStop === true,
      limit: null,
      kind: null,
      used: 0,
      limitAmount: null,
      reached: false,
      hasCost: totals.hasCost,
      day: window.day,
      timeZone: settings.timeZone,
    };
  }
  const used = limit.kind === "tokens" ? totals.totalTokens : totals.costUsd;
  const evaluable = limit.kind !== "money" || totals.hasCost;
  return {
    hardStop: settings.hardStop === true,
    limit,
    kind: limit.kind,
    used,
    limitAmount: limit.amount,
    reached: evaluable && used >= limit.amount,
    hasCost: totals.hasCost,
    day: window.day,
    timeZone: settings.timeZone,
  };
}

/** In-flight usage claimed by active runs, counted before their final usage row lands. */
export interface DailyUsageReservation {
  tokens: number;
  costUsd: number | null;
  hasCost: boolean;
  updatedAt: number;
}

export interface DailyUsageRequest {
  tokens: number;
  costUsd: number | null;
  hasCost: boolean;
}

export interface DailyUsageCheck {
  allowed: boolean;
  hardStop: boolean;
  kind: ApiUsageDailyLimit["kind"] | null;
  limitAmount: number | null;
  used: number;
  hasCost: boolean;
}

/**
 * Check the owner's local-day limit against committed usage records plus the
 * in-flight reservations of other active runs (and optionally this run's
 * requested usage). Kept pure so the Hub can evaluate it synchronously inside
 * one Durable Object turn without two chats both passing the same limit.
 */
export function evaluateDailyLimitWithReservations(
  records: readonly UsageRecord[],
  reservations: readonly DailyUsageReservation[],
  settings: ApiUsageSettings,
  now: number,
  request?: DailyUsageRequest,
): DailyUsageCheck {
  const window = localDayWindow(now, settings.timeZone);
  const dayRecords = records.filter(
    (record) => record.createdAt >= window.from && record.createdAt < window.to,
  );
  const totals = computeUsageTotals(dayRecords, settings.prices);
  let reservedTokens = 0;
  let reservedCost = 0;
  let hasReservedCost = totals.hasCost;
  for (const reservation of reservations) {
    if (reservation.updatedAt < window.from || reservation.updatedAt >= window.to) continue;
    reservedTokens += Math.max(0, Number.isFinite(reservation.tokens) ? reservation.tokens : 0);
    if (reservation.hasCost && reservation.costUsd !== null && Number.isFinite(reservation.costUsd)) {
      reservedCost += Math.max(0, reservation.costUsd);
      hasReservedCost = true;
    }
  }
  const requestedTokens = Math.max(
    0,
    request && Number.isFinite(request.tokens) ? request.tokens : 0,
  );
  const requestedCost =
    request?.hasCost && request.costUsd !== null && Number.isFinite(request.costUsd)
      ? Math.max(0, request.costUsd)
      : 0;
  const hasRequestedCost = request?.hasCost === true && request.costUsd !== null;
  const usedTokens = totals.totalTokens + reservedTokens + requestedTokens;
  const usedCost = totals.costUsd + reservedCost + requestedCost;
  const hasCost = hasReservedCost || hasRequestedCost;
  const limit = settings.dailyLimit;
  const hardStop = settings.hardStop === true;
  if (!limit) {
    return {
      allowed: true,
      hardStop,
      kind: null,
      limitAmount: null,
      used: 0,
      hasCost,
    };
  }
  if (limit.kind === "tokens") {
    return {
      allowed: !hardStop || usedTokens < limit.amount,
      hardStop,
      kind: "tokens",
      limitAmount: limit.amount,
      used: usedTokens,
      hasCost,
    };
  }
  const evaluable = hasCost;
  return {
    allowed: !hardStop || !evaluable || usedCost < limit.amount,
    hardStop,
    kind: "money",
    limitAmount: limit.amount,
    used: usedCost,
    hasCost,
  };
}

export function usageNoticeToApi(record: UsageNoticeRecord): ApiUsageNotice {
  return {
    id: record.id,
    day: record.dayLocal,
    timeZone: record.timezone,
    level: record.level,
    threshold: record.threshold,
    kind: record.kind,
    used: record.usedAmount,
    limit: record.limitAmount,
    createdAt: record.createdAt,
    acknowledgedAt: record.acknowledgedAt,
  };
}

export function buildUsageSummary(input: {
  records: readonly UsageRecord[];
  bots: readonly BotRecord[];
  settings: ApiUsageSettings;
  timeZone?: string;
  now: number;
  notices: readonly UsageNoticeRecord[];
}): ApiUsageSummary {
  const timeZone =
    input.timeZone && isValidTimeZone(input.timeZone)
      ? input.timeZone
      : isValidTimeZone(input.settings.timeZone)
        ? input.settings.timeZone
        : "UTC";
  const prices = input.settings.prices;
  const todayWindow = localDayWindow(input.now, timeZone);
  const today = periodFor(input.records, todayWindow.from, todayWindow.to, prices);
  const week = summaryDayRange(input.now, timeZone, 7);
  const last7 = periodFor(input.records, week.from, week.tomorrow, prices);
  const month = summaryDayRange(input.now, timeZone, 30);
  const last30 = periodFor(input.records, month.from, month.tomorrow, prices);

  const bots: ApiUsageBotSummary[] = input.bots.map((bot) => {
    const own = input.records.filter((record) => record.botId === bot.id);
    return {
      botId: bot.id,
      botName: bot.name,
      today: computeUsageTotals(
        own.filter((record) => record.createdAt >= todayWindow.from && record.createdAt < todayWindow.to),
        prices,
      ),
      last7: computeUsageTotals(
        own.filter((record) => record.createdAt >= week.from && record.createdAt < week.tomorrow),
        prices,
      ),
      last30: computeUsageTotals(
        own.filter((record) => record.createdAt >= month.from && record.createdAt < month.tomorrow),
        prices,
      ),
    };
  });

  const days: ApiUsageDaySummary[] = [];
  for (let i = 29; i >= 0; i -= 1) {
    const date = addLocalDays(todayWindow.date, -i);
    const day = `${date.year}-${pad2(date.month)}-${pad2(date.day)}`;
    const from = localDayStartMs(date, timeZone);
    const to = localDayStartMs(addLocalDays(date, 1), timeZone);
    const dayRecords = input.records.filter(
      (record) => record.createdAt >= from && record.createdAt < to,
    );
    days.push({ day, totals: computeUsageTotals(dayRecords, prices) });
  }

  return {
    timeZone,
    todayDate: todayWindow.day,
    settings: {
      timeZone: input.settings.timeZone,
      dailyLimit: input.settings.dailyLimit,
      hardStop: input.settings.hardStop === true,
      prices: input.settings.prices,
    },
    today,
    last7,
    last30,
    bots,
    days,
    notices: input.notices.map(usageNoticeToApi),
  };
}
