import { useEffect, useRef, useState, type CSSProperties } from "react";
import { useAppState, useAppStore } from "@/lib/AppContext";
import { getActiveBot, getActiveSession } from "@/lib/store";
import { sortedSessionsForBot } from "@/lib/api";
import { avatarForTheme, getBotTheme, onAccentForTheme } from "@/lib/theme";
import { cn } from "@/lib/utils";
import { attachDrag } from "@/lib/gestures";
import { ChromeIcon } from "./Art";
import { Icon } from "./Icon";
import { Sheet } from "./ui/sheet";
import { BOT_TILE, MobileBotStrip } from "./MobileBotStrip";
import { MobileChatChips } from "./MobileChatChips";

const PULL_PX = 44;
const SWIPE_HEADER_PX = 36;
const SWIPE_THREAD_PX = 44;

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
  // Chip order follows recency; dots and swipe cycling need a stable order so
  // repeated swipes walk every chat instead of bouncing between two.
  const stableSessions = state.sessions.filter((candidate) => candidate.botId === bot.id);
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
      if (!target?.closest?.("#composer")) return;
      // Moving between the textarea and Send keeps the keyboard layout; only
      // focus leaving the composer entirely (or going nowhere) clears it.
      const next = event.relatedTarget as HTMLElement | null;
      if (next?.closest?.("#composer")) return;
      setKeyboardOpen(false);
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
    let pullTop = 0;
    let pulled = false;
    let swipeOk = true;

    function onScroll(): void {
      if (thread.scrollTop > 28) setExpanded(false);
    }
    function maybePull(dx: number, dy: number): void {
      if (pulled || pullTop > 2) return;
      if (dy > PULL_PX && dy > Math.abs(dx)) {
        pulled = true;
        setExpanded(true);
      }
    }
    thread.addEventListener("scroll", onScroll, { passive: true });
    const detach = attachDrag(thread, {
      accept: (target) => {
        const el = target as HTMLElement | null;
        if (el?.closest?.("button, a, input, textarea")) return false;
        // Code blocks and tables scroll sideways; leave their gestures alone.
        swipeOk = !el?.closest?.("pre, table, code");
        return true;
      },
      onStart: () => {
        pullTop = thread.scrollTop;
        pulled = false;
      },
      // Pull-down is evaluated while moving: on touch the browser may take over
      // the pan and cancel the gesture before it ever ends.
      onMove: maybePull,
      onEnd: (dx, dy) => {
        maybePull(dx, dy);
        if (pulled || !swipeOk) return;
        if (Math.abs(dx) >= SWIPE_THREAD_PX && Math.abs(dx) > Math.abs(dy) * 1.5) {
          cycleRef.current(dx < 0 ? 1 : -1);
        }
      },
    });
    return () => {
      thread.removeEventListener("scroll", onScroll);
      detach();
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
        {
          height: "0px",
          opacity: 0,
          transform: "translateY(-8px)",
          overflow: "hidden",
        },
        {
          height: `${height}px`,
          opacity: 1,
          transform: "translateY(0)",
          overflow: "hidden",
        },
      ],
      { duration: 230, easing: "cubic-bezier(.2,.85,.25,1)" },
    );
  }, [expanded]);

  function collapse(): void {
    setExpanded(false);
  }

  // Latest session list/active id for gesture handlers registered once.
  const cycleRef = useRef<(direction: 1 | -1) => void>(() => undefined);
  cycleRef.current = (direction) => {
    if (stableSessions.length < 2) return;
    const index = stableSessions.findIndex((candidate) => candidate.id === session.id);
    const next =
      stableSessions[(index + direction + stableSessions.length) % stableSessions.length];
    if (next) store.selectSession(next.id);
  };

  // Horizontal swipe on the slim header cycles chats without expanding.
  const mainRef = useRef<HTMLButtonElement | null>(null);
  const suppressClickUntil = useRef(0);
  useEffect(() => {
    const el = mainRef.current;
    if (!el) return;
    return attachDrag(el, {
      onEnd: (dx, dy) => {
        if (Math.abs(dx) >= SWIPE_HEADER_PX && Math.abs(dx) > Math.abs(dy) * 1.5) {
          suppressClickUntil.current = Date.now() + 350;
          cycleRef.current(dx < 0 ? 1 : -1);
        }
      },
    });
  }, []);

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
        className={cn("mobileChatHeader", expanded && "expanded", keyboardOpen && "isKeyboard")}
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
            ref={mainRef}
            onClick={() => {
              if (Date.now() < suppressClickUntil.current) return;
              setExpanded((value) => !value);
            }}
          >
            <span className="mh-names">
              <span className="mh-bot">{bot.name}</span>
              <span className="mh-chat">
                {session.title}
                {stableSessions.length > 1 && stableSessions.length <= 4 ? (
                  <span className="mh-dots" aria-hidden="true">
                    {stableSessions.map((candidate) => (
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
            <MobileBotStrip bots={state.bots} activeBotId={bot.id} onSelect={selectBot} />
            <MobileChatChips
              botName={bot.name}
              sessions={sessions}
              activeSessionId={session.id}
              onSelect={selectChat}
              onNew={newChat}
            />
          </div>
        ) : null}
      </div>

      <Sheet isOpen={jumpOpen} onOpenChange={setJumpOpen} className="mobileJumpModal">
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
