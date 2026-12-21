import type { McpToolDefinition, Platform, ToolDescriptor, ToolKind } from "@tinybots/protocol";

export const MAX_TOOLS_PER_MACHINE = 100;
export const MAX_DESCRIPTION_BYTES = 1024;
export const SCREEN_TOOL_PREFIX = "cua_";

const utf8Encoder = new TextEncoder();
const utf8Decoder = new TextDecoder("utf-8", { fatal: false });

export interface MachineToolView {
  id: string;
  name: string;
  platform: Platform;
  online: boolean;
  paused: boolean;
  lastSeen: number | null;
  tools: readonly ToolDescriptor[];
}

export interface AssembledTool {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
  kind: ToolKind;
  readonly: boolean;
  availableOn: string[];
  wireName: string;
  extra?: Record<string, unknown>;
}

export interface AssembleUnionOptions {
  defaultMachineName?: string | null;
  stripNonModelFields?: boolean;
  maxDescriptionBytes?: number;
  compactPropertyDescriptions?: boolean;
}

export type DispatchRewriteResult =
  | {
      ok: true;
      machineId: string;
      machineName: string;
      wireToolName: string;
      wireArguments: Record<string, unknown>;
      kind: ToolKind;
      readonly: boolean;
    }
  | {
      ok: false;
      code: "machine_required" | "unknown_machine" | "machine_offline" | "tool_unavailable" | "machine_paused";
      message: string;
      candidates?: string[];
      onlineMachines?: string[];
      lastSeen?: number | null;
    };

export function truncateUtf8(input: string, maxBytes: number): string {
  const encoded = utf8Encoder.encode(input);
  if (encoded.length <= maxBytes) {
    return input;
  }
  if (maxBytes <= 3) {
    return utf8Decoder.decode(encoded.slice(0, maxBytes));
  }
  // Reserve 3 bytes for UTF-8 ellipsis "…" (0xE2 0x80 0xA6).
  let end = maxBytes - 3;
  while (end > 0 && (encoded[end]! & 0xc0) === 0x80) {
    end -= 1;
  }
  return `${utf8Decoder.decode(encoded.slice(0, end)).trimEnd()}…`;
}

/**
 * Enforces v7 §9.2 untrusted tool-list caps:
 * - at most 100 tools per machine
 * - each tool description truncated to <= 1 KB (never rejecting legitimate upstream tools)
 */
export function sanitizeReportedTools(
  tools: readonly ToolDescriptor[],
  maxTools = MAX_TOOLS_PER_MACHINE,
  maxDescriptionBytes = MAX_DESCRIPTION_BYTES,
): { tools: ToolDescriptor[]; truncatedCount: number; droppedCount: number } {
  const droppedCount = Math.max(0, tools.length - maxTools);
  let truncatedCount = 0;

  const sanitized = tools.slice(0, maxTools).map((entry) => {
    const rawDesc = entry.def.description ?? "";
    const rawBytes = utf8Encoder.encode(rawDesc).length;
    const clampedDesc = rawBytes > maxDescriptionBytes ? truncateUtf8(rawDesc, maxDescriptionBytes) : rawDesc;
    if (rawBytes > maxDescriptionBytes) {
      truncatedCount += 1;
    }
    return {
      ...entry,
      def: {
        ...entry.def,
        description: clampedDesc,
      },
    };
  });

  return { tools: sanitized, truncatedCount, droppedCount };
}

export function toModelToolName(descriptor: ToolDescriptor): string {
  if (descriptor.kind === "screen") {
    return descriptor.def.name.startsWith(SCREEN_TOOL_PREFIX)
      ? descriptor.def.name
      : `${SCREEN_TOOL_PREFIX}${descriptor.def.name}`;
  }
  return descriptor.def.name;
}

function stripSchemaDescriptions(schema: unknown): unknown {
  if (Array.isArray(schema)) {
    return schema.map(stripSchemaDescriptions);
  }
  if (schema && typeof schema === "object") {
    const out: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(schema as Record<string, unknown>)) {
      if (key === "description" || key === "examples" || key === "$comment") {
        continue;
      }
      out[key] = stripSchemaDescriptions(value);
    }
    return out;
  }
  return schema;
}

function injectMachineParameter(
  rawInputSchema: Record<string, unknown>,
  requireMachine: boolean,
  compactPropertyDescriptions: boolean,
): Record<string, unknown> {
  const base = compactPropertyDescriptions
    ? (stripSchemaDescriptions(rawInputSchema) as Record<string, unknown>)
    : structuredClone(rawInputSchema);

  const existingProps =
    base.properties && typeof base.properties === "object" && !Array.isArray(base.properties)
      ? ({ ...(base.properties as Record<string, unknown>) } as Record<string, unknown>)
      : {};

  // v7 §6.3: inject `machine: string` WITHOUT a dynamic enum so online/offline
  // transitions never invalidate the model's prompt cache.
  existingProps.machine = compactPropertyDescriptions
    ? { type: "string" }
    : {
        type: "string",
        description: "Target machine short name from Available machines.",
      };

  const existingRequired = Array.isArray(base.required)
    ? (base.required.filter((item): item is string => typeof item === "string") as string[])
    : [];

  const requiredSet = new Set(existingRequired);
  if (requireMachine) {
    requiredSet.add("machine");
  }

  const result: Record<string, unknown> = {
    ...base,
    type: base.type ?? "object",
    properties: existingProps,
  };
  if (requiredSet.size > 0) {
    result.required = Array.from(requiredSet);
  }
  return result;
}

/**
 * Assembles the deduplicated union tool list across all active machines allowed
 * for a bot (v7 §6.3).
 */
export function assembleUnionTools(
  machines: readonly MachineToolView[],
  options: AssembleUnionOptions = {},
): AssembledTool[] {
  const defaultMachineName = options.defaultMachineName ?? null;
  const stripNonModelFields = options.stripNonModelFields ?? true;
  const maxDescriptionBytes = options.maxDescriptionBytes ?? MAX_DESCRIPTION_BYTES;
  const compactPropertyDescriptions = options.compactPropertyDescriptions ?? false;

  const allMachineNames = machines.map((m) => m.name).sort();
  const requireMachine = machines.length > 1 && !defaultMachineName;

  type Candidate = {
    machine: MachineToolView;
    descriptor: ToolDescriptor;
  };
  const byModelName = new Map<string, Candidate[]>();

  for (const machine of machines) {
    for (const descriptor of machine.tools) {
      const modelName = toModelToolName(descriptor);
      const list = byModelName.get(modelName) ?? [];
      list.push({ machine, descriptor });
      byModelName.set(modelName, list);
    }
  }

  const assembled: AssembledTool[] = [];

  for (const [modelName, candidates] of byModelName.entries()) {
    // Conflict resolution (v7 §6.3):
    // 1. Prefer bot's default machine if present.
    // 2. Otherwise prefer most recently reported machine (highest lastSeen).
    const chosen = [...candidates].sort((a, b) => {
      const aDefault = defaultMachineName !== null && a.machine.name === defaultMachineName ? 1 : 0;
      const bDefault = defaultMachineName !== null && b.machine.name === defaultMachineName ? 1 : 0;
      if (aDefault !== bDefault) {
        return bDefault - aDefault;
      }
      const aSeen = a.machine.lastSeen ?? 0;
      const bSeen = b.machine.lastSeen ?? 0;
      if (aSeen !== bSeen) {
        return bSeen - aSeen;
      }
      return a.machine.name.localeCompare(b.machine.name);
    })[0]!;

    const availableOn = Array.from(new Set(candidates.map((c) => c.machine.name))).sort();
    const isPartial = availableOn.length < allMachineNames.length;
    const onlySuffix = isPartial ? ` (only: ${availableOn.join(", ")})` : "";

    const rawDescription = chosen.descriptor.def.description ?? "";
    const suffixBytes = utf8Encoder.encode(onlySuffix).length;
    const descBudget = Math.max(0, maxDescriptionBytes - suffixBytes);
    const boundedBase =
      utf8Encoder.encode(rawDescription).length > descBudget
        ? truncateUtf8(rawDescription, descBudget)
        : rawDescription;
    const finalDescription = `${boundedBase}${onlySuffix}`;

    const inputSchema = injectMachineParameter(
      chosen.descriptor.def.inputSchema,
      requireMachine,
      compactPropertyDescriptions,
    );

    const extra: Record<string, unknown> = {};
    if (!stripNonModelFields) {
      for (const [key, value] of Object.entries(chosen.descriptor.def as McpToolDefinition & Record<string, unknown>)) {
        if (key !== "name" && key !== "description" && key !== "inputSchema") {
          extra[key] = value;
        }
      }
    }

    assembled.push({
      name: modelName,
      description: finalDescription,
      inputSchema,
      kind: chosen.descriptor.kind,
      readonly: chosen.descriptor.readonly,
      availableOn,
      wireName: chosen.descriptor.def.name,
      ...(Object.keys(extra).length > 0 ? { extra } : {}),
    });
  }

  return assembled;
}

/**
 * Strips `cua_` prefix and `machine` argument, validates online/paused/tool
 * availability, and returns the exact node dispatch payload (v7 §6.3, §6.7, §6.8).
 */
export function rewriteToolCallForNode(
  piToolName: string,
  rawArgs: Record<string, unknown>,
  allowedMachines: readonly MachineToolView[],
  defaultMachineName?: string | null,
): DispatchRewriteResult {
  const onlineMachines = allowedMachines.filter((m) => m.online).map((m) => m.name).sort();
  const explicitMachine =
    typeof rawArgs.machine === "string" && rawArgs.machine.trim().length > 0 ? rawArgs.machine.trim() : null;

  let targetName = explicitMachine;
  if (!targetName) {
    if (allowedMachines.length === 1) {
      targetName = allowedMachines[0]!.name;
    } else if (defaultMachineName) {
      targetName = defaultMachineName;
    } else {
      return {
        ok: false,
        code: "machine_required",
        message: `Parameter 'machine' is required. Candidates: ${allowedMachines.map((m) => m.name).sort().join(", ")}`,
        candidates: allowedMachines.map((m) => m.name).sort(),
        onlineMachines,
      };
    }
  }

  const target = allowedMachines.find((m) => m.name === targetName);
  if (!target) {
    return {
      ok: false,
      code: "unknown_machine",
      message: `Unknown machine '${targetName}'. Available: ${allowedMachines.map((m) => m.name).sort().join(", ")}`,
      candidates: allowedMachines.map((m) => m.name).sort(),
      onlineMachines,
    };
  }

  if (!target.online) {
    const onlineText = onlineMachines.length > 0 ? onlineMachines.join(", ") : "none";
    return {
      ok: false,
      code: "machine_offline",
      message: `'${target.name}' is offline; online: ${onlineText}`,
      onlineMachines,
      lastSeen: target.lastSeen,
    };
  }

  if (target.paused) {
    return {
      ok: false,
      code: "machine_paused",
      message: `'${target.name}' is currently paused locally by the user`,
      onlineMachines,
    };
  }

  // Match either screen (`cua_<name>`) or native (`<name>`).
  const matched = target.tools.find((tool) => toModelToolName(tool) === piToolName);
  if (!matched) {
    return {
      ok: false,
      code: "tool_unavailable",
      message: `Tool '${piToolName}' is not available on machine '${target.name}'`,
      onlineMachines,
    };
  }

  // Strip `machine` from arguments before forwarding unchanged MCP tools/call.
  const wireArguments: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(rawArgs)) {
    if (key !== "machine") {
      wireArguments[key] = value;
    }
  }

  return {
    ok: true,
    machineId: target.id,
    machineName: target.name,
    wireToolName: matched.def.name,
    wireArguments,
    kind: matched.kind,
    readonly: matched.readonly,
  };
}

/**
 * Shared derivation function for both the Bot system prompt and Connections UI (v7 §6.3).
 * Derives open capability labels solely from the cached `tool_sets` entries.
 */
export function deriveMachineCapabilities(tools: readonly ToolDescriptor[]): string[] {
  const labels: string[] = [];
  if (tools.some((t) => t.kind === "screen")) {
    labels.push("screen");
  }
  const fsTools = tools.filter((t) => t.kind === "fs");
  if (fsTools.length > 0) {
    const hasWrite = fsTools.some((t) => t.def.name === "fs_write" || !t.readonly);
    labels.push(hasWrite ? "file read/write" : "file read");
  }
  if (tools.some((t) => t.kind === "run")) {
    labels.push("commands");
  }
  const agentTools = tools.filter((t) => t.kind === "agent").map((t) => t.def.name);
  if (agentTools.includes("agent_codex")) {
    labels.push("codex");
  }
  if (agentTools.includes("agent_claude")) {
    labels.push("claude");
  }
  return labels;
}

function platformDisplayName(platform: Platform): string {
  switch (platform) {
    case "macos":
      return "macOS";
    case "windows":
      return "Windows";
    case "linux":
      return "Linux";
  }
}

export function formatMachineStatusLine(machine: MachineToolView, nowMs = Date.now()): string {
  const caps = deriveMachineCapabilities(machine.tools);
  const capSummary = caps.length > 0 ? caps.join(" · ") : "no tools open";
  if (machine.online) {
    const stateLabel = machine.paused ? "online, paused" : "online";
    return `\`${machine.name}\` (${platformDisplayName(machine.platform)}, ${stateLabel}; ${capSummary})`;
  }
  const agoMin = machine.lastSeen ? Math.max(0, Math.round((nowMs - machine.lastSeen) / 60_000)) : null;
  const lastSeenStr = agoMin === null ? "never online" : `last online ${agoMin}m ago`;
  return `\`${machine.name}\` (${platformDisplayName(machine.platform)}, offline, ${lastSeenStr}; ${capSummary})`;
}

export function formatAvailableMachinesPrompt(
  machines: readonly MachineToolView[],
  defaultMachineName?: string | null,
  nowMs = Date.now(),
): string {
  const parts = machines.map((m) => formatMachineStatusLine(m, nowMs));
  if (defaultMachineName) {
    parts.push(`default \`${defaultMachineName}\``);
  }
  return `Available machines: ${parts.join(" · ")}`;
}

/**
 * Matches the exact two token estimators in `spikes/g-cua-macos/src/policy.rs`
 * and `docs/validation/g-cua-macos-report.md`:
 * - chars/4 (bytes/4 rough average)
 * - jsonBpeEstimate (identifier chunks + punctuation with 0.72x BPE merge discount)
 */
export function estimateSchemaTokens(serializedJson: string): {
  bytes: number;
  chars: number;
  charsPer4: number;
  jsonBpeEstimate: number;
} {
  const bytes = utf8Encoder.encode(serializedJson).length;
  const chars = serializedJson.length;
  const charsPer4 = Math.ceil(bytes / 4);
  let tokens = 0;
  let wordLen = 0;
  for (let i = 0; i < serializedJson.length; i += 1) {
    const code = serializedJson.charCodeAt(i);
    const isWord =
      (code >= 48 && code <= 57) || // 0-9
      (code >= 65 && code <= 90) || // A-Z
      (code >= 97 && code <= 122) || // a-z
      code === 95; // _
    if (isWord) {
      wordLen += 1;
    } else {
      if (wordLen > 0) {
        tokens += Math.ceil(wordLen / 4);
        wordLen = 0;
      }
      if (code !== 32 && code !== 9 && code !== 10 && code !== 13) {
        tokens += 1;
      }
    }
  }
  if (wordLen > 0) {
    tokens += Math.ceil(wordLen / 4);
  }
  const jsonBpeEstimate = Math.ceil((tokens * 72) / 100);
  return {
    bytes,
    chars,
    charsPer4,
    jsonBpeEstimate,
  };
}
