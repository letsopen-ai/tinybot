import { useId, useRef, type CSSProperties, type KeyboardEvent } from "react";
import {
  BOT_THEMES,
  getBotTheme,
  onAccentForTheme,
  type BotThemeToken,
} from "@/lib/theme";
import { cn } from "@/lib/utils";

export const LINEUP_IMAGE = "/assets/lineup-6.webp";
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
 * Exact horizontal slices of lineup-6.webp in visual left-to-right order.
 * Every boundary falls in the neutral studio gap between two characters, so a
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
 * Full-cast group lineup spotlight picker. The approved six-bot lineup is
 * always shown together in full colour; the selected character stands under a
 * crisp overhead stage spotlight beam and tinted floor pool, lifted slightly
 * with its accent pill label.
 */
export function LineupBotPicker({
  value,
  onChange,
  ariaLabel = "Bot colour",
  className,
}: LineupBotPickerProps) {
  const radios = useRef(new Map<BotThemeToken["id"], HTMLButtonElement>());
  const beamIdPrefix = `lineup-beam-${useId().replace(/[^a-zA-Z0-9_-]/g, "")}`;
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
      <div className="lineupStageShell">
        <div
          className="lineupStage"
          role="radiogroup"
          aria-label={ariaLabel}
          onKeyDown={onKeyDown}
          style={{ "--lineup-accent": selectedTheme.hex } as CSSProperties}
        >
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
                style={buttonStyle}
                onClick={() => select(slice.id)}
              >
                <span className="lineupChoiceArt" aria-hidden="true">
                  <span className="lineupChoiceFigure">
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
                </span>
                <span className="lineupChoiceLamp" aria-hidden="true" />
                <span className="lineupChoicePill" aria-hidden="true">
                  {theme.label}
                </span>
              </button>
            );
          })}
          <div className="lineupStageLights" aria-hidden="true">
            {LINEUP_SLICES.map((slice) => {
              const theme = getBotTheme(slice.id);
              const selected = slice.id === value;
              const widthPx = slice.x1 - slice.x0;
              const beamGradientId = `${beamIdPrefix}-${slice.id}`;
              const lightStyle = {
                left: `${(slice.x0 / LINEUP_WIDTH) * 100}%`,
                width: `${(widthPx / LINEUP_WIDTH) * 100}%`,
                "--theme-accent": theme.hex,
                "--lineup-center-x": `${((slice.center - slice.x0) / widthPx) * 100}%`,
              } as CSSProperties;
              return (
                <span
                  key={slice.id}
                  className={cn("lineupChoiceLight", selected && "selected")}
                  style={lightStyle}
                >
                  <svg
                    className="lineupChoiceBeam"
                    viewBox="0 0 100 100"
                    preserveAspectRatio="none"
                    focusable="false"
                  >
                    <defs>
                      <linearGradient id={beamGradientId} x1="0" y1="0" x2="0" y2="1">
                        <stop offset="0%" className="spotStopHot" />
                        <stop offset="9%" className="spotStopLamp" />
                        <stop offset="34%" className="spotStopWarm" />
                        <stop offset="64%" className="spotStopBody" />
                        <stop offset="90%" className="spotStopFloor" />
                        <stop offset="100%" className="spotStopPool" />
                      </linearGradient>
                    </defs>
                    <polygon
                      className="spotBeamFill"
                      points="44,0 56,0 100,100 0,100"
                      fill={`url(#${beamGradientId})`}
                    />
                    <line className="spotBeamEdge" x1="44" y1="0" x2="0" y2="100" />
                    <line className="spotBeamEdge" x1="56" y1="0" x2="100" y2="100" />
                  </svg>
                  <span className="lineupChoicePool" />
                </span>
              );
            })}
          </div>
        </div>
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
