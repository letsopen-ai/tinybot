import type { CSSProperties } from "react";
import { useAppState } from "@/lib/AppContext";
import { usageMarksForMachine, type Bot, type Machine } from "@/lib/api";
import { avatarForTheme, getBotTheme } from "@/lib/theme";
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
