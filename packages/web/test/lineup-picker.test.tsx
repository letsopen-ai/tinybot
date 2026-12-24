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
    expect(LINEUP_IMAGE).toBe("/assets/lineup-6.webp");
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
    for (const image of images) expect(image.getAttribute("src")).toBe("/assets/lineup-6.webp");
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

  it("keeps all six candidates full colour and draws a centred spotlight assembly for every slice", () => {
    for (const slice of LINEUP_SLICES) {
      const { container, unmount } = render(<LineupBotPicker value={slice.id} onChange={() => {}} />);
      const group = screen.getByRole("radiogroup", { name: "Bot colour" });
      const radios = within(group).getAllByRole("radio");
      expect(radios).toHaveLength(6);

      const selected = radios.filter((radio) => radio.getAttribute("aria-checked") === "true");
      expect(selected).toHaveLength(1);
      expect(selected[0]!.classList.contains("selected")).toBe(true);

      const lights = group.querySelector(".lineupStageLights");
      expect(lights?.getAttribute("aria-hidden")).toBe("true");
      expect(lights?.querySelector(".lineupChoiceLamp")).toBeNull();
      expect(lights?.querySelector(".lineupChoicePill")).toBeNull();
      const lightEls = [...(lights?.querySelectorAll(".lineupChoiceLight") ?? [])];
      expect(lightEls).toHaveLength(6);
      const selectedLights = lightEls.filter((light) => light.classList.contains("selected"));
      expect(selectedLights).toHaveLength(1);
      const selectedIndex = LINEUP_SLICES.findIndex((candidate) => candidate.id === slice.id);
      expect(lightEls[selectedIndex]?.classList.contains("selected")).toBe(true);

      const beamGradientRefs = new Set<string>();
      for (let index = 0; index < radios.length; index += 1) {
        const choice = radios[index] as HTMLElement;
        expect(choice.classList.contains("selected")).toBe(choice === selected[0]);
        expect(choice.querySelector(".lineupChoiceArt img")?.getAttribute("src")).toBe(
          LINEUP_IMAGE,
        );
        // The lamp cap and accent pill stay outside the clipped stage lights overlay.
        expect(choice.querySelector(".lineupChoiceLamp")).toBeTruthy();
        expect(choice.querySelector(".lineupChoicePill")).toBeTruthy();
        expect(choice.querySelector(".lineupChoiceBeam")).toBeNull();
        expect(choice.querySelector(".lineupChoicePool")).toBeNull();

        const light = lightEls[index]!;
        expect(light.querySelector(".lineupChoiceLamp")).toBeNull();
        expect(light.querySelector(".lineupChoicePool")).toBeTruthy();
        const beam = light.querySelector("svg.lineupChoiceBeam");
        expect(beam).toBeTruthy();
        const polygon = beam?.querySelector("polygon.spotBeamFill");
        expect(polygon).toBeTruthy();
        expect(polygon?.getAttribute("points")).toBe("44,0 56,0 100,100 0,100");
        expect(beam?.querySelectorAll("line.spotBeamEdge")).toHaveLength(2);
        expect(beam?.querySelector(".spotBeamEdgeShadow")).toBeNull();
        const fill = polygon?.getAttribute("fill") ?? "";
        const gradientId = /^url\(#(.+)\)$/.exec(fill)?.[1];
        expect(gradientId).toBeTruthy();
        expect(container.querySelector(`[id="${gradientId}"]`)).toBeTruthy();
        beamGradientRefs.add(fill);
      }
      expect(beamGradientRefs.size).toBe(6);

      const selectedRadio = selected[0] as HTMLElement;
      const selectedLight = selectedLights[0] as HTMLElement;
      const expectedCenter = ((slice.center - slice.x0) / (slice.x1 - slice.x0)) * 100;
      expect(Number.parseFloat(selectedRadio.style.getPropertyValue("--lineup-center-x"))).toBeCloseTo(
        expectedCenter,
        5,
      );
      expect(
        Number.parseFloat(selectedLight.style.getPropertyValue("--lineup-center-x")),
      ).toBeCloseTo(expectedCenter, 5);
      unmount();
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

  it("keeps unselected bots at full opacity with no desaturation and no boxed selected frame", () => {
    const unselectedRules = ruleBodiesFor(".lineupChoice:not(.selected) .lineupChoiceArt");
    expect(unselectedRules.length).toBeGreaterThan(0);
    for (const body of unselectedRules) {
      expect(body).toMatch(/opacity:\s*1\s*;/);
      expect(body).toMatch(/filter:\s*none\s*;/);
      expect(body).not.toMatch(/opacity:\s*0?\.\d/);
      expect(body).not.toMatch(/saturate|brightness|contrast/);
    }
    expect(indexCss).not.toMatch(/saturate\(/);
    // The selected art is not wrapped in a boxed border/radius/shadow frame;
    // the spotlight elements carry the selection instead.
    const selectedArtRules = ruleBodiesFor(".lineupChoice.selected .lineupChoiceArt");
    expect(selectedArtRules.length).toBeGreaterThan(0);
    for (const body of selectedArtRules) {
      expect(body).toMatch(/opacity:\s*1\s*;/);
      expect(body).toMatch(/filter:\s*none\s*;/);
      expect(body).not.toMatch(/box-shadow|border-radius|border(?!-)/);
    }
    // Unselected art has no hover filter either.
    expect(indexCss).not.toMatch(/lineupChoice:hover:not\(\.selected\)\s*\{[^}]*filter/);
  });

  it("styles a hidden lamp, tapered beam and floor pool that appear only for the selected bot", () => {
    const baseBeam = ruleBodiesFor(".lineupChoiceBeam")[0] ?? "";
    expect(baseBeam).toMatch(/opacity:\s*0\s*;/);
    expect(indexCss).toMatch(
      /\.lineupChoiceLight\.selected \.lineupChoiceBeam\s*\{[^}]*opacity:\s*1\s*;/,
    );
    const baseLamp = ruleBodiesFor(".lineupChoiceLamp")[0] ?? "";
    expect(baseLamp).toMatch(/opacity:\s*0\s*;/);
    expect(indexCss).toMatch(/\.lineupChoice\.selected \.lineupChoiceLamp\s*\{[^}]*opacity:\s*1\s*;/);
    const basePool = ruleBodiesFor(".lineupChoicePool")[0] ?? "";
    expect(basePool).toMatch(/opacity:\s*0\s*;/);
    expect(basePool).toMatch(/border-radius:\s*50%\s*;/);
    expect(basePool).toMatch(/radial-gradient\(/);
    expect(indexCss).toMatch(/\.lineupChoiceLight\.selected \.lineupChoicePool\s*\{[^}]*opacity:/);
    // The beam and pool are clipped to the rounded stage card, while the lamp
    // cap and pill live outside that clipping layer.
    const lightsRule = ruleBodiesFor(".lineupStageLights")[0] ?? "";
    expect(lightsRule).toMatch(/position:\s*absolute\s*;/);
    expect(lightsRule).toMatch(/inset:\s*0\s*;/);
    expect(lightsRule).toMatch(/border-radius:\s*22px\s*;/);
    expect(lightsRule).toMatch(/overflow:\s*hidden\s*;/);
    // A delicate 1px accent rim replaces the dark wireframe outline.
    const edgeRule = ruleBodiesFor(".spotBeamEdge")[0] ?? "";
    expect(edgeRule).toMatch(/stroke-width:\s*1px\s*;/);
    expect(edgeRule).toMatch(/stroke-opacity:\s*0\.\d+\s*;/);
    expect(edgeRule).not.toMatch(/rgb\(|stroke-width:\s*[2-9]/);
    expect(indexCss).not.toMatch(/spotBeamEdgeShadow/);
    // Both light and dark schemes keep the beam edges and full-colour lineup.
    expect(indexCss).toMatch(/:where\(\[data-scheme="dark"\]\) \.lineupPicker/);
    expect(indexCss).not.toMatch(/lineupChoiceGlow/);
  });
});
