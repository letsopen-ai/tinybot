import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import type { AppSettingsPage, BotSettingsPage, Screen } from "../src/lib/api";
import { SAMPLE_REPLY_SPEC, tinybotsReplyCatalog } from "../src/lib/json-render";
import {
  BLOSSOM_TOKENS,
  BOT_THEMES,
  CARD_STUDIO_TOKENS,
  avatarForTheme,
  darkSurfaceAccent,
  getBotTheme,
  lightSurfaceAccent,
  onAccentForTheme,
  usesBlossomSolo,
} from "../src/lib/theme";

function relativeLuminance(hex: string): number {
  const channels = [1, 3, 5].map((offset) => {
    const value = Number.parseInt(hex.slice(offset, offset + 2), 16) / 255;
    return value <= 0.03928 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * channels[0]! + 0.7152 * channels[1]! + 0.0722 * channels[2]!;
}

function contrastRatio(foreground: string, background: string): number {
  const a = relativeLuminance(foreground);
  const b = relativeLuminance(background);
  return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
}

describe("@tinybots/web Card Studio & json-render configuration", () => {
  it("defines the exact Card Studio design tokens", () => {
    expect(CARD_STUDIO_TOKENS).toEqual({
      obsidian: "#1D2228",
      mintDeep: "#05CA47",
      apricot: "#F6A35D",
      citron: "#C0D956",
      honey: "#E8BE47",
      blossom: "#FF5FA2",
      ink: "#1D2228",
      paper: "#FFFFFF",
      frost: "#F3F5F7",
      tinyGrey: "#6E7781",
    });
    expect(BOT_THEMES[0]?.hex).toBe("#05CA47");
    expect(BOT_THEMES.at(-1)).toMatchObject({
      id: "blossom",
      label: "Blossom",
      hex: "#FF5FA2",
      avatar: "/assets/avatars/blossom-pink.webp",
    });
    expect(BOT_THEMES.map((theme) => theme.id)).toEqual([
      "mint-deep",
      "apricot",
      "citron",
      "honey",
      "obsidian",
      "blossom",
    ]);
  });

  it("adds Blossom's helpers, solo pose and accessible accent tokens", () => {
    expect(avatarForTheme("blossom")).toBe("/assets/avatars/blossom-pink.webp");
    expect(getBotTheme("blossom")).toMatchObject({ id: "blossom", hex: "#FF5FA2" });
    expect(onAccentForTheme("blossom")).toBe(BLOSSOM_TOKENS.onAccent);
    expect(lightSurfaceAccent("blossom")).toBe(BLOSSOM_TOKENS.lightInk);
    expect(darkSurfaceAccent("blossom")).toBe(BLOSSOM_TOKENS.darkAccent);
    expect(usesBlossomSolo("blossom")).toBe(true);
    expect(usesBlossomSolo("mint-deep")).toBe(false);
    // Existing themes keep their tokens unchanged.
    expect(onAccentForTheme("obsidian")).toBe("#FFFFFF");
    expect(onAccentForTheme("mint-deep")).toBe("#0A110C");
    expect(lightSurfaceAccent("mint-deep")).toBe("#00822B");
    expect(darkSurfaceAccent("mint-deep")).toBe("#00E04B");
    expect(darkSurfaceAccent("obsidian")).toBe("#A7B2BC");
  });

  it("keeps every Blossom accent pairing above WCAG AA contrast", () => {
    expect(BLOSSOM_TOKENS).toEqual({
      fill: "#FF5FA2",
      onAccent: "#1B0D14",
      lightInk: "#B8185F",
      darkAccent: "#FF85BA",
    });
    // On-accent ink on the vivid fill (6.65:1).
    expect(contrastRatio(BLOSSOM_TOKENS.onAccent, BLOSSOM_TOKENS.fill)).toBeGreaterThanOrEqual(4.5);
    // Light-surface text and links on white paper and frost (6.30:1 / 5.76:1).
    expect(contrastRatio(BLOSSOM_TOKENS.lightInk, CARD_STUDIO_TOKENS.paper)).toBeGreaterThanOrEqual(
      4.5,
    );
    expect(contrastRatio(BLOSSOM_TOKENS.lightInk, CARD_STUDIO_TOKENS.frost)).toBeGreaterThanOrEqual(
      4.5,
    );
    // Dark-surface activity text and chrome on ink (7.10:1).
    expect(contrastRatio(BLOSSOM_TOKENS.darkAccent, CARD_STUDIO_TOKENS.ink)).toBeGreaterThanOrEqual(
      4.5,
    );
    expect(contrastRatio(BLOSSOM_TOKENS.fill, CARD_STUDIO_TOKENS.ink)).toBeGreaterThanOrEqual(4.5);
  });

  it("includes all Card Studio CSS variables in tokens.css", () => {
    const css = readFileSync(resolve(import.meta.dirname, "../src/styles/tokens.css"), "utf8");
    for (const hex of Object.values(CARD_STUDIO_TOKENS)) {
      expect(css).toContain(hex);
    }
    for (const hex of Object.values(BLOSSOM_TOKENS)) {
      expect(css).toContain(hex);
    }
  });

  it("validates the sample json-render reply spec against the catalog", () => {
    const result = tinybotsReplyCatalog.validate(SAMPLE_REPLY_SPEC);
    expect(result.success).toBe(true);
  });

  it("ships the web third-party notices with license texts from public", () => {
    const notices = readFileSync(
      resolve(import.meta.dirname, "../public/THIRD_PARTY_NOTICES.md"),
      "utf8",
    );
    expect(notices).toContain("# @tinybots/web third-party notices");
    expect(notices).toContain("## Packages");
    expect(notices).toContain("## License texts");
    expect(notices).toContain("## License obligations");
    expect(notices).not.toContain("## Packages without a bundled license text");
  });
});

const BOT_SETTINGS_PAGES: BotSettingsPage[] = [
  "identity",
  "model",
  "memory",
  "access",
  "routines",
  "limits",
];

const APP_SETTINGS_PAGES: AppSettingsPage[] = [
  "providers",
  "connectors",
  "computers",
  "security",
  "notifications",
  "appearance",
  "usage",
  "export",
];

describe("@tinybots/web Milestone 1 screen contracts", () => {
  it("accepts the Bots and App settings screen union variants", () => {
    const screens = [
      { name: "bots" },
      { name: "bots", view: "overview" },
      { name: "bots", view: "shared" },
      { name: "bots", view: "bot", botId: "sunny", page: "memory" },
      { name: "appSettings", page: "providers" },
    ] satisfies Screen[];
    expect(screens).toHaveLength(5);
    expect(BOT_SETTINGS_PAGES).toEqual([
      "identity",
      "model",
      "memory",
      "access",
      "routines",
      "limits",
    ]);
    expect(APP_SETTINGS_PAGES).toEqual([
      "providers",
      "connectors",
      "computers",
      "security",
      "notifications",
      "appearance",
      "usage",
      "export",
    ]);
  });

  it("drops the legacy Settings hub routes from the modal host", () => {
    const modalHost = readFileSync(
      resolve(import.meta.dirname, "../src/components/ModalHost.tsx"),
      "utf8",
    );
    for (const route of [
      "settings",
      "soul",
      "memory",
      "model",
      "theme",
      "limits",
      "connectors",
      "computers",
      "memorySource",
      "memoryEdit",
      "notifications",
      "export",
      "routines",
    ]) {
      expect(modalHost).not.toContain(`name: "${route}"`);
    }
  });

  it("keeps the Milestone 1 UI copy free of prototype and placeholder labels", () => {
    for (const file of [
      "components/BotsPanel.tsx",
      "components/bots/BotPages.tsx",
      "components/bots/SharedMemoryScreen.tsx",
      "components/AppSettingsPanel.tsx",
      "components/MachinePicker.tsx",
      "components/Header.tsx",
      "components/Sidebar.tsx",
    ]) {
      const source = readFileSync(resolve(import.meta.dirname, "../src", file), "utf8");
      for (const text of [
        "No pinned computer",
        "prototype",
        "Prototype",
        "mock",
        "Mock",
        "lorem",
        "Demo only",
        "TODO",
        "FIXME",
      ]) {
        expect(source, `${file} contains ${text}`).not.toContain(text);
      }
    }
  });

  it("keeps the Milestone 1 CSS solid: no gradients, color-mix, backdrop-filter or translucent fills", () => {
    const css = readFileSync(resolve(import.meta.dirname, "../src/index.css"), "utf8");
    const milestoneStart = css.indexOf("/* Milestone 1 — Bots and App settings foundation.");
    expect(milestoneStart).toBeGreaterThan(0);
    const rules = css.slice(milestoneStart).replace(/\/\*[\s\S]*?\*\//g, "");
    expect(rules).not.toContain("gradient");
    expect(rules).not.toContain("color-mix");
    expect(rules).not.toContain("backdrop-filter");
    expect(rules).not.toMatch(/rgba\(/);
  });

  it("ships the dedicated Bots chrome icon in both tones", () => {
    for (const tone of ["chrome-light", "chrome-dark"]) {
      const file = readFileSync(
        resolve(import.meta.dirname, `../public/assets/icons/${tone}/bots.webp`),
      );
      expect(file.subarray(0, 4).toString()).toBe("RIFF");
      expect(file.includes(Buffer.from("WEBP"))).toBe(true);
    }
  });
});
