import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render, screen } from "@testing-library/react";
import { createDemoSnapshot, withExtraDemoBots } from "../src/lib/api";
import { workActionText } from "../src/lib/deck";
import { createDemoDecks } from "../src/lib/demo-deck";
import { botsUsingMachine } from "../src/lib/selectors";
import { createAppStore, type AppStore } from "../src/lib/store";
import { AppStoreContext } from "../src/lib/AppContext";
import { ActivityPanel } from "../src/components/ActivityPanel";
import { DeckComputers } from "../src/components/deck/DeckComputers";
import { DeckWork } from "../src/components/deck/DeckWork";
import { FakeLiveServer } from "./fake-live";

const stores: AppStore[] = [];

afterEach(() => {
  cleanup();
  for (const store of stores.splice(0)) store.destroy();
  localStorage.clear();
});

describe("Screen lock UI", () => {
  it("formats waiting copy for another bot and for another chat of the same bot", () => {
    expect(
      workActionText({
        action: null,
        waitingOn: {
          kind: "screen",
          machineId: "m1",
          machineName: "Studio",
          holderBotId: "pip",
          holderBotName: "Pip",
          holderSessionId: "s1",
          holderSessionTitle: "Weekly report",
          sameBot: false,
        },
      }),
    ).toBe("Waiting for the screen. Pip is using it.");

    expect(
      workActionText({
        action: null,
        waitingOn: {
          kind: "screen",
          machineId: "m1",
          machineName: "Studio",
          holderBotId: "sunny",
          holderBotName: "Sunny",
          holderSessionId: "s2",
          holderSessionTitle: "Tokyo flight",
          sameBot: true,
        },
      }),
    ).toBe("Waiting for the screen. Tokyo flight is using it.");
  });

  it("uses screenLease to show who is using a computer tile", () => {
    const base = withExtraDemoBots(createDemoSnapshot());
    const now = Date.now();
    const state = {
      ...base,
      ...createDemoDecks(base, now),
    } as Parameters<typeof botsUsingMachine>[0];
    const office = state.machines.find((m) => m.id === "office")!;
    office.screenLease = {
      botId: "pip",
      botName: "Pip",
      sessionId: "weekly-report",
      sessionTitle: "Weekly report",
      runId: "r_pip",
      acquiredAt: now,
      idleExpiresAt: now + 60_000,
    };
    const using = botsUsingMachine(state, "office", "sunny");
    expect(using.map((b) => b.name)).toEqual(["Pip"]);
  });

  it("updates machine.screenLease live from the single WebSocket stream", async () => {
    const server = new FakeLiveServer();
    server.bots.push({
      id: "pip",
      name: "Pip",
      themeColor: "mint-deep",
      personality: "Neat.",
      soul: "",
      modelConnectionId: "ai_gateway",
      modelId: "fake",
      autoMemory: true,
      computerMode: "auto",
      pinnedMachineId: null,
      createdAt: 1,
      updatedAt: 1,
    });
    server.machines.push({
      id: "m_1",
      name: "studio",
      state: "active",
      platform: "macos",
      bots: null,
      toolsHash: null,
      tools: [],
      paused: false,
      nodeVersion: "0.2.1",
      online: true,
      lastSeen: Date.now(),
      screenLease: null,
      createdAt: 1,
      updatedAt: 1,
    });
    const store = createAppStore({ transport: server, storage: null });
    stores.push(store);
    await new Promise((resolve) => setTimeout(resolve, 40));

    const lease = {
      botId: "pip",
      botName: "Pip",
      sessionId: "s1",
      sessionTitle: "Report",
      runId: "r1",
      acquiredAt: Date.now(),
      idleExpiresAt: Date.now() + 60_000,
    };
    server.emitApp({ type: "screen.lease", at: Date.now(), machineId: "m_1", holder: lease });
    expect(store.getState().machines[0]?.screenLease?.botName).toBe("Pip");

    server.emitApp({ type: "screen.lease", at: Date.now(), machineId: "m_1", holder: null });
    expect(store.getState().machines[0]?.screenLease).toBeNull();
  });

  it("renders the busy 4-bot demo with screen lock copy, working card, computer tile, and Pause/Stop controls", () => {
    window.history.replaceState(null, "", "/?demo=1&bots=4");
    const store = createAppStore({ storage: null });
    window.history.replaceState(null, "", "/");
    stores.push(store);
    const state = store.getState();
    const sunny = state.bots.find((b) => b.id === "sunny")!;
    const passport = state.sessions.find((s) => s.id === "passport")!;

    expect(passport.run?.waitingOn).toMatchObject({
      kind: "screen",
      holderBotName: "Pip",
      sameBot: false,
    });

    render(
      <AppStoreContext.Provider value={store}>
        <DeckWork bot={sunny} announce={() => {}} />
        <DeckComputers bot={sunny} />
        <ActivityPanel run={passport.run!} bot={sunny} activeSession={passport} />
      </AppStoreContext.Provider>,
    );

    expect(screen.getByText(/Waiting for the screen\. Pip is using it\./)).toBeTruthy();
    expect(screen.getByText("Waiting for the screen")).toBeTruthy();
    expect(screen.getByText("Pip is using it.")).toBeTruthy();
    expect(screen.getByText("Pip is using it")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Pause Passport renewal" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Stop Passport renewal" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Pause" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Stop" })).toBeTruthy();
  });

  it("renders the live ActivityPanel branch for another bot and sameBot chat title, pausing the clock while waiting", () => {
    vi.useFakeTimers();
    try {
      const t0 = new Date("2026-12-26T00:00:00Z").getTime();
      vi.setSystemTime(t0);
      const server = new FakeLiveServer();
      const base = createDemoSnapshot();
      const sunny = base.bots.find((b) => b.id === "sunny")!;
      const store = createAppStore({ transport: server, storage: null });
      stores.push(store);
      const session = {
        ...base.sessions[0]!,
        id: "sess_live",
        botId: sunny.id,
        title: "Hotel booking",
        approvals: [],
      };
      const waitingOtherBot = {
        id: "r_live_1",
        sessionId: session.id,
        title: "Hotel booking",
        status: "running" as const,
        paused: false,
        live: true,
        mode: "desktop" as const,
        machines: ["m1"],
        toolLabel: "Screen",
        action: "Working",
        startedAt: t0 - 12_000,
        activeMs: 12_000,
        clockStartedAt: null,
        waitingOn: {
          kind: "screen" as const,
          machineId: "m1",
          machineName: "Studio",
          holderBotId: "pip",
          holderBotName: "Pip",
          holderSessionId: "s_pip",
          holderSessionTitle: "Weekly report",
          sameBot: false,
        },
      };

      const { rerender } = render(
        <AppStoreContext.Provider value={store}>
          <ActivityPanel run={waitingOtherBot} bot={sunny} activeSession={session} />
        </AppStoreContext.Provider>,
      );

      expect(screen.getByRole("heading", { name: "Waiting for the screen" })).toBeTruthy();
      expect(screen.getByText("Pip is using it.")).toBeTruthy();
      expect(screen.getByText("0:12")).toBeTruthy();
      expect(screen.getByRole("button", { name: "Pause" })).toBeTruthy();
      expect(screen.getByRole("button", { name: "Stop" })).toBeTruthy();

      // Advance time by 10 seconds: clock stays stopped while waitingOn is screen.
      act(() => {
        vi.advanceTimersByTime(10_000);
      });
      expect(screen.getByText("0:12")).toBeTruthy();

      // Same bot, different chat: names the chat title instead of the bot name.
      rerender(
        <AppStoreContext.Provider value={store}>
          <ActivityPanel
            run={{
              ...waitingOtherBot,
              waitingOn: {
                ...waitingOtherBot.waitingOn,
                holderBotId: sunny.id,
                holderBotName: sunny.name,
                holderSessionTitle: "Tokyo flight",
                sameBot: true,
              },
            }}
            bot={sunny}
            activeSession={session}
          />
        </AppStoreContext.Provider>,
      );
      expect(screen.getByText("Tokyo flight is using it.")).toBeTruthy();
      expect(screen.getByText("0:12")).toBeTruthy();

      // Clearing waitingOn resumes clock ticking from activeMs + clockStartedAt.
      const resumeAt = Date.now();
      rerender(
        <AppStoreContext.Provider value={store}>
          <ActivityPanel
            run={{
              ...waitingOtherBot,
              waitingOn: null,
              activeMs: 12_000,
              clockStartedAt: resumeAt,
            }}
            bot={sunny}
            activeSession={session}
          />
        </AppStoreContext.Provider>,
      );
      expect(screen.getByRole("heading", { name: "Working" })).toBeTruthy();
      expect(screen.getByText("0:12")).toBeTruthy();
      act(() => {
        vi.advanceTimersByTime(5_000);
      });
      expect(screen.getByText("0:17")).toBeTruthy();
    } finally {
      vi.useRealTimers();
    }
  });
});
