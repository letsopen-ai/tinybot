import {
  createModels,
  createProvider,
  type Model,
  type Models,
} from "@earendil-works/pi-ai";
import { stream as completionsStream, streamSimple as completionsStreamSimple } from "@earendil-works/pi-ai/api/openai-completions";
import { stream as codexStream, streamSimple as codexStreamSimple } from "@earendil-works/pi-ai/api/openai-codex-responses";
import { createAI } from "agents/models/pi-ai";
import {
  API_OPENCODE_GO_BASE_URL,
  API_OPENROUTER_BASE_URL,
  type ApiBlocked,
  type ApiConnection,
} from "@tinybots/protocol";
import type { ModelConnectionKind, ModelConnectionRecord } from "../hub/store";
import { validateRemoteUrl } from "../connectors/address";
import { decryptSecret, encryptSecret } from "./crypto";
import {
  defaultModelIdForProvider,
  lookupProviderModel,
  setProviderCatalogFetchForTests,
} from "./provider-catalog";
import {
  CHATGPT_CHAT_BASE_URL,
  CHATGPT_CODEX_CLIENT_VERSION,
  CHATGPT_CODEX_ORIGINATOR,
  CHATGPT_CODEX_USER_AGENT,
  CHATGPT_OAUTH_CLIENT_ID,
  CHATGPT_OAUTH_TOKEN_URL,
  chatGptAuthHeaders,
} from "./chatgpt-client";

export interface GatewayConfig {
  gatewayId?: string;
  modelId?: string;
}

export interface CustomConfig {
  baseUrl?: string;
  modelId?: string;
}

export interface ChatGptConfig {
  modelId?: string;
  accountId?: string;
  expiresAt?: number;
}

export interface ChatGptSecret {
  accessToken: string;
  refreshToken?: string;
  expiresAt?: number;
  accountId?: string;
}

export type ConnectionConfig = GatewayConfig & CustomConfig & ChatGptConfig;

export interface ModelEnv {
  AI?: Ai;
  CUSTOM_API_KEY?: string;
  CONNECTOR_MASTER_KEY?: string;
  AI_GATEWAY_ID?: string;
}

/**
 * Resolves the effective AI Gateway ID: explicit connection config wins, then
 * the optional Worker-level AI_GATEWAY_ID, then Cloudflare's "default".
 */
export function effectiveGatewayId(
  config: GatewayConfig,
  env: Pick<ModelEnv, "AI_GATEWAY_ID"> = {},
): string {
  const explicit = config.gatewayId?.trim();
  if (explicit) return explicit;
  const configuredDefault = env.AI_GATEWAY_ID?.trim();
  return configuredDefault || "default";
}

export interface ModelRef {
  provider: string;
  id: string;
}

export interface ModelRuntime {
  models: Models;
  model: ModelRef;
  kind: ModelConnectionRecord["kind"];
  modelId: string;
}

export type ConnectionProbe = (
  config: CustomConfig,
  apiKey: string,
) => Promise<"ok" | "unreachable" | "rejected">;

export interface ConnectionCheckOptions {
  now?: number;
  fetchImpl?: typeof fetch;
  probe?: ConnectionProbe;
  /** Per-bot model override; the connection's modelId is only the default. */
  modelId?: string | null;
  /** Recovery rebuilds the provider without a fresh reachability probe. */
  skipProbe?: boolean;
  /** Tests use a fake provider and do not touch the network or AI binding. */
  testMode?: boolean;
  testModels?: Models;
  testModel?: ModelRef;
}

let testFetch: typeof fetch | undefined;

/** Test-only hook so a custom endpoint can be mocked inside workerd. */
export function setModelFetchForTests(fetchImpl?: typeof fetch): void {
  testFetch = fetchImpl;
  setProviderCatalogFetchForTests(fetchImpl);
}

function activeFetch(explicit?: typeof fetch): typeof fetch {
  return explicit ?? testFetch ?? fetch;
}

/**
 * Model requests carry the custom API key or ChatGPT token. Never let fetch
 * follow a redirect: a 3xx response fails the request instead of forwarding
 * credentials or conversation content to another host.
 */
function noRedirectFetch(baseFetch: typeof fetch): typeof fetch {
  return ((input: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]) =>
    baseFetch(input, { ...(init ?? {}), redirect: "manual" })) as typeof fetch;
}

function effectiveModelId(config: ConnectionConfig, options: ConnectionCheckOptions): string | undefined {
  const override = options.modelId?.trim();
  return override && override.length > 0 ? override : config.modelId;
}

export const CHATGPT_DEFAULT_MODEL = "gpt-6.2-sol";
export const CHATGPT_CONNECTION_LABEL = "ChatGPT (Codex)";
const CHATGPT_BASE_URL = CHATGPT_CHAT_BASE_URL;
const OPENCODE_GO_LABEL = "OpenCode Go";
const OPENROUTER_LABEL = "OpenRouter";
const TINYBOTS_USER_AGENT = "tinybots/0.1.0";
const OPENROUTER_REFERER = "https://tinybots.letsopen.ai";

const ZERO_COST = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };

/** Clean display label; older stored rows may still hold the old token label. */
export function normalizeConnectionLabel(
  kind: ModelConnectionKind,
  label: string | undefined,
): string {
  if (kind === "chatgpt_legacy") {
    return !label || /legacy/i.test(label) ? CHATGPT_CONNECTION_LABEL : label;
  }
  if (kind === "ai_gateway") return label || "Cloudflare AI Gateway";
  if (kind === "opencode_go") return label || "OpenCode Go";
  if (kind === "openrouter") return label || "OpenRouter";
  return label || "Custom OpenAI-compatible API";
}

export function parseConnectionConfig(record: ModelConnectionRecord): ConnectionConfig {
  try {
    const parsed: unknown = JSON.parse(record.configJson);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as ConnectionConfig)
      : {};
  } catch {
    return {};
  }
}

export function describeConnection(record: ModelConnectionRecord): ApiConnection {
  const config = parseConnectionConfig(record);
  return {
    id: record.id,
    kind: record.kind,
    label: normalizeConnectionLabel(record.kind, record.label),
    status: record.status,
    config: {
      ...(config.gatewayId ? { gatewayId: config.gatewayId } : {}),
      ...(config.modelId ? { modelId: config.modelId } : {}),
      ...(config.baseUrl ? { baseUrl: config.baseUrl } : {}),
      ...(config.accountId ? { accountId: config.accountId } : {}),
      ...(config.expiresAt ? { expiresAt: config.expiresAt } : {}),
    },
    hasSecret: record.hasSecret,
    updatedAt: record.updatedAt,
  };
}

function blocked(
  reason: ApiBlocked["reason"],
  message: string,
  recovery: string,
  activeRun?: ApiBlocked["activeRun"],
): ApiBlocked {
  return { reason, message, recovery, nothingRan: true, ...(activeRun ? { activeRun } : {}) };
}

const BLOCKED_COPY: Record<ApiBlocked["reason"], { message: string; recovery: string }> = {
  no_connection: {
    message: "No cloud connection is configured. Set one up in Settings → Model, then send again.",
    recovery: "Open Model",
  },
  gateway_missing: {
    message: "Configure Cloudflare AI Gateway in Settings → Model, then send again.",
    recovery: "Open Model",
  },
  gateway_unreachable: {
    message: "Cloudflare AI Gateway is unreachable. Check the gateway ID in Settings → Model, then send again.",
    recovery: "Open Model",
  },
  gateway_rejected: {
    message: "Cloudflare AI Gateway rejected the request. Check the gateway model and provider keys, then send again.",
    recovery: "Open Model",
  },
  chatgpt_missing: {
    message: "Connect ChatGPT in Settings → Model, then send again.",
    recovery: "Open Model",
  },
  chatgpt_expired: {
    message: "Your ChatGPT connection expired. Reconnect ChatGPT in Settings → Model, then send again.",
    recovery: "Open Model",
  },
  custom_missing_settings: {
    message: "Configure the custom API in Settings → Model, then send again.",
    recovery: "Open Model",
  },
  custom_missing_key: {
    message: "Save a key for the custom API in Settings → Model, then send again.",
    recovery: "Open Model",
  },
  opencode_go_missing_key: {
    message: "Save an OpenCode Go API key in Settings → Model, then send again.",
    recovery: "Open Model",
  },
  openrouter_missing_key: {
    message: "Save an OpenRouter API key in Settings → Model, then send again.",
    recovery: "Open Model",
  },
  endpoint_unreachable: {
    message: "The custom endpoint is unreachable. Check the endpoint in Settings → Model, then send again.",
    recovery: "Open Model",
  },
  key_rejected: {
    message: "The custom endpoint rejected the key. Replace it in Settings → Model, then send again.",
    recovery: "Open Model",
  },
  bot_busy: {
    message: "This bot is already running a task. Stop it or wait for it to finish.",
    recovery: "Open the running session",
  },
  daily_limit: {
    message:
      "You reached today's daily limit and the hard stop is on. Raise or turn off the hard stop in Usage, then send again.",
    recovery: "Open Usage",
  },
  invalid_request: {
    message: "The request could not be started.",
    recovery: "Try again",
  },
};

export function blockedResult(
  reason: ApiBlocked["reason"],
  activeRun?: ApiBlocked["activeRun"],
): ApiBlocked {
  const copy = BLOCKED_COPY[reason];
  return blocked(reason, copy.message, copy.recovery, activeRun);
}

export function isBaseUrlHttps(value: string): boolean {
  return validateRemoteUrl(value).ok;
}

function trimTrailingSlash(value: string): string {
  return value.replace(/\/+$/, "");
}

async function defaultProbe(
  config: CustomConfig,
  apiKey: string,
  fetchImpl?: typeof fetch,
): Promise<"ok" | "unreachable" | "rejected"> {
  if (!config.baseUrl) {
    return "unreachable";
  }
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 2_500);
  try {
    const response = await activeFetch(fetchImpl)(`${trimTrailingSlash(config.baseUrl)}/models`, {
      method: "GET",
      headers: { authorization: `Bearer ${apiKey}` },
      redirect: "manual",
      signal: controller.signal,
    });
    if (response.status >= 300 && response.status < 400) {
      return "unreachable";
    }
    if (response.status === 401 || response.status === 403) {
      return "rejected";
    }
    return response.status >= 500 ? "unreachable" : "ok";
  } catch {
    return "unreachable";
  } finally {
    clearTimeout(timer);
  }
}

async function loadChatGptSecret(
  record: ModelConnectionRecord,
  secretCiphertext: string | null,
  env: ModelEnv,
): Promise<ChatGptSecret | null> {
  if (!secretCiphertext || !env.CONNECTOR_MASTER_KEY) {
    return null;
  }
  try {
    const plaintext = await decryptSecret(secretCiphertext, env.CONNECTOR_MASTER_KEY);
    const parsed: unknown = JSON.parse(plaintext);
    if (!parsed || typeof parsed !== "object") {
      return null;
    }
    const secret = parsed as ChatGptSecret;
    return typeof secret.accessToken === "string" && secret.accessToken.length > 0 ? secret : null;
  } catch {
    void record;
    return null;
  }
}

export class ChatGptRefreshError extends Error {
  readonly status: number | null;
  /** True when OpenAI rejected the stored credentials and reconnection is required. */
  readonly rejected: boolean;

  constructor(
    message: string,
    options: { status?: number; rejected?: boolean } = {},
  ) {
    super(message);
    this.name = "ChatGptRefreshError";
    this.status = options.status ?? null;
    this.rejected = options.rejected === true;
  }
}

export interface RefreshChatGptOptions {
  /** Matches the Codex CLI refresh telemetry field; defaults to proactive_expiry. */
  refreshReason?: string;
  now?: () => number;
}

function isRejectedRefreshStatus(status: number): boolean {
  return status === 400 || status === 401 || status === 403;
}

function accountIdFromJwtToken(token: unknown): string | undefined {
  if (typeof token !== "string") return undefined;
  const parts = token.split(".");
  if (parts.length !== 3 || !parts[1]) return undefined;
  try {
    const base64 = parts[1].replace(/-/g, "+").replace(/_/g, "/");
    const padded = base64 + "=".repeat((4 - (base64.length % 4)) % 4);
    const binary = atob(padded);
    const bytes = Uint8Array.from(binary, (char) => char.charCodeAt(0));
    const payload = JSON.parse(new TextDecoder().decode(bytes)) as Record<string, unknown>;
    const auth = payload["https://api.openai.com/auth"];
    if (auth && typeof auth === "object" && !Array.isArray(auth)) {
      const accountId = (auth as Record<string, unknown>).chatgpt_account_id;
      if (typeof accountId === "string" && accountId.trim().length > 0) return accountId.trim();
    }
    const accountId = payload.chatgpt_account_id;
    return typeof accountId === "string" && accountId.trim().length > 0
      ? accountId.trim()
      : undefined;
  } catch {
    return undefined;
  }
}

export async function refreshChatGptSecret(
  secret: ChatGptSecret,
  fetchImpl?: typeof fetch,
  options: RefreshChatGptOptions = {},
): Promise<ChatGptSecret> {
  if (!secret.refreshToken) {
    throw new ChatGptRefreshError("no refresh token", { rejected: true });
  }
  const fetcher = fetchImpl ?? activeFetch();
  const now = options.now ?? Date.now;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 8_000);
  let response: Response;
  let body: Record<string, unknown>;
  try {
    response = await fetcher(CHATGPT_OAUTH_TOKEN_URL, {
      method: "POST",
      headers: chatGptAuthHeaders("application/json"),
      body: JSON.stringify({
        client_id: CHATGPT_OAUTH_CLIENT_ID,
        grant_type: "refresh_token",
        refresh_token: secret.refreshToken,
        refresh_reason: options.refreshReason ?? "proactive_expiry",
      }),
      redirect: "manual",
      signal: controller.signal,
    });
    if (!response.ok) {
      throw new ChatGptRefreshError(`chatgpt refresh failed with ${response.status}`, {
        status: response.status,
        rejected: isRejectedRefreshStatus(response.status),
      });
    }
    try {
      body = (await response.json()) as Record<string, unknown>;
    } catch {
      throw new ChatGptRefreshError("chatgpt refresh returned an invalid response", {
        status: response.status,
      });
    }
  } catch (error) {
    if (error instanceof ChatGptRefreshError) throw error;
    throw new ChatGptRefreshError("chatgpt refresh request failed");
  } finally {
    clearTimeout(timer);
  }
  const accessToken = body.access_token;
  if (typeof accessToken !== "string" || accessToken.length === 0) {
    throw new ChatGptRefreshError("chatgpt refresh returned no access token", {
      status: response.status,
    });
  }
  const rawExpiresIn = body.expires_in;
  const parsedExpiresIn =
    typeof rawExpiresIn === "number"
      ? rawExpiresIn
      : typeof rawExpiresIn === "string" && rawExpiresIn.trim().length > 0
        ? Number(rawExpiresIn.trim())
        : NaN;
  const expiresIn =
    Number.isFinite(parsedExpiresIn) && parsedExpiresIn > 0 ? parsedExpiresIn : 3600;
  const refreshToken =
    typeof body.refresh_token === "string" && body.refresh_token.length > 0
      ? body.refresh_token
      : secret.refreshToken;
  const accountId =
    accountIdFromJwtToken(body.id_token) ??
    accountIdFromJwtToken(body.access_token) ??
    secret.accountId;
  return {
    ...secret,
    accessToken,
    refreshToken,
    ...(accountId ? { accountId } : {}),
    expiresAt: now() + Math.round(expiresIn * 1000),
  };
}

export interface CheckedConnection {
  record: ModelConnectionRecord;
  config: ConnectionConfig;
  /** Decrypted provider API key for the duration of this check only. */
  apiKey?: string;
  chatGptSecret?: ChatGptSecret;
  /** True when the pre-turn check refreshed and rotated the ChatGPT token. */
  refreshed?: boolean;
}

export interface CheckOk {
  ok: true;
  connection: CheckedConnection;
}

export interface CheckBlocked {
  ok: false;
  blocked: ApiBlocked;
}

/**
 * Pre-turn connection check. This is the only place a bot decides whether it
 * may start a run. It never falls back to another connection.
 */
export async function checkConnection(
  record: ModelConnectionRecord | null,
  env: ModelEnv,
  secretCiphertext: string | null,
  options: ConnectionCheckOptions = {},
): Promise<CheckOk | CheckBlocked> {
  const testMode = options.testMode === true;
  const now = options.now ?? Date.now();
  if (!record) {
    return { ok: false, blocked: blockedResult("no_connection") };
  }
  const config = parseConnectionConfig(record);

  if (record.kind === "ai_gateway") {
    // An empty Gateway ID uses Cloudflare's "default" gateway.
    if (!effectiveModelId(config, options)) {
      return { ok: false, blocked: blockedResult("gateway_missing") };
    }
    if (record.status === "unreachable") {
      return { ok: false, blocked: blockedResult("gateway_unreachable") };
    }
    if (record.status === "key_rejected") {
      return { ok: false, blocked: blockedResult("gateway_rejected") };
    }
    if (!testMode && !env.AI) {
      return { ok: false, blocked: blockedResult("gateway_unreachable") };
    }
    return {
      ok: true,
      connection: {
        record,
        config: { ...config, gatewayId: effectiveGatewayId(config, env) },
      },
    };
  }

  if (record.kind === "custom_openai") {
    if (!config.baseUrl || !effectiveModelId(config, options) || !isBaseUrlHttps(config.baseUrl)) {
      return { ok: false, blocked: blockedResult("custom_missing_settings") };
    }
    if (!env.CUSTOM_API_KEY) {
      return { ok: false, blocked: blockedResult("custom_missing_key") };
    }
    if (record.status === "key_rejected") {
      return { ok: false, blocked: blockedResult("key_rejected") };
    }
    if (record.status === "unreachable") {
      return { ok: false, blocked: blockedResult("endpoint_unreachable") };
    }
    if (!testMode && !options.skipProbe) {
      const probe = options.probe ?? ((probeConfig, key) => defaultProbe(probeConfig, key, options.fetchImpl));
      const result = await probe(config, env.CUSTOM_API_KEY);
      if (result === "rejected") {
        return { ok: false, blocked: blockedResult("key_rejected") };
      }
      if (result === "unreachable") {
        return { ok: false, blocked: blockedResult("endpoint_unreachable") };
      }
    }
    return { ok: true, connection: { record, config } };
  }

  if (record.kind === "opencode_go" || record.kind === "openrouter") {
    const apiKey = await decryptProviderApiKey(secretCiphertext, env.CONNECTOR_MASTER_KEY);
    if (!apiKey) {
      return {
        ok: false,
        blocked: blockedResult(
          record.kind === "opencode_go" ? "opencode_go_missing_key" : "openrouter_missing_key",
        ),
      };
    }
    const modelId =
      effectiveModelId(config, options) ?? defaultModelIdForProvider(record.kind);
    return {
      ok: true,
      connection: { record, config: { ...config, modelId }, apiKey },
    };
  }

  // chatgpt_legacy
  const secret = await loadChatGptSecret(record, secretCiphertext, env);
  if (!secret) {
    return {
      ok: false,
      blocked: blockedResult(
        record.status === "expired" ? "chatgpt_expired" : "chatgpt_missing",
      ),
    };
  }
  const expiresAt = secret.expiresAt ?? config.expiresAt;
  const needsRefresh = record.status === "expired" || (expiresAt !== undefined && expiresAt <= now + 60_000);
  if (needsRefresh) {
    if (testMode) {
      return { ok: false, blocked: blockedResult("chatgpt_expired") };
    }
    try {
      const refreshed = await refreshChatGptSecret(secret, activeFetch(options.fetchImpl), {
        refreshReason: "proactive_expiry",
        now: () => now,
      });
      return { ok: true, connection: { record, config, chatGptSecret: refreshed, refreshed: true } };
    } catch {
      return { ok: false, blocked: blockedResult("chatgpt_expired") };
    }
  }
  return { ok: true, connection: { record, config, chatGptSecret: secret } };
}

/** Persisted status for a refreshed ChatGPT token. */
export async function encryptChatGptSecret(
  secret: ChatGptSecret,
  masterSecret: string,
): Promise<string> {
  return encryptSecret(JSON.stringify(secret), masterSecret);
}

/** Encrypt a provider API key at rest; ciphertext only, never logged. */
export async function encryptProviderApiKey(
  apiKey: string,
  masterSecret: string,
): Promise<string> {
  return encryptSecret(apiKey, masterSecret);
}

/** Decrypt a stored provider API key; returns null when unavailable/corrupt. */
export async function decryptProviderApiKey(
  ciphertext: string | null,
  masterSecret: string | undefined,
): Promise<string | null> {
  if (!ciphertext || !masterSecret) return null;
  try {
    const plaintext = await decryptSecret(ciphertext, masterSecret);
    const key = plaintext.trim();
    return key.length > 0 ? key : null;
  } catch {
    return null;
  }
}

export function defaultConnectionLabel(kind: ModelConnectionRecord["kind"]): string {
  switch (kind) {
    case "ai_gateway":
      return "Cloudflare AI Gateway";
    case "chatgpt_legacy":
      return "ChatGPT (legacy token)";
    case "custom_openai":
      return "Custom OpenAI-compatible API";
    case "opencode_go":
      return OPENCODE_GO_LABEL;
    case "openrouter":
      return OPENROUTER_LABEL;
  }
}

function openAICompatibleModel<TApi extends "openai-completions" | "openai-codex-responses">(input: {
  provider: string;
  modelId: string;
  baseUrl: string;
  api: TApi;
  name?: string;
  input?: ("text" | "image")[];
  contextWindow?: number;
  maxTokens?: number;
  headers?: Record<string, string>;
  compat?: Record<string, unknown>;
}): Model<TApi> {
  return {
    id: input.modelId,
    name: input.name ?? input.modelId,
    api: input.api,
    provider: input.provider,
    baseUrl: input.baseUrl,
    reasoning: true,
    input: input.input ?? ["text", "image"],
    cost: ZERO_COST,
    contextWindow: input.contextWindow ?? 272_000,
    maxTokens: input.maxTokens ?? 32_000,
    ...(input.headers ? { headers: input.headers } : {}),
    ...(input.compat ? { compat: input.compat } : {}),
  } as unknown as Model<TApi>;
}

export function createModelRuntime(
  checked: CheckedConnection,
  env: ModelEnv,
  options: ConnectionCheckOptions = {},
): ModelRuntime {
  const { record, config } = checked;
  if (options.testMode && options.testModels && options.testModel) {
    return {
      models: options.testModels,
      model: options.testModel,
      kind: record.kind,
      modelId: options.testModel.id,
    };
  }

  if (record.kind === "ai_gateway") {
    if (!env.AI) {
      throw new Error("AI binding is not configured");
    }
    const modelId = effectiveModelId(config, options)!;
    const gatewayId = effectiveGatewayId(config, env);
    const ai = createAI({ binding: env.AI, id: gatewayId });
    const models = createModels();
    models.setProvider(ai.provider);
    const model = ai(modelId);
    return {
      models,
      model: { provider: model.provider, id: model.id },
      kind: record.kind,
      modelId: model.id,
    };
  }

  if (record.kind === "opencode_go" || record.kind === "openrouter") {
    const providerKind = record.kind;
    const modelId =
      effectiveModelId(config, options) ?? defaultModelIdForProvider(providerKind);
    const apiKey = checked.apiKey ?? "";
    if (!apiKey) {
      throw new Error(
        providerKind === "opencode_go"
          ? "OpenCode Go API key is missing"
          : "OpenRouter API key is missing",
      );
    }
    const meta = lookupProviderModel(providerKind, modelId);
    const isOpenCode = providerKind === "opencode_go";
    const providerId = isOpenCode ? "opencode-go" : "openrouter";
    const providerName = isOpenCode ? OPENCODE_GO_LABEL : OPENROUTER_LABEL;
    const baseUrl = isOpenCode ? API_OPENCODE_GO_BASE_URL : API_OPENROUTER_BASE_URL;
    const headers: Record<string, string> = isOpenCode
      ? { "User-Agent": TINYBOTS_USER_AGENT, "x-opencode-client": "tinybots" }
      : {
          "User-Agent": TINYBOTS_USER_AGENT,
          "HTTP-Referer": OPENROUTER_REFERER,
          "X-Title": "tinybots",
        };
    const model = openAICompatibleModel({
      provider: providerId,
      modelId,
      name: meta.name,
      baseUrl,
      api: "openai-completions",
      input: meta.input,
      contextWindow: meta.contextWindow,
      maxTokens: meta.maxTokens,
      headers,
      ...(isOpenCode
        ? {
            compat: {
              supportsStore: false,
              supportsStrictMode: true,
              maxTokensField: "max_tokens",
            },
          }
        : {}),
    });
    const fallbackOpenCodeSession = `tinybots-${record.id}-${modelId}`;
    const withOpenCodeSession = <
      T extends { sessionId?: string; headers?: Record<string, string | null> },
    >(
      streamOptions: T | undefined,
    ): T | undefined => {
      if (!isOpenCode) return streamOptions;
      const sessionId = streamOptions?.sessionId || fallbackOpenCodeSession;
      const existing = streamOptions?.headers ?? {};
      const hasHeader = Object.keys(existing).some(
        (name) => name.toLowerCase() === "x-opencode-session",
      );
      if (hasHeader && streamOptions) return streamOptions;
      return {
        ...(streamOptions ?? ({} as T)),
        headers: { ...existing, "x-opencode-session": sessionId },
      };
    };
    const provider = createProvider({
      id: providerId,
      name: providerName,
      baseUrl,
      auth: {
        apiKey: {
          name: isOpenCode ? "OpenCode Go API key" : "OpenRouter API key",
          resolve: async () => ({ auth: { apiKey } }),
        },
      },
      models: [model],
      api: {
        "openai-completions": {
          stream: (streamModel, context, streamOptions) =>
            completionsStream(
              streamModel as Model<"openai-completions">,
              context,
              {
                ...withOpenCodeSession(streamOptions),
                fetch: noRedirectFetch(activeFetch(streamOptions?.fetch)),
              },
            ),
          streamSimple: (streamModel, context, streamOptions) =>
            completionsStreamSimple(
              streamModel as Model<"openai-completions">,
              context,
              {
                ...withOpenCodeSession(streamOptions),
                fetch: noRedirectFetch(activeFetch(streamOptions?.fetch)),
              },
            ),
        },
      },
    });
    const models = createModels();
    models.setProvider(provider);
    return {
      models,
      model: { provider: providerId, id: modelId },
      kind: record.kind,
      modelId,
    };
  }

  if (record.kind === "custom_openai") {
    const modelId = effectiveModelId(config, options)!;
    const baseUrl = trimTrailingSlash(config.baseUrl!);
    const apiKey = env.CUSTOM_API_KEY ?? "";
    const provider = createProvider({
      id: "custom",
      name: "Custom OpenAI-compatible API",
      baseUrl,
      auth: {
        apiKey: {
          name: "Custom API key",
          resolve: async () => ({ auth: { apiKey } }),
        },
      },
      models: [
        openAICompatibleModel({
          provider: "custom",
          modelId,
          baseUrl,
          api: "openai-completions",
        }),
      ],
      api: {
        "openai-completions": {
          stream: (model, context, streamOptions) =>
            completionsStream(model as Model<"openai-completions">, context, {
              ...streamOptions,
              fetch: noRedirectFetch(activeFetch(streamOptions?.fetch)),
            }),
          streamSimple: (model, context, streamOptions) =>
            completionsStreamSimple(model as Model<"openai-completions">, context, {
              ...streamOptions,
              fetch: noRedirectFetch(activeFetch(streamOptions?.fetch)),
            }),
        },
      },
    });
    const models = createModels();
    models.setProvider(provider);
    return {
      models,
      model: { provider: "custom", id: modelId },
      kind: record.kind,
      modelId,
    };
  }

  const secret = checked.chatGptSecret;
  if (!secret) {
    throw new Error("ChatGPT token is missing");
  }
  const modelId = effectiveModelId(config, options) ?? CHATGPT_DEFAULT_MODEL;
  const baseUrl = CHATGPT_BASE_URL;
  const accountId = secret.accountId ?? config.accountId;
  const provider = createProvider({
    id: "chatgpt-legacy",
    name: CHATGPT_CONNECTION_LABEL,
    baseUrl,
    auth: {
      apiKey: {
        name: "ChatGPT token",
        resolve: async () => ({
          auth: {
            apiKey: secret.accessToken,
            ...(accountId ? { headers: { "chatgpt-account-id": accountId } } : {}),
          },
        }),
      },
    },
    models: [
      openAICompatibleModel({
        provider: "chatgpt-legacy",
        modelId,
        baseUrl,
        api: "openai-codex-responses",
        headers: {
          "user-agent": CHATGPT_CODEX_USER_AGENT,
          originator: CHATGPT_CODEX_ORIGINATOR,
          version: CHATGPT_CODEX_CLIENT_VERSION,
        },
      }),
    ],
    api: {
      "openai-codex-responses": {
        stream: (model, context, streamOptions) =>
          codexStream(model as Model<"openai-codex-responses">, context, {
            ...streamOptions,
            fetch: noRedirectFetch(activeFetch(streamOptions?.fetch)),
          }),
        streamSimple: (model, context, streamOptions) =>
          codexStreamSimple(model as Model<"openai-codex-responses">, context, {
            ...streamOptions,
            fetch: noRedirectFetch(activeFetch(streamOptions?.fetch)),
          }),
      },
    },
  });
  const models = createModels();
  models.setProvider(provider);
  return {
    models,
    model: { provider: "chatgpt-legacy", id: modelId },
    kind: record.kind,
    modelId,
  };
}
