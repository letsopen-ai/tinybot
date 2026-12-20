import type { Env } from "../env";
import { jsonError, jsonResponse } from "../http/security";
import {
  randomBase64Url,
  sha256Hex,
  timingSafeEqual,
} from "./crypto";
import { checkSignInRateLimit } from "./rate-limit";
import type { PasskeyRemovalChoice } from "../hub/store";
import {
  authenticateRequest,
  cleanDeviceLabel,
  clearDeviceCookie,
  getHub,
  issueDevice,
  publicDevice,
} from "./session";
import {
  handlePasskeyAuthenticatedRequest,
  handlePasskeyPublicRequest,
} from "./passkey-routes";

const MAX_CODE_LENGTH = 512;
export const INVITE_TTL_MS = 10 * 60 * 1000;

async function readCodeBody(
  request: Request,
): Promise<{ code: string; label: string } | null> {
  let raw: unknown;
  try {
    raw = await request.json();
  } catch {
    return null;
  }
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return null;
  }
  const record = raw as Record<string, unknown>;
  if (typeof record.code !== "string") {
    return null;
  }
  const code = record.code.trim();
  if (!code || code.length > MAX_CODE_LENGTH) {
    return null;
  }
  return { code, label: cleanDeviceLabel(record.label) };
}

async function handleBootstrap(request: Request, env: Env): Promise<Response> {
  const configuredHash = env.BOOTSTRAP_CODE_HASH?.trim().toLowerCase();
  if (!configuredHash || !env.SESSION_SIGNING_KEY) {
    return jsonError(500, "auth_not_configured");
  }
  const body = await readCodeBody(request);
  if (!body) {
    return jsonError(400, "invalid_request");
  }
  const codeHash = await sha256Hex(body.code);
  if (!timingSafeEqual(codeHash, configuredHash)) {
    return jsonError(401, "invalid_code");
  }
  const hub = getHub(env);
  const claimed = await hub.claimBootstrapCode(codeHash, Date.now());
  if (!claimed) {
    return jsonError(401, "invalid_code");
  }
  const issued = await issueDevice(env, body.label);
  if (!issued) {
    return jsonError(500, "auth_not_configured");
  }
  return jsonResponse(
    { device: publicDevice(issued.device) },
    { status: 200, headers: { "set-cookie": issued.setCookie } },
  );
}

async function handleInviteSignIn(request: Request, env: Env): Promise<Response> {
  if (!env.SESSION_SIGNING_KEY) {
    return jsonError(500, "auth_not_configured");
  }
  const body = await readCodeBody(request);
  if (!body) {
    return jsonError(400, "invalid_request");
  }
  const codeHash = await sha256Hex(body.code);
  const hub = getHub(env);
  const invite = await hub.redeemDeviceInvite(codeHash, Date.now());
  if (!invite) {
    return jsonError(401, "invalid_invite");
  }
  const issued = await issueDevice(env, body.label);
  if (!issued) {
    return jsonError(500, "auth_not_configured");
  }
  return jsonResponse(
    { device: publicDevice(issued.device) },
    { status: 200, headers: { "set-cookie": issued.setCookie } },
  );
}

async function handleCreateInvite(
  request: Request,
  env: Env,
  deviceId: string,
): Promise<Response> {
  const now = Date.now();
  const code = randomBase64Url(32);
  const codeHash = await sha256Hex(code);
  const expiresAt = now + INVITE_TTL_MS;
  const hub = getHub(env);
  await hub.createDeviceInvite({
    codeHash,
    createdByDeviceId: deviceId,
    expiresAt,
    createdAt: now,
  });
  const requestUrl = new URL(request.url);
  const publicHost = env.PUBLIC_HOST?.trim();
  const host = publicHost || requestUrl.host;
  const scheme = publicHost ? "https" : requestUrl.protocol.replace(":", "");
  return jsonResponse(
    {
      code,
      url: `${scheme}://${host}/invite#${code}`,
      expiresAt,
    },
    { status: 201 },
  );
}

async function handleListDevices(env: Env, currentDeviceId: string): Promise<Response> {
  const hub = getHub(env);
  const devices = await hub.listDevices();
  return jsonResponse({
    devices: devices.map((device) => ({
      ...publicDevice(device),
      current: device.id === currentDeviceId,
    })),
  });
}

interface EventStreamBotRpc {
  closeEventStreamsForDevice(deviceId: string): Promise<number>;
}

/**
 * A signed-in browser's event WebSocket is authenticated only at upgrade.
 * Revocation must also close any already-open streams for that device so it
 * stops receiving new messages, approvals and tool output immediately.
 */
async function closeDeviceEventStreams(env: Env, deviceId: string): Promise<void> {
  try {
    const hub = getHub(env);
    const bots = await hub.listBots();
    await Promise.all(
      bots.map(async (bot) => {
        try {
          const stub = env.BOT.get(env.BOT.idFromName(bot.id)) as unknown as EventStreamBotRpc;
          await stub.closeEventStreamsForDevice(deviceId);
        } catch {
          // Best effort: failing to reach one bot must not undo the revocation.
        }
      }),
    );
  } catch {
    // The device row is already revoked, so every new request fails closed.
  }
}


interface ParsedDeviceRemoval {
  passkeys?: PasskeyRemovalChoice;
}

async function readOptionalJsonBody(
  request: Request,
): Promise<{ present: boolean; body: Record<string, unknown> | null }> {
  let text: string;
  try {
    text = await request.text();
  } catch {
    return { present: true, body: null };
  }
  if (!text.trim()) return { present: false, body: {} };
  try {
    const raw = JSON.parse(text) as unknown;
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
      return { present: true, body: null };
    }
    return { present: true, body: raw as Record<string, unknown> };
  } catch {
    return { present: true, body: null };
  }
}

function validId(value: unknown): value is string {
  return typeof value === "string" && value.length > 0 && value.length <= 128;
}

/**
 * The optional body of the remove-device and logout requests. Omitting the
 * passkey choice keeps the passkeys, which is how older clients behave.
 */
function parseDeviceRemoval(body: Record<string, unknown>): ParsedDeviceRemoval | null {
  if (!("passkeys" in body)) return {};
  if (body.passkeys === "keep") {
    return "passkeyIds" in body || "knownUse" in body ? null : {};
  }
  if (body.passkeys !== "remove") return null;
  const passkeyIds = body.passkeyIds;
  const knownUse = body.knownUse;
  if (!Array.isArray(passkeyIds) || passkeyIds.length > 100) return null;
  if (!Array.isArray(knownUse) || knownUse.length !== passkeyIds.length) return null;
  if (
    passkeyIds.some((id) => !validId(id)) ||
    new Set(passkeyIds).size !== passkeyIds.length
  ) {
    return null;
  }
  const knownUsedBy: Record<string, string[]> = {};
  for (const entry of knownUse) {
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) return null;
    const record = entry as Record<string, unknown>;
    if (!validId(record.passkeyId) || !passkeyIds.includes(record.passkeyId)) return null;
    if (record.passkeyId in knownUsedBy) return null;
    const deviceIds = record.deviceIds;
    if (!Array.isArray(deviceIds) || deviceIds.length > 100) return null;
    if (deviceIds.some((id) => !validId(id)) || new Set(deviceIds).size !== deviceIds.length) {
      return null;
    }
    knownUsedBy[record.passkeyId] = [...deviceIds];
  }
  return { passkeys: { passkeyIds: [...passkeyIds], knownUsedBy } };
}

async function handleRevokeDevice(
  request: Request,
  env: Env,
  currentDeviceId: string,
  deviceId: string,
): Promise<Response> {
  if (!deviceId || deviceId.length > 128) {
    return jsonError(400, "invalid_request");
  }
  const optional = await readOptionalJsonBody(request);
  if (optional.body === null) {
    return jsonError(400, "invalid_request");
  }
  const parsed = parseDeviceRemoval(optional.body);
  if (!parsed) {
    return jsonError(400, "invalid_request");
  }
  const hub = getHub(env);
  const result = await hub.tryRemoveDevice(deviceId, {
    at: Date.now(),
    passkeys: parsed.passkeys,
  });
  if (!result.ok) {
    if (result.code === "device_not_found") {
      return jsonError(404, "device_not_found");
    }
    if (result.code === "device_passkeys_changed") {
      return jsonError(409, "device_passkeys_changed");
    }
    return jsonError(400, "invalid_request");
  }
  await closeDeviceEventStreams(env, deviceId);
  const headers: Record<string, string> = {};
  if (deviceId === currentDeviceId) {
    headers["set-cookie"] = clearDeviceCookie();
  }
  return jsonResponse(
    {
      device: publicDevice(result.result.device),
      removedPasskeys: result.result.removedPasskeyIds.length,
    },
    { headers },
  );
}

async function handleLogout(request: Request, env: Env): Promise<Response> {
  const optional = await readOptionalJsonBody(request);
  if (optional.body === null) {
    return jsonError(400, "invalid_request");
  }
  const parsed = parseDeviceRemoval(optional.body);
  if (!parsed) {
    return jsonError(400, "invalid_request");
  }
  const authenticated = await authenticateRequest(request, env);
  if (authenticated) {
    const result = await getHub(env).tryRemoveDevice(authenticated.device.id, {
      at: Date.now(),
      passkeys: parsed.passkeys,
    });
    if (!result.ok) {
      if (result.code === "device_passkeys_changed") {
        return jsonError(409, "device_passkeys_changed");
      }
      if (result.code !== "device_not_found") {
        return jsonError(400, "invalid_request");
      }
    }
    await closeDeviceEventStreams(env, authenticated.device.id);
  }
  return jsonResponse(
    { ok: true },
    { headers: { "set-cookie": clearDeviceCookie() } },
  );
}

function methodNotAllowed(allow: string): Response {
  return jsonError(405, "method_not_allowed", { headers: { allow } });
}

/**
 * Handles every `/api/auth/*` route. Sign-in endpoints are rate limited;
 * device management requires a valid signed device cookie.
 */
export async function handleAuthRequest(
  request: Request,
  env: Env,
  url: URL,
): Promise<Response> {
  const path = url.pathname;
  const method = request.method.toUpperCase();

  if (path === "/api/auth/bootstrap") {
    if (method !== "POST") {
      return methodNotAllowed("POST");
    }
    const rate = checkSignInRateLimit(request, "bootstrap");
    if (!rate.allowed) {
      return jsonError(429, "rate_limited", {
        headers: { "retry-after": String(rate.retryAfterSeconds) },
      });
    }
    return handleBootstrap(request, env);
  }

  if (path === "/api/auth/invite") {
    if (method !== "POST") {
      return methodNotAllowed("POST");
    }
    const rate = checkSignInRateLimit(request, "invite");
    if (!rate.allowed) {
      return jsonError(429, "rate_limited", {
        headers: { "retry-after": String(rate.retryAfterSeconds) },
      });
    }
    return handleInviteSignIn(request, env);
  }

  const publicPasskeyResponse = await handlePasskeyPublicRequest(request, env, url);
  if (publicPasskeyResponse) {
    return publicPasskeyResponse;
  }

  if (path === "/api/auth/logout") {
    if (method !== "POST") {
      return methodNotAllowed("POST");
    }
    return handleLogout(request, env);
  }

  const authenticated = await authenticateRequest(request, env);
  if (!authenticated) {
    return jsonError(401, "unauthorized");
  }
  const currentDeviceId = authenticated.device.id;

  const passkeyResponse = await handlePasskeyAuthenticatedRequest(
    request,
    env,
    url,
    currentDeviceId,
  );
  if (passkeyResponse) {
    return passkeyResponse;
  }

  if (path === "/api/auth/me") {
    if (method !== "GET") {
      return methodNotAllowed("GET");
    }
    return jsonResponse({ device: publicDevice(authenticated.device) });
  }

  if (path === "/api/auth/invites") {
    if (method !== "POST") {
      return methodNotAllowed("POST");
    }
    return handleCreateInvite(request, env, currentDeviceId);
  }

  if (path === "/api/auth/devices") {
    if (method !== "GET") {
      return methodNotAllowed("GET");
    }
    return handleListDevices(env, currentDeviceId);
  }

  const revokeMatch = /^\/api\/auth\/devices\/([^/]+)\/revoke$/.exec(path);
  if (revokeMatch) {
    if (method !== "POST") {
      return methodNotAllowed("POST");
    }
    let deviceId: string;
    try {
      deviceId = decodeURIComponent(revokeMatch[1]!);
    } catch {
      return jsonError(400, "invalid_request");
    }
    return handleRevokeDevice(request, env, currentDeviceId, deviceId);
  }

  const deviceMatch = /^\/api\/auth\/devices\/([^/]+)$/.exec(path);
  if (deviceMatch) {
    if (method !== "DELETE") {
      return methodNotAllowed("DELETE");
    }
    let deviceId: string;
    try {
      deviceId = decodeURIComponent(deviceMatch[1]!);
    } catch {
      return jsonError(400, "invalid_request");
    }
    return handleRevokeDevice(request, env, currentDeviceId, deviceId);
  }

  return jsonError(404, "not_found");
}
