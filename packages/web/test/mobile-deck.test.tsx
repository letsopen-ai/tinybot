import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import App from "../src/App";
import { createAppStore, getActiveBot, type AppStore } from "../src/lib/store";
import { CURRENT_TIMING_LARGE } from "./test-helpers";

const stores: AppStore[] = [];
const realMatchMedia = window.matchMedia;

let mobile = true;
const listeners = new Set<() => void>();

beforeEach(() => {
  mobile = true;
  listeners.clear();
  Object.defineProperty(window, "matchMedia", {
    writable: true,
    configurable: true,
    value: (query: string) => ({
      get matches() {
        return mobile && query.includes("max-width: 800px");
      },
      media: query,
      onchange: null,
      addListener: () => undefined,
      removeListener: () => undefined,
      addEventListener: (_type: string, listener: () => void) => listeners.add(listener),
      removeEventListener: (_type: string, listener: () => void) => listeners.delete(listener),
      dispatchEvent: () => false,
    }),
  });
});

afterEach(() => {
  for (const store of stores.splice(0)) store.destroy();
  Object.defineProperty(window, "matchMedia", {
    writable: true,
    configurable: true,
    value: realMatchMedia,
  });
});

async function openDeck() {
  const store = createAppStore({ timing: CURRENT_TIMING_LARGE });
  stores.push(store);
  const user = userEvent.setup();
  render(<App store={store} />);
  await user.click(screen.getByRole("button", { name: "Jump to" }));
  const sheet = await screen.findByRole("dialog", { name: "Jump to" });
  await user.click(within(sheet).getByRole("button", { name: /^Deck/ }));
  const deck = await screen.findByRole("dialog", { name: "Deck" });
  return { store, user, deck };
}

describe("mobile Deck", () => {
  it("opens full screen with the bot's hero, inbox, computers and chats", async () => {
    const { store, deck } = await openDeck();
    const bot = getActiveBot(store.getState());
    expect(deck.closest(".mobileFullModal")).toBeTruthy();
    expect(within(deck).getByRole("region", { name: `${bot.name}’s Deck` })).toBeTruthy();
    expect(within(deck).getByRole("region", { name: "Inbox" })).toBeTruthy();
    const computers = within(deck).getByRole("region", { name: "Computers" });
    expect(computers).toBeTruthy();
    expect(within(computers).getByText("Not connected")).toBeTruthy();
    expect(within(computers).getByText("Last seen 4h ago")).toBeTruthy();
    expect(within(computers).getAllByText("Connected").length).toBeGreaterThan(0);
    expect(within(deck).getByRole("region", { name: "Chats" })).toBeTruthy();
  });

  it("offers Let {bot} choose and pins/unpins a computer", async () => {
    const { store, user, deck } = await openDeck();
    const bot = getActiveBot(store.getState());
    const auto = within(deck).getByRole("radio", { name: `Let ${bot.name} choose` });
    expect(auto.getAttribute("aria-checked")).toBe("true");
    const radios = within(deck).getAllByRole("radio");
    expect(radios.length).toBeGreaterThan(1);
    await user.click(radios[1] as HTMLElement);
    expect(
      within(deck)
        .getByRole("radio", { name: `Let ${bot.name} choose` })
        .getAttribute("aria-checked"),
    ).toBe("false");
    await user.click(within(deck).getByRole("radio", { name: `Let ${bot.name} choose` }));
    expect(
      within(deck)
        .getByRole("radio", { name: `Let ${bot.name} choose` })
        .getAttribute("aria-checked"),
    ).toBe("true");
  });

  it("tapping a chat selects it and returns to the conversation", async () => {
    const { store, user, deck } = await openDeck();
    const chats = within(within(deck).getByRole("region", { name: "Chats" })).getAllByRole(
      "button",
    );
    const target = chats[1] as HTMLElement;
    await user.click(target);
    await waitFor(() => expect(store.getState().modalStack).toHaveLength(0));
    expect(screen.getByRole("button", { name: /chat header/i })).toBeTruthy();
  });

  it("closes the Deck instead of leaving an empty modal when the viewport widens", async () => {
    const { store } = await openDeck();
    act(() => {
      mobile = false;
      for (const listener of listeners) listener();
    });
    await waitFor(() => expect(store.getState().modalStack).toHaveLength(0));
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("Back closes the Deck", async () => {
    const { store, user } = await openDeck();
    await user.click(screen.getByRole("button", { name: "Back" }));
    await waitFor(() => expect(store.getState().modalStack).toHaveLength(0));
  });
});
