import { env, runInDurableObject } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import type { ApiEvent } from "@tinybot/protocol";
import worker from "../src/index";
import type { Env } from "../src/env";
import { sha256Hex } from "../src/auth/crypto";
import type { BotDO } from "../src/bot-do";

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

async function call(testEnvironment: Env, req: Request): Promise<Response> {
  return worker.fetch!(
    req as unknown as Parameters<NonNullable<typeof worker.fetch>>[0],
    testEnvironment,
    ctx,
  );
}

async function json<T>(response: Response): Promise<T> {
  return (await response.json()) as T;
}

function cookieFrom(response: Response): string {
  const header = response.headers.get("set-cookie");
  expect(header).toBeTruthy();
  return header!.split(";")[0]!;
}

async function waitUntil(predicate: () => Promise<boolean>, timeoutMs = 8000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await predicate()) return;
    await new Promise((resolve) => setTimeout(resolve, 15));
  }
  throw new Error(`condition not met within ${timeoutMs}ms`);
}

describe("Worker-authenticated Bot API", () => {
  it("streams a reply through the Worker for a signed-in device and rejects a cookie-less send", async () => {
    const code = "worker-api-bootstrap";
    const testEnvironment = testEnv(await sha256Hex(code));

    const bootstrap = await call(
      testEnvironment,
      request("/api/auth/bootstrap", { body: { code, label: "Phone" } }),
    );
    expect(bootstrap.status).toBe(200);
    const cookie = cookieFrom(bootstrap);

    const created = await call(
      testEnvironment,
      request("/api/bots", {
        method: "POST",
        cookie,
        body: { name: "Worker Sunny" },
      }),
    );
    expect(created.status).toBe(201);
    const botId = (await json<{ bot: { id: string } }>(created)).bot.id;

    const gateway = await call(
      testEnvironment,
      request("/api/model/connections/ai_gateway", {
        method: "PUT",
        cookie,
        body: { gatewayId: "gateway-test", modelId: "fake-model" },
      }),
    );
    expect(gateway.status).toBe(200);
    const patched = await call(
      testEnvironment,
      request(`/api/bots/${botId}`, {
        method: "PATCH",
        cookie,
        body: { modelConnectionId: "ai_gateway", modelId: "fake-model" },
      }),
    );
    expect(patched.status).toBe(200);

    const sessionResponse = await call(
      testEnvironment,
      request(`/api/bots/${botId}/sessions`, {
        method: "POST",
        cookie,
        body: { title: "Worker chat" },
      }),
    );
    expect(sessionResponse.status).toBe(201);
    const sessionId = (await json<{ session: { id: string } }>(sessionResponse)).session.id;

    const botStub = env.BOT.get(env.BOT.idFromName(botId));
    await runInDurableObject(botStub, async (bot: BotDO) => {
      await bot.configureTestModel({
        turns: [{ kind: "text", text: "Streamed reply through the Worker." }],
      });
    });

    // The event stream goes through withSecurityHeaders untouched, so the
    // response still carries its WebSocket handle and no buffered body.
    const stream = await call(
      testEnvironment,
      request(`/api/bots/${botId}/events?after=0`, { cookie, upgrade: true }),
    );
    expect(stream.status).toBe(101);
    expect(stream.webSocket).toBeDefined();
    expect(stream.headers.get("x-content-type-options")).toBeNull();
    expect(stream.headers.get("content-security-policy")).toBeNull();

    const socket = stream.webSocket!;
    socket.accept();
    const events: ApiEvent[] = [];
    socket.addEventListener("message", (event) => {
      events.push(JSON.parse(String(event.data)) as ApiEvent);
    });

    const send = await call(
      testEnvironment,
      request(`/api/bots/${botId}/sessions/${sessionId}/messages`, {
        method: "POST",
        cookie,
        body: { text: "Hello from the phone", timeZone: "Asia/Shanghai" },
      }),
    );
    expect(send.status).toBe(202);

    await waitUntil(async () =>
      events.some((event) => event.type === "run.finished" && event.status === "done"),
    );
    expect(events.some((event) => event.type === "run.delta")).toBe(true);
    expect(
      events.some(
        (event) =>
          event.type === "run.finished" && event.text === "Streamed reply through the Worker.",
      ),
    ).toBe(true);
    socket.close();

    const noCookie = await call(
      testEnvironment,
      request(`/api/bots/${botId}/sessions/${sessionId}/messages`, {
        method: "POST",
        body: { text: "No cookie" },
      }),
    );
    expect(noCookie.status).toBe(401);
  });
});
