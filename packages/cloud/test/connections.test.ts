import { describe, expect, it } from "vitest";
import { zstdDecompressSync } from "node:zlib";
import { streamSimple as codexStreamSimple } from "@earendil-works/pi-ai/api/openai-codex-responses";
import type { ModelConnectionRecord } from "../src/hub/store";
import {
  checkConnection,
  createModelRuntime,
  effectiveGatewayId,
  encryptChatGptSecret,
  refreshChatGptSecret,
  type ChatGptConnectionStore,
  type ChatGptSecret,
} from "../src/models/connections";
import { decryptSecret, encryptSecret } from "../src/models/crypto";
import { providerFailureText } from "../src/models/provider-errors";
import { buildSystemPrompt } from "../src/bot/system-prompt";
import {
  REPLY_COMPONENT_INFO,
  REPLY_COMPONENT_NAMES,
  componentSignature,
  parseReplyText,
  REPLY_ACTION,
  RESERVED_AUTHORITY_LABELS,
  validateReplyPayload,
} from "@tinybots/protocol";
import { hubStub } from "./helpers";

const NOW = 1_800_000_000_000;
const TEST_ACCESS = ["test", "access"].join("-");
const TEST_REFRESH = ["test", "refresh"].join("-");
const MASTER = "test-master-key";
const USER_AGENT = "codex_cli_rs/0.178.0 (tinybots; Cloudflare Workers) unknown";

function b64url(value: unknown): string {
  return btoa(JSON.stringify(value))
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");
}

function jwtFor(accountId: string, expSeconds = Math.floor(NOW / 1000) + 3600): string {
  return `${b64url({ alg: "RS256", typ: "JWT" })}.${b64url({
    exp: expSeconds,
    "https://api.openai.com/auth": { chatgpt_account_id: accountId },
  })}.signature`;
}

function sseSuccessResponse(text: string, phase?: string): Response {
  const events = [
    { type: "response.created", response: { id: "resp_test" } },
    {
      type: "response.output_item.added",
      output_index: 0,
      item: { id: "msg_test", type: "message", role: "assistant", status: "in_progress", content: [] },
    },
    { type: "response.output_text.delta", output_index: 0, content_index: 0, delta: text },
    {
      type: "response.output_item.done",
      output_index: 0,
      item: {
        id: "msg_test",
        type: "message",
        role: "assistant",
        status: "completed",
        ...(phase ? { phase } : {}),
        content: [{ type: "output_text", text, annotations: [] }],
      },
    },
    {
      type: "response.completed",
      response: {
        id: "resp_test",
        status: "completed",
        output: [],
        usage: { input_tokens: 10, output_tokens: 2, total_tokens: 12 },
      },
    },
  ];
  const body = events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join("");
  return new Response(body, { status: 200, headers: { "content-type": "text/event-stream" } });
}

function memoryConnectionStore(
  initialRecord: ModelConnectionRecord,
  initialCiphertext: string,
): {
  store: ChatGptConnectionStore;
  getRecord: () => ModelConnectionRecord;
  getCiphertext: () => string;
  expiredCalls: unknown[];
} {
  let currentRecord = initialRecord;
  let currentCiphertext = initialCiphertext;
  const expiredCalls: unknown[] = [];
  const store: ChatGptConnectionStore = {
    getModelConnection: async () => currentRecord,
    getModelConnectionSecret: async () => currentCiphertext,
    refreshModelConnectionSecretIfCurrent: async (input) => {
      if (currentCiphertext !== input.expectedSecret) return null;
      currentCiphertext = input.encryptedSecret;
      const config = JSON.parse(currentRecord.configJson) as Record<string, unknown>;
      if (input.accountId !== undefined) config.accountId = input.accountId;
      if (input.expiresAt !== undefined) config.expiresAt = input.expiresAt;
      currentRecord = {
        ...currentRecord,
        configJson: JSON.stringify(config),
        hasSecret: true,
        status: currentRecord.status === "expired" ? "connected" : currentRecord.status,
        updatedAt: NOW,
      };
      return currentRecord;
    },
    markModelConnectionExpiredIfSecretCurrent: async (input) => {
      if (currentCiphertext !== input.expectedSecret) return null;
      expiredCalls.push(input);
      currentRecord = { ...currentRecord, status: "expired", updatedAt: NOW };
      return currentRecord;
    },
  };
  return {
    store,
    getRecord: () => currentRecord,
    getCiphertext: () => currentCiphertext,
    expiredCalls,
  };
}

function record(
  kind: ModelConnectionRecord["kind"],
  config: Record<string, unknown>,
  patch: Partial<ModelConnectionRecord> = {},
): ModelConnectionRecord {
  return {
    id: kind,
    kind,
    label: kind,
    configJson: JSON.stringify(config),
    hasSecret: false,
    status: "ready",
    updatedAt: NOW,
    ...patch,
  };
}

const fakeAi = {} as Ai;

describe("model connections", () => {
  it("encrypts and decrypts connector tokens", async () => {
    const ciphertext = await encryptSecret("secret-token", MASTER);
    expect(ciphertext.startsWith("v1.")).toBe(true);
    expect(ciphertext).not.toContain("secret-token");
    await expect(decryptSecret(ciphertext, MASTER)).resolves.toBe("secret-token");
    await expect(decryptSecret(ciphertext, "wrong-key")).rejects.toBeTruthy();
  });

  it("accepts an AI Gateway @cf model through env.AI.run", async () => {
    const connection = record("ai_gateway", {
      gatewayId: "gateway-prod",
      modelId: "@cf/deepseek-ai/deepseek-v4.1-flash-1214",
    });
    const checked = await checkConnection(connection, { AI: fakeAi }, null, { testMode: false });
    expect(checked.ok).toBe(true);
    if (!checked.ok) return;
    const runtime = createModelRuntime(checked.connection, { AI: fakeAi });
    expect(runtime.kind).toBe("ai_gateway");
    expect(runtime.model.id).toBe("@cf/deepseek-ai/deepseek-v4.1-flash-1214");
    expect(runtime.models.getProvider("cloudflare")).toBeDefined();
  });

  it("treats an empty or unset AI Gateway ID as the default gateway", async () => {
    for (const config of [
      { modelId: "@cf/deepseek-ai/deepseek-v4.1-flash-1214" },
      { gatewayId: "", modelId: "@cf/deepseek-ai/deepseek-v4.1-flash-1214" },
      { gatewayId: "   ", modelId: "@cf/deepseek-ai/deepseek-v4.1-flash-1214" },
    ]) {
      const checked = await checkConnection(record("ai_gateway", config), { AI: fakeAi }, null, {
        testMode: false,
      });
      expect(checked.ok).toBe(true);
      if (!checked.ok) continue;
      const runtime = createModelRuntime(checked.connection, { AI: fakeAi });
      expect(runtime.kind).toBe("ai_gateway");
      expect(runtime.model.id).toBe("@cf/deepseek-ai/deepseek-v4.1-flash-1214");
      expect(runtime.models.getProvider("cloudflare")).toBeDefined();
    }

    // A missing model is still blocked; the default gateway alone is not enough.
    const missingModel = await checkConnection(record("ai_gateway", {}), { AI: fakeAi }, null);
    expect(missingModel.ok ? null : missingModel.blocked.reason).toBe("gateway_missing");

    // A custom saved gateway ID still flows through check and runtime creation.
    const custom = await checkConnection(
      record("ai_gateway", { gatewayId: "tinybot", modelId: "openai/gpt-6.2-sol" }),
      { AI: fakeAi },
      null,
    );
    expect(custom.ok).toBe(true);
    if (!custom.ok) return;
    const customRuntime = createModelRuntime(custom.connection, { AI: fakeAi });
    expect(customRuntime.model.id).toBe("openai/gpt-6.2-sol");
  });

  it("uses AI_GATEWAY_ID as the default Gateway ID with explicit config precedence", async () => {
    expect(effectiveGatewayId({}, {})).toBe("default");
    expect(effectiveGatewayId({}, { AI_GATEWAY_ID: "tinybot" })).toBe("tinybot");
    expect(effectiveGatewayId({ gatewayId: "  " }, { AI_GATEWAY_ID: " tinybot " })).toBe(
      "tinybot",
    );
    expect(effectiveGatewayId({ gatewayId: "custom-gw" }, { AI_GATEWAY_ID: "tinybot" })).toBe(
      "custom-gw",
    );
    expect(effectiveGatewayId({ gatewayId: "" }, { AI_GATEWAY_ID: "tinybot" })).toBe("tinybot");
    expect(effectiveGatewayId({}, { AI_GATEWAY_ID: "   " })).toBe("default");

    const envDefault = { AI: fakeAi, AI_GATEWAY_ID: "tinybot" };
    const defaulted = await checkConnection(
      record("ai_gateway", {
        modelId: "@cf/deepseek-ai/deepseek-v4.1-flash-1214",
      }),
      envDefault,
      null,
    );
    expect(defaulted.ok).toBe(true);
    if (!defaulted.ok) return;
    expect(defaulted.connection.config.gatewayId).toBe("tinybot");
    const runtime = createModelRuntime(defaulted.connection, envDefault);
    expect(runtime.kind).toBe("ai_gateway");
    expect(runtime.model.id).toBe("@cf/deepseek-ai/deepseek-v4.1-flash-1214");

    const explicit = await checkConnection(
      record("ai_gateway", {
        gatewayId: "custom-gw",
        modelId: "@cf/deepseek-ai/deepseek-v4.1-flash-1017",
      }),
      envDefault,
      null,
    );
    expect(explicit.ok).toBe(true);
    if (!explicit.ok) return;
    expect(explicit.connection.config.gatewayId).toBe("custom-gw");
    expect(createModelRuntime(explicit.connection, envDefault).model.id).toBe(
      "@cf/deepseek-ai/deepseek-v4.1-flash-1017",
    );
  });

  it("accepts a custom HTTPS endpoint only when CUSTOM_API_KEY is present", async () => {
    const connection = record("custom_openai", {
      baseUrl: "https://llm.example.com/v1",
      modelId: "sample-model",
    });
    const checked = await checkConnection(connection, { CUSTOM_API_KEY: "key" }, null, {
      testMode: false,
      probe: async () => "ok",
    });
    expect(checked.ok).toBe(true);
    if (!checked.ok) return;
    const runtime = createModelRuntime(checked.connection, { CUSTOM_API_KEY: "key" });
    expect(runtime.model).toEqual({ provider: "custom", id: "sample-model" });
    expect(runtime.models.getProvider("custom")).toBeDefined();
  });

  it("accepts an unexpired ChatGPT legacy token and refreshes an expired one", async () => {
    const secret: ChatGptSecret = {
      accessToken: TEST_ACCESS,
      refreshToken: TEST_REFRESH,
      expiresAt: NOW + 3_600_000,
      accountId: "acct_1",
    };
    const ciphertext = await encryptChatGptSecret(secret, MASTER);
    const connection = record(
      "chatgpt_legacy",
      { modelId: "gpt-5.6-luna", accountId: "acct_1", expiresAt: secret.expiresAt },
      { hasSecret: true, status: "connected" },
    );
    const checked = await checkConnection(connection, { CONNECTOR_MASTER_KEY: MASTER }, ciphertext, {
      testMode: false,
      now: NOW,
    });
    expect(checked.ok).toBe(true);
    if (!checked.ok) return;
    const runtime = createModelRuntime(checked.connection, { CONNECTOR_MASTER_KEY: MASTER });
    expect(runtime.model).toEqual({ provider: "chatgpt-legacy", id: "gpt-5.6-luna" });
    expect(runtime.models.getProvider("chatgpt-legacy")?.name).toBe("ChatGPT (Codex)");

    const model = runtime.models.getModel("chatgpt-legacy", "gpt-5.6-luna");
    expect(model?.headers).toMatchObject({
      version: "0.178.0",
      originator: "codex_cli_rs",
      "user-agent": "codex_cli_rs/0.178.0 (tinybots; Cloudflare Workers) unknown",
    });

    let captured: { url: string; headers: Headers; body: Record<string, unknown> } | null = null;
    const refreshed = await refreshChatGptSecret(secret, (async (
      input: RequestInfo | URL,
      init?: RequestInit,
    ) => {
      const request = new Request(input, init);
      captured = {
        url: request.url,
        headers: request.headers,
        body: (await request.json()) as Record<string, unknown>,
      };
      return new Response(
        JSON.stringify({
          access_token: TEST_ACCESS,
          refresh_token: TEST_REFRESH,
          expires_in: 3600,
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    }) as unknown as typeof fetch);
    expect(refreshed.accessToken).toBe(TEST_ACCESS);
    expect(refreshed.refreshToken).toBe(TEST_REFRESH);
    expect(captured).not.toBeNull();
    expect(captured!.url).toBe("https://auth.openai.com/oauth/token");
    expect(captured!.headers.get("content-type")).toBe("application/json");
    expect(captured!.headers.get("accept")).toBe("*/*");
    expect(captured!.headers.get("originator")).toBe("codex_cli_rs");
    expect(captured!.headers.get("user-agent")).toBe("codex_cli_rs/0.178.0 (tinybots; Cloudflare Workers) unknown");
    expect(captured!.body).toMatchObject({
      client_id: "app_EMoamEEZ73f0CkXaXp7hrann",
      grant_type: "refresh_token",
      refresh_token: TEST_REFRESH,
      refresh_reason: "proactive_expiry",
    });
  });

  it("sends Codex client and version headers on streaming model requests", async () => {
    const b64url = (value: unknown) =>
      btoa(JSON.stringify(value)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
    const accessToken = `${b64url({ alg: "RS256", typ: "JWT" })}.${b64url({
      exp: Math.floor((NOW + 3_600_000) / 1000),
      "https://api.openai.com/auth": { chatgpt_account_id: "acct_1" },
    })}.signature`;
    const secret: ChatGptSecret = {
      accessToken,
      refreshToken: TEST_REFRESH,
      expiresAt: NOW + 3_600_000,
      accountId: "acct_1",
    };
    const ciphertext = await encryptChatGptSecret(secret, MASTER);
    const connection = record(
      "chatgpt_legacy",
      { modelId: "gpt-6.2-sol", accountId: "acct_1", expiresAt: secret.expiresAt },
      { hasSecret: true, status: "connected" },
    );
    const checked = await checkConnection(
      connection,
      { CONNECTOR_MASTER_KEY: MASTER },
      ciphertext,
      { testMode: false, now: NOW },
    );
    expect(checked.ok).toBe(true);
    if (!checked.ok) return;
    const runtime = createModelRuntime(checked.connection, { CONNECTOR_MASTER_KEY: MASTER });
    const model = runtime.models.getModel("chatgpt-legacy", "gpt-6.2-sol")!;
    let captured: { url: string; headers: Headers } | null = null;
    const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const request = new Request(input, init);
      captured = { url: request.url, headers: request.headers };
      return new Response("upstream unavailable", { status: 503 });
    }) as typeof fetch;
    const stream = runtime.models.streamSimple(
      model,
      { messages: [{ role: "user", content: "Hello", timestamp: Date.now() }] },
      { fetch: fetchImpl, transport: "sse" },
    );
    const result = await stream.result();
    expect(result.stopReason).toBe("error");
    expect(captured).not.toBeNull();
    expect(captured!.url).toBe("https://chatgpt.com/backend-api/codex/responses");
    expect(captured!.headers.get("authorization")).toBe(`Bearer ${accessToken}`);
    expect(captured!.headers.get("chatgpt-account-id")).toBe("acct_1");
    expect(captured!.headers.get("version")).toBe("0.178.0");
    expect(captured!.headers.get("originator")).toBe("codex_cli_rs");
    expect(captured!.headers.get("user-agent")).toBe("codex_cli_rs/0.178.0 (tinybots; Cloudflare Workers) unknown");
    expect(captured!.headers.get("openai-beta")).toBe("responses=experimental");
    expect(captured!.headers.get("accept")).toBe("text/event-stream");
    expect(captured!.headers.get("content-type")).toBe("application/json");
  });


  it("omits reasoning.effort none for gpt-6.2-sol and sibling off:null models and preserves Codex connection settings", async () => {
    const accessToken = jwtFor("acct_1");
    const secret: ChatGptSecret = {
      accessToken,
      refreshToken: TEST_REFRESH,
      expiresAt: NOW + 3_600_000,
      accountId: "acct_1",
    };
    const ciphertext = await encryptChatGptSecret(secret, MASTER);
    const offNullModels = [
      { id: "gpt-6.2-sol", contextWindow: 500_000, maxTokens: 128_000 },
      { id: "gpt-6-astra", contextWindow: 272_000, maxTokens: 128_000 },
      { id: "gpt-6.1-sol", contextWindow: 500_000, maxTokens: 128_000 },
      { id: "gpt-6.2-astra", contextWindow: 272_000, maxTokens: 128_000 },
      { id: "gpt-6.3-astra", contextWindow: 272_000, maxTokens: 128_000 },
    ];
    for (const spec of offNullModels) {
      const connection = record(
        "chatgpt_legacy",
        { modelId: spec.id, accountId: "acct_1", expiresAt: secret.expiresAt },
        { hasSecret: true, status: "connected" },
      );
      const checked = await checkConnection(
        connection,
        { CONNECTOR_MASTER_KEY: MASTER },
        ciphertext,
        { testMode: false, now: NOW },
      );
      expect(checked.ok).toBe(true);
      if (!checked.ok) return;
      const runtime = createModelRuntime(checked.connection, { CONNECTOR_MASTER_KEY: MASTER });
      const model = runtime.models.getModel("chatgpt-legacy", spec.id)!;
      expect(model.provider).toBe("chatgpt-legacy");
      expect(model.baseUrl).toBe("https://chatgpt.com/backend-api");
      expect(model.headers).toMatchObject({
        version: "0.178.0",
        originator: "codex_cli_rs",
        "user-agent": USER_AGENT,
      });
      expect(model.contextWindow).toBe(spec.contextWindow);
      expect(model.maxTokens).toBe(spec.maxTokens);
      expect((model as { thinkingLevelMap?: Record<string, unknown> }).thinkingLevelMap?.off).toBeNull();
      expect((model as { compat?: Record<string, unknown> }).compat).toMatchObject({
        supportsOpenAIGrammarTools: true,
        supportsAdditionalTools: true,
        supportsToolSearch: true,
        supportsMidConvoSystemMessages: true,
        supportsMidConvoEffort: true,
      });
      let captured: { body: Record<string, unknown>; headers: Headers } | null = null;
      const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
        const request = new Request(input, init);
        const raw = await request.text();
        captured = {
          body: JSON.parse(raw) as Record<string, unknown>,
          headers: request.headers,
        };
        return sseSuccessResponse("OK");
      }) as typeof fetch;
      const result = await runtime.models
        .streamSimple(
          model,
          { messages: [{ role: "user", content: "Hello", timestamp: Date.now() }] },
          { fetch: fetchImpl, transport: "sse" },
        )
        .result();
      expect(result.stopReason).toBe("stop");
      expect(captured).not.toBeNull();
      expect(captured!.body.model).toBe(spec.id);
      expect(captured!.body.reasoning).toBeUndefined();
      expect(captured!.headers.get("authorization")).toBe(`Bearer ${accessToken}`);
      expect(captured!.headers.get("chatgpt-account-id")).toBe("acct_1");
    }
  });

  it("falls back to openAICompatibleModel defaults for unknown and prototype-named chatgpt-legacy slugs", async () => {
    const accessToken = jwtFor("acct_1");
    const secret: ChatGptSecret = {
      accessToken,
      refreshToken: TEST_REFRESH,
      expiresAt: NOW + 3_600_000,
      accountId: "acct_1",
    };
    const ciphertext = await encryptChatGptSecret(secret, MASTER);
    for (const slug of ["gpt-9.9-unknown", "toString"]) {
      const connection = record(
        "chatgpt_legacy",
        { modelId: slug, accountId: "acct_1", expiresAt: secret.expiresAt },
        { hasSecret: true, status: "connected" },
      );
      const checked = await checkConnection(
        connection,
        { CONNECTOR_MASTER_KEY: MASTER },
        ciphertext,
        { testMode: false, now: NOW },
      );
      expect(checked.ok).toBe(true);
      if (!checked.ok) return;
      const runtime = createModelRuntime(checked.connection, { CONNECTOR_MASTER_KEY: MASTER });
      const model = runtime.models.getModel("chatgpt-legacy", slug)!;
      expect(model.provider).toBe("chatgpt-legacy");
      expect(model.baseUrl).toBe("https://chatgpt.com/backend-api");
      expect(model.contextWindow).toBe(272_000);
      expect(model.maxTokens).toBe(32_000);
      expect((model as { thinkingLevelMap?: unknown }).thinkingLevelMap).toBeUndefined();
      expect((model as { compat?: unknown }).compat).toBeUndefined();
      let capturedBody: Record<string, unknown> | null = null;
      const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
        const request = new Request(input, init);
        capturedBody = JSON.parse(await request.text()) as Record<string, unknown>;
        return sseSuccessResponse("OK");
      }) as typeof fetch;
      const result = await runtime.models
        .streamSimple(
          model,
          { messages: [{ role: "user", content: "Hello", timestamp: Date.now() }] },
          { fetch: fetchImpl, transport: "sse" },
        )
        .result();
      expect(result.stopReason).toBe("stop");
      expect(capturedBody).not.toBeNull();
      expect(capturedBody!.model).toBe(slug);
      // Unknown slugs still inherit openAICompatibleModel's reasoning: true with no thinkingLevelMap.
      expect(capturedBody!.reasoning).toEqual({ effort: "none", summary: "auto" });
    }
  });

  it("confirms raw Codex SSE still compresses requests so the decode fix is exercised", async () => {
    let captured: { encoding: string | null; bytes: Uint8Array } | null = null;
    const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const request = new Request(input, init);
      captured = {
        encoding: request.headers.get("content-encoding"),
        bytes: new Uint8Array(await request.arrayBuffer()),
      };
      return sseSuccessResponse("OK");
    }) as typeof fetch;
    const rawModel = {
      id: "gpt-6.2-sol",
      name: "GPT-6.2 Sol",
      api: "openai-codex-responses",
      provider: "chatgpt-legacy",
      baseUrl: "https://chatgpt.com/backend-api",
      reasoning: false,
      input: ["text"],
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
      contextWindow: 272_000,
      maxTokens: 32_000,
    } as never;
    const result = await codexStreamSimple(
      rawModel,
      { messages: [{ role: "user", content: "hello", timestamp: Date.now() }] } as never,
      { apiKey: jwtFor("acct_1"), fetch: fetchImpl, transport: "sse" },
    ).result();
    expect(result.stopReason).toBe("stop");
    expect(captured).not.toBeNull();
    expect(captured!.encoding).toBe("zstd");
    const decoded = zstdDecompressSync(captured!.bytes);
    const body = JSON.parse(new TextDecoder().decode(decoded)) as Record<string, unknown>;
    expect(body.model).toBe("gpt-6.2-sol");
  });

  it("sends a long follow-up over ChatGPT Codex uncompressed and past the 128 KiB bug", async () => {
    const accessToken = jwtFor("acct_1");
    const secret: ChatGptSecret = {
      accessToken,
      refreshToken: TEST_REFRESH,
      expiresAt: NOW + 3_600_000,
      accountId: "acct_1",
    };
    const ciphertext = await encryptChatGptSecret(secret, MASTER);
    const connection = record(
      "chatgpt_legacy",
      { modelId: "gpt-6.2-sol", accountId: "acct_1", expiresAt: secret.expiresAt },
      { hasSecret: true, status: "connected" },
    );
    const checked = await checkConnection(
      connection,
      { CONNECTOR_MASTER_KEY: MASTER },
      ciphertext,
      { now: NOW },
    );
    expect(checked.ok).toBe(true);
    if (!checked.ok) return;
    const longReply = "医疗预约合规流程说明。".repeat(4000);
    const seen: Array<{ encoding: string | null; bytes: number; body: Record<string, unknown> }> = [];
    const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const request = new Request(input, init);
      const encoding = request.headers.get("content-encoding");
      const wire = new Uint8Array(await request.arrayBuffer());
      let bytes = wire;
      if (encoding?.toLowerCase() === "zstd") {
        bytes = new Uint8Array(zstdDecompressSync(wire));
      }
      if (encoding?.toLowerCase() === "zstd" && bytes.byteLength > 131_072) {
        return new Response(JSON.stringify({ detail: "Bad Request" }), {
          status: 400,
          headers: { "content-type": "application/json" },
        });
      }
      const body = JSON.parse(new TextDecoder().decode(bytes)) as Record<string, unknown>;
      seen.push({ encoding, bytes: bytes.byteLength, body });
      if (seen.length === 1) return sseSuccessResponse(longReply, "final_answer");
      return sseSuccessResponse("Here is the card.", "final_answer");
    }) as typeof fetch;
    const runtime = createModelRuntime(checked.connection, { CONNECTOR_MASTER_KEY: MASTER }, { fetchImpl });
    const model = runtime.models.getModel("chatgpt-legacy", "gpt-6.2-sol")!;
    const first = await runtime.models
      .streamSimple(
        model,
        { messages: [{ role: "user", content: "说明医疗预约合规流程", timestamp: Date.now() }] },
        { fetch: fetchImpl, transport: "sse" },
      )
      .result();
    expect(first.stopReason).toBe("stop");
    const second = await runtime.models
      .streamSimple(
        model,
        {
          messages: [
            { role: "user", content: "说明医疗预约合规流程", timestamp: Date.now() },
            first,
            { role: "user", content: "能用 Json render 来给我展示吗?", timestamp: Date.now() },
          ],
        },
        { fetch: fetchImpl, transport: "sse" },
      )
      .result();
    expect(second.stopReason).toBe("stop");
    expect(seen).toHaveLength(2);
    expect(seen[1]?.encoding).toBeNull();
    expect(seen[1]?.bytes).toBeGreaterThan(131_072);
    expect(seen[1]?.body.input).toBeInstanceOf(Array);
    expect(JSON.stringify(seen[1]?.body.input)).toContain(longReply);
  });

  it("logs only model failures and never auth refresh traffic during token rotation", async () => {
    const oldAccessToken = jwtFor("acct_1");
    const newAccessToken = jwtFor("acct_2");
    const secret: ChatGptSecret = {
      accessToken: oldAccessToken,
      refreshToken: TEST_REFRESH,
      expiresAt: NOW + 3_600_000,
      accountId: "acct_1",
    };
    const ciphertext = await encryptChatGptSecret(secret, MASTER);
    const connection = record(
      "chatgpt_legacy",
      { modelId: "gpt-6.2-sol", accountId: "acct_1", expiresAt: secret.expiresAt },
      { hasSecret: true, status: "connected" },
    );
    const checked = await checkConnection(
      connection,
      { CONNECTOR_MASTER_KEY: MASTER },
      ciphertext,
      { now: NOW },
    );
    expect(checked.ok).toBe(true);
    if (!checked.ok) return;
    const events: Array<Record<string, unknown>> = [];
    let refreshCalls = 0;
    let modelCalls = 0;
    const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const request = new Request(input, init);
      if (request.url === "https://auth.openai.com/oauth/token") {
        refreshCalls += 1;
        const body = (await request.json()) as Record<string, unknown>;
        expect(body.refresh_token).toBe(TEST_REFRESH);
        return new Response(
          JSON.stringify({
            access_token: newAccessToken,
            refresh_token: "next_refresh",
            expires_in: 3600,
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      modelCalls += 1;
      if (modelCalls === 1) {
        return new Response(
          JSON.stringify({ error: { message: "model auth retry", code: "unauthorized" } }),
          { status: 401, headers: { "content-type": "application/json" } },
        );
      }
      return sseSuccessResponse("OK");
    }) as typeof fetch;
    const runtime = createModelRuntime(
      checked.connection,
      { CONNECTOR_MASTER_KEY: MASTER },
      { onProviderError: (event) => events.push(event as unknown as Record<string, unknown>) },
    );
    const model = runtime.models.getModel("chatgpt-legacy", "gpt-6.2-sol")!;
    const result = await runtime.models
      .streamSimple(
        model,
        { messages: [{ role: "user", content: "Hello", timestamp: Date.now() }] },
        { fetch: fetchImpl, transport: "sse" },
      )
      .result();
    expect(result.stopReason).toBe("stop");
    expect(refreshCalls).toBe(1);
    expect(modelCalls).toBe(2);
    expect(events).toHaveLength(1);
    expect(events[0]?.provider).toBe("chatgpt-legacy");
    expect(events[0]?.status).toBe(401);
    expect(JSON.stringify(events)).not.toContain(TEST_REFRESH);
    expect(JSON.stringify(events)).not.toContain("next_refresh");
  });

  it("does not refresh or expire on a Cloudflare-mitigated HTML 403 from ChatGPT", async () => {
    const accessToken = jwtFor("acct_1");
    const secret: ChatGptSecret = {
      accessToken,
      refreshToken: TEST_REFRESH,
      expiresAt: NOW + 3_600_000,
      accountId: "acct_1",
    };
    const ciphertext = await encryptChatGptSecret(secret, MASTER);
    const connection = record(
      "chatgpt_legacy",
      { modelId: "gpt-6.2-sol", accountId: "acct_1", expiresAt: secret.expiresAt },
      { hasSecret: true, status: "connected" },
    );
    const checked = await checkConnection(
      connection,
      { CONNECTOR_MASTER_KEY: MASTER },
      ciphertext,
      { now: NOW },
    );
    expect(checked.ok).toBe(true);
    if (!checked.ok) return;
    const memory = memoryConnectionStore(connection, ciphertext);
    const events: Array<Record<string, unknown>> = [];
    let refreshCalls = 0;
    const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const request = new Request(input, init);
      if (request.url === "https://auth.openai.com/oauth/token") {
        refreshCalls += 1;
        return new Response("<html>challenge</html>", {
          status: 403,
          headers: { "content-type": "text/html; charset=utf-8", "cf-mitigated": "challenge" },
        });
      }
      return new Response("<html>Just a moment...</html>", {
        status: 403,
        headers: {
          "content-type": "text/html; charset=utf-8",
          "cf-mitigated": "challenge",
          "cf-ray": "a6f0fcf1f84b8329-KIX",
        },
      });
    }) as typeof fetch;
    const runtime = createModelRuntime(
      checked.connection,
      { CONNECTOR_MASTER_KEY: MASTER },
      {
        store: memory.store,
        onProviderError: (event) => events.push(event as unknown as Record<string, unknown>),
      },
    );
    const model = runtime.models.getModel("chatgpt-legacy", "gpt-6.2-sol")!;
    const result = await runtime.models
      .streamSimple(
        model,
        { messages: [{ role: "user", content: "Hello", timestamp: Date.now() }] },
        { fetch: fetchImpl, transport: "sse" },
      )
      .result();
    expect(result.stopReason).toBe("error");
    expect(refreshCalls).toBe(0);
    expect(memory.expiredCalls).toHaveLength(0);
    expect(memory.getRecord().status).toBe("connected");
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      status: 403,
      code: null,
      requestId: "a6f0fcf1f84b8329-KIX",
      contentType: "html",
      cfMitigated: "challenge",
    });
    expect(providerFailureText("", events[0] as never)).toBe(
      "ChatGPT blocked this request temporarily. Try again.",
    );
  });

  it("does not mark connection expired when auth refresh returns HTML/challenge or opaque 403", async () => {
    const cases: Array<{ name: string; response: () => Response; contentType: string; cfMitigated: string | null }> = [
      {
        name: "cf-mitigated HTML 403",
        response: () =>
          new Response("<html>blocked secret</html>", {
            status: 403,
            headers: {
              "content-type": "text/html",
              "cf-mitigated": "challenge",
              "cf-ray": "auth_cf_403-KIX",
            },
          }),
        contentType: "html",
        cfMitigated: "challenge",
      },
      {
        name: "opaque JSON 403 without OAuth code",
        response: () =>
          Response.json(
            { detail: "forbidden region secret" },
            { status: 403, headers: { "x-request-id": "auth_opaque_403" } },
          ),
        contentType: "json",
        cfMitigated: null,
      },
    ];
    for (const testCase of cases) {
      const accessToken = jwtFor("acct_1");
      const secret: ChatGptSecret = {
        accessToken,
        refreshToken: TEST_REFRESH,
        expiresAt: NOW + 3_600_000,
        accountId: "acct_1",
      };
      const ciphertext = await encryptChatGptSecret(secret, MASTER);
      const connection = record(
        "chatgpt_legacy",
        { modelId: "gpt-6.2-sol", accountId: "acct_1", expiresAt: secret.expiresAt },
        { hasSecret: true, status: "connected" },
      );
      const checked = await checkConnection(
        connection,
        { CONNECTOR_MASTER_KEY: MASTER },
        ciphertext,
        { now: NOW },
      );
      expect(checked.ok, testCase.name).toBe(true);
      if (!checked.ok) return;
      const memory = memoryConnectionStore(connection, ciphertext);
      const events: Array<Record<string, unknown>> = [];
      const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
        const request = new Request(input, init);
        if (request.url === "https://auth.openai.com/oauth/token") return testCase.response();
        return Response.json(
          { detail: "forbidden" },
          { status: 403, headers: { "cf-ray": "chat_403-KIX" } },
        );
      }) as typeof fetch;
      const runtime = createModelRuntime(
        checked.connection,
        { CONNECTOR_MASTER_KEY: MASTER },
        {
          store: memory.store,
          onProviderError: (event) => events.push(event as unknown as Record<string, unknown>),
        },
      );
      const model = runtime.models.getModel("chatgpt-legacy", "gpt-6.2-sol")!;
      const result = await runtime.models
        .streamSimple(
          model,
          { messages: [{ role: "user", content: "Hello", timestamp: Date.now() }] },
          { fetch: fetchImpl, transport: "sse" },
        )
        .result();
      expect(result.stopReason, testCase.name).toBe("error");
      expect(memory.expiredCalls, testCase.name).toHaveLength(0);
      expect(memory.getRecord().status, testCase.name).toBe("connected");
      expect(events, testCase.name).toHaveLength(2);
      expect(events[1], testCase.name).toMatchObject({
        reason: "refresh_failed",
        status: 403,
        code: null,
        contentType: testCase.contentType,
        cfMitigated: testCase.cfMitigated,
      });
      expect(events[1]?.requestId, testCase.name).not.toBe("chat_403-KIX");
      expect(JSON.stringify(events), testCase.name).not.toContain("secret");
    }
  });

  it("logs real auth status, code, and request id when refresh fails with RFC 6749 invalid_grant", async () => {
    const accessToken = jwtFor("acct_1");
    const secret: ChatGptSecret = {
      accessToken,
      refreshToken: TEST_REFRESH,
      expiresAt: NOW + 3_600_000,
      accountId: "acct_1",
    };
    const ciphertext = await encryptChatGptSecret(secret, MASTER);
    const connection = record(
      "chatgpt_legacy",
      { modelId: "gpt-6.2-sol", accountId: "acct_1", expiresAt: secret.expiresAt },
      { hasSecret: true, status: "connected" },
    );
    const checked = await checkConnection(
      connection,
      { CONNECTOR_MASTER_KEY: MASTER },
      ciphertext,
      { now: NOW },
    );
    expect(checked.ok).toBe(true);
    if (!checked.ok) return;
    const memory = memoryConnectionStore(connection, ciphertext);
    const events: Array<Record<string, unknown>> = [];
    const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const request = new Request(input, init);
      if (request.url === "https://auth.openai.com/oauth/token") {
        return Response.json(
          { error: "invalid_grant", error_description: "refresh_secret_desc" },
          { status: 400, headers: { "x-request-id": "req_auth_400" } },
        );
      }
      return Response.json(
        { detail: "forbidden" },
        { status: 403, headers: { "cf-ray": "req_chat_403-KIX" } },
      );
    }) as typeof fetch;
    const runtime = createModelRuntime(
      checked.connection,
      { CONNECTOR_MASTER_KEY: MASTER },
      {
        store: memory.store,
        onProviderError: (event) => events.push(event as unknown as Record<string, unknown>),
      },
    );
    const model = runtime.models.getModel("chatgpt-legacy", "gpt-6.2-sol")!;
    const result = await runtime.models
      .streamSimple(
        model,
        { messages: [{ role: "user", content: "Hello", timestamp: Date.now() }] },
        { fetch: fetchImpl, transport: "sse" },
      )
      .result();
    expect(result.stopReason).toBe("error");
    expect(memory.expiredCalls).toHaveLength(1);
    expect(memory.getRecord().status).toBe("expired");
    expect(events).toHaveLength(2);
    expect(events[0]).toMatchObject({
      reason: "auth",
      status: 403,
      requestId: "req_chat_403-KIX",
      contentType: "json",
      cfMitigated: null,
    });
    expect(events[1]).toMatchObject({
      reason: "refresh_expired",
      status: 400,
      code: "invalid_grant",
      requestId: "req_auth_400",
      contentType: "json",
      cfMitigated: null,
    });
    expect(JSON.stringify(events)).not.toContain("refresh_secret_desc");
  });

  it("adopts a concurrently rotated secret after refresh_token_reused instead of failing expired", async () => {
    const oldAccessToken = jwtFor("acct_1");
    const newAccessToken = jwtFor("acct_2");
    const secret: ChatGptSecret = {
      accessToken: oldAccessToken,
      refreshToken: TEST_REFRESH,
      expiresAt: NOW + 3_600_000,
      accountId: "acct_1",
    };
    const ciphertext = await encryptChatGptSecret(secret, MASTER);
    const rotatedCiphertext = await encryptChatGptSecret(
      {
        accessToken: newAccessToken,
        refreshToken: "rotated_refresh_winner",
        expiresAt: NOW + 7_200_000,
        accountId: "acct_2",
      },
      MASTER,
    );
    const connection = record(
      "chatgpt_legacy",
      { modelId: "gpt-6.2-sol", accountId: "acct_1", expiresAt: secret.expiresAt },
      { hasSecret: true, status: "connected" },
    );
    const checked = await checkConnection(
      connection,
      { CONNECTOR_MASTER_KEY: MASTER },
      ciphertext,
      { now: NOW },
    );
    expect(checked.ok).toBe(true);
    if (!checked.ok) return;
    const memory = memoryConnectionStore(connection, ciphertext);
    const authHeaders: string[] = [];
    const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const request = new Request(input, init);
      if (request.url === "https://auth.openai.com/oauth/token") {
        // Another DO finished rotating while our refresh was in flight.
        await memory.store.refreshModelConnectionSecretIfCurrent({
          id: "chatgpt_legacy",
          kind: "chatgpt_legacy",
          expectedSecret: ciphertext,
          encryptedSecret: rotatedCiphertext,
          accountId: "acct_2",
          expiresAt: NOW + 7_200_000,
        });
        return Response.json({ error: "refresh_token_reused" }, { status: 400 });
      }
      authHeaders.push(request.headers.get("authorization") ?? "");
      if (authHeaders.length === 1) {
        return Response.json({ error: { code: "unauthorized" } }, { status: 401 });
      }
      return sseSuccessResponse("OK");
    }) as typeof fetch;
    const runtime = createModelRuntime(
      checked.connection,
      { CONNECTOR_MASTER_KEY: MASTER },
      { store: memory.store },
    );
    const model = runtime.models.getModel("chatgpt-legacy", "gpt-6.2-sol")!;
    const result = await runtime.models
      .streamSimple(
        model,
        { messages: [{ role: "user", content: "Hello", timestamp: Date.now() }] },
        { fetch: fetchImpl, transport: "sse" },
      )
      .result();
    expect(result.stopReason).toBe("stop");
    expect(authHeaders).toEqual([`Bearer ${oldAccessToken}`, `Bearer ${newAccessToken}`]);
    expect(memory.getRecord().status).toBe("connected");
  });

  it("recovers to connected in HubDO when loser expires before winner saves a rotated secret", async () => {
    const hub = hubStub("hub-chatgpt-expiry-before-save");
    const oldAccessToken = jwtFor("acct_1");
    const newAccessToken = jwtFor("acct_2");
    const newRefreshToken = "rotated_refresh_after_expiry";
    const initialSecret: ChatGptSecret = {
      accessToken: oldAccessToken,
      refreshToken: TEST_REFRESH,
      expiresAt: NOW + 3_600_000,
      accountId: "acct_1",
    };
    const initialCiphertext = await encryptChatGptSecret(initialSecret, MASTER);
    await hub.upsertModelConnection({
      id: "chatgpt_legacy",
      kind: "chatgpt_legacy",
      label: "ChatGPT (Codex)",
      configJson: JSON.stringify({
        modelId: "gpt-6.2-sol",
        accountId: "acct_1",
        expiresAt: initialSecret.expiresAt,
      }),
      encryptedSecret: initialCiphertext,
      status: "connected",
    });
    const storedRecord = await hub.getModelConnection("chatgpt_legacy");
    expect(storedRecord).not.toBeNull();
    const checked = await checkConnection(
      storedRecord,
      { CONNECTOR_MASTER_KEY: MASTER },
      initialCiphertext,
      { now: NOW },
    );
    expect(checked.ok).toBe(true);
    if (!checked.ok) return;

    let releaseWinnerSave!: () => void;
    const winnerSaveGate = new Promise<void>((resolve) => {
      releaseWinnerSave = resolve;
    });
    let markLoserExpiredDone!: () => void;
    const loserExpiredDone = new Promise<void>((resolve) => {
      markLoserExpiredDone = resolve;
    });
    const loserOutcome: { record: ModelConnectionRecord | null } = { record: null };
    const winnerOutcome: { record: ModelConnectionRecord | null } = { record: null };

    const winnerStore: ChatGptConnectionStore = {
      getModelConnection: (id) => hub.getModelConnection(id),
      getModelConnectionSecret: (id) => hub.getModelConnectionSecret(id),
      markModelConnectionExpiredIfSecretCurrent: (input) =>
        hub.markModelConnectionExpiredIfSecretCurrent(input),
      refreshModelConnectionSecretIfCurrent: async (input) => {
        await winnerSaveGate;
        winnerOutcome.record = await hub.refreshModelConnectionSecretIfCurrent(input);
        return winnerOutcome.record;
      },
    };
    const loserStore: ChatGptConnectionStore = {
      getModelConnection: (id) => hub.getModelConnection(id),
      getModelConnectionSecret: (id) => hub.getModelConnectionSecret(id),
      refreshModelConnectionSecretIfCurrent: (input) =>
        hub.refreshModelConnectionSecretIfCurrent(input),
      markModelConnectionExpiredIfSecretCurrent: async (input) => {
        loserOutcome.record = await hub.markModelConnectionExpiredIfSecretCurrent(input);
        markLoserExpiredDone();
        return loserOutcome.record;
      },
    };

    const winnerRuntime = createModelRuntime(
      checked.connection,
      { CONNECTOR_MASTER_KEY: MASTER },
      { store: winnerStore },
    );
    const loserRuntime = createModelRuntime(
      checked.connection,
      { CONNECTOR_MASTER_KEY: MASTER },
      { store: loserStore },
    );
    const model = winnerRuntime.models.getModel("chatgpt-legacy", "gpt-6.2-sol")!;

    let winnerHits = 0;
    const winnerFetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const request = new Request(input, init);
      if (request.url === "https://auth.openai.com/oauth/token") {
        return Response.json({
          access_token: newAccessToken,
          refresh_token: newRefreshToken,
          id_token: jwtFor("acct_2"),
          expires_in: 3600,
        });
      }
      winnerHits += 1;
      if (winnerHits === 1) {
        return Response.json({ error: { code: "unauthorized" } }, { status: 401 });
      }
      return sseSuccessResponse("OK");
    }) as typeof fetch;

    const loserFetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const request = new Request(input, init);
      if (request.url === "https://auth.openai.com/oauth/token") {
        return Response.json({ error: "refresh_token_reused" }, { status: 400 });
      }
      return Response.json({ error: { code: "unauthorized" } }, { status: 401 });
    }) as typeof fetch;

    const winnerPromise = winnerRuntime.models
      .streamSimple(
        model,
        { messages: [{ role: "user", content: "Hello", timestamp: Date.now() }] },
        { fetch: winnerFetch, transport: "sse" },
      )
      .result();
    const loserPromise = loserRuntime.models
      .streamSimple(
        model,
        { messages: [{ role: "user", content: "Hello", timestamp: Date.now() }] },
        { fetch: loserFetch, transport: "sse" },
      )
      .result();

    await loserExpiredDone;
    expect(loserOutcome.record?.status).toBe("expired");
    expect((await hub.getModelConnection("chatgpt_legacy"))?.status).toBe("expired");

    releaseWinnerSave();
    const [winnerResult, loserResult] = await Promise.all([winnerPromise, loserPromise]);
    expect(winnerResult.stopReason).toBe("stop");
    expect(loserResult.stopReason).toBe("error");
    expect(winnerOutcome.record?.status).toBe("connected");

    const finalRecord = await hub.getModelConnection("chatgpt_legacy");
    expect(finalRecord?.status).toBe("connected");
    const finalCipher = await hub.getModelConnectionSecret("chatgpt_legacy");
    expect(finalCipher).not.toBeNull();
    const finalSecret = JSON.parse(await decryptSecret(finalCipher!, MASTER)) as ChatGptSecret;
    expect(finalSecret.accessToken).toBe(newAccessToken);
    expect(finalSecret.refreshToken).toBe(newRefreshToken);
    expect(finalSecret.accountId).toBe("acct_2");
  });

  it("maps a failed ChatGPT refresh to expiry copy rather than stale model auth", async () => {
    const oldAccessToken = jwtFor("acct_1");
    const secret: ChatGptSecret = {
      accessToken: oldAccessToken,
      refreshToken: TEST_REFRESH,
      expiresAt: NOW + 3_600_000,
      accountId: "acct_1",
    };
    const ciphertext = await encryptChatGptSecret(secret, MASTER);
    const connection = record(
      "chatgpt_legacy",
      { modelId: "gpt-6.2-sol", accountId: "acct_1", expiresAt: secret.expiresAt },
      { hasSecret: true, status: "connected" },
    );
    const checked = await checkConnection(
      connection,
      { CONNECTOR_MASTER_KEY: MASTER },
      ciphertext,
      { now: NOW },
    );
    expect(checked.ok).toBe(true);
    if (!checked.ok) return;
    const events: Array<Record<string, unknown>> = [];
    const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const request = new Request(input, init);
      if (request.url === "https://auth.openai.com/oauth/token") {
        return Response.json(
          { error: { message: "refresh_secret_marker", code: "invalid_grant" } },
          { status: 403 },
        );
      }
      return Response.json(
        { error: { message: "model_auth_marker", code: "unauthorized" } },
        { status: 401 },
      );
    }) as typeof fetch;
    const runtime = createModelRuntime(
      checked.connection,
      { CONNECTOR_MASTER_KEY: MASTER },
      { onProviderError: (event) => events.push(event as unknown as Record<string, unknown>) },
    );
    const model = runtime.models.getModel("chatgpt-legacy", "gpt-6.2-sol")!;
    const result = await runtime.models
      .streamSimple(
        model,
        { messages: [{ role: "user", content: "Hello", timestamp: Date.now() }] },
        { fetch: fetchImpl, transport: "sse" },
      )
      .result();
    expect(result.stopReason).toBe("error");
    const last = events.at(-1);
    expect(last?.reason).toBe("refresh_expired");
    expect(JSON.stringify(events)).not.toContain("refresh_secret_marker");
    expect(JSON.stringify(events)).not.toContain("model_auth_marker");
    expect(providerFailureText("", last as never)).toContain("ChatGPT connection expired");
  });

  it("refuses redirects when refreshing the ChatGPT token", async () => {
    const secret: ChatGptSecret = {
      accessToken: TEST_ACCESS,
      refreshToken: TEST_REFRESH,
    };
    let sawManualRedirect = false;
    await expect(
      refreshChatGptSecret(secret, (async (_input: RequestInfo | URL, init?: RequestInit) => {
        sawManualRedirect = init?.redirect === "manual";
        return new Response(null, {
          status: 307,
          headers: { location: "https://evil.example.test/steal" },
        });
      }) as typeof fetch),
    ).rejects.toThrow(/307/);
    expect(sawManualRedirect).toBe(true);
  });

  it("persists expired on a rejected pre-turn refresh but not on transient failures", async () => {
    const expiredAt = NOW - 60_000;
    const secret: ChatGptSecret = {
      accessToken: TEST_ACCESS,
      refreshToken: TEST_REFRESH,
      expiresAt: expiredAt,
      accountId: "acct_1",
    };
    const ciphertext = await encryptChatGptSecret(secret, MASTER);
    const connection = record(
      "chatgpt_legacy",
      { modelId: "gpt-6.2-sol", accountId: "acct_1", expiresAt: expiredAt },
      { hasSecret: true, status: "connected" },
    );
    const memory = memoryConnectionStore(connection, ciphertext);
    const rejected = await checkConnection(
      connection,
      { CONNECTOR_MASTER_KEY: MASTER },
      ciphertext,
      {
        now: NOW,
        store: memory.store,
        fetchImpl: (async () =>
          new Response(JSON.stringify({ error: { code: "invalid_grant" } }), {
            status: 401,
            headers: { "content-type": "application/json" },
          })) as typeof fetch,
      },
    );
    expect(rejected.ok).toBe(false);
    if (!rejected.ok) expect(rejected.blocked.reason).toBe("chatgpt_expired");
    expect(memory.expiredCalls).toHaveLength(1);
    expect(memory.expiredCalls[0]).toMatchObject({
      id: "chatgpt_legacy",
      kind: "chatgpt_legacy",
      expectedSecret: ciphertext,
    });
    expect(memory.getRecord().status).toBe("expired");

    const transientMemory = memoryConnectionStore(connection, ciphertext);
    const transient = await checkConnection(
      connection,
      { CONNECTOR_MASTER_KEY: MASTER },
      ciphertext,
      {
        now: NOW,
        store: transientMemory.store,
        fetchImpl: (async () => new Response("upstream down", { status: 503 })) as typeof fetch,
      },
    );
    expect(transient.ok).toBe(false);
    expect(transientMemory.expiredCalls).toHaveLength(0);
    expect(transientMemory.getRecord().status).toBe("connected");
  });

  for (const authStatus of [401, 403]) {
    it(`refreshes and retries a streaming request after HTTP ${authStatus} before output`, async () => {
      const oldAccessToken = jwtFor("acct_1");
      const newAccessToken = ["new", "stream", "access"].join("-");
      const newRefreshToken = ["new", "stream", "refresh"].join("-");
      const secret: ChatGptSecret = {
        accessToken: oldAccessToken,
        refreshToken: TEST_REFRESH,
        expiresAt: NOW + 3_600_000,
        accountId: "acct_1",
      };
      const ciphertext = await encryptChatGptSecret(secret, MASTER);
      const connection = record(
        "chatgpt_legacy",
        { modelId: "gpt-6.2-sol", accountId: "acct_1", expiresAt: secret.expiresAt },
        { hasSecret: true, status: "connected" },
      );
      const checked = await checkConnection(
        connection,
        { CONNECTOR_MASTER_KEY: MASTER },
        ciphertext,
        { now: NOW },
      );
      expect(checked.ok).toBe(true);
      if (!checked.ok) return;
      expect(checked.connection.secretCiphertext).toBe(ciphertext);
      const memory = memoryConnectionStore(connection, ciphertext);
      let refreshCalls = 0;
      const refreshFetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
        refreshCalls += 1;
        const request = new Request(input, init);
        expect(request.url).toBe("https://auth.openai.com/oauth/token");
        expect(request.headers.get("user-agent")).toBe(USER_AGENT);
        expect(request.headers.get("originator")).toBe("codex_cli_rs");
        const body = (await request.json()) as Record<string, unknown>;
        expect(body).toMatchObject({
          grant_type: "refresh_token",
          refresh_token: TEST_REFRESH,
          refresh_reason: "unauthorized_recovery",
        });
        return new Response(
          JSON.stringify({
            access_token: newAccessToken,
            refresh_token: newRefreshToken,
            id_token: jwtFor("acct_2"),
            expires_in: 3600,
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }) as typeof fetch;
      const runtime = createModelRuntime(
        checked.connection,
        { CONNECTOR_MASTER_KEY: MASTER },
        { store: memory.store, fetchImpl: refreshFetch },
      );
      const model = runtime.models.getModel("chatgpt-legacy", "gpt-6.2-sol")!;
      const requests: Headers[] = [];
      const streamFetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
        const request = new Request(input, init);
        requests.push(request.headers);
        if (requests.length === 1) {
          return new Response(JSON.stringify({ error: { message: "unauthorized" } }), {
            status: authStatus,
            headers: { "content-type": "application/json" },
          });
        }
        return sseSuccessResponse("OK");
      }) as typeof fetch;
      const stream = runtime.models.streamSimple(
        model,
        { messages: [{ role: "user", content: "Hello", timestamp: Date.now() }] },
        { fetch: streamFetch, transport: "sse" },
      );
      const result = await stream.result();
      expect(result.stopReason).toBe("stop");
      const text = result.content
        .filter((block): block is { type: "text"; text: string } => block.type === "text")
        .map((block) => block.text)
        .join("");
      expect(text).toBe("OK");
      expect(refreshCalls).toBe(1);
      expect(requests).toHaveLength(2);
      expect(requests[0]!.get("authorization")).toBe(`Bearer ${oldAccessToken}`);
      expect(requests[0]!.get("chatgpt-account-id")).toBe("acct_1");
      expect(requests[0]!.get("version")).toBe("0.178.0");
      expect(requests[0]!.get("originator")).toBe("codex_cli_rs");
      expect(requests[0]!.get("user-agent")).toBe(USER_AGENT);
      expect(requests[0]!.get("openai-beta")).toBe("responses=experimental");
      expect(requests[1]!.get("authorization")).toBe(`Bearer ${newAccessToken}`);
      expect(requests[1]!.get("chatgpt-account-id")).toBe("acct_2");
      expect(requests[1]!.get("version")).toBe("0.178.0");
      expect(requests[1]!.get("originator")).toBe("codex_cli_rs");
      expect(requests[1]!.get("user-agent")).toBe(USER_AGENT);
      expect(requests[1]!.get("openai-beta")).toBe("responses=experimental");

      const stored = JSON.parse(
        await decryptSecret(memory.getCiphertext(), MASTER),
      ) as ChatGptSecret;
      expect(stored.accessToken).toBe(newAccessToken);
      expect(stored.refreshToken).toBe(newRefreshToken);
      expect(stored.accountId).toBe("acct_2");
    });
  }

  it("sends Codex headers on WebSocket attempts and refreshes on SSE fallback after 401", async () => {
    const oldAccessToken = jwtFor("acct_1");
    const newAccessToken = ["ws", "retry", "access"].join("-");
    const secret: ChatGptSecret = {
      accessToken: oldAccessToken,
      refreshToken: TEST_REFRESH,
      expiresAt: NOW + 3_600_000,
      accountId: "acct_1",
    };
    const ciphertext = await encryptChatGptSecret(secret, MASTER);
    const connection = record(
      "chatgpt_legacy",
      { modelId: "gpt-6.2-sol", accountId: "acct_1", expiresAt: secret.expiresAt },
      { hasSecret: true, status: "connected" },
    );
    const checked = await checkConnection(
      connection,
      { CONNECTOR_MASTER_KEY: MASTER },
      ciphertext,
      { now: NOW },
    );
    expect(checked.ok).toBe(true);
    if (!checked.ok) return;
    const memory = memoryConnectionStore(connection, ciphertext);
    const originalWebSocket = (globalThis as { WebSocket?: unknown }).WebSocket;
    const wsCalls: Array<{ url: string; headers: Record<string, string> }> = [];
    class FakeWebSocket {
      readyState = 0;
      #listeners = new Map<string, Set<(event: unknown) => void>>();
      constructor(url: string, options?: { headers?: Record<string, string> }) {
        wsCalls.push({ url, headers: options?.headers ?? {} });
        queueMicrotask(() => {
          this.readyState = 3;
          for (const listener of this.#listeners.get("error") ?? []) {
            listener({ message: "WebSocket 401" });
          }
        });
      }
      addEventListener(type: string, listener: (event: unknown) => void): void {
        const set = this.#listeners.get(type) ?? new Set();
        set.add(listener);
        this.#listeners.set(type, set);
      }
      removeEventListener(type: string, listener: (event: unknown) => void): void {
        this.#listeners.get(type)?.delete(listener);
      }
      close(): void {
        this.readyState = 3;
      }
    }
    (globalThis as { WebSocket?: unknown }).WebSocket = FakeWebSocket as unknown;
    try {
      const runtime = createModelRuntime(
        checked.connection,
        { CONNECTOR_MASTER_KEY: MASTER },
        {
          store: memory.store,
          fetchImpl: (async (input: RequestInfo | URL, init?: RequestInit) => {
            const request = new Request(input, init);
            expect(request.url).toBe("https://auth.openai.com/oauth/token");
            const body = (await request.json()) as Record<string, unknown>;
            expect(body.refresh_reason).toBe("unauthorized_recovery");
            return new Response(
              JSON.stringify({
                access_token: newAccessToken,
                refresh_token: ["ws", "retry", "refresh"].join("-"),
                expires_in: 3600,
              }),
              { status: 200, headers: { "content-type": "application/json" } },
            );
          }) as typeof fetch,
        },
      );
      const model = runtime.models.getModel("chatgpt-legacy", "gpt-6.2-sol")!;
      const sseAuth: string[] = [];
      const streamFetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
        const request = new Request(input, init);
        sseAuth.push(request.headers.get("authorization") ?? "");
        if (sseAuth.length === 1) {
          return new Response("unauthorized", { status: 401 });
        }
        return sseSuccessResponse("OK");
      }) as typeof fetch;
      const stream = runtime.models.streamSimple(
        model,
        { messages: [{ role: "user", content: "Hello", timestamp: Date.now() }] },
        { fetch: streamFetch, transport: "websocket" },
      );
      const result = await stream.result();
      expect(result.stopReason).toBe("stop");
      expect(wsCalls).toHaveLength(1);
      expect(wsCalls[0]!.url).toBe("wss://chatgpt.com/backend-api/codex/responses");
      const wsHeaders = new Headers(wsCalls[0]!.headers);
      expect(wsHeaders.get("authorization")).toBe(`Bearer ${oldAccessToken}`);
      expect(wsHeaders.get("chatgpt-account-id")).toBe("acct_1");
      expect(wsHeaders.get("version")).toBe("0.178.0");
      expect(wsHeaders.get("originator")).toBe("codex_cli_rs");
      expect(wsHeaders.get("user-agent")).toBe(USER_AGENT);
      expect(sseAuth).toEqual([`Bearer ${oldAccessToken}`, `Bearer ${newAccessToken}`]);
      const stored = JSON.parse(
        await decryptSecret(memory.getCiphertext(), MASTER),
      ) as ChatGptSecret;
      expect(stored.accessToken).toBe(newAccessToken);
    } finally {
      (globalThis as { WebSocket?: unknown }).WebSocket = originalWebSocket;
    }
  });

  it("returns a structured blocked reason for every missing or failed state", async () => {
    const gatewayMissing = await checkConnection(record("ai_gateway", {}), { AI: fakeAi }, null);
    expect(gatewayMissing.ok ? null : gatewayMissing.blocked.reason).toBe("gateway_missing");

    const gatewayUnreachable = await checkConnection(
      record("ai_gateway", { gatewayId: "g", modelId: "m" }, { status: "unreachable" }),
      { AI: fakeAi },
      null,
    );
    expect(gatewayUnreachable.ok ? null : gatewayUnreachable.blocked.reason).toBe("gateway_unreachable");

    const gatewayRejected = await checkConnection(
      record("ai_gateway", { gatewayId: "g", modelId: "m" }, { status: "key_rejected" }),
      { AI: fakeAi },
      null,
    );
    expect(gatewayRejected.ok ? null : gatewayRejected.blocked.reason).toBe("gateway_rejected");

    const noConnection = await checkConnection(null, {}, null);
    expect(noConnection.ok ? null : noConnection.blocked.reason).toBe("no_connection");

    const chatgptMissing = await checkConnection(
      record("chatgpt_legacy", { modelId: "gpt-5.6-luna" }),
      { CONNECTOR_MASTER_KEY: MASTER },
      null,
    );
    expect(chatgptMissing.ok ? null : chatgptMissing.blocked.reason).toBe("chatgpt_missing");

    const chatgptExpired = await checkConnection(
      record("chatgpt_legacy", {}, { status: "expired", hasSecret: true }),
      { CONNECTOR_MASTER_KEY: MASTER },
      await encryptChatGptSecret({ accessToken: "a" }, MASTER),
    );
    expect(chatgptExpired.ok ? null : chatgptExpired.blocked.reason).toBe("chatgpt_expired");

    const customMissingSettings = await checkConnection(
      record("custom_openai", {}),
      { CUSTOM_API_KEY: "key" },
      null,
    );
    expect(customMissingSettings.ok ? null : customMissingSettings.blocked.reason).toBe(
      "custom_missing_settings",
    );

    const customMissingKey = await checkConnection(record("custom_openai", {
      baseUrl: "https://llm.example.com/v1",
      modelId: "m",
    }), {}, null);
    expect(customMissingKey.ok ? null : customMissingKey.blocked.reason).toBe("custom_missing_key");

    const customUnreachable = await checkConnection(
      record("custom_openai", { baseUrl: "https://llm.example.com/v1", modelId: "m" }, { status: "unreachable" }),
      { CUSTOM_API_KEY: "key" },
      null,
    );
    expect(customUnreachable.ok ? null : customUnreachable.blocked.reason).toBe("endpoint_unreachable");

    const customRejected = await checkConnection(
      record("custom_openai", { baseUrl: "https://llm.example.com/v1", modelId: "m" }, { status: "key_rejected" }),
      { CUSTOM_API_KEY: "key" },
      null,
    );
    expect(customRejected.ok ? null : customRejected.blocked.reason).toBe("key_rejected");

    const probeUnreachable = await checkConnection(
      record("custom_openai", { baseUrl: "https://llm.example.com/v1", modelId: "m" }),
      { CUSTOM_API_KEY: "key" },
      null,
      { probe: async () => "unreachable" },
    );
    expect(probeUnreachable.ok ? null : probeUnreachable.blocked.reason).toBe("endpoint_unreachable");

    const probeRejected = await checkConnection(
      record("custom_openai", { baseUrl: "https://llm.example.com/v1", modelId: "m" }),
      { CUSTOM_API_KEY: "key" },
      null,
      { probe: async () => "rejected" },
    );
    expect(probeRejected.ok ? null : probeRejected.blocked.reason).toBe("key_rejected");
  });

  it("never falls back to another connection", async () => {
    const result = await checkConnection(
      record("ai_gateway", {}),
      { CUSTOM_API_KEY: "key" },
      null,
    );
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.blocked.reason).toBe("gateway_missing");
  });

  it("builds the default prompt with the date and shared machine capabilities", () => {
    const prompt = buildSystemPrompt({
      now: new Date("2026-12-18T10:00:00Z"),
      machines: [
        {
          id: "m1",
          name: "mbp",
          state: "active",
          pairingId: null,
          pubkey: "p",
          platform: "macos",
          bots: null,
          toolsHash: "h",
          lastSeen: NOW,
          paused: false,
          nodeVersion: null,
          createdAt: NOW,
          updatedAt: NOW,
          lastUsedAt: NOW,
          capabilities: {
            screen: true,
            fsRead: true,
            fsWrite: false,
            run: true,
            agentCodex: false,
            agentClaude: false,
            agentAntigravity: false,
            agentOpencode: false,
            agentPi: false,
          },
        },
      ],
      pinnedMachineId: "m1",
    });
    expect(prompt).toContain("Current date: 2026-12-18 (UTC).");
    const shanghai = buildSystemPrompt({
      now: new Date("2026-12-18T20:00:00Z"),
      timeZone: "Asia/Shanghai",
      machines: [],
    });
    expect(shanghai).toContain("Current date: 2026-12-19 (Asia/Shanghai).");
    expect(shanghai).toContain("Available machines: none.");
    expect(prompt).toContain("helpful personal assistant");
    expect(prompt).toContain("mbp (macOS; screen · file read · commands · pinned)");
    const example = parseReplyText(prompt);
    expect(example.valid).toBe(true);
    expect(example.spec).toBeDefined();
    expect(validateReplyPayload(example.spec).ok).toBe(true);
    expect(prompt).toContain("ConnectorSecret");
    expect(prompt).toContain(
      "NEVER ask the owner to paste a token, API key, password, or secret into the chat composer",
    );
    expect(prompt).toContain('{"type":"ConnectorSecret","props":{"provider":"github"}}');
    expect(prompt).toContain("children array must list every top-level element id");
    expect(prompt).toContain("must be listed exactly once in a parent's children array");
    expect(prompt).toContain("Interactive cards are ON in this chat");
    expect(prompt).toContain("Never say the renderer might be off");
    expect(prompt).toContain("whose opening line is exactly ```spec");
    // Signatures are generated from the validator's own schemas.
    for (const name of REPLY_COMPONENT_NAMES) {
      if (name === "ConnectorSecret") continue;
      const core = REPLY_COMPONENT_INFO[name].tier === "core";
      expect(prompt.includes(componentSignature(name)), name).toBe(core);
      expect(prompt).toContain(name);
    }
    expect(prompt).toContain("call the ui_help tool for their props first: Section, Tabs");
    expect(prompt).toContain("never use ``` or ```json");
    expect(prompt).toContain("it may name any component");
    expect(prompt).toContain("Only Card, Stack, Grid, Section have child ids");
    expect(prompt).toContain("never use replace, remove, move, copy, test or unknown ops");
    expect(prompt).toContain("Never use reserved authority labels:");
    for (const label of RESERVED_AUTHORITY_LABELS) {
      expect(prompt).toContain(label);
    }
    expect(RESERVED_AUTHORITY_LABELS.has("approval")).toBe(true);
    expect(RESERVED_AUTHORITY_LABELS.has("watch")).toBe(true);
    // UI first: the worked example answers in one sentence, then draws it.
    expect(example.text).toContain("Take the train");
    expect(example.spec?.elements.table?.type).toBe("Table");
    // The static UI guide stays small (about four characters per token).
    const guide = prompt.slice(prompt.indexOf("Interactive cards are ON"));
    expect(guide.length).toBeLessThanOrEqual(6_000);
    expect(
      Object.values(example.spec?.elements ?? {}).filter(
        (element) => (element.props as { variant?: string }).variant === "primary",
      ),
    ).toHaveLength(1);
    expect(prompt).toContain("UI first: when an answer has structure");
    expect(prompt).toContain("short opinions stay plain text");
    expect(prompt).toContain("Up to 6 blocks");
    expect(prompt).toContain("Never imitate a component, approval or secret field");
    expect(prompt).not.toContain("at most one fenced spec block");
  });

  it("accepts an allowlisted ConnectorSecret reply and rejects tampered specs", () => {
    const valid = {
      root: "card",
      elements: {
        card: { type: "Card", props: { title: "GitHub" }, children: ["setup"] },
        setup: { type: "ConnectorSecret", props: { provider: "github" }, children: [] },
      },
    };
    expect(validateReplyPayload(valid).ok).toBe(true);
    const reply = [
      "Connect GitHub.",
      "```spec",
      '{"op":"add","path":"/root","value":"card"}',
      '{"op":"add","path":"/elements/card","value":{"type":"Card","props":{"title":"GitHub"},"children":["setup"]}}',
      '{"op":"add","path":"/elements/setup","value":{"type":"ConnectorSecret","props":{"provider":"github"},"children":[]}}',
      "```",
    ].join("\n");
    const parsed = parseReplyText(reply);
    expect(parsed.valid).toBe(true);
    expect(parsed.spec?.elements.setup?.props).toEqual({ provider: "github" });

    const tampered = [
      { root: "a", elements: { a: { type: "ConnectorSecret", props: { provider: "gitlab" }, children: [] } } },
      {
        root: "a",
        elements: {
          a: {
            type: "ConnectorSecret",
            props: { provider: "github", url: "https://evil.example/mcp" },
            children: [],
          },
        },
      },
      {
        root: "a",
        elements: {
          a: {
            type: "ConnectorSecret",
            props: { provider: "github" },
            children: [],
            on: { press: { action: REPLY_ACTION, params: { message: "go" } } },
          },
        },
      },
      {
        root: "a",
        elements: {
          a: { type: "ConnectorSecret", props: { provider: "github" }, children: [] },
        },
        state: { token: "" },
      },
    ];
    for (const payload of tampered) {
      expect(validateReplyPayload(payload).ok).toBe(false);
    }
  });

  it("keeps the reserved-button-label check", () => {
    const payload = {
      root: "card",
      elements: {
        card: { type: "Card", props: {}, children: ["stop"] },
        stop: {
          type: "ActionButton",
          props: { label: "Stop" },
          children: [],
          on: { press: { action: REPLY_ACTION, params: { message: "Stop" } } },
        },
      },
    };
    expect(validateReplyPayload(payload).ok).toBe(false);
  });
});
