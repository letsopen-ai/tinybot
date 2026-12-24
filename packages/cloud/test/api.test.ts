import { describe, expect, it } from "vitest";
import { env } from "cloudflare:workers";
import { createExecutionContext, runInDurableObject } from "cloudflare:test";
import type { ApiEvent } from "@tinybots/protocol";
import { handleApi, hubErrorFrom } from "../src/api/index";
import type { HubDO } from "../src/hub-do";
import { addActiveMachine, hubStub } from "./helpers";

const TEST_ACCESS = ["test", "access"].join("-");
const TEST_REFRESH = ["test", "refresh"].join("-");

interface BotRpc {
  configureTestModel(input?: unknown): Promise<void>;
  scriptTurns(turns: readonly unknown[]): Promise<void>;
}

function botRpc(botId: string): BotRpc {
  return env.BOT.get(env.BOT.idFromName(botId)) as unknown as BotRpc;
}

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

async function waitUntil(predicate: () => Promise<boolean>, timeoutMs = 8000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await predicate()) return;
    await new Promise((resolve) => setTimeout(resolve, 15));
  }
  throw new Error(`condition not met within ${timeoutMs}ms`);
}

async function createBot(name: string, connection = true): Promise<string> {
  const created = await api("/api/bots", {
    method: "POST",
    body: JSON.stringify({ name }),
  });
  expect(created.status).toBe(201);
  const body = await json<{ bot: { id: string } }>(created);
  if (!connection) return body.bot.id;
  const configured = await api("/api/model/connections/ai_gateway", {
    method: "PUT",
    body: JSON.stringify({ gatewayId: "gateway-test", modelId: "fake-model" }),
  });
  expect(configured.status).toBe(200);
  const patched = await api(`/api/bots/${body.bot.id}`, {
    method: "PATCH",
    body: JSON.stringify({ modelConnectionId: "ai_gateway", modelId: "fake-model" }),
  });
  expect(patched.status).toBe(200);
  return body.bot.id;
}

describe("authenticated /api surface", () => {
  it("creates a bot, session, streams a turn, and returns history", async () => {
    const botId = await createBot("api-stream");
    const sessionResponse = await api(`/api/bots/${botId}/sessions`, {
      method: "POST",
      body: JSON.stringify({ title: "Tokyo flight" }),
    });
    expect(sessionResponse.status).toBe(201);
    const { session } = await json<{ session: { id: string } }>(sessionResponse);

    await runInDurableObject(botRpc(botId) as never, async (bot: unknown) => {
      await (bot as { configureTestModel: (input: unknown) => Promise<void> }).configureTestModel({
        turns: [{ kind: "text", text: "Your flight is confirmed." }],
      });
    });

    const sent = await api(`/api/bots/${botId}/sessions/${session.id}/messages`, {
      method: "POST",
      body: JSON.stringify({ text: "Check me in" }),
    });
    expect(sent.status).toBe(202);
    const sendBody = await json<{ accepted: boolean }>(sent);
    expect(sendBody.accepted).toBe(true);

    await waitUntil(async () => {
      const response = await api(`/api/bots/${botId}/events?after=0`);
      const { events } = await json<{ events: ApiEvent[] }>(response);
      return events.some((event) => event.type === "run.finished" && event.status === "done");
    });

    const historyResponse = await api(`/api/bots/${botId}/sessions/${session.id}/messages`);
    expect(historyResponse.status).toBe(200);
    const history = await json<{
      messages: Array<{ role: string; text: string }>;
      activeRun: unknown;
    }>(historyResponse);
    expect(history.messages.map((message) => message.role)).toEqual(["user", "assistant"]);
    expect(history.messages[1]?.text).toBe("Your flight is confirmed.");
    expect(history.activeRun).toBeNull();

    const single = await api(`/api/bots/${botId}`);
    const singleBody = await json<{ bot: { activeRuns: unknown[]; name: string } }>(single);
    expect(singleBody.bot.name).toBe("api-stream");
    expect(singleBody.bot.activeRuns).toEqual([]);

    const model = await api(`/api/bots/${botId}/model`);
    const modelBody = await json<{
      connection: { kind: string; status: string; config: { gatewayId: string } };
    }>(model);
    expect(modelBody.connection.kind).toBe("ai_gateway");
    expect(modelBody.connection.status).toBe("ready");
    expect(modelBody.connection.config.gatewayId).toBe("gateway-test");

    await waitUntil(async () => {
      const hub = hubStub("hub") as unknown as HubDO;
      void hub;
      const stub = hubStub("hub");
      const summary = await stub.sumUsage({ botId });
      return summary.recordCount > 0;
    });
  });

  it("accepts and stores a 20,000 character message", async () => {
    const botId = await createBot("api-long");
    const sessionResponse = await api(`/api/bots/${botId}/sessions`, {
      method: "POST",
      body: JSON.stringify({ title: "Long message" }),
    });
    expect(sessionResponse.status).toBe(201);
    const { session } = await json<{ session: { id: string } }>(sessionResponse);
    await runInDurableObject(botRpc(botId) as never, async (bot: unknown) => {
      await (bot as { configureTestModel: (input: unknown) => Promise<void> }).configureTestModel({
        turns: [{ kind: "text", text: "Noted." }],
      });
    });
    const text = "a".repeat(20_000);
    const sent = await api(`/api/bots/${botId}/sessions/${session.id}/messages`, {
      method: "POST",
      body: JSON.stringify({ text, clientId: "long-message-1", timeZone: "UTC" }),
    });
    expect(sent.status).toBe(202);
    expect((await json<{ accepted: boolean }>(sent)).accepted).toBe(true);
    await waitUntil(async () => {
      const history = await json<{ messages: Array<{ role: string }> }>(
        await api(`/api/bots/${botId}/sessions/${session.id}/messages`),
      );
      return history.messages.some((message) => message.role === "assistant");
    });
    const history = await json<{ messages: Array<{ text: string }> }>(
      await api(`/api/bots/${botId}/sessions/${session.id}/messages`),
    );
    expect(history.messages[0]?.text).toBe(text);
    expect(history.messages[0]?.text.length).toBe(20_000);
  });

  it("blocks before a run when no connection is configured and keeps the draft", async () => {
    const botId = await createBot("api-blocked", false);
    const sessionResponse = await api(`/api/bots/${botId}/sessions`, {
      method: "POST",
      body: JSON.stringify({ title: "Chat" }),
    });
    const { session } = await json<{ session: { id: string } }>(sessionResponse);
    const sent = await api(`/api/bots/${botId}/sessions/${session.id}/messages`, {
      method: "POST",
      body: JSON.stringify({ text: "Hello?" }),
    });
    expect(sent.status).toBe(409);
    const body = await json<{
      accepted: boolean;
      draft: string;
      blocked: { reason: string; nothingRan: boolean; recovery: string };
    }>(sent);
    expect(body.accepted).toBe(false);
    expect(body.draft).toBe("Hello?");
    expect(body.blocked.reason).toBe("no_connection");
    expect(body.blocked.nothingRan).toBe(true);
    expect(body.blocked.recovery).toBe("Open Model");

    const history = await json<{ messages: unknown[] }>(
      await api(`/api/bots/${botId}/sessions/${session.id}/messages`),
    );
    expect(history.messages).toEqual([]);
    const events = await json<{ events: ApiEvent[] }>(
      await api(`/api/bots/${botId}/events?after=0`),
    );
    expect(events.events.some((event) => event.type === "run.started")).toBe(false);
    expect(events.events.some((event) => event.type === "run.blocked")).toBe(true);
  });

  it("stores ChatGPT tokens encrypted and lists every connection without secrets", async () => {
    const list = await json<{ connections: Array<{ id: string; kind: string }> }>(
      await api("/api/model/connections"),
    );
    expect(list.connections.map((connection) => connection.kind)).toEqual([
      "ai_gateway",
      "chatgpt_legacy",
      "custom_openai",
      "opencode_go",
      "openrouter",
    ]);

    const stored = await api("/api/model/connections/chatgpt_legacy", {
      method: "PUT",
      body: JSON.stringify({
        accessToken: TEST_ACCESS,
        refreshToken: TEST_REFRESH,
        accountId: "acct_test",
        modelId: "gpt-5.6-luna",
        expiresAt: Date.now() + 3_600_000,
      }),
    });
    expect(stored.status).toBe(200);
    const storedBody = await json<{
      connection: { status: string; hasSecret: boolean; config: Record<string, unknown> };
    }>(stored);
    expect(storedBody.connection.status).toBe("connected");
    expect(storedBody.connection.hasSecret).toBe(true);
    expect(JSON.stringify(storedBody)).not.toContain("access-token");
    expect(JSON.stringify(storedBody)).not.toContain("refresh-token");

    const custom = await api("/api/model/connections/custom_openai", {
      method: "PUT",
      body: JSON.stringify({ baseUrl: "https://llm.example.com/v1", modelId: "sample-model" }),
    });
    const customBody = await json<{ connection: { status: string; config: { baseUrl: string } } }>(
      custom,
    );
    expect(customBody.connection.status).toBe("key_stored");
    expect(customBody.connection.config.baseUrl).toBe("https://llm.example.com/v1");

    const insecure = await api("/api/model/connections/custom_openai", {
      method: "PUT",
      body: JSON.stringify({ baseUrl: "http://llm.example.com/v1", modelId: "sample-model" }),
    });
    expect(insecure.status).toBe(400);

    const cleared = await api("/api/model/connections/chatgpt_legacy", { method: "DELETE" });
    const clearedBody = await json<{ connection: { status: string; hasSecret: boolean } }>(cleared);
    expect(clearedBody.connection.status).toBe("not_configured");
    expect(clearedBody.connection.hasSecret).toBe(false);
  });


  it("returns the right 400/404 codes for bot validation and unknown ids", async () => {
    const botId = await createBot("api-errors");
    const badTheme = await api(`/api/bots/${botId}`, {
      method: "PATCH",
      body: JSON.stringify({ themeColor: "blue" }),
    });
    expect(badTheme.status).toBe(400);
    expect((await json<{ error: { code: string } }>(badTheme)).error.code).toBe(
      "invalid_theme_color",
    );

    const badAvatar = await api(`/api/bots/${botId}`, {
      method: "PATCH",
      body: JSON.stringify({ avatar: "green" }),
    });
    expect(badAvatar.status).toBe(400);
    expect((await json<{ error: { code: string } }>(badAvatar)).error.code).toBe(
      "invalid_bot_avatar",
    );
    const ink = await api(`/api/bots/${botId}`, {
      method: "PATCH",
      body: JSON.stringify({ avatar: "obsidian" }),
    });
    expect(ink.status).toBe(200);
    expect((await json<{ bot: { avatar: string } }>(ink)).bot.avatar).toBe("obsidian");

    const blossom = await api(`/api/bots/${botId}`, {
      method: "PATCH",
      body: JSON.stringify({ themeColor: "blossom", avatar: "auto" }),
    });
    expect(blossom.status).toBe(200);
    const blossomBot = (await json<{ bot: { themeColor: string; avatar: string } }>(blossom)).bot;
    expect(blossomBot.themeColor).toBe("blossom");
    expect(blossomBot.avatar).toBe("auto");
    const blossomRead = await api(`/api/bots/${botId}`);
    expect((await json<{ bot: { themeColor: string } }>(blossomRead)).bot.themeColor).toBe("blossom");

    const createdBlossom = await api("/api/bots", {
      method: "POST",
      body: JSON.stringify({ name: "Petal", themeColor: "blossom", avatar: "auto" }),
    });
    expect(createdBlossom.status).toBe(201);
    expect(
      (await json<{ bot: { themeColor: string } }>(createdBlossom)).bot.themeColor,
    ).toBe("blossom");

    const unknown = await api("/api/bots/bot_missing", {
      method: "PATCH",
      body: JSON.stringify({ name: "Missing" }),
    });
    expect(unknown.status).toBe(404);
    expect((await json<{ error: { code: string } }>(unknown)).error.code).toBe("bot_not_found");

  });

  it("maps Hub errors that lost their class across RPC", () => {
    const plain = Object.assign(new Error("model connection missing does not exist"), {
      code: "model_connection_not_found",
    });
    expect(hubErrorFrom(plain)).toEqual({
      code: "model_connection_not_found",
      message: "model connection missing does not exist",
      status: 404,
    });
    expect(hubErrorFrom(new Error("bot b1 does not exist"))?.status).toBe(404);
    expect(hubErrorFrom(new Error("unsupported model connection kind"))?.status).toBe(400);
    expect(hubErrorFrom(new Error("unexpected internal detail"))).toBeNull();
  });

  it("patches a pinned machine and renames or deletes sessions", async () => {
    const botId = await createBot("api-sessions");
    const machine = await addActiveMachine(hubStub("hub"), {
      id: "m_api_pin",
      name: "mbp-pin",
      bots: null,
    });
    const pinned = await api(`/api/bots/${botId}`, {
      method: "PATCH",
      body: JSON.stringify({ pinnedMachineId: machine.id }),
    });
    expect(pinned.status).toBe(200);
    expect((await json<{ bot: { pinnedMachineId: string | null } }>(pinned)).bot.pinnedMachineId).toBe(
      machine.id,
    );
    const unpinned = await api(`/api/bots/${botId}`, {
      method: "PATCH",
      body: JSON.stringify({ pinnedMachineId: null }),
    });
    expect((await json<{ bot: { pinnedMachineId: string | null } }>(unpinned)).bot.pinnedMachineId).toBeNull();

    const created = await json<{ session: { id: string; title: string } }>(
      await api(`/api/bots/${botId}/sessions`, {
        method: "POST",
        body: JSON.stringify({}),
      }),
    );
    expect(created.session.title).toBe("New chat");
    const renamed = await api(`/api/bots/${botId}/sessions/${created.session.id}`, {
      method: "PATCH",
      body: JSON.stringify({ title: "Renamed" }),
    });
    expect((await json<{ session: { title: string } }>(renamed)).session.title).toBe("Renamed");
    const deleted = await api(`/api/bots/${botId}/sessions/${created.session.id}`, {
      method: "DELETE",
    });
    expect(deleted.status).toBe(200);
    const sessions = await json<{ sessions: Array<{ id: string }> }>(
      await api(`/api/bots/${botId}/sessions`),
    );
    expect(sessions.sessions.some((session) => session.id === created.session.id)).toBe(false);
  });


  it("round-trips No computer distinctly from unset and switches back to a computer", async () => {
    const botId = await createBot("api-no-computer");
    const machine = await addActiveMachine(hubStub("hub"), {
      id: "m_api_no_computer",
      name: "no-pc",
      bots: null,
    });
    const initial = await json<{ bot: { computerMode: string; pinnedMachineId: string | null } }>(
      await api(`/api/bots/${botId}`),
    );
    expect(initial.bot.computerMode).toBe("auto");
    expect(initial.bot.pinnedMachineId).toBeNull();

    const noComputer = await api(`/api/bots/${botId}`, {
      method: "PATCH",
      body: JSON.stringify({ computerMode: "none" }),
    });
    expect(noComputer.status).toBe(200);
    const none = await json<{ bot: { computerMode: string; pinnedMachineId: string | null } }>(
      noComputer,
    );
    expect(none.bot.computerMode).toBe("none");
    expect(none.bot.pinnedMachineId).toBeNull();

    const pinned = await api(`/api/bots/${botId}`, {
      method: "PATCH",
      body: JSON.stringify({ pinnedMachineId: machine.id }),
    });
    expect(pinned.status).toBe(200);
    const chosen = await json<{ bot: { computerMode: string; pinnedMachineId: string | null } }>(
      pinned,
    );
    expect(chosen.bot.computerMode).toBe("auto");
    expect(chosen.bot.pinnedMachineId).toBe(machine.id);

    const unpinned = await api(`/api/bots/${botId}`, {
      method: "PATCH",
      body: JSON.stringify({ computerMode: "auto", pinnedMachineId: null }),
    });
    expect(unpinned.status).toBe(200);
    const auto = await json<{ bot: { computerMode: string; pinnedMachineId: string | null } }>(
      unpinned,
    );
    expect(auto.bot.computerMode).toBe("auto");
    expect(auto.bot.pinnedMachineId).toBeNull();

    const invalid = await api(`/api/bots/${botId}`, {
      method: "PATCH",
      body: JSON.stringify({ computerMode: "off" }),
    });
    expect(invalid.status).toBe(400);
  });
  it("titles a New chat from its first message without a model call", async () => {
    const botId = await createBot("api-title");
    const created = await json<{ session: { id: string } }>(
      await api(`/api/bots/${botId}/sessions`, {
        method: "POST",
        body: JSON.stringify({}),
      }),
    );
    await runInDurableObject(botRpc(botId) as never, async (bot: unknown) => {
      await (bot as { configureTestModel: (input: unknown) => Promise<void> }).configureTestModel({
        turns: [{ kind: "text", text: "Planned." }],
      });
    });
    const sent = await api(`/api/bots/${botId}/sessions/${created.session.id}/messages`, {
      method: "POST",
      body: JSON.stringify({ text: "Plan a Tokyo trip" }),
    });
    expect(sent.status).toBe(202);
    const sessions = await json<{ sessions: Array<{ id: string; title: string }> }>(
      await api(`/api/bots/${botId}/sessions`),
    );
    expect(sessions.sessions.find((session) => session.id === created.session.id)?.title).toBe(
      "Plan a Tokyo trip",
    );
    await waitUntil(async () => {
      const history = await json<{ lastSeq: number; messages: Array<{ role: string }> }>(
        await api(`/api/bots/${botId}/sessions/${created.session.id}/messages`),
      );
      expect(history.lastSeq).toBeGreaterThan(0);
      return history.messages.some((message) => message.role === "assistant");
    });
  });

  it("refuses to delete a session with the active run", async () => {
    const botId = await createBot("api-delete-active");
    const created = await json<{ session: { id: string } }>(
      await api(`/api/bots/${botId}/sessions`, {
        method: "POST",
        body: JSON.stringify({ title: "Active" }),
      }),
    );
    await runInDurableObject(botRpc(botId) as never, async (bot: unknown) => {
      await (bot as { configureTestModel: (input: unknown) => Promise<void> }).configureTestModel({
        holdTool: true,
        turns: [
          { kind: "toolCall", name: "current_time", args: {}, id: "call_delete_active" },
          { kind: "text", text: "Done." },
        ],
      });
    });
    expect(
      (await api(`/api/bots/${botId}/sessions/${created.session.id}/messages`, {
        method: "POST",
        body: JSON.stringify({ text: "Stay active" }),
      })).status,
    ).toBe(202);
    await waitUntil(async () => {
      const bot = await json<{ bot: { activeRuns: unknown[] } }>(await api(`/api/bots/${botId}`));
      return bot.bot.activeRuns.length > 0;
    });
    const refused = await api(`/api/bots/${botId}/sessions/${created.session.id}`, {
      method: "DELETE",
    });
    expect(refused.status).toBe(409);
    expect((await json<{ error: { code: string } }>(refused)).error.code).toBe("session_busy");
    await api(`/api/bots/${botId}/sessions/${created.session.id}/stop`, { method: "POST" });
  });

  it("runs two chats of one bot concurrently and stops only the requested chat", async () => {
    const botId = await createBot("api-busy");
    const first = await json<{ session: { id: string } }>(
      await api(`/api/bots/${botId}/sessions`, {
        method: "POST",
        body: JSON.stringify({ title: "First" }),
      }),
    );
    const second = await json<{ session: { id: string } }>(
      await api(`/api/bots/${botId}/sessions`, {
        method: "POST",
        body: JSON.stringify({ title: "Second" }),
      }),
    );
    await runInDurableObject(botRpc(botId) as never, async (bot: unknown) => {
      await (bot as { configureTestModel: (input: unknown) => Promise<void> }).configureTestModel({
        holdTool: true,
        turns: [
          { kind: "toolCall", name: "current_time", args: {}, id: "call_api_busy_a" },
          { kind: "toolCall", name: "current_time", args: {}, id: "call_api_busy_b" },
          { kind: "text", text: "Done." },
        ],
      });
    });
    const firstSend = await api(`/api/bots/${botId}/sessions/${first.session.id}/messages`, {
      method: "POST",
      body: JSON.stringify({ text: "Run long" }),
    });
    expect(firstSend.status).toBe(202);
    await waitUntil(async () => {
      const events = await json<{ events: ApiEvent[] }>(
        await api(`/api/bots/${botId}/events?after=0`),
      );
      return events.events.some((event) => event.type === "run.started");
    });
    // A second submit in the same chat is refused with the active run.
    await new Promise((resolve) => setTimeout(resolve, 100));
    const sameChat = await api(`/api/bots/${botId}/sessions/${first.session.id}/messages`, {
      method: "POST",
      body: JSON.stringify({ text: "Me too" }),
    });
    expect(sameChat.status).toBe(409);
    const sameChatBody = await json<{
      blocked: { reason: string; activeRun?: { sourceSessionId: string } };
    }>(sameChat);
    expect(sameChatBody.blocked.reason).toBe("bot_busy");
    expect(sameChatBody.blocked.activeRun?.sourceSessionId).toBe(first.session.id);

    // Another chat of the same bot starts its own run.
    const secondSend = await api(`/api/bots/${botId}/sessions/${second.session.id}/messages`, {
      method: "POST",
      body: JSON.stringify({ text: "Work in parallel" }),
    });
    expect(secondSend.status).toBe(202);
    await waitUntil(async () => {
      const bot = await json<{ bot: { activeRuns: Array<{ sessionId: string }> } }>(
        await api(`/api/bots/${botId}`),
      );
      return bot.bot.activeRuns.length === 2;
    });

    const stop = await api(`/api/bots/${botId}/sessions/${second.session.id}/stop`, {
      method: "POST",
    });
    expect(await json<{ stopped: boolean }>(stop)).toEqual(
      expect.objectContaining({ stopped: true }),
    );
    await waitUntil(async () => {
      const bot = await json<{ bot: { activeRuns: Array<{ sessionId: string }> } }>(
        await api(`/api/bots/${botId}`),
      );
      return (
        bot.bot.activeRuns.length === 1 &&
        bot.bot.activeRuns[0]?.sessionId === first.session.id
      );
    });
    await api(`/api/bots/${botId}/sessions/${first.session.id}/stop`, { method: "POST" });
  });
});
