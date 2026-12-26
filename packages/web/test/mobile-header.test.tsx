import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import App from "../src/App";
import { createAppStore, getActiveSession, type AppStore } from "../src/lib/store";
import { CURRENT_TIMING_LARGE } from "./test-helpers";

const stores: AppStore[] = [];
const activeId = (store: AppStore): string => getActiveSession(store.getState()).id;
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
  const view = render(<App store={store} />);
  return { store, user, ...view };
}

function toggle(): HTMLElement {
  return screen.getByRole("button", { name: /chat header/i });
}

describe("mobile chat header", () => {
  it("renders the slim header collapsed and drops the bottom tabs", () => {
    setup();
    expect(toggle().getAttribute("aria-expanded")).toBe("false");
    expect(screen.queryByRole("group", { name: "Switch bot" })).toBeNull();
    expect(screen.queryByRole("navigation", { name: "Workspace" })).toBeNull();
    expect(screen.getByRole("button", { name: "Jump to" })).toBeTruthy();
  });

  it("toggles the switcher from the header and the avatar", async () => {
    const { user } = setup();
    await user.click(toggle());
    expect(toggle().getAttribute("aria-expanded")).toBe("true");
    expect(screen.getByRole("group", { name: "Switch bot" })).toBeTruthy();
    await user.click(toggle());
    expect(screen.queryByRole("group", { name: "Switch bot" })).toBeNull();
    await user.click(screen.getByRole("button", { name: /^Open bot strip/ }));
    expect(screen.getByRole("group", { name: "Switch bot" })).toBeTruthy();
  });

  it("selecting a bot switches and collapses", async () => {
    const { user, store } = setup();
    const before = store.getState().activeBotId;
    await user.click(toggle());
    const strip = screen.getByRole("group", { name: "Switch bot" });
    const other = within(strip)
      .getAllByRole("button")
      .find((button) => button.getAttribute("aria-pressed") === "false");
    expect(other).toBeTruthy();
    await user.click(other as HTMLElement);
    expect(store.getState().activeBotId).not.toBe(before);
    expect(toggle().getAttribute("aria-expanded")).toBe("false");
  });

  it("selecting a chat chip collapses", async () => {
    const { user } = setup();
    await user.click(toggle());
    const chips = screen.getByRole("group", { name: /^Chats with/ });
    const other = within(chips)
      .getAllByRole("button")
      .find(
        (button) =>
          button.getAttribute("aria-current") !== "true" &&
          /^Open /.test(button.getAttribute("aria-label") ?? ""),
      );
    await user.click(other as HTMLElement);
    expect(toggle().getAttribute("aria-expanded")).toBe("false");
  });

  it("focusing the composer collapses to the keyboard layout", async () => {
    const { user, container } = setup();
    await user.click(toggle());
    await user.click(screen.getByRole("textbox"));
    expect(toggle().getAttribute("aria-expanded")).toBe("false");
    expect(container.querySelector(".mobileChatHeader.isKeyboard")).toBeTruthy();
    act(() => (document.activeElement as HTMLElement).blur());
    expect(container.querySelector(".mobileChatHeader.isKeyboard")).toBeNull();
  });

  it("collapses when scrolling the thread down and expands on a pull at the top", async () => {
    const { user } = setup();
    const thread = document.getElementById("thread") as HTMLElement;
    await user.click(toggle());
    thread.scrollTop = 80;
    fireEvent.scroll(thread);
    expect(toggle().getAttribute("aria-expanded")).toBe("false");

    thread.scrollTop = 0;
    fireEvent.pointerDown(thread, { clientX: 100, clientY: 100 });
    fireEvent.pointerUp(thread, { clientX: 102, clientY: 170 });
    expect(toggle().getAttribute("aria-expanded")).toBe("true");
  });

  it("expands on a touch pull at the top even when the browser never ends the gesture", () => {
    setup();
    const thread = document.getElementById("thread") as HTMLElement;
    thread.scrollTop = 0;
    fireEvent.touchStart(thread, { touches: [{ clientX: 100, clientY: 100 }] });
    fireEvent.touchMove(thread, { touches: [{ clientX: 102, clientY: 130 }] });
    expect(toggle().getAttribute("aria-expanded")).toBe("false");
    fireEvent.touchMove(thread, { touches: [{ clientX: 102, clientY: 160 }] });
    expect(toggle().getAttribute("aria-expanded")).toBe("true");
    fireEvent.touchCancel(thread);
    expect(toggle().getAttribute("aria-expanded")).toBe("true");
  });

  it("keeps a touch pull alive when Chromium fires pointercancel after the first touchmove", () => {
    setup();
    const thread = document.getElementById("thread") as HTMLElement;
    thread.scrollTop = 0;
    fireEvent.pointerDown(thread, { pointerType: "touch", clientX: 100, clientY: 100 });
    fireEvent.touchStart(thread, { touches: [{ clientX: 100, clientY: 100 }] });
    fireEvent.touchMove(thread, { touches: [{ clientX: 101, clientY: 110 }] });
    fireEvent.pointerCancel(thread, { pointerType: "touch" });
    fireEvent.touchMove(thread, { touches: [{ clientX: 102, clientY: 190 }] });
    fireEvent.touchEnd(thread, { changedTouches: [{ clientX: 102, clientY: 190 }] });
    expect(toggle().getAttribute("aria-expanded")).toBe("true");
  });

  it("ignores touch pulls when the thread is scrolled or the drag is sideways", () => {
    setup();
    const thread = document.getElementById("thread") as HTMLElement;
    thread.scrollTop = 40;
    fireEvent.touchStart(thread, { touches: [{ clientX: 100, clientY: 100 }] });
    fireEvent.touchMove(thread, { touches: [{ clientX: 100, clientY: 200 }] });
    expect(toggle().getAttribute("aria-expanded")).toBe("false");
    thread.scrollTop = 0;
    fireEvent.touchStart(thread, { touches: [{ clientX: 100, clientY: 100 }] });
    fireEvent.touchMove(thread, { touches: [{ clientX: 220, clientY: 160 }] });
    expect(toggle().getAttribute("aria-expanded")).toBe("false");
  });

  it("does not expand on short pulls or when the thread is scrolled", () => {
    setup();
    const thread = document.getElementById("thread") as HTMLElement;
    fireEvent.pointerDown(thread, { clientX: 100, clientY: 100 });
    fireEvent.pointerUp(thread, { clientX: 100, clientY: 120 });
    expect(toggle().getAttribute("aria-expanded")).toBe("false");

    thread.scrollTop = 40;
    fireEvent.pointerDown(thread, { clientX: 100, clientY: 100 });
    fireEvent.pointerUp(thread, { clientX: 100, clientY: 200 });
    expect(toggle().getAttribute("aria-expanded")).toBe("false");
  });

  it("keeps the keyboard layout while focus moves inside the composer and clears it on leaving", async () => {
    const { user, container } = setup();
    const textbox = screen.getByRole("textbox");
    await user.click(textbox);
    expect(container.querySelector(".mobileChatHeader.isKeyboard")).toBeTruthy();
    fireEvent.change(textbox, { target: { value: "hi" } });
    await user.tab();
    expect(document.activeElement?.closest("#composer")).toBeTruthy();
    expect(document.activeElement).not.toBe(textbox);
    expect(container.querySelector(".mobileChatHeader.isKeyboard")).toBeTruthy();
    await user.tab();
    expect(document.activeElement?.closest("#composer")).toBeNull();
    expect(container.querySelector(".mobileChatHeader.isKeyboard")).toBeNull();
  });

  it("sending a message collapses", async () => {
    const { user } = setup();
    fireEvent.change(screen.getByRole("textbox"), { target: { value: "hello" } });
    await user.click(toggle());
    expect(toggle().getAttribute("aria-expanded")).toBe("true");
    await user.click(screen.getByRole("button", { name: /send/i }));
    expect(toggle().getAttribute("aria-expanded")).toBe("false");
  });

  it("swiping the slim header cycles chats, wraps, and does not toggle", () => {
    const { store } = setup();
    const botId = store.getState().activeBotId;
    const ids = store
      .getState()
      .sessions.filter((item) => item.botId === botId)
      .map((item) => item.id);
    expect(ids.length).toBeGreaterThan(1);
    const start = activeId(store);
    const header = toggle();
    fireEvent.pointerDown(header, { clientX: 200, clientY: 20 });
    fireEvent.pointerUp(header, { clientX: 140, clientY: 22 });
    expect(activeId(store)).not.toBe(start);
    fireEvent.click(header);
    expect(toggle().getAttribute("aria-expanded")).toBe("false");
    fireEvent.pointerDown(toggle(), { clientX: 100, clientY: 20 });
    fireEvent.pointerUp(toggle(), { clientX: 160, clientY: 20 });
    expect(activeId(store)).toBe(start);
  });

  it("swipes with touch events on the header and the thread switch chats", () => {
    const { store } = setup();
    const start = activeId(store);
    const header = toggle();
    fireEvent.touchStart(header, { touches: [{ clientX: 250, clientY: 20 }] });
    fireEvent.touchMove(header, { touches: [{ clientX: 200, clientY: 22 }] });
    fireEvent.touchEnd(header, { changedTouches: [{ clientX: 150, clientY: 22 }] });
    const afterHeader = activeId(store);
    expect(afterHeader).not.toBe(start);
    fireEvent.click(header);
    expect(toggle().getAttribute("aria-expanded")).toBe("false");

    const thread = document.getElementById("thread") as HTMLElement;
    fireEvent.touchStart(thread, { touches: [{ clientX: 300, clientY: 300 }] });
    fireEvent.touchEnd(thread, { changedTouches: [{ clientX: 200, clientY: 304 }] });
    expect(activeId(store)).not.toBe(afterHeader);
  });

  it("a cancelled touch gesture and a vertical touch drag do not switch chats", () => {
    const { store } = setup();
    const start = activeId(store);
    const thread = document.getElementById("thread") as HTMLElement;
    fireEvent.touchStart(thread, { touches: [{ clientX: 300, clientY: 300 }] });
    fireEvent.touchCancel(thread);
    fireEvent.touchEnd(thread, { changedTouches: [{ clientX: 100, clientY: 300 }] });
    fireEvent.touchStart(thread, { touches: [{ clientX: 300, clientY: 300 }] });
    fireEvent.touchEnd(thread, { changedTouches: [{ clientX: 200, clientY: 420 }] });
    expect(activeId(store)).toBe(start);
  });

  it("short or vertical header drags do not switch chats", () => {
    const { store } = setup();
    const start = activeId(store);
    fireEvent.pointerDown(toggle(), { clientX: 200, clientY: 20 });
    fireEvent.pointerUp(toggle(), { clientX: 180, clientY: 20 });
    fireEvent.pointerDown(toggle(), { clientX: 200, clientY: 20 });
    fireEvent.pointerUp(toggle(), { clientX: 140, clientY: 120 });
    expect(activeId(store)).toBe(start);
  });

  it("swiping the thread switches chats unless it starts in a code block", () => {
    const { store } = setup();
    const thread = document.getElementById("thread") as HTMLElement;
    const start = activeId(store);
    const pre = document.createElement("pre");
    thread.appendChild(pre);
    fireEvent.pointerDown(pre, { clientX: 300, clientY: 300 });
    fireEvent.pointerUp(pre, { clientX: 200, clientY: 302 });
    expect(activeId(store)).toBe(start);
    fireEvent.pointerDown(thread, { clientX: 300, clientY: 300 });
    fireEvent.pointerUp(thread, { clientX: 200, clientY: 302 });
    expect(activeId(store)).not.toBe(start);
  });

  it("Jump to lists the destinations in a bottom sheet", async () => {
    const { user } = setup();
    await user.click(screen.getByRole("button", { name: "Jump to" }));
    const sheet = await screen.findByRole("dialog", { name: "Jump to" });
    const labels = within(sheet)
      .getAllByRole("button")
      .map((button) => button.textContent);
    expect(labels).toEqual([
      "",
      "Sunny’s Deck3 waiting for you",
      "BotsShared memory & settings",
      "SettingsProviders & devices",
      "RoutinesSunny’s routines",
      "Computers",
    ]);
  });

  it.each([
    ["Bots", /Bots/, "bots"],
    ["Settings", /^Settings/, "appSettings"],
    ["Computers", /^Computers/, "appSettings"],
    ["Routines", /^Routines/, "bots"],
  ])("%s row routes and closes the sheet", async (_name, label, screenName) => {
    const { user, store } = setup();
    await user.click(screen.getByRole("button", { name: "Jump to" }));
    const sheet = await screen.findByRole("dialog", { name: "Jump to" });
    await user.click(within(sheet).getByRole("button", { name: label }));
    expect(store.getState().modalStack[0]?.name).toBe(screenName);
    expect(screen.queryByRole("dialog", { name: "Jump to" })).toBeNull();
  });

  it("Computers opens the computers settings page", async () => {
    const { user, store } = setup();
    await user.click(screen.getByRole("button", { name: "Jump to" }));
    await user.click(
      within(await screen.findByRole("dialog", { name: "Jump to" })).getByRole("button", {
        name: /^Computers/,
      }),
    );
    expect(store.getState().modalStack.at(-1)).toMatchObject({ page: "computers" });
    expect(store.getState().modalStack).toHaveLength(2);
  });

  it("Routines opens the active bot's routines page", async () => {
    const { user, store } = setup();
    await user.click(screen.getByRole("button", { name: "Jump to" }));
    await user.click(
      within(await screen.findByRole("dialog", { name: "Jump to" })).getByRole("button", {
        name: /^Routines/,
      }),
    );
    expect(store.getState().modalStack.at(-1)).toMatchObject({ view: "bot", page: "routines" });
    expect(store.getState().modalStack).toHaveLength(2);
  });

  it("closes with Escape, the close button and a drag down, returning focus to Jump to", async () => {
    const { user } = setup();
    const jump = screen.getByRole("button", { name: "Jump to" });
    await user.click(jump);
    await screen.findByRole("dialog", { name: "Jump to" });
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("dialog", { name: "Jump to" })).toBeNull();
    await waitFor(() => expect(document.activeElement).toBe(jump));

    await user.click(jump);
    await user.click(await screen.findByRole("button", { name: "Close" }));
    expect(screen.queryByRole("dialog", { name: "Jump to" })).toBeNull();

    await user.click(jump);
    const title = await screen.findByRole("heading", { name: "Jump to" });
    const top = title.closest(".mh-sheet-top") as HTMLElement;
    fireEvent.pointerDown(top, { clientY: 10 });
    fireEvent.pointerUp(top, { clientY: 90 });
    expect(screen.queryByRole("dialog", { name: "Jump to" })).toBeNull();
  });
});

describe("desktop shell", () => {
  it("keeps the desktop header and no mobile header", () => {
    mockViewport(false);
    setup();
    expect(screen.queryByRole("button", { name: /chat header/i })).toBeNull();
    expect(screen.getByRole("complementary", { name: "Bots and sessions" })).toBeTruthy();
    vi.restoreAllMocks();
  });
});
