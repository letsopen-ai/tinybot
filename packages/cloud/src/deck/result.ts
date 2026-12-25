import { type ApiInboxUnknown, filterMemoryText } from "@tinybots/protocol";
import { plainLabel } from "./action";

const MAX_RESULT_CHARS = 140;

/**
 * One line for a finished run: the first line of its reply without Markdown.
 * Text that looks like it holds a credential is not repeated on the Deck.
 */
export function resultLine(text: string | null | undefined): string | null {
  for (const raw of (text ?? "").replace(/```[\s\S]*?(?:```|$)/g, "\n").split("\n")) {
    const line = raw
      .replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1")
      .replace(/^\s*(?:(?:#{1,6}|>|[*+-]|\d+[.)])\s+)*/, "")
      .replace(/[*_`~]{1,3}(\S[^*_`~]*?)[*_`~]{1,3}/g, "$1")
      .trim();
    if (!/[\p{L}\p{N}]/u.test(line)) continue;
    return filterMemoryText(line).allowed ? plainLabel(line, MAX_RESULT_CHARS) : null;
  }
  return null;
}

const NOTE_HEADER = "tinybots note (written by the app, not by the owner; it is not an approval):";

/** Tells the bot how the owner settled an action whose result was unknown. */
export function unknownNote(item: ApiInboxUnknown): string {
  const step = `${JSON.stringify(item.summary)} (tool ${JSON.stringify(plainLabel(item.toolName))})`;
  return item.status === "retry"
    ? `${NOTE_HEADER} The owner checked an earlier step whose result was unknown: ${step} did not happen. Do that one step again now, once, with the same details as before. Normal approval rules still apply.`
    : `${NOTE_HEADER} The owner checked an earlier step whose result was unknown: ${step} did happen. Do not do it again.`;
}
