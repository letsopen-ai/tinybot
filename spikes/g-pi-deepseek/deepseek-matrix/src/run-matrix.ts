import { mkdirSync, appendFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { detectRoutes, type RouteConfig, type RouteId } from "./routes.js";
import { runProbe, type ProbeName, type ProbeRecord } from "./probes.js";
import { classifyShanghaiWindow, computeLatencyStats, type LatencyStats } from "./metrics.js";

export const ALL_PROBES: readonly ProbeName[] = [
  "thinking-disabled",
  "vision",
  "tool-calls",
  "streaming",
  "json-render-with-tools",
];

export interface MatrixRunOptions {
  readonly routes?: readonly RouteId[];
  readonly probes?: readonly ProbeName[];
  readonly iterations?: number;
  readonly outPath?: string;
  readonly env?: Record<string, string | undefined>;
  readonly fetchImpl?: typeof fetch;
  readonly dryRun?: boolean;
}

export interface RouteSummary {
  readonly routeId: RouteId;
  readonly routeName: string;
  readonly requestedModel: string;
  readonly servedModels: string[];
  readonly totalRuns: number;
  readonly passedRuns: number;
  readonly latency: LatencyStats;
  readonly streamingTtft: LatencyStats;
  readonly byProbe: Record<
    ProbeName,
    { passed: number; total: number; medianMs: number; p95Ms: number }
  >;
}

export interface MatrixResult {
  readonly shanghaiIso: string;
  readonly shanghaiWindow: "peak" | "off-peak";
  readonly records: ProbeRecord[];
  readonly summaries: RouteSummary[];
  readonly skipped: ReturnType<typeof detectRoutes>["skipped"];
}

export function summarizeRoute(route: RouteConfig, records: readonly ProbeRecord[]): RouteSummary {
  const servedModels = [...new Set(records.map((r) => r.servedModel).filter((m): m is string => Boolean(m)))];
  const allLatencies = records.map((r) => r.latencyMs);
  const ttfts = records.map((r) => r.ttftMs).filter((v): v is number => v !== null);

  const byProbe = {} as RouteSummary["byProbe"];
  for (const probe of ALL_PROBES) {
    const subset = records.filter((r) => r.probe === probe);
    const stats = computeLatencyStats(subset.map((r) => r.latencyMs));
    byProbe[probe] = {
      passed: subset.filter((r) => r.passed).length,
      total: subset.length,
      medianMs: stats.medianMs,
      p95Ms: stats.p95Ms,
    };
  }

  return {
    routeId: route.id,
    routeName: route.name,
    requestedModel: route.model,
    servedModels,
    totalRuns: records.length,
    passedRuns: records.filter((r) => r.passed).length,
    latency: computeLatencyStats(allLatencies),
    streamingTtft: computeLatencyStats(ttfts),
    byProbe,
  };
}

export async function runMatrix(options: MatrixRunOptions = {}): Promise<MatrixResult> {
  const detection = detectRoutes(options.env ?? process.env);
  const requestedRoutes = options.routes ? new Set(options.routes) : null;
  const activeRoutes = detection.configured.filter((r) => !requestedRoutes || requestedRoutes.has(r.id));
  const probes = options.probes ?? ALL_PROBES;
  const iterations = Math.max(1, options.iterations ?? 1);
  const { window: shanghaiWindow, shanghaiIso } = classifyShanghaiWindow();

  const records: ProbeRecord[] = [];
  const summaries: RouteSummary[] = [];

  if (options.outPath && !options.dryRun) {
    mkdirSync(dirname(resolve(options.outPath)), { recursive: true });
  }

  if (!options.dryRun) {
    for (const route of activeRoutes) {
      const routeRecords: ProbeRecord[] = [];
      for (let iter = 1; iter <= iterations; iter++) {
        for (const probe of probes) {
          const rec = await runProbe(route, probe, iter, { fetchImpl: options.fetchImpl });
          records.push(rec);
          routeRecords.push(rec);
          if (options.outPath) {
            appendFileSync(resolve(options.outPath), `${JSON.stringify(rec)}\n`, "utf8");
          }
        }
      }
      summaries.push(summarizeRoute(route, routeRecords));
    }
  }

  return {
    shanghaiIso,
    shanghaiWindow,
    records,
    summaries,
    skipped: detection.skipped,
  };
}

export function formatSummaryMarkdown(result: MatrixResult): string {
  const lines: string[] = [
    `# DeepSeek 4.1 Flash 1214 Three-Route Benchmark`,
    `- Shanghai time: \`${result.shanghaiIso}\` (\`${result.shanghaiWindow}\`)`,
    "",
  ];

  if (result.summaries.length > 0) {
    lines.push(
      "| Route | Model (Requested -> Served) | Pass | Median (ms) | p95 (ms) | Stream TTFT Median (ms) |",
      "| --- | --- | --- | --- | --- | --- |"
    );
    for (const s of result.summaries) {
      const served = s.servedModels.length > 0 ? s.servedModels.join(", ") : "n/a";
      lines.push(
        `| ${s.routeId}: ${s.routeName} | \`${s.requestedModel}\` -> \`${served}\` | ${s.passedRuns}/${s.totalRuns} | ${s.latency.medianMs} | ${s.latency.p95Ms} | ${s.streamingTtft.count > 0 ? s.streamingTtft.medianMs : "n/a"} |`
      );
    }
    lines.push("");
  }

  if (result.skipped.length > 0) {
    lines.push("## Skipped Routes (missing credentials)");
    for (const s of result.skipped) {
      lines.push(`- **Route ${s.id}** (${s.name}): ${s.reason}`);
    }
    lines.push(
      "",
      "Run live against all three routes with:",
      "```sh",
      'DEEPSEEK_API_KEY=... CLOUDFLARE_ACCOUNT_ID=... CLOUDFLARE_GATEWAY_ID=... CLOUDFLARE_API_TOKEN=... pnpm --dir spikes/g-pi-deepseek/deepseek-matrix bench -- --iterations=3 --out=results/live-matrix.jsonl',
      "```"
    );
  }

  return lines.join("\n");
}

function parseCliArgs(argv: readonly string[]): MatrixRunOptions {
  let routes: RouteId[] | undefined;
  let iterations = 1;
  let outPath: string | undefined;
  let dryRun = false;

  for (const arg of argv) {
    if (arg === "--dry-run") {
      dryRun = true;
    } else if (arg.startsWith("--routes=")) {
      routes = arg
        .slice("--routes=".length)
        .split(",")
        .map((s) => s.trim().toUpperCase())
        .filter((s): s is RouteId => s === "A" || s === "B" || s === "C");
    } else if (arg.startsWith("--iterations=")) {
      const n = Number(arg.slice("--iterations=".length));
      if (Number.isInteger(n) && n >= 1) iterations = n;
    } else if (arg.startsWith("--out=")) {
      outPath = arg.slice("--out=".length);
    }
  }

  return { routes, iterations, outPath, dryRun };
}

const isMain =
  typeof process !== "undefined" &&
  process.argv[1] !== undefined &&
  (process.argv[1].endsWith("run-matrix.ts") || process.argv[1].endsWith("run-matrix.js"));

if (isMain) {
  const opts = parseCliArgs(process.argv.slice(2));
  runMatrix(opts)
    .then((result) => {
      console.log(formatSummaryMarkdown(result));
    })
    .catch((err) => {
      console.error("Benchmark failed:", err instanceof Error ? err.message : String(err));
      process.exit(1);
    });
}
