import {
  API_RECOMMENDED_GATEWAY_MODEL,
  type ApiGatewayInfo,
  type ApiGatewayList,
  type ApiGatewayModel,
  type ApiGatewayModelCatalog,
  type ApiModelConnectionCapability,
  type ApiProviderModelInput,
} from "@tinybots/protocol";
import type { Env } from "../env";

const CLOUDFLARE_API_BASE = "https://api.cloudflare.com/client/v4";
const CLOUDFLARE_MODELS_DOCS_URL = "https://developers.cloudflare.com/ai/models/";
const CATALOG_TIMEOUT_MS = 8_000;
const USER_AGENT = "tinybots/0.1.0";
const WORKERS_AI_TASK = "Text Generation";
const WORKERS_AI_PER_PAGE = 100;
const WORKERS_AI_MAX_PAGES = 20;

export const AI_GATEWAY_BINDING_NOTICE =
  "Cloudflare AI Gateway needs the Worker AI binding. Configure an AI binding in Cloudflare.";

let testFetch: typeof fetch | undefined;

/** Test-only hook so the live public Cloudflare model catalog can be mocked. */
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

/**
 * The subset of the AI binding used to list Workers AI models. The binding's
 * `models()` method needs no API token or account ID.
 */
export interface AiModelsBinding {
  models(params?: {
    author?: string;
    hide_experimental?: boolean;
    page?: number;
    per_page?: number;
    search?: string;
    source?: number;
    task?: string;
  }): Promise<readonly unknown[]>;
}

/** Returns the Worker AI binding when it is configured. */
export function aiBinding(env: Env): AiModelsBinding | null {
  const candidate = env.AI as unknown as Partial<AiModelsBinding> | undefined;
  if (!candidate || typeof candidate.models !== "function") return null;
  return candidate as AiModelsBinding;
}

/** True when this Worker deployment has an AI binding. */
export function isAiBindingConfigured(env: Env): boolean {
  return aiBinding(env) !== null;
}

/** Capability flag for the model-connections response. */
export function aiGatewayCapability(env: Env): ApiModelConnectionCapability {
  const defaultGatewayId = env.AI_GATEWAY_ID?.trim() || "default";
  return isAiBindingConfigured(env)
    ? { available: true, defaultGatewayId }
    : { available: false, notice: AI_GATEWAY_BINDING_NOTICE, defaultGatewayId };
}

export function aiBindingNotConfiguredError(): GatewayCatalogError {
  return new GatewayCatalogError(
    "ai_binding_not_configured",
    AI_GATEWAY_BINDING_NOTICE,
    400,
  );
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
  const entries = Array.isArray(value)
    ? value
    : typeof value === "string"
      ? [value]
      : [];
  const values: string[] = [];
  for (const entry of entries) {
    const direct = nonEmptyString(entry);
    if (direct) {
      for (const part of direct.split(",")) {
        const cleaned = part.trim().toLowerCase();
        if (cleaned) values.push(cleaned);
      }
      continue;
    }
    const record = asRecord(entry);
    const nested = nonEmptyString(record?.name) ?? nonEmptyString(record?.id);
    if (nested) values.push(nested.toLowerCase());
  }
  return values;
}

/**
 * Workers AI model search returns metadata as `{ property_id, value }[]`.
 * Flatten it into a record so both binding and search-API shapes normalize.
 */
function propertiesRecord(value: unknown): Record<string, unknown> {
  const record = asRecord(value);
  if (record) return record;
  if (!Array.isArray(value)) return {};
  const flattened: Record<string, unknown> = {};
  for (const entry of value) {
    const item = asRecord(entry);
    const id = nonEmptyString(item?.property_id) ?? nonEmptyString(item?.id);
    if (!id) continue;
    flattened[id] = item?.value;
  }
  return flattened;
}

function isTruthy(value: unknown): boolean {
  if (value === true) return true;
  if (typeof value === "string") return value.trim().toLowerCase() === "true";
  return false;
}

function inputModalities(
  values: readonly string[],
  hasVision = false,
): ApiProviderModelInput[] {
  const input: ApiProviderModelInput[] = ["text"];
  if (hasVision || values.some((value) => value.startsWith("image") || value.includes("vision"))) {
    input.push("image");
  }
  return input;
}

async function withCatalogTimeout<T>(
  promise: Promise<T>,
  timeoutMs: number,
  message: string,
): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(
      () => reject(new GatewayCatalogError("gateway_catalog_unavailable", message)),
      timeoutMs,
    );
  });
  try {
    return await Promise.race([promise, timeout]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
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

export interface GatewayCatalogOptions {
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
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
      "Live AI Gateway name discovery needs the optional CLOUDFLARE_ACCOUNT_ID and CLOUDFLARE_API_TOKEN. The default gateway or a manual Gateway ID still works.",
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

/**
 * Lists live AI Gateway names for the configured Cloudflare account. The
 * optional API token is only sent to api.cloudflare.com here and never returned.
 */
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

function normalizeWorkersAiModel(
  item: Record<string, unknown>,
): ApiGatewayModel | null {
  // The binding/search row uses a database UUID for `id` and the wire model
  // ID (`@cf/...`) for `name`. Saved model IDs and dedupe must use the name.
  const rawId = nonEmptyString(item.name) ?? nonEmptyString(item.id);
  if (!rawId) return null;
  const id = rawId;
  const name = nonEmptyString(item.name) ?? id;
  const taskRecord = asRecord(item.task);
  const task = nonEmptyString(taskRecord?.name) ?? nonEmptyString(item.task);
  if (task && !/text\s*generation|chat/i.test(task)) return null;

  const tags = stringArray(item.tags);
  const tagHaystack = tags.join(" ");
  if (/text\s*embeddings|text-to-image|text-to-video|text-to-speech|automatic speech/i.test(tagHaystack)) {
    return null;
  }

  const properties = propertiesRecord(item.properties);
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
  if (looksLikeNonChatModel(id, `${name} ${tagHaystack}`)) return null;

  const topProvider = asRecord(item.top_provider);
  const limit = asRecord(item.limit);
  const contextWindow =
    positiveNumber(item.context_length) ??
    positiveNumber(architecture?.context_length) ??
    positiveNumber(topProvider?.context_length) ??
    positiveNumber(limit?.context) ??
    positiveNumber(properties.context_window);
  const maxTokens =
    positiveNumber(topProvider?.max_completion_tokens) ??
    positiveNumber(item.max_output_tokens) ??
    positiveNumber(item.max_output_length) ??
    positiveNumber(limit?.output);
  const parameters = stringArray(item.supported_parameters);
  const features = stringArray(item.supported_features ?? item.tags);
  const tools = asRecord(asRecord(item.capabilities)?.tools);
  const supportsTools =
    parameters.includes("tools") ||
    isTruthy(properties.function_calling) ||
    features.some(
      (feature) =>
        feature === "tools" ||
        feature === "function_calling" ||
        feature === "tool_calling" ||
        feature === "tool-use",
    ) ||
    tools?.supported === true ||
    item.supports_tools === true;
  const hasVision = isTruthy(properties.vision);
  const reasoning = isTruthy(properties.reasoning);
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
    input: inputModalities(inputs, hasVision),
    supportsTools,
    reasoning,
  };
}

/**
 * Lists the Workers AI text-generation models through the AI binding. There is
 * no API token: `env.AI.models()` returns the models available to this
 * account. Pagination stops on an empty page or when a page adds nothing new.
 */
async function fetchWorkersAiModels(
  binding: AiModelsBinding,
  options: GatewayCatalogOptions,
): Promise<ApiGatewayModel[]> {
  const models: ApiGatewayModel[] = [];
  const seenRaw = new Set<string>();
  for (let page = 1; page <= WORKERS_AI_MAX_PAGES; page += 1) {
    let rawPage: unknown;
    try {
      rawPage = await withCatalogTimeout(
        Promise.resolve(
          binding.models({
            task: WORKERS_AI_TASK,
            page,
            per_page: WORKERS_AI_PER_PAGE,
          }),
        ),
        options.timeoutMs ?? CATALOG_TIMEOUT_MS,
        "Cloudflare did not respond in time while loading the Workers AI model list. Try again.",
      );
    } catch (error) {
      if (error instanceof GatewayCatalogError) throw error;
      throw new GatewayCatalogError(
        "gateway_catalog_unavailable",
        "Cloudflare could not load the Workers AI model list from the AI binding. Try again.",
      );
    }
    if (!Array.isArray(rawPage)) {
      throw new GatewayCatalogError(
        "gateway_catalog_unavailable",
        "Cloudflare returned an unreadable Workers AI model list. Try again.",
      );
    }
    if (rawPage.length === 0) break;
    let added = 0;
    for (const entry of rawPage) {
      const rawModel = asRecord(entry);
      if (!rawModel) continue;
      const key =
        nonEmptyString(rawModel.name) ??
        nonEmptyString(rawModel.id) ??
        JSON.stringify(rawModel);
      if (seenRaw.has(key)) continue;
      seenRaw.add(key);
      added += 1;
      const model = normalizeWorkersAiModel(rawModel);
      if (model) models.push(model);
    }
    // The binding reports no total count, so page until an empty page or a
    // page that adds nothing new (which means `page` was ignored).
    if (added === 0) break;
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
      reasoning: model.reasoning ?? existing.reasoning,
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
 * Loads live AI Gateway-callable models from the Worker AI binding's Workers
 * AI model list and the public Cloudflare model catalog. There is no bundled
 * fallback list, and no Cloudflare API token is used. Without an AI binding
 * the capability is unavailable and this throws `ai_binding_not_configured`.
 */
export async function getGatewayModelCatalog(
  env: Env,
  options: GatewayCatalogOptions = {},
): Promise<ApiGatewayModelCatalog> {
  const binding = aiBinding(env);
  if (!binding) throw aiBindingNotConfiguredError();
  const [catalogModels, workersAiModels] = await Promise.all([
    fetchCatalogModels(options),
    fetchWorkersAiModels(binding, options),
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
