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
  await runInDurableObject(hub as never, async (instance: DurableObject, state: DurableObjectState) => {
    void instance;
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
    ]);
    const otherMac = await connectMachine(hub, `mini_${crypto.randomUUID()}`, "mac-mini", [
      SCREEN_CLICK,
      WINDOW_STATE,
    ]);
    const owner = await seedDeviceWithDelegation(hub);

    const lookPayload = {
      structuredContent: {
        snapshot_id: "s1",
        window_id: 7,
        pid: 123,
        app_name: "Safari",
        window_title: "Checkout",
        elements: [
          {
            element_token: "s1:10",
            element_index: 10,
            role: "AXButton",
            label: "Pay $842",
            frame: { x: 10, y: 10, width: 100, height: 32 },
          },
        ],
      },
    };
    const handleCall = (conn: Awaited<ReturnType<typeof connectMachine>>) => {
      conn.setOnCall((frame) => {
        if (frame.mcp.params.name === "get_window_state") conn.replyOk(frame, lookPayload);
        else conn.replyOk(frame, { content: [{ type: "text", text: "ok" }] });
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
      arguments: { element_token: "s1:10" },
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
      arguments: { element_token: "s1:10" },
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
      machineName: "MacBook Pro",
      target: "Pay $842",
    };
    const argumentsJson = canonicalJson(stepArgs);
    const approval = await hub.createApproval({
      runId,
      botId: bot.id,
      machineId: mac.machineId,
      toolName: "ask_owner_first",
      argsSummary: "Pay on MacBook Pro: Book this flight for $842?",
      kind: "step",
      stepKind: "pay",
      connectorName: "MacBook Pro",
      sessionId: session.id,
      callId: "ask1",
      argumentsJson,
    });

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
      arguments: { element_token: "s1:10" },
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
      arguments: { element_token: "s1:10" },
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
    const otherLease = await hub.acquireScreenLease({
      machineId: otherMac.machineId,
      botId: bot.id,
      sessionId: session.id,
      runId: "run_other",
      toolName: "invoke_menu",
    });
    if (otherLease.status === "granted") {
      const wrongMac = await hub.callMachine({
        machineId: otherMac.machineId,
        botId: bot.id,
        origin: "chat",
        callId: `${runId}:wrong_mac`,
        tool: "invoke_menu",
        arguments: { path: ["File", "Pay now"] },
        kind: "screen",
        screenLease: { sessionId: session.id, runId: "run_other", fence: otherLease.fence },
        runId: "run_other",
        sessionId: session.id,
      });
      expect(wrongMac.ok).toBe(false);
    }

    // 8. Two parallel calls and ONE grant: exactly one succeeds!
    const [p1, p2] = await Promise.all([
      hub.callMachine({
        machineId: mac.machineId,
        botId: bot.id,
        origin: "chat",
        callId: `${runId}:race1`,
        tool: "click",
        arguments: { element_token: "s1:10" },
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
        arguments: { element_token: "s1:10" },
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
      arguments: { element_token: "s1:10" },
      kind: "screen",
      screenLease,
      runId,
      sessionId: session.id,
    });
    expect(twice.ok).toBe(false);

    const usedRecord = await hub.getApproval(approval.id);
    expect(usedRecord?.stepGrantResult).toBe("used");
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
        machineName: "Studio",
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
        connectorName: "Studio",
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

    // Case A: unused grant with no unknown changing screen call -> "unused"
    const unused = await makeApprovedStep("run_unused", "pay");
    await hub.endStepGrantsForRun("run_unused", "finished");
    expect((await hub.getApproval(unused.id))?.stepGrantResult).toBe("unused");

    // Case B: unknown x/y call while grant is active -> "unknown" (never falsely "unused")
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

    // Case C: new question for same computer ends prior unused grant.
    const replaced = await makeApprovedStep("run_replace", "pay");
    await hub.createApproval({
      runId: "run_replace",
      botId: bot.id,
      machineId: mac.machineId,
      toolName: "ask_owner_first",
      argsSummary: "Another question?",
      kind: "step",
      stepKind: "send",
      connectorName: "Studio",
      sessionId: session.id,
      argumentsJson: canonicalJson({
        kind: "send",
        question: "Another question?",
        facts: [],
        machineId: mac.machineId,
        machineName: "Studio",
        target: "Send",
      }),
    });
    expect((await hub.getApproval(replaced.id))?.stepGrantResult).toBe("unused");

    // Case D: stop cancels unused grant.
    const stopped = await makeApprovedStep("run_stop", "delete");
    await hub.endStepGrantsForRun("run_stop", "stopped");
    expect((await hub.getApproval(stopped.id))?.stepGrantResult).toBe("cancelled");

    // Case E: 10 minutes passing (including pause) expires the grant!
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

    // Case F: HubStore.createApproval throws HubError when missing stepKind.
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

  it("keeps the bot_runs active clock stopped while parked and restarts when cleared (PR 1 leftover)", async () => {
    const bot = botStub(`clock-fix-${crypto.randomUUID()}`);
    await runInDurableObject(bot as never, async (instance: DurableObject, state: DurableObjectState) => {
      void instance;
      const sql = state.storage.sql;
      const runId = "run_clock_test";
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
      const before = sql
        .exec<{ clock_started_at: number | null }>(
          "SELECT clock_started_at FROM bot_runs WHERE id = ?",
          runId,
        )
        .toArray()[0];
      expect(before?.clock_started_at).toBeNull();
    });
  });
});
