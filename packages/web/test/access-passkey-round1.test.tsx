// Round 1 review DOM tests for PR #169:
// 5. Independent in-flight Set of keys; no "Waiting for your passkey…" on free tightening
// 7. DOM-level cancels revert switches/pills, open window hides lock line, double click sends once
// 8. Consistent "Waiting for your passkey…" wording in SecretsScreen and SecretCard
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { WebAuthnError, browserSupportsWebAuthn, startAuthentication } from "@simplewebauthn/browser";
import type { ApiConnector } from "@tinybots/protocol";
import App from "../src/App";
import { dropApprovalKey } from "../src/lib/approve";
import { createAppStore, type AppStore } from "../src/lib/store";
import { FakeLiveServer } from "./fake-live";
import { CANARY, secretEntry } from "./secret-fixtures";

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

function makeServer(): FakeLiveServer {
  const server = new FakeLiveServer();
  server.connections[0] = {
    ...server.connections[0]!,
    status: "ready",
    config: { gatewayId: "gw", modelId: "fake-model" },
  };
  server.bots.push(
    {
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
    },
    {
      id: "bot_2",
      name: "Pip",
      themeColor: "sky",
      avatar: "pip",
      modelConnectionId: "ai_gateway",
      autoMemory: false,
      pinnedMachineId: null,
      createdAt: 1,
      updatedAt: 1,
      activeRun: null,
    },
  );
  server.sessions.set("bot_1", [
    { id: "sess_1", botId: "bot_1", title: "Hi", lastOpenedAt: 1, createdAt: 1, updatedAt: 1 },
  ]);
  server.sessions.set("bot_2", [
    { id: "sess_2", botId: "bot_2", title: "Hi", lastOpenedAt: 1, createdAt: 1, updatedAt: 1 },
  ]);
  server.messages.set("sess_1", []);
  server.messages.set("sess_2", []);
  server.approvalDevice = { id: "dev_self", approvalWindowMinutes: 0 };
  return server;
}

function seedConnector(server: FakeLiveServer, enabled = false): ApiConnector {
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
    bots: [
      { botId: "bot_1", enabled, tools: { search: "ask" } },
      { botId: "bot_2", enabled: false, tools: { search: "ask" } },
    ],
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

describe("round 1 DOM fixes", () => {
  it("keeps control A disabled when control B starts while A is pending, and hides waiting text on tightening", async () => {
    const server = makeServer();
    seedConnector(server, false);
    const { store, user } = renderLive(server);
    await waitFor(() => expect(store.getState().auth).toBe("ready"));

    act(() => store.openScreen({ name: "connector", connectorId: "conn_1" }));
    const sunnySwitch = (await screen.findByRole("switch", {
      name: "Enable Docs MCP for Sunny",
    })) as HTMLButtonElement;
    const pipSwitch = screen.getByRole("switch", {
      name: "Enable Docs MCP for Pip",
    }) as HTMLButtonElement;

    let releaseA!: () => void;
    let releaseB!: () => void;
    vi.mocked(startAuthentication)
      .mockImplementationOnce(
        () => new Promise((resolve) => { releaseA = () => resolve({ id: "cred" } as never); }),
      )
      .mockImplementationOnce(
        () => new Promise((resolve) => { releaseB = () => resolve({ id: "cred" } as never); }),
      );

    await user.click(sunnySwitch);
    await waitFor(() => expect(sunnySwitch.disabled).toBe(true));
    await user.click(pipSwitch);
    await waitFor(() => expect(pipSwitch.disabled).toBe(true));
    // Crucial check for item 5: sunnySwitch must STAY disabled!
    expect(sunnySwitch.disabled).toBe(true);

    releaseA();
    releaseB();
    await waitFor(() => expect(sunnySwitch.disabled).toBe(false));
    await waitFor(() => expect(pipSwitch.disabled).toBe(false));
    await waitFor(() => expect(sunnySwitch.getAttribute("aria-checked")).toBe("true"));

    // Turning OFF (free tightening) must not display "Waiting for your passkey…".
    await user.click(sunnySwitch);
    expect(screen.queryByText("Waiting for your passkey…")).toBeNull();
    await waitFor(() => expect(sunnySwitch.getAttribute("aria-checked")).toBe("false"));
  });

  it("reverts DOM controls on cancel and hides the pairing lock line when a window is open", async () => {
    const server = makeServer();
    server.approvalDevice = { id: "dev_self", approvalWindowMinutes: 5 };
    seedConnector(server, false);
    const { store, user } = renderLive(server);
    await waitFor(() => expect(store.getState().auth).toBe("ready"));

    // Cancel enable switch via DOM click -> stays aria-checked=false, no alert.
    act(() => store.openScreen({ name: "connector", connectorId: "conn_1" }));
    const sw = await screen.findByRole("switch", { name: "Enable Docs MCP for Sunny" });
    vi.mocked(startAuthentication).mockRejectedValueOnce(cancelError());
    await user.click(sw);
    await waitFor(() => expect(startAuthentication).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(sw.getAttribute("aria-checked")).toBe("false"));
    expect(screen.queryByRole("alert")).toBeNull();

    // Open a 5-minute window via pairing button, then re-open pairing: lock line must be hidden.
    act(() => store.openScreen({ name: "pair" }));
    const dialog = screen.getByRole("dialog");
    await user.click(within(dialog).getByRole("button", { name: "Show pairing code" }));
    await within(dialog).findByText(/#pair=/);
    act(() => store.openScreen({ name: "computers" }));
    act(() => store.openScreen({ name: "pair" }));
    const reopened = screen.getByRole("dialog");
    expect(within(reopened).queryByText("Needs your passkey")).toBeNull();
  });

  it("shows Waiting for your passkey… in SecretsScreen while sharing or replacing", async () => {
    const server = makeServer();
    seedConnector(server, false);
    server.secrets.push(
      secretEntry({ kind: "connector", id: "conn_1", label: "Docs MCP", botIds: [] }),
    );
    const { store, user } = renderLive(server);
    await waitFor(() => expect(store.getState().auth).toBe("ready"));

    act(() => store.openAppSettings("secrets"));
    const section = await screen.findByRole("region", { name: "Docs MCP" });
    await user.click(within(section).getByRole("button", { name: "Share" }));

    let release!: () => void;
    vi.mocked(startAuthentication).mockImplementationOnce(
      () => new Promise((resolve) => { release = () => resolve({ id: "cred" } as never); }),
    );
    await user.click(within(section).getByRole("checkbox", { name: "Sunny" }));
    await waitFor(() =>
      expect(within(section).getByText("Waiting for your passkey…")).toBeTruthy(),
    );
    release();
    await waitFor(() =>
      expect(within(section).queryByText("Waiting for your passkey…")).toBeNull(),
    );

    // Replace button shows Waiting for your passkey… while pending.
    await user.click(within(section).getByRole("button", { name: "Replace" }));
    let releaseReplace!: () => void;
    vi.mocked(startAuthentication).mockImplementationOnce(
      () => new Promise((resolve) => { releaseReplace = () => resolve({ id: "cred" } as never); }),
    );
    await user.type(within(section).getByLabelText(/New secret for/i), CANARY);
    await user.click(within(section).getByRole("button", { name: "Replace secret" }));
    await waitFor(() =>
      expect(within(section).getByRole("button", { name: "Waiting for your passkey…" })).toBeTruthy(),
    );
    releaseReplace();
  });
});
