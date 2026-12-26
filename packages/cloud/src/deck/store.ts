import type {
  ApiInboxApproval,
  ApiInboxItem,
  ApiInboxPage,
  ApiInboxUnknown,
  ApiLearnedItem,
  ApiLearnedPage,
  ApiLearnedSoul,
  ApiMemoryScope,
  ApiUnknownDecision,
  ApiUnknownReason,
  ResultFrame,
} from "@tinybots/protocol";
import { filterMemoryText, isStepKind, parseStepApprovalArguments } from "@tinybots/protocol";
import type { SqlDatabase } from "../hub/schema";
import type { HubStore } from "../hub/store";
import { newId } from "../hub/store";
import { type DeckCursor, clampPageSize, pageOf } from "./cursor";
import { soulChangeText, soulHash } from "./soul";
import { sha256Hex } from "../hub/capabilities";

export interface UnknownResultInput {
  runId: string;
  callId: string;
  botId: string;
  sessionId: string;
  toolName: string;
  target: { kind: "computer" | "connector"; id: string; name: string };
  summary: string;
  reason: ApiUnknownReason;
  createdAt: number;
}

/**
 * What a computer's answer says about whether the call was carried out. An
 * "error" does not say: the tool may have failed before, during or after the step.
 */
export type CallOutcome = "ran" | "not_run" | "error";

export function callOutcomeOf(
  frame: Pick<ResultFrame, "status" | "error" | "mcp">,
): CallOutcome | null {
  if (frame.status === "ok" || frame.status === "too_large") {
    const { mcp } = frame;
    if (!mcp) return "ran";
    if ("error" in mcp && mcp.error) return "error";
    const result = "result" in mcp ? (mcp.result as { isError?: unknown } | null) : null;
    return result?.isError === true ? "error" : "ran";
  }
  if (frame.status === "busy") return "not_run";
  // A duplicate is refused because the first one may have run.
  if (frame.status === "rejected_local") {
    return /call_id|duplicate/i.test(frame.error ?? "") ? null : "not_run";
  }
  return null;
}

export type DeckResult<T> =
  | { ok: true; value: T }
  | { ok: false; code: string; message: string };

type UnknownRow = {
  id: string;
  bot_id: string;
  session_id: string;
  run_id: string;
  call_id: string;
  tool_name: string;
  target_kind: string;
  target_id: string;
  target_name: string;
  summary: string;
  reason: string;
  status: string;
  created_at: number;
  resolved_at: number | null;
  reported_error: number;
  session_title: string | null;
};

type SoulRow = {
  id: string;
  bot_id: string;
  session_id: string;
  run_id: string;
  call_id: string;
  previous_soul: string;
  soul: string;
  soul_version: number;
  created_at: number;
  undone_at: number | null;
  undone_version: number | null;
  session_title: string | null;
};

/** A soul change with what an event about it needs. */
export interface SoulChange {
  change: ApiLearnedSoul;
  runId: string;
  /** The bot's soul version right after the change, or after its undo. */
  soulVersion: number;
}

const UNKNOWN_SELECT = `SELECT u.*, s.title AS session_title
  FROM unknown_results u LEFT JOIN sessions s ON s.id = u.session_id`;
/** Items the owner still has to look at. */
const OPEN_UNKNOWN = "status IN ('pending', 'already_ran')";
const SOUL_SELECT = `SELECT c.*, s.title AS session_title
  FROM soul_changes c LEFT JOIN sessions s ON s.id = c.session_id`;

/** Pending approvals that the owner can still answer, in chats that exist. */
const OPEN_APPROVALS = `FROM approvals a JOIN sessions s ON s.id = a.session_id
  WHERE a.status = 'pending' AND (a.expires_at IS NULL OR a.expires_at > ?)`;

/** Providers choose call ids, so an odd or very long one is replaced by its hash. */
export function unknownResultId(runId: string, callId: string): string {
  return `${runId}:${/^[\x21-\x7e]{1,128}$/.test(callId) ? callId : sha256Hex(callId)}`;
}

function toUnknown(row: UnknownRow): ApiInboxUnknown {
  return {
    type: "unknown",
    id: row.id,
    botId: row.bot_id,
    sessionId: row.session_id,
    sessionTitle: row.session_title ?? "",
    runId: row.run_id,
    toolName: row.tool_name,
    target: {
      kind: row.target_kind as "computer" | "connector",
      id: row.target_id,
      name: row.target_name,
    },
    summary: row.summary,
    reason: row.reason as ApiUnknownReason,
    status: row.status as ApiInboxUnknown["status"],
    ...(row.reported_error ? { reportedError: true as const } : {}),
    createdAt: row.created_at,
    resolvedAt: row.resolved_at,
  };
}

/** The Hub's Deck read models: Inbox and Learned, plus their few writes. */
export class DeckStore {
  constructor(
    private readonly sql: SqlDatabase,
    private readonly hub: HubStore,
    private readonly now: () => number,
    private readonly tx: <T>(fn: () => T) => T,
  ) {}

  // -------------------------------------------------------------------------
  // Inbox
  // -------------------------------------------------------------------------

  /** Stores an unknown result once. False when it is known or cannot be kept. */
  recordUnknown(input: UnknownResultInput): boolean {
    const session = this.hub.getSession(input.sessionId);
    if (!session || session.botId !== input.botId) return false;
    const id = unknownResultId(input.runId, input.callId);
    if (this.getUnknown(id)) return false;
    this.sql.exec(
      `INSERT INTO unknown_results
         (id, bot_id, session_id, run_id, call_id, tool_name, target_kind, target_id,
          target_name, summary, reason, status, created_at, resolved_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?, NULL)`,
      id,
      input.botId,
      input.sessionId,
      input.runId,
      input.callId,
      input.toolName,
      input.target.kind,
      input.target.id,
      input.target.name,
      input.summary,
      input.reason,
      input.createdAt,
    );
    return true;
  }

  /** The model's id for the call. Never sent to clients. */
  unknownCallId(id: string): string | null {
    return (
      this.sql
        .exec<{ call_id: string }>("SELECT call_id FROM unknown_results WHERE id = ?", id)
        .toArray()[0]?.call_id ?? null
    );
  }

  /** The computer answered with an error, so the owner still has to say what happened. */
  noteReportedError(id: string): void {
    this.sql.exec(
      "UPDATE unknown_results SET reported_error = 1 WHERE id = ? AND status = 'pending'",
      id,
    );
  }

  /**
   * For an item the owner answered with "retry" and the bot was not told about yet.
   * True when the computer has since reported that the step ran; the item then
   * goes back to the owner, who sees why nothing was repeated.
   */
  retryAlreadyRan(botId: string, id: string): { known: boolean; changed: boolean } {
    const item = this.getUnknown(id);
    if (!item || item.botId !== botId) return { known: false, changed: false };
    if (item.status === "already_ran" || item.status === "ran") return { known: true, changed: false };
    if (
      item.status !== "retry" ||
      item.target.kind !== "computer" ||
      this.callOutcome(item.runId, this.unknownCallId(id) ?? "") !== "ran"
    ) {
      return { known: false, changed: false };
    }
    this.sql.exec(
      "UPDATE unknown_results SET status = 'already_ran', resolved_at = NULL WHERE id = ?",
      id,
    );
    return { known: true, changed: true };
  }

  /** The computer said what happened. Never changes what the owner already answered. */
  settleUnknown(id: string, outcome: "ran" | "not_run"): boolean {
    return (
      this.sql.exec(
        `UPDATE unknown_results SET status = ?, resolved_at = ?
         WHERE id = ? AND status = 'pending'`,
        outcome,
        this.now(),
        id,
      ).rowsWritten > 0
    );
  }

  /** What the computer reported for the last attempt at a call, when it did. */
  callOutcome(runId: string, callId: string): CallOutcome | null {
    const key = `${runId}:${callId}`;
    // A write is only sent again (as `key:2` and so on) after "busy".
    const rows = this.sql
      .exec<{ call_id: string; outcome: CallOutcome | null }>(
        `SELECT call_id, outcome FROM machine_calls
         WHERE call_id >= ? AND call_id < ? ORDER BY rowid DESC`,
        key,
        `${key};`,
      )
      .toArray();
    const last = rows.find(
      (row) => row.call_id === key || /^:\d+$/.test(row.call_id.slice(key.length)),
    );
    return last?.outcome ?? null;
  }

  /** The item about one machine call that a late result can still change. */
  unsettledUnknownForCall(botId: string, machineCallId: string): string | null {
    const base = machineCallId.replace(/:\d+$/, "");
    const row = this.sql
      .exec<{ id: string; run_id: string; call_id: string }>(
        `SELECT id, run_id, call_id FROM unknown_results
         WHERE bot_id = ? AND status IN ('pending', 'retry') AND target_kind = 'computer'
           AND run_id || ':' || call_id IN (?, ?)`,
        botId,
        machineCallId,
        base,
      )
      .toArray()[0];
    return row && this.callOutcome(row.run_id, row.call_id) ? row.id : null;
  }

  getUnknown(id: string): ApiInboxUnknown | null {
    const row = this.sql
      .exec<UnknownRow>(`${UNKNOWN_SELECT} WHERE u.id = ?`, id)
      .toArray()[0];
    return row ? toUnknown(row) : null;
  }

  /**
   * Settles an unknown result once. Repeating the same answer is a no-op that
   * still succeeds (a double tap, or a retry after a lost response); a different
   * answer is refused, so one record can never both "happen" and be redone.
   */
  resolveUnknown(
    botId: string,
    id: string,
    decision: ApiUnknownDecision,
  ): DeckResult<ApiInboxUnknown> {
    return this.tx(() => {
      const current = this.getUnknown(id);
      if (!current || current.botId !== botId) {
        return {
          ok: false as const,
          code: "unknown_result_not_found",
          message: "That item no longer exists.",
        };
      }
      if (decision === "happened" && ["already_ran", "ran"].includes(current.status)) {
        // The owner agrees with the computer. It also closes an "already_ran" item.
        if (current.status === "already_ran") this.settleAlreadyRan(id);
        return { ok: true as const, value: this.getUnknown(id)! };
      }
      if (current.status !== "pending") {
        return current.status === decision
          ? { ok: true as const, value: current }
          : {
              ok: false as const,
              code: "unknown_result_already_resolved",
              message:
                current.status === "already_ran"
                  ? "That step had already run, so it was not repeated."
                  : current.status === "ran" || current.status === "not_run"
                    ? "The computer has reported back, so that is settled."
                    : "That was already answered.",
            };
      }
      this.sql.exec(
        `UPDATE unknown_results SET status = ?, resolved_at = ?
         WHERE id = ? AND status = 'pending'`,
        decision,
        this.now(),
        id,
      );
      return { ok: true as const, value: this.getUnknown(id)! };
    });
  }

  /** The owner has seen that the step had already run. */
  private settleAlreadyRan(id: string): void {
    this.sql.exec(
      "UPDATE unknown_results SET status = 'ran', resolved_at = ? WHERE id = ?",
      this.now(),
      id,
    );
  }

  /** Pending items for every bot, including bots with none. */
  inboxCounts(): Record<string, number> {
    const counts: Record<string, number> = {};
    for (const bot of this.hub.listBots()) counts[bot.id] = 0;
    const rows = this.sql
      .exec<{ bot_id: string; n: number }>(
        `SELECT bot_id, COUNT(*) AS n FROM (
           SELECT a.bot_id AS bot_id ${OPEN_APPROVALS}
           UNION ALL
           SELECT bot_id FROM unknown_results WHERE ${OPEN_UNKNOWN}
         ) GROUP BY bot_id`,
        this.now(),
      )
      .toArray();
    for (const row of rows) {
      if (row.bot_id in counts) counts[row.bot_id] = row.n;
    }
    return counts;
  }

  inboxCount(botId: string): number {
    return this.inboxCounts()[botId] ?? 0;
  }

  listInbox(input: {
    botId: string;
    cursor?: DeckCursor | null;
    limit?: number;
  }): ApiInboxPage {
    const limit = clampPageSize(input.limit);
    const at = input.cursor?.at ?? Number.MAX_SAFE_INTEGER;
    const after = input.cursor?.id ?? "";
    const approvals = this.sql
      .exec<{
        id: string;
        run_id: string;
        session_id: string;
        session_title: string;
        tool_name: string;
        connector_name: string | null;
        kind: string | null;
        step_kind: string | null;
        arguments_json: string | null;
        created_at: number;
        expires_at: number | null;
      }>(
        `SELECT a.id, a.run_id, a.session_id, s.title AS session_title, a.tool_name,
                a.connector_name, a.kind, a.step_kind, a.arguments_json, a.created_at, a.expires_at
         ${OPEN_APPROVALS} AND a.bot_id = ?
           AND (a.created_at < ? OR (a.created_at = ? AND a.id < ?))
         ORDER BY a.created_at DESC, a.id DESC LIMIT ?`,
        this.now(),
        input.botId,
        at,
        at,
        after,
        limit + 1,
      )
      .toArray()
      .map((row): ApiInboxApproval => {
        let machineName: string | undefined;
        let question: string | undefined;
        if (row.kind === "step" && row.arguments_json) {
          try {
            const parsed = JSON.parse(row.arguments_json) as Record<string, unknown>;
            const parsedStep = parseStepApprovalArguments(parsed);
            if (parsedStep) {
              machineName = parsedStep.machineName;
              question = parsedStep.question;
            }
          } catch {
            // Keep Inbox resilient if legacy JSON is malformed.
          }
        }
        return {
          type: "approval",
          id: row.id,
          botId: input.botId,
          sessionId: row.session_id,
          sessionTitle: row.session_title,
          runId: row.run_id,
          ...(row.kind === "step" || row.kind === "soul" || row.kind === "connector"
            ? { kind: row.kind }
            : {}),
          ...(row.kind === "step" && isStepKind(row.step_kind) ? { stepKind: row.step_kind } : {}),
          ...(machineName ? { machineName } : {}),
          ...(question ? { question } : {}),
          toolName: row.tool_name,
          connectorName: row.connector_name ?? "",
          createdAt: row.created_at,
          expiresAt: row.expires_at ?? row.created_at,
        };
      });
    const unknown = this.sql
      .exec<UnknownRow>(
        `${UNKNOWN_SELECT} WHERE u.bot_id = ? AND u.${OPEN_UNKNOWN}
           AND (u.created_at < ? OR (u.created_at = ? AND u.id < ?))
         ORDER BY u.created_at DESC, u.id DESC LIMIT ?`,
        input.botId,
        at,
        at,
        after,
        limit + 1,
      )
      .toArray()
      .map(toUnknown);
    const page = pageOf(newestFirst<ApiInboxItem>([...approvals, ...unknown], (i) => i.createdAt), limit, (item) => ({
      at: item.createdAt,
      id: item.id,
    }));
    return {
      items: page.rows,
      nextCursor: page.nextCursor,
      pending: this.inboxCount(input.botId),
    };
  }

  // -------------------------------------------------------------------------
  // Learned
  // -------------------------------------------------------------------------

  #toLearnedSoul(row: SoulRow, currentSoul: string | null): ApiLearnedSoul {
    return {
      type: "soul",
      id: row.id,
      botId: row.bot_id,
      text: soulChangeText(row.previous_soul, row.soul),
      at: row.created_at,
      sessionId: row.session_id,
      sessionTitle: row.session_title,
      previousSoul: row.previous_soul,
      soul: row.soul,
      undoneAt: row.undone_at,
      canUndo:
        row.undone_at === null &&
        row.soul === currentSoul &&
        this.#latestAppliedSoulChange(row.bot_id) === row.id,
    };
  }

  #latestAppliedSoulChange(botId: string): string | null {
    return (
      this.sql
        .exec<{ id: string }>(
          `SELECT id FROM soul_changes WHERE bot_id = ? AND undone_at IS NULL
           ORDER BY created_at DESC, rowid DESC LIMIT 1`,
          botId,
        )
        .toArray()[0]?.id ?? null
    );
  }

  #soulChange(where: string, ...params: string[]): ApiLearnedSoul | null {
    const row = this.sql.exec<SoulRow>(`${SOUL_SELECT} WHERE ${where}`, ...params).toArray()[0];
    return row ? this.#toLearnedSoul(row, this.hub.getBot(row.bot_id)?.soul ?? null) : null;
  }

  #soulResult(id: string): SoulChange {
    const { run_id, soul_version, undone_version } = this.sql
      .exec<SoulRow>("SELECT * FROM soul_changes WHERE id = ?", id)
      .toArray()[0]!;
    return {
      change: this.#soulChange("c.id = ?", id)!,
      runId: run_id,
      soulVersion: undone_version ?? soul_version,
    };
  }

  /** The bot's own change its current soul comes from, or null when the owner wrote it. */
  currentSoulChange(botId: string): SoulChange | null {
    const id = this.#latestAppliedSoulChange(botId);
    const result = id ? this.#soulResult(id) : null;
    return result?.soulVersion === this.hub.getBot(botId)?.soulVersion ? result : null;
  }

  /** What this bot saved by itself, newest first. The owner's own notes are not here. */
  listLearned(input: {
    botId: string;
    cursor?: DeckCursor | null;
    limit?: number;
  }): ApiLearnedPage {
    const limit = clampPageSize(input.limit);
    const at = input.cursor?.at ?? Number.MAX_SAFE_INTEGER;
    const after = input.cursor?.id ?? "";
    const memories = this.sql
      .exec<{
        id: string;
        scope: string;
        text: string;
        created_at: number;
        source_session_id: string | null;
        session_title: string | null;
      }>(
        `SELECT m.id, m.scope, m.text, m.created_at, m.source_session_id,
                s.title AS session_title
         FROM memories m LEFT JOIN sessions s ON s.id = m.source_session_id
         WHERE m.author = 'bot' AND m.author_bot_id = ? AND m.deleted_at IS NULL
           AND (m.created_at < ? OR (m.created_at = ? AND m.id < ?))
         ORDER BY m.created_at DESC, m.id DESC LIMIT ?`,
        input.botId,
        at,
        at,
        after,
        limit + 1,
      )
      .toArray()
      .map(
        (row): ApiLearnedItem => ({
          type: "memory",
          id: row.id,
          botId: input.botId,
          scope: row.scope as ApiMemoryScope,
          text: row.text,
          at: row.created_at,
          sessionId: row.source_session_id,
          sessionTitle: row.session_title,
        }),
      );
    const currentSoul = this.hub.getBot(input.botId)?.soul ?? null;
    const souls = this.sql
      .exec<SoulRow>(
        `${SOUL_SELECT} WHERE c.bot_id = ? AND c.undone_at IS NULL
           AND (c.created_at < ? OR (c.created_at = ? AND c.id < ?))
         ORDER BY c.created_at DESC, c.id DESC LIMIT ?`,
        input.botId,
        at,
        at,
        after,
        limit + 1,
      )
      .toArray()
      .map((row) => this.#toLearnedSoul(row, currentSoul));
    const page = pageOf(newestFirst<ApiLearnedItem>([...memories, ...souls], (i) => i.at), limit, (item) => ({
      at: item.at,
      id: item.id,
    }));
    return { items: page.rows, nextCursor: page.nextCursor };
  }

  /**
   * Applies a bot's change to its own soul. The only thing this can write is the
   * soul text: permissions, connector policy, limits and the fixed rules are
   * stored elsewhere and are not reachable from here.
   */
  applySoulChange(input: {
    botId: string;
    sessionId: string;
    runId: string;
    callId: string;
    soul: string;
    /** Hash of the soul this draft was based on, recorded by the run. */
    baseHash: string;
  }): DeckResult<SoulChange & { replayed: boolean }> {
    return this.tx(() => {
      // Some providers reuse call ids in a run, so a replay is the same edit of the same soul.
      const replay = this.sql
        .exec<SoulRow>(
          "SELECT * FROM soul_changes WHERE run_id = ? AND call_id = ? AND soul = ?",
          input.runId,
          input.callId,
          input.soul,
        )
        .toArray()
        .find((row) => soulHash(row.previous_soul) === input.baseHash);
      if (replay) {
        return { ok: true as const, value: { ...this.#soulResult(replay.id), replayed: true } };
      }
      const bot = this.hub.getBot(input.botId);
      if (!bot) {
        return { ok: false as const, code: "bot_not_found", message: "This bot no longer exists." };
      }
      if (!bot.autoMemory) {
        return {
          ok: false as const,
          code: "soul_learning_off",
          message: "Automatic memory is off for this bot, so it may not change its own soul.",
        };
      }
      if (soulHash(bot.soul) !== input.baseHash) {
        return {
          ok: false as const,
          code: "soul_stale",
          message: "My soul changed after this was drafted, so nothing was saved.",
        };
      }
      const filtered = filterMemoryText(input.soul);
      if (!filtered.allowed) {
        return {
          ok: false as const,
          code: "soul_secret",
          message: `Soul text was rejected: ${filtered.reason ?? "sensitive content"}.`,
        };
      }
      const { soul, soulVersion } = this.hub.updateBot(input.botId, { soul: input.soul });
      const id = newId("soul_");
      this.sql.exec(
        `INSERT INTO soul_changes
           (id, bot_id, session_id, run_id, call_id, previous_soul, soul, soul_version, created_at,
            undone_at, undone_version)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, NULL)`,
        id,
        input.botId,
        input.sessionId,
        input.runId,
        input.callId,
        bot.soul,
        soul,
        soulVersion,
        this.now(),
      );
      return {
        ok: true as const,
        value: { ...this.#soulResult(id), replayed: false },
      };
    });
  }

  /** Puts back the exact previous soul, but only over the change being undone. */
  undoSoulChange(botId: string, id: string): DeckResult<SoulChange> {
    return this.tx(() => {
      const change = this.#soulChange("c.id = ?", id);
      if (!change || change.botId !== botId) {
        return {
          ok: false as const,
          code: "soul_change_not_found",
          message: "That change no longer exists.",
        };
      }
      if (change.undoneAt !== null) return { ok: true as const, value: this.#soulResult(id) };
      if (!change.canUndo) {
        return {
          ok: false as const,
          code: "soul_change_superseded",
          message: "The soul was changed again since then.",
        };
      }
      const now = this.now();
      this.sql.exec(
        "UPDATE bots SET soul = ?, soul_version = soul_version + 1, updated_at = ? WHERE id = ?",
        change.previousSoul,
        now,
        botId,
      );
      this.sql.exec(
        `UPDATE soul_changes SET undone_at = ?,
           undone_version = (SELECT soul_version FROM bots WHERE id = bot_id) WHERE id = ?`,
        now,
        id,
      );
      return { ok: true as const, value: this.#soulResult(id) };
    });
  }
}

/** Same order as the SQL pages: newest first, then by id in code-unit order. */
function newestFirst<T extends { id: string }>(items: T[], at: (item: T) => number): T[] {
  return items.sort((a, b) => at(b) - at(a) || (a.id < b.id ? 1 : a.id > b.id ? -1 : 0));
}
