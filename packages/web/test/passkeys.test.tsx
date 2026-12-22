import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, waitFor, within } from "@testing-library/react";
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
  it("shows the actual sign-in error and a retry action instead of staying busy", async () => {
    const server = new FakeLiveServer();
    server.config.auth401 = true;
    server.passkeys = [
      { id: "pk_1", name: "My phone", createdAt: 1, lastUsedAt: null },
    ];
    const denied = new DOMException(
      "The operation either timed out or was not allowed.",
      "NotAllowedError",
    );
    vi.mocked(startAuthentication).mockRejectedValueOnce(
      new WebAuthnError({
        message: denied.message,
        code: "ERROR_PASSTHROUGH_SEE_CAUSE_PROPERTY",
        cause: denied,
      }),
    );
    const { user } = renderLive(server);
    const button = await screen.findByRole("button", { name: /Sign in with passkey/ });
    await user.click(button);

    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain("Passkey sign-in was cancelled or timed out.");
    expect(alert.textContent).toContain("NotAllowedError");
    expect(screen.queryByRole("button", { name: /Waiting for your passkey/ })).toBeNull();
    const retry = screen.getByRole("button", { name: "Retry passkey sign-in" });

    server.config.auth401 = false;
    await user.click(retry);
    await screen.findByText("Name your first bot");
    expect(startAuthentication).toHaveBeenCalledTimes(2);
  });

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
    await screen.findByText("Name your first bot");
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
    await screen.findByText("Passkey added. It also works on devices that share your passkey manager.");
    expect(screen.getByText("My laptop")).toBeTruthy();
    expect(startRegistration).toHaveBeenCalledOnce();

    const removeButtons = screen.getAllByRole("button", { name: "Remove" });
    await user.click(removeButtons[0]!);
    const confirm = await screen.findByRole("dialog", { name: "Remove this passkey?" });
    expect(within(confirm).getByText("Old phone")).toBeTruthy();
    await user.click(within(confirm).getByRole("button", { name: "Remove passkey" }));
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
    await screen.findByText(/Passkey setup was cancelled or timed out\. Try again when you are ready\./);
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
    const busy = await screen.findByRole("button", { name: /Waiting for your passkey or screen lock/ });
    expect(busy.hasAttribute("disabled") || busy.getAttribute("data-disabled") !== null).toBe(true);
    finish({
      id: "credential-id",
      rawId: "credential-id",
      type: "public-key",
      clientExtensionResults: {},
      response: { clientDataJSON: "client-data", attestationObject: "attestation" },
    });
    await screen.findByText("Passkey added. It also works on devices that share your passkey manager.");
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

  it("adds a passkey from the onboarding passkey offer", async () => {
    window.history.replaceState({}, "", "/?passkey=offer");
    const server = serverWithBot();
    server.bots = [];
    server.sessions.clear();
    server.passkeys = [];
    const { store, user } = renderLive(server);
    await screen.findByText("Name your first bot");
    await screen.findByText(/Sign in faster next time/);
    await user.click(screen.getByRole("button", { name: "Add passkey" }));

    const dialog = await screen.findByRole("dialog", { name: "Devices" });
    expect(screen.queryByText(/Sign in faster next time/)).toBeNull();
    await user.type(within(dialog).getByLabelText("Passkey name"), "Laptop");
    await user.click(within(dialog).getByRole("button", { name: "Add passkey" }));

    await within(dialog).findByText(
      "Passkey added. It also works on devices that share your passkey manager.",
    );
    expect(startRegistration).toHaveBeenCalledOnce();
    expect(server.passkeys).toHaveLength(1);
    expect(server.passkeys[0]!.name).toBe("Laptop");
    expect(store.getState().passkeys?.[0]?.name).toBe("Laptop");
    expect(screen.getByText("Name your first bot")).toBeTruthy();
  });

  it("shows an onboarding passkey error and allows retry", async () => {
    window.history.replaceState({}, "", "/?passkey=offer");
    const server = serverWithBot();
    server.bots = [];
    server.sessions.clear();
    server.passkeys = [];
    vi.mocked(startRegistration).mockRejectedValueOnce(
      new WebAuthnError({
        message: "cancelled",
        code: "ERROR_CEREMONY_ABORTED",
        cause: new Error("cancelled"),
      }),
    );
    const { user } = renderLive(server);
    await screen.findByText("Name your first bot");
    await screen.findByText(/Sign in faster next time/);
    await user.click(screen.getByRole("button", { name: "Add passkey" }));

    const dialog = await screen.findByRole("dialog", { name: "Devices" });
    await user.click(within(dialog).getByRole("button", { name: "Add passkey" }));
    await within(dialog).findByText(
      /Passkey setup was cancelled or timed out\. Try again when you are ready\./,
    );
    expect(screen.getByRole("dialog", { name: "Devices" })).toBeTruthy();
    const retry = within(dialog).getByRole("button", { name: "Add passkey" });
    await waitFor(() =>
      expect(
        retry.hasAttribute("disabled") || retry.getAttribute("data-disabled") !== null,
      ).toBe(false),
    );

    await user.click(retry);
    await within(dialog).findByText(
      "Passkey added. It also works on devices that share your passkey manager.",
    );
    expect(startRegistration).toHaveBeenCalledTimes(2);
    expect(server.passkeys).toHaveLength(1);
  });
});

describe("live app: removing devices and passkeys", () => {
  const phone = {
    id: "dev_phone",
    label: "Phone",
    createdAt: 1,
    lastSeenAt: 2,
    revokedAt: null,
    current: true,
  };
  const laptop = {
    id: "dev_laptop",
    label: "Laptop",
    createdAt: 1,
    lastSeenAt: 2,
    revokedAt: null,
    current: false,
  };
  const longDeviceLabel =
    "Laptop used for the long weekend planning sessions and the family photo archive";

  async function openDevices(user: ReturnType<typeof userEvent.setup>) {
    await user.click(screen.getByRole("button", { name: /Settings/ }));
    await user.click(await screen.findByRole("button", { name: /Devices/ }));
    await screen.findByText(/Passkeys/);
  }

  it("asks about passkeys only when the device added some", async () => {
    const server = serverWithBot();
    server.devices = [phone, { ...laptop, revokedAt: null }];
    server.passkeys = [];
    const { user } = renderLive(server);
    await waitReady();
    await openDevices(user);

    await user.click(
      within(screen.getByText("Laptop").closest(".item") as HTMLElement).getByRole(
        "button",
        { name: "Remove" },
      ),
    );
    const dialog = await screen.findByRole("dialog", { name: "Remove Laptop?" });
    expect(within(dialog).getByText("This device has no passkeys.")).toBeTruthy();
    expect(
      within(dialog).queryByRole("button", { name: "Remove device and passkeys" }),
    ).toBeNull();
    expect(document.activeElement?.textContent).toBe("Cancel");
    await user.keyboard("{Enter}");
    await waitFor(() =>
      expect(screen.queryByRole("dialog", { name: "Remove Laptop?" })).toBeNull(),
    );
    expect(await screen.findByRole("dialog", { name: "Devices" })).toBeTruthy();
    expect(server.calls.some((call) => call.method === "revokeDevice")).toBe(false);
    expect(server.devices.find((device) => device.id === "dev_laptop")?.revokedAt).toBeNull();
  });

  it("shows a busy button while it checks passkeys before Remove", async () => {
    const server = serverWithBot();
    server.devices = [phone, { ...laptop, revokedAt: null }];
    server.passkeys = [
      {
        id: "pk_laptop",
        name: "Laptop passkey",
        createdAt: 1,
        lastUsedAt: null,
        deviceId: "dev_laptop",
        usedBy: [{ deviceId: "dev_laptop", label: "Laptop" }],
        unknownUse: false,
      },
    ];
    let release: () => void = () => {};
    server.config.listPasskeysWait = new Promise<void>((resolve) => {
      release = resolve;
    });
    const { user } = renderLive(server);
    await waitReady();
    await openDevices(user);
    const item = screen.getByText("Laptop").closest(".item") as HTMLElement;
    await user.click(within(item).getByRole("button", { name: "Remove" }));
    const checking = await within(item).findByRole("button", { name: "Checking…" });
    expect(checking.hasAttribute("disabled")).toBe(true);
    release();
    await screen.findByRole("dialog", { name: "Remove Laptop?" });
  });

  it("does not claim there are no passkeys when Remove cannot check", async () => {
    const server = serverWithBot();
    server.devices = [phone, { ...laptop, revokedAt: null }];
    server.passkeys = [
      {
        id: "pk_laptop",
        name: "Laptop passkey",
        createdAt: 1,
        lastUsedAt: null,
        deviceId: "dev_laptop",
        usedBy: [{ deviceId: "dev_laptop", label: "Laptop" }],
        unknownUse: false,
      },
    ];
    server.config.failListPasskeys = true;
    const { user } = renderLive(server);
    await waitReady();
    await openDevices(user);

    await user.click(
      within(screen.getByText("Laptop").closest(".item") as HTMLElement).getByRole(
        "button",
        { name: "Remove" },
      ),
    );
    let dialog = await screen.findByRole("dialog", { name: "Remove Laptop?" });
    expect(within(dialog).getByText("Could not check this device’s passkeys. Nothing was removed.")).toBeTruthy();
    expect(within(dialog).queryByText("This device has no passkeys.")).toBeNull();
    expect(
      within(dialog).queryByRole("button", { name: "Remove device and passkeys" }),
    ).toBeNull();
    expect(within(dialog).getByRole("button", { name: "Try again" })).toBeTruthy();
    expect(within(dialog).getByRole("button", { name: "Remove device only" })).toBeTruthy();
    expect(within(dialog).getByRole("button", { name: "Cancel" })).toBeTruthy();
    expect(document.activeElement?.textContent).toBe("Cancel");

    server.config.failListPasskeys = false;
    await user.click(within(dialog).getByRole("button", { name: "Try again" }));
    dialog = await screen.findByRole("dialog", { name: "Remove Laptop?" });
    expect(await within(dialog).findByText("Laptop passkey")).toBeTruthy();
    expect(
      within(dialog).getByRole("button", { name: "Remove device and passkeys" }),
    ).toBeTruthy();
    expect(server.calls.some((call) => call.method === "revokeDevice")).toBe(false);
  });

  it("does not claim there are no passkeys when Sign out cannot check", async () => {
    const server = serverWithBot();
    server.devices = [phone, { ...laptop, revokedAt: null }];
    server.passkeys = [
      {
        id: "pk_phone",
        name: "Phone passkey",
        createdAt: 1,
        lastUsedAt: null,
        deviceId: "dev_phone",
        usedBy: [{ deviceId: "dev_phone", label: "Phone" }],
        unknownUse: false,
      },
    ];
    server.config.failListPasskeys = true;
    const { user } = renderLive(server);
    await waitReady();
    await openDevices(user);

    await user.click(screen.getByRole("button", { name: "Sign out" }));
    const dialog = await screen.findByRole("dialog", { name: "Sign out this device?" });
    expect(within(dialog).getByText("Could not check this device’s passkeys. Nothing was removed.")).toBeTruthy();
    expect(within(dialog).getByRole("button", { name: "Try again" })).toBeTruthy();
    expect(within(dialog).getByRole("button", { name: "Sign out only" })).toBeTruthy();
    expect(within(dialog).getByRole("button", { name: "Cancel" })).toBeTruthy();
    await user.click(within(dialog).getByRole("button", { name: "Cancel" }));
    expect(server.calls.some((call) => call.method === "logout")).toBe(false);
    expect(screen.getByRole("dialog", { name: "Devices" })).toBeTruthy();
  });

  it("focuses Cancel so Enter never deletes", async () => {
    const server = serverWithBot();
    server.devices = [phone, { ...laptop, revokedAt: null }];
    server.passkeys = [
      {
        id: "pk_laptop",
        name: "Laptop passkey",
        createdAt: 1,
        lastUsedAt: null,
        deviceId: "dev_laptop",
        usedBy: [
          { deviceId: "dev_laptop", label: "Laptop" },
          { deviceId: "dev_phone", label: "Phone" },
        ],
        unknownUse: true,
      },
    ];
    const { user } = renderLive(server);
    await waitReady();
    await openDevices(user);
    const item = screen.getByText("Laptop").closest(".item") as HTMLElement;

    await user.click(within(item).getByRole("button", { name: "Remove" }));
    let dialog = await screen.findByRole("dialog", { name: "Remove Laptop?" });
    expect(document.activeElement?.textContent).toBe("Cancel");
    await user.keyboard("{Enter}");
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "Remove Laptop?" })).toBeNull());
    expect(server.calls.some((call) => call.method === "revokeDevice")).toBe(false);

    await user.click(within(item).getByRole("button", { name: "Remove" }));
    dialog = await screen.findByRole("dialog", { name: "Remove Laptop?" });
    await user.click(within(dialog).getByRole("button", { name: "Remove device and passkeys" }));
    dialog = await screen.findByRole("dialog", { name: "Remove the device and its passkeys?" });
    expect(document.activeElement?.textContent).toBe("Cancel");
    await user.keyboard("{Enter}");
    await waitFor(() =>
      expect(
        screen.queryByRole("dialog", { name: "Remove the device and its passkeys?" }),
      ).toBeNull(),
    );
    expect(server.calls.some((call) => call.method === "revokeDevice")).toBe(false);

    await user.click(
      within(screen.getByText("Laptop passkey").closest(".item") as HTMLElement).getByRole(
        "button",
        { name: "Remove" },
      ),
    );
    dialog = await screen.findByRole("dialog", { name: "Remove this passkey?" });
    expect(document.activeElement?.textContent).toBe("Cancel");
    await user.keyboard("{Enter}");
    await waitFor(() =>
      expect(screen.queryByRole("dialog", { name: "Remove this passkey?" })).toBeNull(),
    );
    expect(server.calls.some((call) => call.method === "deletePasskey")).toBe(false);
  });

  it("shows a loading line until the passkey list arrives", async () => {
    const server = serverWithBot();
    server.devices = [phone, { ...laptop, revokedAt: null }];
    server.passkeys = [
      {
        id: "pk_laptop",
        name: "Laptop passkey",
        createdAt: 1,
        lastUsedAt: null,
        deviceId: "dev_laptop",
        usedBy: [{ deviceId: "dev_laptop", label: "Laptop" }],
        unknownUse: false,
      },
    ];
    let release: () => void = () => {};
    server.config.listPasskeysWait = new Promise<void>((resolve) => {
      release = resolve;
    });
    const { user } = renderLive(server);
    await waitReady();
    await openDevices(user);
    expect(screen.getByText("Loading passkeys…")).toBeTruthy();
    expect(screen.queryByText(/No passkey yet/)).toBeNull();
    release();
    await screen.findByText("Laptop passkey");
  });

  it("shows a passkey load error with retry instead of an empty list", async () => {
    const server = serverWithBot();
    server.devices = [phone, { ...laptop, revokedAt: null }];
    server.passkeys = [
      {
        id: "pk_laptop",
        name: "Laptop passkey",
        createdAt: 1,
        lastUsedAt: null,
        deviceId: "dev_laptop",
        usedBy: [{ deviceId: "dev_laptop", label: "Laptop" }],
        unknownUse: false,
      },
    ];
    server.config.failListPasskeys = true;
    const { user } = renderLive(server);
    await waitReady();
    await openDevices(user);
    await screen.findByText("Could not load your passkeys.");
    expect(screen.queryByText(/No passkey yet/)).toBeNull();
    expect(screen.queryByText("Laptop passkey")).toBeNull();

    server.config.failListPasskeys = false;
    await user.click(screen.getByRole("button", { name: "Try again" }));
    await screen.findByText("Laptop passkey");
    expect(screen.queryByText("Could not load your passkeys.")).toBeNull();
  });

  it("sends the two choices and names the other device known to use a passkey", async () => {
    const server = serverWithBot();
    server.devices = [
      phone,
      laptop,
      {
        id: "dev_tablet",
        label: "Tablet",
        createdAt: 1,
        lastSeenAt: 2,
        revokedAt: null,
        current: false,
      },
    ];
    server.passkeys = [
      {
        id: "pk_laptop",
        name: "Laptop Touch ID",
        createdAt: 1,
        lastUsedAt: null,
        deviceId: "dev_laptop",
        usedBy: [{ deviceId: "dev_laptop", label: "Laptop" }],
        unknownUse: false,
      },
      {
        id: "pk_tablet",
        name: "Tablet long passkey name for the shared family device",
        createdAt: 1,
        lastUsedAt: null,
        deviceId: "dev_tablet",
        usedBy: [
          { deviceId: "dev_tablet", label: "Tablet" },
          { deviceId: "dev_phone", label: "Phone" },
        ],
        unknownUse: false,
      },
    ];
    const { user } = renderLive(server);
    await waitReady();
    await openDevices(user);

    await user.click(
      within(screen.getByText("Laptop").closest(".item") as HTMLElement).getByRole(
        "button",
        { name: "Remove" },
      ),
    );
    let dialog = await screen.findByRole("dialog", { name: "Remove Laptop?" });
    expect(within(dialog).getByText("Laptop Touch ID")).toBeTruthy();
    await user.click(within(dialog).getByRole("button", { name: "Remove device only" }));
    await waitFor(() =>
      expect(server.calls.find((call) => call.method === "revokeDevice")?.args).toEqual([
        "dev_laptop",
        { passkeys: "keep" },
      ]),
    );

    await user.click(
      within(screen.getByText("Tablet").closest(".item") as HTMLElement).getByRole(
        "button",
        { name: "Remove" },
      ),
    );
    dialog = await screen.findByRole("dialog", { name: "Remove Tablet?" });
    await user.click(
      within(dialog).getByRole("button", { name: "Remove device and passkeys" }),
    );
    const second = await screen.findByRole("dialog", {
      name: "Remove the device and its passkeys?",
    });
    expect(within(second).getByText("Known to be used by:")).toBeTruthy();
    expect(within(second).getByText("Phone (the one you are using)")).toBeTruthy();
    expect(
      within(second).getByText(/The other devices known to use them stay signed in now/),
    ).toBeTruthy();
    expect(within(second).queryByText(/That device stays signed in/)).toBeNull();
    expect(within(second).queryByText(/Those devices stay signed in/)).toBeNull();
    expect(within(second).getByText("Cancel")).toBeTruthy();
    expect(document.activeElement?.textContent).toBe("Cancel");
    await user.click(
      within(second).getByRole("button", { name: "Remove device and passkeys" }),
    );
    await waitFor(() => {
      const calls = server.calls.filter((call) => call.method === "revokeDevice");
      expect(calls.at(-1)?.args).toEqual([
        "dev_tablet",
        {
          passkeys: "remove",
          passkeyIds: ["pk_tablet"],
          knownUse: [{ passkeyId: "pk_tablet", deviceIds: ["dev_phone"] }],
        },
      ]);
    });
    await waitFor(() => expect(screen.queryByText("Tablet long passkey name for the shared family device")).toBeNull());
    expect(server.passkeys.map((passkey) => passkey.id)).toEqual(["pk_laptop"]);
  });

  it("cancels without a request and lets Escape close the second step", async () => {
    const server = serverWithBot();
    server.devices = [phone, { ...laptop, revokedAt: null }];
    server.passkeys = [
      {
        id: "pk_laptop",
        name: "Laptop passkey",
        createdAt: 1,
        lastUsedAt: null,
        deviceId: "dev_laptop",
        usedBy: [
          { deviceId: "dev_laptop", label: "Laptop" },
          { deviceId: "dev_phone", label: "Phone" },
        ],
        unknownUse: false,
      },
    ];
    const { user } = renderLive(server);
    await waitReady();
    await openDevices(user);

    await user.click(
      within(screen.getByText("Laptop").closest(".item") as HTMLElement).getByRole(
        "button",
        { name: "Remove" },
      ),
    );
    let dialog = await screen.findByRole("dialog", { name: "Remove Laptop?" });
    await user.keyboard("{Escape}");
    await waitFor(() =>
      expect(screen.queryByRole("dialog", { name: "Remove Laptop?" })).toBeNull(),
    );
    expect(server.calls.some((call) => call.method === "revokeDevice")).toBe(false);

    await user.click(
      within(screen.getByText("Laptop").closest(".item") as HTMLElement).getByRole(
        "button",
        { name: "Remove" },
      ),
    );
    dialog = await screen.findByRole("dialog", { name: "Remove Laptop?" });
    await user.click(within(dialog).getByRole("button", { name: "Remove device and passkeys" }));
    const second = await screen.findByRole("dialog", {
      name: "Remove the device and its passkeys?",
    });
    await user.keyboard("{Escape}");
    await waitFor(() =>
      expect(
        screen.queryByRole("dialog", { name: "Remove the device and its passkeys?" }),
      ).toBeNull(),
    );
    expect(server.calls.some((call) => call.method === "revokeDevice")).toBe(false);
    expect(server.passkeys).toHaveLength(1);
  });

  it("says when the last passkey is going and when older use is unknown", async () => {
    const server = serverWithBot();
    server.devices = [phone, { ...laptop, revokedAt: null }];
    server.passkeys = [
      {
        id: "pk_last",
        name: "Only passkey",
        createdAt: 1,
        lastUsedAt: null,
        deviceId: "dev_laptop",
        usedBy: [{ deviceId: "dev_laptop", label: "Laptop" }],
        unknownUse: true,
      },
      {
        id: "pk_last_two",
        name: "Second passkey",
        createdAt: 1,
        lastUsedAt: null,
        deviceId: "dev_laptop",
        usedBy: [{ deviceId: "dev_laptop", label: "Laptop" }],
        unknownUse: false,
      },
    ];
    const { user } = renderLive(server);
    await waitReady();
    await openDevices(user);

    await user.click(
      within(screen.getByText("Laptop").closest(".item") as HTMLElement).getByRole(
        "button",
        { name: "Remove" },
      ),
    );
    let dialog = await screen.findByRole("dialog", { name: "Remove Laptop?" });
    expect(
      within(dialog).getByText(/If you also remove these passkeys, you will have none left/),
    ).toBeTruthy();
    expect(
      within(dialog).getByText(/sign in with a setup link or an invite link from a signed-in device/),
    ).toBeTruthy();
    await user.click(within(dialog).getByRole("button", { name: "Remove device and passkeys" }));
    dialog = await screen.findByRole("dialog", {
      name: "Remove the device and its passkeys?",
    });
    expect(within(dialog).getByText(/This removes your last passkeys/)).toBeTruthy();
    expect(
      within(dialog).getByText(
        "Some devices signed in before this was tracked, so others may use it too.",
      ),
    ).toBeTruthy();
    expect(
      within(dialog).getAllByText("No other device is known to use this passkey."),
    ).toHaveLength(2);
    expect(within(dialog).queryByText(/No device uses this passkey/)).toBeNull();
    await user.click(within(dialog).getByRole("button", { name: "Cancel" }));
  });

  it("shows an error and keeps everything when removal fails", async () => {
    const server = serverWithBot();
    server.devices = [phone, { ...laptop, revokedAt: null }];
    server.passkeys = [];
    server.config.failRemoveDevice = true;
    const { user } = renderLive(server);
    await waitReady();
    await openDevices(user);

    await user.click(
      within(screen.getByText("Laptop").closest(".item") as HTMLElement).getByRole(
        "button",
        { name: "Remove" },
      ),
    );
    const dialog = await screen.findByRole("dialog", { name: "Remove Laptop?" });
    await user.click(within(dialog).getByRole("button", { name: "Remove device" }));
    expect(
      await within(dialog).findByText("Could not remove that device. Nothing changed. Try again."),
    ).toBeTruthy();
    expect(server.devices.find((device) => device.id === "dev_laptop")?.revokedAt).toBeNull();
    expect(screen.getByText("Laptop")).toBeTruthy();
  });

  it("refreshes and asks again when the passkey list changed", async () => {
    const server = serverWithBot();
    server.devices = [phone, { ...laptop, revokedAt: null }];
    server.passkeys = [
      {
        id: "pk_laptop",
        name: "Laptop passkey",
        createdAt: 1,
        lastUsedAt: null,
        deviceId: "dev_laptop",
        usedBy: [
          { deviceId: "dev_laptop", label: "Laptop" },
          { deviceId: "dev_phone", label: "Phone" },
        ],
        unknownUse: false,
      },
    ];
    server.config.deviceRemovalConflict = true;
    const { user } = renderLive(server);
    await waitReady();
    await openDevices(user);

    await user.click(
      within(screen.getByText("Laptop").closest(".item") as HTMLElement).getByRole(
        "button",
        { name: "Remove" },
      ),
    );
    let dialog = await screen.findByRole("dialog", { name: "Remove Laptop?" });
    await user.click(within(dialog).getByRole("button", { name: "Remove device and passkeys" }));
    dialog = await screen.findByRole("dialog", {
      name: "Remove the device and its passkeys?",
    });
    await user.click(within(dialog).getByRole("button", { name: "Remove device and passkeys" }));
    dialog = await screen.findByRole("dialog", { name: "Remove Laptop?" });
    expect(
      await within(dialog).findByText("Something changed. Check the list and choose again."),
    ).toBeTruthy();
    expect(server.devices.find((device) => device.id === "dev_laptop")?.revokedAt).toBeNull();
    expect(server.passkeys).toHaveLength(1);

    server.config.deviceRemovalConflict = false;
    await user.click(within(dialog).getByRole("button", { name: "Remove device and passkeys" }));
    dialog = await screen.findByRole("dialog", {
      name: "Remove the device and its passkeys?",
    });
    await user.click(within(dialog).getByRole("button", { name: "Remove device and passkeys" }));
    await waitFor(() =>
      expect(server.devices.find((device) => device.id === "dev_laptop")?.revokedAt).not.toBeNull(),
    );
  });

  it("uses the same known-device confirmation when a passkey is removed directly", async () => {
    const server = serverWithBot();
    server.devices = [phone, { ...laptop, revokedAt: null }];
    server.passkeys = [
      {
        id: "pk_shared",
        name: "Shared passkey",
        createdAt: 1,
        lastUsedAt: null,
        deviceId: "dev_phone",
        usedBy: [
          { deviceId: "dev_phone", label: "Phone" },
          { deviceId: "dev_laptop", label: "Laptop" },
        ],
        unknownUse: false,
      },
    ];
    const { user } = renderLive(server);
    await waitReady();
    await openDevices(user);

    const passkeyItem = screen.getByText("Shared passkey").closest(".item") as HTMLElement;
    await user.click(within(passkeyItem).getByRole("button", { name: "Remove" }));
    let dialog = await screen.findByRole("dialog", { name: "Remove this passkey?" });
    expect(within(dialog).getByText("Known to be used by:")).toBeTruthy();
    expect(within(dialog).getByText("Phone (the one you are using)")).toBeTruthy();
    expect(within(dialog).getByText("Laptop")).toBeTruthy();
    expect(
      within(dialog).getByText(
        "Those devices stay signed in, but this passkey will no longer sign them in.",
      ),
    ).toBeTruthy();
    expect(within(dialog).getByText(/This removes your last passkey/)).toBeTruthy();
    await user.keyboard("{Escape}");
    await waitFor(() =>
      expect(screen.queryByRole("dialog", { name: "Remove this passkey?" })).toBeNull(),
    );
    expect(server.calls.some((call) => call.method === "deletePasskey")).toBe(false);

    await user.click(within(passkeyItem).getByRole("button", { name: "Remove" }));
    dialog = await screen.findByRole("dialog", { name: "Remove this passkey?" });
    await user.click(within(dialog).getByRole("button", { name: "Remove passkey" }));
    await waitFor(() =>
      expect(server.calls.find((call) => call.method === "deletePasskey")?.args).toEqual([
        "pk_shared",
        ["dev_phone", "dev_laptop"],
      ]),
    );
    expect(screen.queryByText("Shared passkey")).toBeNull();
    expect(screen.getByText("Passkey removed. Signed-in devices stay signed in.")).toBeTruthy();
  });

  it("keeps a direct passkey removal open after a conflict", async () => {
    const server = serverWithBot();
    server.devices = [phone, { ...laptop, revokedAt: null }];
    server.passkeys = [
      {
        id: "pk_shared",
        name: "Shared passkey",
        createdAt: 1,
        lastUsedAt: null,
        deviceId: "dev_phone",
        usedBy: [
          { deviceId: "dev_phone", label: "Phone" },
          { deviceId: "dev_laptop", label: "Laptop" },
        ],
        unknownUse: false,
      },
    ];
    server.config.passkeyRemovalConflict = true;
    const { user } = renderLive(server);
    await waitReady();
    await openDevices(user);

    await user.click(
      within(screen.getByText("Shared passkey").closest(".item") as HTMLElement).getByRole(
        "button",
        { name: "Remove" },
      ),
    );
    const dialog = await screen.findByRole("dialog", { name: "Remove this passkey?" });
    await user.click(within(dialog).getByRole("button", { name: "Remove passkey" }));
    expect(
      await within(dialog).findByText(
        "Another device started using this passkey. Check the list and confirm again.",
      ),
    ).toBeTruthy();
    expect(server.passkeys).toHaveLength(1);
    expect(screen.queryByText("Passkey removed. Signed-in devices stay signed in.")).toBeNull();
  });

  it("reuses the device question when signing out the current device", async () => {
    const server = serverWithBot();
    server.devices = [phone, { ...laptop, revokedAt: null }];
    server.passkeys = [
      {
        id: "pk_phone",
        name: "Phone passkey",
        createdAt: 1,
        lastUsedAt: null,
        deviceId: "dev_phone",
        usedBy: [{ deviceId: "dev_phone", label: "Phone" }],
        unknownUse: false,
      },
    ];
    const { user } = renderLive(server);
    await waitReady();
    await openDevices(user);

    await user.click(screen.getByRole("button", { name: "Sign out" }));
    const dialog = await screen.findByRole("dialog", { name: "Sign out this device?" });
    expect(within(dialog).getByText("Phone passkey")).toBeTruthy();
    expect(within(dialog).getByText(/sign in with a setup link or an invite link/)).toBeTruthy();
    await user.click(within(dialog).getByRole("button", { name: "Sign out only" }));
    await waitFor(() =>
      expect(server.calls.find((call) => call.method === "logout")?.args).toEqual([
        { passkeys: "keep" },
      ]),
    );
    await screen.findByText("Sign in to tinybots");
  });
});
