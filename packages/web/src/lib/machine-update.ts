import { compareVersions, type ApiMachineUpdate } from "@tinybots/protocol";
import { machineConnectionStatus, type Machine } from "./api";

export const RELEASES_URL = "https://github.com/letsopen-ai/tinybots/releases/latest";

/** Apps from this version can at least update from their own menu. */
const FIRST_SELF_UPDATING_VERSION = "0.2.0";

export type MachineUpdateState =
  | "up_to_date"
  | "available"
  | "starting"
  | "waiting"
  | "downloading"
  | "installing"
  | "restarting"
  | "updated"
  | "failed"
  | "offline"
  | "cannot"
  | "unknown";

export interface MachineUpdateSummary {
  state: MachineUpdateState;
  /** One short line for the computer list. */
  short: string;
  /** The full status sentence. */
  text: string;
  /** What to do instead, or what to expect. */
  hint?: string;
  /** The button to offer, if any. */
  action?: "update" | "retry";
  version?: string;
}

function cannotHint(version: string, update: ApiMachineUpdate): string {
  if (update.reason === "deb") {
    return "It was installed from a .deb package. Update it with your package manager, or install the latest .deb from GitHub.";
  }
  if (update.reason === "unsupported_platform") {
    return "This platform can’t update itself. Install the latest release from GitHub.";
  }
  if ((compareVersions(version, FIRST_SELF_UPDATING_VERSION) ?? -1) >= 0) {
    return "This app is too old to update from the web. On that computer, open the tinybots menu and choose Check for updates.";
  }
  return "This app is too old to update from the web. On that computer, install the latest release from GitHub.";
}

/** Null when there is nothing to say (demo data, or a Hub without updates). */
export function machineUpdateSummary(
  machine: Pick<Machine, "version" | "update" | "online">,
): MachineUpdateSummary | null {
  const { version, update } = machine;
  if (!version || !update) return null;
  const offline = machineConnectionStatus(machine) === "disconnected";
  const job = update.job;
  const target = job?.version ?? update.latestVersion ?? "";

  if (job && job.phase !== "failed" && job.phase !== "updated") {
    const progress = job.progress === null ? "" : ` ${job.progress}%`;
    const steps = {
      requested: ["starting", "Starting the update…"],
      waiting: ["waiting", "Waiting for current work to finish…"],
      downloading: ["downloading", `Downloading version ${target}…${progress}`],
      installing: ["installing", `Installing version ${target}…`],
      restarting: ["restarting", "Restarting the app…"],
    } as const;
    const [state, text] = steps[job.phase];
    return {
      state,
      short: text,
      text,
      ...(offline
        ? { hint: "The computer is offline right now. This page updates when it reconnects." }
        : {}),
      version: target,
    };
  }
  if (job?.phase === "updated") {
    const text = `Updated to version ${job.version}`;
    return { state: "updated", short: text, text, version: job.version };
  }

  const canRetry = update.available && update.remote === true && !offline;
  if (job?.phase === "failed") {
    return {
      state: "failed",
      short: "Update failed",
      text: `Update failed. ${job.error ?? ""}`.trim(),
      hint: canRetry
        ? `The computer is still on version ${version}.`
        : offline
          ? "Retry when the computer is connected."
          : undefined,
      ...(canRetry ? { action: "retry" as const } : {}),
      // A newer release may have come out since the attempt, and the Hub only
      // starts the newest one.
      version: update.latestVersion ?? target,
    };
  }

  const latest = update.latestVersion;
  if (update.available && latest) {
    const available = `Version ${latest} is available`;
    if (offline) {
      return {
        state: "offline",
        short: available,
        text: `${available}.`,
        hint: "The computer is offline. Connect it to update.",
        version: latest,
      };
    }
    if (update.remote === true) {
      return {
        state: "available",
        short: available,
        text: `${available}.`,
        action: "update",
        version: latest,
      };
    }
    return {
      state: "cannot",
      short: available,
      text: `${available}, but this computer can’t be updated from the web.`,
      hint: cannotHint(version, update),
      version: latest,
    };
  }
  if (!latest) {
    return {
      state: "unknown",
      short: "",
      text: "Couldn’t check for a newer version. Try again later.",
    };
  }
  if ((compareVersions(latest, version) ?? 0) > 0) {
    return {
      state: "cannot",
      short: "",
      text: `The latest release (${latest}) has no update for this computer.`,
      hint: "Check the releases on GitHub.",
    };
  }
  return { state: "up_to_date", short: "Up to date", text: "Up to date." };
}
