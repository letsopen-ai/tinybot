import {
  generateAuthenticationOptions,
  generateRegistrationOptions,
  verifyAuthenticationResponse,
  verifyRegistrationResponse,
  type AuthenticationResponseJSON,
  type RegistrationResponseJSON,
} from "@simplewebauthn/server";
import type { Env } from "../env";
import type { DeviceRecord, PasskeyRecord } from "../hub/store";
import { knownPasskeyUse } from "../hub/passkey-usage";
import { jsonError, jsonResponse } from "../http/security";
import { base64UrlDecode, base64UrlEncode } from "./crypto";
import { checkSignInRateLimit } from "./rate-limit";
import {
  cleanDeviceLabel,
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
} from "./webauthn";

const textEncoder = new TextEncoder();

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
} {
  const usage = knownPasskeyUse(passkey, devices);
  return {
    id: passkey.id,
    name: passkey.name,
    createdAt: passkey.createdAt,
    lastUsedAt: passkey.lastUsedAt,
    deviceId: passkey.deviceId,
    usedBy: usage.usedBy,
    unknownUse: usage.unknownUse,
  };
}

async function readOptionalJsonBody(
  request: Request,
): Promise<{ present: boolean; body: Record<string, unknown> | null }> {
  const contentLength = Number(request.headers.get("content-length") ?? "0");
  if (Number.isFinite(contentLength) && contentLength > MAX_WEBAUTHN_RESPONSE_BYTES) {
    return { present: true, body: null };
  }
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
  const publicKey = base64UrlDecode(passkey.publicKey);
  if (!publicKey) {
    return jsonError(401, "invalid_passkey");
  }
  let newCounter: number;
  try {
    const verification = await verifyAuthenticationResponse({
      response: body.response as AuthenticationResponseJSON,
      expectedChallenge: challenge,
      expectedOrigin: config.origin,
      expectedRPID: config.rpID,
      credential: {
        id: passkey.credentialId,
        publicKey: publicKey as Uint8Array<ArrayBuffer>,
        counter: passkey.counter,
      },
      requireUserVerification: true,
    });
    if (!verification.verified) {
      return jsonError(401, "invalid_passkey");
    }
    newCounter = verification.authenticationInfo.newCounter;
  } catch {
    // Unknown credential, wrong origin/rpID/challenge, missing UV and a bad
    // signature all look the same to a signed-out caller.
    return jsonError(401, "invalid_passkey");
  }

  const issued = await issueDevice(env, cleanDeviceLabel(body.label), {
    id: passkey.id,
    counter: newCounter,
  });
  if (!issued) {
    return jsonError(500, "auth_not_configured");
  }
  return jsonResponse(
    { device: publicDevice(issued.device) },
    { status: 200, headers: { "set-cookie": issued.setCookie } },
  );
}

async function handleListPasskeys(env: Env): Promise<Response> {
  const hub = getHub(env);
  const [passkeys, devices] = await Promise.all([hub.listPasskeys(), hub.listDevices()]);
  return jsonResponse({
    passkeys: passkeys.map((passkey) => publicPasskey(passkey, devices)),
  });
}

async function handleRegistrationOptions(
  request: Request,
  env: Env,
  deviceId: string,
): Promise<Response> {
  const config = resolveWebAuthnConfig(request, env);
  if (!config || !env.SESSION_SIGNING_KEY) {
    return jsonError(503, "passkey_unavailable");
  }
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
): Promise<Response> {
  const config = resolveWebAuthnConfig(request, env);
  if (!config || !env.SESSION_SIGNING_KEY) {
    return jsonError(503, "passkey_unavailable");
  }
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
    const passkey = await hub.createPasskey({
      credentialId: credential.id,
      publicKey: base64UrlEncode(credential.publicKey),
      deviceId,
      name: cleanPasskeyName(body.name),
      counter: credential.counter,
      transports: (credential.transports ?? []).filter(
        (transport): transport is string => typeof transport === "string",
      ),
    });
    const devices = await hub.listDevices();
    return jsonResponse({ passkey: publicPasskey(passkey, devices) }, { status: 201 });
  } catch {
    return jsonError(400, "invalid_passkey");
  }
}

async function handleDeletePasskey(
  request: Request,
  env: Env,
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
  const result = await getHub(env).tryDeletePasskey(passkeyId, expectedUsedBy);
  if (!result.ok) {
    if (result.code === "device_passkeys_changed") {
      return jsonError(409, "device_passkeys_changed");
    }
    return jsonError(404, "passkey_not_found");
  }
  if (!result.passkey) {
    return jsonError(404, "passkey_not_found");
  }
  // Removing a passkey only stops passkey sign-in with it. Device cookies and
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
    return handleListPasskeys(env);
  }
  if (path === "/api/auth/passkeys/register/options") {
    if (method !== "POST") {
      return methodNotAllowed("POST");
    }
    return handleRegistrationOptions(request, env, deviceId);
  }
  if (path === "/api/auth/passkeys/register/verify") {
    if (method !== "POST") {
      return methodNotAllowed("POST");
    }
    return handleRegistrationVerify(request, env, deviceId);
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
    return handleDeletePasskey(request, env, passkeyId);
  }
  return null;
}
