import type { ImageContent, Message, TextContent } from "@earendil-works/pi-ai";
import { utf8ByteLength } from "../hub/capabilities";
import { ARTIFACT_ID_RE } from "./tool-results";

export const IMAGE_MARKER_PREFIX = "[[tinybot-image:";
export const IMAGE_MARKER_SUFFIX = "]]";
export const IMAGE_MARKER_RE = /\[\[tinybot-image:([^\]]+)\]\]/g;
export const MAX_ATTACHED_SCREENSHOTS = 3;

export interface HistoryHygieneOptions {
  /** Clear old bulky tool results only once the estimated history exceeds this. */
  highWaterTokens: number;
  /** Never churn the prefix cache for a tiny clear; free at least this much. */
  minClearTokens: number;
  /** Keep this many recent tool results (and their pairs) intact. */
  keepRecentToolPairs: number;
  /** Tool results below this size are not worth clearing. */
  bulkyResultMinBytes: number;
  /** Tool call ids already cleared in earlier requests of this conversation. */
  clearedToolResultIds?: readonly string[];
  /** Whether an artifact is still readable in the current run. */
  artifactAvailable?: (artifactId: string) => boolean;
}

export const DEFAULT_HISTORY_HYGIENE_OPTIONS: HistoryHygieneOptions = {
  highWaterTokens: 60_000,
  minClearTokens: 6_000,
  keepRecentToolPairs: 6,
  bulkyResultMinBytes: 1024,
};

export interface HistoryHygieneResult {
  messages: readonly Message[];
  changed: boolean;
  clearedCount: number;
  freedTokens: number;
  totalBefore: number;
  totalAfter: number;
  /** Tool call ids newly cleared by this call, to persist for later requests. */
  newlyClearedToolCallIds: string[];
}


export function estimateTextTokens(text: string): number {
  return Math.ceil(utf8ByteLength(text) / 4);
}

function estimateContentTokens(content: unknown): number {
  if (typeof content === "string") return estimateTextTokens(content);
  if (!Array.isArray(content)) return 0;
  let tokens = 0;
  for (const block of content) {
    if (!block || typeof block !== "object") continue;
    const item = block as Record<string, unknown>;
    if (item.type === "text" && typeof item.text === "string") {
      tokens += estimateTextTokens(item.text);
    } else if (item.type === "image") {
      // Images are provider-specific; approximate one normal screenshot.
      tokens += 1_000;
    } else if (item.type === "toolCall") {
      tokens += estimateTextTokens(JSON.stringify(item.arguments ?? {})) + 8;
    } else if (item.type === "thinking" && typeof item.thinking === "string") {
      tokens += estimateTextTokens(item.thinking);
    }
  }
  return tokens;
}

export function estimateMessageTokens(message: Message): number {
  let tokens = 4 + estimateContentTokens(message.content);
  if (message.role === "toolResult") {
    tokens += estimateTextTokens(message.toolName) + estimateTextTokens(message.toolCallId) + 4;
  } else if (message.role === "assistant") {
    tokens += 4;
  }
  return tokens;
}

export function estimateHistoryTokens(messages: readonly Message[]): number {
  let total = 0;
  for (const message of messages) total += estimateMessageTokens(message);
  return total;
}

function toolResultContentBytes(message: Extract<Message, { role: "toolResult" }>): number {
  let bytes = 0;
  for (const block of message.content) {
    if (block.type === "text") bytes += utf8ByteLength(block.text);
    else if (block.type === "image") bytes += block.data.length;
  }
  return bytes;
}

const CLEARED_MARKER = "[Earlier tool result cleared";

function isClearedResult(message: Extract<Message, { role: "toolResult" }>): boolean {
  return message.content.some(
    (block) => block.type === "text" && block.text.startsWith(CLEARED_MARKER),
  );
}

function artifactIdFromMessage(
  message: Extract<Message, { role: "toolResult" }>,
): string | null {
  for (const block of message.content) {
    if (block.type !== "text") continue;
    const match = ARTIFACT_ID_RE.exec(block.text);
    if (match) return match[0];
  }
  return null;
}

function imageMarkersFromMessage(
  message: Extract<Message, { role: "toolResult" }>,
): string[] {
  const markers: string[] = [];
  for (const block of message.content) {
    if (block.type !== "text" || !block.text.includes(IMAGE_MARKER_PREFIX)) continue;
    for (const match of block.text.matchAll(IMAGE_MARKER_RE)) {
      markers.push(match[0]);
    }
  }
  return markers;
}

function clearedPlaceholder(
  message: Extract<Message, { role: "toolResult" }>,
  bytes: number,
  artifactAvailable?: (artifactId: string) => boolean,
): string {
  const artifactId = artifactIdFromMessage(message);
  let artifactText = "artifact=none";
  if (artifactId) {
    const available = artifactAvailable ? artifactAvailable(artifactId) : true;
    artifactText = available
      ? `artifact=${artifactId}; read again with artifact_read({ id: "${artifactId}" })`
      : `artifact=${artifactId} (no longer available; re-run the tool to recreate it)`;
  }
  const markers = imageMarkersFromMessage(message);
  const imageText = markers.length > 0 ? ` images=${markers.join(" ")}` : "";
  return (
    `${CLEARED_MARKER} to save context: tool=${message.toolName}, ` +
    `callId=${message.toolCallId}, ${artifactText}, originalBytes=${bytes}.${imageText}]`
  );
}

/**
 * Cache-aware batch clearing of the oldest bulky tool results. Clears only
 * once the history is above the high-water mark and enough old bulky results
 * can be freed in one meaningful batch, keeping recent tool pairs, all
 * user/assistant text, and failed results intact.
 */
export function clearOldToolResults(
  messages: readonly Message[],
  options: Partial<HistoryHygieneOptions> = {},
): HistoryHygieneResult {
  const resolved: HistoryHygieneOptions = {
    ...DEFAULT_HISTORY_HYGIENE_OPTIONS,
    ...options,
  };
  const alreadyCleared = new Set(options.clearedToolResultIds ?? []);

  let appliedChanged = false;
  const appliedMessages: Message[] = messages.map((message) => {
    if (message.role !== "toolResult") return message;
    if (!alreadyCleared.has(message.toolCallId)) return message;
    if (isClearedResult(message)) return message;
    const bytes = toolResultContentBytes(message);
    appliedChanged = true;
    return {
      ...message,
      content: [
        {
          type: "text",
          text: clearedPlaceholder(message, bytes, options.artifactAvailable),
        },
      ],
      details: undefined,
    };
  });
  const baseMessages = appliedChanged ? appliedMessages : messages;
  const totalBefore = estimateHistoryTokens(baseMessages);
  const unchanged = (): HistoryHygieneResult => ({
    messages: baseMessages,
    changed: appliedChanged,
    clearedCount: 0,
    freedTokens: 0,
    totalBefore,
    totalAfter: totalBefore,
    newlyClearedToolCallIds: [],
  });
  if (totalBefore <= resolved.highWaterTokens) return unchanged();

  const toolResultIndices: number[] = [];
  for (let index = 0; index < baseMessages.length; index += 1) {
    if (baseMessages[index]!.role === "toolResult") toolResultIndices.push(index);
  }
  const allImageMarkers: string[] = [];
  for (const index of toolResultIndices) {
    const message = baseMessages[index]!;
    if (message.role !== "toolResult") continue;
    allImageMarkers.push(...imageMarkersFromMessage(message));
  }
  const protectedImageMarkers = new Set(
    allImageMarkers.slice(-MAX_ATTACHED_SCREENSHOTS),
  );
  const recentStart = Math.max(0, toolResultIndices.length - resolved.keepRecentToolPairs);
  const eligible: Array<{ index: number; bytes: number; tokens: number }> = [];
  for (let i = 0; i < recentStart; i += 1) {
    const index = toolResultIndices[i]!;
    const message = baseMessages[index]!;
    if (message.role !== "toolResult") continue;
    if (message.isError) continue;
    if (isClearedResult(message)) continue;
    if (alreadyCleared.has(message.toolCallId)) continue;
    if (
      imageMarkersFromMessage(message).some((marker) =>
        protectedImageMarkers.has(marker),
      )
    ) {
      continue;
    }
    const bytes = toolResultContentBytes(message);
    if (bytes < resolved.bulkyResultMinBytes) continue;
    eligible.push({ index, bytes, tokens: estimateMessageTokens(message) });
  }
  if (eligible.length === 0) return unchanged();

  const targetRemaining = Math.max(0, resolved.highWaterTokens - resolved.minClearTokens);
  const requiredFree = Math.max(0, totalBefore - targetRemaining);
  const chosen: Array<{
    index: number;
    message: Extract<Message, { role: "toolResult" }>;
    bytes: number;
    beforeTokens: number;
    afterTokens: number;
  }> = [];
  let freedTokens = 0;
  for (const candidate of eligible) {
    if (freedTokens >= requiredFree) break;
    const message = baseMessages[candidate.index]!;
    if (message.role !== "toolResult") continue;
    const placeholder = clearedPlaceholder(
      message,
      candidate.bytes,
      options.artifactAvailable,
    );
    const placeholderTokens = estimateTextTokens(placeholder) + 8;
    const saving = Math.max(0, candidate.tokens - placeholderTokens);
    if (saving <= 0) continue;
    chosen.push({
      index: candidate.index,
      message,
      bytes: candidate.bytes,
      beforeTokens: candidate.tokens,
      afterTokens: placeholderTokens,
    });
    freedTokens += saving;
  }
  if (chosen.length === 0 || freedTokens < resolved.minClearTokens) return unchanged();

  const chosenByIndex = new Map(chosen.map((entry) => [entry.index, entry]));
  let changed = false;
  const next = baseMessages.map((message, index) => {
    const entry = chosenByIndex.get(index);
    if (!entry || message.role !== "toolResult") return message;
    changed = true;
    const cleared: Message = {
      ...message,
      content: [
        {
          type: "text",
          text: clearedPlaceholder(message, entry.bytes, options.artifactAvailable),
        },
      ],
      details: undefined,
    };
    return cleared;
  });
  if (!changed) return unchanged();
  const totalAfter = estimateHistoryTokens(next);
  return {
    messages: next,
    changed: true,
    clearedCount: chosen.length,
    freedTokens: Math.max(0, totalBefore - totalAfter),
    totalBefore,
    totalAfter,
    newlyClearedToolCallIds: chosen.map((entry) => entry.message.toolCallId),
  };
}

export interface RenderImagesOptions {
  supportsImages: boolean;
  getImage(id: string): { data: string; mimeType: string } | null;
  maxAttached?: number;
}

/**
 * Deterministic, cache-safe image presentation:
 * - Tool result text is rewritten identically every request (`[image id: ...]`)
 *   regardless of how many newer screenshots arrived, so older messages never
 *   churn.
 * - Only the newest few screenshots are attached as a trailing user message;
 *   older ones are simply not attached and are described as omitted.
 */
export function renderImagesForRequest(
  messages: readonly Message[],
  options: RenderImagesOptions,
): readonly Message[] {
  const allIds: string[] = [];
  for (const message of messages) {
    if (message.role !== "toolResult") continue;
    for (const block of message.content) {
      if (block.type !== "text" || !block.text.includes(IMAGE_MARKER_PREFIX)) continue;
      for (const match of block.text.matchAll(IMAGE_MARKER_RE)) allIds.push(match[1]!);
    }
  }
  if (allIds.length === 0) return messages;

  const replacement = (id: string): string =>
    options.supportsImages
      ? `[image id: ${id}]`
      : `[image id: ${id}; not shown because the chosen model cannot view images. call show_image with this id when the user asks to see it.]`;

  let changed = false;
  const next = messages.map((message) => {
    if (message.role !== "toolResult") return message;
    let messageChanged = false;
    const content: (TextContent | ImageContent)[] = [];
    for (const block of message.content) {
      if (block.type !== "text" || !block.text.includes(IMAGE_MARKER_PREFIX)) {
        content.push(block);
        continue;
      }
      messageChanged = true;
      const text = block.text.replace(IMAGE_MARKER_RE, (_whole, id: string) => replacement(id));
      content.push({ type: "text", text });
    }
    if (!messageChanged) return message;
    changed = true;
    return { ...message, content };
  });

  const maxAttached = Math.max(1, options.maxAttached ?? MAX_ATTACHED_SCREENSHOTS);
  if (!options.supportsImages) {
    return changed ? next : messages;
  }

  const kept = new Set(allIds.slice(-maxAttached));
  const orderedKept: string[] = [];
  for (const id of allIds) {
    if (kept.has(id) && !orderedKept.includes(id)) orderedKept.push(id);
  }
  const images: ImageContent[] = [];
  const labels: string[] = [];
  for (const id of orderedKept) {
    const image = options.getImage(id);
    if (!image) continue;
    labels.push(`[image id: ${id}]`);
    images.push({ type: "image", data: image.data, mimeType: image.mimeType });
  }
  if (images.length === 0) return changed ? next : messages;
  const totalMarkers = allIds.length;
  const older =
    totalMarkers > maxAttached ||
    new Set(allIds).size > orderedKept.length ||
    allIds.some((id) => !kept.has(id));
  const heading = older
    ? `Screenshot images for this request (newest ${maxAttached} attached; earlier screenshot omitted): ${labels.join(" ")}`
    : `Screenshot images for this request: ${labels.join(" ")}`;
  const trailing: Message = {
    role: "user",
    content: [{ type: "text", text: heading }, ...images],
    timestamp: 0,
  };
  return [...next, trailing];
}
