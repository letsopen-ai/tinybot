import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import {
  WebAuthnError,
  browserSupportsWebAuthn,
  startAuthentication,
  startRegistration,
} from "@simplewebauthn/browser";
import App from "../src/App";
import { createAppStore, type AppStore } from "../src/lib/store";
import { FakeLiveServer } from "./fake-live";

vi.mock("@simplewebauthn/browser", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@simplewebauthn/browser")>();
  return {
    ...actual,
    browserSupportsWebAuthn: vi.fn(() => true),
    startAuthentication: vi.fn(async () => ({
      id: "credential-id",
      rawId: "credential-id",
      type: "public-key",
      clientExtensionResults: {},
      response: {
        clientDataJSON: "client-data",
        authenticatorData: "auth-data",
        signature: "signature",
      },
    })),
    startRegistration: vi.fn(async () => ({
      id: "credential-id",
      rawId: "credential-id",
      type: "public-key",
      clientExtensionResults: {},
      response: {
        clientDataJSON: "client-data",
        attestationObject: "attestation",
      },
    })),
  };
});

const stores: AppStore[] = [];

afterEach(() => {
  for (const store of stores.splice(0)) store.destroy();
  localStorage.clear();
  window.history.replaceState({}, "", "/");
});

beforeEach(() => {
  vi.mocked(browserSupportsWebAuthn).mockReturnValue(true);
  vi.mocked(startAuthentication).mockClear();
  vi.mocked(startRegistration).mockClear();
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
  return server;
}

function renderLive(server: FakeLiveServer) {
  const store = createAppStore({ transport: server, storage: memoryStorage() });
  stores.push(store);
  const user = userEvent.setup();
  const view = render(<App store={store} />);
  return { store, user, ...view };
}

async function waitReady(): Promise<void> {
  await screen.findByRole("button", { name: /Settings/ });
}

describe("live app: passkeys", () => {
  it("shows the passkey button only when a passkey exists", async () => {
    const withoutPasskey = new FakeLiveServer();
    withoutPasskey.config.auth401 = true;
    renderLive(withoutPasskey);
    await screen.findByText("Sign in to tinybots");
    await screen.findByText(/No passkey has been added yet/);
    expect(screen.queryByRole("button", { name: /Sign in with passkey/ })).toBeNull();
  });

  it("offers passkey sign-in and creates a normal session", async () => {
    const server = new FakeLiveServer();
    server.config.auth401 = true;
    server.passkeys = [
      { id: "pk_1", name: "My phone", createdAt: 1, lastUsedAt: null },
    ];
    const { store, user } = renderLive(server);
    const button = await screen.findByRole("button", { name: /Sign in with passkey/ });
    server.config.auth401 = false;
    await user.click(button);
    await screen.findByText("Create your first bot");
    expect(startAuthentication).toHaveBeenCalledOnce();
    const finishCall = server.calls.find((call) => call.method === "finishPasskeySignIn");
    expect(finishCall).toBeTruthy();
    expect(finishCall!.args[1]).not.toBe("Passkey device");
    expect(store.getState().auth).toBe("ready");
  });

  it("lists, adds and removes passkeys in Settings → Devices", async () => {
    const server = serverWithBot();
    server.passkeys = [
      { id: "pk_old", name: "Old phone", createdAt: 1, lastUsedAt: 2 },
      { id: "pk_backup", name: "Backup key", createdAt: 3, lastUsedAt: null },
    ];
    const { user } = renderLive(server);
    await waitReady();
    await user.click(screen.getByRole("button", { name: /Settings/ }));
    await user.click(await screen.findByRole("button", { name: /Devices/ }));
    await screen.findByText("Old phone");
    expect(screen.getByText("Backup key")).toBeTruthy();
    expect(screen.getByText(/Last used/)).toBeTruthy();
    expect(screen.getByText(/Not used yet/)).toBeTruthy();

    await user.type(screen.getByLabelText("Passkey name"), "My laptop");
    await user.click(screen.getByRole("button", { name: "Add passkey" }));
    await screen.findByText("Passkey added. It also works on devices that share your iCloud Keychain or passkey manager.");
    expect(screen.getByText("My laptop")).toBeTruthy();
    expect(startRegistration).toHaveBeenCalledOnce();

    const removeButtons = screen.getAllByRole("button", { name: "Remove" });
    await user.click(removeButtons[0]!);
    await waitFor(() => expect(screen.queryByText("Old phone")).toBeNull());
    expect(screen.getByText("Passkey removed. Signed-in devices stay signed in.")).toBeTruthy();
  });

  it("reports a cancelled passkey prompt without losing the screen", async () => {
    const server = serverWithBot();
    server.passkeys = [];
    vi.mocked(startRegistration).mockRejectedValueOnce(
      new WebAuthnError({
        message: "cancelled",
        code: "ERROR_CEREMONY_ABORTED",
        cause: new Error("cancelled"),
      }),
    );
    const { user } = renderLive(server);
    await waitReady();
    await user.click(screen.getByRole("button", { name: /Settings/ }));
    await user.click(await screen.findByRole("button", { name: /Devices/ }));
    await screen.findByText(/No passkey yet/);
    await user.type(screen.getByLabelText("Passkey name"), "My phone");
    await user.click(screen.getByRole("button", { name: "Add passkey" }));
    await screen.findByText("Passkey setup was cancelled or timed out. Try again when you are ready.");
    expect(screen.getByRole("button", { name: "Add passkey" })).toBeTruthy();
  });

  it("shows a busy label while the passkey prompt is open", async () => {
    const server = serverWithBot();
    server.passkeys = [];
    let finish: (value: Awaited<ReturnType<typeof startRegistration>>) => void = () => {};
    vi.mocked(startRegistration).mockImplementationOnce(
      () => new Promise((resolve) => {
        finish = resolve;
      }),
    );
    const { user } = renderLive(server);
    await waitReady();
    await user.click(screen.getByRole("button", { name: /Settings/ }));
    await user.click(await screen.findByRole("button", { name: /Devices/ }));
    await screen.findByText(/No passkey yet/);
    await user.click(screen.getByRole("button", { name: "Add passkey" }));
    const busy = await screen.findByRole("button", { name: /Waiting for Face ID or Touch ID/ });
    expect(busy.hasAttribute("disabled") || busy.getAttribute("data-disabled") !== null).toBe(true);
    finish({
      id: "credential-id",
      rawId: "credential-id",
      type: "public-key",
      clientExtensionResults: {},
      response: { clientDataJSON: "client-data", attestationObject: "attestation" },
    });
    await screen.findByText("Passkey added. It also works on devices that share your iCloud Keychain or passkey manager.");
  });

  it("shows a retry when passkey availability cannot be checked", async () => {
    const server = new FakeLiveServer();
    server.config.auth401 = true;
    server.config.passkeyAvailableError = 500;
    server.passkeys = [
      { id: "pk_1", name: "My phone", createdAt: 1, lastUsedAt: null },
    ];
    const { user } = renderLive(server);
    await screen.findByText("Sign in to tinybots");
    await screen.findByText(/Could not check for passkeys/);
    expect(screen.queryByText(/No passkey has been added yet/)).toBeNull();
    server.config.passkeyAvailableError = null;
    await user.click(screen.getByRole("button", { name: "Retry" }));
    await screen.findByRole("button", { name: /Sign in with passkey/ });
  });

  it("explains when the browser lacks WebAuthn instead of showing a dead button", async () => {
    vi.mocked(browserSupportsWebAuthn).mockReturnValue(false);
    const server = new FakeLiveServer();
    server.config.auth401 = true;
    server.passkeys = [
      { id: "pk_1", name: "My phone", createdAt: 1, lastUsedAt: null },
    ];
    renderLive(server);
    await screen.findByText("Sign in to tinybots");
    await screen.findByText(/This browser can’t use passkeys/);
    expect(screen.queryByRole("button", { name: /Sign in with passkey/ })).toBeNull();
  });

  it("shows the one-time offer after a link sign-in and dismisses it", async () => {
    window.history.replaceState({}, "", "/?passkey=offer");
    const server = serverWithBot();
    server.passkeys = [];
    const { user } = renderLive(server);
    await waitReady();
    await screen.findByText(/Sign in faster next time/);
    expect(screen.getByRole("button", { name: "Add passkey" })).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "Not now" }));
    await waitFor(() => expect(screen.queryByText(/Sign in faster next time/)).toBeNull());
    expect(window.location.search).toBe("");
  });
});
