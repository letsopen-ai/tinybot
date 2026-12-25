import { env, runInDurableObject } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import type { ApiHistory } from "@tinybots/protocol";
import { handleApi } from "../src/api";
import { sha256Hex } from "../src/auth/crypto";
import type { BotDO } from "../src/bot-do";
import { readArtifact, saveArtifacts } from "../src/bot/stored-artifacts";
import type { Env } from "../src/env";
import { artifactFrameResponse, buildArtifactCsp, isArtifactFramePath } from "../src/http/artifact-frame";
import { stripBlockedTags } from "../src/http/artifact-lockdown";
import { buildCsp, withSecurityHeaders } from "../src/http/security";
import worker from "../src/index";

const HOST = "hub.example.test";
const ctx = { waitUntil() {}, passThroughOnException() {} } as unknown as ExecutionContext;

async function setup() {
  const code = `artifact-${crypto.randomUUID()}`;
  const testEnv = { ...env, PUBLIC_HOST: HOST, BOOTSTRAP_CODE_HASH: await sha256Hex(code) } as unknown as Env;
  let cookie = "";
  const call = (path: string, options: { body?: unknown; method?: string; headers?: Record<string, string> } = {}) =>
    worker.fetch!(
      new Request(`https://${HOST}${path}`, {
        method: options.method ?? (options.body === undefined ? "GET" : "POST"),
        headers: {
          ...(cookie ? { cookie } : {}),
          ...(options.body === undefined ? {} : { "content-type": "application/json", origin: `https://${HOST}` }),
          ...options.headers,
        },
        ...(options.body === undefined ? {} : { body: JSON.stringify(options.body) }),
      }) as unknown as Parameters<NonNullable<typeof worker.fetch>>[0],
      testEnv,
      ctx,
    ) as Promise<Response>;
  const boot = await call("/api/auth/bootstrap", { body: { code, label: "Phone" } });
  expect(boot.status).toBe(200);
  cookie = boot.headers.get("set-cookie")!.split(";")[0]!;
  await call("/api/model/connections/ai_gateway", { method: "PUT", body: { gatewayId: "gw", modelId: "fake-model" } });
  const makeBot = async (name: string) => {
    const botId = ((await (await call("/api/bots", { body: { name } })).json()) as { bot: { id: string } }).bot.id;
    await call(`/api/bots/${botId}`, { method: "PATCH", body: { modelConnectionId: "ai_gateway", modelId: "fake-model" } });
    return botId;
  };
  const botId = await makeBot("Sunny");
  const session = (await (await call(`/api/bots/${botId}/sessions`, { body: { title: "Artifacts" } })).json()) as {
    session: { id: string };
  };
  const signOut = () => (cookie = "");
  return { call, makeBot, botId, sessionId: session.session.id, signOut, testEnv };
}

async function reply(s: Awaited<ReturnType<typeof setup>>, text: string) {
  const stub = env.BOT.get(env.BOT.idFromName(s.botId));
  await runInDurableObject(stub, async (bot: BotDO) => {
    await bot.configureTestModel({ turns: [{ kind: "text", text }] });
  });
  const sent = await s.call(`/api/bots/${s.botId}/sessions/${s.sessionId}/messages`, { body: { text: "Go" } });
  expect(sent.status).toBe(202);
  for (let attempt = 0; attempt < 400; attempt += 1) {
    const history = (await (
      await s.call(`/api/bots/${s.botId}/sessions/${s.sessionId}/messages`)
    ).json()) as ApiHistory;
    const last = history.messages.at(-1);
    if (last?.role === "assistant") return { message: last, history, stub };
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  throw new Error("no reply");
}

describe("artifact storage and route", () => {
  it("stores content apart from the message and serves it only to a signed-in frame", async () => {
    const s = await setup();
    const { message, history, stub } = await reply(
      s,
      "Here.\n```artifact Counter height=300\n<script>/*PAYLOAD*/</script>\n```\n```mermaid\nflowchart TD\n  A-->B\n```",
    );
    expect(message.blocks).toMatchObject([
      { type: "text", markdown: "Here." },
      { type: "artifact", kind: "html", title: "Counter", height: 300 },
      { type: "artifact", kind: "mermaid", title: "Diagram" },
    ]);
    expect(message.text).toBe("Here.\n\n[Interactive: Counter]\n\n[Diagram: Diagram]");
    expect(JSON.stringify(history)).not.toContain("PAYLOAD");
    const events = await runInDurableObject(stub, async (_bot: BotDO, state) =>
      JSON.stringify(state.storage.sql.exec("SELECT data_json FROM bot_events").toArray()),
    );
    expect(events).not.toContain("PAYLOAD");

    const [html, diagram] = message.blocks!.flatMap((block) => (block.type === "artifact" ? [block.artifactId] : []));
    const base = `/api/bots/${s.botId}/artifacts`;
    const frame = await s.call(`${base}/${html}?scheme=dark`, { headers: { "sec-fetch-dest": "iframe" } });
    expect(frame.status).toBe(200);
    const body = await frame.text();
    expect(body).toContain("<script>/*PAYLOAD*/</script>");
    expect(body).toContain('data-scheme="dark"');
    expect(frame.headers.get("content-type")).toBe("text/html; charset=utf-8");
    expect(frame.headers.get("cache-control")).toBe("private, no-store");
    expect(frame.headers.get("x-content-type-options")).toBe("nosniff");
    expect(frame.headers.get("referrer-policy")).toBe("no-referrer");
    expect(frame.headers.get("x-frame-options")).toBe("SAMEORIGIN");
    expect(frame.headers.get("permissions-policy")).toContain("publickey-credentials-get=()");
    expect(frame.headers.get("set-cookie")).toBeNull();
    const csp = frame.headers.get("content-security-policy")!;
    expect(csp).toMatch(/^sandbox allow-scripts;/);
    expect(csp).not.toMatch(/allow-(same-origin|top-navigation|forms|popups|modals|downloads)/);

    // A tab of its own would skip the Run button and the app's frame-src.
    const page = await s.call(`${base}/${html}`, { headers: { "sec-fetch-dest": "document" } });
    expect(page.status).toBe(403);
    expect(page.headers.get("x-frame-options")).toBe("DENY");

    const source = await s.call(`${base}/${html}/source`);
    expect(await source.text()).toBe("<script>/*PAYLOAD*/</script>");
    expect(source.headers.get("content-type")).toBe("text/plain; charset=utf-8");
    expect(source.headers.get("x-frame-options")).toBe("DENY");

    const drawn = await s.call(`${base}/${diagram}`);
    const drawnBody = await drawn.text();
    expect(drawnBody).toContain('src="/vendor/mermaid.min.js"');
    expect(drawnBody.length).toBeLessThan(10_000);

    const otherBot = await s.makeBot("Other");
    for (const path of [
      `${base}/artifact_missing`,
      `/api/bots/${otherBot}/artifacts/${html}`,
      `/api/bots/${otherBot}/artifacts/${html}/source`,
      `/api/bots/bot_missing/artifacts/${html}`,
    ]) {
      const missing = await s.call(path);
      expect(missing.status, path).toBe(404);
      expect(missing.headers.get("x-frame-options")).toBe("DENY");
    }

    s.signOut();
    for (const path of [`${base}/${html}`, `${base}/${html}/source`]) {
      const refused = await s.call(path);
      expect(refused.status).toBe(401);
      expect(await refused.text()).not.toContain("PAYLOAD");
    }
  });

  it("deletes artifacts with their chat", async () => {
    const s = await setup();
    const { message } = await reply(s, "```artifact\n<p>x</p>\n```");
    const block = message.blocks![0]!;
    const path = `/api/bots/${s.botId}/artifacts/${block.type === "artifact" ? block.artifactId : ""}`;
    expect((await s.call(path)).status).toBe(200);
    await runInDurableObject(env.BOT.get(env.BOT.idFromName(s.botId)), (bot: BotDO) =>
      bot.deleteSession(s.botId, s.sessionId),
    );
    expect((await handleApi(new Request(`https://${HOST}${path}`), s.testEnv, ctx, { deviceId: "d" })).status).toBe(404);
  });

  it("drops the oldest artifacts past the chat and bot limits", async () => {
    const stub = env.BOT.get(env.BOT.idFromName(`limits-${crypto.randomUUID()}`));
    await runInDurableObject(stub, async (bot: BotDO, state) => {
      await bot.getArtifact("b", "none");
      const sql = state.storage.sql;
      const save = (id: string, sessionId: string, content: string, createdAt: number) =>
        saveArtifacts(
          sql,
          { sessionId, messageId: `m_${id}`, createdAt, artifacts: [{ id, kind: "html", title: id, content }] },
          { maxPerSession: 2, maxBytesPerBot: 10 },
        );
      save("a1", "a", "1", 1);
      save("a2", "a", "1", 2);
      save("a3", "a", "1", 3);
      expect(["a1", "a2", "a3"].map((id) => readArtifact(sql, id) !== null)).toEqual([false, true, true]);
      // Same timestamp: insertion order decides. "é" counts as two bytes.
      save("b1", "b", "ééé", 3);
      save("b2", "b", "123", 4);
      expect(["a2", "a3", "b1", "b2"].map((id) => readArtifact(sql, id) !== null)).toEqual([false, true, true, true]);
    });
  });
});

describe("artifact headers", () => {
  it("uses the exact policies", () => {
    expect(buildArtifactCsp("html", "n")).toBe(
      "sandbox allow-scripts; default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; font-src data:; connect-src 'none'; frame-src 'none'; form-action 'none'; base-uri 'none'; frame-ancestors 'self'; webrtc 'block'; require-trusted-types-for 'script'; trusted-types default",
    );
    expect(buildArtifactCsp("mermaid", "n")).toContain("script-src 'nonce-n';");
    expect(buildArtifactCsp("mermaid", "n")).not.toContain("script-src 'unsafe-inline'");
    // The app itself stays strict.
    expect(buildCsp()).toContain("script-src 'self';");
    expect(buildCsp()).toContain("frame-src 'self';");
    expect(buildCsp()).toContain("frame-ancestors 'none'");
  });

  it("relaxes framing on the artifact frame path only", () => {
    expect(isArtifactFramePath("/api/bots/b/artifacts/a")).toBe(true);
    for (const path of ["/", "/api/bots/b/artifacts/a/source", "/api/bots/b/images/a", "/x/api/bots/b/artifacts/a", "/api/bots/b/artifacts/"]) {
      expect(isArtifactFramePath(path), path).toBe(false);
    }
    expect(withSecurityHeaders(new Response("x")).headers.get("x-frame-options")).toBe("DENY");
  });

  it("escapes what it puts around the content and neutralises blocked tags", async () => {
    const html = await artifactFrameResponse(
      { kind: "mermaid", title: '</title><script>x</script>"', content: "A</script><script>evil()</script>" },
      "light",
    ).text();
    expect(html).not.toContain("<script>x</script>");
    expect(html).not.toContain("<script>evil()");
    expect(stripBlockedTags('<iframe srcdoc="x"><IFRAME/x><link rel=preconnect><object></object><p>link</p>')).toBe(
      '<blocked-iframe srcdoc="x"><blocked-IFRAME/x><blocked-link rel=preconnect><blocked-object></object><p>link</p>',
    );
    expect(stripBlockedTags("<linker-x><framework></framework>")).toBe("<linker-x><framework></framework>");
  });
});
