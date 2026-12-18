import { Button } from "@/components/ui/button";
import { useAppState, useAppStore } from "@/lib/AppContext";
import type { Bot, Session, TaskRun } from "@/lib/api";
import { Icon, type IconName } from "./Icon";
import { UsageMarks } from "./BotBits";

const MODE_ICON: Record<TaskRun["mode"], IconName> = {
  flight: "plane",
  folder: "folder",
  cli: "cli",
  screen: "screen",
};

function modeSubtitle(run: TaskRun, machineNames: string): string {
  if (run.mode === "flight") {
    return "SFO → HND · Tomorrow, 6:20 PM";
  }
  if (run.mode === "cli") return `Codex · ${machineNames}`;
  if (run.mode === "folder") return `Shared folders · ${machineNames}`;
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

  if (run.live) {
    const statusLabel =
      run.status === "paused" ? "Paused" : run.status === "stopping" ? "Stopping…" : "Working";
    const showSource =
      run.sessionId !== activeSession.id ||
      (run.sourceSessionTitle !== undefined && run.sourceSessionTitle !== activeSession.title);
    return (
      <section className={`activity${paused ? " paused" : ""}`} aria-label="Task progress">
        {showSource ? (
          <b>Task from {run.sourceSessionTitle ?? source?.title ?? "another chat"}</b>
        ) : null}
        <div className="live">
          <i />
          {bot.name} <span>·</span> {run.currentTool ?? "tinyBot"}
        </div>
        <div className="title">
          <h2>{statusLabel}</h2>
        </div>
        <div className="doing">
          <span className="tile">
            <Icon name="model" size={23} />
          </span>
          <div>
            <b>{run.currentTool ?? "Working on your request"}</b>
            <small>
              {run.paused
                ? "Paused between steps. Resume or stop from here."
                : "Stay in any chat while this task runs."}
            </small>
          </div>
        </div>
        <div className="actions">
          {run.status !== "stopping" ? (
            <Button
              className="pill"
              onPress={() => (paused ? store.resumeRun(bot.id) : store.pauseRun(bot.id))}
            >
              <Icon name={paused ? "play" : "pause"} size={18} />
              {paused ? "Resume" : "Pause"}
            </Button>
          ) : null}
          <Button className="pill" onPress={() => store.stopRun(bot.id)}>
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
        <span className="tile">
          <Icon name={MODE_ICON[run.mode]} size={23} />
        </span>
        <div>
          <b>{currentStep}</b>
          <small>{modeSubtitle(run, machineNames)}</small>
        </div>
      </div>
      <div className="actions">
        <Button
          className="pill"
          onPress={() => (paused ? store.resumeRun(bot.id) : store.pauseRun(bot.id))}
        >
          <Icon name={paused ? "play" : "pause"} size={18} />
          {paused ? "Resume" : "Pause"}
        </Button>
        <Button className="pill" onPress={() => store.stopRun(bot.id)}>
          <Icon name="stop" size={18} />
          Stop
        </Button>
      </div>
    </section>
  );
}
