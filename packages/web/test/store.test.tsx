import { selectWork } from "../src/lib/deck";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  accessSummary,
  cloudIssue,
  computersForBot,
  canUseMachine,
  createDemoSnapshot,
  modelLabelForBot,
  statusOf,
  usageMarksForMachine,
} from "../src/lib/api";
import {
  createAppStore,
  getActiveBot,
  getActiveSession,
  getBotComputers,
  getPinnedMachine,
  getTopSessionForBot,
  type AppStore,
} from "../src/lib/store";
import { CURRENT_TIMING_FAST, CURRENT_TIMING_LARGE } from "./test-helpers";

const stores: AppStore[] = [];
afterEach(() => {
  for (const store of stores.splice(0)) store.destroy();
  vi.useRealTimers();
});

function makeStore(timing = CURRENT_TIMING_LARGE): AppStore {
  const store = createAppStore({ timing });
  stores.push(store);
  return store;
}

describe("typed demo state and session behavior", () => {
  it("provides Sunny, Pip, five sessions, six computers and three cloud connections", () => {
    const snapshot = createDemoSnapshot();
    expect(snapshot.bots.map((bot) => bot.name)).toEqual(["Sunny", "Pip"]);
    expect(snapshot.bots.map((bot) => bot.theme)).toEqual(["apricot", "mint-deep"]);
    expect(snapshot.bots.every((bot) => bot.pin === null)).toBe(true);
    expect(snapshot.sessions.map((session) => session.title)).toEqual([
      "Tokyo flight",
      "Hotel in Kyoto",
      "Passport renewal",
      "Project notes",
      "Weekly report",
    ]);
    expect(snapshot.machines).toHaveLength(6);
    expect(snapshot.machines.map((machine) => machine.name)).toEqual([
      "MacBook Pro",
      "Studio PC",
      "Office PC",
      "Travel Mac",
      "Home PC",
      "Archive Mac",
    ]);
    expect(snapshot.machines.every((machine) => machine.botAccess === null)).toBe(true);
    expect(Object.keys(snapshot.cloud)).toEqual([
      "gateway",
      "chatgpt",
      "custom",
      "opencode",
      "openrouter",
    ]);
    expect(snapshot.cloud.gateway?.model).toBe("google/sample");
    expect(snapshot.cloud.custom?.keyStored).toBe(true);
  });

  it("sorts computer icons by each bot's own last use with unused machines last", () => {
    const state = makeStore().getState();
    expect(computersForBot(state.machines, state.bots, "sunny").map((m) => m.name)).toEqual([
      "MacBook Pro",
      "Studio PC",
      "Travel Mac",
      "Office PC",
      "Home PC",
      "Archive Mac",
    ]);
    expect(computersForBot(state.machines, state.bots, "pip").map((m) => m.name)).toEqual([
      "Office PC",
      "MacBook Pro",
      "Studio PC",
      "Travel Mac",
      "Home PC",
      "Archive Mac",
    ]);
  });

  it("moves selected sessions to the top, keeps drafts per session and preserves selection on expand", () => {
    const store = makeStore();
    const state = store.getState();
    expect(getActiveBot(state).name).toBe("Sunny");
    expect(getActiveSession(state).title).toBe("Tokyo flight");

    store.setDraft("tokyo", "draft for tokyo");
    store.selectSession("kyoto");
    expect(getActiveSession(store.getState()).title).toBe("Hotel in Kyoto");
    expect(getActiveSession(store.getState()).draft).toBe("");
    store.setDraft("kyoto", "draft for kyoto");
    expect(getTopSessionForBot(store.getState(), "sunny").title).toBe("Hotel in Kyoto");

    store.toggleSessions("sunny");
    expect(store.getState().bots[0]?.expanded).toBe(true);
    expect(getActiveBot(store.getState()).name).toBe("Sunny");
    expect(getActiveSession(store.getState()).id).toBe("kyoto");

    store.selectSession("tokyo");
    expect(getActiveSession(store.getState()).draft).toBe("draft for tokyo");
    store.selectSession("kyoto");
    expect(getActiveSession(store.getState()).draft).toBe("draft for kyoto");
    store.selectSession("weekly-report");
    expect(getActiveBot(store.getState()).name).toBe("Pip");
    expect(getActiveSession(store.getState()).title).toBe("Weekly report");
    expect(store.getState().sessions.find((s) => s.id === "kyoto")?.draft).toBe("draft for kyoto");
  });

  it("shares pin, theme, model and auto-memory across a bot's sessions but not other bots", () => {
    const store = makeStore();
    store.togglePin("sunny", "mbp");
    store.setTheme("sunny", "honey");
    store.setAutoMemory("sunny", false);
    expect(store.selectModel("sunny", "custom")).toBe(true);

    store.selectSession("kyoto");
    let sunny = getActiveBot(store.getState());
    expect(sunny.pin).toBe("mbp");
    expect(sunny.theme).toBe("honey");
    expect(sunny.model).toBe("custom");
    expect(sunny.autoMemory).toBe(false);

    store.selectSession("project-notes");
    const pip = getActiveBot(store.getState());
    expect(pip.pin).toBeNull();
    expect(pip.theme).toBe("mint-deep");
    expect(pip.model).toBe("chatgpt");
    expect(pip.autoMemory).toBe(true);

    store.selectSession("tokyo");
    sunny = getActiveBot(store.getState());
    expect(sunny.pin).toBe("mbp");
    expect(sunny.theme).toBe("honey");
    expect(sunny.model).toBe("custom");
  });
});

describe("task runs, receipts and usage marks", () => {
  it("moves through its actions, holds when paused past completion, resumes and delivers the result to the origin session", () => {
    vi.useFakeTimers();
    const store = makeStore(CURRENT_TIMING_FAST);
    store.sendMessage("Check me in. I prefer window seats on evening flights.");
    let state = store.getState();
    let sunny = getActiveBot(state);
    expect(sunny.run).toMatchObject({ action: "Opening your booking", paused: false, machines: ["mbp"], sessionId: "tokyo" });
    const tokyo = state.sessions.find((session) => session.id === "tokyo")!;
    expect(tokyo.memoryReceipts).toHaveLength(1);
    expect(state.memories.some((memory) => memory.text === "Prefers window seats on evening flights")).toBe(true);

    vi.advanceTimersByTime(100);
    sunny = getActiveBot(store.getState());
    expect(sunny.run?.action).toBe("Selecting window seat 14A");

    store.pauseRun("sunny");
    expect(getActiveBot(store.getState()).run?.paused).toBe(true);
    vi.advanceTimersByTime(10_000);
    expect(getActiveBot(store.getState()).run?.action).toBe("Selecting window seat 14A");
    expect(getActiveBot(store.getState()).run?.paused).toBe(true);

    store.selectSession("tokyo");
    expect(getActiveBot(store.getState()).run?.sessionId).toBe("tokyo");
    // Repeat submission in the running chat is ignored while its task is active.
    const messagesBefore = getActiveSession(store.getState()).messages.length;
    store.sendMessage("Another request");
    expect(getActiveSession(store.getState()).messages.length).toBe(messagesBefore);

    store.resumeRun("sunny");
    vi.advanceTimersByTime(200);
    expect(getActiveBot(store.getState()).run?.action).toBe("Confirming check-in");
    vi.advanceTimersByTime(100);
    state = store.getState();
    sunny = getActiveBot(state);
    expect(sunny.run).toBeNull();

    const origin = state.sessions.find((session) => session.id === "tokyo")!;
    const other = state.sessions.find((session) => session.id === "passport")!;
    expect(origin.taskReceipts.map((receipt) => receipt.text)).toContain(
      "Checked in for Tokyo. You’re in 14A, a window seat.",
    );
    expect(other.taskReceipts).toHaveLength(0);
  });

  it("stops a paused run with a receipt only in the starting session", () => {
    vi.useFakeTimers();
    const store = makeStore(CURRENT_TIMING_FAST);
    store.sendMessage("Check me in.");
    store.pauseRun("sunny");
    vi.advanceTimersByTime(1000);
    store.selectSession("kyoto");
    store.stopRun("sunny");
    const state = store.getState();
    expect(getActiveBot(state).run).toBeNull();
    const tokyo = state.sessions.find((session) => session.id === "tokyo")!;
    const kyoto = state.sessions.find((session) => session.id === "kyoto")!;
    expect(tokyo.taskReceipts.at(-1)?.kind).toBe("stopped");
    expect(tokyo.taskReceipts.at(-1)?.text).toContain("Stopped on MacBook Pro.");
    expect(kyoto.taskReceipts).toHaveLength(0);
  });

  it("stops every parallel chat using a machine when the bot loses access", () => {
    vi.useFakeTimers();
    const store = makeStore(CURRENT_TIMING_FAST);
    store.sendMessage("Check me in on MacBook Pro.");
    store.selectSession("kyoto");
    store.sendMessage("Check me in on MacBook Pro.");
    let state = store.getState();
    const tokyo = state.sessions.find((session) => session.id === "tokyo")!;
    const kyoto = state.sessions.find((session) => session.id === "kyoto")!;
    expect(tokyo.run?.machines).toEqual(["mbp"]);
    expect(kyoto.run?.machines).toEqual(["mbp"]);

    store.saveMachineAccess("mbp", ["pip"]);
    state = store.getState();
    expect(state.sessions.find((session) => session.id === "tokyo")?.run).toBeNull();
    expect(state.sessions.find((session) => session.id === "kyoto")?.run).toBeNull();
    expect(selectWork(state, "sunny").active).toEqual([]);
    expect(state.bots.find((bot) => bot.id === "sunny")?.run).toBeNull();
    expect(state.sessions.find((session) => session.id === "tokyo")?.taskReceipts.at(-1)).toMatchObject({
      kind: "stopped",
      text: "Sunny’s task stopped because it has no remaining computers.",
    });
    expect(state.sessions.find((session) => session.id === "kyoto")?.taskReceipts.at(-1)).toMatchObject({
      kind: "stopped",
      text: "Sunny’s task stopped because it has no remaining computers.",
    });
    vi.advanceTimersByTime(60_000);
    expect(store.getState().sessions.find((session) => session.id === "tokyo")?.run).toBeNull();
    expect(store.getState().sessions.find((session) => session.id === "kyoto")?.run).toBeNull();
  });

  it("supports multiple machines in one task and keeps usage marks separate per bot", () => {
    vi.useFakeTimers();
    const store = makeStore(CURRENT_TIMING_FAST);
    store.sendMessage("Find the latest draft on MacBook Pro and Home PC.");
    let state = store.getState();
    let sunny = getActiveBot(state);
    expect(sunny.run?.machines).toEqual(["mbp", "home"]);
    expect(usageMarksForMachine(state.machines, state.bots, "mbp").map((mark) => mark.botName)).toEqual([
      "Sunny",
    ]);
    expect(usageMarksForMachine(state.machines, state.bots, "home").map((mark) => mark.botName)).toEqual([
      "Sunny",
    ]);

    store.pauseRun("sunny");
    state = store.getState();
    expect(usageMarksForMachine(state.machines, state.bots, "mbp")[0]?.state).toBe("paused");
    expect(usageMarksForMachine(state.machines, state.bots, "home")[0]?.state).toBe("paused");
  });

  it("tracks shared multi-bot work on one machine independently", () => {
    vi.useFakeTimers();
    const store = makeStore(CURRENT_TIMING_FAST);
    store.sendMessage("Check me in.");
    store.selectSession("project-notes");
    store.sendMessage("Find the latest draft in my project folder.");
    let state = store.getState();
    const sunny = state.bots.find((bot) => bot.id === "sunny")!;
    const pip = state.bots.find((bot) => bot.id === "pip")!;
    expect(sunny.run?.machines).toEqual(["mbp"]);
    expect(pip.run?.machines).toEqual(["mbp"]);
    expect(usageMarksForMachine(state.machines, state.bots, "mbp").map((mark) => `${mark.botName}:${mark.state}`)).toEqual([
      "Sunny:working",
      "Pip:working",
    ]);

    store.pauseRun("sunny");
    state = store.getState();
    expect(usageMarksForMachine(state.machines, state.bots, "mbp").map((mark) => `${mark.botName}:${mark.state}`)).toEqual([
      "Sunny:paused",
      "Pip:working",
    ]);
    store.stopRun("sunny");
    state = store.getState();
    expect(usageMarksForMachine(state.machines, state.bots, "mbp").map((mark) => mark.botName)).toEqual([
      "Pip",
    ]);
  });
});

describe("blocked sends and model connections", () => {
  it.each([
    ["expired ChatGPT", "chatgpt", (s: AppStore) => s.setChatGptState("expired"), "Your ChatGPT connection expired"],
    ["disabled gateway", "gateway", (s: AppStore) => s.disconnectConnection("gateway"), "Configure Cloudflare AI Gateway"],
    ["unreachable custom API", "custom", (s: AppStore) => s.setCustomState("unreachable"), "unreachable"],
  ])(
    "preserves the draft and creates no memory or activity for %s",
    (_label, connection, makeIssue, expectedIssue) => {
      const store = makeStore();
      if (connection !== "gateway") {
        expect(store.selectModel("sunny", connection as "chatgpt" | "custom")).toBe(true);
      }
      makeIssue(store);
      const before = store.getState();
      const memoryCount = before.memories.length;
      const sessionBefore = before.sessions.find((session) => session.id === "tokyo")!;
      const messageCount = sessionBefore.messages.length;

      const text = "Remember that I prefer window seats on evening flights.";
      store.sendMessage(text);
      const after = store.getState();
      const sessionAfter = after.sessions.find((session) => session.id === "tokyo")!;
      expect(sessionAfter.blocked).toBe(true);
      expect(sessionAfter.draft).toBe(text);
      expect(sessionAfter.messages).toHaveLength(messageCount);
      expect(sessionAfter.memoryReceipts).toHaveLength(0);
      expect(after.memories).toHaveLength(memoryCount);
      expect(getActiveBot(after).run).toBeNull();
      expect(cloudIssue(after.cloud[getActiveBot(after).model])).toContain(expectedIssue);
      expect(JSON.stringify(after.cloud)).not.toContain("sk-");
    },
  );

  it("clears blocked state after recovery and resends explicitly", () => {
    const store = makeStore();
    expect(store.selectModel("sunny", "chatgpt")).toBe(true);
    store.setChatGptState("expired");
    const text = "Remember that I prefer window seats on evening flights.";
    store.sendMessage(text);
    expect(store.getState().sessions.find((s) => s.id === "tokyo")?.blocked).toBe(true);
    store.setChatGptState("connected");
    expect(store.getState().sessions.find((s) => s.id === "tokyo")?.blocked).toBe(false);
    const session = store.getState().sessions.find((s) => s.id === "tokyo")!;
    store.sendMessage(session.draft, session.id);
    const after = store.getState();
    const tokyo = after.sessions.find((s) => s.id === "tokyo")!;
    expect(tokyo.messages).toHaveLength(4);
    expect(tokyo.draft).toBe("");
    expect(tokyo.blocked).toBe(false);
    expect(tokyo.memoryReceipts).toHaveLength(1);
    expect(getActiveBot(after).run).not.toBeNull();
  });

  it("models all three connections and never auto-switches a bot", () => {
    const store = makeStore();
    let state = store.getState();
    expect(statusOf(state.cloud.gateway!)).toBe("Key saved");
    expect(statusOf(state.cloud.chatgpt!)).toBe("Connected");
    expect(statusOf(state.cloud.custom!)).toBe("Key saved");
    expect(modelLabelForBot(getActiveBot(state), state.cloud)).toBe("AI Gateway · google/sample");

    store.setGatewayBilling("credits");
    expect(statusOf(store.getState().cloud.gateway!)).toBe("Cloudflare credits");
    store.setGatewayBilling("keys");
    expect(store.getState().cloud.gateway?.state).toBe("keys");

    expect(store.selectModel("sunny", "custom")).toBe(true);
    state = store.getState();
    expect(modelLabelForBot(getActiveBot(state), state.cloud)).toBe("Custom API · sample-model");
    expect(state.bots.find((b) => b.id === "pip")?.model).toBe("chatgpt");

    store.disconnectConnection("custom");
    expect(statusOf(store.getState().cloud.custom!)).toBe("Not configured");
    expect(store.getState().cloud.custom?.keyStored).toBe(false);
    expect(store.selectModel("sunny", "custom")).toBe(false);
    expect(getActiveBot(store.getState()).model).toBe("custom");

    store.setCustomState("settings");
    expect(statusOf(store.getState().cloud.custom!)).toBe("Key missing");
    store.setCustomState("stored");
    expect(statusOf(store.getState().cloud.custom!)).toBe("Key saved");
    expect(store.getState().cloud.custom?.keyStored).toBe(true);
    store.setCustomState("rejected");
    expect(statusOf(store.getState().cloud.custom!)).toBe("Key rejected");
    store.setCustomState("stored");
    store.setCustomState("unreachable");
    expect(statusOf(store.getState().cloud.custom!)).toBe("Endpoint unreachable");
  });
});

describe("computers, access, pins, notes and pairing", () => {
  it("clears only the affected bot's pin when access is removed and explains why", () => {
    const store = makeStore();
    store.togglePin("sunny", "mbp");
    store.togglePin("pip", "mbp");
    store.saveMachineAccess("mbp", ["pip"]);
    let state = store.getState();
    const sunny = state.bots.find((bot) => bot.id === "sunny")!;
    const pip = state.bots.find((bot) => bot.id === "pip")!;
    expect(sunny.pin).toBeNull();
    expect(pip.pin).toBe("mbp");
    const tokyo = state.sessions.find((session) => session.id === "tokyo")!;
    expect(tokyo.taskReceipts.some((receipt) => receipt.text.includes("MacBook Pro was unpinned because Sunny lost access."))).toBe(true);
    const mac = state.machines.find((machine) => machine.id === "mbp")!;
    expect(canUseMachine(mac, "sunny")).toBe(false);
    expect(canUseMachine(mac, "pip")).toBe(true);

    store.saveMachineAccess("mbp", null);
    state = store.getState();
    expect(state.bots.find((bot) => bot.id === "sunny")?.pin).toBeNull();
    expect(state.bots.find((bot) => bot.id === "pip")?.pin).toBe("mbp");
    expect(canUseMachine(state.machines.find((machine) => machine.id === "mbp")!, "sunny")).toBe(true);
  });

  it("supports restricted, empty and default access summaries", () => {
    const store = makeStore();
    let state = store.getState();
    const mac = state.machines.find((machine) => machine.id === "mbp")!;
    expect(accessSummary(mac.botAccess, state.bots)).toBe("All bots (default) · Sunny, Pip");
    store.saveMachineAccess("mbp", ["sunny"]);
    state = store.getState();
    expect(accessSummary(state.machines.find((machine) => machine.id === "mbp")!.botAccess, state.bots)).toBe("Restricted to Sunny");
    store.saveMachineAccess("mbp", []);
    state = store.getState();
    expect(accessSummary(state.machines.find((machine) => machine.id === "mbp")!.botAccess, state.bots)).toBe("No bots have access");
    expect(getBotComputers(state, "sunny").some((machine) => machine.id === "mbp")).toBe(false);
  });

  it("adds author-attributed machine notes only for allowed bots without touching memory", () => {
    const store = makeStore();
    const memoryCount = store.getState().memories.length;
    expect(store.addMachineNote("mbp", "Safari is signed in.")).toBeNull();
    let state = store.getState();
    let mac = state.machines.find((machine) => machine.id === "mbp")!;
    expect(mac.notes[0]).toMatchObject({ authorBotId: "sunny", text: "Safari is signed in." });

    store.selectSession("project-notes");
    expect(store.addMachineNote("mbp", "Drafts live in Projects.")).toBeNull();
    state = store.getState();
    mac = state.machines.find((machine) => machine.id === "mbp")!;
    expect(mac.notes[0]).toMatchObject({ authorBotId: "pip", text: "Drafts live in Projects." });
    expect(state.memories).toHaveLength(memoryCount);

    store.saveMachineAccess("mbp", ["pip"]);
    store.selectSession("tokyo");
    expect(store.addMachineNote("mbp", "Blocked note")).toBe("Unavailable to Sunny");
    expect(store.addMachineNote("mbp", "api_key: hidden")).toBe("Unavailable to Sunny");
    store.selectSession("project-notes");
    expect(store.addMachineNote("mbp", "token: hidden")).toBe("Enter a short note without credentials.");
    expect(store.getState().memories).toHaveLength(memoryCount);
  });

  it("pairs a computer with validation, default all-bot access and all tools off", () => {
    vi.useFakeTimers();
    const store = makeStore();
    store.openScreen({ name: "pair" });
    expect(store.getState().pairing?.code).toMatch(/^[0-9A-HJKMNP-TV-Z]{12}$/);
    expect(store.simulateCodeEntry()).toBe(true);
    expect(store.getState().modalStack.at(-1)?.name).toBe("approval");
    expect(store.approveComputer("Bad Name", null)).toBe("Choose a unique, valid short name.");
    expect(store.approveComputer("mbp", null)).toBe("Choose a unique, valid short name.");
    expect(store.approveComputer("new-mac", ["pip"])).toBeNull();
    let state = store.getState();
    const newMachine = state.machines.find((machine) => machine.id === "new-mac")!;
    expect(newMachine).toMatchObject({
      name: "new-mac",
      os: "macOS",
      online: true,
      botAccess: ["pip"],
      tools: { screen: false, folders: false, commands: false, agentCli: false },
    });
    expect(state.modalStack.at(-1)).toEqual({ name: "machine", machineId: "new-mac" });

    store.openScreen({ name: "pair" });
    store.simulateCodeEntry();
    expect(store.approveComputer("another-mac", null)).toBeNull();
    state = store.getState();
    expect(state.machines.find((machine) => machine.id === "another-mac")?.botAccess).toBeNull();
  });

  it("expires single-use pairing codes and regenerates them", () => {
    vi.useFakeTimers();
    const store = makeStore();
    store.startPairing();
    const firstCode = store.getState().pairing?.code;
    vi.advanceTimersByTime(600_001);
    expect(store.simulateCodeEntry()).toBe(false);
    expect(store.getState().pairing?.code).not.toBe(firstCode);
    expect(store.simulateCodeEntry()).toBe(true);
  });
});

describe("memory behavior", () => {
  it("saves, undoes, restores, edits and respects the per-bot auto-memory switch", () => {
    const store = makeStore();
    store.sendMessage("I prefer window seats on evening flights.");
    let state = store.getState();
    const tokyo = state.sessions.find((session) => session.id === "tokyo")!;
    const memory = state.memories.find((item) => item.text === "Prefers window seats on evening flights");
    expect(memory).toBeTruthy();
    expect(tokyo.memoryReceipts).toHaveLength(1);
    const memoryId = memory!.id;
    const count = state.memories.length;

    store.undoMemory(memoryId);
    expect(store.getState().memories.find((item) => item.id === memoryId)?.deleted).toBe(true);
    store.restoreMemory(memoryId);
    expect(store.getState().memories.find((item) => item.id === memoryId)?.deleted).toBe(false);
    store.deleteMemory(memoryId);
    expect(store.getState().memories.find((item) => item.id === memoryId)?.deleted).toBe(true);
    store.restoreMemory(memoryId);
    expect(store.editMemory(memoryId, "api_key: hidden")).toBe(false);
    expect(store.editMemory(memoryId, "Prefers aisle seats.")).toBe(true);
    expect(store.getState().memories.find((item) => item.id === memoryId)?.text).toBe("Prefers aisle seats.");

    store.setAutoMemory("sunny", false);
    store.sendMessage("Remember that I like tea.");
    state = store.getState();
    expect(state.memories).toHaveLength(count);
    expect(state.sessions.find((session) => session.id === "tokyo")!.memoryReceipts.filter((r) => r.memoryId === memoryId)).toHaveLength(1);
  });
});

describe("Milestone 1 Bots and App settings actions", () => {
  it("keeps one Bots screen and expands a bot in place", () => {
    const store = makeStore();
    store.openBots();
    expect(store.getState().modalStack).toHaveLength(1);
    expect(store.getState().modalStack.at(-1)).toMatchObject({
      name: "bots",
      view: "overview",
    });

    store.expandBotsBot("sunny", "model");
    expect(store.getState().modalStack).toHaveLength(1);
    expect(store.getState().modalStack.at(-1)).toMatchObject({
      name: "bots",
      view: "bot",
      botId: "sunny",
      page: "model",
    });

    // Expanding another bot replaces the same Bots screen.
    store.expandBotsBot("pip");
    expect(store.getState().modalStack).toHaveLength(1);
    expect(store.getState().modalStack.at(-1)).toMatchObject({
      name: "bots",
      view: "bot",
      botId: "pip",
      page: "identity",
    });
  });

  it("defaults the single-bot view to the active bot and ignores unknown bots", () => {
    const store = makeStore();
    store.openBots("bot");
    expect(store.getState().modalStack.at(-1)).toMatchObject({
      name: "bots",
      view: "bot",
      botId: "sunny",
      page: "identity",
    });

    store.openBots("overview");
    store.expandBotsBot("missing-bot");
    expect(store.getState().modalStack.at(-1)).toMatchObject({
      name: "bots",
      view: "overview",
    });
  });

  it("opens App settings as a root screen and replaces its page in place", () => {
    const store = makeStore();
    store.openAppSettings();
    expect(store.getState().modalStack).toEqual([
      { name: "appSettings", page: "providers" },
    ]);

    store.openAppSettings("computers");
    expect(store.getState().modalStack).toEqual([
      { name: "appSettings", page: "computers" },
    ]);
  });

  it("stacks App settings over Bots so Back returns to the Bots rail", () => {
    const store = makeStore();
    store.openBots("shared");
    store.openAppSettings("providers");
    expect(store.getState().modalStack.map((screen) => screen.name)).toEqual([
      "bots",
      "appSettings",
    ]);
    store.backScreen();
    expect(store.getState().modalStack).toHaveLength(1);
    expect(store.getState().modalStack.at(-1)).toMatchObject({
      name: "bots",
      view: "shared",
    });
  });

  it("keeps the header chat sheet and closes it back to chat", () => {
    const store = makeStore();
    store.openRoot({ name: "bots" });
    expect(store.getState().modalStack).toEqual([{ name: "bots" }]);
    store.openScreen({ name: "session" });
    expect(store.getState().modalStack.map((screen) => screen.name)).toEqual([
      "bots",
      "session",
    ]);
    store.closeModal();
    expect(store.getState().modalStack).toEqual([]);
  });
});
