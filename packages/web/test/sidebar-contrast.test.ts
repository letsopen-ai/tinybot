import { readFileSync } from "node:fs";
import { resolve as resolvePath } from "node:path";
import { describe, expect, it } from "vitest";

function luminance(hex: string): number {
  const channels = [1, 3, 5].map((offset) => {
    const value = Number.parseInt(hex.slice(offset, offset + 2), 16) / 255;
    return value <= 0.03928 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * channels[0]! + 0.7152 * channels[1]! + 0.0722 * channels[2]!;
}

function ratio(a: string, b: string): number {
  const [x, y] = [luminance(a), luminance(b)];
  return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05);
}

function tokens(block: string): Record<string, string> {
  const result: Record<string, string> = {};
  for (const match of block.matchAll(/(--[\w-]+)\s*:\s*([^;]+);/g)) {
    result[match[1]!] = match[2]!.trim();
  }
  return result;
}

function tokenValue(map: Record<string, string>, name: string): string {
  const value = map[name];
  if (!value) throw new Error(`token ${name} missing`);
  const alias = /^var\((--[\w-]+)\)$/.exec(value);
  if (alias) return tokenValue(map, alias[1]!);
  if (!/^#[0-9a-f]{6}$/i.test(value)) throw new Error(`token ${name} is not solid: ${value}`);
  return value;
}

const css = readFileSync(resolvePath(import.meta.dirname, "../src/index.css"), "utf8");
const tokenCss = readFileSync(resolvePath(import.meta.dirname, "../src/styles/tokens.css"), "utf8");
const light = tokens(/:root\s*\{([\s\S]*?)\}/.exec(tokenCss)?.[1] ?? "");
const darkOverrides = tokens(
  /:root\[data-scheme="dark"\]\s*\{([^}]*--tinybot-paper[^}]*)\}/.exec(css)?.[1] ?? "",
);
const dark = { ...light, ...darkOverrides };

function block(selector: string): string {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const match = new RegExp(`${escaped}\\s*\\{([^}]*)\\}`).exec(css);
  if (!match) throw new Error(`Missing CSS rule ${selector}`);
  return match[1]!;
}

describe("sidebar and rail row hover contrast (>= 4.5:1)", () => {
  it("uses scheme-safe tokens for every hover that previously hard-coded light grey", () => {
    expect(css).not.toContain("#eef2f5");
    for (const selector of [
      ".sideBottomLink:hover",
      ".botsSharedRow:hover",
      ".botAccordionHead:hover",
      ".botsPickCard:hover",
      ".appSettingsNav:hover",
      ".machinePickerOption:hover",
      ".machinePickerManage:hover",
    ]) {
      expect(block(selector), selector).toMatch(/background:\s*var\(--(frost|line)\);/);
    }
    expect(block(".sideBottomLink:hover")).toContain("background: var(--frost);");
  });

  it("keeps the bottom Bots and Settings rows readable and visibly highlighted", () => {
    for (const [scheme, map] of [
      ["light", light],
      ["dark", dark],
    ] as const) {
      const paper = tokenValue(map, "--paper");
      const frost = tokenValue(map, "--frost");
      const ink = tokenValue(map, "--ink");
      expect(ratio(ink, paper), `${scheme} normal label`).toBeGreaterThanOrEqual(4.5);
      expect(ratio(ink, frost), `${scheme} hover label`).toBeGreaterThanOrEqual(4.5);
      expect(ratio(paper, frost), `${scheme} hover vs normal row`).toBeGreaterThan(1.05);
    }
  });

  it("keeps frost-based rail rows readable and visibly highlighted on hover", () => {
    for (const [scheme, map] of [
      ["light", light],
      ["dark", dark],
    ] as const) {
      const frost = tokenValue(map, "--frost");
      const line = tokenValue(map, "--line");
      const ink = tokenValue(map, "--ink");
      expect(ratio(ink, line), `${scheme} hover label`).toBeGreaterThanOrEqual(4.5);
      expect(ratio(frost, line), `${scheme} hover vs normal row`).toBeGreaterThan(1.05);
    }
  });
});
