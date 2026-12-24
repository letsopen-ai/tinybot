import { afterEach, describe, expect, it } from "vitest";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ApiRun } from "@tinybots/protocol";
import App from "../src/App";
import { createAppStore, type AppStore } from "../src/lib/store";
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
    modelConnectionId: "ai_gateway",
    modelId: "fake-model",
    autoMemory: true,
    computerMode: "auto",
    pinnedMachineId: null,
    createdAt: 1,
    updatedAt: 1,
  });
  server.sessions.set("bot_1", [
    { id: "sess_1", botId: "bot_1", title: "Chat", lastOpenedAt: 1, createdAt: 1, updatedAt: 1 },
  ]);
  server.messages.set("sess_1", []);
  return server;
}

function renderLive(server: FakeLiveServer) {
  const store = createAppStore({ transport: server, storage: memoryStorage() });
  stores.push(store);
  const user = userEvent.setup();
  const view = render(<App store={store} />);
  return { store, user, ...view };
}

function dialog(name: string | RegExp): HTMLElement {
  return screen.getByRole("dialog", { name });
}

describe("per-bot limits and retry state", () => {
  it("saves turn and per-run caps from Run limits", async () => {
    const server = serverWithBot();
    const { user } = renderLive(server);
    await screen.findByRole("button", { name: /App settings/ });
    await user.click(
      within(screen.getByRole("complementary", { name: "Bots and sessions" })).getByRole("button", {
        name: "Bots",
      }),
    );
    const panel = await screen.findByRole("dialog", { name: "Bots" });
    await user.click(within(panel).getByRole("button", { name: "Sunny settings" }));
    await user.click(
      within(within(panel).getByRole("group", { name: "Sunny settings pages" })).getByRole("button", {
        name: "Run limits",
      }),
    );
    const sheet = dialog("Sunny");
    expect(within(sheet).getByText(/250,000 tokens and \$2 per routine run/)).toBeTruthy();

    const turns = within(sheet).getByLabelText("Turn limit") as HTMLInputElement;
    const tokens = within(sheet).getByLabelText("Per-run token cap") as HTMLInputElement;
    const money = within(sheet).getByLabelText("Per-run cost cap in USD") as HTMLInputElement;
    await user.type(turns, "12");
    await user.type(tokens, "5000");
    await user.type(money, "1.5");
    await user.click(
      within(sheet).getByRole("switch", { name: "Default caps for routines" }),
    );
    await user.click(within(sheet).getByRole("button", { name: "Save limits" }));

    expect(await within(sheet).findByText("Limits saved.")).toBeTruthy();
    const call = server.calls.find((entry) => entry.method === "updateBot");
    expect(call?.args[1]).toEqual({
      maxTurns: 12,
      runTokenLimit: 5000,
      runMoneyLimitUsd: 1.5,
      routineCaps: false,
    });
  });

  it("shows Retrying in the run state while the model backs off", async () => {
    const server = serverWithBot();
    const run: ApiRun = {
      id: "run_retry",
      botId: "bot_1",
      origin: "chat",
      sessionId: "sess_1",
      sessionTitle: "Chat",
      sourceSessionId: "sess_1",
      sourceSessionTitle: "Chat",
      status: "running",
      startedAt: 1,
      updatedAt: 1,
      retrying: true,
    };
    server.setActiveRun(run);
    const { store } = renderLive(server);
    await screen.findByRole("button", { name: "App settings" });
    await waitFor(() => expect(screen.getAllByText("Retrying…").length).toBeGreaterThan(0));

    server.emit("bot_1", {
      type: "run.retrying",
      sessionId: "sess_1",
      runId: "run_retry",
      retrying: false,
    });
    await waitFor(() => expect(screen.queryByText("Retrying…")).toBeNull());
    expect(store.getState().bots[0]?.run?.retrying).toBe(false);
  });
});
