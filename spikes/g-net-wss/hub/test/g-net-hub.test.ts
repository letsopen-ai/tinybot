import { describe, expect, it } from "vitest";
import { env, SELF } from "cloudflare:test";
import {
  parseFrameJson,
  serializeFrame,
  type Frame,
  type McpToolDefinition,
  type Platform,
  type ResultFrame,
  type StatusFrame,
  type ToolDescriptor,
} from "@tinybots/protocol";
import { base64UrlEncode, sha256Hex, signEd25519Challenge } from "../src/crypto";
import {
  assembleUnionTools,
  estimateSchemaTokens,
  rewriteToolCallForNode,
  sanitizeReportedTools,
  type MachineToolView,
} from "../src/tool-union";
import { AUTO_PING_REQUEST, AUTO_PONG_RESPONSE, DEFAULT_HUB_ID } from "../src/hub-do";
import rawCuaTools from "../../fixtures/cua-tools-list.json";

const FILTERED_CUA_TOOLS = new Set(["check_for_update", "install_ffmpeg", "install_extension"]);

async function generateEd25519Identity(): Promise<{ privateKey: CryptoKey; pubkeyB64Url: string }> {
  const keyPair = (await crypto.subtle.generateKey({ name: "Ed25519" }, true, ["sign", "verify"])) as CryptoKeyPair;
  const rawPub = new Uint8Array((await crypto.subtle.exportKey("raw", keyPair.publicKey)) as ArrayBuffer);
  return {
    privateKey: keyPair.privateKey,
    pubkeyB64Url: base64UrlEncode(rawPub),
  };
}

class TestWsClient {
  private readonly queue: string[] = [];
  private readonly waiters: Array<(msg: string) => void> = [];
  public closed = false;
  public closeCode: number | null = null;
  public closeReason: string | null = null;
  private readonly closePromise: Promise<{ code: number; reason: string }>;

  constructor(public readonly ws: WebSocket) {
    ws.accept();
    this.closePromise = new Promise((resolve) => {
      ws.addEventListener("close", (ev) => {
        this.closed = true;
        this.closeCode = ev.code;
        this.closeReason = ev.reason;
        resolve({ code: ev.code, reason: ev.reason });
      });
    });
    ws.addEventListener("message", (ev) => {
      const text = typeof ev.data === "string" ? ev.data : new TextDecoder().decode(ev.data as ArrayBuffer);
      const next = this.waiters.shift();
      if (next) {
        next(text);
      } else {
        this.queue.push(text);
      }
    });
  }

  send(data: string | ArrayBuffer): void {
    this.ws.send(data);
  }

  sendFrame(frame: Frame): void {
    this.ws.send(serializeFrame(frame));
  }

  async nextMessage(timeoutMs = 5000): Promise<string> {
    if (this.queue.length > 0) {
      return this.queue.shift()!;
    }
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`Timed out waiting for WS message (${timeoutMs}ms)`)), timeoutMs);
      this.waiters.push((msg) => {
        clearTimeout(timer);
        resolve(msg);
      });
    });
  }

  async nextFrame(timeoutMs = 5000): Promise<Frame> {
    return parseFrameJson(await this.nextMessage(timeoutMs));
  }

  waitClose(timeoutMs = 5000): Promise<{ code: number; reason: string }> {
    return Promise.race([
      this.closePromise,
      new Promise<never>((_, reject) =>
        setTimeout(() => reject(new Error(`Timed out waiting for WS close (${timeoutMs}ms)`)), timeoutMs),
      ),
    ]);
  }

  close(): void {
    if (!this.closed) {
      this.ws.close(1000, "test_done");
    }
  }
}

async function openHubSocket(hubName: string, path: "/ws/node" | "/ws/payload-probe"): Promise<TestWsClient> {
  const id = env.HUB_DO.idFromName(hubName);
  const stub = env.HUB_DO.get(id);
  const resp = await stub.fetch(`https://hub.example.test${path}`, {
    headers: { Upgrade: "websocket" },
  });
  expect(resp.status).toBe(101);
  expect(resp.webSocket).toBeTruthy();
  return new TestWsClient(resp.webSocket!);
}

async function hubGetJson<T>(stub: DurableObjectStub<import("../src/hub-do").HubDO>, path: string): Promise<T> {
  const resp = await stub.fetch(`https://hub.example.test${path}`);
  expect(resp.ok).toBe(true);
  return (await resp.json()) as T;
}

async function hubPostJson<T>(
  stub: DurableObjectStub<import("../src/hub-do").HubDO>,
  path: string,
  body: unknown,
): Promise<T> {
  const resp = await stub.fetch(`https://hub.example.test${path}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  expect(resp.ok).toBe(true);
  return (await resp.json()) as T;
}

async function connectAndAuthenticateNode(opts: {
  hubName: string;
  machineId: string;
  machineName: string;
  platform: Platform;
  tools: ToolDescriptor[];
  bots?: string[] | null;
  paused?: boolean;
}): Promise<{ client: TestWsClient; privateKey: CryptoKey; pubkeyB64Url: string; toolsHash: string }> {
  const id = env.HUB_DO.idFromName(opts.hubName);
  const stub = env.HUB_DO.get(id);
  const identity = await generateEd25519Identity();
  await stub.registerMachine({
    id: opts.machineId,
    name: opts.machineName,
    pubkey: identity.pubkeyB64Url,
    platform: opts.platform,
    bots: opts.bots ?? null,
  });

  const client = await openHubSocket(opts.hubName, "/ws/node");
  client.sendFrame({
    t: "hello",
    m: opts.machineId,
    hub_id: DEFAULT_HUB_ID,
    platform: opts.platform,
    node_version: "0.1.0-spike",
  });

  const challenge = await client.nextFrame();
  expect(challenge.t).toBe("challenge");
  if (challenge.t !== "challenge") throw new Error("expected challenge");

  const sig = await signEd25519Challenge(identity.privateKey, challenge.nonce, opts.machineId, DEFAULT_HUB_ID);
  client.sendFrame({ t: "auth", sig });

  const toolsHash = `sha256:${await sha256Hex(JSON.stringify(opts.tools))}`;
  const statusFrame: StatusFrame = {
    t: "status",
    m: opts.machineId,
    paused: opts.paused ?? false,
    tools_hash: toolsHash,
    tools: opts.tools,
  };
  client.sendFrame(statusFrame);

  // Give DO message handler a tick to commit SQLite status before returning.
  await new Promise((r) => setTimeout(r, 30));

  return {
    client,
    privateKey: identity.privateKey,
    pubkeyB64Url: identity.pubkeyB64Url,
    toolsHash,
  };
}

const SAMPLE_SCREEN_TOOL: ToolDescriptor = {
  def: {
    name: "click",
    description: "Click at screen coordinates.",
    inputSchema: {
      type: "object",
      properties: {
        x: { type: "number" },
        y: { type: "number" },
      },
      required: ["x", "y"],
    },
  },
  kind: "screen",
  readonly: false,
};

const SAMPLE_FS_READ: ToolDescriptor = {
  def: {
    name: "fs_read",
    description: "Read a file inside a permitted folder.",
    inputSchema: {
      type: "object",
      properties: { path: { type: "string" } },
      required: ["path"],
    },
  },
  kind: "fs",
  readonly: true,
};

const SAMPLE_AGENT_CODEX: ToolDescriptor = {
  def: {
    name: "agent_codex",
    description: "Run local Codex CLI in an rw folder.",
    inputSchema: {
      type: "object",
      properties: { task: { type: "string" }, cwd: { type: "string" } },
      required: ["task", "cwd"],
    },
  },
  kind: "agent",
  readonly: false,
};

const SAMPLE_WIN_ONLY: ToolDescriptor = {
  def: {
    name: "run_exec",
    description: "Execute allowlisted local command without shell.",
    inputSchema: {
      type: "object",
      properties: { cmd: { type: "string" }, cwd: { type: "string" } },
      required: ["cmd", "cwd"],
    },
  },
  kind: "run",
  readonly: false,
};

describe("Gate G-net Hub DO (workerd + SQLite + WebSocket Hibernation)", () => {
  it("1. verifies Ed25519 challenge-response and rejects tampered signatures & wrong hub_id", async () => {
    const hubName = "test-auth-1";
    const stub = env.HUB_DO.get(env.HUB_DO.idFromName(hubName));
    const identity = await generateEd25519Identity();
    const attacker = await generateEd25519Identity();

    await stub.registerMachine({
      id: "m_mbp_auth",
      name: "mbp",
      pubkey: identity.pubkeyB64Url,
      platform: "macos",
    });

    // 1a. Wrong hub_id rejected on hello
    const badHub = await openHubSocket(hubName, "/ws/node");
    badHub.sendFrame({
      t: "hello",
      m: "m_mbp_auth",
      hub_id: "hub_wrong",
      platform: "macos",
      node_version: "0.1.0",
    });
    const badHubClose = await badHub.waitClose();
    expect(badHubClose.code).toBe(1008);

    // 1b. Tampered Ed25519 signature rejected on auth
    const badSig = await openHubSocket(hubName, "/ws/node");
    badSig.sendFrame({
      t: "hello",
      m: "m_mbp_auth",
      hub_id: DEFAULT_HUB_ID,
      platform: "macos",
      node_version: "0.1.0",
    });
    const challenge = await badSig.nextFrame();
    expect(challenge.t).toBe("challenge");
    if (challenge.t !== "challenge") throw new Error("expected challenge");
    const forgedSig = await signEd25519Challenge(attacker.privateKey, challenge.nonce, "m_mbp_auth", DEFAULT_HUB_ID);
    badSig.sendFrame({ t: "auth", sig: forgedSig });
    const badSigClose = await badSig.waitClose();
    expect(badSigClose.code).toBe(1008);

    const state = await stub.getState();
    expect(state.securityEvents.map((e) => e.event_type)).toContain("hub_id_mismatch");
    expect(state.securityEvents.map((e) => e.event_type)).toContain("auth_signature_invalid");
    expect(state.onlineMachines).toEqual([]);
  });

  it("2. enforces strict identity binding (forged m drops connection & logs security event)", async () => {
    const hubName = "test-forgery-2";
    const stub = env.HUB_DO.get(env.HUB_DO.idFromName(hubName));

    const mbp = await connectAndAuthenticateNode({
      hubName,
      machineId: "m_mbp_01",
      machineName: "mbp",
      platform: "macos",
      tools: [SAMPLE_SCREEN_TOOL, SAMPLE_FS_READ],
    });
    const win = await connectAndAuthenticateNode({
      hubName,
      machineId: "m_win_02",
      machineName: "win",
      platform: "windows",
      tools: [SAMPLE_SCREEN_TOOL, SAMPLE_FS_READ],
    });

    // mbp tries to spoof m_win_02 in a status frame
    mbp.client.sendFrame({
      t: "status",
      m: "m_win_02",
      paused: false,
      tools_hash: "sha256:spoofed",
      tools: [],
    });

    const closeEvt = await mbp.client.waitClose();
    expect(closeEvt.code).toBe(1008);
    expect(closeEvt.reason).toBe("identity_mismatch");

    const state = await stub.getState();
    expect(state.onlineMachines).toEqual(["m_win_02"]);
    expect(state.securityEvents.some((e) => e.event_type === "identity_forgery" && e.machine_id === "m_mbp_01")).toBe(
      true,
    );

    // Unexpected result for unknown call_id on win is discarded & logged (socket stays open)
    win.client.sendFrame({
      t: "result",
      m: "m_win_02",
      id: "run_fake:tc_999",
      status: "ok",
      ms: 5,
    });
    await new Promise((r) => setTimeout(r, 30));
    const stateAfter = await stub.getState();
    expect(stateAfter.securityEvents.some((e) => e.event_type === "unexpected_result")).toBe(true);
    expect(stateAfter.onlineMachines).toEqual(["m_win_02"]);

    win.client.close();
  });

  it("3. deduplicates tool_sets, assembles union tools with machine param (no enum) + (only: ...) annotations, and strips cua_/machine on dispatch", async () => {
    const hubName = "test-union-3";
    const stub = env.HUB_DO.get(env.HUB_DO.idFromName(hubName));

    // Step A: both nodes report the exact same tool set -> 1 deduplicated row in tool_sets
    const sharedTools = [SAMPLE_SCREEN_TOOL, SAMPLE_FS_READ];
    const mbp = await connectAndAuthenticateNode({
      hubName,
      machineId: "m_mbp_u",
      machineName: "mbp",
      platform: "macos",
      tools: sharedTools,
    });
    const win = await connectAndAuthenticateNode({
      hubName,
      machineId: "m_win_u",
      machineName: "win",
      platform: "windows",
      tools: sharedTools,
    });

    const dedupState = await stub.getState();
    expect(dedupState.toolSets.length).toBe(1);
    expect(dedupState.machines.every((m) => m.tools_hash === dedupState.toolSets[0]!.hash)).toBe(true);

    // Step B: settings change on mbp (+agent_codex) and win (+run_exec) -> refresh tool_sets
    const mbpTools = [...sharedTools, SAMPLE_AGENT_CODEX];
    const winTools = [...sharedTools, SAMPLE_WIN_ONLY];
    mbp.client.sendFrame({
      t: "status",
      m: "m_mbp_u",
      paused: false,
      tools_hash: `sha256:${await sha256Hex(JSON.stringify(mbpTools))}`,
      tools: mbpTools,
    });
    win.client.sendFrame({
      t: "status",
      m: "m_win_u",
      paused: false,
      tools_hash: `sha256:${await sha256Hex(JSON.stringify(winTools))}`,
      tools: winTools,
    });
    await new Promise((r) => setTimeout(r, 40));

    const union = await hubGetJson<{
      promptLine: string;
      tools: Array<{
        name: string;
        wireName: string;
        availableOn: string[];
        description: string;
        inputSchema: Record<string, unknown>;
      }>;
    }>(stub, "/api/tools?bot=bot_main&default_machine=mbp");
    const byName = new Map(union.tools.map((t) => [t.name, t]));

    // Screen tool prefixed with cua_
    const cuaClick = byName.get("cua_click")!;
    expect(cuaClick).toBeDefined();
    expect(cuaClick.wireName).toBe("click");
    expect(cuaClick.availableOn).toEqual(["mbp", "win"]);
    expect(cuaClick.description).not.toContain("(only:");
    const machineProp = (cuaClick.inputSchema.properties as Record<string, Record<string, unknown>>).machine!;
    expect(machineProp.type).toBe("string");
    // v7 §6.3: NO dynamic enum on machine parameter
    expect(machineProp.enum).toBeUndefined();

    // Partial tools carry `(only: mbp)` and `(only: win)`
    expect(byName.get("agent_codex")!.description).toContain("(only: mbp)");
    expect(byName.get("run_exec")!.description).toContain("(only: win)");

    // Prompt status line derived solely from tool_sets
    expect(union.promptLine).toContain("`mbp` (macOS, online; screen · file read · codex)");
    expect(union.promptLine).toContain("`win` (Windows, online; screen · file read · commands)");
    expect(union.promptLine).toContain("default `mbp`");

    // Dispatch parallel calls across mbp and win, verifying cua_ & machine stripping
    const mbpCallPromise = hubPostJson<{ ok: boolean; code?: string; result?: ResultFrame }>(stub, "/api/call", {
      bot: "bot_main",
      toolName: "cua_click",
      arguments: { machine: "mbp", x: 100, y: 200 },
      callId: "run_par:tc_mbp",
      deadlineMs: 60_000,
    });
    const winCallPromise = hubPostJson<{ ok: boolean; code?: string; result?: ResultFrame }>(stub, "/api/call", {
      bot: "bot_main",
      toolName: "run_exec",
      arguments: { machine: "win", cmd: "git", cwd: "proj:/" },
      callId: "run_par:tc_win",
    });

    const [mbpWire, winWire] = await Promise.all([mbp.client.nextFrame(), win.client.nextFrame()]);
    expect(mbpWire.t).toBe("call");
    expect(winWire.t).toBe("call");
    if (mbpWire.t === "call") {
      expect(mbpWire.m).toBe("m_mbp_u");
      expect(mbpWire.mcp.params.name).toBe("click"); // cua_ stripped!
      expect(mbpWire.mcp.params.arguments).toEqual({ x: 100, y: 200 }); // machine stripped!
      mbp.client.sendFrame({
        t: "result",
        m: "m_mbp_u",
        id: mbpWire.id,
        status: "ok",
        ms: 14,
        mcp: { jsonrpc: "2.0", id: mbpWire.mcp.id, result: { content: [{ type: "text", text: "clicked_mbp" }] } },
      });
    }
    if (winWire.t === "call") {
      expect(winWire.m).toBe("m_win_u");
      expect(winWire.mcp.params.name).toBe("run_exec");
      expect(winWire.mcp.params.arguments).toEqual({ cmd: "git", cwd: "proj:/" });
      win.client.sendFrame({
        t: "result",
        m: "m_win_u",
        id: winWire.id,
        status: "ok",
        ms: 21,
        mcp: { jsonrpc: "2.0", id: winWire.mcp.id, result: { content: [{ type: "text", text: "git_ok_win" }] } },
      });
    }

    const [mbpRes, winRes] = await Promise.all([mbpCallPromise, winCallPromise]);
    expect(mbpRes.ok).toBe(true);
    expect(winRes.ok).toBe(true);

    // Calling mbp-only tool on win returns tool_unavailable
    const wrongTarget = await hubPostJson<{ ok: boolean; code?: string }>(stub, "/api/call", {
      bot: "bot_main",
      toolName: "agent_codex",
      arguments: { machine: "win", task: "hi", cwd: "proj:/" },
    });
    expect(wrongTarget.ok).toBe(false);
    expect(wrongTarget.code).toBe("tool_unavailable");

    mbp.client.close();
    win.client.close();
  });

  it("4. fails fast on offline machine and isolates revocation to target node only", async () => {
    const hubName = "test-offline-revoke-4";
    const stub = env.HUB_DO.get(env.HUB_DO.idFromName(hubName));

    const mbp = await connectAndAuthenticateNode({
      hubName,
      machineId: "m_mbp_r",
      machineName: "mbp",
      platform: "macos",
      tools: [SAMPLE_SCREEN_TOOL],
    });
    const win = await connectAndAuthenticateNode({
      hubName,
      machineId: "m_win_r",
      machineName: "win",
      platform: "windows",
      tools: [SAMPLE_SCREEN_TOOL],
    });

    // Disconnect win -> immediate fail-fast machine_offline carrying online list [mbp]
    win.client.close();
    await new Promise((r) => setTimeout(r, 40));

    const offlineResp = await hubPostJson<{ ok: boolean; code?: string; onlineMachines?: string[] }>(
      stub,
      "/api/call",
      {
        bot: "bot_main",
        toolName: "cua_click",
        arguments: { machine: "win", x: 1, y: 2 },
      },
    );
    expect(offlineResp.ok).toBe(false);
    expect(offlineResp.code).toBe("machine_offline");
    expect(offlineResp.onlineMachines).toEqual(["mbp"]);

    // Reconnect win, then revoke win while a call is in flight -> only win is dropped
    const win2 = await openHubSocket(hubName, "/ws/node");
    win2.sendFrame({
      t: "hello",
      m: "m_win_r",
      hub_id: DEFAULT_HUB_ID,
      platform: "windows",
      node_version: "0.1.0",
    });
    const ch = await win2.nextFrame();
    if (ch.t !== "challenge") throw new Error("expected challenge");
    win2.sendFrame({
      t: "auth",
      sig: await signEd25519Challenge(win.privateKey, ch.nonce, "m_win_r", DEFAULT_HUB_ID),
    });
    await new Promise((r) => setTimeout(r, 30));

    const inFlight = hubPostJson<{ ok: boolean; code?: string }>(stub, "/api/call", {
      bot: "bot_main",
      toolName: "cua_click",
      arguments: { machine: "win", x: 5, y: 5 },
      callId: "run_rev:tc_1",
      waitMs: 5000,
    });
    const delivered = await win2.nextFrame();
    expect(delivered.t).toBe("call");

    const revokeRes = await stub.revokeMachine("m_win_r");
    expect(revokeRes.ok).toBe(true);
    expect(revokeRes.disconnected).toBe(true);

    const revokedFrame = await win2.nextFrame();
    expect(revokedFrame).toEqual({ t: "revoked", m: "m_win_r" });
    const winClose = await win2.waitClose();
    expect(winClose.code).toBe(1008);

    const inFlightOutcome = await inFlight;
    expect(inFlightOutcome.ok).toBe(false);
    expect(inFlightOutcome.code).toBe("revoked");

    // mbp remains connected and healthy
    const state = await stub.getState();
    expect(state.onlineMachines).toEqual(["m_mbp_r"]);
    expect(state.machines.find((m) => m.id === "m_win_r")?.pubkey).toBeNull();
    expect(state.machines.find((m) => m.id === "m_win_r")?.state).toBe("revoked");

    mbp.client.close();
  });

  it("5. verifies DO WebSocket Hibernation setWebSocketAutoResponse does NOT invoke webSocketMessage on idle ping", async () => {
    const hubName = "test-hibernation-5";
    const stub = env.HUB_DO.get(env.HUB_DO.idFromName(hubName));

    const mbp = await connectAndAuthenticateNode({
      hubName,
      machineId: "m_mbp_h",
      machineName: "mbp",
      platform: "macos",
      tools: [SAMPLE_SCREEN_TOOL],
    });

    const before = await stub.getState();
    expect(before.autoResponse).toEqual({
      request: AUTO_PING_REQUEST,
      response: AUTO_PONG_RESPONSE,
    });
    const wakeupsBefore = before.metrics.ws_message_wakeups ?? 0;
    const pingWakeupsBefore = before.metrics.ws_ping_wakeups ?? 0;

    // Send 5 exact-match `{"t":"ping"}` frames (no ts) -> must be answered by auto-response with 0 DO wakeups!
    for (let i = 0; i < 5; i += 1) {
      mbp.client.send(AUTO_PING_REQUEST);
      const reply = await mbp.client.nextMessage();
      expect(reply).toBe(AUTO_PONG_RESPONSE);
    }

    const afterAuto = await stub.getState();
    expect(afterAuto.metrics.ws_message_wakeups ?? 0).toBe(wakeupsBefore);
    expect(afterAuto.metrics.ws_ping_wakeups ?? 0).toBe(pingWakeupsBefore);

    // Send 2 timestamped `{"t":"ping","ts":...}` frames -> CANNOT match static auto-response, DOES wake DO!
    for (let i = 0; i < 2; i += 1) {
      const ts = 1797600000000 + i;
      mbp.client.sendFrame({ t: "ping", ts });
      const pong = await mbp.client.nextFrame();
      expect(pong).toEqual({ t: "pong", ts });
    }

    const afterTs = await stub.getState();
    expect((afterTs.metrics.ws_message_wakeups ?? 0) - wakeupsBefore).toBe(2);
    expect((afterTs.metrics.ws_ping_wakeups ?? 0) - pingWakeupsBefore).toBe(2);

    console.log(
      `[G-net Hibernation] 5x static '{"t":"ping"}' -> 0 webSocketMessage wakeups; 2x '{"t":"ping","ts":...}' -> 2 webSocketMessage wakeups`,
    );

    mbp.client.close();
  });

  it("6. measures Cloudflare workerd WebSocket single-message ceiling (including 1 MiB raw PNG -> ~1.33 MiB base64 JSON frame)", async () => {
    const hubName = "test-payload-6";
    const stub = env.HUB_DO.get(env.HUB_DO.idFromName(hubName));
    const probe = await openHubSocket(hubName, "/ws/payload-probe");

    // Exact base64 size of 1 MiB (1,048,576 bytes) raw PNG = ceil(1048576 / 3) * 4 = 1,398,104 chars.
    const oneMibBase64Len = Math.ceil(1_048_576 / 3) * 4;
    const sizes = [
      { label: "512 KiB", bytes: 512 * 1024 },
      { label: "1,000,000 B (1 MB decimal)", bytes: 1_000_000 },
      { label: "1 MiB (1,048,576 B)", bytes: 1_048_576 },
      { label: "1.05 MiB (1,101,004 B)", bytes: 1_101_004 },
      { label: "1 MiB PNG base64 JSON (~1.33 MiB)", bytes: oneMibBase64Len + 256 },
      { label: "2 MiB (2,097,152 B)", bytes: 2 * 1024 * 1024 },
      { label: "4 MiB (4,194,304 B)", bytes: 4 * 1024 * 1024 },
      { label: "16 MiB (16,777,216 B)", bytes: 16 * 1024 * 1024 },
    ];

    const results: Array<{ label: string; bytes: number; clientToDo: string; doToClient: string }> = [];
    for (const item of sizes) {
      const payload = "x".repeat(item.bytes);
      probe.send(payload);
      const ack = JSON.parse(await probe.nextMessage(10_000)) as { ok: boolean; bytes: number };
      expect(ack.ok).toBe(true);
      expect(ack.bytes).toBe(item.bytes);

      // Test DO -> client direction for <= 4 MiB
      let doToClient = "skipped";
      if (item.bytes <= 4 * 1024 * 1024) {
        probe.send(JSON.stringify({ sendBytes: item.bytes }));
        const echoed = await probe.nextMessage(10_000);
        expect(echoed.length).toBe(item.bytes);
        doToClient = "PASS";
      }
      results.push({ label: item.label, bytes: item.bytes, clientToDo: "PASS", doToClient });
    }
    probe.close();

    // Also test an authentic 1 MiB raw PNG base64 wrapped inside a real thin-envelope ResultFrame through HubDO!
    const mbp = await connectAndAuthenticateNode({
      hubName,
      machineId: "m_mbp_big",
      machineName: "mbp",
      platform: "macos",
      tools: [SAMPLE_SCREEN_TOOL],
    });
    const callPromise = hubPostJson<{ ok: boolean; result: ResultFrame }>(stub, "/api/call", {
      bot: "bot_main",
      toolName: "cua_click",
      arguments: { machine: "mbp", x: 10, y: 20 },
      callId: "run_shot:tc_1",
      waitMs: 10_000,
    });
    const wireCall = await mbp.client.nextFrame();
    expect(wireCall.t).toBe("call");
    if (wireCall.t === "call") {
      const fakePngBase64 = "A".repeat(oneMibBase64Len);
      const resultFrame: ResultFrame = {
        t: "result",
        m: "m_mbp_big",
        id: wireCall.id,
        status: "ok",
        ms: 142,
        mcp: {
          jsonrpc: "2.0",
          id: wireCall.mcp.id,
          result: {
            content: [{ type: "image", mimeType: "image/png", data: fakePngBase64 }],
          },
        },
      };
      const serialized = serializeFrame(resultFrame);
      expect(serialized.length).toBeGreaterThan(1_398_104);
      mbp.client.send(serialized);
      const completed = (await callPromise) as { ok: boolean; result: ResultFrame };
      expect(completed.ok).toBe(true);
      expect(completed.result.status).toBe("ok");
      console.log(
        `[G-net Payload] Authentic 1 MiB PNG ResultFrame JSON (${serialized.length.toLocaleString()} bytes) delivered end-to-end through HubDO`,
      );
    }
    mbp.client.close();

    console.log("[G-net Payload Sweep]", JSON.stringify(results));
  });

  it("7. measures real 63-tool cua-driver union schema bytes and token counts across 2 machines", async () => {
    const cuaList = rawCuaTools as Array<
      McpToolDefinition & {
        annotations?: { readOnlyHint?: boolean };
        outputSchema?: Record<string, unknown>;
      }
    >;
    expect(cuaList.length).toBe(63);

    const raw63Json = JSON.stringify(cuaList);
    const raw63Stats = estimateSchemaTokens(raw63Json);

    const toDescriptor = (tool: (typeof cuaList)[number]): ToolDescriptor => ({
      def: tool,
      kind: "screen",
      readonly: tool.annotations?.readOnlyHint === true,
    });

    const filtered60 = cuaList.filter((t) => !FILTERED_CUA_TOOLS.has(t.name)).map(toDescriptor);
    expect(filtered60.length).toBe(60);

    // Isolated 60-screen baseline (model-facing only, BEFORE adding cua_ / machine / only:)
    const raw60ModelOnlyStats = estimateSchemaTokens(
      JSON.stringify(
        filtered60.map((t) => ({
          name: t.def.name,
          description: t.def.description ?? "",
          inputSchema: t.def.inputSchema,
        })),
      ),
    );
    const union60ScreenOnly = assembleUnionTools(
      [
        { id: "m_mbp", name: "mbp", platform: "macos", online: true, paused: false, lastSeen: Date.now(), tools: filtered60 },
        { id: "m_win", name: "win", platform: "windows", online: true, paused: false, lastSeen: Date.now() - 1000, tools: filtered60.slice(0, 58) },
      ],
      { defaultMachineName: "mbp", stripNonModelFields: true, maxDescriptionBytes: 100_000 },
    );
    const union60ModelOnlyStats = estimateSchemaTokens(
      JSON.stringify(
        union60ScreenOnly.map((t) => ({ name: t.name, description: t.description, inputSchema: t.inputSchema })),
      ),
    );
    const unionOverheadDelta = {
      bytes: union60ModelOnlyStats.bytes - raw60ModelOnlyStats.bytes,
      charsPer4: union60ModelOnlyStats.charsPer4 - raw60ModelOnlyStats.charsPer4,
      jsonBpeEstimate: union60ModelOnlyStats.jsonBpeEstimate - raw60ModelOnlyStats.jsonBpeEstimate,
      perToolBytes: Number(((union60ModelOnlyStats.bytes - raw60ModelOnlyStats.bytes) / 60).toFixed(1)),
    };

    const nativeCommon: ToolDescriptor[] = [
      {
        def: {
          name: "fs_list",
          description: "List permitted folders or entries inside an alias:/path.",
          inputSchema: { type: "object", properties: { path: { type: "string" } } },
        },
        kind: "fs",
        readonly: true,
      },
      SAMPLE_FS_READ,
      {
        def: {
          name: "fs_write",
          description: "Write UTF-8 text to a file inside an rw permitted folder (<= 1 MiB).",
          inputSchema: {
            type: "object",
            properties: { path: { type: "string" }, content: { type: "string" } },
            required: ["path", "content"],
          },
        },
        kind: "fs",
        readonly: false,
      },
      SAMPLE_WIN_ONLY,
    ];

    const mbpView: MachineToolView = {
      id: "m_mbp",
      name: "mbp",
      platform: "macos",
      online: true,
      paused: false,
      lastSeen: Date.now(),
      tools: [...filtered60, ...nativeCommon, SAMPLE_AGENT_CODEX],
    };

    // Simulate win having 58 overlapping screen tools (e.g. minus 2 macOS-specific tools) + fs + run_exec (no codex)
    const winView: MachineToolView = {
      id: "m_win",
      name: "win",
      platform: "windows",
      online: true,
      paused: false,
      lastSeen: Date.now() - 1000,
      tools: [...filtered60.slice(0, 58), ...nativeCommon],
    };

    const sanitizeStats = sanitizeReportedTools(filtered60);
    // Important finding: 18 of 63 real cua-driver descriptions exceed v7 §9.2's 1 KB cap!
    expect(sanitizeStats.truncatedCount).toBeGreaterThan(0);

    // Case A: Verbatim 2-machine union (keeping outputSchema + unlimited descriptions)
    const unionVerbatim = assembleUnionTools([mbpView, winView], {
      defaultMachineName: "mbp",
      stripNonModelFields: false,
      maxDescriptionBytes: 100_000,
    });
    const verbatimStats = estimateSchemaTokens(
      JSON.stringify(
        unionVerbatim.map((t) => ({
          name: t.name,
          description: t.description,
          inputSchema: t.inputSchema,
          ...(t.extra ?? {}),
        })),
      ),
    );

    // Case B: Model-facing fields only (strip outputSchema & annotations, full descriptions)
    const unionModelOnly = assembleUnionTools([mbpView, winView], {
      defaultMachineName: "mbp",
      stripNonModelFields: true,
      maxDescriptionBytes: 100_000,
    });
    const modelOnlyStats = estimateSchemaTokens(
      JSON.stringify(unionModelOnly.map((t) => ({ name: t.name, description: t.description, inputSchema: t.inputSchema }))),
    );

    // Case C: Model-facing + v7 §9.2 1 KB description cap
    const unionCapped1k = assembleUnionTools([mbpView, winView], {
      defaultMachineName: "mbp",
      stripNonModelFields: true,
      maxDescriptionBytes: 1024,
    });
    const capped1kStats = estimateSchemaTokens(
      JSON.stringify(unionCapped1k.map((t) => ({ name: t.name, description: t.description, inputSchema: t.inputSchema }))),
    );

    // Case D: Compact schema (model-facing + 256 B description cap + strip nested property descriptions)
    const unionCompact = assembleUnionTools([mbpView, winView], {
      defaultMachineName: "mbp",
      stripNonModelFields: true,
      maxDescriptionBytes: 256,
      compactPropertyDescriptions: true,
    });
    const compactStats = estimateSchemaTokens(
      JSON.stringify(unionCompact.map((t) => ({ name: t.name, description: t.description, inputSchema: t.inputSchema }))),
    );

    // Case E: Curated core subset (16 core screen tools + 5 native tools + 1 expand_tools stub)
    const coreScreenNames = new Set([
      "get_desktop_state",
      "get_window_state",
      "list_apps",
      "list_windows",
      "launch_app",
      "bring_to_front",
      "click",
      "double_click",
      "right_click",
      "type_text",
      "press_key",
      "hotkey",
      "scroll",
      "drag",
      "clipboard_read",
      "clipboard_write",
    ]);
    const coreSubset = unionCapped1k.filter(
      (t) => t.kind !== "screen" || coreScreenNames.has(t.wireName),
    );
    const coreStats = estimateSchemaTokens(
      JSON.stringify(coreSubset.map((t) => ({ name: t.name, description: t.description, inputSchema: t.inputSchema }))),
    );

    expect(unionCapped1k.length).toBe(65); // 60 screen + 5 native
    expect(capped1kStats.bytes).toBeLessThan(verbatimStats.bytes);
    expect(compactStats.bytes).toBeLessThan(capped1kStats.bytes);

    // Verify rewriteToolCallForNode strips cua_ and machine cleanly on a real cua tool
    const rewrite = rewriteToolCallForNode(
      "cua_get_desktop_state",
      { machine: "mbp", max_image_dimension: 1600 },
      [mbpView, winView],
      "mbp",
    );
    expect(rewrite.ok).toBe(true);
    if (rewrite.ok) {
      expect(rewrite.wireToolName).toBe("get_desktop_state");
      expect(rewrite.wireArguments).toEqual({ max_image_dimension: 1600 });
    }

    console.log(
      "[G-net Schema Tokens]",
      JSON.stringify(
        {
          raw63: raw63Stats,
          raw60ModelOnly: raw60ModelOnlyStats,
          union60ModelOnly: union60ModelOnlyStats,
          unionOverheadDelta60Tools: unionOverheadDelta,
          descriptionsOver1KB: sanitizeStats.truncatedCount,
          unionCount: unionCapped1k.length,
          verbatimUnion: verbatimStats,
          modelOnlyUnion: modelOnlyStats,
          capped1kUnion: capped1kStats,
          compactUnion: compactStats,
          core21Subset: { count: coreSubset.length, ...coreStats },
        },
        null,
        2,
      ),
    );
  });

  it("8. exposes Worker HTTP /healthz routing through SELF", async () => {
    const resp = await SELF.fetch("https://hub.example.test/healthz");
    expect(resp.status).toBe(200);
    const body = (await resp.json()) as { ok: boolean; hubId: string };
    expect(body.ok).toBe(true);
    expect(body.hubId).toBe(DEFAULT_HUB_ID);
  });
});
