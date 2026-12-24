import { type CSSProperties } from "react";
import { useAppState, useAppStore } from "@/lib/AppContext";
import { waitingApproval } from "@/lib/approvals";
import { botHasNoComputer, sortedSessionsForBot } from "@/lib/api";
import { getActiveBot, getBotComputers, getPinnedMachine } from "@/lib/store";
import { getBotTheme, onAccentForTheme } from "@/lib/theme";
import { cn } from "@/lib/utils";
import { botStatus, MachineStatus } from "./BotBits";
import { ChromeIcon, DeckIcon } from "./Art";
import { BotActor, hasBotActor } from "./BotActor";
import { Icon } from "./Icon";
import { BOT_TILE, botArt } from "./MobileBotStrip";

/**
 * Mobile Deck: the active bot's home. Hero, inbox (chats waiting on an
 * approval), computer choice ("Let {bot} choose" or a pin) and chats.
 */
export function DeckScreen() {
  const state = useAppState();
  const store = useAppStore();
  const bot = getActiveBot(state);
  const theme = getBotTheme(bot.theme);
  const sessions = sortedSessionsForBot(state.sessions, bot.id);
  const waiting = sessions.filter((session) => waitingApproval(session.approvals));
  const pin = getPinnedMachine(state, bot);
  const noComputer = botHasNoComputer(bot);
  const computers = getBotComputers(state, bot.id);
  const art = botArt(bot);
  const status = botStatus(bot) || "Ready";
  const activeId = state.openSessionByBot[bot.id];

  function openChat(sessionId: string): void {
    store.selectSession(sessionId);
    store.closeModal();
  }

  function chooseMachine(machineId: string | null): void {
    if (machineId === null) {
      store.chooseComputer(bot.id, { kind: "auto" });
    } else if (noComputer || pin?.id !== machineId) {
      store.chooseComputer(bot.id, { kind: "machine", machineId });
    }
  }

  const style = {
    "--bot-accent": theme.hex,
    "--on-accent": onAccentForTheme(theme.id),
    "--deck-tile": BOT_TILE[bot.theme],
  } as CSSProperties;

  return (
    <div className="deck-screen" style={style}>
      <section className="deckHero" aria-label={`${bot.name}’s Deck`}>
        <div className="deckKicker">
          <DeckIcon size={26} />
          <span>{bot.name}’s Deck</span>
        </div>
        <div className="deckHeroBody">
          {hasBotActor(bot.theme, 132) ? (
            <span className="deckArt deckArtActor">
              <BotActor
                botId={bot.theme}
                mode={bot.run && !bot.run.paused ? "working" : "idle"}
                size={132}
              />
            </span>
          ) : (
            <span className="deckArt">
              <img className={art.cutout ? "deckCutout" : undefined} src={art.src} alt="" />
            </span>
          )}
          <span className="deckName">
            <b>{bot.name}</b>
            <small>{bot.role}</small>
          </span>
        </div>
        <div className="deckChips">
          <span>{status}</span>
          <span>{sessions.length === 1 ? "1 chat" : `${sessions.length} chats`}</span>
          <span>{noComputer ? "No computer" : pin ? "Pinned" : "Auto"}</span>
        </div>
      </section>

      <section className="deckCard" aria-label="Inbox">
        <div className="deckCardHead">
          <h3>Inbox</h3>
          <small>{waiting.length ? `${waiting.length} waiting` : "Nothing waiting"}</small>
        </div>
        {waiting.map((session) => {
          const approval = waitingApproval(session.approvals);
          return (
            <div className="deckInboxItem" key={session.id}>
              <small>Approval</small>
              <b>{approval?.argsSummary || session.title}</b>
              <button type="button" className="deckBtn" onClick={() => openChat(session.id)}>
                View
              </button>
            </div>
          );
        })}
      </section>

      <section className="deckCard" aria-label="Computers">
        <div className="deckCardHead">
          <h3>Computers</h3>
        </div>
        <div className="deckOptions" role="radiogroup" aria-label="Computer">
          <button
            type="button"
            role="radio"
            aria-checked={!noComputer && !pin}
            className={cn("deckOption", !noComputer && !pin && "is-on")}
            onClick={() => chooseMachine(null)}
          >
            <span className="deckRadio" aria-hidden="true" />
            <span className="grow">Let {bot.name} choose</span>
          </button>
          <button
            type="button"
            role="radio"
            aria-checked={noComputer}
            className={cn("deckOption", noComputer && "is-on")}
            onClick={() => store.chooseComputer(bot.id, { kind: "none" })}
          >
            <span className="deckRadio" aria-hidden="true" />
            <span className="grow">No computer</span>
          </button>
          {computers.map((machine) => {
            const selected = pin?.id === machine.id;
            return (
              <button
                key={machine.id}
                type="button"
                role="radio"
                aria-checked={selected}
                className={cn("deckOption", selected && "is-on")}
                onClick={() => chooseMachine(machine.id)}
              >
                <span className="deckRadio" aria-hidden="true" />
                <span className="grow">{machine.name}</span>
                <MachineStatus machine={machine} className="deckMachineStatus" />
              </button>
            );
          })}
        </div>
      </section>

      <section className="deckCard" aria-label="Chats">
        <div className="deckCardHead">
          <h3>Chats</h3>
        </div>
        {sessions.map((session) => (
          <button
            key={session.id}
            type="button"
            className="deckChat"
            aria-current={session.id === activeId ? "true" : undefined}
            onClick={() => openChat(session.id)}
          >
            <ChromeIcon name="chat" size={34} />
            <span className="grow">
              <b>{session.title}</b>
            </span>
            <Icon name={session.id === activeId ? "check" : "right"} size={17} />
          </button>
        ))}
      </section>
    </div>
  );
}
