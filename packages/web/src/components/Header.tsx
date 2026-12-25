import { useAppState, useAppStore } from "@/lib/AppContext";
import { botHasNoComputer } from "@/lib/api";
import { getActiveRunComputer } from "@/lib/selectors";
import { getActiveBot, getActiveSession, getPinnedMachine } from "@/lib/store";
import { sessionsAwaitingApproval } from "@/lib/approvals";
import { ChromeIcon } from "./Art";
import { Icon } from "./Icon";
import { ActiveComputerBadge, Stamp } from "./BotBits";
import { MachinePicker } from "./MachinePicker";

export function Header() {
  const state = useAppState();
  const store = useAppStore();
  const bot = getActiveBot(state);
  const session = getActiveSession(state);
  // The bot can wait in a session other than the open one; the header names
  // the bot, so it carries the bot-wide waiting state on phone widths where
  // the sidebar is hidden.
  const waiting = sessionsAwaitingApproval(state.sessions, bot.id).size > 0;
  const pin = getPinnedMachine(state, bot);
  const noComputer = botHasNoComputer(bot);
  const activeComputer = getActiveRunComputer(state, session);
  const activeMatchesPin = Boolean(
    activeComputer && pin && !noComputer && activeComputer.id === pin.id,
  );

  return (
    <header>
      <button
        type="button"
        className="bot"
        aria-label={`Bots and sessions, ${bot.name}${
          waiting ? ", waiting for your approval" : ""
        }`}
        onClick={() => store.openRoot({ name: "bots" })}
      >
        <Stamp bot={bot} size={25} />
        <span className="botText">
          <b>
            {bot.name} <Icon name="down" size={17} />
          </b>
          <small>{waiting ? "Approval needed" : bot.role}</small>
        </span>
      </button>
      <div className="headerRight">
        {activeComputer && !activeMatchesPin ? (
          <ActiveComputerBadge computer={activeComputer} />
        ) : null}
        <button
          type="button"
          className="pill headerDeck"
          aria-label={`${bot.name}’s Deck`}
          onClick={() => store.openDeck(bot.id)}
        >
          <ChromeIcon name="deck" size={28} />
          <span>{bot.name}’s Deck</span>
        </button>
        <MachinePicker activeComputer={activeMatchesPin ? activeComputer : null} />
      </div>
    </header>
  );
}
