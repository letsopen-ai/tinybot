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
  "limit",
  "branch",
  "machine",
  "path",
  "ref",
  "expect",
  "files",
  "script",
  "wait_for",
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
/**
 * The smaller set of fields whose prose changes behavior for the eager screen
 * core (`click`, `drag`, `hotkey`, ...): coordinates, modifiers, key names,
 * scroll amounts, element references and window/app targeting. The eager core
 * keeps only these; the full Stage 0 schema (with every critical field doc) is
 * always available on demand through `cua_help` and the catalog.
 */
export const HIGH_RISK_FIELD_NAMES: ReadonlySet<string> = new Set([
  "amount",
  "button",
  "count",
  "direction",
  "element_token",
  "from_zoom",
  "from_x",
  "from_y",
  "key",
  "keys",
  "machine",
  "modifiers",
  "pid",
  "text",
  "to_x",
  "to_y",
  "value",
  "window",
  "window_id",
  "x",
  "y",
]);

/** How much field prose an eager tool keeps in its model-facing schema. */
export type FieldDescriptionPolicy = "critical" | "high-risk";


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

interface LocalDefinitionRef {
  container: "$defs" | "definitions";
  key: string;
}

const EMPTY_REQUIRED: ReadonlySet<string> = new Set();
const ALWAYS_STRIP_DESCRIPTION_NAMES = new Set(["session"]);

/** Parses a local `$ref` into its JSON Schema definitions container and key. */
function parseLocalDefinitionRef(ref: string): LocalDefinitionRef | null {
  const match = /^#\/(\$defs|definitions)\/([^/]+)(?:\/.*)?$/.exec(ref);
  if (!match) return null;
  const rawToken = match[2]!;
  let decoded: string;
  try {
    decoded = decodeURIComponent(rawToken);
  } catch {
    decoded = rawToken;
  }
  // JSON Pointer escaping: ~1 is "/" and ~0 is "~".
  const key = decoded.replace(/~1/g, "/").replace(/~0/g, "~");
  return { container: match[1] as "$defs" | "definitions", key };
}

function collectLocalDefinitionRefs(
  value: unknown,
  refs: LocalDefinitionRef[],
  skipDefinitionContainers: boolean,
): void {
  if (Array.isArray(value)) {
    for (const entry of value) {
      collectLocalDefinitionRefs(entry, refs, skipDefinitionContainers);
    }
    return;
  }
  if (!isPlainObject(value)) return;
  for (const [key, entry] of Object.entries(value)) {
    if (skipDefinitionContainers && (key === "$defs" || key === "definitions")) continue;
    if (key === "$ref" && typeof entry === "string") {
      const parsed = parseLocalDefinitionRef(entry);
      if (parsed) refs.push(parsed);
    } else {
      collectLocalDefinitionRefs(entry, refs, false);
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
  requiredHere: ReadonlySet<string> = EMPTY_REQUIRED,
  policy: FieldDescriptionPolicy = "critical",
): unknown {
  if (Array.isArray(node)) {
    return node.map((entry) =>
      compactNode(entry, propertyName, includesPropertyDescription, EMPTY_REQUIRED, policy),
    );
  }
  if (!isPlainObject(node)) {
    return node;
  }
  const requiredNames = new Set(
    Array.isArray(node.required)
      ? node.required.filter((entry): entry is string => typeof entry === "string")
      : [],
  );
  const out: Record<string, unknown> = {};
  for (const key of canonicalKeys(node)) {
    const value = node[key];
    if (value === undefined) continue;
    if (NOISE_KEYS.has(key)) continue;
    if (key === "description") {
      const keepDescription =
        includesPropertyDescription &&
        propertyName !== null &&
        typeof value === "string" &&
        !ALWAYS_STRIP_DESCRIPTION_NAMES.has(propertyName) &&
        (policy === "high-risk"
          ? HIGH_RISK_FIELD_NAMES.has(propertyName)
          : CRITICAL_FIELD_NAMES.has(propertyName) || requiredHere.has(propertyName));
      if (keepDescription) {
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
        props[propKey] = compactNode(value[propKey], propKey, true, requiredNames, policy);
      }
      out[key] = props;
      continue;
    }
    if (key === "items" || key === "additionalProperties" || key === "contains") {
      out[key] = compactNode(value, null, false, EMPTY_REQUIRED, policy);
      continue;
    }
    out[key] = compactNode(value, null, false, EMPTY_REQUIRED, policy);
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
  options?: { fieldDescriptions?: FieldDescriptionPolicy },
): Record<string, unknown> {
  if (!isPlainObject(input)) return { type: "object", properties: {} };
  let cloned: unknown;
  try {
    cloned = JSON.parse(JSON.stringify(input)) as unknown;
  } catch {
    return { type: "object", properties: {} };
  }
  if (!isPlainObject(cloned)) return { type: "object", properties: {} };

  // Collect local definition references reachable from the usable schema
  // (unused definitions are dropped, and references inside unused definitions
  // do not keep anything alive).
  const queue: LocalDefinitionRef[] = [];
  collectLocalDefinitionRefs(cloned, queue, true);
  const kept: Record<LocalDefinitionRef["container"], Map<string, unknown>> = {
    $defs: new Map(),
    definitions: new Map(),
  };
  while (queue.length > 0) {
    const next = queue.shift()!;
    if (kept[next.container].has(next.key)) continue;
    const container = cloned[next.container];
    if (!isPlainObject(container)) continue;
    const def = container[next.key];
    if (def === undefined) continue;
    kept[next.container].set(next.key, def);
    const nested: LocalDefinitionRef[] = [];
    collectLocalDefinitionRefs(def, nested, false);
    for (const ref of nested) {
      if (!kept[ref.container].has(ref.key)) queue.push(ref);
    }
  }

  const compacted = compactNode(
    cloned,
    null,
    false,
    EMPTY_REQUIRED,
    options?.fieldDescriptions ?? "critical",
  ) as Record<string, unknown>;
  delete compacted.$defs;
  delete compacted.definitions;
  // Keep definitions under their original container keyword so existing
  // `#/definitions/...` and `#/$defs/...` (including escaped pointers) stay valid.
  for (const containerKey of ["$defs", "definitions"] as const) {
    const definitions = kept[containerKey];
    if (definitions.size === 0) continue;
    const emitted: Record<string, unknown> = {};
    for (const key of [...definitions.keys()].sort()) {
      emitted[key] = compactNode(
        definitions.get(key),
        null,
        false,
        EMPTY_REQUIRED,
        options?.fieldDescriptions ?? "critical",
      );
    }
    compacted[containerKey] = emitted;
  }
  return compacted;
}

/**
 * Schema used by the eager screen core: same semantic constraints and tool
 * description, but field prose only for the high-risk fields above. Models can
 * still fetch the full Stage 0 schema with `cua_help({ action })`.
 */
export function compactCoreInputSchema(
  input: Record<string, unknown> | undefined,
): Record<string, unknown> {
  return compactInputSchema(input, { fieldDescriptions: "high-risk" });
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
