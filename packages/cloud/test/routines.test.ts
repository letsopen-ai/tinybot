import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { env, evictDurableObject, runInDurableObject } from "cloudflare:test";
import { createExecutionContext } from "cloudflare:test";
import type {
  ApiEvent,
  ApiHistory,
  ApiRoutine,
  ApiRoutineSchedule,
  CallFrame,
  Frame,
  StatusFrame,
  ToolDescriptor,
} from "@tinybots/protocol";
import { parseFrameJson, serializeFrame } from "@tinybots/protocol";
import { handleApi } from "../src/api/index";
import type { BotDO } from "../src/bot-do";
import type { HubDO } from "../src/hub-do";
import type { Env } from "../src/env";
import { HubStore } from "../src/hub/store";
import { buildSystemPrompt } from "../src/bot/system-prompt";
import { RoutineScheduler } from "../src/routines/scheduler";
import { handleMachinePublic } from "../src/machines";
import {
  describeRoutineSchedule,
  nextRoutineRun,
  nextRoutineRunAfterOccurrence,
  normalizeRoutineSchedule,
  zonedLocalToUtc,
  formatLocalDateTime,
  routineToolText,
} from "../src/routines";
import { addActiveMachine, hubStub } from "./helpers";

interface BotRpc {
  configureTestModel(input?: unknown): Promise<void>;
  scriptTurns(turns: readonly unknown[]): Promise<void>;
  sendMessage(input: {
    botId: string;
    sessionId: string;
    sessionTitle: string;
    text: string;
    clientId?: string;
    timeZone?: string;
  }): Promise<any>;
  listEvents(botId: string, after?: number): Promise<ApiEvent[]>;
  getToolCalls(
    botId: string,
    runId?: string,
  ): Promise<
    Array<{
      run_id: string | null;
      call_id: string;
      tool_name: string;
      status: string;
      output: string | null;
    }>
  >;
  getHistory(botId: string, session: unknown): Promise<ApiHistory>;
  stop(botId: string, sessionId: string): Promise<{ stopped: boolean; runId?: string }>;
  failNextRoutineStarts(count: number): Promise<void>;
}

const T0 = Date.parse("2026-12-18T07:00:00Z");

async function api(path: string, init: RequestInit = {}): Promise<Response> {
  const request = new Request(`https://tinybot.test${path}`, {
    ...init,
    headers: {
      "content-type": "application/json",
      ...(init.headers ?? {}),
    },
  });
  return handleApi(request, env, createExecutionContext(), { deviceId: "dev_test" });
}

async function json<T>(response: Response): Promise<T> {
  return (await response.json()) as T;
}

async function waitUntil(predicate: () => Promise<boolean>, timeoutMs = 10_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await predicate()) return;
    await new Promise((resolve) => setTimeout(resolve, 15));
  }
  throw new Error(`condition not met within ${timeoutMs}ms`);
}

async function setupBot(name: string, options: { connected?: boolean } = {}) {
  const hub = hubStub("hub");
  const botId = `bot_r_${name}`;
  if (options.connected !== false) {
    await hub.upsertModelConnection({
      id: "ai_gateway",
      kind: "ai_gateway",
      label: "Cloudflare AI Gateway",
      configJson: JSON.stringify({ gatewayId: "test-gateway", modelId: "fake-model" }),
      status: "ready",
    });
  }
  await hub.createBot({
    id: botId,
    name: `Routine ${name}`,
    ...(options.connected === false
      ? {}
      : { modelConnectionId: "ai_gateway", modelId: "fake-model" }),
  });
  const raw = env.BOT.get(env.BOT.idFromName(botId));
  const stub = raw as unknown as BotRpc;
  await runInDurableObject(raw as never, async (bot: BotDO) => {
    await bot.configureTestModel({ turns: [] });
  });
  return { hub, botId, raw, stub };
}

async function fireAlarm(hub: ReturnType<typeof hubStub>): Promise<void> {
  await runInDurableObject(hub as never, async (instance) => {
    await (instance as HubDO).alarm();
  });
}

async function createRoutine(
  hub: ReturnType<typeof hubStub>,
  botId: string,
  input: {
    id?: string;
    name?: string;
    prompt?: string;
    schedule?: ApiRoutineSchedule;
    timeZone?: string;
  } = {},
) {
  return hub.createRoutine({
    ...(input.id ? { id: input.id } : {}),
    botId,
    name: input.name ?? "Morning brief",
    prompt: input.prompt ?? "Summarize the news.",
    schedule: input.schedule ?? { kind: "daily", time: "08:00" },
    timezone: input.timeZone ?? "UTC",
  });
}

async function waitForRoutineOutcome(
  hub: ReturnType<typeof hubStub>,
  routineId: string,
  outcome: string,
): Promise<void> {
  await waitUntil(async () => {
    const routine = await hub.getRoutine(routineId);
    return routine?.lastOutcome === outcome;
  });
}

async function generateIdentity(): Promise<{ privateKey: CryptoKey; pubkey: string }> {
  const keyPair = (await crypto.subtle.generateKey({ name: "Ed25519" }, true, [
    "sign",
    "verify",
  ])) as CryptoKeyPair;
  const rawPub = new Uint8Array(
    (await crypto.subtle.exportKey("raw", keyPair.publicKey)) as ArrayBuffer,
  );
  let binary = "";
  for (const byte of rawPub) binary += String.fromCharCode(byte);
  const pubkey = btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
  return { privateKey: keyPair.privateKey, pubkey };
}

async function signChallenge(
  privateKey: CryptoKey,
  nonce: string,
  machineId: string,
  hubId: string,
): Promise<string> {
  const payload = new TextEncoder().encode(`${nonce}${machineId}${hubId}`);
  const signature = await crypto.subtle.sign("Ed25519", privateKey, payload);
  let binary = "";
  for (const byte of new Uint8Array(signature)) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

class RoutineTestNode {
  readonly frames: Frame[] = [];
  readonly calls: CallFrame[] = [];
  readonly #waiters: Array<(frame: Frame) => void> = [];
  readonly #queue: Frame[] = [];

  constructor(readonly ws: WebSocket) {
    ws.accept();
    ws.addEventListener("message", (event) => {
      const text =
        typeof event.data === "string"
          ? event.data
          : new TextDecoder().decode(event.data as ArrayBuffer);
      const frame = parseFrameJson(text);
      this.frames.push(frame);
      if (frame.t === "call") {
        this.calls.push(frame);
        this.result(frame);
        return;
      }
      const waiter = this.#waiters.shift();
      if (waiter) waiter(frame);
      else this.#queue.push(frame);
    });
  }

  send(frame: Frame): void {
    this.ws.send(serializeFrame(frame));
  }

  nextFrame(timeoutMs = 3000): Promise<Frame> {
    const queued = this.#queue.shift();
    if (queued) return Promise.resolve(queued);
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("timed out waiting for frame")), timeoutMs);
      this.#waiters.push((frame) => {
        clearTimeout(timer);
        resolve(frame);
      });
    });
  }

  result(frame: CallFrame): void {
    this.send({
      t: "result",
      m: frame.m,
      id: frame.id,
      status: "ok",
      ms: 1,
      mcp: {
        jsonrpc: "2.0",
        id: frame.id,
        result: { content: [{ type: "text", text: "online computer ran the step" }] },
      },
    });
  }

  close(): void {
    try {
      this.ws.close(1000, "test_done");
    } catch {
      // Already closed.
    }
  }
}

async function connectTestNode(
  identity: { privateKey: CryptoKey; pubkey: string },
  machineId: string,
  tools: ToolDescriptor[],
): Promise<RoutineTestNode> {
  const response = await handleMachinePublic(
    new Request("https://tinybot.test/ws/node", { headers: { Upgrade: "websocket" } }),
    env as unknown as Env,
  );
  expect(response?.status).toBe(101);
  const node = new RoutineTestNode(response!.webSocket!);
  node.send({
    t: "hello",
    m: machineId,
    hub_id: "hub_main",
    platform: "macos",
    node_version: "0.1.0",
  });
  const challenge = await node.nextFrame();
  if (challenge.t !== "challenge") throw new Error("expected challenge");
  node.send({
    t: "auth",
    sig: await signChallenge(identity.privateKey, challenge.nonce, machineId, "hub_main"),
  });
  const status: StatusFrame = {
    t: "status",
    m: machineId,
    paused: false,
    tools_hash: "sha256:routine-test",
    tools,
  };
  node.send(status);
  const hub = hubStub("hub");
  await waitUntil(async () => (await hub.getMachineInfo(machineId))?.online === true);
  return node;
}

function fsReadTool(): ToolDescriptor {
  return {
    def: {
      name: "fs_read",
      description: "Read a file.",
      inputSchema: {
        type: "object",
        properties: { path: { type: "string" } },
        required: ["path"],
      },
    },
    kind: "fs",
    readonly: true,
  };
}

beforeEach(async () => {
  const hub = hubStub("hub");
  await hub.setTestNow(T0);
});

afterEach(async () => {
  const hub = hubStub("hub");
  for (const routine of await hub.listRoutines()) {
    await hub.deleteRoutine(routine.id);
  }
  await hub.setTestNow(null);
});

describe("routine schedule calculation", () => {
  it("computes next runs for every schedule kind", () => {
    const now = Date.parse("2026-12-18T07:00:00Z"); // Friday 08:00 in Kyiv? UTC
    expect(nextRoutineRun({ kind: "once", at: now + 60_000 }, "UTC", now)).toBe(now + 60_000);
    expect(nextRoutineRun({ kind: "once", at: now - 1 }, "UTC", now)).toBeNull();
    expect(nextRoutineRun({ kind: "daily", time: "08:00" }, "UTC", now)).toBe(
      Date.parse("2026-12-18T08:00:00Z"),
    );
    expect(nextRoutineRun({ kind: "daily", time: "08:00" }, "UTC", Date.parse("2026-12-18T09:00:00Z"))).toBe(
      Date.parse("2026-12-19T08:00:00Z"),
    );
    // Friday 2026-12-18: next weekday Monday 2026-12-21 at 09:30 UTC.
    expect(
      nextRoutineRun({ kind: "weekdays", days: [1, 2, 3, 4, 5], time: "09:30" }, "UTC", now),
    ).toBe(Date.parse("2026-12-18T09:30:00Z"));
    expect(
      nextRoutineRun(
        { kind: "weekdays", days: [1], time: "09:30" },
        "UTC",
        Date.parse("2026-12-18T10:00:00Z"),
      ),
    ).toBe(Date.parse("2026-12-21T09:30:00Z"));
    expect(nextRoutineRun({ kind: "every", minutes: 15 }, "UTC", now)).toBe(now + 15 * 60_000);
    expect(nextRoutineRun({ kind: "every", minutes: 120 }, "UTC", now)).toBe(now + 120 * 60_000);
    expect(describeRoutineSchedule({ kind: "every", minutes: 120 }, "UTC")).toBe("every 2 hours");
    expect(describeRoutineSchedule({ kind: "every", minutes: 15 }, "UTC")).toBe(
      "every 15 minutes",
    );
  });

  it("enforces the 15 minute minimum and normalizes aliases", () => {
    expect(() => normalizeRoutineSchedule({ kind: "every", minutes: 14 })).toThrow(/at least 15/);
    expect(() => normalizeRoutineSchedule({ kind: "every", hours: 0.1 })).toThrow(/at least 15/);
    expect(normalizeRoutineSchedule({ kind: "every", hours: 2 })).toEqual({
      kind: "every",
      minutes: 120,
    });
    expect(normalizeRoutineSchedule({ kind: "weekdays", weekdays: [5, 1, 1], time: "8:05" })).toEqual({
      kind: "weekdays",
      days: [1, 5],
      time: "08:05",
    });
    expect(() => normalizeRoutineSchedule({ kind: "monthly", day: 32, time: "09:00" })).toThrow();
    expect(() => normalizeRoutineSchedule({ kind: "daily", time: "25:00" })).toThrow();
  });

  it("reads one-off local times in the routine time zone and refuses seconds values", () => {
    expect(
      normalizeRoutineSchedule({ kind: "once", at: "2026-12-19T15:00" }, "Asia/Shanghai"),
    ).toEqual({ kind: "once", at: Date.parse("2026-12-19T07:00:00Z") });
    expect(
      normalizeRoutineSchedule({ kind: "once", at: "2026-12-19T15:00+08:00" }, "UTC"),
    ).toEqual({ kind: "once", at: Date.parse("2026-12-19T07:00:00Z") });
    expect(
      normalizeRoutineSchedule({ kind: "once", at: "2026-12-19T15:00Z" }, "Asia/Shanghai"),
    ).toEqual({ kind: "once", at: Date.parse("2026-12-19T15:00:00Z") });
    expect(
      normalizeRoutineSchedule(
        { kind: "once", at: Date.parse("2026-12-19T07:00:00Z") },
        "Asia/Shanghai",
      ),
    ).toEqual({ kind: "once", at: Date.parse("2026-12-19T07:00:00Z") });
    expect(() =>
      normalizeRoutineSchedule({ kind: "once", at: 1_766_000_000 }, "Asia/Shanghai"),
    ).toThrow(/10\^12|milliseconds/);
    expect(() =>
      normalizeRoutineSchedule({ kind: "once", at: "2026-12-19T15:00" }, "Not/AZone"),
    ).toThrow(/time zone/i);
  });

  it("handles both DST changes in two time zones", () => {
    // America/New_York springs forward 2026-03-08 02:00 -> 03:00.
    const nySpring = nextRoutineRun(
      { kind: "daily", time: "02:30" },
      "America/New_York",
      Date.parse("2026-03-08T05:00:00Z"),
    )!;
    expect(new Date(nySpring).toISOString()).toBe("2026-03-08T07:00:00.000Z");
    expect(formatLocalDateTime(nySpring, "America/New_York")).toBe("2026-03-08 03:00");
    // Same wall time the next day exists and is 02:30 local (EDT).
    const nyNext = nextRoutineRunAfterOccurrence(
      { kind: "daily", time: "02:30" },
      "America/New_York",
      nySpring,
      nySpring,
    )!;
    expect(new Date(nyNext).toISOString()).toBe("2026-03-09T06:30:00.000Z");

    // America/New_York falls back 2026-11-01 02:00 -> 01:00.
    const nyFall = nextRoutineRun(
      { kind: "daily", time: "01:30" },
      "America/New_York",
      Date.parse("2026-11-01T00:00:00Z"),
    )!;
    expect(new Date(nyFall).toISOString()).toBe("2026-11-01T05:30:00.000Z");
    // Next day 01:30 is EST (UTC-5), not the repeated second occurrence.
    const nyFallNext = nextRoutineRunAfterOccurrence(
      { kind: "daily", time: "01:30" },
      "America/New_York",
      nyFall,
      nyFall,
    )!;
    expect(new Date(nyFallNext).toISOString()).toBe("2026-11-02T06:30:00.000Z");

    // Europe/Berlin springs forward 2026-03-29 02:00 -> 03:00.
    const berlinSpring = nextRoutineRun(
      { kind: "daily", time: "02:30" },
      "Europe/Berlin",
      Date.parse("2026-03-29T00:00:00Z"),
    )!;
    expect(formatLocalDateTime(berlinSpring, "Europe/Berlin")).toBe("2026-03-29 03:00");
    expect(new Date(berlinSpring).toISOString()).toBe("2026-03-29T01:00:00.000Z");

    // Europe/Berlin falls back 2026-10-25 03:00 -> 02:00.
    const berlinFall = nextRoutineRun(
      { kind: "daily", time: "02:30" },
      "Europe/Berlin",
      Date.parse("2026-10-25T00:00:00Z"),
    )!;
    // First occurrence (CEST, UTC+2) only.
    expect(new Date(berlinFall).toISOString()).toBe("2026-10-25T00:30:00.000Z");
    expect(formatLocalDateTime(berlinFall, "Europe/Berlin")).toBe("2026-10-25 02:30");
    expect(
      zonedLocalToUtc(2026, 10, 25, 2, 30, "Europe/Berlin"),
    ).toBe(Date.parse("2026-10-25T00:30:00Z"));
  });

  it("handles month ends, leap years and months without the chosen day", () => {
    // Day 31 skips months without a 31st.
    expect(
      nextRoutineRun(
        { kind: "monthly", day: 31, time: "09:00" },
        "America/New_York",
        Date.parse("2026-01-31T15:00:00Z"),
      ),
    ).toBe(Date.parse("2026-03-31T13:00:00Z"));
    // Day 29 exists in leap February 2028, not in 2026.
    expect(
      nextRoutineRun(
        { kind: "monthly", day: 29, time: "09:00" },
        "UTC",
        Date.parse("2026-02-01T00:00:00Z"),
      ),
    ).toBe(Date.parse("2026-03-29T09:00:00Z"));
    expect(
      nextRoutineRun(
        { kind: "monthly", day: 29, time: "09:00" },
        "UTC",
        Date.parse("2028-02-01T00:00:00Z"),
      ),
    ).toBe(Date.parse("2028-02-29T09:00:00Z"));
    // Day 30 from Jan 30 skips February to March 30.
    expect(
      nextRoutineRun(
        { kind: "monthly", day: 30, time: "09:00" },
        "UTC",
        Date.parse("2026-01-30T10:00:00Z"),
      ),
    ).toBe(Date.parse("2026-03-30T09:00:00Z"));
    // A leap day itself is valid.
    expect(
      nextRoutineRun(
        { kind: "monthly", day: 28, time: "09:00" },
        "UTC",
        Date.parse("2026-02-28T10:00:00Z"),
      ),
    ).toBe(Date.parse("2026-03-28T09:00:00Z"));
  });

  it("adds the routine system prompt line", () => {
    const prompt = buildSystemPrompt({
      now: new Date(T0),
      machines: [],
      origin: "routine",
      routineName: "Morning brief",
    });
    expect(prompt).toContain("Nobody is watching");
    expect(prompt).toContain("do not ask questions");
    expect(prompt).toContain("Morning brief");
  });
});

describe("routines in workerd with the fake model and controlled time", () => {
  it("fires a scheduled routine, creates and reuses a titled session, and emits events", async () => {
    const s = await setupBot("fire");
    await s.hub.setTestNow(T0);
    const created = await createRoutine(s.hub, s.botId, {
      name: "Morning brief",
      prompt: "Summarize the news I care about.",
      schedule: { kind: "daily", time: "08:00" },
      timeZone: "UTC",
    });
    expect(created.nextRunAt).toBe(Date.parse("2026-12-18T08:00:00Z"));
    expect(created.timezone).toBe("UTC");

    await s.stub.scriptTurns([{ kind: "text", text: "Here is your news summary." }]);
    await s.hub.setTestNow(Date.parse("2026-12-18T08:00:00Z"));
    await fireAlarm(s.hub);
    await waitForRoutineOutcome(s.hub, created.id, "finished");

    const routine = (await s.hub.getRoutine(created.id))!;
    expect(routine.sessionId).not.toBeNull();
    expect(routine.nextRunAt).toBe(Date.parse("2026-12-19T08:00:00Z"));
    const session = (await s.hub.getSession(routine.sessionId!))!;
    expect(session.title).toBe("Morning brief");
    expect(session.botId).toBe(s.botId);

    const history = await s.stub.getHistory(s.botId, session);
    expect(history.messages.map((message) => message.role)).toEqual(["user", "assistant"]);
    expect(history.messages[0]?.text).toBe("Summarize the news I care about.");
    expect(history.messages[1]?.text).toBe("Here is your news summary.");

    const events = await s.stub.listEvents(s.botId, 0);
    const started = events.find(
      (event) => event.type === "run.started" && event.run?.origin === "routine",
    );
    expect(started).toBeTruthy();
    expect(
      events.some(
        (event) =>
          event.type === "routine.changed" &&
          event.action === "created" &&
          event.routineId === created.id,
      ),
    ).toBe(false); // created directly in the store; API/tool creation emits this
    expect(
      events.some(
        (event) => event.type === "routine.fired" && event.status === "started",
      ),
    ).toBe(true);

    // Second occurrence reuses the same routine session.
    await s.stub.scriptTurns([{ kind: "text", text: "Second summary." }]);
    await s.hub.setTestNow(Date.parse("2026-12-19T08:00:00Z"));
    await fireAlarm(s.hub);
    await waitUntil(async () => {
      const r = await s.hub.getRoutine(created.id);
      return r?.nextRunAt === Date.parse("2026-12-20T08:00:00Z") && r.lastOutcome === "finished";
    });
    const after = (await s.hub.getRoutine(created.id))!;
    expect(after.sessionId).toBe(routine.sessionId);
    const history2 = await s.stub.getHistory(s.botId, session);
    expect(history2.messages.map((message) => message.role)).toEqual([
      "user",
      "assistant",
      "user",
      "assistant",
    ]);
  });

  it("records an offline computer as skipped_machine_offline and never duplicates it on retry", async () => {
    const s = await setupBot("offline_step");
    const offlineIdentity = await generateIdentity();
    const onlineIdentity = await generateIdentity();
    const offline = await addActiveMachine(s.hub, {
      id: "m_offline_step",
      name: "mac-mini",
      pubkey: offlineIdentity.pubkey,
    });
    const online = await addActiveMachine(s.hub, {
      id: "m_online_step",
      name: "studio",
      pubkey: onlineIdentity.pubkey,
    });
    const offlineNode = await connectTestNode(offlineIdentity, offline.id, [fsReadTool()]);
    const node = await connectTestNode(onlineIdentity, online.id, [fsReadTool()]);
    offlineNode.close();
    await waitUntil(async () => (await s.hub.getMachineInfo(offline.id))?.online === false);
    const due = Date.parse("2026-12-18T08:00:00Z");
    await s.hub.setTestNow(T0);
    const routine = await createRoutine(s.hub, s.botId, {
      name: "Offline step",
      prompt: "Read the note on the usual computer.",
    });
    await s.stub.scriptTurns([
      {
        kind: "toolCall",
        name: "fs_read",
        args: { machine: offline.name, path: "~/note.txt" },
        id: "call_offline_step_1",
      },
      {
        kind: "toolCall",
        name: "fs_read",
        args: { machine: online.name, path: "~/note.txt" },
        id: "call_online_step_1",
      },
      { kind: "text", text: "Read the note on the computer that was online." },
    ]);

    await s.hub.setTestNow(due);
    await fireAlarm(s.hub);
    await waitForRoutineOutcome(s.hub, routine.id, "skipped_machine_offline");

    const after = (await s.hub.getRoutine(routine.id))!;
    expect(after.lastOutcome).toBe("skipped_machine_offline");
    expect(after.lastReason).toBe(`${offline.name} was offline`);
    expect(routineToolText(after)).toContain(
      `finished, but ${offline.name} was offline`,
    );
    // The online computer's step still ran, and the run finished its reply.
    expect(node.calls).toHaveLength(1);
    const session = (await s.hub.getSession(after.sessionId!))!;
    const history = await s.stub.getHistory(s.botId, session);
    expect(history.messages.at(-1)?.text).toBe(
      "Read the note on the computer that was online.",
    );

    const skipped = (await s.stub.getToolCalls(s.botId)).filter(
      (call) => call.status === "skipped_machine_offline",
    );
    expect(skipped).toHaveLength(1);
    expect(skipped[0]).toMatchObject({
      tool_name: "fs_read",
      machine_name: offline.name,
      status: "skipped_machine_offline",
    });
    expect(skipped[0]!.output).toContain(`Computer '${offline.name}' is offline`);
    expect(skipped[0]!.output).toContain("Nothing was queued");
    const runId = skipped[0]!.run_id!;
    const actions = await s.hub.listActions({ runId });
    expect(actions).toMatchObject([
      {
        callId: `${runId}:call_offline_step_1`,
        origin: "routine",
        machineId: offline.id,
        toolName: "fs_read",
        status: "skipped_machine_offline",
      },
    ]);

    // Retry the occurrence after a restart: the Bot DO reuses the accepted run,
    // so the skipped step is not recorded a second time.
    await runInDurableObject(s.hub as never, (_instance, state) => {
      state.storage.sql.exec("DELETE FROM routine_occurrences");
    });
    await s.hub.updateRoutine(routine.id, { nextRunAt: due });
    await s.stub.scriptTurns([{ kind: "text", text: "Must not run again." }]);
    await evictDurableObject(s.raw as never);
    await fireAlarm(s.hub);
    await new Promise((resolve) => setTimeout(resolve, 80));

    const afterRetry = (await s.stub.getToolCalls(s.botId)).filter(
      (call) => call.status === "skipped_machine_offline",
    );
    expect(afterRetry).toHaveLength(1);
    expect(await s.hub.listActions({ runId })).toHaveLength(1);
    expect((await s.hub.getRoutine(routine.id))!.lastOutcome).toBe(
      "skipped_machine_offline",
    );
    node.close();
  });

  it("never runs a duplicate occurrence twice, including after a simulated Hub restart", async () => {
    const s = await setupBot("duplicate");
    const due = Date.parse("2026-12-18T08:00:00Z");
    await s.hub.setTestNow(T0);
    const routine = await createRoutine(s.hub, s.botId, {
      name: "Once daily",
      prompt: "Run once.",
    });
    expect(routine.nextRunAt).toBe(due);

    await s.stub.scriptTurns([{ kind: "text", text: "First run." }]);
    await s.hub.setTestNow(due);
    await fireAlarm(s.hub);
    await waitForRoutineOutcome(s.hub, routine.id, "finished");
    const firstEvents = await s.stub.listEvents(s.botId, 0);
    const runStarted = firstEvents.filter((event) => event.type === "run.started");
    expect(runStarted).toHaveLength(1);
    const firstRunId = runStarted[0]!.type === "run.started" ? runStarted[0]!.run.id : "";

    // Duplicate alarm at the same time must not fire again.
    await fireAlarm(s.hub);
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(
      (await s.stub.listEvents(s.botId, 0)).filter((event) => event.type === "run.started"),
    ).toHaveLength(1);

    // Simulate a Hub restart after the Bot DO accepted the run but before the
    // Hub recorded it: remove the Hub occurrence row and roll nextRunAt back.
    await runInDurableObject(s.hub as never, (_instance, state) => {
      state.storage.sql.exec("DELETE FROM routine_occurrences");
    });
    await s.hub.updateRoutine(routine.id, { nextRunAt: due });
    await s.stub.scriptTurns([{ kind: "text", text: "Must not run." }]);
    await evictDurableObject(s.raw as never);
    await fireAlarm(s.hub);
    await new Promise((resolve) => setTimeout(resolve, 80));
    const eventsAfter = await s.stub.listEvents(s.botId, 0);
    expect(eventsAfter.filter((event) => event.type === "run.started")).toHaveLength(1);
    expect(eventsAfter.some((event) => event.type === "run.finished" && event.runId === firstRunId)).toBe(
      true,
    );
    // The Bot DO deduplication is also visible directly.
    const session = (await s.hub.getSession((await s.hub.getRoutine(routine.id))!.sessionId!))!;
    const history = await s.stub.getHistory(s.botId, session);
    expect(history.messages).toHaveLength(2);
  });

  it("runs a missed occurrence once when under an hour late, otherwise skips it without backlog", async () => {
    const s = await setupBot("missed");
    const due = Date.parse("2026-12-18T08:00:00Z");
    await s.hub.setTestNow(T0);
    const under = await createRoutine(s.hub, s.botId, {
      id: "rt_under",
      name: "Under hour",
      prompt: "Do the task.",
    });
    await s.stub.scriptTurns([{ kind: "text", text: "Late but done." }]);
    await s.hub.setTestNow(due + 30 * 60_000);
    await fireAlarm(s.hub);
    await waitForRoutineOutcome(s.hub, under.id, "finished");
    const underAfter = (await s.hub.getRoutine(under.id))!;
    expect(underAfter.nextRunAt).toBe(Date.parse("2026-12-19T08:00:00Z"));
    const history = await s.stub.getHistory(
      s.botId,
      (await s.hub.getSession(underAfter.sessionId!))!,
    );
    expect(history.messages).toHaveLength(2);

    // Over an hour late: skip, record the reason, advance to the future, and do
    // not catch up a backlog.
    await s.hub.deleteRoutine(under.id);
    await s.hub.setTestNow(T0);
    const over = await createRoutine(s.hub, s.botId, {
      id: "rt_over",
      name: "Over hour",
      prompt: "Too late.",
    });
    await s.hub.setTestNow(due + 2 * 60 * 60_000);
    await fireAlarm(s.hub);
    await waitForRoutineOutcome(s.hub, over.id, "skipped");
    const overAfter = (await s.hub.getRoutine(over.id))!;
    expect(overAfter.lastReason).toMatch(/more than an hour/);
    expect(overAfter.sessionId).toBeNull();
    expect(overAfter.nextRunAt).toBe(Date.parse("2026-12-19T08:00:00Z"));
    await fireAlarm(s.hub);
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(
      (await s.stub.listEvents(s.botId, 0)).filter(
        (event) => event.type === "run.started" && event.sessionId === overAfter.sessionId,
      ),
    ).toHaveLength(0);
  });

  describe("one-time tasks", () => {
    const due = Date.parse("2026-12-18T08:00:00Z");
    const oneTime = async (s: Awaited<ReturnType<typeof setupBot>>, id: string) => {
      await s.hub.setTestNow(T0);
      return createRoutine(s.hub, s.botId, {
        id,
        name: "Call the bank",
        schedule: { kind: "once", at: due },
      });
    };
    const runs = async (s: Awaited<ReturnType<typeof setupBot>>) =>
      (await s.stub.listEvents(s.botId, 0)).filter((event) => event.type === "run.started").length;
    const cancel = (id: string) => api(`/api/routines/${id}/cancel`, { method: "POST" });
    const restore = (id: string) => api(`/api/routines/${id}/restore`, { method: "POST" });

    it("fires exactly once over repeated alarms and restarts, and shows in Work", async () => {
      const s = await setupBot("once-exact");
      const task = await oneTime(s, "rt_once_exact");
      await s.stub.scriptTurns([{ kind: "text", text: "Called the bank." }]);
      await evictDurableObject(s.hub as never);
      await s.hub.setTestNow(due);
      await Promise.all([fireAlarm(s.hub), fireAlarm(s.hub)]);
      await evictDurableObject(s.hub as never);
      await s.hub.setTestNow(due + 60_000);
      await fireAlarm(s.hub);
      await waitForRoutineOutcome(s.hub, task.id, "finished");
      await s.hub.setTestNow(due + 86_400_000);
      await fireAlarm(s.hub);
      expect(await runs(s)).toBe(1);
      const after = (await s.hub.getRoutine(task.id))!;
      expect(after).toMatchObject({ nextRunAt: null, missedAt: null, cancelledAt: null });
      const work = await runInDurableObject(s.raw as never, (bot: BotDO) =>
        bot.listWork(s.botId),
      );
      expect(work.finished).toMatchObject([
        { origin: "routine", sessionId: after.sessionId, result: "Called the bank." },
      ]);
      expect((await cancel(task.id)).status).toBe(409);
    });

    it("cancels with undo, and a cancelled task never fires", async () => {
      const s = await setupBot("once-cancel");
      const task = await oneTime(s, "rt_once_cancel");
      expect((await cancel(task.id)).status).toBe(200);
      expect((await cancel(task.id)).status).toBe(200);
      expect(await s.hub.listRoutines(s.botId)).toEqual([]);
      await evictDurableObject(s.hub as never);
      await s.hub.setTestNow(T0);
      expect((await restore(task.id)).status).toBe(200);
      expect((await s.hub.getRoutine(task.id))!.nextRunAt).toBe(due);
      expect((await cancel(task.id)).status).toBe(200);
      await s.hub.setTestNow(due);
      await fireAlarm(s.hub);
      expect(await runs(s)).toBe(0);
      // Its time has passed, so undo can not bring it back.
      expect((await restore(task.id)).status).toBe(409);
      const changed = (await s.stub.listEvents(s.botId, 0)).filter(
        (event) => event.type === "routine.changed",
      );
      expect(changed.length).toBeGreaterThan(0);
    });

    it("cancels a paused task, but not a routine", async () => {
      const s = await setupBot("once-paused");
      const task = await oneTime(s, "rt_once_paused");
      await s.hub.updateRoutine(task.id, { enabled: false, nextRunAt: null });
      expect((await cancel(task.id)).status).toBe(200);
      const routine = await createRoutine(s.hub, s.botId, { id: "rt_not_once" });
      expect((await cancel(routine.id)).status).toBe(409);
      expect((await s.hub.getRoutine(routine.id))!.enabled).toBe(true);
    });

    it("keeps a missed task listed with the reason", async () => {
      const s = await setupBot("once-missed");
      const task = await oneTime(s, "rt_once_missed");
      await s.hub.setTestNow(due + 2 * 3_600_000);
      await fireAlarm(s.hub);
      const listed = await s.hub.listRoutines(s.botId);
      expect(listed).toMatchObject([
        {
          id: task.id,
          missedAt: due + 2 * 3_600_000,
          lastReason: "missed by more than an hour",
          nextRunAt: null,
        },
      ]);
      expect(await runs(s)).toBe(0);
    });

    it("run now uses up the one occurrence", async () => {
      const s = await setupBot("once-now");
      const task = await oneTime(s, "rt_once_now");
      await s.stub.scriptTurns([{ kind: "text", text: "Early." }]);
      expect((await s.hub.runRoutineNow(task.id)).started).toBe(true);
      await waitForRoutineOutcome(s.hub, task.id, "finished");
      await s.hub.setTestNow(due);
      await fireAlarm(s.hub);
      await new Promise((resolve) => setTimeout(resolve, 50));
      expect(await runs(s)).toBe(1);
    });
  });

  it("waits for a busy bot, retries, and runs once free", async () => {
    const s = await setupBot("busy");
    const session = await s.hub.createSession({ botId: s.botId, title: "Chat" });
    await s.stub.scriptTurns([
      { kind: "toolCall", name: "current_time", args: {}, id: "call_busy_1" },
      { kind: "text", text: "Chat done." },
    ]);
    await runInDurableObject(s.raw as never, async (bot: BotDO) => {
      await bot.setHoldTool(null, true);
    });
    const chat = await s.stub.sendMessage({
      botId: s.botId,
      sessionId: session.id,
      sessionTitle: session.title,
      text: "Keep busy",
    });
    expect(chat.accepted).toBe(true);
    await waitUntil(async () => {
      const raw = await runInDurableObject(s.raw as never, async (bot: BotDO) =>
        bot.getDebugState(s.botId),
      );
      return raw.parkedTools.length > 0;
    });

    const due = Date.parse("2026-12-18T08:00:00Z");
    await s.hub.setTestNow(T0);
    const routine = await createRoutine(s.hub, s.botId, {
      name: "Busy retry",
      prompt: "Run after chat.",
    });
    await s.stub.scriptTurns([{ kind: "text", text: "Routine reply." }]);
    await s.hub.setTestNow(due);
    await fireAlarm(s.hub);
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect((await s.stub.listEvents(s.botId, 0)).some((e) => e.type === "routine.fired")).toBe(
      false,
    );
    expect((await s.hub.getRoutine(routine.id))?.lastOutcome).toBeNull();

    // Still busy after 30 seconds: waits again.
    await s.hub.setTestNow(due + 30_000);
    await fireAlarm(s.hub);
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect((await s.stub.listEvents(s.botId, 0)).some((e) => e.type === "routine.fired")).toBe(
      false,
    );

    // Free the bot, then the next retry starts the routine.
    await s.stub.stop(s.botId, session.id);
    await waitUntil(async () =>
      (await s.stub.listEvents(s.botId, 0)).some(
        (event) => event.type === "run.finished" && event.status === "stopped",
      ),
    );
    await s.hub.setTestNow(due + 60_000);
    await fireAlarm(s.hub);
    await waitForRoutineOutcome(s.hub, routine.id, "finished");
    const after = (await s.hub.getRoutine(routine.id))!;
    expect(after.sessionId).not.toBeNull();
    const history = await s.stub.getHistory(
      s.botId,
      (await s.hub.getSession(after.sessionId!))!,
    );
    expect(history.messages[1]?.text).toBe("Routine reply.");
  });

  it("skips a routine after the bot stays busy for about 30 minutes", async () => {
    const s = await setupBot("busy-skip");
    const session = await s.hub.createSession({ botId: s.botId, title: "Chat" });
    await s.stub.scriptTurns([
      { kind: "toolCall", name: "current_time", args: {}, id: "call_busy_2" },
      { kind: "text", text: "Chat done." },
    ]);
    await runInDurableObject(s.raw as never, async (bot: BotDO) => {
      await bot.setHoldTool(null, true);
    });
    await s.stub.sendMessage({
      botId: s.botId,
      sessionId: session.id,
      sessionTitle: session.title,
      text: "Keep busy",
    });
    await waitUntil(async () => {
      const raw = await runInDurableObject(s.raw as never, async (bot: BotDO) =>
        bot.getDebugState(s.botId),
      );
      return raw.parkedTools.length > 0;
    });
    const due = Date.parse("2026-12-18T08:00:00Z");
    await s.hub.setTestNow(T0);
    const routine = await createRoutine(s.hub, s.botId, {
      name: "Busy skip",
      prompt: "Never runs.",
    });
    await s.hub.setTestNow(due);
    await fireAlarm(s.hub);
    await s.hub.setTestNow(due + 30 * 60_000 + 1_000);
    await fireAlarm(s.hub);
    await waitForRoutineOutcome(s.hub, routine.id, "skipped");
    const after = (await s.hub.getRoutine(routine.id))!;
    expect(after.lastReason).toMatch(/busy/);
    expect(after.nextRunAt).toBe(Date.parse("2026-12-19T08:00:00Z"));
    await s.stub.stop(s.botId, session.id);
  });

  it("retries temporary start failures a few times, then records the failure", async () => {
    const s = await setupBot("temp-fail");
    await s.hub.setTestNow(T0);
    const due = Date.parse("2026-12-18T08:00:00Z");
    const routine = await createRoutine(s.hub, s.botId, {
      name: "Temp failure",
      prompt: "Try to start.",
    });
    await s.stub.failNextRoutineStarts(5);
    await s.hub.setTestNow(due);
    await fireAlarm(s.hub);
    expect((await s.hub.getRoutine(routine.id))?.lastOutcome).toBeNull();
    await s.hub.setTestNow(due + 5_000);
    await fireAlarm(s.hub);
    expect((await s.hub.getRoutine(routine.id))?.lastOutcome).toBeNull();
    await s.hub.setTestNow(due + 10_000);
    await fireAlarm(s.hub);
    await waitForRoutineOutcome(s.hub, routine.id, "failed");
    const after = (await s.hub.getRoutine(routine.id))!;
    expect(after.lastReason).toMatch(/temporary/i);
    expect((await s.stub.listEvents(s.botId, 0)).some((e) => e.type === "run.started")).toBe(
      false,
    );
  });

  it("one failing routine does not stop the others", async () => {
    const bad = await setupBot("bad", { connected: false });
    const good = await setupBot("good");
    const due = Date.parse("2026-12-18T08:00:00Z");
    await bad.hub.setTestNow(T0);
    const badRoutine = await createRoutine(bad.hub, bad.botId, {
      name: "Broken",
      prompt: "Fail.",
    });
    const goodRoutine = await createRoutine(good.hub, good.botId, {
      name: "Healthy",
      prompt: "Succeed.",
    });
    await good.stub.scriptTurns([{ kind: "text", text: "Healthy reply." }]);
    await good.hub.setTestNow(due);
    await fireAlarm(good.hub);
    await waitForRoutineOutcome(good.hub, goodRoutine.id, "finished");
    await waitForRoutineOutcome(bad.hub, badRoutine.id, "failed");
    expect((await bad.hub.getRoutine(badRoutine.id))?.lastReason).toBeTruthy();
  });

  it("records a failed run outcome and supports Stop on a routine run", async () => {
    const s = await setupBot("run-fail");
    await s.hub.setTestNow(T0);
    const due = Date.parse("2026-12-18T08:00:00Z");
    const routine = await createRoutine(s.hub, s.botId, {
      name: "Stoppable",
      prompt: "Do a long task.",
    });
    await runInDurableObject(s.raw as never, async (bot: BotDO) => {
      await bot.setHoldTool(null, true);
    });
    await s.stub.scriptTurns([
      { kind: "toolCall", name: "current_time", args: {}, id: "call_routine_hold" },
      { kind: "text", text: "Should not appear." },
    ]);
    await s.hub.setTestNow(due);
    await fireAlarm(s.hub);
    await waitUntil(async () => {
      const state = await runInDurableObject(s.raw as never, async (bot: BotDO) =>
        bot.getDebugState(s.botId),
      );
      return state.parkedTools.length > 0;
    });
    const started = (await s.hub.getRoutine(routine.id))!;
    await s.stub.stop(s.botId, started.sessionId!);
    await waitUntil(async () =>
      (await s.stub.listEvents(s.botId, 0)).some(
        (event) => event.type === "run.finished" && event.status === "stopped",
      ),
    );
    await waitForRoutineOutcome(s.hub, routine.id, "failed");
    expect((await s.hub.getRoutine(routine.id))?.lastReason).toBe("Stopped before an answer.");
  });

  it("does not fire paused or deleted routines, and removes routines of a deleted bot", async () => {
    const s = await setupBot("paused-deleted");
    const due = Date.parse("2026-12-18T08:00:00Z");
    await s.hub.setTestNow(T0);
    const paused = await createRoutine(s.hub, s.botId, {
      id: "rt_paused",
      name: "Paused",
      prompt: "No.",
    });
    await s.hub.updateRoutine(paused.id, { enabled: false, nextRunAt: null });
    const deleted = await createRoutine(s.hub, s.botId, {
      id: "rt_deleted",
      name: "Deleted",
      prompt: "No.",
    });
    await s.hub.deleteRoutine(deleted.id);
    await s.hub.setTestNow(due);
    await fireAlarm(s.hub);
    await new Promise((resolve) => setTimeout(resolve, 60));
    expect((await s.stub.listEvents(s.botId, 0)).filter((e) => e.type === "run.started")).toHaveLength(
      0,
    );

    const other = await setupBot("deleted-bot");
    await other.hub.setTestNow(T0);
    const orphan = await createRoutine(other.hub, other.botId, {
      id: "rt_orphan",
      name: "Orphan",
      prompt: "No.",
    });
    expect(await other.hub.deleteBot(other.botId)).toBe(true);
    expect(await other.hub.getRoutine(orphan.id)).toBeNull();
    expect(await other.hub.listRoutines(other.botId)).toEqual([]);
  });

  it("enforces the limit of 50 routines per bot, including parallel tool calls", async () => {
    const s = await setupBot("limit");
    await s.hub.setTestNow(T0);
    for (let i = 0; i < 48; i += 1) {
      await createRoutine(s.hub, s.botId, {
        id: `rt_limit_${i}`,
        name: `Routine ${i}`,
        prompt: "Count.",
      });
    }
    const session = await s.hub.createSession({ botId: s.botId, title: "Parallel" });
    await s.stub.scriptTurns([
      {
        kind: "toolCalls",
        calls: [0, 1, 2, 3, 4].map((i) => ({
          name: "routine_create",
          args: {
            name: `Parallel ${i}`,
            prompt: "Run.",
            schedule: { kind: "daily", time: "09:00" },
          },
          id: `call_limit_${i}`,
        })),
      },
      { kind: "text", text: "Tried all five." },
    ]);
    const sent = await s.stub.sendMessage({
      botId: s.botId,
      sessionId: session.id,
      sessionTitle: session.title,
      text: "Create five routines at once",
      timeZone: "UTC",
    });
    expect(sent.accepted).toBe(true);
    await waitUntil(async () =>
      (await s.stub.listEvents(s.botId, 0)).some(
        (event) => event.type === "run.finished" && event.status === "done",
      ),
    );
    expect((await s.hub.listRoutines(s.botId)).length).toBe(50);
    const calls = (await s.stub.getToolCalls(s.botId)).filter(
      (call) => call.tool_name === "routine_create",
    );
    expect(calls.filter((call) => call.status === "finished")).toHaveLength(2);
    expect(calls.filter((call) => call.status === "error")).toHaveLength(3);
    expect(calls.some((call) => (call.output ?? "").includes("already has 50 routines"))).toBe(
      true,
    );
    await runInDurableObject(s.hub as never, async (instance) => {
      await expect(
        (instance as HubDO).createRoutine({
          botId: s.botId,
          name: "51st",
          prompt: "Too many",
          schedule: { kind: "daily", time: "09:00" },
          timezone: "UTC",
        }),
      ).rejects.toThrow(/50 routines/);
    });
  });

  it("counts only active or paused routines toward the 50-routine limit", async () => {
    const s = await setupBot("limit-counted");
    await s.hub.setTestNow(T0);
    for (let i = 0; i < 49; i += 1) {
      await createRoutine(s.hub, s.botId, {
        id: `rt_counted_${i}`,
        name: `Counted ${i}`,
        prompt: "Count me.",
        schedule: { kind: "daily", time: "09:00" },
      });
    }
    const due = Date.parse("2026-12-18T08:00:00Z");
    const once = await createRoutine(s.hub, s.botId, {
      id: "rt_counted_once",
      name: "One off",
      schedule: { kind: "once", at: due },
    });
    await s.stub.scriptTurns([{ kind: "text", text: "One-off done." }]);
    await s.hub.setTestNow(due);
    await fireAlarm(s.hub);
    await waitForRoutineOutcome(s.hub, once.id, "finished");
    expect((await s.hub.getRoutine(once.id))?.nextRunAt).toBeNull();

    // The finished one-off does not count, so a new active routine fits.
    await createRoutine(s.hub, s.botId, {
      id: "rt_counted_new",
      name: "New",
      prompt: "New routine.",
      schedule: { kind: "daily", time: "09:00" },
    });
    expect((await s.hub.listRoutines(s.botId)).length).toBe(51);
    await runInDurableObject(s.hub as never, async (instance) => {
      await expect(
        (instance as HubDO).createRoutine({
          botId: s.botId,
          name: "Over",
          prompt: "Too many",
          schedule: { kind: "daily", time: "09:00" },
          timezone: "UTC",
        }),
      ).rejects.toThrow(/50 routines/);
    });

    // A paused routine still counts toward the limit.
    await s.hub.updateRoutine("rt_counted_0", { enabled: false, nextRunAt: null });
    await runInDurableObject(s.hub as never, async (instance) => {
      await expect(
        (instance as HubDO).createRoutine({
          botId: s.botId,
          name: "Over paused",
          prompt: "Too many",
          schedule: { kind: "daily", time: "09:00" },
          timezone: "UTC",
        }),
      ).rejects.toThrow(/50 routines/);
    });
  });

  it("re-reads routines just before processing so waits do not fire stale copies", async () => {
    const hub = hubStub("hub");
    const now = Date.parse("2026-12-18T08:00:00Z");
    await runInDurableObject(hub as never, async (_instance, state) => {
      const store = new HubStore(state.storage.sql, {
        transactionSync: (fn) => state.storage.transactionSync(fn),
        now: () => now,
      });
      store.createBot({ id: "bot_tick_reread", name: "Tick reread" });
      const schedule: ApiRoutineSchedule = { kind: "daily", time: "08:00" };
      for (const suffix of ["a", "b", "c", "d"]) {
        store.createSession({
          id: `sess_reread_${suffix}`,
          botId: "bot_tick_reread",
          title: `Session ${suffix}`,
        });
        store.createRoutine({
          id: `rt_reread_${suffix}`,
          botId: "bot_tick_reread",
          sessionId: `sess_reread_${suffix}`,
          name: `Routine ${suffix}`,
          prompt: "Do the work.",
          schedule,
          timezone: "UTC",
          nextRunAt: now,
        });
      }
      const started: string[] = [];
      const fakeEnv = {
        BOT: {
          idFromName: (name: string) => name,
          get: () => ({
            startRoutineRun: async (input: { routineId: string; sessionId: string }) => {
              started.push(input.routineId);
              if (input.routineId === "rt_reread_a") {
                store.updateRoutine("rt_reread_b", { enabled: false, nextRunAt: null });
                store.updateRoutine("rt_reread_c", { nextRunAt: now + 86_400_000 });
                store.deleteRoutine("rt_reread_d");
              }
              return {
                status: "started",
                runId: `run_${input.routineId}`,
                sessionId: input.sessionId,
              };
            },
            recordRoutineEvent: async () => undefined,
          }),
        },
      } as unknown as Env;
      const scheduler = new RoutineScheduler({
        store,
        env: fakeEnv,
        storage: state.storage,
        now: () => now,
      });
      await scheduler.tick(now);
      expect(started).toEqual(["rt_reread_a"]);
      expect(store.getRoutine("rt_reread_b")?.enabled).toBe(false);
      expect(store.getRoutine("rt_reread_c")?.nextRunAt).toBe(now + 86_400_000);
      expect(store.getRoutine("rt_reread_d")).toBeNull();
      expect(store.getRoutine("rt_reread_a")?.nextRunAt).toBe(now + 86_400_000);
    });
  });

  it("stores and computes every schedule kind through the Hub", async () => {
    const s = await setupBot("all-kinds");
    await s.hub.setTestNow(T0);
    const at = T0 + 2 * 60 * 60_000;
    const once = await createRoutine(s.hub, s.botId, {
      id: "rt_once",
      name: "Once",
      schedule: { kind: "once", at },
    });
    expect(once.nextRunAt).toBe(at);
    const daily = await createRoutine(s.hub, s.botId, {
      id: "rt_daily_kind",
      name: "Daily",
      schedule: { kind: "daily", time: "08:00" },
    });
    expect(daily.nextRunAt).toBe(Date.parse("2026-12-18T08:00:00Z"));
    const weekdays = await createRoutine(s.hub, s.botId, {
      id: "rt_weekdays_kind",
      name: "Weekdays",
      schedule: { kind: "weekdays", days: [6], time: "10:00" },
    });
    expect(weekdays.nextRunAt).toBe(Date.parse("2026-12-19T10:00:00Z"));
    const monthly = await createRoutine(s.hub, s.botId, {
      id: "rt_monthly_kind",
      name: "Monthly",
      schedule: { kind: "monthly", day: 31, time: "09:00" },
    });
    expect(monthly.nextRunAt).toBe(Date.parse("2026-12-31T09:00:00Z"));
    const every = await createRoutine(s.hub, s.botId, {
      id: "rt_every_kind",
      name: "Every",
      schedule: { kind: "every", minutes: 15 },
    });
    expect(every.nextRunAt).toBe(T0 + 15 * 60_000);

    // Fire the one-off once and confirm it has no next run.
    await s.stub.scriptTurns([{ kind: "text", text: "Once done." }]);
    await s.hub.setTestNow(at);
    await fireAlarm(s.hub);
    await waitForRoutineOutcome(s.hub, once.id, "finished");
    expect((await s.hub.getRoutine(once.id))?.nextRunAt).toBeNull();
  });

  it("provides routine tools in chat with plain schedule text and next runs", async () => {
    const s = await setupBot("tools");
    await s.hub.setTestNow(Date.parse("2026-12-18T06:00:00Z")); // 14:00 Asia/Shanghai
    const session = await s.hub.createSession({ botId: s.botId, title: "Tools" });
    await s.stub.scriptTurns([
      {
        kind: "toolCall",
        name: "routine_create",
        args: {
          name: "Call Anna",
          prompt: "Remind me to call Anna.",
          schedule: { kind: "daily", time: "15:00" },
        },
        id: "call_create",
      },
      { kind: "text", text: "Created." },
    ]);
    const sent = await s.stub.sendMessage({
      botId: s.botId,
      sessionId: session.id,
      sessionTitle: session.title,
      text: "Remind me at 15:00 to call Anna",
      timeZone: "Asia/Shanghai",
    });
    expect(sent.accepted).toBe(true);
    await waitUntil(async () =>
      (await s.stub.listEvents(s.botId, 0)).some(
        (event) => event.type === "run.finished" && event.status === "done",
      ),
    );
    const routines = await s.hub.listRoutines(s.botId);
    expect(routines).toHaveLength(1);
    const created = routines[0]!;
    expect(created.timezone).toBe("Asia/Shanghai");
    expect(created.schedule).toEqual({ kind: "daily", time: "15:00" });
    expect(created.nextRunAt).toBe(Date.parse("2026-12-18T07:00:00Z"));
    const createCall = (await s.stub.getToolCalls(s.botId))
      .filter((call) => call.call_id === "call_create")
      .at(-1)!;
    expect(createCall.status).toBe("finished");
    expect(createCall.output).toContain("every day at 15:00");
    expect(createCall.output).toContain("Asia/Shanghai");
    expect(createCall.output).toContain("2026-12-18 15:00");
    const events = await s.stub.listEvents(s.botId, 0);
    expect(
      events.some(
        (event) =>
          event.type === "routine.changed" &&
          event.action === "created" &&
          event.routineId === created.id,
      ),
    ).toBe(true);

    // List, pause, resume and delete in a second chat run.
    const session2 = await s.hub.createSession({ botId: s.botId, title: "Tools 2" });
    await s.stub.scriptTurns([
      { kind: "toolCall", name: "routine_list", args: {}, id: "call_list" },
      {
        kind: "toolCall",
        name: "routine_update",
        args: { id: created.id, enabled: false },
        id: "call_pause",
      },
      {
        kind: "toolCall",
        name: "routine_update",
        args: { id: created.id, enabled: true },
        id: "call_resume",
      },
      {
        kind: "toolCall",
        name: "routine_delete",
        args: { id: created.id },
        id: "call_delete",
      },
      { kind: "text", text: "All done." },
    ]);
    await s.stub.sendMessage({
      botId: s.botId,
      sessionId: session2.id,
      sessionTitle: session2.title,
      text: "Manage my routines",
      timeZone: "Asia/Shanghai",
    });
    await waitUntil(async () =>
      (await s.stub.listEvents(s.botId, 0)).filter(
        (event) => event.type === "run.finished" && event.status === "done",
      ).length === 2,
    );
    const calls = await s.stub.getToolCalls(s.botId);
    const byId = (id: string) => calls.filter((call) => call.call_id === id).at(-1)!;
    expect(byId("call_list").output).toContain("Call Anna");
    expect(byId("call_list").output).toContain("every day at 15:00");
    expect(byId("call_pause").output).toContain("Paused");
    expect(byId("call_resume").output).toContain("Next run");
    expect(byId("call_delete").status).toBe("finished");
    expect(await s.hub.getRoutine(created.id)).toBeNull();
    const allEvents = await s.stub.listEvents(s.botId, 0);
    expect(allEvents.some((e) => e.type === "routine.changed" && e.action === "paused")).toBe(true);
    expect(allEvents.some((e) => e.type === "routine.changed" && e.action === "resumed")).toBe(true);
    expect(allEvents.some((e) => e.type === "routine.changed" && e.action === "deleted")).toBe(true);
  });

  it("creates and updates one-off routines from local times through tools", async () => {
    const s = await setupBot("once-tool");
    await s.hub.setTestNow(Date.parse("2026-12-18T06:00:00Z"));
    const session = await s.hub.createSession({ botId: s.botId, title: "Once tool" });
    await s.stub.scriptTurns([
      {
        kind: "toolCall",
        name: "routine_create",
        args: {
          name: "Call Anna",
          prompt: "Call Anna at 15:00.",
          schedule: { kind: "once", at: "2026-12-19T15:00" },
          timeZone: "Asia/Shanghai",
        },
        id: "call_once_tool_create",
      },
      { kind: "text", text: "Created." },
    ]);
    const sent = await s.stub.sendMessage({
      botId: s.botId,
      sessionId: session.id,
      sessionTitle: session.title,
      text: "Remind me tomorrow at 15:00 to call Anna",
      timeZone: "UTC",
    });
    expect(sent.accepted).toBe(true);
    await waitUntil(async () =>
      (await s.stub.listEvents(s.botId, 0)).some(
        (event) => event.type === "run.finished" && event.status === "done",
      ),
    );
    const created = (await s.hub.listRoutines(s.botId))[0]!;
    expect(created.timezone).toBe("Asia/Shanghai");
    expect(created.schedule).toEqual({
      kind: "once",
      at: Date.parse("2026-12-19T07:00:00Z"),
    });
    expect(created.nextRunAt).toBe(Date.parse("2026-12-19T07:00:00Z"));
    const createCall = (await s.stub.getToolCalls(s.botId))
      .filter((call) => call.call_id === "call_once_tool_create")
      .at(-1)!;
    expect(createCall.status).toBe("finished");
    expect(createCall.output).toContain("2026-12-19 15:00");
    expect(createCall.output).toContain("Asia/Shanghai");

    const session2 = await s.hub.createSession({ botId: s.botId, title: "Once tool 2" });
    await s.stub.scriptTurns([
      {
        kind: "toolCall",
        name: "routine_update",
        args: {
          id: created.id,
          timeZone: "America/New_York",
          schedule: { kind: "once", at: "2026-12-20T15:00" },
        },
        id: "call_once_tool_update",
      },
      { kind: "text", text: "Updated." },
    ]);
    await s.stub.sendMessage({
      botId: s.botId,
      sessionId: session2.id,
      sessionTitle: session2.title,
      text: "Move the reminder to 15:00 New York time",
      timeZone: "UTC",
    });
    await waitUntil(async () =>
      (await s.stub.listEvents(s.botId, 0)).filter(
        (event) => event.type === "run.finished" && event.status === "done",
      ).length === 2,
    );
    const updated = (await s.hub.getRoutine(created.id))!;
    expect(updated.timezone).toBe("America/New_York");
    expect(updated.schedule).toEqual({
      kind: "once",
      at: Date.parse("2026-12-20T20:00:00Z"),
    });
    expect(updated.nextRunAt).toBe(Date.parse("2026-12-20T20:00:00Z"));
    const updateCall = (await s.stub.getToolCalls(s.botId))
      .filter((call) => call.call_id === "call_once_tool_update")
      .at(-1)!;
    expect(updateCall.status).toBe("finished");
    expect(updateCall.output).toContain("2026-12-20 15:00");
    expect(updateCall.output).toContain("America/New_York");

    // An update without timeZone keeps the routine's stored zone.
    const session3 = await s.hub.createSession({ botId: s.botId, title: "Once tool 3" });
    await s.stub.scriptTurns([
      {
        kind: "toolCall",
        name: "routine_update",
        args: {
          id: created.id,
          schedule: { kind: "once", at: "2026-12-21T15:00" },
        },
        id: "call_once_tool_update_keep_zone",
      },
      { kind: "text", text: "Updated again." },
    ]);
    await s.stub.sendMessage({
      botId: s.botId,
      sessionId: session3.id,
      sessionTitle: session3.title,
      text: "Move it one more day",
      timeZone: "UTC",
    });
    await waitUntil(async () =>
      (await s.stub.listEvents(s.botId, 0)).filter(
        (event) => event.type === "run.finished" && event.status === "done",
      ).length === 3,
    );
    const kept = (await s.hub.getRoutine(created.id))!;
    expect(kept.timezone).toBe("America/New_York");
    expect(kept.schedule).toEqual({
      kind: "once",
      at: Date.parse("2026-12-21T20:00:00Z"),
    });
  });

  it("keeps routine tool effects idempotent by run id and call id", async () => {
    const s = await setupBot("idempotent-tool");
    await s.hub.setTestNow(T0);
    const first = await s.hub.applyRoutineCreate({
      callId: "call_once",
      runId: "run_once",
      botId: s.botId,
      sessionId: "sess_once",
      name: "Only once",
      prompt: "Do it.",
      schedule: { kind: "daily", time: "09:00" },
      timeZone: "UTC",
    });
    expect(first.replayed).toBe(false);
    const second = await s.hub.applyRoutineCreate({
      callId: "call_once",
      runId: "run_once",
      botId: s.botId,
      sessionId: "sess_once",
      name: "Only once",
      prompt: "Do it.",
      schedule: { kind: "daily", time: "09:00" },
      timeZone: "UTC",
    });
    expect(second.replayed).toBe(true);
    expect(second.routineId).toBe(first.routineId);
    expect(second.outcomeText).toBe(first.outcomeText);
    expect((await s.hub.listRoutines(s.botId)).length).toBe(1);
  });

  it("does not let a routine run create or change routines", async () => {
    const s = await setupBot("no-self-edit");
    await s.hub.setTestNow(T0);
    const due = Date.parse("2026-12-18T08:00:00Z");
    const existing = await createRoutine(s.hub, s.botId, {
      id: "rt_guard",
      name: "Guarded",
      prompt: "Try to multiply.",
    });
    await s.stub.scriptTurns([
      {
        kind: "toolCall",
        name: "routine_create",
        args: {
          name: "Child",
          prompt: "Another.",
          schedule: { kind: "daily", time: "09:00" },
        },
        id: "call_self_create",
      },
      {
        kind: "toolCall",
        name: "routine_delete",
        args: { id: existing.id },
        id: "call_self_delete",
      },
      { kind: "text", text: "Finished the task." },
    ]);
    await s.hub.setTestNow(due);
    await fireAlarm(s.hub);
    await waitForRoutineOutcome(s.hub, existing.id, "finished");
    expect((await s.hub.listRoutines(s.botId)).map((r) => r.id)).toEqual([existing.id]);
    const calls = await s.stub.getToolCalls(s.botId);
    const createCall = calls.filter((call) => call.call_id === "call_self_create").at(-1)!;
    const deleteCall = calls.filter((call) => call.call_id === "call_self_delete").at(-1)!;
    expect(createCall.status).toBe("error");
    expect(createCall.output).toMatch(/cannot be created or changed/i);
    expect(deleteCall.status).toBe("error");
    expect(deleteCall.output).toMatch(/cannot be created or changed/i);
  });

  it("purges routine occurrences and tool calls older than 30 days on Hub startup", async () => {
    const stub = hubStub("store-routine-purge");
    await stub.createBot({ id: "bot_routine_purge", name: "Routine purge" });
    await stub.createRoutine({
      id: "rt_purge",
      botId: "bot_routine_purge",
      name: "Purge",
      prompt: "Purge bookkeeping.",
      schedule: { kind: "daily", time: "08:00" },
      timezone: "UTC",
    });
    const now = Date.now();
    const old = now - 31 * 24 * 60 * 60 * 1000;
    const recent = now - 1 * 24 * 60 * 60 * 1000;
    await runInDurableObject(stub as never, (_instance, state) => {
      const sql = state.storage.sql;
      for (const [key, updatedAt] of [
        ["old_occ", old],
        ["fresh_occ", recent],
      ] as const) {
        sql.exec(
          `INSERT INTO routine_occurrences
             (occurrence_key, routine_id, bot_id, scheduled_for, status, reason, run_id,
              attempts, first_attempt_at, retry_at, updated_at)
           VALUES (?, 'rt_purge', 'bot_routine_purge', ?, 'finished', NULL, NULL, 1, ?, NULL, ?)`,
          key,
          updatedAt,
          updatedAt,
          updatedAt,
        );
      }
      for (const [callId, createdAt] of [
        ["old_call", old],
        ["fresh_call", recent],
      ] as const) {
        sql.exec(
          `INSERT INTO routine_tool_calls
             (call_id, run_id, bot_id, session_id, request_key, action, routine_id,
              outcome_text, created_at)
           VALUES (?, 'run_purge', 'bot_routine_purge', 'sess_purge', ?, 'created', 'rt_purge', 'ok', ?)`,
          callId,
          callId,
          createdAt,
        );
      }
    });
    await evictDurableObject(stub as never);
    await runInDurableObject(stub as never, async () => undefined);
    const remaining = await runInDurableObject(stub as never, (_instance, state) => ({
      occurrences: state.storage.sql
        .exec<{ occurrence_key: string }>(
          "SELECT occurrence_key FROM routine_occurrences WHERE routine_id = 'rt_purge' ORDER BY occurrence_key",
        )
        .toArray()
        .map((row) => row.occurrence_key),
      calls: state.storage.sql
        .exec<{ call_id: string }>(
          "SELECT call_id FROM routine_tool_calls WHERE routine_id = 'rt_purge' ORDER BY call_id",
        )
        .toArray()
        .map((row) => row.call_id),
    }));
    expect(remaining.occurrences).toEqual(["fresh_occ"]);
    expect(remaining.calls).toEqual(["fresh_call"]);
  });

  it("runs the HTTP routine routes and emits events", async () => {
    const s = await setupBot("http");
    await s.hub.setTestNow(T0);
    const createdRes = await api(`/api/bots/${s.botId}/routines`, {
      method: "POST",
      body: JSON.stringify({
        name: "HTTP routine",
        prompt: "Say hello.",
        schedule: { kind: "daily", time: "08:00" },
        timeZone: "Asia/Shanghai",
      }),
    });
    expect(createdRes.status).toBe(201);
    const createdBody = await json<{ routine: ApiRoutine }>(createdRes);
    const routine = createdBody.routine;
    expect(routine.scheduleText).toContain("every day at 08:00");
    expect(routine.nextRunAt).toBe(Date.parse("2026-12-19T00:00:00Z")); // 08:00 +8 next day
    expect(routine.timeZone).toBe("Asia/Shanghai");

    const listAll = await json<{ routines: ApiRoutine[] }>(await api("/api/routines"));
    expect(listAll.routines.map((r) => r.id)).toContain(routine.id);
    const listByBot = await json<{ routines: ApiRoutine[] }>(
      await api(`/api/routines?botId=${s.botId}`),
    );
    expect(listByBot.routines.map((r) => r.id)).toEqual([routine.id]);
    const nestedList = await json<{ routines: ApiRoutine[] }>(
      await api(`/api/bots/${s.botId}/routines`),
    );
    expect(nestedList.routines.map((r) => r.id)).toEqual([routine.id]);

    const read = await json<{ routine: ApiRoutine }>(await api(`/api/routines/${routine.id}`));
    expect(read.routine.name).toBe("HTTP routine");

    const updatedRes = await api(`/api/routines/${routine.id}`, {
      method: "PATCH",
      body: JSON.stringify({
        name: "Renamed routine",
        schedule: { kind: "weekdays", days: [1, 3, 5], time: "09:30" },
      }),
    });
    expect(updatedRes.status).toBe(200);
    const updated = (await json<{ routine: ApiRoutine }>(updatedRes)).routine;
    expect(updated.name).toBe("Renamed routine");
    expect(updated.scheduleText).toContain("Monday, Wednesday, Friday");

    const paused = await json<{ routine: ApiRoutine }>(
      await api(`/api/routines/${routine.id}/pause`, { method: "POST" }),
    );
    expect(paused.routine.enabled).toBe(false);
    expect(paused.routine.nextRunAt).toBeNull();
    const resumed = await json<{ routine: ApiRoutine }>(
      await api(`/api/routines/${routine.id}/resume`, { method: "POST" }),
    );
    expect(resumed.routine.enabled).toBe(true);
    expect(resumed.routine.nextRunAt).not.toBeNull();

    await s.stub.scriptTurns([{ kind: "text", text: "Manual run reply." }]);
    const runRes = await api(`/api/routines/${routine.id}/run`, { method: "POST" });
    expect(runRes.status).toBe(202);
    const runBody = await json<{ started: boolean; runId?: string; sessionId?: string }>(runRes);
    expect(runBody.started).toBe(true);
    expect(runBody.runId).toBeTruthy();
    await waitForRoutineOutcome(s.hub, routine.id, "finished");
    const afterRun = await json<{ routine: ApiRoutine }>(
      await api(`/api/routines/${routine.id}`),
    );
    expect(afterRun.routine.sessionId).toBe(runBody.sessionId);
    expect(afterRun.routine.lastOutcome).toBe("finished");

    const events = await s.stub.listEvents(s.botId, 0);
    expect(events.some((e) => e.type === "routine.changed" && e.action === "created")).toBe(true);
    expect(events.some((e) => e.type === "routine.changed" && e.action === "paused")).toBe(true);
    expect(events.some((e) => e.type === "routine.changed" && e.action === "resumed")).toBe(true);
    expect(events.some((e) => e.type === "routine.fired" && e.status === "started")).toBe(true);

    // One-off local times through HTTP use the supplied time zone and keep an
    // explicit offset unchanged.
    const onceLocalRes = await api(`/api/bots/${s.botId}/routines`, {
      method: "POST",
      body: JSON.stringify({
        name: "Local once",
        prompt: "One-off HTTP.",
        schedule: { kind: "once", at: "2026-12-19T15:00" },
        timeZone: "Asia/Shanghai",
      }),
    });
    expect(onceLocalRes.status).toBe(201);
    const onceLocal = (await json<{ routine: ApiRoutine }>(onceLocalRes)).routine;
    expect(onceLocal.schedule).toEqual({
      kind: "once",
      at: Date.parse("2026-12-19T07:00:00Z"),
    });
    expect(onceLocal.nextRunAt).toBe(Date.parse("2026-12-19T07:00:00Z"));
    const onceUpdateRes = await api(`/api/routines/${onceLocal.id}`, {
      method: "PATCH",
      body: JSON.stringify({
        schedule: { kind: "once", at: "2026-12-20T15:00" },
        timeZone: "America/New_York",
      }),
    });
    expect(onceUpdateRes.status).toBe(200);
    const onceUpdated = (await json<{ routine: ApiRoutine }>(onceUpdateRes)).routine;
    expect(onceUpdated.schedule).toEqual({
      kind: "once",
      at: Date.parse("2026-12-20T20:00:00Z"),
    });
    const offsetRes = await api(`/api/bots/${s.botId}/routines`, {
      method: "POST",
      body: JSON.stringify({
        name: "Offset once",
        prompt: "Offset HTTP.",
        schedule: { kind: "once", at: "2026-12-19T15:00+08:00" },
        timeZone: "UTC",
      }),
    });
    expect(offsetRes.status).toBe(201);
    expect((await json<{ routine: ApiRoutine }>(offsetRes)).routine.nextRunAt).toBe(
      Date.parse("2026-12-19T07:00:00Z"),
    );
    const secondsRes = await api(`/api/bots/${s.botId}/routines`, {
      method: "POST",
      body: JSON.stringify({
        name: "Seconds once",
        prompt: "Bad number.",
        schedule: { kind: "once", at: 1_766_000_000 },
        timeZone: "UTC",
      }),
    });
    expect(secondsRes.status).toBe(400);
    const deleteBotRes = await api(`/api/bots/${s.botId}`, { method: "DELETE" });
    expect(deleteBotRes.status).toBe(405);

    const deleteRes = await api(`/api/routines/${routine.id}`, { method: "DELETE" });
    expect(deleteRes.status).toBe(200);
    expect((await api(`/api/routines/${routine.id}`)).status).toBe(404);
    expect(
      (await s.stub.listEvents(s.botId, 0)).some(
        (e) => e.type === "routine.changed" && e.action === "deleted",
      ),
    ).toBe(true);
  });

  it("arms the Hub alarm at the routine's real next due time", async () => {
    const s = await setupBot("alarm_due");
    const now = Date.now();
    const due = now + 60 * 60_000;
    await s.hub.setTestNow(now);
    const alarmAt = () =>
      runInDurableObject(s.hub as never, (_instance, state) => state.storage.getAlarm());
    const baseline = await alarmAt();
    const routine = await createRoutine(s.hub, s.botId, {
      name: "Alarm due",
      prompt: "Run exactly when due.",
      schedule: { kind: "once", at: due },
    });
    expect(routine.nextRunAt).toBe(due);
    expect(await alarmAt()).toBe(baseline === null ? due : Math.min(baseline, due));

    await s.hub.deleteRoutine(routine.id);
    expect(await alarmAt()).toBe(baseline);
  });
});
