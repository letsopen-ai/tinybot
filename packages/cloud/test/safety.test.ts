import { beforeEach, describe, expect, it } from "vitest";
import { createExecutionContext, env, runInDurableObject } from "cloudflare:test";
import type { ApiBot, ApiEvent, ApiHistory, ApiSendResult } from "@tinybots/protocol";
import type { BotDO } from "../src/bot-do";
import {
  setPushFetchForTests,
  setPushRetryDelayForTests,
} from "../src/push/service";
import { handleApi } from "../src/api";
import { hubStub } from "./helpers";

interface BotRpc {
  configureTestModel(input?: unknown): Promise<void>;
  ensureSession(botId: string, sessionId: string, title: string): Promise<void>;
  scriptTurns(turns: readonly unknown[]): Promise<void>;
  sendMessage(input: {
    botId: string;
    sessionId: string;
    sessionTitle: string;
    text: string;
    timeZone?: string;
  }): Promise<ApiSendResult>;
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
  }): Promise<{ status: string; runId?: string; sessionId?: string }>;
  listEvents(botId: string, after?: number): Promise<ApiEvent[]>;
  getHistory(botId: string, session: unknown): Promise<ApiHistory>;
  getToolCalls(
    botId: string,
    runId?: string,
  ): Promise<Array<{ call_id: string; tool_name: string; status: string; output: string | null }>>;
  stop(botId: string, sessionId: string): Promise<{ stopped: boolean; runId?: string }>;
  setSessionPresence(
    botId: string,
    sessionId: string,
    deviceId: string,
    viewing: boolean,
  ): Promise<void>;
  setLongChatNotifyMsForTests(ms: number): Promise<void>;
}

interface Setup {
  hub: ReturnType<typeof hubStub>;
  botId: string;
  sessionId: string;
  stub: BotRpc;
  rawStub: ReturnType<typeof env.BOT.get>;
}

async function waitUntil(predicate: () => Promise<boolean>, timeoutMs = 8000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await predicate()) return;
    await new Promise((resolve) => setTimeout(resolve, 15));
  }
  throw new Error(`condition not met within ${timeoutMs}ms`);
}

async function setupBot(name: string, patch: Record<string, unknown> = {}): Promise<Setup> {
  const hub = hubStub("hub");
  const botId = `bot_s_${name}`;
  const sessionId = `sess_s_${name}`;
  await hub.upsertModelConnection({
    id: "ai_gateway",
    kind: "ai_gateway",
    label: "Cloudflare AI Gateway",
    configJson: JSON.stringify({ gatewayId: "test-gateway", modelId: "fake-model" }),
    status: "ready",
  });
  await hub.createBot({
    id: botId,
    name: `Safe ${name}`,
    modelConnectionId: "ai_gateway",
    modelId: "fake-model",
  });
  if (Object.keys(patch).length > 0) await hub.updateBot(botId, patch);
  await hub.createSession({ id: sessionId, botId, title: "Chat" });
  const rawStub = env.BOT.get(env.BOT.idFromName(botId));
  const stub = rawStub as unknown as BotRpc;
  await runInDurableObject(rawStub as never, async (bot: BotDO) => {
    await bot.configureTestModel({ turns: [] });
    await bot.ensureSession(botId, sessionId, "Chat");
  });
  return { hub, botId, sessionId, stub, rawStub };
}

async function send(s: Setup, text: string) {
  return s.stub.sendMessage({
    botId: s.botId,
    sessionId: s.sessionId,
    sessionTitle: "Chat",
    text,
  });
}

async function waitFinished(s: Setup, runId?: string, timeoutMs = 8000): Promise<ApiEvent> {
  let finish!: ApiEvent;
  await waitUntil(async () => {
    const events = await s.stub.listEvents(s.botId, 0);
    const found = events.find(
      (event) =>
        event.type === "run.finished" &&
        (runId === undefined || event.runId === runId),
    );
    if (found) finish = found;
    return Boolean(found);
  }, timeoutMs);
  return finish;
}

beforeEach(async () => {
  const hub = hubStub("hub");
  await runInDurableObject(hub, (_instance, state) => {
    state.storage.sql.exec("DELETE FROM usage_records");
    state.storage.sql.exec("DELETE FROM usage_notices");
  });
  await hub.saveUsageSettings({
    timeZone: "UTC",
    dailyLimit: null,
    hardStop: false,
    prices: {},
  });
  await hub.setRunNotifications(true);
});

describe("unattended safety ceilings", () => {
  it("stops a run at the configured turn limit with a clear chat message", async () => {
    const s = await setupBot("turns", { maxTurns: 2 });
    await s.stub.scriptTurns([
      { kind: "toolCall", name: "current_time", args: {}, id: "call_t1" },
      { kind: "toolCall", name: "current_time", args: {}, id: "call_t2" },
      { kind: "toolCall", name: "current_time", args: {}, id: "call_t3" },
      { kind: "text", text: "This answer must not appear." },
    ]);
    const result = await send(s, "Keep going");
    expect(result.accepted).toBe(true);
    if (!result.accepted) return;
    const finish = await waitFinished(s, result.run.id);
    expect(finish.type === "run.finished" && finish.status).toBe("failed");
    const text = finish.type === "run.finished" ? finish.text ?? "" : "";
    expect(text).toContain("turn limit (2 turns)");

    const history = await s.stub.getHistory(s.botId, await s.hub.getSession(s.sessionId));
    expect(history.messages.map((message) => message.role)).toEqual(["user"]);
    expect(history.messages[0]?.outcome?.text).toContain("turn limit (2 turns)");
    const calls = await s.stub.getToolCalls(s.botId, result.run.id);
    expect(calls.filter((call) => call.status === "started")).toHaveLength(2);
  });

  it("checks the per-run token cap during the run and says it hit the cap", async () => {
    const s = await setupBot("tokens", { runTokenLimit: 1000 });
    await s.stub.scriptTurns([
      {
        kind: "toolCall",
        name: "current_time",
        args: {},
        id: "call_big_1",
        usage: { input: 800, output: 400 },
      },
      { kind: "text", text: "This answer must not appear." },
    ]);
    const result = await send(s, "Spend too much");
    expect(result.accepted).toBe(true);
    if (!result.accepted) return;
    const finish = await waitFinished(s, result.run.id);
    expect(finish.type === "run.finished" && finish.status).toBe("failed");
    const text = finish.type === "run.finished" ? finish.text ?? "" : "";
    expect(text).toContain("per-run token limit (1,000 tokens)");
    const history = await s.stub.getHistory(s.botId, await s.hub.getSession(s.sessionId));
    expect(history.messages.map((message) => message.role)).toEqual(["user"]);
    expect(history.messages[0]?.outcome?.text).toContain("per-run token limit");
    const calls = await s.stub.getToolCalls(s.botId, result.run.id);
    expect(calls.some((call) => call.output?.includes("per-run token limit"))).toBe(true);
  });

  it("blocks soul_propose at the per-run ceiling like other tools", async () => {
    const s = await setupBot("soul-ceiling", { runTokenLimit: 1000 });
    await s.stub.scriptTurns([
      {
        kind: "toolCall",
        name: "soul_propose",
        args: { soul: "A new soul that must not be proposed." },
        id: "call_soul_ceiling",
        usage: { input: 800, output: 400 },
      },
      { kind: "text", text: "This answer must not appear." },
    ]);
    const result = await send(s, "Update your soul");
    expect(result.accepted).toBe(true);
    if (!result.accepted) return;
    const finish = await waitFinished(s, result.run.id);
    expect(finish.type === "run.finished" && finish.status).toBe("failed");
    const calls = await s.stub.getToolCalls(s.botId, result.run.id);
    expect(calls.some((call) => call.output?.includes("per-run token limit"))).toBe(true);
    const history = await s.stub.getHistory(s.botId, await s.hub.getSession(s.sessionId));
    expect(history.messages.map((message) => message.role)).toEqual(["user"]);
  });

  it("checks the per-run money cap when prices are set", async () => {
    const s = await setupBot("money", { runMoneyLimitUsd: 1 });
    await s.hub.saveUsageSettings({
      prices: {
        ai_gateway: { inputPerMillion: 1000, outputPerMillion: 1000 },
      },
    });
    await s.stub.scriptTurns([
      {
        kind: "toolCall",
        name: "current_time",
        args: {},
        id: "call_cost_1",
        usage: { input: 1000, output: 1000 },
      },
      { kind: "text", text: "This answer must not appear." },
    ]);
    const result = await send(s, "Spend more money");
    expect(result.accepted).toBe(true);
    if (!result.accepted) return;
    const finish = await waitFinished(s, result.run.id);
    expect(finish.type === "run.finished" && finish.status).toBe("failed");
    const text = finish.type === "run.finished" ? finish.text ?? "" : "";
    expect(text).toContain("per-run cost limit ($1.00)");
  });

  it("has the token cap on by default for routine runs", async () => {
    const s = await setupBot("routine-cap");
    const routine = await s.hub.createRoutine({
      id: "rt_safety_cap",
      botId: s.botId,
      sessionId: s.sessionId,
      name: "Expensive routine",
      prompt: "Summarize the day.",
      schedule: { kind: "daily", time: "08:00" },
      timezone: "UTC",
    });
    await s.stub.scriptTurns([
      {
        kind: "toolCall",
        name: "current_time",
        args: {},
        id: "call_routine_big",
        usage: { input: 200_000, output: 60_000 },
      },
      { kind: "text", text: "This answer must not appear." },
    ]);
    const started = await s.hub.runRoutineNow(routine.id);
    expect(started.started).toBe(true);
    const finish = await waitFinished(s, started.runId);
    expect(finish.type === "run.finished" && finish.status).toBe("failed");
    const text = finish.type === "run.finished" ? finish.text ?? "" : "";
    expect(text).toContain("per-run token limit (250,000 tokens)");
  });

  it("uses the lower default turn ceiling for routines", async () => {
    const s = await setupBot("routine-turns");
    const routine = await s.hub.createRoutine({
      id: "rt_safety_turns",
      botId: s.botId,
      sessionId: s.sessionId,
      name: "Many turns",
      prompt: "Keep trying.",
      schedule: { kind: "daily", time: "08:00" },
      timezone: "UTC",
    });
    await s.stub.scriptTurns([
      ...Array.from({ length: 22 }, (_, index) => ({
        kind: "toolCall",
        name: "current_time",
        args: {},
        id: `call_routine_turn_${index}`,
      })),
      { kind: "text", text: "This answer must not appear." },
    ]);
    const started = await s.hub.runRoutineNow(routine.id);
    expect(started.started).toBe(true);
    const finish = await waitFinished(s, started.runId, 12_000);
    expect(finish.type === "run.finished" && finish.status).toBe("failed");
    const text = finish.type === "run.finished" ? finish.text ?? "" : "";
    expect(text).toContain("turn limit (20 turns)");
  });

  it("lets the owner turn off the built-in routine run defaults", async () => {
    const s = await setupBot("routine-caps-off", { routineCaps: false });
    const routine = await s.hub.createRoutine({
      id: "rt_safety_caps_off",
      botId: s.botId,
      sessionId: s.sessionId,
      name: "Big routine",
      prompt: "Do the big task.",
      schedule: { kind: "daily", time: "08:00" },
      timezone: "UTC",
    });
    await s.stub.scriptTurns([
      {
        kind: "toolCall",
        name: "current_time",
        args: {},
        id: "call_routine_uncapped_0",
        usage: { input: 200_000, output: 100_000 },
      },
      ...Array.from({ length: 21 }, (_, index) => ({
        kind: "toolCall",
        name: "current_time",
        args: {},
        id: `call_routine_uncapped_${index + 1}`,
      })),
      { kind: "text", text: "Finished without the routine cap." },
    ]);
    const started = await s.hub.runRoutineNow(routine.id);
    expect(started.started).toBe(true);
    const finish = await waitFinished(s, started.runId, 12_000);
    expect(finish.type === "run.finished" && finish.status).toBe("done");
    const history = await s.stub.getHistory(s.botId, await s.hub.getSession(s.sessionId));
    expect(history.messages.at(-1)?.text).toBe("Finished without the routine cap.");
  });

  it("keeps the daily limit soft unless the hard stop switch is on", async () => {
    const s = await setupBot("hard-stop");
    const dayUtc = new Date().toISOString().slice(0, 10);
    await s.hub.recordUsage({
      dayUtc,
      botId: s.botId,
      runId: "run_previous",
      connectionKind: "ai_gateway",
      modelId: "fake-model",
      inputTokens: 2000,
      outputTokens: 0,
      origin: "chat",
    });
    await s.hub.saveUsageSettings({
      dailyLimit: { kind: "tokens", amount: 1000 },
      hardStop: false,
    });
    await s.stub.scriptTurns([{ kind: "text", text: "Soft limit still runs." }]);
    const first = await send(s, "First after soft limit");
    expect(first.accepted).toBe(true);
    if (!first.accepted) return;
    const finish = await waitFinished(s, first.run.id);
    expect(finish.type === "run.finished" && finish.status).toBe("done");

    await s.hub.saveUsageSettings({ hardStop: true });
    await s.stub.scriptTurns([{ kind: "text", text: "Must not run." }]);
    const second = await send(s, "Second after hard stop");
    expect(second.accepted).toBe(false);
    if (!second.accepted) {
      expect(second.blocked.reason).toBe("daily_limit");
      expect(second.blocked.message).toContain("hard stop");
    }
    const events = await s.stub.listEvents(s.botId, 0);
    expect(events.some((event) => event.type === "run.blocked" && event.blocked.reason === "daily_limit")).toBe(true);
  });
  it("stops an active run when it crosses the daily hard stop", async () => {
    const s = await setupBot("hard-stop-cross");
    const before = await s.hub.getDailyLimitStatus();
    const limit = before.used + 100;
    await s.hub.saveUsageSettings({
      dailyLimit: { kind: "tokens", amount: limit },
      hardStop: true,
    });
    await s.stub.scriptTurns([
      {
        kind: "toolCall",
        name: "current_time",
        args: {},
        id: "call_cross_limit",
        usage: { input: 120, output: 0 },
      },
      { kind: "text", text: "This answer must not appear." },
    ]);
    const result = await send(s, "Cross the daily limit");
    expect(result.accepted).toBe(true);
    if (!result.accepted) return;
    const finish = await waitFinished(s, result.run.id);
    expect(finish.type === "run.finished" && finish.status).toBe("failed");
    const text = finish.type === "run.finished" ? finish.text ?? "" : "";
    expect(text).toContain("daily token limit");
    expect(text).toContain("hard stop");
    const history = await s.stub.getHistory(s.botId, await s.hub.getSession(s.sessionId));
    expect(history.messages.map((message) => message.role)).toEqual(["user"]);
    expect(history.messages[0]?.outcome?.text).toContain("hard stop");
  });

  it("saves per-bot safety settings through the bot API", async () => {
    const s = await setupBot("api-limits");
    const response = await handleApi(
      new Request(`https://tinybot.test/api/bots/${s.botId}`, {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          maxTurns: 12,
          runTokenLimit: 5000,
          runMoneyLimitUsd: 1.5,
          routineCaps: false,
        }),
      }),
      env,
      createExecutionContext(),
      { deviceId: "dev_test" },
    );
    expect(response.status).toBe(200);
    const body = (await response.json()) as { bot: ApiBot };
    expect(body.bot).toMatchObject({
      maxTurns: 12,
      runTokenLimit: 5000,
      runMoneyLimitUsd: 1.5,
      routineCaps: false,
    });
    const bad = await handleApi(
      new Request(`https://tinybot.test/api/bots/${s.botId}`, {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ maxTurns: 0 }),
      }),
      env,
      createExecutionContext(),
      { deviceId: "dev_test" },
    );
    expect(bad.status).toBe(400);
  });
});

describe("transient model retries", () => {
  it("retries a 429 and shows the retrying state", async () => {
    const s = await setupBot("retry");
    await s.stub.scriptTurns([
      { kind: "error", message: "429 Too Many Requests: rate limit exceeded" },
      { kind: "text", text: "Recovered after a retry." },
    ]);
    const result = await send(s, "Try once more");
    expect(result.accepted).toBe(true);
    if (!result.accepted) return;
    const finish = await waitFinished(s, result.run.id, 12_000);
    expect(finish.type === "run.finished" && finish.status).toBe("done");
    const history = await s.stub.getHistory(s.botId, await s.hub.getSession(s.sessionId));
    expect(history.messages.at(-1)?.text).toBe("Recovered after a retry.");
    const events = await s.stub.listEvents(s.botId, 0);
    expect(
      events.some(
        (event) =>
          event.type === "run.retrying" && event.runId === result.run.id && event.retrying,
      ),
    ).toBe(true);
    expect(
      events.some(
        (event) =>
          event.type === "run.retrying" && event.runId === result.run.id && !event.retrying,
      ),
    ).toBe(true);
  });
  it("gives up after the bounded retry count", async () => {
    const s = await setupBot("retry-max");
    await s.stub.scriptTurns([
      { kind: "error", message: "503 Service Unavailable" },
      { kind: "error", message: "503 Service Unavailable" },
      { kind: "error", message: "503 Service Unavailable" },
      { kind: "error", message: "503 Service Unavailable" },
      { kind: "text", text: "Must not be reached." },
    ]);
    const result = await send(s, "Keep failing");
    expect(result.accepted).toBe(true);
    if (!result.accepted) return;
    const finish = await waitFinished(s, result.run.id, 12_000);
    expect(finish.type === "run.finished" && finish.status).toBe("failed");
    const history = await s.stub.getHistory(s.botId, await s.hub.getSession(s.sessionId));
    expect(history.messages.map((message) => message.role)).toEqual(["user"]);
    expect(history.messages.at(-1)?.outcome?.text).toContain("model");
  });
  it("does not retry a non-retryable 401", async () => {
    const s = await setupBot("retry-401");
    await s.stub.scriptTurns([
      { kind: "error", message: "401 invalid api key" },
      { kind: "text", text: "This answer must not appear." },
    ]);
    const result = await send(s, "Use a bad key");
    expect(result.accepted).toBe(true);
    if (!result.accepted) return;
    const finish = await waitFinished(s, result.run.id, 3000);
    expect(finish.type === "run.finished" && finish.status).toBe("failed");
    const events = await s.stub.listEvents(s.botId, 0);
    expect(events.some((event) => event.type === "run.retrying")).toBe(false);
    const history = await s.stub.getHistory(s.botId, await s.hub.getSession(s.sessionId));
    expect(history.messages.map((message) => message.role)).toEqual(["user"]);
    expect(history.messages[0]?.outcome?.text).toContain("rejected the key");
  });

  it("stops a run during retry backoff without producing an answer", async () => {
    const s = await setupBot("stop-retry");
    await s.stub.scriptTurns([
      { kind: "error", message: "429 Too Many Requests: rate limit exceeded" },
      { kind: "text", text: "This answer must not appear." },
    ]);
    const result = await send(s, "Stop while retrying");
    expect(result.accepted).toBe(true);
    if (!result.accepted) return;
    await waitUntil(async () =>
      (await s.stub.listEvents(s.botId, 0)).some(
        (event) =>
          event.type === "run.retrying" && event.runId === result.run.id && event.retrying,
      ),
    );
    await s.stub.stop(s.botId, s.sessionId);
    const finish = await waitFinished(s, result.run.id, 5000);
    expect(finish.type === "run.finished" && finish.status).toBe("stopped");
    const history = await s.stub.getHistory(s.botId, await s.hub.getSession(s.sessionId));
    expect(history.messages.map((message) => message.role)).toEqual(["user"]);
  });

  it("replaces partial streamed text after a retry so the answer appears once", async () => {
    const s = await setupBot("retry-partial");
    const response = await s.rawStub.fetch(
      new Request("https://bot.test/api/bots/x/events", {
        headers: { upgrade: "websocket" },
      }),
    );
    const socket = response.webSocket!;
    socket.accept();
    const received: ApiEvent[] = [];
    socket.addEventListener("message", (event) => {
      received.push(JSON.parse(String(event.data)) as ApiEvent);
    });
    await s.stub.scriptTurns([
      { kind: "error", message: "429 Too Many Requests: rate limit", text: "Partial draft." },
      { kind: "text", text: "Final answer once." },
    ]);
    const result = await send(s, "Retry after partial");
    expect(result.accepted).toBe(true);
    if (!result.accepted) return;
    const finish = await waitFinished(s, result.run.id, 12_000);
    expect(finish.type === "run.finished" && finish.status).toBe("done");
    let streamed = "";
    let sawReplace = false;
    for (const event of received) {
      if (event.type !== "run.delta" || event.runId !== result.run.id) continue;
      if (event.replace) {
        sawReplace = true;
        streamed = event.text;
      } else {
        streamed += event.text;
      }
    }
    expect(sawReplace).toBe(true);
    expect(streamed).toBe("Final answer once.");
    expect(streamed).not.toContain("Partial draft.");
    const history = await s.stub.getHistory(s.botId, await s.hub.getSession(s.sessionId));
    expect(history.messages.map((message) => message.text)).toEqual([
      "Retry after partial",
      "Final answer once.",
    ]);
    socket.close();
  });
});

describe("completion notifications", () => {
  it("pushes routine finish and failure, respects the switch, and skips an open chat", async () => {
    const hub = hubStub("hub");
    const device = await hub.createDevice({ label: "phone", tokenHash: `hash_safety_${Date.now()}` });
    const keys = (await crypto.subtle.generateKey(
      { name: "ECDH", namedCurve: "P-256" },
      true,
      ["deriveBits"],
    )) as unknown as CryptoKeyPair;
    const raw = new Uint8Array(
      (await crypto.subtle.exportKey("raw", keys.publicKey)) as ArrayBuffer,
    );
    const p256dh = btoa(String.fromCharCode(...raw)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
    const auth = btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(16))))
      .replace(/\+/g, "-")
      .replace(/\//g, "_")
      .replace(/=+$/g, "");
    await hub.savePushSubscription(
      device.id,
      {
        endpoint: "https://push.example.test/safety",
        expirationTime: null,
        keys: { p256dh, auth },
      },
      "https://hub.example.test",
    );
    const pushes: string[] = [];
    setPushFetchForTests(async () => {
      pushes.push("sent");
      return new Response(null, { status: 201 });
    });
    setPushRetryDelayForTests(1);

    const routineBot = await setupBot("routine-push");
    const routine = await routineBot.hub.createRoutine({
      id: "rt_safety_push",
      botId: routineBot.botId,
      sessionId: routineBot.sessionId,
      name: "Push finish",
      prompt: "Finish this.",
      schedule: { kind: "daily", time: "08:00" },
      timezone: "UTC",
    });
    await routineBot.stub.scriptTurns([{ kind: "text", text: "Routine done." }]);
    const first = await routineBot.hub.runRoutineNow(routine.id);
    expect(first.started).toBe(true);
    await waitFinished(routineBot, first.runId);
    await waitUntil(async () => pushes.length === 1);

    // Turning run notifications off suppresses the next routine finish.
    await hub.setRunNotifications(false);
    expect((await hub.getPushConfig(device.id, "https://hub.example.test")).runNotifications).toBe(false);
    await routineBot.stub.scriptTurns([{ kind: "text", text: "Quiet finish." }]);
    const second = await routineBot.hub.runRoutineNow(routine.id);
    expect(second.started).toBe(true);
    await waitFinished(routineBot, second.runId);
    await new Promise((resolve) => setTimeout(resolve, 80));
    expect(pushes).toHaveLength(1);

    // A failed routine run pushes once notifications are back on.
    await hub.setRunNotifications(true);
    await routineBot.stub.scriptTurns([
      { kind: "error", message: "401 invalid api key" },
    ]);
    const third = await routineBot.hub.runRoutineNow(routine.id);
    expect(third.started).toBe(true);
    await waitFinished(routineBot, third.runId);
    await waitUntil(async () => pushes.length === 2);

    // A routine ceiling also pushes.
    await routineBot.hub.updateBot(routineBot.botId, { runTokenLimit: 1 });
    await routineBot.stub.scriptTurns([
      { kind: "toolCall", name: "current_time", args: {}, id: "call_push_ceiling" },
      { kind: "text", text: "Must not answer." },
    ]);
    const ceilingRun = await routineBot.hub.runRoutineNow(routine.id);
    expect(ceilingRun.started).toBe(true);
    const ceilingFinish = await waitFinished(routineBot, ceilingRun.runId);
    expect(ceilingFinish.type === "run.finished" && ceilingFinish.status).toBe("failed");
    await waitUntil(async () => pushes.length === 3);

    // A long chat run pushes when the owner is away, but not while that chat is open.
    const chatBot = await setupBot("chat-push", { maxTurns: 10 });
    await runInDurableObject(chatBot.rawStub as never, async (bot: BotDO) => {
      await bot.setLongChatNotifyMsForTests(0);
    });
    await chatBot.stub.scriptTurns([{ kind: "text", text: "Long task done." }]);
    const chatFirst = await send(chatBot, "Do a long chat task");
    expect(chatFirst.accepted).toBe(true);
    if (!chatFirst.accepted) return;
    await waitFinished(chatBot, chatFirst.run.id);
    await waitUntil(async () => pushes.length === 4);

    const presenceResponse = await handleApi(
      new Request(
        `https://tinybot.test/api/bots/${chatBot.botId}/sessions/${chatBot.sessionId}/presence`,
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ viewing: true }),
        },
      ),
      env,
      createExecutionContext(),
      { deviceId: device.id },
    );
    expect(presenceResponse.status).toBe(200);
    expect(await presenceResponse.json()).toEqual({ ok: true, viewing: true });
    await chatBot.stub.scriptTurns([{ kind: "text", text: "Finished while watched." }]);
    const chatSecond = await send(chatBot, "Another long chat task");
    expect(chatSecond.accepted).toBe(true);
    if (!chatSecond.accepted) return;
    await waitFinished(chatBot, chatSecond.run.id);
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(pushes).toHaveLength(4);
  });
});
