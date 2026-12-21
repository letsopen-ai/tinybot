import { env, runInDurableObject } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import type { ApiBot, ApiEvent, ApiHistory, ApiSendResult, ApiSession } from "@tinybots/protocol";
import worker from "../src/index";
import type { Env } from "../src/env";
import type { BotDO } from "../src/bot-do";
import { sha256Hex } from "../src/auth/crypto";

const PUBLIC_HOST = "hub.example.test";
const ctx = {
  waitUntil() {},
  passThroughOnException() {},
} as unknown as ExecutionContext;

function testEnv(bootstrapCodeHash: string): Env {
  return {
    HUB: env.HUB,
    BOT: env.BOT,
    ASSETS: env.ASSETS,
    AI: env.AI,
    PUBLIC_HOST,
    SESSION_SIGNING_KEY: ["test", "session", "signing", "key"].join("-"),
    CONNECTOR_MASTER_KEY: ["test", "connector", "master", "key"].join("-"),
    CUSTOM_API_KEY: ["test", "custom", "api", "key"].join("-"),
    BOOTSTRAP_CODE_HASH: bootstrapCodeHash,
  };
}

async function call(testEnvironment: Env, req: Request): Promise<Response> {
  return await worker.fetch!(
    req as unknown as Parameters<NonNullable<typeof worker.fetch>>[0],
    testEnvironment,
    ctx,
  );
}

function request(
  path: string,
  options: {
    method?: string;
    body?: unknown;
    cookie?: string;
    upgrade?: boolean;
  } = {},
): Request {
  const headers = new Headers();
  if (options.cookie) headers.set("cookie", options.cookie);
  if (options.body !== undefined) headers.set("content-type", "application/json");
  if (options.method && options.method !== "GET" && options.method !== "HEAD") {
    headers.set("origin", `https://${PUBLIC_HOST}`);
  }
  if (options.upgrade) headers.set("upgrade", "websocket");
  return new Request(`https://${PUBLIC_HOST}${path}`, {
    method: options.method ?? (options.body === undefined ? "GET" : "POST"),
    headers,
    body: options.body === undefined ? undefined : JSON.stringify(options.body),
  });
}

async function json<T>(response: Response): Promise<T> {
  return (await response.json()) as T;
}

async function waitUntil(predicate: () => Promise<boolean>, timeoutMs = 8000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await predicate()) return;
    await new Promise((resolve) => setTimeout(resolve, 15));
  }
  throw new Error(`condition not met within ${timeoutMs}ms`);
}

describe("live web end-to-end flow against workerd with the fake model", () => {
  it("signs in with a bootstrap code, creates a bot, streams a reply, and reloads the same history", async () => {
    const code = "web-e2e-bootstrap";
    const testEnvironment = testEnv(await sha256Hex(code));

    // 1. Sign in with a bootstrap code.
    const bootstrap = await call(
      testEnvironment,
      request("/api/auth/bootstrap", { body: { code, label: "Phone" } }),
    );
    expect(bootstrap.status).toBe(200);
    const cookie = bootstrap.headers.get("set-cookie")!.split(";")[0]!;

    // 2. A signed-in browser opens the app: no bots yet, then creates the first bot.
    const empty = await call(testEnvironment, request("/api/bots", { cookie }));
    expect(empty.status).toBe(200);
    expect((await json<{ bots: ApiBot[] }>(empty)).bots).toEqual([]);

    const created = await call(
      testEnvironment,
      request("/api/bots", {
        method: "POST",
        cookie,
        body: {
          name: "Sunny",
          themeColor: "apricot",
          modelConnectionId: "ai_gateway",
          modelId: "fake-model",
        },
      }),
    );
    expect(created.status).toBe(201);
    const bot = (await json<{ bot: ApiBot }>(created)).bot;
    expect(bot.name).toBe("Sunny");

    const gateway = await call(
      testEnvironment,
      request("/api/model/connections/ai_gateway", {
        method: "PUT",
        cookie,
        body: { gatewayId: "gateway-test", modelId: "fake-model" },
      }),
    );
    expect(gateway.status).toBe(200);

    const sessionCreated = await call(
      testEnvironment,
      request(`/api/bots/${bot.id}/sessions`, {
        method: "POST",
        cookie,
        body: { title: "New chat" },
      }),
    );
    expect(sessionCreated.status).toBe(201);
    const session = (await json<{ session: ApiSession }>(sessionCreated)).session;

    const botStub = env.BOT.get(env.BOT.idFromName(bot.id));
    await runInDurableObject(botStub, async (instance) => {
      await (instance as BotDO).configureTestModel({
        turns: [{ kind: "text", text: "Streamed reply from the live Hub." }],
      });
    });

    // 3. Open the live event stream and send a message with clientId and timeZone.
    const stream = await call(
      testEnvironment,
      request(`/api/bots/${bot.id}/events?after=0`, { cookie, upgrade: true }),
    );
    expect(stream.status).toBe(101);
    const socket = stream.webSocket!;
    socket.accept();
    const events: ApiEvent[] = [];
    socket.addEventListener("message", (event) => {
      events.push(JSON.parse(String(event.data)) as ApiEvent);
    });

    const sent = await call(
      testEnvironment,
      request(`/api/bots/${bot.id}/sessions/${session.id}/messages`, {
        method: "POST",
        cookie,
        body: { text: "Hello from the browser", clientId: "web-client-1", timeZone: "Asia/Shanghai" },
      }),
    );
    expect(sent.status).toBe(202);
    const accepted = await json<ApiSendResult>(sent);
    expect(accepted.accepted).toBe(true);

    await waitUntil(async () =>
      events.some((event) => event.type === "run.finished" && event.status === "done"),
    );
    expect(events.some((event) => event.type === "run.delta")).toBe(true);
    const finished = events.find(
      (event): event is Extract<ApiEvent, { type: "run.finished" }> =>
        event.type === "run.finished",
    );
    expect(finished?.status).toBe("done");
    expect(finished?.text).toBe("Streamed reply from the live Hub.");
    socket.close();
    const lastSeq = events.at(-1)!.seq;

    // 4. Reload: a fresh page fetch replays history and the same messages.
    const reloadBots = await call(testEnvironment, request("/api/bots", { cookie }));
    expect((await json<{ bots: ApiBot[] }>(reloadBots)).bots.map((entry) => entry.id)).toEqual([
      bot.id,
    ]);
    const reloadSessions = await call(
      testEnvironment,
      request(`/api/bots/${bot.id}/sessions`, { cookie }),
    );
    expect((await json<{ sessions: ApiSession[] }>(reloadSessions)).sessions[0]?.title).toBe(
      "Hello from the browser",
    );
    const historyResponse = await call(
      testEnvironment,
      request(`/api/bots/${bot.id}/sessions/${session.id}/messages`, { cookie }),
    );
    expect(historyResponse.status).toBe(200);
    const history = await json<ApiHistory>(historyResponse);
    expect(history.messages.map((message) => message.role)).toEqual(["user", "assistant"]);
    expect(history.messages[0]?.text).toBe("Hello from the browser");
    expect(history.messages[0]?.id).toBe("web-client-1");
    expect(history.messages[1]?.text).toBe("Streamed reply from the live Hub.");
    expect(history.activeRun).toBeNull();
    expect(history.lastSeq).toBe(lastSeq);
    expect(history.messages.map((message) => message.id)).toEqual(
      events
        .filter(
          (event): event is Extract<ApiEvent, { type: "session.message" }> =>
            event.type === "session.message",
        )
        .map((event) => event.message.id),
    );
  });

  it("closes an already-open browser event stream when its device is revoked", async () => {
    const code = "web-e2e-revoked-stream";
    const testEnvironment = testEnv(await sha256Hex(code));

    const bootstrap = await call(
      testEnvironment,
      request("/api/auth/bootstrap", { body: { code, label: "Phone" } }),
    );
    expect(bootstrap.status).toBe(200);
    const cookie = bootstrap.headers.get("set-cookie")!.split(";")[0]!;
    const deviceId = ((await json<{ device: { id: string } }>(bootstrap)).device).id;

    const created = await call(
      testEnvironment,
      request("/api/bots", {
        method: "POST",
        cookie,
        body: { name: "Revoked Stream Bot", modelConnectionId: "ai_gateway", modelId: "fake" },
      }),
    );
    expect(created.status).toBe(201);
    const bot = (await json<{ bot: ApiBot }>(created)).bot;

    const stream = await call(
      testEnvironment,
      request(`/api/bots/${bot.id}/events?after=0`, { cookie, upgrade: true }),
    );
    expect(stream.status).toBe(101);
    const socket = stream.webSocket!;
    socket.accept();
    const closed = new Promise<{ code: number; reason: string }>((resolve) => {
      socket.addEventListener("close", (event) => {
        resolve({ code: event.code, reason: event.reason });
      });
    });

    const revoke = await call(
      testEnvironment,
      request(`/api/auth/devices/${deviceId}`, { method: "DELETE", cookie }),
    );
    expect(revoke.status).toBe(200);

    const outcome = await Promise.race([
      closed,
      new Promise<never>((_, reject) =>
        setTimeout(() => reject(new Error("event stream stayed open after device revocation")), 1000),
      ),
    ]);
    expect(outcome).toMatchObject({ code: 1008, reason: "device_revoked" });

    const reconnect = await call(
      testEnvironment,
      request(`/api/bots/${bot.id}/events?after=0`, { cookie, upgrade: true }),
    );
    expect(reconnect.status).toBe(401);
  });
});
