import type { ApiCodexModel, ApiCodexModelCatalog } from "@tinybots/protocol";
import type { Env } from "../env";
import type { HubStore, ModelConnectionRecord } from "../hub/store";
import { decryptSecret } from "./crypto";
import {
  CHATGPT_CONNECTION_LABEL,
  CHATGPT_DEFAULT_MODEL,
  encryptChatGptSecret,
  normalizeConnectionLabel,
  parseConnectionConfig,
  refreshChatGptSecret,
  type ChatGptSecret,
} from "./connections";

const CHATGPT_CONNECTION_ID = "chatgpt_legacy";

/** Async subset of the Hub DO RPC used by the catalog service. */
export interface CodexModelStore {
  getModelConnection(id: string): Promise<ModelConnectionRecord | null>;
  getModelConnectionSecret(id: string): Promise<string | null>;
  upsertModelConnection(
    input: Parameters<HubStore["upsertModelConnection"]>[0],
  ): Promise<ModelConnectionRecord>;
}
const CODEX_MODELS_URL = "https://chatgpt.com/backend-api/codex/models";
/** Matches the Codex CLI release verified against the live catalog endpoint. */
export const CODEX_CLIENT_VERSION = "0.178.0";

const REFRESH_WINDOW_MS = 60_000;

let testFetch: typeof fetch | undefined;

/** Test-only hook so the live Codex catalog call can be mocked inside workerd. */
export function setCodexModelsFetchForTests(fetchImpl?: typeof fetch): void {
  testFetch = fetchImpl;
}

function activeFetch(): typeof fetch {
  return testFetch ?? fetch;
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function nonEmptyString(value: unknown): string | undefined {
  return typeof value === "string" && value.trim().length > 0 ? value.trim() : undefined;
}

function priorityFrom(value: unknown): number {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string" && value.trim().length > 0) {
    const parsed = Number(value.trim());
    if (Number.isFinite(parsed)) return parsed;
  }
  return Number.MAX_SAFE_INTEGER;
}

function cleanDescription(value: string | undefined): string {
  if (!value) return "";
  // The provider still labels older models with the word "legacy"; keep the
  // user-facing picker free of that wording while preserving the meaning.
  return value.replace(/Legacy/g, "Earlier").replace(/legacy/g, "earlier");
}

function sortModels(models: ApiCodexModel[]): ApiCodexModel[] {
  return models
    .map((model, index) => ({ model, index }))
    .sort((a, b) => a.model.priority - b.model.priority || a.index - b.index)
    .map(({ model }) => model);
}

export const BUNDLED_CODEX_MODELS: readonly ApiCodexModel[] = Object.freeze([
  {
    id: "gpt-6.3-astra",
    displayName: "GPT-6.3-Astra",
    description: "Our most capable and intuitive model.",
    priority: 1,
    defaultReasoningLevel: "low",
  },
  {
    id: "gpt-6.2-astra",
    displayName: "GPT-6.2-Astra",
    description: "Previous generation model for complex coding and professional work.",
    priority: 2,
    defaultReasoningLevel: "low",
  },
  {
    id: "gpt-6.2-sol",
    displayName: "GPT-6.2-Sol",
    description: "Fast, go-to model for coding and everyday work.",
    priority: 3,
    defaultReasoningLevel: "low",
  },
  {
    id: "gpt-6.1-terra",
    displayName: "GPT-6.1 Terra",
    description: "Efficient model that excels at visual understanding and computer use.",
    priority: 5,
    defaultReasoningLevel: "low",
  },
  {
    id: "gpt-6.1-sol",
    displayName: "GPT-6.1-Sol",
    description: "Previous generation model for coding and everyday work.",
    priority: 6,
    defaultReasoningLevel: "low",
  },
  {
    id: "gpt-6-astra",
    displayName: "GPT-6-Astra",
    description: "Previous generation model for complex coding and professional work.",
    priority: 7,
    defaultReasoningLevel: "low",
  },
  {
    id: "gpt-6-sol",
    displayName: "GPT-6-Sol",
    description: "Earlier model for coding and everyday work.",
    priority: 8,
    defaultReasoningLevel: "medium",
  },
  {
    id: "gpt-6-luna",
    displayName: "GPT-6-Luna",
    description: "Fast and affordable model for easier tasks.",
    priority: 9,
    defaultReasoningLevel: "medium",
  },
  {
    id: "gpt-5.6-luna",
    displayName: "GPT-5.6-Luna",
    description: "Earlier fast model for simpler tasks.",
    priority: 12,
    defaultReasoningLevel: "medium",
  },
]);

export function bundledCodexCatalog(message?: string): ApiCodexModelCatalog {
  return {
    models: sortModels([...BUNDLED_CODEX_MODELS]),
    defaultModelId: CHATGPT_DEFAULT_MODEL,
    source: "bundled",
    status: "fallback",
    ...(message ? { message } : {}),
  };
}

function parseLiveModels(raw: string): ApiCodexModel[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return [];
  }
  const root = asRecord(parsed);
  const list = root?.models;
  if (!Array.isArray(list)) return [];
  const models: ApiCodexModel[] = [];
  const seen = new Set<string>();
  for (const entry of list) {
    const item = asRecord(entry);
    if (!item) continue;
    const id = nonEmptyString(item.slug) ?? nonEmptyString(item.id);
    if (!id || seen.has(id)) continue;
    const visibility = nonEmptyString(item.visibility)?.toLowerCase();
    if (visibility && visibility !== "list") continue;
    const displayName =
      nonEmptyString(item.display_name) ?? nonEmptyString(item.displayName) ?? id;
    const description = cleanDescription(
      nonEmptyString(item.description) ?? nonEmptyString(item.short_description),
    );
    const defaultReasoningLevel =
      nonEmptyString(item.default_reasoning_level) ?? nonEmptyString(item.defaultReasoningLevel);
    seen.add(id);
    models.push({
      id,
      displayName,
      description,
      priority: priorityFrom(item.priority),
      ...(defaultReasoningLevel ? { defaultReasoningLevel } : {}),
    });
  }
  return models;
}

async function decryptChatGptSecret(
  ciphertext: string | null,
  env: Env,
): Promise<ChatGptSecret | null> {
  if (!ciphertext || !env.CONNECTOR_MASTER_KEY) return null;
  try {
    const plaintext = await decryptSecret(ciphertext, env.CONNECTOR_MASTER_KEY);
    const parsed = asRecord(JSON.parse(plaintext));
    const accessToken = nonEmptyString(parsed?.accessToken);
    if (!parsed || !accessToken) return null;
    const refreshToken = nonEmptyString(parsed.refreshToken);
    const accountId = nonEmptyString(parsed.accountId);
    const expiresAt =
      typeof parsed.expiresAt === "number" && Number.isFinite(parsed.expiresAt)
        ? parsed.expiresAt
        : undefined;
    return {
      accessToken,
      ...(refreshToken ? { refreshToken } : {}),
      ...(accountId ? { accountId } : {}),
      ...(expiresAt !== undefined ? { expiresAt } : {}),
    };
  } catch {
    return null;
  }
}

async function persistRefreshedSecret(
  store: CodexModelStore,
  env: Env,
  record: ModelConnectionRecord,
  config: ReturnType<typeof parseConnectionConfig>,
  secret: ChatGptSecret,
): Promise<void> {
  if (!env.CONNECTOR_MASTER_KEY) return;
  const encrypted = await encryptChatGptSecret(secret, env.CONNECTOR_MASTER_KEY);
  await store.upsertModelConnection({
    id: CHATGPT_CONNECTION_ID,
    kind: "chatgpt_legacy",
    label: normalizeConnectionLabel("chatgpt_legacy", record.label),
    configJson: JSON.stringify({
      ...config,
      ...(secret.accountId ? { accountId: secret.accountId } : {}),
      ...(secret.expiresAt !== undefined ? { expiresAt: secret.expiresAt } : {}),
    }),
    encryptedSecret: encrypted,
    // A successful refresh makes an expired connection usable again. Other
    // states (for example not_configured) remain untouched.
    status: record.status === "expired" ? "connected" : record.status,
  });
}

export interface CodexModelCatalogOptions {
  /** Persist a proactively refreshed token (the list endpoint does; model updates do not). */
  persistRefresh?: boolean;
  now?: () => number;
}

/**
 * Lists the visible Codex models for the stored ChatGPT connection. Expired
 * tokens are refreshed through the existing OAuth refresh path. Any live
 * failure falls back to the bundled catalog and reports the source so the UI
 * stays usable. Tokens never leave the Worker.
 */
export async function getCodexModelCatalog(
  store: CodexModelStore,
  env: Env,
  options: CodexModelCatalogOptions = {},
): Promise<ApiCodexModelCatalog> {
  const now = options.now ?? (() => Date.now());
  const persistRefresh = options.persistRefresh === true;
  const record = await store.getModelConnection(CHATGPT_CONNECTION_ID);
  if (!record) {
    return bundledCodexCatalog("Connect ChatGPT to load the live model list.");
  }
  const ciphertext = await store.getModelConnectionSecret(CHATGPT_CONNECTION_ID);
  if (!ciphertext || !env.CONNECTOR_MASTER_KEY) {
    return bundledCodexCatalog("Connect ChatGPT to load the live model list.");
  }
  const config = parseConnectionConfig(record);
  let secret = await decryptChatGptSecret(ciphertext, env);
  if (!secret) {
    return bundledCodexCatalog("ChatGPT needs to be reconnected. Showing built-in models.");
  }

  let refreshed = false;
  let refreshAttempted = false;
  const refresh = async (): Promise<boolean> => {
    if (refreshAttempted) return false;
    refreshAttempted = true;
    if (!secret?.refreshToken) return false;
    try {
      const next = await refreshChatGptSecret(secret, activeFetch());
      secret = next;
      refreshed = true;
      if (persistRefresh) {
        await persistRefreshedSecret(store, env, record, config, next);
      }
      return true;
    } catch {
      return false;
    }
  };

  const expiresAt = secret.expiresAt ?? config.expiresAt;
  if (expiresAt !== undefined && expiresAt <= now() + REFRESH_WINDOW_MS) {
    const ok = await refresh();
    if (!ok && expiresAt <= now()) {
      return {
        ...bundledCodexCatalog("The ChatGPT sign-in expired. Showing built-in models."),
        ...(refreshed ? { refreshed: true } : {}),
      };
    }
  }

  const accountId = secret.accountId ?? config.accountId;
  const requestModels = async (): Promise<Response> => {
    const headers: Record<string, string> = {
      authorization: `Bearer ${secret!.accessToken}`,
      accept: "application/json",
    };
    if (accountId) headers["chatgpt-account-id"] = accountId;
    return activeFetch()(`${CODEX_MODELS_URL}?client_version=${encodeURIComponent(CODEX_CLIENT_VERSION)}`, {
      method: "GET",
      headers,
      redirect: "manual",
    });
  };

  let response: Response;
  try {
    response = await requestModels();
  } catch {
    return {
      ...bundledCodexCatalog("Could not reach ChatGPT for the live model list. Showing built-in models."),
      ...(refreshed ? { refreshed: true } : {}),
    };
  }

  if (response.status === 401 && secret.refreshToken && !refreshAttempted) {
    const ok = await refresh();
    if (ok) {
      try {
        response = await requestModels();
      } catch {
        return {
          ...bundledCodexCatalog("Could not reach ChatGPT for the live model list. Showing built-in models."),
          refreshed: true,
        };
      }
    }
  }

  if (!response.ok) {
    const message =
      response.status === 401
        ? "ChatGPT rejected the model list request. Showing built-in models."
        : "ChatGPT could not load the live model list. Showing built-in models.";
    return {
      ...bundledCodexCatalog(message),
      ...(refreshed ? { refreshed: true } : {}),
    };
  }

  let raw = "";
  try {
    raw = await response.text();
  } catch {
    raw = "";
  }
  const models = parseLiveModels(raw);
  if (models.length === 0) {
    return {
      ...bundledCodexCatalog("ChatGPT returned no available models. Showing built-in models."),
      ...(refreshed ? { refreshed: true } : {}),
    };
  }
  return {
    models: sortModels(models),
    defaultModelId: CHATGPT_DEFAULT_MODEL,
    source: "live",
    status: "ok",
    ...(refreshed ? { refreshed: true } : {}),
  };
}

export function isKnownCodexModel(catalog: ApiCodexModelCatalog, modelId: string): boolean {
  const id = modelId.trim();
  if (!id) return false;
  return catalog.models.some((model) => model.id === id);
}

export interface UpdateChatGptModelResult {
  ok: boolean;
  catalog: ApiCodexModelCatalog;
  record?: ModelConnectionRecord;
  error?: string;
}

const MODEL_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;

/**
 * Updates only config.modelId on the ChatGPT connection. The stored secret and
 * status are preserved byte-for-byte, and the model is checked against the
 * current catalog (live when reachable, bundled otherwise).
 */
export async function updateChatGptModel(
  store: CodexModelStore,
  env: Env,
  rawModelId: unknown,
  options: CodexModelCatalogOptions = {},
): Promise<UpdateChatGptModelResult> {
  const modelId = typeof rawModelId === "string" ? rawModelId.trim() : "";
  if (!modelId) {
    return {
      ok: false,
      catalog: bundledCodexCatalog(),
      error: "modelId is required",
    };
  }
  if (!MODEL_ID_PATTERN.test(modelId)) {
    return {
      ok: false,
      catalog: bundledCodexCatalog(),
      error: "modelId is not a valid model id",
    };
  }
  const record = await store.getModelConnection(CHATGPT_CONNECTION_ID);
  const catalog = await getCodexModelCatalog(store, env, {
    persistRefresh: false,
    now: options.now,
  });
  if (!record) {
    return { ok: false, catalog, error: "ChatGPT connection not found" };
  }
  if (!isKnownCodexModel(catalog, modelId)) {
    return {
      ok: false,
      catalog,
      error: `Unknown Codex model ${modelId}`,
    };
  }
  const config = parseConnectionConfig(record);
  const updated = await store.upsertModelConnection({
    id: CHATGPT_CONNECTION_ID,
    kind: "chatgpt_legacy",
    label: normalizeConnectionLabel("chatgpt_legacy", record.label) || CHATGPT_CONNECTION_LABEL,
    configJson: JSON.stringify({ ...config, modelId }),
    status: record.status,
  });
  return { ok: true, catalog, record: updated };
}
