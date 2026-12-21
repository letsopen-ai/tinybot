import type { ConnectorToolPolicy } from "@tinybots/protocol";
import {
  truncateUtf8,
  utf8ByteLength,
} from "../hub/capabilities";
import { fitModelToolName } from "../broker/model";
import {
  MAX_MODEL_TOOL_DESCRIPTION_BYTES,
  compactDescription,
  compactInputSchema,
} from "../tools/compact-schema";
import { connectorCatalogNameBase } from "../tools/catalog";

export const MAX_CONNECTOR_TOOLS = 100;
export const MAX_CONNECTOR_DESCRIPTION_BYTES = 1024;
export const MAX_CONNECTOR_SCHEMA_BYTES = 64 * 1024;
export const MAX_MODEL_TOOL_NAME = 64;
export const MODEL_TOOL_NAME_PATTERN = /^[a-zA-Z0-9_-]{1,64}$/;

export interface StoredConnectorTool {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
  readonly: boolean;
}

export interface ConnectorToolWithPolicy extends StoredConnectorTool {
  policy: ConnectorToolPolicy;
  /** Pinned by the user; stays eager even when the catalog defers connectors. */
  alwaysLoad?: boolean;
}

export interface ConnectorToolsForBot {
  connectorId: string;
  connectorName: string;
  tools: ConnectorToolWithPolicy[];
}

export interface FrozenConnectorPrefix {
  /** Every enabled connector tool (eager and deferred). */
  specs: AssembledConnectorTool[];
  connectorNames: string[];
  /** Eager model-facing names, frozen for the whole conversation. */
  exposed?: string[];
  /** Namespaced catalog names reachable through the connector meta-tools. */
  deferred?: string[];
}

export interface AssembledConnectorTool {
  connectorId: string;
  connectorName: string;
  wireName: string;
  /** Legacy model-facing name, used when this tool is eager. */
  name: string;
  /** Namespaced catalog name (`<server>__<tool>`), used for discovery dispatch. */
  catalogName: string;
  description: string;
  inputSchema: Record<string, unknown>;
  readonly: boolean;
  policy: ConnectorToolPolicy;
  alwaysLoad: boolean;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function cloneSchema(schema: Record<string, unknown>): Record<string, unknown> {
  try {
    const cloned = JSON.parse(JSON.stringify(schema)) as unknown;
    return isPlainObject(cloned) ? cloned : { type: "object", properties: {} };
  } catch {
    return { type: "object", properties: {} };
  }
}

/** Bounds the untrusted tools/list result: 100 tools, 1 KB descriptions. */
export function sanitizeConnectorTools(input: readonly unknown[]): StoredConnectorTool[] {
  const out: StoredConnectorTool[] = [];
  const seen = new Set<string>();
  for (const raw of input) {
    if (out.length >= MAX_CONNECTOR_TOOLS) break;
    if (!isPlainObject(raw)) continue;
    const name = raw.name;
    if (
      typeof name !== "string" ||
      name.length === 0 ||
      name.length > 128 ||
      !/^[A-Za-z0-9._-]+$/.test(name)
    ) {
      continue;
    }
    if (seen.has(name)) continue;
    let schema: Record<string, unknown> = { type: "object", properties: {} };
    if (isPlainObject(raw.inputSchema)) {
      try {
        if (utf8ByteLength(JSON.stringify(raw.inputSchema)) <= MAX_CONNECTOR_SCHEMA_BYTES) {
          schema = raw.inputSchema;
        }
      } catch {
        schema = { type: "object", properties: {} };
      }
    }
    const description =
      typeof raw.description === "string"
        ? truncateUtf8(raw.description, MAX_CONNECTOR_DESCRIPTION_BYTES)
        : "";
    const readonly = raw.readonly === true;
    seen.add(name);
    out.push({ name, description, inputSchema: cloneSchema(schema), readonly });
  }
  return out;
}

function uniqueConnectorToolName(
  base: string,
  reserved: ReadonlySet<string>,
  used: ReadonlySet<string>,
): string {
  let candidate = fitModelToolName(base, MAX_MODEL_TOOL_NAME);
  if (reserved.has(candidate) || used.has(candidate)) {
    candidate = fitModelToolName(`connector_${base}`, MAX_MODEL_TOOL_NAME);
  }
  let suffix = 2;
  while (reserved.has(candidate) || used.has(candidate)) {
    candidate = fitModelToolName(`${base}_${suffix}`, MAX_MODEL_TOOL_NAME);
    suffix += 1;
  }
  return candidate;
}

function uniqueConnectorCatalogName(
  base: string,
  reserved: ReadonlySet<string>,
  used: ReadonlySet<string>,
): string {
  let candidate = fitModelToolName(base, MAX_MODEL_TOOL_NAME);
  let suffix = 2;
  while (reserved.has(candidate) || used.has(candidate)) {
    candidate = fitModelToolName(`${base}_${suffix}`, MAX_MODEL_TOOL_NAME);
    suffix += 1;
  }
  return candidate;
}

/**
 * Builds model-facing connector tools next to the bot's own and computer
 * tools. Existing names are reserved and never replaced; collisions are
 * renamed to `connector_<name>` and then made unique.
 */
export function assembleConnectorTools(input: {
  connectors: readonly ConnectorToolsForBot[];
  reservedNames: ReadonlySet<string>;
}): AssembledConnectorTool[] {
  const used = new Set<string>();
  const usedCatalog = new Set<string>();
  const assembled: AssembledConnectorTool[] = [];
  const connectors = [...input.connectors].sort(
    (a, b) =>
      a.connectorName.localeCompare(b.connectorName) || a.connectorId.localeCompare(b.connectorId),
  );
  for (const connector of connectors) {
    const tools = [...connector.tools].sort((a, b) => a.name.localeCompare(b.name));
    for (const tool of tools) {
      if (tool.policy === "off") continue;
      const name = uniqueConnectorToolName(tool.name, input.reservedNames, used);
      used.add(name);
      const catalogName = uniqueConnectorCatalogName(
        connectorCatalogNameBase(connector.connectorName, tool.name),
        input.reservedNames,
        usedCatalog,
      );
      usedCatalog.add(catalogName);
      assembled.push({
        connectorId: connector.connectorId,
        connectorName: connector.connectorName,
        wireName: tool.name,
        name,
        catalogName,
        description: compactDescription(tool.description, MAX_MODEL_TOOL_DESCRIPTION_BYTES),
        inputSchema: compactInputSchema(cloneSchema(tool.inputSchema)),
        readonly: tool.readonly,
        policy: tool.policy,
        alwaysLoad: tool.alwaysLoad === true,
      });
    }
  }
  assembled.sort((a, b) => a.name.localeCompare(b.name));
  return assembled;
}

export function approvalArgsSummary(args: Record<string, unknown>): string {
  let text: string;
  try {
    text = JSON.stringify(args);
  } catch {
    text = "{}";
  }
  return utf8ByteLength(text) > 500 ? truncateUtf8(text, 500) : text;
}
