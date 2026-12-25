import {
  API_BOT_AVATARS,
  API_COMPUTER_MODES,
  API_RECOMMENDED_MODELS,
  type ApiBlocked,
  type ApiBotAvatar,
  type ApiConnectionKind,
  type ApiImage,
  type ApiErrorBody,
  type ApiHistory,
  type ApiMemory,
  type ApiMemoryAction,
  type ApiMemoryKind,
  type ApiMemoryReceipt,
  type ApiMemoryScope,
  type ApiRun,
  type ApiSendRequest,
  type ApiSendResult,
  type ApiSession,
  type ApiRoutineAction,
} from "@tinybots/protocol";
import type { Env } from "../env";
import { getHub } from "../auth/session";
import type {
  BotRecord,
  MemoryRecord,
  ModelConnectionKind,
  RoutineRecord,
  SessionRecord,
} from "../hub/store";
import { HubError, type HubStore } from "../hub/store";
import { toApiMemory } from "../memory";
import { toApiBot } from "../api-shapes";
import { toApiRoutine } from "../routines/api";
import { THEME_COLORS } from "../hub/capabilities";
import type { HubDO } from "../hub-do";
import {
  CHATGPT_DEFAULT_MODEL,
  ChatGptRefreshError,
  defaultConnectionLabel,
  describeConnection,
  effectiveGatewayId,
  encryptChatGptSecret,
  encryptProviderApiKey,
  markChatGptConnectionExpiredIfCurrent,
  modelSecretBinding,
  normalizeConnectionLabel,
  parseConnectionConfig,
  persistRefreshedChatGptSecret,
  refreshChatGptSecret,
  type ChatGptSecret,
} from "../models/connections";
import { CodexCatalogError, getCodexModelCatalog, updateChatGptModel } from "../models/codex-models";
import { ProviderCatalogError, getProviderModelCatalog } from "../models/provider-catalog";
import {
  aiBindingNotConfiguredError,
  aiGatewayCapability,
  GatewayCatalogError,
  getGatewayList,
  getGatewayModelCatalog,
  isAiBindingConfigured,
} from "../models/gateway-catalog";
import { decryptSecret, secretOrigin } from "../models/crypto";
import { handleSecretsApi } from "../secrets/api";
import { validateRemoteUrl } from "../connectors/address";
import { deckFailure, handleDeckApi } from "../deck/api";
import { handleConnectorApi } from "../connectors/api";
import { handleUsageApi } from "../usage/api";
import { handlePushApi } from "../push/api";
import { createExportResponse } from "../export";
import { artifactFrameResponse } from "../http/artifact-frame";
import type { StoredArtifact } from "../bot/stored-artifacts";

/**
 * The authenticated API surface. The Worker authenticates the device first and
 * only then calls this function; an unauthenticated /api request must never
 * reach it.
 */
export interface ApiAuth {
  deviceId: string;
}

type HubStub = ReturnType<Env["HUB"]["get"]>;

/**
 * Plain RPC shape for the Bot DO. Declaring it here keeps the generated
 * Worker types stable and avoids exposing Bot DO internals to the API.
 */
interface ShownImageBytes {
  id: string;
  mimeType: ApiImage["mimeType"];
  width: number;
  height: number;
  caption?: string;
  source: ApiImage["source"];
  sourceLabel: string;
  createdAt: number;
  bytes: ArrayBuffer;
}

interface BotRpc {
  getActiveRun(botId: string): Promise<ApiRun | null>;
  getActiveRuns(botId: string): Promise<ApiRun[]>;
  setSessionPresence(
    botId: string,
    sessionId: string,
    deviceId: string,
    viewing: boolean,
  ): Promise<void>;
  getShownImage(botId: string, imageId: string): Promise<ShownImageBytes | null>;
  getArtifact(botId: string, artifactId: string): Promise<StoredArtifact | null>;
  ensureSession(botId: string, sessionId: string, title: string): Promise<void>;
  getHistory(botId: string, session: SessionRecord): Promise<ApiHistory>;
  renameSession(botId: string, sessionId: string, title: string): Promise<void>;
  deleteSession(botId: string, sessionId: string): Promise<void>;
  sendMessage(input: {
    botId: string;
    sessionId: string;
    sessionTitle: string;
    text: string;
    clientId?: string;
    timeZone?: string;
  }): Promise<ApiSendResult>;
  clickReply(input: {
    botId: string;
    session: SessionRecord;
    messageId: string;
    elementId: string;
    blockId?: string;
    option?: number;
  }): Promise<ApiSendResult>;
  submitForm(input: {
    botId: string;
    session: SessionRecord;
    messageId: string;
    blockId: string;
    elementId: string;
    submissionId: string;
    values: unknown;
  }): Promise<ApiSendResult>;
  stop(botId: string, sessionId: string): Promise<{ stopped: boolean; runId?: string }>;
  pause(botId: string, sessionId: string): Promise<{ paused: boolean; runId?: string }>;
  resume(botId: string, sessionId: string): Promise<{ resumed: boolean; runId?: string }>;
  recordMemoryEvent(input: {
    sessionId: string;
    runId: string;
    messageId?: string;
    action: ApiMemoryAction;
    memory: ApiMemory;
    replaced?: ApiMemory;
  }): Promise<ApiMemoryReceipt>;
  recordRoutineEvent(input: Record<string, unknown>): Promise<void>;
  fetch(request: Request): Promise<Response>;
}

function json(body: unknown, status = 200): Response {
  return Response.json(body, { status });
}

function errorBody(code: string, message: string): ApiErrorBody {
  return { error: { code, message } };
}

function botStub(env: Env, botId: string): BotRpc {
  return env.BOT.get(env.BOT.idFromName(botId)) as unknown as BotRpc;
}

async function emitMemoryChanged(
  env: Env,
  botIds: readonly string[],
  input: {
    sessionId: string;
    runId: string;
    messageId?: string;
    action: ApiMemoryAction;
    memory: ApiMemory;
    replaced?: ApiMemory;
  },
): Promise<void> {
  for (const botId of new Set(botIds)) {
    try {
      await botStub(env, botId).recordMemoryEvent(input);
    } catch {
      // A missing bot DO must not fail the memory write itself.
    }
  }
}

async function emitRoutineChanged(
  env: Env,
  botId: string,
  action: ApiRoutineAction,
  routine: RoutineRecord | null,
  routineId?: string,
): Promise<void> {
  try {
    await botStub(env, botId).recordRoutineEvent({
      type: "routine.changed",
      action,
      routineId: routineId ?? routine?.id ?? "",
      routine: routine ? toApiRoutine(routine) : null,
    });
  } catch {
    // A missing bot DO must not fail the routine change itself.
  }
}

async function getRoutineOrThrow(hub: HubStub, routineId: string): Promise<RoutineRecord> {
  const routine = await hub.getRoutine(routineId);
  if (!routine) {
    throw new HubError("routine_not_found", `routine ${routineId} does not exist`);
  }
  return routine;
}

function routineTimestamps(input: Record<string, unknown>): {
  name?: string;
  prompt?: string;
  schedule?: unknown;
  timezone?: string;
  enabled?: boolean;
} {
  const patch: {
    name?: string;
    prompt?: string;
    schedule?: unknown;
    timezone?: string;
    enabled?: boolean;
  } = {};
  if (Object.hasOwn(input, "name")) patch.name = typeof input.name === "string" ? input.name : "";
  if (Object.hasOwn(input, "prompt")) patch.prompt = typeof input.prompt === "string" ? input.prompt : "";
  if (Object.hasOwn(input, "schedule")) patch.schedule = input.schedule;
  if (Object.hasOwn(input, "timeZone")) {
    patch.timezone = typeof input.timeZone === "string" ? input.timeZone : "";
  }
  if (Object.hasOwn(input, "enabled")) {
    if (typeof input.enabled !== "boolean") {
      throw new HubError("routine_invalid", "enabled must be a boolean");
    }
    patch.enabled = input.enabled;
  }
  return patch;
}

function memoryRouteInput(input: {
  action: ApiMemoryAction;
  memory: MemoryRecord;
  replaced?: MemoryRecord;
}): {
  sessionId: string;
  runId: string;
  action: ApiMemoryAction;
  memory: ApiMemory;
  replaced?: ApiMemory;
} {
  return {
    sessionId: input.memory.sourceSessionId ?? "",
    runId: "",
    action: input.action,
    memory: toApiMemory(input.memory),
    ...(input.replaced ? { replaced: toApiMemory(input.replaced) } : {}),
  };
}

function botSafetyFields(body: Record<string, unknown>): {
  maxTurns?: number | null;
  runTokenLimit?: number | null;
  runMoneyLimitUsd?: number | null;
  routineCaps?: boolean;
} {
  const out: {
    maxTurns?: number | null;
    runTokenLimit?: number | null;
    runMoneyLimitUsd?: number | null;
    routineCaps?: boolean;
  } = {};
  if (Object.hasOwn(body, "maxTurns")) {
    if (body.maxTurns === null) out.maxTurns = null;
    else if (typeof body.maxTurns === "number") out.maxTurns = body.maxTurns;
    else throw new HubError("invalid_setting", "maxTurns must be an integer or null");
  }
  if (Object.hasOwn(body, "runTokenLimit")) {
    if (body.runTokenLimit === null) out.runTokenLimit = null;
    else if (typeof body.runTokenLimit === "number") out.runTokenLimit = body.runTokenLimit;
    else throw new HubError("invalid_setting", "runTokenLimit must be an integer or null");
  }
  if (Object.hasOwn(body, "runMoneyLimitUsd")) {
    if (body.runMoneyLimitUsd === null) out.runMoneyLimitUsd = null;
    else if (typeof body.runMoneyLimitUsd === "number") {
      out.runMoneyLimitUsd = body.runMoneyLimitUsd;
    } else {
      throw new HubError("invalid_setting", "runMoneyLimitUsd must be a number or null");
    }
  }
  if (Object.hasOwn(body, "routineCaps")) {
    if (typeof body.routineCaps === "boolean") out.routineCaps = body.routineCaps;
    else throw new HubError("invalid_setting", "routineCaps must be a boolean");
  }
  return out;
}

function toApiSession(session: SessionRecord): ApiSession {
  return {
    id: session.id,
    botId: session.botId,
    title: session.title,
    lastOpenedAt: session.lastOpenedAt,
    createdAt: session.createdAt,
    updatedAt: session.updatedAt,
  };
}

async function readJson<T>(request: Request): Promise<T> {
  try {
    return (await request.json()) as T;
  } catch {
    throw new HubError("invalid_setting", "request body must be valid JSON");
  }
}

function stringField(value: unknown): string | undefined {
  return typeof value === "string" && value.trim().length > 0 ? value.trim() : undefined;
}

function numberField(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

function isThemeColor(value: string | undefined): boolean {
  return value === undefined || (THEME_COLORS as readonly string[]).includes(value);
}

function isBotAvatar(value: string | undefined): value is ApiBotAvatar | undefined {
  return value === undefined || (API_BOT_AVATARS as readonly string[]).includes(value);
}

function isComputerMode(value: unknown): value is "auto" | "none" {
  return typeof value === "string" && (API_COMPUTER_MODES as readonly string[]).includes(value);
}

interface HubErrorLike {
  code: string;
  message: string;
  status: number;
}

function codeStatus(code: string): number {
  if (code.endsWith("_not_found")) return 404;
  if (code === "memory_duplicate" || code === "soul_stale") return 409;
  return 400;
}

export function hubErrorFrom(error: unknown): HubErrorLike | null {
  if (error instanceof HubError) {
    return { code: error.code, message: error.message, status: codeStatus(error.code) };
  }
  const raw = error as { code?: unknown; message?: unknown } | null;
  if (raw && typeof raw.code === "string") {
    const code = raw.code;
    return {
      code,
      message: typeof raw.message === "string" ? raw.message : code,
      status: codeStatus(code),
    };
  }
  const message = error instanceof Error ? error.message : "";
  if (/theme color/i.test(message)) {
    return { code: "invalid_theme_color", message, status: 400 };
  }
  if (/avatar must be/i.test(message)) {
    return { code: "invalid_bot_avatar", message, status: 400 };
  }
  if (/bot name must/i.test(message)) {
    return { code: "invalid_bot_name", message, status: 400 };
  }
  if (/bot personality must/i.test(message)) {
    return { code: "invalid_bot_personality", message, status: 400 };
  }
  if (/soul changed since you opened it/i.test(message)) {
    return { code: "soul_stale", message, status: 409 };
  }
  if (/bot soul must/i.test(message)) {
    return { code: "invalid_bot_soul", message, status: 400 };
  }
  if (/session title must/i.test(message)) {
    return { code: "invalid_session_title", message, status: 400 };
  }
  if (/bot .* does not exist/i.test(message)) {
    return { code: "bot_not_found", message, status: 404 };
  }
  if (/session .* does not exist/i.test(message)) {
    return { code: "session_not_found", message, status: 404 };
  }
  if (/model connection .* does not exist/i.test(message)) {
    return { code: "model_connection_not_found", message, status: 404 };
  }
  if (/memory .* does not exist/i.test(message)) {
    return { code: "memory_not_found", message, status: 404 };
  }
  if (/memory text was rejected/i.test(message)) {
    return { code: "memory_secret", message, status: 400 };
  }
  if (/already has \d+ memories/i.test(message)) {
    return { code: "memory_limit", message, status: 400 };
  }
  if (/memory already exists/i.test(message)) {
    return { code: "memory_duplicate", message, status: 409 };
  }
  if (/memory text must be/i.test(message)) {
    return { code: "memory_invalid_text", message, status: 400 };
  }
  if (/memory scope must be/i.test(message)) {
    return { code: "memory_invalid_scope", message, status: 400 };
  }
  if (/invalid memory kind/i.test(message)) {
    return { code: "memory_invalid_kind", message, status: 400 };
  }
  if (/bot-scoped memory|global memory must not/i.test(message)) {
    return { code: "memory_invalid_bot_scope", message, status: 400 };
  }
  if (/machine .* does not exist/i.test(message)) {
    return { code: "machine_not_found", message, status: 404 };
  }
  if (/not allowed to pin/i.test(message)) {
    return { code: "machine_access_denied", message, status: 400 };
  }
  if (/unsupported model connection/i.test(message)) {
    return { code: "invalid_model_connection_kind", message, status: 400 };
  }
  if (/must be valid JSON/i.test(message)) {
    return { code: "invalid_setting", message, status: 400 };
  }
  return null;
}

function connectionKind(id: string): ModelConnectionKind | null {
  return id === "ai_gateway" ||
    id === "chatgpt_legacy" ||
    id === "custom_openai" ||
    id === "opencode_go" ||
    id === "openrouter"
    ? id
    : null;
}

async function getBotOrThrow(hub: HubStub, botId: string): Promise<BotRecord> {
  const bot = await hub.getBot(botId);
  if (!bot) {
    throw new HubError("bot_not_found", `bot ${botId} does not exist`);
  }
  return bot;
}

async function getSessionOrThrow(hub: HubStub, botId: string, sessionId: string): Promise<SessionRecord> {
  const session = await hub.getSession(sessionId);
  if (!session || session.botId !== botId) {
    throw new HubError("session_not_found", `session ${sessionId} does not exist for this bot`);
  }
  return session;
}

async function updateConnection(
  request: Request,
  env: Env,
  hub: HubStub,
  id: string,
): Promise<Response> {
  const kind = connectionKind(id);
  if (!kind) {
    return json(errorBody("model_connection_not_found", `unknown connection ${id}`), 404);
  }
  const body = await readJson<Record<string, unknown>>(request);
  const existing = await hub.getModelConnection(id);
  const config = existing ? parseConnectionConfig(existing) : {};

  if (kind === "ai_gateway") {
    if (!isAiBindingConfigured(env)) {
      const missing = aiBindingNotConfiguredError();
      return json(errorBody(missing.code, missing.message), missing.status);
    }
    // Precedence: an explicit saved Gateway ID, then optional Worker
    // AI_GATEWAY_ID, then Cloudflare's "default". An empty submitted field
    // falls through to the env/default, while omitting the field keeps an
    // existing stored custom ID.
    const requestedGatewayId = Object.hasOwn(body, "gatewayId")
      ? stringField(body.gatewayId)
      : config.gatewayId;
    const gatewayId = effectiveGatewayId({ gatewayId: requestedGatewayId }, env);
    const modelId = Object.hasOwn(body, "modelId")
      ? stringField(body.modelId)
      : config.modelId;
    const nextConfig = { ...config, gatewayId };
    if (Object.hasOwn(body, "modelId")) {
      if (modelId) nextConfig.modelId = modelId;
      else delete nextConfig.modelId;
    }
    const record = await hub.upsertModelConnection({
      id,
      kind,
      label: existing?.label ?? "Cloudflare AI Gateway",
      configJson: JSON.stringify(nextConfig),
      status: gatewayId && modelId ? "ready" : "not_configured",
    });
    return json({ connection: describeConnection(record) });
  }

  if (kind === "custom_openai") {
    const baseUrl = stringField(body.baseUrl);
    const modelId = stringField(body.modelId);
    if (baseUrl) {
      const checkedUrl = validateRemoteUrl(baseUrl);
      if (!checkedUrl.ok) {
        return json(errorBody("invalid_setting", `custom baseUrl: ${checkedUrl.message}`), 400);
      }
    }
    // The saved key belongs to the origin it was entered for. Never let an edit
    // send it somewhere else.
    const hubKey = config.keySource === "hub";
    if (hubKey && secretOrigin(baseUrl ?? "") !== secretOrigin(config.baseUrl ?? "")) {
      return json(
        errorBody(
          "connection_origin_changed",
          "The saved API key belongs to the current address and is not sent to another one. Delete the key in Settings → Secrets first, then set the new address.",
        ),
        400,
      );
    }
    const nextConfig = { ...config, baseUrl, modelId };
    const configured = Boolean(baseUrl && modelId);
    const record = await hub.upsertModelConnection({
      id,
      kind,
      label: existing?.label ?? "Custom OpenAI-compatible API",
      configJson: JSON.stringify(nextConfig),
      status: !configured
        ? "not_configured"
        : (hubKey ? existing?.hasSecret : env.CUSTOM_API_KEY)
          ? "key_stored"
          : "key_missing",
    });
    return json({ connection: describeConnection(record) });
  }

  if (kind === "opencode_go" || kind === "openrouter") {
    const hasModelIdField = Object.hasOwn(body, "modelId");
    const hasApiKeyField = Object.hasOwn(body, "apiKey");
    if (!hasModelIdField && !hasApiKeyField) {
      return json(errorBody("invalid_setting", "apiKey or modelId is required"), 400);
    }

    const rawModelId = body.modelId;
    let modelIdInput: string | undefined;
    if (hasModelIdField) {
      if (typeof rawModelId !== "string" || rawModelId.trim().length === 0) {
        return json(errorBody("invalid_model", "modelId must be a non-empty string"), 400);
      }
      modelIdInput = rawModelId.trim();
      if (
        modelIdInput.length > 256 ||
        !/^[A-Za-z0-9][A-Za-z0-9._:/-]*$/.test(modelIdInput)
      ) {
        return json(errorBody("invalid_model", "modelId is not a valid model id"), 400);
      }
    }

    let apiKey: string | undefined;
    if (hasApiKeyField) {
      if (typeof body.apiKey !== "string") {
        return json(errorBody("invalid_setting", "apiKey must be a non-empty string"), 400);
      }
      apiKey = body.apiKey.trim();
      if (apiKey.length === 0) {
        return json(errorBody("invalid_setting", "apiKey must be a non-empty string"), 400);
      }
      if (apiKey.length > 1024 || /[\s\u0000-\u001f\u007f]/.test(apiKey)) {
        return json(errorBody("invalid_setting", "apiKey is not valid"), 400);
      }
    }

    const storedSecret = existing ? await hub.getModelConnectionSecret(id) : null;
    const hasStoredKey = storedSecret !== null && storedSecret.length > 0;
    if (!apiKey && !hasStoredKey) {
      return json(
        errorBody("invalid_setting", "apiKey is required before saving a model"),
        400,
      );
    }

    let encryptedSecret: string | undefined;
    if (apiKey) {
      if (!env.CONNECTOR_MASTER_KEY) {
        return json(
          errorBody(
            "connector_master_key_missing",
            "CONNECTOR_MASTER_KEY is required to encrypt provider API keys",
          ),
          400,
        );
      }
      encryptedSecret = await encryptProviderApiKey(
        apiKey,
        env.CONNECTOR_MASTER_KEY,
        modelSecretBinding(kind),
      );
    }
    const modelId =
      modelIdInput ??
      config.modelId ??
      (kind === "opencode_go"
        ? API_RECOMMENDED_MODELS.opencode_go
        : API_RECOMMENDED_MODELS.openrouter);
    const nextConfig = { ...config, modelId };
    const record = await hub.upsertModelConnection({
      id,
      kind,
      label: existing?.label ?? defaultConnectionLabel(kind),
      configJson: JSON.stringify(nextConfig),
      ...(encryptedSecret !== undefined ? { encryptedSecret } : {}),
      status: "connected",
    });
    return json({ connection: describeConnection(record) });
  }

  // chatgpt_legacy: tokens are encrypted at rest, never returned.
  const hasAccessTokenField = Object.hasOwn(body, "accessToken");
  const hasModelIdField = Object.hasOwn(body, "modelId");
  const modelIdField = hasModelIdField ? stringField(body.modelId) : undefined;
  if (hasModelIdField && !modelIdField) {
    return json(errorBody("invalid_model", "modelId must be a non-empty string"), 400);
  }
  const hasTokenPayloadFields =
    Object.hasOwn(body, "refreshToken") ||
    Object.hasOwn(body, "accountId") ||
    Object.hasOwn(body, "expiresAt");
  if (!hasAccessTokenField && !hasTokenPayloadFields && modelIdField) {
    const result = await updateChatGptModel(hub, env, modelIdField);
    if (!result.ok || !result.record) {
      return json(
        errorBody(result.errorCode ?? "invalid_model", result.error ?? "Unknown Codex model"),
        result.status ?? 400,
      );
    }
    return json({ connection: describeConnection(result.record) });
  }
  const accessToken = stringField(body.accessToken);
  if (!accessToken) {
    return json(errorBody("invalid_setting", "accessToken is required"), 400);
  }
  const refreshToken = stringField(body.refreshToken);
  const modelId = modelIdField ?? config.modelId;
  const accountId = stringField(body.accountId) ?? config.accountId;
  const expiresAt = numberField(body.expiresAt) ?? config.expiresAt;
  if (!env.CONNECTOR_MASTER_KEY) {
    return json(
      errorBody(
        "connector_master_key_missing",
        "CONNECTOR_MASTER_KEY is required to encrypt ChatGPT tokens",
      ),
      400,
    );
  }
  const secret: ChatGptSecret = { accessToken, refreshToken, expiresAt, accountId };
  const ciphertext = await encryptChatGptSecret(secret, env.CONNECTOR_MASTER_KEY);
  const record = await hub.upsertModelConnection({
    id,
    kind,
    label: normalizeConnectionLabel("chatgpt_legacy", existing?.label),
    configJson: JSON.stringify({
      modelId: modelId ?? CHATGPT_DEFAULT_MODEL,
      accountId,
      expiresAt,
    }),
    encryptedSecret: ciphertext,
    status: "connected",
  });
  return json({ connection: describeConnection(record) });
}

export async function handleApi(
  request: Request,
  env: Env,
  ctx: ExecutionContext,
  auth: ApiAuth,
): Promise<Response> {
  void ctx;
  const url = new URL(request.url);
  const parts = url.pathname.split("/").filter((part) => part.length > 0);
  if (parts[0] !== "api") {
    return json(errorBody("not_found", "not an API route"), 404);
  }
  const method = request.method.toUpperCase();
  const hub = getHub(env);

  try {
    // /api/events is the single app-wide event WebSocket. The older
    // /api/bots/:botId/events endpoint below is kept temporarily for already
    // open tabs and older clients; remove it once clients have upgraded.
    if (parts[1] === "events" && parts.length === 2) {
      if (method !== "GET") {
        return json(errorBody("method_not_allowed", "method not allowed"), 405);
      }
      const headers = new Headers(request.headers);
      headers.set("x-tinybot-device-id", auth.deviceId);
      return hub.fetch(new Request(request, { headers }));
    }

    const pushResponse = await handlePushApi(request, env, parts, method, auth, url);
    if (pushResponse) return pushResponse;

    const connectorResponse = await handleConnectorApi(request, env, ctx, parts, method, auth);
    if (connectorResponse) return connectorResponse;

    const secretsResponse = await handleSecretsApi(request, env, ctx, parts, method, auth);
    if (secretsResponse) return secretsResponse;

    // /api/usage[/settings|/notices/ack]
    const usageResponse = await handleUsageApi(request, url, hub, parts);
    if (usageResponse) return usageResponse;

    // /api/export streams a zip of owner data page by page.
    if (parts[1] === "export" && parts.length === 2) {
      if (method !== "GET") {
        return json(errorBody("method_not_allowed", "method not allowed"), 405);
      }
      return createExportResponse(env, ctx);
    }

    // /api/bots
    if (parts[1] === "bots" && parts.length === 2) {
      if (method === "GET") {
        const bots = await hub.listBots();
        return json({ bots: bots.map((bot) => toApiBot(bot)) });
      }
      if (method === "POST") {
        const body = await readJson<Record<string, unknown>>(request);
        const name = stringField(body.name);
        if (!name) {
          return json(errorBody("invalid_bot_name", "bot name is required"), 400);
        }
        const themeColor = stringField(body.themeColor);
        if (!isThemeColor(themeColor)) {
          return json(errorBody("invalid_theme_color", "unsupported theme color"), 400);
        }
        const avatar = stringField(body.avatar);
        if (!isBotAvatar(avatar)) {
          return json(errorBody("invalid_bot_avatar", "unsupported bot avatar"), 400);
        }
        if (Object.hasOwn(body, "personality") && typeof body.personality !== "string") {
          return json(errorBody("invalid_bot_personality", "personality must be a string"), 400);
        }
        if (Object.hasOwn(body, "soul") && typeof body.soul !== "string") {
          return json(errorBody("invalid_bot_soul", "soul must be a string"), 400);
        }
        if (Object.hasOwn(body, "computerMode") && !isComputerMode(body.computerMode)) {
          return json(errorBody("invalid_setting", "computerMode must be 'auto' or 'none'"), 400);
        }
        const created = await hub.createBot({
          name,
          themeColor,
          avatar,
          ...(typeof body.personality === "string" ? { personality: body.personality } : {}),
          ...(typeof body.soul === "string" ? { soul: body.soul } : {}),
          modelConnectionId: stringField(body.modelConnectionId) ?? null,
          modelId: stringField(body.modelId) ?? null,
          autoMemory: body.autoMemory === false ? false : true,
          ...(isComputerMode(body.computerMode) ? { computerMode: body.computerMode } : {}),
          ...botSafetyFields(body),
        });
        return json({ bot: toApiBot(created) }, 201);
      }
      return json(errorBody("method_not_allowed", "method not allowed"), 405);
    }

    // /api/bots/:botId
    if (parts[1] === "bots" && parts.length === 3) {
      const botId = parts[2]!;
      if (method === "GET") {
        const bot = await getBotOrThrow(hub, botId);
        const activeRuns = await botStub(env, botId).getActiveRuns(botId);
        return json({ bot: toApiBot(bot, activeRuns) });
      }
      if (method === "PATCH" || method === "PUT") {
        await getBotOrThrow(hub, botId);
        const body = await readJson<Record<string, unknown>>(request);
        const themeColor = stringField(body.themeColor);
        if (!isThemeColor(themeColor)) {
          return json(errorBody("invalid_theme_color", "unsupported theme color"), 400);
        }
        const avatar = stringField(body.avatar);
        if (!isBotAvatar(avatar)) {
          return json(errorBody("invalid_bot_avatar", "unsupported bot avatar"), 400);
        }
        const pinnedMachineId = Object.hasOwn(body, "pinnedMachineId")
          ? body.pinnedMachineId === null
            ? null
            : (stringField(body.pinnedMachineId) ?? undefined)
          : undefined;
        if (Object.hasOwn(body, "pinnedMachineId") && body.pinnedMachineId !== null && pinnedMachineId === undefined) {
          return json(errorBody("invalid_setting", "pinnedMachineId must be a string or null"), 400);
        }
        if (Object.hasOwn(body, "personality") && typeof body.personality !== "string") {
          return json(errorBody("invalid_bot_personality", "personality must be a string"), 400);
        }
        if (Object.hasOwn(body, "soul") && typeof body.soul !== "string") {
          return json(errorBody("invalid_bot_soul", "soul must be a string"), 400);
        }
        if (Object.hasOwn(body, "computerMode") && !isComputerMode(body.computerMode)) {
          return json(errorBody("invalid_setting", "computerMode must be 'auto' or 'none'"), 400);
        }
        const updated = await hub.updateBot(botId, {
          name: stringField(body.name),
          themeColor,
          avatar,
          ...(typeof body.personality === "string" ? { personality: body.personality } : {}),
          ...(typeof body.soul === "string" ? { soul: body.soul } : {}),
          ...(typeof body.soulVersion === "number" ? { baseSoulVersion: body.soulVersion } : {}),
          modelConnectionId:
            body.modelConnectionId === null
              ? null
              : stringField(body.modelConnectionId),
          modelId: body.modelId === null ? null : stringField(body.modelId),
          autoMemory: typeof body.autoMemory === "boolean" ? body.autoMemory : undefined,
          computerMode: isComputerMode(body.computerMode) ? body.computerMode : undefined,
          pinnedMachineId,
          ...botSafetyFields(body),
        });
        return json({ bot: toApiBot(updated) });
      }
      return json(errorBody("method_not_allowed", "method not allowed"), 405);
    }

    // /api/routines (list all, optionally by ?botId=; create with botId)
    if (parts[1] === "routines" && parts.length === 2) {
      if (method === "GET") {
        const botId = stringField(url.searchParams.get("botId") ?? undefined);
        if (botId) await getBotOrThrow(hub, botId);
        const routines = await hub.listRoutines(botId);
        return json({ routines: routines.map(toApiRoutine) });
      }
      if (method === "POST") {
        const body = await readJson<Record<string, unknown>>(request);
        const botId = stringField(body.botId);
        if (!botId) return json(errorBody("bot_not_found", "botId is required"), 404);
        await getBotOrThrow(hub, botId);
        const created = await hub.createRoutine({
          botId,
          name: typeof body.name === "string" ? body.name : "",
          prompt: typeof body.prompt === "string" ? body.prompt : "",
          schedule: body.schedule,
          ...(Object.hasOwn(body, "timeZone")
            ? {
                timezone:
                  typeof body.timeZone === "string" ? body.timeZone : ("" as string),
              }
            : {}),
        });
        await emitRoutineChanged(env, botId, "created", created);
        return json({ routine: toApiRoutine(created) }, 201);
      }
      return json(errorBody("method_not_allowed", "method not allowed"), 405);
    }

    // /api/bots/:botId/routines
    if (parts[1] === "bots" && parts[3] === "routines" && parts.length === 4) {
      const botId = parts[2]!;
      await getBotOrThrow(hub, botId);
      if (method === "GET") {
        const routines = await hub.listRoutines(botId);
        return json({ routines: routines.map(toApiRoutine) });
      }
      if (method === "POST") {
        const body = await readJson<Record<string, unknown>>(request);
        const created = await hub.createRoutine({
          botId,
          name: typeof body.name === "string" ? body.name : "",
          prompt: typeof body.prompt === "string" ? body.prompt : "",
          schedule: body.schedule,
          ...(Object.hasOwn(body, "timeZone")
            ? {
                timezone:
                  typeof body.timeZone === "string" ? body.timeZone : ("" as string),
              }
            : {}),
        });
        await emitRoutineChanged(env, botId, "created", created);
        return json({ routine: toApiRoutine(created) }, 201);
      }
      return json(errorBody("method_not_allowed", "method not allowed"), 405);
    }

    // /api/bots/:botId/routines/:routineId and /api/routines/:routineId[/action]
    if (
      (parts[1] === "routines" && parts.length >= 3) ||
      (parts[1] === "bots" && parts[3] === "routines" && parts.length >= 5)
    ) {
      const nested = parts[1] === "bots";
      const botId = nested ? parts[2]! : undefined;
      const routineId = nested ? parts[4]! : parts[2]!;
      const action = nested
        ? parts[5]
        : parts.length === 3
          ? undefined
          : parts[3];
      if (nested && botId) await getBotOrThrow(hub, botId);
      const existing = await getRoutineOrThrow(hub, routineId);
      if (botId && existing.botId !== botId) {
        throw new HubError(
          "routine_not_found",
          `routine ${routineId} does not exist for this bot`,
        );
      }

      if (action === "pause" || action === "resume") {
        if (method !== "POST") {
          return json(errorBody("method_not_allowed", "method not allowed"), 405);
        }
        const paused = action === "pause";
        const updated = await hub.updateRoutine(routineId, {
          enabled: !paused,
          ...(paused ? { nextRunAt: null } : {}),
        });
        await emitRoutineChanged(
          env,
          updated.botId,
          paused ? "paused" : "resumed",
          updated,
        );
        return json({ routine: toApiRoutine(updated) });
      }

      if (action === "run") {
        if (method !== "POST") {
          return json(errorBody("method_not_allowed", "method not allowed"), 405);
        }
        const result = await hub.runRoutineNow(routineId);
        const body = {
          started: result.started,
          routine: toApiRoutine(result.routine),
          ...(result.runId ? { runId: result.runId } : {}),
          ...(result.sessionId ? { sessionId: result.sessionId } : {}),
          ...(result.reason ? { reason: result.reason } : {}),
        };
        return json(body, result.started ? 202 : 409);
      }

      // Cancel a one-time task, or bring it back while its time is still ahead.
      if (action === "cancel" || action === "restore") {
        if (method !== "POST") {
          return json(errorBody("method_not_allowed", "method not allowed"), 405);
        }
        const result = await hub.setTaskCancelled(routineId, action === "cancel");
        if (!result.ok) return deckFailure(result);
        await emitRoutineChanged(env, existing.botId, "updated", result.value);
        return json({ routine: toApiRoutine(result.value) });
      }

      if (action !== undefined) {
        return json(errorBody("not_found", "not found"), 404);
      }

      if (method === "GET") {
        return json({ routine: toApiRoutine(existing) });
      }
      if (method === "PATCH" || method === "PUT") {
        const body = await readJson<Record<string, unknown>>(request);
        const patch = routineTimestamps(body);
        const updated = await hub.updateRoutine(routineId, patch);
        await emitRoutineChanged(
          env,
          updated.botId,
          patch.enabled === false ? "paused" : patch.enabled === true ? "resumed" : "updated",
          updated,
        );
        return json({ routine: toApiRoutine(updated) });
      }
      if (method === "DELETE") {
        await hub.deleteRoutine(routineId);
        await emitRoutineChanged(env, existing.botId, "deleted", null, routineId);
        return json({ deleted: true, routine: toApiRoutine(existing) });
      }
      return json(errorBody("method_not_allowed", "method not allowed"), 405);
    }

    // /api/bots/:botId/{work,inbox,learned,soul-changes}
    if (parts[1] === "bots" && parts.length >= 4) {
      const deckResponse = await handleDeckApi(request, env, hub, parts);
      if (deckResponse) return deckResponse;
    }

    // /api/bots/:botId/memories
    if (parts[1] === "bots" && parts[3] === "memories" && parts.length === 4) {
      const botId = parts[2]!;
      await getBotOrThrow(hub, botId);
      if (method === "GET") {
        const [global, own] = await Promise.all([
          hub.listMemories({ scope: "global", botId: null }),
          hub.listMemories({ scope: "bot", botId }),
        ]);
        const memories = [...global, ...own]
          .map(toApiMemory)
          .sort((a, b) => b.updatedAt - a.updatedAt || b.createdAt - a.createdAt);
        return json({ memories });
      }
      if (method === "POST") {
        const body = await readJson<Record<string, unknown>>(request);
        const kind = body.kind;
        const scope = body.scope;
        if (kind !== "preference" && kind !== "fact" && kind !== "convention") {
          return json(errorBody("memory_invalid_kind", "kind must be preference, fact, or convention"), 400);
        }
        if (scope !== "bot" && scope !== "global") {
          return json(errorBody("memory_invalid_scope", "scope must be bot or global"), 400);
        }
        const text = typeof body.text === "string" ? body.text : "";
        const created = await hub.createMemory({
          scope: scope as ApiMemoryScope,
          botId: scope === "bot" ? botId : null,
          kind: kind as ApiMemoryKind,
          text,
          author: "owner",
        });
        await emitMemoryChanged(env, [botId], memoryRouteInput({ action: "saved", memory: created }));
        return json({ memory: toApiMemory(created) }, 201);
      }
      return json(errorBody("method_not_allowed", "method not allowed"), 405);
    }

    // /api/bots/:botId/images/:imageId (authenticated, same-origin only)
    if (
      parts[1] === "bots" &&
      parts[3] === "images" &&
      parts.length === 5 &&
      (method === "GET" || method === "HEAD")
    ) {
      const botId = parts[2]!;
      const imageId = parts[4]!;
      await getBotOrThrow(hub, botId);
      const image = await botStub(env, botId).getShownImage(botId, imageId);
      if (!image) {
        return json(errorBody("image_not_found", "image not found"), 404);
      }
      return new Response(method === "HEAD" ? null : image.bytes, {
        status: 200,
        headers: {
          "content-type": image.mimeType,
          "content-length": String(image.bytes.byteLength),
          "content-disposition": `inline; filename="${image.id.replace(/[^A-Za-z0-9_-]/g, "_")}"`,
          "cache-control": "private, no-store",
          "cross-origin-resource-policy": "same-origin",
          "x-content-type-options": "nosniff",
          // Even if a browser ignores the image type, this document cannot
          // run scripts, forms or plugins.
          "content-security-policy": "default-src 'none'; sandbox",
        },
      });
    }

    // /api/bots/:botId/artifacts/:artifactId[/source]
    if (
      parts[1] === "bots" &&
      parts[3] === "artifacts" &&
      (parts.length === 5 || (parts.length === 6 && parts[5] === "source")) &&
      method === "GET"
    ) {
      const botId = parts[2]!;
      const framed = parts.length === 5;
      // Opened as a page of its own, an artifact would run without its Run
      // button and without the app's frame-src around it.
      const destination = request.headers.get("sec-fetch-dest");
      if (framed && destination !== null && destination !== "iframe") {
        return json(errorBody("frame_only", "open this artifact from its chat"), 403);
      }
      await getBotOrThrow(hub, botId);
      const artifact = await botStub(env, botId).getArtifact(botId, parts[4]!);
      if (!artifact) {
        return json(errorBody("artifact_not_found", "artifact not found"), 404);
      }
      if (framed) {
        const scheme = url.searchParams.get("scheme") === "dark" ? "dark" : "light";
        return artifactFrameResponse(artifact, scheme);
      }
      return new Response(artifact.content, {
        headers: {
          "content-type": "text/plain; charset=utf-8",
          "cache-control": "private, no-store",
          "cross-origin-resource-policy": "same-origin",
          "content-security-policy": "default-src 'none'; sandbox",
        },
      });
    }

    // /api/bots/:botId/sessions
    if (parts[1] === "bots" && parts[3] === "sessions" && parts.length === 4) {
      const botId = parts[2]!;
      await getBotOrThrow(hub, botId);
      if (method === "GET") {
        const sessions = await hub.listSessions(botId);
        return json({ sessions: sessions.map(toApiSession) });
      }
      if (method === "POST") {
        const body = await readJson<Record<string, unknown>>(request);
        const session = await hub.createSession({
          botId,
          title: stringField(body.title) ?? "New chat",
        });
        await botStub(env, botId).ensureSession(botId, session.id, session.title);
        return json({ session: toApiSession(session) }, 201);
      }
      return json(errorBody("method_not_allowed", "method not allowed"), 405);
    }

    // /api/bots/:botId/sessions/:sessionId
    if (parts[1] === "bots" && parts[3] === "sessions" && parts.length === 5) {
      const botId = parts[2]!;
      const sessionId = parts[4]!;
      await getBotOrThrow(hub, botId);
      await getSessionOrThrow(hub, botId, sessionId);
      const stub = botStub(env, botId);
      if (method === "PATCH" || method === "PUT") {
        const body = await readJson<Record<string, unknown>>(request);
        const title = stringField(body.title);
        if (!title) return json(errorBody("invalid_session_title", "title is required"), 400);
        const updated = await hub.updateSessionTitle(sessionId, title);
        await stub.renameSession(botId, sessionId, title);
        return json({ session: toApiSession(updated) });
      }
      if (method === "DELETE") {
        const activeRuns = await stub.getActiveRuns(botId);
        if (activeRuns.some((activeRun) => activeRun.sessionId === sessionId)) {
          return json(errorBody("session_busy", "cannot delete a session with an active run"), 409);
        }
        await hub.deleteSession(sessionId);
        await stub.deleteSession(botId, sessionId);
        return json({ deleted: true });
      }
      return json(errorBody("method_not_allowed", "method not allowed"), 405);
    }

    // /api/bots/:botId/sessions/:sessionId[/messages|stop|pause|resume]
    if (parts[1] === "bots" && parts[3] === "sessions" && parts.length >= 6) {
      const botId = parts[2]!;
      const sessionId = parts[4]!;
      await getBotOrThrow(hub, botId);
      const session = await getSessionOrThrow(hub, botId, sessionId);
      const stub = botStub(env, botId);

      if (parts[5] === "messages" && parts.length === 6) {
        if (method === "GET") {
          const history = await stub.getHistory(botId, session);
          return json(history as ApiHistory);
        }
        if (method === "POST") {
          const body = await readJson<ApiSendRequest>(request);
          const result = await stub.sendMessage({
            botId,
            sessionId,
            sessionTitle: session.title,
            text: typeof body.text === "string" ? body.text : "",
            clientId: stringField(body.clientId),
            timeZone: stringField(body.timeZone),
          });
          if (!result.accepted) {
            return json(result, result.blocked.reason === "invalid_request" ? 400 : 409);
          }
          return json(result, 202);
        }
        return json(errorBody("method_not_allowed", "method not allowed"), 405);
      }

      // Click on a stored REPLY_ACTION.
      if (parts[5] === "messages" && parts.length === 8 && parts[7] === "click") {
        if (method !== "POST") {
          return json(errorBody("method_not_allowed", "method not allowed"), 405);
        }
        const body = await readJson<Record<string, unknown>>(request);
        const elementId = stringField(body.elementId);
        if (!elementId) {
          return json(errorBody("invalid_request", "elementId is required"), 400);
        }
        const result = await stub.clickReply({
          botId,
          session,
          messageId: parts[6]!,
          elementId,
          ...(typeof body.blockId === "string" ? { blockId: body.blockId } : {}),
          ...(typeof body.option === "number" ? { option: body.option } : {}),
        });
        return json(result, result.accepted ? 202 : 400);
      }

      // Submission of a stored `Form`.
      if (parts[5] === "messages" && parts.length === 8 && parts[7] === "submit") {
        if (method !== "POST") {
          return json(errorBody("method_not_allowed", "method not allowed"), 405);
        }
        const body = await readJson<Record<string, unknown>>(request);
        const blockId = stringField(body.blockId);
        const elementId = stringField(body.elementId);
        const submissionId = stringField(body.submissionId);
        if (!blockId || !elementId || !submissionId) {
          return json(
            errorBody("invalid_request", "blockId, elementId and submissionId are required"),
            400,
          );
        }
        const result = await stub.submitForm({
          botId,
          session,
          messageId: parts[6]!,
          blockId,
          elementId,
          submissionId,
          values: body.values,
        });
        if (!result.accepted) {
          return json(result, result.blocked.reason === "invalid_request" ? 400 : 409);
        }
        return json(result, 202);
      }

      if (parts[5] === "stop" && parts.length === 6) {
        if (method !== "POST") return json(errorBody("method_not_allowed", "method not allowed"), 405);
        return json(await stub.stop(botId, sessionId));
      }
      if (parts[5] === "pause" && parts.length === 6) {
        if (method !== "POST") return json(errorBody("method_not_allowed", "method not allowed"), 405);
        return json(await stub.pause(botId, sessionId));
      }
      if (parts[5] === "resume" && parts.length === 6) {
        if (method !== "POST") return json(errorBody("method_not_allowed", "method not allowed"), 405);
        return json(await stub.resume(botId, sessionId));
      }
      if (parts[5] === "presence" && parts.length === 6) {
        if (method !== "POST") return json(errorBody("method_not_allowed", "method not allowed"), 405);
        const body = await readJson<Record<string, unknown>>(request);
        const viewing = body.viewing === true;
        await stub.setSessionPresence(botId, sessionId, auth.deviceId, viewing);
        return json({ ok: true, viewing });
      }
    }

    // /api/bots/:botId/model
    if (parts[1] === "bots" && parts[3] === "model" && parts.length === 4) {
      const botId = parts[2]!;
      const bot = await getBotOrThrow(hub, botId);
      const connection = bot.modelConnectionId
        ? await hub.getModelConnection(bot.modelConnectionId)
        : null;
      return json({
        botId,
        connectionId: bot.modelConnectionId,
        modelId: bot.modelId,
        connection: connection ? describeConnection(connection) : null,
      });
    }

    // /api/bots/:botId/events (WebSocket upgrade or JSON catch-up)
    if (parts[1] === "bots" && parts[3] === "events" && parts.length === 4) {
      const botId = parts[2]!;
      await getBotOrThrow(hub, botId);
      const headers = new Headers(request.headers);
      headers.set("x-tinybot-device-id", auth.deviceId);
      return botStub(env, botId).fetch(new Request(request, { headers }));
    }

    // /api/memories/:id
    if (parts[1] === "memories" && parts.length === 3) {
      const memoryId = parts[2]!;
      const existing = await hub.getMemory(memoryId);
      if (!existing) {
        throw new HubError("memory_not_found", `memory ${memoryId} does not exist`);
      }
      if (method === "PATCH" || method === "PUT") {
        const body = await readJson<Record<string, unknown>>(request);
        if (typeof body.text !== "string") {
          return json(errorBody("memory_invalid_text", "text is required"), 400);
        }
        const updated = await hub.updateMemory(memoryId, { text: body.text });
        return json({ memory: toApiMemory(updated) });
      }
      if (method === "DELETE") {
        const deleted = await hub.deleteMemory(memoryId);
        const botIds = existing.botId
          ? [existing.botId]
          : (await hub.listBots()).map((bot) => bot.id);
        await emitMemoryChanged(env, botIds, memoryRouteInput({ action: "forgotten", memory: deleted }));
        return json({ deleted: true, memory: toApiMemory(deleted) });
      }
      return json(errorBody("method_not_allowed", "method not allowed"), 405);
    }

    // /api/memories/:id/restore
    if (parts[1] === "memories" && parts.length === 4 && parts[3] === "restore") {
      if (method !== "POST") {
        return json(errorBody("method_not_allowed", "method not allowed"), 405);
      }
      const memoryId = parts[2]!;
      const existing = await hub.getMemory(memoryId);
      if (!existing) {
        throw new HubError("memory_not_found", `memory ${memoryId} does not exist`);
      }
      const restored = await hub.restoreMemory(memoryId);
      const botIds = existing.botId
        ? [existing.botId]
        : (await hub.listBots()).map((bot) => bot.id);
      await emitMemoryChanged(env, botIds, memoryRouteInput({ action: "restored", memory: restored }));
      return json({ memory: toApiMemory(restored) });
    }

    // /api/model/connections
    if (parts[1] === "model" && parts[2] === "connections" && parts.length === 3) {
      if (method !== "GET") return json(errorBody("method_not_allowed", "method not allowed"), 405);
      const connections = await hub.listModelConnections();
      return json({
        connections: connections.map(describeConnection),
        capabilities: { ai_gateway: aiGatewayCapability(env) },
      });
    }

    // /api/model/connections/:id[/refresh]
    if (parts[1] === "model" && parts[2] === "connections" && parts.length >= 4) {
      const id = parts[3]!;
      const kind = connectionKind(id);
      if (!kind) {
        return json(errorBody("model_connection_not_found", `unknown connection ${id}`), 404);
      }
      if (parts.length === 4) {
        if (method === "GET") {
          const record = await hub.getModelConnection(id);
          return record
            ? json({ connection: describeConnection(record) })
            : json(errorBody("model_connection_not_found", `unknown connection ${id}`), 404);
        }
        if (method === "PUT" || method === "POST") {
          return updateConnection(request, env, hub, id);
        }
        if (method === "DELETE") {
          const existing = await hub.getModelConnection(id);
          const record = await hub.upsertModelConnection({
            id,
            kind,
            label: normalizeConnectionLabel(kind, existing?.label),
            configJson: "{}",
            encryptedSecret: null,
            status: "not_configured",
          });
          return json({ connection: describeConnection(record) });
        }
        return json(errorBody("method_not_allowed", "method not allowed"), 405);
      }
      if (parts.length === 5 && parts[4] === "refresh" && kind === "chatgpt_legacy") {
        if (method !== "POST") return json(errorBody("method_not_allowed", "method not allowed"), 405);
        const record = await hub.getModelConnection(id);
        if (!record) return json(errorBody("model_connection_not_found", `unknown connection ${id}`), 404);
        if (!env.CONNECTOR_MASTER_KEY) {
          return json(errorBody("connector_master_key_missing", "CONNECTOR_MASTER_KEY is missing"), 400);
        }
        const ciphertext = await hub.getModelConnectionSecret(id);
        if (!ciphertext) {
          const updated = await hub.upsertModelConnection({
            id,
            kind,
            label: normalizeConnectionLabel("chatgpt_legacy", record.label),
            status: "not_configured",
          });
          return json({ connection: describeConnection(updated) });
        }
        let secret: ChatGptSecret;
        try {
          const parsed: unknown = JSON.parse(
            await decryptSecret(ciphertext, env.CONNECTOR_MASTER_KEY),
          );
          if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
            throw new Error("invalid stored ChatGPT secret");
          }
          secret = parsed as ChatGptSecret;
        } catch {
          return json(
            errorBody("chatgpt_refresh_unavailable", "Could not refresh ChatGPT sign-in. Try again."),
            502,
          );
        }
        try {
          const refreshed = await refreshChatGptSecret(secret, undefined, {
            refreshReason: "proactive_expiry",
          });
          let persisted: Awaited<ReturnType<typeof persistRefreshedChatGptSecret>>;
          try {
            persisted = await persistRefreshedChatGptSecret(
              hub,
              env,
              record,
              ciphertext,
              refreshed,
            );
          } catch {
            return json(
              errorBody(
                "chatgpt_refresh_unavailable",
                "Could not refresh ChatGPT sign-in. Try again.",
              ),
              502,
            );
          }
          if (!persisted) {
            const current = await hub.getModelConnection(id);
            if (!current) {
              return json(errorBody("model_connection_not_found", `unknown connection ${id}`), 404);
            }
            return json({ connection: describeConnection(current) });
          }
          return json({ connection: describeConnection(persisted.record) });
        } catch (error) {
          if (error instanceof ChatGptRefreshError && error.rejected) {
            const expired = await markChatGptConnectionExpiredIfCurrent(
              hub,
              record,
              ciphertext,
            );
            if (!expired) {
              const current = await hub.getModelConnection(id);
              if (current) return json({ connection: describeConnection(current) });
              return json(errorBody("model_connection_not_found", `unknown connection ${id}`), 404);
            }
            return json({ connection: describeConnection(expired) }, 409);
          }
          return json(
            errorBody("chatgpt_refresh_unavailable", "Could not refresh ChatGPT sign-in. Try again."),
            502,
          );
        }
      }
      if (
        parts.length === 5 &&
        kind === "ai_gateway" &&
        (parts[4] === "gateways" || parts[4] === "models")
      ) {
        if (method !== "GET") {
          return json(errorBody("method_not_allowed", "method not allowed"), 405);
        }
        try {
          if (parts[4] === "gateways") {
            return json(await getGatewayList(env));
          }
          return json(await getGatewayModelCatalog(env));
        } catch (error) {
          if (error instanceof GatewayCatalogError) {
            return json(errorBody(error.code, error.message), error.status);
          }
          return json(
            errorBody(
              "gateway_catalog_unavailable",
              "Could not load live Cloudflare AI Gateway data. Try again.",
            ),
            502,
          );
        }
      }
      if (parts.length === 5 && parts[4] === "models" && kind === "chatgpt_legacy") {
        if (method !== "GET") {
          return json(errorBody("method_not_allowed", "method not allowed"), 405);
        }
        try {
          const catalog = await getCodexModelCatalog(hub, env);
          return json(catalog);
        } catch (error) {
          if (error instanceof CodexCatalogError) {
            return json(errorBody(error.code, error.message), error.status);
          }
          return json(
            errorBody("codex_catalog_unavailable", "Could not load the live Codex model list. Try again."),
            502,
          );
        }
      }
      if (parts.length === 5 && parts[4] === "model" && kind === "chatgpt_legacy") {
        if (method !== "PUT" && method !== "PATCH" && method !== "POST") {
          return json(errorBody("method_not_allowed", "method not allowed"), 405);
        }
        const body = await readJson<Record<string, unknown>>(request);
        const result = await updateChatGptModel(hub, env, body.modelId);
        if (!result.ok || !result.record) {
          return json(
            errorBody(result.errorCode ?? "invalid_model", result.error ?? "Unknown Codex model"),
            result.status ?? 400,
          );
        }
        return json({ connection: describeConnection(result.record) });
      }
      if (
        parts.length === 5 &&
        (parts[4] === "models" || parts[4] === "catalog") &&
        (kind === "opencode_go" || kind === "openrouter")
      ) {
        if (method !== "GET") {
          return json(errorBody("method_not_allowed", "method not allowed"), 405);
        }
        const force = url.searchParams.get("refresh") === "1";
        try {
          const catalog = await getProviderModelCatalog(kind, { force });
          return json(catalog);
        } catch (error) {
          if (error instanceof ProviderCatalogError) {
            return json(errorBody(error.code, error.message), error.status);
          }
          return json(
            errorBody(
              "provider_catalog_unavailable",
              "Could not load the live model list. Try again.",
            ),
            502,
          );
        }
      }
      if (parts.length === 6 && parts[4] === "device" && kind === "chatgpt_legacy") {
        const action = parts[5];
        if (action === "start") {
          if (method !== "POST") {
            return json(errorBody("method_not_allowed", "method not allowed"), 405);
          }
          if (!env.CONNECTOR_MASTER_KEY) {
            return json(
              errorBody(
                "connector_master_key_missing",
                "CONNECTOR_MASTER_KEY is required to encrypt ChatGPT tokens",
              ),
              400,
            );
          }
          try {
            const started = await hub.startChatGptDeviceLogin();
            if (started.status === "failed") {
              const raw = started.message ?? "";
              const message =
                raw.length <= 240 &&
                /^(Could not |OpenAI |ChatGPT |Device-code |CONNECTOR_MASTER_KEY)/.test(raw)
                  ? raw
                  : "Could not start ChatGPT sign-in. Try again.";
              return json(errorBody("chatgpt_device_unavailable", message), 502);
            }
            return json(started);
          } catch (error) {
            const raw = error instanceof Error ? error.message : "";
            const message =
              raw.length <= 240 &&
              /^(Could not |OpenAI |ChatGPT |Device-code |CONNECTOR_MASTER_KEY)/.test(raw)
                ? raw
                : "Could not start ChatGPT sign-in. Try again.";
            return json(errorBody("chatgpt_device_unavailable", message), 502);
          }
        }
        if (action === "status") {
          if (method !== "GET") {
            return json(errorBody("method_not_allowed", "method not allowed"), 405);
          }
          return json(await hub.getChatGptDeviceLoginStatus());
        }
        if (action === "cancel") {
          if (method !== "POST") {
            return json(errorBody("method_not_allowed", "method not allowed"), 405);
          }
          return json(await hub.cancelChatGptDeviceLogin());
        }
        return json(errorBody("not_found", "not found"), 404);
      }
    }

    return json(errorBody("not_found", "not found"), 404);
  } catch (error) {
    const known = hubErrorFrom(error);
    if (known) {
      return json(errorBody(known.code, known.message), known.status);
    }
    return json(errorBody("internal_error", "internal error"), 500);
  }
}

export type { ApiBlocked, ApiConnectionKind, HubDO, HubStore };
