import { afterEach, describe, expect, it } from "vitest";
import type { ApiApproval } from "@tinybots/protocol";
import { createAppStore, type AppStore } from "../src/lib/store";
import { FakeLiveServer } from "./fake-live";

const stores: AppStore[] = [];

afterEach(() => {
  for (const store of stores.splice(0)) store.destroy();
  localStorage.clear();
  window.history.replaceState({}, "", "/");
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

function approval(overrides: Partial<ApiApproval> = {}): ApiApproval {
  return {
    id: "apr_1",
    runId: "run_1",
    botId: "bot_1",
    sessionId: "sess_2",
    connectorId: "conn_1",
    connectorName: "Docs search",
    connectorHost: "mcp.example.test",
    toolName: "search",
    arguments: { query: "secret" },
    argsSummary: "{}",
    status: "approved",
    decision: "allow_once",
    createdAt: 10,
    expiresAt: 1000,
    resolvedAt: 20,
    ...overrides,
  };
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
  server.sessions.set("bot_1", [
    { id: "sess_1", botId: "bot_1", title: "First", lastOpenedAt: 1, createdAt: 1, updatedAt: 1 },
    { id: "sess_2", botId: "bot_1", title: "Second", lastOpenedAt: 2, createdAt: 2, updatedAt: 2 },
  ]);
  server.messages.set("sess_1", []);
  server.messages.set("sess_2", []);
  server.approvals.set("apr_1", approval());
  return server;
}

describe("notification navigation", () => {
  it("opens the right bot, session and already answered approval", async () => {
    window.history.replaceState({}, "", "/?bot=bot_1&session=sess_2&approval=apr_1");
    const server = serverWithBot();
    const store = createAppStore({ transport: server, storage: memoryStorage() });
    stores.push(store);
    await waitFor(() => store.getState().auth === "ready");
    await waitFor(() => store.getState().focusApprovalId === "apr_1");
    const state = store.getState();
    expect(state.activeBotId).toBe("bot_1");
    expect(state.openSessionByBot.bot_1).toBe("sess_2");
    expect(state.sessions.find((session) => session.id === "sess_2")?.approvals?.[0]).toMatchObject({
      id: "apr_1",
      status: "approved",
      decision: "allow_once",
    });
    expect(window.location.search).toBe("");
  });

  it("waits for sign-in and then lands on the approval", async () => {
    window.history.replaceState({}, "", "/?bot=bot_1&session=sess_2&approval=apr_1");
    const server = serverWithBot();
    server.config.auth401 = true;
    const store = createAppStore({ transport: server, storage: memoryStorage() });
    stores.push(store);
    await waitFor(() => store.getState().auth === "signin");
    expect(store.getState().bots).toEqual([]);
    server.config.auth401 = false;
    store.refresh();
    await waitFor(() => store.getState().auth === "ready");
    await waitFor(() => store.getState().focusApprovalId === "apr_1");
    expect(store.getState().activeBotId).toBe("bot_1");
    expect(store.getState().openSessionByBot.bot_1).toBe("sess_2");
    expect(window.location.search).toBe("");
  });

  it("opens the target from a service worker message", async () => {
    const server = serverWithBot();
    const store = createAppStore({ transport: server, storage: memoryStorage() });
    stores.push(store);
    await waitFor(() => store.getState().auth === "ready");
    expect(store.getState().openSessionByBot.bot_1).toBe("sess_2");
    store.openApprovalTarget({ botId: "bot_1", sessionId: "sess_1", approvalId: "apr_1" });
    await waitFor(() => store.getState().focusApprovalId === "apr_1");
    expect(store.getState().openSessionByBot.bot_1).toBe("sess_1");
    expect(store.getState().activeBotId).toBe("bot_1");
  });

  it("opens the right bot and chat from a finished-run notification", async () => {
    const server = serverWithBot();
    const store = createAppStore({ transport: server, storage: memoryStorage() });
    stores.push(store);
    await waitFor(() => store.getState().auth === "ready");
    store.openApprovalTarget({ botId: "bot_1", sessionId: "sess_1" });
    await waitFor(() => store.getState().openSessionByBot.bot_1 === "sess_1");
    expect(store.getState().activeBotId).toBe("bot_1");
    expect(store.getState().focusApprovalId).toBeNull();
  });

  it("fetches a routine-created chat that this open window did not know yet", async () => {
    const server = serverWithBot();
    const store = createAppStore({ transport: server, storage: memoryStorage() });
    stores.push(store);
    await waitFor(() => store.getState().auth === "ready");
    server.sessions.set("bot_1", [
      ...(server.sessions.get("bot_1") ?? []),
      {
        id: "sess_routine",
        botId: "bot_1",
        title: "Routine chat",
        lastOpenedAt: 30,
        createdAt: 30,
        updatedAt: 30,
      },
    ]);
    server.messages.set("sess_routine", []);
    server.approvals.set(
      "apr_routine",
      approval({ id: "apr_routine", sessionId: "sess_routine" }),
    );
    store.openApprovalTarget({
      botId: "bot_1",
      sessionId: "sess_routine",
      approvalId: "apr_routine",
    });
    await waitFor(() => store.getState().focusApprovalId === "apr_routine");
    expect(store.getState().activeBotId).toBe("bot_1");
    expect(store.getState().openSessionByBot.bot_1).toBe("sess_routine");
    expect(
      store.getState().sessions.find((session) => session.id === "sess_routine")?.approvals?.[0]?.id,
    ).toBe("apr_routine");
  });

  it("keeps the target while disconnected and opens it when the chat arrives by event", async () => {
    const server = serverWithBot();
    const store = createAppStore({ transport: server, storage: memoryStorage() });
    stores.push(store);
    await waitFor(() => store.getState().auth === "ready");
    const original = server.getSessions.bind(server);
    server.getSessions = async () => {
      throw new Error("offline");
    };
    store.openApprovalTarget({
      botId: "bot_1",
      sessionId: "sess_routine",
      approvalId: "apr_routine",
    });
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(store.getState().focusApprovalId).toBeNull();

    server.getSessions = original;
    server.sessions.set("bot_1", [
      ...(server.sessions.get("bot_1") ?? []),
      {
        id: "sess_routine",
        botId: "bot_1",
        title: "Routine chat",
        lastOpenedAt: 31,
        createdAt: 31,
        updatedAt: 31,
      },
    ]);
    server.messages.set("sess_routine", []);
    server.approvals.set(
      "apr_routine",
      approval({ id: "apr_routine", sessionId: "sess_routine" }),
    );
    server.emit("bot_1", {
      type: "routine.fired",
      routineId: "rt_1",
      sessionId: "sess_routine",
      scheduledFor: Date.now(),
      status: "started",
    });
    await waitFor(() => store.getState().focusApprovalId === "apr_routine");
    expect(store.getState().openSessionByBot.bot_1).toBe("sess_routine");
    expect(
      store.getState().sessions.find((session) => session.id === "sess_routine")?.approvals?.[0]?.id,
    ).toBe("apr_routine");
  });

  it("says briefly when the target chat no longer exists and clears it", async () => {
    const server = serverWithBot();
    const store = createAppStore({ transport: server, storage: memoryStorage() });
    stores.push(store);
    await waitFor(() => store.getState().auth === "ready");
    store.openApprovalTarget({
      botId: "bot_1",
      sessionId: "sess_gone",
      approvalId: "apr_gone",
    });
    await waitFor(() => store.getState().toast === "That chat is no longer available.");
    expect(store.getState().focusApprovalId).toBeNull();
    expect(store.getState().openSessionByBot.bot_1).not.toBe("sess_gone");
  });
});
