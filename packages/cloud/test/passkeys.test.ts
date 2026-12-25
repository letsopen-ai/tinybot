import { env, evictDurableObject, runInDurableObject } from "cloudflare:test";
import { beforeEach, describe, expect, it } from "vitest";
import worker from "../src/index";
import type { Env } from "../src/env";
import { sha256Hex } from "../src/auth/crypto";
import {
  DEVICE_COOKIE_NAME,
  HUB_INSTANCE_NAME,
} from "../src/auth/session";
import {
  MAX_REGISTRATION_WEBAUTHN_CHALLENGES_PER_DEVICE,
  MAX_SIGNIN_WEBAUTHN_CHALLENGES,
} from "../src/hub/store";
import { TestAuthenticator } from "./webauthn-helpers";

const PUBLIC_HOST = "hub.example.test";
const ORIGIN = `https://${PUBLIC_HOST}`;
const RP_ID = PUBLIC_HOST;
const ctx = {
  waitUntil() {},
  passThroughOnException() {},
} as unknown as ExecutionContext;

let ipCounter = 0;
function nextIp(): string {
  ipCounter += 1;
  return `198.18.${Math.floor(ipCounter / 200) % 200}.${(ipCounter % 200) + 1}`;
}

function makeEnv(overrides: Partial<Env> = {}): Env {
  return {
    HUB: env.HUB,
    BOT: env.BOT,
    ASSETS: env.ASSETS,
    PUBLIC_HOST,
    SESSION_SIGNING_KEY: "test-passkey-session-signing-key",
    CONNECTOR_MASTER_KEY: "test-passkey-connector-master-key",
    BOOTSTRAP_CODE_HASH: "unset",
    ...overrides,
  };
}

async function resetHub(): Promise<void> {
  const stub = env.HUB.get(env.HUB.idFromName(HUB_INSTANCE_NAME));
  await stub.listDevices();
  await runInDurableObject(stub, (_instance, state) => {
    const sql = state.storage.sql;
    sql.exec("DELETE FROM passkeys");
    sql.exec("DELETE FROM webauthn_challenges");
    sql.exec("DELETE FROM passkey_challenges");
    sql.exec("DELETE FROM approval_delegations");
    sql.exec("DELETE FROM devices");
    sql.exec("DELETE FROM device_invites");
    sql.exec("DELETE FROM hub_settings WHERE key = '__bootstrap_code_claimed'");
  });
}

function makeRequest(
  path: string,
  options: {
    method?: string;
    body?: unknown;
    cookie?: string;
    headers?: Record<string, string>;
    host?: string;
    ip?: string;
  } = {},
): Request {
  const method = options.method ?? (options.body === undefined ? "GET" : "POST");
  const headers = new Headers(options.headers);
  const host = options.host ?? PUBLIC_HOST;
  if (options.cookie) headers.set("cookie", options.cookie);
  headers.set("cf-connecting-ip", options.ip ?? nextIp());
  if (
    method !== "GET" &&
    method !== "HEAD" &&
    !headers.has("origin") &&
    options.host === undefined
  ) {
    headers.set("origin", ORIGIN);
  }
  return new Request(`https://${host}${path}`, {
    method,
    headers,
    body: options.body === undefined ? undefined : JSON.stringify(options.body),
  });
}

async function call(testEnv: Env, request: Request): Promise<Response> {
  return worker.fetch!(
    request as unknown as Parameters<NonNullable<typeof worker.fetch>>[0],
    testEnv,
    ctx,
  );
}

function cookieFrom(response: Response): string | null {
  return response.headers.get("set-cookie")?.split(";")[0] ?? null;
}

async function signInWithBootstrap(
  testEnv: Env,
  code: string,
  label = "Phone",
  ip?: string,
): Promise<{ cookie: string; deviceId: string }> {
  const response = await call(
    testEnv,
    makeRequest("/api/auth/bootstrap", { body: { code, label }, ip }),
  );
  expect(response.status).toBe(200);
  const body = (await response.json()) as { device: { id: string } };
  return { cookie: cookieFrom(response)!, deviceId: body.device.id };
}

async function registrationOptions(
  testEnv: Env,
  cookie: string,
): Promise<Record<string, unknown>> {
  const response = await call(
    testEnv,
    makeRequest("/api/auth/passkeys/register/options", { method: "POST", cookie }),
  );
  expect(response.status).toBe(200);
  return ((await response.json()) as { options: Record<string, unknown> }).options;
}

async function registerPasskey(
  testEnv: Env,
  cookie: string,
  authenticator: TestAuthenticator,
  name = "Phone passkey",
  /** An existing passkey that vouches for the new one. */
  existing?: { authenticator: TestAuthenticator; counter: number },
): Promise<{ id: string; name: string }> {
  const options = await registrationOptions(testEnv, cookie);
  const response = await authenticator.registrationResponse({
    challenge: String(options.challenge),
    origin: ORIGIN,
  });
  const verified = await call(
    testEnv,
    makeRequest("/api/auth/passkeys/register/verify", {
      cookie,
      body: { name, response },
    }),
  );
  if (!existing) {
    expect(verified.status).toBe(201);
    return ((await verified.json()) as { passkey: { id: string; name: string } }).passkey;
  }
  expect(verified.status).toBe(202);
  const { confirm } = (await verified.json()) as { confirm: { challenge: string } };
  const confirmed = await call(
    testEnv,
    makeRequest("/api/auth/passkey-changes", {
      cookie,
      body: {
        change: { kind: "add" },
        response: await existing.authenticator.authenticationResponse({
          challenge: confirm.challenge,
          origin: ORIGIN,
          counter: existing.counter,
        }),
      },
    }),
  );
  expect(confirmed.status).toBe(200);
  return ((await confirmed.json()) as { passkey: { id: string; name: string } }).passkey;
}

/** A passkey check for removing exactly these passkeys (and that device). */
async function removalAnswer(
  testEnv: Env,
  cookie: string,
  by: { authenticator: TestAuthenticator; counter: number },
  passkeyIds: string[],
  deviceId: string | null = null,
): Promise<unknown> {
  return changeAnswer(testEnv, cookie, by, { kind: "remove", passkeyIds, targetDeviceId: deviceId });
}

async function changeAnswer(
  testEnv: Env,
  cookie: string,
  by: { authenticator: TestAuthenticator; counter: number },
  change: unknown,
): Promise<unknown> {
  const begun = await call(
    testEnv,
    makeRequest("/api/auth/passkey-changes/options", {
      cookie,
      body: { change },
    }),
  );
  expect(begun.status).toBe(200);
  const { options } = (await begun.json()) as { options: { challenge: string } };
  return by.authenticator.authenticationResponse({
    challenge: options.challenge,
    origin: ORIGIN,
    counter: by.counter,
  });
}

async function signInOptions(
  testEnv: Env,
  ip?: string,
): Promise<Record<string, unknown>> {
  const response = await call(
    testEnv,
    makeRequest("/api/auth/passkey/signin/options", { method: "POST", ip }),
  );
  expect(response.status).toBe(200);
  return ((await response.json()) as { options: Record<string, unknown> }).options;
}

async function verifySignIn(
  testEnv: Env,
  response: unknown,
  label = "Passkey laptop",
  ip?: string,
): Promise<Response> {
  return call(
    testEnv,
    makeRequest("/api/auth/passkey/signin/verify", {
      body: { response, label },
      ip,
    }),
  );
}

async function bootstrapSignedIn(testEnv: Env, code: string) {
  return signInWithBootstrap(testEnv, code, "Phone");
}

beforeEach(async () => {
  await resetHub();
});

describe("passkey registration and sign-in", () => {
  it("registers a passkey and signs in through the normal device path", async () => {
    const code = "passkey-bootstrap";
    const testEnv = makeEnv({ BOOTSTRAP_CODE_HASH: await sha256Hex(code) });
    const deviceA = await bootstrapSignedIn(testEnv, code);
    const authenticator = await TestAuthenticator.create({ rpID: RP_ID });

    const options = await registrationOptions(testEnv, deviceA.cookie);
    expect(options.rp).toMatchObject({ id: RP_ID, name: "tinybots" });
    expect(options.authenticatorSelection).toMatchObject({
      residentKey: "required",
      requireResidentKey: true,
      userVerification: "required",
    });
    expect(options.attestation).toBe("none");
    expect(options.excludeCredentials).toEqual([]);

    const registration = await authenticator.registrationResponse({
      challenge: String(options.challenge),
      origin: ORIGIN,
    });
    const verified = await call(
      testEnv,
      makeRequest("/api/auth/passkeys/register/verify", {
        cookie: deviceA.cookie,
        body: { name: "MacBook Touch ID", response: registration },
      }),
    );
    expect(verified.status).toBe(201);
    const created = (await verified.json()) as {
      passkey: { id: string; name: string; createdAt: number; lastUsedAt: number | null };
    };
    expect(created.passkey.name).toBe("MacBook Touch ID");
    expect(created.passkey.lastUsedAt).toBeNull();
    expect(JSON.stringify(created)).not.toContain("credentialId");
    expect(JSON.stringify(created)).not.toContain("publicKey");

    const listed = await call(
      testEnv,
      makeRequest("/api/auth/passkeys", { cookie: deviceA.cookie }),
    );
    expect(listed.status).toBe(200);
    const body = (await listed.json()) as { passkeys: Array<Record<string, unknown>> };
    expect(body.passkeys).toHaveLength(1);
    expect(body.passkeys[0]).toMatchObject({ id: created.passkey.id, name: "MacBook Touch ID" });
    expect(body.passkeys[0]).not.toHaveProperty("credentialId");
    expect(body.passkeys[0]).not.toHaveProperty("publicKey");

    const available = await call(
      testEnv,
      makeRequest("/api/auth/passkey/available"),
    );
    expect(available.status).toBe(200);
    await expect(available.json()).resolves.toEqual({ available: true });

    const secondOptions = await registrationOptions(testEnv, deviceA.cookie);
    expect(secondOptions.excludeCredentials).toEqual([
      { id: authenticator.id, transports: ["internal"], type: "public-key" },
    ]);

    const signIn = await signInOptions(testEnv);
    expect(signIn.rpId).toBe(RP_ID);
    expect(signIn.timeout).toBe(60_000);
    expect(signIn.userVerification).toBe("required");
    expect(signIn).not.toHaveProperty("allowCredentials");
    const assertion = await authenticator.authenticationResponse({
      challenge: String(signIn.challenge),
      origin: ORIGIN,
      counter: 1,
    });
    const signedIn = await verifySignIn(testEnv, assertion);
    expect(signedIn.status).toBe(200);
    const setCookie = signedIn.headers.get("set-cookie")!;
    expect(setCookie.startsWith(`${DEVICE_COOKIE_NAME}=`)).toBe(true);
    expect(setCookie).toContain("HttpOnly");
    expect(setCookie).toContain("Secure");
    expect(setCookie).toContain("SameSite=Strict");
    const deviceB = (await signedIn.json()) as { device: { id: string; label: string } };
    expect(deviceB.device.label).toBe("Passkey laptop");
    expect(deviceB.device.id).not.toBe(deviceA.deviceId);

    const newCookie = cookieFrom(signedIn)!;
    const devices = await call(
      testEnv,
      makeRequest("/api/auth/devices", { cookie: newCookie }),
    );
    const listedDevices = (await devices.json()) as {
      devices: Array<{ id: string; label: string; current: boolean }>;
    };
    expect(listedDevices.devices).toHaveLength(2);
    expect(listedDevices.devices.find((device) => device.id === deviceB.device.id)).toMatchObject({
      label: "Passkey laptop",
      current: true,
    });

    const afterUse = await call(
      testEnv,
      makeRequest("/api/auth/passkeys", { cookie: deviceA.cookie }),
    );
    const afterUseBody = (await afterUse.json()) as {
      passkeys: Array<{ lastUsedAt: number | null }>;
    };
    expect(afterUseBody.passkeys[0]!.lastUsedAt).not.toBeNull();

    // Removing a passkey leaves both signed-in devices working.
    const replacement = await TestAuthenticator.create({ rpID: RP_ID });
    await registerPasskey(testEnv, deviceA.cookie, replacement, "Replacement", {
      authenticator,
      counter: 2,
    });
    const removed = await call(
      testEnv,
      makeRequest(`/api/auth/passkeys/${created.passkey.id}`, {
        method: "DELETE",
        cookie: deviceA.cookie,
        body: {
          response: await removalAnswer(
            testEnv,
            deviceA.cookie,
            { authenticator: replacement, counter: 1 },
            [created.passkey.id],
          ),
        },
      }),
    );
    expect(removed.status).toBe(200);
    await expect(removed.json()).resolves.toEqual({ deleted: true });
    for (const cookie of [deviceA.cookie, newCookie]) {
      const stillSignedIn = await call(
        testEnv,
        makeRequest("/api/auth/me", { cookie }),
      );
      expect(stillSignedIn.status).toBe(200);
    }
  });

  it("removes a device with exactly the chosen passkeys and leaves other passkeys alone", async () => {
    const code = "passkey-remove-device-choice";
    const testEnv = makeEnv({ BOOTSTRAP_CODE_HASH: await sha256Hex(code) });
    const deviceA = await bootstrapSignedIn(testEnv, code);
    const phonePasskey = await TestAuthenticator.create({ rpID: RP_ID });
    const first = await registerPasskey(testEnv, deviceA.cookie, phonePasskey, "Phone Face ID");

    const signIn = await signInOptions(testEnv);
    const assertion = await phonePasskey.authenticationResponse({
      challenge: String(signIn.challenge),
      origin: ORIGIN,
      counter: 1,
    });
    const signedIn = await verifySignIn(testEnv, assertion);
    expect(signedIn.status).toBe(200);
    const deviceB = (await signedIn.json()) as { device: { id: string } };
    const cookieB = cookieFrom(signedIn)!;

    const laptopPasskey = await TestAuthenticator.create({ rpID: RP_ID });
    const second = await registerPasskey(
      testEnv,
      cookieB,
      laptopPasskey,
      "Laptop Windows Hello",
      { authenticator: phonePasskey, counter: 2 },
    );

    const listed = await call(
      testEnv,
      makeRequest("/api/auth/passkeys", { cookie: cookieB }),
    );
    const passkeys = ((await listed.json()) as {
      passkeys: Array<{
        id: string;
        deviceId: string;
        usedBy: Array<{ deviceId: string; label: string }>;
        unknownUse: boolean;
      }>;
    }).passkeys;
    const firstListed = passkeys.find((passkey) => passkey.id === first.id)!;
    expect(firstListed.deviceId).toBe(deviceA.deviceId);
    expect(firstListed.usedBy.map((device) => device.deviceId).sort()).toEqual(
      [deviceA.deviceId, deviceB.device.id].sort(),
    );
    expect(firstListed.unknownUse).toBe(false);
    expect(passkeys.find((passkey) => passkey.id === second.id)?.deviceId).toBe(
      deviceB.device.id,
    );

    const removed = await call(
      testEnv,
      makeRequest(`/api/auth/devices/${deviceA.deviceId}`, {
        method: "DELETE",
        cookie: cookieB,
        body: {
          passkeys: "remove",
          passkeyIds: [first.id],
          knownUse: [{ passkeyId: first.id, deviceIds: [deviceB.device.id] }],
          response: await removalAnswer(
            testEnv,
            cookieB,
            { authenticator: laptopPasskey, counter: 1 },
            [first.id],
            deviceA.deviceId,
          ),
        },
      }),
    );
    expect(removed.status).toBe(200);
    await expect(removed.json()).resolves.toMatchObject({ removedPasskeys: 1 });

    const after = await call(
      testEnv,
      makeRequest("/api/auth/passkeys", { cookie: cookieB }),
    );
    const remaining = ((await after.json()) as {
      passkeys: Array<{ id: string; name: string }>;
    }).passkeys;
    expect(remaining.map((passkey) => passkey.id)).toEqual([second.id]);
    expect(remaining[0]!.name).toBe("Laptop Windows Hello");

    const devices = await call(
      testEnv,
      makeRequest("/api/auth/devices", { cookie: cookieB }),
    );
    const deviceList = ((await devices.json()) as {
      devices: Array<{ id: string; revokedAt: number | null }>;
    }).devices;
    expect(deviceList.find((device) => device.id === deviceA.deviceId)?.revokedAt).not.toBeNull();

    // The removed passkey no longer signs in, while the other device's passkey does.
    const staleOptions = await signInOptions(testEnv);
    const staleAssertion = await phonePasskey.authenticationResponse({
      challenge: String(staleOptions.challenge),
      origin: ORIGIN,
      counter: 3,
    });
    expect((await verifySignIn(testEnv, staleAssertion)).status).toBe(401);

    const keptOptions = await signInOptions(testEnv);
    const keptAssertion = await laptopPasskey.authenticationResponse({
      challenge: String(keptOptions.challenge),
      origin: ORIGIN,
      counter: 2,
    });
    expect((await verifySignIn(testEnv, keptAssertion)).status).toBe(200);

    // Repeating the old choice is stale: the device has no passkeys left.
    const repeated = await call(
      testEnv,
      makeRequest(`/api/auth/devices/${deviceA.deviceId}`, {
        method: "DELETE",
        cookie: cookieB,
        body: {
          passkeys: "remove",
          passkeyIds: [first.id],
          knownUse: [{ passkeyId: first.id, deviceIds: [deviceB.device.id] }],
          response: await removalAnswer(
            testEnv,
            cookieB,
            { authenticator: laptopPasskey, counter: 3 },
            [first.id],
            deviceA.deviceId,
          ),
        },
      }),
    );
    expect(repeated.status).toBe(409);
    await expect(repeated.json()).resolves.toEqual({ error: "device_passkeys_changed" });
  });

  it("keeps passkeys when the passkey choice is omitted or explicit", async () => {
    const code = "passkey-remove-device-keep";
    const testEnv = makeEnv({ BOOTSTRAP_CODE_HASH: await sha256Hex(code) });
    const deviceA = await bootstrapSignedIn(testEnv, code);
    const authenticator = await TestAuthenticator.create({ rpID: RP_ID });
    const passkey = await registerPasskey(testEnv, deviceA.cookie, authenticator, "Kept passkey");
    const hub = env.HUB.get(env.HUB.idFromName(HUB_INSTANCE_NAME));
    await hub.createDevice({ id: "dev_other", label: "Other", tokenHash: "other-token" });

    const omitted = await call(
      testEnv,
      makeRequest(`/api/auth/devices/${deviceA.deviceId}`, {
        method: "DELETE",
        cookie: deviceA.cookie,
      }),
    );
    expect(omitted.status).toBe(200);
    await expect(omitted.json()).resolves.toMatchObject({ removedPasskeys: 0 });

    const stillListed = await call(
      testEnv,
      makeRequest("/api/auth/passkeys", { cookie: deviceA.cookie }),
    );
    // The current device cookie is cleared, so authenticate with the other device.
    expect(stillListed.status).toBe(401);
    const hubPasskeys = await hub.listPasskeys();
    expect(hubPasskeys.map((entry) => entry.id)).toEqual([passkey.id]);

    const options = await signInOptions(testEnv);
    const assertion = await authenticator.authenticationResponse({
      challenge: String(options.challenge),
      origin: ORIGIN,
      counter: 1,
    });
    const signedIn = await verifySignIn(testEnv, assertion);
    expect(signedIn.status).toBe(200);
    const cookie = cookieFrom(signedIn)!;

    const explicitKeep = await call(
      testEnv,
      makeRequest("/api/auth/devices/dev_other", {
        method: "DELETE",
        cookie,
        body: {
          passkeys: "keep",
          response: await changeAnswer(testEnv, cookie, { authenticator, counter: 2 }, {
            kind: "sign-out",
            deviceIds: ["dev_other"],
          }),
        },
      }),
    );
    expect(explicitKeep.status).toBe(200);
    expect((await hub.listPasskeys()).map((entry) => entry.id)).toEqual([passkey.id]);
  });

  it("removes the chosen passkey when the current device signs out", async () => {
    const code = "passkey-logout-choice";
    const testEnv = makeEnv({ BOOTSTRAP_CODE_HASH: await sha256Hex(code) });
    const deviceA = await bootstrapSignedIn(testEnv, code);
    const authenticator = await TestAuthenticator.create({ rpID: RP_ID });
    const first = await registerPasskey(testEnv, deviceA.cookie, authenticator, "First passkey");
    const hub = env.HUB.get(env.HUB.idFromName(HUB_INSTANCE_NAME));
    expect((await hub.getDevice(deviceA.deviceId))?.signInPasskeyId).toBeNull();
    expect((await hub.getDevice(deviceA.deviceId))?.passkeySignInUnknown).toBe(false);

    const options = await signInOptions(testEnv);
    const assertion = await authenticator.authenticationResponse({
      challenge: String(options.challenge),
      origin: ORIGIN,
      counter: 1,
    });
    const signedIn = await verifySignIn(testEnv, assertion);
    expect(signedIn.status).toBe(200);
    const deviceB = (await signedIn.json()) as { device: { id: string } };
    const cookieB = cookieFrom(signedIn)!;
    expect((await hub.getDevice(deviceB.device.id))?.signInPasskeyId).toBe(first.id);
    const secondAuthenticator = await TestAuthenticator.create({ rpID: RP_ID });
    const second = await registerPasskey(
      testEnv,
      cookieB,
      secondAuthenticator,
      "Sign-out passkey",
      { authenticator, counter: 2 },
    );

    const logout = await call(
      testEnv,
      makeRequest("/api/auth/logout", {
        method: "POST",
        cookie: cookieB,
        body: {
          passkeys: "remove",
          passkeyIds: [second.id],
          knownUse: [{ passkeyId: second.id, deviceIds: [] }],
          response: await removalAnswer(
            testEnv,
            cookieB,
            { authenticator, counter: 3 },
            [second.id],
            deviceB.device.id,
          ),
        },
      }),
    );
    expect(logout.status).toBe(200);
    expect(logout.headers.get("set-cookie")).toContain("Max-Age=0");
    expect((await hub.listPasskeys()).map((entry) => entry.id)).toEqual([first.id]);
    const stillSignedIn = await call(
      testEnv,
      makeRequest("/api/auth/me", { cookie: deviceA.cookie }),
    );
    expect(stillSignedIn.status).toBe(200);
    const unavailableOptions = await signInOptions(testEnv);
    const removedAssertion = await secondAuthenticator.authenticationResponse({
      challenge: String(unavailableOptions.challenge),
      origin: ORIGIN,
      counter: 1,
    });
    expect((await verifySignIn(testEnv, removedAssertion)).status).toBe(401);
  });

  it("returns a conflict when passkey use changes after the dialog opens", async () => {
    const code = "passkey-remove-device-conflict";
    const testEnv = makeEnv({ BOOTSTRAP_CODE_HASH: await sha256Hex(code) });
    const deviceA = await bootstrapSignedIn(testEnv, code);
    const authenticator = await TestAuthenticator.create({ rpID: RP_ID });
    const passkey = await registerPasskey(testEnv, deviceA.cookie, authenticator, "Shared passkey");
    const spare = await TestAuthenticator.create({ rpID: RP_ID });
    const spareRow = await registerPasskey(testEnv, deviceA.cookie, spare, "Spare", {
      authenticator,
      counter: 1,
    });
    // The spare came from another device, so removing this one leaves it.
    await env.HUB.get(env.HUB.idFromName(HUB_INSTANCE_NAME)).createDevice({
      id: "dev_spare",
      label: "Spare",
      tokenHash: "spare-token",
    });
    await runInDurableObject(
      env.HUB.get(env.HUB.idFromName(HUB_INSTANCE_NAME)),
      (_instance, state) => {
        state.storage.sql.exec(
          "UPDATE passkeys SET device_id = 'dev_spare' WHERE id = ?",
          spareRow.id,
        );
      },
    );
    let spareCounter = 0;
    const answer = (cookie: string) =>
      removalAnswer(
        testEnv,
        cookie,
        { authenticator: spare, counter: (spareCounter += 1) },
        [passkey.id],
        deviceA.deviceId,
      );

    // The dialog opened before any other device signed in with this passkey.
    const options = await signInOptions(testEnv);
    const assertion = await authenticator.authenticationResponse({
      challenge: String(options.challenge),
      origin: ORIGIN,
      counter: 2,
    });
    const signedIn = await verifySignIn(testEnv, assertion);
    expect(signedIn.status).toBe(200);
    const deviceB = (await signedIn.json()) as { device: { id: string } };
    const cookieB = cookieFrom(signedIn)!;

    const stale = await call(
      testEnv,
      makeRequest(`/api/auth/devices/${deviceA.deviceId}`, {
        method: "DELETE",
        cookie: cookieB,
        body: {
          passkeys: "remove",
          passkeyIds: [passkey.id],
          knownUse: [{ passkeyId: passkey.id, deviceIds: [] }],
          response: await answer(cookieB),
        },
      }),
    );
    expect(stale.status).toBe(409);
    await expect(stale.json()).resolves.toEqual({ error: "device_passkeys_changed" });
    const devicesAfterConflict = await call(
      testEnv,
      makeRequest("/api/auth/devices", { cookie: cookieB }),
    );
    const listed = ((await devicesAfterConflict.json()) as {
      devices: Array<{ id: string; revokedAt: number | null }>;
    }).devices;
    expect(listed.find((device) => device.id === deviceA.deviceId)?.revokedAt).toBeNull();
    expect((await env.HUB.get(env.HUB.idFromName(HUB_INSTANCE_NAME)).listPasskeys()).length).toBe(2);

    const fresh = await call(
      testEnv,
      makeRequest(`/api/auth/devices/${deviceA.deviceId}`, {
        method: "DELETE",
        cookie: cookieB,
        body: {
          passkeys: "remove",
          passkeyIds: [passkey.id],
          knownUse: [{ passkeyId: passkey.id, deviceIds: [deviceB.device.id] }],
          response: await answer(cookieB),
        },
      }),
    );
    expect(fresh.status).toBe(200);
  });

  it("marks older sign-ins as unknown and applies the same check to direct passkey removal", async () => {
    const code = "passkey-usage-unknown";
    const testEnv = makeEnv({ BOOTSTRAP_CODE_HASH: await sha256Hex(code) });
    const deviceA = await bootstrapSignedIn(testEnv, code);
    const authenticator = await TestAuthenticator.create({ rpID: RP_ID });
    const passkey = await registerPasskey(testEnv, deviceA.cookie, authenticator, "Old passkey");
    const spare = await TestAuthenticator.create({ rpID: RP_ID });
    await registerPasskey(testEnv, deviceA.cookie, spare, "Spare", { authenticator, counter: 1 });

    const hub = env.HUB.get(env.HUB.idFromName(HUB_INSTANCE_NAME));
    const legacy = await hub.createDevice({
      id: "dev_legacy_usage",
      label: "Older laptop",
      tokenHash: "legacy-usage-token",
    });
    const freshList = await call(
      testEnv,
      makeRequest("/api/auth/passkeys", { cookie: deviceA.cookie }),
    );
    const freshPasskey = ((await freshList.json()) as {
      passkeys: Array<{ id: string; unknownUse: boolean }>;
    }).passkeys.find((entry) => entry.id === passkey.id)!;
    expect(freshPasskey.unknownUse).toBe(false);

    await runInDurableObject(hub, (_instance, state) => {
      state.storage.sql.exec(
        "UPDATE devices SET passkey_signin_unknown = 1 WHERE id = ?",
        legacy.id,
      );
    });

    const unknownList = await call(
      testEnv,
      makeRequest("/api/auth/passkeys", { cookie: deviceA.cookie }),
    );
    const unknownPasskey = ((await unknownList.json()) as {
      passkeys: Array<{ id: string; usedBy: Array<{ deviceId: string }>; unknownUse: boolean }>;
    }).passkeys.find((entry) => entry.id === passkey.id)!;
    expect(unknownPasskey.unknownUse).toBe(true);
    expect(unknownPasskey.usedBy.map((device) => device.deviceId)).toEqual([deviceA.deviceId]);

    // Sign in from a recorded device, then remove the passkey directly only
    // after confirming the current known users.
    const options = await signInOptions(testEnv);
    const assertion = await authenticator.authenticationResponse({
      challenge: String(options.challenge),
      origin: ORIGIN,
      counter: 2,
    });
    const signedIn = await verifySignIn(testEnv, assertion);
    const cookieB = cookieFrom(signedIn)!;
    const deviceB = (await signedIn.json()) as { device: { id: string } };

    const conflict = await call(
      testEnv,
      makeRequest(`/api/auth/passkeys/${passkey.id}`, {
        method: "DELETE",
        cookie: cookieB,
        body: {
          knownUsedBy: [deviceA.deviceId],
          response: await removalAnswer(
            testEnv,
            cookieB,
            { authenticator: spare, counter: 1 },
            [passkey.id],
          ),
        },
      }),
    );
    expect(conflict.status).toBe(409);
    expect((await hub.listPasskeys()).length).toBe(2);

    const removed = await call(
      testEnv,
      makeRequest(`/api/auth/passkeys/${passkey.id}`, {
        method: "DELETE",
        cookie: cookieB,
        body: {
          knownUsedBy: [deviceA.deviceId, deviceB.device.id],
          response: await removalAnswer(
            testEnv,
            cookieB,
            { authenticator: spare, counter: 2 },
            [passkey.id],
          ),
        },
      }),
    );
    expect(removed.status).toBe(200);
    await expect(removed.json()).resolves.toEqual({ deleted: true });
    for (const cookie of [deviceA.cookie, cookieB]) {
      const me = await call(testEnv, makeRequest("/api/auth/me", { cookie }));
      expect(me.status).toBe(200);
    }
  });

  it("returns the usual invalid-passkey error when the passkey is deleted during sign-in", async () => {
    const code = "passkey-deleted-during-signin";
    const testEnv = makeEnv({ BOOTSTRAP_CODE_HASH: await sha256Hex(code) });
    const device = await bootstrapSignedIn(testEnv, code);
    const authenticator = await TestAuthenticator.create({ rpID: RP_ID });
    const passkey = await registerPasskey(testEnv, device.cookie, authenticator, "Short-lived passkey");
    const options = await signInOptions(testEnv);
    const assertion = await authenticator.authenticationResponse({
      challenge: String(options.challenge),
      origin: ORIGIN,
      counter: 1,
    });

    const realHub = env.HUB.get(env.HUB.idFromName(HUB_INSTANCE_NAME));
    const fakeHub = {
      consumeWebAuthnChallenge: (input: never) => realHub.consumeWebAuthnChallenge(input),
      getPasskeyByCredentialId: (credentialId: string) =>
        realHub.getPasskeyByCredentialId(credentialId),
      signInDevice: async (input: never) => {
        await runInDurableObject(realHub, (_hub, state) => {
          state.storage.sql.exec("DELETE FROM passkeys WHERE id = ?", passkey.id);
        });
        return realHub.signInDevice(input);
      },
    };
    const racingEnv = {
      ...testEnv,
      HUB: {
        idFromName: () => "hub",
        get: () => fakeHub,
      },
    } as unknown as Env;

    const result = await verifySignIn(racingEnv, assertion);
    expect(result.status).toBe(401);
    expect(result.headers.get("set-cookie")).toBeNull();
    await expect(result.json()).resolves.toEqual({ error: "invalid_passkey" });
    expect(await realHub.listPasskeys()).toHaveLength(0);
  });

  it("rejects wrong origin, rpID, challenge and missing user verification", async () => {
    const code = "passkey-wrong-values";
    const testEnv = makeEnv({ BOOTSTRAP_CODE_HASH: await sha256Hex(code) });
    const device = await bootstrapSignedIn(testEnv, code);
    const authenticator = await TestAuthenticator.create({ rpID: RP_ID });
    await registerPasskey(testEnv, device.cookie, authenticator);

    async function rejected(
      makeResponse: (challenge: string) => Promise<unknown>,
      expectedStatus = 401,
    ): Promise<void> {
      const options = await signInOptions(testEnv);
      const response = await makeResponse(String(options.challenge));
      const result = await verifySignIn(testEnv, response);
      expect(result.status).toBe(expectedStatus);
      expect(result.headers.get("set-cookie")).toBeNull();
      await expect(result.json()).resolves.toEqual({ error: "invalid_passkey" });
    }

    await rejected((challenge) =>
      authenticator.authenticationResponse({
        challenge,
        origin: "https://evil.example",
      }),
    );
    await rejected((challenge) =>
      authenticator.authenticationResponse({
        challenge,
        origin: ORIGIN,
        rpID: "evil.example",
      }),
    );
    await rejected((challenge) =>
      authenticator.authenticationResponse({
        challenge: `${challenge}x`,
        origin: ORIGIN,
      }),
    );
    await rejected((challenge) =>
      authenticator.authenticationResponse({
        challenge,
        origin: ORIGIN,
        userVerified: false,
      }),
    );

    const registration = await registrationOptions(testEnv, device.cookie);
    const noUv = await authenticator.registrationResponse({
      challenge: String(registration.challenge),
      origin: ORIGIN,
      userVerified: false,
    });
    const noUvResponse = await call(
      testEnv,
      makeRequest("/api/auth/passkeys/register/verify", {
        cookie: device.cookie,
        body: { response: noUv },
      }),
    );
    expect(noUvResponse.status).toBe(400);
    await expect(noUvResponse.json()).resolves.toEqual({ error: "invalid_passkey" });
  });

  it("consumes challenges once, for their purpose, before expiry, and checks counters", async () => {
    const code = "passkey-challenge-rules";
    const testEnv = makeEnv({ BOOTSTRAP_CODE_HASH: await sha256Hex(code) });
    const device = await bootstrapSignedIn(testEnv, code);
    const authenticator = await TestAuthenticator.create({ rpID: RP_ID });
    await registerPasskey(testEnv, device.cookie, authenticator);

    // A registration challenge cannot be used to sign in.
    const registration = await registrationOptions(testEnv, device.cookie);
    const assertionForRegistration = await authenticator.authenticationResponse({
      challenge: String(registration.challenge),
      origin: ORIGIN,
    });
    const wrongPurpose = await verifySignIn(testEnv, assertionForRegistration);
    expect(wrongPurpose.status).toBe(401);

    // A sign-in challenge cannot be used to register.
    const signIn = await signInOptions(testEnv);
    const registrationForSignIn = await authenticator.registrationResponse({
      challenge: String(signIn.challenge),
      origin: ORIGIN,
    });
    const wrongRegistrationPurpose = await call(
      testEnv,
      makeRequest("/api/auth/passkeys/register/verify", {
        cookie: device.cookie,
        body: { response: registrationForSignIn },
      }),
    );
    expect(wrongRegistrationPurpose.status).toBe(400);

    // Expired challenges fail and are gone.
    const expired = await signInOptions(testEnv);
    const hub = env.HUB.get(env.HUB.idFromName(HUB_INSTANCE_NAME));
    await runInDurableObject(hub, (_instance, state) => {
      state.storage.sql.exec(
        "UPDATE webauthn_challenges SET expires_at = ? WHERE challenge = ?",
        Date.now() - 1,
        String(expired.challenge),
      );
    });
    const expiredAssertion = await authenticator.authenticationResponse({
      challenge: String(expired.challenge),
      origin: ORIGIN,
    });
    const expiredResult = await verifySignIn(testEnv, expiredAssertion);
    expect(expiredResult.status).toBe(401);
    await expect(expiredResult.json()).resolves.toEqual({ error: "invalid_passkey" });

    // A replayed response fails because its challenge is already consumed.
    const fresh = await signInOptions(testEnv);
    const assertion = await authenticator.authenticationResponse({
      challenge: String(fresh.challenge),
      origin: ORIGIN,
      counter: 1,
    });
    const first = await verifySignIn(testEnv, assertion);
    expect(first.status).toBe(200);
    const replay = await verifySignIn(testEnv, assertion);
    expect(replay.status).toBe(401);
    expect(replay.headers.get("set-cookie")).toBeNull();

    // A lower (replayed) signature counter fails even with a new challenge.
    const next = await signInOptions(testEnv);
    const replayedCounter = await authenticator.authenticationResponse({
      challenge: String(next.challenge),
      origin: ORIGIN,
      counter: 1,
    });
    const counterRejected = await verifySignIn(testEnv, replayedCounter);
    expect(counterRejected.status).toBe(401);

    // Synced passkeys report zero. A credential stored at zero accepts zero.
    const synced = await TestAuthenticator.create({ rpID: RP_ID });
    await registerPasskey(testEnv, device.cookie, synced, "Synced passkey", {
      authenticator,
      counter: 2,
    });
    const syncOptions = await signInOptions(testEnv);
    const syncAssertion = await synced.authenticationResponse({
      challenge: String(syncOptions.challenge),
      origin: ORIGIN,
      counter: 0,
    });
    const syncResult = await verifySignIn(testEnv, syncAssertion);
    expect(syncResult.status).toBe(200);
  });

  it("gives the same generic error for unknown credentials and bad signatures", async () => {
    const code = "passkey-generic-errors";
    const testEnv = makeEnv({ BOOTSTRAP_CODE_HASH: await sha256Hex(code) });
    const device = await bootstrapSignedIn(testEnv, code);
    const authenticator = await TestAuthenticator.create({ rpID: RP_ID });
    await registerPasskey(testEnv, device.cookie, authenticator);

    const unknown = await TestAuthenticator.create({ rpID: RP_ID });
    const unknownOptions = await signInOptions(testEnv);
    const unknownResponse = await unknown.authenticationResponse({
      challenge: String(unknownOptions.challenge),
      origin: ORIGIN,
    });
    const unknownResult = await verifySignIn(testEnv, unknownResponse);
    expect(unknownResult.status).toBe(401);
    const unknownBody = await unknownResult.json();
    expect(unknownBody).toEqual({ error: "invalid_passkey" });

    const badSignatureOptions = await signInOptions(testEnv);
    const badSignature = await authenticator.authenticationResponse({
      challenge: String(badSignatureOptions.challenge),
      origin: ORIGIN,
      badSignature: true,
    });
    const badResult = await verifySignIn(testEnv, badSignature);
    expect(badResult.status).toBe(401);
    expect(await badResult.json()).toEqual(unknownBody);
    expect(badResult.headers.get("set-cookie")).toBeNull();

    // Removing a credential makes sign-in with it fail, without revealing why.
    const spare = await TestAuthenticator.create({ rpID: RP_ID });
    await registerPasskey(testEnv, device.cookie, spare, "Spare", { authenticator, counter: 1 });
    const hub = env.HUB.get(env.HUB.idFromName(HUB_INSTANCE_NAME));
    const { id } = (await hub.getPasskeyByCredentialId(authenticator.id))!;
    const removed = await call(
      testEnv,
      makeRequest(`/api/auth/passkeys/${id}`, {
        method: "DELETE",
        cookie: device.cookie,
        body: {
          response: await removalAnswer(
            testEnv,
            device.cookie,
            { authenticator: spare, counter: 1 },
            [id],
          ),
        },
      }),
    );
    expect(removed.status).toBe(200);

    const afterRemoveOptions = await signInOptions(testEnv);
    const afterRemove = await verifySignIn(
      testEnv,
      await authenticator.authenticationResponse({
        challenge: String(afterRemoveOptions.challenge),
        origin: ORIGIN,
        counter: 2,
      }),
    );
    expect(afterRemove.status).toBe(401);
    expect(await afterRemove.json()).toEqual(unknownBody);
  });

  it("requires a signed-in device to register, list and remove passkeys", async () => {
    const testEnv = makeEnv({ BOOTSTRAP_CODE_HASH: await sha256Hex("unused") });
    for (const [path, method] of [
      ["/api/auth/passkeys", "GET"],
      ["/api/auth/passkeys/register/options", "POST"],
      ["/api/auth/passkeys/register/verify", "POST"],
      ["/api/auth/passkey-changes/options", "POST"],
      ["/api/auth/passkey-changes", "POST"],
      ["/api/auth/approval-delegations/options", "POST"],
      ["/api/auth/approval-delegations", "POST"],
      ["/api/auth/passkeys/pk_missing", "DELETE"],
    ] as const) {
      const response = await call(testEnv, makeRequest(path, { method }));
      expect(response.status).toBe(401);
      await expect(response.json()).resolves.toEqual({ error: "unauthorized" });
    }
    const available = await call(testEnv, makeRequest("/api/auth/passkey/available"));
    await expect(available.json()).resolves.toEqual({ available: false });
  });

  it("rate limits passkey sign-in attempts per client IP", async () => {
    const code = "passkey-rate-limit";
    const testEnv = makeEnv({ BOOTSTRAP_CODE_HASH: await sha256Hex(code) });
    const device = await bootstrapSignedIn(testEnv, code);
    const authenticator = await TestAuthenticator.create({ rpID: RP_ID });
    await registerPasskey(testEnv, device.cookie, authenticator);

    const ip = "203.0.113.77";
    for (let attempt = 0; attempt < 30; attempt += 1) {
      const response = await call(
        testEnv,
        makeRequest("/api/auth/passkey/signin/options", { method: "POST", ip }),
      );
      expect(response.status).toBe(200);
    }
    const limited = await call(
      testEnv,
      makeRequest("/api/auth/passkey/signin/options", { method: "POST", ip }),
    );
    expect(limited.status).toBe(429);
    await expect(limited.json()).resolves.toEqual({ error: "rate_limited" });
    expect(Number(limited.headers.get("retry-after"))).toBeGreaterThan(0);
    const otherIp = await call(
      testEnv,
      makeRequest("/api/auth/passkey/signin/options", {
        method: "POST",
        ip: "203.0.113.78",
      }),
    );
    expect(otherIp.status).toBe(200);
  });

  it("keeps passkeys and challenges across a Hub restart", async () => {
    const code = "passkey-restart";
    const testEnv = makeEnv({ BOOTSTRAP_CODE_HASH: await sha256Hex(code) });
    const device = await bootstrapSignedIn(testEnv, code);
    const authenticator = await TestAuthenticator.create({ rpID: RP_ID });
    await registerPasskey(testEnv, device.cookie, authenticator);
    const options = await signInOptions(testEnv);
    const assertion = await authenticator.authenticationResponse({
      challenge: String(options.challenge),
      origin: ORIGIN,
      counter: 1,
    });

    const hub = env.HUB.get(env.HUB.idFromName(HUB_INSTANCE_NAME));
    await evictDurableObject(hub as never);

    const listed = await call(
      testEnv,
      makeRequest("/api/auth/passkeys", { cookie: device.cookie }),
    );
    expect(listed.status).toBe(200);
    expect(((await listed.json()) as { passkeys: unknown[] }).passkeys).toHaveLength(1);

    const signedIn = await verifySignIn(testEnv, assertion);
    expect(signedIn.status).toBe(200);
  });

  it("does not let public sign-in options evict an owner's pending challenges", async () => {
    const code = "passkey-flood";
    const testEnv = makeEnv({ BOOTSTRAP_CODE_HASH: await sha256Hex(code) });
    const device = await bootstrapSignedIn(testEnv, code);
    const first = await TestAuthenticator.create({ rpID: RP_ID });
    await registerPasskey(testEnv, device.cookie, first);

    const pendingSignIn = await signInOptions(testEnv);
    const pendingRegistration = await registrationOptions(testEnv, device.cookie);
    const second = await TestAuthenticator.create({ rpID: RP_ID });

    for (let index = 1; index <= 100; index += 1) {
      const response = await call(
        testEnv,
        makeRequest("/api/auth/passkey/signin/options", {
          method: "POST",
          ip: `198.51.100.${index}`,
        }),
      );
      expect(response.status).toBe(200);
    }

    const assertion = await first.authenticationResponse({
      challenge: String(pendingSignIn.challenge),
      origin: ORIGIN,
      counter: 1,
    });
    const signedIn = await verifySignIn(testEnv, assertion);
    expect(signedIn.status).toBe(200);

    const registration = await second.registrationResponse({
      challenge: String(pendingRegistration.challenge),
      origin: ORIGIN,
    });
    const registered = await call(
      testEnv,
      makeRequest("/api/auth/passkeys/register/verify", {
        cookie: device.cookie,
        body: { name: "Second passkey", response: registration },
      }),
    );
    // The challenge survived. An existing passkey still has to vouch for it.
    expect(registered.status).toBe(202);
  });

  it("caps sign-in and per-device registration challenges separately", async () => {
    const hub = env.HUB.get(env.HUB.idFromName(HUB_INSTANCE_NAME));
    for (let index = 0; index < MAX_SIGNIN_WEBAUTHN_CHALLENGES + 3; index += 1) {
      await hub.createWebAuthnChallenge({
        challenge: `signin-challenge-${index}`,
        purpose: "signin",
        deviceId: null,
        expiresAt: Date.now() + 60_000,
        createdAt: Date.now() + index,
      });
    }
    const deviceA = await hub.createDevice({
      id: "dev_cap_a",
      label: "Cap A",
      tokenHash: "token-cap-a",
      createdAt: 1,
    });
    const deviceB = await hub.createDevice({
      id: "dev_cap_b",
      label: "Cap B",
      tokenHash: "token-cap-b",
      createdAt: 1,
    });
    await hub.createWebAuthnChallenge({
      challenge: "registration-device-b",
      purpose: "register",
      deviceId: deviceB.id,
      expiresAt: Date.now() + 60_000,
      createdAt: Date.now(),
    });
    for (let index = 0; index < MAX_REGISTRATION_WEBAUTHN_CHALLENGES_PER_DEVICE + 2; index += 1) {
      await hub.createWebAuthnChallenge({
        challenge: `registration-device-a-${index}`,
        purpose: "register",
        deviceId: deviceA.id,
        expiresAt: Date.now() + 60_000,
        createdAt: Date.now() + index,
      });
    }
    await runInDurableObject(hub, (_instance, state) => {
      const sql = state.storage.sql;
      const signin = sql
        .exec<{ challenge: string }>(
          "SELECT challenge FROM webauthn_challenges WHERE purpose = 'signin' ORDER BY created_at ASC, rowid ASC",
        )
        .toArray();
      expect(signin).toHaveLength(MAX_SIGNIN_WEBAUTHN_CHALLENGES);
      expect(signin.map((row) => row.challenge)).not.toContain("signin-challenge-0");
      expect(signin.map((row) => row.challenge)).toContain(
        `signin-challenge-${MAX_SIGNIN_WEBAUTHN_CHALLENGES + 2}`,
      );

      const registration = sql
        .exec<{ challenge: string; device_id: string }>(
          "SELECT challenge, device_id FROM webauthn_challenges WHERE purpose = 'register' ORDER BY created_at ASC, rowid ASC",
        )
        .toArray();
      const forA = registration.filter((row) => row.device_id === deviceA.id);
      expect(forA).toHaveLength(MAX_REGISTRATION_WEBAUTHN_CHALLENGES_PER_DEVICE);
      expect(forA.map((row) => row.challenge)).not.toContain("registration-device-a-0");
      expect(registration.some((row) => row.challenge === "registration-device-b")).toBe(
        true,
      );
    });
  });
});
