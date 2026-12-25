import { type ApiWorkItem, workElapsedMs } from "@tinybots/protocol";
import { useAppState, useAppStore } from "@/lib/AppContext";
import type { Bot } from "@/lib/api";
import { selectDeckRead, selectWork, serverNow, workActionText } from "@/lib/deck";
import { finishedLabel } from "@/lib/when";
import { cn } from "@/lib/utils";
import { formatElapsed } from "../ActivityPanel";
import { Icon } from "../Icon";
import { DeckBody, DeckSectionBox, useFocusNext, useMore, useNow, useOffline } from "./parts";

const FINISHED_ROWS = 3;

/** Clock and step. No live region: a ticking clock must stay quiet. */
function RunLine({ item, retrying }: { item: ApiWorkItem; retrying: boolean }) {
  const state = useAppState();
  const now = useNow(1000, item.clockStartedAt !== null);
  const elapsed = workElapsedMs(item, serverNow(state, now));
  const clock = elapsed === null ? null : formatElapsed(elapsed);
  const step = item.state === "stopping" ? "Stopping…" : retrying ? "Retrying…" : workActionText(item);
  if (item.state === "paused") return <small>{clock ? `Paused at ${clock}` : "Paused"}</small>;
  return (
    <small>
      {clock ? <span className="dkNum">{clock}</span> : null}
      {clock && step ? " · " : null}
      {step ?? (clock ? null : "Working")}
    </small>
  );
}

function finishedText(item: ApiWorkItem): string {
  if (item.result) return item.result;
  if (item.state === "stopped") return "Stopped";
  return item.state === "failed" ? "Did not finish" : "Done";
}

export function DeckWork({ bot, announce }: { bot: Bot; announce: (text: string) => void }) {
  const state = useAppState();
  const store = useAppStore();
  const offline = useOffline();
  const now = useNow(60_000);
  const work = selectWork(state, bot.id);
  const [root, focusNext] = useFocusNext<HTMLElement>();
  const { shown, button } = useMore(work.finished, FINISHED_ROWS, work.hasMore, () =>
    store.loadMoreDeck(bot.id, "work"),
  );
  const isRunning = (item: ApiWorkItem): boolean => item.state === "running";
  const running = work.active.filter(isRunning).length;
  // What moves comes before what waits or is paused.
  const active = [...work.active].sort((a, b) => Number(isRunning(b)) - Number(isRunning(a)));

  function runRow(item: ApiWorkItem) {
    const run = state.sessions.find((session) => session.id === item.sessionId)?.run;
    // The controls act on the chat's run, so they need it to be this one.
    const controls = run?.id === item.runId && item.state !== "stopping";
    const paused = item.state === "paused";
    return (
      <div className={cn("dkRow", paused && "isPaused")} key={item.runId} data-run-id={item.runId}>
        <span
          className={cn("workingDot", item.state !== "running" && "isStill")}
          aria-hidden="true"
        />
        <button
          type="button"
          className="grow dkOpen"
          onClick={() => store.selectSession(item.sessionId)}
        >
          <b>{item.sessionTitle}</b>
          <RunLine item={item} retrying={run?.retrying === true} />
        </button>
        {controls ? (
          <>
            <button
              type="button"
              className="dkIcon"
              aria-label={`${paused ? "Resume" : "Pause"} ${item.sessionTitle}`}
              disabled={offline}
              onClick={() => {
                if (paused) store.resumeRun(item.sessionId);
                else store.pauseRun(item.sessionId);
                announce(`${paused ? "Resumed" : "Paused"} ${item.sessionTitle}`);
              }}
            >
              <Icon name={paused ? "play" : "pause"} size={17} />
            </button>
            <button
              type="button"
              className="dkIcon"
              aria-label={`Stop ${item.sessionTitle}`}
              disabled={offline}
              onClick={() => {
                store.stopRun(item.sessionId);
                announce(`Stopping ${item.sessionTitle}`);
                focusNext("heading");
              }}
            >
              <Icon name="stop" size={16} />
            </button>
          </>
        ) : null}
      </div>
    );
  }

  return (
    <DeckSectionBox
      icon="work"
      title="Work"
      note={running > 1 ? `${running} at once` : undefined}
      sectionRef={root}
    >
      <DeckBody
        read={selectDeckRead(state, bot.id, "work")}
        botId={bot.id}
        isEmpty={work.active.length + work.finished.length === 0}
        empty={`Nothing yet. Ask ${bot.name} for something below.`}
      >
        {work.active.length > 0 ? <div className="dkRows">{active.map(runRow)}</div> : null}
        {shown.length > 0 ? (
          <div className="dkRows isPlain">
            {shown.map((item) => (
              <button
                type="button"
                className="dkRow"
                key={item.runId}
                onClick={() => store.selectSession(item.sessionId)}
              >
                <span className={cn("dkTick", item.state !== "done" && "isOff")}>
                  <Icon
                    name={item.state === "done" ? "check" : item.state === "failed" ? "x" : "stop"}
                    size={item.state === "stopped" ? 13 : 18}
                  />
                </span>
                <span className="grow">
                  <b>{item.sessionTitle}</b>
                  <small className="dkClamp">{finishedText(item)}</small>
                </span>
                {item.finishedAt ? (
                  <small className="dkWhen">{finishedLabel(item.finishedAt, serverNow(state, now))}</small>
                ) : null}
              </button>
            ))}
          </div>
        ) : null}
        {button}
      </DeckBody>
    </DeckSectionBox>
  );
}
