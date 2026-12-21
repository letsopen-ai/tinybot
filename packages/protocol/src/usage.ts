import type { ApiConnectionKind } from "./api";

export const API_USAGE_LIMIT_KINDS = ["tokens", "money"] as const;
export type ApiUsageLimitKind = (typeof API_USAGE_LIMIT_KINDS)[number];

export const API_USAGE_NOTICE_LEVELS = ["80", "100"] as const;
export type ApiUsageNoticeLevel = (typeof API_USAGE_NOTICE_LEVELS)[number];

export interface ApiUsagePrice {
  /** USD per million input tokens. */
  inputPerMillion: number;
  /** USD per million output tokens. */
  outputPerMillion: number;
}

export type ApiUsagePrices = Partial<Record<ApiConnectionKind, ApiUsagePrice>>;

export interface ApiUsageDailyLimit {
  kind: ApiUsageLimitKind;
  amount: number;
}

export interface ApiUsageSettings {
  /** Owner IANA time zone; days for sums and limits follow it. */
  timeZone: string;
  /** Optional daily limit. Soft notice by default; blocks runs only when hardStop is on. */
  dailyLimit: ApiUsageDailyLimit | null;
  /** When true, the daily limit blocks new runs once reached. Off by default. */
  hardStop: boolean;
  /** Optional owner prices per connection kind. */
  prices: ApiUsagePrices;
}

export interface ApiUsageSettingsPatch {
  timeZone?: string;
  dailyLimit?: ApiUsageDailyLimit | null;
  hardStop?: boolean;
  prices?: ApiUsagePrices;
}

export interface ApiUsageTotals {
  inputTokens: number;
  outputTokens: number;
  cachedTokens: number;
  totalTokens: number;
  recordCount: number;
  routineInputTokens: number;
  routineOutputTokens: number;
  routineCachedTokens: number;
  routineTotalTokens: number;
  routineRecordCount: number;
  /** Cost from provider-reported charges or owner-set prices; never invented. */
  costUsd: number;
  hasCost: boolean;
  reportedCostUsd: number;
  pricedCostUsd: number;
  missingCostCount: number;
}

export interface ApiUsagePeriod extends ApiUsageTotals {
  /** Inclusive UTC start in milliseconds. */
  from: number;
  /** Exclusive UTC end in milliseconds. */
  to: number;
}

export interface ApiUsageBotSummary {
  botId: string;
  botName: string;
  today: ApiUsageTotals;
  last7: ApiUsageTotals;
  last30: ApiUsageTotals;
}

export interface ApiUsageDaySummary {
  /** Local YYYY-MM-DD in the owner's time zone. */
  day: string;
  totals: ApiUsageTotals;
}

export interface ApiUsageNotice {
  id: string;
  day: string;
  timeZone: string;
  level: ApiUsageNoticeLevel;
  threshold: number;
  kind: ApiUsageLimitKind;
  used: number;
  limit: number;
  createdAt: number;
  acknowledgedAt: number | null;
}

export interface ApiUsageSummary {
  timeZone: string;
  /** Current local day in the owner's time zone (YYYY-MM-DD). */
  todayDate: string;
  settings: ApiUsageSettings;
  today: ApiUsagePeriod;
  last7: ApiUsagePeriod;
  last30: ApiUsagePeriod;
  bots: ApiUsageBotSummary[];
  days: ApiUsageDaySummary[];
  notices: ApiUsageNotice[];
}
