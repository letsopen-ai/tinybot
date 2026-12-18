import { DurableObject } from "cloudflare:workers";
import { parseFrameJson, type Frame, type ToolDescriptor } from "@tinybot/protocol";
import { countToolSets, type MachineCapabilities, type RpcStoredToolSet } from "./hub/capabilities";
import {
  RunTokenError,
  RunTokenService,
  type IssueRunTokenInput,
  type VerifiedRunToken,
  type VerifyRunTokenRequirements,
} from "./hub/rpc-auth";
import { initializeSchema, type InitializeSchemaResult } from "./hub/schema";
import {
  HubError,
  HubStore,
  type ActionRecord,
  type ApprovalRecord,
  type ApprovalStatus,
  type BotRecord,
  type DeviceInviteRecord,
  type DeviceRecord,
  type MachineForBot,
  type MachineNoteRecord,
  type MachineRecord,
  type MemoryKind,
  type MemoryRecord,
  type MemoryScope,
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
  private readonly runTokens: RunTokenService;
  private schemaInfo: InitializeSchemaResult = {
    version: 0,
    fts5: false,
    appliedVersions: [],
  };

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    const transactionSync = <T>(fn: () => T): T => ctx.storage.transactionSync(fn);
    this.store = new HubStore(ctx.storage.sql, { transactionSync });
    this.runTokens = new RunTokenService({ sql: ctx.storage.sql });
    ctx.blockConcurrencyWhile(async () => {
      this.schemaInfo = initializeSchema(ctx.storage.sql, { transactionSync });
    });
  }

  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);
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
    return this.store.revokeMachine(machineId);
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
    return this.store.revokeDevice(deviceId, at);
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

  async searchMemories(
    query: string,
    filter: Parameters<HubStore["searchMemories"]>[1] = {},
  ): Promise<MemoryRecord[]> {
    return this.store.searchMemories(query, filter);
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
    return this.store.createRoutine(input);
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
    return this.store.updateRoutine(id, patch);
  }

  async markRoutineRun(
    id: string,
    input: Parameters<HubStore["markRoutineRun"]>[1],
  ): Promise<RoutineRecord> {
    return this.store.markRoutineRun(id, input);
  }

  async deleteRoutine(id: string): Promise<boolean> {
    return this.store.deleteRoutine(id);
  }

  // -------------------------------------------------------------------------
  // Approvals
  // -------------------------------------------------------------------------

  async createApproval(input: Parameters<HubStore["createApproval"]>[0]): Promise<ApprovalRecord> {
    return this.store.createApproval(input);
  }

  async getApproval(id: string): Promise<ApprovalRecord | null> {
    return this.store.getApproval(id);
  }

  async listApprovals(
    filter: { runId?: string; status?: ApprovalStatus } = {},
  ): Promise<ApprovalRecord[]> {
    return this.store.listApprovals(filter);
  }

  async resolveApproval(
    id: string,
    input: Parameters<HubStore["resolveApproval"]>[1],
  ): Promise<ApprovalRecord> {
    return this.store.resolveApproval(id, input);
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
    return this.store.recordUsage(input);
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
}
