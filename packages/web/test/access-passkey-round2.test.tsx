// Round 2 review DOM tests for PR #169:
// G. "Waiting for your passkey…" ONLY while a real WebAuthn prompt is open
//    (not on rename, test, sign out, remove, "Not now", or silent window signing)
// H. Double-click sends one request; DOM cancels for AddConnectorForm,
//    ConnectorDetailScreen.save, SecretCard, SecretSetupCard, and tool Allow pill.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { WebAuthnError, browserSupportsWebAuthn, startAuthentication } from "@simplewebauthn/browser";
import type { ApiConnector } from "@tinybots/protocol";
import App from "../src/App";
import { SecretSetupCard } from "../src/components/SecretSetupCard";
import { AppStoreContext } from "../src/lib/AppContext";
import { dropApprovalKey } from "../src/lib/approve";
import { createAppStore, type AppStore } from "../src/lib/store";
import { FakeLiveServer } from "./fake-live";
import { PLAIN, secretRequest } from "./secret-fixtures";

vi.mock("@simplewebauthn/browser", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@simplewebauthn/browser")>()),
  browserSupportsWebAuthn: vi.fn(() => true),
  platformAuthenticatorIsAvailable: vi.fn(async () => true),
  startAuthentication: vi.fn(async () => ({ id: "credential-id" })),
}));

const stores: AppStore[] = [];

function cancelError() {
  return new WebAuthnError({
    message: "Cancelled",
    code: "ERROR_CEREMONY_ABORTED",
    cause: new DOMException("Cancelled", "NotAllowedError"),
  });
}

function makeServer(windowMinutes: 0 | 5 = 0): FakeLiveServer {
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
    { id: "sess_1", botId: "bot_1", title: "Chat", lastOpenedAt: 1, createdAt: 1, updatedAt: 1 },
  ]);
  server.messages.set("sess_1", []);
  server.approvalDevice = { id: "dev_self", approvalWindowMinutes: windowMinutes };
  return server;
}

function seedConnector(server: FakeLiveServer, enabled = true): ApiConnector {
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
    bots: [{ botId: "bot_1", enabled, tools: { search: "ask" } }],
  };
  server.connectors = [connector];
  return connector;
}

function renderLive(server: FakeLiveServer) {
  const store = createAppStore({
    transport: server,
    storage: { getItem: () => null, setItem() {}, removeItem() {} },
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
  vi.restoreAllMocks();
  localStorage.clear();
});

describe("item G: Waiting for your passkey… only when a prompt is actually open", () => {
  it("never shows Waiting for your passkey… on free connector rename or test", async () => {
    const server = makeServer(0);
    seedConnector(server);
    let releaseUpdate!: () => void;
    const origUpdate = server.updateConnector.bind(server);
    server.updateConnector = async (...args) => {
      await new Promise<void>((resolve) => {
        releaseUpdate = resolve;
      });
      return origUpdate(...args);
    };

    const { store, user } = renderLive(server);
    await waitFor(() => expect(store.getState().auth).toBe("ready"));
    act(() => store.openScreen({ name: "connector", connectorId: "conn_1" }));

    const nameInput = await screen.findByLabelText("Connector name");
    await user.clear(nameInput);
    await user.type(nameInput, "Docs Renamed");
    await user.click(screen.getByRole("button", { name: "Save changes" }));

    await waitFor(() => expect(screen.getByRole("button", { name: "Saving…" })).toBeTruthy());
    expect(screen.queryByText("Waiting for your passkey…")).toBeNull();
    releaseUpdate();
    await waitFor(() => expect(screen.getByRole("button", { name: "Save changes" })).toBeTruthy());
  });

  it("never flips Save secret to Waiting for your passkey… when clicking Not now", async () => {
    const server = makeServer(0);
    const req = secretRequest({
      id: "sr_not_now",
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
    let releaseCancel!: () => void;
    const origCancel = server.cancelSecretRequest.bind(server);
    server.cancelSecretRequest = async (...args) => {
      await new Promise<void>((resolve) => {
        releaseCancel = resolve;
      });
      return origCancel(...args);
    };

    const { store, user } = renderLive(server);
    await waitFor(() => expect(store.getState().auth).toBe("ready"));
    const notNow = await screen.findByRole("button", { name: "Not now" });
    await user.click(notNow);

    expect(screen.queryByText("Waiting for your passkey…")).toBeNull();
    releaseCancel();
    await waitFor(() => expect(screen.getByText(/secret not saved/i)).toBeTruthy());
  });
});

describe("item H: DOM double-click and DOM cancels across controls", () => {
  it("sends only one request on double-click and reverts tool Allow pill on cancel", async () => {
    const server = makeServer(0);
    seedConnector(server, true);
    const { store, user } = renderLive(server);
    await waitFor(() => expect(store.getState().auth).toBe("ready"));

    act(() => store.openScreen({ name: "connector", connectorId: "conn_1" }));
    const group = await screen.findByRole("group", { name: "search policy for Sunny" });
    const allowBtn = within(group).getByRole("button", { name: "Allow" });

    let release!: () => void;
    vi.mocked(startAuthentication).mockImplementationOnce(
      () =>
        new Promise((_resolve, reject) => {
          release = () => reject(cancelError());
        }),
    );

    await user.dblClick(allowBtn);
    await waitFor(() => expect((allowBtn as HTMLButtonElement).disabled).toBe(true));
    expect(startAuthentication).toHaveBeenCalledTimes(1);
    release();
    await waitFor(() => expect((allowBtn as HTMLButtonElement).disabled).toBe(false));
    expect(allowBtn.getAttribute("aria-pressed")).toBe("false");
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("cancels AddConnectorForm, ConnectorDetailScreen.save, and SecretCard quietly via DOM clicks", async () => {
    const server = makeServer(0);
    seedConnector(server, true);
    const req = secretRequest({
      id: "sr_dom_cancel",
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

    const { store, user } = renderLive(server);
    await waitFor(() => expect(store.getState().auth).toBe("ready"));

    // 1. SecretCard DOM cancel
    vi.mocked(startAuthentication).mockRejectedValueOnce(cancelError());
    const card = await screen.findByRole("region", { name: /asks for a secret for Linear/i });
    await user.type(within(card).getByLabelText(/Access token/i), PLAIN);
    await user.click(within(card).getByRole("button", { name: "Save secret" }));
    await waitFor(() => expect(startAuthentication).toHaveBeenCalledTimes(1));
    expect(within(card).queryByRole("alert")).toBeNull();

    // 2. AddConnectorForm DOM cancel
    act(() => store.openAppSettings("connectors"));
    await user.type(await screen.findByLabelText("Connector name"), "Temp MCP");
    await user.type(screen.getByLabelText("Connector address"), "https://temp.example.test/mcp");
    vi.mocked(startAuthentication).mockRejectedValueOnce(cancelError());
    await user.click(screen.getByRole("button", { name: "Add connector" }));
    await waitFor(() => expect(startAuthentication).toHaveBeenCalledTimes(2));
    expect(screen.queryByRole("alert")).toBeNull();
    expect(server.connectors).toHaveLength(1);

    // 3. ConnectorDetailScreen.save DOM cancel (same origin so saved token stays valid)
    act(() => store.openScreen({ name: "connector", connectorId: "conn_1" }));
    const urlInput = await screen.findByLabelText("Connector address");
    await user.clear(urlInput);
    await user.type(urlInput, "https://docs.example.test/mcp-v2");
    vi.mocked(startAuthentication).mockRejectedValueOnce(cancelError());
    await user.click(screen.getByRole("button", { name: "Save changes" }));
    await waitFor(() => expect(startAuthentication).toHaveBeenCalledTimes(3));
    expect(screen.queryByRole("alert")).toBeNull();
    expect(server.connectors[0]!.url).toBe("https://docs.example.test/mcp");
  });

  it("cancels SecretSetupCard quietly via DOM click", async () => {
    const server = makeServer(0);
    const { store, user } = renderLive(server);
    await waitFor(() => expect(store.getState().auth).toBe("ready"));

    const setup = render(
      <AppStoreContext.Provider value={store}>
        <SecretSetupCard provider="github" />
      </AppStoreContext.Provider>,
    );
    try {
      const card = setup.getByRole("region", { name: "Connect GitHub MCP" });
      await user.type(within(card).getByLabelText(/GitHub access token/i), "ghp_setup_cancel_token");
      vi.mocked(startAuthentication).mockRejectedValueOnce(cancelError());
      await user.click(within(card).getByRole("button", { name: "Save & connect GitHub" }));
      await waitFor(() => expect(startAuthentication).toHaveBeenCalledTimes(1));
      expect(within(card).queryByRole("alert")).toBeNull();
      expect(server.connectors).toHaveLength(0);
    } finally {
      setup.unmount();
    }
  });
});
