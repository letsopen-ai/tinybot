import { act, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ActivityPanel, formatElapsed } from "../src/components/ActivityPanel";
import { AppStoreContext } from "../src/lib/AppContext";
import type { ApiApproval, AppState, Bot, Session, TaskRun } from "../src/lib/api";
import type { AppStore } from "../src/lib/store";

afterEach(() => {
  vi.useRealTimers();
});

const BOT: Bot = {
  id: "bot_sunny",
  name: "Sunny",
  glyph: "sun",
  role: "Assistant",
  theme: "apricot",
  model: "gateway",
  pinnedMachineId: null,
  autoMemory: true,
  personality: "Warm",
  soul: "Sunny",
};

function makeSession(overrides: Partial<Session> = {}): Session {
  return {
    id: "sess_1",
    botId: BOT.id,
    title: "Tokyo trip",
    messages: [],
    draft: "",
    blocked: false,
    lastOpenedAt: 1,
    memoryReceipts: [],
    taskReceipts: [],
    ...overrides,
  };
}

function makeRun(overrides: Partial<TaskRun> = {}): TaskRun {
  return {
    id: "run_1",
    botId: BOT.id,
    sessionId: "sess_1",
    machines: [],
    mode: "desktop",
    title: "Working",
    toolLabel: "browser",
    paused: false,
    startedAt: 1_000_000,
    live: true,
    status: "running",
    currentTool: "web_search",
    ...overrides,
  };
}

function renderPanel({
  run,
  activeSession,
  sessions,
}: {
  run: TaskRun;
  activeSession: Session;
  sessions?: Session[];
}) {
  const allSessions = sessions ?? [activeSession];
  const state = {
    mode: "live",
    bots: [BOT],
    sessions: allSessions,
    machines: [
      {
        id: "mbp",
        name: "MacBook Pro",
        os: "macOS",
        online: true,
        connected: true,
        lastSeen: 1,
      },
    ],
  } as unknown as AppState;

  const store = {
    getState: () => state,
    subscribe: () => () => {},
    pauseRun: vi.fn(),
    resumeRun: vi.fn(),
    stopRun: vi.fn(),
    selectSession: vi.fn(),
  } as unknown as AppStore;

  const view = render(
    <AppStoreContext.Provider value={store}>
      <ActivityPanel run={run} bot={BOT} activeSession={activeSession} />
    </AppStoreContext.Provider>,
  );

  return { view, store };
}

describe("formatElapsed", () => {
  it("formats m:ss and h:mm:ss without negative values", () => {
    expect(formatElapsed(-5_000)).toBe("0:00");
    expect(formatElapsed(5_000)).toBe("0:05");
    expect(formatElapsed(65_000)).toBe("1:05");
    expect(formatElapsed(3_661_000)).toBe("1:01:01");
  });
});

describe("ActivityPanel pop-out bar", () => {
  it("renders a live pop-out bar with transparent BotActor, elapsed timer and no boilerplate", () => {
    vi.useFakeTimers();
    vi.setSystemTime(1_012_000);
    const run = makeRun({ startedAt: 1_000_000, currentTool: "web_search" });
    const session = makeSession({ run });

    const { view } = renderPanel({ run, activeSession: session });
    const panel = screen.getByLabelText("Task progress");
    expect(panel.classList.contains("activityLive")).toBe(true);
    expect(panel.textContent).not.toContain("Stay in any chat while this task runs.");
    expect(screen.getByText("Working").getAttribute("aria-live")).toBe("polite");
    expect(view.container.querySelector(".activityMascot .botActor")?.getAttribute("data-mode")).toBe(
      "working",
    );
    expect(view.container.querySelector(".activityMeta")?.textContent).toBe("Sunny · 0:12 · web_search");

    const pauseBtn = screen.getByRole("button", { name: "Pause" });
    expect(pauseBtn.getAttribute("title")).toBe("Pause");
    expect(pauseBtn.textContent).toBe("");
    expect(screen.getByRole("button", { name: "Stop" })).toBeTruthy();

    act(() => {
      vi.advanceTimersByTime(3000);
    });
    expect(view.container.querySelector(".activityMeta")?.textContent).toBe("Sunny · 0:15 · web_search");

    view.unmount();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("shows drawing card / card ready when streamSpec is active in the open chat", () => {
    vi.useFakeTimers();
    vi.setSystemTime(1_005_000);
    const run = makeRun({ startedAt: 1_000_000, currentTool: "browser" });
    const drawingSession = makeSession({
      run,
      streamSpec: { text: '{"op":"add"}', done: false },
    });
    const { view, store } = renderPanel({ run, activeSession: drawingSession });
    expect(view.container.querySelector(".activityMeta")?.textContent).toBe("Sunny · 0:05 · drawing card");

    const readySession = makeSession({
      run,
      streamSpec: { text: '{"op":"add"}', done: true },
    });
    view.rerender(
      <AppStoreContext.Provider value={store}>
        <ActivityPanel run={run} bot={BOT} activeSession={readySession} />
      </AppStoreContext.Provider>,
    );
    expect(view.container.querySelector(".activityMeta")?.textContent).toBe("Sunny · 0:05 · card ready");
  });

  it("freezes elapsed timer and mascot animation when paused and supports retrying/stopping", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(1_020_000);
    const pausedRun = makeRun({ startedAt: 1_000_000, paused: true, status: "paused" });
    const session = makeSession({ run: pausedRun });
    const { view, store } = renderPanel({ run: pausedRun, activeSession: session });
    const panel = screen.getByLabelText("Task progress");
    expect(panel.getAttribute("data-actor-paused")).toBe("true");
    expect(view.container.querySelector(".activityMascot .botActor")?.getAttribute("data-mode")).toBe(
      "idle",
    );
    expect(screen.getByText("Paused")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Resume" }).getAttribute("title")).toBe("Resume");
    expect(vi.getTimerCount()).toBe(0);

    const retryingRun = makeRun({ retrying: true, paused: false, status: "running" });
    view.rerender(
      <AppStoreContext.Provider value={store}>
        <ActivityPanel run={retryingRun} bot={BOT} activeSession={session} />
      </AppStoreContext.Provider>,
    );
    expect(screen.getByText("Retrying…")).toBeTruthy();
    expect(view.container.querySelector(".activityMeta")?.textContent).toContain("trying again");

    const stoppingRun = makeRun({ status: "stopping", paused: false });
    view.rerender(
      <AppStoreContext.Provider value={store}>
        <ActivityPanel run={stoppingRun} bot={BOT} activeSession={session} />
      </AppStoreContext.Provider>,
    );
    expect(screen.getByText("Stopping…")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Pause" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Resume" })).toBeNull();
    expect(screen.getByRole("button", { name: "Stop" })).toBeTruthy();
  });

  it("shows Open approval when waiting on an approval in another session", async () => {
    const user = userEvent.setup();
    const pending: ApiApproval = {
      id: "apr_1",
      runId: "run_1",
      sessionId: "sess_source",
      connectorId: "docs",
      connectorName: "Docs search",
      toolName: "search",
      status: "pending",
      summary: "Search docs",
      args: {},
      createdAt: 1,
      expiresAt: Date.now() + 60_000,
    };
    const sourceSession = makeSession({
      id: "sess_source",
      title: "Docs chat",
      approvals: [pending],
    });
    const activeSession = makeSession({ id: "sess_other", title: "Other chat" });
    const run = makeRun({
      sessionId: "sess_source",
      sourceSessionTitle: "Docs chat",
    });

    const { store, view } = renderPanel({
      run,
      activeSession,
      sessions: [sourceSession, activeSession],
    });

    const panel = screen.getByLabelText("Task progress");
    expect(panel.getAttribute("data-waiting-approval")).toBe("true");
    expect(screen.getByText("Task from Docs chat")).toBeTruthy();
    expect(screen.getByText("Waiting for you")).toBeTruthy();
    expect(screen.getByText("Docs search · search")).toBeTruthy();
    expect(view.container.querySelector(".activityMascot .botActor")?.getAttribute("data-mode")).toBe(
      "idle",
    );

    await user.click(screen.getByRole("button", { name: "Open approval" }));
    expect(store.selectSession).toHaveBeenCalledWith("sess_source");
  });

  it("keeps the pop-out bar silhouette for non-live step runs with elapsed time, action and source tag", () => {
    const sourceSession = makeSession({ id: "sess_src", title: "Flight chat" });
    const activeSession = makeSession({ id: "sess_active", title: "Other" });
    const stepRun = makeRun({
      live: false,
      sessionId: "sess_src",
      machines: ["mbp"],
      mode: "flight",
      title: "Checking in",
      toolLabel: "Safari",
      activeMs: 65_000,
      clockStartedAt: null,
      action: "Selecting window seat 14A",
    });

    const { view } = renderPanel({
      run: stepRun,
      activeSession,
      sessions: [sourceSession, activeSession],
    });

    expect(screen.getByText("Task from Flight chat")).toBeTruthy();
    expect(screen.getByText("Checking in")).toBeTruthy();
    expect(screen.getByText("1:05")).toBeTruthy();
    expect(screen.getByText("Selecting window seat 14A")).toBeTruthy();
    expect(screen.queryByText(/^\d\/\d$/)).toBeNull();
    expect(view.container.querySelector(".activityMascot .botActor")).toBeTruthy();
  });

  it("shows active time and the backend's action, and stops the clock while paused", () => {
    vi.useFakeTimers();
    vi.setSystemTime(2_000_000);
    const session = makeSession();
    const working = makeRun({
      activeMs: 60_000,
      clockStartedAt: 1_995_000,
      action: "Clicking",
      computer: { id: "mbp", name: "MacBook Pro" },
    });
    const first = renderPanel({ run: working, activeSession: session });
    const meta = () => document.querySelector(".activityMeta")?.textContent;
    // Not the 16 minutes since the run started: it was paused for most of them.
    expect(meta()).toBe("Sunny · 1:05 · Clicking · MacBook Pro");
    first.view.unmount();

    const paused = makeRun({
      paused: true,
      status: "paused",
      activeMs: 65_000,
      clockStartedAt: null,
      action: "Thinking",
    });
    renderPanel({ run: paused, activeSession: session });
    act(() => {
      vi.advanceTimersByTime(60_000);
    });
    expect(meta()).toBe("Sunny · 1:05 · Thinking");
  });
});
