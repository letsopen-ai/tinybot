import { readFileSync, readdirSync, statSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const CLOUD = path.resolve(import.meta.dirname, "..");
const ROOT = path.resolve(CLOUD, "../..");
const SELF = path.resolve(import.meta.dirname, "cloudflare-credentials.test.ts");

const SOURCE_TARGETS = [
  path.join(CLOUD, "cloudflare.config.ts"),
  path.join(CLOUD, "src"),
  path.join(CLOUD, "test"),
  path.join(CLOUD, "test-node"),
  path.join(ROOT, "packages/protocol/src"),
  path.join(ROOT, "packages/protocol/test"),
  path.join(ROOT, "packages/web/src"),
  path.join(ROOT, "packages/web/test"),
  path.join(ROOT, "README.md"),
  path.join(ROOT, "packages/cloud/README.md"),
];

const SKIP_DIRS = new Set(["node_modules", "dist", "build", "coverage"]);
const CREDENTIALS = ["CLOUDFLARE_API_TOKEN", "CLOUDFLARE_ACCOUNT_ID"];

/**
 * Optional AI Gateway name discovery credentials may appear only in the
 * Worker env/config, the gateway listing implementation, its tests/docs, and
 * the deploy CLI's account selector. They must never reach web/protocol code
 * or the AI model catalog path.
 */
const CREDENTIAL_ALLOWED_FILES = new Set([
  "docs/deploy.md",
  "docs/self-hosting.md",
  "docs/upgrade.md",
  "docs/validation/ai-gateway-binding/README.md",
  "packages/cloud/README.md",
  "packages/cloud/cloudflare.config.ts",
  "packages/cloud/src/env.ts",
  "packages/cloud/src/models/gateway-catalog.ts",
  "packages/cloud/test/gateway-catalog.test.ts",
  "packages/cloud/test-node/config.test.ts",
  "packages/cloud/test-node/cloudflare-credentials.test.ts",
  "packages/cloud/test-node/deploy-script.test.ts",
]);

function sourceFiles(target: string): string[] {
  const info = statSync(target);
  if (info.isFile()) return [target];
  const files: string[] = [];
  for (const entry of readdirSync(target)) {
    if (SKIP_DIRS.has(entry)) continue;
    files.push(...sourceFiles(path.join(target, entry)));
  }
  return files;
}

function topLevelDocs(): string[] {
  const docs = path.join(ROOT, "docs");
  return readdirSync(docs)
    .filter((entry) => entry.endsWith(".md"))
    .map((entry) => path.join(docs, entry));
}

describe("Cloudflare AI Gateway optional discovery credentials", () => {
  it("allows optional CLOUDFLARE_* only for gateway listing and never in web/protocol code", () => {
    const offenders: string[] = [];
    for (const target of [...SOURCE_TARGETS, ...topLevelDocs()]) {
      for (const file of sourceFiles(target)) {
        if (file === SELF) continue;
        const relative = path.relative(ROOT, file);
        const content = readFileSync(file, "utf8");
        for (const credential of CREDENTIALS) {
          if (!content.includes(credential)) continue;
          if (!CREDENTIAL_ALLOWED_FILES.has(relative)) {
            offenders.push(`${relative} references ${credential}`);
          }
        }
      }
    }
    expect(offenders).toEqual([]);
    expect(CREDENTIAL_ALLOWED_FILES.has("packages/web/src/lib/live.ts")).toBe(false);
    expect(CREDENTIAL_ALLOWED_FILES.has("packages/protocol/src/model-catalog.ts")).toBe(false);
  });

  it("keeps AI Gateway model loading independent of the optional API token and account ID", () => {
    const source = readFileSync(
      path.join(CLOUD, "src/models/gateway-catalog.ts"),
      "utf8",
    );
    // Only the gateway-list implementation may read the optional credentials.
    const listStart = source.indexOf("function gatewayCredentials");
    const listEnd = source.indexOf("/** Parses the Cloudflare public model catalog markdown page. */");
    expect(listStart).toBeGreaterThan(-1);
    expect(listEnd).toBeGreaterThan(listStart);
    expect(source.slice(listStart, listEnd)).toMatch(/CLOUDFLARE_ACCOUNT_ID/);
    expect(source.slice(listStart, listEnd)).toMatch(/CLOUDFLARE_API_TOKEN/);

    const modelCode = source.slice(0, listStart) + source.slice(listEnd);
    expect(modelCode).not.toMatch(/CLOUDFLARE_(ACCOUNT_ID|API_TOKEN)/);
    expect(source.slice(source.indexOf("async function fetchWorkersAiModels"))).not.toMatch(
      /CLOUDFLARE_(ACCOUNT_ID|API_TOKEN)/,
    );
  });
});
