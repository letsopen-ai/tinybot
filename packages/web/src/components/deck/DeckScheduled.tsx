import { useState } from "react";
import { useAppState, useAppStore } from "@/lib/AppContext";
import type { Bot } from "@/lib/api";
import { type ScheduledRow, selectDeckRead, selectScheduled, serverNow } from "@/lib/deck";
import { momentLabel, repeatLabel } from "@/lib/when";
import { Icon } from "../Icon";
import { DeckBody, DeckSectionBox, useFocusNext, useMore, useNow, useOffline } from "./parts";

const ROWS = 6;

function whenText(row: ScheduledRow, now: number): string {
  if (row.missedReason !== null) {
    return row.at === null ? "Missed" : `Missed ${momentLabel(row.at, now)}`;
  }
  if (!row.on) return "Off";
  if (row.kind === "routine") return repeatLabel(row.routine);
  return row.at === null ? "Soon" : momentLabel(row.at, now);
}

function sentence(text: string): string {
  const trimmed = text.trim();
  const start = trimmed.charAt(0).toUpperCase() + trimmed.slice(1);
  return /[.!?]$/.test(start) ? start : `${start}.`;
}

export function DeckScheduled({ bot, announce }: { bot: Bot; announce: (text: string) => void }) {
  const state = useAppState();
  const store = useAppStore();
  const offline = useOffline();
  const now = serverNow(state, useNow(60_000));
  const [root, focusNext] = useFocusNext<HTMLElement>();
  /** Tasks cancelled here, with their place in the list. */
  const [cancelled, setCancelled] = useState<Array<{ row: ScheduledRow; index: number }>>([]);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [problem, setProblem] = useState<{ id: string; text: string } | null>(null);

  const scheduled = selectScheduled(state, bot.id);
  const here = new Set(scheduled.map((row) => row.id));
  const rows = scheduled.map((row) => ({ row, isGone: false }));
  for (const { row, index } of cancelled) {
    if (!here.has(row.id)) rows.splice(Math.min(index, rows.length), 0, { row, isGone: true });
  }
  const { shown, button } = useMore(rows, ROWS);

  async function run(id: string, action: () => Promise<string | null>, done: string): Promise<void> {
    setBusyId(id);
    setProblem(null);
    const error = await action();
    setBusyId(null);
    if (error) setProblem({ id, text: error });
    else announce(done);
    focusNext(id);
  }

  function cancel(row: ScheduledRow): void {
    const index = rows.findIndex((candidate) => candidate.row.id === row.id);
    void run(
      row.id,
      async () => {
        const error = await store.cancelTask(row.id);
        if (!error) {
          setCancelled((list) => [...list.filter((item) => item.row.id !== row.id), { row, index }]);
        }
        return error;
      },
      `Cancelled: ${row.title}`,
    );
  }

  function flip(row: ScheduledRow): void {
    void run(
      row.id,
      async () => {
        const ok = await (row.on ? store.pauseRoutine(row.id) : store.resumeRoutine(row.id));
        return ok ? null : "That didn’t work. Try again.";
      },
      `${row.title} is ${row.on ? "off" : "on"}`,
    );
  }

  return (
    <DeckSectionBox icon="routines" title="Scheduled" sectionRef={root}>
      <DeckBody
        read={selectDeckRead(state, bot.id, "scheduled")}
        botId={bot.id}
        isEmpty={rows.length === 0}
        empty={`Nothing scheduled. Ask ${bot.name} to do something later.`}
      >
        <div className="dkRows isPlain">
          {shown.map(({ row, isGone }) => (
            <div className={isGone ? "dkRow isGone" : "dkRow"} key={row.id} data-scheduled-id={row.id}>
              <span className="grow">
                <b>{isGone ? "Cancelled" : row.title}</b>
                <small>
                  {isGone ? (
                    <s>{row.title}</s>
                  ) : (
                    <>
                      {row.kind === "routine" ? <span className="dkTag">Routine</span> : null}
                      {whenText(row, now)}
                    </>
                  )}
                </small>
                {!isGone && row.missedReason !== null ? (
                  <small>{sentence(row.missedReason)}</small>
                ) : null}
                {problem?.id === row.id ? (
                  <small className="dkError" role="alert">
                    {problem.text}
                  </small>
                ) : null}
              </span>
              {isGone ? (
                <button
                  type="button"
                  className="pill"
                  data-focus={row.id}
                  aria-label={`Undo, keep ${row.title}`}
                  disabled={offline || busyId === row.id}
                  onClick={() =>
                    void run(row.id, () => store.restoreTask(row.id), `Back on: ${row.title}`)
                  }
                >
                  Undo
                </button>
              ) : row.kind === "task" ? (
                <button
                  type="button"
                  className="dkIcon"
                  data-focus={row.id}
                  aria-label={`${row.missedReason === null ? "Cancel" : "Remove"}: ${row.title}`}
                  title={row.missedReason === null ? "Cancel" : "Remove"}
                  disabled={offline || busyId === row.id}
                  onClick={() => cancel(row)}
                >
                  <Icon name="x" size={16} />
                </button>
              ) : (
                <button
                  type="button"
                  role="switch"
                  className="dkSwitch"
                  data-focus={row.id}
                  aria-checked={row.on}
                  aria-label={row.title}
                  disabled={offline || busyId === row.id}
                  onClick={() => flip(row)}
                >
                  <span className="switch" aria-hidden="true" />
                </button>
              )}
            </div>
          ))}
        </div>
        {button}
      </DeckBody>
    </DeckSectionBox>
  );
}
