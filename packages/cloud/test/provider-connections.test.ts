import { afterEach, describe, expect, it } from "vitest";
import { createExecutionContext, env, runInDurableObject } from "cloudflare:test";
import {
  API_OPENCODE_GO_BASE_URL,
  API_OPENROUTER_BASE_URL,
  API_RECOMMENDED_MODELS,
} from "@tinybots/protocol";
import { handleApi } from "../src/api/index";
import type { Env } from "../src/env";
import { HubStore } from "../src/hub/store";
import { initializeSchema, getSchemaVersion } from "../src/hub/schema";
import {
  modelSecretBinding,
  checkConnection,
  createModelRuntime,
  encryptProviderApiKey,
} from "../src/models/connections";
import { decryptSecret } from "../src/models/crypto";
import {
  clearProviderCatalogCacheForTests,
  getProviderModelCatalog,
  parseOpenCodeGoModels,
  parseOpenRouterModels,
  setProviderCatalogFetchForTests,
} from "../src/models/provider-catalog";
import { hubStub } from "./helpers";

const MASTER = ["test", "connector", "master", "key"].join("-");
const API_KEY = ["sk", "test", "provider", "key", "123"].join("-");

afterEach(() => {
  setProviderCatalogFetchForTests(undefined);
  clearProviderCatalogCacheForTests();
});

async function api(
  path: string,
  init: RequestInit = {},
  customEnv: Env = env as unknown as Env,
): Promise<Response> {
  const request = new Request(`https://tinybot.test${path}`, {
    ...init,
    headers: {
      "content-type": "application/json",
      ...(init.headers ?? {}),
    },
  });
  return handleApi(request, customEnv, createExecutionContext(), { deviceId: "dev_test" });
}

async function json<T>(response: Response): Promise<T> {
  return (await response.json()) as T;
}

function sseTextResponse(): Response {
  const encoder = new TextEncoder();
  const chunk = (delta: Record<string, unknown>, finish: string | null = null) =>
    `data: ${JSON.stringify({
      id: "chatcmpl-test",
      object: "chat.completion.chunk",
      created: Math.floor(Date.now() / 1000),
      model: "test-model",
      choices: [{ index: 0, delta, finish_reason: finish }],
    })}\n\n`;
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(encoder.encode(chunk({ role: "assistant" })));
      controller.enqueue(encoder.encode(chunk({ content: "Hi!" })));
      controller.enqueue(encoder.encode(chunk({}, "stop")));
      controller.enqueue(encoder.encode("data: [DONE]\n\n"));
      controller.close();
    },
  });
  return new Response(stream, {
    status: 200,
    headers: { "content-type": "text/event-stream" },
  });
}

const OPENCODE_LIVE_RESPONSE = {
  object: "list",
  data: [
    {
      id: "deepseek-v4.1-flash",
      object: "model",
      type: "chat",
      name: "DeepSeek V4.1 Flash 1214",
      description: "Recommended coding model",
      modalities: { input: ["text", "image/png"], output: ["text"] },
      capabilities: { tools: { supported: true }, reasoning: { supported: true } },
      limit: { context: 1000000, output: 384000 },
      cost: { text: { input: { price: 0.14 }, output: { price: 0.28 } } },
      go: { monthly_usage: 100 },
    },
    {
      id: "deepseek-v4-pro",
      object: "model",
      type: "chat",
      name: "DeepSeek V4 Pro",
      description: "Pro model",
      modalities: { input: ["text"], output: ["text"] },
      capabilities: { tools: { supported: true } },
      limit: { context: 1000000, output: 384000 },
      cost: { text: { input: { price: 0.55 }, output: { price: 2.19 } } },
      go: { monthly_usage: 250 },
    },
    {
      id: "iceman-contributor-free",
      object: "model",
      type: "chat",
      name: "Iceman Contributor Free",
      description: "Free community model",
      modalities: { input: ["text"], output: ["text"] },
      capabilities: { tools: { supported: true } },
      limit: { context: 128000, output: 32000 },
      cost: { text: { input: { price: 0 }, output: { price: 0 } } },
      go: { monthly_usage: null },
    },
    {
      id: "beam-contributor",
      object: "model",
      type: "chat",
      name: "Beam Contributor",
      description: "Free contributor model without Free in the name",
      modalities: { input: ["text"], output: ["text"] },
      capabilities: { tools: { supported: true } },
      limit: { context: 128000, output: 32000 },
      cost: { text: { input: { price: 0 }, output: { price: 0 } } },
      go: { monthly_usage: null },
    },
    {
      id: "subq-savant-1.4-free",
      object: "model",
      type: "chat",
      name: "SubQ Savant 1.4",
      description: "Free Savant model identified by cost",
      modalities: { input: ["text"], output: ["text"] },
      limit: { context: 128000, output: 32000 },
      cost: { text: { input: { price: 0 }, output: { price: 0 } } },
      go: { monthly_usage: null },
    },
    {
      id: "partial-zero-paid",
      object: "model",
      type: "chat",
      name: "Partial Zero Paid",
      modalities: { input: ["text"], output: ["text"] },
      cost: { text: { input: { price: 0 }, output: { price: 0.5 } } },
      go: { monthly_usage: null },
    },
    {
      id: "zero-cost-metered",
      object: "model",
      type: "chat",
      name: "Zero Cost Metered",
      modalities: { input: ["text"], output: ["text"] },
      cost: { text: { input: { price: 0 }, output: { price: 0 } } },
      go: { monthly_usage: 25 },
    },
    {
      id: "free-trial-paid",
      object: "model",
      type: "chat",
      name: "Free Trial Paid",
      modalities: { input: ["text"], output: ["text"] },
      cost: { text: { input: { price: 1 }, output: { price: 2 } } },
      go: { monthly_usage: null },
    },
    {
      id: "jev-1.14",
      object: "model",
      type: "decision",
      name: "Jev 1.14",
      modalities: { input: ["text"], output: ["decision"] },
      limit: { context: 64000 },
    },
    {
      id: "text-embedding-3-small",
      object: "model",
      type: "embedding",
      name: "text-embedding-3-small",
      modalities: { input: ["text"], output: ["embedding"] },
      limit: { context: 8192 },
    },
    {
      id: "gpt-image-1",
      object: "model",
      type: "chat",
      name: "Image generator",
      modalities: { input: ["text"], output: ["image"] },
      limit: { context: 8192, output: 1024 },
    },
  ],
};

const OPENROUTER_LIVE_RESPONSE = {
  data: [
    {
      id: "deepseek/deepseek-v4.1-flash-1214",
      name: "DeepSeek: DeepSeek V4.1 Flash 1214",
      description: "Cheap and capable",
      context_length: 1048576,
      architecture: {
        input_modalities: ["text", "image"],
        output_modalities: ["text"],
      },
      supported_parameters: ["tools", "temperature"],
      top_provider: { context_length: 1048576, max_completion_tokens: 943718 },
    },
    {
      id: "openai/gpt-6.2-sol",
      name: "OpenAI: GPT-6.2 Sol",
      description: "Coding model",
      context_length: 1050000,
      architecture: { input_modalities: ["text", "image"], output_modalities: ["text"] },
      supported_parameters: ["tools"],
      top_provider: { max_completion_tokens: 128000 },
    },
    {
      id: "deepseek/deepseek-v4.1-flash-1214:batch",
      name: "DeepSeek: DeepSeek V4.1 Flash 1214 (batch)",
      architecture: { input_modalities: ["text"], output_modalities: ["text"] },
      supported_parameters: ["tools"],
    },
    {
      id: "google/gemini-3-pro-image",
      name: "Google: Nano Banana Pro",
      architecture: { input_modalities: ["text"], output_modalities: ["image", "text"] },
      supported_parameters: ["tools"],
    },
    {
      id: "openai/gpt-audio",
      name: "OpenAI: GPT Audio",
      architecture: { input_modalities: ["text", "audio"], output_modalities: ["text", "audio"] },
      supported_parameters: ["tools"],
    },
    {
      id: "some/plain-model",
      name: "Plain model",
      description: "No tool support",
      context_length: 32768,
      architecture: { input_modalities: ["text"], output_modalities: ["text"] },
      supported_parameters: ["temperature"],
      top_provider: { max_completion_tokens: 4096 },
    },
  ],
};

describe("OpenCode Go and OpenRouter connections API", () => {
  it("stores API keys encrypted, never returns them, and keeps keys on model updates", async () => {
    const put = await api("/api/model/connections/opencode_go", {
      method: "PUT",
      body: JSON.stringify({ apiKey: API_KEY, modelId: "deepseek-v4.1-flash" }),
    });
    expect(put.status).toBe(200);
    const raw = await put.text();
    expect(raw).not.toContain(API_KEY);
    const body = JSON.parse(raw) as {
      connection: {
        kind: string;
        status: string;
        hasSecret: boolean;
        config: { modelId: string };
      };
    };
    expect(body.connection.kind).toBe("opencode_go");
    expect(body.connection.status).toBe("connected");
    expect(body.connection.hasSecret).toBe(true);
    expect(body.connection.config.modelId).toBe("deepseek-v4.1-flash");
    const hub = hubStub("hub");
    const ciphertext = await hub.getModelConnectionSecret("opencode_go");
    expect(ciphertext).toBeTruthy();
    expect(ciphertext).not.toContain(API_KEY);
    expect(await decryptSecret(ciphertext!, MASTER, modelSecretBinding("opencode_go"))).toBe(API_KEY);

    // Updating only the model keeps the stored ciphertext/key untouched.
    const updated = await api("/api/model/connections/opencode_go", {
      method: "PUT",
      body: JSON.stringify({ modelId: "deepseek-v4-pro" }),
    });
    expect(updated.status).toBe(200);
    const updatedBody = await json<{
      connection: { status: string; hasSecret: boolean; config: { modelId: string } };
    }>(updated);
    expect(updatedBody.connection.status).toBe("connected");
    expect(updatedBody.connection.hasSecret).toBe(true);
    expect(updatedBody.connection.config.modelId).toBe("deepseek-v4-pro");
    expect(await hub.getModelConnectionSecret("opencode_go")).toBe(ciphertext);

    // A fresh provider without a key cannot save a model until a key is supplied.
    const missingKey = await api("/api/model/connections/openrouter", {
      method: "PUT",
      body: JSON.stringify({ modelId: "deepseek/deepseek-v4.1-flash-1214" }),
    });
    expect(missingKey.status).toBe(400);
    const missingBody = await json<{ error: { code: string; message: string } }>(missingKey);
    expect(missingBody.error.code).toBe("invalid_setting");
    expect(missingBody.error.message).toMatch(/apiKey is required/i);
    const openrouterRecord = await hub.getModelConnection("openrouter");
    expect(openrouterRecord?.hasSecret).toBe(false);
    expect(openrouterRecord?.status).toBe("not_configured");
    expect(JSON.parse(openrouterRecord!.configJson)).toEqual({});

    // Listing never exposes any key or ciphertext.
    const listText = await (await api("/api/model/connections")).text();
    expect(listText).not.toContain(API_KEY);
    expect(listText).not.toContain(ciphertext!);
    const list = JSON.parse(listText) as {
      connections: Array<{ id: string; kind: string; hasSecret: boolean }>;
    };
    expect(list.connections.map((connection) => connection.kind)).toEqual([
      "ai_gateway",
      "chatgpt_legacy",
      "custom_openai",
      "opencode_go",
      "openrouter",
    ]);
    expect(list.connections.find((connection) => connection.kind === "opencode_go")?.hasSecret).toBe(
      true,
    );

    // DELETE clears the secret and config like other model connections.
    const cleared = await api("/api/model/connections/opencode_go", { method: "DELETE" });
    const clearedBody = await json<{
      connection: { status: string; hasSecret: boolean; config: Record<string, unknown> };
    }>(cleared);
    expect(clearedBody.connection.status).toBe("not_configured");
    expect(clearedBody.connection.hasSecret).toBe(false);
    expect(clearedBody.connection.config).toEqual({});
    expect(await hub.getModelConnectionSecret("opencode_go")).toBeNull();
  });

  it("rejects blank or invalid model and key fields without mutating stored state", async () => {
    const hub = hubStub("hub");
    await hub.upsertModelConnection({
      id: "opencode_go",
      kind: "opencode_go",
      label: "OpenCode Go",
      configJson: "{}",
      encryptedSecret: null,
      status: "not_configured",
    });
    await hub.upsertModelConnection({
      id: "openrouter",
      kind: "openrouter",
      label: "OpenRouter",
      configJson: "{}",
      encryptedSecret: null,
      status: "not_configured",
    });
    const stored = await api("/api/model/connections/opencode_go", {
      method: "PUT",
      body: JSON.stringify({ apiKey: API_KEY, modelId: "deepseek-v4.1-flash" }),
    });
    expect(stored.status).toBe(200);
    const beforeSecret = await hub.getModelConnectionSecret("opencode_go");
    expect(beforeSecret).toBeTruthy();

    for (const body of [
      {},
      { modelId: "" },
      { modelId: "   " },
      { modelId: 42 },
      { modelId: null },
      { modelId: "bad model id" },
      { modelId: "-not-leading-alnum" },
      { apiKey: API_KEY, modelId: "" },
      { apiKey: "", modelId: "deepseek-v4-pro" },
      { apiKey: "   ", modelId: "deepseek-v4-pro" },
      { apiKey: 42 },
      { apiKey: null },
      { apiKey: "bad key with spaces" },
      { apiKey: "line\nbreak" },
    ]) {
      const response = await api("/api/model/connections/opencode_go", {
        method: "PUT",
        body: JSON.stringify(body),
      });
      expect(response.status, JSON.stringify(body)).toBe(400);
      const error = await json<{ error: { code: string; message: string } }>(response);
      expect(["invalid_model", "invalid_setting"]).toContain(error.error.code);
      if (Object.hasOwn(body, "modelId") && typeof (body as Record<string, unknown>).modelId !== "undefined") {
        // Invalid model payloads report invalid_model; key validation errors report invalid_setting.
        if (error.error.code === "invalid_model") {
          expect(error.error.message).toMatch(/modelId/);
        }
      }
      if (Object.hasOwn(body, "apiKey")) {
        if (error.error.code === "invalid_setting") {
          expect(error.error.message).toMatch(/apiKey/i);
        }
      }
    }

    // No stored key: model-only and empty payloads are rejected and nothing is written.
    for (const body of [
      { modelId: "deepseek/deepseek-v4.1-flash-1214" },
      { modelId: 42 },
      {},
    ]) {
      const response = await api("/api/model/connections/openrouter", {
        method: "PUT",
        body: JSON.stringify(body),
      });
      expect(response.status).toBe(400);
    }
    const openrouter = await hub.getModelConnection("openrouter");
    expect(openrouter?.hasSecret).toBe(false);
    expect(openrouter?.status).toBe("not_configured");
    expect(JSON.parse(openrouter!.configJson)).toEqual({});

    // None of the rejected requests changed the valid OpenCode Go key/config.
    const after = await hub.getModelConnection("opencode_go");
    expect(after?.hasSecret).toBe(true);
    expect(after?.status).toBe("connected");
    expect(JSON.parse(after!.configJson).modelId).toBe("deepseek-v4.1-flash");
    expect(await hub.getModelConnectionSecret("opencode_go")).toBe(beforeSecret);
  });

  it("defaults new connections to the recommended model and stores keys for OpenRouter too", async () => {
    const put = await api("/api/model/connections/opencode_go", {
      method: "PUT",
      body: JSON.stringify({ apiKey: API_KEY }),
    });
    expect(put.status).toBe(200);
    const body = await json<{
      connection: { config: { modelId: string }; status: string };
    }>(put);
    expect(body.connection.config.modelId).toBe(API_RECOMMENDED_MODELS.opencode_go);
    expect(body.connection.status).toBe("connected");

    const openrouter = await api("/api/model/connections/openrouter", {
      method: "PUT",
      body: JSON.stringify({ apiKey: API_KEY }),
    });
    expect(openrouter.status).toBe(200);
    const openrouterBody = await json<{
      connection: { config: { modelId: string }; status: string; hasSecret: boolean };
    }>(openrouter);
    expect(openrouterBody.connection.config.modelId).toBe(
      API_RECOMMENDED_MODELS.openrouter,
    );
    expect(openrouterBody.connection.status).toBe("connected");
    expect(openrouterBody.connection.hasSecret).toBe(true);
  });

  it("returns a clear error when CONNECTOR_MASTER_KEY is missing", async () => {
    const noMasterEnv = { ...(env as unknown as Env), CONNECTOR_MASTER_KEY: undefined } as Env;
    const response = await api(
      "/api/model/connections/opencode_go",
      {
        method: "PUT",
        body: JSON.stringify({ apiKey: API_KEY }),
      },
      noMasterEnv,
    );
    expect(response.status).toBe(400);
    const body = await json<{ error: { code: string; message: string } }>(response);
    expect(body.error.code).toBe("connector_master_key_missing");
    expect(body.error.message).toMatch(/CONNECTOR_MASTER_KEY/);
    expect(body.error.message).not.toContain(API_KEY);
  });
});

describe("provider model catalogs", () => {
  it("filters OpenCode Go to text chat models, fetches fresh live results, and exposes limits plus free labels", async () => {
    let calls = 0;
    const fetchImpl = (async () => {
      calls += 1;
      return Response.json(OPENCODE_LIVE_RESPONSE);
    }) as unknown as typeof fetch;
    const live = await getProviderModelCatalog("opencode_go", { fetchImpl, force: true });
    expect(live.source).toBe("live");
    expect(live.status).toBe("ok");
    expect(live.defaultModelId).toBe("deepseek-v4.1-flash");
    expect(live.recommendedModelId).toBe("deepseek-v4.1-flash");
    expect(live.models.map((model) => model.id)).toEqual([
      "deepseek-v4.1-flash",
      "deepseek-v4-pro",
      "iceman-contributor-free",
      "beam-contributor",
      "subq-savant-1.4-free",
      "partial-zero-paid",
      "zero-cost-metered",
      "free-trial-paid",
    ]);
    expect(live.models[0]).toMatchObject({
      name: "DeepSeek V4.1 Flash 1214",
      recommended: true,
      contextWindow: 1000000,
      maxTokens: 384000,
      supportsTools: true,
      free: false,
    });
    expect(live.models[0]?.input).toEqual(["text", "image"]);
    expect(live.models[1]?.recommended).toBe(false);

    const freeById = Object.fromEntries(live.models.map((model) => [model.id, model.free]));
    expect(freeById).toEqual({
      "deepseek-v4.1-flash": false,
      "deepseek-v4-pro": false,
      "iceman-contributor-free": true,
      "beam-contributor": true,
      "subq-savant-1.4-free": true,
      "partial-zero-paid": false,
      "zero-cost-metered": false,
      "free-trial-paid": false,
    });

    // Every request hits the live provider; there is no stale cache response.
    const fresh = await getProviderModelCatalog("opencode_go", { fetchImpl });
    expect(fresh.source).toBe("live");
    expect(calls).toBe(2);
    const forced = await getProviderModelCatalog("opencode_go", { fetchImpl, force: true });
    expect(forced.models).toHaveLength(8);
    expect(calls).toBe(3);
  });

  it("derives OpenCode Go free labels only from zero input+output cost or absent-cost free name with null monthly_usage", () => {
    const models = parseOpenCodeGoModels({
      data: [
        {
          id: "named-free-with-null-usage",
          type: "chat",
          name: "Named Free With Null Usage",
          modalities: { input: ["text"], output: ["text"] },
          go: { monthly_usage: null },
          limit: { context: 64000, output: 8000 },
        },
        {
          id: "named-free-without-go-usage",
          type: "chat",
          name: "Named Free Without Go Usage",
          modalities: { input: ["text"], output: ["text"] },
        },
        {
          id: "named-free-metered",
          type: "chat",
          name: "Named Free Metered",
          modalities: { input: ["text"], output: ["text"] },
          go: { monthly_usage: 5 },
        },
        {
          id: "named-paid-with-null-usage",
          type: "chat",
          name: "Named Paid",
          modalities: { input: ["text"], output: ["text"] },
          go: { monthly_usage: null },
        },
        {
          id: "output-zero-only",
          type: "chat",
          name: "Output Zero Only",
          modalities: { input: ["text"], output: ["text"] },
          cost: { text: { input: { price: 0.25 }, output: { price: 0 } } },
          go: { monthly_usage: null },
        },
        {
          id: "jev-1.14",
          type: "chat",
          name: "Jev 1.14",
          modalities: { input: ["text"], output: ["text"] },
          cost: { text: { input: { price: 0.1 }, output: { price: 0 } } },
          go: { monthly_usage: null },
        },
        {
          id: "free-name-paid-cost",
          type: "chat",
          name: "Free Name Paid Cost",
          modalities: { input: ["text"], output: ["text"] },
          cost: { text: { input: { price: 1 }, output: { price: 2 } } },
          go: { monthly_usage: null },
        },
        {
          id: "free-name-empty-cost-metadata",
          type: "chat",
          name: "Free Name Empty Cost",
          modalities: { input: ["text"], output: ["text"] },
          cost: {},
          go: { monthly_usage: null },
        },
        {
          id: "explicit-zero-both",
          type: "chat",
          name: "Hidden Zero Cost",
          modalities: { input: ["text"], output: ["text"] },
          cost: { text: { input: { price: 0 }, output: { price: 0 } } },
          go: { monthly_usage: null },
        },
        {
          id: "explicit-zero-both-no-go",
          type: "chat",
          name: "Hidden Zero Cost No Go",
          modalities: { input: ["text"], output: ["text"] },
          cost: { text: { input: { price: 0 }, output: { price: 0 } } },
        },
        {
          id: "embed-free",
          type: "embedding",
          name: "Embed Free",
          modalities: { input: ["text"], output: ["embedding"] },
        },
      ],
    });
    const freeById = Object.fromEntries(models.map((model) => [model.id, model.free]));
    expect(freeById).toEqual({
      "named-free-with-null-usage": true,
      "named-free-without-go-usage": false,
      "named-free-metered": false,
      "named-paid-with-null-usage": false,
      "output-zero-only": false,
      "jev-1.14": false,
      "free-name-paid-cost": false,
      "free-name-empty-cost-metadata": false,
      "explicit-zero-both": true,
      "explicit-zero-both-no-go": true,
    });
    expect(models.some((model) => model.id === "embed-free")).toBe(false);
  });

  it("filters OpenRouter chat/text models, flags tools, and preserves recommended", async () => {
    const models = parseOpenRouterModels(OPENROUTER_LIVE_RESPONSE);
    expect(models.map((model) => model.id)).toEqual([
      "deepseek/deepseek-v4.1-flash-1214",
      "openai/gpt-6.2-sol",
      "some/plain-model",
    ]);
    const recommended = models[0]!;
    expect(recommended.recommended).toBe(true);
    expect(recommended.free).toBe(false);
    expect(recommended.supportsTools).toBe(true);
    expect(recommended.contextWindow).toBe(1048576);
    expect(recommended.maxTokens).toBe(943718);
    expect(recommended.input).toEqual(["text", "image"]);
    expect(models.find((model) => model.id === "some/plain-model")?.supportsTools).toBe(false);
    expect(models.find((model) => model.id === "some/plain-model")?.recommended).toBe(false);
    // Image/audio output, batch variants and non-text entries are excluded.
    expect(models.some((model) => model.id.includes("batch"))).toBe(false);
    expect(models.some((model) => model.id.includes("image"))).toBe(false);
    expect(models.some((model) => model.id.includes("audio"))).toBe(false);
  });

  it("returns clear 502 errors without bundled models on network, HTTP, parse, and empty failures", async () => {
    const failing = (async () => {
      throw new Error("offline");
    }) as unknown as typeof fetch;
    await expect(
      getProviderModelCatalog("opencode_go", { fetchImpl: failing, force: true }),
    ).rejects.toMatchObject({
      name: "ProviderCatalogError",
      code: "provider_catalog_unavailable",
      status: 502,
      message: expect.stringMatching(/live OpenCode Go model list/i),
    });

    const httpError = (async () =>
      new Response("upstream unavailable", { status: 503 })) as unknown as typeof fetch;
    await expect(
      getProviderModelCatalog("openrouter", { fetchImpl: httpError, force: true }),
    ).rejects.toMatchObject({
      code: "provider_catalog_unavailable",
      status: 502,
      message: expect.stringMatching(/HTTP 503/),
    });

    const unreadable = (async () =>
      new Response("{not json", { status: 200 })) as unknown as typeof fetch;
    await expect(
      getProviderModelCatalog("opencode_go", { fetchImpl: unreadable, force: true }),
    ).rejects.toMatchObject({
      code: "provider_catalog_unavailable",
      status: 502,
      message: expect.stringMatching(/unreadable/i),
    });

    const empty = (async () => Response.json({ data: [] })) as unknown as typeof fetch;
    await expect(
      getProviderModelCatalog("openrouter", { fetchImpl: empty, force: true }),
    ).rejects.toMatchObject({
      code: "provider_catalog_unavailable",
      status: 502,
      message: expect.stringMatching(/no available chat models/i),
    });

    expect(parseOpenCodeGoModels({ data: "bad" })).toEqual([]);
  });

  it("returns an error response instead of a bundled catalog over the API", async () => {
    setProviderCatalogFetchForTests((async () => {
      throw new Error("offline SECRET-should-not-leak");
    }) as typeof fetch);
    for (const kind of ["opencode_go", "openrouter"] as const) {
      const response = await api(`/api/model/connections/${kind}/models`);
      expect(response.status).toBe(502);
      const text = await response.text();
      expect(text).not.toContain("SECRET-should-not-leak");
      expect(text).not.toContain("deepseek-v4-pro");
      expect(text).not.toContain("openai/gpt-6.2-sol");
      const body = JSON.parse(text) as {
        error: { code: string; message: string };
        models?: unknown;
      };
      expect(body.error.code).toBe("provider_catalog_unavailable");
      expect(body.error.message).toMatch(/live (OpenCode Go|OpenRouter) model list/i);
      expect(body.models).toBeUndefined();
    }
  });

  it("does not synthesize or append a recommended model absent from the live catalog", async () => {
    const opencodeMissing = {
      data: [
        {
          id: "other-chat",
          type: "chat",
          name: "Other Chat",
          modalities: { input: ["text"], output: ["text"] },
          limit: { context: 128000, output: 16000 },
        },
      ],
    };
    const openrouterMissing = {
      data: [
        {
          id: "other/model",
          name: "Other Model",
          architecture: { input_modalities: ["text"], output_modalities: ["text"] },
          supported_parameters: ["tools"],
          context_length: 128000,
          top_provider: { max_completion_tokens: 16000 },
        },
      ],
    };
    const fetchImpl = (async (input: RequestInfo | URL) => {
      const url = input instanceof Request ? input.url : String(input);
      return Response.json(url.includes("opencode.ai") ? opencodeMissing : openrouterMissing);
    }) as typeof fetch;
    const opencode = await getProviderModelCatalog("opencode_go", { fetchImpl, force: true });
    expect(opencode.source).toBe("live");
    expect(opencode.defaultModelId).toBe("other-chat");
    expect(opencode.recommendedModelId).toBeNull();
    expect(opencode.models.map((model) => model.id)).toEqual(["other-chat"]);
    expect(opencode.models.some((model) => model.id === "deepseek-v4.1-flash")).toBe(false);
    expect(opencode.models.filter((model) => model.recommended)).toHaveLength(0);

    const openrouter = await getProviderModelCatalog("openrouter", { fetchImpl, force: true });
    expect(openrouter.source).toBe("live");
    expect(openrouter.defaultModelId).toBe("other/model");
    expect(openrouter.recommendedModelId).toBeNull();
    expect(openrouter.models.map((model) => model.id)).toEqual(["other/model"]);
    expect(
      openrouter.models.some((model) => model.id === "deepseek/deepseek-v4.1-flash-1214"),
    ).toBe(false);
    expect(openrouter.models.filter((model) => model.recommended)).toHaveLength(0);

    const parsed = parseOpenRouterModels(openrouterMissing);
    expect(parsed.map((model) => model.id)).toEqual(["other/model"]);
    expect(parsed[0]?.recommended).toBe(false);
    const parsedOpenCode = parseOpenCodeGoModels(opencodeMissing);
    expect(parsedOpenCode.map((model) => model.id)).toEqual(["other-chat"]);
    expect(parsedOpenCode[0]?.recommended).toBe(false);
  });

  it("keeps the timeout active while reading a slow catalog body", async () => {
    let fetchCompleted = false;
    const slowBodyFetch = (async () => {
      fetchCompleted = true;
      return {
        ok: true,
        status: 200,
        json: () => new Promise<unknown>(() => {}),
      } as unknown as Response;
    }) as unknown as typeof fetch;
    const startedAt = Date.now();
    await expect(
      getProviderModelCatalog("opencode_go", {
        fetchImpl: slowBodyFetch,
        force: true,
        timeoutMs: 30,
      }),
    ).rejects.toMatchObject({
      code: "provider_catalog_unavailable",
      status: 502,
      message: expect.stringMatching(/did not respond in time/i),
    });
    expect(fetchCompleted).toBe(true);
    expect(Date.now() - startedAt).toBeLessThan(2000);
  });

  it("serves live catalogs with free labels over the authenticated API without secrets", async () => {
    setProviderCatalogFetchForTests((async (input: RequestInfo | URL) => {
      const url = input instanceof Request ? input.url : String(input);
      if (url.includes("opencode.ai")) return Response.json(OPENCODE_LIVE_RESPONSE);
      return Response.json(OPENROUTER_LIVE_RESPONSE);
    }) as typeof fetch);
    const opencode = await api("/api/model/connections/opencode_go/models");
    expect(opencode.status).toBe(200);
    const opencodeBody = await json<{
      provider: string;
      models: Array<{ id: string; recommended: boolean; free: boolean }>;
      defaultModelId: string;
      source: string;
    }>(opencode);
    expect(opencodeBody.provider).toBe("opencode_go");
    expect(opencodeBody.source).toBe("live");
    expect(opencodeBody.defaultModelId).toBe("deepseek-v4.1-flash");
    expect(opencodeBody.models[0]?.recommended).toBe(true);
    expect(opencodeBody.models.find((model) => model.id === "iceman-contributor-free")?.free).toBe(
      true,
    );
    expect(opencodeBody.models.find((model) => model.id === "beam-contributor")?.free).toBe(true);
    expect(opencodeBody.models.find((model) => model.id === "deepseek-v4.1-flash")?.free).toBe(
      false,
    );

    const openrouter = await api("/api/model/connections/openrouter/models");
    expect(openrouter.status).toBe(200);
    const openrouterBody = await json<{
      provider: string;
      models: Array<{ id: string; supportsTools: boolean; recommended: boolean; free: boolean }>;
    }>(openrouter);
    expect(openrouterBody.provider).toBe("openrouter");
    expect(openrouterBody.models[0]?.recommended).toBe(true);
    expect(openrouterBody.models[0]?.id).toBe("deepseek/deepseek-v4.1-flash-1214");
    expect(openrouterBody.models.every((model) => model.free === false)).toBe(true);
  });
});

describe("provider connection runtime", () => {
  it("blocks a turn with an explicit reason when the stored key is missing", async () => {
    const opencode = await checkConnection(
      {
        id: "opencode_go",
        kind: "opencode_go",
        label: "OpenCode Go",
        configJson: JSON.stringify({ modelId: "deepseek-v4.1-flash" }),
        hasSecret: false,
        status: "key_missing",
        updatedAt: 1,
      },
      { CONNECTOR_MASTER_KEY: MASTER },
      null,
    );
    expect(opencode.ok).toBe(false);
    if (!opencode.ok) {
      expect(opencode.blocked.reason).toBe("opencode_go_missing_key");
      expect(opencode.blocked.nothingRan).toBe(true);
    }

    const openrouter = await checkConnection(
      {
        id: "openrouter",
        kind: "openrouter",
        label: "OpenRouter",
        configJson: JSON.stringify({ modelId: "deepseek/deepseek-v4.1-flash-1214" }),
        hasSecret: false,
        status: "key_missing",
        updatedAt: 1,
      },
      { CONNECTOR_MASTER_KEY: MASTER },
      null,
    );
    expect(openrouter.ok).toBe(false);
    if (!openrouter.ok) expect(openrouter.blocked.reason).toBe("openrouter_missing_key");
  });

  it("sends OpenCode Go Bearer auth, stable x-opencode-session and User-Agent", async () => {
    const ciphertext = await encryptProviderApiKey(API_KEY, MASTER);
    const record = {
      id: "opencode_go",
      kind: "opencode_go" as const,
      label: "OpenCode Go",
      configJson: JSON.stringify({ modelId: "deepseek-v4.1-flash" }),
      hasSecret: true,
      status: "connected" as const,
      updatedAt: 1,
    };
    const checked = await checkConnection(record, { CONNECTOR_MASTER_KEY: MASTER }, ciphertext);
    expect(checked.ok).toBe(true);
    if (!checked.ok) return;
    const runtime = createModelRuntime(checked.connection, { CONNECTOR_MASTER_KEY: MASTER });
    expect(runtime.kind).toBe("opencode_go");
    expect(runtime.model).toEqual({ provider: "opencode-go", id: "deepseek-v4.1-flash" });
    const model = runtime.models.getModel("opencode-go", "deepseek-v4.1-flash")!;
    expect(model).toBeTruthy();
    expect(model.contextWindow).toBe(1_000_000);
    expect(model.maxTokens).toBe(384_000);
    expect(model.input).toEqual(["text", "image"]);

    let captured: { url: string; headers: Headers; body: Record<string, unknown> } | null = null;
    const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const request = input instanceof Request ? input : new Request(input, init);
      const body = (await request.json()) as Record<string, unknown>;
      captured = { url: request.url, headers: request.headers, body };
      return sseTextResponse();
    }) as typeof fetch;

    const stream = runtime.models.streamSimple(
      model,
      { messages: [{ role: "user", content: "Hello", timestamp: Date.now() }] },
      { sessionId: "session-stable-1", fetch: fetchImpl },
    );
    const result = await stream.result();
    expect(result.stopReason).toBe("stop");
    expect(captured).not.toBeNull();
    expect(captured!.url).toBe(`${API_OPENCODE_GO_BASE_URL}/chat/completions`);
    expect(captured!.headers.get("authorization")).toBe(`Bearer ${API_KEY}`);
    expect(captured!.headers.get("x-opencode-session")).toBe("session-stable-1");
    expect(captured!.headers.get("user-agent")).toBe("tinybots/0.1.0");
    expect(captured!.body.model).toBe("deepseek-v4.1-flash");
  });

  it("sends OpenRouter Bearer auth and attribution headers plus catalog limits", async () => {
    const ciphertext = await encryptProviderApiKey(API_KEY, MASTER);
    const record = {
      id: "openrouter",
      kind: "openrouter" as const,
      label: "OpenRouter",
      configJson: JSON.stringify({ modelId: "deepseek/deepseek-v4.1-flash-1214" }),
      hasSecret: true,
      status: "connected" as const,
      updatedAt: 1,
    };
    const checked = await checkConnection(record, { CONNECTOR_MASTER_KEY: MASTER }, ciphertext);
    expect(checked.ok).toBe(true);
    if (!checked.ok) return;
    const runtime = createModelRuntime(checked.connection, { CONNECTOR_MASTER_KEY: MASTER });
    expect(runtime.model).toEqual({
      provider: "openrouter",
      id: "deepseek/deepseek-v4.1-flash-1214",
    });
    const model = runtime.models.getModel("openrouter", "deepseek/deepseek-v4.1-flash-1214")!;
    expect(model.contextWindow).toBe(1_048_576);
    expect(model.maxTokens).toBe(943_718);

    let captured: { url: string; headers: Headers } | null = null;
    const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const request = input instanceof Request ? input : new Request(input, init);
      captured = { url: request.url, headers: request.headers };
      return sseTextResponse();
    }) as typeof fetch;
    const stream = runtime.models.streamSimple(
      model,
      { messages: [{ role: "user", content: "Hello", timestamp: Date.now() }] },
      { sessionId: "session-stable-2", fetch: fetchImpl },
    );
    const result = await stream.result();
    expect(result.stopReason).toBe("stop");
    expect(captured!.url).toBe(`${API_OPENROUTER_BASE_URL}/chat/completions`);
    expect(captured!.headers.get("authorization")).toBe(`Bearer ${API_KEY}`);
    expect(captured!.headers.get("http-referer")).toBe("https://tinybots.letsopen.ai");
    expect(captured!.headers.get("x-title")).toBe("tinybots");
    expect(captured!.headers.get("user-agent")).toBe("tinybots/0.1.0");
  });
});

describe("v17 migration preserves existing connections and usage", () => {
  it("rebuilds CHECK constraints and seeds new default rows without losing secrets", async () => {
    await runInDurableObject(hubStub("provider-migration"), (_instance, state) => {
      const sql = state.storage.sql;
      // Simulate a v16 database: restore the narrow CHECK constraints but keep
      // existing rows (including a stored encrypted secret and usage row).
      sql.exec(`
        CREATE TABLE model_connections_v16 (
          id TEXT PRIMARY KEY,
          kind TEXT NOT NULL CHECK (kind IN ('ai_gateway', 'chatgpt_legacy', 'custom_openai')),
          label TEXT NOT NULL,
          config_json TEXT NOT NULL DEFAULT '{}',
          encrypted_secret TEXT,
          status TEXT NOT NULL,
          updated_at INTEGER NOT NULL
        );
        INSERT INTO model_connections_v16
          SELECT id, kind, label, config_json, encrypted_secret, status, updated_at
          FROM model_connections
          WHERE kind IN ('ai_gateway', 'chatgpt_legacy', 'custom_openai');
        DROP TABLE model_connections;
        ALTER TABLE model_connections_v16 RENAME TO model_connections;
        UPDATE model_connections
          SET encrypted_secret = 'v1.ciphertext-preserved', status = 'connected'
          WHERE id = 'custom_openai';
        CREATE TABLE usage_records_v16 (
          id TEXT PRIMARY KEY,
          day_utc TEXT NOT NULL,
          bot_id TEXT NOT NULL,
          run_id TEXT,
          connection_kind TEXT NOT NULL
            CHECK (connection_kind IN ('ai_gateway', 'chatgpt_legacy', 'custom_openai')),
          model_id TEXT NOT NULL,
          input_tokens INTEGER NOT NULL DEFAULT 0,
          output_tokens INTEGER NOT NULL DEFAULT 0,
          cached_tokens INTEGER NOT NULL DEFAULT 0,
          estimated_cost_usd REAL NOT NULL DEFAULT 0,
          created_at INTEGER NOT NULL,
          origin TEXT NOT NULL DEFAULT 'chat',
          reported_cost_usd REAL
        );
        INSERT INTO usage_records_v16
          (id, day_utc, bot_id, run_id, connection_kind, model_id, input_tokens, output_tokens, cached_tokens, estimated_cost_usd, created_at, origin)
        VALUES ('usg_keep', '2026-12-18', 'bot_keep', 'run_keep', 'custom_openai', 'sample-model', 10, 20, 0, 0, 1, 'chat');
        DROP TABLE usage_records;
        ALTER TABLE usage_records_v16 RENAME TO usage_records;
        DELETE FROM schema_migrations WHERE version = 17;
      `);

      const result = initializeSchema(sql, {
        transactionSync: (fn) => state.storage.transactionSync(fn),
      });
      expect(result.appliedVersions).toEqual([17]);
      expect(result.version).toBe(22);
      const store = new HubStore(sql, {
        transactionSync: (fn) => state.storage.transactionSync(fn),
      });
      const custom = store.getModelConnection("custom_openai")!;
      expect(custom.status).toBe("connected");
      expect(custom.hasSecret).toBe(true);
      expect(store.getModelConnectionSecret("custom_openai")).toBe("v1.ciphertext-preserved");
      expect(store.listModelConnections().map((row) => row.id)).toEqual(
        expect.arrayContaining(["opencode_go", "openrouter"]),
      );
      expect(store.getModelConnection("opencode_go")?.status).toBe("not_configured");
      expect(store.getModelConnection("openrouter")?.status).toBe("not_configured");

      // New kinds are accepted by both expanded CHECK constraints, and old
      // usage is preserved.
      store.upsertModelConnection({
        id: "opencode_go",
        kind: "opencode_go",
        label: "OpenCode Go",
        configJson: JSON.stringify({ modelId: "deepseek-v4.1-flash" }),
        encryptedSecret: "v1.opencode-secret",
        status: "connected",
      });
      store.recordUsage({
        dayUtc: "2026-12-18",
        botId: "bot_keep",
        runId: "run_new",
        connectionKind: "openrouter",
        modelId: "deepseek/deepseek-v4.1-flash-1214",
        inputTokens: 1,
        outputTokens: 2,
      });
      expect(store.getUsageRecord("usg_keep")?.connectionKind).toBe("custom_openai");
      expect(store.listUsage({ botId: "bot_keep" })).toHaveLength(2);
      expect(getSchemaVersion(sql)).toBe(22);
    });
  });
});
