import { afterEach, describe, expect, it } from "vitest";
import { env, evictDurableObject, runInDurableObject } from "cloudflare:test";
import type { ApiEvent, ApiUsageSummary } from "@tinybots/protocol";
import type { BotDO } from "../src/bot-do";
import { setModelFetchForTests } from "../src/models/connections";
import { expectHubError, hubStub } from "./helpers";

interface BotRpc {
  ensureSession(botId: string, sessionId: string, title: string): Promise<void>;
  sendMessage(input: {
    botId: string;
    sessionId: string;
    sessionTitle: string;
    text: string;
    clientId?: string;
    timeZone?: string;
  }): Promise<any>;
  listEvents(botId: string, after?: number): Promise<ApiEvent[]>;
  getDebugState(botId: string): Promise<{ parkedTools: unknown[]; activeRun: unknown }>;
  setHoldTool(runId: string | null, hold: boolean): Promise<void>;
  stop(botId: string, sessionId: string): Promise<unknown>;
  failNextUsageSaves(count: number): Promise<void>;
}

const encoder = new TextEncoder();

type Scenario =
  | {
      kind: "text";
      chunks?: string[];
      promptTokens?: number;
      completionTokens?: number;
      cachedTokens?: number;
      cost?: number;
    }
  | {
      kind: "tool";
      promptTokens?: number;
      completionTokens?: number;
      cachedTokens?: number;
      cost?: number;
    }
  | { kind: "error"; status: number };

let scenario: Scenario = { kind: "text", chunks: ["Hello."] };

function usageFields() {
  if (scenario.kind === "error") return {};
  return {
    prompt_tokens: scenario.promptTokens ?? 120,
    completion_tokens: scenario.completionTokens ?? 30,
    prompt_tokens_details: { cached_tokens: scenario.cachedTokens ?? 20 },
    ...(scenario.cost !== undefined ? { cost: scenario.cost, is_byok: false } : {}),
  };
}

function sseChunk(payload: Record<string, unknown>): string {
  return `data: ${JSON.stringify({
    id: "chatcmpl-usage",
    object: "chat.completion.chunk",
    created: 1,
    model: "test-model",
    choices: [],
    ...payload,
  })}\n\n`;
}

const mockFetch = (async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
  const request = input instanceof Request ? input.clone() : new Request(input, init);
  const url = new URL(request.url);
  if (request.method === "GET" && url.pathname.endsWith("/models")) {
    return Response.json({ data: [{ id: "test-model" }] });
  }
  if (scenario.kind === "error") {
    return Response.json({ error: { message: "unauthorized" } }, { status: scenario.status });
  }
  const usage = usageFields();
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(
        encoder.encode(
          sseChunk({
            choices: [{ index: 0, delta: { role: "assistant" } }],
          }),
        ),
      );
      if (scenario.kind === "text") {
        for (const chunk of scenario.chunks ?? ["Model reply."]) {
          controller.enqueue(
            encoder.encode(
              sseChunk({ choices: [{ index: 0, delta: { content: chunk } }] }),
            ),
          );
        }
        controller.enqueue(
          encoder.encode(
            sseChunk({
              choices: [{ index: 0, delta: {}, finish_reason: "stop" }],
              usage,
            }),
          ),
        );
      } else {
        controller.enqueue(
          encoder.encode(
            sseChunk({
              choices: [
                {
                  index: 0,
                  delta: {
                    tool_calls: [
                      {
                        index: 0,
                        id: "call_usage_time",
                        type: "function",
                        function: { name: "current_time", arguments: "{}" },
                      },
                    ],
                  },
                },
              ],
            }),
          ),
        );
        controller.enqueue(
          encoder.encode(
            sseChunk({
              choices: [{ index: 0, delta: {}, finish_reason: "tool_calls" }],
              usage,
            }),
          ),
        );
      }
      controller.enqueue(encoder.encode("data: [DONE]\n\n"));
      controller.close();
    },
  });
  return new Response(stream, {
    status: 200,
    headers: { "content-type": "text/event-stream" },
  });
}) as typeof fetch;

async function waitUntil(predicate: () => Promise<boolean>, timeoutMs = 10_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await predicate()) return;
    await new Promise((resolve) => setTimeout(resolve, 15));
  }
  throw new Error(`condition not met within ${timeoutMs}ms`);
}

async function setupCustomBot(botId: string, sessionId: string) {
  const hub = hubStub("hub");
  await hub.upsertModelConnection({
    id: "custom_openai",
    kind: "custom_openai",
    label: "Custom OpenAI-compatible API",
    configJson: JSON.stringify({
      baseUrl: "https://openrouter.ai/api/v1",
      modelId: "test-model",
    }),
    status: "key_stored",
  });
  await hub.createBot({
    id: botId,
    name: "Usage Bot",
    modelConnectionId: "custom_openai",
    modelId: "test-model",
  });
  await hub.createSession({ id: sessionId, botId, title: "Chat" });
  const raw = env.BOT.get(env.BOT.idFromName(botId));
  const stub = raw as unknown as BotRpc;
  await runInDurableObject(raw as never, async (bot: BotDO) => {
    await bot.ensureSession(botId, sessionId, "Chat");
  });
  return { hub, raw, stub };
}

afterEach(() => {
  setModelFetchForTests(undefined);
  scenario = { kind: "text", chunks: ["Hello."] };
});

describe("usage recording per run", () => {
  it("records tokens and reported cost once for a finished run, including after a restart", async () => {
    setModelFetchForTests(mockFetch);
    scenario = { kind: "text", chunks: ["Finished reply."], promptTokens: 120, completionTokens: 30, cachedTokens: 20, cost: 0.00042 };
    const setup = await setupCustomBot("bot_usage_finished", "sess_usage_finished");
    const sent = await setup.stub.sendMessage({
      botId: "bot_usage_finished",
      sessionId: "sess_usage_finished",
      sessionTitle: "Chat",
      text: "Finish this",
    });
    expect(sent.accepted).toBe(true);
    const runId = sent.run.id as string;
    await waitUntil(async () =>
      (await setup.stub.listEvents("bot_usage_finished", 0)).some(
        (event) => event.type === "run.finished" && event.status === "done",
      ),
    );
    await waitUntil(async () => (await setup.hub.listUsage({ botId: "bot_usage_finished" })).length === 1);
    let usage = await setup.hub.listUsage({ botId: "bot_usage_finished" });
    expect(usage).toHaveLength(1);
    expect(usage[0]).toMatchObject({
      runId,
      origin: "chat",
      inputTokens: 100,
      outputTokens: 30,
      cachedTokens: 20,
      connectionKind: "custom_openai",
      modelId: "test-model",
    });
    expect(usage[0]!.reportedCostUsd).toBeCloseTo(0.00042, 10);
    expect(usage[0]!.estimatedCostUsd).toBeCloseTo(0.00042, 10);

    // Simulate a crash after the run became terminal but before usage was recorded.
    await evictDurableObject(setup.raw as never);
    await runInDurableObject(setup.hub as never, (_instance, state) => {
      state.storage.sql.exec("DELETE FROM usage_records WHERE run_id = ?", runId);
    });
    await runInDurableObject(setup.raw as never, (_instance, state) => {
      state.storage.sql.exec("UPDATE bot_runs SET usage_recorded = 0 WHERE id = ?", runId);
    });
    await evictDurableObject(setup.raw as never);
    await runInDurableObject(setup.raw as never, async () => undefined);
    await waitUntil(async () => (await setup.hub.listUsage({ botId: "bot_usage_finished" })).length === 1);
    usage = await setup.hub.listUsage({ botId: "bot_usage_finished" });
    expect(usage).toHaveLength(1);
    expect(usage[0]!.runId).toBe(runId);
    expect(usage[0]!.inputTokens).toBe(100);
    expect(usage[0]!.outputTokens).toBe(30);
    expect(usage[0]!.reportedCostUsd).toBeCloseTo(0.00042, 10);

    // A clean restart does not create a second row.
    await evictDurableObject(setup.raw as never);
    await runInDurableObject(setup.raw as never, async () => undefined);
    await new Promise((resolve) => setTimeout(resolve, 60));
    expect(await setup.hub.listUsage({ botId: "bot_usage_finished" })).toHaveLength(1);
  });

  it("does not let two concurrent chats both pass the daily hard stop", async () => {
    const hub = hubStub("hub");
    const today = await hub.getUsageSummary({ timeZone: "UTC" });
    const limitAmount = today.today.totalTokens + 120;
    await hub.saveUsageSettings({
      timeZone: "UTC",
      dailyLimit: { kind: "tokens", amount: limitAmount },
      hardStop: true,
      prices: {},
    });
    try {
      scenario = {
        kind: "text",
        chunks: ["Concurrent reply."],
        promptTokens: 60,
        completionTokens: 0,
        cachedTokens: 0,
      };
      const setup = await setupCustomBot(
        "bot_usage_daily_race",
        "sess_usage_daily_race_a",
      );
      const secondId = "sess_usage_daily_race_b";
      await setup.hub.createSession({ id: secondId, botId: "bot_usage_daily_race", title: "Second" });
      await runInDurableObject(setup.raw as never, async (bot: BotDO) => {
        await bot.ensureSession("bot_usage_daily_race", secondId, "Second");
      });
      setModelFetchForTests((async (input: RequestInfo | URL, init?: RequestInit) => {
        await new Promise((resolve) => setTimeout(resolve, 30));
        return mockFetch(input, init);
      }) as typeof fetch);

      // Admission reserves estimated budget: the first chat reserves the whole
      // remaining 120-token budget, so the simultaneous second chat is refused
      // before either can overshoot it.
      const [sentA, sentB] = await Promise.all([
        setup.stub.sendMessage({
          botId: "bot_usage_daily_race",
          sessionId: "sess_usage_daily_race_a",
          sessionTitle: "Chat",
          text: "Spend from A",
        }),
        setup.stub.sendMessage({
          botId: "bot_usage_daily_race",
          sessionId: secondId,
          sessionTitle: "Second",
          text: "Spend from B",
        }),
      ]);
      const accepted = [sentA, sentB].filter((result) => result.accepted);
      const refused = [sentA, sentB].filter((result) => !result.accepted);
      expect(accepted).toHaveLength(1);
      expect(refused).toHaveLength(1);
      if (!accepted[0]?.accepted || refused[0]?.accepted) return;
      expect(refused[0].blocked.reason).toBe("daily_limit");
      expect(refused[0].blocked.message).toContain("hard stop");
      const firstRunId = accepted[0].run.id as string;
      const waitFinish = (runId: string) =>
        waitUntil(async () =>
          (await setup.stub.listEvents("bot_usage_daily_race", 0)).some(
            (event) => event.type === "run.finished" && event.runId === runId,
          ),
        );
      await waitFinish(firstRunId);
      let events = await setup.stub.listEvents("bot_usage_daily_race", 0);
      expect(
        events.find(
          (event): event is Extract<ApiEvent, { type: "run.finished" }> =>
            event.type === "run.finished" && event.runId === firstRunId,
        )?.status,
      ).toBe("done");
      const reservationsAfterFirst = await runInDurableObject(
        setup.hub as never,
        async (_bot, state) =>
          state.storage.sql
            .exec<{ value_json: string }>(
              "SELECT value_json FROM hub_settings WHERE key = '__usage_reservations'",
            )
            .toArray(),
      );
      expect(reservationsAfterFirst).toEqual([]);

      // The second run starts with 60 tokens of remaining budget; its response
      // crosses the limit and the atomic ceiling check stops it, then records
      // its consumed tokens (settling the day at the limit) and releases its
      // reservation.
      const second = await setup.stub.sendMessage({
        botId: "bot_usage_daily_race",
        sessionId: secondId,
        sessionTitle: "Second",
        text: "Spend the rest",
      });
      expect(second.accepted).toBe(true);
      if (!second.accepted) return;
      await waitFinish(second.run.id as string);
      events = await setup.stub.listEvents("bot_usage_daily_race", 0);
      const secondFinish = events.find(
        (event): event is Extract<ApiEvent, { type: "run.finished" }> =>
          event.type === "run.finished" && event.runId === second.run.id,
      )!;
      expect(secondFinish.status).toBe("failed");
      expect(secondFinish.text ?? "").toContain("daily token limit");
      expect(secondFinish.text ?? "").toContain("hard stop");
      const rows = await setup.hub.listUsage({ botId: "bot_usage_daily_race" });
      expect(rows.map((row) => row.inputTokens).sort()).toEqual([60, 60]);
      const reservations = await runInDurableObject(setup.hub as never, async (_bot, state) =>
        state.storage.sql
          .exec<{ value_json: string }>(
            "SELECT value_json FROM hub_settings WHERE key = '__usage_reservations'",
          )
          .toArray(),
      );
      expect(reservations).toEqual([]);

      // Once the day is over the hard stop, a further chat is refused at admission.
      const blocked = await setup.stub.sendMessage({
        botId: "bot_usage_daily_race",
        sessionId: secondId,
        sessionTitle: "Second",
        text: "One more after the limit",
      });
      expect(blocked.accepted).toBe(false);
      if (!blocked.accepted) {
        expect(blocked.blocked.reason).toBe("daily_limit");
        expect(blocked.blocked.message).toContain("hard stop");
      }
    } finally {
      await hub.saveUsageSettings({
        timeZone: "UTC",
        dailyLimit: null,
        hardStop: false,
        prices: {},
      });
    }
  });

  it("releases admission reservations on stop and on crash recovery", async () => {
    const hub = hubStub("hub");
    const today = await hub.getUsageSummary({ timeZone: "UTC" });
    await hub.saveUsageSettings({
      timeZone: "UTC",
      dailyLimit: { kind: "tokens", amount: today.today.totalTokens + 500 },
      hardStop: true,
      prices: {},
    });
    try {
      scenario = {
        kind: "tool",
        promptTokens: 10,
        completionTokens: 0,
        cachedTokens: 0,
      };
      setModelFetchForTests(mockFetch);
      const setup = await setupCustomBot("bot_usage_release", "sess_usage_release");
      await runInDurableObject(setup.raw as never, async (bot: BotDO) => {
        await bot.setHoldTool(null, true);
      });
      const sent = await setup.stub.sendMessage({
        botId: "bot_usage_release",
        sessionId: "sess_usage_release",
        sessionTitle: "Chat",
        text: "Stop after admission",
      });
      expect(sent.accepted).toBe(true);
      if (!sent.accepted) return;
      const runId = sent.run.id as string;
      await waitUntil(async () =>
        (await setup.stub.listEvents("bot_usage_release", 0)).some(
          (event) => event.type === "approval.requested",
        ) || (await setup.stub.getDebugState("bot_usage_release")).parkedTools.length > 0,
      );
      // Let the mid-stream ceiling check run: it must keep the admission
      // estimate as the hold instead of lowering it to the tiny observed usage.
      await new Promise((resolve) => setTimeout(resolve, 250));
      const beforeStop = await runInDurableObject(setup.hub as never, async (_bot, state) =>
        state.storage.sql
          .exec<{ value_json: string }>(
            "SELECT value_json FROM hub_settings WHERE key = '__usage_reservations'",
          )
          .toArray()[0]?.value_json ?? "[]",
      );
      expect(beforeStop).toContain(runId);
      const held = JSON.parse(beforeStop) as Array<{ runId: string; tokens: number }>;
      expect(held.find((item) => item.runId === runId)?.tokens).toBe(500);
      await setup.stub.stop("bot_usage_release", "sess_usage_release");
      await waitUntil(async () =>
        (await setup.stub.listEvents("bot_usage_release", 0)).some(
          (event) => event.type === "run.finished" && event.runId === runId,
        ),
      );
      await waitUntil(async () => {
        const raw = await runInDurableObject(setup.hub as never, async (_bot, state) =>
          state.storage.sql
            .exec<{ value_json: string }>(
              "SELECT value_json FROM hub_settings WHERE key = '__usage_reservations'",
            )
            .toArray()[0]?.value_json ?? "[]",
        );
        return !raw.includes(runId);
      });

      // A crashed run's reservation is released when recovery finalizes it
      // (or when startup prunes reservations for runs no longer active).
      const crashedRunId = "run_crash_reservation";
      const reserved = await setup.hub.reserveDailyUsage({
        runId: crashedRunId,
        botId: "bot_usage_release",
        tokens: 25,
        costUsd: null,
      });
      expect(reserved.allowed).toBe(true);
      await runInDurableObject(setup.raw as never, async (_bot, state) => {
        const now = Date.now() - 1000;
        state.storage.sql.exec(
          `INSERT INTO bot_runs
             (id, bot_id, session_id, session_title, operation_id, status, paused,
              started_at, updated_at, usage_before_json, usage_per_conversation,
              connection_id, connection_kind, model_id, timezone, origin, usage_recorded)
           VALUES (?, 'bot_usage_release', 'sess_orphan_release', 'Orphan', '999998',
                   'running', 0, ?, ?, '{}', 1, 'custom_openai', 'custom_openai',
                   'test-model', 'UTC', 'chat', 0)`,
          crashedRunId,
          now,
          now,
        );
      });
      await evictDurableObject(setup.raw as never);
      await runInDurableObject(setup.raw as never, async (bot: BotDO) => {
        await bot.getDebugState("bot_usage_release");
      });
      await waitUntil(async () => {
        const raw = await runInDurableObject(setup.hub as never, async (_bot, state) =>
          state.storage.sql
            .exec<{ value_json: string }>(
              "SELECT value_json FROM hub_settings WHERE key = '__usage_reservations'",
            )
            .toArray()[0]?.value_json ?? "[]",
        );
        return !raw.includes(crashedRunId);
      });
    } finally {
      await hub.saveUsageSettings({
        timeZone: "UTC",
        dailyLimit: null,
        hardStop: false,
        prices: {},
      });
    }
  });

  it("keeps the daily hold when usage saving fails and settles it on restart", async () => {
    const hub = hubStub("hub");
    const today = await hub.getUsageSummary({ timeZone: "UTC" });
    await hub.saveUsageSettings({
      timeZone: "UTC",
      dailyLimit: { kind: "tokens", amount: today.today.totalTokens + 500 },
      hardStop: true,
      prices: {},
    });
    try {
      scenario = {
        kind: "text",
        chunks: ["Reply with failed save."],
        promptTokens: 30,
        completionTokens: 0,
        cachedTokens: 0,
      };
      setModelFetchForTests(mockFetch);
      const setup = await setupCustomBot("bot_usage_failed_hold", "sess_usage_failed_hold");
      await runInDurableObject(setup.raw as never, async (bot: BotDO) => {
        await bot.failNextUsageSaves(1);
      });
      const sent = await setup.stub.sendMessage({
        botId: "bot_usage_failed_hold",
        sessionId: "sess_usage_failed_hold",
        sessionTitle: "Chat",
        text: "Finish but fail the save",
      });
      expect(sent.accepted).toBe(true);
      if (!sent.accepted) return;
      const runId = sent.run.id as string;
      await waitUntil(async () =>
        (await setup.stub.listEvents("bot_usage_failed_hold", 0)).some(
          (event) => event.type === "run.finished" && event.runId === runId,
        ),
      );
      // The run ended, but its usage record failed: the hold must remain.
      const heldRaw = await runInDurableObject(setup.hub as never, async (_bot, state) =>
        state.storage.sql
          .exec<{ value_json: string }>(
            "SELECT value_json FROM hub_settings WHERE key = '__usage_reservations'",
          )
          .toArray()[0]?.value_json ?? "[]",
      );
      const held = JSON.parse(heldRaw) as Array<{ runId: string; tokens: number }>;
      expect(held.find((item) => item.runId === runId)?.tokens).toBe(500);
      expect(await setup.hub.listUsage({ botId: "bot_usage_failed_hold" })).toHaveLength(0);

      // Startup sweep retries the saved snapshot and only then settles the hold.
      await evictDurableObject(setup.raw as never);
      await runInDurableObject(setup.raw as never, async () => undefined);
      await waitUntil(async () =>
        (await setup.hub.listUsage({ botId: "bot_usage_failed_hold" })).length === 1,
      );
      await waitUntil(async () => {
        const raw = await runInDurableObject(setup.hub as never, async (_bot, state) =>
          state.storage.sql
            .exec<{ value_json: string }>(
              "SELECT value_json FROM hub_settings WHERE key = '__usage_reservations'",
            )
            .toArray()[0]?.value_json ?? "[]",
        );
        return !raw.includes(runId);
      });
    } finally {
      await hub.saveUsageSettings({
        timeZone: "UTC",
        dailyLimit: null,
        hardStop: false,
        prices: {},
      });
    }
  });

  it("saves each run's own usage when a Hub save fails and sends it after restart", async () => {
    setModelFetchForTests(mockFetch);
    scenario = {
      kind: "text",
      chunks: ["Run A reply."],
      promptTokens: 120,
      completionTokens: 30,
      cachedTokens: 20,
      cost: 0.00042,
    };
    const setup = await setupCustomBot("bot_usage_failed_save", "sess_usage_failed_save");
    await runInDurableObject(setup.raw as never, async (bot: BotDO) => {
      await bot.failNextUsageSaves(1);
    });
    const sentA = await setup.stub.sendMessage({
      botId: "bot_usage_failed_save",
      sessionId: "sess_usage_failed_save",
      sessionTitle: "Chat",
      text: "Run A",
    });
    expect(sentA.accepted).toBe(true);
    const runAId = sentA.run.id as string;
    await waitUntil(async () =>
      (await setup.stub.listEvents("bot_usage_failed_save", 0)).some(
        (event) => event.type === "run.finished" && event.status === "done",
      ),
    );
    // Run A's Hub save failed, but its own snapshot is stored in its Bot DO row.
    expect(await setup.hub.listUsage({ botId: "bot_usage_failed_save" })).toHaveLength(0);
    const rowA = await runInDurableObject(setup.raw as never, async (_bot, state) =>
      state.storage.sql
        .exec<{ status: string; usage_recorded: number; usage_record_json: string }>(
          "SELECT status, usage_recorded, usage_record_json FROM bot_runs WHERE id = ?",
          runAId,
        )
        .toArray()[0]!,
    );
    expect(rowA.status).toBe("done");
    expect(rowA.usage_recorded).toBe(0);
    const snapA = JSON.parse(rowA.usage_record_json) as {
      inputTokens: number;
      outputTokens: number;
      cachedTokens: number;
      reportedCostUsd: number;
      finishedAt: number;
    };
    expect(snapA).toMatchObject({ inputTokens: 100, outputTokens: 30, cachedTokens: 20 });
    expect(snapA.reportedCostUsd).toBeCloseTo(0.00042, 10);

    // Run B finishes while run A is still waiting for its Hub save.
    scenario = {
      kind: "text",
      chunks: ["Run B reply."],
      promptTokens: 60,
      completionTokens: 10,
      cachedTokens: 0,
      cost: 0.0002,
    };
    const sentB = await setup.stub.sendMessage({
      botId: "bot_usage_failed_save",
      sessionId: "sess_usage_failed_save",
      sessionTitle: "Chat",
      text: "Run B",
    });
    expect(sentB.accepted).toBe(true);
    const runBId = sentB.run.id as string;
    await waitUntil(async () =>
      (await setup.stub.listEvents("bot_usage_failed_save", 0)).filter(
        (event) => event.type === "run.finished" && event.status === "done",
      ).length === 2,
    );
    await waitUntil(async () => (await setup.hub.listUsage({ botId: "bot_usage_failed_save" })).length === 1);
    let rows = await setup.hub.listUsage({ botId: "bot_usage_failed_save" });
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      runId: runBId,
      inputTokens: 60,
      outputTokens: 10,
      cachedTokens: 0,
    });
    expect(rows[0]!.reportedCostUsd).toBeCloseTo(0.0002, 10);

    // Restart sends run A's saved snapshot with its own finish time, not a
    // diff against totals that now include run B.
    await evictDurableObject(setup.raw as never);
    await runInDurableObject(setup.raw as never, async () => undefined);
    await waitUntil(async () => (await setup.hub.listUsage({ botId: "bot_usage_failed_save" })).length === 2);
    rows = await setup.hub.listUsage({ botId: "bot_usage_failed_save" });
    const byRun = new Map(rows.map((row) => [row.runId, row]));
    expect(rows).toHaveLength(2);
    expect(byRun.get(runAId)).toMatchObject({
      inputTokens: 100,
      outputTokens: 30,
      cachedTokens: 20,
      createdAt: snapA.finishedAt,
    });
    expect(byRun.get(runAId)!.reportedCostUsd).toBeCloseTo(0.00042, 10);
    expect(byRun.get(runBId)).toMatchObject({ inputTokens: 60, outputTokens: 10, cachedTokens: 0 });
    expect(byRun.get(runBId)!.reportedCostUsd).toBeCloseTo(0.0002, 10);

    await evictDurableObject(setup.raw as never);
    await runInDurableObject(setup.raw as never, async () => undefined);
    await new Promise((resolve) => setTimeout(resolve, 60));
    expect(await setup.hub.listUsage({ botId: "bot_usage_failed_save" })).toHaveLength(2);
  });

  it("records tokens once for stopped and failed runs and for routine runs", async () => {
    setModelFetchForTests(mockFetch);
    // Stopped run: first response has usage, then the parked tool is stopped.
    scenario = { kind: "tool", promptTokens: 80, completionTokens: 12, cachedTokens: 4 };
    const stopped = await setupCustomBot("bot_usage_stopped", "sess_usage_stopped");
    await runInDurableObject(stopped.raw as never, async (bot: BotDO) => {
      await bot.setHoldTool(null, true);
    });
    const stoppedSent = await stopped.stub.sendMessage({
      botId: "bot_usage_stopped",
      sessionId: "sess_usage_stopped",
      sessionTitle: "Chat",
      text: "Stop this",
    });
    expect(stoppedSent.accepted).toBe(true);
    await waitUntil(async () =>
      (await stopped.stub.getDebugState("bot_usage_stopped")).parkedTools.length > 0,
    );
    await stopped.stub.stop("bot_usage_stopped", "sess_usage_stopped");
    await waitUntil(async () =>
      (await stopped.stub.listEvents("bot_usage_stopped", 0)).some(
        (event) => event.type === "run.finished" && event.status === "stopped",
      ),
    );
    await waitUntil(async () => (await stopped.hub.listUsage({ botId: "bot_usage_stopped" })).length === 1);
    let rows = await stopped.hub.listUsage({ botId: "bot_usage_stopped" });
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ runId: stoppedSent.run.id, inputTokens: 76, outputTokens: 12, cachedTokens: 4 });
    await evictDurableObject(stopped.raw as never);
    await runInDurableObject(stopped.raw as never, async () => undefined);
    await new Promise((resolve) => setTimeout(resolve, 60));
    expect(await stopped.hub.listUsage({ botId: "bot_usage_stopped" })).toHaveLength(1);

    // Failed run records its usage row once.
    scenario = { kind: "error", status: 401 };
    const failed = await setupCustomBot("bot_usage_failed", "sess_usage_failed");
    const failedSent = await failed.stub.sendMessage({
      botId: "bot_usage_failed",
      sessionId: "sess_usage_failed",
      sessionTitle: "Chat",
      text: "Fail this",
    });
    expect(failedSent.accepted).toBe(true);
    await waitUntil(async () =>
      (await failed.stub.listEvents("bot_usage_failed", 0)).some(
        (event) => event.type === "run.finished" && event.status === "failed",
      ),
    );
    await waitUntil(async () => (await failed.hub.listUsage({ botId: "bot_usage_failed" })).length === 1);
    rows = await failed.hub.listUsage({ botId: "bot_usage_failed" });
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ runId: failedSent.run.id, inputTokens: 0, outputTokens: 0, origin: "chat" });

    // Routine run uses the same runner and records origin routine once.
    scenario = { kind: "text", chunks: ["Routine reply."], promptTokens: 40, completionTokens: 10, cachedTokens: 0 };
    const routine = await setupCustomBot("bot_usage_routine", "sess_usage_routine_seed");
    const created = await routine.hub.createRoutine({
      botId: "bot_usage_routine",
      name: "Usage routine",
      prompt: "Do routine work",
      schedule: { kind: "daily", time: "09:00" },
      timezone: "UTC",
    });
    const runResult = await routine.hub.runRoutineNow(created.id);
    expect(runResult.started).toBe(true);
    await waitUntil(async () =>
      (await routine.stub.listEvents("bot_usage_routine", 0)).some(
        (event) => event.type === "run.finished" && event.status === "done",
      ),
    );
    await waitUntil(async () => (await routine.hub.listUsage({ botId: "bot_usage_routine" })).length === 1);
    rows = await routine.hub.listUsage({ botId: "bot_usage_routine" });
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ origin: "routine", inputTokens: 40, outputTokens: 10, cachedTokens: 0 });
    expect(rows[0]!.runId).toBe(runResult.runId);
  });

  it("records a failed recovered run with empty usage_before_json exactly once", async () => {
    const hub = hubStub("hub");
    const botId = "bot_usage_recovered";
    await hub.createBot({ id: botId, name: "Recovered usage" });
    await hub.createSession({ id: "sess_usage_recovered", botId, title: "Chat" });
    const raw = env.BOT.get(env.BOT.idFromName(botId));
    const stub = raw as unknown as BotRpc;
    await runInDurableObject(raw as never, async (_bot, state) => {
      state.storage.sql.exec(
        `INSERT INTO bot_runs
           (id, bot_id, session_id, session_title, operation_id, status, paused,
            started_at, updated_at, usage_before_json, connection_id, connection_kind,
            model_id, timezone, origin, routine_id, routine_occurrence_key,
            routine_scheduled_for, usage_recorded)
         VALUES ('run_usage_recovered', ?, 'sess_usage_recovered', 'Chat', 'op_usage_recovered',
                 'running', 0, ?, ?, '{}', 'missing_connection', 'ai_gateway',
                 'model-x', 'UTC', 'chat', NULL, NULL, NULL, 0)`,
        botId,
        Date.now() - 1000,
        Date.now() - 1000,
      );
    });
    await evictDurableObject(raw as never);
    await runInDurableObject(raw as never, async (bot: BotDO) => {
      await bot.getDebugState(botId);
    });
    await waitUntil(async () => (await hub.listUsage({ botId })).length === 1);
    const rows = await hub.listUsage({ botId });
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      runId: "run_usage_recovered",
      inputTokens: 0,
      outputTokens: 0,
      cachedTokens: 0,
      origin: "chat",
    });
    await evictDurableObject(raw as never);
    await runInDurableObject(raw as never, async () => undefined);
    await new Promise((resolve) => setTimeout(resolve, 60));
    expect(await hub.listUsage({ botId })).toHaveLength(1);
    // Routine status tracking is unaffected by usage bookkeeping.
    expect((await stub.listEvents(botId, 0)).some((event) => event.type === "run.finished" && event.status === "failed")).toBe(true);
  });
});

describe("usage summaries, time zones and daylight saving", () => {
  it("groups days in the owner time zone across midnight and DST changes", async () => {
    const hub = hubStub("usage-summary-tz");
    await hub.createBot({ id: "bot_a", name: "Bot A" });
    await hub.createBot({ id: "bot_b", name: "Bot B" });
    await hub.saveUsageSettings({
      timeZone: "America/New_York",
      dailyLimit: null,
      prices: { custom_openai: { inputPerMillion: 1, outputPerMillion: 2 } },
    });

    // Spring forward 2026-03-08 in New York: local day is 23 hours.
    const springEarly = Date.parse("2026-03-08T05:30:00Z"); // Mar 8 00:30 EST
    const springLate = Date.parse("2026-03-09T03:30:00Z"); // Mar 8 23:30 EDT
    const nextDay = Date.parse("2026-03-09T04:30:00Z"); // Mar 9 00:30 EDT
    const previousDay = Date.parse("2026-03-07T04:30:00Z"); // Mar 6 23:30 EST
    await hub.recordUsage({
      dayUtc: "2026-03-08",
      botId: "bot_a",
      connectionKind: "custom_openai",
      modelId: "m",
      inputTokens: 1000,
      outputTokens: 200,
      cachedTokens: 100,
      createdAt: springEarly,
    });
    await hub.recordUsage({
      dayUtc: "2026-03-08",
      botId: "bot_a",
      connectionKind: "custom_openai",
      modelId: "m",
      inputTokens: 500,
      outputTokens: 50,
      cachedTokens: 0,
      origin: "routine",
      createdAt: springLate,
    });
    await hub.recordUsage({
      dayUtc: "2026-03-09",
      botId: "bot_b",
      connectionKind: "custom_openai",
      modelId: "m",
      inputTokens: 700,
      outputTokens: 70,
      cachedTokens: 0,
      createdAt: nextDay,
    });
    await hub.recordUsage({
      dayUtc: "2026-03-06",
      botId: "bot_b",
      connectionKind: "custom_openai",
      modelId: "m",
      inputTokens: 300,
      outputTokens: 30,
      cachedTokens: 0,
      createdAt: previousDay,
    });

    const now = Date.parse("2026-03-09T12:00:00Z");
    const summary = await hub.getUsageSummary({ timeZone: "America/New_York", now });
    expect(summary.timeZone).toBe("America/New_York");
    expect(summary.todayDate).toBe("2026-03-09");
    expect(summary.today.recordCount).toBe(1);
    expect(summary.today.inputTokens).toBe(700);
    expect(summary.last7.recordCount).toBe(4);
    expect(summary.last30.recordCount).toBe(4);
    const mar8 = summary.days.find((day) => day.day === "2026-03-08")!;
    expect(mar8.totals.recordCount).toBe(2);
    expect(mar8.totals.inputTokens).toBe(1500);
    expect(mar8.totals.routineInputTokens).toBe(500);
    expect(mar8.totals.routineOutputTokens).toBe(50);
    expect(mar8.totals.routineTotalTokens).toBe(550);
    const mar9 = summary.days.find((day) => day.day === "2026-03-09")!;
    expect(mar9.totals.recordCount).toBe(1);
    expect(mar9.totals.inputTokens).toBe(700);
    const mar6 = summary.days.find((day) => day.day === "2026-03-06")!;
    expect(mar6.totals.recordCount).toBe(1);

    // Owner prices price input + cached at input rate and output at output rate.
    const botA = summary.bots.find((bot) => bot.botId === "bot_a")!;
    expect(mar8.totals.hasCost).toBe(true);
    expect(mar8.totals.pricedCostUsd).toBeCloseTo(
      ((1000 + 100 + 500) * 1 + (200 + 50) * 2) / 1_000_000,
      10,
    );
    expect(botA.today.recordCount).toBe(0);
    expect(summary.bots.find((bot) => bot.botId === "bot_b")!.today.inputTokens).toBe(700);

    // Same instants in Tokyo land on different local days.
    const tokyo = await hub.getUsageSummary({ timeZone: "Asia/Tokyo", now });
    expect(tokyo.todayDate).toBe("2026-03-09");
    const tokyoMar9 = tokyo.days.find((day) => day.day === "2026-03-09")!;
    expect(tokyoMar9.totals.recordCount).toBe(2);
    expect(tokyo.days.find((day) => day.day === "2026-03-08")!.totals.recordCount).toBe(1);

    // Fall back 2026-11-01 in New York: local day is 25 hours.
    await hub.recordUsage({
      dayUtc: "2026-11-01",
      botId: "bot_a",
      connectionKind: "custom_openai",
      modelId: "m",
      inputTokens: 111,
      createdAt: Date.parse("2026-11-02T04:30:00Z"), // Nov 1 23:30 EST
    });
    await hub.recordUsage({
      dayUtc: "2026-11-02",
      botId: "bot_a",
      connectionKind: "custom_openai",
      modelId: "m",
      inputTokens: 222,
      createdAt: Date.parse("2026-11-02T05:30:00Z"), // Nov 2 00:30 EST
    });
    const fall = await hub.getUsageSummary({
      timeZone: "America/New_York",
      now: Date.parse("2026-11-02T12:00:00Z"),
    });
    expect(fall.days.find((day) => day.day === "2026-11-01")!.totals.inputTokens).toBe(111);
    expect(fall.days.find((day) => day.day === "2026-11-02")!.totals.inputTokens).toBe(222);
  });

  it("reports ridiculously old records outside 30 days as excluded and prefers reported cost", async () => {
    const hub = hubStub("usage-summary-cost");
    await hub.createBot({ id: "bot_cost", name: "Cost bot" });
    await hub.saveUsageSettings({
      timeZone: "UTC",
      dailyLimit: null,
      prices: { custom_openai: { inputPerMillion: 10, outputPerMillion: 20 } },
    });
    const now = Date.parse("2026-12-20T12:00:00Z");
    await hub.recordUsage({
      dayUtc: "2026-12-20",
      botId: "bot_cost",
      connectionKind: "custom_openai",
      modelId: "m",
      inputTokens: 1000,
      outputTokens: 1000,
      reportedCostUsd: 0.005,
      createdAt: now - 1000,
    });
    await hub.recordUsage({
      dayUtc: "2026-10-01",
      botId: "bot_cost",
      connectionKind: "custom_openai",
      modelId: "m",
      inputTokens: 999,
      createdAt: Date.parse("2026-10-01T12:00:00Z"),
    });
    const summary: ApiUsageSummary = await hub.getUsageSummary({ timeZone: "UTC", now });
    expect(summary.last30.recordCount).toBe(1);
    expect(summary.today.costUsd).toBeCloseTo(0.005, 10);
    expect(summary.today.reportedCostUsd).toBeCloseTo(0.005, 10);
    expect(summary.today.pricedCostUsd).toBe(0);
    expect(summary.today.hasCost).toBe(true);

    await hub.saveUsageSettings({ prices: {} });
    const unpriced = await hub.getUsageSummary({ timeZone: "UTC", now });
    // Reported cost is still shown even without an owner price.
    expect(unpriced.today.hasCost).toBe(true);
    expect(unpriced.today.costUsd).toBeCloseTo(0.005, 10);
  });
});

describe("daily soft-limit notices", () => {
  it("records each level once per owner-time-zone day without blocking runs", async () => {
    const hub = hubStub("usage-notices");
    await hub.createBot({ id: "bot_n", name: "Notice bot" });
    await hub.saveUsageSettings({
      timeZone: "Asia/Tokyo",
      dailyLimit: { kind: "tokens", amount: 1000 },
      prices: {},
    });
    const tokyoDayOne = Date.parse("2026-03-08T16:30:00Z"); // Mar 9 01:30 Asia/Tokyo
    await hub.recordUsage({
      dayUtc: "2026-03-08",
      botId: "bot_n",
      connectionKind: "ai_gateway",
      modelId: "m",
      inputTokens: 700,
      createdAt: tokyoDayOne,
    });
    expect(await hub.getUsageSummary({ timeZone: "Asia/Tokyo", now: tokyoDayOne })).toMatchObject({
      todayDate: "2026-03-09",
      notices: [],
    });
    await hub.recordUsage({
      dayUtc: "2026-03-08",
      botId: "bot_n",
      connectionKind: "ai_gateway",
      modelId: "m",
      inputTokens: 100,
      createdAt: tokyoDayOne + 1000,
    });
    let summary = await hub.getUsageSummary({ timeZone: "Asia/Tokyo", now: tokyoDayOne + 1000 });
    expect(summary.notices.map((notice) => notice.level)).toEqual(["80"]);
    expect(summary.notices[0]).toMatchObject({ day: "2026-03-09", kind: "tokens", threshold: 0.8 });

    // More usage below 100% must not duplicate the 80% notice.
    await hub.recordUsage({
      dayUtc: "2026-03-08",
      botId: "bot_n",
      connectionKind: "ai_gateway",
      modelId: "m",
      inputTokens: 50,
      createdAt: tokyoDayOne + 2000,
    });
    expect(await hub.listUsageNotices({ dayLocal: "2026-03-09" })).toHaveLength(1);

    // Crossing 100% adds the 100% notice once.
    await hub.recordUsage({
      dayUtc: "2026-03-08",
      botId: "bot_n",
      connectionKind: "ai_gateway",
      modelId: "m",
      inputTokens: 200,
      createdAt: tokyoDayOne + 3000,
    });
    await hub.recordUsage({
      dayUtc: "2026-03-08",
      botId: "bot_n",
      connectionKind: "ai_gateway",
      modelId: "m",
      inputTokens: 50,
      createdAt: tokyoDayOne + 4000,
    });
    summary = await hub.getUsageSummary({ timeZone: "Asia/Tokyo", now: tokyoDayOne + 4000 });
    expect(summary.notices.map((notice) => notice.level)).toEqual(["80", "100"]);
    expect(await hub.listUsageNotices({ dayLocal: "2026-03-09" })).toHaveLength(2);

    // A new local day gets its own notices.
    const tokyoDayTwo = Date.parse("2026-03-09T16:30:00Z"); // Mar 10 01:30 Asia/Tokyo
    await hub.recordUsage({
      dayUtc: "2026-03-09",
      botId: "bot_n",
      connectionKind: "ai_gateway",
      modelId: "m",
      inputTokens: 850,
      createdAt: tokyoDayTwo,
    });
    const dayTwo = await hub.getUsageSummary({ timeZone: "Asia/Tokyo", now: tokyoDayTwo });
    expect(dayTwo.todayDate).toBe("2026-03-10");
    expect(dayTwo.notices.map((notice) => notice.level)).toEqual(["80"]);
    expect(await hub.listUsageNotices()).toHaveLength(3);

    // Acknowledging removes notices from the next summary.
    const ack = await hub.acknowledgeUsageNotices(dayTwo.notices.map((notice) => notice.id));
    expect(ack).toBe(1);
    expect((await hub.getUsageSummary({ timeZone: "Asia/Tokyo", now: tokyoDayTwo })).notices).toEqual([]);
    expect(await hub.getUsageSummary({ timeZone: "Asia/Tokyo", now: tokyoDayTwo + 1000 })).toBeTruthy();

    // The usage rows themselves were never blocked.
    expect((await hub.listUsage({ botId: "bot_n" })).length).toBe(6);
  });

  it("supports money limits when prices are set and rejects money limits without prices", async () => {
    const hub = hubStub("usage-notices-money");
    await hub.createBot({ id: "bot_money", name: "Money bot" });
    await expectHubError(
      hub,
      (instance) =>
        instance.saveUsageSettings({
          timeZone: "UTC",
          dailyLimit: { kind: "money", amount: 1 },
          prices: {},
        }),
      /price/i,
    );
    await hub.saveUsageSettings({
      timeZone: "UTC",
      dailyLimit: { kind: "money", amount: 0.001 },
      prices: { custom_openai: { inputPerMillion: 1, outputPerMillion: 1 } },
    });
    const at = Date.parse("2026-12-18T12:00:00Z");
    await hub.recordUsage({
      dayUtc: "2026-12-18",
      botId: "bot_money",
      connectionKind: "custom_openai",
      modelId: "m",
      inputTokens: 850,
      createdAt: at,
    });
    let summary = await hub.getUsageSummary({ timeZone: "UTC", now: at });
    expect(summary.notices.map((notice) => notice.level)).toEqual(["80"]);
    expect(summary.notices[0]).toMatchObject({ kind: "money", limit: 0.001 });

    await hub.recordUsage({
      dayUtc: "2026-12-18",
      botId: "bot_money",
      connectionKind: "custom_openai",
      modelId: "m",
      inputTokens: 200,
      createdAt: at + 1000,
    });
    summary = await hub.getUsageSummary({ timeZone: "UTC", now: at + 1000 });
    expect(summary.notices.map((notice) => notice.level)).toEqual(["80", "100"]);
  });
});
