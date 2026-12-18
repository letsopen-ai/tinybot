const textEncoder = new TextEncoder();

export function base64UrlEncode(bytes: Uint8Array): string {
  let binary = "";
  for (let i = 0; i < bytes.length; i += 1) {
    binary += String.fromCharCode(bytes[i]!);
  }
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

export function base64UrlDecode(input: string): Uint8Array<ArrayBuffer> | null {
  if (!/^[A-Za-z0-9_-]*$/.test(input)) {
    return null;
  }
  const normalized = input.replace(/-/g, "+").replace(/_/g, "/");
  const padded = normalized + "=".repeat((4 - (normalized.length % 4)) % 4);
  try {
    const binary = atob(padded);
    const buffer = new ArrayBuffer(binary.length);
    const out = new Uint8Array(buffer);
    for (let i = 0; i < binary.length; i += 1) {
      out[i] = binary.charCodeAt(i);
    }
    return out;
  } catch {
    return null;
  }
}

export function generateChallengeNonce(): string {
  const bytes = new Uint8Array(32);
  crypto.getRandomValues(bytes);
  return base64UrlEncode(bytes);
}

export async function sha256Hex(input: string | Uint8Array): Promise<string> {
  const data = typeof input === "string" ? textEncoder.encode(input) : input;
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", data));
  let hex = "";
  for (const byte of digest) {
    hex += byte.toString(16).padStart(2, "0");
  }
  return hex;
}

export function isValidEd25519Pubkey(pubkeyB64Url: string): boolean {
  const bytes = base64UrlDecode(pubkeyB64Url);
  return bytes !== null && bytes.byteLength === 32;
}

/**
 * Canonical challenge payload per design v7 §6.2:
 *   sig(nonce || machine_id || hub_id)
 * Raw UTF-8 concatenation; nonces are fixed-length base64url strings.
 */
export function buildChallengePayload(nonce: string, machineId: string, hubId: string): Uint8Array<ArrayBuffer> {
  return textEncoder.encode(`${nonce}${machineId}${hubId}`);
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
    if (!pubkeyBytes || pubkeyBytes.byteLength !== 32) {
      return false;
    }
    const sigBytes = base64UrlDecode(sigB64Url);
    if (!sigBytes || sigBytes.byteLength !== 64) {
      return false;
    }
    const key = await crypto.subtle.importKey("raw", pubkeyBytes, { name: "Ed25519" }, false, [
      "verify",
    ]);
    const payload = buildChallengePayload(nonce, machineId, hubId);
    return await crypto.subtle.verify("Ed25519", key, sigBytes, payload);
  } catch {
    return false;
  }
}

export function generatePairingCode(): string {
  const range = 1_000_000;
  const max = 0x1_0000_0000 - (0x1_0000_0000 % range);
  const bytes = new Uint8Array(4);
  const view = new DataView(bytes.buffer);
  for (let attempt = 0; attempt < 100; attempt += 1) {
    crypto.getRandomValues(bytes);
    const value = view.getUint32(0, false);
    if (value < max) {
      return String(value % range).padStart(6, "0");
    }
  }
  crypto.getRandomValues(bytes);
  return String(view.getUint32(0, false) % range).padStart(6, "0");
}

export function normalizePairingCode(input: string): string {
  return input.trim().replace(/[\s-]/g, "").toUpperCase();
}
