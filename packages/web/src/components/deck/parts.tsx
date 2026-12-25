import {
  type ReactNode,
  type RefObject,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { useAppState, useAppStore } from "@/lib/AppContext";
import type { AppState } from "@/lib/api";
import type { DeckReadState } from "@/lib/deck";
import { cn } from "@/lib/utils";
import { ChromeIcon, type ChromeIconName } from "../Art";
import { Icon } from "../Icon";

/** True while nothing the owner does here can reach the server. */
export function isOffline(state: Pick<AppState, "mode" | "online" | "reconnecting">): boolean {
  return state.mode === "live" && (state.online === false || state.reconnecting === true);
}

export function useOffline(): boolean {
  return isOffline(useAppState());
}

/** Re-renders on an interval, for labels made from the clock. */
export function useNow(everyMs: number, on = true): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!on) return;
    setNow(Date.now());
    const timer = window.setInterval(() => setNow(Date.now()), everyMs);
    return () => window.clearInterval(timer);
  }, [everyMs, on]);
  return now;
}

/**
 * Moves focus to `[data-focus=key]` once it is on the page. For a control that
 * replaces the one just pressed, so the keyboard keeps its place.
 */
export function useFocusNext<T extends HTMLElement>(): [RefObject<T | null>, (key: string) => void] {
  const root = useRef<T>(null);
  const wanted = useRef<string | null>(null);
  const [, retry] = useState(0);
  useLayoutEffect(() => {
    if (wanted.current === null) return;
    for (const element of root.current?.querySelectorAll<HTMLElement>("[data-focus]") ?? []) {
      if (element.dataset.focus !== wanted.current) continue;
      wanted.current = null;
      element.focus({ preventScroll: true });
      element.scrollIntoView?.({ block: "nearest" });
      return;
    }
  });
  const focusNext = useCallback((key: string) => {
    wanted.current = key;
    retry((count) => count + 1);
  }, []);
  return [root, focusNext];
}

export function DeckSectionBox({
  icon,
  title,
  note,
  action,
  className,
  sectionRef,
  children,
}: {
  icon: ChromeIconName;
  title: string;
  note?: string;
  action?: ReactNode;
  className?: string;
  sectionRef?: RefObject<HTMLElement | null>;
  children: ReactNode;
}) {
  return (
    <section className={cn("dkSection", className)} aria-label={title} ref={sectionRef}>
      <div className="dkHead">
        <ChromeIcon name={icon} size={32} />
        <h2 tabIndex={-1} data-focus="heading">
          {title}
        </h2>
        {note ? <small>{note}</small> : null}
        {action}
      </div>
      {children}
    </section>
  );
}

/**
 * Loading, failed and empty for one section. Rows that are already here stay
 * when a later read fails, with a line that says they may be old.
 */
export function DeckBody({
  read,
  botId,
  isEmpty,
  empty,
  children,
}: {
  read: DeckReadState;
  botId: string;
  isEmpty: boolean;
  empty: string;
  children: ReactNode;
}) {
  const store = useAppStore();
  const offline = useOffline();
  const [retrying, setRetrying] = useState(false);

  if (!read.loaded && !read.failed) {
    return <p className="dkEmpty">{offline ? "You’re offline. This loads when you’re back." : "Loading…"}</p>;
  }
  const problem =
    read.failed && !offline ? (
      <p className="dkProblem">
        <span>{read.loaded ? "Couldn’t refresh this." : "Couldn’t load this."}</span>
        <button
          type="button"
          className="dkText"
          disabled={retrying}
          onClick={() => {
            setRetrying(true);
            void store.loadDeck(botId).finally(() => setRetrying(false));
          }}
        >
          {retrying ? "Trying…" : "Try again"}
        </button>
      </p>
    ) : null;
  if (!read.loaded) {
    return problem ?? <p className="dkEmpty">You’re offline. This loads when you’re back.</p>;
  }
  return (
    <>
      {isEmpty ? <p className="dkEmpty">{empty}</p> : children}
      {problem}
    </>
  );
}

/** Shows the first rows, then everything, and asks the server for more. */
export function useMore<T>(
  items: readonly T[],
  first: number,
  hasMore = false,
  loadMore?: () => Promise<void>,
): { shown: readonly T[]; button: ReactNode } {
  const [open, setOpen] = useState(false);
  const [loading, setLoading] = useState(false);
  const hidden = items.length - first;
  const shown = open ? items : items.slice(0, first);
  if (hidden <= 0 && !hasMore) return { shown, button: null };
  const canLoad = open && hasMore;

  function press(): void {
    if (open && !canLoad) {
      setOpen(false);
      return;
    }
    setOpen(true);
    // Nothing hidden here means the next rows have to come from the server.
    if ((canLoad || hidden <= 0) && loadMore) {
      setLoading(true);
      void loadMore().finally(() => setLoading(false));
    }
  }

  const less = open && !canLoad;
  return {
    shown,
    button: (
      <button type="button" className="dkMore" aria-expanded={open} disabled={loading} onClick={press}>
        <Icon name="down" size={16} className={less ? "dkFlip" : undefined} />
        {loading ? "Loading…" : less ? "Show fewer" : open || hasMore ? "More" : `${hidden} more`}
      </button>
    ),
  };
}
