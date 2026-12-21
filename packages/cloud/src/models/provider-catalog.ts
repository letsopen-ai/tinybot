import {
  API_OPENCODE_GO_BASE_URL,
  API_OPENROUTER_BASE_URL,
  API_PROVIDER_FALLBACK_MODELS,
  API_RECOMMENDED_MODELS,
  bundledProviderModelCatalog,
  type ApiProviderCatalogKind,
  type ApiProviderModel,
  type ApiProviderModelCatalog,
  type ApiProviderModelInput,
} from "@tinybots/protocol";

const CATALOG_CACHE_TTL_MS = 5 * 60 * 1000;
const CATALOG_TIMEOUT_MS = 8_000;
const USER_AGENT = "tinybots/0.1.0";

export const PROVIDER_CATALOG_URLS: Record<ApiProviderCatalogKind, string> = {
  opencode_go: `${API_OPENCODE_GO_BASE_URL}/models`,
  openrouter: `${API_OPENROUTER_BASE_URL}/models`,
};

interface CacheEntry {
  at: number;
  models: ApiProviderModel[];
}

const liveCache = new Map<ApiProviderCatalogKind, CacheEntry>();
let testFetch: typeof fetch | undefined;

/** Test-only hook so provider catalog calls can be mocked inside workerd. */
export function setProviderCatalogFetchForTests(fetchImpl?: typeof fetch): void {
  testFetch = fetchImpl;
}

export function clearProviderCatalogCacheForTests(): void {
  liveCache.clear();
}

function activeFetch(explicit?: typeof fetch): typeof fetch {
  return explicit ?? testFetch ?? fetch;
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
  return value
    .filter((entry): entry is string => typeof entry === "string")
    .map((entry) => entry.trim().toLowerCase())
    .filter((entry) => entry.length > 0);
}

function inputModalities(values: readonly string[]): ApiProviderModelInput[] {
  const input: ApiProviderModelInput[] = ["text"];
  if (values.some((value) => value.startsWith("image"))) input.push("image");
  return input;
}

function hasTextOutputOnly(values: readonly string[]): boolean {
  return values.length > 0 && values.every((value) => value === "text");
}

function looksLikeNonChatModel(id: string, name: string): boolean {
  const haystack = `${id} ${name}`.toLowerCase();
  return /(?:^|[/:_\-\s])(image|img|video|audio|tts|speech|transcrib|whisper|embed|embedding|decision|classifier|moderation|rerank|lyria|nano-banana|flux|music|vision-exp)(?:$|[/:_\-\s])/.test(
    haystack,
  );
}

function normalizeModel(input: {
  id: string;
  name: string;
  description: string;
  contextWindow: number;
  maxTokens: number;
  input: ApiProviderModelInput[];
  supportsTools: boolean;
}, recommendedId: string): ApiProviderModel {
  return {
    id: input.id,
    name: input.name,
    displayName: input.name,
    description: input.description,
    contextWindow: input.contextWindow,
    maxTokens: input.maxTokens,
    input: input.input,
    supportsTools: input.supportsTools,
    recommended: input.id === recommendedId,
  };
}

function sortCatalog(models: ApiProviderModel[], recommendedId: string): ApiProviderModel[] {
  return models
    .map((model, index) => ({ model, index }))
    .sort((a, b) => {
      const aRecommended = a.model.id === recommendedId ? 0 : 1;
      const bRecommended = b.model.id === recommendedId ? 0 : 1;
      if (aRecommended !== bRecommended) return aRecommended - bRecommended;
      return a.index - b.index;
    })
    .map(({ model }) => model);
}

function ensureRecommendedModel(
  kind: ApiProviderCatalogKind,
  models: ApiProviderModel[],
): ApiProviderModel[] {
  if (models.length === 0) return models;
  const recommendedId = API_RECOMMENDED_MODELS[kind];
  const normalized = models.map((model) => ({
    ...model,
    recommended: model.id === recommendedId,
  }));
  if (normalized.some((model) => model.id === recommendedId)) return normalized;
  const bundled = API_PROVIDER_FALLBACK_MODELS[kind].find(
    (model) => model.id === recommendedId,
  );
  const fallbackModel: ApiProviderModel = bundled
    ? { ...bundled, recommended: true }
    : {
        id: recommendedId,
        name: recommendedId,
        displayName: recommendedId,
        description: "Recommended default model",
        contextWindow: 128_000,
        maxTokens: 32_000,
        input: ["text"],
        supportsTools: true,
        recommended: true,
      };
  return [{ ...fallbackModel, recommended: true }, ...normalized];
}

export function parseOpenCodeGoModels(raw: unknown): ApiProviderModel[] {
  const root = asRecord(raw);
  const list = root?.data;
  if (!Array.isArray(list)) return [];
  const recommendedId = API_RECOMMENDED_MODELS.opencode_go;
  const seen = new Set<string>();
  const models: ApiProviderModel[] = [];
  for (const entry of list) {
    const item = asRecord(entry);
    if (!item) continue;
    const id = nonEmptyString(item.id);
    if (!id || seen.has(id)) continue;
    const type = nonEmptyString(item.type)?.toLowerCase();
    if (type && type !== "chat") continue;
    const name = nonEmptyString(item.name) ?? id;
    if (looksLikeNonChatModel(id, name)) continue;
    const modalities = asRecord(item.modalities);
    const outputs = stringArray(modalities?.output);
    if (outputs.length > 0 && !hasTextOutputOnly(outputs)) continue;
    const inputs = stringArray(modalities?.input);
    if (inputs.length > 0 && !inputs.includes("text")) continue;
    const capabilities = asRecord(item.capabilities);
    const tools = asRecord(capabilities?.tools);
    const supportsTools = tools?.supported !== false;
    const limit = asRecord(item.limit);
    const contextWindow = positiveNumber(limit?.context) ?? 1_000_000;
    const maxTokens = positiveNumber(limit?.output) ?? 131_072;
    const description = nonEmptyString(item.description) ?? "";
    seen.add(id);
    models.push(
      normalizeModel(
        {
          id,
          name,
          description,
          contextWindow,
          maxTokens,
          input: inputModalities(inputs),
          supportsTools,
        },
        recommendedId,
      ),
    );
  }
  return ensureRecommendedModel("opencode_go", sortCatalog(models, recommendedId));
}

export function parseOpenRouterModels(raw: unknown): ApiProviderModel[] {
  const root = asRecord(raw);
  const list = root?.data;
  if (!Array.isArray(list)) return [];
  const recommendedId = API_RECOMMENDED_MODELS.openrouter;
  const seen = new Set<string>();
  const models: ApiProviderModel[] = [];
  for (const entry of list) {
    const item = asRecord(entry);
    if (!item) continue;
    const id = nonEmptyString(item.id);
    if (!id || seen.has(id)) continue;
    // Batch/TEE variants are not interactive chat choices and double the list.
    if (/:(?:batch|tee)(?:$|:)/i.test(id)) continue;
    const name = nonEmptyString(item.name) ?? id;
    if (looksLikeNonChatModel(id, name)) continue;
    const architecture = asRecord(item.architecture);
    const outputs = stringArray(architecture?.output_modalities);
    if (!hasTextOutputOnly(outputs)) continue;
    const inputs = stringArray(architecture?.input_modalities);
    if (!inputs.includes("text")) continue;
    const parameters = stringArray(item.supported_parameters);
    const supportsTools = parameters.includes("tools");
    const topProvider = asRecord(item.top_provider);
    const contextWindow =
      positiveNumber(topProvider?.context_length) ??
      positiveNumber(item.context_length) ??
      131_072;
    const maxTokens = positiveNumber(topProvider?.max_completion_tokens) ?? 32_000;
    const description = nonEmptyString(item.description) ?? "";
    seen.add(id);
    models.push(
      normalizeModel(
        {
          id,
          name,
          description: description.length > 240 ? `${description.slice(0, 239)}…` : description,
          contextWindow,
          maxTokens,
          input: inputModalities(inputs),
          supportsTools,
        },
        recommendedId,
      ),
    );
  }
  const sorted = sortCatalog(models, recommendedId);
  // Prefer tool-capable models after the recommended pick without losing the
  // upstream popularity order inside each group.
  const ranked = sorted.map((model) => ({
    ...model,
    recommended: model.id === recommendedId,
  }));
  const recommended = ranked.filter((model) => model.recommended);
  const toolCapable = ranked.filter((model) => !model.recommended && model.supportsTools);
  const rest = ranked.filter((model) => !model.recommended && !model.supportsTools);
  return ensureRecommendedModel("openrouter", [...recommended, ...toolCapable, ...rest]);
}

function parseLiveModels(kind: ApiProviderCatalogKind, raw: unknown): ApiProviderModel[] {
  return kind === "opencode_go" ? parseOpenCodeGoModels(raw) : parseOpenRouterModels(raw);
}

export interface GetProviderModelCatalogOptions {
  now?: () => number;
  /** Bypass the in-memory cache (used for explicit refresh requests). */
  force?: boolean;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
}

/**
 * Fetches and filters a provider catalog server-side. Successful live results
 * are cached briefly per Worker isolate. Any network/parse failure falls back
 * to the bundled catalog so the picker always stays usable. No secrets are
 * sent or returned.
 */
export async function getProviderModelCatalog(
  kind: ApiProviderCatalogKind,
  options: GetProviderModelCatalogOptions = {},
): Promise<ApiProviderModelCatalog> {
  const now = options.now ?? (() => Date.now());
  const cached = liveCache.get(kind);
  if (!options.force && cached && now() - cached.at < CATALOG_CACHE_TTL_MS) {
    return {
      provider: kind,
      models: cached.models.map((model) => ({ ...model })),
      defaultModelId: API_RECOMMENDED_MODELS[kind],
      recommendedModelId: API_RECOMMENDED_MODELS[kind],
      source: "live",
      status: "ok",
    };
  }
  const recommendedId = API_RECOMMENDED_MODELS[kind];
  const fallback = (message: string): ApiProviderModelCatalog =>
    bundledProviderModelCatalog(kind, message);

  const controller = new AbortController();
  const timeoutMs = options.timeoutMs ?? CATALOG_TIMEOUT_MS;
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    let response: Response;
    try {
      response = await activeFetch(options.fetchImpl)(PROVIDER_CATALOG_URLS[kind], {
        method: "GET",
        headers: {
          accept: "application/json",
          "user-agent": USER_AGENT,
        },
        redirect: "manual",
        signal: controller.signal,
      });
    } catch {
      return fallback("Could not load the live model list. Showing built-in models.");
    }
    if (!response.ok) {
      return fallback(
        "The provider could not load the live model list. Showing built-in models.",
      );
    }

    let abortBody: (() => void) | undefined;
    const abortPromise = new Promise<never>((_resolve, reject) => {
      abortBody = () => reject(new Error("catalog_timeout"));
      if (controller.signal.aborted) abortBody();
      else controller.signal.addEventListener("abort", abortBody, { once: true });
    });
    let raw: unknown;
    try {
      raw = await Promise.race([response.json(), abortPromise]);
    } catch {
      return fallback(
        controller.signal.aborted
          ? "Could not load the live model list. Showing built-in models."
          : "The provider returned an unreadable model list. Showing built-in models.",
      );
    } finally {
      if (abortBody) controller.signal.removeEventListener("abort", abortBody);
    }
    const models = ensureRecommendedModel(kind, parseLiveModels(kind, raw));
    if (models.length === 0) {
      return fallback("The provider returned no available chat models. Showing built-in models.");
    }
    liveCache.set(kind, { at: now(), models });
    return {
      provider: kind,
      models: models.map((model) => ({ ...model })),
      defaultModelId: recommendedId,
      recommendedModelId: recommendedId,
      source: "live",
      status: "ok",
    };
  } finally {
    clearTimeout(timer);
  }
}

export function defaultModelIdForProvider(kind: ApiProviderCatalogKind): string {
  return API_RECOMMENDED_MODELS[kind];
}

/**
 * Best known metadata for a model ID: the latest live catalog if this isolate
 * fetched one, then the bundled catalog, then conservative defaults for custom
 * model IDs.
 */
export function lookupProviderModel(
  kind: ApiProviderCatalogKind,
  modelId: string,
): ApiProviderModel {
  const id = modelId.trim();
  const cached = liveCache.get(kind)?.models.find((model) => model.id === id);
  if (cached) return cached;
  const bundled = API_PROVIDER_FALLBACK_MODELS[kind].find((model) => model.id === id);
  if (bundled) {
    return { ...bundled, recommended: id === API_RECOMMENDED_MODELS[kind] };
  }
  return {
    id,
    name: id,
    displayName: id,
    description: "",
    contextWindow: 128_000,
    maxTokens: 32_000,
    input: ["text"],
    supportsTools: true,
    recommended: id === API_RECOMMENDED_MODELS[kind],
  };
}
