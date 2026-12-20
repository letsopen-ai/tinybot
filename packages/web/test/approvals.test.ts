import { describe, expect, it } from "vitest";
import type { ApiApproval } from "@tinybots/protocol";
import {
  isWaitingApproval,
  sessionAwaitingApproval,
  sessionsAwaitingApproval,
  waitingApproval,
  waitingApprovalForRun,
  waitingApprovals,
} from "../src/lib/approvals";

const NOW = 1_800_000_000_000;

function approval(overrides: Partial<ApiApproval> = {}): ApiApproval {
  return {
    id: "apr_1",
    runId: "run_1",
    botId: "bot_1",
    sessionId: "sess_1",
    connectorId: "conn_1",
    connectorName: "Docs search",
    connectorHost: "mcp.example.test",
    toolName: "search",
    arguments: {},
    argsSummary: "{}",
    status: "pending",
    decision: null,
    createdAt: NOW - 1_000,
    expiresAt: NOW + 60_000,
    resolvedAt: null,
    ...overrides,
  };
}

describe("approval waiting state", () => {
  it("counts only pending approvals before their deadline", () => {
    const pending = approval();
    expect(isWaitingApproval(pending, NOW)).toBe(true);
    expect(isWaitingApproval(approval({ status: "approved" }), NOW)).toBe(false);
    expect(isWaitingApproval(approval({ status: "denied" }), NOW)).toBe(false);
    expect(isWaitingApproval(approval({ status: "expired" }), NOW)).toBe(false);
    expect(isWaitingApproval(approval({ status: "cancelled" }), NOW)).toBe(false);
    expect(isWaitingApproval(approval({ expiresAt: NOW }), NOW)).toBe(false);

    const list = [
      pending,
      approval({ id: "apr_old", expiresAt: NOW - 1 }),
      approval({ id: "apr_done", status: "approved" }),
    ];
    expect(waitingApprovals(list, NOW).map((item) => item.id)).toEqual(["apr_1"]);
    expect(waitingApproval(list, NOW)?.id).toBe("apr_1");
    expect(waitingApproval([], NOW)).toBeNull();
    expect(waitingApproval(undefined, NOW)).toBeNull();
    expect(waitingApprovalForRun(list, "run_1", NOW)?.id).toBe("apr_1");
    expect(waitingApprovalForRun(list, "run_other", NOW)).toBeNull();
  });

  it("keeps each session's waiting state separate and only for its own bot", () => {
    const sessions = [
      { id: "sess_1", botId: "bot_1", approvals: [approval()] },
      { id: "sess_2", botId: "bot_1", approvals: [approval({ id: "apr_2", sessionId: "sess_2" })] },
      { id: "sess_3", botId: "bot_1", approvals: [approval({ id: "apr_3", status: "denied" })] },
      { id: "sess_4", botId: "bot_2", approvals: [approval({ id: "apr_4", botId: "bot_2" })] },
    ];
    expect(sessionAwaitingApproval(sessions[0]!, NOW)).toBe(true);
    expect(sessionAwaitingApproval(sessions[2]!, NOW)).toBe(false);
    expect([...sessionsAwaitingApproval(sessions, "bot_1", NOW)]).toEqual(["sess_1", "sess_2"]);
    expect([...sessionsAwaitingApproval(sessions, "bot_2", NOW)]).toEqual(["sess_4"]);
    expect([...sessionsAwaitingApproval(sessions, "bot_3", NOW)]).toEqual([]);
  });
});
