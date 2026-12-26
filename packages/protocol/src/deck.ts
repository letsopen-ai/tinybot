/**
 * Shared types for the Deck, one bot's home page: Work, Inbox and Learned.
 * Scheduled reuses `ApiRoutine`. Worker-free so the cloud Worker and the web
 * app can both import them. See docs/decisions/deck-data.md.
 */
import type { StepKind } from "./ask-first";
import type { ApiMemoryScope } from "./memory";

/** Page sizes shared by every Deck list. */
export const DECK_PAGE_DEFAULT = 20;
export const DECK_PAGE_MAX = 50;

// ---------------------------------------------------------------------------
// Work
// ---------------------------------------------------------------------------

export type ApiWorkState =
  | "running"
  | "paused"
  | "stopping"
  | "waiting"
  | "done"
  | "stopped"
  | "failed";

/**
 * What a waiting run waits for. Present only when the backend really knows: a
 * parked approval, a computer that answered "busy" to this run, or another run
 * holding a computer's screen lease.
 */
export type ApiWorkWaiting =
  | { kind: "approval" }
  | { kind: "computer"; name: string }
  | {
      kind: "screen";
      machineId: string;
      machineName: string;
      holderBotId: string;
      holderBotName: string;
      holderSessionId: string;
      holderSessionTitle: string;
      /** True when another chat of the same bot holds the screen. */
      sameBot: boolean;
    };

export interface ApiWorkItem {
  runId: string;
  botId: string;
  sessionId: string;
  sessionTitle: string;
  origin: "chat" | "routine";
  state: ApiWorkState;
  /** Set only while `state` is "waiting". */
  waitingOn: ApiWorkWaiting | null;
  startedAt: number;
  /**
   * Active time already banked, in ms. Pausing stops the clock. Null for a
   * finished run from before active time was recorded: it is never guessed.
   */
  activeMs: number | null;
  /** Server time the clock last started, or null while it is stopped. */
  clockStartedAt: number | null;
  /** Short, fixed wording for the current step. Never tool arguments. */
  action: string | null;
  /** The computer the current step uses. */
  computer: { id: string; name: string } | null;
  finishedAt: number | null;
  /** One line about how a finished run ended. */
  result: string | null;
  /** Computers a scheduled run needed that were offline. */
  offlineComputers: string[];
}

export interface ApiWorkPage {
  /** Bot event sequence this page includes; ignore `work.*` events up to it. */
  seq: number;
  /** Server time, for clients whose clock is off. */
  at: number;
  /** Every active run (bounded by the per-bot run limit). First page only. */
  active: ApiWorkItem[];
  /** Finished runs, newest first. */
  finished: ApiWorkItem[];
  nextCursor: string | null;
}

export function isActiveWork(item: Pick<ApiWorkItem, "state">): boolean {
  return item.state !== "done" && item.state !== "stopped" && item.state !== "failed";
}

/** Active time at `serverNow`, or null when it was never recorded. */
export function workElapsedMs(
  item: Pick<ApiWorkItem, "activeMs" | "clockStartedAt">,
  serverNow: number,
): number | null {
  if (item.activeMs === null) return null;
  if (item.clockStartedAt === null) return item.activeMs;
  return item.activeMs + Math.max(0, serverNow - item.clockStartedAt);
}

// ---------------------------------------------------------------------------
// Inbox
// ---------------------------------------------------------------------------

interface ApiInboxBase {
  id: string;
  botId: string;
  sessionId: string;
  sessionTitle: string;
  runId: string;
  createdAt: number;
}

/**
 * A pending approval. It names the tool only; the approval card itself is still
 * built from the matching `ApiApproval`.
 */
export interface ApiInboxApproval extends ApiInboxBase {
  type: "approval";
  kind?: "connector" | "soul" | "step";
  stepKind?: StepKind;
  machineName?: string;
  question?: string;
  toolName: string;
  connectorName: string;
  expiresAt: number;
}

export const API_UNKNOWN_REASONS = ["disconnected", "timed_out", "restarted"] as const;
export type ApiUnknownReason = (typeof API_UNKNOWN_REASONS)[number];

export const API_UNKNOWN_DECISIONS = ["happened", "retry"] as const;
export type ApiUnknownDecision = (typeof API_UNKNOWN_DECISIONS)[number];

/**
 * An action that may or may not have happened. The owner settles it, or a result
 * that arrives late does: "ran" and "not_run" come from the computer itself.
 * "already_ran" is open again: the owner chose "retry", but the computer reported
 * that the step had run before the bot was told, so nothing was repeated. The
 * owner closes it with "happened".
 */
export interface ApiInboxUnknown extends ApiInboxBase {
  type: "unknown";
  toolName: string;
  target: { kind: "computer" | "connector"; id: string; name: string };
  /** Fixed wording built from the tool name. Never tool arguments. */
  summary: string;
  reason: ApiUnknownReason;
  status: "pending" | ApiUnknownDecision | "ran" | "not_run" | "already_ran";
  /** The computer reported an error for this call. It may still have done something. */
  reportedError?: true;
  resolvedAt: number | null;
}

/** Discriminated by `type` so new kinds (such as questions) can be added. */
export type ApiInboxItem = ApiInboxApproval | ApiInboxUnknown;

export interface ApiInboxPage {
  /** Pending items, newest first. */
  items: ApiInboxItem[];
  nextCursor: string | null;
  /** Everything pending for this bot, not just this page. */
  pending: number;
}

export interface ApiResolveUnknownRequest {
  decision: ApiUnknownDecision;
}

/** What exactly was sent, read from the chat on request. Never in events, push or logs. */
export interface ApiInboxCallDetails {
  /** Null when the exact call can no longer be found. */
  arguments: Record<string, unknown> | null;
}

export interface ApiResolveUnknownResult {
  item: ApiInboxUnknown;
  /**
   * Set after "retry" when the exact call can no longer be found. Nothing was
   * started; the owner has to ask for the step again in the chat.
   */
  repeatInChat?: true;
  /** Everything still pending for this bot. */
  pending: number;
}

// ---------------------------------------------------------------------------
// Learned
// ---------------------------------------------------------------------------

interface ApiLearnedBase {
  id: string;
  botId: string;
  text: string;
  at: number;
  /** The chat it was learned in, when known. */
  sessionId: string | null;
  /** Null when the chat is unknown or was deleted. */
  sessionTitle: string | null;
}

export interface ApiLearnedMemory extends ApiLearnedBase {
  type: "memory";
  scope: ApiMemoryScope;
}

/** A change the bot made to its own soul. */
export interface ApiLearnedSoul extends ApiLearnedBase {
  type: "soul";
  previousSoul: string;
  soul: string;
  undoneAt: number | null;
  /** True while the bot's soul is still exactly this version. */
  canUndo: boolean;
}

export type ApiLearnedItem = ApiLearnedMemory | ApiLearnedSoul;

export interface ApiLearnedPage {
  items: ApiLearnedItem[];
  nextCursor: string | null;
}
