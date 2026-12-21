import type { ConnectorToolPolicy, ToolKind } from "@tinybots/protocol";
import { compile } from "@earendil-works/pi-schema";
import {
  canonicalJson,
  sha256Hex,
  truncateUtf8,
  utf8ByteLength,
} from "../hub/capabilities";
import {
  MAX_MODEL_TOOL_DESCRIPTION_BYTES,
  compactDescription,
  compactInputSchema,
} from "./compact-schema";

/**
 * Stage 1 unified tool catalog (universal, model-agnostic).
 *
 * One abstraction describes every tool a bot can offer: native bot tools, the
 * `cua_*` screen tools and remote MCP connector tools. The catalog decides
 * which definitions are eager (sent in the top-level tool array, frozen for the
 * conversation) and which are deferred behind fixed meta-tools. Deferred tools
 * never enter the top-level array: their docs and schemas are appended as tool
 * results, so the cached prefix survives.
 */

export type CatalogSource = "native" | "screen" | "connector";
export type CatalogRisk = "readonly" | "mutating";
export type CatalogPolicy = ConnectorToolPolicy;

export interface CatalogTool {
  /** Stable id, independent of the model-facing name. */
  id: string;
  source: CatalogSource;
  /** Name the model uses when this tool is eager. */
  modelName: string;
  /**
   * Namespaced catalog name. Connector tools use `<server>__<tool>`; other
   * tools reuse their model name. Search/describe/dispatch address this name.
   */
  catalogName: string;
  /** Name sent on the wire (machine / MCP `tools/call`); never renamed. */
  wireName: string;
  description: string;
  inputSchema: Record<string, unknown>;
  /** Digest of the compact schema, for stable ids and change detection. */
  schemaHash: string;
  readonly: boolean;
  risk: CatalogRisk;
  policy: CatalogPolicy;
  /** Pinned by the user: stays eager even when the catalog defers its group. */
  alwaysLoad: boolean;
  kind: ToolKind | null;
  connectorId?: string;
  connectorName?: string;
  availableOn?: string[];
  availableOnIds?: string[];
  disambiguated?: boolean;
}

export interface CatalogMachineToolInput {
  name: string;
  wireName: string;
  description: string;
  inputSchema: Record<string, unknown>;
  kind: ToolKind;
  readonly: boolean;
  availableOn: readonly string[];
  availableOnIds: readonly string[];
  disambiguated: boolean;
}

export interface CatalogConnectorToolInput {
  connectorId: string;
  connectorName: string;
  name: string;
  wireName: string;
  catalogName: string;
  description: string;
  inputSchema: Record<string, unknown>;
  readonly: boolean;
  policy: ConnectorToolPolicy;
  alwaysLoad?: boolean;
}

/**
 * The eager screen core: the actions a model needs to look, aim and act
 * without an extra discovery round-trip. Everything else in `cua_*` is
 * deferred; `start_session` stays deferred because the driver creates a
 * session implicitly and the other tools accept an explicit `session`.
 */
export const CUA_CORE_WIRE_NAMES: ReadonlySet<string> = new Set([
  "list_apps",
  "list_windows",
  "get_window_state",
  "launch_app",
  "bring_to_front",
  "click",
  "double_click",
  "type_text",
  "press_key",
  "hotkey",
  "scroll",
  "drag",
  "get_desktop_state",
  "get_screen_size",
  "get_accessibility_tree",
  "set_value",
  // The tinybots node exposes a plain `screenshot` screen tool (the cua-driver
  // fixture reads screenshots through get_window_state instead).
  "screenshot",
]);

export const CUA_HELP_TOOL = "cua_help";
export const CUA_OBSERVE_TOOL = "cua_observe";
export const CUA_ACT_TOOL = "cua_act";
export const CUA_META_TOOL_NAMES: readonly string[] = [
  CUA_HELP_TOOL,
  CUA_OBSERVE_TOOL,
  CUA_ACT_TOOL,
];

export const CONNECTOR_SEARCH_TOOL = "connector_search";
export const CONNECTOR_DESCRIBE_TOOL = "connector_describe";
export const CONNECTOR_READ_TOOL = "connector_read";
export const CONNECTOR_CALL_TOOL = "connector_call";
export const CONNECTOR_META_TOOL_NAMES: readonly string[] = [
  CONNECTOR_SEARCH_TOOL,
  CONNECTOR_DESCRIBE_TOOL,
  CONNECTOR_READ_TOOL,
  CONNECTOR_CALL_TOOL,
];

/**
 * Meta-tools that actually dispatch a target action. Discovery tools
 * (`cua_help`, `connector_search`, `connector_describe`) must never map an
 * interrupted call to a target: no target action could have run.
 */
export const CUA_DISPATCH_TOOL_NAMES: readonly string[] = [
  CUA_OBSERVE_TOOL,
  CUA_ACT_TOOL,
];
export const CONNECTOR_DISPATCH_TOOL_NAMES: readonly string[] = [
  CONNECTOR_READ_TOOL,
  CONNECTOR_CALL_TOOL,
];

/**
 * Auto deferral threshold (the Claude Code `ENABLE_TOOL_SEARCH=auto` shape):
 * expose connector definitions directly while the whole enabled set is small,
 * then defer the long tail behind the connector meta-tools. Pinned
 * (`alwaysLoad`) tools stay eager either way; `off` tools are never in the
 * catalog.
 */
export const CONNECTOR_DEFER_TOKEN_THRESHOLD = 5_000;
export const CONNECTOR_DEFER_TOOL_THRESHOLD = 10;

export interface CatalogToolDefinition {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
  replay: "safe" | "unsafe";
}

/**
 * Fixed screen meta-tools. Their definitions never change with the catalog, so
 * they can stay in the frozen top-level array while docs arrive as results.
 */
export function cuaMetaToolDefinitions(): CatalogToolDefinition[] {
  const dispatchParameters = compactInputSchema({
    type: "object",
    properties: {
      action: {
        type: "string",
        description: "Deferred screen action name from cua_help.",
      },
      machine: {
        type: "string",
        description: "Computer name from list_computers.",
      },
      args: {
        type: "object",
        description: "Arguments for the action, as cua_help shows.",
      },
    },
    required: ["action"],
    additionalProperties: false,
  });
  return [
    {
      name: CUA_HELP_TOOL,
      description:
        "Find screen actions and read the exact schema for one. Call with action to get its arguments, with query to search, or with neither to list the deferred actions.",
      inputSchema: compactInputSchema({
        type: "object",
        properties: {
          action: {
            type: "string",
            description: "Exact action name, e.g. scroll or cua_scroll.",
          },
          query: {
            type: "string",
            description: "Words to search screen actions.",
          },
        },
        additionalProperties: false,
      }),
      replay: "safe",
    },
    {
      name: CUA_OBSERVE_TOOL,
      description:
        "Run a read-only deferred screen action (see cua_help). Never changes the screen.",
      inputSchema: dispatchParameters,
      replay: "safe",
    },
    {
      name: CUA_ACT_TOOL,
      description:
        "Run a screen action that changes the computer (see cua_help). The call runs once; it is not repeated after a restart.",
      inputSchema: dispatchParameters,
      replay: "unsafe",
    },
  ];
}

/** Fixed connector meta-tools used when connector definitions are deferred. */
export function connectorMetaToolDefinitions(): CatalogToolDefinition[] {
  const dispatchParameters = compactInputSchema({
    type: "object",
    properties: {
      tool: {
        type: "string",
        description: "Catalog name from connector_search.",
      },
      args: {
        type: "object",
        description: "Arguments for the tool, as connector_describe shows.",
      },
    },
    required: ["tool"],
    additionalProperties: false,
  });
  return [
    {
      name: CONNECTOR_SEARCH_TOOL,
      description:
        "Search the deferred connector tools by words in the tool, server, description or argument names. Returns the best matches with required arguments.",
      inputSchema: compactInputSchema({
        type: "object",
        properties: {
          query: {
            type: "string",
            description: "Words to match tool, server, description or args.",
          },
          server: {
            type: "string",
            description: "Limit to one connector name.",
          },
          limit: {
            type: "number",
            description: "Maximum matches (default 5, up to 20).",
          },
        },
        required: ["query"],
        additionalProperties: false,
      }),
      replay: "safe",
    },
    {
      name: CONNECTOR_DESCRIBE_TOOL,
      description:
        "Read the exact schema and call shape for one connector tool found with connector_search.",
      inputSchema: compactInputSchema({
        type: "object",
        properties: {
          tool: {
            type: "string",
            description: "Catalog name from connector_search, e.g. linear__issue_list.",
          },
        },
        required: ["tool"],
        additionalProperties: false,
      }),
      replay: "safe",
    },
    {
      name: CONNECTOR_READ_TOOL,
      description:
        "Run a read-only connector tool (one marked read-only). Never changes remote data.",
      inputSchema: dispatchParameters,
      replay: "safe",
    },
    {
      name: CONNECTOR_CALL_TOOL,
      description:
        "Run a connector tool that changes data. Runs once; Ask tools wait for the owner's approval first.",
      inputSchema: dispatchParameters,
      replay: "unsafe",
    },
  ];
}

export const MAX_SEARCH_RESULTS = 20;
export const DEFAULT_SEARCH_RESULTS = 5;

export function isCuaCoreTool(wireName: string): boolean {
  return CUA_CORE_WIRE_NAMES.has(wireName);
}

export function catalogSchemaHash(schema: Record<string, unknown>): string {
  return sha256Hex(canonicalJson(schema)).slice(0, 16);
}

function descriptionOf(raw: string | undefined): string {
  return compactDescription(raw, MAX_MODEL_TOOL_DESCRIPTION_BYTES);
}

export function buildScreenCatalog(
  specs: readonly CatalogMachineToolInput[],
): CatalogTool[] {
  const tools: CatalogTool[] = [];
  for (const spec of specs) {
    if (spec.kind !== "screen") continue;
    tools.push({
      // Split variants of one wire action (e.g. cua_click__mbp / cua_click__win)
      // need distinct stable ids.
      id: `screen:${spec.name}`,
      source: "screen",
      modelName: spec.name,
      catalogName: spec.name,
      wireName: spec.wireName,
      description: descriptionOf(spec.description),
      inputSchema: spec.inputSchema,
      schemaHash: catalogSchemaHash(spec.inputSchema),
      readonly: spec.readonly,
      risk: spec.readonly ? "readonly" : "mutating",
      policy: "allow",
      alwaysLoad: isCuaCoreTool(spec.wireName),
      kind: spec.kind,
      availableOn: [...spec.availableOn].sort(),
      availableOnIds: [...spec.availableOnIds].sort(),
      disambiguated: spec.disambiguated,
    });
  }
  return tools.sort((a, b) => a.modelName.localeCompare(b.modelName));
}

export function buildConnectorCatalog(
  specs: readonly CatalogConnectorToolInput[],
): CatalogTool[] {
  const tools: CatalogTool[] = [];
  for (const spec of specs) {
    if (spec.policy === "off") continue;
    tools.push({
      id: `connector:${spec.connectorId}:${spec.wireName}`,
      source: "connector",
      modelName: spec.name,
      catalogName: spec.catalogName,
      wireName: spec.wireName,
      description: descriptionOf(spec.description),
      inputSchema: spec.inputSchema,
      schemaHash: catalogSchemaHash(spec.inputSchema),
      readonly: spec.readonly,
      risk: spec.readonly ? "readonly" : "mutating",
      policy: spec.policy,
      alwaysLoad: spec.alwaysLoad === true,
      kind: null,
      connectorId: spec.connectorId,
      connectorName: spec.connectorName,
    });
  }
  return tools.sort((a, b) => a.catalogName.localeCompare(b.catalogName));
}

export function buildToolCatalog(input: {
  machineTools?: readonly CatalogMachineToolInput[];
  connectorTools?: readonly CatalogConnectorToolInput[];
}): CatalogTool[] {
  return [
    ...buildScreenCatalog(input.machineTools ?? []),
    ...buildConnectorCatalog(input.connectorTools ?? []),
  ];
}

/** Rough token estimate used for the auto-deferral budget (4 bytes/token). */
export function estimateToolTokens(
  tools: readonly (Pick<CatalogTool, "modelName" | "description" | "inputSchema">)[],
): number {
  let bytes = 0;
  for (const tool of tools) {
    bytes += utf8ByteLength(
      JSON.stringify({
        name: tool.modelName,
        description: tool.description,
        inputSchema: tool.inputSchema,
      }),
    );
  }
  return Math.ceil(bytes / 4);
}

export interface CatalogExposure {
  eager: CatalogTool[];
  deferred: CatalogTool[];
  /** At least one `cua_*` tool is deferred, so the screen meta-tools are needed. */
  screenDeferred: boolean;
  /** Connector definitions crossed the auto threshold (or were pinned apart). */
  connectorsDeferred: boolean;
}

/**
 * Splits the catalog into eager and deferred definitions.
 *
 * - Native and non-screen machine tools are always eager.
 * - `cua_*` keeps the curated core eager and defers the long tail.
 * - Connector tools are eager while the enabled set is small, then deferred
 *   behind `connector_*` meta-tools, except for pinned `alwaysLoad` tools.
 */
export function selectCatalogExposure(
  catalog: readonly CatalogTool[],
  options: {
    coreWireNames?: ReadonlySet<string>;
    connectorTokenThreshold?: number;
    connectorToolThreshold?: number;
  } = {},
): CatalogExposure {
  const core = options.coreWireNames ?? CUA_CORE_WIRE_NAMES;
  const eager: CatalogTool[] = [];
  const deferred: CatalogTool[] = [];
  let screenDeferred = false;

  const connectors = catalog.filter((tool) => tool.source === "connector");
  const connectorTokens = estimateToolTokens(connectors);
  const connectorsDeferred =
    connectors.length > (options.connectorToolThreshold ?? CONNECTOR_DEFER_TOOL_THRESHOLD) ||
    connectorTokens > (options.connectorTokenThreshold ?? CONNECTOR_DEFER_TOKEN_THRESHOLD);

  for (const tool of catalog) {
    if (tool.source === "screen") {
      if (core.has(tool.wireName)) {
        eager.push(tool);
      } else {
        deferred.push(tool);
        screenDeferred = true;
      }
      continue;
    }
    if (tool.source === "connector") {
      if (!connectorsDeferred || tool.alwaysLoad) eager.push(tool);
      else deferred.push(tool);
      continue;
    }
    eager.push(tool);
  }

  const byName = (a: CatalogTool, b: CatalogTool) =>
    a.modelName.localeCompare(b.modelName);
  return {
    eager: eager.sort(byName),
    deferred: deferred.sort(byName),
    screenDeferred,
    connectorsDeferred,
  };
}

/** Required parameter names for compact search/help output. */
export function requiredParamNames(schema: Record<string, unknown>): string[] {
  const required = schema.required;
  if (!Array.isArray(required)) return [];
  return required.filter((entry): entry is string => typeof entry === "string").sort();
}

/** One-line catalog summary: name, required params and a short description. */
export function formatCatalogLine(tool: CatalogTool): string {
  const required = requiredParamNames(tool.inputSchema);
  const params = required.length > 0 ? ` (${required.join(", ")})` : "";
  const description = tool.description.replace(/\s+/g, " ").trim();
  const oneLine = truncateUtf8(description, 200);
  const flags: string[] = [
    tool.risk === "readonly" ? "read-only" : "changes data",
  ];
  if (tool.policy === "ask") flags.push("needs approval");
  const suffix = flags.length > 0 ? ` [${flags.join("; ")}]` : "";
  return `- ${tool.catalogName}${params}: ${oneLine}${suffix}`;
}

// ---------------------------------------------------------------------------
// BM25 search
// ---------------------------------------------------------------------------

const STOPWORDS = new Set([
  "a",
  "an",
  "and",
  "are",
  "as",
  "at",
  "be",
  "by",
  "for",
  "from",
  "in",
  "is",
  "it",
  "of",
  "on",
  "or",
  "that",
  "the",
  "this",
  "to",
  "with",
]);

const CJK_CHAR = /[\u3040-\u30ff\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff\uac00-\ud7af]/u;

function isCjkChar(char: string): boolean {
  return CJK_CHAR.test(char);
}

/**
 * Search tokens for names, descriptions and arguments.
 *
 * Runs of Unicode letters/numbers become lowercase tokens (so accented and
 * non-Latin names work). CJK text has no spaces, so each CJK character and
 * each adjacent bigram becomes a token: a short CJK query matches the same
 * character/bigram inside longer CJK text. Punctuation and stopwords produce
 * no tokens.
 */
export function tokenizeSearchText(input: string): string[] {
  const tokens: string[] = [];
  const runs = input.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
  for (const run of runs) {
    let latin = "";
    let cjk: string[] = [];
    const flushLatin = (): void => {
      if (latin.length > 0 && !STOPWORDS.has(latin)) tokens.push(latin);
      latin = "";
    };
    const flushCjk = (): void => {
      for (let index = 0; index < cjk.length; index += 1) {
        tokens.push(cjk[index]!);
        if (index + 1 < cjk.length) tokens.push(`${cjk[index]}${cjk[index + 1]}`);
      }
      cjk = [];
    };
    for (const char of Array.from(run)) {
      if (isCjkChar(char)) {
        flushLatin();
        cjk.push(char);
      } else {
        flushCjk();
        latin += char;
      }
    }
    flushLatin();
    flushCjk();
  }
  // Single ASCII letters are not useful terms, but a one-character CJK token
  // is meaningful (and already emitted above).
  return tokens.filter(
    (token) => isCjkChar(token) || token.length > 1,
  );
}

function schemaPropertyNames(schema: Record<string, unknown>): string[] {
  const properties = schema.properties;
  if (!properties || typeof properties !== "object" || Array.isArray(properties)) {
    return [];
  }
  return Object.keys(properties as Record<string, unknown>);
}

interface SearchDocument {
  tool: CatalogTool;
  /** Field text with a weight: higher weight counts for more term frequency. */
  fields: Array<{ text: string; weight: number }>;
}

function searchDocument(tool: CatalogTool): SearchDocument {
  return {
    tool,
    fields: [
      // Names, server and parameter names are the strongest signals.
      { text: `${tool.catalogName} ${tool.wireName} ${tool.modelName}`, weight: 3 },
      { text: tool.connectorName ?? "", weight: 2 },
      { text: schemaPropertyNames(tool.inputSchema).join(" "), weight: 2 },
      { text: tool.description, weight: 1 },
    ],
  };
}

/**
 * BM25 ranking (k1 = 1.2, b = 0.75) over names, server, parameter names and
 * descriptions. Enough for a few hundred connector tools; no index state is
 * kept, so the result is deterministic for a given catalog and query.
 */
export function searchCatalog(
  tools: readonly CatalogTool[],
  query: string,
  options: {
    server?: string | null;
    limit?: number;
  } = {},
): CatalogTool[] {
  const server = options.server?.trim().toLowerCase() || null;
  const candidates = server
    ? tools.filter(
        (tool) =>
          (tool.connectorName ?? "").toLowerCase() === server ||
          (tool.connectorId ?? "").toLowerCase() === server ||
          (tool.connectorName ?? "")
            .toLowerCase()
            .replace(/[^\p{L}\p{N}]+/gu, "_") === server,
      )
    : [...tools];
  const limit = Math.max(
    1,
    Math.min(MAX_SEARCH_RESULTS, Math.floor(options.limit ?? DEFAULT_SEARCH_RESULTS)),
  );
  const tokens = tokenizeSearchText(query);
  // A non-empty query with no usable words (punctuation, stopwords) is not a
  // match for the first N entries.
  if (tokens.length === 0) return [];

  const documents = candidates.map(searchDocument);
  const totalDocs = documents.length;
  if (totalDocs === 0) return [];

  // Term frequencies per document, and document frequencies per term.
  const termFreqs: Array<Map<string, number>> = [];
  const docLengths: number[] = [];
  const docFreq = new Map<string, number>();
  for (const document of documents) {
    const frequencies = new Map<string, number>();
    let length = 0;
    for (const field of document.fields) {
      for (const token of tokenizeSearchText(field.text)) {
        frequencies.set(token, (frequencies.get(token) ?? 0) + field.weight);
        length += field.weight;
      }
    }
    termFreqs.push(frequencies);
    docLengths.push(Math.max(1, length));
    for (const token of new Set(frequencies.keys())) {
      docFreq.set(token, (docFreq.get(token) ?? 0) + 1);
    }
  }
  const averageLength =
    docLengths.reduce((sum, value) => sum + value, 0) / Math.max(1, totalDocs);
  const k1 = 1.2;
  const b = 0.75;

  const scored = documents.map((document, index) => {
    const frequencies = termFreqs[index]!;
    const length = docLengths[index]!;
    let score = 0;
    for (const token of tokens) {
      const frequency = frequencies.get(token);
      if (!frequency) continue;
      const df = docFreq.get(token) ?? 0;
      const idf = Math.log(1 + (totalDocs - df + 0.5) / (df + 0.5));
      score +=
        idf *
        ((frequency * (k1 + 1)) / (frequency + k1 * (1 - b + b * (length / averageLength))));
    }
    return { tool: document.tool, score };
  });

  return scored
    .filter((entry) => entry.score > 0)
    .sort(
      (a, b) =>
        b.score - a.score || a.tool.catalogName.localeCompare(b.tool.catalogName),
    )
    .slice(0, limit)
    .map((entry) => entry.tool);
}

// ---------------------------------------------------------------------------
// Argument validation
// ---------------------------------------------------------------------------

export interface ToolArgumentError {
  path: string;
  keyword: string;
  message: string;
}

export type ToolArgumentCheck =
  | { ok: true }
  | { ok: false; errors: ToolArgumentError[] };

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Validates dispatcher arguments against the real hidden tool schema, with
 * readable error paths. MCP and driver schemas are untrusted, so a schema that
 * cannot be compiled is reported as an actionable error instead of throwing.
 */
export function checkToolArguments(
  schema: Record<string, unknown>,
  args: unknown,
): ToolArgumentCheck {
  let validator: ReturnType<typeof compile>;
  try {
    validator = compile(schema, { draft: "7", unresolvedRefs: "reject" });
  } catch (error) {
    return {
      ok: false,
      errors: [
        {
          path: "",
          keyword: "schema",
          message: `the tool schema could not be read (${
            error instanceof Error ? error.message : "invalid schema"
          })`,
        },
      ],
    };
  }
  if (validator.check(args)) return { ok: true };
  const errors = validator.errors(args).map((entry) => ({
    path: entry.path,
    keyword: entry.keyword,
    message: entry.message,
  }));
  return {
    ok: false,
    errors:
      errors.length > 0
        ? errors
        : [{ path: "", keyword: "value", message: "does not match the tool schema" }],
  };
}

function describeErrorPath(path: string): string {
  if (!path) return "args";
  const normalized = path
    .replace(/^\//, "")
    .split("/")
    .map((part) => part.replace(/~1/g, "/").replace(/~0/g, "~"));
  return `args.${normalized.join(".")}`;
}

export function formatArgumentErrors(
  toolName: string,
  check: Extract<ToolArgumentCheck, { ok: false }>,
  helpTool = CUA_HELP_TOOL,
): string {
  const parts = check.errors.slice(0, 3).map((entry) => {
    const where = describeErrorPath(entry.path);
    return `${where} ${entry.message} (${entry.keyword})`;
  });
  const more = check.errors.length > 3 ? ` (+${check.errors.length - 3} more)` : "";
  return (
    `Invalid args for '${toolName}': ${parts.join("; ")}${more}. ` +
    `Nothing ran. Call ${helpTool} to see the exact schema and an example.`
  );
}

export function formatJsonSchema(schema: Record<string, unknown>): string {
  try {
    return JSON.stringify(schema);
  } catch {
    return "{}";
  }
}

/**
 * Small edit-distance-free suggestion: candidates sharing a token or a prefix
 * with the typed name. The dispatcher uses it for unknown action/tool errors.
 */
export function suggestCatalogNames(
  tools: readonly CatalogTool[],
  query: string,
  limit = 5,
): string[] {
  const needle = query.trim().toLowerCase();
  if (!needle) return [];
  const tokens = tokenizeSearchText(needle);
  const scored: Array<{ name: string; score: number }> = [];
  for (const tool of tools) {
    const names = [tool.catalogName, tool.modelName, tool.wireName].map((name) =>
      name.toLowerCase(),
    );
    let score = 0;
    for (const name of names) {
      if (name === needle) score = Math.max(score, 100);
      else if (name.startsWith(needle) || needle.startsWith(name)) {
        score = Math.max(score, 60);
      } else if (name.includes(needle)) score = Math.max(score, 40);
      else {
        const nameTokens = tokenizeSearchText(name);
        const overlap = tokens.filter((token) =>
          nameTokens.some((candidate) => candidate.includes(token) || token.includes(candidate)),
        ).length;
        score = Math.max(score, overlap * 10);
      }
    }
    if (score > 0) scored.push({ name: tool.catalogName, score });
  }
  return scored
    .sort((a, b) => b.score - a.score || a.name.localeCompare(b.name))
    .slice(0, limit)
    .map((entry) => entry.name);
}

/** Namespaced connector name: `<server>__<tool>`, made safe for the model. */
export function connectorCatalogNameBase(serverName: string, toolName: string): string {
  const server =
    serverName
      .toLowerCase()
      .replace(/[^a-z0-9_-]+/g, "_")
      .replace(/^_+|_+$/g, "") || "connector";
  return `${server}__${toolName}`;
}

export function isPlainArgsObject(value: unknown): value is Record<string, unknown> {
  return isPlainObject(value);
}
