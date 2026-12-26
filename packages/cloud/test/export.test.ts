import { describe, expect, it } from "vitest";
import { env, createExecutionContext, runInDurableObject } from "cloudflare:test";
import { handleApi } from "../src/api/index";
import type { BotDO } from "../src/bot-do";
import { saveArtifacts } from "../src/bot/stored-artifacts";
import worker from "../src/index";
import type { Env } from "../src/env";
import { safeFileName } from "../src/export/index";
import { hubStub, addActiveMachine, realAccessProof } from "./helpers";

async function api(path: string): Promise<Response> {
  const request = new Request(`https://tinybot.test${path}`, {
    headers: { "content-type": "application/json" },
  });
  return handleApi(request, env, createExecutionContext(), { deviceId: "dev_export" });
}

function unzipStore(bytes: Uint8Array): Map<string, string> {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let eocd = -1;
  for (let i = bytes.length - 22; i >= Math.max(0, bytes.length - 65_557); i -= 1) {
    if (view.getUint32(i, true) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw new Error("zip end record not found");
  const count = view.getUint16(eocd + 10, true);
  const cdOffset = view.getUint32(eocd + 16, true);
  const decoder = new TextDecoder();
  const out = new Map<string, string>();
  let p = cdOffset;
  for (let index = 0; index < count; index += 1) {
    if (view.getUint32(p, true) !== 0x02014b50) throw new Error("bad central header");
    const method = view.getUint16(p + 10, true);
    const compSize = view.getUint32(p + 20, true);
    const nameLen = view.getUint16(p + 28, true);
    const extraLen = view.getUint16(p + 30, true);
    const commentLen = view.getUint16(p + 32, true);
    const localOffset = view.getUint32(p + 42, true);
    const name = decoder.decode(bytes.subarray(p + 46, p + 46 + nameLen));
    const localNameLen = view.getUint16(localOffset + 26, true);
    const localExtraLen = view.getUint16(localOffset + 28, true);
    const dataStart = localOffset + 30 + localNameLen + localExtraLen;
    if (method !== 0) throw new Error(`unsupported zip method ${method} for ${name}`);
    const data = bytes.subarray(dataStart, dataStart + compSize);
    out.set(name, decoder.decode(data));
    p += 46 + nameLen + extraLen + commentLen;
  }
  return out;
}

describe("owner data export", () => {
  it("escapes file names and omits path traversal", () => {
    expect(safeFileName("../../etc/passwd")).not.toContain("..");
    expect(safeFileName("../../etc/passwd")).not.toContain("/");
    expect(safeFileName("..\\..\\windows\\system32")).not.toContain("\\");
    expect(safeFileName("...")).toBe("untitled");
    expect(safeFileName("  Tokyo / April: 2026  ")).toBe("Tokyo - April- 2026");
  });

  it("contains every kind of data and no secrets", async () => {
    const hub = hubStub("hub");
    const botId = "bot_export";
    await hub.upsertModelConnection({
      id: "custom_openai",
      kind: "custom_openai",
      label: "Custom OpenAI-compatible API",
      configJson: JSON.stringify({
        baseUrl: "https://llm.example.test/v1",
        modelId: "model-x",
      }),
      encryptedSecret: "known-connection-encrypted-secret",
      status: "key_stored",
    });
    await hub.createDevice({
      id: "dev_export",
      label: "Device Secret Label",
      tokenHash: "known-device-token-hash",
    });
    const tokenConnectorInput = {
      name: "Token connector",
      url: "https://mcp-token.example.test/mcp",
      authKind: "token",
      token: "known-connector-token-value",
    };
    await hub.createConnector(
      tokenConnectorInput,
      await realAccessProof(hub, { kind: "connector-create", ...tokenConnectorInput }),
    );
    const headerConnectorInput = {
      name: "Header connector",
      url: "https://mcp-header.example.test/mcp",
      authKind: "header",
      headerName: "X-Connector-Secret-Header",
      headerValue: "known-connector-header-value",
    };
    await hub.createConnector(
      headerConnectorInput,
      await realAccessProof(hub, { kind: "connector-create", ...headerConnectorInput }),
    );
    const machine = await addActiveMachine(hub, {
      id: "m_export",
      name: "export-mac",
      bots: null,
    });
    await hub.createBot({
      id: botId,
      name: "../../Evil / Bot",
      themeColor: "honey",
      modelConnectionId: "custom_openai",
      modelId: "model-x",
      autoMemory: false,
    });
    await hub.updateBot(botId, { pinnedMachineId: machine.id });
    await hub.addMachineNote(machine.id, botId, "Export machine note marker");
    await hub.createMemory({
      scope: "global",
      botId: null,
      kind: "fact",
      text: "Export global memory marker",
    });
    await hub.createMemory({
      scope: "bot",
      botId,
      kind: "preference",
      text: "Export bot memory marker",
    });
    await hub.createRoutine({
      botId,
      name: "Export routine marker",
      prompt: "Export routine prompt marker",
      schedule: { kind: "monthly", day: 15, time: "09:30" },
      timezone: "Europe/Berlin",
    });
    const session = await hub.createSession({
      id: "sess_export",
      botId,
      title: "../../Trip: Tokyo / April",
    });
    const rawBot = env.BOT.get(env.BOT.idFromName(botId));
    await runInDurableObject(rawBot as never, async (bot: BotDO, state) => {
      void bot;
      state.storage.sql.exec(
        `INSERT INTO bot_messages
           (id, session_id, role, text, rich_json, outcome_json, run_id, created_at)
         VALUES ('msg_export_1', ?, 'user', 'Export user marker', NULL, NULL, 'run_x', 1000)`,
        session.id,
      );
      state.storage.sql.exec(
        `INSERT INTO bot_messages
           (id, session_id, role, text, rich_json, outcome_json, run_id, created_at)
         VALUES ('msg_export_2', ?, 'assistant', 'Export assistant marker', NULL, NULL, 'run_x', 2000)`,
        session.id,
      );
      const page = { id: "artifact_1", kind: "html" as const, title: "../My/page", content: "<p>Export artifact marker</p>" };
      saveArtifacts(state.storage.sql, {
        sessionId: session.id,
        messageId: "msg_export_2",
        createdAt: 2000,
        artifacts: [page],
      });
      state.storage.sql.exec(
        "UPDATE bot_messages SET blocks_json = ? WHERE id = 'msg_export_2'",
        JSON.stringify([
          { id: "b1", type: "artifact", artifactId: page.id, title: page.title, kind: page.kind },
          { id: "b2", type: "artifact", artifactId: "artifact_gone", title: "Gone", kind: "html" },
        ]),
      );
    });

    const response = await api("/api/export");
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toBe("application/zip");
    expect(response.headers.get("content-disposition")).toMatch(/filename="tinybots-export-\d{4}-\d{2}-\d{2}\.zip"/);
    const bytes = new Uint8Array(await response.arrayBuffer());
    const files = unzipStore(bytes);
    const names = [...files.keys()];

    for (const name of names) {
      expect(name).not.toContain("..");
      expect(name.startsWith("/")).toBe(false);
      expect(name).not.toContain("\\");
      for (const segment of name.split("/")) {
        expect(segment === "." || segment === "..").toBe(false);
      }
    }

    // Kept as text, so opening it does not run it outside the sandbox.
    const artifactNames = names.filter((name) => name.includes("-artifacts/"));
    expect(artifactNames).toHaveLength(1);
    expect(artifactNames[0]).toMatch(/\.html\.txt$/);
    expect(files.get(artifactNames[0]!)).toBe("<p>Export artifact marker</p>");

    expect(names).toContain("README.txt");
    expect(names).toContain("bots.json");
    expect(names).toContain("memories.json");
    expect(names).toContain("routines.json");
    expect(names).toContain("machine-notes.json");

    const chatMarkdown = names.filter((name) => name.startsWith("chats/") && name.endsWith(".md"));
    const chatJson = names.filter((name) => name.startsWith("chats/") && name.endsWith(".json"));
    expect(chatMarkdown).toHaveLength(1);
    expect(chatJson).toHaveLength(1);
    expect(chatMarkdown[0]!.split("/")).toHaveLength(3);
    expect(chatMarkdown[0]!).toContain("Evil");
    expect(chatMarkdown[0]!).toContain("Trip");
    expect(files.get(chatMarkdown[0]!)).toContain("# ../../Trip: Tokyo / April");
    expect(files.get(chatMarkdown[0]!)).toContain("Export user marker");
    expect(files.get(chatMarkdown[0]!)).toContain("Export assistant marker");
    const chatBody = JSON.parse(files.get(chatJson[0]!)!) as {
      session: { title: string; botId: string };
      messages: Array<{ role: string; text: string }>;
    };
    expect(chatBody.session).toMatchObject({ title: "../../Trip: Tokyo / April", botId });
    expect(chatBody.messages.map((message) => message.text)).toEqual([
      "Export user marker",
      "Export assistant marker",
    ]);

    const bots = JSON.parse(files.get("bots.json")!) as Array<Record<string, unknown>>;
    expect(bots).toHaveLength(1);
    expect(bots[0]).toMatchObject({
      id: botId,
      name: "../../Evil / Bot",
      themeColor: "honey",
      modelConnectionId: "custom_openai",
      modelId: "model-x",
      autoMemory: false,
      pinnedMachineId: "m_export",
    });
    const memories = JSON.parse(files.get("memories.json")!) as Array<Record<string, unknown>>;
    expect(memories.map((memory) => memory.text)).toEqual(
      expect.arrayContaining(["Export global memory marker", "Export bot memory marker"]),
    );
    const routines = JSON.parse(files.get("routines.json")!) as Array<Record<string, unknown>>;
    expect(routines).toHaveLength(1);
    expect(routines[0]).toMatchObject({
      name: "Export routine marker",
      prompt: "Export routine prompt marker",
      timeZone: "Europe/Berlin",
    });
    const notes = JSON.parse(files.get("machine-notes.json")!) as Array<Record<string, unknown>>;
    expect(notes).toHaveLength(1);
    expect(notes[0]).toMatchObject({
      machineName: "export-mac",
      authorBotName: "../../Evil / Bot",
      text: "Export machine note marker",
    });

    const allText = `${names.join("\n")}\n${[...files.values()].join("\n")}`;
    const secrets = [
      "known-connection-encrypted-secret",
      "known-connector-token-value",
      "known-connector-header-value",
      "X-Connector-Secret-Header",
      "known-device-token-hash",
      "Device Secret Label",
      "test-custom-api-key",
      "test-connector-master-key",
    ];
    for (const secret of secrets) {
      expect(allText, `export leaked ${secret}`).not.toContain(secret);
    }
    expect(files.get("bots.json")).not.toMatch(/encryptedSecret|tokenHash|apiKey|accessToken|refreshToken/i);
  });

  it("retries a failed chat page once and fails the whole export when it keeps failing", async () => {
    const hub = hubStub("hub");
    const botId = "bot_export_retry";
    await hub.createBot({ id: botId, name: "Retry Bot" });
    const session = await hub.createSession({
      id: "sess_export_retry",
      botId,
      title: "Retry chat",
    });
    const rawBot = env.BOT.get(env.BOT.idFromName(botId));
    await runInDurableObject(rawBot as never, async (_bot: BotDO, state) => {
      state.storage.sql.exec(
        `INSERT INTO bot_messages
           (id, session_id, role, text, rich_json, outcome_json, run_id, created_at)
         VALUES ('msg_retry_1', ?, 'user', 'Retry user marker', NULL, NULL, NULL, 1000)`,
        session.id,
      );
      state.storage.sql.exec(
        `INSERT INTO bot_messages
           (id, session_id, role, text, rich_json, outcome_json, run_id, created_at)
         VALUES ('msg_retry_2', ?, 'assistant', 'Retry assistant marker', NULL, NULL, NULL, 2000)`,
        session.id,
      );
    });

    // One transient failure is retried and the chat is complete.
    await runInDurableObject(rawBot as never, async (bot: BotDO) => {
      await bot.failNextMessagesPages(1);
    });
    const retried = await api("/api/export");
    expect(retried.status).toBe(200);
    const retriedFiles = unzipStore(new Uint8Array(await retried.arrayBuffer()));
    const chatFile = [...retriedFiles.keys()].find(
      (name) => name.startsWith("chats/Retry Bot/Retry chat") && name.endsWith(".json"),
    );
    expect(chatFile).toBeTruthy();
    const chat = JSON.parse(retriedFiles.get(chatFile!)!) as {
      messages: Array<{ text: string }>;
    };
    expect(chat.messages.map((message) => message.text)).toEqual([
      "Retry user marker",
      "Retry assistant marker",
    ]);

    // Two failures exhaust the single retry and fail the download.
    await runInDurableObject(rawBot as never, async (bot: BotDO) => {
      await bot.failNextMessagesPages(2);
    });
    const failed = await api("/api/export");
    expect(failed.status).toBe(200);
    await expect(failed.arrayBuffer()).rejects.toThrow();
  });

  it("returns a readable signed-out response for the direct export link", async () => {
    const response = await worker.fetch!(
      new Request("http://localhost/api/export"),
      env as unknown as Env,
      createExecutionContext(),
    );
    expect(response.status).toBe(401);
    expect(response.headers.get("content-type")).toContain("text/plain");
    expect(await response.text()).toContain("Sign in to tinybots");
  });

  it("serves usage settings and summaries through the authenticated API routes", async () => {
    const hub = hubStub("hub");
    await hub.createBot({ id: "bot_api_usage", name: "API Usage" });
    const initial = await api("/api/usage?timeZone=Asia/Shanghai");
    expect(initial.status).toBe(200);
    const initialBody = (await initial.json()) as {
      usage: { timeZone: string; todayDate: string; settings: { timeZone: string } };
    };
    expect(initialBody.usage.timeZone).toBe("Asia/Shanghai");
    const badZone = await api("/api/usage?timeZone=Not%2FAZone");
    expect(badZone.status).toBe(400);
    const badZoneBody = (await badZone.json()) as { error: { code: string; message: string } };
    expect(badZoneBody.error.message).toMatch(/valid IANA time zone/i);

    const saved = await handleApi(
      new Request("https://tinybot.test/api/usage/settings", {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          timeZone: "Asia/Shanghai",
          dailyLimit: { kind: "tokens", amount: 5000 },
          prices: { custom_openai: { inputPerMillion: 1, outputPerMillion: 2 } },
        }),
      }),
      env,
      createExecutionContext(),
      { deviceId: "dev_export" },
    );
    expect(saved.status).toBe(200);
    const savedBody = (await saved.json()) as {
      usage: { settings: { timeZone: string; dailyLimit: { kind: string; amount: number } } };
    };
    expect(savedBody.usage.settings).toMatchObject({
      timeZone: "Asia/Shanghai",
      dailyLimit: { kind: "tokens", amount: 5000 },
    });

    const bad = await handleApi(
      new Request("https://tinybot.test/api/usage/settings", {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ dailyLimit: { kind: "money", amount: 1 }, prices: {} }),
      }),
      env,
      createExecutionContext(),
      { deviceId: "dev_export" },
    );
    expect(bad.status).toBe(400);
  });
});
