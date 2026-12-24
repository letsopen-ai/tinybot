import { afterEach, describe, expect, it, vi } from "vitest";
import { act, render, screen, waitFor, within } from "@testing-library/react";
import type { ApiMachine } from "@tinybots/protocol";
import App from "../src/App";
import { createAppStore, type AppStore } from "../src/lib/store";
import { FakeLiveServer } from "./fake-live";

const stores: AppStore[] = [];
const originalMatchMedia = window.matchMedia;

afterEach(() => {
  for (const store of stores.splice(0)) store.destroy();
  window.matchMedia = originalMatchMedia;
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

function setViewport(mobile: boolean): void {
  window.matchMedia = vi.fn().mockImplementation((query: string) => ({
    matches: query.includes("800px") ? mobile : false,
    media: query,
    onchange: null,
    addListener: () => undefined,
    removeListener: () => undefined,
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
    dispatchEvent: () => false,
  }));
}

const makeMachine = (overrides: Partial<ApiMachine> = {}): ApiMachine => ({
  id: "mac_1",
  name: "MacBook Pro",
  state: "active",
  platform: "macos",
  bots: null,
  toolsHash: null,
  tools: [],
  paused: false,
  nodeVersion: "0.2.0",
  online: true,
  lastSeen: Date.now(),
  createdAt: 1,
  updatedAt: 1,
  ...overrides,
});

function createLiveServer(overrides: { pinnedMachineId?: string | null } = {}) {
  const server = new FakeLiveServer();
  server.connections[0] = {
    ...server.connections[0]!,
    status: "ready",
    config: { gatewayId: "gw", modelId: "fake-model" },
  };
  server.bots.push({
    id: "bot_1",
    name: "Sunny",
    themeColor: "mint-deep",
    personality: "Helper",
    soul: "",
    modelConnectionId: "ai_gateway",
    modelId: "fake-model",
    autoMemory: true,
    computerMode: "auto",
    pinnedMachineId: overrides.pinnedMachineId ?? null,
    createdAt: 1,
    updatedAt: 1,
  });
  server.sessions.set("bot_1", [
    { id: "sess_1", botId: "bot_1", title: "Alpha chat", lastOpenedAt: 2, createdAt: 1, updatedAt: 2 },
    { id: "sess_2", botId: "bot_1", title: "Beta chat", lastOpenedAt: 1, createdAt: 1, updatedAt: 1 },
  ]);
  server.messages.set("sess_1", []);
  server.messages.set("sess_2", []);
  server.machines = [
    makeMachine({ id: "mac_1", name: "MacBook Pro", platform: "macos", online: true }),
    makeMachine({ id: "win_1", name: "Home PC", platform: "windows", online: true }),
  ];
  return server;
}

function renderLive(server: FakeLiveServer) {
  const store = createAppStore({ transport: server, storage: memoryStorage() });
  stores.push(store);
  const view = render(<App store={store} />);
  return { store, ...view };
}

function startRun(server: FakeLiveServer, sessionId = "sess_1", runId = "run_1", extra = {}) {
  server.emit("bot_1", {
    type: "run.started",
    sessionId,
    run: {
      id: runId,
      botId: "bot_1",
      origin: "chat",
      sessionId,
      sessionTitle: sessionId === "sess_1" ? "Alpha chat" : "Beta chat",
      sourceSessionId: sessionId,
      sourceSessionTitle: sessionId === "sess_1" ? "Alpha chat" : "Beta chat",
      status: "running",
      startedAt: Date.now(),
      updatedAt: Date.now(),
      ...extra,
    },
  });
}

describe("active computer indicator in chat header", () => {
  it("shows, switches, ignores connectors, pauses, and clears on finish/disconnect in auto-choose mode", async () => {
    setViewport(false);
    const server = createLiveServer({ pinnedMachineId: null });
    renderLive(server);

    await screen.findByRole("button", { name: "Computer, Sunny’s pick" });
    expect(screen.queryByRole("status", { name: /^Using / })).toBeNull();

    // Run starts without a computer yet.
    act(() => startRun(server));
    await waitFor(() => expect(screen.queryByRole("status", { name: /^Using / })).toBeNull());

    // Remote connector tool carries machineName without machineId — must NOT show as an active computer.
    act(() => {
      server.emit("bot_1", {
        type: "run.tool",
        sessionId: "sess_1",
        runId: "run_1",
        toolName: "docs_search",
        status: "started",
        machineName: "Docs search",
      });
    });
    expect(screen.queryByRole("status", { name: /^Using / })).toBeNull();

    // Computer tool executes on MacBook Pro.
    act(() => {
      server.emit("bot_1", {
        type: "run.tool",
        sessionId: "sess_1",
        runId: "run_1",
        toolName: "cua_screenshot",
        status: "started",
        machineId: "mac_1",
        machineName: "MacBook Pro",
      });
    });
    const macBadge = await screen.findByRole("status", { name: "Using MacBook Pro" });
    expect(macBadge.textContent).toBe("MacBook Pro");
    expect(macBadge.querySelector(".activeComputerDot")).toBeTruthy();

    // Bot switches to Home PC.
    act(() => {
      server.emit("bot_1", {
        type: "run.tool",
        sessionId: "sess_1",
        runId: "run_1",
        toolName: "run_shell",
        status: "started",
        machineId: "win_1",
        machineName: "Home PC",
      });
    });
    const winBadge = await screen.findByRole("status", { name: "Using Home PC" });
    expect(winBadge.textContent).toBe("Home PC");

    // Pausing hides the blinking active computer indicator; resuming brings it back.
    act(() => {
      server.emit("bot_1", { type: "run.paused", sessionId: "sess_1", runId: "run_1" });
    });
    await waitFor(() => expect(screen.queryByRole("status", { name: /^Using / })).toBeNull());
    act(() => {
      server.emit("bot_1", { type: "run.resumed", sessionId: "sess_1", runId: "run_1" });
    });
    expect(await screen.findByRole("status", { name: "Using Home PC" })).toBeTruthy();

    // Machine going offline clears the indicator.
    act(() => {
      server.machines = server.machines.map((m) =>
        m.id === "win_1" ? { ...m, online: false } : m,
      );
      server.emitApp({
        type: "machine.status",
        at: Date.now(),
        machineId: "win_1",
        online: false,
        lastSeen: Date.now(),
      });
    });
    await waitFor(() => expect(screen.queryByRole("status", { name: /^Using / })).toBeNull());

    // Machine back online restores it.
    act(() => {
      server.machines = server.machines.map((m) =>
        m.id === "win_1" ? { ...m, online: true } : m,
      );
      server.emitApp({
        type: "machine.status",
        at: Date.now(),
        machineId: "win_1",
        online: true,
        lastSeen: Date.now(),
      });
    });
    expect(await screen.findByRole("status", { name: "Using Home PC" })).toBeTruthy();

    // Finishing clears it cleanly.
    act(() => {
      server.emit("bot_1", {
        type: "run.finished",
        sessionId: "sess_1",
        runId: "run_1",
        status: "done",
      });
    });
    await waitFor(() => expect(screen.queryByRole("status", { name: /^Using / })).toBeNull());
  });

  it("clears when the stream disconnects and restores from activeRun on reload", async () => {
    setViewport(false);
    const server = createLiveServer({ pinnedMachineId: null });
    renderLive(server);

    await screen.findByRole("button", { name: "Computer, Sunny’s pick" });
    act(() =>
      startRun(server, "sess_1", "run_reload", {
        activeMachineId: "mac_1",
        activeMachineName: "MacBook Pro",
      }),
    );
    expect(await screen.findByRole("status", { name: "Using MacBook Pro" })).toBeTruthy();

    // Disconnect clears the live indicator.
    act(() => server.simulateDisconnect());
    await waitFor(() => expect(screen.queryByRole("status", { name: /^Using / })).toBeNull());

    // Reconnect restores it while the run is still active.
    act(() => server.simulateReconnect());
    expect(await screen.findByRole("status", { name: "Using MacBook Pro" })).toBeTruthy();

    // Failure clears it.
    act(() => {
      server.emit("bot_1", {
        type: "run.finished",
        sessionId: "sess_1",
        runId: "run_reload",
        status: "failed",
      });
    });
    await waitFor(() => expect(screen.queryByRole("status", { name: /^Using / })).toBeNull());
  });

  it("lights up inside the pinned picker when matching, or separately when using a different computer", async () => {
    setViewport(false);
    const server = createLiveServer({ pinnedMachineId: "mac_1" });
    renderLive(server);

    const picker = await screen.findByRole("button", { name: "Computer, MacBook Pro" });
    expect(picker.querySelector(".activeComputerDot")).toBeNull();

    act(() =>
      startRun(server, "sess_1", "run_pin", {
        activeMachineId: "mac_1",
        activeMachineName: "MacBook Pro",
      }),
    );
    await waitFor(() => expect(picker.querySelector(".activeComputerDot")).toBeTruthy());
    // No duplicate pill next to the matching pinned picker.
    expect(screen.queryAllByRole("status", { name: "Using MacBook Pro" })).toHaveLength(1);

    // Switching to Home PC shows a separate badge with the actual computer in use.
    act(() => {
      server.emit("bot_1", {
        type: "run.tool",
        sessionId: "sess_1",
        runId: "run_pin",
        toolName: "run_shell",
        status: "started",
        machineId: "win_1",
        machineName: "Home PC",
      });
    });
    expect(await screen.findByRole("status", { name: "Using Home PC" })).toBeTruthy();
    expect(picker.querySelector(".activeComputerDot")).toBeNull();
  });

  it("shows the compact active computer badge in the mobile header", async () => {
    setViewport(true);
    const server = createLiveServer({ pinnedMachineId: null });
    renderLive(server);

    await screen.findByRole("button", { name: "Jump to" });
    act(() =>
      startRun(server, "sess_1", "run_mob", {
        activeMachineId: "mac_1",
        activeMachineName: "MacBook Pro",
      }),
    );
    const badge = await screen.findByRole("status", { name: "Using MacBook Pro" });
    expect(badge.className).toContain("compact");
    expect(badge.textContent).toBe("MacBook Pro");
  });
});

describe("sidebar working dot indicator", () => {
  it("replaces visible Working text badges with accessible blinking dots in bot cards and chat rows", async () => {
    setViewport(false);
    const server = createLiveServer({ pinnedMachineId: null });
    renderLive(server);

    const botCard = await screen.findByRole("region", { name: "Sunny" });
    act(() => startRun(server, "sess_1", "run_w1"));

    // Bot card header uses a status dot instead of visible "Working" badge text.
    const botStatusEl = botCard.querySelector(".botRunStatus.working") as HTMLElement;
    expect(botStatusEl).toBeTruthy();
    expect(botStatusEl.getAttribute("aria-label")).toBe("Working");
    expect(botStatusEl.getAttribute("title")).toBe("Working");
    expect(botStatusEl.querySelector(".workingDot")).toBeTruthy();
    expect(botStatusEl.querySelector(".srOnly")?.textContent).toBe("Working");

    // Chat row uses a blinking dot and accessible label instead of a .sessionRunStatus text pill.
    const activeRow = within(botCard).getByRole("button", {
      name: "Open Alpha chat with Sunny, working",
    });
    expect(activeRow.querySelector(".sessionRunStatus")).toBeNull();
    expect(activeRow.querySelector(".sessionWorkingDot .workingDot")).toBeTruthy();
    expect(activeRow.querySelector(".sessionWorkingDot .srOnly")?.textContent).toBe("Working");

    // Idle chat stays clean with no dot.
    await act(async () => {
      within(botCard).getByRole("button", { name: "Show all sessions for Sunny" }).click();
    });
    const idleRow = within(botCard).getByRole("button", { name: "Open Beta chat with Sunny" });
    expect(idleRow.querySelector(".sessionWorkingDot")).toBeNull();

    // Two concurrent working runs show dot + numeric count in the bot header.
    act(() => startRun(server, "sess_2", "run_w2"));
    await waitFor(() =>
      expect(botCard.querySelector(".botRunStatus.working .workingCount")?.textContent).toBe("2"),
    );
    expect(botCard.querySelector(".botRunStatus.working")?.getAttribute("aria-label")).toBe(
      "2 working",
    );

    // Paused keeps its explicit text badge.
    act(() => {
      server.emit("bot_1", { type: "run.paused", sessionId: "sess_1", runId: "run_w1" });
    });
    await waitFor(() => expect(activeRow.querySelector(".sessionRunStatus")?.textContent).toBe("Paused"));
    expect(activeRow.querySelector(".sessionWorkingDot")).toBeNull();
  });
});
