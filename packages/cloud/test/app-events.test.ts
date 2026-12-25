import { env, evictDurableObject, runInDurableObject } from "cloudflare:test";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type {
  ApiAppEvent,
  ApiBot,
  ApiEvent,
  ApiHistory,
  ApiRun,
  ApiSendResult,
  ApiSession,
} from "@tinybots/protocol";
import type { Env } from "../src/env";
import type { BotDO } from "../src/bot-do";
import worker from "../src/index";
import { sha256Hex } from "../src/auth/crypto";

interface BotRpc {
  configureTestModel(input?: unknown): Promise<void>;
  scriptTurns(turns: readonly unknown[]): Promise<void>;
  ensureSession(botId: string, sessionId: string, title: string): Promise<void>;
  setHoldTool(runId: string | null, hold: boolean): Promise<void>;
  releaseHeldTool(runId: string): Promise<void>;
  setAppWatchDelayForTests(ms: number | null): void;
  setAppWatch(enabled: boolean): Promise<void>;
  failAppWatchForTests(fail: boolean): void;
  failAppWatchTimesForTests(count: number): void;
  failHubPublishForTests(count: number): void;
  setHubRetryDelayForTests(ms: number | null): void;
  sendMessage(input: {
    botId: string;
    sessionId: string;
    sessionTitle: string;
    text: string;
  }): Promise<ApiSendResult>;
  listEvents(botId: string, after?: number): Promise<ApiEvent[]>;
  getHistory(botId: string, session: unknown): Promise<ApiHistory>;
  getDebugState(botId: string): Promise<{ parkedTools: unknown[] }>;
  getActiveRuns(botId: string): Promise<ApiRun[]>;
  stop(botId: string, sessionId: string): Promise<unknown>;
}

const PUBLIC_HOST = "hub.example.test";
const ctx = {
  waitUntil() {},
  passThroughOnException() {},
} as unknown as ExecutionContext;

function makeEnv(bootstrapCodeHash = "unset"): Env {
  return {
    HUB: env.HUB,
    BOT: env.BOT,
    ASSETS: env.ASSETS,
    AI: env.AI,
    PUBLIC_HOST,
    SESSION_SIGNING_KEY: ["test", "session", "signing", "key"].join("-"),
    CONNECTOR_MASTER_KEY: ["test", "connector", "master", "key"].join("-"),
    CUSTOM_API_KEY: ["test", "custom", "api", "key"].join("-"),
    BOOTSTRAP_CODE_HASH: bootstrapCodeHash,
  };
}

const testEnv = makeEnv();

function hubStub() {
  return env.HUB.get(env.HUB.idFromName("hub"));
}

function botRpc(botId: string): BotRpc {
  return env.BOT.get(env.BOT.idFromName(botId)) as unknown as BotRpc;
}

function rawBotStub(botId: string) {
  return env.BOT.get(env.BOT.idFromName(botId));
}

async function resetHub(): Promise<void> {
  const stub = hubStub();
  await runInDurableObject(stub, (_instance, state) => {
    const sql = state.storage.sql;
    for (const table of [
      "machine_calls",
      "machine_usage_marks",
      "machine_notes",
      "machines",
      "pairing_codes",
      "tool_sets",
      "actions",
      "bots",
      "devices",
      "device_invites",
    ]) {
      sql.exec(`DELETE FROM ${table}`);
    }
    sql.exec("DELETE FROM hub_settings WHERE key = '__pairing_attempts'");
  });
}

async function waitUntil(predicate: () => Promise<boolean>, timeoutMs = 8000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await predicate()) return;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error(`condition not met within ${timeoutMs}ms`);
}

async function call(req: Request, testEnvironment = testEnv): Promise<Response> {
  return await worker.fetch!(
    req as unknown as Parameters<NonNullable<typeof worker.fetch>>[0],
    testEnvironment,
    ctx,
  );
}

function request(
  path: string,
  options: {
    method?: string;
    body?: unknown;
    cookie?: string;
    upgrade?: boolean;
    origin?: string;
  } = {},
): Request {
  const headers = new Headers();
  if (options.cookie) headers.set("cookie", options.cookie);
  if (options.body !== undefined) headers.set("content-type", "application/json");
  if (options.origin !== undefined) headers.set("origin", options.origin);
  else if (options.method && options.method !== "GET" && options.method !== "HEAD") {
    headers.set("origin", `https://${PUBLIC_HOST}`);
  }
  if (options.upgrade) headers.set("upgrade", "websocket");
  return new Request(`https://${PUBLIC_HOST}${path}`, {
    method: options.method ?? (options.body === undefined ? "GET" : "POST"),
    headers,
    body: options.body === undefined ? undefined : JSON.stringify(options.body),
  });
}

async function json<T>(response: Response): Promise<T> {
  return (await response.json()) as T;
}

class AppStream {
  readonly socket: WebSocket;
  readonly messages: unknown[] = [];
  closed = false;
  closeEvent: { code: number; reason: string } | null = null;
  ignore = false;
  private readonly closeWaiters: Array<() => void> = [];
  private readonly messageWaiters: Array<() => void> = [];

  constructor(socket: WebSocket) {
    this.socket = socket;
    socket.accept();
    socket.addEventListener("message", (event) => {
      if (this.ignore) return;
      try {
        this.messages.push(JSON.parse(String(event.data)));
      } catch {
        this.messages.push(String(event.data));
      }
      for (const waiter of this.messageWaiters.splice(0)) waiter();
    });
    socket.addEventListener("close", (event) => {
      this.closed = true;
      this.closeEvent = { code: event.code, reason: event.reason };
      for (const waiter of this.closeWaiters.splice(0)) waiter();
    });
  }

  send(frame: unknown): void {
    this.socket.send(JSON.stringify(frame));
  }

  async waitFor<T>(
    predicate: (messages: unknown[]) => T | null | undefined | false,
    timeoutMs = 5000,
  ): Promise<T> {
    const start = Date.now();
    for (;;) {
      const value = predicate(this.messages);
      if (value) return value as T;
      if (Date.now() - start >= timeoutMs) {
        throw new Error(
          `Timed out waiting for app stream frame. Got: ${JSON.stringify(this.messages.slice(-8))}`,
        );
      }
      await new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, 20);
        this.messageWaiters.push(() => {
          clearTimeout(timer);
          resolve();
        });
      });
    }
  }

  waitClose(timeoutMs = 3000): Promise<{ code: number; reason: string }> {
    if (this.closeEvent) return Promise.resolve(this.closeEvent);
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        reject(new Error("Timed out waiting for app stream close"));
      }, timeoutMs);
      this.closeWaiters.push(() => {
        clearTimeout(timer);
        resolve(this.closeEvent!);
      });
    });
  }

  waitReady(timeoutMs = 5000): Promise<void> {
    return this.waitFor((messages) =>
      messages.some(
        (message) =>
          typeof message === "object" &&
          message !== null &&
          (message as { type?: string }).type === "ready",
      ),
      timeoutMs,
    ).then(() => undefined);
  }

  botEvents(): ApiEvent[] {
    return this.messages.filter(
      (message): message is ApiEvent =>
        typeof message === "object" &&
        message !== null &&
        typeof (message as { seq?: unknown }).seq === "number" &&
        typeof (message as { botId?: unknown }).botId === "string",
    );
  }

  appEvents(): ApiAppEvent[] {
    return this.messages.filter(
      (message): message is ApiAppEvent =>
        typeof message === "object" &&
        message !== null &&
        typeof (message as { type?: unknown }).type === "string" &&
        !("seq" in (message as Record<string, unknown>)),
    );
  }

  machineStatuses() {
    return this.appEvents().filter(
      (event): event is Extract<ApiAppEvent, { type: "machine.status" }> =>
        event.type === "machine.status",
    );
  }

  close(): void {
    try {
      this.socket.close();
    } catch {
      // Already closed.
    }
  }
}

const openStreams: AppStream[] = [];

async function openAppStream(cursors: Record<string, number> = {}): Promise<AppStream> {
  const raw = hubStub() as unknown as { fetch(request: Request): Promise<Response> };
  const response = await raw.fetch(
    new Request("https://hub.test/api/events", {
      headers: { upgrade: "websocket", "x-tinybot-device-id": "dev_test" },
    }),
  );
  expect(response.status).toBe(101);
  const stream = new AppStream(response.webSocket!);
  openStreams.push(stream);
  stream.send({ type: "sync", cursors });
  return stream;
}

async function openAppStreamViaWorker(cookie: string, cursors: Record<string, number> = {}) {
  const response = await call(request("/api/events", { cookie, upgrade: true }));
  expect(response.status).toBe(101);
  const stream = new AppStream(response.webSocket!);
  openStreams.push(stream);
  stream.send({ type: "sync", cursors });
  return stream;
}

interface Setup {
  botId: string;
  sessionId: string;
  sessionTitle: string;
  stub: BotRpc;
}

let botCounter = 0;

async function setupBot(name: string, text = "Hello from the fake model."): Promise<Setup> {
  const botId = `bot_${name}_${++botCounter}_${crypto.randomUUID().slice(0, 8)}`;
  const sessionId = `sess_${name}_${botCounter}`;
  const hub = hubStub();
  await hub.upsertModelConnection({
    id: "ai_gateway",
    kind: "ai_gateway",
    label: "Cloudflare AI Gateway",
    configJson: JSON.stringify({ gatewayId: "test-gateway", modelId: "fake-model" }),
    status: "ready",
  });
  await hub.createBot({
    id: botId,
    name,
    modelConnectionId: "ai_gateway",
    modelId: "fake-model",
  });
  await hub.createSession({ id: sessionId, botId, title: `${name} chat` });
  const stub = botRpc(botId);
  await runInDurableObject(rawBotStub(botId) as never, async (bot: BotDO) => {
    await bot.configureTestModel({ turns: [{ kind: "text", text }] });
    await bot.ensureSession(botId, sessionId, `${name} chat`);
  });
  return { botId, sessionId, sessionTitle: `${name} chat`, stub };
}

async function scriptBot(setup: Setup, turns: readonly unknown[]): Promise<void> {
  await runInDurableObject(rawBotStub(setup.botId) as never, async (bot: BotDO) => {
    await bot.scriptTurns(turns as never);
  });
}

async function send(setup: Setup, text: string, sessionId = setup.sessionId) {
  return setup.stub.sendMessage({
    botId: setup.botId,
    sessionId,
    sessionTitle: setup.sessionTitle,
    text,
  });
}

async function waitForFinished(setup: Setup, runId?: string): Promise<ApiEvent> {
  await waitUntil(async () =>
    (await setup.stub.listEvents(setup.botId, 0)).some(
      (event) =>
        event.type === "run.finished" &&
        event.status === "done" &&
        (runId === undefined || event.runId === runId),
    ),
  );
  const events = await setup.stub.listEvents(setup.botId, 0);
  return events.find(
    (event): event is Extract<ApiEvent, { type: "run.finished" }> =>
      event.type === "run.finished" && event.status === "done",
  )!;
}

function cursorsFrom(events: readonly ApiEvent[]): Record<string, number> {
  const cursors: Record<string, number> = {};
  for (const event of events) {
    cursors[event.botId] = Math.max(cursors[event.botId] ?? 0, event.seq);
  }
  return cursors;
}

function assertOrderedPerBot(events: readonly ApiEvent[]): void {
  const lastByBot = new Map<string, number>();
  for (const event of events) {
    const last = lastByBot.get(event.botId) ?? 0;
    expect(event.seq).toBeGreaterThan(last);
    lastByBot.set(event.botId, event.seq);
  }
}

function deltaText(events: readonly ApiEvent[], botId: string, runId: string): string {
  return events
    .filter(
      (event): event is Extract<ApiEvent, { type: "run.delta" }> =>
        event.botId === botId && event.type === "run.delta" && event.runId === runId,
    )
    .map((event) => event.text)
    .join("");
}

beforeEach(async () => {
  await resetHub();
});

afterEach(async () => {
  for (const stream of openStreams.splice(0)) stream.close();
  await new Promise((resolve) => setTimeout(resolve, 25));
  await runInDurableObject(hubStub(), (instance) => {
    const hub = instance as unknown as {
      setAppRetryDelayForTests(ms: number | null): void;
      setAppWatchRpcDelayForTests(ms: number | null): void;
    };
    hub.setAppRetryDelayForTests(null);
    hub.setAppWatchRpcDelayForTests(null);
  });
});

describe("single app event stream", () => {
  it("connects with zero bots, sends app state once, and answers the static heartbeat", async () => {
    const stream = await openAppStream();
    await stream.waitReady();
    const states = stream.appEvents().filter((event) => event.type === "app.state");
    expect(states).toHaveLength(1);
    expect(states[0]).toMatchObject({ type: "app.state", bots: [], machines: [] });
    expect(stream.botEvents()).toEqual([]);

    // The Hub's auto-response answers the static ping without app handling.
    stream.socket.send('{"t":"ping"}');
    await stream.waitFor((messages) =>
      messages.find(
        (message) =>
          typeof message === "object" &&
          message !== null &&
          (message as { t?: string }).t === "pong",
      ),
    );
  });

  it("streams several chats of many bots over one connection in per-bot order", async () => {
    const bots = await Promise.all([
      setupBot("alpha", "Alpha reply text."),
      setupBot("beta", "Beta reply text."),
      setupBot("gamma", "Gamma reply text."),
    ]);
    const stream = await openAppStream({
      [bots[0]!.botId]: 0,
      [bots[1]!.botId]: 0,
      [bots[2]!.botId]: 0,
    });
    await stream.waitReady();
    const appState = stream.appEvents().find(
      (event): event is Extract<ApiAppEvent, { type: "app.state" }> => event.type === "app.state",
    )!;
    expect(appState.bots.map((bot) => bot.id).sort()).toEqual(
      bots.map((bot) => bot.botId).sort(),
    );

    const sends = await Promise.all(bots.map((bot, index) => send(bot, `Ask ${index}`)));
    for (const result of sends) expect(result.accepted).toBe(true);
    for (const bot of bots) await waitForFinished(bot);

    await waitUntil(async () => {
      const finished = stream
        .botEvents()
        .filter(
          (event): event is Extract<ApiEvent, { type: "run.finished" }> =>
            event.type === "run.finished" && event.status === "done",
        );
      return finished.length === bots.length;
    });

    const events = stream.botEvents();
    assertOrderedPerBot(events);
    for (let index = 0; index < bots.length; index += 1) {
      const bot = bots[index]!;
      const sendResult = sends[index]!;
      expect(sendResult.accepted).toBe(true);
      if (!sendResult.accepted) continue;
      expect((await sendResult).run.id).toBeTruthy();
      expect(deltaText(events, bot.botId, sendResult.run.id)).toBe(
        `${["Alpha", "Beta", "Gamma"][index]} reply text.`,
      );
    }
  });

  it("resumes a disconnect mid-stream from each bot's cursor with exact text", async () => {
    await resetHub();
    const first = await setupBot("exact", "First reply entirely.");
    const second = await setupBot("exact-two", "Second bot reply.");
    const stream = await openAppStream({ [first.botId]: 0, [second.botId]: 0 });
    await stream.waitReady();

    const longReply = Array.from({ length: 60 }, (_, index) => `chunk${index}`).join(" ");
    await scriptBot(first, [{ kind: "text", text: longReply }]);
    const sendFirst = await send(first, "Stream this");
    expect(sendFirst.accepted).toBe(true);
    if (!sendFirst.accepted) return;

    // Disconnect as soon as the first delta frame arrives: the client has only
    // a partial streaming reply.
    await stream.waitFor((messages) =>
      messages.some(
        (message) =>
          typeof message === "object" &&
          message !== null &&
          (message as { type?: string }).type === "run.delta",
      ),
    );
    const seenBefore = stream.botEvents().slice();
    stream.ignore = true;
    stream.close();
    const cursorAfterCut = cursorsFrom(seenBefore);
    expect(seenBefore.some((event) => event.type === "run.delta")).toBe(true);

    // The reply finishes while the client is away, and another bot also emits.
    const sendSecond = await send(second, "Second while away");
    expect(sendSecond.accepted).toBe(true);
    await waitForFinished(first, sendFirst.run.id);
    await waitForFinished(second);
    await new Promise((resolve) => setTimeout(resolve, 40));

    const resumed = await openAppStream(cursorAfterCut);
    await resumed.waitReady();
    const resumedEvents = resumed.botEvents();
    await waitUntil(async () =>
      resumedEvents.some(
        (event) =>
          event.type === "run.finished" &&
          event.status === "done" &&
          event.botId === first.botId &&
          event.runId === sendFirst.run.id,
      ),
    );
    const all = [...seenBefore, ...resumedEvents];
    const uniqueSeqs = new Set(all.map((event) => `${event.botId}:${event.seq}`));
    expect(uniqueSeqs.size).toBe(all.length);
    expect(all.map((event) => event.seq).every((seq) => seq > 0)).toBe(true);
    const finished = resumedEvents.find(
      (event): event is Extract<ApiEvent, { type: "run.finished" }> =>
        event.type === "run.finished" &&
        event.botId === first.botId &&
        event.runId === sendFirst.run.id,
    )!;
    expect(finished.status).toBe("done");
    expect(finished.text).toBe(longReply);
    expect(finished.message?.text).toBe(longReply);
    const assistantMessages = all.filter(
      (event): event is Extract<ApiEvent, { type: "session.message" }> =>
        event.type === "session.message" &&
        event.botId === first.botId &&
        event.message.role === "assistant",
    );
    expect(assistantMessages).toHaveLength(1);
    expect(assistantMessages[0]!.message.text).toBe(longReply);
    const secondFinished = all.find(
      (event): event is Extract<ApiEvent, { type: "run.finished" }> =>
        event.type === "run.finished" &&
        event.botId === second.botId &&
        event.status === "done",
    );
    expect(secondFinished?.text).toBe("Second bot reply.");
    const history = await first.stub.getHistory(
      first.botId,
      (await hubStub().getSession(first.sessionId))!,
    );
    expect(history.messages.at(-1)?.text).toBe(longReply);
    expect(history.messages.map((message) => message.text)).toEqual(["Stream this", longReply]);
    expect(deltaText(seenBefore, first.botId, sendFirst.run.id).length).toBeGreaterThan(0);
    expect(longReply.startsWith(deltaText(seenBefore, first.botId, sendFirst.run.id))).toBe(true);
  });

  it("has no gap between catch-up replay and live events during a replay/live race", async () => {
    const bot = await setupBot("race", "First turn text.");
    const firstSend = await send(bot, "First");
    expect(firstSend.accepted).toBe(true);
    if (!firstSend.accepted) return;
    await waitForFinished(bot, firstSend.run.id);
    const beforeCount = (await bot.stub.listEvents(bot.botId, 0)).length;
    expect(beforeCount).toBeGreaterThan(0);

    await scriptBot(bot, [{ kind: "text", text: "Second turn during replay." }]);
    await runInDurableObject(rawBotStub(bot.botId) as never, async (instance) => {
      (instance as unknown as BotDO).setAppWatchDelayForTests(220);
    });

    // Sync starts catch-up (snapshot through beforeCount), then a live event
    // happens while the catch-up response is still in flight.
    const stream = await openAppStream({ [bot.botId]: 0 });
    await new Promise((resolve) => setTimeout(resolve, 40));
    const secondSend = await send(bot, "Second");
    expect(secondSend.accepted).toBe(true);
    if (!secondSend.accepted) return;
    await waitForFinished(bot, secondSend.run.id);
    await stream.waitReady();

    const total = (await bot.stub.listEvents(bot.botId, 0)).length;
    await waitUntil(async () => stream.botEvents().length >= total);
    const finalEvents = stream.botEvents();
    const seqs = finalEvents.map((event) => event.seq);
    expect(new Set(seqs).size).toBe(seqs.length);
    expect(seqs).toEqual([...seqs].sort((a, b) => a - b));
    const stored = await bot.stub.listEvents(bot.botId, 0);
    const finalSeqSet = new Set(seqs);
    for (const event of stored) expect(finalSeqSet.has(event.seq)).toBe(true);
    // Older work rows of a run are replaced in storage, so live has more of them.
    const others = (events: ApiEvent[]) => events.filter((event) => event.type !== "work.changed");
    expect(others(finalEvents)).toHaveLength(others(stored).length + 1); // the live run.delta is deleted at finish
    const finishedEvent = finalEvents.find(
      (event): event is Extract<ApiEvent, { type: "run.finished" }> =>
        event.type === "run.finished" &&
        event.status === "done" &&
        event.runId === secondSend.run.id,
    );
    expect(finishedEvent?.text).toBe("Second turn during replay.");
    expect(deltaText(finalEvents, bot.botId, secondSend.run.id)).toBe(
      "Second turn during replay.",
    );
    await runInDurableObject(rawBotStub(bot.botId) as never, async (instance) => {
      (instance as unknown as BotDO).setAppWatchDelayForTests(null);
    });
  });

  it("keeps streaming after a Bot DO restart and resumes across a Hub restart", async () => {
    await resetHub();
    const bot = await setupBot("restart", "Before restart.");
    const stream = await openAppStream({ [bot.botId]: 0 });
    await stream.waitReady();

    const firstSend = await send(bot, "First before restart");
    expect(firstSend.accepted).toBe(true);
    if (!firstSend.accepted) return;
    await waitForFinished(bot, firstSend.run.id);
    await waitUntil(async () =>
      stream.botEvents().some((event) => event.type === "run.finished"),
    );
    await waitUntil(async () => (await bot.stub.getActiveRuns(bot.botId)).length === 0);
    await new Promise((resolve) => setTimeout(resolve, 40));

    // Restart the Bot DO; the existing Hub stream should keep receiving its events.
    try {
      await runInDurableObject(rawBotStub(bot.botId) as never, (_instance, state) => {
        state.abort("test_bot_restart");
      });
    } catch (error) {
      expect(String(error)).toContain("test_bot_restart");
    }
    await new Promise((resolve) => setTimeout(resolve, 30));
    // A restarted DO must be addressed through a fresh stub.
    bot.stub = botRpc(bot.botId);
    await scriptBot(bot, [{ kind: "text", text: "After bot restart." }]);
    const secondSend = await send(bot, "Second after bot restart");
    expect(secondSend.accepted).toBe(true);
    if (!secondSend.accepted) return;
    await waitForFinished(bot, secondSend.run.id);
    await waitUntil(async () =>
      stream.botEvents().some(
        (event) =>
          event.type === "run.finished" &&
          event.status === "done" &&
          event.runId === secondSend.run.id,
      ),
    );

    const preHubEvents = stream.botEvents().slice();
    const cursorBeforeHub = cursorsFrom(preHubEvents);

    // Restart the Hub: its app socket drops. Events emitted while away must be
    // replayed from each bot's cursor after reconnect.
    try {
      await runInDurableObject(hubStub() as never, (_instance, state) => {
        state.abort("test_hub_restart");
      });
    } catch (error) {
      expect(String(error)).toContain("test_hub_restart");
    }
    await new Promise((resolve) => setTimeout(resolve, 40));
    await scriptBot(bot, [{ kind: "text", text: "While hub was restarting." }]);
    const thirdSend = await send(bot, "Third across hub restart");
    expect(thirdSend.accepted).toBe(true);
    if (!thirdSend.accepted) return;
    await waitForFinished(bot, thirdSend.run.id);
    await new Promise((resolve) => setTimeout(resolve, 60));

    const resumed = await openAppStream(cursorBeforeHub);
    await resumed.waitReady();
    await waitUntil(async () =>
      resumed
        .botEvents()
        .some(
          (event) =>
            event.type === "run.finished" &&
            event.status === "done" &&
            event.runId === thirdSend.run.id,
        ),
    );
    const resumedEvents = resumed.botEvents();
    const merged = [
      ...preHubEvents,
      ...resumedEvents.filter(
        (event) => !preHubEvents.some((old) => old.seq === event.seq && old.botId === event.botId),
      ),
    ].sort((a, b) => a.seq - b.seq);
    const seqs = merged.filter((event) => event.botId === bot.botId).map((event) => event.seq);
    expect(new Set(seqs).size).toBe(seqs.length);
    expect(seqs).toEqual([...seqs].sort((a, b) => a - b));
    const thirdFinished = merged.find(
      (event): event is Extract<ApiEvent, { type: "run.finished" }> =>
        event.type === "run.finished" &&
        event.runId === thirdSend.run.id &&
        event.status === "done",
    );
    expect(thirdFinished?.text).toBe("While hub was restarting.");
    const thirdMessage = merged.find(
      (event): event is Extract<ApiEvent, { type: "session.message" }> =>
        event.type === "session.message" &&
        event.message.runId === thirdSend.run.id &&
        event.message.role === "assistant",
    );
    expect(thirdMessage?.message.text).toBe("While hub was restarting.");
    const storedSeqs = new Set((await bot.stub.listEvents(bot.botId, 0)).map((event) => event.seq));
    for (const seq of seqs) {
      if (seq >= 1) {
        // Every stored row for the third run reached the resumed stream.
        if (storedSeqs.has(seq)) expect(seqs).toContain(seq);
      }
    }
    for (const stored of await bot.stub.listEvents(bot.botId, 0)) {
      if (stored.seq > (cursorBeforeHub[bot.botId] ?? 0)) {
        expect(seqs).toContain(stored.seq);
      }
    }
  });

  it("adds and removes bots on the existing connection without reconnecting", async () => {
    const stream = await openAppStream();
    await stream.waitReady();
    expect(
      stream.appEvents().find((event) => event.type === "app.state"),
    ).toMatchObject({ bots: [] });

    const hub = hubStub();
    const botId = `bot_added_${crypto.randomUUID().slice(0, 8)}`;
    const sessionId = `sess_added_${crypto.randomUUID().slice(0, 8)}`;
    await hub.upsertModelConnection({
      id: "ai_gateway",
      kind: "ai_gateway",
      label: "Cloudflare AI Gateway",
      configJson: JSON.stringify({ gatewayId: "test-gateway", modelId: "fake-model" }),
      status: "ready",
    });
    await hub.createBot({
      id: botId,
      name: "Added",
      modelConnectionId: "ai_gateway",
      modelId: "fake-model",
    });
    const created = await stream.waitFor(
      (messages) =>
        messages.find(
          (message): message is Extract<ApiAppEvent, { type: "bot.created" }> =>
            typeof message === "object" &&
            message !== null &&
            (message as { type?: string }).type === "bot.created" &&
            (message as { bot?: { id?: string } }).bot?.id === botId,
        ) ?? null,
    );
    expect(created.bot.id).toBe(botId);
    await hub.createSession({ id: sessionId, botId, title: "New chat" });
    const stub = botRpc(botId);
    await runInDurableObject(rawBotStub(botId) as never, async (bot: BotDO) => {
      await bot.configureTestModel({ turns: [{ kind: "text", text: "Added bot reply." }] });
      await bot.ensureSession(botId, sessionId, "New chat");
    });
    const sent = await stub.sendMessage({
      botId,
      sessionId,
      sessionTitle: "New chat",
      text: "Hi new bot",
    });
    expect(sent.accepted).toBe(true);
    await waitUntil(async () =>
      stream
        .botEvents()
        .some(
          (event) =>
            event.botId === botId &&
            event.type === "run.finished" &&
            event.status === "done",
        ),
    );

    await hub.deleteBot(botId);
    await stream.waitFor((messages) =>
      messages.find(
        (message): message is Extract<ApiAppEvent, { type: "bot.deleted" }> =>
          typeof message === "object" &&
          message !== null &&
          (message as { type?: string }).type === "bot.deleted" &&
          (message as { botId?: string }).botId === botId,
      ) ?? null,
    );
    const counts = stream
      .appEvents()
      .filter((event) => event.type === "bot.created" || event.type === "bot.deleted");
    expect(counts).toHaveLength(2);
  });

  it("isolates a failing or slow bot from other bots and app events", async () => {
    const failing = await setupBot("failing");
    const slow = await setupBot("slow");
    const normal = await setupBot("normal", "Normal reply.");
    await runInDurableObject(rawBotStub(failing.botId) as never, async (bot) => {
      (bot as unknown as BotDO).failAppWatchTimesForTests(1);
    });
    await runInDurableObject(rawBotStub(slow.botId) as never, async (bot) => {
      (bot as unknown as BotDO).setAppWatchDelayForTests(900);
    });

    const startedAt = Date.now();
    const stream = await openAppStream({
      [failing.botId]: 0,
      [slow.botId]: 0,
      [normal.botId]: 0,
    });
    // The normal bot's live event is not blocked behind the failing/slow bots.
    const sent = await send(normal, "Normal question");
    expect(sent.accepted).toBe(true);
    if (!sent.accepted) return;
    await stream.waitFor((messages) =>
      messages.find(
        (message): message is ApiEvent =>
          typeof message === "object" &&
          message !== null &&
          (message as { type?: string }).type === "run.delta" &&
          (message as { botId?: string }).botId === normal.botId,
      ) ?? null,
    );
    expect(Date.now() - startedAt).toBeLessThan(600);

    await stream.waitReady();
    // The failing bot's catch-up rejection did not prevent the stream from
    // becoming ready or crash the connection.
    expect(
      stream.appEvents().some((event) => event.type === "app.state"),
    ).toBe(true);
    await waitForFinished(normal, sent.run.id);
    await waitUntil(async () =>
      stream
        .botEvents()
        .some(
          (event) =>
            event.type === "run.finished" &&
            event.status === "done" &&
            event.botId === normal.botId,
        ),
    );
    expect(
      stream.botEvents().some((event) => event.botId === failing.botId),
    ).toBe(false);
  });

  it("closes the app stream at once when its device is revoked", async () => {
    const code = `app-events-revoke-${crypto.randomUUID()}`;
    const envWithCode = makeEnv(await sha256Hex(code));
    const bootstrap = await call(
      request("/api/auth/bootstrap", { body: { code, label: "Phone" } }),
      envWithCode,
    );
    expect(bootstrap.status).toBe(200);
    const cookie = bootstrap.headers.get("set-cookie")!.split(";")[0]!;
    const deviceId = (await json<{ device: { id: string } }>(bootstrap)).device.id;

    const stream = await openAppStreamViaWorker(cookie);
    await stream.waitReady();

    const revoke = await call(
      request(`/api/auth/devices/${deviceId}`, { method: "DELETE", cookie }),
      envWithCode,
    );
    expect(revoke.status).toBe(200);
    const outcome = await Promise.race([
      stream.waitClose(1500),
      new Promise<never>((_, reject) =>
        setTimeout(() => reject(new Error("app stream stayed open after revocation")), 1500),
      ),
    ]);
    expect(outcome).toMatchObject({ code: 1008, reason: "device_revoked" });

    const reconnect = await call(
      request("/api/events", { cookie, upgrade: true }),
      envWithCode,
    );
    expect(reconnect.status).toBe(401);
  });

  it("keeps authentication and origin checks on /api/events", async () => {
    const unauthorized = await call(request("/api/events", { upgrade: true }));
    expect(unauthorized.status).toBe(401);
    const badOrigin = await call(
      request("/api/events", { upgrade: true, origin: "https://evil.example" }),
    );
    expect(badOrigin.status).toBe(403);
    expect(await badOrigin.text()).toContain("invalid_origin");
  });

  it("retries a failed initial catch-up while ready is sent and the bot stays silent", async () => {
    const bot = await setupBot("retry-once", "Missed reply text.");
    const sent = await send(bot, "Before stream");
    expect(sent.accepted).toBe(true);
    if (!sent.accepted) return;
    await waitForFinished(bot, sent.run.id);

    await runInDurableObject(rawBotStub(bot.botId) as never, async (instance) => {
      (instance as unknown as BotDO).failAppWatchTimesForTests(1);
    });
    const hub = hubStub() as unknown as {
      setAppRetryDelayForTests(ms: number | null): void;
    };
    await hub.setAppRetryDelayForTests(25);

    const stream = await openAppStream({ [bot.botId]: 0 });
    await stream.waitReady();
    // No further bot event arrives; the scheduled retry must deliver the
    // events missed by the failed initial catch-up.
    await waitUntil(async () =>
      stream
        .botEvents()
        .some(
          (event) =>
            event.type === "run.finished" &&
            event.status === "done" &&
            event.runId === sent.run.id,
        ),
    );
    const events = stream.botEvents().filter((event) => event.botId === bot.botId);
    expect(events.map((event) => event.seq)).toEqual(
      [...events.map((event) => event.seq)].sort((a, b) => a - b),
    );
    expect(new Set(events.map((event) => event.seq)).size).toBe(events.length);
    const finished = events.find(
      (event): event is Extract<ApiEvent, { type: "run.finished" }> =>
        event.type === "run.finished" && event.runId === sent.run.id,
    )!;
    expect(finished.text).toBe("Missed reply text.");
    const assistant = events.find(
      (event): event is Extract<ApiEvent, { type: "session.message" }> =>
        event.type === "session.message" && event.message.role === "assistant",
    );
    expect(assistant?.message.text).toBe("Missed reply text.");
  });

  it("recovers a gap that arrives inside the old throttle window with no further event", async () => {
    const bot = await setupBot("gap-throttle", "First reply.");
    const first = await send(bot, "First");
    expect(first.accepted).toBe(true);
    if (!first.accepted) return;
    await waitForFinished(bot, first.run.id);

    const stream = await openAppStream({ [bot.botId]: 0 });
    await stream.waitReady();
    await waitUntil(async () =>
      stream.botEvents().some((event) => event.type === "run.finished"),
    );

    // Persist a second reply without pushing it, then deliver only its last
    // event so the Hub sees a gap within 1 s of the initial catch-up. No
    // further event is emitted after this push.
    await runInDurableObject(rawBotStub(bot.botId) as never, async (instance) => {
      await (instance as unknown as BotDO).setAppWatch(false);
    });
    await scriptBot(bot, [{ kind: "text", text: "Gap reply text." }]);
    const second = await send(bot, "Second");
    expect(second.accepted).toBe(true);
    if (!second.accepted) return;
    await waitForFinished(bot, second.run.id);
    const stored = await bot.stub.listEvents(bot.botId, 0);
    const last = stored.at(-1)!;
    expect(last.type).toBe("work.changed");

    const hub = hubStub() as unknown as {
      publishBotEvents(input: { botId: string; events: ApiEvent[] }): Promise<void>;
    };
    await hub.publishBotEvents({ botId: bot.botId, events: [last] });

    await waitUntil(async () =>
      stream.botEvents().some(
        (event) =>
          event.type === "run.finished" &&
          event.status === "done" &&
          event.runId === second.run.id,
      ),
    );
    const events = stream.botEvents().filter((event) => event.botId === bot.botId);
    const seqs = events.map((event) => event.seq);
    expect(new Set(seqs).size).toBe(seqs.length);
    expect(seqs).toEqual([...seqs].sort((a, b) => a - b));
    const finishes = events.filter(
      (event): event is Extract<ApiEvent, { type: "run.finished" }> =>
        event.type === "run.finished" && event.runId === second.run.id,
    );
    expect(finishes).toHaveLength(1);
    expect(finishes[0]!.text).toBe("Gap reply text.");
    const assistant = events.find(
      (event): event is Extract<ApiEvent, { type: "session.message" }> =>
        event.type === "session.message" &&
        event.message.role === "assistant" &&
        event.message.text === "Gap reply text.",
    );
    expect(assistant).toBeTruthy();
  });

  async function restartBot(bot: Setup): Promise<void> {
    try {
      await runInDurableObject(rawBotStub(bot.botId) as never, (_instance, state) => {
        state.abort("test_bot_restart");
      });
    } catch (error) {
      expect(String(error)).toContain("test_bot_restart");
    }
    await new Promise((resolve) => setTimeout(resolve, 30));
    bot.stub = botRpc(bot.botId);
  }

  async function assertRestartOutboxCase(adopted: boolean): Promise<void> {
    const bot = await setupBot(adopted ? "outbox-adopted" : "outbox-normal", "First unforwarded.");
    await runInDurableObject(rawBotStub(bot.botId) as never, async (instance) => {
      const instanceBot = instance as unknown as BotDO;
      instanceBot.setHubRetryDelayForTests(20);
      instanceBot.failHubPublishForTests(1000);
    });
    const stream = await openAppStream({ [bot.botId]: 0 });
    await stream.waitReady();
    if (adopted) {
      await runInDurableObject(hubStub() as never, (instance) => {
        (instance as unknown as { appStates: Map<string, unknown> }).appStates.clear();
      });
    }

    const first = await send(bot, "First before restart");
    expect(first.accepted).toBe(true);
    if (!first.accepted) return;
    await waitForFinished(bot, first.run.id);

    await restartBot(bot);
    await runInDurableObject(rawBotStub(bot.botId) as never, async (instance) => {
      const instanceBot = instance as unknown as BotDO;
      instanceBot.failHubPublishForTests(0);
      instanceBot.setHubRetryDelayForTests(20);
    });
    await scriptBot(bot, [{ kind: "text", text: "Second after restart." }]);
    const second = await send(bot, "Second after restart");
    expect(second.accepted).toBe(true);
    if (!second.accepted) return;
    await waitForFinished(bot, second.run.id);

    await waitUntil(async () =>
      stream.botEvents().some(
        (event) =>
          event.type === "run.finished" &&
          event.status === "done" &&
          event.runId === second.run.id,
      ),
    );
    const events = stream.botEvents().filter((event) => event.botId === bot.botId);
    const seqs = events.map((event) => event.seq);
    expect(new Set(seqs).size).toBe(seqs.length);
    expect(seqs).toEqual([...seqs].sort((a, b) => a - b));
    const assistantTexts = events
      .filter(
        (event): event is Extract<ApiEvent, { type: "session.message" }> =>
          event.type === "session.message" && event.message.role === "assistant",
      )
      .map((event) => event.message.text);
    expect(assistantTexts).toEqual(["First unforwarded.", "Second after restart."]);
    const finishes = events.filter(
      (event): event is Extract<ApiEvent, { type: "run.finished" }> =>
        event.type === "run.finished" && event.status === "done",
    );
    expect(finishes.map((event) => event.text)).toEqual([
      "First unforwarded.",
      "Second after restart.",
    ]);
  }

  it("recovers unforwarded rows across a Bot restart before a new event (normal socket)", async () => {
    await assertRestartOutboxCase(false);
  });

  it("recovers unforwarded rows across a Bot restart on a post-hibernation adopted socket", async () => {
    await assertRestartOutboxCase(true);
  });

  it("retries an outbox that gave up without needing a new event", async () => {
    const bot = await setupBot("outbox-giveup", "Recovered after give-up.");
    const stream = await openAppStream({ [bot.botId]: 0 });
    await stream.waitReady();
    await runInDurableObject(rawBotStub(bot.botId) as never, async (instance) => {
      const instanceBot = instance as unknown as BotDO;
      instanceBot.setHubRetryDelayForTests(1);
      // Six failures exhaust one flush's in-loop retries; the scheduled
      // outbox retry must succeed with no further bot event.
      instanceBot.failHubPublishForTests(6);
    });

    const sent = await send(bot, "Trigger give-up");
    expect(sent.accepted).toBe(true);
    if (!sent.accepted) return;
    await waitUntil(
      async () =>
        stream.botEvents().some(
          (event) =>
            event.type === "run.finished" &&
            event.status === "done" &&
            event.runId === sent.run.id,
        ),
      3000,
    );
    const events = stream.botEvents().filter((event) => event.botId === bot.botId);
    const seqs = events.map((event) => event.seq);
    expect(new Set(seqs).size).toBe(seqs.length);
    expect(seqs).toEqual([...seqs].sort((a, b) => a - b));
    const finished = events.find(
      (event): event is Extract<ApiEvent, { type: "run.finished" }> =>
        event.type === "run.finished" && event.runId === sent.run.id,
    )!;
    expect(finished.text).toBe("Recovered after give-up.");
    const assistant = events.filter(
      (event): event is Extract<ApiEvent, { type: "session.message" }> =>
        event.type === "session.message" && event.message.role === "assistant",
    );
    expect(assistant.map((event) => event.message.text)).toEqual(["Recovered after give-up."]);
  });

  it("re-enables forwarding when a sync races a no-listener disable", async () => {
    const bot = await setupBot("watch-race", "Race reply.");
    const before = await openAppStream({ [bot.botId]: 0 });
    await before.waitReady();
    before.socket.close();
    await new Promise((resolve) => setTimeout(resolve, 40));

    const hub = hubStub() as unknown as {
      setAppWatchRpcDelayForTests(ms: number | null): void;
      publishBotEvents(input: { botId: string; events: ApiEvent[] }): Promise<void>;
    };
    await hub.setAppWatchRpcDelayForTests(30);
    // No listeners now: this starts the delayed disable reconcile.
    await hub.publishBotEvents({
      botId: bot.botId,
      events: [
        {
          seq: 0,
          botId: bot.botId,
          at: Date.now(),
          type: "run.delta",
          sessionId: bot.sessionId,
          runId: "ignored",
          text: "",
        } as ApiEvent,
      ],
    });
    // Sync a new socket while that disable RPC is in flight.
    const stream = await openAppStream({ [bot.botId]: 0 });
    await stream.waitReady();
    await new Promise((resolve) => setTimeout(resolve, 160));

    const sent = await send(bot, "After race");
    expect(sent.accepted).toBe(true);
    if (!sent.accepted) return;
    await waitUntil(async () =>
      stream.botEvents().some(
        (event) =>
          event.type === "run.finished" &&
          event.status === "done" &&
          event.runId === sent.run.id,
      ),
    );
    const finished = stream
      .botEvents()
      .find(
        (event): event is Extract<ApiEvent, { type: "run.finished" }> =>
          event.type === "run.finished" && event.runId === sent.run.id,
      );
    expect(finished?.text).toBe("Race reply.");
  });

  it("closes an unsynced app socket when the Hub wakes from hibernation", async () => {
    const raw = hubStub() as unknown as { fetch(request: Request): Promise<Response> };
    const response = await raw.fetch(
      new Request("https://hub.test/api/events", {
        headers: { upgrade: "websocket", "x-tinybot-device-id": "dev_wake" },
      }),
    );
    expect(response.status).toBe(101);
    const socket = response.webSocket!;
    socket.accept();
    const closed = new Promise<{ code: number; reason: string }>((resolve) => {
      socket.addEventListener("close", (event) => {
        resolve({ code: event.code, reason: event.reason });
      });
    });
    await evictDurableObject(hubStub() as never);
    // Waking the Hub (any request) must close the socket whose sync state was
    // lost; the client then reconnects and syncs again.
    await hubStub().listBots();
    const outcome = await Promise.race([
      closed,
      new Promise<never>((_, reject) =>
        setTimeout(() => reject(new Error("unsynced app socket stayed open")), 1500),
      ),
    ]);
    expect(outcome).toMatchObject({ code: 1012, reason: "sync_lost" });
  });

  it("keeps the deprecated per-bot endpoint working alongside the app stream", async () => {
    const code = `app-events-legacy-${crypto.randomUUID()}`;
    const envWithCode = makeEnv(await sha256Hex(code));
    const bootstrap = await call(
      request("/api/auth/bootstrap", { body: { code, label: "Old tab" } }),
      envWithCode,
    );
    const cookie = bootstrap.headers.get("set-cookie")!.split(";")[0]!;
    const created = await call(
      request("/api/bots", {
        method: "POST",
        cookie,
        body: {
          name: "Legacy Bot",
          modelConnectionId: "ai_gateway",
          modelId: "fake-model",
        },
      }),
      envWithCode,
    );
    expect(created.status).toBe(201);
    const bot = (await json<{ bot: ApiBot }>(created)).bot;
    const gateway = await call(
      request("/api/model/connections/ai_gateway", {
        method: "PUT",
        cookie,
        body: { gatewayId: "test-gateway", modelId: "fake-model" },
      }),
      envWithCode,
    );
    expect(gateway.status).toBe(200);
    const sessionRes = await call(
      request(`/api/bots/${bot.id}/sessions`, {
        method: "POST",
        cookie,
        body: { title: "Old chat" },
      }),
      envWithCode,
    );
    const session = (await json<{ session: ApiSession }>(sessionRes)).session;
    await runInDurableObject(rawBotStub(bot.id) as never, async (instance) => {
      await (instance as BotDO).configureTestModel({
        turns: [{ kind: "text", text: "Legacy reply." }],
      });
    });

    const legacyResponse = await call(
      request(`/api/bots/${bot.id}/events?after=0`, { cookie, upgrade: true }),
      envWithCode,
    );
    expect(legacyResponse.status).toBe(101);
    const legacy = new AppStream(legacyResponse.webSocket!);
    openStreams.push(legacy);
    const appStream = await openAppStreamViaWorker(cookie, { [bot.id]: 0 });
    await appStream.waitReady();

    const sent = await call(
      request(`/api/bots/${bot.id}/sessions/${session.id}/messages`, {
        method: "POST",
        cookie,
        body: { text: "Hello legacy", clientId: "legacy-1" },
      }),
      envWithCode,
    );
    expect(sent.status).toBe(202);
    await waitUntil(async () =>
      legacy
        .botEvents()
        .some((event) => event.type === "run.finished" && event.status === "done"),
    );
    await waitUntil(async () =>
      appStream
        .botEvents()
        .some((event) => event.type === "run.finished" && event.status === "done"),
    );
    expect(deltaText(legacy.botEvents(), bot.id, legacy.botEvents().find((event) => event.type === "run.started")!.run.id)).toBe(
      "Legacy reply.",
    );
  });
});
