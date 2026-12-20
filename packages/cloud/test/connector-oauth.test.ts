import { env, createExecutionContext, runInDurableObject } from "cloudflare:test";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { ApiConnector } from "@tinybot/protocol";
import { handleApi } from "../src/api/index";
import { setConnectorFetchForTests } from "../src/connectors/client";
import {
  discoverOAuth,
  handleOAuthPublic,
} from "../src/connectors/oauth";
import { createExportResponse } from "../src/export/index";
import { decryptSecret, encryptSecret } from "../src/models/crypto";
import { hubStub } from "./helpers";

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
  pkce = ["S256"];
  prmRedirect = false;
  metadataDelayMs = 0;
  metadataBodySize = 0;
  authorizationServers = [this.issuer];
  rejectAccess = false;
  rejectGrant = false;
  expiresIn = 3600;

  accessToken = "access-initial";
  refreshToken = "refresh-initial";
  tokenCounter = 0;
  refreshRequests = 0;
  refreshTokensUsed: string[] = [];
  registrationCalls = 0;
  revokeCalls: Array<{ token: string; hint: string }> = [];
  tokenClientSecrets: Array<string | null> = [];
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
          resource: this.mcpUrl,
          authorization_servers: this.authorizationServers,
          scopes_supported: ["tools.read", "tools.write"],
        });
      }
      if (url.pathname === "/mcp") return this.#mcp(headers, body);
    }
    if (url.origin === this.issuer) {
      if (url.pathname === "/.well-known/oauth-authorization-server") {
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
          authorization_endpoint: this.authorizeUrl,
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
          token_endpoint_auth_method: this.dcrSecret ? "client_secret_post" : "none",
          ...(this.dcrSecret ? { client_secret: this.dcrSecret } : {}),
        });
      }
      if (url.pathname === "/token" && method === "POST") {
        return this.#token(new URLSearchParams(body ?? ""));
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

  #mcp(headers: Headers, body: string | undefined): Response {
    const authorization = headers.get("authorization");
    if (this.rejectAccess || authorization !== `Bearer ${this.accessToken}`) {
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

  async #token(params: URLSearchParams): Promise<Response> {
    this.tokenClientSecrets.push(params.get("client_secret"));
    if (this.dcrSecret && params.get("client_secret") !== this.dcrSecret) {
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
        token_type: "Bearer",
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
        token_type: "Bearer",
        expires_in: this.expiresIn,
      });
    }
    return Response.json({ error: "unsupported_grant_type" }, { status: 400 });
  }
}

function nextId(prefix: string): string {
  return `${prefix}_${Math.random().toString(36).slice(2, 10)}`;
}

async function api(path: string, init: RequestInit = {}): Promise<Response> {
  const request = new Request(`https://tinybot.test${path}`, {
    ...init,
    headers: { "content-type": "application/json", ...(init.headers ?? {}) },
  });
  return handleApi(request, env, createExecutionContext(), { deviceId: "dev_oauth" });
}

async function json<T>(response: Response): Promise<T> {
  return (await response.json()) as T;
}

async function expireStoredAccess(
  hub: ReturnType<typeof hubStub>,
  id: string,
): Promise<void> {
  const row = await connectorRow(hub, id);
  if (!row?.encrypted_secret) throw new Error("missing encrypted secret");
  const blob = JSON.parse(await decryptSecret(row.encrypted_secret, MASTER)) as {
    expiresAt?: number;
  };
  blob.expiresAt = Date.now() - 1000;
  const ciphertext = await encryptSecret(JSON.stringify(blob), MASTER);
  await runInDurableObject(hub, (_instance, state) => {
    state.storage.sql.exec(
      "UPDATE connectors SET encrypted_secret = ? WHERE id = ?",
      ciphertext,
      id,
    );
  });
}

async function connectorRow(
  hub: ReturnType<typeof hubStub>,
  id: string,
): Promise<{ encrypted_secret: string | null; oauth_json: string | null } | null> {
  return runInDurableObject(hub, (_instance, state) => {
    return (
      state.storage.sql
        .exec<{ encrypted_secret: string | null; oauth_json: string | null }>(
          "SELECT encrypted_secret, oauth_json FROM connectors WHERE id = ?",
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

beforeEach(() => {
  oauthServer = new FakeOAuthServer();
  setConnectorFetchForTests(oauthServer.fetch);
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
    expect(document.client_name).toBe("tinyBot");

    const begin = await hub.beginConnectorSignIn(created.id, "dev_oauth", "https://tinybot.test");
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
    const begin = await hub.beginConnectorSignIn(created.id, "dev_oauth", "https://tinybot.test");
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
    expect(connector.lastError).toBe("This service is not supported yet.");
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
  async function signedIn(expiresIn = 3600): Promise<{ id: string; hub: ReturnType<typeof hubStub>; begin: { authorizationUrl: string; setCookie: string } }> {
    const hub = hubStub("hub");
    oauthServer.expiresIn = expiresIn;
    const created = await createNoneConnector(oauthServer);
    await api(`/api/connectors/${created.id}/test`, { method: "POST" });
    const begin = await hub.beginConnectorSignIn(created.id, "dev_oauth", "https://tinybot.test");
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

    const fresh = await hub.beginConnectorSignIn(id, "dev_oauth", "https://tinybot.test");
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

    const other = await hub.beginConnectorSignIn(id, "other_device", "https://tinybot.test");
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
    const begin = await hub.beginConnectorSignIn(created.id, "dev_oauth", "https://tinybot.test");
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

    const cancelled = await hub.beginConnectorSignIn(created.id, "dev_oauth", "https://tinybot.test");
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
    await hub.setConnectorBotEnabled(id, bot.id, true);
    await hub.setConnectorToolPolicy(id, bot.id, "write_note", "allow");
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
    await hub.setConnectorBotEnabled(id, bot.id, true);
    await hub.setConnectorToolPolicy(id, bot.id, "search", "allow");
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
});
