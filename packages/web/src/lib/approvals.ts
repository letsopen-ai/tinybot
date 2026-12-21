import type { ApiApproval } from "@tinybots/protocol";
import type { Session } from "./api";

/**
 * True while an approval still waits for the owner: the Hub says pending and
 * the deadline has not passed. A run that is stopped, answered, expired or
 * replaced therefore stops counting without waiting for a timer.
 */
export function isWaitingApproval(approval: ApiApproval, now = Date.now()): boolean {
  return approval.status === "pending" && approval.expiresAt > now;
}

/** The pending approvals of one session, oldest first. */
export function waitingApprovals(
  approvals: ApiApproval[] | undefined,
  now = Date.now(),
): ApiApproval[] {
  if (!approvals || approvals.length === 0) return [];
  return approvals.filter((approval) => isWaitingApproval(approval, now));
}

/** The first approval a session is waiting on, if any. */
export function waitingApproval(
  approvals: ApiApproval[] | undefined,
  now = Date.now(),
): ApiApproval | null {
  return waitingApprovals(approvals, now)[0] ?? null;
}

/** The waiting approval that belongs to one run, if any. */
export function waitingApprovalForRun(
  approvals: ApiApproval[] | undefined,
  runId: string,
  now = Date.now(),
): ApiApproval | null {
  return waitingApprovals(approvals, now).find((approval) => approval.runId === runId) ?? null;
}

/** True while this session is waiting for the owner to answer an approval. */
export function sessionAwaitingApproval(
  session: Pick<Session, "approvals">,
  now = Date.now(),
): boolean {
  return waitingApproval(session.approvals, now) !== null;
}

/**
 * Ids of a bot's sessions that are waiting for the owner, so the sidebar can
 * mark each session separately even when another session is open.
 */
export function sessionsAwaitingApproval(
  sessions: ReadonlyArray<Pick<Session, "id" | "botId" | "approvals">>,
  botId: string,
  now = Date.now(),
): Set<string> {
  const waiting = new Set<string>();
  for (const session of sessions) {
    if (session.botId !== botId) continue;
    if (sessionAwaitingApproval(session, now)) waiting.add(session.id);
  }
  return waiting;
}
