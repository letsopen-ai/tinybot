/**
 * Browser sign-in (OAuth 2.1) for remote MCP connectors.
 *
 * Follows the current MCP authorization specification: protected-resource
 * metadata from the 401 challenge (with well-known fallbacks), authorization
 * server metadata (OAuth and OpenID discovery), Client ID Metadata Documents
 * first and Dynamic Client Registration as the fallback, authorization code
 * with PKCE S256, the resource parameter on both requests, issuer checks, and
 * short-lived single-use state.
 *
 * No general OAuth framework: this file is only the client side tinybots needs.
 * All discovered URLs pass the same public-HTTPS rules as connector addresses.
 * Tokens, refresh tokens, client secrets and PKCE verifiers are encrypted by
 * the caller with CONNECTOR_MASTER_KEY and never reach the browser or logs.
 */

import type { Env } from "../env";
import { getHub } from "../auth/session";
import { validateRemoteUrl } from "./address";
import { connectorFetch } from "./client";

const encoder = new TextEncoder();
const MAX_METADATA_BYTES = 64 * 1024;
const MAX_TOKEN_BYTES = 16 * 1024;
const DISCOVERY_TIMEOUT_MS = 6_000;
const TOKEN_TIMEOUT_MS = 10_000;

export const OAUTH_CLIENT_METADATA_PATH = "/oauth/client-metadata.json";
export const OAUTH_CALLBACK_PATH = "/oauth/callback";
// Kept from the pre-rebrand build so an OAuth sign-in already in flight during
// an upgrade still completes. It is short-lived and not a brand surface.
export const OAUTH_STATE_COOKIE = "tinybot_signin";

export class OAuthUnsupportedError extends Error {
  constructor(message = "This service is not supported yet.") {
    super(message);
    this.name = "OAuthUnsupportedError";
  }
}

export class SignInRequiredError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "SignInRequiredError";
  }
}

export class OAuthRequestError extends Error {
  readonly transient: boolean;
  constructor(message: string, transient = false) {
    super(message);
    this.name = "OAuthRequestError";
    this.transient = transient;
  }
}

export class OAuthTokenError extends OAuthRequestError {
  /** The server's OAuth error code, never shown to the owner verbatim. */
  readonly errorCode: string;
  readonly status: number;
  constructor(errorCode: string, status: number, message: string, transient = false) {
    super(message, transient);
    this.name = "OAuthTokenError";
    this.errorCode = errorCode;
    this.status = status;
  }
}

export interface OAuthConfig {
  issuer: string;
  authorizationEndpoint: string;
  tokenEndpoint: string;
  registrationEndpoint: string | null;
  revocationEndpoint: string | null;
  clientId: string;
  tokenEndpointAuthMethod: string;
  resource: string;
  scope: string | null;
  registration: "metadata" | "dynamic";
  authorizationResponseIssSupported: boolean;
  /** Redirect address this registration was made for. */
  redirectUri?: string | null;
  /** Dynamic registration secret expiry, when the server sent one. */
  clientSecretExpiresAt?: number | null;
  /** Set when tokens are stored; the API uses it to show Sign out. */
  hasTokens?: boolean;
  /** A tool asked for more scope; keep the working tokens and offer sign-in. */
  needsMoreAccess?: boolean;
}

export interface OAuthTokens {
  accessToken: string;
  refreshToken: string | null;
  tokenType: string;
  expiresAt: number | null;
  scope: string | null;
  clientSecret: string | null;
}

export interface OAuthDiscovery {
  authorizationServer: string;
  authorizationEndpoint: string;
  tokenEndpoint: string;
  registrationEndpoint: string | null;
  revocationEndpoint: string | null;
  scopesSupported: string[];
  clientMetadataDocumentSupported: boolean;
  authorizationResponseIssSupported: boolean;
  resource: string;
  scope: string | null;
}

export interface OAuthStateInput {
  stateHash: string;
  bindingHash: string;
  deviceId: string;
  connectorId: string;
  issuer: string;
  generation: number;
  resource: string | null;
  encryptedVerifier: string;
  redirectUri: string;
  scope: string | null;
  createdAt: number;
  expiresAt: number;
}

export interface BeginSignInInput {
  connectorId: string;
  deviceId: string;
  connectorUrl: string;
  baseUrl: string;
  challenge?: string | null;
  config: OAuthConfig | null;
  now: number;
}

export interface OAuthClientRegistration {
  config: OAuthConfig;
  clientSecret: string | null;
}

export interface BeginSignInResult {
  authorizationUrl: string;
  clientSecret: string | null;
  state: string;
  stateHash: string;
  binding: string;
  bindingHash: string;
  issuer: string;
  redirectUri: string;
  scope: string | null;
  encryptedVerifier: string;
  config: OAuthConfig;
}

export interface CallbackInput {
  state: string | null;
  binding: string | null;
  code: string | null;
  iss: string | null;
  error: string | null;
  errorDescription: string | null;
  now: number;
}

function base64Url(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

function randomToken(bytes = 32): string {
  return base64Url(crypto.getRandomValues(new Uint8Array(bytes)));
}

export async function sha256Base64Url(value: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", encoder.encode(value));
  return base64Url(new Uint8Array(digest));
}

export async function sha256Hex(value: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", encoder.encode(value));
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

export function canonicalResource(rawUrl: string): string {
  const url = new URL(rawUrl);
  url.hash = "";
  if (url.pathname === "/") return url.origin;
  return url.toString();
}

/** Parses a Bearer challenge. Values are always treated as untrusted data. */
export function parseBearerChallenge(header: string | null | undefined): Record<string, string> {
  if (!header) return {};
  const out: Record<string, string> = {};
  const lower = header.toLowerCase();
  let start = lower.indexOf("bearer ");
  if (start === -1) return out;
  start += "bearer ".length;
  let index = start;
  while (index < header.length) {
    while (index < header.length && /[\s,]/.test(header[index]!)) index += 1;
    const keyStart = index;
    while (index < header.length && /[A-Za-z0-9_-]/.test(header[index]!)) index += 1;
    if (index === keyStart) break;
    const key = header.slice(keyStart, index).toLowerCase();
    while (index < header.length && /\s/.test(header[index]!)) index += 1;
    if (header[index] !== "=") {
      while (index < header.length && header[index] !== ",") index += 1;
      continue;
    }
    index += 1;
    while (index < header.length && /\s/.test(header[index]!)) index += 1;
    let value = "";
    if (header[index] === '"') {
      index += 1;
      while (index < header.length) {
        const char = header[index]!;
        if (char === "\\" && index + 1 < header.length) {
          value += header[index + 1];
          index += 2;
          continue;
        }
        if (char === '"') {
          index += 1;
          break;
        }
        value += char;
        index += 1;
      }
    } else {
      const valueStart = index;
      while (index < header.length && header[index] !== ",") index += 1;
      value = header.slice(valueStart, index).trim();
    }
    if (key && value) out[key] = value;
    while (index < header.length && header[index] !== ",") index += 1;
  }
  return out;
}

function checkedHttps(raw: string, what: string): string {
  const checked = validateRemoteUrl(raw);
  if (!checked.ok) {
    throw new OAuthUnsupportedError(`${what} is not a public HTTPS address.`);
  }
  return checked.url;
}

/** Issuer identifiers are compared exactly, so keep the server's spelling. */
function checkedIssuer(raw: string): string {
  const checked = validateRemoteUrl(raw);
  if (!checked.ok) {
    throw new OAuthUnsupportedError("The sign-in server is not a public HTTPS address.");
  }
  return raw.trim();
}

async function readLimited(response: Response, maxBytes: number, what: string): Promise<string> {
  const declared = Number(response.headers.get("content-length") ?? "");
  if (Number.isFinite(declared) && declared > maxBytes) {
    throw new OAuthRequestError(`${what} is too large.`);
  }
  if (!response.body) return "";
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let total = 0;
  let text = "";
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel().catch(() => undefined);
        throw new OAuthRequestError(`${what} is too large.`);
      }
      text += decoder.decode(value, { stream: true });
    }
    text += decoder.decode();
    return text;
  } finally {
    reader.releaseLock();
  }
}

async function fetchDocument(
  url: string,
  what: string,
  options: { method?: string; headers?: Record<string, string>; body?: string; maxBytes?: number } = {},
): Promise<{ status: number; text: string; headers: Headers }> {
  const checked = checkedHttps(url, what);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), DISCOVERY_TIMEOUT_MS);
  try {
    const response = await connectorFetch()(checked, {
      method: options.method ?? "GET",
      headers: {
        accept: "application/json",
        ...(options.headers ?? {}),
      },
      ...(options.body === undefined ? {} : { body: options.body }),
      redirect: "manual",
      signal: controller.signal,
    });
    if (response.status >= 300 && response.status < 400) {
      throw new OAuthRequestError(`${what} redirected; redirects are not allowed.`);
    }
    const text = await readLimited(response, options.maxBytes ?? MAX_METADATA_BYTES, what);
    return { status: response.status, text, headers: response.headers };
  } catch (error) {
    if (error instanceof OAuthRequestError || error instanceof OAuthUnsupportedError) throw error;
    if ((error as Error).name === "AbortError") {
      throw new OAuthRequestError(`${what} took too long.`, true);
    }
    throw new OAuthRequestError(`${what} could not be reached.`, true);
  } finally {
    clearTimeout(timer);
  }
}

async function fetchJsonDocument(
  url: string,
  what: string,
): Promise<Record<string, unknown>> {
  const result = await fetchDocument(url, what);
  if (result.status < 200 || result.status >= 300) {
    const temporary =
      result.status >= 500 || result.status === 408 || result.status === 429;
    throw new OAuthRequestError(
      temporary ? `${what} could not be read. Try again.` : `${what} could not be read.`,
      temporary,
    );
  }
  try {
    const parsed: unknown = JSON.parse(result.text);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      throw new Error("not an object");
    }
    return parsed as Record<string, unknown>;
  } catch {
    throw new OAuthRequestError(`${what} was not valid JSON.`);
  }
}

function stringArray(value: unknown): string[] {
  return Array.isArray(value)
    ? value.filter((item): item is string => typeof item === "string" && item.length > 0)
    : [];
}

function asString(value: unknown): string | null {
  return typeof value === "string" && value.length > 0 ? value : null;
}

/** RFC 7591 sends client_secret_expires_at in seconds; store milliseconds. */
export function normalizeSecretExpiry(value: unknown): number | null {
  if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) return null;
  return value < 10_000_000_000 ? value * 1000 : value;
}

function wellKnownCandidates(mcpUrl: string): string[] {
  const url = new URL(mcpUrl);
  const origin = url.origin;
  const path = url.pathname.replace(/\/+$/, "");
  const out: string[] = [];
  if (path && path !== "") {
    out.push(`${origin}/.well-known/oauth-protected-resource${path}`);
  }
  out.push(`${origin}/.well-known/oauth-protected-resource`);
  return out;
}

async function protectedResourceMetadata(
  mcpUrl: string,
  challenge: Record<string, string>,
): Promise<Record<string, unknown>> {
  const fromChallenge = challenge.resource_metadata;
  if (fromChallenge) {
    return fetchJsonDocument(fromChallenge, "The service's sign-in information");
  }
  let lastError: unknown = null;
  for (const candidate of wellKnownCandidates(mcpUrl)) {
    try {
      return await fetchJsonDocument(candidate, "The service's sign-in information");
    } catch (error) {
      lastError = error;
    }
  }
  throw lastError instanceof Error
    ? lastError
    : new OAuthUnsupportedError("This service did not share how to sign in.");
}

function authorizationServerCandidates(issuer: string): string[] {
  const url = new URL(issuer);
  const origin = url.origin;
  const path = url.pathname.replace(/\/+$/, "");
  if (!path || path === "") {
    return [
      `${origin}/.well-known/oauth-authorization-server`,
      `${origin}/.well-known/openid-configuration`,
    ];
  }
  return [
    `${origin}/.well-known/oauth-authorization-server${path}`,
    `${origin}/.well-known/openid-configuration${path}`,
    `${origin}${path}/.well-known/openid-configuration`,
  ];
}

/** One unauthenticated MCP request, used only to read the 401 challenge. */
export async function fetchOAuthChallenge(connectorUrl: string): Promise<string | null> {
  const checked = checkedHttps(connectorUrl, "The connector address");
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), DISCOVERY_TIMEOUT_MS);
  try {
    const response = await connectorFetch()(checked, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "initialize",
        params: {
          protocolVersion: "2025-03-26",
          capabilities: {},
          clientInfo: { name: "tinybots", version: "0.1.0" },
        },
      }),
      redirect: "manual",
      signal: controller.signal,
    });
    if (response.status >= 300 && response.status < 400) {
      throw new OAuthRequestError("The connector address redirected; redirects are not allowed.");
    }
    return response.headers.get("www-authenticate");
  } catch (error) {
    if (error instanceof OAuthRequestError) throw error;
    if ((error as Error).name === "AbortError") {
      throw new OAuthRequestError("The connector address took too long.", true);
    }
    throw new OAuthRequestError("The connector address could not be reached.", true);
  } finally {
    clearTimeout(timer);
  }
}

export async function discoverOAuth(input: {
  connectorUrl: string;
  challenge?: string | null;
}): Promise<OAuthDiscovery> {
  const params = parseBearerChallenge(input.challenge);
  const resource = canonicalResource(input.connectorUrl);
  const prm = await protectedResourceMetadata(input.connectorUrl, params);
  const declaredResource = asString(prm.resource);
  if (declaredResource) {
    let declared: string;
    try {
      declared = canonicalResource(declaredResource);
    } catch {
      throw new OAuthUnsupportedError("This service named an invalid sign-in resource.");
    }
    if (declared !== resource) {
      throw new OAuthUnsupportedError(
        "This service's sign-in information does not match the connector address.",
      );
    }
  }
  const servers = stringArray(prm.authorization_servers).map((item) => checkedIssuer(item));
  const issuer = servers[0];
  if (!issuer) {
    throw new OAuthUnsupportedError("This service did not name a sign-in server.");
  }

  let metadata: Record<string, unknown> | null = null;
  let lastError: unknown = null;
  let definitive: OAuthRequestError | null = null;
  let temporary = false;
  for (const candidate of authorizationServerCandidates(issuer)) {
    try {
      const document = await fetchJsonDocument(candidate, "The sign-in server information");
      if (document.issuer !== issuer) continue;
      metadata = document;
      break;
    } catch (error) {
      lastError = error;
      if (error instanceof OAuthRequestError && error.transient) {
        temporary = true;
      }
      if (
        error instanceof OAuthRequestError &&
        /too large|took too long|could not be reached|redirected/.test(error.message)
      ) {
        definitive = error;
        break;
      }
      // Try the next well-known form the spec requires.
    }
  }
  if (!metadata) {
    if (definitive) throw definitive;
    void lastError;
    if (temporary) {
      throw new OAuthRequestError(
        "The sign-in server could not be reached. Try again.",
        true,
      );
    }
    throw new OAuthUnsupportedError("This service did not share how to sign in.");
  }

  const authorizationEndpoint = checkedHttps(
    asString(metadata.authorization_endpoint) ?? "",
    "The sign-in address",
  );
  const tokenEndpoint = checkedHttps(
    asString(metadata.token_endpoint) ?? "",
    "The token address",
  );
  const registrationEndpoint = asString(metadata.registration_endpoint);
  const revocationEndpoint = asString(metadata.revocation_endpoint);

  const pkce = stringArray(metadata.code_challenge_methods_supported);
  if (!pkce.includes("S256")) {
    throw new OAuthUnsupportedError("This service cannot use the secure sign-in tinybots needs.");
  }

  const prmScopes = stringArray(prm.scopes_supported);
  const asScopes = stringArray(metadata.scopes_supported);
  const challengeScope = asString(params.scope);
  let scope = challengeScope ?? (prmScopes.length > 0 ? prmScopes.join(" ") : null);
  if (scope && asScopes.includes("offline_access") && !scope.split(/\s+/).includes("offline_access")) {
    scope = `${scope} offline_access`;
  }

  return {
    authorizationServer: issuer,
    authorizationEndpoint,
    tokenEndpoint,
    registrationEndpoint: registrationEndpoint
      ? checkedHttps(registrationEndpoint, "The registration address")
      : null,
    revocationEndpoint: revocationEndpoint
      ? checkedHttps(revocationEndpoint, "The sign-out address")
      : null,
    scopesSupported: asScopes,
    clientMetadataDocumentSupported: metadata.client_id_metadata_document_supported === true,
    authorizationResponseIssSupported:
      metadata.authorization_response_iss_parameter_supported === true,
    resource,
    scope,
  };
}

function clientMetadataUrl(baseUrl: string): string {
  return `${baseUrl.replace(/\/+$/, "")}${OAUTH_CLIENT_METADATA_PATH}`;
}

export function callbackUrl(baseUrl: string): string {
  return `${baseUrl.replace(/\/+$/, "")}${OAUTH_CALLBACK_PATH}`;
}

export async function registerOAuthClient(
  discovery: OAuthDiscovery,
  baseUrl: string,
): Promise<OAuthClientRegistration> {
  const redirectUri = callbackUrl(baseUrl);
  if (discovery.clientMetadataDocumentSupported) {
    return {
      config: {
        issuer: discovery.authorizationServer,
        authorizationEndpoint: discovery.authorizationEndpoint,
        tokenEndpoint: discovery.tokenEndpoint,
        registrationEndpoint: discovery.registrationEndpoint,
        revocationEndpoint: discovery.revocationEndpoint,
        clientId: clientMetadataUrl(baseUrl),
        tokenEndpointAuthMethod: "none",
        resource: discovery.resource,
        scope: discovery.scope,
        registration: "metadata",
        authorizationResponseIssSupported: discovery.authorizationResponseIssSupported,
        redirectUri,
        clientSecretExpiresAt: null,
      },
      clientSecret: null,
    };
  }
  if (!discovery.registrationEndpoint) {
    throw new OAuthUnsupportedError("This service is not supported yet.");
  }
  const result = await fetchDocument(discovery.registrationEndpoint, "The client registration", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      client_name: "tinybots",
      client_uri: baseUrl,
      redirect_uris: [redirectUri],
      grant_types: ["authorization_code", "refresh_token"],
      response_types: ["code"],
      token_endpoint_auth_method: "none",
      application_type: "web",
    }),
  });
  if (result.status < 200 || result.status >= 300) {
    throw new OAuthUnsupportedError("This service is not supported yet.");
  }
  let body: Record<string, unknown>;
  try {
    const parsed: unknown = JSON.parse(result.text);
    body = parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : {};
  } catch {
    throw new OAuthUnsupportedError("This service is not supported yet.");
  }
  const clientId = asString(body.client_id);
  if (!clientId) {
    throw new OAuthUnsupportedError("This service is not supported yet.");
  }
  const method = asString(body.token_endpoint_auth_method) ?? "none";
  return {
    config: {
      issuer: discovery.authorizationServer,
      authorizationEndpoint: discovery.authorizationEndpoint,
      tokenEndpoint: discovery.tokenEndpoint,
      registrationEndpoint: discovery.registrationEndpoint,
      revocationEndpoint: discovery.revocationEndpoint,
      clientId,
      tokenEndpointAuthMethod: method,
      resource: discovery.resource,
      scope: discovery.scope,
      registration: "dynamic",
      authorizationResponseIssSupported: discovery.authorizationResponseIssSupported,
      redirectUri,
      clientSecretExpiresAt: normalizeSecretExpiry(body.client_secret_expires_at),
    },
    clientSecret: asString(body.client_secret),
  };
}

export function parseOAuthConfig(raw: string | null): OAuthConfig | null {
  if (!raw) return null;
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
    const value = parsed as Record<string, unknown>;
    const issuer = asString(value.issuer);
    const authorizationEndpoint = asString(value.authorizationEndpoint);
    const tokenEndpoint = asString(value.tokenEndpoint);
    const clientId = asString(value.clientId);
    const resource = asString(value.resource);
    const registration = value.registration === "dynamic" ? "dynamic" : "metadata";
    if (!issuer || !authorizationEndpoint || !tokenEndpoint || !clientId || !resource) return null;
    return {
      issuer,
      authorizationEndpoint,
      tokenEndpoint,
      registrationEndpoint: asString(value.registrationEndpoint),
      revocationEndpoint: asString(value.revocationEndpoint),
      clientId,
      tokenEndpointAuthMethod: asString(value.tokenEndpointAuthMethod) ?? "none",
      resource,
      scope: asString(value.scope),
      registration,
      authorizationResponseIssSupported: value.authorizationResponseIssSupported === true,
      redirectUri: asString(value.redirectUri),
      clientSecretExpiresAt: normalizeSecretExpiry(value.clientSecretExpiresAt),
      hasTokens: value.hasTokens === true,
      needsMoreAccess: value.needsMoreAccess === true,
    };
  } catch {
    return null;
  }
}

export function serializeOAuthConfig(config: OAuthConfig): string {
  return JSON.stringify(config);
}

export function mergeScopes(left: string | null, right: string | null): string | null {
  const parts = new Set<string>();
  for (const scope of [left, right]) {
    if (!scope) continue;
    for (const item of scope.split(/\s+/)) if (item) parts.add(item);
  }
  return parts.size > 0 ? [...parts].join(" ") : null;
}

export function addStepUpScope(config: OAuthConfig, challenge: string | null | undefined): OAuthConfig {
  const params = parseBearerChallenge(challenge);
  const extra = asString(params.scope);
  if (!extra) return config;
  return { ...config, scope: mergeScopes(config.scope, extra) };
}

export function authorizationUrl(
  config: OAuthConfig,
  input: { state: string; redirectUri: string; codeChallenge: string },
): string {
  const endpoint = checkedHttps(config.authorizationEndpoint, "The sign-in address");
  const url = new URL(endpoint);
  url.searchParams.set("response_type", "code");
  url.searchParams.set("client_id", config.clientId);
  url.searchParams.set("redirect_uri", input.redirectUri);
  url.searchParams.set("state", input.state);
  url.searchParams.set("code_challenge", input.codeChallenge);
  url.searchParams.set("code_challenge_method", "S256");
  url.searchParams.set("resource", config.resource);
  if (config.scope) url.searchParams.set("scope", config.scope);
  return url.toString();
}

export interface TokenRequestResult {
  accessToken: string;
  refreshToken: string | null;
  tokenType: string;
  expiresAt: number | null;
  scope: string | null;
}

function tokenRequestBody(config: OAuthConfig, fields: Record<string, string>): URLSearchParams {
  const body = new URLSearchParams(fields);
  body.set("client_id", config.clientId);
  body.set("resource", config.resource);
  return body;
}

function tokenHeaders(): Record<string, string> {
  const headers: Record<string, string> = {
    "content-type": "application/x-www-form-urlencoded",
    accept: "application/json",
  };
  return headers;
}

function formEncode(value: string): string {
  return new URLSearchParams({ value }).toString().slice("value=".length);
}

async function tokenRequest(
  config: OAuthConfig,
  fields: Record<string, string>,
  clientSecret: string | null,
): Promise<
  | { ok: true; tokens: TokenRequestResult }
  | { ok: false; errorCode: string; status: number; message: string }
> {
  const url = checkedHttps(config.tokenEndpoint, "The token address");
  const body = tokenRequestBody(config, fields);
  const headers = tokenHeaders();
  if (clientSecret) {
    if (config.tokenEndpointAuthMethod === "client_secret_basic") {
      headers.authorization = `Basic ${btoa(`${formEncode(config.clientId)}:${formEncode(clientSecret)}`)}`;
    } else {
      body.set("client_secret", clientSecret);
    }
  }
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TOKEN_TIMEOUT_MS);
  try {
    const response = await connectorFetch()(url, {
      method: "POST",
      headers,
      body: body.toString(),
      redirect: "manual",
      signal: controller.signal,
    });
    if (response.status >= 300 && response.status < 400) {
      return {
        ok: false,
        errorCode: "redirect",
        status: response.status,
        message: "The sign-in server redirected the token request.",
      };
    }
    const text = await readLimited(response, MAX_TOKEN_BYTES, "The sign-in answer");
    if (response.status < 200 || response.status >= 300) {
      let errorCode = "";
      try {
        const parsed: unknown = JSON.parse(text);
        if (parsed && typeof parsed === "object") {
          errorCode = String((parsed as Record<string, unknown>).error ?? "");
        }
      } catch {
        // Unreadable error bodies are not shown to the owner.
      }
      return {
        ok: false,
        errorCode: errorCode || "token_error",
        status: response.status,
        message: "The sign-in server did not accept the request. Try again.",
      };
    }
    let parsed: Record<string, unknown>;
    try {
      const value: unknown = JSON.parse(text);
      parsed = value && typeof value === "object" && !Array.isArray(value)
        ? (value as Record<string, unknown>)
        : {};
    } catch {
      return {
        ok: false,
        errorCode: "invalid_response",
        status: response.status,
        message: "The sign-in server sent an invalid answer.",
      };
    }
    const accessToken = asString(parsed.access_token);
    if (!accessToken) {
      return {
        ok: false,
        errorCode: "invalid_response",
        status: response.status,
        message: "The sign-in server sent no access token.",
      };
    }
    const tokenType = asString(parsed.token_type) ?? "Bearer";
    if (tokenType.toLowerCase() !== "bearer") {
      return {
        ok: false,
        errorCode: "invalid_token_type",
        status: response.status,
        message: "The sign-in server sent an access token tinybots cannot use.",
      };
    }
    let expiresIn: number | null = null;
    if (typeof parsed.expires_in === "number") {
      expiresIn = parsed.expires_in;
    } else if (typeof parsed.expires_in === "string" && parsed.expires_in.trim() !== "") {
      const parsedNumber = Number(parsed.expires_in);
      if (Number.isFinite(parsedNumber)) expiresIn = parsedNumber;
    }
    if (expiresIn !== null && expiresIn < 0) expiresIn = 0;
    return {
      ok: true,
      tokens: {
        accessToken,
        refreshToken: asString(parsed.refresh_token),
        tokenType: "Bearer",
        expiresAt: expiresIn === null ? null : Date.now() + expiresIn * 1000,
        scope: asString(parsed.scope),
      },
    };
  } catch (error) {
    if ((error as Error).name === "AbortError") {
      return {
        ok: false,
        errorCode: "timeout",
        status: 0,
        message: "The sign-in server took too long.",
      };
    }
    return {
      ok: false,
      errorCode: "unreachable",
      status: 0,
      message: "The sign-in server could not be reached.",
    };
  } finally {
    clearTimeout(timer);
  }
}

export async function exchangeAuthorizationCode(input: {
  config: OAuthConfig;
  code: string;
  redirectUri: string;
  codeVerifier: string;
  clientSecret: string | null;
}): Promise<TokenRequestResult> {
  const result = await tokenRequest(
    input.config,
    {
      grant_type: "authorization_code",
      code: input.code,
      redirect_uri: input.redirectUri,
      code_verifier: input.codeVerifier,
    },
    input.clientSecret,
  );
  if (!result.ok) {
    throw new OAuthTokenError(result.errorCode, result.status, result.message, result.status === 0);
  }
  return result.tokens;
}

export async function refreshOAuthTokens(input: {
  config: OAuthConfig;
  refreshToken: string;
  clientSecret: string | null;
}): Promise<TokenRequestResult> {
  const result = await tokenRequest(
    input.config,
    {
      grant_type: "refresh_token",
      refresh_token: input.refreshToken,
    },
    input.clientSecret,
  );
  if (!result.ok) {
    throw new OAuthTokenError(result.errorCode, result.status, result.message, result.status === 0);
  }
  return result.tokens;
}

/** Best-effort revocation, bounded to a short timeout and never fatal. */
export async function revokeOAuthToken(input: {
  config: OAuthConfig;
  token: string;
  tokenTypeHint: "access_token" | "refresh_token";
  clientSecret: string | null;
}): Promise<void> {
  if (!input.config.revocationEndpoint) return;
  try {
    const url = checkedHttps(input.config.revocationEndpoint, "The sign-out address");
    const body = new URLSearchParams({
      token: input.token,
      token_type_hint: input.tokenTypeHint,
      client_id: input.config.clientId,
    });
    const headers: Record<string, string> = {
      "content-type": "application/x-www-form-urlencoded",
      accept: "application/json",
    };
    if (input.clientSecret) {
      if (input.config.tokenEndpointAuthMethod === "client_secret_basic") {
        headers.authorization = `Basic ${btoa(`${formEncode(input.config.clientId)}:${formEncode(input.clientSecret)}`)}`;
      } else {
        body.set("client_secret", input.clientSecret);
      }
    }
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 3_000);
    try {
      await connectorFetch()(url, {
        method: "POST",
        headers,
        body: body.toString(),
        redirect: "manual",
        signal: controller.signal,
      });
    } finally {
      clearTimeout(timer);
    }
  } catch {
    // Revocation is best effort; local tokens are deleted regardless.
  }
}

export async function buildBeginSignIn(
  input: BeginSignInInput,
): Promise<BeginSignInResult> {
  let config = input.config;
  let clientSecret: string | null = null;
  if (!config) {
    const discovery = await discoverOAuth({
      connectorUrl: input.connectorUrl,
      challenge: input.challenge,
    });
    const registration = await registerOAuthClient(discovery, input.baseUrl);
    config = registration.config;
    clientSecret = registration.clientSecret;
  }
  config = {
    ...config,
    issuer: config.issuer,
    resource: canonicalResource(input.connectorUrl),
  };
  const state = randomToken(32);
  const binding = randomToken(32);
  const verifier = randomToken(48);
  const codeChallenge = await sha256Base64Url(verifier);
  const redirectUri = callbackUrl(input.baseUrl);
  return {
    authorizationUrl: authorizationUrl(config, { state, redirectUri, codeChallenge }),
    clientSecret,
    state,
    stateHash: await sha256Hex(state),
    binding,
    bindingHash: await sha256Hex(binding),
    issuer: config.issuer,
    redirectUri,
    scope: config.scope,
    encryptedVerifier: verifier,
    config,
  };
}

export function stateCookie(state: string): string {
  return `${OAUTH_STATE_COOKIE}=${state}; Path=/oauth; Max-Age=600; HttpOnly; Secure; SameSite=Lax`;
}

export function clearStateCookie(): string {
  return `${OAUTH_STATE_COOKIE}=; Path=/oauth; Max-Age=0; HttpOnly; Secure; SameSite=Lax`;
}

export function readStateCookie(request: Request): string | null {
  const header = request.headers.get("cookie");
  if (!header) return null;
  for (const part of header.split(";")) {
    const index = part.indexOf("=");
    if (index === -1) continue;
    if (part.slice(0, index).trim() === OAUTH_STATE_COOKIE) {
      return part.slice(index + 1).trim();
    }
  }
  return null;
}

export function publicOrigin(request: Request, env: Env): string {
  const host = (env.PUBLIC_HOST ?? "").trim();
  if (host) return `https://${host}`;
  return new URL(request.url).origin;
}

export function clientMetadataDocument(origin: string): Record<string, unknown> {
  const base = origin.replace(/\/+$/, "");
  return {
    client_id: `${base}${OAUTH_CLIENT_METADATA_PATH}`,
    client_name: "tinybots",
    client_uri: base,
    redirect_uris: [`${base}${OAUTH_CALLBACK_PATH}`],
    grant_types: ["authorization_code", "refresh_token"],
    response_types: ["code"],
    token_endpoint_auth_method: "none",
  };
}

function redirectResponse(location: string, extraHeaders: Record<string, string> = {}): Response {
  return new Response(null, {
    status: 302,
    headers: {
      location,
      "cache-control": "no-store",
      "referrer-policy": "no-referrer",
      ...extraHeaders,
    },
  });
}

/**
 * Public routes that the authorization server and the browser must reach
 * without the device cookie. The callback authenticates the pending sign-in
 * with its single-use state and the short-lived Lax binding cookie, never with
 * the Strict device cookie (which a cross-site return would not send).
 */
export async function handleOAuthPublic(request: Request, env: Env): Promise<Response | null> {
  const url = new URL(request.url);
  if (url.pathname === OAUTH_CLIENT_METADATA_PATH) {
    if (request.method !== "GET" && request.method !== "HEAD") {
      return new Response("Method Not Allowed", { status: 405, headers: { allow: "GET, HEAD" } });
    }
    const body = JSON.stringify(clientMetadataDocument(publicOrigin(request, env)));
    return new Response(request.method === "HEAD" ? null : body, {
      status: 200,
      headers: {
        "content-type": "application/json; charset=utf-8",
        "cache-control": "public, max-age=300",
      },
    });
  }
  if (url.pathname !== OAUTH_CALLBACK_PATH) return null;
  if (request.method !== "GET") {
    return new Response("Method Not Allowed", { status: 405, headers: { allow: "GET" } });
  }

  const hub = getHub(env);
  let result: { connectorId: string | null; outcome: string };
  try {
    result = await hub.completeConnectorSignIn({
      state: url.searchParams.get("state"),
      binding: readStateCookie(request),
      code: url.searchParams.get("code"),
      iss: url.searchParams.get("iss"),
      error: url.searchParams.get("error"),
      errorDescription: url.searchParams.get("error_description"),
      baseUrl: publicOrigin(request, env),
      now: Date.now(),
    });
  } catch {
    result = { connectorId: null, outcome: "expired" };
  }
  const params = new URLSearchParams();
  if (result.connectorId) params.set("connector", result.connectorId);
  params.set("signin", result.outcome);
  return redirectResponse(`/?${params.toString()}`, {
    "set-cookie": clearStateCookie(),
  });
}
