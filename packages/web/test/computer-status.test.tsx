import { afterEach, describe, expect, it } from "vitest";
import { act, cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ApiMachine } from "@tinybots/protocol";
import App from "../src/App";
import { AppStoreContext } from "../src/lib/AppContext";
import { MobileSettingsHub } from "../src/components/MobileSettings";
import { MachineDetailScreen } from "../src/components/screens/ComputersScreens";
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

function addSecondBot(server: FakeLiveServer): void {
  server.bots.push({
    id: "bot_2",
    name: "Pip",
    themeColor: "mint-deep",
    modelConnectionId: "ai_gateway",
    modelId: "fake-model",
    autoMemory: true,
    computerMode: "auto",
    pinnedMachineId: null,
    createdAt: 1,
    updatedAt: 1,
  });
  server.sessions.set("bot_2", [
    { id: "sess_2", botId: "bot_2", title: "Second chat", lastOpenedAt: 1, createdAt: 1, updatedAt: 1 },
  ]);
  server.messages.set("sess_2", []);
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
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
  const sheet = await screen.findByRole("dialog", { name: "App settings" });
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

  it("reloads the open Computers list when a machine status signal arrives", async () => {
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

    server.machines = [
      apiMachine({
        id: "mac_1",
        name: "MacBook Pro",
        online: true,
        lastSeen: Date.now(),
      }),
    ];
    act(() => {
      server.emitApp({
        type: "machine.status",
        at: Date.now(),
        machineId: "mac_1",
        online: true,
        lastSeen: Date.now(),
      });
    });
    await within(sheet).findByRole("button", { name: /MacBook Pro, Connected, macOS/ });
    await waitFor(() =>
      expect(server.calls.filter((call) => call.method === "getMachines").length).toBeGreaterThan(
        callsBefore,
      ),
    );

    server.machines = [
      apiMachine({
        id: "mac_1",
        name: "MacBook Pro",
        online: false,
        lastSeen: Date.now() - 5 * 60_000 - 100,
      }),
    ];
    act(() => {
      server.emitApp({
        type: "machine.status",
        at: Date.now(),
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

  it("updates the computer picker live from the authoritative machines response", async () => {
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

    server.machines = [
      apiMachine({ id: "mac_1", name: "MacBook Pro", online: true, lastSeen: Date.now() }),
    ];
    act(() => {
      server.emitApp({
        type: "machine.status",
        at: Date.now(),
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

    server.machines = [
      apiMachine({
        id: "mac_1",
        name: "MacBook Pro",
        online: false,
        lastSeen: Date.now() - 2 * 60_000 - 100,
      }),
    ];
    act(() => {
      server.emitApp({
        type: "machine.status",
        at: Date.now(),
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

  it("does not let a machine status signal payload override the machines authority", async () => {
    const server = serverWithBot();
    server.machines = [
      apiMachine({ id: "mac_1", name: "MacBook Pro", online: false, lastSeen: Date.now() }),
    ];
    const { store } = await openLive(server);
    const sheet = await openComputers(store);
    await within(sheet).findByRole("button", { name: /MacBook Pro, Not connected/ });
    await sleep(80);
    const callsBefore = server.calls.filter((call) => call.method === "getMachines").length;

    // The app event is only a reload signal; /api/machines stays authoritative
    // even when the signal payload says online.
    act(() => {
      server.emitApp({
        type: "machine.status",
        at: Date.now(),
        machineId: "mac_1",
        online: true,
        lastSeen: Date.now(),
      });
    });
    await waitFor(() =>
      expect(server.calls.filter((call) => call.method === "getMachines").length).toBeGreaterThan(
        callsBefore,
      ),
    );
    await sleep(80);
    expect(within(sheet).getByRole("button", { name: /MacBook Pro, Not connected/ })).toBeTruthy();
    expect(within(sheet).queryByRole("button", { name: /MacBook Pro, Connected/ })).toBeNull();
  });

  it("applies the authoritative machines snapshot on every reconnect", async () => {
    const server = serverWithBot();
    server.machines = [
      apiMachine({ id: "mac_1", name: "MacBook Pro", online: false, lastSeen: Date.now() }),
    ];
    const { store } = await openLive(server);
    await sleep(80);
    expect(store.getState().machines[0]?.online).toBe(false);
    const callsBefore = server.calls.filter((call) => call.method === "getMachines").length;

    server.machines = [
      apiMachine({ id: "mac_1", name: "MacBook Pro", online: true, lastSeen: Date.now() }),
    ];
    server.simulateDisconnect("bot_1");
    server.simulateReconnect("bot_1");
    await waitFor(() => expect(store.getState().machines[0]?.online).toBe(true));
    expect(server.calls.filter((call) => call.method === "getMachines").length).toBe(callsBefore);
  });

  it("coalesces machine status signals into one reload", async () => {
    const server = serverWithBot();
    addSecondBot(server);
    server.machines = [
      apiMachine({ id: "mac_1", name: "MacBook Pro", online: false, lastSeen: Date.now() }),
    ];
    await openLive(server);
    await sleep(80);
    const callsBefore = server.calls.filter((call) => call.method === "getMachines").length;

    server.machines = [
      apiMachine({ id: "mac_1", name: "MacBook Pro", online: true, lastSeen: Date.now() }),
    ];
    act(() => {
      const signal = {
        type: "machine.status" as const,
        at: Date.now(),
        machineId: "mac_1",
        online: true,
        lastSeen: Date.now(),
      };
      server.emitApp(signal);
      server.emitApp(signal);
      server.emitApp(signal);
    });
    await waitFor(() =>
      expect(server.calls.filter((call) => call.method === "getMachines").length).toBe(
        callsBefore + 1,
      ),
    );
    await sleep(80);
    expect(server.calls.filter((call) => call.method === "getMachines").length).toBe(
      callsBefore + 1,
    );
  });

  it("ignores a slow older machines response after a newer one applied", async () => {
    const server = serverWithBot();
    server.machines = [
      apiMachine({ id: "mac_1", name: "MacBook Pro", online: false, lastSeen: Date.now() }),
    ];
    const { store } = await openLive(server);
    await sleep(80);

    const pending: Array<(value: { machines: ApiMachine[] }) => void> = [];
    server.getMachines = () =>
      new Promise((resolve) => {
        pending.push(resolve);
      });
    const older = store.loadMachines() as Promise<void>;
    const newer = store.loadMachines() as Promise<void>;
    expect(pending).toHaveLength(2);

    pending[1]!({
      machines: [
        apiMachine({
          id: "mac_1",
          name: "MacBook Pro",
          online: false,
          lastSeen: Date.now() - 60_000,
        }),
      ],
    });
    await waitFor(() => expect(store.getState().machines[0]?.online).toBe(false));

    pending[0]!({
      machines: [apiMachine({ id: "mac_1", name: "MacBook Pro", online: true, lastSeen: Date.now() })],
    });
    await Promise.all([older, newer]);
    expect(store.getState().machines[0]?.online).toBe(false);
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

  it("shows dynamic local agent badges on computer detail", () => {
    const oneAgent = demoMachine({ id: "m1", name: "Studio", agentNames: ["opencode"] });
    const twoAgents = demoMachine({
      id: "m2",
      name: "Mini",
      agentNames: ["Antigravity", "Pi"],
    });
    const threeAgents = demoMachine({
      id: "m3",
      name: "Pro",
      agentNames: ["Codex", "Antigravity", "Pi"],
    });
    for (const [machine, expected] of [
      [oneAgent, "opencode"],
      [twoAgents, "Antigravity · Pi"],
      [threeAgents, "3 on"],
    ] as const) {
      cleanup();
      const real = createAppStore({ timing: CURRENT_TIMING_LARGE });
      stores.push(real);
      const snapshot = { ...real.getState(), machines: [machine], machinesAvailable: true };
      render(
        <AppStoreContext.Provider value={{ ...real, getState: () => snapshot }}>
          <MachineDetailScreen machineId={machine.id} />
        </AppStoreContext.Provider>,
      );
      expect(screen.getByText(expected)).toBeTruthy();
    }
  });
});
