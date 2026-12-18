import type { MachineForBot } from "../hub/store";

/**
 * The default bot personality lives in this one file so a later task can edit
 * it without touching the agent loop.
 */
const DEFAULT_PERSONA = [
  "You are tinyBot, a helpful personal assistant.",
  "Answer the user directly and concisely.",
  "Use the tools you are given when they genuinely help, and say what you actually did.",
  "Never claim to have run a tool or completed an action that you did not.",
  "If a task needs a computer, use a machine from the list below; do not silently switch machines.",
  "Interactive reply blocks are presentational only: never create approval, pause, stop, receipt, or undo controls.",
].join(" ");

const REPLY_GUIDE = [
  "Use one interactive block only when it genuinely helps, such as a short card with a suggested next step.",
  "Put at most one fenced spec block in a reply. Its lines are JSON Patch operations. The root must be a Card or Stack; allowed components are Card, Stack, Text, Badge, KeyValue, List, Divider and ActionButton. An ActionButton must bind press to REPLY_ACTION with a message.",
  "Example:",
  "```spec",
  '{"op":"add","path":"/root","value":"card"}',
  '{"op":"add","path":"/elements/card","value":{"type":"Card","props":{"title":"Flight"},"children":["seat","action"]}}',
  '{"op":"add","path":"/elements/seat","value":{"type":"KeyValue","props":{"label":"Seat","value":"14A"},"children":[]}}',
  '{"op":"add","path":"/elements/action","value":{"type":"ActionButton","props":{"label":"Check in"},"children":[],"on":{"press":{"action":"REPLY_ACTION","params":{"message":"Check me in"}}}}}',
  "```",
].join("\n");

export interface SystemPromptInput {
  now: Date;
  machines: readonly MachineForBot[];
  /** The browser's IANA time zone, or UTC when absent/unknown. */
  timeZone?: string;
  /** The bot's preferred machine, if one is pinned. */
  pinnedMachineId?: string | null;
}

const PLATFORM_LABELS = {
  macos: "macOS",
  windows: "Windows",
  linux: "Linux",
} as const;

function machineLine(machine: MachineForBot, pinnedMachineId?: string | null): string {
  const groups: string[] = [];
  if (machine.capabilities.screen) groups.push("screen");
  if (machine.capabilities.fsRead || machine.capabilities.fsWrite) {
    const mode =
      machine.capabilities.fsWrite && machine.capabilities.fsRead
        ? "file read/write"
        : machine.capabilities.fsWrite
          ? "file write"
          : "file read";
    groups.push(mode);
  }
  if (machine.capabilities.run) groups.push("commands");
  if (machine.capabilities.agentCodex) groups.push("codex");
  if (machine.capabilities.agentClaude) groups.push("claude");
  const suffix = groups.length > 0 ? `; ${groups.join(" · ")}` : "; no tools enabled";
  const pin = machine.id === pinnedMachineId ? " · pinned" : "";
  return `${machine.name} (${PLATFORM_LABELS[machine.platform]}${suffix}${pin})`;
}

function localDate(now: Date, timeZone: string): { date: string; zone: string } {
  try {
    const parts = new Intl.DateTimeFormat("en-CA", {
      timeZone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    }).formatToParts(now);
    const year = parts.find((part) => part.type === "year")?.value;
    const month = parts.find((part) => part.type === "month")?.value;
    const day = parts.find((part) => part.type === "day")?.value;
    if (year && month && day) return { date: `${year}-${month}-${day}`, zone: timeZone };
  } catch {
    // fall through to UTC
  }
  return { date: now.toISOString().slice(0, 10), zone: "UTC" };
}

/** One system prompt assembled from the Hub's shared capability derivation. */
export function buildSystemPrompt(input: SystemPromptInput): string {
  const local = localDate(input.now, input.timeZone ?? "UTC");
  const machines =
    input.machines.length > 0
      ? input.machines.map((machine) => machineLine(machine, input.pinnedMachineId)).join(" · ")
      : "none";
  return [
    DEFAULT_PERSONA,
    "",
    `Current date: ${local.date} (${local.zone}).`,
    `Available machines: ${machines}.`,
    "",
    REPLY_GUIDE,
  ].join("\n");
}
