import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type {
  ApiApproval,
  ApiInboxItem,
  ApiLearnedItem,
  ApiRoutine,
  ApiWorkItem,
} from "@tinybots/protocol";
import App from "../src/App";
import { createAppStore, type AppStore } from "../src/lib/store";
import { FakeLiveServer } from "./fake-live";
import { CURRENT_TIMING_LARGE } from "./test-helpers";

const stores: AppStore[] = [];
const realMatchMedia = window.matchMedia;
let phone = false;

beforeEach(() => {
  phone = false;
  Object.defineProperty(window, "matchMedia", {
    writable: true,
    configurable: true,
    value: (query: string) => ({
      get matches() {
        return phone && query.includes("max-width: 800px");
      },
      media: query,
      onchange: null,
      addListener: () => undefined,
      removeListener: () => undefined,
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
      dispatchEvent: () => false,
    }),
  });
});

afterEach(() => {
  cleanup();
  for (const store of stores.splice(0)) store.destroy();
  localStorage.clear();
  Object.defineProperty(window, "matchMedia", {
    writable: true,
    configurable: true,
    value: realMatchMedia,
  });
});

const MINUTE = 60_000;

function liveServer(): FakeLiveServer {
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
    personality: "Warm.",
    soul: "Soul now.",
    modelConnectionId: "ai_gateway",
    modelId: "fake-model",
    autoMemory: true,
    computerMode: "auto",
    pinnedMachineId: null,
    createdAt: 1,
    updatedAt: 1,
  });
  server.sessions.set("bot_1", [
    { id: "s_a", botId: "bot_1", title: "Chat a", lastOpenedAt: 2, createdAt: 1, updatedAt: 1 },
    { id: "s_b", botId: "bot_1", title: "Chat b", lastOpenedAt: 1, createdAt: 1, updatedAt: 1 },
  ]);
  for (const id of ["s_a", "s_b"]) server.messages.set(id, []);
  return server;
}

/** The Deck of a live bot, with everything read once. */
async function openLive(server: FakeLiveServer, wait = true) {
  const store = createAppStore({ transport: server, storage: null });
  stores.push(store);
  const user = userEvent.setup();
  render(<App store={store} />);
  await screen.findByRole("log", { name: "Chat a with Sunny" });
  act(() => store.openDeck("bot_1"));
  if (wait) await waitFor(() => expect(screen.queryByText("Loading…")).toBeNull());
  return { store, user };
}

const section = (name: string) => screen.getByRole("region", { name });

function lost(id: string, createdAt: number, extra: object = {}): ApiInboxItem {
  return {
    type: "unknown",
    id,
    botId: "bot_1",
    sessionId: "s_a",
    sessionTitle: "Chat a",
    runId: "r",
    toolName: "send_email",
    target: { kind: "connector", id: "c", name: "Mail" },
    summary: `Send ${id} in Mail`,
    reason: "disconnected",
    status: "pending",
    createdAt,
    resolvedAt: null,
    ...extra,
  };
}

function work(runId: string, extra: Partial<ApiWorkItem> = {}): ApiWorkItem {
  return {
    runId,
    botId: "bot_1",
    sessionId: "s_a",
    sessionTitle: "Chat a",
    origin: "chat",
    state: "running",
    waitingOn: null,
    startedAt: Date.now() - 65_000,
    activeMs: 0,
    clockStartedAt: Date.now() - 65_000,
    action: "Reading files",
    computer: null,
    finishedAt: null,
    result: null,
    offlineComputers: [],
    ...extra,
  };
}
const done = (n: number, extra: Partial<ApiWorkItem> = {}): ApiWorkItem =>
  work(`done_${n}`, {
    state: "done",
    finishedAt: Date.now() - n * MINUTE,
    clockStartedAt: null,
    action: null,
    result: `Result ${n}`,
    ...extra,
  });

describe("Deck states", () => {
  it("is honest about an empty bot: every section says so, and nothing is made up", async () => {
    await openLive(liveServer());
    expect(within(section("Inbox")).getByText("Nothing needs you.")).toBeTruthy();
    expect(within(section("Work")).getByText("Nothing yet. Ask Sunny for something below.")).toBeTruthy();
    expect(within(section("Learned")).getByText("Nothing yet. Sunny learns as you chat.")).toBeTruthy();
    expect(
      within(section("Scheduled")).getByText("Nothing scheduled. Ask Sunny to do something later."),
    ).toBeTruthy();
    expect(within(section("Computers")).getByRole("button", { name: "Add computer" })).toBeTruthy();
    expect(screen.getByText("Ready when you are")).toBeTruthy();
    expect(screen.queryByRole("region", { name: /goal/i })).toBeNull();
    expect(screen.queryByRole("progressbar")).toBeNull();
    // Chats have their own place on a desktop.
    expect(screen.queryByRole("region", { name: "Chats" })).toBeNull();
  });

  it("shows loading, then a failure with a retry that works", async () => {
    const server = liveServer();
    server.learned = [
      { type: "memory", id: "m", botId: "bot_1", scope: "bot", text: "Likes tea", at: 1, sessionId: null, sessionTitle: null },
    ];
    let release = () => {};
    server.holdDeckReads = new Promise((resolve) => (release = resolve));
    const real = server.getLearned.bind(server);
    server.getLearned = async (...args) => {
      await real(...args);
      throw new Error("offline");
    };
    const { user } = await openLive(server, false);
    expect(within(section("Learned")).getByText("Loading…")).toBeTruthy();
    release();
    expect(await within(section("Learned")).findByText("Couldn’t load this.")).toBeTruthy();
    expect(within(section("Inbox")).getByText("Nothing needs you.")).toBeTruthy();
    server.getLearned = real;
    await user.click(within(section("Learned")).getByRole("button", { name: "Try again" }));
    expect(await within(section("Learned")).findByText("Likes tea")).toBeTruthy();
  });

  it("keeps what it has while offline, and turns off what can not be sent", async () => {
    const server = liveServer();
    server.inbox = [lost("one", 1)];
    const { store } = await openLive(server);
    await screen.findByRole("button", { name: "It happened" });
    act(() => {
      window.dispatchEvent(new Event("offline"));
    });
    await waitFor(() => expect(store.getState().online).toBe(false));
    expect(screen.getByText("You’re offline")).toBeTruthy();
    expect(screen.getByRole<HTMLButtonElement>("button", { name: "It happened" }).disabled).toBe(true);
    expect(screen.getByRole<HTMLButtonElement>("button", { name: "Send message" }).disabled).toBe(true);
    act(() => {
      window.dispatchEvent(new Event("online"));
    });
    await waitFor(() =>
      expect(screen.getByRole<HTMLButtonElement>("button", { name: "It happened" }).disabled).toBe(
        false,
      ),
    );
  });
});

describe("Deck inbox", () => {
  it("opens the first item, answers it, leaves a receipt and moves focus to the next", async () => {
    const server = liveServer();
    server.inbox = [lost("two", 2), lost("one", 1)];
    const { store, user } = await openLive(server);
    const inbox = section("Inbox");
    await within(inbox).findByRole("heading", { name: "Send two in Mail: did it happen?" });
    expect(within(inbox).getByText("2 waiting for you")).toBeTruthy();
    expect(within(inbox).getByText(/Chat a\. Mail disconnected before it could answer/)).toBeTruthy();
    // The other one is a single line until it is opened.
    expect(
      within(inbox).getByRole("button", { name: /Send one in Mail/ }).getAttribute("aria-expanded"),
    ).toBe("false");

    // A newer item does not push the open one away.
    server.inbox = [lost("three", 3), ...server.inbox];
    act(() => server.emitApp({ type: "inbox.changed", botId: "bot_1", pending: 3 } as never));
    await within(inbox).findByRole("button", { name: /Send three/ });
    expect(within(inbox).getByRole("heading", { level: 3 }).textContent).toContain("Send two");

    await user.click(within(inbox).getByRole("button", { name: "It happened" }));
    await within(inbox).findByText("Marked as done");
    const next = within(inbox).getByRole("heading", { name: /Send three/ });
    expect(document.activeElement).toBe(next);
    expect(screen.getByText(/^Marked as done: Send two/).getAttribute("role")).toBe("status");

    await user.click(within(inbox).getByRole("button", { name: "It didn’t, try again" }));
    await within(inbox).findByText("Sunny will try again");
    await user.click(within(inbox).getByRole("button", { name: "It happened" }));
    await waitFor(() =>
      expect(document.activeElement).toBe(within(inbox).getByRole("heading", { name: "Inbox" })),
    );
    expect(store.getState().inboxCounts?.bot_1).toBe(0);
    expect(within(inbox).queryByRole("heading", { level: 3 })).toBeNull();
  });

  it("shows what was sent only when asked", async () => {
    const server = liveServer();
    server.inbox = [lost("one", 1)];
    const { user } = await openLive(server);
    const asked = () => server.calls.filter((call) => call.method === "getInboxCallDetails").length;
    const button = await screen.findByRole("button", { name: "What was sent?" });
    expect(asked()).toBe(0);
    await user.click(button);
    expect(await screen.findByText("anna@example.com")).toBeTruthy();
    expect(asked()).toBe(1);
    await user.click(screen.getByRole("button", { name: "Hide what was sent" }));
    expect(screen.queryByText("anna@example.com")).toBeNull();
  });

  it("does not promise a retry when the exact call is gone", async () => {
    const server = liveServer();
    server.config.callsAreGone = true;
    server.inbox = [lost("one", 1)];
    const { user } = await openLive(server);
    await user.click(await screen.findByRole("button", { name: "What was sent?" }));
    expect(await screen.findByText(/can't find exactly what was sent/)).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "It didn’t, try again" }));
    expect(await within(section("Inbox")).findByText(/Say it again in the chat/)).toBeTruthy();
    expect(screen.queryByText("Sunny will try again")).toBeNull();
  });

  it("says when the computer reported an error, and still asks", async () => {
    const server = liveServer();
    const target = { kind: "computer", id: "m", name: "MacBook" };
    server.inbox = [lost("one", 1, { target, reportedError: true })];
    await openLive(server);
    expect(await screen.findByText(/The computer reported an error/)).toBeTruthy();
    expect(screen.getByRole("button", { name: "It happened" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "It didn’t, try again" })).toBeTruthy();
  });

  it("brings an item back when the step had already run, with nothing to repeat", async () => {
    const server = liveServer();
    server.inbox = [lost("one", 1)];
    const { user } = await openLive(server);
    const inbox = section("Inbox");
    await user.click(await within(inbox).findByRole("button", { name: "It didn’t, try again" }));
    await within(inbox).findByText("Sunny will try again");
    const target = { kind: "computer", id: "m", name: "MacBook" };
    server.inbox = [lost("one", 1, { target, status: "already_ran" })];
    act(() => server.emitApp({ type: "inbox.changed", botId: "bot_1", pending: 1 } as never));
    expect(await within(inbox).findByText(/MacBook says this step had already run\. Nothing was repeated\./)).toBeTruthy();
    expect(within(inbox).queryByText("Sunny will try again")).toBeNull();
    expect(within(inbox).queryByRole("button", { name: /try again/ })).toBeNull();
    await user.click(within(inbox).getByRole("button", { name: "Got it" }));
    expect(await within(inbox).findByText("Not repeated")).toBeTruthy();
  });

  const pendingApproval = () => {
    const base = {
      id: "apr_1",
      runId: "run_1",
      botId: "bot_1",
      sessionId: "s_b",
      connectorName: "Notion",
      toolName: "create_page",
      createdAt: 5,
      expiresAt: Date.now() + MINUTE,
    };
    return {
      item: { ...base, type: "approval", sessionTitle: "Chat b" } as ApiInboxItem,
      approval: {
        ...base,
        connectorId: "con_1",
        connectorHost: "notion.example",
        arguments: { title: "Trip plan" },
        status: "pending",
        decision: null,
        resolvedAt: null,
      } as ApiApproval,
    };
  };

  it("loads an approval's details when this device missed them", async () => {
    const server = liveServer();
    await openLive(server);
    const { item, approval } = pendingApproval();
    server.approvals.set(approval.id, approval);
    server.inbox = [item];
    act(() => server.emitApp({ type: "inbox.changed", botId: "bot_1", pending: 1 } as never));
    expect(await screen.findByText("Trip plan")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Allow once" })).toBeTruthy();
  });

  it("says why the buttons are missing when the details can not be loaded", async () => {
    const server = liveServer();
    server.config.failListApprovals = true;
    const { item, approval } = pendingApproval();
    server.approvals.set(approval.id, approval);
    server.inbox = [item];
    const { user } = await openLive(server);
    expect(await screen.findByText("The details didn’t load. Open the chat to answer.")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Allow once" })).toBeNull();
    await user.click(within(section("Inbox")).getByRole("button", { name: "Open chat" }));
    await screen.findByRole("log", { name: "Chat b with Sunny" });
    expect(await screen.findByRole("button", { name: "Allow once" })).toBeTruthy();
  });

  it("answers an approval through the shared path, and keeps it when that fails", async () => {
    const server = liveServer();
    const approval: ApiApproval = {
      id: "apr_1",
      runId: "run_1",
      botId: "bot_1",
      sessionId: "s_a",
      connectorId: "con_1",
      connectorName: "Notion",
      connectorHost: "notion.example",
      toolName: "create_page",
      arguments: { title: "Trip plan" },
      status: "pending",
      decision: null,
      createdAt: 5,
      resolvedAt: null,
      expiresAt: Date.now() + MINUTE,
    };
    server.approvals.set(approval.id, approval);
    server.inbox = [
      {
        type: "approval",
        id: approval.id,
        botId: "bot_1",
        sessionId: "s_a",
        sessionTitle: "Chat a",
        runId: "run_1",
        toolName: "create_page",
        connectorName: "Notion",
        createdAt: 5,
        expiresAt: Date.now() + MINUTE,
      } as ApiInboxItem,
    ];
    const { store, user } = await openLive(server);
    const inbox = section("Inbox");
    await within(inbox).findByRole("heading", { name: "Create page in Notion?" });
    expect(await within(inbox).findByText("Trip plan")).toBeTruthy();
    const decide = vi.spyOn(store, "decideApproval");
    const real = server.decideApproval.bind(server);
    server.decideApproval = async () => {
      throw new Error("no");
    };
    await user.click(within(inbox).getByRole("button", { name: "Allow once" }));
    await waitFor(() => expect(decide).toHaveBeenCalledWith("bot_1", "apr_1", "allow_once"));
    expect(within(inbox).getByRole("heading", { name: "Create page in Notion?" })).toBeTruthy();
    server.decideApproval = real;
    await user.click(within(inbox).getByRole("button", { name: "Deny" }));
    expect(await within(inbox).findByText("Denied")).toBeTruthy();
  });
});

describe("Deck work", () => {
  it("puts running work first and pauses and stops each run by itself", async () => {
    const server = liveServer();
    server.work = [
      work("w_wait", { state: "waiting", waitingOn: { kind: "computer", name: "Mac" }, clockStartedAt: null, activeMs: 5_000 }),
      work("w_run", { sessionId: "s_b", sessionTitle: "Chat b" }),
      ...[1, 2, 3, 4, 5].map((n) => done(n)),
      done(6, { state: "failed", result: null }),
    ];
    const { store, user } = await openLive(server);
    const box = section("Work");
    await within(box).findByText("Result 1");
    const active = () => [...box.querySelectorAll("[data-run-id]")].map((row) => row.getAttribute("data-run-id"));
    expect(active()).toEqual(["w_run", "w_wait"]);
    expect(within(box).getByText("1:05")).toBeTruthy();
    expect(screen.getByText("Working on Chat b")).toBeTruthy();
    expect(within(box).queryByText("Result 4")).toBeNull();
    await user.click(within(box).getByRole("button", { name: "3 more" }));
    expect(within(box).getByText("Did not finish")).toBeTruthy();
    // No run of this device to act on, so no buttons that would do nothing.
    expect(within(box).queryByRole("button", { name: "Pause Chat b" })).toBeNull();

    const pause = vi.spyOn(store, "pauseRun").mockImplementation(() => undefined);
    const stop = vi.spyOn(store, "stopRun").mockImplementation(() => undefined);
    act(() => {
      server.emit("bot_1", {
        type: "run.started",
        sessionId: "s_b",
        runId: "w_run",
        run: { id: "w_run", botId: "bot_1", sessionId: "s_b", status: "running", startedAt: 1 },
      } as never);
    });
    await user.click(await within(box).findByRole("button", { name: "Pause Chat b" }));
    expect(pause).toHaveBeenCalledWith("s_b");
    await user.click(within(box).getByRole("button", { name: "Stop Chat b" }));
    expect(stop).toHaveBeenCalledWith("s_b");
  });

  it("opens the chat a finished run came from", async () => {
    const server = liveServer();
    server.work = [done(1, { sessionId: "s_b", sessionTitle: "Chat b" })];
    const { store, user } = await openLive(server);
    await user.click(await within(section("Work")).findByRole("button", { name: /Chat b/ }));
    expect(store.getState().deckOpen).toBe(false);
    expect(await screen.findByRole("log", { name: "Chat b with Sunny" })).toBeTruthy();
  });
});

describe("Deck learned", () => {
  const memory = (id: string, at: number): ApiLearnedItem => ({
    type: "memory",
    id,
    botId: "bot_1",
    scope: "bot",
    text: `Fact ${id}`,
    at,
    sessionId: "s_a",
    sessionTitle: "Chat a",
  });

  it("shows three, then more, and undoes a soul change once", async () => {
    const server = liveServer();
    server.learned = [
      {
        type: "soul",
        id: "soul_1",
        botId: "bot_1",
        text: "Signs off with a wave",
        at: 9,
        sessionId: "s_a",
        sessionTitle: "Chat a",
        previousSoul: "Soul before.",
        soul: "Soul now.",
        undoneAt: null,
        canUndo: true,
      },
      memory("a", 4),
      memory("b", 3),
      memory("c", 2),
    ];
    const { store, user } = await openLive(server);
    const box = section("Learned");
    await within(box).findByText("Signs off with a wave");
    expect(within(box).queryByText("Fact c")).toBeNull();
    await user.click(within(box).getByRole("button", { name: "1 more" }));
    expect(within(box).getByText("Fact c")).toBeTruthy();
    await user.click(
      within(box).getByRole("button", { name: "Undo the soul change: Signs off with a wave" }),
    );
    expect(await within(box).findByText("Undone")).toBeTruthy();
    expect(store.getState().bots[0]!.soul).toBe("Soul before.");
  });

  it("forgets with undo, keeping the row and the focus in place", async () => {
    const store = createAppStore({ timing: CURRENT_TIMING_LARGE });
    stores.push(store);
    const user = userEvent.setup();
    render(<App store={store} />);
    act(() => store.openDeck("sunny"));
    const box = section("Learned");
    const [forget] = within(box).getAllByRole("button", { name: /^Forget: / });
    const text = forget!.getAttribute("aria-label")!.slice("Forget: ".length);
    await user.click(forget!);
    expect(within(box).getByText("Forgotten")).toBeTruthy();
    const undo = within(box).getByRole("button", { name: `Undo, remember again: ${text}` });
    expect(document.activeElement).toBe(undo);
    await user.click(undo);
    expect(within(box).queryByText("Forgotten")).toBeNull();
    expect(document.activeElement).toBe(within(box).getByRole("button", { name: `Forget: ${text}` }));
  });
});

describe("Deck scheduled", () => {
  const item = (id: string, extra: Partial<ApiRoutine> = {}): ApiRoutine =>
    ({
      id,
      botId: "bot_1",
      sessionId: null,
      name: id,
      prompt: "p",
      schedule: { kind: "once", at: Date.now() + 3 * 86_400_000 },
      scheduleText: "once",
      timeZone: "UTC",
      enabled: true,
      nextRunAt: Date.now() + 3 * 86_400_000,
      missedAt: null,
      cancelledAt: null,
      lastRunAt: null,
      lastStatus: null,
      lastReason: null,
      createdAt: 1,
      updatedAt: 1,
      ...extra,
    }) as ApiRoutine;

  it("lists routines with a switch, tasks with cancel and undo, and says why one was missed", async () => {
    const server = liveServer();
    server.routines = [
      item("Task"),
      item("Late", { nextRunAt: null, missedAt: 5, lastReason: "the bot was busy" }),
      item("Brief", {
        schedule: { kind: "every", minutes: 60 },
        scheduleText: "every hour",
      } as Partial<ApiRoutine>),
    ];
    const { user } = await openLive(server);
    const box = section("Scheduled");
    await within(box).findByText("Brief");
    expect(within(box).getByText("The bot was busy.")).toBeTruthy();
    expect(within(box).getByText("Routine")).toBeTruthy();
    expect(within(box).getByText("Every hour")).toBeTruthy();

    await user.click(within(box).getByRole("button", { name: "Cancel: Task" }));
    const undo = await within(box).findByRole("button", { name: "Undo, keep Task" });
    expect(within(box).getByText("Cancelled")).toBeTruthy();
    await waitFor(() => expect(document.activeElement).toBe(undo));
    await user.click(undo);
    expect(await within(box).findByRole("button", { name: "Cancel: Task" })).toBeTruthy();

    const toggle = within(box).getByRole("switch", { name: "Brief" });
    expect(toggle.getAttribute("aria-checked")).toBe("true");
    await user.click(toggle);
    await waitFor(() =>
      expect(
        within(box).getByRole("switch", { name: "Brief" }).getAttribute("aria-checked"),
      ).toBe("false"),
    );
  });
});

describe("Deck computers", () => {
  function demo() {
    const store = createAppStore({ timing: CURRENT_TIMING_LARGE });
    stores.push(store);
    const user = userEvent.setup();
    render(<App store={store} />);
    act(() => store.openDeck("sunny"));
    return { store, user };
  }

  it("chooses with one radio group: let the bot choose, one computer, or none", async () => {
    const { store, user } = demo();
    const sunny = () => store.getState().bots.find((bot) => bot.id === "sunny")!;
    const group = screen.getByRole("radiogroup", { name: "Computer for Sunny" });
    const radio = (name: string | RegExp) =>
      within(group).getByRole<HTMLInputElement>("radio", { name });
    expect(radio(/Let Sunny choose/).checked).toBe(true);
    await user.click(radio(/MacBook Pro/));
    expect(sunny().pin).toBe("mbp");
    await user.click(radio(/No computer/));
    expect(sunny()).toMatchObject({ computerMode: "none", pin: null });
    await user.click(radio(/Let Sunny choose/));
    expect(sunny()).toMatchObject({ computerMode: "auto", pin: null });
  });

  it("shows the bot on the screen of the computer it uses, and an offline one plainly", async () => {
    const { store } = demo();
    const box = section("Computers");
    expect(box.querySelectorAll('.dkTile .dkPc[data-art] .dkScreen img')).toHaveLength(1);
    act(() => store.sendMessage("Check me in.", "tokyo"));
    expect(within(box).getByText("Sunny is using it")).toBeTruthy();
    expect(box.querySelectorAll('.dkTile .dkPc[data-art] .dkScreen img')).toHaveLength(2);
    expect(within(box).getAllByText(/^Last seen/).length).toBeGreaterThan(0);
    for (const image of box.querySelectorAll(".dkPc img")) {
      expect(image.getAttribute("loading")).toBe("lazy");
    }
  });
});

describe("Deck composer and phone", () => {
  it("starts a new chat, and keeps the text when that fails", async () => {
    const server = liveServer();
    const { store, user } = await openLive(server);
    const real = server.createSession.bind(server);
    server.createSession = async () => {
      throw new Error("No room for a chat.");
    };
    const field = () => screen.getByLabelText<HTMLTextAreaElement>("Message Sunny in a new chat");
    await user.type(field(), "Plan a trip");
    await user.click(screen.getByRole("button", { name: "Send message" }));
    expect(await screen.findByText("No room for a chat.")).toBeTruthy();
    expect(field().value).toBe("Plan a trip");
    server.createSession = real;
    await user.click(screen.getByRole("button", { name: "Send message" }));
    await waitFor(() => expect(store.getState().deckOpen).toBe(false));
    expect(server.calls.filter((call) => call.method === "createSession")).toHaveLength(1);
    expect((await screen.findAllByText("Plan a trip")).length).toBeGreaterThan(0);
    expect(store.getState().sessions.filter((session) => session.botId === "bot_1")).toHaveLength(3);
  });

  it("opens from Jump to on a phone, lists the chats, and goes back", async () => {
    phone = true;
    const store = createAppStore({ timing: CURRENT_TIMING_LARGE });
    stores.push(store);
    const user = userEvent.setup();
    render(<App store={store} />);
    const open = async () => {
      await user.click(screen.getByRole("button", { name: "Jump to" }));
      const sheet = await screen.findByRole("dialog", { name: "Jump to" });
      await user.click(within(sheet).getByRole("button", { name: /Sunny’s Deck/ }));
    };
    await open();
    const chats = section("Chats");
    await user.click(within(chats).getByRole("button", { name: /Hotel in Kyoto/ }));
    expect(store.getState().deckOpen).toBe(false);
    expect(screen.getByRole("log", { name: "Hotel in Kyoto with Sunny" })).toBeTruthy();
    await open();
    await user.click(screen.getByRole("button", { name: "Back to chat" }));
    expect(store.getState().deckOpen).toBe(false);
    expect(screen.queryByRole("region", { name: "Sunny’s Deck" })).toBeNull();
  });
});

