import { env, runInDurableObject } from "cloudflare:test";
import { beforeEach, describe, expect, it } from "vitest";
import worker from "../src/index";
import type { Env } from "../src/env";
import { sha256Hex } from "../src/auth/crypto";
import { DEVICE_COOKIE_NAME, HUB_INSTANCE_NAME } from "../src/auth/session";

const ctx = {
  waitUntil() {},
  passThroughOnException() {},
} as unknown as ExecutionContext;

let ipCounter = 0;
function nextIp(): string {
  ipCounter += 1;
  return `198.51.100.${(ipCounter % 200) + 1}`;
}

function makeEnv(overrides: Partial<Env> = {}): Env {
  return {
    HUB: env.HUB,
    BOT: env.BOT,
    ASSETS: env.ASSETS,
    PUBLIC_HOST: "hub.example.test",
    SESSION_SIGNING_KEY: "test-session-signing-key",
    CONNECTOR_MASTER_KEY: "test-connector-master-key",
    BOOTSTRAP_CODE_HASH: "unset",
    ...overrides,
  };
}

async function resetHub(): Promise<void> {
  const stub = env.HUB.get(env.HUB.idFromName(HUB_INSTANCE_NAME));
  await stub.listDevices();
  await runInDurableObject(stub, (_instance, state) => {
    const sql = state.storage.sql;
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
  const host = options.host ?? "hub.example.test";
  if (options.cookie) {
    headers.set("cookie", options.cookie);
  }
  headers.set("cf-connecting-ip", options.ip ?? nextIp());
  if (
    method !== "GET" &&
    method !== "HEAD" &&
    !headers.has("origin") &&
    options.host === undefined
  ) {
    headers.set("origin", `https://${host}`);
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
  const header = response.headers.get("set-cookie");
  if (!header) {
    return null;
  }
  return header.split(";")[0] ?? null;
}

async function signInWithBootstrap(
  testEnv: Env,
  code: string,
  label = "Phone",
  ip?: string,
): Promise<{ response: Response; cookie: string; deviceId: string }> {
  const response = await call(
    testEnv,
    makeRequest("/api/auth/bootstrap", {
      body: { code, label },
      ip,
    }),
  );
  expect(response.status).toBe(200);
  const cookie = cookieFrom(response);
  expect(cookie).toBeTruthy();
  const body = (await response.json()) as { device: { id: string } };
  return { response, cookie: cookie!, deviceId: body.device.id };
}

beforeEach(async () => {
  await resetHub();
});

describe("Worker authentication", () => {
  it("exchanges a bootstrap code once for a signed-in device cookie", async () => {
    const code = "bootstrap-code-one";
    const testEnv = makeEnv({ BOOTSTRAP_CODE_HASH: await sha256Hex(code) });

    const bad = await call(
      testEnv,
      makeRequest("/api/auth/bootstrap", { body: { code: "wrong", label: "Phone" } }),
    );
    expect(bad.status).toBe(401);
    expect(bad.headers.get("set-cookie")).toBeNull();

    const ok = await call(
      testEnv,
      makeRequest("/api/auth/bootstrap", { body: { code, label: "Phone" } }),
    );
    expect(ok.status).toBe(200);
    expect(DEVICE_COOKIE_NAME.startsWith("__Host-")).toBe(true);
    expect(DEVICE_COOKIE_NAME).toBe("__Host-tinybot_session");
    const setCookie = ok.headers.get("set-cookie")!;
    expect(setCookie.startsWith(`${DEVICE_COOKIE_NAME}=`)).toBe(true);
    expect(setCookie).toContain("Path=/");
    expect(setCookie).toContain("HttpOnly");
    expect(setCookie).toContain("Secure");
    expect(setCookie).toContain("SameSite=Strict");
    expect(setCookie).not.toContain("Domain=");

    const body = (await ok.json()) as {
      device: Record<string, unknown>;
    };
    expect(body.device.label).toBe("Phone");
    expect(body.device).not.toHaveProperty("tokenHash");
    const cookie = cookieFrom(ok)!;

    const reused = await call(
      testEnv,
      makeRequest("/api/auth/bootstrap", { body: { code, label: "Other phone" } }),
    );
    expect(reused.status).toBe(401);
    expect(reused.headers.get("set-cookie")).toBeNull();

    const unauthenticated = await call(testEnv, makeRequest("/api/auth/devices"));
    expect(unauthenticated.status).toBe(401);

    const devices = await call(
      testEnv,
      makeRequest("/api/auth/devices", { cookie }),
    );
    expect(devices.status).toBe(200);
    const listed = (await devices.json()) as {
      devices: Array<{ id: string; current: boolean; label: string }>;
    };
    expect(listed.devices).toHaveLength(1);
    expect(listed.devices[0]).toMatchObject({
      id: body.device.id,
      label: "Phone",
      current: true,
    });
  });

  it("allows only one simultaneous bootstrap use", async () => {
    const code = "bootstrap-simultaneous";
    const testEnv = makeEnv({ BOOTSTRAP_CODE_HASH: await sha256Hex(code) });
    const [first, second] = await Promise.all([
      call(
        testEnv,
        makeRequest("/api/auth/bootstrap", {
          body: { code, label: "Phone A" },
          ip: "203.0.113.10",
        }),
      ),
      call(
        testEnv,
        makeRequest("/api/auth/bootstrap", {
          body: { code, label: "Phone B" },
          ip: "203.0.113.11",
        }),
      ),
    ]);
    expect([first.status, second.status].sort()).toEqual([200, 401]);
    const cookies = [first, second].filter((response) => cookieFrom(response) !== null);
    expect(cookies).toHaveLength(1);

    const cookie = cookieFrom(cookies[0]!)!;
    const devices = await call(testEnv, makeRequest("/api/auth/devices", { cookie }));
    const listed = (await devices.json()) as { devices: unknown[] };
    expect(listed.devices).toHaveLength(1);
  });

  it("creates 10-minute single-use invites, lists and revokes devices, and signs out", async () => {
    const bootstrapCode = "bootstrap-invites";
    const testEnv = makeEnv({ BOOTSTRAP_CODE_HASH: await sha256Hex(bootstrapCode) });
    const deviceA = await signInWithBootstrap(testEnv, bootstrapCode, "Phone A");
    const now = Date.now();

    const inviteResponse = await call(
      testEnv,
      makeRequest("/api/auth/invites", {
        method: "POST",
        cookie: deviceA.cookie,
      }),
    );
    expect(inviteResponse.status).toBe(201);
    const invite = (await inviteResponse.json()) as {
      code: string;
      url: string;
      expiresAt: number;
    };
    expect(invite.code.length).toBeGreaterThan(20);
    expect(invite.url).toBe(`https://hub.example.test/invite#${invite.code}`);
    expect(invite.expiresAt).toBeGreaterThanOrEqual(now + 600_000 - 5_000);
    expect(invite.expiresAt).toBeLessThanOrEqual(now + 600_000 + 5_000);

    const redeemResponse = await call(
      testEnv,
      makeRequest("/api/auth/invite", {
        body: { code: invite.code, label: "Laptop" },
      }),
    );
    expect(redeemResponse.status).toBe(200);
    const deviceB = {
      cookie: cookieFrom(redeemResponse)!,
      deviceId: ((await redeemResponse.json()) as { device: { id: string } }).device.id,
    };

    const reusedInvite = await call(
      testEnv,
      makeRequest("/api/auth/invite", {
        body: { code: invite.code, label: "Tablet" },
      }),
    );
    expect(reusedInvite.status).toBe(401);
    expect(reusedInvite.headers.get("set-cookie")).toBeNull();

    const expiredCode = "expired-invite-code";
    const hub = env.HUB.get(env.HUB.idFromName(HUB_INSTANCE_NAME));
    await hub.createDeviceInvite({
      codeHash: await sha256Hex(expiredCode),
      createdByDeviceId: deviceA.deviceId,
      expiresAt: Date.now() - 1_000,
      createdAt: Date.now() - 601_000,
    });
    const expiredResponse = await call(
      testEnv,
      makeRequest("/api/auth/invite", {
        body: { code: expiredCode, label: "Old" },
      }),
    );
    expect(expiredResponse.status).toBe(401);
    expect(expiredResponse.headers.get("set-cookie")).toBeNull();

    const devicesResponse = await call(
      testEnv,
      makeRequest("/api/auth/devices", { cookie: deviceB.cookie }),
    );
    expect(devicesResponse.status).toBe(200);
    const listed = (await devicesResponse.json()) as {
      devices: Array<{ id: string; label: string; current: boolean; revokedAt: number | null }>;
    };
    expect(listed.devices).toHaveLength(2);
    const listedA = listed.devices.find((device) => device.id === deviceA.deviceId)!;
    const listedB = listed.devices.find((device) => device.id === deviceB.deviceId)!;
    expect(listedA).toMatchObject({ label: "Phone A", current: false, revokedAt: null });
    expect(listedB).toMatchObject({ label: "Laptop", current: true, revokedAt: null });

    const revokeResponse = await call(
      testEnv,
      makeRequest(`/api/auth/devices/${deviceA.deviceId}/revoke`, {
        method: "POST",
        cookie: deviceA.cookie,
      }),
    );
    expect(revokeResponse.status).toBe(200);
    const revoked = (await revokeResponse.json()) as {
      device: { id: string; revokedAt: number | null };
    };
    expect(revoked.device.id).toBe(deviceA.deviceId);
    expect(revoked.device.revokedAt).not.toBeNull();

    const revokedAccess = await call(
      testEnv,
      makeRequest("/api/auth/devices", { cookie: deviceA.cookie }),
    );
    expect(revokedAccess.status).toBe(401);

    // Signing out any other device needs a passkey; see passkey-guard.test.ts.
    const otherRevoke = await call(
      testEnv,
      makeRequest("/api/auth/devices/dev_missing/revoke", {
        method: "POST",
        cookie: deviceB.cookie,
      }),
    );
    expect(otherRevoke.status).toBe(403);

    const logoutResponse = await call(
      testEnv,
      makeRequest("/api/auth/logout", { method: "POST", cookie: deviceB.cookie }),
    );
    expect(logoutResponse.status).toBe(200);
    const cleared = logoutResponse.headers.get("set-cookie")!;
    expect(cleared.startsWith(`${DEVICE_COOKIE_NAME}=;`)).toBe(true);
    expect(cleared).toContain("Max-Age=0");

    const afterLogout = await call(
      testEnv,
      makeRequest("/api/auth/devices", { cookie: deviceB.cookie }),
    );
    expect(afterLogout.status).toBe(401);
  });

  it("limits optional JSON bodies while reading and authenticates before logout parsing", async () => {
    const code = "bootstrap-body-limit";
    const testEnv = makeEnv({ BOOTSTRAP_CODE_HASH: await sha256Hex(code) });
    const device = await signInWithBootstrap(testEnv, code, "Phone");

    function oversizedRequest(
      path: string,
      cookie?: string,
      method = "POST",
    ): Request {
      const headers = new Headers({ origin: "https://hub.example.test" });
      if (cookie) headers.set("cookie", cookie);
      headers.set("cf-connecting-ip", nextIp());
      const body = JSON.stringify({
        passkeys: "keep",
        padding: "x".repeat(70 * 1024),
      });
      const stream = new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(new TextEncoder().encode(body));
          controller.close();
        },
      });
      return new Request(`https://hub.example.test${path}`, {
        method,
        headers,
        body: stream,
        duplex: "half",
      } as RequestInit);
    }

    const remove = await call(
      testEnv,
      oversizedRequest(`/api/auth/devices/${device.deviceId}`, device.cookie, "DELETE"),
    );
    expect(remove.status).toBe(400);
    const stillSignedIn = await call(
      testEnv,
      makeRequest("/api/auth/me", { cookie: device.cookie }),
    );
    expect(stillSignedIn.status).toBe(200);

    const passkey = await call(
      testEnv,
      oversizedRequest("/api/auth/passkeys/pk_missing", device.cookie, "DELETE"),
    );
    expect(passkey.status).toBe(400);

    const signedInLogout = await call(
      testEnv,
      oversizedRequest("/api/auth/logout", device.cookie),
    );
    expect(signedInLogout.status).toBe(400);
    expect(signedInLogout.headers.get("set-cookie")).toBeNull();

    const signedOutLogout = await call(testEnv, oversizedRequest("/api/auth/logout"));
    expect(signedOutLogout.status).toBe(200);
    expect(signedOutLogout.headers.get("set-cookie")).toContain("Max-Age=0");
    await expect(signedOutLogout.json()).resolves.toEqual({ ok: true });
  });

  it("rejects an invite created by a device that is later revoked", async () => {
    const bootstrapCode = "bootstrap-revoked-invite";
    const testEnv = makeEnv({ BOOTSTRAP_CODE_HASH: await sha256Hex(bootstrapCode) });
    const deviceA = await signInWithBootstrap(testEnv, bootstrapCode, "Compromised phone");

    const inviteResponse = await call(
      testEnv,
      makeRequest("/api/auth/invites", { method: "POST", cookie: deviceA.cookie }),
    );
    expect(inviteResponse.status).toBe(201);
    const invite = (await inviteResponse.json()) as { code: string };

    const revokeResponse = await call(
      testEnv,
      makeRequest(`/api/auth/devices/${deviceA.deviceId}`, {
        method: "DELETE",
        cookie: deviceA.cookie,
      }),
    );
    expect(revokeResponse.status).toBe(200);

    const redeemResponse = await call(
      testEnv,
      makeRequest("/api/auth/invite", {
        body: { code: invite.code, label: "Attacker" },
      }),
    );
    expect(redeemResponse.status).toBe(401);
    expect(redeemResponse.headers.get("set-cookie")).toBeNull();
  });

  it("rejects wrong Host and Origin, and allows localhost development only without PUBLIC_HOST", async () => {
    const code = "bootstrap-host-origin";
    const testEnv = makeEnv({ BOOTSTRAP_CODE_HASH: await sha256Hex(code) });

    const wrongHost = await call(
      testEnv,
      makeRequest("/healthz", { host: "evil.example" }),
    );
    expect(wrongHost.status).toBe(403);
    await expect(wrongHost.json()).resolves.toEqual({ error: "invalid_host" });

    const wrongHostBootstrap = await call(
      testEnv,
      makeRequest("/api/auth/bootstrap", {
        host: "evil.example",
        headers: { origin: "https://hub.example.test" },
        body: { code, label: "Phone" },
      }),
    );
    expect(wrongHostBootstrap.status).toBe(403);
    expect(wrongHostBootstrap.headers.get("set-cookie")).toBeNull();

    const wrongOrigin = await call(
      testEnv,
      makeRequest("/api/auth/bootstrap", {
        headers: { origin: "https://evil.example" },
        body: { code, label: "Phone" },
      }),
    );
    expect(wrongOrigin.status).toBe(403);
    await expect(wrongOrigin.json()).resolves.toEqual({ error: "invalid_origin" });

    const signedIn = await signInWithBootstrap(testEnv, code, "Phone");

    const wrongOriginInvite = await call(
      testEnv,
      makeRequest("/api/auth/invites", {
        method: "POST",
        cookie: signedIn.cookie,
        headers: { origin: "https://evil.example" },
      }),
    );
    expect(wrongOriginInvite.status).toBe(403);

    const localDevEnv = makeEnv({ PUBLIC_HOST: undefined });
    const localHealth = await call(
      localDevEnv,
      makeRequest("/healthz", { host: "localhost:8787" }),
    );
    expect(localHealth.status).toBe(200);
    const nonLocal = await call(
      localDevEnv,
      makeRequest("/healthz", { host: "tinybot.example" }),
    );
    expect(nonLocal.status).toBe(403);
  });

  it("refuses unauthenticated API requests including WebSocket upgrades", async () => {
    const testEnv = makeEnv();
    const apiResponse = await call(testEnv, makeRequest("/api/bots"));
    expect(apiResponse.status).toBe(401);
    await expect(apiResponse.json()).resolves.toEqual({ error: "unauthorized" });

    const upgrade = makeRequest("/api/ws", {
      method: "GET",
      headers: {
        upgrade: "websocket",
        connection: "Upgrade",
        "sec-websocket-key": "dGhlIHNhbXBsZSBub25jZQ==",
        "sec-websocket-version": "13",
      },
    });
    const upgradeResponse = await call(testEnv, upgrade);
    expect(upgradeResponse.status).toBe(401);
    expect(upgradeResponse.headers.get("upgrade")).toBeNull();
    await expect(upgradeResponse.json()).resolves.toEqual({ error: "unauthorized" });
  });

  it("rate limits sign-in endpoints per client IP", async () => {
    const testEnv = makeEnv({ BOOTSTRAP_CODE_HASH: await sha256Hex("unused") });
    const ip = "203.0.113.50";
    for (let attempt = 0; attempt < 30; attempt += 1) {
      const response = await call(
        testEnv,
        makeRequest("/api/auth/bootstrap", {
          body: { code: `wrong-${attempt}`, label: "Phone" },
          ip,
        }),
      );
      expect(response.status).toBe(401);
    }
    const limited = await call(
      testEnv,
      makeRequest("/api/auth/bootstrap", {
        body: { code: "wrong-final", label: "Phone" },
        ip,
      }),
    );
    expect(limited.status).toBe(429);
    await expect(limited.json()).resolves.toEqual({ error: "rate_limited" });
    expect(Number(limited.headers.get("retry-after"))).toBeGreaterThan(0);

    const otherIp = await call(
      testEnv,
      makeRequest("/api/auth/bootstrap", {
        body: { code: "wrong-other", label: "Phone" },
        ip: "203.0.113.51",
      }),
    );
    expect(otherIp.status).toBe(401);
  });
});

describe("Worker static assets, setup page and security headers", () => {
  it("serves static assets, the Card Studio setup page, and SPA fallback", async () => {
    const testEnv = makeEnv();

    const index = await call(testEnv, makeRequest("/"));
    expect(index.status).toBe(200);
    expect(await index.text()).toContain("tinybot-test-index");
    const csp = index.headers.get("content-security-policy")!;
    expect(csp).toContain("default-src 'self'");
    expect(csp).toContain("script-src 'self'");
    expect(csp).toContain("frame-ancestors 'none'");
    expect(index.headers.get("x-content-type-options")).toBe("nosniff");
    expect(index.headers.get("permissions-policy")).toContain("publickey-credentials-get=(self)");
    expect(index.headers.get("permissions-policy")).toContain("publickey-credentials-create=(self)");

    const asset = await call(testEnv, makeRequest("/app.js"));
    expect(asset.status).toBe(200);
    expect(await asset.text()).toContain("tinybot-test-app-asset");
    expect(asset.headers.get("content-security-policy")).toContain("default-src 'self'");

    const fallback = await call(testEnv, makeRequest("/bots/some/deep/route"));
    expect(fallback.status).toBe(200);
    expect(await fallback.text()).toContain("tinybot-test-index");

    const setup = await call(testEnv, makeRequest("/setup"));
    expect(setup.status).toBe(200);
    expect(setup.headers.get("content-type")).toContain("text/html");
    const setupHtml = await setup.text();
    expect(setupHtml).toContain("tinybots");
    expect(setupHtml).toContain("Your bots. Your machines.");
    expect(setupHtml).toContain("/assets/app-icon.png");
    expect(setupHtml).toContain('class="word-tiny">tiny</span><span class="word-bots">bots');
    expect(setupHtml).toContain("#05CA47");
    expect(setupHtml).not.toContain("tinyBot");
    expect(setupHtml).not.toContain("Your agent");
    const nonceMatch = /nonce="([^"]+)"/.exec(setupHtml);
    expect(nonceMatch).not.toBeNull();
    expect(setup.headers.get("content-security-policy")).toContain(
      `'nonce-${nonceMatch![1]}'`,
    );

    const postRoot = await call(
      testEnv,
      makeRequest("/api/unknown", { method: "POST", body: { hello: "world" } }),
    );
    expect(postRoot.status).toBe(401);
  });
});
