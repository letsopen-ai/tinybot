/**
 * Raster brand art: liquid-chrome category icons (40–56px and up) and the
 * five shaggy-plush action poses. Tiny utility glyphs stay in Icon.tsx.
 *
 * The chrome set is alpha-transparent WebP in two tones. Set 1–3 cover the app
 * sections; Set 4 adds theme, model, chat and plus for settings rows, chat
 * cards and add buttons. Only use these icons from 24px up, where the liquid
 * chrome detail reads; every smaller inline glyph (chevrons, close, check,
 * send, pause/stop/play, more) stays a crisp monochrome SVG.
 */
import { useResolvedScheme } from "@/lib/appearance";
import { cn } from "@/lib/utils";

export type ChromeIconName =
  | "screen"
  | "files"
  | "commands"
  | "ai-agents"
  | "computers"
  | "routines"
  | "memory"
  | "permissions"
  | "notes"
  | "connectors"
  | "settings"
  | "usage"
  | "theme"
  | "model"
  | "chat"
  | "plus"
  | "bots";

export function ChromeIcon({
  name,
  size = 44,
  className,
  tone,
}: {
  name: ChromeIconName;
  size?: number;
  className?: string;
  /** Pin a tone; omitted, the icon follows the appearance setting. */
  tone?: "light" | "dark";
}) {
  const scheme = useResolvedScheme();
  const selectedTone = tone ?? scheme;
  const image = (
    <img
      className={cn("chromeIcon", className)}
      src={`/assets/icons/chrome-${selectedTone}/${name}.webp`}
      width={size}
      height={size}
      alt=""
      aria-hidden="true"
      loading="lazy"
      decoding="async"
    />
  );
  if (tone) return image;
  return (
    <picture>
      <source srcSet={`/assets/icons/chrome-${selectedTone}/${name}.webp`} />
      {image}
    </picture>
  );
}

export type PoseName = "idle" | "searching" | "working" | "waiting" | "done";

const POSE_WIDTH = 246;
const POSE_HEIGHT = 502;

/** The full 246×502 panel keeps its charcoal card, so only width is needed. */
export function Pose({
  name,
  width = 56,
  className,
}: {
  name: PoseName;
  width?: number;
  className?: string;
}) {
  return (
    <img
      className={cn("pose", className)}
      src={`/assets/poses/${name}.webp`}
      width={width}
      height={Math.round((width * POSE_HEIGHT) / POSE_WIDTH)}
      alt=""
      aria-hidden="true"
      loading="lazy"
      decoding="async"
    />
  );
}

/** The Deck liquid-chrome icon; follows the appearance setting unless a tone is pinned. */
export function DeckIcon({
  size = 34,
  className,
  tone,
}: {
  size?: number;
  className?: string;
  tone?: "light" | "dark";
}) {
  const scheme = useResolvedScheme();
  const selectedTone = tone ?? scheme;
  const src = `/assets/icons/deck${selectedTone === "dark" ? "-dark" : ""}.webp`;
  const image = (
    <img
      className={cn("chromeIcon", className)}
      src={src}
      width={size}
      height={size}
      alt=""
      aria-hidden="true"
      decoding="async"
    />
  );
  if (tone) return image;
  return (
    <picture>
      <source srcSet={src} />
      {image}
    </picture>
  );
}
