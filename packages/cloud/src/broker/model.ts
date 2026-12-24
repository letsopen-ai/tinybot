import type { Platform, ToolDescriptor, ToolKind } from "@tinybots/protocol";
import {
  MAX_TOOLS_PER_MACHINE,
  canonicalJson,
  truncateUtf8,
  utf8ByteLength,
} from "../hub/capabilities";
import {
  MAX_MODEL_TOOL_DESCRIPTION_BYTES,
  compactDescription,
  compactInputSchema,
} from "../tools/compact-schema";

/** A computer as seen by one bot at the start of a run. */
export interface BrokerMachine {
  id: string;
  name: string;
  platform: Platform;
  online: boolean;
  paused: boolean;
  lastSeen: number | null;
  tools: ToolDescriptor[];
  capabilities: {
    screen: boolean;
    fsRead: boolean;
    fsWrite: boolean;
    run: boolean;
    agentCodex: boolean;
    agentClaude: boolean;
    agentAntigravity: boolean;
    agentOpencode: boolean;
    agentPi: boolean;
  };
}

export interface AssembledMachineTool {
  /** Name exposed to the model. */
  name: string;
  /** Tool name sent to the node on the wire. */
  wireName: string;
  description: string;
  inputSchema: Record<string, unknown>;
  kind: ToolKind;
  readonly: boolean;
  /** Machine names where this exact definition exists. */
  availableOn: string[];
  /** Machine ids where this exact definition exists (rename-safe targeting). */
  availableOnIds: string[];
  /** True when this tool was split out because definitions differed. */
  disambiguated: boolean;
}

export interface FrozenBrokerMachine {
  id: string;
  name: string;
  platform: Platform;
  capabilities: BrokerMachine["capabilities"];
}

/** Frozen per-conversation machine metadata and model-facing tool specs. */
export interface FrozenBrokerPrefix {
  machines: FrozenBrokerMachine[];
  /** Every machine tool in the catalog, eager or deferred. */
  specs: AssembledMachineTool[];
  pinnedMachineId: string | null;
  /** True when the bot's saved setting is "No computer". */
  noComputer: boolean;
  /** Model-facing eager tool names, frozen for the whole conversation. */
  exposed?: string[];
  /** Screen tools reachable only through cua_help/cua_observe/cua_act. */
  deferred?: string[];
}

export const SCREEN_TOOL_PREFIX = "cua_";

const TOOL_NAME_PATTERN = /^[A-Za-z0-9._-]+$/;

export function toModelToolName(descriptor: ToolDescriptor): string {
  if (descriptor.kind === "screen") {
    return descriptor.def.name.startsWith(SCREEN_TOOL_PREFIX)
      ? descriptor.def.name
      : `${SCREEN_TOOL_PREFIX}${descriptor.def.name}`;
  }
  return descriptor.def.name;
}

/**
 * Defensive bounds on tool definitions reported by computers (the Hub already
 * sanitizes them; this keeps the broker safe when called directly).
 */
export function sanitizeToolsForBroker(input: readonly unknown[]): ToolDescriptor[] {
  const out: ToolDescriptor[] = [];
  const seen = new Set<string>();
  for (const raw of input.slice(0, MAX_TOOLS_PER_MACHINE)) {
    if (!raw || typeof raw !== "object") continue;
    const entry = raw as Partial<ToolDescriptor> & { def?: unknown };
    if (!entry.def || typeof entry.def !== "object") continue;
    const def = entry.def as {
      name?: unknown;
      description?: unknown;
      inputSchema?: unknown;
    };
    if (
      typeof def.name !== "string" ||
      def.name.length === 0 ||
      def.name.length > 128 ||
      !TOOL_NAME_PATTERN.test(def.name)
    ) {
      continue;
    }
    if (seen.has(def.name)) continue;
    if (
      !def.inputSchema ||
      typeof def.inputSchema !== "object" ||
      Array.isArray(def.inputSchema)
    ) {
      continue;
    }
    if (entry.kind !== "screen" && entry.kind !== "fs" && entry.kind !== "run" && entry.kind !== "agent") {
      continue;
    }
    if (typeof entry.readonly !== "boolean") continue;
    const description =
      typeof def.description === "string"
        ? truncateUtf8(def.description, 1024)
        : "";
    seen.add(def.name);
    out.push({
      def: {
        name: def.name,
        ...(description.length > 0 ? { description } : {}),
        inputSchema: def.inputSchema as Record<string, unknown>,
      },
      kind: entry.kind,
      readonly: entry.readonly,
    });
  }
  return out;
}

function cloneSchema(schema: Record<string, unknown>): Record<string, unknown> {
  try {
    return JSON.parse(JSON.stringify(schema)) as Record<string, unknown>;
  } catch {
    return { type: "object", properties: {} };
  }
}

/**
 * Adds a `machine: string` property without mutating the reported schema and
 * without any enum of machine names (so the definition is stable).
 */
export function injectMachineParameter(
  rawInputSchema: Record<string, unknown>,
  machinesHint: string,
): Record<string, unknown> {
  const base = cloneSchema(rawInputSchema);
  const existingProps =
    base.properties && typeof base.properties === "object" && !Array.isArray(base.properties)
      ? { ...(base.properties as Record<string, unknown>) }
      : {};
  existingProps.machine = {
    type: "string",
    description: `Computer to run on: ${machinesHint}.`,
  };
  const withMachine = {
    ...base,
    type: typeof base.type === "string" ? base.type : "object",
    properties: existingProps,
  };
  return compactInputSchema(withMachine);
}

function definitionKey(descriptor: ToolDescriptor): string {
  return canonicalJson({
    description: compactDescription(
      descriptor.def.description ?? "",
      MAX_MODEL_TOOL_DESCRIPTION_BYTES,
    ),
    inputSchema: compactInputSchema(descriptor.def.inputSchema),
    kind: descriptor.kind,
    readonly: descriptor.readonly,
  });
}

export const MODEL_TOOL_NAME_MAX = 64;

function cleanModelName(name: string): string {
  const cleaned = name.replace(/[^a-zA-Z0-9_-]+/g, "_").replace(/^_+|_+$/g, "");
  return cleaned.length > 0 ? cleaned : "tool";
}

function shortHash(text: string): string {
  let hash = 2166136261;
  for (let index = 0; index < text.length; index += 1) {
    hash ^= text.charCodeAt(index);
    hash = Math.imul(hash, 16777619);
  }
  return (hash >>> 0).toString(16).padStart(8, "0");
}

export function fitModelToolName(name: string, max = MODEL_TOOL_NAME_MAX): string {
  const cleaned = cleanModelName(name);
  if (cleaned.length <= max) return cleaned;
  const hash = shortHash(name);
  const room = Math.max(1, max - hash.length - 1);
  const head = cleaned.slice(0, room).replace(/_+$/g, "") || "t";
  return `${head}_${hash}`;
}

function uniqueModelToolName(
  base: string,
  reserved: ReadonlySet<string>,
  used: Set<string>,
): string {
  let candidate = fitModelToolName(base);
  let suffix = 2;
  while (reserved.has(candidate) || used.has(candidate)) {
    candidate = fitModelToolName(`${base}_${suffix}`);
    suffix += 1;
  }
  return candidate;
}

/**
 * Builds the model-facing union of tools from every computer the bot may use.
 *
 * Rule for differing definitions: identical definitions across computers are
 * merged into one tool (annotated with the computers where it exists when it
 * is not on all of them). If two computers report the same tool name with
 * different descriptions/schemas, each distinct definition is exposed as its
 * own tool named `<name>__<computers>` so both stay usable.
 *
 * Bot-owned tool names are reserved and never replaced: a computer tool with a
 * colliding name is exposed as `computer_<name>`.
 */
export function assembleMachineTools(input: {
  machines: readonly BrokerMachine[];
  reservedNames: ReadonlySet<string>;
}): AssembledMachineTool[] {
  const { machines, reservedNames } = input;
  const orderedMachines = [...machines].sort((a, b) =>
    a.name.localeCompare(b.name) || a.id.localeCompare(b.id),
  );
  const allMachineNames = orderedMachines.map((machine) => machine.name);
  const used = new Set<string>();
  const assembled: AssembledMachineTool[] = [];

  // model name -> definition key -> { descriptor, machines[] }
  const groups = new Map<
    string,
    Map<string, { descriptor: ToolDescriptor; machines: BrokerMachine[] }>
  >();

  for (const machine of orderedMachines) {
    const preparedTools = [...machine.tools.slice(0, MAX_TOOLS_PER_MACHINE)]
      .map((descriptor) => ({
        descriptor,
        modelName: toModelToolName(descriptor),
        key: definitionKey(descriptor),
      }))
      .sort(
        (a, b) =>
          a.modelName.localeCompare(b.modelName) || a.key.localeCompare(b.key),
      );
    for (const { descriptor, modelName, key } of preparedTools) {
      let byDefinition = groups.get(modelName);
      if (!byDefinition) {
        byDefinition = new Map();
        groups.set(modelName, byDefinition);
      }
      const existing = byDefinition.get(key);
      if (existing) {
        existing.machines.push(machine);
      } else {
        byDefinition.set(key, { descriptor, machines: [machine] });
      }
    }
  }

  for (const [modelName, byDefinition] of groups.entries()) {
    const split = byDefinition.size > 1;

    for (const { descriptor, machines: owners } of byDefinition.values()) {
      const availableOn = Array.from(new Set(owners.map((m) => m.name))).sort();
      const availableOnIds = Array.from(new Set(owners.map((m) => m.id))).sort();
      let desiredName = split ? `${modelName}__${availableOn.join("_")}` : modelName;
      if (
        reservedNames.has(fitModelToolName(desiredName)) ||
        (!split && reservedNames.has(fitModelToolName(modelName)))
      ) {
        desiredName = `computer_${desiredName}`;
      }
      const exposedName = uniqueModelToolName(desiredName, reservedNames, used);
      used.add(exposedName);

      const isPartial = availableOn.length < allMachineNames.length;
      const onlySuffix = isPartial ? ` (only: ${availableOn.join(", ")})` : "";
      const suffixBytes = utf8ByteLength(onlySuffix);
      const budget = Math.max(0, MAX_MODEL_TOOL_DESCRIPTION_BYTES - suffixBytes);
      const rawDescription = descriptor.def.description ?? "";
      let description = `${compactDescription(rawDescription, budget)}${onlySuffix}`;
      if (utf8ByteLength(description) > MAX_MODEL_TOOL_DESCRIPTION_BYTES) {
        description = truncateUtf8(description, MAX_MODEL_TOOL_DESCRIPTION_BYTES);
      }

      assembled.push({
        name: exposedName,
        wireName: descriptor.def.name,
        description,
        // Always inject the optional target so a `machine` argument from the
        // model/settings is accepted even with one computer (node schemas use
        // `additionalProperties: false`), and targeting stays explicit.
        inputSchema: injectMachineParameter(
          descriptor.def.inputSchema,
          allMachineNames.length > 0 ? allMachineNames.join(", ") : "none",
        ),
        kind: descriptor.kind,
        readonly: descriptor.readonly,
        availableOn,
        availableOnIds,
        disambiguated: split,
      });
    }
  }

  assembled.sort((a, b) => a.name.localeCompare(b.name));
  return assembled;
}

export function capabilityLabels(capabilities: BrokerMachine["capabilities"]): string[] {
  const labels: string[] = [];
  if (capabilities.screen) labels.push("screen");
  if (capabilities.fsRead || capabilities.fsWrite) {
    labels.push(capabilities.fsWrite ? "file read/write" : "file read");
  }
  if (capabilities.run) labels.push("commands");
  if (capabilities.agentCodex) labels.push("codex");
  if (capabilities.agentClaude) labels.push("claude");
  if (capabilities.agentAntigravity) labels.push("antigravity");
  if (capabilities.agentOpencode) labels.push("opencode");
  if (capabilities.agentPi) labels.push("pi");
  return labels;
}

export function platformLabel(platform: Platform): string {
  if (platform === "macos") return "macOS";
  if (platform === "windows") return "Windows";
  return "Linux";
}

export function formatLastSeen(lastSeen: number | null, now: number): string {
  if (lastSeen === null) return "never online";
  const minutes = Math.max(0, Math.round((now - lastSeen) / 60_000));
  if (minutes < 1) return "last online just now";
  if (minutes < 60) return `last online ${minutes}m ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 48) return `last online ${hours}h ago`;
  return `last online ${Math.round(hours / 24)}d ago`;
}
