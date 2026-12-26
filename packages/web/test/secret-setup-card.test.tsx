import { afterEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ApiConnector } from "@tinybots/protocol";
import { MCP_SETUP_PROVIDERS } from "@tinybots/protocol";
import App from "../src/App";
import { createAppStore, type AppStore } from "../src/lib/store";
import { FakeLiveServer } from "./fake-live";

vi.mock("@simplewebauthn/browser", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@simplewebauthn/browser")>()),
  browserSupportsWebAuthn: vi.fn(() => true),
  startAuthentication: vi.fn(async () => ({ id: "credential-id" })),
}));

const stores: AppStore[] = [];

afterEach(() => {
  for (const store of stores.splice(0)) store.destroy();
  vi.restoreAllMocks();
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

function connectorSecretSpec(provider = "github") {
  return {
    root: "card",
    elements: {
      card: { type: "Card", props: { title: "GitHub MCP" }, children: ["intro", "setup"] },
      intro: {
        type: "Text",
        props: { text: "Connect GitHub so I can read the issues you choose." },
        children: [],
      },
      setup: {
        type: "ConnectorSecret",
        props: { provider },
        children: [],
      },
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
    title: "GitHub setup",
    lastOpenedAt: 1,
    createdAt: 1,
    updatedAt: 1,
  };
  server.sessions.set("bot_1", [session]);
  server.messages.set("sess_1", [
    {
      id: "m_setup",
      sessionId: "sess_1",
      role: "assistant",
      text: "Connect GitHub MCP to continue.",
      rich: connectorSecretSpec(),
      createdAt: 2,
    },
  ]);
  server.connectorTools = [
    {
      name: "search_issues",
      description: "Search GitHub issues",
      inputSchema: { type: "object", properties: {} },
      readonly: true,
    },
    {
      name: "get_issue",
      description: "Read a GitHub issue",
      inputSchema: { type: "object", properties: {} },
      readonly: true,
    },
    {
      name: "add_comment",
      description: "Comment on an issue",
      inputSchema: { type: "object", properties: {} },
      readonly: false,
    },
  ];
  return { server, session };
}

function existingGitHubConnector(): ApiConnector {
  return {
    id: "conn_github_existing",
    name: "GitHub MCP old",
    url: MCP_SETUP_PROVIDERS.github.url,
    authKind: "token",
    headerName: null,
    hasSecret: true,
    status: "ready",
    lastError: null,
    toolsSyncedAt: 1,
    createdAt: 1,
    updatedAt: Date.UTC(2026, 0, 2, 3, 4),
    tools: [
      {
        name: "get_issue",
        description: "Read a GitHub issue",
        inputSchema: { type: "object", properties: {} },
        readonly: true,
      },
    ],
    bots: [{ botId: "bot_1", enabled: true, tools: { get_issue: "allow" } }],
  };
}

function renderLive(server: FakeLiveServer, storage = memoryStorage()) {
  const store = createAppStore({ transport: server, storage });
  stores.push(store);
  const user = userEvent.setup();
  const view = render(<App store={store} />);
  return { store, user, ...view };
}

async function waitReady(store: AppStore): Promise<void> {
  await screen.findByRole("button", { name: "App settings" });
  await waitFor(() => expect(store.getState().sessions[0]?.loaded).toBe(true));
}

async function findSetupCard(): Promise<HTMLElement> {
  return screen.findByLabelText("Connect GitHub MCP");
}

function expectNoSecretInStoreOrChat(store: AppStore, token: string): void {
  expect(JSON.stringify(store.getState())).not.toContain(token);
  const messages = store.getState().sessions.flatMap((session) => session.messages);
  expect(JSON.stringify(messages)).not.toContain(token);
}

describe("in-chat GitHub ConnectorSecret setup card", () => {
  it("saves the token only to the connector API, clears the field on save, and leaves a non-secret receipt", async () => {
    const { server } = serverWithBot();
    const originalTest = server.testConnector.bind(server);
    let releaseTest!: () => void;
    const testGate = new Promise<void>((resolve) => {
      releaseTest = resolve;
    });
    const testSpy = vi.spyOn(server, "testConnector").mockImplementation(async (id) => {
      await testGate;
      return originalTest(id);
    });
    const logSpy = vi.spyOn(console, "log").mockImplementation(() => undefined);
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const { store, user, unmount } = renderLive(server);
    await waitReady(store);
    const card = await findSetupCard();
    expect(within(card).getByText("api.githubcopilot.com")).toBeTruthy();
    expect(within(card).getByText("https://api.githubcopilot.com/mcp/")).toBeTruthy();
    expect(within(card).getByText("Access token · Bearer")).toBeTruthy();

    const token = "ghp_phase2_secret_token_1234567890";
    const input = within(card).getByLabelText("GitHub access token") as HTMLInputElement;
    expect(input.type).toBe("password");
    expect(input.getAttribute("autocomplete")).toBe("off");
    expect(input.getAttribute("spellcheck")).toBe("false");
    await user.type(input, token);
    await user.click(within(card).getByRole("button", { name: "Save & connect GitHub" }));

    await waitFor(() => expect(testSpy).toHaveBeenCalledTimes(1));
    // Saving succeeded: the local field clears before test/enable finishes.
    await waitFor(() => expect(within(card).getByLabelText("GitHub access token")).toHaveProperty("value", ""));
    expect(card.textContent).not.toContain(token);
    expect(document.body.textContent).not.toContain(token);
    expectNoSecretInStoreOrChat(store, token);

    releaseTest();
    await within(card).findByText("Connected to GitHub MCP");
    expect(
      within(card).getByText("Ready on your next message · 3 tools discovered"),
    ).toBeTruthy();
    expect(within(card).queryByLabelText("GitHub access token")).toBeNull();
    expect(document.body.textContent).not.toContain(token);
    expectNoSecretInStoreOrChat(store, token);

    const createCalls = server.calls.filter((call) => call.method === "createConnector");
    expect(createCalls).toHaveLength(1);
    expect(createCalls[0]!.args[0]).toEqual({
      name: "GitHub",
      url: MCP_SETUP_PROVIDERS.github.url,
      authKind: "token",
      token,
      enableBotId: "bot_1",
    });
    expect(server.calls.filter((call) => call.method === "beginAccessChange")).toHaveLength(1);
    expect(server.calls.some((call) => call.method === "setConnectorBotEnabled")).toBe(false);
    expect(server.calls.some((call) => call.method === "updateConnector")).toBe(false);
    expect(server.calls.some((call) => call.method === "sendMessage")).toBe(false);
    for (const call of server.calls) {
      if (
        call.method === "createConnector" ||
        call.method === "updateConnector" ||
        call.method === "beginAccessChange"
      ) {
        continue;
      }
      expect(JSON.stringify(call.args)).not.toContain(token);
    }
    for (const spy of [logSpy, warnSpy, errorSpy]) {
      expect(JSON.stringify(spy.mock.calls)).not.toContain(token);
    }

    const connector = store.getState().connectors?.[0];
    expect(connector?.url).toBe(MCP_SETUP_PROVIDERS.github.url);
    expect(connector?.authKind).toBe("token");
    expect(connector?.hasSecret).toBe(true);
    expect(connector?.bots.find((entry) => entry.botId === "bot_1")?.enabled).toBe(true);
    expect(connector?.tools.length).toBe(3);
    expect(server.calls.some((call) => call.method === "setConnectorToolPolicy")).toBe(false);
    expect(server.calls.some((call) => call.method === "setConnectorBotEnabled")).toBe(false);
    const setting = connector?.bots.find((entry) => entry.botId === "bot_1");
    for (const tool of connector?.tools ?? []) {
      expect(setting?.tools[tool.name] ?? "ask").toBe("ask");
    }

    await user.click(within(card).getByRole("button", { name: "Manage in Settings" }));
    const detail = await screen.findByRole("dialog", { name: "GitHub" });
    expect(within(detail).getByText("Remote MCP connector · Ready")).toBeTruthy();
    expect(within(detail).getByText(MCP_SETUP_PROVIDERS.github.url)).toBeTruthy();
    unmount();
  });

  it("requires explicit overwrite confirmation before PATCHing an existing GitHub connector", async () => {
    const { server } = serverWithBot();
    const existing = existingGitHubConnector();
    const existingUpdatedAt = existing.updatedAt;
    server.connectors.push(existing);
    const { store, user } = renderLive(server);
    await waitReady(store);
    const card = await findSetupCard();

    const group = within(card).getByRole("group", { name: "Existing GitHub connector" });
    expect(within(group).getByText("GitHub MCP old")).toBeTruthy();
    expect(within(group).getByText("api.githubcopilot.com")).toBeTruthy();
    expect(group.textContent).toContain("Last updated");
    const checkbox = within(group).getByRole("checkbox", {
      name: "Replace saved token",
    }) as HTMLInputElement;
    expect(checkbox.checked).toBe(false);

    const token = "ghp_replacement_token_987654321";
    await user.type(within(card).getByLabelText("GitHub access token"), token);
    const button = within(card).getByRole("button", {
      name: "Replace token & reconnect",
    }) as HTMLButtonElement;
    expect(button.disabled).toBe(true);
    expect(server.calls.some((call) => call.method === "updateConnector")).toBe(false);
    expect(server.calls.some((call) => call.method === "createConnector")).toBe(false);

    await user.click(checkbox);
    expect(button.disabled).toBe(false);
    await user.click(button);
    await within(card).findByText("Connected to GitHub MCP");

    const updateCalls = server.calls.filter((call) => call.method === "updateConnector");
    expect(updateCalls).toHaveLength(1);
    expect(updateCalls[0]!.args[0]).toBe(existing.id);
    expect(updateCalls[0]!.args[1]).toEqual({
      url: MCP_SETUP_PROVIDERS.github.url,
      authKind: "token",
      token,
      enableBotId: "bot_1",
    });
    expect(server.calls.filter((call) => call.method === "beginAccessChange")).toHaveLength(1);
    expect(server.calls.some((call) => call.method === "setConnectorBotEnabled")).toBe(false);
    expect(server.calls.some((call) => call.method === "createConnector")).toBe(false);
    expect(document.body.textContent).not.toContain(token);
    expectNoSecretInStoreOrChat(store, token);
    const listed = store.getState().connectors?.find((connector) => connector.id === existing.id);
    expect(listed?.hasSecret).toBe(true);
    expect(listed?.updatedAt).toBeGreaterThan(existingUpdatedAt);
  });

  it("refuses to silently overwrite from the store helper without confirmation", async () => {
    const { server } = serverWithBot();
    server.connectors.push(existingGitHubConnector());
    const { store } = renderLive(server);
    await waitReady(store);
    const token = "ghp_store_guard_token_12345";
    const result = await store.connectProvider({
      provider: "github",
      botId: "bot_1",
      token,
    });
    expect(result.ok).toBe(false);
    expect(result.needsConfirmation).toBe(true);
    expect(result.existing?.id).toBe("conn_github_existing");
    expect(result.existing?.host).toBe("api.githubcopilot.com");
    expect(server.calls.some((call) => call.method === "updateConnector")).toBe(false);
    expect(server.calls.some((call) => call.method === "createConnector")).toBe(false);
    expect(JSON.stringify(store.getState())).not.toContain(token);
    expect(result.failure).not.toContain(token);
  });

  it("allows retry after a failed POST and redacts the token from errors", async () => {
    const { server } = serverWithBot();
    const token = "ghp_failed_post_token_24680";
    const originalCreate = server.createConnector.bind(server);
    let attempts = 0;
    const createSpy = vi.spyOn(server, "createConnector").mockImplementation(async (input) => {
      attempts += 1;
      if (attempts === 1) throw new Error(`Rejected token ${token}`);
      return originalCreate(input);
    });
    const { store, user } = renderLive(server);
    await waitReady(store);
    const card = await findSetupCard();
    const input = within(card).getByLabelText("GitHub access token") as HTMLInputElement;
    await user.type(input, token);
    await user.click(within(card).getByRole("button", { name: "Save & connect GitHub" }));

    const alert = await within(card).findByRole("alert");
    expect(alert.textContent).toContain("Rejected token [redacted]");
    expect(alert.textContent).not.toContain(token);
    expect(document.body.textContent).not.toContain(token);
    expect(store.getState().connectors?.length ?? 0).toBe(0);
    expect(createSpy).toHaveBeenCalledTimes(1);

    await user.click(within(card).getByRole("button", { name: "Save & connect GitHub" }));
    await within(card).findByText("Connected to GitHub MCP");
    expect(createSpy).toHaveBeenCalledTimes(2);
    expect(server.calls.filter((call) => call.method === "createConnector")).toHaveLength(1);
    expect(document.body.textContent).not.toContain(token);
    expectNoSecretInStoreOrChat(store, token);
  });

  it("guards against double submits while a save is in flight", async () => {
    const { server } = serverWithBot();
    const token = "ghp_double_submit_token_13579";
    const originalCreate = server.createConnector.bind(server);
    let releaseCreate!: () => void;
    const createGate = new Promise<void>((resolve) => {
      releaseCreate = resolve;
    });
    const createSpy = vi.spyOn(server, "createConnector").mockImplementation(async (input) => {
      await createGate;
      return originalCreate(input);
    });
    const { store, user } = renderLive(server);
    await waitReady(store);
    const card = await findSetupCard();
    const input = within(card).getByLabelText("GitHub access token") as HTMLInputElement;
    await user.type(input, token);
    fireEvent.keyDown(input, { key: "Enter" });
    fireEvent.keyDown(input, { key: "Enter" });
    await waitFor(() => expect(createSpy).toHaveBeenCalledTimes(1));
    const busyButton = within(card).getByRole("button", { name: "Saving…" }) as HTMLButtonElement;
    expect(busyButton.disabled).toBe(true);
    expect(card.getAttribute("aria-busy")).toBe("true");
    expect(input.disabled).toBe(true);
    releaseCreate();
    await within(card).findByText("Connected to GitHub MCP");
    expect(createSpy).toHaveBeenCalledTimes(1);
    expect(server.calls.filter((call) => call.method === "createConnector")).toHaveLength(1);
    expect(document.body.textContent).not.toContain(token);
    expectNoSecretInStoreOrChat(store, token);
  });

  it("retries a failed connection test using the created connector id instead of creating a duplicate", async () => {
    const { server } = serverWithBot();
    server.config.connectorTestError = "GitHub rejected the saved token.";
    const { store, user } = renderLive(server);
    await waitReady(store);
    const card = await findSetupCard();
    const token = "ghp_test_failure_token_112233";
    await user.type(within(card).getByLabelText("GitHub access token"), token);
    await user.click(within(card).getByRole("button", { name: "Save & connect GitHub" }));

    await within(card).findByText("Saved to GitHub MCP");
    const alert = await within(card).findByRole("alert");
    expect(alert.textContent).toContain("GitHub rejected the saved token.");
    expect(within(card).getByText(/Token saved encrypted in your Hub/)).toBeTruthy();
    expect(within(card).queryByLabelText("GitHub access token")).toBeNull();
    expect(server.calls.filter((call) => call.method === "createConnector")).toHaveLength(1);
    expect(document.body.textContent).not.toContain(token);
    expectNoSecretInStoreOrChat(store, token);
    const createdId = server.connectors[0]!.id;

    server.config.connectorTestError = null;
    await user.click(within(card).getByRole("button", { name: "Retry connection check" }));
    await within(card).findByText("Connected to GitHub MCP");
    expect(within(card).getByText("Ready on your next message · 3 tools discovered")).toBeTruthy();
    expect(server.calls.filter((call) => call.method === "createConnector")).toHaveLength(1);
    expect(server.calls.some((call) => call.method === "updateConnector")).toBe(false);
    expect(
      server.calls.filter(
        (call) => call.method === "testConnector" && call.args[0] === createdId,
      ),
    ).toHaveLength(2);
    expect(
      server.calls.some(
        (call) => call.method === "setConnectorBotEnabled" && call.args[1] === "bot_1" && call.args[2] === true,
      ),
    ).toBe(true);
    const connector = store.getState().connectors?.[0];
    expect(connector?.tools.length).toBe(3);
    const setting = connector?.bots.find((entry) => entry.botId === "bot_1");
    for (const tool of connector?.tools ?? []) {
      expect(setting?.tools[tool.name] ?? "ask").toBe("ask");
    }
    expect(document.body.textContent).not.toContain(token);
    expectNoSecretInStoreOrChat(store, token);
  });

  it("validates an empty submit with role=alert and clears the local field on unmount", async () => {
    const { server } = serverWithBot();
    const { store, user, unmount } = renderLive(server);
    await waitReady(store);
    const card = await findSetupCard();
    const input = within(card).getByLabelText("GitHub access token") as HTMLInputElement;
    expect(input.type).toBe("password");
    expect(input.getAttribute("autocomplete")).toBe("off");
    expect(input.getAttribute("spellcheck")).toBe("false");
    await user.click(within(card).getByRole("button", { name: "Save & connect GitHub" }));
    const alert = await within(card).findByRole("alert");
    expect(alert.textContent).toContain("Enter your GitHub access token.");
    expect(server.calls.some((call) => call.method === "createConnector")).toBe(false);

    const token = "ghp_unmount_token_445566";
    await user.type(input, token);
    expect(input.value).toBe(token);
    unmount();
    expect(document.body.textContent).not.toContain(token);
    expectNoSecretInStoreOrChat(store, token);
    expect(server.calls.some((call) => call.method === "createConnector")).toBe(false);
  });
});
