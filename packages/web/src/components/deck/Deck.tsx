import { type CSSProperties, useCallback, useEffect, useRef, useState } from "react";
import { useAppState, useAppStore } from "@/lib/AppContext";
import { type AppState, type Bot, sortedSessionsForBot } from "@/lib/api";
import { useResolvedScheme } from "@/lib/appearance";
import { selectInboxCount, selectWork, workActionText } from "@/lib/deck";
import { deckAccent, getBotTheme } from "@/lib/theme";
import { MOBILE_QUERY, useMediaQuery } from "@/lib/useMediaQuery";
import { ChromeIcon } from "../Art";
import { BotActor } from "../BotActor";
import { ComposerBox } from "../Composer";
import { Icon } from "../Icon";
import { DeckComputers } from "./DeckComputers";
import { DeckInbox } from "./DeckInbox";
import { DeckLearned } from "./DeckLearned";
import { DeckScheduled } from "./DeckScheduled";
import { DeckWork } from "./DeckWork";
import { DeckSectionBox, isOffline, useMore, useOffline } from "./parts";

const CHAT_ROWS = 8;

/** What the bot is doing, in one line. `working` also picks the animation. */
export function deckStatus(state: AppState, bot: Bot): { text: string; working: boolean } {
  const { active, finished, loaded } = selectWork(state, bot.id);
  const running = active.filter((item) => item.state === "running" || item.state === "stopping");
  const count = selectInboxCount(state, bot.id);
  const text = isOffline(state)
    ? state.online === false
      ? "You’re offline"
      : "Reconnecting…"
    : running.length > 1
      ? `Working in ${running.length} chats`
      : running.length === 1
        ? `Working on ${running[0]!.sessionTitle}`
        : count > 0
          ? count === 1
            ? "One thing needs you"
            : `${count} things need you`
          : active.length > 0
            ? active[0]!.state === "paused"
              ? "Paused"
              : (workActionText(active[0]!) ?? "Waiting")
            : loaded && finished.length === 0
              ? "Ready when you are"
              : loaded
                ? "All caught up"
                : "Ready";
  return { text, working: running.length > 0 && !isOffline(state) };
}

function DeckChats({ bot }: { bot: Bot }) {
  const state = useAppState();
  const store = useAppStore();
  const sessions = sortedSessionsForBot(state.sessions, bot.id);
  const { shown, button } = useMore(sessions, CHAT_ROWS);
  return (
    <DeckSectionBox icon="chat" title="Chats">
      <div className="dkRows isPlain">
        {shown.map((session) => (
          <button
            type="button"
            className="dkRow"
            key={session.id}
            onClick={() => store.selectSession(session.id)}
          >
            <Icon name="chat" />
            <b className="grow">{session.title}</b>
            <Icon name="right" size={17} />
          </button>
        ))}
      </div>
      {button}
    </DeckSectionBox>
  );
}

function DeckComposer({ bot }: { bot: Bot }) {
  const state = useAppState();
  const store = useAppStore();
  const offline = useOffline();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function start(text: string): Promise<void> {
    if (busy) return;
    setBusy(true);
    setError(null);
    const problem = await store.startChat(bot.id, text);
    // On success the chat has taken over and this is gone.
    setBusy(false);
    setError(problem);
  }

  return (
    <footer className="dkFooter">
      {error ? (
        <p className="dkError" role="alert">
          {error}
        </p>
      ) : null}
      <ComposerBox
        botName={bot.name}
        label={`Message ${bot.name} in a new chat`}
        placeholder={`Ask ${bot.name} something new…`}
        value={state.deckDrafts?.[bot.id] ?? ""}
        disabled={busy || offline}
        onChange={(text) => store.setDeckDraft(bot.id, text)}
        onSubmit={(text) => void start(text)}
      />
    </footer>
  );
}

/** One bot's home: what it needs, does, uses, learned and has planned. */
export function Deck({ bot }: { bot: Bot }) {
  const state = useAppState();
  const store = useAppStore();
  const scheme = useResolvedScheme();
  const isMobile = useMediaQuery(MOBILE_QUERY);
  const titleRef = useRef<HTMLHeadingElement>(null);
  const [said, setSaid] = useState("");
  const theme = getBotTheme(bot.theme);
  const accent = deckAccent(theme.id, scheme);
  const status = deckStatus(state, bot);
  const offline = isOffline(state);

  // Coming back online reads everything again; events cover the rest.
  useEffect(() => {
    if (!offline) void store.loadDeck(bot.id);
  }, [store, bot.id, offline]);

  // The button that opened the Deck may be gone, so the keyboard starts here.
  useEffect(() => {
    const frame = requestAnimationFrame(() => {
      const active = document.activeElement;
      if (!active || active === document.body) titleRef.current?.focus({ preventScroll: true });
    });
    return () => cancelAnimationFrame(frame);
  }, []);

  const announce = useCallback((text: string) => setSaid(text), []);
  const settingsLabel = `${bot.name}’s settings`;
  function openSettings(): void {
    if (isMobile) {
      store.openRoot({ name: "appSettings", page: "providers", hub: true, scope: "bot" });
    } else {
      store.openBots("bot", bot.id, "identity");
    }
  }

  const style = { "--accent": accent.fill, "--on-accent": accent.on } as CSSProperties;

  return (
    <section className="dk" style={style} data-bot-theme={theme.id} aria-label={`${bot.name}’s Deck`}>
      {isMobile ? (
        <div className="dkBar">
          <button
            type="button"
            className="round"
            aria-label="Back to chat"
            onClick={() => store.closeDeck()}
          >
            <Icon name="back" size={19} />
          </button>
          <ChromeIcon name="deck" size={34} />
          <b className="grow">Deck</b>
          <button type="button" className="round" aria-label={settingsLabel} onClick={openSettings}>
            <ChromeIcon name="settings" size={28} />
          </button>
        </div>
      ) : null}
      <div className="dkScroll">
        <div className="dkStage">
          {isMobile ? null : (
            <button type="button" className="dkGear" onClick={openSettings}>
              <ChromeIcon name="settings" size={26} />
              {settingsLabel}
            </button>
          )}
          <div className="dkStageText">
            <h1 ref={titleRef} tabIndex={-1} data-long={bot.name.length > 6 ? "true" : undefined}>
              {bot.name}
            </h1>
            <p>{bot.role}</p>
          </div>
          <div className="dkFloor">
            {status.working ? <i className="workingDot" aria-hidden="true" /> : null}
            <span>{status.text}</span>
          </div>
          <div className="dkActor">
            <BotActor botId={theme.id} mode={status.working ? "working" : "idle"} />
          </div>
        </div>
        <div className="dkGrid">
          <DeckInbox bot={bot} announce={announce} />
          <DeckWork bot={bot} announce={announce} />
          <DeckComputers bot={bot} />
          <DeckLearned bot={bot} announce={announce} />
          <DeckScheduled bot={bot} announce={announce} />
          {isMobile ? <DeckChats bot={bot} /> : null}
        </div>
      </div>
      <DeckComposer bot={bot} />
      {/* Only says what the owner just did here; timers and progress stay quiet. */}
      <p className="srOnly" role="status">
        {said}
      </p>
    </section>
  );
}
