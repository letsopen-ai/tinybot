// What the owner sees when a passkey changes on another device. Who may undo
// what is decided in packages/cloud/test/passkey-notices.test.ts.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { startAuthentication } from "@simplewebauthn/browser";
import type { ApiPasskeyNotice, ApiPasskeyUndo } from "@tinybots/protocol";
import App from "../src/App";
import { createAppStore, type AppStore } from "../src/lib/store";
import { FakeLiveServer } from "./fake-live";

vi.mock("@simplewebauthn/browser", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@simplewebauthn/browser")>()),
  browserSupportsWebAuthn: vi.fn(() => true),
  startAuthentication: vi.fn(async () => ({ id: "credential-id" })),
}));

const MAC =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 Version/18.0 Safari/605.1.15";
const stores: AppStore[] = [];

beforeEach(() => {
  vi.mocked(startAuthentication).mockClear();
  vi.spyOn(navigator, "userAgent", "get").mockReturnValue(MAC);
});

afterEach(() => {
  for (const store of stores.splice(0)) store.destroy();
  vi.restoreAllMocks();
});

function notice(change: Partial<ApiPasskeyNotice> = {}): ApiPasskeyNotice {
  return {
    id: "pke_1",
    kind: "added",
    at: Date.now(),
    device: { id: "dev_other", label: "Chrome on Windows", current: false },
    passkeyName: "Work key",
    recovery: false,
    undo: "ready",
    undoes: {
      passkeys: [{ id: "pk_work", name: "Work key" }],
      devices: [{ id: "dev_other", label: "Chrome on Windows", current: false }],
    },
    ...change,
  };
}

async function open(...notices: ApiPasskeyNotice[]) {
  const server = new FakeLiveServer();
  server.passkeys = [{ id: "pk_1", name: "Mac", createdAt: 1, lastUsedAt: null }];
  server.approvalDevice = { id: "dev_self", approvalWindowMinutes: 5 };
  server.passkeyNotices = notices;
  const store = createAppStore({
    transport: server,
    storage: { getItem: () => null, setItem() {}, removeItem() {} },
  });
  stores.push(store);
  render(<App store={store} />);
  await waitFor(() => expect(store.getState().auth).toBe("ready"));
  return { server, store, user: userEvent.setup() };
}

const button = (name: string | RegExp) => screen.getByRole("button", { name });
const calls = (server: FakeLiveServer, method: string) =>
  server.calls.filter((call) => call.method === method);

describe("passkey notices", () => {
  it("says what happened on the next open, one at a time", async () => {
    const { user } = await open(
      notice({ id: "pke_2", recovery: true }),
      notice({ kind: "setup-signin", passkeyName: null, recovery: true }),
    );
    expect(await screen.findByText("Passkey added")).toBeTruthy();
    expect(screen.getByText(/“Work key”, from “Chrome on Windows” with a setup link/)).toBeTruthy();
    expect(screen.getByText(/You see the list first/)).toBeTruthy();
    expect(screen.getByText("1 more")).toBeTruthy();
    await user.click(button("Dismiss"));
    expect(await screen.findByText("New sign-in with a setup link")).toBeTruthy();
    await user.click(button("Dismiss"));
    await waitFor(() => expect(screen.queryByRole("button", { name: "Dismiss" })).toBeNull());
    expect(startAuthentication).not.toHaveBeenCalled();
  });

  it("shows up while the app is open", async () => {
    const { server } = await open();
    expect(screen.queryByText("Passkey removed")).toBeNull();
    server.passkeyNotices = [notice({ kind: "removed" })];
    act(() => server.emitApp({ type: "passkeys.changed", at: Date.now() }));
    expect(await screen.findByText("Passkey removed")).toBeTruthy();
    expect(screen.getByText("Not you? Undo brings it back.")).toBeTruthy();
  });

  it("undoes with a fresh passkey check for exactly that notice", async () => {
    const { server, user } = await open(notice());
    await user.click(await screen.findByRole("button", { name: "Undo" }));
    await user.click(button("Yes, undo it all"));
    await waitFor(() => expect(screen.queryByText("Passkey added")).toBeNull());
    expect(startAuthentication).toHaveBeenCalledTimes(1);
    const change = {
      kind: "undo",
      noticeId: "pke_1",
      passkeyIds: ["pk_work"],
      deviceIds: ["dev_other"],
    };
    expect(calls(server, "beginPasskeyChange")[0]!.args).toEqual([change]);
    expect(calls(server, "applyPasskeyChange")[0]!.args[0]).toEqual(change);
  });

  it("names every passkey and device first, and nothing happens on Cancel", async () => {
    const { server, user } = await open(
      notice({
        undoes: {
          passkeys: [
            { id: "pk_work", name: "Work key" },
            { id: "pk_helper", name: "Helper" },
            { id: "pk_third", name: "Helper’s helper" },
          ],
          devices: [
            { id: "dev_other", label: "Chrome on Windows", current: false },
            { id: "dev_third", label: "Firefox on Linux", current: false },
          ],
        },
      }),
    );
    await user.click(await screen.findByRole("button", { name: "Undo" }));
    const items = (name: string) =>
      within(screen.getByRole("list", { name })).getAllByRole("listitem").map((li) => li.textContent);
    expect(items("Passkeys to remove")).toEqual(["Work key", "Helper", "Helper’s helper"]);
    expect(items("Devices to sign out")).toEqual(["Chrome on Windows", "Firefox on Linux"]);
    expect(screen.getByText(/The one you use stays/)).toBeTruthy();
    await user.click(button("Cancel"));
    expect(button("Undo")).toBeTruthy();
    expect(startAuthentication).not.toHaveBeenCalled();
    expect(calls(server, "beginPasskeyChange")).toHaveLength(0);
  });

  it("asks again with the new list when it changed meanwhile", async () => {
    const { server, user } = await open(notice());
    await user.click(await screen.findByRole("button", { name: "Undo" }));
    server.config.passkeyProofError = { status: 409, code: "passkey_undo_changed" };
    server.passkeyNotices = [
      notice({ undoes: { passkeys: [{ id: "pk_new", name: "Sneaky" }], devices: [] } }),
    ];
    await user.click(button("Yes, undo it all"));
    expect((await screen.findByRole("alert")).textContent).toMatch(/changed while you were looking/);
    await waitFor(() => expect(calls(server, "listPasskeys").length).toBeGreaterThan(1));
    await user.click(button("Undo"));
    expect(await screen.findByText("Sneaky")).toBeTruthy();
    expect(screen.queryByText("Work key")).toBeNull();
  });

  it("brings a removed passkey back without a list, as nothing is taken away", async () => {
    const { user } = await open(
      notice({ kind: "removed", undoes: { passkeys: [], devices: [] } }),
    );
    await user.click(await screen.findByRole("button", { name: "Undo" }));
    await waitFor(() => expect(screen.queryByText("Passkey removed")).toBeNull());
    expect(startAuthentication).toHaveBeenCalledTimes(1);
  });

  it("keeps the notice when the check is closed", async () => {
    vi.mocked(startAuthentication).mockRejectedValueOnce(
      Object.assign(new Error("closed"), { name: "NotAllowedError" }),
    );
    const { user } = await open(notice());
    await user.click(await screen.findByRole("button", { name: "Undo" }));
    await user.click(button("Yes, undo it all"));
    expect((await screen.findByRole("alert")).textContent).toMatch(/Nothing changed/);
    expect(screen.getByText("Passkey added")).toBeTruthy();
  });

  it("says when the passkey used is the one in question", async () => {
    const { server, user } = await open(notice());
    server.config.passkeyProofError = { status: 409, code: "passkey_undo_same" };
    await user.click(await screen.findByRole("button", { name: "Undo" }));
    await user.click(button("Yes, undo it all"));
    expect((await screen.findByRole("alert")).textContent).toMatch(/Use another one/);
  });

  it.each<[ApiPasskeyUndo, RegExp]>([
    ["no-other-passkey", /there isn’t one/],
    ["recovery-hold", /less than a day ago/],
    ["expired", /can’t come back/],
    ["done", /already undone/],
  ])("explains why there is no Undo: %s", async (undo, text) => {
    await open(notice({ kind: undo === "expired" ? "removed" : "added", undo }));
    expect(await screen.findByText(text)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Undo" })).toBeNull();
    expect(button("Sign out this Mac")).toBeTruthy();
  });

  it.each<ApiPasskeyUndo>(["no-other-passkey", "recovery-hold"])(
    "points to the deploy command when passkeys cannot settle it: %s",
    async (undo) => {
      await open(notice({ undo }));
      expect(await screen.findByText("pnpm run deploy -- --reset-passkeys")).toBeTruthy();
      expect(document.body.textContent).not.toMatch(/new setup link/);
    },
  );

  it("shows a new device from an invite, with a way to Devices and no Undo", async () => {
    const { user } = await open(
      notice({ kind: "invite-signin", passkeyName: null, undo: "none" }),
    );
    expect(await screen.findByText("New device signed in")).toBeTruthy();
    expect(screen.getByText(/With an invite, on “Chrome on Windows”/)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Undo" })).toBeNull();
    await user.click(button("Check devices and passkeys"));
    expect(await screen.findByRole("heading", { name: "Devices" })).toBeTruthy();
    expect(startAuthentication).not.toHaveBeenCalled();
  });

  it("says in one line that passkeys came and went", async () => {
    await open(notice({ count: 12 }));
    expect(await screen.findByText("Passkeys came and went")).toBeTruthy();
    expect(
      screen.getByText(/12 passkeys were added and removed again, from “Chrome on Windows”/),
    ).toBeTruthy();
  });

  it("lists the passkeys that can approve after an upgrade", async () => {
    const { server, store } = await open();
    server.passkeys = [
      { id: "pk_1", name: "Old Mac", createdAt: 1, lastUsedAt: null },
      { id: "pk_2", name: "Newer key", createdAt: Date.now() + 60_000, lastUsedAt: null },
    ];
    server.passkeyNotices = [notice({ kind: "upgrade", passkeyName: null, undo: "none" })];
    await act(() => store.loadPasskeys());
    expect(await screen.findByText("Your passkeys can approve now")).toBeTruthy();
    expect(screen.getByText(/^Old Mac, added/)).toBeTruthy();
    // Added after the upgrade, so the owner already knows about it.
    expect(screen.queryByText(/^Newer key, added/)).toBeNull();
    expect(button("Check devices and passkeys")).toBeTruthy();
  });

  it("signs out this device without a passkey", async () => {
    const { server, store, user } = await open(notice());
    await user.click(await screen.findByRole("button", { name: "Sign out this Mac" }));
    await waitFor(() => expect(store.getState().auth).toBe("signin"));
    expect(startAuthentication).not.toHaveBeenCalled();
    expect(calls(server, "logout")).toHaveLength(1);
  });

  it("goes to sign-in when undoing signs this device out", async () => {
    const { server, store, user } = await open(
      notice({
        device: { id: "dev_self", label: "Safari on Mac", current: true },
        undoes: { passkeys: [], devices: [{ id: "dev_self", label: "Safari on Mac", current: true }] },
      }),
    );
    server.undoSignsOut = true;
    await user.click(await screen.findByRole("button", { name: "Undo" }));
    expect(screen.getByText("Safari on Mac (this Mac)")).toBeTruthy();
    await user.click(button("Yes, undo it all"));
    await waitFor(() => expect(store.getState().auth).toBe("signin"));
    expect(store.getState().passkeyNotices).toEqual([]);
  });

  it("does not bring back a passkey step the owner left", async () => {
    const { server, store } = await open();
    server.passkeyStep = "check";
    await act(() => store.loadPasskeys());
    expect(store.getState().passkeyStep).toBe("check");
    act(() => store.closePasskeyStep());
    await act(() => store.loadPasskeys());
    expect(store.getState().passkeyStep).toBeNull();
    server.passkeyStep = "add";
    await act(() => store.loadPasskeys());
    expect(store.getState().passkeyStep).toBe("add");
  });
});
