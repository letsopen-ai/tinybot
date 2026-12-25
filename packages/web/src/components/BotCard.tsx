import type { CSSProperties } from "react";
import { Button } from "@/components/ui/button";
import { useAppState, useAppStore } from "@/lib/AppContext";
import { sortedSessionsForBot, type Bot, type Session } from "@/lib/api";
import { selectInboxCount } from "@/lib/deck";
import { sessionAwaitingApproval } from "@/lib/approvals";
import { getBotTheme, onAccentForTheme } from "@/lib/theme";
import { cn } from "@/lib/utils";
import { ChromeIcon } from "./Art";
import { Icon } from "./Icon";
import { Stamp } from "./BotBits";

const TOP_CHATS = 3;

function isWorking(session: Session): boolean {
  const run = session.run ?? null;
  return run !== null && !run.retrying && !run.paused && !run.waitingOn && run.status !== "stopping";
}

export function BotCard({ bot }: { bot: Bot }) {
  const store = useAppStore();
  const state = useAppState();
  const selected = state.activeBotId === bot.id;
  const onDeck = selected && state.deckOpen === true;
  const recent = sortedSessionsForBot(state.sessions, bot.id);
  // Working chats lead; otherwise the newest stay on top.
  const sessions = [...recent].sort((a, b) => Number(isWorking(b)) - Number(isWorking(a)));
  const routineSessions = new Set(
    (state.routines ?? [])
      .map((routine) => routine.sessionId)
      .filter((id): id is string => Boolean(id)),
  );
  const openSessionId =
    selected && !onDeck ? (state.openSessionByBot[bot.id] ?? recent[0]?.id) : undefined;
  // The open chat and chats that wait for the owner stay visible below the top three.
  const visibleSessions = bot.expanded
    ? sessions
    : sessions.filter(
        (session, index) =>
          index < TOP_CHATS || session.id === openSessionId || sessionAwaitingApproval(session),
      );
  const hiddenCount = sessions.length - visibleSessions.length;
  const showExpand = bot.expanded ? sessions.length > TOP_CHATS : hiddenCount > 0;
  const waiting = selectInboxCount(state, bot.id);
  const theme = getBotTheme(bot.theme);

  return (
    <section
      className={cn("botCard", selected && "selected")}
      aria-label={bot.name}
      data-bot-theme={theme.id}
      style={
        {
          "--bot-accent": theme.hex,
          "--on-accent": onAccentForTheme(theme.id),
        } as CSSProperties
      }
    >
      <button
        type="button"
        className="botInfo"
        aria-label={`${bot.name}’s Deck${waiting ? `, ${waiting} waiting for you` : ""}`}
        aria-current={onDeck ? "page" : undefined}
        onClick={() => store.openDeck(bot.id)}
      >
        <Stamp bot={bot} size={25} />
        <span className="grow">
          <b>{bot.name}</b>
          <small>{bot.role}</small>
        </span>
        {waiting ? <span className="botWaiting">{waiting}</span> : null}
        <span className="botDeck">
          <ChromeIcon name="deck" size={32} />
        </span>
      </button>

      <div data-sessions={bot.id}>
        {visibleSessions.map((session) => {
          const open = session.id === openSessionId;
          const awaiting = sessionAwaitingApproval(session);
          const sessionRun = session.run ?? null;
          const working = isWorking(session);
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
                awaiting ? ", approval needed" : working ? ", working" : ""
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
                {awaiting ? <small className="sessionWaiting">Approval needed</small> : null}
              </span>
              {working ? (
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
            </Button>
          );
        })}
        {showExpand || state.mode === "live" ? (
          <div className="sessionTools">
            {showExpand ? (
              <Button
                key="expand"
                className="expandSessions"
                aria-expanded={bot.expanded}
                aria-label={`${bot.expanded ? "Show fewer" : "Show all"} sessions for ${bot.name}`}
                onPress={() => store.toggleSessions(bot.id)}
              >
                <Icon name="down" size={16} />
                <span>{bot.expanded ? "Show fewer" : `${hiddenCount} more`}</span>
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
        ) : null}
      </div>
    </section>
  );
}
