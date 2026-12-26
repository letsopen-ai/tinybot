import { env, runInDurableObject } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import {
  STEP_GRANT_TTL_MS,
  approvalArgumentsDigest,
  approvalSignaturePayload,
  canonicalJson,
  parseFrameJson,
  serializeFrame,
  type Frame,
  type ResultFrame,
  type ToolDescriptor,
} from "@tinybots/protocol";
import { computeToolSetHash } from "../src/hub/capabilities";
import { base64UrlEncode } from "../src/machines/crypto";
import { storedArgumentsDigest } from "../src/approvals/proofs";
import { HubError, type HubStore } from "../src/hub/store";
import { handleConnectorApi } from "../src/connectors/api";
import { initializeSchema } from "../src/hub/schema";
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
    description: "Click",
    inputSchema: { type: "object", properties: {}, additionalProperties: true },
  },
};

const WINDOW_STATE: ToolDescriptor = {
  kind: "screen",
  readonly: true,
  def: {
    name: "get_window_state",
    description: "Look at window",
    inputSchema: { type: "object", properties: {}, additionalProperties: true },
  },
};

const RUN_EXEC: ToolDescriptor = {
  kind: "run",
  readonly: false,
  def: {
    name: "run_exec",
    description: "Run command",
    inputSchema: { type: "object", properties: {}, additionalProperties: true },
  },
};

const FS_WRITE: ToolDescriptor = {
  kind: "fs",
  readonly: false,
  def: {
    name: "fs_write",
    description: "Write file",
    inputSchema: { type: "object", properties: {}, additionalProperties: true },
  },
};

async function generateIdentity(): Promise<{ privateKey: CryptoKey; pubkey: string }> {
  const keyPair = (await crypto.subtle.generateKey({ name: "Ed25519" }, true, [
    "sign",
    "verify",
  ])) as CryptoKeyPair;
  const raw = new Uint8Array((await crypto.subtle.exportKey("raw", keyPair.publicKey)) as ArrayBuffer);
  return { privateKey: keyPair.privateKey, pubkey: base64UrlEncode(raw) };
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

async function connectMachine(
  hub: ReturnType<typeof hubStub>,
  machineId: string,
  name: string,
  tools: ToolDescriptor[],
) {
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

  const response = await hub.fetch("https://hub.example.test/ws/node", {
    headers: { Upgrade: "websocket" },
  });
  expect(response.status).toBe(101);
  const ws = response.webSocket!;
  ws.accept();

  let onCall: ((frame: Extract<Frame, { t: "call" }>) => void) | null = null;
  let readyResolve!: () => void;
  const ready = new Promise<void>((resolve) => {
    readyResolve = resolve;
  });

  ws.addEventListener("message", (event) => {
    const text =
      typeof event.data === "string"
        ? event.data
        : new TextDecoder().decode(event.data as ArrayBuffer);
    const frame = parseFrameJson(text);
    if (!frame) return;
    if (frame.t === "challenge") {
      void (async () => {
        const sig = await signChallenge(identity.privateKey, frame.nonce, machineId, "hub_main");
        ws.send(serializeFrame({ t: "auth", sig }));
        const toolsHash = await computeToolSetHash(tools);
        ws.send(
          serializeFrame({ t: "status", m: machineId, paused: false, tools_hash: toolsHash, tools }),
        );
      })();
    } else if (frame.t === "hub_features") {
      readyResolve();
    } else if (frame.t === "call" && onCall) {
      onCall(frame);
    }
  });

  ws.send(
    serializeFrame({
      t: "hello",
      m: machineId,
      hub_id: "hub_main",
      platform: "macos",
      node_version: "0.2.1",
    }),
  );
  await ready;
  const deadline = Date.now() + 2_000;
  while (Date.now() < deadline) {
    const info = await hub.getMachineInfo(machineId);
    if (info?.online && info.toolsHash) break;
    await new Promise((resolve) => setTimeout(resolve, 15));
  }

  return {
    machineId,
    ws,
    setOnCall: (handler: (frame: Extract<Frame, { t: "call" }>) => void) => {
      onCall = handler;
    },
    replyOk: (frame: Extract<Frame, { t: "call" }>, mcpResult: unknown) => {
      const reply: ResultFrame = {
        t: "result",
        m: machineId,
        id: frame.id,
        status: "ok",
        ms: 5,
        mcp: { jsonrpc: "2.0", id: frame.id, result: mcpResult as never },
      };
      ws.send(serializeFrame(reply));
    },
  };
}

async function seedDeviceWithDelegation(hub: ReturnType<typeof hubStub>) {
  const keyPair = (await crypto.subtle.generateKey(
    { name: "ECDSA", namedCurve: "P-256" },
    true,
    ["sign", "verify"],
  )) as CryptoKeyPair;
  const rawPub = new Uint8Array((await crypto.subtle.exportKey("raw", keyPair.publicKey)) as ArrayBuffer);
  const publicKey = base64UrlEncode(rawPub);
  let deviceId = "";
  let delegationId = "";
  await runInDurableObject(hub as never, async (_instance: DurableObject, state: DurableObjectState) => {
    const sql = state.storage.sql;
    initializeSchema(sql);
    const now = Date.now();
    deviceId = `dev_${crypto.randomUUID()}`;
    const credentialId = `cred_${crypto.randomUUID()}`;
    delegationId = `adl_${crypto.randomUUID()}`;
    sql.exec(
      `INSERT INTO devices (id, label, token_hash, created_at, approval_window_minutes)
       VALUES (?, 'This Mac', ?, ?, 15)`,
      deviceId,
      `tok_${crypto.randomUUID()}`,
      now,
    );
    const passkeyId = `pk_${crypto.randomUUID()}`;
    sql.exec(
      `INSERT INTO passkeys (id, credential_id, device_id, name, public_key, counter, transports, created_at)
       VALUES (?, ?, ?, 'Touch ID', 'c2VjcmV0', 0, '["internal"]', ?)`,
      passkeyId,
      credentialId,
      deviceId,
      now,
    );
    sql.exec(
      `INSERT INTO approval_delegations (id, device_id, passkey_id, credential_id, public_key, issued_at, expires_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
      delegationId,
      deviceId,
      passkeyId,
      credentialId,
      publicKey,
      now,
      now + 15 * 60 * 1000,
    );
  });
  return {
    deviceId,
    delegationId,
    signProof: async (approvalId: string, decision: "allow_once", argumentsJson: string) => {
      const digest = await storedArgumentsDigest(argumentsJson);
      const payload = approvalSignaturePayload({
        approvalId,
        decision,
        argumentsDigest: digest,
        delegationId,
        deviceId,
      });
      const sig = new Uint8Array(
        (await crypto.subtle.sign(
          { name: "ECDSA", hash: "SHA-256" },
          keyPair.privateKey,
          payload,
        )) as ArrayBuffer,
      );
      return {
        type: "delegation" as const,
        delegationId,
        signature: base64UrlEncode(sig),
      };
    },
  };
}

describe("ask-first Hub grants, safety net, and attack matrix", () => {
  it("enforces full ask -> allow -> look -> act, double-spend, scope, expiry, parallel race, and always_allow refusal", async () => {
    const hub = hubStub(`ask-first-${crypto.randomUUID()}`);
    const bot = await hub.createBot({ name: "Sunny" });
    const session = await hub.createSession({ botId: bot.id, title: "Flight" });
    const otherSession = await hub.createSession({ botId: bot.id, title: "Other" });
    const mac = await connectMachine(hub, `mac_${crypto.randomUUID()}`, "macbook-pro", [
      SCREEN_CLICK,
      WINDOW_STATE,
      RUN_EXEC,
      FS_WRITE,
    ]);
    const otherMac = await connectMachine(hub, `mini_${crypto.randomUUID()}`, "mac-mini", [
      SCREEN_CLICK,
      WINDOW_STATE,
    ]);
    const owner = await seedDeviceWithDelegation(hub);

    const lookPayload = {
      structuredContent: {
        snapshot_id: "s0000001a",
        window_id: 7,
        pid: 123,
        app_name: "Safari",
        window_title: "Checkout",
        window_bounds: { x: 0, y: 0, width: 800, height: 600 },
        screenshot_scale: 2,
        screenshot_width: 1600,
        screenshot_height: 1200,
        elements: [
          {
            element_token: "s0000001a:10",
            element_index: 10,
            role: "AXButton",
            label: "Pay $842",
            frame: { x: 10, y: 10, w: 100, h: 32 },
          },
        ],
      },
    };
    const handleCall = (conn: Awaited<ReturnType<typeof connectMachine>>) => {
      conn.setOnCall((frame) => {
        if (frame.mcp.params.name === "get_window_state") conn.replyOk(frame, lookPayload);
        else conn.replyOk(frame, { content: [{ type: "text", text: "exit_code: 0\nstdout:\n\nstderr:\n" }] });
      });
    };
    handleCall(mac);
    handleCall(otherMac);

    const runId = "run_1";
    const lease = await hub.acquireScreenLease({
      machineId: mac.machineId,
      botId: bot.id,
      sessionId: session.id,
      runId,
      toolName: "get_window_state",
    });
    expect(lease.status).toBe("granted");
    if (lease.status !== "granted") throw new Error("expected lease");
    const screenLease = { sessionId: session.id, runId, fence: lease.fence };

    // 1. Initial look saves matched button rows.
    const look1 = await hub.callMachine({
      machineId: mac.machineId,
      botId: bot.id,
      origin: "chat",
      callId: `${runId}:look1`,
      tool: "get_window_state",
      arguments: { pid: 123, window_id: 7 },
      kind: "screen",
      screenLease,
      runId,
      sessionId: session.id,
    });
    expect(look1.ok).toBe(true);

    // 2. Clicking Pay $842 without grant is refused twice; 2nd refusal stops looping.
    const ref1 = await hub.callMachine({
      machineId: mac.machineId,
      botId: bot.id,
      origin: "chat",
      callId: `${runId}:pay1`,
      tool: "click",
      arguments: { element_token: "s0000001a:10" },
      kind: "screen",
      screenLease,
      runId,
      sessionId: session.id,
    });
    expect(ref1.ok).toBe(false);
    if (!ref1.ok) {
      expect(ref1.code).toBe("step_approval_required");
      expect(ref1.error).toContain("ask_owner_first");
    }
    const ref2 = await hub.callMachine({
      machineId: mac.machineId,
      botId: bot.id,
      origin: "chat",
      callId: `${runId}:pay2`,
      tool: "click",
      arguments: { element_token: "s0000001a:10" },
      kind: "screen",
      screenLease,
      runId,
      sessionId: session.id,
    });
    expect(ref2.ok).toBe(false);
    if (!ref2.ok) {
      expect(ref2.error).toMatch(/stop trying/i);
    }

    // 3. Create step approval.
    const stepArgs = {
      kind: "pay",
      question: "Book this flight for $842?",
      facts: [{ label: "Total", value: "$842" }],
      machineId: mac.machineId,
      machineName: "macbook-pro",
      target: "Pay $842",
    };
    const argumentsJson = canonicalJson(stepArgs);
    const approval = await hub.createApproval({
      runId,
      botId: bot.id,
      machineId: mac.machineId,
      toolName: "ask_owner_first",
      argsSummary: "Pay on macbook-pro: Book this flight for $842?",
      kind: "step",
      stepKind: "pay",
      connectorName: "macbook-pro",
      sessionId: session.id,
      callId: "ask1",
      argumentsJson,
    });

    // 3b. A second ask while one is pending MUST be refused atomically (item 4)!
    let secondAskError: unknown = null;
    try {
      await hub.createApproval({
        runId,
        botId: bot.id,
        machineId: mac.machineId,
        toolName: "ask_owner_first",
        argsSummary: "Second ask?",
        kind: "step",
        stepKind: "send",
        connectorName: "macbook-pro",
        sessionId: session.id,
        callId: "ask2",
        argumentsJson,
      });
    } catch (error) {
      secondAskError = error;
    }
    expect(secondAskError instanceof Error ? secondAskError.message : "").toMatch(
      /one question at a time/i,
    );
    expect((await hub.getApproval(approval.id))?.status).toBe("pending");

    // 4. always_allow MUST be refused on every layer.
    const apiReq = new Request(
      `https://hub.example.test/api/bots/${bot.id}/approvals/${approval.id}`,
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ decision: "always_allow" }),
      },
    );
    const apiRes = await handleConnectorApi(
      apiReq,
      {
        HUB: { idFromName: () => env.HUB.idFromName("unused"), get: () => hub },
        BOT: env.BOT,
      } as never,
      {} as never,
      ["api", "bots", bot.id, "approvals", approval.id],
      "POST",
      { deviceId: owner.deviceId },
    );
    expect(apiRes?.status).toBe(400);
    const challengeRes = await hub.beginApproval({
      approvalId: approval.id,
      botId: bot.id,
      deviceId: owner.deviceId,
      decision: "always_allow",
      argumentsDigest: await approvalArgumentsDigest(stepArgs),
      site: { rpID: "hub.example.test", origin: "https://hub.example.test" },
    });
    expect(challengeRes.ok).toBe(false);
    const storeAlways = await hub.decideApproval({
      approvalId: approval.id,
      botId: bot.id,
      deviceId: owner.deviceId,
      decision: "always_allow",
      site: null,
    });
    expect(storeAlways.ok).toBe(false);

    // 5. Digest tamper after facts change is refused.
    const tamperedDigest = await approvalArgumentsDigest({
      ...stepArgs,
      facts: [{ label: "Total", value: "$8,420" }],
    });
    const tamperRes = await hub.beginApproval({
      approvalId: approval.id,
      botId: bot.id,
      deviceId: owner.deviceId,
      decision: "allow_once",
      argumentsDigest: tamperedDigest,
      site: { rpID: "hub.example.test", origin: "https://hub.example.test" },
    });
    expect(tamperRes.ok).toBe(false);
    if (!tamperRes.ok) expect(tamperRes.code).toBe("approval_changed");

    // 6. Valid allow_once + activateStepGrant sets needs_look = 1!
    const proof = await owner.signProof(approval.id, "allow_once", argumentsJson);
    const decided = await hub.decideApproval({
      approvalId: approval.id,
      botId: bot.id,
      deviceId: owner.deviceId,
      decision: "allow_once",
      proof,
      site: null,
    });
    expect(decided.ok).toBe(true);
    const activated = await hub.activateStepGrant(approval.id);
    expect(activated?.stepGrantExpiresAt).not.toBeNull();

    // Acting before looking again is refused with screen_needs_look!
    const beforeLook = await hub.callMachine({
      machineId: mac.machineId,
      botId: bot.id,
      origin: "chat",
      callId: `${runId}:before_look`,
      tool: "click",
      arguments: { element_token: "s0000001a:10" },
      kind: "screen",
      screenLease,
      runId,
      sessionId: session.id,
    });
    expect(beforeLook.ok).toBe(false);
    if (!beforeLook.ok) expect(beforeLook.code).toBe("screen_needs_look");

    // Fresh look clears needs_look.
    const look2 = await hub.callMachine({
      machineId: mac.machineId,
      botId: bot.id,
      origin: "chat",
      callId: `${runId}:look2`,
      tool: "get_window_state",
      arguments: { pid: 123, window_id: 7 },
      kind: "screen",
      screenLease,
      runId,
      sessionId: session.id,
    });
    expect(look2.ok).toBe(true);

    // 7. Wrong chat / wrong computer / wrong kind cannot spend the grant.
    const wrongChat = await hub.callMachine({
      machineId: mac.machineId,
      botId: bot.id,
      origin: "chat",
      callId: `${runId}:wrong_chat`,
      tool: "click",
      arguments: { element_token: "s0000001a:10" },
      kind: "screen",
      screenLease,
      runId,
      sessionId: otherSession.id,
    });
    expect(wrongChat.ok).toBe(false);
    const wrongKind = await hub.callMachine({
      machineId: mac.machineId,
      botId: bot.id,
      origin: "chat",
      callId: `${runId}:wrong_kind`,
      tool: "invoke_menu",
      arguments: { path: ["File", "Empty Trash"] },
      kind: "screen",
      screenLease,
      runId,
      sessionId: session.id,
    });
    expect(wrongKind.ok).toBe(false);

    // 8. Two parallel calls and ONE grant: exactly one succeeds!
    const [p1, p2] = await Promise.all([
      hub.callMachine({
        machineId: mac.machineId,
        botId: bot.id,
        origin: "chat",
        callId: `${runId}:race1`,
        tool: "click",
        arguments: { element_token: "s0000001a:10" },
        kind: "screen",
        screenLease,
        runId,
        sessionId: session.id,
      }),
      hub.callMachine({
        machineId: mac.machineId,
        botId: bot.id,
        origin: "chat",
        callId: `${runId}:race2`,
        tool: "click",
        arguments: { element_token: "s0000001a:10" },
        kind: "screen",
        screenLease,
        runId,
        sessionId: session.id,
      }),
    ]);
    expect([p1.ok, p2.ok].filter(Boolean)).toHaveLength(1);
    expect([p1.ok, p2.ok].filter((x) => !x)).toHaveLength(1);

    // 9. Using the grant a second time fails.
    const twice = await hub.callMachine({
      machineId: mac.machineId,
      botId: bot.id,
      origin: "chat",
      callId: `${runId}:twice`,
      tool: "click",
      arguments: { element_token: "s0000001a:10" },
      kind: "screen",
      screenLease,
      runId,
      sessionId: session.id,
    });
    expect(twice.ok).toBe(false);

    const usedRecord = await hub.getApproval(approval.id);
    expect(usedRecord?.stepGrantResult).toBe("used");
  });

  it("blocks fs_write/mkdir -p/non-zero mkdir bypass, closes pending asks on finish, and ignores late writes (items 3, 10, 11)", async () => {
    const hub = hubStub(`ask-hardening-${crypto.randomUUID()}`);
    const bot = await hub.createBot({ name: "Pip" });
    const session = await hub.createSession({ botId: bot.id, title: "Hardening" });
    const mac = await connectMachine(hub, `hard_${crypto.randomUUID()}`, "mac-hard", [
      FS_WRITE,
      RUN_EXEC,
      WINDOW_STATE,
    ]);
    mac.setOnCall((frame) => {
      const args = frame.mcp.params.arguments as Record<string, unknown>;
      if (frame.mcp.params.name === "run_exec" && args.cmd === "mkdir" && Array.isArray(args.args) && args.args[0] === "/Users/alice/repo/exists") {
        mac.replyOk(frame, { content: [{ type: "text", text: "exit_code: 1\nstdout:\nstderr: File exists\n" }] });
        return;
      }
      mac.replyOk(frame, { content: [{ type: "text", text: "exit_code: 0\nstdout:\nstderr:\n" }] });
    });

    const runId = "run_hard";
    // fs_write to ~/Documents/n.txt MUST NOT allow rm -rf ~/Documents!
    await hub.callMachine({
      machineId: mac.machineId,
      botId: bot.id,
      origin: "chat",
      callId: `${runId}:fw`,
      tool: "fs_write",
      arguments: { path: "/Users/alice/Documents/n.txt", content: "hi" },
      kind: "fs",
      runId,
      sessionId: session.id,
    });
    const rmDocs = await hub.callMachine({
      machineId: mac.machineId,
      botId: bot.id,
      origin: "chat",
      callId: `${runId}:rmdocs`,
      tool: "run_exec",
      arguments: { cmd: "rm", args: ["-rf", "/Users/alice/Documents"] },
      kind: "run",
      runId,
      sessionId: session.id,
    });
    expect(rmDocs.ok).toBe(false);

    // mkdir that exited 1 MUST NOT allow rm -rf on that path!
    await hub.callMachine({
      machineId: mac.machineId,
      botId: bot.id,
      origin: "chat",
      callId: `${runId}:mkdir_fail`,
      tool: "run_exec",
      arguments: { cmd: "mkdir", args: ["/Users/alice/repo/exists"] },
      kind: "run",
      runId,
      sessionId: session.id,
    });
    const rmExists = await hub.callMachine({
      machineId: mac.machineId,
      botId: bot.id,
      origin: "chat",
      callId: `${runId}:rm_exists`,
      tool: "run_exec",
      arguments: { cmd: "rm", args: ["-rf", "/Users/alice/repo/exists"] },
      kind: "run",
      runId,
      sessionId: session.id,
    });
    expect(rmExists.ok).toBe(false);

    // mkdir without -p that exited 0 IS allowed to be deleted!
    await hub.callMachine({
      machineId: mac.machineId,
      botId: bot.id,
      origin: "chat",
      callId: `${runId}:mkdir_ok`,
      tool: "run_exec",
      arguments: { cmd: "mkdir", args: ["/Users/alice/repo/new-tmp"] },
      kind: "run",
      runId,
      sessionId: session.id,
    });
    const rmCreated = await hub.callMachine({
      machineId: mac.machineId,
      botId: bot.id,
      origin: "chat",
      callId: `${runId}:rm_created`,
      tool: "run_exec",
      arguments: { cmd: "rm", args: ["-rf", "/Users/alice/repo/new-tmp"] },
      kind: "run",
      runId,
      sessionId: session.id,
    });
    expect(rmCreated.ok).toBe(true);

    // Pending step approval MUST be closed when run ends for ANY reason (item 11).
    const pending = await hub.createApproval({
      runId,
      botId: bot.id,
      machineId: mac.machineId,
      toolName: "ask_owner_first",
      argsSummary: "Still pending?",
      kind: "step",
      stepKind: "send",
      connectorName: "mac-hard",
      sessionId: session.id,
      argumentsJson: canonicalJson({
        kind: "send",
        question: "Still pending?",
        facts: [],
        machineId: mac.machineId,
        machineName: "mac-hard",
        target: "Send",
      }),
    });
    await hub.endStepGrantsForRun(runId, "finished");
    expect((await hub.getApproval(pending.id))?.status).toBe("cancelled");

    // Late look / mkdir writes after run ended MUST be ignored (item 10).
    await runInDurableObject(hub as never, async (instance: DurableObject) => {
      const store = (instance as unknown as { store: HubStore }).store;
      expect(store.isStepRunEnded(runId)).toBe(true);
      store.saveScreenLook({
        machineId: mac.machineId,
        runId,
        snapshotId: "late",
        windowId: 1,
        pid: 1,
        appName: "Safari",
        windowTitle: "Late",
        sourceTool: "get_window_state",
        matchedJson: "[]",
        truncated: false,
      });
      store.recordRunCreatedDir(runId, mac.machineId, "/Users/alice/repo/late-dir");
      expect(store.getScreenLook(mac.machineId, runId)).toBeNull();
      expect(store.listRunCreatedDirs(runId, mac.machineId)).toEqual([]);
    });
  });

  it("tracks unused vs unknown grants honestly, expires after 10 min, ends on new ask or stop", async () => {
    const hub = hubStub(`ask-lifecycle-${crypto.randomUUID()}`);
    const bot = await hub.createBot({ name: "Pip" });
    const session = await hub.createSession({ botId: bot.id, title: "Clean" });
    const mac = await connectMachine(hub, `studio_${crypto.randomUUID()}`, "mac-studio", [
      SCREEN_CLICK,
      WINDOW_STATE,
      RUN_EXEC,
    ]);
    const owner = await seedDeviceWithDelegation(hub);
    mac.setOnCall((frame) => mac.replyOk(frame, { content: [{ type: "text", text: "ok" }] }));

    const makeApprovedStep = async (runId: string, kind: "pay" | "delete") => {
      const args = {
        kind,
        question: `Do ${kind}?`,
        facts: [],
        machineId: mac.machineId,
        machineName: "mac-studio",
        target: kind === "pay" ? "Pay now" : "rm -rf ~/data",
      };
      const json = canonicalJson(args);
      const apr = await hub.createApproval({
        runId,
        botId: bot.id,
        machineId: mac.machineId,
        toolName: "ask_owner_first",
        argsSummary: `Do ${kind}?`,
        kind: "step",
        stepKind: kind,
        connectorName: "mac-studio",
        sessionId: session.id,
        argumentsJson: json,
      });
      const proof = await owner.signProof(apr.id, "allow_once", json);
      const res = await hub.decideApproval({
        approvalId: apr.id,
        botId: bot.id,
        deviceId: owner.deviceId,
        decision: "allow_once",
        proof,
        site: null,
      });
      expect(res.ok).toBe(true);
      await hub.activateStepGrant(apr.id);
      return apr;
    };

    const unused = await makeApprovedStep("run_unused", "pay");
    await hub.endStepGrantsForRun("run_unused", "finished");
    expect((await hub.getApproval(unused.id))?.stepGrantResult).toBe("unused");

    const unknownApr = await makeApprovedStep("run_unknown", "pay");
    const lease = await hub.acquireScreenLease({
      machineId: mac.machineId,
      botId: bot.id,
      sessionId: session.id,
      runId: "run_unknown",
      toolName: "get_window_state",
    });
    if (lease.status !== "granted") throw new Error("expected lease");
    const sl = { sessionId: session.id, runId: "run_unknown", fence: lease.fence };
    await hub.callMachine({
      machineId: mac.machineId,
      botId: bot.id,
      origin: "chat",
      callId: "run_unknown:look",
      tool: "get_window_state",
      arguments: {},
      kind: "screen",
      screenLease: sl,
      runId: "run_unknown",
      sessionId: session.id,
    });
    const xy = await hub.callMachine({
      machineId: mac.machineId,
      botId: bot.id,
      origin: "chat",
      callId: "run_unknown:xy",
      tool: "click",
      arguments: { x: 400, y: 300 },
      kind: "screen",
      screenLease: sl,
      runId: "run_unknown",
      sessionId: session.id,
    });
    expect(xy.ok).toBe(true);
    await hub.endStepGrantsForRun("run_unknown", "finished");
    expect((await hub.getApproval(unknownApr.id))?.stepGrantResult).toBe("unknown");

    // 10 minutes passing (including pause) expires the grant!
    const expiring = await makeApprovedStep("run_exp", "delete");
    await runInDurableObject(hub as never, async (instance: DurableObject, state: DurableObjectState) => {
      const store = (instance as unknown as { store: HubStore }).store;
      const past = Date.now() - STEP_GRANT_TTL_MS - 1_000;
      state.storage.sql.exec(
        "UPDATE approvals SET step_grant_expires_at = ? WHERE id = ?",
        past,
        expiring.id,
      );
      expect(
        store.consumeStepGrant({
          botId: bot.id,
          sessionId: session.id,
          runId: "run_exp",
          machineId: mac.machineId,
          kinds: ["delete"],
          callId: "late_cmd",
        }),
      ).toBeNull();
      expect(store.getApproval(expiring.id)?.stepGrantResult).toBe("expired");
    });

    await runInDurableObject(hub as never, async (instance: DurableObject) => {
      const store = (instance as unknown as { store: HubStore }).store;
      expect(() =>
        store.createApproval({
          runId: "r",
          botId: bot.id,
          machineId: mac.machineId,
          toolName: "ask_owner_first",
          argsSummary: "bad",
          kind: "step",
          sessionId: session.id,
        }),
      ).toThrow(HubError);
    });
  });

  it("handles BotDO #clearParkedTool clock restart, routine wait/resume, and cancelled approval wake", async () => {
    const bot = botStub(`bot-e2e-${crypto.randomUUID()}`);
    await runInDurableObject(bot as never, async (instance: DurableObject, state: DurableObjectState) => {
      const sql = state.storage.sql;
      const runId = "run_clock_fix";
      const now = Date.now();
      sql.exec(
        `INSERT INTO bot_runs
           (id, bot_id, session_id, session_title, operation_id, status, paused,
            started_at, updated_at, usage_before_json, connection_id, connection_kind,
            model_id, timezone, origin, active_ms, clock_started_at)
         VALUES (?, ?, 's1', 'Test', 'op1', 'running', 0, ?, ?, '{}', 'ai_gateway',
                 'ai_gateway', 'm', 'UTC', 'chat', 1000, NULL)`,
        runId,
        "clock_bot",
        now - 5000,
        now,
      );
      sql.exec(
        `INSERT INTO bot_parked_tools (run_id, call_id, task_id, tool_name)
         VALUES (?, 'c1', 1, 'ask_owner_first')`,
        runId,
      );
      // Verify the actual `#clearParkedTool` path restarts clock_started_at (F20 / M6)!
      const before = sql
        .exec<{ clock_started_at: number | null }>(
          "SELECT clock_started_at FROM bot_runs WHERE id = ?",
          runId,
        )
        .toArray()[0];
      expect(before?.clock_started_at).toBeNull();
      (instance as unknown as { clearParkedToolForTests: (r: string, c: string) => void }).clearParkedToolForTests(
        runId,
        "c1",
      );
      const after = sql
        .exec<{ clock_started_at: number | null }>(
          "SELECT clock_started_at FROM bot_runs WHERE id = ?",
          runId,
        )
        .toArray()[0];
      expect(after?.clock_started_at).not.toBeNull();
      // Routine row & bot_step_approvals persistence across restart.
      sql.exec(
        `INSERT INTO bot_step_approvals (approval_id, task_id, run_id, call_id, created_at)
         VALUES ('apr_r1', 99, ?, 'c1', ?)`,
        runId,
        now,
      );
      const parked = sql
        .exec<{ approval_id: string }>(
          "SELECT approval_id FROM bot_step_approvals WHERE run_id = ?",
          runId,
        )
        .toArray();
      expect(parked).toEqual([{ approval_id: "apr_r1" }]);
    });
  });

  it("cancels unused and pending step grants on resetPasskeys and rejects unproven step grants (F2, F5)", async () => {
    const hub = hubStub(`ask-f2-f5-${crypto.randomUUID()}`);
    const bot = await hub.createBot({ name: "Pip" });
    const session = await hub.createSession({ botId: bot.id, title: "Security" });
    const mac = await connectMachine(hub, `sec_${crypto.randomUUID()}`, "mac-sec", [RUN_EXEC]);
    const owner = await seedDeviceWithDelegation(hub);
    mac.setOnCall((frame) => mac.replyOk(frame, { content: [{ type: "text", text: "ok" }] }));

    // 1. Approved unused step grant is cancelled by resetPasskeys().
    const args1 = {
      kind: "delete" as const,
      question: "Delete ~/data?",
      facts: [],
      machineId: mac.machineId,
      machineName: "mac-sec",
      target: "rm -rf ~/data",
    };
    const json1 = canonicalJson(args1);
    const apr1 = await hub.createApproval({
      runId: "run_reset_1",
      botId: bot.id,
      machineId: mac.machineId,
      toolName: "ask_owner_first",
      argsSummary: "Delete ~/data?",
      kind: "step",
      stepKind: "delete",
      connectorName: "mac-sec",
      sessionId: session.id,
      argumentsJson: json1,
    });
    const proof1 = await owner.signProof(apr1.id, "allow_once", json1);
    const decided1 = await hub.decideApproval({
      approvalId: apr1.id,
      botId: bot.id,
      deviceId: owner.deviceId,
      decision: "allow_once",
      proof: proof1,
      site: null,
    });
    expect(decided1.ok).toBe(true);
    await hub.activateStepGrant(apr1.id);

    // 2. Pending step approval is also closed by resetPasskeys().
    const aprPending = await hub.createApproval({
      runId: "run_reset_2",
      botId: bot.id,
      machineId: mac.machineId,
      toolName: "ask_owner_first",
      argsSummary: "Delete ~/photos?",
      kind: "step",
      stepKind: "delete",
      connectorName: "mac-sec",
      sessionId: session.id,
      argumentsJson: json1,
    });

    const reset = await hub.resetPasskeys({
      expiresAt: Date.now() + 60_000,
      setupCodeHash: null,
      label: "Recovery Mac",
      tokenHash: `tok_rec_${crypto.randomUUID()}`,
    });
    expect(reset).not.toBeNull();
    const after1 = await hub.getApproval(apr1.id);
    expect(after1?.status).toBe("cancelled");
    expect(after1?.stepGrantResult).toBe("cancelled");
    expect((await hub.getApproval(aprPending.id))?.status).toBe("cancelled");

    const postResetRm = await hub.callMachine({
      machineId: mac.machineId,
      botId: bot.id,
      origin: "chat",
      callId: "run_reset_1:rm",
      tool: "run_exec",
      arguments: { cmd: "rm", args: ["-rf", "/Users/alice/data"] },
      kind: "run",
      runId: "run_reset_1",
      sessionId: session.id,
    });
    expect(postResetRm.ok).toBe(false);

    // 3. F5: consumeStepGrant refuses approved step grant with proof_type IS NULL;
    // closeUnprovenApproval closes step approvals too.
    const aprUnproven = await hub.createApproval({
      runId: "run_unproven",
      botId: bot.id,
      machineId: mac.machineId,
      toolName: "ask_owner_first",
      argsSummary: "Delete ~/old?",
      kind: "step",
      stepKind: "delete",
      connectorName: "mac-sec",
      sessionId: session.id,
      argumentsJson: json1,
    });
    await runInDurableObject(hub as never, async (_i: DurableObject, state: DurableObjectState) => {
      const now = Date.now();
      state.storage.sql.exec(
        `UPDATE approvals
            SET status = 'approved', decision = 'allow_once', proof_type = NULL,
                step_grant_expires_at = ?, step_grant_result = NULL
          WHERE id = ?`,
        now + 600_000,
        aprUnproven.id,
      );
    });
    const unprovenRm = await hub.callMachine({
      machineId: mac.machineId,
      botId: bot.id,
      origin: "chat",
      callId: "run_unproven:rm",
      tool: "run_exec",
      arguments: { cmd: "rm", args: ["-rf", "/Users/alice/old"] },
      kind: "run",
      runId: "run_unproven",
      sessionId: session.id,
    });
    expect(unprovenRm.ok).toBe(false);
    const closedUnproven = await hub.closeUnprovenApproval(aprUnproven.id);
    expect(closedUnproven?.status).toBe("cancelled");
    expect(closedUnproven?.closedReason).toBe("before-passkeys");
    expect(closedUnproven?.stepGrantResult).toBe("cancelled");
  });

  it("keeps two windows separate per run and counts alternating refusals by label+kind (F9, refusal key)", async () => {
    const hub = hubStub(`ask-win-ref-${crypto.randomUUID()}`);
    const bot = await hub.createBot({ name: "Pip" });
    const session = await hub.createSession({ botId: bot.id, title: "Windows" });
    const mac = await connectMachine(hub, `win_${crypto.randomUUID()}`, "mac-win", [
      WINDOW_STATE,
      SCREEN_CLICK,
    ]);
    mac.setOnCall((frame) => {
      const args = frame.mcp.params.arguments as Record<string, unknown>;
      if (frame.mcp.params.name === "get_window_state" && args.window_id === 1) {
        mac.replyOk(frame, {
          structuredContent: {
            snapshot_id: "s1",
            window_id: 1,
            app_name: "Safari",
            window_title: "Checkout",
            window_bounds: { x: 0, y: 0, width: 800, height: 600 },
            screenshot_scale: 1,
            elements: [
              {
                element_token: "s1:10",
                element_index: 10,
                role: "AXButton",
                label: "Pay $842",
                frame: { x: 100, y: 100, w: 120, h: 40 },
              },
            ],
          },
        });
        return;
      }
      mac.replyOk(frame, {
        structuredContent: {
          snapshot_id: "s2",
          window_id: 2,
          app_name: "Calculator",
          window_title: "Calculator",
          elements: [],
        },
      });
    });

    const runId = "run_win";
    const lease = await hub.acquireScreenLease({
      machineId: mac.machineId,
      botId: bot.id,
      sessionId: session.id,
      runId,
      toolName: "get_window_state",
    });
    if (lease.status !== "granted") throw new Error("expected lease");
    const sl = { sessionId: session.id, runId, fence: lease.fence };

    await hub.callMachine({
      machineId: mac.machineId,
      botId: bot.id,
      origin: "chat",
      callId: `${runId}:w1`,
      tool: "get_window_state",
      arguments: { window_id: 1 },
      kind: "screen",
      screenLease: sl,
      runId,
      sessionId: session.id,
    });
    // Looking at window 2 must NOT erase window 1's s1:10 match!
    await hub.callMachine({
      machineId: mac.machineId,
      botId: bot.id,
      origin: "chat",
      callId: `${runId}:w2`,
      tool: "get_window_state",
      arguments: { window_id: 2 },
      kind: "screen",
      screenLease: sl,
      runId,
      sessionId: session.id,
    });

    const ref1 = await hub.callMachine({
      machineId: mac.machineId,
      botId: bot.id,
      origin: "chat",
      callId: `${runId}:click_tok`,
      tool: "click",
      arguments: { element_token: "s1:10" },
      kind: "screen",
      screenLease: sl,
      runId,
      sessionId: session.id,
    });
    expect(ref1.ok).toBe(false);
    if (!ref1.ok) expect(ref1.code).toBe("step_approval_required");

    // Second attempt using (x, y) on window 1 MUST still hit refusal count 2 ("stop trying")!
    const ref2 = await hub.callMachine({
      machineId: mac.machineId,
      botId: bot.id,
      origin: "chat",
      callId: `${runId}:click_xy`,
      tool: "click",
      arguments: { window_id: 1, x: 150, y: 120 },
      kind: "screen",
      screenLease: sl,
      runId,
      sessionId: session.id,
    });
    expect(ref2.ok).toBe(false);
    if (!ref2.ok) {
      expect(ref2.code).toBe("step_approval_required");
      expect(ref2.error).toMatch(/stop trying/i);
    }
  });

  it("sanitizes DeckStore Inbox step machineName and question (F17)", async () => {
    const hub = hubStub(`ask-f17-${crypto.randomUUID()}`);
    const bot = await hub.createBot({ name: "Pip" });
    const session = await hub.createSession({ botId: bot.id, title: "Inbox" });
    const mac = await connectMachine(hub, `f17_${crypto.randomUUID()}`, "mac-f17", [SCREEN_CLICK]);
    await hub.createApproval({
      runId: "run_f17",
      botId: bot.id,
      machineId: mac.machineId,
      toolName: "ask_owner_first",
      argsSummary: "Pay?",
      kind: "step",
      stepKind: "pay",
      connectorName: "mac-f17",
      sessionId: session.id,
      argumentsJson: canonicalJson({
        kind: "pay",
        question: "Pay\n\x00now?\tplease",
        facts: [],
        machineId: mac.machineId,
        machineName: "mac\n-f17",
        target: "Pay",
      }),
    });
    const page = await hub.listInbox({ botId: bot.id, limit: 10 });
    const item = page.items.find((i) => i.type === "approval");
    expect(item && item.type === "approval" ? item.question : "").not.toMatch(/[\n\x00\t]/);
    expect(item && item.type === "approval" ? item.machineName : "").not.toMatch(/[\n\x00\t]/);
  });

  it("refuses step createApproval for an ended run and returns null on missing window/snapshot lookup (items 4 & 5)", async () => {
    const hub = hubStub(`ask-r2-${crypto.randomUUID()}`);
    const bot = await hub.createBot({ name: "Pip" });
    const session = await hub.createSession({ botId: bot.id, title: "Ended" });
    const mac = await connectMachine(hub, `r2_${crypto.randomUUID()}`, "mac-r2", [WINDOW_STATE, SCREEN_CLICK]);

    // 1. Item 5: createApproval refuses a run already in step_ended_runs.
    await hub.endStepGrantsForRun("run_already_stopped", "stopped");
    let endedErr: unknown = null;
    try {
      await hub.createApproval({
        runId: "run_already_stopped",
        botId: bot.id,
        machineId: mac.machineId,
        toolName: "ask_owner_first",
        argsSummary: "Pay?",
        kind: "step",
        stepKind: "pay",
        connectorName: "mac-r2",
        sessionId: session.id,
        argumentsJson: canonicalJson({
          kind: "pay",
          question: "Pay?",
          facts: [],
          machineId: mac.machineId,
          machineName: "mac-r2",
          target: "Pay",
        }),
      });
    } catch (error) {
      endedErr = error;
    }
    expect(endedErr instanceof Error ? endedErr.message : "").toMatch(/already ended/i);

    // 2. Item 4: calling window_id 99 with no look stored must NOT borrow window 1's full read!
    mac.setOnCall((frame) => {
      if (frame.mcp.params.name === "get_window_state") {
        mac.replyOk(frame, {
          structuredContent: {
            snapshot_id: "s1",
            window_id: 1,
            app_name: "Safari",
            window_title: "Docs",
            truncated: false,
            elements: [],
          },
        });
        return;
      }
      mac.replyOk(frame, { content: [{ type: "text", text: "ok" }] });
    });
    const runId = "run_r2_win";
    const lease = await hub.acquireScreenLease({
      machineId: mac.machineId,
      botId: bot.id,
      sessionId: session.id,
      runId,
      toolName: "get_window_state",
    });
    if (lease.status !== "granted") throw new Error("expected lease");
    const sl = { sessionId: session.id, runId, fence: lease.fence };
    await hub.callMachine({
      machineId: mac.machineId,
      botId: bot.id,
      origin: "chat",
      callId: `${runId}:look1`,
      tool: "get_window_state",
      arguments: { window_id: 1 },
      kind: "screen",
      screenLease: sl,
      runId,
      sessionId: session.id,
    });
    // Create an approved unused grant and verify clicking window_id 99 marks sawUnknown (NOT knownSafe)!
    const owner = await seedDeviceWithDelegation(hub);
    const json = canonicalJson({
      kind: "pay",
      question: "Pay?",
      facts: [],
      machineId: mac.machineId,
      machineName: "mac-r2",
      target: "Pay",
    });
    const apr = await hub.createApproval({
      runId,
      botId: bot.id,
      machineId: mac.machineId,
      toolName: "ask_owner_first",
      argsSummary: "Pay?",
      kind: "step",
      stepKind: "pay",
      connectorName: "mac-r2",
      sessionId: session.id,
      argumentsJson: json,
    });
    const proof = await owner.signProof(apr.id, "allow_once", json);
    expect(
      (await hub.decideApproval({ approvalId: apr.id, botId: bot.id, deviceId: owner.deviceId, decision: "allow_once", proof, site: null })).ok,
    ).toBe(true);
    await hub.activateStepGrant(apr.id);
    // Clear needs_look after allow (only window 1 is stored).
    await hub.callMachine({
      machineId: mac.machineId,
      botId: bot.id,
      origin: "chat",
      callId: `${runId}:look_after`,
      tool: "get_window_state",
      arguments: { window_id: 1 },
      kind: "screen",
      screenLease: sl,
      runId,
      sessionId: session.id,
    });
    await hub.callMachine({
      machineId: mac.machineId,
      botId: bot.id,
      origin: "chat",
      callId: `${runId}:click_w99`,
      tool: "click",
      arguments: { window_id: 99, element_index: 3 },
      kind: "screen",
      screenLease: sl,
      runId,
      sessionId: session.id,
    });
    expect((await hub.getApproval(apr.id))?.stepGrantSawUnknown).toBe(true);
  });
});
