import { DurableObject } from "cloudflare:workers";
import {
  isNodeToHubFrame,
  parseFrameJson,
  serializeFrame,
  type CallFrame,
  type CancelFrame,
  type ChallengeFrame,
  type Frame,
  type Origin,
  type Platform,
  type PongFrame,
  type ResultFrame,
  type RevokedFrame,
  type ToolDescriptor,
} from "@tinybots/protocol";
import { generateChallengeNonce, sha256Hex, verifyEd25519Challenge } from "./crypto";
import {
  assembleUnionTools,
  estimateSchemaTokens,
  formatAvailableMachinesPrompt,
  rewriteToolCallForNode,
  sanitizeReportedTools,
  type MachineToolView,
} from "./tool-union";
import type { Env } from "../env";

export const DEFAULT_HUB_ID = "hub_main";
export const AUTO_PING_REQUEST = '{"t":"ping"}';
export const AUTO_PONG_RESPONSE = '{"t":"pong"}';

type WsStage = "awaiting_hello" | "awaiting_auth" | "authenticated" | "payload_probe";

export interface NodeWsAttachment {
  stage: WsStage;
  machineId?: string;
  machineName?: string;
  hubId?: string;
  nonce?: string;
  paused?: boolean;
  connectedAt: number;
  lastHeartbeatAt: number;
}

export interface RegisterMachineInput {
  id: string;
  name: string;
  pubkey: string; // base64url 32-byte raw Ed25519 public key
  platform: Platform;
  bots?: string[] | null;
}

export interface DispatchCallInput {
  bot: string;
  toolName: string;
  arguments?: Record<string, unknown>;
  origin?: Origin;
  callId?: string;
  deadlineMs?: number;
  defaultMachine?: string | null;
  waitMs?: number;
}

type MachineRow = {
  id: string;
  name: string;
  state: string;
  pubkey: string | null;
  platform: Platform;
  bots: string | null;
  tools_hash: string | null;
  last_seen: number | null;
  paused: number;
};

interface PendingWaiter {
  resolve: (result: ResultFrame | { error: string; code: string }) => void;
  timer: ReturnType<typeof setTimeout>;
  machineId: string;
}

/**
 * Minimal Hub Durable Object for Gate G-net (v7 §6.1–§6.8, §9.2, §11).
 *
 * Uses SQLite storage + DO WebSocket Hibernation API (`ctx.acceptWebSocket`,
 * `setWebSocketAutoResponse`, `serializeAttachment` / `deserializeAttachment`).
 */
export class HubDO extends DurableObject<Env> {
  private readonly hubId: string;
  private readonly pendingWaiters = new Map<string, PendingWaiter>();
  private readonly instanceId: string;

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    this.hubId = env.HUB_ID ?? DEFAULT_HUB_ID;
    this.instanceId = crypto.randomUUID();
    this.initSchema();
    // v7 §11 Hibernation optimization: reply to exact `{"t":"ping"}` without waking DO.
    this.ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair(AUTO_PING_REQUEST, AUTO_PONG_RESPONSE));
    this.incrementCounter("constructor_count");
  }

  private initSchema(): void {
    const sql = this.ctx.storage.sql;
    sql.exec(`
      CREATE TABLE IF NOT EXISTS machines (
        id         TEXT PRIMARY KEY,
        name       TEXT UNIQUE NOT NULL,
        state      TEXT NOT NULL,
        pubkey     TEXT,
        platform   TEXT NOT NULL,
        bots       TEXT,
        tools_hash TEXT,
        last_seen  INTEGER,
        paused     INTEGER NOT NULL DEFAULT 0
      );
      CREATE TABLE IF NOT EXISTS tool_sets (
        hash  TEXT PRIMARY KEY,
        tools TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS security_events (
        id         INTEGER PRIMARY KEY AUTOINCREMENT,
        ts         INTEGER NOT NULL,
        machine_id TEXT,
        event_type TEXT NOT NULL,
        detail     TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS in_flight_calls (
        call_id    TEXT PRIMARY KEY,
        machine_id TEXT NOT NULL,
        bot        TEXT NOT NULL,
        tool_name  TEXT NOT NULL,
        status     TEXT NOT NULL,
        created_at INTEGER NOT NULL,
        result_json TEXT
      );
      CREATE TABLE IF NOT EXISTS metrics (
        key   TEXT PRIMARY KEY,
        value INTEGER NOT NULL
      );
    `);
  }

  private incrementCounter(key: string, delta = 1): void {
    this.ctx.storage.sql.exec(
      `INSERT INTO metrics (key, value) VALUES (?, ?)
       ON CONFLICT(key) DO UPDATE SET value = value + excluded.value`,
      key,
      delta,
    );
  }

  private getMetrics(): Record<string, number> {
    const rows = this.ctx.storage.sql.exec<{ key: string; value: number }>("SELECT key, value FROM metrics").toArray();
    const out: Record<string, number> = {};
    for (const row of rows) {
      out[row.key] = row.value;
    }
    return out;
  }

  private recordSecurityEvent(machineId: string | null, eventType: string, detail: string): void {
    this.ctx.storage.sql.exec(
      "INSERT INTO security_events (ts, machine_id, event_type, detail) VALUES (?, ?, ?, ?)",
      Date.now(),
      machineId,
      eventType,
      detail,
    );
  }

  private getAttachment(ws: WebSocket): NodeWsAttachment {
    const raw = ws.deserializeAttachment() as NodeWsAttachment | null;
    if (raw) {
      return raw;
    }
    return {
      stage: "awaiting_hello",
      connectedAt: Date.now(),
      lastHeartbeatAt: Date.now(),
    };
  }

  private setAttachment(ws: WebSocket, att: NodeWsAttachment): void {
    ws.serializeAttachment(att);
  }

  private getAuthenticatedSocket(machineId: string): WebSocket | null {
    for (const ws of this.ctx.getWebSockets("node")) {
      const att = this.getAttachment(ws);
      if (att.stage === "authenticated" && att.machineId === machineId) {
        return ws;
      }
    }
    return null;
  }

  private getOnlineMachineIds(): Set<string> {
    const online = new Set<string>();
    for (const ws of this.ctx.getWebSockets("node")) {
      const att = this.getAttachment(ws);
      if (att.stage === "authenticated" && att.machineId) {
        online.add(att.machineId);
      }
    }
    return online;
  }

  private loadMachineRow(id: string): MachineRow | null {
    const rows = this.ctx.storage.sql
      .exec<MachineRow>(
        "SELECT id, name, state, pubkey, platform, bots, tools_hash, last_seen, paused FROM machines WHERE id = ?",
        id,
      )
      .toArray();
    return rows[0] ?? null;
  }

  private loadMachineViews(botFilter?: string): MachineToolView[] {
    const onlineIds = this.getOnlineMachineIds();
    const rows = this.ctx.storage.sql
      .exec<MachineRow>(
        "SELECT id, name, state, pubkey, platform, bots, tools_hash, last_seen, paused FROM machines WHERE state = 'active' ORDER BY name ASC",
      )
      .toArray();

    const views: MachineToolView[] = [];
    for (const row of rows) {
      if (botFilter && row.bots) {
        const allowedBots = JSON.parse(row.bots) as string[];
        if (!allowedBots.includes(botFilter)) {
          continue;
        }
      }
      let tools: ToolDescriptor[] = [];
      if (row.tools_hash) {
        const setRows = this.ctx.storage.sql
          .exec<{ tools: string }>("SELECT tools FROM tool_sets WHERE hash = ?", row.tools_hash)
          .toArray();
        if (setRows[0]) {
          tools = JSON.parse(setRows[0].tools) as ToolDescriptor[];
        }
      }
      views.push({
        id: row.id,
        name: row.name,
        platform: row.platform,
        online: onlineIds.has(row.id),
        paused: row.paused === 1,
        lastSeen: row.last_seen,
        tools,
      });
    }
    return views;
  }

  private failPendingCallsForMachine(machineId: string, status: "unknown" | "revoked", reason: string): void {
    this.ctx.storage.sql.exec(
      "UPDATE in_flight_calls SET status = ? WHERE machine_id = ? AND status = 'dispatching'",
      status,
      machineId,
    );
    for (const [callId, waiter] of this.pendingWaiters.entries()) {
      if (waiter.machineId === machineId) {
        clearTimeout(waiter.timer);
        this.pendingWaiters.delete(callId);
        waiter.resolve({ code: status, error: reason });
      }
    }
  }

  // ---- Public RPC / Admin operations ----

  async registerMachine(input: RegisterMachineInput): Promise<{ ok: true; id: string; name: string }> {
    const botsJson = input.bots ? JSON.stringify(input.bots) : null;
    this.ctx.storage.sql.exec(
      `INSERT INTO machines (id, name, state, pubkey, platform, bots, tools_hash, last_seen, paused)
       VALUES (?, ?, 'active', ?, ?, ?, NULL, NULL, 0)
       ON CONFLICT(id) DO UPDATE SET
         name = excluded.name,
         state = 'active',
         pubkey = excluded.pubkey,
         platform = excluded.platform,
         bots = excluded.bots`,
      input.id,
      input.name,
      input.pubkey,
      input.platform,
      botsJson,
    );
    return { ok: true, id: input.id, name: input.name };
  }

  async revokeMachine(machineId: string): Promise<{ ok: boolean; disconnected: boolean }> {
    const row = this.loadMachineRow(machineId);
    if (!row) {
      return { ok: false, disconnected: false };
    }
    this.ctx.storage.sql.exec("UPDATE machines SET state = 'revoked', pubkey = NULL WHERE id = ?", machineId);
    let disconnected = false;
    const ws = this.getAuthenticatedSocket(machineId);
    if (ws) {
      const revokedFrame: RevokedFrame = { t: "revoked", m: machineId };
      try {
        ws.send(serializeFrame(revokedFrame));
      } catch {
        // Socket may already be closing.
      }
      ws.close(1008, "machine_revoked");
      disconnected = true;
    }
    this.failPendingCallsForMachine(machineId, "revoked", `Machine '${machineId}' was revoked`);
    return { ok: true, disconnected };
  }

  async getState(): Promise<{
    hubId: string;
    instanceId: string;
    onlineMachines: string[];
    machines: MachineRow[];
    toolSets: Array<{ hash: string; toolCount: number; bytes: number }>;
    securityEvents: Array<{ id: number; ts: number; machine_id: string | null; event_type: string; detail: string }>;
    inFlightCalls: Array<{ call_id: string; machine_id: string; bot: string; tool_name: string; status: string }>;
    metrics: Record<string, number>;
    autoResponse: { request: string; response: string } | null;
  }> {
    const machines = this.ctx.storage.sql
      .exec<MachineRow>(
        "SELECT id, name, state, pubkey, platform, bots, tools_hash, last_seen, paused FROM machines ORDER BY name ASC",
      )
      .toArray();
    const toolSetRows = this.ctx.storage.sql
      .exec<{ hash: string; tools: string }>("SELECT hash, tools FROM tool_sets ORDER BY hash ASC")
      .toArray();
    const securityEvents = this.ctx.storage.sql
      .exec<{ id: number; ts: number; machine_id: string | null; event_type: string; detail: string }>(
        "SELECT id, ts, machine_id, event_type, detail FROM security_events ORDER BY id ASC",
      )
      .toArray();
    const inFlightCalls = this.ctx.storage.sql
      .exec<{ call_id: string; machine_id: string; bot: string; tool_name: string; status: string }>(
        "SELECT call_id, machine_id, bot, tool_name, status FROM in_flight_calls ORDER BY created_at ASC",
      )
      .toArray();

    const pair = this.ctx.getWebSocketAutoResponse();
    return {
      hubId: this.hubId,
      instanceId: this.instanceId,
      onlineMachines: Array.from(this.getOnlineMachineIds()).sort(),
      machines,
      toolSets: toolSetRows.map((row) => ({
        hash: row.hash,
        toolCount: (JSON.parse(row.tools) as unknown[]).length,
        bytes: row.tools.length,
      })),
      securityEvents,
      inFlightCalls,
      metrics: this.getMetrics(),
      autoResponse: pair ? { request: pair.request, response: pair.response } : null,
    };
  }

  async getUnionTools(bot?: string, defaultMachine?: string | null) {
    const views = this.loadMachineViews(bot);
    const assembled = assembleUnionTools(views, {
      defaultMachineName: defaultMachine ?? null,
      stripNonModelFields: true,
    });
    const promptLine = formatAvailableMachinesPrompt(views, defaultMachine ?? null);
    const modelPayload = assembled.map((t) => ({
      name: t.name,
      description: t.description,
      inputSchema: t.inputSchema,
    }));
    const tokenStats = estimateSchemaTokens(JSON.stringify(modelPayload));
    return {
      machines: views.map((v) => ({
        id: v.id,
        name: v.name,
        platform: v.platform,
        online: v.online,
        paused: v.paused,
        toolCount: v.tools.length,
      })),
      promptLine,
      tools: assembled,
      tokenStats,
    };
  }

  async dispatchCall(input: DispatchCallInput): Promise<Record<string, unknown>> {
    const views = this.loadMachineViews(input.bot);
    const rewrite = rewriteToolCallForNode(
      input.toolName,
      input.arguments ?? {},
      views,
      input.defaultMachine ?? null,
    );
    if (!rewrite.ok) {
      return rewrite;
    }

    const ws = this.getAuthenticatedSocket(rewrite.machineId);
    if (!ws) {
      const onlineMachines = Array.from(this.getOnlineMachineIds());
      return {
        ok: false,
        code: "machine_offline",
        message: `'${rewrite.machineName}' is offline`,
        onlineMachines,
      };
    }

    const callId = input.callId ?? `run_${crypto.randomUUID().slice(0, 8)}:tc_${crypto.randomUUID().slice(0, 8)}`;
    const callFrame: CallFrame = {
      t: "call",
      m: rewrite.machineId,
      id: callId,
      bot: input.bot,
      origin: input.origin ?? "chat",
      ...(input.deadlineMs ? { deadline_ms: input.deadlineMs } : {}),
      mcp: {
        jsonrpc: "2.0",
        id: callId,
        method: "tools/call",
        params: {
          name: rewrite.wireToolName,
          arguments: rewrite.wireArguments,
        },
      },
    };

    this.ctx.storage.sql.exec(
      `INSERT OR REPLACE INTO in_flight_calls (call_id, machine_id, bot, tool_name, status, created_at, result_json)
       VALUES (?, ?, ?, ?, 'dispatching', ?, NULL)`,
      callId,
      rewrite.machineId,
      input.bot,
      rewrite.wireToolName,
      Date.now(),
    );

    const waitMs = input.waitMs ?? 10_000;
    const waitPromise =
      waitMs > 0
        ? new Promise<ResultFrame | { error: string; code: string }>((resolve) => {
            const timer = setTimeout(() => {
              this.pendingWaiters.delete(callId);
              resolve({ code: "wait_timeout", error: `No result within ${waitMs}ms` });
            }, waitMs);
            this.pendingWaiters.set(callId, {
              resolve,
              timer,
              machineId: rewrite.machineId,
            });
          })
        : null;

    ws.send(serializeFrame(callFrame));

    if (!waitPromise) {
      return { ok: true, dispatched: true, callId, machineId: rewrite.machineId, wireToolName: rewrite.wireToolName };
    }

    const outcome = await waitPromise;
    if ("t" in outcome && outcome.t === "result") {
      return {
        ok: true,
        callId,
        machineId: rewrite.machineId,
        machineName: rewrite.machineName,
        wireToolName: rewrite.wireToolName,
        result: outcome,
      };
    }
    return {
      ok: false,
      callId,
      machineId: rewrite.machineId,
      ...outcome,
    };
  }

  async cancelCall(machineId: string, callId: string): Promise<{ ok: boolean }> {
    const ws = this.getAuthenticatedSocket(machineId);
    if (!ws) {
      return { ok: false };
    }
    const cancelFrame: CancelFrame = { t: "cancel", m: machineId, id: callId };
    ws.send(serializeFrame(cancelFrame));
    return { ok: true };
  }

  // ---- HTTP & WebSocket Hibernation handlers ----

  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);

    if (url.pathname === "/healthz") {
      return Response.json({
        ok: true,
        hubId: this.hubId,
        instanceId: this.instanceId,
        onlineCount: this.getOnlineMachineIds().size,
      });
    }

    if (url.pathname === "/ws/node") {
      if (request.headers.get("Upgrade")?.toLowerCase() !== "websocket") {
        return new Response("Expected WebSocket upgrade", { status: 426 });
      }
      const pair = new WebSocketPair();
      const [client, server] = Object.values(pair) as [WebSocket, WebSocket];
      this.ctx.acceptWebSocket(server, ["node"]);
      const now = Date.now();
      this.setAttachment(server, {
        stage: "awaiting_hello",
        connectedAt: now,
        lastHeartbeatAt: now,
      });
      return new Response(null, { status: 101, webSocket: client });
    }

    if (url.pathname === "/ws/payload-probe") {
      if (request.headers.get("Upgrade")?.toLowerCase() !== "websocket") {
        return new Response("Expected WebSocket upgrade", { status: 426 });
      }
      const pair = new WebSocketPair();
      const [client, server] = Object.values(pair) as [WebSocket, WebSocket];
      this.ctx.acceptWebSocket(server, ["payload_probe"]);
      const now = Date.now();
      this.setAttachment(server, {
        stage: "payload_probe",
        connectedAt: now,
        lastHeartbeatAt: now,
      });
      return new Response(null, { status: 101, webSocket: client });
    }

    if (request.method === "POST" && url.pathname === "/admin/machines") {
      const body = (await request.json()) as RegisterMachineInput;
      return Response.json(await this.registerMachine(body));
    }

    const revokeMatch = url.pathname.match(/^\/admin\/machines\/([^/]+)\/revoke$/);
    if (request.method === "POST" && revokeMatch) {
      return Response.json(await this.revokeMachine(decodeURIComponent(revokeMatch[1]!)));
    }

    if (request.method === "GET" && url.pathname === "/admin/state") {
      return Response.json(await this.getState());
    }

    if (request.method === "GET" && url.pathname === "/api/tools") {
      const bot = url.searchParams.get("bot") ?? undefined;
      const defaultMachine = url.searchParams.get("default_machine");
      return Response.json(await this.getUnionTools(bot, defaultMachine));
    }

    if (request.method === "POST" && url.pathname === "/api/call") {
      const body = (await request.json()) as DispatchCallInput;
      return Response.json(await this.dispatchCall(body));
    }

    if (request.method === "POST" && url.pathname === "/api/cancel") {
      const body = (await request.json()) as { machineId: string; callId: string };
      return Response.json(await this.cancelCall(body.machineId, body.callId));
    }

    return new Response("Not Found", { status: 404 });
  }

  async webSocketMessage(ws: WebSocket, message: string | ArrayBuffer): Promise<void> {
    this.incrementCounter("ws_message_wakeups");
    const att = this.getAttachment(ws);

    if (att.stage === "payload_probe") {
      await this.handlePayloadProbeMessage(ws, message);
      return;
    }

    if (typeof message !== "string") {
      this.recordSecurityEvent(att.machineId ?? null, "non_text_frame", "Binary WebSocket frame rejected");
      ws.close(1003, "text_frames_only");
      return;
    }

    let frame: Frame;
    try {
      frame = parseFrameJson(message);
    } catch (err) {
      this.recordSecurityEvent(att.machineId ?? null, "invalid_frame", String(err));
      ws.close(1008, "invalid_frame");
      return;
    }

    if (!isNodeToHubFrame(frame)) {
      this.recordSecurityEvent(att.machineId ?? null, "invalid_direction", `Unexpected frame type '${frame.t}' from node`);
      ws.close(1008, "invalid_direction");
      return;
    }

    if (att.stage === "awaiting_hello") {
      if (frame.t !== "hello") {
        this.recordSecurityEvent(null, "handshake_order", `Expected 'hello', got '${frame.t}'`);
        ws.close(1008, "expected_hello");
        return;
      }
      if (frame.hub_id !== this.hubId) {
        this.recordSecurityEvent(frame.m, "hub_id_mismatch", `Got hub_id='${frame.hub_id}', expected '${this.hubId}'`);
        ws.close(1008, "hub_id_mismatch");
        return;
      }
      const machine = this.loadMachineRow(frame.m);
      if (!machine || machine.state !== "active" || !machine.pubkey) {
        this.recordSecurityEvent(frame.m, "unknown_or_revoked_machine", `Machine '${frame.m}' not active`);
        ws.close(1008, "machine_not_active");
        return;
      }
      const nonce = generateChallengeNonce();
      this.setAttachment(ws, {
        ...att,
        stage: "awaiting_auth",
        machineId: machine.id,
        machineName: machine.name,
        hubId: frame.hub_id,
        nonce,
      });
      const challenge: ChallengeFrame = { t: "challenge", nonce };
      ws.send(serializeFrame(challenge));
      return;
    }

    if (att.stage === "awaiting_auth") {
      if (frame.t !== "auth" || !att.machineId || !att.nonce || !att.hubId) {
        this.recordSecurityEvent(att.machineId ?? null, "handshake_order", `Expected 'auth', got '${frame.t}'`);
        ws.close(1008, "expected_auth");
        return;
      }
      const machine = this.loadMachineRow(att.machineId);
      if (!machine || machine.state !== "active" || !machine.pubkey) {
        this.recordSecurityEvent(att.machineId, "machine_revoked_during_auth", "Machine no longer active");
        ws.close(1008, "machine_not_active");
        return;
      }
      const valid = await verifyEd25519Challenge(machine.pubkey, frame.sig, att.nonce, machine.id, att.hubId);
      if (!valid) {
        this.recordSecurityEvent(machine.id, "auth_signature_invalid", "Ed25519 challenge signature verification failed");
        ws.close(1008, "invalid_signature");
        return;
      }

      // Close any previous socket for the same machine_id to keep 1 active WSS per machine.
      for (const other of this.ctx.getWebSockets("node")) {
        if (other !== ws) {
          const otherAtt = this.getAttachment(other);
          if (otherAtt.stage === "authenticated" && otherAtt.machineId === machine.id) {
            other.close(1000, "superseded_by_reconnect");
          }
        }
      }

      const now = Date.now();
      this.setAttachment(ws, {
        stage: "authenticated",
        machineId: machine.id,
        machineName: machine.name,
        hubId: att.hubId,
        paused: false,
        connectedAt: att.connectedAt,
        lastHeartbeatAt: now,
      });
      this.ctx.storage.sql.exec("UPDATE machines SET last_seen = ? WHERE id = ?", now, machine.id);
      return;
    }

    // Authenticated stage — enforce strict identity binding on every frame with `m`.
    const boundMachineId = att.machineId!;
    if ("m" in frame && frame.m !== boundMachineId) {
      this.recordSecurityEvent(
        boundMachineId,
        "identity_forgery",
        `Connection bound to '${boundMachineId}' sent '${frame.t}' claiming m='${frame.m}'`,
      );
      ws.close(1008, "identity_mismatch");
      return;
    }

    const now = Date.now();
    this.ctx.storage.sql.exec("UPDATE machines SET last_seen = ? WHERE id = ?", now, boundMachineId);

    switch (frame.t) {
      case "status": {
        const { tools, truncatedCount, droppedCount } = sanitizeReportedTools(frame.tools);
        if (droppedCount > 0) {
          this.recordSecurityEvent(
            boundMachineId,
            "tool_list_capped",
            `Dropped ${droppedCount} tools exceeding limit of 100`,
          );
        }
        if (truncatedCount > 0) {
          this.incrementCounter("descriptions_truncated", truncatedCount);
        }
        const toolsJson = JSON.stringify(tools);
        // Deduplicate into tool_sets by reported hash (or canonical hash if needed).
        this.ctx.storage.sql.exec(
          "INSERT OR IGNORE INTO tool_sets (hash, tools) VALUES (?, ?)",
          frame.tools_hash,
          toolsJson,
        );
        this.ctx.storage.sql.exec(
          "UPDATE machines SET tools_hash = ?, paused = ?, last_seen = ? WHERE id = ?",
          frame.tools_hash,
          frame.paused ? 1 : 0,
          now,
          boundMachineId,
        );
        this.setAttachment(ws, {
          ...att,
          paused: frame.paused,
          lastHeartbeatAt: now,
        });
        return;
      }

      case "ping": {
        this.incrementCounter("ws_ping_wakeups");
        this.setAttachment(ws, { ...att, lastHeartbeatAt: now });
        const pong: PongFrame = frame.ts !== undefined ? { t: "pong", ts: frame.ts } : { t: "pong" };
        ws.send(serializeFrame(pong));
        return;
      }

      case "pong": {
        this.setAttachment(ws, { ...att, lastHeartbeatAt: now });
        return;
      }

      case "result": {
        const rows = this.ctx.storage.sql
          .exec<{ call_id: string; machine_id: string; status: string }>(
            "SELECT call_id, machine_id, status FROM in_flight_calls WHERE call_id = ?",
            frame.id,
          )
          .toArray();
        const row = rows[0];
        if (!row || row.machine_id !== boundMachineId || row.status !== "dispatching") {
          this.recordSecurityEvent(
            boundMachineId,
            "unexpected_result",
            `Discarded result for call_id='${frame.id}' not in dispatching table for '${boundMachineId}'`,
          );
          return;
        }
        this.ctx.storage.sql.exec(
          "UPDATE in_flight_calls SET status = ?, result_json = ? WHERE call_id = ?",
          frame.status,
          JSON.stringify(frame),
          frame.id,
        );
        const waiter = this.pendingWaiters.get(frame.id);
        if (waiter) {
          clearTimeout(waiter.timer);
          this.pendingWaiters.delete(frame.id);
          waiter.resolve(frame);
        }
        return;
      }

      case "hello":
      case "auth": {
        this.recordSecurityEvent(boundMachineId, "duplicate_handshake", `Unexpected '${frame.t}' after authentication`);
        ws.close(1008, "already_authenticated");
      }
    }
  }

  private async handlePayloadProbeMessage(ws: WebSocket, message: string | ArrayBuffer): Promise<void> {
    if (typeof message === "string") {
      const byteLen = new TextEncoder().encode(message).length;
      if (byteLen < 256 && message.startsWith('{"sendBytes":')) {
        const parsed = JSON.parse(message) as { sendBytes: number };
        const payload = "A".repeat(parsed.sendBytes);
        ws.send(payload);
        return;
      }
      const digest = (await sha256Hex(message)).slice(0, 16);
      ws.send(JSON.stringify({ ok: true, kind: "text", bytes: byteLen, sha256Prefix: digest }));
      return;
    }
    const bytes = new Uint8Array(message);
    const digest = (await sha256Hex(bytes)).slice(0, 16);
    ws.send(JSON.stringify({ ok: true, kind: "binary", bytes: bytes.byteLength, sha256Prefix: digest }));
  }

  async webSocketClose(ws: WebSocket, _code: number, _reason: string, _wasClean: boolean): Promise<void> {
    const att = this.getAttachment(ws);
    if (att.stage === "authenticated" && att.machineId) {
      // Only fail pending calls if no newer socket has already replaced this machine.
      const remaining = this.ctx
        .getWebSockets("node")
        .some((other) => other !== ws && this.getAttachment(other).machineId === att.machineId);
      if (!remaining) {
        this.failPendingCallsForMachine(att.machineId, "unknown", `Node '${att.machineId}' disconnected during call`);
      }
    }
  }

  async webSocketError(ws: WebSocket, _error: unknown): Promise<void> {
    const att = this.getAttachment(ws);
    if (att.stage === "authenticated" && att.machineId) {
      this.failPendingCallsForMachine(att.machineId, "unknown", `Node '${att.machineId}' WebSocket error`);
    }
  }
}
