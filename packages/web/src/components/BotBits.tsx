import type { CSSProperties } from "react";
import { useAppState } from "@/lib/AppContext";
import { usageMarksForMachine, type Bot, type Machine } from "@/lib/api";
import { getBotTheme } from "@/lib/theme";
import { Icon } from "./Icon";

export function computerGlyph(machine: Machine): "laptop" | "screen" {
  return machine.os === "macOS" ? "laptop" : "screen";
}

export function Stamp({ bot, size = 29 }: { bot: Bot; size?: number }) {
  const style = { "--bot-accent": getBotTheme(bot.theme).hex } as CSSProperties;
  return (
    <span className="stamp" style={style}>
      <Icon name={bot.glyph} size={size} />
    </span>
  );
}

export function UsageMarks({ machineId }: { machineId: string }) {
  const state = useAppState();
  const marks = usageMarksForMachine(state.machines, state.bots, machineId);
  if (marks.length === 0) return null;
  return (
    <span className="usage" data-usage={machineId}>
      {marks.map((mark) => (
        <span key={mark.botId}>
          <Icon name={mark.botGlyph} size={16} />
          {mark.botName} is {mark.state}
        </span>
      ))}
    </span>
  );
}

export function botStatus(bot: Bot): string {
  if (!bot.run) return "";
  return bot.run.paused ? "Paused" : "Working";
}
