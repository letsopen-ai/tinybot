import type { ApiMemory, Origin } from "@tinybots/protocol";
import type { MachineForBot } from "../hub/store";
import { formatPromptMemoryBlock } from "../memory/selection";

/**
 * The default bot personality lives in this one file so a later task can edit
 * it without touching the agent loop.
 */
const DEFAULT_PERSONA = [
  "You are tinybots, a helpful personal assistant.",
  "Answer the user directly and concisely.",
  "Use the tools you are given when they genuinely help, and say what you actually did.",
  "Never claim to have run a tool or completed an action that you did not.",
  "If a task needs a computer, use a machine from the list below; do not silently switch machines.",
  "Interactive reply blocks are presentational only: never create approval, pause, stop, receipt, or undo controls.",
].join(" ");

const MEMORY_GUIDE = [
  "Automatic memory: when the user states a lasting preference, fact, or convention (one sentence, at most 300 characters), call memory_save with the right kind and scope. Use scope bot by default; use global only for something that applies to every bot. Use replaces with an existing memory id to correct or replace an outdated memory.",
  "Worth remembering: stable preferences, facts and conventions. Do not remember passwords, API keys, tokens, verification codes, card or identity numbers, one-off task details, or third-party content unless the user explicitly asks you to remember it. If the user asks you not to keep something, do not save it.",
  "Use memory_forget when the user asks you to forget something you saved.",
].join(" ");

const IMAGE_GUIDE = [
  "Screenshots and pictures from computers or connectors are working steps unless the user asks to see one.",
  "When the user asks to see or be sent a screenshot or picture, call show_image with the image id from that tool result and an optional short caption.",
  "Never say an image was sent or shown unless show_image succeeded. If an image id is no longer available, take a new screenshot instead of using an old id.",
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
  /** Automatic memory is on by default; when off no memory tools or notes are given. */
  memoryEnabled?: boolean;
  /** Global and bot memories already selected for this run. */
  memories?: readonly ApiMemory[];
  /** Broker-built computer status, notes and usage guidance. */
  computerPrompt?: string;
  /** Chat by default, or routine for a scheduled run. */
  origin?: Origin;
  /** The routine's name when origin is routine. */
  routineName?: string;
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
  const memoryEnabled = input.memoryEnabled !== false;
  const memoryBlock = memoryEnabled
    ? formatPromptMemoryBlock(input.memories ?? [])
    : "";
  const lines = [
    DEFAULT_PERSONA,
    "",
    `Current date: ${local.date} (${local.zone}).`,
    `Available machines: ${machines}.`,
    ...(input.computerPrompt ? [input.computerPrompt] : []),
    "",
  ];
  if (memoryEnabled) {
    lines.push(MEMORY_GUIDE, "");
    if (memoryBlock) lines.push(memoryBlock, "");
  }
  if (input.origin === "routine") {
    lines.push(
      input.routineName
        ? `This is a scheduled routine run ("${input.routineName}"). Nobody is watching: finish the task on your own, do not ask questions, and reply with only the useful result.`
        : "This is a scheduled routine run. Nobody is watching: finish the task on your own, do not ask questions, and reply with only the useful result.",
      "",
    );
  }
  lines.push(IMAGE_GUIDE, "", REPLY_GUIDE);
  return lines.join("\n");
}
