import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";
import type { ToolDescriptor } from "@tinybots/protocol";
import {
  assembleMachineTools,
  sanitizeToolsForBroker,
  type BrokerMachine,
} from "../src/broker/model";
import {
  assembleConnectorTools,
  type ConnectorToolsForBot,
} from "../src/connectors/model";
import { compactCoreInputSchema } from "../src/tools/compact-schema";
import {
  CUA_ACT_TOOL,
  CUA_CORE_WIRE_NAMES,
  CUA_DISPATCH_TOOL_NAMES,
  CUA_HELP_TOOL,
  CUA_OBSERVE_TOOL,
  CONNECTOR_DEFER_TOOL_THRESHOLD,
  CONNECTOR_DESCRIBE_TOOL,
  CONNECTOR_DISPATCH_TOOL_NAMES,
  CONNECTOR_SEARCH_TOOL,
  buildConnectorCatalog,
  buildScreenCatalog,
  checkToolArguments,
  connectorCatalogNameBase,
  connectorMetaToolDefinitions,
  cuaMetaToolDefinitions,
  estimateToolTokens,
  formatArgumentErrors,
  formatCatalogLine,
  requiredParamNames,
  searchCatalog,
  selectCatalogExposure,
  suggestCatalogNames,
  type CatalogTool,
} from "../src/tools/catalog";

const cuaFixture = JSON.parse(
  readFileSync(
    path.resolve(import.meta.dirname, "../test/fixtures/cua-tools-59.json"),
    "utf8",
  ),
) as Array<{
  name: string;
  description?: string;
  inputSchema: Record<string, unknown>;
  annotations?: { readOnlyHint?: boolean };
}>;

const mcpFixture = JSON.parse(
  readFileSync(
    path.resolve(import.meta.dirname, "../test/fixtures/mcp-multi-server.json"),
    "utf8",
  ),
) as Array<{
  connectorId: string;
  connectorName: string;
  tools: Array<{
    name: string;
    description: string;
    inputSchema: Record<string, unknown>;
    annotations?: { readOnlyHint?: boolean };
  }>;
}>;

function cuaDescriptors(): ToolDescriptor[] {
  return sanitizeToolsForBroker(
    cuaFixture.map((tool) => ({
      def: {
        name: tool.name,
        description: tool.description ?? "",
        inputSchema: tool.inputSchema,
      },
      kind: "screen",
      readonly: tool.annotations?.readOnlyHint === true,
    })),
  );
}

function cuaMachine(): BrokerMachine {
  return {
    id: "m_mbp",
    name: "mbp",
    platform: "macos",
    online: true,
    paused: false,
    lastSeen: null,
    tools: cuaDescriptors(),
    capabilities: {
      screen: true,
      fsRead: true,
      fsWrite: false,
      run: false,
      agentCodex: false,
      agentClaude: false,
      agentAntigravity: false,
      agentOpencode: false,
      agentPi: false,
    },
  };
}

function mcpConnectors(): ConnectorToolsForBot[] {
  return mcpFixture.map((server) => ({
    connectorId: server.connectorId,
    connectorName: server.connectorName,
    tools: server.tools.map((tool) => ({
      name: tool.name,
      description: tool.description,
      inputSchema: tool.inputSchema,
      readonly: tool.annotations?.readOnlyHint === true,
      policy: "allow" as const,
    })),
  }));
}

/**
 * Uncompacted baseline: every definition as the Hub sends it before any
 * compaction (1 KB description cap + the full raw schema). This is the
 * ~30k-token 59-tool array the report measured.
 */
function stage0BaselineTokens(specs: readonly ToolDescriptor[]): number {
  return estimateToolTokens(
    specs.map((descriptor) => ({
      modelName: descriptor.def.name.startsWith("cua_")
        ? descriptor.def.name
        : `cua_${descriptor.def.name}`,
      description: descriptor.def.description ?? "",
      inputSchema: descriptor.def.inputSchema,
    })),
  );
}

function bytesOf(value: unknown): number {
  return new TextEncoder().encode(JSON.stringify(value)).length;
}

describe("unified tool catalog: eager core and deferred tail", () => {
  it("cuts the 59-tool cua array by at least 80% when the tail is deferred", () => {
    const specs = assembleMachineTools({
      machines: [cuaMachine()],
      reservedNames: new Set(),
    });
    expect(specs).toHaveLength(59);
    const catalog = buildScreenCatalog(specs);
    const exposure = selectCatalogExposure(catalog);

    // 16 curated core actions from the g-net report; screenshot is only in the
    // tinybots node fixture, not in the cua-driver list.
    expect(exposure.eager).toHaveLength(16);
    expect(exposure.deferred).toHaveLength(43);
    expect(exposure.screenDeferred).toBe(true);
    for (const tool of exposure.deferred) {
      expect(CUA_CORE_WIRE_NAMES.has(tool.wireName)).toBe(false);
    }

    const baselineTokens = stage0BaselineTokens(cuaDescriptors());
    const eagerDefinitions = [
      ...exposure.eager.map((entry) => {
        const spec = specs.find((candidate) => candidate.name === entry.modelName)!;
        return {
          modelName: entry.modelName,
          description: spec.description,
          inputSchema: compactCoreInputSchema(spec.inputSchema),
        };
      }),
      ...cuaMetaToolDefinitions().map((definition) => ({
        modelName: definition.name,
        description: definition.description,
        inputSchema: definition.inputSchema,
      })),
    ];
    const eagerTokens = estimateToolTokens(eagerDefinitions);
    const reduction = 1 - eagerTokens / baselineTokens;

    // The eager surface (core + fixed meta-tools) must be at least 80% smaller
    // than the uncompacted 59-tool array (~the report's 30k-token baseline).
    expect(baselineTokens, "baseline tokens").toBeGreaterThan(25_000);
    expect(reduction, `reduction ${reduction} (${eagerTokens}/${baselineTokens})`).toBeGreaterThanOrEqual(0.8);
    expect(eagerTokens).toBeLessThan(baselineTokens * 0.2);
    // Byte-level check too, so JSON overhead cannot hide the win.
    expect(bytesOf(eagerDefinitions)).toBeLessThan(
      bytesOf(cuaDescriptors().map((descriptor) => descriptor.def)) * 0.2,
    );
  });

  it("keeps machine targeting in one- and multi-computer schemas", () => {
    const single = assembleMachineTools({
      machines: [cuaMachine()],
      reservedNames: new Set(),
    });
    const click = single.find((spec) => spec.wireName === "click")!;
    expect(
      (click.inputSchema.properties as Record<string, unknown>).machine,
    ).toBeDefined();

    const second = {
      ...cuaMachine(),
      id: "m_win",
      name: "win",
      platform: "windows" as const,
    };
    const many = assembleMachineTools({
      machines: [cuaMachine(), second],
      reservedNames: new Set(),
    });
    const twoMachineClick = many.find((spec) => spec.wireName === "click")!;
    expect(
      (twoMachineClick.inputSchema.properties as Record<string, unknown>).machine,
    ).toBeDefined();
  });

  it("reports a stable, canonical catalog (same input, same names and hashes)", () => {
    const specs = assembleMachineTools({
      machines: [cuaMachine()],
      reservedNames: new Set(),
    });
    const first = buildScreenCatalog(specs);
    const second = buildScreenCatalog([...specs].reverse());
    expect(JSON.stringify(second)).toBe(JSON.stringify(first));
    for (const tool of first) {
      expect(tool.schemaHash).toMatch(/^[0-9a-f]{16}$/);
      expect(tool.catalogName).toBe(tool.modelName);
    }
  });

  it("gives split screen variants unique catalog ids", () => {
    const first = {
      ...cuaMachine(),
      id: "m_one",
      name: "one",
      tools: [
        {
          def: {
            name: "click",
            description: "Click on macOS.",
            inputSchema: {
              type: "object",
              properties: { x: { type: "number" } },
            },
          },
          kind: "screen" as const,
          readonly: false,
        },
      ],
    };
    const second = {
      ...cuaMachine(),
      id: "m_two",
      name: "two",
      tools: [
        {
          def: {
            name: "click",
            description: "Click on Windows.",
            inputSchema: {
              type: "object",
              properties: { x: { type: "number" } },
            },
          },
          kind: "screen" as const,
          readonly: false,
        },
      ],
    };
    const assembled = assembleMachineTools({
      machines: [first, second],
      reservedNames: new Set(),
    });
    expect(assembled.map((spec) => spec.name)).toEqual([
      "cua_click__one",
      "cua_click__two",
    ]);
    const catalog = buildScreenCatalog(assembled);
    expect(catalog.map((tool) => tool.id)).toEqual([
      "screen:cua_click__one",
      "screen:cua_click__two",
    ]);
    expect(new Set(catalog.map((tool) => tool.id)).size).toBe(2);
  });

  it("describes the eager core with high-risk docs only and the full schema on demand", () => {
    const specs = assembleMachineTools({
      machines: [cuaMachine()],
      reservedNames: new Set(),
    });
    const click = specs.find((spec) => spec.wireName === "click")!;
    const lean = compactCoreInputSchema(click.inputSchema);
    const full = click.inputSchema;
    const leanProps = lean.properties as Record<string, Record<string, unknown>>;
    const fullProps = full.properties as Record<string, Record<string, unknown>>;
    // Coordinates stay documented; unrelated optional docs are dropped.
    expect(leanProps.x?.description).toEqual(fullProps.x?.description);
    expect(bytesOf(lean)).toBeLessThan(bytesOf(full));
    // Structural semantics never change.
    expect(lean.type).toEqual(full.type);
    expect(lean.required).toEqual(full.required);
  });
});

describe("connector catalog scaling", () => {
  function connectorSpecs(policies: Array<"allow" | "ask" | "off"> = []) {
    const connectors = mcpConnectors();
    for (const connector of connectors) {
      connector.tools = connector.tools.map((tool, index) => ({
        ...tool,
        policy: policies[index % Math.max(1, policies.length)] ?? "allow",
      }));
    }
    return assembleConnectorTools({ connectors, reservedNames: new Set() });
  }

  it("auto-defers a multi-server MCP set above the threshold", () => {
    const specs = connectorSpecs();
    expect(specs).toHaveLength(30);
    const catalog = buildConnectorCatalog(specs);
    const exposure = selectCatalogExposure(catalog);
    expect(exposure.connectorsDeferred).toBe(true);
    expect(exposure.deferred).toHaveLength(30);
    expect(exposure.eager).toHaveLength(0);
    expect(catalog.length).toBeGreaterThan(CONNECTOR_DEFER_TOOL_THRESHOLD);
    // Search/describe/read/call are the fixed access path.
    expect(connectorMetaToolDefinitions().map((entry) => entry.name)).toEqual([
      "connector_search",
      "connector_describe",
      "connector_read",
      "connector_call",
    ]);
  });

  it("keeps small connector sets eager and excludes off tools", () => {
    const connectors = [
      {
        connectorId: "c_small",
        connectorName: "Small",
        tools: [
          {
            name: "echo",
            description: "Echo text.",
            inputSchema: { type: "object", properties: { text: { type: "string" } } },
            readonly: true,
            policy: "allow" as const,
          },
          {
            name: "delete",
            description: "Delete it.",
            inputSchema: { type: "object", properties: {} },
            readonly: false,
            policy: "off" as const,
          },
        ],
      },
    ];
    const specs = assembleConnectorTools({
      connectors,
      reservedNames: new Set(),
    });
    expect(specs.map((spec) => spec.wireName)).toEqual(["echo"]);
    const exposure = selectCatalogExposure(buildConnectorCatalog(specs));
    expect(exposure.connectorsDeferred).toBe(false);
    expect(exposure.eager.map((tool) => tool.wireName)).toEqual(["echo"]);
    expect(exposure.deferred).toHaveLength(0);
  });

  it("honours alwaysLoad pins when it defers", () => {
    const specs = connectorSpecs();
    const pinned = specs.find((spec) => spec.wireName === "search_issues")!;
    pinned.alwaysLoad = true;
    const exposure = selectCatalogExposure(buildConnectorCatalog(specs));
    expect(exposure.connectorsDeferred).toBe(true);
    expect(exposure.eager.map((tool) => tool.catalogName)).toEqual([pinned.catalogName]);
    expect(exposure.deferred).toHaveLength(29);
  });

  it("namespaces connector tools by server and keeps wireName and policy intact", () => {
    const specs = connectorSpecs();
    for (const spec of specs) {
      const expected = connectorCatalogNameBase(
        spec.connectorName,
        spec.wireName,
      );
      expect(spec.catalogName === expected || spec.catalogName.startsWith(`${expected}_`)).toBe(
        true,
      );
      expect(spec.catalogName).toContain("__");
      expect(spec.wireName).not.toContain("__");
      expect(spec.policy).toBe("allow");
    }
    const names = specs.map((spec) => spec.catalogName);
    expect(new Set(names).size).toBe(names.length);
  });
});

describe("BM25 connector search", () => {
  const catalog = buildConnectorCatalog(
    assembleConnectorTools({ connectors: mcpConnectors(), reservedNames: new Set() }),
  );

  it("ranks by name, server, description and parameter names", () => {
    const byName = searchCatalog(catalog, "create issue");
    expect(byName.length).toBeGreaterThan(0);
    expect(byName.map((tool) => tool.wireName)).toContain("create_issue");

    const byServer = searchCatalog(catalog, "pull request github");
    expect(byServer[0]?.connectorName).toBe("GitHub");

    const byParam = searchCatalog(catalog, "repo number");
    expect(byParam[0]?.connectorName).toBe("GitHub");
  });

  it("supports server filters, limits, and no-match queries", () => {
    const linear = searchCatalog(catalog, "project", { server: "Linear", limit: 3 });
    expect(linear.length).toBeLessThanOrEqual(3);
    expect(linear.every((tool) => tool.connectorName === "Linear")).toBe(true);
    expect(searchCatalog(catalog, "zzzzz")).toEqual([]);
    // A non-empty query with no usable tokens (punctuation or stopwords) is
    // not a match for the first N entries.
    expect(searchCatalog(catalog, "the of", { limit: 2 })).toEqual([]);
    expect(searchCatalog(catalog, "--- !!! ???", { limit: 2 })).toEqual([]);
    expect(searchCatalog(catalog, "", { limit: 2 })).toEqual([]);
  });

  it("matches CJK names, descriptions and arguments", () => {
    const connectors = [
      {
        connectorId: "c_cjk",
        connectorName: "Docs CN",
        tools: [
          {
            name: "create_doc",
            description: "创建文档并写入内容",
            inputSchema: {
              type: "object",
              properties: {
                标题: { type: "string", description: "文档标题" },
              },
              required: ["标题"],
            },
            readonly: false,
            policy: "allow" as const,
          },
        ],
      },
    ];
    const cjk = buildConnectorCatalog(
      assembleConnectorTools({ connectors, reservedNames: new Set() }),
    );
    expect(searchCatalog(cjk, "文档").map((tool) => tool.wireName)).toEqual([
      "create_doc",
    ]);
    expect(searchCatalog(cjk, "创建").map((tool) => tool.wireName)).toEqual([
      "create_doc",
    ]);
    // Parameter names are indexed too.
    expect(searchCatalog(cjk, "标题").map((tool) => tool.wireName)).toEqual([
      "create_doc",
    ]);
    // A single CJK character still matches longer CJK text.
    expect(searchCatalog(cjk, "文").map((tool) => tool.wireName)).toEqual([
      "create_doc",
    ]);
  });

  it("returns one-line summaries with required parameters", () => {
    const createIssue = catalog.find((tool) => tool.wireName === "create_issue")!;
    expect(requiredParamNames(createIssue.inputSchema)).toEqual(["repo", "title"]);
    const line = formatCatalogLine(createIssue);
    expect(line).toContain(createIssue.catalogName);
    expect(line).toContain("repo, title");
    expect(line).toContain("changes data");
    const listIssues = catalog.find((tool) => tool.wireName === "list_issues")!;
    expect(formatCatalogLine(listIssues)).toContain("read-only");
  });
});

describe("dispatcher argument validation", () => {
  const catalog = buildConnectorCatalog(
    assembleConnectorTools({ connectors: mcpConnectors(), reservedNames: new Set() }),
  );

  it("accepts valid args and reports readable schema errors", () => {
    const createIssue = catalog.find((tool) => tool.wireName === "create_issue")!;
    expect(
      checkToolArguments(createIssue.inputSchema, { repo: "o/r", title: "T" }).ok,
    ).toBe(true);

    const missing = checkToolArguments(createIssue.inputSchema, { repo: "o/r" });
    expect(missing.ok).toBe(false);
    if (missing.ok) throw new Error("expected failure");
    const message = formatArgumentErrors(
      createIssue.catalogName,
      missing,
      CONNECTOR_DESCRIBE_TOOL,
    );
    expect(message).toContain("title");
    expect(message).toContain("connector_describe");

    const wrongType = checkToolArguments(createIssue.inputSchema, {
      repo: "o/r",
      title: 42,
    });
    expect(wrongType.ok).toBe(false);
    if (wrongType.ok) throw new Error("expected failure");
    expect(formatArgumentErrors(createIssue.catalogName, wrongType)).toContain("args.title");
  });

  it("suggests catalog names for unknown tools and actions", () => {
    expect(suggestCatalogNames(catalog, "create_issue")[0]).toBe(
      catalog.find((tool) => tool.wireName === "create_issue")!.catalogName,
    );
    expect(suggestCatalogNames(catalog, "create isue")).toContain(
      catalog.find((tool) => tool.wireName === "create_issue")!.catalogName,
    );
  });

  it("does not mutate the catalog when searching, describing or validating", () => {
    const before = JSON.stringify(catalog);
    searchCatalog(catalog, "issue");
    checkToolArguments(catalog[0]!.inputSchema, {});
    formatCatalogLine(catalog[0]!);
    expect(JSON.stringify(catalog)).toBe(before);
  });
});

describe("screen meta-tool definitions", () => {
  it("are fixed and tiny", () => {
    const definitions = cuaMetaToolDefinitions();
    expect(definitions.map((entry) => entry.name)).toEqual([
      CUA_HELP_TOOL,
      CUA_OBSERVE_TOOL,
      CUA_ACT_TOOL,
    ]);
    expect(estimateToolTokens(
      definitions.map((entry) => ({
        modelName: entry.name,
        description: entry.description,
        inputSchema: entry.inputSchema,
      })),
    )).toBeLessThan(500);
    expect(definitions.find((entry) => entry.name === CUA_ACT_TOOL)?.replay).toBe(
      "unsafe",
    );

    // Only dispatch tools may map an interrupted call to a target.
    expect(CUA_DISPATCH_TOOL_NAMES).toEqual([CUA_OBSERVE_TOOL, CUA_ACT_TOOL]);
    expect(CUA_DISPATCH_TOOL_NAMES).not.toContain(CUA_HELP_TOOL);
    expect(CONNECTOR_DISPATCH_TOOL_NAMES).toEqual([
      "connector_read",
      "connector_call",
    ]);
    expect(CONNECTOR_DISPATCH_TOOL_NAMES).not.toContain(CONNECTOR_SEARCH_TOOL);
    expect(CONNECTOR_DISPATCH_TOOL_NAMES).not.toContain(CONNECTOR_DESCRIBE_TOOL);
  });

  it("exposes no cua tools at all when Screen is off", () => {
    const spec: CatalogTool[] = [];
    const exposure = selectCatalogExposure(spec);
    expect(exposure.eager).toEqual([]);
    expect(exposure.deferred).toEqual([]);
    expect(exposure.screenDeferred).toBe(false);
  });
});
