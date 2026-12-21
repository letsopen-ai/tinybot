import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { SAMPLE_REPLY_SPEC, tinybotsReplyCatalog } from "../src/lib/json-render";
import { BOT_THEMES, CARD_STUDIO_TOKENS } from "../src/lib/theme";

describe("@tinybots/web Card Studio & json-render configuration", () => {
  it("defines the exact Card Studio design tokens", () => {
    expect(CARD_STUDIO_TOKENS).toEqual({
      obsidian: "#1D2228",
      mintDeep: "#17A673",
      apricot: "#F6A35D",
      citron: "#C0D956",
      honey: "#E8BE47",
      ink: "#1D2228",
      paper: "#FFFFFF",
      frost: "#F3F5F7",
      tinyGrey: "#6E7781",
    });
    expect(BOT_THEMES[0]?.hex).toBe("#17A673");
    expect(BOT_THEMES.at(-1)).toMatchObject({
      id: "obsidian",
      hex: "#1D2228",
      avatar: "/assets/avatars/obsidian-black.webp",
    });
  });

  it("includes all Card Studio CSS variables in tokens.css", () => {
    const css = readFileSync(resolve(import.meta.dirname, "../src/styles/tokens.css"), "utf8");
    for (const hex of Object.values(CARD_STUDIO_TOKENS)) {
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
