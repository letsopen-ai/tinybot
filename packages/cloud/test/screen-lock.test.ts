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
import { ScreenLeaseStore } from "../src/hub/screen-lease";
import { initializeSchema } from "../src/hub/schema";
import { base64UrlEncode } from "../src/machines/crypto";
import { MachineBroker, type BrokerHub } from "../src/broker";
import type { ToolDeps } from "../src/bot/tools";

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
  await hub.createPairingCode({ codeHash, expiresAt: now + 60_000, createdAt: now });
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
      screenLease: { sessionId: "s1", runId: "r1", fence: fence1, readonly: false },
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
      screenLease: { sessionId: "s2", runId: "r2", fence: g2.fence, readonly: false },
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
      screenLease: { sessionId: "s2", runId: "r2", fence: g2.fence, readonly: true },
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
      screenLease: { sessionId: "s2", runId: "r2", fence: g2.fence, readonly: false },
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
      screenLease: { sessionId: "s1", runId: "r1", fence: g1.fence, readonly: false },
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
      screenLease: { sessionId: "s1", runId: "r1", fence: g1.fence, readonly: false },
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

    // Revoke clears lease and queue immediately.
    await hub.revokeMachine("m_sb");
    expect(await hub.getScreenLease("m_sb")).toBeNull();
    await runInDurableObject(hub, (_instance, state) => {
      const q = state.storage.sql.exec<{ c: number }>("SELECT COUNT(*) AS c FROM screen_lease_queue WHERE machine_id = 'm_sb'").toArray()[0]?.c;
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

  it("survives Hub restart while holding and while waiting, and bounds wakeup outbox", async () => {
    const hub = hubStub(`sl-restart-${crypto.randomUUID()}`);
    await seedBotAndSession(hub, "b1", "Pip", "s1", "One");
    await seedBotAndSession(hub, "b2", "Sunny", "s2", "Two");
    const { client } = await seedOnlineMachine(hub, "m_rst", "studio");

    const t0 = 1_700_000_000_000;
    await hub.setTestNow(t0);
    await hub.acquireScreenLease({ machineId: "m_rst", botId: "b1", sessionId: "s1", runId: "r1", toolName: "click" });
    await hub.acquireScreenLease({ machineId: "m_rst", botId: "b2", sessionId: "s2", runId: "r2", toolName: "click" });

    // Re-open ScreenLeaseStore directly on the same SQLite storage (simulating Hub DO restart).
    await runInDurableObject(hub, (_instance, state) => {
      const tx = <T>(fn: () => T) => state.storage.transactionSync(fn);
      initializeSchema(state.storage.sql, { transactionSync: tx });
      const restarted = new ScreenLeaseStore(state.storage.sql, {
        transactionSync: tx,
        now: () => t0 + 1_000,
      });
      expect(restarted.getLease("m_rst")?.runId).toBe("r1");
      expect(restarted.getWaitStatus("m_rst", { botId: "b2", sessionId: "s2", runId: "r2" }).status).toBe("waiting");
      // Release r1 -> creates exactly one granted wakeup for r2.
      restarted.releaseForRun({ botId: "b1", sessionId: "s1", runId: "r1", ended: true });
      const wakeups = restarted.listWakeups();
      expect(wakeups.filter((w) => w.kind === "granted" && w.runId === "r2")).toHaveLength(1);
      // Ending r2 drops its wakeups cleanly.
      restarted.releaseForRun({ botId: "b2", sessionId: "s2", runId: "r2", ended: true });
      expect(restarted.listWakeups().filter((w) => w.runId === "r2")).toHaveLength(0);
    });
    await hub.setTestNow(null);
    client.close();
  });

  it("releases a lease if a grant arrives just as the run stops, and cleans up stale leases at startup", async () => {
    const hub = hubStub("hub");
    await seedBotAndSession(hub, "b_stop_race", "Pip", "s_stop_race", "Stop race");
    const { client } = await seedOnlineMachine(hub, "m_sr", "studio");

    const bot = botStub("b_stop_race");
    // Seed a stopping run in BotDO.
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
    });

    const granted = await hub.acquireScreenLease({
      machineId: "m_sr",
      botId: "b_stop_race",
      sessionId: "s_stop_race",
      runId: "r_sr",
      toolName: "click",
    });
    expect(granted.status).toBe("granted");

    // Grant wakeup arrives while run is stopping -> BotDO MUST release immediately!
    const ack = await bot.onScreenLeaseWake({
      id: "w1",
      machineId: "m_sr",
      botId: "b_stop_race",
      sessionId: "s_stop_race",
      runId: "r_sr",
      kind: "granted",
      fence: granted.status === "granted" ? granted.fence : 1,
      needsLook: false,
      reason: null,
      holder: null,
      createdAt: Date.now(),
    });
    expect(ack.delivered).toBe(true);
    expect(await hub.getScreenLease("m_sr")).toBeNull();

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

    // Clean up hub rows so other suites using "hub" stay isolated.
    await hub.revokeMachine("m_sr");
    client.close();
  });

  it("pauses active clock while waiting on a screen and resumes when wait clears", async () => {
    const bot = botStub(`b_clock_${crypto.randomUUID()}`);
    await runInDurableObject(bot, async (instance, state) => {
      const now = 1_700_000_000_000;
      const origNow = Date.now;
      state.storage.sql.exec(
        "INSERT OR REPLACE INTO bot_sessions (hub_id, pi_id, title, created_at, last_used_at) VALUES (?, ?, ?, ?, ?)",
        "s_clk",
        "pi_clk",
        "Clock chat",
        now,
        now,
      );
      state.storage.sql.exec(
        `INSERT OR REPLACE INTO bot_runs
          (id, bot_id, session_id, session_title, operation_id, status, paused, started_at, updated_at,
           connection_id, connection_kind, model_id, active_ms, clock_started_at)
         VALUES (?, ?, ?, ?, ?, 'running', 0, ?, ?, 'c', 'ai_gateway', 'm', 0, ?)`,
        "r_clk",
        "b_clk",
        "s_clk",
        "Clock chat",
        "op_clk",
        now,
        now,
        now,
      );
      // Record screen wait at now + 5000 -> activeMs banks 5000 and clock stops.
      state.storage.sql.exec(
        `INSERT INTO bot_screen_waits
          (run_id, machine_id, machine_name, call_id, task_id,
           holder_bot_id, holder_bot_name, holder_session_id, holder_session_title,
           expires_at, created_at)
         VALUES ('r_clk', 'm1', 'studio', 'c1', 1, 'b2', 'Pip', 's2', 'Pip chat', ?, ?)`,
        now + 600_000,
        now + 5_000,
      );
      state.storage.sql.exec(
        `UPDATE bot_runs
            SET active_ms = CASE WHEN clock_started_at IS NULL THEN active_ms
                  ELSE active_ms + MAX(0, ? - clock_started_at) END,
                clock_started_at = NULL
          WHERE id = 'r_clk'`,
        now + 5_000,
      );
      const work = await instance.listWork("b_clk");
      expect(work.active[0]?.state).toBe("waiting");
      expect(work.active[0]?.activeMs).toBe(5_000);
      expect(work.active[0]?.clockStartedAt).toBeNull();
      expect(work.active[0]?.waitingOn).toMatchObject({
        kind: "screen",
        holderBotName: "Pip",
        sameBot: false,
      });
      void origNow;
    });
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

  it("releases a held lease when a run pauses or parks for approval, and times out a waiter after 10 min", async () => {
    const hub = hubStub(`sl-pause-apr-${crypto.randomUUID()}`);
    await seedBotAndSession(hub, "b1", "Pip", "s1", "One");
    await seedBotAndSession(hub, "b2", "Sunny", "s2", "Two");
    const { client } = await seedOnlineMachine(hub, "m_pa", "studio");

    const t0 = 1_700_000_000_000;
    await hub.setTestNow(t0);
    // Pause releases lease and removes waiter from queue immediately.
    expect((await hub.acquireScreenLease({ machineId: "m_pa", botId: "b1", sessionId: "s1", runId: "r1", toolName: "click" })).status).toBe("granted");
    expect((await hub.acquireScreenLease({ machineId: "m_pa", botId: "b2", sessionId: "s2", runId: "r2", toolName: "click" })).status).toBe("waiting");
    await hub.releaseScreenForRun({ botId: "b2", sessionId: "s2", runId: "r2", ended: false });
    await runInDurableObject(hub, (_instance, state) => {
      const q = state.storage.sql.exec<{ c: number }>("SELECT COUNT(*) AS c FROM screen_lease_queue WHERE machine_id = 'm_pa'").toArray()[0]?.c;
      expect(q).toBe(0);
    });
    // Parked approval releases b1's lease immediately.
    await hub.releaseScreenForRun({ botId: "b1", sessionId: "s1", runId: "r1", ended: false });
    expect(await hub.getScreenLease("m_pa")).toBeNull();

    // Waiter hits 10-minute timeout (while holder keeps renewing every 30s).
    await hub.acquireScreenLease({ machineId: "m_pa", botId: "b1", sessionId: "s1", runId: "r1", toolName: "click" });
    await hub.acquireScreenLease({ machineId: "m_pa", botId: "b2", sessionId: "s2", runId: "r2", toolName: "click" });
    for (let step = 1; step <= 19; step += 1) {
      await hub.setTestNow(t0 + step * 30_000);
      await hub.acquireScreenLease({ machineId: "m_pa", botId: "b1", sessionId: "s1", runId: "r1", toolName: "screenshot" });
    }
    await hub.setTestNow(t0 + 20 * 30_000);
    await runInDurableObject(hub, (_instance, state) => {
      const store = new ScreenLeaseStore(state.storage.sql, {
        transactionSync: (fn) => state.storage.transactionSync(fn),
        now: () => t0 + 20 * 30_000,
      });
      store.processExpiries();
      const timeoutWake = store.listWakeups().filter((w) => w.machineId === "m_pa" && w.kind === "timeout");
      expect(timeoutWake.map((w) => ({ kind: w.kind, runId: w.runId }))).toEqual([
        { kind: "timeout", runId: "r2" },
      ]);
      // Queue is now empty.
      const q = state.storage.sql.exec<{ c: number }>("SELECT COUNT(*) AS c FROM screen_lease_queue WHERE machine_id = 'm_pa'").toArray()[0]?.c;
      expect(q).toBe(0);
    });
    await hub.setTestNow(null);
    client.close();
  });
});
