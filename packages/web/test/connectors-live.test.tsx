import { afterEach, describe, expect, it } from "vitest";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import App from "../src/App";
import { createAppStore, type AppStore } from "../src/lib/store";
import { sessionsAwaitingApproval } from "../src/lib/approvals";
import type { ApiApproval, ApiRun } from "@tinybots/protocol";
import { FakeLiveServer } from "./fake-live";

const stores: AppStore[] = [];

afterEach(() => {
  for (const store of stores.splice(0)) store.destroy();
  localStorage.clear();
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
    title: "Hello",
    lastOpenedAt: 1,
    createdAt: 1,
    updatedAt: 1,
  };
  server.sessions.set("bot_1", [session]);
  server.messages.set("sess_1", []);
  return { server, session };
}

function renderLive(server: FakeLiveServer, storage = memoryStorage()) {
  const store = createAppStore({ transport: server, storage });
  stores.push(store);
  const user = userEvent.setup();
  const view = render(<App store={store} />);
  return { store, user, ...view };
}

function dialog(name: string | RegExp): HTMLElement {
  return screen.getByRole("dialog", { name });
}

function approval(overrides: Partial<ApiApproval> = {}): ApiApproval {
  return {
    id: "apr_1",
    runId: "run_1",
    botId: "bot_1",
    sessionId: "sess_1",
    connectorId: "conn_1",
    connectorName: "Docs search",
    connectorHost: "mcp.example.test",
    toolName: "search",
    arguments: { query: "flights", limit: 3 },
    argsSummary: "{\"query\":\"flights\",\"limit\":3}",
    status: "pending",
    decision: null,
    createdAt: 1,
    expiresAt: Date.now() + 24 * 60 * 60 * 1000,
    resolvedAt: null,
    ...overrides,
  };
}

async function waitReady(store: AppStore): Promise<void> {
  await screen.findByRole("button", { name: "App settings" });
  await waitFor(() => expect(store.getState().sessions[0]?.loaded).toBe(true));
}

function apiRun(overrides: Partial<ApiRun> = {}): ApiRun {
  return {
    id: "run_1",
    botId: "bot_1",
    sessionId: "sess_1",
    sessionTitle: "Hello",
    sourceSessionId: "sess_1",
    sourceSessionTitle: "Hello",
    status: "running",
    startedAt: 10,
    updatedAt: 10,
    ...overrides,
  };
}

function startRun(server: FakeLiveServer, run: ApiRun): void {
  server.setActiveRun(run);
  server.emit(run.botId, { type: "run.started", sessionId: run.sessionId, run });
}

function requestApproval(server: FakeLiveServer, value: ApiApproval): void {
  server.approvals.set(value.id, value);
  server.emit(value.botId, {
    type: "approval.requested",
    sessionId: value.sessionId,
    runId: value.runId,
    approval: { ...value },
  });
}

describe("live web connectors screen", () => {
  it("adds, tests, edits, switches on per bot, sets Off/Ask/Allow policies, and removes a connector without showing its token", async () => {
    const { server } = serverWithBot();
    server.connectorTools = [
      {
        name: "search",
        description: "Search docs",
        inputSchema: { type: "object", properties: {} },
        readonly: false,
      },
      {
        name: "read_page",
        description: "Read a page",
        inputSchema: { type: "object", properties: {} },
        readonly: true,
      },
    ];
    const { store, user } = renderLive(server);
    await waitReady(store);
    await user.click(screen.getByRole("button", { name: "App settings" }));
    let sheet = dialog("App settings");
    expect(within(sheet).getByRole("button", { name: /Connectors/ })).toBeTruthy();
    await user.click(within(sheet).getByRole("button", { name: /Connectors/ }));
    sheet = dialog("App settings");
    expect(within(sheet).getByText("No connectors yet.")).toBeTruthy();

    const token = "connector-token-not-shown";
    await user.type(within(sheet).getByLabelText("Connector name"), "Docs search");
    await user.type(
      within(sheet).getByLabelText("Connector address"),
      "https://mcp.example.test/mcp",
    );
    await user.click(within(sheet).getByRole("button", { name: "Access token" }));
    await user.type(within(sheet).getByLabelText("Access token"), token);
    await user.click(within(sheet).getByRole("button", { name: "Add connector" }));
    let detail = await screen.findByRole("dialog", { name: "Docs search" });
    await within(detail).findByText("search");
    const createCall = server.calls.find((call) => call.method === "createConnector")!;
    expect(createCall).toBeTruthy();
    expect((createCall.args[0] as { token: string }).token).toBe(token);
    expect(document.body.textContent).not.toContain(token);
    expect(within(detail).getByText("Read-only · Read a page")).toBeTruthy();
    expect(document.body.textContent).not.toContain(token);

    // Switch the connector on for Sunny; default tool policy is Ask.
    const toggle = within(detail).getByRole("switch", { name: "Enable Docs search for Sunny" });
    expect(toggle.getAttribute("aria-checked")).toBe("false");
    await user.click(toggle);
    await waitFor(() =>
      expect(
        within(detail)
          .getByRole("switch", { name: "Enable Docs search for Sunny" })
          .getAttribute("aria-checked"),
      ).toBe("true"),
    );
    expect(
      server.calls.some(
        (call) =>
          call.method === "setConnectorBotEnabled" &&
          call.args[1] === "bot_1" &&
          call.args[2] === true,
      ),
    ).toBe(true);
    const searchGroup = within(detail).getByRole("group", { name: "search policy for Sunny" });
    expect(within(searchGroup).getByRole("button", { name: "Ask" }).getAttribute("aria-pressed")).toBe(
      "true",
    );
    await user.click(within(searchGroup).getByRole("button", { name: "Allow" }));
    await waitFor(() =>
      expect(
        server.calls.some(
          (call) =>
            call.method === "setConnectorToolPolicy" &&
            call.args[2] === "search" &&
            call.args[3] === "allow",
        ),
      ).toBe(true),
    );
    const readGroup = within(detail).getByRole("group", { name: "read_page policy for Sunny" });
    await user.click(within(readGroup).getByRole("button", { name: "Off" }));
    await waitFor(() =>
      expect(
        server.calls.some(
          (call) =>
            call.method === "setConnectorToolPolicy" &&
            call.args[2] === "read_page" &&
            call.args[3] === "off",
        ),
      ).toBe(true),
    );

    // Edit the name and keep the saved token.
    const nameInput = within(detail).getByLabelText("Connector name");
    await user.clear(nameInput);
    await user.type(nameInput, "Docs search renamed");
    await user.click(within(detail).getByRole("button", { name: "Save changes" }));
    await screen.findByText(/Saved\. Run Test/);
    const update = server.calls.find((call) => call.method === "updateConnector")!;
    expect(update).toBeTruthy();
    expect((update.args[1] as { name: string }).name).toBe("Docs search renamed");
    expect((update.args[1] as { token?: string }).token).toBeUndefined();
    expect(document.body.textContent).not.toContain(token);

    await user.click(within(detail).getByRole("button", { name: "Remove connector" }));
    expect(within(detail).getByText(/Remove Docs search renamed\?/)).toBeTruthy();
    expect(server.calls.some((call) => call.method === "deleteConnector")).toBe(false);
    await user.click(within(detail).getByRole("button", { name: "Cancel" }));
    expect(within(detail).queryByText(/Remove Docs search renamed\?/)).toBeNull();
    await user.click(within(detail).getByRole("button", { name: "Remove connector" }));
    await user.click(within(detail).getByRole("button", { name: "Remove connector" }));
    await waitFor(() =>
      expect(server.calls.some((call) => call.method === "deleteConnector")).toBe(true),
    );
    await waitFor(() => expect(store.getState().connectors?.length ?? 0).toBe(0));
    detail = dialog("App settings");
    expect(within(detail).getByText("No connectors yet.")).toBeTruthy();
  });

  it("shows connector errors from Test and refresh tools", async () => {
    const { server } = serverWithBot();
    server.config.connectorTestError = "The connector server could not be reached.";
    const { store, user } = renderLive(server);
    await waitReady(store);
    await user.click(screen.getByRole("button", { name: "App settings" }));
    await user.click(within(dialog("App settings")).getByRole("button", { name: /Connectors/ }));
    const sheet = dialog("App settings");
    await user.type(within(sheet).getByLabelText("Connector name"), "Broken");
    await user.type(within(sheet).getByLabelText("Connector address"), "https://mcp.example.test/mcp");
    await user.click(within(sheet).getByRole("button", { name: "Add connector" }));
    const detail = await screen.findByRole("dialog", { name: "Broken" });
    await within(detail).findByText("The connector server could not be reached.");
    expect(store.getState().connectors?.[0]?.status).toBe("error");
    expect(within(detail).queryByText(/Test finished/)).toBeNull();
  });
});

describe("live web connector sign-in states", () => {
  it("shows one clear sign-in button, a sign-in-again state, and a plain unsupported message", async () => {
    const { server } = serverWithBot();
    const { store, user } = renderLive(server);
    await waitReady(store);

    async function openConnectors(): Promise<void> {
      await user.click(screen.getByRole("button", { name: "App settings" }));
      await user.click(within(dialog("App settings")).getByRole("button", { name: /Connectors/ }));
    }

    async function add(name: string, state: "sign_in" | "reauth" | "unsupported") {
      server.config.connectorOAuth = state;
      const sheet = dialog("App settings");
      await user.type(within(sheet).getByLabelText("Connector name"), name);
      await user.type(
        within(sheet).getByLabelText("Connector address"),
        `https://${name.toLowerCase().replace(/ /g, "-")}.example.test/mcp`,
      );
      await user.click(within(sheet).getByRole("button", { name: "Add connector" }));
      return screen.findByRole("dialog", { name });
    }

    await openConnectors();
    let detail = await add("Sign in service", "sign_in");
    const signIn = within(detail).getByRole("button", { name: /^Sign in to .*…$/ });
    expect(signIn).toBeTruthy();
    expect(detail.textContent).toContain("sign-in-service.example.test");
    expect(detail.textContent).toContain("Sign-in needed");
    expect(detail.querySelectorAll("button.pill.primary")).toHaveLength(1);
    expect(within(detail).queryByLabelText("Connector name")).toBeNull();
    expect(detail.textContent).not.toMatch(/OAuth|client ID|scope|PKCE/i);
    await user.click(within(detail).getByRole("button", { name: "Edit connection" }));
    expect(within(detail).getByLabelText("Connector name")).toBeTruthy();
    await user.click(within(detail).getByRole("button", { name: "Close" }));
    await openConnectors();

    detail = await add("Expired service", "reauth");
    expect(within(detail).getByRole("button", { name: "Sign in again" })).toBeTruthy();
    expect(detail.textContent).toContain("can no longer refresh");
    expect(detail.textContent).toContain("You'll sign in at auth.expired-service.example.test.");
    await user.click(within(detail).getByRole("button", { name: "Close" }));
    await openConnectors();

    detail = await add("Unsupported service", "unsupported");
    expect(
      within(detail).getByText(
        "This service is not supported yet. Use an access token if the service offers one.",
      ),
    ).toBeTruthy();
    expect(within(detail).queryByRole("button", { name: /Sign in/ })).toBeNull();
  });
});

describe("live web approval card", () => {
  it("renders only from Bot events, offers Allow once, Always allow and Deny, expands long arguments, and keeps final state after reload and on a narrow viewport", async () => {
    const { server } = serverWithBot();
    const storage = memoryStorage();
    const { store, user, unmount } = renderLive(server, storage);
    await waitReady(store);

    // Plain model prose never creates an approval card.
    const prose = {
      id: "m_text",
      sessionId: "sess_1",
      role: "assistant" as const,
      text: "Approval needed: Docs search · search. Allow once Always allow Deny",
      createdAt: 1,
    };
    server.messages.set("sess_1", [prose]);
    server.emit("bot_1", { type: "session.message", sessionId: "sess_1", message: prose });
    await waitFor(() => expect(store.getState().sessions[0]?.messages.length).toBe(1));
    expect(screen.queryByLabelText("Approval for Docs search search")).toBeNull();

    const longArg = "x".repeat(900);
    const first = approval({
      id: "apr_long",
      arguments: { query: "flights", note: longArg },
    });
    server.approvals.set(first.id, first);
    server.emit("bot_1", {
      type: "approval.requested",
      sessionId: "sess_1",
      runId: "run_1",
      approval: { ...first },
    });
    const card = await screen.findByLabelText("Approval for Docs search search");
    expect(within(card).getByText("Approval needed")).toBeTruthy();
    expect(card.querySelector(".approvalHead b")?.textContent).toBe(
      "Docs search · mcp.example.test · search",
    );
    expect(card.querySelector(".approvalHost")?.textContent).toContain("mcp.example.test");
    expect(card.textContent).not.toContain("https://");
    expect(card.textContent).not.toContain("/mcp");
    const pre = card.querySelector("pre")!;
    expect(pre.textContent).toContain("…");
    expect(pre.textContent).not.toContain(longArg);
    const expand = within(card).getByRole("button", { name: "Show full arguments" });
    expect(expand.getAttribute("aria-expanded")).toBe("false");
    await user.click(expand);
    expect(card.querySelector("pre")!.textContent).toContain(longArg);
    expect(within(card).getByRole("button", { name: "Show less" }).getAttribute("aria-expanded")).toBe(
      "true",
    );

    await user.click(within(card).getByRole("button", { name: "Allow once" }));
    await waitFor(() =>
      expect(server.calls.some((call) => call.method === "decideApproval")).toBe(true),
    );
    const decision = server.calls.find((call) => call.method === "decideApproval")!;
    expect(decision.args[1]).toBe("apr_long");
    expect(decision.args[2]).toBe("allow_once");
    await waitFor(() =>
      expect(within(card).getByText("Allowed once")).toBeTruthy(),
    );

    // Another pending approval can be denied; Always allow has its own final label.
    const second = approval({ id: "apr_deny", toolName: "delete_page", argsSummary: "{}" });
    server.approvals.set(second.id, second);
    server.emit("bot_1", {
      type: "approval.requested",
      sessionId: "sess_1",
      runId: "run_2",
      approval: { ...second },
    });
    const denyCard = await screen.findByLabelText("Approval for Docs search delete_page");
    await user.click(within(denyCard).getByRole("button", { name: "Deny" }));
    await waitFor(() => expect(within(denyCard).getByText("Denied")).toBeTruthy());
    expect(within(denyCard).queryByRole("button", { name: "Allow once" })).toBeNull();

    const third = approval({ id: "apr_always", connectorName: "Notes", toolName: "append" });
    server.approvals.set(third.id, third);
    server.emit("bot_1", {
      type: "approval.requested",
      sessionId: "sess_1",
      runId: "run_3",
      approval: { ...third },
    });
    const alwaysCard = await screen.findByLabelText("Approval for Notes append");
    await user.click(within(alwaysCard).getByRole("button", { name: "Always allow" }));
    await waitFor(() => expect(within(alwaysCard).getByText("Always allowed")).toBeTruthy());

    // Simulate a phone-width viewport and reload the app from history.
    Object.defineProperty(window, "innerWidth", { configurable: true, value: 390 });
    window.dispatchEvent(new Event("resize"));
    unmount();
    const reloaded = renderLive(server, storage);
    await waitReady(reloaded.store);
    await screen.findByLabelText("Approval for Docs search search");
    const reloadedFirst = screen.getByLabelText("Approval for Docs search search");
    expect(within(reloadedFirst).getByText("Allowed once")).toBeTruthy();
    expect(reloadedFirst.textContent).toContain("mcp.example.test");
    expect(within(reloadedFirst).queryByRole("button", { name: "Allow once" })).toBeNull();
    expect(
      within(screen.getByLabelText("Approval for Docs search delete_page")).getByText("Denied"),
    ).toBeTruthy();
    expect(
      within(screen.getByLabelText("Approval for Notes append")).getByText("Always allowed"),
    ).toBeTruthy();
  });

  it("renders a soul proposal with Save soul / Keep current soul and a neutral cancelled label", async () => {
    const { server } = serverWithBot();
    const { store, user } = renderLive(server);
    await waitReady(store);
    const soul = approval({
      id: "apr_soul",
      kind: "soul",
      connectorId: "",
      connectorName: "Soul",
      connectorHost: "",
      toolName: "soul_propose",
      arguments: { soul: "You are Sunny, a calm travel planner." },
      argsSummary: "Proposed soul update",
    });
    requestApproval(server, soul);
    const card = await screen.findByLabelText("Soul update for Sunny");
    expect(within(card).getByText("Soul edit needs your confirmation")).toBeTruthy();
    expect(card.textContent).toContain("You are Sunny, a calm travel planner.");
    expect(within(card).getByRole("button", { name: "Save soul" })).toBeTruthy();
    expect(within(card).getByRole("button", { name: "Keep current soul" })).toBeTruthy();
    expect(within(card).queryByRole("button", { name: "Always allow" })).toBeNull();
    await user.click(within(card).getByRole("button", { name: "Keep current soul" }));
    await waitFor(() => expect(within(card).getByText("Kept current soul")).toBeTruthy());

    const cancelled = { ...soul, id: "apr_soul_old", status: "cancelled" as const, resolvedAt: 2 };
    server.approvals.set(cancelled.id, cancelled);
    server.emit("bot_1", {
      type: "approval.resolved",
      sessionId: "sess_1",
      runId: "run_1",
      approval: { ...cancelled },
    });
    await waitFor(() => {
      const oldCard = screen
        .getAllByLabelText("Soul update for Sunny")
        .find((element) => element.getAttribute("data-approval-id") === "apr_soul_old");
      expect(oldCard).toBeTruthy();
      expect(
        within(oldCard!).getByText("Cancelled after another soul proposal was confirmed"),
      ).toBeTruthy();
    });
  });

  it("places answered approvals in time order among messages as short openable lines and keeps pending cards visible", async () => {
    const { server } = serverWithBot();
    server.messages.set("sess_1", [
      {
        id: "m_first",
        sessionId: "sess_1",
        role: "user",
        text: "First message",
        runId: "run_order",
        createdAt: 10,
      },
      {
        id: "m_answer",
        sessionId: "sess_1",
        role: "assistant",
        text: "Newer answer after the approval",
        runId: "run_order",
        createdAt: 30,
      },
      {
        id: "m_later",
        sessionId: "sess_1",
        role: "user",
        text: "A later message",
        createdAt: 40,
      },
    ]);
    const answered = approval({
      id: "apr_ordered",
      createdAt: 20,
      resolvedAt: 25,
      status: "approved",
      decision: "allow_once",
      arguments: { query: "ordered arguments" },
    });
    const waiting = approval({
      id: "apr_waiting",
      toolName: "append",
      createdAt: 35,
      arguments: { note: "waiting now" },
    });
    server.approvals.set(answered.id, answered);
    server.approvals.set(waiting.id, waiting);
    const { store } = renderLive(server);
    await waitReady(store);

    const entries = [...document.querySelectorAll("#thread .entry")];
    const order = entries.map((entry) => {
      if (entry.querySelector('[data-approval-id="apr_ordered"]')) return "answered";
      if (entry.querySelector('[data-approval-id="apr_waiting"]')) return "waiting";
      return (entry.textContent ?? "").trim().slice(0, 20);
    });
    expect(order).toEqual([
      "First message",
      "answered",
      "Newer answer after t",
      "waiting",
      "A later message",
    ]);

    const answeredCard = screen.getByLabelText("Approval for Docs search search");
    expect(answeredCard.className).toContain("collapsed");
    expect(answeredCard.querySelector("pre")).toBeNull();
    const line = within(answeredCard).getByRole("button");
    expect(line.getAttribute("aria-expanded")).toBe("false");
    expect(within(answeredCard).getByText("Allowed once")).toBeTruthy();
    await userEvent.click(line);
    expect(within(answeredCard).getByRole("button").getAttribute("aria-expanded")).toBe("true");
    expect(answeredCard.querySelector("pre")?.textContent).toContain("ordered arguments");
    expect(
      entries.indexOf(answeredCard.closest(".entry")!),
    ).toBeLessThan(entries.findIndex((entry) => entry.textContent?.includes("Newer answer")));

    const waitingCard = screen.getByLabelText("Approval for Docs search append");
    expect(within(waitingCard).getByText("Approval needed")).toBeTruthy();
    expect(within(waitingCard).getByRole("button", { name: "Allow once" })).toBeTruthy();
    expect(within(waitingCard).getByRole("button", { name: "Always allow" })).toBeTruthy();
    expect(within(waitingCard).getByRole("button", { name: "Deny" })).toBeTruthy();
  });

  it("keeps messages in array order when the phone clock is behind and inserts approvals by time", async () => {
    const { server } = serverWithBot();
    server.messages.set("sess_1", [
      {
        id: "m_reply",
        sessionId: "sess_1",
        role: "assistant",
        text: "Earlier server reply",
        createdAt: 200,
      },
      {
        id: "m_phone",
        sessionId: "sess_1",
        role: "user",
        text: "Just sent from phone",
        createdAt: 100,
      },
    ]);
    const early = approval({
      id: "apr_early",
      createdAt: 150,
      resolvedAt: 160,
      status: "approved",
      decision: "allow_once",
    });
    const late = approval({
      id: "apr_late",
      createdAt: 250,
      toolName: "append",
      connectorName: "Notes",
    });
    server.approvals.set(early.id, early);
    server.approvals.set(late.id, late);
    const { store } = renderLive(server);
    await waitReady(store);

    const entries = [...document.querySelectorAll("#thread .entry")];
    const order = entries.map((entry) => {
      if (entry.querySelector('[data-approval-id="apr_early"]')) return "early";
      if (entry.querySelector('[data-approval-id="apr_late"]')) return "late";
      return (entry.textContent ?? "").trim().slice(0, 24);
    });
    expect(order).toEqual([
      "early",
      "Earlier server reply",
      "Just sent from phone",
      "late",
    ]);
  });

  it("waits in the activity card, session row, bot card and header, then returns to Working after Allow once", async () => {
    const { server } = serverWithBot();
    const { store, user } = renderLive(server);
    await waitReady(store);

    const run = apiRun();
    startRun(server, run);
    const waiting = approval({ id: "apr_waiting", runId: run.id });
    requestApproval(server, waiting);

    const activity = await screen.findByLabelText("Task progress");
    await waitFor(() => expect(within(activity).getByText("Waiting for you")).toBeTruthy());
    expect(activity.getAttribute("data-waiting-approval")).toBe("true");
    expect(within(activity).getByText("Docs search · search")).toBeTruthy();

    const header = screen.getByRole("button", { name: /Bots and sessions, Sunny/ });
    expect(header.getAttribute("aria-label")).toContain("waiting for your approval");
    expect(within(header).getByText("Approval needed")).toBeTruthy();

    const botCard = screen.getByRole("region", { name: "Sunny" });
    expect(within(botCard).getAllByText("Approval needed")).toHaveLength(2);
    const sessionButton = within(botCard).getByRole("button", { name: /Open Hello with Sunny/ });
    expect(sessionButton.getAttribute("aria-label")).toContain("approval needed");

    const card = await screen.findByLabelText("Approval for Docs search search");
    expect(within(card).getByText("Approval needed")).toBeTruthy();
    await user.click(within(card).getByRole("button", { name: "Allow once" }));

    await waitFor(() => expect(within(activity).getByText("Working")).toBeTruthy());
    expect(activity.getAttribute("data-waiting-approval")).toBeNull();
    expect(within(header).getByText("Assistant")).toBeTruthy();
    expect(within(botCard).queryByText("Approval needed")).toBeNull();
    expect(
      within(botCard).getByRole("button", { name: /Open Hello with Sunny/ }).getAttribute("aria-label"),
    ).toBe("Open Hello with Sunny, working");
    expect(within(card).getByText("Allowed once")).toBeTruthy();
  });

  it("clears the waiting state on Deny and on Stop", async () => {
    const { server } = serverWithBot();
    const { store, user } = renderLive(server);
    await waitReady(store);

    const run = apiRun();
    startRun(server, run);
    const denied = approval({ id: "apr_deny_waiting", runId: run.id, toolName: "delete_page" });
    requestApproval(server, denied);
    const activity = await screen.findByLabelText("Task progress");
    await waitFor(() => expect(within(activity).getByText("Waiting for you")).toBeTruthy());

    const deniedCard = await screen.findByLabelText("Approval for Docs search delete_page");
    await user.click(within(deniedCard).getByRole("button", { name: "Deny" }));
    await waitFor(() => expect(within(activity).getByText("Working")).toBeTruthy());
    expect(screen.queryByText("Approval needed")).toBeNull();
    expect(within(deniedCard).getByText("Denied")).toBeTruthy();

    const stopped = approval({ id: "apr_stop_waiting", runId: run.id, toolName: "append" });
    requestApproval(server, stopped);
    await waitFor(() => expect(within(activity).getByText("Waiting for you")).toBeTruthy());
    await user.click(within(activity).getByRole("button", { name: "Stop" }));

    await waitFor(() => expect(screen.queryByLabelText("Task progress")).toBeNull());
    await waitFor(() => expect(screen.queryByText("Approval needed")).toBeNull());
    const stoppedCard = screen.getByLabelText("Approval for Docs search append");
    expect(within(stoppedCard).getByText("Cancelled")).toBeTruthy();
    expect(screen.queryByRole("button", { name: /waiting for your approval/ })).toBeNull();
  });

  it("stops counting an approval as waiting once its deadline has passed", async () => {
    const { server } = serverWithBot();
    const { store } = renderLive(server);
    await waitReady(store);

    const run = apiRun({ id: "run_expired" });
    startRun(server, run);
    const expired = approval({
      id: "apr_expired_waiting",
      runId: run.id,
      expiresAt: Date.now() - 1_000,
    });
    requestApproval(server, expired);

    const activity = await screen.findByLabelText("Task progress");
    await waitFor(() => expect(within(activity).getByText("Working")).toBeTruthy());
    expect(activity.getAttribute("data-waiting-approval")).toBeNull();
    expect(screen.queryByText("Approval needed")).toBeNull();
    expect(within(screen.getByRole("button", { name: /Bots and sessions, Sunny/ })).getByText("Assistant")).toBeTruthy();

    const card = screen.getByLabelText("Approval for Docs search search");
    expect(within(card).getByText("Expired after 24 hours")).toBeTruthy();
    expect(within(card).queryByRole("button", { name: "Allow once" })).toBeNull();
  });

  it("keeps the waiting state after a reload and clears it when the answer is stored", async () => {
    const { server } = serverWithBot();
    const storage = memoryStorage();
    const first = renderLive(server, storage);
    await waitReady(first.store);

    const run = apiRun({ id: "run_reload" });
    startRun(server, run);
    requestApproval(server, approval({ id: "apr_reload", runId: run.id }));
    await waitFor(() =>
      expect(within(screen.getByLabelText("Task progress")).getByText("Waiting for you")).toBeTruthy(),
    );

    first.unmount();
    const reloaded = renderLive(server, storage);
    await waitReady(reloaded.store);
    const activity = await screen.findByLabelText("Task progress");
    await waitFor(() => expect(within(activity).getByText("Waiting for you")).toBeTruthy());
    expect(screen.getByRole("region", { name: "Sunny" }).textContent).toContain("Approval needed");
    expect(
      screen.getByRole("button", { name: /Bots and sessions, Sunny/ }).getAttribute("aria-label"),
    ).toContain("waiting for your approval");

    await reloaded.user.click(
      within(await screen.findByLabelText("Approval for Docs search search")).getByRole("button", {
        name: "Deny",
      }),
    );
    await waitFor(() => expect(within(activity).getByText("Working")).toBeTruthy());
    expect(screen.queryByText("Approval needed")).toBeNull();
  });

  it("clears the waiting state when a reconnect replays the answer", async () => {
    const { server } = serverWithBot();
    const { store } = renderLive(server);
    await waitReady(store);

    const run = apiRun({ id: "run_reconnect" });
    startRun(server, run);
    const waiting = approval({ id: "apr_reconnect", runId: run.id });
    requestApproval(server, waiting);
    const activity = await screen.findByLabelText("Task progress");
    await waitFor(() => expect(within(activity).getByText("Waiting for you")).toBeTruthy());

    server.simulateDisconnect("bot_1");
    waiting.status = "approved";
    waiting.decision = "allow_once";
    waiting.resolvedAt = Date.now();
    server.emit(
      "bot_1",
      {
        type: "approval.resolved",
        sessionId: "sess_1",
        runId: run.id,
        approval: { ...waiting },
      },
      false,
    );
    server.simulateReconnect("bot_1");

    await waitFor(() => expect(within(activity).getByText("Working")).toBeTruthy());
    expect(screen.queryByText("Approval needed")).toBeNull();
    expect(
      screen.getByRole("button", { name: /Bots and sessions, Sunny/ }).getAttribute("aria-label"),
    ).toBe("Bots and sessions, Sunny");
  });

  it("keeps two waiting sessions separate, shows them while another session is open, and opens the approval in one step", async () => {
    const { server, session } = serverWithBot();
    server.sessions.set("bot_1", [
      { ...session, lastOpenedAt: 30 },
      {
        id: "sess_2",
        botId: "bot_1",
        title: "Second chat",
        lastOpenedAt: 20,
        createdAt: 2,
        updatedAt: 2,
      },
      {
        id: "sess_3",
        botId: "bot_1",
        title: "Third chat",
        lastOpenedAt: 10,
        createdAt: 3,
        updatedAt: 3,
      },
    ]);
    server.messages.set("sess_2", []);
    server.messages.set("sess_3", []);
    server.approvals.set(
      "apr_second",
      approval({ id: "apr_second", sessionId: "sess_2", runId: "run_second", toolName: "append" }),
    );
    server.approvals.set(
      "apr_third",
      approval({ id: "apr_third", sessionId: "sess_3", runId: "run_third", toolName: "delete_page" }),
    );

    const { store, user } = renderLive(server);
    await waitReady(store);
    const botCard = screen.getByRole("region", { name: "Sunny" });
    expect(within(botCard).getByText("2 approvals")).toBeTruthy();
    // Both waiting sessions stay visible while the first session is open.
    expect(within(botCard).getAllByText("Approval needed")).toHaveLength(2);
    const secondRow = within(botCard).getByRole("button", { name: /Open Second chat with Sunny/ });
    const thirdRow = within(botCard).getByRole("button", { name: /Open Third chat with Sunny/ });
    expect(secondRow.getAttribute("aria-label")).toContain("approval needed");
    expect(thirdRow.getAttribute("aria-label")).toContain("approval needed");
    expect(within(botCard).queryByText(/more session/)).toBeNull();

    await user.click(secondRow);
    expect(await screen.findByLabelText("Approval for Docs search append")).toBeTruthy();
    expect(screen.queryByLabelText("Approval for Docs search delete_page")).toBeNull();
    expect(
      within(botCard)
        .getByRole("button", { name: /Open Second chat with Sunny/ })
        .getAttribute("aria-current"),
    ).toBe("true");

    await user.click(thirdRow);
    expect(await screen.findByLabelText("Approval for Docs search delete_page")).toBeTruthy();
    expect(screen.queryByLabelText("Approval for Docs search append")).toBeNull();

    await user.click(secondRow);
    const secondCard = await screen.findByLabelText("Approval for Docs search append");
    await user.click(within(secondCard).getByRole("button", { name: "Allow once" }));
    await waitFor(() =>
      expect(within(botCard).queryByText("2 approvals")).toBeNull(),
    );
    expect(within(botCard).getAllByText("Approval needed")).toHaveLength(2);
    expect(
      within(botCard).getByRole("button", { name: /Open Second chat with Sunny/ }).getAttribute(
        "aria-label",
      ),
    ).toBe("Open Second chat with Sunny");
    expect(
      within(botCard).getByRole("button", { name: /Open Third chat with Sunny/ }).getAttribute(
        "aria-label",
      ),
    ).toContain("approval needed");
  });

  it("shows the same waiting state in another open tab and clears it there too", async () => {
    const { server } = serverWithBot();
    const tabA = createAppStore({ transport: server, storage: memoryStorage() });
    const tabB = createAppStore({ transport: server, storage: memoryStorage() });
    stores.push(tabA, tabB);
    await waitFor(() => expect(tabA.getState().auth).toBe("ready"));
    await waitFor(() => expect(tabB.getState().auth).toBe("ready"));

    const run = apiRun({ id: "run_tabs" });
    startRun(server, run);
    const waiting = approval({ id: "apr_tabs", runId: run.id });
    requestApproval(server, waiting);
    for (const tab of [tabA, tabB]) {
      await waitFor(() =>
        expect(sessionsAwaitingApproval(tab.getState().sessions, "bot_1").size).toBe(1),
      );
    }

    waiting.status = "denied";
    waiting.decision = "deny";
    waiting.resolvedAt = Date.now();
    server.emit("bot_1", {
      type: "approval.resolved",
      sessionId: "sess_1",
      runId: run.id,
      approval: { ...waiting },
    });
    for (const tab of [tabA, tabB]) {
      await waitFor(() =>
        expect(sessionsAwaitingApproval(tab.getState().sessions, "bot_1").size).toBe(0),
      );
    }
  });

  it("clears an approval answered elsewhere when refresh reads the pending list", async () => {
    const { server, session } = serverWithBot();
    server.sessions.set("bot_1", [
      { ...session, lastOpenedAt: 20 },
      {
        id: "sess_elsewhere",
        botId: "bot_1",
        title: "Elsewhere",
        lastOpenedAt: 10,
        createdAt: 2,
        updatedAt: 2,
      },
    ]);
    server.messages.set("sess_elsewhere", []);
    const answered = approval({
      id: "apr_elsewhere",
      sessionId: "sess_elsewhere",
      runId: "run_elsewhere",
    });
    server.approvals.set(answered.id, answered);

    const { store } = renderLive(server);
    await waitReady(store);
    expect(
      within(screen.getByRole("region", { name: "Sunny" })).getAllByText("Approval needed"),
    ).toHaveLength(2);

    // The answer comes from another device and this tab never sees the event.
    answered.status = "approved";
    answered.decision = "allow_once";
    answered.resolvedAt = Date.now();
    store.refresh();
    await waitFor(() =>
      expect(
        within(screen.getByRole("region", { name: "Sunny" })).queryByText("Approval needed"),
      ).toBeNull(),
    );
  });

  it("clears an approval answered between the history and pending reads", async () => {
    const { server, session } = serverWithBot();
    server.sessions.set("bot_1", [
      { ...session, lastOpenedAt: 20 },
      {
        id: "sess_between",
        botId: "bot_1",
        title: "Between reads",
        lastOpenedAt: 10,
        createdAt: 2,
        updatedAt: 2,
      },
    ]);
    server.messages.set("sess_between", []);
    const answered = approval({
      id: "apr_between",
      sessionId: "sess_between",
      runId: "run_between",
    });
    server.approvals.set(answered.id, answered);

    const { store } = renderLive(server);
    await waitReady(store);
    expect(
      within(screen.getByRole("region", { name: "Sunny" })).getAllByText("Approval needed"),
    ).toHaveLength(2);

    let answeredDuringRefresh = false;
    server.beforeHistory = () => {
      if (answeredDuringRefresh) return;
      answeredDuringRefresh = true;
      answered.status = "denied";
      answered.decision = "deny";
      answered.resolvedAt = Date.now();
      server.emit(
        "bot_1",
        {
          type: "approval.resolved",
          sessionId: "sess_between",
          runId: answered.runId,
          approval: { ...answered },
        },
        false,
      );
    };
    const historyCalls = server.calls.filter((call) => call.method === "getHistory").length;
    store.refresh();
    await waitFor(() => expect(answeredDuringRefresh).toBe(true));
    await waitFor(() =>
      expect(
        within(screen.getByRole("region", { name: "Sunny" })).queryByText("Approval needed"),
      ).toBeNull(),
    );
    const historyCallsAfter = server.calls.filter((call) => call.method === "getHistory").length;
    expect(historyCallsAfter).toBeGreaterThan(historyCalls);
    const methods = server.calls.map((call) => call.method);
    expect(methods.lastIndexOf("listApprovals")).toBeGreaterThan(methods.lastIndexOf("getHistory"));
  });

  it("keeps known waiting marks when the pending list cannot be fetched", async () => {
    const { server, session } = serverWithBot();
    server.sessions.set("bot_1", [
      { ...session, lastOpenedAt: 20 },
      {
        id: "sess_offline_list",
        botId: "bot_1",
        title: "Offline list",
        lastOpenedAt: 10,
        createdAt: 2,
        updatedAt: 2,
      },
    ]);
    server.messages.set("sess_offline_list", []);
    server.approvals.set(
      "apr_offline_list",
      approval({
        id: "apr_offline_list",
        sessionId: "sess_offline_list",
        runId: "run_offline_list",
      }),
    );

    const { store } = renderLive(server);
    await waitReady(store);
    expect(
      within(screen.getByRole("region", { name: "Sunny" })).getAllByText("Approval needed"),
    ).toHaveLength(2);

    server.config.failListApprovals = true;
    const memoryCalls = server.calls.filter((call) => call.method === "getMemories").length;
    store.refresh();
    await waitFor(() =>
      expect(server.calls.filter((call) => call.method === "getMemories").length).toBeGreaterThan(
        memoryCalls,
      ),
    );
    expect(
      within(screen.getByRole("region", { name: "Sunny" })).getAllByText("Approval needed"),
    ).toHaveLength(2);
  });

  it("keeps the waiting task visible while another session is open and returns to its approval in one step", async () => {
    const { server, session } = serverWithBot();
    server.sessions.set("bot_1", [
      { ...session, lastOpenedAt: 20 },
      {
        id: "sess_other",
        botId: "bot_1",
        title: "Other chat",
        lastOpenedAt: 10,
        createdAt: 2,
        updatedAt: 2,
      },
    ]);
    server.messages.set("sess_other", []);
    const { store, user } = renderLive(server);
    await waitReady(store);

    const run = apiRun({ id: "run_other_session" });
    startRun(server, run);
    requestApproval(server, approval({ id: "apr_other_session", runId: run.id }));
    await waitFor(() =>
      expect(within(screen.getByLabelText("Task progress")).getByText("Waiting for you")).toBeTruthy(),
    );

    const botCard = screen.getByRole("region", { name: "Sunny" });
    await user.click(within(botCard).getByRole("button", { name: "Show all sessions for Sunny" }));
    await user.click(within(botCard).getByRole("button", { name: /Open Other chat with Sunny/ }));
    // The other chat is idle: the waiting run stays on Hello and its own row.
    expect(screen.getByRole("log", { name: "Other chat with Sunny" })).toBeTruthy();
    expect(screen.queryByLabelText("Task progress")).toBeNull();
    expect(screen.queryByText("Task from Hello")).toBeNull();
    expect((screen.getByRole("button", { name: "Send message" }) as HTMLButtonElement).disabled).toBe(
      false,
    );
    expect(within(botCard).getAllByText("Approval needed")).toHaveLength(2);
    const waitingRow = within(botCard).getByRole("button", { name: /Open Hello with Sunny/ });
    expect(waitingRow.getAttribute("aria-label")).toContain("approval needed");
    expect(waitingRow.textContent).toContain("Working");
    expect(
      within(botCard).getByRole("button", { name: /Open Other chat with Sunny/ }).getAttribute(
        "aria-label",
      ),
    ).toBe("Open Other chat with Sunny");

    await user.click(waitingRow);
    const activity = await screen.findByLabelText("Task progress");
    expect(within(activity).getByText("Waiting for you")).toBeTruthy();
    expect(await screen.findByLabelText("Approval for Docs search search")).toBeTruthy();
  });
});
