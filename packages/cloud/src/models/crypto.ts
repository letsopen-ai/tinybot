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

/** AES-256-GCM with a key derived from CONNECTOR_MASTER_KEY. */
export async function encryptSecret(plaintext: string, masterSecret: string): Promise<string> {
  if (!masterSecret) {
    throw new Error("CONNECTOR_MASTER_KEY is required to store connector tokens");
  }
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const key = await masterKey(masterSecret);
  const ciphertext = await crypto.subtle.encrypt(
    { name: "AES-GCM", iv },
    key,
    encoder.encode(plaintext),
  );
  return `v1.${base64Url(iv)}.${base64Url(new Uint8Array(ciphertext))}`;
}

export async function decryptSecret(encoded: string, masterSecret: string): Promise<string> {
  if (!masterSecret) {
    throw new Error("CONNECTOR_MASTER_KEY is required to read connector tokens");
  }
  const [version, ivPart, dataPart] = encoded.split(".");
  if (version !== "v1" || !ivPart || !dataPart) {
    throw new Error("unsupported encrypted secret format");
  }
  const key = await masterKey(masterSecret);
  const plaintext = await crypto.subtle.decrypt(
    { name: "AES-GCM", iv: fromBase64Url(ivPart) },
    key,
    fromBase64Url(dataPart),
  );
  return decoder.decode(plaintext);
}
