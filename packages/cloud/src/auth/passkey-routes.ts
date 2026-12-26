import {
  generateAuthenticationOptions,
  generateRegistrationOptions,
  verifyRegistrationResponse,
  type RegistrationResponseJSON,
} from "@simplewebauthn/server";
import type { ApiApprovalDelegation, ApiApprovalDevice } from "@tinybots/protocol";
import type { Env } from "../env";
import {
  PASSKEY_RECOVERY_HOLD_MS,
  type DeviceRecord,
  type PasskeyRecord,
} from "../hub/store";
import { knownPasskeyUse } from "../hub/passkey-usage";
import { readOptionalJsonBody } from "../http/optional-json";
import { jsonError, jsonResponse } from "../http/security";
import { parsePasskeyChange } from "../approvals/proofs";
import { isCrossOrigin, verifyOwnerAssertion } from "./assertion";
import { base64UrlEncode } from "./crypto";
import { checkSignInRateLimit } from "./rate-limit";
import {
  cleanDeviceLabel,
  clearDeviceCookie,
  closeDeviceEventStreams,
  getHub,
  issueDevice,
  publicDevice,
} from "./session";
import {
  MAX_WEBAUTHN_RESPONSE_BYTES,
  PASSKEY_RP_NAME,
  PASSKEY_USER_ID,
  PASSKEY_USER_NAME,
  WEBAUTHN_CHALLENGE_TTL_MS,
  WEBAUTHN_TIMEOUT_MS,
  challengeFromCredentialResponse,
  cleanPasskeyName,
  credentialIdFromResponse,
  resolveWebAuthnConfig,
  type WebAuthnConfig,
} from "./webauthn";

const textEncoder = new TextEncoder();

type CeremonyArgs = [request: Request, env: Env, deviceId: string, site: WebAuthnConfig];

function methodNotAllowed(allow: string): Response {
  return jsonError(405, "method_not_allowed", { headers: { allow } });
}

function rateLimited(retryAfterSeconds: number): Response {
  return jsonError(429, "rate_limited", {
    headers: { "retry-after": String(retryAfterSeconds) },
  });
}

async function readJsonBody(request: Request): Promise<Record<string, unknown> | null> {
  const contentLength = Number(request.headers.get("content-length") ?? "0");
  if (Number.isFinite(contentLength) && contentLength > MAX_WEBAUTHN_RESPONSE_BYTES) {
    return null;
  }
  let raw: unknown;
  try {
    raw = await request.json();
  } catch {
    return null;
  }
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return null;
  }
  return raw as Record<string, unknown>;
}

function publicPasskey(
  passkey: PasskeyRecord,
  devices: readonly DeviceRecord[],
): {
  id: string;
  name: string;
  createdAt: number;
  lastUsedAt: number | null;
  deviceId: string;
  usedBy: Array<{ deviceId: string; label: string }>;
  unknownUse: boolean;
  /** Until then it cannot remove passkeys from before its setup link. */
  holdUntil: number | null;
} {
  const usage = knownPasskeyUse(passkey, devices);
  const holdUntil =
    passkey.recoveryHoldFrom === null
      ? null
      : passkey.recoveryHoldFrom + PASSKEY_RECOVERY_HOLD_MS;
  return {
    id: passkey.id,
    name: passkey.name,
    createdAt: passkey.createdAt,
    lastUsedAt: passkey.lastUsedAt,
    deviceId: passkey.deviceId,
    usedBy: usage.usedBy,
    unknownUse: usage.unknownUse,
    holdUntil: holdUntil !== null && holdUntil > Date.now() ? holdUntil : null,
  };
}

function parseExpectedUsedBy(
  body: Record<string, unknown>,
): string[] | null | undefined {
  if (!("knownUsedBy" in body)) return undefined;
  const value = body.knownUsedBy;
  if (!Array.isArray(value) || value.length > 50) return null;
  const ids = value.filter((id): id is string => typeof id === "string");
  if (ids.length !== value.length || ids.some((id) => !id || id.length > 128)) {
    return null;
  }
  if (new Set(ids).size !== ids.length) return null;
  return ids;
}

/** Never returns credential IDs, public keys or a count. */
async function handleAvailable(request: Request, env: Env): Promise<Response> {
  if (!env.SESSION_SIGNING_KEY || !resolveWebAuthnConfig(request, env)) {
    return jsonResponse({ available: false });
  }
  const count = await getHub(env).countPasskeys();
  return jsonResponse({ available: count > 0 });
}

async function handleSignInOptions(request: Request, env: Env): Promise<Response> {
  const rate = checkSignInRateLimit(request, "passkey-signin");
  if (!rate.allowed) {
    return rateLimited(rate.retryAfterSeconds);
  }
  if (!env.SESSION_SIGNING_KEY) {
    return jsonError(503, "passkey_unavailable");
  }
  const config = resolveWebAuthnConfig(request, env);
  if (!config) {
    return jsonError(503, "passkey_unavailable");
  }
  const hub = getHub(env);
  if ((await hub.countPasskeys()) === 0) {
    return jsonError(404, "passkey_unavailable");
  }
  const options = await generateAuthenticationOptions({
    rpID: config.rpID,
    userVerification: "required",
    timeout: WEBAUTHN_TIMEOUT_MS,
  });
  await hub.createWebAuthnChallenge({
    challenge: options.challenge,
    purpose: "signin",
    deviceId: null,
    expiresAt: Date.now() + WEBAUTHN_CHALLENGE_TTL_MS,
  });
  return jsonResponse({ options });
}

async function handleSignInVerify(request: Request, env: Env): Promise<Response> {
  const rate = checkSignInRateLimit(request, "passkey-signin");
  if (!rate.allowed) {
    return rateLimited(rate.retryAfterSeconds);
  }
  if (!env.SESSION_SIGNING_KEY) {
    return jsonError(401, "invalid_passkey");
  }
  const config = resolveWebAuthnConfig(request, env);
  if (!config) {
    return jsonError(401, "invalid_passkey");
  }
  const body = await readJsonBody(request);
  if (!body || !body.response) {
    return jsonError(400, "invalid_request");
  }
  const challenge = challengeFromCredentialResponse(body.response);
  const credentialId = credentialIdFromResponse(body.response);
  if (!challenge || !credentialId) {
    return jsonError(401, "invalid_passkey");
  }

  const hub = getHub(env);
  const consumed = await hub.consumeWebAuthnChallenge({
    challenge,
    purpose: "signin",
    deviceId: null,
  });
  if (consumed.status !== "ok") {
    return jsonError(401, "invalid_passkey");
  }

  const passkey = await hub.getPasskeyByCredentialId(credentialId);
  if (!passkey) {
    return jsonError(401, "invalid_passkey");
  }
  // Unknown credential, wrong origin/rpID/challenge, missing UV and a bad
  // signature all look the same to a signed-out caller.
  const assertion = await verifyOwnerAssertion({
    response: body.response,
    challenge,
    passkey,
    site: config,
  });
  if (!assertion) {
    return jsonError(401, "invalid_passkey");
  }

  const issued = await issueDevice(env, cleanDeviceLabel(body.label), {
    kind: "passkey",
    passkeyId: passkey.id,
    counter: assertion.newCounter,
  });
  if (!issued) {
    return jsonError(401, "invalid_passkey");
  }
  return jsonResponse(
    { device: publicDevice(issued.device) },
    { status: 200, headers: { "set-cookie": issued.setCookie } },
  );
}

async function handleListPasskeys(env: Env, deviceId: string): Promise<Response> {
  const hub = getHub(env);
  const [passkeys, devices, step, windowIds, notices, requirePasskey] = await Promise.all([
    hub.listPasskeys(),
    hub.listDevices(),
    hub.passkeyStep(deviceId),
    hub.usableDelegationIds(deviceId),
    hub.listPasskeyNotices(deviceId),
    hub.isPasskeyRequired(),
  ]);
  const device = devices.find((candidate) => candidate.id === deviceId);
  return jsonResponse({
    passkeys: passkeys.map((passkey) => publicPasskey(passkey, devices)),
    // What this device must do before the app opens, if anything.
    step,
    device: device ? { ...approvalDevice(device), windowIds } : null,
    notices,
    requirePasskey,
  });
}

function approvalDevice(device: DeviceRecord): ApiApprovalDevice {
  return {
    id: device.id,
    approvalWindowMinutes: device.approvalWindowMinutes,
    approvalWindow: device.approvalWindow,
  };
}

async function handleRequirePasskeyOptions(
  _request: Request,
  env: Env,
  deviceId: string,
  site: WebAuthnConfig,
): Promise<Response> {
  const begun = await getHub(env).beginRequirePasskeyOff({ deviceId, site });
  return begun.ok ? jsonResponse({ options: begun.result }) : hubFailure(begun.code);
}

async function handleRequirePasskey(
  request: Request,
  env: Env,
  deviceId: string,
  site: WebAuthnConfig,
): Promise<Response> {
  const body = await readJsonBody(request);
  if (!body || typeof body.enabled !== "boolean") {
    return jsonError(400, "invalid_request");
  }
  const result = await getHub(env).setRequirePasskey({
    deviceId,
    enabled: body.enabled,
    response: body.response,
    site,
  });
  return result.ok ? jsonResponse(result.result) : hubFailure(result.code);
}

/** The passkey prompt or single-use window nonce for one access-widening change. */
async function handleAccessChangeOptions(
  request: Request,
  env: Env,
  deviceId: string,
  site: WebAuthnConfig,
): Promise<Response> {
  const body = await readJsonBody(request);
  if (!body || !body.change || typeof body.change !== "object" || Array.isArray(body.change)) {
    return jsonError(400, "invalid_request");
  }
  const delegationId =
    typeof body.delegationId === "string" && body.delegationId.length > 0
      ? body.delegationId
      : undefined;
  const begun = await getHub(env).beginAccessChange({
    deviceId,
    change: body.change,
    ...(delegationId ? { delegationId } : {}),
    site,
  });
  return begun.ok
    ? jsonResponse(begun.result, { headers: { "cache-control": "no-store" } })
    : hubFailure(begun.code);
}

const CONFLICTS = new Set([
  "last_passkey",
  "no_passkey",
  "device_passkeys_changed",
  "passkey_exists",
  "passkey_removed",
  "passkey_recovery_hold",
  "passkey_undo_done",
  "passkey_undo_expired",
  "passkey_undo_same",
  "passkey_undo_changed",
  "no_other_passkey",
]);

/** Plain codes for the settings and onboarding screens. */
function hubFailure(code: string): Response {
  const status = code.endsWith("_not_found")
    ? 404
    : CONFLICTS.has(code)
      ? 409
      : code === "passkey_unavailable"
        ? 503
        : code.includes("_proof_") ||
            code === "approval_delegation_invalid" ||
            code === "passkey_step_required"
          ? 403
          : 400;
  return jsonError(status, code);
}

/** The passkey prompt for one change, bound to exactly that change. */
async function handleChangeOptions(
  request: Request,
  env: Env,
  deviceId: string,
  site: WebAuthnConfig,
): Promise<Response> {
  const change = parsePasskeyChange((await readJsonBody(request))?.change);
  // A new passkey gets its prompt from register/verify, which has its key.
  if (!change || change.kind === "add") return jsonError(400, "invalid_request");
  const begun = await getHub(env).beginPasskeyChange({ deviceId, change, site });
  return begun.ok ? jsonResponse({ options: begun.result }) : hubFailure(begun.code);
}

/** Applies a change. The Hub refuses it without a check for exactly it. */
async function handleChange(
  request: Request,
  env: Env,
  deviceId: string,
  site: WebAuthnConfig,
): Promise<Response> {
  const body = await readJsonBody(request);
  const change = parsePasskeyChange(body?.change);
  if (!body || !change) return jsonError(400, "invalid_request");
  const hub = getHub(env);
  const applied = await hub.applyPasskeyChange({
    deviceId,
    change,
    response: body.response,
    site,
  });
  if (!applied.ok) return hubFailure(applied.code);
  const { added, device, signedOut } = applied.result;
  await Promise.all(signedOut.map((id) => closeDeviceEventStreams(env, id)));
  const signedOutHere = signedOut.includes(deviceId);
  return jsonResponse(
    {
      device: approvalDevice(device),
      ...(added ? { passkey: publicPasskey(added, await hub.listDevices()) } : {}),
      ...(signedOutHere ? { signedOut: true } : {}),
    },
    signedOutHere ? { headers: { "set-cookie": clearDeviceCookie() } } : {},
  );
}

async function handleApprovalDelegation(
  request: Request,
  env: Env,
  deviceId: string,
  site: WebAuthnConfig,
  verifying: boolean,
): Promise<Response> {
  const hub = getHub(env);
  const body = await readJsonBody(request);
  if (!body) return jsonError(400, "invalid_request");
  if (!verifying) {
    const begun = await hub.beginApprovalDelegation({
      deviceId,
      publicKey: body.publicKey,
      ...(body.window !== undefined ? { window: body.window } : {}),
      ...(body.windowMinutes !== undefined ? { windowMinutes: body.windowMinutes } : {}),
      site,
    });
    return begun.ok ? jsonResponse({ options: begun.result }) : hubFailure(begun.code);
  }
  const finished = await hub.finishApprovalDelegation({ deviceId, response: body.response, site });
  if (!finished.ok) return hubFailure(finished.code);
  const delegation: ApiApprovalDelegation = {
    id: finished.result.delegation.id,
    expiresInMs: finished.result.expiresInMs,
  };
  return jsonResponse({ delegation }, { status: 201 });
}

async function handleRegistrationOptions(
  _request: Request,
  env: Env,
  deviceId: string,
  config: WebAuthnConfig,
): Promise<Response> {
  const hub = getHub(env);
  const existing = await hub.listPasskeys();
  const options = await generateRegistrationOptions({
    rpName: PASSKEY_RP_NAME,
    rpID: config.rpID,
    userName: PASSKEY_USER_NAME,
    userDisplayName: PASSKEY_USER_NAME,
    userID: textEncoder.encode(PASSKEY_USER_ID) as Uint8Array<ArrayBuffer>,
    attestationType: "none",
    excludeCredentials: existing.map((passkey) => ({
      id: passkey.credentialId,
      transports: passkey.transports,
    })),
    authenticatorSelection: {
      residentKey: "required",
      requireResidentKey: true,
      userVerification: "required",
    },
    timeout: WEBAUTHN_TIMEOUT_MS,
  });
  await hub.createWebAuthnChallenge({
    challenge: options.challenge,
    purpose: "register",
    deviceId,
    expiresAt: Date.now() + WEBAUTHN_CHALLENGE_TTL_MS,
  });
  return jsonResponse({ options });
}

async function handleRegistrationVerify(
  request: Request,
  env: Env,
  deviceId: string,
  config: WebAuthnConfig,
): Promise<Response> {
  const body = await readJsonBody(request);
  if (!body || !body.response) {
    return jsonError(400, "invalid_request");
  }
  const challenge = challengeFromCredentialResponse(body.response);
  if (!challenge) {
    return jsonError(400, "invalid_passkey");
  }
  const hub = getHub(env);
  const consumed = await hub.consumeWebAuthnChallenge({
    challenge,
    purpose: "register",
    deviceId,
  });
  if (consumed.status !== "ok") {
    return jsonError(400, "invalid_passkey");
  }
  try {
    if (isCrossOrigin(body.response)) return jsonError(400, "invalid_passkey");
    const verification = await verifyRegistrationResponse({
      response: body.response as RegistrationResponseJSON,
      expectedChallenge: challenge,
      expectedOrigin: config.origin,
      expectedRPID: config.rpID,
      requireUserPresence: true,
      requireUserVerification: true,
    });
    // Attestation was requested as "none" and is not used for trust. Some
    // authenticators still send self-attestation; let the library verify it
    // rather than rejecting an otherwise valid registration.
    if (!verification.verified || !verification.registrationInfo) {
      return jsonError(400, "invalid_passkey");
    }
    const credential = verification.registrationInfo.credential;
    const saved = await hub.addPasskey({
      deviceId,
      passkey: {
        credentialId: credential.id,
        publicKey: base64UrlEncode(credential.publicKey),
        name: cleanPasskeyName(body.name),
        counter: credential.counter,
        transports: (credential.transports ?? []).filter(
          (transport): transport is string => typeof transport === "string",
        ),
      },
      site: config,
    });
    if (!saved.ok) {
      return CONFLICTS.has(saved.code) ? hubFailure(saved.code) : jsonError(400, "invalid_passkey");
    }
    // Not saved yet: attestation cannot tell a real authenticator from a
    // software key, so an existing passkey has to vouch for this one.
    if ("confirm" in saved.result) {
      return jsonResponse({ confirm: saved.result.confirm }, { status: 202 });
    }
    const devices = await hub.listDevices();
    return jsonResponse({ passkey: publicPasskey(saved.result.added, devices) }, { status: 201 });
  } catch {
    return jsonError(400, "invalid_passkey");
  }
}

async function handleDeletePasskey(
  request: Request,
  env: Env,
  deviceId: string,
  passkeyId: string,
): Promise<Response> {
  if (!passkeyId || passkeyId.length > 128) {
    return jsonError(400, "invalid_request");
  }
  const optional = await readOptionalJsonBody(request);
  if (optional.body === null) {
    return jsonError(400, "invalid_request");
  }
  const expectedUsedBy = parseExpectedUsedBy(optional.body);
  if (expectedUsedBy === null) {
    return jsonError(400, "invalid_request");
  }
  const removed = await getHub(env).applyPasskeyChange({
    deviceId,
    change: { kind: "remove", passkeyIds: [passkeyId], targetDeviceId: null },
    response: optional.body.response,
    site: resolveWebAuthnConfig(request, env),
    ...(expectedUsedBy ? { removal: { knownUsedBy: { [passkeyId]: expectedUsedBy } } } : {}),
  });
  if (!removed.ok) return hubFailure(removed.code);
  // Removing a passkey stops sign-in and approvals with it. Device cookies and
  // their open event streams stay valid until the device itself is removed.
  return jsonResponse({ deleted: true });
}

/** Signed-out routes. Host/Origin checks already ran at the Worker entry. */
export async function handlePasskeyPublicRequest(
  request: Request,
  env: Env,
  url: URL,
): Promise<Response | null> {
  const path = url.pathname;
  const method = request.method.toUpperCase();

  if (path === "/api/auth/passkey/available") {
    if (method !== "GET") {
      return methodNotAllowed("GET");
    }
    return handleAvailable(request, env);
  }
  if (path === "/api/auth/passkey/signin/options") {
    if (method !== "POST") {
      return methodNotAllowed("POST");
    }
    return handleSignInOptions(request, env);
  }
  if (path === "/api/auth/passkey/signin/verify") {
    if (method !== "POST") {
      return methodNotAllowed("POST");
    }
    return handleSignInVerify(request, env);
  }
  return null;
}

/**
 * How a signed-in passkey route may be used.
 * - `read`: changes nothing.
 * - `begin`: only hands out a challenge.
 * - `first`: saves the very first passkey or a setup-link recovery; the Hub
 *   turns anything else into a challenge for an existing passkey.
 * - `checked`: refused unless the body carries a fresh passkey check.
 */
export type PasskeyRouteAccess = "read" | "begin" | "first" | "checked" | "setting";

interface PasskeyRoute {
  method: "GET" | "POST" | "DELETE";
  path: string;
  access: PasskeyRouteAccess;
  handle(...args: CeremonyArgs): Promise<Response>;
}

/**
 * Every signed-in passkey route. The dispatcher turns away a `checked` route
 * without an answer before its handler runs, and the Hub checks the answer.
 * passkey-guard.test.ts walks this table, so a new route is covered by default.
 */
export const PASSKEY_ROUTES: readonly PasskeyRoute[] = [
  {
    method: "POST",
    path: "/api/auth/passkeys/register/options",
    access: "begin",
    handle: handleRegistrationOptions,
  },
  {
    method: "POST",
    path: "/api/auth/passkeys/register/verify",
    access: "first",
    handle: handleRegistrationVerify,
  },
  {
    method: "POST",
    path: "/api/auth/passkey-changes/options",
    access: "begin",
    handle: handleChangeOptions,
  },
  {
    method: "POST",
    path: "/api/auth/passkey-changes",
    access: "checked",
    handle: handleChange,
  },
  {
    method: "POST",
    path: "/api/auth/approval-delegations/options",
    access: "begin",
    handle: (...args) => handleApprovalDelegation(...args, false),
  },
  {
    method: "POST",
    path: "/api/auth/approval-delegations",
    access: "checked",
    handle: (...args) => handleApprovalDelegation(...args, true),
  },
  {
    method: "POST",
    path: "/api/auth/access-changes/options",
    access: "begin",
    handle: handleAccessChangeOptions,
  },
  {
    method: "POST",
    path: "/api/auth/require-passkey/options",
    access: "begin",
    handle: handleRequirePasskeyOptions,
  },
  {
    method: "POST",
    path: "/api/auth/require-passkey",
    access: "setting",
    handle: handleRequirePasskey,
  },
];

/** Routes that require a valid signed device cookie. */
export async function handlePasskeyAuthenticatedRequest(
  request: Request,
  env: Env,
  url: URL,
  deviceId: string,
): Promise<Response | null> {
  const path = url.pathname;
  const method = request.method.toUpperCase();

  if (path === "/api/auth/passkeys") {
    if (method !== "GET") {
      return methodNotAllowed("GET");
    }
    return handleListPasskeys(env, deviceId);
  }

  const route = PASSKEY_ROUTES.find((candidate) => candidate.path === path);
  if (route) {
    if (method !== route.method) {
      return methodNotAllowed(route.method);
    }
    const site = resolveWebAuthnConfig(request, env);
    if (!site || !env.SESSION_SIGNING_KEY) {
      return jsonError(503, "passkey_unavailable");
    }
    if (route.access === "checked" && !(await carriesAnswer(request))) {
      return jsonError(403, "passkey_proof_required");
    }
    return route.handle(request, env, deviceId, site);
  }

  // Free on purpose: it hides a notice on this device and changes nothing else.
  const dismissal = /^\/api\/auth\/passkey-notices\/([\w-]{1,128})\/dismiss$/.exec(path);
  if (dismissal) {
    if (method !== "POST") {
      return methodNotAllowed("POST");
    }
    const dismissed = await getHub(env).dismissPasskeyNotice(dismissal[1]!, deviceId);
    return dismissed.ok ? jsonResponse({ dismissed: true }) : hubFailure(dismissed.code);
  }

  const match = /^\/api\/auth\/passkeys\/([^/]+)$/.exec(path);
  if (match) {
    if (method !== "DELETE") {
      return methodNotAllowed("DELETE");
    }
    let passkeyId: string;
    try {
      passkeyId = decodeURIComponent(match[1]!);
    } catch {
      return jsonError(400, "invalid_request");
    }
    return handleDeletePasskey(request, env, deviceId, passkeyId);
  }
  return null;
}

/** Reads a copy, so the handler still gets the body. */
async function carriesAnswer(request: Request): Promise<boolean> {
  const body = await readJsonBody(request.clone() as Request);
  return Boolean(body?.response && typeof body.response === "object");
}
