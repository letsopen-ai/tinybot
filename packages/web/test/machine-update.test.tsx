import { afterEach, describe, expect, it } from "vitest";
import { act, cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ApiMachine, ApiMachineUpdate } from "@tinybots/protocol";
import App from "../src/App";
import { machineUpdateSummary } from "../src/lib/machine-update";
import { createAppStore, type AppStore } from "../src/lib/store";
import { FakeLiveServer } from "./fake-live";
import { CURRENT_TIMING_LARGE } from "./test-helpers";

const stores: AppStore[] = [];

afterEach(() => {
  cleanup();
  for (const store of stores.splice(0)) store.destroy();
  localStorage.clear();
});

function update(overrides: Partial<ApiMachineUpdate> = {}): ApiMachineUpdate {
  return {
    remote: true,
    reason: null,
    latestVersion: "0.3.0",
    available: true,
    job: null,
    ...overrides,
  };
}

function job(phase: NonNullable<ApiMachineUpdate["job"]>["phase"], error: string | null = null) {
  return { phase, version: "0.3.0", progress: null, error, updatedAt: Date.now() };
}

describe("computer update states", () => {
  const summary = (change: Partial<ApiMachineUpdate>, online = true, version = "0.2.0") =>
    machineUpdateSummary({ version, online, update: update(change) })!;

  it("offers a button only when the app can take a web update", () => {
    expect(summary({}).action).toBe("update");
    expect(summary({ remote: null }).action).toBeUndefined();
    expect(summary({ remote: null }).hint).toContain("Check for updates");
    expect(summary({ remote: null }, true, "0.1.0").hint).toContain("latest release from GitHub");
    expect(summary({ remote: false, reason: "deb" }).hint).toContain(".deb");
    expect(summary({ remote: false, reason: "unsupported_platform" }).hint).toContain("platform");
  });

  it("describes each step honestly", () => {
    expect(summary({ available: false, latestVersion: "0.2.0" }).state).toBe("up_to_date");
    expect(summary({ available: false, latestVersion: null }).state).toBe("unknown");
    expect(summary({ available: false }).state).toBe("cannot");
    expect(summary({}, false)).toMatchObject({ state: "offline" });
    expect(summary({}, false).action).toBeUndefined();
    for (const phase of ["waiting", "downloading", "installing", "restarting"] as const) {
      expect(summary({ job: job(phase) }).state).toBe(phase);
      expect(summary({ job: job(phase) }).action).toBeUndefined();
    }
    expect(summary({ job: job("requested") }).state).toBe("starting");
    expect(summary({ job: job("restarting") }, false).state).toBe("restarting");
    const failed = summary({ job: job("failed", "The download did not finish.") });
    expect(failed.text).toContain("The download did not finish.");
    expect(failed.action).toBe("retry");
    expect(summary({ job: job("failed") }, false).action).toBeUndefined();
    expect(summary({ job: job("updated"), available: false }).text).toBe("Updated to version 0.3.0");
  });

  it("retries with the newest release, not the one that failed", () => {
    const failed = summary({ latestVersion: "0.3.1", job: job("failed") });
    expect(failed).toMatchObject({ action: "retry", version: "0.3.1" });
  });

  it("says nothing without a version or a Hub that knows updates", () => {
    expect(machineUpdateSummary({ version: null, online: true, update: update() })).toBeNull();
    expect(machineUpdateSummary({ version: "0.2.0", online: true })).toBeNull();
  });
});

function machine(overrides: Partial<ApiMachine> = {}): ApiMachine {
  return {
    id: "mac_1",
    name: "Studio",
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
    update: update(),
    ...overrides,
  };
}

async function openComputer(server: FakeLiveServer) {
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
  const data = new Map<string, string>();
  const store = createAppStore({
    transport: server,
    storage: {
      getItem: (key: string) => data.get(key) ?? null,
      setItem: (key: string, value: string) => void data.set(key, value),
      removeItem: (key: string) => void data.delete(key),
    },
    timing: CURRENT_TIMING_LARGE,
  });
  stores.push(store);
  const user = userEvent.setup();
  render(<App store={store} />);
  await waitFor(() => expect(store.getState().auth).toBe("ready"));
  act(() => store.openAppSettings("computers"));
  const sheet = await screen.findByRole("dialog", { name: "App settings" });
  const row = await within(sheet).findByRole("button", { name: /Studio, Connected/ });
  expect(row.textContent).toContain("tinybots 0.2.0 · Version 0.3.0 is available");
  await user.click(row);
  return { user, detail: await screen.findByRole("dialog", { name: "Studio" }) };
}

describe("updating from the computer screen", () => {
  it("asks first, then starts the update and shows it", async () => {
    const server = new FakeLiveServer();
    server.machines = [machine()];
    const { user, detail } = await openComputer(server);

    await user.click(within(detail).getByRole("button", { name: "Update" }));
    expect(detail.textContent).toContain("will restart");
    expect(detail.textContent).toContain("Running bot work there is affected");
    await user.click(within(detail).getByRole("button", { name: "Cancel" }));
    expect(server.calls.some((call) => call.method === "updateMachine")).toBe(false);

    await user.click(within(detail).getByRole("button", { name: "Update" }));
    await user.click(within(detail).getByRole("button", { name: "Update and restart" }));
    await within(detail).findByText("Starting the update…");
    expect(within(detail).queryByRole("button", { name: "Update" })).toBeNull();
  });

  it("shows why the Hub refused", async () => {
    const server = new FakeLiveServer();
    server.machines = [machine()];
    server.updateRefusal = "The newest version is now 0.4.0. Check it and try again.";
    const { user, detail } = await openComputer(server);
    await user.click(within(detail).getByRole("button", { name: "Update" }));
    await user.click(within(detail).getByRole("button", { name: "Update and restart" }));
    expect((await within(detail).findByRole("alert")).textContent).toContain("0.4.0");
  });
});
