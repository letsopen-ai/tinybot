import { afterEach, describe, expect, it, vi } from "vitest";
import { _browserSupportsWebAuthnInternals } from "@simplewebauthn/browser";
import { LiveApiError } from "../src/lib/live";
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
    expect(message).toContain(
      "Passkey sign-in was cancelled or timed out. Try again, or use your setup or invite link below.",
    );
    expect(message).toContain("NotAllowedError: The operation either timed out or was not allowed.");
    expect(server.calls.some((call) => call.method === "beginPasskeySignIn")).toBe(true);
    expect(server.calls.some((call) => call.method === "finishPasskeySignIn")).toBe(false);
  });

  it("shows the cancelled/timeout message when navigator.credentials.create throws NotAllowedError", async () => {
    rejectWithNotAllowed();
    const server = new FakeLiveServer();
    const store = createAppStore({ transport: server, storage: memoryStorage() });
    stores.push(store);
    await waitFor(() => store.getState().auth === "ready");

    const result = await store.addPasskey("Test passkey");
    const message = result.status === "failed" ? result.message : "";
    expect(message).toContain(
      "Passkey setup was cancelled or timed out. Try again when you are ready.",
    );
    expect(message).toContain("NotAllowedError: The operation either timed out or was not allowed.");
    expect(server.calls.some((call) => call.method === "beginPasskeyRegistration")).toBe(true);
    expect(server.calls.some((call) => call.method === "finishPasskeyRegistration")).toBe(false);
  });
});

describe("a passkey id that cannot be used", () => {
  it.each([
    ["passkey_removed", "That passkey was removed less than 7 days ago. Bring it back with Undo"],
    ["passkey_exists", "That passkey is already in your list."],
  ])("says why when adding one: %s", async (code, text) => {
    _browserSupportsWebAuthnInternals.stubThis = () => true;
    const server = new FakeLiveServer();
    server.beginPasskeyRegistration = async () => {
      throw new LiveApiError(409, code, code);
    };
    const store = createAppStore({ transport: server, storage: memoryStorage() });
    stores.push(store);
    await waitFor(() => store.getState().auth === "ready");
    const result = await store.addPasskey("Mine");
    expect(result.status === "failed" ? result.message : "").toContain(text);
  });

  it("has its own words when Undo cannot bring one back", async () => {
    const server = new FakeLiveServer();
    server.beginPasskeyChange = async () => {
      throw new LiveApiError(409, "passkey_exists", "passkey_exists");
    };
    const store = createAppStore({ transport: server, storage: memoryStorage() });
    stores.push(store);
    await waitFor(() => store.getState().auth === "ready");
    expect(await store.undoPasskeyNotice({
        id: "pke_1",
        kind: "removed",
        at: 1,
        device: { id: "d", label: "Mac", current: true },
        passkeyName: "Mine",
        recovery: false,
        undo: "ready",
      })).toMatch(
      /can’t come back while another passkey uses the same id/,
    );
  });
});

describe("passkey timeout and abort handling", () => {
  it("shows a timeout message when navigator.credentials.get never settles", async () => {
    vi.useFakeTimers();
    try {
      _browserSupportsWebAuthnInternals.stubThis = () => true;
      Object.defineProperty(navigator, "credentials", {
        configurable: true,
        value: {
          get: () => new Promise(() => undefined),
          create: () => new Promise(() => undefined),
        },
      });
      const server = new FakeLiveServer();
      server.config.auth401 = true;
      const store = createAppStore({ transport: server, storage: memoryStorage() });
      stores.push(store);
      await vi.waitFor(() => expect(store.getState().auth).toBe("signin"));

      const pending = store.signInWithPasskey();
      await vi.advanceTimersByTimeAsync(5);
      await vi.advanceTimersByTimeAsync(75_000);
      const message = await pending;
      expect(message).toContain("Passkey sign-in timed out before the passkey prompt completed.");
      expect(message).toContain("TimeoutError");
      expect(server.calls.some((call) => call.method === "finishPasskeySignIn")).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });

  it("keeps discoverable sign-in options and default mediation on navigator.credentials.get", async () => {
    _browserSupportsWebAuthnInternals.stubThis = () => true;
    let received: CredentialRequestOptions | undefined;
    Object.defineProperty(navigator, "credentials", {
      configurable: true,
      value: {
        async get(options: CredentialRequestOptions) {
          received = options;
          throw new DOMException("cancelled", "NotAllowedError");
        },
      },
    });
    const server = new FakeLiveServer();
    server.config.auth401 = true;
    const store = createAppStore({ transport: server, storage: memoryStorage() });
    stores.push(store);
    await waitFor(() => store.getState().auth === "signin");

    await store.signInWithPasskey();
    expect(received?.mediation).toBeUndefined();
    expect(received?.signal).toBeInstanceOf(AbortSignal);
    expect(received?.publicKey?.rpId).toBe("hub.example.test");
    expect(received?.publicKey?.userVerification).toBe("required");
    expect(received?.publicKey?.allowCredentials).toBeUndefined();
    expect(received?.publicKey?.challenge).toBeInstanceOf(ArrayBuffer);
  });

  it("treats a plain AbortError as a cancelled prompt", async () => {
    _browserSupportsWebAuthnInternals.stubThis = () => true;
    Object.defineProperty(navigator, "credentials", {
      configurable: true,
      value: {
        async get() {
          throw new DOMException("The request was aborted.", "AbortError");
        },
      },
    });
    const server = new FakeLiveServer();
    server.config.auth401 = true;
    const store = createAppStore({ transport: server, storage: memoryStorage() });
    stores.push(store);
    await waitFor(() => store.getState().auth === "signin");

    const message = await store.signInWithPasskey();
    expect(message).toContain("Passkey sign-in was cancelled or timed out.");
    expect(message).toContain("AbortError: The request was aborted.");
  });
});
