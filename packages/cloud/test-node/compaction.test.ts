import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import type { ToolDescriptor } from "@tinybots/protocol";
import { assembleMachineTools, type BrokerMachine } from "../src/broker/model";
import {
  MAX_MODEL_FIELD_DESCRIPTION_BYTES,
  MAX_MODEL_TOOL_DESCRIPTION_BYTES,
  compactInputSchema,
} from "../src/tools/compact-schema";

const FIXTURE_PATH = path.resolve(
  import.meta.dirname,
  "../../../spikes/g-net-wss/fixtures/cua-tools-list.json",
);
const FILTERED_OUT = new Set([
  "check_for_update",
  "install_ffmpeg",
  "install_extension",
  "set_config",
]);

interface RawCuaTool {
  name: string;
  description?: string;
  inputSchema?: Record<string, unknown>;
  annotations?: { readOnlyHint?: boolean };
}

function loadFixtureTools(): { raw: RawCuaTool[]; descriptors: ToolDescriptor[] } {
  const all = JSON.parse(fs.readFileSync(FIXTURE_PATH, "utf8")) as RawCuaTool[];
  const raw = all.filter((tool) => !FILTERED_OUT.has(tool.name));
  const descriptors: ToolDescriptor[] = raw.map((tool) => ({
    def: {
      name: tool.name,
      ...(tool.description ? { description: tool.description } : {}),
      inputSchema: tool.inputSchema ?? { type: "object", properties: {} },
    },
    kind: "screen",
    readonly: tool.annotations?.readOnlyHint ?? true,
  }));
  return { raw, descriptors };
}

function fixtureMachine(tools: ToolDescriptor[]): BrokerMachine {
  return {
    id: "m_fixture",
    name: "mbp",
    platform: "macos",
    online: true,
    paused: false,
    lastSeen: null,
    tools,
    capabilities: {
      screen: true,
      fsRead: false,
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

function baselineModelDefinitions(raw: RawCuaTool[]): Array<{
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
}> {
  return raw.map((tool) => ({
    name: tool.name,
    description: tool.description ?? "",
    inputSchema: tool.inputSchema ?? { type: "object", properties: {} },
  }));
}

function collectKeys(value: unknown, keys: string[] = []): string[] {
  if (Array.isArray(value)) {
    for (const entry of value) collectKeys(entry, keys);
    return keys;
  }
  if (!value || typeof value !== "object") return keys;
  for (const [key, entry] of Object.entries(value)) {
    keys.push(key);
    collectKeys(entry, keys);
  }
  return keys;
}

function collectEnums(value: unknown, out: string[] = []): string[] {
  if (Array.isArray(value)) {
    for (const entry of value) collectEnums(entry, out);
    return out;
  }
  if (!value || typeof value !== "object") return out;
  for (const [key, entry] of Object.entries(value)) {
    if (key === "enum") out.push(JSON.stringify(entry));
    else collectEnums(entry, out);
  }
  return out;
}

function findProperty(
  schema: Record<string, unknown>,
  name: string,
): Record<string, unknown> | undefined {
  const props = schema.properties as Record<string, Record<string, unknown>> | undefined;
  if (props?.[name]) return props[name];
  for (const value of Object.values(schema)) {
    if (Array.isArray(value)) {
      for (const item of value) {
        if (item && typeof item === "object") {
          const found = findProperty(item as Record<string, unknown>, name);
          if (found) return found;
        }
      }
    } else if (value && typeof value === "object") {
      const found = findProperty(value as Record<string, unknown>, name);
      if (found) return found;
    }
  }
  return undefined;
}

describe("Stage 0 cua_* schema compaction on the real fixture", () => {
  const { raw, descriptors } = loadFixtureTools();
  const assembled = assembleMachineTools({
    machines: [fixtureMachine(descriptors)],
    reservedNames: new Set(["current_time", "list_computers", "machine_note_add"]),
  });
  const baseline = baselineModelDefinitions(raw);
  const baselineJson = JSON.stringify(baseline);
  const compactJson = JSON.stringify(
    assembled.map((tool) => ({
      name: tool.name,
      description: tool.description,
      inputSchema: tool.inputSchema,
    })),
  );

  it("reduces serialized model-facing bytes by at least 45%", () => {
    expect(assembled).toHaveLength(59);
    const baselineBytes = new TextEncoder().encode(baselineJson).length;
    const compactBytes = new TextEncoder().encode(compactJson).length;
    const reduction = 1 - compactBytes / baselineBytes;
    // Research target is ~58% for Stage 0; require at least 45% with critical docs kept.
    expect(reduction).toBeGreaterThanOrEqual(0.45);
    // Estimated tokens (bytes/4) should drop by the same substantial margin.
    expect(
      1 - Math.ceil(compactBytes / 4) / Math.ceil(baselineBytes / 4),
    ).toBeGreaterThanOrEqual(0.45);
  });

  it("strips non-semantic JSON Schema noise everywhere", () => {
    const keys = new Set(collectKeys(assembled.map((tool) => tool.inputSchema)));
    for (const noise of [
      "examples",
      "example",
      "default",
      "title",
      "$comment",
      "markdownDescription",
      "$schema",
      "$id",
    ]) {
      expect(keys.has(noise)).toBe(false);
    }
    expect(keys.has("type")).toBe(true);
    expect(keys.has("properties")).toBe(true);
    expect(keys.has("required")).toBe(true);
    expect(keys.has("enum")).toBe(true);
  });

  it("preserves every enum, required field, type, and constraint", () => {
    expect(collectEnums(assembled.map((tool) => tool.inputSchema)).sort()).toEqual(
      collectEnums(raw.map((tool) => tool.inputSchema ?? {})).sort(),
    );
    for (const tool of assembled) {
      const original = raw.find((entry) => entry.name === tool.wireName);
      expect(original).toBeDefined();
      const compactSchema = { ...tool.inputSchema } as Record<string, unknown>;
      const machine = (compactSchema.properties as Record<string, unknown>).machine;
      expect(machine).toBeDefined();
      delete (compactSchema.properties as Record<string, unknown>).machine;
      expect(compactSchema).toEqual(compactInputSchema(original!.inputSchema ?? {}));
      expect(compactSchema.required).toEqual(
        Array.isArray((original!.inputSchema ?? {}).required)
          ? ((original!.inputSchema ?? {}).required as string[])
          : undefined,
      );
    }
  });

  it("caps descriptions while keeping short critical field docs", () => {
    const encoder = new TextEncoder();
    for (const tool of assembled) {
      expect(encoder.encode(tool.description).length).toBeLessThanOrEqual(
        MAX_MODEL_TOOL_DESCRIPTION_BYTES,
      );
    }
    for (const tool of assembled) {
      for (const match of JSON.stringify(tool.inputSchema).matchAll(
        /"description":"([^"]*)"/g,
      )) {
        expect(encoder.encode(match[1]).length).toBeLessThanOrEqual(
          MAX_MODEL_FIELD_DESCRIPTION_BYTES,
        );
      }
    }
    const requiredDocs: Record<string, string[]> = {
      cua_drag: ["from_x", "from_y", "to_x", "to_y", "window_id", "scope"],
      cua_hotkey: ["keys", "delivery_mode", "element_token"],
      cua_click: ["x", "y", "element_token", "window_id", "scope", "delivery_mode"],
      cua_run_steps: ["steps", "observe", "app", "window", "window_id"],
      cua_get_window_state: [
        "window_id",
        "pid",
        "tree_format",
        "since",
        "max_elements",
        "max_depth",
      ],
    };
    for (const [toolName, props] of Object.entries(requiredDocs)) {
      const tool = assembled.find((entry) => entry.name === toolName);
      expect(tool, toolName).toBeDefined();
      for (const prop of props) {
        const schema = findProperty(tool!.inputSchema, prop);
        expect(schema, `${toolName}.${prop}`).toBeDefined();
        expect(typeof schema!.description, `${toolName}.${prop} description`).toBe("string");
        expect((schema!.description as string).length).toBeGreaterThan(4);
      }
    }
    // Coordinate docs still mention pixels/space, key docs mention the key form.
    const drag = assembled.find((entry) => entry.name === "cua_drag")!;
    expect(String(findProperty(drag.inputSchema, "from_x")!.description)).toMatch(
      /pixel|window|screenshot/i,
    );
    const hotkey = assembled.find((entry) => entry.name === "cua_hotkey")!;
    expect(String(findProperty(hotkey.inputSchema, "keys")!.description)).toMatch(
      /key|combo|cmd/i,
    );
  });

  it("removes duplicate boilerplate while preserving schema semantics", () => {
    const sessionKeys = collectKeys(
      assembled.filter((entry) => entry.name !== "cua_list_apps").map((entry) => entry.inputSchema),
    ).filter((key) => key === "description").length;
    const rawSessionDescriptions = raw.flatMap((tool) => {
      const props = (tool.inputSchema?.properties ?? {}) as Record<string, { description?: string }>;
      return props.session?.description ? [props.session.description] : [];
    });
    expect(rawSessionDescriptions.length).toBeGreaterThan(40);
    // Session boilerplate descriptions are stripped from nested critical fields too.
    for (const tool of assembled) {
      const props = tool.inputSchema.properties as Record<string, Record<string, unknown>>;
      if (props.session) expect(props.session.description).toBeUndefined();
    }
    expect(sessionKeys).toBeLessThan(425);
  });

  it("preserves a used $defs reference and drops unused definitions", () => {
    const withDefs = compactInputSchema({
      type: "object",
      $defs: {
        Used: { type: "string", description: "not kept" },
        Unused: { type: "number" },
      },
      properties: {
        name: { $ref: "#/$defs/Used" },
      },
      required: ["name"],
    });
    expect(withDefs.$defs).toEqual({ Used: { type: "string" } });
    const withoutRefs = compactInputSchema({
      type: "object",
      $defs: { Unused: { type: "number" } },
      properties: { name: { type: "string" } },
    });
    expect(withoutRefs.$defs).toBeUndefined();
  });
});
