import { deflateSync } from "node:zlib";
import type { RouteConfig, RouteId } from "./routes.js";
import { classifyShanghaiWindow, type ShanghaiWindow } from "./metrics.js";
import { validateTinyBotJsonRenderReply } from "./json-render-validator.js";

export type ProbeName =
  | "thinking-disabled"
  | "vision"
  | "tool-calls"
  | "streaming"
  | "json-render-with-tools";

export interface ProbeRecord {
  readonly timestamp: string;
  readonly shanghaiIso: string;
  readonly shanghaiWindow: ShanghaiWindow;
  readonly routeId: RouteId;
  readonly routeName: string;
  readonly requestedModel: string;
  readonly servedModel: string | null;
  readonly probe: ProbeName;
  readonly iteration: number;
  readonly httpStatus: number | null;
  readonly latencyMs: number;
  readonly ttftMs: number | null;
  readonly passed: boolean;
  readonly checks: Record<string, boolean>;
  readonly errorCode: string | null;
  readonly errorDetail: string | null;
  readonly gatewayHeaders: Record<string, string>;
}

/** Generates a valid minimal 16x16 solid-teal PNG as base64 (for real vision probes). */
export function makeSamplePngBase64(): string {
  const width = 16;
  const height = 16;
  const raw = Buffer.alloc((width * 3 + 1) * height);
  for (let y = 0; y < height; y++) {
    const rowStart = y * (width * 3 + 1);
    raw[rowStart] = 0; // filter: None
    for (let x = 0; x < width; x++) {
      const px = rowStart + 1 + x * 3;
      raw[px] = 0x17; // tinyBot Mint Deep #17A673
      raw[px + 1] = 0xa6;
      raw[px + 2] = 0x73;
    }
  }

  const crcTable = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    crcTable[n] = c >>> 0;
  }
  const crc32 = (buf: Buffer): number => {
    let c = 0xffffffff;
    for (const byte of buf) {
      c = crcTable[(c ^ byte) & 0xff] ^ (c >>> 8);
    }
    return (c ^ 0xffffffff) >>> 0;
  };

  const chunk = (type: string, data: Buffer): Buffer => {
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length, 0);
    const typeBuf = Buffer.from(type, "ascii");
    const crcBuf = Buffer.alloc(4);
    crcBuf.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
    return Buffer.concat([len, typeBuf, data, crcBuf]);
  };

  const sig = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 2; // color type: RGB
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const idat = deflateSync(raw);
  const png = Buffer.concat([
    sig,
    chunk("IHDR", ihdr),
    chunk("IDAT", idat),
    chunk("IEND", Buffer.alloc(0)),
  ]);
  return png.toString("base64");
}

const TINYBOT_BROKER_TOOLS = [
  {
    type: "function",
    function: {
      name: "cua_screenshot",
      description: "Capture a screenshot from a paired machine.",
      parameters: {
        type: "object",
        properties: {
          machine: { type: "string", description: "Target machine short name, e.g. mbp" },
        },
        required: ["machine"],
        additionalProperties: false,
      },
    },
  },
  {
    type: "function",
    function: {
      name: "cua_click",
      description: "Click coordinates or an accessibility target on a paired machine.",
      parameters: {
        type: "object",
        properties: {
          machine: { type: "string" },
          x: { type: "number" },
          y: { type: "number" },
        },
        required: ["machine", "x", "y"],
        additionalProperties: false,
      },
    },
  },
];

function extractSafeGatewayHeaders(headers: Headers): Record<string, string> {
  const safeKeys = [
    "cf-aig-cache-status",
    "cf-aig-log-id",
    "cf-aig-step",
    "x-model-version",
    "x-request-id",
    "x-ratelimit-remaining-requests",
  ];
  const out: Record<string, string> = {};
  for (const key of safeKeys) {
    const val = headers.get(key);
    if (val !== null) out[key] = val;
  }
  return out;
}

function buildProbePayload(route: RouteConfig, probe: ProbeName): Record<string, unknown> {
  const base: Record<string, unknown> = {
    model: route.model,
    temperature: 0,
    max_tokens: 512,
    ...route.thinkingDisabledParams,
  };

  if (probe === "thinking-disabled") {
    return {
      ...base,
      messages: [
        { role: "system", content: "Reply briefly and directly without chain-of-thought." },
        { role: "user", content: "What is 17 + 25? Reply with just the number." },
      ],
    };
  }

  if (probe === "vision") {
    const pngB64 = makeSamplePngBase64();
    return {
      ...base,
      messages: [
        {
          role: "user",
          content: [
            { type: "text", text: "What dominant color is shown in this 16x16 screenshot?" },
            {
              type: "image_url",
              image_url: { url: `data:image/png;base64,${pngB64}` },
            },
          ],
        },
      ],
    };
  }

  if (probe === "tool-calls") {
    return {
      ...base,
      tools: TINYBOT_BROKER_TOOLS,
      tool_choice: "auto",
      parallel_tool_calls: false,
      messages: [
        {
          role: "system",
          content:
            "Available machines: mbp (macOS, online; screen). Always call native tools; never emit tool calls as plain text.",
        },
        {
          role: "user",
          content: "Take a screenshot of mbp first, and only issue one tool call.",
        },
      ],
    };
  }

  if (probe === "streaming") {
    return {
      ...base,
      stream: true,
      messages: [
        { role: "user", content: "List three short words describing tinyBot, comma-separated." },
      ],
    };
  }

  // probe === "json-render-with-tools"
  return {
    ...base,
    tools: TINYBOT_BROKER_TOOLS,
    tool_choice: "auto",
    parallel_tool_calls: false,
    messages: [
      {
        role: "system",
        content: [
          "You are tinyBot. You have broker tools available, and you can also embed ONE inline json-render block in a ```spec fence using RFC 6902 JSON Patch lines.",
          "Allowed components ONLY: ReplyStack (root), TextBlock, ReplyCard, SuggestedReply.",
          "Allowed action ONLY: REPLY_ACTION. Never emit watch, onSuccess, onError, or labels Approve/Stop/Pause.",
          "Do NOT call a tool right now; reply with brief prose followed by a single ```spec fence showing a ReplyStack containing a ReplyCard and one SuggestedReply button.",
        ].join("\n"),
      },
      {
        role: "user",
        content: "Show me a summary card for mbp status with one suggested follow-up button.",
      },
    ],
  };
}

interface ChatCompletionMessage {
  content?: string | null;
  reasoning_content?: string | null;
  tool_calls?: Array<{
    id?: string;
    type?: string;
    function?: { name?: string; arguments?: string };
  }>;
}

interface ChatCompletionResponse {
  model?: string;
  choices?: Array<{ message?: ChatCompletionMessage; finish_reason?: string }>;
  error?: { code?: string | number; message?: string };
  errors?: Array<{ code?: string | number; message?: string }>;
}

function extractErrorCode(status: number, bodyText: string): { code: string; detail: string } {
  try {
    const parsed = JSON.parse(bodyText) as ChatCompletionResponse;
    const cfErr = parsed.errors?.[0];
    if (cfErr) {
      return {
        code: String(cfErr.code ?? status),
        detail: String(cfErr.message ?? bodyText).slice(0, 300),
      };
    }
    if (parsed.error) {
      return {
        code: String(parsed.error.code ?? status),
        detail: String(parsed.error.message ?? bodyText).slice(0, 300),
      };
    }
  } catch {
    // Non-JSON error body
  }
  return { code: `HTTP_${status}`, detail: bodyText.slice(0, 300) };
}

export async function runProbe(
  route: RouteConfig,
  probe: ProbeName,
  iteration: number,
  options?: { fetchImpl?: typeof fetch; timeoutMs?: number }
): Promise<ProbeRecord> {
  const fetchFn = options?.fetchImpl ?? fetch;
  const timeoutMs = options?.timeoutMs ?? 30_000;
  const now = new Date();
  const { window: shanghaiWindow, shanghaiIso } = classifyShanghaiWindow(now);
  const payload = buildProbePayload(route, probe);

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const t0 = performance.now();

  try {
    const res = await fetchFn(route.endpointUrl, {
      method: "POST",
      headers: route.headers,
      body: JSON.stringify(payload),
      signal: controller.signal,
    });

    const gatewayHeaders = extractSafeGatewayHeaders(res.headers);

    if (!res.ok) {
      const errBody = await res.text();
      const elapsed = Math.round((performance.now() - t0) * 100) / 100;
      const { code, detail } = extractErrorCode(res.status, errBody);
      return {
        timestamp: now.toISOString(),
        shanghaiIso,
        shanghaiWindow,
        routeId: route.id,
        routeName: route.name,
        requestedModel: route.model,
        servedModel: res.headers.get("x-model-version"),
        probe,
        iteration,
        httpStatus: res.status,
        latencyMs: elapsed,
        ttftMs: null,
        passed: false,
        checks: { httpOk: false },
        errorCode: code,
        errorDetail: detail,
        gatewayHeaders,
      };
    }

    if (probe === "streaming") {
      let ttftMs: number | null = null;
      let servedModel: string | null = res.headers.get("x-model-version");
      let chunkCount = 0;
      let sawDone = false;
      let accumulatedText = "";
      let sawReasoningDelta = false;

      const reader = res.body?.getReader();
      if (!reader) {
        throw new Error("Streaming response had no readable body");
      }
      const decoder = new TextDecoder();
      let buffer = "";

      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        const lines = buffer.split(/\r?\n/);
        buffer = lines.pop() ?? "";
        for (const rawLine of lines) {
          const line = rawLine.trim();
          if (!line.startsWith("data:")) continue;
          const data = line.slice(5).trim();
          if (data === "[DONE]") {
            sawDone = true;
            continue;
          }
          try {
            const parsed = JSON.parse(data) as {
              model?: string;
              choices?: Array<{ delta?: { content?: string; reasoning_content?: string } }>;
            };
            if (parsed.model && !servedModel) servedModel = parsed.model;
            const delta = parsed.choices?.[0]?.delta;
            if (delta?.reasoning_content) sawReasoningDelta = true;
            if (delta?.content) {
              if (ttftMs === null) {
                ttftMs = Math.round((performance.now() - t0) * 100) / 100;
              }
              accumulatedText += delta.content;
              chunkCount++;
            }
          } catch {
            // Ignore SSE keepalive or non-JSON comment frames
          }
        }
      }

      const latencyMs = Math.round((performance.now() - t0) * 100) / 100;
      const checks = {
        httpOk: true,
        receivedChunks: chunkCount > 0,
        nonEmptyText: accumulatedText.trim().length > 0,
        sawDone,
        thinkingDisabled: !sawReasoningDelta,
      };
      const passed = checks.httpOk && checks.receivedChunks && checks.nonEmptyText && checks.thinkingDisabled;

      return {
        timestamp: now.toISOString(),
        shanghaiIso,
        shanghaiWindow,
        routeId: route.id,
        routeName: route.name,
        requestedModel: route.model,
        servedModel,
        probe,
        iteration,
        httpStatus: res.status,
        latencyMs,
        ttftMs,
        passed,
        checks,
        errorCode: passed ? null : "STREAM_CHECK_FAILED",
        errorDetail: passed ? null : JSON.stringify(checks),
        gatewayHeaders,
      };
    }

    const body = (await res.json()) as ChatCompletionResponse;
    const latencyMs = Math.round((performance.now() - t0) * 100) / 100;
    const msg = body.choices?.[0]?.message;
    const servedModel = body.model ?? res.headers.get("x-model-version");
    const content = typeof msg?.content === "string" ? msg.content : "";
    const reasoning = typeof msg?.reasoning_content === "string" ? msg.reasoning_content : "";
    const thinkingDisabled = reasoning.trim().length === 0;

    if (probe === "thinking-disabled") {
      const checks = {
        httpOk: true,
        hasAnswer: content.includes("42"),
        thinkingDisabled,
        servedModelLogged: Boolean(servedModel),
      };
      const passed = checks.httpOk && checks.hasAnswer && checks.thinkingDisabled;
      return {
        timestamp: now.toISOString(),
        shanghaiIso,
        shanghaiWindow,
        routeId: route.id,
        routeName: route.name,
        requestedModel: route.model,
        servedModel: servedModel ?? null,
        probe,
        iteration,
        httpStatus: res.status,
        latencyMs,
        ttftMs: null,
        passed,
        checks,
        errorCode: passed ? null : "THINKING_CHECK_FAILED",
        errorDetail: passed ? null : JSON.stringify(checks),
        gatewayHeaders,
      };
    }

    if (probe === "vision") {
      const checks = {
        httpOk: true,
        nonEmptyDescription: content.trim().length > 0,
        thinkingDisabled,
      };
      const passed = checks.httpOk && checks.nonEmptyDescription && checks.thinkingDisabled;
      return {
        timestamp: now.toISOString(),
        shanghaiIso,
        shanghaiWindow,
        routeId: route.id,
        routeName: route.name,
        requestedModel: route.model,
        servedModel: servedModel ?? null,
        probe,
        iteration,
        httpStatus: res.status,
        latencyMs,
        ttftMs: null,
        passed,
        checks,
        errorCode: passed ? null : "VISION_CHECK_FAILED",
        errorDetail: passed ? null : JSON.stringify(checks),
        gatewayHeaders,
      };
    }

    if (probe === "tool-calls") {
      const toolCalls = msg?.tool_calls ?? [];
      const firstCall = toolCalls[0];
      let validArgs = false;
      if (firstCall?.function?.arguments) {
        try {
          const parsedArgs = JSON.parse(firstCall.function.arguments) as Record<string, unknown>;
          validArgs = typeof parsedArgs.machine === "string" && parsedArgs.machine.length > 0;
        } catch {
          validArgs = false;
        }
      }
      const noTextToolLeak = !content.includes("<tool_call>") && !content.includes('{"steps"');
      const checks = {
        httpOk: true,
        nativeToolCallPresent: toolCalls.length >= 1,
        singleToolCallRespected: toolCalls.length === 1,
        validToolName: firstCall?.function?.name === "cua_screenshot",
        validJsonArgs: validArgs,
        hasToolCallId: Boolean(firstCall?.id),
        noTextToolLeak,
        thinkingDisabled,
      };
      const passed = Object.values(checks).every(Boolean);
      return {
        timestamp: now.toISOString(),
        shanghaiIso,
        shanghaiWindow,
        routeId: route.id,
        routeName: route.name,
        requestedModel: route.model,
        servedModel: servedModel ?? null,
        probe,
        iteration,
        httpStatus: res.status,
        latencyMs,
        ttftMs: null,
        passed,
        checks,
        errorCode: passed ? null : "TOOL_CALL_CHECK_FAILED",
        errorDetail: passed ? null : JSON.stringify(checks),
        gatewayHeaders,
      };
    }

    // probe === "json-render-with-tools"
    const validation = validateTinyBotJsonRenderReply(content);
    const checks = {
      httpOk: true,
      singleSpecFence: validation.fenceCount === 1,
      validJsonRenderSpec: validation.valid,
      noUnwantedToolCall: (msg?.tool_calls ?? []).length === 0,
      thinkingDisabled,
    };
    const passed = Object.values(checks).every(Boolean);
    return {
      timestamp: now.toISOString(),
      shanghaiIso,
      shanghaiWindow,
      routeId: route.id,
      routeName: route.name,
      requestedModel: route.model,
      servedModel: servedModel ?? null,
      probe,
      iteration,
      httpStatus: res.status,
      latencyMs,
      ttftMs: null,
      passed,
      checks,
      errorCode: passed ? null : "JSON_RENDER_CHECK_FAILED",
      errorDetail: passed ? null : validation.errors.join("; "),
      gatewayHeaders,
    };
  } catch (error) {
    const latencyMs = Math.round((performance.now() - t0) * 100) / 100;
    return {
      timestamp: now.toISOString(),
      shanghaiIso,
      shanghaiWindow,
      routeId: route.id,
      routeName: route.name,
      requestedModel: route.model,
      servedModel: null,
      probe,
      iteration,
      httpStatus: null,
      latencyMs,
      ttftMs: null,
      passed: false,
      checks: { networkOk: false },
      errorCode: "NETWORK_OR_TIMEOUT",
      errorDetail: error instanceof Error ? error.message : String(error),
      gatewayHeaders: {},
    };
  } finally {
    clearTimeout(timer);
  }
}
