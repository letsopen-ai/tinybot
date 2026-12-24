import type { ApiCodexModel, ApiCodexModelCatalog } from "@tinybots/protocol";
import type { Env } from "../env";
import type { HubStore, ModelConnectionRecord } from "../hub/store";
import { decryptSecret } from "./crypto";
import {
  CHATGPT_CONNECTION_LABEL,
  CHATGPT_DEFAULT_MODEL,
  ChatGptRefreshError,
  markChatGptConnectionExpiredIfCurrent,
  normalizeConnectionLabel,
  parseConnectionConfig,
  persistRefreshedChatGptSecret,
  refreshChatGptSecret,
  type ChatGptSecret,
} from "./connections";
import {
  CHATGPT_CODEX_CLIENT_VERSION,
  CHATGPT_CODEX_MODELS_URL,
  chatGptBackendHeaders,
} from "./chatgpt-client";
import { isEdgeBlockResponse } from "./provider-errors";

const CHATGPT_CONNECTION_ID = "chatgpt_legacy";

/** Async subset of the Hub DO RPC used by the catalog service. */
export interface CodexModelStore {
  getModelConnection(id: string): Promise<ModelConnectionRecord | null>;
  getModelConnectionSecret(id: string): Promise<string | null>;
  upsertModelConnection(
    input: Parameters<HubStore["upsertModelConnection"]>[0],
  ): Promise<ModelConnectionRecord>;
  updateModelConnectionConfig(
    input: Parameters<HubStore["updateModelConnectionConfig"]>[0],
  ): Promise<ModelConnectionRecord | null>;
  refreshModelConnectionSecretIfCurrent(
    input: Parameters<HubStore["refreshModelConnectionSecretIfCurrent"]>[0],
  ): Promise<ModelConnectionRecord | null>;
  markModelConnectionExpiredIfSecretCurrent(
    input: Parameters<HubStore["markModelConnectionExpiredIfSecretCurrent"]>[0],
  ): Promise<ModelConnectionRecord | null>;
}
const CODEX_MODELS_URL = CHATGPT_CODEX_MODELS_URL;
/** Matches the Codex CLI release verified against the live catalog endpoint. */
export const CODEX_CLIENT_VERSION = CHATGPT_CODEX_CLIENT_VERSION;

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

export interface CodexModelCatalogOptions {
  /**
   * @deprecated Successful refreshes always persist rotated refresh tokens so
   * the connection is not locked out after rotation. Kept for callers that
   * still pass the old option.
   */
  persistRefresh?: boolean;
  now?: () => number;
}

function isRejectedRefresh(failure: unknown): boolean {
  return failure instanceof ChatGptRefreshError && failure.rejected;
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
  let currentRecord = await store.getModelConnection(CHATGPT_CONNECTION_ID);
  if (!currentRecord) {
    throw new CodexCatalogError(
      "chatgpt_not_connected",
      "Connect ChatGPT to load the live model list.",
      409,
    );
  }
  let currentCiphertext = await store.getModelConnectionSecret(CHATGPT_CONNECTION_ID);
  if (!currentCiphertext || !env.CONNECTOR_MASTER_KEY) {
    throw new CodexCatalogError(
      "chatgpt_not_connected",
      "Connect ChatGPT to load the live model list.",
      409,
    );
  }
  let config = parseConnectionConfig(currentRecord);
  let secret = await decryptChatGptSecret(currentCiphertext, env);
  if (!secret) {
    throw new CodexCatalogError(
      "chatgpt_reconnect_required",
      "ChatGPT needs to be reconnected to load the live model list.",
      409,
    );
  }

  let refreshed = false;
  let refreshAttempted = false;
  let refreshFailure: ChatGptRefreshError | Error | null = null;
  const refresh = async (refreshReason: string): Promise<boolean> => {
    if (refreshAttempted) return false;
    refreshAttempted = true;
    if (!secret?.refreshToken) {
      refreshFailure = new ChatGptRefreshError("no refresh token", { rejected: true });
      return false;
    }
    const expectedCiphertext = currentCiphertext!;
    try {
      const next = await refreshChatGptSecret(secret, activeFetch(), {
        refreshReason,
        now,
      });
      let persisted: Awaited<ReturnType<typeof persistRefreshedChatGptSecret>>;
      try {
        persisted = await persistRefreshedChatGptSecret(
          store,
          env,
          currentRecord!,
          expectedCiphertext,
          next,
        );
      } catch {
        throw new CodexCatalogError(
          "chatgpt_refresh_save_failed",
          "Could not save the refreshed ChatGPT sign-in. Try again.",
          502,
        );
      }
      if (!persisted) {
        // A concurrent login/refresh replaced the secret while our refresh was
        // in flight. Adopt the stored winner; never overwrite it.
        const latestCiphertext = await store.getModelConnectionSecret(CHATGPT_CONNECTION_ID);
        const latestRecord = await store.getModelConnection(CHATGPT_CONNECTION_ID);
        const latestSecret =
          latestCiphertext !== null
            ? await decryptChatGptSecret(latestCiphertext, env)
            : null;
        if (!latestRecord || latestCiphertext === null || !latestSecret) {
          throw new CodexCatalogError(
            "chatgpt_reconnect_required",
            "ChatGPT needs to be reconnected to load the live model list.",
            409,
          );
        }
        currentRecord = latestRecord;
        currentCiphertext = latestCiphertext;
        config = parseConnectionConfig(latestRecord);
        secret = latestSecret;
      } else {
        currentRecord = persisted.record;
        currentCiphertext = persisted.ciphertext;
        config = parseConnectionConfig(persisted.record);
        secret = next;
      }
      refreshed = true;
      refreshFailure = null;
      return true;
    } catch (error) {
      if (error instanceof CodexCatalogError) throw error;
      refreshFailure = error instanceof Error ? error : new Error("chatgpt refresh failed");
      return false;
    }
  };

  const expiresAt = secret.expiresAt ?? config.expiresAt;
  if (expiresAt !== undefined && expiresAt <= now() + REFRESH_WINDOW_MS) {
    let ok = false;
    try {
      ok = await refresh("proactive_expiry");
    } catch (error) {
      if (error instanceof CodexCatalogError) throw error;
    }
    if (!ok && expiresAt <= now()) {
      if (isRejectedRefresh(refreshFailure)) {
        await markChatGptConnectionExpiredIfCurrent(store, currentRecord, currentCiphertext);
      }
      throw new CodexCatalogError(
        "chatgpt_expired",
        "The ChatGPT sign-in expired. Reconnect ChatGPT and try again.",
        409,
      );
    }
  }

  const requestModels = async (): Promise<{ response: Response; raw: string }> => {
    const activeSecret = secret;
    if (!activeSecret) {
      throw new CodexCatalogError(
        "chatgpt_reconnect_required",
        "ChatGPT needs to be reconnected to load the live model list.",
        409,
      );
    }
    const accountId = activeSecret.accountId ?? config.accountId;
    const headers = chatGptBackendHeaders({
      authorization: `Bearer ${activeSecret.accessToken}`,
      ...(accountId ? { "chatgpt-account-id": accountId } : {}),
    });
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

  if (
    (result.response.status === 401 ||
      (result.response.status === 403 && !isEdgeBlockResponse(result.response))) &&
    secret.refreshToken &&
    !refreshAttempted
  ) {
    let ok = false;
    try {
      ok = await refresh("unauthorized_recovery");
    } catch (error) {
      if (error instanceof CodexCatalogError) throw error;
    }
    if (ok) {
      result = await requestModels();
    }
  }

  if (!result.response.ok) {
    const status = result.response.status;
    if ((status === 401 || status === 403) && isRejectedRefresh(refreshFailure)) {
      await markChatGptConnectionExpiredIfCurrent(store, currentRecord, currentCiphertext);
      throw new CodexCatalogError(
        "chatgpt_expired",
        "The ChatGPT sign-in expired. Reconnect ChatGPT and try again.",
        409,
      );
    }
    const message =
      status === 401
        ? "ChatGPT rejected the model list request. Reconnect ChatGPT and try again."
        : `ChatGPT could not load the live model list (HTTP ${status}). Try again.`;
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
  // Merge only modelId atomically so a concurrent token refresh/rotation and
  // its newer config metadata are preserved.
  const updated = await store.updateModelConnectionConfig({
    id: CHATGPT_CONNECTION_ID,
    kind: "chatgpt_legacy",
    label: normalizeConnectionLabel("chatgpt_legacy", record.label) || CHATGPT_CONNECTION_LABEL,
    configPatch: { modelId },
  });
  if (!updated) {
    return {
      ok: false,
      error: "ChatGPT connection not found",
      errorCode: "chatgpt_not_connected",
      status: 409,
    };
  }
  return { ok: true, catalog, record: updated };
}
