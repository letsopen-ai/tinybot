import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import App from "../src/App";
import { AppStoreContext } from "../src/lib/AppContext";
import { MobileSettingsHub } from "../src/components/MobileSettings";
import type { AppState } from "../src/lib/api";
import { createAppStore, type AppStore } from "../src/lib/store";
import { CURRENT_TIMING_LARGE } from "./test-helpers";

const stores: AppStore[] = [];
const realMatchMedia = window.matchMedia;

function mockViewport(mobile: boolean): void {
  Object.defineProperty(window, "matchMedia", {
    writable: true,
    configurable: true,
    value: (query: string) => ({
      matches: mobile && query.includes("max-width: 800px"),
      media: query,
      onchange: null,
      addListener: () => undefined,
      removeListener: () => undefined,
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
      dispatchEvent: () => false,
    }),
  });
}

beforeEach(() => mockViewport(true));
afterEach(() => {
  for (const store of stores.splice(0)) store.destroy();
  Object.defineProperty(window, "matchMedia", {
    writable: true,
    configurable: true,
    value: realMatchMedia,
  });
});

function setup() {
  const store = createAppStore({ timing: CURRENT_TIMING_LARGE });
  stores.push(store);
  const user = userEvent.setup();
  render(<App store={store} />);
  return { store, user };
}

async function jumpTo(user: ReturnType<typeof userEvent.setup>, label: RegExp) {
  await user.click(screen.getByRole("button", { name: "Jump to" }));
  const sheet = await screen.findByRole("dialog", { name: "Jump to" });
  await user.click(within(sheet).getByRole("button", { name: label }));
}

describe("mobile Bots screen", () => {
  it("is full screen with Shared memory first, then the bots", async () => {
    const { user } = setup();
    await jumpTo(user, /^Bots/);
    const dialog = await screen.findByRole("dialog", { name: "Bots" });
    expect(dialog.closest(".mobileFullModal")).toBeTruthy();
    const buttons = within(dialog).getAllByRole("button");
    const names = buttons.map((button) => button.getAttribute("aria-label") ?? button.textContent);
    expect(names[0]).toBe("Back");
    expect(names[1]).toMatch(/^Shared memory/);
    expect(names.slice(2, 4)).toEqual(["Sunny settings", "Pip settings"]);
    expect(within(dialog).queryByRole("navigation", { name: "App settings" })).toBeNull();
  });

  it("expands a bot into six pages and opens one, then goes back to the list", async () => {
    const { user, store } = setup();
    await jumpTo(user, /^Bots/);
    const dialog = await screen.findByRole("dialog", { name: "Bots" });
    await user.click(within(dialog).getByRole("button", { name: "Pip settings" }));
    const grid = within(dialog).getByRole("group", { name: "Pip settings pages" });
    expect(within(grid).getAllByRole("button")).toHaveLength(6);
    await user.click(within(grid).getByRole("button", { name: "Routines" }));
    expect(store.getState().modalStack).toHaveLength(2);
    expect(await screen.findByRole("dialog", { name: "Routines" })).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "Back" }));
    expect(await screen.findByRole("dialog", { name: "Bots" })).toBeTruthy();
  });

  it("opens Shared memory from the top row and Back returns to Bots", async () => {
    const { user } = setup();
    await jumpTo(user, /^Bots/);
    await user.click(await screen.findByRole("button", { name: /^Shared memory/ }));
    expect(await screen.findByRole("dialog", { name: "Shared memory" })).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "Back" }));
    expect(await screen.findByRole("dialog", { name: "Bots" })).toBeTruthy();
  });

  it("Back on the root closes the screen and keeps the chat", async () => {
    const { user, store } = setup();
    await jumpTo(user, /^Bots/);
    await user.click(await screen.findByRole("button", { name: "Back" }));
    await waitFor(() => expect(store.getState().modalStack).toHaveLength(0));
    expect(screen.getByRole("button", { name: /chat header/i })).toBeTruthy();
  });
});

describe("mobile Settings screen", () => {
  it("shows the three desktop groups with one AI providers row and no provider names", async () => {
    const { user } = setup();
    await jumpTo(user, /^Settings/);
    const dialog = await screen.findByRole("dialog", { name: "Settings" });
    const tabs = within(dialog).getAllByRole("tab");
    expect(tabs.map((tab) => tab.textContent)).toEqual(["This bot", "All bots"]);
    expect(tabs[1]?.getAttribute("aria-selected")).toBe("true");
    for (const label of ["Connections", "Personal & security", "Shared data & usage"]) {
      expect(within(dialog).getByText(label)).toBeTruthy();
    }
    for (const label of ["AI providers", "Connectors", "Computers", "Sign-in & security", "Appearance"]) {
      expect(within(dialog).getByRole("button", { name: new RegExp(label) })).toBeTruthy();
    }
    expect(within(dialog).queryByRole("navigation", { name: "App settings" })).toBeNull();
    expect(within(dialog).queryByText(/ChatGPT|OpenRouter|OpenCode|AI Gateway/)).toBeNull();
    await user.click(tabs[0] as HTMLElement);
    const botHub = await screen.findByRole("dialog", { name: "Settings" });
    expect(within(botHub).getByRole("tab", { name: /This bot/ }).getAttribute("aria-selected")).toBe(
      "true",
    );
  });

  it("opens AI providers one level down and Back returns to the hub", async () => {
    const { user } = setup();
    await jumpTo(user, /^Settings/);
    const dialog = await screen.findByRole("dialog", { name: "Settings" });
    await user.click(within(dialog).getByRole("button", { name: /^AI providers/ }));
    const providers = await screen.findByRole("dialog", { name: "AI providers" });
    expect(within(providers).getByRole("button", { name: /ChatGPT/ })).toBeTruthy();
    expect(within(providers).queryByRole("navigation", { name: "App settings" })).toBeNull();
    expect(within(providers).getByRole("heading", { name: "AI providers", level: 2 })).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "Back" }));
    expect(await screen.findByRole("dialog", { name: "Settings" })).toBeTruthy();
  });

  it("keeps the This bot scope after opening a page and going Back", async () => {
    const { user } = setup();
    await jumpTo(user, /^Settings/);
    const dialog = await screen.findByRole("dialog", { name: "Settings" });
    await user.click(within(dialog).getAllByRole("tab")[0] as HTMLElement);
    await user.click(within(dialog).getByRole("button", { name: /^Identity/ }));
    const page = await screen.findByRole("dialog", { name: "Identity" });
    expect(within(page).getAllByRole("heading", { name: "Identity" })).toHaveLength(1);
    await user.click(screen.getByRole("button", { name: "Back" }));
    const hub = await screen.findByRole("dialog", { name: "Settings" });
    expect(within(hub).getAllByRole("tab")[0]?.getAttribute("aria-selected")).toBe("true");
  });

  it("opens an app page full screen and Back returns to the hub", async () => {
    const { user } = setup();
    await jumpTo(user, /^Settings/);
    const dialog = await screen.findByRole("dialog", { name: "Settings" });
    await user.click(within(dialog).getByRole("button", { name: /^Computers/ }));
    expect(await screen.findByRole("dialog", { name: "Computers" })).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "Back" }));
    expect(await screen.findByRole("dialog", { name: "Settings" })).toBeTruthy();
  });
});

describe("mobile Settings row hints", () => {
  function renderHub(patch: (state: AppState) => Partial<AppState>) {
    const real = createAppStore({ timing: CURRENT_TIMING_LARGE });
    stores.push(real);
    const snapshot = { ...real.getState(), ...patch(real.getState()) };
    render(
      <AppStoreContext.Provider value={{ ...real, getState: () => snapshot }}>
        <MobileSettingsHub />
      </AppStoreContext.Provider>,
    );
    return screen.getByRole("button", { name: /^Connectors/ });
  }
  const connector = (id: string, status: "ready" | "error" | "untested") =>
    ({ id, name: id, status }) as unknown as NonNullable<AppState["connectors"]>[number];

  it("counts only ready connectors", () => {
    const row = renderHub(() => ({
      connectors: [connector("a", "ready"), connector("b", "error"), connector("c", "untested")],
    }));
    expect(row.textContent).toContain("1 ready");
  });

  it("says None yet only for a loaded, empty connector list", () => {
    expect(renderHub(() => ({ connectors: [] })).textContent).toContain("None yet");
  });

  it("shows no connector hint while connectors have not loaded", () => {
    expect(renderHub(() => ({ connectors: undefined })).textContent).toBe("Connectors");
  });

  it("counts expired, rejected and unreachable providers as needing attention", () => {
    renderHub((state) => ({
      cloud: {
        ...state.cloud,
        chatgpt: { ...state.cloud.chatgpt, state: "expired" },
        custom: { ...state.cloud.custom, state: "rejected" },
        opencode: { ...state.cloud.opencode, state: "unreachable" },
        openrouter: { ...state.cloud.openrouter, state: "off" },
      },
    }));
    expect(screen.getByRole("button", { name: /^AI providers/ }).textContent).toContain(
      "3 need attention",
    );
  });
});

describe("mobile Settings All bots tab", () => {
  it.each([
    [3, 3, null],
    [5, 5, null],
    [8, 4, "+4"],
  ])("with %i bots shows %i faces and chip %s", (count, faces, chip) => {
    const real = createAppStore({ timing: CURRENT_TIMING_LARGE });
    stores.push(real);
    const base = real.getState();
    const bots = Array.from({ length: count }, (_, i) => ({ ...base.bots[0]!, id: i ? `b${i}` : base.bots[0]!.id }));
    const snapshot = { ...base, bots };
    render(
      <AppStoreContext.Provider value={{ ...real, getState: () => snapshot }}>
        <MobileSettingsHub />
      </AppStoreContext.Provider>,
    );
    const tab = screen.getByRole("tab", { name: "All bots" });
    expect(tab.querySelectorAll(".mScopeFaces img")).toHaveLength(faces);
    expect(tab.querySelector(".mScopeFaces i")?.textContent ?? null).toBe(chip);
  });
});

describe("mobile nested screens", () => {
  it("keep the full-screen chrome for screens opened from a hub", async () => {
    const { user, store } = setup();
    await jumpTo(user, /^Settings/);
    await screen.findByRole("dialog", { name: "Settings" });
    act(() => {
      store.openScreen({ name: "appSettings", page: "computers" });
      store.openScreen({ name: "machine", machineId: "mbp" });
    });
    const detail = await screen.findByRole("dialog", { name: "MacBook Pro" });
    expect(detail.closest(".mobileFullModal")).toBeTruthy();
    expect(within(detail).getByRole("button", { name: "Back" })).toBeTruthy();
    expect(within(detail).queryByRole("button", { name: "Close" })).toBeNull();
    await user.click(within(detail).getByRole("button", { name: "Back" }));
    const computers = await screen.findByRole("dialog", { name: "Computers" });
    expect(computers.closest(".mobileFullModal")).toBeTruthy();
  });

  it("leaves unrelated sheets as bottom sheets", async () => {
    const { store } = setup();
    act(() => store.openScreen({ name: "machine", machineId: "mbp" }));
    const detail = await screen.findByRole("dialog", { name: "MacBook Pro" });
    expect(detail.closest(".mobileFullModal")).toBeNull();
    expect(within(detail).getByRole("button", { name: "Close" })).toBeTruthy();
  });
});

describe("desktop settings panels", () => {
  it("keep the two-column rail layout", async () => {
    mockViewport(false);
    const { store } = setup();
    store.openAppSettings("providers");
    const panel = await screen.findByRole("dialog", { name: "App settings" });
    expect(panel.closest(".settingsPanelModal")).toBeTruthy();
    expect(within(panel).getByRole("navigation", { name: "App settings" })).toBeTruthy();
    expect(within(panel).getByRole("heading", { name: "AI providers", level: 3 })).toBeTruthy();
  });
});
