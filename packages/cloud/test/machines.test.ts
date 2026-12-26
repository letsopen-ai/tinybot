import { env, runInDurableObject } from "cloudflare:test";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  MACHINE_ONLINE_WINDOW_MS,
  parseFrameJson,
  serializeFrame,
  type ApiAppEvent,
  type ApiEvent,
  type Frame,
  type ResultFrame,
  type StatusFrame,
  type ToolDescriptor,
} from "@tinybots/protocol";
import { computeToolSetHash } from "../src/hub/capabilities";
import type { Env } from "../src/env";
import type { HubDO } from "../src/hub-do";
import {
  MAX_UNAUTHENTICATED_NODE_SOCKETS,
  NODE_HANDSHAKE_TIMEOUT_MS,
} from "../src/hub-do";
import worker from "../src/index";
import { base64UrlEncode, sha256Hex } from "../src/machines/crypto";
import { handleMachineApi, handleMachinePublic } from "../src/machines";
import { realAccessProof } from "./helpers";

const ctx = {
  waitUntil() {},
  passThroughOnException() {},
} as unknown as ExecutionContext;

function makeEnv(overrides: Partial<Env> = {}): Env {
  return {
    HUB: env.HUB,
    BOT: env.BOT,
    ASSETS: env.ASSETS,
    PUBLIC_HOST: "hub.example.test",
    SESSION_SIGNING_KEY: "test-session-signing-key",
    CONNECTOR_MASTER_KEY: "test-connector-master-key",
    BOOTSTRAP_CODE_HASH: "unset",
    ...overrides,
  };
}

const testEnv = makeEnv();

function hubStub() {
  return env.HUB.get(env.HUB.idFromName("hub"));
}

async function resetHub(): Promise<void> {
  const stub = hubStub();
  await runInDurableObject(stub, (_instance, state) => {
    const sql = state.storage.sql;
    for (const table of [
      "machine_calls",
      "screen_lease_wakeups",
      "screen_lease_inflight",
      "screen_lease_queue",
      "screen_leases",
      "screen_lease_fences",
      "machine_usage_marks",
      "machine_notes",
      "machines",
      "pairing_codes",
      "tool_sets",
      "actions",
      "bots",
      "devices",
      "device_invites",
    ]) {
      sql.exec(`DELETE FROM ${table}`);
    }
    sql.exec("DELETE FROM hub_settings WHERE key = '__pairing_attempts'");
  });
}

async function seedScreenLease(
  machineId: string,
  botId: string,
  runId: string,
  fence = 1,
): Promise<{ sessionId: string; runId: string; fence: number }> {
  const sessionId = `sess_${runId}`;
  await runInDurableObject(hubStub(), (_instance, state) => {
    const now = Date.now();
    state.storage.sql.exec(
      `INSERT OR REPLACE INTO screen_leases
         (machine_id, bot_id, session_id, run_id, fence, needs_look, release_requested,
          acquired_at, last_activity_at, idle_expires_at)
       VALUES (?, ?, ?, ?, ?, 0, 0, ?, ?, ?)`,
      machineId,
      botId,
      sessionId,
      runId,
      fence,
      now,
      now,
      now + 60_000,
    );
  });
  return { sessionId, runId, fence };
}

async function generateIdentity(): Promise<{ privateKey: CryptoKey; pubkey: string }> {
  const keyPair = (await crypto.subtle.generateKey({ name: "Ed25519" }, true, [
    "sign",
    "verify",
  ])) as CryptoKeyPair;
  const rawPub = new Uint8Array(
    (await crypto.subtle.exportKey("raw", keyPair.publicKey)) as ArrayBuffer,
  );
  return { privateKey: keyPair.privateKey, pubkey: base64UrlEncode(rawPub) };
}

async function signChallenge(
  privateKey: CryptoKey,
  nonce: string,
  machineId: string,
  hubId: string,
): Promise<string> {
  const payload = new TextEncoder().encode(`${nonce}${machineId}${hubId}`);
  const signature = await crypto.subtle.sign("Ed25519", privateKey, payload);
  return base64UrlEncode(new Uint8Array(signature));
}

class TestWsClient {
  private readonly queue: string[] = [];
  private readonly waiters: Array<{
    resolve: (message: string) => void;
    reject: (error: Error) => void;
    timer: ReturnType<typeof setTimeout>;
  }> = [];
  public closed = false;
  public closeCode: number | null = null;
  public closeReason: string | null = null;
  private readonly closePromise: Promise<{ code: number; reason: string }>;

  constructor(public readonly ws: WebSocket) {
    ws.accept();
    this.closePromise = new Promise((resolve) => {
      ws.addEventListener("close", (event) => {
        this.closed = true;
        this.closeCode = event.code;
        this.closeReason = event.reason;
        resolve({ code: event.code, reason: event.reason });
      });
    });
    ws.addEventListener("message", (event) => {
      const text =
        typeof event.data === "string"
          ? event.data
          : new TextDecoder().decode(event.data as ArrayBuffer);
      const waiter = this.waiters.shift();
      if (waiter) {
        clearTimeout(waiter.timer);
        waiter.resolve(text);
      } else {
        this.queue.push(text);
      }
    });
  }

  send(frame: Frame): void {
    this.ws.send(serializeFrame(frame));
  }

  sendRaw(text: string): void {
    this.ws.send(text);
  }

  async nextMessage(timeoutMs = 3000): Promise<string> {
    const queued = this.queue.shift();
    if (queued !== undefined) {
      return queued;
    }
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        const index = this.waiters.findIndex((waiter) => waiter.timer === timer);
        if (index >= 0) {
          this.waiters.splice(index, 1);
        }
        reject(new Error(`Timed out waiting for WS message (${timeoutMs}ms)`));
      }, timeoutMs);
      this.waiters.push({ resolve, reject, timer });
    });
  }

  async nextFrame(timeoutMs = 3000): Promise<Frame> {
    return parseFrameJson(await this.nextMessage(timeoutMs));
  }

  waitClose(timeoutMs = 3000): Promise<{ code: number; reason: string }> {
    return Promise.race([
      this.closePromise,
      new Promise<never>((_, reject) =>
        setTimeout(
          () => reject(new Error(`Timed out waiting for WS close (${timeoutMs}ms)`)),
          timeoutMs,
        ),
      ),
    ]);
  }

  close(): void {
    if (!this.closed) {
      try {
        this.ws.close(1000, "test_done");
      } catch {
        // Already closing.
      }
    }
  }
}

const openClients: TestWsClient[] = [];

async function openNodeSocket(headers: Record<string, string> = {}): Promise<TestWsClient> {
  const response = await handleMachinePublic(
    new Request("https://hub.example.test/ws/node", {
      headers: { Upgrade: "websocket", ...headers },
    }),
    testEnv,
  );
  expect(response?.status).toBe(101);
  expect(response?.webSocket).toBeTruthy();
  const client = new TestWsClient(response!.webSocket!);
  openClients.push(client);
  return client;
}

async function createPairingCode(): Promise<{
  code: string;
  expiresAt: number;
  pairingId: string;
}> {
  const { deviceId, proof } = await realAccessProof(
    hubStub(),
    { kind: "pairing-code" },
    { deviceId: "dev_test", host: "hub.example.test" },
  );
  const response = await handleMachineApi(
    new Request("https://hub.example.test/api/machines/pairing-codes", {
      method: "POST",
      headers: { "content-type": "application/json", origin: "https://hub.example.test" },
      body: JSON.stringify({ proof }),
    }),
    testEnv,
    ctx,
    { deviceId },
  );
  expect(response?.status).toBe(201);
  const body = (await response!.json()) as {
    code: string;
    expiresAt: number;
    pairingId: string;
  };
  expect(body.code).toMatch(/^[0-9A-HJKMNP-TV-Z]{12}$/);
  expect(body.pairingId).toMatch(/^pair_/);
  return body;
}

async function pairMachine(
  identity: { pubkey: string },
  hostname = "MacBook-Pro.local",
): Promise<{
  machine_id: string;
  hub_id: string;
  name: string;
  ws_url: string;
  pairingId: string;
}> {
  const { code, pairingId } = await createPairingCode();
  const response = await handleMachinePublic(
    new Request("https://hub.example.test/api/machines/pair", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        code,
        pubkey: identity.pubkey,
        platform: "macos",
        hostname,
      }),
    }),
    testEnv,
  );
  expect(response?.status).toBe(200);
  return {
    ...(await response!.json() as {
      machine_id: string;
      hub_id: string;
      name: string;
      ws_url: string;
    }),
    pairingId,
  };
}

async function authenticateNode(
  client: TestWsClient,
  identity: { privateKey: CryptoKey },
  machineId: string,
  options: {
    hubId?: string;
    nodeVersion?: string;
    platform?: "macos" | "windows" | "linux";
    tools?: ToolDescriptor[];
    paused?: boolean;
    toolsHash?: string;
  } = {},
): Promise<void> {
  const hubId = options.hubId ?? "hub_main";
  client.send({
    t: "hello",
    m: machineId,
    hub_id: hubId,
    platform: options.platform ?? "macos",
    node_version: options.nodeVersion ?? "0.1.0",
  });
  const challenge = await client.nextFrame();
  expect(challenge.t).toBe("challenge");
  if (challenge.t !== "challenge") {
    throw new Error("expected challenge");
  }
  const sig = await signChallenge(identity.privateKey, challenge.nonce, machineId, hubId);
  client.send({ t: "auth", sig });
  const status: StatusFrame = {
    t: "status",
    m: machineId,
    paused: options.paused ?? false,
    tools_hash: options.toolsHash ?? "sha256:from-node-ignored",
    tools: options.tools ?? [],
  };
  client.send(status);
  expect(await client.nextFrame()).toEqual({ t: "hub_features", remote_update: true });
}

async function openAppEventStream(cursors: Record<string, number> = {}): Promise<{
  socket: WebSocket;
  statuses: () => Array<Extract<ApiAppEvent, { type: "machine.status" }>>;
  events: () => unknown[];
  close: () => void;
}> {
  const raw = hubStub() as unknown as {
    fetch(request: Request): Promise<Response>;
  };
  const response = await raw.fetch(
    new Request("https://hub.test/api/events", {
      headers: { upgrade: "websocket", "x-tinybot-device-id": "dev_test" },
    }),
  );
  expect(response.status).toBe(101);
  const socket = response.webSocket!;
  socket.accept();
  const events: unknown[] = [];
  socket.addEventListener("message", (event) => {
    events.push(JSON.parse(String(event.data)));
  });
  socket.send(JSON.stringify({ type: "sync", cursors }));
  return {
    socket,
    events: () => events,
    statuses: () =>
      events.filter(
        (event): event is Extract<ApiAppEvent, { type: "machine.status" }> =>
          typeof event === "object" &&
          event !== null &&
          (event as { type?: string }).type === "machine.status",
      ),
    close: () => {
      try {
        socket.close();
      } catch {
        // Already closed.
      }
    },
  };
}

const SAMPLE_TOOL: ToolDescriptor = {
  def: {
    name: "click",
    description: "Click at screen coordinates.",
    inputSchema: {
      type: "object",
      properties: { x: { type: "number" }, y: { type: "number" } },
    },
  },
  kind: "screen",
  readonly: false,
};

async function waitUntil(condition: () => Promise<boolean>, timeoutMs = 2000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    if (await condition()) {
      return;
    }
    if (Date.now() >= deadline) {
      throw new Error("Timed out waiting for condition");
    }
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

async function waitForValue<T>(
  fn: () => Promise<T | null | undefined>,
  timeoutMs = 2000,
): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const value = await fn();
    if (value !== null && value !== undefined) {
      return value;
    }
    if (Date.now() >= deadline) {
      throw new Error("Timed out waiting for value");
    }
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

beforeEach(async () => {
  await resetHub();
});

afterEach(async () => {
  for (const client of openClients.splice(0)) {
    client.close();
  }
  await hubStub().setTestNow(null);
  await new Promise((resolve) => setTimeout(resolve, 20));
});

describe("Hub machines: pairing, node WSS, calls and lifecycle", () => {
  it("pairs, connects with Ed25519, stores status, calls a tool and returns the result", async () => {
    const identity = await generateIdentity();
    const pair = await pairMachine(identity);
    expect(pair.machine_id).toMatch(/^m_/);
    expect(pair.hub_id).toBe("hub_main");
    expect(pair.name).toBe("macbook-pro");
    expect(pair.ws_url).toBe("wss://hub.example.test/ws/node");

    // Pairing code is stored only as a hash.
    const storedCodes = await runInDurableObject(hubStub(), (_instance, state) =>
      state.storage.sql
        .exec<{ code_hash: string; used_at: number | null }>(
          "SELECT code_hash, used_at FROM pairing_codes",
        )
        .toArray(),
    );
    expect(storedCodes).toHaveLength(1);
    expect(storedCodes[0]!.used_at).not.toBeNull();
    expect(storedCodes[0]!.code_hash).toMatch(/^[0-9a-f]{64}$/);

    const stub = hubStub();
    const client = await openNodeSocket();
    await authenticateNode(client, identity, pair.machine_id, {
      nodeVersion: "0.9.3",
      tools: [SAMPLE_TOOL],
      paused: true,
    });

    const info = await waitForValue(async () => {
      const current = await stub.getMachineInfo(pair.machine_id);
      const tools = current ? (JSON.parse(current.toolsJson) as unknown[]) : [];
      return current && current.online && tools.length === 1 ? current : null;
    });
    expect(info.nodeVersion).toBe("0.9.3");
    expect(info.platform).toBe("macos");
    expect(info.paused).toBe(true);
    expect(info.toolsHash).toBe(computeToolSetHash([SAMPLE_TOOL]));
    expect(info.lastSeen).not.toBeNull();

    const screenLease = await seedScreenLease(pair.machine_id, "bot_1", "run_1");
    const callPromise = stub.callMachine({
      machineId: pair.machine_id,
      botId: "bot_1",
      origin: "chat",
      callId: "run_1:tc_1",
      tool: "click",
      arguments: { x: 10, y: 20 },
      deadlineMs: 5000,
      screenLease,
    });
    const callFrame = await client.nextFrame();
    expect(callFrame).toEqual({
      t: "call",
      m: pair.machine_id,
      id: "run_1:tc_1",
      bot: "bot_1",
      origin: "chat",
      deadline_ms: 5000,
      mcp: {
        jsonrpc: "2.0",
        id: "run_1:tc_1",
        method: "tools/call",
        params: { name: "click", arguments: { x: 10, y: 20 } },
      },
    });

    const resultFrame: ResultFrame = {
      t: "result",
      m: pair.machine_id,
      id: "run_1:tc_1",
      status: "ok",
      ms: 12,
      mcp: {
        jsonrpc: "2.0",
        id: "run_1:tc_1",
        result: { content: [{ type: "text", text: "clicked" }] },
      },
    };
    client.send(resultFrame);
    await expect(callPromise).resolves.toMatchObject({
      ok: true,
      machineId: pair.machine_id,
      callId: "run_1:tc_1",
      status: "ok",
      ms: 12,
      mcp: resultFrame.mcp,
    });

    // Static ping is answered by the hibernation auto-response.
    client.sendRaw('{"t":"ping"}');
    expect(await client.nextMessage()).toBe('{"t":"pong"}');

    // Timestamped ping wakes the DO and gets a matching pong.
    client.send({ t: "ping", ts: 123 });
    expect(await client.nextFrame()).toEqual({ t: "pong", ts: 123 });
  });

  it("sends bot_avatar only to a node that advertised it on the upgrade", async () => {
    const stub = hubStub();
    const bot = await runInDurableObject(stub, (instance) =>
      instance.createBot({ name: "Sunny", themeColor: "citron", avatar: "obsidian" }),
    );
    for (const [headers, avatar] of [
      [{ "x-tinybots-node-caps": "bot-avatar" }, "obsidian"],
      [{}, undefined],
    ] as const) {
      const identity = await generateIdentity();
      const pair = await pairMachine(identity, avatar ? "new-mac" : "old-mac");
      const client = await openNodeSocket(headers);
      await authenticateNode(client, identity, pair.machine_id);
      const screenLease = await seedScreenLease(pair.machine_id, bot.id, `run_${pair.machine_id}`);
      void stub.callMachine({
        machineId: pair.machine_id,
        botId: bot.id,
        origin: "chat",
        callId: `run_${pair.machine_id}:tc_1`,
        tool: "click",
        arguments: {},
        deadlineMs: 500,
        screenLease,
      });
      const frame = await client.nextFrame();
      expect(frame).toMatchObject({ t: "call", bot_name: "Sunny" });
      expect((frame as { bot_avatar?: string }).bot_avatar).toBe(avatar);
    }
  });

  it("broadcasts live machine status on connect, clean close and heartbeat expiry without storing history", async () => {
    const stub = hubStub();
    const botId = `bot_status_${crypto.randomUUID()}`;
    const secondBotId = `bot_status_two_${crypto.randomUUID()}`;
    await stub.createBot({ id: botId, name: "Status Bot" });
    await stub.createBot({ id: secondBotId, name: "Second Status Bot" });
    const stream = await openAppEventStream();
    const botStub = env.BOT.get(env.BOT.idFromName(botId)) as unknown as {
      listEvents(botId: string, after?: number): Promise<ApiEvent[]>;
    };
    const secondBotStub = env.BOT.get(env.BOT.idFromName(secondBotId)) as unknown as {
      listEvents(botId: string, after?: number): Promise<ApiEvent[]>;
    };

    const identity = await generateIdentity();
    const pair = await pairMachine(identity);
    const first = await openNodeSocket();
    await authenticateNode(first, identity, pair.machine_id, { tools: [SAMPLE_TOOL] });

    const connected = await waitForValue(async () => {
      const events = stream.statuses();
      return events.find((event) => event.online) ?? null;
    });
    expect(connected.machineId).toBe(pair.machine_id);
    expect(connected.lastSeen).not.toBeNull();
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(stream.statuses().filter((event) => event.online)).toHaveLength(1);

    first.close();
    const disconnected = await waitForValue(async () => {
      const events = stream.statuses();
      return events.at(-1)?.online === false ? events.at(-1)! : null;
    });
    expect(disconnected.machineId).toBe(pair.machine_id);
    expect(disconnected.lastSeen).not.toBeNull();
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(stream.statuses().filter((event) => event.online)).toHaveLength(1);
    expect(stream.statuses().filter((event) => !event.online)).toHaveLength(1);

    // Reconnect, then let the heartbeat window expire while the socket is
    // still open (sleep or lost network) and run the Hub alarm.
    const second = await openNodeSocket();
    await authenticateNode(second, identity, pair.machine_id, { tools: [SAMPLE_TOOL] });
    await waitForValue(async () => {
      const events = stream.statuses();
      return events.at(-1)?.online === true ? events.at(-1)! : null;
    });
    const beforeExpiry = Date.now();
    const stale = beforeExpiry - 100_000;
    await runInDurableObject(stub, (_instance, state) => {
      const ws = state.getWebSockets("node")[0]!;
      const attachment = ws.deserializeAttachment() as Record<string, unknown>;
      ws.serializeAttachment({
        ...attachment,
        connectedAt: stale,
        lastHeartbeatAt: stale,
      });
    });
    await runInDurableObject(stub, async (instance) => {
      await (instance as HubDO).alarm();
    });
    expect(await second.waitClose()).toMatchObject({
      code: 1001,
      reason: "heartbeat_timeout",
    });
    const expired = await waitForValue(async () => {
      const events = stream.statuses();
      return events.at(-1)?.online === false ? events.at(-1)! : null;
    });
    expect(expired.machineId).toBe(pair.machine_id);
    expect(expired.lastSeen).toBeLessThanOrEqual(beforeExpiry);
    expect((await stub.getMachineInfo(pair.machine_id))?.online).toBe(false);

    // The ephemeral signal must not create stored rows or advance the seq cursor.
    expect(await botStub.listEvents(botId, 0)).toEqual([]);
    expect(await secondBotStub.listEvents(secondBotId, 0)).toEqual([]);
    expect(stream.statuses().filter((event) => event.online)).toHaveLength(2);
    expect(stream.statuses().filter((event) => !event.online)).toHaveLength(2);

    // A fresh connection gets the current authoritative computer state once.
    const reopened = await openAppEventStream();
    const state = await waitForValue(async () => {
      const appState = reopened
        .events()
        .find(
          (event): event is Extract<ApiAppEvent, { type: "app.state" }> =>
            typeof event === "object" &&
            event !== null &&
            (event as { type?: string }).type === "app.state",
        );
      return appState ?? null;
    });
    expect(state.bots.map((bot) => bot.id)).toEqual(
      expect.arrayContaining([botId, secondBotId]),
    );
    expect(state.machines).toHaveLength(1);
    expect(state.machines[0]).toMatchObject({ id: pair.machine_id, online: false });
    reopened.close();
    stream.close();
  });

  it("publishes Not connected once on socket error without a close callback", async () => {
    const stub = hubStub();
    const botId = `bot_error_${crypto.randomUUID()}`;
    await stub.createBot({ id: botId, name: "Error Bot" });
    const stream = await openAppEventStream();
    const identity = await generateIdentity();
    const pair = await pairMachine(identity);
    const client = await openNodeSocket();
    await authenticateNode(client, identity, pair.machine_id, { tools: [SAMPLE_TOOL] });
    await waitForValue(async () =>
      stream.statuses().some((event) => event.online) ? true : null,
    );

    await runInDurableObject(stub, async (instance, state) => {
      const actual = state.getWebSockets("node")[0]!;
      const errorSocket = new Proxy(actual, {
        get(target, prop) {
          if (prop === "close") return () => {};
          const value = Reflect.get(target, prop, target);
          return typeof value === "function" ? value.bind(target) : value;
        },
      });
      await (instance as HubDO).webSocketError(
        errorSocket as unknown as WebSocket,
        new Error("socket failed"),
      );
    });

    const offline = await waitForValue(async () => {
      const events = stream.statuses();
      return events.filter((event) => !event.online).length === 1
        ? events.find((event) => !event.online)!
        : null;
    });
    expect(offline.machineId).toBe(pair.machine_id);
    expect(offline.lastSeen).not.toBeNull();
    await new Promise((resolve) => setTimeout(resolve, 60));
    expect(stream.statuses().filter((event) => !event.online)).toHaveLength(1);
    expect((await stub.getMachineInfo(pair.machine_id))?.online).toBe(false);
    stream.close();
  });

  it("does not publish twice when an errored socket is followed by its close callback", async () => {
    const stub = hubStub();
    const botId = `bot_error_close_${crypto.randomUUID()}`;
    await stub.createBot({ id: botId, name: "Error Close Bot" });
    const stream = await openAppEventStream();
    const identity = await generateIdentity();
    const pair = await pairMachine(identity);
    const client = await openNodeSocket();
    await authenticateNode(client, identity, pair.machine_id, { tools: [SAMPLE_TOOL] });
    await waitForValue(async () =>
      stream.statuses().some((event) => event.online) ? true : null,
    );

    await runInDurableObject(stub, async (instance, state) => {
      const actual = state.getWebSockets("node")[0]!;
      const errorSocket = new Proxy(actual, {
        get(target, prop) {
          if (prop === "close") return () => {};
          const value = Reflect.get(target, prop, target);
          return typeof value === "function" ? value.bind(target) : value;
        },
      });
      await (instance as HubDO).webSocketError(
        errorSocket as unknown as WebSocket,
        new Error("socket failed"),
      );
      await (instance as HubDO).webSocketClose(actual, 1011, "connection_error", false);
    });

    await waitForValue(async () =>
      stream.statuses().some((event) => !event.online) ? true : null,
    );
    await new Promise((resolve) => setTimeout(resolve, 60));
    expect(stream.statuses().filter((event) => !event.online)).toHaveLength(1);
    stream.close();
  });

  it("keeps a computer Connected when another live socket remains after a socket error", async () => {
    const stub = hubStub();
    const botId = `bot_two_sockets_${crypto.randomUUID()}`;
    await stub.createBot({ id: botId, name: "Two Socket Bot" });
    const stream = await openAppEventStream();
    const identity = await generateIdentity();
    const pair = await pairMachine(identity);
    const live = await openNodeSocket();
    await authenticateNode(live, identity, pair.machine_id, { tools: [SAMPLE_TOOL] });
    await waitForValue(async () =>
      stream.statuses().some((event) => event.online) ? true : null,
    );

    const second = await openNodeSocket();
    await runInDurableObject(stub, (_instance, state) => {
      const sockets = state.getWebSockets("node");
      const target = sockets.at(-1)!;
      const att = target.deserializeAttachment() as Record<string, unknown>;
      const now = Date.now();
      target.serializeAttachment({
        ...att,
        stage: "authenticated",
        machineId: pair.machine_id,
        hubId: "hub_main",
        connectionId: "second_connection",
        connectedAt: now,
        lastHeartbeatAt: now,
      });
    });
    await runInDurableObject(stub, async (instance, state) => {
      const target = state.getWebSockets("node").at(-1)!;
      const errorSocket = new Proxy(target, {
        get(inner, prop) {
          if (prop === "close") return () => {};
          const value = Reflect.get(inner, prop, inner);
          return typeof value === "function" ? value.bind(inner) : value;
        },
      });
      await (instance as HubDO).webSocketError(
        errorSocket as unknown as WebSocket,
        new Error("second socket failed"),
      );
    });
    await new Promise((resolve) => setTimeout(resolve, 60));
    expect(stream.statuses().at(-1)?.online).toBe(true);
    expect((await stub.getMachineInfo(pair.machine_id))?.online).toBe(true);
    expect(live.closed).toBe(false);
    second.close();
    live.close();
    stream.close();
  });

  it("returns clear {error, code} for wrong, expired and reused pairing codes", async () => {
    const identity = await generateIdentity();
    const malformed = await handleMachinePublic(
      new Request("https://hub.example.test/api/machines/pair", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          code: "12345",
          pubkey: identity.pubkey,
          platform: "linux",
          hostname: "box",
        }),
      }),
      testEnv,
    );
    expect(malformed?.status).toBe(400);
    expect(await malformed!.json()).toEqual({
      error: "pairing code must be 12 characters from the pairing-code alphabet",
      code: "invalid_request",
    });

    const wrongCode = "0000-0000-0000";
    const wrong = await handleMachinePublic(
      new Request("https://hub.example.test/api/machines/pair", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          code: wrongCode,
          pubkey: identity.pubkey,
          platform: "linux",
          hostname: "box",
        }),
      }),
      testEnv,
    );
    expect(wrong?.status).toBe(401);
    const wrongBody = (await wrong!.json()) as Record<string, unknown>;
    expect(wrongBody).toEqual({
      error: "pairing code is invalid",
      code: "pairing_code_not_found",
    });
    expect(Object.keys(wrongBody).sort()).toEqual(["code", "error"]);

    const expiredCode = "1234-5678-9ABC";
    await hubStub().createPairingCode(
      {
        codeHash: await sha256Hex(expiredCode.replace(/-/g, "")),
        expiresAt: Date.now() - 1,
        createdAt: Date.now() - 1000,
      },
      await realAccessProof(
        hubStub(),
        { kind: "pairing-code" },
        { deviceId: "dev_test", host: "hub.example.test" },
      ),
    );
    const expired = await handleMachinePublic(
      new Request("https://hub.example.test/api/machines/pair", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          code: expiredCode,
          pubkey: identity.pubkey,
          platform: "linux",
          hostname: "box",
        }),
      }),
      testEnv,
    );
    expect(expired?.status).toBe(410);
    expect(await expired!.json()).toEqual({
      error: "pairing code has expired",
      code: "pairing_code_expired",
    });

    const { code } = await createPairingCode();
    const body = {
      code,
      pubkey: identity.pubkey,
      platform: "windows",
      hostname: "Win-PC",
    };
    const first = await handleMachinePublic(
      new Request("https://hub.example.test/api/machines/pair", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      }),
      testEnv,
    );
    expect(first?.status).toBe(200);
    const reused = await handleMachinePublic(
      new Request("https://hub.example.test/api/machines/pair", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      }),
      testEnv,
    );
    expect(reused?.status).toBe(409);
    expect(await reused!.json()).toEqual({
      error: "pairing code was already used",
      code: "pairing_code_used",
    });
  });

  it("redeems a legacy six-digit code during the rollout window", async () => {
    const identity = await generateIdentity();
    const legacyCode = "123456";
    await hubStub().createPairingCode(
      {
        codeHash: await sha256Hex(legacyCode),
        expiresAt: Date.now() + 60_000,
        createdAt: Date.now(),
      },
      await realAccessProof(
        hubStub(),
        { kind: "pairing-code" },
        { deviceId: "dev_test", host: "hub.example.test" },
      ),
    );
    const response = await handleMachinePublic(
      new Request("https://hub.example.test/api/machines/pair", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          code: legacyCode,
          pubkey: identity.pubkey,
          platform: "linux",
          hostname: "legacy-box",
        }),
      }),
      testEnv,
    );
    expect(response?.status).toBe(200);
    const body = (await response!.json()) as { machine_id: string };
    const listed = await handleMachineApi(
      new Request("https://hub.example.test/api/machines", { method: "GET" }),
      testEnv,
      ctx,
      { deviceId: "dev_test" },
    );
    const listBody = (await listed!.json()) as { machines: Array<Record<string, unknown>> };
    expect(listBody.machines.find((machine) => machine.id === body.machine_id)?.pairingId).toBeNull();
  });

  it("limits wrong pairing attempts inside HubDO", async () => {
    const identity = await generateIdentity();
    let last: Response | null = null;
    for (let i = 0; i < 10; i += 1) {
      last = await handleMachinePublic(
        new Request("https://hub.example.test/api/machines/pair", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            code: String(100000 + i).padStart(12, "0"),
            pubkey: identity.pubkey,
            platform: "linux",
            hostname: "box",
          }),
        }),
        testEnv,
      );
      expect(last?.status).toBe(401);
    }
    const limited = await handleMachinePublic(
      new Request("https://hub.example.test/api/machines/pair", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          code: String(999999).padStart(12, "0"),
          pubkey: identity.pubkey,
          platform: "linux",
          hostname: "box",
        }),
      }),
      testEnv,
    );
    expect(limited?.status).toBe(429);
    const body = (await limited!.json()) as Record<string, unknown>;
    expect(body.code).toBe("pairing_rate_limited");
    expect(Object.keys(body).sort()).toEqual(["code", "error"]);
  });

  it("rejects a bad signature and drops/closes on a wrong m", async () => {
    const identity = await generateIdentity();
    const attacker = await generateIdentity();
    const pair = await pairMachine(identity);

    const bad = await openNodeSocket();
    bad.send({
      t: "hello",
      m: pair.machine_id,
      hub_id: "hub_main",
      platform: "macos",
      node_version: "0.1.0",
    });
    const challenge = await bad.nextFrame();
    expect(challenge.t).toBe("challenge");
    if (challenge.t !== "challenge") throw new Error("expected challenge");
    bad.send({
      t: "auth",
      sig: await signChallenge(attacker.privateKey, challenge.nonce, pair.machine_id, "hub_main"),
    });
    expect(await bad.waitClose()).toMatchObject({ code: 1008, reason: "invalid_signature" });

    const good = await openNodeSocket();
    await authenticateNode(good, identity, pair.machine_id, { tools: [SAMPLE_TOOL] });
    await waitUntil(async () => (await hubStub().getMachineInfo(pair.machine_id))?.online === true);
    good.send({
      t: "status",
      m: "m_someone_else",
      paused: false,
      tools_hash: "sha256:other",
      tools: [],
    });
    expect(await good.waitClose()).toMatchObject({ code: 1008, reason: "identity_mismatch" });
  });

  it("replaces the old connection when the same machine connects again", async () => {
    const identity = await generateIdentity();
    const pair = await pairMachine(identity);
    const first = await openNodeSocket();
    await authenticateNode(first, identity, pair.machine_id, { tools: [SAMPLE_TOOL] });
    await waitUntil(async () => (await hubStub().getMachineInfo(pair.machine_id))?.online === true);

    const second = await openNodeSocket();
    await authenticateNode(second, identity, pair.machine_id, {
      nodeVersion: "2.0.0",
      tools: [SAMPLE_TOOL],
    });
    expect(await first.waitClose()).toMatchObject({
      code: 1000,
      reason: "superseded_by_reconnect",
    });
    await waitUntil(async () => {
      const info = await hubStub().getMachineInfo(pair.machine_id);
      return info?.nodeVersion === "2.0.0" && info.online === true;
    });

    const screenLease = await seedScreenLease(pair.machine_id, "bot_1", "run_2");
    const callPromise = hubStub().callMachine({
      machineId: pair.machine_id,
      botId: "bot_1",
      origin: "routine",
      callId: "run_2:tc_2",
      tool: "click",
      arguments: { x: 1, y: 2 },
      screenLease,
    });
    const callFrame = await second.nextFrame();
    expect(callFrame.t).toBe("call");
    second.send({
      t: "result",
      m: pair.machine_id,
      id: "run_2:tc_2",
      status: "ok",
      ms: 1,
      mcp: { jsonrpc: "2.0", id: "run_2:tc_2", result: { ok: true } },
    });
    await expect(callPromise).resolves.toMatchObject({ ok: true, status: "ok" });
  });

  it("fails offline calls immediately with machine_offline and checks bot access", async () => {
    const identity = await generateIdentity();
    const pair = await pairMachine(identity);
    const stub = hubStub();
    await stub.createBot({ id: "bot_allowed", name: "Allowed" });
    await stub.createBot({ id: "bot_denied", name: "Denied" });
    await stub.setMachineAllowedBots(pair.machine_id, ["bot_allowed"]);

    const denied = await stub.callMachine({
      machineId: pair.machine_id,
      botId: "bot_denied",
      origin: "chat",
      callId: "run_3:tc_1",
      tool: "click",
      arguments: {},
    });
    expect(denied).toMatchObject({ ok: false, code: "machine_access_denied" });

    const offline = await stub.callMachine({
      machineId: pair.machine_id,
      botId: "bot_allowed",
      origin: "chat",
      callId: "run_3:tc_2",
      tool: "click",
      arguments: {},
    });
    expect(offline).toMatchObject({ ok: false, code: "machine_offline" });
    if (!offline.ok) {
      expect(offline.lastSeen).toBeNull();
    }

    const missing = await stub.callMachine({
      machineId: "m_missing",
      botId: "bot_allowed",
      origin: "chat",
      callId: "run_3:tc_3",
      tool: "click",
      arguments: {},
    });
    expect(missing).toMatchObject({ ok: false, code: "machine_not_found" });
  });

  it("returns unknown on disconnect during a call and never automatically resends", async () => {
    const identity = await generateIdentity();
    const pair = await pairMachine(identity);
    const client = await openNodeSocket();
    await authenticateNode(client, identity, pair.machine_id, { tools: [SAMPLE_TOOL] });
    await waitUntil(async () => (await hubStub().getMachineInfo(pair.machine_id))?.online === true);

    const screenLease = await seedScreenLease(pair.machine_id, "bot_1", "run_4");
    const callPromise = hubStub().callMachine({
      machineId: pair.machine_id,
      botId: "bot_1",
      origin: "chat",
      callId: "run_4:tc_1",
      tool: "click",
      arguments: { x: 3, y: 4 },
      screenLease,
    });
    const callFrame = await client.nextFrame();
    expect(callFrame.t).toBe("call");
    client.close();
    await expect(callPromise).resolves.toMatchObject({
      ok: false,
      code: "unknown",
      callId: "run_4:tc_1",
    });

    // Reconnect: the in-flight call is not replayed.
    const reconnect = await openNodeSocket();
    await authenticateNode(reconnect, identity, pair.machine_id, { tools: [SAMPLE_TOOL] });
    await waitUntil(async () => (await hubStub().getMachineInfo(pair.machine_id))?.online === true);
    await expect(reconnect.nextMessage(150)).rejects.toThrow(/Timed out/);
  });

  it("cancels an in-flight call and delivers the cancelled result", async () => {
    const identity = await generateIdentity();
    const pair = await pairMachine(identity);
    const client = await openNodeSocket();
    await authenticateNode(client, identity, pair.machine_id, { tools: [SAMPLE_TOOL] });
    await waitUntil(async () => (await hubStub().getMachineInfo(pair.machine_id))?.online === true);

    const callId = "run_5:tc_1";
    const screenLease = await seedScreenLease(pair.machine_id, "bot_1", "run_5");
    const callPromise = hubStub().callMachine({
      machineId: pair.machine_id,
      botId: "bot_1",
      origin: "chat",
      callId,
      tool: "click",
      arguments: {},
      screenLease,
    });
    const callFrame = await client.nextFrame();
    expect(callFrame.t).toBe("call");

    const cancelled = await hubStub().cancelMachineCall(pair.machine_id, callId);
    expect(cancelled).toEqual({ ok: true });
    expect(await client.nextFrame()).toEqual({ t: "cancel", m: pair.machine_id, id: callId });
    client.send({
      t: "result",
      m: pair.machine_id,
      id: callId,
      status: "cancelled",
      ms: 2,
      error: "Cancelled by Hub",
    });
    await expect(callPromise).resolves.toMatchObject({ ok: true, status: "cancelled" });

    const missing = await hubStub().cancelMachineCall(pair.machine_id, "run_5:tc_missing");
    expect(missing).toMatchObject({ ok: false, code: "call_not_found" });
  });

  it("removes a machine by sending revoked, closing the socket and refusing new auth", async () => {
    const identity = await generateIdentity();
    const pair = await pairMachine(identity);
    const client = await openNodeSocket();
    await authenticateNode(client, identity, pair.machine_id, { tools: [SAMPLE_TOOL] });
    await waitUntil(async () => (await hubStub().getMachineInfo(pair.machine_id))?.online === true);

    const response = await handleMachineApi(
      new Request(`https://hub.example.test/api/machines/${pair.machine_id}`, {
        method: "DELETE",
      }),
      testEnv,
      ctx,
      { deviceId: "dev_test" },
    );
    expect(response?.status).toBe(200);
    expect(await response!.json()).toEqual({ ok: true });
    expect(await client.nextFrame()).toEqual({ t: "revoked", m: pair.machine_id });
    expect(await client.waitClose()).toMatchObject({ code: 1008, reason: "machine_revoked" });

    const list = await handleMachineApi(
      new Request("https://hub.example.test/api/machines", { method: "GET" }),
      testEnv,
      ctx,
      { deviceId: "dev_test" },
    );
    expect(await list!.json()).toEqual({ machines: [] });

    const call = await hubStub().callMachine({
      machineId: pair.machine_id,
      botId: "bot_1",
      origin: "chat",
      callId: "run_6:tc_1",
      tool: "click",
      arguments: {},
    });
    expect(call).toMatchObject({ ok: false, code: "machine_revoked" });

    const rejected = await openNodeSocket();
    rejected.send({
      t: "hello",
      m: pair.machine_id,
      hub_id: "hub_main",
      platform: "macos",
      node_version: "0.1.0",
    });
    expect(await rejected.waitClose()).toMatchObject({ code: 1008, reason: "machine_not_active" });
  });

  it("lists, renames and keeps machine API behind sign-in", async () => {
    const identity = await generateIdentity();
    const pair = await pairMachine(identity, "mbp.local");
    const client = await openNodeSocket();
    await authenticateNode(client, identity, pair.machine_id, {
      nodeVersion: "1.2.3",
      tools: [SAMPLE_TOOL],
      paused: false,
    });
    await waitUntil(async () => (await hubStub().getMachineInfo(pair.machine_id))?.online === true);

    const listed = await handleMachineApi(
      new Request("https://hub.example.test/api/machines", { method: "GET" }),
      testEnv,
      ctx,
      { deviceId: "dev_test" },
    );
    const listBody = (await listed!.json()) as { machines: Array<Record<string, unknown>> };
    expect(listBody.machines).toHaveLength(1);
    expect(listBody.machines[0]).toMatchObject({
      id: pair.machine_id,
      name: "mbp",
      pairingId: pair.pairingId,
      online: true,
      paused: false,
      nodeVersion: "1.2.3",
      tools: [SAMPLE_TOOL],
    });
    expect(listBody.machines[0]!.lastSeen).toEqual(expect.any(Number));

    const renamed = await handleMachineApi(
      new Request(`https://hub.example.test/api/machines/${pair.machine_id}`, {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ name: "travel-mac" }),
      }),
      testEnv,
      ctx,
      { deviceId: "dev_test" },
    );
    expect(renamed?.status).toBe(200);
    const renamedBody = (await renamed!.json()) as { machine: { name: string } };
    expect(renamedBody.machine.name).toBe("travel-mac");

    const badName = await handleMachineApi(
      new Request(`https://hub.example.test/api/machines/${pair.machine_id}`, {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ name: "Bad Name" }),
      }),
      testEnv,
      ctx,
      { deviceId: "dev_test" },
    );
    expect(badName?.status).toBe(400);

    const unauthenticated = await handleMachineApi(
      new Request("https://hub.example.test/api/machines", { method: "GET" }),
      testEnv,
      ctx,
      { deviceId: "" },
    );
    expect(unauthenticated?.status).toBe(401);

    expect(
      await handleMachinePublic(
        new Request("https://hub.example.test/not-machines"),
        testEnv,
      ),
    ).toBeNull();

    // Worker mounting: pairing is public, the API requires the device cookie.
    const publicPair = await worker.fetch!(
      new Request("https://hub.example.test/api/machines/pair", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          code: "0000-0000-0000",
          pubkey: identity.pubkey,
          platform: "macos",
          hostname: "mbp.local",
        }),
      }) as unknown as Parameters<NonNullable<typeof worker.fetch>>[0],
      testEnv,
      ctx,
    );
    expect(publicPair.status).toBe(401);
    expect(((await publicPair.json()) as { code: string }).code).toBe("pairing_code_not_found");

    const protectedList = await worker.fetch!(
      new Request("https://hub.example.test/api/machines") as unknown as Parameters<
        NonNullable<typeof worker.fetch>
      >[0],
      testEnv,
      ctx,
    );
    expect(protectedList.status).toBe(401);
  });

  it("keeps authenticated state in the socket attachment and configures static auto-response", async () => {
    const identity = await generateIdentity();
    const pair = await pairMachine(identity);
    const client = await openNodeSocket();
    await authenticateNode(client, identity, pair.machine_id, {
      nodeVersion: "3.1.0",
      tools: [SAMPLE_TOOL],
    });
    await waitUntil(async () => (await hubStub().getMachineInfo(pair.machine_id))?.online === true);

    await runInDurableObject(hubStub(), (_instance, state) => {
      const sockets = state.getWebSockets("node");
      expect(sockets).toHaveLength(1);
      const attachment = sockets[0]!.deserializeAttachment() as {
        stage: string;
        machineId: string;
        connectionId: string;
      };
      expect(attachment.stage).toBe("authenticated");
      expect(attachment.machineId).toBe(pair.machine_id);
      expect(attachment.connectionId.length).toBeGreaterThan(0);
      expect(state.getWebSocketAutoResponse()).toMatchObject({
        request: '{"t":"ping"}',
        response: '{"t":"pong"}',
      });
    });
  });

  it("uses the auto-response timestamp when deciding whether a machine is online", async () => {
    const identity = await generateIdentity();
    const pair = await pairMachine(identity);
    const client = await openNodeSocket();
    await authenticateNode(client, identity, pair.machine_id, { tools: [SAMPLE_TOOL] });
    await waitUntil(async () => (await hubStub().getMachineInfo(pair.machine_id))?.online === true);

    const stale = Date.now() - 100_000;
    await runInDurableObject(hubStub(), (_instance, state) => {
      const ws = state.getWebSockets("node")[0]!;
      const attachment = ws.deserializeAttachment() as Record<string, unknown>;
      ws.serializeAttachment({
        ...attachment,
        connectedAt: stale,
        lastHeartbeatAt: stale,
      });
    });
    const offline = await hubStub().getMachineInfo(pair.machine_id);
    expect(offline?.online).toBe(false);

    client.sendRaw('{"t":"ping"}');
    expect(await client.nextMessage()).toBe('{"t":"pong"}');
    await new Promise((resolve) => setTimeout(resolve, 20));
    const online = await hubStub().getMachineInfo(pair.machine_id);
    expect(online?.online).toBe(true);
  });

  it("keeps stored machine state across a Durable Object eviction and accepts reconnect", async () => {
    const identity = await generateIdentity();
    const pair = await pairMachine(identity);
    const client = await openNodeSocket();
    await authenticateNode(client, identity, pair.machine_id, {
      nodeVersion: "3.0.0",
      tools: [SAMPLE_TOOL],
      paused: true,
    });
    await waitUntil(async () => (await hubStub().getMachineInfo(pair.machine_id))?.online === true);

    try {
      await runInDurableObject(hubStub(), (_instance, state) => {
        state.abort("test_eviction");
      });
    } catch (error) {
      expect(String(error)).toContain("test_eviction");
    }
    await new Promise((resolve) => setTimeout(resolve, 30));

    const info = await hubStub().getMachineInfo(pair.machine_id);
    expect(info).toMatchObject({
      id: pair.machine_id,
      name: "macbook-pro",
      nodeVersion: "3.0.0",
      paused: true,
    });
    expect(JSON.parse(info!.toolsJson)).toEqual([SAMPLE_TOOL]);

    const reconnect = await openNodeSocket();
    await authenticateNode(reconnect, identity, pair.machine_id, {
      nodeVersion: "3.0.0",
      tools: [SAMPLE_TOOL],
      paused: true,
    });
    await waitUntil(async () => (await hubStub().getMachineInfo(pair.machine_id))?.online === true);

    const screenLease = await seedScreenLease(pair.machine_id, "bot_1", "run_7");
    const callPromise = hubStub().callMachine({
      machineId: pair.machine_id,
      botId: "bot_1",
      origin: "chat",
      callId: "run_7:tc_1",
      tool: "click",
      arguments: { x: 5, y: 6 },
      screenLease,
    });
    const callFrame = await reconnect.nextFrame();
    expect(callFrame.t).toBe("call");
    reconnect.send({
      t: "result",
      m: pair.machine_id,
      id: "run_7:tc_1",
      status: "ok",
      ms: 4,
      mcp: { jsonrpc: "2.0", id: "run_7:tc_1", result: { ok: true } },
    });
    await expect(callPromise).resolves.toMatchObject({ ok: true, status: "ok" });
  });

  it("closes an unauthenticated node socket after 15s with the Durable Object alarm, leaving signed-in computers alone", async () => {
    const hub = hubStub();
    const identity = await generateIdentity();
    const pair = await pairMachine(identity);
    const signedIn = await openNodeSocket();
    await authenticateNode(signedIn, identity, pair.machine_id, { tools: [SAMPLE_TOOL] });
    await waitUntil(async () => (await hub.getMachineInfo(pair.machine_id))?.online === true);

    const start = Date.now() + 60_000;
    await hub.setTestNow(start);
    const idle = await openNodeSocket();
    const scheduled = await runInDurableObject(hub, (_instance, state) =>
      state.storage.getAlarm(),
    );
    expect(scheduled).toBe(start + NODE_HANDSHAKE_TIMEOUT_MS);

    // Simulate hibernation/wake-up at the deadline: the alarm, not an in-memory
    // timer, closes only the unauthenticated socket.
    await hub.setTestNow(start + NODE_HANDSHAKE_TIMEOUT_MS + 1);
    await runInDurableObject(hub, async (instance) => {
      await (instance as HubDO).alarm();
    });
    expect(await idle.waitClose()).toMatchObject({
      code: 1008,
      reason: "handshake_timeout",
    });
    expect(signedIn.closed).toBe(false);
    signedIn.sendRaw('{"t":"ping"}');
    expect(await signedIn.nextMessage()).toBe('{"t":"pong"}');
    await hub.setTestNow(null);
  });

  it("caps unauthenticated node sockets by evicting the oldest so a paired computer can always connect", async () => {
    const hub = hubStub();
    const firstIdentity = await generateIdentity();
    const firstPair = await pairMachine(firstIdentity);
    const signedIn = await openNodeSocket();
    await authenticateNode(signedIn, firstIdentity, firstPair.machine_id, {
      tools: [SAMPLE_TOOL],
    });
    await waitUntil(async () => (await hub.getMachineInfo(firstPair.machine_id))?.online === true);

    const flood: TestWsClient[] = [];
    for (let i = 0; i < MAX_UNAUTHENTICATED_NODE_SOCKETS + 4; i += 1) {
      flood.push(await openNodeSocket());
    }
    // The oldest unauthenticated sockets were closed; at most the fixed cap
    // remains open.
    expect(await flood[0]!.waitClose()).toMatchObject({
      code: 1008,
      reason: "unauthenticated_limit",
    });
    const openUnauthenticated = await runInDurableObject(hub, (_instance, state) =>
      state.getWebSockets("node").filter((ws) => {
        const att = ws.deserializeAttachment() as { stage?: string } | null;
        return att?.stage === "awaiting_hello" || att?.stage === "awaiting_auth";
      }).length,
    );
    expect(openUnauthenticated).toBe(MAX_UNAUTHENTICATED_NODE_SOCKETS);
    expect(signedIn.closed).toBe(false);

    // A real paired computer can still connect and finish its challenge while
    // the unauthenticated pool is full.
    const secondIdentity = await generateIdentity();
    const secondPair = await pairMachine(secondIdentity, "second-mac.local");
    const paired = await openNodeSocket();
    await authenticateNode(paired, secondIdentity, secondPair.machine_id, {
      tools: [SAMPLE_TOOL],
    });
    await waitUntil(async () => (await hub.getMachineInfo(secondPair.machine_id))?.online === true);
    expect(signedIn.closed).toBe(false);
    signedIn.sendRaw('{"t":"ping"}');
    expect(await signedIn.nextMessage()).toBe('{"t":"pong"}');
  });

  it("leaves an idle Hub with a healthy connected node and no observers alarm-free", async () => {
    const hub = hubStub();
    const alarmAt = () =>
      runInDurableObject(hub, (_instance, state) => state.storage.getAlarm());
    const livePresenceDeadline = () =>
      runInDurableObject(hub, (instance) =>
        (instance as unknown as { nextNodePresenceDeadline(): number | null }).nextNodePresenceDeadline(),
      );
    const identity = await generateIdentity();
    const pair = await pairMachine(identity);
    const node = await openNodeSocket();
    await authenticateNode(node, identity, pair.machine_id, { tools: [SAMPLE_TOOL] });
    await waitUntil(async () => (await hub.getMachineInfo(pair.machine_id))?.online === true);
    await waitUntil(async () => (await alarmAt()) === null);
    expect(await livePresenceDeadline()).toBeNull();

    // Pings and status messages keep the socket healthy without waking a
    // presence alarm into existence.
    node.sendRaw('{"t":"ping"}');
    expect(await node.nextMessage()).toBe('{"t":"pong"}');
    node.send({ t: "ping", ts: 42 });
    expect(await node.nextFrame()).toEqual({ t: "pong", ts: 42 });
    node.send({ t: "status", m: pair.machine_id, paused: false, tools_hash: "sha256:idle", tools: [SAMPLE_TOOL] });
    node.send({ t: "update_info", m: pair.machine_id, remote: false });
    node.send({ t: "ping", ts: 43 });
    expect(await node.nextFrame()).toEqual({ t: "pong", ts: 43 });
    await new Promise((resolve) => setTimeout(resolve, 30));

    expect(await livePresenceDeadline()).toBeNull();
    expect(await alarmAt()).toBeNull();
  });

  it("arms a presence alarm for a connected app viewer and fires the offline transition", async () => {
    const hub = hubStub();
    const alarmAt = () =>
      runInDurableObject(hub, (_instance, state) => state.storage.getAlarm());
    const identity = await generateIdentity();
    const pair = await pairMachine(identity);
    const node = await openNodeSocket();
    await authenticateNode(node, identity, pair.machine_id, { tools: [SAMPLE_TOOL] });
    await waitUntil(async () => (await hub.getMachineInfo(pair.machine_id))?.online === true);
    await waitUntil(async () => (await alarmAt()) === null);

    const stream = await openAppEventStream();
    await waitUntil(async () => (await alarmAt()) !== null);
    const armed = await alarmAt();
    expect(armed).not.toBeNull();
    expect(armed!).toBeGreaterThan(Date.now());
    expect(armed!).toBeLessThanOrEqual(Date.now() + MACHINE_ONLINE_WINDOW_MS + 1_000);

    const stale = Date.now() - MACHINE_ONLINE_WINDOW_MS - 1_000;
    await runInDurableObject(hub, (_instance, state) => {
      const ws = state.getWebSockets("node")[0]!;
      const attachment = ws.deserializeAttachment() as Record<string, unknown>;
      ws.serializeAttachment({ ...attachment, connectedAt: stale, lastHeartbeatAt: stale });
    });
    await runInDurableObject(hub, async (instance) => {
      await (instance as HubDO).alarm();
    });
    expect(await node.waitClose()).toMatchObject({
      code: 1001,
      reason: "heartbeat_timeout",
    });
    const offline = await waitForValue(async () => {
      const events = stream.statuses();
      return events.at(-1)?.online === false ? events.at(-1)! : null;
    });
    expect(offline.machineId).toBe(pair.machine_id);
    expect((await hub.getMachineInfo(pair.machine_id))?.online).toBe(false);
    stream.close();
  });

  it("arms a presence alarm for a screen lease and clears it once released", async () => {
    const hub = hubStub();
    const alarmAt = () =>
      runInDurableObject(hub, (_instance, state) => state.storage.getAlarm());
    const presenceDeadline = () =>
      runInDurableObject(hub, (instance) =>
        (instance as unknown as { nextNodePresenceDeadline(): number | null }).nextNodePresenceDeadline(),
      );
    const identity = await generateIdentity();
    const pair = await pairMachine(identity);
    const node = await openNodeSocket();
    await authenticateNode(node, identity, pair.machine_id, { tools: [SAMPLE_TOOL] });
    await waitUntil(async () => (await hub.getMachineInfo(pair.machine_id))?.online === true);
    await waitUntil(async () => (await alarmAt()) === null);

    const acquired = await hub.acquireScreenLease({
      machineId: pair.machine_id,
      botId: "bot_1",
      sessionId: "sess_lease",
      runId: "run_lease",
      toolName: "click",
    });
    expect(acquired.status).toBe("granted");
    expect(await presenceDeadline()).not.toBeNull();
    expect(await alarmAt()).not.toBeNull();

    await hub.releaseScreenForRun({
      botId: "bot_1",
      sessionId: "sess_lease",
      runId: "run_lease",
      ended: true,
    });
    expect(await presenceDeadline()).toBeNull();
    await waitUntil(async () => (await alarmAt()) === null);
  });

  it("arms a presence alarm for an in-flight call with a real deadline", async () => {
    const hub = hubStub();
    const alarmAt = () =>
      runInDurableObject(hub, (_instance, state) => state.storage.getAlarm());
    const presenceDeadline = () =>
      runInDurableObject(hub, (instance) =>
        (instance as unknown as { nextNodePresenceDeadline(): number | null }).nextNodePresenceDeadline(),
      );
    const identity = await generateIdentity();
    const pair = await pairMachine(identity);
    const node = await openNodeSocket();
    await authenticateNode(node, identity, pair.machine_id, { tools: [SAMPLE_TOOL] });
    await waitUntil(async () => (await hub.getMachineInfo(pair.machine_id))?.online === true);
    await waitUntil(async () => (await alarmAt()) === null);

    const callPromise = hub.callMachine({
      machineId: pair.machine_id,
      botId: "bot_1",
      origin: "chat",
      callId: "presence_call",
      tool: "fs_read",
      kind: "fs",
      arguments: {},
      deadlineMs: 10 * 60_000,
    });
    const frame = await node.nextFrame();
    expect(frame).toMatchObject({ t: "call", id: "presence_call" });
    const deadline = await presenceDeadline();
    expect(deadline).not.toBeNull();
    expect(await alarmAt()).toBe(deadline);

    node.send({
      t: "result",
      m: pair.machine_id,
      id: "presence_call",
      status: "ok",
      ms: 5,
      mcp: { jsonrpc: "2.0", id: "presence_call", result: { content: [{ type: "text", text: "ok" }] } },
    } satisfies ResultFrame);
    await expect(callPromise).resolves.toMatchObject({ ok: true, status: "ok" });
    await waitUntil(async () => (await presenceDeadline()) === null);
  });

  it("uses a safe fallback deadline for a dispatching call without one", async () => {
    const hub = hubStub();
    const alarmAt = () =>
      runInDurableObject(hub, (_instance, state) => state.storage.getAlarm());
    const identity = await generateIdentity();
    const pair = await pairMachine(identity);
    const node = await openNodeSocket();
    await authenticateNode(node, identity, pair.machine_id, { tools: [SAMPLE_TOOL] });
    await waitUntil(async () => (await hub.getMachineInfo(pair.machine_id))?.online === true);

    const callPromise = hub.callMachine({
      machineId: pair.machine_id,
      botId: "bot_1",
      origin: "chat",
      callId: "null_deadline_call",
      tool: "fs_read",
      kind: "fs",
      arguments: {},
    });
    expect(await node.nextFrame()).toMatchObject({ t: "call", id: "null_deadline_call" });
    expect(await alarmAt()).not.toBeNull();

    // Pretend the call has been waiting past its fallback deadline, then let
    // the Hub alarm expire it instead of leaving it hanging forever.
    const stale = Date.now() - 120_000;
    await runInDurableObject(hub, (_instance, state) => {
      state.storage.sql.exec(
        "UPDATE machine_calls SET created_at = ? WHERE call_id = ?",
        stale,
        "null_deadline_call",
      );
    });
    await runInDurableObject(hub, async (instance) => {
      await (instance as HubDO).alarm();
    });
    await expect(callPromise).resolves.toMatchObject({
      ok: false,
      code: "timeout",
      error: "call deadline exceeded",
    });
  });

  it("serializes concurrent refreshAlarm calls so the earliest valid deadline wins", async () => {
    const hub = hubStub();
    const identity = await generateIdentity();
    const pair = await pairMachine(identity);
    await runInDurableObject(hub, async (instance, state) => {
      const later = Date.now() + 5_000;
      const earlier = Date.now() - 1_000;
      state.storage.sql.exec(
        "INSERT INTO machine_updates (machine_id, phase, updated_at) VALUES (?, 'requested', ?)",
        pair.machine_id,
        later,
      );
      let signalFirstStarted!: () => void;
      const firstStarted = new Promise<void>((resolve) => {
        signalFirstStarted = resolve;
      });
      let releaseFirst!: () => void;
      const firstGate = new Promise<void>((resolve) => {
        releaseFirst = resolve;
      });
      const originalSetAlarm = state.storage.setAlarm.bind(state.storage);
      let writes = 0;
      (state.storage as unknown as { setAlarm: (at: number | Date) => Promise<void> }).setAlarm =
        async (at) => {
          writes += 1;
          if (writes === 1) {
            signalFirstStarted();
            await firstGate;
          }
          await originalSetAlarm(at);
        };
      const refresh = () =>
        (instance as unknown as { refreshAlarm(): Promise<void> }).refreshAlarm();

      const first = refresh();
      await firstStarted;
      // The earlier deadline appears while the first write is still blocked.
      state.storage.sql.exec(
        "UPDATE machine_updates SET updated_at = ? WHERE machine_id = ?",
        earlier,
        pair.machine_id,
      );
      const second = refresh();
      releaseFirst();
      await Promise.all([first, second]);

      expect(writes).toBe(2);
      expect(await state.storage.getAlarm()).toBe(earlier + 60_000);
      (state.storage as unknown as { setAlarm: (at: number | Date) => Promise<void> }).setAlarm =
        originalSetAlarm;
      state.storage.sql.exec("DELETE FROM machine_updates WHERE machine_id = ?", pair.machine_id);
    });
  });
});
