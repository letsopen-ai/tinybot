import { useEffect, useRef, useState, type CSSProperties } from "react";
import { useAppState, useAppStore } from "@/lib/AppContext";
import { getActiveBot, getActiveSession } from "@/lib/store";
import { sortedSessionsForBot, type Bot } from "@/lib/api";
import { avatarForTheme, getBotTheme, onAccentForTheme } from "@/lib/theme";
import { cn } from "@/lib/utils";
import { ChromeIcon } from "./Art";
import { Icon } from "./Icon";
import { Sheet } from "./ui/sheet";

/** Tile colours for the expandable mobile bot strip. Solid blocks only. */
const BOT_TILE: Record<Bot["theme"], string> = {
  "mint-deep": "#05CA47",
  apricot: "#F6A35D",
  citron: "#C0D956",
  honey: "#E8BE47",
  obsidian: "#E8BE47",
  blossom: "#FFD1E4",
};

function botArt(bot: Bot): { src: string; cutout: boolean } {
  if (bot.theme === "blossom") return { src: "/assets/poses/blossom-solo.webp", cutout: true };
  if (bot.theme === "obsidian") return { src: "/assets/poses/obsidian-solo.webp", cutout: true };
  return { src: avatarForTheme(bot.theme), cutout: false };
}

/**
 * Direction A v2 mobile chat header.
 *
 * Collapsed by default: a 56px slim row (48px while composing) with the bot
 * avatar, bot name + current chat title, chat dots, an expand affordance and a
 * visible Jump to button. Tapping it expands the full bot strip + chat chips.
 * Focusing the composer, sending, scrolling the thread down, or selecting a
 * bot/chat returns to the compact row.
 */
export function MobileChatHeader() {
  const state = useAppState();
  const store = useAppStore();
  const bot = getActiveBot(state);
  const session = getActiveSession(state);
  const sessions = sortedSessionsForBot(state.sessions, bot.id);
  const theme = getBotTheme(bot.theme);
  const [expanded, setExpanded] = useState(false);
  const [keyboardOpen, setKeyboardOpen] = useState(false);
  const [jumpOpen, setJumpOpen] = useState(false);
  const expandRef = useRef<HTMLDivElement | null>(null);

  const activeSessionId = session.id;
  const activeBotId = bot.id;

  // Any external change (sidebar, store, sheet selection) returns to chat.
  useEffect(() => {
    setExpanded(false);
  }, [activeSessionId, activeBotId]);

  // The composer owns the keyboard: focus collapses the header to 48px.
  useEffect(() => {
    function onFocusIn(event: FocusEvent): void {
      const target = event.target as HTMLElement | null;
      if (!target) return;
      if (target.id === "message" || target.closest?.("#composer")) {
        setKeyboardOpen(true);
        setExpanded(false);
      }
    }
    function onFocusOut(event: FocusEvent): void {
      const target = event.target as HTMLElement | null;
      if (!target) return;
      if (target.id === "message") setKeyboardOpen(false);
    }
    function onSend(): void {
      setExpanded(false);
    }
    document.addEventListener("focusin", onFocusIn);
    document.addEventListener("focusout", onFocusOut);
    window.addEventListener("tinybots:composer-send", onSend);
    return () => {
      document.removeEventListener("focusin", onFocusIn);
      document.removeEventListener("focusout", onFocusOut);
      window.removeEventListener("tinybots:composer-send", onSend);
    };
  }, []);

  // Scrolling down into the thread collapses the header; pulling down at the
  // top of the thread expands it. Both gestures are explicit and local.
  useEffect(() => {
    const found = document.getElementById("thread");
    if (!found) return;
    const thread: HTMLElement = found;
    let pullStart: { x: number; y: number; top: number } | null = null;

    function onScroll(): void {
      if (thread && thread.scrollTop > 28) setExpanded(false);
    }
    function onPointerDown(event: PointerEvent): void {
      const target = event.target as HTMLElement | null;
      if (target?.closest("button, a, input, textarea")) return;
      pullStart = { x: event.clientX, y: event.clientY, top: thread.scrollTop };
    }
    function onPointerUp(event: PointerEvent): void {
      if (!pullStart) return;
      const dx = event.clientX - pullStart.x;
      const dy = event.clientY - pullStart.y;
      const atTop = pullStart.top <= 2;
      pullStart = null;
      if (atTop && dy > 44 && dy > Math.abs(dx)) setExpanded(true);
    }
    function onPointerCancel(): void {
      pullStart = null;
    }

    thread.addEventListener("scroll", onScroll, { passive: true });
    thread.addEventListener("pointerdown", onPointerDown);
    thread.addEventListener("pointerup", onPointerUp);
    thread.addEventListener("pointercancel", onPointerCancel);
    return () => {
      thread.removeEventListener("scroll", onScroll);
      thread.removeEventListener("pointerdown", onPointerDown);
      thread.removeEventListener("pointerup", onPointerUp);
      thread.removeEventListener("pointercancel", onPointerCancel);
    };
  }, []);

  useEffect(() => {
    if (!expanded || !expandRef.current) return;
    const region = expandRef.current;
    if (typeof region.animate !== "function") return;
    const reduced =
      typeof window.matchMedia === "function" &&
      window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    if (reduced) return;
    const height = region.scrollHeight;
    region.animate(
      [
        { height: "0px", opacity: 0, transform: "translateY(-8px)", overflow: "hidden" },
        { height: `${height}px`, opacity: 1, transform: "translateY(0)", overflow: "hidden" },
      ],
      { duration: 230, easing: "cubic-bezier(.2,.85,.25,1)" },
    );
  }, [expanded]);

  function collapse(): void {
    setExpanded(false);
  }

  function selectChat(sessionId: string): void {
    store.selectSession(sessionId);
    collapse();
  }

  function selectBot(botId: string): void {
    store.selectBotTopSession(botId);
    collapse();
  }

  function newChat(): void {
    store.createSession(bot.id);
    collapse();
  }

  const style = {
    "--bot-accent": theme.hex,
    "--on-accent": onAccentForTheme(theme.id),
    "--mh-tile": BOT_TILE[bot.theme],
  } as CSSProperties;

  return (
    <>
      <div
        className={cn(
          "mobileChatHeader",
          expanded && "expanded",
          keyboardOpen && "isKeyboard",
        )}
        style={style}
      >
        <div className="mh-slim">
          <button
            type="button"
            className="mh-avatar"
            style={{ background: BOT_TILE[bot.theme] }}
            aria-label={`Open bot strip, current ${bot.name}`}
            onClick={() => setExpanded(true)}
          >
            <img src={avatarForTheme(bot.theme)} alt="" />
          </button>
          <button
            type="button"
            className="mh-main"
            aria-expanded={expanded}
            aria-controls="mobile-header-switcher"
            aria-label={`${expanded ? "Collapse" : "Expand"} chat header, ${bot.name}, ${session.title}`}
            onClick={() => setExpanded((value) => !value)}
          >
            <span className="mh-names">
              <span className="mh-bot">{bot.name}</span>
              <span className="mh-chat">
                {session.title}
                {sessions.length > 1 && sessions.length <= 4 ? (
                  <span className="mh-dots" aria-hidden="true">
                    {sessions.map((candidate) => (
                      <i
                        key={candidate.id}
                        className={cn("mh-dot", candidate.id === session.id && "is-active")}
                      />
                    ))}
                  </span>
                ) : null}
              </span>
            </span>
            <span className="mh-chev" aria-hidden="true">
              <Icon name="down" size={16} />
            </span>
          </button>
          <button
            type="button"
            className="mh-jump"
            aria-label="Jump to"
            onClick={() => {
              setExpanded(false);
              setJumpOpen(true);
            }}
          >
            <Icon name="more" size={16} />
            <span>Jump to</span>
          </button>
        </div>

        {expanded ? (
          <div id="mobile-header-switcher" className="mh-expand" ref={expandRef}>
            <div className="mh-strip" role="group" aria-label="Switch bot">
              {state.bots.map((candidate) => {
                const art = botArt(candidate);
                const active = candidate.id === bot.id;
                return (
                  <button
                    key={candidate.id}
                    type="button"
                    className={cn("mh-bot-wrap", active && "is-active")}
                    aria-label={`Switch to ${candidate.name}`}
                    aria-pressed={active}
                    onClick={() => selectBot(candidate.id)}
                  >
                    <span
                      className="mh-bot-tile"
                      style={{ background: BOT_TILE[candidate.theme] }}
                    >
                      <img
                        className={art.cutout ? "mh-bot-art mh-cutout" : "mh-bot-art"}
                        src={art.src}
                        alt=""
                      />
                    </span>
                    <span className="mh-bot-name">{candidate.name}</span>
                  </button>
                );
              })}
            </div>
            <div className="mh-sessions" role="group" aria-label={`Chats with ${bot.name}`}>
              {sessions.map((candidate) => {
                const active = candidate.id === session.id;
                return (
                  <button
                    key={candidate.id}
                    type="button"
                    className={cn("mh-session-chip", active && "is-active")}
                    aria-label={`Open ${candidate.title} with ${bot.name}`}
                    aria-current={active ? "true" : undefined}
                    onClick={() => selectChat(candidate.id)}
                  >
                    {candidate.title}
                    {active ? <Icon name="check" size={14} /> : null}
                  </button>
                );
              })}
              <button type="button" className="mh-session-chip mh-new-chat" onClick={newChat}>
                <Icon name="plus" size={14} />
                New chat
              </button>
            </div>
          </div>
        ) : null}
      </div>

      <Sheet
        isOpen={jumpOpen}
        onOpenChange={setJumpOpen}
        className="mobileJumpModal"
      >
        <div className="modalHead">
          <h2 id="modal-title">Jump to</h2>
          <button
            type="button"
            className="round"
            aria-label="Close"
            onClick={() => setJumpOpen(false)}
          >
            <Icon name="x" size={19} />
          </button>
        </div>
        <div className="content mh-sheet-content">
          <button
            type="button"
            className="mh-sheet-row"
            onClick={() => {
              setJumpOpen(false);
              store.openBots("overview");
            }}
          >
            <ChromeIcon name="bots" size={36} />
            <span className="grow">
              <b>Bots</b>
              <small>Shared memory &amp; settings</small>
            </span>
            <Icon name="right" size={17} />
          </button>
          <button
            type="button"
            className="mh-sheet-row"
            onClick={() => {
              setJumpOpen(false);
              store.openAppSettings("providers");
            }}
          >
            <ChromeIcon name="settings" size={36} />
            <span className="grow">
              <b>Settings</b>
              <small>Providers &amp; devices</small>
            </span>
            <Icon name="right" size={17} />
          </button>
        </div>
      </Sheet>
    </>
  );
}
