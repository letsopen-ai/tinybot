import type { Env } from "../env";
import { LOCAL_HOST_PATTERN, normalizeHost } from "../http/security";
import { base64UrlDecode } from "./crypto";

/** A WebAuthn challenge is valid for at most five minutes. */
export const WEBAUTHN_CHALLENGE_TTL_MS = 5 * 60 * 1000;
/**
 * Ask the authenticator to finish within a minute. A shorter prompt timeout
 * matters on Android Chrome, where an unavailable passkey prompt can otherwise
 * leave the browser waiting far longer than the user expects.
 */
export const WEBAUTHN_TIMEOUT_MS = 60 * 1000;
export const MAX_WEBAUTHN_RESPONSE_BYTES = 64 * 1024;
export const MAX_PASSKEY_NAME_LENGTH = 64;

// Stored as the WebAuthn user handle on existing passkeys. It is intentionally
// kept from the pre-rebrand build so signing in with an existing passkey keeps
// working; only the display names follow the tinybots brand.
export const PASSKEY_USER_ID = "tinybot-owner";
export const PASSKEY_USER_NAME = "tinybots owner";
export const PASSKEY_RP_NAME = "tinybots";

export interface WebAuthnConfig {
  rpID: string;
  origin: string;
}

function hostnameFromHost(host: string): string {
  return host.replace(/^\[/, "").replace(/\](:\d+)?$/, "").replace(/:\d+$/, "");
}

/**
 * rpID and expected origin come from PUBLIC_HOST in production. Only when
 * PUBLIC_HOST is unset does local development derive them from the request,
 * and then only for a loopback host that checkHostAndOrigin already accepted.
 * Request headers never choose the production relying party.
 */
export function resolveWebAuthnConfig(
  request: Request,
  env: Env,
): WebAuthnConfig | null {
  const configuredHost = normalizeHost(env.PUBLIC_HOST);
  if (configuredHost) {
    let parsed: URL;
    try {
      parsed = new URL(`https://${configuredHost}`);
    } catch {
      return null;
    }
    const rpID = hostnameFromHost(parsed.host);
    if (!rpID) return null;
    return { rpID, origin: `https://${parsed.host}` };
  }

  const url = new URL(request.url);
  const host = normalizeHost(request.headers.get("host") ?? url.host);
  if (!LOCAL_HOST_PATTERN.test(host)) {
    return null;
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    return null;
  }
  const rpID = hostnameFromHost(host);
  if (!rpID) return null;
  return { rpID, origin: `${url.protocol}//${host}` };
}

export function cleanPasskeyName(value: unknown): string {
  if (typeof value !== "string") {
    return "Passkey";
  }
  const cleaned = value
    .replace(/[\u0000-\u001f\u007f]/g, " ")
    .trim()
    .slice(0, MAX_PASSKEY_NAME_LENGTH);
  return cleaned || "Passkey";
}

/**
 * Reads only the challenge field so the matching server-side row can be
 * found. The library verifies the whole client data, origin and signature.
 */
export function challengeFromCredentialResponse(response: unknown): string | null {
  if (!response || typeof response !== "object" || Array.isArray(response)) {
    return null;
  }
  const inner = (response as { response?: unknown }).response;
  if (!inner || typeof inner !== "object" || Array.isArray(inner)) {
    return null;
  }
  const clientDataJSON = (inner as { clientDataJSON?: unknown }).clientDataJSON;
  if (typeof clientDataJSON !== "string" || clientDataJSON.length > MAX_WEBAUTHN_RESPONSE_BYTES) {
    return null;
  }
  const bytes = base64UrlDecode(clientDataJSON);
  if (!bytes || bytes.byteLength > MAX_WEBAUTHN_RESPONSE_BYTES) {
    return null;
  }
  try {
    const parsed = JSON.parse(new TextDecoder().decode(bytes)) as { challenge?: unknown };
    if (typeof parsed.challenge !== "string" || parsed.challenge.length > 256) {
      return null;
    }
    return parsed.challenge;
  } catch {
    return null;
  }
}

export function credentialIdFromResponse(response: unknown): string | null {
  if (!response || typeof response !== "object" || Array.isArray(response)) {
    return null;
  }
  const record = response as { id?: unknown; rawId?: unknown };
  if (typeof record.id !== "string" || record.id.length > 512) {
    return null;
  }
  if (typeof record.rawId === "string" && record.rawId !== record.id) {
    return null;
  }
  return record.id;
}
