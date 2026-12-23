import { afterEach, describe, expect, it } from "vitest";
import { act, cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ApiMachine } from "@tinybots/protocol";
import App from "../src/App";
import { AppStoreContext } from "../src/lib/AppContext";
import { MobileSettingsHub } from "../src/components/MobileSettings";
import type { AppState, Machine } from "../src/lib/api";
import { createAppStore, type AppStore } from "../src/lib/store";
import { FakeLiveServer } from "./fake-live";
import { CURRENT_TIMING_LARGE } from "./test-helpers";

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

function apiMachine(overrides: Partial<ApiMachine> = {}): ApiMachine {
  return {
    id: "mac_1",
    name: "MacBook Pro",
    state: "active",
    platform: "macos",
    bots: null,
    toolsHash: null,
    tools: [],
    paused: false,
    nodeVersion: "0.1.0",
    online: true,
    lastSeen: Date.now(),
    createdAt: 1,
    updatedAt: 1,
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
    modelConnectionId: "ai_gateway",
    modelId: "fake-model",
    autoMemory: true,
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

async function openLive(server: FakeLiveServer) {
  const store = createAppStore({
    transport: server,
    storage: memoryStorage(),
    timing: CURRENT_TIMING_LARGE,
  });
  stores.push(store);
  const user = userEvent.setup();
  render(<App store={store} />);
  await waitFor(() => expect(store.getState().auth).toBe("ready"));
  return { store, user };
}

async function openComputers(store: AppStore): Promise<HTMLElement> {
  act(() => store.openAppSettings("computers"));
  const sheet = await screen.findByRole("dialog", { name: "Computers" });
  return sheet;
}

function demoMachine(overrides: Partial<Machine> = {}): Machine {
  return {
    id: "mac_1",
    name: "MacBook Pro",
    os: "macOS",
    online: true,
    lastSeen: Date.now(),
    tools: { screen: true, folders: true, commands: true, agentCli: true },
    botAccess: null,
    notes: [],
    ...overrides,
  };
}

function renderHub(
  patch: (base: AppState) => Partial<AppState>,
): HTMLElement {
  const real = createAppStore({ timing: CURRENT_TIMING_LARGE });
  stores.push(real);
  const snapshot = { ...real.getState(), ...patch(real.getState()) };
  cleanup();
  render(
    <AppStoreContext.Provider value={{ ...real, getState: () => snapshot }}>
      <MobileSettingsHub />
    </AppStoreContext.Provider>,
  );
  return screen.getByRole("button", { name: /^Computers/ });
}

describe("computer connection status", () => {
  it("shows Connected, Not connected with last seen, and Checking status on desktop Settings", async () => {
    const server = serverWithBot();
    const now = Date.now();
    server.machines = [
      apiMachine({ id: "mac_1", name: "MacBook Pro", online: true, lastSeen: now }),
      apiMachine({
        id: "pc_1",
        name: "Studio PC",
        platform: "windows",
        online: false,
        lastSeen: now - 4 * 3_600_000 - 60_000,
      }),
      apiMachine({
        id: "unknown_1",
        name: "Checking Mac",
        online: null,
        lastSeen: null,
      }),
    ];
    const { store, user } = await openLive(server);
    const sheet = await openComputers(store);

    const connected = await within(sheet).findByRole("button", {
      name: /MacBook Pro, Connected, macOS/,
    });
    expect(connected.textContent).toContain("Connected");

    const disconnected = within(sheet).getByRole("button", {
      name: /Studio PC, Not connected · Last seen 4h ago, Windows/,
    });
    expect(disconnected.textContent).toContain("Not connected");
    expect(disconnected.textContent).toContain("Last seen 4h ago");

    const unknown = within(sheet).getByRole("button", {
      name: /Checking Mac, Checking status, macOS/,
    });
    expect(unknown.textContent).toContain("Checking status");
    expect(within(sheet).queryByText(/\bOnline\b|\bOffline\b/)).toBeNull();

    await user.click(disconnected);
    const detail = await screen.findByRole("dialog", { name: "Studio PC" });
    expect(within(detail).getByText("Not connected")).toBeTruthy();
    expect(within(detail).getByText("Last seen 4h ago")).toBeTruthy();
    expect(within(detail).queryByText("Connected")).toBeNull();
  });

  it("never claims a status while the computer status is unknown", async () => {
    const server = serverWithBot();
    server.machines = [
      apiMachine({ id: "unknown_1", name: "Mystery Mac", online: null, lastSeen: null }),
    ];
    const { store, user } = await openLive(server);
    await user.click(screen.getByRole("button", { name: /^Computer, / }));
    const menu = await screen.findByRole("menu", { name: "Computer" });
    const option = within(menu).getByRole("menuitemradio", { name: /Mystery Mac/ });
    expect(option.textContent).toContain("Checking status");
    expect(option.textContent).not.toContain("Connected");
    expect(option.textContent).not.toContain("Not connected");
    await user.keyboard("{Escape}");

    const sheet = await openComputers(store);
    await within(sheet).findByRole("button", {
      name: /Mystery Mac, Checking status, macOS/,
    });
    expect(within(sheet).getByText("Checking status")).toBeTruthy();
    expect(within(sheet).queryByText("Connected")).toBeNull();
    expect(within(sheet).queryByText("Not connected")).toBeNull();
  });

  it("updates the open Computers list and detail live without refetching", async () => {
    const server = serverWithBot();
    server.machines = [
      apiMachine({
        id: "mac_1",
        name: "MacBook Pro",
        online: false,
        lastSeen: Date.now() - 2 * 3_600_000,
      }),
    ];
    const { store } = await openLive(server);
    const sheet = await openComputers(store);
    await within(sheet).findByRole("button", { name: /MacBook Pro, Not connected/ });
    const callsBefore = server.calls.filter((call) => call.method === "getMachines").length;

    act(() => {
      server.emit("bot_1", {
        type: "machine.status",
        machineId: "mac_1",
        online: true,
        lastSeen: Date.now(),
      });
    });
    await within(sheet).findByRole("button", { name: /MacBook Pro, Connected, macOS/ });
    expect(server.calls.filter((call) => call.method === "getMachines")).toHaveLength(callsBefore);

    act(() => {
      server.emit("bot_1", {
        type: "machine.status",
        machineId: "mac_1",
        online: false,
        lastSeen: Date.now() - 5 * 60_000 - 100,
      });
    });
    const dropped = await within(sheet).findByRole("button", {
      name: /MacBook Pro, Not connected · Last seen 5m ago, macOS/,
    });
    expect(dropped.textContent).toContain("Not connected");
    expect(dropped.textContent).toContain("Last seen 5m ago");
  });

  it("updates the computer picker live when a computer connects and drops", async () => {
    const server = serverWithBot();
    server.machines = [
      apiMachine({ id: "mac_1", name: "MacBook Pro", online: false, lastSeen: Date.now() }),
    ];
    const { user } = await openLive(server);
    await user.click(screen.getByRole("button", { name: /^Computer, / }));
    const menu = await screen.findByRole("menu", { name: "Computer" });
    expect(within(menu).getByRole("menuitemradio", { name: /MacBook Pro/ }).textContent).toContain(
      "Not connected",
    );

    act(() => {
      server.emit("bot_1", {
        type: "machine.status",
        machineId: "mac_1",
        online: true,
        lastSeen: Date.now(),
      });
    });
    await waitFor(() =>
      expect(
        within(menu).getByRole("menuitemradio", { name: /MacBook Pro/ }).textContent,
      ).toContain("Connected"),
    );

    act(() => {
      server.emit("bot_1", {
        type: "machine.status",
        machineId: "mac_1",
        online: false,
        lastSeen: Date.now() - 2 * 60_000 - 100,
      });
    });
    await waitFor(() => {
      const text = within(menu).getByRole("menuitemradio", { name: /MacBook Pro/ }).textContent;
      expect(text).toContain("Not connected");
      expect(text).toContain("Last seen 2m ago");
    });
  });

  it("summarizes live computer status honestly on mobile Settings without claiming unknown", () => {
    const connected = demoMachine({ id: "a", name: "A", online: true });
    const disconnected = demoMachine({ id: "b", name: "B", online: false, lastSeen: Date.now() });
    const unknown = demoMachine({ id: "c", name: "C", online: null });

    expect(renderHub(() => ({ machines: [connected, connected], machinesAvailable: true })).textContent).toContain(
      "2 connected",
    );

    const mixed = renderHub(() => ({
      machines: [connected, disconnected],
      machinesAvailable: true,
    }));
    expect(mixed.textContent).toContain("1 connected · 1 not connected");

    const checking = renderHub(() => ({ machines: [unknown], machinesAvailable: true }));
    expect(checking.textContent).toContain("1 checking");
    expect(checking.textContent).not.toMatch(/\bconnected\b/i);

    const unloaded = renderHub(() => ({ machines: [], machinesAvailable: false }));
    expect(unloaded.textContent).toBe("Computers");

    expect(renderHub(() => ({ machines: [], machinesAvailable: true })).textContent).toContain(
      "No computers yet",
    );
  });
});
