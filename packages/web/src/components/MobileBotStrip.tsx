import { avatarForTheme } from "@/lib/theme";
import { cn } from "@/lib/utils";
import type { Bot } from "@/lib/api";

/** Tile colours for the expandable mobile bot strip. Solid blocks only. */
export const BOT_TILE: Record<Bot["theme"], string> = {
  "mint-deep": "#05CA47",
  apricot: "#F6A35D",
  citron: "#C0D956",
  honey: "#E8BE47",
  obsidian: "#E8BE47",
  blossom: "#FFD1E4",
};

export function botArt(bot: Bot): { src: string; cutout: boolean } {
  if (bot.theme === "blossom") return { src: "/assets/poses/blossom-solo.webp", cutout: true };
  if (bot.theme === "obsidian") return { src: "/assets/poses/obsidian-solo.webp", cutout: true };
  return { src: avatarForTheme(bot.theme), cutout: false };
}

export function MobileBotStrip({
  bots,
  activeBotId,
  onSelect,
}: {
  bots: readonly Bot[];
  activeBotId: string;
  onSelect: (botId: string) => void;
}) {
  return (
    <div className="mh-strip" role="group" aria-label="Switch bot">
      {bots.map((candidate) => {
        const art = botArt(candidate);
        const active = candidate.id === activeBotId;
        return (
          <button
            key={candidate.id}
            type="button"
            className={cn("mh-bot-wrap", active && "is-active")}
            aria-label={`Switch to ${candidate.name}`}
            aria-pressed={active}
            onClick={() => onSelect(candidate.id)}
          >
            <span className="mh-bot-tile" style={{ background: BOT_TILE[candidate.theme] }}>
              <img
                className={art.cutout ? "mh-bot-art mh-cutout" : "mh-bot-art"}
                src={art.src}
                alt=""
              />
            </span>
            <span className="mh-bot-name">{candidate.name}</span>
          </button>
        );
      })}
    </div>
  );
}
