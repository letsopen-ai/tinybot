import { DurableObject } from "cloudflare:workers";
import {
  MACHINE_ONLINE_WINDOW_MS,
  isNodeToHubFrame,
  parseFrameJson,
  serializeFrame,
  type CallFrame,
  type CancelFrame,
  type ChallengeFrame,
  type ApiMachineUpdate,
  type Frame,
  type HubFeaturesFrame,
  type UpdateFrame,
  type MachineCallInput,
  NODE_CAP_BOT_AVATAR,
  NODE_CAPS_HEADER,
  type MachineCallResult,
  type MachineCancelResult,
  type MachineDispatchResult,
  type MachineJsonRpcResponse,
  type MachineState,
  type Platform,
  type PongFrame,
  type ResultFrame,
  type RevokedFrame,
  type ToolDescriptor,
} from "@tinybots/protocol";
import {
  extractCreatedDirsFromMkdir,
  inspectCommandForRecursiveDelete,
} from "./ask-first/command-net";
import {
  extractObserveResult,
  formatStepRefusalMessage,
  inspectScreenCall,
  isChangingScreenTool,
  isLookTool,
  mergeScreenLook,
  parseScreenLook,
  type MatchedScreenElement,
  type ParsedScreenLook,
  refusalKeyForStep,
} from "./ask-first/screen-net";
import { countToolSets, type MachineCapabilities, type RpcStoredToolSet } from "./hub/capabilities";
import { generateChallengeNonce, verifyEd25519Challenge } from "./machines/crypto";
import {
  baseMachineName,
  machineNameWithSuffix,
  type PairingRedeemInput,
  type PairingRedeemResult,
} from "./machines/pairing";
import { DEFAULT_UPDATE_FEED_URL, ReleaseFeed, type FeedFetcher } from "./machines/release-feed";
import { RemoteUpdateStore, isActiveUpdatePhase } from "./machines/remote-update";
import {
  RunTokenError,
  RunTokenService,
  type IssueRunTokenInput,
  type VerifiedRunToken,
  type VerifyRunTokenRequirements,
} from "./hub/rpc-auth";
import {
  ScreenLeaseStore,
  type AcquireScreenLeaseResult,
  type ScreenLeaseRun,
  type ScreenWaitStatus,
  type ScreenWakeupRecord,
} from "./hub/screen-lease";
import { initializeSchema, type InitializeSchemaResult } from "./hub/schema";
import { RoutineScheduler } from "./routines/scheduler";
import {
  ChatGptDeviceLoginService,
  type ChatGptDeviceStatusResult,
} from "./models/chatgpt-device";
import type {
  ApiAppEvent,
  ApiChatGptDeviceLogin,
  ApiEvent,
  ApiInboxPage,
  ApiInboxUnknown,
  ApiLearnedPage,
  ApiMachine,
  ApiResolveUnknownResult,
  ApiScreenLeaseHolder,
  ApiUnknownDecision,
} from "@tinybots/protocol";
import { toApiBot, toApiMachine } from "./api-shapes";
import {
  callOutcomeOf,
  type DeckResult,
  DeckStore,
  type SoulChange,
  type UnknownResultInput,
  unknownResultId,
} from "./deck/store";
import { PushService } from "./push/service";
import { ConnectorService } from "./connectors/service";
import { ConnectorStore } from "./connectors/store";
import type {
  ApiPasskeyNotice,
  ApiPasskeyStep,
  ApiSecretFulfilRequest,
  ApiSecretList,
  ApiSecretRequest,
  Origin,
} from "@tinybots/protocol";
import {
  accessChangeDigest,
  connectorBotEnableSpec,
  connectorCreateChangeSpec,
  connectorSignInSpec,
  connectorToolPolicySpec,
  evaluateConnectorUpdate,
  normalizeConnectorToken,
  normalizeTrimmedField,
  pairingCodeSpec,
  type ConnectorCreateInput,
  type ConnectorUpdatePatch,
} from "./approvals/access-change";
import { PasskeyProofService, type RequestOptions } from "./approvals/proofs";
import type { WebAuthnConfig } from "./auth/webauthn";
import {
  SecretService,
  type CreateSecretRequestResult,
  type SecretRequestInput,
  type SecretWriteResult,
} from "./secrets/service";
import { SecretStore } from "./secrets/store";
import {
  HubError,
  HubStore,
  MEMORY_RETENTION_MS,
  type ActionRecord,
  type ApprovalRecord,
  type ApprovalStatus,
  type BotRecord,
  type DeviceInviteRecord,
  type DeviceRecord,
  type PasskeyRecord,
  type PasskeyChangeResult,
  type WebAuthnChallengePurpose,
  type WebAuthnChallengeRecord,
  type MachineForBot,
  type MachineNoteRecord,
  type MachineRecord,
  type MemoryKind,
  type MemoryRecord,
  type MemoryScope,
  type MemoryToolWriteResult,
  type ModelConnectionRecord,
  type PairingCodeRecord,
  type RoutineRecord,
  type SessionRecord,
  type UsageMarkRecord,
  type UsageMarkState,
  type UsageRecord,
  type UsageReservationRecord,
  type UsageSummary,
} from "./hub/store";
import type { Env } from "./env";
import { isValidTimeZone } from "./routines/schedule";
import {
  USAGE_SETTINGS_KEY,
  buildUsageSummary,
  computeUsageTotals,
  dailyLimitStatus,
  defaultUsageSettings,
  evaluateDailyLimitWithReservations,
  evaluateDailyLimit,
  localDayKey,
  mergeUsageSettings,
  normalizeUsageSettings,
  summaryDayRange,
  type DailyUsageCheck,
  type StoredUsageSettings,
} from "./usage";
import type {
  ApiPushConfig,
  ApiPushSubscription,
  ApiPushTestResult,
  ApiUsageSettingsPatch,
  ApiUsageSummary,
} from "@tinybots/protocol";

export const DEFAULT_HUB_ID = "hub_main";
export const AUTO_PING_REQUEST = '{"t":"ping"}';
export const AUTO_PONG_RESPONSE = '{"t":"pong"}';

const PAIRING_ATTEMPTS_KEY = "__pairing_attempts";
const MAX_PAIRING_FAILURES = 10;
const PAIRING_ATTEMPT_WINDOW_MS = 10 * 60 * 1000;
const DEADLINE_GRACE_MS = 10_000;
const MACHINE_CALL_FALLBACK_DEADLINE_MS = 60_000;
const MAX_MACHINE_RESULT_BYTES = 64 * 1024;
const MACHINE_CALL_RETENTION_MS = 24 * 60 * 60 * 1000;
const RUN_NOTIFICATION_RETENTION_MS = 30 * 24 * 60 * 60 * 1000;
export const NODE_HANDSHAKE_TIMEOUT_MS = 15_000;
export const MAX_UNAUTHENTICATED_NODE_SOCKETS = 8;
const DEFAULT_ADMISSION_TOKEN_ESTIMATE = 1_000;
const DEFAULT_ADMISSION_COST_ESTIMATE_USD = 0.01;

type WsStage =
  | "awaiting_hello"
  | "awaiting_auth"
  | "authenticated"
  | "superseded"
  | "expired"
  | "closed"
  | "unauthenticated_closed";

interface NodeWsAttachment {
  stage: WsStage;
  connectionId: string;
  connectedAt: number;
  lastHeartbeatAt: number;
  machineId?: string;
  hubId?: string;
  nonce?: string;
  platform?: Platform;
  nodeVersion?: string;
  /** The node accepts `bot_avatar` on `call`. */
  botAvatar?: boolean;
}

/** Outcome of acquiring a screen lease, including machine/access checks. */
export type HubAcquireScreenLeaseResult =
  | AcquireScreenLeaseResult
  | {
      status: "unavailable";
      code:
        | "machine_not_found"
        | "machine_revoked"
        | "machine_access_denied"
        | "machine_offline"
        | "machine_paused";
      error: string;
      lastSeen?: number | null;
    };

interface AppWsAttachment {
  kind: "app";
  deviceId: string;
  connectionId: string;
  /** True once the connection's initial snapshot + catch-up was sent. */
  synced: boolean;
}

interface AppSocketState {
  ws: WebSocket;
  connectionId: string;
  syncStarted: boolean;
  closed: boolean;
  /** Last event sequence sent per bot. Missing entries default to 0. */
  cursors: Map<string, number>;
  /** Bots whose initial catch-up is still in flight; live events buffer. */
  pendingBots: Set<string>;
  pending: Map<string, Map<number, ApiEvent>>;
  catchUps: Set<string>;
  /** Scheduled retries for failed catch-ups, one per bot on this socket. */
  retryTimers: Map<string, ReturnType<typeof setTimeout>>;
  retryAttempts: Map<string, number>;
  /**
   * State rebuilt after Hub hibernation. The bot outbox is ordered and
   * gapless, so events are relayed directly and the client filters repeats.
   */
  adopted: boolean;
}

const APP_CATCHUP_TIMEOUT_MS = 2_000;
const APP_CATCHUP_CONCURRENCY = 8;
const APP_PENDING_PER_BOT_LIMIT = 1_000;

interface PendingCall {
  callId: string;
  machineId: string;
  botId: string;
  connectionId: string;
  async: boolean;
  resolve: (result: MachineCallResult) => void;
  deadlineAt?: number;
  timer?: ReturnType<typeof setTimeout>;
  screenReadonly?: boolean;
  runId?: string;
  createdDirs?: string[];
  lookArgs?: Record<string, unknown>;
}

interface AuthenticatedSocket {
  ws: WebSocket;
  att: NodeWsAttachment;
  heardAt: number;
}

/** RPC-safe machine view; tool descriptors travel as JSON text. */
export interface RpcMachineInfo {
  id: string;
  name: string;
  state: MachineState;
  pairingId: string | null;
  platform: Platform;
  bots: string[] | null;
  toolsHash: string | null;
  toolsJson: string;
  paused: boolean;
  nodeVersion: string | null;
  online: boolean;
  lastSeen: number | null;
  screenLease: ApiScreenLeaseHolder | null;
  createdAt: number;
  updatedAt: number;
  update: ApiMachineUpdate;
}

export type RequestMachineUpdateResult =
  | { ok: true }
  | { ok: false; status: number; code: string; error: string };

/** An expected failure travels as a value, so its code survives RPC. */
export type HubOutcome<T> =
  | { ok: true; result: T }
  | { ok: false; code: string; error: string };

/** Proof context required by every Hub RPC method that can widen access. */
export interface AccessProofInput {
  deviceId: string;
  proof?: unknown;
  site: WebAuthnConfig | null;
}

export type AccessChangeOptionsResult =
  | { mode: "free" }
  | { mode: "passkey"; options: RequestOptions }
  | { mode: "delegation"; challenge: string; changeDigest: string };

/**
 * Singleton Hub Durable Object (v7 §3, addendum 2026-12-16).
 *
 * Owns SQLite primary data, the machine registry, the content-addressed
 * reported tool-list cache, scoped per-run RPC credentials, machine notes,
 * shared usage marks, and the typed repository consumed by internal RPC
 * callers (Worker routes, Bot DO, routines/MCP, and the WSS broker).
 */
export class HubDO extends DurableObject<Env> {
  private readonly store: HubStore;
  private readonly proofs: PasskeyProofService;
  private readonly routines: RoutineScheduler;
  private readonly chatGptDevice: ChatGptDeviceLoginService;
  private readonly connectorStore: ConnectorStore;
  private readonly connectors: ConnectorService;
  private readonly secretRequests: SecretStore;
  private readonly secrets: SecretService;
  private readonly deck: DeckStore;
  private readonly push: PushService;
  private readonly runTokens: RunTokenService;
  private readonly updates: RemoteUpdateStore;
  private readonly releases: ReleaseFeed;
  private readonly screenLeases: ScreenLeaseStore;
  private screenWakeupFlush: Promise<void> | null = null;
  private alarmRefresh: Promise<void> = Promise.resolve();
  private testNowOverride: number | null = null;
  private failNextApprovalReads = 0;
  private appRetryBaseMs = 200;
  private appWatchRpcDelayMs = 0;
  private machineDeadlineGraceMs = DEADLINE_GRACE_MS;
  private readonly pendingCalls = new Map<string, PendingCall>();
  private readonly appStates = new Map<string, AppSocketState>();
  private schemaInfo: InitializeSchemaResult = {
    version: 0,
    fts5: false,
    appliedVersions: [],
  };

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    const transactionSync = <T>(fn: () => T): T => ctx.storage.transactionSync(fn);
    this.store = new HubStore(ctx.storage.sql, {
      transactionSync,
      now: () => this.now(),
    });
    this.proofs = new PasskeyProofService(this.store, () => this.now());
    const connectorStore = new ConnectorStore(ctx.storage.sql, { transactionSync });
    this.connectorStore = connectorStore;
    this.connectors = new ConnectorService(connectorStore, env, {
      getApproval: (id) => this.store.getApproval(id),
      claimApprovalUse: (id) => this.store.claimApprovalUse(id),
      claimAccessProof: (proof, expectedChangeDigest, at) =>
        this.store.claimAccessProof(proof, expectedChangeDigest, at),
      transactionSync,
    });
    this.secretRequests = new SecretStore(ctx.storage.sql, () => this.now());
    this.secrets = new SecretService({
      requests: this.secretRequests,
      hub: this.store,
      connectors: this.connectors,
      connectorStore,
      env,
      now: () => this.now(),
      transactionSync,
    });
    this.deck = new DeckStore(ctx.storage.sql, this.store, () => this.now(), transactionSync);
    this.push = new PushService({
      store: this.store,
      env,
      now: () => this.now(),
      waitUntil: (promise) => ctx.waitUntil(promise),
    });
    this.routines = new RoutineScheduler({
      store: this.store,
      env,
      storage: ctx.storage,
      now: () => this.now(),
      notifyOutcome: (input) => {
        this.push.scheduleRunOutcome(input);
        this.pruneMachineCalls();
        void this.refreshAlarm().catch(() => undefined);
      },
    });
    this.chatGptDevice = new ChatGptDeviceLoginService({
      store: this.store,
      env,
      now: () => this.now(),
    });
    this.runTokens = new RunTokenService({ sql: ctx.storage.sql });
    this.screenLeases = new ScreenLeaseStore(ctx.storage.sql, {
      transactionSync,
      now: () => this.now(),
    });
    this.updates = new RemoteUpdateStore(ctx.storage.sql, () => this.now());
    this.releases = new ReleaseFeed(
      ctx.storage,
      () => {
        const configured = env.UPDATE_FEED_URL?.trim();
        if (configured === "off") return null;
        return configured || DEFAULT_UPDATE_FEED_URL;
      },
      () => this.now(),
      (task) => ctx.waitUntil(task),
    );
    ctx.blockConcurrencyWhile(async () => {
      const oldSoulApprovals = this.pendingSoulApprovals();
      this.schemaInfo = initializeSchema(ctx.storage.sql, { transactionSync });
      await this.releases.load();
      this.store.purgeDeletedMemories(this.now() - MEMORY_RETENTION_MS);
      this.store.purgeRoutineHistory(this.now() - MEMORY_RETENTION_MS);
      this.pruneMachineCalls();
      this.restorePendingCalls();
      this.processScreenLeaseExpiries();
      this.push.resumePending();
      this.announcePasskeyEvents();
      await this.refreshAlarm();
      this.scheduleScreenWakeups();
      if (oldSoulApprovals.length > 0) ctx.waitUntil(this.announceClosedApprovals(oldSoulApprovals));
    });
    ctx.setWebSocketAutoResponse(
      new WebSocketRequestResponsePair(AUTO_PING_REQUEST, AUTO_PONG_RESPONSE),
    );
    // Hibernation preserves accepted sockets and attachments, not sync state.
    // An unsynced socket has no catch-up snapshot to resume; force a reconnect.
    this.closeUnsyncedAppSockets();
  }

  /** Soul proposals the v23 migration is about to cancel; empty ever after. */
  private pendingSoulApprovals(): Array<{ id: string; botId: string }> {
    try {
      return this.ctx.storage.sql
        .exec<{ id: string; bot_id: string }>(
          "SELECT id, bot_id FROM approvals WHERE kind = 'soul' AND status = 'pending'",
        )
        .toArray()
        .map((row) => ({ id: row.id, botId: row.bot_id }));
    } catch {
      return []; // A new or very old database has no such column yet.
    }
  }

  /** Tells bots and open chats that those cards are closed. Reloading shows the same. */
  private async announceClosedApprovals(
    approvals: ReadonlyArray<{ id: string; botId: string }>,
  ): Promise<void> {
    for (const { id, botId } of approvals) {
      this.push.dropApproval(id);
      this.broadcastInbox(botId);
      const bot = this.env.BOT.get(this.env.BOT.idFromName(botId)) as unknown as {
        applyApprovalDecision(botId: string, approvalId: string): Promise<void>;
      };
      await bot.applyApprovalDecision(botId, id).catch(() => undefined);
    }
  }

  private get hubId(): string {
    return this.env.HUB_ID ?? DEFAULT_HUB_ID;
  }

  now(): number {
    return this.testNowOverride ?? Date.now();
  }

  setTestNow(now: number | null): void {
    this.testNowOverride = now;
  }

  async alarm(): Promise<void> {
    this.restorePendingCalls();
    await this.routines.alarm();
    await this.chatGptDevice.alarm();
    this.expireUnauthenticatedNodeSockets();
    this.expireStaleNodeSockets();
    this.expireMachineUpdates();
    this.processScreenLeaseExpiries();
    this.pruneMachineCalls();
    if (this.screenWakeupFlush) await this.screenWakeupFlush.catch(() => undefined);
    for (let batch = 0; batch < 100 && this.screenLeases.listDueWakeups(1).length > 0; batch += 1) {
      await this.drainDueScreenWakeups();
    }
    await this.refreshAlarm();
    this.scheduleScreenWakeups();
  }

  setMachineDeadlineGraceForTests(ms: number | null): void {
    this.machineDeadlineGraceMs =
      typeof ms === "number" && Number.isFinite(ms) && ms >= 0 ? ms : DEADLINE_GRACE_MS;
  }

  private isUnauthenticatedNodeSocket(att: NodeWsAttachment): boolean {
    return att.stage === "awaiting_hello" || att.stage === "awaiting_auth";
  }

  private openUnauthenticatedNodeSockets(): Array<{ ws: WebSocket; att: NodeWsAttachment }> {
    const sockets: Array<{ ws: WebSocket; att: NodeWsAttachment }> = [];
    for (const ws of this.ctx.getWebSockets("node")) {
      if (ws.readyState !== 1) continue;
      const att = this.getAttachment(ws);
      if (this.isUnauthenticatedNodeSocket(att)) sockets.push({ ws, att });
    }
    return sockets;
  }

  private nextUnauthenticatedDeadline(): number | null {
    let earliest: number | null = null;
    for (const { att } of this.openUnauthenticatedNodeSockets()) {
      const deadline = att.connectedAt + NODE_HANDSHAKE_TIMEOUT_MS;
      if (earliest === null || deadline < earliest) earliest = deadline;
    }
    return earliest;
  }

  private hasConnectedAppViewer(): boolean {
    for (const ws of this.ctx.getWebSockets("app")) {
      if (ws.readyState !== 1) continue;
      if (this.getAppAttachment(ws)) return true;
    }
    return false;
  }

  private machineHasActiveCall(machineId: string): boolean {
    const row = this.ctx.storage.sql
      .exec<{ one: number }>(
        "SELECT 1 AS one FROM machine_calls WHERE machine_id = ? AND status = 'dispatching' LIMIT 1",
        machineId,
      )
      .toArray()[0];
    return row !== undefined;
  }

  /**
   * Wake the Hub when an authenticated node socket leaves the presence
   * window, but only while something observes or depends on its presence:
   * a connected app viewer, an in-flight call, or a screen lease/waiter.
   * Healthy idle nodes need no alarm; stale or closed sockets still get one
   * cleanup pass. Presence reads themselves are computed from the clock.
   */
  private nextNodePresenceDeadline(): number | null {
    const now = Date.now();
    const hasViewer = this.hasConnectedAppViewer();
    let earliest: number | null = null;
    for (const ws of this.ctx.getWebSockets("node")) {
      const att = this.getAttachment(ws);
      if (att.stage !== "authenticated") continue;
      if (ws.readyState !== 1) {
        if (earliest === null || now < earliest) earliest = now;
        continue;
      }
      const heardAt = this.lastHeardAt(ws, att);
      const stale = now - heardAt >= MACHINE_ONLINE_WINDOW_MS;
      const needed =
        hasViewer ||
        (att.machineId !== undefined &&
          (this.machineHasActiveCall(att.machineId) ||
            this.screenLeases.hasPresenceDependency(att.machineId)));
      if (!stale && !needed) continue;
      const deadline = stale ? now : heardAt + MACHINE_ONLINE_WINDOW_MS;
      if (earliest === null || deadline < earliest) earliest = deadline;
    }
    return earliest;
  }

  private closeUnauthenticatedSocket(ws: WebSocket, att: NodeWsAttachment, reason: string): void {
    this.setAttachment(ws, { ...att, stage: "unauthenticated_closed" });
    try {
      ws.close(1008, reason);
    } catch {
      // Socket may already be closing.
    }
  }

  private expireUnauthenticatedNodeSockets(): void {
    const now = this.now();
    for (const ws of this.ctx.getWebSockets("node")) {
      if (ws.readyState !== 1) continue;
      const att = this.getAttachment(ws);
      if (!this.isUnauthenticatedNodeSocket(att)) continue;
      if (now - att.connectedAt >= NODE_HANDSHAKE_TIMEOUT_MS) {
        this.closeUnauthenticatedSocket(ws, att, "handshake_timeout");
      }
    }
  }

  /**
   * Drop authenticated sockets whose heartbeats stopped (sleep, lost network)
   * after the online window and tell connected browsers the computer is gone.
   * lastSeen is the last frame actually heard, not the expiry time.
   */
  private expireStaleNodeSockets(): void {
    const now = Date.now();
    const expired = new Map<string, number>();
    for (const ws of this.ctx.getWebSockets("node")) {
      const att = this.getAttachment(ws);
      if (att.stage !== "authenticated" || !att.machineId) continue;
      const notOpen = ws.readyState !== 1;
      const heardAt = notOpen
        ? Math.max(att.lastHeartbeatAt, att.connectedAt)
        : this.lastHeardAt(ws, att);
      if (!notOpen && now - heardAt < MACHINE_ONLINE_WINDOW_MS) continue;
      this.setAttachment(ws, { ...att, stage: "expired" });
      expired.set(att.machineId, Math.max(expired.get(att.machineId) ?? heardAt, heardAt));
      this.failPendingCallsForConnection(att.connectionId, "machine heartbeat lost");
      if (notOpen) continue;
      try {
        ws.close(1001, "heartbeat_timeout");
      } catch {
        // Socket may already be closing.
      }
    }
    for (const [machineId, heardAt] of expired) {
      let presence: { online: boolean; lastSeen: number | null } = {
        online: false,
        lastSeen: heardAt,
      };
      try {
        const record = this.store.getMachine(machineId);
        if (!record) continue;
        const lastSeen = record.lastSeen === null ? heardAt : Math.max(record.lastSeen, heardAt);
        this.store.updateMachineRuntime(machineId, { lastSeen });
        const updated = this.store.getMachine(machineId) ?? record;
        presence = this.getMachinePresence(updated, now);
      } catch {
        // Machine may have been removed while the socket was stale.
      }
      this.queueMachineStatus(machineId, presence);
      if (!presence.online) {
        const changed = this.screenLeases.markMachineOffline(machineId);
        this.broadcastScreenLeaseChanges(changed);
      }
    }
  }

  private machineCallFallbackDeadline(createdAt: number): number {
    return createdAt + MACHINE_CALL_FALLBACK_DEADLINE_MS + this.machineDeadlineGraceMs;
  }

  /**
   * Arms one Durable Object alarm for the earliest routine or unauthenticated
   * node handshake deadline. This lets the Hub hibernate between alarms and
   * avoids in-memory timers that would keep it awake.
   */
  private nextMachineCallDeadline(): number | null {
    const row = this.ctx.storage.sql
      .exec<{ at: number | null }>(
        `SELECT MIN(COALESCE(deadline_at, created_at + ?)) AS at
           FROM machine_calls WHERE status = 'dispatching'`,
        MACHINE_CALL_FALLBACK_DEADLINE_MS + this.machineDeadlineGraceMs,
      )
      .toArray()[0];
    return typeof row?.at === "number" ? row.at : null;
  }

  private nextCleanupDeadline(): number | null {
    const call = this.ctx.storage.sql
      .exec<{ at: number | null }>(
        "SELECT MIN(updated_at) AS at FROM machine_calls WHERE status <> 'dispatching' AND result_json IS NULL",
      )
      .toArray()[0];
    const push = this.ctx.storage.sql
      .exec<{ at: number | null }>(
        "SELECT MIN(created_at) AS at FROM push_run_notifications",
      )
      .toArray()[0];
    const candidates: number[] = [];
    if (typeof call?.at === "number") {
      candidates.push(call.at + MACHINE_CALL_RETENTION_MS + 1_000);
    }
    if (typeof push?.at === "number") {
      candidates.push(push.at + RUN_NOTIFICATION_RETENTION_MS + 1_000);
    }
    return candidates.length > 0 ? Math.min(...candidates) : null;
  }

  private async recomputeAlarm(): Promise<void> {
    const routineAt = this.routines.nextAlarmAt();
    const chatGptAt = this.chatGptDevice.nextAlarmAt();
    const handshakeAt = this.nextUnauthenticatedDeadline();
    const presenceAt = this.nextNodePresenceDeadline();
    const machineAt = this.nextMachineCallDeadline();
    const cleanupAt = this.nextCleanupDeadline();
    const updateAt = this.updates.nextDeadline();
    const screenLeaseAt = this.screenLeases.nextAlarmAt();
    const candidates = [
      routineAt,
      chatGptAt,
      handshakeAt,
      presenceAt,
      machineAt,
      cleanupAt,
      updateAt,
      screenLeaseAt,
    ].filter((value): value is number => value !== null);
    if (candidates.length === 0) {
      await this.ctx.storage.deleteAlarm();
      return;
    }
    await this.ctx.storage.setAlarm(Math.min(...candidates));
  }

  /**
   * Serialize alarm recomputation so concurrent refreshes cannot overwrite a
   * newer deadline with an older read (or a stale delete). Each call runs
   * after the previous one settles and re-reads current state.
   */
  private refreshAlarm(): Promise<void> {
    const run = this.alarmRefresh
      .catch(() => undefined)
      .then(() => this.recomputeAlarm());
    this.alarmRefresh = run;
    return run;
  }

  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);
    if (url.pathname === "/ws/node") {
      if (request.method !== "GET") {
        return new Response("Method Not Allowed", { status: 405 });
      }
      if (request.headers.get("Upgrade")?.toLowerCase() !== "websocket") {
        return new Response("Expected WebSocket upgrade", { status: 426 });
      }
      const now = this.now();
      this.expireUnauthenticatedNodeSockets();
      const waiting = this.openUnauthenticatedNodeSockets().sort(
        (a, b) => a.att.connectedAt - b.att.connectedAt,
      );
      if (waiting.length >= MAX_UNAUTHENTICATED_NODE_SOCKETS) {
        // Keep the pool bounded by evicting the oldest unauthenticated sockets
        // instead of refusing new connections, so a flood cannot lock out a
        // paired computer trying to connect. Authenticated sockets are never
        // counted or evicted.
        const evictCount = waiting.length - MAX_UNAUTHENTICATED_NODE_SOCKETS + 1;
        for (const { ws, att } of waiting.slice(0, evictCount)) {
          this.closeUnauthenticatedSocket(ws, att, "unauthenticated_limit");
        }
      }
      const pair = new WebSocketPair();
      const [client, server] = Object.values(pair) as [WebSocket, WebSocket];
      this.ctx.acceptWebSocket(server, ["node"]);
      const caps = request.headers.get(NODE_CAPS_HEADER)?.split(",") ?? [];
      this.setAttachment(server, {
        stage: "awaiting_hello",
        ...(caps.some((cap) => cap.trim() === NODE_CAP_BOT_AVATAR) ? { botAvatar: true } : {}),
        connectionId: crypto.randomUUID(),
        connectedAt: now,
        lastHeartbeatAt: now,
      });
      await this.refreshAlarm();
      return new Response(null, { status: 101, webSocket: client });
    }
    if (url.pathname === "/api/events") {
      if (request.method !== "GET") {
        return new Response("Method Not Allowed", { status: 405 });
      }
      if (request.headers.get("Upgrade")?.toLowerCase() !== "websocket") {
        return new Response("Expected WebSocket upgrade", { status: 426 });
      }
      const deviceId = request.headers.get("x-tinybot-device-id")?.trim();
      if (!deviceId) {
        return new Response("Unauthorized", { status: 401 });
      }
      const pair = new WebSocketPair();
      const [client, server] = Object.values(pair) as [WebSocket, WebSocket];
      this.ctx.acceptWebSocket(server, ["app"]);
      this.setAppAttachment(server, {
        kind: "app",
        deviceId,
        connectionId: crypto.randomUUID(),
        synced: false,
      });
      await this.refreshAlarm();
      return new Response(null, { status: 101, webSocket: client });
    }
    if (url.pathname === "/healthz") {
      return Response.json({
        ok: true,
        object: "HubDO",
        schemaVersion: this.schemaInfo.version,
        fts5: this.schemaInfo.fts5,
        cachedToolSets: countToolSets(this.ctx.storage.sql),
      });
    }
    return new Response("Not Found", { status: 404 });
  }

  /**
   * Validates an incoming thin-envelope text frame from a desktop node.
   */
  async parseNodeMessage(raw: string): Promise<Frame> {
    return parseFrameJson(raw);
  }

  // -------------------------------------------------------------------------
  // Bots & sessions
  // -------------------------------------------------------------------------

  async createBot(input: Parameters<HubStore["createBot"]>[0]): Promise<BotRecord> {
    const created = this.store.createBot(input);
    this.broadcastAppEvent({ type: "bot.created", at: this.now(), bot: toApiBot(created) });
    if (this.hasSyncedAppSockets()) {
      // Enable forwarding on the existing app stream without holding up bot
      // creation. Any event emitted while the Bot DO wakes is persisted and
      // flushed from its outbox as soon as the watch is on.
      this.reconcileBotWatch(created.id);
    }
    return created;
  }

  async getBot(botId: string): Promise<BotRecord | null> {
    return this.store.getBot(botId);
  }

  async listBots(): Promise<BotRecord[]> {
    return this.store.listBots();
  }

  async updateBot(botId: string, patch: Parameters<HubStore["updateBot"]>[1]): Promise<BotRecord> {
    return this.store.updateBot(botId, patch);
  }

  async deleteBot(botId: string): Promise<boolean> {
    const deleted = this.store.deleteBot(botId);
    if (deleted) {
      this.broadcastScreenLeaseChanges(this.screenLeases.releaseForBot(botId));
      this.scheduleScreenWakeups();
      this.broadcastAppEvent({ type: "bot.deleted", at: this.now(), botId });
      try {
        const bot = this.env.BOT.get(this.env.BOT.idFromName(botId)) as unknown as {
          deleteAllImages(botId: string): Promise<void>;
          setAppWatch(enabled: boolean): Promise<void>;
        };
        await bot.deleteAllImages(botId);
        this.ctx.waitUntil(bot.setAppWatch(false).catch(() => undefined));
        this.reconcileBotWatch(botId);
      } catch {
        // The Hub row is gone even if the Bot DO was already evicted; its
        // storage is orphaned and cannot be reached by the API again.
      }
    }
    await this.refreshAlarm();
    return deleted;
  }

  async createSession(input: Parameters<HubStore["createSession"]>[0]): Promise<SessionRecord> {
    return this.store.createSession(input);
  }

  async getSession(sessionId: string): Promise<SessionRecord | null> {
    return this.store.getSession(sessionId);
  }

  async listSessions(botId: string): Promise<SessionRecord[]> {
    return this.store.listSessions(botId);
  }

  async touchSession(sessionId: string, at?: number): Promise<SessionRecord> {
    return this.store.touchSession(sessionId, at);
  }

  async updateSessionTitle(sessionId: string, title: string): Promise<SessionRecord> {
    return this.store.updateSessionTitle(sessionId, title);
  }

  async deleteSession(sessionId: string): Promise<boolean> {
    const botId = this.store.getSession(sessionId)?.botId;
    const deleted = this.store.deleteSession(sessionId);
    if (botId) this.broadcastInbox(botId);
    return deleted;
  }

  // -------------------------------------------------------------------------
  // Deck: Inbox and Learned
  // -------------------------------------------------------------------------

  private broadcastInbox(botId: string): void {
    this.broadcastAppEvent({
      type: "inbox.changed",
      at: this.now(),
      botId,
      pending: this.deck.inboxCount(botId),
    });
  }

  async recordUnknownResult(input: UnknownResultInput): Promise<void> {
    if (!this.deck.recordUnknown(input)) return;
    // The computer may have answered between the timeout and this call.
    const outcome =
      input.target.kind === "computer" ? this.deck.callOutcome(input.runId, input.callId) : null;
    const id = unknownResultId(input.runId, input.callId);
    if (outcome === "error") this.deck.noteReportedError(id);
    if (outcome && outcome !== "error" && this.deck.settleUnknown(id, outcome)) {
      this.tellBot(input.botId, id, "applyUnknownResolution");
    } else this.broadcastInbox(input.botId);
  }

  /**
   * A real result settles the question, so the owner is not asked and nothing is
   * repeated. An error settles nothing; the owner only sees that it was reported.
   */
  private settleFromResult(botId: string, machineCallId: string): void {
    const id = this.deck.unsettledUnknownForCall(botId, machineCallId);
    const item = id ? this.deck.getUnknown(id) : null;
    if (!id || !item) return;
    const outcome = this.deck.callOutcome(item.runId, this.deck.unknownCallId(id) ?? "");
    if (item.status === "retry") {
      // Only the bot knows whether it was already told to try again.
      if (outcome === "ran") this.tellBot(botId, id, "cancelUndeliveredRetry");
      return;
    }
    if (outcome === "error") {
      this.deck.noteReportedError(id);
      this.broadcastInbox(botId);
      return;
    }
    if (!outcome || !this.deck.settleUnknown(id, outcome)) return;
    this.broadcastInbox(botId);
    this.tellBot(botId, id, "applyUnknownResolution");
  }

  /**
   * Asked by the bot before it delivers a "try again", while nothing else can.
   * Returns the call when the computer has reported that the step already ran.
   */
  async retryAlreadyRan(
    botId: string,
    id: string,
  ): Promise<{ item: ApiInboxUnknown; callId: string } | null> {
    const { known, changed } = this.deck.retryAlreadyRan(botId, id);
    if (changed) this.broadcastInbox(botId);
    return known ? this.getUnknownCall(id) : null;
  }

  private tellBot(
    botId: string,
    id: string,
    method: "applyUnknownResolution" | "cancelUndeliveredRetry",
  ): void {
    const bot = this.env.BOT.get(this.env.BOT.idFromName(botId)) as unknown as Record<
      typeof method,
      (botId: string, id: string) => Promise<unknown>
    >;
    this.ctx.waitUntil(
      (async () => {
        for (const wait of [0, 1_000, 5_000]) {
          if (wait) await new Promise((resolve) => setTimeout(resolve, wait));
          try {
            await bot[method](botId, id);
            return;
          } catch {
            // Without the note the bot still believes the result is unknown, and
            // the item is settled, so nothing can ask it to repeat the step.
          }
        }
      })(),
    );
  }

  async getUnknownResult(id: string): Promise<ApiInboxUnknown | null> {
    return this.deck.getUnknown(id);
  }

  /** For the bot only: which call in its transcript an item is about. */
  async getUnknownCall(id: string): Promise<{ item: ApiInboxUnknown; callId: string } | null> {
    const item = this.deck.getUnknown(id);
    const callId = this.deck.unknownCallId(id);
    return item && callId !== null ? { item, callId } : null;
  }

  async currentSoulChange(botId: string): Promise<SoulChange | null> {
    return this.deck.currentSoulChange(botId);
  }

  async resolveUnknownResult(
    botId: string,
    id: string,
    decision: ApiUnknownDecision,
  ): Promise<DeckResult<ApiResolveUnknownResult>> {
    const result = this.deck.resolveUnknown(botId, id, decision);
    if (!result.ok) return result;
    this.broadcastInbox(botId);
    return {
      ok: true,
      value: { item: result.value, pending: this.deck.inboxCount(botId) },
    };
  }

  async listInbox(input: Parameters<DeckStore["listInbox"]>[0]): Promise<ApiInboxPage> {
    return this.deck.listInbox(input);
  }

  async listLearned(input: Parameters<DeckStore["listLearned"]>[0]): Promise<ApiLearnedPage> {
    return this.deck.listLearned(input);
  }

  async applySoulChange(
    input: Parameters<DeckStore["applySoulChange"]>[0],
  ): Promise<ReturnType<DeckStore["applySoulChange"]>> {
    return this.deck.applySoulChange(input);
  }

  async undoSoulChange(
    botId: string,
    id: string,
  ): Promise<ReturnType<DeckStore["undoSoulChange"]>> {
    return this.deck.undoSoulChange(botId, id);
  }

  // -------------------------------------------------------------------------
  // Pins, machines & access
  // -------------------------------------------------------------------------

  async pinMachine(botId: string, machineId: string): Promise<BotRecord> {
    return this.store.pinMachine(botId, machineId);
  }

  async unpinMachine(botId: string): Promise<BotRecord> {
    return this.store.unpinMachine(botId);
  }

  async createPairingCode(
    input: Parameters<HubStore["createPairingCode"]>[0],
    auth: AccessProofInput,
  ): Promise<HubOutcome<PairingCodeRecord>> {
    return this.outcome(async () => {
      const expectedDigest = await accessChangeDigest(pairingCodeSpec());
      const proof = await this.proofs.verifyAccessChange({
        deviceId: auth.deviceId,
        changeDigest: expectedDigest,
        proof: auth.proof,
        site: auth.site,
      });
      return this.store.createPairingCode(input, proof, expectedDigest);
    });
  }

  async consumePairingCode(codeHash: string, at?: number): Promise<PairingCodeRecord> {
    return this.store.consumePairingCode(codeHash, at);
  }

  async pairMachine(input: Parameters<HubStore["pairMachine"]>[0]): Promise<MachineRecord> {
    const machine = this.store.pairMachine(input);
    this.broadcastAppEvent({ type: "machines.changed", at: this.now() });
    return machine;
  }

  async getMachine(machineId: string): Promise<MachineRecord | null> {
    return this.store.getMachine(machineId);
  }

  async getMachineByName(name: string): Promise<MachineRecord | null> {
    return this.store.getMachineByName(name);
  }

  async listMachines(): Promise<MachineRecord[]> {
    return this.store.listMachines();
  }

  async approveMachine(
    machineId: string,
    input: Parameters<HubStore["approveMachine"]>[1] = {},
  ): Promise<MachineRecord> {
    const machine = this.store.approveMachine(machineId, input);
    this.broadcastAppEvent({ type: "machines.changed", at: this.now() });
    return machine;
  }

  async renameMachine(machineId: string, name: string): Promise<MachineRecord> {
    const machine = this.store.renameMachine(machineId, name);
    this.broadcastAppEvent({ type: "machines.changed", at: this.now() });
    return machine;
  }

  async revokeMachine(machineId: string): Promise<MachineRecord> {
    const revoked = this.store.revokeMachine(machineId);
    this.disconnectRevokedMachine(revoked);
    this.broadcastAppEvent({ type: "machines.changed", at: this.now() });
    return revoked;
  }

  async tryRemoveMachine(
    machineId: string,
  ): Promise<
    { ok: true; machine: MachineRecord } | { ok: false; code: string; error: string }
  > {
    try {
      const revoked = this.store.revokeMachine(machineId);
      this.disconnectRevokedMachine(revoked);
      this.broadcastAppEvent({ type: "machines.changed", at: this.now() });
      return { ok: true, machine: revoked };
    } catch (error) {
      if (error instanceof HubError) {
        return { ok: false, code: error.code, error: error.message };
      }
      throw error;
    }
  }

  async tryRenameMachine(
    machineId: string,
    name: string,
  ): Promise<
    { ok: true; machine: MachineRecord } | { ok: false; code: string; error: string }
  > {
    try {
      const machine = this.store.renameMachine(machineId, name);
      this.broadcastAppEvent({ type: "machines.changed", at: this.now() });
      return { ok: true, machine };
    } catch (error) {
      if (error instanceof HubError) {
        return { ok: false, code: error.code, error: error.message };
      }
      throw error;
    }
  }

  private disconnectRevokedMachine(revoked: MachineRecord): void {
    this.failPendingCallsForMachine(revoked.id, `machine ${revoked.name} was removed`);
    this.broadcastScreenLeaseChanges(this.screenLeases.releaseMachine(revoked.id, "revoked"));
    this.scheduleScreenWakeups();
    const frame: RevokedFrame = { t: "revoked", m: revoked.id };
    for (const ws of this.ctx.getWebSockets("node")) {
      const att = this.getAttachment(ws);
      if (att.stage === "authenticated" && att.machineId === revoked.id) {
        try {
          ws.send(serializeFrame(frame));
        } catch {
          // Socket may already be closing.
        }
        this.setAttachment(ws, { ...att, stage: "superseded" });
        ws.close(1008, "machine_revoked");
      }
    }
  }

  async setMachineAllowedBots(
    machineId: string,
    botIds: readonly string[] | null,
  ): Promise<{ machine: MachineRecord; clearedPins: Array<{ botId: string; machineId: string }> }> {
    const result = this.store.setMachineAllowedBots(machineId, botIds);
    if (result.machine.bots !== null) {
      this.broadcastScreenLeaseChanges(
        this.screenLeases.revokeDisallowedBots(machineId, result.machine.bots),
      );
      this.scheduleScreenWakeups();
      void this.refreshAlarm().catch(() => undefined);
    }
    return result;
  }

  async hasMachineAccess(machineId: string, botId: string): Promise<boolean> {
    return this.store.hasMachineAccess(machineId, botId);
  }

  // -------------------------------------------------------------------------
  // Tool-set cache, capabilities & ordering
  // -------------------------------------------------------------------------

  async upsertToolSet(hash: string, tools: readonly ToolDescriptor[]): Promise<RpcStoredToolSet> {
    return this.store.upsertToolSet(hash, tools) as unknown as RpcStoredToolSet;
  }

  async getToolSet(hash: string): Promise<RpcStoredToolSet | null> {
    return this.store.getToolSet(hash) as unknown as RpcStoredToolSet | null;
  }

  async reportMachineTools(
    machineId: string,
    hash: string,
    tools: readonly ToolDescriptor[],
  ): Promise<{ machine: MachineRecord; toolSet: RpcStoredToolSet }> {
    const result = this.store.reportMachineTools(machineId, hash, tools);
    return {
      machine: result.machine,
      toolSet: result.toolSet as unknown as RpcStoredToolSet,
    };
  }

  async touchMachine(machineId: string, at?: number): Promise<MachineRecord> {
    return this.store.touchMachine(machineId, at);
  }

  async getMachineCapabilities(machineId: string): Promise<MachineCapabilities> {
    return this.store.getMachineCapabilities(machineId);
  }

  async listMachinesForBot(botId: string): Promise<MachineForBot[]> {
    return this.store.listMachinesForBot(botId);
  }

  // -------------------------------------------------------------------------
  // Machine notes
  // -------------------------------------------------------------------------

  async listMachineNotes(machineId: string, requestingBotId: string): Promise<MachineNoteRecord[]> {
    return this.store.listMachineNotes(machineId, requestingBotId);
  }

  async addMachineNote(
    machineId: string,
    authorBotId: string,
    text: string,
    at?: number,
  ): Promise<MachineNoteRecord> {
    return this.store.addMachineNote(machineId, authorBotId, text, at);
  }

  // -------------------------------------------------------------------------
  // Shared usage marks (multi-bot, non-blocking)
  // -------------------------------------------------------------------------

  async setUsageMark(input: {
    machineId: string;
    botId: string;
    sessionId: string;
    runId: string;
    state: UsageMarkState;
    summary?: string | null;
    updatedAt?: number;
  }): Promise<UsageMarkRecord> {
    return this.store.setUsageMark(input);
  }

  async clearUsageMark(machineId: string, botId: string, runId?: string): Promise<boolean> {
    return this.store.clearUsageMark(machineId, botId, runId);
  }

  async getUsageMark(machineId: string, botId: string): Promise<UsageMarkRecord | null> {
    return this.store.getUsageMark(machineId, botId);
  }

  async listUsageMarks(
    machineId?: string,
    filter: { botId?: string } = {},
  ): Promise<UsageMarkRecord[]> {
    return this.store.listUsageMarks(machineId, filter);
  }

  // -------------------------------------------------------------------------
  // Per-computer screen leases (PR 1 of 2)
  // -------------------------------------------------------------------------

  private screenToolMeta(
    machine: MachineRecord,
    toolName: string,
  ): { known: boolean; isScreen: boolean; readonly: boolean } {
    if (!machine.toolsHash) return { known: false, isScreen: false, readonly: false };
    const toolSet = this.store.getToolSet(machine.toolsHash);
    if (!toolSet) return { known: false, isScreen: false, readonly: false };
    const descriptor = toolSet.tools.find((entry) => entry.def.name === toolName);
    if (!descriptor) return { known: false, isScreen: false, readonly: false };
    return { known: true, isScreen: descriptor.kind === "screen", readonly: descriptor.readonly };
  }

  private broadcastScreenLeaseChanges(machineIds: readonly string[]): void {
    const at = this.now();
    for (const machineId of new Set(machineIds)) {
      this.broadcastAppEvent({
        type: "screen.lease",
        at,
        machineId,
        holder: this.screenLeases.getLease(machineId),
      });
    }
  }

  private processScreenLeaseExpiries(): void {
    const changed = this.screenLeases.processExpiries();
    if (changed.length > 0) this.broadcastScreenLeaseChanges(changed);
  }

  private completeScreenInflight(callId: string, readonlyOk: boolean): void {
    const changed = this.screenLeases.completeInflight(callId, { readonlyOk });
    if (changed.length > 0) {
      this.broadcastScreenLeaseChanges(changed);
    }
    this.scheduleScreenWakeups();
  }

  private scheduleScreenWakeups(): void {
    if (this.screenWakeupFlush) return;
    const pending = this.screenLeases.listDueWakeups(1);
    if (pending.length === 0) return;
    const flush = this.flushScreenWakeups().finally(() => {
      this.screenWakeupFlush = null;
    });
    this.screenWakeupFlush = flush;
    this.ctx.waitUntil(flush.catch(() => undefined));
  }

  private async drainDueScreenWakeups(): Promise<void> {
    const wakeups = this.screenLeases.listDueWakeups(50);
    for (const wakeup of wakeups) {
      try {
        const bot = this.env.BOT.get(this.env.BOT.idFromName(wakeup.botId)) as unknown as {
          onScreenLeaseWake(wakeup: ScreenWakeupRecord): Promise<{ delivered: boolean; gone?: boolean }>;
        };
        const ack = await bot.onScreenLeaseWake(wakeup);
        if (ack?.gone) {
          this.screenLeases.deleteWakeupsForRun({
            botId: wakeup.botId,
            sessionId: wakeup.sessionId,
            runId: wakeup.runId,
          });
        } else if (ack?.delivered) {
          this.screenLeases.deleteWakeup(wakeup.id);
        } else {
          this.screenLeases.recordWakeupFailure(wakeup.id);
        }
      } catch {
        // Exponential backoff up to 5 minutes so an unreachable bot never storms alarms.
        this.screenLeases.recordWakeupFailure(wakeup.id);
      }
    }
  }

  private async flushScreenWakeups(): Promise<void> {
    await this.drainDueScreenWakeups();
    await this.refreshAlarm().catch(() => undefined);
  }

  setScreenLeaseTimersForTests(timers: {
    idleMs?: number | null;
    waitTimeoutMs?: number | null;
    offlineGraceMs?: number | null;
  }): void {
    this.screenLeases.setTimersForTests(timers);
    void this.refreshAlarm().catch(() => undefined);
  }

  async flushScreenLeaseAlarmForTests(): Promise<void> {
    this.processScreenLeaseExpiries();
    await this.flushScreenWakeups();
    await this.refreshAlarm();
  }

  async acquireScreenLease(input: {
    machineId: string;
    botId: string;
    sessionId: string;
    runId: string;
    toolName: string;
  }): Promise<HubAcquireScreenLeaseResult> {
    const machine = this.store.getMachine(input.machineId);
    if (!machine) {
      return {
        status: "unavailable",
        code: "machine_not_found",
        error: `machine ${input.machineId} does not exist`,
      };
    }
    if (machine.state === "revoked") {
      return {
        status: "unavailable",
        code: "machine_revoked",
        error: `machine ${machine.name} was removed`,
      };
    }
    if (this.store.getBot(input.botId)?.computerMode === "none") {
      return {
        status: "unavailable",
        code: "machine_access_denied",
        error: "No computer is selected for this bot.",
      };
    }
    if (!this.store.hasMachineAccess(input.machineId, input.botId)) {
      return {
        status: "unavailable",
        code: "machine_access_denied",
        error: `bot ${input.botId} is not allowed on machine ${machine.name}`,
      };
    }
    const now = this.now();
    const socket = this.findOnlineSocket(input.machineId, now);
    if (!socket) {
      const presence = this.getMachinePresence(machine, now);
      return {
        status: "unavailable",
        code: "machine_offline",
        error: `machine ${machine.name} is offline`,
        lastSeen: presence.lastSeen,
      };
    }
    if (machine.paused) {
      return {
        status: "unavailable",
        code: "machine_paused",
        error: `machine ${machine.name} is paused`,
      };
    }
    const result = this.screenLeases.acquire(input);
    this.broadcastScreenLeaseChanges(result.changedMachines);
    this.scheduleScreenWakeups();
    await this.refreshAlarm().catch(() => undefined);
    return result;
  }

  async renewScreenLease(input: {
    machineId: string;
    botId: string;
    sessionId: string;
    runId: string;
    fence: number;
  }): Promise<{ ok: boolean; idleExpiresAt?: number; needsLook?: boolean }> {
    const result = this.screenLeases.renew(input);
    await this.refreshAlarm().catch(() => undefined);
    return result;
  }

  async releaseScreenForRun(
    input: ScreenLeaseRun & { ended?: boolean; reason?: "finished" | "stopped" | "expired" },
  ): Promise<void> {
    if (input.ended) {
      const closed = this.store.endStepGrantsForRun(input.runId, input.reason ?? "finished");
      for (const item of closed) {
        this.push.dropApproval(item.id);
        this.broadcastInbox(item.botId);
      }
    }
    const changed = this.screenLeases.releaseForRun(input);
    this.broadcastScreenLeaseChanges(changed);
    this.scheduleScreenWakeups();
    await this.refreshAlarm().catch(() => undefined);
  }

  async activateStepGrant(approvalId: string): Promise<ApprovalRecord | null> {
    return this.store.activateStepGrant(approvalId);
  }

  async endStepGrantsForRun(
    runId: string,
    reason: "finished" | "stopped" | "expired" = "finished",
  ): Promise<void> {
    const closed = this.store.endStepGrantsForRun(runId, reason);
    for (const item of closed) {
      this.push.dropApproval(item.id);
      this.broadcastInbox(item.botId);
    }
  }

  async releaseScreenHeldForRun(input: ScreenLeaseRun): Promise<void> {
    const changed = this.screenLeases.releaseHeldForRun(input);
    this.broadcastScreenLeaseChanges(changed);
    this.scheduleScreenWakeups();
    await this.refreshAlarm().catch(() => undefined);
  }

  async releaseScreenIfMatch(input: ScreenLeaseRun & { machineId: string; fence: number }): Promise<void> {
    const changed = this.screenLeases.releaseIfMatch(
      input.machineId,
      { botId: input.botId, sessionId: input.sessionId, runId: input.runId },
      input.fence,
    );
    this.broadcastScreenLeaseChanges(changed);
    this.scheduleScreenWakeups();
    await this.refreshAlarm().catch(() => undefined);
  }

  async clearStaleScreenLeases(botId: string, activeRunIds: readonly string[]): Promise<void> {
    const changed = this.screenLeases.clearStaleForBot(botId, activeRunIds);
    this.broadcastScreenLeaseChanges(changed);
    this.scheduleScreenWakeups();
    await this.refreshAlarm().catch(() => undefined);
  }

  async getScreenWaitStatus(input: ScreenLeaseRun & { machineId: string }): Promise<ScreenWaitStatus> {
    return this.screenLeases.getWaitStatus(input.machineId, {
      botId: input.botId,
      sessionId: input.sessionId,
      runId: input.runId,
    });
  }

  async getScreenLease(machineId: string): Promise<ApiScreenLeaseHolder | null> {
    return this.screenLeases.getLease(machineId);
  }

  async listScreenLeases(): Promise<Array<{ machineId: string; holder: ApiScreenLeaseHolder }>> {
    return [...this.screenLeases.listLeases().entries()].map(([machineId, holder]) => ({
      machineId,
      holder,
    }));
  }

  // -------------------------------------------------------------------------
  // Scoped per-run Bot DO → Hub DO credentials
  // -------------------------------------------------------------------------

  async issueRunToken(input: IssueRunTokenInput): Promise<string> {
    return this.runTokens.issueRunToken(input);
  }

  async verifyRunToken(
    token: string,
    requirements: VerifyRunTokenRequirements,
  ): Promise<VerifiedRunToken> {
    const verified = await this.runTokens.verifyRunToken(token, requirements);
    if (requirements.machineId !== undefined) {
      const allowed = await this.hasMachineAccess(
        requirements.machineId,
        requirements.requiredBotId,
      );
      if (!allowed) {
        throw new RunTokenError(
          "machine_not_allowed",
          "bot no longer has access to the requested machine",
        );
      }
    }
    return verified;
  }

  // -------------------------------------------------------------------------
  // Devices & invites (ready for P1-1 Worker auth routes)
  // -------------------------------------------------------------------------

  async createDevice(input: Parameters<HubStore["createDevice"]>[0]): Promise<DeviceRecord> {
    const device = this.store.createDevice(input);
    this.announcePasskeyEvents();
    return device;
  }
  async getDevice(deviceId: string): Promise<DeviceRecord | null> {
    return this.store.getDevice(deviceId);
  }

  async listDevices(): Promise<DeviceRecord[]> {
    return this.store.listDevices();
  }

  /** Uses up the sign-in code and saves the device together. Null when refused. */
  async signInDevice(
    input: Parameters<HubStore["signInDevice"]>[0],
  ): Promise<HubOutcome<DeviceRecord | null>> {
    const signedIn = await this.outcome(() => this.store.signInDevice(input));
    this.announcePasskeyEvents();
    return signedIn;
  }

  /** The deploy-side way back in; see HubStore.resetPasskeys. */
  async resetPasskeys(
    input: Parameters<HubStore["resetPasskeys"]>[0],
  ): Promise<ReturnType<HubStore["resetPasskeys"]>> {
    const reset = this.store.resetPasskeys(input);
    if (!reset) return null;
    // A bot that was about to use one of these hears that it has to ask again.
    this.ctx.waitUntil(this.announceClosedApprovals(reset.closedApprovals));
    await this.refreshAlarm();
    return reset;
  }

  async getDeviceByTokenHash(tokenHash: string): Promise<DeviceRecord | null> {
    return this.store.getDeviceByTokenHash(tokenHash);
  }

  async touchDevice(deviceId: string, at?: number): Promise<DeviceRecord> {
    return this.store.touchDevice(deviceId, at);
  }

  /** Signs out the device that asks. Others need applyPasskeyChange. */
  async signOutThisDevice(
    deviceId: string,
    input?: Parameters<HubStore["signOutThisDevice"]>[1],
  ): Promise<HubOutcome<DeviceRecord>> {
    return this.outcome(() => this.store.signOutThisDevice(deviceId, input));
  }

  /** Expected failures as values: a thrown error loses its class over RPC. */
  private async outcome<T>(run: () => Promise<T> | T): Promise<HubOutcome<T>> {
    try {
      return { ok: true, result: await run() };
    } catch (error) {
      if (error instanceof HubError) {
        return { ok: false, code: error.code, error: error.message };
      }
      throw error;
    }
  }

  async createDeviceInvite(
    input: Parameters<HubStore["createDeviceInvite"]>[0],
  ): Promise<DeviceInviteRecord> {
    return this.store.createDeviceInvite(input);
  }

  async consumeDeviceInvite(codeHash: string, at?: number): Promise<DeviceInviteRecord> {
    return this.store.consumeDeviceInvite(codeHash, at);
  }

  /** Null on missing, used or expired invite; avoids throwing across RPC. */
  // -------------------------------------------------------------------------
  // Passkeys and WebAuthn challenges
  // -------------------------------------------------------------------------

  async getPasskey(passkeyId: string): Promise<PasskeyRecord | null> {
    return this.store.getPasskey(passkeyId);
  }

  async getPasskeyByCredentialId(credentialId: string): Promise<PasskeyRecord | null> {
    return this.store.getPasskeyByCredentialId(credentialId);
  }

  async listPasskeys(): Promise<PasskeyRecord[]> {
    return this.store.listPasskeys();
  }

  async countPasskeys(): Promise<number> {
    return this.store.countPasskeys();
  }

  async usableDelegationIds(deviceId: string): Promise<string[]> {
    return this.store.usableDelegationIds(deviceId);
  }

  async passkeyStep(deviceId: string): Promise<ApiPasskeyStep | null> {
    return this.store.passkeyStepFor(deviceId);
  }

  /** Saves the passkey, or returns the check an existing passkey must pass. */
  async addPasskey(input: Parameters<PasskeyProofService["addPasskey"]>[0]) {
    const added = await this.outcome(() => this.proofs.addPasskey(input));
    this.announcePasskeyEvents();
    return added;
  }

  async beginPasskeyChange(input: Parameters<PasskeyProofService["beginChange"]>[0]) {
    return this.outcome(() => this.proofs.beginChange(input));
  }

  /** The one way to change passkeys or their settings once one exists. */
  async applyPasskeyChange(
    input: Parameters<PasskeyProofService["applyChange"]>[0],
  ): Promise<HubOutcome<PasskeyChangeResult>> {
    const applied = await this.outcome(() => this.proofs.applyChange(input));
    if (applied.ok) {
      for (const deviceId of applied.result.signedOut) {
        await this.closeAppEventStreamsForDevice(deviceId);
      }
      // Undoing a sign-in records nothing new, but its notice changed.
      // Changing the approval window also flips the Trusted badge on other devices.
      const told = this.announcePasskeyEvents();
      if (
        !told &&
        (input.change.kind === "undo" || input.change.kind === "approval-window")
      ) {
        this.broadcastPasskeysChanged();
      }
    }
    return applied;
  }

  /**
   * Tells every device about new passkey events: open ones through the app
   * socket, the rest by push and on their next open. The store marks what was
   * told, so a restart in between loses nothing.
   */
  private announcePasskeyEvents(): boolean {
    const events = this.store.takeUnannouncedPasskeyEvents();
    if (events.length === 0) return false;
    this.broadcastPasskeysChanged();
    this.push.schedulePasskeyEvents(events);
    return true;
  }

  private broadcastPasskeysChanged(): void {
    this.broadcastAppEvent({ type: "passkeys.changed", at: this.now() });
  }

  async listPasskeyNotices(deviceId: string): Promise<ApiPasskeyNotice[]> {
    return this.store.listPasskeyNotices(deviceId);
  }

  async dismissPasskeyNotice(noticeId: string, deviceId: string): Promise<HubOutcome<null>> {
    return this.outcome(() => {
      this.store.dismissPasskeyNotice(noticeId, deviceId);
      return null;
    });
  }

  async isPasskeyRequired(): Promise<boolean> {
    return this.store.isPasskeyRequired();
  }

  async beginRequirePasskeyOff(
    input: Parameters<PasskeyProofService["beginRequirePasskeyOff"]>[0],
  ) {
    return this.outcome(() => this.proofs.beginRequirePasskeyOff(input));
  }

  async setRequirePasskey(
    input: Parameters<PasskeyProofService["setRequirePasskey"]>[0],
  ) {
    const result = await this.outcome(() => this.proofs.setRequirePasskey(input));
    if (result.ok) {
      this.announcePasskeyEvents();
    }
    return result;
  }

  async beginApprovalDelegation(input: Parameters<PasskeyProofService["beginDelegation"]>[0]) {
    return this.outcome(() => this.proofs.beginDelegation(input));
  }

  async finishApprovalDelegation(input: Parameters<PasskeyProofService["finishDelegation"]>[0]) {
    return this.outcome(() => this.proofs.finishDelegation(input));
  }

  async createWebAuthnChallenge(input: {
    challenge: string;
    purpose: WebAuthnChallengePurpose;
    deviceId?: string | null;
    expiresAt: number;
    createdAt?: number;
  }): Promise<WebAuthnChallengeRecord> {
    return this.store.createWebAuthnChallenge(input);
  }

  async consumeWebAuthnChallenge(input: {
    challenge: string;
    purpose: WebAuthnChallengePurpose;
    deviceId?: string | null;
    now?: number;
  }): Promise<ReturnType<HubStore["consumeWebAuthnChallenge"]>> {
    return this.store.consumeWebAuthnChallenge(input);
  }

  // -------------------------------------------------------------------------
  // Memories (ready for P1-4; FTS5 with LIKE fallback)
  // -------------------------------------------------------------------------

  async createMemory(input: {
    id?: string;
    scope: MemoryScope;
    botId?: string | null;
    kind: MemoryKind;
    text: string;
    canonicalText?: string;
    sourceMsgId?: string | null;
    author?: "bot" | "owner" | null;
    createdAt?: number;
  }): Promise<MemoryRecord> {
    return this.store.createMemory(input);
  }

  async getMemory(memoryId: string): Promise<MemoryRecord | null> {
    return this.store.getMemory(memoryId);
  }

  async listMemories(
    filter: Parameters<HubStore["listMemories"]>[0] = {},
  ): Promise<MemoryRecord[]> {
    return this.store.listMemories(filter);
  }

  async updateMemory(
    memoryId: string,
    patch: Parameters<HubStore["updateMemory"]>[1],
  ): Promise<MemoryRecord> {
    return this.store.updateMemory(memoryId, patch);
  }

  async deleteMemory(memoryId: string, at?: number): Promise<MemoryRecord> {
    return this.store.deleteMemory(memoryId, at);
  }

  async restoreMemory(memoryId: string): Promise<MemoryRecord> {
    return this.store.restoreMemory(memoryId);
  }

  async purgeDeletedMemories(olderThan: number): Promise<number> {
    return this.store.purgeDeletedMemories(olderThan);
  }

  async purgeRoutineHistory(olderThan: number): Promise<number> {
    return this.store.purgeRoutineHistory(olderThan);
  }

  async applyMemorySave(input: {
    callId: string;
    runId: string;
    botId: string;
    sessionId: string;
    scope: MemoryScope;
    kind: MemoryKind;
    text: string;
    replaces?: string | null;
  }): Promise<MemoryToolWriteResult> {
    return this.store.applyMemorySave(input);
  }

  async applyMemoryForget(input: {
    callId: string;
    runId: string;
    botId: string;
    sessionId: string;
    id: string;
  }): Promise<MemoryToolWriteResult> {
    return this.store.applyMemoryForget(input);
  }

  async searchMemories(
    query: string,
    filter: Parameters<HubStore["searchMemories"]>[1] = {},
  ): Promise<MemoryRecord[]> {
    return this.store.searchMemories(query, filter);
  }

  async selectPromptMemories(input: {
    botId: string;
    query: string;
    budget?: number;
  }): Promise<MemoryRecord[]> {
    return this.store.selectPromptMemories(input);
  }

  // -------------------------------------------------------------------------
  // Model connections
  // -------------------------------------------------------------------------

  async upsertModelConnection(
    input: Parameters<HubStore["upsertModelConnection"]>[0],
  ): Promise<ModelConnectionRecord> {
    return this.store.upsertModelConnection(input);
  }

  async getModelConnection(id: string): Promise<ModelConnectionRecord | null> {
    return this.store.getModelConnection(id);
  }

  async getModelConnectionSecret(id: string): Promise<string | null> {
    return this.store.getModelConnectionSecret(id);
  }

  async listModelConnections(): Promise<ModelConnectionRecord[]> {
    return this.store.listModelConnections();
  }

  async updateModelConnectionConfig(
    input: Parameters<HubStore["updateModelConnectionConfig"]>[0],
  ): Promise<ModelConnectionRecord | null> {
    return this.store.updateModelConnectionConfig(input);
  }

  async refreshModelConnectionSecretIfCurrent(
    input: Parameters<HubStore["refreshModelConnectionSecretIfCurrent"]>[0],
  ): Promise<ModelConnectionRecord | null> {
    return this.store.refreshModelConnectionSecretIfCurrent(input);
  }

  async markModelConnectionExpiredIfSecretCurrent(
    input: Parameters<HubStore["markModelConnectionExpiredIfSecretCurrent"]>[0],
  ): Promise<ModelConnectionRecord | null> {
    return this.store.markModelConnectionExpiredIfSecretCurrent(input);
  }

  async startChatGptDeviceLogin(): Promise<ApiChatGptDeviceLogin> {
    try {
      const started = await this.chatGptDevice.start();
      await this.refreshAlarm();
      return started;
    } catch (error) {
      await this.refreshAlarm();
      return {
        status: "failed",
        message:
          error instanceof Error && error.message.length > 0
            ? error.message
            : "Could not start ChatGPT sign-in. Try again.",
      };
    }
  }

  async getChatGptDeviceLoginStatus(): Promise<ChatGptDeviceStatusResult> {
    const status = this.chatGptDevice.status();
    await this.refreshAlarm();
    return status;
  }

  async cancelChatGptDeviceLogin(): Promise<ChatGptDeviceStatusResult> {
    const status = this.chatGptDevice.cancel();
    await this.refreshAlarm();
    return status;
  }

  // -------------------------------------------------------------------------
  // Routines
  // -------------------------------------------------------------------------

  async createRoutine(input: Parameters<HubStore["createRoutine"]>[0]): Promise<RoutineRecord> {
    const routine = this.store.createRoutine(input);
    await this.refreshAlarm();
    return routine;
  }

  async getRoutine(id: string): Promise<RoutineRecord | null> {
    return this.store.getRoutine(id);
  }

  async listRoutines(botId?: string): Promise<RoutineRecord[]> {
    return this.store.listRoutines(botId);
  }

  async updateRoutine(
    id: string,
    patch: Parameters<HubStore["updateRoutine"]>[1],
  ): Promise<RoutineRecord> {
    const routine = this.store.updateRoutine(id, patch);
    await this.refreshAlarm();
    return routine;
  }

  async markRoutineRun(
    id: string,
    input: Parameters<HubStore["markRoutineRun"]>[1],
  ): Promise<RoutineRecord> {
    const routine = this.store.markRoutineRun(id, input);
    await this.refreshAlarm();
    return routine;
  }

  async deleteRoutine(id: string): Promise<boolean> {
    const deleted = this.store.deleteRoutine(id);
    await this.refreshAlarm();
    return deleted;
  }

  /** Cancels or brings back a one-time task. */
  async setTaskCancelled(id: string, cancelled: boolean): Promise<DeckResult<RoutineRecord>> {
    try {
      const value = cancelled ? this.store.cancelRoutine(id) : this.store.uncancelRoutine(id);
      await this.refreshAlarm();
      return { ok: true, value };
    } catch (error) {
      if (!(error instanceof HubError)) throw error;
      return {
        ok: false,
        code: error.code === "routine_invalid" ? "task_conflict" : error.code,
        message: error.message,
      };
    }
  }

  async recordRoutineOutcome(input: {
    occurrenceKey: string;
    routineId?: string;
    runId?: string;
    status: "finished" | "failed" | "skipped" | "skipped_machine_offline";
    reason?: string | null;
  }): Promise<RoutineRecord | null> {
    const routine = this.store.finishRoutineOccurrence(input);
    await this.refreshAlarm();
    return routine;
  }

  async runRoutineNow(routineId: string): Promise<ReturnType<RoutineScheduler["runNow"]>> {
    return this.routines.runNow(routineId);
  }

  async applyRoutineCreate(
    input: Parameters<HubStore["applyRoutineCreate"]>[0],
  ): Promise<ReturnType<HubStore["applyRoutineCreate"]>> {
    const result = this.store.applyRoutineCreate(input);
    await this.refreshAlarm();
    return result;
  }

  async applyRoutineUpdate(
    input: Parameters<HubStore["applyRoutineUpdate"]>[0],
  ): Promise<ReturnType<HubStore["applyRoutineUpdate"]>> {
    const result = this.store.applyRoutineUpdate(input);
    await this.refreshAlarm();
    return result;
  }

  async applyRoutineDelete(
    input: Parameters<HubStore["applyRoutineDelete"]>[0],
  ): Promise<ReturnType<HubStore["applyRoutineDelete"]>> {
    const result = this.store.applyRoutineDelete(input);
    await this.refreshAlarm();
    return result;
  }

  async tryApplyRoutineCreate(
    input: Parameters<HubStore["applyRoutineCreate"]>[0],
  ): Promise<
    | { ok: true; result: ReturnType<HubStore["applyRoutineCreate"]> }
    | { ok: false; error: string }
  > {
    try {
      const result = this.store.applyRoutineCreate(input);
      await this.refreshAlarm();
      return { ok: true, result };
    } catch (error) {
      return {
        ok: false,
        error: error instanceof Error ? error.message : "The routine could not be created.",
      };
    }
  }

  async tryApplyRoutineUpdate(
    input: Parameters<HubStore["applyRoutineUpdate"]>[0],
  ): Promise<
    | { ok: true; result: ReturnType<HubStore["applyRoutineUpdate"]> }
    | { ok: false; error: string }
  > {
    try {
      const result = this.store.applyRoutineUpdate(input);
      await this.refreshAlarm();
      return { ok: true, result };
    } catch (error) {
      return {
        ok: false,
        error: error instanceof Error ? error.message : "The routine could not be updated.",
      };
    }
  }

  async tryApplyRoutineDelete(
    input: Parameters<HubStore["applyRoutineDelete"]>[0],
  ): Promise<
    | { ok: true; result: ReturnType<HubStore["applyRoutineDelete"]> }
    | { ok: false; error: string }
  > {
    try {
      const result = this.store.applyRoutineDelete(input);
      await this.refreshAlarm();
      return { ok: true, result };
    } catch (error) {
      return {
        ok: false,
        error: error instanceof Error ? error.message : "The routine could not be deleted.",
      };
    }
  }

  // -------------------------------------------------------------------------
  // Approvals
  // -------------------------------------------------------------------------

  async createApproval(input: Parameters<HubStore["createApproval"]>[0]): Promise<ApprovalRecord> {
    const approval = this.store.createApproval(input);
    this.push.scheduleApproval(approval);
    this.broadcastInbox(approval.botId);
    return approval;
  }

  async getApproval(id: string): Promise<ApprovalRecord | null> {
    if (this.failNextApprovalReads > 0) {
      this.failNextApprovalReads -= 1;
      throw new Error("temporary approval read failure");
    }
    return this.store.getApproval(id);
  }

  /** Test hook: fail the next N approval reads without deleting anything. */
  failNextApprovalReadsForTests(count: number): void {
    this.failNextApprovalReads = Math.max(0, Math.floor(count));
  }

  async listApprovals(
    filter: {
      runId?: string;
      status?: ApprovalStatus;
      botId?: string;
      sessionId?: string;
      connectorId?: string;
    } = {},
  ): Promise<ApprovalRecord[]> {
    return this.store.listApprovals(filter);
  }

  async resolveApproval(
    id: string,
    input: Parameters<HubStore["resolveApproval"]>[1],
  ): Promise<ApprovalRecord> {
    const resolved = this.store.resolveApproval(id, input);
    this.push.dropApproval(id);
    this.broadcastInbox(resolved.botId);
    if (resolved.kind === "step") {
      try {
        const stub = this.env.BOT.get(this.env.BOT.idFromName(resolved.botId)) as unknown as {
          applyApprovalDecision(botId: string, approvalId: string): Promise<void>;
        };
        this.ctx.waitUntil(
          stub.applyApprovalDecision(resolved.botId, resolved.id).catch(() => undefined),
        );
      } catch {
        // Bot reconciliation on next startup also wakes resolved step approvals.
      }
    }
    return resolved;
  }

  /** Idempotent cancel for step approvals so abort/stop never throws an RPC error. */
  async cancelStepApproval(id: string, resolvedAt?: number): Promise<ApprovalRecord | null> {
    const current = this.store.getApproval(id);
    if (!current || current.status !== "pending") return null;
    try {
      const resolved = this.store.resolveApproval(id, { status: "cancelled", resolvedAt });
      this.push.dropApproval(id);
      this.broadcastInbox(resolved.botId);
      return resolved;
    } catch {
      return null;
    }
  }

  /** An allow from before passkeys never runs; this records that it is closed. */
  async closeUnprovenApproval(id: string): Promise<ApprovalRecord | null> {
    return this.store.closeUnprovenApproval(id);
  }

  async beginApproval(input: Parameters<PasskeyProofService["beginApproval"]>[0]) {
    return this.outcome(() => this.proofs.beginApproval(input));
  }

  /** The one way to answer an approval. An allow needs a valid proof. */
  async decideApproval(
    input: Parameters<PasskeyProofService["decide"]>[0],
  ): Promise<HubOutcome<ApprovalRecord>> {
    return this.outcome(() => this.#decideApproval(input));
  }

  async #decideApproval(
    input: Parameters<PasskeyProofService["decide"]>[0],
  ): Promise<ApprovalRecord> {
    const resolved = await this.proofs.decide(input);
    this.push.dropApproval(resolved.id);
    this.broadcastInbox(resolved.botId);
    return resolved;
  }

  // -------------------------------------------------------------------------
  // Web Push
  // -------------------------------------------------------------------------

  async getPushConfig(
    deviceId: string,
    origin: string,
    endpoint?: string | null,
  ): Promise<ApiPushConfig> {
    return this.push.getConfig({ deviceId, origin, endpoint });
  }

  async savePushSubscription(
    deviceId: string,
    subscription: ApiPushSubscription,
    origin: string,
  ): Promise<ApiPushConfig> {
    return this.push.saveSubscription({ deviceId, subscription, origin });
  }

  removePushSubscription(deviceId: string, endpoint: string): ApiPushConfig {
    return endpoint
      ? this.push.removeSubscription(deviceId, endpoint)
      : this.push.removeAllForDevice(deviceId);
  }

  async sendTestPush(deviceId: string, origin: string): Promise<ApiPushTestResult> {
    return this.push.sendTest({ deviceId, origin });
  }

  // -------------------------------------------------------------------------
  // Remote connectors (Part of #13)
  // -------------------------------------------------------------------------

  async listConnectors(): Promise<ReturnType<ConnectorService["listConnectors"]>> {
    return this.connectors.listConnectors();
  }

  async getConnector(id: string): Promise<ReturnType<ConnectorService["getConnector"]>> {
    return this.connectors.getConnector(id);
  }

  private connectorUpdateState(id: string) {
    const current = this.connectorStore.getConnector(id);
    if (!current) {
      throw new HubError("connector_not_found", `connector ${id} does not exist`);
    }
    return {
      id: current.id,
      name: current.name,
      url: current.url,
      authKind: current.authKind,
      headerName: current.headerName,
      isBotEnabled: (botId: string) => this.connectorStore.isBotConnectorEnabled(id, botId),
    };
  }

  /**
   * Computes the exact change digest for an access-change challenge request.
   * Returns `{ widens: false }` if the change matches current Hub state or
   * only tightens access (so no passkey prompt is issued).
   */
  private async digestForAccessChange(
    change: unknown,
  ): Promise<{ widens: false } | { widens: true; digest: string }> {
    const raw = (change && typeof change === "object" ? change : {}) as Record<string, unknown>;
    const serverKey = this.env.SESSION_SIGNING_KEY;
    switch (raw.kind) {
      case "pairing-code":
        return { widens: true, digest: await accessChangeDigest(pairingCodeSpec()) };
      case "connector-create": {
        const token = normalizeConnectorToken(raw);
        const enableBotId = normalizeTrimmedField(raw.enableBotId);
        const spec = await connectorCreateChangeSpec(
          {
            name: typeof raw.name === "string" ? raw.name : "",
            url: typeof raw.url === "string" ? raw.url : "",
            authKind: raw.authKind ?? "none",
            ...(token !== undefined ? { token } : {}),
            ...(typeof raw.headerName === "string" ? { headerName: raw.headerName } : {}),
            ...(typeof raw.headerValue === "string" ? { headerValue: raw.headerValue } : {}),
            ...(enableBotId !== undefined ? { enableBotId } : {}),
          },
          serverKey,
        );
        return { widens: true, digest: await accessChangeDigest(spec) };
      }
      case "connector-update": {
        const id = typeof raw.connectorId === "string" ? raw.connectorId : "";
        if (!id) throw new HubError("connector_invalid", "invalid connector id");
        const patch: ConnectorUpdatePatch = {};
        if (Object.hasOwn(raw, "name") && typeof raw.name === "string") patch.name = raw.name;
        if (Object.hasOwn(raw, "url") && typeof raw.url === "string") patch.url = raw.url;
        if (Object.hasOwn(raw, "authKind")) patch.authKind = raw.authKind;
        const token = normalizeConnectorToken(raw);
        if (token !== undefined) {
          patch.token = token;
        }
        if (Object.hasOwn(raw, "headerName") && typeof raw.headerName === "string") {
          patch.headerName = raw.headerName;
        }
        if (
          Object.hasOwn(raw, "headerValue") &&
          typeof raw.headerValue === "string" &&
          raw.headerValue !== ""
        ) {
          patch.headerValue = raw.headerValue;
        }
        const enableBotId = normalizeTrimmedField(raw.enableBotId);
        if (enableBotId !== undefined) {
          patch.enableBotId = enableBotId;
        }
        const evaluated = await evaluateConnectorUpdate(
          this.connectorUpdateState(id),
          patch,
          serverKey,
        );
        if (!evaluated.widens) return { widens: false };
        return { widens: true, digest: await accessChangeDigest(evaluated.spec) };
      }
      case "connector-bot-enable": {
        const connectorId = typeof raw.connectorId === "string" ? raw.connectorId : "";
        const botId = typeof raw.botId === "string" ? raw.botId : "";
        if (!connectorId || !botId) {
          throw new HubError("connector_invalid", "invalid connector or bot id");
        }
        if (!this.connectorStore.getConnector(connectorId)) {
          throw new HubError("connector_not_found", `connector ${connectorId} does not exist`);
        }
        if (!this.connectorStore.botExists(botId)) {
          throw new HubError("bot_not_found", `bot ${botId} does not exist`);
        }
        if (this.connectorStore.isBotConnectorEnabled(connectorId, botId)) {
          return { widens: false };
        }
        return {
          widens: true,
          digest: await accessChangeDigest(connectorBotEnableSpec(connectorId, botId)),
        };
      }
      case "connector-tool-policy": {
        const connectorId = typeof raw.connectorId === "string" ? raw.connectorId : "";
        const botId = typeof raw.botId === "string" ? raw.botId : "";
        const toolName = typeof raw.toolName === "string" ? raw.toolName : "";
        if (!connectorId || !botId || !toolName) {
          throw new HubError("connector_invalid", "invalid connector, bot or tool name");
        }
        if (!this.connectorStore.getConnector(connectorId)) {
          throw new HubError("connector_not_found", `connector ${connectorId} does not exist`);
        }
        if (!this.connectorStore.botExists(botId)) {
          throw new HubError("bot_not_found", `bot ${botId} does not exist`);
        }
        if (!this.connectorStore.getConnectorTool(connectorId, toolName)) {
          throw new HubError(
            "connector_tool_not_found",
            `connector tool '${toolName}' does not exist`,
          );
        }
        if (this.connectorStore.getBotConnectorToolPolicy(connectorId, botId, toolName) === "allow") {
          return { widens: false };
        }
        return {
          widens: true,
          digest: await accessChangeDigest(connectorToolPolicySpec(connectorId, botId, toolName)),
        };
      }
      case "connector-sign-in": {
        const connectorId = typeof raw.connectorId === "string" ? raw.connectorId : "";
        if (!connectorId) throw new HubError("connector_invalid", "invalid connector id");
        const connector = this.connectorStore.getConnector(connectorId);
        if (!connector) {
          throw new HubError("connector_not_found", `connector ${connectorId} does not exist`);
        }
        return {
          widens: true,
          digest: await accessChangeDigest(connectorSignInSpec(connectorId, connector.url)),
        };
      }
      case "secret-fulfil": {
        const requestId = typeof raw.requestId === "string" ? raw.requestId : "";
        const values = (raw.values && typeof raw.values === "object" ? raw.values : {}) as Record<
          string,
          unknown
        >;
        return this.secrets.accessChangeDigestForFulfil(requestId, {
          values: {
            ...(typeof values.secret === "string" ? { secret: values.secret } : {}),
            ...(typeof values.modelId === "string" ? { modelId: values.modelId } : {}),
          },
          confirmOverwrite: false,
        });
      }
      case "secret-replace": {
        const kind = typeof raw.secretKind === "string" ? raw.secretKind : "";
        const id = typeof raw.secretId === "string" ? raw.secretId : "";
        return this.secrets.accessChangeDigestForReplace(kind, id, { value: raw.value });
      }
      default:
        throw new HubError("connector_invalid", "unknown access change");
    }
  }

  async beginAccessChange(input: {
    deviceId: string;
    change: unknown;
    delegationId?: string;
    site: WebAuthnConfig;
  }): Promise<HubOutcome<AccessChangeOptionsResult>> {
    return this.outcome(async () => {
      const evaluated = await this.digestForAccessChange(input.change);
      if (!evaluated.widens) return { mode: "free" as const };
      return this.proofs.beginAccessChange({
        deviceId: input.deviceId,
        changeDigest: evaluated.digest,
        ...(input.delegationId ? { delegationId: input.delegationId } : {}),
        site: input.site,
      });
    });
  }

  async createConnector(
    input: ConnectorCreateInput,
    auth: AccessProofInput,
  ): Promise<HubOutcome<Awaited<ReturnType<ConnectorService["createConnector"]>>>> {
    return this.outcome(async () => {
      const spec = await connectorCreateChangeSpec(input, this.env.SESSION_SIGNING_KEY);
      const expectedDigest = await accessChangeDigest(spec);
      const proof = await this.proofs.verifyAccessChange({
        deviceId: auth.deviceId,
        changeDigest: expectedDigest,
        proof: auth.proof,
        site: auth.site,
      });
      return this.connectors.createConnector(input, proof, expectedDigest);
    });
  }

  async updateConnector(
    id: string,
    patch: ConnectorUpdatePatch,
    auth: AccessProofInput,
  ): Promise<HubOutcome<Awaited<ReturnType<ConnectorService["updateConnector"]>>>> {
    return this.outcome(async () => {
      const evaluated = await evaluateConnectorUpdate(
        this.connectorUpdateState(id),
        patch,
        this.env.SESSION_SIGNING_KEY,
      );
      if (!evaluated.widens) {
        return this.connectors.updateConnector(id, patch, null, null);
      }
      const expectedDigest = await accessChangeDigest(evaluated.spec);
      const proof = await this.proofs.verifyAccessChange({
        deviceId: auth.deviceId,
        changeDigest: expectedDigest,
        proof: auth.proof,
        site: auth.site,
      });
      return this.connectors.updateConnector(id, patch, proof, expectedDigest);
    });
  }

  async deleteConnector(id: string): Promise<boolean> {
    return this.connectors.deleteConnector(id);
  }

  async refreshConnector(
    id: string,
    baseUrl?: string,
  ): Promise<Awaited<ReturnType<ConnectorService["refreshConnector"]>>> {
    return this.connectors.refreshConnector(id, baseUrl);
  }

  async beginConnectorSignIn(
    id: string,
    auth: AccessProofInput,
    baseUrl?: string,
  ): Promise<HubOutcome<Awaited<ReturnType<ConnectorService["beginSignIn"]>>>> {
    return this.outcome(async () => {
      if (!this.connectorStore.getConnector(id)) {
        throw new HubError("connector_not_found", `connector ${id} does not exist`);
      }
      const resolvedBase = baseUrl?.replace(/\/+$/, "") ||
        (this.env.PUBLIC_HOST?.trim() ? `https://${this.env.PUBLIC_HOST.trim()}` : null);
      if (!resolvedBase) {
        throw new HubError(
          "connector_sign_in_unavailable",
          "Sign-in needs the tinybots HTTPS address.",
        );
      }
      const connector = this.connectorStore.getConnector(id);
      if (!connector) {
        throw new HubError("connector_not_found", `connector ${id} does not exist`);
      }
      const expectedDigest = await accessChangeDigest(connectorSignInSpec(id, connector.url));
      const proof = await this.proofs.verifyAccessChange({
        deviceId: auth.deviceId,
        changeDigest: expectedDigest,
        proof: auth.proof,
        site: auth.site,
      });
      return this.connectors.beginSignIn(
        id,
        auth.deviceId,
        baseUrl,
        proof,
        expectedDigest,
        connector.url,
      );
    });
  }

  async completeConnectorSignIn(
    input: Parameters<ConnectorService["completeSignIn"]>[0],
  ): Promise<Awaited<ReturnType<ConnectorService["completeSignIn"]>>> {
    return this.connectors.completeSignIn(input);
  }

  async signOutConnector(id: string): Promise<Awaited<ReturnType<ConnectorService["signOut"]>>> {
    return this.connectors.signOut(id);
  }

  async setConnectorBotEnabled(
    connectorId: string,
    botId: string,
    enabled: boolean,
    auth: AccessProofInput,
  ): Promise<HubOutcome<ReturnType<ConnectorService["setBotEnabled"]>>> {
    return this.outcome(async () => {
      if (!this.connectorStore.getConnector(connectorId)) {
        throw new HubError("connector_not_found", `connector ${connectorId} does not exist`);
      }
      if (!this.connectorStore.botExists(botId)) {
        throw new HubError("bot_not_found", `bot ${botId} does not exist`);
      }
      const wasEnabled = this.connectorStore.isBotConnectorEnabled(connectorId, botId);
      if (!enabled || wasEnabled) {
        return this.connectors.setBotEnabled(connectorId, botId, enabled, null, null);
      }
      const expectedDigest = await accessChangeDigest(
        connectorBotEnableSpec(connectorId, botId),
      );
      const proof = await this.proofs.verifyAccessChange({
        deviceId: auth.deviceId,
        changeDigest: expectedDigest,
        proof: auth.proof,
        site: auth.site,
      });
      return this.connectors.setBotEnabled(connectorId, botId, enabled, proof, expectedDigest);
    });
  }

  async setConnectorToolPolicy(
    connectorId: string,
    botId: string,
    toolName: string,
    policy: unknown,
    auth: AccessProofInput,
  ): Promise<HubOutcome<ReturnType<ConnectorService["setToolPolicy"]>>> {
    return this.outcome(async () => {
      if (policy !== "off" && policy !== "ask" && policy !== "allow") {
        throw new HubError("connector_invalid", "tool policy must be off, ask, or allow");
      }
      if (!this.connectorStore.getConnector(connectorId)) {
        throw new HubError("connector_not_found", `connector ${connectorId} does not exist`);
      }
      if (!this.connectorStore.botExists(botId)) {
        throw new HubError("bot_not_found", `bot ${botId} does not exist`);
      }
      if (!this.connectorStore.getConnectorTool(connectorId, toolName)) {
        throw new HubError(
          "connector_tool_not_found",
          `connector tool '${toolName}' does not exist`,
        );
      }
      const currentPolicy = this.connectorStore.getBotConnectorToolPolicy(
        connectorId,
        botId,
        toolName,
      );
      if (policy !== "allow" || currentPolicy === "allow") {
        return this.connectors.setToolPolicy(connectorId, botId, toolName, policy, null, null);
      }
      const expectedDigest = await accessChangeDigest(
        connectorToolPolicySpec(connectorId, botId, toolName),
      );
      const proof = await this.proofs.verifyAccessChange({
        deviceId: auth.deviceId,
        changeDigest: expectedDigest,
        proof: auth.proof,
        site: auth.site,
      });
      return this.connectors.setToolPolicy(
        connectorId,
        botId,
        toolName,
        policy,
        proof,
        expectedDigest,
      );
    });
  }

  async listConnectorToolsForBot(
    botId: string,
  ): Promise<ReturnType<ConnectorService["listToolsForBot"]>> {
    return this.connectors.listToolsForBot(botId);
  }

  async getConnectorToolAccess(input: {
    connectorId: string;
    botId: string;
    toolName: string;
  }): Promise<ReturnType<ConnectorService["getToolAccess"]>> {
    return this.connectors.getToolAccess(input.connectorId, input.botId, input.toolName);
  }

  async callConnectorTool(
    input: Parameters<ConnectorService["callTool"]>[0],
  ): Promise<Awaited<ReturnType<ConnectorService["callTool"]>>> {
    return this.connectors.callTool(input);
  }

  async cancelConnectorCall(callId: string): Promise<void> {
    this.connectors.cancelCall(callId);
  }

  // -------------------------------------------------------------------------
  // Secret requests and Settings → Secrets
  // -------------------------------------------------------------------------

  async createSecretRequest(input: SecretRequestInput): Promise<CreateSecretRequestResult> {
    return this.secrets.createRequest(input);
  }

  async getSecretRequest(id: string): Promise<ApiSecretRequest | null> {
    return this.secrets.getRequest(id);
  }

  async listSecretRequests(filter: { sessionId?: string; pending?: boolean }): Promise<ApiSecretRequest[]> {
    return this.secrets.listRequests(filter);
  }

  async fulfilSecretRequest(
    id: string,
    input: ApiSecretFulfilRequest,
    auth: AccessProofInput,
    baseUrl?: string,
  ): Promise<SecretWriteResult> {
    return this.secrets.fulfil(id, input, auth.deviceId, baseUrl, (changeDigest) =>
      this.proofs.verifyAccessChange({
        deviceId: auth.deviceId,
        changeDigest,
        proof: auth.proof,
        site: auth.site,
      }),
    );
  }

  async cancelSecretRequest(id: string): Promise<SecretWriteResult> {
    return this.secrets.cancel(id);
  }

  async claimSecretAutoContinue(id: string): Promise<boolean> {
    return this.secretRequests.claimAutoContinue(id);
  }

  async listSecrets(): Promise<ApiSecretList> {
    return {
      secrets: this.secrets.listSecrets(),
      requests: this.secrets.listRequests({ pending: true }),
    };
  }

  async replaceSecret(
    kind: string,
    id: string,
    input: Parameters<SecretService["replaceSecret"]>[2],
    auth: AccessProofInput,
    baseUrl?: string,
  ): Promise<Awaited<ReturnType<SecretService["replaceSecret"]>>> {
    return this.secrets.replaceSecret(kind, id, input, auth.deviceId, baseUrl, (changeDigest) =>
      this.proofs.verifyAccessChange({
        deviceId: auth.deviceId,
        changeDigest,
        proof: auth.proof,
        site: auth.site,
      }),
    );
  }

  async deleteSecret(kind: string, id: string, deviceId: string): Promise<boolean> {
    return this.secrets.deleteSecret(kind, id, deviceId);
  }

  // -------------------------------------------------------------------------
  // Actions
  // -------------------------------------------------------------------------

  async createAction(input: Parameters<HubStore["createAction"]>[0]): Promise<ActionRecord> {
    return this.store.createAction(input);
  }

  async getAction(callId: string): Promise<ActionRecord | null> {
    return this.store.getAction(callId);
  }

  async updateAction(
    callId: string,
    patch: Parameters<HubStore["updateAction"]>[1],
  ): Promise<ActionRecord> {
    return this.store.updateAction(callId, patch);
  }

  async listActions(filter: Parameters<HubStore["listActions"]>[0] = {}): Promise<ActionRecord[]> {
    return this.store.listActions(filter);
  }

  // -------------------------------------------------------------------------
  // Usage records & settings
  // -------------------------------------------------------------------------

  async recordUsage(input: Parameters<HubStore["recordUsage"]>[0]): Promise<UsageRecord> {
    const record = this.store.recordUsage(input);
    {
      const current = this.store.listUsageReservations();
      const settings = this.usageSettings();
      const range = summaryDayRange(this.now(), settings.timeZone, 1);
      const next = current.filter(
        (reservation) =>
          reservation.runId !== input.runId &&
          reservation.updatedAt >= range.from &&
          reservation.updatedAt < range.tomorrow,
      );
      if (next.length !== current.length) this.store.saveUsageReservations(next);
    }
    try {
      const settings = this.usageSettings();
      if (settings.dailyLimit) {
        const range = summaryDayRange(record.createdAt, settings.timeZone, 1);
        const dayRecords = this.store.listUsage({
          from: range.from,
          to: range.tomorrow,
        });
        for (const crossed of evaluateDailyLimit(dayRecords, settings, record.createdAt)) {
          this.store.createUsageNotice({
            dayLocal: crossed.day,
            timezone: settings.timeZone,
            level: crossed.level,
            threshold: crossed.threshold,
            kind: crossed.kind,
            usedAmount: crossed.used,
            limitAmount: crossed.limit,
            createdAt: record.createdAt,
          });
        }
      }
    } catch {
      // Usage accounting and soft-limit notices must never fail a run.
    }
    return record;
  }

  private usageSettings(): StoredUsageSettings {
    const stored = this.store.getSetting(USAGE_SETTINGS_KEY);
    if (stored === null) return defaultUsageSettings();
    try {
      return normalizeUsageSettings(stored);
    } catch {
      return defaultUsageSettings();
    }
  }

  async getUsageSummary(
    input: { timeZone?: string; now?: number } = {},
  ): Promise<ApiUsageSummary> {
    if (input.timeZone !== undefined && !isValidTimeZone(input.timeZone)) {
      throw new HubError("invalid_setting", "timeZone must be a valid IANA time zone");
    }
    const settings = this.usageSettings();
    const now = input.now ?? this.now();
    const effectiveZone = input.timeZone ?? settings.timeZone;
    const range = summaryDayRange(now, effectiveZone, 30);
    const records = this.store.listUsage({ from: range.from, to: range.tomorrow });
    const todayKey = localDayKey(now, effectiveZone);
    const notices = this.store.listUsageNotices({ dayLocal: todayKey, unacknowledged: true });
    return buildUsageSummary({
      records,
      bots: this.store.listBots(),
      settings,
      timeZone: effectiveZone,
      now,
      notices,
    });
  }

  async saveUsageSettings(patch: ApiUsageSettingsPatch): Promise<StoredUsageSettings> {
    const current = this.usageSettings();
    const merged = mergeUsageSettings(current, patch);
    this.store.setSetting(USAGE_SETTINGS_KEY, merged);
    return merged;
  }

  async getUsageSettings(): Promise<StoredUsageSettings> {
    return this.usageSettings();
  }

  async getDailyLimitStatus(now = this.now()): Promise<ReturnType<typeof dailyLimitStatus>> {
    const settings = this.usageSettings();
    const range = summaryDayRange(now, settings.timeZone, 1);
    const records = this.store.listUsage({ from: range.from, to: range.tomorrow });
    return dailyLimitStatus(records, settings, now);
  }

  /** Atomic admission check including usage claimed by active runs. */
  async checkDailyLimitCapacity(now = this.now()): Promise<DailyUsageCheck> {
    const settings = this.usageSettings();
    const range = summaryDayRange(now, settings.timeZone, 1);
    const records = this.store.listUsage({ from: range.from, to: range.tomorrow });
    const reservations = this.store
      .listUsageReservations()
      .filter((item) => item.updatedAt >= range.from && item.updatedAt < range.tomorrow);
    return evaluateDailyLimitWithReservations(records, reservations, settings, now);
  }

  /**
   * Reserve estimated budget when a chat is admitted, so parallel chats cannot
   * all spend the same remaining daily budget before their ceiling checks.
   * The estimate is clamped to the remaining budget; a zero remaining budget is
   * refused. The reservation is later replaced by actual usage on ceiling
   * checks and removed/settled by recordUsage or releaseUsageReservation.
   */
  async admitDailyUsage(input: {
    runId: string;
    botId: string;
    now?: number;
  }): Promise<DailyUsageCheck> {
    const settings = this.usageSettings();
    const now = input.now ?? this.now();
    const current = this.store.listUsageReservations();
    if (!settings.hardStop || !settings.dailyLimit) {
      const next = current.filter((item) => item.runId !== input.runId);
      if (next.length !== current.length) this.store.saveUsageReservations(next);
      return {
        allowed: true,
        hardStop: settings.hardStop,
        kind: settings.dailyLimit?.kind ?? null,
        limitAmount: settings.dailyLimit?.amount ?? null,
        used: 0,
        hasCost: false,
      };
    }
    const range = summaryDayRange(now, settings.timeZone, 1);
    const currentDay = current.filter(
      (item) => item.updatedAt >= range.from && item.updatedAt < range.tomorrow,
    );
    const previous = currentDay.find((item) => item.runId === input.runId);
    const others = currentDay.filter((item) => item.runId !== input.runId);
    const records = this.store.listUsage({ from: range.from, to: range.tomorrow });
    const totals = computeUsageTotals(records, settings.prices);
    const limit = settings.dailyLimit;
    const base = { hardStop: true, kind: limit.kind, limitAmount: limit.amount };
    if (limit.kind === "tokens") {
      const reservedTokens = others.reduce((sum, item) => sum + item.tokens, 0);
      const used = totals.totalTokens + reservedTokens;
      const hasCost = totals.hasCost || others.some((item) => item.hasCost);
      if (previous) {
        const next = [...others, previous];
        this.store.saveUsageReservations(next);
        return { ...base, allowed: true, used: used + previous.tokens, hasCost };
      }
      const remaining = limit.amount - used;
      if (remaining <= 0) {
        this.store.saveUsageReservations(others);
        return { ...base, allowed: false, used, hasCost };
      }
      const estimate = Math.min(
        DEFAULT_ADMISSION_TOKEN_ESTIMATE,
        Math.max(1, Math.floor(remaining)),
      );
      const reservation: UsageReservationRecord = {
        runId: input.runId,
        botId: input.botId,
        tokens: estimate,
        costUsd: null,
        hasCost: false,
        estimated: true,
        updatedAt: now,
      };
      this.store.saveUsageReservations([...others, reservation]);
      return { ...base, allowed: true, used: used + estimate, hasCost };
    }
    const reservedCost = others.reduce(
      (sum, item) => sum + (item.hasCost && item.costUsd !== null ? item.costUsd : 0),
      0,
    );
    const reservedHasCost = others.some(
      (item) => item.hasCost && item.costUsd !== null,
    );
    const usedCost = totals.costUsd + reservedCost;
    const hasCost = totals.hasCost || reservedHasCost;
    if (previous) {
      const next = [...others, previous];
      this.store.saveUsageReservations(next);
      const prevCost = previous.hasCost && previous.costUsd !== null ? previous.costUsd : 0;
      return { ...base, allowed: true, used: usedCost + prevCost, hasCost: hasCost || previous.hasCost };
    }
    const remaining = limit.amount - usedCost;
    if (remaining <= 0) {
      this.store.saveUsageReservations(others);
      return { ...base, allowed: false, used: usedCost, hasCost: hasCost || true };
    }
    const estimate = Math.min(
      DEFAULT_ADMISSION_COST_ESTIMATE_USD,
      Math.max(0.000001, remaining),
    );
    const reservation: UsageReservationRecord = {
      runId: input.runId,
      botId: input.botId,
      tokens: 0,
      costUsd: estimate,
      hasCost: true,
      estimated: true,
      updatedAt: now,
    };
    this.store.saveUsageReservations([...others, reservation]);
    return { ...base, allowed: true, used: usedCost + estimate, hasCost: true };
  }

  /**
   * Drop reservations for this bot that have no active or unsettled run.
   * `activeRunIds` is the set of run ids to keep (active runs plus terminal
   * runs whose usage snapshot has not been recorded yet).
   */
  async pruneUsageReservations(input: {
    botId: string;
    activeRunIds: readonly string[];
  }): Promise<void> {
    const current = this.store.listUsageReservations();
    const active = new Set(input.activeRunIds);
    const next = current.filter(
      (item) => item.botId !== input.botId || active.has(item.runId),
    );
    if (next.length !== current.length) this.store.saveUsageReservations(next);
  }

  /**
   * Atomically claim this run's cumulative usage against the daily hard stop.
   * Two concurrent chats are serialised by the Hub turn: the second sees the
   * first's reservation and cannot both pass the same remaining budget.
   */
  async reserveDailyUsage(input: {
    runId: string;
    botId: string;
    tokens: number;
    costUsd: number | null;
    now?: number;
  }): Promise<DailyUsageCheck> {
    const settings = this.usageSettings();
    const now = input.now ?? this.now();
    const range = summaryDayRange(now, settings.timeZone, 1);
    const all = this.store.listUsageReservations();
    const currentDay = all.filter(
      (item) => item.updatedAt >= range.from && item.updatedAt < range.tomorrow,
    );
    const others = currentDay.filter((item) => item.runId !== input.runId);
    const previous = currentDay.find((item) => item.runId === input.runId);
    const records = this.store.listUsage({ from: range.from, to: range.tomorrow });
    const costUsd =
      input.costUsd !== null && Number.isFinite(input.costUsd)
        ? Math.max(0, input.costUsd)
        : null;
    const requestedTokens = Math.max(
      0,
      Number.isFinite(input.tokens) ? Math.floor(input.tokens) : 0,
    );
    const check = evaluateDailyLimitWithReservations(records, others, settings, now, {
      tokens: requestedTokens,
      costUsd,
      hasCost: costUsd !== null,
    });
    // A run that already reserved this much usage has passed the budget gate
    // and may finish, even if another run later spent and recorded its own
    // already-consumed tokens before this run's final ceiling check.
    const coveredByPrevious =
      previous !== undefined &&
      !previous.estimated &&
      settings.hardStop &&
      settings.dailyLimit !== null &&
      (settings.dailyLimit.kind === "tokens"
        ? previous.tokens >= requestedTokens
        : costUsd === null ||
          (previous.hasCost && (previous.costUsd ?? 0) >= costUsd));
    const allowed = check.allowed || coveredByPrevious;
    const effectiveCheck = coveredByPrevious ? { ...check, allowed: true } : check;
    let next: UsageReservationRecord[];
    if (!settings.hardStop || !settings.dailyLimit) {
      next = others;
    } else if (allowed) {
      // A ceiling check only raises the hold: never drop below the admission
      // estimate until the run settles actual usage through recordUsage.
      const heldTokens = Math.max(requestedTokens, previous?.tokens ?? 0);
      const previousCost =
        previous?.hasCost && previous.costUsd !== null ? previous.costUsd : 0;
      const heldCostUsd =
        costUsd !== null || previous?.hasCost === true
          ? Math.max(costUsd ?? 0, previousCost)
          : null;
      next = [
        ...others,
        {
          runId: input.runId,
          botId: input.botId,
          tokens: heldTokens,
          costUsd: heldCostUsd,
          hasCost: heldCostUsd !== null,
          estimated: false,
          updatedAt: now,
        },
      ];
    } else {
      // Keep the previous allowed reservation (if any); the rejected run is
      // stopping and will record its actual usage on finalize.
      next = previous ? [...others, previous] : others;
    }
    if (next.length !== all.length || allowed || !previous) {
      this.store.saveUsageReservations(next);
    }
    return effectiveCheck;
  }

  async releaseUsageReservation(runId: string): Promise<void> {
    const current = this.store.listUsageReservations();
    const next = current.filter((item) => item.runId !== runId);
    if (next.length !== current.length) this.store.saveUsageReservations(next);
  }

  async notifyRunOutcome(input: {
    botId: string;
    sessionId: string;
    runId: string;
    origin: Origin;
    outcome: "finished" | "failed" | "ceiling";
    reason?: string | null;
  }): Promise<void> {
    this.push.scheduleRunOutcome(input);
    this.pruneMachineCalls();
    await this.refreshAlarm().catch(() => undefined);
  }

  async setRunNotifications(enabled: boolean): Promise<boolean> {
    this.push.setRunNotifications(enabled);
    return this.push.runNotificationsEnabled();
  }

  async acknowledgeUsageNotices(ids: readonly string[]): Promise<number> {
    return this.store.acknowledgeUsageNotices(ids);
  }

  async listUsageNotices(
    filter: Parameters<HubStore["listUsageNotices"]>[0] = {},
  ): Promise<ReturnType<HubStore["listUsageNotices"]>> {
    return this.store.listUsageNotices(filter);
  }

  async exportPage(input: {
    kind: "bots" | "sessions" | "memories" | "routines" | "machine_notes";
    afterId: string | null;
    limit: number;
  }): Promise<unknown[]> {
    const limit = Math.max(1, Math.min(200, Math.floor(input.limit)));
    switch (input.kind) {
      case "bots":
        return this.store.listBotsPage(input.afterId, limit);
      case "sessions":
        return this.store.listSessionsPage(input.afterId, limit);
      case "memories":
        return this.store.listMemoriesPage(input.afterId, limit);
      case "routines":
        return this.store.listRoutinesPage(input.afterId, limit);
      case "machine_notes":
        return this.store.listMachineNotesPage(input.afterId, limit);
    }
  }

  async listUsage(filter: Parameters<HubStore["listUsage"]>[0] = {}): Promise<UsageRecord[]> {
    return this.store.listUsage(filter);
  }

  async sumUsage(filter: Parameters<HubStore["sumUsage"]>[0] = {}): Promise<UsageSummary> {
    return this.store.sumUsage(filter);
  }

  async getSetting(key: string): Promise<unknown | null> {
    return this.store.getSetting(key);
  }

  async setSetting(key: string, value: unknown): Promise<void> {
    this.store.setSetting(key, value);
  }

  async deleteSetting(key: string): Promise<boolean> {
    return this.store.deleteSetting(key);
  }

  async getDailySoftBudgetUsd(): Promise<number | null> {
    return this.store.getDailySoftBudgetUsd();
  }

  async setDailySoftBudgetUsd(amount: number | null): Promise<void> {
    this.store.setDailySoftBudgetUsd(amount);
  }

  // -------------------------------------------------------------------------
  // Machine pairing, presence and WSS node connection
  // -------------------------------------------------------------------------

  async redeemPairingCode(input: PairingRedeemInput): Promise<PairingRedeemResult> {
    const now = Date.now();
    const attempts = this.readPairingAttempts(now);
    if (attempts.failures >= MAX_PAIRING_FAILURES) {
      return {
        ok: false,
        code: "pairing_rate_limited",
        error: "too many wrong pairing attempts; try again later",
      };
    }
    const record = this.store.getPairingCode(input.codeHash);
    if (!record) {
      this.recordPairingFailure(now);
      return { ok: false, code: "pairing_code_not_found", error: "pairing code is invalid" };
    }
    if (record.usedAt !== null) {
      this.recordPairingFailure(now);
      return { ok: false, code: "pairing_code_used", error: "pairing code was already used" };
    }
    if (record.expiresAt <= now) {
      this.recordPairingFailure(now);
      return { ok: false, code: "pairing_code_expired", error: "pairing code has expired" };
    }

    const baseName = baseMachineName(input.hostname);
    let name = baseName;
    let suffix = 2;
    while (this.store.getMachineByName(name)) {
      name = machineNameWithSuffix(baseName, suffix);
      suffix += 1;
    }
    try {
      const paired = this.store.pairMachine({
        pairingCodeHash: input.codeHash,
        name,
        pubkey: input.pubkey,
        platform: input.platform,
        now,
      });
      const machine = this.store.approveMachine(paired.id);
      this.writePairingAttempts(now, 0, now);
      this.broadcastAppEvent({ type: "machines.changed", at: this.now() });
      return { ok: true, machine };
    } catch (error) {
      if (error instanceof HubError) {
        if (error.code === "machine_name_taken") {
          return { ok: false, code: "machine_name_taken", error: error.message };
        }
        if (error.code === "pairing_code_used") {
          this.recordPairingFailure(now);
          return { ok: false, code: "pairing_code_used", error: "pairing code was already used" };
        }
        if (error.code === "pairing_code_expired") {
          this.recordPairingFailure(now);
          return { ok: false, code: "pairing_code_expired", error: "pairing code has expired" };
        }
        if (error.code === "pairing_code_not_found") {
          this.recordPairingFailure(now);
          return { ok: false, code: "pairing_code_not_found", error: "pairing code is invalid" };
        }
        return { ok: false, code: "invalid_request", error: error.message };
      }
      throw error;
    }
  }

  private readPairingAttempts(now: number): { windowStart: number; failures: number } {
    const row = this.ctx.storage.sql
      .exec<{ value_json: string }>(
        "SELECT value_json FROM hub_settings WHERE key = ?",
        PAIRING_ATTEMPTS_KEY,
      )
      .toArray()[0];
    if (row) {
      try {
        const parsed = JSON.parse(row.value_json) as {
          windowStart?: unknown;
          failures?: unknown;
        };
        if (
          typeof parsed.windowStart === "number" &&
          typeof parsed.failures === "number" &&
          now >= parsed.windowStart &&
          now - parsed.windowStart < PAIRING_ATTEMPT_WINDOW_MS
        ) {
          return { windowStart: parsed.windowStart, failures: parsed.failures };
        }
      } catch {
        // Corrupt internal counter: start a fresh window.
      }
    }
    return { windowStart: now, failures: 0 };
  }

  private writePairingAttempts(windowStart: number, failures: number, now: number): void {
    this.ctx.storage.sql.exec(
      `INSERT INTO hub_settings (key, value_json, updated_at) VALUES (?, ?, ?)
       ON CONFLICT(key) DO UPDATE SET
         value_json = excluded.value_json,
         updated_at = excluded.updated_at`,
      PAIRING_ATTEMPTS_KEY,
      JSON.stringify({ windowStart, failures }),
      now,
    );
  }

  private recordPairingFailure(now: number): void {
    const current = this.readPairingAttempts(now);
    this.writePairingAttempts(current.windowStart, current.failures + 1, now);
  }

  private getAppAttachment(ws: WebSocket): AppWsAttachment | null {
    const raw = ws.deserializeAttachment() as Partial<AppWsAttachment> | null;
    if (
      raw &&
      raw.kind === "app" &&
      typeof raw.deviceId === "string" &&
      typeof raw.connectionId === "string"
    ) {
      return {
        kind: "app",
        deviceId: raw.deviceId,
        connectionId: raw.connectionId,
        synced: raw.synced === true,
      };
    }
    return null;
  }

  private setAppAttachment(ws: WebSocket, att: AppWsAttachment): void {
    ws.serializeAttachment(att);
  }

  private getAttachment(ws: WebSocket): NodeWsAttachment {
    const raw = ws.deserializeAttachment() as NodeWsAttachment | null;
    if (
      raw &&
      typeof raw === "object" &&
      typeof raw.stage === "string" &&
      typeof raw.connectionId === "string" &&
      typeof raw.connectedAt === "number" &&
      typeof raw.lastHeartbeatAt === "number"
    ) {
      return raw;
    }
    return {
      stage: "awaiting_hello",
      connectionId: "unknown",
      connectedAt: 0,
      lastHeartbeatAt: 0,
    };
  }

  private setAttachment(ws: WebSocket, att: NodeWsAttachment): void {
    ws.serializeAttachment(att);
  }

  private lastHeardAt(ws: WebSocket, att: NodeWsAttachment): number {
    const auto = this.ctx.getWebSocketAutoResponseTimestamp(ws);
    return Math.max(att.lastHeartbeatAt, att.connectedAt, auto ? auto.getTime() : 0);
  }

  private findOnlineSocket(machineId: string, now = Date.now()): AuthenticatedSocket | null {
    let best: AuthenticatedSocket | null = null;
    for (const ws of this.ctx.getWebSockets("node")) {
      const att = this.getAttachment(ws);
      if (att.stage !== "authenticated" || att.machineId !== machineId) {
        continue;
      }
      if (ws.readyState !== 1) {
        continue;
      }
      const heardAt = this.lastHeardAt(ws, att);
      if (now - heardAt >= MACHINE_ONLINE_WINDOW_MS) {
        continue;
      }
      if (!best || heardAt > best.heardAt) {
        best = { ws, att, heardAt };
      }
    }
    return best;
  }

  private getMachinePresence(
    machine: MachineRecord,
    now = Date.now(),
  ): { online: boolean; lastSeen: number | null } {
    let lastSeen = machine.lastSeen;
    let online = false;
    for (const ws of this.ctx.getWebSockets("node")) {
      const att = this.getAttachment(ws);
      if (att.stage !== "authenticated" || att.machineId !== machine.id) {
        continue;
      }
      if (ws.readyState !== 1) {
        continue;
      }
      const heardAt = this.lastHeardAt(ws, att);
      if (lastSeen === null || heardAt > lastSeen) {
        lastSeen = heardAt;
      }
      if (now - heardAt < MACHINE_ONLINE_WINDOW_MS) {
        online = true;
      }
    }
    if (lastSeen !== null && (machine.lastSeen === null || lastSeen > machine.lastSeen)) {
      try {
        this.store.touchMachine(machine.id, lastSeen);
      } catch {
        // Machine row disappeared; presence is still reported.
      }
    }
    return { online, lastSeen };
  }

  /**
   * Send computer presence once on the app stream. /api/machines stays the
   * authority for the full machine view; no per-bot fan-out is involved.
   */
  private queueMachineStatus(
    machineId: string,
    presence: { online: boolean; lastSeen: number | null },
  ): void {
    this.broadcastAppEvent({
      type: "machine.status",
      at: this.now(),
      machineId,
      online: presence.online,
      lastSeen: presence.lastSeen,
    });
  }

  private toMachineInfo(machine: MachineRecord): RpcMachineInfo {
    const presence = this.getMachinePresence(machine);
    const toolSet = machine.toolsHash ? this.store.getToolSet(machine.toolsHash) : null;
    return {
      id: machine.id,
      name: machine.name,
      state: machine.state,
      pairingId: machine.pairingId,
      platform: machine.platform,
      bots: machine.bots,
      toolsHash: machine.toolsHash,
      toolsJson: JSON.stringify(toolSet?.tools ?? []),
      paused: machine.paused,
      nodeVersion: machine.nodeVersion,
      online: presence.online,
      lastSeen: presence.lastSeen,
      screenLease: this.screenLeases.getLease(machine.id),
      createdAt: machine.createdAt,
      updatedAt: machine.updatedAt,
      update: this.updates.view(machine, this.releases.peek()),
    };
  }

  private expireMachineUpdates(): void {
    if (this.updates.expire().length > 0) this.broadcastMachinesChanged();
  }

  private broadcastMachinesChanged(): void {
    this.broadcastAppEvent({ type: "machines.changed", at: this.now() });
  }

  setReleaseFetcherForTests(fetcher: FeedFetcher): void {
    this.releases.fetcher = fetcher;
  }

  /**
   * Refresh the cached newest release if it is stale. Only the signed-in web
   * API calls this; bot and broker reads use the cached value.
   */
  async refreshRelease(): Promise<void> {
    this.expireMachineUpdates();
    await this.releases.current();
  }

  /**
   * Ask a computer to update. Reachable only from the signed-in web API: no bot
   * tool, run token or MCP route calls this. The frame says "update now" and
   * names the version the person saw; the app takes everything else from its
   * built-in signed feed.
   */
  async requestMachineUpdate(
    machineId: string,
    version: string,
  ): Promise<RequestMachineUpdateResult> {
    const refuse = (status: number, code: string, error: string): RequestMachineUpdateResult => ({
      ok: false,
      status,
      code,
      error,
    });
    const release = await this.releases.current();
    // No await from here on, so two requests cannot both start an update.
    this.expireMachineUpdates();
    const machine = this.store.getMachine(machineId);
    if (!machine || machine.state !== "active") {
      return refuse(404, "machine_not_found", "computer does not exist");
    }
    const row = this.updates.get(machineId);
    if (row && isActiveUpdatePhase(row.phase)) return { ok: true };
    const socket = this.findOnlineSocket(machineId);
    if (!socket) {
      return refuse(409, "machine_offline", "This computer is offline.");
    }
    if (row?.remote !== true) {
      return refuse(
        409,
        "remote_update_unsupported",
        "This computer cannot be updated from the web.",
      );
    }
    if (!release) {
      return refuse(503, "release_unknown", "Could not check for a newer version. Try again later.");
    }
    if (release.version !== version) {
      return refuse(
        409,
        "release_changed",
        `The newest version is now ${release.version}. Check it and try again.`,
      );
    }
    const current = this.updates.view(machine, release);
    if (!current.available || !machine.nodeVersion) {
      return refuse(409, "up_to_date", "There is no newer version for this computer.");
    }
    const requestId = `upd_${crypto.randomUUID()}`;
    this.updates.start({
      machineId,
      requestId,
      connectionId: socket.att.connectionId,
      version: release.version,
      fromVersion: machine.nodeVersion,
    });
    const frame: UpdateFrame = { t: "update", m: machineId, id: requestId, version: release.version };
    try {
      socket.ws.send(serializeFrame(frame));
    } catch {
      this.updates.job(machineId, {
        id: requestId,
        phase: "failed",
        error: "Could not reach this computer.",
      });
    }
    this.broadcastMachinesChanged();
    await this.refreshAlarm();
    return { ok: true };
  }

  async listMachineInfo(): Promise<RpcMachineInfo[]> {
    return this.store
      .listMachines()
      .filter((machine) => machine.state !== "revoked")
      .map((machine) => this.toMachineInfo(machine));
  }

  async getMachineInfo(machineId: string): Promise<RpcMachineInfo | null> {
    const machine = this.store.getMachine(machineId);
    if (!machine || machine.state === "revoked") {
      return null;
    }
    return this.toMachineInfo(machine);
  }

  private notifyAsyncResult(botId: string, callId: string): void {
    try {
      const stub = this.env.BOT.get(this.env.BOT.idFromName(botId)) as unknown as {
        deliverAsyncJob(callId: string): Promise<string>;
      };
      this.ctx.waitUntil(stub.deliverAsyncJob(callId).catch(() => undefined));
    } catch {
      // The Bot DO pulls the stored result on its next start if a signal is lost.
    }
  }

  private capResultForStorage(result: MachineCallResult): MachineCallResult {
    const encoder = new TextEncoder();
    const limit = MAX_MACHINE_RESULT_BYTES;
    if (encoder.encode(JSON.stringify(result)).length <= limit) return result;
    const fallback: MachineCallResult = result.ok
      ? {
          ok: true,
          machineId: result.machineId,
          callId: result.callId,
          status: "too_large",
          ms: result.ms,
        }
      : {
          ok: false,
          machineId: result.machineId,
          callId: result.callId,
          code: result.code,
          error: "Result was too large to store (over 64 KiB).",
        };
    if (!result.ok || !result.mcp) return fallback;
    try {
      const mcp = result.mcp;
      const rawResult = mcp.result as unknown;
      if (!rawResult || typeof rawResult !== "object" || Array.isArray(rawResult)) {
        return fallback;
      }
      const record = rawResult as Record<string, unknown>;
      const content = Array.isArray(record.content) ? record.content : null;
      if (!content) return fallback;
      const texts: string[] = [];
      for (const block of content) {
        if (!block || typeof block !== "object") continue;
        const item = block as Record<string, unknown>;
        if (item.type === "text" && typeof item.text === "string") {
          texts.push(item.text);
        } else if (item.type === "image") {
          texts.push("[image omitted: result exceeded the 64 KiB storage limit]");
        }
      }
      const base: MachineCallResult = {
        ...result,
        mcp: { ...mcp, result: { ...record, content: [] } } as unknown as MachineJsonRpcResponse,
      };
      const baseBytes = encoder.encode(JSON.stringify(base)).length;
      const budget = Math.max(0, limit - baseBytes - 128);
      const marker = "\n[Output truncated to fit the 64 KiB result limit.]";
      let bounded = `${texts.join("\n")}${marker}`;
      while (encoder.encode(bounded).length > budget && bounded.length > marker.length) {
        const ratio = budget / encoder.encode(bounded).length;
        const nextLength = Math.max(0, Math.floor(bounded.length * ratio * 0.9) - marker.length);
        if (nextLength <= 0) {
          bounded = marker.trim();
          break;
        }
        bounded = `${bounded.slice(0, nextLength)}${marker}`;
      }
      const capped: MachineCallResult = {
        ...result,
        mcp: {
          ...mcp,
          result: { ...record, content: [{ type: "text", text: bounded }] },
        } as unknown as MachineJsonRpcResponse,
      };
      return encoder.encode(JSON.stringify(capped)).length <= limit ? capped : fallback;
    } catch {
      return fallback;
    }
  }

  private storeResultJson(result: MachineCallResult): string {
    return JSON.stringify(this.capResultForStorage(result));
  }

  private failureResult(
    machineId: string,
    callId: string,
    code: "unknown" | "timeout",
    error: string,
  ): MachineCallResult {
    return { ok: false, machineId, callId, code, error };
  }

  private hasSocketConnection(connectionId: string): boolean {
    for (const ws of this.ctx.getWebSockets("node")) {
      if (ws.readyState !== 1) continue;
      const att = this.getAttachment(ws);
      if (att.stage === "authenticated" && att.connectionId === connectionId) return true;
    }
    return false;
  }

  private schedulePendingTimer(pending: PendingCall): void {
    if (pending.timer) clearTimeout(pending.timer);
    if (pending.deadlineAt === undefined) return;
    const delay = Math.max(0, pending.deadlineAt - Date.now());
    pending.timer = setTimeout(() => this.expirePendingCall(pending), delay);
  }

  private expirePendingCall(pending: PendingCall): void {
    if (this.pendingCalls.get(pending.callId) !== pending) return;
    if (pending.timer) clearTimeout(pending.timer);
    this.pendingCalls.delete(pending.callId);
    const live = this.findOnlineSocket(pending.machineId);
    if (live) {
      const cancel: CancelFrame = { t: "cancel", m: pending.machineId, id: pending.callId };
      try {
        live.ws.send(serializeFrame(cancel));
      } catch {
        // Socket may be closing.
      }
    }
    const result = this.finishFailedPending(
      pending,
      "timeout",
      "call deadline exceeded",
      "timeout",
    );
    this.completeScreenInflight(pending.callId, false);
    pending.resolve(result);
    void this.refreshAlarm().catch(() => undefined);
  }

  private finishFailedPending(
    pending: PendingCall,
    code: "unknown" | "timeout",
    error: string,
    status = "unknown",
  ): MachineCallResult {
    const result = this.failureResult(pending.machineId, pending.callId, code, error);
    const stored = pending.async ? this.storeResultJson(result) : null;
    this.ctx.storage.sql.exec(
      "UPDATE machine_calls SET status = ?, result_json = ?, updated_at = ? WHERE call_id = ? AND status = 'dispatching'",
      status,
      stored,
      Date.now(),
      pending.callId,
    );
    if (pending.async) this.notifyAsyncResult(pending.botId, pending.callId);
    return result;
  }

  private failStaleMachineRows(
    column: "connection_id" | "machine_id",
    value: string,
    error: string,
    handled: ReadonlySet<string>,
  ): void {
    const rows = this.ctx.storage.sql
      .exec<{
        call_id: string;
        machine_id: string;
        bot_id: string;
        async: number;
      }>(
        `SELECT call_id, machine_id, bot_id, async FROM machine_calls
         WHERE ${column} = ? AND status = 'dispatching'`,
        value,
      )
      .toArray();
    for (const row of rows) {
      if (handled.has(row.call_id)) continue;
      const result = this.failureResult(row.machine_id, row.call_id, "unknown", error);
      const stored = row.async === 1 ? this.storeResultJson(result) : null;
      this.ctx.storage.sql.exec(
        "UPDATE machine_calls SET status = 'unknown', result_json = ?, updated_at = ? WHERE call_id = ? AND status = 'dispatching'",
        stored,
        Date.now(),
        row.call_id,
      );
      if (row.async === 1) this.notifyAsyncResult(row.bot_id, row.call_id);
    }
  }

  private failPendingCallsForConnection(connectionId: string, error: string): void {
    const handled = new Set<string>();
    for (const [callId, pending] of [...this.pendingCalls.entries()]) {
      if (pending.connectionId !== connectionId) {
        continue;
      }
      if (pending.timer) clearTimeout(pending.timer);
      this.pendingCalls.delete(callId);
      const result = this.finishFailedPending(pending, "unknown", error);
      pending.resolve(result);
      handled.add(callId);
    }
    this.failStaleMachineRows("connection_id", connectionId, error, handled);
  }

  private failPendingCallsForMachine(machineId: string, error: string): void {
    const handled = new Set<string>();
    for (const [callId, pending] of [...this.pendingCalls.entries()]) {
      if (pending.machineId !== machineId) {
        continue;
      }
      if (pending.timer) clearTimeout(pending.timer);
      this.pendingCalls.delete(callId);
      const result = this.finishFailedPending(pending, "unknown", error);
      pending.resolve(result);
      handled.add(callId);
    }
    this.failStaleMachineRows("machine_id", machineId, error, handled);
  }

  /**
   * Rebuilds in-memory deadlines from machine_calls after a Hub restart,
   * hibernation or alarm. Expired rows get a stored failure and a Bot wake;
   * rows on dead connections fail immediately instead of waiting forever.
   */
  private restorePendingCalls(): void {
    const now = Date.now();
    const rows = this.ctx.storage.sql
      .exec<{
        call_id: string;
        machine_id: string;
        connection_id: string;
        bot_id: string;
        tool_name: string;
        async: number;
        deadline_at: number | null;
        created_at: number;
      }>(
        `SELECT call_id, machine_id, connection_id, bot_id, tool_name, async, deadline_at, created_at
         FROM machine_calls WHERE status = 'dispatching' ORDER BY created_at ASC`,
      )
      .toArray();
    for (const row of rows) {
      const existing = this.pendingCalls.get(row.call_id);
      const deadlineAt =
        typeof row.deadline_at === "number"
          ? row.deadline_at
          : this.machineCallFallbackDeadline(row.created_at);
      const machine = this.store.getMachine(row.machine_id);
      const meta = machine
        ? this.screenToolMeta(machine, row.tool_name)
        : { known: false, isScreen: false, readonly: false };
      if (!meta.known || meta.isScreen) {
        this.screenLeases.seedInflightIfMissing(
          row.call_id,
          row.machine_id,
          deadlineAt,
        );
      }
      if (existing) {
        if (existing.deadlineAt !== deadlineAt) {
          existing.deadlineAt = deadlineAt;
          this.schedulePendingTimer(existing);
        } else if (now < deadlineAt && !existing.timer) {
          this.schedulePendingTimer(existing);
        }
        if (now >= deadlineAt) {
          this.expirePendingCall(existing);
        }
        continue;
      }
      if (!this.hasSocketConnection(row.connection_id)) {
        const result = this.failureResult(
          row.machine_id,
          row.call_id,
          "unknown",
          "machine connection was lost while the call was in flight",
        );
        const stored = row.async === 1 ? this.storeResultJson(result) : null;
        this.ctx.storage.sql.exec(
          "UPDATE machine_calls SET status = 'unknown', result_json = ?, updated_at = ? WHERE call_id = ? AND status = 'dispatching'",
          stored,
          now,
          row.call_id,
        );
        if (row.async === 1) {
          this.notifyAsyncResult(row.bot_id, row.call_id);
        }
        continue;
      }
      const pending: PendingCall = {
        callId: row.call_id,
        machineId: row.machine_id,
        botId: row.bot_id,
        connectionId: row.connection_id,
        async: row.async === 1,
        deadlineAt,
        resolve: () => undefined,
      };
      this.pendingCalls.set(row.call_id, pending);
      if (now >= deadlineAt) this.expirePendingCall(pending);
      else this.schedulePendingTimer(pending);
    }
  }

  private pruneMachineCalls(): void {
    try {
      const cutoff = Date.now() - MACHINE_CALL_RETENTION_MS;
      this.ctx.storage.sql.exec(
        "DELETE FROM machine_calls WHERE status <> 'dispatching' AND result_json IS NULL AND updated_at <= ?",
        cutoff,
      );
      this.store.pruneRunOutcomeNotifications(Date.now() - RUN_NOTIFICATION_RETENTION_MS);
    } catch {
      // Cleanup is best effort.
    }
  }

  async callMachine(input: MachineCallInput): Promise<MachineCallResult> {
    return (await this.startMachineCall(input, false)) as MachineCallResult;
  }

  /** Starts a long node job and returns as soon as the call frame is sent. */
  async dispatchMachineCall(input: MachineCallInput): Promise<MachineDispatchResult> {
    return (await this.startMachineCall(input, true)) as MachineDispatchResult;
  }

  /** The stored terminal result for a dispatched call, or null while it is still running. */
  async getMachineCallResult(callId: string): Promise<MachineCallResult | null> {
    const row = this.ctx.storage.sql
      .exec<{
        machine_id: string;
        status: string;
        result_json: string | null;
      }>(
        "SELECT machine_id, status, result_json FROM machine_calls WHERE call_id = ?",
        callId,
      )
      .toArray()[0];
    if (!row) return null;
    if (row.result_json) {
      try {
        return JSON.parse(row.result_json) as MachineCallResult;
      } catch {
        // Fall through to a generic failure below.
      }
    }
    if (row.status === "dispatching") return null;
    return this.failureResult(
      row.machine_id,
      callId,
      row.status === "timeout" ? "timeout" : "unknown",
      row.status === "timeout" ? "call deadline exceeded" : "result unavailable",
    );
  }

  /** Clears the result body once the Bot DO has consumed it. */
  async ackMachineCallResult(callId: string): Promise<void> {
    this.ctx.storage.sql.exec(
      "UPDATE machine_calls SET result_json = NULL, updated_at = ? WHERE call_id = ?",
      Date.now(),
      callId,
    );
    this.pruneMachineCalls();
    await this.refreshAlarm().catch(() => undefined);
  }

  private async startMachineCall(
    input: MachineCallInput,
    asyncJob: boolean,
  ): Promise<MachineCallResult | MachineDispatchResult> {
    const { machineId, botId, origin, callId, tool } = input;
    const args = input.arguments ?? {};
    if (
      !machineId ||
      !botId ||
      !callId ||
      !tool ||
      (input.deadlineMs !== undefined &&
        (!Number.isFinite(input.deadlineMs) || input.deadlineMs <= 0))
    ) {
      return { ok: false, machineId, callId, code: "invalid_call", error: "invalid call input" };
    }
    if (asyncJob) {
      const existing = this.ctx.storage.sql
        .exec<{
          machine_id: string;
          bot_id: string;
          tool_name: string;
          status: string;
          async: number;
        }>(
          "SELECT machine_id, bot_id, tool_name, status, async FROM machine_calls WHERE call_id = ?",
          callId,
        )
        .toArray()[0];
      if (existing) {
        if (
          existing.machine_id !== machineId ||
          existing.bot_id !== botId ||
          existing.tool_name !== tool
        ) {
          return {
            ok: false,
            machineId,
            callId,
            code: "invalid_call",
            error: "call_id was already used for a different call",
          };
        }
        if (existing.status === "dispatching") {
          if (!this.pendingCalls.has(callId)) this.restorePendingCalls();
          const current = this.ctx.storage.sql
            .exec<{ status: string }>(
              "SELECT status FROM machine_calls WHERE call_id = ?",
              callId,
            )
            .toArray()[0];
          if (current?.status === "dispatching") {
            return { ok: true, machineId, callId };
          }
        }
        const result = await this.getMachineCallResult(callId);
        return {
          ok: true,
          machineId,
          callId,
          result:
            result ??
            this.failureResult(
              machineId,
              callId,
              "unknown",
              "the previous call finished without a stored result",
            ),
        };
      }
    }
    if (this.pendingCalls.has(callId)) {
      return {
        ok: false,
        machineId,
        callId,
        code: "invalid_call",
        error: "call_id is already in flight",
      };
    }
    const machine = this.store.getMachine(machineId);
    if (!machine) {
      return {
        ok: false,
        machineId,
        callId,
        code: "machine_not_found",
        error: `machine ${machineId} does not exist`,
      };
    }
    if (machine.state === "revoked") {
      return {
        ok: false,
        machineId,
        callId,
        code: "machine_revoked",
        error: `machine ${machine.name} was removed`,
      };
    }
    if (this.store.getBot(botId)?.computerMode === "none") {
      return {
        ok: false,
        machineId,
        callId,
        code: "machine_access_denied",
        error: "No computer is selected for this bot.",
      };
    }
    if (!this.store.hasMachineAccess(machineId, botId)) {
      return {
        ok: false,
        machineId,
        callId,
        code: "machine_access_denied",
        error: `bot ${botId} is not allowed on machine ${machine.name}`,
      };
    }
    const now = Date.now();
    const socket = this.findOnlineSocket(machineId, now);
    if (!socket) {
      const presence = this.getMachinePresence(machine, now);
      return {
        ok: false,
        machineId,
        callId,
        code: "machine_offline",
        error: `machine ${machine.name} is offline`,
        lastSeen: presence.lastSeen,
      };
    }

    const deadlineMs = input.deadlineMs !== undefined ? Math.floor(input.deadlineMs) : undefined;
    const deadlineAt =
      deadlineMs !== undefined ? now + deadlineMs + this.machineDeadlineGraceMs : null;
    const pendingDeadlineAt = deadlineAt ?? this.machineCallFallbackDeadline(now);

    // Rule 1, 2, 3 & Findings 1, 2:
    // - Hub's own tool descriptor decides `readonly` (never trust caller).
    // - Require a screen lease when either side says `screen`, when caller
    //   supplied `screenLease`, or when Hub does not know the tool while
    //   someone holds or has an in-flight call on this computer's screen.
    //   Known non-screen tools (files, commands, agents) stay free.
    const toolMeta = this.screenToolMeta(machine, tool);
    const screenLease = input.screenLease;
    // N2: an explicit non-screen kind (fs, run, agent) stated by the broker stays
    // free even when the Hub does not know the tool. Only a call with no stated
    // kind and an unknown tool requires a lease while the screen is active.
    const unknownWhileActive =
      !toolMeta.known &&
      input.kind === undefined &&
      this.screenLeases.hasActiveScreenOrInflight(machineId);
    const enforceScreenLease =
      toolMeta.isScreen ||
      input.kind === "screen" ||
      screenLease !== undefined ||
      unknownWhileActive;
    let screenInflight = false;
    const screenReadonly = toolMeta.known ? toolMeta.readonly : false;
    if (enforceScreenLease) {
      if (!screenLease) {
        return {
          ok: false,
          machineId,
          callId,
          code: "screen_lease_lost",
          error: "A screen lease is required for screen calls; nothing was sent.",
        };
      }
      const inflightDeadline = deadlineAt ?? pendingDeadlineAt;
      const check = this.screenLeases.verifyAndBeginInflight({
        machineId,
        botId,
        sessionId: screenLease.sessionId,
        runId: screenLease.runId,
        fence: screenLease.fence,
        callId,
        readonly: screenReadonly,
        deadlineAt: inflightDeadline,
      });
      this.broadcastScreenLeaseChanges(check.changedMachines);
      if (!check.ok) {
        this.scheduleScreenWakeups();
        void this.refreshAlarm().catch(() => undefined);
        return {
          ok: false,
          machineId,
          callId,
          code: check.code,
          error: check.error,
        };
      }
      screenInflight = true;
    }

    const effectiveRunId = input.runId ?? screenLease?.runId ?? null;
    const effectiveSessionId = input.sessionId ?? screenLease?.sessionId ?? null;

    // Ask-first safety net:
    // 1. Recursive delete check on parsed `run_exec` argument lists.
    if (tool === "run_exec") {
      const cmd = typeof args.cmd === "string" ? args.cmd : "";
      const cmdArgs = Array.isArray(args.args)
        ? args.args.filter((entry): entry is string => typeof entry === "string")
        : [];
      const cwd = typeof args.cwd === "string" ? args.cwd : null;
      const runCreatedDirs = effectiveRunId
        ? this.store.listRunCreatedDirs(effectiveRunId, machineId)
        : [];
      const deleteCheck = inspectCommandForRecursiveDelete(
        { cmd, args: cmdArgs, cwd },
        { runCreatedDirs },
      );
      if (deleteCheck.needsDeleteGrant) {
        const targetLabel = deleteCheck.target ?? "rm -r";
        const refusalKey = refusalKeyForStep(targetLabel, ["delete"]);
        const granted = this.store.consumeStepGrant({
          botId,
          sessionId: effectiveSessionId,
          runId: effectiveRunId,
          machineId,
          kinds: ["delete"],
          callId,
        });
        if (!granted) {
          if (screenInflight) this.completeScreenInflight(callId, false);
          const refusalCount = effectiveRunId
            ? this.store.recordStepRefusal(effectiveRunId, machineId, refusalKey)
            : 1;
          return {
            ok: false,
            machineId,
            callId,
            code: "step_approval_required",
            error: formatStepRefusalMessage({
              label: targetLabel,
              kinds: ["delete"],
              machineName: machine.name,
              refusalCount,
            }),
          };
        }
        if (effectiveRunId) {
          this.store.clearStepRefusal(effectiveRunId, machineId, refusalKey);
        }
      }
    }

    // 2. Changing screen calls checked against the last parsed look.
    const isKnownNonReadonlyScreen = toolMeta.known && toolMeta.isScreen && !toolMeta.readonly;
    if (isChangingScreenTool(tool, isKnownNonReadonlyScreen) && !screenReadonly) {
      let parsedLook: ParsedScreenLook | null = null;
      let allParsedLooks: ParsedScreenLook[] = [];
      if (effectiveRunId) {
        const toParsed = (storedLook: ReturnType<HubStore["getScreenLook"]>): ParsedScreenLook | null => {
          if (!storedLook) return null;
          let matched: MatchedScreenElement[] = [];
          try {
            const parsed = JSON.parse(storedLook.matchedJson) as unknown;
            if (Array.isArray(parsed)) matched = parsed as MatchedScreenElement[];
          } catch {
            matched = [];
          }
          return {
            snapshotId: storedLook.snapshotId,
            windowId: storedLook.windowId,
            pid: storedLook.pid,
            appName: storedLook.appName,
            windowTitle: storedLook.windowTitle,
            sourceTool: storedLook.sourceTool,
            matched,
            truncated: storedLook.truncated,
          };
        };
        allParsedLooks = this.store
          .listScreenLooks(machineId, effectiveRunId)
          .map((row) => toParsed(row))
          .filter((item): item is ParsedScreenLook => item !== null);
        const rawToken =
          typeof args.element_token === "string"
            ? args.element_token
            : typeof args.ref === "string"
              ? args.ref
              : null;
        let tokenSnapshotId: string | null = null;
        if (rawToken && rawToken.includes(":")) {
          tokenSnapshotId = rawToken.slice(0, rawToken.lastIndexOf(":")) || null;
        }
        const callWindowId = typeof args.window_id === "number" ? args.window_id : null;
        parsedLook = toParsed(
          this.store.getScreenLook(machineId, effectiveRunId, {
            windowId: callWindowId,
            snapshotId: tokenSnapshotId,
          }),
        );
      }
      const inspection = inspectScreenCall(tool, args, parsedLook, allParsedLooks);
      if (inspection.action === "batch_multiple") {
        if (screenInflight) this.completeScreenInflight(callId, false);
        const refusalKey = refusalKeyForStep(inspection.labels.join(", "), inspection.kinds);
        const refusalCount = effectiveRunId
          ? this.store.recordStepRefusal(effectiveRunId, machineId, refusalKey)
          : 1;
        return {
          ok: false,
          machineId,
          callId,
          code: "step_approval_required",
          error: formatStepRefusalMessage({
            label: inspection.labels.join(", "),
            kinds: inspection.kinds,
            machineName: machine.name,
            refusalCount,
            splitBatch: true,
          }),
        };
      }
      if (inspection.action === "match") {
        const refusalKey = refusalKeyForStep(inspection.label, inspection.kinds);
        const granted = this.store.consumeStepGrant({
          botId,
          sessionId: effectiveSessionId,
          runId: effectiveRunId,
          machineId,
          kinds: inspection.kinds,
          callId,
        });
        if (!granted) {
          if (screenInflight) this.completeScreenInflight(callId, false);
          const refusalCount = effectiveRunId
            ? this.store.recordStepRefusal(effectiveRunId, machineId, refusalKey)
            : 1;
          return {
            ok: false,
            machineId,
            callId,
            code: "step_approval_required",
            error: formatStepRefusalMessage({
              label: inspection.label,
              kinds: inspection.kinds,
              machineName: machine.name,
              refusalCount,
            }),
          };
        }
        if (effectiveRunId) {
          this.store.clearStepRefusal(effectiveRunId, machineId, refusalKey);
        }
      } else if (inspection.action === "unknown" && effectiveRunId) {
        this.store.noteUnknownScreenCallForActiveGrants(effectiveRunId, machineId);
      }
    }

    const createdDirs = effectiveRunId ? extractCreatedDirsFromMkdir(tool, args) : [];
    const lookArgs =
      isLookTool(tool) || tool === "run_steps"
        ? {
            ...(tool === "run_steps" && args.observe && typeof args.observe === "object"
              ? (args.observe as Record<string, unknown>)
              : args),
          }
        : undefined;

    const bot = this.store.getBot(botId);
    const botName = bot?.name;
    const botAvatar =
      bot && socket.att.botAvatar
        ? bot.avatar === "obsidian"
          ? "obsidian"
          : bot.themeColor
        : undefined;
    const callFrame: CallFrame = {
      t: "call",
      m: machineId,
      id: callId,
      bot: botId,
      ...(botName !== undefined ? { bot_name: botName } : {}),
      ...(botAvatar !== undefined ? { bot_avatar: botAvatar } : {}),
      origin,
      ...(deadlineMs !== undefined ? { deadline_ms: deadlineMs } : {}),
      mcp: {
        jsonrpc: "2.0",
        id: callId,
        method: "tools/call",
        params: { name: tool, arguments: args },
      },
    };
    this.ctx.storage.sql.exec(
      `INSERT INTO machine_calls
         (call_id, machine_id, connection_id, bot_id, origin, tool_name, status, async,
          result_json, deadline_at, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, 'dispatching', ?, NULL, ?, ?, ?)
       ON CONFLICT(call_id) DO UPDATE SET
         machine_id = excluded.machine_id,
         connection_id = excluded.connection_id,
         bot_id = excluded.bot_id,
         origin = excluded.origin,
         tool_name = excluded.tool_name,
         status = 'dispatching',
         async = excluded.async,
         result_json = NULL,
         deadline_at = excluded.deadline_at,
         created_at = excluded.created_at,
         updated_at = excluded.updated_at`,
      callId,
      machineId,
      socket.att.connectionId,
      botId,
      origin,
      tool,
      asyncJob ? 1 : 0,
      deadlineAt,
      now,
      now,
    );

    let resolveCall!: (result: MachineCallResult) => void;
    const promise = new Promise<MachineCallResult>((resolve) => {
      resolveCall = resolve;
    });
    const pending: PendingCall = {
      callId,
      machineId,
      botId,
      connectionId: socket.att.connectionId,
      async: asyncJob,
      deadlineAt: pendingDeadlineAt,
      screenReadonly: screenInflight ? screenReadonly : undefined,
      runId: effectiveRunId ?? undefined,
      createdDirs: createdDirs.length > 0 ? createdDirs : undefined,
      lookArgs,
      resolve: resolveCall,
    };
    this.pendingCalls.set(callId, pending);
    this.schedulePendingTimer(pending);

    try {
      socket.ws.send(serializeFrame(callFrame));
    } catch {
      if (pending.timer) clearTimeout(pending.timer);
      this.pendingCalls.delete(callId);
      if (screenInflight) {
        this.completeScreenInflight(callId, false);
      }
      const failure = this.failureResult(
        machineId,
        callId,
        "unknown",
        "failed to send call to machine",
      );
      this.ctx.storage.sql.exec(
        "UPDATE machine_calls SET status = 'unknown', result_json = NULL, updated_at = ? WHERE call_id = ? AND status = 'dispatching'",
        Date.now(),
        callId,
      );
      void this.refreshAlarm().catch(() => undefined);
      return failure;
    }
    void this.refreshAlarm().catch(() => undefined);
    if (asyncJob) return { ok: true, machineId, callId };
    return promise;
  }

  async cancelMachineCall(machineId: string, callId: string): Promise<MachineCancelResult> {
    const row = this.ctx.storage.sql
      .exec<{ status: string }>(
        "SELECT status FROM machine_calls WHERE call_id = ? AND machine_id = ?",
        callId,
        machineId,
      )
      .toArray()[0];
    if (!row || row.status !== "dispatching") {
      return { ok: false, code: "call_not_found", error: "call is not in flight" };
    }
    const socket = this.findOnlineSocket(machineId);
    if (!socket) {
      return { ok: false, code: "machine_offline", error: "machine is offline" };
    }
    const cancel: CancelFrame = { t: "cancel", m: machineId, id: callId };
    try {
      socket.ws.send(serializeFrame(cancel));
      return { ok: true };
    } catch {
      return { ok: false, code: "machine_offline", error: "failed to send cancel" };
    }
  }

  // ---- Single app event stream ----

  private botEventStub(botId: string): {
    watchEventsAfter(after: number): Promise<ApiEvent[]>;
    setAppWatch(enabled: boolean): Promise<void>;
  } {
    return this.env.BOT.get(this.env.BOT.idFromName(botId)) as unknown as {
      watchEventsAfter(after: number): Promise<ApiEvent[]>;
      setAppWatch(enabled: boolean): Promise<void>;
    };
  }

  private async setBotWatch(botId: string, enabled: boolean): Promise<void> {
    if (this.appWatchRpcDelayMs > 0) {
      await new Promise((resolve) => setTimeout(resolve, this.appWatchRpcDelayMs));
    }
    try {
      await this.botEventStub(botId).setAppWatch(enabled);
    } catch {
      // A missing or waking Bot DO must not break app presence.
    }
  }

  private reconcileBotWatch(botId: string): void {
    const run = (async () => {
      // Re-check after every RPC so a sync/close racing the disable/enable
      // leaves forwarding on exactly when the Hub has a synced listener.
      for (let attempt = 0; attempt < 3; attempt += 1) {
        const wanted = this.store.getBot(botId) !== null && this.hasSyncedAppSockets();
        await this.setBotWatch(botId, wanted);
        const current = this.store.getBot(botId) !== null && this.hasSyncedAppSockets();
        if (current === wanted) return;
      }
    })();
    this.ctx.waitUntil(run.catch(() => undefined));
  }

  setAppRetryDelayForTests(ms: number | null): void {
    this.appRetryBaseMs = ms === null ? 200 : Math.max(1, Math.floor(ms));
  }

  setAppWatchRpcDelayForTests(ms: number | null): void {
    this.appWatchRpcDelayMs = ms === null ? 0 : Math.max(0, Math.floor(ms));
  }

  private hasSyncedAppSockets(): boolean {
    for (const ws of this.ctx.getWebSockets("app")) {
      if (ws.readyState !== 1) continue;
      const att = this.getAppAttachment(ws);
      if (!att) continue;
      const state = this.appStates.get(att.connectionId);
      if (att.synced || (state && state.syncStarted && !state.closed)) return true;
    }
    return false;
  }

  private scheduleDisableWatchIfIdle(): void {
    if (this.hasSyncedAppSockets()) return;
    let bots: BotRecord[];
    try {
      bots = this.store.listBots();
    } catch {
      return;
    }
    for (const bot of bots) this.reconcileBotWatch(bot.id);
  }

  /** Existing hibernated sockets without a completed sync must reconnect. */
  private closeUnsyncedAppSockets(): void {
    for (const ws of this.ctx.getWebSockets("app")) {
      const att = this.getAppAttachment(ws);
      if (!att || att.synced) continue;
      this.dropAppState(ws, att);
      try {
        ws.close(1012, "sync_lost");
      } catch {
        // Socket may already be closed.
      }
    }
  }

  private sendJson(ws: WebSocket, value: unknown): boolean {
    try {
      ws.send(JSON.stringify(value));
      return true;
    } catch {
      return false;
    }
  }

  private broadcastAppEvent(event: ApiAppEvent): void {
    for (const ws of this.ctx.getWebSockets("app")) {
      if (ws.readyState !== 1) continue;
      const att = this.getAppAttachment(ws);
      if (!att) continue;
      const state = this.appStates.get(att.connectionId);
      const active = state ? state.syncStarted && !state.closed : att.synced;
      if (active) this.sendJson(ws, event);
    }
  }

  private appStateFor(ws: WebSocket, att: AppWsAttachment): AppSocketState {
    let state = this.appStates.get(att.connectionId);
    if (!state) {
      state = {
        ws,
        connectionId: att.connectionId,
        syncStarted: att.synced,
        closed: false,
        cursors: new Map(),
        pendingBots: new Set(),
        pending: new Map(),
        catchUps: new Set(),
        retryTimers: new Map(),
        retryAttempts: new Map(),
        adopted: att.synced,
      };
      this.appStates.set(att.connectionId, state);
    } else {
      state.ws = ws;
      state.closed = false;
    }
    return state;
  }

  private machineApiSnapshot(): ApiMachine[] {
    return this.store
      .listMachines()
      .filter((machine) => machine.state !== "revoked")
      .map((machine) => toApiMachine(this.toMachineInfo(machine)));
  }

  private async withAppTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
    let timer: ReturnType<typeof setTimeout> | null = null;
    try {
      return await Promise.race([
        promise,
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(new Error("app catch-up timeout")), ms);
        }),
      ]);
    } finally {
      if (timer !== null) clearTimeout(timer);
    }
  }

  private bufferBotEvent(state: AppSocketState, event: ApiEvent): void {
    let bySeq = state.pending.get(event.botId);
    if (!bySeq) {
      bySeq = new Map();
      state.pending.set(event.botId, bySeq);
    }
    bySeq.set(event.seq, event);
    if (bySeq.size > APP_PENDING_PER_BOT_LIMIT) {
      const first = bySeq.keys().next().value;
      if (first !== undefined) bySeq.delete(first);
      // Dropped buffered events are still in the Bot DO; a catch-up from the
      // delivered cursor recovers them instead of leaving a silent gap.
      this.requestBotCatchUp(state, event.botId);
    }
  }

  private sendBotEvent(state: AppSocketState, event: ApiEvent): boolean {
    if (state.closed) return false;
    if (!this.sendJson(state.ws, event)) return false;
    state.cursors.set(event.botId, event.seq);
    return true;
  }

  private deliverBotEventToState(state: AppSocketState, event: ApiEvent): void {
    if (state.closed) return;
    const cursor = state.cursors.get(event.botId);
    if (cursor === undefined) {
      this.sendBotEvent(state, event);
      return;
    }
    if (event.seq <= cursor) return;
    if (event.seq > cursor + 1) {
      this.bufferBotEvent(state, event);
      this.requestBotCatchUp(state, event.botId);
      return;
    }
    this.sendBotEvent(state, event);
  }

  private clearBotRetry(state: AppSocketState, botId: string): void {
    const timer = state.retryTimers.get(botId);
    if (timer !== undefined) {
      clearTimeout(timer);
      state.retryTimers.delete(botId);
    }
    state.retryAttempts.delete(botId);
  }

  private clearAllRetries(state: AppSocketState): void {
    for (const timer of state.retryTimers.values()) clearTimeout(timer);
    state.retryTimers.clear();
    state.retryAttempts.clear();
  }

  private startBotCatchUp(state: AppSocketState, botId: string): void {
    if (state.closed || state.catchUps.has(botId)) return;
    const run = this.catchUpBot(state, botId).catch(() => undefined);
    this.ctx.waitUntil(run);
  }

  private requestBotCatchUp(state: AppSocketState, botId: string): void {
    if (state.closed || state.catchUps.has(botId) || state.retryTimers.has(botId)) return;
    // An initial catch-up already queued by runAppSync covers every row.
    if (state.pendingBots.has(botId)) return;
    this.startBotCatchUp(state, botId);
  }

  private scheduleBotRetry(state: AppSocketState, botId: string): void {
    if (state.closed || state.retryTimers.has(botId)) return;
    const attempt = (state.retryAttempts.get(botId) ?? 0) + 1;
    state.retryAttempts.set(botId, attempt);
    const base = Math.max(1, this.appRetryBaseMs);
    const delay = Math.min(5_000, base * 2 ** Math.min(attempt - 1, 5));
    const timer = setTimeout(() => {
      state.retryTimers.delete(botId);
      if (state.closed) return;
      if (this.store.getBot(botId) === null) {
        this.ctx.waitUntil(this.setBotWatch(botId, false));
        return;
      }
      this.startBotCatchUp(state, botId);
    }, delay);
    state.retryTimers.set(botId, timer);
  }

  private async catchUpBot(state: AppSocketState, botId: string): Promise<void> {
    if (state.catchUps.has(botId)) return;
    state.catchUps.add(botId);
    let succeeded = false;
    let deleted = false;
    try {
      const cursor = state.cursors.get(botId) ?? 0;
      let events: ApiEvent[] | null = null;
      try {
        events = await this.withAppTimeout(
          this.botEventStub(botId).watchEventsAfter(cursor),
          APP_CATCHUP_TIMEOUT_MS,
        );
      } catch {
        events = null;
      }
      if (state.closed) return;
      if (this.store.getBot(botId) === null) {
        deleted = true;
        return;
      }
      if (events) {
        succeeded = true;
        this.clearBotRetry(state, botId);
        for (const event of events) {
          if (event.botId !== botId) continue;
          if (event.seq <= (state.cursors.get(botId) ?? 0)) continue;
          this.sendBotEvent(state, event);
        }
        state.pendingBots.delete(botId);
        const buffered = state.pending.get(botId);
        state.pending.delete(botId);
        if (buffered) {
          const ordered = [...buffered.values()].sort((a, b) => a.seq - b.seq);
          for (const event of ordered) {
            if (state.closed) return;
            this.deliverBotEventToState(state, event);
          }
        }
      }
    } finally {
      state.catchUps.delete(botId);
      if (deleted) {
        this.ctx.waitUntil(this.setBotWatch(botId, false));
      } else if (!state.closed && !succeeded) {
        // Keep pendingBots and the live buffer intact; the retry replays the
        // missed rows and then flushes buffered events in order.
        this.scheduleBotRetry(state, botId);
      } else if (
        !state.closed &&
        succeeded &&
        (state.pending.get(botId)?.size ?? 0) > 0
      ) {
        // Flushing the buffer hit another gap; fetch it without waiting for a
        // new event.
        this.requestBotCatchUp(state, botId);
      }
    }
  }
  private async runAppSync(state: AppSocketState, botIds: string[]): Promise<void> {
    const queue = [...botIds];
    const workerCount = Math.min(APP_CATCHUP_CONCURRENCY, Math.max(1, queue.length));
    await Promise.all(
      Array.from({ length: workerCount }, async () => {
        for (;;) {
          if (state.closed) return;
          const botId = queue.shift();
          if (botId === undefined) return;
          await this.catchUpBot(state, botId);
        }
      }),
    );
    if (state.closed) return;
    this.sendJson(state.ws, { type: "ready", at: this.now() });
    const att = this.getAppAttachment(state.ws);
    if (att) this.setAppAttachment(state.ws, { ...att, synced: true });
  }

  private handleAppMessage(ws: WebSocket, message: string): void {
    const att = this.getAppAttachment(ws);
    if (!att) {
      try {
        ws.close(1008, "invalid_app_socket");
      } catch {
        // Socket may already be closing.
      }
      return;
    }
    const state = this.appStateFor(ws, att);
    let parsed: unknown;
    try {
      parsed = JSON.parse(message);
    } catch {
      try {
        ws.close(1008, "invalid_frame");
      } catch {
        // Socket may already be closing.
      }
      return;
    }
    if (
      !parsed ||
      typeof parsed !== "object" ||
      (parsed as { type?: unknown }).type !== "sync"
    ) {
      try {
        ws.close(1008, "invalid_frame");
      } catch {
        // Socket may already be closing.
      }
      return;
    }
    if (state.syncStarted) return;
    const rawCursors = (parsed as { cursors?: unknown }).cursors;
    const cursors: Record<string, unknown> =
      rawCursors && typeof rawCursors === "object" && !Array.isArray(rawCursors)
        ? (rawCursors as Record<string, unknown>)
        : {};
    state.syncStarted = true;
    const bots = this.store.listBots();
    const botIds: string[] = [];
    for (const bot of bots) {
      botIds.push(bot.id);
      const raw = cursors[bot.id];
      const seq =
        typeof raw === "number" && Number.isFinite(raw) ? Math.max(0, Math.floor(raw)) : 0;
      state.cursors.set(bot.id, seq);
      state.pendingBots.add(bot.id);
    }
    const appState: ApiAppEvent = {
      type: "app.state",
      at: this.now(),
      bots: bots.map((bot) => toApiBot(bot)),
      machines: this.machineApiSnapshot(),
      inboxCounts: this.deck.inboxCounts(),
    };
    this.sendJson(ws, appState);
    const run = this.runAppSync(state, botIds);
    this.ctx.waitUntil(run.catch(() => undefined));
  }

  private dropAppState(ws: WebSocket, att: AppWsAttachment): void {
    const state = this.appStates.get(att.connectionId);
    if (state) {
      state.closed = true;
      this.clearAllRetries(state);
      this.appStates.delete(att.connectionId);
    }
    this.setAppAttachment(ws, { ...att, synced: false });
  }

  private closeAppSocket(ws: WebSocket, code: number, reason: string): void {
    const att = this.getAppAttachment(ws);
    if (!att) return;
    this.dropAppState(ws, att);
    try {
      if (code >= 1000 && code < 5000 && ![1004, 1005, 1006, 1015].includes(code)) {
        ws.close(code, reason);
      } else {
        ws.close();
      }
    } catch {
      // Socket may already be closed.
    }
    this.scheduleDisableWatchIfIdle();
  }

  /**
   * Publish events from one Bot DO. Batches are ordered by the Bot DO's own
   * durable outbox; a slow/failing bot only delays its own batches.
   */
  async publishBotEvents(input: { botId: string; events: ApiEvent[] }): Promise<void> {
    const events = Array.isArray(input.events) ? input.events : [];
    if (events.length === 0) return;
    if (!this.hasSyncedAppSockets()) {
      // No app stream is listening; disable after re-checking so a socket that
      // syncs while the disable RPC is in flight turns forwarding back on.
      this.reconcileBotWatch(input.botId);
      return;
    }
    for (const event of events) {
      if (event.botId !== input.botId) continue;
      this.broadcastBotEvent(event);
    }
  }

  private broadcastBotEvent(event: ApiEvent): void {
    for (const ws of this.ctx.getWebSockets("app")) {
      if (ws.readyState !== 1) continue;
      const att = this.getAppAttachment(ws);
      if (!att) continue;
      const state = this.appStates.get(att.connectionId);
      if (!state) {
        if (att.synced) this.sendJson(ws, event);
        continue;
      }
      if (state.closed || !state.syncStarted) continue;
      if (state.adopted) {
        this.sendJson(ws, event);
        continue;
      }
      if (state.pendingBots.has(event.botId)) {
        this.bufferBotEvent(state, event);
        continue;
      }
      this.deliverBotEventToState(state, event);
    }
  }

  /** Close every app event stream owned by a revoked device at once. */
  async closeAppEventStreamsForDevice(deviceId: string): Promise<number> {
    if (!deviceId) return 0;
    let closed = 0;
    for (const ws of this.ctx.getWebSockets("app")) {
      const att = this.getAppAttachment(ws);
      if (!att || att.deviceId !== deviceId) continue;
      this.dropAppState(ws, att);
      try {
        ws.close(1008, "device_revoked");
      } catch {
        // Socket may already be closing.
      }
      closed += 1;
    }
    this.scheduleDisableWatchIfIdle();
    void this.refreshAlarm().catch(() => undefined);
    return closed;
  }

  // ---- WebSocket Hibernation handlers ----

  async webSocketMessage(ws: WebSocket, message: string | ArrayBuffer): Promise<void> {
    const appAtt = this.getAppAttachment(ws);
    if (appAtt) {
      if (typeof message !== "string") {
        ws.close(1003, "text_frames_only");
        return;
      }
      this.handleAppMessage(ws, message);
      return;
    }
    const att = this.getAttachment(ws);
    if (
      this.isUnauthenticatedNodeSocket(att) &&
      this.now() - att.connectedAt >= NODE_HANDSHAKE_TIMEOUT_MS
    ) {
      this.closeUnauthenticatedSocket(ws, att, "handshake_timeout");
      await this.refreshAlarm();
      return;
    }
    if (typeof message !== "string") {
      ws.close(1003, "text_frames_only");
      return;
    }
    let frame: Frame;
    try {
      frame = parseFrameJson(message);
    } catch {
      ws.close(1008, "invalid_frame");
      return;
    }
    if (!isNodeToHubFrame(frame)) {
      ws.close(1008, "invalid_direction");
      return;
    }

    if (att.stage === "awaiting_hello") {
      if (frame.t !== "hello") {
        ws.close(1008, "expected_hello");
        return;
      }
      if (frame.hub_id !== this.hubId) {
        ws.close(1008, "hub_id_mismatch");
        return;
      }
      const machine = this.store.getMachine(frame.m);
      if (!machine || machine.state !== "active" || !machine.pubkey) {
        ws.close(1008, "machine_not_active");
        return;
      }
      const nonce = generateChallengeNonce();
      this.setAttachment(ws, {
        ...att,
        stage: "awaiting_auth",
        machineId: machine.id,
        hubId: frame.hub_id,
        nonce,
        platform: frame.platform,
        nodeVersion: frame.node_version,
      });
      const challenge: ChallengeFrame = { t: "challenge", nonce };
      ws.send(serializeFrame(challenge));
      return;
    }

    if (att.stage === "awaiting_auth") {
      if (frame.t !== "auth" || !att.machineId || !att.nonce || !att.hubId) {
        ws.close(1008, "expected_auth");
        return;
      }
      const machine = this.store.getMachine(att.machineId);
      if (!machine || machine.state !== "active" || !machine.pubkey) {
        ws.close(1008, "machine_not_active");
        return;
      }
      const valid = await verifyEd25519Challenge(
        machine.pubkey,
        frame.sig,
        att.nonce,
        machine.id,
        att.hubId,
      );
      if (!valid) {
        ws.close(1008, "invalid_signature");
        return;
      }
      const current = this.store.getMachine(machine.id);
      if (!current || current.state !== "active" || !current.pubkey) {
        ws.close(1008, "machine_not_active");
        return;
      }

      const wasOnline = this.findOnlineSocket(machine.id) !== null;
      for (const other of this.ctx.getWebSockets("node")) {
        if (other === ws) {
          continue;
        }
        const otherAtt = this.getAttachment(other);
        if (otherAtt.stage === "authenticated" && otherAtt.machineId === machine.id) {
          this.failPendingCallsForConnection(otherAtt.connectionId, "machine reconnected");
          this.setAttachment(other, { ...otherAtt, stage: "superseded" });
          try {
            other.close(1000, "superseded_by_reconnect");
          } catch {
            // Socket may already be closing.
          }
        }
      }

      const now = Date.now();
      this.setAttachment(ws, {
        stage: "authenticated",
        connectionId: att.connectionId,
        connectedAt: att.connectedAt,
        lastHeartbeatAt: now,
        machineId: machine.id,
        hubId: att.hubId,
        ...(att.botAvatar ? { botAvatar: true } : {}),
      });
      const nodeVersion = att.nodeVersion ?? current.nodeVersion;
      this.store.updateMachineRuntime(machine.id, {
        platform: att.platform ?? current.platform,
        nodeVersion,
        lastSeen: now,
      });
      this.updates.connected(machine.id, nodeVersion, current.nodeVersion);
      const reconnectedChanged = this.screenLeases.markMachineOnline(machine.id);
      if (reconnectedChanged.length > 0) {
        this.broadcastScreenLeaseChanges(reconnectedChanged);
      }
      // N1: markMachineOnline may have expired waiters (timeout/offline) or promoted one.
      this.scheduleScreenWakeups();
      // Older apps ignore this frame; newer ones answer with `update_info`.
      const features: HubFeaturesFrame = { t: "hub_features", remote_update: true };
      ws.send(serializeFrame(features));
      if (!wasOnline) {
        this.queueMachineStatus(machine.id, { online: true, lastSeen: now });
      } else if (nodeVersion !== current.nodeVersion) {
        this.broadcastMachinesChanged();
      }
      await this.refreshAlarm();
      return;
    }

    if (att.stage !== "authenticated" || !att.machineId) {
      ws.close(1008, "invalid_stage");
      return;
    }

    const boundMachineId = att.machineId;
    if ("m" in frame && frame.m !== boundMachineId) {
      ws.close(1008, "identity_mismatch");
      return;
    }

    const now = Date.now();
    const updatedAtt: NodeWsAttachment = { ...att, lastHeartbeatAt: now };
    this.setAttachment(ws, updatedAtt);
    try {
      this.store.touchMachine(boundMachineId, now);
    } catch {
      ws.close(1008, "machine_not_active");
      return;
    }

    switch (frame.t) {
      case "status": {
        try {
          this.store.reportMachineTools(boundMachineId, frame.tools_hash, frame.tools);
          this.store.updateMachineRuntime(boundMachineId, {
            paused: frame.paused,
            lastSeen: now,
          });
        } catch {
          ws.close(1008, "machine_not_active");
        }
        return;
      }
      case "ping": {
        const pong: PongFrame = frame.ts !== undefined ? { t: "pong", ts: frame.ts } : { t: "pong" };
        ws.send(serializeFrame(pong));
        return;
      }
      case "pong":
        return;
      case "result": {
        const row = this.ctx.storage.sql
          .exec<{
            machine_id: string;
            connection_id: string;
            status: string;
            bot_id: string;
            tool_name: string;
            async: number;
          }>(
            "SELECT machine_id, connection_id, status, bot_id, tool_name, async FROM machine_calls WHERE call_id = ?",
            frame.id,
          )
          .toArray()[0];
        if (!row || row.machine_id !== boundMachineId) return;
        const outcome = callOutcomeOf(frame);
        const settle = () => {
          if (!outcome) return;
          this.ctx.storage.sql.exec(
            "UPDATE machine_calls SET outcome = ? WHERE call_id = ? AND outcome IS NULL",
            outcome,
            frame.id,
          );
          this.settleFromResult(row.bot_id, frame.id);
        };
        const mcpObj = frame.mcp as { error?: unknown; result?: unknown } | undefined;
        const mcpResultObj =
          mcpObj?.result && typeof mcpObj.result === "object"
            ? (mcpObj.result as { isError?: boolean })
            : undefined;
        const mcpHasError = mcpObj?.error !== undefined || mcpResultObj?.isError === true;
        const pendingForResult = this.pendingCalls.get(frame.id);
        const machineForMeta = this.store.getMachine(boundMachineId);
        const isReadonlyScreen =
          pendingForResult?.screenReadonly === true ||
          (machineForMeta ? (() => {
            const meta = this.screenToolMeta(machineForMeta, row.tool_name);
            return meta.isScreen && meta.readonly;
          })() : false);
        // Finding 19: require a present, non-error MCP result to clear needs_look.
        const readonlyOk =
          isReadonlyScreen && frame.status === "ok" && mcpObj?.result !== undefined && !mcpHasError;
        if (row.status === "timeout" || row.status === "unknown") {
          // Too late for the run, but it still says whether the step happened and
          // releases any in-flight screen guard.
          this.completeScreenInflight(frame.id, false);
          settle();
          return;
        }
        if (row.connection_id !== updatedAtt.connectionId || row.status !== "dispatching") return;
        const resultFrame: ResultFrame = frame;
        const result: MachineCallResult = {
          ok: true,
          machineId: boundMachineId,
          callId: resultFrame.id,
          status: resultFrame.status,
          ms: resultFrame.ms,
          ...(resultFrame.mcp !== undefined
            ? { mcp: resultFrame.mcp as unknown as MachineJsonRpcResponse }
            : {}),
          ...(resultFrame.error !== undefined ? { error: resultFrame.error } : {}),
        };
        const deliverable = row.async === 1 ? this.capResultForStorage(result) : result;
        if (row.async === 1) {
          this.ctx.storage.sql.exec(
            "UPDATE machine_calls SET status = ?, result_json = ?, updated_at = ? WHERE call_id = ?",
            frame.status,
            JSON.stringify(deliverable),
            now,
            frame.id,
          );
        } else {
          this.ctx.storage.sql.exec(
            "UPDATE machine_calls SET status = ?, updated_at = ? WHERE call_id = ?",
            frame.status,
            now,
            frame.id,
          );
        }
        // The bot may have restarted or stopped waiting before this arrived.
        this.completeScreenInflight(frame.id, readonlyOk);
        // Save minimal look data (matched button/menu rows only, merging diffs)
        // and mkdir directories (only exit_code: 0!) while the run is still active.
        if (
          pendingForResult?.runId &&
          !this.store.isStepRunEnded(pendingForResult.runId) &&
          frame.status === "ok" &&
          !mcpHasError
        ) {
          const observePayload =
            row.tool_name === "run_steps" ? extractObserveResult(mcpObj?.result) : null;
          if ((isLookTool(row.tool_name) && mcpObj?.result !== undefined) || observePayload) {
            const incoming = parseScreenLook(
              observePayload ? "get_window_state" : row.tool_name,
              observePayload ?? mcpObj!.result,
              pendingForResult.lookArgs ?? {},
            );
            const prevStored = this.store.getScreenLook(boundMachineId, pendingForResult.runId, {
              windowId: incoming.windowId,
            });
            let prevLook: ParsedScreenLook | null = null;
            if (prevStored) {
              let matched: MatchedScreenElement[] = [];
              try {
                const parsed = JSON.parse(prevStored.matchedJson) as unknown;
                if (Array.isArray(parsed)) matched = parsed as MatchedScreenElement[];
              } catch {
                matched = [];
              }
              prevLook = {
                snapshotId: prevStored.snapshotId,
                windowId: prevStored.windowId,
                pid: prevStored.pid,
                appName: prevStored.appName,
                windowTitle: prevStored.windowTitle,
                sourceTool: prevStored.sourceTool,
                matched,
                truncated: prevStored.truncated,
              };
            }
            const merged = mergeScreenLook(prevLook, incoming);
            this.store.saveScreenLook({
              machineId: boundMachineId,
              runId: pendingForResult.runId,
              snapshotId: merged.snapshotId,
              windowId: merged.windowId,
              pid: merged.pid,
              appName: merged.appName,
              windowTitle: merged.windowTitle,
              sourceTool: merged.sourceTool,
              matchedJson: JSON.stringify(merged.matched),
              truncated: merged.truncated,
            });
          }
          if (pendingForResult.createdDirs && pendingForResult.createdDirs.length > 0) {
            const structuredExit =
              mcpObj?.result && typeof mcpObj.result === "object"
                ? (mcpObj.result as Record<string, unknown>).exit_code
                : undefined;
            const contentTexts =
              mcpObj?.result &&
              typeof mcpObj.result === "object" &&
              Array.isArray((mcpObj.result as Record<string, unknown>).content)
                ? ((mcpObj.result as Record<string, unknown>).content as Array<Record<string, unknown>>)
                    .filter((b) => b && b.type === "text" && typeof b.text === "string")
                    .map((b) => String(b.text))
                    .join("\n")
                : "";
            const exitOk = structuredExit === 0 || /^exit_code:\s*0\b/.test(contentTexts);
            if (exitOk) {
              for (const dir of pendingForResult.createdDirs) {
                this.store.recordRunCreatedDir(pendingForResult.runId, boundMachineId, dir);
              }
            }
          }
        }
        settle();
        const pending = this.pendingCalls.get(frame.id);
        if (pending) {
          if (pending.timer) {
            clearTimeout(pending.timer);
          }
          this.pendingCalls.delete(frame.id);
          pending.resolve(deliverable);
        }
        if (row.async === 1) {
          this.notifyAsyncResult(row.bot_id, frame.id);
        }
        void this.refreshAlarm().catch(() => undefined);
        return;
      }
      case "update_info": {
        this.updates.info(
          boundMachineId,
          updatedAtt.connectionId,
          this.store.getMachine(boundMachineId)?.nodeVersion ?? null,
          frame,
        );
        this.broadcastMachinesChanged();
        await this.refreshAlarm();
        return;
      }
      case "update_status": {
        if (this.updates.job(boundMachineId, frame.job)) {
          this.broadcastMachinesChanged();
          await this.refreshAlarm();
        }
        return;
      }
      case "hello":
      case "auth": {
        ws.close(1008, "already_authenticated");
        return;
      }
    }
  }

  /**
   * One idempotent endpoint for close and error. Marking the socket closed
   * first makes a following close callback a no-op, and computing presence
   * afterwards keeps another live socket for the same machine Connected.
   */
  private disconnectAuthenticatedSocket(
    ws: WebSocket,
    att: NodeWsAttachment,
    callFailure: string,
  ): void {
    if (att.stage !== "authenticated" || !att.machineId) return;
    const machineId = att.machineId;
    const now = Date.now();
    this.setAttachment(ws, { ...att, stage: "closed" });
    try {
      this.store.updateMachineRuntime(machineId, { lastSeen: now });
    } catch {
      // Machine may have been removed.
    }
    this.failPendingCallsForConnection(att.connectionId, callFailure);
    try {
      const record = this.store.getMachine(machineId);
      if (record) {
        const presence = this.getMachinePresence(record, now);
        this.queueMachineStatus(machineId, presence);
        if (!presence.online) {
          const changed = this.screenLeases.markMachineOffline(machineId);
          this.broadcastScreenLeaseChanges(changed);
        }
      }
    } catch {
      // Machine may have been removed.
    }
  }

  async webSocketClose(
    ws: WebSocket,
    code: number,
    reason: string,
    _wasClean: boolean,
  ): Promise<void> {
    const appAtt = this.getAppAttachment(ws);
    if (appAtt) {
      this.closeAppSocket(ws, code, reason);
      await this.refreshAlarm();
      return;
    }
    const att = this.getAttachment(ws);
    if (att.stage === "authenticated" && att.machineId) {
      this.disconnectAuthenticatedSocket(ws, att, "machine disconnected during call");
    }
    await this.refreshAlarm();
  }

  async webSocketError(ws: WebSocket, _error: unknown): Promise<void> {
    const appAtt = this.getAppAttachment(ws);
    if (appAtt) {
      this.dropAppState(ws, appAtt);
      try {
        ws.close(1011, "connection_error");
      } catch {
        // Socket may already be closed.
      }
      this.scheduleDisableWatchIfIdle();
      await this.refreshAlarm();
      return;
    }
    const att = this.getAttachment(ws);
    if (att.stage === "authenticated" && att.machineId) {
      this.disconnectAuthenticatedSocket(ws, att, "machine connection error during call");
      try {
        ws.close(1011, "connection_error");
      } catch {
        // Socket may already be closed.
      }
    }
    await this.refreshAlarm();
  }
}
