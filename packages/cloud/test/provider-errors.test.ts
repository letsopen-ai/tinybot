import { describe, expect, it } from "vitest";
import { createModelRuntime } from "../src/models/connections";
import {
  providerFailureText,
  safeProviderErrorCode,
  safeProviderRequestId,
  sanitizeProviderErrorMessage,
} from "../src/models/provider-errors";
import { checkConnection } from "../src/models/connections";
import type { ProviderErrorEvent } from "../src/models/provider-errors";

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
  it("redacts auth basic, short provider keys, arbitrary keys, URLs and secrets", () => {
    const basic = btoa("alice:hunter2");
    const provided = ["abc", "123", "XYZ"].join("");
    const urlPass = ["hunter", "2"].join("");
    const querySecret = ["query", "secret"].join("");
    const standalone = ["A1b2C3d4E5f6G7h8", "I9j0K1l2M3n4"].join("");
    const cleaned = sanitizeProviderErrorMessage(
      `401 Authorization: Basic ${basic} Invalid API key provided: ${provided} api_key=${provided} password=${urlPass} https://user:${urlPass}@example.test/path?token=${querySecret} /v1/chat?api_key=${querySecret} token ${standalone}`,
    );
    for (const leaked of [basic, provided, urlPass, querySecret, standalone]) {
      expect(cleaned).not.toContain(leaked);
    }
    expect(cleaned).not.toContain("alice");
  });

  it("validates codes and request ids to strict allowlists", () => {
    expect(safeProviderErrorCode("Invalid Request / 400")).toBeNull();
    expect(safeProviderErrorCode("Rate_Limit.Exceeded")).toBe("rate_limit.exceeded");
    expect(safeProviderErrorCode("x".repeat(65))).toBeNull();
    expect(safeProviderRequestId("bad request id")).toBeNull();
    expect(safeProviderRequestId("req_123:abc-XYZ.1")).toBe("req_123:abc-XYZ.1");
    expect(safeProviderRequestId("x".repeat(129))).toBeNull();
  });

  it("removes short prompts, partial tails, content parts and tool arguments", async () => {
    const checked = await customChecked();
    expect(checked.ok).toBe(true);
    if (!checked.ok) return;
    const events: ProviderErrorEvent[] = [];
    const longPrompt = `${"A".repeat(180)}TAIL_SECRET_MARKER_123`;
    const basic = btoa("bob:hunter2");
    const provided = ["shortkey", "123"].join("");
    const urlPass = ["urlpass", "123"].join("");
    const leakedText = [
      "hi",
      "content part secret",
      "tool argument secret",
      "other content secret",
      "TAIL_SECRET_MARKER_123",
      basic,
      provided,
      urlPass,
      "querysecret",
    ];
    const fetchImpl = (async () =>
      new Response(
        JSON.stringify({
          error: {
            message: `400 Authorization: Basic ${basic} Invalid API key provided: ${provided} echo hi content part secret tool argument secret other content secret TAIL_SECRET_MARKER_123 https://user:${urlPass}@example.test?token=querysecret`,
            code: "Bad Code / spaces",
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
    expect(event.requestId).toBeNull();
    for (const leaked of [...leakedText, "Bad Code / spaces"]) {
      expect(event.message).not.toContain(leaked);
    }
    const copy = providerFailureText("", event);
    expect(copy).toBe("The custom endpoint rejected the request (400).");
    for (const leaked of leakedText) expect(copy).not.toContain(leaked);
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
  });
});
