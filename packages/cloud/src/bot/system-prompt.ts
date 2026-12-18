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

export interface SystemPromptInput {
  now: Date;
  machines: readonly MachineForBot[];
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

/** One system prompt assembled from the Hub's shared capability derivation. */
export function buildSystemPrompt(input: SystemPromptInput): string {
  const date = input.now.toISOString().slice(0, 10);
  const machines =
    input.machines.length > 0
      ? input.machines.map((machine) => machineLine(machine, input.pinnedMachineId)).join(" · ")
      : "none";
  return [
    DEFAULT_PERSONA,
    "",
    `Current date: ${date}.`,
    `Available machines: ${machines}.`,
  ].join("\n");
}
