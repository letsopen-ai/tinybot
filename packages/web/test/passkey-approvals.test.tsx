// The browser half of passkey approvals. The Hub half, which decides, is in
// packages/cloud/test/passkey-approvals.test.ts.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import {
  browserSupportsWebAuthn,
  startAuthentication,
  startRegistration,
} from "@simplewebauthn/browser";
import {
  approvalArgumentsDigest,
  approvalSignaturePayload,
  type ApiApproval,
  type ApiApprovalProof,
  type ApprovalWindowMinutes,
} from "@tinybots/protocol";
import App from "../src/App";
import { approvalWindowEndsAt, dropApprovalKey } from "../src/lib/approve";
import { LiveApiError } from "../src/lib/live";
import { createAppStore, type AppStore } from "../src/lib/store";
import { FakeLiveServer } from "./fake-live";

vi.mock("@simplewebauthn/browser", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@simplewebauthn/browser")>()),
  browserSupportsWebAuthn: vi.fn(() => true),
  platformAuthenticatorIsAvailable: vi.fn(async () => true),
  startAuthentication: vi.fn(async () => ({ id: "credential-id" })),
  startRegistration: vi.fn(async () => ({ id: "new-credential" })),
}));

const DEVICE = "dev_self";
const MAC =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 Version/18.0 Safari/605.1.15";
const stores: AppStore[] = [];

beforeEach(() => {
  vi.mocked(browserSupportsWebAuthn).mockReturnValue(true);
  vi.mocked(startAuthentication).mockClear();
  vi.spyOn(navigator, "userAgent", "get").mockReturnValue(MAC);
});

afterEach(() => {
  for (const store of stores.splice(0)) store.destroy();
  dropApprovalKey();
  vi.restoreAllMocks();
  vi.useRealTimers();
  localStorage.clear();
  sessionStorage.clear();
});

function approval(id: string, args: Record<string, unknown> = { to: "a@example.com" }): ApiApproval {
  return {
    id,
    runId: `run_${id}`,
    botId: "bot_1",
    sessionId: "sess_1",
    connectorId: "conn_1",
    connectorName: "Mail",
    toolName: `send_${id}`,
    arguments: args,
    status: "pending",
    createdAt: Date.now(),
    expiresAt: Date.now() + 86_400_000,
    resolvedAt: null,
    decision: null,
  } as unknown as ApiApproval;
}

function setup(windowMinutes: ApprovalWindowMinutes, ids = ["one", "two"]) {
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
  server.approvalDevice = { id: DEVICE, approvalWindowMinutes: windowMinutes };
  server.passkeys = [{ id: "pk_1", name: "Mac", createdAt: 1, lastUsedAt: null }];
  for (const id of ids) server.approvals.set(id, approval(id));
  return server;
}

function open(server: FakeLiveServer) {
  const store = createAppStore({
    transport: server,
    storage: { getItem: () => null, setItem() {}, removeItem() {} },
  });
  stores.push(store);
  return store;
}

async function ready(store: AppStore): Promise<void> {
  await waitFor(() => expect(store.getState().auth).toBe("ready"));
}

function calls(server: FakeLiveServer, method: string): unknown[][] {
  return server.calls.filter((call) => call.method === method).map((call) => call.args);
}

function prompts(): number {
  return vi.mocked(startAuthentication).mock.calls.length;
}

function closePromptOnce(): void {
  vi.mocked(startAuthentication).mockRejectedValueOnce(
    Object.assign(new Error("closed"), { name: "NotAllowedError" }),
  );
}

describe("approving with a window", () => {
  it("asks once, then signs exactly what each card shows", async () => {
    const server = setup(5);
    const store = open(server);
    await ready(store);
    expect(await store.decideApproval("bot_1", "one", "allow_once")).toBeNull();
    expect(await store.decideApproval("bot_1", "two", "always_allow")).toBeNull();
    expect(prompts()).toBe(1);

    const [publicKey, minutes] = calls(server, "beginApprovalWindow")[0] as [string, number];
    expect(minutes).toBe(5);
    const bytes = (text: string) =>
      Uint8Array.from(atob(text.replace(/-/g, "+").replace(/_/g, "/")), (c) => c.charCodeAt(0));
    const key = await crypto.subtle.importKey(
      "raw",
      bytes(publicKey),
      { name: "ECDSA", namedCurve: "P-256" },
      false,
      ["verify"],
    );
    for (const [, approvalId, decision, proof] of calls(server, "decideApproval") as Array<
      [string, string, "allow_once" | "always_allow", ApiApprovalProof & { type: "delegation" }]
    >) {
      expect(proof.type).toBe("delegation");
      const verify = async (deviceId: string) =>
        crypto.subtle.verify(
          { name: "ECDSA", hash: "SHA-256" },
          key,
          bytes(proof.signature),
          approvalSignaturePayload({
            approvalId,
            decision,
            argumentsDigest: await approvalArgumentsDigest({ to: "a@example.com" }),
            delegationId: proof.delegationId,
            deviceId,
          }),
        );
      expect(await verify(DEVICE)).toBe(true);
      expect(await verify("dev_other")).toBe(false);
    }
  });

  it("uses one prompt for two answers given while it is open", async () => {
    const server = setup(5);
    const store = open(server);
    await ready(store);
    await Promise.all([
      store.decideApproval("bot_1", "one", "allow_once"),
      store.decideApproval("bot_1", "two", "allow_once"),
    ]);
    expect(prompts()).toBe(1);
    expect([...server.approvals.values()].map((entry) => entry.status)).toEqual([
      "approved",
      "approved",
    ]);
  });

  it("keeps the key non-extractable and out of every place that outlives the page", async () => {
    const generate = vi.spyOn(crypto.subtle, "generateKey");
    const setItem = vi.spyOn(Storage.prototype, "setItem");
    const cookie = vi.spyOn(document, "cookie", "set");
    const posted = vi.spyOn(window, "postMessage");
    const logs = (["log", "info", "warn", "error", "debug"] as const).map((level) =>
      vi.spyOn(console, level).mockImplementation(() => undefined),
    );
    const database = vi.fn();
    const channel = vi.fn();
    vi.stubGlobal("indexedDB", { open: database });
    vi.stubGlobal("BroadcastChannel", channel);
    const saved = vi.fn();
    const server = setup(5);
    const store = createAppStore({
      transport: server,
      storage: { getItem: () => null, setItem: saved, removeItem() {} },
    });
    stores.push(store);
    await ready(store);
    await store.decideApproval("bot_1", "one", "allow_once");

    expect(generate).toHaveBeenCalledOnce();
    expect(generate.mock.calls[0]![1]).toBe(false);
    const pair = (await generate.mock.results[0]!.value) as CryptoKeyPair;
    expect(pair.privateKey.extractable).toBe(false);
    for (const format of ["pkcs8", "jwk"] as const) {
      await expect(crypto.subtle.exportKey(format, pair.privateKey)).rejects.toThrow();
    }

    expect(database).not.toHaveBeenCalled();
    expect(channel).not.toHaveBeenCalled();
    expect(posted).not.toHaveBeenCalled();
    for (const log of logs) expect(log).not.toHaveBeenCalled();
    const { delegationId, signature } = (calls(server, "decideApproval")[0]![3] ??
      {}) as ApiApprovalProof & { type: "delegation" };
    const kept = JSON.stringify([
      setItem.mock.calls,
      saved.mock.calls,
      cookie.mock.calls,
      { ...localStorage },
      { ...sessionStorage },
      store.getState(),
    ]);
    expect(kept).not.toContain(delegationId);
    expect(kept).not.toContain(signature);
    // The private key itself is never handed to the transport.
    const sent = server.calls.flatMap((call) => call.args);
    expect(sent.some((value) => value instanceof CryptoKey)).toBe(false);
    vi.unstubAllGlobals();
  });

  it("loses the key with the page, so the next approval asks again", async () => {
    const store = open(setup(5));
    await ready(store);
    await store.decideApproval("bot_1", "one", "allow_once");
    expect(approvalWindowEndsAt()).not.toBeNull();
    vi.resetModules();
    const reloaded = await import("../src/lib/approve");
    expect(reloaded.approvalWindowEndsAt()).toBeNull();
  });

  it.each([
    ["signing out", (store: AppStore) => store.logout()],
    ["changing the setting", (store: AppStore) => store.setApprovalWindow(0)],
    ["removing a passkey", (store: AppStore) => store.removePasskey("pk_1")],
    ["closing the app", async (store: AppStore) => store.destroy()],
  ])("drops the key on %s", async (_name, act) => {
    const store = open(setup(5));
    await ready(store);
    await store.decideApproval("bot_1", "one", "allow_once");
    expect(approvalWindowEndsAt()).not.toBeNull();
    await act(store);
    expect(approvalWindowEndsAt()).toBeNull();
  });

  it("drops the key when a request finds the sign-in gone", async () => {
    const server = setup(5);
    const store = open(server);
    await ready(store);
    await store.decideApproval("bot_1", "one", "allow_once");
    server.config.auth401 = true;
    await store.loadDevices();
    expect(approvalWindowEndsAt()).toBeNull();
  });

  it("drops the key when the window ends and asks again after", async () => {
    const store = open(setup(5));
    await ready(store);
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    await store.decideApproval("bot_1", "one", "allow_once");
    vi.advanceTimersByTime(5 * 60_000 - 2000);
    expect(approvalWindowEndsAt()).not.toBeNull();
    vi.advanceTimersByTime(3000);
    expect(approvalWindowEndsAt()).toBeNull();
    await store.decideApproval("bot_1", "two", "allow_once");
    expect(prompts()).toBe(2);
  });

  it("keeps nothing when the owner signs out while the prompt is open", async () => {
    const store = open(setup(5));
    await ready(store);
    let finish: () => void = () => {};
    vi.mocked(startAuthentication).mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = () => resolve({ id: "credential-id" } as never);
        }),
    );
    const answer = store.decideApproval("bot_1", "one", "allow_once");
    await waitFor(() => expect(prompts()).toBe(1));
    dropApprovalKey();
    closePromptOnce();
    finish();
    await answer;
    expect(approvalWindowEndsAt()).toBeNull();
  });

  it("drops the key as soon as the Hub no longer lists its window", async () => {
    const server = setup(5);
    const store = open(server);
    await ready(store);
    await store.decideApproval("bot_1", "one", "allow_once");
    const { delegationId } = calls(server, "decideApproval")[0]![3] as { delegationId: string };
    server.approvalDevice = {
      id: DEVICE,
      approvalWindowMinutes: 5,
      windowIds: [delegationId],
    };
    await store.loadPasskeys();
    expect(approvalWindowEndsAt()).not.toBeNull();

    // Another device removed the passkey behind it.
    server.approvalDevice = { ...server.approvalDevice, windowIds: [] };
    await store.loadPasskeys();
    expect(approvalWindowEndsAt()).toBeNull();
  });

  it("keeps a window that opened while the list was still loading", async () => {
    const server = setup(5);
    server.approvalDevice = { id: DEVICE, approvalWindowMinutes: 5, windowIds: [] };
    const store = open(server);
    await ready(store);
    let answer = () => {};
    server.config.listPasskeysWait = new Promise<void>((resolve) => (answer = resolve));
    const loading = store.loadPasskeys();
    await new Promise((resolve) => setTimeout(resolve, 5));
    await store.decideApproval("bot_1", "one", "allow_once");
    answer();
    await loading;
    expect(approvalWindowEndsAt()).not.toBeNull();
  });

  it("asks once more when the Hub says the window is gone", async () => {
    const server = setup(5);
    const store = open(server);
    await ready(store);
    await store.decideApproval("bot_1", "one", "allow_once");
    vi.spyOn(server, "decideApproval").mockImplementationOnce(async () => {
      throw new LiveApiError(403, "approval_delegation_invalid", "ended");
    });
    expect(await store.decideApproval("bot_1", "two", "allow_once")).toBeNull();
    expect(prompts()).toBe(2);
    expect(server.approvals.get("two")!.status).toBe("approved");
  });
});

describe("approving with the passkey every time", () => {
  it("asks for each one and never makes a key", async () => {
    const generate = vi.spyOn(crypto.subtle, "generateKey");
    const server = setup(0);
    const store = open(server);
    await ready(store);
    await store.decideApproval("bot_1", "one", "allow_once");
    await store.decideApproval("bot_1", "two", "allow_once");
    expect(prompts()).toBe(2);
    expect(generate).not.toHaveBeenCalled();
    expect(approvalWindowEndsAt()).toBeNull();
    expect(calls(server, "beginApprovalWindow")).toEqual([]);
    expect(calls(server, "beginApproval")[0]).toEqual([
      "bot_1",
      "one",
      "allow_once",
      await approvalArgumentsDigest({ to: "a@example.com" }),
    ]);
    expect(calls(server, "decideApproval")[0]![3]).toMatchObject({ type: "passkey" });
  });

  it("denies without a prompt or a proof", async () => {
    const server = setup(5);
    const store = open(server);
    await ready(store);
    await store.decideApproval("bot_1", "one", "deny");
    expect(prompts()).toBe(0);
    expect(calls(server, "decideApproval")).toEqual([["bot_1", "one", "deny", undefined]]);
  });
});

describe("approval cards", () => {
  async function showCards(server: FakeLiveServer) {
    const store = open(server);
    const user = userEvent.setup();
    render(<App store={store} />);
    const card = await screen.findByRole("region", { name: "Approval for Mail send_one" });
    return { store, user, card };
  }

  it("says when the passkey is needed, counts the window down, and names the device", async () => {
    const server = setup(5);
    const { user, card } = await showCards(server);
    expect(within(card).getByText("Needs your passkey")).toBeTruthy();
    const allowed = server.approvals.get("one")!;
    allowed.decidedBy = { deviceId: DEVICE, label: "Safari on Mac", proof: "delegation" };
    await user.click(within(card).getByRole("button", { name: "Allow once" }));
    expect(await screen.findByText("Allowed once, from this Mac")).toBeTruthy();
    const other = screen.getByRole("region", { name: "Approval for Mail send_two" });
    expect(within(other).getByText(/No passkey needed on this Mac for/).textContent).toMatch(
      /for (5:00|4:5\d)$/,
    );
    act(() => dropApprovalKey());
    expect(within(other).getByText("Needs your passkey")).toBeTruthy();
  });

  it("names the other device when it answered", async () => {
    const server = setup(5, ["one"]);
    Object.assign(server.approvals.get("one")!, {
      decidedBy: { deviceId: "dev_phone", label: "Safari on iPhone", proof: "passkey" },
    });
    const { user, card } = await showCards(server);
    await user.click(within(card).getByRole("button", { name: "Allow once" }));
    expect(await screen.findByText("Allowed once, from Safari on iPhone")).toBeTruthy();
  });

  it("stays pending with a clear message when the prompt is closed", async () => {
    const server = setup(5, ["one"]);
    const { user, card } = await showCards(server);
    closePromptOnce();
    await user.click(within(card).getByRole("button", { name: "Allow once" }));
    expect((await within(card).findByRole("alert")).textContent).toBe(
      "The passkey check was closed or timed out. Nothing was allowed; this still waits for you.",
    );
    expect(server.approvals.get("one")!.status).toBe("pending");
    expect(calls(server, "decideApproval")).toEqual([]);
    await user.click(within(card).getByRole("button", { name: "Allow once" }));
    await waitFor(() => expect(server.approvals.get("one")!.status).toBe("approved"));
  });

  it("says why an allow from before passkeys did not run", async () => {
    const server = setup(5, ["one"]);
    server.approvals.set("one", {
      ...approval("one"),
      status: "cancelled",
      decision: "allow_once",
      closedReason: "before-passkeys",
    });
    render(<App store={open(server)} />);
    expect(await screen.findByText(/Allowed before passkeys, so it didn’t run/)).toBeTruthy();
  });

  it("says when the Hub does not accept the check", async () => {
    const server = setup(0, ["one"]);
    server.config.passkeyProofError = { status: 403, code: "approval_proof_invalid" };
    const { user, card } = await showCards(server);
    await user.click(within(card).getByRole("button", { name: "Allow once" }));
    expect((await within(card).findByRole("alert")).textContent).toMatch(
      /didn’t work\. Nothing was allowed/,
    );
  });
});

describe("approving from the Deck", () => {
  async function openInbox(server: FakeLiveServer) {
    server.inbox = [
      {
        type: "approval",
        id: "one",
        botId: "bot_1",
        sessionId: "sess_1",
        sessionTitle: "Hello",
        runId: "run_one",
        toolName: "send_one",
        connectorName: "Mail",
        createdAt: 5,
        expiresAt: Date.now() + 86_400_000,
      },
    ];
    const store = open(server);
    render(<App store={store} />);
    await screen.findByRole("log", { name: "Hello with Sunny" });
    act(() => store.openDeck("bot_1"));
    const inbox = await screen.findByRole("region", { name: "Inbox" });
    await within(inbox).findByRole("button", { name: "Allow once" });
    return { inbox: within(inbox), user: userEvent.setup() };
  }

  it("needs the same passkey proof as the chat card", async () => {
    const server = setup(0, ["one"]);
    const { inbox, user } = await openInbox(server);
    expect(inbox.getByText("Needs your passkey")).toBeTruthy();

    closePromptOnce();
    await user.click(inbox.getByRole("button", { name: "Allow once" }));
    expect((await inbox.findByRole("alert")).textContent).toMatch(/Nothing was allowed/);
    expect(calls(server, "decideApproval")).toHaveLength(0);
    expect(inbox.getByRole("heading", { name: "Send one in Mail?" })).toBeTruthy();

    await user.click(inbox.getByRole("button", { name: "Allow once" }));
    expect(await inbox.findByText("Allowed once")).toBeTruthy();
    expect(prompts()).toBe(2);
    const [, , decision, proof] = calls(server, "decideApproval")[0] as unknown[];
    expect(decision).toBe("allow_once");
    expect(proof).toMatchObject({ type: "passkey" });
  });

  it("shares the window with the chat, and denies without a passkey", async () => {
    const server = setup(5, ["one", "two"]);
    const { inbox, user } = await openInbox(server);
    const store = stores.at(-1)!;
    expect(await store.decideApproval("bot_1", "two", "allow_once")).toBeNull();
    expect(await inbox.findByText(/No passkey needed on this Mac/)).toBeTruthy();
    await user.click(inbox.getByRole("button", { name: "Deny" }));
    expect(await inbox.findByText("Denied")).toBeTruthy();
    expect(prompts()).toBe(1);
  });
});

describe("the passkey step after signing in", () => {
  function start(step: "add" | "recover" | "check", withBot = true) {
    const server = setup(5, []);
    server.passkeyStep = step;
    if (step === "add") server.passkeys = [];
    if (!withBot) {
      server.bots = [];
      server.sessions.clear();
    }
    const store = open(server);
    const user = userEvent.setup();
    render(<App store={store} />);
    return { server, store, user };
  }

  it("comes before the first bot, cannot be skipped, and says what is next", async () => {
    const { server, user } = start("add", false);
    await screen.findByRole("heading", { name: "Add your passkey" });
    expect(screen.queryByText("Name your first bot")).toBeNull();
    expect(screen.queryByRole("button", { name: /later|skip|not now|anyway/i })).toBeNull();
    await user.click(await screen.findByRole("button", { name: "Add passkey with Touch ID" }));
    await screen.findByRole("heading", { name: "Passkey added" });
    expect(screen.getByText("You can approve from any device that has it.")).toBeTruthy();
    expect(server.passkeys).toHaveLength(1);
    await user.click(screen.getByRole("button", { name: "Create your first bot" }));
    await screen.findByText("Name your first bot");
  });

  it("meets an owner who already has bots on their next open", async () => {
    const { user } = start("add");
    await user.click(await screen.findByRole("button", { name: /Add passkey/ }));
    await user.click(await screen.findByRole("button", { name: "Open tinybots" }));
    await screen.findByRole("button", { name: /App settings/ });
  });

  it("offers other ways after a closed prompt instead of a dead end", async () => {
    vi.mocked(startRegistration).mockRejectedValueOnce(
      Object.assign(new Error("closed"), { name: "NotAllowedError" }),
    );
    const { user } = start("add");
    await user.click(await screen.findByRole("button", { name: /Add passkey/ }));
    expect((await screen.findByRole("alert")).textContent).toContain("cancelled or timed out");
    await user.click(screen.getByRole("button", { name: "Get a link for another device" }));
    await screen.findByText("https://hub.example.test/invite#invite-code");
  });

  it("says plainly when the browser has no passkeys and opens once one exists", async () => {
    vi.mocked(browserSupportsWebAuthn).mockReturnValue(false);
    const { server, user } = start("add");
    await screen.findByRole("heading", { name: "This browser can’t add a passkey" });
    expect(screen.getByText(/on your phone or in another browser. A security key/)).toBeTruthy();
    expect(screen.getByRole("button", { name: "Get a link for another device" })).toBeTruthy();
    server.passkeyStep = null; // Added on the phone.
    await user.click(screen.getByRole("button", { name: "I added it, check again" }));
    await screen.findByRole("button", { name: /App settings/ });
  });

  it("lets a browser without passkeys in when another device can approve", async () => {
    vi.mocked(browserSupportsWebAuthn).mockReturnValue(false);
    const { user } = start("check");
    await screen.findByRole("heading", { name: "This browser can’t use passkeys" });
    await user.click(screen.getByRole("button", { name: "Open tinybots" }));
    await screen.findByRole("button", { name: /App settings/ });
  });

  it("asks an invited device for a passkey it has, then offers to add one here", async () => {
    const { server, user } = start("check");
    closePromptOnce();
    await user.click(await screen.findByRole("button", { name: "Use my passkey" }));
    await screen.findByRole("button", { name: "Open tinybots anyway" });
    await user.click(screen.getByRole("button", { name: "Use my passkey" }));
    await screen.findByRole("heading", { name: "Your passkey works here" });
    server.passkeyConfirm = true;
    await user.click(screen.getByRole("button", { name: "Also add one on this Mac" }));
    await screen.findByRole("heading", { name: "One more tap" });
    expect(server.passkeys).toHaveLength(1);
    await user.click(screen.getByRole("button", { name: "Confirm with a passkey you have" }));
    await screen.findByRole("heading", { name: "Passkey added" });
    expect(server.passkeys).toHaveLength(2);
  });

  it("lets a setup link add a new passkey or use an old one", async () => {
    const { user } = start("recover");
    await screen.findByRole("heading", { name: "Add a new passkey" });
    await user.click(screen.getByRole("button", { name: "I still have a passkey" }));
    await screen.findByRole("heading", { name: "Check your passkey" });
    await user.click(screen.getByRole("button", { name: "I lost it, add a new one" }));
    await user.click(await screen.findByRole("button", { name: /Add passkey/ }));
    await screen.findByRole("heading", { name: "Passkey added" });
  });
});

describe("the setting for this device", () => {
  async function openSettings(server: FakeLiveServer) {
    const store = open(server);
    const user = userEvent.setup();
    render(<App store={store} />);
    await user.click(await screen.findByRole("button", { name: "App settings" }));
    await user.click(await screen.findByRole("button", { name: /Sign-in & security/ }));
    const group = await screen.findByRole("radiogroup", {
      name: "Ask for my passkey on this Mac",
    });
    return { store, user, group };
  }

  it("offers three choices and changes only after a passkey check", async () => {
    const server = setup(5, []);
    const { store, user, group } = await openSettings(server);
    expect(within(group).getAllByRole("radio")).toHaveLength(3);
    const choice = (name: string) => within(group).getByRole<HTMLInputElement>("radio", { name });
    expect(choice("Once every 5 minutes").checked).toBe(true);

    closePromptOnce();
    await user.click(choice("Every time"));
    expect((await screen.findByRole("alert")).textContent).toContain("Nothing changed.");
    expect(choice("Once every 5 minutes").checked).toBe(true);
    expect(calls(server, "applyPasskeyChange")).toEqual([]);

    await user.click(choice("Once every 15 minutes"));
    await waitFor(() => expect(choice("Once every 15 minutes").checked).toBe(true));
    expect(store.getState().approvalDevice?.approvalWindowMinutes).toBe(15);
    expect(calls(server, "beginPasskeyChange").at(-1)).toEqual([
      { kind: "approval-window", minutes: 15 },
    ]);
  });

  it("adds a second passkey only after an existing one says yes", async () => {
    const server = setup(5, []);
    server.passkeyConfirm = true;
    const { user } = await openSettings(server);
    await user.click(screen.getByRole("button", { name: "Add passkey" }));
    const confirm = await screen.findByRole("button", { name: "Confirm with a passkey you have" });
    closePromptOnce();
    await user.click(confirm);
    expect((await screen.findByRole("alert")).textContent).toContain("not saved yet");
    expect(server.passkeys).toHaveLength(1);
    await user.click(screen.getByRole("button", { name: "Confirm with a passkey you have" }));
    await screen.findByText(/Passkey added\. It also works/);
    expect(server.passkeys).toHaveLength(2);
  });
});
