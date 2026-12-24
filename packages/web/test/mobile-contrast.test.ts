import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { BOT_THEMES, onAccentForTheme } from "../src/lib/theme";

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

const css = readFileSync(resolve(import.meta.dirname, "../src/index.css"), "utf8");
const tokenCss = readFileSync(resolve(import.meta.dirname, "../src/styles/tokens.css"), "utf8");
const light = {
  ...tokens(/:root\s*\{([\s\S]*?)\}/.exec(tokenCss)?.[1] ?? ""),
  ...tokens(/:root\s*\{\s*--mh-dot[^}]*\}/.exec(css)?.[0] ?? ""),
};
const darkRoot = tokens(/:root\[data-scheme="dark"\]\s*\{([^}]*--tinybot-paper[^}]*)\}/.exec(css)?.[1] ?? "");
const darkMobile = tokens(
  /:root\[data-scheme="dark"\]\s*\{([^}]*--mh-dot[^}]*)\}/.exec(css)?.[1] ?? "",
);
const dark = { ...darkRoot, ...darkMobile };

function hex(map: Record<string, string>, name: string): string {
  const value = map[name];
  if (!value || !value.startsWith("#")) throw new Error(`token ${name} missing: ${value}`);
  return value;
}

describe("mobile chrome contrast (>= 4.5:1)", () => {
  it("Shared memory row text on its mint surface, light and dark", () => {
    expect(
      ratio(hex(light, "--mint-surface-ink"), hex(light, "--mint-surface")),
    ).toBeGreaterThanOrEqual(4.5);
    expect(
      ratio(hex(dark, "--mint-surface-ink"), hex(dark, "--mint-surface")),
    ).toBeGreaterThanOrEqual(4.5);
  });

  it("Jump to button and ink chips (paper text on ink) in both schemes", () => {
    expect(
      ratio(hex(light, "--tinybot-paper"), hex(light, "--tinybot-ink")),
    ).toBeGreaterThanOrEqual(4.5);
    expect(ratio(hex(dark, "--tinybot-paper"), hex(dark, "--tinybot-ink"))).toBeGreaterThanOrEqual(
      4.5,
    );
  });

  it("secondary text on header and card surfaces in dark", () => {
    expect(ratio(hex(dark, "--secondary"), hex(dark, "--tinybot-paper"))).toBeGreaterThanOrEqual(
      4.5,
    );
    expect(ratio(hex(dark, "--secondary"), hex(dark, "--tinybot-frost"))).toBeGreaterThanOrEqual(
      4.5,
    );
    expect(
      ratio(hex(dark, "--tinybot-tiny-grey"), hex(dark, "--tinybot-frost")),
    ).toBeGreaterThanOrEqual(4.5);
  });

  it("the active chat chip (on-accent text on bot accent) for every theme", () => {
    for (const theme of BOT_THEMES) {
      expect(ratio(onAccentForTheme(theme.id), theme.hex)).toBeGreaterThanOrEqual(4.5);
    }
  });

  it("no hard-coded light hover on bot sub-items", () => {
    expect(/\.botSubitem:hover\s*\{[^}]*#eef2f5/.test(css)).toBe(false);
  });
});
