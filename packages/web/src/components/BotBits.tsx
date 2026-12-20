import type { CSSProperties } from "react";
import { useAppState } from "@/lib/AppContext";
import { usageMarksForMachine, type Bot, type Machine } from "@/lib/api";
import { avatarForTheme, getBotTheme, usesEmeraldPoses } from "@/lib/theme";
import { cn } from "@/lib/utils";
import { Icon } from "./Icon";

export function computerGlyph(machine: Machine): "laptop" | "screen" {
  return machine.os === "macOS" ? "laptop" : "screen";
}

export function Stamp({ bot }: { bot: Bot; size?: number }) {
  const style = { "--bot-accent": getBotTheme(bot.theme).hex } as CSSProperties;
  return (
    <span className="stamp" style={style}>
      <img
        src={avatarForTheme(bot.theme)}
        alt=""
        aria-hidden="true"
        loading="lazy"
        decoding="async"
      />
    </span>
  );
}

export type MascotState = "idle" | "searching" | "working" | "waiting" | "done";

const MASCOT_LABEL: Record<MascotState, string> = {
  idle: "Ready",
  searching: "Search",
  working: "Active",
  waiting: "Wait",
  done: "Done",
};

/**
 * State art for a bot. Only Mint Deep uses the emerald hero pose set; every
 * other theme shows its own plush portrait so a green character can never
 * appear on the wrong bot.
 */
export function StateMascot({
  bot,
  state,
  width = 46,
  className,
}: {
  bot: Bot;
  state: MascotState;
  width?: number;
  className?: string;
}) {
  const theme = getBotTheme(bot.theme);
  const emerald = usesEmeraldPoses(theme.id);
  return (
    <span
      className={cn("stateMascot", emerald ? "stateMascotPose" : "stateMascotAvatar", className)}
      style={
        {
          "--bot-accent": theme.hex,
          width,
          height: Math.round(width * 1.25),
        } as CSSProperties
      }
    >
      <img
        src={emerald ? `/assets/poses/${state}-card.webp` : theme.avatar}
        alt=""
        aria-hidden="true"
        loading="lazy"
        decoding="async"
      />
      {emerald ? null : <small className="stateMascotBadge">{MASCOT_LABEL[state]}</small>}
    </span>
  );
}

export function UsageMarks({ machineId }: { machineId: string }) {
  const state = useAppState();
  const marks = usageMarksForMachine(state.machines, state.bots, machineId);
  if (marks.length === 0) return null;
  return (
    <span className="usage" data-usage={machineId}>
      {marks.map((mark) => {
        const bot = state.bots.find((candidate) => candidate.id === mark.botId);
        return (
          <span key={mark.botId}>
            {bot ? (
              <img
                className="usageAvatar"
                src={avatarForTheme(bot.theme)}
                width={16}
                height={16}
                alt=""
                aria-hidden="true"
                loading="lazy"
                decoding="async"
              />
            ) : (
              <Icon name={mark.botGlyph} size={16} />
            )}
            {mark.botName} is {mark.state}
          </span>
        );
      })}
    </span>
  );
}

export function botStatus(bot: Bot): string {
  if (!bot.run) return "";
  return bot.run.paused ? "Paused" : "Working";
}
