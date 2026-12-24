/**
 * Structured provider error capture and safe user-facing failure copy.
 *
 * Logs keep only allowlisted fields: provider, model, HTTP status, a strict
 * upstream error code, an allowlisted upstream error param, a strict request
 * id, a fixed error reason category, a Content-Type category, and a fixed
 * cf-mitigated flag. Upstream message text is never logged or shown to users.
 */

export type ProviderErrorReason =
  | "auth"
  | "usage_limit"
  | "model_not_found"
  | "rate_limit"
  | "request_rejected"
  | "provider_error"
  | "stream_incomplete"
  | "empty_reply"
  | "timeout"
  | "network"
  | "finish_error"
  | "context_overflow"
  | "refresh_expired"
  | "refresh_failed"
  | "unknown";

const PROVIDER_ERROR_REASONS: readonly ProviderErrorReason[] = [
  "auth",
  "usage_limit",
  "model_not_found",
  "rate_limit",
  "request_rejected",
  "provider_error",
  "stream_incomplete",
  "empty_reply",
  "timeout",
  "network",
  "finish_error",
  "context_overflow",
  "refresh_expired",
  "refresh_failed",
  "unknown",
];

export type ProviderContentType = "json" | "event_stream" | "html" | "text" | "other";
export type ProviderCfMitigated = "challenge" | "other";

const PROVIDER_CONTENT_TYPES: readonly ProviderContentType[] = [
  "json",
  "event_stream",
  "html",
  "text",
  "other",
];
const PROVIDER_CF_MITIGATED_VALUES: readonly ProviderCfMitigated[] = ["challenge", "other"];

export interface ProviderErrorDetails {
  /** Runtime provider id, for example chatgpt-legacy or openrouter. */
  provider: string;
  model: string;
  /** HTTP status from the upstream response, when one was received. */
  status: number | null;
  /** Upstream error code or type, validated against a strict allowlist. */
  code: string | null;
  /** Upstream error param, validated against a strict allowlist of known field names. */
  param: string | null;
  /** Fixed safe reason category; never upstream text. */
  reason: ProviderErrorReason;
  /** Upstream request/log correlation id, validated against a strict pattern. */
  requestId: string | null;
  /** Fixed Content-Type category of the failing response; never raw header text. */
  contentType?: ProviderContentType | null;
  /** Fixed Cloudflare mitigation flag derived from cf-mitigated; never raw header text. */
  cfMitigated?: ProviderCfMitigated | null;
}

export interface ProviderErrorEvent extends ProviderErrorDetails {
  /** Hub model connection kind, when known. */
  connectionKind?: string;
  /** Hub model connection record id, when known. */
  connectionId?: string;
  /** Provider-facing conversation session id, for run attribution. */
  providerSessionId?: string | null;
}

const PROVIDER_CODE_PATTERN = /^[a-z0-9_.-]{1,64}$/;
const REQUEST_ID_PATTERN = /^[A-Za-z0-9._:-]{1,128}$/;
const IDENTIFIER_PATTERN = /^[A-Za-z0-9._:/@+-]{1,160}$/;

const ALLOWED_PROVIDER_ERROR_PARAMS: ReadonlySet<string> = new Set([
  "background",
  "context",
  "conversation",
  "effort",
  "frequency_penalty",
  "function_call",
  "functions",
  "include",
  "input",
  "instructions",
  "logprobs",
  "max_completion_tokens",
  "max_output_tokens",
  "max_tokens",
  "messages",
  "metadata",
  "model",
  "n",
  "output_config",
  "output_config.effort",
  "parallel_tool_calls",
  "presence_penalty",
  "previous_response_id",
  "prompt_cache_key",
  "prompt_cache_retention",
  "reasoning",
  "reasoning.effort",
  "reasoning.summary",
  "reasoning_effort",
  "response_format",
  "safety_identifier",
  "seed",
  "service_tier",
  "stop",
  "store",
  "stream",
  "stream_options",
  "summary",
  "system",
  "temperature",
  "text",
  "text.format",
  "text.verbosity",
  "thinking",
  "thinking.budget_tokens",
  "thinking.type",
  "tool_choice",
  "tools",
  "top_logprobs",
  "top_p",
  "truncation",
  "user",
  "verbosity",
]);

/** Normalize a known upstream error code to the strict logging allowlist. */
export function safeProviderErrorCode(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const normalized = value.trim().toLowerCase();
  return PROVIDER_CODE_PATTERN.test(normalized) ? normalized : null;
}

/** Normalize an upstream error param to a strict allowlist of known field names. */
export function safeProviderErrorParam(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const normalized = value.trim().toLowerCase();
  return ALLOWED_PROVIDER_ERROR_PARAMS.has(normalized) ? normalized : null;
}

/** Validate a fixed Content-Type category before logging it. */
export function safeProviderContentType(value: unknown): ProviderContentType | null {
  return typeof value === "string" &&
    (PROVIDER_CONTENT_TYPES as readonly string[]).includes(value)
    ? (value as ProviderContentType)
    : null;
}

/** Reduce a raw Content-Type header to a fixed safe category (never logs raw value). */
export function classifyProviderContentType(value: unknown): ProviderContentType | null {
  if (typeof value !== "string") return null;
  const mediaType = value.split(";")[0]?.trim().toLowerCase() ?? "";
  if (!mediaType) return null;
  if (mediaType === "application/json" || mediaType.endsWith("+json")) return "json";
  if (mediaType === "text/event-stream") return "event_stream";
  if (mediaType === "text/html" || mediaType === "application/xhtml+xml") return "html";
  if (mediaType.startsWith("text/")) return "text";
  return "other";
}

/** Validate a fixed cf-mitigated flag before logging it. */
export function safeProviderCfMitigated(value: unknown): ProviderCfMitigated | null {
  return typeof value === "string" &&
    (PROVIDER_CF_MITIGATED_VALUES as readonly string[]).includes(value)
    ? (value as ProviderCfMitigated)
    : null;
}

/** Reduce a raw cf-mitigated header to a fixed safe flag (never logs raw value). */
export function classifyProviderCfMitigated(value: unknown): ProviderCfMitigated | null {
  if (typeof value !== "string") return null;
  const normalized = value.trim().toLowerCase();
  if (!normalized) return null;
  return normalized === "challenge" ? "challenge" : "other";
}

/** True when response headers show an edge/WAF block or HTML challenge page rather than a JSON API response. */
export function isEdgeBlockResponse(response: Response): boolean {
  if (classifyProviderCfMitigated(response.headers.get("cf-mitigated")) !== null) return true;
  if (classifyProviderContentType(response.headers.get("content-type")) === "html") return true;
  return false;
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

/** Validate a fixed reason category before logging or storing it. */
export function safeProviderErrorReason(value: unknown): ProviderErrorReason {
  return typeof value === "string" &&
    (PROVIDER_ERROR_REASONS as readonly string[]).includes(value)
    ? (value as ProviderErrorReason)
    : "unknown";
}

function nonEmptyString(value: unknown): string | null {
  if (typeof value === "string") {
    const trimmed = value.trim();
    return trimmed.length > 0 ? trimmed : null;
  }
  if (typeof value === "number" && Number.isFinite(value)) return String(value);
  return null;
}

/** Extract the validated error code and param from common upstream error envelopes. */
export function parseUpstreamErrorBody(raw: string): { code: string | null; param: string | null } {
  const trimmed = String(raw ?? "").trim();
  if (!trimmed) return { code: null, param: null };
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
        (typeof error === "string" ? nonEmptyString(error) : null) ??
        nonEmptyString(root.code) ??
        nonEmptyString(root.type) ??
        nonEmptyString(detail?.code);
      const rawParam =
        nonEmptyString(err?.param) ??
        nonEmptyString(root.param) ??
        nonEmptyString(detail?.param);
      return {
        code: safeProviderErrorCode(rawCode),
        param: safeProviderErrorParam(rawParam),
      };
    }
  } catch {
    // Plain-text upstream body.
  }
  return { code: null, param: null };
}

/** Parse status/code/param from a formatted provider error string. */
export function parseProviderErrorMessage(
  raw: string,
  statusHint: number | null = null,
): { status: number | null; code: string | null; param: string | null; message: string } {
  const text = String(raw ?? "").trim();
  if (!text) return { status: statusHint, code: null, param: null, message: "" };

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
  if (!code) {
    const codeMatch =
      text.match(/error code[:\s]+([A-Za-z0-9_.-]+)/i) ??
      text.match(/\((\d{4})\)/) ??
      text.match(/^(\d{4})\s*:/);
    code = safeProviderErrorCode(codeMatch?.[1]);
  }
  return { status, code, param: body.param, message: remainder };
}

/**
 * Turn arbitrary upstream error text into a fixed safe category. The raw text
 * is inspected only to pick a category and is never returned or logged.
 */
export function classifyProviderError(
  raw: string,
  status: number | null,
  code: string | null,
): ProviderErrorReason {
  const text = `${raw ?? ""} ${code ?? ""}`.toLowerCase();
  if (/chatgpt connection expired|reconnect chatgpt/.test(text)) return "refresh_expired";
  if (/could not refresh chatgpt sign-in|refresh chatgpt sign-in/.test(text)) return "refresh_failed";
  if (
    status === 401 ||
    status === 403 ||
    /unauthor|auth_|invalid_api_key|api_key_rejected|key_rejected|forbidden|invalid.{0,12}key/.test(
      text,
    )
  ) {
    return "auth";
  }
  if (
    /usage[_ -]?limit|usage_not_included|insufficient_quota|out_of_budget|billing|subscription/.test(
      text,
    )
  ) {
    return "usage_limit";
  }
  if (status === 404 || /model_not_found|unknown_model|no_such_model/.test(text)) {
    return "model_not_found";
  }
  if (
    status === 429 ||
    /rate[\s_-]?limit|too_many_requests|too many requests|quota/.test(text)
  ) {
    return "rate_limit";
  }
  if (
    status === 413 ||
    /prompt (?:is )?too long|prompt too long|prompt exceeds max length|request_too_large|decoded body exceeds \d+ bytes|input is too long for requested model|exceeds (?:the )?context window|exceeds (?:the )?(?:model'?s )?maximum context length|maximum context length is \d+ tokens|context[_ ]length[_ ]exceeded|context window exceeded|context window exceeds limit|maximum allowed input length|maximum prompt length is \d+|input token count.*exceeds the maximum|input \(\d+ tokens\) is longer than the model'?s context length|exceeded model token limit|model_context_window_exceeded|prompt has [\d,]+ tokens?, but the configured context size|prompt too long; exceeded|too many tokens|token limit exceeded|reduce the length of the messages|exceeds the limit of \d+|exceeds the available context size|greater than the context length|range of input length should be|too large for model with \d+ maximum context length/.test(
      text,
    )
  ) {
    return "context_overflow";
  }
  if (status === 400 || status === 422) return "request_rejected";
  if (
    (status !== null && status >= 500) ||
    /overloaded|overloaded_error|server_busy|service.?temporarily.?unavailable|service unavailable|provider.?is.?temporarily.?unavailable|server.?error|internal.?error|provider.?returned.?error|unable to complete this request|\b529\b/.test(
      text,
    )
  ) {
    return "provider_error";
  }
  if (/timeout|timed out|timed_out|deadline|econnreset|etimedout/.test(text)) return "timeout";
  if (
    /network|fetch failed|fetch_failed|connection closed|connection error|connection refused|connection reset|econnrefused|enotfound|eai_again|socket hang up|other side closed/.test(
      text,
    )
  ) {
    return "network";
  }
  if (
    /stream ended without|ended without|stream disconnected|stream ended before|stream ended before message_stop|stream ended before a terminal response event|cut short/.test(
      text,
    )
  ) {
    return "stream_incomplete";
  }
  if (/empty response|without any output|empty completion/.test(text)) return "empty_reply";
  if (/provider finish_reason|finish_reason/.test(text)) return "finish_error";
  return "unknown";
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
  const reason = structured ? safeProviderErrorReason(structured.reason) : null;
  const label = providerLabel(structured?.provider);
  const contentType = structured ? safeProviderContentType(structured.contentType) : null;
  const cfMitigated = structured ? safeProviderCfMitigated(structured.cfMitigated) : null;
  const hasStructured = structured !== undefined && structured !== null;

  if (reason === "refresh_expired") {
    return "Your ChatGPT connection expired. Reconnect ChatGPT in Settings → Model, then send again.";
  }
  if (reason === "refresh_failed") {
    return "Couldn't refresh ChatGPT sign-in. Try again.";
  }
  if (!hasStructured && status === null && !/^(?:provider finish_reason|the stream ended without|the model returned an empty)/i.test(rawText)) {
    return "The model could not complete the reply.";
  }
  if (status === 403 && (contentType === "html" || cfMitigated !== null)) {
    return `${label} blocked this request temporarily. Try again.`;
  }
  if (
    status === 401 ||
    status === 403 ||
    reason === "auth" ||
    /unauthor|auth_|invalid_api_key|api_key_rejected|key_rejected|forbidden/.test(code ?? "")
  ) {
    return "The model connection rejected the key.";
  }
  if (
    reason === "usage_limit" ||
    /usage[_ -]?limit|usage_not_included|insufficient_quota|out_of_budget|billing|subscription/.test(
      hasStructured ? `${reason ?? ""} ${code ?? ""}` : rawText.toLowerCase(),
    )
  ) {
    return `${label} says the usage limit is reached. Try again later.`;
  }
  if (
    status === 404 ||
    reason === "model_not_found" ||
    /model_not_found|unknown_model|no_such_model/.test(code ?? "")
  ) {
    return "The model was not found on this connection.";
  }
  if (
    status === 429 ||
    reason === "rate_limit" ||
    /rate[_-]?limit|too_many_requests|quota/.test(code ?? "")
  ) {
    return "The model provider rate-limited the request.";
  }
  if (
    reason === "context_overflow" ||
    (!hasStructured &&
      /prompt (?:is )?too long|prompt too long|request_too_large|exceeds (?:the )?context window|maximum context length|maximum prompt length is \d+|reduce the length of the messages|range of input length should be|too large for model with \d+ maximum context length|too many tokens|token limit exceeded/i.test(
        rawText,
      ))
  ) {
    return "That conversation is too long for this model now. Start a new chat or let me trim it.";
  }
  if (status === 400 || status === 422 || reason === "request_rejected") {
    if (/model/.test(code ?? "") && /not|unknown|unsupported|invalid/.test(code ?? "")) {
      return "The model was not found on this connection.";
    }
    return `${label} rejected the request (${status ?? 400}).`;
  }
  if ((status !== null && status >= 500) || reason === "provider_error") {
    return `${label} had a hiccup (${status ?? 500}). Try again.`;
  }
  if (reason === "timeout" || /timeout|timed out|timed_out|deadline/.test(code ?? "")) {
    return "The model connection could not be reached.";
  }
  if (reason === "network") {
    return "The model connection could not be reached.";
  }
  if (reason === "stream_incomplete") {
    return "The model stopped mid-reply. Try again.";
  }
  if (reason === "empty_reply") {
    return "The model returned an empty reply. Try again.";
  }
  if (reason === "finish_error") {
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
