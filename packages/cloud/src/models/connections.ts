import {
  createAssistantMessageEventStream,
  createModels,
  createProvider,
  type AssistantMessageEventStream,
  type Model,
  type Models,
  type Provider,
} from "@earendil-works/pi-ai";
import { stream as completionsStream, streamSimple as completionsStreamSimple } from "@earendil-works/pi-ai/api/openai-completions";
import { stream as codexStream, streamSimple as codexStreamSimple } from "@earendil-works/pi-ai/api/openai-codex-responses";
import { OPENAI_CODEX_MODELS } from "@earendil-works/pi-ai/providers/openai-codex.models";
import { createAI } from "agents/models/pi-ai";
import {
  API_OPENCODE_GO_BASE_URL,
  API_OPENROUTER_BASE_URL,
  type ApiBlocked,
  type ApiConnection,
} from "@tinybots/protocol";
import type { HubStore, ModelConnectionKind, ModelConnectionRecord } from "../hub/store";
import { validateRemoteUrl } from "../connectors/address";
import { decryptSecret, encryptSecret, type SecretBinding } from "./crypto";
import {
  defaultModelIdForProvider,
  lookupProviderModel,
  setProviderCatalogFetchForTests,
} from "./provider-catalog";
import {
  classifyProviderCfMitigated,
  classifyProviderContentType,
  classifyProviderError,
  isEdgeBlockResponse,
  parseProviderErrorMessage,
  parseUpstreamErrorBody,
  providerRequestIdFromHeaders,
  safeProviderCfMitigated,
  safeProviderContentType,
  safeProviderErrorCode,
  safeProviderErrorParam,
  safeProviderErrorReason,
  safeProviderIdentifier,
  safeProviderRequestId,
  type ProviderCfMitigated,
  type ProviderContentType,
  type ProviderErrorEvent,
  type ProviderErrorReason,
} from "./provider-errors";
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
  /**
   * `hub`: the key is encrypted on this row and belongs to this baseUrl. The
   * Worker's CUSTOM_API_KEY is then never used, not even when the row's key is
   * missing or unreadable. Absent: the key is the CUSTOM_API_KEY Worker secret.
   */
  keySource?: "hub";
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

const CHATGPT_CONNECTION_ID = "chatgpt_legacy";

/**
 * Async persistence surface used by refresh/streaming paths. HubDO implements
 * these methods; tests can provide an in-memory fake.
 */
export interface ChatGptConnectionStore {
  getModelConnection(id: string): Promise<ModelConnectionRecord | null>;
  getModelConnectionSecret(id: string): Promise<string | null>;
  refreshModelConnectionSecretIfCurrent(
    input: Parameters<HubStore["refreshModelConnectionSecretIfCurrent"]>[0],
  ): Promise<ModelConnectionRecord | null>;
  markModelConnectionExpiredIfSecretCurrent(
    input: Parameters<HubStore["markModelConnectionExpiredIfSecretCurrent"]>[0],
  ): Promise<ModelConnectionRecord | null>;
}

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
  /** Optional persisted connection store for expiry/rotation safety. */
  store?: ChatGptConnectionStore;
  /** Tests use a fake provider and do not touch the network or AI binding. */
  testMode?: boolean;
  testModels?: Models;
  testModel?: ModelRef;
  /** Receives structured, sanitised provider failures for logging and copy. */
  onProviderError?: (error: ProviderErrorEvent) => void;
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

function loadNodeZlib(): { zstdDecompressSync?: (input: Uint8Array) => Uint8Array } | null {
  if (typeof process === "undefined" || typeof process.getBuiltinModule !== "function") {
    return null;
  }
  try {
    return process.getBuiltinModule("node:zlib") as {
      zstdDecompressSync?: (input: Uint8Array) => Uint8Array;
    } | null;
  } catch {
    return null;
  }
}

/**
 * The ChatGPT Codex backend rejects zstd-compressed SSE request bodies above
 * its 128 KiB request threshold with HTTP 400 {"detail":"Bad Request"} while
 * the same JSON passes uncompressed. Send the decompressed JSON instead.
 */
export function decodeCodexRequestBody(
  init: Parameters<typeof fetch>[1],
  headers: Headers,
): { init: Parameters<typeof fetch>[1]; headers: Headers } {
  if (!init?.body || headers.get("content-encoding")?.toLowerCase() !== "zstd") {
    return { init, headers };
  }
  const zlib = loadNodeZlib();
  if (!zlib?.zstdDecompressSync) return { init, headers };
  const body = init.body;
  let bytes: Uint8Array | null = null;
  if (body instanceof Uint8Array) bytes = body;
  else if (body instanceof ArrayBuffer) bytes = new Uint8Array(body);
  else if (ArrayBuffer.isView(body)) {
    bytes = new Uint8Array(body.buffer, body.byteOffset, body.byteLength);
  }
  if (!bytes) return { init, headers };
  try {
    const decoded = new Uint8Array(zlib.zstdDecompressSync(bytes));
    const nextHeaders = new Headers(headers);
    nextHeaders.delete("content-encoding");
    return { init: { ...init, body: decoded }, headers: nextHeaders };
  } catch {
    return { init, headers };
  }
}

interface ProviderErrorMeta {
  connectionKind: string;
  connectionId: string;
}

const REPORT_REFRESH_ERROR = Symbol("reportRefreshError");

interface RefreshErrorReport {
  reason: "refresh_expired" | "refresh_failed";
  status: number | null;
  code: string | null;
  param: string | null;
  requestId: string | null;
  contentType: ProviderContentType | null;
  cfMitigated: ProviderCfMitigated | null;
}

type LoggingFetch = typeof fetch & {
  [REPORT_REFRESH_ERROR]?: (event: RefreshErrorReport) => void;
};

type StreamLike = (
  model: Model<any>,
  context: any,
  options?: any,
) => AssistantMessageEventStream;

function wrapProviderErrors(
  provider: Provider,
  meta: ProviderErrorMeta,
  onError: ((error: ProviderErrorEvent) => void) | undefined,
): Provider {
  if (!onError) return provider;
  const wrapStream = (original: StreamLike): StreamLike => {
    return (model, context, options) => {
      const providerSessionId =
        typeof options?.sessionId === "string"
          ? safeProviderIdentifier(options.sessionId, "") || null
          : null;
      const state: {
        lastResponseFailed: boolean;
        lastReason: ProviderErrorReason | null;
        refreshReported: boolean;
        status: number | null;
        requestId: string | null;
      } = {
        lastResponseFailed: false,
        lastReason: null,
        refreshReported: false,
        status: null,
        requestId: null,
      };
      const makeEvent = (
        reason: ProviderErrorReason,
        status: number | null,
        code: string | null,
        param: string | null = null,
        overrides?: {
          requestId?: string | null;
          contentType?: ProviderContentType | null;
          cfMitigated?: ProviderCfMitigated | null;
        },
      ): ProviderErrorEvent => ({
        provider: safeProviderIdentifier(model.provider),
        model: safeProviderIdentifier(model.id),
        status:
          typeof status === "number" && status >= 100 && status <= 599 ? status : null,
        code: safeProviderErrorCode(code),
        param: safeProviderErrorParam(param),
        reason: safeProviderErrorReason(reason),
        requestId: safeProviderRequestId(
          overrides && "requestId" in overrides ? overrides.requestId : state.requestId,
        ),
        contentType: safeProviderContentType(overrides?.contentType ?? null),
        cfMitigated: safeProviderCfMitigated(overrides?.cfMitigated ?? null),
        connectionKind: safeProviderIdentifier(meta.connectionKind),
        connectionId: safeProviderIdentifier(meta.connectionId),
        ...(providerSessionId ? { providerSessionId } : {}),
      });
      const report = (event: ProviderErrorEvent) => {
        try {
          onError(event);
        } catch {
          // Diagnostics must never turn a provider error into a transport retry.
        }
      };
      const isAbortLike = (error: unknown): boolean => {
        if (!error || typeof error !== "object") return false;
        const name = "name" in error ? String((error as { name?: unknown }).name) : "";
        return name === "AbortError" || name === "ResponseAborted";
      };
      const modelHost = (() => {
        try {
          return new URL(model.baseUrl).host.toLowerCase();
        } catch {
          return null;
        }
      })();
      const requestHost = (input: Parameters<typeof fetch>[0]): string | null => {
        try {
          const url =
            input instanceof Request
              ? input.url
              : input instanceof URL
                ? input.href
                : String(input);
          return new URL(url).host.toLowerCase();
        } catch {
          return null;
        }
      };
      const baseFetch = activeFetch(options?.fetch);
      const loggingFetch: LoggingFetch = async (input, init) => {
        // Auth refresh endpoints (for example auth.openai.com) are not model
        // provider calls and must not be logged as model failures.
        if (modelHost && requestHost(input) !== modelHost) {
          return baseFetch(input, init);
        }
        if (init?.signal?.aborted) return baseFetch(input, init);
        let response: Response;
        try {
          response = await baseFetch(input, init);
        } catch (error) {
          if (!init?.signal?.aborted && !isAbortLike(error)) {
            const raw = error instanceof Error ? error.message : String(error);
            const parsed = parseProviderErrorMessage(raw);
            const reason = classifyProviderError(
              parsed.message || raw,
              parsed.status,
              parsed.code,
            );
            state.lastResponseFailed = true;
            state.lastReason = reason;
            state.status = parsed.status;
            report(makeEvent(reason, parsed.status, parsed.code, parsed.param));
          }
          throw error;
        }
        state.status = response.status;
        const requestId = providerRequestIdFromHeaders(response.headers);
        if (requestId) state.requestId = requestId;
        if (response.ok) {
          state.lastResponseFailed = false;
          state.lastReason = null;
        } else if (!init?.signal?.aborted) {
          let raw = "";
          try {
            raw = await response.clone().text();
          } catch {
            // Ignore an unreadable error body; status still gets logged.
          }
          const parsed = parseUpstreamErrorBody(raw);
          const contentType = classifyProviderContentType(response.headers.get("content-type"));
          const cfMitigated = classifyProviderCfMitigated(response.headers.get("cf-mitigated"));
          const reason = classifyProviderError(
            raw || response.statusText,
            response.status,
            parsed.code,
          );
          state.lastResponseFailed = true;
          state.lastReason = reason;
          report(
            makeEvent(reason, response.status, parsed.code, parsed.param, {
              contentType,
              cfMitigated,
            }),
          );
        }
        return response;
      };
      loggingFetch[REPORT_REFRESH_ERROR] = (refreshEvent) => {
        state.refreshReported = true;
        state.lastReason = refreshEvent.reason;
        report(
          makeEvent(
            refreshEvent.reason,
            refreshEvent.status,
            refreshEvent.code,
            refreshEvent.param,
            {
              requestId: refreshEvent.requestId,
              contentType: refreshEvent.contentType,
              cfMitigated: refreshEvent.cfMitigated,
            },
          ),
        );
      };
      const inner = original.call(provider, model, context, {
        ...(options ?? {}),
        fetch: loggingFetch,
      });
      const outer = createAssistantMessageEventStream();
      void (async () => {
        try {
          for await (const event of inner) {
            if (event.type === "error") {
              const raw = event.error.errorMessage ?? "";
              const parsed = parseProviderErrorMessage(raw, state.status);
              const reason = classifyProviderError(
                parsed.message || raw,
                parsed.status ?? state.status,
                parsed.code,
              );
              const aborted =
                Boolean(options?.signal?.aborted) || event.reason === "aborted";
              const isRefreshReason =
                reason === "refresh_expired" || reason === "refresh_failed";
              if (
                !aborted &&
                !(isRefreshReason && state.refreshReported) &&
                (!state.lastResponseFailed || isRefreshReason)
              ) {
                state.lastReason = reason;
                report(makeEvent(reason, parsed.status, parsed.code, parsed.param));
              }
              outer.push(event);
              continue;
            }
            outer.push(event);
          }
        } catch (error) {
          const aborted = Boolean(options?.signal?.aborted) || isAbortLike(error);
          const raw = error instanceof Error ? error.message : String(error);
          const parsed = parseProviderErrorMessage(raw, state.status);
          const reason = classifyProviderError(
            parsed.message || raw,
            parsed.status ?? state.status,
            parsed.code,
          );
          const isRefreshReason =
            reason === "refresh_expired" || reason === "refresh_failed";
          if (
            !aborted &&
            !(isRefreshReason && state.refreshReported) &&
            (!state.lastResponseFailed || isRefreshReason)
          ) {
            state.lastReason = reason;
            report(makeEvent(reason, parsed.status, parsed.code, parsed.param));
          }
          outer.push({
            type: "error",
            reason: aborted ? "aborted" : "error",
            error: {
              role: "assistant",
              content: [],
              api: model.api,
              provider: model.provider,
              model: model.id,
              usage: {
                input: 0,
                output: 0,
                cacheRead: 0,
                cacheWrite: 0,
                totalTokens: 0,
                cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
              },
              stopReason: aborted ? "aborted" : "error",
              errorMessage: raw || (aborted ? "Request was aborted" : "provider error"),
              timestamp: Date.now(),
            } as any,
          });
        }
      })();
      return outer;
    };
  };
  return new Proxy(provider, {
    get(target, prop, receiver) {
      if (prop === "stream") return wrapStream(target.stream as unknown as StreamLike);
      if (prop === "streamSimple") return wrapStream(target.streamSimple as unknown as StreamLike);
      const value = Reflect.get(target, prop, receiver) as unknown;
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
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
      ...(config.keySource ? { keySource: config.keySource } : {}),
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
    message: "This chat is already running a task. Stop it or wait for it to finish.",
    recovery: "Open the running chat",
  },
  too_many_runs: {
    message:
      "Too many chats running at once for this bot (limit 3). Stop one or wait for a chat to finish, then send again.",
    recovery: "Try again",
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
  /** Allowlisted OAuth/upstream error code from the refresh response. */
  readonly code: string | null;
  /** Allowlisted upstream error param from the refresh response. */
  readonly param: string | null;
  /** Allowlisted request/correlation id from the refresh response. */
  readonly requestId: string | null;
  /** Fixed Content-Type category from the refresh response. */
  readonly contentType: ProviderContentType | null;
  /** Fixed Cloudflare mitigation flag from the refresh response. */
  readonly cfMitigated: ProviderCfMitigated | null;

  constructor(
    message: string,
    options: {
      status?: number;
      rejected?: boolean;
      code?: string | null;
      param?: string | null;
      requestId?: string | null;
      contentType?: ProviderContentType | null;
      cfMitigated?: ProviderCfMitigated | null;
    } = {},
  ) {
    super(message);
    this.name = "ChatGptRefreshError";
    this.status = options.status ?? null;
    this.rejected = options.rejected === true;
    this.code = safeProviderErrorCode(options.code);
    this.param = safeProviderErrorParam(options.param);
    this.requestId = safeProviderRequestId(options.requestId);
    this.contentType = safeProviderContentType(options.contentType);
    this.cfMitigated = safeProviderCfMitigated(options.cfMitigated);
  }
}

export interface RefreshChatGptOptions {
  /** Matches the Codex CLI refresh telemetry field; defaults to proactive_expiry. */
  refreshReason?: string;
  now?: () => number;
}

const REJECTED_REFRESH_ERROR_CODES: ReadonlySet<string> = new Set([
  "expired_token",
  "invalid_client",
  "invalid_grant",
  "invalid_token",
  "refresh_token_expired",
  "refresh_token_invalidated",
  "refresh_token_reused",
  "token_expired",
  "token_revoked",
  "unauthorized",
  "unauthorized_client",
]);

function isRejectedRefreshResponse(input: {
  status: number;
  code: string | null;
  contentType: ProviderContentType | null;
  cfMitigated: ProviderCfMitigated | null;
}): boolean {
  if (input.cfMitigated !== null || input.contentType === "html") return false;
  if (input.code && REJECTED_REFRESH_ERROR_CODES.has(input.code)) return true;
  // A bare HTTP 401 from the token endpoint without an edge-block indicator
  // still indicates rejected credentials; opaque 400/403 without an OAuth
  // rejection code (for example WAF, bot-check, or region blocks) must not
  // mark the stored connection expired.
  if (input.status === 401 && !input.code) return true;
  return false;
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
      let raw = "";
      try {
        raw = await response.text();
      } catch {
        // Ignore an unreadable error body; status/header diagnostics still apply.
      }
      const parsed = parseUpstreamErrorBody(raw);
      const requestId = providerRequestIdFromHeaders(response.headers);
      const contentType = classifyProviderContentType(response.headers.get("content-type"));
      const cfMitigated = classifyProviderCfMitigated(response.headers.get("cf-mitigated"));
      throw new ChatGptRefreshError(`chatgpt refresh failed with ${response.status}`, {
        status: response.status,
        rejected: isRejectedRefreshResponse({
          status: response.status,
          code: parsed.code,
          contentType,
          cfMitigated,
        }),
        code: parsed.code,
        param: parsed.param,
        requestId,
        contentType,
        cfMitigated,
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

/**
 * Persists a refreshed ChatGPT secret only if the stored ciphertext still
 * matches the one the refresh was derived from. Returns null when a concurrent
 * login/refresh already rotated the secret (so this result must not overwrite
 * the newer one). The config merge preserves newer fields such as modelId.
 */
export async function persistRefreshedChatGptSecret(
  store: ChatGptConnectionStore,
  env: Pick<ModelEnv, "CONNECTOR_MASTER_KEY">,
  record: ModelConnectionRecord,
  expectedCiphertext: string,
  secret: ChatGptSecret,
): Promise<{ record: ModelConnectionRecord; ciphertext: string } | null> {
  if (!env.CONNECTOR_MASTER_KEY) {
    throw new Error("CONNECTOR_MASTER_KEY is missing");
  }
  const ciphertext = await encryptChatGptSecret(secret, env.CONNECTOR_MASTER_KEY);
  const updated = await store.refreshModelConnectionSecretIfCurrent({
    id: record.id,
    kind: "chatgpt_legacy",
    label: normalizeConnectionLabel("chatgpt_legacy", record.label),
    expectedSecret: expectedCiphertext,
    encryptedSecret: ciphertext,
    ...(secret.accountId ? { accountId: secret.accountId } : {}),
    ...(secret.expiresAt !== undefined ? { expiresAt: secret.expiresAt } : {}),
  });
  return updated ? { record: updated, ciphertext } : null;
}

/** Marks expired only if the failing secret is still the current one. */
export async function markChatGptConnectionExpiredIfCurrent(
  store: Pick<ChatGptConnectionStore, "markModelConnectionExpiredIfSecretCurrent">,
  record: ModelConnectionRecord,
  expectedCiphertext: string,
): Promise<ModelConnectionRecord | null> {
  try {
    return await store.markModelConnectionExpiredIfSecretCurrent({
      id: record.id,
      kind: "chatgpt_legacy",
      label: normalizeConnectionLabel("chatgpt_legacy", record.label),
      expectedSecret: expectedCiphertext,
    });
  } catch {
    return null;
  }
}

/**
 * Persists a proactive pre-turn refresh safely (compare-and-swap against the
 * ciphertext it was derived from), then updates the in-memory checked
 * connection to the winning stored secret if another writer won the race.
 */
export async function persistCheckedChatGptRefresh(
  store: ChatGptConnectionStore,
  env: ModelEnv,
  checked: CheckedConnection,
): Promise<void> {
  if (!checked.refreshed || !checked.chatGptSecret || !checked.secretCiphertext) return;
  try {
    const persisted = await persistRefreshedChatGptSecret(
      store,
      env,
      checked.record,
      checked.secretCiphertext,
      checked.chatGptSecret,
    );
    if (persisted) {
      checked.record = persisted.record;
      checked.config = parseConnectionConfig(persisted.record);
      checked.secretCiphertext = persisted.ciphertext;
      return;
    }
    const latestCiphertext = await store.getModelConnectionSecret(checked.record.id);
    const latestRecord = await store.getModelConnection(checked.record.id);
    const latestSecret =
      latestRecord && latestCiphertext
        ? await loadChatGptSecret(latestRecord, latestCiphertext, env)
        : null;
    if (latestRecord && latestCiphertext && latestSecret) {
      checked.record = latestRecord;
      checked.config = parseConnectionConfig(latestRecord);
      checked.chatGptSecret = latestSecret;
      checked.secretCiphertext = latestCiphertext;
    }
  } catch {
    // A failed save keeps the refreshed token in memory for this turn.
  }
}

export interface CheckedConnection {
  record: ModelConnectionRecord;
  config: ConnectionConfig;
  /** Provider API key for the duration of this check only. */
  apiKey?: string;
  chatGptSecret?: ChatGptSecret;
  /** Ciphertext the ChatGPT secret was derived from, for CAS writes. */
  secretCiphertext?: string;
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
    const apiKey =
      config.keySource === "hub"
        ? await decryptProviderApiKey(
            secretCiphertext,
            env.CONNECTOR_MASTER_KEY,
            modelSecretBinding(record.kind, config.baseUrl),
          )
        : env.CUSTOM_API_KEY;
    if (!apiKey) {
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
      const result = await probe(config, apiKey);
      if (result === "rejected") {
        return { ok: false, blocked: blockedResult("key_rejected") };
      }
      if (result === "unreachable") {
        return { ok: false, blocked: blockedResult("endpoint_unreachable") };
      }
    }
    return { ok: true, connection: { record, config, apiKey } };
  }

  if (record.kind === "opencode_go" || record.kind === "openrouter") {
    const apiKey = await decryptProviderApiKey(
      secretCiphertext,
      env.CONNECTOR_MASTER_KEY,
      modelSecretBinding(record.kind),
    );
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
      return {
        ok: true,
        connection: {
          record,
          config,
          chatGptSecret: refreshed,
          ...(secretCiphertext ? { secretCiphertext } : {}),
          refreshed: true,
        },
      };
    } catch (error) {
      if (
        record.kind === "chatgpt_legacy" &&
        secretCiphertext &&
        error instanceof ChatGptRefreshError &&
        error.rejected &&
        options.store
      ) {
        await markChatGptConnectionExpiredIfCurrent(options.store, record, secretCiphertext);
      }
      return { ok: false, blocked: blockedResult("chatgpt_expired") };
    }
  }
  return {
    ok: true,
    connection: {
      record,
      config,
      chatGptSecret: secret,
      ...(secretCiphertext ? { secretCiphertext } : {}),
    },
  };
}

/** Persisted status for a refreshed ChatGPT token. */
export async function encryptChatGptSecret(
  secret: ChatGptSecret,
  masterSecret: string,
): Promise<string> {
  return encryptSecret(JSON.stringify(secret), masterSecret);
}

/** A provider key opens only for its own connection and the origin it is sent to. */
export function modelSecretBinding(
  kind: "custom_openai" | "openrouter" | "opencode_go",
  baseUrl = "",
): SecretBinding {
  return {
    id: kind,
    origin:
      kind === "openrouter"
        ? API_OPENROUTER_BASE_URL
        : kind === "opencode_go"
          ? API_OPENCODE_GO_BASE_URL
          : baseUrl,
  };
}

/**
 * Checks a just-saved key against its own destination. true: accepted, false:
 * refused, null: the answer does not say (unreachable, or no such endpoint).
 */
export async function probeModelKey(
  kind: "custom_openai" | "openrouter" | "opencode_go",
  baseUrl: string,
  apiKey: string,
): Promise<boolean | null> {
  // OpenRouter lists models without a key, so only its key endpoint proves anything.
  // OpenCode Go has no endpoint known to check a key without using it.
  if (kind === "opencode_go") return null;
  const path = kind === "openrouter" ? "/key" : "/models";
  try {
    const response = await activeFetch()(`${trimTrailingSlash(baseUrl)}${path}`, {
      headers: { authorization: `Bearer ${apiKey}` },
      redirect: "manual",
      signal: AbortSignal.timeout(10_000),
    });
    await response.body?.cancel();
    if (response.ok) return true;
    return [400, 401, 403].includes(response.status) ? false : null;
  } catch {
    return null;
  }
}

/** Encrypt a provider API key at rest; ciphertext only, never logged. */
export async function encryptProviderApiKey(
  apiKey: string,
  masterSecret: string,
  binding?: SecretBinding,
): Promise<string> {
  return encryptSecret(apiKey, masterSecret, binding);
}

/** Decrypt a stored provider API key; returns null when unavailable/corrupt. */
export async function decryptProviderApiKey(
  ciphertext: string | null,
  masterSecret: string | undefined,
  binding?: SecretBinding,
): Promise<string | null> {
  if (!ciphertext || !masterSecret) return null;
  try {
    const plaintext = await decryptSecret(ciphertext, masterSecret, binding);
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

function lookupCodexCatalogModel(modelId: string): Model<"openai-codex-responses"> | undefined {
  if (!Object.prototype.hasOwnProperty.call(OPENAI_CODEX_MODELS, modelId)) return undefined;
  return (OPENAI_CODEX_MODELS as Record<string, Model<"openai-codex-responses">>)[modelId];
}

function buildChatGptLegacyModel(
  modelId: string,
  baseUrl: string,
  headers: Record<string, string>,
): Model<"openai-codex-responses"> {
  const fallback = openAICompatibleModel({
    provider: "chatgpt-legacy",
    modelId,
    baseUrl,
    api: "openai-codex-responses",
    headers,
  });
  const catalog = lookupCodexCatalogModel(modelId);
  if (!catalog) return fallback;
  return {
    ...fallback,
    name: catalog.name,
    reasoning: catalog.reasoning,
    input: [...catalog.input],
    contextWindow: catalog.contextWindow,
    maxTokens: catalog.maxTokens,
    ...(catalog.thinkingLevelMap ? { thinkingLevelMap: { ...catalog.thinkingLevelMap } } : {}),
    ...(catalog.compat ? { compat: { ...catalog.compat } } : {}),
  } as unknown as Model<"openai-codex-responses">;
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
    models.setProvider(
      wrapProviderErrors(
        ai.provider,
        { connectionKind: record.kind, connectionId: record.id },
        options.onProviderError,
      ),
    );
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
    models.setProvider(
      wrapProviderErrors(
        provider,
        { connectionKind: record.kind, connectionId: record.id },
        options.onProviderError,
      ),
    );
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
    const apiKey = checked.apiKey ?? "";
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
    models.setProvider(
      wrapProviderErrors(
        provider,
        { connectionKind: record.kind, connectionId: record.id },
        options.onProviderError,
      ),
    );
    return {
      models,
      model: { provider: "custom", id: modelId },
      kind: record.kind,
      modelId,
    };
  }

  const initialSecret = checked.chatGptSecret;
  if (!initialSecret) {
    throw new Error("ChatGPT token is missing");
  }
  const modelId = effectiveModelId(config, options) ?? CHATGPT_DEFAULT_MODEL;
  const baseUrl = CHATGPT_BASE_URL;
  const connectionStore = options.store;
  let currentSecret = initialSecret;
  let currentCiphertext = checked.secretCiphertext;
  let streamRefreshInFlight: Promise<ChatGptSecret> | null = null;

  const adoptLatestSecret = async (failedToken?: string): Promise<ChatGptSecret | null> => {
    if (!connectionStore) return null;
    const latestCipher = await connectionStore.getModelConnectionSecret(CHATGPT_CONNECTION_ID);
    const latestRecord = await connectionStore.getModelConnection(CHATGPT_CONNECTION_ID);
    if (!latestCipher || !latestRecord) return null;
    const latest = await loadChatGptSecret(latestRecord, latestCipher, env);
    if (!latest) return null;
    currentSecret = latest;
    currentCiphertext = latestCipher;
    if (failedToken && latest.accessToken === failedToken) return null;
    return latest;
  };

  const refreshStreamSecret = async (
    failedToken: string,
    streamFetch?: typeof fetch,
  ): Promise<ChatGptSecret> => {
    if (currentSecret.accessToken !== failedToken) return currentSecret;
    if (streamRefreshInFlight) return streamRefreshInFlight;
    streamRefreshInFlight = (async () => {
      const adopted = await adoptLatestSecret(failedToken);
      if (adopted) return adopted;
      if (!currentSecret.refreshToken) {
        throw new ChatGptRefreshError("no refresh token", { rejected: true });
      }
      let next: ChatGptSecret;
      try {
        next = await refreshChatGptSecret(
          currentSecret,
          activeFetch(options.fetchImpl ?? streamFetch),
          { refreshReason: "unauthorized_recovery" },
        );
      } catch (error) {
        if (
          error instanceof ChatGptRefreshError &&
          error.rejected &&
          connectionStore &&
          currentCiphertext
        ) {
          const expired = await markChatGptConnectionExpiredIfCurrent(
            connectionStore,
            checked.record,
            currentCiphertext,
          );
          if (!expired) {
            const adopted = await adoptLatestSecret(failedToken);
            if (adopted) return adopted;
          }
        }
        throw error;
      }
      if (connectionStore && currentCiphertext && env.CONNECTOR_MASTER_KEY) {
        try {
          const persisted = await persistRefreshedChatGptSecret(
            connectionStore,
            env,
            checked.record,
            currentCiphertext,
            next,
          );
          if (persisted) {
            currentSecret = next;
            currentCiphertext = persisted.ciphertext;
            return next;
          }
          const latest = await adoptLatestSecret(failedToken);
          if (latest) return latest;
        } catch {
          // A failed save keeps the refreshed token in memory for this request.
        }
      }
      currentSecret = next;
      return next;
    })();
    try {
      return await streamRefreshInFlight;
    } finally {
      streamRefreshInFlight = null;
    }
  };

  const createCodexFetch = (
    streamOptions: { fetch?: typeof fetch } | undefined,
  ): typeof fetch => {
    const baseFetch = noRedirectFetch(activeFetch(streamOptions?.fetch));
    return (async (input: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]) => {
      const requestUrl = input instanceof Request ? input.url : input;
      const baseHeaders = new Headers(
        init?.headers ?? (input instanceof Request ? input.headers : undefined),
      );
      const method = init?.method ?? (input instanceof Request ? input.method : "GET");
      const decoded = decodeCodexRequestBody(init, baseHeaders);
      const send = (secretForRequest: ChatGptSecret): Promise<Response> => {
        const headers = new Headers(decoded.headers);
        headers.set("authorization", `Bearer ${secretForRequest.accessToken}`);
        const accountId = secretForRequest.accountId ?? config.accountId;
        if (accountId) headers.set("chatgpt-account-id", accountId);
        else headers.delete("chatgpt-account-id");
        return baseFetch(requestUrl, { ...decoded.init, method, headers });
      };
      const usedSecret = currentSecret;
      let response = await send(usedSecret);
      if (
        response.status === 401 ||
        (response.status === 403 && !isEdgeBlockResponse(response))
      ) {
        try {
          const refreshed = await refreshStreamSecret(
            usedSecret.accessToken,
            streamOptions?.fetch,
          );
          if (refreshed.accessToken !== usedSecret.accessToken) {
            try {
              await response.body?.cancel();
            } catch {
              // The failed response body is discarded; releasing it is best effort.
            }
            response = await send(refreshed);
          }
        } catch (error) {
          const refreshError = error instanceof ChatGptRefreshError ? error : null;
          const reportRefreshError = (streamOptions?.fetch as LoggingFetch | undefined)?.[
            REPORT_REFRESH_ERROR
          ];
          reportRefreshError?.({
            reason: refreshError?.rejected ? "refresh_expired" : "refresh_failed",
            status: refreshError?.status ?? null,
            code: refreshError?.code ?? null,
            param: refreshError?.param ?? null,
            requestId: refreshError?.requestId ?? null,
            contentType: refreshError?.contentType ?? null,
            cfMitigated: refreshError?.cfMitigated ?? null,
          });
          if (refreshError?.rejected) {
            throw new Error(
              "Your ChatGPT connection expired. Reconnect ChatGPT in Settings → Model, then send again.",
            );
          }
          throw new Error("Could not refresh ChatGPT sign-in. Try again.");
        }
      }
      return response;
    }) as typeof fetch;
  };

  const provider = createProvider({
    id: "chatgpt-legacy",
    name: CHATGPT_CONNECTION_LABEL,
    baseUrl,
    auth: {
      apiKey: {
        name: "ChatGPT token",
        resolve: async () => {
          const accountId = currentSecret.accountId ?? config.accountId;
          return {
            auth: {
              apiKey: currentSecret.accessToken,
              ...(accountId ? { headers: { "chatgpt-account-id": accountId } } : {}),
            },
          };
        },
      },
    },
    models: [
      buildChatGptLegacyModel(modelId, baseUrl, {
        "user-agent": CHATGPT_CODEX_USER_AGENT,
        originator: CHATGPT_CODEX_ORIGINATOR,
        version: CHATGPT_CODEX_CLIENT_VERSION,
      }),
    ],
    api: {
      "openai-codex-responses": {
        stream: (model, context, streamOptions) =>
          codexStream(model as Model<"openai-codex-responses">, context, {
            ...streamOptions,
            fetch: createCodexFetch(streamOptions),
          }),
        streamSimple: (model, context, streamOptions) =>
          codexStreamSimple(model as Model<"openai-codex-responses">, context, {
            ...streamOptions,
            fetch: createCodexFetch(streamOptions),
          }),
      },
    },
  });
  const models = createModels();
  models.setProvider(
    wrapProviderErrors(
      provider,
      { connectionKind: record.kind, connectionId: record.id },
      options.onProviderError,
    ),
  );
  return {
    models,
    model: { provider: "chatgpt-legacy", id: modelId },
    kind: record.kind,
    modelId,
  };
}
