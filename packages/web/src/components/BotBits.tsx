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
import { avatarForTheme, getBotTheme, usesBlossomSolo, usesEmeraldPoses } from "@/lib/theme";
import { cn } from "@/lib/utils";
import { BotActor } from "./BotActor";
import { Icon } from "./Icon";
import type { PoseName } from "./Art";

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
 * Large, badge-free plush portrait for hero moments such as the empty-chat
 * welcome. Mint Deep keeps its emerald pose set; every other theme shows its
 * own portrait so a green character never appears on the wrong bot.
 */
export function HeroPortrait({
  bot,
  width = 128,
  pose = "idle",
  className,
}: {
  bot: Bot;
  width?: number;
  pose?: PoseName;
  className?: string;
}) {
  const theme = getBotTheme(bot.theme);
  const emerald = usesEmeraldPoses(theme.id);
  const blossom = usesBlossomSolo(theme.id);
  return (
    <span
      className={cn(
        "heroPortrait",
        emerald && "heroPortraitPose",
        blossom && "heroPortraitSolo",
        className,
      )}
      style={
        {
          "--bot-accent": theme.hex,
          width,
          height: emerald
            ? Math.round(width * 1.25)
            : blossom
              ? Math.round((width * 1448) / 1086)
              : width,
        } as CSSProperties
      }
    >
      <img
        src={
          emerald
            ? `/assets/poses/${pose}-card.webp`
            : blossom
              ? "/assets/poses/blossom-solo.webp"
              : theme.avatar
        }
        alt=""
        aria-hidden="true"
        decoding="async"
      />
    </span>
  );
}

/**
 * Friendly empty-state block. It is static DOM: no API request, timer or
 * observer, so it can never delay a live chat.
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
        <HeroPortrait bot={bot} width={96} />
      ) : null}
      <b>{title}</b>
      <small>{body}</small>
    </div>
  );
}

/**
 * State art for a bot. Only Mint Deep uses the emerald hero pose set; every
 * other theme shows its own plush portrait so a green character can never
 * appear on the wrong bot.
 */
export function StateMascot({
  bot,
  state,
  width,
  className,
  variant = "default",
}: {
  bot: Bot;
  state: MascotState;
  width?: number;
  className?: string;
  variant?: "default" | "actor";
}) {
  const theme = getBotTheme(bot.theme);
  const emerald = usesEmeraldPoses(theme.id);
  if (variant === "actor") {
    return (
      <BotActor
        botId={theme.id}
        mode={state === "waiting" || state === "idle" ? "idle" : "working"}
        size={width}
        className={cn("stateMascotActor", className)}
      />
    );
  }
  const resolvedWidth = width ?? 72;
  if (state === "working") {
    return (
      <BotActor
        botId={theme.id}
        mode="working"
        size={resolvedWidth + 24}
        className={cn("stateMascotActor", className)}
      />
    );
  }
  return (
    <span
      className={cn("stateMascot", emerald ? "stateMascotPose" : "stateMascotAvatar", className)}
      style={
        {
          "--bot-accent": theme.hex,
          width: resolvedWidth,
          // Emerald poses keep the tall card ratio. Every other theme uses a
          // square portrait with its state pill below it, so ears, goggles and
          // headphones are never cropped and the face stays uncovered.
          height: emerald ? Math.round(resolvedWidth * 1.25) : resolvedWidth + 22,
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
