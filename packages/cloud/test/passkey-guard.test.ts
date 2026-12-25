// Owner rule: every operation that touches passkeys needs a fresh passkey
// check, except creating the very first one and setup-link recovery.
import { runInDurableObject } from "cloudflare:test";
import { beforeEach, describe, expect, it } from "vitest";
import { PASSKEY_ROUTES } from "../src/auth/passkey-routes";
import { PASSKEY_RECOVERY_TTL_MS } from "../src/hub/store";
import { ownerSession, rawHub, resetOwners, type OwnerSession } from "./approval-helpers";
import { TestAuthenticator } from "./webauthn-helpers";

const HOST = "guard.example.test";
const ORIGIN = `https://${HOST}`;

let owner: OwnerSession;

async function snapshot(): Promise<unknown> {
  return runInDurableObject(rawHub(), (_hub, state) => ({
    passkeys: state.storage.sql
      .exec("SELECT id, credential_id, public_key, device_id, name FROM passkeys ORDER BY id")
      .toArray(),
    devices: state.storage.sql
      .exec(
        "SELECT id, revoked_at, approval_window_minutes, passkey_step FROM devices ORDER BY id",
      )
      .toArray(),
    delegations: state.storage.sql.exec("SELECT id FROM approval_delegations").toArray(),
  }));
}

function post(session: OwnerSession, path: string, body: unknown): Promise<Response> {
  return session.send(path, { method: "POST", body: JSON.stringify(body) });
}

async function errorOf(response: Response): Promise<string> {
  return ((await response.json()) as { error: string }).error;
}

/** Registers a new credential and stops before an existing passkey vouches. */
async function register(
  session: OwnerSession,
  authenticator?: TestAuthenticator,
): Promise<{ response: Response; authenticator: TestAuthenticator }> {
  const added = authenticator ?? (await TestAuthenticator.create({ rpID: HOST }));
  const begun = await post(session, "/api/auth/passkeys/register/options", {});
  const { options } = (await begun.json()) as { options: { challenge: string } };
  const response = await post(session, "/api/auth/passkeys/register/verify", {
    name: "New",
    response: await added.registrationResponse({ challenge: options.challenge, origin: ORIGIN }),
  });
  return { response, authenticator: added };
}

async function step(session: OwnerSession): Promise<string | null> {
  const response = await session.send("/api/auth/passkeys");
  return ((await response.json()) as { step: string | null }).step;
}

async function challengeOf(session: OwnerSession, change: unknown): Promise<string> {
  const begun = await post(session, "/api/auth/passkey-changes/options", { change });
  expect(begun.status).toBe(200);
  return ((await begun.json()) as { options: { challenge: string } }).options.challenge;
}

async function idOf(authenticator: TestAuthenticator): Promise<string> {
  return (await rawHub().getPasskeyByCredentialId(authenticator.id))!.id;
}

beforeEach(async () => {
  await resetOwners();
  owner = await ownerSession(HOST, "Mac");
});

describe("every passkey route refuses without a fresh check", () => {
  // Bodies that would be valid if only the check were there. A new `checked`
  // route without a body here still has to refuse the empty one.
  const changes = [
    { kind: "add" },
    { kind: "check" },
    { kind: "approval-window", minutes: 0 },
    { kind: "approval-window", minutes: 15 },
    { kind: "remove", passkeyIds: ["pk_x"], targetDeviceId: null },
    { kind: "undo", noticeId: "pke_x", passkeyIds: [], deviceIds: [] },
    { kind: "remove", passkeyIds: [], targetDeviceId: "dev_x" },
    { kind: "sign-out", deviceIds: ["dev_x"] },
  ];
  // Neither of these is a passkey assertion for the change.
  const notAnswers = [
    undefined,
    null,
    "yes",
    {},
    { type: "delegation", delegationId: "adl_x", signature: "AAAA" },
  ];

  it.each(PASSKEY_ROUTES.map((route) => [`${route.method} ${route.path}`, route] as const))(
    "%s",
    async (_name, route) => {
      const before = await snapshot();
      for (const change of changes) {
        for (const response of notAnswers) {
          const answer = await owner.send(route.path, {
            method: route.method,
            body: JSON.stringify({ change, response, minutes: 0, windowMinutes: 5 }),
          });
          if (route.access === "checked") expect(answer.status).toBe(403);
          else if (route.access !== "begin") expect(answer.ok).toBe(false);
        }
      }
      expect(await snapshot()).toEqual(before);
    },
  );

  it("covers removing a passkey, a device with passkeys, and signing out with them", async () => {
    await owner.addPasskey();
    const id = await idOf(owner.authenticator);
    const removal = {
      passkeys: "remove",
      passkeyIds: [id],
      knownUse: [{ passkeyId: id, deviceIds: [] }],
    };
    const before = await snapshot();
    for (const response of notAnswers) {
      for (const [path, method, body] of [
        [`/api/auth/passkeys/${id}`, "DELETE", { response }],
        [`/api/auth/devices/${owner.deviceId}`, "DELETE", { ...removal, response }],
        ["/api/auth/logout", "POST", { ...removal, response }],
      ] as const) {
        const answer = await owner.send(path, { method, body: JSON.stringify(body) });
        expect(answer.status).toBe(403);
      }
    }
    expect(await snapshot()).toEqual(before);
  });

  it("covers every way to sign out another device", async () => {
    const phone = await ownerSession(HOST, "iPhone", owner.authenticator);
    const path = `/api/auth/devices/${phone.deviceId}`;
    const before = await snapshot();
    for (const response of notAnswers) {
      for (const [target, method, body] of [
        [path, "DELETE", undefined],
        [path, "DELETE", { response }],
        [path, "DELETE", { passkeys: "keep", response }],
        [path, "DELETE", { passkeys: "remove", passkeyIds: [], knownUse: [], response }],
        [`${path}/revoke`, "POST", { response }],
        [`${path}/revoke`, "POST", { passkeys: "keep", response }],
        ["/api/auth/passkey-changes", "POST", {
          change: { kind: "sign-out", deviceIds: [phone.deviceId] },
          response,
        }],
      ] as const) {
        const answer = await owner.send(target, { method, body: JSON.stringify(body) });
        expect(answer.status).toBe(403);
      }
    }
    expect(await snapshot()).toEqual(before);
    expect((await phone.send("/api/auth/me")).status).toBe(200);
  });

  it("signs out exactly the devices the check named", async () => {
    const phone = await ownerSession(HOST, "iPhone", owner.authenticator);
    const tablet = await ownerSession(HOST, "iPad", owner.authenticator);
    const both = { kind: "sign-out", deviceIds: [phone.deviceId, tablet.deviceId] };
    const one = await owner.answer(
      await challengeOf(owner, { kind: "sign-out", deviceIds: [phone.deviceId] }),
    );
    // Neither the list nor the older route may stretch that answer.
    for (const send of [
      () => post(owner, "/api/auth/passkey-changes", { change: both, response: one }),
      () =>
        owner.send(`/api/auth/devices/${tablet.deviceId}`, {
          method: "DELETE",
          body: JSON.stringify({ response: one }),
        }),
    ]) {
      expect((await send()).status).toBe(403);
    }
    expect((await phone.send("/api/auth/me")).status).toBe(200);
    expect((await tablet.send("/api/auth/me")).status).toBe(200);

    await owner.change(both);
    expect((await phone.send("/api/auth/me")).status).toBe(401);
    expect((await tablet.send("/api/auth/me")).status).toBe(401);
    expect((await owner.send("/api/auth/me")).status).toBe(200);
  });

  it("does not call a device free of passkeys once it has added one", async () => {
    const second = await owner.addPasskey();
    const phone = await ownerSession(HOST, "iPhone");
    const path = `/api/auth/devices/${phone.deviceId}`;
    const none = { passkeys: "remove", passkeyIds: [], knownUse: [] };
    const change = { kind: "remove", passkeyIds: [], targetDeviceId: phone.deviceId };
    const response = await owner.answer(await challengeOf(owner, change), {}, second);
    const refused = await owner.send(path, {
      method: "DELETE",
      body: JSON.stringify({ ...none, response }),
    });
    expect(refused.status).toBe(409);
    expect(await errorOf(refused)).toBe("device_passkeys_changed");
    // The same goes for a browser leaving on its own.
    const leaving = await post(phone, "/api/auth/logout", none);
    expect(await errorOf(leaving)).toBe("device_passkeys_changed");
    expect((await phone.send("/api/auth/me")).status).toBe(200);
  });

  it("has no other route or method that changes passkeys", async () => {
    const id = await idOf(owner.authenticator);
    const before = await snapshot();
    for (const [method, path] of [
      ["PATCH", `/api/auth/passkeys/${id}`],
      ["PUT", `/api/auth/passkeys/${id}`],
      ["POST", `/api/auth/passkeys/${id}`],
      ["POST", "/api/auth/passkeys"],
      ["PATCH", `/api/auth/devices/${owner.deviceId}`],
    ] as const) {
      const answer = await owner.send(path, {
        method,
        body: JSON.stringify({ name: "Renamed", approvalWindowMinutes: 15 }),
      });
      expect(answer.ok).toBe(false);
    }
    expect(await snapshot()).toEqual(before);
  });

  it("keeps reading the list and signing out this device free", async () => {
    expect((await owner.send("/api/auth/passkeys")).status).toBe(200);
    expect((await owner.send("/api/auth/logout", { method: "POST" })).status).toBe(200);
    expect(await rawHub().countPasskeys()).toBe(1);
  });
});

describe("a check is good for exactly one change", () => {
  it("does not carry over to another change, passkey, device or purpose", async () => {
    const second = await owner.addPasskey();
    const phone = await ownerSession(HOST, "iPhone", owner.authenticator);
    const [firstId, secondId] = [await idOf(owner.authenticator), await idOf(second)];
    const remove = { kind: "remove", passkeyIds: [firstId], targetDeviceId: null };
    const before = await snapshot();
    const cases: Array<[unknown, unknown, OwnerSession]> = [
      [remove, { ...remove, passkeyIds: [secondId] }, owner],
      [remove, { ...remove, targetDeviceId: owner.deviceId }, owner],
      [remove, remove, phone],
      [{ kind: "approval-window", minutes: 5 }, { kind: "approval-window", minutes: 15 }, owner],
      [{ kind: "check" }, { kind: "approval-window", minutes: 0 }, owner],
      [{ kind: "check" }, { kind: "add" }, owner],
    ];
    for (const [asked, sent, session] of cases) {
      const response = await owner.answer(await challengeOf(owner, asked));
      const refused = await post(session, "/api/auth/passkey-changes", {
        change: sent,
        response,
      });
      expect(refused.status).toBe(403);
    }
    // An answer to a delegation prompt is not a check for a change either.
    const pair = (await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, false, [
      "sign",
      "verify",
    ])) as CryptoKeyPair;
    const raw = new Uint8Array(
      (await crypto.subtle.exportKey("raw", pair.publicKey)) as ArrayBuffer,
    );
    const publicKey = btoa(String.fromCharCode(...raw))
      .replace(/\+/g, "-")
      .replace(/\//g, "_")
      .replace(/=+$/, "");
    const begun = await post(owner, "/api/auth/approval-delegations/options", {
      publicKey,
      windowMinutes: 5,
    });
    const { options } = (await begun.json()) as { options: { challenge: string } };
    const crossed = await post(owner, "/api/auth/passkey-changes", {
      change: { kind: "check" },
      response: await owner.answer(options.challenge),
    });
    expect(crossed.status).toBe(403);
    expect(await snapshot()).toEqual(before);
  });

  it("works once", async () => {
    const change = { kind: "approval-window", minutes: 15 };
    const response = await owner.answer(await challengeOf(owner, change));
    const send = () => post(owner, "/api/auth/passkey-changes", { change, response });
    expect((await send()).status).toBe(200);
    expect((await send()).status).toBe(403);
  });
});

describe("adding a passkey", () => {
  it("lets only one of two concurrent first passkeys in", async () => {
    await resetOwners();
    const [one, two] = await Promise.all([
      ownerSession(HOST, "Mac", null),
      ownerSession(HOST, "iPhone", null),
    ]);
    expect(await step(one)).toBe("add");
    const results = await Promise.all([register(one), register(two)]);
    expect(results.map(({ response }) => response.status).sort()).toEqual([201, 202]);
    expect(await rawHub().countPasskeys()).toBe(1);
  });

  it("needs an existing passkey, and the new one cannot vouch for itself", async () => {
    const added = await register(owner);
    expect(added.response.status).toBe(202);
    const { confirm } = (await added.response.json()) as { confirm: { challenge: string } };
    const selfSigned = await post(owner, "/api/auth/passkey-changes", {
      change: { kind: "add" },
      response: await added.authenticator.authenticationResponse({
        challenge: confirm.challenge,
        origin: ORIGIN,
      }),
    });
    expect(selfSigned.status).toBe(403);
    expect(await rawHub().countPasskeys()).toBe(1);
    await owner.addPasskey();
    expect(await rawHub().countPasskeys()).toBe(2);
  });
});

describe("the last passkey stays", () => {
  it("is refused alone, with its device, and on sign-out", async () => {
    const id = await idOf(owner.authenticator);
    const device = owner.deviceId;
    for (const targetDeviceId of [null, device]) {
      const begun = await post(owner, "/api/auth/passkey-changes/options", {
        change: { kind: "remove", passkeyIds: [id], targetDeviceId },
      });
      expect(begun.status).toBe(409);
      expect(await errorOf(begun)).toBe("last_passkey");
    }
    expect(await rawHub().countPasskeys()).toBe(1);
  });

  it("holds when two devices each remove one of the last two", async () => {
    const second = await owner.addPasskey();
    const phone = await ownerSession(HOST, "iPhone", second);
    const [firstId, secondId] = [await idOf(owner.authenticator), await idOf(second)];
    const removeWith = async (session: OwnerSession, id: string) => {
      const change = { kind: "remove", passkeyIds: [id], targetDeviceId: null };
      return { change, response: await session.answer(await challengeOf(session, change)) };
    };
    // Each prompt is answered with the passkey that stays, before either lands.
    const one = await removeWith(owner, secondId);
    const two = await removeWith(phone, firstId);
    const results = await Promise.all([
      post(owner, "/api/auth/passkey-changes", one),
      post(phone, "/api/auth/passkey-changes", two),
    ]);
    expect(results.filter((result) => result.ok)).toHaveLength(1);
    expect(await rawHub().countPasskeys()).toBe(1);
  });
});

describe("signing in without a passkey", () => {
  it("a setup link may add one passkey, once, on that device", async () => {
    const recovering = await ownerSession(HOST, "New Mac", null, "setup");
    const bystander = await ownerSession(HOST, "iPad", null, "invite");
    expect(await step(recovering)).toBe("recover");
    expect((await register(bystander)).response.status).toBe(202);
    expect((await register(recovering)).response.status).toBe(201);
    // The old passkey is still there, and the right is used up.
    expect(await rawHub().countPasskeys()).toBe(2);
    expect(await step(recovering)).toBeNull();
    expect((await register(recovering)).response.status).toBe(202);
  });

  it("the setup-link right ends by itself", async () => {
    const recovering = await ownerSession(HOST, "New Mac", null, "setup");
    const { passkeyRecoveryUntil } = (await rawHub().getDevice(recovering.deviceId))!;
    expect(passkeyRecoveryUntil! - Date.now()).toBeLessThanOrEqual(PASSKEY_RECOVERY_TTL_MS);
    await runInDurableObject(rawHub(), (_hub, state) => {
      state.storage.sql.exec("UPDATE devices SET passkey_recovery_until = ?", Date.now() - 1);
    });
    expect(await step(recovering)).toBe("check");
    expect((await register(recovering)).response.status).toBe(202);
  });

  it("an invited device checks with a passkey instead of adding one", async () => {
    const invited = await ownerSession(HOST, "iPad", null, "invite");
    expect(await step(invited)).toBe("check");
    const response = await owner.answer(await challengeOf(invited, { kind: "check" }));
    const checked = await post(invited, "/api/auth/passkey-changes", {
      change: { kind: "check" },
      response,
    });
    expect(checked.status).toBe(200);
    expect(await step(invited)).toBeNull();
  });

  it("asks an owner from before this release to add the first one", async () => {
    await resetOwners();
    const existing = await ownerSession(HOST, "Mac", null, "none");
    expect(await step(existing)).toBe("add");
    expect((await register(existing)).response.status).toBe(201);
    expect(await step(existing)).toBeNull();
  });
});
