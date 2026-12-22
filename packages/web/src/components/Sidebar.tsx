import { useAppState, useAppStore } from "@/lib/AppContext";
import { BotCard } from "./BotCard";
import { Identity } from "./Brand";
import { ChromeIcon } from "./Art";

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
      <div className="sideBottom">
        <button
          type="button"
          className="sideBottomLink"
          aria-label="Bots"
          onClick={() => store.openBots("overview")}
        >
          <ChromeIcon name="bots" size={30} />
          <span className="grow">Bots</span>
        </button>
        <button
          type="button"
          className="sideBottomLink"
          aria-label="App settings"
          onClick={() => store.openAppSettings("providers")}
        >
          <ChromeIcon name="settings" size={30} />
          <span className="grow">Settings</span>
        </button>
      </div>
    </aside>
  );
}
