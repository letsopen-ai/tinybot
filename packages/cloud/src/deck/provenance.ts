/**
 * Code check that keeps a bot from saving text it copied from somewhere else.
 *
 * It compares what the bot wants to remember with what tools returned in the
 * same chat (web pages, files, command output, connector data). A long run of
 * the same words is refused unless the owner wrote those words too. It catches
 * copying, not paraphrase: that part is guidance in the system prompt.
 */

/** Eight words, or sixteen characters of a script written without spaces. */
const SPAN_WEIGHT = 16;
/** Shorter text is refused only when all of it was copied. */
const WHOLE_TEXT_WEIGHT = 6;

const TOKEN = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Thai}]|[\p{L}\p{N}\p{M}]+/gu;
const UNSPACED = /^[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Thai}]$/u;

function tokens(text: string): string[] {
  // NFKC and the tokenizer make case, punctuation, line breaks and full-width
  // letters irrelevant, so light reformatting does not hide a copy.
  return text.normalize("NFKC").toLowerCase().match(TOKEN) ?? [];
}

const weight = (token: string): number => (UNSPACED.test(token) ? 1 : 2);
const index = (text: string): string => ` ${tokens(text).join(" ")} `;

/** True when `text` repeats a long run from `untrusted` that `owner` never wrote. */
export function isCopiedText(
  text: string,
  untrusted: readonly string[],
  owner: readonly string[],
): boolean {
  const words = tokens(text);
  const total = words.reduce((sum, token) => sum + weight(token), 0);
  if (total < WHOLE_TEXT_WEIGHT) return false;
  const sources = untrusted.map(index);
  const written = owner.map(index);
  const copied = (span: string): boolean =>
    sources.some((source) => source.includes(span)) &&
    !written.some((source) => source.includes(span));
  if (total < SPAN_WEIGHT) return copied(` ${words.join(" ")} `);
  for (let start = 0; start < words.length; start += 1) {
    let end = start;
    let sum = 0;
    while (end < words.length && sum < SPAN_WEIGHT) sum += weight(words[end++]!);
    if (sum < SPAN_WEIGHT) return false;
    if (copied(` ${words.slice(start, end).join(" ")} `)) return true;
  }
  return false;
}

/** The lines of a new soul that the old one did not have. */
export function addedLines(previous: string, next: string): string[] {
  const before = new Set(previous.split("\n").map((line) => line.trim()));
  return next
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line.length > 0 && !before.has(line));
}
