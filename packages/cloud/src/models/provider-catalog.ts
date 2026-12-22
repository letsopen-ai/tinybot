import {
  API_OPENCODE_GO_BASE_URL,
  API_OPENROUTER_BASE_URL,
  API_RECOMMENDED_MODELS,
  type ApiProviderCatalogKind,
  type ApiProviderModel,
  type ApiProviderModelCatalog,
  type ApiProviderModelInput,
} from "@tinybots/protocol";

const CATALOG_TIMEOUT_MS = 8_000;
const USER_AGENT = "tinybots/0.1.0";

export const PROVIDER_CATALOG_URLS: Record<ApiProviderCatalogKind, string> = {
  opencode_go: `${API_OPENCODE_GO_BASE_URL}/models`,
  openrouter: `${API_OPENROUTER_BASE_URL}/models`,
};

const PROVIDER_LABELS: Record<ApiProviderCatalogKind, string> = {
  opencode_go: "OpenCode Go",
  openrouter: "OpenRouter",
};

/** Metadata for runtime limits of the recommended model. Not a catalog list. */
const RECOMMENDED_MODEL_METADATA: Record<ApiProviderCatalogKind, ApiProviderModel> = {
  opencode_go: {
    id: API_RECOMMENDED_MODELS.opencode_go,
    name: "DeepSeek V4.1 Flash 1214",
    displayName: "DeepSeek V4.1 Flash 1214",
    description:
      "December 14 update of DeepSeek V4.1 Flash for long-horizon agentic work, coding and computer use.",
    contextWindow: 1_000_000,
    maxTokens: 384_000,
    input: ["text", "image"],
    supportsTools: true,
    recommended: true,
    free: false,
  },
  openrouter: {
    id: API_RECOMMENDED_MODELS.openrouter,
    name: "DeepSeek: DeepSeek V4.1 Flash 1214",
    displayName: "DeepSeek: DeepSeek V4.1 Flash 1214",
    description: "Inexpensive, tool-capable DeepSeek V4.1 Flash with a 1M context window.",
    contextWindow: 1_048_576,
    maxTokens: 943_718,
    input: ["text", "image"],
    supportsTools: true,
    recommended: true,
    free: false,
  },
};

export class ProviderCatalogError extends Error {
  readonly code: string;
  readonly status: number;

  constructor(code: string, message: string, status = 502) {
    super(message);
    this.name = "ProviderCatalogError";
    this.code = code;
    this.status = status;
  }
}

/** Last successful live metadata per provider, used only for runtime lookups. */
const liveMetadata = new Map<ApiProviderCatalogKind, ApiProviderModel[]>();
let testFetch: typeof fetch | undefined;

/** Test-only hook so provider catalog calls can be mocked inside workerd. */
export function setProviderCatalogFetchForTests(fetchImpl?: typeof fetch): void {
  testFetch = fetchImpl;
}

export function clearProviderCatalogCacheForTests(): void {
  liveMetadata.clear();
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

function nonNegativePrice(value: unknown): number | undefined {
  if (typeof value === "number" && Number.isFinite(value) && value >= 0) return value;
  if (typeof value === "string" && value.trim().length > 0) {
    const parsed = Number(value.trim());
    if (Number.isFinite(parsed) && parsed >= 0) return parsed;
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

function looksFreeByName(id: string, name: string): boolean {
  const pattern = /(?:^|[^a-z0-9])free(?:$|[^a-z0-9])/i;
  return pattern.test(id) || pattern.test(name);
}

function priceFrom(container: Record<string, unknown> | null): number | undefined {
  if (!container) return undefined;
  return nonNegativePrice(container.price);
}

/**
 * Derives whether an OpenCode Go live model is free.
 * Primary signal: zero USD input AND output cost. When cost metadata is
 * absent, fall back to a Free token in the ID or name. `go.monthly_usage`
 * being null corroborates free status; a non-null monthly usage marks paid.
 */
export function isOpenCodeGoFreeModel(item: Record<string, unknown>, id: string, name: string): boolean {
  const rawCost = item.cost;
  const hasCostMetadata = rawCost !== undefined && rawCost !== null;
  const cost = asRecord(rawCost);
  const textCost = asRecord(cost?.text);
  const inputPrice =
    priceFrom(asRecord(textCost?.input)) ?? priceFrom(asRecord(cost?.input));
  const outputPrice =
    priceFrom(asRecord(textCost?.output)) ?? priceFrom(asRecord(cost?.output));

  const go = asRecord(item.go);
  const hasMonthlyUsageField =
    go !== null && Object.prototype.hasOwnProperty.call(go, "monthly_usage");
  const monthlyUsage = go?.monthly_usage;
  if (hasMonthlyUsageField && monthlyUsage !== null && monthlyUsage !== undefined) {
    return false;
  }

  if (hasCostMetadata) {
    // Explicit cost metadata always wins: both input and output must be zero.
    return inputPrice === 0 && outputPrice === 0;
  }
  return hasMonthlyUsageField && monthlyUsage === null && looksFreeByName(id, name);
}

function normalizeModel(input: {
  id: string;
  name: string;
  description: string;
  contextWindow: number;
  maxTokens: number;
  input: ApiProviderModelInput[];
  supportsTools: boolean;
  free?: boolean;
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
    free: input.free === true,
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

function markRecommended(
  kind: ApiProviderCatalogKind,
  models: ApiProviderModel[],
): ApiProviderModel[] {
  const recommendedId = API_RECOMMENDED_MODELS[kind];
  return models.map((model) => ({
    ...model,
    recommended: model.id === recommendedId,
  }));
}

function defaultModelIdFor(models: ApiProviderModel[], kind: ApiProviderCatalogKind): string {
  const recommendedId = API_RECOMMENDED_MODELS[kind];
  if (models.some((model) => model.id === recommendedId)) return recommendedId;
  return models[0]?.id ?? "";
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
          free: isOpenCodeGoFreeModel(item, id, name),
        },
        recommendedId,
      ),
    );
  }
  return markRecommended("opencode_go", sortCatalog(models, recommendedId));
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
          free: false,
        },
        recommendedId,
      ),
    );
  }
  const sorted = markRecommended("openrouter", sortCatalog(models, recommendedId));
  // Prefer tool-capable models after the recommended pick without losing the
  // upstream popularity order inside each group.
  const recommended = sorted.filter((model) => model.recommended);
  const toolCapable = sorted.filter((model) => !model.recommended && model.supportsTools);
  const rest = sorted.filter((model) => !model.recommended && !model.supportsTools);
  return [...recommended, ...toolCapable, ...rest];
}

function parseLiveModels(kind: ApiProviderCatalogKind, raw: unknown): ApiProviderModel[] {
  return kind === "opencode_go" ? parseOpenCodeGoModels(raw) : parseOpenRouterModels(raw);
}

export interface GetProviderModelCatalogOptions {
  /** Retained for API compatibility; every call fetches live. */
  now?: () => number;
  /** Retained for explicit refresh requests; every call fetches live. */
  force?: boolean;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
}

function liveError(
  kind: ApiProviderCatalogKind,
  message: string,
  code = "provider_catalog_unavailable",
): ProviderCatalogError {
  return new ProviderCatalogError(
    code,
    `Could not load the live ${PROVIDER_LABELS[kind]} model list. ${message}`,
  );
}

/**
 * Fetches and filters a provider catalog live from the provider. There is no
 * bundled fallback: network, HTTP, parse, timeout and empty-list failures throw
 * a ProviderCatalogError so the API can return a clear 502 response.
 */
export async function getProviderModelCatalog(
  kind: ApiProviderCatalogKind,
  options: GetProviderModelCatalogOptions = {},
): Promise<ApiProviderModelCatalog> {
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
      throw liveError(
        kind,
        controller.signal.aborted
          ? "The provider did not respond in time. Try again."
          : "Check your connection and try again.",
      );
    }
    if (!response.ok) {
      throw liveError(
        kind,
        `The provider returned HTTP ${response.status}. Try again.`,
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
      throw liveError(
        kind,
        controller.signal.aborted
          ? "The provider did not respond in time. Try again."
          : "The provider returned an unreadable model list. Try again.",
      );
    } finally {
      if (abortBody) controller.signal.removeEventListener("abort", abortBody);
    }
    const models = parseLiveModels(kind, raw);
    if (models.length === 0) {
      throw liveError(kind, "The provider returned no available chat models. Try again.");
    }
    const defaultModelId = defaultModelIdFor(models, kind);
    const recommendedModelId = models.some(
      (model) => model.id === API_RECOMMENDED_MODELS[kind],
    )
      ? API_RECOMMENDED_MODELS[kind]
      : null;
    liveMetadata.set(kind, models);
    return {
      provider: kind,
      models: models.map((model) => ({ ...model })),
      defaultModelId,
      recommendedModelId,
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
 * Best known metadata for a model ID: the latest live catalog fetched by this
 * isolate, then metadata for the recommended default, then conservative
 * defaults for custom saved model IDs. This is runtime metadata, not a catalog
 * response; catalog endpoints never invent entries.
 */
export function lookupProviderModel(
  kind: ApiProviderCatalogKind,
  modelId: string,
): ApiProviderModel {
  const id = modelId.trim();
  const cached = liveMetadata.get(kind)?.find((model) => model.id === id);
  if (cached) return { ...cached, recommended: id === API_RECOMMENDED_MODELS[kind] };
  const recommended = RECOMMENDED_MODEL_METADATA[kind];
  if (recommended.id === id) return { ...recommended };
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
    free: false,
  };
}
