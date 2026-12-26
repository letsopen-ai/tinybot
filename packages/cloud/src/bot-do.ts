import { DurableObject } from "cloudflare:workers";
import { Lifecycle } from "agents/lifecycle";
import { PiHarness, type PiSession } from "agents/harness/pi";
import {
  createRegistry,
  Harness,
  ProviderDoc,
  UsageDoc,
  type EntryRecord,
  type Extension,
} from "@earendil-works/pi-durable";
import {
  createModels,
  fauxAssistantMessage,
  fauxProvider,
  fauxToolCall,
  type MutableModels,
  type TranscriptContext,
} from "@earendil-works/pi-ai";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import type {
  ApiBlocked,
  ApiConnectionKind,
  ApiEvent,
  ApiFormRef,
  ApiMemory,
  ApiMemoryAction,
  ApiMemoryReceipt,
  ApiImage,
  ApiMessage,
  ApiMessageOutcome,
  ApiApproval,
  ApiApprovalDecision,
  ApiInboxCallDetails,
  ApiRun,
  ApiSecretRequest,
  ApiUsageDailyLimit,
  ApiUsagePrices,
  ApiWorkItem,
  ApiWorkPage,
  ApiWorkState,
  ApiWorkWaiting,
  Origin,
  ReplyBlock,
} from "@tinybots/protocol";
import {
  extractStreamingSpec,
  stripSpecFences,
  type StreamingSpec,
} from "@tinybots/protocol";
import type { Env } from "./env";
import { getHub } from "./auth/session";
import {
  normalizeCanonicalMemory,
  type BotRecord,
  type MemoryKind,
  type MemoryRecord,
  type MemoryScope,
  type ModelConnectionRecord,
  type RoutineRecord,
  type SessionRecord,
} from "./hub/store";
import {
  buildStaticConversationPrompt,
  currentDateLine,
  routineContextLine,
} from "./bot/system-prompt";
import {
  CONVERSATION_PREFIX_VERSION,
  composeRuntimeContextNote,
  computeBoundaryFingerprint,
  formatMemoryUpdateContext,
  frozenPrefixMissesMachines,
  isValidFrozenPrefix,
  memoryIdFromSnapshotKey,
  memorySnapshotKey,
  staleInjectedMemoryKeys,
  type FrozenConversationPrefix,
} from "./bot/prefix";
import { RunArtifactCache } from "./bot/artifacts";
import type { RegisterRunArtifactInput } from "./bot/artifacts";
import type { HistoryHygieneOptions } from "./bot/history";
import {
  decodeImageBase64,
  MAX_IMAGES_PER_BOT_BYTES,
  MAX_IMAGES_PER_REPLY,
  RunImageCache,
  toApiImage,
  type ImageMimeType,
  type RegisterRunImageInput,
  type RegisterRunImageResult,
} from "./bot/images";
import {
  formatButtonNote,
  formatFormNote,
  validateFormSubmission,
  validateReply,
  validateReplyClick,
} from "./bot/reply";
import { secretResolution } from "./secrets/service";
import { secretNote, type SecretToolInput } from "./secrets/tool";
import {
  ensureArtifactSchema,
  readArtifact,
  saveArtifacts,
  type StoredArtifact,
} from "./bot/stored-artifacts";
import {
  AsyncJobSignal,
  createToolRegistry,
  LEARNING_TOOL_NAMES,
  PauseSignal,
  ScreenLeaseSignal,
  type BotToolRegistry,
  type MemoryToolOutcome,
  type ScreenWaitRecord,
  type ToolRun,
  type UnknownResultReport,
} from "./bot/tools";
import type { ScreenWakeupRecord } from "./hub/screen-lease";
import {
  THINKING_ACTION,
  plainLabel,
  toolAction,
  unknownSummary,
  type ToolTarget,
} from "./deck/action";
import { clampPageSize, pageOf, type DeckCursor } from "./deck/cursor";
import { addedLines, isCopiedText } from "./deck/provenance";
import { resultLine, type TranscriptCall, unknownNote } from "./deck/result";
import { soulHash } from "./deck/soul";
import type { SoulChange, UnknownResultInput } from "./deck/store";
import { memoryReceiptFromEvent, toApiMemory } from "./memory";
import { MAX_BOT_SOUL_CHARS } from "./bot/soul";
import {
  MachineBroker,
  brokerExtensionName,
  isBrokerExtensionName,
  type BrokerHub,
} from "./broker";
import {
  CONNECTOR_CALL_TOOL,
  CONNECTOR_READ_TOOL,
  CUA_ACT_TOOL,
  CUA_OBSERVE_TOOL,
} from "./tools/catalog";
import { toApiRoutine, routineToolText } from "./routines/api";
import type { RoutineStartInput, RoutineStartResult } from "./routines/scheduler";
import {
  APPROVAL_TTL_MS,
  ApprovalSignal,
  ConnectorRuntime,
  connectorExtensionName,
  isConnectorExtensionName,
  toApiApproval,
  type ConnectorHub,
  type ConnectorToolsForBot,
} from "./connectors";
import {
  blockedResult,
  checkConnection,
  createModelRuntime,
  persistCheckedChatGptRefresh,
  type CheckedConnection,
  type ModelEnv,
  type ModelRef,
} from "./models/connections";
import {
  providerFailureText,
  safeProviderCfMitigated,
  safeProviderContentType,
  safeProviderErrorCode,
  safeProviderErrorParam,
  safeProviderErrorReason,
  safeProviderIdentifier,
  safeProviderRequestId,
  type ProviderErrorDetails,
  type ProviderErrorEvent,
} from "./models/provider-errors";

/** Tools that carry another tool's arguments under `args`. */
const DISPATCHERS: ReadonlySet<string> = new Set([
  CONNECTOR_CALL_TOOL,
  CONNECTOR_READ_TOOL,
  CUA_ACT_TOOL,
  CUA_OBSERVE_TOOL,
]);
const ACTIVE_STATUSES = "('running', 'paused', 'stopping')";

function isActiveRunStatus(status: string): boolean {
  return status === "running" || status === "paused" || status === "stopping";
}

export const DEFAULT_CHAT_MAX_TURNS = 50;
/** How many chats of one bot may have a run in flight at once. */
export const DEFAULT_MAX_CONCURRENT_RUNS = 3;
export const DEFAULT_ROUTINE_MAX_TURNS = 20;
export const DEFAULT_ROUTINE_RUN_TOKENS = 250_000;
export const DEFAULT_ROUTINE_RUN_USD = 2;
export const LONG_CHAT_NOTIFY_MS = 30_000;
const VIEWER_TTL_MS = 60_000;
const MODEL_RETRY = {
  enabled: true,
  maxRetries: 3,
  baseDelayMs: 750,
  maxAgentDelayMs: 8_000,
};

interface RunCaps {
  maxTurns: number;
  tokenLimit: number | null;
  moneyLimitUsd: number | null;
  connectionKind: ApiConnectionKind;
  prices: ApiUsagePrices;
  hardStop: boolean;
  dailyLimit: ApiUsageDailyLimit | null;
  timeZone: string;
}

interface AsyncJobRow extends Record<string, SqlStorageValue> {
  call_id: string;
  run_id: string;
  task_id: number;
  machine_id: string;
  tool_name: string;
  created_at: number;
}

type ScriptedArgs = Record<string, string | number | boolean | null | string[]>;

interface ScriptedUsage {
  input?: number;
  output?: number;
  cacheRead?: number;
  cacheWrite?: number;
  costTotal?: number;
  totalFromProvider?: boolean;
}

type ScriptedTurn =
  | { readonly kind: "text"; readonly text: string; readonly usage?: ScriptedUsage }
  | { readonly kind: "echoLastToolResult"; readonly suffix?: string }
  | { readonly kind: "error"; readonly message: string; readonly text?: string }
  | {
      readonly kind: "toolCall";
      readonly name: string;
      readonly args: ScriptedArgs;
      readonly id: string;
      readonly usage?: ScriptedUsage;
    }
  | {
      readonly kind: "toolCalls";
      readonly calls: readonly {
        readonly name: string;
        readonly args: ScriptedArgs;
        readonly id: string;
      }[];
      readonly usage?: ScriptedUsage;
    };

interface RunRow extends Record<string, SqlStorageValue> {
  id: string;
  bot_id: string;
  session_id: string;
  session_title: string;
  operation_id: string;
  status: string;
  paused: number;
  started_at: number;
  updated_at: number;
  usage_before_json: string;
  connection_id: string;
  connection_kind: ApiConnectionKind;
  model_id: string;
  timezone: string;
  origin: string;
  routine_id: string | null;
  routine_occurrence_key: string | null;
  routine_scheduled_for: number | null;
  usage_recorded: number;
  usage_record_json: string | null;
  usage_per_conversation: number;
  retrying: number;
  limit_reason: string | null;
  active_machine_id: string | null;
  active_machine_name: string | null;
  /** Active time banked so far. Null on runs finished before it was recorded. */
  active_ms: number | null;
  /** When the clock last started; null while paused and once finished. */
  clock_started_at: number | null;
  finished_at: number | null;
  /** One line for the Deck about how the run ended. */
  result_text: string | null;
  /** The soul version this run works from; a change drafted on another is refused. */
  soul_hash: string | null;
}

interface MessageRow extends Record<string, SqlStorageValue> {
  id: string;
  session_id: string;
  role: string;
  text: string;
  rich_json: string | null;
  rich_fallback_json: string | null;
  outcome_json: string | null;
  blocks_json: string | null;
  via: string | null;
  interaction_json: string | null;
  run_id: string | null;
  created_at: number;
}

interface SessionRow extends Record<string, SqlStorageValue> {
  hub_id: string;
  pi_id: string;
  title: string;
  created_at: number;
  last_used_at: number;
}

interface EventRow extends Record<string, SqlStorageValue> {
  seq: number;
  data_json: string;
}

interface ScreenWaitRow extends Record<string, SqlStorageValue> {
  run_id: string;
  machine_id: string;
  machine_name: string;
  call_id: string;
  task_id: number;
  holder_bot_id: string;
  holder_bot_name: string;
  holder_session_id: string;
  holder_session_title: string;
  expires_at: number;
  created_at: number;
}

interface ToolCallRow extends Record<string, SqlStorageValue> {
  run_id: string;
  call_id: string;
  tool_name: string;
  status: string;
  output: string | null;
  machine_name: string | null;
  target: string | null;
  created_at: number;
}

interface ImageRow extends Record<string, SqlStorageValue> {
  id: string;
  session_id: string;
  run_id: string;
  message_id: string | null;
  call_id: string;
  mime_type: string;
  width: number;
  height: number;
  byte_length: number;
  caption: string | null;
  source_kind: string;
  source_label: string;
  data: ArrayBuffer | null;
  created_at: number;
}

interface StoredShownImage {
  id: string;
  mimeType: ImageMimeType;
  width: number;
  height: number;
  caption?: string;
  source: "computer" | "connector";
  sourceLabel: string;
  createdAt: number;
  bytes: ArrayBuffer;
}

interface ImagePolicy {
  maxPerReply: number;
  maxTotalBytes: number;
}

interface SecretNoteRow extends Record<string, SqlStorageValue> {
  request_id: string;
  run_id: string;
  status: string;
  note: string;
  requested_at: number;
}

interface UnknownNoteRow extends Record<string, SqlStorageValue> {
  blocked_at: number | null;
  unknown_id: string;
  session_id: string;
  run_id: string;
  decision: string;
  note: string;
}

interface ParkedToolRow extends Record<string, SqlStorageValue> {
  task_id: number;
  run_id: string;
  call_id: string;
  tool_name: string;
}

interface UsageTotals {
  input: number;
  output: number;
  cacheRead: number;
  costTotal: number;
  providerCostTotal: number;
}

function parseUsageTotals(raw: string): UsageTotals {
  try {
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    const num = (key: string): number =>
      typeof parsed[key] === "number" && Number.isFinite(parsed[key] as number)
        ? Math.max(0, parsed[key] as number)
        : 0;
    return {
      input: num("input"),
      output: num("output"),
      cacheRead: num("cacheRead"),
      costTotal: num("costTotal"),
      providerCostTotal: num("providerCostTotal"),
    };
  } catch {
    return { input: 0, output: 0, cacheRead: 0, costTotal: 0, providerCostTotal: 0 };
  }
}

interface UsageRecordSnapshot {
  inputTokens: number;
  outputTokens: number;
  cachedTokens: number;
  reportedCostUsd: number | null;
  finishedAt: number;
}

function parseUsageSnapshot(raw: string | null): UsageRecordSnapshot | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    const token = (key: string): number | null => {
      const value = parsed[key];
      return typeof value === "number" && Number.isInteger(value) && value >= 0
        ? value
        : null;
    };
    const inputTokens = token("inputTokens");
    const outputTokens = token("outputTokens");
    const cachedTokens = token("cachedTokens");
    const finishedAt = token("finishedAt");
    if (
      inputTokens === null ||
      outputTokens === null ||
      cachedTokens === null ||
      finishedAt === null
    ) {
      return null;
    }
    const cost = parsed.reportedCostUsd;
    const reportedCostUsd =
      typeof cost === "number" && Number.isFinite(cost) && cost >= 0 ? cost : null;
    return { inputTokens, outputTokens, cachedTokens, reportedCostUsd, finishedAt };
  } catch {
    return null;
  }
}

/** Banks the running clock and closes a run. Takes the finish time twice. */
const CLOSE_CLOCK = `active_ms = CASE WHEN clock_started_at IS NULL THEN active_ms
  ELSE active_ms + MAX(0, ? - clock_started_at) END, clock_started_at = NULL, finished_at = ?`;

const COPIED_TEXT_REFUSAL =
  "Not saved: that text was copied from a tool result (a web page, file or message), and I only learn from what the owner tells me. If the owner wants this, they can write it in chat.";

function routineOfflineReason(names: readonly string[]): string {
  if (names.length === 1) return `${names[0]} was offline`;
  if (names.length === 2) return `${names[0]} and ${names[1]} were offline`;
  return `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]} were offline`;
}

function own(object: object, key: string): unknown {
  return Object.prototype.hasOwnProperty.call(object, key)
    ? (object as Record<string, unknown>)[key]
    : undefined;
}

function liveAssistantText(live: unknown): string {
  if (!live || typeof live !== "object") return "";
  const generation = own(live, "generation");
  if (!generation || typeof generation !== "object") return "";
  const message = own(generation, "message");
  if (!message || typeof message !== "object") return "";
  const content = own(message, "content");
  if (!Array.isArray(content)) return "";
  let text = "";
  for (const block of content) {
    if (!block || typeof block !== "object") continue;
    if (own(block, "type") === "text" && typeof own(block, "text") === "string") {
      text += own(block, "text") as string;
    }
  }
  return text;
}

function assistantTurnTexts(entries: readonly EntryRecord[], since: number): string[] {
  const parts: string[] = [];
  for (const entry of entries) {
    if (!entry.model) continue;
    for (const message of entry.model) {
      if (message.role !== "assistant" || message.timestamp < since) continue;
      if (
        message.stopReason === "error" ||
        message.stopReason === "aborted" ||
        message.stopReason === "pending" ||
        message.stopReason === "deferred"
      ) {
        continue;
      }
      const text = message.content
        .filter((block): block is { type: "text"; text: string } => block.type === "text")
        .map((block) => block.text)
        .join("");
      const trimmed = text.trim();
      if (trimmed.length > 0) parts.push(trimmed);
    }
  }
  return parts;
}

function joinAssistantText(completed: string, live: string): string {
  if (!completed) return live;
  if (!live) return completed;
  if (completed.endsWith(live)) return completed;
  return `${completed}\n\n${live}`;
}

/** Hide real card and artifact fences, and a partial one, from streamed prose. */
function visibleStreamText(text: string): string {
  return stripSpecFences(text, { holdPartialFence: true, artifactNotes: true });
}

type StreamType = "run.delta" | "run.spec";

interface DeltaBuffer {
  type: StreamType;
  runId: string;
  sessionId: string;
  text: string;
  done?: boolean;
}

interface RunTiming {
  firstOutputAt?: number;
  lastOutputAt?: number;
  outputChars: number;
  specOpenedAt?: number;
  specClosedAt?: number;
}

/** Size of the in-flight assistant message, counting every block the model writes. */
function liveOutputChars(live: unknown): number {
  const generation = live && typeof live === "object" ? own(live, "generation") : null;
  const message = generation && typeof generation === "object" ? own(generation, "message") : null;
  const content = message && typeof message === "object" ? own(message, "content") : null;
  if (!Array.isArray(content) || content.length === 0) return 0;
  return JSON.stringify(content).length;
}

function defaultMaxTurns(origin: string, bot: Pick<BotRecord, "routineCaps">): number {
  if (origin === "routine" && bot.routineCaps !== false) return DEFAULT_ROUTINE_MAX_TURNS;
  return DEFAULT_CHAT_MAX_TURNS;
}

function failureText(
  raw: string | undefined,
  providerError?: ProviderErrorDetails | null,
): string {
  return providerFailureText(raw, providerError);
}

function normalizedTimeZone(value: string | undefined): string {
  if (!value) return "UTC";
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: value }).format(new Date());
    return value;
  } catch {
    return "UTC";
  }
}

export class BotDO extends DurableObject<Env> {
  readonly botId: string;
  readonly instanceId = crypto.randomUUID();

  readonly #faux = fauxProvider({
    provider: "tinybot-fake",
    models: [
      {
        id: "tinybot-fake",
        name: "Fake model",
        reasoning: false,
        input: ["text", "image"],
        contextWindow: 100_000,
        maxTokens: 8_000,
      },
    ],
  });
  readonly #models: MutableModels = createModels();
  readonly #registry = createRegistry();
  readonly #tools: BotToolRegistry;
  readonly #broker: MachineBroker;
  readonly #connectors: ConnectorRuntime;
  readonly #runImages = new RunImageCache();
  readonly #runArtifacts = new RunArtifactCache();
  readonly #runTokens = new Map<string, string>();
  readonly #loops = new Map<string, Promise<void>>();
  readonly #runFailures = new Map<string, string>();
  readonly #providerErrors = new Map<string, ProviderErrorDetails>();
  readonly #providerSessionByRun = new Map<string, string>();
  readonly #runByProviderSession = new Map<string, string>();
  readonly #runCaps = new Map<string, RunCaps>();
  readonly #ceilingReasons = new Map<string, string>();
  readonly #ceilingTimers = new Map<string, ReturnType<typeof setTimeout>>();
  readonly #ceilingChecks = new Map<string, Promise<void>>();
  readonly #ceilingRerun = new Set<string>();
  /** Unflushed run.delta / run.spec text, keyed by `${type}:${runId}`. */
  readonly #deltaBuffers = new Map<string, DeltaBuffer>();
  /** Timing of each tracked run's model output, for the run_timing log. */
  readonly #runTimings = new Map<string, RunTiming>();
  readonly #deltaTimers = new Map<string, ReturnType<typeof setTimeout>>();
  readonly #recoveryBlockedReasons = new Map<string, string>();
  #sendLock: Promise<void> = Promise.resolve();
  readonly #sessionPromises = new Map<string, Promise<PiSession>>();
  #approvalReconcileTimer: ReturnType<typeof setTimeout> | null = null;
  #hubFlush: Promise<void> | null = null;
  /** Calls a computer answered "busy" to, as `runId:callId`. Not kept over a restart. */
  readonly #busyCalls = new Set<string>();
  /** Last Deck row sent per active run, so nothing is sent twice. */
  readonly #lastWork = new Map<string, string>();
  #unknownRetry: ReturnType<typeof setTimeout> | null = null;
  #unknownRetryAttempts = 0;
  /** Settles when the constructor's gate opens. No turn may start before that. */
  readonly #gate: Promise<void>;
  #hubPendingEvents: ApiEvent[] = [];
  #hubRetryTimer: ReturnType<typeof setTimeout> | null = null;
  #hubRetryAttempts = 0;

  readonly pi: PiHarness;
  readonly lifecycle: Lifecycle<Env>;

  #started = false;
  #recovered = false;

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    this.botId = ctx.id.name ?? "";
    this.#ensureSchema();

    if (this.#getKv("test_mode") === "1") {
      this.#models.setProvider(this.#faux.provider);
    }
    this.#bindScriptQueue();

    const toolDeps = {
      now: () => new Date(),
      currentRun: (conversationId?: string | number) => this.#currentToolRun(conversationId),
      currentRunById: (runId: string) => this.#toolRunById(runId),
      isPaused: (runId: string) => this.#isRunPaused(runId),
      shouldHoldTool: (runId: string) => this.#shouldHoldTool(runId),
      verifyRunToken: (runId: string, toolName?: string) =>
        this.#verifyRunToken(runId, toolName ?? "current_time"),
      parkTool: (input: {
        runId: string;
        taskId: number;
        callId: string;
        toolName: string;
      }) => this.#parkTool(input.runId, input.taskId, input.callId, input.toolName),
      clearParkedTool: (runId: string, callId: string) => this.#clearParkedTool(runId, callId),
      recordAsyncJob: (input: {
        runId: string;
        taskId: number;
        callId: string;
        machineId: string;
        toolName: string;
      }) => this.#recordAsyncJob(input),
      clearAsyncJob: (callId: string) => this.#clearAsyncJob(callId),
      listAsyncJobs: (runId: string) => this.#listAsyncJobs(runId),
      listAllAsyncJobs: () => this.#listAllAsyncJobs(),
      afterAsyncDispatch: async () => {
        const raw = this.#getKv("test_after_async_dispatch_delay_ms");
        const ms = raw ? Number(raw) : NaN;
        if (Number.isFinite(ms) && ms > 0) {
          await new Promise((resolve) => setTimeout(resolve, ms));
        }
      },
      longJobDeadlineMs: () => {
        const raw = this.#getKv("test_long_job_deadline_ms");
        const value = raw ? Number(raw) : NaN;
        return Number.isFinite(value) && value > 0 ? value : null;
      },
      asyncJobGraceMs: () => {
        const raw = this.#getKv("test_async_job_grace_ms");
        const value = raw ? Number(raw) : NaN;
        return Number.isFinite(value) && value >= 0 ? value : 15_000;
      },
      checkCeiling: (runId: string) => this.#checkRunCeiling(runId),
      recordToolCall: (input: {
        runId: string | null;
        callId: string;
        toolName: string;
        status: "started" | "finished" | "error" | "skipped_machine_offline";
        output?: string;
        machineId?: string;
        machineName?: string;
      }) => this.#recordToolCall(input),
      recordUnknownResult: (input: UnknownResultReport) => this.#recordUnknownResult(input),
      setComputerBusy: (callKey: string, busy: boolean) => this.#setComputerBusy(callKey, busy),
      recordScreenWait: (input: ScreenWaitRecord) => this.#recordScreenWait(input),
      clearScreenWait: (runId: string, callId?: string, machineId?: string) =>
        this.#clearScreenWait(runId, callId, machineId),
      onRunParked: (runId: string) => {
        const run = this.#runRow(runId);
        if (run) {
          // Finding 5: release held leases only; keep queued waits on other machines.
          this.#syncRunClock(runId);
          this.#emitWork(runId);
          this.ctx.waitUntil(
            this.#broker.releaseHeldScreenForRun(run.id, run.session_id).catch(() => undefined),
          );
        }
      },
      saveMemory: (input: {
        callId: string;
        text: string;
        kind: MemoryKind;
        scope: MemoryScope;
        replaces?: string;
        runId: string;
        sessionId: string;
      }) => this.#saveMemoryFromTool(input),
      forgetMemory: (input: { callId: string; id: string; runId: string; sessionId: string }) =>
        this.#forgetMemoryFromTool(input),
      proposeSoul: (input: {
        callId: string;
        text: string;
        runId: string;
        sessionId: string;
      }) => this.#proposeSoulFromTool(input),
      requestSecret: (input: SecretToolInput) => this.#requestSecretFromTool(input),
      stepApprovals: {
        resolveStepMachine: async (
          _run: ToolRun,
          machineHint?: string,
        ): Promise<{ ok: true; id: string; name: string } | { ok: false; error: string }> => {
          const machines = await this.#hub().listMachinesForBot(this.botId);
          const active = machines.filter((m) => m.state === "active");
          if (active.length === 0) {
            return { ok: false, error: "No computer is available for this bot." };
          }
          if (machineHint && machineHint.trim()) {
            const needle = machineHint.trim().toLowerCase();
            const found = active.find(
              (m) => m.id.toLowerCase() === needle || m.name.toLowerCase() === needle,
            );
            if (!found) {
              return {
                ok: false,
                error: `Computer "${machineHint}" is not available. Choose one of: ${active.map((m) => m.name).join(", ")}.`,
              };
            }
            return { ok: true, id: found.id, name: found.name };
          }
          const bot = await this.#hub().getBot(this.botId).catch(() => null);
          if (bot?.pinnedMachineId) {
            const pinned = active.find((m) => m.id === bot.pinnedMachineId);
            if (pinned) return { ok: true, id: pinned.id, name: pinned.name };
          }
          if (active.length === 1) {
            return { ok: true, id: active[0]!.id, name: active[0]!.name };
          }
          return {
            ok: false,
            error: `Specify which computer this step is on. Available: ${active.map((m) => m.name).join(", ")}.`,
          };
        },
        createStepApproval: (input: {
          runId: string;
          sessionId: string;
          callId: string;
          machineId: string;
          machineName: string;
          stepKind: "pay" | "send" | "delete" | "account";
          question: string;
          target: string;
          argsSummary: string;
          argumentsJson: string;
          createdAt: number;
          expiresAt: number;
        }) =>
          this.#hub().createApproval({
            runId: input.runId,
            botId: this.botId,
            machineId: input.machineId,
            toolName: "ask_owner_first",
            argsSummary: input.argsSummary,
            createdAt: input.createdAt,
            expiresAt: input.expiresAt,
            kind: "step",
            stepKind: input.stepKind,
            connectorName: input.machineName,
            sessionId: input.sessionId,
            callId: input.callId,
            argumentsJson: input.argumentsJson,
          }),
        getApproval: (approvalId: string) => this.#hub().getApproval(approvalId),
        expireApproval: (approvalId: string, resolvedAt: number) =>
          this.#hub()
            .resolveApproval(approvalId, { status: "expired", resolvedAt })
            .catch(() => null),
        cancelApproval: (approvalId: string, resolvedAt: number) =>
          this.#hub()
            .cancelStepApproval(approvalId, resolvedAt)
            .catch(() => null),
        activateStepGrant: (approvalId: string) => this.#hub().activateStepGrant(approvalId),
        rememberStepApproval: (input: {
          approvalId: string;
          taskId: number;
          runId: string;
          callId: string;
        }) => {
          this.ctx.storage.sql.exec(
            `INSERT OR REPLACE INTO bot_step_approvals
               (approval_id, task_id, run_id, call_id, created_at)
             VALUES (?, ?, ?, ?, ?)`,
            input.approvalId,
            input.taskId as unknown as number,
            input.runId,
            input.callId,
            this.#now(),
          );
          this.#syncRunClock(input.runId);
          this.#emitWork(input.runId);
        },
        forgetStepApproval: (approvalId: string) => {
          const row = this.ctx.storage.sql
            .exec<{ run_id: string }>(
              "SELECT run_id FROM bot_step_approvals WHERE approval_id = ?",
              approvalId,
            )
            .toArray()[0];
          this.ctx.storage.sql.exec(
            "DELETE FROM bot_step_approvals WHERE approval_id = ?",
            approvalId,
          );
          if (row) {
            this.#syncRunClock(row.run_id);
            this.#emitWork(row.run_id);
          }
        },
        appendApprovalEvent: (kind: "requested" | "resolved", approval: ApiApproval) =>
          this.#emitApprovalEvent(kind, approval),
        approvalTtlMs: () => this.#approvalTtlMs(),
      },
      registerRunImage: (input: RegisterRunImageInput) => this.#runImages.add(input),
      getRunImage: (runId: string, id: string) => this.#runImages.get(runId, id),
      registerRunArtifact: (input: RegisterRunArtifactInput) =>
        this.#runArtifacts.add(input),
      getRunArtifact: (runId: string, id: string, sessionId: string) =>
        this.#runArtifacts.get(runId, id, sessionId),
      historyHygieneOptions: () => this.#historyHygieneOptions(),
      clearedToolResultIds: (sessionId: string) =>
        this.#readPrefix(sessionId)?.clearedToolResultIds ?? [],
      markToolResultsCleared: (sessionId: string, toolCallIds: readonly string[]) => {
        const prefix = this.#readPrefix(sessionId);
        if (!prefix) return;
        const known = new Set(prefix.clearedToolResultIds);
        let changed = false;
        for (const id of toolCallIds) {
          if (!known.has(id)) {
            known.add(id);
            prefix.clearedToolResultIds.push(id);
            changed = true;
          }
        }
        if (changed) this.#writePrefix(sessionId, prefix);
      },
      showImage: (input: {
        callId: string;
        runId: string;
        sessionId: string;
        imageId: string;
        caption?: string;
      }) => this.#showImageFromTool(input),
      createRoutineFromTool: (input: {
        callId: string;
        runId: string;
        sessionId: string;
        name: string;
        prompt: string;
        schedule: unknown;
        timeZone?: string;
        ownerTimeZone: string;
      }) => this.#createRoutineFromTool(input),
      listRoutinesFromTool: (input: {
        callId: string;
        runId: string;
        sessionId: string;
        ownerTimeZone: string;
      }) => this.#listRoutinesFromTool(input),
      updateRoutineFromTool: (input: {
        callId: string;
        runId: string;
        sessionId: string;
        id: string;
        name?: string;
        prompt?: string;
        schedule?: unknown;
        timeZone?: string;
        enabled?: boolean;
        ownerTimeZone: string;
      }) => this.#updateRoutineFromTool(input),
      deleteRoutineFromTool: (input: {
        callId: string;
        runId: string;
        sessionId: string;
        id: string;
      }) => this.#deleteRoutineFromTool(input),
    };
    this.#tools = createToolRegistry(toolDeps);
    this.#broker = new MachineBroker(
      this.botId,
      toolDeps,
      this.#liveHub<BrokerHub>(),
    );
    this.#connectors = new ConnectorRuntime(
      this.botId,
      {
        ...toolDeps,
        recordToolCall: (input) => this.#recordToolCall({ ...input, connector: true }),
        appendApprovalEvent: (kind: "requested" | "resolved", approval: ApiApproval) =>
          this.#emitApprovalEvent(kind, approval),
        signalApprovalTask: async (
          taskId: number,
          approvalId: string,
          decision: ApiApprovalDecision,
        ): Promise<boolean> => {
          const remaining = Number(this.#getKv("test_approval_wake_fail") ?? "0");
          if (Number.isFinite(remaining) && remaining > 0) {
            this.#setKv("test_approval_wake_fail", String(remaining - 1));
            throw new Error("forced approval wake failure");
          }
          const result = await this.pi.signal(
            taskId as never,
            ApprovalSignal,
            approvalId,
            { decision },
          );
          return result === "delivered" || result === "duplicate";
        },
        approvalTtlMs: () => this.#approvalTtlMs(),
        connectorDeadlineMs: () => this.#connectorDeadlineMs(),
        sql: this.ctx.storage.sql,
      },
      this.#liveHub<ConnectorHub>(),
    );
    this.#registry.install(this.#tools.extension);

    this.pi = new PiHarness({
      defaults: {
        model: { provider: "tinybot-fake", id: "tinybot-fake" },
        thinkingLevel: "off",
      },
      harness: ({ storage, context, instrument }) =>
        Harness.open(
          storage,
          instrument({
            models: this.#models,
            registry: this.#registry,
            settings: {
              toolExecution: "parallel",
              retry: MODEL_RETRY,
            },
          }),
          context,
        ),
    });
    this.lifecycle = Lifecycle.install(this).use(this.pi);

    this.#gate = ctx.blockConcurrencyWhile(async () => {
      await this.#prepareActiveRunModels();
      const activeRuns = this.#activeRunRows();
      this.#pruneStaleRunRows(activeRuns.map((run) => run.id));
      for (const activeRun of activeRuns) await this.#prepareBrokerForRun(activeRun);
      await this.lifecycle.start();
      this.#started = true;
      await this.#recoverActiveRun();
      await this.#resumeAsyncJobs().catch(() => undefined);
      const reconcileRetry = await this.#connectors
        .reconcileParkedApprovals()
        .catch(() => true);
      const stepReconcileRetry = await this.#reconcileParkedStepApprovals().catch(() => true);
      if (reconcileRetry || stepReconcileRetry) this.#scheduleApprovalReconcile();
      await this.#sweepUnrecordedUsage();
      const keepReservations = this.ctx.storage.sql
        .exec<{ id: string }>(
          `SELECT id FROM bot_runs
           WHERE status IN ${ACTIVE_STATUSES}
              OR (usage_recorded = 0 AND usage_record_json IS NOT NULL)`,
        )
        .toArray()
        .map((row) => row.id);
      await this.#hub()
        .pruneUsageReservations({ botId: this.botId, activeRunIds: keepReservations })
        .catch(() => undefined);
      await this.#broker
        .clearStaleUsage(activeRuns.map((run) => run.id))
        .catch(() => undefined);
      await this.#broker
        .clearStaleScreenLeases(activeRuns.map((run) => run.id))
        .catch(() => undefined);
      this.#pruneStaleScreenWaits(activeRuns.map((run) => run.id));
    });
    // Deliver what a restart interrupted, once the gate is open: a turn started
    // while it is held would wait for the gate, and the gate for the turn.
    ctx.waitUntil(
      this.#gate
        .then(() => this.#flushUnknownResults())
        .then(() => this.#continueAfterUnknown())
        .catch(() => undefined),
    );
  }

  // -------------------------------------------------------------------------
  // Durable storage
  // -------------------------------------------------------------------------

  #ensureSchema(): void {
    this.ctx.storage.sql.exec(`
      CREATE TABLE IF NOT EXISTS bot_kv (
        k TEXT PRIMARY KEY,
        v TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS bot_sessions (
        hub_id TEXT PRIMARY KEY,
        pi_id TEXT NOT NULL,
        title TEXT NOT NULL,
        created_at INTEGER NOT NULL,
        last_used_at INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS bot_messages (
        id TEXT PRIMARY KEY,
        session_id TEXT NOT NULL,
        role TEXT NOT NULL,
        text TEXT NOT NULL,
        rich_json TEXT,
        rich_fallback_json TEXT,
        outcome_json TEXT,
        blocks_json TEXT,
        via TEXT,
        interaction_json TEXT,
        own_words_json TEXT,
        run_id TEXT,
        created_at INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_bot_messages_session
        ON bot_messages (session_id, created_at ASC, id ASC);
      CREATE TABLE IF NOT EXISTS bot_runs (
        id TEXT PRIMARY KEY,
        bot_id TEXT NOT NULL,
        session_id TEXT NOT NULL,
        session_title TEXT NOT NULL,
        operation_id TEXT NOT NULL,
        status TEXT NOT NULL,
        paused INTEGER NOT NULL DEFAULT 0,
        started_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL,
        usage_before_json TEXT NOT NULL DEFAULT '{}',
        usage_per_conversation INTEGER NOT NULL DEFAULT 0,
        connection_id TEXT NOT NULL,
        connection_kind TEXT NOT NULL,
        model_id TEXT NOT NULL,
        timezone TEXT NOT NULL DEFAULT 'UTC',
        origin TEXT NOT NULL DEFAULT 'chat',
        routine_id TEXT,
        routine_occurrence_key TEXT,
        routine_scheduled_for INTEGER,
        usage_recorded INTEGER NOT NULL DEFAULT 0,
        usage_record_json TEXT,
        retrying INTEGER NOT NULL DEFAULT 0,
        limit_reason TEXT,
        active_machine_id TEXT,
        active_machine_name TEXT,
        active_ms INTEGER,
        clock_started_at INTEGER,
        finished_at INTEGER,
        result_text TEXT,
        soul_hash TEXT
      );
      CREATE TABLE IF NOT EXISTS bot_routine_occurrences (
        occurrence_key TEXT PRIMARY KEY,
        routine_id TEXT NOT NULL,
        scheduled_for INTEGER NOT NULL,
        run_id TEXT NOT NULL,
        created_at INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS bot_events (
        seq INTEGER PRIMARY KEY AUTOINCREMENT,
        event_type TEXT NOT NULL,
        run_id TEXT,
        data_json TEXT NOT NULL,
        call_id TEXT,
        created_at INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_bot_events_run
        ON bot_events (run_id, event_type, seq);
      CREATE TABLE IF NOT EXISTS bot_replies (
        message_id TEXT PRIMARY KEY,
        spec_json TEXT NOT NULL,
        text TEXT NOT NULL,
        created_at INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS bot_tool_calls (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        run_id TEXT,
        call_id TEXT NOT NULL,
        tool_name TEXT NOT NULL,
        status TEXT NOT NULL,
        output TEXT,
        machine_name TEXT,
        target TEXT,
        created_at INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_bot_tool_calls_run
        ON bot_tool_calls (run_id, call_id, id);
      CREATE TABLE IF NOT EXISTS bot_images (
        id TEXT PRIMARY KEY,
        session_id TEXT NOT NULL,
        run_id TEXT NOT NULL,
        message_id TEXT,
        call_id TEXT NOT NULL,
        mime_type TEXT NOT NULL,
        width INTEGER NOT NULL,
        height INTEGER NOT NULL,
        byte_length INTEGER NOT NULL,
        caption TEXT,
        source_kind TEXT NOT NULL,
        source_label TEXT NOT NULL,
        data BLOB,
        created_at INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_bot_images_session
        ON bot_images (session_id);
      CREATE INDEX IF NOT EXISTS idx_bot_images_run
        ON bot_images (run_id, created_at ASC);
      CREATE INDEX IF NOT EXISTS idx_bot_images_message
        ON bot_images (message_id, created_at ASC);
      CREATE UNIQUE INDEX IF NOT EXISTS idx_bot_images_call
        ON bot_images (run_id, call_id);
      CREATE TABLE IF NOT EXISTS bot_session_prefix (
        session_id TEXT PRIMARY KEY,
        version INTEGER NOT NULL,
        prefix_json TEXT NOT NULL,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS bot_secret_notes (
        request_id TEXT PRIMARY KEY,
        session_id TEXT NOT NULL,
        run_id TEXT NOT NULL,
        status TEXT NOT NULL,
        note TEXT NOT NULL,
        requested_at INTEGER NOT NULL,
        delivered_at INTEGER
      );
      CREATE TABLE IF NOT EXISTS bot_unknown_outbox (
        call_key TEXT PRIMARY KEY,
        payload_json TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS bot_unknown_notes (
        unknown_id TEXT PRIMARY KEY,
        session_id TEXT NOT NULL,
        run_id TEXT NOT NULL,
        decision TEXT NOT NULL,
        note TEXT NOT NULL,
        created_at INTEGER NOT NULL,
        delivered_at INTEGER
      );
      CREATE TABLE IF NOT EXISTS bot_parked_tools (
        run_id TEXT NOT NULL,
        call_id TEXT NOT NULL,
        task_id INTEGER NOT NULL,
        tool_name TEXT NOT NULL,
        PRIMARY KEY (run_id, call_id)
      );
      CREATE TABLE IF NOT EXISTS bot_step_approvals (
        approval_id TEXT PRIMARY KEY,
        task_id INTEGER NOT NULL,
        run_id TEXT NOT NULL,
        call_id TEXT NOT NULL,
        created_at INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_bot_step_approvals_run
        ON bot_step_approvals (run_id);
      CREATE TABLE IF NOT EXISTS bot_screen_waits (
        run_id               TEXT NOT NULL,
        machine_id           TEXT NOT NULL,
        machine_name         TEXT NOT NULL,
        call_id              TEXT NOT NULL,
        task_id              INTEGER NOT NULL,
        holder_bot_id        TEXT NOT NULL,
        holder_bot_name      TEXT NOT NULL,
        holder_session_id    TEXT NOT NULL,
        holder_session_title TEXT NOT NULL,
        expires_at           INTEGER NOT NULL,
        created_at           INTEGER NOT NULL,
        PRIMARY KEY (run_id, call_id)
      );
      CREATE INDEX IF NOT EXISTS idx_bot_screen_waits_run_machine
        ON bot_screen_waits (run_id, machine_id);
      CREATE TABLE IF NOT EXISTS bot_async_jobs (
        call_id TEXT PRIMARY KEY,
        run_id TEXT NOT NULL,
        task_id INTEGER NOT NULL,
        machine_id TEXT NOT NULL,
        tool_name TEXT NOT NULL,
        created_at INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_bot_async_jobs_run
        ON bot_async_jobs (run_id);
      CREATE TABLE IF NOT EXISTS bot_viewers (
        device_id TEXT PRIMARY KEY,
        bot_id TEXT NOT NULL,
        session_id TEXT NOT NULL,
        updated_at INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS bot_script_queue (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        turn_json TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS bot_model_requests (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        request_json TEXT NOT NULL
      );
    `);
    ensureArtifactSchema(this.ctx.storage.sql);
    // Additive migration for objects created by the first Bot DO version.
    for (const statement of [
      "ALTER TABLE bot_messages ADD COLUMN outcome_json TEXT",
      "ALTER TABLE bot_messages ADD COLUMN rich_fallback_json TEXT",
      "ALTER TABLE bot_messages ADD COLUMN blocks_json TEXT",
      "ALTER TABLE bot_messages ADD COLUMN via TEXT",
      "ALTER TABLE bot_messages ADD COLUMN interaction_json TEXT",
      "ALTER TABLE bot_messages ADD COLUMN own_words_json TEXT",
      "ALTER TABLE bot_unknown_notes ADD COLUMN blocked_at INTEGER",
      "ALTER TABLE bot_runs ADD COLUMN connection_id TEXT NOT NULL DEFAULT ''",
      "ALTER TABLE bot_runs ADD COLUMN timezone TEXT NOT NULL DEFAULT 'UTC'",
      "ALTER TABLE bot_events ADD COLUMN call_id TEXT",
      "ALTER TABLE bot_tool_calls ADD COLUMN machine_name TEXT",
      "ALTER TABLE bot_runs ADD COLUMN origin TEXT NOT NULL DEFAULT 'chat'",
      "ALTER TABLE bot_runs ADD COLUMN routine_id TEXT",
      "ALTER TABLE bot_runs ADD COLUMN routine_occurrence_key TEXT",
      "ALTER TABLE bot_runs ADD COLUMN routine_scheduled_for INTEGER",
      "ALTER TABLE bot_runs ADD COLUMN usage_recorded INTEGER NOT NULL DEFAULT 0",
      "ALTER TABLE bot_runs ADD COLUMN usage_record_json TEXT",
      "ALTER TABLE bot_runs ADD COLUMN retrying INTEGER NOT NULL DEFAULT 0",
      "ALTER TABLE bot_runs ADD COLUMN limit_reason TEXT",
      "ALTER TABLE bot_runs ADD COLUMN usage_per_conversation INTEGER NOT NULL DEFAULT 0",
      "ALTER TABLE bot_runs ADD COLUMN active_machine_id TEXT",
      "ALTER TABLE bot_runs ADD COLUMN active_machine_name TEXT",
      "ALTER TABLE bot_tool_calls ADD COLUMN target TEXT",
      "ALTER TABLE bot_runs ADD COLUMN active_ms INTEGER",
      "ALTER TABLE bot_runs ADD COLUMN clock_started_at INTEGER",
      "ALTER TABLE bot_runs ADD COLUMN finished_at INTEGER",
      "ALTER TABLE bot_runs ADD COLUMN result_text TEXT",
      "ALTER TABLE bot_runs ADD COLUMN soul_hash TEXT",
    ]) {
      try {
        this.ctx.storage.sql.exec(statement);
      } catch {
        // Column already exists.
      }
    }
    this.#migrateParkedTools();
    this.#migrateRunClocks();
  }

  /**
   * Runs from before active time was recorded. A running one has been active
   * since it started and a paused one until it was last touched; a finished one
   * keeps an unknown active time, because earlier pauses were never stored.
   */
  #migrateRunClocks(): void {
    const sql = this.ctx.storage.sql;
    sql.exec(
      `UPDATE bot_runs SET
         active_ms = CASE WHEN paused = 1 THEN MAX(0, updated_at - started_at) ELSE 0 END,
         clock_started_at = CASE WHEN paused = 1 THEN NULL ELSE started_at END
       WHERE active_ms IS NULL AND status IN ${ACTIVE_STATUSES}`,
    );
    sql.exec(
      `UPDATE bot_runs SET finished_at = updated_at
       WHERE finished_at IS NULL AND status NOT IN ${ACTIVE_STATUSES}`,
    );
    sql.exec(
      "CREATE INDEX IF NOT EXISTS idx_bot_runs_finished ON bot_runs (finished_at DESC, id DESC)",
    );
  }

  /**
   * Older Bot DOs parked tools with task_id as the only primary key, so two
   * concurrent chats with the same model tool-call id could overwrite or
   * clear each other. Rebuild once, preserving existing single-run rows.
   */
  #migrateParkedTools(): void {
    const columns = this.ctx.storage.sql
      .exec<{ name: string; pk: number }>("PRAGMA table_info(bot_parked_tools)")
      .toArray();
    const primaryKey = columns
      .filter((column) => column.pk > 0)
      .sort((a, b) => a.pk - b.pk)
      .map((column) => column.name);
    if (primaryKey.join(",") === "run_id,call_id") return;
    const names = new Set(columns.map((column) => column.name));
    if (!names.has("call_id") || !names.has("task_id") || !names.has("tool_name")) return;
    const runExpr = names.has("run_id") ? "run_id" : "''";
    this.ctx.storage.transactionSync(() => {
      this.ctx.storage.sql.exec(`
        CREATE TABLE IF NOT EXISTS bot_parked_tools_v2 (
          run_id TEXT NOT NULL,
          call_id TEXT NOT NULL,
          task_id INTEGER NOT NULL,
          tool_name TEXT NOT NULL,
          PRIMARY KEY (run_id, call_id)
        );
        INSERT OR REPLACE INTO bot_parked_tools_v2 (run_id, call_id, task_id, tool_name)
          SELECT ${runExpr}, call_id, task_id, tool_name FROM bot_parked_tools;
        DROP TABLE bot_parked_tools;
        ALTER TABLE bot_parked_tools_v2 RENAME TO bot_parked_tools;
      `);
    });
  }

  /** Remove per-run rows that cannot belong to a currently active run. */
  #pruneStaleRunRows(activeRunIds: readonly string[]): void {
    if (activeRunIds.length === 0) {
      this.ctx.storage.sql.exec("DELETE FROM bot_parked_tools");
      return;
    }
    const placeholders = activeRunIds.map(() => "?").join(",");
    this.ctx.storage.sql.exec(
      `DELETE FROM bot_parked_tools WHERE run_id NOT IN (${placeholders})`,
      ...activeRunIds,
    );
  }

  #getKv(key: string): string | undefined {
    return this.ctx.storage.sql
      .exec<{ v: string }>("SELECT v FROM bot_kv WHERE k = ?", key)
      .toArray()[0]?.v;
  }

  #setKv(key: string, value: string): void {
    this.ctx.storage.sql.exec(
      "INSERT INTO bot_kv (k, v) VALUES (?, ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v",
      key,
      value,
    );
  }

  #deleteKv(key: string): void {
    this.ctx.storage.sql.exec("DELETE FROM bot_kv WHERE k = ?", key);
  }

  #readPrefix(sessionId: string): FrozenConversationPrefix | null {
    const row = this.ctx.storage.sql
      .exec<{ prefix_json: string }>(
        "SELECT prefix_json FROM bot_session_prefix WHERE session_id = ?",
        sessionId,
      )
      .toArray()[0];
    if (!row) return null;
    try {
      const parsed: unknown = JSON.parse(row.prefix_json);
      if (isValidFrozenPrefix(parsed)) {
        if (!Array.isArray(parsed.clearedToolResultIds)) parsed.clearedToolResultIds = [];
        return parsed;
      }
    } catch {
      // Corrupt snapshot: rebuild it on this run.
    }
    this.ctx.storage.sql.exec("DELETE FROM bot_session_prefix WHERE session_id = ?", sessionId);
    return null;
  }

  #writePrefix(sessionId: string, prefix: FrozenConversationPrefix): void {
    const now = this.#now();
    this.ctx.storage.sql.exec(
      `INSERT INTO bot_session_prefix (session_id, version, prefix_json, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?)
       ON CONFLICT(session_id) DO UPDATE SET
         version = excluded.version,
         prefix_json = excluded.prefix_json,
         updated_at = excluded.updated_at`,
      sessionId,
      prefix.version,
      JSON.stringify(prefix),
      now,
      now,
    );
  }

  /** Explicit cache epoch: rebuild the conversation prefix on the next run. */
  async refreshSessionPrefix(botId: string, sessionId: string): Promise<void> {
    void botId;
    await this.#ensureReady();
    this.ctx.storage.sql.exec(
      "DELETE FROM bot_session_prefix WHERE session_id = ?",
      sessionId,
    );
  }

  #historyHygieneOptions(): Partial<HistoryHygieneOptions> {
    const options: Partial<HistoryHygieneOptions> = {};
    const readNumber = (key: string): number | undefined => {
      const raw = this.#getKv(key);
      if (raw === undefined) return undefined;
      const value = Number(raw);
      return Number.isFinite(value) && value > 0 ? Math.floor(value) : undefined;
    };
    const highWaterTokens = readNumber("test_history_high_water_tokens");
    if (highWaterTokens !== undefined) options.highWaterTokens = highWaterTokens;
    const minClearTokens = readNumber("test_history_min_clear_tokens");
    if (minClearTokens !== undefined) options.minClearTokens = minClearTokens;
    const keepRecentToolPairs = readNumber("test_history_keep_recent_tool_pairs");
    if (keepRecentToolPairs !== undefined) options.keepRecentToolPairs = keepRecentToolPairs;
    const bulkyResultMinBytes = readNumber("test_history_bulky_min_bytes");
    if (bulkyResultMinBytes !== undefined) options.bulkyResultMinBytes = bulkyResultMinBytes;
    return options;
  }

  async setHistoryHygieneForTests(
    input: {
      highWaterTokens?: number;
      minClearTokens?: number;
      keepRecentToolPairs?: number;
      bulkyResultMinBytes?: number;
    } | null,
  ): Promise<void> {
    if (input === null) {
      this.#deleteKv("test_history_high_water_tokens");
      this.#deleteKv("test_history_min_clear_tokens");
      this.#deleteKv("test_history_keep_recent_tool_pairs");
      this.#deleteKv("test_history_bulky_min_bytes");
      return;
    }
    if (input.highWaterTokens !== undefined) {
      this.#setKv("test_history_high_water_tokens", String(input.highWaterTokens));
    }
    if (input.minClearTokens !== undefined) {
      this.#setKv("test_history_min_clear_tokens", String(input.minClearTokens));
    }
    if (input.keepRecentToolPairs !== undefined) {
      this.#setKv("test_history_keep_recent_tool_pairs", String(input.keepRecentToolPairs));
    }
    if (input.bulkyResultMinBytes !== undefined) {
      this.#setKv("test_history_bulky_min_bytes", String(input.bulkyResultMinBytes));
    }
  }

  #hub(): ReturnType<typeof getHub> {
    return getHub(this.env);
  }

  /** Routes each call through a fresh Hub stub so a Hub restart is retried. */
  #liveHub<T extends object>(): T {
    return new Proxy({} as T, {
      get: (_target, property) => {
        const hub = this.#hub() as unknown as Record<PropertyKey, unknown>;
        const value = hub[property];
        if (typeof value !== "function") return value;
        return (...args: unknown[]) => {
          const fresh = this.#hub() as unknown as Record<PropertyKey, unknown>;
          const method = fresh[property] as (...methodArgs: unknown[]) => unknown;
          return method(...args);
        };
      },
    });
  }

  #now(): number {
    return Date.now();
  }

  #approvalTtlMs(): number {
    const raw = this.#getKv("approval_ttl_ms");
    const value = raw ? Number(raw) : NaN;
    return Number.isFinite(value) && value > 0 ? value : APPROVAL_TTL_MS;
  }

  #connectorDeadlineMs(): number {
    const raw = this.#getKv("connector_deadline_ms");
    const value = raw ? Number(raw) : NaN;
    return Number.isFinite(value) && value > 0 ? value : 60_000;
  }

  #emitApprovalEvent(kind: "requested" | "resolved", approval: ApiApproval): void {
    const type = kind === "requested" ? "approval.requested" : "approval.resolved";
    const existing = this.ctx.storage.sql
      .exec<{ seq: number; data_json: string }>(
        "SELECT seq, data_json FROM bot_events WHERE event_type = ? AND call_id = ? ORDER BY seq DESC LIMIT 1",
        type,
        approval.id,
      )
      .toArray();
    if (existing.length > 0) {
      // Allow a second approval.resolved for step approvals once grantExpiresAt is populated (item 6).
      const canUpdateGrant =
        type === "approval.resolved" &&
        approval.kind === "step" &&
        approval.step?.grantExpiresAt != null &&
        !existing[0]!.data_json.includes(`"grantExpiresAt":${approval.step.grantExpiresAt}`);
      if (!canUpdateGrant) return;
    }
    this.#appendEvent(
      type,
      {
        sessionId: approval.sessionId,
        runId: approval.runId,
        approval,
      },
      approval.id,
    );
    this.#emitWork(approval.runId);
  }

  // -------------------------------------------------------------------------
  // Lifecycle / recovery
  // -------------------------------------------------------------------------

  async #ensureReady(): Promise<void> {
    if (!this.#started) {
      await this.lifecycle.start();
      this.#started = true;
    }
  }

  async #prepareActiveRunModels(): Promise<void> {
    const runs = this.#activeRunRows();
    if (runs.length === 0) return;
    if (this.#getKv("test_mode") === "1") {
      this.#models.clearProviders();
      this.#models.setProvider(this.#faux.provider);
      return;
    }
    for (const run of runs) {
      const recoverySession = this.#piSession(run.session_id);
      if (recoverySession) await this.#bindProviderSessionForRun(run.id, recoverySession);
      if (!run.connection_id) {
        this.#recoveryBlockedReasons.set(run.id, "The model connection is missing.");
        continue;
      }
      try {
        const hub = this.#hub();
        const record = await hub.getModelConnection(run.connection_id);
        const secret = await hub.getModelConnectionSecret(run.connection_id);
        const checked = await checkConnection(record, this.#modelEnv(), secret, {
          modelId: run.model_id,
          skipProbe: true,
          store: hub,
        });
        if (!checked.ok) {
          this.#recoveryBlockedReasons.set(run.id, checked.blocked.message);
          continue;
        }
        await persistCheckedChatGptRefresh(hub, this.#modelEnv(), checked.connection);
        const runtime = createModelRuntime(checked.connection, this.#modelEnv(), {
          modelId: run.model_id,
          store: hub,
          onProviderError: (event) => this.#recordProviderError(run.bot_id, event),
        });
        const provider = runtime.models.getProviders()[0];
        if (!provider) {
          this.#recoveryBlockedReasons.set(
            run.id,
            "The model connection could not be rebuilt.",
          );
          continue;
        }
        this.#models.setProvider(provider);
      } catch {
        this.#recoveryBlockedReasons.set(
          run.id,
          "The model connection could not be rebuilt.",
        );
      }
    }
  }

  #scheduleApprovalReconcile(attempt = 0): void {
    if (this.#approvalReconcileTimer !== null) return;
    const delays = [100, 500, 2_000, 5_000, 15_000, 30_000];
    if (attempt >= delays.length) {
      console.warn(
        `Bot ${this.botId}: parked approval reconcile still failing; leaving rows for next startup`,
      );
      return;
    }
    this.#approvalReconcileTimer = setTimeout(() => {
      this.#approvalReconcileTimer = null;
      void (async () => {
        const retry = await this.#connectors
          .reconcileParkedApprovals()
          .catch(() => true);
        const stepRetry = await this.#reconcileParkedStepApprovals().catch(() => true);
        if (retry || stepRetry) this.#scheduleApprovalReconcile(attempt + 1);
      })();
    }, delays[attempt]!);
  }

  /**
   * Pre-existing active runs from before per-chat runs may lack an
   * operation_id, carry a bot-wide usage_before snapshot, or have an unset
   * conversation extension selection. Normalize those rows in place.
   */
  async #migrateActiveRunRow(run: RunRow): Promise<void> {
    if (!run.operation_id) {
      const session = this.ctx.storage.sql
        .exec<SessionRow>("SELECT * FROM bot_sessions WHERE hub_id = ?", run.session_id)
        .toArray()[0];
      if (session) {
        this.ctx.storage.sql.exec(
          "UPDATE bot_runs SET operation_id = ? WHERE id = ?",
          session.pi_id,
          run.id,
        );
        run.operation_id = session.pi_id;
      }
    }
    if (run.usage_per_conversation === 1) return;
    try {
      // Old single-run rows stored a bot-wide usage snapshot. At most one run
      // was active then, so other conversations' usage is global minus this
      // conversation; subtract it to get this conversation's starting point.
      const global = await this.#sumUsage();
      const conversation = run.operation_id
        ? await this.#sumUsage(run.operation_id)
        : { input: 0, output: 0, cacheRead: 0, costTotal: 0, providerCostTotal: 0 };
      const old = parseUsageTotals(run.usage_before_json);
      const other = {
        input: Math.max(0, global.input - conversation.input),
        output: Math.max(0, global.output - conversation.output),
        cacheRead: Math.max(0, global.cacheRead - conversation.cacheRead),
        costTotal: Math.max(0, global.costTotal - conversation.costTotal),
        providerCostTotal: Math.max(0, global.providerCostTotal - conversation.providerCostTotal),
      };
      // A legacy bot-wide snapshot always includes the other conversations'
      // usage. A snapshot below that (possible for runs started by the
      // intermediate per-chat branch before this flag existed) is already
      // per-conversation, so keep it intact.
      const metrics: Array<keyof UsageTotals> = [
        "input",
        "output",
        "cacheRead",
        "costTotal",
        "providerCostTotal",
      ];
      const looksBotWide = metrics.every((key) => old[key] + 1e-9 >= other[key]);
      const migrated: UsageTotals = looksBotWide
        ? {
            input: Math.max(0, old.input - other.input),
            output: Math.max(0, old.output - other.output),
            cacheRead: Math.max(0, old.cacheRead - other.cacheRead),
            costTotal: Math.max(0, old.costTotal - other.costTotal),
            providerCostTotal: Math.max(0, old.providerCostTotal - other.providerCostTotal),
          }
        : old;
      const json = JSON.stringify(migrated);
      this.ctx.storage.sql.exec(
        "UPDATE bot_runs SET usage_before_json = ?, usage_per_conversation = 1 WHERE id = ?",
        json,
        run.id,
      );
      run.usage_before_json = json;
      run.usage_per_conversation = 1;
    } catch {
      // Keep the legacy row for the next recovery attempt.
    }
  }

  async #migrateRecoveredConversation(run: RunRow, piSession: PiSession): Promise<void> {
    try {
      const selected = [
        this.#tools.extension,
        this.#registry.snapshot().extension(brokerExtensionName(run.id)),
        this.#registry.snapshot().extension(connectorExtensionName(run.id)),
      ].filter((extension): extension is Extension => extension !== undefined);
      if (selected.length === 0) return;
      const conversation = await this.pi.conversation(piSession.id);
      if (!conversation) return;
      await conversation.configure({ extensions: selected }, BACKGROUND_CONTEXT);
    } catch {
      // The default extension selection still covers legacy conversations;
      // the next run's configure retries this migration.
    }
  }

  async #recoverActiveRun(): Promise<void> {
    if (this.#recovered) return;
    this.#recovered = true;
    for (const run of this.#activeRunRows()) {
      if (this.#loops.has(run.id)) continue;
      await this.#migrateActiveRunRow(run);
      const blockedReason = this.#recoveryBlockedReasons.get(run.id);
      if (blockedReason) {
        await this.#finalizeRun(run.id, { status: "unanswered", reason: blockedReason });
        await this.#broker.endRun(run.id, run.session_id).catch(() => undefined);
        await this.#cancelRemainingAsyncJobs(run.id).catch(() => undefined);
        this.#connectors.endRun(run.id);
        this.#uninstallRunExtensions(run.id);
        this.#forgetRunCaches(run.id);
        continue;
      }
      const piSession = this.#piSession(run.session_id);
      if (!piSession) {
        await this.#finalizeRun(run.id, {
          status: "unanswered",
          reason: "The run was interrupted and could not be resumed.",
        });
        await this.#broker.endRun(run.id, run.session_id).catch(() => undefined);
        await this.#cancelRemainingAsyncJobs(run.id).catch(() => undefined);
        this.#connectors.endRun(run.id);
        this.#uninstallRunExtensions(run.id);
        this.#forgetRunCaches(run.id);
        continue;
      }
      await this.#prepareBrokerForRun(run);
      await this.#migrateRecoveredConversation(run, piSession);
      this.#trackRun(run, piSession);
    }
  }

  async #prepareBrokerForRun(run: RunRow): Promise<void> {
    try {
      const bot = await this.#hub().getBot(run.bot_id).catch(() => null);
      const baseReserved = this.#registry
        .snapshot()
        .tools()
        .filter(
          (entry) =>
            !isBrokerExtensionName(entry.extension.name) &&
            !isConnectorExtensionName(entry.extension.name),
        )
        .map((entry) => entry.tool.name);
      const prefix = this.#readPrefix(run.session_id);
      const supportsImages = this.#modelSupportsImagesForId(run.model_id);
      let brokerToolNames = this.#broker.toolNamesForRun(run.id);
      if (brokerToolNames.length === 0) {
        const setup = await this.#broker.prepareRunInput({
          runId: run.id,
          sessionId: run.session_id,
          pinnedMachineId: prefix ? prefix.broker.pinnedMachineId : (bot?.pinnedMachineId ?? null),
          noComputer: bot?.computerMode === "none",
          reservedToolNames: baseReserved,
          supportsImages,
          now: new Date(),
          frozen: prefix?.broker ?? null,
        });
        this.#registry.install(setup.extension);
        brokerToolNames = setup.modelToolNames;
      }
      if (!this.#connectors.isPrepared(run.id)) {
        const connectorSetup = await this.#connectors.prepareRunInput({
          runId: run.id,
          sessionId: run.session_id,
          reservedToolNames: [...baseReserved, ...brokerToolNames],
          supportsImages,
          now: new Date(),
          frozen: prefix?.connectors ?? null,
        });
        this.#registry.install(connectorSetup.extension);
      }
      this.#broker.restoreAsyncReservations();
    } catch {
      // Recovery continues; computer and connector tools fail closed if unavailable.
    }
  }

  // -------------------------------------------------------------------------
  // Sessions
  // -------------------------------------------------------------------------

  async #ensureSession(hubSessionId: string, title: string): Promise<PiSession> {
    const existing = this.ctx.storage.sql
      .exec<SessionRow>("SELECT * FROM bot_sessions WHERE hub_id = ?", hubSessionId)
      .toArray()[0];
    if (existing) {
      this.ctx.storage.sql.exec(
        "UPDATE bot_sessions SET last_used_at = ? WHERE hub_id = ?",
        this.#now(),
        hubSessionId,
      );
      return this.pi.session(existing.pi_id);
    }
    const pending = this.#sessionPromises.get(hubSessionId);
    if (pending) return pending;
    const promise = (async () => {
      const session = await this.pi.sessions.create({
        agent: { model: { provider: "tinybot-fake", modelId: "tinybot-fake" } },
      });
      const now = this.#now();
      this.ctx.storage.sql.exec(
        "INSERT OR IGNORE INTO bot_sessions (hub_id, pi_id, title, created_at, last_used_at) VALUES (?, ?, ?, ?, ?)",
        hubSessionId,
        session.id,
        title,
        now,
        now,
      );
      const stored = this.ctx.storage.sql
        .exec<SessionRow>("SELECT * FROM bot_sessions WHERE hub_id = ?", hubSessionId)
        .toArray()[0]!;
      return this.pi.session(stored.pi_id);
    })();
    this.#sessionPromises.set(hubSessionId, promise);
    try {
      return await promise;
    } finally {
      this.#sessionPromises.delete(hubSessionId);
    }
  }

  #piSession(hubSessionId: string): PiSession | null {
    const row = this.ctx.storage.sql
      .exec<SessionRow>("SELECT * FROM bot_sessions WHERE hub_id = ?", hubSessionId)
      .toArray()[0];
    return row ? this.pi.session(row.pi_id) : null;
  }

  /** Public RPC used by the API when a Hub session is created. */
  async ensureSession(botId: string, sessionId: string, title: string): Promise<void> {
    void botId;
    await this.#ensureReady();
    await this.#ensureSession(sessionId, title);
  }

  async renameSession(botId: string, sessionId: string, title: string): Promise<void> {
    void botId;
    await this.#ensureReady();
    this.ctx.storage.sql.exec(
      "UPDATE bot_sessions SET title = ? WHERE hub_id = ?",
      title,
      sessionId,
    );
    const run = this.#activeRunRowForSession(sessionId);
    if (run) this.#emitWork(run.id);
  }

  async deleteSession(botId: string, sessionId: string): Promise<void> {
    void botId;
    await this.#ensureReady();
    this.ctx.storage.sql.exec("DELETE FROM bot_images WHERE session_id = ?", sessionId);
    this.ctx.storage.sql.exec("DELETE FROM bot_artifacts WHERE session_id = ?", sessionId);
    this.ctx.storage.sql.exec(
      "DELETE FROM bot_replies WHERE message_id IN (SELECT id FROM bot_messages WHERE session_id = ?)",
      sessionId,
    );
    this.ctx.storage.sql.exec("DELETE FROM bot_messages WHERE session_id = ?", sessionId);
    this.ctx.storage.sql.exec("DELETE FROM bot_sessions WHERE hub_id = ?", sessionId);
    this.ctx.storage.sql.exec("DELETE FROM bot_session_prefix WHERE session_id = ?", sessionId);
    this.ctx.storage.sql.exec("DELETE FROM bot_viewers WHERE session_id = ?", sessionId);
    this.ctx.storage.sql.exec("DELETE FROM bot_secret_notes WHERE session_id = ?", sessionId);
    this.ctx.storage.sql.exec("DELETE FROM bot_unknown_notes WHERE session_id = ?", sessionId);
    const sessionRuns = this.ctx.storage.sql
      .exec<{ id: string }>("SELECT id FROM bot_runs WHERE session_id = ?", sessionId)
      .toArray();
    for (const run of sessionRuns) {
      this.ctx.storage.sql.exec("DELETE FROM bot_parked_tools WHERE run_id = ?", run.id);
      this.ctx.storage.sql.exec("DELETE FROM connector_parked_approvals WHERE run_id = ?", run.id);
      this.ctx.storage.sql.exec("DELETE FROM bot_async_jobs WHERE run_id = ?", run.id);
      this.ctx.storage.sql.exec(
        "DELETE FROM bot_events WHERE event_type = 'work.changed' AND run_id = ?",
        run.id,
      );
    }
    this.#appendEvent("work.removed", { sessionId });
    this.#runArtifacts.clearSession(sessionId);
  }

  async getActiveRun(botId: string): Promise<any> {
    void botId;
    await this.#ensureReady();
    return this.#activeRun();
  }

  /** Active runs for every chat of this bot, newest first. */
  async getActiveRuns(botId: string): Promise<ApiRun[]> {
    void botId;
    await this.#ensureReady();
    return this.#activeRuns();
  }

  // -------------------------------------------------------------------------
  // Messages, runs & events
  // -------------------------------------------------------------------------

  #insertMessage(input: {
    id?: string;
    sessionId: string;
    role: "user" | "assistant";
    text: string;
    blocks?: ReplyBlock[];
    via?: "button" | "form";
    formRef?: ApiFormRef;
    /** The owner's own words in `text`, when that is not simply all of it. */
    ownWords?: readonly string[];
    runId?: string;
  }): ApiMessage {
    const id = input.id ?? `msg_${crypto.randomUUID()}`;
    const createdAt = this.#now();
    this.ctx.storage.sql.exec(
      "INSERT INTO bot_messages (id, session_id, role, text, blocks_json, via, interaction_json, own_words_json, outcome_json, run_id, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, ?)",
      id,
      input.sessionId,
      input.role,
      input.text,
      input.blocks === undefined ? null : JSON.stringify(input.blocks),
      input.via ?? null,
      input.formRef ? JSON.stringify(input.formRef) : null,
      input.ownWords ? JSON.stringify(input.ownWords) : null,
      input.runId ?? null,
      createdAt,
    );
    return {
      id,
      sessionId: input.sessionId,
      role: input.role,
      text: input.text,
      ...(input.blocks === undefined ? {} : { blocks: input.blocks }),
      ...(input.via ? { via: input.via } : {}),
      ...(input.formRef ? { formRef: input.formRef } : {}),
      ...(input.runId ? { runId: input.runId } : {}),
      createdAt,
    };
  }

  #messageRow(row: MessageRow): ApiMessage {
    const images = this.#imagesForMessage(row.id);
    return {
      id: row.id,
      sessionId: row.session_id,
      role: row.role as "user" | "assistant",
      text: row.text,
      ...(images.length > 0 ? { images } : {}),
      ...(row.blocks_json ? { blocks: JSON.parse(row.blocks_json) as ReplyBlock[] } : {}),
      ...(row.via === "button" || row.via === "form" ? { via: row.via } : {}),
      ...(row.interaction_json
        ? { formRef: JSON.parse(row.interaction_json) as ApiFormRef }
        : {}),
      ...(row.rich_json ? { rich: JSON.parse(row.rich_json) as unknown } : {}),
      ...(row.rich_fallback_json
        ? { richFallback: JSON.parse(row.rich_fallback_json) as { raw: string; reason?: string } }
        : {}),
      ...(row.outcome_json ? { outcome: JSON.parse(row.outcome_json) as ApiMessageOutcome } : {}),
      ...(row.run_id ? { runId: row.run_id } : {}),
      createdAt: row.created_at,
    };
  }

  #appendEvent(
    type: ApiEvent["type"],
    data: Record<string, unknown>,
    callId?: string,
  ): ApiEvent {
    const at = this.#now();
    const runId =
      typeof data.runId === "string"
        ? data.runId
        : typeof data.run === "object" && data.run !== null && typeof (data.run as { id?: unknown }).id === "string"
          ? ((data.run as { id: string }).id)
          : null;
    this.ctx.storage.sql.exec(
      "INSERT INTO bot_events (event_type, run_id, data_json, call_id, created_at) VALUES (?, ?, ?, ?, ?)",
      type,
      runId,
      JSON.stringify({ type, ...data }),
      callId ?? null,
      at,
    );
    const seq = this.ctx.storage.sql
      .exec<{ id: number }>("SELECT last_insert_rowid() AS id")
      .toArray()[0]!.id;
    const event = { seq, botId: this.botId, at, type, ...data } as unknown as ApiEvent;
    this.#broadcast(event);
    if (this.#getKv("app_watch") === "1") {
      this.#hubPendingEvents.push(event);
      this.#scheduleHubFlush();
    }
    return event;
  }

  #listEventRows(after: number): ApiEvent[] {
    return this.ctx.storage.sql
      .exec<EventRow & { created_at: number }>(
        "SELECT seq, data_json, created_at FROM bot_events WHERE seq > ? ORDER BY seq ASC",
        after,
      )
      .toArray()
      .map((row) => {
        const data = JSON.parse(row.data_json) as Record<string, unknown>;
        return { seq: row.seq, botId: this.botId, at: row.created_at, ...data } as unknown as ApiEvent;
      });
  }

  async listEvents(botId: string, after = 0): Promise<any[]> {
    void botId;
    await this.#ensureReady();
    return this.#listEventRows(Math.max(0, Math.floor(after)));
  }

  #broadcast(event: ApiEvent): void {
    for (const socket of this.ctx.getWebSockets()) {
      const attachment = socket.deserializeAttachment() as {
        lastSeq?: number;
        deviceId?: string | null;
      } | null;
      const lastSeq = attachment?.lastSeq ?? 0;
      if (event.seq <= lastSeq) continue;
      try {
        socket.send(JSON.stringify(event));
        socket.serializeAttachment({ ...attachment, lastSeq: event.seq });
      } catch {
        // A closed socket is dropped by the runtime.
      }
    }
  }

  /**
   * Enable or disable live forwarding to the Hub for app-wide streams.
   * Durable so a Bot DO restart keeps forwarding while a Hub stream exists.
   */
  async setAppWatch(enabled: boolean): Promise<void> {
    await this.#ensureReady();
    this.#setKv("app_watch", enabled ? "1" : "0");
    if (enabled) {
      this.#scheduleHubFlush();
      return;
    }
    if (this.#hubRetryTimer !== null) {
      clearTimeout(this.#hubRetryTimer);
      this.#hubRetryTimer = null;
    }
    this.#hubRetryAttempts = 0;
  }

  /**
   * Hub catch-up for one app connection. Enabling the watch and reading the
   * rows happens synchronously, so an event appended after this snapshot is
   * forwarded to the Hub live without a replay/live gap.
   */
  async watchEventsAfter(after: number): Promise<ApiEvent[]> {
    await this.#ensureReady();
    const remainingFailures = Number(this.#getKv("test_app_watch_fail") ?? "0");
    if (Number.isFinite(remainingFailures) && remainingFailures > 0) {
      this.#setKv("test_app_watch_fail", String(Math.floor(remainingFailures) - 1));
      throw new Error("forced app watch failure");
    }
    const wasWatching = this.#getKv("app_watch") === "1";
    this.#setKv("app_watch", "1");
    if (!wasWatching) {
      this.#hubPendingEvents = [];
      const row = this.ctx.storage.sql
        .exec<{ seq: number | null }>("SELECT MAX(seq) AS seq FROM bot_events")
        .toArray()[0];
      this.#setKv("hub_forward_seq", String(typeof row?.seq === "number" ? row.seq : 0));
    }
    const events = this.#listEventRows(Math.max(0, Math.floor(after)));
    const delay = Number(this.#getKv("test_app_watch_delay_ms") ?? "0");
    if (Number.isFinite(delay) && delay > 0) {
      // Test hook: lets a live event race the catch-up response.
      await new Promise((resolve) => setTimeout(resolve, delay));
    }
    this.#scheduleHubFlush();
    return events;
  }

  setAppWatchDelayForTests(ms: number | null): void {
    if (ms === null) this.#deleteKv("test_app_watch_delay_ms");
    else this.#setKv("test_app_watch_delay_ms", String(Math.max(0, Math.floor(ms))));
  }

  failAppWatchForTests(fail: boolean): void {
    if (fail) this.#setKv("test_app_watch_fail", "999999");
    else this.#deleteKv("test_app_watch_fail");
  }

  failAppWatchTimesForTests(count: number): void {
    if (count <= 0) this.#deleteKv("test_app_watch_fail");
    else this.#setKv("test_app_watch_fail", String(Math.floor(count)));
  }

  failHubPublishForTests(count: number): void {
    if (count <= 0) this.#deleteKv("test_hub_publish_fail");
    else this.#setKv("test_hub_publish_fail", String(Math.floor(count)));
  }

  setHubRetryDelayForTests(ms: number | null): void {
    if (ms === null) this.#deleteKv("test_hub_retry_delay_ms");
    else this.#setKv("test_hub_retry_delay_ms", String(Math.max(1, Math.floor(ms))));
  }

  #hubRetryDelayMs(): number {
    const raw = this.#getKv("test_hub_retry_delay_ms");
    const value = raw ? Number(raw) : NaN;
    return Number.isFinite(value) && value > 0 ? Math.floor(value) : 200;
  }

  #scheduleHubRetry(): void {
    if (this.#hubRetryTimer !== null || this.#getKv("app_watch") !== "1") return;
    const attempt = this.#hubRetryAttempts;
    this.#hubRetryAttempts += 1;
    const base = this.#hubRetryDelayMs();
    const delay = Math.min(5_000, base * 2 ** Math.min(attempt, 5));
    this.#hubRetryTimer = setTimeout(() => {
      this.#hubRetryTimer = null;
      if (this.#getKv("app_watch") !== "1") return;
      this.#scheduleHubFlush();
    }, delay);
  }

  #scheduleHubFlush(): void {
    if (this.#hubFlush) return;
    if (this.#getKv("app_watch") !== "1") return;
    if (this.#hubRetryTimer !== null) {
      clearTimeout(this.#hubRetryTimer);
      this.#hubRetryTimer = null;
    }
    const run = this.#flushHubEvents()
      .catch(() => false)
      .then((drained) => {
        this.#hubFlush = null;
        if (!drained) {
          this.#scheduleHubRetry();
          return;
        }
        this.#hubRetryAttempts = 0;
        if (this.#getKv("app_watch") !== "1") return;
        const lastSeq = Number(this.#getKv("hub_forward_seq") ?? "0") || 0;
        const row = this.ctx.storage.sql
          .exec<{ seq: number | null }>("SELECT MAX(seq) AS seq FROM bot_events")
          .toArray()[0];
        if (
          this.#hubPendingEvents.length > 0 ||
          (typeof row?.seq === "number" && row.seq > lastSeq)
        ) {
          this.#scheduleHubFlush();
        }
      });
    this.#hubFlush = run;
    this.ctx.waitUntil(run);
  }

  /**
   * Push persisted events to the Hub in order. No outgoing socket is held;
   * each flush is one RPC batch and only the durable sequence cursor advances
   * after the Hub accepted the batch, so a failed push is retried from the
   * same sequence and a Bot DO restart resumes from storage.
   */
  async #flushHubEvents(): Promise<boolean> {
    const hub = this.env.HUB.get(this.env.HUB.idFromName("hub")) as unknown as {
      publishBotEvents(input: { botId: string; events: ApiEvent[] }): Promise<void>;
    };
    const baseDelay = this.#hubRetryDelayMs();
    let attempts = 0;
    for (;;) {
      if (this.#getKv("app_watch") !== "1") return false;
      const lastSeq = Number(this.#getKv("hub_forward_seq") ?? "0") || 0;
      // Merge persisted rows after the durable cursor with in-memory live
      // events. A restart recovers unforwarded stored rows before any newly
      // appended event; a live delta that was deleted at run finish still
      // travels through the pending list.
      const bySeq = new Map<number, ApiEvent>();
      const rows = this.ctx.storage.sql
        .exec<EventRow & { created_at: number }>(
          "SELECT seq, data_json, created_at FROM bot_events WHERE seq > ? ORDER BY seq ASC LIMIT 200",
          lastSeq,
        )
        .toArray();
      for (const row of rows) {
        const data = JSON.parse(row.data_json) as Record<string, unknown>;
        bySeq.set(row.seq, {
          seq: row.seq,
          botId: this.botId,
          at: row.created_at,
          ...data,
        } as unknown as ApiEvent);
      }
      for (const event of this.#hubPendingEvents) {
        if (event.seq > lastSeq) bySeq.set(event.seq, event);
      }
      if (bySeq.size === 0) return true;
      const batch = [...bySeq.values()].sort((a, b) => a.seq - b.seq).slice(0, 200);
      try {
        const failRemaining = Number(this.#getKv("test_hub_publish_fail") ?? "0");
        if (Number.isFinite(failRemaining) && failRemaining > 0) {
          this.#setKv("test_hub_publish_fail", String(Math.floor(failRemaining) - 1));
          throw new Error("forced hub publish failure");
        }
        await hub.publishBotEvents({ botId: this.botId, events: batch });
        attempts = 0;
        const lastSent = batch[batch.length - 1]!.seq;
        this.#hubPendingEvents = this.#hubPendingEvents.filter((event) => event.seq > lastSent);
        this.#setKv("hub_forward_seq", String(lastSent));
      } catch {
        attempts += 1;
        if (attempts > 5) return false;
        // The run may be active, so a short backoff is cheaper than losing the
        // final event; the next append or catch-up also retries the outbox.
        await new Promise((resolve) =>
          setTimeout(resolve, Math.min(4_000, baseDelay * 2 ** attempts)),
        );
      }
    }
  }

  /** Every active run, newest first. Chats of one bot run in parallel. */
  #activeRunRows(): RunRow[] {
    return this.ctx.storage.sql
      .exec<RunRow>(
        `SELECT * FROM bot_runs WHERE status IN ${ACTIVE_STATUSES} ORDER BY started_at DESC, id DESC`,
      )
      .toArray();
  }

  /** The one active run a chat can have, or null when that chat is idle. */
  #activeRunRowForSession(sessionId: string): RunRow | null {
    return (
      this.ctx.storage.sql
        .exec<RunRow>(
          `SELECT * FROM bot_runs
           WHERE session_id = ? AND status IN ${ACTIVE_STATUSES}
           ORDER BY started_at DESC, id DESC LIMIT 1`,
          sessionId,
        )
        .toArray()[0] ?? null
    );
  }

  /** The active run for one Pi conversation, so concurrent tools see their own run. */
  #activeRunRowForConversation(conversationId: string): RunRow | null {
    return (
      this.ctx.storage.sql
        .exec<RunRow>(
          `SELECT * FROM bot_runs
           WHERE operation_id = ? AND status IN ${ACTIVE_STATUSES}
           ORDER BY started_at DESC, id DESC LIMIT 1`,
          conversationId,
        )
        .toArray()[0] ?? null
    );
  }

  #maxConcurrentRuns(): number {
    const raw = this.#getKv("test_max_concurrent_runs");
    const value = raw ? Number(raw) : NaN;
    return Number.isFinite(value) && value >= 1
      ? Math.floor(value)
      : DEFAULT_MAX_CONCURRENT_RUNS;
  }

  #activeRunRow(): RunRow | null {
    return this.#activeRunRows()[0] ?? null;
  }

  #runRow(runId: string): RunRow | null {
    return (
      this.ctx.storage.sql
        .exec<RunRow>("SELECT * FROM bot_runs WHERE id = ?", runId)
        .toArray()[0] ?? null
    );
  }

  #activeRun(): ApiRun | null {
    const row = this.#activeRunRow();
    return row ? this.#runRecord(row) : null;
  }

  #activeRuns(): ApiRun[] {
    return this.#activeRunRows().map((row) => this.#runRecord(row));
  }

  #toolRunFromRow(row: RunRow): ToolRun {
    return {
      id: row.id,
      sessionId: row.session_id,
      paused: row.paused === 1 || row.status === "paused",
      timeZone: row.timezone,
      origin: row.origin === "routine" ? "routine" : "chat",
    };
  }

  #runRecord(row: RunRow): ApiRun {
    const work = this.#workItem(row);
    return {
      id: row.id,
      botId: row.bot_id,
      origin: row.origin === "routine" ? "routine" : "chat",
      sessionId: row.session_id,
      sessionTitle: row.session_title,
      sourceSessionId: row.session_id,
      sourceSessionTitle: row.session_title,
      status: row.status as ApiRun["status"],
      startedAt: row.started_at,
      updatedAt: row.updated_at,
      ...(row.retrying === 1 ? { retrying: true } : {}),
      ...(row.active_machine_id &&
      row.status !== "done" &&
      row.status !== "stopped" &&
      row.status !== "failed"
        ? {
            activeMachineId: row.active_machine_id,
            ...(row.active_machine_name ? { activeMachineName: row.active_machine_name } : {}),
          }
        : {}),
      ...(work && work.finishedAt === null && work.activeMs !== null
        ? {
            activeMs: work.activeMs,
            clockStartedAt: work.clockStartedAt,
            action: work.action,
            waitingOn: work.waitingOn,
          }
        : {}),
    };
  }

  #bindProviderSessionId(runId: string, providerSessionId: string): void {
    if (!providerSessionId) return;
    const previous = this.#providerSessionByRun.get(runId);
    if (previous && previous !== providerSessionId) {
      this.#runByProviderSession.delete(previous);
    }
    this.#providerSessionByRun.set(runId, providerSessionId);
    this.#runByProviderSession.set(providerSessionId, runId);
  }

  async #bindProviderSessionForRun(runId: string, piSession: PiSession): Promise<void> {
    try {
      const conversation = await this.pi.conversation(piSession.id);
      if (!conversation) return;
      const providerSessionId = await conversation.commit(
        async (tx) => (await tx.doc(ProviderDoc, conversation.id)).sessionId,
        BACKGROUND_CONTEXT,
      );
      if (typeof providerSessionId === "string") {
        this.#bindProviderSessionId(runId, providerSessionId);
      }
    } catch {
      // Provider errors without a session binding stay unattributed rather
      // than being charged to another concurrent chat.
    }
  }

  #recordProviderError(botId: string, event: ProviderErrorEvent): void {
    const providerSessionId = event.providerSessionId
      ? safeProviderIdentifier(event.providerSessionId, "")
      : "";
    const mappedRunId = providerSessionId
      ? this.#runByProviderSession.get(providerSessionId)
      : undefined;
    const activeRuns = this.#activeRunRows();
    const run = mappedRunId
      ? this.#runRow(mappedRunId)
      : activeRuns.length === 1
        ? activeRuns[0]!
        : null;
    const status =
      typeof event.status === "number" && Number.isInteger(event.status) && event.status >= 100 && event.status <= 599
        ? event.status
        : null;
    const details: ProviderErrorDetails = {
      provider: safeProviderIdentifier(event.provider),
      model: safeProviderIdentifier(event.model),
      status,
      code: safeProviderErrorCode(event.code),
      param: safeProviderErrorParam(event.param),
      reason: safeProviderErrorReason(event.reason),
      requestId: safeProviderRequestId(event.requestId),
      contentType: safeProviderContentType(event.contentType),
      cfMitigated: safeProviderCfMitigated(event.cfMitigated),
    };
    if (run) this.#providerErrors.set(run.id, details);
    console.error({
      event: "provider_error",
      timestamp: this.#now(),
      botId: safeProviderIdentifier(run?.bot_id ?? botId),
      runId: run?.id ? safeProviderIdentifier(run.id) : null,
      sessionId: run?.session_id ? safeProviderIdentifier(run.session_id) : null,
      provider: details.provider,
      model: details.model,
      status: details.status,
      code: details.code,
      param: details.param,
      reason: details.reason,
      requestId: details.requestId,
      contentType: details.contentType ?? null,
      cfMitigated: details.cfMitigated ?? null,
      connectionKind: event.connectionKind
        ? safeProviderIdentifier(event.connectionKind)
        : null,
      connectionId: event.connectionId
        ? safeProviderIdentifier(event.connectionId)
        : null,
    });
  }

  #currentToolRun(conversationId?: string | number): ToolRun | null {
    if (conversationId !== undefined) {
      const row = this.#activeRunRowForConversation(String(conversationId));
      return row ? this.#toolRunFromRow(row) : null;
    }
    // Legacy fallback: only unambiguous while a single run is active.
    const rows = this.#activeRunRows();
    return rows.length === 1 ? this.#toolRunFromRow(rows[0]!) : null;
  }

  #toolRunById(runId: string): ToolRun | null {
    const row = this.#runRow(runId);
    return row && isActiveRunStatus(row.status) ? this.#toolRunFromRow(row) : null;
  }

  #isRunPaused(runId: string): boolean {
    const row = this.#runRow(runId);
    return row?.paused === 1 || row?.status === "paused";
  }

  #shouldHoldTool(runId: string): boolean {
    const hold = this.#getKv("hold_tool") === "1";
    const heldRun = this.#getKv("hold_tool_run");
    if (hold && (!heldRun || heldRun === runId)) return true;
    return this.#getKv("pause_next_tool") === "1";
  }

  #parkTool(runId: string, taskId: number, callId: string, toolName: string): void {
    this.ctx.storage.sql.exec(
      `INSERT INTO bot_parked_tools (run_id, call_id, task_id, tool_name)
       VALUES (?, ?, ?, ?)
       ON CONFLICT(run_id, call_id) DO UPDATE SET
         task_id = excluded.task_id,
         tool_name = excluded.tool_name`,
      runId,
      callId,
      taskId,
      toolName,
    );
    this.#emitWork(runId);
  }

  #clearParkedTool(runId: string, callId: string): void {
    this.ctx.storage.sql.exec(
      "DELETE FROM bot_parked_tools WHERE run_id = ? AND call_id = ?",
      runId,
      callId,
    );
    this.#syncRunClock(runId);
    this.#emitWork(runId);
  }

  #recordAsyncJob(input: {
    runId: string;
    taskId: number;
    callId: string;
    machineId: string;
    toolName: string;
  }): void {
    this.ctx.storage.sql.exec(
      `INSERT OR REPLACE INTO bot_async_jobs
         (call_id, run_id, task_id, machine_id, tool_name, created_at)
       VALUES (?, ?, ?, ?, ?, ?)`,
      input.callId,
      input.runId,
      input.taskId,
      input.machineId,
      input.toolName,
      this.#now(),
    );
  }

  #clearAsyncJob(callId: string): void {
    this.ctx.storage.sql.exec("DELETE FROM bot_async_jobs WHERE call_id = ?", callId);
    this.#broker.releaseAsyncJobReservation(callId);
  }

  #listAsyncJobs(runId: string): Array<{
    callId: string;
    machineId: string;
    toolName: string;
  }> {
    return this.ctx.storage.sql
      .exec<AsyncJobRow>(
        "SELECT * FROM bot_async_jobs WHERE run_id = ? ORDER BY created_at ASC",
        runId,
      )
      .toArray()
      .map((row) => ({
        callId: row.call_id,
        machineId: row.machine_id,
        toolName: row.tool_name,
      }));
  }

  #listAllAsyncJobs(): Array<{
    runId: string;
    callId: string;
    machineId: string;
    toolName: string;
  }> {
    return this.ctx.storage.sql
      .exec<AsyncJobRow>("SELECT * FROM bot_async_jobs ORDER BY created_at ASC")
      .toArray()
      .map((row) => ({
        runId: row.run_id,
        callId: row.call_id,
        machineId: row.machine_id,
        toolName: row.tool_name,
      }));
  }

  async #settleRunAsyncJobs(runId: string): Promise<void> {
    for (const job of this.#listAsyncJobs(runId)) {
      try {
        await this.#hub().ackMachineCallResult(job.callId);
      } catch {
        continue;
      }
      this.#clearAsyncJob(job.callId);
    }
  }

  async #cancelRemainingAsyncJobs(runId: string): Promise<void> {
    const jobs = this.#listAsyncJobs(runId);
    for (const job of jobs) {
      await this.#hub()
        .cancelMachineCall(job.machineId, job.callId)
        .catch(() => undefined);
      await this.#hub()
        .ackMachineCallResult(job.callId)
        .catch(() => undefined);
      this.#clearAsyncJob(job.callId);
    }
  }

  /** After a Bot DO restart, pull any parked job results the Hub already stored. */
  async #resumeAsyncJobs(): Promise<void> {
    const jobs = this.ctx.storage.sql
      .exec<AsyncJobRow>("SELECT * FROM bot_async_jobs ORDER BY created_at ASC")
      .toArray();
    for (const job of jobs) {
      let result: unknown = null;
      try {
        result = await this.#hub().getMachineCallResult(job.call_id);
      } catch {
        result = null;
      }
      const run = this.#runRow(job.run_id);
      if (!run || !ACTIVE_STATUSES.includes(`'${run.status}'`)) {
        if (result) {
          await this.#hub().ackMachineCallResult(job.call_id).catch(() => undefined);
        }
        this.#clearAsyncJob(job.call_id);
        continue;
      }
      if (!result) continue;
      let outcome: string = "not_found";
      try {
        outcome = await this.pi.signal(
          job.task_id as never,
          AsyncJobSignal,
          job.call_id,
          { callId: job.call_id },
        );
      } catch {
        outcome = "closed";
      }
      // A duplicate means the wake signal is already queued for the task; keep
      // the row so a later missing-row delivery cannot ack the unconsumed result.
      if (outcome === "closed" || outcome === "not_found") {
        await this.#hub().ackMachineCallResult(job.call_id).catch(() => undefined);
        this.#clearAsyncJob(job.call_id);
      }
    }
  }

  /** Hub RPC: wake the parked tool task once a durable result is stored. */
  async deliverAsyncJob(callId: string): Promise<string> {
    await this.#ensureReady();
    const row = this.ctx.storage.sql
      .exec<AsyncJobRow>("SELECT * FROM bot_async_jobs WHERE call_id = ?", callId)
      .toArray()[0];
    if (!row) {
      this.#broker.releaseAsyncJobReservation(callId);
      await this.#hub().ackMachineCallResult(callId).catch(() => undefined);
      return "not_found";
    }
    let outcome: string;
    try {
      outcome = await this.pi.signal(
        row.task_id as never,
        AsyncJobSignal,
        callId,
        { callId },
      );
    } catch {
      outcome = "closed";
    }
    // Keep the row on duplicate: the wake signal is already queued and the
    // task still has to consume the stored result.
    if (outcome === "closed" || outcome === "not_found") {
      await this.#hub().ackMachineCallResult(callId).catch(() => undefined);
      this.#clearAsyncJob(callId);
    }
    return outcome;
  }

  async setSessionPresence(
    botId: string,
    sessionId: string,
    deviceId: string,
    viewing: boolean,
  ): Promise<void> {
    void botId;
    await this.#ensureReady();
    const now = this.#now();
    this.ctx.storage.sql.exec(
      "DELETE FROM bot_viewers WHERE updated_at < ?",
      now - VIEWER_TTL_MS,
    );
    if (viewing) {
      this.ctx.storage.sql.exec(
        `INSERT INTO bot_viewers (device_id, bot_id, session_id, updated_at)
         VALUES (?, ?, ?, ?)
         ON CONFLICT(device_id) DO UPDATE SET
           bot_id = excluded.bot_id,
           session_id = excluded.session_id,
           updated_at = excluded.updated_at`,
        deviceId,
        this.botId,
        sessionId,
        now,
      );
    } else {
      this.ctx.storage.sql.exec(
        "DELETE FROM bot_viewers WHERE device_id = ? AND session_id = ?",
        deviceId,
        sessionId,
      );
    }
  }

  #isSessionBeingViewed(sessionId: string): boolean {
    const cutoff = this.#now() - VIEWER_TTL_MS;
    this.ctx.storage.sql.exec("DELETE FROM bot_viewers WHERE updated_at < ?", cutoff);
    const row = this.ctx.storage.sql
      .exec<{ count: number }>(
        "SELECT COUNT(*) AS count FROM bot_viewers WHERE session_id = ? AND updated_at >= ?",
        sessionId,
        cutoff,
      )
      .toArray()[0];
    return (row?.count ?? 0) > 0;
  }

  #longChatNotifyMs(): number {
    const raw = this.#getKv("long_chat_notify_ms");
    const value = raw ? Number(raw) : NaN;
    return Number.isFinite(value) && value >= 0 ? value : LONG_CHAT_NOTIFY_MS;
  }

  setLongChatNotifyMsForTests(ms: number): void {
    this.#setKv("long_chat_notify_ms", String(Math.max(0, Math.floor(ms))));
  }

  setAsyncJobTimingForTests(deadlineMs: number | null, graceMs: number | null = null): void {
    if (deadlineMs === null) this.#deleteKv("test_long_job_deadline_ms");
    else this.#setKv("test_long_job_deadline_ms", String(Math.max(1, Math.floor(deadlineMs))));
    if (graceMs === null) this.#deleteKv("test_async_job_grace_ms");
    else this.#setKv("test_async_job_grace_ms", String(Math.max(0, Math.floor(graceMs))));
  }

  setAfterAsyncDispatchDelayForTests(ms: number | null): void {
    if (ms === null) this.#deleteKv("test_after_async_dispatch_delay_ms");
    else this.#setKv("test_after_async_dispatch_delay_ms", String(Math.max(0, Math.floor(ms))));
  }

  #buildRunCaps(
    bot: BotRecord,
    settings: {
      prices: ApiUsagePrices;
      hardStop: boolean;
      dailyLimit: ApiUsageDailyLimit | null;
      timeZone: string;
    },
    origin: string,
    connectionKind: ApiConnectionKind,
  ): RunCaps {
    const routine = origin === "routine";
    const routineDefaults = routine && bot.routineCaps !== false;
    return {
      maxTurns: bot.maxTurns ?? defaultMaxTurns(origin, bot),
      tokenLimit:
        bot.runTokenLimit ?? (routineDefaults ? DEFAULT_ROUTINE_RUN_TOKENS : null),
      moneyLimitUsd:
        bot.runMoneyLimitUsd ?? (routineDefaults ? DEFAULT_ROUTINE_RUN_USD : null),
      connectionKind,
      prices: settings.prices ?? {},
      hardStop: settings.hardStop === true,
      dailyLimit: settings.dailyLimit ?? null,
      timeZone: settings.timeZone,
    };
  }

  async #ensureRunCaps(run: RunRow): Promise<RunCaps | null> {
    const existing = this.#runCaps.get(run.id);
    if (existing) return existing;
    try {
      const [bot, settings] = await Promise.all([
        this.#hub().getBot(run.bot_id),
        this.#hub().getUsageSettings(),
      ]);
      if (!bot || !settings) return null;
      const caps = this.#buildRunCaps(bot, settings, run.origin, run.connection_kind);
      this.#runCaps.set(run.id, caps);
      return caps;
    } catch {
      return null;
    }
  }

  #formatLimitMoney(value: number): string {
    return value >= 0.01 ? `$${value.toFixed(2)}` : `$${value.toFixed(4)}`;
  }

  /**
   * Checks the per-run token/cost caps and, when on, the daily hard stop.
   * Called at step boundaries and before dispatch, not only after the run.
   */
  async #checkRunCeiling(
    runId: string,
    options: { abort?: boolean } = {},
  ): Promise<string | null> {
    const run = this.#runRow(runId);
    if (!run) return null;
    const existing = this.#ceilingReasons.get(runId) ?? run.limit_reason;
    if (existing) {
      this.#ceilingReasons.set(runId, existing);
      return existing;
    }
    if (["done", "failed", "stopped", "unanswered"].includes(run.status)) return null;
    if (run.status === "stopping") return null;
    const caps = await this.#ensureRunCaps(run);
    if (!caps) return null;
    const before = parseUsageTotals(run.usage_before_json);
    const after = await this.#sumUsage(run.operation_id).catch(() => before);
    const input = Math.max(0, after.input - before.input);
    const output = Math.max(0, after.output - before.output);
    const cached = Math.max(0, after.cacheRead - before.cacheRead);
    const tokens = input + output + cached;
    const costDelta = Math.max(0, after.costTotal - before.costTotal);
    const providerDelta = Math.max(0, after.providerCostTotal - before.providerCostTotal);
    const reported =
      run.connection_kind === "custom_openai" || run.connection_kind === "chatgpt_legacy"
        ? costDelta
        : providerDelta;
    const price = caps.prices[caps.connectionKind];
    const priced = price
      ? ((input + cached) / 1_000_000) * price.inputPerMillion +
        (output / 1_000_000) * price.outputPerMillion
      : null;
    const costUsd = reported > 0 ? reported : priced;

    let reason: string | null = null;
    if (caps.tokenLimit !== null && tokens >= caps.tokenLimit) {
      const limit = new Intl.NumberFormat("en-US").format(caps.tokenLimit);
      reason = `This run stopped at the per-run token limit (${limit} tokens). You can change limits in Settings → Limits.`;
    } else if (
      caps.moneyLimitUsd !== null &&
      costUsd !== null &&
      costUsd >= caps.moneyLimitUsd
    ) {
      reason = `This run stopped at the per-run cost limit (${this.#formatLimitMoney(caps.moneyLimitUsd)}). You can change limits in Settings → Limits.`;
    }

    if (caps.hardStop && caps.dailyLimit) {
      const reservation = await this.#hub()
        .reserveDailyUsage({
          runId,
          botId: run.bot_id,
          tokens,
          costUsd,
          now: this.#now(),
        })
        .catch(() => null);
      if (!reason && reservation && !reservation.allowed && reservation.limitAmount !== null) {
        if (reservation.kind === "tokens") {
          reason = `This run stopped because today's daily token limit was reached and the hard stop is on (${new Intl.NumberFormat("en-US").format(reservation.limitAmount)} tokens). You can change the hard stop in Usage.`;
        } else if (reservation.kind === "money") {
          reason = `This run stopped because today's daily cost limit was reached and the hard stop is on (${this.#formatLimitMoney(reservation.limitAmount)}). You can change the hard stop in Usage.`;
        }
      }
    }

    if (!reason) return null;
    this.#ceilingReasons.set(runId, reason);
    this.ctx.storage.sql.exec(
      "UPDATE bot_runs SET limit_reason = ?, updated_at = ? WHERE id = ?",
      reason,
      this.#now(),
      runId,
    );
    if (options.abort !== false) {
      await this.#broker.cancelRun(runId).catch(() => undefined);
      await this.#connectors.cancelRun(runId).catch(() => undefined);
      await this.#cancelRemainingAsyncJobs(runId).catch(() => undefined);
      const piSession = this.#piSession(run.session_id);
      if (piSession) {
        // Do not await: this may run inside the tool task it is aborting.
        void this.pi
          .abort({ session: piSession.id, operationId: runId })
          .catch(() => undefined);
      }
    }
    return reason;
  }

  #scheduleCeilingCheck(runId: string): void {
    if (this.#ceilingTimers.has(runId)) return;
    if (this.#ceilingChecks.has(runId)) {
      this.#ceilingRerun.add(runId);
      return;
    }
    const timer = setTimeout(() => {
      this.#ceilingTimers.delete(runId);
      const check = this.#checkRunCeiling(runId)
        .then(() => undefined)
        .catch(() => undefined);
      this.#ceilingChecks.set(runId, check);
      void check.finally(() => {
        this.#ceilingChecks.delete(runId);
        if (this.#ceilingRerun.delete(runId)) this.#scheduleCeilingCheck(runId);
      });
    }, 100);
    this.#ceilingTimers.set(runId, timer);
  }

  async #notifyOutcomeForRun(
    run: RunRow,
    outcome: "finished" | "failed" | "ceiling",
    reason: string | null,
  ): Promise<void> {
    try {
      const routine = run.origin === "routine";
      if (!routine) {
        const elapsed = this.#now() - run.started_at;
        if (elapsed < this.#longChatNotifyMs()) return;
        if (this.#isSessionBeingViewed(run.session_id)) return;
      }
      await this.#hub().notifyRunOutcome({
        botId: run.bot_id,
        sessionId: run.session_id,
        runId: run.id,
        origin: routine ? "routine" : "chat",
        outcome,
        reason,
      });
    } catch {
      // Notifications are best effort and never change the run result.
    }
  }

  #recordToolCall(input: {
    runId: string | null;
    callId: string;
    toolName: string;
    status: "started" | "finished" | "error" | "skipped_machine_offline";
    output?: string;
    machineId?: string;
    machineName?: string;
    connector?: boolean;
  }): void {
    if (input.status === "skipped_machine_offline" && input.runId) {
      const duplicate = this.ctx.storage.sql
        .exec<{ id: number }>(
          "SELECT id FROM bot_tool_calls WHERE run_id = ? AND call_id = ? AND status = 'skipped_machine_offline' LIMIT 1",
          input.runId,
          input.callId,
        )
        .toArray()[0];
      if (duplicate) return;
    }
    const createdAt = this.#now();
    this.ctx.storage.sql.exec(
      "INSERT INTO bot_tool_calls (run_id, call_id, tool_name, status, output, machine_name, target, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
      input.runId,
      input.callId,
      input.toolName,
      input.status,
      input.output ?? null,
      input.machineName ?? null,
      input.connector ? "connector" : input.machineId ? "computer" : "bot",
      createdAt,
    );
    if (input.status !== "started") this.#busyCalls.delete(`${input.runId}:${input.callId}`);
    if (input.runId && input.machineId && input.status === "started") {
      this.ctx.storage.sql.exec(
        `UPDATE bot_runs SET active_machine_id = ?, active_machine_name = ?, updated_at = ?
         WHERE id = ? AND status IN ${ACTIVE_STATUSES}`,
        input.machineId,
        input.machineName ?? null,
        createdAt,
        input.runId,
      );
    }
    const run = input.runId ? this.#runRow(input.runId) : null;
    if (run) {
      this.#appendEvent("run.tool", {
        sessionId: run.session_id,
        runId: run.id,
        toolName: input.toolName,
        status: input.status === "started" ? "started" : input.status,
        ...(input.machineId ? { machineId: input.machineId } : {}),
        ...(input.machineName ? { machineName: input.machineName } : {}),
      });
      this.#syncRunClock(run.id);
      this.#emitWork(run.id);
    }
  }

  // -------------------------------------------------------------------------
  // Work (the Deck's view of bot_runs)
  // -------------------------------------------------------------------------

  /** Tool calls of one run that started and have no outcome yet, newest first. */
  #openToolCalls(runId: string): ToolCallRow[] {
    return this.ctx.storage.sql
      .exec<ToolCallRow>(
        `SELECT * FROM bot_tool_calls t WHERE t.run_id = ? AND t.status = 'started'
           AND NOT EXISTS (SELECT 1 FROM bot_tool_calls d
             WHERE d.run_id = t.run_id AND d.call_id = t.call_id AND d.id > t.id)
         ORDER BY t.id DESC`,
        runId,
      )
      .toArray();
  }

  #hasParkedApproval(runId: string): boolean {
    const connector = this.ctx.storage.sql
      .exec("SELECT 1 FROM connector_parked_approvals WHERE run_id = ? LIMIT 1", runId)
      .toArray();
    if (connector.length > 0) return true;
    return (
      this.ctx.storage.sql
        .exec("SELECT 1 FROM bot_step_approvals WHERE run_id = ? LIMIT 1", runId)
        .toArray().length > 0
    );
  }

  async #wakeStepApproval(approvalId: string, decision: ApiApprovalDecision): Promise<"signaled" | "missing" | "failed"> {
    const row = this.ctx.storage.sql
      .exec<{ task_id: number; run_id: string; call_id: string }>(
        "SELECT task_id, run_id, call_id FROM bot_step_approvals WHERE approval_id = ?",
        approvalId,
      )
      .toArray()[0];
    if (!row) return "missing";
    const run = this.#runRow(row.run_id);
    if (!run || (run.status !== "running" && run.status !== "paused" && run.status !== "stopping")) {
      this.ctx.storage.sql.exec("DELETE FROM bot_step_approvals WHERE approval_id = ?", approvalId);
      this.#clearParkedTool(row.run_id, row.call_id);
      return "missing";
    }
    try {
      const result = await this.pi.signal(
        row.task_id as never,
        ApprovalSignal,
        approvalId,
        { decision },
      );
      return result === "delivered" || result === "duplicate" ? "signaled" : "missing";
    } catch {
      return "failed";
    }
  }

  async #reconcileParkedStepApprovals(): Promise<boolean> {
    const rows = this.ctx.storage.sql
      .exec<{ approval_id: string; task_id: number; run_id: string; call_id: string }>(
        "SELECT approval_id, task_id, run_id, call_id FROM bot_step_approvals",
      )
      .toArray();
    if (rows.length === 0) return false;
    const hub = this.#hub();
    let retry = false;
    const now = this.#now();
    for (const row of rows) {
      const run = this.#runRow(row.run_id);
      if (!run || (run.status !== "running" && run.status !== "paused" && run.status !== "stopping")) {
        this.ctx.storage.sql.exec("DELETE FROM bot_step_approvals WHERE approval_id = ?", row.approval_id);
        this.#clearParkedTool(row.run_id, row.call_id);
        continue;
      }
      const approval = await hub.getApproval(row.approval_id).catch(() => undefined);
      if (approval === undefined) {
        retry = true;
        continue;
      }
      if (!approval) {
        this.ctx.storage.sql.exec("DELETE FROM bot_step_approvals WHERE approval_id = ?", row.approval_id);
        this.#clearParkedTool(row.run_id, row.call_id);
        continue;
      }
      if (approval.status === "pending") {
        if (approval.expiresAt !== null && approval.expiresAt <= now) {
          const expired = await hub
            .resolveApproval(row.approval_id, { status: "expired", resolvedAt: now })
            .catch(() => undefined);
          if (!expired) {
            retry = true;
            continue;
          }
          const outcome = await this.#wakeStepApproval(row.approval_id, "deny");
          if (outcome === "failed") retry = true;
        }
        continue;
      }
      const decision: ApiApprovalDecision =
        approval.decision === "allow_once" ? "allow_once" : "deny";
      const outcome = await this.#wakeStepApproval(row.approval_id, decision);
      if (outcome === "failed") retry = true;
    }
    return retry;
  }

  #setComputerBusy(callKey: string, busy: boolean): void {
    if (this.#busyCalls.has(callKey) === busy) return;
    if (busy) this.#busyCalls.add(callKey);
    else this.#busyCalls.delete(callKey);
    const runId = callKey.slice(0, callKey.indexOf(":"));
    // N3: keep run clock aligned when a computer flips busy/unbusy.
    this.#syncRunClock(runId);
    this.#emitWork(runId);
  }

  #screenWaitForRun(runId: string): ScreenWaitRow | null {
    return (
      this.ctx.storage.sql
        .exec<ScreenWaitRow>(
          "SELECT * FROM bot_screen_waits WHERE run_id = ? ORDER BY created_at ASC LIMIT 1",
          runId,
        )
        .toArray()[0] ?? null
    );
  }

  #screenWaitsForRunMachine(runId: string, machineId: string): ScreenWaitRow[] {
    return this.ctx.storage.sql
      .exec<ScreenWaitRow>(
        "SELECT * FROM bot_screen_waits WHERE run_id = ? AND machine_id = ?",
        runId,
        machineId,
      )
      .toArray();
  }

  #pruneStaleScreenWaits(activeRunIds: readonly string[]): void {
    if (activeRunIds.length === 0) {
      this.ctx.storage.sql.exec("DELETE FROM bot_screen_waits");
      return;
    }
    const placeholders = activeRunIds.map(() => "?").join(", ");
    this.ctx.storage.sql.exec(
      `DELETE FROM bot_screen_waits WHERE run_id NOT IN (${placeholders})`,
      ...activeRunIds,
    );
  }

  /**
   * Finding 9 & C: keeps `bot_runs` clock aligned with `#workItem`'s `waitingOn`
   * rule — only pauses while running when nothing else in the run is moving.
   */
  #parkedApprovalCallIds(runId: string): Set<string> {
    const ids = new Set<string>();
    for (const row of this.ctx.storage.sql
      .exec<{ call_id: string }>(
        "SELECT call_id FROM bot_step_approvals WHERE run_id = ?",
        runId,
      )
      .toArray()) {
      ids.add(row.call_id);
    }
    return ids;
  }

  #syncRunClock(runId: string): void {
    const row = this.#runRow(runId);
    if (!row || row.status !== "running" || row.paused === 1) return;
    const open = this.#openToolCalls(runId);
    const parkedApprovalCalls = this.#parkedApprovalCallIds(runId);
    const movingOpen = open.filter(
      (call) => !this.#busyCalls.has(`${runId}:${call.call_id}`) && !parkedApprovalCalls.has(call.call_id),
    );
    const busyCount = open.filter((call) => this.#busyCalls.has(`${runId}:${call.call_id}`)).length;
    const waiting =
      movingOpen.length === 0 &&
      (this.#hasParkedApproval(runId) ||
        this.#screenWaitForRun(runId) !== null ||
        busyCount > 0);
    const now = this.#now();
    if (waiting && row.clock_started_at !== null) {
      this.ctx.storage.sql.exec(
        `UPDATE bot_runs
            SET active_ms = active_ms + MAX(0, ? - clock_started_at),
                clock_started_at = NULL,
                updated_at = ?
          WHERE id = ? AND status = 'running'`,
        now,
        now,
        runId,
      );
    } else if (!waiting && row.clock_started_at === null) {
      this.ctx.storage.sql.exec(
        `UPDATE bot_runs
            SET clock_started_at = ?,
                updated_at = ?
          WHERE id = ? AND status = 'running' AND paused = 0`,
        now,
        now,
        runId,
      );
    }
  }

  #recordScreenWait(input: ScreenWaitRecord): void {
    const now = this.#now();
    this.ctx.storage.sql.exec(
      `INSERT INTO bot_screen_waits
         (run_id, machine_id, machine_name, call_id, task_id,
          holder_bot_id, holder_bot_name, holder_session_id, holder_session_title,
          expires_at, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(run_id, call_id) DO UPDATE SET
         machine_id = excluded.machine_id,
         machine_name = excluded.machine_name,
         task_id = excluded.task_id,
         holder_bot_id = excluded.holder_bot_id,
         holder_bot_name = excluded.holder_bot_name,
         holder_session_id = excluded.holder_session_id,
         holder_session_title = excluded.holder_session_title,
         expires_at = excluded.expires_at`,
      input.runId,
      input.machineId,
      input.machineName,
      input.callId,
      input.taskId as number,
      input.holderBotId,
      input.holderBotName,
      input.holderSessionId,
      input.holderSessionTitle,
      input.expiresAt,
      now,
    );
    // Rule 6 & Finding C: pause active clock only when nothing else in the run is moving.
    this.#syncRunClock(input.runId);
    this.#emitWork(input.runId);
  }

  #clearScreenWait(runId: string, callId?: string, machineId?: string): void {
    // Adjustment B: do nothing unless a wait row actually existed and was deleted.
    const exists =
      callId !== undefined
        ? this.ctx.storage.sql
            .exec<{ present: number }>(
              "SELECT 1 AS present FROM bot_screen_waits WHERE run_id = ? AND call_id = ? LIMIT 1",
              runId,
              callId,
            )
            .toArray().length > 0
        : machineId !== undefined
          ? this.ctx.storage.sql
              .exec<{ present: number }>(
                "SELECT 1 AS present FROM bot_screen_waits WHERE run_id = ? AND machine_id = ? LIMIT 1",
                runId,
                machineId,
              )
              .toArray().length > 0
          : this.ctx.storage.sql
              .exec<{ present: number }>(
                "SELECT 1 AS present FROM bot_screen_waits WHERE run_id = ? LIMIT 1",
                runId,
              )
              .toArray().length > 0;
    if (!exists) return;

    if (callId !== undefined) {
      this.ctx.storage.sql.exec(
        "DELETE FROM bot_screen_waits WHERE run_id = ? AND call_id = ?",
        runId,
        callId,
      );
    } else if (machineId !== undefined) {
      this.ctx.storage.sql.exec(
        "DELETE FROM bot_screen_waits WHERE run_id = ? AND machine_id = ?",
        runId,
        machineId,
      );
    } else {
      this.ctx.storage.sql.exec("DELETE FROM bot_screen_waits WHERE run_id = ?", runId);
    }
    this.#syncRunClock(runId);
    this.#emitWork(runId);
  }

  async #signalScreenWaitersForRun(
    runId: string,
    payload: { kind: "granted" | "timeout" | "offline" | "reacquire"; fence?: number; needsLook?: boolean; reason?: string; holderName?: string },
    machineId?: string,
  ): Promise<boolean> {
    const waits = machineId
      ? this.#screenWaitsForRunMachine(runId, machineId)
      : this.ctx.storage.sql
          .exec<ScreenWaitRow>("SELECT * FROM bot_screen_waits WHERE run_id = ?", runId)
          .toArray();
    let accepted = false;
    for (const row of waits) {
      const result = await this.pi.signal(
        row.task_id as never,
        ScreenLeaseSignal,
        `${runId}:${row.machine_id}`,
        payload,
      );
      if (result === "delivered" || result === "duplicate") accepted = true;
    }
    return accepted;
  }

  /** Called by the Hub outbox when a screen lease wakeup is ready for this bot. */
  async onScreenLeaseWake(wakeup: ScreenWakeupRecord): Promise<{ delivered: boolean; gone?: boolean }> {
    await this.#ensureReady();
    const run = this.#runRow(wakeup.runId);
    const active = run !== null && ["running", "paused", "stopping"].includes(run.status);
    if (!run || run.status !== "running") {
      // Finding 13: never swallow a release failure — return delivered: false so Hub retries.
      if (wakeup.kind === "granted") {
        try {
          if (wakeup.fence !== null) {
            await this.#hub().releaseScreenIfMatch({
              machineId: wakeup.machineId,
              botId: this.botId,
              sessionId: wakeup.sessionId,
              runId: wakeup.runId,
              fence: wakeup.fence,
            });
          } else {
            await this.#hub().releaseScreenForRun({
              botId: this.botId,
              sessionId: wakeup.sessionId,
              runId: wakeup.runId,
              ended: !active,
            });
          }
        } catch {
          return { delivered: false };
        }
      }
      return { delivered: true, gone: !active };
    }
    const waits = this.#screenWaitsForRunMachine(wakeup.runId, wakeup.machineId);
    if (waits.length === 0) {
      // Finding 6 & A: a grant wakeup that nobody is waiting for releases
      // exactly that fence so it is never stranded for 60s.
      if (wakeup.kind === "granted" && wakeup.fence !== null) {
        try {
          await this.#hub().releaseScreenIfMatch({
            machineId: wakeup.machineId,
            botId: this.botId,
            sessionId: wakeup.sessionId,
            runId: wakeup.runId,
            fence: wakeup.fence,
          });
        } catch {
          return { delivered: false };
        }
      }
      return { delivered: true };
    }
    // Round-1 #5: if a run is parked waiting for an approval and another
    // computer promotes its waiting call, never hold the lease or act while
    // approval is pending. Release that exact fence and wake the waiter cleanly.
    if (wakeup.kind === "granted" && this.#hasParkedApproval(wakeup.runId)) {
      if (wakeup.fence !== null) {
        try {
          await this.#hub().releaseScreenIfMatch({
            machineId: wakeup.machineId,
            botId: this.botId,
            sessionId: wakeup.sessionId,
            runId: wakeup.runId,
            fence: wakeup.fence,
          });
        } catch {
          return { delivered: false };
        }
      }
      try {
        await this.#signalScreenWaitersForRun(
          wakeup.runId,
          { kind: "reacquire", reason: "approval_parked" },
          wakeup.machineId,
        );
      } catch {
        return { delivered: false };
      }
      this.#clearScreenWait(wakeup.runId, undefined, wakeup.machineId);
      return { delivered: true };
    }
    if (wakeup.kind === "holder_changed") {
      if (wakeup.holder) {
        this.ctx.storage.sql.exec(
          `UPDATE bot_screen_waits
              SET holder_bot_id = ?, holder_bot_name = ?,
                  holder_session_id = ?, holder_session_title = ?
            WHERE run_id = ? AND machine_id = ?`,
          wakeup.holder.botId,
          wakeup.holder.botName,
          wakeup.holder.sessionId,
          wakeup.holder.sessionTitle,
          wakeup.runId,
          wakeup.machineId,
        );
        this.#emitWork(wakeup.runId);
      }
      return { delivered: true };
    }
    const holderName =
      wakeup.holder && wakeup.holder.botId === this.botId
        ? wakeup.holder.sessionTitle
        : wakeup.holder?.botName;
    const payload = {
      kind: wakeup.kind,
      ...(wakeup.fence !== null ? { fence: wakeup.fence } : {}),
      ...(wakeup.kind === "granted" ? { needsLook: wakeup.needsLook } : {}),
      ...(wakeup.reason ? { reason: wakeup.reason } : {}),
      ...(holderName ? { holderName } : {}),
    };
    let accepted = false;
    try {
      accepted = await this.#signalScreenWaitersForRun(wakeup.runId, payload, wakeup.machineId);
    } catch {
      return { delivered: false };
    }
    if (!accepted && wakeup.kind === "granted" && wakeup.fence !== null) {
      try {
        await this.#hub().releaseScreenIfMatch({
          machineId: wakeup.machineId,
          botId: this.botId,
          sessionId: wakeup.sessionId,
          runId: wakeup.runId,
          fence: wakeup.fence,
        });
      } catch {
        return { delivered: false };
      }
    }
    return { delivered: true };
  }

  /** One Deck row, or null when the run's chat was deleted. */
  #workItem(row: RunRow): ApiWorkItem | null {
    const session = this.ctx.storage.sql
      .exec<{ title: string }>("SELECT title FROM bot_sessions WHERE hub_id = ?", row.session_id)
      .toArray()[0];
    if (!session) return null;
    const active = ["running", "paused", "stopping"].includes(row.status);
    const open = active ? this.#openToolCalls(row.id) : [];
    const busy = open.filter((call) => this.#busyCalls.has(`${row.id}:${call.call_id}`));
    const screenWait = row.status === "running" ? this.#screenWaitForRun(row.id) : null;
    const parkedApprovalCalls = this.#parkedApprovalCallIds(row.id);
    const hasMovingOpen = open.some(
      (call) => !this.#busyCalls.has(`${row.id}:${call.call_id}`) && !parkedApprovalCalls.has(call.call_id),
    );
    // Waiting only when nothing else in this run is moving.
    const waitingOn: ApiWorkWaiting | null =
      row.status !== "running" || hasMovingOpen
        ? null
        : this.#hasParkedApproval(row.id)
          ? { kind: "approval" }
          : screenWait
            ? {
                kind: "screen",
                machineId: screenWait.machine_id,
                machineName: plainLabel(screenWait.machine_name),
                holderBotId: screenWait.holder_bot_id,
                holderBotName: plainLabel(screenWait.holder_bot_name),
                holderSessionId: screenWait.holder_session_id,
                holderSessionTitle: plainLabel(screenWait.holder_session_title),
                sameBot: screenWait.holder_bot_id === row.bot_id,
              }
            : busy.length > 0
              ? { kind: "computer", name: plainLabel(busy[0]!.machine_name ?? "") }
              : null;
    const call = open[0];
    const target = call?.target as ToolTarget | undefined;
    return {
      runId: row.id,
      botId: row.bot_id,
      sessionId: row.session_id,
      sessionTitle: session.title,
      origin: row.origin === "routine" ? "routine" : "chat",
      state: waitingOn ? "waiting" : (row.status as ApiWorkState),
      waitingOn,
      startedAt: row.started_at,
      activeMs: row.active_ms,
      clockStartedAt: row.clock_started_at,
      action: !active
        ? null
        : call
          ? toolAction(call.tool_name, target ?? "bot", call.machine_name)
          : waitingOn
            ? null
            : THINKING_ACTION,
      computer:
        screenWait
          ? { id: screenWait.machine_id, name: plainLabel(screenWait.machine_name) }
          : target === "computer" && row.active_machine_id
            ? { id: row.active_machine_id, name: plainLabel(row.active_machine_name ?? "") }
            : null,
      finishedAt: active ? null : row.finished_at,
      result: active ? null : (row.result_text ?? this.#legacyResult(row.id)),
      offlineComputers:
        !active && row.origin === "routine" ? this.#routineSkippedMachines(row.id) : [],
    };
  }

  /** Runs that finished before results were stored still have their messages. */
  #legacyResult(runId: string): string | null {
    const rows = this.ctx.storage.sql
      .exec<MessageRow>("SELECT * FROM bot_messages WHERE run_id = ?", runId)
      .toArray();
    const reply = rows.find((row) => row.role === "assistant");
    if (reply) return resultLine(reply.text);
    const outcome = rows.find((row) => row.outcome_json)?.outcome_json;
    if (!outcome) return null;
    try {
      return resultLine((JSON.parse(outcome) as { text?: string }).text);
    } catch {
      return null;
    }
  }

  /** Sends the run's Deck row when it changed. Only the latest one is stored. */
  #emitWork(runId: string): void {
    const row = this.#runRow(runId);
    const item = row ? this.#workItem(row) : null;
    if (!item) return;
    const json = JSON.stringify(item);
    if (this.#lastWork.get(runId) === json) return;
    if (item.finishedAt === null) this.#lastWork.set(runId, json);
    else this.#lastWork.delete(runId);
    this.ctx.storage.sql.exec(
      "DELETE FROM bot_events WHERE event_type = 'work.changed' AND run_id = ?",
      runId,
    );
    this.#appendEvent("work.changed", { sessionId: item.sessionId, runId, item });
  }

  /** Stores the result line of a run that just ended, then sends its last row. */
  #finishWork(runId: string, text: string | null): void {
    this.ctx.storage.sql.exec(
      "UPDATE bot_runs SET result_text = ? WHERE id = ?",
      resultLine(text),
      runId,
    );
    this.#emitWork(runId);
  }

  /** Active runs of every chat, plus one page of finished ones, newest first. */
  async listWork(
    botId: string,
    input: { cursor?: DeckCursor | null; limit?: number } = {},
  ): Promise<ApiWorkPage> {
    void botId;
    await this.#ensureReady();
    const limit = clampPageSize(input.limit);
    const at = input.cursor?.at ?? Number.MAX_SAFE_INTEGER;
    const rows = this.ctx.storage.sql
      .exec<RunRow>(
        `SELECT r.* FROM bot_runs r JOIN bot_sessions s ON s.hub_id = r.session_id
         WHERE r.status NOT IN ${ACTIVE_STATUSES} AND r.finished_at IS NOT NULL
           AND (r.finished_at < ? OR (r.finished_at = ? AND r.id < ?))
         ORDER BY r.finished_at DESC, r.id DESC LIMIT ?`,
        at,
        at,
        input.cursor?.id ?? "",
        limit + 1,
      )
      .toArray();
    const page = pageOf(rows, limit, (row) => ({ at: row.finished_at!, id: row.id }));
    const items = (list: RunRow[]) =>
      list.map((row) => this.#workItem(row)).filter((item): item is ApiWorkItem => item !== null);
    return {
      seq: this.#lastSeq(),
      at: this.#now(),
      active: input.cursor ? [] : items(this.#activeRunRows()),
      finished: items(page.rows),
      nextCursor: page.nextCursor,
    };
  }

  // -------------------------------------------------------------------------
  // Actions with an unknown result
  // -------------------------------------------------------------------------

  /**
   * Keeps a call that may have run. Stored here first, so a lost Hub call or a
   * restart can not drop it, then sent to the Hub, which stores it once.
   */
  #recordUnknownResult(input: UnknownResultReport): void {
    const run = this.#runRow(input.runId);
    // The owner's own stop is not a question for the owner.
    if (!run || run.status === "stopping") return;
    const started = this.ctx.storage.sql
      .exec(
        "SELECT 1 FROM bot_tool_calls WHERE run_id = ? AND call_id = ? AND status = 'started' LIMIT 1",
        input.runId,
        input.callId,
      )
      .toArray();
    // Never sent, so nothing can have happened.
    if (started.length === 0) return;
    const payload: UnknownResultInput = {
      ...input,
      toolName: plainLabel(input.toolName),
      target: { ...input.target, name: plainLabel(input.target.name) },
      botId: this.botId,
      sessionId: run.session_id,
      summary: unknownSummary(input.toolName, input.target.kind, input.target.name),
      createdAt: this.#now(),
    };
    this.ctx.storage.sql.exec(
      "INSERT OR IGNORE INTO bot_unknown_outbox (call_key, payload_json) VALUES (?, ?)",
      `${input.runId}:${input.callId}`,
      JSON.stringify(payload),
    );
    this.ctx.waitUntil(this.#flushUnknownResults());
  }

  async #flushUnknownResults(): Promise<void> {
    const rows = this.ctx.storage.sql
      .exec<{ call_key: string; payload_json: string }>("SELECT * FROM bot_unknown_outbox")
      .toArray();
    for (const row of rows) {
      try {
        await this.#hub().recordUnknownResult(JSON.parse(row.payload_json) as UnknownResultInput);
      } catch {
        if (this.#unknownRetry !== null) return;
        const delay = Math.min(60_000, this.#hubRetryDelayMs() * 2 ** this.#unknownRetryAttempts);
        this.#unknownRetryAttempts = Math.min(10, this.#unknownRetryAttempts + 1);
        this.#unknownRetry = setTimeout(() => {
          this.#unknownRetry = null;
          this.ctx.waitUntil(this.#flushUnknownResults());
        }, delay);
        return;
      }
      this.#unknownRetryAttempts = 0;
      this.ctx.storage.sql.exec("DELETE FROM bot_unknown_outbox WHERE call_key = ?", row.call_key);
    }
  }

  /**
   * The one call an unknown result is about, from this chat's own transcript.
   * Null when it is gone, or when the run has different calls under the same id.
   */
  async #findCall(sessionId: string, runId: string, callId: string): Promise<TranscriptCall | null> {
    const run = this.#runRow(runId);
    if (!run) return null;
    const entries = (await this.#piSession(sessionId)?.messages()) ?? [];
    const found = new Map<string, TranscriptCall>();
    for (const message of entries.flatMap((entry) => entry.model ?? [])) {
      if (message.role !== "assistant" || message.timestamp < run.started_at) continue;
      if (run.finished_at !== null && message.timestamp > run.finished_at) continue;
      for (const block of message.content) {
        if (block.type !== "toolCall" || block.id !== callId) continue;
        const call = {
          id: block.id,
          name: block.name,
          arguments: (block.arguments ?? {}) as Record<string, unknown>,
          at: message.timestamp,
        };
        found.set(`${call.name}${JSON.stringify(call.arguments)}`, call);
      }
    }
    return found.size === 1 ? [...found.values()][0]! : null;
  }

  /** For the signed-in owner who opens an item: the arguments, as approval cards show them. */
  async getUnknownCallDetails(botId: string, id: string): Promise<ApiInboxCallDetails> {
    void botId;
    await this.#ensureReady();
    const known = await this.#hub().getUnknownCall(id);
    if (!known || known.item.botId !== this.botId) return { arguments: null };
    const call = await this.#findCall(known.item.sessionId, known.item.runId, known.callId);
    // A tool reached through a dispatcher holds its own arguments one level down.
    const inner = call && DISPATCHERS.has(call.name) ? call.arguments.args : null;
    const nested = typeof inner === "object" && inner !== null && !Array.isArray(inner);
    return {
      arguments: nested ? (inner as Record<string, unknown>) : (call?.arguments ?? null),
    };
  }

  /**
   * Called after an unknown result was settled, by the owner or by a late result.
   * Safe to repeat. "Try again" needs the exact call; without it nothing starts
   * and the owner is asked to say it again in the chat.
   */
  async applyUnknownResolution(botId: string, id: string): Promise<{ repeatInChat: boolean }> {
    void botId;
    await this.#ensureReady();
    const known = await this.#hub().getUnknownCall(id);
    const item = known?.item;
    if (!known || !item || item.botId !== this.botId || item.status === "pending") {
      return { repeatInChat: false };
    }
    const call = await this.#findCall(item.sessionId, item.runId, known.callId);
    this.ctx.storage.sql.exec(
      `INSERT OR IGNORE INTO bot_unknown_notes
         (unknown_id, session_id, run_id, decision, note, created_at)
       VALUES (?, ?, ?, ?, ?, ?)`,
      item.id,
      item.sessionId,
      item.runId,
      item.status === "retry" && !call
        ? "repeat_in_chat"
        : item.status === "already_ran"
          ? "ran"
          : item.status,
      unknownNote(item, call),
      this.#now(),
    );
    // The note is safe now; starting its turn must not hold up the owner.
    this.ctx.waitUntil(this.#continueAfterUnknown().catch(() => undefined));
    const saved = this.ctx.storage.sql
      .exec<{ decision: string }>(
        "SELECT decision FROM bot_unknown_notes WHERE unknown_id = ?",
        item.id,
      )
      .toArray()[0];
    return { repeatInChat: saved?.decision === "repeat_in_chat" };
  }

  /**
   * Called when a computer reports late that a step ran which the owner asked to
   * try again. Under the send lock the note is either delivered or it is not; an
   * undelivered one is replaced, so the step is not repeated.
   */
  async cancelUndeliveredRetry(botId: string, id: string): Promise<void> {
    void botId;
    await this.#ensureReady();
    await this.#withSendLock(async () => {
      const saved = this.ctx.storage.sql
        .exec<UnknownNoteRow>(
          "SELECT * FROM bot_unknown_notes WHERE unknown_id = ? AND (delivered_at IS NOT NULL OR decision = 'ran')",
          id,
        )
        .toArray()[0];
      if (!saved) await this.#replaceRetryThatRan(id);
    });
  }

  /** Needs the send lock. The owner's answer may not have reached this bot yet. */
  async #replaceRetryThatRan(id: string): Promise<void> {
    const known = await this.#hub().retryAlreadyRan(this.botId, id);
    if (!known) return;
    const { item, callId } = known;
    const note = unknownNote(item, await this.#findCall(item.sessionId, item.runId, callId));
    this.ctx.storage.sql.exec(
      `INSERT INTO bot_unknown_notes (unknown_id, session_id, run_id, decision, note, created_at)
       VALUES (?, ?, ?, 'ran', ?, ?)
       ON CONFLICT (unknown_id) DO UPDATE SET decision = 'ran', note = excluded.note
         WHERE delivered_at IS NULL`,
      item.id,
      item.sessionId,
      item.runId,
      note,
      this.#now(),
    );
  }

  /** Needs the send lock. Asked right before delivery, as a restart may come before the Hub's call. */
  async #dropRetriesThatRan(sessionId: string): Promise<void> {
    for (const note of this.#pendingUnknownNotes(sessionId)) {
      if (note.decision === "retry" || note.decision === "repeat_in_chat") {
        await this.#replaceRetryThatRan(note.unknown_id);
      }
    }
  }

  #pendingRetries(sessionId?: string): UnknownNoteRow[] {
    return this.#pendingUnknownNotes(sessionId).filter((note) => note.decision === "retry");
  }

  #pendingUnknownNotes(sessionId?: string): UnknownNoteRow[] {
    return this.ctx.storage.sql
      .exec<UnknownNoteRow>(
        `SELECT * FROM bot_unknown_notes
         WHERE delivered_at IS NULL AND (? IS NULL OR session_id = ?) ORDER BY created_at ASC`,
        sessionId ?? null,
        sessionId ?? null,
      )
      .toArray();
  }

  #markUnknownNotes(notes: readonly UnknownNoteRow[], at: number | null): void {
    for (const note of notes) {
      this.ctx.storage.sql.exec(
        "UPDATE bot_unknown_notes SET delivered_at = ? WHERE unknown_id = ?",
        at,
        note.unknown_id,
      );
    }
  }

  /**
   * "Try again" starts one turn in the chat it came from as soon as that chat is
   * idle and a run slot is free. "It happened" needs no turn of its own, so that
   * note waits for the next message. Either way a note is delivered once.
   */
  async #continueAfterUnknown(): Promise<void> {
    await this.#gate;
    const sessions = new Set(this.#pendingRetries().map((note) => note.session_id));
    for (const sessionId of sessions) {
      await this.#withSendLock(async () => {
        await this.#dropRetriesThatRan(sessionId);
        const retry = this.#pendingRetries(sessionId)[0];
        const run = retry ? this.#runRow(retry.run_id) : null;
        if (!retry || !run || this.#activeRunRowForSession(sessionId)) return;
        if (this.#activeRunRows().length >= this.#maxConcurrentRuns()) return;
        await this.#sendMessage(
          {
            botId: this.botId,
            sessionId,
            sessionTitle: run.session_title,
            text: retry.note,
            timeZone: run.timezone,
          },
          { origin: "chat", continuation: true, tryAgain: true },
        );
        // One chat that can not start must not hold up the others.
      }).catch(() => undefined);
    }
  }

  async getDebugState(botId: string): Promise<any> {
    void botId;
    await this.#ensureReady();
    return {
      activeRun: this.#activeRun(),
      activeRuns: this.#activeRuns(),
      parkedTools: this.ctx.storage.sql
        .exec<ParkedToolRow>("SELECT * FROM bot_parked_tools ORDER BY task_id ASC")
        .toArray()
        .map((row) => ({
          taskId: row.task_id,
          runId: row.run_id,
          callId: row.call_id,
          toolName: row.tool_name,
        })),
      asyncJobs: this.ctx.storage.sql
        .exec<AsyncJobRow>("SELECT * FROM bot_async_jobs ORDER BY created_at ASC")
        .toArray()
        .map((row) => ({
          callId: row.call_id,
          runId: row.run_id,
          taskId: row.task_id,
          machineId: row.machine_id,
          toolName: row.tool_name,
        })),
    };
  }

  getToolCalls(botId: string, runId?: string): any[] {
    void botId;
    return runId
      ? this.ctx.storage.sql
          .exec<ToolCallRow>("SELECT * FROM bot_tool_calls WHERE run_id = ? ORDER BY id ASC", runId)
          .toArray()
          .map((row) => ({ ...row }))
      : this.ctx.storage.sql
          .exec<ToolCallRow>("SELECT * FROM bot_tool_calls ORDER BY id ASC")
          .toArray()
          .map((row) => ({ ...row }));
  }

  // -------------------------------------------------------------------------
  // Memory tools, events & receipts
  // -------------------------------------------------------------------------

  #memoryErrorText(error: unknown): string {
    const raw = error as { message?: unknown } | null;
    if (raw && typeof raw.message === "string" && raw.message.length > 0) {
      return raw.message;
    }
    return "Memory could not be saved.";
  }

  #isDuplicateMemoryError(error: unknown): boolean {
    const raw = error as { code?: unknown; message?: unknown } | null;
    return (
      raw?.code === "memory_duplicate" ||
      (typeof raw?.message === "string" && /memory already exists as/i.test(raw.message))
    );
  }

  #userMessageIdForRun(runId: string): string | undefined {
    if (!runId) return undefined;
    return (
      this.ctx.storage.sql
        .exec<{ id: string }>(
          "SELECT id FROM bot_messages WHERE run_id = ? AND role = 'user' ORDER BY created_at ASC LIMIT 1",
          runId,
        )
        .toArray()[0]?.id ?? undefined
    );
  }

  #emitMemoryChanged(input: {
    sessionId: string;
    runId: string;
    messageId?: string;
    callId?: string;
    action: ApiMemoryAction;
    memory: ApiMemory;
    replaced?: ApiMemory;
  }): ApiMemoryReceipt {
    if (input.callId) {
      const existingRows = this.ctx.storage.sql
        .exec<EventRow & { created_at: number }>(
          "SELECT seq, data_json, created_at FROM bot_events WHERE event_type = 'memory.changed' AND call_id = ? AND run_id = ? ORDER BY seq ASC",
          input.callId,
          input.runId,
        )
        .toArray();
      for (const existing of existingRows) {
        try {
          const data = JSON.parse(existing.data_json) as Record<string, unknown>;
          const receipt = memoryReceiptFromEvent(data, existing.created_at);
          if (
            receipt &&
            receipt.action === input.action &&
            receipt.memory.id === input.memory.id &&
            (receipt.replaced?.id ?? null) === (input.replaced?.id ?? null)
          ) {
            return receipt;
          }
        } catch {
          // Continue if a stored row cannot be parsed.
        }
      }
    }
    const messageId = input.messageId ?? this.#userMessageIdForRun(input.runId);
    const event = this.#appendEvent(
      "memory.changed",
      {
        sessionId: input.sessionId,
        runId: input.runId,
        ...(messageId ? { messageId } : {}),
        action: input.action,
        memory: input.memory,
        ...(input.replaced ? { replaced: input.replaced } : {}),
      },
      input.callId,
    );
    return {
      sessionId: input.sessionId,
      runId: input.runId,
      ...(messageId ? { messageId } : {}),
      action: input.action,
      memory: input.memory,
      ...(input.replaced ? { replaced: input.replaced } : {}),
      at: event.at,
    };
  }

  #memoryReceiptsForSession(sessionId: string): ApiMemoryReceipt[] {
    return this.ctx.storage.sql
      .exec<EventRow & { created_at: number }>(
        "SELECT seq, data_json, created_at FROM bot_events WHERE event_type = 'memory.changed' ORDER BY seq ASC",
      )
      .toArray()
      .map((row) => {
        try {
          const data = JSON.parse(row.data_json) as Record<string, unknown>;
          return memoryReceiptFromEvent(data, row.created_at);
        } catch {
          return null;
        }
      })
      .filter((receipt): receipt is ApiMemoryReceipt => receipt !== null)
      .filter((receipt) => receipt.sessionId === sessionId);
  }

  async recordMemoryEvent(input: {
    sessionId: string;
    runId: string;
    messageId?: string;
    action: ApiMemoryAction;
    memory: ApiMemory;
    replaced?: ApiMemory;
  }): Promise<ApiMemoryReceipt> {
    await this.#ensureReady();
    return this.#emitMemoryChanged(input);
  }

  async #findDuplicateMemory(
    scope: MemoryScope,
    botId: string | null,
    text: string,
  ): Promise<MemoryRecord | null> {
    const canonical = normalizeCanonicalMemory(text);
    const memories = await this.#hub().listMemories({ scope, botId });
    return memories.find((memory) => memory.canonicalText === canonical) ?? null;
  }

  async #saveMemoryFromTool(input: {
    callId: string;
    text: string;
    kind: MemoryKind;
    scope: MemoryScope;
    replaces?: string;
    runId: string;
    sessionId: string;
  }): Promise<MemoryToolOutcome> {
    const hub = this.#hub();
    const bot = await hub.getBot(this.botId);
    if (!bot || !bot.autoMemory) {
      return { ok: false, text: "Automatic memory is off for this bot." };
    }
    const text = input.text.trim();
    if (text.length === 0) {
      return { ok: false, text: "Memory text must not be empty." };
    }
    if ([...text].length > 300) {
      return { ok: false, text: "Memory text must be at most 300 characters." };
    }
    if (await this.#isCopiedFromTools(input.sessionId, [text])) {
      return { ok: false, text: COPIED_TEXT_REFUSAL };
    }
    let result;
    try {
      result = await hub.applyMemorySave({
        callId: input.callId,
        runId: input.runId,
        botId: this.botId,
        sessionId: input.sessionId,
        scope: input.scope,
        kind: input.kind,
        text,
        ...(input.replaces ? { replaces: input.replaces } : {}),
      });
    } catch (error) {
      if (this.#isDuplicateMemoryError(error)) {
        const existing = await this.#findDuplicateMemory(
          input.scope,
          input.scope === "bot" ? this.botId : null,
          text,
        );
        return {
          ok: true,
          text: existing ? `Already remembered (id ${existing.id}).` : "Already remembered.",
        };
      }
      return { ok: false, text: this.#memoryErrorText(error) };
    }
    this.#emitMemoryChanged({
      sessionId: input.sessionId,
      runId: input.runId,
      callId: input.callId,
      action: result.action,
      memory: toApiMemory(result.memory),
      ...(result.replaced ? { replaced: toApiMemory(result.replaced) } : {}),
    });
    return { ok: true, text: result.outcomeText };
  }

  async #forgetMemoryFromTool(input: {
    callId: string;
    id: string;
    runId: string;
    sessionId: string;
  }): Promise<MemoryToolOutcome> {
    const hub = this.#hub();
    const bot = await hub.getBot(this.botId);
    if (!bot || !bot.autoMemory) {
      return { ok: false, text: "Automatic memory is off for this bot." };
    }
    let result;
    try {
      result = await hub.applyMemoryForget({
        callId: input.callId,
        runId: input.runId,
        botId: this.botId,
        sessionId: input.sessionId,
        id: input.id,
      });
    } catch (error) {
      return { ok: false, text: this.#memoryErrorText(error) };
    }
    this.#emitMemoryChanged({
      sessionId: input.sessionId,
      runId: input.runId,
      callId: input.callId,
      action: result.action,
      memory: toApiMemory(result.memory),
    });
    return { ok: true, text: result.outcomeText };
  }

  /**
   * Refuses text the bot copied out of a tool result in this chat, or out of a
   * routine prompt that is not the owner's, unless the owner wrote the same
   * words. A read failure refuses too: learning can wait.
   */
  async #isCopiedFromTools(sessionId: string, texts: readonly string[]): Promise<boolean> {
    const entries = (await this.#piSession(sessionId)?.messages()) ?? [];
    const untrusted: string[] = [];
    for (const message of entries.flatMap((entry) => entry.model ?? [])) {
      if (message.role !== "toolResult") continue;
      // The bot's own bookkeeping tools echo what it or the owner wrote.
      if (this.#tools.names.some((n) => n === message.toolName && n !== "artifact_read")) continue;
      for (const block of message.content) {
        if (block.type === "text") untrusted.push(block.text);
      }
    }
    const owner: string[] = [];
    const written = this.ctx.storage.sql
      .exec<{ text: string; via: string | null; own: string | null; origin: string | null }>(
        `SELECT m.text, m.via, m.own_words_json AS own, r.origin
         FROM bot_messages m LEFT JOIN bot_runs r ON r.id = m.run_id
         WHERE m.session_id = ? AND m.role = 'user'`,
        sessionId,
      )
      .toArray();
    for (const row of written) {
      // The words of a tapped button and the labels of a form are the bot's.
      if (row.own !== null) owner.push(...(JSON.parse(row.own) as string[]));
      else if (row.via === null && row.origin !== "routine") owner.push(row.text);
      if (row.origin === "routine" && row.own === null) untrusted.push(row.text);
    }
    if (untrusted.length === 0) return false;
    return texts.some((text) => isCopiedText(text, untrusted, owner));
  }

  /** A bot's change to its own soul applies at once; the owner can undo it. */
  async #proposeSoulFromTool(input: {
    callId: string;
    text: string;
    runId: string;
    sessionId: string;
  }): Promise<MemoryToolOutcome> {
    const hub = this.#hub();
    const [bot, run] = [await hub.getBot(this.botId), this.#runRow(input.runId)];
    if (!bot || !run) return { ok: false, text: "This bot no longer exists." };
    if (run.origin === "routine") {
      return {
        ok: false,
        text: "A scheduled run cannot change my soul: the owner is not here to ask for it.",
      };
    }
    const text = input.text.trim();
    if (text.length === 0 || [...text].length > MAX_BOT_SOUL_CHARS) {
      return { ok: false, text: `Soul text must be 1–${MAX_BOT_SOUL_CHARS} characters.` };
    }
    if (/<\s*\/?\s*soul\b/i.test(text)) {
      return { ok: false, text: "Soul text must not contain <soul> tags." };
    }
    if (text === bot.soul) {
      // A restart may have come between saving a change and telling open pages.
      const current = await hub.currentSoulChange(this.botId);
      if (current) this.#emitSoulChanged("learned", current);
      return { ok: true, text: "That is already my soul; nothing changed." };
    }
    if (await this.#isCopiedFromTools(input.sessionId, addedLines(bot.soul, text))) {
      return { ok: false, text: COPIED_TEXT_REFUSAL };
    }
    const result = await hub.applySoulChange({
      botId: this.botId,
      sessionId: input.sessionId,
      runId: input.runId,
      callId: input.callId,
      soul: text,
      baseHash: run.soul_hash ?? "",
    });
    if (!result.ok) {
      if (result.code !== "soul_stale") return { ok: false, text: result.message };
      // The model now sees the current text, so its next draft starts from it.
      this.#setRunSoul(run.id, bot.soul);
      return {
        ok: false,
        text: `${result.message} Make the change again from the current soul:\n${bot.soul}`,
      };
    }
    this.#setRunSoul(run.id, result.value.change.soul);
    this.#emitSoulChanged("learned", result.value);
    return { ok: true, text: "My soul is updated. The owner can see this change and undo it." };
  }

  #setRunSoul(runId: string, soul: string): void {
    this.ctx.storage.sql.exec(
      "UPDATE bot_runs SET soul_hash = ? WHERE id = ?",
      soulHash(soul),
      runId,
    );
  }

  #emitSoulChanged(
    action: "learned" | "undone",
    { change, runId, soulVersion }: SoulChange,
  ): void {
    const key = `${action}:${change.id}`;
    const sent = this.ctx.storage.sql
      .exec("SELECT 1 FROM bot_events WHERE event_type = 'soul.changed' AND call_id = ?", key)
      .toArray();
    if (sent.length > 0) return;
    const sessionId = change.sessionId ?? "";
    const soul = action === "learned" ? change.soul : change.previousSoul;
    this.#appendEvent("soul.changed", { action, sessionId, runId, change, soul, soulVersion }, key);
  }

  /** Called by the Worker after the owner undid a soul change. Safe to repeat. */
  async recordSoulUndo(botId: string, undone: SoulChange): Promise<void> {
    void botId;
    await this.#ensureReady();
    this.#emitSoulChanged("undone", undone);
  }

  // -------------------------------------------------------------------------
  // Secret requests
  // -------------------------------------------------------------------------

  async #requestSecretFromTool(input: SecretToolInput): Promise<MemoryToolOutcome> {
    // Finding 5: release held leases only; keep queued waits on other machines.
    await this.#broker.releaseHeldScreenForRun(input.runId, input.sessionId).catch(() => undefined);
    const created = await this.#hub().createSecretRequest({
      ...input,
      botId: this.botId,
      routine: this.#runRow(input.runId)?.origin === "routine",
    });
    if (!created.ok) return { ok: false, text: created.error };
    if (created.superseded) this.#emitSecretEvent(created.superseded);
    this.#emitSecretEvent(created.request);
    return {
      ok: true,
      text: JSON.stringify({ requestId: created.request.id, status: created.request.status }),
    };
  }

  /** Cards are drawn only from these events and the Hub's records, never from model text. */
  #emitSecretEvent(request: ApiSecretRequest): void {
    const resolution = secretResolution(request);
    const type = resolution ? "secret.resolved" : "secret.requested";
    const existing = this.ctx.storage.sql
      .exec<{ seq: number }>(
        "SELECT seq FROM bot_events WHERE event_type = ? AND call_id = ? LIMIT 1",
        type,
        request.id,
      )
      .toArray();
    if (existing.length > 0) return;
    const { sessionId, runId } = request;
    this.#appendEvent(
      type,
      { sessionId, runId, ...(resolution ? { resolution } : { request }) },
      request.id,
    );
  }

  /** Called by the Worker after the owner saved or cancelled a request. Safe to repeat. */
  async applySecretResolution(botId: string, requestId: string): Promise<void> {
    void botId;
    await this.#ensureReady();
    const request = await this.#hub().getSecretRequest(requestId);
    if (!request || request.botId !== this.botId || request.status === "pending") return;
    this.#emitSecretEvent(request);
    this.ctx.storage.sql.exec(
      `INSERT OR IGNORE INTO bot_secret_notes
         (request_id, session_id, run_id, status, note, requested_at)
       VALUES (?, ?, ?, ?, ?, ?)`,
      request.id,
      request.sessionId,
      request.runId,
      request.status,
      secretNote(request),
      request.createdAt,
    );
    await this.#continueAfterSecret(request.sessionId);
  }

  #pendingSecretNotes(sessionId: string): SecretNoteRow[] {
    return this.ctx.storage.sql
      .exec<SecretNoteRow>(
        `SELECT request_id, run_id, status, note, requested_at FROM bot_secret_notes
         WHERE session_id = ? AND delivered_at IS NULL ORDER BY requested_at ASC`,
        sessionId,
      )
      .toArray();
  }

  /**
   * Starts one follow-up turn after a save, only when nothing is in the way: the
   * turn that asked ended normally, this chat is idle, a run slot is free, and
   * the owner has not written since. Otherwise the note waits for the next turn.
   */
  async #continueAfterSecret(sessionId: string): Promise<void> {
    await this.#gate;
    if (this.#pendingSecretNotes(sessionId).length === 0) return;
    await this.#withSendLock(async () => {
      const saved = this.#pendingSecretNotes(sessionId)
        .filter((note) => note.status === "saved")
        .at(-1);
      const asked = saved ? this.#runRow(saved.run_id) : null;
      if (!saved || !asked || asked.origin === "routine" || asked.status !== "done") return;
      if (
        this.#activeRunRowForSession(sessionId) ||
        this.#activeRunRows().length >= this.#maxConcurrentRuns()
      ) {
        return;
      }
      const movedOn = this.ctx.storage.sql
        .exec<{ id: string }>(
          `SELECT id FROM bot_messages
           WHERE session_id = ? AND role = 'user' AND created_at >= ? AND run_id IS NOT ?
           LIMIT 1`,
          sessionId,
          saved.requested_at,
          asked.id,
        )
        .toArray();
      if (movedOn.length > 0) return;
      if (!(await this.#hub().claimSecretAutoContinue(saved.request_id))) return;
      await this.#sendMessage(
        {
          botId: this.botId,
          sessionId,
          sessionTitle: asked.session_title,
          text: saved.note,
          timeZone: asked.timezone,
        },
        { origin: "chat", continuation: true },
      );
    });
  }

  // -------------------------------------------------------------------------
  // Shown images
  // -------------------------------------------------------------------------

  #imagePolicy(): ImagePolicy {
    const defaults: ImagePolicy = {
      maxPerReply: MAX_IMAGES_PER_REPLY,
      maxTotalBytes: MAX_IMAGES_PER_BOT_BYTES,
    };
    const raw = this.#getKv("image_limits_json");
    if (!raw) return defaults;
    try {
      const parsed = JSON.parse(raw) as Record<string, unknown>;
      const maxPerReply =
        typeof parsed.maxPerReply === "number" && Number.isFinite(parsed.maxPerReply)
          ? Math.max(1, Math.floor(parsed.maxPerReply))
          : defaults.maxPerReply;
      const maxTotalBytes =
        typeof parsed.maxTotalBytes === "number" && Number.isFinite(parsed.maxTotalBytes)
          ? Math.max(1, Math.floor(parsed.maxTotalBytes))
          : defaults.maxTotalBytes;
      return { maxPerReply, maxTotalBytes };
    } catch {
      return defaults;
    }
  }

  #imageRowToApi(row: {
    id: string;
    mime_type: string;
    width: number;
    height: number;
    caption: string | null;
    source_kind: string;
    source_label: string;
    created_at: number;
  }): ApiImage {
    return toApiImage({
      id: row.id,
      mimeType: (row.mime_type as ImageMimeType) ?? "image/png",
      width: row.width,
      height: row.height,
      caption: row.caption,
      source: row.source_kind === "connector" ? "connector" : "computer",
      sourceLabel: row.source_label,
      createdAt: row.created_at,
    });
  }

  #imagesForMessage(messageId: string): ApiImage[] {
    return this.ctx.storage.sql
      .exec<ImageRow>(
        `SELECT id, mime_type, width, height, caption, source_kind, source_label, created_at
         FROM bot_images WHERE message_id = ? ORDER BY created_at ASC, rowid ASC`,
        messageId,
      )
      .toArray()
      .map((row) => this.#imageRowToApi(row));
  }

  #claimRunImages(runId: string, messageId: string): ApiImage[] {
    this.ctx.storage.sql.exec(
      "UPDATE bot_images SET message_id = ? WHERE run_id = ? AND message_id IS NULL",
      messageId,
      runId,
    );
    return this.#imagesForMessage(messageId);
  }

  #deleteRunImages(runId: string): void {
    this.ctx.storage.sql.exec(
      "DELETE FROM bot_images WHERE run_id = ? AND message_id IS NULL",
      runId,
    );
  }

  #freeImageSpace(incomingBytes: number, maxTotalBytes: number): void {
    const rows = this.ctx.storage.sql
      .exec<{ id: string; byte_length: number }>(
        "SELECT id, byte_length FROM bot_images ORDER BY created_at ASC, rowid ASC",
      )
      .toArray();
    let total = rows.reduce((sum, row) => sum + Math.max(0, row.byte_length), 0);
    for (const row of rows) {
      if (total + incomingBytes <= maxTotalBytes) break;
      // Keep the small metadata row so history still shows the image and the
      // chat can say it is no longer available. Only the bytes go.
      this.ctx.storage.sql.exec(
        "UPDATE bot_images SET data = NULL, byte_length = 0 WHERE id = ?",
        row.id,
      );
      total -= Math.max(0, row.byte_length);
    }
  }

  #normalizeCaption(value: string | undefined): string | undefined {
    if (!value) return undefined;
    const caption = value
      .replace(/[\u0000-\u001f\u007f]/g, " ")
      .replace(/\s+/g, " ")
      .trim()
      .slice(0, 200)
      .trim();
    return caption || undefined;
  }

  async #showImageFromTool(input: {
    callId: string;
    runId: string;
    sessionId: string;
    imageId: string;
    caption?: string;
  }): Promise<{ ok: boolean; text: string; image?: ApiImage }> {
    const run = this.#runRow(input.runId);
    if (!run) return { ok: false, text: "No active run." };
    if (run.status === "stopping") {
      return { ok: false, text: "Run was stopped; the image was not shown." };
    }
    const existing = this.ctx.storage.sql
      .exec<ImageRow>(
        "SELECT * FROM bot_images WHERE run_id = ? AND call_id = ? LIMIT 1",
        input.runId,
        input.callId,
      )
      .toArray()[0];
    if (existing) {
      return {
        ok: true,
        text: `Image ${existing.id} is already in this reply.`,
        image: this.#imageRowToApi(existing),
      };
    }
    const cached = this.#runImages.get(input.runId, input.imageId);
    if (!cached) {
      return {
        ok: false,
        text: `Image '${input.imageId}' is no longer available in this run (the bot restarted or the image was evicted). Take a new screenshot and call show_image with its new id.`,
      };
    }
    // The same image can only appear once in a reply, whatever call id the
    // model retries with. Check before evicting anything for space.
    const alreadyShown = this.ctx.storage.sql
      .exec<ImageRow>(
        "SELECT * FROM bot_images WHERE run_id = ? AND id = ? LIMIT 1",
        input.runId,
        input.imageId,
      )
      .toArray()[0];
    if (alreadyShown) {
      return {
        ok: true,
        text: `Image ${alreadyShown.id} is already in this reply.`,
        image: this.#imageRowToApi(alreadyShown),
      };
    }
    const decoded = decodeImageBase64(cached.data);
    if (!decoded.ok) {
      return { ok: false, text: `Image '${input.imageId}' cannot be shown: ${decoded.error}` };
    }
    const policy = this.#imagePolicy();
    const count =
      this.ctx.storage.sql
        .exec<{ count: number }>(
          "SELECT COUNT(*) AS count FROM bot_images WHERE run_id = ?",
          input.runId,
        )
        .toArray()[0]?.count ?? 0;
    if (count >= policy.maxPerReply) {
      return {
        ok: false,
        text: `At most ${policy.maxPerReply} images can be shown in one reply.`,
      };
    }
    const caption = this.#normalizeCaption(input.caption);
    const createdAt = this.#now();
    try {
      this.ctx.storage.transactionSync(() => {
        this.#freeImageSpace(decoded.bytes.length, policy.maxTotalBytes);
        this.ctx.storage.sql.exec(
          `INSERT INTO bot_images
             (id, session_id, run_id, message_id, call_id, mime_type, width, height,
              byte_length, caption, source_kind, source_label, data, created_at)
           VALUES (?, ?, ?, NULL, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          cached.id,
          run.session_id,
          run.id,
          input.callId,
          decoded.mimeType,
          decoded.width,
          decoded.height,
          decoded.bytes.length,
          caption ?? null,
          cached.source,
          cached.sourceLabel,
          decoded.bytes,
          createdAt,
        );
      });
    } catch {
      const duplicate = this.ctx.storage.sql
        .exec<ImageRow>(
          "SELECT * FROM bot_images WHERE run_id = ? AND call_id = ? LIMIT 1",
          input.runId,
          input.callId,
        )
        .toArray()[0];
      if (duplicate) {
        return {
          ok: true,
          text: `Image ${duplicate.id} is already in this reply.`,
          image: this.#imageRowToApi(duplicate),
        };
      }
      return {
        ok: false,
        text: "The image could not be stored.",
      };
    }
    const image = this.#imageRowToApi({
      id: cached.id,
      mime_type: decoded.mimeType,
      width: decoded.width,
      height: decoded.height,
      caption: caption ?? null,
      source_kind: cached.source,
      source_label: cached.sourceLabel,
      created_at: createdAt,
    });
    this.#appendEvent("run.image", {
      sessionId: run.session_id,
      runId: run.id,
      image,
    });
    return {
      ok: true,
      text: `Image ${image.id} will appear in this reply${caption ? ` with the caption "${caption}"` : ""}.`,
      image,
    };
  }

  async getShownImage(botId: string, imageId: string): Promise<StoredShownImage | null> {
    void botId;
    await this.#ensureReady();
    const row = this.ctx.storage.sql
      .exec<ImageRow>("SELECT * FROM bot_images WHERE id = ? LIMIT 1", imageId)
      .toArray()[0];
    if (!row || !row.data) return null;
    const raw: unknown = row.data;
    const view = raw instanceof Uint8Array ? raw : new Uint8Array(raw as ArrayBuffer);
    const copy = new Uint8Array(view.byteLength);
    copy.set(view);
    const bytes = copy.buffer as ArrayBuffer;
    return {
      id: row.id,
      mimeType: row.mime_type as ImageMimeType,
      width: row.width,
      height: row.height,
      ...(row.caption ? { caption: row.caption } : {}),
      source: row.source_kind === "connector" ? "connector" : "computer",
      sourceLabel: row.source_label,
      createdAt: row.created_at,
      bytes,
    };
  }

  async getArtifact(botId: string, artifactId: string): Promise<StoredArtifact | null> {
    void botId;
    await this.#ensureReady();
    return readArtifact(this.ctx.storage.sql, artifactId);
  }

  async deleteAllImages(botId: string): Promise<void> {
    void botId;
    await this.#ensureReady();
    this.ctx.storage.sql.exec("DELETE FROM bot_images");
  }

  async setImageLimitsForTests(
    input: { maxPerReply?: number; maxTotalBytes?: number } | null,
  ): Promise<void> {
    if (input === null) this.#deleteKv("image_limits_json");
    else this.#setKv("image_limits_json", JSON.stringify(input));
  }

  async setModelImageSupportForTests(value: boolean | null): Promise<void> {
    if (value === null) this.#deleteKv("test_supports_images");
    else this.#setKv("test_supports_images", value ? "1" : "0");
  }

  async registerRunImageForTests(input: RegisterRunImageInput): Promise<RegisterRunImageResult> {
    return this.#runImages.add(input);
  }

  async showImageForTests(input: {
    callId: string;
    runId: string;
    sessionId: string;
    imageId: string;
    caption?: string;
  }): Promise<{ ok: boolean; text: string; image?: ApiImage }> {
    return this.#showImageFromTool(input);
  }

  // -------------------------------------------------------------------------
  // Routine tools, events & outcome reporting
  // -------------------------------------------------------------------------

  #routineErrorText(error: unknown): string {
    const raw = error as { message?: unknown } | null;
    if (raw && typeof raw.message === "string" && raw.message.length > 0) {
      return raw.message;
    }
    return "The routine could not be changed.";
  }

  #emitRoutineChangedEvent(
    action: "created" | "updated" | "paused" | "resumed" | "deleted",
    routine: RoutineRecord | null,
    routineId?: string,
  ): void {
    const id = routineId ?? routine?.id;
    if (!id) return;
    this.#appendEvent("routine.changed", {
      action,
      routineId: id,
      routine: routine ? toApiRoutine(routine) : null,
    });
  }

  async recordRoutineEvent(input: Record<string, unknown>): Promise<void> {
    await this.#ensureReady();
    if (input.type === "routine.fired") {
      this.#appendEvent("routine.fired", {
        routineId: String(input.routineId ?? ""),
        sessionId: typeof input.sessionId === "string" ? input.sessionId : null,
        scheduledFor: Number(input.scheduledFor ?? 0),
        status:
          input.status === "started" ||
          input.status === "finished" ||
          input.status === "failed" ||
          input.status === "skipped" ||
          input.status === "skipped_machine_offline"
            ? input.status
            : "started",
        ...(typeof input.runId === "string" ? { runId: input.runId } : {}),
        ...(typeof input.reason === "string" ? { reason: input.reason } : {}),
      });
      return;
    }
    if (input.type === "routine.changed") {
      const action = input.action;
      if (
        action !== "created" &&
        action !== "updated" &&
        action !== "paused" &&
        action !== "resumed" &&
        action !== "deleted"
      ) {
        return;
      }
      this.#appendEvent("routine.changed", {
        action,
        routineId: String(input.routineId ?? ""),
        routine: input.routine ?? null,
      });
    }
  }

  async #createRoutineFromTool(input: {
    callId: string;
    runId: string;
    sessionId: string;
    name: string;
    prompt: string;
    schedule: unknown;
    timeZone?: string;
    ownerTimeZone: string;
  }): Promise<MemoryToolOutcome> {
    const timeZone = input.timeZone ?? input.ownerTimeZone;
    try {
      const applied = await this.#hub().tryApplyRoutineCreate({
        callId: input.callId,
        runId: input.runId,
        botId: this.botId,
        sessionId: input.sessionId,
        name: input.name,
        prompt: input.prompt,
        schedule: input.schedule,
        timeZone,
      });
      if (!applied.ok) return { ok: false, text: applied.error };
      const result = applied.result;
      if (!result.replayed) {
        this.#emitRoutineChangedEvent("created", result.routine, result.routineId);
      }
      return { ok: true, text: result.outcomeText };
    } catch (error) {
      return { ok: false, text: this.#routineErrorText(error) };
    }
  }

  async #listRoutinesFromTool(input: {
    callId: string;
    runId: string;
    sessionId: string;
    ownerTimeZone: string;
  }): Promise<MemoryToolOutcome> {
    void input;
    try {
      const routines = await this.#hub().listRoutines(this.botId);
      if (routines.length === 0) {
        return { ok: true, text: "No routines for this bot." };
      }
      return {
        ok: true,
        text: routines.map((routine) => routineToolText(routine)).join("\n"),
      };
    } catch (error) {
      return { ok: false, text: this.#routineErrorText(error) };
    }
  }

  async #updateRoutineFromTool(input: {
    callId: string;
    runId: string;
    sessionId: string;
    id: string;
    name?: string;
    prompt?: string;
    schedule?: unknown;
    timeZone?: string;
    enabled?: boolean;
    ownerTimeZone: string;
  }): Promise<MemoryToolOutcome> {
    try {
      const applied = await this.#hub().tryApplyRoutineUpdate({
        callId: input.callId,
        runId: input.runId,
        botId: this.botId,
        sessionId: input.sessionId,
        id: input.id,
        ...(input.name !== undefined ? { name: input.name } : {}),
        ...(input.prompt !== undefined ? { prompt: input.prompt } : {}),
        ...(input.schedule !== undefined ? { schedule: input.schedule } : {}),
        ...(input.timeZone !== undefined ? { timeZone: input.timeZone } : {}),
        ...(input.enabled !== undefined ? { enabled: input.enabled } : {}),
      });
      if (!applied.ok) return { ok: false, text: applied.error };
      const result = applied.result;
      if (!result.replayed) {
        const action =
          input.enabled === false ? "paused" : input.enabled === true ? "resumed" : "updated";
        this.#emitRoutineChangedEvent(action, result.routine, result.routineId);
      }
      return { ok: true, text: result.outcomeText };
    } catch (error) {
      return { ok: false, text: this.#routineErrorText(error) };
    }
  }

  async #deleteRoutineFromTool(input: {
    callId: string;
    runId: string;
    sessionId: string;
    id: string;
  }): Promise<MemoryToolOutcome> {
    try {
      const applied = await this.#hub().tryApplyRoutineDelete({
        callId: input.callId,
        runId: input.runId,
        botId: this.botId,
        sessionId: input.sessionId,
        id: input.id,
      });
      if (!applied.ok) return { ok: false, text: applied.error };
      const result = applied.result;
      if (!result.replayed) {
        this.#emitRoutineChangedEvent("deleted", null, result.routineId);
      }
      return { ok: true, text: result.outcomeText };
    } catch (error) {
      return { ok: false, text: this.#routineErrorText(error) };
    }
  }

  #routineSkippedMachines(runId: string): string[] {
    const rows = this.ctx.storage.sql
      .exec<{ machine_name: string | null }>(
        "SELECT machine_name FROM bot_tool_calls WHERE run_id = ? AND status = 'skipped_machine_offline' ORDER BY id ASC",
        runId,
      )
      .toArray();
    const names: string[] = [];
    for (const row of rows) {
      const name = (row.machine_name ?? "").trim();
      if (name && !names.includes(name)) names.push(name);
    }
    return names;
  }

  async #reportRoutineOutcome(
    run: RunRow,
    status: "finished" | "failed" | "skipped" | "skipped_machine_offline",
    reason: string | null,
  ): Promise<void> {
    if (!run.routine_id || !run.routine_occurrence_key) return;
    try {
      const routine = await this.#hub().recordRoutineOutcome({
        occurrenceKey: run.routine_occurrence_key,
        routineId: run.routine_id,
        runId: run.id,
        status,
        reason,
      });
      if (routine) this.#emitRoutineChangedEvent("updated", routine);
    } catch {
      // The run finished even if the Hub could not record the routine outcome.
    }
  }

  // -------------------------------------------------------------------------
  // Model connection & pre-turn check
  // -------------------------------------------------------------------------

  #modelEnv(): ModelEnv {
    return {
      AI: this.env.AI,
      CUSTOM_API_KEY: this.env.CUSTOM_API_KEY,
      CONNECTOR_MASTER_KEY: this.env.CONNECTOR_MASTER_KEY,
      AI_GATEWAY_ID: this.env.AI_GATEWAY_ID,
    };
  }

  async #checkAndConfigure(
    bot: BotRecord,
    options: { modelId?: string | null; skipProbe?: boolean } = {},
  ): Promise<
    | {
        ok: true;
        checked: CheckedConnection;
        modelRef: ModelRef;
        connectionId: string;
        connectionKind: ApiConnectionKind;
        modelId: string;
      }
    | { ok: false; blocked: ApiBlocked }
  > {
    const hub = this.#hub();
    const connectionId = bot.modelConnectionId;
    const record: ModelConnectionRecord | null = connectionId
      ? await hub.getModelConnection(connectionId)
      : null;
    const secret = connectionId ? await hub.getModelConnectionSecret(connectionId) : null;
    const testMode = this.#getKv("test_mode") === "1";
    const checked = await checkConnection(record, this.#modelEnv(), secret, {
      modelId: options.modelId ?? bot.modelId,
      skipProbe: options.skipProbe,
      testMode,
      testModels: this.#models,
      testModel: { provider: "tinybot-fake", id: "tinybot-fake" },
      store: hub,
    });
    if (!checked.ok) {
      return checked;
    }
    await persistCheckedChatGptRefresh(hub, this.#modelEnv(), checked.connection);
    const runtime = createModelRuntime(checked.connection, this.#modelEnv(), {
      modelId: options.modelId ?? bot.modelId,
      testMode,
      testModels: this.#models,
      testModel: { provider: "tinybot-fake", id: "tinybot-fake" },
      store: hub,
      onProviderError: (event) => this.#recordProviderError(bot.id, event),
    });
    // Set the provider by id without clearing others: a concurrent chat run
    // may still be resolving its own provider from the shared catalog.
    const provider = testMode ? this.#faux.provider : runtime.models.getProviders()[0];
    if (provider) this.#models.setProvider(provider);
    return {
      ok: true,
      checked: checked.connection,
      modelRef: runtime.model,
      connectionId: connectionId ?? "",
      connectionKind: runtime.kind,
      modelId: runtime.modelId,
    };
  }

  #modelSupportsImages(provider: string, id: string): boolean {
    const override = this.#getKv("test_supports_images");
    if (override === "0") return false;
    if (override === "1") return true;
    const model = this.#models.getModel(provider, id);
    return model ? model.input.includes("image") : false;
  }

  #modelSupportsImagesForId(id: string): boolean {
    const override = this.#getKv("test_supports_images");
    if (override === "0") return false;
    if (override === "1") return true;
    const model = this.#models.getModels().find((entry) => entry.id === id);
    return model ? model.input.includes("image") : false;
  }

  /**
   * Fingerprint of the current configuration boundary, plus the live machine
   * ids when they could be read. The two reads fail independently: a connector
   * read error must not hide a newly allowed machine, or the stale frozen
   * prefix would keep answering "Access denied" for it.
   */
  async #computeLiveBoundaryFingerprint(bot: BotRecord): Promise<{
    fingerprint: string | null;
    machineIds: string[] | null;
  }> {
    const hub = this.#hub();
    const [machinesResult, connectorsResult] = await Promise.allSettled([
      hub.listMachinesForBot(bot.id),
      hub.listConnectorToolsForBot(bot.id) as Promise<ConnectorToolsForBot[]>,
    ]);
    const machines = machinesResult.status === "fulfilled" ? machinesResult.value : null;
    const connectorTools =
      connectorsResult.status === "fulfilled" ? connectorsResult.value : null;
    const machineIds = machines ? machines.map((machine) => machine.id).sort() : null;
    if (!machines || !connectorTools) return { fingerprint: null, machineIds };
    try {
      return {
        fingerprint: computeBoundaryFingerprint({
          bot: {
            name: bot.name,
            personality: bot.personality,
            soul: bot.soul,
            autoMemory: bot.autoMemory,
            computerMode: bot.computerMode,
            pinnedMachineId: bot.pinnedMachineId,
          },
          machines: machines.map((machine) => ({
            id: machine.id,
            name: machine.name,
            platform: machine.platform,
            toolsHash: machine.toolsHash,
            capabilities: machine.capabilities,
          })),
          connectors: connectorTools.map((connector) => ({
            connectorId: connector.connectorId,
            connectorName: connector.connectorName,
            tools: connector.tools.map((tool) => ({
              name: tool.name,
              description: tool.description,
              inputSchema: tool.inputSchema,
              readonly: tool.readonly,
              policy: tool.policy,
            })),
          })),
        }),
        machineIds,
      };
    } catch {
      return { fingerprint: null, machineIds };
    }
  }

  async #listActiveMemoriesForBot(botId: string): Promise<ApiMemory[]> {
    const hub = this.#hub();
    const [global, botMemories] = await Promise.all([
      hub.listMemories({ scope: "global" }),
      hub.listMemories({ scope: "bot", botId }),
    ]);
    return [...global, ...botMemories].map(toApiMemory);
  }

  async #configureSession(
    piSession: PiSession,
    bot: BotRecord,
    modelRef: ModelRef,
    timeZone: string,
    userText: string,
    runId: string,
    sessionId: string,
    origin: Origin = "chat",
    routineName?: string,
  ): Promise<{ modelToolNames: string[]; contextNote: string | null }> {
    const hub = this.#hub();
    const now = new Date();
    const supportsImages = this.#modelSupportsImages(modelRef.provider, modelRef.id);
    const reservedToolNames = this.#registry
      .snapshot()
      .tools()
      .filter(
        (entry) =>
          !isBrokerExtensionName(entry.extension.name) &&
          !isConnectorExtensionName(entry.extension.name),
      )
      .map((entry) => entry.tool.name)
      .sort();
    let prefix = this.#readPrefix(sessionId);
    const carriedClearedIds = prefix ? [...prefix.clearedToolResultIds] : [];
    let contextNote: string | null = null;
    let memoryUpdateNote = "";

    // Deliberate config/capability boundaries rebuild this conversation's
    // prefix. Normal turns (date, online/lastSeen, notes, memory recalls) stay
    // completely frozen.
    const liveBoundary = await this.#computeLiveBoundaryFingerprint(bot);
    const boundaryFingerprint = liveBoundary.fingerprint;
    if (prefix && prefix.memoryEnabled !== bot.autoMemory) {
      prefix = null;
    }
    if (prefix && prefix.broker.noComputer !== (bot.computerMode === "none")) {
      prefix = null;
    }

    // Stale-memory detection runs before boundary invalidation: a same-turn
    // boundary refresh must still report forgotten/updated notes instead of
    // silently dropping them with the old prefix.
    let staleMemoryKeys: string[] = [];
    let staleActiveMemories: ApiMemory[] = [];
    if (prefix && prefix.injectedMemoryKeys.length > 0) {
      try {
        const activeMemories = await this.#listActiveMemoriesForBot(bot.id);
        const staleKeys = staleInjectedMemoryKeys(
          prefix.injectedMemoryKeys,
          activeMemories,
        );
        if (staleKeys.length > 0) {
          staleMemoryKeys = staleKeys;
          staleActiveMemories = activeMemories;
          memoryUpdateNote = formatMemoryUpdateContext(staleKeys, activeMemories);
        }
      } catch {
        // Keep the frozen prefix if memory state cannot be checked right now.
      }
    }

    if (
      prefix &&
      boundaryFingerprint !== null &&
      prefix.boundaryFingerprint !== boundaryFingerprint
    ) {
      prefix = null;
    }
    // Fingerprinting can fail transiently (a connector/hub read error). When
    // the machine list is still readable and a newly allowed machine is absent
    // from the frozen prefix, refresh now rather than answering "Access
    // denied" for its tool calls.
    if (
      prefix &&
      boundaryFingerprint === null &&
      frozenPrefixMissesMachines(
        prefix.broker.machines.map((machine) => machine.id),
        liveBoundary.machineIds,
      )
    ) {
      prefix = null;
    }
    if (staleMemoryKeys.length > 0) {
      prefix = null;
    }

    if (prefix) {
      const setup = await this.#broker.prepareRunInput({
        runId,
        sessionId,
        pinnedMachineId: prefix.broker.pinnedMachineId,
        noComputer: bot.computerMode === "none",
        reservedToolNames,
        supportsImages,
        now,
        frozen: prefix.broker,
      });
      if (setup.staleMachineIds.length > 0) {
        // The broker saw a newly allowed machine that the frozen snapshot
        // cannot target (fingerprinting failed above): rebuild instead of
        // denying access to that machine for the rest of the conversation.
        prefix = null;
      } else {
        this.#registry.install(setup.extension);
        const connectorSetup = await this.#connectors.prepareRunInput({
          runId,
          sessionId,
          reservedToolNames: [...reservedToolNames, ...setup.modelToolNames],
          supportsImages,
          now,
          frozen: prefix.connectors,
        });
        this.#registry.install(connectorSetup.extension);

        const newMemories: ApiMemory[] = [];
        if (bot.autoMemory && prefix.memoryEnabled) {
          const selected = await hub.selectPromptMemories({
            botId: bot.id,
            query: userText,
          });
          const injected = new Set(prefix.injectedMemoryKeys);
          for (const record of selected) {
            const memory = toApiMemory(record);
            const key = memorySnapshotKey(memory);
            if (injected.has(key)) continue;
            injected.add(key);
            prefix.injectedMemoryKeys.push(key);
            newMemories.push(memory);
          }
        }
        const baseLines = [
          currentDateLine(now, timeZone),
          ...setup.volatilePrompt.split("\n"),
          ...(routineContextLine(origin, routineName)
            ? [routineContextLine(origin, routineName)]
            : []),
        ];
        const baseBody = baseLines.join("\n");
        const baseChanged = baseBody !== prefix.lastBaseNote;
        if (baseChanged || newMemories.length > 0) {
          contextNote = composeRuntimeContextNote(
            baseChanged ? baseBody : null,
            newMemories,
          );
          if (baseChanged) prefix.lastBaseNote = baseBody;
          if (contextNote) prefix.lastContextNote = contextNote;
          this.#writePrefix(sessionId, prefix);
        }
      }
    }

    if (!prefix) {
      const setup = await this.#broker.prepareRunInput({
        runId,
        sessionId,
        pinnedMachineId: bot.pinnedMachineId,
        noComputer: bot.computerMode === "none",
        reservedToolNames,
        supportsImages,
        now,
      });
      this.#registry.install(setup.extension);
      const connectorSetup = await this.#connectors.prepareRunInput({
        runId,
        sessionId,
        reservedToolNames: [...reservedToolNames, ...setup.modelToolNames],
        supportsImages,
        now,
      });
      this.#registry.install(connectorSetup.extension);

      let memories: ApiMemory[] = [];
      if (bot.autoMemory) {
        const selected = await hub.selectPromptMemories({ botId: bot.id, query: userText });
        memories = selected.map(toApiMemory);
        // A same-turn rebuild must not drop an updated note just because the
        // memory query did not select it again: its current text goes into the
        // new snapshot (the update note then points above for the fresh text).
        for (const key of staleMemoryKeys) {
          const id = memoryIdFromSnapshotKey(key);
          const updated = staleActiveMemories.find((memory) => memory.id === id);
          if (updated && !memories.some((memory) => memory.id === id)) {
            memories.push(updated);
          }
        }
      }
      const initialMemoryKeys = memories.map(memorySnapshotKey);
      const instructions = buildStaticConversationPrompt({
        machines: setup.frozen.machines,
        pinnedMachineId: setup.frozen.pinnedMachineId,
        noComputer: setup.frozen.noComputer,
        botName: bot.name,
        botPersonality: bot.personality,
        botSoul: bot.soul,
        memoryEnabled: bot.autoMemory,
        memories,
        computerPrompt: [setup.promptText, connectorSetup.promptText]
          .filter(Boolean)
          .join("\n"),
      });
      const allowedBotNames = new Set<string>(
        this.#tools.names.filter(
          (name) => bot.autoMemory || !LEARNING_TOOL_NAMES.includes(name),
        ),
      );
      const machineAndConnectorNames = new Set([
        ...setup.modelToolNames,
        ...connectorSetup.modelToolNames,
      ]);
      const toolOrder = Array.from(
        new Set(
          this.#registry
            .snapshot()
            .tools()
            .map((entry) => entry.tool.name)
            .filter(
              (name) => allowedBotNames.has(name) || machineAndConnectorNames.has(name),
            ),
        ),
      ).sort();
      const baseLines = [
        currentDateLine(now, timeZone),
        ...setup.volatilePrompt.split("\n"),
        ...(routineContextLine(origin, routineName)
          ? [routineContextLine(origin, routineName)]
          : []),
      ];
      const baseBody = baseLines.join("\n");
      const baseNote = composeRuntimeContextNote(baseBody, []);
      contextNote = [baseNote, memoryUpdateNote].filter(Boolean).join("\n\n") || null;
      prefix = {
        version: CONVERSATION_PREFIX_VERSION,
        instructions,
        broker: setup.frozen,
        connectors: connectorSetup.frozen,
        toolOrder,
        soulHash: soulHash(bot.soul),
        memoryEnabled: bot.autoMemory,
        boundaryFingerprint:
          boundaryFingerprint ??
          computeBoundaryFingerprint({
            bot: {
              name: bot.name,
              personality: bot.personality,
              soul: bot.soul,
              autoMemory: bot.autoMemory,
              computerMode: bot.computerMode,
              pinnedMachineId: bot.pinnedMachineId,
            },
            machines: [],
            connectors: [],
          }),
        initialMemoryKeys,
        injectedMemoryKeys: [...initialMemoryKeys],
        lastBaseNote: baseBody,
        lastContextNote: contextNote,
        clearedToolResultIds: carriedClearedIds,
      };
      this.#writePrefix(sessionId, prefix);
    } else {
      const setup = await this.#broker.prepareRunInput({
        runId,
        sessionId,
        pinnedMachineId: prefix.broker.pinnedMachineId,
        noComputer: bot.computerMode === "none",
        reservedToolNames,
        supportsImages,
        now,
        frozen: prefix.broker,
      });
      this.#registry.install(setup.extension);
      const connectorSetup = await this.#connectors.prepareRunInput({
        runId,
        sessionId,
        reservedToolNames: [...reservedToolNames, ...setup.modelToolNames],
        supportsImages,
        now,
        frozen: prefix.connectors,
      });
      this.#registry.install(connectorSetup.extension);

      const newMemories: ApiMemory[] = [];
      if (bot.autoMemory && prefix.memoryEnabled) {
        const selected = await hub.selectPromptMemories({ botId: bot.id, query: userText });
        const injected = new Set(prefix.injectedMemoryKeys);
        for (const record of selected) {
          const memory = toApiMemory(record);
          const key = memorySnapshotKey(memory);
          if (injected.has(key)) continue;
          injected.add(key);
          prefix.injectedMemoryKeys.push(key);
          newMemories.push(memory);
        }
      }
      const baseLines = [
        currentDateLine(now, timeZone),
        ...setup.volatilePrompt.split("\n"),
        ...(routineContextLine(origin, routineName)
          ? [routineContextLine(origin, routineName)]
          : []),
      ];
      const baseBody = baseLines.join("\n");
      const baseChanged = baseBody !== prefix.lastBaseNote;
      if (baseChanged || newMemories.length > 0) {
        contextNote = composeRuntimeContextNote(
          baseChanged ? baseBody : null,
          newMemories,
        );
        if (baseChanged) prefix.lastBaseNote = baseBody;
        if (contextNote) prefix.lastContextNote = contextNote;
        this.#writePrefix(sessionId, prefix);
      }
    }

    await piSession.setModel(modelRef);
    const conversation = await this.pi.conversation(piSession.id);
    if (!conversation) {
      return { modelToolNames: [...prefix.toolOrder], contextNote };
    }
    const byName = new Map(
      this.#registry
        .snapshot()
        .tools()
        .map((entry) => [entry.tool.name, entry.tool] as const),
    );
    const modelTools = prefix.toolOrder
      .map((name) => byName.get(name))
      .filter((tool) => tool !== undefined);
    const maxTurns = bot.maxTurns ?? defaultMaxTurns(origin, bot);
    const selectedExtensions = [
      this.#tools.extension,
      this.#registry.snapshot().extension(brokerExtensionName(runId)),
      this.#registry.snapshot().extension(connectorExtensionName(runId)),
    ].filter((extension): extension is Extension => extension !== undefined);
    await conversation.configure(
      {
        model: { provider: modelRef.provider, modelId: modelRef.id },
        instructions: prefix.instructions,
        maxTurns,
        modelTools,
        // Select this run's own broker/connector extensions plus the shared
        // tools, so concurrent chats in other conversations never swap tools.
        extensions: selectedExtensions,
      },
      BACKGROUND_CONTEXT,
    );
    await this.#bindProviderSessionForRun(runId, piSession);
    return { modelToolNames: [...prefix.toolOrder], contextNote };
  }

  #addTestUsage(usage: ScriptedUsage): void {
    if (!usage) return;
    let current = { input: 0, output: 0, cacheRead: 0, costTotal: 0, providerCostTotal: 0 };
    const raw = this.#getKv("test_usage_totals");
    if (raw) {
      try {
        const parsed = JSON.parse(raw) as Record<string, unknown>;
        const num = (key: string): number =>
          typeof parsed[key] === "number" && Number.isFinite(parsed[key] as number)
            ? Math.max(0, parsed[key] as number)
            : 0;
        current = {
          input: num("input"),
          output: num("output"),
          cacheRead: num("cacheRead"),
          costTotal: num("costTotal"),
          providerCostTotal: num("providerCostTotal"),
        };
      } catch {
        // Start from zero on a corrupt test value.
      }
    }
    const cost = usage.costTotal ?? 0;
    current.input += usage.input ?? 0;
    current.output += usage.output ?? 0;
    current.cacheRead += usage.cacheRead ?? 0;
    current.costTotal += cost;
    if (usage.totalFromProvider) current.providerCostTotal += cost;
    this.#setKv("test_usage_totals", JSON.stringify(current));
  }

  async #sumUsage(conversationId?: string): Promise<UsageTotals> {
    const harness = await this.pi.pi();
    const totals: UsageTotals = {
      input: 0,
      output: 0,
      cacheRead: 0,
      costTotal: 0,
      providerCostTotal: 0,
    };
    const add = (raw: Record<string, unknown>): void => {
      if (typeof raw.input === "number") totals.input += raw.input;
      if (typeof raw.output === "number") totals.output += raw.output;
      if (typeof raw.cacheRead === "number") totals.cacheRead += raw.cacheRead;
      const cost = raw.cost as Record<string, unknown> | undefined;
      if (cost && typeof cost.total === "number" && Number.isFinite(cost.total)) {
        totals.costTotal += cost.total;
        if (cost.totalFromProvider === true) totals.providerCostTotal += cost.total;
      }
    };
    let states: Array<{ models: Record<string, unknown>; tools: Record<string, unknown> }> = [];
    if (conversationId !== undefined) {
      const numericId = Number(conversationId);
      if (Number.isSafeInteger(numericId) && numericId > 0) {
        const state = await harness.snapshot(
          UsageDoc,
          numericId as never,
          BACKGROUND_CONTEXT,
        );
        if (state) {
          states = [state as unknown as { models: Record<string, unknown>; tools: Record<string, unknown> }];
        }
      }
    } else {
      states = [
        (await harness.usage(BACKGROUND_CONTEXT)) as unknown as {
          models: Record<string, unknown>;
          tools: Record<string, unknown>;
        },
      ];
    }
    for (const state of states) {
      for (const usage of Object.values(state.models)) add(usage as Record<string, unknown>);
      for (const usage of Object.values(state.tools)) add(usage as Record<string, unknown>);
    }
    // Test-only scripted usage is stored in a staging key because the fake
    // provider's responses are not backed by a real conversation commit.
    const testRaw = this.#getKv("test_usage_totals");
    if (testRaw) {
      try {
        const parsed = JSON.parse(testRaw) as Record<string, unknown>;
        if (typeof parsed.input === "number") totals.input += parsed.input;
        if (typeof parsed.output === "number") totals.output += parsed.output;
        if (typeof parsed.cacheRead === "number") totals.cacheRead += parsed.cacheRead;
        if (typeof parsed.costTotal === "number") totals.costTotal += parsed.costTotal;
        if (typeof parsed.providerCostTotal === "number") {
          totals.providerCostTotal += parsed.providerCostTotal;
        }
      } catch {
        // Ignore a corrupt test value.
      }
    }
    return totals;
  }

  async #ensureRunToken(runId: string): Promise<string | null> {
    const existing = this.#runTokens.get(runId);
    if (existing) return existing;
    const run = this.#runRow(runId);
    if (!run) return null;
    try {
      const machines = await this.#hub().listMachinesForBot(run.bot_id);
      const bot = await this.#hub().getBot(run.bot_id);
      const prefix = this.#readPrefix(run.session_id);
      const allowedTools = prefix
        ? [...prefix.toolOrder]
        : [
            ...this.#tools.names.filter(
              (name) => bot?.autoMemory !== false || !LEARNING_TOOL_NAMES.includes(name),
            ),
            ...this.#broker.toolNamesForRun(run.id),
            ...this.#connectors.toolNamesForRun(run.id),
          ];
      const token = await this.#hub().issueRunToken({
        runId: run.id,
        botId: run.bot_id,
        sessionId: run.session_id,
        allowedMachineIds: machines.map((machine) => machine.id),
        allowedTools: [...new Set(allowedTools)],
      });
      this.#runTokens.set(runId, token);
      return token;
    } catch {
      return null;
    }
  }

  async #verifyRunToken(runId: string, toolName = "current_time"): Promise<boolean> {
    const hub = this.#hub();
    const check = async (token: string): Promise<boolean> => {
      try {
        await hub.verifyRunToken(token, {
          requiredBotId: this.botId,
          toolName,
        });
        return true;
      } catch {
        return false;
      }
    };
    const token = await this.#ensureRunToken(runId);
    if (!token) return false;
    if (await check(token)) return true;

    const run = this.#runRow(runId);
    if (!run || !isActiveRunStatus(run.status) || run.status === "stopping") {
      if (this.#runTokens.get(runId) === token) this.#runTokens.delete(runId);
      return false;
    }
    if (this.#runTokens.get(runId) === token) this.#runTokens.delete(runId);
    const fresh = await this.#ensureRunToken(runId);
    if (!fresh) return false;
    if (await check(fresh)) return true;
    if (this.#runTokens.get(runId) === fresh) this.#runTokens.delete(runId);
    return false;
  }

  async #captureUsage(
    run: RunRow,
    before: UsageTotals,
    finishedAt: number,
  ): Promise<void> {
    let after: UsageTotals;
    try {
      after = await this.#sumUsage(run.operation_id);
    } catch {
      after = before;
    }
    const inputTokens = Math.max(0, after.input - before.input);
    const outputTokens = Math.max(0, after.output - before.output);
    const cachedTokens = Math.max(0, after.cacheRead - before.cacheRead);
    const costDelta = Math.max(0, after.costTotal - before.costTotal);
    const providerDelta = Math.max(0, after.providerCostTotal - before.providerCostTotal);
    let reportedCostUsd: number | null = null;
    if (run.connection_kind === "custom_openai" || run.connection_kind === "chatgpt_legacy") {
      // These providers are configured with zero catalog cost, so a nonzero
      // usage cost can only come from the service's own reported charge.
      if (costDelta > 0) reportedCostUsd = costDelta;
    } else if (providerDelta > 0) {
      reportedCostUsd = providerDelta;
    }
    const snapshot: UsageRecordSnapshot = {
      inputTokens,
      outputTokens,
      cachedTokens,
      reportedCostUsd,
      finishedAt,
    };
    try {
      this.ctx.storage.sql.exec(
        "UPDATE bot_runs SET usage_record_json = ? WHERE id = ?",
        JSON.stringify(snapshot),
        run.id,
      );
    } catch {
      // Never fail the reply because usage snapshotting failed.
    }
    await this.#sendUsageRecord(run.id);
  }

  async #sendUsageRecord(runId: string): Promise<void> {
    try {
      const run = this.#runRow(runId);
      if (!run || run.usage_recorded === 1) return;
      const snapshot = parseUsageSnapshot(run.usage_record_json);
      if (!snapshot) return;
      const failRemaining = Number(this.#getKv("test_fail_usage_save") ?? "0");
      if (Number.isFinite(failRemaining) && failRemaining > 0) {
        this.#setKv("test_fail_usage_save", String(failRemaining - 1));
        return;
      }
      const day = new Date(snapshot.finishedAt).toISOString().slice(0, 10);
      await this.#hub().recordUsage({
        dayUtc: day,
        botId: run.bot_id,
        runId: run.id,
        connectionKind: run.connection_kind,
        modelId: run.model_id,
        inputTokens: snapshot.inputTokens,
        outputTokens: snapshot.outputTokens,
        cachedTokens: snapshot.cachedTokens,
        reportedCostUsd: snapshot.reportedCostUsd,
        estimatedCostUsd: snapshot.reportedCostUsd ?? 0,
        origin: run.origin === "routine" ? "routine" : "chat",
        createdAt: snapshot.finishedAt,
      });
      this.ctx.storage.sql.exec(
        "UPDATE bot_runs SET usage_recorded = 1 WHERE id = ?",
        run.id,
      );
    } catch {
      // Usage accounting must never fail a completed reply; the startup sweep
      // retries terminal runs with their saved usage snapshot after a restart.
    }
  }

  async #sweepUnrecordedUsage(): Promise<void> {
    try {
      const pending = this.ctx.storage.sql
        .exec<RunRow>(
          `SELECT * FROM bot_runs
           WHERE status IN ('done', 'failed', 'stopped', 'unanswered')
             AND usage_recorded = 0
             AND usage_record_json IS NOT NULL
           ORDER BY updated_at ASC
           LIMIT 20`,
        )
        .toArray();
      for (const run of pending) {
        await this.#sendUsageRecord(run.id);
      }
    } catch {
      // Never block startup on usage bookkeeping.
    }
  }

  // -------------------------------------------------------------------------
  // Send / stop / pause / resume
  // -------------------------------------------------------------------------

  /**
   * Admit at most one send at a time, so two concurrent requests cannot both
   * pass the one-active-task check before either writes its run row.
   */
  async #withSendLock<T>(fn: () => Promise<T>): Promise<T> {
    const previous = this.#sendLock;
    let release!: () => void;
    this.#sendLock = new Promise<void>((resolve) => {
      release = resolve;
    });
    await previous;
    try {
      return await fn();
    } finally {
      release();
    }
  }

  async sendMessage(input: {
    botId: string;
    sessionId: string;
    sessionTitle: string;
    text: string;
    clientId?: string;
    timeZone?: string;
  }): Promise<any> {
    return this.#withSendLock(() =>
      this.#sendMessage(input, { origin: "chat" }),
    );
  }

  /** Hub-facing entry point for a scheduled routine occurrence. */
  async startRoutineRun(input: RoutineStartInput): Promise<RoutineStartResult> {
    return this.#withSendLock(() => this.#startRoutineRunLocked(input));
  }

  /** Test-only hook to simulate a temporary start failure a few times. */
  async failNextRoutineStarts(count: number): Promise<void> {
    this.#setKv("test_routine_start_fail", String(Math.max(0, Math.floor(count))));
  }

  async failNextUsageSaves(count: number): Promise<void> {
    this.#setKv("test_fail_usage_save", String(Math.max(0, Math.floor(count))));
  }

  async failNextMessagesPages(count: number): Promise<void> {
    this.#setKv("test_fail_messages_page", String(Math.max(0, Math.floor(count))));
  }

  async #startRoutineRunLocked(
    input: RoutineStartInput,
  ): Promise<RoutineStartResult> {
    await this.#ensureReady();
    const failRemaining = Number(this.#getKv("test_routine_start_fail") ?? "0");
    if (Number.isFinite(failRemaining) && failRemaining > 0) {
      this.#setKv("test_routine_start_fail", String(failRemaining - 1));
      return { status: "temporary", reason: "temporary start failure" };
    }
    const existing = this.ctx.storage.sql
      .exec<{ run_id: string }>(
        "SELECT run_id FROM bot_routine_occurrences WHERE occurrence_key = ?",
        input.occurrenceKey,
      )
      .toArray()[0];
    if (existing) {
      const existingRun = this.#runRow(existing.run_id);
      if (existingRun) {
        return {
          status: "started",
          runId: existingRun.id,
          sessionId: existingRun.session_id,
        };
      }
      this.ctx.storage.sql.exec(
        "DELETE FROM bot_routine_occurrences WHERE occurrence_key = ?",
        input.occurrenceKey,
      );
    }
    // Scheduled routines keep their existing admission rule: wait until no
    // chat is running, so a routine never competes with the owner's live chat.
    // Chat messages themselves only contend within their own session.
    if (this.#activeRunRows().length > 0) {
      return { status: "busy" };
    }
    const result = await this.#sendMessage(
      {
        botId: input.botId,
        sessionId: input.sessionId,
        sessionTitle: input.sessionTitle,
        text: input.prompt,
        timeZone: input.timeZone,
      },
      {
        origin: "routine",
        routine: {
          id: input.routineId,
          name: input.routineName,
          occurrenceKey: input.occurrenceKey,
          scheduledFor: input.scheduledFor,
          promptAuthor: input.promptAuthor,
        },
      },
    );
    if (result.accepted) {
      return {
        status: "started",
        runId: result.run.id as string,
        sessionId: result.run.sessionId as string,
      };
    }
    if (result.blocked?.reason === "bot_busy") {
      return { status: "busy" };
    }
    if (result.temporary) {
      return {
        status: "temporary",
        reason:
          typeof result.blocked?.message === "string"
            ? result.blocked.message
            : "The run could not start.",
      };
    }
    return {
      status: "failed",
      reason:
        typeof result.blocked?.message === "string"
          ? result.blocked.message
          : "The run could not start.",
    };
  }

  async #sendMessage(
    input: {
      botId: string;
      sessionId: string;
      sessionTitle: string;
      text: string;
      clientId?: string;
      timeZone?: string;
    },
    meta: {
      origin: Origin;
      routine?: {
        id: string;
        name: string;
        occurrenceKey: string;
        scheduledFor: number;
        promptAuthor?: "bot" | "owner" | null | undefined;
      };
      /** Set when the text comes from tapping a button the bot wrote. */
      button?: { label: string };
      /** Set when the text summarises a submitted reply form. */
      form?: { title?: string | undefined; ref: ApiFormRef; ownWords: string[] };
      /** A turn the app starts after a secret was saved. The owner wrote nothing, so no message is stored. */
      continuation?: true;
      /** That turn delivers "try again" notes. */
      tryAgain?: true;
    } = { origin: "chat" },
  ): Promise<any> {
    await this.#ensureReady();
    const text = input.text.trim();
    if (!text) {
      return { accepted: false, blocked: blockedResult("invalid_request"), draft: input.text };
    }

    // Idempotent retry: the same client id returns the original accepted result.
    if (input.clientId) {
      const existing = this.ctx.storage.sql
        .exec<MessageRow>("SELECT * FROM bot_messages WHERE id = ?", input.clientId)
        .toArray()[0];
      if (existing) {
        if (existing.role !== "user" || !existing.run_id) {
          return { accepted: false, blocked: blockedResult("invalid_request"), draft: input.text };
        }
        const originalRun = this.#runRow(existing.run_id);
        if (originalRun) {
          return {
            accepted: true,
            message: this.#messageRow(existing),
            run: this.#runRecord(originalRun),
          };
        }
      }
    }

    const activeRow = this.#activeRunRowForSession(input.sessionId);
    if (activeRow) {
      return {
        accepted: false,
        blocked: blockedResult("bot_busy", this.#runRecord(activeRow)),
        draft: input.text,
      };
    }
    if (this.#activeRunRows().length >= this.#maxConcurrentRuns()) {
      return {
        accepted: false,
        blocked: blockedResult("too_many_runs"),
        draft: input.text,
      };
    }

    const hub = this.#hub();
    const bot = await hub.getBot(input.botId);
    if (!bot) {
      return { accepted: false, blocked: blockedResult("invalid_request"), draft: input.text };
    }
    const session = await hub.getSession(input.sessionId);
    if (!session || session.botId !== input.botId) {
      return { accepted: false, blocked: blockedResult("invalid_request"), draft: input.text };
    }

    if (!meta.tryAgain) await this.#dropRetriesThatRan(input.sessionId);

    const reportBlocked = (blocked: ReturnType<typeof blockedResult>) => {
      if (meta.tryAgain) {
        // The same note is tried again on every start; the owner hears of it once.
        const unreported = this.#pendingRetries(input.sessionId).filter((n) => n.blocked_at === null);
        if (unreported.length === 0) return;
        for (const note of unreported) {
          this.ctx.storage.sql.exec(
            "UPDATE bot_unknown_notes SET blocked_at = ? WHERE unknown_id = ?",
            this.#now(),
            note.unknown_id,
          );
        }
      }
      this.#appendEvent("run.blocked", { sessionId: input.sessionId, blocked });
    };

    const runId = `run_${crypto.randomUUID()}`;
    const admission = await hub
      .admitDailyUsage({ runId, botId: input.botId, now: this.#now() })
      .catch(() => null);
    if (admission?.hardStop && !admission.allowed) {
      const blocked = blockedResult("daily_limit");
      reportBlocked(blocked);
      return { accepted: false, blocked, draft: input.text };
    }

    let handedOff = false;
    try {
      const checked = await this.#checkAndConfigure(bot);
      if (!checked.ok) {
        reportBlocked(checked.blocked);
        return { accepted: false, blocked: checked.blocked, draft: input.text };
      }

      let sessionTitle = session.title;
      if (sessionTitle === "New chat" && !meta.continuation) {
        const title = text.replace(/\s+/g, " ").trim().slice(0, 60);
        if (title) {
          await hub.updateSessionTitle(input.sessionId, title);
          this.ctx.storage.sql.exec(
            "UPDATE bot_sessions SET title = ? WHERE hub_id = ?",
            title,
            input.sessionId,
          );
          sessionTitle = title;
        }
      }

      const timeZone = normalizedTimeZone(input.timeZone);
      const piSession = await this.#ensureSession(input.sessionId, sessionTitle);
      const machines = await hub.listMachinesForBot(input.botId);
      const configured = await this.#configureSession(
        piSession,
        bot,
        checked.modelRef,
        timeZone,
        text,
        runId,
        input.sessionId,
        meta.origin,
        meta.routine?.name,
      );
      if (meta.routine) {
        this.ctx.storage.sql.exec(
          `INSERT INTO bot_routine_occurrences
             (occurrence_key, routine_id, scheduled_for, run_id, created_at)
           VALUES (?, ?, ?, ?, ?)`,
          meta.routine.occurrenceKey,
          meta.routine.id,
          meta.routine.scheduledFor,
          runId,
          this.#now(),
        );
      }
      const userMessage = meta.continuation
        ? null
        : this.#insertMessage({
            id: input.clientId,
            sessionId: input.sessionId,
            role: "user",
            text,
            ...(meta.button ? { via: "button" as const } : {}),
            ...(meta.form
              ? { via: "form" as const, formRef: meta.form.ref, ownWords: meta.form.ownWords }
              : {}),
            // Any other routine prompt may hold words the bot copied from somewhere.
            ...(meta.routine?.promptAuthor === "owner" ? { ownWords: [text] } : {}),
            runId,
          });
      if (userMessage) {
        this.#appendEvent("session.message", { sessionId: input.sessionId, message: userMessage });
      }

      const usageBefore = await this.#sumUsage(piSession.id);
      const startedAt = this.#now();
      this.ctx.storage.sql.exec(
        `INSERT INTO bot_runs
           (id, bot_id, session_id, session_title, operation_id, status, paused,
            started_at, updated_at, usage_before_json, usage_per_conversation,
            connection_id, connection_kind, model_id, timezone, origin, routine_id,
            routine_occurrence_key, routine_scheduled_for, active_ms, clock_started_at,
            soul_hash)
         VALUES (?, ?, ?, ?, ?, 'running', 0, ?, ?, ?, 1, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?)`,
        runId,
        input.botId,
        input.sessionId,
        sessionTitle,
        piSession.id,
        startedAt,
        startedAt,
        JSON.stringify(usageBefore),
        checked.connectionId,
        checked.connectionKind,
        checked.modelId,
        timeZone,
        meta.origin,
        meta.routine?.id ?? null,
        meta.routine?.occurrenceKey ?? null,
        meta.routine?.scheduledFor ?? null,
        startedAt,
        this.#readPrefix(input.sessionId)?.soulHash ?? null,
      );
      const run = this.#runRow(runId)!;
      const modelToolNames = configured.modelToolNames;
      try {
        const token = await hub.issueRunToken({
          runId,
          botId: input.botId,
          sessionId: input.sessionId,
          allowedMachineIds: machines.map((machine) => machine.id),
          allowedTools: [...new Set(modelToolNames)],
        });
        this.#runTokens.set(runId, token);
      } catch {
        // A run may still chat; tools will fail closed without a token.
      }

      const usageSettings = await hub.getUsageSettings().catch(() => null);
      if (usageSettings) {
        this.#runCaps.set(
          run.id,
          this.#buildRunCaps(bot, usageSettings, meta.origin, checked.connectionKind),
        );
      }
      const runRecord = this.#runRecord(run);
      this.#appendEvent("run.started", { sessionId: input.sessionId, run: runRecord });
      this.#emitWork(runId);

      // Marked before the turn starts: a crash in between may lose a "try again",
      // which the owner can ask for in chat, but can never do the step twice.
      const unknownNotes = this.#pendingUnknownNotes(input.sessionId);
      this.#markUnknownNotes(unknownNotes, this.#now());
      try {
        const notes = this.#pendingSecretNotes(input.sessionId);
        const submitText = [
          meta.continuation ? null : text,
          meta.button ? formatButtonNote(meta.button.label) : null,
          meta.form ? formatFormNote(meta.form.title) : null,
          ...notes.map((note) => note.note),
          ...unknownNotes.map((note) => note.note),
          configured.contextNote,
        ]
          .filter(Boolean)
          .join("\n\n");
        await piSession.submit(submitText, { operationId: runId, whenBusy: "reject" });
        for (const note of notes) {
          this.ctx.storage.sql.exec(
            "UPDATE bot_secret_notes SET delivered_at = ? WHERE request_id = ?",
            this.#now(),
            note.request_id,
          );
        }
      } catch {
        this.#markUnknownNotes(unknownNotes, null);
        const reason = "The run could not start.";
        const finishedAt = this.#now();
        this.#markRunFailed(runId, finishedAt);
        this.#setRunOutcome(runId, { status: "failed", text: reason });
        this.#runTokens.delete(runId);
        this.#runCaps.delete(runId);
        await this.#broker.endRun(runId, input.sessionId).catch(() => undefined);
        this.#connectors.endRun(runId);
        this.#uninstallRunExtensions(runId);
        this.#runImages.clearRun(runId);
        this.#runArtifacts.clearRun(runId);
        this.#appendEvent("run.finished", {
          sessionId: input.sessionId,
          runId,
          status: "failed",
          text: reason,
        });
        this.#finishWork(runId, reason);
        const failedRun = this.#runRow(runId);
        if (failedRun) {
          await this.#captureUsage(
            failedRun,
            parseUsageTotals(failedRun.usage_before_json),
            finishedAt,
          );
        }
        if (meta.routine) {
          this.ctx.storage.sql.exec(
            "DELETE FROM bot_routine_occurrences WHERE occurrence_key = ?",
            meta.routine.occurrenceKey,
          );
        }
        return {
          accepted: false,
          blocked: blockedResult("invalid_request"),
          draft: input.text,
          ...(meta.routine ? { temporary: true } : {}),
        };
      }

      this.#trackRun(run, piSession);
      handedOff = true;
      return { accepted: true, message: userMessage, run: runRecord };
    } catch (error) {
      // A failure while configuring the run must not leak this run's Pi
      // extensions or prepared broker/connector state.
      this.#uninstallRunExtensions(runId);
      await this.#broker.endRun(runId, input.sessionId).catch(() => undefined);
      this.#connectors.endRun(runId);
      if (meta.routine) {
        this.ctx.storage.sql.exec(
          "DELETE FROM bot_routine_occurrences WHERE occurrence_key = ?",
          meta.routine.occurrenceKey,
        );
      }
      throw error;
    } finally {
      if (!handedOff) {
        // If no run row was created the reservation was only an admission
        // hold; release it here. A created run row owns settlement through
        // recordUsage (or keeps the hold while its usage save is retried).
        const row = this.#runRow(runId);
        if (!row) await hub.releaseUsageReservation(runId).catch(() => undefined);
      }
    }
  }

  #forgetRunCaches(runId: string): void {
    const ceilingTimer = this.#ceilingTimers.get(runId);
    if (ceilingTimer !== undefined) {
      clearTimeout(ceilingTimer);
      this.#ceilingTimers.delete(runId);
    }
    this.#dropBuffered(runId);
    this.#runTimings.delete(runId);
    this.#runTokens.delete(runId);
    this.#runFailures.delete(runId);
    this.#providerErrors.delete(runId);
    const providerSessionId = this.#providerSessionByRun.get(runId);
    if (providerSessionId) this.#runByProviderSession.delete(providerSessionId);
    this.#providerSessionByRun.delete(runId);
    this.#runCaps.delete(runId);
    this.#ceilingReasons.delete(runId);
    this.#ceilingRerun.delete(runId);
    this.#loops.delete(runId);
  }

  #uninstallRunExtensions(runId: string): void {
    for (const name of [brokerExtensionName(runId), connectorExtensionName(runId)]) {
      this.#registry.uninstall({ name } as Extension);
    }
  }

  #markRunFailed(runId: string, at: number): void {
    this.ctx.storage.sql.exec(
      `UPDATE bot_runs SET status = 'failed', updated_at = ?, active_machine_id = NULL,
         active_machine_name = NULL, ${CLOSE_CLOCK} WHERE id = ?`,
      at,
      at,
      at,
      runId,
    );
  }

  #trackRun(run: RunRow, piSession: PiSession): void {
    if (this.#loops.has(run.id)) return;
    const loop = (async () => {
      let watch: Awaited<ReturnType<PiSession["watch"]>> | undefined;
      // After recovery, continue from the deltas already stored so a restart
      // does not repeat text that was streamed before eviction.
      let emitted = this.#storedStream("run.delta", run.id)?.text ?? "";
      let emittedSpec = this.#storedStream("run.spec", run.id);
      const timing: RunTiming = { outputChars: 0 };
      this.#runTimings.set(run.id, timing);
      const syncSpec = (next: StreamingSpec | null) => {
        this.#emitSpec(run.id, run.session_id, emittedSpec, next);
        emittedSpec = next;
      };
      try {
        watch = await piSession.watch({ min: 20, max: 50 }, BACKGROUND_CONTEXT);
        watch.start(async (call) => {
          if (call.kind !== "value") return;
          const current = this.#runRow(run.id);
          if (!current || current.status === "stopping") return;
          const live = call.value.docs["pi.live"];
          const failure = own(own(live ?? {}, "runFailure") ?? {}, "detail");
          if (typeof failure === "string" && failure.length > 0) {
            this.#runFailures.set(run.id, failure);
          }
          const generation = own(live ?? {}, "generation");
          const retryingNow =
            generation !== null &&
            typeof generation === "object" &&
            own(generation, "retry") !== undefined;
          if ((current.retrying === 1) !== retryingNow) {
            this.ctx.storage.sql.exec(
              "UPDATE bot_runs SET retrying = ?, updated_at = ? WHERE id = ?",
              retryingNow ? 1 : 0,
              this.#now(),
              run.id,
            );
            this.#appendEvent("run.retrying", {
              sessionId: run.session_id,
              runId: run.id,
              retrying: retryingNow,
            });
            if (retryingNow) {
              // The failed attempt's partial text is discarded; the next
              // attempt replaces the streamed answer from the start.
              emitted = "";
              this.#replaceRunDelta(run.id, run.session_id, "");
              syncSpec(null);
            }
          }
          this.#scheduleCeilingCheck(run.id);
          const completed = assistantTurnTexts(call.value.entries, run.started_at).join("\n\n");
          const combined = joinAssistantText(
            completed,
            retryingNow ? "" : liveAssistantText(live),
          );
          const spec = extractStreamingSpec(combined);
          const outputChars = liveOutputChars(live);
          if (outputChars !== timing.outputChars || (completed && !timing.firstOutputAt)) {
            const at = this.#now();
            timing.outputChars = outputChars;
            timing.firstOutputAt ??= at;
            timing.lastOutputAt = at;
          }
          if (spec) timing.specOpenedAt ??= this.#now();
          if (spec?.done) timing.specClosedAt ??= this.#now();
          const visible = visibleStreamText(combined);
          if (visible !== emitted) {
            if (visible.startsWith(emitted)) {
              const delta = visible.slice(emitted.length);
              emitted = visible;
              if (delta.length > 0) this.#queueDelta(run.id, run.session_id, delta);
            } else {
              emitted = visible;
              this.#replaceRunDelta(run.id, run.session_id, visible);
            }
          }
          syncSpec(spec);
        });
        const result = await piSession.wait(run.id);
        this.#flushDelta(run.id);
        await this.#checkRunCeiling(run.id, { abort: false }).catch(() => undefined);
        await this.#finalizeRun(run.id, result);
      } catch (error) {
        const message = error instanceof Error ? error.message : "run failed";
        this.#flushDelta(run.id);
        try {
          await this.#finalizeRun(run.id, { status: "unanswered", reason: message });
        } catch {
          const current = this.#runRow(run.id);
          if (current && !["done", "stopped", "failed"].includes(current.status)) {
            const reason = failureText(
              this.#runFailures.get(run.id) ?? message,
              this.#providerErrors.get(run.id),
            );
            const finishedAt = this.#now();
            this.#markRunFailed(run.id, finishedAt);
            this.#deleteRunDeltas(run.id);
            this.#setRunOutcome(run.id, { status: "failed", text: reason });
            this.#appendEvent("run.finished", {
              sessionId: run.session_id,
              runId: run.id,
              status: "failed",
              text: reason,
            });
            this.#finishWork(run.id, reason);
            const failedRun = this.#runRow(run.id);
            if (failedRun) {
              await this.#captureUsage(
                failedRun,
                parseUsageTotals(failedRun.usage_before_json),
                finishedAt,
              );
            }
            this.#logRunTiming(run.id, "failed", finishedAt);
            await this.#reportRoutineOutcome(run, "failed", reason);
            await this.#notifyOutcomeForRun(run, "failed", reason);
          }
        }
      } finally {
        if (watch) {
          await watch.stop().catch(() => undefined);
        }
        await this.#broker.endRun(run.id, run.session_id).catch(() => undefined);
        await this.#settleRunAsyncJobs(run.id).catch(() => undefined);
        // The reservation is settled by recordUsage (or kept held if usage
        // saving failed, so the sweep can retry without freeing budget).
        this.#runImages.clearRun(run.id);
        this.#runArtifacts.clearRun(run.id);
        this.#connectors.endRun(run.id);
        this.ctx.storage.sql.exec("DELETE FROM bot_parked_tools WHERE run_id = ?", run.id);
        this.#uninstallRunExtensions(run.id);
        this.#forgetRunCaches(run.id);
      }
      // The owner may have saved the secret while the bot was still replying.
      await this.#continueAfterSecret(run.session_id).catch(() => undefined);
      await this.#continueAfterUnknown().catch(() => undefined);
    })();
    this.#loops.set(run.id, loop);
    // The Pi lifecycle alarm keeps the object alive while work is active. If
    // it is evicted, the constructor reattaches this loop on the next wake.
    void loop.catch(() => undefined);
  }

  #queueDelta(runId: string, sessionId: string, text: string): void {
    this.#queueStream("run.delta", runId, sessionId, text);
  }

  /** Batch stream text: flush at 80 characters or after 80 ms. */
  #queueStream(
    type: StreamType,
    runId: string,
    sessionId: string,
    text: string,
    done?: boolean,
  ): void {
    const key = `${type}:${runId}`;
    const buffer = this.#deltaBuffers.get(key) ?? { type, runId, sessionId, text: "" };
    buffer.text += text;
    if (done !== undefined) buffer.done = done;
    this.#deltaBuffers.set(key, buffer);
    if (buffer.text.length >= 80) {
      this.#flushDelta(runId);
      return;
    }
    if (!this.#deltaTimers.has(runId)) {
      this.#deltaTimers.set(
        runId,
        setTimeout(() => {
          this.#deltaTimers.delete(runId);
          this.#flushDelta(runId);
        }, 80),
      );
    }
  }

  #replaceRunDelta(runId: string, sessionId: string, text: string): void {
    this.#replaceStream("run.delta", runId, sessionId, text);
  }

  #replaceStream(
    type: StreamType,
    runId: string,
    sessionId: string,
    text: string,
    done?: boolean,
  ): void {
    this.#deltaBuffers.delete(`${type}:${runId}`);
    this.#deleteRunStream(type, runId);
    this.#appendEvent(type, {
      sessionId,
      runId,
      text,
      replace: true,
      ...(done ? { done } : {}),
    });
  }

  /** Publish the change from the last emitted spec preview to the next one. */
  #emitSpec(
    runId: string,
    sessionId: string,
    previous: StreamingSpec | null,
    next: StreamingSpec | null,
  ): void {
    if (!next) {
      if (previous) this.#replaceStream("run.spec", runId, sessionId, "");
      return;
    }
    const open = (text: string) => {
      this.#appendEvent("run.spec", { sessionId, runId, text, ...(next.done ? { done: true } : {}) });
    };
    if (!previous) {
      // Announce the block at once, even before it has any content. Buffered
      // prose goes first: the card's position is measured against it.
      this.#flushDelta(runId);
      open(next.text);
    } else if (!next.text.startsWith(previous.text)) {
      this.#replaceStream("run.spec", runId, sessionId, next.text, next.done);
      // An empty replacement means "removed", so reopen the preview.
      if (!next.text && !next.done) open("");
    } else if (next.done !== previous.done) {
      this.#flushDelta(runId);
      open(next.text.slice(previous.text.length));
    } else if (next.text.length > previous.text.length) {
      this.#queueStream("run.spec", runId, sessionId, next.text.slice(previous.text.length), next.done);
    }
  }

  #dropBuffered(runId: string): void {
    const timer = this.#deltaTimers.get(runId);
    if (timer !== undefined) {
      clearTimeout(timer);
      this.#deltaTimers.delete(runId);
    }
    this.#deltaBuffers.delete(`run.delta:${runId}`);
    this.#deltaBuffers.delete(`run.spec:${runId}`);
  }

  /** Flush the run's buffered prose first, then its spec text. */
  #flushDelta(runId: string): void {
    const buffers = [
      this.#deltaBuffers.get(`run.delta:${runId}`),
      this.#deltaBuffers.get(`run.spec:${runId}`),
    ];
    this.#dropBuffered(runId);
    for (const buffer of buffers) {
      if (!buffer || buffer.text.length === 0) continue;
      this.#appendEvent(buffer.type, {
        sessionId: buffer.sessionId,
        runId,
        text: buffer.text,
        ...(buffer.done ? { done: true } : {}),
      });
    }
  }

  #flushAllDeltas(): void {
    for (const { runId } of [...this.#deltaBuffers.values()]) {
      this.#flushDelta(runId);
    }
  }

  #deleteRunStream(type: StreamType, runId: string): void {
    this.ctx.storage.sql.exec(
      "DELETE FROM bot_events WHERE event_type = ? AND run_id = ?",
      type,
      runId,
    );
  }

  /** Remove every stored live-stream row (prose and spec preview) of a run. */
  #deleteRunDeltas(runId: string): void {
    this.#deleteRunStream("run.delta", runId);
    this.#deleteRunStream("run.spec", runId);
  }

  /** Rebuild what clients have been sent for one stream, or null if nothing. */
  #storedStream(type: StreamType, runId: string): StreamingSpec | null {
    let exists = false;
    let text = "";
    let done = false;
    for (const row of this.ctx.storage.sql
      .exec<{ data_json: string }>(
        "SELECT data_json FROM bot_events WHERE event_type = ? AND run_id = ? ORDER BY seq ASC",
        type,
        runId,
      )
      .toArray()) {
      try {
        const data = JSON.parse(row.data_json) as {
          text?: unknown;
          replace?: unknown;
          done?: unknown;
        };
        if (typeof data.text !== "string") continue;
        done = data.done === true;
        exists = !(data.replace === true && !data.text && !done);
        text = exists ? (data.replace === true ? data.text : text + data.text) : "";
      } catch {
        // Ignore a corrupt historical stream row.
      }
    }
    return exists ? { text, done } : null;
  }

  /** One structured line per finished run, to diagnose slow replies. */
  #logRunTiming(runId: string, status: string, finishedAt: number): void {
    const run = this.#runRow(runId);
    if (!run) return;
    const timing = this.#runTimings.get(runId);
    const usage = parseUsageSnapshot(run.usage_record_json);
    const since = (from?: number, to?: number) =>
      from !== undefined && to !== undefined ? Math.max(0, to - from) : null;
    console.log({
      event: "run_timing",
      botId: safeProviderIdentifier(run.bot_id),
      runId: safeProviderIdentifier(run.id),
      sessionId: safeProviderIdentifier(run.session_id),
      status,
      provider: safeProviderIdentifier(run.connection_kind),
      model: safeProviderIdentifier(run.model_id),
      // Null after an eviction: timings are only held in memory.
      ttftMs: since(run.started_at, timing?.firstOutputAt),
      generationMs: since(timing?.firstOutputAt, timing?.lastOutputAt),
      specMs: since(timing?.specOpenedAt, timing?.specClosedAt),
      totalMs: since(run.started_at, finishedAt),
      inputTokens: usage?.inputTokens ?? null,
      outputTokens: usage?.outputTokens ?? null,
      cachedTokens: usage?.cachedTokens ?? null,
    });
  }

  #lastSeq(): number {
    return (
      this.ctx.storage.sql
        .exec<{ seq: number | null }>("SELECT MAX(seq) AS seq FROM bot_events")
        .toArray()[0]?.seq ?? 0
    );
  }

  #setRunOutcome(runId: string, outcome: { status: "failed" | "stopped"; text: string }): void {
    this.ctx.storage.sql.exec(
      "UPDATE bot_messages SET outcome_json = ? WHERE run_id = ? AND role = 'user'",
      JSON.stringify(outcome),
      runId,
    );
  }

  async #finalizeRun(
    runId: string,
    result: { status: "done" | "unanswered"; text?: string; reason?: string },
  ): Promise<void> {
    const run = this.#runRow(runId);
    if (!run) return;
    const current = run.status as ApiRun["status"] | "done" | "stopped" | "failed";
    if (current === "done" || current === "stopped" || current === "failed") return;
    this.ctx.storage.sql.exec("DELETE FROM bot_parked_tools WHERE run_id = ?", runId);
    this.ctx.storage.sql.exec("DELETE FROM bot_step_approvals WHERE run_id = ?", runId);
    const stoppedEarly = current === "stopping";
    await this.#hub()
      .endStepGrantsForRun(runId, stoppedEarly ? "stopped" : "finished")
      .catch(() => undefined);

    await this.#broker.clearUsage(runId).catch(() => undefined);
    this.#flushDelta(runId);
    const stopped = current === "stopping";
    const checkedCeiling = stopped
      ? null
      : await this.#checkRunCeiling(runId, { abort: false }).catch(() => null);
    const ceilingReason = stopped
      ? null
      : (checkedCeiling ?? this.#ceilingReasons.get(runId) ?? run.limit_reason ?? null);
    const caps = await this.#ensureRunCaps(run).catch(() => null);
    const maxTurns =
      caps?.maxTurns ??
      defaultMaxTurns(run.origin, { routineCaps: true });
    const turnLimited =
      !stopped &&
      !ceilingReason &&
      result.status === "unanswered" &&
      result.reason === "turn_limit";
    const turnLimitMessage = `This run stopped at the turn limit (${maxTurns} turns). You can change limits in Settings → Limits.`;
    const status: "done" | "stopped" | "failed" = stopped
      ? "stopped"
      : ceilingReason || turnLimited
        ? "failed"
        : result.status === "done"
          ? "done"
          : "failed";
    const limitReason =
      ceilingReason ?? (turnLimited ? turnLimitMessage : run.limit_reason ?? null);
    const finishedAt = this.#now();
    const updated = this.ctx.storage.sql.exec(
      `UPDATE bot_runs SET status = ?, updated_at = ?, retrying = 0, limit_reason = ?,
         active_machine_id = NULL, active_machine_name = NULL, ${CLOSE_CLOCK}
       WHERE id = ? AND status IN ${ACTIVE_STATUSES}`,
      status,
      finishedAt,
      limitReason,
      finishedAt,
      finishedAt,
      runId,
    );
    if (updated.rowsWritten === 0) return;

    const before = parseUsageTotals(run.usage_before_json);
    await this.#captureUsage(run, before, finishedAt);
    this.#logRunTiming(runId, status, finishedAt);

    if (status === "done") {
      try {
        const piSession = this.#piSession(run.session_id);
        const entries = piSession ? await piSession.messages() : [];
        const turns = assistantTurnTexts(entries, run.started_at);
        const validated = validateReply(turns.length > 0 ? turns : (result.text ?? ""));
        // Card text is left out of the live stream; a card-only reply streams nothing.
        const streamed = validated.prose || (validated.blocks ? "" : validated.text);
        if (streamed.length > 0 && !this.#storedStream("run.delta", runId)?.text) {
          this.#appendEvent("run.delta", {
            sessionId: run.session_id,
            runId,
            text: streamed,
          });
        }
        const message = this.ctx.storage.transactionSync(() => {
          const inserted = this.#insertMessage({
            sessionId: run.session_id,
            role: "assistant",
            text: validated.text,
            blocks: validated.blocks,
            runId,
          });
          saveArtifacts(this.ctx.storage.sql, {
            sessionId: run.session_id,
            messageId: inserted.id,
            createdAt: inserted.createdAt,
            artifacts: validated.artifacts,
          });
          return inserted;
        });
        const images = this.#claimRunImages(runId, message.id);
        if (images.length > 0) message.images = images;
        this.#deleteRunDeltas(runId);
        this.#appendEvent("session.message", { sessionId: run.session_id, message });
        this.#appendEvent("run.finished", {
          sessionId: run.session_id,
          runId,
          status: "done",
          text: message.text,
          message,
        });
        this.#finishWork(runId, validated.prose || message.text);
        const skippedMachines =
          run.origin === "routine" ? this.#routineSkippedMachines(run.id) : [];
        if (skippedMachines.length > 0) {
          await this.#reportRoutineOutcome(
            run,
            "skipped_machine_offline",
            routineOfflineReason(skippedMachines),
          );
        } else {
          await this.#reportRoutineOutcome(run, "finished", null);
        }
        await this.#notifyOutcomeForRun(run, "finished", null);
        return;
      } catch {
        const reason = "The reply could not be saved.";
        this.#deleteRunImages(runId);
        this.#markRunFailed(runId, this.#now());
        this.#deleteRunDeltas(runId);
        this.#setRunOutcome(runId, { status: "failed", text: reason });
        this.#appendEvent("run.finished", {
          sessionId: run.session_id,
          runId,
          status: "failed",
          text: reason,
        });
        this.#finishWork(runId, reason);
        await this.#reportRoutineOutcome(run, "failed", reason);
        await this.#notifyOutcomeForRun(run, "failed", reason);
        return;
      }
    }

    if (status === "stopped") {
      const reason = "Stopped before an answer.";
      this.#deleteRunImages(runId);
      this.#deleteRunDeltas(runId);
      this.#setRunOutcome(runId, { status: "stopped", text: reason });
      this.#appendEvent("run.finished", {
        sessionId: run.session_id,
        runId,
        status: "stopped",
        text: reason,
      });
      this.#finishWork(runId, reason);
      await this.#reportRoutineOutcome(run, "failed", reason);
      return;
    }

    const reason =
      ceilingReason ??
      (turnLimited
        ? turnLimitMessage
        : failureText(
            this.#runFailures.get(runId) ?? result.reason,
            this.#providerErrors.get(runId),
          ));
    this.#deleteRunImages(runId);
    this.#deleteRunDeltas(runId);
    this.#setRunOutcome(runId, { status: "failed", text: reason });
    this.#appendEvent("run.finished", {
      sessionId: run.session_id,
      runId,
      status: "failed",
      text: reason,
    });
    this.#finishWork(runId, reason);
    await this.#reportRoutineOutcome(run, "failed", reason);
    await this.#notifyOutcomeForRun(
      run,
      ceilingReason || turnLimited ? "ceiling" : "failed",
      reason,
    );
  }

  async stop(botId: string, sessionId: string): Promise<{ stopped: boolean; runId?: string }> {
    void botId;
    await this.#ensureReady();
    const run = this.#activeRunRowForSession(sessionId);
    if (!run || run.status === "stopping") return { stopped: false };
    this.ctx.storage.sql.exec(
      "UPDATE bot_runs SET status = 'stopping', updated_at = ? WHERE id = ?",
      this.#now(),
      run.id,
    );
    this.#emitWork(run.id);
    await this.#broker.cancelRun(run.id).catch(() => undefined);
    await this.#connectors.cancelRun(run.id).catch(() => undefined);
    await this.#hub().endStepGrantsForRun(run.id, "stopped").catch(() => undefined);
    this.ctx.storage.sql.exec("DELETE FROM bot_step_approvals WHERE run_id = ?", run.id);
    await this.#broker.releaseScreenForRun(run.id, run.session_id, true).catch(() => undefined);
    await this.#broker.clearUsage(run.id).catch(() => undefined);
    const piSession = this.#piSession(run.session_id);
    if (piSession) {
      await this.pi.abort({ session: piSession.id, operationId: run.id });
    }
    await this.#cancelRemainingAsyncJobs(run.id).catch(() => undefined);
    return { stopped: true, runId: run.id };
  }

  async pause(botId: string, sessionId: string): Promise<{ paused: boolean; runId?: string }> {
    void botId;
    await this.#ensureReady();
    const run = this.#activeRunRowForSession(sessionId);
    if (!run || run.status === "stopping") return { paused: false };
    this.ctx.storage.sql.exec(
      `UPDATE bot_runs SET status = 'paused', paused = 1, updated_at = ?,
         active_ms = CASE WHEN clock_started_at IS NULL THEN active_ms
           ELSE active_ms + MAX(0, ? - clock_started_at) END,
         clock_started_at = NULL
       WHERE id = ?`,
      this.#now(),
      this.#now(),
      run.id,
    );
    await this.#signalScreenWaitersForRun(run.id, { kind: "reacquire" }).catch(() => undefined);
    await this.#broker.releaseScreenForRun(run.id, run.session_id, false).catch(() => undefined);
    await this.#broker.setUsageState(run.id, "paused").catch(() => undefined);
    this.#appendEvent("run.paused", { sessionId: run.session_id, runId: run.id });
    this.#emitWork(run.id);
    return { paused: true, runId: run.id };
  }

  async resume(botId: string, sessionId: string): Promise<{ resumed: boolean; runId?: string }> {
    void botId;
    await this.#ensureReady();
    const run = this.#activeRunRowForSession(sessionId);
    if (!run || run.status === "stopping") return { resumed: false };
    this.ctx.storage.sql.exec(
      `UPDATE bot_runs SET status = 'running', paused = 0, updated_at = ?,
         clock_started_at = COALESCE(clock_started_at, ?) WHERE id = ?`,
      this.#now(),
      this.#now(),
      run.id,
    );
    this.#setKv("pause_next_tool", "0");
    await this.#broker.setUsageState(run.id, "working").catch(() => undefined);
    await this.#signalParked(run.id);
    this.#appendEvent("run.resumed", { sessionId: run.session_id, runId: run.id });
    this.#emitWork(run.id);
    return { resumed: true, runId: run.id };
  }

  async #signalParked(runId: string): Promise<void> {
    const parked = this.ctx.storage.sql
      .exec<ParkedToolRow>("SELECT * FROM bot_parked_tools WHERE run_id = ?", runId)
      .toArray();
    for (const row of parked) {
      await this.pi.signal(row.task_id as never, PauseSignal, runId, { resume: true });
    }
  }

  // -------------------------------------------------------------------------
  // History & reply clicks
  // -------------------------------------------------------------------------

  async getHistory(botId: string, session: SessionRecord): Promise<any> {
    void botId;
    await this.#ensureReady();
    await this.#ensureSession(session.id, session.title).catch(() => undefined);
    // Flush buffered deltas before taking lastSeq so the returned streamText
    // matches the event sequence and a reconnect after `lastSeq` never repeats it.
    this.#flushAllDeltas();
    const messages = this.ctx.storage.sql
      .exec<MessageRow>(
        "SELECT * FROM bot_messages WHERE session_id = ? ORDER BY created_at ASC, id ASC",
        session.id,
      )
      .toArray()
      .map((row) => this.#messageRow(row));
    const activeRow = this.#activeRunRowForSession(session.id);
    const activeRun = activeRow
      ? (() => {
          const run = this.#runRecord(activeRow);
          const streamText = this.#storedStream("run.delta", activeRow.id)?.text;
          const streamSpec = this.#storedStream("run.spec", activeRow.id);
          return {
            ...run,
            ...(streamText ? { streamText } : {}),
            ...(streamSpec ? { streamSpec } : {}),
          };
        })()
      : null;
    const [approvals, secretRequests] = await Promise.all([
      this.#hub().listApprovals({ sessionId: session.id }).catch(() => []),
      this.#hub().listSecretRequests({ sessionId: session.id }).catch(() => []),
    ]);
    return {
      session,
      messages,
      activeRun,
      lastSeq: this.#lastSeq(),
      memoryReceipts: this.#memoryReceiptsForSession(session.id),
      approvals: approvals.map(toApiApproval),
      secretRequests,
    };
  }

  async getMessagesPage(
    botId: string,
    sessionId: string,
    offset: number,
    limit: number,
  ): Promise<ApiMessage[]> {
    void botId;
    await this.#ensureReady();
    const failRemaining = Number(this.#getKv("test_fail_messages_page") ?? "0");
    if (Number.isFinite(failRemaining) && failRemaining > 0) {
      this.#setKv("test_fail_messages_page", String(failRemaining - 1));
      throw new Error("temporary messages page failure");
    }
    this.#flushAllDeltas();
    return this.ctx.storage.sql
      .exec<MessageRow>(
        `SELECT * FROM bot_messages
         WHERE session_id = ?
         ORDER BY created_at ASC, id ASC
         LIMIT ? OFFSET ?`,
        sessionId,
        Math.max(1, Math.min(200, Math.floor(limit))),
        Math.max(0, Math.floor(offset)),
      )
      .toArray()
      .map((row) => this.#messageRow(row));
  }

  async clickReply(input: {
    botId: string;
    session: SessionRecord;
    messageId: string;
    elementId: string;
    blockId?: string;
    option?: number;
  }): Promise<any> {
    await this.#ensureReady();
    const rejected = { accepted: false, blocked: blockedResult("invalid_request"), draft: "" };
    const spec = this.#clickedSpec(input.session.id, input.messageId, input.blockId);
    const click = spec === undefined ? null : validateReplyClick(spec, input.elementId, input.option);
    if (!click) return rejected;
    return this.#withSendLock(() =>
      this.#sendMessage(
        {
          botId: input.botId,
          sessionId: input.session.id,
          sessionTitle: input.session.title,
          text: click.message,
        },
        { origin: "chat", button: { label: click.label } },
      ),
    );
  }

  /** The owner's answer to a `Form` in a stored reply. */
  async submitForm(input: {
    botId: string;
    session: SessionRecord;
    messageId: string;
    blockId: string;
    elementId: string;
    submissionId: string;
    values: unknown;
  }): Promise<any> {
    await this.#ensureReady();
    const refused = (reason: string) => ({
      accepted: false,
      blocked: { ...blockedResult("invalid_request"), message: reason, recovery: "" },
      draft: "",
    });
    const { messageId, blockId, elementId, submissionId } = input;
    if (!/^[A-Za-z0-9_-]{8,64}$/.test(submissionId)) return refused("Invalid submission id.");
    const form = validateFormSubmission(
      this.#clickedSpec(input.session.id, messageId, blockId),
      elementId,
      input.values,
    );
    if (!form.ok) return refused(form.reason);
    // The stored message's id is the idempotency key, so a resend never repeats.
    const clientId = `form_${submissionId}`;
    return this.#withSendLock(async () => {
      const earlier = this.ctx.storage.sql
        .exec<MessageRow>("SELECT * FROM bot_messages WHERE id = ?", clientId)
        .toArray()[0];
      if (earlier) {
        const ref = this.#messageRow(earlier).formRef;
        if (
          earlier.session_id !== input.session.id ||
          ref?.messageId !== messageId ||
          ref.blockId !== blockId ||
          ref.elementId !== elementId
        ) {
          return refused("Invalid submission id.");
        }
      }
      const result = await this.#sendMessage(
        {
          botId: input.botId,
          sessionId: input.session.id,
          sessionTitle: input.session.title,
          text: form.text,
          clientId,
        },
        {
          origin: "chat",
          form: {
            title: form.title,
            ownWords: form.ownWords,
            ref: { messageId, blockId, elementId, submissionId, values: form.values },
          },
        },
      );
      // The form keeps its own values, so nothing goes back to the composer.
      return result.accepted ? result : { ...result, draft: "" };
    });
  }

  /** The stored card a click refers to: a block of this message, or an older single card. */
  #clickedSpec(sessionId: string, messageId: string, blockId: string | undefined): unknown {
    try {
      const stored = this.ctx.storage.sql
        .exec<{ blocks_json: string | null }>(
          "SELECT blocks_json FROM bot_messages WHERE id = ? AND session_id = ?",
          messageId,
          sessionId,
        )
        .toArray()[0];
      if (stored?.blocks_json) {
        const block = (JSON.parse(stored.blocks_json) as ReplyBlock[]).find(
          (candidate) => candidate.id === blockId,
        );
        return block?.type === "ui" ? block.spec : undefined;
      }
      if (blockId !== undefined) return undefined;
      const legacy = this.ctx.storage.sql
        .exec<{ spec_json: string }>("SELECT spec_json FROM bot_replies WHERE message_id = ?", messageId)
        .toArray()[0];
      return legacy ? (JSON.parse(legacy.spec_json) as unknown) : undefined;
    } catch {
      return undefined;
    }
  }

  // -------------------------------------------------------------------------
  // Test model scripting (no effect unless test_mode is on)
  // -------------------------------------------------------------------------

  #bindScriptQueue(): void {
    if (this.#getKv("test_mode") !== "1") return;
    const count =
      this.ctx.storage.sql
        .exec<{ count: number }>("SELECT COUNT(*) AS count FROM bot_script_queue")
        .toArray()[0]?.count ?? 0;
    const steps = Array.from({ length: count }, () => (context: TranscriptContext) => {
      const row = this.ctx.storage.sql
        .exec<{ id: number; turn_json: string }>(
          "SELECT id, turn_json FROM bot_script_queue ORDER BY id ASC LIMIT 1",
        )
        .toArray()[0];
      if (!row) {
        return fauxAssistantMessage("No scripted response remaining.");
      }
      this.ctx.storage.sql.exec("DELETE FROM bot_script_queue WHERE id = ?", row.id);
      this.ctx.storage.sql.exec(
        "INSERT INTO bot_model_requests (request_json) VALUES (?)",
        JSON.stringify({ at: this.#now() }),
      );
      const turn = JSON.parse(row.turn_json) as ScriptedTurn;
      const withUsage = (message: ReturnType<typeof fauxAssistantMessage>) => {
        const usage = "usage" in turn ? turn.usage : undefined;
        if (!usage) return message;
        this.#addTestUsage(usage);
        const input = usage.input ?? 0;
        const output = usage.output ?? 0;
        const cacheRead = usage.cacheRead ?? 0;
        const cacheWrite = usage.cacheWrite ?? 0;
        const costTotal = usage.costTotal ?? 0;
        message.usage = {
          input,
          output,
          cacheRead,
          cacheWrite,
          totalTokens: input + output + cacheRead + cacheWrite,
          cost: {
            input: 0,
            output: 0,
            cacheRead: 0,
            cacheWrite: 0,
            total: costTotal,
            ...(usage.totalFromProvider ? { totalFromProvider: true } : {}),
          },
        };
        return message;
      };
      if (turn.kind === "text") return withUsage(fauxAssistantMessage(turn.text));
      if (turn.kind === "error") {
        return fauxAssistantMessage(turn.text ?? "", {
          stopReason: "error",
          errorMessage: turn.message,
        });
      }
      if (turn.kind === "echoLastToolResult") {
        const last = [...context.messages]
          .reverse()
          .find((message) => message.role === "toolResult");
        const text =
          last === undefined
            ? "(no tool result)"
            : last.content
                .map((block) =>
                  block.type === "text" ? block.text : `[image ${block.mimeType}]`,
                )
                .join("\n");
        return fauxAssistantMessage(`${text}${turn.suffix ?? ""}`);
      }
      if (turn.kind === "toolCalls") {
        return withUsage(
          fauxAssistantMessage(
            turn.calls.map((call) => fauxToolCall(call.name, call.args, { id: call.id })),
            { stopReason: "toolUse" },
          ),
        );
      }
      return withUsage(
        fauxAssistantMessage([fauxToolCall(turn.name, turn.args, { id: turn.id })], {
          stopReason: "toolUse",
        }),
      );
    });
    this.#faux.setResponses(steps);
  }

  async applyApprovalDecision(botId: string, approvalId: string): Promise<void> {
    void botId;
    await this.#ensureReady();
    const hub = this.#hub();
    const approval = await hub.getApproval(approvalId).catch(() => null);
    if (!approval || approval.botId !== this.botId) return;
    if (approval.kind === "soul") {
      this.#emitApprovalEvent("resolved", toApiApproval(approval));
      return;
    }
    if (approval.kind === "step") {
      if (approval.status !== "pending") {
        const decision: ApiApprovalDecision =
          approval.decision === "allow_once" ? "allow_once" : "deny";
        const outcome = await this.#wakeStepApproval(approvalId, decision);
        if (outcome === "failed") {
          throw new Error("The approval was saved but the waiting step could not be woken.");
        }
      }
      // Always emit resolved so other devices stop showing the card as open even
      // while paused or if activateStepGrant later fails; tool.ts emits an updated
      // resolved event with grantExpiresAt once activation succeeds (item 6).
      this.#emitApprovalEvent("resolved", toApiApproval(approval));
      return;
    }
    if (approval.kind !== "connector") return;
    if (approval.decision) {
      const outcome = await this.#connectors.wakeApproval(approvalId, approval.decision);
      if (outcome === "failed") {
        throw new Error("The approval was saved but the waiting tool could not be woken.");
      }
    }
    this.#emitApprovalEvent("resolved", toApiApproval(approval));
  }

  async failNextApprovalWakesForTests(count: number): Promise<void> {
    if (count <= 0) this.#deleteKv("test_approval_wake_fail");
    else this.#setKv("test_approval_wake_fail", String(Math.floor(count)));
  }

  async setApprovalTtlForTests(ms: number | null): Promise<void> {
    if (ms === null) this.#deleteKv("approval_ttl_ms");
    else this.#setKv("approval_ttl_ms", String(Math.max(0, Math.floor(ms))));
  }

  async setConnectorDeadlineForTests(ms: number | null): Promise<void> {
    if (ms === null) this.#deleteKv("connector_deadline_ms");
    else this.#setKv("connector_deadline_ms", String(Math.max(1, Math.floor(ms))));
  }

  async configureTestModel(input: {
    turns?: readonly ScriptedTurn[];
    holdTool?: boolean;
  } = {}): Promise<void> {
    this.#setKv("test_mode", "1");
    this.#models.clearProviders();
    this.#models.setProvider(this.#faux.provider);
    if (input.holdTool !== undefined) {
      this.#setKv("hold_tool", input.holdTool ? "1" : "0");
    }
    if (input.turns) {
      await this.scriptTurns(input.turns);
    } else {
      this.#bindScriptQueue();
    }
  }

  async scriptTurns(turns: readonly ScriptedTurn[]): Promise<void> {
    this.ctx.storage.sql.exec("DELETE FROM bot_script_queue");
    for (const turn of turns) {
      this.ctx.storage.sql.exec(
        "INSERT INTO bot_script_queue (turn_json) VALUES (?)",
        JSON.stringify(turn),
      );
    }
    this.#bindScriptQueue();
  }

  async setHoldTool(runId: string | null, hold: boolean): Promise<void> {
    if (hold) {
      this.#setKv("hold_tool", "1");
      if (runId) this.#setKv("hold_tool_run", runId);
      else this.#deleteKv("hold_tool_run");
    } else {
      this.#setKv("hold_tool", "0");
      this.#deleteKv("hold_tool_run");
    }
  }

  async releaseHeldTool(runId: string): Promise<void> {
    await this.setHoldTool(runId, false);
    await this.#signalParked(runId);
  }

  async setPauseOnNextTool(enabled: boolean): Promise<void> {
    this.#setKv("pause_next_tool", enabled ? "1" : "0");
  }

  async setRunTokenForTests(botId: string, runId: string, token: string): Promise<void> {
    void botId;
    this.#runTokens.set(runId, token);
  }

  async simulateEviction(): Promise<void> {
    if (this.#approvalReconcileTimer !== null) {
      clearTimeout(this.#approvalReconcileTimer);
      this.#approvalReconcileTimer = null;
    }
    await this.pi.dispose();
  }

  clearParkedToolForTests(runId: string, callId: string): void {
    this.#clearParkedTool(runId, callId);
  }

  getBotRecordForTests(botId: string): Promise<BotRecord | null> {
    return this.#hub().getBot(botId);
  }

  // -------------------------------------------------------------------------
  // HTTP / WebSocket
  // -------------------------------------------------------------------------

  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);
    if (url.pathname.endsWith("/events")) {
      return this.#openEvents(request);
    }
    if (url.pathname === "/healthz") {
      return Response.json({ ok: true, object: "BotDO", botId: this.botId, pi: true });
    }
    return new Response("Not Found", { status: 404 });
  }

  /** @deprecated Legacy per-bot stream; remove once clients use `/api/events`. */
  #openEvents(request: Request): Response {
    this.#flushAllDeltas();
    const url = new URL(request.url);
    const after = Math.max(0, Number(url.searchParams.get("after") ?? 0) || 0);
    const deviceId = request.headers.get("x-tinybot-device-id")?.trim() || null;
    if (request.headers.get("upgrade")?.toLowerCase() !== "websocket") {
      return Response.json({ events: this.#listEventRows(after) });
    }
    const pair = new WebSocketPair();
    const client = pair[0];
    const server = pair[1];
    this.ctx.acceptWebSocket(server);
    server.serializeAttachment({ lastSeq: after, deviceId });
    const events = this.#listEventRows(after);
    let lastSeq = after;
    for (const event of events) {
      server.send(JSON.stringify(event));
      lastSeq = event.seq;
    }
    server.serializeAttachment({ lastSeq, deviceId });
    return new Response(null, { status: 101, webSocket: client });
  }

  /** Closes legacy per-bot event streams for a revoked device. */
  async closeEventStreamsForDevice(deviceId: string): Promise<number> {
    if (!deviceId) return 0;
    let closed = 0;
    for (const ws of this.ctx.getWebSockets()) {
      const attachment = ws.deserializeAttachment() as { deviceId?: unknown } | null;
      if (!attachment || attachment.deviceId !== deviceId) continue;
      try {
        ws.close(1008, "device_revoked");
      } catch {
        // Socket may already be closing.
      }
      closed += 1;
    }
    return closed;
  }

  async webSocketMessage(ws: WebSocket, message: string | ArrayBuffer): Promise<void> {
    if (message === "ping") {
      ws.send("pong");
    }
  }

  async webSocketClose(ws: WebSocket): Promise<void> {
    ws.close();
  }

  async webSocketError(ws: WebSocket): Promise<void> {
    ws.close();
  }
}
