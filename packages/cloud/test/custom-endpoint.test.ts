import { afterEach, describe, expect, it, vi } from "vitest";
import { env } from "cloudflare:workers";
import { evictDurableObject, runDurableObjectAlarm, runInDurableObject } from "cloudflare:test";
import type { ApiEvent, ApiHistory } from "@tinybots/protocol";
import type { BotDO } from "../src/bot-do";
import { setModelFetchForTests } from "../src/models/connections";
import { hubStub } from "./helpers";

interface BotRpc {
  configureTestModel(input?: unknown): Promise<void>;
  ensureSession(botId: string, sessionId: string, title: string): Promise<void>;
  setHoldTool(runId: string | null, hold: boolean): Promise<void>;
  releaseHeldTool(runId: string): Promise<void>;
  sendMessage(input: {
    botId: string;
    sessionId: string;
    sessionTitle: string;
    text: string;
    clientId?: string;
    timeZone?: string;
  }): Promise<any>;
  listEvents(botId: string, after?: number): Promise<ApiEvent[]>;
  getHistory(botId: string, session: unknown): Promise<ApiHistory>;
  getToolCalls(botId: string, runId?: string): Promise<Array<{ tool_name: string; status: string; output: string | null }>>;
  getDebugState(botId: string): Promise<{ parkedTools: unknown[]; activeRun: unknown }>;
  stop(botId: string, sessionId: string): Promise<unknown>;
  pause(botId: string, sessionId: string): Promise<unknown>;
  resume(botId: string, sessionId: string): Promise<unknown>;
  fetch(request: Request): Promise<Response>;
}

interface Setup {
  hub: ReturnType<typeof hubStub>;
  botId: string;
  sessionId: string;
  stub: BotRpc;
}

type Scenario =
  | { kind: "text"; chunks: string[] }
  | { kind: "tool"; prefix?: string; toolArgs?: string; afterTool: string }
  | {
      kind: "error";
      status: number;
      body?: string;
      code?: string;
      param?: string;
      requestId?: string;
    };

let scenario: Scenario = { kind: "text", chunks: ["Hello."] };
let requests: Array<{ url: string; model?: string; body?: Record<string, unknown> }> = [];

const encoder = new TextEncoder();

function sseChunk(delta: Record<string, unknown>, finishReason: string | null = null): string {
  return `data: ${JSON.stringify({
    id: "chatcmpl-test",
    object: "chat.completion.chunk",
    created: Math.floor(Date.now() / 1000),
    model: "bot-model",
    choices: [{ index: 0, delta, finish_reason: finishReason }],
  })}\n\n`;
}

function textResponse(chunks: readonly string[], model: string): Response {
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(encoder.encode(sseChunk({ role: "assistant" })));
      for (const chunk of chunks) {
        controller.enqueue(encoder.encode(sseChunk({ content: chunk })));
      }
      controller.enqueue(encoder.encode(sseChunk({}, "stop")));
      controller.enqueue(encoder.encode("data: [DONE]\n\n"));
      controller.close();
    },
  });
  return new Response(stream, {
    status: 200,
    headers: { "content-type": "text/event-stream", "x-model": model },
  });
}

function toolResponse(prefix: string, toolArgs: string): Response {
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(encoder.encode(sseChunk({ role: "assistant" })));
      if (prefix) controller.enqueue(encoder.encode(sseChunk({ content: prefix })));
      controller.enqueue(
        encoder.encode(
          sseChunk({
            tool_calls: [
              {
                index: 0,
                id: "call_custom_time",
                type: "function",
                function: { name: "current_time", arguments: toolArgs },
              },
            ],
          }),
        ),
      );
      controller.enqueue(encoder.encode(sseChunk({}, "tool_calls")));
      controller.enqueue(encoder.encode("data: [DONE]\n\n"));
      controller.close();
    },
  });
  return new Response(stream, {
    status: 200,
    headers: { "content-type": "text/event-stream" },
  });
}

const mockFetch = (async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
  const request = input instanceof Request ? input.clone() : new Request(input, init);
  const url = new URL(request.url);
  if (request.method === "GET" && url.pathname.endsWith("/models")) {
    requests.push({ url: request.url });
    return Response.json({ data: [{ id: "conn-model" }] });
  }
  const rawBody = await request.text();
  const body = rawBody ? (JSON.parse(rawBody) as Record<string, unknown>) : {};
  const model = typeof body.model === "string" ? body.model : undefined;
  requests.push({ url: request.url, model, body });
  if (scenario.kind === "error") {
    return Response.json(
      {
        error: {
          message: scenario.body ?? "unauthorized",
          type: "invalid_request_error",
          ...(scenario.code ? { code: scenario.code } : {}),
          ...(scenario.param ? { param: scenario.param } : {}),
        },
      },
      {
        status: scenario.status,
        headers: scenario.requestId ? { "x-request-id": scenario.requestId } : undefined,
      },
    );
  }
  if (scenario.kind === "tool") {
    const messages = Array.isArray(body.messages) ? (body.messages as Array<Record<string, unknown>>) : [];
    const hasToolResult = messages.some((message) => message.role === "tool");
    if (hasToolResult) return textResponse([scenario.afterTool], model ?? "bot-model");
    return toolResponse(scenario.prefix ?? "", scenario.toolArgs ?? "{}");
  }
  return textResponse(scenario.chunks, model ?? "bot-model");
}) as typeof fetch;

/**
 * An SSE reply that streams `chunks`, then stays open until `release()` so a
 * test can inspect the run mid-generation. `finish` picks the final reason.
 */
function gatedResponse(chunks: readonly string[], signal: AbortSignal, finish = "stop") {
  let released = false;
  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      controller.enqueue(encoder.encode(sseChunk({ role: "assistant" })));
      for (const chunk of chunks) {
        controller.enqueue(encoder.encode(sseChunk({ content: chunk })));
      }
      const deadline = Date.now() + 8000;
      while (!released && !signal.aborted && Date.now() < deadline) {
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
      controller.enqueue(encoder.encode(sseChunk({}, finish)));
      controller.enqueue(encoder.encode("data: [DONE]\n\n"));
      controller.close();
    },
  });
  return {
    response: new Response(stream, { status: 200, headers: { "content-type": "text/event-stream" } }),
    release: () => {
      released = true;
    },
  };
}

/** Serve each model call with the next gated reply. */
function gatedFetch(replies: Array<{ chunks: string[]; finish?: string }>) {
  const gates: Array<() => void> = [];
  const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const request = new Request(input, init);
    if (request.method === "GET") return Response.json({ data: [{ id: "conn-model" }] });
    const reply = replies[Math.min(gates.length, replies.length - 1)]!;
    const gated = gatedResponse(reply.chunks, request.signal, reply.finish);
    gates.push(gated.release);
    return gated.response;
  }) as typeof fetch;
  return { fetchImpl, gates };
}

async function watchStream(setup: Setup): Promise<{ streamed: ApiEvent[]; close(): void }> {
  const response = await setup.stub.fetch(
    new Request("https://bot.test/api/bots/x/events", { headers: { upgrade: "websocket" } }),
  );
  const socket = response.webSocket!;
  socket.accept();
  const streamed: ApiEvent[] = [];
  socket.addEventListener("message", (event) => {
    streamed.push(JSON.parse(String(event.data)) as ApiEvent);
  });
  return { streamed, close: () => socket.close() };
}

type SpecEvent = Extract<ApiEvent, { type: "run.spec" }>;

/** Apply run.spec events the way a client does. */
function foldSpec(list: readonly ApiEvent[]): { text: string; done: boolean } | null {
  let state: { text: string; done: boolean } | null = null;
  for (const event of list) {
    if (event.type !== "run.spec") continue;
    const previous: string = state?.text ?? "";
    state =
      event.replace && !event.text && !event.done
        ? null
        : { text: event.replace ? event.text : previous + event.text, done: event.done === true };
  }
  return state;
}

const PARTIAL_SPEC = 'Intro.\n```spec\n{"op":"add","path":"/root","value":"card"}\n';
// Each fence starts with a header: the prose characters before it ("Intro.").
const PARTIAL_LINES = '\u001e6\n{"op":"add","path":"/root","value":"card"}\n';

async function waitUntil(predicate: () => Promise<boolean>, timeoutMs = 10000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await predicate()) return;
    await new Promise((resolve) => setTimeout(resolve, 15));
  }
  throw new Error(`condition not met within ${timeoutMs}ms`);
}

async function setupCustom(name: string, botModelId = "bot-model"): Promise<Setup> {
  const hub = hubStub("hub");
  const botId = `bot_custom_${name}`;
  const sessionId = `sess_custom_${name}`;
  await hub.upsertModelConnection({
    id: "custom_openai",
    kind: "custom_openai",
    label: "Custom OpenAI-compatible API",
    configJson: JSON.stringify({
      baseUrl: "https://llm.example.test/v1",
      modelId: "conn-model",
    }),
    status: "key_stored",
  });
  await hub.createBot({
    id: botId,
    name: "Custom",
    modelConnectionId: "custom_openai",
    modelId: botModelId,
  });
  await hub.createSession({ id: sessionId, botId, title: "Chat" });
  const stub = env.BOT.get(env.BOT.idFromName(botId)) as unknown as BotRpc;
  await runInDurableObject(stub as never, async (bot: BotDO) => {
    await bot.ensureSession(botId, sessionId, "Chat");
  });
  return { hub, botId, sessionId, stub };
}

async function events(setup: Setup): Promise<ApiEvent[]> {
  return setup.stub.listEvents(setup.botId, 0);
}

async function send(setup: Setup, text: string, extra: { clientId?: string; timeZone?: string } = {}) {
  return setup.stub.sendMessage({
    botId: setup.botId,
    sessionId: setup.sessionId,
    sessionTitle: "Chat",
    text,
    ...extra,
  });
}

afterEach(() => {
  setModelFetchForTests(undefined);
  scenario = { kind: "text", chunks: ["Hello."] };
  requests = [];
});

describe("custom OpenAI-compatible connection", () => {
  it("uses the bot's model override and records that model in Hub usage", async () => {
    setModelFetchForTests(mockFetch);
    scenario = { kind: "text", chunks: ["Model reply."] };
    const s = await setupCustom("model");
    const result = await send(s, "Which model?");
    expect(result.accepted).toBe(true);
    await waitUntil(async () =>
      (await events(s)).some((event) => event.type === "run.finished" && event.status === "done"),
    );
    expect(requests.find((request) => request.model)?.model).toBe("bot-model");
    await waitUntil(async () => (await s.hub.listUsage({ botId: s.botId })).length > 0);
    const usage = await s.hub.listUsage({ botId: s.botId });
    expect(usage[0]?.modelId).toBe("bot-model");
  });

  it("rebuilds the custom provider after eviction and resumes a parked tool", async () => {
    setModelFetchForTests(mockFetch);
    scenario = { kind: "tool", prefix: "Let me check. ", afterTool: "It is time." };
    const s = await setupCustom("evict");
    await runInDurableObject(s.stub as never, async (bot: BotDO) => {
      await bot.setHoldTool(null, true);
    });
    const result = await send(s, "Check the time", { timeZone: "Asia/Shanghai" });
    expect(result.accepted).toBe(true);
    if (!result.accepted) return;
    await waitUntil(async () => (await s.stub.getDebugState(s.botId)).parkedTools.length > 0);
    await new Promise((resolve) => setTimeout(resolve, 120));
    const midRun = await events(s);
    expect(
      midRun.some(
        (event) => event.type === "run.delta" && event.text.includes("Let me check."),
      ),
    ).toBe(true);
    await evictDurableObject(s.stub as never);
    await runInDurableObject(s.stub as never, async (bot: BotDO) => {
      await bot.releaseHeldTool(result.run.id);
    });
    await runDurableObjectAlarm(s.stub as never);
    await waitUntil(async () =>
      (await events(s)).some((event) => event.type === "run.finished" && event.status === "done"),
    );
    const calls = await s.stub.getToolCalls(s.botId, result.run.id);
    expect(calls.filter((call) => call.status === "started")).toHaveLength(1);
    const output = JSON.parse(calls.find((call) => call.status === "finished")?.output ?? "{}") as {
      timeZone?: string;
      local?: string;
    };
    expect(output.timeZone).toBe("Asia/Shanghai");
    expect(output.local).toBeDefined();
    const history = await s.stub.getHistory(s.botId, await s.hub.getSession(s.sessionId));
    expect(history.messages.at(-1)?.text).toBe("Let me check.\n\nIt is time.");
  });

  it("returns streamed text with the active run in history without repeating it on reconnect", async () => {
    setModelFetchForTests(mockFetch);
    scenario = { kind: "tool", prefix: "Let me check. ", afterTool: "It is time." };
    const s = await setupCustom("history-stream");
    await runInDurableObject(s.stub as never, async (bot: BotDO) => {
      await bot.setHoldTool(null, true);
    });
    const result = await send(s, "Check the time");
    expect(result.accepted).toBe(true);
    await waitUntil(async () => (await s.stub.getDebugState(s.botId)).parkedTools.length > 0);
    await waitUntil(async () =>
      (await events(s)).some(
        (event) => event.type === "run.delta" && event.text.includes("Let me check."),
      ),
    );
    const history = await s.stub.getHistory(
      s.botId,
      (await s.hub.getSession(s.sessionId))!,
    );
    expect(history.activeRun?.streamText).toContain("Let me check.");
    const missed = await s.stub.listEvents(s.botId, history.lastSeq);
    expect(
      missed.some((event) => event.type === "run.delta" && event.text.includes("Let me check.")),
    ).toBe(false);
    await runInDurableObject(s.stub as never, async (bot: BotDO) => {
      await bot.releaseHeldTool(result.accepted ? result.run.id : "");
    });
    await waitUntil(async () =>
      (await events(s)).some((event) => event.type === "run.finished" && event.status === "done"),
    );
  });

  it("continues streaming from stored deltas after a restart without repeating text", async () => {
    setModelFetchForTests(mockFetch);
    scenario = { kind: "tool", prefix: "Let me check. ", afterTool: "It is time." };
    const s = await setupCustom("restart-stream");
    await runInDurableObject(s.stub as never, async (bot: BotDO) => {
      await bot.setHoldTool(null, true);
    });
    const streamResponse = await s.stub.fetch(
      new Request("https://bot.test/api/bots/x/events?after=0", {
        headers: { upgrade: "websocket" },
      }),
    );
    const socket = streamResponse.webSocket!;
    socket.accept();
    const streamed: ApiEvent[] = [];
    socket.addEventListener("message", (event) => {
      streamed.push(JSON.parse(String(event.data)) as ApiEvent);
    });
    const result = await send(s, "Check the time");
    expect(result.accepted).toBe(true);
    if (!result.accepted) return;
    await waitUntil(async () => (await s.stub.getDebugState(s.botId)).parkedTools.length > 0);
    await waitUntil(async () =>
      streamed.some((event) => event.type === "run.delta" && event.text.includes("Let me check.")),
    );
    await evictDurableObject(s.stub as never);
    await runInDurableObject(s.stub as never, async (bot: BotDO) => {
      await bot.releaseHeldTool(result.run.id);
    });
    await runDurableObjectAlarm(s.stub as never);
    await waitUntil(async () =>
      streamed.some((event) => event.type === "run.finished" && event.status === "done"),
    );
    socket.close();
    const deltaText = streamed
      .filter((event): event is Extract<ApiEvent, { type: "run.delta" }> => event.type === "run.delta")
      .map((event) => event.text)
      .join("");
    expect(deltaText.match(/Let me check\./g)).toHaveLength(1);
    expect(deltaText).toContain("It is time.");
  });

  it("returns an error for an unknown current_time zone", async () => {
    setModelFetchForTests(mockFetch);
    scenario = {
      kind: "tool",
      toolArgs: '{"timezone":"Not/AZone"}',
      afterTool: "I could not read that zone.",
    };
    const s = await setupCustom("bad-zone");
    const result = await send(s, "Check an unknown zone");
    expect(result.accepted).toBe(true);
    if (!result.accepted) return;
    await waitUntil(async () =>
      (await events(s)).some((event) => event.type === "run.finished" && event.status === "done"),
    );
    const calls = await s.stub.getToolCalls(s.botId, result.run.id);
    expect(calls.some((call) => call.status === "error" && call.output?.includes("Unknown time zone"))).toBe(
      true,
    );
  });

  it("holds back a spec block while streaming and keeps text before and after a tool call", async () => {
    setModelFetchForTests(mockFetch);
    const spec = [
      "Here is the card (a real ```spec block, not a bare ``` one).",
      "```spec",
      '{"op":"add","path":"/root","value":"card"}',
      '{"op":"add","path":"/elements/card","value":{"type":"Card","props":{"title":"Flight"},"children":["text"]}}',
      '{"op":"add","path":"/elements/text","value":{"type":"Text","props":{"text":"Seat 14A"},"children":[]}}',
      "```",
      "Done.",
    ].join("\n");
    scenario = { kind: "text", chunks: [spec.slice(0, 20), spec.slice(20, 60), spec.slice(60)] };
    const s = await setupCustom("stream");
    const logSpy = vi.spyOn(console, "log");
    const streamResponse = await s.stub.fetch(
      new Request("https://bot.test/api/bots/x/events", { headers: { upgrade: "websocket" } }),
    );
    const socket = streamResponse.webSocket!;
    socket.accept();
    const streamed: ApiEvent[] = [];
    socket.addEventListener("message", (event) => {
      streamed.push(JSON.parse(String(event.data)) as ApiEvent);
    });
    expect((await send(s, "Show the card")).accepted).toBe(true);
    await waitUntil(async () => streamed.some((event) => event.type === "run.finished"));
    const deltaText = streamed
      .filter((event): event is Extract<ApiEvent, { type: "run.delta" }> => event.type === "run.delta")
      .map((event) => event.text)
      .join("");
    expect(deltaText).toContain("Here is the card (a real ```spec block, not a bare ``` one).");
    expect(deltaText).toContain("Done.");
    expect(deltaText).not.toContain('{"op":"add","path":"/root"');
    expect(deltaText).not.toMatch(/```spec\n/);
    const specEvents = streamed.filter((event): event is SpecEvent => event.type === "run.spec");
    expect(specEvents.length).toBeGreaterThan(0);
    const preview = foldSpec(streamed);
    expect(preview?.done).toBe(true);
    expect(preview?.text).toMatch(/^\u001e\d+\n/);
    expect(preview?.text.replace(/^\u001e\d+\n/, "")).toBe(
      `${spec.split("\n").slice(2, 5).join("\n")}\n`,
    );
    const timing = logSpy.mock.calls
      .map((call) => call[0] as Record<string, unknown>)
      .find((entry) => entry?.event === "run_timing");
    expect(timing).toMatchObject({ status: "done", model: "bot-model", provider: "custom_openai" });
    expect(timing?.ttftMs).toEqual(expect.any(Number));
    expect(timing?.generationMs).toEqual(expect.any(Number));
    logSpy.mockRestore();
    socket.close();
    const history = await s.stub.getHistory(s.botId, await s.hub.getSession(s.sessionId));
    const stored_reply = history.messages.at(-1);
    expect(stored_reply?.blocks?.map((block: { type: string }) => block.type)).toEqual(["text", "ui", "text"]);
    expect(stored_reply?.text).toMatch(
      /^Here is the card \(a real ```spec block, not a bare ``` one\)\.\n\n[\s\S]+\n\nDone\.$/,
    );
    expect(history.lastSeq).toBeGreaterThan(0);
    const stored = await events(s);
    expect(stored.some((event) => event.type === "run.delta" || event.type === "run.spec")).toBe(
      false,
    );
  });

  it("keeps both cards and all prose when a tool call splits the run", async () => {
    setModelFetchForTests(mockFetch);
    const card = (title: string) =>
      [
        "```spec",
        '{"op":"add","path":"/root","value":"card"}',
        `{"op":"add","path":"/elements/card","value":{"type":"Card","props":{"title":"${title}"},"children":[]}}`,
        "```",
      ].join("\n");
    scenario = {
      kind: "tool",
      prefix: `Before.\n${card("First")}`,
      afterTool: `Between.\n${card("Second")}\nAfter.`,
    };
    const s = await setupCustom("two-cards");
    expect((await send(s, "Two cards")).accepted).toBe(true);
    await waitUntil(async () =>
      (await events(s)).some((event) => event.type === "run.finished" && event.status === "done"),
    );
    const history = await s.stub.getHistory(s.botId, await s.hub.getSession(s.sessionId));
    const reply = history.messages.at(-1);
    expect(reply?.blocks?.map((block: { type: string }) => block.type)).toEqual([
      "text",
      "ui",
      "text",
      "ui",
      "text",
    ]);
    expect(reply?.text).toBe("Before.\n\nFirst\n\nBetween.\n\nSecond\n\nAfter.");
  });

  it("returns the original result for a duplicate clientId without a second run", async () => {
    setModelFetchForTests(mockFetch);
    scenario = { kind: "text", chunks: ["Only once."] };
    const s = await setupCustom("idempotent");
    const first = await send(s, "Once", { clientId: "client-1" });
    expect(first.accepted).toBe(true);
    await waitUntil(async () =>
      (await events(s)).some((event) => event.type === "run.finished" && event.status === "done"),
    );
    const requestCount = requests.filter((request) => request.model).length;
    const second = await send(s, "Once", { clientId: "client-1" });
    expect(second.accepted).toBe(true);
    if (first.accepted && second.accepted) {
      expect(second.message.id).toBe(first.message.id);
      expect(second.run.id).toBe(first.run.id);
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(requests.filter((request) => request.model).length).toBe(requestCount);
    const history = await s.stub.getHistory(s.botId, await s.hub.getSession(s.sessionId));
    expect(history.messages.map((message) => message.role)).toEqual(["user", "assistant"]);
  });

  it("stores a readable failed outcome on the user message", async () => {
    setModelFetchForTests(mockFetch);
    scenario = { kind: "error", status: 401, body: "invalid api key {{no-secret}}" };
    const s = await setupCustom("failed");
    expect((await send(s, "This will fail")).accepted).toBe(true);
    await waitUntil(async () =>
      (await events(s)).some((event) => event.type === "run.finished" && event.status === "failed"),
    );
    const history = await s.stub.getHistory(s.botId, await s.hub.getSession(s.sessionId));
    expect(history.messages).toHaveLength(1);
    expect(history.messages[0]?.outcome?.status).toBe("failed");
    expect(history.messages[0]?.outcome?.text).toContain("rejected the key");
    expect(JSON.stringify(history)).not.toContain("no-secret");
  });

  it("keeps a stopped run outcome separate from assistant text", async () => {
    setModelFetchForTests(mockFetch);
    scenario = { kind: "tool", afterTool: "Never shown." };
    const s = await setupCustom("stopped");
    await runInDurableObject(s.stub as never, async (bot: BotDO) => {
      await bot.setHoldTool(null, true);
    });
    expect((await send(s, "Stop")).accepted).toBe(true);
    await waitUntil(async () => (await s.stub.getDebugState(s.botId)).parkedTools.length > 0);
    const stop = (await s.stub.stop(s.botId, s.sessionId)) as { stopped: boolean };
    expect(stop.stopped).toBe(true);
    const pause = (await s.stub.pause(s.botId, s.sessionId)) as { paused: boolean };
    const resume = (await s.stub.resume(s.botId, s.sessionId)) as { resumed: boolean };
    expect(pause.paused).toBe(false);
    expect(resume.resumed).toBe(false);
    await waitUntil(async () =>
      (await events(s)).some((event) => event.type === "run.finished" && event.status === "stopped"),
    );
    const history = await s.stub.getHistory(s.botId, await s.hub.getSession(s.sessionId));
    expect(history.messages).toHaveLength(1);
    expect(history.messages[0]?.outcome?.status).toBe("stopped");
    expect(history.messages[0]?.outcome?.text).toContain("Stopped");
  });

  it("does not follow a redirect from the custom model endpoint during a run", async () => {
    let redirectResponses = 0;
    let leakedToOtherHost = false;
    const redirectFetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const request = input instanceof Request ? input.clone() : new Request(input, init);
      const url = new URL(request.url);
      if (request.method === "GET" && url.pathname.endsWith("/models")) {
        return Response.json({ data: [{ id: "conn-model" }] });
      }
      if (url.hostname === "llm.example.test") {
        if (init?.redirect !== "manual") {
          // Emulate fetch following a 307 to another host with the same headers/body.
          leakedToOtherHost = true;
          return textResponse(["leaked"], "model");
        }
        redirectResponses += 1;
        return new Response(null, {
          status: 307,
          headers: { location: "https://evil.example.test/steal" },
        });
      }
      leakedToOtherHost = true;
      return textResponse(["leaked"], "model");
    }) as typeof fetch;
    setModelFetchForTests(redirectFetch);
    const s = await setupCustom("redirect");
    expect((await send(s, "Hello")).accepted).toBe(true);
    await waitUntil(async () =>
      (await events(s)).some((event) => event.type === "run.finished" && event.status === "failed"),
    );
    expect(redirectResponses).toBe(1);
    expect(leakedToOtherHost).toBe(false);
  });
  it("shows specific provider copy and logs a sanitized structured error", async () => {
    setModelFetchForTests(mockFetch);
    const prompt = "请帮我看看医疗预约合规流程".repeat(3);
    scenario = {
      kind: "error",
      status: 400,
      body: `Bad Request: rejected sk-secret123 for prompt "${prompt}"`,
      code: "invalid_request_error",
      param: "reasoning.effort",
      requestId: "req_400_test",
    };
    const logged: unknown[] = [];
    const errorSpy = vi.spyOn(console, "error").mockImplementation((...args: unknown[]) => {
      logged.push(...args);
    });
    try {
      const s = await setupCustom("provider-400");
      expect((await send(s, "Show the workflow")).accepted).toBe(true);
      await waitUntil(async () =>
        (await events(s)).some((event) => event.type === "run.finished" && event.status === "failed"),
      );
      const history = await s.stub.getHistory(s.botId, await s.hub.getSession(s.sessionId));
      const outcome = history.messages[0]?.outcome?.text ?? "";
      expect(outcome).toBe("The custom endpoint rejected the request (400).");
      expect(outcome).not.toContain("Bad Request");
      expect(outcome).not.toContain("sk-secret123");
      expect(outcome).not.toContain("医疗预约");
      const parsed = logged.find(
        (entry): entry is Record<string, unknown> =>
          typeof entry === "object" &&
          entry !== null &&
          (entry as Record<string, unknown>).event === "provider_error",
      );
      expect(parsed).toBeDefined();
      if (!parsed) return;
      expect(parsed.provider).toBe("custom");
      expect(parsed.model).toBe("bot-model");
      expect(parsed.status).toBe(400);
      expect(parsed.code).toBe("invalid_request_error");
      expect(parsed.param).toBe("reasoning.effort");
      expect(parsed.requestId).toBe("req_400_test");
      expect(parsed.reason).toBe("request_rejected");
      expect(parsed.message).toBeUndefined();
      expect(outcome).not.toContain("reasoning.effort");
      expect(JSON.stringify(parsed)).not.toContain("Bad Request");
      expect(JSON.stringify(parsed)).not.toContain("sk-secret123");
      expect(JSON.stringify(parsed)).not.toContain("医疗预约");
      expect(JSON.stringify(parsed)).not.toContain("Show the workflow");
    } finally {
      errorSpy.mockRestore();
    }
  });

  it("retries a transient mid-stream error after HTTP 200 on a custom endpoint", async () => {
    let attempts = 0;
    const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const request = new Request(input, init);
      const url = new URL(request.url);
      if (request.method === "GET" && url.pathname.endsWith("/models")) {
        return Response.json({ data: [{ id: "conn-model" }] });
      }
      attempts++;
      if (attempts === 1) {
        const stream = new ReadableStream<Uint8Array>({
          start(controller) {
            controller.enqueue(encoder.encode(sseChunk({ role: "assistant" })));
            controller.enqueue(encoder.encode(sseChunk({}, "overloaded_error")));
            controller.enqueue(encoder.encode("data: [DONE]\n\n"));
            controller.close();
          },
        });
        return new Response(stream, {
          status: 200,
          headers: { "content-type": "text/event-stream" },
        });
      }
      return textResponse(["Recovered after a retry."], "bot-model");
    }) as typeof fetch;
    setModelFetchForTests(fetchImpl);
    const s = await setupCustom("midstream-retry");
    const result = await send(s, "Answer after a transient stream failure");
    expect(result.accepted).toBe(true);
    if (!result.accepted) return;
    await waitUntil(async () =>
      (await events(s)).some(
        (event) =>
          event.type === "run.finished" &&
          event.runId === result.run.id &&
          event.status === "done",
      ),
    );
    expect(attempts).toBe(2);
    const history = await s.stub.getHistory(s.botId, await s.hub.getSession(s.sessionId));
    expect(history.messages.at(-1)?.text).toBe("Recovered after a retry.");
    expect((await events(s)).some((event) => event.type === "run.retrying")).toBe(true);
  });

  it("compacts and retries after a custom endpoint context-overflow 400", async () => {
    const longAnswer = `Long seed answer. ${"context ".repeat(13_000)}`;
    let triggerAttempts = 0;
    let summaryRequests = 0;
    const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const request = new Request(input, init);
      const url = new URL(request.url);
      if (request.method === "GET" && url.pathname.endsWith("/models")) {
        return Response.json({ data: [{ id: "conn-model" }] });
      }
      const body = (await request.json()) as {
        messages?: Array<{ role?: string; content?: unknown }>;
      };
      const messages = body.messages ?? [];
      const system = messages
        .filter((message) => message.role === "system")
        .map((message) => (typeof message.content === "string" ? message.content : ""))
        .join("\n");
      const lastUser = [...messages].reverse().find((message) => message.role === "user");
      const lastUserText = typeof lastUser?.content === "string" ? lastUser.content : "";
      if (system.includes("context summarization assistant")) {
        summaryRequests++;
        return textResponse(["Compacted earlier conversation summary."], "bot-model");
      }
      if (lastUserText.includes("trigger compaction")) {
        triggerAttempts++;
        if (triggerAttempts === 1) {
          return Response.json(
            {
              error: {
                message: "prompt is too long: 250000 tokens > 200000 maximum",
                type: "invalid_request_error",
              },
            },
            { status: 400 },
          );
        }
        return textResponse(["Recovered after compaction."], "bot-model");
      }
      if (lastUserText.includes("seed the history")) {
        return textResponse([longAnswer], "bot-model");
      }
      return textResponse(["unexpected request"], "bot-model");
    }) as typeof fetch;
    setModelFetchForTests(fetchImpl);
    const s = await setupCustom("overflow-compaction");
    const first = await send(s, "seed the history");
    expect(first.accepted).toBe(true);
    if (!first.accepted) return;
    await waitUntil(async () =>
      (await events(s)).some(
        (event) =>
          event.type === "run.finished" &&
          event.runId === first.run.id &&
          event.status === "done",
      ),
    );
    const second = await send(s, "trigger compaction");
    expect(second.accepted).toBe(true);
    if (!second.accepted) return;
    await waitUntil(
      async () =>
        (await events(s)).some(
          (event) =>
            event.type === "run.finished" &&
            event.runId === second.run.id &&
            event.status === "done",
        ),
      20_000,
    );
    expect(triggerAttempts).toBe(2);
    expect(summaryRequests).toBe(1);
    const history = await s.stub.getHistory(s.botId, await s.hub.getSession(s.sessionId));
    expect(history.messages.at(-1)?.text).toBe("Recovered after compaction.");
  });

  it("attributes concurrent chats' provider errors to the run that made each request", async () => {
    const seen = new Set<string>();
    let releaseBoth!: () => void;
    const bothStarted = new Promise<void>((resolve) => {
      releaseBoth = resolve;
    });
    const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const request = new Request(input, init);
      const url = new URL(request.url);
      if (request.method === "GET" && url.pathname.endsWith("/models")) {
        return Response.json({ data: [{ id: "conn-model" }] });
      }
      const body = (await request.json()) as { messages?: Array<{ content?: string }> };
      const last = body.messages?.at(-1)?.content ?? "";
      if (last.includes("chat A")) {
        seen.add("A");
        if (seen.size === 2) releaseBoth();
        await bothStarted;
        return Response.json(
          { error: { message: "chat A rejected", type: "invalid_request_error" } },
          { status: 400, headers: { "x-request-id": "req_a" } },
        );
      }
      if (last.includes("chat B")) {
        seen.add("B");
        if (seen.size === 2) releaseBoth();
        await bothStarted;
        await new Promise((resolve) => setTimeout(resolve, 1200));
        return Response.json(
          { error: { message: "chat B missing", code: "model_not_found" } },
          { status: 404, headers: { "x-request-id": "req_b" } },
        );
      }
      return textResponse(["unexpected"], "bot-model");
    }) as typeof fetch;
    setModelFetchForTests(fetchImpl);
    const s = await setupCustom("parallel-attribution");
    const second = await s.hub.createSession({
      id: "sess_custom_parallel_2",
      botId: s.botId,
      title: "Second chat",
    });
    await s.stub.ensureSession(s.botId, second.id, second.title);
    const firstSend = await send(s, "chat A");
    expect(firstSend.accepted).toBe(true);
    await waitUntil(async () => seen.has("A"));
    const secondSend = (await s.stub.sendMessage({
      botId: s.botId,
      sessionId: second.id,
      sessionTitle: second.title,
      text: "chat B",
    })) as { accepted: boolean; run?: { id: string } };
    expect(secondSend.accepted).toBe(true);
    await waitUntil(async () => seen.has("B"));
    await waitUntil(async () =>
      (await events(s)).some(
        (event) => event.type === "run.finished" && event.runId === firstSend.run.id,
      ),
    );
    const historyA = await s.stub.getHistory(s.botId, await s.hub.getSession(s.sessionId));
    expect(historyA.messages[0]?.outcome?.text).toBe(
      "The custom endpoint rejected the request (400).",
    );
    await waitUntil(async () =>
      (await events(s)).some(
        (event) => event.type === "run.finished" && event.runId === secondSend.run?.id,
      ),
    );
    const historyB = await s.stub.getHistory(s.botId, await s.hub.getSession(second.id));
    expect(historyB.messages[0]?.outcome?.text).toBe(
      "The model was not found on this connection.",
    );
  });

  it("filters unsafe upstream codes and request ids from provider logs", async () => {
    setModelFetchForTests(mockFetch);
    scenario = {
      kind: "error",
      status: 400,
      body: "Bad request",
      code: "Bad Code / with spaces",
      param: "bad param / secret",
      requestId: "bad request id",
    };
    const logged: unknown[] = [];
    const errorSpy = vi.spyOn(console, "error").mockImplementation((...args: unknown[]) => {
      logged.push(...args);
    });
    try {
      const s = await setupCustom("unsafe-log-fields");
      expect((await send(s, "Hello")).accepted).toBe(true);
      await waitUntil(async () =>
        (await events(s)).some((event) => event.type === "run.finished" && event.status === "failed"),
      );
      const parsed = logged.find(
        (entry): entry is Record<string, unknown> =>
          typeof entry === "object" &&
          entry !== null &&
          (entry as Record<string, unknown>).event === "provider_error",
      );
      expect(parsed).toBeDefined();
      if (!parsed) return;
      expect(parsed.code).toBeNull();
      expect(parsed.param).toBeNull();
      expect(parsed.requestId).toBeNull();
      expect(JSON.stringify(parsed)).not.toContain("bad param / secret");
    } finally {
      errorSpy.mockRestore();
    }
  });

  it("preserves contentType and cfMitigated into BotDO outcome text for an edge-blocked 403", async () => {
    const edgeFetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const request = new Request(input, init);
      const url = new URL(request.url);
      if (request.method === "GET" && url.pathname.endsWith("/models")) {
        return Response.json({ data: [{ id: "conn-model" }] });
      }
      return new Response("<html>Just a moment...</html>", {
        status: 403,
        headers: {
          "content-type": "text/html; charset=utf-8",
          "cf-mitigated": "challenge",
          "cf-ray": "edge_403-KIX",
        },
      });
    }) as typeof fetch;
    setModelFetchForTests(edgeFetch);
    const logged: unknown[] = [];
    const errorSpy = vi.spyOn(console, "error").mockImplementation((...args: unknown[]) => {
      logged.push(...args);
    });
    try {
      const s = await setupCustom("edge-403");
      expect((await send(s, "Hello")).accepted).toBe(true);
      await waitUntil(async () =>
        (await events(s)).some((event) => event.type === "run.finished" && event.status === "failed"),
      );
      const history = await s.stub.getHistory(s.botId, await s.hub.getSession(s.sessionId));
      const outcome = history.messages[0]?.outcome?.text ?? "";
      expect(outcome).toBe("The custom endpoint blocked this request temporarily. Try again.");
      expect(outcome).not.toMatch(/reconnect|key/i);
      const parsed = logged.find(
        (entry): entry is Record<string, unknown> =>
          typeof entry === "object" &&
          entry !== null &&
          (entry as Record<string, unknown>).event === "provider_error",
      );
      expect(parsed).toMatchObject({
        status: 403,
        reason: "auth",
        requestId: "edge_403-KIX",
        contentType: "html",
        cfMitigated: "challenge",
      });
    } finally {
      errorSpy.mockRestore();
    }
  });

  it("restores the spec preview from history while the block is still streaming", async () => {
    const { fetchImpl, gates } = gatedFetch([{ chunks: [PARTIAL_SPEC, "``"] }]);
    setModelFetchForTests(fetchImpl);
    const s = await setupCustom("spec-reload");
    expect((await send(s, "Draw a card")).accepted).toBe(true);
    await waitUntil(async () => foldSpec(await events(s))?.text === PARTIAL_LINES);
    const history = await s.stub.getHistory(s.botId, await s.hub.getSession(s.sessionId));
    expect(history.activeRun?.streamText).toBe("Intro.");
    expect(history.activeRun?.streamSpec).toEqual({ text: PARTIAL_LINES, done: false });
    gates[0]!();
    await waitUntil(async () => (await events(s)).some((event) => event.type === "run.finished"));
  });

  it("discards the failed attempt's spec preview on retry", async () => {
    const secondLine = '{"op":"add","path":"/root","value":"second"}\n';
    const second = `\u001e0\n${secondLine}`;
    const { fetchImpl, gates } = gatedFetch([
      { chunks: [PARTIAL_SPEC], finish: "overloaded_error" },
      { chunks: [`\`\`\`spec\n${secondLine}`] },
    ]);
    setModelFetchForTests(fetchImpl);
    const s = await setupCustom("spec-retry");
    const stream = await watchStream(s);
    expect((await send(s, "Draw a card")).accepted).toBe(true);
    await waitUntil(async () => foldSpec(stream.streamed)?.text === PARTIAL_LINES);
    gates[0]!();
    await waitUntil(async () => foldSpec(stream.streamed)?.text === second);
    expect(
      stream.streamed.some((event) => event.type === "run.spec" && event.replace && !event.text),
    ).toBe(true);
    const history = await s.stub.getHistory(s.botId, await s.hub.getSession(s.sessionId));
    expect(history.activeRun?.streamSpec).toEqual({ text: second, done: false });
    gates[1]!();
    await waitUntil(async () => stream.streamed.some((event) => event.type === "run.finished"));
    stream.close();
  });

  it("drops the spec preview when stopped mid-fence", async () => {
    const { fetchImpl, gates } = gatedFetch([{ chunks: [PARTIAL_SPEC] }]);
    setModelFetchForTests(fetchImpl);
    const s = await setupCustom("spec-stop");
    expect((await send(s, "Draw a card")).accepted).toBe(true);
    await waitUntil(async () => foldSpec(await events(s))?.text === PARTIAL_LINES);
    await s.stub.stop(s.botId, s.sessionId);
    gates[0]!();
    await waitUntil(async () =>
      (await events(s)).some((event) => event.type === "run.finished" && event.status === "stopped"),
    );
    expect(
      (await events(s)).some((event) => event.type === "run.spec" || event.type === "run.delta"),
    ).toBe(false);
    const history = await s.stub.getHistory(s.botId, await s.hub.getSession(s.sessionId));
    expect(history.activeRun).toBeNull();
    expect(history.messages.filter((message) => message.role === "assistant")).toHaveLength(0);
  });

  it("shows a fallback when a spec-only reply fails to render", async () => {
    setModelFetchForTests(mockFetch);
    scenario = {
      kind: "text",
      chunks: ["```spec\nnot-json\n```"],
    };
    const s = await setupCustom("invalid-spec-only");
    expect((await send(s, "Show it with json render")).accepted).toBe(true);
    await waitUntil(async () =>
      (await events(s)).some((event) => event.type === "run.finished" && event.status === "done"),
    );
    const history = await s.stub.getHistory(s.botId, await s.hub.getSession(s.sessionId));
    const reply = history.messages.at(-1);
    expect(reply?.text).toContain("Couldn't draw this card.");
    expect(reply?.blocks).toMatchObject([{ type: "broken", raw: "not-json" }]);
  });

  it("shows a fallback for an unclosed spec-only reply", async () => {
    setModelFetchForTests(mockFetch);
    scenario = {
      kind: "text",
      chunks: ["```spec\n{\"op\":\"add\",\"path\":\"/root\",\"value\":\"card\"}"],
    };
    const s = await setupCustom("unclosed-spec-only");
    expect((await send(s, "Show it with json render")).accepted).toBe(true);
    await waitUntil(async () =>
      (await events(s)).some((event) => event.type === "run.finished" && event.status === "done"),
    );
    const history = await s.stub.getHistory(s.botId, await s.hub.getSession(s.sessionId));
    const reply = history.messages.at(-1);
    expect(reply?.text).toContain("Couldn't draw this card.");
    expect(reply?.blocks).toMatchObject([
      { type: "broken", raw: expect.stringContaining('"path":"/root"') },
    ]);
  });

});
