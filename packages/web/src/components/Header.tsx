import { useAppState, useAppStore } from "@/lib/AppContext";
import { getActiveBot, getPinnedMachine } from "@/lib/store";
import { sessionsAwaitingApproval } from "@/lib/approvals";
import { Icon } from "./Icon";
import { Stamp } from "./BotBits";

export function Header() {
  const state = useAppState();
  const store = useAppStore();
  const bot = getActiveBot(state);
  const pin = getPinnedMachine(state, bot);
  // The bot can wait in a session other than the open one; the header names
  // the bot, so it carries the bot-wide waiting state on phone widths where
  // the sidebar is hidden.
  const waiting = sessionsAwaitingApproval(state.sessions, bot.id).size > 0;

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
          <small>{waiting ? "Waiting for your approval" : bot.role}</small>
        </span>
      </button>
      <button
        type="button"
        className={`pill computers${pin ? " on" : ""}`}
        aria-label={`Computers for ${bot.name}, ${
          pin ? `pinned for ${bot.name}, ${pin.name}` : `${bot.name} chooses per task`
        }`}
        onClick={() => store.openBotComputers(bot.id)}
      >
        <Icon name={pin ? "pin" : "screen"} size={17} />
        <span>
          {pin ? (
            <>
              <small>Pinned for {bot.name}</small>
              {pin.name}
            </>
          ) : (
            `${bot.name} chooses`
          )}
        </span>
        <Icon name="down" size={15} />
      </button>
      <button
        type="button"
        className="pill gear routinesHeader"
        aria-label={`Routines for ${bot.name}`}
        onClick={() => store.openRoot({ name: "routines", botId: bot.id })}
      >
        <Icon name="clock" size={19} />
        <span>Routines</span>
      </button>
      <button
        type="button"
        className="pill gear"
        aria-label="Settings"
        onClick={() => store.openRoot({ name: "settings" })}
      >
        <Icon name="settings" size={19} />
        <span>Settings</span>
      </button>
    </header>
  );
}
