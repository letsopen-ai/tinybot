import type {
  ApiConnector,
  ApiConnectorBotSetting,
  ApiConnectorTool,
  ConnectorAuthKind,
  ConnectorToolPolicy,
} from "@tinybot/protocol";
import type { Env } from "../env";
import { decryptSecret, encryptSecret } from "../models/crypto";
import { HubError, type ApprovalRecord } from "../hub/store";
import {
  validateHeaderName,
  validateHeaderValue,
  validateRemoteUrl,
} from "./address";
import {
  ConnectorClientError,
  StreamableHttpMcpClient,
  type ConnectorAuth,
} from "./client";
import { connectorHostOnly } from "./address";
import { sanitizeConnectorTools, type ConnectorToolsForBot } from "./model";
import { approvalArgumentsMatch } from "./approval";
import type { ConnectorRecord, ConnectorStore } from "./store";
import {
  OAuthRequestError,
  OAuthUnsupportedError,
  SignInRequiredError,
  addStepUpScope,
  buildBeginSignIn,
  exchangeAuthorizationCode,
  discoverOAuth,
  fetchOAuthChallenge,
  parseOAuthConfig,
  refreshOAuthTokens,
  registerOAuthClient,
  revokeOAuthToken,
  serializeOAuthConfig,
  sha256Hex,
  stateCookie,
  type OAuthConfig,
  type OAuthTokens,
} from "./oauth";

export interface ConnectorCallInput {
  connectorId: string;
  botId: string;
  runId: string;
  toolName: string;
  arguments: Record<string, unknown>;
  callId: string;
  approvalId?: string | null;
  deadlineMs?: number;
}

export type ConnectorCallResult =
  | {
      ok: true;
      text: string;
      images: Array<{ data: string; mimeType: string }>;
      isError: boolean;
    }
  | { ok: false; code: string; error: string };

function connectorName(raw: string): string {
  const name = raw.trim();
  if (!name || name.length > 80) {
    throw new HubError("connector_invalid", "connector name must be 1-80 characters");
  }
  return name;
}

function normalizeAuthKind(value: unknown): ConnectorAuthKind {
  if (value === "none" || value === "token" || value === "header" || value === "oauth") {
    return value;
  }
  throw new HubError("connector_invalid", "authKind must be none, token, header, or oauth");
}

function safeErrorText(error: unknown): string {
  if (error instanceof ConnectorClientError) return error.message;
  if (error instanceof HubError) return error.message;
  if (error instanceof Error && error.message) return error.message;
  return "Connector request failed.";
}

function truncateText(text: string, max = 500): string {
  return text.length <= max ? text : `${text.slice(0, max - 1)}…`;
}

interface OAuthSecretBlob {
  accessToken?: string | null;
  refreshToken?: string | null;
  tokenType?: string;
  expiresAt?: number | null;
  scope?: string | null;
  clientSecret?: string | null;
}

function parseOAuthBlob(raw: string | null): OAuthSecretBlob | null {
  if (!raw) return null;
  try {
    const value: unknown = JSON.parse(raw);
    return value && typeof value === "object" && !Array.isArray(value)
      ? (value as OAuthSecretBlob)
      : null;
  } catch {
    return null;
  }
}

function tokenSet(blob: OAuthSecretBlob | null): OAuthTokens | null {
  if (!blob || typeof blob.accessToken !== "string" || blob.accessToken.length === 0) return null;
  return {
    accessToken: blob.accessToken,
    refreshToken: typeof blob.refreshToken === "string" ? blob.refreshToken : null,
    tokenType: typeof blob.tokenType === "string" ? blob.tokenType : "Bearer",
    expiresAt: typeof blob.expiresAt === "number" ? blob.expiresAt : null,
    scope: typeof blob.scope === "string" ? blob.scope : null,
    clientSecret: typeof blob.clientSecret === "string" ? blob.clientSecret : null,
  };
}

function configWithTokens(config: OAuthConfig, hasTokens: boolean): OAuthConfig {
  return { ...config, hasTokens };
}

export function signInAgainMessage(host: string): string {
  return `Sign in again to ${host}.`;
}

async function discoverOAuthForConnector(
  url: string,
  challenge: string | null | undefined,
  baseUrl: string,
): Promise<{ config: OAuthConfig; clientSecret: string | null }> {
  const discovery = await discoverOAuth({ connectorUrl: url, challenge });
  return registerOAuthClient(discovery, baseUrl);
}

export class ConnectorService {
  readonly #pending = new Map<string, AbortController>();
  readonly #refreshes = new Map<string, Promise<OAuthTokens>>();

  constructor(
    private readonly store: ConnectorStore,
    private readonly env: Env,
    private readonly approvals: {
      getApproval(id: string): ApprovalRecord | null;
    },
  ) {}

  #masterKey(): string {
    if (!this.env.CONNECTOR_MASTER_KEY) {
      throw new HubError(
        "connector_secret_missing",
        "CONNECTOR_MASTER_KEY is required to store connector secrets",
      );
    }
    return this.env.CONNECTOR_MASTER_KEY;
  }

  async #encrypt(kind: ConnectorAuthKind, value: string): Promise<string | null> {
    if (kind === "none") return null;
    const plaintext = JSON.stringify(kind === "token" ? { token: value } : { headerValue: value });
    return encryptSecret(plaintext, this.#masterKey());
  }

  async #oauthBlob(record: ConnectorRecord): Promise<OAuthSecretBlob | null> {
    const ciphertext = this.store.getConnectorSecret(record.id);
    if (!ciphertext) return null;
    try {
      return parseOAuthBlob(await decryptSecret(ciphertext, this.#masterKey()));
    } catch {
      return null;
    }
  }

  async #authFor(
    record: ConnectorRecord,
    options: { forceRefresh?: boolean } = {},
  ): Promise<{ auth: ConnectorAuth; config: OAuthConfig | null; tokens: OAuthTokens | null }> {
    if (record.authKind === "oauth") {
      const config = parseOAuthConfig(record.oauthJson);
      const host = connectorHostOnly(record.url);
      if (!config) {
        throw new SignInRequiredError(`Sign in to ${host}.`);
      }
      const blob = await this.#oauthBlob(record);
      const tokens = tokenSet(blob);
      if (!tokens) {
        throw new SignInRequiredError(`Sign in to ${host}.`);
      }
      const needsRefresh =
        options.forceRefresh === true ||
        (tokens.expiresAt !== null && tokens.expiresAt <= Date.now() + 60_000);
      if (!needsRefresh) {
        return { auth: { kind: "token", token: tokens.accessToken }, config, tokens };
      }
      const fresh = await this.#refreshWithLock(record, config, tokens);
      return { auth: { kind: "token", token: fresh.accessToken }, config, tokens: fresh };
    }
    if (record.authKind === "none") {
      return { auth: { kind: "none" }, config: null, tokens: null };
    }
    const ciphertext = this.store.getConnectorSecret(record.id);
    if (!ciphertext) {
      throw new HubError("connector_secret_missing", "The connector secret is missing.");
    }
    let parsed: Record<string, unknown>;
    try {
      const plaintext = await decryptSecret(ciphertext, this.#masterKey());
      const value: unknown = JSON.parse(plaintext);
      parsed =
        value && typeof value === "object" && !Array.isArray(value)
          ? (value as Record<string, unknown>)
          : {};
    } catch {
      throw new HubError("connector_secret_missing", "The connector secret could not be read.");
    }
    if (record.authKind === "token") {
      const token = parsed.token;
      if (typeof token !== "string" || token.length === 0) {
        throw new HubError("connector_secret_missing", "The connector access token is missing.");
      }
      return { auth: { kind: "token", token }, config: null, tokens: null };
    }
    const headerName = record.headerName ?? "";
    const headerValue = parsed.headerValue;
    if (!headerName || typeof headerValue !== "string" || headerValue.length === 0) {
      throw new HubError("connector_secret_missing", "The connector header value is missing.");
    }
    return {
      auth: { kind: "header", headerName, headerValue },
      config: null,
      tokens: null,
    };
  }

  /**
   * One refresh per connector at a time. Concurrent calls await the same
   * promise, so a rotated refresh token is stored once and never replayed.
   */
  #refreshWithLock(
    record: ConnectorRecord,
    config: OAuthConfig,
    stale: OAuthTokens,
  ): Promise<OAuthTokens> {
    const running = this.#refreshes.get(record.id);
    if (running) return running;
    const task = (async () => {
      // Another call may have refreshed while this one waited for the lock.
      const current = tokenSet(await this.#oauthBlob(record));
      if (
        current &&
        current.accessToken !== stale.accessToken &&
        (current.expiresAt === null || current.expiresAt > Date.now() + 60_000)
      ) {
        return current;
      }
      if (!stale.refreshToken) {
        await this.#markReauth(record, config);
        throw new SignInRequiredError(
          `Sign in again to ${connectorHostOnly(record.url)}.`,
        );
      }
      let next: OAuthTokens;
      try {
        const result = await refreshOAuthTokens({
          config,
          refreshToken: stale.refreshToken,
          clientSecret: stale.clientSecret,
        });
        next = {
          ...result,
          refreshToken: result.refreshToken ?? stale.refreshToken,
          clientSecret: stale.clientSecret,
        };
      } catch (error) {
        if (error instanceof OAuthRequestError && !error.transient) {
          await this.#markReauth(record, config);
          throw new SignInRequiredError(
            `Sign in again to ${connectorHostOnly(record.url)}.`,
          );
        }
        throw error instanceof Error
          ? error
          : new OAuthRequestError("The sign-in could not be refreshed.");
      }
      await this.#saveTokens(record, config, next);
      return next;
    })();
    this.#refreshes.set(record.id, task);
    task.then(
      () => {
        if (this.#refreshes.get(record.id) === task) this.#refreshes.delete(record.id);
      },
      () => {
        if (this.#refreshes.get(record.id) === task) this.#refreshes.delete(record.id);
      },
    );
    return task;
  }

  async #saveTokens(
    record: ConnectorRecord,
    config: OAuthConfig,
    tokens: OAuthTokens,
  ): Promise<void> {
    const blob: OAuthSecretBlob = {
      accessToken: tokens.accessToken,
      refreshToken: tokens.refreshToken,
      tokenType: tokens.tokenType,
      expiresAt: tokens.expiresAt,
      scope: tokens.scope,
      clientSecret: tokens.clientSecret,
    };
    const encryptedSecret = await encryptSecret(JSON.stringify(blob), this.#masterKey());
    this.store.setConnectorOAuth(record.id, {
      oauthJson: serializeOAuthConfig(configWithTokens(config, true)),
      encryptedSecret,
      lastError: null,
    });
  }

  async #markReauth(
    record: ConnectorRecord,
    config: OAuthConfig,
    nextConfig: OAuthConfig = config,
  ): Promise<void> {
    const blob = await this.#oauthBlob(record);
    const host = connectorHostOnly(record.url);
    const kept = blob?.clientSecret
      ? await encryptSecret(JSON.stringify({ clientSecret: blob.clientSecret }), this.#masterKey())
      : null;
    this.store.setConnectorOAuth(record.id, {
      oauthJson: serializeOAuthConfig(configWithTokens(nextConfig, false)),
      encryptedSecret: kept,
      status: "error",
      lastError: signInAgainMessage(host),
      toolsSyncedAt: null,
    });
  }

  #redact(text: string, auth: ConnectorAuth): string {
    let out = text;
    const secrets: string[] = [];
    if (auth.kind === "token") secrets.push(auth.token);
    if (auth.kind === "header") secrets.push(auth.headerValue);
    for (const secret of secrets) {
      if (secret && secret.length > 0) out = out.split(secret).join("[redacted]");
    }
    return out;
  }

  #describeConnector(record: ConnectorRecord, botIds: readonly string[]): ApiConnector {
    const tools = this.store.getConnectorTools(record.id);
    const settings = this.store.listConnectorBotSettings(record.id);
    const settingByBot = new Map(settings.map((setting) => [setting.botId, setting]));
    const apiTools: ApiConnectorTool[] = tools.map((tool) => ({
      name: tool.name,
      description: tool.description,
      inputSchema: tool.inputSchema,
      readonly: tool.readonly,
    }));
    const bots: ApiConnectorBotSetting[] = botIds.map((botId) => {
      const setting = settingByBot.get(botId);
      const policies: Record<string, ConnectorToolPolicy> = {};
      for (const tool of tools) {
        policies[tool.name] = setting?.tools[tool.name] ?? "ask";
      }
      return { botId, enabled: setting?.enabled ?? false, tools: policies };
    });
    const oauthConfig = record.oauth ? parseOAuthConfig(record.oauthJson) : null;
    const host = connectorHostOnly(record.url);
    const hasTokens = oauthConfig?.hasTokens === true;
    const reauthNeeded =
      record.oauth && record.status === "error" && record.lastError === signInAgainMessage(host);
    return {
      id: record.id,
      name: record.name,
      url: record.url,
      authKind: record.authKind,
      headerName: record.headerName,
      hasSecret: record.oauth ? hasTokens : record.hasSecret,
      status: record.status,
      lastError: record.lastError,
      toolsSyncedAt: record.toolsSyncedAt,
      createdAt: record.createdAt,
      updatedAt: record.updatedAt,
      tools: apiTools,
      bots,
      ...(record.oauth
        ? { oauth: { host, signInNeeded: !hasTokens, reauthNeeded } }
        : {}),
    };
  }

  listConnectors(): ApiConnector[] {
    const botIds = this.store.listBotIds();
    return this.store.listConnectors().map((record) => this.#describeConnector(record, botIds));
  }

  getConnector(id: string): ApiConnector {
    const record = this.store.getConnector(id);
    if (!record) {
      throw new HubError("connector_not_found", `connector ${id} does not exist`);
    }
    return this.#describeConnector(record, this.store.listBotIds());
  }

  async createConnector(input: {
    name: string;
    url: string;
    authKind: unknown;
    token?: string;
    headerName?: string;
    headerValue?: string;
  }): Promise<ApiConnector> {
    const name = connectorName(input.name);
    const checkedUrl = validateRemoteUrl(input.url);
    if (!checkedUrl.ok) {
      throw new HubError("connector_invalid", `connector address: ${checkedUrl.message}`);
    }
    const authKind = normalizeAuthKind(input.authKind);
    const oauth = authKind === "oauth";
    let headerName: string | null = null;
    let encryptedSecret: string | null = null;
    if (oauth) {
      // The endpoints and client registration are discovered on the first
      // test or sign-in; nothing secret exists yet.
    } else if (authKind === "token") {
      const token = input.token ?? "";
      if (!token || /[\r\n]/.test(token)) {
        throw new HubError("connector_invalid", "access token is required and must be one line");
      }
      encryptedSecret = await this.#encrypt("token", token);
    } else if (authKind === "header") {
      const checkedHeader = validateHeaderName(input.headerName ?? "");
      if (!checkedHeader.ok) {
        throw new HubError("connector_invalid", checkedHeader.message);
      }
      const checkedValue = validateHeaderValue(input.headerValue ?? "");
      if (!checkedValue.ok) {
        throw new HubError("connector_invalid", checkedValue.message);
      }
      headerName = checkedHeader.name;
      encryptedSecret = await this.#encrypt("header", checkedValue.value);
    }
    const record = this.store.createConnector({
      name,
      url: checkedUrl.url,
      authKind,
      oauth,
      headerName,
      encryptedSecret,
    });
    return this.getConnector(record.id);
  }

  async updateConnector(
    id: string,
    patch: {
      name?: string;
      url?: string;
      authKind?: unknown;
      token?: string;
      headerName?: string;
      headerValue?: string;
    },
  ): Promise<ApiConnector> {
    const current = this.store.getConnector(id);
    if (!current) {
      throw new HubError("connector_not_found", `connector ${id} does not exist`);
    }
    const name = patch.name === undefined ? current.name : connectorName(patch.name);
    let url = current.url;
    let urlChanged = false;
    if (patch.url !== undefined) {
      const checkedUrl = validateRemoteUrl(patch.url);
      if (!checkedUrl.ok) {
        throw new HubError("connector_invalid", `connector address: ${checkedUrl.message}`);
      }
      url = checkedUrl.url;
      urlChanged = url !== current.url;
    }
    const authKind =
      patch.authKind === undefined ? current.authKind : normalizeAuthKind(patch.authKind);
    const authKindChanged = authKind !== current.authKind;
    const wantOauth = authKind === "oauth";
    let oauth = wantOauth;
    let oauthJson = current.oauthJson;
    let headerName = current.headerName;
    let encryptedSecret: string | null | undefined = undefined;
    let secretChanged = false;
    let headerNameChanged = false;
    if (wantOauth) {
      headerName = null;
      if (!current.oauth) {
        encryptedSecret = null;
        oauthJson = null;
        secretChanged = true;
      }
    } else if (authKind === "none") {
      headerName = null;
      oauthJson = null;
      if (current.authKind !== "none" || current.hasSecret || current.oauth) {
        encryptedSecret = null;
        secretChanged = true;
      }
    } else if (authKind === "token") {
      headerName = null;
      oauthJson = null;
      if (patch.token !== undefined && patch.token !== "") {
        if (/[\r\n]/.test(patch.token)) {
          throw new HubError("connector_invalid", "access token must be one line");
        }
        encryptedSecret = await this.#encrypt("token", patch.token);
        secretChanged = true;
      } else if (authKindChanged) {
        throw new HubError("connector_invalid", "a new access token is required");
      }
    } else {
      const nextHeaderName = patch.headerName ?? current.headerName ?? "";
      const checkedHeader = validateHeaderName(nextHeaderName);
      if (!checkedHeader.ok) {
        throw new HubError("connector_invalid", checkedHeader.message);
      }
      headerName = checkedHeader.name;
      oauthJson = null;
      if (current.authKind === "header" && headerName !== current.headerName) {
        headerNameChanged = true;
      }
      if (patch.headerValue !== undefined && patch.headerValue !== "") {
        const checkedValue = validateHeaderValue(patch.headerValue);
        if (!checkedValue.ok) {
          throw new HubError("connector_invalid", checkedValue.message);
        }
        encryptedSecret = await this.#encrypt("header", checkedValue.value);
        secretChanged = true;
      } else if (authKindChanged) {
        throw new HubError("connector_invalid", "a new header value is required");
      }
    }
    if (
      authKindChanged &&
      (authKind === "token" || authKind === "header") &&
      !secretChanged
    ) {
      throw new HubError("connector_invalid", "a new secret is required when changing auth");
    }
    const authChanged = authKindChanged || secretChanged || headerNameChanged;
    if (urlChanged && current.oauth) {
      await this.#revokeStoredTokens(current);
    }
    if (urlChanged && (current.oauth || wantOauth)) {
      // A token is only ever sent to the resource it was issued for.
      oauth = true;
      oauthJson = null;
      encryptedSecret = null;
    }
    this.store.updateConnector(id, {
      name,
      url,
      authKind: oauth ? "oauth" : authKind,
      oauth,
      oauthJson,
      headerName,
      ...(encryptedSecret !== undefined ? { encryptedSecret } : {}),
      status: urlChanged || authChanged ? "untested" : current.status,
      ...(urlChanged || authChanged ? { lastError: null, toolsSyncedAt: null } : {}),
    });
    if (urlChanged || authChanged) {
      this.store.clearConnectorTools(id, "untested");
    }
    return this.getConnector(id);
  }

  async deleteConnector(id: string): Promise<boolean> {
    const record = this.store.getConnector(id);
    if (!record) {
      throw new HubError("connector_not_found", `connector ${id} does not exist`);
    }
    if (record.oauth) {
      await this.#revokeStoredTokens(record);
    }
    if (!this.store.deleteConnector(id)) {
      throw new HubError("connector_not_found", `connector ${id} does not exist`);
    }
    return true;
  }

  async #revokeStoredTokens(record: ConnectorRecord): Promise<void> {
    const config = parseOAuthConfig(record.oauthJson);
    const blob = await this.#oauthBlob(record);
    if (!config || !blob) return;
    const tokens = tokenSet(blob);
    if (tokens?.refreshToken) {
      await revokeOAuthToken({
        config,
        token: tokens.refreshToken,
        tokenTypeHint: "refresh_token",
        clientSecret: tokens.clientSecret,
      });
    }
    if (tokens?.accessToken) {
      await revokeOAuthToken({
        config,
        token: tokens.accessToken,
        tokenTypeHint: "access_token",
        clientSecret: tokens.clientSecret,
      });
    }
  }

  #baseUrl(explicit?: string | null): string | null {
    if (explicit) return explicit.replace(/\/+$/, "");
    const host = (this.env.PUBLIC_HOST ?? "").trim();
    return host ? `https://${host}` : null;
  }

  async refreshConnector(id: string, baseUrlInput?: string): Promise<ApiConnector> {
    const current = this.store.getConnector(id);
    if (!current) {
      throw new HubError("connector_not_found", `connector ${id} does not exist`);
    }
    let auth: ConnectorAuth = { kind: "none" };
    let config: OAuthConfig | null = null;
    try {
      const resolved = await this.#authFor(current);
      auth = resolved.auth;
      config = resolved.config;
      const client = new StreamableHttpMcpClient({
        url: current.url,
        auth,
        deadlineMs: 60_000,
      });
      const listed = await client.listTools({ maxTools: 100 });
      const tools = sanitizeConnectorTools(listed);
      this.store.replaceConnectorTools(id, tools, { status: "ready", lastError: null });
    } catch (error) {
      if (error instanceof SignInRequiredError) {
        // #authFor already marked a failed refresh; a missing first sign-in
        // stays an ordinary "not connected yet" state with no scary error.
        return this.getConnector(id);
      }
      if (error instanceof ConnectorClientError && error.status === 401 && config) {
        // A 401 was rejected before any tool ran. Refresh once, then retry.
        try {
          const fresh = await this.#authFor(current, { forceRefresh: true });
          const retry = new StreamableHttpMcpClient({
            url: current.url,
            auth: fresh.auth,
            deadlineMs: 60_000,
          });
          const listed = await retry.listTools({ maxTools: 100 });
          this.store.replaceConnectorTools(id, sanitizeConnectorTools(listed), {
            status: "ready",
            lastError: null,
          });
        } catch (retryError) {
          await this.#handleRefreshError(current, retryError, auth);
        }
      } else if (error instanceof ConnectorClientError && error.status === 403 && config) {
        if ((error.challenge ?? "").toLowerCase().includes("insufficient_scope")) {
          const next = addStepUpScope(config, error.challenge);
          await this.#markReauth(current, config, next);
        } else {
          await this.#markReauth(current, config);
        }
      } else if (error instanceof ConnectorClientError && error.status === 401) {
        if (current.authKind === "none") {
          await this.#detectSignIn(current, error, baseUrlInput);
        } else {
          this.store.setConnectorStatus(id, {
            status: "error",
            lastError: "The connector server refused the saved access token or header.",
          });
        }
      } else {
        const message = truncateText(this.#redact(safeErrorText(error), auth));
        this.store.setConnectorStatus(id, { status: "error", lastError: message });
      }
    }
    return this.getConnector(id);
  }

  async #handleRefreshError(
    record: ConnectorRecord,
    error: unknown,
    auth: ConnectorAuth,
  ): Promise<void> {
    if (error instanceof SignInRequiredError) return;
    if (error instanceof OAuthRequestError) {
      this.store.setConnectorStatus(record.id, {
        status: "error",
        lastError: truncateText(error.message),
      });
      return;
    }
    this.store.setConnectorStatus(record.id, {
      status: "error",
      lastError: truncateText(this.#redact(safeErrorText(error), auth)),
    });
  }

  async #detectSignIn(
    record: ConnectorRecord,
    error: ConnectorClientError,
    baseUrlInput?: string,
  ): Promise<void> {
    const baseUrl = this.#baseUrl(baseUrlInput);
    if (!baseUrl) {
      this.store.setConnectorStatus(record.id, {
        status: "error",
        lastError: "Sign-in is available only on the tinyBot HTTPS address.",
      });
      return;
    }
    try {
      const registration = await discoverOAuthForConnector(record.url, error.challenge, baseUrl);
      const encryptedSecret = registration.clientSecret
        ? await encryptSecret(
            JSON.stringify({ clientSecret: registration.clientSecret }),
            this.#masterKey(),
          )
        : null;
      this.store.setConnectorOAuth(record.id, {
        oauthJson: serializeOAuthConfig({ ...registration.config, hasTokens: false }),
        encryptedSecret,
        status: "untested",
        lastError: null,
        toolsSyncedAt: null,
      });
      this.store.clearConnectorTools(record.id, "untested");
    } catch (oauthError) {
      const message =
        oauthError instanceof OAuthUnsupportedError
          ? oauthError.message
          : "This service needs sign-in, but tinyBot could not check how to connect. Try again.";
      this.store.setConnectorStatus(record.id, {
        status: "error",
        lastError: message,
      });
    }
  }

  async beginSignIn(
    id: string,
    deviceId: string,
    baseUrlInput?: string,
  ): Promise<{ authorizationUrl: string; setCookie: string }> {
    const record = this.store.getConnector(id);
    if (!record) {
      throw new HubError("connector_not_found", `connector ${id} does not exist`);
    }
    const baseUrl = this.#baseUrl(baseUrlInput);
    if (!baseUrl) {
      throw new HubError(
        "connector_sign_in_unavailable",
        "Sign-in needs the tinyBot HTTPS address.",
      );
    }
    let config = parseOAuthConfig(record.oauthJson);
    let challenge: string | null = null;
    if (!config) {
      challenge = await fetchOAuthChallenge(record.url);
      if (!challenge) {
        throw new HubError(
          "connector_sign_in_unavailable",
          "This service did not ask for sign-in.",
        );
      }
    }
    const begin = await buildBeginSignIn({
      connectorId: record.id,
      deviceId,
      connectorUrl: record.url,
      baseUrl,
      ...(challenge ? { challenge } : {}),
      config,
      now: Date.now(),
    });
    const encryptedVerifier = await encryptSecret(begin.encryptedVerifier, this.#masterKey());
    if (begin.clientSecret) {
      const existing = await this.#oauthBlob(record);
      if (!existing?.clientSecret) {
        this.store.setConnectorOAuth(record.id, {
          oauthJson: serializeOAuthConfig(configWithTokens(begin.config, config?.hasTokens === true)),
          encryptedSecret: await encryptSecret(
            JSON.stringify({ clientSecret: begin.clientSecret }),
            this.#masterKey(),
          ),
        });
      }
    }
    this.store.createOAuthState({
      stateHash: begin.stateHash,
      bindingHash: begin.bindingHash,
      deviceId,
      connectorId: record.id,
      issuer: begin.issuer,
      encryptedVerifier,
      redirectUri: begin.redirectUri,
      scope: begin.scope,
      createdAt: Date.now(),
      expiresAt: Date.now() + 10 * 60 * 1000,
    });
    this.store.setConnectorOAuth(record.id, {
      oauthJson: serializeOAuthConfig(configWithTokens(begin.config, config?.hasTokens === true)),
      status: record.status,
      lastError: record.lastError,
    });
    this.store.deleteExpiredOAuthStates(Date.now());
    return { authorizationUrl: begin.authorizationUrl, setCookie: stateCookie(begin.binding) };
  }

  async completeSignIn(input: {
    state: string | null;
    binding: string | null;
    code: string | null;
    iss: string | null;
    error: string | null;
    errorDescription: string | null;
    baseUrl: string;
    now: number;
  }): Promise<{ connectorId: string | null; outcome: string }> {
    if (!input.state || !input.binding) {
      return { connectorId: null, outcome: "expired" };
    }
    const stateHash = await sha256Hex(input.state);
    const state = this.store.takeOAuthState(stateHash);
    if (!state) {
      return { connectorId: null, outcome: "expired" };
    }
    const connectorId = state.connector_id;
    if (state.expires_at <= input.now) {
      return { connectorId, outcome: "expired" };
    }
    if ((await sha256Hex(input.binding)) !== state.binding_hash) {
      return { connectorId, outcome: "expired" };
    }
    const record = this.store.getConnector(connectorId);
    if (!record || !record.oauth) {
      return { connectorId: null, outcome: "expired" };
    }
    const config = parseOAuthConfig(record.oauthJson);
    if (!config || config.issuer !== state.issuer) {
      return { connectorId, outcome: "error" };
    }
    if (input.iss !== null && input.iss !== state.issuer) {
      return { connectorId, outcome: "error" };
    }
    if (config.authorizationResponseIssSupported && input.iss === null) {
      return { connectorId, outcome: "error" };
    }
    if (input.error) {
      return {
        connectorId,
        outcome: input.error === "access_denied" ? "cancelled" : "error",
      };
    }
    if (!input.code) {
      return { connectorId, outcome: "error" };
    }
    let verifier: string;
    try {
      verifier = await decryptSecret(state.encrypted_verifier, this.#masterKey());
    } catch {
      return { connectorId, outcome: "error" };
    }
    const blob = await this.#oauthBlob(record);
    const clientSecret = typeof blob?.clientSecret === "string" ? blob.clientSecret : null;
    try {
      const tokens = await exchangeAuthorizationCode({
        config,
        code: input.code,
        redirectUri: state.redirect_uri,
        codeVerifier: verifier,
        clientSecret,
      });
      const full: OAuthTokens = {
        ...tokens,
        refreshToken: tokens.refreshToken,
        clientSecret,
      };
      await this.#saveTokens(record, config, full);
    } catch {
      this.store.setConnectorOAuth(record.id, {
        oauthJson: serializeOAuthConfig(configWithTokens(config, false)),
        status: "untested",
        lastError: null,
      });
      return { connectorId, outcome: "error" };
    }
    const refreshed = await this.refreshConnector(connectorId, input.baseUrl);
    return {
      connectorId,
      outcome: refreshed.status === "ready" ? "ready" : "error",
    };
  }

  async signOut(id: string): Promise<ApiConnector> {
    const record = this.store.getConnector(id);
    if (!record) {
      throw new HubError("connector_not_found", `connector ${id} does not exist`);
    }
    if (!record.oauth) {
      throw new HubError("connector_invalid", "this connector does not use sign-in");
    }
    await this.#revokeStoredTokens(record);
    const config = parseOAuthConfig(record.oauthJson);
    const blob = await this.#oauthBlob(record);
    const kept = blob?.clientSecret
      ? await encryptSecret(JSON.stringify({ clientSecret: blob.clientSecret }), this.#masterKey())
      : null;
    this.store.setConnectorOAuth(record.id, {
      oauthJson: config ? serializeOAuthConfig(configWithTokens(config, false)) : null,
      encryptedSecret: kept,
      status: "untested",
      lastError: null,
      toolsSyncedAt: null,
    });
    this.store.clearConnectorTools(record.id, "untested");
    return this.getConnector(id);
  }

  setBotEnabled(connectorId: string, botId: string, enabled: boolean): ApiConnector {
    if (!this.store.getConnector(connectorId)) {
      throw new HubError("connector_not_found", `connector ${connectorId} does not exist`);
    }
    if (!this.store.botExists(botId)) {
      throw new HubError("bot_not_found", `bot ${botId} does not exist`);
    }
    this.store.setBotConnectorEnabled(connectorId, botId, enabled);
    return this.getConnector(connectorId);
  }

  setToolPolicy(
    connectorId: string,
    botId: string,
    toolName: string,
    policy: unknown,
  ): ApiConnector {
    if (policy !== "off" && policy !== "ask" && policy !== "allow") {
      throw new HubError("connector_invalid", "tool policy must be off, ask, or allow");
    }
    if (!this.store.getConnector(connectorId)) {
      throw new HubError("connector_not_found", `connector ${connectorId} does not exist`);
    }
    if (!this.store.botExists(botId)) {
      throw new HubError("bot_not_found", `bot ${botId} does not exist`);
    }
    try {
      this.store.setBotConnectorToolPolicy(connectorId, botId, toolName, policy);
    } catch (error) {
      throw new HubError(
        "connector_tool_not_found",
        error instanceof Error ? error.message : `connector tool '${toolName}' does not exist`,
      );
    }
    return this.getConnector(connectorId);
  }

  listToolsForBot(botId: string): ConnectorToolsForBot[] {
    return this.store.listConnectorToolsForBot(botId);
  }

  getToolAccess(connectorId: string, botId: string, toolName: string) {
    return this.store.getConnectorToolAccess(connectorId, botId, toolName);
  }

  async callTool(input: ConnectorCallInput): Promise<ConnectorCallResult> {
    const access = this.store.getConnectorToolAccess(
      input.connectorId,
      input.botId,
      input.toolName,
    );
    if (!access.ok) {
      return { ok: false, code: access.code, error: access.message };
    }
    if (access.access.policy === "ask") {
      if (!input.approvalId) {
        return {
          ok: false,
          code: "approval_required",
          error: "An owner approval is required before running this connector tool.",
        };
      }
      const approval = this.approvals.getApproval(input.approvalId);
      if (
        !approval ||
        approval.kind !== "connector" ||
        approval.connectorId !== input.connectorId ||
        approval.botId !== input.botId ||
        approval.runId !== input.runId ||
        approval.toolName !== input.toolName ||
        approval.status !== "approved" ||
        (approval.decision !== "allow_once" && approval.decision !== "always_allow")
      ) {
        return {
          ok: false,
          code: "approval_required",
          error: "The connector approval is missing, denied, or expired.",
        };
      }
      if (!approvalArgumentsMatch(approval.argumentsJson, input.arguments)) {
        return {
          ok: false,
          code: "approval_arguments_mismatch",
          error:
            "The approved arguments differ from the arguments being run, so the connector tool was not run. Ask for a new approval.",
        };
      }
    }
    const record = access.access.connector;
    const host = connectorHostOnly(record.url);
    let resolved: { auth: ConnectorAuth; config: OAuthConfig | null; tokens: OAuthTokens | null };
    try {
      resolved = await this.#authFor(record);
    } catch (error) {
      if (error instanceof SignInRequiredError) {
        return {
          ok: false,
          code: "connector_sign_in_required",
          error: `The owner needs to sign in to ${host} before this connector can be used. Settings > Connectors has the sign-in button.`,
        };
      }
      return {
        ok: false,
        code: "connector_secret_missing",
        error: this.#redact(safeErrorText(error), authSafeFallback()),
      };
    }
    let auth = resolved.auth;
    const previous = this.#pending.get(input.callId);
    if (previous) previous.abort("cancelled");
    const controller = new AbortController();
    this.#pending.set(input.callId, controller);
    const run = (nextAuth: ConnectorAuth) => {
      const client = new StreamableHttpMcpClient({
        url: record.url,
        auth: nextAuth,
        deadlineMs: input.deadlineMs ?? 60_000,
      });
      return client.callTool(input.toolName, input.arguments, {
        signal: controller.signal,
      });
    };
    try {
      let result;
      try {
        result = await run(auth);
      } catch (error) {
        if (
          error instanceof ConnectorClientError &&
          error.status === 401 &&
          resolved.config !== null &&
          !controller.signal.aborted
        ) {
          // 401 means the resource server rejected the token before running.
          // Refresh once and retry this request; nothing else is replayed.
          const fresh = await this.#authFor(record, { forceRefresh: true });
          auth = fresh.auth;
          result = await run(auth);
        } else if (
          error instanceof ConnectorClientError &&
          error.status === 403 &&
          resolved.config !== null
        ) {
          if ((error.challenge ?? "").toLowerCase().includes("insufficient_scope")) {
            const next = addStepUpScope(resolved.config, error.challenge);
            await this.#markReauth(record, resolved.config, next);
            return {
              ok: false,
              code: "connector_sign_in_required",
              error: `The connector needs more access. The owner can choose Sign in again to ${host} in Settings > Connectors.`,
            };
          }
          return {
            ok: false,
            code: "token_refused",
            error: "The connector server refused the saved access.",
          };
        } else {
          throw error;
        }
      }
      return {
        ok: true,
        text: this.#redact(result.text, auth),
        images: result.images,
        isError: result.isError,
      };
    } catch (error) {
      if (error instanceof SignInRequiredError) {
        return {
          ok: false,
          code: "connector_sign_in_required",
          error: `The owner needs to sign in again to ${host} before this connector can be used. Settings > Connectors has the sign-in button.`,
        };
      }
      const message = this.#redact(safeErrorText(error), auth);
      if (error instanceof ConnectorClientError) {
        const code =
          error.code === "http_error" || error.code === "protocol_error"
            ? "connector_error"
            : error.code;
        return { ok: false, code, error: message };
      }
      return { ok: false, code: "connector_error", error: message };
    } finally {
      if (this.#pending.get(input.callId) === controller) {
        this.#pending.delete(input.callId);
      }
    }
  }

  cancelCall(callId: string): void {
    const controller = this.#pending.get(callId);
    if (controller) controller.abort("cancelled");
  }
}

function authSafeFallback(): ConnectorAuth {
  return { kind: "none" };
}
