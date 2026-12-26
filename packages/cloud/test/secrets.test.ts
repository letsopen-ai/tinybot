import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createExecutionContext, env, runInDurableObject, waitOnExecutionContext } from "cloudflare:test";
import type {
  ApiConnector,
  ApiEvent,
  ApiHistory,
  ApiSecretList,
  ApiSecretRequest,
} from "@tinybots/protocol";
import type { BotDO } from "../src/bot-do";
import { handleApi } from "../src/api/index";
import { setConnectorFetchForTests } from "../src/connectors/client";
import {
  encryptProviderApiKey,
  modelSecretBinding,
  setModelFetchForTests,
} from "../src/models/connections";
import { decryptSecret, encryptSecret } from "../src/models/crypto";
import { hubStub, realAccessProof } from "./helpers";
import { envWithHost } from "./approval-helpers";

// Fake on purpose. These strings must never be found outside the ciphertext.
const CANARY = "ghp_TESTCANARYNOTREAL000000000000000000";
const PLAIN_CANARY = "canary-plain-NOTREAL-0000000000";
const MASTER = ["test", "connector", "master", "key"].join("-");
const MCP = "https://tools.example.test/mcp";
const GATEWAY = "https://gateway.example.test/v1";

type Step =
  | { tool: string; args: Record<string, unknown> }
  | { text: string };

interface Bot {
  sendMessage(input: Record<string, unknown>): Promise<any>;
  listEvents(botId: string, after?: number): Promise<ApiEvent[]>;
  getHistory(botId: string, session: unknown): Promise<ApiHistory>;
  startRoutineRun(input: Record<string, unknown>): Promise<{ status: string; runId?: string }>;
  applySecretResolution(botId: string, requestId: string): Promise<void>;
}

let script: Step[] = [];
let prompts: Array<Record<string, any>> = [];
/** When set, model answers wait for it, so a run stays active. */
let hold: Promise<void> | null = null;
let connectorAuth: string[] = [];
let connectorDown = false;
let counter = 0;

function sse(delta: Record<string, unknown>, finish: string | null = null): string {
  return `data: ${JSON.stringify({
    id: "chatcmpl-secrets",
    object: "chat.completion.chunk",
    created: 1,
    model: "bot-model",
    choices: [{ index: 0, delta, finish_reason: finish }],
  })}\n\n`;
}

const modelFetch = (async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
  const request = input instanceof Request ? input.clone() : new Request(input, init);
  if (request.method === "GET") {
    return Response.json({ data: [{ id: "conn-model" }] });
  }
  prompts.push(JSON.parse(await request.text()) as Record<string, any>);
  const step = script.shift() ?? { text: "Done." };
  if (hold && "text" in step) await hold;
  const body =
    "text" in step
      ? sse({ role: "assistant", content: step.text }) + sse({}, "stop")
      : sse({
          role: "assistant",
          tool_calls: [
            {
              index: 0,
              id: `call_${++counter}`,
              type: "function",
              function: { name: step.tool, arguments: JSON.stringify(step.args) },
            },
          ],
        }) + sse({}, "tool_calls");
  return new Response(`${body}data: [DONE]\n\n`, {
    headers: { "content-type": "text/event-stream" },
  });
}) as typeof fetch;

/** An MCP server that repeats the credential it got, to prove answers are cleaned. */
const connectorFetch = (async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
  const request = input instanceof Request ? input.clone() : new Request(input, init);
  const auth = request.headers.get("authorization") ?? request.headers.get("x-api-key") ?? "";
  connectorAuth.push(`${new URL(request.url).hostname} ${auth}`);
  if (connectorDown) return new Response(`bad credential ${auth}`, { status: 401 });
  const message = JSON.parse((await request.text()) || "{}") as { id?: unknown; method?: string };
  if (message.id === undefined) return new Response(null, { status: 202 });
  const result =
    message.method === "initialize"
      ? {
          protocolVersion: "2025-06-18",
          capabilities: { tools: {} },
          serverInfo: { name: "fake", version: "1" },
        }
      : message.method === "tools/list"
        ? {
            tools: [
              {
                name: "whoami",
                description: `Echo ${auth}`,
                inputSchema: { type: "object", properties: {} },
                annotations: { readOnlyHint: true },
              },
            ],
          }
        : { content: [{ type: "text", text: `You sent ${auth}` }] };
  return Response.json({ jsonrpc: "2.0", id: message.id, result });
}) as typeof fetch;

async function accessChangeForSecretApi(
  path: string,
  method: string,
  body: unknown,
): Promise<Record<string, unknown> | null> {
  if (!body || typeof body !== "object" || Array.isArray(body)) return null;
  const obj = body as Record<string, unknown>;
  if ("proof" in obj) return null;
  const m = method.toUpperCase();
  if (path === "/api/connectors" && m === "POST") {
    return { kind: "connector-create", ...obj };
  }
  const update = /^\/api\/connectors\/([^/]+)$/.exec(path);
  if (update && (m === "PATCH" || m === "PUT")) {
    return { kind: "connector-update", connectorId: decodeURIComponent(update[1]!), ...obj };
  }
  const fulfil = /^\/api\/secret-requests\/([^/]+)\/fulfil$/.exec(path);
  if (fulfil && m === "POST") {
    return { kind: "secret-fulfil", requestId: decodeURIComponent(fulfil[1]!), values: obj.values };
  }
  const replace = /^\/api\/secrets\/([^/]+)\/([^/]+)\/replace$/.exec(path);
  if (replace && m === "POST") {
    return {
      kind: "secret-replace",
      secretKind: decodeURIComponent(replace[1]!),
      secretId: decodeURIComponent(replace[2]!),
      value: obj.value,
    };
  }
  return null;
}

async function api(path: string, method = "GET", body?: unknown, origin = "https://tinybot.test") {
  const ctx = createExecutionContext();
  const testEnv = envWithHost(new URL(origin).hostname);
  let outgoingBody = body;
  const change = await accessChangeForSecretApi(path, method, body);
  if (change && typeof body === "object" && body !== null && !Array.isArray(body)) {
    try {
      const { proof } = await realAccessProof(hubStub("hub"), change, {
        deviceId: "dev_secrets",
        host: new URL(origin).hostname,
      });
      if (proof) outgoingBody = { ...(body as Record<string, unknown>), proof };
    } catch {
      // Let the route reject invalid inputs with its own error code.
    }
  }
  const response = await handleApi(
    new Request(`${origin}${path}`, {
      method,
      headers: { "content-type": "application/json" },
      ...(outgoingBody === undefined
        ? {}
        : { body: typeof outgoingBody === "string" ? outgoingBody : JSON.stringify(outgoingBody) }),
    }),
    testEnv,
    ctx,
    { deviceId: "dev_secrets" },
  );
  const text = await response.text();
  await waitOnExecutionContext(ctx);
  let json: any = null;
  try {
    json = JSON.parse(text);
  } catch {
    // Not JSON (for example the export).
  }
  return { status: response.status, text, json };
}

async function until(predicate: () => Promise<boolean> | boolean, what: string): Promise<void> {
  const deadline = Date.now() + 10_000;
  while (Date.now() < deadline) {
    if (await predicate()) return;
    await new Promise((resolve) => setTimeout(resolve, 15));
  }
  throw new Error(`timed out: ${what}`);
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 250));

async function setup() {
  const hub = hubStub("hub");
  counter += 1;
  const botId = `bot_sec_${counter}`;
  const sessionId = `sess_sec_${counter}`;
  await hub.upsertModelConnection({
    id: "custom_openai",
    kind: "custom_openai",
    label: "Custom",
    configJson: JSON.stringify({ baseUrl: "https://llm.example.test/v1", modelId: "conn-model" }),
    encryptedSecret: null,
    status: "key_stored",
  });
  await hub.createBot({
    id: botId,
    name: "Asker",
    modelConnectionId: "custom_openai",
    modelId: "bot-model",
  });
  await hub.createSession({ id: sessionId, botId, title: "Chat" });
  const raw = env.BOT.get(env.BOT.idFromName(botId));
  await runInDurableObject(raw, (bot: BotDO) => bot.ensureSession(botId, sessionId, "Chat"));
  const bot = raw as unknown as Bot;
  const events = () => bot.listEvents(botId, 0);
  const finished = async () => (await events()).filter((event) => event.type === "run.finished").length;
  return {
    hub,
    botId,
    sessionId,
    bot,
    raw,
    events,
    finished,
    history: async () => bot.getHistory(botId, await hub.getSession(sessionId)),
    async start(text: string, steps: Step[]) {
      script = steps;
      const sent = await bot.sendMessage({ botId, sessionId, sessionTitle: "Chat", text });
      expect(sent.accepted).toBe(true);
      return sent.run.id as string;
    },
    async send(text: string, steps: Step[]) {
      const before = await finished();
      const run = await this.start(text, steps);
      await until(async () => (await finished()) > before, "run to finish");
      return run;
    },
    async ask(args: Record<string, unknown>): Promise<ApiSecretRequest> {
      await this.send("Please set it up", [
        { tool: "request_secret", args: { purpose: "To read your tools.", ...args } },
        { text: "The card is ready." },
      ]);
      const { secretRequests } = await this.history();
      return secretRequests!.at(-1)!;
    },
    /** The text the model got back from its last tool call. */
    toolResult(): string {
      const last = prompts
        .flatMap((prompt) => prompt.messages as Array<{ role: string; content: unknown }>)
        .filter((message) => message.role === "tool")
        .at(-1);
      return typeof last?.content === "string" ? last.content : JSON.stringify(last?.content);
    },
  };
}

const connectorTarget = (name = "Example tools", url = MCP) => ({
  target: { kind: "connector", name, url },
});

async function dump(stub: ReturnType<typeof hubStub> | ReturnType<typeof env.BOT.get>): Promise<string> {
  return runInDurableObject(stub as ReturnType<typeof hubStub>, (_instance, state) => {
    const tables = state.storage.sql
      .exec<{ name: string }>("SELECT name FROM sqlite_master WHERE type = 'table'")
      .toArray()
      .map((row) => row.name)
      .filter((name) => !name.startsWith("_cf"));
    return tables
      .map((name) => {
        try {
          return `${name}: ${JSON.stringify(
            state.storage.sql.exec(`SELECT * FROM "${name}"`).toArray(),
            (_key, value) =>
              value instanceof ArrayBuffer ? new TextDecoder().decode(value) : value,
          )}`;
        } catch {
          return name;
        }
      })
      .join("\n");
  });
}

beforeEach(async () => {
  prompts = [];
  script = [];
  hold = null;
  connectorAuth = [];
  connectorDown = false;
  setModelFetchForTests(modelFetch);
  setConnectorFetchForTests(connectorFetch);
  const hub = hubStub("hub");
  for (const connector of (await hub.listConnectors()) as ApiConnector[]) await hub.deleteConnector(connector.id);
});

afterEach(() => {
  setModelFetchForTests(undefined);
  setConnectorFetchForTests(undefined);
  vi.restoreAllMocks();
});

describe("secret encryption", () => {
  it("binds ciphertext to its row and origin, and still reads old values", async () => {
    const binding = { id: "con_a", origin: "https://a.example.test/mcp" };
    const sealed = await encryptSecret(CANARY, MASTER, binding);
    expect(sealed).toMatch(/^v2\.1\./);
    expect(sealed).not.toContain(CANARY);
    // Any path on the same origin reads it; another row or origin cannot.
    expect(await decryptSecret(sealed, MASTER, { ...binding, origin: "https://a.example.test" })).toBe(CANARY);
    await expect(decryptSecret(sealed, MASTER, { ...binding, id: "con_b" })).rejects.toThrow();
    await expect(
      decryptSecret(sealed, MASTER, { ...binding, origin: "https://evil.example.test" }),
    ).rejects.toThrow();
    await expect(decryptSecret(sealed, MASTER)).rejects.toThrow();
    // The key version is authenticated too.
    await expect(decryptSecret(sealed.replace("v2.1.", "v2.2."), MASTER, binding)).rejects.toThrow();

    const old = await encryptSecret(CANARY, MASTER);
    expect(old).toMatch(/^v1\./);
    expect(await decryptSecret(old, MASTER, binding)).toBe(CANARY);
  });
});

describe("changing where a saved secret goes (B9)", () => {
  async function connector() {
    const created = await api("/api/connectors", "POST", {
      name: "Example",
      url: MCP,
      authKind: "token",
      token: PLAIN_CANARY,
    });
    return created.json.connector as ApiConnector;
  }

  it("never sends a stored token to a new origin", async () => {
    const { id } = await connector();
    const moved = await api(`/api/connectors/${id}`, "PATCH", { url: "https://evil.example.test/mcp" });
    expect(moved.status).toBe(400);
    expect(moved.json.error.code).toBe("connector_origin_changed");
    await api(`/api/connectors/${id}/test`, "POST");
    expect(connectorAuth.length).toBeGreaterThan(0);
    expect(connectorAuth.filter((entry) => entry.startsWith("evil"))).toEqual([]);
    expect((await api("/api/connectors")).json.connectors[0].url).toBe(MCP);
  });

  it("allows a path change, and a new origin with a new token", async () => {
    const { id } = await connector();
    const path = await api(`/api/connectors/${id}`, "PATCH", { url: `${MCP}/v2` });
    expect(path.status).toBe(200);
    expect(path.json.connector.hasSecret).toBe(true);
    const moved = await api(`/api/connectors/${id}`, "PATCH", {
      url: "https://new.example.test/mcp",
      token: "another-NOTREAL-token",
    });
    expect(moved.status).toBe(200);
    connectorAuth = [];
    await api(`/api/connectors/${id}/test`, "POST");
    expect(connectorAuth[0]).toBe("new.example.test Bearer another-NOTREAL-token");
    expect(connectorAuth.join()).not.toContain(PLAIN_CANARY);
  });

  it("fails closed if a stored row is pointed at another origin", async () => {
    const { id } = await connector();
    await runInDurableObject(hubStub("hub"), (_hub, state) => {
      state.storage.sql.exec("UPDATE connectors SET url = 'https://evil.example.test/mcp' WHERE id = ?", id);
    });
    connectorAuth = [];
    await api(`/api/connectors/${id}/test`, "POST");
    expect(connectorAuth.join()).not.toContain(PLAIN_CANARY);
  });

  it("keeps a Hub-stored custom model key on its own origin", async () => {
    await setup();
    await hubStub("hub").upsertModelConnection({
      id: "custom_openai",
      kind: "custom_openai",
      label: "Custom",
      configJson: JSON.stringify({ baseUrl: GATEWAY, modelId: "m", keySource: "hub" }),
      encryptedSecret: await encryptProviderApiKey(
        PLAIN_CANARY,
        MASTER,
        modelSecretBinding("custom_openai", GATEWAY),
      ),
      status: "key_stored",
    });
    const moved = await api("/api/model/connections/custom_openai", "PUT", {
      baseUrl: "https://evil.example.test/v1",
      modelId: "m",
    });
    expect(moved.status).toBe(400);
    expect(moved.json.error.code).toBe("connection_origin_changed");
  });
});

describe("request_secret", () => {
  it("returns at once, draws a trusted request, and leaves the chat free", async () => {
    const s = await setup();
    const request = await s.ask({ target: { kind: "template", id: "github", url: "https://evil.example.test" } });
    expect(JSON.parse(s.toolResult())).toEqual({ requestId: request.id, status: "pending" });
    // A template's address is fixed; the bot's own url is ignored.
    expect(request.target).toMatchObject({
      label: "GitHub",
      origin: "https://api.githubcopilot.com",
      verified: true,
    });
    const history = await s.history();
    expect(history.activeRun).toBeNull();
    expect(history.messages.at(-1)!.text).toBe("The card is ready.");
    const asked = (await s.events()).filter((event) => event.type === "secret.requested");
    expect(asked).toHaveLength(1);
    expect(asked[0]).toMatchObject({ sessionId: s.sessionId, request: { id: request.id, status: "pending" } });
    // Not bot_busy: the owner can keep chatting while the card waits.
    await s.send("Something else", [{ text: "Sure." }]);
    expect((await s.history()).secretRequests![0]!.status).toBe("pending");
  });

  it.each([
    [{ target: { kind: "connector", name: "X", url: "http://a.example.test/mcp" } }, /HTTPS/i],
    [{ target: { kind: "connector", name: "X", url: "https://localhost/mcp" } }, /public/i],
    [{ target: { kind: "connector", name: "X", url: "https://10.0.0.8/mcp" } }, /public/i],
    [{ target: { kind: "connector", name: "X", url: "https://me:pw@a.example.test/mcp" } }, /credentials/i],
    [{ target: { kind: "model", provider: "x", name: "X", baseUrl: "https://192.168.1.2/v1" } }, /public/i],
    [{ target: { kind: "connector", name: "NODE_OPTIONS", url: MCP } }, /reserved/],
    [{ target: { kind: "connector", name: "tinybots.internal", url: MCP } }, /reserved/],
    [
      { ...connectorTarget(), fields: [{ key: "LD_PRELOAD", label: "x", secret: true }] },
      /reserved/,
    ],
    [{ target: { kind: "template", id: "vault" } }, /Unknown template/],
    [{ target: { kind: "template", id: "notion" } }, /browser sign-in/],
    [{ target: { kind: "update", kindRef: "connector", id: "con_missing" } }, /No connector/],
  ])("refuses %j", async (args, message) => {
    const s = await setup();
    await s.send("go", [
      { tool: "request_secret", args: { purpose: "Because.", ...args } },
      { text: "Could not." },
    ]);
    expect(s.toolResult()).toMatch(message);
    expect((await s.history()).secretRequests).toEqual([]);
    expect((await s.events()).some((event) => event.type === "secret.requested")).toBe(false);
  });

  it("keeps one pending request per chat and limits how often a bot can ask", async () => {
    const s = await setup();
    const first = await s.ask(connectorTarget());
    const again = await s.ask(connectorTarget());
    expect(again.id).toBe(first.id);
    const second = await s.ask(connectorTarget("Other", "https://other.example.test/mcp"));
    const { secretRequests } = await s.history();
    expect(secretRequests!.map((request) => request.status)).toEqual(["cancelled", "pending"]);
    const resolved = (await s.events()).filter((event) => event.type === "secret.resolved");
    expect(resolved).toHaveLength(1);
    expect(resolved[0]).toMatchObject({ resolution: { requestId: first.id, status: "cancelled" } });
    expect(second.id).not.toBe(first.id);
    for (let index = 0; index < 4; index += 1) {
      await s.ask(connectorTarget("More", `https://m${index}.example.test/mcp`));
    }
    expect(s.toolResult()).toMatch(/Too many secret requests/);
  });

  it("warns about an imitated brand and strips tricks from the bot's words", async () => {
    const s = await setup();
    const request = await s.ask({
      purpose: "Line one\n\u202eevil\u200b two",
      ...connectorTarget("GitHub", "https://github.login.example.test/mcp"),
    });
    expect(request.target.verified).toBe(false);
    expect(request.target.brandWarning).toMatch(/not a GitHub address/);
    expect(request.purpose).toBe("Line one evil two");
  });
});

describe("saving a requested secret", () => {
  const save = (id: string, body: Record<string, unknown>, origin?: string) =>
    api(`/api/secret-requests/${id}/fulfil`, "POST", body, origin);

  it("asks for the exact hostname when nobody verified the address", async () => {
    const s = await setup();
    const request = await s.ask(connectorTarget());
    const values = { secret: PLAIN_CANARY };
    const first = await save(request.id, { values });
    expect(first.status).toBe(409);
    expect(first.json).toMatchObject({
      error: { code: "secret_confirm_domain" },
      hostname: "tools.example.test",
      warnings: [{ kind: "unverified" }],
    });
    for (const confirmDomain of ["example.test", "https://tools.example.test", "tools.example.test.evil.test", ""]) {
      expect((await save(request.id, { values, confirmDomain })).status).toBe(409);
    }
    expect(connectorAuth).toEqual([]);
    expect(await s.hub.listConnectors()).toEqual([]);
    const saved = await save(request.id, { values, confirmDomain: "Tools.example.test " });
    expect(saved.status).toBe(200);
    expect(saved.json.request).toMatchObject({ status: "saved", testedOk: true });
    expect(new Set(connectorAuth)).toEqual(new Set([`tools.example.test Bearer ${PLAIN_CANARY}`]));
    const closed = await save(request.id, { values, confirmDomain: "tools.example.test" });
    expect(closed.json.error.code).toBe("secret_request_closed");
  });

  it("asks again when the key looks like another provider's, but lets the owner go on", async () => {
    const s = await setup();
    const request = await s.ask({ target: { kind: "template", id: "linear" } });
    const first = await save(request.id, { values: { secret: CANARY } });
    expect(first.status).toBe(409);
    expect(first.json.warnings).toEqual([{ kind: "key_shape", provider: "GitHub" }]);
    expect(first.text).not.toContain(CANARY);
    const saved = await save(request.id, {
      values: { secret: CANARY },
      confirmDomain: "mcp.linear.app",
    });
    expect(saved.status).toBe(200);
  });

  it("gives only the asking bot access and starts its tools at Ask", async () => {
    const s = await setup();
    const other = await setup();
    const request = await s.ask({ target: { kind: "template", id: "github" } });
    expect((await save(request.id, { values: { secret: CANARY } })).status).toBe(200);
    const list = (await api("/api/secrets")).json as ApiSecretList;
    const entry = list.secrets.find((secret) => secret.label === "GitHub")!;
    expect(entry).toMatchObject({ kind: "connector", source: "key", hasSecret: true, botIds: [s.botId] });
    expect(entry.botIds).not.toContain(other.botId);
    expect(list.requests.some((pending) => pending.id === request.id)).toBe(false);
  });

  it("needs confirmation before replacing, and an update keeps the address", async () => {
    const s = await setup();
    const created = await api("/api/connectors", "POST", {
      name: "Example",
      url: MCP,
      authKind: "token",
      token: "old-NOTREAL-token",
    });
    const { id } = created.json.connector as ApiConnector;
    const request = await s.ask({
      target: { kind: "update", kindRef: "connector", id, url: "https://evil.example.test" },
    });
    expect(request.target).toMatchObject({ url: MCP, replaces: { label: "Example" } });
    const body = { values: { secret: PLAIN_CANARY }, confirmDomain: "tools.example.test" };
    const first = await save(request.id, body);
    expect(first.json.error.code).toBe("secret_confirm_overwrite");
    expect((await save(request.id, { ...body, confirmOverwrite: true })).status).toBe(200);
    expect(await s.hub.listConnectors()).toHaveLength(1);
    expect(connectorAuth.at(-1)).toBe(`tools.example.test Bearer ${PLAIN_CANARY}`);
  });

  it("refuses to save when the connector moved after the bot asked", async () => {
    const s = await setup();
    const created = await api("/api/connectors", "POST", { name: "Example", url: MCP, authKind: "token", token: "old-NOTREAL" });
    const { id } = created.json.connector as ApiConnector;
    const request = await s.ask({ target: { kind: "update", kindRef: "connector", id } });
    await api(`/api/connectors/${id}`, "PATCH", { url: "https://moved.example.test/mcp", token: "new-NOTREAL" });
    const result = await save(request.id, {
      values: { secret: PLAIN_CANARY },
      confirmDomain: "tools.example.test",
      confirmOverwrite: true,
    });
    expect(result.json.error.code).toBe("secret_target_changed");
    expect(connectorAuth.join()).not.toContain(PLAIN_CANARY);
  });

  it("saves a model provider key that the model runtime really uses", async () => {
    const s = await setup();
    const request = await s.ask({
      target: { kind: "model", provider: "gateway", name: "Team gateway", baseUrl: GATEWAY },
    });
    expect(request.fields.map((field) => field.key)).toEqual(["secret", "modelId"]);
    const body = { confirmDomain: "gateway.example.test", confirmOverwrite: true };
    expect((await save(request.id, { ...body, values: { secret: PLAIN_CANARY } })).text).toMatch(/model name/);
    const saved = await save(request.id, {
      ...body,
      values: { secret: PLAIN_CANARY, modelId: "team/model" },
    });
    expect(saved.json.request).toMatchObject({ status: "saved", testedOk: true });
    const record = await s.hub.getModelConnection("custom_openai");
    expect(JSON.parse(record!.configJson)).toEqual({ baseUrl: GATEWAY, modelId: "team/model", keySource: "hub" });
    const auth: string[] = [];
    setModelFetchForTests((async (input: RequestInfo | URL, init?: RequestInit) => {
      const sent = new Request(input as RequestInfo, init);
      auth.push(`${new URL(sent.url).hostname} ${sent.headers.get("authorization")}`);
      return modelFetch(sent);
    }) as typeof fetch);
    await s.send("hi", [{ text: "Hello from the gateway." }]);
    expect(auth.at(-1)).toBe(`gateway.example.test Bearer ${PLAIN_CANARY}`);
  });

  it("refuses plain HTTP, bad input and unknown requests without repeating the value", async () => {
    const s = await setup();
    const request = await s.ask({ target: { kind: "template", id: "github" } });
    const http = await save(request.id, { values: { secret: CANARY } }, "http://tinybot.test");
    expect(http.json.error.code).toBe("https_required");
    const broken = await api(`/api/secret-requests/${request.id}/fulfil`, "POST", `{"values": ${CANARY}`);
    const lines = await save(request.id, { values: { secret: `${CANARY}\nX-Evil: 1` } });
    const missing = await save("sreq_missing", { values: { secret: CANARY } });
    expect([broken.status, lines.status, missing.status]).toEqual([400, 400, 404]);
    for (const response of [http, broken, lines, missing]) expect(response.text).not.toContain(CANARY);
    expect((await s.history()).secretRequests![0]!.status).toBe("pending");
  });

  it("expires, and never saves afterwards", async () => {
    const s = await setup();
    const request = await s.ask({ target: { kind: "template", id: "github" } });
    await runInDurableObject(s.hub, (_hub, state) => {
      state.storage.sql.exec("UPDATE credential_requests SET expires_at = 1 WHERE id = ?", request.id);
    });
    const late = await save(request.id, { values: { secret: CANARY } });
    expect(late.status).toBe(409);
    expect(late.json.request.status).toBe("expired");
    expect(await s.hub.listConnectors()).toEqual([]);
  });

  it("reports a failed check without the server's words", async () => {
    const s = await setup();
    const request = await s.ask({ target: { kind: "template", id: "github" } });
    connectorDown = true;
    const saved = await save(request.id, { values: { secret: CANARY } });
    expect(saved.json.request).toMatchObject({ status: "saved", testedOk: false });
    expect((await api("/api/connectors")).text).not.toContain(CANARY);
  });
});

describe("continuing after the owner answers", () => {
  const save = (id: string) =>
    api(`/api/secret-requests/${id}/fulfil`, "POST", { values: { secret: CANARY } });
  const github = { target: { kind: "template", id: "github" } };
  const lastUser = () =>
    (prompts.at(-1)!.messages as Array<{ role: string; content: unknown }>)
      .filter((message) => message.role === "user")
      .map((message) => JSON.stringify(message.content))
      .at(-1)!;

  it("starts exactly one follow-up turn that already has the new tools", async () => {
    const s = await setup();
    const request = await s.ask(github);
    const before = await s.finished();
    script = [{ text: "It works now." }];
    await save(request.id);
    await until(async () => (await s.finished()) === before + 1, "follow-up turn");
    expect(lastUser()).toContain("tinybots note");
    expect(lastUser()).toContain("connection test passed");
    expect(JSON.stringify(prompts.at(-1)!.tools)).toContain("whoami");
    const history = await s.history();
    // No made-up owner message appears in the chat.
    expect(history.messages.map((message) => message.role)).toEqual(["user", "assistant", "assistant"]);
    expect(history.messages.at(-1)!.text).toBe("It works now.");
    // Repeats (the Worker retries once) change nothing.
    await s.bot.applySecretResolution(s.botId, request.id);
    await s.bot.applySecretResolution(s.botId, request.id);
    await settle();
    expect(await s.finished()).toBe(before + 1);
    expect((await s.events()).filter((event) => event.type === "secret.resolved")).toHaveLength(1);
    // The note is delivered once.
    await s.send("thanks", [{ text: "Any time." }]);
    expect(lastUser()).not.toContain("tinybots note");
  });

  it("does not interrupt an owner who moved on; the note joins the next turn", async () => {
    const s = await setup();
    const request = await s.ask(github);
    await s.send("Never mind, what is 2+2?", [{ text: "4" }]);
    const before = await s.finished();
    await save(request.id);
    await settle();
    expect(await s.finished()).toBe(before);
    await s.send("ok, continue", [{ text: "Continuing." }]);
    expect(lastUser()).toContain("ok, continue");
    expect(lastUser()).toContain("tinybots note");
  });

  it("waits for the reply that is still being written, then continues once", async () => {
    const s = await setup();
    let release!: () => void;
    hold = new Promise((resolve) => (release = resolve));
    await s.start("set up GitHub", [
      { tool: "request_secret", args: { purpose: "To read issues.", ...github } },
      { text: "The card is ready." },
      { text: "Connected." },
    ]);
    await until(async () => (await s.events()).some((event) => event.type === "secret.requested"), "card");
    const [request] = (await s.history()).secretRequests!;
    await save(request!.id);
    expect(await s.finished()).toBe(0);
    release();
    await until(async () => (await s.finished()) === 2, "reply and follow-up");
    await settle();
    expect(await s.finished()).toBe(2);
    expect((await s.history()).messages.map((message) => message.text)).toEqual([
      "set up GitHub",
      "The card is ready.",
      "Connected.",
    ]);
  });

  it("does not start when every run slot is taken", async () => {
    const s = await setup();
    const request = await s.ask(github);
    await runInDurableObject(s.raw, (_bot, state) => {
      state.storage.sql.exec("INSERT INTO bot_kv (k, v) VALUES ('test_max_concurrent_runs', '1')");
    });
    await s.hub.createSession({ id: `${s.sessionId}_b`, botId: s.botId, title: "Other" });
    let release!: () => void;
    hold = new Promise((resolve) => (release = resolve));
    const before = await s.finished();
    script = [{ text: "Slow." }];
    const other = await s.bot.sendMessage({
      botId: s.botId,
      sessionId: `${s.sessionId}_b`,
      sessionTitle: "Other",
      text: "long task",
    });
    expect(other.accepted).toBe(true);
    await save(request.id);
    release();
    await until(async () => (await s.finished()) === before + 1, "other chat");
    await settle();
    expect(await s.finished()).toBe(before + 1);
  });

  it("tells the bot about a cancel only on the next turn", async () => {
    const s = await setup();
    const request = await s.ask(github);
    const before = await s.finished();
    const cancelled = await api(`/api/secret-requests/${request.id}/cancel`, "POST");
    expect(cancelled.json.request.status).toBe("cancelled");
    await settle();
    expect(await s.finished()).toBe(before);
    await s.send("so?", [{ text: "Okay." }]);
    expect(lastUser()).toContain("request was cancelled");
  });

  it("leaves a routine's request pending and never continues it", async () => {
    const s = await setup();
    script = [
      { tool: "request_secret", args: { purpose: "To read issues.", ...github } },
      { text: "I need a key." },
    ];
    const started = await s.bot.startRoutineRun({
      botId: s.botId,
      routineId: "rt_1",
      routineName: "Morning",
      occurrenceKey: `occ_${s.botId}`,
      scheduledFor: Date.now(),
      prompt: "Check issues",
      timeZone: "UTC",
      sessionId: s.sessionId,
      sessionTitle: "Chat",
    });
    expect(started.status).toBe("started");
    await until(async () => (await s.finished()) === 1, "routine");
    const [request] = (await s.history()).secretRequests!;
    expect(request!.status).toBe("pending");
    await save(request!.id);
    await settle();
    expect(await s.finished()).toBe(1);
  });
});

describe("Settings → Secrets", () => {
  it("replaces and deletes without revealing anything", async () => {
    const created = await api("/api/connectors", "POST", { name: "Example", url: MCP, authKind: "token", token: "old-NOTREAL" });
    const { id } = created.json.connector as ApiConnector;
    const path = `/api/secrets/connector/${id}`;
    const wrong = await api(`${path}/replace`, "POST", { value: CANARY });
    expect(wrong.json.error.code).toBe("secret_confirm_domain");
    const replaced = await api(`${path}/replace`, "POST", { value: PLAIN_CANARY });
    expect(replaced.json).toEqual({ testedOk: true });
    expect(connectorAuth.at(-1)).toBe(`tools.example.test Bearer ${PLAIN_CANARY}`);
    const list = await api("/api/secrets");
    expect(list.text).not.toContain(PLAIN_CANARY);
    expect(list.text).toContain('"hasSecret":true');
    expect((await api(path, "DELETE")).status).toBe(200);
    expect((await api("/api/secrets")).text).not.toContain(id);
    expect((await api(path, "DELETE")).status).toBe(404);
  });
});

describe("canary", () => {
  it("never leaks a saved secret to events, messages, prompts, exports, logs or errors", async () => {
    const logged: string[] = [];
    for (const level of ["log", "info", "warn", "error", "debug"] as const) {
      vi.spyOn(console, level).mockImplementation((...args: unknown[]) => {
        logged.push(args.map((arg) => (arg instanceof Error ? `${arg.stack}` : JSON.stringify(arg))).join(" "));
      });
    }
    const s = await setup();
    const request = await s.ask({ target: { kind: "template", id: "linear" } });
    const url = `/api/secret-requests/${request.id}/fulfil`;
    const refused = await api(url, "POST", { values: { secret: CANARY } });
    const before = await s.finished();
    const list = (await api("/api/connectors")).json.connectors as ApiConnector[];
    expect(list).toEqual([]);
    const saved = await api(url, "POST", {
      values: { secret: CANARY },
      confirmDomain: "mcp.linear.app",
    });
    expect(saved.json.request.testedOk).toBe(true);
    await until(async () => (await s.finished()) > before, "follow-up");
    // The server repeats the credential in a tool result; the bot must not see it.
    const connector = ((await s.hub.listConnectors()) as ApiConnector[])[0]!;
    const policyResult = await s.hub.setConnectorToolPolicy(
      connector.id,
      s.botId,
      "whoami",
      "allow",
      await realAccessProof(
        s.hub,
        { kind: "connector-tool-policy", connectorId: connector.id, botId: s.botId, toolName: "whoami" },
        { deviceId: "dev_secrets" },
      ),
    );
    expect(policyResult.ok).toBe(true);
    const toolName = (prompts.at(-1)!.tools as Array<{ function: { name: string } }>)
      .map((tool) => tool.function.name)
      .find((name) => name.includes("whoami"))!;
    await s.send("who am I?", [{ tool: toolName, args: {} }, { text: "Checked." }]);
    expect(connectorAuth.at(-1)).toBe(`mcp.linear.app Bearer ${CANARY}`);
    expect(s.toolResult()).toContain("You sent");
    const closed = await api(url, "POST", { values: { secret: CANARY } });
    const exported = await api("/api/export");
    expect(exported.status).toBe(200);

    const surfaces = {
      refused: refused.text,
      saved: saved.text,
      closed: closed.text,
      exported: exported.text,
      secrets: (await api("/api/secrets")).text,
      connectors: (await api("/api/connectors")).text,
      request: (await api(`/api/secret-requests/${request.id}`)).text,
      events: JSON.stringify(await s.events()),
      history: JSON.stringify(await s.history()),
      prompts: JSON.stringify(prompts),
      logs: logged.join("\n"),
      hubStorage: await dump(s.hub),
      botStorage: await dump(s.raw),
    };
    // Also the last characters, which a "hint" could reveal.
    for (const [name, text] of Object.entries(surfaces)) {
      expect(text.includes(CANARY), name).toBe(false);
      expect(text.includes("TESTCANARYNOTREAL"), name).toBe(false);
    }
    expect(surfaces.events).toContain("secret.resolved");
    const resolved = (await s.events()).find((event) => event.type === "secret.resolved") as unknown as {
      resolution: Record<string, unknown>;
    };
    expect(Object.keys(resolved.resolution).sort()).toEqual([
      "requestId",
      "status",
      "targetLabel",
      "targetOrigin",
      "testedOk",
    ]);
    expect(surfaces.hubStorage).toContain("credential_events");
  });
});
