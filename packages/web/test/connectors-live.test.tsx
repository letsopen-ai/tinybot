import { afterEach, describe, expect, it } from "vitest";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import App from "../src/App";
import { createAppStore, type AppStore } from "../src/lib/store";
import type { ApiApproval } from "@tinybot/protocol";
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
  await screen.findByRole("button", { name: /Settings/ });
  await waitFor(() => expect(store.getState().sessions[0]?.loaded).toBe(true));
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
    await user.click(screen.getByRole("button", { name: /Settings/ }));
    let sheet = dialog("Settings");
    expect(within(sheet).getByRole("button", { name: /Connectors/ })).toBeTruthy();
    await user.click(within(sheet).getByRole("button", { name: /Connectors/ }));
    sheet = dialog("Connectors");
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
    await screen.findByText("Connector saved. Open it to test and refresh its tools.");
    const createCall = server.calls.find((call) => call.method === "createConnector")!;
    expect(createCall).toBeTruthy();
    expect((createCall.args[0] as { token: string }).token).toBe(token);
    expect(document.body.textContent).not.toContain(token);

    const row = within(sheet).getByRole("button", { name: /Docs search/ });
    await user.click(row);
    let detail = dialog("Docs search");
    expect(within(detail).getByText(/No tools stored yet/)).toBeTruthy();
    await user.click(within(detail).getByRole("button", { name: "Test and refresh tools" }));
    await within(detail).findByText("search");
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
    await waitFor(() =>
      expect(server.calls.some((call) => call.method === "deleteConnector")).toBe(true),
    );
    await waitFor(() => expect(store.getState().connectors?.length ?? 0).toBe(0));
    detail = dialog("Connectors");
    expect(within(detail).getByText("No connectors yet.")).toBeTruthy();
  });

  it("shows connector errors from Test and refresh tools", async () => {
    const { server } = serverWithBot();
    server.config.connectorTestError = "The connector server could not be reached.";
    const { store, user } = renderLive(server);
    await waitReady(store);
    await user.click(screen.getByRole("button", { name: /Settings/ }));
    await user.click(within(dialog("Settings")).getByRole("button", { name: /Connectors/ }));
    const sheet = dialog("Connectors");
    await user.type(within(sheet).getByLabelText("Connector name"), "Broken");
    await user.type(within(sheet).getByLabelText("Connector address"), "https://mcp.example.test/mcp");
    await user.click(within(sheet).getByRole("button", { name: "Add connector" }));
    await screen.findByText(/Connector saved/);
    await user.click(within(sheet).getByRole("button", { name: /Broken/ }));
    const detail = dialog("Broken");
    await user.click(within(detail).getByRole("button", { name: "Test and refresh tools" }));
    await within(detail).findByText("The connector server could not be reached.");
    expect(store.getState().connectors?.[0]?.status).toBe("error");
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
    expect(within(card).getByText(/Docs search · search/)).toBeTruthy();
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
    expect(within(reloadedFirst).queryByRole("button", { name: "Allow once" })).toBeNull();
    expect(
      within(screen.getByLabelText("Approval for Docs search delete_page")).getByText("Denied"),
    ).toBeTruthy();
    expect(
      within(screen.getByLabelText("Approval for Notes append")).getByText("Always allowed"),
    ).toBeTruthy();
  });
});
