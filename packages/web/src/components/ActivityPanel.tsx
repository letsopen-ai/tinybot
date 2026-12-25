import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { useAppState, useAppStore } from "@/lib/AppContext";
import type { Bot, Session, TaskRun } from "@/lib/api";
import { waitingApprovalForRun } from "@/lib/approvals";
import { Icon } from "./Icon";
import { StateMascot, UsageMarks } from "./BotBits";

function modeSubtitle(run: TaskRun, machineNames: string): string {
  if (run.mode === "flight") {
    return "SFO → HND · Tomorrow, 6:20 PM";
  }
  if (run.mode === "cli") return `Codex · ${machineNames}`;
  if (run.mode === "folder") return `Files · ${machineNames}`;
  return `Desktop app · ${machineNames}`;
}

export function formatElapsed(startedAt: number, now: number): string {
  const totalSeconds = Math.max(0, Math.floor((now - startedAt) / 1000));
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;
  const ss = String(seconds).padStart(2, "0");
  if (hours > 0) {
    return `${hours}:${String(minutes).padStart(2, "0")}:${ss}`;
  }
  return `${minutes}:${ss}`;
}

export function ActivityPanel({
  run,
  bot,
  activeSession,
}: {
  run: TaskRun;
  bot: Bot;
  activeSession: Session;
}) {
  const state = useAppState();
  const store = useAppStore();
  const paused = run.paused;
  const source = state.sessions.find((session) => session.id === run.sessionId);
  // The run belongs to the session that started it. Deriving the waiting state
  // from that session's real pending approvals keeps it correct after a reload
  // and while another chat is open.
  const runSession = source ?? activeSession;
  const approval = waitingApprovalForRun(runSession.approvals, run.id);
  const awaiting = run.status !== "stopping" && approval !== null;
  const retrying = run.retrying === true && !paused && !awaiting;
  const stopping = run.status === "stopping";
  const mascotState =
    awaiting || paused ? "waiting" : run.mode === "cli" || run.mode === "folder" ? "searching" : "working";
  const shouldTick = Boolean(run.live) && !paused && !stopping;

  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    setNow(Date.now());
    if (!shouldTick) return;
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [shouldTick, run.id, run.startedAt]);

  if (run.live) {
    const statusLabel = stopping
      ? "Stopping…"
      : awaiting
        ? "Waiting for you"
        : retrying
          ? "Retrying…"
          : run.status === "paused" || paused
            ? "Paused"
            : "Working";
    const otherSession = runSession.id !== activeSession.id;
    const showSource =
      run.sessionId !== activeSession.id ||
      (run.sourceSessionTitle !== undefined && run.sourceSessionTitle !== activeSession.title);
    const sourceTitle = run.sourceSessionTitle ?? source?.title ?? "another chat";
    const elapsed = formatElapsed(run.startedAt, now);
    const spec = runSession.id === activeSession.id ? activeSession.streamSpec : undefined;
    const detail = spec
      ? spec.done
        ? "card ready"
        : "drawing card"
      : retrying
        ? "trying again"
        : paused || run.status === "paused"
          ? run.currentTool ?? "between steps"
          : stopping
            ? "finishing up"
            : (run.currentTool ?? undefined);

    return (
      <section
        className={`activity activityLive${paused ? " paused" : ""}${awaiting ? " awaiting" : ""}${retrying ? " retrying" : ""}${stopping ? " stopping" : ""}`}
        aria-label="Task progress"
        data-waiting-approval={awaiting ? "true" : undefined}
        data-actor-paused={paused || stopping ? "true" : undefined}
      >
        <div className={`activityBar${awaiting && otherSession ? " hasApprovalAction" : ""}`}>
          <div className="activityMascot" aria-hidden="true">
            <StateMascot
              bot={bot}
              state={mascotState}
              variant="actor"
              className="activityMascotActor"
            />
          </div>
          <div className="activityBody">
            {showSource ? <b className="activitySource">Task from {sourceTitle}</b> : null}
            <div className="activityStatusLine">
              <i className="activityDot" aria-hidden="true" />
              <h2 aria-live="polite">{statusLabel}</h2>
            </div>
            <div className="activityMeta">
              {awaiting && approval ? (
                <>
                  {otherSession ? (
                    <>
                      <span>{sourceTitle}</span>
                      <span className="activitySep"> · </span>
                    </>
                  ) : null}
                  <span className="activityDetail">
                    {approval.connectorName} · {approval.toolName}
                  </span>
                </>
              ) : (
                <>
                  <span>{bot.name}</span>
                  <span className="activitySep"> · </span>
                  <span className="activityElapsed">{elapsed}</span>
                  {detail ? (
                    <>
                      <span className="activitySep"> · </span>
                      <span className="activityDetail">{detail}</span>
                    </>
                  ) : null}
                </>
              )}
            </div>
          </div>
          <div className="activityActions actions">
            {awaiting && otherSession ? (
              <Button
                className="pill activityApprovalPill"
                onPress={() => store.selectSession(runSession.id)}
              >
                <Icon name="lock" size={15} />
                Open approval
              </Button>
            ) : !stopping ? (
              <button
                type="button"
                className="pill activityIconPill"
                aria-label={paused ? "Resume" : "Pause"}
                title={paused ? "Resume" : "Pause"}
                onClick={() =>
                  paused ? store.resumeRun(run.sessionId) : store.pauseRun(run.sessionId)
                }
              >
                <Icon name={paused ? "play" : "pause"} size={16} />
              </button>
            ) : null}
            <Button className="pill activityStopPill" onPress={() => store.stopRun(run.sessionId)}>
              <Icon name="stop" size={13} />
              Stop
            </Button>
          </div>
        </div>
      </section>
    );
  }

  const showSource = run.sessionId !== activeSession.id && source;
  const machineNames = run.machines
    .map((id) => state.machines.find((machine) => machine.id === id)?.name ?? id)
    .join(", ");
  const currentStep = run.steps[run.step - 1] ?? "";

  return (
    <section
      className={`activity activitySteps${paused ? " paused" : ""}`}
      aria-label="Task progress"
      data-actor-paused={paused ? "true" : undefined}
    >
      <div className="activityBar">
        <div className="activityMascot" aria-hidden="true">
          <StateMascot
            bot={bot}
            state={mascotState}
            variant="actor"
            className="activityMascotActor"
          />
        </div>
        <div className="activityBody">
          {showSource && source ? <b className="activitySource">Task from {source.title}</b> : null}
          <div className="activityStepMachines">
            {run.machines.map((machineId) => {
              const machine = state.machines.find((candidate) => candidate.id === machineId);
              return (
                <div key={machineId} className="activityMachineLine">
                  <div className="live">
                    <i className="activityDot" aria-hidden="true" />
                    <span>
                      {machine?.name ?? machineId} <span>·</span> {run.toolLabel}
                    </span>
                  </div>
                  <UsageMarks machineId={machineId} />
                </div>
              );
            })}
          </div>
          <div className="activityHeading">
            <h2>{paused ? "Paused" : run.title}</h2>
            <strong className="activityStepCount">
              {run.step}/{run.totalSteps}
            </strong>
          </div>
          <div className="bars">
            {[1, 2, 3].map((stepNumber) => (
              <i key={stepNumber} className={stepNumber <= run.step ? "filled" : ""} />
            ))}
          </div>
          <div className="activityMeta">
            <span className="activityDetail">{currentStep}</span>
            <span className="activitySep"> · </span>
            <span>{modeSubtitle(run, machineNames)}</span>
          </div>
        </div>
        <div className="activityActions actions">
          <button
            type="button"
            className="pill activityIconPill"
            aria-label={paused ? "Resume" : "Pause"}
            title={paused ? "Resume" : "Pause"}
            onClick={() => (paused ? store.resumeRun(run.sessionId) : store.pauseRun(run.sessionId))}
          >
            <Icon name={paused ? "play" : "pause"} size={16} />
          </button>
          <Button className="pill activityStopPill" onPress={() => store.stopRun(run.sessionId)}>
            <Icon name="stop" size={13} />
            Stop
          </Button>
        </div>
      </div>
    </section>
  );
}
