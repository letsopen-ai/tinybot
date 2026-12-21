import { truncateUtf8, utf8ByteLength } from "../hub/capabilities";

/**
 * Stage 0 model-facing tool schema compaction.
 *
 * Tool definitions are sent on every model request and sit in the prefix-cache
 * layer. The full connector / computer schemas are often 50-80% prose and
 * non-semantic JSON Schema metadata. Keep every semantic constraint (types,
 * enums, required fields, unions, bounds) and only short, ambiguity-resolving
 * field docs for the fields models most often get wrong (coordinates, units,
 * app/window targeting, element ids, key names, batching).
 */
export const MAX_MODEL_TOOL_DESCRIPTION_BYTES = 256;
export const MAX_MODEL_FIELD_DESCRIPTION_BYTES = 160;

const NOISE_KEYS = new Set([
  "examples",
  "example",
  "default",
  "title",
  "$comment",
  "markdownDescription",
  "$schema",
  "$id",
  "deprecated",
  "readOnly",
  "writeOnly",
]);

/**
 * Property names whose descriptions resolve real ambiguity. Everything else
 * (including the repeated `session` boilerplate) is stripped.
 */
const CRITICAL_FIELD_NAMES = new Set([
  "action",
  "amount",
  "app",
  "args",
  "button",
  "capture_id",
  "capture_mode",
  "count",
  "css_selector",
  "debug_image_out",
  "direction",
  "display_only",
  "cursor_id",
  "delay_ms",
  "delivery_mode",
  "delta_x",
  "delta_y",
  "direction",
  "display_id",
  "duration_ms",
  "element",
  "element_index",
  "element_token",
  "foreground_fallback",
  "from_x",
  "from_y",
  "from_zoom",
  "include_accessibility_tree",
  "include_screenshot",
  "key",
  "keys",
  "locked_input",
  "machine",
  "max_depth",
  "max_dimension",
  "max_elements",
  "max_image_dimension",
  "modifier",
  "modifiers",
  "observe",
  "pid",
  "post_action_wait",
  "query",
  "scope",
  "scope_ref",
  "screenshot_format",
  "screenshot_out_file",
  "screenshot_quality",
  "selector",
  "since",
  "snapshot_format",
  "snapshot_id",
  "state_timeout_ms",
  "steps",
  "tab_id",
  "target",
  "target_id",
  "bundle_id",
  "text",
  "timeout_ms",
  "to_x",
  "to_y",
  "tolerance_px",
  "tool",
  "tree_format",
  "ui_tree_revision",
  "url",
  "value",
  "verbose",
  "window",
  "window_id",
  "window_title",
  "x",
  "x1",
  "x2",
  "y",
  "y1",
  "y2",
]);

export function compactDescription(
  input: string | undefined,
  maxBytes = MAX_MODEL_TOOL_DESCRIPTION_BYTES,
): string {
  if (!input) return "";
  const normalized = input.replace(/\s+/g, " ").trim();
  if (!normalized) return "";
  if (utf8ByteLength(normalized) <= maxBytes) return normalized;
  return truncateUtf8(normalized, maxBytes);
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function collectDefsRefs(value: unknown, refs: Set<string>): void {
  if (Array.isArray(value)) {
    for (const entry of value) collectDefsRefs(entry, refs);
    return;
  }
  if (!isPlainObject(value)) return;
  for (const [key, entry] of Object.entries(value)) {
    if (key === "$ref" && typeof entry === "string") {
      const match = /^#\/(?:\$defs|definitions)\/([^/]+)/.exec(entry);
      if (match?.[1]) {
        try {
          refs.add(decodeURIComponent(match[1]));
        } catch {
          refs.add(match[1]);
        }
      }
    } else {
      collectDefsRefs(entry, refs);
    }
  }
}

function canonicalKeys(record: Record<string, unknown>): string[] {
  return Object.keys(record).sort();
}

function compactNode(
  node: unknown,
  propertyName: string | null,
  includesPropertyDescription: boolean,
): unknown {
  if (Array.isArray(node)) {
    return node.map((entry) => compactNode(entry, propertyName, includesPropertyDescription));
  }
  if (!isPlainObject(node)) {
    return node;
  }
  const out: Record<string, unknown> = {};
  for (const key of canonicalKeys(node)) {
    const value = node[key];
    if (value === undefined) continue;
    if (NOISE_KEYS.has(key)) continue;
    if (key === "description") {
      if (
        includesPropertyDescription &&
        propertyName !== null &&
        CRITICAL_FIELD_NAMES.has(propertyName) &&
        typeof value === "string"
      ) {
        const compact = compactDescription(value, MAX_MODEL_FIELD_DESCRIPTION_BYTES);
        if (compact.length > 0) out[key] = compact;
      }
      continue;
    }
    if (key === "required" && Array.isArray(value)) {
      out[key] = value.filter((entry): entry is string => typeof entry === "string");
      continue;
    }
    if (key === "properties" && isPlainObject(value)) {
      const props: Record<string, unknown> = {};
      for (const propKey of canonicalKeys(value)) {
        props[propKey] = compactNode(value[propKey], propKey, true);
      }
      out[key] = props;
      continue;
    }
    if (key === "items" || key === "additionalProperties" || key === "contains") {
      out[key] = compactNode(value, null, false);
      continue;
    }
    out[key] = compactNode(value, null, false);
  }
  return out;
}

/**
 * Returns a deterministic, compact copy of a JSON Schema: sorted object keys,
 * semantic keywords preserved, non-semantic JSON Schema noise removed, and
 * only short critical field descriptions kept.
 */
export function compactInputSchema(
  input: Record<string, unknown> | undefined,
): Record<string, unknown> {
  if (!isPlainObject(input)) return { type: "object", properties: {} };
  let cloned: unknown;
  try {
    cloned = JSON.parse(JSON.stringify(input)) as unknown;
  } catch {
    return { type: "object", properties: {} };
  }
  if (!isPlainObject(cloned)) return { type: "object", properties: {} };

  const refs = new Set<string>();
  collectDefsRefs(cloned, refs);
  const keptDefs: Record<string, unknown> = {};
  const resolved = new Set<string>();
  const queue = [...refs];
  while (queue.length > 0) {
    const name = queue.shift()!;
    if (resolved.has(name)) continue;
    resolved.add(name);
    for (const containerKey of ["$defs", "definitions"]) {
      const container = cloned[containerKey];
      if (!isPlainObject(container)) continue;
      const def = container[name];
      if (!isPlainObject(def)) continue;
      keptDefs[name] = def;
      const nested = new Set<string>();
      collectDefsRefs(def, nested);
      for (const nestedName of nested) {
        if (!resolved.has(nestedName)) queue.push(nestedName);
      }
      break;
    }
  }

  const compacted = compactNode(cloned, null, false) as Record<string, unknown>;
  delete compacted.$defs;
  delete compacted.definitions;
  if (resolved.size > 0) {
    const sortedDefs: Record<string, unknown> = {};
    for (const name of [...resolved].sort()) {
      const def = keptDefs[name];
      if (!isPlainObject(def)) continue;
      sortedDefs[name] = compactNode(def, null, false);
    }
    if (Object.keys(sortedDefs).length > 0) {
      compacted.$defs = sortedDefs;
    }
  }
  return compacted;
}

export interface CompactedToolDefinition {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
}

export function compactModelTool(definition: {
  name: string;
  description?: string;
  inputSchema: Record<string, unknown>;
}): CompactedToolDefinition {
  return {
    name: definition.name,
    description: compactDescription(definition.description, MAX_MODEL_TOOL_DESCRIPTION_BYTES),
    inputSchema: compactInputSchema(definition.inputSchema),
  };
}
