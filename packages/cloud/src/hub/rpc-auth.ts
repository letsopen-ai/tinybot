import type { SqlDatabase } from "./schema";

/**
 * Scoped per-run Bot DO → Hub DO RPC credentials (v7 §9.3).
 *
 * Each run receives one high-entropy credential bound to:
 * - the exact bot + session + run
 * - the exact allowed machine IDs
 * - the exact allowed tool names
 * - a short expiry (TTL)
 *
 * Tokens are compact HMAC-SHA256 signed claims. The signing key is either
 * held in memory (isolated tests / ephemeral objects) or persisted in the Hub's
 * `hub_settings` SQLite table so rotation/restart keeps live runs verifiable.
 */

export const RUN_TOKEN_VERSION = 1;
export const RUN_TOKEN_SETTING_KEY = "rpc_run_token_secret";
export const DEFAULT_RUN_TOKEN_TTL_MS = 15 * 60 * 1000;

export type RunTokenErrorCode =
  | "invalid_token"
  | "invalid_signature"
  | "expired"
  | "bot_mismatch"
  | "machine_not_allowed"
  | "tool_not_allowed";

export class RunTokenError extends Error {
  readonly code: RunTokenErrorCode;

  constructor(code: RunTokenErrorCode, message: string) {
    super(message);
    this.name = "RunTokenError";
    this.code = code;
  }
}

export interface IssueRunTokenInput {
  runId: string;
  botId: string;
  sessionId: string;
  allowedMachineIds: readonly string[];
  allowedTools: readonly string[];
  ttlMs?: number;
}

export interface VerifyRunTokenRequirements {
  requiredBotId: string;
  machineId?: string;
  toolName?: string;
  now?: number;
}

export interface RunTokenClaims {
  v: typeof RUN_TOKEN_VERSION;
  jti: string;
  runId: string;
  botId: string;
  sessionId: string;
  allowedMachineIds: string[];
  allowedTools: string[];
  iat: number;
  exp: number;
}

export interface VerifiedRunToken extends RunTokenClaims {
  token: string;
}

export interface RunTokenServiceOptions {
  sql?: SqlDatabase;
  /** Optional explicit secret (base64url or arbitrary string) for tests. */
  secret?: string;
  now?: () => number;
  defaultTtlMs?: number;
}

const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder();

function base64UrlEncode(bytes: Uint8Array): string {
  let binary = "";
  for (let i = 0; i < bytes.length; i += 1) {
    binary += String.fromCharCode(bytes[i]!);
  }
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

function base64UrlDecode(input: string): Uint8Array<ArrayBuffer> {
  if (!/^[A-Za-z0-9_-]*$/.test(input)) {
    throw new Error("invalid base64url");
  }
  const normalized = input.replace(/-/g, "+").replace(/_/g, "/");
  const padded = normalized + "=".repeat((4 - (normalized.length % 4)) % 4);
  const binary = atob(padded);
  const buffer = new ArrayBuffer(binary.length);
  const out = new Uint8Array(buffer);
  for (let i = 0; i < binary.length; i += 1) {
    out[i] = binary.charCodeAt(i);
  }
  return out;
}

function randomBase64Url(byteLength: number): string {
  const bytes = new Uint8Array(byteLength);
  crypto.getRandomValues(bytes);
  return base64UrlEncode(bytes);
}

function isStringArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((item) => typeof item === "string");
}

function normalizeScope(values: readonly string[], label: string): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const value of values) {
    if (typeof value !== "string" || value.length === 0) {
      throw new RunTokenError("invalid_token", `${label} entries must be non-empty strings`);
    }
    if (!seen.has(value)) {
      seen.add(value);
      out.push(value);
    }
  }
  return out;
}

function assertNonEmptyString(value: unknown, field: string): asserts value is string {
  if (typeof value !== "string" || value.trim().length === 0) {
    throw new RunTokenError("invalid_token", `${field} must be a non-empty string`);
  }
}

export class RunTokenService {
  private readonly sql?: SqlDatabase;
  private readonly now: () => number;
  private readonly defaultTtlMs: number;
  private readonly explicitSecret?: string;
  private keyPromise?: Promise<{ secret: string; key: CryptoKey }>;

  constructor(options: RunTokenServiceOptions = {}) {
    this.sql = options.sql;
    this.now = options.now ?? (() => Date.now());
    this.defaultTtlMs = options.defaultTtlMs ?? DEFAULT_RUN_TOKEN_TTL_MS;
    this.explicitSecret = options.secret;
  }

  private async getKey(): Promise<{ secret: string; key: CryptoKey }> {
    if (!this.keyPromise) {
      this.keyPromise = this.loadKey();
    }
    return this.keyPromise;
  }

  private async loadKey(): Promise<{ secret: string; key: CryptoKey }> {
    let secret = this.explicitSecret;
    if (!secret && this.sql) {
      const rows = this.sql
        .exec<{
          value_json: string;
        }>("SELECT value_json FROM hub_settings WHERE key = ?", RUN_TOKEN_SETTING_KEY)
        .toArray();
      if (rows[0]?.value_json) {
        try {
          const parsed: unknown = JSON.parse(rows[0].value_json);
          secret = typeof parsed === "string" && parsed.length > 0 ? parsed : undefined;
        } catch {
          secret = undefined;
        }
      }
      if (!secret) {
        secret = randomBase64Url(32);
        this.sql.exec(
          `INSERT INTO hub_settings (key, value_json, updated_at) VALUES (?, ?, ?)
           ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at`,
          RUN_TOKEN_SETTING_KEY,
          JSON.stringify(secret),
          this.now(),
        );
      }
    }
    if (!secret) {
      secret = randomBase64Url(32);
    }
    const key = await crypto.subtle.importKey(
      "raw",
      textEncoder.encode(secret),
      { name: "HMAC", hash: "SHA-256" },
      false,
      ["sign", "verify"],
    );
    return { secret, key };
  }

  async issueRunToken(input: IssueRunTokenInput): Promise<string> {
    assertNonEmptyString(input.runId, "runId");
    assertNonEmptyString(input.botId, "botId");
    assertNonEmptyString(input.sessionId, "sessionId");
    const ttlMs = input.ttlMs ?? this.defaultTtlMs;
    if (!Number.isFinite(ttlMs) || ttlMs <= 0) {
      throw new RunTokenError("invalid_token", "ttlMs must be a positive finite number");
    }
    const allowedMachineIds = normalizeScope(input.allowedMachineIds, "allowedMachineIds");
    const allowedTools = normalizeScope(input.allowedTools, "allowedTools");
    const issuedAt = this.now();
    const claims: RunTokenClaims = {
      v: RUN_TOKEN_VERSION,
      jti: randomBase64Url(16),
      runId: input.runId,
      botId: input.botId,
      sessionId: input.sessionId,
      allowedMachineIds,
      allowedTools,
      iat: issuedAt,
      exp: issuedAt + Math.floor(ttlMs),
    };
    const payloadPart = base64UrlEncode(textEncoder.encode(JSON.stringify(claims)));
    const { key } = await this.getKey();
    const signature = await crypto.subtle.sign("HMAC", key, textEncoder.encode(payloadPart));
    const signaturePart = base64UrlEncode(new Uint8Array(signature));
    return `v${RUN_TOKEN_VERSION}.${payloadPart}.${signaturePart}`;
  }

  async verifyRunToken(
    token: string,
    requirements: VerifyRunTokenRequirements,
  ): Promise<VerifiedRunToken> {
    assertNonEmptyString(requirements.requiredBotId, "requiredBotId");
    if (typeof token !== "string") {
      throw new RunTokenError("invalid_token", "token must be a string");
    }
    const parts = token.split(".");
    if (parts.length !== 3 || parts[0] !== `v${RUN_TOKEN_VERSION}`) {
      throw new RunTokenError("invalid_token", "malformed token");
    }
    const payloadPart = parts[1]!;
    const signaturePart = parts[2]!;
    if (!payloadPart || !signaturePart) {
      throw new RunTokenError("invalid_token", "malformed token");
    }

    let signatureBytes: Uint8Array<ArrayBuffer>;
    try {
      signatureBytes = base64UrlDecode(signaturePart);
    } catch {
      throw new RunTokenError("invalid_token", "malformed signature encoding");
    }
    if (signatureBytes.byteLength !== 32) {
      throw new RunTokenError("invalid_signature", "signature length mismatch");
    }

    const { key } = await this.getKey();
    const valid = await crypto.subtle.verify(
      "HMAC",
      key,
      signatureBytes,
      textEncoder.encode(payloadPart),
    );
    if (!valid) {
      throw new RunTokenError("invalid_signature", "token signature is invalid");
    }

    let decoded: unknown;
    try {
      const bytes = base64UrlDecode(payloadPart);
      decoded = JSON.parse(textDecoder.decode(bytes));
    } catch {
      throw new RunTokenError("invalid_token", "malformed token payload");
    }
    if (!decoded || typeof decoded !== "object") {
      throw new RunTokenError("invalid_token", "malformed token claims");
    }
    const raw = decoded as Record<string, unknown>;
    if (
      raw.v !== RUN_TOKEN_VERSION ||
      typeof raw.jti !== "string" ||
      typeof raw.runId !== "string" ||
      typeof raw.botId !== "string" ||
      typeof raw.sessionId !== "string" ||
      !isStringArray(raw.allowedMachineIds) ||
      !isStringArray(raw.allowedTools) ||
      typeof raw.iat !== "number" ||
      typeof raw.exp !== "number" ||
      !Number.isFinite(raw.iat) ||
      !Number.isFinite(raw.exp)
    ) {
      throw new RunTokenError("invalid_token", "invalid token claims");
    }
    const claims: RunTokenClaims = {
      v: RUN_TOKEN_VERSION,
      jti: raw.jti,
      runId: raw.runId,
      botId: raw.botId,
      sessionId: raw.sessionId,
      allowedMachineIds: raw.allowedMachineIds,
      allowedTools: raw.allowedTools,
      iat: raw.iat,
      exp: raw.exp,
    };

    const now = requirements.now ?? this.now();
    if (claims.exp <= now) {
      throw new RunTokenError("expired", "run token has expired");
    }
    if (claims.botId !== requirements.requiredBotId) {
      throw new RunTokenError("bot_mismatch", "run token is bound to a different bot");
    }
    if (
      requirements.machineId !== undefined &&
      !claims.allowedMachineIds.includes(requirements.machineId)
    ) {
      throw new RunTokenError("machine_not_allowed", "machine is outside this run's scope");
    }
    if (
      requirements.toolName !== undefined &&
      !claims.allowedTools.includes(requirements.toolName)
    ) {
      throw new RunTokenError("tool_not_allowed", "tool is outside this run's scope");
    }

    return { ...claims, token };
  }
}

/**
 * Convenience helpers for callers that already hold a service instance.
 */
export function issueRunToken(
  service: RunTokenService,
  input: IssueRunTokenInput,
): Promise<string> {
  return service.issueRunToken(input);
}

export function verifyRunToken(
  service: RunTokenService,
  token: string,
  requirements: VerifyRunTokenRequirements,
): Promise<VerifiedRunToken> {
  return service.verifyRunToken(token, requirements);
}
