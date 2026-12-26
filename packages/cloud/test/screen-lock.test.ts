import { env, runInDurableObject } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import {
  parseFrameJson,
  serializeFrame,
  type ApiAppEvent,
  type Frame,
  type ResultFrame,
  type ToolDescriptor,
} from "@tinybots/protocol";
import { computeToolSetHash } from "../src/hub/capabilities";
import { ScreenLeaseStore, SCREEN_LEASE_MAX_WAKEUPS } from "../src/hub/screen-lease";
import { initializeSchema } from "../src/hub/schema";
import { base64UrlEncode } from "../src/machines/crypto";
import { MachineBroker, type BrokerHub } from "../src/broker";
import type { ToolDeps } from "../src/bot/tools";
import { realAccessProof } from "./helpers";

function hubStub(name: string) {
  return env.HUB.get(env.HUB.idFromName(name));
}

function botStub(name: string) {
  return env.BOT.get(env.BOT.idFromName(name));
}

const SCREEN_CLICK: ToolDescriptor = {
  kind: "screen",
  readonly: false,
  def: {
    name: "click",
    description: "Click at coordinates",
    inputSchema: {
      type: "object",
      properties: { x: { type: "number" }, y: { type: "number" } },
      required: ["x", "y"],
      additionalProperties: false,
    },
  },
};

const SCREEN_SHOT: ToolDescriptor = {
  kind: "screen",
  readonly: true,
  def: {
    name: "screenshot",
    description: "Capture the screen",
    inputSchema: {
      type: "object",
      properties: {},
      additionalProperties: false,
    },
  },
};

const FS_READ: ToolDescriptor = {
  kind: "fs",
  readonly: true,
  def: {
    name: "fs_read",
    description: "Read a file",
    inputSchema: {
      type: "object",
      properties: { path: { type: "string" } },
      required: ["path"],
      additionalProperties: false,
    },
  },
};

const RUN_EXEC: ToolDescriptor = {
  kind: "run",
  readonly: false,
  def: {
    name: "run_exec",
    description: "Run a command",
    inputSchema: {
      type: "object",
      properties: { cmd: { type: "string" } },
      required: ["cmd"],
      additionalProperties: false,
    },
  },
};

const ALL_TOOLS = [SCREEN_CLICK, SCREEN_SHOT, FS_READ, RUN_EXEC];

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

class TestNodeClient {
  private readonly queue: string[] = [];
  private readonly waiters: Array<{
    resolve: (text: string) => void;
    reject: (err: Error) => void;
    timer: ReturnType<typeof setTimeout>;
  }> = [];

  constructor(public readonly ws: WebSocket) {
    ws.accept();
    ws.addEventListener("close", (event) => {
      const err = new Error(`WS closed: code=${event.code} reason=${event.reason}`);
      while (this.waiters.length > 0) {
        const waiter = this.waiters.shift()!;
        clearTimeout(waiter.timer);
        waiter.reject(err);
      }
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

  async nextFrame(timeoutMs = 5_000): Promise<Frame> {
    if (this.queue.length > 0) {
      return parseFrameJson(this.queue.shift()!);
    }
    const text = await new Promise<string>((resolve, reject) => {
      const timer = setTimeout(() => {
        const idx = this.waiters.findIndex((w) => w.timer === timer);
        if (idx >= 0) this.waiters.splice(idx, 1);
        reject(new Error(`Timed out waiting for frame after ${timeoutMs}ms`));
      }, timeoutMs);
      this.waiters.push({ resolve, reject, timer });
    });
    return parseFrameJson(text);
  }

  close(): void {
    try {
      this.ws.close(1000, "test_close");
    } catch {
      // ignore
    }
  }
}

async function connectNode(
  hub: ReturnType<typeof hubStub>,
  machineId: string,
  privateKey: CryptoKey,
  tools: readonly ToolDescriptor[] = ALL_TOOLS,
): Promise<TestNodeClient> {
  const response = await hub.fetch("https://hub.example.test/ws/node", {
    headers: { Upgrade: "websocket" },
  });
  expect(response.status).toBe(101);
  const client = new TestNodeClient(response.webSocket!);
  client.send({
    t: "hello",
    m: machineId,
    hub_id: "hub_main",
    platform: "macos",
    node_version: "0.2.1",
  });
  const challenge = await client.nextFrame();
  if (challenge.t !== "challenge") throw new Error(`Expected challenge, got ${challenge.t}`);
  const sig = await signChallenge(privateKey, challenge.nonce, machineId, "hub_main");
  client.send({ t: "auth", sig });
  const toolsHash = await computeToolSetHash(tools);
  client.send({ t: "status", m: machineId, paused: false, tools_hash: toolsHash, tools: [...tools] });
  const features = await client.nextFrame();
  expect(features).toEqual({ t: "hub_features", remote_update: true });
  const deadline = Date.now() + 2_000;
  while (Date.now() < deadline) {
    const info = await hub.getMachineInfo(machineId);
    if (info?.online && info.toolsHash) return client;
    await new Promise((resolve) => setTimeout(resolve, 15));
  }
  throw new Error(`Machine ${machineId} did not come online`);
}

async function seedBotAndSession(
  hub: ReturnType<typeof hubStub>,
  botId: string,
  botName: string,
  sessionId: string,
  sessionTitle: string,
): Promise<void> {
  await hub.createBot({ id: botId, name: botName });
  await hub.createSession({ id: sessionId, botId, title: sessionTitle });
}

async function seedOnlineMachine(
  hub: ReturnType<typeof hubStub>,
  machineId: string,
  name: string,
  tools: readonly ToolDescriptor[] = ALL_TOOLS,
): Promise<{ client: TestNodeClient; identity: { privateKey: CryptoKey; pubkey: string } }> {
  const identity = await generateIdentity();
  const codeHash = `code_${machineId}_${crypto.randomUUID()}`;
  const now = Date.now();
  await hub.createPairingCode(
    { codeHash, expiresAt: now + 60_000, createdAt: now },
    await realAccessProof(hub, { kind: "pairing-code" }),
  );
  await hub.pairMachine({
    pairingCodeHash: codeHash,
    id: machineId,
    name,
    pubkey: identity.pubkey,
    platform: "macos",
    bots: null,
    now,
  });
  await hub.approveMachine(machineId);
  const client = await connectNode(hub, machineId, identity.privateKey, tools);
  return { client, identity };
}

describe("Screen lock (PR 1 of 2)", () => {
  it("races two bots for a free screen and only one gets it", async () => {
    const hub = hubStub(`sl-race-${crypto.randomUUID()}`);
    await seedBotAndSession(hub, "bot_a", "Pip", "sess_a", "Chat A");
    await seedBotAndSession(hub, "bot_b", "Sunny", "sess_b", "Chat B");
    const { client } = await seedOnlineMachine(hub, "m_race", "studio");

    const [r1, r2] = await Promise.all([
      hub.acquireScreenLease({ machineId: "m_race", botId: "bot_a", sessionId: "sess_a", runId: "run_a", toolName: "click" }),
      hub.acquireScreenLease({ machineId: "m_race", botId: "bot_b", sessionId: "sess_b", runId: "run_b", toolName: "click" }),
    ]);

    const statuses = [r1.status, r2.status].sort();
    expect(statuses).toEqual(["granted", "waiting"]);
    const waiter = r1.status === "waiting" ? r1 : r2;
    const winner = r1.status === "granted" ? r1 : r2;
    expect(waiter.status === "waiting" && winner.status === "granted").toBe(true);
    if (waiter.status === "waiting" && winner.status === "granted") {
      expect(waiter.holder.runId).toBe(winner.holder.runId);
      expect(winner.fence).toBe(1);
    }
    client.close();
  });

  it("serves three waiting runs in strict FIFO order and queues by run", async () => {
    const hub = hubStub(`sl-fifo-${crypto.randomUUID()}`);
    await seedBotAndSession(hub, "b1", "Pip", "s1", "One");
    await seedBotAndSession(hub, "b2", "Sunny", "s2", "Two");
    await seedBotAndSession(hub, "b3", "Milo", "s3", "Three");
    await seedBotAndSession(hub, "b4", "Cleo", "s4", "Four");
    const { client } = await seedOnlineMachine(hub, "m_fifo", "studio");

    const g1 = await hub.acquireScreenLease({ machineId: "m_fifo", botId: "b1", sessionId: "s1", runId: "r1", toolName: "click" });
    expect(g1.status).toBe("granted");

    const w2 = await hub.acquireScreenLease({ machineId: "m_fifo", botId: "b2", sessionId: "s2", runId: "r2", toolName: "click" });
    // Second call from the same run shares its place in line and keeps original expiresAt.
    const w2Again = await hub.acquireScreenLease({ machineId: "m_fifo", botId: "b2", sessionId: "s2", runId: "r2", toolName: "screenshot" });
    const w3 = await hub.acquireScreenLease({ machineId: "m_fifo", botId: "b3", sessionId: "s3", runId: "r3", toolName: "click" });
    const w4 = await hub.acquireScreenLease({ machineId: "m_fifo", botId: "b4", sessionId: "s4", runId: "r4", toolName: "click" });
    expect(w2.status).toBe("waiting");
    expect(w2Again.status).toBe("waiting");
    if (w2.status === "waiting" && w2Again.status === "waiting") {
      expect(w2Again.expiresAt).toBe(w2.expiresAt);
    }
    expect(w3.status).toBe("waiting");
    expect(w4.status).toBe("waiting");

    await runInDurableObject(hub, (_instance, state) => {
      const count = state.storage.sql
        .exec<{ c: number }>("SELECT COUNT(*) AS c FROM screen_lease_queue WHERE machine_id = 'm_fifo'")
        .toArray()[0]?.c;
      expect(count).toBe(3);
    });

    await hub.releaseScreenForRun({ botId: "b1", sessionId: "s1", runId: "r1", ended: true });
    expect((await hub.getScreenLease("m_fifo"))?.runId).toBe("r2");

    await hub.releaseScreenForRun({ botId: "b2", sessionId: "s2", runId: "r2", ended: true });
    expect((await hub.getScreenLease("m_fifo"))?.runId).toBe("r3");

    await hub.releaseScreenForRun({ botId: "b3", sessionId: "s3", runId: "r3", ended: true });
    expect((await hub.getScreenLease("m_fifo"))?.runId).toBe("r4");

    await hub.releaseScreenForRun({ botId: "b4", sessionId: "s4", runId: "r4", ended: true });
    expect(await hub.getScreenLease("m_fifo")).toBeNull();
    client.close();
  });

  it("refuses stale fencing number at dispatch and keeps files/commands unaffected", async () => {
    const hub = hubStub(`sl-fence-${crypto.randomUUID()}`);
    await seedBotAndSession(hub, "b1", "Pip", "s1", "One");
    await seedBotAndSession(hub, "b2", "Sunny", "s2", "Two");
    const { client } = await seedOnlineMachine(hub, "m_fence", "studio");

    const g1 = await hub.acquireScreenLease({ machineId: "m_fence", botId: "b1", sessionId: "s1", runId: "r1", toolName: "click" });
    expect(g1.status).toBe("granted");
    const fence1 = g1.status === "granted" ? g1.fence : 0;

    // Release b1 and let b2 take the lease with a higher fence.
    await hub.releaseScreenForRun({ botId: "b1", sessionId: "s1", runId: "r1", ended: false });
    const g2 = await hub.acquireScreenLease({ machineId: "m_fence", botId: "b2", sessionId: "s2", runId: "r2", toolName: "screenshot" });
    expect(g2.status).toBe("granted");
    if (g2.status === "granted") expect(g2.fence).toBeGreaterThan(fence1);

    // Stale fence from b1 must be refused before reaching the node.
    const stale = await hub.callMachine({
      machineId: "m_fence",
      botId: "b1",
      origin: "chat",
      callId: "stale_call_1",
      tool: "click",
      arguments: { x: 1, y: 2 },
      screenLease: { sessionId: "s1", runId: "r1", fence: fence1 },
    });
    expect(stale.ok).toBe(false);
    if (!stale.ok) expect(stale.code).toBe("screen_lease_lost");

    // Screen call with no lease at all is also refused.
    const missing = await hub.callMachine({
      machineId: "m_fence",
      botId: "b1",
      origin: "chat",
      callId: "no_lease_1",
      tool: "screenshot",
      arguments: {},
    });
    expect(missing.ok).toBe(false);
    if (!missing.ok) expect(missing.code).toBe("screen_lease_lost");

    // Files and commands still go straight through while b2 holds the screen!
    const fsCall = hub.callMachine({
      machineId: "m_fence",
      botId: "b1",
      origin: "chat",
      callId: "fs_ok_1",
      tool: "fs_read",
      arguments: { path: "/tmp/a" },
    });
    let frame = await client.nextFrame();
    while (frame.t === "hub_features") frame = await client.nextFrame();
    expect(frame.t).toBe("call");
    if (frame.t === "call") {
      expect(frame.id).toBe("fs_ok_1");
      client.send({ t: "result", m: "m_fence", id: frame.id, status: "ok", ms: 5, mcp: { jsonrpc: "2.0", id: frame.id, result: { content: [{ type: "text", text: "ok" }] } } } satisfies ResultFrame);
    }
    const fsRes = await fsCall;
    expect(fsRes.ok && fsRes.status === "ok").toBe(true);

    const runCall = hub.callMachine({
      machineId: "m_fence",
      botId: "b1",
      origin: "chat",
      callId: "run_ok_1",
      tool: "run_exec",
      arguments: { cmd: "echo hi" },
    });
    const runFrame = await client.nextFrame();
    expect(runFrame.t).toBe("call");
    if (runFrame.t === "call") {
      expect(runFrame.id).toBe("run_ok_1");
      client.send({ t: "result", m: "m_fence", id: runFrame.id, status: "ok", ms: 5, mcp: { jsonrpc: "2.0", id: runFrame.id, result: { content: [{ type: "text", text: "hi" }] } } } satisfies ResultFrame);
    }
    const runRes = await runCall;
    expect(runRes.ok && runRes.status === "ok").toBe(true);

    client.close();
  });

  it("enforces look-first whenever the last holder was a different run (even unseen) and clears on read-only ok", async () => {
    const hub = hubStub(`sl-look-${crypto.randomUUID()}`);
    await seedBotAndSession(hub, "b1", "Pip", "s1", "One");
    await seedBotAndSession(hub, "b2", "Sunny", "s2", "Two");
    const { client } = await seedOnlineMachine(hub, "m_look", "studio");

    // First holder ever: needsLook is false.
    const g1 = await hub.acquireScreenLease({ machineId: "m_look", botId: "b1", sessionId: "s1", runId: "r1", toolName: "click" });
    expect(g1.status).toBe("granted");
    if (g1.status === "granted") expect(g1.needsLook).toBe(false);

    await hub.releaseScreenForRun({ botId: "b1", sessionId: "s1", runId: "r1", ended: true });

    // Brand new run r2 after r1 held the screen: needsLook MUST be true!
    const g2 = await hub.acquireScreenLease({ machineId: "m_look", botId: "b2", sessionId: "s2", runId: "r2", toolName: "click" });
    expect(g2.status).toBe("granted");
    if (g2.status !== "granted") return;
    expect(g2.needsLook).toBe(true);

    // Mutating click must be refused without reaching node.
    const refused = await hub.callMachine({
      machineId: "m_look",
      botId: "b2",
      origin: "chat",
      callId: "mut_refused",
      tool: "click",
      arguments: { x: 1, y: 2 },
      screenLease: { sessionId: "s2", runId: "r2", fence: g2.fence },
    });
    expect(refused.ok).toBe(false);
    if (!refused.ok) expect(refused.code).toBe("screen_needs_look");

    // Read-only screenshot clears needsLook once it returns ok.
    const shotPromise = hub.callMachine({
      machineId: "m_look",
      botId: "b2",
      origin: "chat",
      callId: "shot_ok",
      tool: "screenshot",
      arguments: {},
      screenLease: { sessionId: "s2", runId: "r2", fence: g2.fence },
    });
    let shotFrame = await client.nextFrame();
    while (shotFrame.t === "hub_features") shotFrame = await client.nextFrame();
    expect(shotFrame.t).toBe("call");
    client.send({ t: "result", m: "m_look", id: "shot_ok", status: "ok", ms: 5, mcp: { jsonrpc: "2.0", id: "shot_ok", result: { content: [{ type: "text", text: "seen" }] } } } satisfies ResultFrame);
    expect((await shotPromise).ok).toBe(true);

    // Now the mutating click succeeds!
    const clickPromise = hub.callMachine({
      machineId: "m_look",
      botId: "b2",
      origin: "chat",
      callId: "mut_ok",
      tool: "click",
      arguments: { x: 5, y: 6 },
      screenLease: { sessionId: "s2", runId: "r2", fence: g2.fence },
    });
    const clickFrame = await client.nextFrame();
    expect(clickFrame.t).toBe("call");
    client.send({ t: "result", m: "m_look", id: "mut_ok", status: "ok", ms: 5, mcp: { jsonrpc: "2.0", id: "mut_ok", result: { content: [{ type: "text", text: "clicked" }] } } } satisfies ResultFrame);
    expect((await clickPromise).ok).toBe(true);
    client.close();
  });

  it("keeps the lease while an in-flight call runs even after holder stops, then promotes next waiter", async () => {
    const hub = hubStub(`sl-inflight-${crypto.randomUUID()}`);
    await seedBotAndSession(hub, "b1", "Pip", "s1", "One");
    await seedBotAndSession(hub, "b2", "Sunny", "s2", "Two");
    const { client } = await seedOnlineMachine(hub, "m_inf", "studio");

    const g1 = await hub.acquireScreenLease({ machineId: "m_inf", botId: "b1", sessionId: "s1", runId: "r1", toolName: "click" });
    expect(g1.status).toBe("granted");
    if (g1.status !== "granted") return;

    const w2 = await hub.acquireScreenLease({ machineId: "m_inf", botId: "b2", sessionId: "s2", runId: "r2", toolName: "click" });
    expect(w2.status).toBe("waiting");

    // Dispatch a screen call that hangs on the computer.
    const inFlight = hub.callMachine({
      machineId: "m_inf",
      botId: "b1",
      origin: "chat",
      callId: "inflight_1",
      tool: "click",
      arguments: { x: 1, y: 1 },
      deadlineMs: 30_000,
      screenLease: { sessionId: "s1", runId: "r1", fence: g1.fence },
    });
    let frame = await client.nextFrame();
    while (frame.t === "hub_features") frame = await client.nextFrame();
    expect(frame.t).toBe("call");

    // Holder stops mid-call! Lease MUST stay held until result arrives.
    await hub.releaseScreenForRun({ botId: "b1", sessionId: "s1", runId: "r1", ended: true });
    expect((await hub.getScreenLease("m_inf"))?.runId).toBe("r1");

    // Now computer finishes the call -> lease immediately transfers to b2.
    client.send({ t: "result", m: "m_inf", id: "inflight_1", status: "ok", ms: 50, mcp: { jsonrpc: "2.0", id: "inflight_1", result: { content: [{ type: "text", text: "done" }] } } } satisfies ResultFrame);
    await inFlight;
    expect((await hub.getScreenLease("m_inf"))?.runId).toBe("r2");
    client.close();
  });

  it("releases idle leases after 60s and clears queue/lease only after 30s offline grace", async () => {
    const hub = hubStub(`sl-timers-${crypto.randomUUID()}`);
    await seedBotAndSession(hub, "b1", "Pip", "s1", "One");
    await seedBotAndSession(hub, "b2", "Sunny", "s2", "Two");
    const { client, identity } = await seedOnlineMachine(hub, "m_tm", "studio");

    const t0 = 1_700_000_000_000;
    await hub.setTestNow(t0);
    const g1 = await hub.acquireScreenLease({ machineId: "m_tm", botId: "b1", sessionId: "s1", runId: "r1", toolName: "click" });
    expect(g1.status).toBe("granted");

    // Still held at 59s.
    await hub.setTestNow(t0 + 59_000);
    await hub.flushScreenLeaseAlarmForTests();
    expect((await hub.getScreenLease("m_tm"))?.runId).toBe("r1");

    // Released at 60s.
    await hub.setTestNow(t0 + 60_000);
    await hub.flushScreenLeaseAlarmForTests();
    expect(await hub.getScreenLease("m_tm")).toBeNull();

    // Test 30s short-disconnect grace: reconnecting inside 30s keeps lease and queue.
    const g2 = await hub.acquireScreenLease({ machineId: "m_tm", botId: "b1", sessionId: "s1", runId: "r1", toolName: "click" });
    expect(g2.status).toBe("granted");
    await hub.acquireScreenLease({ machineId: "m_tm", botId: "b2", sessionId: "s2", runId: "r2", toolName: "click" });

    client.close();
    await new Promise((resolve) => setTimeout(resolve, 40));
    await hub.setTestNow(t0 + 60_000 + 15_000);
    await hub.flushScreenLeaseAlarmForTests();
    expect((await hub.getScreenLease("m_tm"))?.runId).toBe("r1");

    // Reconnect within 30s -> lease and waiter stay intact.
    const client2 = await connectNode(hub, "m_tm", identity.privateKey);
    await hub.setTestNow(t0 + 60_000 + 40_000);
    await hub.flushScreenLeaseAlarmForTests();
    expect((await hub.getScreenLease("m_tm"))?.runId).toBe("r1");

    // Disconnect again and stay offline past 30s -> lease and queue clear with offline wakeup.
    const tOff = t0 + 60_000 + 45_000;
    await hub.setTestNow(tOff);
    client2.close();
    await new Promise((resolve) => setTimeout(resolve, 40));
    await hub.setTestNow(tOff + 30_001);
    await hub.flushScreenLeaseAlarmForTests();
    expect(await hub.getScreenLease("m_tm")).toBeNull();
    await runInDurableObject(hub, (_instance, state) => {
      const q = state.storage.sql.exec<{ c: number }>("SELECT COUNT(*) AS c FROM screen_lease_queue").toArray()[0]?.c;
      expect(q).toBe(0);
    });
    await hub.setTestNow(null);
  });

  it("keeps an in-flight call blocking the screen across a short disconnect and reconnect", async () => {
    const hub = hubStub(`sl-disc-inf-${crypto.randomUUID()}`);
    await seedBotAndSession(hub, "b1", "Pip", "s1", "One");
    await seedBotAndSession(hub, "b2", "Sunny", "s2", "Two");
    const { client, identity } = await seedOnlineMachine(hub, "m_di", "studio");

    const g1 = await hub.acquireScreenLease({ machineId: "m_di", botId: "b1", sessionId: "s1", runId: "r1", toolName: "click" });
    if (g1.status !== "granted") throw new Error("expected grant");

    const callPromise = hub.callMachine({
      machineId: "m_di",
      botId: "b1",
      origin: "chat",
      callId: "drop_inf_1",
      tool: "click",
      arguments: { x: 1, y: 1 },
      deadlineMs: 60_000,
      screenLease: { sessionId: "s1", runId: "r1", fence: g1.fence },
    });
    let frame = await client.nextFrame();
    while (frame.t === "hub_features") frame = await client.nextFrame();
    expect(frame.t).toBe("call");

    // Socket drops mid-call; call fails as unknown for the caller,
    // BUT screen_lease_inflight stays so b2 cannot act on top of it.
    client.close();
    const res = await callPromise;
    expect(res.ok).toBe(false);

    // Reconnect and release b1 -> screen stays blocked until late result or deadline!
    const client2 = await connectNode(hub, "m_di", identity.privateKey);
    await hub.releaseScreenForRun({ botId: "b1", sessionId: "s1", runId: "r1", ended: true });
    const w2 = await hub.acquireScreenLease({ machineId: "m_di", botId: "b2", sessionId: "s2", runId: "r2", toolName: "screenshot" });
    expect(w2.status).toBe("waiting");

    // Late result arrives -> unblocks and grants b2!
    client2.send({ t: "result", m: "m_di", id: "drop_inf_1", status: "ok", ms: 20, mcp: { jsonrpc: "2.0", id: "drop_inf_1", result: { content: [{ type: "text", text: "late" }] } } } satisfies ResultFrame);
    await new Promise((resolve) => setTimeout(resolve, 40));
    expect((await hub.getScreenLease("m_di"))?.runId).toBe("r2");
    client2.close();
  });

  it("avoids deadlock when two runs each hold one computer and wait for the other", async () => {
    const hub = hubStub(`sl-deadlock-${crypto.randomUUID()}`);
    await seedBotAndSession(hub, "b1", "Pip", "s1", "One");
    await seedBotAndSession(hub, "b2", "Sunny", "s2", "Two");
    const m1 = await seedOnlineMachine(hub, "m_d1", "mac-a");
    const m2 = await seedOnlineMachine(hub, "m_d2", "mac-b");

    expect((await hub.acquireScreenLease({ machineId: "m_d1", botId: "b1", sessionId: "s1", runId: "r1", toolName: "click" })).status).toBe("granted");
    expect((await hub.acquireScreenLease({ machineId: "m_d2", botId: "b2", sessionId: "s2", runId: "r2", toolName: "click" })).status).toBe("granted");

    // b1 wants m_d2 (held by b2) -> releases m_d1 while waiting!
    const w1 = await hub.acquireScreenLease({ machineId: "m_d2", botId: "b1", sessionId: "s1", runId: "r1", toolName: "click" });
    expect(w1.status).toBe("waiting");
    expect(await hub.getScreenLease("m_d1")).toBeNull();

    // Now b2 wants m_d1 -> gets it immediately without deadlock!
    const g2 = await hub.acquireScreenLease({ machineId: "m_d1", botId: "b2", sessionId: "s2", runId: "r2", toolName: "click" });
    expect(g2.status).toBe("granted");
    // When b2 finishes, b1 is promoted on m_d2.
    await hub.releaseScreenForRun({ botId: "b2", sessionId: "s2", runId: "r2", ended: true });
    expect((await hub.getScreenLease("m_d2"))?.runId).toBe("r1");

    m1.client.close();
    m2.client.close();
  });

  it("waits between two chats of the same bot and clears immediately on revoke", async () => {
    const hub = hubStub(`sl-samebot-${crypto.randomUUID()}`);
    await seedBotAndSession(hub, "b1", "Pip", "s1", "Tokyo flight");
    await hub.createSession({ id: "s2", botId: "b1", title: "Hotel booking" });
    const { client } = await seedOnlineMachine(hub, "m_sb", "studio");

    const g1 = await hub.acquireScreenLease({ machineId: "m_sb", botId: "b1", sessionId: "s1", runId: "r1", toolName: "click" });
    expect(g1.status).toBe("granted");

    const w2 = await hub.acquireScreenLease({ machineId: "m_sb", botId: "b1", sessionId: "s2", runId: "r2", toolName: "click" });
    expect(w2.status).toBe("waiting");
    if (w2.status === "waiting") {
      expect(w2.holder.botId).toBe("b1");
      expect(w2.holder.sessionTitle).toBe("Tokyo flight");
    }

    // Revoke clears lease and queue immediately AND delivers an offline wakeup for waiters.
    const deliveredWakes: Array<{ kind: string; runId: string; reason: string | null }> = [];
    await runInDurableObject(hub, async (instance) => {
      const inst = instance as unknown as { env: { BOT: typeof env.BOT } };
      const origBot = inst.env.BOT;
      inst.env = {
        ...inst.env,
        BOT: {
          idFromName: (name: string) => origBot.idFromName(name),
          get: () => ({
            onScreenLeaseWake: async (wakeup: { kind: string; runId: string; reason: string | null }) => {
              deliveredWakes.push({ kind: wakeup.kind, runId: wakeup.runId, reason: wakeup.reason });
              return { delivered: true, gone: true };
            },
          }),
        } as unknown as typeof env.BOT,
      };
      try {
        await instance.revokeMachine("m_sb");
      } finally {
        inst.env = { ...inst.env, BOT: origBot };
      }
    });
    expect(await hub.getScreenLease("m_sb")).toBeNull();
    expect(deliveredWakes.some((w) => w.kind === "offline" && w.runId === "r2")).toBe(true);
    await runInDurableObject(hub, (_instance, state) => {
      const q = state.storage.sql
        .exec<{ c: number }>("SELECT COUNT(*) AS c FROM screen_lease_queue WHERE machine_id = 'm_sb'")
        .toArray()[0]?.c;
      expect(q).toBe(0);
    });
    client.close();
  });

  it("fails closed when the Hub cannot be reached and does not send", async () => {
    const botId = "b_unreach";
    const broker = new MachineBroker(
      botId,
      {
        now: () => new Date(),
        currentRun: () => ({ id: "r1", sessionId: "s1", paused: false, timeZone: "UTC", origin: "chat" }),
        currentRunById: () => ({ id: "r1", sessionId: "s1", paused: false, timeZone: "UTC", origin: "chat" }),
        isPaused: () => false,
        shouldHoldTool: () => false,
        verifyRunToken: async () => true,
        parkTool: () => {},
        clearParkedTool: () => {},
        recordAsyncJob: () => {},
        clearAsyncJob: () => {},
        listAsyncJobs: () => [],
        checkCeiling: async () => null,
        recordToolCall: () => {},
        saveMemory: async () => ({ ok: true, text: "" }),
        forgetMemory: async () => ({ ok: true, text: "" }),
        proposeSoul: async () => ({ ok: true, text: "" }),
        requestSecret: async () => ({ ok: true, text: "" }),
        registerRunImage: () => ({ ok: false, error: "no" }),
        getRunImage: () => null,
        registerRunArtifact: () => ({ ok: false, error: "no" }),
        getRunArtifact: () => null,
        showImage: async () => ({ ok: false, text: "no" }),
        createRoutineFromTool: async () => ({ ok: false, text: "no" }),
        listRoutinesFromTool: async () => ({ ok: false, text: "no" }),
        updateRoutineFromTool: async () => ({ ok: false, text: "no" }),
        deleteRoutineFromTool: async () => ({ ok: false, text: "no" }),
      } as unknown as ToolDeps,
      {
        listMachinesForBot: async () => [
          {
            id: "m1",
            name: "studio",
            platform: "macos",
            paused: false,
            lastSeen: Date.now(),
            state: "active",
            bots: null,
            toolsHash: "h1",
            nodeVersion: "0.2.1",
            pairingId: null,
            createdAt: 1,
            updatedAt: 1,
            capabilities: {
              screen: true,
              fsRead: false,
              fsWrite: false,
              run: false,
              agentCodex: false,
              agentClaude: false,
              agentAntigravity: false,
              agentOpencode: false,
              agentPi: false,
            },
          },
        ],
        listMachineInfo: async () => [
          {
            id: "m1",
            name: "studio",
            state: "active",
            pairingId: null,
            platform: "macos",
            bots: null,
            toolsHash: "h1",
            toolsJson: JSON.stringify([SCREEN_CLICK]),
            paused: false,
            nodeVersion: "0.2.1",
            online: true,
            lastSeen: Date.now(),
            screenLease: null,
            createdAt: 1,
            updatedAt: 1,
            update: { remote: null, reason: null, latestVersion: null, available: false, job: null },
          },
        ],
        getMachineInfo: async () => null,
        listUsageMarks: async () => [],
        listBots: async () => [],
        listMachineNotes: async () => [],
        addMachineNote: async () => {
          throw new Error("no");
        },
        callMachine: async () => {
          throw new Error("MUST NOT SEND WHEN HUB UNREACHABLE");
        },
        dispatchMachineCall: async () => {
          throw new Error("no");
        },
        getMachineCallResult: async () => null,
        ackMachineCallResult: async () => {},
        cancelMachineCall: async () => ({ ok: false }),
        setUsageMark: async () => {
          throw new Error("no");
        },
        clearUsageMark: async () => false,
        createAction: async () => null,
        acquireScreenLease: async () => {
          throw new Error("hub unreachable");
        },
      } as unknown as BrokerHub,
    );

    const prepared = await broker.prepareRunInput({
      runId: "r1",
      sessionId: "s1",
      reservedToolNames: [],
      supportsImages: true,
      now: new Date(),
    });
    const clickTool = prepared.extension.tools?.find((t) => t.name === "cua_click");
    expect(clickTool).toBeDefined();
    const res = await clickTool!.execute(
      { x: 1, y: 2 },
      { callId: "c1", taskId: 1, conversationId: "conv1", checkpoint: undefined, now: () => Date.now(), readSignal: async () => undefined } as never,
      {} as never,
    );
    expect("isError" in res && res.isError).toBe(true);
    if ("output" in res && res.output) {
      const text = res.output.map((b) => (b.type === "text" ? b.text : "")).join("\n");
      expect(text).toMatch(/Could not reach the Hub/i);
      expect(text).toMatch(/Nothing was sent/i);
    }
  });

  it("broadcasts screen.lease app event on the existing /api/events WebSocket", async () => {
    const hub = hubStub(`sl-ws-${crypto.randomUUID()}`);
    await seedBotAndSession(hub, "b1", "Pip", "s1", "One");
    const { client } = await seedOnlineMachine(hub, "m_ws", "studio");

    const appRes = await hub.fetch("https://hub.example.test/api/events", {
      headers: { Upgrade: "websocket", "x-tinybot-device-id": "dev_1" },
    });
    expect(appRes.status).toBe(101);
    const appWs = appRes.webSocket!;
    appWs.accept();
    const events: ApiAppEvent[] = [];
    appWs.addEventListener("message", (event) => {
      try {
        events.push(JSON.parse(String(event.data)) as ApiAppEvent);
      } catch {
        // ignore
      }
    });

    appWs.send(JSON.stringify({ type: "sync", cursors: {} }));
    await new Promise((resolve) => setTimeout(resolve, 40));

    await hub.acquireScreenLease({ machineId: "m_ws", botId: "b1", sessionId: "s1", runId: "r1", toolName: "click" });
    await hub.releaseScreenForRun({ botId: "b1", sessionId: "s1", runId: "r1", ended: true });
    await new Promise((resolve) => setTimeout(resolve, 40));

    const leaseEvents = events.filter((e) => e.type === "screen.lease");
    expect(leaseEvents.length).toBeGreaterThanOrEqual(2);
    expect(leaseEvents[0]?.type === "screen.lease" && leaseEvents[0].holder?.botName).toBe("Pip");
    const lastLease = leaseEvents[leaseEvents.length - 1];
    expect(lastLease?.type === "screen.lease" && lastLease.holder).toBeNull();
    appWs.close();
    client.close();
  });
});

function makeMinimalBrokerDeps(overrides: Partial<ToolDeps> = {}): ToolDeps {
  return {
    now: () => new Date(),
    currentRun: () => ({ id: "r1", sessionId: "s1", paused: false, timeZone: "UTC", origin: "chat" }),
    currentRunById: () => ({ id: "r1", sessionId: "s1", paused: false, timeZone: "UTC", origin: "chat" }),
    isPaused: () => false,
    shouldHoldTool: () => false,
    verifyRunToken: async () => true,
    parkTool: () => {},
    clearParkedTool: () => {},
    recordAsyncJob: () => {},
    clearAsyncJob: () => {},
    listAsyncJobs: () => [],
    checkCeiling: async () => null,
    recordToolCall: () => {},
    saveMemory: async () => ({ ok: true, text: "" }),
    forgetMemory: async () => ({ ok: true, text: "" }),
    proposeSoul: async () => ({ ok: true, text: "" }),
    requestSecret: async () => ({ ok: true, text: "" }),
    registerRunImage: () => ({ ok: false, error: "no" }),
    getRunImage: () => null,
    registerRunArtifact: () => ({ ok: false, error: "no" }),
    getRunArtifact: () => null,
    showImage: async () => ({ ok: false, text: "no" }),
    createRoutineFromTool: async () => ({ ok: false, text: "no" }),
    listRoutinesFromTool: async () => ({ ok: false, text: "no" }),
    updateRoutineFromTool: async () => ({ ok: false, text: "no" }),
    deleteRoutineFromTool: async () => ({ ok: false, text: "no" }),
    ...overrides,
  } as unknown as ToolDeps;
}

function makeBrokerHub(
  tools: readonly ToolDescriptor[] = [SCREEN_CLICK],
  overrides: Partial<BrokerHub> = {},
): BrokerHub {
  const now = Date.now();
  const hasScreen = tools.some((t) => t.kind === "screen");
  const hasFsRead = tools.some((t) => t.kind === "fs" && t.readonly);
  return {
    listMachinesForBot: async () => [
      {
        id: "m1",
        name: "studio",
        platform: "macos",
        paused: false,
        lastSeen: now,
        state: "active",
        bots: null,
        toolsHash: "h1",
        nodeVersion: "0.2.1",
        pairingId: null,
        createdAt: 1,
        updatedAt: 1,
        capabilities: {
          screen: hasScreen,
          fsRead: hasFsRead,
          fsWrite: false,
          run: false,
          agentCodex: false,
          agentClaude: false,
          agentAntigravity: false,
          agentOpencode: false,
          agentPi: false,
        },
      },
    ],
    listMachineInfo: async () => [
      {
        id: "m1",
        name: "studio",
        state: "active",
        pairingId: null,
        platform: "macos",
        bots: null,
        toolsHash: "h1",
        toolsJson: JSON.stringify(tools),
        paused: false,
        nodeVersion: "0.2.1",
        online: true,
        lastSeen: now,
        screenLease: null,
        createdAt: 1,
        updatedAt: 1,
        update: { remote: null, reason: null, latestVersion: null, available: false, job: null },
      },
    ],
    getMachineInfo: async () => null,
    listUsageMarks: async () => [],
    listBots: async () => [],
    listMachineNotes: async () => [],
    addMachineNote: async () => { throw new Error("no"); },
    callMachine: async () => { throw new Error("must not send"); },
    dispatchMachineCall: async () => { throw new Error("no"); },
    getMachineCallResult: async () => null,
    ackMachineCallResult: async () => {},
    cancelMachineCall: async () => ({ ok: false }),
    setUsageMark: async () => { throw new Error("no"); },
    clearUsageMark: async () => false,
    createAction: async () => null,
    ...overrides,
  } as unknown as BrokerHub;
}

describe("Screen lock review fixes and stress test", () => {
  it("survives Hub and BotDO restart while holding and waiting, bounds outbox keeping granted over holder_changed, and backs off wakeup retries", async () => {
    const hub = hubStub(`sl-restart-${crypto.randomUUID()}`);
    await seedBotAndSession(hub, "b1", "Pip", "s1", "One");
    await seedBotAndSession(hub, "b2", "Sunny", "s2", "Two");
    const { client } = await seedOnlineMachine(hub, "m_rst", "studio");

    const t0 = 1_700_000_000_000;
    await hub.setTestNow(t0);
    await hub.acquireScreenLease({ machineId: "m_rst", botId: "b1", sessionId: "s1", runId: "r1", toolName: "click" });
    await hub.acquireScreenLease({ machineId: "m_rst", botId: "b2", sessionId: "s2", runId: "r2", toolName: "click" });

    // Re-open ScreenLeaseStore on the same SQLite storage (Hub DO restart).
    await runInDurableObject(hub, (_instance, state) => {
      const tx = <T>(fn: () => T) => state.storage.transactionSync(fn);
      initializeSchema(state.storage.sql, { transactionSync: tx });
      let now = t0 + 1_000;
      const restarted = new ScreenLeaseStore(state.storage.sql, {
        transactionSync: tx,
        now: () => now,
      });
      expect(restarted.getLease("m_rst")?.runId).toBe("r1");
      expect(restarted.getWaitStatus("m_rst", { botId: "b2", sessionId: "s2", runId: "r2" }).status).toBe("waiting");

      // Release r1 -> creates exactly one granted wakeup for r2.
      restarted.releaseForRun({ botId: "b1", sessionId: "s1", runId: "r1", ended: true });
      const granted = restarted.listWakeups(10).find((w) => w.kind === "granted" && w.runId === "r2");
      expect(granted).toBeDefined();

      // Finding 18: failed wakeups back off exponentially up to 5 minutes.
      const expectedDelays = [2_000, 5_000, 15_000, 60_000, 300_000, 300_000];
      for (const expectedDelay of expectedDelays) {
        restarted.recordWakeupFailure(granted!.id);
        const row = state.storage.sql
          .exec<{ next_attempt_at: number }>(
            "SELECT next_attempt_at FROM screen_lease_wakeups WHERE id = ?",
            granted!.id,
          )
          .toArray()[0]!;
        expect(row.next_attempt_at).toBe(now + expectedDelay);
        expect(restarted.listDueWakeups(10).some((w) => w.id === granted!.id)).toBe(false);
        now = row.next_attempt_at;
        expect(restarted.listDueWakeups(10).some((w) => w.id === granted!.id)).toBe(true);
      }

      // Finding 8: flooding with >SCREEN_LEASE_MAX_WAKEUPS holder_changed rows
      // must evict holder_changed first and NEVER evict the granted wakeup.
      for (let i = 0; i < SCREEN_LEASE_MAX_WAKEUPS + 20; i += 1) {
        now += 1;
        restarted.acquire({ machineId: `mf_${i}`, botId: "b1", sessionId: "s1", runId: `rfa_${i}`, toolName: "click" });
        restarted.acquire({ machineId: `mf_${i}`, botId: "b1", sessionId: "s1", runId: `rfb_${i}`, toolName: "click" });
        restarted.acquire({ machineId: `mf_${i}`, botId: "b1", sessionId: "s1", runId: `rfc_${i}`, toolName: "click" });
        restarted.releaseForRun({ botId: "b1", sessionId: "s1", runId: `rfa_${i}`, ended: true });
        const tempGrant = restarted
          .listWakeups(1000)
          .find((w) => w.machineId === `mf_${i}` && w.kind === "granted");
        if (tempGrant) restarted.deleteWakeup(tempGrant.id);
      }
      const remaining = restarted.listWakeups(SCREEN_LEASE_MAX_WAKEUPS + 50);
      expect(remaining.length).toBeLessThanOrEqual(SCREEN_LEASE_MAX_WAKEUPS);
      expect(remaining.some((w) => w.id === granted!.id && w.kind === "granted")).toBe(true);

      // Ending r2 drops its wakeups cleanly.
      restarted.releaseForRun({ botId: "b2", sessionId: "s2", runId: "r2", ended: true });
      expect(restarted.listWakeups(1000).filter((w) => w.runId === "r2")).toHaveLength(0);
    });

    // Real BotDO state survives restart while waiting (wait row stays in SQLite
    // and listWork still reports waiting after reopening the BotDO).
    const bot = botStub(`b_bot_rst_${crypto.randomUUID()}`);
    await runInDurableObject(bot, async (instance, state) => {
      const now = Date.now();
      state.storage.sql.exec(
        "INSERT OR REPLACE INTO bot_sessions (hub_id, pi_id, title, created_at, last_used_at) VALUES (?, ?, ?, ?, ?)",
        "s_br",
        "pi_br",
        "Restart chat",
        now,
        now,
      );
      state.storage.sql.exec(
        `INSERT OR REPLACE INTO bot_runs
          (id, bot_id, session_id, session_title, operation_id, status, paused, started_at, updated_at,
           connection_id, connection_kind, model_id, active_ms, clock_started_at)
         VALUES (?, ?, ?, ?, ?, 'running', 0, ?, ?, 'c', 'ai_gateway', 'm', 2500, NULL)`,
        "r_br",
        "b_bot_rst",
        "s_br",
        "Restart chat",
        "op_br",
        now - 5_000,
        now,
      );
      state.storage.sql.exec(
        `INSERT INTO bot_screen_waits
          (run_id, machine_id, machine_name, call_id, task_id,
           holder_bot_id, holder_bot_name, holder_session_id, holder_session_title,
           expires_at, created_at)
         VALUES ('r_br', 'm_rst', 'studio', 'c_br', 1, 'b1', 'Pip', 's1', 'One', ?, ?)`,
        now + 600_000,
        now,
      );
      const work = await instance.listWork("b_bot_rst");
      expect(work.active[0]?.state).toBe("waiting");
      expect(work.active[0]?.waitingOn).toMatchObject({ kind: "screen", holderBotName: "Pip" });
      expect(work.active[0]?.activeMs).toBe(2500);
      expect(work.active[0]?.clockStartedAt).toBeNull();
    });

    await hub.setTestNow(null);
    client.close();
  });

  it("releases a lease on stopping/late granted wakeups, retries when Hub release throws, and cleans up stale leases", async () => {
    const hub = hubStub("hub");
    await seedBotAndSession(hub, "b_stop_race", "Pip", "s_stop_race", "Stop race");
    const { client } = await seedOnlineMachine(hub, "m_sr", "studio");

    const bot = botStub("b_stop_race");
    await runInDurableObject(bot, (_instance, state) => {
      const now = Date.now();
      state.storage.sql.exec(
        "INSERT OR REPLACE INTO bot_sessions (hub_id, pi_id, title, created_at, last_used_at) VALUES (?, ?, ?, ?, ?)",
        "s_stop_race",
        "pi_sr",
        "Stop race",
        now,
        now,
      );
      state.storage.sql.exec(
        `INSERT OR REPLACE INTO bot_runs
          (id, bot_id, session_id, session_title, operation_id, status, paused, started_at, updated_at,
           connection_id, connection_kind, model_id, active_ms, clock_started_at)
         VALUES (?, ?, ?, ?, ?, 'stopping', 0, ?, ?, 'c', 'ai_gateway', 'm', 1000, NULL)`,
        "r_sr",
        "b_stop_race",
        "s_stop_race",
        "Stop race",
        "op_sr",
        now,
        now,
      );
      // Running run with NO bot_screen_waits row (Finding 6 & A).
      state.storage.sql.exec(
        `INSERT OR REPLACE INTO bot_runs
          (id, bot_id, session_id, session_title, operation_id, status, paused, started_at, updated_at,
           connection_id, connection_kind, model_id, active_ms, clock_started_at)
         VALUES (?, ?, ?, ?, ?, 'running', 0, ?, ?, 'c', 'ai_gateway', 'm', 0, ?)`,
        "r_late",
        "b_stop_race",
        "s_stop_race",
        "Stop race",
        "op_late",
        now,
        now,
        now,
      );
    });

    const grantedStop = await hub.acquireScreenLease({
      machineId: "m_sr",
      botId: "b_stop_race",
      sessionId: "s_stop_race",
      runId: "r_sr",
      toolName: "click",
    });
    expect(grantedStop.status).toBe("granted");

    // Grant wakeup arrives while run is stopping -> BotDO MUST release immediately!
    const ackStop = await bot.onScreenLeaseWake({
      id: "w1",
      machineId: "m_sr",
      botId: "b_stop_race",
      sessionId: "s_stop_race",
      runId: "r_sr",
      kind: "granted",
      fence: grantedStop.status === "granted" ? grantedStop.fence : 1,
      needsLook: false,
      reason: null,
      holder: null,
      createdAt: Date.now(),
    });
    expect(ackStop.delivered).toBe(true);
    expect(await hub.getScreenLease("m_sr")).toBeNull();

    // Finding 6 & A: late granted wakeup for a RUNNING run with no wait row
    // releases ONLY that fence and does NOT clobber a newer fence.
    const gLate = await hub.acquireScreenLease({
      machineId: "m_sr",
      botId: "b_stop_race",
      sessionId: "s_stop_race",
      runId: "r_late",
      toolName: "click",
    });
    expect(gLate.status).toBe("granted");
    const lateFence = gLate.status === "granted" ? gLate.fence : 0;

    // Stale fence wakeup does NOT release current newer lease.
    const ackStale = await bot.onScreenLeaseWake({
      id: "w_stale",
      machineId: "m_sr",
      botId: "b_stop_race",
      sessionId: "s_stop_race",
      runId: "r_late",
      kind: "granted",
      fence: Math.max(0, lateFence - 1),
      needsLook: false,
      reason: null,
      holder: null,
      createdAt: Date.now(),
    });
    expect(ackStale.delivered).toBe(true);
    expect((await hub.getScreenLease("m_sr"))?.runId).toBe("r_late");

    // Exact matching fence wakeup DOES release the stranded lease.
    const ackLate = await bot.onScreenLeaseWake({
      id: "w_late",
      machineId: "m_sr",
      botId: "b_stop_race",
      sessionId: "s_stop_race",
      runId: "r_late",
      kind: "granted",
      fence: lateFence,
      needsLook: false,
      reason: null,
      holder: null,
      createdAt: Date.now(),
    });
    expect(ackLate.delivered).toBe(true);
    expect(await hub.getScreenLease("m_sr")).toBeNull();

    // Finding 13: when Hub releaseScreenIfMatch throws, onScreenLeaseWake
    // returns { delivered: false } so the Hub keeps and retries the wakeup.
    await runInDurableObject(bot, async (instance) => {
      const inst = instance as unknown as { env: { HUB: typeof env.HUB } };
      const origHub = inst.env.HUB;
      inst.env = {
        ...inst.env,
        HUB: {
          idFromName: (name: string) => origHub.idFromName(name),
          get: () => ({
            releaseScreenIfMatch: async () => {
              throw new Error("hub temporarily down");
            },
            releaseScreenForRun: async () => {
              throw new Error("hub temporarily down");
            },
          }),
        } as unknown as typeof env.HUB,
      };
      try {
        const failedAck = await instance.onScreenLeaseWake({
          id: "w_retry",
          machineId: "m_sr",
          botId: "b_stop_race",
          sessionId: "s_stop_race",
          runId: "r_sr",
          kind: "granted",
          fence: 99,
          needsLook: false,
          reason: null,
          holder: null,
          createdAt: Date.now(),
        });
        expect(failedAck.delivered).toBe(false);

        const failedLateAck = await instance.onScreenLeaseWake({
          id: "w_retry_late",
          machineId: "m_sr",
          botId: "b_stop_race",
          sessionId: "s_stop_race",
          runId: "r_late",
          kind: "granted",
          fence: 99,
          needsLook: false,
          reason: null,
          holder: null,
          createdAt: Date.now(),
        });
        expect(failedLateAck.delivered).toBe(false);
      } finally {
        inst.env = { ...inst.env, HUB: origHub };
      }
    });

    // Duplicate/late wakeup for a run with no waits does nothing.
    const dup = await bot.onScreenLeaseWake({
      id: "w2",
      machineId: "m_sr",
      botId: "b_stop_race",
      sessionId: "s_stop_race",
      runId: "r_unknown",
      kind: "holder_changed",
      fence: null,
      needsLook: false,
      reason: null,
      holder: null,
      createdAt: Date.now(),
    });
    expect(dup.delivered).toBe(true);
    expect(dup.gone).toBe(true);

    // Stale lease held by a run that no longer exists is cleaned up at startup!
    await hub.acquireScreenLease({
      machineId: "m_sr",
      botId: "b_stop_race",
      sessionId: "s_stop_race",
      runId: "r_ghost",
      toolName: "click",
    });
    expect((await hub.getScreenLease("m_sr"))?.runId).toBe("r_ghost");
    await hub.clearStaleScreenLeases("b_stop_race", ["r_sr"]);
    expect(await hub.getScreenLease("m_sr")).toBeNull();

    await hub.revokeMachine("m_sr");
    client.close();
  });

  it("Finding 9, B & C: keeps clock running during parallel fs_read + waiting screen call, resumes on clear, and skips work events on no-op clear", async () => {
    const botId = `b_par_clk_${crypto.randomUUID()}`;
    const hub = hubStub("hub");
    await seedBotAndSession(hub, botId, "Pip", "s_pc", "Clock chat");
    const bot = botStub(botId);

    await runInDurableObject(bot, async (instance, state) => {
      const t0 = 1_700_000_000_000;
      const origNow = Date.now;
      Date.now = () => t0;
      try {
        await instance.ensureSession(botId, "s_pc", "Clock chat");
        state.storage.sql.exec(
          `INSERT OR REPLACE INTO bot_runs
            (id, bot_id, session_id, session_title, operation_id, status, paused, started_at, updated_at,
             connection_id, connection_kind, model_id, active_ms, clock_started_at)
           VALUES ('r_pc', ?, 's_pc', 'Clock chat', 'op_pc', 'running', 0, ?, ?, 'c', 'ai_gateway', 'm', 0, ?)`,
          botId,
          t0,
          t0,
          t0,
        );
        const initialEvents = (await instance.listEvents(botId, 0)).filter(
          (e) => e.type === "work.changed",
        ).length;

        // Wire a real broker inside the BotDO via the real tool callbacks!
        const broker = new MachineBroker(
          botId,
          makeMinimalBrokerDeps({
            now: () => new Date(Date.now()),
            currentRun: () => ({ id: "r_pc", sessionId: "s_pc", paused: false, timeZone: "UTC", origin: "chat" }),
            currentRunById: () => ({ id: "r_pc", sessionId: "s_pc", paused: false, timeZone: "UTC", origin: "chat" }),
            recordToolCall: (call) => {
              state.storage.sql.exec(
                "INSERT INTO bot_tool_calls (run_id, call_id, tool_name, status, target, created_at) VALUES (?, ?, ?, ?, ?, ?)",
                call.runId,
                call.callId,
                call.toolName,
                call.status,
                call.machineName ?? "computer",
                Date.now(),
              );
              if (call.status !== "started") {
                // Simulate BotDO.#recordToolCall -> #clearScreenWait (no-op when no wait row!)
                const hasWait =
                  state.storage.sql
                    .exec("SELECT 1 FROM bot_screen_waits WHERE run_id = ? AND call_id = ? LIMIT 1", call.runId, call.callId)
                    .toArray().length > 0;
                expect(hasWait).toBe(false);
              }
            },
          }),
          makeBrokerHub([SCREEN_CLICK, FS_READ], {
            callMachine: async () => ({
              ok: true,
              machineId: "m1",
              callId: "r_pc:c_fs",
              status: "ok",
              ms: 5,
              mcp: { jsonrpc: "2.0", id: "r_pc:c_fs", result: { content: [{ type: "text", text: "data" }] } } as never,
            }),
          }),
        );
        const prepared = await broker.prepareRunInput({
          runId: "r_pc",
          sessionId: "s_pc",
          reservedToolNames: [],
          supportsImages: true,
          now: new Date(t0),
        });
        const fsTool = prepared.extension.tools?.find((t) => t.name === "fs_read")!;
        await fsTool.execute(
          { path: "/tmp/a" },
          { callId: "c_fs_noop", taskId: 1, conversationId: "conv", checkpoint: undefined, now: () => Date.now(), readSignal: async () => undefined } as never,
          {} as never,
        );
        // Adjustment B: finishing a non-waiting fs_read must NOT emit work.changed.
        const eventsAfterFs = (await instance.listEvents(botId, 0)).filter(
          (e) => e.type === "work.changed",
        ).length;
        expect(eventsAfterFs).toBe(initialEvents);

        // Now verify parallel open fs_read + waiting screen call keeps clock running
        // using real pause/resume transitions on the real BotDO.
        state.storage.sql.exec(
          "INSERT INTO bot_tool_calls (run_id, call_id, tool_name, status, target, created_at) VALUES ('r_pc', 'c_fs_open', 'fs_read', 'started', 'studio', ?)",
          t0,
        );
        // Real BotDO.#workItem must show state='running', waitingOn=null while fs_read is open.
        state.storage.sql.exec(
          `INSERT INTO bot_screen_waits
            (run_id, machine_id, machine_name, call_id, task_id,
             holder_bot_id, holder_bot_name, holder_session_id, holder_session_title,
             expires_at, created_at)
           VALUES ('r_pc', 'm1', 'studio', 'c_scr', 1, 'b2', 'Sunny', 's2', 'Two', ?, ?)`,
          t0 + 600_000,
          t0 + 1_000,
        );
        const workParallel = await instance.listWork(botId);
        expect(workParallel.active[0]?.state).toBe("running");
        expect(workParallel.active[0]?.waitingOn).toBeNull();
        expect(workParallel.active[0]?.clockStartedAt).toBe(t0);

        // Pause & resume through real BotDO methods clears screen wait and resumes clock!
        Date.now = () => t0 + 5_000;
        await instance.pause(botId, "s_pc");
        const pausedWork = await instance.listWork(botId);
        expect(pausedWork.active[0]?.state).toBe("paused");
        expect(pausedWork.active[0]?.clockStartedAt).toBeNull();

        Date.now = () => t0 + 25_000;
        await instance.resume(botId, "s_pc");
        const resumedWork = await instance.listWork(botId);
        expect(resumedWork.active[0]?.state).toBe("running");
        expect(resumedWork.active[0]?.waitingOn).toBeNull();
        expect(resumedWork.active[0]?.clockStartedAt).toBe(t0 + 25_000);
        expect(resumedWork.active[0]?.activeMs).toBe(5_000);
      } finally {
        Date.now = origNow;
      }
    });
  });

  it("Finding 5, 15, 16 & real pause/approval park: releaseHeldForRun keeps waits on other computers; timeout & Hub-unreachable return distinct results; pause re-parks on PauseSignal", async () => {
    const hub = hubStub(`sl-park-apr-${crypto.randomUUID()}`);
    await seedBotAndSession(hub, "b1", "Pip", "s1", "One");
    await seedBotAndSession(hub, "b2", "Sunny", "s2", "Two");
    const m1 = await seedOnlineMachine(hub, "m_pa1", "studio");
    const m2 = await seedOnlineMachine(hub, "m_pa2", "laptop");

    const t0 = 1_700_000_000_000;
    await hub.setTestNow(t0);

    // b1 holds m_pa1 and b2 holds m_pa2. b1 also waits on m_pa2 via direct store
    // (simulating parallel calls before an approval parks b1).
    await hub.acquireScreenLease({ machineId: "m_pa1", botId: "b1", sessionId: "s1", runId: "r1", toolName: "click" });
    await hub.acquireScreenLease({ machineId: "m_pa2", botId: "b2", sessionId: "s2", runId: "r2", toolName: "click" });
    await runInDurableObject(hub, (_instance, state) => {
      state.storage.sql.exec(
        `INSERT INTO screen_lease_queue
          (machine_id, bot_id, session_id, run_id, tool_name, enqueued_at, expires_at, seq)
         VALUES ('m_pa2', 'b1', 's1', 'r1', 'click', ?, ?, 1)`,
        t0,
        t0 + 600_000,
      );
    });

    // Finding 5: parking for an approval/secret calls releaseScreenHeldForRun:
    // releases m_pa1 (held) while KEEPING r1's place in line on m_pa2!
    await hub.releaseScreenHeldForRun({ botId: "b1", sessionId: "s1", runId: "r1" });
    expect(await hub.getScreenLease("m_pa1")).toBeNull();
    expect((await hub.getScreenWaitStatus({ machineId: "m_pa2", botId: "b1", sessionId: "s1", runId: "r1" })).status).toBe("waiting");

    // Full pause/stop releaseScreenForRun removes both held lease and queued wait.
    await hub.releaseScreenForRun({ botId: "b1", sessionId: "s1", runId: "r1", ended: false });
    expect((await hub.getScreenWaitStatus({ machineId: "m_pa2", botId: "b1", sessionId: "s1", runId: "r1" })).status).toBe("gone");

    // Finding 15: screen_wait expiry distinguishes Hub unreachable (isError: true)
    // from genuine 10-minute timeout (isError: false, names holder).
    const unreachBroker = new MachineBroker(
      "b_exp",
      makeMinimalBrokerDeps({ clearScreenWait: () => {} }),
      makeBrokerHub([SCREEN_CLICK], {
        getScreenWaitStatus: async () => {
          throw new Error("hub down");
        },
      }),
    );
    const prepUnreach = await unreachBroker.prepareRunInput({
      runId: "r1",
      sessionId: "s1",
      reservedToolNames: [],
      supportsImages: true,
      now: new Date(t0),
    });
    const clickUnreach = prepUnreach.extension.tools?.find((t) => t.name === "cua_click")!;
    const unreachRes = await clickUnreach.execute(
      { x: 1, y: 2 },
      {
        callId: "c_exp_err",
        taskId: 1,
        conversationId: "conv",
        checkpoint: {
          stage: "screen_wait",
          machineId: "m1",
          machineName: "studio",
          holderBotId: "b2",
          holderBotName: "Sunny",
          holderSessionId: "s2",
          holderSessionTitle: "Two",
          expiresAt: t0,
        },
        now: () => t0 + 1,
        wake: { reason: "expired" },
        readSignal: async () => undefined,
      } as never,
      {} as never,
    );
    expect("isError" in unreachRes && unreachRes.isError).toBe(true);
    if ("output" in unreachRes && unreachRes.output) {
      expect(unreachRes.output.map((b) => (b.type === "text" ? b.text : "")).join("\n")).toMatch(
        /Could not reach the Hub/i,
      );
    }

    const timeoutBroker = new MachineBroker(
      "b_exp",
      makeMinimalBrokerDeps({ clearScreenWait: () => {} }),
      makeBrokerHub([SCREEN_CLICK], {
        getScreenWaitStatus: async () => ({ status: "gone" }),
        getMachineInfo: async () => ({
          id: "m1",
          name: "studio",
          state: "active",
          pairingId: null,
          platform: "macos",
          bots: null,
          toolsHash: "h1",
          toolsJson: JSON.stringify([SCREEN_CLICK]),
          paused: false,
          nodeVersion: "0.2.1",
          online: true,
          lastSeen: t0,
          screenLease: null,
          createdAt: 1,
          updatedAt: 1,
          update: { remote: null, reason: null, latestVersion: null, available: false, job: null },
        }),
      }),
    );
    const prepTimeout = await timeoutBroker.prepareRunInput({
      runId: "r1",
      sessionId: "s1",
      reservedToolNames: [],
      supportsImages: true,
      now: new Date(t0),
    });
    const clickTimeout = prepTimeout.extension.tools?.find((t) => t.name === "cua_click")!;
    const timeoutRes = await clickTimeout.execute(
      { x: 1, y: 2 },
      {
        callId: "c_exp_to",
        taskId: 1,
        conversationId: "conv",
        checkpoint: {
          stage: "screen_wait",
          machineId: "m1",
          machineName: "studio",
          holderBotId: "b2",
          holderBotName: "Sunny",
          holderSessionId: "s2",
          holderSessionTitle: "Two",
          expiresAt: t0,
        },
        now: () => t0 + 1,
        wake: { reason: "expired" },
        readSignal: async () => undefined,
      } as never,
      {} as never,
    );
    expect("isError" in timeoutRes && timeoutRes.isError).toBe(false);
    if ("output" in timeoutRes && timeoutRes.output) {
      const text = timeoutRes.output.map((b) => (b.type === "text" ? b.text : "")).join("\n");
      expect(text).toMatch(/10 minutes/i);
      expect(text).toContain("Sunny");
    }

    // Finding 16: granted wakeup arriving while paused releases that exact fence
    // and re-parks on PauseSignal (kind: "sleep") instead of failing.
    let releasedFence: number | null = null;
    const pauseRaceBroker = new MachineBroker(
      "b_pause",
      makeMinimalBrokerDeps({
        currentRun: () => ({ id: "r1", sessionId: "s1", paused: true, timeZone: "UTC", origin: "chat" }),
        isPaused: () => true,
        clearScreenWait: () => {},
      }),
      makeBrokerHub([SCREEN_CLICK], {
        releaseScreenIfMatch: async (input) => {
          releasedFence = input.fence;
        },
      }),
    );
    const prepPause = await pauseRaceBroker.prepareRunInput({
      runId: "r1",
      sessionId: "s1",
      reservedToolNames: [],
      supportsImages: true,
      now: new Date(t0),
    });
    const clickPause = prepPause.extension.tools?.find((t) => t.name === "cua_click")!;
    const pauseRes = await clickPause.execute(
      { x: 1, y: 2 },
      {
        callId: "c_pause_race",
        taskId: 1,
        conversationId: "conv",
        checkpoint: { stage: "screen_wait", machineId: "m1", machineName: "studio" },
        now: () => t0,
        readSignal: async () => ({ kind: "value", value: { kind: "granted", fence: 7, needsLook: false } }),
      } as never,
      {} as never,
    );
    expect(releasedFence).toBe(7);
    expect("kind" in pauseRes && pauseRes.kind).toBe("sleep");

    await hub.setTestNow(null);
    m1.client.close();
    m2.client.close();
  });

  it("Finding 1, 2, 19: Hub-authoritative readonly, missing toolsHash fail-closed, and malformed ok keeps needs_look", async () => {
    const hub = hubStub(`sl-hub-auth-${crypto.randomUUID()}`);
    await seedBotAndSession(hub, "b1", "Pip", "s1", "One");
    await seedBotAndSession(hub, "b2", "Sunny", "s2", "Two");
    const mA = await seedOnlineMachine(hub, "m_ha", "mac-a");
    const mB = await seedOnlineMachine(hub, "m_hb", "mac-b");

    // b1 takes and releases -> b2 gets needsLook=true.
    await hub.acquireScreenLease({ machineId: "m_ha", botId: "b1", sessionId: "s1", runId: "r1", toolName: "click" });
    await hub.releaseScreenForRun({ botId: "b1", sessionId: "s1", runId: "r1", ended: true });
    const g2 = await hub.acquireScreenLease({ machineId: "m_ha", botId: "b2", sessionId: "s2", runId: "r2", toolName: "click" });
    if (g2.status !== "granted") throw new Error("expected grant");
    expect(g2.needsLook).toBe(true);

    // Finding 1: spoofed readonly: true on mutating click is ignored (TS type drops it too).
    const spoofed = await hub.callMachine({
      machineId: "m_ha",
      botId: "b2",
      origin: "chat",
      callId: "spoof_click",
      tool: "click",
      arguments: { x: 1, y: 2 },
      screenLease: { sessionId: "s2", runId: "r2", fence: g2.fence, readonly: true } as never,
    });
    expect(spoofed.ok).toBe(false);
    if (!spoofed.ok) expect(spoofed.code).toBe("screen_needs_look");

    // Failed read-only screenshot (isError: true) keeps needs_look=1.
    const shotFail = hub.callMachine({
      machineId: "m_ha",
      botId: "b2",
      origin: "chat",
      callId: "shot_fail",
      tool: "screenshot",
      arguments: {},
      screenLease: { sessionId: "s2", runId: "r2", fence: g2.fence },
    });
    let f = await mA.client.nextFrame();
    while (f.t === "hub_features") f = await mA.client.nextFrame();
    mA.client.send({
      t: "result",
      m: "m_ha",
      id: "shot_fail",
      status: "ok",
      ms: 5,
      mcp: { jsonrpc: "2.0", id: "shot_fail", result: { isError: true, content: [{ type: "text", text: "denied" }] } },
    } satisfies ResultFrame);
    await shotFail;
    const afterFail = await hub.acquireScreenLease({ machineId: "m_ha", botId: "b2", sessionId: "s2", runId: "r2", toolName: "click" });
    expect(afterFail.status === "granted" && afterFail.needsLook).toBe(true);

    // Read-only look on another computer keeps needs_look=1 on m_ha.
    const gB = await hub.acquireScreenLease({ machineId: "m_hb", botId: "b2", sessionId: "s2", runId: "r2", toolName: "screenshot" });
    if (gB.status !== "granted") throw new Error("expected grant");
    const shotB = hub.callMachine({
      machineId: "m_hb",
      botId: "b2",
      origin: "chat",
      callId: "shot_b",
      tool: "screenshot",
      arguments: {},
      screenLease: { sessionId: "s2", runId: "r2", fence: gB.fence },
    });
    let fb = await mB.client.nextFrame();
    while (fb.t === "hub_features") fb = await mB.client.nextFrame();
    mB.client.send({
      t: "result",
      m: "m_hb",
      id: "shot_b",
      status: "ok",
      ms: 5,
      mcp: { jsonrpc: "2.0", id: "shot_b", result: { content: [{ type: "text", text: "ok" }] } },
    } satisfies ResultFrame);
    await shotB;
    const stillNeeds = await hub.acquireScreenLease({ machineId: "m_ha", botId: "b2", sessionId: "s2", runId: "r2", toolName: "click" });
    expect(stillNeeds.status === "granted" && stillNeeds.needsLook).toBe(true);

    // Finding 19: status="ok" with missing mcp payload keeps needs_look=1.
    const shotEmpty = hub.callMachine({
      machineId: "m_ha",
      botId: "b2",
      origin: "chat",
      callId: "shot_empty",
      tool: "screenshot",
      arguments: {},
      screenLease: { sessionId: "s2", runId: "r2", fence: g2.fence },
    });
    const fe = await mA.client.nextFrame();
    expect(fe.t).toBe("call");
    mA.client.send({ t: "result", m: "m_ha", id: "shot_empty", status: "ok", ms: 5 } satisfies ResultFrame);
    await shotEmpty;
    const afterEmpty = await hub.acquireScreenLease({ machineId: "m_ha", botId: "b2", sessionId: "s2", runId: "r2", toolName: "click" });
    expect(afterEmpty.status === "granted" && afterEmpty.needsLook).toBe(true);

    // Finding 2: missing toolsHash refuses unleased unknown call while b2 holds the screen.
    await runInDurableObject(hub, (_instance, state) => {
      state.storage.sql.exec("UPDATE machines SET tools_hash = NULL WHERE id = 'm_ha'");
    });
    const noHash = await hub.callMachine({
      machineId: "m_ha",
      botId: "b1",
      origin: "chat",
      callId: "nohash_click",
      tool: "click",
      arguments: { x: 1, y: 2 },
    });
    expect(noHash.ok).toBe(false);
    if (!noHash.ok) expect(noHash.code).toBe("screen_lease_lost");

    mA.client.close();
    mB.client.close();
  });

  it("Finding 3, 4, 12, 14: deleteBot keeps inflight, v25->v26 seeds fence=0 guard & promotes on expiry, offline grace defers promotion, queue keys by session", async () => {
    const hub = hubStub(`sl-guards-${crypto.randomUUID()}`);
    await seedBotAndSession(hub, "b1", "Pip", "s1", "One");
    await seedBotAndSession(hub, "b2", "Sunny", "s2", "Two");
    const mDel = await seedOnlineMachine(hub, "m_del", "studio-del");
    const mUpg = await seedOnlineMachine(hub, "m_upg", "studio-upg");
    const mOff = await seedOnlineMachine(hub, "m_off", "studio-off");

    // Finding 3: deleting b1 mid-call keeps screen_lease_inflight and blocks b2 until result.
    const g1 = await hub.acquireScreenLease({ machineId: "m_del", botId: "b1", sessionId: "s1", runId: "r1", toolName: "click" });
    if (g1.status !== "granted") throw new Error("expected grant");
    await hub.acquireScreenLease({ machineId: "m_del", botId: "b2", sessionId: "s2", runId: "r2", toolName: "click" });
    const inf = hub.callMachine({
      machineId: "m_del",
      botId: "b1",
      origin: "chat",
      callId: "del_inf_1",
      tool: "click",
      arguments: { x: 1, y: 1 },
      deadlineMs: 30_000,
      screenLease: { sessionId: "s1", runId: "r1", fence: g1.fence },
    });
    let df = await mDel.client.nextFrame();
    while (df.t === "hub_features") df = await mDel.client.nextFrame();
    await hub.deleteBot("b1");
    expect((await hub.getScreenLease("m_del"))?.runId).toBe("r1");
    await runInDurableObject(hub, (_instance, state) => {
      const c = state.storage.sql
        .exec<{ c: number }>("SELECT COUNT(*) AS c FROM screen_lease_inflight WHERE machine_id = 'm_del'")
        .toArray()[0]?.c;
      expect(c).toBe(1);
    });
    mDel.client.send({
      t: "result",
      m: "m_del",
      id: "del_inf_1",
      status: "ok",
      ms: 5,
      mcp: { jsonrpc: "2.0", id: "del_inf_1", result: { content: [{ type: "text", text: "ok" }] } },
    } satisfies ResultFrame);
    await inf;
    expect((await hub.getScreenLease("m_del"))?.runId).toBe("r2");

    // Finding 4: Hub v25 -> v26 upgrade seeds fence=0 inflight guard for dispatching
    // screen calls; unleased inflight blocks b2 and promotes b2 on expiry with no lease row.
    await runInDurableObject(hub, (_instance, state) => {
      const sql = state.storage.sql;
      const now = 1_700_000_000_000;
      sql.exec(
        `INSERT INTO machine_calls
          (call_id, machine_id, connection_id, bot_id, origin, tool_name, status, async, result_json, deadline_at, created_at, updated_at)
         VALUES ('pre_upg_call', 'm_upg', 'conn_old', 'b2', 'chat', 'click', 'dispatching', 0, NULL, ?, ?, ?)`,
        now + 10_000,
        now,
        now,
      );
      sql.exec("DROP TABLE IF EXISTS screen_lease_wakeups");
      sql.exec("DROP TABLE IF EXISTS screen_lease_inflight");
      sql.exec("DROP TABLE IF EXISTS screen_lease_queue");
      sql.exec("DROP TABLE IF EXISTS screen_leases");
      sql.exec("DROP TABLE IF EXISTS screen_lease_fences");
      sql.exec("DELETE FROM schema_migrations WHERE version = 26");
      const applied = initializeSchema(sql, { transactionSync: (fn) => state.storage.transactionSync(fn) });
      expect(applied.appliedVersions).toEqual([26]);
      const inflight = sql.exec<{ fence: number }>("SELECT fence FROM screen_lease_inflight WHERE call_id = 'pre_upg_call'").toArray();
      expect(inflight).toEqual([{ fence: 0 }]);

      const store = new ScreenLeaseStore(sql, {
        transactionSync: (fn) => state.storage.transactionSync(fn),
        now: () => now + 1_000,
      });
      const queued = store.acquire({ machineId: "m_upg", botId: "b2", sessionId: "s2", runId: "r_upg", toolName: "click" });
      expect(queued.status).toBe("waiting");
      expect(store.getLease("m_upg")).toBeNull();

      // When pre-upgrade inflight deadline passes, line promotes even with no lease row!
      const storeExp = new ScreenLeaseStore(sql, {
        transactionSync: (fn) => state.storage.transactionSync(fn),
        now: () => now + 10_000,
      });
      storeExp.processExpiries();
      expect(storeExp.getLease("m_upg")?.runId).toBe("r_upg");
    });

    // Finding 12: releasing during 30s offline grace does NOT promote onto offline machine;
    // reconnect promotes, or expiry clears with an offline wakeup.
    const t0 = 1_700_000_000_000;
    await hub.setTestNow(t0);
    await hub.acquireScreenLease({ machineId: "m_off", botId: "b2", sessionId: "s2", runId: "r_off1", toolName: "click" });
    await hub.acquireScreenLease({ machineId: "m_off", botId: "b2", sessionId: "s2", runId: "r_off2", toolName: "click" });
    mOff.client.close();
    await new Promise((resolve) => setTimeout(resolve, 40));
    await hub.setTestNow(t0 + 10_000);
    await hub.releaseScreenForRun({ botId: "b2", sessionId: "s2", runId: "r_off1", ended: true });
    expect(await hub.getScreenLease("m_off")).toBeNull();
    // Reconnect within grace -> promotes r_off2!
    const mOff2 = await connectNode(hub, "m_off", mOff.identity.privateKey);
    expect((await hub.getScreenLease("m_off"))?.runId).toBe("r_off2");
    // Disconnect again with a waiter -> release -> stay offline past 30s -> offline wakeup!
    await hub.acquireScreenLease({ machineId: "m_off", botId: "b2", sessionId: "s2", runId: "r_off3", toolName: "click" });
    mOff2.close();
    await new Promise((resolve) => setTimeout(resolve, 40));
    await hub.setTestNow(t0 + 15_000);
    await hub.releaseScreenForRun({ botId: "b2", sessionId: "s2", runId: "r_off2", ended: true });
    expect(await hub.getScreenLease("m_off")).toBeNull();
    await hub.setTestNow(t0 + 46_000);
    await runInDurableObject(hub, (_instance, state) => {
      const store = new ScreenLeaseStore(state.storage.sql, {
        transactionSync: (fn) => state.storage.transactionSync(fn),
        now: () => t0 + 46_000,
      });
      store.processExpiries();
      const wakeups = store.listWakeups(100).filter((w) => w.machineId === "m_off" && w.runId === "r_off3");
      expect(wakeups.some((w) => w.kind === "offline")).toBe(true);
    });

    // Finding 14: UNIQUE(machine_id, bot_id, session_id, run_id) allows same runId across sessions.
    await runInDurableObject(hub, (_instance, state) => {
      const store = new ScreenLeaseStore(state.storage.sql, {
        transactionSync: (fn) => state.storage.transactionSync(fn),
        now: () => t0,
      });
      store.acquire({ machineId: "m_rk", botId: "b2", sessionId: "s1", runId: "r_same", toolName: "click" });
      store.acquire({ machineId: "m_rk", botId: "b2", sessionId: "s2", runId: "r_same", toolName: "click" });
      store.acquire({ machineId: "m_rk", botId: "b2", sessionId: "s3", runId: "r_same", toolName: "click" });
      const rows = state.storage.sql
        .exec<{ session_id: string }>(
          "SELECT session_id FROM screen_lease_queue WHERE machine_id = 'm_rk' ORDER BY seq ASC",
        )
        .toArray();
      expect(rows.map((r) => r.session_id)).toEqual(["s2", "s3"]);
    });

    await hub.setTestNow(null);
    mDel.client.close();
    mUpg.client.close();
  });

  it("Finding 7, 10, 11, 17 & Adjustment A: clears wait on cua_act early exit, releases on early exit after acquire, endRun with sessionId, skips getMachineInfo, and catches gap grant", async () => {
    // Finding 7: cua_act waking from screen_wait with invalid action clears wait & releases fence.
    let clearedCallId: string | null = null;
    let releasedFence7: number | null = null;
    const manyScreenTools: ToolDescriptor[] = Array.from({ length: 20 }, (_, i) => ({
      kind: "screen" as const,
      readonly: false,
      def: {
        name: `screen_op_${i}`,
        description: `Screen op ${i}`,
        inputSchema: { type: "object", properties: {}, additionalProperties: false },
      },
    }));
    const broker7 = new MachineBroker(
      "b7",
      makeMinimalBrokerDeps({
        clearScreenWait: (_r, c) => {
          clearedCallId = c ?? null;
        },
      }),
      makeBrokerHub(manyScreenTools, {
        releaseScreenIfMatch: async (input) => {
          releasedFence7 = input.fence;
        },
      }),
    );
    const prep7 = await broker7.prepareRunInput({
      runId: "r1",
      sessionId: "s1",
      reservedToolNames: [],
      supportsImages: true,
      now: new Date(),
    });
    const cuaAct = prep7.extension.tools?.find((t) => t.name === "cua_act")!;
    const res7 = await cuaAct.execute(
      { action: "removed_action", args: {} },
      {
        callId: "c_act_gone",
        taskId: 1,
        conversationId: "conv",
        checkpoint: { stage: "screen_wait", machineId: "m1", machineName: "studio" },
        now: () => Date.now(),
        readSignal: async () => ({ kind: "value", value: { kind: "granted", fence: 5, needsLook: false } }),
      } as never,
      {} as never,
    );
    expect("isError" in res7 && res7.isError).toBe(true);
    expect(clearedCallId).toBe("c_act_gone");
    expect(releasedFence7).toBe(5);

    // Finding 10: early abort after acquireScreenLease releases heldScreenFence.
    let releasedFence10: number | null = null;
    const broker10 = new MachineBroker(
      "b10",
      makeMinimalBrokerDeps(),
      makeBrokerHub([SCREEN_CLICK], {
        acquireScreenLease: async () => {
          void broker10.cancelRun("r1");
          return {
            status: "granted",
            fence: 11,
            needsLook: false,
            idleExpiresAt: Date.now() + 60_000,
            holder: { botId: "b10", botName: "Pip", sessionId: "s1", sessionTitle: "One", runId: "r1", acquiredAt: Date.now(), idleExpiresAt: Date.now() + 60_000 },
            changedMachines: [],
          };
        },
        releaseScreenIfMatch: async (input) => {
          releasedFence10 = input.fence;
        },
      }),
    );
    const prep10 = await broker10.prepareRunInput({
      runId: "r1",
      sessionId: "s1",
      reservedToolNames: [],
      supportsImages: true,
      now: new Date(),
    });
    const click10 = prep10.extension.tools?.find((t) => t.name === "cua_click")!;
    await click10.execute(
      { x: 1, y: 2 },
      { callId: "c10", taskId: 1, conversationId: "conv", checkpoint: undefined, now: () => Date.now(), readSignal: async () => undefined } as never,
      {} as never,
    );
    expect(releasedFence10).toBe(11);

    // Finding 11: broker.endRun(runId, sessionId) releases even when caches are evicted.
    let endRunReleased: { runId: string; sessionId: string } | null = null;
    const broker11 = new MachineBroker(
      "b11",
      makeMinimalBrokerDeps({ currentRunById: () => null }),
      makeBrokerHub([SCREEN_CLICK], {
        releaseScreenForRun: async (input) => {
          endRunReleased = { runId: input.runId, sessionId: input.sessionId };
        },
      }),
    );
    await broker11.endRun("r_evicted", "s_evicted");
    expect(endRunReleased).toEqual({ runId: "r_evicted", sessionId: "s_evicted" });

    // Finding 17: single-bot screen call skips redundant getMachineInfo.
    const rpcOrder: string[] = [];
    const broker17 = new MachineBroker(
      "b17",
      makeMinimalBrokerDeps(),
      makeBrokerHub([SCREEN_CLICK], {
        acquireScreenLease: async () => {
          rpcOrder.push("acquireScreenLease");
          return {
            status: "granted",
            fence: 1,
            needsLook: false,
            idleExpiresAt: Date.now() + 60_000,
            holder: { botId: "b17", botName: "Pip", sessionId: "s1", sessionTitle: "One", runId: "r1", acquiredAt: Date.now(), idleExpiresAt: Date.now() + 60_000 },
            changedMachines: [],
          };
        },
        getMachineInfo: async () => {
          rpcOrder.push("getMachineInfo");
          return null;
        },
        callMachine: async () => {
          rpcOrder.push("callMachine");
          return {
            ok: true,
            machineId: "m1",
            callId: "r1:c17",
            status: "ok",
            ms: 5,
            mcp: { jsonrpc: "2.0", id: "r1:c17", result: { content: [{ type: "text", text: "ok" }] } } as never,
          };
        },
      }),
    );
    const prep17 = await broker17.prepareRunInput({
      runId: "r1",
      sessionId: "s1",
      reservedToolNames: [],
      supportsImages: true,
      now: new Date(),
    });
    const click17 = prep17.extension.tools?.find((t) => t.name === "cua_click")!;
    await click17.execute(
      { x: 1, y: 2 },
      { callId: "c17", taskId: 1, conversationId: "conv", checkpoint: undefined, now: () => Date.now(), readSignal: async () => undefined } as never,
      {} as never,
    );
    expect(rpcOrder).toEqual(["acquireScreenLease", "callMachine"]);

    // Adjustment A: grant arrives in the gap between acquireScreenLease returning
    // "waiting" and recordScreenWait -> getScreenWaitStatus catches it and proceeds!
    const eventsA: string[] = [];
    const brokerA = new MachineBroker(
      "bA",
      makeMinimalBrokerDeps({
        recordScreenWait: () => {
          eventsA.push("recordScreenWait");
        },
        clearScreenWait: () => {
          eventsA.push("clearScreenWait");
        },
      }),
      makeBrokerHub([SCREEN_CLICK], {
        acquireScreenLease: async () => {
          eventsA.push("acquire:waiting");
          return {
            status: "waiting",
            expiresAt: Date.now() + 600_000,
            position: 1,
            holder: { botId: "other", botName: "Pip", sessionId: "s_o", sessionTitle: "Other", runId: "r_o", acquiredAt: Date.now(), idleExpiresAt: Date.now() + 60_000 },
            changedMachines: [],
          };
        },
        getScreenWaitStatus: async () => {
          eventsA.push("recheck:holding");
          return {
            status: "holding",
            fence: 3,
            needsLook: false,
            idleExpiresAt: Date.now() + 60_000,
            holder: { botId: "bA", botName: "Pip", sessionId: "s1", sessionTitle: "One", runId: "r1", acquiredAt: Date.now(), idleExpiresAt: Date.now() + 60_000 },
          };
        },
        callMachine: async () => {
          eventsA.push("callMachine:3");
          return {
            ok: true,
            machineId: "m1",
            callId: "r1:cA",
            status: "ok",
            ms: 5,
            mcp: { jsonrpc: "2.0", id: "r1:cA", result: { content: [{ type: "text", text: "ok" }] } } as never,
          };
        },
      }),
    );
    const prepA = await brokerA.prepareRunInput({
      runId: "r1",
      sessionId: "s1",
      reservedToolNames: [],
      supportsImages: true,
      now: new Date(),
    });
    const clickA = prepA.extension.tools?.find((t) => t.name === "cua_click")!;
    const resA = await clickA.execute(
      { x: 1, y: 2 },
      { callId: "cA", taskId: 1, conversationId: "conv", checkpoint: undefined, now: () => Date.now(), readSignal: async () => undefined } as never,
      {} as never,
    );
    expect("isError" in resA && resA.isError).toBeFalsy();
    expect(eventsA).toEqual(["acquire:waiting", "recordScreenWait", "recheck:holding", "clearScreenWait", "callMachine:3"]);
  });

  it("N1, N2, N4, N5, M1 & approval_parked: handles late reconnect expiry, explicit non-screen kinds, unavailable messages, sibling abort, unleased inflight reconnect, and approval-parked promotion", async () => {
    const hub = hubStub(`sl-r2-${crypto.randomUUID()}`);
    await seedBotAndSession(hub, "b1", "Pip", "s1", "One");
    await seedBotAndSession(hub, "b2", "Sunny", "s2", "Two");
    const m1 = await seedOnlineMachine(hub, "m_r2_1", "studio-r2");
    const m2 = await seedOnlineMachine(hub, "m_r2_2", "laptop-r2");

    // N1: markMachineOnline after >30s grace and >10min wait expiry expires first
    // and never promotes an expired waiter.
    const t0 = 1_700_000_000_000;
    await hub.setTestNow(t0);
    await hub.acquireScreenLease({ machineId: "m_r2_1", botId: "b1", sessionId: "s1", runId: "r_n1_a", toolName: "click" });
    await hub.acquireScreenLease({ machineId: "m_r2_1", botId: "b2", sessionId: "s2", runId: "r_n1_b", toolName: "click" });
    await runInDurableObject(hub, (_instance, state) => {
      const store = new ScreenLeaseStore(state.storage.sql, {
        transactionSync: (fn) => state.storage.transactionSync(fn),
        now: () => t0,
      });
      store.markMachineOffline("m_r2_1");
      // Reconnect 15 minutes later (past both 30s grace and 10-min waiter expiry).
      const storeLate = new ScreenLeaseStore(state.storage.sql, {
        transactionSync: (fn) => state.storage.transactionSync(fn),
        now: () => t0 + 15 * 60_000,
      });
      storeLate.markMachineOnline("m_r2_1");
      expect(storeLate.getLease("m_r2_1")).toBeNull();
      const qCount = state.storage.sql
        .exec<{ c: number }>("SELECT COUNT(*) AS c FROM screen_lease_queue WHERE machine_id = 'm_r2_1'")
        .toArray()[0]?.c;
      expect(qCount).toBe(0);
      const wakeups = storeLate.listWakeups(50).filter((w) => w.machineId === "m_r2_1" && w.runId === "r_n1_b");
      expect(wakeups.some((w) => w.kind === "offline" || w.kind === "timeout")).toBe(true);
    });

    // M1: markMachineOnline with an active unleased fence=0 inflight row and a waiter
    // does NOT promote until the inflight call finishes or expires.
    await runInDurableObject(hub, (_instance, state) => {
      const sql = state.storage.sql;
      const store = new ScreenLeaseStore(sql, {
        transactionSync: (fn) => state.storage.transactionSync(fn),
        now: () => t0,
      });
      store.seedInflightIfMissing("legacy_r2_call", "m_r2_2", t0 + 60_000);
      const queued = store.acquire({ machineId: "m_r2_2", botId: "b2", sessionId: "s2", runId: "r_m1_w", toolName: "click" });
      expect(queued.status).toBe("waiting");
      store.markMachineOffline("m_r2_2");
      const storeRecon = new ScreenLeaseStore(sql, {
        transactionSync: (fn) => state.storage.transactionSync(fn),
        now: () => t0 + 5_000,
      });
      storeRecon.markMachineOnline("m_r2_2");
      expect(storeRecon.getLease("m_r2_2")).toBeNull();
      storeRecon.completeInflight("legacy_r2_call");
      expect(storeRecon.getLease("m_r2_2")?.runId).toBe("r_m1_w");
      storeRecon.releaseForRun({ botId: "b2", sessionId: "s2", runId: "r_m1_w", ended: true });
    });

    // N2: with tools_hash=NULL and an active screen lease, explicit non-screen kinds
    // (fs, run, agent) stay free, while unstated-kind unknown tool calls are refused.
    await hub.setTestNow(null);
    await hub.acquireScreenLease({ machineId: "m_r2_1", botId: "b2", sessionId: "s2", runId: "r_n2_hold", toolName: "click" });
    await runInDurableObject(hub, (_instance, state) => {
      state.storage.sql.exec("UPDATE machines SET tools_hash = NULL WHERE id = 'm_r2_1'");
    });
    const unstated = await hub.callMachine({
      machineId: "m_r2_1",
      botId: "b1",
      origin: "chat",
      callId: "n2_unstated",
      tool: "mystery_tool",
      arguments: {},
    });
    expect(unstated.ok).toBe(false);
    if (!unstated.ok) expect(unstated.code).toBe("screen_lease_lost");

    for (const [kind, callId, tool] of [
      ["fs", "n2_fs", "fs_read"],
      ["run", "n2_run", "run_exec"],
      ["agent", "n2_agent", "agent_codex"],
    ] as const) {
      const callPromise = hub.callMachine({
        machineId: "m_r2_1",
        botId: "b1",
        origin: "chat",
        callId,
        tool,
        kind,
        arguments: {},
      });
      let frame = await m1.client.nextFrame();
      while (frame.t === "hub_features") frame = await m1.client.nextFrame();
      expect(frame.t).toBe("call");
      m1.client.send({
        t: "result",
        m: "m_r2_1",
        id: callId,
        status: "ok",
        ms: 5,
        mcp: { jsonrpc: "2.0", id: callId, result: { content: [{ type: "text", text: "ok" }] } },
      } satisfies ResultFrame);
      expect((await callPromise).ok).toBe(true);
    }

    // N4: gap-grant retry returning unavailable(machine_paused) reports paused wording,
    // not "removed or revoked".
    let acquireAttempts = 0;
    const brokerN4 = new MachineBroker(
      "b_n4",
      makeMinimalBrokerDeps({
        recordScreenWait: () => {},
        clearScreenWait: () => {},
      }),
      makeBrokerHub([SCREEN_CLICK], {
        acquireScreenLease: async () => {
          acquireAttempts += 1;
          if (acquireAttempts === 1) {
            return {
              status: "waiting",
              expiresAt: Date.now() + 600_000,
              position: 1,
              holder: { botId: "b2", botName: "Sunny", sessionId: "s2", sessionTitle: "Two", runId: "r2", acquiredAt: Date.now(), idleExpiresAt: Date.now() + 60_000 },
              changedMachines: [],
            };
          }
          return { status: "unavailable", code: "machine_paused", error: "Computer is paused.", lastSeen: Date.now() };
        },
        getScreenWaitStatus: async () => ({ status: "gone" }),
        getMachineInfo: async () => ({
          id: "m1",
          name: "studio",
          state: "active",
          pairingId: null,
          platform: "macos",
          bots: null,
          toolsHash: "h1",
          toolsJson: JSON.stringify([SCREEN_CLICK]),
          paused: true,
          nodeVersion: "0.2.1",
          online: true,
          lastSeen: Date.now(),
          screenLease: null,
          createdAt: 1,
          updatedAt: 1,
          update: { remote: null, reason: null, latestVersion: null, available: false, job: null },
        }),
      }),
    );
    const prepN4 = await brokerN4.prepareRunInput({
      runId: "r1",
      sessionId: "s1",
      reservedToolNames: [],
      supportsImages: true,
      now: new Date(),
    });
    const clickN4 = prepN4.extension.tools?.find((t) => t.name === "cua_click")!;
    const resN4 = await clickN4.execute(
      { x: 1, y: 2 },
      { callId: "c_n4", taskId: 1, conversationId: "conv", checkpoint: undefined, now: () => Date.now(), readSignal: async () => undefined } as never,
      {} as never,
    );
    expect("isError" in resN4 && resN4.isError).toBe(true);
    if ("output" in resN4 && resN4.output) {
      const text = resN4.output.map((b) => (b.type === "text" ? b.text : "")).join("\n");
      expect(text).toMatch(/paused/i);
      expect(text).not.toMatch(/removed or revoked/i);
    }

    // N5: parallel sibling call exiting before dispatch must NOT release the shared fence
    // while another call of the same run is active on the same computer.
    let releaseIfMatchCalled = false;
    let resolveFirstCall!: () => void;
    const firstCallStarted = new Promise<void>((resolve) => {
      resolveFirstCall = resolve;
    });
    let releaseFirstCall!: () => void;
    const firstCallGate = new Promise<void>((resolve) => {
      releaseFirstCall = resolve;
    });
    let recordCount = 0;
    const brokerN5Exit = new MachineBroker(
      "b_n5_exit",
      makeMinimalBrokerDeps({
        recordToolCall: () => {
          recordCount += 1;
          if (recordCount === 2) throw new Error("early exit on sibling c2");
        },
      }),
      makeBrokerHub([SCREEN_CLICK, SCREEN_SHOT], {
        acquireScreenLease: async () => ({
          status: "granted",
          fence: 42,
          needsLook: false,
          idleExpiresAt: Date.now() + 60_000,
          holder: { botId: "b_n5_exit", botName: "Pip", sessionId: "s1", sessionTitle: "One", runId: "r1", acquiredAt: Date.now(), idleExpiresAt: Date.now() + 60_000 },
          changedMachines: [],
        }),
        releaseScreenIfMatch: async () => {
          releaseIfMatchCalled = true;
        },
        callMachine: async () => {
          resolveFirstCall();
          await firstCallGate;
          return {
            ok: true,
            machineId: "m1",
            callId: "r1:c1",
            status: "ok",
            ms: 5,
            mcp: { jsonrpc: "2.0", id: "r1:c1", result: { content: [{ type: "text", text: "ok" }] } },
          } as never;
        },
      }),
    );
    const prepN5e = await brokerN5Exit.prepareRunInput({
      runId: "r1",
      sessionId: "s1",
      reservedToolNames: [],
      supportsImages: true,
      now: new Date(),
    });
    const shotN5e = prepN5e.extension.tools?.find((t) => t.name === "cua_screenshot")!;
    const clickN5e = prepN5e.extension.tools?.find((t) => t.name === "cua_click")!;
    const s1Call = shotN5e.execute(
      {},
      { callId: "s1", taskId: 1, conversationId: "conv", checkpoint: undefined, now: () => Date.now(), readSignal: async () => undefined } as never,
      {} as never,
    );
    await firstCallStarted;
    await expect(
      clickN5e.execute(
        { x: 3, y: 4 },
        { callId: "s2", taskId: 2, conversationId: "conv", checkpoint: undefined, now: () => Date.now(), readSignal: async () => undefined } as never,
        {} as never,
      ),
    ).rejects.toThrow("early exit on sibling c2");
    expect(releaseIfMatchCalled).toBe(false);
    releaseFirstCall();
    await s1Call;

    // Round-1 #5: if a run is parked waiting for approval and another computer promotes
    // its waiting call, BotDO releases that fence, clears the wait, keeps the clock paused,
    // and MachineBroker returns a clean non-error tool result on approval_parked.
    const botApr = botStub(`b_apr_wake_${crypto.randomUUID()}`);
    await runInDurableObject(botApr, async (instance, state) => {
      const now = Date.now();
      state.storage.sql.exec(
        "INSERT OR REPLACE INTO bot_sessions (hub_id, pi_id, title, created_at, last_used_at) VALUES (?, ?, ?, ?, ?)",
        "s_aw",
        "pi_aw",
        "Approval chat",
        now,
        now,
      );
      state.storage.sql.exec(
        `INSERT OR REPLACE INTO bot_runs
          (id, bot_id, session_id, session_title, operation_id, status, paused, started_at, updated_at,
           connection_id, connection_kind, model_id, active_ms, clock_started_at)
         VALUES ('r_aw', 'b_apr_wake', 's_aw', 'Approval chat', 'op_aw', 'running', 0, ?, ?, 'c', 'ai_gateway', 'm', 1500, NULL)`,
        now,
        now,
      );
      state.storage.sql.exec(
        `INSERT INTO connector_parked_approvals (approval_id, task_id, run_id, call_id, created_at)
         VALUES ('apr_1', 10, 'r_aw', 'c_apr', ?)`,
        now,
      );
      state.storage.sql.exec(
        `INSERT INTO bot_screen_waits
          (run_id, machine_id, machine_name, call_id, task_id,
           holder_bot_id, holder_bot_name, holder_session_id, holder_session_title,
           expires_at, created_at)
         VALUES ('r_aw', 'm_aw', 'laptop', 'c_scr', 11, 'b2', 'Sunny', 's2', 'Two', ?, ?)`,
        now + 600_000,
        now,
      );
      let releasedFence: number | null = null;
      const inst = instance as unknown as { env: { HUB: typeof env.HUB } };
      const origHub = inst.env.HUB;
      inst.env = {
        ...inst.env,
        HUB: {
          idFromName: (name: string) => origHub.idFromName(name),
          get: () => ({
            releaseScreenIfMatch: async (input: { fence: number }) => {
              releasedFence = input.fence;
            },
          }),
        } as unknown as typeof env.HUB,
      };
      try {
        const ack = await instance.onScreenLeaseWake({
          id: "w_aw",
          machineId: "m_aw",
          botId: "b_apr_wake",
          sessionId: "s_aw",
          runId: "r_aw",
          kind: "granted",
          fence: 77,
          needsLook: false,
          reason: null,
          holder: null,
          createdAt: now,
        });
        expect(ack.delivered).toBe(true);
        expect(releasedFence).toBe(77);
        const waitsLeft = state.storage.sql
          .exec<{ c: number }>("SELECT COUNT(*) AS c FROM bot_screen_waits WHERE run_id = 'r_aw'")
          .toArray()[0]?.c;
        expect(waitsLeft).toBe(0);
        const clockAfter = state.storage.sql
          .exec<{ clock_started_at: number | null }>("SELECT clock_started_at FROM bot_runs WHERE id = 'r_aw'")
          .toArray()[0]?.clock_started_at;
        expect(clockAfter).toBeNull();
      } finally {
        inst.env = { ...inst.env, HUB: origHub };
      }
    });

    const brokerApr = new MachineBroker(
      "b_apr_wake",
      makeMinimalBrokerDeps({ clearScreenWait: () => {} }),
      makeBrokerHub([SCREEN_CLICK]),
    );
    const prepApr = await brokerApr.prepareRunInput({
      runId: "r1",
      sessionId: "s1",
      reservedToolNames: [],
      supportsImages: true,
      now: new Date(),
    });
    const clickApr = prepApr.extension.tools?.find((t) => t.name === "cua_click")!;
    const resApr = await clickApr.execute(
      { x: 1, y: 2 },
      {
        callId: "c_apr_scr",
        taskId: 11,
        conversationId: "conv",
        checkpoint: { stage: "screen_wait", machineId: "m_aw", machineName: "laptop" },
        now: () => Date.now(),
        readSignal: async () => ({ kind: "value", value: { kind: "reacquire", reason: "approval_parked" } }),
      } as never,
      {} as never,
    );
    expect("isError" in resApr && resApr.isError).toBe(false);
    if ("output" in resApr && resApr.output) {
      expect(resApr.output.map((b) => (b.type === "text" ? b.text : "")).join("\n")).toMatch(/approval/i);
    }

    m1.client.close();
    m2.client.close();
  });

  it("stress tests 4 runs of 3 bots across 2 computers for 300 seeds against an independent model", async () => {
    const hub = hubStub(`sl-stress-${crypto.randomUUID()}`);
    await seedBotAndSession(hub, "b1", "Pip", "s1a", "Chat 1A");
    await hub.createSession({ id: "s1b", botId: "b1", title: "Chat 1B" });
    await seedBotAndSession(hub, "b2", "Sunny", "s2", "Chat 2");
    await seedBotAndSession(hub, "b3", "Milo", "s3", "Chat 3");

    const runs = [
      { botId: "b1", sessionId: "s1a", runId: "r1" },
      { botId: "b1", sessionId: "s1b", runId: "r2" },
      { botId: "b2", sessionId: "s2", runId: "r3" },
      { botId: "b3", sessionId: "s3", runId: "r4" },
    ];
    const runKeyOf = (r: { botId: string; sessionId: string; runId: string }) =>
      `${r.botId}:${r.sessionId}:${r.runId}`;
    const machines = ["m1", "m2"];
    const SEEDS = 300;
    const STEPS = 100;

    function mulberry32(seed: number) {
      let a = seed >>> 0;
      return () => {
        a |= 0;
        a = (a + 0x6d2b79f5) | 0;
        let t = Math.imul(a ^ (a >>> 15), 1 | a);
        t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
      };
    }

    await runInDurableObject(hub, (_instance, state) => {
      const sql = state.storage.sql;
      const tx = <T>(fn: () => T) => state.storage.transactionSync(fn);
      initializeSchema(sql, { transactionSync: tx });
      for (const m of machines) {
        sql.exec(
          `INSERT OR REPLACE INTO machines (id, name, state, pubkey, platform, bots, paused, created_at, updated_at)
           VALUES (?, ?, 'active', ?, 'macos', NULL, 0, 1, 1)`,
          m,
          m,
          `pk_${m}`,
        );
      }

      for (let seed = 1; seed <= SEEDS; seed += 1) {
        const rand = mulberry32(seed);
        let now = 1_700_000_000_000;
        let callSeq = 0;

        sql.exec("DELETE FROM screen_lease_wakeups");
        sql.exec("DELETE FROM screen_lease_inflight");
        sql.exec("DELETE FROM screen_lease_queue");
        sql.exec("DELETE FROM screen_leases");
        sql.exec("DELETE FROM screen_lease_fences");

        let store = new ScreenLeaseStore(sql, { transactionSync: tx, now: () => now });

        // Independent test model (does NOT read screen_lease_inflight to track who is acting).
        const acting = new Map<
          string,
          { callId: string; machineId: string; runKey: string; fence: number; deadlineAt: number; readonly: boolean }
        >();
        const modelOffline = new Map<string, boolean>(machines.map((m) => [m, false]));
        const modelLastHolder = new Map<string, string | null>(machines.map((m) => [m, null]));
        const modelHighestFence = new Map<string, number>(machines.map((m) => [m, 0]));
        const modelNeedsLook = new Map<string, boolean>(machines.map((m) => [m, false]));
        const modelFifo = new Map<string, Array<{ runKey: string; expiresAt: number }>>(
          machines.map((m) => [m, []]),
        );
        const waiterOutcomes = new Map<string, "waiting" | "granted" | "timeout" | "offline" | "left">();
        const paused = new Set<string>();
        const deletedBots = new Set<string>();

        const actingRunsOn = (m: string): Set<string> => {
          const s = new Set<string>();
          for (const call of acting.values()) {
            if (call.machineId === m && call.deadlineAt > now) s.add(call.runKey);
          }
          return s;
        };

        const consumeWakeups = () => {
          const wakeups = store.listWakeups(1000);
          for (const w of wakeups) {
            if (w.kind === "holder_changed") {
              store.deleteWakeup(w.id);
              continue;
            }
            const rk = runKeyOf(w);
            const q = modelFifo.get(w.machineId)!;
            const waitKey = `${w.machineId}:${rk}`;
            if (w.kind === "granted") {
              // FIFO check: promoted run must be the oldest non-expired waiter in modelFifo.
              const head = q.find((entry) => entry.expiresAt > now);
              expect(head?.runKey).toBe(rk);
              const idx = q.findIndex((entry) => entry.runKey === rk);
              if (idx >= 0) q.splice(idx, 1);
              waiterOutcomes.set(waitKey, "granted");
            } else if (w.kind === "timeout") {
              const idx = q.findIndex((entry) => entry.runKey === rk);
              if (idx >= 0) q.splice(idx, 1);
              waiterOutcomes.set(waitKey, "timeout");
            } else if (w.kind === "offline") {
              const idx = q.findIndex((entry) => entry.runKey === rk);
              if (idx >= 0) q.splice(idx, 1);
              waiterOutcomes.set(waitKey, "offline");
            }
            store.deleteWakeup(w.id);
          }
        };

        const expireModelCalls = () => {
          for (const [callId, call] of [...acting.entries()]) {
            if (call.deadlineAt <= now) acting.delete(callId);
          }
        };

        const removeRunFromModelFifo = (rk: string) => {
          for (const m of machines) {
            const q = modelFifo.get(m)!;
            const idx = q.findIndex((e) => e.runKey === rk);
            if (idx >= 0) {
              q.splice(idx, 1);
              waiterOutcomes.set(`${m}:${rk}`, "left");
            }
          }
        };

        const checkInvariants = () => {
          for (const m of machines) {
            const leaseRows = sql
              .exec<{ run_id: string; bot_id: string; session_id: string; fence: number; needs_look: number }>(
                "SELECT run_id, bot_id, session_id, fence, needs_look FROM screen_leases WHERE machine_id = ?",
                m,
              )
              .toArray();
            expect(leaseRows.length).toBeLessThanOrEqual(1);

            const fenceRow = sql
              .exec<{ offline_clear_at: number | null }>(
                "SELECT offline_clear_at FROM screen_lease_fences WHERE machine_id = ?",
                m,
              )
              .toArray()[0];
            const inOfflineGrace = typeof fenceRow?.offline_clear_at === "number";

            // Independent acting-exclusivity invariant (catches M1, M8).
            const actingRuns = actingRunsOn(m);
            expect(actingRuns.size).toBeLessThanOrEqual(1);
            for (const ar of actingRuns) {
              if (ar !== "legacy:0:0") expect(leaseRows.length).toBe(1);
            }

            if (leaseRows.length === 1) {
              const row = leaseRows[0]!;
              const rk = runKeyOf({ botId: row.bot_id, sessionId: row.session_id, runId: row.run_id });
              // If another run is still actually acting on the computer, no new run may hold it!
              for (const ar of actingRuns) {
                expect(ar).toBe(rk);
              }
              const prevHolder = modelLastHolder.get(m);
              const prevFence = modelHighestFence.get(m)!;
              if (prevHolder !== null && prevHolder !== rk) {
                // Catches M4 (frozen fence) and M3 (promoted while offline).
                expect(row.fence).toBeGreaterThan(prevFence);
                expect(inOfflineGrace).toBe(false);
                modelNeedsLook.set(m, true);
              } else if (prevHolder === null) {
                expect(row.fence).toBeGreaterThan(prevFence);
              }
              modelHighestFence.set(m, Math.max(prevFence, row.fence));
              modelLastHolder.set(m, rk);
            } else {
              modelLastHolder.set(m, null);
              modelNeedsLook.set(m, false);
            }

            // Liveness / promotion invariant (catches M2, M7): an online machine with no lease,
            // no acting calls, and at least one non-expired waiter must NEVER sit idle.
            const liveWaiters = sql
              .exec<{ c: number }>(
                "SELECT COUNT(*) AS c FROM screen_lease_queue WHERE machine_id = ? AND expires_at > ?",
                m,
                now,
              )
              .toArray()[0]?.c ?? 0;
            if (!inOfflineGrace && !modelOffline.get(m) && leaseRows.length === 0 && actingRuns.size === 0) {
              expect(liveWaiters).toBe(0);
            }
          }
        };

        for (let step = 0; step < STEPS; step += 1) {
          const action = Math.floor(rand() * 12);
          const run = runs[Math.floor(rand() * runs.length)]!;
          const rk = runKeyOf(run);
          const m = machines[Math.floor(rand() * machines.length)]!;

          if (action <= 3) {
            if (!paused.has(rk) && !deletedBots.has(run.botId) && !modelOffline.get(m)) {
              const res = store.acquire({
                machineId: m,
                botId: run.botId,
                sessionId: run.sessionId,
                runId: run.runId,
                toolName: rand() < 0.35 ? "screenshot" : "click",
              });
              consumeWakeups();
              if (res.status === "waiting") {
                const q = modelFifo.get(m)!;
                if (!q.some((e) => e.runKey === rk)) {
                  q.push({ runKey: rk, expiresAt: res.expiresAt });
                  waiterOutcomes.set(`${m}:${rk}`, "waiting");
                }
                // Rule 8 deadlock check (catches M6): a waiting run must hold no idle lease elsewhere.
                for (const otherM of machines) {
                  if (otherM === m) continue;
                  const otherLease = store.getLease(otherM);
                  if (otherLease && runKeyOf(otherLease) === rk) {
                    expect(actingRunsOn(otherM).size).toBeGreaterThan(0);
                  }
                }
              } else if (res.status === "granted") {
                // Attempt a mutating call when needsLook is true -> must be refused (catches M5).
                if (res.needsLook && rand() < 0.7) {
                  callSeq += 1;
                  const refused = store.verifyAndBeginInflight({
                    machineId: m,
                    botId: run.botId,
                    sessionId: run.sessionId,
                    runId: run.runId,
                    fence: res.fence,
                    callId: `sc_ref_${seed}_${callSeq}`,
                    readonly: false,
                    deadlineAt: now + 10_000,
                  });
                  expect(refused).toMatchObject({ ok: false, code: "screen_needs_look" });
                } else {
                  callSeq += 1;
                  const callId = `sc_${seed}_${callSeq}`;
                  const readonly = rand() < 0.45;
                  const deadlineAt = now + 10_000 + Math.floor(rand() * 30_000);
                  const started = store.verifyAndBeginInflight({
                    machineId: m,
                    botId: run.botId,
                    sessionId: run.sessionId,
                    runId: run.runId,
                    fence: res.fence,
                    callId,
                    readonly,
                    deadlineAt,
                  });
                  if (started.ok) {
                    acting.set(callId, { callId, machineId: m, runKey: rk, fence: res.fence, deadlineAt, readonly });
                  }
                }
              }
            }
          } else if (action === 4) {
            // Complete an active call on the computer.
            const keys = [...acting.keys()];
            if (keys.length > 0) {
              const callId = keys[Math.floor(rand() * keys.length)]!;
              const call = acting.get(callId)!;
              acting.delete(callId);
              const readonlyOk = call.readonly && rand() < 0.8;
              store.completeInflight(callId, { readonlyOk });
              consumeWakeups();
            }
          } else if (action === 5) {
            // Stop / finish run (often overlapping active in-flight calls!).
            store.releaseForRun({ botId: run.botId, sessionId: run.sessionId, runId: run.runId, ended: true });
            paused.delete(rk);
            removeRunFromModelFifo(rk);
            consumeWakeups();
          } else if (action === 6) {
            // Pause run (often overlapping active in-flight calls!).
            paused.add(rk);
            store.releaseForRun({ botId: run.botId, sessionId: run.sessionId, runId: run.runId, ended: false });
            removeRunFromModelFifo(rk);
            consumeWakeups();
          } else if (action === 7) {
            // Approval/secret park: releases held leases, keeps queued waits!
            store.releaseHeldForRun({ botId: run.botId, sessionId: run.sessionId, runId: run.runId });
            consumeWakeups();
          } else if (action === 8) {
            // Resume run.
            paused.delete(rk);
          } else if (action === 9) {
            // Delete bot mid-call (keeps in-flight guard!).
            if (!deletedBots.has(run.botId)) {
              deletedBots.add(run.botId);
              store.releaseForBot(run.botId);
              for (const r of runs) {
                if (r.botId === run.botId) {
                  paused.delete(runKeyOf(r));
                  removeRunFromModelFifo(runKeyOf(r));
                }
              }
              consumeWakeups();
            }
          } else if (action === 10) {
            // Disconnect or reconnect machine (occasionally with a pre-upgrade fence=0 inflight row!).
            if (modelOffline.get(m)) {
              modelOffline.set(m, false);
              store.markMachineOnline(m);
              consumeWakeups();
              // Reconnect check (catches M1 and M7): if actingRunsOn(m) > 0, no waiter may be promoted.
              const actingNow = actingRunsOn(m);
              const leaseAfter = store.getLease(m);
              if (actingNow.size > 0 && leaseAfter) {
                expect(actingNow.has(runKeyOf(leaseAfter))).toBe(true);
              }
            } else {
              if (actingRunsOn(m).size === 0 && !store.getLease(m) && rand() < 0.35) {
                callSeq += 1;
                const callId = `legacy_${seed}_${callSeq}`;
                const deadlineAt = now + 40_000;
                store.seedInflightIfMissing(callId, m, deadlineAt);
                acting.set(callId, {
                  callId,
                  machineId: m,
                  runKey: "legacy:0:0",
                  fence: 0,
                  deadlineAt,
                  readonly: false,
                });
                // Also enqueue a waiter while offline so reconnect MUST NOT promote over fence=0!
                const waiter = runs[Math.floor(rand() * runs.length)]!;
                const wrk = runKeyOf(waiter);
                if (!paused.has(wrk) && !deletedBots.has(waiter.botId)) {
                  const wRes = store.acquire({
                    machineId: m,
                    botId: waiter.botId,
                    sessionId: waiter.sessionId,
                    runId: waiter.runId,
                    toolName: "click",
                  });
                  if (wRes.status === "waiting") {
                    const q = modelFifo.get(m)!;
                    if (!q.some((e) => e.runKey === wrk)) {
                      q.push({ runKey: wrk, expiresAt: wRes.expiresAt });
                      waiterOutcomes.set(`${m}:${wrk}`, "waiting");
                    }
                  }
                }
              }
              modelOffline.set(m, true);
              store.markMachineOffline(m);
              consumeWakeups();
            }
          } else {
            // Restart store or jump time forward 1s..45s.
            if (rand() < 0.25) {
              store = new ScreenLeaseStore(sql, { transactionSync: tx, now: () => now });
            } else {
              now += 1_000 + Math.floor(rand() * 45_000);
              expireModelCalls();
              store.processExpiries();
              consumeWakeups();
            }
          }

          checkInvariants();
        }

        // End of seed: stop every run, advance past offline grace + max inflight deadline,
        // process expiries, drain wakeups, and assert zero leaks and zero lost waiters.
        for (const run of runs) {
          store.releaseForRun({ botId: run.botId, sessionId: run.sessionId, runId: run.runId, ended: true });
          removeRunFromModelFifo(runKeyOf(run));
        }
        consumeWakeups();
        now += 120_000;
        expireModelCalls();
        store.processExpiries();
        consumeWakeups();

        expect(sql.exec<{ c: number }>("SELECT COUNT(*) AS c FROM screen_leases").toArray()[0]?.c).toBe(0);
        expect(sql.exec<{ c: number }>("SELECT COUNT(*) AS c FROM screen_lease_queue").toArray()[0]?.c).toBe(0);
        expect(sql.exec<{ c: number }>("SELECT COUNT(*) AS c FROM screen_lease_inflight").toArray()[0]?.c).toBe(0);
        for (const [, outcome] of waiterOutcomes) {
          expect(outcome).not.toBe("waiting");
        }
      }
    });
  });
});
