// Every passkey change reaches every signed-in device and can be undone, but
// never by the passkey in question. See docs/decisions/passkey-approvals.md.
import { evictDurableObject, runInDurableObject } from "cloudflare:test";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { ApiPasskeyNotice } from "@tinybots/protocol";
import { PASSKEY_RECOVERY_HOLD_MS, PASSKEY_RESTORE_MS } from "../src/hub/store";
import { passkeyPushPayload, setPushFetchForTests } from "../src/push/service";
import {
  envWithHost,
  ownerSession,
  rawHub,
  resetOwners,
  type OwnerSession,
} from "./approval-helpers";
import worker from "../src/index";
import { TestAuthenticator } from "./webauthn-helpers";

const HOST = "notices.example.test";
const ORIGIN = `https://${HOST}`;
const DAY = 24 * 60 * 60 * 1000;

let owner: OwnerSession;

function post(session: OwnerSession, path: string, body: unknown = {}): Promise<Response> {
  return session.send(path, { method: "POST", body: JSON.stringify(body) });
}

async function errorOf(response: Response): Promise<string> {
  return ((await response.json()) as { error: string }).error;
}

async function notices(session: OwnerSession): Promise<ApiPasskeyNotice[]> {
  const response = await session.send("/api/auth/passkeys");
  expect(response.status).toBe(200);
  return ((await response.json()) as { notices: ApiPasskeyNotice[] }).notices;
}

/** The newest notice of a kind on one device. */
async function notice(session: OwnerSession, kind: string): Promise<ApiPasskeyNotice> {
  const found = (await notices(session)).find((candidate) => candidate.kind === kind);
  if (!found) throw new Error(`no ${kind} notice`);
  return found;
}

function begin(session: OwnerSession, change: unknown): Promise<Response> {
  return post(session, "/api/auth/passkey-changes/options", { change });
}

/** Asks for a change and answers it with one passkey, without sending it yet. */
async function answered(session: OwnerSession, change: unknown, by?: TestAuthenticator) {
  const begun = await begin(session, change);
  if (begun.status !== 200) throw new Error(await errorOf(begun));
  const { options } = (await begun.json()) as { options: { challenge: string } };
  return { change, response: await session.answer(options.challenge, {}, by) };
}

async function apply(session: OwnerSession, change: unknown, by?: TestAuthenticator) {
  return post(session, "/api/auth/passkey-changes", await answered(session, change, by));
}

const undoOf = (target: ApiPasskeyNotice) => ({
  kind: "undo",
  noticeId: target.id,
  passkeyIds: (target.undoes?.passkeys.map(({ id }) => id) ?? []).sort(),
  deviceIds: (target.undoes?.devices.map(({ id }) => id) ?? []).sort(),
});
const removalOf = (...passkeyIds: string[]) => ({ kind: "remove", passkeyIds, targetDeviceId: null });

async function idOf(authenticator: TestAuthenticator): Promise<string | null> {
  return (await rawHub().getPasskeyByCredentialId(authenticator.id))?.id ?? null;
}

async function sql(query: string, ...params: Array<string | number>): Promise<void> {
  await runInDurableObject(rawHub(), (_hub, state) => {
    state.storage.sql.exec(query, ...params);
  });
}

/** Someone uses a setup link on a new device and adds a passkey there. */
async function recover(label = "Other PC") {
  const session = await ownerSession(HOST, label, null, "setup");
  const passkey = await TestAuthenticator.create({ rpID: HOST });
  const begun = await post(session, "/api/auth/passkeys/register/options");
  const { options } = (await begun.json()) as { options: { challenge: string } };
  const added = await post(session, "/api/auth/passkeys/register/verify", {
    name: "Recovered",
    response: await passkey.registrationResponse({ challenge: options.challenge, origin: ORIGIN }),
  });
  expect(added.status).toBe(201);
  return { session, passkey, id: (await idOf(passkey))! };
}

/** Lets a day pass for every passkey that came from a setup link. */
async function endHold(): Promise<void> {
  await sql(
    "UPDATE passkeys SET recovery_hold_from = recovery_hold_from - ? WHERE recovery_hold_from IS NOT NULL",
    PASSKEY_RECOVERY_HOLD_MS,
  );
}

beforeEach(async () => {
  await resetOwners();
  owner = await ownerSession(HOST, "Mac");
});

afterEach(() => setPushFetchForTests());

describe("who hears about a change", () => {
  it("records what happened, on which device, for every signed-in device", async () => {
    const phone = await ownerSession(HOST, "iPhone", owner.authenticator);
    const second = await owner.addPasskey();
    const secondId = (await idOf(second))!;
    const [added] = await notices(phone);
    expect(added).toMatchObject({
      kind: "added",
      passkeyName: "Another passkey",
      recovery: false,
      device: { id: owner.deviceId, label: "Mac", current: false },
      undo: "ready",
    });
    expect(Math.abs(added!.at - Date.now())).toBeLessThan(10_000);
    expect((await notices(owner))[0]!.device.current).toBe(true);

    expect((await apply(owner, removalOf(secondId))).status).toBe(200);
    expect((await apply(phone, undoOf(await notice(phone, "removed")))).status).toBe(200);
    expect((await notices(phone)).map(({ kind }) => kind)).toEqual(["restored", "added"]);
    // The removal is settled, so it joins the newer line about that passkey.
    expect((await notices(owner)).map(({ kind }) => kind)).toEqual(["restored", "added"]);
  });

  it("tells others about a setup-link sign-in and the passkey it added", async () => {
    const { session } = await recover();
    expect(await notices(owner)).toMatchObject([
      { kind: "added", passkeyName: "Recovered", recovery: true, device: { label: "Other PC" } },
      { kind: "setup-signin", passkeyName: null, recovery: true, device: { label: "Other PC" } },
    ]);
    expect((await notices(session)).map(({ kind }) => kind)).toEqual(["added"]);
  });

  it("reaches a device that was away, after a restart, until that device dismisses it", async () => {
    const tablet = await ownerSession(HOST, "iPad", owner.authenticator);
    await owner.addPasskey();
    await sql("UPDATE devices SET created_at = created_at - ?", 90 * DAY);
    await sql("UPDATE passkey_events SET created_at = created_at - ?", 60 * DAY);
    await evictDurableObject(rawHub());
    const missed = await notice(tablet, "added");
    const dismiss = () => post(tablet, `/api/auth/passkey-notices/${missed.id}/dismiss`);
    expect((await dismiss()).status).toBe(200);
    expect((await dismiss()).status).toBe(200);
    expect(await notices(tablet)).toEqual([]);
    expect(await notices(owner)).toHaveLength(1);
    expect((await post(tablet, "/api/auth/passkey-notices/pke_none/dismiss")).status).toBe(404);
  });

  it("shows a new device the last week, so signing everyone out hides nothing", async () => {
    await owner.addPasskey();
    const back = await ownerSession(HOST, "New Mac", owner.authenticator);
    expect(await notices(back)).toHaveLength(1);
    await sql("UPDATE passkey_events SET created_at = created_at - ?", 8 * DAY);
    expect(await notices(back)).toEqual([]);
  });

  it("stays quiet for a brand-new tinybots, not for a first passkey others can see", async () => {
    await resetOwners();
    const { session } = await recover("Mac");
    expect(await notices(session)).toEqual([]);

    await resetOwners();
    const phone = await ownerSession(HOST, "iPhone", null);
    await recover("Mac");
    expect((await notices(phone)).map(({ kind }) => kind)).toEqual(["added", "setup-signin"]);
  });

  it("signals open pages through the app socket", async () => {
    const upgrade = await rawHub().fetch("https://hub/api/events", {
      headers: { Upgrade: "websocket", "x-tinybot-device-id": owner.deviceId },
    });
    const socket = upgrade.webSocket!;
    const seen: string[] = [];
    socket.accept();
    socket.addEventListener("message", (event) => {
      seen.push((JSON.parse(String(event.data)) as { type: string }).type);
    });
    socket.send(JSON.stringify({ type: "sync", cursors: {} }));
    await expect.poll(() => seen).toContain("app.state");
    await owner.addPasskey();
    await expect.poll(() => seen).toContain("passkeys.changed");
    socket.close();
  });

  it("pushes to subscribed devices once, naming nothing", async () => {
    const calls: string[] = [];
    setPushFetchForTests((async (input: RequestInfo | URL) => {
      calls.push(String(input));
      return new Response(null, { status: 201 });
    }) as typeof fetch);
    const pair = (await crypto.subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, true, [
      "deriveBits",
    ])) as CryptoKeyPair;
    const raw = (await crypto.subtle.exportKey("raw", pair.publicKey)) as ArrayBuffer;
    const encode = (bytes: Uint8Array) =>
      btoa(String.fromCharCode(...bytes)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
    await rawHub().savePushSubscription(
      owner.deviceId,
      {
        endpoint: "https://fcm.googleapis.com/fcm/send/notice",
        expirationTime: null,
        keys: {
          p256dh: encode(new Uint8Array(raw)),
          auth: encode(crypto.getRandomValues(new Uint8Array(16))),
        },
      },
      ORIGIN,
    );
    await owner.addPasskey();
    await expect.poll(() => calls.length).toBe(1);
    await evictDurableObject(rawHub());
    await rawHub().listDevices();
    expect(calls).toHaveLength(1);

    const event = await runInDurableObject(rawHub(), (_hub, state) =>
      state.storage.sql.exec("SELECT id FROM passkey_events").one(),
    );
    const payload = JSON.stringify(
      passkeyPushPayload({
        id: String(event.id),
        seq: 1,
        kind: "added",
        passkeyId: "pk_private",
        passkeyName: "My key https://evil.test",
        deviceId: "dev_private",
        deviceLabel: "Label",
        recovery: false,
        quiet: false,
        createdAt: 0,
        undoneAt: null,
        vouchedByPasskeyId: null,
      }),
    );
    expect(payload).not.toMatch(/https?:|private|My key|Label/);
  });

  it("announces after a restart what a crash left untold", async () => {
    await owner.addPasskey();
    await sql("UPDATE passkey_events SET announced_at = NULL");
    await evictDurableObject(rawHub());
    await rawHub().listDevices();
    const untold = await runInDurableObject(rawHub(), (_hub, state) =>
      state.storage.sql.exec("SELECT id FROM passkey_events WHERE announced_at IS NULL").toArray(),
    );
    expect(untold).toEqual([]);
  });
});

describe("undoing an added passkey", () => {
  it("removes it, ends its windows and signs out who added it", async () => {
    const intruder = await recover();
    const alsoIn = await rawHub().createDevice({
      label: "Elsewhere",
      tokenHash: "hash_elsewhere",
      signInPasskeyId: intruder.id,
      signInPasskeyCounter: 0,
    });
    await sql(
      `INSERT INTO approval_delegations
         (id, device_id, passkey_id, credential_id, public_key, issued_at, expires_at)
       VALUES ('adl_x', ?, ?, 'c', 'k', 0, ?)`,
      owner.deviceId,
      intruder.id,
      Date.now() + DAY,
    );
    const undone = await apply(owner, undoOf(await notice(owner, "added")));
    expect(undone.status).toBe(200);
    expect(await undone.json()).not.toHaveProperty("signedOut");
    expect(await idOf(intruder.passkey)).toBeNull();
    const windows = await runInDurableObject(rawHub(), (_hub, state) =>
      state.storage.sql.exec("SELECT id FROM approval_delegations").toArray(),
    );
    expect(windows).toEqual([]);
    expect((await intruder.session.send("/api/auth/me")).status).toBe(401);
    expect((await rawHub().getDevice(alsoIn.id))!.revokedAt).not.toBeNull();
    expect((await owner.send("/api/auth/me")).status).toBe(200);
  });

  it("signs out this device when this device added it", async () => {
    await owner.addPasskey();
    const target = await notice(owner, "added");
    const undone = await apply(owner, undoOf(target));
    expect(await undone.json()).toMatchObject({ signedOut: true });
    expect(undone.headers.get("set-cookie")).toContain("Max-Age=0");
    expect((await owner.send("/api/auth/me")).status).toBe(401);
  });

  it("still signs the device out when the passkey is already gone", async () => {
    const intruder = await recover();
    expect((await apply(owner, removalOf(intruder.id))).status).toBe(200);
    expect((await apply(owner, undoOf(await notice(owner, "added")))).status).toBe(200);
    expect((await intruder.session.send("/api/auth/me")).status).toBe(401);
  });

  it("undoes a setup-link sign-in before it adds anything", async () => {
    const intruder = await ownerSession(HOST, "Other PC", null, "setup");
    expect((await apply(owner, undoOf(await notice(owner, "setup-signin")))).status).toBe(200);
    expect((await intruder.send("/api/auth/me")).status).toBe(401);
    expect((await post(intruder, "/api/auth/passkeys/register/options")).status).toBe(401);
  });

  it("is refused with the passkey in question, on any device", async () => {
    const intruder = await recover();
    const target = undoOf(await notice(intruder.session, "added"));
    const begun = await begin(intruder.session, target);
    const { options } = (await begun.json()) as {
      options: { challenge: string; allowCredentials: Array<{ id: string }> };
    };
    expect(options.allowCredentials.map(({ id }) => id)).toEqual([owner.authenticator.id]);
    const own = await post(intruder.session, "/api/auth/passkey-changes", {
      change: target,
      response: await intruder.session.answer(options.challenge, {}, intruder.passkey),
    });
    expect(own.status).toBe(409);
    expect(await errorOf(own)).toBe("passkey_undo_same");
    expect((await notice(owner, "added")).undo).toBe("ready");
  });

  it("says so when no other passkey is left to ask", async () => {
    await resetOwners();
    const phone = await ownerSession(HOST, "iPhone", null);
    await recover("Mac");
    const target = await notice(phone, "added");
    expect(target.undo).toBe("no-other-passkey");
    const begun = await begin(phone, undoOf(target));
    expect(begun.status).toBe(409);
    expect(await errorOf(begun)).toBe("no_other_passkey");
    expect(await rawHub().countPasskeys()).toBe(1);
  });
});

describe("undoing a removed passkey", () => {
  it("brings back the same key, which was useless in between", async () => {
    const second = await owner.addPasskey();
    const before = (await rawHub().getPasskeyByCredentialId(second.id))!;
    expect((await apply(owner, removalOf(before.id))).status).toBe(200);

    // A removed passkey signs nothing: not in, not a change, not its return.
    const signIn = await post(owner, "/api/auth/passkey/signin/options");
    const { options } = (await signIn.json()) as { options: { challenge: string } };
    const refused = await post(owner, "/api/auth/passkey/signin/verify", {
      response: await owner.answer(options.challenge, {}, second),
    });
    expect(refused.status).toBe(401);
    const target = undoOf(await notice(owner, "removed"));
    expect((await apply(owner, target, second)).status).toBe(403);
    expect(await idOf(second)).toBeNull();

    expect((await apply(owner, target)).status).toBe(200);
    expect(await rawHub().getPasskeyByCredentialId(second.id)).toEqual(before);
    expect((await apply(owner, { kind: "check" }, second)).status).toBe(200);
  });

  it("brings back a passkey removed with its device, not the session", async () => {
    const second = await owner.addPasskey();
    const phone = await ownerSession(HOST, "iPhone", second);
    await sql("UPDATE passkeys SET device_id = ? WHERE credential_id = ?", phone.deviceId, second.id);
    const id = (await idOf(second))!;
    const change = { kind: "remove", passkeyIds: [id], targetDeviceId: phone.deviceId };
    expect((await apply(owner, change)).status).toBe(200);
    expect((await phone.send("/api/auth/me")).status).toBe(401);
    expect((await apply(owner, undoOf(await notice(owner, "removed")))).status).toBe(200);
    expect(await idOf(second)).toBe(id);
    expect((await phone.send("/api/auth/me")).status).toBe(401);
  });

  it("stops working after seven days", async () => {
    const second = await owner.addPasskey();
    expect((await apply(owner, removalOf((await idOf(second))!))).status).toBe(200);
    const target = await notice(owner, "removed");
    const early = await answered(owner, undoOf(target));
    await sql("UPDATE removed_passkeys SET removed_at = removed_at - ?", PASSKEY_RESTORE_MS);
    // Neither an answer from before the deadline nor a new prompt helps.
    const late = await post(owner, "/api/auth/passkey-changes", early);
    expect(late.status).toBe(409);
    expect(await errorOf(late)).toBe("passkey_undo_expired");
    expect((await notice(owner, "removed")).undo).toBe("expired");
    expect(await errorOf(await begin(owner, undoOf(target)))).toBe("passkey_undo_expired");
    expect(await idOf(second)).toBeNull();
  });
});

describe("an undo happens once", () => {
  it("gives two devices pressing together one result", async () => {
    const phone = await ownerSession(HOST, "iPhone", owner.authenticator);
    const intruder = await recover();
    const target = undoOf(await notice(owner, "added"));
    const [one, two] = [await answered(owner, target), await answered(phone, target)];
    const results = await Promise.all([
      post(owner, "/api/auth/passkey-changes", one),
      post(phone, "/api/auth/passkey-changes", two),
    ]);
    expect(results.map(({ status }) => status)).toEqual([200, 200]);
    expect(await idOf(intruder.passkey)).toBeNull();
    const removed = (await notices(owner)).filter(({ kind }) => kind === "removed");
    expect(removed).toHaveLength(1);
  });

  it("does not repeat after the passkey came back", async () => {
    await recover();
    const target = undoOf(await notice(owner, "added"));
    const begun = await begin(owner, target);
    const spare = (await begun.json()) as { options: { challenge: string } };
    expect((await apply(owner, target)).status).toBe(200);
    expect((await apply(owner, undoOf(await notice(owner, "removed")))).status).toBe(200);
    expect(await rawHub().countPasskeys()).toBe(2);
    // The other prompt is still good, but its undo is spent.
    const again = await post(owner, "/api/auth/passkey-changes", {
      change: target,
      response: await owner.answer(spare.options.challenge),
    });
    expect(again.status).toBe(200);
    expect(await rawHub().countPasskeys()).toBe(2);
    expect(await errorOf(await begin(owner, target))).toBe("passkey_undo_done");
  });

  it("takes an answer for one undo only", async () => {
    await owner.addPasskey();
    const first = await notice(owner, "added");
    await owner.addPasskey();
    const second = await notice(owner, "added");
    const { response } = await answered(owner, undoOf(first));
    const crossed = await post(owner, "/api/auth/passkey-changes", {
      change: undoOf(second),
      response,
    });
    expect(crossed.status).toBe(403);
    expect(await rawHub().countPasskeys()).toBe(3);
  });

  it("never leaves zero passkeys when an undo races a removal", async () => {
    const second = await owner.addPasskey();
    const phone = await ownerSession(HOST, "iPhone", second);
    const undo = await answered(owner, undoOf(await notice(owner, "added")));
    const remove = await answered(phone, removalOf((await idOf(owner.authenticator))!), second);
    const results = await Promise.all([
      post(owner, "/api/auth/passkey-changes", undo),
      post(phone, "/api/auth/passkey-changes", remove),
    ]);
    expect(results.filter(({ ok }) => ok)).toHaveLength(1);
    expect(await rawHub().countPasskeys()).toBe(1);
  });
});

describe("undoing a passkey that let others in", () => {
  const signedInWith = async (session: OwnerSession, passkey: TestAuthenticator) =>
    sql(
      "UPDATE devices SET sign_in_passkey_id = ? WHERE id = ?",
      (await idOf(passkey))!,
      session.deviceId,
    );

  /** A thief's passkey, one it vouched for, one that vouched for, and their devices. */
  async function chain() {
    const thief = await recover("Thief");
    const helper = await thief.session.addPasskey(thief.passkey);
    const laptop = await ownerSession(HOST, "Laptop", helper);
    const third = await laptop.addPasskey(helper);
    const tablet = await ownerSession(HOST, "Tablet", third);
    await signedInWith(laptop, helper);
    await signedInWith(tablet, third);
    const added = (await notices(owner)).find(
      ({ kind, recovery }) => kind === "added" && recovery,
    )!;
    return { thief, helper, laptop, third, tablet, added };
  }

  it("removes all of them, and names them first", async () => {
    const older = await owner.addPasskey();
    const phone = await ownerSession(HOST, "iPhone", older);
    const { thief, helper, laptop, third, tablet, added } = await chain();
    const ids = await Promise.all([thief.passkey, helper, third].map(idOf));
    expect(added.undoes!.passkeys.map(({ id }) => id).sort()).toEqual([...ids].sort());
    expect(added.undoes!.devices.map(({ label }) => label).sort()).toEqual([
      "Laptop",
      "Tablet",
      "Thief",
    ]);

    expect((await apply(owner, undoOf(added))).status).toBe(200);
    for (const passkey of [thief.passkey, helper, third]) expect(await idOf(passkey)).toBeNull();
    for (const { send } of [thief.session, laptop, tablet]) {
      expect((await send("/api/auth/me")).status).toBe(401);
    }
    // What was there before stays.
    expect(await idOf(older)).not.toBeNull();
    expect(await idOf(owner.authenticator)).not.toBeNull();
    for (const { send } of [owner, phone]) expect((await send("/api/auth/me")).status).toBe(200);
  });

  it("keeps the passkey that says yes, and the devices only it let in", async () => {
    const { thief, helper, laptop, third, tablet, added } = await chain();
    await endHold();
    expect((await apply(tablet, undoOf(added), third)).status).toBe(200);
    expect(await idOf(thief.passkey)).toBeNull();
    expect(await idOf(helper)).toBeNull();
    expect(await idOf(third)).not.toBeNull();
    expect((await laptop.send("/api/auth/me")).status).toBe(401);
    expect((await tablet.send("/api/auth/me")).status).toBe(200);
  });

  const invitedBy = async (label: string, by: string) => {
    const guest = await ownerSession(HOST, label, null);
    await sql("UPDATE devices SET invited_by_device_id = ? WHERE id = ?", by, guest.deviceId);
    return guest;
  };

  it("cannot be held up by adding more to the chain", async () => {
    const { thief, helper, added } = await chain();
    // All of this came after the owner looked, and hangs from what they saw.
    const guest = await invitedBy("Guest", thief.session.deviceId);
    const guestOfGuest = await invitedBy("Guest of guest", guest.deviceId);
    const fourth = await thief.session.addPasskey(helper);
    const fifth = await thief.session.addPasskey(fourth);
    const late = await ownerSession(HOST, "Late", fifth);
    await signedInWith(late, fifth);

    expect((await apply(owner, undoOf(added))).status).toBe(200);
    for (const { send } of [thief.session, guest, guestOfGuest, late]) {
      expect((await send("/api/auth/me")).status).toBe(401);
    }
    expect(await rawHub().countPasskeys()).toBe(1);
    expect((await owner.send("/api/auth/me")).status).toBe(200);
  });

  it("needs a new look when a listed item is gone or something else appeared", async () => {
    const { thief, helper, tablet, added } = await chain();
    const other = await owner.addPasskey();
    const shown = undoOf(added);
    const otherId = (await idOf(other))!;
    for (const change of [
      { ...shown, passkeyIds: [], deviceIds: [] },
      // The first passkey and its device hang from nothing else on the list.
      { ...shown, passkeyIds: shown.passkeyIds.filter((id) => id !== thief.id) },
      { ...shown, deviceIds: shown.deviceIds.filter((id) => id !== thief.session.deviceId) },
      { ...shown, passkeyIds: [...shown.passkeyIds, otherId] },
      { ...shown, deviceIds: [...shown.deviceIds, owner.deviceId] },
    ]) {
      expect(await errorOf(await begin(owner, change))).toBe("passkey_undo_changed");
    }

    // A device from elsewhere adds a passkey with one of the chain.
    const stranger = await ownerSession(HOST, "Stranger", null);
    await stranger.addPasskey(helper);
    expect(await errorOf(await begin(owner, shown))).toBe("passkey_undo_changed");
    const fresh = (await notices(owner)).find(({ id }) => id === added.id)!;
    expect(fresh.undoes!.devices.map(({ label }) => label)).toContain("Stranger");

    await sql("UPDATE devices SET revoked_at = 1 WHERE id = ?", tablet.deviceId);
    expect(await errorOf(await begin(owner, undoOf(fresh)))).toBe("passkey_undo_changed");
    const last = (await notices(owner)).find(({ id }) => id === added.id)!;
    expect((await apply(owner, undoOf(last))).status).toBe(200);
  });

  it("never signs out the device in hand without having said so", async () => {
    const { thief, added } = await chain();
    const shown = undoOf(added);
    // Everything else would let this pass: it hangs from a listed device.
    const guest = await invitedBy("Guest", thief.session.deviceId);
    expect(await errorOf(await begin(guest, shown))).toBe("passkey_undo_changed");
    expect((await begin(owner, shown)).status).toBe(200);

    const seen = (await notices(guest)).find(({ id }) => id === added.id)!;
    expect(seen.undoes!.devices).toContainEqual({
      id: guest.deviceId,
      label: "Guest",
      current: true,
    });
    expect((await begin(guest, undoOf(seen))).status).toBe(200);
  });

  it("ends what a passkey signed in after it came back, not before", async () => {
    const evil = await owner.addPasskey();
    const evilId = (await idOf(evil))!;
    const before = await ownerSession(HOST, "Before", evil);
    await signedInWith(before, evil);
    await sql("UPDATE devices SET created_at = created_at - 1000 WHERE id = ?", before.deviceId);
    expect((await apply(owner, removalOf(evilId))).status).toBe(200);
    expect((await apply(before, undoOf(await notice(before, "removed")), owner.authenticator)).status).toBe(200);
    const late = await ownerSession(HOST, "Late", evil);
    await signedInWith(late, evil);
    const guest = await invitedBy("Guest", late.deviceId);

    const restored = await notice(owner, "restored");
    expect(restored.undoes!.devices.map(({ label }) => label).sort()).toEqual(["Guest", "Late"]);
    expect((await apply(owner, undoOf(restored))).status).toBe(200);
    expect(await idOf(evil)).toBeNull();
    for (const { send } of [late, guest]) expect((await send("/api/auth/me")).status).toBe(401);
    expect((await before.send("/api/auth/me")).status).toBe(200);
  });

  it("also ends what the chain added while the owner was agreeing", async () => {
    const { thief, helper, added } = await chain();
    const agreed = await answered(owner, undoOf(added));
    const late = await thief.session.addPasskey(helper);
    const lateDevice = await ownerSession(HOST, "Late", late);
    await signedInWith(lateDevice, late);
    expect((await post(owner, "/api/auth/passkey-changes", agreed)).status).toBe(200);
    expect(await idOf(late)).toBeNull();
    expect((await lateDevice.send("/api/auth/me")).status).toBe(401);
    expect(await rawHub().countPasskeys()).toBe(1);
  });

  it("works however many passkeys the thief added", async () => {
    const { thief, added } = await chain();
    await runInDurableObject(rawHub(), (_hub, state) => {
      for (let index = 0; index < 250; index += 1) {
        const id = `pk_junk_${index}`;
        state.storage.sql.exec(
          `INSERT INTO passkeys (id, credential_id, public_key, device_id, name, created_at)
           VALUES (?, ?, 'key', ?, 'Junk', ?)`,
          id,
          id,
          thief.session.deviceId,
          Date.now(),
        );
        state.storage.sql.exec(
          `INSERT INTO passkey_events (id, kind, passkey_id, passkey_name, device_id, device_label,
             created_at, vouched_by_passkey_id)
           VALUES (?, 'added', ?, 'Junk', ?, 'Thief', ?, ?)`,
          `pke_junk_${index}`,
          id,
          thief.session.deviceId,
          Date.now(),
          thief.id,
        );
      }
    });
    const shown = (await notices(owner)).find(({ id }) => id === added.id)!;
    expect(shown.undoes!.passkeys).toHaveLength(253);
    expect((await apply(owner, undoOf(shown))).status).toBe(200);
    expect(await rawHub().countPasskeys()).toBe(1);
  });
});

describe("what the list shows first", () => {
  it("keeps the upgrade notice and a removal on top of thousands of later changes", async () => {
    const evil = await owner.addPasskey();
    const phone = await ownerSession(HOST, "iPhone", owner.authenticator);
    const spare = await ownerSession(HOST, "Spare", evil);
    await sql(
      `INSERT INTO passkey_events (id, kind, device_id, device_label, created_at)
       VALUES ('pke_upgrade', 'upgrade', '', '', ?)`,
      Date.now(),
    );
    const ownerId = (await idOf(owner.authenticator))!;
    expect((await apply(spare, removalOf(ownerId), evil)).status).toBe(200);
    for (let index = 0; index < 5; index += 1) await spare.addPasskey(evil);
    await runInDurableObject(rawHub(), (_hub, state) => {
      for (let index = 0; index < 1200; index += 1) {
        for (const kind of ["added", "removed"]) {
          state.storage.sql.exec(
            `INSERT INTO passkey_events (id, kind, passkey_id, passkey_name, device_id, device_label, created_at)
             VALUES (?, ?, ?, 'Junk', ?, 'Spare', ?)`,
            `pke_${kind}_${index}`,
            kind,
            `pk_junk_${index}`,
            spare.deviceId,
            Date.now(),
          );
        }
      }
    });
    const shown = await notices(phone);
    expect(shown.slice(0, 2).map(({ kind }) => kind)).toEqual(["upgrade", "removed"]);
    expect((await apply(phone, undoOf(shown[1]!), evil)).status).toBe(200);
    expect(await idOf(owner.authenticator)).toBe(ownerId);
  });

  it("folds quick throwaways, but not passkeys kept past their first day", async () => {
    const phone = await ownerSession(HOST, "iPhone", owner.authenticator);
    const kept = [await owner.addPasskey(), await owner.addPasskey()];
    const keptIds = await Promise.all(kept.map(idOf));
    await sql(
      "UPDATE passkey_events SET created_at = created_at - ? WHERE kind = 'added'",
      PASSKEY_RECOVERY_HOLD_MS + 1000,
    );
    await sql("UPDATE passkeys SET created_at = created_at - ?", PASSKEY_RECOVERY_HOLD_MS + 1000);
    for (const id of keptIds) expect((await apply(owner, removalOf(id!))).status).toBe(200);
    for (let round = 0; round < 2; round += 1) {
      const quick = await owner.addPasskey();
      expect((await apply(owner, removalOf((await idOf(quick))!))).status).toBe(200);
    }
    const shown = await notices(phone);
    expect(shown.map(({ kind, count, undo }) => [kind, count, undo])).toEqual([
      ["removed", undefined, "ready"],
      ["removed", undefined, "ready"],
      ["added", 2, "ready"],
      // Their device is still signed in, and Undo here would end that.
      ["added", undefined, "ready"],
      ["added", undefined, "ready"],
    ]);
    expect((await apply(phone, undoOf(shown[1]!), owner.authenticator)).status).toBe(200);
    expect(await idOf(kept[0]!)).toBe(keptIds[0]);
  });

  it("keeps setup-link notices on top of any number of later changes", async () => {
    const intruder = await recover("Thief");
    for (let round = 0; round < 3; round += 1) {
      const helper = await intruder.session.addPasskey(intruder.passkey);
      const gone = await apply(
        intruder.session,
        removalOf((await idOf(helper))!),
        intruder.passkey,
      );
      expect(gone.status).toBe(200);
    }
    // Many more than fit in the list, as a script would make them.
    await runInDurableObject(rawHub(), (_hub, state) => {
      for (let index = 0; index < 80; index += 1) {
        for (const kind of ["added", "removed"]) {
          state.storage.sql.exec(
            `INSERT INTO passkey_events (id, kind, passkey_id, passkey_name, device_id, device_label, created_at)
             VALUES (?, ?, ?, 'Helper', ?, 'Thief', ?)`,
            `pke_${kind}_${index}`,
            kind,
            `pk_helper_${index}`,
            intruder.session.deviceId,
            Date.now(),
          );
        }
      }
    });
    const shown = await notices(owner);
    expect(shown.map(({ kind, recovery, count }) => [kind, recovery, count])).toEqual([
      ["added", true, undefined],
      ["setup-signin", true, undefined],
      ["added", false, 83],
    ]);
    // The one line still has an Undo that ends it all, and one Dismiss.
    expect(shown[2]!.undo).toBe("ready");
    const dismissed = await post(owner, `/api/auth/passkey-notices/${shown[2]!.id}/dismiss`);
    expect(dismissed.status).toBe(200);
    expect(await notices(owner)).toHaveLength(2);
    expect((await apply(owner, undoOf(shown[2]!))).status).toBe(200);
    expect((await intruder.session.send("/api/auth/me")).status).toBe(401);
  });

  it("never folds away a removal the owner can undo", async () => {
    const mine = await owner.addPasskey();
    const phone = await ownerSession(HOST, "iPhone", owner.authenticator);
    for (let round = 0; round < 2; round += 1) {
      const helper = await phone.addPasskey();
      expect((await apply(phone, removalOf((await idOf(helper))!))).status).toBe(200);
    }
    expect((await apply(phone, removalOf((await idOf(mine))!))).status).toBe(200);
    const shown = await notices(owner);
    expect(shown.map(({ kind, count, undo }) => [kind, count, undo])).toEqual([
      ["removed", undefined, "ready"],
      ["added", 2, "ready"],
      ["added", undefined, "ready"],
    ]);
  });
});

describe("the first day after a setup link", () => {
  it("cannot sign out any other device, by any route", async () => {
    const intruder = await recover("Thief");
    const phone = await ownerSession(HOST, "iPhone", owner.authenticator);
    const older = await owner.addPasskey();
    const { session, passkey } = intruder;
    for (const change of [
      { kind: "sign-out", deviceIds: [phone.deviceId] },
      { kind: "sign-out", deviceIds: [session.deviceId, phone.deviceId] },
      { kind: "remove", passkeyIds: [], targetDeviceId: phone.deviceId },
      undoOf((await notices(owner)).find(({ recovery }) => !recovery)!),
    ]) {
      const refused = await apply(session, change, passkey);
      expect(await errorOf(refused)).toBe("passkey_recovery_hold");
    }
    const { response } = await answered(
      session,
      { kind: "sign-out", deviceIds: [phone.deviceId] },
      passkey,
    );
    const route = await session.send(`/api/auth/devices/${phone.deviceId}`, {
      method: "DELETE",
      body: JSON.stringify({ response }),
    });
    expect(await errorOf(route)).toBe("passkey_recovery_hold");
    expect((await phone.send("/api/auth/me")).status).toBe(200);

    // So the owner has the time to undo it, and leaving on its own stays free.
    expect((await apply(owner, undoOf(await notice(owner, "added")), older)).status).toBe(200);
    expect((await session.send("/api/auth/me")).status).toBe(401);
    expect(await idOf(passkey)).toBeNull();
  });


  it("lets the new passkey approve and sign in, but not remove older ones", async () => {
    const intruder = await recover();
    const ownerId = (await idOf(owner.authenticator))!;
    const by = intruder.passkey;
    expect((await apply(intruder.session, { kind: "check" }, by)).status).toBe(200);
    for (const change of [
      removalOf(ownerId),
      { kind: "remove", passkeyIds: [ownerId], targetDeviceId: owner.deviceId },
    ]) {
      const refused = await apply(intruder.session, change, by);
      expect(refused.status).toBe(409);
      expect(await errorOf(refused)).toBe("passkey_recovery_hold");
    }
    expect(await idOf(owner.authenticator)).toBe(ownerId);
    const listed = (await (await owner.send("/api/auth/passkeys")).json()) as {
      passkeys: Array<{ id: string; holdUntil: number | null }>;
    };
    const holds = Object.fromEntries(listed.passkeys.map((key) => [key.id, key.holdUntil]));
    expect(holds[ownerId]).toBeNull();
    expect(holds[intruder.id]!).toBeGreaterThan(Date.now() + DAY - 60_000);

    await endHold();
    expect((await apply(intruder.session, removalOf(ownerId), by)).status).toBe(200);
  });

  it("covers undoing an older passkey's return or its arrival", async () => {
    const second = await owner.addPasskey();
    const secondId = (await idOf(second))!;
    const intruder = await recover();
    expect((await apply(owner, removalOf(secondId))).status).toBe(200);
    expect((await apply(owner, undoOf(await notice(owner, "removed")))).status).toBe(200);
    const all = await notices(owner);
    const targets = [
      all.find(({ kind }) => kind === "restored")!,
      all.find(({ kind, recovery }) => kind === "added" && !recovery)!,
    ];
    for (const target of targets) {
      const refused = await apply(intruder.session, undoOf(target), intruder.passkey);
      expect(await errorOf(refused)).toBe("passkey_recovery_hold");
    }
    expect(await idOf(second)).toBe(secondId);
  });

  it("follows into passkeys it vouches for or restores", async () => {
    const old = await owner.addPasskey();
    const oldId = (await idOf(old))!;
    const ownerId = (await idOf(owner.authenticator))!;
    expect((await apply(owner, removalOf(oldId))).status).toBe(200);
    const intruder = await recover();
    const { session, passkey } = intruder;

    const helper = await TestAuthenticator.create({ rpID: HOST });
    const begun = await post(session, "/api/auth/passkeys/register/options");
    const { options } = (await begun.json()) as { options: { challenge: string } };
    const made = await post(session, "/api/auth/passkeys/register/verify", {
      name: "Helper",
      response: await helper.registrationResponse({ challenge: options.challenge, origin: ORIGIN }),
    });
    const { confirm } = (await made.json()) as { confirm: { challenge: string } };
    const vouched = await post(session, "/api/auth/passkey-changes", {
      change: { kind: "add" },
      response: await session.answer(confirm.challenge, {}, passkey),
    });
    expect(vouched.status).toBe(200);
    const removed = (await notices(owner)).find(({ kind }) => kind === "removed")!;
    expect((await apply(session, undoOf(removed), passkey)).status).toBe(200);

    for (const by of [helper, old]) {
      const refused = await apply(session, removalOf(ownerId), by);
      expect(await errorOf(refused)).toBe("passkey_recovery_hold");
    }
    // The owner's own passkey still clears them all out.
    expect((await apply(owner, removalOf(intruder.id, (await idOf(helper))!))).status).toBe(200);
  });

  it("does not end early by removing and restoring the new passkey", async () => {
    const intruder = await recover();
    expect((await apply(owner, removalOf(intruder.id))).status).toBe(200);
    expect((await apply(owner, undoOf(await notice(owner, "removed")))).status).toBe(200);
    const refused = await apply(
      owner,
      removalOf((await idOf(owner.authenticator))!),
      intruder.passkey,
    );
    expect(await errorOf(refused)).toBe("passkey_recovery_hold");
  });

  it("refuses before the prompt when only held passkeys could answer", async () => {
    const intruder = await recover();
    const other = await owner.addPasskey();
    // Everything but the target came from the setup link.
    await sql("DELETE FROM passkeys WHERE credential_id = ?", owner.authenticator.id);
    await sql("UPDATE passkeys SET created_at = 1 WHERE credential_id = ?", other.id);
    const target = (await notices(owner)).find(({ kind, recovery }) => kind === "added" && !recovery)!;
    expect(target.undo).toBe("recovery-hold");
    expect(await errorOf(await begin(intruder.session, undoOf(target)))).toBe(
      "passkey_recovery_hold",
    );
  });
});

describe("what stays free", () => {
  it("signs out this device and hides a notice without a passkey", async () => {
    const phone = await ownerSession(HOST, "iPhone", null);
    await recover();
    const [latest] = await notices(phone);
    expect((await post(phone, `/api/auth/passkey-notices/${latest!.id}/dismiss`)).status).toBe(200);
    expect((await post(phone, "/api/auth/logout", { passkeys: "keep" })).status).toBe(200);
    expect((await phone.send("/api/auth/me")).status).toBe(401);
    expect((await owner.send("/api/auth/me")).status).toBe(200);
  });

  it("needs a signed-in device even to dismiss", async () => {
    await owner.addPasskey();
    const { id } = await notice(owner, "added");
    const response = await worker.fetch!(
      new Request(`${ORIGIN}/api/auth/passkey-notices/${id}/dismiss`, {
        method: "POST",
        headers: { origin: ORIGIN },
      }) as unknown as Parameters<NonNullable<typeof worker.fetch>>[0],
      envWithHost(HOST),
      { waitUntil() {}, passThroughOnException() {} } as unknown as ExecutionContext,
    );
    expect(response.status).toBe(401);
  });
});
