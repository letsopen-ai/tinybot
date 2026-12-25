import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { BOT_THEMES, darkSurfaceAccent, deckAccent, onAccentForTheme } from "../src/lib/theme";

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
const darkPaletteBlock =
  /:root\[data-scheme="dark"\]\s*\{([^}]*--tinybot-paper[^}]*)\}/.exec(indexCss)?.[1] ?? "";
const lightPalette = { ...lightChatTokens };
const darkPalette = { ...lightPalette, ...declarations(darkPaletteBlock) };
const darkPaper = declarations(darkPaletteBlock)["--tinybot-paper"]!;

function styleProps(block: string): Record<string, string> {
  const result: Record<string, string> = {};
  for (const match of block.matchAll(/([a-z-]+)\s*:\s*([^;]+);/g)) {
    result[match[1]!] = match[2]!.trim();
  }
  return result;
}

/** Returns the body of the first CSS rule whose selector list contains `selector`. */
function blockOf(selector: string): string {
  const lines = indexCss.split("\n");
  for (let i = 0; i < lines.length; i++) {
    const first = lines[i]!.trim();
    if (!first || first.startsWith("/*") || first.startsWith("@") || first === "}") continue;
    let j = i;
    let header = first;
    while (!header.includes("{") && j + 1 < lines.length && header.endsWith(",")) {
      j += 1;
      header += "\n" + lines[j]!.trim();
    }
    if (!header.includes("{")) continue;
    const selectorList = header.slice(0, header.indexOf("{")).split(",").map((part) => part.trim());
    if (!selectorList.includes(selector)) continue;
    let body = header.slice(header.indexOf("{") + 1);
    let bodyLine = j;
    while (!body.includes("}") && bodyLine + 1 < lines.length) {
      bodyLine += 1;
      body += "\n" + lines[bodyLine]!;
    }
    return body.slice(0, body.indexOf("}"));
  }
  throw new Error(`Missing CSS rule ${selector}`);
}

function prop(selector: string, name: string): string {
  const value = styleProps(blockOf(selector))[name];
  if (!value) throw new Error(`Missing ${name} in ${selector}`);
  return value;
}

function splitTopLevelCommas(value: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let start = 0;
  for (let i = 0; i < value.length; i += 1) {
    const ch = value[i]!;
    if (ch === "(") depth += 1;
    else if (ch === ")") depth -= 1;
    else if (ch === "," && depth === 0) {
      parts.push(value.slice(start, i));
      start = i + 1;
    }
  }
  parts.push(value.slice(start));
  return parts.map((part) => part.trim());
}

function parseStop(stop: string): { color: string; percent: number | null } {
  const match = /^(.*?)\s+(\d+(?:\.\d+)?)%$/.exec(stop.trim());
  if (match) return { color: match[1]!.trim(), percent: Number(match[2]) };
  return { color: stop.trim(), percent: null };
}

/** Resolves tokens and solid sRGB color-mix() so tests check real painted contrast. */
function resolveHex(value: string, map: Record<string, string>): string {
  const v = value.trim().replace(/\s*!important$/i, "");
  if (/^#[0-9a-f]{6}$/i.test(v)) return v.toLowerCase();
  const varMatch = /^var\((--[\w-]+)(?:,\s*([\s\S]+))?\)$/.exec(v);
  if (varMatch) {
    const found = map[varMatch[1]!];
    if (found) return resolveHex(found, map);
    if (varMatch[2]) return resolveHex(varMatch[2], map);
    throw new Error(`Unresolved token ${v}`);
  }
  if (v.startsWith("color-mix(") && v.endsWith(")")) {
    const parts = splitTopLevelCommas(v.slice("color-mix(".length, -1).trim());
    if (parts.length !== 3 || !/^in srgb$/i.test(parts[0]!)) {
      throw new Error(`Unsupported color mix ${v}`);
    }
    const a = parseStop(parts[1]!);
    const b = parseStop(parts[2]!);
    let pa = a.percent;
    let pb = b.percent;
    if (pa === null && pb === null) {
      pa = 50;
      pb = 50;
    } else if (pa === null) {
      pa = 100 - pb!;
    } else if (pb === null) {
      pb = 100 - pa;
    }
    const first = resolveHex(a.color, map);
    const second = resolveHex(b.color, map);
    const channels = [1, 3, 5].map((offset) => {
      const ca = Number.parseInt(first.slice(offset, offset + 2), 16);
      const cb = Number.parseInt(second.slice(offset, offset + 2), 16);
      const mixed = Math.round((ca * pa! + cb * pb!) / 100);
      return Math.min(255, Math.max(0, mixed)).toString(16).padStart(2, "0");
    });
    return `#${channels.join("")}`;
  }
  throw new Error(`Unsupported colour ${v}`);
}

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
    expect(darkSurface).toBe("#1a1a1e");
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

describe("Pure Graphite dark surfaces and fixed contrast rules", () => {
  it("uses the approved Pure Graphite dark tokens and canvas", () => {
    expect(token(darkChatTokens, "--tinybot-paper")).toBe("#131316");
    expect(token(darkChatTokens, "--tinybot-frost")).toBe("#1c1c20");
    expect(token(darkChatTokens, "--tinybot-line")).toBe("#2b2c31");
    expect(token(darkChatTokens, "--chat-bot-surface")).toBe("#1a1a1e");
    expect(token(darkChatTokens, "--chat-user-surface")).toBe("#26262c");
    expect(token(darkChatTokens, "--chat-bot-code-surface")).toBe("#2e2e35");
    expect(token(darkChatTokens, "--chat-bot-code-block-surface")).toBe("#101013");
    expect(token(darkChatTokens, "--chat-bot-rule")).toBe("#3a3a42");
    expect(token(darkChatTokens, "--tinybot-ink")).toBe("#f4f4f6");
    expect(token(darkChatTokens, "--secondary")).toBe("#a8a8b2");
    expect(token(darkChatTokens, "--tinybot-tiny-grey")).toBe("#92929c");
    expect(token(darkChatTokens, "--chat-bot-muted")).toBe("#c8c8d0");
    expect(token(darkChatTokens, "--chat-bot-quote")).toBe("#dddde4");
    expect(indexCss).toContain("background: #0b0b0d;");
    expect(indexCss).not.toContain("#0f1418");
    const lightActivity = styleProps(blockOf(".activity"));
    expect(lightActivity["--activity-bg"]).toBe("#1D2228");
    expect(lightActivity["--activity-border"]).toBe("#343A42");
    expect(lightActivity["--activity-text"]).toBe("#FFFFFF");
    expect(lightActivity["--activity-muted"]).toBe("#C9CFD6");
    expect(contrastRatio("#FFFFFF", "#1D2228")).toBeGreaterThanOrEqual(4.5);
    expect(contrastRatio("#C9CFD6", "#1D2228")).toBeGreaterThanOrEqual(4.5);

    const darkActivity = styleProps(blockOf(':where([data-scheme="dark"]) .activity'));
    expect(darkActivity["--activity-bg"]).toBe("#202026");
    expect(darkActivity["--activity-border"]).toBe("#35353E");
    expect(darkActivity["--activity-text"]).toBe("#F4F4F6");
    expect(darkActivity["--activity-muted"]).toBe("#B6B6C0");
    expect(contrastRatio("#F4F4F6", "#202026")).toBeGreaterThanOrEqual(4.5);
    expect(contrastRatio("#B6B6C0", "#202026")).toBeGreaterThanOrEqual(4.5);
    for (const theme of BOT_THEMES) {
      expect(
        contrastRatio(darkSurfaceAccent(theme.id), "#202026"),
        `${theme.id} accent on dark activity bar`,
      ).toBeGreaterThanOrEqual(4.5);
    }
  });

  it.each([
    ["light", lightPalette],
    ["dark", darkPalette],
  ])("keeps fixed P0/P1 surfaces readable in %s mode", (_scheme, map) => {
    const pairs: Array<[string, string]> = [
      [".inviteItem code", "invite link code"],
      [".usageBotGrid > div", "usage per-bot card"],
      [".routineConfirm", "routine delete confirmation"],
      [".routineState.paused", "paused routine badge"],
      [".routineState.done", "done routine badge"],
      [".passkeyStepButton.ink", "passkey step button"],
      [".passkeyStepLink code", "passkey step link"],
      [".replyFallbackRaw", "reply fallback raw panel"],
    ];
    for (const [selector, label] of pairs) {
      const foreground = resolveHex(prop(selector, "color"), map);
      const background = resolveHex(prop(selector, "background"), map);
      expect(contrastRatio(foreground, background), `${label} (${foreground} on ${background})`).toBeGreaterThanOrEqual(4.5);
    }

    const bubble = resolveHex(map["--chat-bot-surface"]!, map);
    for (const selector of [".replyFallbackTitle", ".replyFallbackToggle"]) {
      const foreground = resolveHex(prop(selector, "color"), map);
      expect(contrastRatio(foreground, bubble), selector).toBeGreaterThanOrEqual(4.5);
    }
  });

  it("replaces hardcoded light fills on the fixed P0 rules", () => {
    for (const selector of [
      ".inviteItem code",
      ".usageBotGrid > div",
      ".routineConfirm",
      ".passkeyStepButton.ink",
    ]) {
      expect(prop(selector, "background"), selector).not.toMatch(/(^|\s)(white|#fff)/i);
    }
    expect(prop(".routineState.paused", "background")).toBe("var(--frost)");
    expect(prop(".routineState.done", "background")).not.toContain("white");
    expect(prop(".routineState.done", "background")).toContain("var(--paper)");
    expect(indexCss).toContain(".empty {\n  background: var(--paper);\n  border: 1px solid var(--line);\n}");
    expect(prop(".connectionSwitch .switch::before", "display")).toBe("none");
    expect(prop(".connectionSwitch .switch::after", "background")).toBe("var(--ink)");
  });

  it("guards danger, delete and error contrast in both schemes", () => {
    const lightDanger = {
      fg: resolveHex(prop(".pill.danger", "color"), lightPalette),
      bg: resolveHex(prop(".pill.danger", "background"), lightPalette),
    };
    expect(contrastRatio(lightDanger.fg, lightDanger.bg)).toBeGreaterThanOrEqual(4.5);
    const darkDanger = {
      fg: resolveHex(prop(':where([data-scheme="dark"]) .pill.danger', "color"), darkPalette),
      bg: resolveHex(prop(':where([data-scheme="dark"]) .pill.danger', "background"), darkPalette),
    };
    expect(darkDanger.fg).toBe("#ff9b93");
    expect(darkDanger.bg).toBe("#361b1c");
    expect(contrastRatio(darkDanger.fg, darkDanger.bg)).toBeGreaterThanOrEqual(4.5);
    expect(prop(".links button.danger", "background")).toBe("#fbeae6");

    for (const [selector, map] of [
      [".routineActions .routineDelete", lightPalette],
      [':where([data-scheme="dark"]) .routineActions .routineDelete', darkPalette],
      [".passkeyError", lightPalette],
      [':where([data-scheme="dark"]) .passkeyError', darkPalette],
    ] as const) {
      const fg = resolveHex(prop(selector, "color"), map);
      const paper = resolveHex(map["--paper"]!, map);
      expect(contrastRatio(fg, paper), selector).toBeGreaterThanOrEqual(4.5);
    }
  });

  it("scopes legacy nav, active and hover inversion rules away from the rails", () => {
    expect(indexCss).not.toMatch(/^nav button\s*\{/m);
    expect(indexCss).not.toMatch(/^\.active\s*,/m);
    expect(indexCss).not.toContain(':where([data-scheme="dark"]) .active,');
    expect(prop(".tabs button.active", "background")).toBe("var(--ink)");
    expect(prop(".tabs button.active", "color")).toBe("var(--paper)");
    expect(prop(".botAccordionHead.active", "background")).toBe("var(--tint)");
  });

  it("implements transparent flat Settings and Bots rail rows with straight active accents", () => {
    expect(prop(".appSettingsGroup", "gap")).toBe("4px");
    expect(prop(".appSettingsNav", "background")).toBe("transparent");
    expect(prop(".appSettingsNav", "border-radius")).toBe("10px");
    expect(prop(".appSettingsNav.active", "background")).toBe("var(--paper)");
    expect(prop(".appSettingsNav.active", "box-shadow")).toBe("none");
    expect(prop(".appSettingsNav.active::before", "background")).toBe("var(--accent)");
    expect(prop(".appSettingsNav.active::before", "width")).toBe("3px");
    expect(prop(".appSettingsNav.active", "box-shadow")).not.toContain("inset");
    expect(prop(".botSubnav", "gap")).toBe("3px");
    expect(prop(".botSubitem", "background")).toBe("transparent");
    expect(prop(".botSubitem", "border-radius")).toBe("9px");
    expect(prop(".botSubitem.active", "background")).toBe("var(--bot-accent)");
  });

  it("keeps unselected pills distinct inside frost cards and fixes row layouts", () => {
    expect(prop(".botPageCard .pill:not(.primary)", "background")).toBe("var(--paper)");
    expect(prop(".botPageCard .pill:not(.primary)", "border")).toBe("1px solid var(--line)");
    expect(prop(".botPageCard .pill:not(.primary)", "color")).toBe("var(--ink)");
    expect(prop(".content label.row", "display")).toBe("flex");
    expect(prop(".content label.row", "align-items")).toBe("center");
    expect(prop(".botPageRow small.botPageStatusLine", "display")).toBe("flex");
    expect(prop(".botPageRow small.botPageStatusLine", "gap")).toBe("2px 6px");
    expect(prop(".routineEditActions", "display")).toBe("flex");
    expect(prop(".checkboxGrid", "display")).toBe("grid");
    expect(prop(".customApiKeyCard", "margin-top")).toBe("14px");
  });

  it("provides desktop modal width tiers without touching mobile breakpoints", () => {
    const media = indexCss.slice(indexCss.indexOf("@media (min-width: 801px) {\n  .appModal.modalCompact"));
    expect(media).toContain("width: min(560px, 94vw);");
    expect(media).toContain("width: min(700px, 94vw);");
    expect(media).toContain("width: min(720px, 94vw);");
    expect(media).toContain("width: min(820px, 94vw);");
    expect(media).toContain("width: min(640px, 94vw);");
    expect(media).toContain(".appModal.modalMedium .list {");
    expect(media).toContain("grid-template-columns: repeat(2, minmax(0, 1fr));");
  });

  it("keeps model lists wide", () => {
    expect(prop(".providerModelList", "max-height")).toBe("360px");
  });

  it("softens dark mobile Bots outlines and buttons", () => {
    expect(prop(':where([data-scheme="dark"]) .mSharedRow', "box-shadow")).not.toContain("var(--ink)");
    expect(prop(':where([data-scheme="dark"]) .mSharedRow', "box-shadow")).toContain("var(--mint-surface-ink)");
    expect(prop(':where([data-scheme="dark"]) .switch', "background")).toBe("var(--line)");
  });
});

describe("Deck contrast", () => {
  const deckCss = readFileSync(resolve(import.meta.dirname, "../src/styles/deck.css"), "utf8");
  const block = (selector: string): string => {
    const start = deckCss.indexOf(`${selector} {`);
    if (start < 0) throw new Error(`Missing ${selector}`);
    return deckCss.slice(start, deckCss.indexOf("}", start));
  };
  const base = declarations(/:root\s*\{([^}]*--secondary:[^}]*)\}/.exec(indexCss)?.[1] ?? "");
  const light = { ...base, ...lightPalette, ...declarations(block(".dk")) };
  const dark = { ...base, ...darkPalette, ...declarations(block(':root[data-scheme="dark"] .dk')) };
  const error = {
    light: styleProps(block(".dkRow small.dkError")).color!,
    dark: styleProps(block(':root[data-scheme="dark"] .dkRow small.dkError')).color!,
  };

  for (const [scheme, map] of [["light", light], ["dark", dark]] as const) {
    it(`keeps every text colour at 4.5:1 or more in ${scheme}`, () => {
      const pairs = [
        ["--ink", "--paper"],
        ["--ink", "--frost"],
        ["--ink", "--dk-sunk"],
        ["--paper", "--ink"],
        ["--secondary", "--paper"],
        ["--secondary", "--frost"],
        ["--secondary", "--dk-sunk"],
        ["--dk-ok", "--frost"],
        ["--dk-ok", "--dk-sunk"],
      ] as const;
      for (const [text, surface] of pairs) {
        const ratio = contrastRatio(
          resolveHex(`var(${text})`, map),
          resolveHex(`var(${surface})`, map),
        );
        expect(ratio, `${text} on ${surface}`).toBeGreaterThanOrEqual(4.5);
      }
      for (const surface of ["--paper", "--frost"]) {
        expect(
          contrastRatio(error[scheme], resolveHex(`var(${surface})`, map)),
          `error on ${surface}`,
        ).toBeGreaterThanOrEqual(4.5);
      }
      for (const theme of BOT_THEMES) {
        const { fill, on } = deckAccent(theme.id, scheme);
        expect(contrastRatio(on, fill), `status on ${theme.id}`).toBeGreaterThanOrEqual(4.5);
      }
    });
  }

  it("has a rule for every Deck class, so no control can be invisible", () => {
    const used = new Set<string>();
    for (const file of ["Deck", "DeckInbox", "DeckWork", "DeckComputers", "DeckLearned", "DeckScheduled", "parts"]) {
      const source = readFileSync(
        resolve(import.meta.dirname, `../src/components/deck/${file}.tsx`),
        "utf8",
      );
      for (const match of source.matchAll(/["\s](dk[A-Z][A-Za-z]*)(?=["\s])/g)) used.add(match[1]!);
    }
    expect([...used].filter((name) => !new RegExp(`\\.${name}\\b`).test(deckCss))).toEqual([]);
  });

  it("shows the waiting count and the stage of a black bot readably", () => {
    for (const theme of BOT_THEMES) {
      const on = onAccentForTheme(theme.id);
      expect(contrastRatio(theme.hex, on), theme.id).toBeGreaterThanOrEqual(4.5);
    }
    const role = styleProps(
      block(':root[data-scheme="dark"] .dk[data-bot-theme="obsidian"] .dkStageText p'),
    ).color!;
    expect(contrastRatio(role, resolveHex("var(--obsidian-backing)", dark))).toBeGreaterThanOrEqual(4.5);
  });
});

describe("Deck pictures", () => {
  it("has every section icon in both tones, and the three computers", () => {
    const file = (name: string) =>
      readFileSync(resolve(import.meta.dirname, `../public/assets/${name}.webp`));
    for (const icon of ["deck", "inbox", "work", "computers", "learned", "routines", "chat"]) {
      for (const tone of ["light", "dark"]) {
        const bytes = file(`icons/chrome-${tone}/${icon}`);
        expect(bytes.subarray(8, 12).toString("latin1"), icon).toBe("WEBP");
        expect(bytes.length, icon).toBeLessThan(40_000);
      }
    }
    for (const art of ["laptop", "desktop", "tower"]) {
      expect(file(`computers/${art}`).length, art).toBeLessThan(60_000);
    }
  });
});
