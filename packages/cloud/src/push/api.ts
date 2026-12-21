import type { ApiPushSubscription } from "@tinybots/protocol";
import type { Env } from "../env";
import { getHub } from "../auth/session";
import { HubError } from "../hub/store";

function json(body: unknown, status = 200): Response {
  return Response.json(body, { status });
}

function errorBody(code: string, message: string): { error: { code: string; message: string } } {
  return { error: { code, message } };
}

function statusForError(error: unknown): { code: string; message: string; status: number } | null {
  if (error instanceof HubError) {
    const status =
      error.code === "push_unavailable"
        ? 503
        : error.code === "device_not_found"
          ? 404
          : 400;
    return { code: error.code, message: error.message, status };
  }
  const raw = error as { code?: unknown; message?: unknown } | null;
  if (raw && typeof raw.code === "string") {
    const status =
      raw.code === "push_unavailable"
        ? 503
        : raw.code === "device_not_found"
          ? 404
          : 400;
    return {
      code: raw.code,
      message: typeof raw.message === "string" ? raw.message : raw.code,
      status,
    };
  }
  return null;
}

async function readBody(request: Request): Promise<Record<string, unknown>> {
  let parsed: unknown;
  try {
    parsed = await request.json();
  } catch {
    throw new HubError("invalid_setting", "request body must be valid JSON");
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new HubError("invalid_setting", "request body must be an object");
  }
  return parsed as Record<string, unknown>;
}

function readSubscription(value: unknown): ApiPushSubscription | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const record = value as Record<string, unknown>;
  const keys = record.keys;
  if (typeof record.endpoint !== "string" || !record.endpoint) return null;
  if (!keys || typeof keys !== "object" || Array.isArray(keys)) return null;
  const keyRecord = keys as Record<string, unknown>;
  if (typeof keyRecord.p256dh !== "string" || typeof keyRecord.auth !== "string") {
    return null;
  }
  const expirationTime =
    typeof record.expirationTime === "number" || record.expirationTime === null
      ? (record.expirationTime as number | null)
      : null;
  return {
    endpoint: record.endpoint,
    expirationTime,
    keys: { p256dh: keyRecord.p256dh, auth: keyRecord.auth },
  };
}

/**
 * Authenticated Web Push routes. The Worker has already checked the signed
 * device cookie, so a subscription is always attached to that device.
 */
export async function handlePushApi(
  request: Request,
  env: Env,
  parts: string[],
  method: string,
  auth: { deviceId: string },
  url: URL,
): Promise<Response | null> {
  if (parts[1] !== "push") return null;
  const hub = getHub(env);
  try {
    if (parts.length === 2) {
      if (method !== "GET") {
        return json(errorBody("method_not_allowed", "method not allowed"), 405);
      }
      const endpoint = url.searchParams.get("endpoint");
      return json(
        await hub.getPushConfig(
          auth.deviceId,
          url.origin,
          endpoint && endpoint.length <= 2048 ? endpoint : null,
        ),
      );
    }
    if (parts.length === 3 && parts[2] === "subscription") {
      if (method === "POST" || method === "PUT") {
        const body = await readBody(request);
        const subscription = readSubscription(body.subscription ?? body);
        if (!subscription) {
          return json(
            errorBody("push_endpoint_invalid", "a push subscription with keys is required"),
            400,
          );
        }
        const config = await hub.savePushSubscription(
          auth.deviceId,
          subscription,
          url.origin,
        );
        return json({ ...config, subscribed: config.deviceSubscriptions > 0 });
      }
      if (method === "DELETE") {
        const body = await readBody(request);
        const endpoint = typeof body.endpoint === "string" ? body.endpoint : "";
        const config = await hub.removePushSubscription(auth.deviceId, endpoint);
        return json({ ...config, subscribed: config.deviceSubscriptions > 0 });
      }
      return json(errorBody("method_not_allowed", "method not allowed"), 405);
    }
    if (parts.length === 3 && parts[2] === "preferences") {
      if (method !== "PUT" && method !== "POST") {
        return json(errorBody("method_not_allowed", "method not allowed"), 405);
      }
      const body = await readBody(request);
      if (typeof body.runNotifications !== "boolean") {
        return json(
          errorBody("invalid_setting", "runNotifications must be true or false"),
          400,
        );
      }
      await hub.setRunNotifications(body.runNotifications);
      const endpoint = url.searchParams.get("endpoint");
      return json(
        await hub.getPushConfig(
          auth.deviceId,
          url.origin,
          endpoint && endpoint.length <= 2048 ? endpoint : null,
        ),
      );
    }
    if (parts.length === 3 && parts[2] === "test") {
      if (method !== "POST") {
        return json(errorBody("method_not_allowed", "method not allowed"), 405);
      }
      return json(await hub.sendTestPush(auth.deviceId, url.origin));
    }
    return json(errorBody("not_found", "not a push route"), 404);
  } catch (error) {
    const mapped = statusForError(error);
    if (mapped) return json(errorBody(mapped.code, mapped.message), mapped.status);
    return json(errorBody("push_failed", "notifications could not be changed"), 500);
  }
}
