import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { useAppStore } from "@/lib/AppContext";
import type { Machine } from "@/lib/api";
import { machineUpdateSummary, RELEASES_URL, type MachineUpdateState } from "@/lib/machine-update";
import { Icon } from "./Icon";

const BUSY_STATES: readonly MachineUpdateState[] = [
  "starting",
  "waiting",
  "downloading",
  "installing",
  "restarting",
];

function versionLine(machine: Machine): string | null {
  if (!machine.version) return null;
  const known = machine.online === false ? " (last known)" : "";
  return `tinybots ${machine.version}${known}`;
}

/** The version and any update news, in the computer list. */
export function MachineUpdateLine({ machine }: { machine: Machine }) {
  const version = versionLine(machine);
  if (!version) return null;
  const summary = machineUpdateSummary(machine);
  return (
    <small className="computerVersion">
      {version}
      {summary?.short ? (
        <span data-update={summary.state}> · {summary.short}</span>
      ) : null}
    </small>
  );
}

export function MachineUpdateSection({ machine }: { machine: Machine }) {
  const store = useAppStore();
  const [confirming, setConfirming] = useState(false);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState("");
  const summary = machineUpdateSummary(machine);
  const busy = summary ? BUSY_STATES.includes(summary.state) : false;

  useEffect(() => {
    setConfirming(false);
    setError("");
  }, [machine.id]);

  // Events normally drive the page; this covers one missed while reconnecting.
  useEffect(() => {
    if (!busy) return;
    const timer = window.setInterval(() => store.loadMachines(), 5000);
    return () => window.clearInterval(timer);
  }, [busy, store]);

  const version = versionLine(machine);
  if (!version) return null;

  async function update(target: string): Promise<void> {
    setSending(true);
    const failure = await store.updateMachine(machine.id, target);
    setSending(false);
    setConfirming(false);
    setError(failure ?? "");
  }

  return (
    <div className="item machineUpdate" data-update={summary?.state}>
      <small>{version}</small>
      {summary ? (
        <>
          <b role="status">
            {summary.state === "up_to_date" || summary.state === "updated" ? (
              <Icon name="check" size={15} />
            ) : null}
            {summary.text}
          </b>
          {summary.hint ? <p>{summary.hint}</p> : null}
          {summary.state === "cannot" ? (
            <a href={RELEASES_URL} target="_blank" rel="noreferrer">
              Releases on GitHub
            </a>
          ) : null}
        </>
      ) : null}
      {error ? <p role="alert">{error}</p> : null}
      {summary?.action && summary.version ? (
        confirming ? (
          <div className="machineUpdateConfirm" role="group" aria-label="Confirm update">
            <p>
              Update {machine.name} to version {summary.version}? The tinybots app on that
              computer will restart. Running bot work there is affected: the update waits for it
              to finish, and new work is refused while installing.
            </p>
            <Button
              className="pill primary wide"
              isDisabled={sending}
              onPress={() => void update(summary.version!)}
            >
              Update and restart
            </Button>
            <Button className="pill wide" isDisabled={sending} onPress={() => setConfirming(false)}>
              Cancel
            </Button>
          </div>
        ) : (
          <Button
            className="pill primary wide"
            onPress={() => {
              setError("");
              setConfirming(true);
            }}
          >
            {summary.action === "retry" ? "Retry update" : "Update"}
          </Button>
        )
      ) : null}
    </div>
  );
}
