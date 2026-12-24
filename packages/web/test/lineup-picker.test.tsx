import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { useState } from "react";
import { describe, expect, it, vi } from "vitest";
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { LineupBotPicker, LINEUP_HEIGHT, LINEUP_IMAGE, LINEUP_SLICES, LINEUP_WIDTH } from "../src/components/LineupBotPicker";
import { BOT_THEMES, getBotTheme, type BotThemeToken } from "../src/lib/theme";

const indexCssPath = [resolve(process.cwd(), "src/index.css"), resolve(process.cwd(), "packages/web/src/index.css")].find(
  existsSync,
)!;
const indexCss = readFileSync(indexCssPath, "utf8");

function ruleBodiesFor(selector: string): string[] {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return [...indexCss.matchAll(new RegExp(`${escaped}\\s*\\{([^}]*)\\}`, "g"))].map(
    (match) => match[1] ?? "",
  );
}

function Harness({
  initial = "mint-deep" as BotThemeToken["id"],
  onChange,
}: {
  initial?: BotThemeToken["id"];
  onChange?: (id: BotThemeToken["id"]) => void;
}) {
  const [value, setValue] = useState<BotThemeToken["id"]>(initial);
  return (
    <LineupBotPicker
      value={value}
      onChange={(next) => {
        setValue(next);
        onChange?.(next);
      }}
    />
  );
}

describe("LineupBotPicker", () => {
  it("shows the full six-bot lineup with exact non-overlapping slice math", () => {
    expect(LINEUP_IMAGE).toBe("/assets/lineup-6-cutout.webp");
    expect([LINEUP_WIDTH, LINEUP_HEIGHT]).toEqual([1672, 560]);
    expect(LINEUP_SLICES.map((slice) => slice.id)).toEqual([
      "mint-deep",
      "obsidian",
      "citron",
      "apricot",
      "honey",
      "blossom",
    ]);
    expect(LINEUP_SLICES.map((slice) => [slice.x0, slice.x1])).toEqual([
      [0, 307],
      [307, 573],
      [573, 820],
      [820, 1076],
      [1076, 1328],
      [1328, 1672],
    ]);
    // Spotlight centres sit on each character's body, not just the slice box,
    // so Mint Deep and Blossom's wide end slices still align dead-centre.
    expect(LINEUP_SLICES.map((slice) => slice.center)).toEqual([
      175, 442, 695, 948, 1201, 1465,
    ]);
    for (const slice of LINEUP_SLICES) {
      expect(slice.center).toBeGreaterThan(slice.x0);
      expect(slice.center).toBeLessThan(slice.x1);
    }
    // Slices tile the entire approved image with no gaps or overlaps.
    expect(LINEUP_SLICES[0]!.x0).toBe(0);
    expect(LINEUP_SLICES.at(-1)!.x1).toBe(LINEUP_WIDTH);
    for (let index = 1; index < LINEUP_SLICES.length; index += 1) {
      expect(LINEUP_SLICES[index]!.x0).toBe(LINEUP_SLICES[index - 1]!.x1);
    }
    expect(new Set(LINEUP_SLICES.map((slice) => slice.id))).toEqual(
      new Set(BOT_THEMES.map((theme) => theme.id)),
    );
  });

  it("renders six radios with the selected theme checked and the full lineup art", () => {
    render(<Harness initial="blossom" />);
    const group = screen.getByRole("radiogroup", { name: "Bot colour" });
    const radios = within(group).getAllByRole("radio");
    expect(radios).toHaveLength(6);
    expect(radios.map((radio) => radio.getAttribute("aria-label"))).toEqual([
      "Mint Deep",
      "Obsidian",
      "Citron",
      "Apricot",
      "Honey",
      "Blossom",
    ]);
    const blossom = within(group).getByRole("radio", { name: "Blossom" });
    expect(blossom.getAttribute("aria-checked")).toBe("true");
    expect(blossom.tabIndex).toBe(0);
    expect(
      within(group)
        .getAllByRole("radio")
        .filter((radio) => radio.getAttribute("aria-checked") === "true"),
    ).toHaveLength(1);
    // Every slice renders the same approved lineup image, cropped by its own style.
    const images = group.querySelectorAll("img");
    expect(images).toHaveLength(6);
    for (const image of images) expect(image.getAttribute("src")).toBe("/assets/lineup-6-cutout.webp");
    expect(screen.getByText("Pink bows, sparkles and heart")).toBeTruthy();
  });

  it("selects on click and keeps aria-checked and the summary in sync", async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    render(<Harness initial="mint-deep" onChange={onChange} />);

    await user.click(screen.getByRole("radio", { name: "Blossom" }));
    expect(onChange).toHaveBeenLastCalledWith("blossom");
    expect(screen.getByRole("radio", { name: "Blossom" }).getAttribute("aria-checked")).toBe("true");
    expect(screen.getByRole("radio", { name: "Mint Deep" }).getAttribute("aria-checked")).toBe(
      "false",
    );
    expect(screen.getByText("Pink bows, sparkles and heart")).toBeTruthy();

    // The quick-select swatch buttons stay in sync and work on phones too.
    await user.click(screen.getByRole("button", { name: "Choose Apricot" }));
    expect(onChange).toHaveBeenLastCalledWith("apricot");
    expect(screen.getByRole("radio", { name: "Apricot" }).getAttribute("aria-checked")).toBe(
      "true",
    );
    expect(screen.getByRole("button", { name: "Choose Apricot" }).getAttribute("aria-pressed")).toBe(
      "true",
    );
    expect(screen.getByText("Tangerine planner, cosy and kind")).toBeTruthy();
  });

  it("moves selection with arrow keys, wrapping at both ends, plus Home and End", async () => {
    const user = userEvent.setup();
    render(<Harness initial="mint-deep" />);
    const mint = screen.getByRole("radio", { name: "Mint Deep" });
    mint.focus();

    await user.keyboard("{ArrowRight}");
    expect(screen.getByRole("radio", { name: "Obsidian" }).getAttribute("aria-checked")).toBe(
      "true",
    );
    expect(document.activeElement).toBe(screen.getByRole("radio", { name: "Obsidian" }));

    await user.keyboard("{ArrowLeft}");
    expect(screen.getByRole("radio", { name: "Mint Deep" }).getAttribute("aria-checked")).toBe(
      "true",
    );

    await user.keyboard("{ArrowLeft}");
    expect(screen.getByRole("radio", { name: "Blossom" }).getAttribute("aria-checked")).toBe(
      "true",
    );
    expect(document.activeElement).toBe(screen.getByRole("radio", { name: "Blossom" }));

    await user.keyboard("{ArrowRight}");
    expect(screen.getByRole("radio", { name: "Mint Deep" }).getAttribute("aria-checked")).toBe(
      "true",
    );

    await user.keyboard("{End}");
    expect(screen.getByRole("radio", { name: "Blossom" }).getAttribute("aria-checked")).toBe(
      "true",
    );
    await user.keyboard("{Home}");
    expect(screen.getByRole("radio", { name: "Mint Deep" }).getAttribute("aria-checked")).toBe(
      "true",
    );
    await user.keyboard("{ArrowUp}");
    expect(screen.getByRole("radio", { name: "Blossom" }).getAttribute("aria-checked")).toBe(
      "true",
    );
  });

  it("moves one shared light to the centre of the selected bot", async () => {
    const user = userEvent.setup();
    render(<Harness initial="mint-deep" />);
    const group = screen.getByRole("radiogroup", { name: "Bot colour" });
    const beam = group.querySelector(".lineupBeam");
    expect(group.querySelectorAll(".lineupBeam")).toHaveLength(1);
    for (const light of group.querySelectorAll(".lineupLight")) {
      expect(light.getAttribute("aria-hidden")).toBe("true");
    }
    for (const slice of LINEUP_SLICES) {
      await user.click(screen.getByRole("radio", { name: getBotTheme(slice.id).label }));
      expect(Number.parseFloat(group.style.getPropertyValue("--lineup-spot-x"))).toBeCloseTo(
        (slice.center / LINEUP_WIDTH) * 100,
        5,
      );
      // The same element stays mounted, so the light glides instead of blinking.
      expect(group.querySelector(".lineupBeam")).toBe(beam);
    }
  });

  it("gives every bot one shadow and a name label", () => {
    render(<Harness initial="honey" />);
    for (const radio of screen.getAllByRole("radio")) {
      expect(radio.querySelectorAll(".lineupShadow")).toHaveLength(1);
      expect(radio.querySelector(".lineupChoicePill")?.textContent).toBe(
        radio.getAttribute("aria-label"),
      );
    }
  });

  it("selects every one of the six bots from the quick choices and keeps the summary in sync", async () => {
    const user = userEvent.setup();
    render(<Harness initial="mint-deep" />);
    for (const slice of LINEUP_SLICES) {
      const theme = getBotTheme(slice.id);
      await user.click(screen.getByRole("button", { name: `Choose ${theme.label}` }));
      expect(screen.getByRole("radio", { name: theme.label }).getAttribute("aria-checked")).toBe(
        "true",
      );
      expect(
        screen.getByRole("button", { name: `Choose ${theme.label}` }).getAttribute("aria-pressed"),
      ).toBe("true");
      expect(screen.getByText(slice.cue)).toBeTruthy();
      const selected = document.querySelectorAll(".lineupChoice.selected");
      expect(selected).toHaveLength(1);
      expect(selected[0]?.getAttribute("aria-label")).toBe(theme.label);
    }
  });

  it("never dims or desaturates a bot", () => {
    for (const body of ruleBodiesFor(".lineupFigure")) {
      expect(body).not.toMatch(/opacity|saturate|grayscale/);
    }
    expect(ruleBodiesFor(".lineupFigure")[0]).not.toMatch(/filter:/);
  });

  it("follows the app theme and uses white light only", () => {
    const [light, dark] = ruleBodiesFor(".lineupPicker");
    for (const body of [light!, dark!]) {
      expect(body).toMatch(/--lineup-backdrop:/);
      for (const name of ["beam", "core", "pool"]) {
        const value = new RegExp(`--lineup-${name}:([^;]+);`).exec(body)?.[1] ?? "";
        const colours = value.match(/#[0-9a-f]+|rgb\([^)]*\)|var\([^)]*\)/gi) ?? [];
        expect(colours.length).toBeGreaterThan(0);
        for (const colour of colours) expect(colour).toMatch(/^(#ffffff|rgb\(255 255 255)/);
      }
    }
  });

  it("stops the glide when reduced motion is requested", () => {
    expect(indexCss).toMatch(
      /@media \(prefers-reduced-motion: reduce\) \{\s*\.lineupLight,[^}]*transition: none;/,
    );
  });
});
