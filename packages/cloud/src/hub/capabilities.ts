import { TOOL_KINDS, type ToolDescriptor } from "@tinybots/protocol";
import type { SqlDatabase } from "./schema";

/**
 * v7 §9.2 untrusted tool-list bounds. Reported tools come from desktop nodes,
 * so the Hub treats names/descriptions/schemas as untrusted input.
 */
export const MAX_TOOLS_PER_MACHINE = 100;
export const MAX_TOOL_DESCRIPTION_BYTES = 1024;
export const MAX_TOOL_NAME_CHARS = 128;
export const MAX_TOOL_INPUT_SCHEMA_BYTES = 64 * 1024;
/**
 * Keeps the serialized `tool_sets.tools_json` row comfortably below
 * Cloudflare DO SQLite's 2 MiB per-row limit.
 */
export const MAX_TOOL_SET_JSON_BYTES = 1024 * 1024;

const TOOL_NAME_PATTERN = /^[A-Za-z0-9._-]+$/;
const VALID_TOOL_KINDS: ReadonlySet<string> = new Set(TOOL_KINDS);

export const THEME_COLORS = ["mint-deep", "apricot", "citron", "honey", "blossom"] as const;
export type ThemeColor = (typeof THEME_COLORS)[number];

export interface MachineCapabilities {
  screen: boolean;
  fsRead: boolean;
  fsWrite: boolean;
  run: boolean;
  agentCodex: boolean;
  agentClaude: boolean;
  agentAntigravity: boolean;
  agentOpencode: boolean;
  agentPi: boolean;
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
    // Cut on a UTF-8 code-point boundary; never emit a replacement character.
    let end = maxBytes;
    while (end > 0 && end < encoded.length && (encoded[end]! & 0xc0) === 0x80) {
      end -= 1;
    }
    return utf8Decoder.decode(encoded.slice(0, end));
  }
  // Reserve 3 bytes for the UTF-8 ellipsis "…".
  let end = maxBytes - 3;
  while (end > 0 && (encoded[end]! & 0xc0) === 0x80) {
    end -= 1;
  }
  return `${utf8Decoder.decode(encoded.slice(0, end)).trimEnd()}…`;
}

const SHA256_K = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
]);

function rotr(value: number, bits: number): number {
  return (value >>> bits) | (value << (32 - bits));
}

/**
 * Synchronous SHA-256 hex digest. Used to content-address untrusted node tool
 * lists inside synchronous SQLite transactions without trusting node hashes.
 */
export function sha256Hex(input: string | Uint8Array): string {
  const data = typeof input === "string" ? utf8Encoder.encode(input) : input;
  const bitLength = data.length * 8;
  const paddedLength = Math.ceil((data.length + 9) / 64) * 64;
  const padded = new Uint8Array(paddedLength);
  padded.set(data);
  padded[data.length] = 0x80;
  const view = new DataView(padded.buffer);
  view.setUint32(paddedLength - 8, Math.floor(bitLength / 0x100000000), false);
  view.setUint32(paddedLength - 4, bitLength >>> 0, false);

  let h0 = 0x6a09e667;
  let h1 = 0xbb67ae85;
  let h2 = 0x3c6ef372;
  let h3 = 0xa54ff53a;
  let h4 = 0x510e527f;
  let h5 = 0x9b05688c;
  let h6 = 0x1f83d9ab;
  let h7 = 0x5be0cd19;
  const w = new Uint32Array(64);

  for (let offset = 0; offset < paddedLength; offset += 64) {
    for (let i = 0; i < 16; i += 1) {
      w[i] = view.getUint32(offset + i * 4, false);
    }
    for (let i = 16; i < 64; i += 1) {
      const s0 = rotr(w[i - 15]!, 7) ^ rotr(w[i - 15]!, 18) ^ (w[i - 15]! >>> 3);
      const s1 = rotr(w[i - 2]!, 17) ^ rotr(w[i - 2]!, 19) ^ (w[i - 2]! >>> 10);
      w[i] = (w[i - 16]! + s0 + w[i - 7]! + s1) >>> 0;
    }
    let a = h0;
    let b = h1;
    let c = h2;
    let d = h3;
    let e = h4;
    let f = h5;
    let g = h6;
    let h = h7;
    for (let i = 0; i < 64; i += 1) {
      const s1 = rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25);
      const ch = (e & f) ^ (~e & g);
      const temp1 = (h + s1 + ch + SHA256_K[i]! + w[i]!) >>> 0;
      const s0 = rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22);
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const temp2 = (s0 + maj) >>> 0;
      h = g;
      g = f;
      f = e;
      e = (d + temp1) >>> 0;
      d = c;
      c = b;
      b = a;
      a = (temp1 + temp2) >>> 0;
    }
    h0 = (h0 + a) >>> 0;
    h1 = (h1 + b) >>> 0;
    h2 = (h2 + c) >>> 0;
    h3 = (h3 + d) >>> 0;
    h4 = (h4 + e) >>> 0;
    h5 = (h5 + f) >>> 0;
    h6 = (h6 + g) >>> 0;
    h7 = (h7 + h) >>> 0;
  }

  return [h0, h1, h2, h3, h4, h5, h6, h7]
    .map((word) => word.toString(16).padStart(8, "0"))
    .join("");
}

/**
 * Deterministic JSON serialization with sorted object keys, used to compute a
 * canonical SHA-256 cache key for sanitized tools.
 */
export function canonicalJson(value: unknown): string {
  const ancestors = new WeakSet<object>();

  const walk = (item: unknown): string => {
    if (item === null) {
      return "null";
    }
    const type = typeof item;
    if (type === "string" || type === "boolean") {
      return JSON.stringify(item);
    }
    if (type === "number") {
      if (!Number.isFinite(item as number)) {
        throw new Error("non-finite number in canonical JSON");
      }
      return JSON.stringify(item);
    }
    if (type === "undefined" || type === "function" || type === "symbol" || type === "bigint") {
      throw new Error(`unsupported ${type} in canonical JSON`);
    }
    if (Array.isArray(item)) {
      if (ancestors.has(item)) {
        throw new Error("cyclic structure in canonical JSON");
      }
      ancestors.add(item);
      const encoded = item
        .map((entry) =>
          entry === undefined || typeof entry === "function" || typeof entry === "symbol"
            ? "null"
            : walk(entry),
        )
        .join(",");
      ancestors.delete(item);
      return `[${encoded}]`;
    }
    if (type === "object") {
      const obj = item as object;
      if (ancestors.has(obj)) {
        throw new Error("cyclic structure in canonical JSON");
      }
      ancestors.add(obj);
      const record = item as Record<string, unknown>;
      const keys = Object.keys(record)
        .filter((key) => {
          const val = record[key];
          return val !== undefined && typeof val !== "function" && typeof val !== "symbol";
        })
        .sort();
      const encoded = keys.map((key) => `${JSON.stringify(key)}:${walk(record[key])}`).join(",");
      ancestors.delete(obj);
      return `{${encoded}}`;
    }
    throw new Error(`unsupported ${type} in canonical JSON`);
  };

  return walk(value);
}

export function computeToolSetHash(tools: readonly ToolDescriptor[]): string {
  return sha256Hex(canonicalJson(tools));
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isValidToolName(name: unknown): name is string {
  return (
    typeof name === "string" &&
    name.length > 0 &&
    name.length <= MAX_TOOL_NAME_CHARS &&
    TOOL_NAME_PATTERN.test(name)
  );
}

interface SanitizedCandidate {
  tool: ToolDescriptor;
  truncated: boolean;
  encodedBytes: number;
}

function sanitizeToolCandidate(
  input: unknown,
  maxDescriptionBytes: number,
  maxSchemaBytes: number,
): SanitizedCandidate | null {
  if (!isPlainObject(input)) {
    return null;
  }
  const rawDef = input.def;
  if (!isPlainObject(rawDef)) {
    return null;
  }
  // Keep only known descriptor fields; anything else from the node is dropped.
  const kind = input.kind;
  if (typeof kind !== "string" || !VALID_TOOL_KINDS.has(kind)) {
    return null;
  }
  const readonly = input.readonly;
  if (typeof readonly !== "boolean") {
    return null;
  }
  const name = rawDef.name;
  if (!isValidToolName(name)) {
    return null;
  }
  const inputSchema = rawDef.inputSchema;
  if (!isPlainObject(inputSchema)) {
    return null;
  }

  let schemaJson: string;
  try {
    schemaJson = canonicalJson(inputSchema);
  } catch {
    return null;
  }
  if (utf8ByteLength(schemaJson) > maxSchemaBytes) {
    return null;
  }

  const rawDescription = rawDef.description;
  if (rawDescription !== undefined && typeof rawDescription !== "string") {
    return null;
  }
  const description =
    rawDescription === undefined
      ? undefined
      : utf8ByteLength(rawDescription) > maxDescriptionBytes
        ? truncateUtf8(rawDescription, maxDescriptionBytes)
        : rawDescription;
  const truncated = description !== undefined && description !== rawDescription;

  // Whitelist only known MCP Tool fields (name, optional description, inputSchema).
  const def: Record<string, unknown> = { name };
  if (description !== undefined) {
    def.description = description;
  }
  def.inputSchema = inputSchema;

  const tool = {
    def: def as unknown as ToolDescriptor["def"],
    kind: kind as ToolDescriptor["kind"],
    readonly,
  } satisfies ToolDescriptor;

  let encoded: string;
  try {
    encoded = JSON.stringify(tool);
  } catch {
    return null;
  }
  return { tool, truncated, encodedBytes: utf8ByteLength(encoded) };
}

/**
 * Enforces v7 §9.2 bounds on untrusted node-reported tools:
 * - caps the list at ≤ 100 tools
 * - drops malformed tools, invalid/overlong names, duplicate names, oversize
 *   per-tool input schemas, and tools that would exceed the total stored cap
 * - truncates descriptions to ≤ 1,024 UTF-8 bytes
 * - keeps only known `def` fields and strips `outputSchema` / `annotations`
 */
export function sanitizeReportedTools(
  tools: readonly ToolDescriptor[],
  maxTools = MAX_TOOLS_PER_MACHINE,
  maxDescriptionBytes = MAX_TOOL_DESCRIPTION_BYTES,
): SanitizedToolSet {
  const inputs: readonly unknown[] = Array.isArray(tools) ? tools : [];
  const safeMaxTools = Math.max(0, Math.floor(maxTools));
  const safeMaxDescriptionBytes = Math.max(0, Math.floor(maxDescriptionBytes));
  const kept: ToolDescriptor[] = [];
  const seenNames = new Set<string>();
  let usedBytes = 2; // closing/opening brackets of the JSON array
  let truncatedDescriptionCount = 0;

  for (const input of inputs) {
    if (kept.length >= safeMaxTools) {
      break;
    }
    const candidate = sanitizeToolCandidate(
      input,
      safeMaxDescriptionBytes,
      MAX_TOOL_INPUT_SCHEMA_BYTES,
    );
    if (!candidate) {
      continue;
    }
    const name = candidate.tool.def.name;
    if (seenNames.has(name)) {
      continue;
    }
    const additionalBytes = candidate.encodedBytes + (kept.length > 0 ? 1 : 0);
    if (usedBytes + additionalBytes > MAX_TOOL_SET_JSON_BYTES) {
      continue;
    }
    seenNames.add(name);
    kept.push(candidate.tool);
    usedBytes += additionalBytes;
    if (candidate.truncated) {
      truncatedDescriptionCount += 1;
    }
  }

  return {
    tools: kept,
    inputCount: inputs.length,
    droppedCount: Math.max(0, inputs.length - kept.length),
    truncatedDescriptionCount,
  };
}

interface ToolSetRow extends Record<string, SqlStorageValue> {
  hash: string;
  tools_json: string;
  created_at: number;
}

function parseToolsJson(toolsJson: string): ToolDescriptor[] {
  try {
    const parsed: unknown = JSON.parse(toolsJson);
    return Array.isArray(parsed) ? (parsed as ToolDescriptor[]) : [];
  } catch {
    return [];
  }
}

export function getToolSet(sql: SqlDatabase, hash: string): StoredToolSet | null {
  const rows = sql
    .exec<ToolSetRow>("SELECT hash, tools_json, created_at FROM tool_sets WHERE hash = ?", hash)
    .toArray();
  const row = rows[0];
  if (!row) {
    return null;
  }
  const tools = parseToolsJson(row.tools_json);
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
 * Content-addressed cache write (v7 §6.2–§6.3, §9.2): the Hub computes its own
 * SHA-256 over the canonical sanitized tool list. The node-provided hash is
 * untrusted and ignored for addressing. Existing rows are never updated.
 */
export function upsertToolSet(
  sql: SqlDatabase,
  reportedHash: string,
  tools: readonly ToolDescriptor[],
  options: { now?: () => number; maxTools?: number; maxDescriptionBytes?: number } = {},
): StoredToolSet {
  // The reported hash is deliberately ignored; only the Hub-computed hash is
  // trusted for cache addressing.
  void reportedHash;
  const sanitized = sanitizeReportedTools(
    tools,
    options.maxTools ?? MAX_TOOLS_PER_MACHINE,
    options.maxDescriptionBytes ?? MAX_TOOL_DESCRIPTION_BYTES,
  );
  const hash = computeToolSetHash(sanitized.tools);
  const now = options.now ?? (() => Date.now());
  const existing = sql
    .exec<{
      hash: string;
      tools_json: string;
      created_at: number;
    }>("SELECT hash, tools_json, created_at FROM tool_sets WHERE hash = ?", hash)
    .toArray()[0];

  if (existing) {
    return {
      hash,
      tools: parseToolsJson(existing.tools_json),
      inputCount: sanitized.inputCount,
      droppedCount: sanitized.droppedCount,
      truncatedDescriptionCount: sanitized.truncatedDescriptionCount,
      createdAt: existing.created_at,
      created: false,
    };
  }

  const createdAt = now();
  const toolsJson = JSON.stringify(sanitized.tools);
  sql.exec(
    "INSERT OR IGNORE INTO tool_sets (hash, tools_json, created_at) VALUES (?, ?, ?)",
    hash,
    toolsJson,
    createdAt,
  );
  const row = sql
    .exec<ToolSetRow>("SELECT hash, tools_json, created_at FROM tool_sets WHERE hash = ?", hash)
    .toArray()[0]!;
  return {
    hash: row.hash,
    tools: parseToolsJson(row.tools_json),
    inputCount: sanitized.inputCount,
    droppedCount: sanitized.droppedCount,
    truncatedDescriptionCount: sanitized.truncatedDescriptionCount,
    createdAt: row.created_at,
    created: true,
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
    agentAntigravity: false,
    agentOpencode: false,
    agentPi: false,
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
    agentAntigravity: names.has("agent_antigravity"),
    agentOpencode: names.has("agent_opencode"),
    agentPi: names.has("agent_pi"),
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
