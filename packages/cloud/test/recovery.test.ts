import { describe, expect, it } from "vitest";
import { env } from "cloudflare:workers";
import { evictDurableObject, runInDurableObject } from "cloudflare:test";
import type { ApiRun } from "@tinybots/protocol";
import type { BotDO } from "../src/bot-do";
import { decryptSecret } from "../src/models/crypto";
import { encryptChatGptSecret, setModelFetchForTests } from "../src/models/connections";
import { hubStub } from "./helpers";

const MASTER = ["test", "connector", "master", "key"].join("-");
const OLD_ACCESS = ["old", "access"].join("-");
const OLD_REFRESH = ["old", "refresh"].join("-");
const NEW_ACCESS = ["new", "access"].join("-");
const NEW_REFRESH = ["new", "refresh"].join("-");

interface BotRpc {
  getDebugState(botId: string): Promise<{ activeRun: ApiRun | null }>;
}

describe("restart recovery", () => {
  it("persists a rotated ChatGPT refresh token when rebuilding an active run", async () => {
    const hub = hubStub("hub");
    const ciphertext = await encryptChatGptSecret(
      {
        accessToken: OLD_ACCESS,
        refreshToken: OLD_REFRESH,
        expiresAt: Date.now() - 60_000,
        accountId: "acct_test",
      },
      MASTER,
    );
    await hub.upsertModelConnection({
      id: "chatgpt_legacy",
      kind: "chatgpt_legacy",
      label: "ChatGPT (legacy token)",
      configJson: JSON.stringify({ modelId: "gpt-5.6-luna", expiresAt: Date.now() - 60_000 }),
      encryptedSecret: ciphertext,
      status: "connected",
    });
    const botId = "bot_recovery_refresh";
    await hub.createBot({
      id: botId,
      name: "Recovery",
      modelConnectionId: "chatgpt_legacy",
      modelId: "gpt-5.6-luna",
    });
    const stub = env.BOT.get(env.BOT.idFromName(botId)) as unknown as BotRpc;
    await runInDurableObject(stub as never, async (bot: unknown, state: DurableObjectState) => {
      const instance = bot as BotDO;
      void instance;
      state.storage.sql.exec(
        `INSERT INTO bot_runs
           (id, bot_id, session_id, session_title, operation_id, status, paused,
            started_at, updated_at, usage_before_json, connection_id, connection_kind,
            model_id, timezone)
         VALUES (?, ?, ?, ?, ?, 'running', 0, ?, ?, '{}', ?, ?, ?, 'UTC')`,
        "run_recovery",
        botId,
        "sess_missing",
        "Chat",
        "op_recovery",
        Date.now() - 1000,
        Date.now() - 1000,
        "chatgpt_legacy",
        "chatgpt_legacy",
        "gpt-5.6-luna",
      );
    });

    let tokenRequests = 0;
    setModelFetchForTests((async (input: RequestInfo | URL) => {
      const url = new URL(input instanceof Request ? input.url : String(input));
      if (url.hostname === "auth.openai.com") {
        tokenRequests += 1;
        return Response.json({
          access_token: NEW_ACCESS,
          refresh_token: NEW_REFRESH,
          expires_in: 3600,
        });
      }
      throw new Error(`unexpected fetch to ${url.href}`);
    }) as typeof fetch);

    try {
      await evictDurableObject(stub as never);
      await runInDurableObject(stub as never, async (bot) => {
        await (bot as BotDO).getDebugState(botId);
      });
      expect(tokenRequests).toBe(1);
      const stored = await hub.getModelConnectionSecret("chatgpt_legacy");
      expect(stored).toBeTruthy();
      const secret = JSON.parse(
        await decryptSecret(stored!, MASTER),
      ) as { accessToken: string; refreshToken: string };
      expect(secret.accessToken).toBe(NEW_ACCESS);
      expect(secret.refreshToken).toBe(NEW_REFRESH);
      const connection = await hub.getModelConnection("chatgpt_legacy");
      expect(connection?.status).toBe("connected");
    } finally {
      setModelFetchForTests(undefined);
    }
  });
});
