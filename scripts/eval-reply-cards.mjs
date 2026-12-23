#!/usr/bin/env node
// On-demand real-model evaluation for interactive reply cards.
// Not run in CI. Asks the ChatGPT/Codex default model and the AI Gateway
// default model for every card type in English and Chinese, then runs each
// reply through the real parser + React ReplyContent renderer.
//
// Provider configuration:
//   ChatGPT/Codex (chatgpt):
//     default: authenticated `codex exec` using CHATGPT_DEFAULT_MODEL
//     override: TINYBOTS_EVAL_CHATGPT_BASE_URL (OpenAI-compatible /chat/completions),
//               TINYBOTS_EVAL_CHATGPT_API_KEY, TINYBOTS_EVAL_CHATGPT_MODEL
//   AI Gateway default (gateway, @cf/deepseek-ai/deepseek-v4.1-flash-1214):
//     default: Cloudflare Workers AI REST with CLOUDFLARE_ACCOUNT_ID + CLOUDFLARE_API_TOKEN
//     override: TINYBOTS_EVAL_GATEWAY_BASE_URL (OpenAI-compatible /chat/completions),
//               TINYBOTS_EVAL_GATEWAY_API_KEY, TINYBOTS_EVAL_GATEWAY_MODEL
//
// Usage:
//   node scripts/eval-reply-cards.mjs [--out report.md|report.json] [--json]
//     [--models chatgpt,gateway] [--concurrency 2] [--retries 1] [--types card_basic,...]

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { createRequire } from "node:module";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const WEB_DIR = path.join(ROOT, "packages", "web");
const ARGS = process.argv.slice(2);
const JSON_ONLY = ARGS.includes("--json");
const argValue = (name, fallback) => {
  const index = ARGS.indexOf(name);
  return index === -1 ? fallback : ARGS[index + 1] ?? fallback;
};
const OUT_PATH = argValue("--out", null);
const MODELS = argValue("--models", "chatgpt,gateway")
  .split(",")
  .map((entry) => entry.trim())
  .filter(Boolean);
const CONCURRENCY = Math.max(1, Number(argValue("--concurrency", "2")) || 2);
const RETRIES = Math.max(0, Number(argValue("--retries", "1")) || 0);
const TYPE_FILTER = argValue("--types", "")
  .split(",")
  .map((entry) => entry.trim())
  .filter(Boolean);

const CHATGPT_DEFAULT_MODEL = "gpt-6.2-sol";
const GATEWAY_DEFAULT_MODEL = "@cf/deepseek-ai/deepseek-v4.1-flash-1214";

export const CARD_EVAL_CASES = [
  {
    id: "card_basic",
    label: "Basic card (Card + Text + Badge + Divider)",
    expect: { types: ["Card", "Text", "Badge", "Divider"] },
    en: "Show me a trip overview card for my Tokyo flight tomorrow. Include a status Badge saying Confirmed, a Text summary with my window seat 14A, and a Divider.",
    zh: "给我做一张明天飞东京的航班概览卡片，包含一个写着“已确认”的 Badge 状态徽章、一段写明 14A 靠窗座位的 Text 说明，以及一条 Divider 分隔线。",
  },
  {
    id: "stack_layout",
    label: "Stack layout",
    expect: { types: ["Stack", "Text", "Badge"] },
    en: "Give me a release checklist card using a Stack layout, with a Text heading, a Badge saying Ready, and a short Text note that all checks passed.",
    zh: "用 Stack 布局做一张发布检查清单卡片，包含 Text 标题、一个写着“已就绪”的 Badge 徽章，以及一段所有检查已通过的 Text 简短说明。",
  },
  {
    id: "list_card",
    label: "List card",
    expect: { types: ["Card", "List"], lists: { items: 3 } },
    en: "Make a grocery list card with a List containing milk, coffee beans, and blueberries.",
    zh: "做一张购物清单卡片，用 List 列出牛奶、咖啡豆和蓝莓这三项。",
  },
  {
    id: "metrics_rows",
    label: "Metric rows (KeyValue + Badge)",
    expect: { types: ["Card", "KeyValue", "Badge"], counts: { KeyValue: 3 } },
    en: "Create a weekly performance metrics card with a Badge saying Healthy and three KeyValue rows: Active users 12,480, p95 latency 184 ms, and Daily cost $42.10.",
    zh: "做一张每周性能指标卡片，带一个写着“健康”的 Badge 徽章，并用三个 KeyValue 行显示：活跃用户 12,480、p95 延迟 184 ms、每日成本 $42.10。",
  },
  {
    id: "actions_card",
    label: "Action buttons",
    expect: { types: ["Card", "Text", "ActionButton"], counts: { ActionButton: 2 }, messages: 2 },
    en: "Show a check-in card for seat 14A with a Text line and two ActionButtons: a primary button labelled Check me in whose message is Check me in, and a subtle button labelled Change seat whose message is Help me change my seat.",
    zh: "做一张 14A 座位值机卡片，包含一行 Text 和两个 ActionButton：主按钮文字为“立即值机”，消息为“立即值机”；次按钮文字为“更换座位”，消息为“帮我更换座位”。",
  },
  {
    id: "connector_secret",
    label: "ConnectorSecret GitHub setup",
    expect: { types: ["ConnectorSecret"] },
    en: "Help me connect GitHub MCP. Show the secure GitHub ConnectorSecret setup card where I can enter my token safely.",
    zh: "帮我连接 GitHub MCP，显示安全的 GitHub ConnectorSecret 设置卡片，让我可以在卡片里安全输入令牌。",
  },
  {
    id: "plan_report",
    label: "Plan report (sections, lists, dividers, timeline)",
    expect: { types: ["Card", "List", "KeyValue", "Divider"], counts: { List: 1, KeyValue: 2, Divider: 1 } },
    en: "Create a 12-week launch plan report card with a Badge saying On track, Text headings for Goals and Modules as List bullet sections separated by Dividers, and KeyValue timeline rows Start: Week 1 and Launch: Week 12.",
    zh: "做一张 12 周发布计划报告卡片：带一个写着“进展顺利”的 Badge 徽章，用 List 列出目标和模块两个小节并用 Divider 分隔，再用 KeyValue 行显示时间线：开始：第 1 周，发布：第 12 周。",
  },
];

const CASES = CARD_EVAL_CASES.filter((entry) => TYPE_FILTER.length === 0 || TYPE_FILTER.includes(entry.id));

function usage() {
  console.log(`Usage: node scripts/eval-reply-cards.mjs [options]

Options:
  --models <list>       chatgpt,gateway (default both)
  --types <list>        Comma-separated card type ids (default all)
  --concurrency <n>     Parallel model requests per HTTP provider (default 2)
  --retries <n>         Retry transient provider errors (default 1)
  --json                Print only JSON
  --out <file>          Write markdown report (.md) or JSON report (.json)

Environment overrides:
  ChatGPT/Codex:
    TINYBOTS_EVAL_CHATGPT_BASE_URL, TINYBOTS_EVAL_CHATGPT_API_KEY,
    TINYBOTS_EVAL_CHATGPT_MODEL, TINYBOTS_EVAL_CODEX_BIN, CODEX_HOME
    (default model ${CHATGPT_DEFAULT_MODEL}; default transport = authenticated codex exec)
  AI Gateway default:
    TINYBOTS_EVAL_GATEWAY_BASE_URL, TINYBOTS_EVAL_GATEWAY_API_KEY,
    TINYBOTS_EVAL_GATEWAY_MODEL, CLOUDFLARE_ACCOUNT_ID, CLOUDFLARE_API_TOKEN
    (default model ${GATEWAY_DEFAULT_MODEL}; default transport = Workers AI REST)
`);
}

if (ARGS.includes("--help") || ARGS.includes("-h")) {
  usage();
  process.exit(0);
}

async function loadRuntime() {
  const requireFromWeb = createRequire(path.join(WEB_DIR, "package.json"));
  const { createServer } = await import(pathToFileURL(requireFromWeb.resolve("vite")).href);
  const reactPlugin = (await import(pathToFileURL(requireFromWeb.resolve("@vitejs/plugin-react")).href)).default;
  const server = await createServer({
    root: WEB_DIR,
    configFile: false,
    mode: "test",
    logLevel: "error",
    plugins: [reactPlugin()],
    resolve: { alias: { "@": path.join(WEB_DIR, "src") } },
    server: { middlewareMode: true, fs: { allow: [ROOT] } },
    appType: "custom",
  });
  const pipeline = await server.ssrLoadModule("/eval/reply-pipeline.tsx");
  const promptModule = await server.ssrLoadModule(
    `/@fs${path.join(ROOT, "packages", "cloud", "src", "bot", "system-prompt.ts")}`,
  );
  const systemPrompt = promptModule.buildSystemPrompt({
    now: new Date(),
    machines: [],
    botName: "tinybots",
  });
  return { server, evaluateReplyPipeline: pipeline.evaluateReplyPipeline, systemPrompt };
}

function providerLabel(id) {
  if (id === "chatgpt") {
    return `ChatGPT/Codex connection (${process.env.TINYBOTS_EVAL_CHATGPT_MODEL || CHATGPT_DEFAULT_MODEL})`;
  }
  return `AI Gateway default (${process.env.TINYBOTS_EVAL_GATEWAY_MODEL || GATEWAY_DEFAULT_MODEL})`;
}

function responseText(content) {
  if (typeof content === "string") return content;
  if (Array.isArray(content)) {
    return content
      .map((part) => (typeof part === "string" ? part : part?.text ?? ""))
      .join("");
  }
  return "";
}

async function callChatCompletions({ baseUrl, apiKey, model, systemPrompt, userPrompt }) {
  const url = `${baseUrl.replace(/\/+$/, "")}/chat/completions`;
  const headers = { "content-type": "application/json" };
  if (apiKey) headers.authorization = `Bearer ${apiKey}`;
  const response = await fetch(url, {
    method: "POST",
    headers,
    body: JSON.stringify({
      model,
      messages: [
        { role: "system", content: systemPrompt },
        { role: "user", content: userPrompt },
      ],
    }),
    signal: AbortSignal.timeout(120_000),
  });
  const text = await response.text();
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch {
    parsed = undefined;
  }
  if (!response.ok) {
    const detail =
      parsed?.error?.message ??
      parsed?.error?.code ??
      (text || "").replace(/\s+/g, " ").slice(0, 300);
    throw new Error(`HTTP ${response.status}: ${detail}`);
  }
  const content = parsed?.choices?.[0]?.message?.content;
  const reply = responseText(content).trim();
  if (!reply) throw new Error("empty model reply");
  return reply;
}

async function callWorkersAi({ accountId, apiToken, model, systemPrompt, userPrompt }) {
  const url = `https://api.cloudflare.com/client/v4/accounts/${accountId}/ai/run/${model}`;
  const response = await fetch(url, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      authorization: `Bearer ${apiToken}`,
    },
    body: JSON.stringify({
      messages: [
        { role: "system", content: systemPrompt },
        { role: "user", content: userPrompt },
      ],
    }),
    signal: AbortSignal.timeout(240_000),
  });
  const text = await response.text();
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch {
    parsed = undefined;
  }
  if (!response.ok || parsed?.success === false) {
    const detail =
      parsed?.errors?.[0]?.message ??
      parsed?.error?.message ??
      (text || "").replace(/\s+/g, " ").slice(0, 300);
    throw new Error(`Workers AI HTTP ${response.status}: ${detail}`);
  }
  const reply = (
    responseText(parsed?.result?.response) ||
    responseText(parsed?.result?.choices?.[0]?.message?.content)
  ).trim();
  if (!reply) throw new Error("empty model reply");
  return reply;
}

function runCodexExec({ model, systemPrompt, userPrompt }) {
  return new Promise((resolve, reject) => {
    const bin = process.env.TINYBOTS_EVAL_CODEX_BIN || "codex";
    const temp = fs.mkdtempSync(path.join(os.tmpdir(), "tinybots-eval-codex-"));
    const outFile = path.join(temp, "last-message.txt");
    const args = [
      "exec",
      "--ephemeral",
      "--ignore-user-config",
      "--skip-git-repo-check",
      "--sandbox",
      "read-only",
      "--color",
      "never",
      "--config",
      'approval_policy="never"',
      "--config",
      'model_reasoning_effort="medium"',
      "--model",
      model,
      "--json",
      "--output-last-message",
      outFile,
      "-",
    ];
    const child = spawn(bin, args, { stdio: ["pipe", "pipe", "pipe"], env: process.env });
    let stdout = "";
    let stderr = "";
    const timer = setTimeout(() => child.kill("SIGKILL"), 240_000);
    child.stdout.on("data", (chunk) => {
      stdout += chunk;
    });
    child.stderr.on("data", (chunk) => {
      stderr += chunk;
    });
    child.on("error", (error) => {
      clearTimeout(timer);
      fs.rmSync(temp, { recursive: true, force: true });
      reject(error);
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      try {
        if (code === 0 && fs.existsSync(outFile)) {
          const reply = fs.readFileSync(outFile, "utf8").trim();
          if (reply) {
            resolve(reply);
            return;
          }
        }
        const combined = `${stdout}\n${stderr}`.trim();
        const eventError = combined
          .split("\n")
          .map((line) => {
            try {
              return JSON.parse(line);
            } catch {
              return null;
            }
          })
          .find((event) => event?.type === "error" || event?.type === "turn.failed");
        const errorLines = combined
          .split("\n")
          .filter((line) => /\b(?:ERROR|usage limit|rate limit|unauthorized|forbidden)\b/i.test(line))
          .map((line) => line.trim());
        const detail =
          eventError?.message ??
          eventError?.error?.message ??
          (errorLines.length > 0
            ? errorLines.join(" ").slice(0, 400)
            : combined.replace(/\s+/g, " ").slice(-400));
        reject(new Error(`codex exec exited ${code}: ${detail}`));
      } finally {
        fs.rmSync(temp, { recursive: true, force: true });
      }
    });
    child.stdin.end(`${systemPrompt}\n\nUser request:\n${userPrompt}\n`);
  });
}

function providerCaller(id, systemPrompt) {
  if (id === "chatgpt") {
    const baseUrl = process.env.TINYBOTS_EVAL_CHATGPT_BASE_URL?.trim();
    const model = process.env.TINYBOTS_EVAL_CHATGPT_MODEL?.trim() || CHATGPT_DEFAULT_MODEL;
    if (baseUrl) {
      return (userPrompt) =>
        callChatCompletions({
          baseUrl,
          apiKey: process.env.TINYBOTS_EVAL_CHATGPT_API_KEY || process.env.OPENAI_API_KEY || "",
          model,
          systemPrompt,
          userPrompt,
        });
    }
    return (userPrompt) => runCodexExec({ model, systemPrompt, userPrompt });
  }
  if (id === "gateway") {
    const baseUrl = process.env.TINYBOTS_EVAL_GATEWAY_BASE_URL?.trim();
    const model = process.env.TINYBOTS_EVAL_GATEWAY_MODEL?.trim() || GATEWAY_DEFAULT_MODEL;
    if (baseUrl) {
      return (userPrompt) =>
        callChatCompletions({
          baseUrl,
          apiKey: process.env.TINYBOTS_EVAL_GATEWAY_API_KEY || "",
          model,
          systemPrompt,
          userPrompt,
        });
    }
    const accountId = process.env.CLOUDFLARE_ACCOUNT_ID?.trim();
    const apiToken = process.env.CLOUDFLARE_API_TOKEN?.trim();
    if (!accountId || !apiToken) {
      throw new Error(
        "AI Gateway eval needs TINYBOTS_EVAL_GATEWAY_BASE_URL (+ API key) or CLOUDFLARE_ACCOUNT_ID + CLOUDFLARE_API_TOKEN.",
      );
    }
    return (userPrompt) => callWorkersAi({ accountId, apiToken, model, systemPrompt, userPrompt });
  }
  throw new Error(`Unknown model id: ${id}`);
}

function checkExpectations(result, expect) {
  const errors = [];
  const counts = {};
  for (const type of result.componentTypes) counts[type] = (counts[type] ?? 0) + 1;
  for (const type of expect.types ?? []) {
    if (!(counts[type] > 0)) errors.push(`missing ${type}`);
  }
  for (const [type, min] of Object.entries(expect.counts ?? {})) {
    if (min === 0) continue;
    if ((counts[type] ?? 0) < min) errors.push(`expected ${type} >= ${min}, got ${counts[type] ?? 0}`);
  }
  if (expect.messages && result.allowedMessages.length < expect.messages) {
    errors.push(`expected ${expect.messages} action messages, got ${result.allowedMessages.length}`);
  }
  if (expect.lists?.items) {
    const counts = result.listItemCounts ?? [];
    if (!counts.some((count) => count >= expect.lists.items)) {
      errors.push(
        `expected a List with >= ${expect.lists.items} items, got ${counts.length > 0 ? counts.join(", ") : "no List"}`,
      );
    }
  }
  return errors;
}

async function pool(items, limit, worker) {
  const results = new Array(items.length);
  let next = 0;
  async function run() {
    while (next < items.length) {
      const index = next;
      next += 1;
      results[index] = await worker(items[index], index);
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, () => run()));
  return results;
}

async function main() {
  if (MODELS.length === 0) throw new Error("No models selected");
  const runtime = await loadRuntime();
  try {
    const report = {
      generatedAt: new Date().toISOString(),
      systemPromptChars: runtime.systemPrompt.length,
      models: {},
      cases: CASES.map((entry) => ({ id: entry.id, label: entry.label })),
    };
    for (const modelId of MODELS) {
      let call;
      try {
        call = providerCaller(modelId, runtime.systemPrompt);
      } catch (error) {
        report.models[modelId] = {
          label: providerLabel(modelId),
          error: error instanceof Error ? error.message : String(error),
          results: [],
        };
        continue;
      }
      const runs = CASES.flatMap((entry) => [
        { type: entry.id, expect: entry.expect, lang: "en", prompt: entry.en },
        { type: entry.id, expect: entry.expect, lang: "zh", prompt: entry.zh },
      ]);
      // Authenticated codex exec shares local ChatGPT session state, so run
      // those turns serially; OpenAI-compatible HTTP providers can parallelize.
      const usingCodexCli = modelId === "chatgpt" && !process.env.TINYBOTS_EVAL_CHATGPT_BASE_URL?.trim();
      const modelConcurrency = usingCodexCli ? 1 : CONCURRENCY;
      const results = await pool(runs, modelConcurrency, async (item) => {
        try {
          let reply = "";
          let lastError;
          for (let attempt = 0; attempt <= RETRIES; attempt += 1) {
            try {
              reply = await call(item.prompt);
              lastError = undefined;
              break;
            } catch (error) {
              lastError = error;
              const message = error instanceof Error ? error.message : String(error);
              if (attempt >= RETRIES || /usage limit|quota|unauthorized|forbidden|HTTP 4\d\d/i.test(message)) {
                break;
              }
              await new Promise((resolve) => setTimeout(resolve, 750));
            }
          }
          if (lastError) throw lastError;
          const pipeline = runtime.evaluateReplyPipeline(reply);
          const errors = [];
          if (!pipeline.valid) {
            errors.push(pipeline.errors[0] ?? "parser rejected reply");
          } else {
            if (!pipeline.renderedContent) errors.push("renderer produced no card content");
            if (pipeline.renderedFallback) errors.push("renderer showed fallback");
            errors.push(...checkExpectations(pipeline, item.expect));
          }
          const pass = errors.length === 0;
          return {
            type: item.type,
            lang: item.lang,
            pass,
            errors,
            fenceCount: pipeline.fenceCount,
            componentTypes: pipeline.componentTypes,
            listItemCounts: pipeline.listItemCounts,
            repaired: pipeline.repaired,
            renderedContent: pipeline.renderedContent,
            renderedFallback: pipeline.renderedFallback,
            reply,
            html: pipeline.html,
          };
        } catch (error) {
          return {
            type: item.type,
            lang: item.lang,
            pass: false,
            providerError: true,
            errors: [error instanceof Error ? error.message : String(error)],
            componentTypes: [],
            listItemCounts: [],
            renderedContent: false,
            renderedFallback: false,
            reply: "",
          };
        }
      });
      const passCount = results.filter((entry) => entry.pass).length;
      const providerErrors = results.filter((entry) => entry.providerError).length;
      report.models[modelId] = {
        label: providerLabel(modelId),
        model: modelId === "chatgpt"
          ? process.env.TINYBOTS_EVAL_CHATGPT_MODEL || CHATGPT_DEFAULT_MODEL
          : process.env.TINYBOTS_EVAL_GATEWAY_MODEL || GATEWAY_DEFAULT_MODEL,
        passed: passCount,
        total: results.length,
        providerErrors,
        perType: Object.fromEntries(
          CASES.map((entry) => {
            const rows = results.filter((result) => result.type === entry.id);
            return [
              entry.id,
              {
                passed: rows.filter((row) => row.pass).length,
                total: rows.length,
                en: rows.find((row) => row.lang === "en")?.pass ?? false,
                zh: rows.find((row) => row.lang === "zh")?.pass ?? false,
                errors: rows.flatMap((row) =>
                  row.errors.map((message) => `${row.lang}: ${message}`),
                ),
              },
            ];
          }),
        ),
        results,
      };
    }

    if (OUT_PATH) {
      const ext = path.extname(OUT_PATH).toLowerCase();
      const content =
        ext === ".json"
          ? `${JSON.stringify(report, null, 2)}\n`
          : renderMarkdownReport(report);
      fs.writeFileSync(OUT_PATH, content);
    }
    if (JSON_ONLY) {
      console.log(JSON.stringify(report, null, 2));
    } else {
      console.log(renderMarkdownReport(report));
    }
  } finally {
    await runtime.server.close();
  }
}

function renderMarkdownReport(report) {
  const lines = [
    "# Reply card real-model eval",
    "",
    `Generated: ${report.generatedAt}`,
    `System prompt chars: ${report.systemPromptChars}`,
    "",
  ];
  for (const [id, model] of Object.entries(report.models)) {
    lines.push(`## ${model.label}`);
    lines.push("");
    if (model.error) {
      lines.push(`Provider error: ${model.error}`, "");
      continue;
    }
    if (model.providerErrors > 0) {
      lines.push(
        `Provider errors: ${model.providerErrors}/${model.total} requests failed before parsing.`,
      );
      lines.push("");
    }
    if (model.model) lines.push(`Model id: \`${model.model}\``, "");
    lines.push(`Overall: **${model.passed}/${model.total}** passed (${pct(model.passed, model.total)})`);
    lines.push("");
    lines.push("| Card type | EN | ZH | Pass rate | Errors |");
    lines.push("| --- | --- | --- | --- | --- |");
    for (const [type, row] of Object.entries(model.perType)) {
      const errors = [...new Set(row.errors)].join("; ").replace(/\|/g, "\\|");
      lines.push(
        `| ${type} | ${row.en ? "pass" : "fail"} | ${row.zh ? "pass" : "fail"} | ${row.passed}/${row.total} (${pct(row.passed, row.total)}) | ${errors || "—"} |`,
      );
    }
    lines.push("");
    const failures = model.results.filter((entry) => !entry.pass);
    if (failures.length > 0) {
      lines.push("### Failures", "");
      for (const failure of failures) {
        lines.push(
          `- \`${failure.type}\` ${failure.lang}: ${failure.errors.join("; ")}${failure.providerError ? " (provider error)" : ""}`,
        );
        if (!failure.providerError && failure.reply) {
          const excerpt = failure.reply.replace(/\s+/g, " ").slice(0, 240);
          lines.push(`  - reply: \`${excerpt}\``);
        }
      }
      lines.push("");
    }
  }
  return `${lines.join("\n")}\n`;
}

function pct(passed, total) {
  return total === 0 ? "0%" : `${Math.round((passed / total) * 100)}%`;
}

main().catch((error) => {
  console.error(`[eval] FAILED: ${error.message}`);
  process.exitCode = 1;
});
