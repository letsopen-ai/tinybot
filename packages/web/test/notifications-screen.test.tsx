import { afterEach, describe, expect, it } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { AppStoreContext } from "../src/lib/AppContext";
import { createAppStore, type AppStore } from "../src/lib/store";
import { NotificationsScreen } from "../src/components/screens/NotificationsScreen";
import { FakeLiveServer } from "./fake-live";

const stores: AppStore[] = [];

afterEach(() => {
  for (const store of stores.splice(0)) store.destroy();
  localStorage.clear();
  Reflect.deleteProperty(window, "Notification");
  Reflect.deleteProperty(window, "PushManager");
  Reflect.deleteProperty(navigator, "serviceWorker");
  Reflect.deleteProperty(navigator, "userAgent");
  Reflect.deleteProperty(navigator, "platform");
  Reflect.deleteProperty(navigator, "maxTouchPoints");
  Reflect.deleteProperty(navigator, "standalone");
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
  server.sessions.set("bot_1", [
    { id: "sess_1", botId: "bot_1", title: "Chat", lastOpenedAt: 1, createdAt: 1, updatedAt: 1 },
  ]);
  server.messages.set("sess_1", []);
  return server;
}

async function readyStore(server: FakeLiveServer): Promise<AppStore> {
  const store = createAppStore({ transport: server, storage: memoryStorage() });
  stores.push(store);
  await waitFor(() => store.getState().auth === "ready");
  return store;
}

async function renderScreen(server: FakeLiveServer) {
  const store = await readyStore(server);
  const user = userEvent.setup();
  const view = render(
    <AppStoreContext.Provider value={store}>
      <NotificationsScreen />
    </AppStoreContext.Provider>,
  );
  return { store, user, view };
}

function installSupportedBrowser(input: {
  permission: NotificationPermission;
  endpoint?: string | null;
  existingEndpoint?: string | null;
  existingKey?: Uint8Array<ArrayBuffer> | null;
}) {
  const endpoint = input.endpoint ?? "https://push.example.test/device";
  const subscription = {
    endpoint,
    toJSON: () => ({
      endpoint,
      expirationTime: null,
      keys: {
        p256dh:
          "BOr6m2xHfqg0jS8y0Xv8jV3oQe2xW1b4Q5f6Y7z8A9b0C1d2E3f4G5h6I7j8K9l0M1n2O3p4Q5r6S7t8U9v0W1x2Y3z4A5",
        auth: "AAAAAAAAAAAAAAAAAAAAAA",
      },
    }),
    options: {
      userVisibleOnly: true,
      applicationServerKey: input.existingKey ?? null,
    },
    unsubscribe: async () => true,
  };
  const existing =
    input.existingEndpoint === undefined || input.existingEndpoint === null
      ? null
      : { ...subscription, endpoint: input.existingEndpoint };
  const registration = {
    pushManager: {
      getSubscription: async () => existing,
      subscribe: async () => subscription,
    },
    getNotifications: async () => [],
  };
  class FakeNotification {
    static permission = input.permission;
    static requestPermission = async () => input.permission;
  }
  class FakePushManager {}
  Object.defineProperty(window, "Notification", {
    configurable: true,
    value: FakeNotification,
  });
  Object.defineProperty(window, "PushManager", {
    configurable: true,
    value: FakePushManager,
  });
  Object.defineProperty(navigator, "serviceWorker", {
    configurable: true,
    value: {
      register: async () => registration,
      ready: Promise.resolve(registration),
      getRegistration: async () => registration,
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
    },
  });
  return subscription;
}

describe("Notifications settings", () => {
  it("explains an unsupported browser", async () => {
    await renderScreen(serverWithBot());
    expect(await screen.findByText("Not supported in this browser")).toBeTruthy();
    expect(screen.queryByRole("switch", { name: /Notifications for this device/ })).toBeNull();
  });

  it("explains a browser where notifications are blocked", async () => {
    installSupportedBrowser({ permission: "denied" });
    await renderScreen(serverWithBot());
    expect(await screen.findByText("Blocked in this browser")).toBeTruthy();
    expect(screen.getByText(/Allow notifications for tinybots in browser settings/)).toBeTruthy();
  });

  it("tells iPhone and iPad owners to add tinybots to the Home Screen", async () => {
    Object.defineProperty(navigator, "userAgent", {
      configurable: true,
      value: "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X)",
    });
    Object.defineProperty(navigator, "platform", { configurable: true, value: "iPhone" });
    Object.defineProperty(navigator, "maxTouchPoints", { configurable: true, value: 5 });
    await renderScreen(serverWithBot());
    expect(await screen.findByText("Add tinybots to the Home Screen")).toBeTruthy();
    expect(
      screen.getByText(/notifications work only in the installed app/),
    ).toBeTruthy();
  });

  it("turns on only after the owner presses the switch, then sends a test", async () => {
    installSupportedBrowser({ permission: "granted" });
    const server = serverWithBot();
    const { user } = await renderScreen(server);
    expect(await screen.findByText("Off for this device")).toBeTruthy();
    const toggle = screen.getByRole("switch", { name: /Notifications for this device/ });
    expect(toggle.getAttribute("aria-checked")).toBe("false");
    expect(server.calls.some((call) => call.method === "getPushConfig")).toBe(true);

    await user.click(toggle);
    expect(await screen.findByText("On for this device")).toBeTruthy();
    expect(
      screen.getByText("You get approval alerts, plus routine and long-chat finish alerts when they are on."),
    ).toBeTruthy();
    expect(server.calls.some((call) => call.method === "savePushSubscription")).toBe(true);
    expect(screen.getByRole("button", { name: "Send a test" })).toBeTruthy();

    await user.click(screen.getByRole("button", { name: "Send a test" }));
    expect(await screen.findByText("Test notification sent.")).toBeTruthy();
    expect(server.calls.some((call) => call.method === "sendTestPush")).toBe(true);
  });

  it("turns routine and long-chat finish alerts off for every device", async () => {
    installSupportedBrowser({ permission: "granted" });
    const server = serverWithBot();
    const { user } = await renderScreen(server);
    const toggle = await screen.findByRole("switch", { name: "Routine and long-chat alerts" });
    expect(toggle.getAttribute("aria-checked")).toBe("true");
    await user.click(toggle);
    expect(await screen.findByText("Routine and long-chat alerts are off.")).toBeTruthy();
    expect(
      screen.getByRole("switch", { name: "Routine and long-chat alerts" }).getAttribute("aria-checked"),
    ).toBe("false");
    expect(server.calls.some((call) => call.method === "setRunNotifications" && call.args[0] === false)).toBe(true);
  });

  it("shows an existing device subscription as on and turns it off", async () => {
    const subscription = installSupportedBrowser({
      permission: "granted",
      existingEndpoint: "https://push.example.test/device",
    });
    const server = serverWithBot();
    server.pushSubscriptions = [
      {
        endpoint: subscription.endpoint,
        expirationTime: null,
        keys: {
          p256dh:
            "BOr6m2xHfqg0jS8y0Xv8jV3oQe2xW1b4Q5f6Y7z8A9b0C1d2E3f4G5h6I7j8K9l0M1n2O3p4Q5r6S7t8U9v0W1x2Y3z4A5",
          auth: "AAAAAAAAAAAAAAAAAAAAAA",
        },
      },
    ];
    const { user } = await renderScreen(server);
    expect(await screen.findByText("On for this device")).toBeTruthy();
    await user.click(screen.getByRole("switch", { name: /Notifications for this device/ }));
    expect(await screen.findByText("Off for this device")).toBeTruthy();
    expect(server.calls.some((call) => call.method === "deletePushSubscription")).toBe(true);
  });

  it("shows off when this browser lost its subscription", async () => {
    const subscription = installSupportedBrowser({
      permission: "granted",
      existingEndpoint: null,
    });
    const server = serverWithBot();
    server.pushSubscriptions = [
      {
        endpoint: subscription.endpoint,
        expirationTime: null,
        keys: {
          p256dh:
            "BOr6m2xHfqg0jS8y0Xv8jV3oQe2xW1b4Q5f6Y7z8A9b0C1d2E3f4G5h6I7j8K9l0M1n2O3p4Q5r6S7t8U9v0W1x2Y3z4A5",
          auth: "AAAAAAAAAAAAAAAAAAAAAA",
        },
      },
    ];
    await renderScreen(server);
    expect(await screen.findByText("Off for this device")).toBeTruthy();
  });

  it("shows off when this browser has a different subscription endpoint", async () => {
    installSupportedBrowser({
      permission: "granted",
      existingEndpoint: "https://push.example.test/another-browser",
    });
    const server = serverWithBot();
    server.pushSubscriptions = [
      {
        endpoint: "https://push.example.test/device",
        expirationTime: null,
        keys: {
          p256dh:
            "BOr6m2xHfqg0jS8y0Xv8jV3oQe2xW1b4Q5f6Y7z8A9b0C1d2E3f4G5h6I7j8K9l0M1n2O3p4Q5r6S7t8U9v0W1x2Y3z4A5",
          auth: "AAAAAAAAAAAAAAAAAAAAAA",
        },
      },
    ];
    await renderScreen(server);
    expect(await screen.findByText("Off for this device")).toBeTruthy();
  });
});
