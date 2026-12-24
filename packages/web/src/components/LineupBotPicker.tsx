import { useRef, type CSSProperties, type KeyboardEvent } from "react";
import {
  BOT_THEMES,
  getBotTheme,
  onAccentForTheme,
  type BotThemeToken,
} from "@/lib/theme";
import { cn } from "@/lib/utils";

export const LINEUP_IMAGE = "/assets/lineup-6-cutout.webp";
export const LINEUP_WIDTH = 1672;
export const LINEUP_HEIGHT = 560;

export interface LineupSlice {
  readonly id: BotThemeToken["id"];
  readonly x0: number;
  readonly x1: number;
  /** Horizontal centre of the character's body inside the source artwork. */
  readonly center: number;
  readonly cue: string;
}

/**
 * Exact horizontal slices of lineup-6-cutout.webp in visual left-to-right order.
 * Every boundary falls in the transparent gap between two characters, so a
 * slice never clips a neighbour's ear, bow, arm, prop or boot.
 */
export const LINEUP_SLICES: readonly LineupSlice[] = [
  { id: "mint-deep", x0: 0, x1: 307, center: 175, cue: "Emerald goggles, up for anything" },
  { id: "obsidian", x0: 307, x1: 573, center: 442, cue: "Midnight plush, cool and deadpan" },
  { id: "citron", x0: 573, x1: 820, center: 695, cue: "Lime headphones, upbeat helper" },
  { id: "apricot", x0: 820, x1: 1076, center: 948, cue: "Tangerine planner, cosy and kind" },
  { id: "honey", x0: 1076, x1: 1328, center: 1201, cue: "Golden shades, easy-going" },
  { id: "blossom", x0: 1328, x1: 1672, center: 1465, cue: "Pink bows, sparkles and heart" },
] as const;

const LINEUP_ORDER = LINEUP_SLICES.map((slice) => slice.id);

// Keep the public theme list and the visual lineup order in lockstep.
if (BOT_THEMES.some((theme) => !LINEUP_ORDER.includes(theme.id))) {
  throw new Error("Every bot theme needs a lineup slice");
}

export interface LineupBotPickerProps {
  value: BotThemeToken["id"];
  onChange: (id: BotThemeToken["id"]) => void;
  ariaLabel?: string;
  className?: string;
}

/**
 * Full-cast lineup picker. All six bots share one stage in full colour, and a
 * soft white spotlight glides to the selected bot. The stage follows the app's
 * light or dark appearance.
 */
export function LineupBotPicker({
  value,
  onChange,
  ariaLabel = "Bot colour",
  className,
}: LineupBotPickerProps) {
  const radios = useRef(new Map<BotThemeToken["id"], HTMLButtonElement>());
  const selectedSlice = LINEUP_SLICES.find((slice) => slice.id === value) ?? LINEUP_SLICES[0]!;
  const selectedTheme = getBotTheme(selectedSlice.id);

  function select(id: BotThemeToken["id"], focus = false): void {
    if (id !== value) onChange(id);
    if (focus) radios.current.get(id)?.focus();
  }

  function onKeyDown(event: KeyboardEvent<HTMLDivElement>): void {
    const currentIndex = LINEUP_SLICES.findIndex((slice) => slice.id === value);
    if (currentIndex < 0) return;
    let nextIndex = currentIndex;
    switch (event.key) {
      case "ArrowRight":
      case "ArrowDown":
        nextIndex = (currentIndex + 1) % LINEUP_SLICES.length;
        break;
      case "ArrowLeft":
      case "ArrowUp":
        nextIndex = (currentIndex - 1 + LINEUP_SLICES.length) % LINEUP_SLICES.length;
        break;
      case "Home":
        nextIndex = 0;
        break;
      case "End":
        nextIndex = LINEUP_SLICES.length - 1;
        break;
      default:
        return;
    }
    event.preventDefault();
    select(LINEUP_SLICES[nextIndex]!.id, true);
  }

  return (
    <div className={cn("lineupPicker", className)}>
      <div
        className="lineupStage"
        role="radiogroup"
        aria-label={ariaLabel}
        onKeyDown={onKeyDown}
        style={
          { "--lineup-spot-x": `${(selectedSlice.center / LINEUP_WIDTH) * 100}%` } as CSSProperties
        }
      >
        <span className="lineupLight" aria-hidden="true">
          <span className="lineupBeam" />
          <span className="lineupBeamCore" />
          <span className="lineupPool" />
        </span>
        {LINEUP_SLICES.map((slice) => {
          const theme = getBotTheme(slice.id);
          const selected = slice.id === value;
          const widthPx = slice.x1 - slice.x0;
          const buttonStyle = {
            left: `${(slice.x0 / LINEUP_WIDTH) * 100}%`,
            width: `${(widthPx / LINEUP_WIDTH) * 100}%`,
            "--theme-accent": theme.hex,
            "--theme-on-accent": onAccentForTheme(theme.id),
            "--lineup-center-x": `${((slice.center - slice.x0) / widthPx) * 100}%`,
          } as CSSProperties;
          const imageStyle = {
            width: `${(LINEUP_WIDTH / widthPx) * 100}%`,
            left: `${-(slice.x0 / widthPx) * 100}%`,
          } as CSSProperties;
          return (
            <button
              key={slice.id}
              ref={(element) => {
                if (element) radios.current.set(slice.id, element);
                else radios.current.delete(slice.id);
              }}
              type="button"
              role="radio"
              aria-checked={selected}
              aria-label={theme.label}
              tabIndex={selected ? 0 : -1}
              className={cn("lineupChoice", selected && "selected")}
              data-bot={slice.id}
              style={buttonStyle}
              onClick={() => select(slice.id)}
            >
              <span className="lineupShadow" aria-hidden="true" />
              <span className="lineupFigure" aria-hidden="true">
                <img
                  src={LINEUP_IMAGE}
                  width={LINEUP_WIDTH}
                  height={LINEUP_HEIGHT}
                  alt=""
                  draggable={false}
                  decoding="async"
                  style={imageStyle}
                />
              </span>
              <span className="lineupChoicePill" aria-hidden="true">
                {theme.label}
              </span>
            </button>
          );
        })}
        <span className="lineupLight lineupLightFront" aria-hidden="true">
          <span className="lineupGlow" />
        </span>
      </div>

      <div className="lineupSummary">
        <span
          className="lineupSwatch"
          style={{ background: selectedTheme.hex }}
          aria-hidden="true"
        />
        <span className="lineupSummaryText">
          <b>{selectedTheme.label}</b>
          <small>{selectedSlice.cue}</small>
        </span>
        <div className="lineupDots" role="group" aria-label={`${ariaLabel} quick choices`}>
          {LINEUP_SLICES.map((slice) => {
            const theme = getBotTheme(slice.id);
            const selected = slice.id === value;
            return (
              <button
                key={slice.id}
                type="button"
                className={cn("lineupDot", selected && "selected")}
                style={
                  {
                    "--theme-accent": theme.hex,
                    "--theme-on-accent": onAccentForTheme(theme.id),
                  } as CSSProperties
                }
                aria-label={`Choose ${theme.label}`}
                aria-pressed={selected}
                onClick={() => select(slice.id)}
              >
                <span className="lineupDotSwatch" style={{ background: theme.hex }} aria-hidden="true" />
                <span className="lineupDotLabel" aria-hidden="true">
                  {theme.label}
                </span>
              </button>
            );
          })}
        </div>
      </div>
    </div>
  );
}
