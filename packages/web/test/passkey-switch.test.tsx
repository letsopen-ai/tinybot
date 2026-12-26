import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { WebAuthnError, browserSupportsWebAuthn, startAuthentication } from "@simplewebauthn/browser";
import App from "../src/App";
import { PasskeyLine } from "../src/components/ApprovalCard";
import { PasskeyNotices } from "../src/components/PasskeyNotices";
import { AppStoreContext } from "../src/lib/AppContext";
import { LiveApiError } from "../src/lib/live";
import { dropApprovalKey, runAccessChange } from "../src/lib/approve";
import { createAppStore, type AppStore } from "../src/lib/store";
import { FakeLiveServer } from "./fake-live";

vi.mock("@simplewebauthn/browser", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@simplewebauthn/browser")>()),
  browserSupportsWebAuthn: vi.fn(() => true),
  platformAuthenticatorIsAvailable: vi.fn(async () => true),
  startAuthentication: vi.fn(async () => ({ id: "credential-id" })),
  startRegistration: vi.fn(async () => ({ id: "new-credential" })),
}));

const stores: AppStore[] = [];

function cancelError() {
  return new WebAuthnError({
    message: "Cancelled",
    code: "ERROR_CEREMONY_ABORTED",
    cause: new DOMException("Cancelled", "NotAllowedError"),
  });
}

function setup(requirePasskey = true) {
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
  server.sessions.set("bot_1", [
    { id: "sess_1", botId: "bot_1", title: "Hello", lastOpenedAt: 1, createdAt: 1, updatedAt: 1 },
  ]);
  server.messages.set("sess_1", []);
  server.approvalDevice = { id: "dev_self", approvalWindowMinutes: 15, approvalWindow: 15 };
  server.passkeys = [{ id: "pk_1", name: "Mac", createdAt: 1, lastUsedAt: null }];
  (server as unknown as { requirePasskey: boolean }).requirePasskey = requirePasskey;
  const store = createAppStore({
    transport: server,
    storage: { getItem: () => null, setItem() {}, removeItem() {} },
  });
  stores.push(store);
  return { server, store };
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

describe("Require passkey switch UI", () => {
  it("shows confirm before turning off, leaves ON on Keep on or cancel, hides window picker and lock line when OFF", async () => {
    const user = userEvent.setup();
    const { store } = setup(true);
    render(<App store={store} />);
    await user.click(await screen.findByRole("button", { name: "App settings" }));
    await user.click(await screen.findByRole("button", { name: /Sign-in & security/ }));

    const sw = await screen.findByRole("switch", { name: "Require passkey" });
    expect(sw.getAttribute("aria-checked")).toBe("true");
    expect(
      screen.getByText("Ask for your passkey before approving requests or giving bots more access."),
    ).toBeTruthy();
    expect(screen.getByText("Once every 15 minutes")).toBeTruthy();

    // Clicking switch opens confirm; Keep on leaves it ON without prompting.
    await user.click(sw);
    expect(
      screen.getByText(
        "When this is off, anyone using a signed-in device can approve requests and give bots more access.",
      ),
    ).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "Keep on" }));
    expect(sw.getAttribute("aria-checked")).toBe("true");
    expect(startAuthentication).not.toHaveBeenCalled();

    // Cancelling the passkey prompt leaves it ON with no error banner.
    vi.mocked(startAuthentication).mockRejectedValueOnce(cancelError());
    await user.click(sw);
    await user.click(screen.getByRole("button", { name: "Turn off" }));
    await waitFor(() => expect(startAuthentication).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(sw.getAttribute("aria-checked")).toBe("true"));
    expect(screen.queryByRole("alert")).toBeNull();

    // Confirming turns it OFF, hides "how often to ask", keeps passkey list.
    await user.click(sw);
    await user.click(screen.getByRole("button", { name: "Turn off" }));
    await waitFor(() => expect(sw.getAttribute("aria-checked")).toBe("false"));
    expect(screen.queryByText("Once every 15 minutes")).toBeNull();
    expect(screen.getByText("Mac")).toBeTruthy();

    // Turning back ON is free and restores the saved 15-minute window choice.
    await user.click(sw);
    await waitFor(() => expect(sw.getAttribute("aria-checked")).toBe("true"));
    expect(screen.getByRole<HTMLInputElement>("radio", { name: "Once every 15 minutes" }).checked).toBe(true);
    expect(startAuthentication).toHaveBeenCalledTimes(2);
  });

  it("hides PasskeyLine when Require passkey is OFF and updates live on passkeys.changed", async () => {
    const { server, store } = setup(true);
    const app = render(<App store={store} />);
    await waitFor(() => expect(store.getState().auth).toBe("ready"));
    app.unmount();

    const line = render(
      <AppStoreContext.Provider value={store}>
        <PasskeyLine />
      </AppStoreContext.Provider>,
    );
    expect(screen.getByText("Needs your passkey")).toBeTruthy();

    // Simulate another device turning it OFF over the app WebSocket.
    server.requirePasskey = false;
    act(() => {
      server.emitApp({ type: "passkeys.changed", at: Date.now() });
    });
    await waitFor(() => expect(screen.queryByText("Needs your passkey")).toBeNull());
    line.unmount();
  });

  it("retries runAccessChange once on passkey_proof_required when a page is behind", async () => {
    const { server, store } = setup(false);
    server.approvalDevice = { id: "dev_self", approvalWindowMinutes: 0, approvalWindow: 0 };
    let sends = 0;
    const result = await runAccessChange({
      transport: server,
      change: { kind: "pairing-code" },
      device: () => store.getState().approvalDevice ?? null,
      reloadDevice: async () => {
        server.requirePasskey = true;
      },
      prompt: async () => ({ id: "credential-id" } as never),
      send: async (proof) => {
        sends += 1;
        if (sends === 1) {
          throw new LiveApiError(403, "passkey_proof_required", "This change needs your passkey.");
        }
        return proof;
      },
    });
    expect(sends).toBe(2);
    expect(result?.type).toBe("passkey");
  });

  it("shows confirm and turns off in demo mode without a passkey prompt", async () => {
    const user = userEvent.setup();
    const demoStore = createAppStore();
    stores.push(demoStore);
    render(<App store={demoStore} />);
    await user.click(await screen.findByRole("button", { name: "App settings" }));
    await user.click(await screen.findByRole("button", { name: /Sign-in & security/ }));

    const sw = await screen.findByRole("switch", { name: "Require passkey" });
    expect(sw.getAttribute("aria-checked")).toBe("true");
    await user.click(sw);
    expect(
      screen.getByText(
        "When this is off, anyone using a signed-in device can approve requests and give bots more access.",
      ),
    ).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "Turn off" }));
    await waitFor(() => expect(sw.getAttribute("aria-checked")).toBe("false"));
    expect(startAuthentication).not.toHaveBeenCalled();
  });

  it("never shows Waiting for your passkey… on AddConnectorForm, sign-in, or PairScreen when OFF", async () => {
    const user = userEvent.setup();
    const { server, store } = setup(false);
    server.connectors.push({
      id: "conn_oauth",
      name: "Notion",
      url: "https://mcp.notion.com/mcp",
      authKind: "oauth",
      headerName: null,
      hasSecret: false,
      status: "idle",
      statusMessage: null,
      tools: [],
      bots: [],
      oauth: {
        host: "mcp.notion.com",
        signInNeeded: true,
        needsMoreAccess: false,
        reauthNeeded: false,
        authHost: null,
      },
      createdAt: 1,
      updatedAt: 1,
    });
    let resolveCreate: () => void = () => {};
    let resolveSignIn: () => void = () => {};
    let resolvePair: () => void = () => {};
    const origCreate = server.createConnector.bind(server);
    server.createConnector = async (...args) => {
      await new Promise<void>((resolve) => {
        resolveCreate = resolve;
      });
      return origCreate(...args);
    };
    server.beginConnectorSignIn = async () => {
      await new Promise<void>((resolve) => {
        resolveSignIn = resolve;
      });
      return { url: "https://auth.notion.com/authorize" };
    };
    const origPair = server.createPairingCode.bind(server);
    server.createPairingCode = async (...args) => {
      await new Promise<void>((resolve) => {
        resolvePair = resolve;
      });
      return origPair(...args);
    };

    render(<App store={store} />);
    await waitFor(() => expect(store.getState().auth).toBe("ready"));

    // 1. AddConnectorForm
    act(() => store.openAppSettings("connectors"));
    await user.type(await screen.findByLabelText("Connector name"), "Linear");
    await user.type(screen.getByLabelText("Connector address"), "https://mcp.linear.app/mcp");
    await user.click(screen.getByRole("button", { name: "Add connector" }));
    await waitFor(() => expect(screen.getByRole("button", { name: "Adding…" })).toBeTruthy());
    expect(screen.queryByText(/Waiting for your passkey/)).toBeNull();
    resolveCreate();
    await waitFor(() => expect(server.connectors.some((c) => c.name === "Linear")).toBe(true));

    // 2. Connector sign-in
    act(() => store.openScreen({ name: "connector", connectorId: "conn_oauth" }));
    await user.click(await screen.findByRole("button", { name: "Sign in to mcp.notion.com" }));
    await waitFor(() => expect(screen.getByRole("button", { name: "Starting…" })).toBeTruthy());
    expect(screen.queryByText(/Waiting for your passkey/)).toBeNull();
    resolveSignIn();

    // 3. PairScreen
    act(() => store.openScreen({ name: "pair" }));
    await user.click(await screen.findByRole("button", { name: "Show pairing code" }));
    await waitFor(() => expect(screen.getByRole("button", { name: "Creating code…" })).toBeTruthy());
    expect(screen.queryByText(/Waiting for your passkey/)).toBeNull();
    resolvePair();
    expect(startAuthentication).not.toHaveBeenCalled();
  });

  it("never prompts or opens delegations for widening actions while OFF with windows 5, 15, or session", async () => {
    for (const choice of [5, 15, "session"] as const) {
      vi.mocked(startAuthentication).mockClear();
      const { server, store } = setup(false);
      server.approvalDevice = {
        id: "dev_self",
        approvalWindowMinutes: choice === "session" ? 0 : choice,
        approvalWindow: choice,
      };
      server.connectors.push({
        id: "conn_w",
        name: "Docs",
        url: "https://docs.example.test/mcp",
        authKind: "none",
        headerName: null,
        hasSecret: false,
        status: "ready",
        statusMessage: null,
        tools: [{ name: "write", description: "Write docs" }],
        bots: [{ botId: "bot_1", enabled: false, tools: {} }],
        createdAt: 1,
        updatedAt: 1,
      });
      const app = render(<App store={store} />);
      await waitFor(() => expect(store.getState().auth).toBe("ready"));

      await act(async () => {
        await store.startPairing();
        await store.createConnector({
          name: `MCP-${choice}`,
          url: `https://mcp-${choice}.example.test/mcp`,
          authKind: "none",
        });
        await store.setConnectorBotEnabled("conn_w", "bot_1", true);
        await store.setConnectorToolPolicy("conn_w", "bot_1", "write", "allow");
      });

      expect(startAuthentication).not.toHaveBeenCalled();
      expect(server.calls.filter((c) => c.method === "beginApprovalWindow")).toHaveLength(0);
      app.unmount();
    }
  });

  it("recovers without prompting when page thinks ON (window 5) but Hub is actually OFF", async () => {
    const { server, store } = setup(true);
    server.approvalDevice = { id: "dev_self", approvalWindowMinutes: 5, approvalWindow: 5 };
    const origBegin = server.beginAccessChange.bind(server);
    server.beginAccessChange = async () => ({ mode: "free" as const });

    let sends = 0;
    const result = await runAccessChange({
      transport: server,
      change: { kind: "pairing-code" },
      device: () => store.getState().approvalDevice ?? null,
      requirePasskey: () => true,
      reloadDevice: async () => undefined,
      prompt: async () => {
        throw new Error("should not prompt");
      },
      send: async (proof) => {
        sends += 1;
        return proof;
      },
    });
    server.beginAccessChange = origBegin;
    expect(sends).toBe(1);
    expect(result).toBeUndefined();
    expect(server.calls.filter((c) => c.method === "beginApprovalWindow")).toHaveLength(0);
  });

  it("closes confirm panel when Require passkey turns OFF from another device and uses updated notice text", async () => {
    const user = userEvent.setup();
    const { server, store } = setup(true);
    render(<App store={store} />);
    await user.click(await screen.findByRole("button", { name: "App settings" }));
    await user.click(await screen.findByRole("button", { name: /Sign-in & security/ }));

    const sw = await screen.findByRole("switch", { name: "Require passkey" });
    await user.click(sw);
    expect(screen.getByRole("button", { name: "Turn off" })).toBeTruthy();

    // Simulate another device turning it OFF over WebSocket.
    server.requirePasskey = false;
    act(() => {
      server.emitApp({ type: "passkeys.changed", at: Date.now() });
    });
    await waitFor(() => expect(sw.getAttribute("aria-checked")).toBe("false"));
    expect(screen.queryByRole("button", { name: "Turn off" })).toBeNull();

    // Verify notice text says "Not you? Check your devices in Sign-in & security."
    server.passkeyNotices = [
      {
        id: "pkn_off",
        kind: "require-passkey-off",
        at: Date.now(),
        device: { id: "dev_other", label: "Phone", current: false },
        passkeyName: null,
        recovery: false,
        undo: "none",
      },
      {
        id: "pkn_on",
        kind: "require-passkey-on",
        at: Date.now(),
        device: { id: "dev_other", label: "Phone", current: false },
        passkeyName: null,
        recovery: false,
        undo: "none",
      },
    ];
    act(() => {
      server.emitApp({ type: "passkeys.changed", at: Date.now() });
    });
    const noticesView = render(
      <AppStoreContext.Provider value={store}>
        <PasskeyNotices />
      </AppStoreContext.Provider>,
    );
    await waitFor(() => {
      expect(
        noticesView.getAllByText("Not you? Check your devices in Sign-in & security."),
      ).toHaveLength(2);
    });
    expect(noticesView.queryByText(/Remove it in Sign-in & security/)).toBeNull();
    noticesView.unmount();
  });
});
