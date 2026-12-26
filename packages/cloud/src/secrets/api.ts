import type { ApiSecretFulfilRequest } from "@tinybots/protocol";
import { getHub } from "../auth/session";
import { resolveWebAuthnConfig } from "../auth/webauthn";
import type { Env } from "../env";
import type { SecretWriteResult } from "./service";

interface SecretRouteContext {
  request: Request;
  env: Env;
  ctx: ExecutionContext;
  parts: string[];
  auth: { deviceId: string };
  hub: ReturnType<typeof getHub>;
  url: URL;
}

export interface SecretMutatingRoute {
  method: "POST" | "DELETE";
  path: string;
  access: "widening-if-connector" | "free";
  match(parts: string[]): boolean;
  handle(ctx: SecretRouteContext): Promise<Response>;
}

async function resolveSecretRequest(
  ctx: SecretRouteContext,
  result: SecretWriteResult,
): Promise<Response> {
  if (!result.ok) return json(result.body, result.status);
  const saved = result.request;
  // The bot learns only that the request was resolved. Starting its follow-up
  // turn can take a while, so it does not hold up the owner's response.
  const bot = ctx.env.BOT.get(ctx.env.BOT.idFromName(saved.botId)) as unknown as {
    applySecretResolution(botId: string, requestId: string): Promise<void>;
  };
  const notify = () => bot.applySecretResolution(saved.botId, saved.id);
  ctx.ctx.waitUntil(notify().catch(notify).catch(() => undefined));
  return json({ request: saved });
}

async function handleDeleteSecret(ctx: SecretRouteContext): Promise<Response> {
  const kind = ctx.parts[2]!;
  const id = decodeURIComponent(ctx.parts[3] ?? "");
  return (await ctx.hub.deleteSecret(kind, id, ctx.auth.deviceId))
    ? json({ deleted: true })
    : fail(404, "secret_not_found", "This secret cannot be removed here.");
}

async function handleReplaceSecret(ctx: SecretRouteContext): Promise<Response> {
  if (!isSecureTransport(ctx.url)) return fail(400, "https_required", "HTTPS is required.");
  const kind = ctx.parts[2]!;
  const id = decodeURIComponent(ctx.parts[3] ?? "");
  const body = await readObject(ctx.request);
  if (!body) return fail(400, "invalid_setting", "The request could not be read.");
  const result = await ctx.hub.replaceSecret(
    kind,
    id,
    { value: body.value, confirmDomain: body.confirmDomain },
    {
      deviceId: ctx.auth.deviceId,
      proof: body.proof,
      site: resolveWebAuthnConfig(ctx.request, ctx.env),
    },
    ctx.url.origin,
  );
  return result.ok ? json({ testedOk: result.testedOk }) : json(result.body, result.status);
}

async function handleFulfilSecretRequest(ctx: SecretRouteContext): Promise<Response> {
  if (!isSecureTransport(ctx.url)) return fail(400, "https_required", "HTTPS is required.");
  const id = ctx.parts[2] ?? "";
  const body = await readObject(ctx.request);
  const values = body?.values;
  if (!body || !values || typeof values !== "object" || Array.isArray(values)) {
    return fail(400, "invalid_setting", "The request could not be read.");
  }
  const { secret, modelId } = values as Record<string, unknown>;
  const input: ApiSecretFulfilRequest = {
    values: {
      ...(typeof secret === "string" ? { secret } : {}),
      ...(typeof modelId === "string" ? { modelId } : {}),
    },
    ...(typeof body.confirmDomain === "string" ? { confirmDomain: body.confirmDomain } : {}),
    confirmOverwrite: body.confirmOverwrite === true,
  };
  const result = await ctx.hub.fulfilSecretRequest(
    id,
    input,
    {
      deviceId: ctx.auth.deviceId,
      proof: body.proof,
      site: resolveWebAuthnConfig(ctx.request, ctx.env),
    },
    ctx.url.origin,
  );
  return resolveSecretRequest(ctx, result);
}

async function handleCancelSecretRequest(ctx: SecretRouteContext): Promise<Response> {
  return resolveSecretRequest(ctx, await ctx.hub.cancelSecretRequest(ctx.parts[2] ?? ""));
}

/**
 * Every mutating secret route. `handleSecretsApi` dispatches directly from this
 * table, and `access-passkey-guard.test.ts` verifies both this table and that
 * no mutating branch lives outside it.
 */
export const SECRET_MUTATING_ROUTES: readonly SecretMutatingRoute[] = [
  {
    method: "DELETE",
    path: "/api/secrets/:kind/:id",
    access: "free",
    match: (p) => p[1] === "secrets" && p.length === 4,
    handle: handleDeleteSecret,
  },
  {
    method: "POST",
    path: "/api/secrets/:kind/:id/replace",
    access: "widening-if-connector",
    match: (p) => p[1] === "secrets" && p.length === 5 && p[4] === "replace",
    handle: handleReplaceSecret,
  },
  {
    method: "POST",
    path: "/api/secret-requests/:id/fulfil",
    access: "widening-if-connector",
    match: (p) => p[1] === "secret-requests" && p.length === 4 && p[3] === "fulfil",
    handle: handleFulfilSecretRequest,
  },
  {
    method: "POST",
    path: "/api/secret-requests/:id/cancel",
    access: "free",
    match: (p) => p[1] === "secret-requests" && p.length === 4 && p[3] === "cancel",
    handle: handleCancelSecretRequest,
  },
];

function json(body: unknown, status = 200): Response {
  return Response.json(body, { status, headers: { "cache-control": "no-store" } });
}

function fail(status: number, code: string, message: string): Response {
  return json({ error: { code, message } }, status);
}

const MAX_BODY_BYTES = 16 * 1024;

/** Never echoes the body: a parse error could otherwise repeat part of a secret. */
async function readObject(request: Request): Promise<Record<string, unknown> | null> {
  if (Number(request.headers.get("content-length") ?? "0") > MAX_BODY_BYTES) return null;
  try {
    const text = await request.text();
    if (text.length > MAX_BODY_BYTES) return null;
    const parsed: unknown = JSON.parse(text);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

/** Secrets travel over HTTPS only. Plain HTTP is accepted for local development. */
function isSecureTransport(url: URL): boolean {
  return (
    url.protocol === "https:" || ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname)
  );
}

/**
 * `/api/secrets` (Settings) and `/api/secret-requests/:id` (the trusted card).
 * The Worker has already authenticated the owner's device. There is
 * deliberately no WebSocket path that accepts a secret value.
 */
export async function handleSecretsApi(
  request: Request,
  env: Env,
  ctx: ExecutionContext,
  parts: string[],
  method: string,
  auth: { deviceId: string },
): Promise<Response | null> {
  if (parts[1] !== "secrets" && parts[1] !== "secret-requests") return null;
  const hub = getHub(env);
  const url = new URL(request.url);
  try {
    if (parts[1] === "secrets" && parts.length === 2) {
      if (method !== "GET") return fail(405, "method_not_allowed", "method not allowed");
      return json(await hub.listSecrets());
    }
    if (parts[1] === "secret-requests" && parts.length === 3 && method === "GET") {
      const found = await hub.getSecretRequest(parts[2] ?? "");
      return found
        ? json({ request: found })
        : fail(404, "secret_request_not_found", "This request no longer exists.");
    }
    const route = SECRET_MUTATING_ROUTES.find(
      (candidate) => candidate.method === method && candidate.match(parts),
    );
    if (route) {
      return await route.handle({ request, env, ctx, parts, auth, hub, url });
    }
    if (SECRET_MUTATING_ROUTES.some((candidate) => candidate.match(parts))) {
      return fail(405, "method_not_allowed", "method not allowed");
    }
    return fail(404, "not_found", "not found");
  } catch {
    // Unknown errors are never described: they could quote the request.
    return fail(500, "internal_error", "Could not finish that. Nothing else was changed.");
  }
}
