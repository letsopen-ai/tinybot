import { describe, expect, it } from "vitest";
import { isContextOverflow } from "@earendil-works/pi-ai/utils/overflow";
import { isRetryableAssistantError } from "@earendil-works/pi-ai/utils/retry";
import { createModelRuntime } from "../src/models/connections";
import {
  classifyProviderCfMitigated,
  classifyProviderContentType,
  classifyProviderError,
  parseUpstreamErrorBody,
  providerFailureText,
  safeProviderCfMitigated,
  safeProviderContentType,
  safeProviderErrorCode,
  safeProviderErrorParam,
  safeProviderRequestId,
  type ProviderErrorEvent,
} from "../src/models/provider-errors";
import { checkConnection } from "../src/models/connections";

function customChecked() {
  return checkConnection(
    {
      id: "custom_openai",
      kind: "custom_openai",
      label: "Custom",
      configJson: JSON.stringify({
        baseUrl: "https://llm.example.test/v1",
        modelId: "test-model",
      }),
      hasSecret: false,
      status: "ready",
      updatedAt: 1,
    } as never,
    { CUSTOM_API_KEY: "test-key" },
    null,
    { testMode: false, probe: async () => "ok" },
  );
}

describe("provider error safety", () => {
  it("classifies common auth and credential forms without retaining their text", () => {
    expect(classifyProviderError("Authorization: Token shorttok", 401, null)).toBe("auth");
    expect(
      classifyProviderError("Authorization: Digest username=alice, response=deadbeef", 400, null),
    ).toBe("request_rejected");
    expect(classifyProviderError("invalid api key provided: shortkey", 400, null)).toBe("auth");
    expect(classifyProviderError("invalid key: customkey", 400, null)).toBe("auth");
    expect(classifyProviderError("fetch failed", null, null)).toBe("network");
    expect(classifyProviderError("Connection error.", null, null)).toBe("network");
    expect(classifyProviderError("Your ChatGPT connection expired", 401, null)).toBe(
      "refresh_expired",
    );
    expect(classifyProviderError("Could not refresh ChatGPT sign-in. Try again.", 401, null)).toBe(
      "refresh_failed",
    );
  });

  it("validates codes and request ids to strict allowlists", () => {
    expect(safeProviderErrorCode("Invalid Request / 400")).toBeNull();
    expect(safeProviderErrorCode("Rate_Limit.Exceeded")).toBe("rate_limit.exceeded");
    expect(safeProviderErrorCode("x".repeat(65))).toBeNull();
    expect(safeProviderRequestId("bad request id")).toBeNull();
    expect(safeProviderRequestId("req_123:abc-XYZ.1")).toBe("req_123:abc-XYZ.1");
    expect(safeProviderRequestId("x".repeat(129))).toBeNull();
  });

  it("reduces content-type and cf-mitigated headers to fixed allowlisted flags and parses RFC 6749 error strings", () => {
    expect(classifyProviderContentType("application/json; charset=utf-8")).toBe("json");
    expect(classifyProviderContentType("application/problem+json")).toBe("json");
    expect(classifyProviderContentType("text/event-stream; charset=utf-8")).toBe("event_stream");
    expect(classifyProviderContentType("text/html; charset=utf-8")).toBe("html");
    expect(classifyProviderContentType("text/plain")).toBe("text");
    expect(classifyProviderContentType("application/octet-stream; secret=1")).toBe("other");
    expect(classifyProviderContentType("")).toBeNull();
    expect(classifyProviderContentType(null)).toBeNull();
    expect(safeProviderContentType("html")).toBe("html");
    expect(safeProviderContentType("text/html")).toBeNull();

    expect(classifyProviderCfMitigated("challenge")).toBe("challenge");
    expect(classifyProviderCfMitigated("  CHALLENGE ")).toBe("challenge");
    expect(classifyProviderCfMitigated("arbitrary-secret-value")).toBe("other");
    expect(classifyProviderCfMitigated("")).toBeNull();
    expect(classifyProviderCfMitigated(undefined)).toBeNull();
    expect(safeProviderCfMitigated("challenge")).toBe("challenge");
    expect(safeProviderCfMitigated("arbitrary-secret-value")).toBeNull();

    expect(
      parseUpstreamErrorBody(
        JSON.stringify({ error: "invalid_grant", error_description: "secret token info" }),
      ),
    ).toEqual({ code: "invalid_grant", param: null });
    expect(
      parseUpstreamErrorBody(JSON.stringify({ error: "bad secret / message" })),
    ).toEqual({ code: null, param: null });
  });

  it("validates upstream error params against a strict allowlist of known fields", () => {
    expect(safeProviderErrorParam("reasoning.effort")).toBe("reasoning.effort");
    expect(safeProviderErrorParam("  Text.Verbosity ")).toBe("text.verbosity");
    expect(safeProviderErrorParam("max_output_tokens")).toBe("max_output_tokens");
    expect(safeProviderErrorParam("reasoning.summary")).toBe("reasoning.summary");
    expect(safeProviderErrorParam("prompt_cache_key")).toBe("prompt_cache_key");
    expect(safeProviderErrorParam("tools")).toBe("tools");
    expect(safeProviderErrorParam("input")).toBe("input");
    expect(safeProviderErrorParam("messages")).toBe("messages");
    expect(safeProviderErrorParam("bad param / secret")).toBeNull();
    expect(safeProviderErrorParam("sk_live_secret123")).toBeNull();
    expect(safeProviderErrorParam("unknown_field")).toBeNull();
    expect(safeProviderErrorParam("reasoning.effort; drop table")).toBeNull();
    expect(safeProviderErrorParam("__proto__")).toBeNull();
    expect(safeProviderErrorParam("constructor")).toBeNull();
    expect(safeProviderErrorParam("")).toBeNull();
    expect(safeProviderErrorParam(123)).toBeNull();
    expect(safeProviderErrorParam(null)).toBeNull();

    expect(
      parseUpstreamErrorBody(
        JSON.stringify({ error: { code: "unsupported_value", param: "reasoning.effort" } }),
      ),
    ).toEqual({ code: "unsupported_value", param: "reasoning.effort" });
    expect(
      parseUpstreamErrorBody(JSON.stringify({ code: "invalid_request", param: "text.verbosity" })),
    ).toEqual({ code: "invalid_request", param: "text.verbosity" });
    expect(
      parseUpstreamErrorBody(JSON.stringify({ detail: { code: "bad_param", param: "temperature" } })),
    ).toEqual({ code: "bad_param", param: "temperature" });
    expect(
      parseUpstreamErrorBody(
        JSON.stringify({
          error: {
            code: "unsupported_value",
            param: "user_secret_token",
            message: "Unsupported value for param: reasoning.effort",
          },
        }),
      ),
    ).toEqual({ code: "unsupported_value", param: null });
  });

  it("records allowlisted upstream error param without exposing it to users", async () => {
    const checked = await customChecked();
    expect(checked.ok).toBe(true);
    if (!checked.ok) return;
    const events: ProviderErrorEvent[] = [];
    const fetchImpl = (async () =>
      Response.json(
        {
          error: {
            code: "unsupported_value",
            param: "reasoning.effort",
            message: "Unsupported value: 'none' is not supported with this model.",
          },
        },
        { status: 400, headers: { "content-type": "application/json" } },
      )) as typeof fetch;
    const runtime = createModelRuntime(
      checked.connection,
      { CUSTOM_API_KEY: "test-key" },
      { onProviderError: (event) => events.push(event) },
    );
    const model = runtime.models.getModel("custom", "test-model")!;
    const result = await runtime.models
      .streamSimple(
        model,
        { messages: [{ role: "user", content: "hello", timestamp: 1 }] },
        { fetch: fetchImpl },
      )
      .result();
    expect(result.stopReason).toBe("error");
    expect(events).toHaveLength(1);
    expect(events[0]?.code).toBe("unsupported_value");
    expect(events[0]?.param).toBe("reasoning.effort");
    expect(events[0]?.reason).toBe("request_rejected");
    const copy = providerFailureText("", events[0]);
    expect(copy).toBe("The custom endpoint rejected the request (400).");
    expect(copy).not.toContain("reasoning.effort");
    expect(copy).not.toContain("unsupported_value");
  });

  it("never writes upstream text, secrets or prompts anywhere in provider events", async () => {
    const checked = await customChecked();
    expect(checked.ok).toBe(true);
    if (!checked.ok) return;
    const events: ProviderErrorEvent[] = [];
    const longPrompt = `${"A".repeat(180)}TAIL_SECRET_MARKER_123`;
    const basic = btoa("bob:hunter2");
    const provided = ["shortkey", "123"].join("");
    const urlPass = ["urlpass", "123"].join("");
    const authToken = ["auth", "tokenvalue"].join("-");
    const digest = ["digest", "responsevalue"].join("-");
    const spacedToken = ["space", "tokenvalue"].join("-");
    const accessToken = ["access", "tokenvalue"].join("-");
    const customKey = ["custom", "keyvalue"].join("-");
    const leakedText = [
      "hi",
      "content part secret",
      "tool argument secret",
      "other content secret",
      "TAIL_SECRET_MARKER_123",
      "system secret instructions",
      "developer secret instructions",
      basic,
      provided,
      urlPass,
      authToken,
      digest,
      spacedToken,
      accessToken,
      customKey,
      "querysecret",
    ];
    const fetchImpl = (async () =>
      new Response(
        JSON.stringify({
          error: {
            message: [
              `400 Authorization: Basic ${basic}`,
              `Authorization: Token ${authToken}`,
              `Authorization: Digest username=alice, response=${digest}`,
              `Invalid API key provided: ${provided}`,
              `Invalid key: ${customKey}`,
              `token ${spacedToken}`,
              `access_token ${accessToken}`,
              "echo hi content part secret tool argument secret other content secret",
              "TAIL_SECRET_MARKER_123 system secret instructions developer secret instructions",
              `https://user:${urlPass}@example.test?token=querysecret`,
            ].join(" "),
            code: "Bad Code / spaces",
            param: "bad param / querysecret",
          },
        }),
        {
          status: 400,
          headers: {
            "content-type": "application/json",
            "x-request-id": "bad request id",
          },
        },
      )) as typeof fetch;
    const runtime = createModelRuntime(
      checked.connection,
      { CUSTOM_API_KEY: "test-key" },
      { onProviderError: (event) => events.push(event) },
    );
    const model = runtime.models.getModel("custom", "test-model")!;
    const result = await runtime.models
      .streamSimple(
        model,
        {
          messages: [
            { role: "system", content: "system secret instructions", timestamp: 0 },
            { role: "user", content: "hi", timestamp: 1 },
            { role: "user", content: [{ type: "text", text: "content part secret" }], timestamp: 2 },
            { role: "user", content: longPrompt, timestamp: 3 },
            { role: "user", content: "other content secret", timestamp: 4 },
            {
              role: "assistant",
              content: [
                {
                  type: "toolCall",
                  id: "call_1",
                  name: "run_exec",
                  arguments: { nested: { value: "tool argument secret" } },
                },
              ],
              api: "openai-completions",
              provider: "custom",
              model: "test-model",
              usage: {
                input: 0,
                output: 0,
                cacheRead: 0,
                cacheWrite: 0,
                totalTokens: 0,
                cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
              },
              stopReason: "toolUse",
              timestamp: 5,
            },
          ],
        },
        { fetch: fetchImpl },
      )
      .result();
    expect(result.stopReason).toBe("error");
    expect(events).toHaveLength(1);
    const event = events[0]!;
    expect(event.status).toBe(400);
    expect(event.code).toBeNull();
    expect(event.param).toBeNull();
    expect(event.requestId).toBeNull();
    expect(event.reason).toBe("auth");
    const serialized = JSON.stringify(events);
    for (const leaked of [...leakedText, "Bad Code / spaces", "bad param / querysecret"]) {
      expect(serialized).not.toContain(leaked);
    }
    // The original upstream text stays inside the run so pi can classify it.
    expect(result.errorMessage).toContain("Bad Code / spaces");
    const copy = providerFailureText("", event);
    expect(copy).toBe("The model connection rejected the key.");
    for (const leaked of leakedText) expect(copy).not.toContain(leaked);
  });

  it("classifies network failures without leaking their message", async () => {
    const checked = await customChecked();
    expect(checked.ok).toBe(true);
    if (!checked.ok) return;
    const events: ProviderErrorEvent[] = [];
    const fetchImpl = (async () => {
      throw new TypeError("fetch failed with network-secret-value");
    }) as typeof fetch;
    const runtime = createModelRuntime(
      checked.connection,
      { CUSTOM_API_KEY: "test-key" },
      { onProviderError: (event) => events.push(event) },
    );
    const model = runtime.models.getModel("custom", "test-model")!;
    const result = await runtime.models
      .streamSimple(
        model,
        { messages: [{ role: "user", content: "hello", timestamp: 1 }] },
        { fetch: fetchImpl },
      )
      .result();
    expect(result.stopReason).toBe("error");
    expect(events).toHaveLength(1);
    expect(events[0]?.reason).toBe("network");
    expect(JSON.stringify(events)).not.toContain("network-secret-value");
    expect(providerFailureText("", events[0])).toBe(
      "The model connection could not be reached.",
    );
  });

  it("preserves context-overflow error text inside the run for 400 and 413", async () => {
    for (const [status, payload, marker] of [
      [
        400,
        { error: { message: "prompt is too long: 250000 tokens > 200000 maximum" } },
        "prompt is too long",
      ],
      [
        413,
        { error: { message: "Request exceeds the maximum size", type: "request_too_large" } },
        "request_too_large",
      ],
    ] as const) {
      const checked = await customChecked();
      expect(checked.ok).toBe(true);
      if (!checked.ok) return;
      const events: ProviderErrorEvent[] = [];
      const fetchImpl = (async () =>
        Response.json(payload, {
          status,
          headers: { "content-type": "application/json" },
        })) as typeof fetch;
      const runtime = createModelRuntime(
        checked.connection,
        { CUSTOM_API_KEY: "test-key" },
        { onProviderError: (event) => events.push(event) },
      );
      const model = runtime.models.getModel("custom", "test-model")!;
      const result = await runtime.models
        .streamSimple(
          model,
          { messages: [{ role: "user", content: "hello", timestamp: 1 }] },
          { fetch: fetchImpl },
        )
        .result();
      expect(result.stopReason).toBe("error");
      expect(result.errorMessage).toContain(marker);
      expect(isContextOverflow(result)).toBe(true);
      expect(events).toHaveLength(1);
      expect(events[0]?.reason).toBe("context_overflow");
      expect(providerFailureText("", events[0])).toContain("too long");
    }
  });

  it("preserves retryable mid-stream error text after HTTP 200", async () => {
    const cases: Array<[string, string, boolean?]> = [
      ["overloaded_error", "provider_error", true],
      ["service temporarily unavailable", "provider_error", true],
      ["server_error", "provider_error", true],
      ["connection closed", "network", true],
      ["stream ended before message_stop", "stream_incomplete", true],
      ["529 overloaded_error", "provider_error", true],
      ["rate limit", "rate_limit", true],
      ["529", "provider_error", false],
    ];
    for (const [message, expectedReason, retryable = true] of cases) {
      const checked = await customChecked();
      expect(checked.ok).toBe(true);
      if (!checked.ok) return;
      const events: ProviderErrorEvent[] = [];
      const fetchImpl = (async () => {
        const chunk = {
          id: "chatcmpl-test",
          object: "chat.completion.chunk",
          created: 1,
          model: "test-model",
          choices: [{ index: 0, delta: {}, finish_reason: message }],
        };
        return new Response(`data: ${JSON.stringify(chunk)}\n\ndata: [DONE]\n\n`, {
          status: 200,
          headers: { "content-type": "text/event-stream" },
        });
      }) as typeof fetch;
      const runtime = createModelRuntime(
        checked.connection,
        { CUSTOM_API_KEY: "test-key" },
        { onProviderError: (event) => events.push(event) },
      );
      const model = runtime.models.getModel("custom", "test-model")!;
      const result = await runtime.models
        .streamSimple(
          model,
          { messages: [{ role: "user", content: "hello", timestamp: 1 }] },
          { fetch: fetchImpl },
        )
        .result();
      expect(result.stopReason).toBe("error");
      expect(result.errorMessage).toBe(`Provider finish_reason: ${message}`);
      expect(isRetryableAssistantError(result)).toBe(retryable);
      expect(events).toHaveLength(1);
      expect(events[0]?.reason).toBe(expectedReason);
    }
  });

  it("does not log aborted requests as provider failures", async () => {
    const checked = await customChecked();
    expect(checked.ok).toBe(true);
    if (!checked.ok) return;
    const events: ProviderErrorEvent[] = [];
    const controller = new AbortController();
    controller.abort();
    const fetchImpl = (async (_input: RequestInfo | URL, init?: RequestInit) => {
      if (init?.signal?.aborted) throw new DOMException("aborted", "AbortError");
      return new Response("{}", { status: 500 });
    }) as typeof fetch;
    const runtime = createModelRuntime(
      checked.connection,
      { CUSTOM_API_KEY: "test-key" },
      { onProviderError: (event) => events.push(event) },
    );
    const model = runtime.models.getModel("custom", "test-model")!;
    const result = await runtime.models
      .streamSimple(
        model,
        { messages: [{ role: "user", content: "hello", timestamp: 1 }] },
        { fetch: fetchImpl, signal: controller.signal },
      )
      .result();
    expect(result.stopReason).toBe("aborted");
    expect(events).toHaveLength(0);
  });

  it("never echoes raw upstream message text in user copy", () => {
    expect(
      providerFailureText("400: {\"error\":{\"message\":\"secret prompt echo\"}}"),
    ).toBe("The model provider rejected the request (400).");
    expect(providerFailureText("502: sensitive upstream body")).toBe(
      "The model provider had a hiccup (502). Try again.",
    );
    expect(providerFailureText("database connection failed while saving memory")).toBe(
      "The model could not complete the reply.",
    );
    expect(providerFailureText("400: Prompt is too long: 250000 tokens > 200000 maximum")).toBe(
      "That conversation is too long for this model now. Start a new chat or let me trim it.",
    );
    expect(
      providerFailureText("", {
        provider: "chatgpt-legacy",
        model: "gpt-6.2-sol",
        status: 401,
        code: null,
        param: null,
        reason: "refresh_expired",
        requestId: null,
      }),
    ).toContain("ChatGPT connection expired");
    expect(
      providerFailureText("", {
        provider: "custom",
        model: "test-model",
        status: null,
        code: null,
        param: null,
        reason: "network",
        requestId: null,
      }),
    ).toBe("The model connection could not be reached.");
    expect(
      providerFailureText("", {
        provider: "custom",
        model: "test-model",
        status: null,
        code: null,
        param: null,
        reason: "timeout",
        requestId: null,
      }),
    ).toBe("The model connection could not be reached.");
    for (const edgeCase of [
      { contentType: "html" as const, cfMitigated: "challenge" as const },
      { contentType: "html" as const, cfMitigated: null },
      { contentType: "json" as const, cfMitigated: "challenge" as const },
      { contentType: "other" as const, cfMitigated: "other" as const },
    ]) {
      const copy = providerFailureText("", {
        provider: "chatgpt-legacy",
        model: "gpt-6.2-sol",
        status: 403,
        code: null,
        param: null,
        reason: "auth",
        requestId: "a6f0fcf1f84b8329-KIX",
        ...edgeCase,
      });
      expect(copy).toBe("ChatGPT blocked this request temporarily. Try again.");
      expect(copy).not.toMatch(/reconnect|key/i);
    }
    expect(
      providerFailureText("", {
        provider: "chatgpt-legacy",
        model: "gpt-6.2-sol",
        status: 403,
        code: null,
        param: null,
        reason: "auth",
        requestId: null,
        contentType: "json",
        cfMitigated: null,
      }),
    ).toBe("The model connection rejected the key.");
    expect(
      providerFailureText("", {
        provider: "chatgpt-legacy",
        model: "gpt-6.2-sol",
        status: 401,
        code: null,
        param: null,
        reason: "auth",
        requestId: null,
        contentType: "json",
        cfMitigated: null,
      }),
    ).toBe("The model connection rejected the key.");
  });
});
