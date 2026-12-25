// Test-only authenticator. It builds real WebAuthn attestation and assertion
// responses signed with WebCrypto, so the Worker verifies them exactly as it
// would verify a browser's response. Nothing here is used by production code.

const encoder = new TextEncoder();

function concat(...parts: Uint8Array[]): Uint8Array {
  const length = parts.reduce((sum, part) => sum + part.byteLength, 0);
  const out = new Uint8Array(length);
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.byteLength;
  }
  return out;
}

function encodeHead(major: number, length: number): Uint8Array {
  if (length < 24) return new Uint8Array([(major << 5) | length]);
  if (length < 0x100) return new Uint8Array([(major << 5) | 24, length]);
  if (length < 0x10000) {
    return new Uint8Array([(major << 5) | 25, length >> 8, length & 0xff]);
  }
  return new Uint8Array([
    (major << 5) | 26,
    (length >>> 24) & 0xff,
    (length >>> 16) & 0xff,
    (length >>> 8) & 0xff,
    length & 0xff,
  ]);
}

/** Minimal CBOR writer for the maps and byte strings WebAuthn uses. */
export function encodeCbor(value: unknown): Uint8Array {
  if (typeof value === "number") {
    if (!Number.isInteger(value)) throw new Error("CBOR helper only writes integers");
    if (value >= 0) return concat(encodeHead(0, value));
    return concat(encodeHead(1, -1 - value));
  }
  if (typeof value === "string") {
    const data = encoder.encode(value);
    return concat(encodeHead(3, data.byteLength), data);
  }
  if (value instanceof Uint8Array) {
    return concat(encodeHead(2, value.byteLength), value);
  }
  if (Array.isArray(value)) {
    return concat(encodeHead(4, value.length), ...value.map(encodeCbor));
  }
  if (value instanceof Map) {
    const parts: Uint8Array[] = [encodeHead(5, value.size)];
    for (const [key, entry] of value) {
      parts.push(encodeCbor(key), encodeCbor(entry));
    }
    return concat(...parts);
  }
  if (value && typeof value === "object") {
    const entries = Object.entries(value as Record<string, unknown>);
    return encodeCbor(new Map(entries));
  }
  throw new Error(`Unsupported CBOR value: ${String(value)}`);
}

export function base64Url(bytesValue: Uint8Array): string {
  let binary = "";
  for (const byte of bytesValue) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

export function fromBase64Url(value: string): Uint8Array {
  const normalized = value.replace(/-/g, "+").replace(/_/g, "/");
  const padded = normalized + "=".repeat((4 - (normalized.length % 4)) % 4);
  const binary = atob(padded);
  const out = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) {
    out[index] = binary.charCodeAt(index);
  }
  return out;
}

async function sha256(data: Uint8Array): Promise<Uint8Array> {
  return new Uint8Array(await crypto.subtle.digest("SHA-256", data));
}

function derLength(length: number): Uint8Array {
  if (length < 0x80) return new Uint8Array([length]);
  if (length < 0x100) return new Uint8Array([0x81, length]);
  return new Uint8Array([0x82, length >> 8, length & 0xff]);
}

function derInteger(raw: Uint8Array): Uint8Array {
  let start = 0;
  while (start < raw.length - 1 && raw[start] === 0) start += 1;
  let value = raw.subarray(start);
  if ((value[0]! & 0x80) !== 0) {
    value = concat(new Uint8Array([0]), value);
  }
  return concat(new Uint8Array([0x02]), derLength(value.byteLength), value);
}

/** WebAuthn EC2 signatures use ASN.1 DER, not WebCrypto's raw r||s pair. */
function wrapEcdsaSignature(raw: Uint8Array): Uint8Array {
  if (raw.byteLength !== 64) {
    throw new Error(`Expected a 64-byte P-256 signature, got ${raw.byteLength}`);
  }
  const body = concat(
    derInteger(raw.subarray(0, 32)),
    derInteger(raw.subarray(32)),
  );
  return concat(new Uint8Array([0x30]), derLength(body.byteLength), body);
}

function u32(value: number): Uint8Array {
  return new Uint8Array([
    (value >>> 24) & 0xff,
    (value >>> 16) & 0xff,
    (value >>> 8) & 0xff,
    value & 0xff,
  ]);
}

export interface TestAuthenticatorOptions {
  rpID: string;
  credentialId?: Uint8Array;
}

export class TestAuthenticator {
  readonly rpID: string;
  readonly credentialId: Uint8Array;
  private readonly privateKey: CryptoKey;
  readonly publicKeyCose: Uint8Array;

  private constructor(
    rpID: string,
    credentialId: Uint8Array,
    privateKey: CryptoKey,
    publicKeyCose: Uint8Array,
  ) {
    this.rpID = rpID;
    this.credentialId = credentialId;
    this.privateKey = privateKey;
    this.publicKeyCose = publicKeyCose;
  }

  static async create(options: TestAuthenticatorOptions): Promise<TestAuthenticator> {
    const keyPair = (await crypto.subtle.generateKey(
      { name: "ECDSA", namedCurve: "P-256" },
      true,
      ["sign", "verify"],
    )) as CryptoKeyPair;
    const jwk = (await crypto.subtle.exportKey("jwk", keyPair.publicKey)) as JsonWebKey;
    const x = fromBase64Url(jwk.x!);
    const y = fromBase64Url(jwk.y!);
    // COSE_Key: kty EC2 (2), alg ES256 (-7), crv P-256 (1), x, y.
    const cose = encodeCbor(
      new Map<unknown, unknown>([
        [1, 2],
        [3, -7],
        [-1, 1],
        [-2, x],
        [-3, y],
      ]),
    );
    const credentialId = options.credentialId ?? crypto.getRandomValues(new Uint8Array(16));
    return new TestAuthenticator(options.rpID, credentialId, keyPair.privateKey, cose);
  }

  get id(): string {
    return base64Url(this.credentialId);
  }

  private async authData(options: {
    origin: string;
    rpID?: string;
    counter: number;
    uv: boolean;
    includeCredential: boolean;
  }): Promise<Uint8Array> {
    const rpIdHash = await sha256(encoder.encode(options.rpID ?? this.rpID));
    let flags = 0x01 | (options.uv ? 0x04 : 0);
    const tail: Uint8Array[] = [u32(options.counter)];
    if (options.includeCredential) {
      flags |= 0x40;
      const length = new Uint8Array([
        (this.credentialId.byteLength >> 8) & 0xff,
        this.credentialId.byteLength & 0xff,
      ]);
      tail.push(new Uint8Array(16), length, this.credentialId, this.publicKeyCose);
    }
    return concat(rpIdHash, new Uint8Array([flags]), ...tail);
  }

  async registrationResponse(options: {
    challenge: string;
    origin: string;
    rpID?: string;
    userVerified?: boolean;
    counter?: number;
    /** True as if the prompt was opened inside another site's frame. */
    crossOrigin?: boolean;
  }): Promise<Record<string, unknown>> {
    const clientDataJSON = encoder.encode(
      JSON.stringify({
        type: "webauthn.create",
        challenge: options.challenge,
        origin: options.origin,
        crossOrigin: options.crossOrigin ?? false,
      }),
    );
    const authData = await this.authData({
      origin: options.origin,
      rpID: options.rpID,
      counter: options.counter ?? 0,
      uv: options.userVerified ?? true,
      includeCredential: true,
    });
    const attestationObject = encodeCbor({
      fmt: "none",
      attStmt: new Map(),
      authData,
    });
    return {
      id: this.id,
      rawId: this.id,
      type: "public-key",
      authenticatorAttachment: "platform",
      clientExtensionResults: {},
      response: {
        clientDataJSON: base64Url(clientDataJSON),
        attestationObject: base64Url(attestationObject),
        transports: ["internal"],
      },
    };
  }

  async authenticationResponse(options: {
    challenge: string;
    origin: string;
    rpID?: string;
    userVerified?: boolean;
    counter?: number;
    credentialId?: Uint8Array;
    badSignature?: boolean;
  }): Promise<Record<string, unknown>> {
    const clientDataJSON = encoder.encode(
      JSON.stringify({
        type: "webauthn.get",
        challenge: options.challenge,
        origin: options.origin,
        crossOrigin: false,
      }),
    );
    const authData = await this.authData({
      origin: options.origin,
      rpID: options.rpID,
      counter: options.counter ?? 1,
      uv: options.userVerified ?? true,
      includeCredential: false,
    });
    const clientDataHash = await sha256(clientDataJSON);
    let signature = wrapEcdsaSignature(
      new Uint8Array(
        await crypto.subtle.sign(
          { name: "ECDSA", hash: "SHA-256" },
          this.privateKey,
          concat(authData, clientDataHash),
        ),
      ),
    );
    if (options.badSignature) {
      signature = signature.slice();
      signature[signature.length - 1] = (signature[signature.length - 1] ?? 0) ^ 0xff;
    }
    const id = options.credentialId ? base64Url(options.credentialId) : this.id;
    return {
      id,
      rawId: id,
      type: "public-key",
      authenticatorAttachment: "platform",
      clientExtensionResults: {},
      response: {
        clientDataJSON: base64Url(clientDataJSON),
        authenticatorData: base64Url(authData),
        signature: base64Url(signature),
      },
    };
  }
}
