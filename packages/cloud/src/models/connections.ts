import {
  createModels,
  createProvider,
  type Model,
  type Models,
} from "@earendil-works/pi-ai";
import { stream as completionsStream, streamSimple as completionsStreamSimple } from "@earendil-works/pi-ai/api/openai-completions";
import { stream as codexStream, streamSimple as codexStreamSimple } from "@earendil-works/pi-ai/api/openai-codex-responses";
import { createAI } from "agents/models/pi-ai";
import type { ApiBlocked, ApiConnection } from "@tinybots/protocol";
import type { ModelConnectionKind, ModelConnectionRecord } from "../hub/store";
import { validateRemoteUrl } from "../connectors/address";
import { decryptSecret, encryptSecret } from "./crypto";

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
const CHATGPT_BASE_URL = "https://chatgpt.com/backend-api";
const OPENAI_TOKEN_URL = "https://auth.openai.com/oauth/token";
const OPENAI_OAUTH_CLIENT_ID = "app_EMoamEEZ73f0CkXaXp7hrann";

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

export async function refreshChatGptSecret(
  secret: ChatGptSecret,
  fetchImpl: typeof fetch = fetch,
): Promise<ChatGptSecret> {
  if (!secret.refreshToken) {
    throw new Error("no refresh token");
  }
  const response = await fetchImpl(OPENAI_TOKEN_URL, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      client_id: OPENAI_OAUTH_CLIENT_ID,
      grant_type: "refresh_token",
      refresh_token: secret.refreshToken,
    }),
    redirect: "manual",
  });
  if (!response.ok) {
    throw new Error(`chatgpt refresh failed with ${response.status}`);
  }
  const body = (await response.json()) as Record<string, unknown>;
  const accessToken = body.access_token;
  if (typeof accessToken !== "string" || accessToken.length === 0) {
    throw new Error("chatgpt refresh returned no access token");
  }
  const expiresIn = typeof body.expires_in === "number" ? body.expires_in : 3600;
  return {
    ...secret,
    accessToken,
    refreshToken:
      typeof body.refresh_token === "string" && body.refresh_token.length > 0
        ? body.refresh_token
        : secret.refreshToken,
    expiresAt: Date.now() + expiresIn * 1000,
  };
}

export interface CheckedConnection {
  record: ModelConnectionRecord;
  config: ConnectionConfig;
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
    if (!config.gatewayId || !effectiveModelId(config, options)) {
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
    return { ok: true, connection: { record, config } };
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
    if (record.status === "expired" || testMode) {
      return { ok: false, blocked: blockedResult("chatgpt_expired") };
    }
    try {
      const refreshed = await refreshChatGptSecret(secret, activeFetch(options.fetchImpl));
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

function openAICompatibleModel(input: {
  provider: string;
  modelId: string;
  baseUrl: string;
  api: "openai-completions" | "openai-codex-responses";
}): Model<string> {
  return {
    id: input.modelId,
    name: input.modelId,
    api: input.api,
    provider: input.provider,
    baseUrl: input.baseUrl,
    reasoning: true,
    input: ["text", "image"],
    cost: ZERO_COST,
    contextWindow: 272_000,
    maxTokens: 32_000,
  };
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
    const gatewayId = config.gatewayId!;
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
