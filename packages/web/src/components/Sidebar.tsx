import { useAppState, useAppStore } from "@/lib/AppContext";
import { BotCard } from "./BotCard";
import { Icon, TinyBotMark } from "./Icon";

export function Identity() {
  return (
    <div className="identity">
      <TinyBotMark className="logo" size={51} />
      <div>
        <div className="word">
          tiny<b>Bot</b>
        </div>
        <small>Your agent. Your machine.</small>
      </div>
    </div>
  );
}

export function Sidebar() {
  const state = useAppState();
  const store = useAppStore();

  return (
    <aside className="sidebar" aria-label="Bots and sessions">
      <Identity />
      <h2 className="section">Bots and sessions</h2>
      <div id="deck" className="deck">
        {state.bots.map((bot) => (
          <BotCard key={bot.id} bot={bot} />
        ))}
      </div>
      <button
        type="button"
        className="newBot routinesEntry"
        aria-label="Routines"
        onClick={() => store.openRoot({ name: "routines" })}
      >
        <span className="tile">
          <Icon name="clock" size={20} />
        </span>
        <span className="grow">Routines</span>
        <Icon name="right" size={17} />
      </button>
      {state.mode === "live" ? (
        <button
          type="button"
          className="newBot"
          onClick={() => store.openScreen({ name: "createBot" })}
        >
          <span className="tile">
            <Icon name="plus" size={20} />
          </span>
          <span className="grow">New bot</span>
        </button>
      ) : null}
      <button
        type="button"
        className="allComputers"
        aria-label={`Computers, ${state.machines.length} paired`}
        onClick={() => store.openRoot({ name: "computers" })}
      >
        <span className="tile">
          <Icon name="screen" size={22} />
        </span>
        <span className="grow">Computers</span>
        <small>{state.machines.length} paired</small>
        <Icon name="right" size={17} />
      </button>
    </aside>
  );
}
