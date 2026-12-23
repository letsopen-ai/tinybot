import { describe, expect, it } from "vitest";
import {
  MCP_SETUP_PROVIDERS,
  REPLY_ACTION,
  connectorMatchesMcpProvider,
  mcpSetupProviderSchema,
  parseReplyText,
  validateReplyPayload,
} from "../src/index";
import {
  INCOMPLETE_CHILDREN_REPLY,
  incompleteChildrenRawSpec,
} from "./fixtures/incomplete-children-reply";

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

describe("lenient reply tree repair", () => {
  it("repairs the real incomplete-children spec and places omitted elements in declaration order", () => {
    const raw = incompleteChildrenRawSpec();
    expect(validateReplyPayload(raw).ok).toBe(false);
    const validated = validateReplyPayload(raw, { repair: true });
    expect(validated.ok).toBe(true);
    if (!validated.ok) return;
    expect(validated.repaired).toBe(true);
    expect(validated.repairNotes?.length).toBe(7);
    const children = validated.spec.elements.card?.children ?? [];
    expect(children).toEqual([
      "tags",
      "summary",
      "d1",
      "h_goal",
      "goal",
      "d2",
      "h_modules",
      "modules",
      "d3",
      "h_time",
      "time",
      "time2",
      "time3",
      "time4",
      "time5",
      "d4",
      "h_matrix",
      "matrix",
      "d5",
      "h_score",
      "score",
      "score2",
      "score3",
      "score4",
      "d6",
      "h_kpi",
      "kpi",
      "d7",
      "h_view",
      "view",
    ]);
    expect(validated.spec.elements.time2?.props).toEqual({
      label: "Phase 2",
      value: "Placeholder phase two",
    });
    expect(validated.spec.elements.score4?.props).toEqual({
      label: "Score band 4",
      value: "Placeholder band four",
    });
  });

  it("parses the real sanitized reply and strips the spec fence from prose", () => {
    const parsed = parseReplyText(INCOMPLETE_CHILDREN_REPLY);
    expect(parsed.valid).toBe(true);
    expect(parsed.repaired).toBe(true);
    expect(parsed.text).toContain("Here is the card:");
    expect(parsed.text).toContain("Note: I did not list every child id");
    expect(parsed.text).not.toContain("```spec");
    expect(parsed.rawSpec).toContain('"path":"/elements/time2"');
    expect(parsed.spec?.elements.card?.children).toContain("time2");
    expect(parsed.spec?.elements.card?.children).toContain("score4");
  });

  it("drops missing child ids and duplicate children, then attaches orphans in order", () => {
    const payload = {
      root: "root",
      elements: {
        root: { type: "Card", props: { title: "Test" }, children: ["a", "missing", "a", "b"] },
        a: { type: "Text", props: { text: "A" }, children: [] },
        orphan: { type: "Text", props: { text: "Orphan" }, children: [] },
        b: { type: "Text", props: { text: "B" }, children: [] },
      },
    };
    expect(validateReplyPayload(payload).ok).toBe(false);
    const repaired = validateReplyPayload(payload, { repair: true });
    expect(repaired.ok).toBe(true);
    if (!repaired.ok) return;
    expect(repaired.spec.elements.root?.children).toEqual(["a", "orphan", "b"]);
    expect(repaired.repairNotes).toEqual(
      expect.arrayContaining([
        'removed missing child "missing" from "root"',
        'removed duplicate child "a" from "root"',
        'attached unreachable element "orphan" to root "root"',
      ]),
    );
  });

  it("still rejects unsafe specs with repair enabled", () => {
    const cases: unknown[] = [
      {
        root: "root",
        elements: {
          root: { type: "Card", props: {}, children: ["bad"] },
          bad: { type: "ApprovalCard", props: {}, children: [] },
        },
      },
      {
        root: "root",
        elements: {
          root: { type: "Card", props: {}, children: ["action"] },
          action: {
            type: "ActionButton",
            props: { label: "Go" },
            children: [],
            on: { press: { action: "watch", params: { message: "Go" } } },
          },
        },
      },
      {
        root: "root",
        elements: {
          root: { type: "Card", props: {}, children: ["a", "b"] },
          a: { type: "Stack", props: {}, children: ["leaf"] },
          b: { type: "Stack", props: {}, children: ["leaf"] },
          leaf: { type: "Text", props: { text: "shared" }, children: [] },
        },
      },
      {
        root: "root",
        elements: {
          root: { type: "Stack", props: {}, children: ["a"] },
          a: { type: "Stack", props: {}, children: ["root"] },
        },
      },
    ];
    for (const payload of cases) {
      expect(validateReplyPayload(payload, { repair: true }).ok).toBe(false);
    }
  });


  it("rejects oversized children arrays before repairing and caps repair notes", () => {
    const huge = {
      root: "root",
      elements: {
        root: {
          type: "Card",
          props: {},
          children: Array.from({ length: 10_000 }, (_, index) => `missing_${index}`),
        },
      },
    };
    const oversized = validateReplyPayload(huge, { repair: true });
    expect(oversized.ok).toBe(false);
    if (!oversized.ok) expect(oversized.reason).toContain("too many children");

    const noisy = {
      root: "root",
      elements: {
        root: {
          type: "Card",
          props: {},
          children: Array.from({ length: 80 }, () => "missing"),
        },
      },
    };
    const repaired = validateReplyPayload(noisy, { repair: true });
    expect(repaired.ok).toBe(true);
    if (repaired.ok) {
      expect(repaired.repaired).toBe(true);
      expect(repaired.repairNotes?.length).toBeGreaterThan(0);
      expect(repaired.repairNotes?.length).toBeLessThanOrEqual(32);
    }
  });

  it.each([
    ["Text", { type: "Text", props: { text: "Root text" }, children: [] }],
    ["Badge", { type: "Badge", props: { label: "Root badge" }, children: [] }],
    ["KeyValue", { type: "KeyValue", props: { label: "L", value: "V" }, children: [] }],
    ["List", { type: "List", props: { items: ["One"] }, children: [] }],
    ["Divider", { type: "Divider", props: {}, children: [] }],
    [
      "ActionButton",
      {
        type: "ActionButton",
        props: { label: "Go" },
        children: [],
        on: { press: { action: REPLY_ACTION, params: { message: "Go" } } },
      },
    ],
    ["ConnectorSecret", { type: "ConnectorSecret", props: { provider: "github" }, children: [] }],
  ])("does not attach orphan elements to a leaf %s root", (_label, rootElement) => {
    const payload = {
      root: "root",
      elements: {
        root: rootElement,
        orphan: { type: "Text", props: { text: "Orphan text" }, children: [] },
      },
    };
    expect(validateReplyPayload(payload).ok).toBe(false);
    const repaired = validateReplyPayload(payload, { repair: true });
    expect(repaired.ok).toBe(false);
    if (!repaired.ok) expect(repaired.reason).toContain("root must be a Card or Stack");
    // Leaf roots are not valid containers; the orphan must never be attached.
  });

  it("rejects children on leaf components even under a valid Card root", () => {
    for (const leaf of [
      { type: "Text", props: { text: "Leaf" }, children: ["child"] },
      { type: "Badge", props: { label: "Leaf" }, children: ["child"] },
      { type: "List", props: { items: ["One"] }, children: ["child"] },
    ]) {
      const payload = {
        root: "card",
        elements: {
          card: { type: "Card", props: {}, children: ["leaf"] },
          leaf,
          child: { type: "Text", props: { text: "Child" }, children: [] },
        },
      };
      const result = validateReplyPayload(payload, { repair: true });
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.reason).toContain("leaf component");
    }
  });

  it("still attaches orphans to a Stack root that renders children", () => {
    const payload = {
      root: "root",
      elements: {
        root: { type: "Stack", props: { gap: "sm" }, children: ["first"] },
        first: { type: "Text", props: { text: "First" }, children: [] },
        orphan: { type: "Text", props: { text: "Orphan" }, children: [] },
      },
    };
    const repaired = validateReplyPayload(payload, { repair: true });
    expect(repaired.ok).toBe(true);
    if (repaired.ok) expect(repaired.spec.elements.root?.children).toEqual(["first", "orphan"]);
  });

  it("keeps the raw spec text and error when a block cannot be rendered", () => {
    const reply = [
      "Intro prose.",
      "```spec",
      '{"op":"add","path":"/root","value":"root"}',
      '{"op":"add","path":"/elements/root","value":{"type":"Card","props":{},"children":["bad"]}}',
      '{"op":"add","path":"/elements/bad","value":{"type":"ActionButton","props":{"label":"Go"},"children":[],"on":{"press":{"action":"APPROVE"}}}}',
      "```",
      "Trailing prose.",
    ].join("\n");
    const parsed = parseReplyText(reply);
    expect(parsed.valid).toBe(false);
    expect(parsed.rawSpec).toContain('"action":"APPROVE"');
    expect(parsed.errors.length).toBeGreaterThan(0);
    expect(parsed.text).toContain("Intro prose.");
    expect(parsed.text).toContain("Trailing prose.");
  });

  it("extracts raw spec text from an unclosed final fence", () => {
    const parsed = parseReplyText('```spec\n{"op":"add","path":"/root","value":"card"}');
    expect(parsed.valid).toBe(false);
    expect(parsed.rawSpec).toBe('{"op":"add","path":"/root","value":"card"}');
  });
});
