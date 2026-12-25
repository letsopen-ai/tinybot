import { clampArtifactHeight } from "@tinybots/protocol";

/**
 * Messages an artifact frame may send. The frame runs model-written code, so
 * everything here is untrusted: anything that does not match exactly is dropped.
 */
export type ArtifactMessage =
  | { type: "ready" }
  | { type: "resize"; height: number }
  | { type: "suggestMessage"; text: string };

export const MAX_SUGGESTION_CHARS = 1500;

function hasOnlyKeys(value: object, keys: readonly string[]): boolean {
  const actual = Object.keys(value);
  return actual.length === keys.length && keys.every((key) => Object.hasOwn(value, key));
}

export function parseArtifactMessage(data: unknown): ArtifactMessage | null {
  if (typeof data !== "object" || data === null) return null;
  const message = data as Record<string, unknown>;
  if (message.type === "ready") return hasOnlyKeys(message, ["type"]) ? { type: "ready" } : null;
  if (message.type === "resize") {
    if (!hasOnlyKeys(message, ["type", "height"])) return null;
    if (typeof message.height !== "number" || !Number.isFinite(message.height)) return null;
    return { type: "resize", height: clampArtifactHeight(message.height) };
  }
  if (message.type === "suggestMessage") {
    if (!hasOnlyKeys(message, ["type", "text"]) || typeof message.text !== "string") return null;
    if (message.text.length > MAX_SUGGESTION_CHARS) return null;
    // Keep line breaks; drop other control and invisible direction characters.
    const text = message.text.replace(/(?![\n\t])[\p{Cc}\u200e\u200f\u202a-\u202e\u2066-\u2069]/gu, "").trim();
    return text ? { type: "suggestMessage", text } : null;
  }
  return null;
}

/** Allows `max` calls per rolling window; the rest are dropped. */
export function createRateLimiter(
  max: number,
  windowMs: number,
  now: () => number = Date.now,
): () => boolean {
  let calls: number[] = [];
  return () => {
    const at = now();
    calls = calls.filter((time) => at - time < windowMs);
    if (calls.length >= max) return false;
    calls.push(at);
    return true;
  };
}

/**
 * Puts suggestions in the composer without losing what the owner typed. A
 * later suggestion replaces the previous one, so an artifact cannot pile up text.
 */
export function createDraftSuggester(): (draft: string, text: string) => string {
  let typed = "";
  let filled: string | null = null;
  return (draft, text) => {
    if (draft !== filled) typed = draft.trimEnd();
    filled = typed ? `${typed}\n${text}` : text;
    return filled;
  };
}
