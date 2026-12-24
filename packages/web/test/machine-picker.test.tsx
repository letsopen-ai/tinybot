import { afterEach, describe, expect, it } from "vitest";
import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ApiMachine } from "@tinybots/protocol";
import App from "../src/App";
import { createAppStore, type AppStore } from "../src/lib/store";
import { FakeLiveServer } from "./fake-live";
import { CURRENT_TIMING_LARGE } from "./test-helpers";

const stores: AppStore[] = [];

afterEach(() => {
  for (const store of stores.splice(0)) store.destroy();
  localStorage.clear();
});

function setup() {
  const store = createAppStore({ timing: CURRENT_TIMING_LARGE });
  stores.push(store);
  const user = userEvent.setup();
  const view = render(<App store={store} />);
  return { store, user, ...view };
}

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

const machine = (overrides: Partial<ApiMachine> = {}): ApiMachine => ({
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
});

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
  server.machines = [machine()];
  return server;
}

function renderLive(server: FakeLiveServer) {
  const store = createAppStore({ transport: server, storage: memoryStorage() });
  stores.push(store);
  const user = userEvent.setup();
  const view = render(<App store={store} />);
  return { store, user, ...view };
}

function trigger(name: string): HTMLElement {
  return screen.getByRole("button", { name: `Computer, ${name}` });
}

async function openMenu(user: ReturnType<typeof userEvent.setup>) {
  await user.click(screen.getByRole("button", { name: /^Computer, / }));
  return screen.getByRole("menu", { name: "Computer" });
}

describe("header MachinePicker", () => {
  it("shows the bot's pick until a computer is pinned from the menu", async () => {
    const { user, store } = setup();
    const pill = trigger("Sunny’s pick");
    expect(pill.getAttribute("aria-expanded")).toBe("false");
    expect(pill.getAttribute("aria-haspopup")).toBe("menu");

    const menu = await openMenu(user);
    const items = within(menu).getAllByRole("menuitemradio");
    expect(items[0]?.textContent).toBe("Let Sunny choose");
    expect(items[0]?.getAttribute("aria-checked")).toBe("true");
    expect(within(menu).getAllByText(/^(Connected|Not connected)$/).length).toBeGreaterThan(0);
    expect(within(menu).getByRole("menuitem", { name: "Manage computers" })).toBeTruthy();

    await user.click(within(menu).getByRole("menuitemradio", { name: /^MacBook Pro/ }));
    expect(store.getState().bots.find((bot) => bot.id === "sunny")?.pin).toBe("mbp");
    expect(trigger("MacBook Pro")).toBeTruthy();
    expect(screen.queryByRole("menu", { name: "Computer" })).toBeNull();

    // Reopening marks the pin and unchecks the automatic choice.
    const reopened = await openMenu(user);
    expect(
      within(reopened).getByRole("menuitemradio", { name: /Let Sunny choose/ }).getAttribute(
        "aria-checked",
      ),
    ).toBe("false");
    expect(
      within(reopened).getByRole("menuitemradio", { name: /^MacBook Pro/ }).getAttribute(
        "aria-checked",
      ),
    ).toBe("true");
  });

  it("clears the pin with Let <bot> choose and keeps the current pin when reselected", async () => {
    const { user, store } = setup();
    act(() => store.togglePin("sunny", "mbp"));
    expect(trigger("MacBook Pro")).toBeTruthy();

    let menu = await openMenu(user);
    await user.click(within(menu).getByRole("menuitemradio", { name: /^MacBook Pro/ }));
    expect(store.getState().bots.find((bot) => bot.id === "sunny")?.pin).toBe("mbp");
    expect(trigger("MacBook Pro")).toBeTruthy();

    menu = await openMenu(user);
    await user.click(within(menu).getByRole("menuitemradio", { name: /Let Sunny choose/ }));
    expect(store.getState().bots.find((bot) => bot.id === "sunny")?.pin).toBeNull();
    expect(trigger("Sunny’s pick")).toBeTruthy();
  });

  it("lists allowed computers with live connection state and opens Manage computers", async () => {
    const { user, store } = setup();
    act(() => store.saveMachineAccess("win", ["pip"]));

    const menu = await openMenu(user);
    const names = within(menu)
      .getAllByRole("menuitemradio")
      .map((item) => item.textContent);
    expect(names[0]).toBe("Let Sunny choose");
    expect(names.some((name) => name?.includes("Studio PC"))).toBe(false);
    expect(
      within(menu).getByRole("menuitemradio", { name: /^MacBook Pro/ }).textContent,
    ).toContain("Connected");

    await user.click(within(menu).getByRole("menuitem", { name: "Manage computers" }));
    expect(screen.getByRole("dialog", { name: "App settings" })).toBeTruthy();
    expect(store.getState().modalStack.at(-1)).toEqual({ name: "appSettings", page: "computers" });
  });

  it("follows the active bot and keeps pins independent", async () => {
    const { user, store } = setup();
    expect(trigger("Sunny’s pick")).toBeTruthy();

    act(() => store.selectBotTopSession("pip"));
    expect(trigger("Pip’s pick")).toBeTruthy();
    let menu = await openMenu(user);
    expect(
      within(menu).getByRole("menuitemradio", { name: /Let Pip choose/ }).getAttribute("aria-checked"),
    ).toBe("true");
    await user.click(within(menu).getByRole("menuitemradio", { name: /^Office PC/ }));
    expect(store.getState().bots.find((bot) => bot.id === "pip")?.pin).toBe("office");

    act(() => store.selectBotTopSession("sunny"));
    expect(trigger("Sunny’s pick")).toBeTruthy();
    menu = await openMenu(user);
    expect(
      within(menu).getByRole("menuitemradio", { name: /Let Sunny choose/ }).getAttribute(
        "aria-checked",
      ),
    ).toBe("true");
  });

  it("chooses No computer as a saved value distinct from Let choose and switches back", async () => {
    const { user, store } = setup();
    let menu = await openMenu(user);
    const noComputerItem = within(menu).getByRole("menuitemradio", { name: "No computer" });
    expect(noComputerItem.getAttribute("aria-checked")).toBe("false");

    await user.click(noComputerItem);
    expect(store.getState().bots.find((bot) => bot.id === "sunny")?.computerMode).toBe("none");
    expect(store.getState().bots.find((bot) => bot.id === "sunny")?.pin).toBeNull();
    expect(trigger("No computer")).toBeTruthy();
    expect(screen.getAllByText("No computer").length).toBeGreaterThan(1);

    menu = await openMenu(user);
    expect(
      within(menu).getByRole("menuitemradio", { name: "No computer" }).getAttribute("aria-checked"),
    ).toBe("true");
    expect(
      within(menu).getByRole("menuitemradio", { name: /Let Sunny choose/ }).getAttribute("aria-checked"),
    ).toBe("false");

    // Choosing a specific computer switches back from No computer.
    await user.click(within(menu).getByRole("menuitemradio", { name: /^MacBook Pro/ }));
    expect(store.getState().bots.find((bot) => bot.id === "sunny")?.computerMode).toBe("auto");
    expect(store.getState().bots.find((bot) => bot.id === "sunny")?.pin).toBe("mbp");
    expect(trigger("MacBook Pro")).toBeTruthy();

    // No computer and then Let choose restores the auto choice.
    menu = await openMenu(user);
    await user.click(within(menu).getByRole("menuitemradio", { name: "No computer" }));
    menu = await openMenu(user);
    await user.click(within(menu).getByRole("menuitemradio", { name: /Let Sunny choose/ }));
    expect(store.getState().bots.find((bot) => bot.id === "sunny")?.computerMode).toBe("auto");
    expect(store.getState().bots.find((bot) => bot.id === "sunny")?.pin).toBeNull();
    expect(trigger("Sunny’s pick")).toBeTruthy();
  });

  it("closes on Escape and on an outside click", async () => {
    const { user } = setup();
    await openMenu(user);
    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("menu", { name: "Computer" })).toBeNull());

    await openMenu(user);
    await user.click(document.body);
    await waitFor(() => expect(screen.queryByRole("menu", { name: "Computer" })).toBeNull());
  });

  it("saves the pin through the Hub and shows the pinned computer", async () => {
    const server = serverWithBot();
    const { user, store } = renderLive(server);
    await screen.findByRole("button", { name: /App settings/ });
    expect(trigger("Sunny’s pick")).toBeTruthy();

    const menu = await openMenu(user);
    await user.click(within(menu).getByRole("menuitemradio", { name: /^MacBook Pro/ }));
    await waitFor(() =>
      expect(
        server.calls.find(
          (call) =>
            call.method === "updateBot" &&
            (call.args[1] as { pinnedMachineId?: string | null }).pinnedMachineId === "mac_1",
        ),
      ).toBeTruthy(),
    );
    await waitFor(() => expect(trigger("MacBook Pro")).toBeTruthy());
    expect(store.getState().bots[0]?.pin).toBe("mac_1");
  });

  it("saves No computer through the Hub and switches back to a computer", async () => {
    const server = serverWithBot();
    const { user, store } = renderLive(server);
    await screen.findByRole("button", { name: /App settings/ });
    let menu = await openMenu(user);
    await user.click(within(menu).getByRole("menuitemradio", { name: "No computer" }));
    await waitFor(() =>
      expect(
        server.calls.find(
          (call) =>
            call.method === "updateBot" &&
            (call.args[1] as { computerMode?: string }).computerMode === "none",
        ),
      ).toBeTruthy(),
    );
    await waitFor(() => expect(trigger("No computer")).toBeTruthy());
    expect(server.bots[0]?.computerMode).toBe("none");
    expect(server.bots[0]?.pinnedMachineId).toBeNull();
    expect(store.getState().bots[0]?.computerMode).toBe("none");

    menu = await openMenu(user);
    await user.click(within(menu).getByRole("menuitemradio", { name: /^MacBook Pro/ }));
    await waitFor(() =>
      expect(
        server.calls.find(
          (call) =>
            call.method === "updateBot" &&
            (call.args[1] as { pinnedMachineId?: string | null }).pinnedMachineId === "mac_1",
        ),
      ).toBeTruthy(),
    );
    await waitFor(() => expect(trigger("MacBook Pro")).toBeTruthy());
    expect(server.bots[0]?.computerMode).toBe("auto");
    expect(server.bots[0]?.pinnedMachineId).toBe("mac_1");
  });
});
