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
 * `CLOUDFLARE_ACCOUNT_ID` is the Cloudflare CLI's multi-account selector for
 * the deploy script. It is not a Worker variable or secret, so it stays in the
 * deploy script, its docs and its tests. It must not appear anywhere else.
 */
const DEPLOY_CLI_ACCOUNT_ID_FILES = new Set([
  "docs/deploy.md",
  "docs/upgrade.md",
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

describe("Cloudflare AI Gateway credentials", () => {
  it("never references a Cloudflare AI Gateway token or account ID in source, docs or tests", () => {
    const offenders: string[] = [];
    for (const target of [...SOURCE_TARGETS, ...topLevelDocs()]) {
      for (const file of sourceFiles(target)) {
        if (file === SELF) continue;
        const relative = path.relative(ROOT, file);
        const content = readFileSync(file, "utf8");
        for (const credential of CREDENTIALS) {
          if (!content.includes(credential)) continue;
          if (
            credential === "CLOUDFLARE_ACCOUNT_ID" &&
            DEPLOY_CLI_ACCOUNT_ID_FILES.has(relative)
          ) {
            continue;
          }
          offenders.push(`${relative} references ${credential}`);
        }
      }
    }
    expect(offenders).toEqual([]);
  });
});
