import { afterEach, describe, expect, it } from "vitest";
import { createExecutionContext, env } from "cloudflare:test";
import { API_RECOMMENDED_GATEWAY_MODEL, type ApiGatewayList, type ApiGatewayModelCatalog } from "@tinybots/protocol";
import { handleApi } from "../src/api/index";
import type { Env } from "../src/env";
import {
  getGatewayList,
  getGatewayModelCatalog,
  parseCloudflareModelCatalogMarkdown,
  setGatewayCatalogFetchForTests,
} from "../src/models/gateway-catalog";

const ACCOUNT = "acct_gateway_test";
const TOKEN = ["cf", "api", "token", "secret"].join("-");

function withCloudflare(overrides: Partial<Env> = {}): Env {
  return {
    ...(env as unknown as Env),
    CLOUDFLARE_ACCOUNT_ID: ACCOUNT,
    CLOUDFLARE_API_TOKEN: TOKEN,
    ...overrides,
  } as Env;
}

function withoutCloudflare(): Env {
  const custom = {
    ...(env as unknown as Env),
    CLOUDFLARE_ACCOUNT_ID: undefined,
    CLOUDFLARE_API_TOKEN: undefined,
  } as Env;
  return custom;
}

async function api(
  path: string,
  init: RequestInit = {},
  customEnv: Env = withCloudflare(),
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

function workersAiPage(models: unknown[], totalPages: number): Response {
  return Response.json({
    success: true,
    result: models,
    result_info: { page: 1, per_page: 100, total_pages: totalPages },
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

afterEach(() => {
  setGatewayCatalogFetchForTests(undefined);
});

describe("Cloudflare AI Gateway live gateways", () => {
  it("lists live gateways with bearer auth and never returns the API token", async () => {
    const { calls, fetchImpl } = scriptedFetch(() =>
      Response.json({
        success: true,
        result: [
          { id: "gw_default", name: "Default Gateway" },
          { id: "gw_lab" },
          { id: "gw_default", name: "Duplicate" },
        ],
      }),
    );
    setGatewayCatalogFetchForTests(fetchImpl);
    const response = await api("/api/model/connections/ai_gateway/gateways");
    expect(response.status).toBe(200);
    const text = await response.text();
    expect(text).not.toContain(TOKEN);
    const body = JSON.parse(text) as ApiGatewayList;
    expect(body.source).toBe("live");
    expect(body.status).toBe("ok");
    expect(body.gateways).toEqual([
      { id: "gw_default", name: "Default Gateway" },
      { id: "gw_lab", name: "gw_lab" },
    ]);
    expect(calls).toHaveLength(1);
    expect(calls[0]!.url).toBe(
      `https://api.cloudflare.com/client/v4/accounts/${ACCOUNT}/ai-gateway/gateways?per_page=50`,
    );
    expect(calls[0]!.headers.get("authorization")).toBe(`Bearer ${TOKEN}`);
  });

  it("returns a clear error when Cloudflare credentials are absent", async () => {
    const { calls, fetchImpl } = scriptedFetch(() => {
      throw new Error("should not fetch");
    });
    setGatewayCatalogFetchForTests(fetchImpl);
    const response = await api(
      "/api/model/connections/ai_gateway/gateways",
      {},
      withoutCloudflare(),
    );
    expect(response.status).toBe(400);
    const body = (await response.json()) as { error: { code: string; message: string } };
    expect(body.error.code).toBe("cloudflare_api_not_configured");
    expect(body.error.message).toMatch(/CLOUDFLARE_ACCOUNT_ID/);
    expect(body.error.message).toMatch(/CLOUDFLARE_API_TOKEN/);
    expect(calls).toHaveLength(0);

    await expect(getGatewayList(withoutCloudflare())).rejects.toMatchObject({
      code: "cloudflare_api_not_configured",
      status: 400,
    });
  });

  it("maps Cloudflare HTTP and network failures to clear 502 errors without leaking tokens", async () => {
    const rejected = scriptedFetch(() =>
      Response.json({ success: false, errors: [{ message: "forbidden" }] }, { status: 403 }),
    );
    setGatewayCatalogFetchForTests(rejected.fetchImpl);
    const response = await api("/api/model/connections/ai_gateway/gateways");
    expect(response.status).toBe(502);
    const text = await response.text();
    expect(text).not.toContain(TOKEN);
    const body = JSON.parse(text) as { error: { code: string; message: string } };
    expect(body.error.code).toBe("gateway_catalog_unavailable");
    expect(body.error.message).toMatch(/HTTP 403/);
    expect(body.error.message).toMatch(/CLOUDFLARE_API_TOKEN/);

    setGatewayCatalogFetchForTests((async () => {
      throw new Error(`network down ${TOKEN}`);
    }) as typeof fetch);
    const offline = await api("/api/model/connections/ai_gateway/gateways");
    expect(offline.status).toBe(502);
    const offlineText = await offline.text();
    expect(offlineText).not.toContain(TOKEN);
    expect(offlineText).toMatch(/Could not reach Cloudflare/i);
  });

  it("returns no hardcoded gateway choices on failure", async () => {
    const failing = (async () => new Response("down", { status: 503 })) as typeof fetch;
    setGatewayCatalogFetchForTests(failing);
    const text = await (await api("/api/model/connections/ai_gateway/gateways")).text();
    expect(text).not.toContain("sample-main");
    expect(text).not.toContain("sample-lab");
    expect(text).not.toContain("default");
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

  it("combines paginated live Workers AI models and public catalog models, dedupe and filters text chat", async () => {
    const { calls, fetchImpl } = scriptedFetch((call) => {
      if (call.url.includes("/ai/models/search")) {
        const page = new URL(call.url).searchParams.get("page");
        if (page === "1") {
          return workersAiPage(
            [
              {
                id: "@cf/deepseek-ai/deepseek-v4.1-flash-1214",
                name: "DeepSeek V4.1 Flash 1214",
                architecture: {
                  input_modalities: ["text", "image"],
                  output_modalities: ["text"],
                },
                context_length: 1000000,
                top_provider: { max_completion_tokens: 384000 },
                supported_parameters: ["tools"],
                supported_features: ["tools"],
              },
              {
                id: "@cf/meta/llama-3.3-70b-instruct",
                name: "Llama 3.3 70B Instruct",
                architecture: { input_modalities: ["text"], output_modalities: ["text"] },
                context_length: 24000,
                supported_parameters: ["temperature"],
              },
              {
                id: "@cf/black-forest-labs/flux-1-schnell",
                name: "Flux 1 Schnell",
                architecture: { input_modalities: ["text"], output_modalities: ["image"] },
              },
              {
                id: "@cf/baai/bge-base-en-v1.5",
                name: "BGE Base",
                task: { name: "Text Embeddings" },
                architecture: { input_modalities: ["text"], output_modalities: ["embedding"] },
              },
            ],
            2,
          );
        }
        return workersAiPage(
          [
            {
              id: "@cf/openai/gpt-oss-120b",
              name: "GPT OSS 120B",
              architecture: { input_modalities: ["text"], output_modalities: ["text"] },
              context_length: 131072,
              supported_parameters: ["tools"],
            },
          ],
          2,
        );
      }
      return docsResponse();
    });
    setGatewayCatalogFetchForTests(fetchImpl);

    const response = await api("/api/model/connections/ai_gateway/models");
    expect(response.status).toBe(200);
    const text = await response.text();
    expect(text).not.toContain(TOKEN);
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
      recommended: true,
      contextWindow: 1000000,
      maxTokens: 384000,
      supportsTools: true,
      input: ["text", "image"],
    });
    expect(body.models.find((model) => model.id === "openai/gpt-6.2-sol")).toMatchObject({
      provider: "OpenAI",
      source: "catalog",
      recommended: false,
    });
    expect(body.models.find((model) => model.id === "@cf/meta/llama-3.3-70b-instruct")).toMatchObject({
      source: "workers_ai",
      supportsTools: false,
    });
    expect(body.models.filter((model) => model.recommended)).toHaveLength(1);

    const workersCalls = calls.filter((call) => call.url.includes("/ai/models/search"));
    expect(workersCalls).toHaveLength(2);
    expect(workersCalls[0]!.url).toBe(
      `https://api.cloudflare.com/client/v4/accounts/${ACCOUNT}/ai/models/search?format=openrouter&page=1&per_page=100`,
    );
    expect(workersCalls[1]!.url).toContain("page=2");
    for (const call of workersCalls) {
      expect(call.headers.get("authorization")).toBe(`Bearer ${TOKEN}`);
    }
    const docsCall = calls.find((call) => call.url.includes("developers.cloudflare.com"))!;
    expect(docsCall.url).toBe("https://developers.cloudflare.com/ai/models/");
    expect(docsCall.headers.get("accept")).toBe("text/markdown");
    expect(docsCall.headers.get("authorization")).toBeNull();
  });

  it("accepts the real format=openrouter marketplace { data } shape and paginates without result_info", async () => {
    const { calls, fetchImpl } = scriptedFetch((call) => {
      if (call.url.includes("/ai/models/search")) {
        const page = new URL(call.url).searchParams.get("page");
        if (page === "1") {
          return Response.json({
            data: [
              {
                id: "@cf/deepseek-ai/deepseek-v4.1-flash-1214",
                name: "Deepseek: DeepSeek V4.1 Flash 1214",
                input_modalities: ["text", "image"],
                output_modalities: ["text"],
                context_length: 1000000,
                max_output_length: 384000,
                supported_features: ["tools", "reasoning"],
                openrouter: { slug: "cloudflare/deepseek/deepseek-v4.1-flash-1214" },
              },
            ],
          });
        }
        if (page === "2") {
          return Response.json({
            data: [
              {
                id: "@cf/meta/llama-3.3-70b-instruct",
                name: "Meta: Llama 3.3 70B Instruct",
                input_modalities: ["text"],
                output_modalities: ["text"],
                context_length: 24000,
                max_output_length: 8000,
                supported_features: ["tools"],
              },
              {
                id: "@cf/black-forest-labs/flux-1-schnell",
                name: "Black Forest Labs: Flux 1 Schnell",
                input_modalities: ["text"],
                output_modalities: ["image"],
                context_length: 8000,
              },
            ],
          });
        }
        return Response.json({ data: [] });
      }
      return docsResponse();
    });
    setGatewayCatalogFetchForTests(fetchImpl);
    const response = await api("/api/model/connections/ai_gateway/models");
    expect(response.status).toBe(200);
    const body = (await response.json()) as ApiGatewayModelCatalog;
    expect(body.defaultModelId).toBe(API_RECOMMENDED_GATEWAY_MODEL);
    expect(body.recommendedModelId).toBe(API_RECOMMENDED_GATEWAY_MODEL);
    const deepseek = body.models.find((model) => model.id === API_RECOMMENDED_GATEWAY_MODEL)!;
    expect(deepseek).toMatchObject({
      source: "workers_ai",
      recommended: true,
      contextWindow: 1000000,
      maxTokens: 384000,
      supportsTools: true,
      input: ["text", "image"],
    });
    const llama = body.models.find((model) => model.id === "@cf/meta/llama-3.3-70b-instruct")!;
    expect(llama).toMatchObject({ source: "workers_ai", supportsTools: true });
    expect(body.models.some((model) => model.id.includes("flux"))).toBe(false);
    const workersCalls = calls.filter((call) => call.url.includes("/ai/models/search"));
    expect(workersCalls.map((call) => new URL(call.url).searchParams.get("page"))).toEqual([
      "1",
      "2",
      "3",
    ]);
  });

  it("loads public catalog models without a token and does not call the authenticated API", async () => {
    const { calls, fetchImpl } = scriptedFetch((call) => {
      if (call.url.includes("api.cloudflare.com")) throw new Error("should not use token API");
      return docsResponse();
    });
    setGatewayCatalogFetchForTests(fetchImpl);
    const response = await api(
      "/api/model/connections/ai_gateway/models",
      {},
      withoutCloudflare(),
    );
    expect(response.status).toBe(200);
    const body = (await response.json()) as ApiGatewayModelCatalog;
    expect(calls).toHaveLength(1);
    expect(calls[0]!.url).toBe("https://developers.cloudflare.com/ai/models/");
    expect(calls[0]!.headers.get("authorization")).toBeNull();
    expect(body.defaultModelId).toBe(API_RECOMMENDED_GATEWAY_MODEL);
    expect(body.models.find((model) => model.id === API_RECOMMENDED_GATEWAY_MODEL)).toMatchObject({
      source: "workers_ai",
      recommended: true,
    });
    expect(body.models.some((model) => model.id === "openai/gpt-6.2-sol")).toBe(true);
  });

  it("picks the first live option without synthesizing the recommended model when absent", async () => {
    const onlyExternal = `[![OpenAI logo](x)<h3>gpt-6.2-sol</h3>OpenAIText Generation Fast.](https://developers.cloudflare.com/ai/models/openai/gpt-6.2-sol/)`;
    setGatewayCatalogFetchForTests(
      (async () => new Response(onlyExternal, { status: 200 })) as typeof fetch,
    );
    const catalog = await getGatewayModelCatalog(withoutCloudflare());
    expect(catalog.defaultModelId).toBe("openai/gpt-6.2-sol");
    expect(catalog.recommendedModelId).toBeNull();
    expect(catalog.models.map((model) => model.id)).toEqual(["openai/gpt-6.2-sol"]);
    expect(catalog.models.filter((model) => model.recommended)).toHaveLength(0);
    expect(catalog.models.some((model) => model.id === API_RECOMMENDED_GATEWAY_MODEL)).toBe(false);
  });

  it("returns clear 502 errors on catalog or Workers AI failure and timeout", async () => {
    setGatewayCatalogFetchForTests(
      (async (input: RequestInfo | URL) => {
        const url = input instanceof Request ? input.url : String(input);
        if (url.includes("api.cloudflare.com")) {
          return Response.json({ success: false }, { status: 500 });
        }
        return docsResponse();
      }) as typeof fetch,
    );
    const failedModels = await api("/api/model/connections/ai_gateway/models");
    expect(failedModels.status).toBe(502);
    const failedBody = (await failedModels.json()) as {
      error: { code: string; message: string };
      models?: unknown;
    };
    expect(failedBody.error.code).toBe("gateway_catalog_unavailable");
    expect(failedBody.error.message).toMatch(/Workers AI model list/i);
    expect(failedBody.models).toBeUndefined();

    setGatewayCatalogFetchForTests(
      (async () => new Response("down", { status: 500 })) as typeof fetch,
    );
    const failedDocs = await api(
      "/api/model/connections/ai_gateway/models",
      {},
      withoutCloudflare(),
    );
    expect(failedDocs.status).toBe(502);
    const failedDocsText = await failedDocs.text();
    expect(failedDocsText).not.toContain("gpt-6.2-sol");
    expect(failedDocsText).not.toContain("sample-main");

    const slow = (async () => ({
      ok: true,
      status: 200,
      text: () => new Promise<string>(() => {}),
    })) as unknown as typeof fetch;
    const startedAt = Date.now();
    await expect(
      getGatewayModelCatalog(withoutCloudflare(), { fetchImpl: slow, timeoutMs: 30 }),
    ).rejects.toMatchObject({
      code: "gateway_catalog_unavailable",
      status: 502,
      message: expect.stringMatching(/did not respond in time/i),
    });
    expect(Date.now() - startedAt).toBeLessThan(2000);
  });

});
