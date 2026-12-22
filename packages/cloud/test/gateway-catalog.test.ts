import { afterEach, describe, expect, it } from "vitest";
import { createExecutionContext, env } from "cloudflare:test";
import {
  API_RECOMMENDED_GATEWAY_MODEL,
  type ApiGatewayModelCatalog,
  type ApiModelConnectionsResponse,
} from "@tinybots/protocol";
import { handleApi } from "../src/api/index";
import type { Env } from "../src/env";
import {
  aiGatewayCapability,
  getGatewayModelCatalog,
  isAiBindingConfigured,
  parseCloudflareModelCatalogMarkdown,
  setGatewayCatalogFetchForTests,
} from "../src/models/gateway-catalog";

interface ModelCall {
  task?: string;
  page?: number;
  per_page?: number;
}

function aiBinding(
  handler: (call: ModelCall) => readonly unknown[] | Promise<readonly unknown[]>,
): Ai {
  const models = async (params?: ModelCall) => handler(params ?? {});
  return { models } as unknown as Ai;
}

function withAi(binding: Ai, overrides: Partial<Env> = {}): Env {
  return {
    ...(env as unknown as Env),
    AI: binding,
    ...overrides,
  } as Env;
}

function withoutAi(): Env {
  const custom = { ...(env as unknown as Env) } as Env;
  delete custom.AI;
  return custom;
}

async function api(
  path: string,
  init: RequestInit = {},
  customEnv: Env = withAi(aiBinding(() => [])),
): Promise<Response> {
  const request = new Request(`https://tinybot.test${path}`, {
    ...init,
    headers: { "content-type": "application/json", ...(init.headers ?? {}) },
  });
  return handleApi(request, customEnv, createExecutionContext(), { deviceId: "dev_test" });
}

const DOCS_MARKDOWN = `# Models

[![OpenAI logo](https://example.test/openai.svg)<h3>gpt-6.2-sol</h3>OpenAIText Generation OpenAI's go-to model for everyday work.](https://developers.cloudflare.com/ai/models/openai/gpt-6.2-sol/)

[![Anthropic logo](https://example.test/anthropic.svg)<h3>claude-sonnet-5-5</h3>AnthropicText Generation Anthropic Claude Sonnet for coding and agentic work.](https://developers.cloudflare.com/ai/models/anthropic/claude-sonnet-5-5/)

[![DeepSeek logo](https://example.test/deepseek.svg)<h3>deepseek-v4.1-flash-1214</h3>DeepSeekText Generation Workers AI DeepSeek V4.1 Flash.](https://developers.cloudflare.com/ai/models/@cf/deepseek-ai/deepseek-v4.1-flash-1214/)

[![DeepSeek logo](https://example.test/deepseek.svg)<h3>deepseek-v4.1-flash-1214</h3>DeepSeekText Generation External DeepSeek flash.](https://developers.cloudflare.com/ai/models/deepseek/deepseek-v4.1-flash-1214/)

[![ByteDance logo](https://example.test/bytedance.svg)<h3>seedream-5.5</h3>ByteDanceText-to-Image Image generator.](https://developers.cloudflare.com/ai/models/bytedance/seedream-5.5/)

[![BAAI logo](https://example.test/baai.svg)<h3>bge-base-en-v1.5</h3>BAAIEmbeddings Text embeddings.](https://developers.cloudflare.com/ai/models/baai/bge-base-en-v1.5/)
`;

function docsResponse(): Response {
  return new Response(DOCS_MARKDOWN, {
    status: 200,
    headers: { "content-type": "text/markdown" },
  });
}

interface Call {
  url: string;
  headers: Headers;
}

function scriptedFetch(handler: (call: Call) => Response | Promise<Response>) {
  const calls: Call[] = [];
  const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const request = input instanceof Request ? input : null;
    const url = request ? request.url : String(input);
    const headers = new Headers(init?.headers ?? request?.headers);
    const call = { url, headers };
    calls.push(call);
    return handler(call);
  }) as typeof fetch;
  return { calls, fetchImpl };
}

// The binding/search row uses a database UUID for `id` and the wire model ID
// (`@cf/...`) for `name`, and native property IDs such as context_window,
// function_calling and vision.
const RECOMMENDED_BINDING_MODEL = {
  id: "c1f2a3b4-5d6e-4f70-8192-a3b4c5d6e7f8",
  name: API_RECOMMENDED_GATEWAY_MODEL,
  description: "DeepSeek chat model.",
  task: { id: "text-generation", name: "Text Generation", description: "Chat" },
  tags: ["text-generation"],
  properties: [
    { property_id: "context_window", value: "1000000" },
    { property_id: "function_calling", value: "true" },
    { property_id: "vision", value: "true" },
    { property_id: "reasoning", value: "true" },
    { property_id: "price", value: "0.10" },
    { property_id: "async_queue", value: "true" },
  ],
};

const LLAMA_BINDING_MODEL = {
  id: "d2e3f4a5-6b7c-4d8e-9f01-b2c3d4e5f6a7",
  name: "@cf/meta/llama-3.3-70b-instruct",
  description: "Text generation model.",
  task: { id: "text-generation", name: "Text Generation", description: "Chat" },
  tags: ["text-generation"],
  properties: [{ property_id: "context_window", value: "24000" }],
};

afterEach(() => {
  setGatewayCatalogFetchForTests(undefined);
});

describe("AI binding capability", () => {
  it("reports the AI Gateway capability and notice from the model-connections response", async () => {
    const available = await api("/api/model/connections");
    expect(available.status).toBe(200);
    const availableBody = (await available.json()) as ApiModelConnectionsResponse;
    expect(availableBody.connections).toHaveLength(5);
    expect(availableBody.capabilities.ai_gateway).toEqual({ available: true });
    expect(isAiBindingConfigured(withAi(aiBinding(() => [])))).toBe(true);

    const missing = await api("/api/model/connections", {}, withoutAi());
    expect(missing.status).toBe(200);
    const missingBody = (await missing.json()) as ApiModelConnectionsResponse;
    expect(missingBody.capabilities.ai_gateway.available).toBe(false);
    expect(missingBody.capabilities.ai_gateway.notice).toMatch(/Worker AI binding/);
    expect(isAiBindingConfigured(withoutAi())).toBe(false);
    expect(aiGatewayCapability(withoutAi()).available).toBe(false);
  });

  it("refuses to load or save AI Gateway data with a clear ai_binding_not_configured error", async () => {
    const { calls, fetchImpl } = scriptedFetch(() => {
      throw new Error("should not fetch without an AI binding");
    });
    setGatewayCatalogFetchForTests(fetchImpl);
    const response = await api(
      "/api/model/connections/ai_gateway/models",
      {},
      withoutAi(),
    );
    expect(response.status).toBe(400);
    const body = (await response.json()) as { error: { code: string; message: string } };
    expect(body.error.code).toBe("ai_binding_not_configured");
    expect(body.error.message).toMatch(/Worker AI binding/);
    expect(body.error.message).toMatch(/Configure an AI binding in Cloudflare/);
    expect(calls).toHaveLength(0);

    const save = await api(
      "/api/model/connections/ai_gateway",
      {
        method: "PUT",
        body: JSON.stringify({ gatewayId: "default", modelId: "openai/gpt-6.2-sol" }),
      },
      withoutAi(),
    );
    expect(save.status).toBe(400);
    expect(((await save.json()) as { error: { code: string } }).error.code).toBe(
      "ai_binding_not_configured",
    );
    await expect(getGatewayModelCatalog(withoutAi())).rejects.toMatchObject({
      code: "ai_binding_not_configured",
      status: 400,
    });
  });
});

describe("Cloudflare AI Gateway live model catalog", () => {
  it("parses text-generation models from the public catalog markdown", () => {
    const models = parseCloudflareModelCatalogMarkdown(DOCS_MARKDOWN);
    expect(models.map((model) => model.id)).toEqual([
      "openai/gpt-6.2-sol",
      "anthropic/claude-sonnet-5-5",
      "@cf/deepseek-ai/deepseek-v4.1-flash-1214",
      "deepseek/deepseek-v4.1-flash-1214",
    ]);
    expect(models[0]).toMatchObject({
      name: "gpt-6.2-sol",
      provider: "OpenAI",
      source: "catalog",
      recommended: false,
    });
    expect(models.find((model) => model.id === API_RECOMMENDED_GATEWAY_MODEL)).toMatchObject({
      provider: "DeepSeek",
      source: "workers_ai",
      recommended: true,
    });
  });

  it("loads Workers AI models from the AI binding, paginates, merges the public catalog, filters and recommends", async () => {
    const modelCalls: ModelCall[] = [];
    const binding = aiBinding((call) => {
      modelCalls.push(call);
      if (call.page === 1) {
        return [
          RECOMMENDED_BINDING_MODEL,
          LLAMA_BINDING_MODEL,
          {
            id: "e3f4a5b6-7c8d-4e9f-a012-c3d4e5f6a7b8",
            name: "@cf/black-forest-labs/flux-1-schnell",
            task: { id: "text-to-image", name: "Text-to-Image", description: "Image" },
            tags: ["text-to-image"],
            properties: [],
          },
          {
            id: "f4a5b6c7-8d9e-4fa0-b123-d4e5f6a7b8c9",
            name: "@cf/baai/bge-base-en-v1.5",
            task: { id: "text-embeddings", name: "Text Embeddings", description: "Embed" },
            tags: ["text-embeddings"],
            properties: [],
          },
        ];
      }
      if (call.page === 2) {
        return [
          {
            id: "a5b6c7d8-9e0f-4a1b-c234-e5f6a7b8c9d0",
            name: "@cf/openai/gpt-oss-120b",
            task: { id: "text-generation", name: "Text Generation", description: "Chat" },
            tags: ["text-generation"],
            properties: [
              { property_id: "context_window", value: "131072" },
              { property_id: "function_calling", value: "true" },
            ],
          },
        ];
      }
      return [];
    });
    const { calls, fetchImpl } = scriptedFetch((call) => {
      if (call.url.includes("api.cloudflare.com")) {
        throw new Error("must not call the account API without a token");
      }
      return docsResponse();
    });
    setGatewayCatalogFetchForTests(fetchImpl);

    const response = await api(
      "/api/model/connections/ai_gateway/models",
      {},
      withAi(binding),
    );
    expect(response.status).toBe(200);
    const text = await response.text();
    const body = JSON.parse(text) as ApiGatewayModelCatalog;
    expect(body.source).toBe("live");
    expect(body.defaultModelId).toBe(API_RECOMMENDED_GATEWAY_MODEL);
    expect(body.recommendedModelId).toBe(API_RECOMMENDED_GATEWAY_MODEL);
    const ids = body.models.map((model) => model.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(ids).toContain(API_RECOMMENDED_GATEWAY_MODEL);
    expect(ids).toContain("@cf/meta/llama-3.3-70b-instruct");
    expect(ids).toContain("@cf/openai/gpt-oss-120b");
    expect(ids).toContain("openai/gpt-6.2-sol");
    expect(ids).toContain("anthropic/claude-sonnet-5-5");
    expect(ids).toContain("deepseek/deepseek-v4.1-flash-1214");
    expect(ids.some((id) => id.includes("flux"))).toBe(false);
    expect(ids.some((id) => id.includes("bge"))).toBe(false);
    expect(ids.some((id) => id.includes("seedream"))).toBe(false);

    const recommended = body.models.find((model) => model.id === API_RECOMMENDED_GATEWAY_MODEL)!;
    expect(recommended).toMatchObject({
      source: "workers_ai",
      provider: "DeepSeek",
      recommended: true,
      contextWindow: 1000000,
      supportsTools: true,
      reasoning: true,
      input: ["text", "image"],
    });
    // The UUID `id` must never leak into the picker; only the wire name does.
    expect(ids.some((id) => id === RECOMMENDED_BINDING_MODEL.id)).toBe(false);
    expect(recommended.maxTokens).toBeUndefined();
    expect(body.models.find((model) => model.id === "@cf/openai/gpt-oss-120b")).toMatchObject({
      source: "workers_ai",
      provider: "openai",
      supportsTools: true,
    });
    expect(body.models.find((model) => model.id === "openai/gpt-6.2-sol")).toMatchObject({
      provider: "OpenAI",
      source: "catalog",
      recommended: false,
    });
    expect(body.models.find((model) => model.id === "@cf/meta/llama-3.3-70b-instruct")).toMatchObject({
      source: "workers_ai",
      supportsTools: false,
      reasoning: false,
    });
    // Workers AI entries sort before third-party catalog entries.
    const lastWorkersIndex = Math.max(
      ...body.models.map((model, index) => (model.source === "workers_ai" ? index : -1)),
    );
    const firstCatalogIndex = body.models.findIndex((model) => model.source === "catalog");
    expect(lastWorkersIndex).toBeLessThan(firstCatalogIndex);

    expect(modelCalls).toEqual([
      { task: "Text Generation", page: 1, per_page: 100 },
      { task: "Text Generation", page: 2, per_page: 100 },
      { task: "Text Generation", page: 3, per_page: 100 },
    ]);
    // Only the public docs page was fetched; no account API and no token.
    expect(calls).toHaveLength(1);
    expect(calls[0]!.url).toBe("https://developers.cloudflare.com/ai/models/");
    expect(calls[0]!.headers.get("authorization")).toBeNull();
    expect(text).not.toContain("@cf/deepseek-ai/deepseek-v4.1-flash-1214?");
  });

  it("picks the first live option without synthesizing the recommended model when absent", async () => {
    const onlyExternal = `[![OpenAI logo](x)<h3>gpt-6.2-sol</h3>OpenAIText Generation Fast.](https://developers.cloudflare.com/ai/models/openai/gpt-6.2-sol/)`;
    setGatewayCatalogFetchForTests(
      (async () => new Response(onlyExternal, { status: 200 })) as typeof fetch,
    );
    const catalog = await getGatewayModelCatalog(
      withAi(
        aiBinding(() => [
          {
            id: "b6c7d8e9-0f1a-4b2c-d345-f6a7b8c9d0e1",
            name: "@cf/meta/llama-3.3-70b-instruct",
            task: { id: "text-generation", name: "Text Generation", description: "Chat" },
            tags: ["text-generation"],
            properties: [{ property_id: "vision", value: "true" }],
          },
        ]),
      ),
    );
    expect(catalog.defaultModelId).toBe("@cf/meta/llama-3.3-70b-instruct");
    expect(catalog.recommendedModelId).toBeNull();
    expect(catalog.models.filter((model) => model.recommended)).toHaveLength(0);
    expect(catalog.models.some((model) => model.id === API_RECOMMENDED_GATEWAY_MODEL)).toBe(false);
  });

  it("returns clear 502 errors with Retry on binding or catalog failure and no fallback", async () => {
    setGatewayCatalogFetchForTests(
      (async () => new Response("down", { status: 500 })) as typeof fetch,
    );
    const bindingFailure = await api(
      "/api/model/connections/ai_gateway/models",
      {},
      withAi(
        aiBinding(() => {
          throw new Error("binding unavailable");
        }),
      ),
    );
    expect(bindingFailure.status).toBe(502);
    const bindingBody = (await bindingFailure.json()) as {
      error: { code: string; message: string };
      models?: unknown;
    };
    expect(bindingBody.error.code).toBe("gateway_catalog_unavailable");
    expect(bindingBody.error.message).toMatch(/Workers AI model list/i);
    expect(bindingBody.models).toBeUndefined();

    const docsFailure = await api(
      "/api/model/connections/ai_gateway/models",
      {},
      withAi(aiBinding(() => [RECOMMENDED_BINDING_MODEL])),
    );
    expect(docsFailure.status).toBe(502);
    const docsText = await docsFailure.text();
    expect(docsText).not.toContain("gpt-6.2-sol");
    expect(docsText).not.toContain("gpt-oss");

    const slow = (async () => ({
      ok: true,
      status: 200,
      text: () => new Promise<string>(() => {}),
    })) as unknown as typeof fetch;
    const startedAt = Date.now();
    await expect(
      getGatewayModelCatalog(withAi(aiBinding(() => [])), {
        fetchImpl: slow,
        timeoutMs: 30,
      }),
    ).rejects.toMatchObject({
      code: "gateway_catalog_unavailable",
      status: 502,
      message: expect.stringMatching(/did not respond in time/i),
    });
    expect(Date.now() - startedAt).toBeLessThan(2000);
  });

  it("times out a stalled AI binding call with the same budget as the public catalog", async () => {
    setGatewayCatalogFetchForTests(
      (async () => docsResponse()) as typeof fetch,
    );
    const stalled = aiBinding(
      () => new Promise<readonly unknown[]>(() => undefined),
    );
    const startedAt = Date.now();
    await expect(
      getGatewayModelCatalog(withAi(stalled), { timeoutMs: 30 }),
    ).rejects.toMatchObject({
      code: "gateway_catalog_unavailable",
      status: 502,
      message: expect.stringMatching(/did not respond in time.*Workers AI model list/i),
    });
    expect(Date.now() - startedAt).toBeLessThan(2000);
  });

  it("keeps manual Gateway and Model IDs saved without any account credential", async () => {
    const customEnv = withAi(aiBinding(() => []));
    const saved = await api(
      "/api/model/connections/ai_gateway",
      {
        method: "PUT",
        body: JSON.stringify({
          gatewayId: "gw-manual",
          modelId: "my-org/custom-model",
        }),
      },
      customEnv,
    );
    expect(saved.status).toBe(200);
    const savedBody = (await saved.json()) as {
      connection: { status: string; config: { gatewayId: string; modelId: string } };
    };
    expect(savedBody.connection.status).toBe("ready");
    expect(savedBody.connection.config).toMatchObject({
      gatewayId: "gw-manual",
      modelId: "my-org/custom-model",
    });

    const read = await api("/api/model/connections/ai_gateway", {}, customEnv);
    expect(read.status).toBe(200);
    const readBody = (await read.json()) as {
      connection: { config: { gatewayId: string; modelId: string } };
    };
    expect(readBody.connection.config).toMatchObject({
      gatewayId: "gw-manual",
      modelId: "my-org/custom-model",
    });
  });
});
