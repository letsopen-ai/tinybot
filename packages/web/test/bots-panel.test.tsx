import { afterEach, describe, expect, it } from "vitest";
import { act, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import App from "../src/App";
import { createAppStore, type AppStore } from "../src/lib/store";
import { CURRENT_TIMING_LARGE } from "./test-helpers";

const stores: AppStore[] = [];

afterEach(() => {
  for (const store of stores.splice(0)) store.destroy();
});

function setup() {
  const store = createAppStore({ timing: CURRENT_TIMING_LARGE });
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
    expect(within(panel).getByText("Shared memory", { selector: "#modal-title" })).toBeTruthy();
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
    expect(within(panel).getByText("AI providers", { selector: "#modal-title" })).toBeTruthy();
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
      "Computers",
      "Sign-in & security",
      "Notifications",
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
    expect(screen.getByText("Shared memory", { selector: "#modal-title" })).toBeTruthy();
  });
});
