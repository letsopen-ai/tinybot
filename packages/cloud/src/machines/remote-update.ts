import {
  compareVersions,
  type ApiMachineUpdate,
  type MachineUpdatePhase,
  type Platform,
  type UpdateJob,
  type UpdateUnsupportedReason,
} from "@tinybots/protocol";
import type { Release } from "./release-feed";

/** How long each step may go without news before it counts as failed. */
export const UPDATE_PHASE_TIMEOUT_MS = {
  requested: 60 * 1000,
  waiting: 15 * 60 * 1000,
  downloading: 30 * 60 * 1000,
  installing: 10 * 60 * 1000,
  restarting: 5 * 60 * 1000,
} as const;
/** How long a success or failure stays on screen. */
export const UPDATED_SHOWN_MS = 10 * 60 * 1000;
export const FAILED_SHOWN_MS = 24 * 60 * 60 * 1000;

type ActivePhase = keyof typeof UPDATE_PHASE_TIMEOUT_MS;

const ACTIVE_SQL = "('requested', 'waiting', 'downloading', 'installing', 'restarting')";

export function isActiveUpdatePhase(phase: MachineUpdatePhase | null): phase is ActivePhase {
  return phase !== null && phase in UPDATE_PHASE_TIMEOUT_MS;
}

function timeoutMessage(phase: ActivePhase, version: string): string {
  switch (phase) {
    case "requested":
      return "The computer did not respond. Check that tinybots is running there.";
    case "waiting":
      return "The computer stayed busy and did not start the update.";
    case "downloading":
      return "The download did not finish.";
    case "installing":
    case "restarting":
      return `The computer did not come back with version ${version}. Open tinybots on that computer.`;
  }
}

const PLATFORM_TARGET_PREFIX: Record<Platform, string> = {
  macos: "darwin-",
  windows: "windows-",
  linux: "linux-",
};

/** Whether `release` is newer than `nodeVersion` and includes this computer. */
export function releaseAvailableFor(
  release: Release | null,
  machine: { platform: Platform; nodeVersion: string | null },
  target: string | null,
): boolean {
  if (!release || !machine.nodeVersion) return false;
  if ((compareVersions(release.version, machine.nodeVersion) ?? 0) <= 0) return false;
  if (target) return release.targets.includes(target);
  // Older apps do not say which build they are.
  const prefix = PLATFORM_TARGET_PREFIX[machine.platform];
  return release.targets.some((key) => key.startsWith(prefix));
}

export interface UpdateRow {
  machineId: string;
  remote: boolean | null;
  reason: UpdateUnsupportedReason | null;
  target: string | null;
  requestId: string | null;
  connectionId: string | null;
  version: string | null;
  fromVersion: string | null;
  phase: MachineUpdatePhase | null;
  progress: number | null;
  error: string | null;
  updatedAt: number;
}

type Row = {
  machine_id: string;
  remote: number | null;
  reason: string | null;
  target: string | null;
  request_id: string | null;
  connection_id: string | null;
  version: string | null;
  from_version: string | null;
  phase: string | null;
  progress: number | null;
  error: string | null;
  updated_at: number;
};

/**
 * Per computer: what its app says about remote updates, and the last update
 * started from the web. All state changes are here so they can be tested
 * without a socket.
 */
export class RemoteUpdateStore {
  constructor(
    private readonly sql: SqlStorage,
    private readonly now: () => number,
  ) {}

  get(machineId: string): UpdateRow | null {
    const row = this.sql
      .exec<Row>("SELECT * FROM machine_updates WHERE machine_id = ?", machineId)
      .toArray()[0];
    if (!row) return null;
    return {
      machineId: row.machine_id,
      remote: row.remote === null ? null : row.remote === 1,
      reason: row.reason as UpdateUnsupportedReason | null,
      target: row.target,
      requestId: row.request_id,
      connectionId: row.connection_id,
      version: row.version,
      fromVersion: row.from_version,
      phase: row.phase as MachineUpdatePhase | null,
      progress: row.progress,
      error: row.error,
      updatedAt: row.updated_at,
    };
  }

  private ensure(machineId: string): void {
    this.sql.exec(
      "INSERT OR IGNORE INTO machine_updates (machine_id, updated_at) VALUES (?, ?)",
      machineId,
      this.now(),
    );
  }

  private setPhase(
    machineId: string,
    phase: MachineUpdatePhase,
    progress: number | null,
    error: string | null,
  ): void {
    this.sql.exec(
      "UPDATE machine_updates SET phase = ?, progress = ?, error = ?, updated_at = ? WHERE machine_id = ?",
      phase,
      progress,
      error,
      this.now(),
      machineId,
    );
  }

  start(input: {
    machineId: string;
    requestId: string;
    connectionId: string;
    version: string;
    fromVersion: string;
  }): void {
    this.ensure(input.machineId);
    this.sql.exec(
      `UPDATE machine_updates SET request_id = ?, connection_id = ?, version = ?, from_version = ?,
         phase = 'requested', progress = NULL, error = NULL, updated_at = ?
       WHERE machine_id = ?`,
      input.requestId,
      input.connectionId,
      input.version,
      input.fromVersion,
      this.now(),
      input.machineId,
    );
  }

  /**
   * The computer connected and reported `nodeVersion`. Only here does an update
   * become `updated`. A changed version also forgets the old app's capability.
   */
  connected(machineId: string, nodeVersion: string | null, previousVersion: string | null): void {
    if (nodeVersion !== previousVersion) {
      this.sql.exec(
        "UPDATE machine_updates SET remote = NULL, reason = NULL, target = NULL WHERE machine_id = ?",
        machineId,
      );
    }
    const row = this.get(machineId);
    if (!row?.version || !nodeVersion || row.phase === null || row.phase === "updated") return;
    if ((compareVersions(nodeVersion, row.version) ?? -1) >= 0) {
      this.setPhase(machineId, "updated", null, null);
    }
  }

  /** `update_info`: sent once per connection after `hub_features`, and on change. */
  info(
    machineId: string,
    connectionId: string,
    nodeVersion: string | null,
    info: {
      remote: boolean;
      reason?: UpdateUnsupportedReason;
      target?: string;
      job?: UpdateJob;
    },
  ): void {
    this.ensure(machineId);
    this.sql.exec(
      "UPDATE machine_updates SET remote = ?, reason = ?, target = ? WHERE machine_id = ?",
      info.remote ? 1 : 0,
      info.reason ?? null,
      info.target ?? null,
      machineId,
    );
    const row = this.get(machineId)!;
    if (info.job && info.job.id === row.requestId) {
      this.job(machineId, info.job);
      return;
    }
    // A new connection with no knowledge of the request: the app restarted or
    // never got it.
    if (isActiveUpdatePhase(row.phase) && row.connectionId !== connectionId) {
      this.setPhase(
        machineId,
        "failed",
        null,
        `The update was interrupted. This computer is still on version ${nodeVersion ?? row.fromVersion}.`,
      );
    }
  }

  /** A progress report. Returns false when it changes nothing. */
  job(machineId: string, job: UpdateJob): boolean {
    const row = this.get(machineId);
    if (!row || row.requestId !== job.id || row.phase === "updated") return false;
    let phase: MachineUpdatePhase;
    let error: string | null = null;
    if (job.phase === "failed") {
      phase = "failed";
      error = job.error ?? "The update failed.";
    } else if (job.phase === "up_to_date") {
      phase = "failed";
      error = "The computer did not find a newer release. Try again later.";
    } else {
      phase = job.phase;
    }
    const progress = phase === "downloading" ? (job.progress ?? null) : null;
    if (row.phase === phase && row.progress === progress && row.error === error) return false;
    this.setPhase(machineId, phase, progress, error);
    return true;
  }

  /** Fail updates that have gone quiet. Returns the computers that changed. */
  expire(): string[] {
    const rows = this.sql
      .exec<{ machine_id: string; phase: ActivePhase; version: string; updated_at: number }>(
        `SELECT machine_id, phase, version, updated_at FROM machine_updates WHERE phase IN ${ACTIVE_SQL}`,
      )
      .toArray();
    const changed: string[] = [];
    for (const row of rows) {
      if (this.now() - row.updated_at < UPDATE_PHASE_TIMEOUT_MS[row.phase]) continue;
      this.setPhase(row.machine_id, "failed", null, timeoutMessage(row.phase, row.version));
      changed.push(row.machine_id);
    }
    return changed;
  }

  nextDeadline(): number | null {
    const rows = this.sql
      .exec<{ phase: ActivePhase; updated_at: number }>(
        `SELECT phase, updated_at FROM machine_updates WHERE phase IN ${ACTIVE_SQL}`,
      )
      .toArray();
    const deadlines = rows.map((row) => row.updated_at + UPDATE_PHASE_TIMEOUT_MS[row.phase]);
    return deadlines.length > 0 ? Math.min(...deadlines) : null;
  }

  view(
    machine: { id: string; platform: Platform; nodeVersion: string | null },
    release: Release | null,
  ): ApiMachineUpdate {
    const row = this.get(machine.id);
    let job: ApiMachineUpdate["job"] = null;
    if (row?.phase && row.version) {
      const age = this.now() - row.updatedAt;
      // A computer that came back on an older app is no longer updated.
      const rolledBack = (compareVersions(machine.nodeVersion ?? "", row.version) ?? 0) < 0;
      const stale =
        (row.phase === "updated" && (age > UPDATED_SHOWN_MS || rolledBack)) ||
        (row.phase === "failed" && age > FAILED_SHOWN_MS);
      if (!stale) {
        job = {
          phase: row.phase,
          version: row.version,
          progress: row.progress,
          error: row.error,
          updatedAt: row.updatedAt,
        };
      }
    }
    return {
      remote: row?.remote ?? null,
      reason: row?.reason ?? null,
      latestVersion: release?.version ?? null,
      available: releaseAvailableFor(release, machine, row?.target ?? null),
      job,
    };
  }
}
