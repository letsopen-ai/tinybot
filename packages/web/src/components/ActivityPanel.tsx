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
  const mascotState = awaiting || paused ? "waiting" : run.mode === "cli" || run.mode === "folder" ? "searching" : "working";

  if (run.live) {
    const statusLabel =
      run.status === "stopping"
        ? "Stopping…"
        : awaiting
          ? "Waiting for you"
          : retrying
            ? "Retrying…"
            : run.status === "paused"
              ? "Paused"
              : "Working";
    const otherSession = runSession.id !== activeSession.id;
    const showSource =
      run.sessionId !== activeSession.id ||
      (run.sourceSessionTitle !== undefined && run.sourceSessionTitle !== activeSession.title);
    return (
      <section
        className={`activity${paused ? " paused" : ""}${awaiting ? " awaiting" : ""}`}
        aria-label="Task progress"
        data-waiting-approval={awaiting ? "true" : undefined}
      >
        {showSource ? (
          <b>Task from {run.sourceSessionTitle ?? source?.title ?? "another chat"}</b>
        ) : null}
        <div className="live">
          <i />
          {bot.name} <span>·</span>{" "}
          {approval
            ? `${approval.connectorName} · ${approval.toolName}`
            : (run.currentTool ?? "tinybots")}
        </div>
        <div className="title">
          <h2 aria-live="polite">{statusLabel}</h2>
        </div>
        <div className="doing">
          <StateMascot bot={bot} state={mascotState} width={72} />
          <div>
            <b>
              {approval
                ? `${approval.connectorName} · ${approval.toolName}`
                : (run.currentTool ?? "Working on your request")}
            </b>
            <small>
              {awaiting
                ? otherSession
                  ? "Open the waiting chat to approve or deny. tinybots continues after your answer."
                  : "Approve or deny the request above. tinybots continues after your answer."
                : retrying
                  ? "The model request failed transiently. Trying again in a moment."
                  : run.paused
                    ? "Paused between steps. Resume or stop from here."
                    : "Stay in any chat while this task runs."}
            </small>
          </div>
        </div>
        <div className="actions">
          {awaiting && otherSession ? (
            <Button className="pill primary" onPress={() => store.selectSession(runSession.id)}>
              <Icon name="lock" size={18} />
              Open approval
            </Button>
          ) : run.status !== "stopping" ? (
            <Button
              className="pill"
              onPress={() => (paused ? store.resumeRun(run.sessionId) : store.pauseRun(run.sessionId))}
            >
              <Icon name={paused ? "play" : "pause"} size={18} />
              {paused ? "Resume" : "Pause"}
            </Button>
          ) : null}
          <Button className="pill" onPress={() => store.stopRun(run.sessionId)}>
            <Icon name="stop" size={18} />
            Stop
          </Button>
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
    <section className={`activity${paused ? " paused" : ""}`} aria-label="Task progress">
      {showSource && source ? <b>Task from {source.title}</b> : null}
      {run.machines.map((machineId) => {
        const machine = state.machines.find((candidate) => candidate.id === machineId);
        return (
          <div key={machineId}>
            <div className="live">
              <i />
              {machine?.name ?? machineId} <span>·</span> {run.toolLabel}
            </div>
            <UsageMarks machineId={machineId} />
          </div>
        );
      })}
      <div className="title">
        <h2>{paused ? "Paused" : run.title}</h2>
        <strong>
          {run.step}/{run.totalSteps}
        </strong>
      </div>
      <div className="bars">
        {[1, 2, 3].map((stepNumber) => (
          <i key={stepNumber} className={stepNumber <= run.step ? "filled" : ""} />
        ))}
      </div>
      <div className="doing">
        <StateMascot bot={bot} state={mascotState} width={72} />
        <div>
          <b>{currentStep}</b>
          <small>{modeSubtitle(run, machineNames)}</small>
        </div>
      </div>
      <div className="actions">
        <Button
          className="pill"
          onPress={() => (paused ? store.resumeRun(run.sessionId) : store.pauseRun(run.sessionId))}
        >
          <Icon name={paused ? "play" : "pause"} size={18} />
          {paused ? "Resume" : "Pause"}
        </Button>
        <Button className="pill" onPress={() => store.stopRun(run.sessionId)}>
          <Icon name="stop" size={18} />
          Stop
        </Button>
      </div>
    </section>
  );
}
