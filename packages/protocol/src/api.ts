/**
 * Shared HTTP and WebSocket API types for the tinybots cloud Worker.
 *
 * This module is deliberately Worker-free: the web app and Worker both import
 * it, so it contains only serializable types and small constants.
 */

import type { ApiLearnedSoul, ApiWorkItem, ApiWorkWaiting } from "./deck";
import type { ReplyBlock } from "./reply";
import type { FormValues } from "./ui/form";
import type { ApiApproval } from "./connectors";
import type { ApiSecretRequest, ApiSecretResolution } from "./secrets";
import type { ApiMemoryReceipt } from "./memory";
import type { ApiModelConnectionsCapabilities } from "./model-catalog";
import type { ApiRoutine, ApiRoutineAction } from "./routines";
import type { ApiMachine, ApiScreenLeaseHolder } from "./machines";

export const API_THEME_COLORS = ["mint-deep", "apricot", "citron", "honey", "blossom"] as const;
export type ApiThemeColor = (typeof API_THEME_COLORS)[number];

/**
 * Optional avatar override. "auto" follows the theme colour; "obsidian"
 * selects the Obsidian Black plush while the accent uses the bot's theme
 * colour. The theme colour enum stays unchanged so existing bots and
 * databases remain valid.
 */
export const API_BOT_AVATARS = ["auto", "obsidian"] as const;
export type ApiBotAvatar = (typeof API_BOT_AVATARS)[number];

/**
 * Whether a bot may use paired computers. "auto" preserves the existing
 * behaviour (the bot chooses, or follows pinnedMachineId); "none" is an
 * explicit saved "No computer" choice, distinct from an unset pinnedMachineId.
 */
export const API_COMPUTER_MODES = ["auto", "none"] as const;
export type ApiComputerMode = (typeof API_COMPUTER_MODES)[number];

export const API_CONNECTION_KINDS = [
  "ai_gateway",
  "chatgpt_legacy",
  "custom_openai",
  "opencode_go",
  "openrouter",
] as const;
export type ApiConnectionKind = (typeof API_CONNECTION_KINDS)[number];

export const API_CONNECTION_STATUSES = [
  "not_configured",
  "ready",
  "connected",
  "expired",
  "disconnected",
  "key_missing",
  "key_stored",
  "unreachable",
  "key_rejected",
] as const;
export type ApiConnectionStatus = (typeof API_CONNECTION_STATUSES)[number];

/** Why a turn did not start. The draft is always kept by the client. */
export type ApiBlockedReason =
  | "no_connection"
  | "gateway_missing"
  | "gateway_unreachable"
  | "gateway_rejected"
  | "chatgpt_missing"
  | "chatgpt_expired"
  | "custom_missing_settings"
  | "custom_missing_key"
  | "opencode_go_missing_key"
  | "openrouter_missing_key"
  | "endpoint_unreachable"
  | "key_rejected"
  | "bot_busy"
  | "too_many_runs"
  | "daily_limit"
  | "invalid_request";

/**
 * Structured blocked result. `nothingRan` is always true: no run, memory write
 * or tool dispatch happens for a blocked turn.
 */
export interface ApiBlocked {
  reason: ApiBlockedReason;
  message: string;
  recovery: string;
  nothingRan: true;
  /** Present for `bot_busy`: the run currently occupying this chat. */
  activeRun?: ApiRun;
}

export interface ApiBot {
  id: string;
  name: string;
  themeColor: ApiThemeColor;
  avatar?: ApiBotAvatar;
  /** A short personality label shown with the bot. */
  personality: string;
  /** Free-form instructions (a SOUL.md): who this bot is, how it works, what it never does. */
  soul: string;
  /** Goes up with every change of `soul`. Absent from an older Worker. */
  soulVersion?: number;
  modelConnectionId: string | null;
  modelId: string | null;
  autoMemory: boolean;
  /** "none" disables paired-computer tools; "auto" keeps the existing choice. */
  computerMode: ApiComputerMode;
  pinnedMachineId: string | null;
  /** Per-run turn ceiling; absent/null uses the default (50 chat, 20 routine). */
  maxTurns?: number | null;
  /** Per-run token ceiling; absent/null uses the default (250,000 for routines, none for chats). */
  runTokenLimit?: number | null;
  /** Per-run cost ceiling in USD; absent/null uses the default ($2 for routines when prices are set). */
  runMoneyLimitUsd?: number | null;
  /** Whether the default routine run caps apply. Default true. */
  routineCaps?: boolean;
  createdAt: number;
  updatedAt: number;
  /** Only on a single-bot response: every active run, one per running chat. */
  activeRuns?: ApiRun[];
  /** Legacy single-run summary of `activeRuns` (the newest active run). */
  activeRun?: ApiRun | null;
}

export interface ApiSession {
  id: string;
  botId: string;
  title: string;
  lastOpenedAt: number;
  createdAt: number;
  updatedAt: number;
}

/** A presentational json-render document, validated by the Bot DO. */
export interface ApiInteractive {
  id: string;
  spec: unknown;
}

/** A short, trusted record of how a failed or stopped run ended. */
export interface ApiMessageOutcome {
  status: "failed" | "stopped";
  text: string;
}

/** A stored image the bot chose to show in its reply. No image bytes here. */
export interface ApiImage {
  id: string;
  mimeType: "image/png" | "image/jpeg" | "image/webp" | "image/gif";
  width: number;
  height: number;
  /** Optional short caption written by the bot. */
  caption?: string;
  source: "computer" | "connector";
  /** Computer name or connector name, used for alt text. */
  sourceLabel: string;
  createdAt: number;
}

export interface ApiReplyFallback {
  /** Raw inner text of the model's ```spec block so the user can inspect it. */
  raw: string;
  /** Fixed validation reason, safe to show or log. */
  reason?: string;
}

export interface ApiFormRef {
  messageId: string;
  blockId: string;
  elementId: string;
  submissionId: string;
  values: FormValues;
}

export interface ApiMessage {
  id: string;
  sessionId: string;
  role: "user" | "assistant";
  text: string;
  /**
   * Ordered prose and cards of a reply that has cards. `text` then holds their
   * plain-text projection.
   */
  blocks?: ReplyBlock[];
  /** Set on a user message sent from a bot reply: a tapped button or a form. */
  via?: "button" | "form";
  /** Set with `via: "form"`: which form this answers, and with what. */
  formRef?: ApiFormRef;
  /** Older messages only: the single validated card. Never an authority control. */
  rich?: unknown;
  /** Older messages only: a ```spec block that could not be rendered. */
  richFallback?: ApiReplyFallback;
  /** Images this reply showed with show_image. Metadata only, never bytes. */
  images?: ApiImage[];
  /** Set on the user message when its run failed or was stopped. */
  outcome?: ApiMessageOutcome;
  runId?: string;
  createdAt: number;
}

export type ApiRunStatus = "running" | "paused" | "stopping";

export interface ApiRun {
  id: string;
  botId: string;
  /** How this run started. Present on runs created after routines shipped. */
  origin?: "chat" | "routine";
  sessionId: string;
  sessionTitle: string;
  /** The session that started the task. */
  sourceSessionId: string;
  sourceSessionTitle: string;
  status: ApiRunStatus;
  startedAt: number;
  updatedAt: number;
  /** Text streamed so far for an active run, included with history. */
  streamText?: string;
  /** Raw ```spec block streamed so far for an active run, included with history. */
  streamSpec?: { text: string; done: boolean };
  /** True while the model request is backing off between retries. */
  retrying?: boolean;
  /** Paired computer id last actively used by this run, if any. */
  activeMachineId?: string;
  /** Display name of the paired computer last actively used by this run. */
  activeMachineName?: string;
  /** Active time already banked, in ms; see `ApiWorkItem`. Absent on an older Worker. */
  activeMs?: number;
  /** Server time the clock last started, or null while it is stopped. */
  clockStartedAt?: number | null;
  /** Short, fixed wording for the current step. Never tool arguments. */
  action?: string | null;
  /** What this run is currently waiting on, when known. Absent on an older Worker. */
  waitingOn?: ApiWorkWaiting | null;
}

export interface ApiHistory {
  session: ApiSession;
  messages: ApiMessage[];
  activeRun: ApiRun | null;
  /** Highest event sequence stored for this bot; reconnect with `?after=`. */
  lastSeq: number;
  /** Trusted memory change receipts for this session, surviving reloads. */
  memoryReceipts: ApiMemoryReceipt[];
  /** Trusted connector approvals for this session, surviving reloads. */
  approvals?: ApiApproval[];
  /** Trusted secret requests for this session, surviving reloads. */
  secretRequests?: ApiSecretRequest[];
}

export interface ApiSendAccepted {
  accepted: true;
  message: ApiMessage;
  run: ApiRun;
}

export interface ApiSendRefused {
  accepted: false;
  blocked: ApiBlocked;
  /** Echoed so the client can keep the composer text. */
  draft: string;
}

export type ApiSendResult = ApiSendAccepted | ApiSendRefused;

export interface ApiConnection {
  id: string;
  kind: ApiConnectionKind;
  label: string;
  status: ApiConnectionStatus;
  /** Never contains a token or API key. */
  config: {
    gatewayId?: string;
    modelId?: string;
    baseUrl?: string;
    accountId?: string;
    expiresAt?: number;
    /** The custom endpoint's key is stored in the Hub, not in CUSTOM_API_KEY. */
    keySource?: "hub";
  };
  hasSecret: boolean;
  updatedAt: number;
}

/**
 * `GET /api/model/connections` response. Capabilities tell the web app which
 * connection kinds the Worker can actually use; no credential is included.
 */
export interface ApiModelConnectionsResponse {
  connections: ApiConnection[];
  capabilities: ApiModelConnectionsCapabilities;
}

export interface ApiBotModel {
  botId: string;
  connectionId: string | null;
  modelId: string | null;
  connection: ApiConnection | null;
}

export type ApiChatGptDeviceLoginStatus =
  | "pending"
  | "connected"
  | "expired"
  | "failed"
  | "not_started";

/**
 * Device-code sign-in state for the ChatGPT connection. Never includes the
 * provider's device code, tokens, or other secrets.
 */
export interface ApiChatGptDeviceLogin {
  status: ApiChatGptDeviceLoginStatus;
  userCode?: string;
  verificationUri?: string;
  expiresAt?: number;
  intervalSeconds?: number;
  message?: string;
  connection?: ApiConnection;
}

/** One visible Codex model offered for the ChatGPT connection. */
export interface ApiCodexModel {
  id: string;
  displayName: string;
  description: string;
  priority: number;
  defaultReasoningLevel?: string;
}

/**
 * Model picker catalog for the ChatGPT connection. It always comes from the
 * live provider; nothing here contains a token or account credential.
 */
export interface ApiCodexModelCatalog {
  models: ApiCodexModel[];
  defaultModelId: string;
  source: "live";
  status: "ok";
  refreshed?: boolean;
}

/**
 * App-level events on the single `/api/events` stream. They carry no bot id
 * or per-bot sequence: the Hub is authoritative for these and sends the
 * current state once on every connect.
 */
export const API_APP_EVENT_TYPES = [
  "app.state",
  "machine.status",
  "machines.changed",
  "screen.lease",
  "bot.created",
  "bot.deleted",
  "passkeys.changed",
  "inbox.changed",
] as const;
export type ApiAppEventType = (typeof API_APP_EVENT_TYPES)[number];

export type ApiAppEvent =
  | {
      type: "app.state";
      at: number;
      /** Authoritative bot list for this connection. */
      bots: ApiBot[];
      /** Authoritative computer list, including live presence. */
      machines: ApiMachine[];
      /** Pending inbox items per bot id. Absent on an older Worker. */
      inboxCounts?: Record<string, number>;
    }
  | {
      /** A bot's inbox changed. Carries the new count; the list is fetched. */
      type: "inbox.changed";
      at: number;
      botId: string;
      pending: number;
    }
  | {
      type: "machine.status";
      at: number;
      machineId: string;
      online: boolean;
      lastSeen: number | null;
    }
  | { type: "machines.changed"; at: number }
  | {
      type: "screen.lease";
      at: number;
      machineId: string;
      holder: ApiScreenLeaseHolder | null;
    }
  | { type: "bot.created"; at: number; bot: ApiBot }
  | { type: "bot.deleted"; at: number; botId: string }
  /** A passkey changed somewhere. Read the notices for this device again. */
  | { type: "passkeys.changed"; at: number };

/**
 * Static heartbeat frames for the event stream. The literal request matches
 * the Hub's WebSocket Hibernation auto-response so an idle ping never wakes
 * the Durable Object.
 */
export const API_EVENT_STREAM_PING = '{"t":"ping"}';
export const API_EVENT_STREAM_PONG = '{"t":"pong"}';

/** Client to server handshake on `/api/events`. */
export interface ApiAppStreamSync {
  type: "sync";
  /** Last applied sequence per bot; omitted bots resume from 0. */
  cursors: Record<string, number>;
}

/** Server marker that every bot's catch-up for this connection was attempted. */
export interface ApiAppStreamReady {
  type: "ready";
  at: number;
}

export const API_EVENT_TYPES = [
  "session.message",
  "run.started",
  "run.delta",
  "run.spec",
  "run.tool",
  "run.image",
  "run.paused",
  "run.resumed",
  "run.retrying",
  "run.finished",
  "run.blocked",
  "connection.status",
  "memory.changed",
  "routine.changed",
  "routine.fired",
  "approval.requested",
  "approval.resolved",
  "secret.requested",
  "secret.resolved",
  "work.changed",
  "work.removed",
  "soul.changed",
] as const;
export type ApiEventType = (typeof API_EVENT_TYPES)[number];

interface ApiEventBase {
  /** Monotonic per bot. Reconnect with `?after=<last seq>`. */
  seq: number;
  botId: string;
  at: number;
}

export type ApiEvent =
  | (ApiEventBase & {
      type: "session.message";
      sessionId: string;
      message: ApiMessage;
    })
  | (ApiEventBase & {
      type: "run.started";
      sessionId: string;
      run: ApiRun;
    })
  | (ApiEventBase & {
      type: "run.delta";
      sessionId: string;
      runId: string;
      text: string;
      /** Replaces the streamed text so far (for example after a model retry). */
      replace?: boolean;
    })
  | (ApiEventBase & {
      /**
       * Raw ```spec block text for a live preview. Kept apart from run.delta so
       * clients that do not know this event never show raw JSON as prose.
       */
      type: "run.spec";
      sessionId: string;
      runId: string;
      text: string;
      /**
       * Replaces the preview so far. A replacement with empty text and no
       * `done` removes the preview (for example after a model retry).
       */
      replace?: boolean;
      /** True when every spec block opened so far has closed. */
      done?: boolean;
    })
  | (ApiEventBase & {
      type: "run.tool";
      sessionId: string;
      runId: string;
      toolName: string;
      status: "started" | "finished" | "error" | "skipped_machine_offline";
      /**
       * Present when the tool ran on a paired computer, never for remote
       * connectors. Allows clients to distinguish computers from connectors.
       */
      machineId?: string;
      /**
       * Present when the tool ran on a paired computer, or the connector/server
       * name for a remote connector tool.
       */
      machineName?: string;
    })
  | (ApiEventBase & {
      type: "run.image";
      sessionId: string;
      runId: string;
      image: ApiImage;
    })
  | (ApiEventBase & {
      type: "run.paused";
      sessionId: string;
      runId: string;
    })
  | (ApiEventBase & {
      type: "run.resumed";
      sessionId: string;
      runId: string;
    })
  | (ApiEventBase & {
      type: "run.retrying";
      sessionId: string;
      runId: string;
      retrying: boolean;
    })
  | (ApiEventBase & {
      type: "run.finished";
      sessionId: string;
      runId: string;
      status: "done" | "stopped" | "failed";
      text?: string;
      message?: ApiMessage;
    })
  | (ApiEventBase & {
      type: "run.blocked";
      sessionId: string;
      blocked: ApiBlocked;
    })
  | (ApiEventBase & {
      type: "connection.status";
      connection: ApiConnection;
    })
  | (ApiEventBase &
      ApiMemoryReceipt & {
        type: "memory.changed";
      })
  | (ApiEventBase & {
      type: "routine.changed";
      action: ApiRoutineAction;
      routineId: string;
      routine: ApiRoutine | null;
    })
  | (ApiEventBase & {
      type: "routine.fired";
      routineId: string;
      sessionId: string | null;
      scheduledFor: number;
      status: "started" | "finished" | "failed" | "skipped" | "skipped_machine_offline";
      runId?: string;
      reason?: string;
    })
  | (ApiEventBase & {
      type: "approval.requested";
      sessionId: string;
      runId: string;
      approval: ApiApproval;
    })
  | (ApiEventBase & {
      type: "approval.resolved";
      sessionId: string;
      runId: string;
      approval: ApiApproval;
    })
  | (ApiEventBase & {
      type: "secret.requested";
      sessionId: string;
      runId: string;
      request: ApiSecretRequest;
    })
  | (ApiEventBase & {
      type: "secret.resolved";
      sessionId: string;
      runId: string;
      resolution: ApiSecretResolution;
    })
  | (ApiEventBase & {
      /** The whole Work item. Only the latest one per run is kept. */
      type: "work.changed";
      sessionId: string;
      runId: string;
      item: ApiWorkItem;
    })
  | (ApiEventBase & {
      /** A chat was deleted, and its work with it. */
      type: "work.removed";
      sessionId: string;
    })
  | (ApiEventBase & {
      /** The bot changed its own soul, or the owner undid that. */
      type: "soul.changed";
      action: "learned" | "undone";
      sessionId: string;
      runId: string;
      change: ApiLearnedSoul;
      /** The bot's soul after this event. */
      soul: string;
      /** `ApiBot.soulVersion` after this event; an older one must not replace a newer soul. */
      soulVersion: number;
    });

/** Body for `POST /api/bots/:botId/sessions/:sessionId/messages`. */
export interface ApiSendRequest {
  text: string;
  /** Optional client idempotency key; becomes the stored user message id. */
  clientId?: string;
  /** Browser IANA time zone, used for the prompt date and current_time. */
  timeZone?: string;
}

/** Body for clicking a validated REPLY_ACTION in a stored reply. */
export interface ApiReplyClickRequest {
  elementId: string;
  /** Which block of the message; omitted for older single-card messages. */
  blockId?: string;
  /** Index of the tapped option, for a `Choices` element. */
  option?: number;
}

/** Body for `POST .../messages/:messageId/submit`, the answer to a reply form. */
export interface ApiFormSubmitRequest {
  blockId: string;
  elementId: string;
  values: FormValues;
  /** Client idempotency key: the same id never sends twice. */
  submissionId: string;
}

export interface ApiErrorBody {
  error: {
    code: string;
    message: string;
  };
}
