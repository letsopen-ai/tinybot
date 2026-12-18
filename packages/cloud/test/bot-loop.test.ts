import { describe, expect, it } from "vitest";
import { env } from "cloudflare:workers";
import { evictDurableObject, runDurableObjectAlarm, runInDurableObject } from "cloudflare:test";
import type { ApiEvent, ApiHistory, ApiSendResult } from "@tinybot/protocol";
import type { BotDO } from "../src/bot-do";
import { hubStub } from "./helpers";

interface BotRpc {
  configureTestModel(input?: unknown): Promise<void>;
  ensureSession(botId: string, sessionId: string, title: string): Promise<void>;
  scriptTurns(turns: readonly unknown[]): Promise<void>;
  setHoldTool(runId: string | null, hold: boolean): Promise<void>;
  setPauseOnNextTool(enabled: boolean): Promise<void>;
  releaseHeldTool(runId: string): Promise<void>;
  sendMessage(input: {
    botId: string;
    sessionId: string;
    sessionTitle: string;
    text: string;
  }): Promise<ApiSendResult>;
  listEvents(botId: string, after?: number): Promise<ApiEvent[]>;
  getHistory(botId: string, session: unknown): Promise<ApiHistory>;
  getToolCalls(botId: string, runId?: string): Promise<Array<{ tool_name: string; status: string }>>;
  getDebugState(botId: string): Promise<{ parkedTools: unknown[]; activeRun: unknown }>;
  stop(botId: string, sessionId: string): Promise<unknown>;
  pause(botId: string, sessionId: string): Promise<unknown>;
  resume(botId: string, sessionId: string): Promise<unknown>;
  clickReply(input: unknown): Promise<ApiSendResult>;
  fetch(request: Request): Promise<Response>;
}

interface Setup {
  hub: ReturnType<typeof hubStub>;
  botId: string;
  sessionId: string;
  stub: BotRpc;
}

async function waitUntil(predicate: () => Promise<boolean>, timeoutMs = 8000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await predicate()) return;
    await new Promise((resolve) => setTimeout(resolve, 15));
  }
  throw new Error(`condition not met within ${timeoutMs}ms`);
}

async function setup(name: string): Promise<Setup> {
  const hub = hubStub("hub");
  const botId = `bot_${name}`;
  const sessionId = `sess_${name}`;
  await hub.upsertModelConnection({
    id: "ai_gateway",
    kind: "ai_gateway",
    label: "Cloudflare AI Gateway",
    configJson: JSON.stringify({ gatewayId: "test-gateway", modelId: "fake-model" }),
    status: "ready",
  });
  await hub.createBot({
    id: botId,
    name: "Sunny",
    modelConnectionId: "ai_gateway",
    modelId: "fake-model",
  });
  await hub.createSession({ id: sessionId, botId, title: "Chat" });
  const stub = env.BOT.get(env.BOT.idFromName(botId)) as unknown as BotRpc;
  await runInDurableObject(stub as never, async (bot: BotDO) => {
    await bot.configureTestModel({ turns: [] });
    await bot.ensureSession(botId, sessionId, "Chat");
  });
  return { hub, botId, sessionId, stub };
}

async function events(setup: Setup): Promise<ApiEvent[]> {
  return setup.stub.listEvents(setup.botId, 0);
}

async function send(setup: Setup, text: string, sessionId = setup.sessionId) {
  return setup.stub.sendMessage({
    botId: setup.botId,
    sessionId,
    sessionTitle: "Chat",
    text,
  });
}

describe("Bot DO Pi loop", () => {
  it("runs a streamed turn with a fake model", async () => {
    const s = await setup("stream");
    await s.stub.scriptTurns([{ kind: "text", text: "Hello from the fake model." }]);
    const result = await send(s, "Hi there");
    expect(result.accepted).toBe(true);
    await waitUntil(async () =>
      (await events(s)).some((event) => event.type === "run.finished" && event.status === "done"),
    );
    const all = await events(s);
    expect(all.some((event) => event.type === "run.delta")).toBe(true);
    const history = (await s.stub.getHistory(s.botId, (await s.hub.getSession(s.sessionId))!)) as ApiHistory;
    expect(history.messages.map((message: { role: string }) => message.role)).toEqual(["user", "assistant"]);
    expect(history.messages[1]?.text).toBe("Hello from the fake model.");
  });

  it("executes the current_time tool through the typed registry", async () => {
    const s = await setup("tool");
    await s.stub.scriptTurns([
      { kind: "toolCall", name: "current_time", args: {}, id: "call_time_1" },
      { kind: "text", text: "I checked the time." },
    ]);
    const result = await send(s, "What time is it?");
    expect(result.accepted).toBe(true);
    await waitUntil(async () =>
      (await events(s)).some((event) => event.type === "run.finished" && event.status === "done"),
    );
    const calls = await s.stub.getToolCalls(s.botId);
    expect(calls.map((call) => call.tool_name)).toEqual(["current_time", "current_time"]);
    expect(calls.map((call) => call.status)).toEqual(["started", "finished"]);
  });

  it("isolates two sessions of one bot", async () => {
    const s = await setup("isolation");
    const second = await s.hub.createSession({ id: "sess_isolation_2", botId: s.botId, title: "Other" });
    await runInDurableObject(s.stub as never, async (bot: BotDO) => {
      await bot.ensureSession(s.botId, second.id, second.title);
    });
    await s.stub.scriptTurns([{ kind: "text", text: "Reply for A" }]);
    expect((await send(s, "Secret A")).accepted).toBe(true);
    await waitUntil(async () =>
      (await events(s)).some((event) => event.type === "run.finished" && event.status === "done"),
    );
    await s.stub.scriptTurns([{ kind: "text", text: "Reply for B" }]);
    expect((await send(s, "Secret B", second.id)).accepted).toBe(true);
    await waitUntil(async () =>
      (await events(s)).filter((event) => event.type === "run.finished").length === 2,
    );

    const a = (await s.stub.getHistory(s.botId, (await s.hub.getSession(s.sessionId))!)) as ApiHistory;
    const b = (await s.stub.getHistory(s.botId, (await s.hub.getSession(second.id))!)) as ApiHistory;
    expect(a.messages.map((message) => message.text)).toEqual(["Secret A", "Reply for A"]);
    expect(b.messages.map((message) => message.text)).toEqual(["Secret B", "Reply for B"]);
  });

  it("refuses a second submit while the bot is busy and names the source session", async () => {
    const s = await setup("busy");
    const second = await s.hub.createSession({ id: "sess_busy_2", botId: s.botId, title: "Other" });
    await runInDurableObject(s.stub as never, async (bot: BotDO) => {
      await bot.ensureSession(s.botId, second.id, second.title);
      await bot.setHoldTool(null, true);
    });
    await s.stub.scriptTurns([
      { kind: "toolCall", name: "current_time", args: {}, id: "call_busy_1" },
      { kind: "text", text: "Done." },
    ]);
    const first = await send(s, "First");
    expect(first.accepted).toBe(true);
    await waitUntil(async () => (await s.stub.getDebugState(s.botId)).parkedTools.length > 0);
    const refused = await send(s, "Second", second.id);
    expect(refused.accepted).toBe(false);
    if (!refused.accepted) {
      expect(refused.blocked.reason).toBe("bot_busy");
      expect(refused.blocked.activeRun?.sourceSessionId).toBe(s.sessionId);
    }
    await s.stub.stop(s.botId, s.sessionId);
    await waitUntil(async () =>
      (await events(s)).some((event) => event.type === "run.finished" && event.status === "stopped"),
    );
  });

  it("pauses between steps and resumes a parked tool", async () => {
    const s = await setup("pause");
    await runInDurableObject(s.stub as never, async (bot: BotDO) => {
      await bot.setPauseOnNextTool(true);
    });
    await s.stub.scriptTurns([
      { kind: "toolCall", name: "current_time", args: {}, id: "call_pause_1" },
      { kind: "text", text: "Resumed and finished." },
    ]);
    expect((await send(s, "Take your time")).accepted).toBe(true);
    await waitUntil(async () => (await s.stub.getDebugState(s.botId)).parkedTools.length > 0);
    await s.stub.pause(s.botId, s.sessionId);
    expect((await events(s)).some((event) => event.type === "run.paused")).toBe(true);
    await s.stub.resume(s.botId, s.sessionId);
    expect((await events(s)).some((event) => event.type === "run.resumed")).toBe(true);
    await waitUntil(async () =>
      (await events(s)).some((event) => event.type === "run.finished" && event.status === "done"),
    );
  });

  it("evicts mid-run, resumes the same tool call once, and finishes", async () => {
    const s = await setup("evict");
    await runInDurableObject(s.stub as never, async (bot: BotDO) => {
      await bot.setHoldTool(null, true);
    });
    await s.stub.scriptTurns([
      { kind: "toolCall", name: "current_time", args: {}, id: "call_evict_1" },
      { kind: "text", text: "Recovered after eviction." },
    ]);
    const result = await send(s, "Survive eviction");
    expect(result.accepted).toBe(true);
    if (!result.accepted) return;
    await waitUntil(async () => (await s.stub.getDebugState(s.botId)).parkedTools.length > 0);
    await evictDurableObject(s.stub as never);
    await runInDurableObject(s.stub as never, async (bot: BotDO) => {
      await bot.releaseHeldTool(result.run.id);
    });
    await runDurableObjectAlarm(s.stub as never);
    await waitUntil(async () =>
      (await s.stub.listEvents(s.botId, 0)).some(
        (event) => event.type === "run.finished" && event.status === "done",
      ),
    );
    const calls = await s.stub.getToolCalls(s.botId, result.run.id);
    expect(calls.filter((call) => call.status === "started")).toHaveLength(1);
    const history = (await s.stub.getHistory(s.botId, (await s.hub.getSession(s.sessionId))!)) as ApiHistory;
    expect(history.messages.at(-1)?.text).toBe("Recovered after eviction.");
  });

  it("stops a parked run without a later success message", async () => {
    const s = await setup("stop");
    await runInDurableObject(s.stub as never, async (bot: BotDO) => {
      await bot.setHoldTool(null, true);
    });
    await s.stub.scriptTurns([
      { kind: "toolCall", name: "current_time", args: {}, id: "call_stop_1" },
      { kind: "text", text: "This must not appear." },
    ]);
    expect((await send(s, "Stop me")).accepted).toBe(true);
    await waitUntil(async () => (await s.stub.getDebugState(s.botId)).parkedTools.length > 0);
    await s.stub.stop(s.botId, s.sessionId);
    await waitUntil(async () =>
      (await events(s)).some((event) => event.type === "run.finished" && event.status === "stopped"),
    );
    const history = (await s.stub.getHistory(s.botId, (await s.hub.getSession(s.sessionId))!)) as ApiHistory;
    expect(history.messages.map((message: { role: string }) => message.role)).toEqual(["user"]);
  });

  it("falls back to prose for an invalid interactive reply and validates a real click", async () => {
    const s = await setup("reply");
    const invalid = [
      "Here is the card.",
      "```spec",
      '{"op":"add","path":"/root","value":"root"}',
      '{"op":"add","path":"/elements/root","value":{"type":"ReplyStack","props":{},"children":["bad"]}}',
      '{"op":"add","path":"/elements/bad","value":{"type":"ActionButton","props":{"label":"Approve"},"on":{"press":{"action":"APPROVE"}}}}',
      "```",
    ].join("\n");
    await s.stub.scriptTurns([{ kind: "text", text: invalid }]);
    expect((await send(s, "Show me")).accepted).toBe(true);
    await waitUntil(async () =>
      (await events(s)).some((event) => event.type === "run.finished" && event.status === "done"),
    );
    let history = (await s.stub.getHistory(s.botId, (await s.hub.getSession(s.sessionId))!)) as ApiHistory;
    expect(history.messages[1]?.text).toBe("Here is the card.");
    expect(history.messages[1]?.rich).toBeUndefined();

    const valid = [
      "Choose one:",
      "```spec",
      '{"op":"add","path":"/root","value":"root"}',
      '{"op":"add","path":"/elements/root","value":{"type":"ReplyStack","props":{},"children":["pick"]}}',
      '{"op":"add","path":"/elements/pick","value":{"type":"ActionButton","props":{"label":"Open folder"},"on":{"press":{"action":"REPLY_ACTION","params":{"message":"Open my project folder"}}}}}',
      "```",
    ].join("\n");
    await s.stub.scriptTurns([{ kind: "text", text: valid }]);
    expect((await send(s, "Pick something")).accepted).toBe(true);
    await waitUntil(async () =>
      (await events(s)).filter((event) => event.type === "run.finished").length === 2,
    );
    history = (await s.stub.getHistory(s.botId, (await s.hub.getSession(s.sessionId))!)) as ApiHistory;
    const reply = history.messages.at(-1)!;
    expect(reply.rich).toBeDefined();
    await s.stub.scriptTurns([{ kind: "text", text: "Opened it." }]);
    const click = await s.stub.clickReply({
      botId: s.botId,
      session: (await s.hub.getSession(s.sessionId))!,
      messageId: reply.id,
      elementId: "pick",
    });
    expect(click.accepted).toBe(true);
    await waitUntil(async () =>
      (await events(s)).filter((event) => event.type === "run.finished").length === 3,
    );
    history = (await s.stub.getHistory(s.botId, (await s.hub.getSession(s.sessionId))!)) as ApiHistory;
    expect(history.messages.some((message: { text: string }) => message.text === "Open my project folder")).toBe(true);
  });

  it("reconnects the event stream from the last sequence without duplicates", async () => {
    const s = await setup("events");
    const response = await s.stub.fetch(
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
    await s.stub.scriptTurns([{ kind: "text", text: "First reply" }]);
    expect((await send(s, "First")).accepted).toBe(true);
    await waitUntil(async () => received.some((event) => event.type === "run.finished"));
    const lastSeq = received.at(-1)!.seq;
    socket.close();
    const missed = await s.stub.listEvents(s.botId, lastSeq);
    expect(missed.every((event) => event.seq > lastSeq)).toBe(true);

    const reconnectResponse = await s.stub.fetch(
      new Request(`https://bot.test/api/bots/x/events?after=${lastSeq}`, {
        headers: { upgrade: "websocket" },
      }),
    );
    const reconnect = reconnectResponse.webSocket!;
    reconnect.accept();
    const replayed: ApiEvent[] = [];
    reconnect.addEventListener("message", (event) => {
      replayed.push(JSON.parse(String(event.data)) as ApiEvent);
    });
    await s.stub.scriptTurns([{ kind: "text", text: "Second reply" }]);
    expect((await send(s, "Second")).accepted).toBe(true);
    await waitUntil(async () => replayed.some((event) => event.type === "run.finished"));
    const seqs = replayed.map((event) => event.seq);
    expect(seqs.every((seq) => seq > lastSeq)).toBe(true);
    expect(new Set(seqs).size).toBe(seqs.length);
    reconnect.close();
  });
});
