import { useRef } from "react";
import { useAppState, useAppStore } from "@/lib/AppContext";
import { useResolvedScheme } from "@/lib/appearance";
import { selectInboxCount } from "@/lib/deck";
import { getActiveBot } from "@/lib/store";
import { ChromeIcon, type ChromeIconName } from "./Art";
import { cn } from "@/lib/utils";
import { Icon } from "./Icon";
import { Sheet } from "./ui/sheet";

const DRAG_CLOSE_PX = 60;

/**
 * Mobile "Jump to" bottom sheet: the low-frequency destinations that used to
 * live in the bottom tabs. Large 60px rows; closes via the close button, the
 * overlay, Escape or by dragging the handle/title down.
 */
export function JumpToSheet({
  isOpen,
  onOpenChange,
}: {
  isOpen: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const state = useAppState();
  const store = useAppStore();
  const bot = getActiveBot(state);
  const scheme = useResolvedScheme();
  const waiting = selectInboxCount(state, bot.id);
  const dragStart = useRef<number | null>(null);

  function go(action: () => void): void {
    onOpenChange(false);
    action();
  }

  const rows: ReadonlyArray<{
    key: string;
    icon: ChromeIconName;
    title: string;
    hint?: string;
    action: () => void;
  }> = [
    {
      key: "deck",
      icon: "deck",
      title: `${bot.name}’s Deck`,
      hint: waiting ? `${waiting} waiting for you` : "All caught up",
      action: () => store.openDeck(bot.id),
    },
    {
      key: "bots",
      icon: "bots",
      title: "Bots",
      hint: "Shared memory & settings",
      action: () => store.openBots("overview"),
    },
    {
      key: "settings",
      icon: "settings",
      title: "Settings",
      hint: "Providers & devices",
      action: () => store.openRoot({ name: "appSettings", page: "providers", hub: true }),
    },
    {
      key: "routines",
      icon: "routines",
      title: "Routines",
      hint: `${bot.name}’s routines`,
      action: () => {
        store.openRoot({ name: "bots", view: "overview" });
        store.openScreen({ name: "bots", view: "bot", botId: bot.id, page: "routines" });
      },
    },
    {
      key: "computers",
      icon: "computers",
      title: "Computers",
      action: () => {
        store.openRoot({ name: "appSettings", page: "providers", hub: true });
        store.openScreen({ name: "appSettings", page: "computers" });
      },
    },
  ];

  return (
    <Sheet isOpen={isOpen} onOpenChange={onOpenChange} className="mobileJumpModal">
      <div
        className="mh-sheet-top"
        onPointerDown={(event) => {
          dragStart.current = event.clientY;
        }}
        onPointerUp={(event) => {
          const start = dragStart.current;
          dragStart.current = null;
          if (start !== null && event.clientY - start >= DRAG_CLOSE_PX) onOpenChange(false);
        }}
        onPointerCancel={() => {
          dragStart.current = null;
        }}
      >
        <span className="mh-sheet-grab" aria-hidden="true" />
        <div className="modalHead">
          <h2 id="modal-title">Jump to</h2>
          <button
            type="button"
            className="round"
            aria-label="Close"
            onClick={() => onOpenChange(false)}
          >
            <Icon name="x" size={19} />
          </button>
        </div>
      </div>
      <div className="content mh-sheet-content">
        {rows.map((row) => (
          <button
            key={row.key}
            type="button"
            className={cn("mh-sheet-row", row.key === "deck" && "is-hot")}
            onClick={() => go(row.action)}
          >
            {/* The Deck row is filled with ink, so its icon takes the other tone. */}
            <ChromeIcon
              name={row.icon}
              size={40}
              tone={row.key === "deck" ? (scheme === "dark" ? "light" : "dark") : undefined}
            />
            <span className="grow">
              <b>{row.title}</b>
              {row.hint ? <small>{row.hint}</small> : null}
            </span>
            <Icon name="right" size={17} />
          </button>
        ))}
      </div>
    </Sheet>
  );
}
