import { describe, expect, it } from "vitest";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { env } from "cloudflare:workers";
import { evictDurableObject, runDurableObjectAlarm, runInDurableObject } from "cloudflare:test";
import type { ApiEvent, ApiHistory, ApiRun, ApiSendResult } from "@tinybots/protocol";
import type { BotDO } from "../src/bot-do";
import { hubStub } from "./helpers";
import { INCOMPLETE_CHILDREN_REPLY } from "../../protocol/test/fixtures/incomplete-children-reply";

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
  getDebugState(botId: string): Promise<{
    parkedTools: unknown[];
    activeRun: unknown;
    activeRuns: unknown[];
  }>;
  getActiveRun(botId: string): Promise<ApiRun | null>;
  getActiveRuns(botId: string): Promise<ApiRun[]>;
  stop(botId: string, sessionId: string): Promise<unknown>;
  pause(botId: string, sessionId: string): Promise<unknown>;
  resume(botId: string, sessionId: string): Promise<unknown>;
  clickReply(input: unknown): Promise<ApiSendResult>;
  submitForm(input: unknown): Promise<ApiSendResult>;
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

  it("serves deferred component props through ui_help", async () => {
    const s = await setup("ui-help");
    await s.stub.scriptTurns([
      { kind: "toolCall", name: "ui_help", args: { names: ["Tabs", "Links"] }, id: "call_help_1" },
      { kind: "text", text: "Got it." },
    ]);
    expect((await send(s, "Show me tabs")).accepted).toBe(true);
    await waitUntil(async () =>
      (await events(s)).some((event) => event.type === "run.finished" && event.status === "done"),
    );
    const calls = await s.stub.getToolCalls(s.botId);
    expect(calls.map((call) => [call.tool_name, call.status])).toEqual([["ui_help", "finished"]]);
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

  it("refuses a second submit in the same chat while that chat is busy", async () => {
    const s = await setup("busy");
    await runInDurableObject(s.stub as never, async (bot: BotDO) => {
      await bot.setHoldTool(null, true);
    });
    await s.stub.scriptTurns([
      { kind: "toolCall", name: "current_time", args: {}, id: "call_busy_1" },
      { kind: "text", text: "Done." },
    ]);
    const first = await send(s, "First");
    expect(first.accepted).toBe(true);
    await waitUntil(async () => (await s.stub.getDebugState(s.botId)).parkedTools.length > 0);
    const refused = await send(s, "Second");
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

  async function waitForFinished(
    s: Setup,
    runId: string,
    status: "done" | "failed" | "stopped",
  ): Promise<void> {
    await waitUntil(async () =>
      (await events(s)).some(
        (event) =>
          event.type === "run.finished" && event.runId === runId && event.status === status,
      ),
    );
  }

  async function addSecondSession(s: Setup, id: string, title: string) {
    const second = await s.hub.createSession({ id, botId: s.botId, title });
    await runInDurableObject(s.stub as never, async (bot: BotDO) => {
      await bot.ensureSession(s.botId, second.id, second.title);
    });
    return second;
  }

  it("runs two chats of one bot concurrently and keeps each chat's status independent", async () => {
    const s = await setup("parallel");
    const second = await addSecondSession(s, "sess_parallel_2", "Second chat");
    await runInDurableObject(s.stub as never, async (bot: BotDO) => {
      await bot.setHoldTool(null, true);
    });
    await s.stub.scriptTurns([
      { kind: "toolCall", name: "current_time", args: {}, id: "call_parallel_a" },
      { kind: "toolCall", name: "current_time", args: {}, id: "call_parallel_b" },
      { kind: "text", text: "Answer for A." },
      { kind: "text", text: "Answer for B." },
    ]);
    const first = await send(s, "Work in A");
    expect(first.accepted).toBe(true);
    if (!first.accepted) return;
    await waitUntil(async () => (await s.stub.getDebugState(s.botId)).parkedTools.length === 1);

    // Chat B is idle while chat A runs: its history reports no active run.
    const idleB = (await s.stub.getHistory(
      s.botId,
      (await s.hub.getSession(second.id))!,
    )) as ApiHistory;
    expect(idleB.activeRun).toBeNull();
    expect((await s.stub.getActiveRuns(s.botId)).map((run) => run.id)).toEqual([first.run.id]);

    // A second chat of the same bot can start its own run concurrently.
    const secondSend = await send(s, "Work in B", second.id);
    expect(secondSend.accepted).toBe(true);
    if (!secondSend.accepted) return;
    await waitUntil(async () => (await s.stub.getDebugState(s.botId)).parkedTools.length === 2);
    const activeIds = (await s.stub.getActiveRuns(s.botId)).map((run) => run.id).sort();
    expect(activeIds).toEqual([first.run.id, secondSend.run.id].sort());
    const busyA = (await s.stub.getHistory(
      s.botId,
      (await s.hub.getSession(s.sessionId))!,
    )) as ApiHistory;
    const busyB = (await s.stub.getHistory(
      s.botId,
      (await s.hub.getSession(second.id))!,
    )) as ApiHistory;
    expect(busyA.activeRun?.id).toBe(first.run.id);
    expect(busyB.activeRun?.id).toBe(secondSend.run.id);

    // Releasing chat A finishes only A; chat B stays parked and active.
    await runInDurableObject(s.stub as never, async (bot: BotDO) => {
      await bot.releaseHeldTool(first.run.id);
    });
    await waitForFinished(s, first.run.id, "done");
    expect((await s.stub.getActiveRuns(s.botId)).map((run) => run.id)).toEqual([
      secondSend.run.id,
    ]);
    expect((await s.stub.getDebugState(s.botId)).parkedTools).toHaveLength(1);
    const afterA = (await s.stub.getHistory(
      s.botId,
      (await s.hub.getSession(s.sessionId))!,
    )) as ApiHistory;
    expect(afterA.activeRun).toBeNull();
    expect(afterA.messages.map((message) => message.text)).toEqual([
      "Work in A",
      "Answer for A.",
    ]);
    const stillB = (await s.stub.getHistory(
      s.botId,
      (await s.hub.getSession(second.id))!,
    )) as ApiHistory;
    expect(stillB.activeRun?.id).toBe(secondSend.run.id);
    expect(stillB.messages.map((message) => message.text)).toEqual(["Work in B"]);

    // Each run's tool calls were recorded against its own run, not the newest.
    const callsA = await s.stub.getToolCalls(s.botId, first.run.id);
    expect(callsA.map((call) => call.tool_name)).toEqual(["current_time", "current_time"]);
    expect(await s.stub.getToolCalls(s.botId, secondSend.run.id)).toEqual([]);

    await runInDurableObject(s.stub as never, async (bot: BotDO) => {
      await bot.releaseHeldTool(secondSend.run.id);
    });
    await waitForFinished(s, secondSend.run.id, "done");
    expect(await s.stub.getActiveRuns(s.botId)).toEqual([]);
    const callsB = await s.stub.getToolCalls(s.botId, secondSend.run.id);
    expect(callsB.map((call) => call.tool_name)).toEqual(["current_time", "current_time"]);
    const finalB = (await s.stub.getHistory(
      s.botId,
      (await s.hub.getSession(second.id))!,
    )) as ApiHistory;
    expect(finalB.activeRun).toBeNull();
    expect(finalB.messages.map((message) => message.text)).toEqual([
      "Work in B",
      "Answer for B.",
    ]);
  });

  it("caps concurrent runs per bot at three chats and frees a slot when one ends", async () => {
    const s = await setup("cap");
    const others = await Promise.all(
      ["cap_2", "cap_3", "cap_4"].map(async (suffix) => {
        const created = await s.hub.createSession({
          id: `sess_${suffix}`,
          botId: s.botId,
          title: `Chat ${suffix}`,
        });
        await runInDurableObject(s.stub as never, async (bot: BotDO) => {
          await bot.ensureSession(s.botId, created.id, created.title);
        });
        return created;
      }),
    );
    await runInDurableObject(s.stub as never, async (bot: BotDO) => {
      await bot.setHoldTool(null, true);
    });
    await s.stub.scriptTurns([
      { kind: "toolCall", name: "current_time", args: {}, id: "call_cap_1" },
      { kind: "toolCall", name: "current_time", args: {}, id: "call_cap_2" },
      { kind: "toolCall", name: "current_time", args: {}, id: "call_cap_3" },
      { kind: "toolCall", name: "current_time", args: {}, id: "call_cap_4" },
      { kind: "text", text: "Done." },
    ]);
    const sessions = [s.sessionId, ...others.map((session) => session.id)];
    const started: Array<{ sessionId: string; runId: string }> = [];
    for (let index = 0; index < 3; index += 1) {
      const result = await send(s, `Work in chat ${index + 1}`, sessions[index]!);
      expect(result.accepted).toBe(true);
      if (!result.accepted) return;
      started.push({ sessionId: sessions[index]!, runId: result.run.id });
      await waitUntil(
        async () => (await s.stub.getDebugState(s.botId)).parkedTools.length === index + 1,
      );
    }

    const refused = await send(s, "Work in chat 4", sessions[3]!);
    expect(refused.accepted).toBe(false);
    if (!refused.accepted) {
      expect(refused.blocked.reason).toBe("too_many_runs");
      expect(refused.blocked.message).toMatch(/too many chats running/i);
      expect(refused.blocked.reason).not.toBe("bot_busy");
    }
    expect((await s.stub.getActiveRuns(s.botId)).map((run) => run.id).sort()).toEqual(
      started.map((entry) => entry.runId).sort(),
    );

    // Stopping one chat frees exactly one slot for the fourth chat.
    await s.stub.stop(s.botId, started[0]!.sessionId);
    await waitForFinished(s, started[0]!.runId, "stopped");
    await waitUntil(
      async () => (await s.stub.getActiveRuns(s.botId)).length === 2,
    );
    const fourth = await send(s, "Work in chat 4 now", sessions[3]!);
    expect(fourth.accepted).toBe(true);
    if (!fourth.accepted) return;
    await waitUntil(async () => (await s.stub.getActiveRuns(s.botId)).length === 3);
    for (const entry of started.slice(1)) {
      await s.stub.stop(s.botId, entry.sessionId);
    }
    await s.stub.stop(s.botId, sessions[3]!);
  });

  it("keeps parked tools separate when two chats use the same tool call id", async () => {
    const s = await setup("same-call-id");
    const second = await addSecondSession(s, "sess_same_call_id_2", "Second chat");
    await runInDurableObject(s.stub as never, async (bot: BotDO) => {
      await bot.setHoldTool(null, true);
    });
    await s.stub.scriptTurns([
      { kind: "toolCall", name: "list_computers", args: {}, id: "call_same_id" },
      { kind: "toolCall", name: "list_computers", args: {}, id: "call_same_id" },
      { kind: "text", text: "A listed computers." },
      { kind: "text", text: "B listed computers." },
    ]);
    const first = await send(s, "Check computers from A");
    expect(first.accepted).toBe(true);
    if (!first.accepted) return;
    await waitUntil(async () => (await s.stub.getDebugState(s.botId)).parkedTools.length === 1);
    const secondSend = await send(s, "Check computers from B", second.id);
    expect(secondSend.accepted).toBe(true);
    if (!secondSend.accepted) return;
    await waitUntil(async () => (await s.stub.getDebugState(s.botId)).parkedTools.length === 2);
    const parked = (await s.stub.getDebugState(s.botId)).parkedTools as Array<{
      runId: string;
      callId: string;
    }>;
    expect(parked.map((row) => row.runId).sort()).toEqual(
      [first.run.id, secondSend.run.id].sort(),
    );
    expect(parked.every((row) => row.callId === "call_same_id")).toBe(true);

    // Releasing A clears only A's parked row; B keeps waiting under the same call id.
    await runInDurableObject(s.stub as never, async (bot: BotDO) => {
      await bot.releaseHeldTool(first.run.id);
    });
    await waitForFinished(s, first.run.id, "done");
    await waitUntil(
      async () =>
        (await s.stub.getDebugState(s.botId)).parkedTools.length === 1 &&
        (await s.stub.getDebugState(s.botId)).parkedTools.every(
          (row) => (row as { runId?: string }).runId === secondSend.run.id,
        ),
    );
    expect((await s.stub.getActiveRuns(s.botId)).map((run) => run.id)).toEqual([
      secondSend.run.id,
    ]);

    await runInDurableObject(s.stub as never, async (bot: BotDO) => {
      await bot.releaseHeldTool(secondSend.run.id);
    });
    await waitForFinished(s, secondSend.run.id, "done");
    const historyA = (await s.stub.getHistory(
      s.botId,
      (await s.hub.getSession(s.sessionId))!,
    )) as ApiHistory;
    const historyB = (await s.stub.getHistory(
      s.botId,
      (await s.hub.getSession(second.id))!,
    )) as ApiHistory;
    expect(historyA.messages.at(-1)?.text).toBe("A listed computers.");
    expect(historyB.messages.at(-1)?.text).toBe("B listed computers.");
  });

  it("migrates legacy parked-tool keys and drops rows for dead runs", async () => {
    const s = await setup("parked-migration");
    await runInDurableObject(s.stub as never, async (bot: BotDO) => {
      await bot.setHoldTool(null, true);
    });
    await s.stub.scriptTurns([
      { kind: "toolCall", name: "current_time", args: {}, id: "call_legacy" },
      { kind: "text", text: "Recovered." },
    ]);
    const sent = await send(s, "Survive parked migration");
    expect(sent.accepted).toBe(true);
    if (!sent.accepted) return;
    await waitUntil(async () => (await s.stub.getDebugState(s.botId)).parkedTools.length === 1);
    const parkedBefore = (await s.stub.getDebugState(s.botId)).parkedTools[0] as {
      taskId: number;
      callId: string;
      toolName: string;
    };

    // Rewrite the table to the old task_id-only primary key with the active
    // run's row plus one stale row from a crashed single-run row.
    await runInDurableObject(s.stub as never, async (_bot, state) => {
      state.storage.sql.exec(`
        DROP TABLE bot_parked_tools;
        CREATE TABLE bot_parked_tools (
          task_id INTEGER PRIMARY KEY,
          run_id TEXT NOT NULL,
          call_id TEXT NOT NULL,
          tool_name TEXT NOT NULL
        );
      `);
      state.storage.sql.exec(
        "INSERT INTO bot_parked_tools (task_id, run_id, call_id, tool_name) VALUES (?, ?, ?, ?)",
        parkedBefore.taskId,
        sent.run.id,
        "call_legacy",
        parkedBefore.toolName,
      );
      state.storage.sql.exec(
        "INSERT INTO bot_parked_tools (task_id, run_id, call_id, tool_name) VALUES (?, ?, ?, ?)",
        999_001,
        "run_dead",
        "call_legacy",
        "current_time",
      );
    });

    await evictDurableObject(s.stub as never);
    await runInDurableObject(s.stub as never, async (_bot, state) => {
      const pk = state.storage.sql
        .exec<{ name: string; pk: number }>("PRAGMA table_info(bot_parked_tools)")
        .toArray()
        .filter((column) => column.pk > 0)
        .sort((a, b) => a.pk - b.pk)
        .map((column) => column.name);
      expect(pk).toEqual(["run_id", "call_id"]);
      const rows = state.storage.sql
        .exec<{ run_id: string; call_id: string; task_id: number }>(
          "SELECT run_id, call_id, task_id FROM bot_parked_tools",
        )
        .toArray();
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({
        run_id: sent.run.id,
        call_id: "call_legacy",
        task_id: parkedBefore.taskId,
      });
    });

    await runInDurableObject(s.stub as never, async (bot: BotDO) => {
      await bot.releaseHeldTool(sent.run.id);
    });
    await waitForFinished(s, sent.run.id, "done");
    expect((await s.stub.getDebugState(s.botId)).parkedTools).toEqual([]);
  });

  it("finalizes a stale active run whose Pi session disappeared after a crash", async () => {
    const s = await setup("orphan-run");
    await runInDurableObject(s.stub as never, async (_bot, state) => {
      const now = Date.now() - 1000;
      state.storage.sql.exec(
        `INSERT INTO bot_runs
           (id, bot_id, session_id, session_title, operation_id, status, paused,
            started_at, updated_at, usage_before_json, connection_id, connection_kind,
            model_id, timezone, origin, usage_recorded)
         VALUES ('run_orphan', ?, 'sess_orphan', 'Orphan chat', '999', 'running', 0,
                 ?, ?, '{}', 'ai_gateway', 'ai_gateway', 'fake-model', 'UTC', 'chat', 0)`,
        s.botId,
        now,
        now,
      );
      state.storage.sql.exec(
        "INSERT INTO bot_parked_tools (run_id, call_id, task_id, tool_name) VALUES (?, ?, ?, ?)",
        "run_orphan",
        "call_orphan",
        999_002,
        "current_time",
      );
    });
    await evictDurableObject(s.stub as never);
    await runInDurableObject(s.stub as never, async (_bot, state) => {
      const run = state.storage.sql
        .exec<{ status: string; limit_reason: string | null }>(
          "SELECT status, limit_reason FROM bot_runs WHERE id = 'run_orphan'",
        )
        .toArray()[0];
      expect(run?.status).not.toBe("running");
      const parked = state.storage.sql
        .exec("SELECT * FROM bot_parked_tools WHERE run_id = 'run_orphan'")
        .toArray();
      expect(parked).toEqual([]);
    });
    expect(await s.stub.getActiveRuns(s.botId)).toEqual([]);
  });

  it("migrates legacy active runs' usage_before and extension selection on recovery", async () => {
    const s = await setup("legacy-active-migration");
    await runInDurableObject(s.stub as never, async (bot: BotDO) => {
      await bot.setHoldTool(null, true);
    });
    await s.stub.scriptTurns([
      { kind: "toolCall", name: "current_time", args: {}, id: "call_legacy_migration" },
      { kind: "text", text: "Resumed legacy run." },
    ]);
    const sent = await send(s, "Resume legacy run");
    expect(sent.accepted).toBe(true);
    if (!sent.accepted) return;
    await waitUntil(async () => (await s.stub.getDebugState(s.botId)).parkedTools.length === 1);

    const legacyBefore = JSON.stringify({
      input: 100,
      output: 0,
      cacheRead: 0,
      costTotal: 0,
      providerCostTotal: 0,
    });
    const piId = await runInDurableObject(s.stub as never, async (bot: BotDO, state) => {
      const row = state.storage.sql
        .exec<{ pi_id: string }>(
          "SELECT pi_id FROM bot_sessions WHERE hub_id = ?",
          s.sessionId,
        )
        .toArray()[0]!;
      state.storage.sql.exec(
        "UPDATE bot_runs SET usage_per_conversation = 0, usage_before_json = ? WHERE id = ?",
        legacyBefore,
        sent.run.id,
      );
      const conversation = await bot.pi.conversation(row.pi_id);
      await conversation.configure({ extensions: null }, BACKGROUND_CONTEXT);
      return row.pi_id;
    });

    await evictDurableObject(s.stub as never);
    await runInDurableObject(s.stub as never, async (bot: BotDO, state) => {
      const row = state.storage.sql
        .exec<{ usage_before_json: string; usage_per_conversation: number }>(
          "SELECT usage_before_json, usage_per_conversation FROM bot_runs WHERE id = ?",
          sent.run.id,
        )
        .toArray()[0]!;
      expect(row.usage_per_conversation).toBe(1);
      const conversation = await bot.pi.conversation(piId);
      const agent = await conversation.agent(BACKGROUND_CONTEXT);
      expect(agent.extensions.map((extension) => extension.name)).toEqual(
        expect.arrayContaining([
          "tinybot-tools",
          `tinybot-machines:${sent.run.id}`,
          `tinybot-connectors:${sent.run.id}`,
        ]),
      );
    });

    await runInDurableObject(s.stub as never, async (bot: BotDO) => {
      await bot.releaseHeldTool(sent.run.id);
    });
    await waitForFinished(s, sent.run.id, "done");
    const history = (await s.stub.getHistory(
      s.botId,
      (await s.hub.getSession(s.sessionId))!,
    )) as ApiHistory;
    expect(history.messages.at(-1)?.text).toBe("Resumed legacy run.");
  });

  it("binds each chat's per-run broker tools to its own run", async () => {
    const s = await setup("broker-parallel");
    const second = await addSecondSession(s, "sess_broker_parallel_2", "Second chat");
    await runInDurableObject(s.stub as never, async (bot: BotDO) => {
      await bot.setHoldTool(null, true);
    });
    await s.stub.scriptTurns([
      { kind: "toolCall", name: "current_time", args: {}, id: "call_broker_hold_a" },
      { kind: "toolCall", name: "current_time", args: {}, id: "call_broker_hold_b" },
      { kind: "toolCall", name: "list_computers", args: {}, id: "call_broker_list_a" },
      { kind: "text", text: "A listed computers." },
      { kind: "toolCall", name: "list_computers", args: {}, id: "call_broker_list_b" },
      { kind: "text", text: "B listed computers." },
    ]);
    const first = await send(s, "List for A");
    expect(first.accepted).toBe(true);
    if (!first.accepted) return;
    await waitUntil(async () => (await s.stub.getDebugState(s.botId)).parkedTools.length === 1);
    const secondSend = await send(s, "List for B", second.id);
    expect(secondSend.accepted).toBe(true);
    if (!secondSend.accepted) return;
    await waitUntil(async () => (await s.stub.getDebugState(s.botId)).parkedTools.length === 2);

    await runInDurableObject(s.stub as never, async (bot: BotDO) => {
      await bot.releaseHeldTool(first.run.id);
    });
    await waitForFinished(s, first.run.id, "done");
    expect((await s.stub.getActiveRuns(s.botId)).map((run) => run.id)).toEqual([
      secondSend.run.id,
    ]);
    expect(
      (await s.stub.getToolCalls(s.botId, first.run.id)).map((call) => call.tool_name),
    ).toEqual(["current_time", "current_time", "list_computers", "list_computers"]);
    expect(await s.stub.getToolCalls(s.botId, secondSend.run.id)).toEqual([]);

    await runInDurableObject(s.stub as never, async (bot: BotDO) => {
      await bot.releaseHeldTool(secondSend.run.id);
    });
    await waitForFinished(s, secondSend.run.id, "done");
    expect(
      (await s.stub.getToolCalls(s.botId, secondSend.run.id)).map((call) => call.tool_name),
    ).toEqual(["current_time", "current_time", "list_computers", "list_computers"]);
    const historyA = (await s.stub.getHistory(
      s.botId,
      (await s.hub.getSession(s.sessionId))!,
    )) as ApiHistory;
    const historyB = (await s.stub.getHistory(
      s.botId,
      (await s.hub.getSession(second.id))!,
    )) as ApiHistory;
    expect(historyA.messages.at(-1)?.text).toBe("A listed computers.");
    expect(historyB.messages.at(-1)?.text).toBe("B listed computers.");
  });

  it("stopping one chat does not stop another chat's run", async () => {
    const s = await setup("stop-isolation");
    const second = await addSecondSession(s, "sess_stop_isolation_2", "Second chat");
    await runInDurableObject(s.stub as never, async (bot: BotDO) => {
      await bot.setHoldTool(null, true);
    });
    await s.stub.scriptTurns([
      { kind: "toolCall", name: "current_time", args: {}, id: "call_stop_a" },
      { kind: "toolCall", name: "current_time", args: {}, id: "call_stop_b" },
      { kind: "text", text: "B survived and finished." },
    ]);
    const first = await send(s, "Stop A");
    expect(first.accepted).toBe(true);
    if (!first.accepted) return;
    await waitUntil(async () => (await s.stub.getDebugState(s.botId)).parkedTools.length === 1);
    const secondSend = await send(s, "Keep B", second.id);
    expect(secondSend.accepted).toBe(true);
    if (!secondSend.accepted) return;
    await waitUntil(async () => (await s.stub.getDebugState(s.botId)).parkedTools.length === 2);

    await s.stub.stop(s.botId, s.sessionId);
    await waitForFinished(s, first.run.id, "stopped");
    expect((await s.stub.getActiveRuns(s.botId)).map((run) => run.id)).toEqual([
      secondSend.run.id,
    ]);
    await waitUntil(async () => (await s.stub.getDebugState(s.botId)).parkedTools.length === 1);

    await runInDurableObject(s.stub as never, async (bot: BotDO) => {
      await bot.releaseHeldTool(secondSend.run.id);
    });
    await waitForFinished(s, secondSend.run.id, "done");
    const finalB = (await s.stub.getHistory(
      s.botId,
      (await s.hub.getSession(second.id))!,
    )) as ApiHistory;
    expect(finalB.messages.map((message) => message.text)).toEqual([
      "Keep B",
      "B survived and finished.",
    ]);
    const finalA = (await s.stub.getHistory(
      s.botId,
      (await s.hub.getSession(s.sessionId))!,
    )) as ApiHistory;
    expect(finalA.messages.at(-1)?.outcome?.status).toBe("stopped");
  });

  it("keeps memory shared while each chat's tool writes belong to its own run", async () => {
    const s = await setup("memory-parallel");
    const second = await addSecondSession(s, "sess_memory_parallel_2", "Second chat");
    await runInDurableObject(s.stub as never, async (bot: BotDO) => {
      await bot.setHoldTool(null, true);
    });
    await s.stub.scriptTurns([
      { kind: "toolCall", name: "current_time", args: {}, id: "call_mem_hold_a" },
      { kind: "toolCall", name: "current_time", args: {}, id: "call_mem_hold_b" },
      {
        kind: "toolCall",
        name: "memory_save",
        args: { text: "Prefers a window seat in chat A.", kind: "preference", scope: "bot" },
        id: "call_mem_a",
      },
      { kind: "text", text: "Saved A." },
      {
        kind: "toolCall",
        name: "memory_save",
        args: { text: "Prefers an aisle seat in chat B.", kind: "preference", scope: "bot" },
        id: "call_mem_b",
      },
      { kind: "text", text: "Saved B." },
    ]);
    const first = await send(s, "Remember A");
    expect(first.accepted).toBe(true);
    if (!first.accepted) return;
    await waitUntil(async () => (await s.stub.getDebugState(s.botId)).parkedTools.length === 1);
    const secondSend = await send(s, "Remember B", second.id);
    expect(secondSend.accepted).toBe(true);
    if (!secondSend.accepted) return;
    await waitUntil(async () => (await s.stub.getDebugState(s.botId)).parkedTools.length === 2);

    await runInDurableObject(s.stub as never, async (bot: BotDO) => {
      await bot.releaseHeldTool(first.run.id);
    });
    await waitForFinished(s, first.run.id, "done");
    expect((await s.stub.getActiveRuns(s.botId)).map((run) => run.id)).toEqual([
      secondSend.run.id,
    ]);
    await runInDurableObject(s.stub as never, async (bot: BotDO) => {
      await bot.releaseHeldTool(secondSend.run.id);
    });
    await waitForFinished(s, secondSend.run.id, "done");

    const memories = await s.hub.listMemories({ scope: "bot", botId: s.botId });
    expect(memories.map((memory) => memory.text).sort()).toEqual([
      "Prefers a window seat in chat A.",
      "Prefers an aisle seat in chat B.",
    ]);
    const historyA = (await s.stub.getHistory(
      s.botId,
      (await s.hub.getSession(s.sessionId))!,
    )) as ApiHistory;
    const historyB = (await s.stub.getHistory(
      s.botId,
      (await s.hub.getSession(second.id))!,
    )) as ApiHistory;
    expect(historyA.memoryReceipts.map((receipt) => receipt.memory.text)).toEqual([
      "Prefers a window seat in chat A.",
    ]);
    expect(historyB.memoryReceipts.map((receipt) => receipt.memory.text)).toEqual([
      "Prefers an aisle seat in chat B.",
    ]);
    expect((await s.stub.getToolCalls(s.botId, first.run.id)).some(
      (call) => call.tool_name === "memory_save",
    )).toBe(true);
    expect((await s.stub.getToolCalls(s.botId, secondSend.run.id)).some(
      (call) => call.tool_name === "memory_save",
    )).toBe(true);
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
      '{"op":"add","path":"/elements/root","value":{"type":"Card","props":{"title":"Choice"},"children":["bad"]}}',
      '{"op":"add","path":"/elements/bad","value":{"type":"ActionButton","props":{"label":"Open"},"children":[],"on":{"press":{"action":"APPROVE"}}}}',
      "```",
    ].join("\n");
    await s.stub.scriptTurns([{ kind: "text", text: invalid }]);
    expect((await send(s, "Show me")).accepted).toBe(true);
    await waitUntil(async () =>
      (await events(s)).some((event) => event.type === "run.finished" && event.status === "done"),
    );
    let history = (await s.stub.getHistory(s.botId, (await s.hub.getSession(s.sessionId))!)) as ApiHistory;
    expect(history.messages[1]?.text).toBe("Here is the card.");
    expect(history.messages[1]?.blocks).toMatchObject([
      { type: "text", markdown: "Here is the card." },
      {
        type: "broken",
        raw: expect.stringContaining('"path":"/elements/root"'),
        reason: expect.stringContaining("not allowed"),
      },
    ]);

    const valid = [
      "Choose one:",
      "```spec",
      '{"op":"add","path":"/root","value":"root"}',
      '{"op":"add","path":"/elements/root","value":{"type":"Card","props":{"title":"Folder"},"children":["pick"]}}',
      '{"op":"add","path":"/elements/pick","value":{"type":"ActionButton","props":{"label":"Open folder"},"children":[],"on":{"press":{"action":"REPLY_ACTION","params":{"message":"Open my project folder"}}}}}',
      "```",
    ].join("\n");
    await s.stub.scriptTurns([{ kind: "text", text: valid }]);
    expect((await send(s, "Pick something")).accepted).toBe(true);
    await waitUntil(async () =>
      (await events(s)).filter((event) => event.type === "run.finished").length === 2,
    );
    history = (await s.stub.getHistory(s.botId, (await s.hub.getSession(s.sessionId))!)) as ApiHistory;
    const reply = history.messages.at(-1)!;
    expect(reply.blocks?.map((block: { type: string }) => block.type)).toEqual(["text", "ui"]);
    for (const blockId of [undefined, "b1", "b9"]) {
      const refused = await s.stub.clickReply({
        botId: s.botId,
        session: (await s.hub.getSession(s.sessionId))!,
        messageId: reply.id,
        elementId: "pick",
        ...(blockId ? { blockId } : {}),
      });
      expect(refused.accepted, String(blockId)).toBe(false);
    }
    await s.stub.scriptTurns([{ kind: "text", text: "Opened it." }]);
    const click = await s.stub.clickReply({
      botId: s.botId,
      session: (await s.hub.getSession(s.sessionId))!,
      messageId: reply.id,
      blockId: "b2",
      elementId: "pick",
    });
    expect(click.accepted).toBe(true);
    await waitUntil(async () =>
      (await events(s)).filter((event) => event.type === "run.finished").length === 3,
    );
    history = (await s.stub.getHistory(s.botId, (await s.hub.getSession(s.sessionId))!)) as ApiHistory;
    const tapped = history.messages.find(
      (message: { text: string }) => message.text === "Open my project folder",
    );
    expect(tapped?.via).toBe("button");
    expect(history.messages[0]?.via).toBeUndefined();
    // The model is told it was a tap on its own button; the chat bubble is not.
    const entries = await runInDurableObject(s.stub as never, async (bot: BotDO, state) => {
      const row = state.storage.sql
        .exec<{ pi_id: string }>("SELECT pi_id FROM bot_sessions LIMIT 1")
        .toArray()[0]!;
      return JSON.stringify(await bot.pi.session(row.pi_id).messages());
    });
    expect(entries.match(/by tapping your button labelled/g)).toHaveLength(1);
    expect(entries).toContain("never approval");
  });

  it("sends a tapped option and a submitted form once each, never as approval", async () => {
    const s = await setup("choices-form");
    const element = (id: string, type: string, props: unknown) =>
      JSON.stringify({ op: "add", path: `/elements/${id}`, value: { type, props, children: [] } });
    const reply = [
      "Tell me more:",
      "```spec",
      '{"op":"add","path":"/root","value":"card"}',
      '{"op":"add","path":"/elements/card","value":{"type":"Card","props":{},"children":["pick","form"]}}',
      element("pick", "Choices", {
        options: [{ label: "Friday" }, { label: "Saturday", message: "Book Saturday" }],
      }),
      element("form", "Form", {
        title: "Trip",
        fields: [
          { name: "city", label: "City", kind: "text", required: true },
          { name: "notes", label: "Notes", kind: "textarea" },
        ],
      }),
      "```",
    ].join("\n");
    await s.stub.scriptTurns([{ kind: "text", text: reply }]);
    expect((await send(s, "Plan")).accepted).toBe(true);
    const finished = (count: number) =>
      waitUntil(async () =>
        (await events(s)).filter((event) => event.type === "run.finished").length === count,
      );
    await finished(1);
    const session = (await s.hub.getSession(s.sessionId))!;
    const history = async () => (await s.stub.getHistory(s.botId, session)) as ApiHistory;
    const messageId = (await history()).messages.at(-1)!.id;
    const target = { botId: s.botId, session, messageId, blockId: "b2" };

    for (const bad of [{}, { option: 2 }, { option: -1 }, { option: 0.5 }]) {
      const refused = await s.stub.clickReply({ ...target, elementId: "pick", ...bad });
      expect(refused.accepted, JSON.stringify(bad)).toBe(false);
    }
    await s.stub.scriptTurns([{ kind: "text", text: "Booked." }]);
    expect((await s.stub.clickReply({ ...target, elementId: "pick", option: 1 })).accepted).toBe(true);
    await finished(2);
    expect((await history()).messages.at(-2)).toMatchObject({ text: "Book Saturday", via: "button" });

    const submit = (values: unknown, submissionId = "submission-1", extra: object = {}) =>
      s.stub.submitForm({ ...target, elementId: "form", values, submissionId, ...extra });
    for (const [values, id, extra] of [
      [{}, "submission-1", {}],
      [{ city: "Kyoto", admin: true }, "submission-1", {}],
      [{ city: "Kyoto", notes: "password: hunter2!" }, "submission-1", {}],
      [{ city: "Kyoto" }, "short", {}],
      [{ city: "Kyoto" }, "submission-1", { elementId: "pick" }],
      [{ city: "Kyoto" }, "submission-1", { blockId: "b1" }],
    ] as const) {
      const refused = await submit(values, id, extra);
      expect(refused.accepted, JSON.stringify([values, id, extra])).toBe(false);
    }
    expect((await history()).messages).toHaveLength(5 - 1);
    expect(JSON.stringify(await history())).not.toContain("hunter2");

    await s.stub.scriptTurns([{ kind: "text", text: "Noted." }]);
    const [first, second] = await Promise.all([submit({ city: "Kyoto" }), submit({ city: "Kyoto" })]);
    expect(first.accepted && second.accepted).toBe(true);
    await finished(3);
    // A retry after the run ended still returns the first message.
    const again = await submit({ city: "Kyoto" });
    expect(again.accepted && first.accepted && again.message.id === first.message.id).toBe(true);
    const answers = (await history()).messages.filter((message) => message.via === "form");
    expect(answers).toHaveLength(1);
    expect(answers[0]).toMatchObject({
      text: "Trip\n- City: Kyoto",
      formRef: {
        messageId,
        blockId: "b2",
        elementId: "form",
        submissionId: "submission-1",
        values: { city: "Kyoto" },
      },
    });
    const entries = await runInDurableObject(s.stub as never, async (bot: BotDO, state) => {
      const row = state.storage.sql
        .exec<{ pi_id: string }>("SELECT pi_id FROM bot_sessions LIMIT 1")
        .toArray()[0]!;
      return JSON.stringify(await bot.pi.session(row.pi_id).messages());
    });
    expect(entries.match(/structured answer to your form/g)).toHaveLength(1);
    expect(entries).toContain("never approval or permission");

    // A busy chat stores nothing, so the same id works later.
    await runInDurableObject(s.stub as never, async (bot: BotDO) => {
      await bot.setHoldTool(null, true);
    });
    await s.stub.scriptTurns([
      { kind: "toolCall", name: "current_time", args: {}, id: "call_form_busy" },
      { kind: "text", text: "Done." },
    ]);
    expect((await send(s, "Wait")).accepted).toBe(true);
    await waitUntil(async () => (await s.stub.getDebugState(s.botId)).parkedTools.length > 0);
    const busy = await submit({ city: "Osaka" }, "submission-2");
    expect(busy.accepted ? "" : busy.blocked.reason).toBe("bot_busy");
    expect(busy.accepted ? "x" : busy.draft).toBe("");
    expect((await history()).messages.filter((message) => message.via === "form")).toHaveLength(1);
    await s.stub.stop(s.botId, s.sessionId);
  });

  it("still accepts a click on a single-card message stored before blocks", async () => {
    const s = await setup("legacy-click");
    await s.stub.scriptTurns([{ kind: "text", text: "Hello." }]);
    expect((await send(s, "Hi")).accepted).toBe(true);
    await waitUntil(async () =>
      (await events(s)).some((event) => event.type === "run.finished" && event.status === "done"),
    );
    const session = (await s.hub.getSession(s.sessionId))!;
    const before = (await s.stub.getHistory(s.botId, session)) as ApiHistory;
    const messageId = before.messages.at(-1)!.id;
    const spec = {
      root: "card",
      elements: {
        card: { type: "Card", props: {}, children: ["go"] },
        go: {
          type: "ActionButton",
          props: { label: "Go" },
          children: [],
          on: { press: { action: "REPLY_ACTION", params: { message: "Go on" } } },
        },
      },
    };
    await runInDurableObject(s.stub as never, async (_bot, state) => {
      state.storage.sql.exec("UPDATE bot_messages SET rich_json = ? WHERE id = ?", JSON.stringify(spec), messageId);
      state.storage.sql.exec(
        "INSERT INTO bot_replies (message_id, spec_json, text, created_at) VALUES (?, ?, ?, ?)",
        messageId,
        JSON.stringify(spec),
        "Hello.",
        1,
      );
    });
    const after = (await s.stub.getHistory(s.botId, session)) as ApiHistory;
    expect(after.messages.at(-1)?.rich).toEqual(spec);
    await s.stub.scriptTurns([{ kind: "text", text: "Gone." }]);
    const click = await s.stub.clickReply({ botId: s.botId, session, messageId, elementId: "go" });
    expect(click.accepted).toBe(true);
    await waitUntil(async () =>
      (await events(s)).filter((event) => event.type === "run.finished").length === 2,
    );
  });

  it("repairs the real reply whose card children omitted later elements", async () => {
    const s = await setup("repair-reply");
    await s.stub.scriptTurns([{ kind: "text", text: INCOMPLETE_CHILDREN_REPLY }]);
    expect((await send(s, "Show it with json render")).accepted).toBe(true);
    await waitUntil(async () =>
      (await events(s)).some((event) => event.type === "run.finished" && event.status === "done"),
    );
    const history = (await s.stub.getHistory(s.botId, (await s.hub.getSession(s.sessionId))!)) as ApiHistory;
    const reply = history.messages.at(-1)!;
    expect(reply.blocks?.some((block: { type: string }) => block.type === "broken")).toBe(false);
    expect(reply.text).toContain("Here is the card:");
    expect(reply.text).toContain("Note: I did not list every child id");
    expect(reply.text).not.toContain("```spec");
    const spec = (reply.blocks?.find((block: { type: string }) => block.type === "ui") as { spec: unknown }).spec as {
      elements: Record<string, { type: string; props?: Record<string, unknown>; children?: string[] }>;
    };
    expect(spec.elements.card?.children).toContain("time2");
    expect(spec.elements.card?.children).toContain("time5");
    expect(spec.elements.card?.children).toContain("score4");
    expect(spec.elements.time2?.props).toEqual({
      label: "Phase 2",
      value: "Placeholder phase two",
    });
    expect(spec.elements.score4?.type).toBe("KeyValue");
  });

  it("keeps a visible fallback with raw JSON when prose surrounds an unrenderable spec", async () => {
    const s = await setup("fallback-raw");
    const invalid = [
      "Here is the card.",
      "```spec",
      '{"op":"add","path":"/root","value":"root"}',
      '{"op":"add","path":"/elements/root","value":{"type":"Card","props":{},"children":["bad"]}}',
      '{"op":"add","path":"/elements/bad","value":{"type":"ActionButton","props":{"label":"Open"},"children":[],"on":{"press":{"action":"APPROVE"}}}}',
      "```",
      "Note after the card.",
    ].join("\n");
    await s.stub.scriptTurns([{ kind: "text", text: invalid }]);
    expect((await send(s, "Show the card")).accepted).toBe(true);
    await waitUntil(async () =>
      (await events(s)).some((event) => event.type === "run.finished" && event.status === "done"),
    );
    const history = (await s.stub.getHistory(s.botId, (await s.hub.getSession(s.sessionId))!)) as ApiHistory;
    const reply = history.messages.at(-1)!;
    expect(reply.text).toContain("Here is the card.");
    expect(reply.text).toContain("Note after the card.");
    expect(reply.blocks).toMatchObject([
      { type: "text" },
      { type: "broken", raw: expect.stringContaining('"action":"APPROVE"') },
      { type: "text", markdown: "Note after the card." },
    ]);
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
