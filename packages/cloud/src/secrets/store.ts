import type { ApiSecretField, ApiSecretRequestStatus, ApiSecretTarget } from "@tinybots/protocol";
import type { SqlDatabase } from "../hub/schema";

/** The stored target: what the card shows, plus where the Hub will save the value. */
export interface StoredSecretTarget extends Omit<ApiSecretTarget, "replaces"> {
  /** Existing connector to update, a model connection slot, or null for a new connector. */
  consumerId: string | null;
  /** Custom header instead of `Authorization: Bearer`. */
  header: { name: string; valuePrefix: string } | null;
}

export interface SecretRequestRecord {
  id: string;
  botId: string;
  sessionId: string;
  runId: string;
  callId: string;
  /** Requests from scheduled routines never continue on their own. */
  routine: boolean;
  purpose: string;
  target: StoredSecretTarget;
  fields: ApiSecretField[];
  status: ApiSecretRequestStatus;
  testedOk: boolean | null;
  createdAt: number;
  expiresAt: number;
  resolvedAt: number | null;
  autoContinuedAt: number | null;
}

type Row = {
  id: string;
  bot_id: string;
  session_id: string;
  run_id: string;
  call_id: string;
  routine: number;
  purpose: string;
  target_json: string;
  fields_json: string;
  status: string;
  tested_ok: number | null;
  created_at: number;
  expires_at: number;
  resolved_at: number | null;
  auto_continued_at: number | null;
};

export type SecretAuditKind =
  | "requested"
  | "saved"
  | "replaced"
  | "domain_confirmed"
  | "cancelled"
  | "expired"
  | "continued"
  | "deleted";

function toRecord(row: Row): SecretRequestRecord {
  return {
    id: row.id,
    botId: row.bot_id,
    sessionId: row.session_id,
    runId: row.run_id,
    callId: row.call_id,
    routine: row.routine === 1,
    purpose: row.purpose,
    target: JSON.parse(row.target_json) as StoredSecretTarget,
    fields: JSON.parse(row.fields_json) as ApiSecretField[],
    status: row.status as ApiSecretRequestStatus,
    testedOk: row.tested_ok === null ? null : row.tested_ok === 1,
    createdAt: row.created_at,
    expiresAt: row.expires_at,
    resolvedAt: row.resolved_at,
    autoContinuedAt: row.auto_continued_at,
  };
}

/** Requests and their audit trail. No method here accepts a secret value. */
export class SecretStore {
  constructor(
    private readonly sql: SqlDatabase,
    private readonly now: () => number,
  ) {}

  insert(input: {
    botId: string;
    sessionId: string;
    runId: string;
    callId: string;
    routine: boolean;
    purpose: string;
    target: StoredSecretTarget;
    fields: ApiSecretField[];
    expiresAt: number;
  }): SecretRequestRecord {
    const id = `sreq_${crypto.randomUUID()}`;
    this.sql.exec(
      `INSERT INTO credential_requests
         (id, bot_id, session_id, run_id, call_id, routine, purpose, target_json, fields_json,
          status, expires_at, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?, ?)`,
      id,
      input.botId,
      input.sessionId,
      input.runId,
      input.callId,
      input.routine ? 1 : 0,
      input.purpose,
      JSON.stringify(input.target),
      JSON.stringify(input.fields),
      input.expiresAt,
      this.now(),
    );
    const record = this.get(id)!;
    this.audit("requested", { request: record });
    return record;
  }

  get(id: string): SecretRequestRecord | null {
    this.#expire();
    const row = this.sql
      .exec<Row>("SELECT * FROM credential_requests WHERE id = ?", id)
      .toArray()[0];
    return row ? toRecord(row) : null;
  }

  findByCall(runId: string, callId: string): SecretRequestRecord | null {
    const row = this.sql
      .exec<Row>(
        "SELECT * FROM credential_requests WHERE run_id = ? AND call_id = ?",
        runId,
        callId,
      )
      .toArray()[0];
    return row ? toRecord(row) : null;
  }

  list(filter: { sessionId?: string; pending?: boolean } = {}): SecretRequestRecord[] {
    this.#expire();
    return this.sql
      .exec<Row>(
        `SELECT * FROM credential_requests
          WHERE (? IS NULL OR session_id = ?) AND (? = 0 OR status = 'pending')
          ORDER BY created_at ASC, rowid ASC`,
        filter.sessionId ?? null,
        filter.sessionId ?? null,
        filter.pending ? 1 : 0,
      )
      .toArray()
      .map(toRecord);
  }

  countSince(sessionId: string, since: number): number {
    return this.sql
      .exec<{ count: number }>(
        "SELECT COUNT(*) AS count FROM credential_requests WHERE session_id = ? AND created_at > ?",
        sessionId,
        since,
      )
      .toArray()[0]!.count;
  }

  /** Moves a pending request to its final state once; false when it already moved. */
  resolve(id: string, status: "saved" | "cancelled"): boolean {
    const record = this.get(id);
    if (!record || record.status !== "pending") return false;
    this.sql.exec(
      "UPDATE credential_requests SET status = ?, resolved_at = ? WHERE id = ?",
      status,
      this.now(),
      id,
    );
    if (status === "cancelled") this.audit("cancelled", { request: record });
    return true;
  }

  setTestResult(id: string, testedOk: boolean | null): void {
    this.sql.exec(
      "UPDATE credential_requests SET tested_ok = ? WHERE id = ?",
      testedOk === null ? null : testedOk ? 1 : 0,
      id,
    );
  }

  /** True exactly once per saved request. */
  claimAutoContinue(id: string): boolean {
    const record = this.get(id);
    if (!record || record.status !== "saved" || record.routine || record.autoContinuedAt !== null) {
      return false;
    }
    this.sql.exec(
      "UPDATE credential_requests SET auto_continued_at = ? WHERE id = ?",
      this.now(),
      id,
    );
    this.audit("continued", { request: record });
    return true;
  }

  audit(
    kind: SecretAuditKind,
    about: {
      request?: SecretRequestRecord;
      consumerKind?: string;
      consumerId?: string | null;
      origin?: string;
      deviceId?: string;
    },
  ): void {
    const { request } = about;
    this.sql.exec(
      `INSERT INTO credential_events
         (request_id, kind, consumer_kind, consumer_id, origin, bot_id, device_id, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      request?.id ?? null,
      kind,
      about.consumerKind ?? request?.target.kind ?? null,
      about.consumerId ?? request?.target.consumerId ?? null,
      about.origin ?? request?.target.origin ?? null,
      request?.botId ?? null,
      about.deviceId ?? null,
      this.now(),
    );
  }

  #expire(): void {
    const due = this.sql
      .exec<Row>(
        "SELECT * FROM credential_requests WHERE status = 'pending' AND expires_at <= ?",
        this.now(),
      )
      .toArray()
      .map(toRecord);
    for (const record of due) {
      this.sql.exec(
        "UPDATE credential_requests SET status = 'expired', resolved_at = ? WHERE id = ?",
        record.expiresAt,
        record.id,
      );
      this.audit("expired", { request: record });
    }
  }
}
