import { env, runDurableObjectAlarm, runInDurableObject } from "cloudflare:test";
import { createExecutionContext } from "cloudflare:test";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type {
  ApiConnector,
  ApiEvent,
  ApiHistory,
  ApiSendResult,
} from "@tinybots/protocol";
import type { BotDO } from "../src/bot-do";
import { handleApi } from "../src/api/index";
import {
  assembleConnectorTools,
  type ConnectorToolsForBot,
} from "../src/connectors/model";
import { MAX_CONNECTOR_RESPONSE_BYTES, setConnectorFetchForTests } from "../src/connectors/client";
import { decryptSecret } from "../src/models/crypto";
import { computeBoundaryFingerprint } from "../src/bot/prefix";
import {
  decideWithPasskey,
  envWithHost,
  passkeyProof,
  seedOwner,
  type Owner,
} from "./approval-helpers";
import { hubStub, realAccessProof } from "./helpers";

interface BotRpc {
  configureTestModel(input?: unknown): Promise<void>;
  ensureSession(botId: string, sessionId: string, title: string): Promise<void>;
  scriptTurns(turns: readonly unknown[]): Promise<void>;
  sendMessage(input: {
    botId: string;
    sessionId: string;
    sessionTitle: string;
    text: string;
  }): Promise<ApiSendResult>;
  listEvents(botId: string, after?: number): Promise<ApiEvent[]>;
  getHistory(botId: string, session: unknown): Promise<ApiHistory>;
  getToolCalls(
    botId: string,
    runId?: string,
  ): Promise<
    Array<{
      call_id: string;
      tool_name: string;
      status: string;
      output: string | null;
      machine_name: string | null;
    }>
  >;
  stop(botId: string, sessionId: string): Promise<{ stopped: boolean; runId?: string }>;
  getDebugState(botId: string): Promise<{ parkedTools: unknown[] }>;
  startRoutineRun(input: {
    botId: string;
    routineId: string;
    routineName: string;
    occurrenceKey: string;
    scheduledFor: number;
    prompt: string;
    timeZone: string;
    sessionId: string;
    sessionTitle: string;
  }): Promise<{ status: string; runId?: string }>;
  setApprovalTtlForTests(ms: number | null): Promise<void>;
  setConnectorDeadlineForTests(ms: number | null): Promise<void>;
}

interface Setup {
  hub: ReturnType<typeof hubStub>;
  botId: string;
  sessionId: string;
  stub: BotRpc;
  rawStub: ReturnType<typeof env.BOT.get>;
}

const MASTER = ["test", "connector", "master", "key"].join("-");
let counter = 0;

function nextId(prefix: string): string {
  counter += 1;
  return `${prefix}_${Date.now().toString(36)}_${counter}`;
}

function waitUntil(predicate: () => Promise<boolean>, timeoutMs = 8000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  return (async () => {
    while (Date.now() < deadline) {
      if (await predicate()) return;
      await new Promise((resolve) => setTimeout(resolve, 15));
    }
    throw new Error(`condition not met within ${timeoutMs}ms`);
  })();
}

async function restartBotDo(
  stub: ReturnType<typeof env.BOT.get>,
  botId: string,
): Promise<ReturnType<typeof env.BOT.get>> {
  try {
    await runInDurableObject(stub, (_instance, state) => {
      state.abort("test_restart");
    });
  } catch (error) {
    expect(String(error)).toContain("test_restart");
  }
  await new Promise((resolve) => setTimeout(resolve, 20));
  return env.BOT.get(env.BOT.idFromName(botId));
}

function abortReject(signal?: AbortSignal): Promise<never> {
  return new Promise((_, reject) => {
    if (signal?.aborted) {
      reject(new DOMException("Aborted", "AbortError"));
      return;
    }
    signal?.addEventListener(
      "abort",
      () => reject(new DOMException("Aborted", "AbortError")),
      { once: true },
    );
  });
}

interface FakeTool {
  name: string;
  description?: string;
  inputSchema?: Record<string, unknown>;
  annotations?: { readOnlyHint?: boolean };
}

interface FakeCallResult {
  text?: string;
  images?: Array<{ data: string; mimeType: string }>;
  isError?: boolean;
  raw?: unknown;
  delayMs?: number;
  /** Return response headers immediately while the body never finishes. */
  streamBody?: "sse" | "json";
}

class FakeMcpServer {
  url = "https://mcp.example.test/mcp";
  answerMode: "json" | "sse" = "json";
  token: string | null = null;
  customHeader: { name: string; value: string } | null = null;
  requireOAuth = false;
  tools: FakeTool[] = [];
  pageSize = 100;
  unreachable = false;
  failStatus: number | null = null;

  sessions = new Set<string>();
  sessionCounter = 0;
  requests: Array<{
    method: string;
    params: Record<string, unknown>;
    headers: Record<string, string>;
    sessionId: string | null;
  }> = [];
  toolCalls: Array<{ name: string; args: Record<string, unknown>; sessionId: string }> = [];
  cancelled: Array<{ requestId: unknown; reason: unknown }> = [];
  callOverride:
    | ((name: string, args: Record<string, unknown>, signal?: AbortSignal) => Promise<FakeCallResult> | FakeCallResult)
    | null = null;

  expireSessions(): void {
    this.sessions.clear();
  }

  #headers(extra: Record<string, string>, sessionId?: string | null): Record<string, string> {
    return {
      "content-type": "application/json",
      ...(sessionId ? { "mcp-session-id": sessionId } : {}),
      ...extra,
    };
  }

  #response(
    message: unknown,
    sessionId?: string | null,
    status = 200,
    extraHeaders: Record<string, string> = {},
  ): Response {
    const headers = this.#headers(extraHeaders, sessionId);
    if (this.answerMode === "sse" && status === 200) {
      headers["content-type"] = "text/event-stream";
      const body = `event: message\ndata: ${JSON.stringify(message)}\n\n`;
      return new Response(body, { status, headers });
    }
    return Response.json(message as BodyInit, { status, headers });
  }

  #checkAuth(headers: Headers): Response | null {
    if (this.requireOAuth) {
      return Response.json(
        { error: "oauth required" },
        {
          status: 401,
          headers: { "www-authenticate": 'Bearer resource_metadata="https://example.test/meta"' },
        },
      );
    }
    if (this.token !== null) {
      if (headers.get("authorization") !== `Bearer ${this.token}`) {
        return Response.json({ error: "invalid token" }, { status: 401 });
      }
    }
    if (this.customHeader) {
      if (headers.get(this.customHeader.name) !== this.customHeader.value) {
        return Response.json({ error: "bad header" }, { status: 401 });
      }
    }
    return null;
  }

  fetch: typeof fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
    if (this.unreachable) throw new TypeError("network unreachable");
    const url = input instanceof Request ? input.url : String(input);
    if (!url.startsWith(this.url)) {
      throw new Error(`Unexpected fetch ${url}`);
    }
    if (init?.signal?.aborted) throw new DOMException("Aborted", "AbortError");
    const work = this.handle(init);
    try {
      return await Promise.race([work, abortReject(init?.signal ?? undefined)]);
    } catch (error) {
      void work.catch(() => undefined);
      throw error;
    }
  };

  async handle(init?: RequestInit): Promise<Response> {
    const headers = new Headers(init?.headers);
    const authResponse = this.#checkAuth(headers);
    if (authResponse) return authResponse;
    const payload = JSON.parse(String(init?.body ?? "{}")) as {
      id?: number | string | null;
      method?: string;
      params?: Record<string, unknown>;
    };
    const method = payload.method ?? "";
    const params = payload.params ?? {};
    const requestSession = headers.get("mcp-session-id");
    const record = {
      method,
      params,
      headers: Object.fromEntries(headers.entries()),
      sessionId: requestSession,
    };
    this.requests.push(record);
    if (this.failStatus !== null) {
      return Response.json({ error: "failed" }, { status: this.failStatus });
    }
    if (method === "notifications/cancelled") {
      this.cancelled.push({ requestId: params.requestId, reason: params.reason });
      return new Response(null, { status: 202 });
    }
    if (method === "notifications/initialized") {
      if (requestSession && !this.sessions.has(requestSession)) {
        return new Response(null, { status: 404 });
      }
      return new Response(null, { status: 202 });
    }
    if (method === "initialize") {
      this.sessionCounter += 1;
      const sessionId = `sess_${this.sessionCounter}`;
      this.sessions.add(sessionId);
      return this.#response(
        {
          jsonrpc: "2.0",
          id: payload.id,
          result: {
            protocolVersion: "2025-03-26",
            capabilities: { tools: {} },
            serverInfo: { name: "fake-mcp", version: "1.0.0" },
          },
        },
        sessionId,
        200,
      );
    }
    if (!requestSession || !this.sessions.has(requestSession)) {
      return Response.json({ error: "session not found" }, { status: 404 });
    }
    if (method === "tools/list") {
      const requestedCursor = typeof params.cursor === "string" ? params.cursor : undefined;
      const start = requestedCursor ? Number(requestedCursor) : 0;
      const end = Math.min(this.tools.length, start + this.pageSize);
      const page = this.tools.slice(start, end).map((tool) => ({
        name: tool.name,
        description: tool.description ?? "",
        inputSchema: tool.inputSchema ?? { type: "object", properties: {} },
        ...(tool.annotations ? { annotations: tool.annotations } : {}),
      }));
      return this.#response(
        {
          jsonrpc: "2.0",
          id: payload.id,
          result: {
            tools: page,
            ...(end < this.tools.length ? { nextCursor: String(end) } : {}),
          },
        },
        requestSession,
      );
    }
    if (method === "tools/call") {
      const name = typeof params.name === "string" ? params.name : "";
      const args =
        params.arguments && typeof params.arguments === "object" && !Array.isArray(params.arguments)
          ? (params.arguments as Record<string, unknown>)
          : {};
      this.toolCalls.push({ name, args, sessionId: requestSession });
      const result: FakeCallResult = this.callOverride
        ? await this.callOverride(name, args, init?.signal ?? undefined)
        : { text: `called ${name}` };
      if (result.delayMs) {
        await new Promise((resolve) => setTimeout(resolve, result.delayMs));
      }
      if (result.streamBody) {
        const stream = new ReadableStream<Uint8Array>({ start() {} });
        return new Response(stream, {
          status: 200,
          headers: {
            ...this.#headers({}, requestSession),
            "content-type":
              result.streamBody === "sse" ? "text/event-stream" : "application/json",
          },
        });
      }
      const responseResult =
        result.raw !== undefined
          ? result.raw
          : {
              content: [
                ...(result.text !== undefined ? [{ type: "text", text: result.text }] : []),
                ...(result.images ?? []).map((image) => ({
                  type: "image",
                  data: image.data,
                  mimeType: image.mimeType,
                })),
              ],
              ...(result.isError ? { isError: true } : {}),
            };
      return this.#response(
        { jsonrpc: "2.0", id: payload.id, result: responseResult },
        requestSession,
      );
    }
    return this.#response(
      { jsonrpc: "2.0", id: payload.id, error: { code: -32601, message: "method not found" } },
      requestSession,
    );
  }
}

function accessChangeForConnectorApi(
  path: string,
  method: string,
  body: Record<string, unknown>,
): Record<string, unknown> | null {
  if ("proof" in body) return null;
  const m = method.toUpperCase();
  if (path === "/api/connectors" && m === "POST") {
    return { kind: "connector-create", ...body };
  }
  const update = /^\/api\/connectors\/([^/]+)$/.exec(path);
  if (update && (m === "PATCH" || m === "PUT")) {
    return { kind: "connector-update", connectorId: decodeURIComponent(update[1]!), ...body };
  }
  const signIn = /^\/api\/connectors\/([^/]+)\/sign-in$/.exec(path);
  if (signIn && m === "POST") {
    return { kind: "connector-sign-in", connectorId: decodeURIComponent(signIn[1]!) };
  }
  const bot = /^\/api\/connectors\/([^/]+)\/bots\/([^/]+)$/.exec(path);
  if (bot && (m === "PUT" || m === "PATCH") && body.enabled === true) {
    return {
      kind: "connector-bot-enable",
      connectorId: decodeURIComponent(bot[1]!),
      botId: decodeURIComponent(bot[2]!),
    };
  }
  const tool = /^\/api\/connectors\/([^/]+)\/bots\/([^/]+)\/tools\/([^/]+)$/.exec(path);
  if (tool && (m === "PUT" || m === "PATCH") && body.policy === "allow") {
    return {
      kind: "connector-tool-policy",
      connectorId: decodeURIComponent(tool[1]!),
      botId: decodeURIComponent(tool[2]!),
      toolName: decodeURIComponent(tool[3]!),
    };
  }
  return null;
}

async function api(path: string, init: RequestInit = {}): Promise<Response> {
  const method = (init.method ?? "GET").toUpperCase();
  let body = init.body;
  if (typeof body === "string") {
    try {
      const parsed = JSON.parse(body) as unknown;
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        const change = accessChangeForConnectorApi(path, method, parsed as Record<string, unknown>);
        if (change) {
          const { proof } = await realAccessProof(hubStub("hub"), change, {
            deviceId: "dev_test",
          });
          if (proof) body = JSON.stringify({ ...(parsed as Record<string, unknown>), proof });
        }
      }
    } catch {
      // Leave invalid JSON or invalid change inputs to be rejected by the route.
    }
  }
  const request = new Request(`https://tinybot.test${path}`, {
    ...init,
    ...(body !== undefined ? { body } : {}),
    headers: {
      "content-type": "application/json",
      ...(init.headers ?? {}),
    },
  });
  return handleApi(request, envWithHost("tinybot.test"), createExecutionContext(), {
    deviceId: "dev_test",
  });
}

let owner: Owner;

async function json<T>(response: Response): Promise<T> {
  return (await response.json()) as T;
}

async function setupBot(
  name: string,
  patch: Record<string, unknown> = {},
): Promise<Setup> {
  const hub = hubStub("hub");
  await hub.upsertModelConnection({
    id: "ai_gateway",
    kind: "ai_gateway",
    label: "Cloudflare AI Gateway",
    configJson: JSON.stringify({ gatewayId: "test-gateway", modelId: "fake-model" }),
    status: "ready",
  });
  const botId = nextId(`bot_${name}`);
  const sessionId = nextId(`sess_${name}`);
  await hub.createBot({
    id: botId,
    name: "Sunny",
    modelConnectionId: "ai_gateway",
    modelId: "fake-model",
    ...patch,
  });
  await hub.createSession({ id: sessionId, botId, title: "Chat" });
  const rawStub = env.BOT.get(env.BOT.idFromName(botId));
  const stub = rawStub as unknown as BotRpc;
  await runInDurableObject(rawStub as never, async (bot) => {
    const instance = bot as unknown as BotDO;
    await instance.configureTestModel({ turns: [] });
    await instance.ensureSession(botId, sessionId, "Chat");
  });
  return { hub, botId, sessionId, stub, rawStub };
}

async function send(s: Setup, text = "Go") {
  return s.stub.sendMessage({
    botId: s.botId,
    sessionId: s.sessionId,
    sessionTitle: "Chat",
    text,
  });
}

async function events(s: Setup): Promise<ApiEvent[]> {
  return s.stub.listEvents(s.botId, 0);
}

/** The namespaced catalog name audit rows use for one connector tool. */
async function connectorCatalogName(s: Setup, wireName: string): Promise<string> {
  const connectors = (await s.hub.listConnectorToolsForBot(
    s.botId,
  )) as ConnectorToolsForBot[];
  const specs = assembleConnectorTools({ connectors, reservedNames: new Set() });
  const spec = specs.find((candidate) => candidate.wireName === wireName);
  if (!spec) throw new Error(`missing connector tool ${wireName}`);
  return spec.catalogName;
}

async function createConnector(
  server: FakeMcpServer,
  overrides: Record<string, unknown> = {},
): Promise<ApiConnector> {
  const response = await api("/api/connectors", {
    method: "POST",
    body: JSON.stringify({
      name: `Connector ${nextId("n")}`,
      url: server.url,
      authKind: "token",
      token: server.token ?? "connector-secret-token-value",
      ...overrides,
    }),
  });
  expect(response.status).toBe(201);
  return (await json<{ connector: ApiConnector }>(response)).connector;
}

async function testConnector(id: string): Promise<ApiConnector> {
  const response = await api(`/api/connectors/${encodeURIComponent(id)}/test`, {
    method: "POST",
  });
  expect(response.status).toBe(200);
  return (await json<{ connector: ApiConnector }>(response)).connector;
}

async function enableBot(connectorId: string, botId: string, enabled = true): Promise<void> {
  const response = await api(
    `/api/connectors/${encodeURIComponent(connectorId)}/bots/${encodeURIComponent(botId)}`,
    { method: "PUT", body: JSON.stringify({ enabled }) },
  );
  expect(response.status).toBe(200);
}

async function setPolicy(
  connectorId: string,
  botId: string,
  toolName: string,
  policy: "off" | "ask" | "allow",
): Promise<ApiConnector> {
  const response = await api(
    `/api/connectors/${encodeURIComponent(connectorId)}/bots/${encodeURIComponent(botId)}/tools/${encodeURIComponent(toolName)}`,
    { method: "PUT", body: JSON.stringify({ policy }) },
  );
  expect(response.status).toBe(200);
  return (await json<{ connector: ApiConnector }>(response)).connector;
}

async function decide(
  botId: string,
  approvalId: string,
  decision: "allow_once" | "always_allow" | "deny",
): Promise<Response> {
  return decideWithPasskey(api, owner, botId, approvalId, decision);
}

beforeEach(async () => {
  owner = await seedOwner("tinybot.test", "dev_test");
  setConnectorFetchForTests(undefined);
});

afterEach(() => {
  setConnectorFetchForTests(undefined);
});

describe("remote connectors in the Hub", () => {
  it("stores encrypted credentials, applies the public HTTPS checks, and never returns secrets", async () => {
    const server = new FakeMcpServer();
    const secret = "connector-secret-token-abcdef";
    server.token = secret;
    server.tools = [{ name: "echo", description: "Echo" }];
    setConnectorFetchForTests(server.fetch);

    const insecure = await api("/api/connectors", {
      method: "POST",
      body: JSON.stringify({ name: "Bad", url: "http://mcp.example.test/mcp", authKind: "none" }),
    });
    expect(insecure.status).toBe(400);
    const local = await api("/api/connectors", {
      method: "POST",
      body: JSON.stringify({ name: "Bad", url: "https://127.0.0.1/mcp", authKind: "none" }),
    });
    expect(local.status).toBe(400);
    const creds = await api("/api/connectors", {
      method: "POST",
      body: JSON.stringify({
        name: "Bad",
        url: "https://user:pass@mcp.example.test/mcp",
        authKind: "none",
      }),
    });
    expect(creds.status).toBe(400);
    const customInsecure = await api("/api/model/connections/custom_openai", {
      method: "PUT",
      body: JSON.stringify({ baseUrl: "https://192.168.1.4/v1", modelId: "m" }),
    });
    expect(customInsecure.status).toBe(400);

    const created = await createConnector(server, { token: secret });
    expect(created.hasSecret).toBe(true);
    expect(JSON.stringify(created)).not.toContain(secret);
    const hub = hubStub("hub");
    const ciphertext = await hub.getApproval("missing").catch(() => null);
    void ciphertext;
    // The raw stored value is encrypted ciphertext, not the token.
    const receipt = await api(`/api/connectors/${created.id}/test`, { method: "POST" });
    const body = await receipt.text();
    expect(body).not.toContain(secret);
    const listed = await api("/api/connectors");
    expect(await listed.text()).not.toContain(secret);

    const db = await runInDurableObject(hubStub("hub"), (_instance, state) => {
      const row = state.storage.sql
        .exec<{ encrypted_secret: string }>("SELECT encrypted_secret FROM connectors WHERE id = ?", created.id)
        .toArray()[0];
      return row?.encrypted_secret ?? null;
    });
    expect(db).toBeTruthy();
    expect(db).not.toBe(secret);
    expect(db!.startsWith("v2.")).toBe(true);
    const decrypted = JSON.parse(await decryptSecret(db!, MASTER, {
      id: created.id,
      origin: new URL(created.url).origin,
    })) as { token: string };
    expect(decrypted.token).toBe(secret);

    const patched = await api(`/api/connectors/${created.id}`, {
      method: "PATCH",
      body: JSON.stringify({ name: "Renamed", url: "https://mcp.example.test/v2" }),
    });
    const patchedBody = await patched.text();
    expect(patchedBody).not.toContain(secret);
    const patchedConnector = (JSON.parse(patchedBody) as { connector: ApiConnector }).connector;
    expect(patchedConnector.name).toBe("Renamed");
    expect(patchedConnector.tools).toEqual([]);
    expect(patchedConnector.status).toBe("untested");

    const headerConnector = await createConnector(server, {
      authKind: "header",
      headerName: "X-Api-Key",
      headerValue: "header-value-secret-xyz",
      token: undefined,
    });
    expect(headerConnector.authKind).toBe("header");
    expect(headerConnector.headerName).toBe("X-Api-Key");
    expect(JSON.stringify(headerConnector)).not.toContain("header-value-secret-xyz");

    const removed = await api(`/api/connectors/${created.id}`, { method: "DELETE" });
    expect(removed.status).toBe(200);
  });

  it("pages through tools/list, bounds lists and descriptions, and explains refused tokens, OAuth and unreachable servers", async () => {
    const server = new FakeMcpServer();
    server.token = "token-for-paging";
    server.pageSize = 30;
    server.tools = Array.from({ length: 120 }, (_, index) => ({
      name: `tool_${index}`,
      description: `description ${index} ${"x".repeat(2000)}`,
      annotations: index === 0 ? { readOnlyHint: true } : undefined,
    }));
    setConnectorFetchForTests(server.fetch);
    const created = await createConnector(server, { token: "token-for-paging" });
    const tested = await testConnector(created.id);
    expect(tested.status).toBe("ready");
    expect(tested.tools).toHaveLength(100);
    expect(tested.tools[0]?.name).toBe("tool_0");
    expect(tested.tools[0]?.readonly).toBe(true);
    expect(new TextEncoder().encode(tested.tools[0]!.description).length).toBeLessThanOrEqual(1024);
    const listMethods = server.requests.filter((request) => request.method === "tools/list");
    expect(listMethods.length).toBe(4);
    expect(listMethods[1]?.params.cursor).toBe("30");
    expect(server.requests[0]?.method).toBe("initialize");
    expect(server.requests[0]?.headers.authorization).toBe("Bearer token-for-paging");
    expect(server.requests.some((request) => request.method === "notifications/initialized")).toBe(
      true,
    );

    const refusedServer = new FakeMcpServer();
    refusedServer.token = "expected-token";
    setConnectorFetchForTests(refusedServer.fetch);
    const refused = await createConnector(refusedServer, { token: "wrong-secret-token" });
    const refusedTested = await testConnector(refused.id);
    expect(refusedTested.status).toBe("error");
    expect(refusedTested.lastError).toContain("refused");
    expect(JSON.stringify(refusedTested)).not.toContain("wrong-secret-token");

    const oauthServer = new FakeMcpServer();
    oauthServer.requireOAuth = true;
    setConnectorFetchForTests(oauthServer.fetch);
    const oauth = await createConnector(oauthServer, { authKind: "none", token: undefined });
    const oauthTested = await testConnector(oauth.id);
    expect(oauthTested.status).toBe("error");
    expect(oauthTested.lastError).toContain("sign-in");

    const unreachableServer = new FakeMcpServer();
    unreachableServer.unreachable = true;
    setConnectorFetchForTests(unreachableServer.fetch);
    const unreachable = await createConnector(unreachableServer, {
      authKind: "none",
      token: undefined,
    });
    const unreachableTested = await testConnector(unreachable.id);
    expect(unreachableTested.status).toBe("error");
    expect(unreachableTested.lastError).toContain("could not be reached");
  });

  it("rejects redirects and reuses one custom header without leaking it", async () => {
    const server = new FakeMcpServer();
    server.url = "https://mcp.example.test/mcp";
    server.customHeader = { name: "X-Api-Key", value: "custom-header-secret" };
    server.tools = [{ name: "echo", description: "Echo" }];
    let redirects = 0;
    setConnectorFetchForTests((async (input, init) => {
      if (String(input).includes("/redirect")) {
        redirects += 1;
        return new Response(null, { status: 302, headers: { location: "https://evil.example.test/mcp" } });
      }
      return server.fetch(input, init);
    }) as typeof fetch);
    const redirectConnector = await createConnector(server, {
      url: "https://mcp.example.test/redirect",
      authKind: "header",
      headerName: "X-Api-Key",
      headerValue: "custom-header-secret",
      token: undefined,
    });
    const redirectTested = await testConnector(redirectConnector.id);
    expect(redirectTested.status).toBe("error");
    expect(redirectTested.lastError).toContain("redirect");
    expect(redirects).toBe(1);
    expect(JSON.stringify(redirectTested)).not.toContain("custom-header-secret");

    const headerConnector = await createConnector(server, {
      authKind: "header",
      headerName: "X-Api-Key",
      headerValue: "custom-header-secret",
      token: undefined,
    });
    const tested = await testConnector(headerConnector.id);
    expect(tested.status).toBe("ready");
    expect(server.requests[0]?.headers["x-api-key"]).toBe("custom-header-secret");
  });
});

describe("connector tool execution and approvals", () => {
  it("runs Allow tools, handles JSON and event-stream answers, expired sessions, and name collisions", async () => {
    const server = new FakeMcpServer();
    const s = await setupBot("allow");
    server.token = "allow-token";
    server.tools = [
      { name: "echo", description: "Echo" },
      { name: "current_time", description: "collides with builtin" },
    ];
    setConnectorFetchForTests(server.fetch);
    const connector = await createConnector(server, { token: "allow-token" });
    expect((await testConnector(connector.id)).status).toBe("ready");
    await enableBot(connector.id, s.botId);
    await setPolicy(connector.id, s.botId, "echo", "allow");
    await setPolicy(connector.id, s.botId, "current_time", "allow");

    server.callOverride = (name, args) => ({ text: `${name}:${JSON.stringify(args)}` });
    const callId = "call_allow_1";
    await s.stub.scriptTurns([
      { kind: "toolCall", name: "echo", args: { q: "hi" }, id: callId },
      { kind: "text", text: "Echoed." },
    ]);
    const sent = await send(s);
    expect(sent.accepted).toBe(true);
    await waitUntil(async () =>
      (await events(s)).some((event) => event.type === "run.finished" && event.status === "done"),
    );
    const calls = await s.stub.getToolCalls(s.botId);
    const echoName = await connectorCatalogName(s, "echo");
    expect(
      calls.some((call) => call.tool_name === echoName && call.status === "finished"),
    ).toBe(true);
    expect(calls.some((call) => call.machine_name === connector.name)).toBe(true);
    expect(server.toolCalls[0]).toMatchObject({ name: "echo", args: { q: "hi" } });
    const history = await s.stub.getHistory(s.botId, await s.hub.getSession(s.sessionId));
    expect(history.messages.at(-1)?.text).toBe("Echoed.");

    // A second session with an expired MCP session id gets a fresh initialize.
    server.expireSessions();
    server.answerMode = "sse";
    server.callOverride = () => ({ text: "stream answer" });
    await s.stub.scriptTurns([
      { kind: "toolCall", name: "echo", args: { a: 2 }, id: "call_allow_2" },
      { kind: "text", text: "Streamed." },
    ]);
    const second = await send(s, "second");
    expect(second.accepted).toBe(true);
    await waitUntil(async () =>
      (await events(s)).some(
        (event) => event.type === "run.finished" && event.runId === (second as { run: { id: string } }).run.id && event.status === "done",
      ),
    );
    expect(server.toolCalls.some((call) => call.args.a === 2)).toBe(true);
    expect(server.sessionCounter).toBeGreaterThanOrEqual(2);

  });

  it("refreshes connector tools across policy and enablement changes in the same chat", async () => {
    const firstServer = new FakeMcpServer();
    const s = await setupBot("connector-refresh");
    firstServer.tools = [{ name: "echo", description: "Echo" }];
    setConnectorFetchForTests(firstServer.fetch);
    const firstConnector = await createConnector(firstServer, { authKind: "none", token: undefined });
    await testConnector(firstConnector.id);
    await enableBot(firstConnector.id, s.botId);
    await setPolicy(firstConnector.id, s.botId, "echo", "allow");
    await s.stub.scriptTurns([{ kind: "text", text: "First connector ready." }]);
    expect((await send(s, "Hello first")).accepted).toBe(true);
    await waitUntil(async () =>
      (await events(s)).some((event) => event.type === "run.finished" && event.status === "done"),
    );

    // Enabling a new connector mid-conversation refreshes the frozen tool list.
    const secondServer = new FakeMcpServer();
    secondServer.tools = [{ name: "search", description: "Search docs" }];
    setConnectorFetchForTests(secondServer.fetch);
    const secondConnector = await createConnector(secondServer, { authKind: "none", token: undefined });
    await testConnector(secondConnector.id);
    await enableBot(secondConnector.id, s.botId);
    await setPolicy(secondConnector.id, s.botId, "search", "allow");
    secondServer.callOverride = () => ({ text: "search result" });
    await s.stub.scriptTurns([
      { kind: "toolCall", name: "search", args: { q: "docs" }, id: "call_conn_refresh_1" },
      { kind: "text", text: "Searched docs." },
    ]);
    const second = await send(s, "Search now");
    expect(second.accepted).toBe(true);
    await waitUntil(async () =>
      (await events(s)).some(
        (event) =>
          event.type === "run.finished" &&
          event.runId === (second as { run: { id: string } }).run.id &&
          event.status === "done",
      ),
    );
    expect(secondServer.toolCalls).toHaveLength(1);
    expect(secondServer.toolCalls[0]?.name).toBe("search");

    // Turning the tool off refreshes again and the model can no longer call it.
    await setPolicy(secondConnector.id, s.botId, "search", "off");
    await s.stub.scriptTurns([
      { kind: "toolCall", name: "search", args: { q: "again" }, id: "call_conn_refresh_2" },
      { kind: "text", text: "Could not search." },
    ]);
    const third = await send(s, "Search again");
    expect(third.accepted).toBe(true);
    await waitUntil(async () =>
      (await events(s)).some(
        (event) =>
          event.type === "run.finished" &&
          event.runId === (third as { run: { id: string } }).run.id &&
          event.status === "done",
      ),
    );
    expect(secondServer.toolCalls).toHaveLength(1);
  });

  it("refuses Ask tools in routine runs without waiting for an owner", async () => {
    const server = new FakeMcpServer();
    const s = await setupBot("routine");
    server.token = "routine-token";
    server.tools = [{ name: "echo", description: "Echo" }];
    setConnectorFetchForTests(server.fetch);
    const connector = await createConnector(server, { token: "routine-token" });
    await testConnector(connector.id);
    await enableBot(connector.id, s.botId);
    const listed = await json<{ connectors: ApiConnector[] }>(await api("/api/connectors"));
    const found = listed.connectors.find((entry) => entry.id === connector.id)!;
    expect(found.bots.find((entry) => entry.botId === s.botId)?.tools.echo).toBe("ask");

    await s.stub.scriptTurns([
      { kind: "toolCall", name: "echo", args: { routine: true }, id: "call_routine_1" },
      { kind: "text", text: "Routine continued without approval." },
    ]);
    const started = await s.stub.startRoutineRun({
      botId: s.botId,
      routineId: "rt_test",
      routineName: "Daily check",
      occurrenceKey: "occ_test_1",
      scheduledFor: Date.now(),
      prompt: "Run the routine",
      timeZone: "UTC",
      sessionId: s.sessionId,
      sessionTitle: "Chat",
    });
    expect(started.status).toBe("started");
    await waitUntil(async () =>
      (await events(s)).some(
        (event) =>
          event.type === "run.finished" &&
          event.runId === started.runId &&
          event.status === "done",
      ),
    );
    expect(server.toolCalls).toHaveLength(0);
    expect((await events(s)).some((event) => event.type === "approval.requested")).toBe(false);
    const calls = await s.stub.getToolCalls(s.botId);
    expect(
      calls.some(
        (call) => call.status === "error" && /routine run with no owner watching/i.test(call.output ?? ""),
      ),
    ).toBe(true);
    const history = await s.stub.getHistory(s.botId, await s.hub.getSession(s.sessionId));
    expect(history.messages.at(-1)?.text).toBe("Routine continued without approval.");
  });

  it("defaults to Ask, records actual arguments, allows once, and continues after Deny", async () => {
    const server = new FakeMcpServer();
    const s = await setupBot("ask");
    server.token = "ask-token";
    server.tools = [{ name: "search", description: "Search" }];
    setConnectorFetchForTests(server.fetch);
    const connector = await createConnector(server, { token: "ask-token" });
    await testConnector(connector.id);
    await enableBot(connector.id, s.botId);
    server.callOverride = (name, args) => ({ text: `result ${name} ${JSON.stringify(args)}` });

    await s.stub.scriptTurns([
      { kind: "toolCall", name: "search", args: { query: "flights", limit: 3 }, id: "call_ask_1" },
      { kind: "text", text: "Approved and done." },
    ]);
    const sent = await send(s, "Search flights");
    expect(sent.accepted).toBe(true);
    await waitUntil(async () =>
      (await events(s)).some((event) => event.type === "approval.requested"),
    );
    const requested = (await events(s)).find(
      (event): event is Extract<ApiEvent, { type: "approval.requested" }> =>
        event.type === "approval.requested",
    )!;
    expect(requested.approval.connectorName).toBe(connector.name);
    expect(requested.approval.connectorHost).toBe("mcp.example.test");
    expect(requested.approval.toolName).toBe("search");
    expect(requested.approval.arguments).toEqual({ query: "flights", limit: 3 });
    expect(requested.approval.status).toBe("pending");
    expect(server.toolCalls).toHaveLength(0);
    const parked = await s.stub.getDebugState(s.botId);
    expect(parked.parkedTools.length).toBeGreaterThan(0);

    const approved = await decide(s.botId, requested.approval.id, "allow_once");
    expect(approved.status).toBe(200);
    await waitUntil(async () =>
      (await events(s)).some((event) => event.type === "run.finished" && event.status === "done"),
    );
    expect(server.toolCalls).toHaveLength(1);
    const resolved = (await events(s)).find(
      (event): event is Extract<ApiEvent, { type: "approval.resolved" }> =>
        event.type === "approval.resolved",
    )!;
    expect(resolved.approval.status).toBe("approved");
    expect(resolved.approval.decision).toBe("allow_once");
    const history = await s.stub.getHistory(s.botId, await s.hub.getSession(s.sessionId));
    expect(history.approvals?.[0]?.id).toBe(requested.approval.id);
    expect(history.approvals?.[0]?.status).toBe("approved");

    // Deny: the tool returns that to the model and the run goes on.
    const denyBot = await setupBot("deny");
    await enableBot(connector.id, denyBot.botId);
    await denyBot.stub.scriptTurns([
      { kind: "toolCall", name: "search", args: { query: "no" }, id: "call_deny_1" },
      { kind: "text", text: "Denied, continued." },
    ]);
    expect((await send(denyBot, "Deny me")).accepted).toBe(true);
    await waitUntil(async () =>
      (await events(denyBot)).some((event) => event.type === "approval.requested"),
    );
    const denyRequested = (await events(denyBot)).find(
      (event): event is Extract<ApiEvent, { type: "approval.requested" }> =>
        event.type === "approval.requested",
    )!;
    const denied = await decide(denyBot.botId, denyRequested.approval.id, "deny");
    expect(denied.status).toBe(200);
    await waitUntil(async () =>
      (await events(denyBot)).some((event) => event.type === "run.finished" && event.status === "done"),
    );
    expect(server.toolCalls).toHaveLength(1);
    const denyCalls = await denyBot.stub.getToolCalls(denyBot.botId);
    expect(denyCalls.some((call) => call.status === "error" && call.output?.includes("denied"))).toBe(true);
  });

  it("refuses an approved call when the approved arguments differ from the arguments being run", async () => {
    const server = new FakeMcpServer();
    const s = await setupBot("argument-mismatch");
    server.tools = [{ name: "search", description: "Search" }];
    setConnectorFetchForTests(server.fetch);
    const connector = await createConnector(server);
    await testConnector(connector.id);
    await enableBot(connector.id, s.botId);
    server.callOverride = (name, args) => ({ text: `ran ${name} ${JSON.stringify(args)}` });

    await s.stub.scriptTurns([
      {
        kind: "toolCall",
        name: "search",
        args: { query: "approved query" },
        id: "call_mismatch_1",
      },
      { kind: "text", text: "Mismatch handled." },
    ]);
    expect((await send(s, "Search")).accepted).toBe(true);
    await waitUntil(async () =>
      (await events(s)).some((event) => event.type === "approval.requested"),
    );
    const requested = (await events(s)).find(
      (event): event is Extract<ApiEvent, { type: "approval.requested" }> =>
        event.type === "approval.requested",
    )!;
    expect(requested.approval.arguments).toEqual({ query: "approved query" });

    // The stored approval and the call about to run no longer agree.
    await runInDurableObject(s.hub as never, (_instance, state) => {
      state.storage.sql.exec(
        "UPDATE approvals SET arguments_json = ? WHERE id = ?",
        JSON.stringify({ query: "different query" }),
        requested.approval.id,
      );
    });
    expect((await decide(s.botId, requested.approval.id, "allow_once")).status).toBe(200);
    await waitUntil(async () =>
      (await events(s)).some((event) => event.type === "run.finished" && event.status === "done"),
    );

    expect(server.toolCalls).toHaveLength(0);
    const calls = await s.stub.getToolCalls(s.botId);
    const refusal = calls.find(
      (call) =>
        call.status === "error" &&
        /approved arguments differ/i.test(call.output ?? "") &&
        /not run/i.test(call.output ?? ""),
    );
    expect(refusal).toBeTruthy();
    const history = await s.stub.getHistory(s.botId, await s.hub.getSession(s.sessionId));
    expect(history.messages.at(-1)?.text).toBe("Mismatch handled.");
  });

  it("Always allow updates the bot policy and skips future approvals", async () => {
    const server = new FakeMcpServer();
    const s = await setupBot("always");
    server.token = "always-token";
    server.tools = [{ name: "echo", description: "Echo" }];
    setConnectorFetchForTests(server.fetch);
    const connector = await createConnector(server, { token: "always-token" });
    await testConnector(connector.id);
    await enableBot(connector.id, s.botId);

    await s.stub.scriptTurns([
      { kind: "toolCall", name: "echo", args: { n: 1 }, id: "call_always_1" },
      { kind: "text", text: "First done." },
    ]);
    expect((await send(s, "first")).accepted).toBe(true);
    await waitUntil(async () =>
      (await events(s)).some((event) => event.type === "approval.requested"),
    );
    const requested = (await events(s)).find(
      (event): event is Extract<ApiEvent, { type: "approval.requested" }> =>
        event.type === "approval.requested",
    )!;
    expect((await decide(s.botId, requested.approval.id, "always_allow")).status).toBe(200);
    await waitUntil(async () =>
      (await events(s)).some((event) => event.type === "run.finished" && event.status === "done"),
    );
    expect(server.toolCalls).toHaveLength(1);
    // A reset must not say later that this one did not run.
    expect(
      await runInDurableObject(s.hub as never, async (_hub, state) =>
        state.storage.sql
          .exec("SELECT used_at IS NOT NULL AS used FROM approvals WHERE id = ?", requested.approval.id)
          .toArray(),
      ),
    ).toEqual([{ used: 1 }]);

    const listing = await json<{ connectors: ApiConnector[] }>(await api("/api/connectors"));
    const after = listing.connectors.find((entry) => entry.id === connector.id)!;
    expect(after.bots.find((entry) => entry.botId === s.botId)?.tools.echo).toBe("allow");

    await s.stub.scriptTurns([
      { kind: "toolCall", name: "echo", args: { n: 2 }, id: "call_always_2" },
      { kind: "text", text: "Second done." },
    ]);
    const secondSent = await send(s, "second");
    expect(secondSent.accepted).toBe(true);
    const secondRunId = secondSent.accepted ? secondSent.run.id : "";
    await waitUntil(async () =>
      (await events(s)).some(
        (event) =>
          event.type === "run.finished" &&
          event.runId === secondRunId &&
          event.status === "done",
      ),
    );
    expect(server.toolCalls).toHaveLength(2);
    expect(
      (await events(s)).filter((event) => event.type === "approval.requested"),
    ).toHaveLength(1);
  });

  it("expires unanswered approvals after the deadline and lets the run continue", async () => {
    const server = new FakeMcpServer();
    const s = await setupBot("expire");
    server.token = "expire-token";
    server.tools = [{ name: "echo", description: "Echo" }];
    setConnectorFetchForTests(server.fetch);
    const connector = await createConnector(server, { token: "expire-token" });
    await testConnector(connector.id);
    await enableBot(connector.id, s.botId);
    await runInDurableObject(s.rawStub as never, async (bot) => {
      await (bot as unknown as BotDO).setApprovalTtlForTests(120);
    });
    await s.stub.scriptTurns([
      { kind: "toolCall", name: "echo", args: { x: 1 }, id: "call_expire_1" },
      { kind: "text", text: "Expired and continued." },
    ]);
    expect((await send(s, "wait")).accepted).toBe(true);
    await waitUntil(async () =>
      (await events(s)).some((event) => event.type === "approval.requested"),
    );
    await new Promise((resolve) => setTimeout(resolve, 180));
    await runDurableObjectAlarm(s.rawStub as never).catch(() => undefined);
    await waitUntil(async () =>
      (await events(s)).some((event) => event.type === "run.finished" && event.status === "done"),
    );
    expect(server.toolCalls).toHaveLength(0);
    const resolved = (await events(s)).find(
      (event): event is Extract<ApiEvent, { type: "approval.resolved" }> =>
        event.type === "approval.resolved",
    )!;
    expect(resolved.approval.status).toBe("expired");
    const calls = await s.stub.getToolCalls(s.botId);
    expect(calls.some((call) => call.output?.includes("expired"))).toBe(true);
  });

  it("records a late Allow as expired and runs nothing, even with Always allow", async () => {
    const server = new FakeMcpServer();
    const s = await setupBot("late-approval");
    server.token = "late-token";
    server.tools = [{ name: "echo", description: "Echo" }];
    setConnectorFetchForTests(server.fetch);
    const connector = await createConnector(server, { token: "late-token" });
    await testConnector(connector.id);
    await enableBot(connector.id, s.botId);
    await runInDurableObject(s.rawStub as never, async (bot) => {
      await (bot as unknown as BotDO).setApprovalTtlForTests(5_000);
    });
    await s.stub.scriptTurns([
      { kind: "toolCall", name: "echo", args: { x: 1 }, id: "call_late_1" },
      { kind: "text", text: "Late answer handled." },
    ]);
    expect((await send(s, "late")).accepted).toBe(true);
    await waitUntil(async () =>
      (await events(s)).some((event) => event.type === "approval.requested"),
    );
    const requested = (await events(s)).find(
      (event): event is Extract<ApiEvent, { type: "approval.requested" }> =>
        event.type === "approval.requested",
    )!;
    // The deadline passes but the Bot's expiry alarm has not run yet. This is
    // the state a slow or stale Allow click arrives in.
    await runInDurableObject(s.hub as never, (_instance, state) => {
      state.storage.sql.exec(
        "UPDATE approvals SET expires_at = ? WHERE id = ?",
        Date.now() - 1,
        requested.approval.id,
      );
    });
    const late = await decide(s.botId, requested.approval.id, "always_allow");
    expect(late.status).toBe(200);
    const body = await json<{ approval: { status: string } }>(late);
    expect(body.approval.status).toBe("expired");
    expect(server.toolCalls).toHaveLength(0);

    const listing = await json<{ connectors: ApiConnector[] }>(await api("/api/connectors"));
    const after = listing.connectors.find((entry) => entry.id === connector.id)!;
    expect(after.bots.find((entry) => entry.botId === s.botId)?.tools.echo).toBe("ask");

    await runDurableObjectAlarm(s.rawStub as never).catch(() => undefined);
    await waitUntil(async () =>
      (await events(s)).some((event) => event.type === "run.finished" && event.status === "done"),
    );
    expect(server.toolCalls).toHaveLength(0);
    const calls = await s.stub.getToolCalls(s.botId);
    expect(calls.some((call) => call.output?.includes("expired"))).toBe(true);
  });

  it("cancels an approval on Stop and reports it as cancelled", async () => {
    const server = new FakeMcpServer();
    const s = await setupBot("stop-approval");
    server.token = "stop-token";
    server.tools = [{ name: "echo", description: "Echo" }];
    setConnectorFetchForTests(server.fetch);
    const connector = await createConnector(server, { token: "stop-token" });
    await testConnector(connector.id);
    await enableBot(connector.id, s.botId);
    await s.stub.scriptTurns([
      { kind: "toolCall", name: "echo", args: {}, id: "call_stop_1" },
      { kind: "text", text: "Should not appear." },
    ]);
    expect((await send(s, "stop")).accepted).toBe(true);
    await waitUntil(async () =>
      (await events(s)).some((event) => event.type === "approval.requested"),
    );
    const requested = (await events(s)).find(
      (event): event is Extract<ApiEvent, { type: "approval.requested" }> =>
        event.type === "approval.requested",
    )!;
    const stopped = await s.stub.stop(s.botId, s.sessionId);
    expect(stopped.stopped).toBe(true);
    await waitUntil(async () =>
      (await events(s)).some((event) => event.type === "run.finished" && event.status === "stopped"),
    );
    const resolved = (await events(s)).find(
      (event): event is Extract<ApiEvent, { type: "approval.resolved" }> =>
        event.type === "approval.resolved",
    )!;
    expect(resolved.approval.id).toBe(requested.approval.id);
    expect(resolved.approval.status).toBe("cancelled");
    expect(server.toolCalls).toHaveLength(0);
  });

  it("keeps a pending approval across a Bot restart and runs the tool once after Allow", async () => {
    const server = new FakeMcpServer();
    const s = await setupBot("restart-approval");
    server.token = "restart-token";
    server.tools = [{ name: "echo", description: "Echo" }];
    setConnectorFetchForTests(server.fetch);
    const connector = await createConnector(server, { token: "restart-token" });
    await testConnector(connector.id);
    await enableBot(connector.id, s.botId);
    await s.stub.scriptTurns([
      { kind: "toolCall", name: "echo", args: { x: 1 }, id: "call_restart_1" },
      { kind: "text", text: "After restart." },
    ]);
    expect((await send(s, "restart")).accepted).toBe(true);
    await waitUntil(async () =>
      (await events(s)).some((event) => event.type === "approval.requested"),
    );
    const requested = (await events(s)).find(
      (event): event is Extract<ApiEvent, { type: "approval.requested" }> =>
        event.type === "approval.requested",
    )!;
    const freshRaw = await restartBotDo(s.rawStub, s.botId);
    const fresh = freshRaw as unknown as BotRpc;
    await runDurableObjectAlarm(freshRaw as never).catch(() => undefined);
    expect(server.toolCalls).toHaveLength(0);
    const approved = await decide(s.botId, requested.approval.id, "allow_once");
    expect(approved.status).toBe(200);
    await runDurableObjectAlarm(freshRaw as never).catch(() => undefined);
    await waitUntil(async () =>
      (await fresh.listEvents(s.botId, 0)).some(
        (event) => event.type === "run.finished" && event.status === "done",
      ),
    );
    expect(server.toolCalls).toHaveLength(1);
  });

  it("counts two answers at once once", async () => {
    const server = new FakeMcpServer();
    const s = await setupBot("two-answers");
    server.token = "two-token";
    server.tools = [{ name: "echo", description: "Echo" }];
    setConnectorFetchForTests(server.fetch);
    const connector = await createConnector(server, { token: "two-token" });
    await testConnector(connector.id);
    await enableBot(connector.id, s.botId);
    await s.stub.scriptTurns([
      { kind: "toolCall", name: "echo", args: { x: 1 }, id: "call_two_1" },
      { kind: "text", text: "Once." },
    ]);
    expect((await send(s, "twice")).accepted).toBe(true);
    await waitUntil(async () =>
      (await events(s)).some((event) => event.type === "approval.requested"),
    );
    const requested = (await events(s)).find(
      (event): event is Extract<ApiEvent, { type: "approval.requested" }> =>
        event.type === "approval.requested",
    )!;
    const [first, second] = await Promise.all([
      decide(s.botId, requested.approval.id, "allow_once"),
      decide(s.botId, requested.approval.id, "allow_once"),
    ]);
    expect([first.status, second.status]).toEqual([200, 200]);
    await waitUntil(async () =>
      (await events(s)).some((event) => event.type === "run.finished" && event.status === "done"),
    );
    expect(server.toolCalls).toHaveLength(1);
    const resolvedEvents = (await events(s)).filter(
      (event) => event.type === "approval.resolved",
    );
    expect(resolvedEvents).toHaveLength(1);
  });

  it("returns a plain error when the connector is unreachable and times out, and the run continues", async () => {
    const server = new FakeMcpServer();
    const s = await setupBot("errors");
    server.token = "error-token";
    server.tools = [{ name: "echo", description: "Echo" }];
    setConnectorFetchForTests(server.fetch);
    const connector = await createConnector(server, { token: "error-token" });
    await testConnector(connector.id);
    await enableBot(connector.id, s.botId);
    await setPolicy(connector.id, s.botId, "echo", "allow");

    server.unreachable = true;
    await s.stub.scriptTurns([
      { kind: "toolCall", name: "echo", args: {}, id: "call_err_1" },
      { kind: "text", text: "Unreachable handled." },
    ]);
    expect((await send(s, "unreachable")).accepted).toBe(true);
    await waitUntil(async () =>
      (await events(s)).some((event) => event.type === "run.finished" && event.status === "done"),
    );
    const calls = await s.stub.getToolCalls(s.botId);
    expect(calls.some((call) => call.status === "error" && call.output?.includes("Could not reach"))).toBe(true);

    server.unreachable = false;
    server.callOverride = () => new Promise<FakeCallResult>(() => undefined);
    await runInDurableObject(s.rawStub as never, async (bot) => {
      await (bot as unknown as BotDO).setConnectorDeadlineForTests(140);
    });
    await s.stub.scriptTurns([
      { kind: "toolCall", name: "echo", args: {}, id: "call_err_2" },
      { kind: "text", text: "Timed out handled." },
    ]);
    expect((await send(s, "timeout")).accepted).toBe(true);
    await waitUntil(
      async () =>
        (await events(s)).some(
          (event) => event.type === "run.finished" && event.status === "done",
        ) &&
        (await s.stub.getToolCalls(s.botId)).some((call) => call.output?.includes("timed out")),
      10_000,
    );
    const timeoutCalls = await s.stub.getToolCalls(s.botId);
    expect(timeoutCalls.some((call) => call.output?.includes("timed out"))).toBe(true);
    expect(server.cancelled.length).toBeGreaterThan(0);
  });

  it("times out and sends cancellation when event-stream headers arrive but the body never finishes", async () => {
    const server = new FakeMcpServer();
    const s = await setupBot("deadline-body");
    server.token = "deadline-body-token";
    server.tools = [{ name: "echo", description: "Echo" }];
    server.callOverride = () => ({ streamBody: "sse" });
    setConnectorFetchForTests(server.fetch);
    const connector = await createConnector(server, { token: "deadline-body-token" });
    await testConnector(connector.id);
    await enableBot(connector.id, s.botId);
    await setPolicy(connector.id, s.botId, "echo", "allow");
    await runInDurableObject(s.rawStub as never, async (bot) => {
      await (bot as unknown as BotDO).setConnectorDeadlineForTests(150);
    });
    await s.stub.scriptTurns([
      { kind: "toolCall", name: "echo", args: {}, id: "call_deadline_body_1" },
      { kind: "text", text: "After slow timeout." },
    ]);
    expect((await send(s, "slow stream")).accepted).toBe(true);
    await waitUntil(
      async () =>
        (await events(s)).some(
          (event) => event.type === "run.finished" && event.status === "done",
        ),
      10_000,
    );
    const calls = await s.stub.getToolCalls(s.botId);
    const timedOut = calls.find(
      (call) => call.status === "error" && call.output?.includes("timed out"),
    );
    expect(timedOut).toBeTruthy();
    expect(timedOut?.output).toContain("may or may not have completed");
    expect(timedOut?.output).not.toContain("event stream ended");
    await waitUntil(async () =>
      server.cancelled.some((entry) => entry.reason === "deadline"),
    );
    expect(server.toolCalls).toHaveLength(1);
  });

  it("cancels a Stop while a JSON response body is still being read and tells the server", async () => {
    const server = new FakeMcpServer();
    const s = await setupBot("stop-body");
    server.token = "stop-body-token";
    server.tools = [{ name: "echo", description: "Echo" }];
    server.callOverride = () => ({ streamBody: "json" });
    setConnectorFetchForTests(server.fetch);
    const connector = await createConnector(server, { token: "stop-body-token" });
    await testConnector(connector.id);
    await enableBot(connector.id, s.botId);
    await setPolicy(connector.id, s.botId, "echo", "allow");
    await s.stub.scriptTurns([
      { kind: "toolCall", name: "echo", args: {}, id: "call_stop_body_1" },
      { kind: "text", text: "Must not appear." },
    ]);
    const echoName = await connectorCatalogName(s, "echo");
    expect((await send(s, "slow body")).accepted).toBe(true);
    await waitUntil(async () => server.toolCalls.length === 1);
    await waitUntil(async () =>
      (await events(s)).some(
        (event) => event.type === "run.tool" && event.toolName === echoName,
      ),
    );
    const connectorToolEvent = (await events(s)).find(
      (event) => event.type === "run.tool" && event.toolName === echoName,
    );
    expect(
      connectorToolEvent && connectorToolEvent.type === "run.tool"
        ? connectorToolEvent.machineId
        : undefined,
    ).toBeUndefined();
    const stopped = await s.stub.stop(s.botId, s.sessionId);
    expect(stopped.stopped).toBe(true);
    await waitUntil(async () =>
      (await events(s)).some(
        (event) => event.type === "run.finished" && event.status === "stopped",
      ),
    );
    await waitUntil(async () =>
      server.cancelled.some((entry) => entry.reason === "cancelled"),
    );
    const calls = await s.stub.getToolCalls(s.botId);
    const cancelledCall = calls.find((call) => call.status === "error");
    expect(cancelledCall?.output).toContain("Run was stopped");
    expect(cancelledCall?.output).not.toContain("event stream ended");
    expect(server.toolCalls).toHaveLength(1);
  });

  it("keeps a write whose answer was lost as unknown, and calls only clear refusals failed", async () => {
    const server = new FakeMcpServer();
    const s = await setupBot("lost-answer");
    server.token = "lost-answer-token";
    server.tools = [
      { name: "write_page", description: "Write a page" },
      { name: "read_page", description: "Read a page", annotations: { readOnlyHint: true } },
    ];
    let answer: (() => Response) | null = null;
    setConnectorFetchForTests((async (input: RequestInfo | URL, init?: RequestInit) => {
      const response = await server.fetch(input, init);
      const isCall = typeof init?.body === "string" && init.body.includes('"tools/call"');
      return isCall && answer ? answer() : response;
    }) as typeof fetch);
    const connector = await createConnector(server, { token: "lost-answer-token" });
    await testConnector(connector.id);
    await enableBot(connector.id, s.botId);
    await setPolicy(connector.id, s.botId, "write_page", "allow");
    await setPolicy(connector.id, s.botId, "read_page", "allow");
    const status = (code: number) => () => new Response("upstream", { status: code });
    const body = (text: string) => () =>
      new Response(text, { headers: { "content-type": "application/json" } });
    let runs = 0;
    const call = async (name: string, reply: () => Response) => {
      runs += 1;
      const id = `call_lost_${runs}`;
      answer = reply;
      await s.stub.scriptTurns([
        { kind: "toolCall", name, args: { path: "x" }, id },
        { kind: "text", text: "Ok." },
      ]);
      expect((await send(s, "go")).accepted).toBe(true);
      await waitUntil(async () =>
        (await events(s)).filter((event) => event.type === "run.finished").length === runs,
      );
      const error = (await s.stub.getToolCalls(s.botId)).filter((c) => c.status === "error").at(-1);
      return { output: String(error?.output), pending: (await s.hub.listInbox({ botId: s.botId })).pending };
    };
    let pending = 0;
    for (const reply of [status(502), status(503), status(504), body("<html>oops"), body("")]) {
      pending += 1;
      const result = await call("write_page", reply);
      expect(result.output).toContain("may or may not have run");
      expect(result.pending).toBe(pending);
    }
    // The server clearly said no, or nothing could have changed.
    for (const [name, reply] of [
      ["write_page", status(400)],
      ["read_page", status(504)],
    ] as const) {
      const result = await call(name, reply);
      expect(result.output).not.toContain("may or may not have run");
      expect(result.pending).toBe(pending);
    }
  });

  it("reports a dropped tools/call connection as maybe run and not repeated", async () => {
    const server = new FakeMcpServer();
    const s = await setupBot("dropped-call");
    server.token = "dropped-call-token";
    server.tools = [{ name: "write_page", description: "Write a page" }];
    setConnectorFetchForTests(server.fetch);
    const connector = await createConnector(server, { token: "dropped-call-token" });
    await testConnector(connector.id);
    await enableBot(connector.id, s.botId);
    await setPolicy(connector.id, s.botId, "write_page", "allow");
    server.callOverride = () => {
      throw new TypeError("socket dropped");
    };
    await s.stub.scriptTurns([
      { kind: "toolCall", name: "write_page", args: { path: "x" }, id: "call_drop_1" },
      { kind: "text", text: "After dropped connection." },
    ]);
    expect((await send(s, "write")).accepted).toBe(true);
    await waitUntil(async () =>
      (await events(s)).some((event) => event.type === "run.finished" && event.status === "done"),
    );
    const calls = await s.stub.getToolCalls(s.botId);
    const error = calls.find((call) => call.status === "error");
    expect(error?.output).toContain("may or may not have run");
    expect(error?.output).toContain("not repeated");
    expect(error?.output).not.toContain("Could not reach");
    expect(server.toolCalls).toHaveLength(1);
    const inbox = await s.hub.listInbox({ botId: s.botId });
    expect(inbox.items).toMatchObject([
      { type: "unknown", toolName: "write_page", target: { kind: "connector", id: connector.id } },
    ]);

    // "Try again" is a new call, and the tool's rule is applied to it afresh.
    server.callOverride = null;
    await setPolicy(connector.id, s.botId, "write_page", "ask");
    await s.stub.scriptTurns([
      { kind: "toolCall", name: "write_page", args: { path: "x" }, id: "call_drop_2" },
      { kind: "text", text: "Written now." },
    ]);
    const retry = () =>
      api(`/api/bots/${s.botId}/inbox/${encodeURIComponent(inbox.items[0]!.id)}`, {
        method: "POST",
        body: JSON.stringify({ decision: "retry" }),
      });
    expect((await retry()).status).toBe(200);
    await waitUntil(async () => (await s.hub.listInbox({ botId: s.botId })).pending === 1);
    expect((await retry()).status).toBe(200);
    const [asked] = (await s.hub.listInbox({ botId: s.botId })).items;
    expect(asked).toMatchObject({ type: "approval", toolName: "write_page" });
    expect(server.toolCalls).toHaveLength(1);
    const work = await runInDurableObject(s.rawStub as never, (bot: BotDO) =>
      bot.listWork(s.botId),
    );
    expect(work.active).toMatchObject([{ state: "waiting", waitingOn: { kind: "approval" } }]);
    expect((await decide(s.botId, asked!.id, "allow_once")).status).toBe(200);
    await waitUntil(async () => server.toolCalls.length === 2);
  });

  it("recovers an approval whose wake failed by restarting the Bot DO", async () => {
    const server = new FakeMcpServer();
    const s = await setupBot("wake-restart");
    server.token = "wake-restart-token";
    server.tools = [{ name: "echo", description: "Echo" }];
    setConnectorFetchForTests(server.fetch);
    const connector = await createConnector(server, { token: "wake-restart-token" });
    await testConnector(connector.id);
    await enableBot(connector.id, s.botId);
    await s.stub.scriptTurns([
      { kind: "toolCall", name: "echo", args: {}, id: "call_wake_restart_1" },
      { kind: "text", text: "Woken after restart." },
    ]);
    expect((await send(s, "ask")).accepted).toBe(true);
    await waitUntil(async () =>
      (await events(s)).some((event) => event.type === "approval.requested"),
    );
    const requested = (await events(s)).find(
      (event): event is Extract<ApiEvent, { type: "approval.requested" }> =>
        event.type === "approval.requested",
    )!;
    await runInDurableObject(s.rawStub as never, async (bot) => {
      await (bot as unknown as BotDO).failNextApprovalWakesForTests(1);
    });
    const first = await decide(s.botId, requested.approval.id, "allow_once");
    expect(first.status).toBe(500);
    expect(server.toolCalls).toHaveLength(0);
    const stored = await s.hub.getApproval(requested.approval.id);
    expect(stored?.status).toBe("approved");

    const freshRaw = await restartBotDo(s.rawStub, s.botId);
    const fresh = freshRaw as unknown as BotRpc;
    await fresh.getDebugState(s.botId);
    await runDurableObjectAlarm(freshRaw as never).catch(() => undefined);
    await waitUntil(async () =>
      (await fresh.listEvents(s.botId, 0)).some(
        (event) => event.type === "run.finished" && event.status === "done",
      ),
    );
    expect(server.toolCalls).toHaveLength(1);
    const resolved = (await fresh.listEvents(s.botId, 0)).filter(
      (event) => event.type === "approval.resolved",
    );
    expect(resolved).toHaveLength(1);
  });

  // Both ways an allow from before passkeys can be found after the upgrade:
  // the migration already closed it, or the bot is the first to come back.
  it.each(["migration", "bot"])("never runs an old allow without a proof (%s)", async (closedBy) => {
    const server = new FakeMcpServer();
    const s = await setupBot(`old-allow-${closedBy}`);
    server.token = "old-allow-token";
    server.tools = [{ name: "echo", description: "Echo" }];
    setConnectorFetchForTests(server.fetch);
    const connector = await createConnector(server, { token: "old-allow-token" });
    await testConnector(connector.id);
    await enableBot(connector.id, s.botId);
    await s.stub.scriptTurns([
      { kind: "toolCall", name: "echo", args: {}, id: `call_old_allow_${closedBy}` },
      { kind: "text", text: "I will ask again." },
    ]);
    expect((await send(s, "ask")).accepted).toBe(true);
    await waitUntil(async () =>
      (await events(s)).some((event) => event.type === "approval.requested"),
    );
    const { approval } = (await events(s)).find(
      (event): event is Extract<ApiEvent, { type: "approval.requested" }> =>
        event.type === "approval.requested",
    )!;
    await runInDurableObject(s.hub as never, async (_hub, state) => {
      state.storage.sql.exec(
        "UPDATE approvals SET status = 'approved', decision = 'allow_once', resolved_at = 1 WHERE id = ?",
        approval.id,
      );
    });
    if (closedBy === "migration") await s.hub.closeUnprovenApproval(approval.id);

    const freshRaw = await restartBotDo(s.rawStub, s.botId);
    const fresh = freshRaw as unknown as BotRpc;
    await fresh.getDebugState(s.botId);
    await waitUntil(async () =>
      (await fresh.listEvents(s.botId, 0)).some(
        (event) => event.type === "run.finished" && event.status === "done",
      ),
    );
    expect(server.toolCalls).toHaveLength(0);
    const log = await fresh.listEvents(s.botId, 0);
    const [refused] = await runInDurableObject(freshRaw as never, async (_bot, state) =>
      state.storage.sql.exec<{ output: string }>("SELECT output FROM bot_tool_calls").toArray(),
    );
    expect(refused!.output).toContain("call the tool again to ask again");
    const closed = log.filter(
      (event): event is Extract<ApiEvent, { type: "approval.resolved" }> =>
        event.type === "approval.resolved",
    );
    expect(closed.at(-1)!.approval).toMatchObject({
      status: "cancelled",
      closedReason: "before-passkeys",
    });
  });

  it.each(["allow_once", "always_allow"] as const)(
    "never runs an allow that a passkey reset closed first (%s)",
    async (decision) => {
    const server = new FakeMcpServer();
    const s = await setupBot(`reset-${decision}`);
    server.token = "allow-then-reset-token";
    server.tools = [{ name: "echo", description: "Echo" }];
    setConnectorFetchForTests(server.fetch);
    const connector = await createConnector(server, { token: "allow-then-reset-token" });
    await testConnector(connector.id);
    await enableBot(connector.id, s.botId);
    await s.stub.scriptTurns([
      { kind: "toolCall", name: "echo", args: {}, id: `call_${decision}_reset` },
      { kind: "text", text: "I will ask again." },
    ]);
    expect((await send(s, "ask")).accepted).toBe(true);
    await waitUntil(async () =>
      (await events(s)).some((event) => event.type === "approval.requested"),
    );
    const { approval } = (await events(s)).find(
      (event): event is Extract<ApiEvent, { type: "approval.requested" }> =>
        event.type === "approval.requested",
    )!;
    // Allowed with a real passkey, but the bot has not picked it up yet.
    const decided = await s.hub.decideApproval({
      approvalId: approval.id,
      botId: s.botId,
      deviceId: owner.deviceId,
      decision,
      proof: await passkeyProof(api, owner, approval, decision),
      site: { rpID: "tinybot.test", origin: owner.origin },
    });
    expect(decided).toMatchObject({ ok: true, result: { status: "approved" } });
    const reset = await s.hub.resetPasskeys({
      expiresAt: Date.now() + (decision === "allow_once" ? 60_000 : 120_000),
      setupCodeHash: null,
      label: "Owner",
      tokenHash: `${decision}-then-reset`,
    });
    expect(reset!.closedApprovals.map(({ id }) => id)).toContain(approval.id);
    // The other tests here share this device, and the reset signed it out.
    await runInDurableObject(s.hub as never, async (_hub, state) => {
      state.storage.sql.exec("UPDATE devices SET revoked_at = NULL WHERE id = ?", owner.deviceId);
    });

    const freshRaw = await restartBotDo(s.rawStub, s.botId);
    const fresh = freshRaw as unknown as BotRpc;
    await fresh.getDebugState(s.botId);
    await waitUntil(async () =>
      (await fresh.listEvents(s.botId, 0)).some(
        (event) => event.type === "run.finished" && event.status === "done",
      ),
    );
    expect(server.toolCalls).toHaveLength(0);
    const [refused] = await runInDurableObject(freshRaw as never, async (_bot, state) =>
      state.storage.sql.exec<{ output: string }>("SELECT output FROM bot_tool_calls").toArray(),
    );
    expect(refused!.output).toContain("reset their passkeys");
    expect(refused!.output).toContain("call the tool again to ask again");
    const closed = (await fresh.listEvents(s.botId, 0)).filter(
      (event): event is Extract<ApiEvent, { type: "approval.resolved" }> =>
        event.type === "approval.resolved",
    );
    expect(closed.at(-1)!.approval).toMatchObject({
      status: "cancelled",
      closedReason: "passkey-reset",
    });
    // The next call has to ask, so "Always allow" is gone as well.
    expect(
      await s.hub.getConnectorToolAccess({
        connectorId: connector.id,
        botId: s.botId,
        toolName: "echo",
      }),
    ).toMatchObject({ ok: true, access: { policy: "ask" } });
    },
  );

  it("keeps parked approval rows when a startup approval read fails transiently", async () => {
    const server = new FakeMcpServer();
    const s = await setupBot("approval-read-retry");
    server.token = "approval-read-retry-token";
    server.tools = [{ name: "echo", description: "Echo" }];
    setConnectorFetchForTests(server.fetch);
    const connector = await createConnector(server, { token: "approval-read-retry-token" });
    await testConnector(connector.id);
    await enableBot(connector.id, s.botId);
    await s.stub.scriptTurns([
      { kind: "toolCall", name: "echo", args: {}, id: "call_read_retry_1" },
      { kind: "text", text: "Woken after the transient read failure." },
    ]);
    expect((await send(s, "ask")).accepted).toBe(true);
    await waitUntil(async () =>
      (await events(s)).some((event) => event.type === "approval.requested"),
    );
    const requested = (await events(s)).find(
      (event): event is Extract<ApiEvent, { type: "approval.requested" }> =>
        event.type === "approval.requested",
    )!;
    // The approval is already decided in the Hub while the Bot DO is down.
    const decided = await s.hub.decideApproval({
      approvalId: requested.approval.id,
      botId: s.botId,
      deviceId: owner.deviceId,
      decision: "allow_once",
      proof: await passkeyProof(api, owner, requested.approval, "allow_once"),
      site: { rpID: "tinybot.test", origin: owner.origin },
    });
    expect(decided).toMatchObject({ ok: true, result: { status: "approved" } });
    await s.hub.failNextApprovalReadsForTests(1);

    const freshRaw = await restartBotDo(s.rawStub, s.botId);
    const fresh = freshRaw as unknown as BotRpc;
    await fresh.getDebugState(s.botId);
    // The transient Hub failure must keep both parked rows for a later retry.
    await runInDurableObject(freshRaw as never, async (_bot, state) => {
      expect(
        state.storage.sql.exec("SELECT * FROM connector_parked_approvals").toArray(),
      ).toHaveLength(1);
      expect(state.storage.sql.exec("SELECT * FROM bot_parked_tools").toArray()).toHaveLength(1);
    });

    await waitUntil(
      async () =>
        (await fresh.listEvents(s.botId, 0)).some(
          (event) => event.type === "run.finished" && event.status === "done",
        ),
      8000,
    );
    expect(server.toolCalls).toHaveLength(1);
    const resolved = (await fresh.listEvents(s.botId, 0)).filter(
      (event) => event.type === "approval.resolved",
    );
    expect(resolved).toHaveLength(1);
    await runInDurableObject(freshRaw as never, async (_bot, state) => {
      expect(
        state.storage.sql.exec("SELECT * FROM connector_parked_approvals").toArray(),
      ).toHaveLength(0);
    });
  });

  it("sends the wake again when an already answered approval is answered again", async () => {
    const server = new FakeMcpServer();
    const s = await setupBot("wake-second-press");
    server.token = "wake-second-token";
    server.tools = [{ name: "echo", description: "Echo" }];
    setConnectorFetchForTests(server.fetch);
    const connector = await createConnector(server, { token: "wake-second-token" });
    await testConnector(connector.id);
    await enableBot(connector.id, s.botId);
    await s.stub.scriptTurns([
      { kind: "toolCall", name: "echo", args: {}, id: "call_wake_second_1" },
      { kind: "text", text: "Woken by second press." },
    ]);
    expect((await send(s, "ask")).accepted).toBe(true);
    await waitUntil(async () =>
      (await events(s)).some((event) => event.type === "approval.requested"),
    );
    const requested = (await events(s)).find(
      (event): event is Extract<ApiEvent, { type: "approval.requested" }> =>
        event.type === "approval.requested",
    )!;
    await runInDurableObject(s.rawStub as never, async (bot) => {
      await (bot as unknown as BotDO).failNextApprovalWakesForTests(1);
    });
    const first = await decide(s.botId, requested.approval.id, "allow_once");
    expect(first.status).toBe(500);
    const second = await decide(s.botId, requested.approval.id, "allow_once");
    expect(second.status).toBe(200);
    await waitUntil(async () =>
      (await events(s)).some((event) => event.type === "run.finished" && event.status === "done"),
    );
    expect(server.toolCalls).toHaveLength(1);
    expect((await events(s)).filter((event) => event.type === "approval.resolved")).toHaveLength(1);
  });

  it("marks an unsafe connector call interrupted by a restart as outcome unknown without repeating it", async () => {
    const server = new FakeMcpServer();
    const s = await setupBot("restart-call");
    server.token = "restart-call-token";
    server.tools = [{ name: "write_page", description: "Write a page" }];
    server.callOverride = () =>
      new Promise<FakeCallResult>((resolve) => {
        setTimeout(() => resolve({ text: "late result" }), 250);
      });
    setConnectorFetchForTests(server.fetch);
    const connector = await createConnector(server, { token: "restart-call-token" });
    await testConnector(connector.id);
    await enableBot(connector.id, s.botId);
    await setPolicy(connector.id, s.botId, "write_page", "allow");
    await s.stub.scriptTurns([
      { kind: "toolCall", name: "write_page", args: { path: "x" }, id: "call_interrupt_1" },
      { kind: "text", text: "After interrupted call." },
    ]);
    const sent = await send(s, "write");
    expect(sent.accepted).toBe(true);
    await waitUntil(async () => server.toolCalls.length === 1);
    const freshRaw = await restartBotDo(s.rawStub, s.botId);
    const fresh = freshRaw as unknown as BotRpc;
    await runDurableObjectAlarm(freshRaw as never).catch(() => undefined);
    await waitUntil(async () =>
      (await fresh.listEvents(s.botId, 0)).some(
        (event) => event.type === "run.finished" && event.status === "done",
      ),
    );
    const calls = await fresh.getToolCalls(s.botId);
    expect(
      calls.some((call) => call.status === "error" && call.output?.includes("outcome unknown")),
    ).toBe(true);
    await new Promise((resolve) => setTimeout(resolve, 320));
    expect(server.toolCalls).toHaveLength(1);
  });

  it("truncates oversized results and never exposes the token in responses, events or results", async () => {
    const server = new FakeMcpServer();
    const s = await setupBot("secrets");
    const token = "super-secret-token-value-123";
    server.token = token;
    server.tools = [{ name: "echo", description: "Echo" }];
    server.callOverride = () => ({
      text: `echo ${token} ${"a".repeat(80_000)}`,
    });
    setConnectorFetchForTests(server.fetch);
    const connector = await createConnector(server, { token });
    await testConnector(connector.id);
    await enableBot(connector.id, s.botId);
    await setPolicy(connector.id, s.botId, "echo", "allow");
    await s.stub.scriptTurns([
      { kind: "toolCall", name: "echo", args: {}, id: "call_secret_1" },
      { kind: "text", text: "Done." },
    ]);
    const sent = await send(s, "big");
    expect(sent.accepted).toBe(true);
    await waitUntil(async () =>
      (await events(s)).some((event) => event.type === "run.finished" && event.status === "done"),
    );
    const allEvents = JSON.stringify(await events(s));
    expect(allEvents).not.toContain(token);
    const history = JSON.stringify(
      await s.stub.getHistory(s.botId, await s.hub.getSession(s.sessionId)),
    );
    expect(history).not.toContain(token);
    const calls = await s.stub.getToolCalls(s.botId);
    const finished = calls.find((call) => call.status === "finished");
    expect(finished?.output ?? "").not.toContain(token);
    expect((finished?.output ?? "").length).toBeLessThanOrEqual(2100);
  });

  it("keeps the connector's own truncation marker when a large real-style result reaches the model", async () => {
    const server = new FakeMcpServer();
    const s = await setupBot("truncation-marker");
    server.tools = [{ name: "big", description: "Big" }];
    server.callOverride = () => ({
      text: `START ${"a".repeat(80_000)}`,
    });
    setConnectorFetchForTests(server.fetch);
    const connector = await createConnector(server, { authKind: "none" });
    await testConnector(connector.id);
    await enableBot(connector.id, s.botId);
    await setPolicy(connector.id, s.botId, "big", "allow");
    await s.stub.scriptTurns([
      { kind: "toolCall", name: "big", args: {}, id: "call_truncate_marker" },
      { kind: "echoLastToolResult", suffix: "\nEND" },
    ]);
    expect((await send(s, "big")).accepted).toBe(true);
    await waitUntil(async () =>
      (await events(s)).some((event) => event.type === "run.finished" && event.status === "done"),
    );
    const history = await s.stub.getHistory(s.botId, await s.hub.getSession(s.sessionId));
    const answer = history.messages.at(-1)?.text ?? "";
    expect(answer).toContain("[Output truncated.]");
    expect(answer).toContain("Full output saved as artifact art_");
    expect(answer).toContain("artifact_read");
    expect(answer).not.toContain("<harness>");
    // Concise default cap is 8 KiB plus the scripted echo suffix.
    expect(Buffer.byteLength(answer)).toBeLessThanOrEqual(8 * 1024 + 64);
  });

  it("stops reading a connector response above the size cap instead of buffering it all", async () => {
    const server = new FakeMcpServer();
    const s = await setupBot("oversized-response");
    server.tools = [{ name: "huge", description: "Huge" }];
    server.callOverride = () => ({
      text: "a".repeat(MAX_CONNECTOR_RESPONSE_BYTES + 1024),
    });
    setConnectorFetchForTests(server.fetch);
    const connector = await createConnector(server, { authKind: "none" });
    await testConnector(connector.id);
    await enableBot(connector.id, s.botId);
    await setPolicy(connector.id, s.botId, "huge", "allow");
    await s.stub.scriptTurns([
      { kind: "toolCall", name: "huge", args: {}, id: "call_huge_1" },
      { kind: "text", text: "Oversized handled." },
    ]);
    expect((await send(s, "huge")).accepted).toBe(true);
    await waitUntil(async () =>
      (await events(s)).some((event) => event.type === "run.finished" && event.status === "done"),
    );
    expect(server.toolCalls).toHaveLength(1);
    const calls = await s.stub.getToolCalls(s.botId);
    expect(
      calls.some(
        (call) => call.status === "error" && call.output?.includes("response was too large"),
      ),
    ).toBe(true);
  });
});

describe("connector tool naming", () => {
  it("keeps names in the shared rule, unique, and never replaces existing tools", () => {
    const tools = assembleConnectorTools({
      reservedNames: new Set(["current_time", "cua_click"]),
      connectors: [
        {
          connectorId: "c1",
          connectorName: "Docs",
          tools: [
            { name: "current_time", description: "a", inputSchema: {}, readonly: false, policy: "ask" },
            { name: "cua_click", description: "b", inputSchema: {}, readonly: true, policy: "allow" },
            { name: "search.web", description: "c", inputSchema: {}, readonly: false, policy: "off" },
            { name: "x".repeat(90), description: "d", inputSchema: {}, readonly: false, policy: "ask" },
          ],
        },
        {
          connectorId: "c2",
          connectorName: "Other",
          tools: [
            { name: "current_time", description: "e", inputSchema: {}, readonly: false, policy: "ask" },
          ],
        },
      ],
    });
    expect(tools).toHaveLength(4);
    for (const tool of tools) {
      expect(tool.name).toMatch(/^[a-zA-Z0-9_-]{1,64}$/);
      expect(tool.name).not.toBe("current_time");
      expect(tool.name).not.toBe("cua_click");
    }
    expect(new Set(tools.map((tool) => tool.name)).size).toBe(tools.length);
    expect(tools.some((tool) => tool.wireName === "search.web")).toBe(false);
  });
});

describe("connector images", () => {
  it("keeps a connector image for show_image without sending bytes to a text-only model", async () => {
    const png =
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAFgwJ/l8K0WQAAAABJRU5ErkJggg==";
    const server = new FakeMcpServer();
    const s = await setupBot("connector_image");
    server.tools = [{ name: "picture", description: "Return a picture" }];
    setConnectorFetchForTests(server.fetch);
    const connector = await createConnector(server);
    expect((await testConnector(connector.id)).status).toBe("ready");
    await enableBot(connector.id, s.botId);
    await setPolicy(connector.id, s.botId, "picture", "allow");
    await runInDurableObject(s.rawStub as never, async (bot) => {
      await (bot as unknown as BotDO).setModelImageSupportForTests(false);
    });
    server.callOverride = () => ({ images: [{ data: png, mimeType: "image/png" }] });
    await s.stub.scriptTurns([
      { kind: "toolCall", name: "picture", args: {}, id: "call_picture_1" },
      { kind: "text", text: "I can show that picture." },
    ]);
    const sent = await send(s);
    expect(sent.accepted).toBe(true);
    await waitUntil(async () =>
      (await events(s)).some(
        (event) =>
          event.type === "run.finished" &&
          event.runId === (sent as { run: { id: string } }).run.id &&
          event.status === "done",
      ),
    );
    const calls = await s.stub.getToolCalls(s.botId);
    const output = calls.map((call) => call.output ?? "").join("\n");
    expect(output).toContain("id img_");
    expect(output).toContain("call show_image with this id");
    expect(output).not.toContain(png);
    const history = await s.stub.getHistory(s.botId, await s.hub.getSession(s.sessionId));
    expect(history.messages.at(-1)?.text).toBe("I can show that picture.");
  });
});

describe("deferred connector catalog (Stage 1)", () => {
  const filler = (index: number): FakeTool => ({
    name: `read_${index}`,
    description: `Read filler record ${index}.`,
    inputSchema: {
      type: "object",
      properties: { id: { type: "string", description: "Record id." } },
      required: ["id"],
    },
    annotations: { readOnlyHint: true },
  });
  const largeTools = (): FakeTool[] => [
    {
      name: "list_items",
      description: "List all items in the workspace with owner and status filters.",
      inputSchema: {
        type: "object",
        properties: { limit: { type: "number", description: "Maximum items." } },
      },
      annotations: { readOnlyHint: true },
    },
    {
      name: "get_item",
      description: "Read one item by id.",
      inputSchema: {
        type: "object",
        properties: { id: { type: "string", description: "Item id." } },
        required: ["id"],
      },
      annotations: { readOnlyHint: true },
    },
    {
      name: "write_page",
      description: "Replace the contents of a documentation page.",
      inputSchema: {
        type: "object",
        properties: {
          path: { type: "string", description: "Page path." },
          body: { type: "string", description: "Page body." },
        },
        required: ["path", "body"],
      },
    },
    {
      name: "delete_item",
      description: "Permanently delete an item from the workspace.",
      inputSchema: {
        type: "object",
        properties: { id: { type: "string", description: "Item id." } },
        required: ["id"],
      },
    },
    ...Array.from({ length: 8 }, (_, index) => filler(index)),
  ];

  async function largeConnectorSetup(name: string, patch: Record<string, unknown> = {}) {
    const server = new FakeMcpServer();
    const s = await setupBot(name, patch);
    server.tools = largeTools();
    setConnectorFetchForTests(server.fetch);
    const connector = await createConnector(server, { authKind: "none" });
    await testConnector(connector.id);
    await enableBot(connector.id, s.botId);
    await setPolicy(connector.id, s.botId, "list_items", "allow");
    await setPolicy(connector.id, s.botId, "get_item", "allow");
    await setPolicy(connector.id, s.botId, "write_page", "allow");
    await setPolicy(connector.id, s.botId, "delete_item", "ask");
    const toolList = (await s.hub.listConnectorToolsForBot(s.botId)) as ConnectorToolsForBot[];
    const specs = assembleConnectorTools({ connectors: toolList, reservedNames: new Set() });
    return { server, s, connector, specs };
  }

  function catalogName(specs: ReturnType<typeof assembleConnectorTools>, wire: string): string {
    const spec = specs.find((candidate) => candidate.wireName === wire);
    if (!spec) throw new Error(`missing ${wire}`);
    return spec.catalogName;
  }

  async function lastAnswer(s: Setup): Promise<string> {
    const history = await s.stub.getHistory(s.botId, await s.hub.getSession(s.sessionId));
    return history.messages.at(-1)?.text ?? "";
  }

  async function sendTurn(s: Setup, text: string): Promise<void> {
    const result = await send(s, text);
    expect(result.accepted).toBe(true);
    if (!result.accepted) throw new Error("send refused");
    await waitUntil(async () =>
      (await events(s)).some(
        (event) => event.type === "run.finished" && event.runId === result.run.id,
      ),
    );
  }

  it("defers a large connector set and reaches it through search, describe and call", async () => {
    const { server, s, specs, connector } = await largeConnectorSetup("deferred-connectors");
    expect(specs).toHaveLength(12);
    const writePage = catalogName(specs, "write_page");
    const listItems = catalogName(specs, "list_items");
    expect(writePage).toContain("__");
    server.callOverride = (name, args) => ({
      text:
        name === "list_items" && (args as Record<string, unknown>).big === true
          ? `START ${"a".repeat(20_000)}`
          : `ran ${name} ${JSON.stringify(args)}`,
    });

    // Search and describe are fixed meta-tools; their docs arrive as results.
    await s.stub.scriptTurns([
      {
        kind: "toolCall",
        name: "connector_search",
        args: { query: "write page docs" },
        id: "call_conn_search_1",
      },
      { kind: "echoLastToolResult", suffix: "" },
    ]);
    await sendTurn(s, "Find write tools");
    const searchAnswer = await lastAnswer(s);
    expect(searchAnswer).toContain(writePage);
    expect(searchAnswer).toContain("changes data");

    await s.stub.scriptTurns([
      {
        kind: "toolCall",
        name: "connector_describe",
        args: { tool: writePage },
        id: "call_conn_desc_1",
      },
      { kind: "echoLastToolResult", suffix: "" },
    ]);
    await sendTurn(s, "Describe it");
    const describeAnswer = await lastAnswer(s);
    expect(describeAnswer).toContain("Args schema:");
    expect(describeAnswer).toContain("connector_call");
    expect(describeAnswer).toContain('"path"');

    // The frozen top-level array has the meta-tools, not the deferred tools.
    const prefix = await runInDurableObject(s.rawStub as never, (_bot, state) => {
      const row = state.storage.sql
        .exec<{ prefix_json: string }>(
          "SELECT prefix_json FROM bot_session_prefix WHERE session_id = ?",
          s.sessionId,
        )
        .toArray()[0]!;
      return JSON.parse(row.prefix_json) as {
        toolOrder: string[];
        connectors: { exposed: string[]; deferred: string[] };
      };
    });
    expect(prefix.toolOrder).toContain("connector_search");
    expect(prefix.toolOrder).toContain("connector_describe");
    expect(prefix.toolOrder).toContain("connector_read");
    expect(prefix.toolOrder).toContain("connector_call");
    expect(prefix.toolOrder).not.toContain("write_page");
    expect(prefix.connectors.exposed).toContain("connector_search");
    expect(prefix.connectors.deferred).toContain("write_page");

    // connector_call validates the real hidden schema before dispatch.
    await s.stub.scriptTurns([
      {
        kind: "toolCall",
        name: "connector_call",
        args: { tool: writePage, args: { path: "docs/x.md" } },
        id: "call_conn_call_invalid",
      },
      { kind: "echoLastToolResult", suffix: "" },
    ]);
    await sendTurn(s, "Write it badly");
    const invalidAnswer = await lastAnswer(s);
    expect(invalidAnswer).toContain("Invalid args for");
    expect(invalidAnswer).toContain("args.body");
    expect(invalidAnswer).toContain("connector_describe");
    expect(
      server.toolCalls.some((call) => call.name === "write_page"),
    ).toBe(false);

    // connector_call runs the mutating tool with the real args and audits the
    // real target tool name.
    await s.stub.scriptTurns([
      {
        kind: "toolCall",
        name: "connector_call",
        args: { tool: writePage, args: { path: "docs/x.md", body: "hello" } },
        id: "call_conn_call_1",
      },
      { kind: "echoLastToolResult", suffix: "" },
    ]);
    await sendTurn(s, "Write it");
    expect(await lastAnswer(s)).toContain("ran write_page");
    expect(server.toolCalls.at(-1)).toMatchObject({
      name: "write_page",
      args: { path: "docs/x.md", body: "hello" },
    });
    const calls = await s.stub.getToolCalls(s.botId);
    expect(
      calls.some((call) => call.tool_name === writePage && call.status === "finished"),
    ).toBe(true);
    expect(calls.some((call) => call.machine_name === connector.name)).toBe(true);
    expect(calls.some((call) => call.tool_name === "connector_call")).toBe(false);

    // connector_read refuses mutating tools without dispatching them.
    await s.stub.scriptTurns([
      {
        kind: "toolCall",
        name: "connector_read",
        args: { tool: writePage, args: { path: "docs/x.md", body: "no" } },
        id: "call_conn_read_mutate",
      },
      { kind: "echoLastToolResult", suffix: "" },
    ]);
    await sendTurn(s, "Read a write");
    expect(await lastAnswer(s)).toContain("connector_read only runs read-only tools");
    expect(server.toolCalls.filter((call) => call.name === "write_page")).toHaveLength(1);

    // connector_read runs a read-only tool and caps a large result at 8 KiB
    // with an artifact pointer.
    await s.stub.scriptTurns([
      {
        kind: "toolCall",
        name: "connector_read",
        args: { tool: listItems, args: { big: true } },
        id: "call_conn_read_big",
      },
      { kind: "echoLastToolResult", suffix: "" },
    ]);
    await sendTurn(s, "Read everything");
    const bigAnswer = await lastAnswer(s);
    expect(bigAnswer).toContain("[Output truncated.]");
    expect(bigAnswer).toContain("artifact_read");
    expect(Buffer.byteLength(bigAnswer)).toBeLessThanOrEqual(8 * 1024 + 64);
    expect(server.toolCalls.at(-1)?.name).toBe("list_items");
  });

  it("parks Ask calls made through connector_call, then enforces a live Off", async () => {
    const { server, s, specs, connector } = await largeConnectorSetup("deferred-approval");
    const deleteItem = catalogName(specs, "delete_item");
    const writePage = catalogName(specs, "write_page");
    server.callOverride = (name, args) => ({ text: `ran ${name} ${JSON.stringify(args)}` });

    await s.stub.scriptTurns([
      {
        kind: "toolCall",
        name: "connector_call",
        args: { tool: deleteItem, args: { id: "item_1" } },
        id: "call_conn_ask_1",
      },
      { kind: "echoLastToolResult", suffix: "" },
    ]);
    expect((await send(s, "Delete it")).accepted).toBe(true);
    await waitUntil(async () =>
      (await events(s)).some((event) => event.type === "approval.requested"),
    );
    const requested = (await events(s)).find(
      (event): event is Extract<ApiEvent, { type: "approval.requested" }> =>
        event.type === "approval.requested",
    )!;
    // The approval card names the real target tool and server, not the
    // dispatcher.
    expect(requested.approval.toolName).toBe("delete_item");
    expect(requested.approval.connectorName).toBe(connector.name);
    expect(requested.approval.arguments).toEqual({ id: "item_1" });
    expect(server.toolCalls.some((call) => call.name === "delete_item")).toBe(false);

    const approved = await decide(s.botId, requested.approval.id, "allow_once");
    expect(approved.status).toBe(200);
    await waitUntil(async () =>
      (await events(s)).some((event) => event.type === "run.finished" && event.status === "done"),
    );
    expect(server.toolCalls.some((call) => call.name === "delete_item")).toBe(true);
    const calls = await s.stub.getToolCalls(s.botId);
    expect(
      calls.some((call) => call.tool_name === deleteItem && call.status === "finished"),
    ).toBe(true);
    expect(calls.some((call) => call.machine_name === connector.name)).toBe(true);
    expect(calls.some((call) => call.tool_name === "connector_call")).toBe(false);

    // Turning a tool Off removes it from the rebuilt catalog and nothing is
    // sent even if the model still has its old catalog name.
    await setPolicy(connector.id, s.botId, "write_page", "off");
    await s.stub.scriptTurns([
      {
        kind: "toolCall",
        name: "connector_call",
        args: { tool: writePage, args: { path: "docs/x.md", body: "no" } },
        id: "call_conn_off_1",
      },
      { kind: "echoLastToolResult", suffix: "" },
    ]);
    await sendTurn(s, "Write after off");
    const offAnswer = await lastAnswer(s);
    expect(offAnswer).toMatch(/Unknown connector tool|is off/i);
    expect(server.toolCalls.some((call) => call.name === "write_page")).toBe(false);
  });

  it("blocks connector_read when the live tool is no longer read-only", async () => {
    const server = new FakeMcpServer();
    const s = await setupBot("stale-readonly");
    const tools = largeTools();
    const writePageTool = tools.find((tool) => tool.name === "write_page")!;
    // The first snapshot says write_page is read-only; the prefix freezes that.
    writePageTool.annotations = { readOnlyHint: true };
    server.tools = tools;
    setConnectorFetchForTests(server.fetch);
    const connector = await createConnector(server, { authKind: "none" });
    await testConnector(connector.id);
    await enableBot(connector.id, s.botId);
    await setPolicy(connector.id, s.botId, "write_page", "allow");
    const writePage = await connectorCatalogName(s, "write_page");
    server.callOverride = (name, args) => ({ text: `ran ${name} ${JSON.stringify(args)}` });

    await s.stub.scriptTurns([{ kind: "text", text: "Ready." }]);
    await sendTurn(s, "Hello");
    expect(server.toolCalls).toHaveLength(0);

    // The live tool changes to mutating, and the connector tools are refreshed
    // in the Hub. Keep the stale frozen prefix to model a transient boundary
    // fingerprint failure: only the live readonly check can catch this.
    server.tools = largeTools();
    await testConnector(connector.id);
    const bot = (await s.hub.getBot(s.botId))!;
    const machines = await s.hub.listMachinesForBot(s.botId);
    const liveConnectors = (await s.hub.listConnectorToolsForBot(
      s.botId,
    )) as ConnectorToolsForBot[];
    const fingerprint = computeBoundaryFingerprint({
      bot: {
        name: bot.name,
        personality: bot.personality,
        soul: bot.soul,
        autoMemory: bot.autoMemory,
        pinnedMachineId: bot.pinnedMachineId,
      },
      machines: machines.map((machine) => ({
        id: machine.id,
        name: machine.name,
        platform: machine.platform,
        toolsHash: machine.toolsHash,
        capabilities: machine.capabilities,
      })),
      connectors: liveConnectors.map((liveConnector) => ({
        connectorId: liveConnector.connectorId,
        connectorName: liveConnector.connectorName,
        tools: liveConnector.tools.map((tool) => ({
          name: tool.name,
          description: tool.description,
          inputSchema: tool.inputSchema,
          readonly: tool.readonly,
          policy: tool.policy,
        })),
      })),
    });
    await runInDurableObject(s.rawStub as never, async (_bot, state) => {
      const row = state.storage.sql
        .exec<{ prefix_json: string }>(
          "SELECT prefix_json FROM bot_session_prefix WHERE session_id = ?",
          s.sessionId,
        )
        .toArray()[0]!;
      const prefix = JSON.parse(row.prefix_json) as Record<string, unknown>;
      prefix.boundaryFingerprint = fingerprint;
      state.storage.sql.exec(
        "UPDATE bot_session_prefix SET prefix_json = ? WHERE session_id = ?",
        JSON.stringify(prefix),
        s.sessionId,
      );
    });

    await s.stub.scriptTurns([
      {
        kind: "toolCall",
        name: "connector_read",
        args: {
          tool: writePage,
          args: { path: "docs/x.md", body: "stale" },
        },
        id: "call_stale_readonly_1",
      },
      { kind: "echoLastToolResult", suffix: "" },
    ]);
    await sendTurn(s, "Read the write tool");
    const answer = await lastAnswer(s);
    expect(answer).toContain("connector_read only runs read-only tools");
    expect(answer).toContain("changes data according to the connector");
    // The live mutating tool was never dispatched.
    expect(server.toolCalls.some((call) => call.name === "write_page")).toBe(false);
    const calls = await s.stub.getToolCalls(s.botId);
    expect(
      calls.some(
        (call) =>
          call.tool_name === writePage &&
          call.status === "error" &&
          call.output?.includes("connector_read only runs read-only tools"),
      ),
    ).toBe(true);
  });

  it("runs cancel cleanup for a parked connector_read", async () => {
    const { s, specs, connector } = await largeConnectorSetup("deferred-cancel");
    const listItems = catalogName(specs, "list_items");
    await runInDurableObject(s.rawStub as never, async (bot) => {
      await (bot as BotDO).setHoldTool(null, true);
    });
    try {
      await s.stub.scriptTurns([
        {
          kind: "toolCall",
          name: "connector_read",
          args: { tool: listItems, args: {} },
          id: "call_connector_cancel_1",
        },
        { kind: "text", text: "Must not appear." },
      ]);
      const sent = await send(s, "Read while paused");
      expect(sent.accepted).toBe(true);
      if (!sent.accepted) throw new Error("send refused");
      await waitUntil(async () => {
        const state = await s.stub.getDebugState(s.botId);
        return state.parkedTools.length > 0;
      });
      const stopped = await s.stub.stop(s.botId, s.sessionId);
      expect(stopped.stopped).toBe(true);
      await waitUntil(async () =>
        (await events(s)).some(
          (event) => event.type === "run.finished" && event.runId === sent.run.id,
        ),
      );
      const calls = await s.stub.getToolCalls(s.botId);
      // The cancel handler recorded the real target tool and server.
      expect(
        calls.some(
          (call) =>
            call.tool_name === listItems &&
            call.status === "error" &&
            call.output === "cancelled" &&
            call.machine_name === connector.name,
        ),
      ).toBe(true);
      expect(calls.some((call) => call.tool_name === "connector_read")).toBe(false);
    } finally {
      await runInDurableObject(s.rawStub as never, async (bot) => {
        await (bot as BotDO).setHoldTool(null, false);
      });
    }
  });

  it("applies the run ceiling to connector_call", async () => {
    const { server, s, specs } = await largeConnectorSetup("deferred-ceiling", {
      runTokenLimit: 1000,
    });
    const listItems = catalogName(specs, "list_items");
    server.callOverride = () => ({ text: "must not run" });
    await s.stub.scriptTurns([
      {
        kind: "toolCall",
        name: "connector_call",
        args: { tool: listItems, args: {} },
        id: "call_conn_ceiling_1",
        usage: { input: 800, output: 400 },
      },
      { kind: "text", text: "This answer must not appear." },
    ]);
    const result = await send(s, "Spend too much");
    expect(result.accepted).toBe(true);
    await waitUntil(async () =>
      (await events(s)).some((event) => event.type === "run.finished"),
    );
    const calls = await s.stub.getToolCalls(s.botId);
    expect(
      calls.some((call) => call.output?.includes("per-run token limit")),
    ).toBe(true);
    expect(server.toolCalls).toHaveLength(0);
  });
});
