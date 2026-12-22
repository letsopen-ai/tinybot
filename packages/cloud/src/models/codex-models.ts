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

export class CodexCatalogError extends Error {
  readonly code: string;
  readonly status: number;

  constructor(code: string, message: string, status = 502) {
    super(message);
    this.name = "CodexCatalogError";
    this.code = code;
    this.status = status;
  }
}

const CODEX_CATALOG_TIMEOUT_MS = 8_000;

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

async function readResponseTextWithTimeout(
  response: Response,
  signal: AbortSignal,
): Promise<string> {
  let abortBody: (() => void) | undefined;
  const abortPromise = new Promise<never>((_resolve, reject) => {
    abortBody = () => reject(new Error("catalog_timeout"));
    if (signal.aborted) abortBody();
    else signal.addEventListener("abort", abortBody, { once: true });
  });
  try {
    return await Promise.race([response.text(), abortPromise]);
  } finally {
    if (abortBody) signal.removeEventListener("abort", abortBody);
  }
}

/**
 * Lists the visible Codex models live from ChatGPT for the stored connection.
 * Expired tokens are refreshed through the existing OAuth refresh path. Any
 * live failure throws a CodexCatalogError; there is no bundled model fallback.
 * Tokens never leave the Worker and never appear in errors.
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
    throw new CodexCatalogError(
      "chatgpt_not_connected",
      "Connect ChatGPT to load the live model list.",
      409,
    );
  }
  const ciphertext = await store.getModelConnectionSecret(CHATGPT_CONNECTION_ID);
  if (!ciphertext || !env.CONNECTOR_MASTER_KEY) {
    throw new CodexCatalogError(
      "chatgpt_not_connected",
      "Connect ChatGPT to load the live model list.",
      409,
    );
  }
  const config = parseConnectionConfig(record);
  let secret = await decryptChatGptSecret(ciphertext, env);
  if (!secret) {
    throw new CodexCatalogError(
      "chatgpt_reconnect_required",
      "ChatGPT needs to be reconnected to load the live model list.",
      409,
    );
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
      throw new CodexCatalogError(
        "chatgpt_expired",
        "The ChatGPT sign-in expired. Reconnect ChatGPT and try again.",
        409,
      );
    }
  }

  const accountId = secret.accountId ?? config.accountId;
  const requestModels = async (): Promise<{ response: Response; raw: string }> => {
    const headers: Record<string, string> = {
      authorization: `Bearer ${secret!.accessToken}`,
      accept: "application/json",
    };
    if (accountId) headers["chatgpt-account-id"] = accountId;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), CODEX_CATALOG_TIMEOUT_MS);
    try {
      let response: Response;
      try {
        response = await activeFetch()(
          `${CODEX_MODELS_URL}?client_version=${encodeURIComponent(CODEX_CLIENT_VERSION)}`,
          {
            method: "GET",
            headers,
            redirect: "manual",
            signal: controller.signal,
          },
        );
      } catch {
        throw new CodexCatalogError(
          "codex_catalog_unavailable",
          controller.signal.aborted
            ? "ChatGPT did not respond in time for the live model list. Try again."
            : "Could not reach ChatGPT for the live model list. Try again.",
        );
      }
      let raw = "";
      try {
        raw = await readResponseTextWithTimeout(response, controller.signal);
      } catch {
        if (controller.signal.aborted) {
          throw new CodexCatalogError(
            "codex_catalog_unavailable",
            "ChatGPT did not respond in time for the live model list. Try again.",
          );
        }
        raw = "";
      }
      return { response, raw };
    } finally {
      clearTimeout(timer);
    }
  };

  let result = await requestModels();

  if (result.response.status === 401 && secret.refreshToken && !refreshAttempted) {
    const ok = await refresh();
    if (ok) {
      result = await requestModels();
    }
  }

  if (!result.response.ok) {
    const message =
      result.response.status === 401
        ? "ChatGPT rejected the model list request. Reconnect ChatGPT and try again."
        : `ChatGPT could not load the live model list (HTTP ${result.response.status}). Try again.`;
    throw new CodexCatalogError("codex_catalog_unavailable", message, 502);
  }

  const models = parseLiveModels(result.raw);
  if (models.length === 0) {
    throw new CodexCatalogError(
      "codex_catalog_unavailable",
      "ChatGPT returned no available models. Try again.",
      502,
    );
  }
  const sorted = sortModels(models);
  const defaultModelId = sorted.some((model) => model.id === CHATGPT_DEFAULT_MODEL)
    ? CHATGPT_DEFAULT_MODEL
    : sorted[0]?.id ?? "";
  return {
    models: sorted,
    defaultModelId,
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
  catalog?: ApiCodexModelCatalog;
  record?: ModelConnectionRecord;
  error?: string;
  errorCode?: string;
  status?: number;
}

const MODEL_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;

/**
 * Updates only config.modelId on the ChatGPT connection. The stored secret and
 * status are preserved byte-for-byte, and the model is checked against the
 * live catalog (there is no bundled fallback).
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
      error: "modelId is required",
      errorCode: "invalid_model",
      status: 400,
    };
  }
  if (!MODEL_ID_PATTERN.test(modelId)) {
    return {
      ok: false,
      error: "modelId is not a valid model id",
      errorCode: "invalid_model",
      status: 400,
    };
  }
  const record = await store.getModelConnection(CHATGPT_CONNECTION_ID);
  if (!record) {
    return {
      ok: false,
      error: "ChatGPT connection not found",
      errorCode: "chatgpt_not_connected",
      status: 409,
    };
  }
  let catalog: ApiCodexModelCatalog;
  try {
    catalog = await getCodexModelCatalog(store, env, {
      persistRefresh: false,
      now: options.now,
    });
  } catch (error) {
    if (error instanceof CodexCatalogError) {
      return {
        ok: false,
        error: error.message,
        errorCode: error.code,
        status: error.status,
      };
    }
    return {
      ok: false,
      error: "Could not load the live Codex model list. Try again.",
      errorCode: "codex_catalog_unavailable",
      status: 502,
    };
  }
  if (!isKnownCodexModel(catalog, modelId)) {
    return {
      ok: false,
      catalog,
      error: `Unknown Codex model ${modelId}`,
      errorCode: "invalid_model",
      status: 400,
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
