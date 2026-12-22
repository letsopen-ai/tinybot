import { useAppState, useAppStore } from "@/lib/AppContext";
import { getActiveBot } from "@/lib/store";
import { sessionsAwaitingApproval } from "@/lib/approvals";
import { Icon } from "./Icon";
import { Stamp } from "./BotBits";
import { MachinePicker } from "./MachinePicker";

export function Header() {
  const state = useAppState();
  const store = useAppStore();
  const bot = getActiveBot(state);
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
          <small>{waiting ? "Approval needed" : bot.role}</small>
        </span>
      </button>
      <MachinePicker />
    </header>
  );
}
