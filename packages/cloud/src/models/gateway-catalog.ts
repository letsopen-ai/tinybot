import {
  API_RECOMMENDED_GATEWAY_MODEL,
  type ApiGatewayInfo,
  type ApiGatewayList,
  type ApiGatewayModel,
  type ApiGatewayModelCatalog,
  type ApiProviderModelInput,
} from "@tinybots/protocol";
import type { Env } from "../env";

const CLOUDFLARE_API_BASE = "https://api.cloudflare.com/client/v4";
const CLOUDFLARE_MODELS_DOCS_URL = "https://developers.cloudflare.com/ai/models/";
const CATALOG_TIMEOUT_MS = 8_000;
const USER_AGENT = "tinybots/0.1.0";
const WORKERS_AI_PER_PAGE = 100;
const WORKERS_AI_MAX_PAGES = 20;

let testFetch: typeof fetch | undefined;

/** Test-only hook so live Cloudflare gateway/model catalog calls can be mocked. */
export function setGatewayCatalogFetchForTests(fetchImpl?: typeof fetch): void {
  testFetch = fetchImpl;
}

function activeFetch(explicit?: typeof fetch): typeof fetch {
  return explicit ?? testFetch ?? fetch;
}

export class GatewayCatalogError extends Error {
  readonly code: string;
  readonly status: number;

  constructor(code: string, message: string, status = 502) {
    super(message);
    this.name = "GatewayCatalogError";
    this.code = code;
    this.status = status;
  }
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function nonEmptyString(value: unknown): string | undefined {
  return typeof value === "string" && value.trim().length > 0 ? value.trim() : undefined;
}

function positiveNumber(value: unknown): number | undefined {
  if (typeof value === "number" && Number.isFinite(value) && value > 0) return Math.floor(value);
  if (typeof value === "string" && value.trim().length > 0) {
    const parsed = Number(value.trim());
    if (Number.isFinite(parsed) && parsed > 0) return Math.floor(parsed);
  }
  return undefined;
}

function stringArray(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  const values: string[] = [];
  for (const entry of value) {
    const direct = nonEmptyString(entry);
    if (direct) {
      values.push(direct.toLowerCase());
      continue;
    }
    const record = asRecord(entry);
    const nested = nonEmptyString(record?.name) ?? nonEmptyString(record?.id);
    if (nested) values.push(nested.toLowerCase());
  }
  return values;
}

function inputModalities(values: readonly string[]): ApiProviderModelInput[] {
  const input: ApiProviderModelInput[] = ["text"];
  if (values.some((value) => value.startsWith("image"))) input.push("image");
  return input;
}

function looksLikeNonChatModel(id: string, name: string): boolean {
  const haystack = `${id} ${name}`.toLowerCase();
  return /(?:^|[/:_\-\s])(image|img|video|audio|tts|speech|transcrib|whisper|embed|embedding|rerank|reranking|classifier|moderation|flux|music|lyria|nano-banana|grok-imagine|seedream|advanced|stable-diffusion|text-to-speech|automatic-speech)(?:$|[/:_\-\s])/.test(
    haystack,
  );
}

async function fetchTextWithTimeout(
  url: string,
  init: RequestInit,
  options: { fetchImpl?: typeof fetch; timeoutMs?: number },
  timeoutMessage: string,
  networkMessage: string,
): Promise<{ response: Response; text: string }> {
  const controller = new AbortController();
  const timer = setTimeout(
    () => controller.abort(),
    options.timeoutMs ?? CATALOG_TIMEOUT_MS,
  );
  try {
    let response: Response;
    try {
      response = await activeFetch(options.fetchImpl)(url, {
        ...init,
        signal: controller.signal,
      });
    } catch {
      throw new GatewayCatalogError(
        "gateway_catalog_unavailable",
        controller.signal.aborted ? timeoutMessage : networkMessage,
      );
    }
    let abortBody: (() => void) | undefined;
    const abortPromise = new Promise<never>((_resolve, reject) => {
      abortBody = () => reject(new Error("catalog_timeout"));
      if (controller.signal.aborted) abortBody();
      else controller.signal.addEventListener("abort", abortBody, { once: true });
    });
    let text: string;
    try {
      text = await Promise.race([response.text(), abortPromise]);
    } catch {
      throw new GatewayCatalogError(
        "gateway_catalog_unavailable",
        controller.signal.aborted ? timeoutMessage : networkMessage,
      );
    } finally {
      if (abortBody) controller.signal.removeEventListener("abort", abortBody);
    }
    return { response, text };
  } finally {
    clearTimeout(timer);
  }
}

interface GatewayCredentials {
  accountId: string;
  token: string;
}

function gatewayCredentials(env: Env): GatewayCredentials {
  const accountId = env.CLOUDFLARE_ACCOUNT_ID?.trim() ?? "";
  const token = env.CLOUDFLARE_API_TOKEN?.trim() ?? "";
  if (!accountId || !token) {
    throw new GatewayCatalogError(
      "cloudflare_api_not_configured",
      "Set CLOUDFLARE_ACCOUNT_ID and CLOUDFLARE_API_TOKEN to load live Cloudflare AI Gateway data. You can still enter a Gateway ID and Model ID manually.",
      400,
    );
  }
  return { accountId, token };
}

async function cloudflareJson(
  url: string,
  token: string,
  options: { fetchImpl?: typeof fetch; timeoutMs?: number },
  label: string,
): Promise<unknown> {
  const { response, text } = await fetchTextWithTimeout(
    url,
    {
      method: "GET",
      headers: {
        authorization: `Bearer ${token}`,
        accept: "application/json",
        "user-agent": USER_AGENT,
      },
      redirect: "manual",
    },
    options,
    `Cloudflare did not respond in time while loading ${label}. Try again.`,
    `Could not reach Cloudflare for ${label}. Try again.`,
  );
  if (!response.ok) {
    const permissionHint =
      response.status === 401 || response.status === 403
        ? " Check CLOUDFLARE_API_TOKEN permissions and try again."
        : " Try again.";
    throw new GatewayCatalogError(
      "gateway_catalog_unavailable",
      `Cloudflare rejected the ${label} request (HTTP ${response.status}).${permissionHint}`,
    );
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new GatewayCatalogError(
      "gateway_catalog_unavailable",
      `Cloudflare returned an unreadable ${label} response. Try again.`,
    );
  }
  const root = asRecord(parsed);
  if (root && root.success === false) {
    throw new GatewayCatalogError(
      "gateway_catalog_unavailable",
      `Cloudflare could not load ${label}. Check CLOUDFLARE_API_TOKEN permissions and try again.`,
    );
  }
  return parsed;
}

export interface GatewayCatalogOptions {
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
}

/** Lists live AI Gateways for the configured Cloudflare account. */
export async function getGatewayList(
  env: Env,
  options: GatewayCatalogOptions = {},
): Promise<ApiGatewayList> {
  const { accountId, token } = gatewayCredentials(env);
  const url = `${CLOUDFLARE_API_BASE}/accounts/${encodeURIComponent(accountId)}/ai-gateway/gateways?per_page=50`;
  const parsed = await cloudflareJson(url, token, options, "the live AI Gateway list");
  const root = asRecord(parsed);
  const list = root?.result;
  if (!Array.isArray(list)) {
    throw new GatewayCatalogError(
      "gateway_catalog_unavailable",
      "Cloudflare returned an unreadable AI Gateway list. Try again.",
    );
  }
  const seen = new Set<string>();
  const gateways: ApiGatewayInfo[] = [];
  for (const entry of list) {
    const item = asRecord(entry);
    if (!item) continue;
    const id = nonEmptyString(item.id);
    if (!id || seen.has(id)) continue;
    seen.add(id);
    gateways.push({ id, name: nonEmptyString(item.name) ?? id });
  }
  return { gateways, source: "live", status: "ok" };
}

/** Parses the Cloudflare public model catalog markdown page. */
export function parseCloudflareModelCatalogMarkdown(markdown: string): ApiGatewayModel[] {
  const pattern =
    /<h3>([^<]+)<\/h3>([^\n]*?)\]\((https:\/\/developers\.cloudflare\.com\/ai\/models\/[^)\s]+\/)\)/g;
  const categories = [
    "Automatic Speech Recognition",
    "Text-to-Speech",
    "Text-to-Image",
    "Text-to-Video",
    "Image-to-Text",
    "Image-to-Image",
    "Image-to-Video",
    "Text Generation",
    "Translation",
    "Embeddings",
    "Reranking",
  ] as const;
  const seen = new Set<string>();
  const models: ApiGatewayModel[] = [];
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(markdown)) !== null) {
    const title = match[1]!.trim();
    const inner = match[2]!;
    const rawUrl = match[3]!;
    let path = "";
    try {
      path = new URL(rawUrl).pathname;
    } catch {
      continue;
    }
    const prefix = "/ai/models/";
    if (!path.startsWith(prefix)) continue;
    const id = decodeURIComponent(path.slice(prefix.length).replace(/\/+$/, ""));
    if (!id || seen.has(id)) continue;

    let earliest = Number.POSITIVE_INFINITY;
    let category = "";
    for (const candidate of categories) {
      const index = inner.indexOf(candidate);
      if (index !== -1 && index < earliest) {
        earliest = index;
        category = candidate;
      }
    }
    if (category !== "Text Generation") continue;
    if (looksLikeNonChatModel(id, title)) continue;

    const providerFromText = inner.slice(0, earliest).trim();
    const providerFromPath = id.startsWith("@cf/")
      ? id.split("/")[1] ?? "Workers AI"
      : id.split("/")[0] ?? "Cloudflare";
    const provider = providerFromText || providerFromPath;
    const source: ApiGatewayModel["source"] = id.startsWith("@cf/") ? "workers_ai" : "catalog";
    seen.add(id);
    models.push({
      id,
      name: title,
      provider,
      source,
      recommended: id === API_RECOMMENDED_GATEWAY_MODEL,
    });
  }
  return models;
}

interface WorkersAiPage {
  rawModels: Record<string, unknown>[];
  totalPages?: number;
}

function parseWorkersAiPage(raw: unknown): WorkersAiPage {
  const root = asRecord(raw);
  if (!root) {
    throw new GatewayCatalogError(
      "gateway_catalog_unavailable",
      "Cloudflare returned an unreadable Workers AI model list. Try again.",
    );
  }
  // The standard envelope uses `result` (+ `result_info`), while the
  // `format=openrouter` marketplace response is just `{ data: [...] }`.
  let list: unknown;
  if (Array.isArray(root.data)) {
    list = root.data;
  } else if (Array.isArray(root.result)) {
    list = root.result;
  } else {
    const nested = asRecord(root.result);
    if (Array.isArray(nested?.data)) list = nested.data;
    else if (Array.isArray(nested?.result)) list = nested.result;
  }
  if (!Array.isArray(list)) {
    throw new GatewayCatalogError(
      "gateway_catalog_unavailable",
      "Cloudflare returned an unreadable Workers AI model list. Try again.",
    );
  }
  const info = asRecord(root.result_info) ?? asRecord(asRecord(root.result)?.result_info);
  const totalPages =
    positiveNumber(info?.total_pages) ?? positiveNumber(info?.totalPages);
  return {
    rawModels: list
      .map((entry) => asRecord(entry))
      .filter((entry): entry is Record<string, unknown> => entry !== null),
    ...(totalPages !== undefined ? { totalPages } : {}),
  };
}

function normalizeWorkersAiModel(
  item: Record<string, unknown>,
): ApiGatewayModel | null {
  const rawId = nonEmptyString(item.id) ?? nonEmptyString(item.name);
  if (!rawId) return null;
  const id = rawId;
  const name = nonEmptyString(item.name) ?? id;
  const taskRecord = asRecord(item.task);
  const task = nonEmptyString(taskRecord?.name) ?? nonEmptyString(item.task);
  if (task && !/text\s*generation|chat/i.test(task)) return null;

  const architecture = asRecord(item.architecture);
  const modalities = asRecord(item.modalities);
  const outputs = stringArray(
    architecture?.output_modalities ?? item.output_modalities ?? modalities?.output,
  );
  if (outputs.length > 0 && !outputs.every((value) => value === "text")) return null;
  const inputs = stringArray(
    architecture?.input_modalities ?? item.input_modalities ?? modalities?.input,
  );
  if (inputs.length > 0 && !inputs.includes("text")) return null;
  if (looksLikeNonChatModel(id, name)) return null;

  const topProvider = asRecord(item.top_provider);
  const limit = asRecord(item.limit);
  const contextWindow =
    positiveNumber(item.context_length) ??
    positiveNumber(architecture?.context_length) ??
    positiveNumber(topProvider?.context_length) ??
    positiveNumber(limit?.context);
  const maxTokens =
    positiveNumber(topProvider?.max_completion_tokens) ??
    positiveNumber(item.max_output_tokens) ??
    positiveNumber(item.max_output_length) ??
    positiveNumber(limit?.output);
  const parameters = stringArray(item.supported_parameters);
  const features = stringArray(item.supported_features);
  const tools = asRecord(asRecord(item.capabilities)?.tools);
  const supportsTools =
    parameters.includes("tools") ||
    features.some((feature) => feature === "tools" || feature === "function_calling" || feature === "tool_calling") ||
    tools?.supported === true ||
    item.supports_tools === true;
  const provider =
    nonEmptyString(item.provider) ??
    (id.startsWith("@cf/") ? id.split("/")[1] ?? "Workers AI" : id.split("/")[0] ?? "Cloudflare");

  return {
    id,
    name,
    provider,
    source: "workers_ai",
    recommended: id === API_RECOMMENDED_GATEWAY_MODEL,
    ...(contextWindow !== undefined ? { contextWindow } : {}),
    ...(maxTokens !== undefined ? { maxTokens } : {}),
    input: inputModalities(inputs),
    supportsTools,
  };
}

async function fetchWorkersAiModels(
  credentials: GatewayCredentials,
  options: GatewayCatalogOptions,
): Promise<ApiGatewayModel[]> {
  const models: ApiGatewayModel[] = [];
  const seenRaw = new Set<string>();
  for (let page = 1; page <= WORKERS_AI_MAX_PAGES; page += 1) {
    const url =
      `${CLOUDFLARE_API_BASE}/accounts/${encodeURIComponent(credentials.accountId)}/ai/models/search` +
      `?format=openrouter&page=${page}&per_page=${WORKERS_AI_PER_PAGE}`;
    const parsed = await cloudflareJson(
      url,
      credentials.token,
      options,
      "the live Workers AI model list",
    );
    const { rawModels, totalPages } = parseWorkersAiPage(parsed);
    if (rawModels.length === 0) break;
    let newRawModels = 0;
    for (const rawModel of rawModels) {
      const key =
        nonEmptyString(rawModel.id) ??
        nonEmptyString(rawModel.name) ??
        JSON.stringify(rawModel);
      if (seenRaw.has(key)) continue;
      seenRaw.add(key);
      newRawModels += 1;
      const model = normalizeWorkersAiModel(rawModel);
      if (model) models.push(model);
    }
    if (totalPages !== undefined) {
      if (page >= totalPages) break;
    } else if (newRawModels === 0) {
      // Marketplace responses have no result_info. Keep paging until an empty
      // page or a page with no unseen models to avoid duplicate/looping data.
      break;
    }
  }
  return models;
}

async function fetchCatalogModels(
  options: GatewayCatalogOptions,
): Promise<ApiGatewayModel[]> {
  const { response, text } = await fetchTextWithTimeout(
    CLOUDFLARE_MODELS_DOCS_URL,
    {
      method: "GET",
      headers: {
        accept: "text/markdown",
        "user-agent": USER_AGENT,
      },
      redirect: "follow",
    },
    options,
    "Cloudflare did not respond in time while loading the live model catalog. Try again.",
    "Could not reach Cloudflare for the live model catalog. Try again.",
  );
  if (!response.ok) {
    throw new GatewayCatalogError(
      "gateway_catalog_unavailable",
      `Cloudflare could not load the live model catalog (HTTP ${response.status}). Try again.`,
    );
  }
  const models = parseCloudflareModelCatalogMarkdown(text);
  if (models.length === 0) {
    throw new GatewayCatalogError(
      "gateway_catalog_unavailable",
      "Cloudflare returned no available AI Gateway catalog models. Try again.",
    );
  }
  return models;
}

function mergeModels(
  catalogModels: ApiGatewayModel[],
  workersAiModels: ApiGatewayModel[],
): ApiGatewayModel[] {
  const byId = new Map<string, ApiGatewayModel>();
  for (const model of catalogModels) byId.set(model.id, model);
  for (const model of workersAiModels) {
    const existing = byId.get(model.id);
    if (!existing) {
      byId.set(model.id, model);
      continue;
    }
    byId.set(model.id, {
      ...existing,
      ...model,
      name: existing.name || model.name,
      provider: existing.provider || model.provider,
      source: "workers_ai",
      recommended: model.id === API_RECOMMENDED_GATEWAY_MODEL,
      ...(model.contextWindow ?? existing.contextWindow
        ? { contextWindow: model.contextWindow ?? existing.contextWindow }
        : {}),
      ...(model.maxTokens ?? existing.maxTokens
        ? { maxTokens: model.maxTokens ?? existing.maxTokens }
        : {}),
      input: model.input ?? existing.input,
      supportsTools: model.supportsTools ?? existing.supportsTools,
    });
  }
  const list = [...byId.values()];
  return list
    .map((model, index) => ({ model, index }))
    .sort((a, b) => {
      if (a.model.recommended !== b.model.recommended) return a.model.recommended ? -1 : 1;
      const aWorkers = a.model.source === "workers_ai" ? 0 : 1;
      const bWorkers = b.model.source === "workers_ai" ? 0 : 1;
      if (aWorkers !== bWorkers) return aWorkers - bWorkers;
      return a.index - b.index;
    })
    .map(({ model }) => model);
}

/**
 * Loads live AI Gateway-callable models from the public Cloudflare model
 * catalog and, when account credentials are configured, the live Workers AI
 * model search API. There is no bundled fallback list.
 */
export async function getGatewayModelCatalog(
  env: Env,
  options: GatewayCatalogOptions = {},
): Promise<ApiGatewayModelCatalog> {
  const accountId = env.CLOUDFLARE_ACCOUNT_ID?.trim() ?? "";
  const token = env.CLOUDFLARE_API_TOKEN?.trim() ?? "";
  const hasCredentials = Boolean(accountId && token);
  const [catalogModels, workersAiModels] = await Promise.all([
    fetchCatalogModels(options),
    hasCredentials
      ? fetchWorkersAiModels({ accountId, token }, options)
      : Promise.resolve<ApiGatewayModel[]>([]),
  ]);
  const models = mergeModels(catalogModels, workersAiModels);
  if (models.length === 0) {
    throw new GatewayCatalogError(
      "gateway_catalog_unavailable",
      "Cloudflare returned no available AI Gateway chat models. Try again.",
    );
  }
  const recommendedPresent = models.some((model) => model.recommended);
  const defaultModelId = recommendedPresent
    ? API_RECOMMENDED_GATEWAY_MODEL
    : models[0]?.id ?? "";
  return {
    models,
    defaultModelId,
    recommendedModelId: recommendedPresent ? API_RECOMMENDED_GATEWAY_MODEL : null,
    source: "live",
    status: "ok",
  };
}
