import { act, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import App from "../src/App";
import { readLastBotId } from "../src/lib/last-bot";
import { createAppStore, type AppStore } from "../src/lib/store";
import { FakeLiveServer } from "./fake-live";

const KEY = "tinybots.lastBotAvatar";
const stores: AppStore[] = [];

afterEach(() => {
  for (const store of stores.splice(0)) store.destroy();
  localStorage.clear();
});

function renderLive(server: FakeLiveServer) {
  const store = createAppStore({ transport: server });
  stores.push(store);
  return { store, ...render(<App store={store} />) };
}

function serverWithBot() {
  const server = new FakeLiveServer();
  server.bots.push({
    id: "bot_1",
    name: "Sunny",
    themeColor: "honey",
    personality: "Warm",
    soul: "Sunny",
    modelConnectionId: "ai_gateway",
    modelId: "fake-model",
    autoMemory: true,
    computerMode: "auto",
    pinnedMachineId: null,
    createdAt: 1,
    updatedAt: 1,
  });
  server.sessions.set("bot_1", [
    { id: "sess_1", botId: "bot_1", title: "One", lastOpenedAt: 2, createdAt: 1, updatedAt: 1 },
    { id: "sess_2", botId: "bot_1", title: "Two", lastOpenedAt: 1, createdAt: 1, updatedAt: 1 },
  ]);
  server.messages.set("sess_1", []);
  server.messages.set("sess_2", []);
  return server;
}

const actor = (container: HTMLElement, selector: string) =>
  container.querySelector(`${selector} .botActor`);

describe("large bot character on gate and loading states", () => {
  it("only trusts the six known ids from storage", () => {
    expect(readLastBotId()).toBe("mint-deep");
    localStorage.setItem(KEY, "../evil");
    expect(readLastBotId()).toBe("mint-deep");
    localStorage.setItem(KEY, "blossom");
    expect(readLastBotId()).toBe("blossom");
  });

  it("shows the last bot working while the app boots, then remembers the active bot", async () => {
    localStorage.setItem(KEY, "citron");
    const view = renderLive(serverWithBot());
    expect(screen.getByText("Loading tinybots…")).toBeTruthy();
    expect(actor(view.container, ".bootActor")?.getAttribute("data-bot")).toBe("citron");
    expect(actor(view.container, ".bootActor")?.getAttribute("data-mode")).toBe("working");
    await screen.findByRole("button", { name: "App settings" });
    expect(localStorage.getItem(KEY)).toBe("honey");
  });

  it("shows an idle character on the sign-in page", async () => {
    const server = new FakeLiveServer();
    server.config.auth401 = true;
    const view = renderLive(server);
    await screen.findByText("Sign in to tinybots");
    expect(actor(view.container, ".signInActor")?.getAttribute("data-mode")).toBe("idle");
  });

  it("shows the bot working while an opened chat loads", async () => {
    const server = serverWithBot();
    const view = renderLive(server);
    await screen.findByRole("button", { name: "App settings" });
    server.getHistory = () => new Promise<never>(() => undefined);
    view.store.selectSession("sess_2");
    await screen.findByText("Loading chat…");
    const loading = actor(view.container, ".chatLoadingActor");
    expect(loading?.getAttribute("data-bot")).toBe("honey");
    expect(loading?.getAttribute("data-mode")).toBe("working");
    expect(view.container.querySelector(".emptyThreadActor")).toBeNull();
  });
});

describe("bot character on empty states and settings", () => {
  it("animates the bot on an empty routines page and follows a theme change", async () => {
    const view = renderLive(serverWithBot());
    await screen.findByRole("button", { name: "App settings" });
    act(() => view.store.openBots("bot", "bot_1", "routines"));
    await screen.findByText("No routines for Sunny yet.");
    expect(actor(document.body, ".mascotMomentActor")?.getAttribute("data-mode")).toBe("idle");

    act(() => view.store.openBots("bot", "bot_1", "identity"));
    const preview = () => actor(document.body, ".botPagePreviewActor")?.getAttribute("data-bot");
    await waitFor(() => expect(preview()).toBe("honey"));
    act(() => view.store.setTheme("bot_1", "obsidian"));
    expect(preview()).toBe("obsidian");
  });
});
