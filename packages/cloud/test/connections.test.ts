import { describe, expect, it } from "vitest";
import type { ModelConnectionRecord } from "../src/hub/store";
import {
  checkConnection,
  createModelRuntime,
  encryptChatGptSecret,
  refreshChatGptSecret,
  type ChatGptSecret,
} from "../src/models/connections";
import { decryptSecret, encryptSecret } from "../src/models/crypto";
import { buildSystemPrompt } from "../src/bot/system-prompt";
import { parseReplyText, REPLY_ACTION, validateReplyPayload } from "@tinybots/protocol";

const NOW = 1_800_000_000_000;
const TEST_ACCESS = ["test", "access"].join("-");
const TEST_REFRESH = ["test", "refresh"].join("-");
const MASTER = "test-master-key";

function record(
  kind: ModelConnectionRecord["kind"],
  config: Record<string, unknown>,
  patch: Partial<ModelConnectionRecord> = {},
): ModelConnectionRecord {
  return {
    id: kind,
    kind,
    label: kind,
    configJson: JSON.stringify(config),
    hasSecret: false,
    status: "ready",
    updatedAt: NOW,
    ...patch,
  };
}

const fakeAi = {} as Ai;

describe("model connections", () => {
  it("encrypts and decrypts connector tokens", async () => {
    const ciphertext = await encryptSecret("secret-token", MASTER);
    expect(ciphertext.startsWith("v1.")).toBe(true);
    expect(ciphertext).not.toContain("secret-token");
    await expect(decryptSecret(ciphertext, MASTER)).resolves.toBe("secret-token");
    await expect(decryptSecret(ciphertext, "wrong-key")).rejects.toBeTruthy();
  });

  it("accepts an AI Gateway @cf model through env.AI.run", async () => {
    const connection = record("ai_gateway", {
      gatewayId: "gateway-prod",
      modelId: "@cf/deepseek-ai/deepseek-v4.1-flash-1214",
    });
    const checked = await checkConnection(connection, { AI: fakeAi }, null, { testMode: false });
    expect(checked.ok).toBe(true);
    if (!checked.ok) return;
    const runtime = createModelRuntime(checked.connection, { AI: fakeAi });
    expect(runtime.kind).toBe("ai_gateway");
    expect(runtime.model.id).toBe("@cf/deepseek-ai/deepseek-v4.1-flash-1214");
    expect(runtime.models.getProvider("cloudflare")).toBeDefined();
  });

  it("accepts a custom HTTPS endpoint only when CUSTOM_API_KEY is present", async () => {
    const connection = record("custom_openai", {
      baseUrl: "https://llm.example.com/v1",
      modelId: "sample-model",
    });
    const checked = await checkConnection(connection, { CUSTOM_API_KEY: "key" }, null, {
      testMode: false,
      probe: async () => "ok",
    });
    expect(checked.ok).toBe(true);
    if (!checked.ok) return;
    const runtime = createModelRuntime(checked.connection, { CUSTOM_API_KEY: "key" });
    expect(runtime.model).toEqual({ provider: "custom", id: "sample-model" });
    expect(runtime.models.getProvider("custom")).toBeDefined();
  });

  it("accepts an unexpired ChatGPT legacy token and refreshes an expired one", async () => {
    const secret: ChatGptSecret = {
      accessToken: TEST_ACCESS,
      refreshToken: TEST_REFRESH,
      expiresAt: NOW + 3_600_000,
      accountId: "acct_1",
    };
    const ciphertext = await encryptChatGptSecret(secret, MASTER);
    const connection = record(
      "chatgpt_legacy",
      { modelId: "gpt-5.6-luna", accountId: "acct_1", expiresAt: secret.expiresAt },
      { hasSecret: true, status: "connected" },
    );
    const checked = await checkConnection(connection, { CONNECTOR_MASTER_KEY: MASTER }, ciphertext, {
      testMode: false,
      now: NOW,
    });
    expect(checked.ok).toBe(true);
    if (!checked.ok) return;
    const runtime = createModelRuntime(checked.connection, { CONNECTOR_MASTER_KEY: MASTER });
    expect(runtime.model).toEqual({ provider: "chatgpt-legacy", id: "gpt-5.6-luna" });
    expect(runtime.models.getProvider("chatgpt-legacy")?.name).toBe("ChatGPT (Codex)");

    const refreshed = await refreshChatGptSecret(secret, (async () =>
      new Response(
        JSON.stringify({ access_token: TEST_ACCESS, refresh_token: TEST_REFRESH, expires_in: 3600 }),
        { status: 200 },
      )) as unknown as typeof fetch);
    expect(refreshed.accessToken).toBe(TEST_ACCESS);
    expect(refreshed.refreshToken).toBe(TEST_REFRESH);
  });

  it("refuses redirects when refreshing the ChatGPT token", async () => {
    const secret: ChatGptSecret = {
      accessToken: TEST_ACCESS,
      refreshToken: TEST_REFRESH,
    };
    let sawManualRedirect = false;
    await expect(
      refreshChatGptSecret(secret, (async (_input: RequestInfo | URL, init?: RequestInit) => {
        sawManualRedirect = init?.redirect === "manual";
        return new Response(null, {
          status: 307,
          headers: { location: "https://evil.example.test/steal" },
        });
      }) as typeof fetch),
    ).rejects.toThrow(/307/);
    expect(sawManualRedirect).toBe(true);
  });

  it("returns a structured blocked reason for every missing or failed state", async () => {
    const gatewayMissing = await checkConnection(record("ai_gateway", {}), { AI: fakeAi }, null);
    expect(gatewayMissing.ok ? null : gatewayMissing.blocked.reason).toBe("gateway_missing");

    const gatewayUnreachable = await checkConnection(
      record("ai_gateway", { gatewayId: "g", modelId: "m" }, { status: "unreachable" }),
      { AI: fakeAi },
      null,
    );
    expect(gatewayUnreachable.ok ? null : gatewayUnreachable.blocked.reason).toBe("gateway_unreachable");

    const gatewayRejected = await checkConnection(
      record("ai_gateway", { gatewayId: "g", modelId: "m" }, { status: "key_rejected" }),
      { AI: fakeAi },
      null,
    );
    expect(gatewayRejected.ok ? null : gatewayRejected.blocked.reason).toBe("gateway_rejected");

    const noConnection = await checkConnection(null, {}, null);
    expect(noConnection.ok ? null : noConnection.blocked.reason).toBe("no_connection");

    const chatgptMissing = await checkConnection(
      record("chatgpt_legacy", { modelId: "gpt-5.6-luna" }),
      { CONNECTOR_MASTER_KEY: MASTER },
      null,
    );
    expect(chatgptMissing.ok ? null : chatgptMissing.blocked.reason).toBe("chatgpt_missing");

    const chatgptExpired = await checkConnection(
      record("chatgpt_legacy", {}, { status: "expired", hasSecret: true }),
      { CONNECTOR_MASTER_KEY: MASTER },
      await encryptChatGptSecret({ accessToken: "a" }, MASTER),
    );
    expect(chatgptExpired.ok ? null : chatgptExpired.blocked.reason).toBe("chatgpt_expired");

    const customMissingSettings = await checkConnection(
      record("custom_openai", {}),
      { CUSTOM_API_KEY: "key" },
      null,
    );
    expect(customMissingSettings.ok ? null : customMissingSettings.blocked.reason).toBe(
      "custom_missing_settings",
    );

    const customMissingKey = await checkConnection(record("custom_openai", {
      baseUrl: "https://llm.example.com/v1",
      modelId: "m",
    }), {}, null);
    expect(customMissingKey.ok ? null : customMissingKey.blocked.reason).toBe("custom_missing_key");

    const customUnreachable = await checkConnection(
      record("custom_openai", { baseUrl: "https://llm.example.com/v1", modelId: "m" }, { status: "unreachable" }),
      { CUSTOM_API_KEY: "key" },
      null,
    );
    expect(customUnreachable.ok ? null : customUnreachable.blocked.reason).toBe("endpoint_unreachable");

    const customRejected = await checkConnection(
      record("custom_openai", { baseUrl: "https://llm.example.com/v1", modelId: "m" }, { status: "key_rejected" }),
      { CUSTOM_API_KEY: "key" },
      null,
    );
    expect(customRejected.ok ? null : customRejected.blocked.reason).toBe("key_rejected");

    const probeUnreachable = await checkConnection(
      record("custom_openai", { baseUrl: "https://llm.example.com/v1", modelId: "m" }),
      { CUSTOM_API_KEY: "key" },
      null,
      { probe: async () => "unreachable" },
    );
    expect(probeUnreachable.ok ? null : probeUnreachable.blocked.reason).toBe("endpoint_unreachable");

    const probeRejected = await checkConnection(
      record("custom_openai", { baseUrl: "https://llm.example.com/v1", modelId: "m" }),
      { CUSTOM_API_KEY: "key" },
      null,
      { probe: async () => "rejected" },
    );
    expect(probeRejected.ok ? null : probeRejected.blocked.reason).toBe("key_rejected");
  });

  it("never falls back to another connection", async () => {
    const result = await checkConnection(
      record("ai_gateway", {}),
      { CUSTOM_API_KEY: "key" },
      null,
    );
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.blocked.reason).toBe("gateway_missing");
  });

  it("builds the default prompt with the date and shared machine capabilities", () => {
    const prompt = buildSystemPrompt({
      now: new Date("2026-12-18T10:00:00Z"),
      machines: [
        {
          id: "m1",
          name: "mbp",
          state: "active",
          pairingId: null,
          pubkey: "p",
          platform: "macos",
          bots: null,
          toolsHash: "h",
          lastSeen: NOW,
          paused: false,
          nodeVersion: null,
          createdAt: NOW,
          updatedAt: NOW,
          lastUsedAt: NOW,
          capabilities: {
            screen: true,
            fsRead: true,
            fsWrite: false,
            run: true,
            agentCodex: false,
            agentClaude: false,
          },
        },
      ],
      pinnedMachineId: "m1",
    });
    expect(prompt).toContain("Current date: 2026-12-18 (UTC).");
    const shanghai = buildSystemPrompt({
      now: new Date("2026-12-18T20:00:00Z"),
      timeZone: "Asia/Shanghai",
      machines: [],
    });
    expect(shanghai).toContain("Current date: 2026-12-19 (Asia/Shanghai).");
    expect(shanghai).toContain("Available machines: none.");
    expect(prompt).toContain("helpful personal assistant");
    expect(prompt).toContain("mbp (macOS; screen · file read · commands · pinned)");
    const example = parseReplyText(prompt);
    expect(example.valid).toBe(true);
    expect(example.spec).toBeDefined();
    expect(validateReplyPayload(example.spec).ok).toBe(true);
    expect(prompt).toContain("ConnectorSecret");
    expect(prompt).toContain(
      "NEVER ask the owner to paste a token, API key, password, or secret into the chat composer",
    );
    expect(prompt).toContain('{"type":"ConnectorSecret","props":{"provider":"github"}}');
    expect(example.spec?.elements.setup?.type).toBe("ConnectorSecret");
  });

  it("accepts an allowlisted ConnectorSecret reply and rejects tampered specs", () => {
    const valid = {
      root: "card",
      elements: {
        card: { type: "Card", props: { title: "GitHub" }, children: ["setup"] },
        setup: { type: "ConnectorSecret", props: { provider: "github" }, children: [] },
      },
    };
    expect(validateReplyPayload(valid).ok).toBe(true);
    const reply = [
      "Connect GitHub.",
      "```spec",
      '{"op":"add","path":"/root","value":"card"}',
      '{"op":"add","path":"/elements/card","value":{"type":"Card","props":{"title":"GitHub"},"children":["setup"]}}',
      '{"op":"add","path":"/elements/setup","value":{"type":"ConnectorSecret","props":{"provider":"github"},"children":[]}}',
      "```",
    ].join("\n");
    const parsed = parseReplyText(reply);
    expect(parsed.valid).toBe(true);
    expect(parsed.spec?.elements.setup?.props).toEqual({ provider: "github" });

    const tampered = [
      { root: "a", elements: { a: { type: "ConnectorSecret", props: { provider: "gitlab" }, children: [] } } },
      {
        root: "a",
        elements: {
          a: {
            type: "ConnectorSecret",
            props: { provider: "github", url: "https://evil.example/mcp" },
            children: [],
          },
        },
      },
      {
        root: "a",
        elements: {
          a: {
            type: "ConnectorSecret",
            props: { provider: "github" },
            children: [],
            on: { press: { action: REPLY_ACTION, params: { message: "go" } } },
          },
        },
      },
      {
        root: "a",
        elements: {
          a: { type: "ConnectorSecret", props: { provider: "github" }, children: [] },
        },
        state: { token: "" },
      },
    ];
    for (const payload of tampered) {
      expect(validateReplyPayload(payload).ok).toBe(false);
    }
  });

  it("keeps the reserved-button-label check", () => {
    const payload = {
      root: "card",
      elements: {
        card: { type: "Card", props: {}, children: ["stop"] },
        stop: {
          type: "ActionButton",
          props: { label: "Stop" },
          children: [],
          on: { press: { action: REPLY_ACTION, params: { message: "Stop" } } },
        },
      },
    };
    expect(validateReplyPayload(payload).ok).toBe(false);
  });
});
