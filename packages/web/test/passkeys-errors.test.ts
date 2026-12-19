import { afterEach, describe, expect, it } from "vitest";
import { _browserSupportsWebAuthnInternals } from "@simplewebauthn/browser";
import { createAppStore, type AppStore } from "../src/lib/store";
import { FakeLiveServer } from "./fake-live";

const stores: AppStore[] = [];
const originalCredentials = Object.getOwnPropertyDescriptor(navigator, "credentials");
const originalStub = _browserSupportsWebAuthnInternals.stubThis;

afterEach(() => {
  for (const store of stores.splice(0)) store.destroy();
  _browserSupportsWebAuthnInternals.stubThis = originalStub;
  if (originalCredentials) {
    Object.defineProperty(navigator, "credentials", originalCredentials);
  } else {
    delete (navigator as unknown as { credentials?: unknown }).credentials;
  }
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

function rejectWithNotAllowed(): void {
  _browserSupportsWebAuthnInternals.stubThis = () => true;
  Object.defineProperty(navigator, "credentials", {
    configurable: true,
    value: {
      async get() {
        throw new DOMException(
          "The operation either timed out or was not allowed.",
          "NotAllowedError",
        );
      },
      async create() {
        throw new DOMException(
          "The operation either timed out or was not allowed.",
          "NotAllowedError",
        );
      },
    },
  });
}

async function waitFor(predicate: () => boolean, timeoutMs = 1500): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return;
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  throw new Error("condition not met");
}

describe("passkey cancellation from the real browser library", () => {
  it("shows the cancelled/timeout message when navigator.credentials.get throws NotAllowedError", async () => {
    rejectWithNotAllowed();
    const server = new FakeLiveServer();
    server.config.auth401 = true;
    const store = createAppStore({ transport: server, storage: memoryStorage() });
    stores.push(store);
    await waitFor(() => store.getState().auth === "signin");

    const message = await store.signInWithPasskey();
    expect(message).toBe(
      "Passkey sign-in was cancelled or timed out. Try again, or use your setup or invite link below.",
    );
    expect(server.calls.some((call) => call.method === "beginPasskeySignIn")).toBe(true);
    expect(server.calls.some((call) => call.method === "finishPasskeySignIn")).toBe(false);
  });

  it("shows the cancelled/timeout message when navigator.credentials.create throws NotAllowedError", async () => {
    rejectWithNotAllowed();
    const server = new FakeLiveServer();
    const store = createAppStore({ transport: server, storage: memoryStorage() });
    stores.push(store);
    await waitFor(() => store.getState().auth === "ready");

    const message = await store.addPasskey("Test passkey");
    expect(message).toBe(
      "Passkey setup was cancelled or timed out. Try again when you are ready.",
    );
    expect(server.calls.some((call) => call.method === "beginPasskeyRegistration")).toBe(true);
    expect(server.calls.some((call) => call.method === "finishPasskeyRegistration")).toBe(false);
  });
});
