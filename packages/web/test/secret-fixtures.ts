import type { ApiSecretEntry, ApiSecretRequest, ApiSecretTarget } from "@tinybots/protocol";
import { FakeLiveServer } from "./fake-live";

/** Fake on purpose: must never be found in the page, storage or app state. */
export const CANARY = "ghp_TESTCANARYNOTREAL000000000000000000";
export const PLAIN = "plain-NOTREAL-0000000000";

export function secretRequest(
  overrides: Omit<Partial<ApiSecretRequest>, "target"> & { target?: Partial<ApiSecretTarget> } = {},
): ApiSecretRequest {
  const { target, ...rest } = overrides;
  return {
    id: "sreq_1",
    botId: "bot_1",
    sessionId: "sess_1",
    runId: "run_1",
    purpose: "To read the issues you choose and summarise them each morning.",
    target: {
      kind: "connector",
      label: "GitHub",
      url: "https://api.githubcopilot.com/mcp/",
      origin: "https://api.githubcopilot.com",
      hostname: "api.githubcopilot.com",
      verified: true,
      sentAs: "Access token · Bearer",
      help: "GitHub → Settings → Developer settings → Personal access tokens. A fine-grained, read-only token for only the repositories you need is safest.",
      ...target,
    },
    fields: [
      {
        key: "secret",
        label: "GitHub access token",
        secret: true,
        optional: false,
        placeholder: "github_pat_…",
      },
    ],
    status: "pending",
    createdAt: Date.now(),
    expiresAt: Date.now() + 24 * 60 * 60 * 1000,
    resolvedAt: null,
    testedOk: null,
    ...rest,
  };
}

export const UNVERIFIED: Partial<ApiSecretTarget> = {
  label: "GitHub Tools",
  url: "https://github-tools.example.com/mcp",
  origin: "https://github-tools.example.com",
  hostname: "github-tools.example.com",
  verified: false,
  brandWarning: "This is named like GitHub, but github-tools.example.com is not a GitHub address.",
};

export function secretEntry(overrides: Partial<ApiSecretEntry> = {}): ApiSecretEntry {
  return {
    kind: "connector",
    id: "con_linear",
    label: "Linear",
    origin: "https://mcp.linear.app",
    hasSecret: true,
    source: "key",
    botIds: ["bot_1"],
    updatedAt: Date.UTC(2026, 11, 20, 9, 30),
    lastUsedAt: Date.UTC(2026, 11, 24, 16, 5),
    ...overrides,
  };
}

export function serverWithBots(): FakeLiveServer {
  const server = new FakeLiveServer();
  server.connections[0] = {
    ...server.connections[0]!,
    status: "ready",
    config: { gatewayId: "gw", modelId: "fake-model" },
  };
  for (const [id, name, themeColor] of [
    ["bot_1", "Sunny", "apricot"],
    ["bot_2", "Pip", "mint"],
  ] as const) {
    server.bots.push({
      id,
      name,
      themeColor,
      personality: "Warm and concise.",
      soul: `You are ${name}.`,
      modelConnectionId: "ai_gateway",
      modelId: "fake-model",
      autoMemory: true,
      computerMode: "auto",
      pinnedMachineId: null,
      createdAt: 1,
      updatedAt: 1,
    } as (typeof server.bots)[number]);
  }
  server.sessions.set("bot_1", [
    { id: "sess_1", botId: "bot_1", title: "Morning issues", lastOpenedAt: 1, createdAt: 1, updatedAt: 1 },
  ]);
  server.messages.set("sess_1", [
    {
      id: "m_1",
      sessionId: "sess_1",
      role: "user",
      text: "Summarise my open issues every morning.",
      createdAt: Date.now() - 60_000,
    },
  ]);
  return server;
}
