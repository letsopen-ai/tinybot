import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { BOT_THEMES, darkSurfaceAccent, onAccentForTheme } from "../src/lib/theme";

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

function declarations(block: string): Record<string, string> {
  const tokens: Record<string, string> = {};
  for (const match of block.matchAll(/(--[\w-]+)\s*:\s*([^;]+);/g)) {
    tokens[match[1]!] = match[2]!.trim();
  }
  return tokens;
}

const tokensCss = readFileSync(resolve(import.meta.dirname, "../src/styles/tokens.css"), "utf8");
const indexCss = readFileSync(resolve(import.meta.dirname, "../src/index.css"), "utf8");

const lightChatTokens = declarations(/:root\s*\{([\s\S]*?)\}/.exec(tokensCss)?.[1] ?? "");
const darkChatTokens = declarations(
  /:root\[data-scheme="dark"\]\s*\{([^}]*--chat-bot-surface[^}]*)\}/.exec(indexCss)?.[1] ?? "",
);
const darkPaper = declarations(
  /:root\[data-scheme="dark"\]\s*\{([^}]*--tinybot-paper[^}]*)\}/.exec(indexCss)?.[1] ?? "",
)["--tinybot-paper"]!;

function token(tokens: Record<string, string>, name: string): string {
  const value = tokens[name];
  if (!value || !/^#[0-9a-f]{6}$/i.test(value)) {
    throw new Error(`Missing solid colour token ${name}: ${value ?? "undefined"}`);
  }
  return value;
}

describe("chat thread dark and light contrast", () => {
  it("keeps bot reply surfaces dark instead of inheriting the inverted --ink token", () => {
    const lightSurface = token(lightChatTokens, "--chat-bot-surface");
    const darkSurface = token(darkChatTokens, "--chat-bot-surface");
    expect(lightSurface).toBe("#1D2228");
    expect(darkSurface).toBe("#26323C");
    // Both reply surfaces stay dark enough for light text (the root-cause guard).
    expect(relativeLuminance(lightSurface)).toBeLessThan(0.05);
    expect(relativeLuminance(darkSurface)).toBeLessThan(0.05);
    expect(indexCss).toContain("background: var(--chat-bot-surface);");
    expect(indexCss).not.toMatch(/\.bubble\s*\{[^}]*background:\s*var\(--ink\)/);
  });

  it.each([
    ["light", lightChatTokens],
    ["dark", darkChatTokens],
  ])("clears WCAG AA across every chat reply surface in %s mode", (_scheme, tokens) => {
    const botSurface = token(tokens, "--chat-bot-surface");
    const botText = token(tokens, "--chat-bot-text");
    const codeSurface = token(tokens, "--chat-bot-code-surface");
    const codeBlockSurface = token(tokens, "--chat-bot-code-block-surface");
    const userSurface = token(tokens, "--chat-user-surface");
    const userText = token(tokens, "--chat-user-text");

    const pairs: Array<[string, string, string]> = [
      [botText, botSurface, "bot reply text"],
      [token(tokens, "--chat-bot-muted"), botSurface, "muted reply text"],
      [token(tokens, "--chat-bot-quote"), botSurface, "blockquote text"],
      [botText, codeSurface, "inline code"],
      [botText, codeBlockSurface, "code block"],
      [userText, userSurface, "user bubble"],
    ];
    for (const [foreground, background, label] of pairs) {
      expect(contrastRatio(foreground, background), label).toBeGreaterThanOrEqual(4.5);
    }

    // Every bot theme's link accent on the bot bubble.
    for (const theme of BOT_THEMES) {
      expect(
        contrastRatio(darkSurfaceAccent(theme.id), botSurface),
        `${theme.id} link on bot bubble`,
      ).toBeGreaterThanOrEqual(4.5);
      // Approval card and reply action accents on the dark paper card.
      expect(contrastRatio(darkSurfaceAccent(theme.id), darkPaper)).toBeGreaterThanOrEqual(4.5);
      // Solid quick-action chips pair the vivid fill with its approved on-accent ink.
      expect(
        contrastRatio(onAccentForTheme(theme.id), theme.hex),
        `${theme.id} on-accent`,
      ).toBeGreaterThanOrEqual(4.5);
    }
  });

  it("wires reply, markdown, approval and chip styles to scheme-safe tokens", () => {
    expect(indexCss).toContain("color: var(--accent-bright, var(--accent));");
    expect(indexCss).toContain("background: var(--chat-bot-code-surface);");
    expect(indexCss).toContain("background: var(--chat-bot-code-block-surface);");
    expect(indexCss).toContain("color: var(--chat-user-text);");
    expect(indexCss).toContain("background: color-mix(in srgb, var(--ink) 6%, var(--paper));");
    expect(indexCss).not.toContain("color-mix(in srgb, var(--ink) 6%, white)");
    expect(indexCss).toContain("background: var(--paper);\n  color: var(--ink);\n  border-radius: 100px;");
    expect(indexCss).toContain(".replyAction.replyActionPrimary {");
    expect(indexCss).toContain("background: var(--accent);\n  color: var(--on-accent);");
    const buttonSource = readFileSync(
      resolve(import.meta.dirname, "../src/components/ui/button.tsx"),
      "utf8",
    );
    expect(buttonSource).toContain("text-[var(--on-accent)]");
    expect(buttonSource).not.toContain("bg-[var(--accent)] text-[var(--ink)]");
    const replySource = readFileSync(
      resolve(import.meta.dirname, "../src/lib/json-render.tsx"),
      "utf8",
    );
    expect(replySource).toContain("replyActionPrimary");
    expect(replySource).toContain("replyActionSubtle");
  });
});
