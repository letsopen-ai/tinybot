import type { ApiSecretFulfilRequest } from "@tinybots/protocol";
import { getHub } from "../auth/session";
import { resolveWebAuthnConfig } from "../auth/webauthn";
import type { Env } from "../env";
import type { SecretWriteResult } from "./service";

/**
 * Every mutating secret route, classified for the walk-the-table guard test.
 * An unlisted route fails `access-passkey-guard.test.ts`.
 */
export const SECRET_MUTATING_ROUTES = [
  { method: "DELETE", path: "/api/secrets/:kind/:id", access: "free" },
  { method: "POST", path: "/api/secrets/:kind/:id/replace", access: "widening-if-connector" },
  { method: "POST", path: "/api/secret-requests/:id/fulfil", access: "widening-if-connector" },
  { method: "POST", path: "/api/secret-requests/:id/cancel", access: "free" },
] as const;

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
    if (parts[1] === "secrets") {
      if (parts.length === 2) {
        if (method !== "GET") return fail(405, "method_not_allowed", "method not allowed");
        return json(await hub.listSecrets());
      }
      const kind = parts[2]!;
      const id = decodeURIComponent(parts[3] ?? "");
      if (parts.length === 4 && method === "DELETE") {
        return (await hub.deleteSecret(kind, id, auth.deviceId))
          ? json({ deleted: true })
          : fail(404, "secret_not_found", "This secret cannot be removed here.");
      }
      if (parts.length === 5 && parts[4] === "replace" && method === "POST") {
        if (!isSecureTransport(url)) return fail(400, "https_required", "HTTPS is required.");
        const body = await readObject(request);
        if (!body) return fail(400, "invalid_setting", "The request could not be read.");
        const result = await hub.replaceSecret(
          kind,
          id,
          { value: body.value, confirmDomain: body.confirmDomain },
          {
            deviceId: auth.deviceId,
            proof: body.proof,
            site: resolveWebAuthnConfig(request, env),
          },
          url.origin,
        );
        return result.ok ? json({ testedOk: result.testedOk }) : json(result.body, result.status);
      }
      return fail(404, "not_found", "not found");
    }

    const id = parts[2] ?? "";
    if (parts.length === 3 && method === "GET") {
      const found = await hub.getSecretRequest(id);
      return found
        ? json({ request: found })
        : fail(404, "secret_request_not_found", "This request no longer exists.");
    }
    if (parts.length !== 4 || (parts[3] !== "fulfil" && parts[3] !== "cancel")) {
      return fail(404, "not_found", "not found");
    }
    if (method !== "POST") return fail(405, "method_not_allowed", "method not allowed");
    let result: SecretWriteResult;
    if (parts[3] === "cancel") {
      result = await hub.cancelSecretRequest(id);
    } else {
      if (!isSecureTransport(url)) return fail(400, "https_required", "HTTPS is required.");
      const body = await readObject(request);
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
      result = await hub.fulfilSecretRequest(
        id,
        input,
        {
          deviceId: auth.deviceId,
          proof: body.proof,
          site: resolveWebAuthnConfig(request, env),
        },
        url.origin,
      );
    }
    if (!result.ok) return json(result.body, result.status);
    const saved = result.request;
    // The bot learns only that the request was resolved. Starting its follow-up
    // turn can take a while, so it does not hold up the owner's response.
    const bot = env.BOT.get(env.BOT.idFromName(saved.botId)) as unknown as {
      applySecretResolution(botId: string, requestId: string): Promise<void>;
    };
    const notify = () => bot.applySecretResolution(saved.botId, saved.id);
    ctx.waitUntil(notify().catch(notify).catch(() => undefined));
    return json({ request: saved });
  } catch {
    // Unknown errors are never described: they could quote the request.
    return fail(500, "internal_error", "Could not finish that. Nothing else was changed.");
  }
}
