import { env, createExecutionContext, runInDurableObject } from "cloudflare:test";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { ApiConnector } from "@tinybots/protocol";
import { handleApi } from "../src/api/index";
import { setConnectorFetchForTests } from "../src/connectors/client";
import {
  discoverOAuth,
  handleOAuthPublic,
} from "../src/connectors/oauth";
import { createExportResponse } from "../src/export/index";
import { decryptSecret, encryptSecret } from "../src/models/crypto";
import type { HubDO } from "../src/hub-do";
import { hubStub, realAccessProof } from "./helpers";
import { envWithHost } from "./approval-helpers";

const MASTER = ["test", "connector", "master", "key"].join("-");

interface IssuedCode {
  challenge: string;
  redirectUri: string;
  clientId: string;
  resource: string;
  scope: string | null;
}

class FakeOAuthServer {
  readonly mcpUrl = "https://mcp.example.test/mcp";
  readonly prmUrl = "https://mcp.example.test/.well-known/oauth-protected-resource";
  readonly issuer = "https://auth.example.test";
  readonly metadataUrl = `${this.issuer}/.well-known/oauth-authorization-server`;
  readonly authorizeUrl = `${this.issuer}/authorize`;
  readonly tokenUrl = `${this.issuer}/token`;
  readonly registerUrl = `${this.issuer}/register`;
  readonly revokeUrl = `${this.issuer}/revoke`;

  useCimd = true;
  includeRegistration = true;
  dcrSecret: string | null = null;
  dcrAuthMethod: "client_secret_post" | "client_secret_basic" = "client_secret_post";
  pkce = ["S256"];
  prmRedirect = false;
  metadataDelayMs = 0;
  metadataBodySize = 0;
  authorizationServers = [this.issuer];
  authorizationEndpoint: string | null = null;
  prmResource: string | null = this.mcpUrl;
  rejectAccess = false;
  rejectAccessValue: string | null = null;
  mcpRejectDelayMs = 0;
  rejectDelayQueue: number[] = [];
  rejectGrant = false;
  expiresIn: number | string = 3600;
  prmScopes = ["tools.read", "tools.write"];
  tokenType = "Bearer";
  tokenError: { code: string; status: number } | null = null;
  tokenDelayMs = 0;
  refreshDelayMs = 0;
  refreshError: { code: string; status: number } | null = null;
  registrationSecretExpiresAt: number | null = null;
  forbidTool: string | null = null;
  plain403 = false;
  oauthRequired = true;
  metadataCalls = 0;
  authorizationRequests: string[] = [];
  tokenRequests: URLSearchParams[] = [];

  accessToken = "access-initial";
  refreshToken = "refresh-initial";
  tokenCounter = 0;
  refreshRequests = 0;
  refreshTokensUsed: string[] = [];
  registrationCalls = 0;
  revokeCalls: Array<{ token: string; hint: string }> = [];
  tokenClientSecrets: Array<string | null> = [];
  basicAuthHeaders: Array<string | null> = [];
  mcpCalls: Array<{ name: string; args: Record<string, unknown> }> = [];
  codes = new Map<string, IssuedCode>();

  issueCode(input: IssuedCode): string {
    const code = `code_${this.codes.size + 1}`;
    this.codes.set(code, input);
    return code;
  }

  resetCounters(): void {
    this.refreshRequests = 0;
    this.refreshTokensUsed = [];
    this.mcpCalls = [];
  }

  fetch: typeof fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
    if (init?.signal?.aborted) throw new DOMException("Aborted", "AbortError");
    const request = input instanceof Request ? input : null;
    const rawUrl = request ? request.url : String(input);
    const url = new URL(rawUrl);
    const method = init?.method ?? request?.method ?? "GET";
    const headers = new Headers(init?.headers ?? request?.headers);
    const body = init?.body !== undefined ? String(init.body) : undefined;
    if (url.origin === "https://mcp.example.test") {
      if (url.pathname === "/.well-known/oauth-protected-resource") {
        if (this.prmRedirect) {
          return new Response(null, { status: 302, headers: { location: "https://evil.test/meta" } });
        }
        return Response.json({
          ...(this.prmResource === null ? {} : { resource: this.prmResource }),
          authorization_servers: this.authorizationServers,
          scopes_supported: this.prmScopes,
        });
      }
      if (url.pathname === "/mcp") return this.#mcp(headers, body, true);
      if (url.pathname === "/mcp-alt") return this.#mcp(headers, body, this.oauthRequired);
    }
    if (url.origin === this.issuer) {
      if (url.pathname === "/.well-known/oauth-authorization-server") {
        this.metadataCalls += 1;
        if (this.metadataDelayMs > 0) {
          await new Promise<void>((resolve, reject) => {
            const timer = setTimeout(resolve, this.metadataDelayMs);
            init?.signal?.addEventListener(
              "abort",
              () => {
                clearTimeout(timer);
                reject(new DOMException("Aborted", "AbortError"));
              },
              { once: true },
            );
          });
        }
        if (this.metadataBodySize > 0) {
          return new Response("x".repeat(this.metadataBodySize), {
            headers: { "content-type": "application/json" },
          });
        }
        return Response.json({
          issuer: this.issuer,
          authorization_endpoint: this.authorizationEndpoint ?? this.authorizeUrl,
          token_endpoint: this.tokenUrl,
          ...(this.includeRegistration ? { registration_endpoint: this.registerUrl } : {}),
          revocation_endpoint: this.revokeUrl,
          code_challenge_methods_supported: this.pkce,
          client_id_metadata_document_supported: this.useCimd,
          authorization_response_iss_parameter_supported: true,
          scopes_supported: ["tools.read", "tools.write", "offline_access"],
        });
      }
      if (url.pathname === "/register" && method === "POST") {
        this.registrationCalls += 1;
        return Response.json({
          client_id: "dynamic-client",
          token_endpoint_auth_method: this.dcrSecret ? this.dcrAuthMethod : "none",
          ...(this.dcrSecret ? { client_secret: this.dcrSecret } : {}),
          ...(this.registrationSecretExpiresAt !== null
            ? { client_secret_expires_at: this.registrationSecretExpiresAt }
            : {}),
        });
      }
      if (url.pathname === "/token" && method === "POST") {
        return this.#token(new URLSearchParams(body ?? ""), headers);
      }
      if (url.pathname === "/revoke" && method === "POST") {
        const params = new URLSearchParams(body ?? "");
        this.revokeCalls.push({
          token: params.get("token") ?? "",
          hint: params.get("token_type_hint") ?? "",
        });
        return new Response(null, { status: 200 });
      }
    }
    return new Response("not found", { status: 404 });
  };

  #mcp(headers: Headers, body: string | undefined, requiresOAuth: boolean): Response {
    const authorization = headers.get("authorization");
    if (requiresOAuth && (
      this.rejectAccess ||
      (this.rejectAccessValue !== null && authorization === `Bearer ${this.rejectAccessValue}`) ||
      authorization !== `Bearer ${this.accessToken}`)
    ) {
      const rejectDelay = this.rejectDelayQueue.shift() ?? this.mcpRejectDelayMs;
      if (rejectDelay > 0) {
        return new Promise<Response>((resolve) => {
          setTimeout(
            () =>
              resolve(
                Response.json(
                  { error: "invalid_token" },
                  {
                    status: 401,
                    headers: {
                      "www-authenticate": `Bearer resource_metadata="${this.prmUrl}", scope="tools.read"`,
                    },
                  },
                ),
              ),
            rejectDelay,
          );
        }) as unknown as Response;
      }
      return Response.json(
        { error: "invalid_token" },
        {
          status: 401,
          headers: {
            "www-authenticate": `Bearer resource_metadata="${this.prmUrl}", scope="tools.read"`,
          },
        },
      );
    }
    const payload = JSON.parse(body ?? "{}") as {
      id?: number;
      method?: string;
      params?: Record<string, unknown>;
    };
    if (payload.method === "initialize") {
      return Response.json({
        jsonrpc: "2.0",
        id: payload.id,
        result: {
          protocolVersion: "2025-03-26",
          capabilities: { tools: {} },
          serverInfo: { name: "fake-oauth-mcp", version: "1.0.0" },
        },
      });
    }
    if (payload.method === "notifications/initialized") {
      return new Response(null, { status: 202 });
    }
    if (payload.method === "tools/list") {
      return Response.json({
        jsonrpc: "2.0",
        id: payload.id,
        result: {
          tools: [
            { name: "search", description: "Search", annotations: { readOnlyHint: true } },
            { name: "write_note", description: "Write", annotations: { readOnlyHint: false } },
          ],
        },
      });
    }
    if (payload.method === "tools/call") {
      const name = String(payload.params?.name ?? "");
      if (this.plain403 || (this.forbidTool && name === this.forbidTool)) {
        return Response.json(
          { error: "forbidden" },
          {
            status: 403,
            headers: {
              "www-authenticate": this.plain403
                ? "Bearer"
                : `Bearer error="insufficient_scope", scope="tools.write", resource_metadata="${this.prmUrl}"`,
            },
          },
        );
      }
      const args =
        payload.params?.arguments && typeof payload.params.arguments === "object"
          ? (payload.params.arguments as Record<string, unknown>)
          : {};
      this.mcpCalls.push({ name, args });
      return Response.json({
        jsonrpc: "2.0",
        id: payload.id,
        result: { content: [{ type: "text", text: `ran ${name}` }] },
      });
    }
    return Response.json(
      { jsonrpc: "2.0", id: payload.id, error: { code: -32601, message: "method not found" } },
      { status: 200 },
    );
  }

  async #token(params: URLSearchParams, headers: Headers): Promise<Response> {
    this.tokenRequests.push(params);
    this.basicAuthHeaders.push(headers.get("authorization"));
    if (this.tokenDelayMs > 0) {
      await new Promise((resolve) => setTimeout(resolve, this.tokenDelayMs));
    }
    if (params.get("grant_type") === "refresh_token") {
      if (this.refreshDelayMs > 0) {
        await new Promise((resolve) => setTimeout(resolve, this.refreshDelayMs));
      }
      if (this.refreshError) {
        return Response.json(
          { error: this.refreshError.code },
          { status: this.refreshError.status },
        );
      }
    }
    this.tokenClientSecrets.push(params.get("client_secret"));
    if (this.dcrSecret && this.dcrAuthMethod === "client_secret_basic") {
      const form = (value: string) => new URLSearchParams({ value }).toString().slice("value=".length);
      const expected = `Basic ${btoa(`${form("dynamic-client")}:${form(this.dcrSecret)}`)}`;
      if (headers.get("authorization") !== expected) {
        return Response.json({ error: "invalid_client" }, { status: 401 });
      }
    }
    if (this.tokenError) {
      return Response.json(
        { error: this.tokenError.code },
        { status: this.tokenError.status },
      );
    }
    if (
      this.dcrSecret &&
      this.dcrAuthMethod === "client_secret_post" &&
      params.get("client_secret") !== this.dcrSecret
    ) {
      return Response.json({ error: "invalid_client" }, { status: 400 });
    }
    const grant = params.get("grant_type");
    if (params.get("resource") !== this.mcpUrl) {
      return Response.json({ error: "invalid_target" }, { status: 400 });
    }
    if (grant === "authorization_code") {
      const code = this.codes.get(params.get("code") ?? "");
      if (!code) return Response.json({ error: "invalid_grant" }, { status: 400 });
      this.codes.delete(params.get("code") ?? "");
      if (params.get("client_id") !== code.clientId) {
        return Response.json({ error: "invalid_client" }, { status: 400 });
      }
      if (params.get("redirect_uri") !== code.redirectUri) {
        return Response.json({ error: "invalid_grant" }, { status: 400 });
      }
      const verifier = params.get("code_verifier") ?? "";
      const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier));
      const challenge = btoa(String.fromCharCode(...new Uint8Array(digest)))
        .replace(/\+/g, "-")
        .replace(/\//g, "_")
        .replace(/=+$/g, "");
      if (challenge !== code.challenge) {
        return Response.json({ error: "invalid_grant" }, { status: 400 });
      }
      this.tokenCounter += 1;
      this.accessToken = `access-${this.tokenCounter}`;
      this.refreshToken = `refresh-${this.tokenCounter}`;
      return Response.json({
        access_token: this.accessToken,
        refresh_token: this.refreshToken,
        token_type: this.tokenType,
        expires_in: this.expiresIn,
        scope: code.scope,
      });
    }
    if (grant === "refresh_token") {
      this.refreshRequests += 1;
      const used = params.get("refresh_token") ?? "";
      this.refreshTokensUsed.push(used);
      if (this.rejectGrant || used !== this.refreshToken) {
        return Response.json({ error: "invalid_grant" }, { status: 400 });
      }
      this.tokenCounter += 1;
      this.accessToken = `access-${this.tokenCounter}`;
      this.refreshToken = `refresh-${this.tokenCounter}`;
      return Response.json({
        access_token: this.accessToken,
        refresh_token: this.refreshToken,
        token_type: this.tokenType,
        expires_in: this.expiresIn,
      });
    }
    return Response.json({ error: "unsupported_grant_type" }, { status: 400 });
  }
}

function nextId(prefix: string): string {
  return `${prefix}_${Math.random().toString(36).slice(2, 10)}`;
}

async function signInWithPasskey(
  hub: ReturnType<typeof hubStub>,
  id: string,
  baseUrl: string,
  deviceId = "dev_oauth",
): Promise<{ authorizationUrl: string; setCookie: string }> {
  const auth = await realAccessProof(
    hub,
    { kind: "connector-sign-in", connectorId: id },
    { deviceId },
  );
  const outcome = await hub.beginConnectorSignIn(id, auth, baseUrl);
  if (!outcome.ok) throw new Error(`beginConnectorSignIn failed: ${outcome.code} ${outcome.error}`);
  return outcome.result;
}

async function enableBotWithPasskey(
  hub: ReturnType<typeof hubStub>,
  connectorId: string,
  botId: string,
): Promise<void> {
  const auth = await realAccessProof(
    hub,
    { kind: "connector-bot-enable", connectorId, botId },
    { deviceId: "dev_oauth" },
  );
  const outcome = await hub.setConnectorBotEnabled(connectorId, botId, true, auth);
  if (!outcome.ok) throw new Error(`setConnectorBotEnabled failed: ${outcome.code} ${outcome.error}`);
}

async function allowToolWithPasskey(
  hub: ReturnType<typeof hubStub>,
  connectorId: string,
  botId: string,
  toolName: string,
): Promise<void> {
  const auth = await realAccessProof(
    hub,
    { kind: "connector-tool-policy", connectorId, botId, toolName },
    { deviceId: "dev_oauth" },
  );
  const outcome = await hub.setConnectorToolPolicy(connectorId, botId, toolName, "allow", auth);
  if (!outcome.ok) throw new Error(`setConnectorToolPolicy failed: ${outcome.code} ${outcome.error}`);
}

async function api(path: string, init: RequestInit = {}): Promise<Response> {
  const method = (init.method ?? "GET").toUpperCase();
  let body = init.body;
  if (typeof body === "string") {
    try {
      const parsed = JSON.parse(body) as unknown;
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed) && !("proof" in parsed)) {
        const obj = parsed as Record<string, unknown>;
        let change: Record<string, unknown> | null = null;
        if (path === "/api/connectors" && method === "POST") {
          change = { kind: "connector-create", ...obj };
        } else {
          const update = /^\/api\/connectors\/([^/]+)$/.exec(path);
          if (update && (method === "PATCH" || method === "PUT")) {
            change = { kind: "connector-update", connectorId: decodeURIComponent(update[1]!), ...obj };
          }
        }
        if (change) {
          const { proof } = await realAccessProof(hubStub("hub"), change, { deviceId: "dev_oauth" });
          if (proof) body = JSON.stringify({ ...obj, proof });
        }
      }
    } catch {
      // Let the route reject invalid requests itself.
    }
  }
  const request = new Request(`https://tinybot.test${path}`, {
    ...init,
    ...(body !== undefined ? { body } : {}),
    headers: { "content-type": "application/json", ...(init.headers ?? {}) },
  });
  return handleApi(request, envWithHost("tinybot.test"), createExecutionContext(), {
    deviceId: "dev_oauth",
  });
}

async function json<T>(response: Response): Promise<T> {
  return (await response.json()) as T;
}

function binding(row: { id: string; url: string }): { id: string; origin: string } {
  return { id: row.id, origin: new URL(row.url).origin };
}

async function expireStoredAccess(
  hub: ReturnType<typeof hubStub>,
  id: string,
): Promise<void> {
  const row = await connectorRow(hub, id);
  if (!row?.encrypted_secret) throw new Error("missing encrypted secret");
  const blob = JSON.parse(await decryptSecret(row.encrypted_secret, MASTER, binding(row))) as {
    expiresAt?: number;
  };
  blob.expiresAt = Date.now() - 1000;
  const ciphertext = await encryptSecret(JSON.stringify(blob), MASTER, binding(row));
  await runInDurableObject(hub, (_instance, state) => {
    state.storage.sql.exec(
      "UPDATE connectors SET encrypted_secret = ? WHERE id = ?",
      ciphertext,
      id,
    );
  });
}

async function delay(ms: number): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, ms));
}

async function waitFor(predicate: () => boolean, timeoutMs = 2000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return;
    await delay(10);
  }
  throw new Error("condition not met in time");
}

async function beginFor(
  hub: ReturnType<typeof hubStub>,
  id: string,
  baseUrl = "https://tinybot.test",
): Promise<{
  begin: { authorizationUrl: string; setCookie: string };
  authorize: URL;
  code: string;
}> {
  const begin = await signInWithPasskey(hub, id, baseUrl);
  const authorize = new URL(begin.authorizationUrl);
  const code = oauthServer.issueCode({
    challenge: authorize.searchParams.get("code_challenge") ?? "",
    redirectUri: authorize.searchParams.get("redirect_uri") ?? "",
    clientId: authorize.searchParams.get("client_id") ?? "",
    resource: authorize.searchParams.get("resource") ?? "",
    scope: authorize.searchParams.get("scope"),
  });
  return { begin, authorize, code };
}

async function botWithTool(
  hub: ReturnType<typeof hubStub>,
  connectorId: string,
  toolName: string,
): Promise<{ id: string }> {
  const bot = await hub.createBot({ id: nextId("bot"), name: "Sunny" });
  await enableBotWithPasskey(hub, connectorId, bot.id);
  await allowToolWithPasskey(hub, connectorId, bot.id, toolName);
  return bot;
}

async function storedBlob(
  hub: ReturnType<typeof hubStub>,
  id: string,
): Promise<Record<string, unknown> | null> {
  const row = await connectorRow(hub, id);
  if (!row?.encrypted_secret) return null;
  return JSON.parse(await decryptSecret(row.encrypted_secret, MASTER, binding(row))) as Record<string, unknown>;
}

async function oauthStateCount(
  hub: ReturnType<typeof hubStub>,
  id: string,
): Promise<number> {
  return runInDurableObject(hub, (_instance, state) => {
    return (
      state.storage.sql
        .exec<{ count: number }>(
          "SELECT COUNT(*) AS count FROM connector_oauth_states WHERE connector_id = ?",
          id,
        )
        .toArray()[0]?.count ?? 0
    );
  });
}

async function updateStoredOAuthJson(
  hub: ReturnType<typeof hubStub>,
  id: string,
  patch: Record<string, unknown>,
): Promise<void> {
  const row = await connectorRow(hub, id);
  if (!row?.oauth_json) return;
  const config = JSON.parse(row.oauth_json) as Record<string, unknown>;
  await runInDurableObject(hub, (_instance, state) => {
    state.storage.sql.exec(
      "UPDATE connectors SET oauth_json = ? WHERE id = ?",
      JSON.stringify({ ...config, ...patch }),
      id,
    );
  });
}

async function connectorRow(
  hub: ReturnType<typeof hubStub>,
  id: string,
): Promise<{ id: string; url: string; encrypted_secret: string | null; oauth_json: string | null } | null> {
  return runInDurableObject(hub, (_instance, state) => {
    return (
      state.storage.sql
        .exec<{ id: string; url: string; encrypted_secret: string | null; oauth_json: string | null }>(
          "SELECT id, url, encrypted_secret, oauth_json FROM connectors WHERE id = ?",
          id,
        )
        .toArray()[0] ?? null
    );
  });
}

async function createNoneConnector(server: FakeOAuthServer): Promise<ApiConnector> {
  const response = await api("/api/connectors", {
    method: "POST",
    body: JSON.stringify({
      name: nextId("OAuth"),
      url: server.mcpUrl,
      authKind: "none",
    }),
  });
  expect(response.status).toBe(201);
  return (await json<{ connector: ApiConnector }>(response)).connector;
}

function callbackUrl(
  authorizationUrl: string,
  code: string,
  overrides: { iss?: string; error?: string } = {},
): URL {
  const url = new URL(authorizationUrl);
  const params = new URLSearchParams();
  params.set("state", url.searchParams.get("state") ?? "");
  if (overrides.error) params.set("error", overrides.error);
  else params.set("code", code);
  params.set("iss", overrides.iss ?? "https://auth.example.test");
  return new URL(`https://tinybot.test/oauth/callback?${params.toString()}`);
}

async function callback(
  authorizationUrl: string,
  code: string,
  options: {
    cookie?: string | null;
    iss?: string;
    error?: string;
  } = {},
): Promise<Response> {
  const request = new Request(callbackUrl(authorizationUrl, code, options).toString(), {
    headers: {
      ...(options.cookie === null ? {} : { cookie: options.cookie ?? "wrong-binding-cookie" }),
    },
  });
  const response = await handleOAuthPublic(request, env);
  if (!response) throw new Error("OAuth callback route did not answer");
  return response;
}

let oauthServer: FakeOAuthServer;

beforeEach(async () => {
  oauthServer = new FakeOAuthServer();
  setConnectorFetchForTests(oauthServer.fetch);
  await runInDurableObject(hubStub("hub"), (_instance, state) => {
    state.storage.sql.exec(
      `INSERT OR REPLACE INTO devices
         (id, label, token_hash, created_at, last_seen_at, revoked_at)
       VALUES ('dev_oauth', 'Test device', 'hash_dev_oauth', 1, 1, NULL)`,
    );
  });
});

afterEach(() => {
  setConnectorFetchForTests(undefined);
});

describe("connector browser sign-in", () => {
  it("detects sign-in, serves Client ID Metadata, signs in once, and lists tools without exposing tokens", async () => {
    const hub = hubStub("hub");
    const created = await createNoneConnector(oauthServer);
    const testResponse = await api(`/api/connectors/${created.id}/test`, { method: "POST" });
    const tested = (await json<{ connector: ApiConnector }>(testResponse)).connector;
    expect(tested.authKind).toBe("oauth");
    expect(tested.oauth).toMatchObject({
      host: "mcp.example.test",
      signInNeeded: true,
      reauthNeeded: false,
    });

    const metadata = await handleOAuthPublic(
      new Request("https://tinybot.test/oauth/client-metadata.json"),
      env,
    );
    expect(metadata?.status).toBe(200);
    const document = (await metadata!.json()) as Record<string, unknown>;
    expect(document.client_id).toBe("https://tinybot.test/oauth/client-metadata.json");
    expect(document.redirect_uris).toEqual(["https://tinybot.test/oauth/callback"]);
    expect(document.client_name).toBe("tinybots");

    const begin = await signInWithPasskey(hub, created.id, "https://tinybot.test");
    const authorize = new URL(begin.authorizationUrl);
    expect(authorize.origin).toBe(oauthServer.issuer);
    expect(authorize.searchParams.get("client_id")).toBe(
      "https://tinybot.test/oauth/client-metadata.json",
    );
    expect(authorize.searchParams.get("code_challenge_method")).toBe("S256");
    expect(authorize.searchParams.get("resource")).toBe(oauthServer.mcpUrl);
    expect(authorize.searchParams.get("scope")).toContain("tools.read");
    const code = oauthServer.issueCode({
      challenge: authorize.searchParams.get("code_challenge") ?? "",
      redirectUri: authorize.searchParams.get("redirect_uri") ?? "",
      clientId: authorize.searchParams.get("client_id") ?? "",
      resource: authorize.searchParams.get("resource") ?? "",
      scope: authorize.searchParams.get("scope"),
    });

    const response = await callback(begin.authorizationUrl, code, {
      cookie: begin.setCookie.split(";")[0]!,
    });
    expect(response.status).toBe(302);
    expect(response.headers.get("location")).toContain("signin=ready");
    expect(response.headers.get("cache-control")).toBe("no-store");

    const after = await json<{ connector: ApiConnector }>(
      await api(`/api/connectors/${created.id}`),
    );
    expect(after.connector.status).toBe("ready");
    expect(after.connector.tools.map((tool) => tool.name)).toEqual(["search", "write_note"]);
    expect(after.connector.oauth?.signInNeeded).toBe(false);
    expect(after.connector.hasSecret).toBe(true);
    expect(JSON.stringify(after.connector)).not.toContain(oauthServer.accessToken);
    expect(JSON.stringify(after.connector)).not.toContain(oauthServer.refreshToken);

    const raw = await connectorRow(hub, created.id);
    expect(raw?.encrypted_secret).toBeTruthy();
    expect(raw?.encrypted_secret).not.toContain(oauthServer.accessToken);
  });

  it("falls back to Dynamic Client Registration when Client ID Metadata is not offered", async () => {
    oauthServer.useCimd = false;
    oauthServer.dcrSecret = "dynamic-client-secret-value";
    const hub = hubStub("hub");
    const created = await createNoneConnector(oauthServer);
    await api(`/api/connectors/${created.id}/test`, { method: "POST" });
    const begin = await signInWithPasskey(hub, created.id, "https://tinybot.test");
    expect(oauthServer.registrationCalls).toBe(1);
    const authorize = new URL(begin.authorizationUrl);
    expect(authorize.searchParams.get("client_id")).toBe("dynamic-client");
    const code = oauthServer.issueCode({
      challenge: authorize.searchParams.get("code_challenge") ?? "",
      redirectUri: authorize.searchParams.get("redirect_uri") ?? "",
      clientId: "dynamic-client",
      resource: authorize.searchParams.get("resource") ?? "",
      scope: authorize.searchParams.get("scope"),
    });
    const response = await callback(begin.authorizationUrl, code, {
      cookie: begin.setCookie.split(";")[0]!,
    });
    expect(response.headers.get("location")).toContain("signin=ready");
    expect(oauthServer.tokenClientSecrets[0]).toBe("dynamic-client-secret-value");
    const stored = await connectorRow(hub, created.id);
    expect(stored?.encrypted_secret).not.toContain("dynamic-client-secret-value");
  });

  it("says plainly when a service offers neither registration method", async () => {
    oauthServer.useCimd = false;
    oauthServer.includeRegistration = false;
    const created = await createNoneConnector(oauthServer);
    const response = await api(`/api/connectors/${created.id}/test`, { method: "POST" });
    const connector = (await json<{ connector: ApiConnector }>(response)).connector;
    expect(connector.status).toBe("error");
    expect(connector.lastError).toContain("This service is not supported yet.");
    expect(connector.lastError).toContain("Use an access token");
  });

  it("refuses an authorization server without PKCE S256", async () => {
    oauthServer.pkce = [];
    const created = await createNoneConnector(oauthServer);
    const response = await api(`/api/connectors/${created.id}/test`, { method: "POST" });
    const connector = (await json<{ connector: ApiConnector }>(response)).connector;
    expect(connector.status).toBe("error");
    expect(connector.lastError).toContain("secure sign-in");
  });

  it("rejects private-address metadata, cross-host redirects, oversized and slow metadata", async () => {
    oauthServer.authorizationServers = ["https://127.0.0.1"];
    await expect(
      discoverOAuth({ connectorUrl: oauthServer.mcpUrl }),
    ).rejects.toThrow(/public HTTPS/);

    oauthServer.authorizationServers = [oauthServer.issuer];
    oauthServer.prmRedirect = true;
    await expect(
      discoverOAuth({ connectorUrl: oauthServer.mcpUrl }),
    ).rejects.toThrow(/redirected/);

    oauthServer.prmRedirect = false;
    oauthServer.metadataBodySize = 70 * 1024;
    await expect(
      discoverOAuth({ connectorUrl: oauthServer.mcpUrl }),
    ).rejects.toThrow(/too large/);

    oauthServer.metadataBodySize = 0;
    oauthServer.metadataDelayMs = 8_000;
    await expect(
      discoverOAuth({ connectorUrl: oauthServer.mcpUrl }),
    ).rejects.toThrow(/too long/);
  }, 20_000);
});

describe("connector sign-in safety and refresh", () => {
  async function signedIn(expiresIn?: number | string): Promise<{ id: string; hub: ReturnType<typeof hubStub>; begin: { authorizationUrl: string; setCookie: string } }> {
    const hub = hubStub("hub");
    if (expiresIn !== undefined) oauthServer.expiresIn = expiresIn;
    const created = await createNoneConnector(oauthServer);
    await api(`/api/connectors/${created.id}/test`, { method: "POST" });
    const begin = await signInWithPasskey(hub, created.id, "https://tinybot.test");
    const authorize = new URL(begin.authorizationUrl);
    const code = oauthServer.issueCode({
      challenge: authorize.searchParams.get("code_challenge") ?? "",
      redirectUri: authorize.searchParams.get("redirect_uri") ?? "",
      clientId: authorize.searchParams.get("client_id") ?? "",
      resource: authorize.searchParams.get("resource") ?? "",
      scope: authorize.searchParams.get("scope"),
    });
    const response = await callback(begin.authorizationUrl, code, {
      cookie: begin.setCookie.split(";")[0]!,
    });
    expect(response.headers.get("location")).toContain("signin=ready");
    return { id: created.id, hub, begin };
  }

  it("rejects a replayed state, a wrong binding cookie, and another session's callback", async () => {
    const { id, hub, begin } = await signedIn();
    const authorize = new URL(begin.authorizationUrl);
    const code = oauthServer.issueCode({
      challenge: authorize.searchParams.get("code_challenge") ?? "",
      redirectUri: authorize.searchParams.get("redirect_uri") ?? "",
      clientId: authorize.searchParams.get("client_id") ?? "",
      resource: authorize.searchParams.get("resource") ?? "",
      scope: authorize.searchParams.get("scope"),
    });
    const replay = await callback(begin.authorizationUrl, code, {
      cookie: begin.setCookie.split(";")[0]!,
    });
    expect(replay.headers.get("location")).toContain("signin=expired");

    const fresh = await signInWithPasskey(hub, id, "https://tinybot.test");
    const freshCode = oauthServer.issueCode({
      challenge: new URL(fresh.authorizationUrl).searchParams.get("code_challenge") ?? "",
      redirectUri: "https://tinybot.test/oauth/callback",
      clientId: new URL(fresh.authorizationUrl).searchParams.get("client_id") ?? "",
      resource: oauthServer.mcpUrl,
      scope: null,
    });
    const wrongCookie = await callback(fresh.authorizationUrl, freshCode, {
      cookie: "wrong-binding-cookie",
    });
    expect(wrongCookie.headers.get("location")).toContain("signin=expired");

    const other = await signInWithPasskey(hub, id, "https://tinybot.test", "other_device");
    const otherCode = oauthServer.issueCode({
      challenge: new URL(other.authorizationUrl).searchParams.get("code_challenge") ?? "",
      redirectUri: "https://tinybot.test/oauth/callback",
      clientId: new URL(other.authorizationUrl).searchParams.get("client_id") ?? "",
      resource: oauthServer.mcpUrl,
      scope: null,
    });
    const noCookie = await callback(other.authorizationUrl, otherCode, { cookie: null });
    expect(noCookie.headers.get("location")).toContain("signin=expired");
  });

  it("rejects the wrong issuer and reports a cancelled sign-in without storing tokens", async () => {
    const hub = hubStub("hub");
    const created = await createNoneConnector(oauthServer);
    await api(`/api/connectors/${created.id}/test`, { method: "POST" });
    const begin = await signInWithPasskey(hub, created.id, "https://tinybot.test");
    const authorize = new URL(begin.authorizationUrl);
    const code = oauthServer.issueCode({
      challenge: authorize.searchParams.get("code_challenge") ?? "",
      redirectUri: "https://tinybot.test/oauth/callback",
      clientId: authorize.searchParams.get("client_id") ?? "",
      resource: oauthServer.mcpUrl,
      scope: null,
    });
    const wrongIssuer = await callback(begin.authorizationUrl, code, {
      cookie: begin.setCookie.split(";")[0]!,
      iss: "https://evil.example.test",
    });
    expect(wrongIssuer.headers.get("location")).toContain("signin=error");
    const after = await json<{ connector: ApiConnector }>(
      await api(`/api/connectors/${created.id}`),
    );
    expect(after.connector.hasSecret).toBe(false);
    expect(after.connector.oauth?.signInNeeded).toBe(true);

    const cancelled = await signInWithPasskey(hub, created.id, "https://tinybot.test");
    const response = await callback(cancelled.authorizationUrl, "", {
      cookie: cancelled.setCookie.split(";")[0]!,
      error: "access_denied",
    });
    expect(response.headers.get("location")).toContain("signin=cancelled");
    const still = await json<{ connector: ApiConnector }>(
      await api(`/api/connectors/${created.id}`),
    );
    expect(still.connector.hasSecret).toBe(false);
  });

  it("shares one refresh between concurrent calls and uses a rotated refresh token once", async () => {
    const { id, hub } = await signedIn();
    const bot = await hub.createBot({ id: nextId("bot"), name: "Sunny" });
    await enableBotWithPasskey(hub, id, bot.id);
    await allowToolWithPasskey(hub, id, bot.id, "write_note");
    await expireStoredAccess(hub, id);
    oauthServer.resetCounters();
    const [a, b] = await Promise.all([
      hub.callConnectorTool({
        connectorId: id,
        botId: bot.id,
        runId: "run_a",
        toolName: "write_note",
        arguments: { text: "a" },
        callId: "call_a",
      }),
      hub.callConnectorTool({
        connectorId: id,
        botId: bot.id,
        runId: "run_b",
        toolName: "write_note",
        arguments: { text: "b" },
        callId: "call_b",
      }),
    ]);
    expect(a.ok).toBe(true);
    expect(b.ok).toBe(true);
    expect(oauthServer.refreshRequests).toBe(1);
    expect(oauthServer.refreshTokensUsed).toHaveLength(1);
    expect(oauthServer.mcpCalls.map((call) => call.name)).toEqual(["write_note", "write_note"]);
  });

  it("marks the connector for sign-in again when the refresh token is revoked", async () => {
    const { id, hub } = await signedIn();
    const bot = await hub.createBot({ id: nextId("bot"), name: "Sunny" });
    await enableBotWithPasskey(hub, id, bot.id);
    await allowToolWithPasskey(hub, id, bot.id, "search");
    oauthServer.rejectAccess = true;
    oauthServer.rejectGrant = true;
    const result = await hub.callConnectorTool({
      connectorId: id,
      botId: bot.id,
      runId: "run_revoked",
      toolName: "search",
      arguments: {},
      callId: "call_revoked",
    });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.code).toBe("connector_sign_in_required");
    const connector = (
      await json<{ connector: ApiConnector }>(await api(`/api/connectors/${id}`))
    ).connector;
    expect(connector.status).toBe("error");
    expect(connector.lastError).toBe("Sign in again to mcp.example.test.");
    expect(connector.oauth?.reauthNeeded).toBe(true);
  });

  it("clears tokens when the address changes, revokes on removal, and keeps tokens out of the export", async () => {
    const { id, hub } = await signedIn();
    const token = oauthServer.accessToken;
    const response = await createExportResponse(env, createExecutionContext());
    const text = new TextDecoder().decode(new Uint8Array(await response.arrayBuffer()));
    expect(text).toContain("connectors.json");
    expect(text).not.toContain(token);
    expect(text).not.toContain(oauthServer.refreshToken);

    const changed = await json<{ connector: ApiConnector }>(
      await api(`/api/connectors/${id}`, {
        method: "PATCH",
        body: JSON.stringify({ url: "https://other.example.test/mcp" }),
      }),
    );
    expect(changed.connector.authKind).toBe("oauth");
    expect(changed.connector.hasSecret).toBe(false);
    expect(changed.connector.oauth?.signInNeeded).toBe(true);
    const row = await connectorRow(hub, id);
    expect(row?.encrypted_secret).toBeNull();
    expect(row?.oauth_json).toBeNull();

    const removed = await api(`/api/connectors/${id}`, { method: "DELETE" });
    expect(removed.status).toBe(200);
    expect(oauthServer.revokeCalls.length).toBeGreaterThan(0);
    expect(await connectorRow(hub, id)).toBeNull();
  });

  it("signs out, deletes stored tokens, and revokes them at the service", async () => {
    const { id, hub } = await signedIn();
    const refresh = oauthServer.refreshToken;
    const response = await api(`/api/connectors/${id}/sign-out`, { method: "POST" });
    expect(response.status).toBe(200);
    const connector = (await json<{ connector: ApiConnector }>(response)).connector;
    expect(connector.hasSecret).toBe(false);
    expect(connector.oauth?.signInNeeded).toBe(true);
    expect(oauthServer.revokeCalls.some((call) => call.token === refresh)).toBe(true);
    const row = await connectorRow(hub, id);
    expect(row?.encrypted_secret).toBeNull();
  });

  it("discards a code exchange that lands after sign-out and revokes the fresh token", async () => {
    const hub = hubStub("hub");
    const created = await createNoneConnector(oauthServer);
    await api(`/api/connectors/${created.id}/test`, { method: "POST" });
    oauthServer.tokenDelayMs = 120;
    oauthServer.revokeCalls = [];
    const { begin, code } = await beginFor(hub, created.id);
    const completion = callback(begin.authorizationUrl, code, {
      cookie: begin.setCookie.split(";")[0]!,
    });
    await delay(25);
    await api(`/api/connectors/${created.id}/sign-out`, { method: "POST" });
    const response = await completion;
    expect(response.headers.get("location")).toContain("signin=expired");
    const connector = (
      await json<{ connector: ApiConnector }>(await api(`/api/connectors/${created.id}`))
    ).connector;
    expect(connector.hasSecret).toBe(false);
    expect(oauthServer.revokeCalls.some((call) => call.token.startsWith("access-"))).toBe(true);
    expect(await oauthStateCount(hub, created.id)).toBe(0);
  });

  it("discards a code exchange that lands after a passkey reset", async () => {
    const hub = hubStub("hub");
    const created = await createNoneConnector(oauthServer);
    await api(`/api/connectors/${created.id}/test`, { method: "POST" });
    oauthServer.tokenDelayMs = 120;
    oauthServer.revokeCalls = [];
    const { begin, code } = await beginFor(hub, created.id);
    const completion = callback(begin.authorizationUrl, code, {
      cookie: begin.setCookie.split(";")[0]!,
    });
    await delay(25);
    // The code is already being exchanged, so there is no open state left.
    expect(await oauthStateCount(hub, created.id)).toBe(0);
    const reset = await hub.resetPasskeys({
      expiresAt: Date.now() + 60_000,
      setupCodeHash: null,
      label: "Owner",
      tokenHash: "oauth-reset",
    });
    expect(reset).not.toBeNull();
    const response = await completion;
    expect(response.headers.get("location")).toContain("signin=expired");
    expect((await connectorRow(hub, created.id))?.encrypted_secret).toBeNull();
    expect(oauthServer.revokeCalls.some((call) => call.token.startsWith("access-"))).toBe(true);
  });

  it("discards a code exchange that lands after the address changes", async () => {
    const hub = hubStub("hub");
    const created = await createNoneConnector(oauthServer);
    await api(`/api/connectors/${created.id}/test`, { method: "POST" });
    oauthServer.tokenDelayMs = 120;
    const { begin, code } = await beginFor(hub, created.id);
    const completion = callback(begin.authorizationUrl, code, {
      cookie: begin.setCookie.split(";")[0]!,
    });
    await delay(25);
    await api(`/api/connectors/${created.id}`, {
      method: "PATCH",
      body: JSON.stringify({ url: "https://mcp.example.test/mcp-alt" }),
    });
    const response = await completion;
    expect(response.headers.get("location")).toContain("signin=expired");
    const row = await connectorRow(hub, created.id);
    expect(row?.encrypted_secret).toBeNull();
    expect(row?.oauth_json).toBeNull();
    expect(await oauthStateCount(hub, created.id)).toBe(0);
  });

  it("respects a chosen token kind on address change and revokes when leaving sign-in", async () => {
    const { id, hub } = await signedIn();
    const before = oauthServer.revokeCalls.length;
    const changed = await json<{ connector: ApiConnector }>(
      await api(`/api/connectors/${id}`, {
        method: "PATCH",
        body: JSON.stringify({
          url: "https://mcp.example.test/mcp-alt",
          authKind: "token",
          token: "replacement-token",
        }),
      }),
    );
    expect(changed.connector.authKind).toBe("token");
    expect(changed.connector.oauth).toBeUndefined();
    expect(changed.connector.hasSecret).toBe(true);
    const blob = await storedBlob(hub, id);
    expect(blob?.token).toBe("replacement-token");
    expect(oauthServer.revokeCalls.length).toBeGreaterThan(before);

    const left = await json<{ connector: ApiConnector }>(
      await api(`/api/connectors/${id}`, {
        method: "PATCH",
        body: JSON.stringify({ authKind: "none" }),
      }),
    );
    expect(left.connector.authKind).toBe("none");
    expect(left.connector.hasSecret).toBe(false);
  });

  it("goes back through detection when the address changes with sign-in kept", async () => {
    const { id, hub } = await signedIn();
    oauthServer.prmResource = "https://mcp.example.test/mcp-alt";
    const changed = await json<{ connector: ApiConnector }>(
      await api(`/api/connectors/${id}`, {
        method: "PATCH",
        body: JSON.stringify({ url: "https://mcp.example.test/mcp-alt" }),
      }),
    );
    expect(changed.connector.authKind).toBe("oauth");
    expect(changed.connector.hasSecret).toBe(false);
    expect(changed.connector.oauth?.signInNeeded).toBe(true);
    const row = await connectorRow(hub, id);
    expect(row?.oauth_json).toBeNull();
    await hub.refreshConnector(id, "https://tinybot.test");
    const tested = (
      await json<{ connector: ApiConnector }>(await api(`/api/connectors/${id}`))
    ).connector;
    expect(tested.authKind).toBe("oauth");
    expect(tested.oauth?.signInNeeded).toBe(true);
  });

  it("leaves sign-in when the new address needs no sign-in", async () => {
    const { id, hub } = await signedIn();
    oauthServer.oauthRequired = false;
    await api(`/api/connectors/${id}`, {
      method: "PATCH",
      body: JSON.stringify({ url: "https://mcp.example.test/mcp-alt" }),
    });
    await hub.refreshConnector(id, "https://tinybot.test");
    const connector = (
      await json<{ connector: ApiConnector }>(await api(`/api/connectors/${id}`))
    ).connector;
    expect(connector.authKind).toBe("none");
    expect(connector.status).toBe("ready");
    expect(connector.oauth).toBeUndefined();
  });

  it("refuses a callback whose pending state was started for another resource", async () => {
    const hub = hubStub("hub");
    const created = await createNoneConnector(oauthServer);
    await api(`/api/connectors/${created.id}/test`, { method: "POST" });
    const { begin, code } = await beginFor(hub, created.id);
    await runInDurableObject(hub, (_instance, state) => {
      state.storage.sql.exec(
        "UPDATE connector_oauth_states SET resource = ? WHERE connector_id = ?",
        "https://other.example.test/mcp",
        created.id,
      );
    });
    const response = await callback(begin.authorizationUrl, code, {
      cookie: begin.setCookie.split(";")[0]!,
    });
    expect(response.headers.get("location")).toContain("signin=error");
    expect((await connectorRow(hub, created.id))?.encrypted_secret).toBeNull();
  });

  it("refuses a protected-resource resource that does not match the connector", async () => {
    oauthServer.prmResource = "https://other.example.test/mcp";
    const created = await createNoneConnector(oauthServer);
    const response = await api(`/api/connectors/${created.id}/test`, { method: "POST" });
    const connector = (await json<{ connector: ApiConnector }>(response)).connector;
    expect(connector.status).toBe("error");
    expect(connector.lastError).toContain("does not match");
    await expect(discoverOAuth({ connectorUrl: oauthServer.mcpUrl })).rejects.toThrow(
      /does not match/,
    );
  });

  it("shows the authorization host when it differs from the service host", async () => {
    oauthServer.authorizationEndpoint = "https://login.example.net/authorize";
    const created = await createNoneConnector(oauthServer);
    const tested = (
      await json<{ connector: ApiConnector }>(
        await api(`/api/connectors/${created.id}/test`, { method: "POST" }),
      )
    ).connector;
    expect(tested.oauth?.host).toBe("mcp.example.test");
    expect(tested.oauth?.signInHost).toBe("login.example.net");
    const hub = hubStub("hub");
    const { authorize } = await beginFor(hub, created.id);
    expect(authorize.origin).toBe("https://login.example.net");
  });

  it("refuses a callback for a device that was signed out", async () => {
    const hub = hubStub("hub");
    const created = await createNoneConnector(oauthServer);
    await api(`/api/connectors/${created.id}/test`, { method: "POST" });
    const { begin, code } = await beginFor(hub, created.id);
    await runInDurableObject(hub, (_instance, state) => {
      state.storage.sql.exec(
        "UPDATE devices SET revoked_at = 1 WHERE id = 'dev_oauth'",
      );
    });
    const response = await callback(begin.authorizationUrl, code, {
      cookie: begin.setCookie.split(";")[0]!,
    });
    expect(response.headers.get("location")).toContain("signin=expired");
    const connector = (
      await json<{ connector: ApiConnector }>(await api(`/api/connectors/${created.id}`))
    ).connector;
    expect(connector.hasSecret).toBe(false);
  });

  it("leaves scope out of refresh requests", async () => {
    const { id, hub } = await signedIn();
    await expireStoredAccess(hub, id);
    oauthServer.tokenRequests = [];
    await hub.refreshConnector(id, "https://tinybot.test");
    const refresh = oauthServer.tokenRequests.find(
      (request) => request.get("grant_type") === "refresh_token",
    );
    expect(refresh).toBeTruthy();
    expect(refresh?.get("scope")).toBeNull();
  });

  it("drops a dead registration on invalid_client but keeps tokens on other errors", async () => {
    const { id, hub } = await signedIn();
    await expireStoredAccess(hub, id);
    oauthServer.tokenError = { code: "invalid_client", status: 400 };
    await hub.refreshConnector(id, "https://tinybot.test");
    const dropped = (
      await json<{ connector: ApiConnector }>(await api(`/api/connectors/${id}`))
    ).connector;
    expect(dropped.oauth?.signInNeeded).toBe(true);
    expect((await connectorRow(hub, id))?.oauth_json).toBeNull();

    oauthServer.tokenError = null;
    const second = await signedIn();
    await expireStoredAccess(second.hub, second.id);
    oauthServer.tokenError = { code: "server_error", status: 500 };
    await second.hub.refreshConnector(second.id, "https://tinybot.test");
    const kept = (
      await json<{ connector: ApiConnector }>(
        await api(`/api/connectors/${second.id}`),
      )
    ).connector;
    expect(kept.hasSecret).toBe(true);
    expect(kept.oauth?.reauthNeeded).toBe(false);
    expect(kept.lastError).toContain("Try again");
  });

  it("drops a dynamic registration whose client secret expired", async () => {
    oauthServer.useCimd = false;
    oauthServer.dcrSecret = "dynamic-secret";
    const { id, hub } = await signedIn();
    await updateStoredOAuthJson(hub, id, {
      clientSecretExpiresAt: Date.now() - 1000,
    });
    await expireStoredAccess(hub, id);
    await hub.refreshConnector(id, "https://tinybot.test");
    expect((await connectorRow(hub, id))?.oauth_json).toBeNull();
  });

  it("discovers again at sign-in, keeps a matching dynamic registration, and keeps step-up scope", async () => {
    oauthServer.useCimd = false;
    oauthServer.dcrSecret = "dynamic-secret";
    oauthServer.prmScopes = ["tools.read"];
    const { id, hub } = await signedIn();
    expect(oauthServer.registrationCalls).toBe(1);
    oauthServer.authorizationEndpoint = "https://login.example.net/authorize";
    const first = await beginFor(hub, id);
    expect(first.authorize.origin).toBe("https://login.example.net");
    expect(oauthServer.registrationCalls).toBe(1);
    await signInWithPasskey(hub, id, "https://other.tinybot.test");
    expect(oauthServer.registrationCalls).toBe(2);

    const bot = await botWithTool(hub, id, "write_note");
    oauthServer.forbidTool = "write_note";
    const forbidden = await hub.callConnectorTool({
      connectorId: id,
      botId: bot.id,
      runId: "run_scope",
      toolName: "write_note",
      arguments: {},
      callId: "call_scope",
    });
    expect(forbidden.ok).toBe(false);
    const withScope = (
      await json<{ connector: ApiConnector }>(await api(`/api/connectors/${id}`))
    ).connector;
    expect(withScope.hasSecret).toBe(true);
    expect(withScope.oauth?.needsMoreAccess).toBe(true);
    const stepUp = await beginFor(hub, id);
    expect(stepUp.authorize.searchParams.get("scope")).toContain("tools.write");
    const cancelled = await callback(stepUp.begin.authorizationUrl, "", {
      cookie: stepUp.begin.setCookie.split(";")[0]!,
      error: "access_denied",
    });
    expect(cancelled.headers.get("location")).toContain("signin=cancelled");
    const still = (
      await json<{ connector: ApiConnector }>(await api(`/api/connectors/${id}`))
    ).connector;
    expect(still.hasSecret).toBe(true);
    expect(still.oauth?.needsMoreAccess).toBe(true);
  });

  it("marks sign-in again when the server still answers 401 after a refresh", async () => {
    const { id, hub } = await signedIn();
    const bot = await botWithTool(hub, id, "search");
    oauthServer.rejectAccess = true;
    const result = await hub.callConnectorTool({
      connectorId: id,
      botId: bot.id,
      runId: "run_401_again",
      toolName: "search",
      arguments: {},
      callId: "call_401_again",
    });
    expect(result.ok).toBe(false);
    const connector = (
      await json<{ connector: ApiConnector }>(await api(`/api/connectors/${id}`))
    ).connector;
    expect(connector.oauth?.reauthNeeded).toBe(true);

    oauthServer.rejectAccess = false;
    const second = await signedIn();
    oauthServer.rejectAccess = true;
    await second.hub.refreshConnector(second.id, "https://tinybot.test");
    const tested = (
      await json<{ connector: ApiConnector }>(
        await api(`/api/connectors/${second.id}`),
      )
    ).connector;
    expect(tested.oauth?.reauthNeeded).toBe(true);
  });

  it("reuses a token another 401 already refreshed instead of refreshing again", async () => {
    const { id, hub } = await signedIn();
    const bot = await botWithTool(hub, id, "write_note");
    const oldToken = oauthServer.accessToken;
    oauthServer.expiresIn = 0;
    oauthServer.tokenDelayMs = 100;
    oauthServer.rejectAccessValue = oldToken;
    oauthServer.rejectDelayQueue = [0, 150];
    oauthServer.resetCounters();
    const [first, second] = await Promise.all([
      hub.callConnectorTool({
        connectorId: id,
        botId: bot.id,
        runId: "run_reuse_a",
        toolName: "write_note",
        arguments: { text: "a" },
        callId: "call_reuse_a",
      }),
      hub.callConnectorTool({
        connectorId: id,
        botId: bot.id,
        runId: "run_reuse_b",
        toolName: "write_note",
        arguments: { text: "b" },
        callId: "call_reuse_b",
      }),
    ]);
    expect(first.ok).toBe(true);
    expect(second.ok).toBe(true);
    expect(oauthServer.refreshRequests).toBe(1);
  });

  it("keeps working tokens on a 403 and offers sign-in for that tool", async () => {
    const { id, hub } = await signedIn();
    const bot = await botWithTool(hub, id, "search");
    await allowToolWithPasskey(hub, id, bot.id, "write_note");
    oauthServer.forbidTool = "write_note";
    const forbidden = await hub.callConnectorTool({
      connectorId: id,
      botId: bot.id,
      runId: "run_403",
      toolName: "write_note",
      arguments: {},
      callId: "call_403",
    });
    expect(forbidden.ok).toBe(false);
    if (!forbidden.ok) expect(forbidden.code).toBe("connector_sign_in_required");
    const connector = (
      await json<{ connector: ApiConnector }>(await api(`/api/connectors/${id}`))
    ).connector;
    expect(connector.hasSecret).toBe(true);
    expect(connector.oauth?.needsMoreAccess).toBe(true);
    const stillWorks = await hub.callConnectorTool({
      connectorId: id,
      botId: bot.id,
      runId: "run_403_other",
      toolName: "search",
      arguments: {},
      callId: "call_403_other",
    });
    expect(stillWorks.ok).toBe(true);
  });

  it("refuses a non-Bearer token type and accepts a numeric-string expires_in", async () => {
    oauthServer.tokenType = "DPoP";
    const hub = hubStub("hub");
    const created = await createNoneConnector(oauthServer);
    await api(`/api/connectors/${created.id}/test`, { method: "POST" });
    const doomed = await beginFor(hub, created.id);
    const response = await callback(doomed.begin.authorizationUrl, doomed.code, {
      cookie: doomed.begin.setCookie.split(";")[0]!,
    });
    expect(response.headers.get("location")).toContain("signin=error");
    expect((await connectorRow(hub, created.id))?.encrypted_secret).toBeNull();

    oauthServer.tokenType = "Bearer";
    oauthServer.expiresIn = "3600";
    const { id, hub: signedHub } = await signedIn();
    const blob = await storedBlob(signedHub, id);
    expect(typeof blob?.expiresAt).toBe("number");
    expect(Number(blob?.expiresAt)).toBeGreaterThan(Date.now() + 1000);
  });

  it("form-encodes Basic client credentials as RFC 6749 requires", async () => {
    oauthServer.useCimd = false;
    oauthServer.dcrSecret = "a:b+c d";
    oauthServer.dcrAuthMethod = "client_secret_basic";
    const { id } = await signedIn();
    expect(id).toBeTruthy();
    const form = (value: string) =>
      new URLSearchParams({ value }).toString().slice("value=".length);
    expect(oauthServer.basicAuthHeaders[0]).toBe(
      `Basic ${btoa(`${form("dynamic-client")}:${form("a:b+c d")}`)}`,
    );
  });

  it("strips query strings from exported connector addresses", async () => {
    const hub = hubStub("hub");
    const queryConnector = {
      name: "Query key connector",
      url: "https://mcp-query.example.test/mcp?api_key=export-query-secret",
      authKind: "none",
    };
    await hub.createConnector(
      queryConnector,
      await realAccessProof(hub, { kind: "connector-create", ...queryConnector }, { deviceId: "dev_oauth" }),
    );
    const response = await createExportResponse(env, createExecutionContext());
    const text = new TextDecoder().decode(new Uint8Array(await response.arrayBuffer()));
    expect(text).toContain("https://mcp-query.example.test/mcp");
    expect(text).not.toContain("export-query-secret");
  });

  it("says try again when every metadata candidate fails temporarily", async () => {
    setConnectorFetchForTests(async (input) => {
      const url = new URL(String(input));
      if (url.pathname.includes("oauth-protected-resource")) {
        return Response.json({ authorization_servers: [oauthServer.issuer] });
      }
      return new Response("temporarily down", { status: 503 });
    });
    await expect(discoverOAuth({ connectorUrl: oauthServer.mcpUrl })).rejects.toThrow(
      /Try again/,
    );
  });

  it("treats client_secret_expires_at as seconds, not milliseconds", async () => {
    oauthServer.useCimd = false;
    oauthServer.dcrSecret = "dynamic-secret";
    oauthServer.registrationSecretExpiresAt = Math.floor(Date.now() / 1000) + 3600;
    const { id, hub } = await signedIn();
    await expireStoredAccess(hub, id);
    oauthServer.tokenRequests = [];
    await hub.refreshConnector(id, "https://tinybot.test");
    const connector = (
      await json<{ connector: ApiConnector }>(await api(`/api/connectors/${id}`))
    ).connector;
    expect(oauthServer.registrationCalls).toBe(1);
    expect((await connectorRow(hub, id))?.oauth_json).not.toBeNull();
    expect(connector.oauth?.reauthNeeded).toBe(false);

    oauthServer.registrationSecretExpiresAt = Math.floor(Date.now() / 1000) - 3600;
    oauthServer.tokenError = null;
    await hub.signOutConnector(id);
    const past = await signedIn();
    await expireStoredAccess(past.hub, past.id);
    await past.hub.refreshConnector(past.id, "https://tinybot.test");
    expect((await connectorRow(past.hub, past.id))?.oauth_json).toBeNull();
  });

  it("stops a pending sign-in if the connector changed during discovery", async () => {
    const { id, hub } = await signedIn();
    oauthServer.metadataDelayMs = 150;
    const signInAuth = await realAccessProof(
      hub,
      { kind: "connector-sign-in", connectorId: id },
      { deviceId: "dev_oauth" },
    );
    const updatePatch = {
      url: "https://mcp.example.test/mcp-alt",
      authKind: "token",
      token: "race-winner-token",
    };
    const updateAuth = await realAccessProof(
      hub,
      { kind: "connector-update", connectorId: id, ...updatePatch },
      { deviceId: "dev_oauth" },
    );
    await runInDurableObject(hub, async (instance: HubDO) => {
      const pending = instance.beginConnectorSignIn(id, signInAuth, "https://tinybot.test");
      await delay(30);
      await instance.updateConnector(id, updatePatch, updateAuth);
      const outcome = await pending;
      expect(outcome.ok).toBe(false);
      if (!outcome.ok) expect(outcome.error).toMatch(/connector changed/i);
    });
    const changed = (
      await json<{ connector: ApiConnector }>(await api(`/api/connectors/${id}`))
    ).connector;
    expect(changed.authKind).toBe("token");
    const blob = await storedBlob(hub, id);
    expect(blob?.token).toBe("race-winner-token");
    const row = await connectorRow(hub, id);
    expect(row?.oauth_json).toBeNull();
  });

  it("lets an in-flight refresh finish when a sign-in starts, so cancelling keeps a usable connection", async () => {
    const { id, hub } = await signedIn();
    const bot = await botWithTool(hub, id, "search");
    await expireStoredAccess(hub, id);
    oauthServer.tokenDelayMs = 150;
    const refreshing = hub.refreshConnector(id, "https://tinybot.test");
    await delay(20);
    const pending = signInWithPasskey(hub, id, "https://tinybot.test");
    await Promise.allSettled([refreshing, pending]);
    const connector = (
      await json<{ connector: ApiConnector }>(await api(`/api/connectors/${id}`))
    ).connector;
    expect(connector.hasSecret).toBe(true);
    const result = await hub.callConnectorTool({
      connectorId: id,
      botId: bot.id,
      runId: "run_after_cancel",
      toolName: "search",
      arguments: {},
      callId: "call_after_cancel",
    });
    expect(result.ok).toBe(true);
    expect(oauthServer.refreshRequests).toBe(1);
  });

  it("keeps a needs-more-access state through a token refresh and clears it on a successful test", async () => {
    const { id, hub } = await signedIn();
    const bot = await botWithTool(hub, id, "search");
    await allowToolWithPasskey(hub, id, bot.id, "write_note");
    oauthServer.forbidTool = "write_note";
    await hub.callConnectorTool({
      connectorId: id,
      botId: bot.id,
      runId: "run_scope_refresh",
      toolName: "write_note",
      arguments: {},
      callId: "call_scope_refresh",
    });
    await expireStoredAccess(hub, id);
    const afterRefresh = await hub.callConnectorTool({
      connectorId: id,
      botId: bot.id,
      runId: "run_scope_other",
      toolName: "search",
      arguments: {},
      callId: "call_scope_other",
    });
    expect(afterRefresh.ok).toBe(true);
    const stillNeeds = (
      await json<{ connector: ApiConnector }>(await api(`/api/connectors/${id}`))
    ).connector;
    expect(stillNeeds.status).toBe("error");
    expect(stillNeeds.oauth?.needsMoreAccess).toBe(true);
    expect(stillNeeds.lastError).toContain("needs more access");

    oauthServer.forbidTool = null;
    await hub.refreshConnector(id, "https://tinybot.test");
    const tested = (
      await json<{ connector: ApiConnector }>(await api(`/api/connectors/${id}`))
    ).connector;
    expect(tested.status).toBe("ready");
    expect(tested.oauth?.needsMoreAccess).toBe(false);
  });

  it("keeps the completed sign-in tokens when an older refresh lands afterwards", async () => {
    async function run(
      refreshError: { code: string; status: number } | null,
    ): Promise<void> {
      const { id, hub } = await signedIn();
      await expireStoredAccess(hub, id);
      oauthServer.refreshDelayMs = 400;
      oauthServer.refreshError = refreshError;
      const refreshing = hub.refreshConnector(id, "https://tinybot.test");
      await waitFor(() =>
        oauthServer.tokenRequests.some(
          (request) => request.get("grant_type") === "refresh_token",
        ),
      );
      const { begin, code } = await beginFor(hub, id);
      const response = await callback(begin.authorizationUrl, code, {
        cookie: begin.setCookie.split(";")[0]!,
      });
      expect(response.headers.get("location")).toContain("signin=ready");
      const signInAccess = oauthServer.accessToken;
      await refreshing;
      const blob = await storedBlob(hub, id);
      expect(blob?.accessToken).toBe(signInAccess);
      const connector = (
        await json<{ connector: ApiConnector }>(await api(`/api/connectors/${id}`))
      ).connector;
      expect(connector.status).toBe("ready");
      expect(connector.hasSecret).toBe(true);
      oauthServer.refreshDelayMs = 0;
      oauthServer.refreshError = null;
      const bot = await botWithTool(hub, id, "search");
      const result = await hub.callConnectorTool({
        connectorId: id,
        botId: bot.id,
        runId: "run_after_signin",
        toolName: "search",
        arguments: {},
        callId: nextId("call_after_signin"),
      });
      expect(result.ok).toBe(true);
    }

    await run(null);
    await run({ code: "invalid_grant", status: 400 });
  });
});
