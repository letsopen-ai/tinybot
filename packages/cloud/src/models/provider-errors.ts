/**
 * Structured provider error capture and safe user-facing failure copy.
 *
 * Logs may keep allowlisted fields (provider, model, status, a validated
 * upstream error code, a strict request id and a strongly redacted message).
 * User-facing copy never includes upstream message text.
 */

export interface ProviderErrorDetails {
  /** Runtime provider id, for example chatgpt-legacy or openrouter. */
  provider: string;
  model: string;
  /** HTTP status from the upstream response, when one was received. */
  status: number | null;
  /** Upstream error code or type, validated against a strict allowlist. */
  code: string | null;
  /** Sanitised upstream message, for logs only; never shown to users. */
  message: string;
  /** Upstream request/log correlation id, validated against a strict pattern. */
  requestId: string | null;
}

export interface ProviderErrorEvent extends ProviderErrorDetails {
  /** Hub model connection kind, when known. */
  connectionKind?: string;
  /** Hub model connection record id, when known. */
  connectionId?: string;
}

const MAX_ERROR_MESSAGE_CHARS = 240;
const PROVIDER_CODE_PATTERN = /^[a-z0-9_.-]{1,64}$/;
const REQUEST_ID_PATTERN = /^[A-Za-z0-9._:-]{1,128}$/;
const IDENTIFIER_PATTERN = /^[A-Za-z0-9._:/@+-]{1,160}$/;

/** Normalize a known upstream error code to the strict logging allowlist. */
export function safeProviderErrorCode(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const normalized = value.trim().toLowerCase();
  return PROVIDER_CODE_PATTERN.test(normalized) ? normalized : null;
}

/** Normalize a correlation/request id to a strict single-token pattern. */
export function safeProviderRequestId(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return REQUEST_ID_PATTERN.test(trimmed) ? trimmed : null;
}

/** Normalize provider/model/connection identifiers for structured logs. */
export function safeProviderIdentifier(value: unknown, fallback = "unknown"): string {
  if (typeof value !== "string") return fallback;
  const trimmed = value.trim();
  return IDENTIFIER_PATTERN.test(trimmed) ? trimmed : fallback;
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
      const rawCode =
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
      return { code: safeProviderErrorCode(rawCode), message };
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
    const inline = text.match(/^(?:HTTP\s+|status\s+)(\d{3})\b/i);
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
    code = safeProviderErrorCode(codeMatch?.[1]);
  }
  return { status, code, message };
}

/** Remove prompt echoes, including short prompts, content parts and tails. */
export function removePromptEcho(
  raw: string,
  fragments: readonly { text: string; partial?: boolean }[],
): string {
  const marker = "\uE000prompt-omitted\uE001";
  let text = raw;
  const sorted = [...fragments]
    .map((fragment) => ({
      text: fragment.text,
      partial: fragment.partial === true,
    }))
    .filter((fragment) => fragment.text.length > 0)
    .sort((a, b) => b.text.length - a.text.length);
  for (const fragment of sorted) {
    if (fragment.text.length === 0) continue;
    if (text.includes(fragment.text)) {
      text = text.replaceAll(fragment.text, marker);
    }
    if (fragment.partial && fragment.text.length >= 8) {
      // Catch partial echoes anywhere in the message, including tails of long
      // prompts. Walk the message (not the prompt) to keep this bounded.
      let out = "";
      for (let index = 0; index < text.length; ) {
        const window = text.slice(index, index + 8);
        if (
          window.length === 8 &&
          !window.startsWith(marker.slice(0, 3)) &&
          !window.includes("prompt-") &&
          fragment.text.includes(window)
        ) {
          out += marker;
          index += 8;
        } else {
          out += text[index] ?? "";
          index += 1;
        }
      }
      text = out;
    }
  }
  return text.split(marker).join("[prompt omitted]");
}

/** Strongly redact credentials from an upstream error message. */
export function sanitizeProviderErrorMessage(raw: string): string {
  let text = String(raw ?? "");
  text = text.replace(/<soul>[\s\S]*?<\/soul>/gi, "[persona omitted]");
  // Authorization headers, including Basic base64 and Bearer tokens.
  text = text.replace(
    /\b(authorization|proxy-authorization|x-api-key)\s*[:=]\s*(?:(?:basic|bearer)\s+)?[^\s,;"']+/gi,
    "$1=[redacted]",
  );
  text = text.replace(/\b(?:basic|bearer)\s+[A-Za-z0-9._~+/=-]{4,}/gi, "[redacted-auth]");
  // Named credentials, including "Invalid API key provided: VALUE".
  text = text.replace(
    /\b(api[\s_-]?key|apikey|access[\s_-]?token|refresh[\s_-]?token|id[\s_-]?token|token|secret|password|credential|signature)\b(?:\s+provided)?\s*[:=]\s*["']?[^\s"',;]+/gi,
    "$1=[redacted]",
  );
  text = text.replace(
    /\b(invalid\s+api[\s_-]?key|api[\s_-]?key|apikey)\s+provided\s*[:=]?\s*["']?[^\s"',;]+/gi,
    "api_key=[redacted]",
  );
  // URLs with embedded credentials and sensitive query parameters.
  text = text.replace(/\b([a-z][a-z0-9+.-]*:\/\/)([^/\s:@]+):([^/\s@]+)@/gi, "$1[redacted]@");
  text = text.replace(
    /([?&](?:api[_-]?key|key|token|secret|access[_-]?token|auth|signature)=)[^&#\s]+/gi,
    "$1[redacted]",
  );
  // Common provider/token key prefixes, including short keys.
  text = text.replace(/(?:\bsk|\bpk|\brk)-[A-Za-z0-9_-]{4,}\b/g, "[redacted-token]");
  text = text.replace(/\beyJ[A-Za-z0-9_-]{6,}\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\b/g, "[redacted-token]");
  text = text.replace(/\b(?:gh[pousr]_[A-Za-z0-9_]{6,}|github_pat_[A-Za-z0-9_]{8,})\b/g, "[redacted-token]");
  text = text.replace(/\b(?:xox[baprs]-[A-Za-z0-9-]{6,}|AIza[A-Za-z0-9_-]{8,})\b/g, "[redacted-token]");
  // Standalone opaque tokens/keys that do not start with known prefixes.
  text = text.replace(/\b[A-Za-z0-9_+/=-]{24,}\b/g, "[redacted-token]");
  // Long quoted spans often echo prompt content or values.
  text = text.replace(/"([^"]{24,})"/g, '"[text omitted]"');
  text = text.replace(/'([^']{24,})'/g, "'[text omitted]'");
  text = text.replace(/“([^”]{24,})”/g, "“[text omitted]”");
  text = text.replace(/[\u0000-\u001f\u007f]+/g, " ");
  text = text.replace(/\s+/g, " ").trim();
  if (text.length > MAX_ERROR_MESSAGE_CHARS) {
    text = `${text.slice(0, MAX_ERROR_MESSAGE_CHARS - 1)}…`;
  }
  return text;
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

/** First validated request/log correlation header found on an upstream response. */
export function providerRequestIdFromHeaders(headers: Headers): string | null {
  for (const name of [
    "cf-aig-log-id",
    "openai-request-id",
    "x-request-id",
    "request-id",
    "cf-ray",
  ]) {
    const safe = safeProviderRequestId(headers.get(name));
    if (safe) return safe;
  }
  return null;
}

/**
 * Turn a provider failure into short, fixed owner-facing copy. Upstream
 * message text is never shown; raw text only contributes an anchored status
 * code when no structured provider error was captured.
 */
export function providerFailureText(
  raw: string | undefined,
  structured?: ProviderErrorDetails | null,
): string {
  const rawText = (raw ?? "").trim();
  const anchoredStatus = rawText.match(/^(?:(?:HTTP|status)\s+)?([45]\d{2})\b/i);
  const rawStatus = anchoredStatus?.[1] ? Number(anchoredStatus[1]) : null;
  const parsed = structured ? null : parseProviderErrorMessage(rawText, null);
  const status = structured?.status ?? parsed?.status ?? rawStatus;
  const code = safeProviderErrorCode(structured?.code ?? parsed?.code);
  const codeHint = (code ?? "").toLowerCase();
  const hint = `${codeHint} ${structured?.message ?? ""}`.toLowerCase();
  const label = providerLabel(structured?.provider);
  const hasStructured = structured !== undefined && structured !== null;

  if (
    !hasStructured &&
    status === null &&
    !/^(?:provider finish_reason|the stream ended without|the model returned an empty)/i.test(
      rawText,
    )
  ) {
    return "The model could not complete the reply.";
  }
  if (
    status === 401 ||
    status === 403 ||
    /unauthor|auth_|invalid_api_key|api_key_rejected|key_rejected|forbidden/.test(codeHint)
  ) {
    return "The model connection rejected the key.";
  }
  if (/usage[_ -]?limit|usage_not_included|insufficient_quota|out_of_budget|billing|subscription/.test(hint)) {
    return `${label} says the usage limit is reached. Try again later.`;
  }
  if (status === 404 || /model_not_found|unknown_model|no_such_model/.test(codeHint)) {
    return "The model was not found on this connection.";
  }
  if (status === 429 || /rate[_-]?limit|too_many_requests|quota/.test(codeHint)) {
    return "The model provider rate-limited the request.";
  }
  if (status === 400 || status === 422) {
    if (/model/.test(codeHint) && /not|unknown|unsupported|invalid/.test(codeHint)) {
      return "The model was not found on this connection.";
    }
    return `${label} rejected the request (${status}).`;
  }
  if (status !== null && status >= 500) {
    return `${label} had a hiccup (${status}). Try again.`;
  }
  if (/timeout|timed_out|deadline|network|fetch_failed/.test(hint)) {
    return "The model connection could not be reached.";
  }
  if (/stream.*(?:ended|disconnected|cut short)|incomplete_stream/.test(hint)) {
    return "The model stopped mid-reply. Try again.";
  }
  if (/empty|no_output/.test(hint)) {
    return "The model returned an empty reply. Try again.";
  }
  if (/finish_reason|provider_error|model_error/.test(hint)) {
    return "The model provider stopped the reply early. Try again.";
  }
  // Provider error events without an HTTP status can still carry known
  // pi-ai stream failure messages in their sanitised log message.
  if (hasStructured && /stream ended without|ended without|stream ended before|stream disconnected|cut short/.test(hint)) {
    return "The model stopped mid-reply. Try again.";
  }
  if (hasStructured && /empty response|without any output|empty completion/.test(hint)) {
    return "The model returned an empty reply. Try again.";
  }
  if (hasStructured && /provider finish_reason|finish_reason/.test(hint)) {
    return "The model provider stopped the reply early. Try again.";
  }
  if (!hasStructured && /^provider finish_reason:/i.test(rawText)) {
    return "The model provider stopped the reply early. Try again.";
  }
  if (!hasStructured && /^the stream ended without/i.test(rawText)) {
    return "The model stopped mid-reply. Try again.";
  }
  if (!hasStructured && /^the model returned an empty|^empty response/i.test(rawText)) {
    return "The model returned an empty reply. Try again.";
  }
  return "The model could not complete the reply.";
}
