const encoder = new TextEncoder();

export function base64UrlEncode(bytes: Uint8Array): string {
  let binary = "";
  for (let i = 0; i < bytes.length; i += 1) {
    binary += String.fromCharCode(bytes[i]!);
  }
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

export function base64UrlDecode(input: string): Uint8Array {
  const padded = input.replace(/-/g, "+").replace(/_/g, "/") + "=".repeat((4 - (input.length % 4)) % 4);
  const binary = atob(padded);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    out[i] = binary.charCodeAt(i);
  }
  return out;
}

/**
 * Canonical challenge signing input per design v7 §6.2:
 *   sig(nonce || machine_id || hub_id)
 *
 * Uses raw UTF-8 concatenation of nonce, machine_id, and hub_id.
 * Nonce is fixed-length (32 random bytes base64url = 43 ASCII chars).
 */
export function buildChallengePayload(nonce: string, machineId: string, hubId: string): Uint8Array {
  return encoder.encode(`${nonce}${machineId}${hubId}`);
}

export function generateChallengeNonce(): string {
  const bytes = new Uint8Array(32);
  crypto.getRandomValues(bytes);
  return base64UrlEncode(bytes);
}

export async function verifyEd25519Challenge(
  pubkeyB64Url: string,
  sigB64Url: string,
  nonce: string,
  machineId: string,
  hubId: string,
): Promise<boolean> {
  try {
    const pubkeyBytes = base64UrlDecode(pubkeyB64Url);
    if (pubkeyBytes.length !== 32) {
      return false;
    }
    const sigBytes = base64UrlDecode(sigB64Url);
    if (sigBytes.length !== 64) {
      return false;
    }
    const key = await crypto.subtle.importKey("raw", pubkeyBytes, { name: "Ed25519" }, false, ["verify"]);
    const payload = buildChallengePayload(nonce, machineId, hubId);
    return await crypto.subtle.verify("Ed25519", key, sigBytes, payload);
  } catch {
    return false;
  }
}

export async function signEd25519Challenge(
  privateKey: CryptoKey,
  nonce: string,
  machineId: string,
  hubId: string,
): Promise<string> {
  const payload = buildChallengePayload(nonce, machineId, hubId);
  const sig = await crypto.subtle.sign("Ed25519", privateKey, payload);
  return base64UrlEncode(new Uint8Array(sig));
}

export async function sha256Hex(input: string | Uint8Array): Promise<string> {
  const data = typeof input === "string" ? encoder.encode(input) : input;
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", data));
  let hex = "";
  for (const byte of digest) {
    hex += byte.toString(16).padStart(2, "0");
  }
  return hex;
}
