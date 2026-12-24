import { afterEach, describe, expect, it } from "vitest";
import { createAppStore, type AppStore } from "../src/lib/store";
import type { ApiBot } from "@tinybots/protocol";
import { FakeLiveServer } from "./fake-live";

const stores: AppStore[] = [];

afterEach(() => {
  for (const store of stores.splice(0)) store.destroy();
  localStorage.clear();
});

function memoryStorage() {
  const data = new Map<string, string>();
  return {
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => {
      data.set(key, value);
    },
    removeItem: (key: string) => {
      data.delete(key);
    },
  };
}

async function waitFor(predicate: () => boolean, timeoutMs = 1500): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return;
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  throw new Error("condition not met");
}

function readyServer(): FakeLiveServer {
  const server = new FakeLiveServer();
  server.connections[0] = {
    ...server.connections[0]!,
    status: "ready",
    config: { gatewayId: "gw", modelId: "fake-model" },
  };
  return server;
}

function addBot(server: FakeLiveServer, id: string, name: string, autoReply = true): void {
  server.bots.push({
    id,
    name,
    themeColor: "apricot",
    personality: "Warm and concise.",
    soul: `You are ${name}.`,
    modelConnectionId: "ai_gateway",
    modelId: "fake-model",
    autoMemory: true,
    computerMode: "auto",
    pinnedMachineId: null,
    createdAt: 1,
    updatedAt: 1,
  });
  server.sessions.set(id, [
    {
      id: `sess_${id}`,
      botId: id,
      title: "Chat",
      lastOpenedAt: 1,
      createdAt: 1,
      updatedAt: 1,
    },
  ]);
  server.messages.set(`sess_${id}`, []);
  if (!autoReply) server.config.autoReply = false;
}

async function openStore(server: FakeLiveServer): Promise<AppStore> {
  const store = createAppStore({ transport: server, storage: memoryStorage() });
  stores.push(store);
  await waitFor(() => store.getState().auth === "ready");
  return store;
}

describe("single app event connection", () => {
  it("uses one stream with zero bots and keeps it when bots are created", async () => {
    const server = readyServer();
    const store = await openStore(server);
    expect(store.getState().bots).toEqual([]);
    expect(server.streamConnections).toBe(1);

    store.createBot({ name: "First", theme: "apricot", connectionId: "gateway" });
    await waitFor(() => store.getState().bots.length === 1);
    expect(server.streamConnections).toBe(1);

    store.createBot({ name: "Second", theme: "mint-deep", connectionId: "gateway" });
    await waitFor(() => store.getState().bots.length === 2);
    expect(server.streamConnections).toBe(1);
  });

  it("streams several chats of different bots at once on that one connection", async () => {
    const server = readyServer();
    server.config.autoReply = false;
    addBot(server, "bot_1", "Sunny");
    addBot(server, "bot_2", "Pip");
    const store = await openStore(server);
    expect(server.streamConnections).toBe(1);

    store.setDraft("sess_bot_1", "One");
    store.setDraft("sess_bot_2", "Two");
    store.sendMessage("One", "sess_bot_1");
    store.sendMessage("Two", "sess_bot_2");
    await waitFor(
      () =>
        store.getState().sessions.find((session) => session.id === "sess_bot_1")?.run?.id !==
          undefined &&
        store.getState().sessions.find((session) => session.id === "sess_bot_2")?.run?.id !==
          undefined,
    );
    const runA = store.getState().sessions.find((session) => session.id === "sess_bot_1")!.run!.id;
    const runB = store.getState().sessions.find((session) => session.id === "sess_bot_2")!.run!.id;
    server.emit("bot_1", {
      type: "run.delta",
      sessionId: "sess_bot_1",
      runId: runA,
      text: "Part A",
    });
    server.emit("bot_2", {
      type: "run.delta",
      sessionId: "sess_bot_2",
      runId: runB,
      text: "Part B",
    });
    await waitFor(
      () =>
        store.getState().sessions.find((session) => session.id === "sess_bot_1")?.streamText ===
          "Part A" &&
        store.getState().sessions.find((session) => session.id === "sess_bot_2")?.streamText ===
          "Part B",
    );
    server.completeReply("bot_1", "sess_bot_1", runA, "Part A done");
    server.completeReply("bot_2", "sess_bot_2", runB, "Part B done");
    await waitFor(
      () =>
        store.getState().sessions.every((session) => session.run === null) &&
        store.getState().sessions.every((session) =>
          session.messages.some((message) => message.role === "assistant"),
        ),
    );
    expect(
      store.getState().sessions.find((session) => session.id === "sess_bot_1")?.messages.at(-1)
        ?.text,
    ).toBe("Part A done");
    expect(
      store.getState().sessions.find((session) => session.id === "sess_bot_2")?.messages.at(-1)
        ?.text,
    ).toBe("Part B done");
    expect(server.streamConnections).toBe(1);
  });

  it("reconnects mid-reply, restores exact text, and keeps the reconnecting flag accurate", async () => {
    const server = readyServer();
    server.config.autoReply = false;
    addBot(server, "bot_1", "Sunny");
    const store = await openStore(server);
    expect(store.getState().reconnecting).toBe(false);

    store.setDraft("sess_bot_1", "Hello");
    store.sendMessage("Hello", "sess_bot_1");
    await waitFor(() => store.getState().sessions[0]?.run?.id !== undefined);
    const runId = store.getState().sessions[0]!.run!.id;
    server.emit("bot_1", {
      type: "run.delta",
      sessionId: "sess_bot_1",
      runId,
      text: "Partial",
    });
    await waitFor(() => store.getState().sessions[0]?.streamText === "Partial");

    server.simulateDisconnect();
    expect(store.getState().reconnecting).toBe(true);
    // The rest of the reply arrives while the socket is closed.
    server.completeReply("bot_1", "sess_bot_1", runId, "Partial reply text.");
    expect(store.getState().sessions[0]?.streamText).toBe("Partial");

    server.simulateReconnect();
    await waitFor(() => store.getState().reconnecting === false);
    expect(store.getState().sessions[0]?.streamText).toBeUndefined();
    const assistant = store
      .getState()
      .sessions[0]!.messages.filter((message) => message.role === "assistant");
    expect(assistant.map((message) => message.text)).toEqual(["Partial reply text."]);
    expect(server.streamConnections).toBe(1);
  });

  it("adds and removes bots from app events without reconnecting", async () => {
    const server = readyServer();
    const store = await openStore(server);
    expect(server.streamConnections).toBe(1);

    const bot: ApiBot = {
      id: "bot_live",
      name: "Live",
      themeColor: "blossom",
      personality: "New bot",
      soul: "Live soul",
      modelConnectionId: "ai_gateway",
      modelId: "fake-model",
      autoMemory: true,
      computerMode: "auto",
      pinnedMachineId: null,
      createdAt: 2,
      updatedAt: 2,
    };
    server.sessions.set("bot_live", [
      {
        id: "sess_live",
        botId: "bot_live",
        title: "New chat",
        lastOpenedAt: 2,
        createdAt: 2,
        updatedAt: 2,
      },
    ]);
    server.messages.set("sess_live", []);
    server.emitApp({ type: "bot.created", at: Date.now(), bot });
    await waitFor(() => store.getState().bots.some((candidate) => candidate.id === "bot_live"));
    expect(store.getState().bots[0]?.name).toBe("Live");
    expect(store.getState().activeBotId).toBe("bot_live");
    expect(store.getState().sessions[0]?.id).toBe("sess_live");

    server.emitApp({ type: "bot.deleted", at: Date.now(), botId: "bot_live" });
    await waitFor(() => store.getState().bots.length === 0);
    expect(store.getState().activeBotId).toBe("");
    expect(store.getState().sessions).toEqual([]);
    expect(server.streamConnections).toBe(1);
  });

  it("adopts a bot created while away from the reconnect app state snapshot", async () => {
    const server = readyServer();
    const store = await openStore(server);
    expect(store.getState().bots).toEqual([]);

    addBot(server, "bot_away", "Away");
    server.simulateDisconnect();
    server.simulateReconnect();
    await waitFor(() => store.getState().bots.some((bot) => bot.id === "bot_away"));
    await waitFor(() => store.getState().sessions.some((session) => session.id === "sess_bot_away"));
    expect(store.getState().activeBotId).toBe("bot_away");
    expect(store.getState().openSessionByBot.bot_away).toBe("sess_bot_away");
    expect(store.getState().reconnecting).toBe(false);
  });
});
