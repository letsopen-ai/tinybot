import { DurableObject } from "cloudflare:workers";
import {
  MACHINE_ONLINE_WINDOW_MS,
  isNodeToHubFrame,
  parseFrameJson,
  serializeFrame,
  type CallFrame,
  type CancelFrame,
  type ChallengeFrame,
  type Frame,
  type MachineCallInput,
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
import { countToolSets, type MachineCapabilities, type RpcStoredToolSet } from "./hub/capabilities";
import { generateChallengeNonce, verifyEd25519Challenge } from "./machines/crypto";
import {
  baseMachineName,
  machineNameWithSuffix,
  type PairingRedeemInput,
  type PairingRedeemResult,
} from "./machines/pairing";
import {
  RunTokenError,
  RunTokenService,
  type IssueRunTokenInput,
  type VerifiedRunToken,
  type VerifyRunTokenRequirements,
} from "./hub/rpc-auth";
import { initializeSchema, type InitializeSchemaResult } from "./hub/schema";
import { RoutineScheduler } from "./routines/scheduler";
import { PushService } from "./push/service";
import { ConnectorService } from "./connectors/service";
import { ConnectorStore } from "./connectors/store";
import type { ApiApprovalDecision, Origin } from "@tinybots/protocol";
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
  type DeviceRemovalResult,
  type PasskeyRecord,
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
  type UsageSummary,
} from "./hub/store";
import type { Env } from "./env";
import { isValidTimeZone } from "./routines/schedule";
import {
  USAGE_SETTINGS_KEY,
  buildUsageSummary,
  dailyLimitStatus,
  defaultUsageSettings,
  evaluateDailyLimit,
  localDayKey,
  mergeUsageSettings,
  normalizeUsageSettings,
  summaryDayRange,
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
export const NODE_HANDSHAKE_TIMEOUT_MS = 15_000;
export const MAX_UNAUTHENTICATED_NODE_SOCKETS = 8;

type WsStage =
  | "awaiting_hello"
  | "awaiting_auth"
  | "authenticated"
  | "superseded"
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
}

interface PendingCall {
  callId: string;
  machineId: string;
  botId: string;
  connectionId: string;
  async: boolean;
  resolve: (result: MachineCallResult) => void;
  timer?: ReturnType<typeof setTimeout>;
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
  platform: Platform;
  bots: string[] | null;
  toolsHash: string | null;
  toolsJson: string;
  paused: boolean;
  nodeVersion: string | null;
  online: boolean;
  lastSeen: number | null;
  createdAt: number;
  updatedAt: number;
}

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
  private readonly routines: RoutineScheduler;
  private readonly connectors: ConnectorService;
  private readonly push: PushService;
  private readonly runTokens: RunTokenService;
  private testNowOverride: number | null = null;
  private readonly pendingCalls = new Map<string, PendingCall>();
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
    this.connectors = new ConnectorService(
      new ConnectorStore(ctx.storage.sql, { transactionSync }),
      env,
      { getApproval: (id) => this.store.getApproval(id) },
    );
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
      notifyOutcome: (input) => this.push.scheduleRunOutcome(input),
    });
    this.runTokens = new RunTokenService({ sql: ctx.storage.sql });
    ctx.blockConcurrencyWhile(async () => {
      this.schemaInfo = initializeSchema(ctx.storage.sql, { transactionSync });
      this.store.purgeDeletedMemories(this.now() - MEMORY_RETENTION_MS);
      this.store.purgeRoutineHistory(this.now() - MEMORY_RETENTION_MS);
      this.push.resumePending();
      await this.refreshAlarm();
    });
    ctx.setWebSocketAutoResponse(
      new WebSocketRequestResponsePair(AUTO_PING_REQUEST, AUTO_PONG_RESPONSE),
    );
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
    await this.routines.alarm();
    this.expireUnauthenticatedNodeSockets();
    await this.refreshAlarm();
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
   * Arms one Durable Object alarm for the earliest routine or unauthenticated
   * node handshake deadline. This lets the Hub hibernate between alarms and
   * avoids in-memory timers that would keep it awake.
   */
  private async refreshAlarm(): Promise<void> {
    const routineAt = this.routines.nextAlarmAt();
    const handshakeAt = this.nextUnauthenticatedDeadline();
    const candidates = [routineAt, handshakeAt].filter(
      (value): value is number => value !== null,
    );
    if (candidates.length === 0) {
      await this.ctx.storage.deleteAlarm();
      return;
    }
    await this.ctx.storage.setAlarm(Math.min(...candidates));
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
      this.setAttachment(server, {
        stage: "awaiting_hello",
        connectionId: crypto.randomUUID(),
        connectedAt: now,
        lastHeartbeatAt: now,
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
    return this.store.createBot(input);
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
      try {
        const bot = this.env.BOT.get(this.env.BOT.idFromName(botId)) as unknown as {
          deleteAllImages(botId: string): Promise<void>;
        };
        await bot.deleteAllImages(botId);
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
    return this.store.deleteSession(sessionId);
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
  ): Promise<PairingCodeRecord> {
    return this.store.createPairingCode(input);
  }

  async consumePairingCode(codeHash: string, at?: number): Promise<PairingCodeRecord> {
    return this.store.consumePairingCode(codeHash, at);
  }

  async pairMachine(input: Parameters<HubStore["pairMachine"]>[0]): Promise<MachineRecord> {
    return this.store.pairMachine(input);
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
    return this.store.approveMachine(machineId, input);
  }

  async renameMachine(machineId: string, name: string): Promise<MachineRecord> {
    return this.store.renameMachine(machineId, name);
  }

  async revokeMachine(machineId: string): Promise<MachineRecord> {
    const revoked = this.store.revokeMachine(machineId);
    this.disconnectRevokedMachine(revoked);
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
      return { ok: true, machine: this.store.renameMachine(machineId, name) };
    } catch (error) {
      if (error instanceof HubError) {
        return { ok: false, code: error.code, error: error.message };
      }
      throw error;
    }
  }

  private disconnectRevokedMachine(revoked: MachineRecord): void {
    this.failPendingCallsForMachine(revoked.id, `machine ${revoked.name} was removed`);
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
    return this.store.setMachineAllowedBots(machineId, botIds);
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
    return this.store.createDevice(input);
  }
  async getDevice(deviceId: string): Promise<DeviceRecord | null> {
    return this.store.getDevice(deviceId);
  }

  async listDevices(): Promise<DeviceRecord[]> {
    return this.store.listDevices();
  }

  async claimBootstrapCode(codeHash: string, at?: number): Promise<boolean> {
    return this.store.claimBootstrapCode(codeHash, at);
  }


  async getDeviceByTokenHash(tokenHash: string): Promise<DeviceRecord | null> {
    return this.store.getDeviceByTokenHash(tokenHash);
  }

  async touchDevice(deviceId: string, at?: number): Promise<DeviceRecord> {
    return this.store.touchDevice(deviceId, at);
  }

  async revokeDevice(deviceId: string, at?: number): Promise<DeviceRecord> {
    return this.store.removeDevice(deviceId, { at }).device;
  }

  async removeDevice(
    deviceId: string,
    input: Parameters<HubStore["removeDevice"]>[1],
  ): Promise<DeviceRemovalResult> {
    return this.store.removeDevice(deviceId, input);
  }

  async tryRemoveDevice(
    deviceId: string,
    input: Parameters<HubStore["removeDevice"]>[1],
  ): Promise<
    | { ok: true; result: DeviceRemovalResult }
    | { ok: false; code: string; error: string }
  > {
    try {
      return { ok: true, result: this.store.removeDevice(deviceId, input) };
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
  async redeemDeviceInvite(
    codeHash: string,
    at?: number,
  ): Promise<DeviceInviteRecord | null> {
    try {
      return this.store.consumeDeviceInvite(codeHash, at);
    } catch (error) {
      if (error instanceof HubError) {
        return null;
      }
      throw error;
    }
  }

  // -------------------------------------------------------------------------
  // Passkeys and WebAuthn challenges
  // -------------------------------------------------------------------------

  async createPasskey(
    input: Parameters<HubStore["createPasskey"]>[0],
  ): Promise<PasskeyRecord> {
    return this.store.createPasskey(input);
  }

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

  async touchPasskey(passkeyId: string, counter: number, at?: number): Promise<PasskeyRecord> {
    return this.store.touchPasskey(passkeyId, counter, at);
  }

  async deletePasskey(
    passkeyId: string,
    expectedUsedBy?: readonly string[],
  ): Promise<PasskeyRecord | null> {
    return this.store.deletePasskey(passkeyId, expectedUsedBy);
  }

  async tryDeletePasskey(
    passkeyId: string,
    expectedUsedBy?: readonly string[],
  ): Promise<
    | { ok: true; passkey: PasskeyRecord | null }
    | { ok: false; code: string; error: string }
  > {
    try {
      return { ok: true, passkey: this.store.deletePasskey(passkeyId, expectedUsedBy) };
    } catch (error) {
      if (error instanceof HubError) {
        return { ok: false, code: error.code, error: error.message };
      }
      throw error;
    }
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
    return approval;
  }

  async getApproval(id: string): Promise<ApprovalRecord | null> {
    return this.store.getApproval(id);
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
    return resolved;
  }

  async decideApproval(
    id: string,
    input: { decision: ApiApprovalDecision; decisionBy?: string | null; resolvedAt?: number },
  ): Promise<ApprovalRecord> {
    const before = this.store.getApproval(id);
    const soulSiblings =
      before?.kind === "soul" && before.status === "pending" && input.decision !== "deny"
        ? this.store
            .listApprovals({ botId: before.botId, status: "pending" })
            .filter((approval) => approval.kind === "soul" && approval.id !== id)
        : [];
    const resolved = this.store.decideApproval(id, input);
    this.push.dropApproval(id);
    // Confirming a soul proposal cancels any other pending soul proposals for
    // the same bot. Drop their pushes and emit resolved events so their cards
    // do not stay stale in open chats.
    for (const sibling of soulSiblings) {
      const updated = this.store.getApproval(sibling.id);
      if (!updated || updated.status !== "cancelled") continue;
      this.push.dropApproval(updated.id);
      try {
        const bot = this.env.BOT.get(this.env.BOT.idFromName(updated.botId)) as unknown as {
          applyApprovalDecision(botId: string, approvalId: string): Promise<void>;
        };
        await bot.applyApprovalDecision(updated.botId, updated.id);
      } catch {
        // The decision is saved; a missing Bot DO must not undo it.
      }
    }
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

  async createConnector(
    input: Parameters<ConnectorService["createConnector"]>[0],
  ): Promise<Awaited<ReturnType<ConnectorService["createConnector"]>>> {
    return this.connectors.createConnector(input);
  }

  async updateConnector(
    id: string,
    patch: Parameters<ConnectorService["updateConnector"]>[1],
  ): Promise<Awaited<ReturnType<ConnectorService["updateConnector"]>>> {
    return this.connectors.updateConnector(id, patch);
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
    deviceId: string,
    baseUrl?: string,
  ): Promise<Awaited<ReturnType<ConnectorService["beginSignIn"]>>> {
    return this.connectors.beginSignIn(id, deviceId, baseUrl);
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
  ): Promise<ReturnType<ConnectorService["setBotEnabled"]>> {
    return this.connectors.setBotEnabled(connectorId, botId, enabled);
  }

  async setConnectorToolPolicy(
    connectorId: string,
    botId: string,
    toolName: string,
    policy: unknown,
  ): Promise<ReturnType<ConnectorService["setToolPolicy"]>> {
    return this.connectors.setToolPolicy(connectorId, botId, toolName, policy);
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

  async notifyRunOutcome(input: {
    botId: string;
    sessionId: string;
    runId: string;
    origin: Origin;
    outcome: "finished" | "failed" | "ceiling";
    reason?: string | null;
  }): Promise<void> {
    this.push.scheduleRunOutcome(input);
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
      if (now - heardAt > MACHINE_ONLINE_WINDOW_MS) {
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
      if (now - heardAt <= MACHINE_ONLINE_WINDOW_MS) {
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

  private toMachineInfo(machine: MachineRecord): RpcMachineInfo {
    const presence = this.getMachinePresence(machine);
    const toolSet = machine.toolsHash ? this.store.getToolSet(machine.toolsHash) : null;
    return {
      id: machine.id,
      name: machine.name,
      state: machine.state,
      platform: machine.platform,
      bots: machine.bots,
      toolsHash: machine.toolsHash,
      toolsJson: JSON.stringify(toolSet?.tools ?? []),
      paused: machine.paused,
      nodeVersion: machine.nodeVersion,
      online: presence.online,
      lastSeen: presence.lastSeen,
      createdAt: machine.createdAt,
      updatedAt: machine.updatedAt,
    };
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

  private notifyAsyncResult(botId: string, callId: string, result: MachineCallResult): void {
    try {
      const stub = this.env.BOT.get(this.env.BOT.idFromName(botId)) as unknown as {
        deliverAsyncJob(callId: string, resultJson: string): Promise<string>;
      };
      this.ctx.waitUntil(
        stub.deliverAsyncJob(callId, JSON.stringify(result)).catch(() => undefined),
      );
    } catch {
      // The Bot DO pulls the stored result on its next start if a signal is lost.
    }
  }

  private finishFailedPending(
    pending: PendingCall,
    code: "unknown" | "timeout",
    error: string,
    status = "unknown",
  ): MachineCallResult {
    const result: MachineCallResult = {
      ok: false,
      machineId: pending.machineId,
      callId: pending.callId,
      code,
      error,
    };
    this.ctx.storage.sql.exec(
      "UPDATE machine_calls SET status = ?, result_json = ?, updated_at = ? WHERE call_id = ? AND status = 'dispatching'",
      status,
      pending.async ? JSON.stringify(result) : null,
      Date.now(),
      pending.callId,
    );
    if (pending.async) this.notifyAsyncResult(pending.botId, pending.callId, result);
    return result;
  }

  private failPendingCallsForConnection(connectionId: string, error: string): void {
    const now = Date.now();
    for (const [callId, pending] of [...this.pendingCalls.entries()]) {
      if (pending.connectionId !== connectionId) {
        continue;
      }
      if (pending.timer) {
        clearTimeout(pending.timer);
      }
      this.pendingCalls.delete(callId);
      const result = this.finishFailedPending(pending, "unknown", error);
      pending.resolve(result);
    }
    // Rows left dispatching without an in-memory pending entry (for example
    // before a Hub restart) are marked unknown as before.
    this.ctx.storage.sql.exec(
      "UPDATE machine_calls SET status = 'unknown', updated_at = ? WHERE connection_id = ? AND status = 'dispatching'",
      now,
      connectionId,
    );
  }

  private failPendingCallsForMachine(machineId: string, error: string): void {
    const now = Date.now();
    for (const [callId, pending] of [...this.pendingCalls.entries()]) {
      if (pending.machineId !== machineId) {
        continue;
      }
      if (pending.timer) {
        clearTimeout(pending.timer);
      }
      this.pendingCalls.delete(callId);
      const result = this.finishFailedPending(pending, "unknown", error);
      pending.resolve(result);
    }
    this.ctx.storage.sql.exec(
      "UPDATE machine_calls SET status = 'unknown', updated_at = ? WHERE machine_id = ? AND status = 'dispatching'",
      now,
      machineId,
    );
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
        bot_id: string;
        status: string;
        result_json: string | null;
      }>(
        "SELECT machine_id, bot_id, status, result_json FROM machine_calls WHERE call_id = ?",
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
    return {
      ok: false,
      machineId: row.machine_id,
      callId,
      code: row.status === "timeout" ? "timeout" : "unknown",
      error: row.status === "timeout" ? "call deadline exceeded" : "result unavailable",
    };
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
      return {
        ok: false,
        machineId,
        callId,
        code: "invalid_call",
        error: "invalid call input",
      };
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
    const botName = this.store.getBot(botId)?.name;
    const callFrame: CallFrame = {
      t: "call",
      m: machineId,
      id: callId,
      bot: botId,
      ...(botName !== undefined ? { bot_name: botName } : {}),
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
          result_json, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, 'dispatching', ?, NULL, ?, ?)
       ON CONFLICT(call_id) DO UPDATE SET
         machine_id = excluded.machine_id,
         connection_id = excluded.connection_id,
         bot_id = excluded.bot_id,
         origin = excluded.origin,
         tool_name = excluded.tool_name,
         status = 'dispatching',
         async = excluded.async,
         result_json = NULL,
         created_at = excluded.created_at,
         updated_at = excluded.updated_at`,
      callId,
      machineId,
      socket.att.connectionId,
      botId,
      origin,
      tool,
      asyncJob ? 1 : 0,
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
      resolve: resolveCall,
    };
    if (deadlineMs !== undefined) {
      pending.timer = setTimeout(() => {
        const current = this.pendingCalls.get(callId);
        if (!current) {
          return;
        }
        this.pendingCalls.delete(callId);
        const live = this.findOnlineSocket(machineId);
        if (live) {
          const cancel: CancelFrame = { t: "cancel", m: machineId, id: callId };
          try {
            live.ws.send(serializeFrame(cancel));
          } catch {
            // Socket may be closing.
          }
        }
        const result = this.finishFailedPending(
          current,
          "timeout",
          "call deadline exceeded",
          "timeout",
        );
        current.resolve(result);
      }, deadlineMs + DEADLINE_GRACE_MS);
    }
    this.pendingCalls.set(callId, pending);

    try {
      socket.ws.send(serializeFrame(callFrame));
    } catch {
      if (pending.timer) {
        clearTimeout(pending.timer);
      }
      this.pendingCalls.delete(callId);
      const failure: MachineCallResult = {
        ok: false,
        machineId,
        callId,
        code: "unknown",
        error: "failed to send call to machine",
      };
      this.ctx.storage.sql.exec(
        "UPDATE machine_calls SET status = 'unknown', result_json = ?, updated_at = ? WHERE call_id = ? AND status = 'dispatching'",
        asyncJob ? JSON.stringify(failure) : null,
        Date.now(),
        callId,
      );
      return failure;
    }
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

  // ---- WebSocket Hibernation handlers ----

  async webSocketMessage(ws: WebSocket, message: string | ArrayBuffer): Promise<void> {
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
      });
      this.store.updateMachineRuntime(machine.id, {
        platform: att.platform ?? current.platform,
        nodeVersion: att.nodeVersion ?? current.nodeVersion,
        lastSeen: now,
      });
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
            async: number;
          }>(
            "SELECT machine_id, connection_id, status, bot_id, async FROM machine_calls WHERE call_id = ?",
            frame.id,
          )
          .toArray()[0];
        if (
          !row ||
          row.machine_id !== boundMachineId ||
          row.connection_id !== updatedAtt.connectionId ||
          row.status !== "dispatching"
        ) {
          return;
        }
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
        if (row.async === 1) {
          this.ctx.storage.sql.exec(
            "UPDATE machine_calls SET status = ?, result_json = ?, updated_at = ? WHERE call_id = ?",
            frame.status,
            JSON.stringify(result),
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
        const pending = this.pendingCalls.get(frame.id);
        if (pending) {
          if (pending.timer) {
            clearTimeout(pending.timer);
          }
          this.pendingCalls.delete(frame.id);
          pending.resolve(result);
        }
        if (row.async === 1) {
          this.notifyAsyncResult(row.bot_id, frame.id, result);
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

  async webSocketClose(
    ws: WebSocket,
    _code: number,
    _reason: string,
    _wasClean: boolean,
  ): Promise<void> {
    const att = this.getAttachment(ws);
    if (att.stage === "authenticated" && att.machineId) {
      try {
        this.store.updateMachineRuntime(att.machineId, { lastSeen: Date.now() });
      } catch {
        // Machine may have been removed.
      }
      this.failPendingCallsForConnection(att.connectionId, "machine disconnected during call");
    }
    await this.refreshAlarm();
  }

  async webSocketError(ws: WebSocket, _error: unknown): Promise<void> {
    const att = this.getAttachment(ws);
    if (att.stage === "authenticated" && att.machineId) {
      this.failPendingCallsForConnection(att.connectionId, "machine connection error during call");
      try {
        ws.close(1011, "connection_error");
      } catch {
        // Socket may already be closed.
      }
    }
    await this.refreshAlarm();
  }
}
