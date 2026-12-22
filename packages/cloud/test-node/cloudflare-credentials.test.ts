import { readFileSync, readdirSync, statSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const CLOUD = path.resolve(import.meta.dirname, "..");
const ROOT = path.resolve(CLOUD, "../..");

const SCOPED_FILES = [
  path.join(CLOUD, "cloudflare.config.ts"),
  path.join(CLOUD, "src"),
  path.join(ROOT, "packages/protocol/src"),
  path.join(ROOT, "packages/web/src"),
];

const SKIP_DIRS = new Set(["node_modules", "dist", "build", "coverage"]);
const CREDENTIALS = ["CLOUDFLARE_API_TOKEN", "CLOUDFLARE_ACCOUNT_ID"];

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

describe("Cloudflare AI Gateway credentials", () => {
  it("never references a Cloudflare API token or account ID in Worker, protocol or web source", () => {
    const offenders: string[] = [];
    for (const target of SCOPED_FILES) {
      for (const file of sourceFiles(target)) {
        const content = readFileSync(file, "utf8");
        for (const credential of CREDENTIALS) {
          if (content.includes(credential)) {
            offenders.push(`${path.relative(ROOT, file)} references ${credential}`);
          }
        }
      }
    }
    expect(offenders).toEqual([]);
  });
});
