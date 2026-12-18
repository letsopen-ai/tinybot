import { useAppState, useAppStore } from "@/lib/AppContext";
import { getActiveBot, getActiveSession } from "@/lib/store";
import { Icon } from "./Icon";

export function Composer() {
  const state = useAppState();
  const store = useAppStore();
  const bot = getActiveBot(state);
  const session = getActiveSession(state);
  const running = bot.run !== null || session.sending === true;
  const placeholder = running
    ? "Task in progress…"
    : bot.delegateToCodex
      ? "Delegate to Codex…"
      : `Message ${bot.name}…`;

  return (
    <form
      id="composer"
      onSubmit={(event) => {
        event.preventDefault();
        store.sendMessage(session.draft, session.id);
      }}
    >
      <input
        id="message"
        maxLength={1500}
        aria-label="Message"
        autoComplete="off"
        required
        value={session.draft}
        disabled={running}
        placeholder={placeholder}
        onChange={(event) => store.setDraft(session.id, event.target.value)}
      />
      <button
        type="submit"
        className="round send"
        aria-label="Send message"
        disabled={running}
      >
        <Icon name="up" size={23} />
      </button>
    </form>
  );
}
