import { utf8ByteLength } from "../hub/capabilities";

/** Concise default result cap for machine/connector tool text. */
export const CONCISE_RESULT_MAX_BYTES = 8 * 1024;
/** Hard cap on the full output kept in a run-scoped artifact. */
export const FULL_RESULT_MAX_BYTES = 64 * 1024;
export const ARTIFACT_ID_RE = /\bart_[A-Za-z0-9_-]+\b/;

const encoder = new TextEncoder();
const decoder = new TextDecoder("utf-8", { fatal: false });

export function sliceUtf8Head(text: string, maxBytes: number): string {
  if (maxBytes <= 0) return "";
  const bytes = encoder.encode(text);
  if (bytes.length <= maxBytes) return text;
  let end = maxBytes;
  while (end > 0 && (bytes[end]! & 0xc0) === 0x80) end -= 1;
  return decoder.decode(bytes.slice(0, end));
}

export function sliceUtf8Tail(text: string, maxBytes: number): string {
  if (maxBytes <= 0) return "";
  const bytes = encoder.encode(text);
  if (bytes.length <= maxBytes) return text;
  let start = bytes.length - maxBytes;
  while (start < bytes.length && (bytes[start]! & 0xc0) === 0x80) start += 1;
  return decoder.decode(bytes.slice(start));
}

/**
 * Cap the artifact text to the existing 64 KiB budget while keeping both ends
 * so concise head+tail excerpts and artifact reads can see real input/output.
 */
export function capArtifactText(raw: string, maxBytes = FULL_RESULT_MAX_BYTES): string {
  const total = utf8ByteLength(raw);
  if (total <= maxBytes) return raw;
  const markerRoom = 96;
  const available = Math.max(0, maxBytes - markerRoom - 2);
  const headBudget = Math.floor(available * 0.7);
  const tailBudget = Math.max(0, available - headBudget);
  const head = sliceUtf8Head(raw, headBudget);
  const tail = sliceUtf8Tail(raw, tailBudget);
  const omitted = Math.max(0, total - utf8ByteLength(head) - utf8ByteLength(tail));
  return `${head}\n[... ${omitted} bytes omitted at the 64 KiB output cap ...]\n${tail}`;
}

export interface FormatToolTextOptions {
  maxConciseBytes?: number;
  maxFullBytes?: number;
  /** Persists the capped full output for this run and returns its artifact id. */
  registerArtifact?: (cappedText: string) => string | null;
}

function buildConcise(
  artifactText: string,
  artifactId: string,
  originalBytes: number,
  capped: boolean,
  maxBytes: number,
): string {
  const total = utf8ByteLength(artifactText);
  const makeHeader = (headBytes: number, tailBytes: number, omitted: number): string => {
    const capNote = capped
      ? ` Preserved up to the ${Math.round(FULL_RESULT_MAX_BYTES / 1024)} KiB cap.`
      : "";
    return (
      `[Output truncated.] Showing first ${headBytes} bytes and last ${tailBytes} bytes of ` +
      `${originalBytes}-byte output.${capNote} Full output saved as artifact ${artifactId} ` +
      `(${total} bytes); call artifact_read({ id: "${artifactId}", offset: ${headBytes}, ` +
      `limit: 4096 }) to read more. [${omitted} bytes omitted in the middle.]`
    );
  };

  // Estimate the header length, then shrink the retained ends if digits grow.
  let headBudget = Math.floor(maxBytes * 0.6);
  let tailBudget = Math.max(0, maxBytes - headBudget - 420);
  if (tailBudget < 0) {
    headBudget = Math.max(0, maxBytes - 520);
    tailBudget = 0;
  }

  let header = "";
  let headerBytes = 0;
  let head = "";
  let tail = "";
  for (let attempt = 0; attempt < 6; attempt += 1) {
    head = sliceUtf8Head(artifactText, Math.max(0, headBudget));
    tail = sliceUtf8Tail(artifactText, Math.max(0, tailBudget));
    const headBytes = utf8ByteLength(head);
    const tailBytes = utf8ByteLength(tail);
    const omitted = Math.max(0, total - headBytes - tailBytes);
    header = makeHeader(headBytes, tailBytes, omitted);
    headerBytes = utf8ByteLength(header);
    const omittedLine = `[... ${omitted} bytes omitted in the middle ...]`;
    const bodyTotal = headerBytes + headBytes + tailBytes + utf8ByteLength(omittedLine) + 4;
    if (bodyTotal <= maxBytes) {
      return `${header}\n${head}\n${omittedLine}\n${tail}`;
    }
    const over = bodyTotal - maxBytes + 8;
    const shrinkTail = Math.min(utf8ByteLength(tail), over);
    tailBudget = Math.max(0, utf8ByteLength(tail) - shrinkTail - 8);
    if (tailBudget === 0) {
      headBudget = Math.max(0, headBudget - Math.max(32, over));
      if (headBudget === 0) break;
    }
  }
  // Extreme fallback: bounded header + head prefix only.
  const fallbackHeader = makeHeader(0, 0, total);
  const remaining = Math.max(0, maxBytes - utf8ByteLength(fallbackHeader) - 1);
  return `${fallbackHeader}\n${sliceUtf8Head(
    artifactText,
    Math.max(0, remaining),
  )}`;
}

/**
 * Applies the concise 8 KiB result cap with clear head+tail truncation. When
 * the result overflows, the capped full output (up to 64 KiB) is registered as
 * a run-scoped artifact and the returned marker points the model to it.
 */
export function formatToolTextResult(
  raw: string,
  options: FormatToolTextOptions = {},
): string {
  const maxConcise = Math.max(512, options.maxConciseBytes ?? CONCISE_RESULT_MAX_BYTES);
  const maxFull = Math.max(512, options.maxFullBytes ?? FULL_RESULT_MAX_BYTES);
  const originalBytes = utf8ByteLength(raw);
  if (originalBytes <= maxConcise) return raw;

  const capped = capArtifactText(raw, maxFull);
  const artifactId = options.registerArtifact?.(capped) ?? null;
  if (!artifactId) {
    // Without artifact storage, still bound the text with a clear marker.
    const head = sliceUtf8Head(raw, Math.max(0, maxConcise - 240));
    const omitted = Math.max(0, originalBytes - utf8ByteLength(head));
    return (
      `[Output truncated.] Showing first ${utf8ByteLength(head)} bytes of ${originalBytes}-byte ` +
      `output. [${omitted} bytes omitted; full output was not saved.]\n${head}`
    );
  }
  return buildConcise(
    capped,
    artifactId,
    originalBytes,
    originalBytes > maxFull,
    maxConcise,
  );
}
