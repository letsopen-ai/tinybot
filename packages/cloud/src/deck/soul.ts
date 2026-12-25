import { sha256Hex } from "../hub/capabilities";

export function soulHash(soul: string): string {
  return sha256Hex(soul);
}

const MAX_CHANGE_CHARS = 160;

/** One plain line for a soul change: the first new line, or what was dropped. */
export function soulChangeText(previous: string, next: string): string {
  const lines = (text: string) =>
    text
      .split("\n")
      .map((line) => line.replace(/^[\s#>*-]+/, "").trim())
      .filter((line) => line.length > 0);
  const before = lines(previous);
  const after = lines(next);
  const added = after.find((line) => !before.includes(line));
  const dropped = before.find((line) => !after.includes(line));
  const text = added ?? (dropped ? `No longer: ${dropped}` : "Tidied up my soul.");
  const chars = [...text];
  return chars.length > MAX_CHANGE_CHARS
    ? `${chars.slice(0, MAX_CHANGE_CHARS - 1).join("")}…`
    : text;
}
