import type {
  ApiBlocked,
  ApiBot,
  ApiConnectionKind,
  ApiErrorBody,
  ApiHistory,
  ApiRun,
  ApiSendRequest,
  ApiSendResult,
  ApiSession,
} from "@tinybot/protocol";
import type { Env } from "../env";
import { getHub } from "../auth/session";
import type { BotRecord, ModelConnectionKind, SessionRecord } from "../hub/store";
import { HubError, type HubStore } from "../hub/store";
import type { HubDO } from "../hub-do";
import {
  describeConnection,
  encryptChatGptSecret,
  isBaseUrlHttps,
  parseConnectionConfig,
  refreshChatGptSecret,
  type ChatGptSecret,
} from "../models/connections";
import { decryptSecret } from "../models/crypto";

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
interface BotRpc {
  getActiveRun(botId: string): Promise<ApiRun | null>;
  ensureSession(botId: string, sessionId: string, title: string): Promise<void>;
  getHistory(botId: string, session: SessionRecord): Promise<ApiHistory>;
  sendMessage(input: {
    botId: string;
    sessionId: string;
    sessionTitle: string;
    text: string;
    clientId?: string;
  }): Promise<ApiSendResult>;
  clickReply(input: {
    botId: string;
    session: SessionRecord;
    messageId: string;
    elementId: string;
  }): Promise<ApiSendResult>;
  stop(botId: string, sessionId: string): Promise<{ stopped: boolean; runId?: string }>;
  pause(botId: string, sessionId: string): Promise<{ paused: boolean; runId?: string }>;
  resume(botId: string, sessionId: string): Promise<{ resumed: boolean; runId?: string }>;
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

function toApiBot(bot: BotRecord, activeRun?: ApiBot["activeRun"]): ApiBot {
  return {
    id: bot.id,
    name: bot.name,
    themeColor: bot.themeColor,
    modelConnectionId: bot.modelConnectionId,
    modelId: bot.modelId,
    autoMemory: bot.autoMemory,
    pinnedMachineId: bot.pinnedMachineId,
    createdAt: bot.createdAt,
    updatedAt: bot.updatedAt,
    ...(activeRun === undefined ? {} : { activeRun }),
  };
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

function connectionKind(id: string): ModelConnectionKind | null {
  return id === "ai_gateway" || id === "chatgpt_legacy" || id === "custom_openai" ? id : null;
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
    const gatewayId = stringField(body.gatewayId);
    const modelId = stringField(body.modelId);
    const nextConfig = { ...config, gatewayId, modelId };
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
    if (baseUrl && !isBaseUrlHttps(baseUrl)) {
      return json(errorBody("invalid_setting", "custom baseUrl must be HTTPS"), 400);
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
        : env.CUSTOM_API_KEY
          ? "key_stored"
          : "key_missing",
    });
    return json({ connection: describeConnection(record) });
  }

  // chatgpt_legacy: tokens are encrypted at rest, never returned.
  const accessToken = stringField(body.accessToken);
  const refreshToken = stringField(body.refreshToken);
  const modelId = stringField(body.modelId) ?? config.modelId;
  const accountId = stringField(body.accountId) ?? config.accountId;
  const expiresAt = numberField(body.expiresAt) ?? config.expiresAt;
  if (!accessToken) {
    return json(errorBody("invalid_setting", "accessToken is required"), 400);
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
  const secret: ChatGptSecret = { accessToken, refreshToken, expiresAt, accountId };
  const ciphertext = await encryptChatGptSecret(secret, env.CONNECTOR_MASTER_KEY);
  const record = await hub.upsertModelConnection({
    id,
    kind,
    label: existing?.label ?? "ChatGPT (legacy token)",
    configJson: JSON.stringify({
      modelId: modelId ?? "gpt-5.6-luna",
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
  void auth;
  const url = new URL(request.url);
  const parts = url.pathname.split("/").filter((part) => part.length > 0);
  if (parts[0] !== "api") {
    return json(errorBody("not_found", "not an API route"), 404);
  }
  const method = request.method.toUpperCase();
  const hub = getHub(env);

  try {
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
        const created = await hub.createBot({
          name,
          themeColor: stringField(body.themeColor),
          modelConnectionId: stringField(body.modelConnectionId) ?? null,
          modelId: stringField(body.modelId) ?? null,
          autoMemory: body.autoMemory === false ? false : true,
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
        const activeRun = await botStub(env, botId).getActiveRun(botId);
        return json({ bot: toApiBot(bot, activeRun) });
      }
      if (method === "PATCH" || method === "PUT") {
        const body = await readJson<Record<string, unknown>>(request);
        const updated = await hub.updateBot(botId, {
          name: stringField(body.name),
          themeColor: stringField(body.themeColor),
          modelConnectionId:
            body.modelConnectionId === null
              ? null
              : stringField(body.modelConnectionId),
          modelId: body.modelId === null ? null : stringField(body.modelId),
          autoMemory: typeof body.autoMemory === "boolean" ? body.autoMemory : undefined,
        });
        return json({ bot: toApiBot(updated) });
      }
      return json(errorBody("method_not_allowed", "method not allowed"), 405);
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
        });
        return json(result, result.accepted ? 202 : 400);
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
      return botStub(env, botId).fetch(request);
    }

    // /api/model/connections
    if (parts[1] === "model" && parts[2] === "connections" && parts.length === 3) {
      if (method !== "GET") return json(errorBody("method_not_allowed", "method not allowed"), 405);
      const connections = await hub.listModelConnections();
      return json({ connections: connections.map(describeConnection) });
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
            label: existing?.label ?? id,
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
            label: record.label,
            status: "not_configured",
          });
          return json({ connection: describeConnection(updated) });
        }
        try {
          const secret = JSON.parse(
            await decryptSecret(ciphertext, env.CONNECTOR_MASTER_KEY),
          ) as ChatGptSecret;
          const refreshed = await refreshChatGptSecret(secret);
          const encrypted = await encryptChatGptSecret(refreshed, env.CONNECTOR_MASTER_KEY);
          const existingConfig = parseConnectionConfig(record);
          const updated = await hub.upsertModelConnection({
            id,
            kind,
            label: record.label,
            configJson: JSON.stringify({
              ...existingConfig,
              expiresAt: refreshed.expiresAt,
            }),
            encryptedSecret: encrypted,
            status: "connected",
          });
          return json({ connection: describeConnection(updated) });
        } catch {
          const updated = await hub.upsertModelConnection({
            id,
            kind,
            label: record.label,
            status: "expired",
          });
          return json({ connection: describeConnection(updated) }, 409);
        }
      }
    }

    return json(errorBody("not_found", "not found"), 404);
  } catch (error) {
    if (error instanceof HubError) {
      const status = error.code.endsWith("_not_found") ? 404 : 400;
      return json(errorBody(error.code, error.message), status);
    }
    return json(
      errorBody(
        "internal_error",
        error instanceof Error ? error.message : "internal error",
      ),
      500,
    );
  }
}

export type { ApiBlocked, ApiConnectionKind, HubDO, HubStore };
