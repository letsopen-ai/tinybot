import { defineSignal } from "@earendil-works/pi-durable";
import { obj, oneOf } from "@earendil-works/pi-schema";
import type { ApiApproval, ApiApprovalDecision } from "@tinybot/protocol";
import type { ApprovalRecord } from "../hub/store";

export const APPROVAL_TTL_MS = 24 * 60 * 60 * 1000;

export const ApprovalSignal = defineSignal({
  name: "tinybot.approval",
  version: 1,
  schema: obj({
    decision: oneOf(["allow_once", "always_allow", "deny"] as const),
  }),
});

export function parseApprovalArguments(json: string | null): Record<string, unknown> {
  if (!json) return {};
  try {
    const parsed: unknown = JSON.parse(json);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : {};
  } catch {
    return {};
  }
}

export function toApiApproval(record: ApprovalRecord): ApiApproval {
  return {
    id: record.id,
    runId: record.runId,
    botId: record.botId,
    sessionId: record.sessionId ?? "",
    connectorId: record.connectorId ?? record.machineId,
    connectorName: record.connectorName ?? "Connector",
    toolName: record.toolName,
    arguments: parseApprovalArguments(record.argumentsJson),
    argsSummary: record.argsSummary,
    status: record.status,
    decision: record.decision,
    createdAt: record.createdAt,
    expiresAt: record.expiresAt ?? record.createdAt + APPROVAL_TTL_MS,
    resolvedAt: record.resolvedAt,
  };
}

export function isApprovalDecision(value: unknown): value is ApiApprovalDecision {
  return value === "allow_once" || value === "always_allow" || value === "deny";
}
