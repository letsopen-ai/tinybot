import type { Env } from "../env";
import { readOptionalJsonBody } from "../http/optional-json";
import { jsonError, jsonResponse } from "../http/security";
import {
  randomBase64Url,
  sha256Hex,
  timingSafeEqual,
} from "./crypto";
import { parsePasskeyResetCode } from "./passkey-reset";
import { checkSignInRateLimit } from "./rate-limit";
import type { DeviceRecord, PasskeyRemovalChoice } from "../hub/store";
import type { HubOutcome } from "../hub-do";
import { resolveWebAuthnConfig } from "./webauthn";
import {
  authenticateRequest,
  cleanDeviceLabel,
  clearDeviceCookie,
  closeDeviceEventStreams,
  createSessionCookie,
  getHub,
  hashDeviceToken,
  issueDevice,
  newDeviceToken,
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
  const issued = await issueDevice(env, body.label, { kind: "setup", codeHash });
  if (!issued) {
    return jsonError(401, "invalid_code");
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
  const issued = await issueDevice(env, body.label, { kind: "invite", codeHash });
  if (!issued) {
    return jsonError(401, "invalid_invite");
  }
  return jsonResponse(
    { device: publicDevice(issued.device) },
    { status: 200, headers: { "set-cookie": issued.setCookie } },
  );
}

/**
 * Takes tinybots back with the link from `pnpm run deploy -- --reset-passkeys`.
 * Wrong, used and expired codes all get the same answer. Only this POST
 * changes anything; loading the page does not send the code.
 */
async function handlePasskeyReset(request: Request, env: Env): Promise<Response> {
  if (!env.SESSION_SIGNING_KEY) {
    return jsonError(500, "auth_not_configured");
  }
  const body = await readCodeBody(request);
  if (!body) {
    return jsonError(400, "invalid_request");
  }
  const codeHash = await sha256Hex(body.code);
  const configured = parsePasskeyResetCode(env.PASSKEY_RESET_CODE);
  if (!configured || !timingSafeEqual(codeHash, configured.codeHash)) {
    return jsonError(401, "invalid_reset_code");
  }
  const token = newDeviceToken();
  const setCookie = (await createSessionCookie(env, token))!;
  const reset = await getHub(env).resetPasskeys({
    ...configured,
    setupCodeHash: env.BOOTSTRAP_CODE_HASH?.trim().toLowerCase() || null,
    label: body.label,
    tokenHash: await hashDeviceToken(token),
  });
  if (!reset) {
    return jsonError(401, "invalid_reset_code");
  }
  await Promise.all(reset.signedOut.map((id) => closeDeviceEventStreams(env, id)));
  return jsonResponse(
    { device: publicDevice(reset.device) },
    { status: 200, headers: { "set-cookie": setCookie } },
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

interface ParsedDeviceRemoval {
  passkeys?: PasskeyRemovalChoice;
  /** The passkey check for this removal; the Hub rejects it when missing. */
  response?: unknown;
}

function validId(value: unknown): value is string {
  return typeof value === "string" && value.length > 0 && value.length <= 128;
}

/**
 * The optional body of the remove-device and logout requests. Omitting the
 * passkey choice keeps the passkeys, which is how older clients behave.
 */
function parseDeviceRemoval(body: Record<string, unknown>): ParsedDeviceRemoval | null {
  const { response } = body;
  if (!("passkeys" in body)) return { response };
  if (body.passkeys === "keep") {
    return "passkeyIds" in body || "knownUse" in body ? null : { response };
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
  return { passkeys: { passkeyIds: [...passkeyIds], knownUsedBy }, response };
}

/**
 * Signs a device out. Only leaving on your own is free. Signing out another
 * device, or taking passkeys along, needs a passkey check for exactly that:
 * otherwise one stolen session could keep every other device out.
 */
async function removeDevice(
  request: Request,
  env: Env,
  actorDeviceId: string,
  deviceId: string,
  removal: ParsedDeviceRemoval,
): Promise<HubOutcome<{ device: DeviceRecord; removedPasskeys: number }>> {
  const hub = getHub(env);
  const { passkeys } = removal;
  if (deviceId === actorDeviceId && !passkeys?.passkeyIds.length) {
    const left = await hub.signOutThisDevice(deviceId, { noPasskeys: passkeys !== undefined });
    return left.ok ? { ok: true, result: { device: left.result, removedPasskeys: 0 } } : left;
  }
  const applied = await hub.applyPasskeyChange({
    deviceId: actorDeviceId,
    change: passkeys
      ? {
          kind: "remove",
          passkeyIds: [...passkeys.passkeyIds].sort(),
          targetDeviceId: deviceId,
        }
      : { kind: "sign-out", deviceIds: [deviceId] },
    response: removal.response,
    site: resolveWebAuthnConfig(request, env),
    ...(passkeys ? { removal: { knownUsedBy: passkeys.knownUsedBy } } : {}),
  });
  if (!applied.ok) return applied;
  const device = await hub.getDevice(deviceId);
  return device
    ? { ok: true, result: { device, removedPasskeys: applied.result.removed.length } }
    : { ok: false, code: "device_not_found", error: "that device is gone" };
}

function removalFailure(code: string): Response {
  if (
    code === "device_passkeys_changed" ||
    code === "last_passkey" ||
    code === "passkey_recovery_hold"
  ) {
    return jsonError(409, code);
  }
  if (
    code === "passkey_proof_required" ||
    code === "passkey_proof_invalid" ||
    code === "passkey_step_required"
  ) {
    return jsonError(403, code);
  }
  return jsonError(400, "invalid_request");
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
  const result = await removeDevice(request, env, currentDeviceId, deviceId, parsed);
  if (!result.ok) {
    if (result.code === "device_not_found") {
      return jsonError(404, "device_not_found");
    }
    return removalFailure(result.code);
  }
  await closeDeviceEventStreams(env, deviceId);
  const headers: Record<string, string> = {};
  if (deviceId === currentDeviceId) {
    headers["set-cookie"] = clearDeviceCookie();
  }
  return jsonResponse(
    {
      device: publicDevice(result.result.device),
      removedPasskeys: result.result.removedPasskeys,
    },
    { headers },
  );
}

async function handleLogout(request: Request, env: Env): Promise<Response> {
  const authenticated = await authenticateRequest(request, env);
  if (!authenticated) {
    return jsonResponse(
      { ok: true },
      { headers: { "set-cookie": clearDeviceCookie() } },
    );
  }
  const optional = await readOptionalJsonBody(request);
  if (optional.body === null) {
    return jsonError(400, "invalid_request");
  }
  const parsed = parseDeviceRemoval(optional.body);
  if (!parsed) {
    return jsonError(400, "invalid_request");
  }
  const { id } = authenticated.device;
  const result = await removeDevice(request, env, id, id, parsed);
  if (!result.ok) {
    if (result.code !== "device_not_found") {
      return removalFailure(result.code);
    }
  }
  await closeDeviceEventStreams(env, authenticated.device.id);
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

  if (path === "/api/auth/passkey-reset") {
    if (method !== "POST") {
      return methodNotAllowed("POST");
    }
    const rate = checkSignInRateLimit(request, "passkey-reset");
    if (!rate.allowed) {
      return jsonError(429, "rate_limited", {
        headers: { "retry-after": String(rate.retryAfterSeconds) },
      });
    }
    return handlePasskeyReset(request, env);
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
