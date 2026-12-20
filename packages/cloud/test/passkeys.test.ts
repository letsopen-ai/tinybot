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
  expect(verified.status).toBe(201);
  return ((await verified.json()) as { passkey: { id: string; name: string } }).passkey;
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

    // Removing the passkey leaves both signed-in devices working.
    const removed = await call(
      testEnv,
      makeRequest(`/api/auth/passkeys/${created.passkey.id}`, {
        method: "DELETE",
        cookie: deviceA.cookie,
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
    const unavailable = await call(testEnv, makeRequest("/api/auth/passkey/available"));
    await expect(unavailable.json()).resolves.toEqual({ available: false });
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
    await registerPasskey(testEnv, device.cookie, synced, "Synced passkey");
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
    const removed = await call(
      testEnv,
      makeRequest(`/api/auth/passkeys/${(await (async () => {
        const list = await call(
          testEnv,
          makeRequest("/api/auth/passkeys", { cookie: device.cookie }),
        );
        return ((await list.json()) as { passkeys: Array<{ id: string }> }).passkeys[0]!;
      })()).id}`, {
        method: "DELETE",
        cookie: device.cookie,
      }),
    );
    expect(removed.status).toBe(200);

    const afterRemoveOptions = await call(
      testEnv,
      makeRequest("/api/auth/passkey/signin/options", { method: "POST" }),
    );
    expect(afterRemoveOptions.status).toBe(404);
    await expect(afterRemoveOptions.json()).resolves.toEqual({ error: "passkey_unavailable" });
  });

  it("requires a signed-in device to register, list and remove passkeys", async () => {
    const testEnv = makeEnv({ BOOTSTRAP_CODE_HASH: await sha256Hex("unused") });
    for (const [path, method] of [
      ["/api/auth/passkeys", "GET"],
      ["/api/auth/passkeys/register/options", "POST"],
      ["/api/auth/passkeys/register/verify", "POST"],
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
    expect(registered.status).toBe(201);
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
