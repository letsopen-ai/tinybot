import { describe, expect, it } from "vitest";
import type { ToolDescriptor } from "@tinybots/protocol";
import {
  assembleMachineTools,
  type BrokerMachine,
} from "../src/broker/model";
import { assembleConnectorTools } from "../src/connectors/model";
import {
  MAX_MODEL_FIELD_DESCRIPTION_BYTES,
  MAX_MODEL_TOOL_DESCRIPTION_BYTES,
  compactDescription,
  compactInputSchema,
} from "../src/tools/compact-schema";
import { truncateUtf8 } from "../src/hub/capabilities";

function screenTool(
  name: string,
  description: string,
  inputSchema: Record<string, unknown>,
): ToolDescriptor {
  return {
    def: { name, description, inputSchema },
    kind: "screen",
    readonly: true,
  };
}

function machine(name: string, tools: ToolDescriptor[]): BrokerMachine {
  return {
    id: `m_${name}`,
    name,
    platform: "macos",
    online: true,
    paused: false,
    lastSeen: null,
    tools,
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

describe("model tool schema compaction", () => {
  it("caps broker descriptions at 256 bytes and keeps machine/partial suffixes", () => {
    const longDescription = `Click the target. ${"Very verbose guidance. ".repeat(80)}`;
    const schema = {
      type: "object",
      title: "Click args",
      examples: [{ x: 1 }],
      $comment: "noise",
      markdownDescription: "noise",
      properties: {
        x: {
          type: "number",
          default: 0,
          description: "X coordinate in screenshot pixels from the window's top-left.",
        },
        window_id: {
          type: "integer",
          description: `Window id. ${"Repeated boilerplate. ".repeat(40)}`,
        },
        session: {
          type: "string",
          description: "For multi-call work, prefer a short public session label.",
        },
      },
      required: ["x"],
    };
    const mbp = machine("mbp", [screenTool("click", longDescription, schema)]);
    const win = machine("win", [screenTool("other", "Other.", { type: "object", properties: {} })]);
    const assembled = assembleMachineTools({
      machines: [mbp, win],
      reservedNames: new Set(["current_time"]),
    });
    const click = assembled.find((entry) => entry.name === "cua_click")!;
    expect(new TextEncoder().encode(click.description).length).toBeLessThanOrEqual(
      MAX_MODEL_TOOL_DESCRIPTION_BYTES,
    );
    expect(click.description).toContain("(only: mbp)");
    expect(click.description).toContain("Click the target.");

    const props = click.inputSchema.properties as Record<string, Record<string, unknown>>;
    expect(typeof props.machine?.description).toBe("string");
    expect(props.machine!.description).toContain("mbp, win");
    expect(props.x?.description).toContain("screenshot pixels");
    expect(props.window_id?.description).toBeDefined();
    expect(
      new TextEncoder().encode(String(props.window_id!.description)).length,
    ).toBeLessThanOrEqual(MAX_MODEL_FIELD_DESCRIPTION_BYTES);
    expect(props.session?.description).toBeUndefined();
    expect("title" in click.inputSchema).toBe(false);
    expect("examples" in click.inputSchema).toBe(false);
    expect("$comment" in click.inputSchema).toBe(false);
    expect("default" in props.x!).toBe(false);
    expect(click.inputSchema.required).toEqual(["x"]);
    expect(props.x?.type).toBe("number");
  });

  it("produces canonical deterministic tool and schema ordering", () => {
    const schemaA = {
      type: "object",
      required: ["a", "b"],
      properties: {
        y: { type: "number", description: "Y pixel coordinate." },
        x: { type: "number", description: "X pixel coordinate." },
      },
    };
    const schemaB = {
      properties: {
        x: { description: "X pixel coordinate.", type: "number" },
        y: { description: "Y pixel coordinate.", type: "number" },
      },
      required: ["a", "b"],
      type: "object",
    };
    const toolA = screenTool("click", "Click.", schemaA);
    const toolB = screenTool("type_text", "Type.", {
      type: "object",
      properties: { path: { type: "string" } },
    });
    const one = assembleMachineTools({
      machines: [machine("mbp", [toolA, toolB]), machine("win", [toolB])],
      reservedNames: new Set(["current_time"]),
    });
    const two = assembleMachineTools({
      machines: [
        machine("win", [toolB]),
        machine("mbp", [toolB, screenTool("click", "Click.", schemaB)]),
      ],
      reservedNames: new Set(["current_time"]),
    });
    const oneNames = one.map((entry) => entry.name);
    expect(oneNames).toEqual([...oneNames].sort());
    // Same machine set/definitions in a different input order serializes identically.
    expect(JSON.stringify(two)).toBe(JSON.stringify(one));
    expect(Object.keys(one.find((entry) => entry.name === "cua_click")!.inputSchema)).toEqual(
      [...Object.keys(one.find((entry) => entry.name === "cua_click")!.inputSchema)].sort(),
    );
  });

  it("compacts connector descriptions and schemas deterministically", () => {
    const noisySchema = {
      type: "object",
      title: "Search",
      examples: [{ query: "x" }],
      definitions: { Unused: { type: "string" } },
      properties: {
        query: {
          type: "string",
          default: "",
          description: "Search query; case-insensitive substring match over titles.",
        },
        window_id: {
          type: "string",
          description: `Target window id for the search. ${"verbose ".repeat(60)}`,
        },
        session: { type: "string", description: "session boilerplate" },
      },
      required: ["query"],
      oneOf: [{ required: ["query"] }, { required: ["window_id"] }],
    };
    const connectors = [
      {
        connectorId: "c_b",
        connectorName: "Beta",
        tools: [
          {
            name: "zeta",
            description: `${"Zeta does a thing. ".repeat(40)}`,
            inputSchema: noisySchema,
            readonly: true,
            policy: "allow" as const,
          },
          {
            name: "alpha",
            description: "Alpha.",
            inputSchema: { type: "object", properties: {} },
            readonly: false,
            policy: "ask" as const,
          },
        ],
      },
      {
        connectorId: "c_a",
        connectorName: "Alpha",
        tools: [
          {
            name: "query",
            description: "Query records.",
            inputSchema: { type: "object", properties: { q: { type: "string" } } },
            readonly: true,
            policy: "allow" as const,
          },
        ],
      },
    ];
    const assembled = assembleConnectorTools({
      connectors,
      reservedNames: new Set(["current_time"]),
    });
    const names = assembled.map((entry) => entry.name);
    expect(names).toEqual([...names].sort());
    const zeta = assembled.find((entry) => entry.wireName === "zeta")!;
    expect(new TextEncoder().encode(zeta.description).length).toBeLessThanOrEqual(
      MAX_MODEL_TOOL_DESCRIPTION_BYTES,
    );
    expect(zeta.inputSchema.oneOf).toEqual([{ required: ["query"] }, { required: ["window_id"] }]);
    expect(zeta.inputSchema.definitions).toBeUndefined();
    const props = zeta.inputSchema.properties as Record<string, Record<string, unknown>>;
    expect(props.query?.description).toContain("Search query");
    expect(props.window_id?.description).toContain("Target window id");
    expect(
      new TextEncoder().encode(String(props.window_id!.description)).length,
    ).toBeLessThanOrEqual(MAX_MODEL_FIELD_DESCRIPTION_BYTES);
    expect(props.session?.description).toBeUndefined();
    expect("examples" in zeta.inputSchema).toBe(false);
    expect("title" in zeta.inputSchema).toBe(false);

    // Reordering connectors/tools produces identical serialized output.
    const reversed = assembleConnectorTools({
      connectors: [
        {
          ...connectors[1]!,
          tools: [...connectors[1]!.tools],
        },
        {
          ...connectors[0]!,
          tools: [...connectors[0]!.tools].reverse(),
        },
      ],
      reservedNames: new Set(["current_time"]),
    });
    expect(JSON.stringify(reversed)).toBe(JSON.stringify(assembled));
  });

  it("keeps draft-07 definitions with escaped and nested local $ref pointers valid", () => {
    const original = {
      type: "object",
      definitions: {
        "a/b": {
          type: "object",
          title: "noise",
          properties: {
            nested: { $ref: "#/definitions/Foo/properties/value" },
          },
        },
        Foo: {
          type: "object",
          description: "root desc",
          properties: {
            value: { type: "string", description: "Value docs." },
            slash: { $ref: "#/definitions/a~1b" },
            tilde: { $ref: "#/definitions/a~0b" },
          },
        },
        "a~b": { type: "number" },
        Unused: { type: "boolean" },
      },
      properties: {
        one: { $ref: "#/definitions/Foo" },
        two: { $ref: "#/definitions/a~1b/properties/nested" },
        three: { $ref: "#/definitions/a~0b" },
      },
    };
    const compacted = compactInputSchema(original);
    expect(compacted.definitions).toBeDefined();
    expect(compacted.$defs).toBeUndefined();
    const definitions = compacted.definitions as Record<string, Record<string, unknown>>;
    expect(Object.keys(definitions).sort()).toEqual(["Foo", "a/b", "a~b"]);
    expect("Unused" in definitions).toBe(false);
    expect("title" in definitions["a/b"]!).toBe(false);
    expect(JSON.stringify(definitions["a/b"])).toContain(
      '"$ref":"#/definitions/Foo/properties/value"',
    );
    expect(JSON.stringify(definitions.Foo)).toContain('"$ref":"#/definitions/a~1b"');
    expect(JSON.stringify(definitions.Foo)).toContain('"$ref":"#/definitions/a~0b"');
    expect(compacted.properties).toBeDefined();
    const props = compacted.properties as Record<string, Record<string, unknown>>;
    expect(props.one?.$ref).toBe("#/definitions/Foo");
    expect(props.two?.$ref).toBe("#/definitions/a~1b/properties/nested");
    expect(props.three?.$ref).toBe("#/definitions/a~0b");
  });

  it("preserves $defs containers and drops unused definitions", () => {
    const compacted = compactInputSchema({
      type: "object",
      $defs: {
        Used: { type: "string", description: "dropped root desc" },
        Unused: { type: "number" },
      },
      properties: { name: { $ref: "#/$defs/Used" } },
    });
    expect(compacted.$defs).toEqual({ Used: { type: "string" } });
    expect(compacted.definitions).toBeUndefined();
  });

  it("keeps short descriptions for required fields and meaningful names", () => {
    const compacted = compactInputSchema({
      type: "object",
      properties: {
        ref: { type: "string", description: "Element ref from the last snapshot." },
        path: { type: "string", description: "Absolute path to read." },
        expect: { type: "string", description: "Expected text to wait for." },
        files: { type: "array", items: { type: "string" }, description: "Files to send." },
        script: { type: "string", description: "Shell script to run." },
        wait_for: { type: "string", description: "Selector to wait for." },
        limit: { type: "number", description: "Maximum number of rows." },
        branch: { type: "string", description: "Target branch name." },
        customRequired: { type: "string", description: "Custom required field docs." },
        optionalNoise: { type: "string", description: "Optional non-critical docs dropped." },
        session: { type: "string", description: "Repeated session boilerplate." },
      },
      required: ["customRequired", "path", "session"],
    });
    const props = compacted.properties as Record<string, Record<string, unknown>>;
    for (const name of [
      "ref",
      "path",
      "expect",
      "files",
      "script",
      "wait_for",
      "limit",
      "branch",
      "customRequired",
    ]) {
      expect(typeof props[name]?.description, name).toBe("string");
    }
    expect(props.optionalNoise?.description).toBeUndefined();
    expect(props.session?.description).toBeUndefined();
  });

  it("fixes truncateUtf8 and compactDescription at tiny/multibyte budgets", () => {
    for (const maxBytes of [1, 2, 3]) {
      const result = truncateUtf8("ééé", maxBytes);
      expect(result).not.toContain("\uFFFD");
      expect(new TextEncoder().encode(result).length).toBeLessThanOrEqual(maxBytes);
    }
    expect(truncateUtf8("éé", 1)).toBe("");
    expect(truncateUtf8("éé", 2)).toBe("é");
    const compact = compactDescription("é".repeat(300), 256);
    expect(compact).not.toContain("\uFFFD");
    expect(new TextEncoder().encode(compact).length).toBeLessThanOrEqual(256);
  });

  it("merges machines whose descriptions only differ past the 256-byte cap", () => {
    const prefix = `Click. ${"x".repeat(275)}`;
    const first = screenTool("click", `${prefix}-one`, { type: "object", properties: {} });
    const second = screenTool("click", `${prefix}-two`, { type: "object", properties: {} });
    const merged = assembleMachineTools({
      machines: [machine("mbp", [first]), machine("win", [second])],
      reservedNames: new Set(["current_time"]),
    });
    expect(merged.map((entry) => entry.name)).toEqual(["cua_click"]);
    expect(merged[0]?.availableOn).toEqual(["mbp", "win"]);
    expect(merged[0]?.description).not.toContain("(only:");
  });

  it("compacts nested schemas while preserving unions, items, and critical docs", () => {
    const compacted = compactInputSchema({
      type: "object",
      properties: {
        steps: {
          type: "array",
          description: `Ordered actions. ${"More prose ".repeat(50)}`,
          items: {
            type: "object",
            title: "Step",
            properties: {
              tool: { type: "string", description: "Tool name to run." },
              keys: {
                type: "array",
                items: { type: "string" },
                description: "Key names to press, e.g. cmd and c.",
              },
              options: {
                anyOf: [
                  { type: "object", properties: { mode: { enum: ["a", "b"] } } },
                  { type: "null" },
                ],
              },
            },
            required: ["tool"],
          },
        },
      },
      required: ["steps"],
    });
    const steps = (compacted.properties as Record<string, Record<string, unknown>>).steps!;
    expect(steps.type).toBe("array");
    expect(String(steps.description).length).toBeLessThanOrEqual(
      MAX_MODEL_FIELD_DESCRIPTION_BYTES,
    );
    const items = steps.items as Record<string, unknown>;
    expect((items.required as string[]) ?? []).toEqual(["tool"]);
    const itemProps = items.properties as Record<string, Record<string, unknown>>;
    expect(itemProps.keys?.description).toContain("Key names");
    expect(itemProps.options?.anyOf).toBeDefined();
  });
});
