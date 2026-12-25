import type { CSSProperties } from "react";
import { useAppState } from "@/lib/AppContext";
import {
  formatMachineLastSeen,
  machineConnectionStatus,
  machineStatusLabel,
  usageMarksForMachine,
  type Bot,
  type Machine,
} from "@/lib/api";
import { avatarForTheme, getBotTheme } from "@/lib/theme";
import { cn } from "@/lib/utils";
import { BotActor } from "./BotActor";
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

/**
 * Friendly empty-state block. No API request, timer or observer, so it can
 * never delay a live chat.
 */
export function MascotMoment({
  bot,
  family = false,
  title,
  body,
}: {
  bot?: Bot;
  family?: boolean;
  title: string;
  body: string;
}) {
  return (
    <div className="mascotMoment">
      {family ? (
        <img
          className="mascotMomentFamily"
          src="/assets/lineup-6.webp"
          width={1672}
          height={560}
          alt="Six tinybots plush characters in emerald green, obsidian black, citron lime, apricot orange, honey gold and blossom pink"
          loading="lazy"
          decoding="async"
        />
      ) : bot ? (
        <BotActor botId={getBotTheme(bot.theme).id} mode="idle" className="mascotMomentActor" />
      ) : null}
      <b>{title}</b>
      <small>{body}</small>
    </div>
  );
}

/** The animated character for a bot's state. Waiting and done rest in idle. */
export function StateMascot({
  bot,
  state,
  className,
}: {
  bot: Bot;
  state: MascotState;
  className?: string;
}) {
  return (
    <BotActor
      botId={getBotTheme(bot.theme).id}
      mode={state === "idle" || state === "waiting" || state === "done" ? "idle" : "working"}
      className={cn("stateMascotActor", className)}
    />
  );
}

export function UsageMarks({ machineId }: { machineId: string }) {
  const state = useAppState();
  const marks = usageMarksForMachine(state.machines, state.bots, machineId, state.sessions);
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
  return bot.run.retrying ? "Retrying…" : bot.run.paused ? "Paused" : "Working";
}

/** Compact header indicator for the paired computer currently used by a run. */
export function ActiveComputerBadge({
  computer,
  compact = false,
}: {
  computer: { id: string; name: string };
  compact?: boolean;
}) {
  return (
    <span
      className={cn("activeComputerBadge", compact && "compact")}
      role="status"
      aria-live="polite"
      aria-label={`Using ${computer.name}`}
      title={computer.name}
    >
      <span className="activeComputerDot" aria-hidden="true" />
      <span className="activeComputerName">{computer.name}</span>
    </span>
  );
}

/** Solid-colour text + dot status shared by every Computers surface. */
export function MachineStatus({
  machine,
  className,
  showLastSeen = true,
}: {
  machine: Machine;
  className?: string;
  showLastSeen?: boolean;
}) {
  const status = machineConnectionStatus(machine);
  const seen =
    showLastSeen && status === "disconnected" ? formatMachineLastSeen(machine) : null;
  return (
    <span
      className={cn("machineStatus", className)}
      data-status={status}
    >
      <span className="machineStatusPill">
        <span className="machineStatusDot" aria-hidden="true" />
        <span className="machineStatusLabel">{machineStatusLabel(machine)}</span>
      </span>
      {seen ? <span className="machineStatusSeen">{seen}</span> : null}
    </span>
  );
}
