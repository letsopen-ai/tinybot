import { afterEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type {
  ApiRoutine,
  ApiUsageNotice,
  ApiUsageSummary,
  ApiUsageTotals,
} from "@tinybots/protocol";
import App from "../src/App";
import { createAppStore, type AppStore } from "../src/lib/store";
import { FakeLiveServer } from "./fake-live";

const stores: AppStore[] = [];

afterEach(() => {
  for (const store of stores.splice(0)) store.destroy();
  localStorage.clear();
  vi.restoreAllMocks();
});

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
    modelConnectionId: "ai_gateway",
    modelId: "fake-model",
    autoMemory: true,
    computerMode: "auto",
    pinnedMachineId: null,
    createdAt: 1,
    updatedAt: 1,
  });
  const session = {
    id: "sess_1",
    botId: "bot_1",
    title: "Tokyo flight",
    lastOpenedAt: 2,
    createdAt: 1,
    updatedAt: 1,
  };
  const routineSession = {
    id: "sess_routine",
    botId: "bot_1",
    title: "Morning brief",
    lastOpenedAt: 1,
    createdAt: 1,
    updatedAt: 1,
  };
  server.sessions.set("bot_1", [session, routineSession]);
  server.messages.set("sess_1", []);
  server.messages.set("sess_routine", [
    {
      id: "routine_msg_1",
      sessionId: "sess_routine",
      role: "assistant",
      text: "Routine result from the Hub.",
      createdAt: 2,
    },
  ]);
  return { server, session, routineSession };
}

function renderLive(server: FakeLiveServer) {
  const store = createAppStore({ transport: server, storage: memoryStorage() });
  stores.push(store);
  const user = userEvent.setup();
  const view = render(<App store={store} />);
  return { store, user, ...view };
}

function dialog(name: string | RegExp): HTMLElement {
  return screen.getByRole("dialog", { name });
}

async function waitReady(): Promise<void> {
  await screen.findByRole("button", { name: /App settings/ });
}

async function openAppSettingsPage(
  user: ReturnType<typeof userEvent.setup>,
  label: string,
): Promise<HTMLElement> {
  await user.click(screen.getByRole("button", { name: "App settings" }));
  await user.click(within(dialog("App settings")).getByRole("button", { name: label }));
  return dialog("App settings");
}

async function openRoutines(
  user: ReturnType<typeof userEvent.setup>,
): Promise<HTMLElement> {
  await user.click(
    within(screen.getByRole("complementary", { name: "Bots and sessions" })).getByRole("button", {
      name: "Bots",
    }),
  );
  const panel = await screen.findByRole("dialog", { name: "Bots" });
  await user.click(within(panel).getByRole("button", { name: "Sunny settings" }));
  await user.click(
    within(within(panel).getByRole("group", { name: "Sunny settings pages" })).getByRole("button", {
      name: "Routines",
    }),
  );
  return screen.getByRole("dialog", { name: "Bots" });
}

const T = Date.parse("2026-12-18T15:00:00Z");

function sampleRoutines(): ApiRoutine[] {
  return [
    {
      id: "rt_daily",
      botId: "bot_1",
      name: "Morning brief",
      schedule: { kind: "daily", time: "08:00" },
      scheduleText: "every day at 08:00 (UTC)",
      timeZone: "UTC",
      prompt: "Summarize the news.",
      enabled: true,
      nextRunAt: Date.parse("2026-12-19T08:00:00Z"),
      lastRunAt: Date.parse("2026-12-18T08:00:00Z"),
      lastOutcome: "finished",
      lastReason: null,
      sessionId: "sess_routine",
      createdAt: 1,
    },
    {
      id: "rt_once",
      botId: "bot_1",
      name: "Call Anna",
      schedule: { kind: "once", at: T },
      scheduleText: "once at 2026-12-18 15:00 (UTC)",
      timeZone: "UTC",
      prompt: "Call Anna.",
      enabled: true,
      nextRunAt: null,
      lastRunAt: T,
      lastOutcome: "finished",
      lastReason: null,
      sessionId: null,
      createdAt: 2,
    },
    {
      id: "rt_future_once",
      botId: "bot_1",
      name: "Upcoming once",
      schedule: { kind: "once", at: Date.parse("2026-12-21T10:00:00Z") },
      scheduleText: "once at 2026-12-21 10:00 (UTC)",
      timeZone: "UTC",
      prompt: "Wait for its time.",
      enabled: true,
      nextRunAt: Date.parse("2026-12-21T10:00:00Z"),
      lastRunAt: null,
      lastOutcome: null,
      lastReason: null,
      sessionId: null,
      createdAt: 4,
    },
    {
      id: "rt_offline_machine",
      botId: "bot_1",
      name: "Studio note",
      schedule: { kind: "daily", time: "10:00" },
      scheduleText: "every day at 10:00 (UTC)",
      timeZone: "UTC",
      prompt: "Write the note on the studio computer.",
      enabled: true,
      nextRunAt: Date.parse("2026-12-19T10:00:00Z"),
      lastRunAt: Date.parse("2026-12-18T10:00:00Z"),
      lastOutcome: "skipped_machine_offline",
      lastReason: "Mac mini was offline",
      sessionId: null,
      createdAt: 5,
    },
    {
      id: "rt_paused",
      botId: "bot_1",
      name: "Paused task",
      schedule: { kind: "weekdays", days: [1, 3], time: "09:00" },
      scheduleText: "every Monday, Wednesday at 09:00 (UTC)",
      timeZone: "UTC",
      prompt: "Do paused work.",
      enabled: false,
      nextRunAt: null,
      lastRunAt: T - 1000,
      lastOutcome: "skipped",
      lastReason: "missed by more than an hour",
      sessionId: null,
      createdAt: 3,
    },
  ];
}

function emptyTotals(patch: Partial<ApiUsageTotals> = {}): ApiUsageTotals {
  return {
    inputTokens: 0,
    outputTokens: 0,
    cachedTokens: 0,
    totalTokens: 0,
    recordCount: 0,
    routineInputTokens: 0,
    routineOutputTokens: 0,
    routineCachedTokens: 0,
    routineTotalTokens: 0,
    routineRecordCount: 0,
    costUsd: 0,
    hasCost: false,
    reportedCostUsd: 0,
    pricedCostUsd: 0,
    missingCostCount: 0,
    ...patch,
  };
}

function usageSummary(overrides: Partial<ApiUsageSummary> = {}): ApiUsageSummary {
  const totals = emptyTotals({
    inputTokens: 1000,
    outputTokens: 200,
    cachedTokens: 100,
    totalTokens: 1300,
    recordCount: 2,
    routineInputTokens: 200,
    routineOutputTokens: 50,
    routineCachedTokens: 0,
    routineTotalTokens: 250,
    routineRecordCount: 1,
    costUsd: 0.02,
    hasCost: true,
    reportedCostUsd: 0.01,
    pricedCostUsd: 0.01,
  });
  const notice: ApiUsageNotice = {
    id: "usn_1",
    day: "2026-12-18",
    timeZone: "UTC",
    level: "80",
    threshold: 0.8,
    kind: "tokens",
    used: 1300,
    limit: 1500,
    createdAt: 1,
    acknowledgedAt: null,
  };
  return {
    timeZone: "UTC",
    todayDate: "2026-12-18",
    settings: {
      timeZone: "UTC",
      dailyLimit: { kind: "tokens", amount: 1000 },
      hardStop: false,
      prices: { custom_openai: { inputPerMillion: 1, outputPerMillion: 2 } },
    },
    today: { from: 0, to: 1, ...totals },
    last7: { from: 0, to: 2, ...totals },
    last30: { from: 0, to: 3, ...totals },
    bots: [
      {
        botId: "bot_1",
        botName: "Sunny",
        today: totals,
        last7: totals,
        last30: totals,
      },
    ],
    days: [],
    notices: [notice],
    ...overrides,
  };
}

describe("live routines screen", () => {
  it("lists per bot, marks routine chats, creates, edits, pauses, runs and deletes with inline confirmation", async () => {
    const { server } = serverWithBot();
    server.routines = sampleRoutines();
    const { user, store } = renderLive(server);
    await waitReady();

    await user.click(screen.getByRole("button", { name: "Show all sessions for Sunny" }));
    const routineSessionButton = screen.getByRole("button", {
      name: "Open Morning brief with Sunny",
    });
    expect(within(routineSessionButton).getByLabelText("Routine chat")).toBeTruthy();

    const sheet = await openRoutines(user);
    await screen.findByText("every day at 08:00 (UTC)");
    expect(within(sheet).getByText(/19 Dec 2026, 08:00 \(UTC\)/)).toBeTruthy();
    expect(within(sheet).getAllByText(/Last result: Finished/).length).toBeGreaterThan(0);
    const callAnna = within(sheet).getByText("Call Anna").closest(".item") as HTMLElement;
    expect(within(callAnna).getAllByText("Done").length).toBeGreaterThan(0);
    const upcoming = within(sheet).getByText("Upcoming once").closest(".item") as HTMLElement;
    expect(within(upcoming).queryByText("Done")).toBeNull();
    expect(within(upcoming).getByText(/Next run:/)).toBeTruthy();
    expect(within(sheet).getAllByText("Paused").length).toBeGreaterThan(0);
    expect(within(sheet).getByText(/Skipped · .* — missed by more than an hour/)).toBeTruthy();
    expect(
      within(sheet).getByText(/Last result: Finished, but Mac mini was offline · .*/),
    ).toBeTruthy();
    expect(within(sheet).getByRole("button", { name: "Resume Paused task" })).toBeTruthy();

    // Create a weekdays routine with the browser's time zone default.
    await user.click(within(sheet).getByRole("button", { name: /New routine for Sunny/ }));
    let form = dialog("New routine");
    const browserZone = Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
    expect((within(form).getByLabelText("Time zone") as HTMLInputElement).value).toBe(browserZone);
    await user.type(within(form).getByLabelText("Routine name"), "Weekly report");
    await user.type(within(form).getByLabelText("Routine prompt"), "Write the weekly report.");
    await user.click(within(form).getByRole("button", { name: "Chosen weekdays" }));
    for (const day of ["Tuesday", "Thursday", "Friday"]) {
      await user.click(within(form).getByRole("button", { name: day }));
    }
    fireEvent.change(within(form).getByLabelText("Run time"), { target: { value: "09:30" } });
    await user.click(within(form).getByRole("button", { name: "Create routine" }));
    await waitFor(() =>
      expect(server.calls.some((call) => call.method === "createRoutine")).toBe(true),
    );
    const createCall = server.calls.find((call) => call.method === "createRoutine")!;
    expect(createCall.args[0]).toBe("bot_1");
    expect(createCall.args[1]).toEqual({
      name: "Weekly report",
      prompt: "Write the weekly report.",
      schedule: { kind: "weekdays", days: [1, 3], time: "09:30" },
      timeZone: browserZone,
    });
    await screen.findByText("Weekly report");

    // Edit an existing routine.
    await user.click(screen.getByRole("button", { name: "Edit Morning brief" }));
    form = dialog("Edit routine");
    const nameInput = within(form).getByLabelText("Routine name") as HTMLInputElement;
    await user.clear(nameInput);
    await user.type(nameInput, "Morning news");
    await user.click(within(form).getByRole("button", { name: "Save routine" }));
    await waitFor(() =>
      expect(
        server.calls.some(
          (call) =>
            call.method === "updateRoutine" &&
            call.args[0] === "rt_daily" &&
            (call.args[1] as { name?: string }).name === "Morning news",
        ),
      ).toBe(true),
    );

    // Pause and resume.
    await user.click(screen.getByRole("button", { name: "Pause Morning news" }));
    await waitFor(() =>
      expect(server.calls.some((call) => call.method === "pauseRoutine")).toBe(true),
    );
    await screen.findByRole("button", { name: "Resume Morning news" });
    await user.click(screen.getByRole("button", { name: "Resume Morning news" }));
    await waitFor(() =>
      expect(server.calls.some((call) => call.method === "resumeRoutine")).toBe(true),
    );

    // Run now.
    await user.click(screen.getByRole("button", { name: "Run Morning news now" }));
    await waitFor(() => expect(server.calls.some((call) => call.method === "runRoutine")).toBe(true));

    // Run now before its time keeps the future next run, so it is not Done.
    await user.click(screen.getByRole("button", { name: "Run Upcoming once now" }));
    await waitFor(() =>
      expect(
        server.calls.some(
          (call) => call.method === "runRoutine" && call.args[0] === "rt_future_once",
        ),
      ).toBe(true),
    );
    const afterRunNow = within(sheet).getByText("Upcoming once").closest(".item") as HTMLElement;
    expect(within(afterRunNow).queryByText("Done")).toBeNull();
    expect(within(afterRunNow).getByText(/Next run:/)).toBeTruthy();

    // Editing a finished one-off to a future time makes it scheduled again, not Done.
    await user.click(within(sheet).getByRole("button", { name: "Edit Call Anna" }));
    form = dialog("Edit routine");
    fireEvent.change(within(form).getByLabelText("Run date"), { target: { value: "2099-12-25" } });
    fireEvent.change(within(form).getByLabelText("Run time"), { target: { value: "10:00" } });
    await user.click(within(form).getByRole("button", { name: "Save routine" }));
    await waitFor(() =>
      expect(
        server.calls.some(
          (call) =>
            call.method === "updateRoutine" &&
            call.args[0] === "rt_once" &&
            (call.args[1] as { schedule?: { kind?: string } }).schedule?.kind === "once",
        ),
      ).toBe(true),
    );
    const rescheduled = within(sheet).getByText("Call Anna").closest(".item") as HTMLElement;
    expect(within(rescheduled).queryByText("Done")).toBeNull();
    expect(within(rescheduled).getByText(/Next run:/)).toBeTruthy();

    // Inline delete confirmation (not a browser dialog).
    const confirmSpy = vi.spyOn(window, "confirm");
    await user.click(screen.getByRole("button", { name: "Delete Call Anna" }));
    expect(confirmSpy).not.toHaveBeenCalled();
    const confirm = screen.getByRole("group", { name: "Confirm delete Call Anna" });
    expect(server.calls.some((call) => call.method === "deleteRoutine")).toBe(false);
    await user.click(within(confirm).getByRole("button", { name: "Cancel" }));
    expect(screen.queryByRole("group", { name: "Confirm delete Call Anna" })).toBeNull();
    await user.click(screen.getByRole("button", { name: "Delete Call Anna" }));
    await user.click(
      within(screen.getByRole("group", { name: "Confirm delete Call Anna" })).getByRole("button", {
        name: "Delete routine",
      }),
    );
    await waitFor(() =>
      expect(server.calls.some((call) => call.method === "deleteRoutine")).toBe(true),
    );
    await waitFor(() => expect(screen.queryByText("Call Anna")).toBeNull());

    // Open chat opens the routine's own session.
    await user.click(screen.getByRole("button", { name: "Open chat for Morning news" }));
    await screen.findByText("Routine result from the Hub.");
    expect(screen.getByRole("log", { name: "Morning brief with Sunny" })).toBeTruthy();
    expect(screen.queryByRole("dialog")).toBeNull();

    // routine.changed and routine.fired events update the open list.
    await openRoutines(user);
    const updated = { ...server.routines[0]!, name: "Event routine", lastOutcome: "failed" as const, lastReason: "bot was busy" };
    server.routines[0] = updated;
    server.emit("bot_1", {
      type: "routine.changed",
      action: "updated",
      routineId: updated.id,
      routine: updated,
    });
    await screen.findByText("Event routine");
    server.routines[0] = { ...updated, lastOutcome: "finished", lastReason: null, lastRunAt: T };
    server.emit("bot_1", {
      type: "routine.fired",
      routineId: updated.id,
      sessionId: "sess_routine",
      scheduledFor: T,
      status: "finished",
    });
    await screen.findByText(/Last result: Finished/);
  });

  it("shows an error when Run now is busy or the request fails", async () => {
    const { server } = serverWithBot();
    server.routines = sampleRoutines();
    const { user, store } = renderLive(server);
    await waitReady();
    const sheet = await openRoutines(user);
    await within(sheet).findByText("Morning brief");

    server.setActiveRun({
      id: "run_active",
      botId: "bot_1",
      sessionId: "sess_1",
      sessionTitle: "Tokyo flight",
      sourceSessionId: "sess_1",
      sourceSessionTitle: "Tokyo flight",
      status: "running",
      startedAt: 1,
      updatedAt: 1,
    });
    await user.click(within(sheet).getByRole("button", { name: "Run Morning brief now" }));
    const busyAlert = await within(sheet).findByRole("alert");
    expect(busyAlert.textContent).toContain("did not run");
    expect(busyAlert.textContent).not.toMatch(/will wait/i);
    await waitFor(() =>
      expect(
        (within(sheet).getByRole("button", { name: "Run Morning brief now" }) as HTMLButtonElement)
          .disabled,
      ).toBe(false),
    );

    server.activeRuns.delete("sess_1");
    server.config.failRunRoutine = "Routine service is unavailable.";
    await user.click(within(sheet).getByRole("button", { name: "Run Morning brief now" }));
    await waitFor(() =>
      expect(within(sheet).getByRole("alert").textContent).toContain(
        "Routine service is unavailable.",
      ),
    );
  });
});

describe("live usage and export screens", () => {
  it("shows token totals, routine share, costs, limits and notices", async () => {
    const { server } = serverWithBot();
    const browserZone = Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
    server.usage = usageSummary({
      timeZone: browserZone,
      settings: {
        timeZone: browserZone,
        dailyLimit: { kind: "tokens", amount: 1000 },
        prices: { custom_openai: { inputPerMillion: 1, outputPerMillion: 2 } },
      },
    });
    const first = renderLive(server);
    const { store, unmount } = first;
    await waitReady();
    await screen.findByText(/Usage notice/);
    expect(store.getState().usageNotices?.length).toBe(1);
    expect(server.calls.some((call) => call.method === "acknowledgeUsageNotices")).toBe(false);

    // Another run finishes and loads usage again; the notice remains until dismissed.
    const getUsageBefore = server.calls.filter((call) => call.method === "getUsage").length;
    server.emit("bot_1", {
      type: "run.finished",
      sessionId: "sess_1",
      runId: "run_other",
      status: "done",
      text: "Another reply",
    });
    await waitFor(() =>
      expect(server.calls.filter((call) => call.method === "getUsage").length).toBeGreaterThan(
        getUsageBefore,
      ),
    );
    expect(screen.getByText(/Usage notice/)).toBeTruthy();
    expect(server.calls.some((call) => call.method === "acknowledgeUsageNotices")).toBe(false);

    await first.user.click(screen.getByRole("button", { name: "Dismiss usage notice" }));
    await waitFor(() =>
      expect(server.calls.some((call) => call.method === "acknowledgeUsageNotices")).toBe(true),
    );
    await waitFor(() => expect(screen.queryByText(/Usage notice/)).toBeNull());

    // Dismissing acknowledges on the server, so a reload stays quiet.
    const getUsageBeforeReload = server.calls.filter((call) => call.method === "getUsage").length;
    unmount();
    const reloaded = renderLive(server);
    await waitReady();
    await waitFor(() =>
      expect(server.calls.filter((call) => call.method === "getUsage").length).toBeGreaterThan(
        getUsageBeforeReload,
      ),
    );
    expect(screen.queryByText(/Usage notice/)).toBeNull();
    const user = reloaded.user;

    const sheet = await openAppSettingsPage(user, "Usage & budget");
    await within(sheet).findByText("Today · 2026-12-18");
    expect(within(sheet).getAllByText("1,000").length).toBeGreaterThan(0);
    expect(within(sheet).getAllByText("200").length).toBeGreaterThan(0);
    expect(within(sheet).getAllByText("100").length).toBeGreaterThan(0);
    expect(within(sheet).getAllByText(/From routines: 250 tokens/).length).toBeGreaterThan(0);
    expect(within(sheet).getAllByText(/\$0\.0200/).length).toBeGreaterThan(0);
    expect(within(sheet).getByText("Sunny")).toBeTruthy();
    expect(
      (within(sheet).getByLabelText("Custom OpenAI-compatible API input price per million tokens") as HTMLInputElement).value,
    ).toBe("1");
    expect((within(sheet).getByLabelText("Daily limit amount") as HTMLInputElement).value).toBe("1000");
    expect(within(sheet).getByRole("button", { name: "Tokens" }).getAttribute("aria-pressed")).toBe("true");

    const amount = within(sheet).getByLabelText("Daily limit amount");
    await user.clear(amount);
    await user.type(amount, "2000");
    await user.click(within(sheet).getByRole("button", { name: "Save usage settings" }));
    await within(sheet).findByText("Usage settings saved.");
    const saveCall = server.calls.find((call) => call.method === "saveUsageSettings")!;
    expect(saveCall.args[0]).toEqual({
      dailyLimit: { kind: "tokens", amount: 2000 },
      hardStop: false,
      prices: { custom_openai: { inputPerMillion: 1, outputPerMillion: 2 } },
    });
  });

  it("does not invent a cost and disables a money limit until a price is set", async () => {
    const { server } = serverWithBot();
    const browserZone = Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
    const totals = emptyTotals({ inputTokens: 10, totalTokens: 10, recordCount: 1 });
    server.usage = usageSummary({
      timeZone: browserZone,
      settings: { timeZone: browserZone, dailyLimit: null, hardStop: false, prices: {} },
      today: { from: 0, to: 1, ...totals },
      last7: { from: 0, to: 2, ...totals },
      last30: { from: 0, to: 3, ...totals },
      bots: [
        {
          botId: "bot_1",
          botName: "Sunny",
          today: totals,
          last7: totals,
          last30: totals,
        },
      ],
      notices: [],
    });
    const { user } = renderLive(server);
    await waitReady();
    const sheet = await openAppSettingsPage(user, "Usage & budget");
    expect((await within(sheet).findAllByText(/Cost: no reported or set price/)).length).toBeGreaterThan(0);
    expect((within(sheet).getByRole("button", { name: "Money" }) as HTMLButtonElement).disabled).toBe(true);
    expect(within(sheet).getByText(/Set a price per million input and output tokens/)).toBeTruthy();
  });

  it("turns the daily hard stop on explicitly, off by default", async () => {
    const { server } = serverWithBot();
    const browserZone = Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
    const totals = emptyTotals({ inputTokens: 10, totalTokens: 10, recordCount: 1 });
    server.usage = usageSummary({
      timeZone: browserZone,
      settings: {
        timeZone: browserZone,
        dailyLimit: { kind: "tokens", amount: 1000 },
        hardStop: false,
        prices: {},
      },
      today: { from: 0, to: 1, ...totals },
      last7: { from: 0, to: 2, ...totals },
      last30: { from: 0, to: 3, ...totals },
      bots: [],
      notices: [],
    });
    const { user } = renderLive(server);
    await waitReady();
    const sheet = await openAppSettingsPage(user, "Usage & budget");
    const toggle = await within(sheet).findByRole("switch", {
      name: "Hard stop at the daily limit",
    });
    expect(toggle.getAttribute("aria-checked")).toBe("false");
    expect(within(sheet).getByText(/Off by default: the daily limit only shows a notice/)).toBeTruthy();
    await user.click(toggle);
    expect(
      within(sheet)
        .getByRole("switch", { name: "Hard stop at the daily limit" })
        .getAttribute("aria-checked"),
    ).toBe("true");
    await user.click(within(sheet).getByRole("button", { name: "Save usage settings" }));
    await within(sheet).findByText("Usage settings saved.");
    const saveCall = server.calls.find((call) => call.method === "saveUsageSettings")!;
    expect(saveCall.args[0]).toMatchObject({ hardStop: true });
  });

  it("explains export contents and links directly to the zip download", async () => {
    const { server } = serverWithBot();
    const { user } = renderLive(server);
    await waitReady();
    const sheet = await openAppSettingsPage(user, "Data & export");
    expect(within(sheet).getByText(/Chats/)).toBeTruthy();
    expect(within(sheet).getByText(/Markdown and JSON/)).toBeTruthy();
    expect(within(sheet).getByText(/Memories/)).toBeTruthy();
    expect(within(sheet).getByText(/Routines/)).toBeTruthy();
    expect(within(sheet).getByText(/Machine notes/)).toBeTruthy();
    expect(within(sheet).getByText(/Bots/)).toBeTruthy();
    expect(
      within(sheet).getByText(/Secrets, device data, connection keys and tokens are never included/),
    ).toBeTruthy();
    expect(sheet.textContent).not.toMatch(/paged|streamed|escaping|file and folder names/i);
    const link = within(sheet).getByRole("link", { name: "Download export" });
    expect(link.getAttribute("href")).toBe("/api/export");
    expect(link.hasAttribute("download")).toBe(true);
  });
});
