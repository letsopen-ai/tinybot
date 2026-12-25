import { afterEach, describe, expect, it, vi } from "vitest";
import { createAppStore, type AppStore } from "../src/lib/store";
import { FakeLiveServer } from "./fake-live";

vi.mock("@simplewebauthn/browser", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@simplewebauthn/browser")>()),
  startAuthentication: vi.fn(async () => ({ id: "credential-id" })),
}));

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

function serverWithBot() {
  const server = new FakeLiveServer();
  server.connections[0] = {
    ...server.connections[0]!,
    status: "ready",
    config: { gatewayId: "gw", modelId: "fake-model" },
  };
  server.bots.push({
    id: "bot_1",
    name: "Sunny",
    themeColor: "apricot",
    personality: "Warm and concise.",
    soul: "You are Sunny, a helpful personal assistant.",
    modelConnectionId: "ai_gateway",
    modelId: "fake-model",
    autoMemory: true,
    computerMode: "auto",
    pinnedMachineId: null,
    createdAt: 1,
    updatedAt: 1,
  });
  const session = {
    id: "sess_1",
    botId: "bot_1",
    title: "Hello",
    lastOpenedAt: 1,
    createdAt: 1,
    updatedAt: 1,
  };
  server.sessions.set("bot_1", [session]);
  server.messages.set("sess_1", []);
  return { server, session };
}

function testMachine(id = "mac_1", name = "MacBook Pro") {
  return {
    id,
    name,
    state: "active" as const,
    platform: "macos" as const,
    bots: null,
    toolsHash: null,
    tools: [],
    paused: false,
    nodeVersion: "0.1.0",
    online: true,
    lastSeen: Date.now(),
    createdAt: 1,
    updatedAt: 1,
  };
}

async function liveStore(server: FakeLiveServer, storage = memoryStorage()) {
  const store = createAppStore({ transport: server, storage });
  stores.push(store);
  await waitFor(() => store.getState().auth === "ready");
  return store;
}

describe("live store", () => {
  it("enters the sign-in state on 401 and loads no demo data", async () => {
    const server = new FakeLiveServer();
    server.config.auth401 = true;
    const store = createAppStore({ transport: server, storage: memoryStorage() });
    stores.push(store);
    await waitFor(() => store.getState().auth === "signin");
    expect(store.getState().auth).toBe("signin");
    expect(store.getState().bots).toEqual([]);
    expect(store.getState().sessions).toEqual([]);
  });

  it("creates the first bot and chat, sends clientId and timeZone, and streams reply events", async () => {
    const server = new FakeLiveServer();
    server.connections[0] = {
      ...server.connections[0]!,
      status: "ready",
      config: { gatewayId: "gw", modelId: "fake-model" },
    };
    server.config.autoReply = false;
    const store = await liveStore(server);
    expect(store.getState().auth).toBe("ready");
    expect(store.getState().bots).toEqual([]);

    store.createBot({ name: "Sunny", theme: "apricot", connectionId: "gateway" });
    await waitFor(() => store.getState().bots.length === 1 && store.getState().sessions.length === 1);
    const bot = store.getState().bots[0]!;
    const session = store.getState().sessions[0]!;
    expect(bot.theme).toBe("apricot");
    expect(session.title).toBe("New chat");
    expect(store.getState().activeBotId).toBe(bot.id);

    store.setDraft(session.id, "Hello from Tokyo");
    store.sendMessage("Hello from Tokyo", session.id);
    await waitFor(() =>
      store.getState().sessions[0]?.messages.some((message) => message.role === "user") === true,
    );
    const sendCall = server.calls.find((call) => call.method === "sendMessage");
    expect(sendCall).toBeTruthy();
    const body = sendCall!.args[2] as { text: string; clientId?: string; timeZone?: string };
    expect(body.text).toBe("Hello from Tokyo");
    expect(body.clientId).toMatch(/.+/);
    expect(typeof body.timeZone).toBe("string");
    expect(store.getState().sessions[0]?.draft).toBe("");
    expect(store.getState().bots[0]?.run?.live).toBe(true);

    server.emit(bot.id, {
      type: "run.delta",
      sessionId: session.id,
      runId: store.getState().bots[0]!.run!.id,
      text: "Hello",
    });
    await waitFor(() => store.getState().sessions[0]?.streamText === "Hello");
    // Replaying the same sequence must not duplicate text.
    const duplicate = server.events.get(bot.id)!.at(-1)!;
    server.deliverDuplicate(bot.id, duplicate);
    expect(store.getState().sessions[0]?.streamText).toBe("Hello");

    server.emit(bot.id, {
      type: "run.delta",
      sessionId: session.id,
      runId: store.getState().bots[0]!.run!.id,
      text: " from the Hub.",
    });
    await waitFor(() => store.getState().sessions[0]?.streamText === "Hello from the Hub.");
    server.completeReply(bot.id, session.id, store.getState().bots[0]!.run!.id, "Hello from the Hub.");
    await waitFor(() => store.getState().bots[0]?.run === null);
    expect(store.getState().sessions[0]?.streamText).toBeUndefined();
    expect(store.getState().sessions[0]?.messages.at(-1)?.text).toBe("Hello from the Hub.");

    // Reload with a fresh store and same storage sees the same history from the Hub.
    const reloaded = await liveStore(server);
    expect(reloaded.getState().bots.map((entry) => entry.name)).toEqual(["Sunny"]);
    await waitFor(() => reloaded.getState().sessions[0]?.loaded === true);
    expect(reloaded.getState().sessions[0]?.messages.map((message) => message.text)).toEqual([
      "Hello from Tokyo",
      "Hello from the Hub.",
    ]);
  });

  it("keeps drafts per session across reload and failed sends, and preserves blocked sends", async () => {
    const { server, session } = serverWithBot();
    const storage = memoryStorage();
    server.config.failSend = true;
    const store = await liveStore(server, storage);
    store.setDraft(session.id, "draft survives");
    expect(store.getState().sessions[0]?.draft).toBe("draft survives");

    store.sendMessage("draft survives", session.id);
    await waitFor(() => store.getState().sessions[0]?.sending === false);
    expect(store.getState().sessions[0]?.draft).toBe("draft survives");
    expect(store.getState().toast).toContain("Network error");

    const reloaded = await liveStore(server, storage);
    expect(reloaded.getState().sessions[0]?.draft).toBe("draft survives");

    server.config.failSend = false;
    server.config.nextBlocked = {
      reason: "chatgpt_expired",
      message: "Your ChatGPT connection expired. Reconnect ChatGPT in Settings → Model, then send again.",
      recovery: "Open Model",
      nothingRan: true,
    };
    reloaded.sendMessage("draft survives", session.id);
    await waitFor(() => reloaded.getState().sessions[0]?.blocked === true);
    expect(reloaded.getState().sessions[0]?.draft).toBe("draft survives");
    expect(reloaded.getState().sessions[0]?.blockedResult?.reason).toBe("chatgpt_expired");
  });

  it("surfaces failed and stopped outcomes and retries with the retained message", async () => {
    const { server } = serverWithBot();
    server.config.autoReply = false;
    const store = await liveStore(server);
    store.sendMessage("First try", "sess_1");
    await waitFor(() => store.getState().bots[0]?.run !== null);
    const run = store.getState().bots[0]!.run!;
    server.stop("bot_1", "sess_1");
    await waitFor(() => store.getState().bots[0]?.run === null);
    const stopped = store.getState().sessions[0]!.messages.find((message) => message.role === "user")!;
    expect(stopped.outcome?.status).toBe("stopped");

    store.retryMessage("sess_1", stopped.id);
    await waitFor(() => server.calls.filter((call) => call.method === "sendMessage").length === 2);
    const retryCall = server.calls.filter((call) => call.method === "sendMessage")[1]!;
    expect((retryCall.args[2] as { text: string }).text).toBe("First try");
    server.pause("bot_1", "sess_1");
    await waitFor(() => store.getState().bots[0]?.run?.paused === true);
    server.resume("bot_1", "sess_1");
    await waitFor(() => store.getState().bots[0]?.run?.paused === false);
    server.completeReply("bot_1", "sess_1", run.id, "Done later.");
  });

  it("runs two chats of one bot in parallel and scopes status, streaming and stop per chat", async () => {
    const { server } = serverWithBot();
    server.sessions.get("bot_1")!.push({
      id: "sess_2",
      botId: "bot_1",
      title: "Second chat",
      lastOpenedAt: 2,
      createdAt: 2,
      updatedAt: 2,
    });
    server.messages.set("sess_2", []);
    server.config.autoReply = false;
    const store = await liveStore(server);

    store.sendMessage("Work in A", "sess_1");
    await waitFor(
      () => store.getState().sessions.find((item) => item.id === "sess_1")?.run !== null,
    );
    const runA = store.getState().sessions.find((item) => item.id === "sess_1")!.run!;

    // Switching to chat B finds an idle chat, not the bot's run from chat A.
    store.selectSession("sess_2");
    const second = store.getState().sessions.find((item) => item.id === "sess_2")!;
    expect(second.run).toBeNull();
    expect(second.streamText).toBeUndefined();
    expect(store.getState().bots[0]?.run?.id).toBe(runA.id);

    // Chat B can start its own run while A is still running.
    store.sendMessage("Work in B", "sess_2");
    await waitFor(
      () => store.getState().sessions.find((item) => item.id === "sess_2")?.run !== null,
    );
    const runB = store.getState().sessions.find((item) => item.id === "sess_2")!.run!;
    expect(runB.id).not.toBe(runA.id);
    expect(
      server.activeRunsForBot("bot_1").map((run) => run.id).sort(),
    ).toEqual([runA.id, runB.id].sort());

    server.emit("bot_1", {
      type: "run.delta",
      sessionId: "sess_1",
      runId: runA.id,
      text: "A chunk",
    });
    server.emit("bot_1", {
      type: "run.delta",
      sessionId: "sess_2",
      runId: runB.id,
      text: "B chunk",
    });
    await waitFor(
      () =>
        store.getState().sessions.find((item) => item.id === "sess_1")?.streamText ===
          "A chunk" &&
        store.getState().sessions.find((item) => item.id === "sess_2")?.streamText === "B chunk",
    );

    // Pausing A leaves B running.
    store.pauseRun("sess_1");
    await waitFor(
      () => store.getState().sessions.find((item) => item.id === "sess_1")?.run?.paused === true,
    );
    expect(store.getState().sessions.find((item) => item.id === "sess_2")?.run?.paused).toBe(false);

    // Stopping A does not stop B or clear B's stream.
    store.stopRun("sess_1");
    await waitFor(
      () => store.getState().sessions.find((item) => item.id === "sess_1")?.run === null,
    );
    const secondAfterStop = store.getState().sessions.find((item) => item.id === "sess_2")!;
    expect(secondAfterStop.run?.id).toBe(runB.id);
    expect(secondAfterStop.streamText).toBe("B chunk");
    expect(store.getState().bots[0]?.run?.id).toBe(runB.id);
    expect(store.getState().sessions.find((item) => item.id === "sess_1")?.streamRunId).toBeUndefined();

    server.completeReply("bot_1", "sess_2", runB.id, "B answer");
    await waitFor(
      () => store.getState().sessions.find((item) => item.id === "sess_2")?.run === null,
    );
    expect(store.getState().bots[0]?.run).toBeNull();
    expect(
      store.getState().sessions.find((item) => item.id === "sess_2")?.messages.at(-1)?.text,
    ).toBe("B answer");
  });

  it("hides memories when the route is 404 and stores memory receipts when available", async () => {
    const { server } = serverWithBot();
    server.config.memories404 = true;
    const store = await liveStore(server);
    await waitFor(() => store.getState().memoriesAvailable === false);

    const { server: server2 } = serverWithBot();
    const store2 = await liveStore(server2);
    await waitFor(() => store2.getState().memoriesAvailable === true);
    const now = Date.now();
    const memory = {
      id: "mem_1",
      botId: "bot_1",
      scope: "bot" as const,
      kind: "preference" as const,
      text: "Prefers window seats.",
      sourceSessionId: "sess_1",
      createdAt: now,
      updatedAt: now,
    };
    server2.memories.push(memory);
    server2.emit("bot_1", {
      type: "memory.changed",
      sessionId: "sess_1",
      runId: "run_1",
      messageId: "msg_1",
      action: "saved",
      memory,
    });
    await waitFor(() => store2.getState().sessions[0]?.memoryReceipts.length === 1);
    expect(store2.getState().sessions[0]?.memoryReceipts[0]?.action).toBe("saved");
    expect(store2.getState().memories.some((item) => item.text === "Prefers window seats.")).toBe(true);
  });

  it("handles model connection save results without exposing tokens or keys", async () => {
    const { server } = serverWithBot();
    const store = await liveStore(server);
    const gatewayMessage = await store.saveGatewayConnection("gw-1", "provider/model");
    expect(gatewayMessage).toContain("ready");
    expect(server.connections[0]?.config.gatewayId).toBe("gw-1");

    const chatMessage = await store.saveChatGptConnection({
      accessToken: "very-secret-access-token",
      refreshToken: "very-secret-refresh-token",
      modelId: "gpt-5.6-luna",
    });
    expect(chatMessage).toContain("Connected");
    expect(JSON.stringify(store.getState().cloud.chatgpt)).not.toContain("very-secret");
    const putCall = server.calls.filter((call) => call.method === "putConnection").at(-1)!;
    expect(putCall.args[0]).toBe("chatgpt_legacy");

    const customMessage = await store.saveCustomConnection("https://llm.example.com/v1", "model-x");
    expect(customMessage).toContain("CUSTOM_API_KEY");
    expect(server.calls.filter((call) => call.method === "putConnection").length).toBe(3);
  });

  it("persists Blossom as a bot theme, creates with it and updates to it", async () => {
    const { server } = serverWithBot();
    const store = await liveStore(server);
    await waitFor(() => store.getState().bots.length === 1);
    const sunnyId = store.getState().bots[0]!.id;

    store.setTheme(sunnyId, "blossom");
    await waitFor(() =>
      server.calls.some(
        (call) =>
          call.method === "updateBot" &&
          (call.args[1] as { themeColor?: string }).themeColor === "blossom",
      ),
    );
    expect(store.getState().bots[0]?.theme).toBe("blossom");
    const patch = server.calls.filter((call) => call.method === "updateBot").at(-1)!
      .args[1] as { themeColor?: string; avatar?: string };
    expect(patch).toMatchObject({ themeColor: "blossom", avatar: "auto" });

    store.createBot({ name: "Petal", theme: "blossom", connectionId: "gateway" });
    await waitFor(() => store.getState().bots.length === 2);
    const created = store.getState().bots.find((bot) => bot.name === "Petal")!;
    expect(created.theme).toBe("blossom");
    const createCall = server.calls.find((call) => call.method === "createBot")!;
    expect(createCall.args[0]).toMatchObject({ name: "Petal", themeColor: "blossom", avatar: "auto" });
    expect(server.bots.find((bot) => bot.name === "Petal")).toMatchObject({
      themeColor: "blossom",
      avatar: "auto",
    });
  });

  it("lists, renames and removes machines, pins for a bot, and reports 404 as unavailable", async () => {
    const { server } = serverWithBot();
    const store = await liveStore(server);
    // A Hub without the machines endpoint reports 404 as unavailable.
    server.config.machines404 = true;
    await store.loadMachines();
    expect(store.getState().machinesAvailable).toBe(false);

    server.config.machines404 = false;
    server.machines = [
      {
        id: "mac_1",
        name: "MacBook Pro",
        state: "active",
        platform: "macos",
        bots: null,
        toolsHash: null,
        tools: [
          { def: { name: "screen", inputSchema: {} }, kind: "screen", readonly: false },
          { def: { name: "files", inputSchema: {} }, kind: "fs", readonly: false },
        ],
        paused: false,
        nodeVersion: "0.1.0",
        online: true,
        lastSeen: Date.now(),
        createdAt: 1,
        updatedAt: 1,
      },
    ];
    store.loadMachines();
    await waitFor(() => store.getState().machines.length === 1);
    expect(store.getState().machinesAvailable).toBe(true);
    expect(store.getState().machines[0]).toMatchObject({
      name: "MacBook Pro",
      online: true,
      tools: { screen: true, folders: true, commands: false, agentCli: false },
    });
    store.togglePin("bot_1", "mac_1");
    await waitFor(() => server.calls.some((call) => call.method === "updateBot" && (call.args[1] as { pinnedMachineId?: string }).pinnedMachineId === "mac_1"));
    expect(store.getState().bots[0]?.pin).toBe("mac_1");
    const error = await store.renameMachine("mac_1", "Studio Mac");
    expect(error).toBeNull();
    expect(store.getState().machines[0]?.name).toBe("Studio Mac");

    // Local coding agent tools populate agentCli and friendly agentNames labels.
    server.machines = [
      {
        ...server.machines[0]!,
        id: "mac_agents",
        name: "Agent Mac",
        tools: [
          { def: { name: "agent_antigravity", inputSchema: {} }, kind: "agent", readonly: false },
          { def: { name: "agent_opencode", inputSchema: {} }, kind: "agent", readonly: false },
          { def: { name: "agent_pi", inputSchema: {} }, kind: "agent", readonly: false },
        ],
      },
    ];
    await store.loadMachines();
    await waitFor(() => store.getState().machines.some((m) => m.id === "mac_agents"));
    expect(store.getState().machines.find((m) => m.id === "mac_agents")).toMatchObject({
      tools: { screen: false, folders: false, commands: false, agentCli: true },
      agentNames: ["Antigravity", "opencode", "Pi"],
    });
    server.machines = [{ ...server.machines[0]!, id: "mac_1", name: "Studio Mac", tools: [] }];
    await store.loadMachines();
    await waitFor(() => store.getState().machines.some((m) => m.id === "mac_1"));
    const removed = await store.removeMachine("mac_1");
    expect(removed).toBe(true);
    expect(store.getState().machines).toEqual([]);
    expect(store.getState().bots[0]?.pin).toBeNull();
    store.startPairing();
    await waitFor(() => store.getState().pairing?.code === "K7M9Q2X48RTV");
  });

  it("restores the previous computer choice when saving fails", async () => {
    const { server } = serverWithBot();
    const store = await liveStore(server);
    expect(store.getState().bots[0]).toMatchObject({ computerMode: "auto", pin: null });

    server.config.failUpdateBot = "Could not save the computer choice.";
    store.chooseComputer("bot_1", { kind: "none" });
    expect(store.getState().bots[0]).toMatchObject({ computerMode: "none", pin: null });
    await waitFor(() => store.getState().toast === "Could not save the computer choice.");
    expect(store.getState().bots[0]).toMatchObject({ computerMode: "auto", pin: null });
    expect(server.bots[0]).toMatchObject({ computerMode: "auto", pinnedMachineId: null });

    const pinned = serverWithBot();
    pinned.server.bots[0]!.pinnedMachineId = "mac_1";
    const pinnedStore = await liveStore(pinned.server);
    expect(pinnedStore.getState().bots[0]).toMatchObject({
      computerMode: "auto",
      pin: "mac_1",
    });
    pinned.server.config.failUpdateBot = "Could not save the computer choice.";
    pinnedStore.chooseComputer("bot_1", { kind: "none" });
    expect(pinnedStore.getState().bots[0]).toMatchObject({ computerMode: "none", pin: null });
    await waitFor(() => pinnedStore.getState().toast === "Could not save the computer choice.");
    expect(pinnedStore.getState().bots[0]).toMatchObject({
      computerMode: "auto",
      pin: "mac_1",
    });
  });

  it("ignores an older computer choice success after a newer choice", async () => {
    const { server } = serverWithBot();
    server.machines = [testMachine()];
    const store = await liveStore(server);
    await store.loadMachines();
    expect(store.getState().machines).toHaveLength(1);

    const originalUpdateBot = server.updateBot.bind(server);
    const pending: Array<() => void> = [];
    server.updateBot = ((botId, patch) => {
      const result = originalUpdateBot(botId, patch);
      return new Promise<Awaited<ReturnType<FakeLiveServer["updateBot"]>>>((resolve, reject) => {
        pending.push(() => {
          void result.then(resolve, reject);
        });
      });
    }) as FakeLiveServer["updateBot"];

    store.chooseComputer("bot_1", { kind: "none" });
    store.chooseComputer("bot_1", { kind: "machine", machineId: "mac_1" });
    expect(pending).toHaveLength(2);
    expect(store.getState().bots[0]).toMatchObject({ computerMode: "auto", pin: "mac_1" });

    // The newer response lands first; the older one from No computer arrives late.
    pending[1]!();
    await new Promise((resolve) => setTimeout(resolve, 0));
    pending[0]!();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(store.getState().bots[0]).toMatchObject({ computerMode: "auto", pin: "mac_1" });
  });

  it("ignores an older computer choice failure after a newer choice", async () => {
    const { server } = serverWithBot();
    server.bots[0]!.pinnedMachineId = "mac_1";
    const store = await liveStore(server);
    expect(store.getState().bots[0]).toMatchObject({ computerMode: "auto", pin: "mac_1" });

    const originalUpdateBot = server.updateBot.bind(server);
    let calls = 0;
    const pendingFailure: Array<(error: Error) => void> = [];
    server.updateBot = ((botId, patch) => {
      if (calls++ === 0) {
        return new Promise<never>((_resolve, reject) => {
          pendingFailure.push(reject);
        });
      }
      return originalUpdateBot(botId, patch);
    }) as FakeLiveServer["updateBot"];

    store.chooseComputer("bot_1", { kind: "none" });
    store.chooseComputer("bot_1", { kind: "auto" });
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(store.getState().bots[0]).toMatchObject({ computerMode: "auto", pin: null });

    pendingFailure[0]!(new Error("older save failed"));
    await waitFor(() => store.getState().toast === "older save failed");
    expect(store.getState().bots[0]).toMatchObject({ computerMode: "auto", pin: null });
  });

  it("does not resurrect a run that finished before the send or click response arrives", async () => {
    const { server } = serverWithBot();
    server.config.autoReply = false;
    server.config.finishBeforeResponse = {
      status: "failed",
      text: "The model connection rejected the key.",
    };
    const store = await liveStore(server);
    store.sendMessage("Fail at once", "sess_1");
    await waitFor(() => server.calls.some((call) => call.method === "sendMessage"));
    await waitFor(() => store.getState().sessions[0]?.sending === false);
    expect(store.getState().bots[0]?.run).toBeNull();
    const user = store.getState().sessions[0]?.messages.find((message) => message.role === "user");
    expect(user?.outcome?.status).toBe("failed");
    expect(user?.outcome?.text).toContain("rejected the key");

    // clickReply uses the same send result path.
    const { server: clickServer, session } = serverWithBot();
    const spec = {
      root: "card",
      elements: {
        card: { type: "Card", props: { title: "Pick" }, children: ["action"] },
        action: {
          type: "ActionButton",
          props: { label: "Pick" },
          children: [],
          on: { press: { action: "REPLY_ACTION", params: { message: "Clicked" } } },
        },
      },
    };
    clickServer.messages.set(session.id, [
      {
        id: "assistant_click",
        sessionId: session.id,
        role: "assistant",
        text: "Pick one",
        rich: spec,
        createdAt: 1,
      },
    ]);
    clickServer.config.autoReply = false;
    clickServer.config.finishBeforeResponse = {
      status: "failed",
      text: "The model connection rejected the key.",
    };
    const clickStore = await liveStore(clickServer);
    clickStore.clickReply(session.id, "assistant_click", "action");
    await waitFor(() => clickServer.calls.some((call) => call.method === "clickReply"));
    await waitFor(() => clickStore.getState().sessions[0]?.sending === false);
    expect(clickStore.getState().bots[0]?.run).toBeNull();
  });

  it("does not drop another session's queued event when a chat history loads", async () => {
    const server = new FakeLiveServer();
    server.connections[0] = {
      ...server.connections[0]!,
      status: "ready",
      config: { gatewayId: "gw", modelId: "fake-model" },
    };
    server.bots.push({
      id: "bot_1",
      name: "Sunny",
      themeColor: "apricot",
      personality: "Warm and concise.",
      soul: "You are Sunny, a helpful personal assistant.",
      modelConnectionId: "ai_gateway",
      modelId: "fake-model",
      autoMemory: true,
      computerMode: "auto",
      pinnedMachineId: null,
      createdAt: 1,
      updatedAt: 1,
    });
    const makeSession = (id: string, title: string, lastOpenedAt: number) => ({
      id,
      botId: "bot_1",
      title,
      lastOpenedAt,
      createdAt: 1,
      updatedAt: 1,
    });
    server.sessions.set("bot_1", [
      makeSession("sess_a", "A", 300),
      makeSession("sess_b", "B", 200),
      makeSession("sess_c", "C", 100),
    ]);
    for (const id of ["sess_a", "sess_b", "sess_c"]) server.messages.set(id, []);
    const store = await liveStore(server);
    await waitFor(() => store.getState().sessions.find((item) => item.id === "sess_a")?.loaded === true);

    const deferred = server.emit(
      "bot_1",
      {
        type: "session.message",
        sessionId: "sess_b",
        message: {
          id: "b_msg",
          sessionId: "sess_b",
          role: "user",
          text: "Queued B event",
          createdAt: 2,
        },
      },
      false,
    );

    // Loading C's history advances past the B event's seq globally, but the
    // queued B event must still be applied when it arrives.
    store.selectSession("sess_c");
    await waitFor(() => store.getState().sessions.find((item) => item.id === "sess_c")?.loaded === true);
    server.deliverEvent("bot_1", deferred);
    await waitFor(() =>
      store
        .getState()
        .sessions.find((item) => item.id === "sess_b")
        ?.messages.some((message) => message.id === "b_msg") === true,
    );
  });

  it("marks older chats as unloaded after refresh so they load again when opened", async () => {
    const { server } = serverWithBot();
    const second = {
      id: "sess_2",
      botId: "bot_1",
      title: "Older chat",
      lastOpenedAt: 0,
      createdAt: 1,
      updatedAt: 1,
    };
    server.sessions.get("bot_1")!.push(second);
    server.messages.set("sess_2", []);
    const store = await liveStore(server);
    store.selectSession("sess_2");
    await waitFor(() => store.getState().sessions.find((item) => item.id === "sess_2")?.loaded === true);
    store.selectSession("sess_1");
    await waitFor(() => store.getState().sessions.find((item) => item.id === "sess_1")?.loaded === true);

    store.refresh();
    await waitFor(() => store.getState().sessions.find((item) => item.id === "sess_2")?.loaded === false);
    const before = server.calls.filter((call) => call.method === "getHistory" && call.args[1] === "sess_2").length;
    store.selectSession("sess_2");
    await waitFor(() => store.getState().sessions.find((item) => item.id === "sess_2")?.loaded === true);
    const after = server.calls.filter((call) => call.method === "getHistory" && call.args[1] === "sess_2").length;
    expect(after).toBe(before + 1);
  });

  it("keeps an empty-session user memory receipt visible and shows machineName next to a tool", async () => {
    const { server } = serverWithBot();
    server.config.autoReply = false;
    const store = await liveStore(server);
    server.emit("bot_1", {
      type: "memory.changed",
      sessionId: "",
      runId: "",
      action: "saved",
      memory: {
        id: "mem_user",
        botId: "bot_1",
        scope: "bot",
        kind: "fact",
        text: "User added fact.",
        sourceSessionId: null,
        createdAt: Date.now(),
        updatedAt: Date.now(),
      },
    });
    await waitFor(() => store.getState().sessions[0]?.memoryReceipts.length === 1);
    expect(store.getState().sessions[0]?.memoryReceipts[0]?.afterMessageId).toBe("");

    store.sendMessage("Use a tool", "sess_1");
    await waitFor(() => store.getState().bots[0]?.run !== null);
    const run = store.getState().bots[0]!.run!;
    server.emit("bot_1", {
      type: "run.tool",
      sessionId: "sess_1",
      runId: run.id,
      toolName: "current_time",
      status: "started",
      machineName: "MacBook Pro",
    });
    await waitFor(() =>
      store.getState().bots[0]?.run?.currentTool?.includes("MacBook Pro") === true,
    );
    expect(store.getState().bots[0]?.run?.currentTool).toContain("current_time");
  });

  it("names a new routine chat from run.started when session.message arrives first", async () => {
    const { server } = serverWithBot();
    const store = await liveStore(server);
    const now = Date.now();
    server.routines.push({
      id: "rt_1",
      botId: "bot_1",
      name: "Morning routine",
      schedule: { kind: "daily", time: "09:00" },
      scheduleText: "every day at 09:00 (UTC)",
      timeZone: "UTC",
      prompt: "Say it",
      enabled: true,
      nextRunAt: now + 3_600_000,
      lastRunAt: null,
      lastOutcome: null,
      lastReason: null,
      sessionId: "sess_r",
      createdAt: now,
    });
    store.loadRoutines("bot_1");
    await waitFor(() => (store.getState().routines ?? []).some((routine) => routine.id === "rt_1"));
    server.sessions.get("bot_1")!.push({
      id: "sess_r",
      botId: "bot_1",
      title: "Morning routine",
      lastOpenedAt: now,
      createdAt: now,
      updatedAt: now,
    });
    server.messages.set("sess_r", []);

    // The Bot DO appends session.message before run.started, and routine.fired
    // starts an asynchronous session refresh. All three arrive before that
    // refresh resolves, so the placeholder title must be corrected from the run.
    server.emit("bot_1", {
      type: "routine.fired",
      routineId: "rt_1",
      sessionId: "sess_r",
      scheduledFor: now,
      status: "started",
      runId: "run_r",
    });
    server.emit("bot_1", {
      type: "session.message",
      sessionId: "sess_r",
      message: {
        id: "msg_r_user",
        sessionId: "sess_r",
        role: "user",
        text: "Say it",
        runId: "run_r",
        createdAt: now,
      },
    });
    server.emit("bot_1", {
      type: "run.started",
      sessionId: "sess_r",
      run: {
        id: "run_r",
        botId: "bot_1",
        origin: "routine",
        sessionId: "sess_r",
        sessionTitle: "Morning routine",
        sourceSessionId: "sess_r",
        sourceSessionTitle: "Morning routine",
        status: "running",
        startedAt: now,
        updatedAt: now,
      },
    });
    await waitFor(
      () => store.getState().sessions.find((session) => session.id === "sess_r")?.messages.length === 1,
    );
    expect(store.getState().sessions.find((session) => session.id === "sess_r")?.title).toBe(
      "Morning routine",
    );
  });

  it("ties connected detection to the pairing id and clears a vanished pending machine", async () => {
    const { server } = serverWithBot();
    const store = await liveStore(server);
    const machine = (
      id: string,
      name: string,
      pairingId: string,
      online: boolean,
      createdAt = Date.now(),
    ) => ({
      id,
      name,
      state: "active" as const,
      pairingId,
      platform: "macos" as const,
      bots: null,
      toolsHash: null,
      tools: [],
      paused: false,
      nodeVersion: "0.1.0",
      online,
      lastSeen: online ? Date.now() : null,
      createdAt,
      updatedAt: createdAt,
    });

    server.machines = [machine("other", "Other Mac", "pair_other", true)];
    await store.loadMachines();
    store.startPairing();
    await waitFor(() => store.getState().pairing?.pairingId === "pair_1");

    // An unrelated online machine appearing must not be taken for our computer.
    server.machines.push(machine("target", "Target Mac", "pair_1", false, Date.now() + 10));
    await store.loadMachines();
    expect(store.getState().pairing?.connectedMachine).toBeNull();
    expect(store.getState().pairing?.pendingMachine).toEqual({
      id: "target",
      name: "Target Mac",
    });
    server.machines[0] = { ...server.machines[0]!, online: true, lastSeen: Date.now() };
    await store.loadMachines();
    expect(store.getState().pairing?.connectedMachine).toBeNull();

    // A pending computer that disappears clears the waiting state.
    server.machines = server.machines.filter((entry) => entry.id !== "target");
    await store.loadMachines();
    expect(store.getState().pairing?.pendingMachine).toBeNull();
    expect(store.getState().pairing?.connectedMachine).toBeNull();

    // When it returns online, the pairing resolves to it.
    server.machines.push(machine("target", "Target Mac", "pair_1", true, Date.now() + 20));
    await store.loadMachines();
    expect(store.getState().pairing?.pendingMachine).toBeNull();
    expect(store.getState().pairing?.connectedMachine).toEqual({
      id: "target",
      name: "Target Mac",
    });
  });

  it("falls back to a baseline candidate when a Hub omits pairingId", async () => {
    const { server } = serverWithBot();
    const store = await liveStore(server);
    server.createPairingCode = async () => ({
      code: "K7M9Q2X48RTV",
      expiresAt: Date.now() + 600_000,
    });
    const machine = (
      id: string,
      name: string,
      online: boolean,
      createdAt: number,
    ) => ({
      id,
      name,
      state: "active" as const,
      platform: "macos" as const,
      bots: null,
      toolsHash: null,
      tools: [],
      paused: false,
      nodeVersion: "0.1.0",
      online,
      lastSeen: online ? Date.now() : null,
      createdAt,
      updatedAt: createdAt,
    });

    store.startPairing();
    await waitFor(() => store.getState().pairing !== null);
    const createdAt = Date.now() + 1000;
    // A pre-existing machine cannot be the candidate for this code.
    server.machines = [machine("older", "Older Mac", true, 1)];
    await store.loadMachines();
    expect(store.getState().pairing?.connectedMachine).toBeNull();
    expect(store.getState().pairing?.pendingMachine).toBeNull();

    server.machines.push(machine("first", "First Mac", false, createdAt));
    await store.loadMachines();
    expect(store.getState().pairing?.pendingMachine).toEqual({
      id: "first",
      name: "First Mac",
    });

    // A second machine appearing online must not replace the tracked candidate.
    server.machines.push(machine("second", "Second Mac", true, createdAt + 1));
    await store.loadMachines();
    expect(store.getState().pairing?.pendingMachine).toEqual({
      id: "first",
      name: "First Mac",
    });
    expect(store.getState().pairing?.connectedMachine).toBeNull();

    server.machines = server.machines.map((entry) =>
      entry.id === "first" ? { ...entry, online: true, lastSeen: Date.now() } : entry,
    );
    await store.loadMachines();
    expect(store.getState().pairing?.connectedMachine).toEqual({
      id: "first",
      name: "First Mac",
    });
  });

  it("loads devices, invites and signs out", async () => {
    const { server } = serverWithBot();
    server.devices = [
      { id: "dev_1", label: "Phone", createdAt: 1, lastSeenAt: 2, revokedAt: null, current: true },
      { id: "dev_2", label: "Laptop", createdAt: 1, lastSeenAt: 2, revokedAt: null, current: false },
    ];
    const store = await liveStore(server);
    store.loadDevices();
    await waitFor(() => (store.getState().devices ?? []).length === 2);
    store.createInvite();
    await waitFor(() => store.getState().invite?.url !== undefined);
    expect(store.getState().invite?.url).toContain("/invite#");
    store.revokeDevice("dev_2");
    await waitFor(() => store.getState().devices?.find((device) => device.id === "dev_2")?.revokedAt !== null);
    store.logout();
    await waitFor(() => store.getState().auth === "signin");
    expect(store.getState().bots).toEqual([]);
  });
});

describe("live store Milestone 1 Bots and App settings actions", () => {
  it("opens one Bots screen and expands a bot in place", async () => {
    const { server } = serverWithBot();
    const store = await liveStore(server);
    store.openBots("overview");
    expect(store.getState().modalStack.at(-1)).toMatchObject({
      name: "bots",
      view: "overview",
    });

    store.expandBotsBot("bot_1", "model");
    expect(store.getState().modalStack).toHaveLength(1);
    expect(store.getState().modalStack.at(-1)).toMatchObject({
      name: "bots",
      view: "bot",
      botId: "bot_1",
      page: "model",
    });

    store.openBots("shared");
    expect(store.getState().modalStack).toHaveLength(1);
    expect(store.getState().modalStack.at(-1)).toMatchObject({
      name: "bots",
      view: "shared",
    });
  });

  it("ignores unknown bots and defaults the bot view to the active bot", async () => {
    const { server } = serverWithBot();
    const store = await liveStore(server);
    store.openBots("bot", "missing");
    expect(store.getState().modalStack).toEqual([]);

    store.openBots("bot");
    expect(store.getState().modalStack.at(-1)).toMatchObject({
      name: "bots",
      view: "bot",
      botId: "bot_1",
    });
  });

  it("opens App settings in place and over Bots with a working Back", async () => {
    const { server } = serverWithBot();
    const store = await liveStore(server);
    store.openAppSettings();
    expect(store.getState().modalStack).toEqual([
      { name: "appSettings", page: "providers" },
    ]);
    store.openAppSettings("usage");
    expect(store.getState().modalStack).toEqual([
      { name: "appSettings", page: "usage" },
    ]);

    store.openBots("overview");
    store.openAppSettings("computers");
    expect(store.getState().modalStack.map((screen) => screen.name)).toEqual([
      "bots",
      "appSettings",
    ]);
    store.backScreen();
    expect(store.getState().modalStack).toHaveLength(1);
    expect(store.getState().modalStack.at(-1)).toMatchObject({
      name: "bots",
      view: "overview",
    });
  });
});

describe("live store: atomic send", () => {
  it("shows the sent message and clears the draft before the Hub responds", async () => {
    const { server } = serverWithBot();
    server.config.autoReply = false;
    let releaseSend!: () => void;
    server.config.sendWait = new Promise<void>((resolve) => {
      releaseSend = resolve;
    });
    const store = await liveStore(server);
    store.setDraft("sess_1", "Ship it today");

    store.sendMessage("Ship it today", "sess_1");

    // No await happened yet: the composer is empty and the bubble is there.
    const pending = store.getState().sessions[0]!;
    expect(pending.draft).toBe("");
    expect(pending.sending).toBe(true);
    expect(pending.messages).toHaveLength(1);
    expect(pending.messages[0]).toMatchObject({ role: "user", text: "Ship it today" });
    const sendCall = server.calls.find((call) => call.method === "sendMessage")!;
    const clientId = (sendCall.args[2] as { clientId?: string }).clientId;
    expect(clientId).toBeTruthy();
    expect(pending.messages[0]!.id).toBe(clientId);

    releaseSend();
    await waitFor(() => store.getState().sessions[0]?.sending === false);

    // The echo and the acceptance response reconcile onto the same bubble.
    const settled = store.getState().sessions[0]!;
    expect(settled.messages).toHaveLength(1);
    expect(settled.messages[0]).toMatchObject({ id: clientId, role: "user", text: "Ship it today" });
    expect(settled.messages[0]!.runId).toBeTruthy();
    expect(settled.draft).toBe("");
  });

  it("sends once when Enter is pressed twice before the Hub responds", async () => {
    const { server } = serverWithBot();
    server.config.autoReply = false;
    let releaseSend!: () => void;
    server.config.sendWait = new Promise<void>((resolve) => {
      releaseSend = resolve;
    });
    const store = await liveStore(server);
    store.setDraft("sess_1", "Only once");

    store.sendMessage("Only once", "sess_1");
    store.sendMessage("Only once", "sess_1");
    store.sendMessage("Only once", "sess_1");

    expect(store.getState().sessions[0]?.messages).toHaveLength(1);
    releaseSend();
    await waitFor(() => store.getState().sessions[0]?.sending === false);
    expect(server.calls.filter((call) => call.method === "sendMessage")).toHaveLength(1);
    expect(store.getState().sessions[0]?.messages).toHaveLength(1);
  });

  it("restores a failed send and drops the optimistic bubble", async () => {
    const { server } = serverWithBot();
    server.config.failSend = true;
    const store = await liveStore(server);
    store.setDraft("sess_1", "Please keep me");

    store.sendMessage("Please keep me", "sess_1");
    expect(store.getState().sessions[0]?.messages).toHaveLength(1);

    await waitFor(() => store.getState().sessions[0]?.sending === false);
    const session = store.getState().sessions[0]!;
    expect(session.messages).toHaveLength(0);
    expect(session.draft).toBe("Please keep me");
    expect(store.getState().toast).toContain("Network error");
  });

  it("does not overwrite a draft typed while a failing send is in flight", async () => {
    const { server } = serverWithBot();
    server.config.failSend = true;
    let releaseSend!: () => void;
    server.config.sendWait = new Promise<void>((resolve) => {
      releaseSend = resolve;
    });
    const store = await liveStore(server);

    store.sendMessage("First message", "sess_1");
    store.setDraft("sess_1", "Second message");
    releaseSend();

    await waitFor(() => store.getState().sessions[0]?.sending === false);
    const session = store.getState().sessions[0]!;
    expect(session.draft).toBe("Second message");
    expect(session.messages).toHaveLength(0);
  });

  it("keeps the optimistic message when history loads during an in-flight send", async () => {
    const { server, session } = serverWithBot();
    server.config.autoReply = false;
    // A newer chat owns the initial history load for bot_1, so sess_1 stays unloaded.
    server.sessions.set("bot_1", [
      session,
      { id: "sess_0", botId: "bot_1", title: "Newest", lastOpenedAt: 2, createdAt: 2, updatedAt: 2 },
    ]);
    server.messages.set("sess_0", []);
    let releaseSend!: () => void;
    server.config.sendWait = new Promise<void>((resolve) => {
      releaseSend = resolve;
    });
    const store = await liveStore(server);
    expect(store.getState().sessions.find((item) => item.id === session.id)?.loaded).toBe(false);

    store.sendMessage("Race message", session.id);
    // Selecting the session starts its history load while the send is pending.
    store.selectSession(session.id);
    await waitFor(
      () => store.getState().sessions.find((item) => item.id === session.id)?.loaded === true,
    );
    const loading = store.getState().sessions.find((item) => item.id === session.id)!;
    expect(loading.sending).toBe(true);
    expect(loading.messages.filter((message) => message.text === "Race message")).toHaveLength(1);

    releaseSend();
    await waitFor(
      () => store.getState().sessions.find((item) => item.id === session.id)?.sending === false,
    );
    const settled = store.getState().sessions.find((item) => item.id === session.id)!;
    expect(settled.messages.filter((message) => message.text === "Race message")).toHaveLength(1);
  });

  it("keeps another session's draft when a send settles after switching", async () => {
    const { server, session } = serverWithBot();
    server.config.autoReply = false;
    const other = {
      id: "sess_2",
      botId: "bot_1",
      title: "Second chat",
      lastOpenedAt: 2,
      createdAt: 2,
      updatedAt: 2,
    };
    server.sessions.set("bot_1", [session, other]);
    server.messages.set("sess_2", []);
    let releaseSend!: () => void;
    server.config.sendWait = new Promise<void>((resolve) => {
      releaseSend = resolve;
    });
    const store = await liveStore(server);

    store.sendMessage("Hello from the first chat", session.id);
    store.setDraft("sess_2", "typed in the second chat");
    store.selectSession("sess_2");
    releaseSend();
    await waitFor(
      () => store.getState().sessions.find((item) => item.id === session.id)?.sending === false,
    );

    const state = store.getState();
    const sending = state.sessions.find((item) => item.id === session.id)!;
    const second = state.sessions.find((item) => item.id === "sess_2")!;
    expect(sending.draft).toBe("");
    expect(sending.messages.filter((message) => message.role === "user")).toHaveLength(1);
    expect(second.draft).toBe("typed in the second chat");
  });
});
