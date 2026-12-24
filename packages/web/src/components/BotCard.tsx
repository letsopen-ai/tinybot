import type { CSSProperties } from "react";
import { Button } from "@/components/ui/button";
import { useAppState, useAppStore } from "@/lib/AppContext";
import {
  botHasNoComputer,
  computersForBot,
  sortedSessionsForBot,
  type Bot,
} from "@/lib/api";
import { usageStateForBot } from "@/lib/store";
import {
  sessionAwaitingApproval,
  sessionsAwaitingApproval,
} from "@/lib/approvals";
import { getBotTheme, onAccentForTheme } from "@/lib/theme";
import { cn } from "@/lib/utils";
import { Icon } from "./Icon";
import { computerGlyph, Stamp } from "./BotBits";

export const COMPUTER_ICON_LIMIT = 4;

export function BotCard({ bot }: { bot: Bot }) {
  const store = useAppStore();
  const state = useAppState();
  const selected = state.activeBotId === bot.id;
  const sessions = sortedSessionsForBot(state.sessions, bot.id);
  const routineSessions = new Set(
    (state.routines ?? [])
      .map((routine) => routine.sessionId)
      .filter((id): id is string => Boolean(id)),
  );
  const preferredSessionId = state.openSessionByBot[bot.id];
  const activeSessionId = selected ? (preferredSessionId ?? sessions[0]?.id) : undefined;
  const waitingSessionIds = sessionsAwaitingApproval(state.sessions, bot.id);
  const waitingCount = waitingSessionIds.size;
  const botWaiting = waitingCount > 0;
  const runningSessions = sessions.filter((session) => session.run);
  const runCount = runningSessions.length;
  const anyRun = runningSessions[0]?.run ?? null;
  const allPaused = runCount > 0 && runningSessions.every((session) => session.run?.paused);
  const anyRetrying = runningSessions.some((session) => session.run?.retrying);
  // A waiting session stays visible even while another session is open, so the
  // owner can open the approval in one step.
  const visibleSessions = bot.expanded
    ? sessions
    : sessions.filter((session, index) => index === 0 || waitingSessionIds.has(session.id));
  const moreCount = Math.max(0, sessions.length - 1);
  const hiddenCount = sessions.length - visibleSessions.length;
  const showExpand = bot.expanded ? moreCount > 0 : hiddenCount > 0;
  const noComputer = botHasNoComputer(bot);
  const computers = computersForBot(state.machines, state.bots, bot.id);
  const shown = computers.slice(0, COMPUTER_ICON_LIMIT);
  const extra = computers.length - shown.length;
  const theme = getBotTheme(bot.theme);
  const accent = theme.hex;

  return (
    <section
      className={cn("botCard", selected && "selected")}
      aria-label={bot.name}
      style={
        {
          "--bot-accent": accent,
          "--on-accent": onAccentForTheme(theme.id),
        } as CSSProperties
      }
    >
      <div className="botInfo">
        <Stamp bot={bot} size={25} />
        <div className="grow">
          <b>{bot.name}</b>
          <small>{bot.role}</small>
        </div>
        {botWaiting ? (
          <small className="botRunStatus waiting" data-status={bot.id} aria-live="polite">
            {waitingCount === 1 ? "Approval needed" : `${waitingCount} approvals`}
          </small>
        ) : anyRun ? (
          anyRetrying || allPaused ? (
            <small className="botRunStatus" data-status={bot.id}>
              {anyRetrying
                ? "Retrying…"
                : runCount > 1
                  ? `${runCount} paused`
                  : "Paused"}
            </small>
          ) : (
            <span
              className="botRunStatus working"
              data-status={bot.id}
              role="status"
              aria-label={runCount > 1 ? `${runCount} working` : "Working"}
              title={runCount > 1 ? `${runCount} working` : "Working"}
            >
              <span className="workingDot" aria-hidden="true" />
              {runCount > 1 ? <span className="workingCount">{runCount}</span> : null}
              <span className="srOnly">{runCount > 1 ? `${runCount} working` : "Working"}</span>
            </span>
          )
        ) : null}
      </div>

      <div data-sessions={bot.id}>
        {visibleSessions.map((session) => {
          const open = selected && session.id === activeSessionId;
          const waiting = sessionAwaitingApproval(session);
          const sessionRun = session.run ?? null;
          const isWorking =
            sessionRun !== null &&
            !sessionRun.retrying &&
            !sessionRun.paused &&
            sessionRun.status !== "stopping";
          const runLabel = sessionRun
            ? sessionRun.retrying
              ? "Retrying…"
              : sessionRun.paused
                ? "Paused"
                : sessionRun.status === "stopping"
                  ? "Stopping…"
                  : ""
            : "";
          return (
            <Button
              key={session.id}
              className="session"
              aria-label={`Open ${session.title} with ${bot.name}${
                waiting ? ", approval needed" : isWorking ? ", working" : ""
              }`}
              aria-current={open ? "true" : undefined}
              onPress={() => store.selectSession(session.id)}
            >
              <Icon name="chat" size={18} />
              <span className="grow sessionText">
                <span className="sessionTitle">{session.title}</span>
                {runLabel ? (
                  <small className="sessionRunStatus">{runLabel}</small>
                ) : null}
                {waiting ? <small className="sessionWaiting">Approval needed</small> : null}
              </span>
              {isWorking ? (
                <span className="sessionWorkingDot" title="Working">
                  <span className="workingDot" aria-hidden="true" />
                  <span className="srOnly">Working</span>
                </span>
              ) : null}
              {routineSessions.has(session.id) ? (
                <span className="routineMark" role="img" aria-label="Routine chat">
                  <Icon name="clock" size={14} />
                </span>
              ) : null}
              {open ? <Icon name="check" size={17} /> : null}
            </Button>
          );
        })}
        {showExpand ? (
          <Button
            key="expand"
            className="expandSessions"
            aria-expanded={bot.expanded}
            aria-label={`${bot.expanded ? "Show fewer" : "Show all"} sessions for ${bot.name}`}
            onPress={() => store.toggleSessions(bot.id)}
          >
            <Icon name="down" size={17} />
            <span>
              {bot.expanded
                ? "Show fewer"
                : `${hiddenCount} more session${hiddenCount === 1 ? "" : "s"}`}
            </span>
          </Button>
        ) : null}
        {state.mode === "live" ? (
          <Button
            className="expandSessions newSession"
            aria-label={`New chat with ${bot.name}`}
            onPress={() => store.createSession(bot.id)}
          >
            <Icon name="plus" size={16} />
            <span>New chat</span>
          </Button>
        ) : null}
      </div>

      {noComputer ? (
        <small className="noComputers">No computer</small>
      ) : computers.length === 0 ? (
        <small className="noComputers">
          {state.machines.length === 0 ? "No computers yet" : "No computer access"}
        </small>
      ) : (
        <div
          className="computerIcons"
          role="group"
          aria-label={`Computers for ${bot.name}`}
          style={{ "--use-accent": accent } as CSSProperties}
        >
          {shown.map((machine) => {
            const usage = usageStateForBot(bot, machine.id, state.sessions);
            const usageLabel = usage === "paused" ? "Paused" : usage === "working" ? "Working" : "";
            return (
              <Button
                key={machine.id}
                className="computerIcon"
                data-use={usageLabel}
                aria-label={`${machine.name} for ${bot.name}${usageLabel ? ` · In use · ${usageLabel}` : ""}`}
                onPress={() => store.openMachineFromBot(bot.id, machine.id)}
              >
                <Icon name={computerGlyph(machine)} size={20} />
              </Button>
            );
          })}
          {extra > 0 ? (
            <Button
              className="computerIcon moreComputers"
              aria-label={`Show all computers for ${bot.name} (+${extra} more)`}
              onPress={() => store.openBotComputers(bot.id)}
            >
              +{extra}
            </Button>
          ) : null}
        </div>
      )}
    </section>
  );
}
