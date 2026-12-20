/**
 * Web Push cryptography that runs on Workers Web Crypto.
 *
 * VAPID keys are ECDSA P-256 and encrypted before storage. Notification
 * payloads use the aes128gcm content coding from RFC 8188 and the
 * message-encryption scheme from RFC 8291. Keep this module free of network
 * and storage code so it can be tested with known subscription keys.
 */
import { base64UrlDecode, base64UrlEncode } from "../machines/crypto";

const encoder = new TextEncoder();

export interface VapidKeyPair {
  /** Uncompressed P-256 public key as base64url, sent to the browser. */
  publicKey: string;
  /** Private JWK; callers must encrypt it before storing. */
  privateKeyJwk: JsonWebKey;
}

export interface PushSubscriptionKeys {
  endpoint: string;
  p256dh: string;
  auth: string;
}

export async function generateVapidKeyPair(): Promise<VapidKeyPair> {
  const pair = (await crypto.subtle.generateKey(
    { name: "ECDSA", namedCurve: "P-256" },
    true,
    ["sign", "verify"],
  )) as CryptoKeyPair;
  const publicRaw = new Uint8Array(
    (await crypto.subtle.exportKey("raw", pair.publicKey)) as ArrayBuffer,
  );
  const privateKeyJwk = (await crypto.subtle.exportKey(
    "jwk",
    pair.privateKey,
  )) as JsonWebKey;
  return { publicKey: base64UrlEncode(publicRaw), privateKeyJwk };
}

/** True for keys that can be used with PushManager.subscribe. */
export function isValidVapidPublicKey(value: string): boolean {
  const bytes = base64UrlDecode(value);
  return bytes !== null && bytes.byteLength === 65 && bytes[0] === 4;
}

export async function signVapidJwt(
  privateKeyJwk: JsonWebKey,
  audience: string,
  subject: string,
  nowMs: number,
): Promise<string> {
  const header = base64UrlEncode(encoder.encode(JSON.stringify({ typ: "JWT", alg: "ES256" })));
  const payload = base64UrlEncode(
    encoder.encode(
      JSON.stringify({
        aud: audience,
        exp: Math.floor(nowMs / 1000) + 12 * 60 * 60,
        sub: subject,
      }),
    ),
  );
  const signingInput = `${header}.${payload}`;
  const key = await crypto.subtle.importKey(
    "jwk",
    privateKeyJwk,
    { name: "ECDSA", namedCurve: "P-256" },
    false,
    ["sign"],
  );
  const signature = await crypto.subtle.sign(
    { name: "ECDSA", hash: "SHA-256" },
    key,
    encoder.encode(signingInput),
  );
  return `${signingInput}.${base64UrlEncode(new Uint8Array(signature))}`;
}

function concatBytes(...parts: Uint8Array[]): Uint8Array<ArrayBuffer> {
  const length = parts.reduce((total, part) => total + part.byteLength, 0);
  const buffer = new ArrayBuffer(length);
  const out = new Uint8Array(buffer);
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.byteLength;
  }
  return out;
}

async function hkdf(
  ikm: Uint8Array<ArrayBuffer>,
  salt: Uint8Array<ArrayBuffer>,
  info: Uint8Array<ArrayBuffer>,
  length: number,
): Promise<Uint8Array<ArrayBuffer>> {
  const key = await crypto.subtle.importKey("raw", ikm, "HKDF", false, ["deriveBits"]);
  const bits = await crypto.subtle.deriveBits(
    { name: "HKDF", hash: "SHA-256", salt, info },
    key,
    length * 8,
  );
  return new Uint8Array(bits);
}

function decodeKey(value: string, expectedLength: number): Uint8Array<ArrayBuffer> | null {
  const bytes = base64UrlDecode(value);
  if (!bytes || bytes.byteLength !== expectedLength) return null;
  return bytes;
}

/**
 * Parses the two subscription keys. p256dh is the browser's uncompressed
 * P-256 public key and auth is the 16-byte shared secret from RFC 8291.
 */
export function decodeSubscriptionKeys(keys: {
  p256dh: string;
  auth: string;
}): { p256dh: Uint8Array<ArrayBuffer>; auth: Uint8Array<ArrayBuffer> } | null {
  const p256dh = decodeKey(keys.p256dh, 65);
  const auth = decodeKey(keys.auth, 16);
  if (!p256dh || p256dh[0] !== 4 || !auth) return null;
  return { p256dh, auth };
}

const RECORD_SIZE = 4096;

/**
 * Encrypts one notification payload for one subscription: RFC 8188
 * aes128gcm plus the RFC 8291 HKDF context that binds both public keys.
 */
export async function encryptPushPayload(
  payload: string | Uint8Array,
  subscription: PushSubscriptionKeys,
): Promise<Uint8Array<ArrayBuffer>> {
  const keys = decodeSubscriptionKeys(subscription);
  if (!keys) {
    throw new Error("invalid push subscription keys");
  }
  const plaintext = typeof payload === "string" ? encoder.encode(payload) : payload;
  // The final record carries a 0x02 delimiter; there is no extra padding.
  if (plaintext.byteLength + 1 > RECORD_SIZE) {
    throw new Error("push payload is too large");
  }

  const ephemeral = (await crypto.subtle.generateKey(
    { name: "ECDH", namedCurve: "P-256" },
    true,
    ["deriveBits"],
  )) as CryptoKeyPair;
  const ephemeralPublic = new Uint8Array(
    (await crypto.subtle.exportKey("raw", ephemeral.publicKey)) as ArrayBuffer,
  );
  const recipientPublic = await crypto.subtle.importKey(
    "raw",
    keys.p256dh,
    { name: "ECDH", namedCurve: "P-256" },
    false,
    [],
  );
  const deriveAlgorithm = {
    name: "ECDH",
    public: recipientPublic,
  } as unknown as SubtleCryptoDeriveKeyAlgorithm;
  const sharedSecret = new Uint8Array(
    await crypto.subtle.deriveBits(deriveAlgorithm, ephemeral.privateKey, 256),
  );

  const salt = crypto.getRandomValues(new Uint8Array(16));
  const authInfo = concatBytes(
    encoder.encode("WebPush: info\0"),
    keys.p256dh,
    ephemeralPublic,
  );
  const ikm = await hkdf(sharedSecret, keys.auth, authInfo, 32);
  const contentKey = await hkdf(
    ikm,
    salt,
    encoder.encode("Content-Encoding: aes128gcm\0"),
    16,
  );
  const nonce = await hkdf(
    ikm,
    salt,
    encoder.encode("Content-Encoding: nonce\0"),
    12,
  );

  const aesKey = await crypto.subtle.importKey("raw", contentKey, "AES-GCM", false, [
    "encrypt",
  ]);
  const record = concatBytes(plaintext, new Uint8Array([2]));
  const ciphertext = new Uint8Array(
    await crypto.subtle.encrypt({ name: "AES-GCM", iv: nonce }, aesKey, record),
  );

  const header = new Uint8Array(16 + 4 + 1 + ephemeralPublic.byteLength);
  header.set(salt, 0);
  new DataView(header.buffer).setUint32(16, RECORD_SIZE, false);
  header[20] = ephemeralPublic.byteLength;
  header.set(ephemeralPublic, 21);

  return concatBytes(header, ciphertext);
}
