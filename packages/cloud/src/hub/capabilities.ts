import type { ToolDescriptor } from "@tinybot/protocol";
import type { SqlDatabase } from "./schema";

/**
 * v7 §9.2 untrusted tool-list bounds. Reported tools come from desktop nodes,
 * so the Hub treats names/descriptions as untrusted input.
 */
export const MAX_TOOLS_PER_MACHINE = 100;
export const MAX_TOOL_DESCRIPTION_BYTES = 1024;

export const THEME_COLORS = ["mint-deep", "apricot", "citron", "honey"] as const;
export type ThemeColor = (typeof THEME_COLORS)[number];

export interface MachineCapabilities {
  screen: boolean;
  fsRead: boolean;
  fsWrite: boolean;
  run: boolean;
  agentCodex: boolean;
  agentClaude: boolean;
}

export interface SanitizedToolSet {
  tools: ToolDescriptor[];
  inputCount: number;
  droppedCount: number;
  truncatedDescriptionCount: number;
}

export interface StoredToolSet extends SanitizedToolSet {
  hash: string;
  createdAt: number;
  created: boolean;
}

/**
 * RPC-boundary-safe shapes for Durable Object methods. Cloudflare's TS RPC
 * serializability checker rejects Zod loose-object catchall `unknown` fields,
 * so HubDO methods expose this shallow JSON-safe view of stored tools.
 */
export type RpcJsonValue = string | number | boolean | null | string[] | number[] | boolean[];

export interface RpcToolDescriptor {
  def: {
    name: string;
    description?: string;
    inputSchema: { [key: string]: RpcJsonValue };
  };
  kind: ToolDescriptor["kind"];
  readonly: boolean;
}

export interface RpcStoredToolSet {
  hash: string;
  tools: RpcToolDescriptor[];
  inputCount: number;
  droppedCount: number;
  truncatedDescriptionCount: number;
  createdAt: number;
  created: boolean;
}

const utf8Encoder = new TextEncoder();
const utf8Decoder = new TextDecoder("utf-8", { fatal: false });

const STRIPPED_TOOL_FIELDS = new Set(["outputSchema", "annotations", "$schema"]);

export function utf8ByteLength(input: string): number {
  return utf8Encoder.encode(input).length;
}

export function truncateUtf8(input: string, maxBytes: number): string {
  const encoded = utf8Encoder.encode(input);
  if (encoded.length <= maxBytes) {
    return input;
  }
  if (maxBytes <= 0) {
    return "";
  }
  if (maxBytes <= 3) {
    return utf8Decoder.decode(encoded.slice(0, maxBytes));
  }
  // Reserve 3 bytes for the UTF-8 ellipsis "…".
  let end = maxBytes - 3;
  while (end > 0 && (encoded[end]! & 0xc0) === 0x80) {
    end -= 1;
  }
  return `${utf8Decoder.decode(encoded.slice(0, end)).trimEnd()}…`;
}

function sanitizeToolDescriptor(
  input: ToolDescriptor,
  maxDescriptionBytes: number,
): { tool: ToolDescriptor; truncated: boolean } {
  const rawDef = input.def as unknown as Record<string, unknown>;
  const def: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(rawDef)) {
    if (STRIPPED_TOOL_FIELDS.has(key)) {
      continue;
    }
    if (key === "description") {
      continue;
    }
    def[key] = value;
  }

  const rawDescription = typeof rawDef.description === "string" ? rawDef.description : "";
  const truncated = utf8ByteLength(rawDescription) > maxDescriptionBytes;
  const description = truncated
    ? truncateUtf8(rawDescription, maxDescriptionBytes)
    : rawDescription;
  if (rawDescription.length > 0 || rawDef.description !== undefined) {
    def.description = description;
  }

  return {
    tool: {
      def: def as unknown as ToolDescriptor["def"],
      kind: input.kind,
      readonly: input.readonly,
    },
    truncated,
  };
}

/**
 * Enforces v7 §9.2 bounds on untrusted node-reported tools:
 * - caps the list at ≤ 100 tools (dropping extras instead of rejecting status)
 * - truncates descriptions to ≤ 1,024 UTF-8 bytes
 * - strips MCP `outputSchema` / `annotations` metadata the model does not use
 */
export function sanitizeReportedTools(
  tools: readonly ToolDescriptor[],
  maxTools = MAX_TOOLS_PER_MACHINE,
  maxDescriptionBytes = MAX_TOOL_DESCRIPTION_BYTES,
): SanitizedToolSet {
  const safeMaxTools = Math.max(0, Math.floor(maxTools));
  const safeMaxDescriptionBytes = Math.max(0, Math.floor(maxDescriptionBytes));
  const kept = tools.slice(0, safeMaxTools);
  let truncatedDescriptionCount = 0;

  const sanitized = kept.map((input) => {
    const { tool, truncated } = sanitizeToolDescriptor(input, safeMaxDescriptionBytes);
    if (truncated) {
      truncatedDescriptionCount += 1;
    }
    return tool;
  });

  return {
    tools: sanitized,
    inputCount: tools.length,
    droppedCount: Math.max(0, tools.length - safeMaxTools),
    truncatedDescriptionCount,
  };
}

interface ToolSetRow extends Record<string, SqlStorageValue> {
  hash: string;
  tools_json: string;
  created_at: number;
}

export function getToolSet(sql: SqlDatabase, hash: string): StoredToolSet | null {
  const rows = sql
    .exec<ToolSetRow>("SELECT hash, tools_json, created_at FROM tool_sets WHERE hash = ?", hash)
    .toArray();
  const row = rows[0];
  if (!row) {
    return null;
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(row.tools_json);
  } catch {
    parsed = [];
  }
  const tools = Array.isArray(parsed) ? (parsed as ToolDescriptor[]) : [];
  return {
    hash: row.hash,
    tools,
    inputCount: tools.length,
    droppedCount: 0,
    truncatedDescriptionCount: 0,
    createdAt: row.created_at,
    created: false,
  };
}

/**
 * Content-addressed cache write (v7 §6.2–§6.3): machines reporting the same
 * tool list share one `tool_sets` row keyed by hash.
 */
export function upsertToolSet(
  sql: SqlDatabase,
  hash: string,
  tools: readonly ToolDescriptor[],
  options: { now?: () => number; maxTools?: number; maxDescriptionBytes?: number } = {},
): StoredToolSet {
  if (typeof hash !== "string" || hash.trim().length === 0) {
    throw new Error("tool set hash must be a non-empty string");
  }
  const sanitized = sanitizeReportedTools(
    tools,
    options.maxTools ?? MAX_TOOLS_PER_MACHINE,
    options.maxDescriptionBytes ?? MAX_TOOL_DESCRIPTION_BYTES,
  );
  const now = options.now ?? (() => Date.now());
  const createdAt = now();
  const existing = sql
    .exec<{
      hash: string;
      created_at: number;
    }>("SELECT hash, created_at FROM tool_sets WHERE hash = ?", hash)
    .toArray()[0];

  const toolsJson = JSON.stringify(sanitized.tools);
  if (existing) {
    sql.exec("UPDATE tool_sets SET tools_json = ? WHERE hash = ?", toolsJson, hash);
  } else {
    sql.exec(
      "INSERT INTO tool_sets (hash, tools_json, created_at) VALUES (?, ?, ?)",
      hash,
      toolsJson,
      createdAt,
    );
  }

  return {
    hash,
    ...sanitized,
    createdAt: existing?.created_at ?? createdAt,
    created: !existing,
  };
}

export function countToolSets(sql: SqlDatabase): number {
  const rows = sql.exec<{ count: number }>("SELECT COUNT(*) AS count FROM tool_sets").toArray();
  return rows[0]?.count ?? 0;
}

export function emptyMachineCapabilities(): MachineCapabilities {
  return {
    screen: false,
    fsRead: false,
    fsWrite: false,
    run: false,
    agentCodex: false,
    agentClaude: false,
  };
}

/**
 * Single shared capability derivation used by both system-prompt assembly and
 * the Computers UI. Strictly derived from the cached reported tool list; the
 * Hub never stores a permission summary (v7 §6.2–§6.3).
 */
export function deriveMachineCapabilities(tools: readonly ToolDescriptor[]): MachineCapabilities {
  const names = new Set(tools.map((tool) => tool.def.name));
  return {
    screen: tools.some((tool) => tool.kind === "screen"),
    fsRead: names.has("fs_list") || names.has("fs_read"),
    fsWrite: names.has("fs_write"),
    run: names.has("run_exec"),
    agentCodex: names.has("agent_codex"),
    agentClaude: names.has("agent_claude"),
  };
}

export function deriveCapabilitiesFromToolSet(
  sql: SqlDatabase,
  toolsHash: string | null,
): MachineCapabilities {
  if (!toolsHash) {
    return emptyMachineCapabilities();
  }
  const stored = getToolSet(sql, toolsHash);
  return stored ? deriveMachineCapabilities(stored.tools) : emptyMachineCapabilities();
}
