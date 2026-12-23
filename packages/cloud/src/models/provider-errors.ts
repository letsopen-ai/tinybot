/**
 * Structured provider error capture and safe user-facing failure copy.
 *
 * Logs and messages may include an upstream error status, code and message,
 * but never API keys, bearer tokens or copied prompt text. Request bodies and
 * prompts are never logged here.
 */

export interface ProviderErrorDetails {
  /** Runtime provider id, for example chatgpt-legacy or openrouter. */
  provider: string;
  model: string;
  /** HTTP status from the upstream response, when one was received. */
  status: number | null;
  /** Upstream error code or type, when supplied. */
  code: string | null;
  /** Sanitised upstream message (no secrets or prompt content). */
  message: string;
  /** Upstream request/log correlation id, when supplied. */
  requestId: string | null;
}

export interface ProviderErrorEvent extends ProviderErrorDetails {
  /** Hub model connection kind, when known. */
  connectionKind?: string;
  /** Hub model connection record id, when known. */
  connectionId?: string;
}

const MAX_ERROR_MESSAGE_CHARS = 240;

/** Remove credentials and prompt-like quoted text from a provider message. */
export function sanitizeProviderErrorMessage(raw: string): string {
  let text = String(raw ?? "");
  text = text.replace(/<soul>[\s\S]*?<\/soul>/gi, "[persona omitted]");
  text = text.replace(/\bBearer\s+[A-Za-z0-9._~+/-]+=*/gi, "Bearer [redacted]");
  text = text.replace(/\beyJ[A-Za-z0-9_-]{6,}\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\b/g, "[redacted-token]");
  text = text.replace(/\bsk-[A-Za-z0-9_-]{6,}\b/g, "[redacted-key]");
  text = text.replace(/\b(?:gh[pousr]_|xox[baprs]-)[A-Za-z0-9-]{8,}\b/g, "[redacted-token]");
  text = text.replace(
    /\b(api[_-]?key|access[_-]?token|refresh[_-]?token|id[_-]?token|token|secret|password|authorization)\b\s*[:=]\s*["']?[^\s"',;]+/gi,
    "$1=[redacted]",
  );
  // Providers sometimes quote the input or a long value back in validation
  // errors. Keep short identifiers, omit long quoted spans.
  text = text.replace(/"([^"]{32,})"/g, '"[text omitted]"');
  text = text.replace(/'([^']{32,})'/g, "'[text omitted]'");
  text = text.replace(/“([^”]{32,})”/g, "“[text omitted]”");
  text = text.replace(/[\u0000-\u001f\u007f]+/g, " ");
  text = text.replace(/\s+/g, " ").trim();
  if (text.length > MAX_ERROR_MESSAGE_CHARS) {
    text = `${text.slice(0, MAX_ERROR_MESSAGE_CHARS - 1)}…`;
  }
  return text;
}

function nonEmptyString(value: unknown): string | null {
  if (typeof value === "string") {
    const trimmed = value.trim();
    return trimmed.length > 0 ? trimmed : null;
  }
  if (typeof value === "number" && Number.isFinite(value)) return String(value);
  return null;
}

/** Extract code and message from common upstream error envelopes. */
export function parseUpstreamErrorBody(raw: string): { code: string | null; message: string } {
  const trimmed = String(raw ?? "").trim();
  if (!trimmed) return { code: null, message: "" };
  try {
    const parsed = JSON.parse(trimmed) as unknown;
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      const root = parsed as Record<string, unknown>;
      const error = root.error;
      const err =
        error && typeof error === "object" && !Array.isArray(error)
          ? (error as Record<string, unknown>)
          : undefined;
      const detail =
        root.detail && typeof root.detail === "object" && !Array.isArray(root.detail)
          ? (root.detail as Record<string, unknown>)
          : undefined;
      const code =
        nonEmptyString(err?.code) ??
        nonEmptyString(err?.type) ??
        nonEmptyString(root.code) ??
        nonEmptyString(root.type) ??
        nonEmptyString(detail?.code);
      const message =
        nonEmptyString(err?.message) ??
        nonEmptyString(typeof error === "string" ? error : undefined) ??
        nonEmptyString(root.message) ??
        nonEmptyString(root.detail) ??
        nonEmptyString(root.description) ??
        trimmed;
      return { code, message };
    }
  } catch {
    // Plain-text upstream body.
  }
  return { code: null, message: trimmed };
}

/** Parse status and body details from a formatted provider error string. */
export function parseProviderErrorMessage(
  raw: string,
  statusHint: number | null = null,
): { status: number | null; code: string | null; message: string } {
  const text = String(raw ?? "").trim();
  if (!text) return { status: statusHint, code: null, message: "" };

  let status = statusHint;
  let remainder = text;
  const statusMatch = text.match(
    /^(?:(?:HTTP|status|provider)\s*)?(?:\(?(\d{3})\)?\s*[: -]\s*)/i,
  );
  if (statusMatch?.[1]) {
    const parsedStatus = Number(statusMatch[1]);
    if (Number.isInteger(parsedStatus) && parsedStatus >= 100 && parsedStatus <= 599) {
      status ??= parsedStatus;
      remainder = text.slice(statusMatch[0].length).trim();
    }
  } else {
    const inline = text.match(/\b(?:HTTP\s+|status\s+)(\d{3})\b/i);
    if (inline?.[1] && status === null) {
      const parsedStatus = Number(inline[1]);
      if (Number.isInteger(parsedStatus) && parsedStatus >= 100 && parsedStatus <= 599) {
        status = parsedStatus;
      }
    }
  }

  const body = parseUpstreamErrorBody(remainder);
  let code = body.code;
  const message = body.message || remainder;
  if (!code) {
    const codeMatch =
      text.match(/error code[:\s]+([A-Za-z0-9_.-]+)/i) ??
      text.match(/\((\d{4})\)/) ??
      text.match(/^(\d{4})\s*:/);
    if (codeMatch?.[1]) code = codeMatch[1];
  }
  return { status, code, message };
}

/** Human label for common providers. */
export function providerLabel(provider: string | undefined): string {
  const value = (provider ?? "").toLowerCase();
  if (value.includes("chatgpt") || value.includes("openai-codex")) return "ChatGPT";
  if (value.includes("opencode")) return "OpenCode Go";
  if (value.includes("openrouter")) return "OpenRouter";
  if (value.includes("gateway") || value.includes("cloudflare")) return "Cloudflare AI Gateway";
  if (value.includes("custom")) return "The custom endpoint";
  return "The model provider";
}

/** First request/log correlation header found on an upstream response. */
export function providerRequestIdFromHeaders(headers: Headers): string | null {
  for (const name of [
    "cf-aig-log-id",
    "openai-request-id",
    "x-request-id",
    "request-id",
    "cf-ray",
  ]) {
    const value = headers.get(name)?.trim();
    if (value) return value;
  }
  return null;
}

/**
 * Turn a provider failure into short, specific owner-facing copy. The
 * generic line is only the final fallback.
 */
export function providerFailureText(
  raw: string | undefined,
  structured?: ProviderErrorDetails | null,
): string {
  const rawText = (raw ?? "").trim();
  const parsed = parseProviderErrorMessage(rawText, structured?.status ?? null);
  const status = structured?.status ?? parsed.status;
  const code = structured?.code ?? parsed.code;
  const rawMessage = structured?.message ?? parsed.message;
  const message = sanitizeProviderErrorMessage(rawMessage);
  const haystack = `${rawText} ${code ?? ""} ${message}`.toLowerCase();
  const label = providerLabel(structured?.provider);

  if (!rawText && !structured && status === null) {
    return "The model could not complete the reply.";
  }
  if (
    status === 401 ||
    status === 403 ||
    /401|403|unauthor|invalid.{0,20}key|key.{0,20}reject|api key/.test(haystack)
  ) {
    return "The model connection rejected the key.";
  }
  if (
    /usage[_ -]?limit|usage_not_included|quota exceeded|insufficient_quota|out of budget|billing|subscription/.test(
      haystack,
    )
  ) {
    return `${label} says the usage limit is reached. Try again later.`;
  }
  if (
    status === 404 ||
    /404|model.{0,20}not found|unknown model|no such model|model_not_found/.test(haystack)
  ) {
    return "The model was not found on this connection.";
  }
  if (status === 429 || /429|rate.?limit|quota|too many requests/.test(haystack)) {
    return "The model provider rate-limited the request.";
  }
  if (
    status === 400 ||
    status === 422 ||
    /\b(400|422)\b/.test(haystack)
  ) {
    if (/model/.test(message.toLowerCase()) && /not|unknown|unsupported|invalid/.test(message.toLowerCase())) {
      return "The model was not found on this connection.";
    }
    const reason = message || "the request was rejected";
    return `${label} rejected the request (${status ?? 400}): ${reason}`;
  }
  if (
    (status !== null && status >= 500) ||
    /\b(500|502|503|504|520|524|525)\b|overloaded|service unavailable|temporarily unavailable|server.?error|internal.?error/.test(
      haystack,
    )
  ) {
    const shownStatus = status ?? 500;
    return message
      ? `${label} had a hiccup (${shownStatus}): ${message}`
      : `${label} had a hiccup (${shownStatus}). Try again.`;
  }
  if (/stream ended without|ended without|stream ended before|stream disconnected|cut short/.test(haystack)) {
    return "The model stopped mid-reply. Try again.";
  }
  if (/empty response|without any output|empty completion/.test(haystack)) {
    return "The model returned an empty reply. Try again.";
  }
  if (/provider finish_reason|finish_reason/.test(haystack)) {
    return "The model provider stopped the reply early. Try again.";
  }
  if (/timeout|timed out|network|fetch failed|unreachable|connection/.test(haystack)) {
    return "The model connection could not be reached.";
  }
  return "The model could not complete the reply.";
}
