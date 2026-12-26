// Web UI tests for passkey-guarded access changes: pairing button + lock line,
// cancel reverts with no error banner, waiting state blocks double clicks, and
// demo mode stays free of prompts.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { WebAuthnError, browserSupportsWebAuthn, startAuthentication } from "@simplewebauthn/browser";
import type { ApiConnector } from "@tinybots/protocol";
import App from "../src/App";
import { dropApprovalKey } from "../src/lib/approve";
import { createAppStore, type AppStore } from "../src/lib/store";
import { FakeLiveServer } from "./fake-live";
import { CANARY, secretEntry, secretRequest } from "./secret-fixtures";

vi.mock("@simplewebauthn/browser", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@simplewebauthn/browser")>()),
  browserSupportsWebAuthn: vi.fn(() => true),
  platformAuthenticatorIsAvailable: vi.fn(async () => true),
  startAuthentication: vi.fn(async () => ({ id: "credential-id" })),
}));

const stores: AppStore[] = [];

function cancelError() {
  return new WebAuthnError({
    message: "The operation was cancelled",
    code: "ERROR_CEREMONY_ABORTED",
    cause: new DOMException("Cancelled", "NotAllowedError"),
  });
}

function makeServer(): FakeLiveServer {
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
    avatar: "sunny",
    modelConnectionId: "ai_gateway",
    autoMemory: false,
    pinnedMachineId: null,
    createdAt: 1,
    updatedAt: 1,
    activeRun: null,
  });
  server.sessions.set("bot_1", [
    {
      id: "sess_1",
      botId: "bot_1",
      title: "Morning check-in",
      lastOpenedAt: 1,
      createdAt: 1,
      updatedAt: 1,
    },
  ]);
  server.messages.set("sess_1", []);
  server.approvalDevice = { id: "dev_self", approvalWindowMinutes: 0 };
  return server;
}

function seedConnector(server: FakeLiveServer, overrides: Partial<ApiConnector> = {}): ApiConnector {
  const now = Date.now();
  const connector: ApiConnector = {
    id: "conn_1",
    name: "Docs MCP",
    url: "https://docs.example.test/mcp",
    authKind: "token",
    headerName: null,
    hasSecret: true,
    status: "ready",
    lastError: null,
    toolsSyncedAt: now,
    createdAt: now,
    updatedAt: now,
    tools: [
      {
        name: "search",
        description: "Search docs",
        inputSchema: { type: "object", properties: {} },
        readonly: true,
      },
    ],
    bots: [{ botId: "bot_1", enabled: false, tools: { search: "ask" } }],
    ...overrides,
  };
  server.connectors = [connector];
  return connector;
}

function renderLive(server: FakeLiveServer) {
  const data = new Map<string, string>();
  const store = createAppStore({
    transport: server,
    storage: {
      getItem: (k) => data.get(k) ?? null,
      setItem: (k, v) => void data.set(k, v),
      removeItem: (k) => void data.delete(k),
    },
  });
  stores.push(store);
  render(<App store={store} />);
  return { store, user: userEvent.setup() };
}

beforeEach(() => {
  vi.mocked(browserSupportsWebAuthn).mockReturnValue(true);
  vi.mocked(startAuthentication).mockReset();
  vi.mocked(startAuthentication).mockResolvedValue({ id: "credential-id" } as never);
});

afterEach(() => {
  for (const store of stores.splice(0)) store.destroy();
  dropApprovalKey();
  vi.useRealTimers();
  vi.restoreAllMocks();
  localStorage.clear();
});

async function waitReady(store: AppStore) {
  await waitFor(() => expect(store.getState().auth).toBe("ready"));
}

describe("pairing screen passkey flow", () => {
  it("does not make a code on load or expiry, shows lock line, and handles cancel quietly", async () => {
    const server = makeServer();
    const { store, user } = renderLive(server);
    await waitReady(store);

    act(() => store.openScreen({ name: "pair" }));
    const dialog = screen.getByRole("dialog");
    expect(server.pairingCodeCalls).toBe(0);
    expect(within(dialog).getByRole("button", { name: "Show pairing code" })).toBeTruthy();
    expect(within(dialog).getByText("Needs your passkey")).toBeTruthy();

    // Cancel keeps the button and shows no error banner.
    vi.mocked(startAuthentication).mockRejectedValueOnce(cancelError());
    await user.click(within(dialog).getByRole("button", { name: "Show pairing code" }));
    await waitFor(() => expect(startAuthentication).toHaveBeenCalledTimes(1));
    await waitFor(() =>
      expect(within(dialog).getByRole("button", { name: "Show pairing code" })).toBeTruthy(),
    );
    expect(within(dialog).queryByRole("alert")).toBeNull();
    expect(server.pairingCodeCalls).toBe(0);

    // Waiting state blocks a second click.
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    vi.mocked(startAuthentication).mockImplementationOnce(async () => {
      await gate;
      return { id: "credential-id" } as never;
    });
    await user.click(within(dialog).getByRole("button", { name: "Show pairing code" }));
    const waiting = await within(dialog).findByRole("button", { name: "Waiting for your passkey…" });
    expect((waiting as HTMLButtonElement).disabled).toBe(true);
    release();

    await within(dialog).findByText(/#pair=/);
    expect(server.pairingCodeCalls).toBe(1);

    // Simulate expiry: never auto-creates a new code; shows "Get a new code".
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      act(() => {
        store.openScreen({ name: "computers" });
      });
      act(() => {
        store.openScreen({ name: "pair" });
      });
      act(() => {
        vi.setSystemTime(Date.now() + 11 * 60 * 1000);
        vi.advanceTimersByTime(1100);
      });
      const expiredDialog = screen.getByRole("dialog");
      expect(within(expiredDialog).getByRole("button", { name: "Get a new code" })).toBeTruthy();
      expect(within(expiredDialog).getByText("Code expired")).toBeTruthy();
      expect(within(expiredDialog).getByText("Needs your passkey")).toBeTruthy();
      expect(server.pairingCodeCalls).toBe(1);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("connector, OAuth and secret cancels revert cleanly with no error banner", () => {
  it("keeps controls at their old values when the owner cancels", async () => {
    const server = makeServer();
    seedConnector(server);
    const { store, user } = renderLive(server);
    await waitReady(store);

    // 1. Add connector cancel -> no error banner.
    vi.mocked(startAuthentication).mockRejectedValueOnce(cancelError());
    const addResult = await store.createConnector({
      name: "New",
      url: "https://new.example.test/mcp",
      authKind: "none",
    });
    expect(addResult.cancelled).toBe(true);
    expect(addResult.failure).toBeNull();
    expect(server.connectors).toHaveLength(1);

    // 2. Edit connector cancel -> no error banner, unchanged.
    vi.mocked(startAuthentication).mockRejectedValueOnce(cancelError());
    const editResult = await store.updateConnector("conn_1", { url: "https://moved.example.test/mcp" });
    expect(editResult).toEqual({ failure: null, cancelled: true });
    expect(server.connectors[0]!.url).toBe("https://docs.example.test/mcp");

    // 3. OAuth sign-in cancel -> no error banner.
    vi.mocked(startAuthentication).mockRejectedValueOnce(cancelError());
    const signInResult = await store.beginConnectorSignIn("conn_1");
    expect(signInResult).toEqual({ failure: null, cancelled: true });

    // 4. Enable connector switch cancel -> stays Off, no toast.
    vi.mocked(startAuthentication).mockRejectedValueOnce(cancelError());
    await store.setConnectorBotEnabled("conn_1", "bot_1", true);
    expect(server.connectors[0]!.bots[0]!.enabled).toBe(false);
    expect(store.getState().toast).toBeNull();

    // 5. Tool Allow pill cancel -> stays Ask, no toast.
    server.connectors[0]!.bots[0]!.enabled = true;
    act(() => store.loadConnectors());
    await waitFor(() =>
      expect(store.getState().connectors?.[0]?.bots[0]?.enabled).toBe(true),
    );
    vi.mocked(startAuthentication).mockRejectedValueOnce(cancelError());
    await store.setConnectorToolPolicy("conn_1", "bot_1", "search", "allow");
    expect(server.connectors[0]!.bots[0]!.tools.search).toBe("ask");
    expect(store.getState().toast).toBeNull();

    // 6. SecretCard cancel -> cancelled: true, empty message, no saved secret.
    const req = secretRequest({
      id: "sr_cancel",
      botId: "bot_1",
      sessionId: "sess_1",
      target: {
        kind: "connector",
        label: "Linear",
        url: "https://mcp.linear.app/mcp",
        origin: "https://mcp.linear.app",
        hostname: "mcp.linear.app",
        verified: true,
        sentAs: "Access token · Bearer",
      },
    });
    server.secretRequests.push(req);
    vi.mocked(startAuthentication).mockRejectedValueOnce(cancelError());
    const fulfilResult = await store.fulfilSecretRequest("sr_cancel", { values: { secret: CANARY } });
    expect(fulfilResult).toEqual({ ok: false, message: "", cancelled: true });

    // 7. ReplaceSecret cancel -> cancelled: true, empty message.
    server.secrets.push(secretEntry({ kind: "connector", id: "conn_1", label: "Docs MCP" }));
    vi.mocked(startAuthentication).mockRejectedValueOnce(cancelError());
    const replaceResult = await store.replaceSecret("connector", "conn_1", { value: CANARY });
    expect(replaceResult).toEqual({ ok: false, message: "", cancelled: true });

    // 8. SecretSetupCard cancel -> cancelled: true, no failure text.
    vi.mocked(startAuthentication).mockRejectedValueOnce(cancelError());
    const setupResult = await store.connectProvider({
      provider: "github",
      botId: "bot_1",
      token: "ghp_cancel_token_123456",
    });
    expect(setupResult.cancelled).toBe(true);
    expect(setupResult.failure).toBeNull();

    // Ensure no alert banner appeared in the DOM.
    expect(screen.queryByRole("alert")).toBeNull();
    void user;
  });
});

describe("demo mode", () => {
  it("works without any passkey prompt", async () => {
    vi.mocked(startAuthentication).mockClear();
    const store = createAppStore();
    stores.push(store);
    render(<App store={store} />);
    act(() => store.openScreen({ name: "pair" }));
    expect(startAuthentication).not.toHaveBeenCalled();
  });
});
