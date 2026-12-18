import { readFileSync, readdirSync, statSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const ROOT = path.resolve(import.meta.dirname, "../../..");
const SELF = path.resolve(import.meta.dirname, "no-wrangler.test.ts");
const FORBIDDEN = new RegExp(["wran", "gler"].join(""), "i");

const SKIP_DIRS = new Set([
  ".git",
  "node_modules",
  ".cloudflare",
  "dist",
  "build",
  "coverage",
  "target",
]);

const RECORD_DIRS = [
  path.join(ROOT, "docs/design"),
  path.join(ROOT, "docs/research"),
  path.join(ROOT, "docs/validation"),
  path.join(ROOT, "spikes"),
];

const SKIP_FILES = new Set([path.join(ROOT, "pnpm-lock.yaml"), SELF]);

function isRecord(filePath: string): boolean {
  return RECORD_DIRS.some((dir) => filePath === dir || filePath.startsWith(`${dir}${path.sep}`));
}

function textFiles(dir: string): string[] {
  const files: string[] = [];
  for (const entry of readdirSync(dir)) {
    const full = path.join(dir, entry);
    if (SKIP_DIRS.has(entry) || isRecord(full)) continue;
    const info = statSync(full);
    if (info.isDirectory()) {
      files.push(...textFiles(full));
    } else if (info.isFile() && !SKIP_FILES.has(full)) {
      files.push(full);
    }
  }
  return files;
}

describe("Cloudflare CLI migration", () => {
  it("nothing outside the records mentions the old CLI", () => {
    const offenders: string[] = [];
    for (const file of textFiles(ROOT)) {
      let content: string;
      try {
        content = readFileSync(file, "utf8");
      } catch {
        continue;
      }
      if (content.includes("\0")) continue;
      if (FORBIDDEN.test(content)) {
        offenders.push(path.relative(ROOT, file));
      }
    }
    expect(offenders).toEqual([]);
  });
});
