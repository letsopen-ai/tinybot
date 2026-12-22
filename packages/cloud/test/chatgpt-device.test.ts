import { describe, expect, it, afterEach, beforeEach, vi } from "vitest";
import { createExecutionContext, env, evictDurableObject, runInDurableObject } from "cloudflare:test";
import { handleApi } from "../src/api/index";
import type { HubDO } from "../src/hub-do";
import { decryptSecret } from "../src/models/crypto";
import { setChatGptDeviceFetchForTests } from "../src/models/chatgpt-device";
import worker from "../src/index";
import type { Env } from "../src/env";
import { hubStub } from "./helpers";

const NOW = 1_800_000_000_000;
const MASTER = ["test", "connector", "master", "key"].join("-");
const DEVICE_ID = "deviceauth_test_value";
const USER_CODE = "ABCD-EFGH";
const AUTH_CODE = ["auth", "code", "value"].join("-");
const CODE_VERIFIER = ["code", "verifier", "value"].join("-");
const ACCESS = ["device", "access", "token"].join("-");
const REFRESH = ["device", "refresh", "token"].join("-");
const ACCOUNT_ID = "acct_device_test";

interface FetchCall {
  url: string;
  method: string;
  body: string;
  headers: Headers;
}

function b64url(value: string): string {
  return btoa(value).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function fakeJwt(payload: Record<string, unknown>): string {
  return `${b64url(JSON.stringify({ alg: "RS256", typ: "JWT" }))}.${b64url(JSON.stringify(payload))}.signature`;
}

function idToken(accountId = ACCOUNT_ID, exp = Math.floor((NOW + 3_600_000) / 1000)): string {
  return fakeJwt({
    exp,
    "https://api.openai.com/auth": {
      chatgpt_account_id: accountId,
      chatgpt_user_id: "user_test",
    },
  });
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

async function api(path: string, init: RequestInit = {}): Promise<Response> {
  const request = new Request(`https://tinybot.test${path}`, {
    ...init,
    headers: {
      "content-type": "application/json",
      ...(init.headers ?? {}),
    },
  });
  return handleApi(request, env, createExecutionContext(), { deviceId: "dev_test" });
}

async function json<T>(response: Response): Promise<T> {
  return (await response.json()) as T;
}

async function fireAlarm(hub: ReturnType<typeof hubStub>): Promise<void> {
  await runInDurableObject(hub, async (instance) => {
    await (instance as HubDO).alarm();
  });
}

async function alarmAt(hub: ReturnType<typeof hubStub>): Promise<number | null> {
  return runInDurableObject(hub, async (_instance, state) => state.storage.getAlarm());
}

async function resetHub(): Promise<void> {
  const hub = hubStub("hub");
  await runInDurableObject(hub, async (instance, state) => {
    void instance;
    state.storage.sql.exec("DELETE FROM chatgpt_device_login");
  });
  await hub.upsertModelConnection({
    id: "chatgpt_legacy",
    kind: "chatgpt_legacy",
    label: "ChatGPT (Codex)",
    configJson: "{}",
    encryptedSecret: null,
    status: "not_configured",
  });
}

beforeEach(async () => {
  await resetHub();
  await hubStub("hub").setTestNow(NOW);
});

afterEach(async () => {
  setChatGptDeviceFetchForTests(undefined);
  vi.restoreAllMocks();
  await resetHub();
  await hubStub("hub").setTestNow(null);
});

function scriptedFetch(
  script: Array<(call: FetchCall) => Response | Promise<Response>>,
): { calls: FetchCall[]; fetchImpl: typeof fetch } {
  const calls: FetchCall[] = [];
  const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const request = input instanceof Request ? input : null;
    const url = request ? request.url : String(input);
    const call: FetchCall = {
      url,
      method: init?.method ?? request?.method ?? "GET",
      body: init?.body !== undefined ? String(init.body) : "",
      headers: new Headers(init?.headers ?? request?.headers),
    };
    calls.push(call);
    const next = script.shift();
    if (!next) throw new Error(`unexpected fetch to ${url}`);
    return next(call);
  }) as typeof fetch;
  return { calls, fetchImpl };
}

describe("ChatGPT device-code sign-in", () => {
  it("starts, polls through pending and slow_down with DO alarms, exchanges tokens, and stores them encrypted without leaking secrets", async () => {
    const log = vi.spyOn(console, "log").mockImplementation(() => undefined);
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const error = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const { calls, fetchImpl } = scriptedFetch([
      () =>
        jsonResponse({
          device_auth_id: DEVICE_ID,
          user_code: USER_CODE,
          interval: "5",
          expires_at: new Date(NOW + 900_000).toISOString(),
        }),
      () =>
        jsonResponse(
          { error: { code: "deviceauth_authorization_pending", message: "pending" } },
          403,
        ),
      () =>
        jsonResponse({ error: { code: "deviceauth_slow_down", message: "slow down" } }, 403),
      () =>
        jsonResponse({
          authorization_code: AUTH_CODE,
          code_challenge: "challenge",
          code_verifier: CODE_VERIFIER,
        }),
      (call) => {
        expect(call.url).toBe("https://auth.openai.com/oauth/token");
        expect(call.headers.get("content-type")).toContain("application/x-www-form-urlencoded");
        expect(call.headers.get("accept")).toBe("*/*");
        expect(call.headers.get("user-agent")).toBe("codex_cli_rs/0.178.0 (tinybots; Cloudflare Workers) unknown");
        expect(call.headers.get("originator")).toBe("codex_cli_rs");
        const form = new URLSearchParams(call.body);
        expect(form.get("grant_type")).toBe("authorization_code");
        expect(form.get("client_id")).toBe("app_EMoamEEZ73f0CkXaXp7hrann");
        expect(form.get("code")).toBe(AUTH_CODE);
        expect(form.get("code_verifier")).toBe(CODE_VERIFIER);
        expect(form.get("redirect_uri")).toBe("https://auth.openai.com/deviceauth/callback");
        return jsonResponse({
          access_token: ACCESS,
          refresh_token: REFRESH,
          id_token: idToken(),
          expires_in: 3600,
        });
      },
    ]);
    setChatGptDeviceFetchForTests(fetchImpl);
    const hub = hubStub("hub");

    const startedResponse = await api("/api/model/connections/chatgpt_legacy/device/start", {
      method: "POST",
    });
    expect(startedResponse.status).toBe(200);
    const started = await json<{
      status: string;
      userCode: string;
      verificationUri: string;
      expiresAt: number;
      intervalSeconds: number;
    }>(startedResponse);
    expect(started).toMatchObject({
      status: "pending",
      userCode: USER_CODE,
      verificationUri: "https://auth.openai.com/codex/device",
      expiresAt: NOW + 900_000,
      intervalSeconds: 5,
    });
    const startText = JSON.stringify(started);
    expect(startText).not.toContain(DEVICE_ID);
    expect(startText).not.toContain(ACCESS);
    expect(startText).not.toContain(REFRESH);
    expect(calls[0]!.url).toBe("https://auth.openai.com/api/accounts/deviceauth/usercode");
    expect(calls[0]!.headers.get("content-type")).toContain("application/json");
    expect(calls[0]!.headers.get("accept")).toBe("*/*");
    expect(calls[0]!.headers.get("user-agent")).toBe("codex_cli_rs/0.178.0 (tinybots; Cloudflare Workers) unknown");
    expect(calls[0]!.headers.get("originator")).toBe("codex_cli_rs");
    expect(JSON.parse(calls[0]!.body)).toEqual({
      client_id: "app_EMoamEEZ73f0CkXaXp7hrann",
    });
    expect(await alarmAt(hub)).toBe(NOW + 5_000);

    const pending = await json<Record<string, unknown>>(
      await api("/api/model/connections/chatgpt_legacy/device/status"),
    );
    expect(pending).toMatchObject({ status: "pending", userCode: USER_CODE });
    expect(JSON.stringify(pending)).not.toContain(DEVICE_ID);
    expect(JSON.stringify(pending)).not.toContain(ACCESS);

    // Alarm fires at the provider's interval and polls once (pending).
    await hub.setTestNow(NOW + 5_000);
    await fireAlarm(hub);
    expect(calls).toHaveLength(2);
    expect(calls[1]!.headers.get("content-type")).toContain("application/json");
    expect(calls[1]!.headers.get("accept")).toBe("*/*");
    expect(calls[1]!.headers.get("user-agent")).toBe("codex_cli_rs/0.178.0 (tinybots; Cloudflare Workers) unknown");
    expect(calls[1]!.headers.get("originator")).toBe("codex_cli_rs");
    expect(JSON.parse(calls[1]!.body)).toEqual({
      device_auth_id: DEVICE_ID,
      user_code: USER_CODE,
    });
    expect((await json<{ status: string }>(
      await api("/api/model/connections/chatgpt_legacy/device/status"),
    )).status).toBe("pending");

    // slow_down increases the interval to 10s. An alarm at the old cadence
    // must not poll early.
    await hub.setTestNow(NOW + 10_000);
    await fireAlarm(hub);
    expect(calls).toHaveLength(3);
    const slowed = await json<{ intervalSeconds: number }>(
      await api("/api/model/connections/chatgpt_legacy/device/status"),
    );
    expect(slowed.intervalSeconds).toBe(10);
    expect(await alarmAt(hub)).toBe(NOW + 20_000);
    await hub.setTestNow(NOW + 15_000);
    await fireAlarm(hub);
    expect(calls).toHaveLength(3);

    // Next allowed poll authorizes and exchanges the code.
    await hub.setTestNow(NOW + 20_000);
    await fireAlarm(hub);
    expect(calls).toHaveLength(5);
    expect(calls[3]!.url).toBe("https://auth.openai.com/api/accounts/deviceauth/token");

    const connected = await json<{
      status: string;
      connection: {
        status: string;
        label: string;
        hasSecret: boolean;
        config: { accountId: string; modelId: string; expiresAt: number };
      };
    }>(await api("/api/model/connections/chatgpt_legacy/device/status"));
    expect(connected.status).toBe("connected");
    expect(connected.connection.status).toBe("connected");
    expect(connected.connection.hasSecret).toBe(true);
    expect(connected.connection.label).toBe("ChatGPT (Codex)");
    expect(connected.connection.config.accountId).toBe(ACCOUNT_ID);
    expect(connected.connection.config.modelId).toBe("gpt-6.2-sol");
    expect(connected.connection.config.expiresAt).toBe(NOW + 20_000 + 3_600_000);
    const connectedText = JSON.stringify(connected);
    expect(connectedText).not.toContain(ACCESS);
    expect(connectedText).not.toContain(REFRESH);
    expect(connectedText).not.toContain(DEVICE_ID);

    const ciphertext = await hub.getModelConnectionSecret("chatgpt_legacy");
    expect(ciphertext).toBeTruthy();
    expect(ciphertext).not.toContain(ACCESS);
    const secret = JSON.parse(await decryptSecret(ciphertext!, MASTER)) as Record<string, unknown>;
    expect(secret).toMatchObject({
      accessToken: ACCESS,
      refreshToken: REFRESH,
      accountId: ACCOUNT_ID,
    });

    for (const spy of [log, warn, error]) {
      for (const invocation of spy.mock.calls) {
        const text = invocation.map((value) => String(value)).join(" ");
        expect(text).not.toContain(ACCESS);
        expect(text).not.toContain(REFRESH);
        expect(text).not.toContain(DEVICE_ID);
      }
    }
  });

  it("surfaces a sanitized start 403 without storing or leaking provider data", async () => {
    const { fetchImpl } = scriptedFetch([
      () =>
        jsonResponse(
          { error: { code: "access_denied", message: `denied ${ACCESS} ${REFRESH}` } },
          403,
        ),
    ]);
    setChatGptDeviceFetchForTests(fetchImpl);
    const response = await api("/api/model/connections/chatgpt_legacy/device/start", {
      method: "POST",
    });
    expect(response.status).toBe(502);
    const text = await response.text();
    expect(text).toContain("Could not start ChatGPT sign-in (HTTP 403)");
    expect(text).not.toContain(ACCESS);
    expect(text).not.toContain(REFRESH);
    const record = await hubStub("hub").getModelConnection("chatgpt_legacy");
    expect(record?.hasSecret).toBe(false);
    expect(record?.status).toBe("not_configured");
  });

  it("expires a pending code on the alarm and stops polling", async () => {
    const { calls, fetchImpl } = scriptedFetch([
      () =>
        jsonResponse({
          device_auth_id: DEVICE_ID,
          user_code: USER_CODE,
          interval: "5",
          expires_at: new Date(NOW + 30_000).toISOString(),
        }),
    ]);
    setChatGptDeviceFetchForTests(fetchImpl);
    const hub = hubStub("hub");
    const started = await api("/api/model/connections/chatgpt_legacy/device/start", {
      method: "POST",
    });
    expect(started.status).toBe(200);

    await hub.setTestNow(NOW + 31_000);
    await fireAlarm(hub);
    expect(calls).toHaveLength(1);
    const status = await json<{ status: string; message: string }>(
      await api("/api/model/connections/chatgpt_legacy/device/status"),
    );
    expect(status.status).toBe("expired");
    expect(status.message).toMatch(/expired/i);

    // No further alarm poll happens after expiry.
    await hub.setTestNow(NOW + 120_000);
    await fireAlarm(hub);
    expect(calls).toHaveLength(1);
  });

  it("maps provider expired and denied poll responses to terminal states", async () => {
    const { calls, fetchImpl } = scriptedFetch([
      () =>
        jsonResponse({
          device_auth_id: DEVICE_ID,
          user_code: USER_CODE,
          interval: "5",
          expires_at: new Date(NOW + 900_000).toISOString(),
        }),
      () => jsonResponse({ error: { code: "deviceauth_expired" } }, 403),
      () =>
        jsonResponse({
          device_auth_id: `${DEVICE_ID}_denied`,
          user_code: "DENY-CODE",
          interval: "5",
          expires_at: new Date(NOW + 900_000).toISOString(),
        }),
      () => jsonResponse({ error: { code: "deviceauth_access_denied" } }, 403),
    ]);
    setChatGptDeviceFetchForTests(fetchImpl);
    const hub = hubStub("hub");

    await api("/api/model/connections/chatgpt_legacy/device/start", { method: "POST" });
    await hub.setTestNow(NOW + 5_000);
    await fireAlarm(hub);
    expect(calls).toHaveLength(2);
    const expired = await json<{ status: string; message: string }>(
      await api("/api/model/connections/chatgpt_legacy/device/status"),
    );
    expect(expired.status).toBe("expired");
    expect(expired.message).toMatch(/expired/i);
    expect(await alarmAt(hub)).toBeNull();

    await api("/api/model/connections/chatgpt_legacy/device/start", { method: "POST" });
    await hub.setTestNow(NOW + 10_000);
    await fireAlarm(hub);
    expect(calls).toHaveLength(4);
    const denied = await json<{ status: string; message: string }>(
      await api("/api/model/connections/chatgpt_legacy/device/status"),
    );
    expect(denied.status).toBe("failed");
    expect(denied.message).toMatch(/denied/i);
    expect(await alarmAt(hub)).toBeNull();
  });

  it("parses epoch-second provider expiry and prefers expires_in when expires_at is null", async () => {
    const epochSeconds = Math.floor((NOW + 600_000) / 1000);
    const { calls, fetchImpl } = scriptedFetch([
      () =>
        jsonResponse({
          device_auth_id: DEVICE_ID,
          user_code: USER_CODE,
          interval: "5",
          expires_at: epochSeconds,
        }),
      () =>
        jsonResponse({
          authorization_code: AUTH_CODE,
          code_challenge: "challenge",
          code_verifier: CODE_VERIFIER,
        }),
      () =>
        jsonResponse({
          access_token: ACCESS,
          refresh_token: REFRESH,
          id_token: idToken(ACCOUNT_ID, Math.floor((NOW + 3_600_000) / 1000)),
          expires_at: null,
          expires_in: 7200,
        }),
    ]);
    setChatGptDeviceFetchForTests(fetchImpl);
    const hub = hubStub("hub");
    const started = await json<{ expiresAt: number }>(
      await api("/api/model/connections/chatgpt_legacy/device/start", { method: "POST" }),
    );
    expect(started.expiresAt).toBe(epochSeconds * 1000);
    await hub.setTestNow(NOW + 5_000);
    await fireAlarm(hub);
    expect(calls).toHaveLength(3);
    const status = await json<{
      status: string;
      connection: { config: { expiresAt: number } };
    }>(await api("/api/model/connections/chatgpt_legacy/device/status"));
    expect(status.status).toBe("connected");
    expect(status.connection.config.expiresAt).toBe(NOW + 5_000 + 7_200_000);
  });

  it("reports a failed token exchange without leaking tokens or storing a secret", async () => {
    const { calls, fetchImpl } = scriptedFetch([
      () =>
        jsonResponse({
          device_auth_id: DEVICE_ID,
          user_code: USER_CODE,
          interval: "5",
          expires_at: new Date(NOW + 900_000).toISOString(),
        }),
      () =>
        jsonResponse({
          authorization_code: AUTH_CODE,
          code_challenge: "challenge",
          code_verifier: CODE_VERIFIER,
        }),
      () =>
        jsonResponse(
          {
            error: {
              code: "invalid_grant",
              message: `bad code ${AUTH_CODE} ${ACCESS}`,
            },
          },
          400,
        ),
    ]);
    setChatGptDeviceFetchForTests(fetchImpl);
    const hub = hubStub("hub");
    await api("/api/model/connections/chatgpt_legacy/device/start", { method: "POST" });
    await hub.setTestNow(NOW + 5_000);
    await fireAlarm(hub);
    expect(calls).toHaveLength(3);

    const status = await json<{ status: string; message: string; connection?: unknown }>(
      await api("/api/model/connections/chatgpt_legacy/device/status"),
    );
    expect(status.status).toBe("failed");
    expect(status.message).toMatch(/rejected/i);
    expect(JSON.stringify(status)).not.toContain(ACCESS);
    expect(JSON.stringify(status)).not.toContain(AUTH_CODE);
    expect(status.connection).toBeUndefined();
    const record = await hub.getModelConnection("chatgpt_legacy");
    expect(record?.status).toBe("not_configured");
    expect(record?.hasSecret).toBe(false);
  });

  it("allows one pending login at a time and cancels it", async () => {
    let counter = 0;
    const { calls, fetchImpl } = scriptedFetch([
      () => {
        counter += 1;
        return jsonResponse({
          device_auth_id: `${DEVICE_ID}_${counter}`,
          user_code: `CODE-${counter}`,
          interval: "5",
          expires_at: new Date(NOW + 900_000).toISOString(),
        });
      },
      () => {
        counter += 1;
        return jsonResponse({
          device_auth_id: `${DEVICE_ID}_${counter}`,
          user_code: `CODE-${counter}`,
          interval: "5",
          expires_at: new Date(NOW + 900_000).toISOString(),
        });
      },
    ]);
    setChatGptDeviceFetchForTests(fetchImpl);
    const hub = hubStub("hub");
    const first = await json<{ userCode: string }>(
      await api("/api/model/connections/chatgpt_legacy/device/start", { method: "POST" }),
    );
    expect(first.userCode).toBe("CODE-1");
    const second = await json<{ userCode: string }>(
      await api("/api/model/connections/chatgpt_legacy/device/start", { method: "POST" }),
    );
    expect(second.userCode).toBe("CODE-2");

    const cancelled = await json<{ status: string }>(
      await api("/api/model/connections/chatgpt_legacy/device/cancel", { method: "POST" }),
    );
    expect(cancelled.status).toBe("not_started");
    const status = await json<{ status: string }>(
      await api("/api/model/connections/chatgpt_legacy/device/status"),
    );
    expect(status.status).toBe("not_started");

    await hub.setTestNow(NOW + 60_000);
    await fireAlarm(hub);
    expect(calls).toHaveLength(2);
  });

  it("survives a Hub DO restart and continues polling from stored pending state", async () => {
    const { calls, fetchImpl } = scriptedFetch([
      () =>
        jsonResponse({
          device_auth_id: DEVICE_ID,
          user_code: USER_CODE,
          interval: "5",
          expires_at: new Date(NOW + 900_000).toISOString(),
        }),
      () =>
        jsonResponse({
          authorization_code: AUTH_CODE,
          code_challenge: "challenge",
          code_verifier: CODE_VERIFIER,
        }),
      () =>
        jsonResponse({
          access_token: ACCESS,
          refresh_token: REFRESH,
          id_token: idToken(),
          expires_in: 3600,
        }),
    ]);
    setChatGptDeviceFetchForTests(fetchImpl);
    const hub = hubStub("hub");
    await api("/api/model/connections/chatgpt_legacy/device/start", { method: "POST" });
    const scheduled = await runInDurableObject(hub, async (_instance, state) =>
      state.storage.getAlarm(),
    );
    expect(scheduled).toBe(NOW + 5_000);

    await evictDurableObject(hub as never);
    const afterRestart = await json<{ status: string; userCode: string }>(
      await api("/api/model/connections/chatgpt_legacy/device/status"),
    );
    expect(afterRestart).toMatchObject({ status: "pending", userCode: USER_CODE });
    await hub.setTestNow(NOW + 5_000);
    await fireAlarm(hub);
    expect(calls).toHaveLength(3);
    const connected = await json<{ status: string; connection: { status: string } }>(
      await api("/api/model/connections/chatgpt_legacy/device/status"),
    );
    expect(connected.status).toBe("connected");
    expect(connected.connection.status).toBe("connected");
  });

  it("preserves an existing stored model selection and cleans an old stored label on login", async () => {
    const hub = hubStub("hub");
    await hub.upsertModelConnection({
      id: "chatgpt_legacy",
      kind: "chatgpt_legacy",
      label: "ChatGPT (legacy token)",
      configJson: JSON.stringify({ modelId: "gpt-6.1-sol" }),
      encryptedSecret: null,
      status: "not_configured",
    });
    const { fetchImpl } = scriptedFetch([
      () =>
        jsonResponse({
          device_auth_id: DEVICE_ID,
          user_code: USER_CODE,
          interval: "5",
          expires_at: new Date(NOW + 900_000).toISOString(),
        }),
      () =>
        jsonResponse({
          authorization_code: AUTH_CODE,
          code_challenge: "challenge",
          code_verifier: CODE_VERIFIER,
        }),
      () =>
        jsonResponse({
          access_token: ACCESS,
          refresh_token: REFRESH,
          id_token: idToken(),
          expires_in: 3600,
        }),
    ]);
    setChatGptDeviceFetchForTests(fetchImpl);
    await api("/api/model/connections/chatgpt_legacy/device/start", { method: "POST" });
    await hub.setTestNow(NOW + 5_000);
    await fireAlarm(hub);
    const connected = await json<{
      status: string;
      connection: { label: string; config: { modelId: string }; status: string };
    }>(await api("/api/model/connections/chatgpt_legacy/device/status"));
    expect(connected.status).toBe("connected");
    expect(connected.connection.label).toBe("ChatGPT (Codex)");
    expect(connected.connection.config.modelId).toBe("gpt-6.1-sol");
    expect(connected.connection.status).toBe("connected");
  });

  it("requires the normal device auth cookie before device endpoints", async () => {
    const testEnv = {
      HUB: env.HUB,
      BOT: env.BOT,
      ASSETS: env.ASSETS,
      AI: env.AI,
      PUBLIC_HOST: "hub.example.test",
      SESSION_SIGNING_KEY: ["test", "session", "signing", "key"].join("-"),
      CONNECTOR_MASTER_KEY: MASTER,
    } as Env;
    const ctx = {
      waitUntil() {},
      passThroughOnException() {},
    } as unknown as ExecutionContext;
    for (const [path, method] of [
      ["/api/model/connections/chatgpt_legacy/device/start", "POST"],
      ["/api/model/connections/chatgpt_legacy/device/status", "GET"],
      ["/api/model/connections/chatgpt_legacy/device/cancel", "POST"],
      ["/api/model/connections/chatgpt_legacy/models", "GET"],
      ["/api/model/connections/chatgpt_legacy/model", "PUT"],
    ] as const) {
      const response = await worker.fetch!(
        new Request(`https://hub.example.test${path}`, {
          method,
          headers:
            method === "GET"
              ? {}
              : { origin: "https://hub.example.test", "content-type": "application/json" },
        }) as unknown as Parameters<NonNullable<typeof worker.fetch>>[0],
        testEnv,
        ctx,
      );
      expect(response.status).toBe(401);
    }
  });
});
