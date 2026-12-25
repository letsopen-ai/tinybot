const encoder = new TextEncoder();
const decoder = new TextDecoder();

function base64Url(bytes: Uint8Array): string {
  let binary = "";
  for (let i = 0; i < bytes.length; i += 1) {
    binary += String.fromCharCode(bytes[i]!);
  }
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

function fromBase64Url(value: string): Uint8Array<ArrayBuffer> {
  if (!/^[A-Za-z0-9_-]*$/.test(value)) {
    throw new Error("invalid base64url");
  }
  const normalized = value.replace(/-/g, "+").replace(/_/g, "/");
  const padded = normalized + "=".repeat((4 - (normalized.length % 4)) % 4);
  const binary = atob(padded);
  const buffer = new ArrayBuffer(binary.length);
  const out = new Uint8Array(buffer);
  for (let i = 0; i < binary.length; i += 1) {
    out[i] = binary.charCodeAt(i);
  }
  return out;
}

async function masterKey(secret: string): Promise<CryptoKey> {
  const digest = await crypto.subtle.digest("SHA-256", encoder.encode(secret));
  return crypto.subtle.importKey("raw", digest, { name: "AES-GCM" }, false, [
    "encrypt",
    "decrypt",
  ]);
}

/** What a stored secret belongs to. A ciphertext only opens for the same binding. */
export interface SecretBinding {
  /** Row id of the connector or model connection that uses the secret. */
  id: string;
  /** URL (or origin) the secret is sent to; only its origin is bound. */
  origin: string;
}

/** Version of the master key used for new secrets, stored beside the ciphertext. */
export const SECRET_KEY_VERSION = 1;

export function secretOrigin(url: string): string {
  try {
    return new URL(url).origin;
  } catch {
    return "";
  }
}

function associatedData(binding: SecretBinding, keyVersion: number): Uint8Array<ArrayBuffer> {
  const encoded = encoder.encode(
    JSON.stringify(["tinybots.secret", binding.id, secretOrigin(binding.origin), keyVersion]),
  );
  const out = new Uint8Array(new ArrayBuffer(encoded.length));
  out.set(encoded);
  return out;
}

/**
 * AES-256-GCM with a key derived from CONNECTOR_MASTER_KEY.
 *
 * With a binding, the row id, destination origin and key version are
 * authenticated as associated data (`v2.<keyVersion>.<iv>.<data>`), so a
 * ciphertext moved to another row or sent to another origin does not decrypt.
 * Without one the older unbound `v1.<iv>.<data>` format is written.
 */
export async function encryptSecret(
  plaintext: string,
  masterSecret: string,
  binding?: SecretBinding,
): Promise<string> {
  if (!masterSecret) {
    throw new Error("CONNECTOR_MASTER_KEY is required to store connector tokens");
  }
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const key = await masterKey(masterSecret);
  const ciphertext = await crypto.subtle.encrypt(
    {
      name: "AES-GCM",
      iv,
      ...(binding ? { additionalData: associatedData(binding, SECRET_KEY_VERSION) } : {}),
    },
    key,
    encoder.encode(plaintext),
  );
  const prefix = binding ? `v2.${SECRET_KEY_VERSION}` : "v1";
  return `${prefix}.${base64Url(iv)}.${base64Url(new Uint8Array(ciphertext))}`;
}

/** Opens both formats. Rows written before associated data existed (`v1`) still work. */
export async function decryptSecret(
  encoded: string,
  masterSecret: string,
  binding?: SecretBinding,
): Promise<string> {
  if (!masterSecret) {
    throw new Error("CONNECTOR_MASTER_KEY is required to read connector tokens");
  }
  const parts = encoded.split(".");
  const bound = parts[0] === "v2";
  const [ivPart, dataPart] = bound ? parts.slice(2) : parts.slice(1);
  if (
    (parts[0] !== "v1" && !bound) ||
    parts.length !== (bound ? 4 : 3) ||
    !ivPart ||
    !dataPart
  ) {
    throw new Error("unsupported encrypted secret format");
  }
  if (bound && !binding) {
    throw new Error("this secret is bound to its destination");
  }
  if (bound && parts[1] !== String(SECRET_KEY_VERSION)) {
    throw new Error("unsupported secret key version");
  }
  const key = await masterKey(masterSecret);
  const plaintext = await crypto.subtle.decrypt(
    {
      name: "AES-GCM",
      iv: fromBase64Url(ivPart),
      ...(bound && binding
        ? { additionalData: associatedData(binding, SECRET_KEY_VERSION) }
        : {}),
    },
    key,
    fromBase64Url(dataPart),
  );
  return decoder.decode(plaintext);
}
