import { afterEach, describe, expect, it, vi } from "vitest";
import { currentBrowserPushEndpoint, subscribeBrowserPush } from "../src/lib/push";

function base64Url(bytes: Uint8Array): string {
  return btoa(String.fromCharCode(...bytes))
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/g, "");
}

function applicationKey(last: number): Uint8Array<ArrayBuffer> {
  const bytes = new Uint8Array(65);
  bytes[0] = 4;
  bytes[64] = last;
  return bytes;
}

function installBrowser(input: {
  existingKey: Uint8Array<ArrayBuffer> | null;
  sameKey?: boolean;
}) {
  const currentKey = applicationKey(1);
  const subscribedKey = input.sameKey ? currentKey : applicationKey(2);
  const existing = input.existingKey
    ? {
        endpoint: "https://push.example.test/old",
        options: {
          userVisibleOnly: true,
          applicationServerKey: input.existingKey,
        },
        unsubscribe: vi.fn(async () => true),
        toJSON: () => ({
          endpoint: "https://push.example.test/old",
          expirationTime: null,
          keys: {
            p256dh: base64Url(applicationKey(4)),
            auth: base64Url(new Uint8Array(16)),
          },
        }),
      }
    : null;
  const fresh = {
    endpoint: "https://push.example.test/new",
    toJSON: () => ({
      endpoint: "https://push.example.test/new",
      expirationTime: null,
      keys: {
        p256dh: base64Url(applicationKey(3)),
        auth: base64Url(new Uint8Array(16)),
      },
    }),
  };
  const subscribe = vi.fn(async () => fresh);
  const registration = {
    pushManager: {
      getSubscription: async () => existing,
      subscribe,
    },
  };
  class FakeNotification {
    static permission: NotificationPermission = "granted";
    static requestPermission = async () => "granted" as NotificationPermission;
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
    },
  });
  return {
    publicKey: base64Url(currentKey),
    currentKey,
    subscribedKey,
    existing,
    subscribe,
  };
}

afterEach(() => {
  Reflect.deleteProperty(window, "Notification");
  Reflect.deleteProperty(window, "PushManager");
  Reflect.deleteProperty(navigator, "serviceWorker");
});

describe("browser push subscription", () => {
  it("replaces a subscription made with another server key", async () => {
    const browser = installBrowser({ existingKey: applicationKey(2) });
    const result = await subscribeBrowserPush(browser.publicKey);
    expect("subscription" in result).toBe(true);
    if (!("subscription" in result)) throw new Error(result.error);
    expect(browser.existing?.unsubscribe).toHaveBeenCalledTimes(1);
    expect(browser.subscribe).toHaveBeenCalledTimes(1);
    expect(result.subscription.endpoint).toBe("https://push.example.test/new");
  });

  it("does not wait for a service worker before the first subscription", async () => {
    Object.defineProperty(navigator, "serviceWorker", {
      configurable: true,
      value: {
        getRegistration: async () => null,
        ready: new Promise(() => undefined),
      },
    });
    await expect(currentBrowserPushEndpoint()).resolves.toBeNull();
  });

  it("keeps a subscription made with the current server key", async () => {
    const browser = installBrowser({ existingKey: applicationKey(1), sameKey: true });
    const result = await subscribeBrowserPush(browser.publicKey);
    expect("subscription" in result).toBe(true);
    if (!("subscription" in result)) throw new Error(result.error);
    expect(browser.existing?.unsubscribe).not.toHaveBeenCalled();
    expect(browser.subscribe).not.toHaveBeenCalled();
    expect(result.subscription.endpoint).toBe("https://push.example.test/old");
  });
});
