import type { ApiChatGptDeviceLogin, ApiConnection } from "@tinybots/protocol";
import type { Env } from "../env";
import type { ChatGptDeviceLoginRecord, HubStore } from "../hub/store";
import {
  CHATGPT_DEFAULT_MODEL,
  describeConnection,
  encryptChatGptSecret,
  normalizeConnectionLabel,
  parseConnectionConfig,
  type ChatGptSecret,
} from "./connections";
import {
  CHATGPT_DEVICE_CALLBACK_URL,
  CHATGPT_DEVICE_TOKEN_URL,
  CHATGPT_DEVICE_USERCODE_URL,
  CHATGPT_DEVICE_VERIFICATION_URI,
  CHATGPT_OAUTH_CLIENT_ID,
  CHATGPT_OAUTH_TOKEN_URL,
  chatGptAuthHeaders,
} from "./chatgpt-client";

export {
  CHATGPT_AUTH_BASE_URL,
  CHATGPT_CLIENT_METADATA_URL,
  CHATGPT_DEVICE_CALLBACK_URL,
  CHATGPT_DEVICE_TOKEN_URL,
  CHATGPT_DEVICE_USERCODE_URL,
  CHATGPT_DEVICE_VERIFICATION_URI,
  CHATGPT_OAUTH_CLIENT_ID,
  CHATGPT_OAUTH_TOKEN_URL,
} from "./chatgpt-client";

const DEFAULT_INTERVAL_MS = 5_000;
const MIN_INTERVAL_MS = 1_000;
const MAX_INTERVAL_MS = 60_000;
const SLOW_DOWN_STEP_MS = 5_000;
const DEFAULT_EXPIRY_MS = 15 * 60 * 1000;
const DEFAULT_TOKEN_LIFETIME_MS = 60 * 60 * 1000;
const AUTH_REQUEST_TIMEOUT_MS = 10_000;
const CHATGPT_CONNECTION_ID = "chatgpt_legacy";

let testFetch: typeof fetch | undefined;

/** Test-only hook so device-code polling can be mocked inside workerd. */
export function setChatGptDeviceFetchForTests(fetchImpl?: typeof fetch): void {
  testFetch = fetchImpl;
}

function activeFetch(): typeof fetch {
  return testFetch ?? fetch;
}

function beginAuthTimeout(timeoutMs = AUTH_REQUEST_TIMEOUT_MS): {
  signal: AbortSignal;
  clear: () => void;
} {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  return { signal: controller.signal, clear: () => clearTimeout(timer) };
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function nonEmptyString(value: unknown): string | undefined {
  return typeof value === "string" && value.trim().length > 0 ? value.trim() : undefined;
}

function parseJsonRecord(text: string): Record<string, unknown> | null {
  try {
    return asRecord(JSON.parse(text));
  } catch {
    return null;
  }
}

async function readJsonRecord(response: Response): Promise<Record<string, unknown> | null> {
  try {
    return parseJsonRecord(await response.text());
  } catch {
    return null;
  }
}

function parsePositiveNumber(value: unknown): number | undefined {
  if (typeof value === "number" && Number.isFinite(value) && value > 0) return value;
  if (typeof value === "string" && value.trim().length > 0) {
    const parsed = Number(value.trim());
    if (Number.isFinite(parsed) && parsed > 0) return parsed;
  }
  return undefined;
}

function intervalMsFrom(value: unknown): number {
  const seconds = parsePositiveNumber(value);
  if (seconds === undefined) return DEFAULT_INTERVAL_MS;
  return Math.min(MAX_INTERVAL_MS, Math.max(MIN_INTERVAL_MS, Math.round(seconds * 1000)));
}

function hasExpiryValue(value: unknown): boolean {
  return value !== null && value !== undefined && (typeof value !== "string" || value.trim().length > 0);
}

function expiryFrom(value: unknown, now: number): number {
  if (typeof value === "string" && value.trim().length > 0) {
    const parsed = Date.parse(value);
    if (Number.isFinite(parsed)) return parsed;
  }
  const requested = parsePositiveNumber(value);
  if (requested !== undefined) {
    if (requested > 1_000_000_000_000) return Math.round(requested);
    // Epoch seconds (for example 1766380000) are absolute timestamps; small
    // numbers are relative lifetimes in seconds.
    if (requested >= 1_000_000_000) return Math.round(requested * 1000);
    return now + Math.round(requested * 1000);
  }
  return now + DEFAULT_EXPIRY_MS;
}

function safeVerificationUri(body: Record<string, unknown>): string {
  const raw =
    nonEmptyString(body.verification_uri) ??
    nonEmptyString(body.verification_url) ??
    nonEmptyString(body.verificationUri) ??
    nonEmptyString(body.verificationUrl);
  if (!raw) return CHATGPT_DEVICE_VERIFICATION_URI;
  try {
    const url = new URL(raw);
    if (url.protocol === "https:") return url.toString();
  } catch {
    // Fall through to the documented Codex device verification URL.
  }
  return CHATGPT_DEVICE_VERIFICATION_URI;
}

function decodeJwtPayload(token: unknown): Record<string, unknown> | null {
  if (typeof token !== "string") return null;
  const parts = token.split(".");
  if (parts.length !== 3 || !parts[1]) return null;
  try {
    const base64 = parts[1].replace(/-/g, "+").replace(/_/g, "/");
    const padded = base64 + "=".repeat((4 - (base64.length % 4)) % 4);
    const binary = atob(padded);
    const bytes = Uint8Array.from(binary, (char) => char.charCodeAt(0));
    return parseJsonRecord(new TextDecoder().decode(bytes));
  } catch {
    return null;
  }
}

function claimFrom(value: Record<string, unknown> | null, key: string): string | undefined {
  if (!value) return undefined;
  return nonEmptyString(value[key]);
}

function accountIdFromToken(token: unknown): string | undefined {
  const payload = decodeJwtPayload(token);
  if (!payload) return undefined;
  const auth = asRecord(payload["https://api.openai.com/auth"]);
  return (
    claimFrom(auth, "chatgpt_account_id") ??
    claimFrom(payload, "chatgpt_account_id") ??
    claimFrom(payload, "account_id") ??
    claimFrom(auth, "account_id")
  );
}

function tokenExpiryFromToken(token: unknown): number | undefined {
  const payload = decodeJwtPayload(token);
  const exp = parsePositiveNumber(payload?.exp);
  return exp === undefined ? undefined : Math.round(exp * 1000);
}

function safeProviderErrorCode(text: string): string {
  const parsed = parseJsonRecord(text);
  if (parsed) {
    const nested = asRecord(parsed.error);
    if (nested) {
      const code = nonEmptyString(nested.code);
      const type = nonEmptyString(nested.type);
      if (code || type) return `${code ?? ""} ${type ?? ""}`.toLowerCase();
    }
    const error = nonEmptyString(parsed.error);
    if (error) return error.toLowerCase();
    const code = nonEmptyString(parsed.code);
    if (code) return code.toLowerCase();
  }
  return text.slice(0, 200).toLowerCase();
}

function safeMessageForStartFailure(status: number): string {
  if (status === 404) {
    return "Device-code sign-in is not available for this ChatGPT app. Try again later.";
  }
  return `Could not start ChatGPT sign-in (HTTP ${status}). Try again.`;
}

function safeMessageForPollFailure(status: number): string {
  return `ChatGPT sign-in failed (HTTP ${status}). Try again.`;
}

interface TokenExchangeResult {
  accessToken: string;
  refreshToken?: string;
  accountId?: string;
  expiresAt: number;
}

export interface ChatGptDeviceServiceDeps {
  store: HubStore;
  env: Env;
  now(): number;
}

export interface ChatGptDeviceStatusResult extends ApiChatGptDeviceLogin {
  connection?: ApiConnection;
}

/**
 * Device-code sign-in for the ChatGPT connection (the same channel Codex CLI
 * uses for `codex login --device-auth`). The provider's device_auth_id and
 * user_code live in the Hub's single pending row; OAuth tokens only ever touch
 * the existing encrypted secret column. No token, device code or provider body
 * is returned to the browser or logged.
 */
export class ChatGptDeviceLoginService {
  readonly #store: HubStore;
  readonly #env: Env;
  readonly #now: () => number;

  constructor(deps: ChatGptDeviceServiceDeps) {
    this.#store = deps.store;
    this.#env = deps.env;
    this.#now = deps.now;
  }

  nextAlarmAt(): number | null {
    const row = this.#store.getChatGptDeviceLogin();
    if (!row || row.status !== "pending") return null;
    return Math.min(row.updatedAt + row.intervalMs, row.expiresAt);
  }

  #isCurrentPending(generation: number): boolean {
    const row = this.#store.getChatGptDeviceLogin();
    return Boolean(row && row.generation === generation && row.status === "pending");
  }

  #save(row: ChatGptDeviceLoginRecord): void {
    this.#store.saveChatGptDeviceLogin(row);
  }

  #updateCurrent(
    generation: number,
    patch: Partial<ChatGptDeviceLoginRecord>,
  ): ChatGptDeviceLoginRecord | null {
    const current = this.#store.getChatGptDeviceLogin();
    if (!current || current.generation !== generation || current.status !== "pending") {
      return null;
    }
    const next: ChatGptDeviceLoginRecord = { ...current, ...patch };
    this.#save(next);
    return next;
  }

  #fail(generation: number, message: string, now = this.#now()): void {
    this.#updateCurrent(generation, {
      status: "failed",
      deviceAuthId: "",
      userCode: "",
      message,
      updatedAt: now,
    });
  }

  #expire(generation: number, now = this.#now()): void {
    this.#updateCurrent(generation, {
      status: "expired",
      deviceAuthId: "",
      userCode: "",
      message: "The ChatGPT sign-in code expired. Try again.",
      updatedAt: now,
    });
  }

  async start(): Promise<ApiChatGptDeviceLogin> {
    const now = this.#now();
    const current = this.#store.getChatGptDeviceLogin();
    const generation = (current?.generation ?? 0) + 1;
    // Replacing this single row cancels any older pending login immediately.
    this.#save({
      generation,
      status: "pending",
      deviceAuthId: "",
      userCode: "",
      verificationUri: CHATGPT_DEVICE_VERIFICATION_URI,
      intervalMs: DEFAULT_INTERVAL_MS,
      expiresAt: now + DEFAULT_EXPIRY_MS,
      message: null,
      updatedAt: now,
    });

    const timeout = beginAuthTimeout();
    let response: Response;
    try {
      response = await activeFetch()(CHATGPT_DEVICE_USERCODE_URL, {
        method: "POST",
        headers: chatGptAuthHeaders("application/json"),
        body: JSON.stringify({ client_id: CHATGPT_OAUTH_CLIENT_ID }),
        redirect: "manual",
        signal: timeout.signal,
      });
    } catch {
      timeout.clear();
      if (this.#isCurrentPending(generation)) {
        this.#fail(generation, "Could not reach OpenAI to start ChatGPT sign-in. Try again.");
      }
      throw new Error("Could not reach OpenAI to start ChatGPT sign-in. Try again.");
    }

    if (!response.ok) {
      timeout.clear();
      const message = safeMessageForStartFailure(response.status);
      if (this.#isCurrentPending(generation)) this.#fail(generation, message);
      throw new Error(message);
    }

    let body: Record<string, unknown> | null;
    try {
      body = await readJsonRecord(response);
    } finally {
      timeout.clear();
    }
    if (!this.#isCurrentPending(generation)) {
      throw new Error("ChatGPT sign-in was replaced. Try again.");
    }
    const deviceAuthId = nonEmptyString(body?.device_auth_id);
    const userCode = nonEmptyString(body?.user_code) ?? nonEmptyString(body?.usercode);
    if (!deviceAuthId || !userCode) {
      const message = "OpenAI returned an incomplete device sign-in response. Try again.";
      this.#fail(generation, message);
      throw new Error(message);
    }

    const intervalMs = intervalMsFrom(body?.interval);
    const expiresAt = expiryFrom(body?.expires_at ?? body?.expires_in, now);
    const verificationUri = safeVerificationUri(body ?? {});
    this.#save({
      generation,
      status: "pending",
      deviceAuthId,
      userCode,
      verificationUri,
      intervalMs,
      expiresAt,
      message: null,
      updatedAt: now,
    });
    return {
      status: "pending",
      userCode,
      verificationUri,
      expiresAt,
      intervalSeconds: Math.max(1, Math.round(intervalMs / 1000)),
    };
  }

  status(): ChatGptDeviceStatusResult {
    const now = this.#now();
    const row = this.#store.getChatGptDeviceLogin();
    if (!row || row.status === "cancelled") return { status: "not_started" };
    if (row.status === "pending") {
      if (now >= row.expiresAt) {
        this.#expire(row.generation, now);
        return { status: "expired", message: "The ChatGPT sign-in code expired. Try again." };
      }
      if (!row.deviceAuthId || !row.userCode) {
        return {
          status: "pending",
          verificationUri: row.verificationUri,
          expiresAt: row.expiresAt,
          intervalSeconds: Math.max(1, Math.round(row.intervalMs / 1000)),
        };
      }
      return {
        status: "pending",
        userCode: row.userCode,
        verificationUri: row.verificationUri,
        expiresAt: row.expiresAt,
        intervalSeconds: Math.max(1, Math.round(row.intervalMs / 1000)),
      };
    }
    if (row.status === "connected") {
      const record = this.#store.getModelConnection(CHATGPT_CONNECTION_ID);
      if (record && record.status === "connected") {
        return { status: "connected", connection: describeConnection(record) };
      }
      return { status: "not_started" };
    }
    return {
      status: row.status,
      ...(row.message ? { message: row.message } : {}),
    };
  }

  cancel(): ChatGptDeviceStatusResult {
    const row = this.#store.getChatGptDeviceLogin();
    if (!row || row.status === "cancelled") return { status: "not_started" };
    if (row.status === "pending") {
      this.#save({
        ...row,
        generation: row.generation + 1,
        status: "cancelled",
        deviceAuthId: "",
        userCode: "",
        message: null,
        updatedAt: this.#now(),
      });
      return { status: "not_started" };
    }
    return this.status();
  }

  async alarm(): Promise<void> {
    const row = this.#store.getChatGptDeviceLogin();
    if (!row || row.status !== "pending") return;
    const now = this.#now();
    if (now >= row.expiresAt) {
      this.#expire(row.generation, now);
      return;
    }
    if (!row.deviceAuthId || !row.userCode) {
      this.#fail(
        row.generation,
        "ChatGPT sign-in could not start. Try again.",
        now,
      );
      return;
    }
    if (now < row.updatedAt + row.intervalMs) return;
    await this.#poll(row);
  }

  async #poll(row: ChatGptDeviceLoginRecord): Promise<void> {
    const generation = row.generation;
    const timeout = beginAuthTimeout();
    let response: Response;
    try {
      response = await activeFetch()(CHATGPT_DEVICE_TOKEN_URL, {
        method: "POST",
        headers: chatGptAuthHeaders("application/json"),
        body: JSON.stringify({
          device_auth_id: row.deviceAuthId,
          user_code: row.userCode,
        }),
        redirect: "manual",
        signal: timeout.signal,
      });
    } catch {
      timeout.clear();
      if (this.#isCurrentPending(generation)) {
        this.#fail(
          generation,
          "Could not reach OpenAI to finish ChatGPT sign-in. Try again.",
        );
      }
      return;
    }
    if (!this.#isCurrentPending(generation)) {
      timeout.clear();
      return;
    }
    const now = this.#now();

    if (!response.ok) {
      let text = "";
      try {
        text = await response.text();
      } catch {
        text = "";
      } finally {
        timeout.clear();
      }
      if (!this.#isCurrentPending(generation)) return;
      const code = safeProviderErrorCode(text);
      if (code.includes("slow_down") || code.includes("slow down") || code.includes("slowdown")) {
        const current = this.#store.getChatGptDeviceLogin();
        if (!current || current.generation !== generation || current.status !== "pending") return;
        this.#save({
          ...current,
          intervalMs: Math.min(MAX_INTERVAL_MS, current.intervalMs + SLOW_DOWN_STEP_MS),
          updatedAt: this.#now(),
        });
        return;
      }
      if (code.includes("pending")) {
        this.#updateCurrent(generation, { updatedAt: now });
        return;
      }
      if (code.includes("expired")) {
        this.#expire(generation, now);
        return;
      }
      if (code.includes("denied")) {
        this.#fail(generation, "ChatGPT sign-in was denied. Try again.", now);
        return;
      }
      if (
        (response.status === 403 || response.status === 404) &&
        !code.includes("invalid") &&
        !code.includes("error")
      ) {
        this.#updateCurrent(generation, { updatedAt: now });
        return;
      }
      this.#fail(generation, safeMessageForPollFailure(response.status), now);
      return;
    }

    let codeBody: Record<string, unknown> | null;
    try {
      codeBody = await readJsonRecord(response);
    } finally {
      timeout.clear();
    }
    if (!this.#isCurrentPending(generation)) return;
    const authorizationCode =
      nonEmptyString(codeBody?.authorization_code) ?? nonEmptyString(codeBody?.code);
    const codeVerifier = nonEmptyString(codeBody?.code_verifier);
    if (!authorizationCode || !codeVerifier) {
      this.#fail(
        generation,
        "OpenAI returned an incomplete sign-in response. Try again.",
        this.#now(),
      );
      return;
    }

    const exchanged = await this.#exchangeCode(generation, authorizationCode, codeVerifier);
    if (!exchanged) return;
    if (!this.#isCurrentPending(generation)) return;

    const masterKey = this.#env.CONNECTOR_MASTER_KEY;
    if (!masterKey) {
      this.#fail(generation, "CONNECTOR_MASTER_KEY is missing.", this.#now());
      return;
    }
    const secret: ChatGptSecret = {
      accessToken: exchanged.accessToken,
      ...(exchanged.refreshToken ? { refreshToken: exchanged.refreshToken } : {}),
      expiresAt: exchanged.expiresAt,
      ...(exchanged.accountId ? { accountId: exchanged.accountId } : {}),
    };
    let encrypted: string;
    try {
      encrypted = await encryptChatGptSecret(secret, masterKey);
    } catch {
      this.#fail(generation, "Could not save the ChatGPT sign-in. Try again.", this.#now());
      return;
    }
    if (!this.#isCurrentPending(generation)) return;

    const existing = this.#store.getModelConnection(CHATGPT_CONNECTION_ID);
    const config = existing ? parseConnectionConfig(existing) : {};
    const nextConfig = {
      ...config,
      modelId: config.modelId ?? CHATGPT_DEFAULT_MODEL,
      ...(exchanged.accountId ? { accountId: exchanged.accountId } : {}),
      expiresAt: exchanged.expiresAt,
    };
    this.#store.upsertModelConnection({
      id: CHATGPT_CONNECTION_ID,
      kind: "chatgpt_legacy",
      label: normalizeConnectionLabel("chatgpt_legacy", existing?.label),
      configJson: JSON.stringify(nextConfig),
      encryptedSecret: encrypted,
      status: "connected",
    });
    const latest = this.#store.getChatGptDeviceLogin();
    if (!latest || latest.generation !== generation) return;
    this.#save({
      ...latest,
      status: "connected",
      deviceAuthId: "",
      userCode: "",
      message: null,
      updatedAt: this.#now(),
    });
  }

  async #exchangeCode(
    generation: number,
    authorizationCode: string,
    codeVerifier: string,
  ): Promise<TokenExchangeResult | null> {
    const params = new URLSearchParams({
      grant_type: "authorization_code",
      client_id: CHATGPT_OAUTH_CLIENT_ID,
      code: authorizationCode,
      redirect_uri: CHATGPT_DEVICE_CALLBACK_URL,
      code_verifier: codeVerifier,
    });
    const timeout = beginAuthTimeout();
    let response: Response;
    try {
      response = await activeFetch()(CHATGPT_OAUTH_TOKEN_URL, {
        method: "POST",
        headers: chatGptAuthHeaders("application/x-www-form-urlencoded"),
        body: params.toString(),
        redirect: "manual",
        signal: timeout.signal,
      });
    } catch {
      timeout.clear();
      if (this.#isCurrentPending(generation)) {
        this.#fail(generation, "Could not finish ChatGPT sign-in. Try again.");
      }
      return null;
    }
    if (!this.#isCurrentPending(generation)) {
      timeout.clear();
      return null;
    }
    if (!response.ok) {
      timeout.clear();
      this.#fail(generation, `OpenAI rejected the ChatGPT sign-in (HTTP ${response.status}). Try again.`);
      return null;
    }
    let body: Record<string, unknown> | null;
    try {
      body = await readJsonRecord(response);
    } finally {
      timeout.clear();
    }
    if (!this.#isCurrentPending(generation)) return null;
    const accessToken = nonEmptyString(body?.access_token);
    const refreshToken = nonEmptyString(body?.refresh_token);
    if (!accessToken) {
      this.#fail(generation, "OpenAI returned an incomplete token response. Try again.");
      return null;
    }
    const now = this.#now();
    const expiresIn = parsePositiveNumber(body?.expires_in);
    const expiresAt =
      (body && hasExpiryValue(body.expires_at) ? expiryFrom(body.expires_at, now) : undefined) ??
      (expiresIn !== undefined ? now + Math.round(expiresIn * 1000) : undefined) ??
      tokenExpiryFromToken(body?.access_token) ??
      tokenExpiryFromToken(body?.id_token) ??
      now + DEFAULT_TOKEN_LIFETIME_MS;
    const accountId =
      nonEmptyString(body?.account_id) ??
      nonEmptyString(body?.chatgpt_account_id) ??
      accountIdFromToken(body?.id_token) ??
      accountIdFromToken(body?.access_token);
    return { accessToken, ...(refreshToken ? { refreshToken } : {}), accountId, expiresAt };
  }
}
