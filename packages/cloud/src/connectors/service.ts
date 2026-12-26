import type {
  ApiConnector,
  ApiConnectorBotSetting,
  ApiConnectorTool,
  ConnectorAuthKind,
  ConnectorToolPolicy,
} from "@tinybots/protocol";
import type { Env } from "../env";
import {
  decryptSecret,
  encryptSecret,
  secretOrigin,
  type SecretBinding,
} from "../models/crypto";
import { HubError, type ApprovalRecord, type VerifiedAccessProof } from "../hub/store";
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
import { newConnectorId, type ConnectorRecord, type ConnectorStore } from "./store";
import {
  OAuthRequestError,
  OAuthTokenError,
  OAuthUnsupportedError,
  SignInRequiredError,
  addStepUpScope,
  buildBeginSignIn,
  callbackUrl,
  canonicalResource,
  exchangeAuthorizationCode,
  discoverOAuth,
  fetchOAuthChallenge,
  mergeScopes,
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

function bindingFor(record: Pick<ConnectorRecord, "id" | "url">): SecretBinding {
  return { id: record.id, origin: record.url };
}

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

function needsMoreAccessMessage(host: string): string {
  return `This tool needs more access. Sign in again to ${host} to allow it.`;
}

function invalidClientError(error: unknown): boolean {
  return (
    error instanceof OAuthTokenError &&
    (error.errorCode === "invalid_client" || error.errorCode === "unauthorized_client")
  );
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
      claimApprovalUse(id: string): boolean;
      claimAccessProof(
        proof: VerifiedAccessProof | null | undefined,
        expectedChangeDigest: string,
        at?: number,
      ): void;
      transactionSync<T>(fn: () => T): T;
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

  async #encrypt(
    kind: "token" | "header",
    value: string,
    binding: SecretBinding,
  ): Promise<string> {
    const plaintext = JSON.stringify(kind === "token" ? { token: value } : { headerValue: value });
    return encryptSecret(plaintext, this.#masterKey(), binding);
  }

  /** Seals an OAuth token blob to this connector and its origin. */
  #seal(record: ConnectorRecord, blob: OAuthSecretBlob): Promise<string> {
    return encryptSecret(JSON.stringify(blob), this.#masterKey(), bindingFor(record));
  }

  async #oauthBlob(record: ConnectorRecord): Promise<OAuthSecretBlob | null> {
    const ciphertext = this.store.getConnectorSecret(record.id);
    if (!ciphertext) return null;
    try {
      return parseOAuthBlob(
        await decryptSecret(ciphertext, this.#masterKey(), bindingFor(record)),
      );
    } catch {
      return null;
    }
  }

  async #authFor(
    record: ConnectorRecord,
    options: { forceRefresh?: boolean; rejectedToken?: string } = {},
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
      const fresh = await this.#refreshWithLock(
        record,
        config,
        tokens,
        record.oauthGeneration,
        options.rejectedToken,
      );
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
      const plaintext = await decryptSecret(ciphertext, this.#masterKey(), bindingFor(record));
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
   * A rejected access token can be passed so a second 401 on the same token
   * reuses the token the first call already refreshed.
   */
  #refreshWithLock(
    record: ConnectorRecord,
    config: OAuthConfig,
    stale: OAuthTokens,
    expectedGeneration: number,
    rejectedAccessToken?: string,
  ): Promise<OAuthTokens> {
    const running = this.#refreshes.get(record.id);
    if (running) return running;
    const task = (async () => {
      const live = this.store.getConnector(record.id);
      if (!live || !live.oauth || live.oauthGeneration !== expectedGeneration) {
        throw new OAuthRequestError(
          "The connector changed during sign-in. Try again.",
          true,
        );
      }
      // Another call may have refreshed while this one waited for the lock.
      const current = tokenSet(await this.#oauthBlob(record));
      if (current && rejectedAccessToken && current.accessToken !== rejectedAccessToken) {
        return current;
      }
      if (
        current &&
        current.accessToken !== stale.accessToken &&
        (current.expiresAt === null || current.expiresAt > Date.now() + 60_000)
      ) {
        return current;
      }
      const host = connectorHostOnly(live.url);
      if (
        config.clientSecretExpiresAt !== null &&
        config.clientSecretExpiresAt !== undefined &&
        config.clientSecretExpiresAt > 0 &&
        config.clientSecretExpiresAt <= Date.now()
      ) {
        await this.#dropRegistration(record, expectedGeneration);
        throw new SignInRequiredError(`Sign in again to ${host}.`);
      }
      if (!stale.refreshToken) {
        await this.#markReauth(record, config, expectedGeneration);
        throw new SignInRequiredError(`Sign in again to ${host}.`);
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
        if (invalidClientError(error)) {
          await this.#dropRegistration(record, expectedGeneration);
          throw new SignInRequiredError(`Sign in again to ${host}.`);
        }
        if (error instanceof OAuthTokenError && error.errorCode === "invalid_grant") {
          await this.#markReauth(record, config, expectedGeneration);
          throw new SignInRequiredError(`Sign in again to ${host}.`);
        }
        throw new OAuthRequestError(
          error instanceof Error
            ? error.message
            : "The sign-in could not be refreshed. Try again.",
          true,
        );
      }
      const saved = await this.#saveTokens(
        record,
        config,
        next,
        expectedGeneration,
        "refresh",
      );
      if (!saved) {
        await this.#revokeFreshTokens(config, next);
        throw new OAuthRequestError(
          "The connector changed during sign-in. Try again.",
          true,
        );
      }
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
    expectedGeneration = record.oauthGeneration,
    source: "refresh" | "signin" = "signin",
  ): Promise<boolean> {
    const blob: OAuthSecretBlob = {
      accessToken: tokens.accessToken,
      refreshToken: tokens.refreshToken,
      tokenType: tokens.tokenType,
      expiresAt: tokens.expiresAt,
      scope: tokens.scope,
      clientSecret: tokens.clientSecret,
    };
    const encryptedSecret = await this.#seal(record, blob);
    let oauthJson: string;
    if (source === "refresh") {
      // A refresh keeps the current connection state, including any
      // needs-more-access message, and any newer sign-in configuration.
      const liveConfig = parseOAuthConfig(this.store.getConnector(record.id)?.oauthJson ?? null);
      oauthJson = serializeOAuthConfig(
        liveConfig
          ? { ...configWithTokens(liveConfig, true) }
          : { ...configWithTokens(config, true) },
      );
    } else {
      oauthJson = serializeOAuthConfig({
        ...configWithTokens(config, true),
        needsMoreAccess: false,
      });
    }
    return this.store.setConnectorOAuthIfGeneration(record.id, expectedGeneration, {
      oauthJson,
      encryptedSecret,
      ...(source === "signin" ? { lastError: null } : {}),
      advanceGeneration: source === "signin",
    });
  }

  #clearNeedsMoreAccess(id: string): void {
    const live = this.store.getConnector(id);
    if (!live?.oauth) return;
    const config = parseOAuthConfig(live.oauthJson);
    if (!config?.needsMoreAccess) return;
    this.store.setConnectorOAuth(id, {
      oauthJson: serializeOAuthConfig({ ...config, needsMoreAccess: false }),
    });
  }

  async #markReauth(
    record: ConnectorRecord,
    config: OAuthConfig,
    expectedGeneration = record.oauthGeneration,
    nextConfig: OAuthConfig = config,
  ): Promise<boolean> {
    const blob = await this.#oauthBlob(record);
    const host = connectorHostOnly(record.url);
    const kept = blob?.clientSecret
      ? await this.#seal(record, { clientSecret: blob.clientSecret })
      : null;
    return this.store.setConnectorOAuthIfGeneration(record.id, expectedGeneration, {
      oauthJson: serializeOAuthConfig({
        ...configWithTokens(nextConfig, false),
        needsMoreAccess: false,
      }),
      encryptedSecret: kept,
      status: "error",
      lastError: signInAgainMessage(host),
      toolsSyncedAt: null,
    });
  }

  async #markNeedsMoreAccess(
    record: ConnectorRecord,
    nextConfig: OAuthConfig,
    expectedGeneration = record.oauthGeneration,
  ): Promise<boolean> {
    const host = connectorHostOnly(record.url);
    return this.store.setConnectorOAuthIfGeneration(record.id, expectedGeneration, {
      oauthJson: serializeOAuthConfig({
        ...configWithTokens(nextConfig, true),
        needsMoreAccess: true,
      }),
      status: "error",
      lastError: needsMoreAccessMessage(host),
    });
  }

  async #dropRegistration(
    record: ConnectorRecord,
    expectedGeneration = record.oauthGeneration,
  ): Promise<void> {
    const dropped = this.store.setConnectorOAuthIfGeneration(record.id, expectedGeneration, {
      oauthJson: null,
      encryptedSecret: null,
      status: "untested",
      lastError: null,
      toolsSyncedAt: null,
    });
    if (dropped) {
      this.store.deleteOAuthStates(record.id);
      this.store.bumpOAuthGeneration(record.id);
    }
  }

  async #revokeFreshTokens(config: OAuthConfig, tokens: OAuthTokens): Promise<void> {
    if (tokens.refreshToken) {
      await revokeOAuthToken({
        config,
        token: tokens.refreshToken,
        tokenTypeHint: "refresh_token",
        clientSecret: tokens.clientSecret,
      });
    }
    await revokeOAuthToken({
      config,
      token: tokens.accessToken,
      tokenTypeHint: "access_token",
      clientSecret: tokens.clientSecret,
    });
  }

  #unchanged(record: ConnectorRecord): boolean {
    const live = this.store.getConnector(record.id);
    return (
      !!live &&
      live.oauth === record.oauth &&
      live.oauthGeneration === record.oauthGeneration &&
      live.url === record.url
    );
  }

  #redact(text: string, auth: ConnectorAuth): string {
    let out = text;
    const secrets: string[] = [];
    if (auth.kind === "token") secrets.push(auth.token);
    if (auth.kind === "header") {
      secrets.push(auth.headerValue);
      // "Scheme value" headers: a server may echo the value without its scheme.
      const bare = auth.headerValue.slice(auth.headerValue.lastIndexOf(" ") + 1);
      if (bare.length >= 8) secrets.push(bare);
    }
    for (const secret of secrets) {
      if (secret && secret.length > 0) out = out.split(secret).join("[redacted]");
    }
    return out;
  }

  /** Tool names, descriptions and schemas reach the model, so clean them as well. */
  #redactTools<T>(value: T, auth: ConnectorAuth): T {
    const clean = (item: unknown): unknown => {
      if (typeof item === "string") return this.#redact(item, auth);
      if (Array.isArray(item)) return item.map(clean);
      if (item && typeof item === "object") {
        return Object.fromEntries(
          Object.entries(item).map(([key, child]) => [this.#redact(key, auth), clean(child)]),
        );
      }
      return item;
    };
    return clean(value) as T;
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
    let signInHost = host;
    if (oauthConfig) {
      try {
        signInHost = new URL(oauthConfig.authorizationEndpoint).host;
      } catch {
        signInHost = host;
      }
    }
    const hasTokens = oauthConfig?.hasTokens === true;
    const reauthNeeded =
      record.oauth &&
      record.status === "error" &&
      (record.lastError === signInAgainMessage(host) ||
        oauthConfig?.needsMoreAccess === true ||
        record.lastError === needsMoreAccessMessage(host));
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
        ? {
            oauth: {
              host,
              signInHost,
              signInNeeded: !hasTokens,
              reauthNeeded,
              needsMoreAccess: oauthConfig?.needsMoreAccess === true,
            },
          }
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

  async createConnector(
    input: {
      name: string;
      url: string;
      authKind: unknown;
      token?: string;
      headerName?: string;
      headerValue?: string;
      enableBotId?: string;
    },
    proof: VerifiedAccessProof,
    expectedChangeDigest: string,
  ): Promise<ApiConnector> {
    const name = connectorName(input.name);
    const checkedUrl = validateRemoteUrl(input.url);
    if (!checkedUrl.ok) {
      throw new HubError("connector_invalid", `connector address: ${checkedUrl.message}`);
    }
    const authKind = normalizeAuthKind(input.authKind);
    const oauth = authKind === "oauth";
    let headerName: string | null = null;
    let encryptedSecret: string | null = null;
    const id = newConnectorId();
    const binding = { id, origin: checkedUrl.url };
    if (oauth) {
      // The endpoints and client registration are discovered on the first
      // test or sign-in; nothing secret exists yet.
    } else if (authKind === "token") {
      const token = input.token ?? "";
      if (!token || /[\r\n]/.test(token)) {
        throw new HubError("connector_invalid", "access token is required and must be one line");
      }
      encryptedSecret = await this.#encrypt("token", token, binding);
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
      encryptedSecret = await this.#encrypt("header", checkedValue.value, binding);
    }
    if (input.enableBotId !== undefined && !this.store.botExists(input.enableBotId)) {
      throw new HubError("bot_not_found", `bot ${input.enableBotId} does not exist`);
    }
    const record = this.approvals.transactionSync(() => {
      if (input.enableBotId !== undefined && !this.store.botExists(input.enableBotId)) {
        throw new HubError("bot_not_found", `bot ${input.enableBotId} does not exist`);
      }
      this.approvals.claimAccessProof(proof, expectedChangeDigest);
      const created = this.store.createConnector({
        id,
        name,
        url: checkedUrl.url,
        authKind,
        oauth,
        headerName,
        encryptedSecret,
      });
      if (input.enableBotId !== undefined) {
        this.store.setBotConnectorEnabled(created.id, input.enableBotId, true);
      }
      return created;
    });
    return this.getConnector(record.id);
  }

  /**
   * Used by SecretService to atomically encrypt and write a connector secret
   * (and optionally enable the connector for the requesting bot) under a
   * single verified `secret-fulfil` or `secret-replace` proof.
   */
  async prepareSecretWrite(input: {
    connectorId: string | null;
    url: string;
    auth:
      | { authKind: "token"; token: string }
      | { authKind: "header"; headerName: string; headerValue: string };
  }): Promise<{
    id: string;
    authKind: "token" | "header";
    headerName: string | null;
    encryptedSecret: string;
  }> {
    const id = input.connectorId ?? newConnectorId();
    const binding = { id, origin: input.url };
    if (input.auth.authKind === "token") {
      return {
        id,
        authKind: "token",
        headerName: null,
        encryptedSecret: await this.#encrypt("token", input.auth.token, binding),
      };
    }
    return {
      id,
      authKind: "header",
      headerName: input.auth.headerName,
      encryptedSecret: await this.#encrypt("header", input.auth.headerValue, binding),
    };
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
      enableBotId?: string;
    },
    proof: VerifiedAccessProof | null,
    expectedChangeDigest: string | null,
  ): Promise<ApiConnector> {
    const current = this.store.getConnector(id);
    if (!current) {
      throw new HubError("connector_not_found", `connector ${id} does not exist`);
    }
    const originalSecret = this.store.getConnectorSecret(id);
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
    const oauth = wantOauth;
    let oauthJson = current.oauthJson;
    let headerName = current.headerName;
    let encryptedSecret: string | null | undefined = undefined;
    let secretChanged = false;
    let headerNameChanged = false;
    let secretSupplied = false;

    if (wantOauth) {
      headerName = null;
      if (!current.oauth || urlChanged) {
        oauthJson = null;
        encryptedSecret = null;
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
        encryptedSecret = await this.#encrypt("token", patch.token, { id, origin: url });
        secretChanged = true;
        secretSupplied = true;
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
        encryptedSecret = await this.#encrypt("header", checkedValue.value, { id, origin: url });
        secretChanged = true;
        secretSupplied = true;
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

    if (patch.enableBotId !== undefined && !this.store.botExists(patch.enableBotId)) {
      throw new HubError("bot_not_found", `bot ${patch.enableBotId} does not exist`);
    }

    // A saved secret belongs to the origin it was entered for. Never carry it to
    // another one: the next test or tool call would send it there.
    if (
      current.hasSecret &&
      !secretChanged &&
      (authKind === "token" || authKind === "header") &&
      secretOrigin(url) !== secretOrigin(current.url)
    ) {
      throw new HubError(
        "connector_origin_changed",
        `The saved ${authKind === "token" ? "access token" : "header value"} belongs to ${connectorHostOnly(current.url)} and is not sent to another address. Enter it again to use ${connectorHostOnly(url)}.`,
      );
    }

    const enablesBot =
      patch.enableBotId !== undefined &&
      !this.store.isBotConnectorEnabled(id, patch.enableBotId);
    const widensBeforeRevoke =
      urlChanged || authKindChanged || headerNameChanged || secretSupplied || enablesBot;
    if (widensBeforeRevoke && (!proof || !expectedChangeDigest)) {
      throw new HubError("passkey_proof_required", "this change needs your passkey");
    }
    if (widensBeforeRevoke && proof && proof.changeDigest !== expectedChangeDigest) {
      throw new HubError("passkey_proof_invalid", "that passkey answer was for another change");
    }

    const mustRevokeStored = current.oauth && (urlChanged || authKindChanged);
    const oldOAuthConfig = mustRevokeStored ? parseOAuthConfig(current.oauthJson) : null;
    const oldOAuthBlob = mustRevokeStored ? await this.#oauthBlob(current) : null;

    this.approvals.transactionSync(() => {
      const live = this.store.getConnector(id);
      if (!live) {
        throw new HubError("connector_not_found", `connector ${id} does not exist`);
      }
      if (
        live.url !== current.url ||
        live.authKind !== current.authKind ||
        live.headerName !== current.headerName ||
        this.store.getConnectorSecret(id) !== originalSecret
      ) {
        throw new HubError("connector_changed", "This connector changed. Try again.");
      }
      if (patch.enableBotId !== undefined && !this.store.botExists(patch.enableBotId)) {
        throw new HubError("bot_not_found", `bot ${patch.enableBotId} does not exist`);
      }
      const liveUrlChanged = patch.url !== undefined && url !== live.url;
      const liveAuthKindChanged = authKind !== live.authKind;
      const liveHeaderNameChanged =
        authKind === "header" && live.authKind === "header" && headerName !== live.headerName;
      const liveEnablesBot =
        patch.enableBotId !== undefined &&
        !this.store.isBotConnectorEnabled(id, patch.enableBotId);
      const liveWidens =
        liveUrlChanged ||
        liveAuthKindChanged ||
        liveHeaderNameChanged ||
        secretSupplied ||
        liveEnablesBot;
      if (liveWidens) {
        this.approvals.claimAccessProof(proof, expectedChangeDigest ?? "");
      }
      if (
        live.hasSecret &&
        !secretChanged &&
        (authKind === "token" || authKind === "header") &&
        secretOrigin(url) !== secretOrigin(live.url)
      ) {
        throw new HubError(
          "connector_origin_changed",
          `The saved ${authKind === "token" ? "access token" : "header value"} belongs to ${connectorHostOnly(live.url)} and is not sent to another address. Enter it again to use ${connectorHostOnly(url)}.`,
        );
      }
      const liveAuthChanged = liveAuthKindChanged || secretChanged || liveHeaderNameChanged;
      const invalidateSignIn =
        (live.oauth && (liveUrlChanged || liveAuthKindChanged)) || (wantOauth && !live.oauth);
      if (invalidateSignIn) {
        this.store.bumpOAuthGeneration(id);
      }
      this.store.updateConnector(id, {
        name: patch.name === undefined ? live.name : name,
        url,
        authKind: oauth ? "oauth" : authKind,
        oauth,
        oauthJson: oauth && live.oauth && !liveUrlChanged ? live.oauthJson : oauthJson,
        headerName,
        ...(encryptedSecret !== undefined ? { encryptedSecret } : {}),
        status: liveUrlChanged || liveAuthChanged ? "untested" : live.status,
        ...(liveUrlChanged || liveAuthChanged ? { lastError: null, toolsSyncedAt: null } : {}),
      });
      if (invalidateSignIn) {
        this.store.deleteOAuthStates(id);
      }
      if (liveUrlChanged || liveAuthChanged) {
        this.store.clearConnectorTools(id, "untested");
      }
      if (patch.enableBotId !== undefined) {
        this.store.setBotConnectorEnabled(id, patch.enableBotId, true);
      }
    });
    if (mustRevokeStored) {
      try {
        await this.#revokeOAuthTokens(oldOAuthConfig, oldOAuthBlob);
      } catch {
        // Best effort: the saved update already committed and must not fail.
      }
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
    await this.#revokeOAuthTokens(config, blob);
  }

  async #revokeOAuthTokens(
    config: OAuthConfig | null,
    blob: OAuthSecretBlob | null,
  ): Promise<void> {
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
    let current = this.store.getConnector(id);
    if (!current) {
      throw new HubError("connector_not_found", `connector ${id} does not exist`);
    }
    if (current.oauth && !parseOAuthConfig(current.oauthJson)) {
      // The address or auth kind changed, or a registration was dropped. Check
      // the new address again instead of leaving the connector stuck on sign-in.
      let challenge: string | null;
      try {
        challenge = await fetchOAuthChallenge(current.url);
      } catch (error) {
        if (this.#unchanged(current)) {
          this.store.setConnectorStatus(id, {
            status: "error",
            lastError: error instanceof Error ? error.message : "The connector could not be reached. Try again.",
          });
        }
        return this.getConnector(id);
      }
      if (challenge) {
        await this.#detectSignIn(
          current,
          new ConnectorClientError("oauth_required", "This service asks for sign-in.", {
            status: 401,
            challenge,
          }),
          baseUrlInput,
        );
        return this.getConnector(id);
      }
      this.store.bumpOAuthGeneration(id);
      this.store.updateConnector(id, {
        authKind: "none",
        oauth: false,
        oauthJson: null,
        encryptedSecret: null,
        headerName: null,
        status: "untested",
        lastError: null,
        toolsSyncedAt: null,
      });
      this.store.deleteOAuthStates(id);
      current = this.store.getConnector(id)!;
    }
    let auth: ConnectorAuth = { kind: "none" };
    let config: OAuthConfig | null = null;
    let tokens: OAuthTokens | null = null;
    try {
      const resolved = await this.#authFor(current);
      auth = resolved.auth;
      config = resolved.config;
      tokens = resolved.tokens;
      const client = new StreamableHttpMcpClient({
        url: current.url,
        auth,
        deadlineMs: 60_000,
      });
      const listed = await client.listTools({ maxTools: 100 });
      if (!this.#unchanged(current)) return this.getConnector(id);
      this.store.replaceConnectorTools(id, sanitizeConnectorTools(this.#redactTools(listed, auth)), {
        status: "ready",
        lastError: null,
      });
      this.#clearNeedsMoreAccess(id);
    } catch (error) {
      if (error instanceof SignInRequiredError) {
        return this.getConnector(id);
      }
      if (error instanceof ConnectorClientError && error.status === 401 && config) {
        // A 401 was rejected before any tool ran. Refresh once, then retry.
        try {
          const fresh = await this.#authFor(current, {
            forceRefresh: true,
            ...(tokens ? { rejectedToken: tokens.accessToken } : {}),
          });
          const retry = new StreamableHttpMcpClient({
            url: current.url,
            auth: fresh.auth,
            deadlineMs: 60_000,
          });
          const listed = await retry.listTools({ maxTools: 100 });
          if (!this.#unchanged(current)) return this.getConnector(id);
          this.store.replaceConnectorTools(id, sanitizeConnectorTools(this.#redactTools(listed, fresh.auth)), {
            status: "ready",
            lastError: null,
          });
          this.#clearNeedsMoreAccess(id);
        } catch (retryError) {
          if (retryError instanceof ConnectorClientError && retryError.status === 401) {
            if (this.#unchanged(current)) {
              await this.#markReauth(current, config, current.oauthGeneration);
            }
          } else {
            await this.#handleRefreshError(current, retryError, auth);
          }
        }
      } else if (error instanceof ConnectorClientError && error.status === 403 && config) {
        const next = addStepUpScope(config, error.challenge);
        if (this.#unchanged(current)) {
          await this.#markNeedsMoreAccess(current, next, current.oauthGeneration);
        }
      } else if (error instanceof ConnectorClientError && error.status === 401) {
        if (current.authKind === "none") {
          await this.#detectSignIn(current, error, baseUrlInput);
        } else if (this.#unchanged(current)) {
          this.store.setConnectorStatus(id, {
            status: "error",
            lastError: "The connector server refused the saved access token or header.",
          });
        }
      } else if (this.#unchanged(current)) {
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
    if (!this.#unchanged(record)) return;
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
      if (this.#unchanged(record)) {
        this.store.setConnectorStatus(record.id, {
          status: "error",
          lastError: "Sign-in is available only on the tinybots HTTPS address.",
        });
      }
      return;
    }
    try {
      const registration = await discoverOAuthForConnector(record.url, error.challenge, baseUrl);
      const encryptedSecret = registration.clientSecret
        ? await this.#seal(record, { clientSecret: registration.clientSecret })
        : null;
      const saved = this.store.setConnectorOAuthIfGeneration(
        record.id,
        record.oauthGeneration,
        {
          oauthJson: serializeOAuthConfig({ ...registration.config, hasTokens: false }),
          encryptedSecret,
          status: "untested",
          lastError: null,
          toolsSyncedAt: null,
        },
      );
      if (saved) {
        this.store.clearConnectorTools(record.id, "untested");
        this.store.bumpOAuthGeneration(record.id);
      }
    } catch (oauthError) {
      if (!this.#unchanged(record)) return;
      const message =
        oauthError instanceof OAuthUnsupportedError
          ? `${oauthError.message} Use an access token if the service offers one.`
          : "This service needs sign-in, but tinybots could not check how to connect. Try again.";
      this.store.setConnectorStatus(record.id, {
        status: "error",
        lastError: message,
      });
    }
  }

  async beginSignIn(
    id: string,
    deviceId: string,
    baseUrlInput: string | undefined,
    proof: VerifiedAccessProof,
    expectedChangeDigest: string,
    expectedUrl: string,
  ): Promise<{ authorizationUrl: string; setCookie: string }> {
    const record = this.store.getConnector(id);
    if (!record) {
      throw new HubError("connector_not_found", `connector ${id} does not exist`);
    }
    if (record.url !== expectedUrl) {
      throw new HubError("connector_sign_in_changed", "The connector changed. Try again.");
    }
    const baseUrl = this.#baseUrl(baseUrlInput);
    if (!baseUrl) {
      throw new HubError(
        "connector_sign_in_unavailable",
        "Sign-in needs the tinybots HTTPS address.",
      );
    }
    if (proof.changeDigest !== expectedChangeDigest) {
      throw new HubError("passkey_proof_invalid", "that passkey answer was for another change");
    }
    const redirectUri = callbackUrl(baseUrl);
    const existingConfig = parseOAuthConfig(record.oauthJson);
    const originalSecret = this.store.getConnectorSecret(record.id);
    const existingBlob = await this.#oauthBlob(record);
    let registration: { config: OAuthConfig; clientSecret: string | null };
    try {
      const challenge = await fetchOAuthChallenge(record.url);
      if (!challenge && !existingConfig) {
        throw new HubError(
          "connector_sign_in_unavailable",
          "This service did not ask for sign-in.",
        );
      }
      const discovery = await discoverOAuth({
        connectorUrl: record.url,
        challenge: challenge ?? null,
      });
      if (
        !discovery.clientMetadataDocumentSupported &&
        existingConfig?.registration === "dynamic" &&
        existingConfig.issuer === discovery.authorizationServer &&
        (existingConfig.redirectUri ?? redirectUri) === redirectUri &&
        !(
          existingConfig.clientSecretExpiresAt !== null &&
          existingConfig.clientSecretExpiresAt !== undefined &&
          existingConfig.clientSecretExpiresAt > 0 &&
          existingConfig.clientSecretExpiresAt <= Date.now()
        )
      ) {
        registration = {
          config: {
            ...existingConfig,
            authorizationEndpoint: discovery.authorizationEndpoint,
            tokenEndpoint: discovery.tokenEndpoint,
            registrationEndpoint: discovery.registrationEndpoint,
            revocationEndpoint: discovery.revocationEndpoint,
            resource: discovery.resource,
            scope: mergeScopes(existingConfig.scope, discovery.scope),
            authorizationResponseIssSupported:
              discovery.authorizationResponseIssSupported,
            redirectUri,
          },
          clientSecret: existingBlob?.clientSecret ?? null,
        };
      } else {
        registration = await registerOAuthClient(discovery, baseUrl);
      }
    } catch (error) {
      if (error instanceof OAuthUnsupportedError) {
        throw new HubError(
          "connector_sign_in_unavailable",
          `${error.message} Use an access token if the service offers one.`,
        );
      }
      if (error instanceof OAuthRequestError) {
        throw new HubError("connector_sign_in_unavailable", error.message);
      }
      throw error;
    }
    const nextConfig: OAuthConfig = {
      ...registration.config,
      scope: mergeScopes(existingConfig?.scope ?? null, registration.config.scope),
      hasTokens: existingConfig?.hasTokens === true,
      needsMoreAccess:
        existingConfig?.hasTokens === true && existingConfig.needsMoreAccess === true,
    };
    const begin = await buildBeginSignIn({
      connectorId: record.id,
      deviceId,
      connectorUrl: record.url,
      baseUrl,
      config: nextConfig,
      now: Date.now(),
    });
    const encryptedVerifier = await encryptSecret(begin.encryptedVerifier, this.#masterKey());
    const nextBlob =
      registration.clientSecret || existingBlob?.accessToken
        ? {
            ...(existingBlob ?? {}),
            clientSecret: registration.clientSecret,
          }
        : null;
    const encryptedBlob = nextBlob
      ? await this.#seal(record, nextBlob)
      : null;
    this.approvals.transactionSync(() => {
      const live = this.store.getConnector(record.id);
      if (
        !live ||
        !live.oauth ||
        live.oauthGeneration !== record.oauthGeneration ||
        live.url !== expectedUrl ||
        live.url !== record.url ||
        live.authKind !== record.authKind ||
        this.store.getConnectorSecret(record.id) !== originalSecret
      ) {
        throw new HubError("connector_sign_in_changed", "The connector changed. Try again.");
      }
      this.approvals.claimAccessProof(proof, expectedChangeDigest);
      this.store.setConnectorOAuth(record.id, {
        oauthJson: serializeOAuthConfig(nextConfig),
        encryptedSecret: encryptedBlob,
        status: live.status,
        lastError: live.lastError,
      });
      this.store.createOAuthState({
        stateHash: begin.stateHash,
        bindingHash: begin.bindingHash,
        deviceId,
        connectorId: record.id,
        issuer: begin.issuer,
        generation: live.oauthGeneration,
        resource: nextConfig.resource,
        encryptedVerifier,
        redirectUri: begin.redirectUri,
        scope: begin.scope,
        createdAt: Date.now(),
        expiresAt: Date.now() + 10 * 60 * 1000,
      });
      this.store.deleteExpiredOAuthStates(Date.now());
    });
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
    if (!this.store.isDeviceActive(state.device_id)) {
      return { connectorId, outcome: "expired" };
    }
    const record = this.store.getConnector(connectorId);
    if (!record || !record.oauth || record.oauthGeneration !== state.generation) {
      return { connectorId, outcome: "expired" };
    }
    if (state.resource !== canonicalResource(record.url)) {
      return { connectorId, outcome: "error" };
    }
    const config = parseOAuthConfig(record.oauthJson);
    if (!config || config.issuer !== state.issuer || config.resource !== state.resource) {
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
    let full: OAuthTokens;
    try {
      const tokens = await exchangeAuthorizationCode({
        config,
        code: input.code,
        redirectUri: state.redirect_uri,
        codeVerifier: verifier,
        clientSecret,
      });
      full = {
        ...tokens,
        refreshToken: tokens.refreshToken,
        clientSecret,
      };
    } catch {
      // A failed new sign-in leaves the connector's existing tokens and state
      // untouched. A dead registration is dropped on the refresh path.
      return { connectorId, outcome: "error" };
    }
    const saved = await this.#saveTokens(record, config, full, state.generation);
    if (!saved) {
      await this.#revokeFreshTokens(config, full);
      return { connectorId, outcome: "expired" };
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
    const generation = this.store.bumpOAuthGeneration(id);
    this.store.deleteOAuthStates(id);
    await this.#revokeStoredTokens(record);
    const config = parseOAuthConfig(record.oauthJson);
    const blob = await this.#oauthBlob(record);
    const kept = blob?.clientSecret
      ? await this.#seal(record, { clientSecret: blob.clientSecret })
      : null;
    const saved = this.store.setConnectorOAuthIfGeneration(id, generation, {
      oauthJson: config ? serializeOAuthConfig(configWithTokens(config, false)) : null,
      encryptedSecret: kept,
      status: "untested",
      lastError: null,
      toolsSyncedAt: null,
    });
    if (saved) this.store.clearConnectorTools(id, "untested");
    return this.getConnector(id);
  }

  setBotEnabled(
    connectorId: string,
    botId: string,
    enabled: boolean,
    proof: VerifiedAccessProof | null,
    expectedChangeDigest: string | null,
  ): ApiConnector {
    this.approvals.transactionSync(() => {
      if (!this.store.getConnector(connectorId)) {
        throw new HubError("connector_not_found", `connector ${connectorId} does not exist`);
      }
      if (!this.store.botExists(botId)) {
        throw new HubError("bot_not_found", `bot ${botId} does not exist`);
      }
      const wasEnabled = this.store.isBotConnectorEnabled(connectorId, botId);
      if (enabled && !wasEnabled) {
        this.approvals.claimAccessProof(proof, expectedChangeDigest ?? "");
      }
      this.store.setBotConnectorEnabled(connectorId, botId, enabled);
    });
    return this.getConnector(connectorId);
  }

  setToolPolicy(
    connectorId: string,
    botId: string,
    toolName: string,
    policy: unknown,
    proof: VerifiedAccessProof | null,
    expectedChangeDigest: string | null,
  ): ApiConnector {
    if (policy !== "off" && policy !== "ask" && policy !== "allow") {
      throw new HubError("connector_invalid", "tool policy must be off, ask, or allow");
    }
    this.approvals.transactionSync(() => {
      if (!this.store.getConnector(connectorId)) {
        throw new HubError("connector_not_found", `connector ${connectorId} does not exist`);
      }
      if (!this.store.botExists(botId)) {
        throw new HubError("bot_not_found", `bot ${botId} does not exist`);
      }
      if (!this.store.getConnectorTool(connectorId, toolName)) {
        throw new HubError(
          "connector_tool_not_found",
          `connector tool '${toolName}' does not exist`,
        );
      }
      const currentPolicy = this.store.getBotConnectorToolPolicy(connectorId, botId, toolName);
      if (policy === "allow" && currentPolicy !== "allow") {
        this.approvals.claimAccessProof(proof, expectedChangeDigest ?? "");
      }
      this.store.setBotConnectorToolPolicy(connectorId, botId, toolName, policy);
    });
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
        (approval.decision !== "allow_once" && approval.decision !== "always_allow") ||
        approval.proofType === null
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
    // Signing in took a moment, and the approval may have been closed meanwhile.
    if (input.approvalId && !this.approvals.claimApprovalUse(input.approvalId)) {
      return {
        ok: false,
        code: "approval_required",
        error: "The connector approval was closed before it ran.",
      };
    }
    this.store.markConnectorUsed(record.id);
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
    const signInRequired = () => ({
      ok: false as const,
      code: "connector_sign_in_required",
      error: `The owner needs to sign in again to ${host} before this connector can be used. Settings > Connectors has the sign-in button.`,
    });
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
          try {
            const fresh = await this.#authFor(record, {
              forceRefresh: true,
              ...(resolved.tokens ? { rejectedToken: resolved.tokens.accessToken } : {}),
            });
            auth = fresh.auth;
            result = await run(auth);
          } catch (retryError) {
            if (retryError instanceof ConnectorClientError && retryError.status === 401) {
              await this.#markReauth(record, resolved.config, record.oauthGeneration);
              return signInRequired();
            }
            throw retryError;
          }
        } else if (
          error instanceof ConnectorClientError &&
          error.status === 403 &&
          resolved.config !== null
        ) {
          const next = addStepUpScope(resolved.config, error.challenge);
          await this.#markNeedsMoreAccess(record, next, record.oauthGeneration);
          return {
            ok: false,
            code: "connector_sign_in_required",
            error: `This tool needs more access. The owner can choose Sign in again to ${host} in Settings > Connectors; other tools keep working.`,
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
