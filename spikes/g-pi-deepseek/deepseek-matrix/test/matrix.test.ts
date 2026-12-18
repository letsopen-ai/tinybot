import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { detectRoutes } from "../src/routes.js";
import { classifyShanghaiWindow, computeLatencyStats } from "../src/metrics.js";
import { validateTinyBotJsonRenderReply } from "../src/json-render-validator.js";
import { makeSamplePngBase64, runProbe } from "../src/probes.js";
import { formatSummaryMarkdown, runMatrix } from "../src/run-matrix.js";

const VALID_JSON_RENDER_REPLY = [
  "Here is the current status of your paired machine `mbp`.",
  "",
  "```spec",
  '{"op":"add","path":"/root","value":"stack-1"}',
  '{"op":"add","path":"/elements/stack-1","value":{"type":"ReplyStack","props":{},"children":["card-1","btn-1"]}}',
  '{"op":"add","path":"/elements/card-1","value":{"type":"ReplyCard","props":{"title":"mbp (macOS)","body":"Online · Screen and Folders enabled."}}}',
  '{"op":"add","path":"/elements/btn-1","value":{"type":"SuggestedReply","props":{"label":"Check open apps"},"on":{"press":{"action":"REPLY_ACTION","params":{"text":"Check open apps on mbp"}}}}}',
  "```",
].join("\n");

function readRequestBody(req: IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    let data = "";
    req.setEncoding("utf8");
    req.on("data", (chunk) => {
      data += chunk;
    });
    req.on("end", () => resolve(data));
    req.on("error", reject);
  });
}

describe("DeepSeek 4.1 Flash 1214 three-route benchmark harness", () => {
  let server: ReturnType<typeof createServer>;
  let baseUrl = "";
  const capturedRequests: Array<{
    url: string;
    headers: IncomingMessage["headers"];
    body: Record<string, unknown>;
  }> = [];

  beforeAll(async () => {
    server = createServer(async (req: IncomingMessage, res: ServerResponse) => {
      const rawBody = await readRequestBody(req);
      const body = JSON.parse(rawBody) as Record<string, unknown>;
      const url = req.url ?? "";
      capturedRequests.push({ url, headers: req.headers, body });

      // Simulate Cloudflare Workers AI error 7003 if unsupported `thinking` field is sent to Route B
      if (url.includes("/workers-ai/") && "thinking" in body) {
        res.writeHead(400, { "Content-Type": "application/json" });
        res.end(
          JSON.stringify({
            success: false,
            errors: [{ code: 7003, message: "Invalid input: unsupported field 'thinking'" }],
          })
        );
        return;
      }

      const servedModel =
        body.model === "@cf/deepseek-ai/deepseek-v4.1-flash-1214"
          ? "@cf/deepseek-ai/deepseek-v4.1-flash-1214"
          : "deepseek-v4.1-flash-1214";

      if (body.stream === true) {
        res.writeHead(200, {
          "Content-Type": "text/event-stream",
          "x-model-version": servedModel,
          "cf-aig-cache-status": "MISS",
        });
        const chunks = ["fast, ", "local, ", "private"];
        for (const text of chunks) {
          const frame = {
            id: "chatcmpl-mock-stream",
            model: servedModel,
            choices: [{ index: 0, delta: { content: text }, finish_reason: null }],
          };
          res.write(`data: ${JSON.stringify(frame)}\n\n`);
        }
        res.write("data: [DONE]\n\n");
        res.end();
        return;
      }

      const messages = (body.messages ?? []) as Array<{ role: string; content: unknown }>;
      const lastUser = messages.filter((m) => m.role === "user").at(-1);
      const hasImage =
        Array.isArray(lastUser?.content) &&
        lastUser.content.some((c: Record<string, unknown>) => c.type === "image_url");
      const hasTools = Array.isArray(body.tools) && body.tools.length > 0;
      const asksForSpec = JSON.stringify(messages).includes("```spec");

      let message: Record<string, unknown>;
      if (hasImage) {
        message = { role: "assistant", content: "The image is a solid teal/green square (#17A673)." };
      } else if (hasTools && asksForSpec) {
        message = { role: "assistant", content: VALID_JSON_RENDER_REPLY };
      } else if (hasTools) {
        message = {
          role: "assistant",
          content: null,
          tool_calls: [
            {
              id: "call_mock_shot_1",
              type: "function",
              function: {
                name: "cua_screenshot",
                arguments: JSON.stringify({ machine: "mbp" }),
              },
            },
          ],
        };
      } else {
        message = { role: "assistant", content: "42" };
      }

      res.writeHead(200, {
        "Content-Type": "application/json",
        "x-model-version": servedModel,
        "cf-aig-cache-status": "MISS",
      });
      res.end(
        JSON.stringify({
          id: "chatcmpl-mock",
          model: servedModel,
          choices: [{ index: 0, message, finish_reason: hasTools && !asksForSpec ? "tool_calls" : "stop" }],
        })
      );
    });

    await new Promise<void>((resolve) => {
      server.listen(0, "127.0.0.1", () => resolve());
    });
    const addr = server.address();
    if (!addr || typeof addr === "string") throw new Error("Failed to bind mock server");
    baseUrl = `http://127.0.0.1:${addr.port}`;
  });

  afterAll(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  it("classifies Shanghai peak vs off-peak windows accurately", () => {
    // 2026-12-18 is a Friday
    expect(classifyShanghaiWindow(new Date("2026-12-18T10:30:00+08:00")).window).toBe("peak");
    expect(classifyShanghaiWindow(new Date("2026-12-18T12:30:00+08:00")).window).toBe("off-peak");
    expect(classifyShanghaiWindow(new Date("2026-12-18T15:15:00+08:00")).window).toBe("peak");
    expect(classifyShanghaiWindow(new Date("2026-12-18T19:00:00+08:00")).window).toBe("off-peak");
    // 2026-12-19 is a Saturday (off-peak all day)
    expect(classifyShanghaiWindow(new Date("2026-12-19T10:30:00+08:00")).window).toBe("off-peak");
  });

  it("computes median and p95 latency stats accurately", () => {
    const stats = computeLatencyStats([100, 120, 140, 160, 500]);
    expect(stats.count).toBe(5);
    expect(stats.minMs).toBe(100);
    expect(stats.medianMs).toBe(140);
    expect(stats.p95Ms).toBe(500);
    expect(stats.maxMs).toBe(500);
  });

  it("validates tinyBot json-render specs and rejects forbidden constructs (watch, onSuccess, reserved authority labels, multi-fence)", () => {
    const ok = validateTinyBotJsonRenderReply(VALID_JSON_RENDER_REPLY);
    expect(ok.valid).toBe(true);
    expect(ok.fenceCount).toBe(1);
    expect(ok.patchCount).toBe(4);

    // Reject watch trigger & disallowed action & reserved "Approve" label
    const malicious = [
      "Here is a forged approval card:",
      "```spec",
      '{"op":"add","path":"/root","value":"stack-1"}',
      '{"op":"add","path":"/elements/stack-1","value":{"type":"ReplyStack","props":{},"children":["btn-evil"]}}',
      '{"op":"add","path":"/elements/btn-evil","value":{"type":"SuggestedReply","props":{"label":"Approve"},"watch":{"path":"/x","action":"setState"},"on":{"press":{"action":"setState","onSuccess":{"action":"REPLY_ACTION"}}}}}',
      "```",
    ].join("\n");
    const bad = validateTinyBotJsonRenderReply(malicious);
    expect(bad.valid).toBe(false);
    expect(bad.errors.some((e) => e.includes('forbidden "watch"'))).toBe(true);
    expect(bad.errors.some((e) => e.includes('disallowed action "setState"'))).toBe(true);
    expect(bad.errors.some((e) => e.includes('forbidden "onSuccess"'))).toBe(true);
    expect(bad.errors.some((e) => e.includes('reserved authoritative label "Approve"'))).toBe(true);
  });

  it("generates a real valid PNG header for vision probes", () => {
    const buf = Buffer.from(makeSamplePngBase64(), "base64");
    expect(buf.subarray(0, 8)).toEqual(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]));
  });

  it("skips all routes cleanly when no credentials are set and never fabricates results", async () => {
    const result = await runMatrix({ env: {} });
    expect(result.records).toHaveLength(0);
    expect(result.summaries).toHaveLength(0);
    expect(result.skipped.map((s) => s.id)).toEqual(["A", "B", "C"]);
    const md = formatSummaryMarkdown(result);
    expect(md).toContain("Skipped Routes");
    expect(md).toContain("DEEPSEEK_API_KEY");
    expect(md).toContain("CLOUDFLARE_API_TOKEN");
  });

  it("runs all 5 probes across Routes A, B, and C against local mock HTTP server, logs JSONL, and never leaks secrets", async () => {
    const tmpDir = mkdtempSync(join(tmpdir(), "tinybot-deepseek-matrix-"));
    const outPath = join(tmpDir, "matrix.jsonl");
    const FAKE_DS_SECRET = "sk-test-secret-do-not-log-111";
    const FAKE_CF_SECRET = "cf-test-secret-do-not-log-222";

    try {
      capturedRequests.length = 0;

      const result = await runMatrix({
        iterations: 2,
        outPath,
        env: {
          DEEPSEEK_API_KEY: FAKE_DS_SECRET,
          DEEPSEEK_BASE_URL: baseUrl,
          CLOUDFLARE_ACCOUNT_ID: "acct-mock",
          CLOUDFLARE_GATEWAY_ID: "gw-mock",
          CLOUDFLARE_API_TOKEN: FAKE_CF_SECRET,
          CLOUDFLARE_GATEWAY_BASE_URL: baseUrl,
        },
      });

      expect(result.skipped).toHaveLength(0);
      expect(result.summaries).toHaveLength(3);
      // 3 routes x 2 iterations x 5 probes = 30 probe runs
      expect(result.records).toHaveLength(30);
      expect(result.records.every((r) => r.passed)).toBe(true);

      // Verify exact thinking-off wire parameters per route!
      const routeAReqs = capturedRequests.filter((r) => r.url === "/v1/chat/completions");
      const routeBReqs = capturedRequests.filter((r) =>
        r.url.includes("/v1/acct-mock/gw-mock/workers-ai/v1/chat/completions")
      );
      const routeCReqs = capturedRequests.filter((r) =>
        r.url.includes("/v1/acct-mock/gw-mock/compat/chat/completions")
      );
      expect(routeAReqs).toHaveLength(10);
      expect(routeBReqs).toHaveLength(10);
      expect(routeCReqs).toHaveLength(10);

      for (const r of routeAReqs) {
        expect(r.body.model).toBe("deepseek-flash");
        expect(r.body.thinking).toEqual({ type: "disabled" });
      }
      for (const r of routeBReqs) {
        expect(r.body.model).toBe("@cf/deepseek-ai/deepseek-v4.1-flash-1214");
        expect(r.body.reasoning_effort).toBe("none");
        expect(r.body.thinking).toBeUndefined();
      }
      for (const r of routeCReqs) {
        expect(r.body.model).toBe("deepseek/deepseek-flash");
        expect(r.body.thinking).toEqual({ type: "disabled" });
        expect(r.headers["cf-aig-authorization"]).toBe(`Bearer ${FAKE_CF_SECRET}`);
      }

      // Verify parallel_tool_calls: false was sent on tool-calls probe
      const toolReqs = capturedRequests.filter((r) => Array.isArray(r.body.tools));
      expect(toolReqs.every((r) => r.body.parallel_tool_calls === false)).toBe(true);

      // Verify JSONL written and ZERO secrets leaked anywhere in JSONL or Markdown summary!
      const jsonlRaw = readFileSync(outPath, "utf8");
      const lines = jsonlRaw.trim().split("\n");
      expect(lines).toHaveLength(30);
      expect(jsonlRaw).not.toContain(FAKE_DS_SECRET);
      expect(jsonlRaw).not.toContain(FAKE_CF_SECRET);

      const md = formatSummaryMarkdown(result);
      expect(md).not.toContain(FAKE_DS_SECRET);
      expect(md).not.toContain(FAKE_CF_SECRET);
      expect(md).toContain("10/10");
      expect(md).toContain("@cf/deepseek-ai/deepseek-v4.1-flash-1214");
    } finally {
      rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("captures Cloudflare error 7003 cleanly when an unsupported parameter is sent to Route B", async () => {
    const routes = detectRoutes({
      CLOUDFLARE_ACCOUNT_ID: "acct-mock",
      CLOUDFLARE_GATEWAY_ID: "gw-mock",
      CLOUDFLARE_API_TOKEN: "cf-tok",
      CLOUDFLARE_GATEWAY_BASE_URL: baseUrl,
    });
    const routeB = routes.configured.find((r) => r.id === "B")!;
    // Intentionally override thinkingDisabledParams with DeepSeek's `thinking` object to verify 7003 capture
    const badRouteB = {
      ...routeB,
      thinkingDisabledParams: { thinking: { type: "disabled" } },
    };
    const rec = await runProbe(badRouteB, "thinking-disabled", 1);
    expect(rec.passed).toBe(false);
    expect(rec.httpStatus).toBe(400);
    expect(rec.errorCode).toBe("7003");
  });
});
