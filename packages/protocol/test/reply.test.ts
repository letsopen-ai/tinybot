import { describe, expect, it } from "vitest";
import {
  MCP_SETUP_PROVIDERS,
  REPLY_ACTION,
  connectorMatchesMcpProvider,
  mcpSetupProviderSchema,
  parseReplyText,
  validateReplyPayload,
} from "../src/index";

function setupSpec(overrides: {
  provider?: unknown;
  extraProps?: Record<string, unknown>;
  on?: unknown;
  state?: unknown;
  extraElement?: Record<string, unknown>;
} = {}) {
  const props: Record<string, unknown> = {
    ...(overrides.provider !== undefined ? { provider: overrides.provider } : { provider: "github" }),
    ...(overrides.extraProps ?? {}),
  };
  const setup: Record<string, unknown> = {
    type: "ConnectorSecret",
    props,
    children: [],
  };
  if (overrides.on !== undefined) setup.on = overrides.on;
  if (overrides.extraElement) Object.assign(setup, overrides.extraElement);
  const payload: Record<string, unknown> = {
    root: "card",
    elements: {
      card: { type: "Card", props: { title: "GitHub" }, children: ["setup"] },
      setup,
    },
  };
  if (overrides.state !== undefined) payload.state = overrides.state;
  return payload;
}

describe("typed MCP setup provider catalog", () => {
  it("exposes only the allowlisted GitHub destination with compile-time guidance", () => {
    expect(Object.keys(MCP_SETUP_PROVIDERS)).toEqual(["github"]);
    const github = MCP_SETUP_PROVIDERS.github;
    expect(github).toMatchObject({
      id: "github",
      name: "GitHub",
      url: "https://api.githubcopilot.com/mcp/",
      host: "api.githubcopilot.com",
      authKind: "token",
      authLabel: "Access token · Bearer",
      tokenLabel: "GitHub access token",
      tokenPlaceholder: "ghp_... or github_pat_...",
    });
    expect(github.steps.length).toBeGreaterThanOrEqual(2);
    expect(github.steps.length).toBeLessThanOrEqual(3);
    expect(github.scopeNote).toMatch(/least privilege/i);
    expect(mcpSetupProviderSchema.safeParse("github").success).toBe(true);
    expect(mcpSetupProviderSchema.safeParse("gitlab").success).toBe(false);
    expect(mcpSetupProviderSchema.safeParse({ provider: "github" }).success).toBe(false);
  });

  it("matches existing connectors only by the trusted provider host", () => {
    expect(connectorMatchesMcpProvider("https://api.githubcopilot.com/mcp/", "github")).toBe(true);
    expect(connectorMatchesMcpProvider("https://api.githubcopilot.com/mcp", "github")).toBe(true);
    expect(connectorMatchesMcpProvider("https://evil.example/mcp", "github")).toBe(false);
    expect(connectorMatchesMcpProvider("http://api.githubcopilot.com/mcp/", "github")).toBe(false);
    expect(connectorMatchesMcpProvider("not a url", "github")).toBe(false);
  });
});

describe("ConnectorSecret reply schema", () => {
  it("accepts the allowlisted GitHub setup card from a parsed model reply", () => {
    const reply = [
      "I can help you connect GitHub.",
      "```spec",
      '{"op":"add","path":"/root","value":"card"}',
      '{"op":"add","path":"/elements/card","value":{"type":"Card","props":{"title":"GitHub"},"children":["setup"]}}',
      '{"op":"add","path":"/elements/setup","value":{"type":"ConnectorSecret","props":{"provider":"github"},"children":[]}}',
      "```",
    ].join("\n");
    const parsed = parseReplyText(reply);
    expect(parsed.valid).toBe(true);
    expect(parsed.spec).toBeDefined();
    const validated = validateReplyPayload(parsed.spec);
    expect(validated.ok).toBe(true);
    if (validated.ok) {
      expect(validated.spec.elements.setup?.type).toBe("ConnectorSecret");
      expect(validated.spec.elements.setup?.props).toEqual({ provider: "github" });
      expect(validated.allowedMessages.size).toBe(0);
    }
  });

  it.each([
    ["unknown provider", setupSpec({ provider: "gitlab" })],
    ["non-string provider", setupSpec({ provider: 1 })],
    ["missing provider", { root: "a", elements: { a: { type: "ConnectorSecret", props: {}, children: [] } } }],
    ["url prop", setupSpec({ extraProps: { url: "https://evil.example/mcp" } })],
    ["connectorId prop", setupSpec({ extraProps: { connectorId: "conn_1" } })],
    ["field name prop", setupSpec({ extraProps: { tokenLabel: "Paste password" } })],
    ["header prop", setupSpec({ extraProps: { headerName: "Authorization" } })],
    ["extra key prop", setupSpec({ extraProps: { extra: true } })],
    [
      "action binding",
      setupSpec({
        on: { press: { action: REPLY_ACTION, params: { message: "Send token" } } },
      }),
    ],
    ["state on element", setupSpec({ extraElement: { state: { token: "" } } })],
    ["state on spec", setupSpec({ state: { token: "" } })],
    [
      "watch action",
      setupSpec({ on: { press: { action: "watch", params: {} } } }),
    ],
  ])("rejects %s", (_label, payload) => {
    expect(validateReplyPayload(payload).ok).toBe(false);
  });
});
