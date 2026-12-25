/**
 * A small Streamable HTTP MCP client for Workers.
 *
 * Covers initialize, tools/list with cursor paging, tools/call, JSON and
 * event-stream responses, mcp-session-id, one automatic new session after an
 * expired session, a deadline and cancellation. Sign-in itself is handled by
 * connectors/oauth.ts; a 401 carries its challenge back to the caller.
 */

export type ConnectorAuth =
  | { kind: "none" }
  | { kind: "token"; token: string }
  | { kind: "header"; headerName: string; headerValue: string };

export interface McpListedTool {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
  readonly: boolean;
}

export interface McpToolCallResult {
  text: string;
  images: Array<{ data: string; mimeType: string }>;
  isError: boolean;
}

export type ConnectorClientErrorCode =
  | "oauth_required"
  | "token_refused"
  | "unreachable"
  | "connection_lost"
  /** The request was sent, but no usable answer came back: it may have run. */
  | "no_answer"
  | "redirect_blocked"
  | "http_error"
  | "protocol_error"
  | "timeout"
  | "cancelled";

export class ConnectorClientError extends Error {
  readonly code: ConnectorClientErrorCode;
  /** HTTP status when the server answered, so sign-in handling can react. */
  readonly status?: number;
  /** The server's WWW-Authenticate value, treated as untrusted data. */
  readonly challenge?: string;
  constructor(
    code: ConnectorClientErrorCode,
    message: string,
    details: { status?: number; challenge?: string } = {},
  ) {
    super(message);
    this.name = "ConnectorClientError";
    this.code = code;
    this.status = details.status;
    this.challenge = details.challenge;
  }
}

/** A gateway that gave up, and an answer nobody can read, do not say that a tool did not run. */
const GATEWAY_STATUSES = new Set([502, 503, 504, 520, 521, 522, 523, 524]);

function noAnswer(error: unknown): ConnectorClientError | null {
  if (!(error instanceof ConnectorClientError)) return null;
  const unclear =
    error.code === "protocol_error" ||
    (error.code === "http_error" && GATEWAY_STATUSES.has(error.status ?? 0));
  return unclear ? new ConnectorClientError("no_answer", error.message) : null;
}

class SessionExpiredError extends Error {
  constructor() {
    super("MCP session expired");
    this.name = "SessionExpiredError";
  }
}

let testFetch: typeof fetch | undefined;

/** Test-only hook, matching the fake model/connection fetch hook pattern. */
export function setConnectorFetchForTests(fetchImpl?: typeof fetch): void {
  testFetch = fetchImpl;
}

function activeFetch(): typeof fetch {
  return testFetch ?? fetch;
}

/** Shared with the sign-in code so tests use one fake network. */
export function connectorFetch(): typeof fetch {
  return activeFetch();
}

export const MCP_PROTOCOL_VERSION = "2025-03-26";

/** A connector body is bounded before it is buffered in the Bot Durable Object. */
export const MAX_CONNECTOR_RESPONSE_BYTES = 16 * 1024 * 1024;

function authHeaders(auth: ConnectorAuth): Headers {
  const headers = new Headers();
  if (auth.kind === "token" && auth.token) {
    headers.set("authorization", `Bearer ${auth.token}`);
  } else if (auth.kind === "header" && auth.headerName) {
    headers.set(auth.headerName, auth.headerValue);
  }
  return headers;
}

function authKind(auth: ConnectorAuth): "none" | "configured" {
  if (auth.kind === "token") return auth.token ? "configured" : "none";
  if (auth.kind === "header") return auth.headerName ? "configured" : "none";
  return "none";
}

function safeJsonStringify(value: unknown): string {
  try {
    const text = JSON.stringify(value);
    return typeof text === "string" ? text : String(value);
  } catch {
    return String(value);
  }
}

function normalizeResult(result: unknown): McpToolCallResult {
  if (result === null || result === undefined) {
    return { text: "", images: [], isError: false };
  }
  if (typeof result === "object" && !Array.isArray(result)) {
    const record = result as Record<string, unknown>;
    const isError = record.isError === true;
    const texts: string[] = [];
    const images: Array<{ data: string; mimeType: string }> = [];
    if (Array.isArray(record.content)) {
      for (const block of record.content) {
        if (!block || typeof block !== "object") continue;
        const item = block as Record<string, unknown>;
        if (item.type === "text" && typeof item.text === "string") {
          texts.push(item.text);
        } else if (
          item.type === "image" &&
          typeof item.data === "string" &&
          typeof item.mimeType === "string"
        ) {
          images.push({ data: item.data, mimeType: item.mimeType });
        } else if (item.type === "resource" && item.resource && typeof item.resource === "object") {
          const resource = item.resource as Record<string, unknown>;
          if (typeof resource.text === "string") texts.push(resource.text);
          else if (typeof resource.uri === "string") texts.push(resource.uri);
        } else if (item.type === "resource_link" && typeof item.uri === "string") {
          texts.push(item.uri);
        }
      }
      if (texts.length === 0 && images.length === 0 && record.structuredContent !== undefined) {
        texts.push(safeJsonStringify(record.structuredContent));
      }
      return { text: texts.join("\n"), images, isError };
    }
    if (record.structuredContent !== undefined) {
      return { text: safeJsonStringify(record.structuredContent), images: [], isError };
    }
  }
  return { text: safeJsonStringify(result), images: [], isError: false };
}

interface RpcResponse {
  jsonrpc?: string;
  id?: string | number | null;
  result?: unknown;
  error?: { code?: number; message?: string; data?: unknown };
}

function abortErrorFor(signal: AbortSignal, deadlineMs: number): ConnectorClientError {
  if (signal.reason === "deadline") {
    return new ConnectorClientError(
      "timeout",
      `Connector call timed out after ${Math.max(1, Math.round(deadlineMs / 1000))}s.`,
    );
  }
  return new ConnectorClientError("cancelled", "Connector call was cancelled.");
}

async function readChunkWithAbort(
  reader: ReadableStreamDefaultReader<Uint8Array>,
  signal: AbortSignal,
): Promise<ReadableStreamReadResult<Uint8Array> | "aborted"> {
  if (signal.aborted) return "aborted";
  return new Promise((resolve, reject) => {
    const onAbort = () => resolve("aborted");
    signal.addEventListener("abort", onAbort, { once: true });
    reader.read().then(
      (value) => {
        signal.removeEventListener("abort", onAbort);
        resolve(value);
      },
      (error) => {
        signal.removeEventListener("abort", onAbort);
        reject(error);
      },
    );
  });
}

async function readResponseText(
  response: Response,
  signal: AbortSignal,
  deadlineMs: number,
): Promise<string> {
  if (!response.body) return "";
  const reader = response.body.getReader();
  const onAbort = () => {
    void reader.cancel().catch(() => undefined);
  };
  signal.addEventListener("abort", onAbort, { once: true });
  const decoder = new TextDecoder();
  let text = "";
  let total = 0;
  try {
    for (;;) {
      if (signal.aborted) {
        void reader.cancel().catch(() => undefined);
        throw abortErrorFor(signal, deadlineMs);
      }
      const result = await readChunkWithAbort(reader, signal);
      if (result === "aborted") {
        void reader.cancel().catch(() => undefined);
        throw abortErrorFor(signal, deadlineMs);
      }
      if (result.done) break;
      total += result.value.byteLength;
      if (total > MAX_CONNECTOR_RESPONSE_BYTES) {
        void reader.cancel().catch(() => undefined);
        throw new ConnectorClientError(
          "protocol_error",
          "Connector response was too large.",
        );
      }
      text += decoder.decode(result.value, { stream: true });
    }
    text += decoder.decode();
    return text;
  } finally {
    signal.removeEventListener("abort", onAbort);
  }
}

async function readSseResponse(
  response: Response,
  requestId: number,
  signal: AbortSignal,
  deadlineMs: number,
): Promise<RpcResponse> {
  if (!response.body) {
    throw new ConnectorClientError("protocol_error", "Connector event stream was empty.");
  }
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffered = "";
  let dataLines: string[] = [];
  let total = 0;
  const handleData = (): RpcResponse | null => {
    if (dataLines.length === 0) return null;
    const payload = dataLines.join("\n");
    dataLines = [];
    let parsed: unknown;
    try {
      parsed = JSON.parse(payload);
    } catch {
      return null;
    }
    const candidates = Array.isArray(parsed) ? parsed : [parsed];
    for (const candidate of candidates) {
      if (!candidate || typeof candidate !== "object") continue;
      const message = candidate as RpcResponse;
      if (message.id === requestId) return message;
    }
    return null;
  };
  const cancel = () => {
    void reader.cancel().catch(() => undefined);
  };
  try {
    for (;;) {
      if (signal.aborted) {
        cancel();
        throw abortErrorFor(signal, deadlineMs);
      }
      const chunk = await readChunkWithAbort(reader, signal);
      if (chunk === "aborted") {
        cancel();
        throw abortErrorFor(signal, deadlineMs);
      }
      if (chunk.done) break;
      total += chunk.value.byteLength;
      if (total > MAX_CONNECTOR_RESPONSE_BYTES) {
        cancel();
        throw new ConnectorClientError(
          "protocol_error",
          "Connector response was too large.",
        );
      }
      buffered += decoder.decode(chunk.value, { stream: true });
      let index = buffered.indexOf("\n");
      while (index >= 0) {
        const line = buffered.slice(0, index).replace(/\r$/, "");
        buffered = buffered.slice(index + 1);
        if (line === "") {
          const found = handleData();
          if (found) {
            cancel();
            return found;
          }
        } else if (line.startsWith("data:")) {
          dataLines.push(line.slice(5).replace(/^ /, ""));
        }
        index = buffered.indexOf("\n");
      }
    }
    if (signal.aborted) {
      cancel();
      throw abortErrorFor(signal, deadlineMs);
    }
    buffered += decoder.decode();
    if (buffered.startsWith("data:")) {
      dataLines.push(buffered.slice(5).replace(/^ /, ""));
    }
    const found = handleData();
    if (found) return found;
    throw new ConnectorClientError(
      "protocol_error",
      "Connector event stream ended without a response.",
    );
  } finally {
    cancel();
  }
}

export class StreamableHttpMcpClient {
  readonly #url: string;
  readonly #auth: ConnectorAuth;
  readonly #deadlineMs: number;
  readonly #fetchImpl?: typeof fetch;
  #sessionId: string | null = null;
  #protocolVersion = MCP_PROTOCOL_VERSION;
  #initialized = false;
  #nextId = 1;

  constructor(input: {
    url: string;
    auth: ConnectorAuth;
    deadlineMs?: number;
    fetchImpl?: typeof fetch;
  }) {
    this.#url = input.url;
    this.#auth = input.auth;
    this.#deadlineMs = input.deadlineMs ?? 60_000;
    this.#fetchImpl = input.fetchImpl;
  }

  get sessionId(): string | null {
    return this.#sessionId;
  }

  #fetch(): typeof fetch {
    return this.#fetchImpl ?? activeFetch();
  }

  #headers(includeSession: boolean, extra?: Record<string, string>): Headers {
    const headers = authHeaders(this.#auth);
    for (const [key, value] of Object.entries(extra ?? {})) headers.set(key, value);
    if (includeSession && this.#sessionId) headers.set("mcp-session-id", this.#sessionId);
    return headers;
  }

  #authError(response: Response): ConnectorClientError {
    const challenge = response.headers.get("www-authenticate") ?? undefined;
    if (authKind(this.#auth) === "none") {
      return new ConnectorClientError(
        "oauth_required",
        "This connector server requires sign-in. Add it in Settings > Connectors.",
        { status: response.status, ...(challenge ? { challenge } : {}) },
      );
    }
    return new ConnectorClientError(
      "token_refused",
      "The connector server refused the saved access token or header.",
      { status: response.status, ...(challenge ? { challenge } : {}) },
    );
  }

  async #sendCancelled(requestId: number, reason: string): Promise<void> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 2_000);
    try {
      await this.#fetch()(this.#url, {
        method: "POST",
        headers: this.#headers(true, {
          "content-type": "application/json",
          accept: "application/json, text/event-stream",
          "mcp-protocol-version": this.#protocolVersion,
        }),
        body: JSON.stringify({
          jsonrpc: "2.0",
          method: "notifications/cancelled",
          params: { requestId, reason },
        }),
        redirect: "manual",
        signal: controller.signal,
      });
    } catch {
      // Cancellation is best effort; the main request is already aborted.
    } finally {
      clearTimeout(timer);
    }
  }

  async #postRpc(
    method: string,
    params: Record<string, unknown> | undefined,
    options: {
      signal: AbortSignal;
      notification?: boolean;
      allowSessionExpired?: boolean;
    },
  ): Promise<RpcResponse | null> {
    const notification = options.notification === true;
    const id = notification ? null : this.#nextId++;
    const body = {
      jsonrpc: "2.0",
      ...(id === null ? {} : { id }),
      method,
      ...(params === undefined ? {} : { params }),
    };
    const headers = this.#headers(true, {
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
      ...(method === "initialize" ? {} : { "mcp-protocol-version": this.#protocolVersion }),
    });
    const { signal } = options;
    let cancelSent = false;
    let requestStarted = false;
    const onAbort = () => {
      if (!requestStarted || cancelSent || id === null || notification) return;
      cancelSent = true;
      void this.#sendCancelled(id, signal.reason === "deadline" ? "deadline" : "cancelled");
    };
    signal.addEventListener("abort", onAbort, { once: true });
    try {
      if (signal.aborted) throw abortErrorFor(signal, this.#deadlineMs);
      requestStarted = true;
      let response: Response;
      try {
        response = await this.#fetch()(this.#url, {
          method: "POST",
          headers,
          body: JSON.stringify(body),
          redirect: "manual",
          signal,
        });
      } catch (error) {
        if (signal.aborted) {
          onAbort();
          throw abortErrorFor(signal, this.#deadlineMs);
        }
        if (error instanceof ConnectorClientError) throw error;
        if (method === "tools/call") {
          throw new ConnectorClientError(
            "connection_lost",
            "The connection to the connector server was lost during the tool call.",
          );
        }
        throw new ConnectorClientError("unreachable", "The connector server could not be reached.");
      }
      const sessionHeader = response.headers.get("mcp-session-id");
      if (sessionHeader) this.#pendingSessionId = sessionHeader;
      if (signal.aborted) {
        onAbort();
        throw abortErrorFor(signal, this.#deadlineMs);
      }
      if (response.status >= 300 && response.status < 400) {
        throw new ConnectorClientError(
          "redirect_blocked",
          "The connector server redirected the request; redirects are not permitted for safety.",
        );
      }
      if (response.status === 401 || response.status === 403) {
        throw this.#authError(response);
      }
      if (
        response.status === 404 &&
        options.allowSessionExpired !== false &&
        this.#sessionId !== null &&
        method !== "initialize"
      ) {
        throw new SessionExpiredError();
      }
      if (response.status >= 400) {
        throw new ConnectorClientError(
          "http_error",
          `Connector server returned HTTP ${response.status}.`,
          { status: response.status },
        );
      }
      const declaredBytes = Number(response.headers.get("content-length") ?? "");
      if (Number.isFinite(declaredBytes) && declaredBytes > MAX_CONNECTOR_RESPONSE_BYTES) {
        void response.body?.cancel().catch(() => undefined);
        throw new ConnectorClientError(
          "protocol_error",
          "Connector response was too large.",
        );
      }
      if (notification) {
        void response.body?.cancel().catch(() => undefined);
        return null;
      }
      const contentType = (response.headers.get("content-type") ?? "").toLowerCase();
      if (contentType.includes("text/event-stream")) {
        return await readSseResponse(response, id!, signal, this.#deadlineMs);
      }
      if (response.status === 202 || response.status === 204) {
        return null;
      }
      const text = await readResponseText(response, signal, this.#deadlineMs);
      if (!text.trim()) {
        return null;
      }
      let parsed: unknown;
      try {
        parsed = JSON.parse(text);
      } catch {
        throw new ConnectorClientError("protocol_error", "Connector returned invalid JSON.");
      }
      if (Array.isArray(parsed)) {
        for (const candidate of parsed) {
          if (
            candidate &&
            typeof candidate === "object" &&
            (candidate as RpcResponse).id === id
          ) {
            return candidate as RpcResponse;
          }
        }
        throw new ConnectorClientError("protocol_error", "Connector returned no matching response.");
      }
      if (!parsed || typeof parsed !== "object") {
        throw new ConnectorClientError("protocol_error", "Connector returned an invalid response.");
      }
      return parsed as RpcResponse;
    } catch (error) {
      if (error instanceof ConnectorClientError || error instanceof SessionExpiredError) {
        throw error;
      }
      if (signal.aborted) {
        onAbort();
        throw abortErrorFor(signal, this.#deadlineMs);
      }
      if (method === "tools/call") {
        throw new ConnectorClientError(
          "connection_lost",
          "The connection to the connector server was lost during the tool call.",
        );
      }
      throw new ConnectorClientError("unreachable", "The connector server could not be reached.");
    } finally {
      signal.removeEventListener("abort", onAbort);
    }
  }

  async #connect(signal: AbortSignal): Promise<void> {
    this.#initialized = false;
    this.#sessionId = null;
    const init = await this.#postRpc(
      "initialize",
      {
        protocolVersion: MCP_PROTOCOL_VERSION,
        capabilities: {},
        clientInfo: { name: "tinybots", version: "0.1.0" },
      },
      { signal, allowSessionExpired: false },
    );
    if (!init) {
      throw new ConnectorClientError("protocol_error", "Connector returned no initialize response.");
    }
    if (init.error) {
      throw new ConnectorClientError(
        "protocol_error",
        `Connector initialize failed${init.error.code !== undefined ? ` (${init.error.code})` : ""}: ${init.error.message ?? "error"}`,
      );
    }
    const result = init.result;
    if (result && typeof result === "object" && !Array.isArray(result)) {
      const version = (result as Record<string, unknown>).protocolVersion;
      if (typeof version === "string" && version.length > 0) this.#protocolVersion = version;
    }
    // The mcp-session-id response header was captured by #postRpc.
    if (this.#pendingSessionId !== undefined) {
      this.#sessionId = this.#pendingSessionId;
      this.#pendingSessionId = undefined;
    }
    await this.#postRpc(
      "notifications/initialized",
      {},
      { signal, notification: true, allowSessionExpired: false },
    );
    this.#initialized = true;
  }

  #pendingSessionId: string | undefined;

  async #run<T>(
    external: AbortSignal | undefined,
    fn: (signal: AbortSignal) => Promise<T>,
  ): Promise<T> {
    const controller = new AbortController();
    if (external?.aborted) controller.abort("cancelled");
    const onExternalAbort = () => controller.abort("cancelled");
    external?.addEventListener("abort", onExternalAbort, { once: true });
    const timer = setTimeout(() => controller.abort("deadline"), this.#deadlineMs);
    try {
      return await fn(controller.signal);
    } finally {
      clearTimeout(timer);
      external?.removeEventListener("abort", onExternalAbort);
    }
  }

  async listTools(
    options: { signal?: AbortSignal; maxTools?: number } = {},
  ): Promise<McpListedTool[]> {
    const maxTools = Math.max(1, Math.min(100, options.maxTools ?? 100));
    return this.#run(options.signal, async (signal) => {
      for (let sessionAttempt = 0; sessionAttempt < 2; sessionAttempt += 1) {
        try {
          if (!this.#initialized || sessionAttempt > 0) {
            if (sessionAttempt > 0) {
              this.#sessionId = null;
              this.#initialized = false;
            }
            await this.#connect(signal);
          }
          const tools: McpListedTool[] = [];
          let cursor: string | undefined;
          const seenCursors = new Set<string>();
          for (let page = 0; page < 100 && tools.length < maxTools; page += 1) {
            const message = await this.#postRpc(
              "tools/list",
              cursor ? { cursor } : {},
              { signal },
            );
            if (!message) {
              throw new ConnectorClientError("protocol_error", "Connector returned no tools/list response.");
            }
            if (message.error) {
              throw new ConnectorClientError(
                "protocol_error",
                `Connector tools/list failed${message.error.code !== undefined ? ` (${message.error.code})` : ""}: ${message.error.message ?? "error"}`,
              );
            }
            const result = message.result;
            if (!result || typeof result !== "object" || Array.isArray(result)) {
              throw new ConnectorClientError("protocol_error", "Connector returned no tool list.");
            }
            const record = result as Record<string, unknown>;
            const listed = Array.isArray(record.tools) ? record.tools : [];
            for (const raw of listed) {
              if (tools.length >= maxTools) break;
              if (!raw || typeof raw !== "object") continue;
              const item = raw as Record<string, unknown>;
              if (typeof item.name !== "string" || item.name.length === 0) continue;
              const annotations =
                item.annotations && typeof item.annotations === "object"
                  ? (item.annotations as Record<string, unknown>)
                  : null;
              tools.push({
                name: item.name,
                description: typeof item.description === "string" ? item.description : "",
                inputSchema:
                  item.inputSchema && typeof item.inputSchema === "object" && !Array.isArray(item.inputSchema)
                    ? (item.inputSchema as Record<string, unknown>)
                    : { type: "object", properties: {} },
                readonly: annotations?.readOnlyHint === true,
              });
            }
            if (tools.length >= maxTools) break;
            const next = record.nextCursor;
            if (typeof next !== "string" || next.length === 0 || next === cursor) break;
            if (seenCursors.has(next)) break;
            seenCursors.add(next);
            cursor = next;
          }
          return tools;
        } catch (error) {
          if (error instanceof SessionExpiredError && sessionAttempt === 0) {
            continue;
          }
          throw error;
        }
      }
      throw new ConnectorClientError("protocol_error", "Connector session could not be reused.");
    });
  }

  async callTool(
    name: string,
    args: Record<string, unknown>,
    options: { signal?: AbortSignal } = {},
  ): Promise<McpToolCallResult> {
    return this.#run(options.signal, async (signal) => {
      for (let sessionAttempt = 0; sessionAttempt < 2; sessionAttempt += 1) {
        try {
          if (!this.#initialized || sessionAttempt > 0) {
            if (sessionAttempt > 0) {
              this.#sessionId = null;
              this.#initialized = false;
            }
            await this.#connect(signal);
          }
          const message = await this.#postRpc(
            "tools/call",
            { name, arguments: args },
            { signal },
          ).catch((error: unknown) => {
            throw noAnswer(error) ?? error;
          });
          if (!message || (!message.error && message.result === undefined)) {
            throw new ConnectorClientError("no_answer", "Connector returned no tools/call response.");
          }
          if (message.error) {
            throw new ConnectorClientError(
              "protocol_error",
              `Connector error${message.error.code !== undefined ? ` (${message.error.code})` : ""}: ${message.error.message ?? "error"}`,
            );
          }
          return normalizeResult(message.result);
        } catch (error) {
          if (error instanceof SessionExpiredError && sessionAttempt === 0) {
            continue;
          }
          throw error;
        }
      }
      throw new ConnectorClientError("protocol_error", "Connector session could not be reused.");
    });
  }
}
