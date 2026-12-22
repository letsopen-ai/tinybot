import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createExecutionContext, env } from "cloudflare:test";
import { handleApi } from "../src/api/index";
import type { ApiCodexModelCatalog } from "@tinybots/protocol";
import { encryptChatGptSecret, setModelFetchForTests } from "../src/models/connections";
import { setCodexModelsFetchForTests } from "../src/models/codex-models";
import { decryptSecret } from "../src/models/crypto";
import { hubStub } from "./helpers";

const MASTER = ["test", "connector", "master", "key"].join("-");
const ACCESS = ["codex", "access", "token"].join("-");
const REFRESH = ["codex", "refresh", "token"].join("-");
const NEW_ACCESS = ["codex", "new", "access"].join("-");
const NEW_REFRESH = ["codex", "new", "refresh"].join("-");
const ACCOUNT = "acct_models_test";
const NEW_ACCOUNT = "acct_models_refreshed";
const STALE_ACCESS = ["codex", "stale", "access"].join("-");
const STALE_REFRESH = ["codex", "stale", "refresh"].join("-");
const RACE_ACCESS = ["codex", "race", "access"].join("-");
const RACE_REFRESH = ["codex", "race", "refresh"].join("-");

function b64url(value: string): string {
  return btoa(value).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function fakeIdToken(accountId: string): string {
  return `${b64url(JSON.stringify({ alg: "RS256", typ: "JWT" }))}.${b64url(
    JSON.stringify({
      exp: Math.floor(Date.now() / 1000) + 3600,
      "https://api.openai.com/auth": { chatgpt_account_id: accountId },
    }),
  )}.signature`;
}

interface FetchCall {
  url: string;
  method: string;
  body: string;
  headers: Headers;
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

function liveCatalog(overrides: Array<Record<string, unknown>> = []) {
  return {
    models: [
      {
        slug: "gpt-6.2-sol",
        display_name: "GPT-6.2-Sol",
        description: "Fast, go-to model for coding and everyday work.",
        visibility: "list",
        priority: 3,
        default_reasoning_level: "low",
      },
      {
        slug: "gpt-6.3-astra",
        display_name: "GPT-6.3-Astra",
        description: "Our most capable and intuitive model.",
        visibility: "list",
        priority: 1,
        default_reasoning_level: "low",
      },
      {
        slug: "gpt-reserve",
        display_name: "GPT-Reserve",
        description: "Hidden fallback model.",
        visibility: "hide",
        priority: 2,
      },
      {
        slug: "gpt-6-sol",
        display_name: "GPT-6-Sol",
        description: "Legacy model for coding and everyday work.",
        visibility: "list",
        priority: 8,
      },
      ...overrides,
    ],
  };
}

async function storeConnection(input: {
  modelId?: string;
  accessToken?: string;
  refreshToken?: string;
  expiresAt?: number;
  status?: "connected" | "expired" | "not_configured";
  label?: string;
  secret?: string | null;
} = {}): Promise<void> {
  const expiresAt = input.expiresAt ?? Date.now() + 3_600_000;
  const secret = {
    accessToken: input.accessToken ?? ACCESS,
    refreshToken: input.refreshToken ?? REFRESH,
    accountId: ACCOUNT,
    expiresAt,
  };
  const encrypted =
    input.secret === null
      ? null
      : input.secret ??
        (await encryptChatGptSecret(
          {
            accessToken: secret.accessToken,
            refreshToken: secret.refreshToken,
            accountId: ACCOUNT,
            expiresAt,
          },
          MASTER,
        ));
  await hubStub("hub").upsertModelConnection({
    id: "chatgpt_legacy",
    kind: "chatgpt_legacy",
    label: input.label ?? "ChatGPT (Codex)",
    configJson: JSON.stringify({
      modelId: input.modelId ?? "gpt-5.6-luna",
      accountId: ACCOUNT,
      expiresAt,
    }),
    encryptedSecret: encrypted,
    status: input.status ?? "connected",
  });
}

beforeEach(async () => {
  await storeConnection({ status: "not_configured", secret: null, modelId: "gpt-6.2-sol" });
});

afterEach(async () => {
  setCodexModelsFetchForTests(undefined);
  setModelFetchForTests(undefined);
  vi.restoreAllMocks();
  await storeConnection({ status: "not_configured", secret: null, modelId: "gpt-6.2-sol" });
});

describe("Codex model catalog endpoint", () => {
  it("lists visible live models sorted by priority, filters hidden ones, and never leaks tokens", async () => {
    await storeConnection();
    const { calls, fetchImpl } = scriptedFetch([() => jsonResponse(liveCatalog())]);
    setCodexModelsFetchForTests(fetchImpl);

    const response = await api("/api/model/connections/chatgpt_legacy/models");
    expect(response.status).toBe(200);
    const catalog = await json<ApiCodexModelCatalog>(response);
    expect(catalog.source).toBe("live");
    expect(catalog.status).toBe("ok");
    expect(catalog.defaultModelId).toBe("gpt-6.2-sol");
    expect(catalog.models.map((model) => model.id)).toEqual([
      "gpt-6.3-astra",
      "gpt-6.2-sol",
      "gpt-6-sol",
    ]);
    expect(catalog.models.find((model) => model.id === "gpt-6.2-sol")).toMatchObject({
      displayName: "GPT-6.2-Sol",
      description: "Fast, go-to model for coding and everyday work.",
      priority: 3,
      defaultReasoningLevel: "low",
    });
    expect(catalog.models.some((model) => model.id === "gpt-reserve")).toBe(false);
    // Provider prose is scrubbed of the old internal wording.
    expect(catalog.models.find((model) => model.id === "gpt-6-sol")?.description).not.toMatch(
      /legacy/i,
    );
    expect(JSON.stringify(catalog)).not.toContain(ACCESS);
    expect(JSON.stringify(catalog)).not.toContain(REFRESH);

    expect(calls).toHaveLength(1);
    expect(calls[0]!.url).toBe(
      "https://chatgpt.com/backend-api/codex/models?client_version=0.178.0",
    );
    expect(calls[0]!.method).toBe("GET");
    expect(calls[0]!.headers.get("authorization")).toBe(`Bearer ${ACCESS}`);
    expect(calls[0]!.headers.get("chatgpt-account-id")).toBe(ACCOUNT);
    expect(calls[0]!.headers.get("accept")).toBe("*/*");
    expect(calls[0]!.headers.get("version")).toBe("0.178.0");
    expect(calls[0]!.headers.get("originator")).toBe("codex_cli_rs");
    expect(calls[0]!.headers.get("user-agent")).toBe("codex_cli_rs/0.178.0 (tinybots; Cloudflare Workers) unknown");
  });

  it("uses the first live model as default when the recommended Codex slug is absent", async () => {
    await storeConnection();
    const { fetchImpl } = scriptedFetch([
      () =>
        jsonResponse({
          models: [
            {
              slug: "gpt-next-sol",
              display_name: "GPT-Next-Sol",
              description: "Newest live model.",
              visibility: "list",
              priority: 4,
            },
            {
              slug: "gpt-older-luna",
              display_name: "GPT-Older-Luna",
              description: "Older live model.",
              visibility: "list",
              priority: 9,
            },
          ],
        }),
    ]);
    setCodexModelsFetchForTests(fetchImpl);
    const catalog = await json<ApiCodexModelCatalog>(
      await api("/api/model/connections/chatgpt_legacy/models"),
    );
    expect(catalog.source).toBe("live");
    expect(catalog.defaultModelId).toBe("gpt-next-sol");
    expect(catalog.models.map((model) => model.id)).toEqual(["gpt-next-sol", "gpt-older-luna"]);
    expect(catalog.models.some((model) => model.id === "gpt-6.2-sol")).toBe(false);
  });

  it("refreshes an expired token through the existing OAuth path before loading models", async () => {
    const expiredAt = Date.now() - 60_000;
    await storeConnection({ expiresAt: expiredAt });
    const before = await hubStub("hub").getModelConnectionSecret("chatgpt_legacy");
    expect(before).toBeTruthy();

    const { calls, fetchImpl } = scriptedFetch([
      (call) => {
        expect(call.url).toBe("https://auth.openai.com/oauth/token");
        expect(call.headers.get("content-type")).toContain("application/json");
        expect(call.headers.get("accept")).toBe("*/*");
        expect(call.headers.get("originator")).toBe("codex_cli_rs");
        expect(call.headers.get("user-agent")).toBe("codex_cli_rs/0.178.0 (tinybots; Cloudflare Workers) unknown");
        expect(JSON.parse(call.body)).toMatchObject({
          client_id: "app_EMoamEEZ73f0CkXaXp7hrann",
          grant_type: "refresh_token",
          refresh_token: REFRESH,
          refresh_reason: "proactive_expiry",
        });
        return jsonResponse({
          access_token: NEW_ACCESS,
          refresh_token: NEW_REFRESH,
          expires_in: 3600,
        });
      },
      (call) => {
        expect(call.headers.get("authorization")).toBe(`Bearer ${NEW_ACCESS}`);
        expect(call.headers.get("chatgpt-account-id")).toBe(ACCOUNT);
        return jsonResponse(liveCatalog());
      },
    ]);
    setCodexModelsFetchForTests(fetchImpl);

    const catalog = await json<ApiCodexModelCatalog>(
      await api("/api/model/connections/chatgpt_legacy/models"),
    );
    expect(catalog.source).toBe("live");
    expect(catalog.status).toBe("ok");
    expect(catalog.refreshed).toBe(true);
    expect(calls).toHaveLength(2);
    expect(JSON.stringify(catalog)).not.toContain(NEW_ACCESS);
    expect(JSON.stringify(catalog)).not.toContain(REFRESH);

    const record = await hubStub("hub").getModelConnection("chatgpt_legacy");
    expect(record?.status).toBe("connected");
    expect(record?.hasSecret).toBe(true);
    const ciphertext = await hubStub("hub").getModelConnectionSecret("chatgpt_legacy");
    expect(ciphertext).not.toContain(NEW_ACCESS);
    const stored = JSON.parse(await decryptSecret(ciphertext!, MASTER)) as Record<string, unknown>;
    expect(stored.accessToken).toBe(NEW_ACCESS);
    expect(stored.refreshToken).toBe(NEW_REFRESH);
    expect(stored.accountId).toBe(ACCOUNT);
  });

  it("retries with a refreshed token after a 401 from the provider", async () => {
    await storeConnection();
    const { calls, fetchImpl } = scriptedFetch([
      () => jsonResponse({ error: "unauthorized" }, 401),
      (call) => {
        expect(call.url).toBe("https://auth.openai.com/oauth/token");
        expect(call.headers.get("originator")).toBe("codex_cli_rs");
        expect(call.headers.get("user-agent")).toBe("codex_cli_rs/0.178.0 (tinybots; Cloudflare Workers) unknown");
        expect(JSON.parse(call.body)).toMatchObject({
          grant_type: "refresh_token",
          refresh_token: REFRESH,
          refresh_reason: "unauthorized_recovery",
        });
        return jsonResponse({
          access_token: NEW_ACCESS,
          refresh_token: NEW_REFRESH,
          id_token: fakeIdToken(NEW_ACCOUNT),
          expires_in: 3600,
        });
      },
      (call) => {
        expect(call.headers.get("authorization")).toBe(`Bearer ${NEW_ACCESS}`);
        expect(call.headers.get("chatgpt-account-id")).toBe(NEW_ACCOUNT);
        expect(call.headers.get("version")).toBe("0.178.0");
        expect(call.headers.get("originator")).toBe("codex_cli_rs");
        return jsonResponse(liveCatalog());
      },
    ]);
    setCodexModelsFetchForTests(fetchImpl);

    const catalog = await json<ApiCodexModelCatalog>(
      await api("/api/model/connections/chatgpt_legacy/models"),
    );
    expect(catalog.source).toBe("live");
    expect(catalog.refreshed).toBe(true);
    expect(calls).toHaveLength(3);
  });

  it("refreshes and retries when the models endpoint rejects the token with HTTP 403", async () => {
    await storeConnection();
    const { calls, fetchImpl } = scriptedFetch([
      () => jsonResponse({ detail: "forbidden" }, 403),
      (call) => {
        expect(call.url).toBe("https://auth.openai.com/oauth/token");
        expect(JSON.parse(call.body)).toMatchObject({
          grant_type: "refresh_token",
          refresh_token: REFRESH,
          refresh_reason: "unauthorized_recovery",
        });
        return jsonResponse({
          access_token: NEW_ACCESS,
          refresh_token: NEW_REFRESH,
          id_token: fakeIdToken(NEW_ACCOUNT),
          expires_in: 864000,
        });
      },
      (call) => {
        expect(call.headers.get("authorization")).toBe(`Bearer ${NEW_ACCESS}`);
        expect(call.headers.get("chatgpt-account-id")).toBe(NEW_ACCOUNT);
        return jsonResponse(liveCatalog());
      },
    ]);
    setCodexModelsFetchForTests(fetchImpl);

    const catalog = await json<ApiCodexModelCatalog>(
      await api("/api/model/connections/chatgpt_legacy/models"),
    );
    expect(catalog.source).toBe("live");
    expect(catalog.refreshed).toBe(true);
    expect(calls).toHaveLength(3);
    const stored = JSON.parse(
      (await decryptSecret(
        (await hubStub("hub").getModelConnectionSecret("chatgpt_legacy"))!,
        MASTER,
      )),
    ) as { accessToken: string; refreshToken: string };
    expect(stored.accessToken).toBe(NEW_ACCESS);
    expect(stored.refreshToken).toBe(NEW_REFRESH);
    const record = await hubStub("hub").getModelConnection("chatgpt_legacy");
    expect(record?.status).toBe("connected");
  });

  it("marks the connection expired when a 403 cannot be recovered by refresh, without leaking tokens", async () => {
    await storeConnection();
    const { calls, fetchImpl } = scriptedFetch([
      () => jsonResponse({ detail: "forbidden" }, 403),
      () =>
        jsonResponse(
          { error: { code: "invalid_grant", message: `bad ${REFRESH}` } },
          401,
        ),
    ]);
    setCodexModelsFetchForTests(fetchImpl);

    const response = await api("/api/model/connections/chatgpt_legacy/models");
    expect(response.status).toBe(409);
    const text = await response.text();
    expect(text).toContain("expired");
    expect(text).toContain("Reconnect ChatGPT");
    expect(text).not.toContain(ACCESS);
    expect(text).not.toContain(REFRESH);
    expect(text).not.toContain(NEW_ACCESS);
    expect(calls).toHaveLength(2);
    const record = await hubStub("hub").getModelConnection("chatgpt_legacy");
    expect(record?.status).toBe("expired");
    expect(record?.hasSecret).toBe(true);
  });

  it("persists a rotated refresh token when updating a model refreshes an expired token", async () => {
    const expiredAt = Date.now() - 60_000;
    await storeConnection({ modelId: "gpt-5.6-luna", expiresAt: expiredAt });
    const { calls, fetchImpl } = scriptedFetch([
      (call) => {
        expect(call.url).toBe("https://auth.openai.com/oauth/token");
        expect(JSON.parse(call.body)).toMatchObject({
          grant_type: "refresh_token",
          refresh_token: REFRESH,
          refresh_reason: "proactive_expiry",
        });
        return jsonResponse({
          access_token: NEW_ACCESS,
          refresh_token: NEW_REFRESH,
          expires_in: 7200,
        });
      },
      (call) => {
        expect(call.url).toBe(
          "https://chatgpt.com/backend-api/codex/models?client_version=0.178.0",
        );
        expect(call.headers.get("authorization")).toBe(`Bearer ${NEW_ACCESS}`);
        expect(call.headers.get("version")).toBe("0.178.0");
        expect(call.headers.get("originator")).toBe("codex_cli_rs");
        expect(call.headers.get("user-agent")).toBe("codex_cli_rs/0.178.0 (tinybots; Cloudflare Workers) unknown");
        return jsonResponse(liveCatalog());
      },
    ]);
    setCodexModelsFetchForTests(fetchImpl);

    const response = await api("/api/model/connections/chatgpt_legacy/model", {
      method: "PUT",
      body: JSON.stringify({ modelId: "gpt-6.2-sol" }),
    });
    expect(response.status).toBe(200);
    expect(calls).toHaveLength(2);
    const record = await hubStub("hub").getModelConnection("chatgpt_legacy");
    expect(record?.status).toBe("connected");
    expect(JSON.parse(record!.configJson)).toMatchObject({
      modelId: "gpt-6.2-sol",
      accountId: ACCOUNT,
    });
    expect(JSON.parse(record!.configJson).expiresAt).toBeGreaterThan(expiredAt);
    const stored = JSON.parse(
      (await decryptSecret(
        (await hubStub("hub").getModelConnectionSecret("chatgpt_legacy"))!,
        MASTER,
      )),
    ) as { accessToken: string; refreshToken: string };
    expect(stored.accessToken).toBe(NEW_ACCESS);
    expect(stored.refreshToken).toBe(NEW_REFRESH);
  });

  it("does not overwrite a newer secret when an expired-token refresh loses the race", async () => {
    await storeConnection({ modelId: "gpt-5.6-luna", expiresAt: Date.now() - 60_000 });
    const hub = hubStub("hub");
    const newerSecret = {
      accessToken: RACE_ACCESS,
      refreshToken: RACE_REFRESH,
      accountId: ACCOUNT,
      expiresAt: Date.now() + 7_200_000,
    };
    const newerCiphertext = await encryptChatGptSecret(newerSecret, MASTER);
    let injectedNewer = false;
    const { calls, fetchImpl } = scriptedFetch([
      async (call) => {
        expect(call.url).toBe("https://auth.openai.com/oauth/token");
        // A concurrent login/refresh replaces the stored secret while this
        // refresh is in flight.
        await hub.upsertModelConnection({
          id: "chatgpt_legacy",
          kind: "chatgpt_legacy",
          label: "ChatGPT (Codex)",
          configJson: JSON.stringify({
            modelId: "gpt-6.2-sol",
            accountId: ACCOUNT,
            expiresAt: newerSecret.expiresAt,
          }),
          encryptedSecret: newerCiphertext,
          status: "connected",
        });
        injectedNewer = true;
        return jsonResponse({
          access_token: STALE_ACCESS,
          refresh_token: STALE_REFRESH,
          expires_in: 3600,
        });
      },
      (call) => {
        expect(call.headers.get("authorization")).toBe(`Bearer ${RACE_ACCESS}`);
        expect(call.headers.get("chatgpt-account-id")).toBe(ACCOUNT);
        return jsonResponse(liveCatalog());
      },
    ]);
    setCodexModelsFetchForTests(fetchImpl);

    const response = await api("/api/model/connections/chatgpt_legacy/models");
    expect(response.status).toBe(200);
    expect(injectedNewer).toBe(true);
    expect(calls).toHaveLength(2);
    const storedCiphertext = await hub.getModelConnectionSecret("chatgpt_legacy");
    expect(storedCiphertext).toBe(newerCiphertext);
    const stored = JSON.parse(await decryptSecret(storedCiphertext!, MASTER)) as {
      accessToken: string;
      refreshToken: string;
    };
    expect(stored.accessToken).toBe(RACE_ACCESS);
    expect(stored.refreshToken).toBe(RACE_REFRESH);
    const record = await hub.getModelConnection("chatgpt_legacy");
    expect(JSON.parse(record!.configJson)).toMatchObject({
      modelId: "gpt-6.2-sol",
      accountId: ACCOUNT,
      expiresAt: newerSecret.expiresAt,
    });
  });

  it("preserves a concurrent model change when persisting a refreshed token", async () => {
    await storeConnection({ modelId: "gpt-5.6-luna", expiresAt: Date.now() - 60_000 });
    const hub = hubStub("hub");
    const { fetchImpl } = scriptedFetch([
      async (call) => {
        expect(call.url).toBe("https://auth.openai.com/oauth/token");
        await hub.updateModelConnectionConfig({
          id: "chatgpt_legacy",
          kind: "chatgpt_legacy",
          configPatch: { modelId: "gpt-6.3-astra" },
        });
        return jsonResponse({
          access_token: NEW_ACCESS,
          refresh_token: NEW_REFRESH,
          expires_in: 3_600_000,
        });
      },
      (call) => {
        expect(call.headers.get("authorization")).toBe(`Bearer ${NEW_ACCESS}`);
        return jsonResponse(liveCatalog());
      },
    ]);
    setCodexModelsFetchForTests(fetchImpl);

    const response = await api("/api/model/connections/chatgpt_legacy/models");
    expect(response.status).toBe(200);
    const record = await hub.getModelConnection("chatgpt_legacy");
    const config = JSON.parse(record!.configJson) as { modelId: string; expiresAt: number };
    expect(config.modelId).toBe("gpt-6.3-astra");
    expect(config.expiresAt).toBeGreaterThan(Date.now());
    const stored = JSON.parse(
      await decryptSecret((await hub.getModelConnectionSecret("chatgpt_legacy"))!, MASTER),
    ) as { accessToken: string; refreshToken: string };
    expect(stored.accessToken).toBe(NEW_ACCESS);
    expect(stored.refreshToken).toBe(NEW_REFRESH);
  });

  it("preserves a concurrently rotated secret during a model-only update", async () => {
    await storeConnection({ modelId: "gpt-5.6-luna" });
    const hub = hubStub("hub");
    const rotatedSecret = {
      accessToken: RACE_ACCESS,
      refreshToken: RACE_REFRESH,
      accountId: ACCOUNT,
      expiresAt: Date.now() + 3_600_000,
    };
    const rotatedCiphertext = await encryptChatGptSecret(rotatedSecret, MASTER);
    const { fetchImpl } = scriptedFetch([
      async (call) => {
        expect(call.url).toBe(
          "https://chatgpt.com/backend-api/codex/models?client_version=0.178.0",
        );
        await hub.upsertModelConnection({
          id: "chatgpt_legacy",
          kind: "chatgpt_legacy",
          label: "ChatGPT (Codex)",
          configJson: JSON.stringify({
            modelId: "gpt-5.6-luna",
            accountId: ACCOUNT,
            expiresAt: rotatedSecret.expiresAt,
          }),
          encryptedSecret: rotatedCiphertext,
          status: "connected",
        });
        return jsonResponse(liveCatalog());
      },
    ]);
    setCodexModelsFetchForTests(fetchImpl);

    const response = await api("/api/model/connections/chatgpt_legacy/model", {
      method: "PUT",
      body: JSON.stringify({ modelId: "gpt-6.2-sol" }),
    });
    expect(response.status).toBe(200);
    expect(await hub.getModelConnectionSecret("chatgpt_legacy")).toBe(rotatedCiphertext);
    const record = await hub.getModelConnection("chatgpt_legacy");
    expect(JSON.parse(record!.configJson)).toMatchObject({
      modelId: "gpt-6.2-sol",
      accountId: ACCOUNT,
      expiresAt: rotatedSecret.expiresAt,
    });
  });

  it("returns clear errors without a bundled catalog when the live call fails or no secret exists", async () => {
    await storeConnection();
    setCodexModelsFetchForTests(
      (async () => {
        throw new Error(`network failed with ${ACCESS}`);
      }) as typeof fetch,
    );
    const failed = await api("/api/model/connections/chatgpt_legacy/models");
    expect(failed.status).toBe(502);
    const failedText = await failed.text();
    expect(failedText).not.toContain(ACCESS);
    expect(failedText).not.toContain("gpt-6.3-astra");
    const failedBody = JSON.parse(failedText) as {
      error: { code: string; message: string };
      models?: unknown;
    };
    expect(failedBody.error.code).toBe("codex_catalog_unavailable");
    expect(failedBody.error.message).toMatch(/live model list/i);
    expect(failedBody.models).toBeUndefined();

    const httpError = await (async () => {
      setCodexModelsFetchForTests(
        (async () => jsonResponse({ error: "down" }, 503)) as typeof fetch,
      );
      return api("/api/model/connections/chatgpt_legacy/models");
    })();
    expect(httpError.status).toBe(502);
    const httpBody = await json<{ error: { code: string; message: string } }>(httpError);
    expect(httpBody.error.code).toBe("codex_catalog_unavailable");
    expect(httpBody.error.message).toMatch(/HTTP 503/);

    await storeConnection({ status: "not_configured", secret: null });
    setCodexModelsFetchForTests(undefined);
    const noSecret = await api("/api/model/connections/chatgpt_legacy/models");
    expect(noSecret.status).toBe(409);
    const noSecretText = await noSecret.text();
    const noSecretBody = JSON.parse(noSecretText) as {
      error: { code: string; message: string };
      models?: unknown;
    };
    expect(noSecretBody.error.code).toBe("chatgpt_not_connected");
    expect(noSecretBody.error.message).toMatch(/Connect ChatGPT/i);
    expect(noSecretBody.models).toBeUndefined();
  });
});

describe("ChatGPT model selection endpoint", () => {
  it("updates only the selected model, validates against the list, and preserves the secret/status", async () => {
    await storeConnection({ modelId: "gpt-5.6-luna" });
    const beforeRecord = await hubStub("hub").getModelConnection("chatgpt_legacy");
    const beforeSecret = await hubStub("hub").getModelConnectionSecret("chatgpt_legacy");
    const { fetchImpl } = scriptedFetch([() => jsonResponse(liveCatalog())]);
    setCodexModelsFetchForTests(fetchImpl);

    const response = await api("/api/model/connections/chatgpt_legacy/model", {
      method: "PUT",
      body: JSON.stringify({ modelId: "gpt-6.2-sol" }),
    });
    expect(response.status).toBe(200);
    const body = await json<{
      connection: {
        status: string;
        hasSecret: boolean;
        label: string;
        config: { modelId: string; accountId: string; expiresAt: number };
      };
    }>(response);
    expect(body.connection).toMatchObject({
      status: "connected",
      hasSecret: true,
      label: "ChatGPT (Codex)",
      config: { modelId: "gpt-6.2-sol", accountId: ACCOUNT },
    });
    expect(body.connection.config.expiresAt).toBe(beforeRecord?.configJson ? JSON.parse(beforeRecord.configJson).expiresAt : undefined);
    expect(JSON.stringify(body)).not.toContain(ACCESS);
    expect(JSON.stringify(body)).not.toContain(REFRESH);

    const afterRecord = await hubStub("hub").getModelConnection("chatgpt_legacy");
    expect(afterRecord?.status).toBe("connected");
    expect(JSON.parse(afterRecord!.configJson)).toMatchObject({
      modelId: "gpt-6.2-sol",
      accountId: ACCOUNT,
    });
    const afterSecret = await hubStub("hub").getModelConnectionSecret("chatgpt_legacy");
    expect(afterSecret).toBe(beforeSecret);
  });

  it("rejects unknown or malformed models and keeps the stored selection", async () => {
    await storeConnection({ modelId: "gpt-5.6-luna" });
    const { fetchImpl } = scriptedFetch([
      () => jsonResponse(liveCatalog()),
      () => jsonResponse(liveCatalog()),
    ]);
    setCodexModelsFetchForTests(fetchImpl);

    const unknown = await api("/api/model/connections/chatgpt_legacy/model", {
      method: "PUT",
      body: JSON.stringify({ modelId: "not-a-real-model" }),
    });
    expect(unknown.status).toBe(400);
    expect((await json<{ error: { code: string } }>(unknown)).error.code).toBe("invalid_model");

    const hidden = await api("/api/model/connections/chatgpt_legacy/model", {
      method: "PUT",
      body: JSON.stringify({ modelId: "gpt-reserve" }),
    });
    expect(hidden.status).toBe(400);

    const blank = await api("/api/model/connections/chatgpt_legacy/model", {
      method: "PUT",
      body: JSON.stringify({ modelId: "   " }),
    });
    expect(blank.status).toBe(400);

    const record = await hubStub("hub").getModelConnection("chatgpt_legacy");
    expect(JSON.parse(record!.configJson).modelId).toBe("gpt-5.6-luna");
  });

  it("fails model validation clearly when the live list is unavailable and preserves the stored model", async () => {
    await storeConnection({ modelId: "gpt-5.6-luna" });
    setCodexModelsFetchForTests(
      (async () => jsonResponse({ error: "down" }, 503)) as typeof fetch,
    );
    const unavailable = await api("/api/model/connections/chatgpt_legacy/model", {
      method: "PUT",
      body: JSON.stringify({ modelId: "gpt-6.2-sol" }),
    });
    expect(unavailable.status).toBe(502);
    const unavailableBody = await json<{ error: { code: string; message: string } }>(
      unavailable,
    );
    expect(unavailableBody.error.code).toBe("codex_catalog_unavailable");
    const record = await hubStub("hub").getModelConnection("chatgpt_legacy");
    expect(JSON.parse(record!.configJson).modelId).toBe("gpt-5.6-luna");

    const { fetchImpl } = scriptedFetch([() => jsonResponse(liveCatalog())]);
    setCodexModelsFetchForTests(fetchImpl);
    const unknown = await api("/api/model/connections/chatgpt_legacy/model", {
      method: "PUT",
      body: JSON.stringify({ modelId: "future-unlisted-model" }),
    });
    expect(unknown.status).toBe(400);
    expect((await json<{ error: { code: string } }>(unknown)).error.code).toBe("invalid_model");
    const after = await hubStub("hub").getModelConnection("chatgpt_legacy");
    expect(JSON.parse(after!.configJson).modelId).toBe("gpt-5.6-luna");
  });

  it("keeps token-based PUT requiring accessToken and rejects blank or non-string modelId", async () => {
    await storeConnection({ modelId: "gpt-5.6-luna" });
    const beforeSecret = await hubStub("hub").getModelConnectionSecret("chatgpt_legacy");
    setCodexModelsFetchForTests(
      (async () => {
        throw new Error("unexpected live fetch for rejected payload");
      }) as typeof fetch,
    );

    for (const body of [{}, { refreshToken: "refresh-only" }]) {
      const response = await api("/api/model/connections/chatgpt_legacy", {
        method: "PUT",
        body: JSON.stringify(body),
      });
      expect(response.status).toBe(400);
      const error = await json<{ error: { code: string; message: string } }>(response);
      expect(error.error.message).toBe("accessToken is required");
    }

    for (const body of [
      { modelId: "   " },
      { modelId: "gpt-6.2-sol", refreshToken: "refresh-only" },
      { accessToken: "", modelId: "gpt-6.2-sol" },
      { accessToken: 42 },
    ]) {
      const response = await api("/api/model/connections/chatgpt_legacy", {
        method: "PUT",
        body: JSON.stringify(body),
      });
      expect(response.status).toBe(400);
    }

    for (const body of [{ modelId: "" }, { modelId: 42 }]) {
      const response = await api("/api/model/connections/chatgpt_legacy", {
        method: "PUT",
        body: JSON.stringify(body),
      });
      expect(response.status).toBe(400);
      expect((await json<{ error: { code: string } }>(response)).error.code).toBe("invalid_model");
    }

    const record = await hubStub("hub").getModelConnection("chatgpt_legacy");
    expect(record?.status).toBe("connected");
    expect(JSON.parse(record!.configJson).modelId).toBe("gpt-5.6-luna");
    expect(await hubStub("hub").getModelConnectionSecret("chatgpt_legacy")).toBe(beforeSecret);
  });

  it("supports a model-only PUT on the connection without re-entering a token", async () => {
    await storeConnection({ modelId: "gpt-5.6-luna" });
    const { fetchImpl } = scriptedFetch([() => jsonResponse(liveCatalog())]);
    setCodexModelsFetchForTests(fetchImpl);
    const response = await api("/api/model/connections/chatgpt_legacy", {
      method: "PUT",
      body: JSON.stringify({ modelId: "gpt-6.2-sol" }),
    });
    expect(response.status).toBe(200);
    const body = await json<{ connection: { config: { modelId: string }; status: string } }>(
      response,
    );
    expect(body.connection.status).toBe("connected");
    expect(body.connection.config.modelId).toBe("gpt-6.2-sol");
  });
});

describe("ChatGPT refresh endpoint", () => {
  it("refreshes with Codex headers and persists the rotated token", async () => {
    await storeConnection();
    let captured: { url: string; headers: Headers; body: Record<string, unknown> } | null = null;
    setModelFetchForTests((async (input: RequestInfo | URL, init?: RequestInit) => {
      const request = new Request(input, init);
      captured = {
        url: request.url,
        headers: request.headers,
        body: (await request.json()) as Record<string, unknown>,
      };
      return jsonResponse({
        access_token: NEW_ACCESS,
        refresh_token: ["rotated", "refresh", "token"].join("-"),
        expires_in: 864000,
      });
    }) as typeof fetch);

    const response = await api("/api/model/connections/chatgpt_legacy/refresh", {
      method: "POST",
    });
    expect(response.status).toBe(200);
    const text = await response.text();
    expect(text).not.toContain(ACCESS);
    expect(text).not.toContain(REFRESH);
    expect(text).not.toContain(NEW_ACCESS);
    expect(captured).not.toBeNull();
    expect(captured!.url).toBe("https://auth.openai.com/oauth/token");
    expect(captured!.headers.get("content-type")).toBe("application/json");
    expect(captured!.headers.get("accept")).toBe("*/*");
    expect(captured!.headers.get("originator")).toBe("codex_cli_rs");
    expect(captured!.headers.get("user-agent")).toBe("codex_cli_rs/0.178.0 (tinybots; Cloudflare Workers) unknown");
    expect(captured!.body).toMatchObject({
      client_id: "app_EMoamEEZ73f0CkXaXp7hrann",
      grant_type: "refresh_token",
      refresh_token: REFRESH,
      refresh_reason: "proactive_expiry",
    });

    const stored = JSON.parse(
      (await decryptSecret(
        (await hubStub("hub").getModelConnectionSecret("chatgpt_legacy"))!,
        MASTER,
      )),
    ) as { accessToken: string; refreshToken: string };
    expect(stored.accessToken).toBe(NEW_ACCESS);
    expect(stored.refreshToken).toBe(["rotated", "refresh", "token"].join("-"));
    const record = await hubStub("hub").getModelConnection("chatgpt_legacy");
    expect(record?.status).toBe("connected");
  });

  it("marks the connection expired on rejected refresh without leaking tokens", async () => {
    await storeConnection();
    setModelFetchForTests((async (input: RequestInfo | URL, init?: RequestInit) => {
      const request = new Request(input, init);
      expect(request.url).toBe("https://auth.openai.com/oauth/token");
      expect(request.headers.get("originator")).toBe("codex_cli_rs");
      return jsonResponse(
        { error: { code: "invalid_grant", message: `rejected ${REFRESH} ${ACCESS}` } },
        401,
      );
    }) as typeof fetch);

    const response = await api("/api/model/connections/chatgpt_legacy/refresh", {
      method: "POST",
    });
    expect(response.status).toBe(409);
    const text = await response.text();
    expect(text).toContain("expired");
    expect(text).not.toContain(ACCESS);
    expect(text).not.toContain(REFRESH);
    const record = await hubStub("hub").getModelConnection("chatgpt_legacy");
    expect(record?.status).toBe("expired");
    expect(record?.hasSecret).toBe(true);
  });
  it("leaves status unchanged on transient, 5xx and decrypt refresh errors", async () => {
    await storeConnection();
    const beforeCiphertext = await hubStub("hub").getModelConnectionSecret("chatgpt_legacy");

    setModelFetchForTests((async () =>
      jsonResponse({ error: { message: "temporarily unavailable" } }, 503)) as typeof fetch);
    const unavailable = await api("/api/model/connections/chatgpt_legacy/refresh", {
      method: "POST",
    });
    expect(unavailable.status).toBe(502);
    const unavailableText = await unavailable.text();
    expect(unavailableText).toContain("chatgpt_refresh_unavailable");
    expect(unavailableText).not.toContain(ACCESS);
    expect(unavailableText).not.toContain(REFRESH);
    expect((await hubStub("hub").getModelConnection("chatgpt_legacy"))?.status).toBe("connected");
    expect(await hubStub("hub").getModelConnectionSecret("chatgpt_legacy")).toBe(beforeCiphertext);

    setModelFetchForTests((async () => {
      throw new Error("network down");
    }) as typeof fetch);
    const network = await api("/api/model/connections/chatgpt_legacy/refresh", {
      method: "POST",
    });
    expect(network.status).toBe(502);
    expect((await hubStub("hub").getModelConnection("chatgpt_legacy"))?.status).toBe("connected");
    expect(await hubStub("hub").getModelConnectionSecret("chatgpt_legacy")).toBe(beforeCiphertext);

    await storeConnection({ secret: "corrupt-ciphertext" });
    const corrupt = await api("/api/model/connections/chatgpt_legacy/refresh", {
      method: "POST",
    });
    expect(corrupt.status).toBe(502);
    const corruptText = await corrupt.text();
    expect(corruptText).toContain("chatgpt_refresh_unavailable");
    expect(corruptText).not.toContain("corrupt-ciphertext");
    expect((await hubStub("hub").getModelConnection("chatgpt_legacy"))?.status).toBe("connected");
  });

  it("does not overwrite a concurrent secret rotation or model change during refresh", async () => {
    await storeConnection({ modelId: "gpt-5.6-luna" });
    const hub = hubStub("hub");
    const newerSecret = {
      accessToken: RACE_ACCESS,
      refreshToken: RACE_REFRESH,
      accountId: ACCOUNT,
      expiresAt: Date.now() + 7_200_000,
    };
    const newerCiphertext = await encryptChatGptSecret(newerSecret, MASTER);
    setModelFetchForTests((async (input: RequestInfo | URL, init?: RequestInit) => {
      const request = new Request(input, init);
      expect(request.url).toBe("https://auth.openai.com/oauth/token");
      await hub.upsertModelConnection({
        id: "chatgpt_legacy",
        kind: "chatgpt_legacy",
        label: "ChatGPT (Codex)",
        configJson: JSON.stringify({
          modelId: "gpt-6.3-astra",
          accountId: ACCOUNT,
          expiresAt: newerSecret.expiresAt,
        }),
        encryptedSecret: newerCiphertext,
        status: "connected",
      });
      return jsonResponse({
        access_token: STALE_ACCESS,
        refresh_token: STALE_REFRESH,
        expires_in: 3600,
      });
    }) as typeof fetch);

    const response = await api("/api/model/connections/chatgpt_legacy/refresh", {
      method: "POST",
    });
    expect(response.status).toBe(200);
    const body = await json<{ connection: { config: { modelId: string } } }>(response);
    expect(body.connection.config.modelId).toBe("gpt-6.3-astra");
    expect(await hub.getModelConnectionSecret("chatgpt_legacy")).toBe(newerCiphertext);
    const record = await hub.getModelConnection("chatgpt_legacy");
    expect(record?.status).toBe("connected");
  });

  it("preserves a model change made while refresh is in flight and reconnects an expired status", async () => {
    await storeConnection({ modelId: "gpt-5.6-luna", status: "expired" });
    const hub = hubStub("hub");
    setModelFetchForTests((async (input: RequestInfo | URL, init?: RequestInit) => {
      const request = new Request(input, init);
      expect(request.url).toBe("https://auth.openai.com/oauth/token");
      await hub.updateModelConnectionConfig({
        id: "chatgpt_legacy",
        kind: "chatgpt_legacy",
        configPatch: { modelId: "gpt-6.3-astra" },
      });
      return jsonResponse({
        access_token: NEW_ACCESS,
        refresh_token: NEW_REFRESH,
        expires_in: 3_600_000,
      });
    }) as typeof fetch);

    const response = await api("/api/model/connections/chatgpt_legacy/refresh", {
      method: "POST",
    });
    expect(response.status).toBe(200);
    const body = await json<{
      connection: { status: string; config: { modelId: string } };
    }>(response);
    expect(body.connection.status).toBe("connected");
    expect(body.connection.config.modelId).toBe("gpt-6.3-astra");
    const record = await hub.getModelConnection("chatgpt_legacy");
    expect(record?.status).toBe("connected");
    const stored = JSON.parse(
      await decryptSecret((await hub.getModelConnectionSecret("chatgpt_legacy"))!, MASTER),
    ) as { accessToken: string; refreshToken: string };
    expect(stored.accessToken).toBe(NEW_ACCESS);
    expect(stored.refreshToken).toBe(NEW_REFRESH);
  });
});

describe("clean connection display names", () => {
  it("shows the new ChatGPT label for stored old-label connections", async () => {
    await storeConnection({
      label: "ChatGPT (legacy token)",
      modelId: "gpt-6.2-sol",
    });
    const list = await json<{ connections: Array<{ id: string; label: string }> }>(
      await api("/api/model/connections"),
    );
    const chatgpt = list.connections.find((connection) => connection.id === "chatgpt_legacy");
    expect(chatgpt?.label).toBe("ChatGPT (Codex)");
    expect(list.connections.map((connection) => connection.label).join(" ")).not.toMatch(/legacy/i);

    const detail = await json<{ connection: { label: string } }>(
      await api("/api/model/connections/chatgpt_legacy"),
    );
    expect(detail.connection.label).toBe("ChatGPT (Codex)");
  });
});
