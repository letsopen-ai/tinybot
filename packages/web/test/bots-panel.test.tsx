import { afterEach, describe, expect, it } from "vitest";
import { act, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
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
    {
      id: "sess_1",
      botId: "bot_1",
      title: "Tokyo flight",
      lastOpenedAt: 1,
      createdAt: 1,
      updatedAt: 1,
    },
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

function openBots(store: AppStore, view?: "overview" | "shared" | "bot", botId?: string) {
  act(() => store.openBots(view, botId));
  return screen.getByRole("dialog");
}

describe("Milestone 1 Bots accordion", () => {
  it("lists Shared memory above the bots in the rail", () => {
    const { store } = setup();
    const panel = openBots(store);
    expect(panel.getAttribute("aria-labelledby")).toBe("modal-title");
    expect(within(panel).getByText("Bots", { selector: "#modal-title" })).toBeTruthy();

    const shared = within(panel).getByRole("button", { name: /^Shared memory/ });
    const rows = within(panel).getAllByRole("button", { name: / settings$/ });
    expect(rows.map((row) => row.getAttribute("aria-label"))).toEqual([
      "Sunny settings",
      "Pip settings",
    ]);
    // Shared memory comes first; the bots follow it in the same rail.
    expect(
      shared.compareDocumentPosition(rows[0]!) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).not.toBe(0);
  });

  it("expands one bot inline with its six sub-pages and 24px icons", async () => {
    const { store, user } = setup();
    const panel = openBots(store);
    const sunny = within(panel).getByRole("button", { name: "Sunny settings" });
    expect(sunny.getAttribute("aria-expanded")).toBe("false");

    await user.click(sunny);
    expect(sunny.getAttribute("aria-expanded")).toBe("true");
    const subnav = within(panel).getByRole("group", { name: "Sunny settings pages" });
    const items = within(subnav).getAllByRole("button");
    expect(items.map((item) => item.textContent)).toEqual([
      "Identity",
      "Model",
      "Memory",
      "Access",
      "Routines",
      "Run limits",
    ]);
    for (const item of items) {
      const icon = item.querySelector("img");
      expect(icon?.getAttribute("width")).toBe("24");
      expect(icon?.getAttribute("src")).toContain("/assets/icons/chrome-light/");
    }
    expect(within(panel).getByTestId("bot-page").getAttribute("aria-label")).toBe(
      "Sunny Identity",
    );

    // Only one bot stays expanded at a time, and there is no panel swap.
    await user.click(within(panel).getByRole("button", { name: "Pip settings" }));
    expect(sunny.getAttribute("aria-expanded")).toBe("false");
    expect(
      within(panel).getByRole("button", { name: "Pip settings" }).getAttribute("aria-expanded"),
    ).toBe("true");
    expect(within(panel).queryByRole("group", { name: "Sunny settings pages" })).toBeNull();
    expect(within(panel).getByRole("group", { name: "Pip settings pages" })).toBeTruthy();
    expect(within(panel).queryByRole("button", { name: /← Bots|Back to Bots/ })).toBeNull();
  });

  it("enters directly on a bot page without stacking a second Bots screen", () => {
    const { store } = setup();
    act(() => store.expandBotsBot("pip", "memory"));
    expect(store.getState().modalStack).toHaveLength(1);
    expect(store.getState().modalStack[0]).toMatchObject({
      name: "bots",
      view: "bot",
      botId: "pip",
      page: "memory",
    });

    const panel = screen.getByRole("dialog");
    expect(
      within(panel).getByRole("button", { name: "Pip settings" }).getAttribute("aria-expanded"),
    ).toBe("true");
    const memory = within(panel).getByRole("button", { name: "Memory" });
    expect(memory.getAttribute("aria-current")).toBe("page");
    expect(within(panel).getByTestId("bot-page").getAttribute("aria-label")).toBe(
      "Pip Memory",
    );
  });

  it("opens Shared memory as its own Bots view", () => {
    const { store } = setup();
    const panel = openBots(store, "shared");
    expect(within(panel).getByText("Bots", { selector: "#modal-title" })).toBeTruthy();
    expect(within(panel).getByRole("heading", { name: "Shared memory", level: 3 })).toBeTruthy();
    expect(
      within(panel).getByRole("button", { name: /^Shared memory/ }).getAttribute("aria-current"),
    ).toBe("page");
    expect(within(panel).getByRole("region", { name: "Shared memory" })).toBeTruthy();
    expect(within(panel).getByRole("list", { name: "Shared memories" })).toBeTruthy();
  });

  it("expands and navigates pages from the keyboard, then dismisses to chat", async () => {
    const { store, user } = setup();
    const panel = openBots(store);
    const sunny = within(panel).getByRole("button", { name: "Sunny settings" });
    sunny.focus();
    expect(document.activeElement).toBe(sunny);
    await user.keyboard("{Enter}");
    expect(sunny.getAttribute("aria-expanded")).toBe("true");

    const memory = within(panel).getByRole("button", { name: "Memory" });
    memory.focus();
    await user.keyboard("{Enter}");
    expect(memory.getAttribute("aria-current")).toBe("page");

    await user.click(within(panel).getByRole("button", { name: "Close" }));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(store.getState().modalStack).toEqual([]);
  });
});

describe("Milestone 1 App settings skeleton", () => {
  it("groups the left nav and switches pages in place", async () => {
    const { store, user } = setup();
    act(() => store.openAppSettings());
    const panel = screen.getByRole("dialog");
    expect(within(panel).getByText("App settings", { selector: "#modal-title" })).toBeTruthy();
    expect(within(panel).queryByText(/tinybots Hub/i)).toBeNull();
    expect(within(panel).getByRole("heading", { name: "AI providers", level: 3 })).toBeTruthy();
    expect(within(panel).getByText("Connections")).toBeTruthy();
    expect(within(panel).getByText("Personal & security")).toBeTruthy();
    expect(within(panel).getByText("Shared data & usage")).toBeTruthy();

    const nav = within(panel).getByRole("navigation", { name: "App settings" });
    expect(
      within(nav)
        .getAllByRole("button")
        .map((button) => button.textContent),
    ).toEqual([
      "AI providers",
      "Connectors",
      "Secrets",
      "Computers",
      "Sign-in & security",
      "Notifications",
      "Appearance",
      "Usage & budget",
      "Data & export",
    ]);

    await user.click(within(nav).getByRole("button", { name: "Computers" }));
    expect(store.getState().modalStack).toHaveLength(1);
    expect(store.getState().modalStack[0]).toMatchObject({
      name: "appSettings",
      page: "computers",
    });
    expect(
      within(panel)
        .getByRole("button", { name: "Computers" })
        .getAttribute("aria-current"),
    ).toBe("page");
    expect(within(panel).getByTestId("app-settings-page").getAttribute("aria-label")).toBe(
      "Computers",
    );
    expect(within(panel).getByRole("heading", { name: "Computers", level: 3 })).toBeTruthy();
  });

  it("keeps Bots underneath so Back returns to the Bots rail", async () => {
    const { store, user } = setup();
    const bots = openBots(store);
    await user.click(within(bots).getByRole("button", { name: /^Shared memory/ }));
    act(() => store.openAppSettings("providers"));
    expect(store.getState().modalStack.map((screen) => screen.name)).toEqual([
      "bots",
      "appSettings",
    ]);

    const panel = screen.getByRole("dialog");
    await user.click(within(panel).getByRole("button", { name: "Back" }));
    expect(store.getState().modalStack.map((screen) => screen.name)).toEqual(["bots"]);
    expect(screen.getByText("Bots", { selector: "#modal-title" })).toBeTruthy();
    expect(screen.getByRole("heading", { name: "Shared memory", level: 3 })).toBeTruthy();
  });
});

describe("Milestone 1 PR 2 real bot pages", () => {
  it("renders each of the six bot pages with its own content", async () => {
    const { store, user } = setup();
    const panel = openBots(store);
    await user.click(within(panel).getByRole("button", { name: "Sunny settings" }));

    // Identity: name, plush theme, personality, soul, save and reset.
    const page = within(panel).getByTestId("bot-page");
    expect(page.getAttribute("aria-label")).toBe("Sunny Identity");
    expect(within(page).getByLabelText("Bot name")).toBeTruthy();
    expect(within(page).getByLabelText("Bot personality")).toBeTruthy();
    expect(within(page).getByLabelText("Soul instructions")).toBeTruthy();
    expect(within(page).getByRole("radiogroup", { name: "Theme for Sunny" })).toBeTruthy();
    expect(within(page).getByRole("button", { name: "Save changes" })).toBeTruthy();
    expect(within(page).getByRole("button", { name: "Use default soul" })).toBeTruthy();

    // Model: connection-level model choice and the providers link.
    await user.click(within(panel).getByRole("button", { name: "Model" }));
    expect(within(panel).getByTestId("bot-model-gateway")).toBeTruthy();
    expect(
      within(panel).getByRole("button", { name: "Use Cloudflare AI Gateway for Sunny" }),
    ).toBeTruthy();
    expect(within(panel).getByRole("button", { name: "Manage connections" })).toBeTruthy();

    // Memory: automatic toggle, private list, read-only shared list, link.
    await user.click(within(panel).getByRole("button", { name: "Memory" }));
    expect(within(panel).getByRole("switch", { name: "Automatic memory" })).toBeTruthy();
    expect(within(panel).getByLabelText("New memory")).toBeTruthy();
    expect(within(panel).getByRole("list", { name: "Memories for Sunny" })).toBeTruthy();
    const inherited = within(panel).getByRole("list", { name: "Inherited shared memories" });
    expect(within(inherited).queryByRole("button")).toBeNull();
    expect(within(panel).getByRole("button", { name: "Shared memory" })).toBeTruthy();

    // Access: allowed computers with pin controls and per-bot connectors.
    await user.click(within(panel).getByRole("button", { name: "Access" }));
    expect(
      within(panel).getByRole("button", { name: "Pin MacBook Pro for Sunny" }),
    ).toBeTruthy();
    expect(within(panel).getByRole("button", { name: "Manage computers" })).toBeTruthy();
    expect(within(panel).getByRole("button", { name: "Manage connectors" })).toBeTruthy();

    // Routines: scoped to this bot, no peer bot switcher.
    await user.click(within(panel).getByRole("button", { name: "Routines" }));
    expect(
      within(panel).getByRole("button", { name: "New routine for Sunny" }),
    ).toBeTruthy();
    expect(within(panel).queryByRole("tablist", { name: "Routines by bot" })).toBeNull();

    // Run limits: per-run caps, routine defaults and the usage link.
    await user.click(within(panel).getByRole("button", { name: "Run limits" }));
    expect(within(panel).getByLabelText("Turn limit")).toBeTruthy();
    expect(within(panel).getByLabelText("Per-run token cap")).toBeTruthy();
    expect(within(panel).getByLabelText("Per-run cost cap in USD")).toBeTruthy();
    expect(
      within(panel).getByRole("switch", { name: "Default caps for routines" }),
    ).toBeTruthy();
    expect(within(panel).getByRole("button", { name: "Save limits" })).toBeTruthy();
    expect(within(panel).getByRole("button", { name: /Usage & budget/ })).toBeTruthy();
  });

  it("writes a shared memory once and shows it on every bot memory page", async () => {
    const server = serverWithBot();
    const { store, user } = renderLive(server);
    await screen.findByRole("button", { name: "App settings" });
    act(() => store.openBots("shared"));
    const panel = screen.getByRole("dialog");

    await user.type(within(panel).getByLabelText("New shared memory"), "Coffee order is flat white.");
    await user.click(within(panel).getByRole("button", { name: "Save memory" }));
    const list = await within(panel).findByRole("list", { name: "Shared memories" });
    await within(list).findByText("Coffee order is flat white.");

    const call = server.calls.find((entry) => entry.method === "createMemory");
    expect(call?.args[1]).toMatchObject({
      text: "Coffee order is flat white.",
      scope: "global",
    });
    expect(server.memories.at(-1)).toMatchObject({ scope: "global", botId: null });

    await user.click(within(panel).getByRole("button", { name: "Sunny settings" }));
    await user.click(within(panel).getByRole("button", { name: "Memory" }));
    const inherited = await within(panel).findByRole("list", {
      name: "Inherited shared memories",
    });
    await within(inherited).findByText("Coffee order is flat white.");
  });
});

describe("Milestone 1 bot card header", () => {
  it("keeps the bot name and avatar static while sessions stay the chat rows", async () => {
    const { store, user } = setup();
    const card = screen.getByRole("region", { name: "Sunny" });
    const name = within(card).getByText("Sunny");
    expect(name.closest("button")).toBeNull();
    expect(within(card).queryByRole("button", { name: /settings|menu/i })).toBeNull();

    const sessions = within(card).getAllByRole("button", { name: /^Open / });
    expect(sessions.length).toBeGreaterThan(0);

    await user.click(name);
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(store.getState().modalStack).toEqual([]);
  });
});

describe("The soul editor", () => {
  it("keeps the owner's draft and refuses to save it over a newer soul", async () => {
    const { store, user } = setup();
    const panel = openBots(store);
    await user.click(within(panel).getByRole("button", { name: "Sunny settings" }));
    const field = () => within(panel).getByLabelText<HTMLTextAreaElement>("Soul instructions");
    const save = () => within(panel).getByRole<HTMLButtonElement>("button", { name: "Save changes" });
    const learn = (soul: string) =>
      act(() => {
        const { personality } = store.getState().bots.find((bot) => bot.id === "sunny")!;
        void store.saveSoul("sunny", { personality, soul });
      });
    // Without a draft the new soul simply appears.
    learn("Learned one.");
    expect(field().value).toBe("Learned one.");
    await user.clear(field());
    await user.type(field(), "My draft.");
    learn("Learned two.");
    expect(field().value).toBe("My draft.");
    expect(save().disabled).toBe(true);
    expect(within(panel).getByText(/changed while you were writing/)).toBeTruthy();
    await user.click(within(panel).getByRole("button", { name: "Show the new soul" }));
    expect(field().value).toBe("Learned two.");
    await user.type(field(), " And mine.");
    await user.click(save());
    expect(store.getState().bots.find((bot) => bot.id === "sunny")!.soul).toBe(
      "Learned two. And mine.",
    );
  });
});
