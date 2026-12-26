import { env, evictDurableObject, runInDurableObject } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import {
  approvalSignaturePayload,
  parseFrameJson,
  serializeFrame,
  type ApiEvent,
  type ApiSendResult,
  type ResultFrame,
  type ToolDescriptor,
} from "@tinybots/protocol";
import { storedArgumentsDigest } from "../src/approvals/proofs";
import { askOwnerFirstTool, type StepApprovalToolDeps } from "../src/ask-first/tool";
import type { ToolDeps } from "../src/bot/tools";
import type { BotDO } from "../src/bot-do";
import { computeToolSetHash } from "../src/hub/capabilities";
import { initializeSchema } from "../src/hub/schema";
import { base64UrlEncode } from "../src/machines/crypto";
import { hubStub, realAccessProof } from "./helpers";

interface BotRpc {
  configureTestModel(input?: unknown): Promise<void>;
  ensureSession(botId: string, sessionId: string, title: string): Promise<void>;
  scriptTurns(turns: readonly unknown[]): Promise<void>;
  sendMessage(input: {
    botId: string;
    sessionId: string;
    sessionTitle: string;
    text: string;
    origin?: "chat" | "routine";
  }): Promise<ApiSendResult>;
  listEvents(botId: string, after?: number): Promise<ApiEvent[]>;
  getToolCalls(
    botId: string,
    runId?: string,
  ): Promise<Array<{ call_id: string; tool_name: string; status: string; output: string | null }>>;
  startRoutineRun(input: {
    botId: string;
    routineId: string;
    routineName: string;
    occurrenceKey: string;
    scheduledFor: number;
    prompt: string;
    timeZone: string;
    sessionId: string;
    sessionTitle: string;
  }): Promise<{ status: string; runId?: string }>;
  applyApprovalDecision(botId: string, approvalId: string): Promise<void>;
  pause(botId: string, sessionId: string): Promise<{ paused: boolean; runId?: string }>;
  resume(botId: string, sessionId: string): Promise<{ resumed: boolean; runId?: string }>;
  stop(botId: string, sessionId: string): Promise<{ stopped: boolean; runId?: string }>;
  simulateEviction(): Promise<void>;
}

const WINDOW_STATE: ToolDescriptor = {
  kind: "screen",
  readonly: true,
  def: {
    name: "get_window_state",
    description: "Look",
    inputSchema: { type: "object", properties: {}, additionalProperties: true },
  },
};
const SCREEN_CLICK: ToolDescriptor = {
  kind: "screen",
  readonly: false,
  def: {
    name: "click",
    description: "Click",
    inputSchema: {
      type: "object",
      properties: { element_token: { type: "string" } },
      additionalProperties: true,
    },
  },
};

async function waitUntil(
  fn: () => Promise<boolean>,
  timeoutMs = 3_000,
  describeState?: () => Promise<string>,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await fn()) return;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  const extra = describeState ? ` | state=${await describeState()}` : "";
  throw new Error(`Timed out waiting for condition${extra}`);
}

async function generateIdentity() {
  const kp = (await crypto.subtle.generateKey({ name: "Ed25519" }, true, [
    "sign",
    "verify",
  ])) as CryptoKeyPair;
  const raw = new Uint8Array((await crypto.subtle.exportKey("raw", kp.publicKey)) as ArrayBuffer);
  return { privateKey: kp.privateKey, pubkey: base64UrlEncode(raw) };
}

async function connectMachine(hub: ReturnType<typeof hubStub>, machineId: string, name: string) {
  const id = await generateIdentity();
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
    pubkey: id.pubkey,
    platform: "macos",
    bots: null,
    now,
  });
  await hub.approveMachine(machineId);
  const res = await hub.fetch("https://hub.example.test/ws/node", {
    headers: { Upgrade: "websocket" },
  });
  const ws = res.webSocket!;
  ws.accept();
  const tools = [WINDOW_STATE, SCREEN_CLICK];
  let ready!: () => void;
  const readyP = new Promise<void>((resolve) => {
    ready = resolve;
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
        const sig = await crypto.subtle.sign(
          "Ed25519",
          id.privateKey,
          new TextEncoder().encode(`${frame.nonce}${machineId}hub_main`),
        );
        ws.send(serializeFrame({ t: "auth", sig: base64UrlEncode(new Uint8Array(sig)) }));
        ws.send(
          serializeFrame({
            t: "status",
            m: machineId,
            paused: false,
            tools_hash: await computeToolSetHash(tools),
            tools,
          }),
        );
      })();
    } else if (frame.t === "hub_features") {
      ready();
    } else if (frame.t === "call") {
      const result =
        frame.mcp.params.name === "get_window_state"
          ? {
              structuredContent: {
                snapshot_id: "s1",
                window_id: 1,
                app_name: "Safari",
                window_title: "Checkout",
                elements: [
                  {
                    element_token: "s1:10",
                    element_index: 10,
                    role: "AXButton",
                    label: "Pay $842",
                  },
                ],
              },
            }
          : { content: [{ type: "text", text: "ok" }] };
      const reply: ResultFrame = {
        t: "result",
        m: machineId,
        id: frame.id,
        status: "ok",
        ms: 5,
        mcp: { jsonrpc: "2.0", id: frame.id, result: result as never },
      };
      ws.send(serializeFrame(reply));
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
  await readyP;
  await waitUntil(async () =>
    Boolean((await hub.getMachineInfo(machineId))?.online && (await hub.getMachineInfo(machineId))?.toolsHash),
  );
  return { machineId, name, ws };
}

async function seedOwner(hub: ReturnType<typeof hubStub>) {
  const kp = (await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, [
    "sign",
    "verify",
  ])) as CryptoKeyPair;
  const rawPub = new Uint8Array((await crypto.subtle.exportKey("raw", kp.publicKey)) as ArrayBuffer);
  const publicKey = base64UrlEncode(rawPub);
  let deviceId = "";
  let delegationId = "";
  await runInDurableObject(hub as never, async (_i: DurableObject, state: DurableObjectState) => {
    const sql = state.storage.sql;
    initializeSchema(sql);
    const now = Date.now();
    deviceId = `dev_${crypto.randomUUID()}`;
    const credId = `cred_${crypto.randomUUID()}`;
    delegationId = `adl_${crypto.randomUUID()}`;
    sql.exec(
      "INSERT INTO devices (id, label, token_hash, created_at, approval_window_minutes) VALUES (?, 'Mac', ?, ?, 15)",
      deviceId,
      `tok_${crypto.randomUUID()}`,
      now,
    );
    const pkId = `pk_${crypto.randomUUID()}`;
    sql.exec(
      "INSERT INTO passkeys (id, credential_id, device_id, name, public_key, counter, transports, created_at) VALUES (?, ?, ?, 'ID', 'c2VjcmV0', 0, '[\"internal\"]', ?)",
      pkId,
      credId,
      deviceId,
      now,
    );
    sql.exec(
      "INSERT INTO approval_delegations (id, device_id, passkey_id, credential_id, public_key, issued_at, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
      delegationId,
      deviceId,
      pkId,
      credId,
      publicKey,
      now,
      now + 900_000,
    );
  });
  return {
    deviceId,
    async decideAllowOnce(botId: string, approvalId: string, argumentsJson: string) {
      const digest = await storedArgumentsDigest(argumentsJson);
      const payload = approvalSignaturePayload({
        approvalId,
        decision: "allow_once",
        argumentsDigest: digest,
        delegationId,
        deviceId,
      });
      const sig = new Uint8Array(
        (await crypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, kp.privateKey, payload)) as ArrayBuffer,
      );
      return hub.decideApproval({
        approvalId,
        botId,
        deviceId,
        decision: "allow_once",
        proof: { type: "delegation", delegationId, signature: base64UrlEncode(sig) },
        site: null,
      });
    },
  };
}

async function setupBot(name: string) {
  const hub = hubStub("hub");
  const botId = `bot_af_${name}_${crypto.randomUUID().slice(0, 6)}`;
  const sessionId = `sess_af_${name}_${crypto.randomUUID().slice(0, 6)}`;
  await hub.upsertModelConnection({
    id: "ai_gateway",
    kind: "ai_gateway",
    label: "GW",
    configJson: JSON.stringify({ gatewayId: "test-gw", modelId: "fake" }),
    status: "ready",
  });
  await hub.createBot({
    id: botId,
    name: "Sunny",
    modelConnectionId: "ai_gateway",
    modelId: "fake",
  });
  await hub.createSession({ id: sessionId, botId, title: "Flight" });
  const stub = env.BOT.get(env.BOT.idFromName(botId)) as unknown as BotRpc;
  await runInDurableObject(stub as never, async (bot: BotDO) => {
    await bot.configureTestModel({ turns: [] });
    await bot.ensureSession(botId, sessionId, "Flight");
  });
  return { hub, botId, sessionId, stub };
}

describe("ask_owner_first BotDO end-to-end and activation truth", () => {
  it("tells the truth when activateStepGrant fails or returns null (item 10)", async () => {
    const approvedRecord = {
      id: "apr_act_fail",
      runId: "r1",
      botId: "b1",
      machineId: "m1",
      toolName: "ask_owner_first",
      argsSummary: "Pay $842?",
      status: "approved" as const,
      decisionBy: "owner",
      createdAt: Date.now(),
      resolvedAt: Date.now(),
      kind: "step" as const,
      connectorId: null,
      connectorName: "macbook-pro",
      connectorHost: null,
      sessionId: "s1",
      callId: "c1",
      argumentsJson: "{}",
      decision: "allow_once" as const,
      expiresAt: Date.now() + 86_400_000,
      decisionDeviceId: "d1",
      decisionDeviceLabel: "Mac",
      proofType: "passkey" as const,
      proofCredentialId: "cred1",
      closedReason: null,
      stepKind: "pay" as const,
      stepGrantExpiresAt: null,
      stepGrantUsedAt: null,
      stepGrantCallId: null,
      stepGrantResult: null,
      stepGrantSawUnknown: false,
    };

    for (const activate of [
      async () => {
        throw new Error("hub unavailable");
      },
      async () => null,
    ]) {
      const stepApprovals: StepApprovalToolDeps = {
        resolveStepMachine: async () => ({ ok: true, id: "m1", name: "macbook-pro" }),
        createStepApproval: async () => approvedRecord,
        getApproval: async () => approvedRecord,
        expireApproval: async () => null,
        cancelApproval: async () => null,
        activateStepGrant: activate,
        rememberStepApproval: () => {},
        forgetStepApproval: () => {},
        appendApprovalEvent: () => {},
        approvalTtlMs: () => 86_400_000,
      };
      const deps = {
        now: () => new Date(),
        currentRun: () => ({
          id: "r1",
          sessionId: "s1",
          paused: false,
          timeZone: "UTC",
          origin: "chat" as const,
        }),
        isPaused: () => false,
        verifyRunToken: async () => true,
        clearParkedTool: () => {},
        recordToolCall: () => {},
        checkCeiling: async () => null,
        stepApprovals,
      } as unknown as ToolDeps;
      const tool = askOwnerFirstTool(deps);
      const result = await tool.execute(
        { kind: "pay", question: "Pay $842?", target: "Pay" },
        {
          callId: "c1",
          taskId: 1,
          conversationId: "s1",
          checkpoint: { stage: "step_approval", approvalId: "apr_act_fail" },
        } as never,
        undefined as never,
      );
      expect(result && "isError" in result ? result.isError : false).toBe(true);
      const text =
        result && "output" in result && Array.isArray(result.output)
          ? (result.output[0] as { text?: string })?.text ?? ""
          : "";
      expect(text).not.toMatch(/allowed once/i);
      expect(text).toMatch(/could not be started/i);
    }

    // M9: parking on a new ask MUST call onRunParked(run.id) to release any held screen lease.
    const parkedRuns: string[] = [];
    const parkTool = askOwnerFirstTool({
      now: () => new Date(),
      currentRun: () => ({
        id: "r_park",
        sessionId: "s1",
        paused: false,
        timeZone: "UTC",
        origin: "chat" as const,
      }),
      isPaused: () => false,
      verifyRunToken: async () => true,
      parkTool: () => {},
      onRunParked: (runId: string) => parkedRuns.push(runId),
      clearParkedTool: () => {},
      recordToolCall: () => {},
      checkCeiling: async () => null,
      stepApprovals: {
        resolveStepMachine: async () => ({ ok: true, id: "m1", name: "macbook-pro" }),
        createStepApproval: async () => ({ ...approvedRecord, id: "apr_park", status: "pending", decision: null }),
        getApproval: async () => null,
        expireApproval: async () => null,
        cancelApproval: async () => null,
        activateStepGrant: async () => null,
        rememberStepApproval: () => {},
        forgetStepApproval: () => {},
        appendApprovalEvent: () => {},
        approvalTtlMs: () => 86_400_000,
      },
    } as unknown as ToolDeps);
    const parkedRes = await parkTool.execute(
      { kind: "pay", question: "Pay $10?", target: "Pay" },
      { callId: "c_park", taskId: 1, conversationId: "s1" } as never,
      undefined as never,
    );
    expect(parkedRes && "kind" in parkedRes ? parkedRes.kind : null).toBe("sleep");
    expect(parkedRuns).toEqual(["r_park"]);
  });

  it("routine waits on ask_owner_first, resumes after allow, and emits grantExpiresAt (F15)", async () => {
    const s = await setupBot("routine");
    const owner = await seedOwner(s.hub);
    const mac = await connectMachine(s.hub, `mac_${crypto.randomUUID()}`, `rt-${crypto.randomUUID().slice(0, 6)}`);

    await s.stub.scriptTurns([
      {
        kind: "tool",
        name: "ask_owner_first",
        args: {
          kind: "send",
          question: "Send weekly email?",
          facts: [{ label: "To", value: "team@example.com" }],
          machine: mac.name,
          target: "Send",
        },
      },
      { kind: "text", text: "Routine resumed cleanly." },
    ]);

    const started = await s.stub.startRoutineRun({
      botId: s.botId,
      routineId: `rt_${crypto.randomUUID()}`,
      routineName: "Weekly mail",
      occurrenceKey: `occ_${crypto.randomUUID()}`,
      scheduledFor: Date.now(),
      prompt: "Send the weekly mail",
      timeZone: "UTC",
      sessionId: s.sessionId,
      sessionTitle: "Flight",
    });
    expect(started.status).toBe("started");

    let approvalId = "";
    let argsJson = "";
    await waitUntil(async () => {
      const evs = await s.stub.listEvents(s.botId, 0);
      const req = evs.find((e) => e.type === "approval.requested");
      if (req && req.type === "approval.requested") {
        approvalId = req.approval.id;
        argsJson = (await s.hub.getApproval(approvalId))?.argumentsJson ?? "";
        return true;
      }
      return false;
    });

    // Clock is stopped while parked.
    const clockWhileParked = await runInDurableObject(
      env.BOT.get(env.BOT.idFromName(s.botId)) as never,
      async (_instance: DurableObject, state: DurableObjectState) =>
        state.storage.sql
          .exec<{ clock_started_at: number | null }>(
            "SELECT clock_started_at FROM bot_runs WHERE id = ?",
            started.runId!,
          )
          .toArray()[0]?.clock_started_at ?? null,
    );
    expect(clockWhileParked).toBeNull();

    const decided = await owner.decideAllowOnce(s.botId, approvalId, argsJson);
    expect(decided.ok).toBe(true);
    await s.stub.applyApprovalDecision(s.botId, approvalId);

    await waitUntil(
      async () => {
        const evs = await s.stub.listEvents(s.botId, 0);
        return evs.some((e) => e.type === "run.finished" && e.runId === started.runId);
      },
      3_000,
      async () => JSON.stringify({ evs: await s.stub.listEvents(s.botId, 0), apr: await s.hub.getApproval(approvalId) }),
    );
    const evs = await s.stub.listEvents(s.botId, 0);
    const fin = evs.find((e) => e.type === "run.finished" && e.runId === started.runId);
    expect(fin && fin.type === "run.finished" ? fin.status : fin, JSON.stringify(evs)).toBe("done");
    // F15: resolved event emitted AFTER activation carries non-null grantExpiresAt.
    const resolvedWithGrant = evs.find(
      (e) =>
        e.type === "approval.resolved" &&
        e.approval.id === approvalId &&
        e.approval.step?.grantExpiresAt !== null,
    );
    expect(resolvedWithGrant).toBeTruthy();
    const toolCalls = await s.stub.getToolCalls(s.botId, started.runId);
    expect(
      toolCalls.some((c) => c.tool_name === "ask_owner_first" && (c.output ?? "").includes("Allowed once")),
    ).toBe(true);
  });

  it("defers the 10-minute grant clock while paused until resume (F13) and releases screen lease on park (M9)", async () => {
    const s = await setupBot("pause");
    const owner = await seedOwner(s.hub);
    const mac = await connectMachine(s.hub, `mac_${crypto.randomUUID()}`, `pz-${crypto.randomUUID().slice(0, 6)}`);

    await s.stub.scriptTurns([
      {
        kind: "tool",
        name: "get_window_state",
        args: { machine: mac.name },
      },
      {
        kind: "tool",
        name: "ask_owner_first",
        args: {
          kind: "pay",
          question: "Pay $42?",
          machine: mac.name,
          target: "Pay $42",
        },
      },
      { kind: "text", text: "Resumed after pause." },
    ]);

    const sent = await s.stub.sendMessage({
      botId: s.botId,
      sessionId: s.sessionId,
      sessionTitle: "Flight",
      text: "Pay now",
    });
    expect(sent.accepted).toBe(true);

    let approvalId = "";
    let argsJson = "";
    let runId = "";
    await waitUntil(
      async () => {
        const list = await s.hub.listApprovals({ botId: s.botId, status: "pending" });
        if (list.length === 1 && list[0]!.kind === "step") {
          approvalId = list[0]!.id;
          argsJson = list[0]!.argumentsJson ?? "";
          runId = list[0]!.runId;
          return true;
        }
        return false;
      },
      3_000,
      async () => JSON.stringify({ evs: await s.stub.listEvents(s.botId, 0), aprs: await s.hub.listApprovals({ botId: s.botId }) }),
    );

    // Screen lease is released when ask_owner_first parks (M9).
    expect(await s.hub.getScreenLease(mac.machineId)).toBeNull();

    // Pause BEFORE owner allows.
    const paused = await s.stub.pause(s.botId, s.sessionId);
    expect(paused.paused).toBe(true);

    const decided = await owner.decideAllowOnce(s.botId, approvalId, argsJson);
    expect(decided.ok).toBe(true);
    await s.stub.applyApprovalDecision(s.botId, approvalId);

    await new Promise((r) => setTimeout(r, 150));
    const whilePaused = await s.hub.getApproval(approvalId);
    expect(whilePaused?.status).toBe("approved");
    expect(whilePaused?.stepGrantExpiresAt).toBeNull();

    // Stop while paused with an approved unused step grant -> endStepGrantsForRun cancels it (M11)!
    const stopDuringPause = await s.stub.stop(s.botId, s.sessionId);
    expect(stopDuringPause.stopped).toBe(true);
    await waitUntil(async () => (await s.hub.getApproval(approvalId))?.stepGrantResult === "cancelled");
    expect(runId).toBeTruthy();
  });

  it("resumes a paused approved grant when resumed (F13)", async () => {
    const s = await setupBot("pause-resume");
    const owner = await seedOwner(s.hub);
    const mac = await connectMachine(s.hub, `mac_${crypto.randomUUID()}`, `pr-${crypto.randomUUID().slice(0, 6)}`);

    await s.stub.scriptTurns([
      {
        kind: "tool",
        name: "ask_owner_first",
        args: {
          kind: "pay",
          question: "Pay $19?",
          machine: mac.name,
          target: "Pay $19",
        },
      },
      { kind: "text", text: "Resumed after pause." },
    ]);
    const sent = await s.stub.sendMessage({
      botId: s.botId,
      sessionId: s.sessionId,
      sessionTitle: "Flight",
      text: "Pay $19",
    });
    expect(sent.accepted).toBe(true);
    let approvalId = "";
    let argsJson = "";
    let runId = "";
    await waitUntil(async () => {
      const list = await s.hub.listApprovals({ botId: s.botId, status: "pending" });
      if (list.length === 1 && list[0]!.kind === "step") {
        approvalId = list[0]!.id;
        argsJson = list[0]!.argumentsJson ?? "";
        runId = list[0]!.runId;
        return true;
      }
      return false;
    });
    const paused = await s.stub.pause(s.botId, s.sessionId);
    expect(paused.paused).toBe(true);
    const decided = await owner.decideAllowOnce(s.botId, approvalId, argsJson);
    expect(decided.ok).toBe(true);
    await s.stub.applyApprovalDecision(s.botId, approvalId);
    await new Promise((r) => setTimeout(r, 100));
    expect((await s.hub.getApproval(approvalId))?.stepGrantExpiresAt).toBeNull();
    // Item 6: approval.resolved MUST already be emitted while paused so other devices close the card!
    const evsWhilePaused = await s.stub.listEvents(s.botId, 0);
    expect(
      evsWhilePaused.some((e) => e.type === "approval.resolved" && e.approval.id === approvalId),
    ).toBe(true);

    const resumed = await s.stub.resume(s.botId, s.sessionId);
    expect(resumed.resumed).toBe(true);
    await waitUntil(async () => {
      const evs = await s.stub.listEvents(s.botId, 0);
      return evs.some((e) => e.type === "run.finished" && e.runId === runId);
    });
    const pzEvs = await s.stub.listEvents(s.botId, 0);
    const pzFin = pzEvs.find((e) => e.type === "run.finished" && e.runId === runId);
    expect(pzFin && pzFin.type === "run.finished" ? pzFin.status : pzFin, JSON.stringify(pzEvs)).toBe("done");
    const afterResume = await s.hub.getApproval(approvalId);
    expect(afterResume?.stepGrantExpiresAt).not.toBeNull();
    // Item 6: a second approval.resolved carrying grantExpiresAt MUST also be emitted after resume!
    expect(
      pzEvs.some(
        (e) =>
          e.type === "approval.resolved" &&
          e.approval.id === approvalId &&
          e.approval.step?.grantExpiresAt !== null,
      ),
    ).toBe(true);
  });

  it("survives BotDO restart while parked, cancels pending approvals on stop (M11, F18), and wakes on cancel without decision", async () => {
    const s = await setupBot("restart");
    const owner = await seedOwner(s.hub);
    const mac = await connectMachine(s.hub, `mac_${crypto.randomUUID()}`, `rs-${crypto.randomUUID().slice(0, 6)}`);

    await s.stub.scriptTurns([
      {
        kind: "tool",
        name: "ask_owner_first",
        args: {
          kind: "send",
          question: "Post update?",
          machine: mac.name,
          target: "Post",
        },
      },
      { kind: "text", text: "Done after restart." },
    ]);

    const sent = await s.stub.sendMessage({
      botId: s.botId,
      sessionId: s.sessionId,
      sessionTitle: "Flight",
      text: "Post",
    });
    expect(sent.accepted).toBe(true);

    let approvalId = "";
    let argsJson = "";
    let runId = "";
    await waitUntil(
      async () => {
        const list = await s.hub.listApprovals({ botId: s.botId, status: "pending" });
        if (list.length === 1 && list[0]!.kind === "step") {
          approvalId = list[0]!.id;
          argsJson = list[0]!.argumentsJson ?? "";
          runId = list[0]!.runId;
          return true;
        }
        return false;
      },
      3_000,
      async () => JSON.stringify({ evs: await s.stub.listEvents(s.botId, 0), aprs: await s.hub.listApprovals({ botId: s.botId }) }),
    );

    const decided = await owner.decideAllowOnce(s.botId, approvalId, argsJson);
    expect(decided.ok).toBe(true);
    await evictDurableObject(s.stub as never);
    const restarted = env.BOT.get(env.BOT.idFromName(s.botId)) as unknown as BotRpc;
    await runInDurableObject(restarted as never, async (bot: BotDO) => {
      await bot.configureTestModel({ turns: [{ kind: "text", text: "Done after restart." }] });
    });
    await restarted.applyApprovalDecision(s.botId, approvalId);
    await waitUntil(async () => {
      const evs = await restarted.listEvents(s.botId, 0);
      return evs.some((e) => e.type === "run.finished" && e.runId === runId);
    });
    const rsEvs = await restarted.listEvents(s.botId, 0);
    const rsFin = rsEvs.find((e) => e.type === "run.finished" && e.runId === runId);
    expect(rsFin && rsFin.type === "run.finished" ? rsFin.status : rsFin, JSON.stringify(rsEvs)).toBe("done");

    // Second run: stop while parked cancels pending approval cleanly (M11, F18).
    await restarted.scriptTurns([
      {
        kind: "tool",
        name: "ask_owner_first",
        args: {
          kind: "delete",
          question: "Delete old backup?",
          machine: mac.name,
          target: "Delete",
        },
      },
      { kind: "text", text: "Never reached." },
    ]);
    await restarted.sendMessage({
      botId: s.botId,
      sessionId: s.sessionId,
      sessionTitle: "Flight",
      text: "Delete",
    });
    let stopAprId = "";
    await waitUntil(async () => {
      const evs = await restarted.listEvents(s.botId, 0);
      const req = evs.find((e) => e.type === "approval.requested" && e.approval.id !== approvalId);
      if (req && req.type === "approval.requested") {
        stopAprId = req.approval.id;
        return true;
      }
      return false;
    });
    const stopped = await restarted.stop(s.botId, s.sessionId);
    expect(stopped.stopped).toBe(true);
    await waitUntil(async () => (await s.hub.getApproval(stopAprId))?.status === "cancelled");
    expect((await s.hub.getApproval(stopAprId))?.stepGrantResult).toBe("cancelled");

    // Third run: cancel without `decision` wakes parked tool (item 4).
    await restarted.scriptTurns([
      {
        kind: "tool",
        name: "ask_owner_first",
        args: {
          kind: "delete",
          question: "Delete old logs?",
          machine: mac.name,
          target: "Delete",
        },
      },
      { kind: "text", text: "Stopped as requested." },
    ]);
    const sent3 = await restarted.sendMessage({
      botId: s.botId,
      sessionId: s.sessionId,
      sessionTitle: "Flight",
      text: "Clean logs",
    });
    expect(sent3.accepted).toBe(true);
    let cancelAprId = "";
    let runId3 = "";
    await waitUntil(async () => {
      const list = await s.hub.listApprovals({ botId: s.botId, status: "pending" });
      const req = list.find(
        (a) => a.kind === "step" && a.id !== approvalId && a.id !== stopAprId,
      );
      if (req) {
        cancelAprId = req.id;
        runId3 = req.runId;
        return true;
      }
      return false;
    });
    await s.hub.resolveApproval(cancelAprId, { status: "cancelled" });
    await waitUntil(async () => {
      const evs = await restarted.listEvents(s.botId, 0);
      return evs.some((e) => e.type === "run.finished" && e.runId === runId3 && e.status === "done");
    });
    const toolCalls = await restarted.getToolCalls(s.botId, runId3);
    expect(
      toolCalls.some((c) => c.tool_name === "ask_owner_first" && (c.output ?? "").includes("cancelled")),
    ).toBe(true);
  });
});
