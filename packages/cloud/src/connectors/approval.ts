import { defineSignal } from "@earendil-works/pi-durable";
import { obj, oneOf } from "@earendil-works/pi-schema";
import type { ApiApproval, ApiApprovalDecision } from "@tinybots/protocol";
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
  const soul = record.kind === "soul";
  return {
    id: record.id,
    ...(soul ? { kind: "soul" as const } : {}),
    runId: record.runId,
    botId: record.botId,
    sessionId: record.sessionId ?? "",
    connectorId: record.connectorId ?? record.machineId,
    connectorName: record.connectorName ?? (soul ? "Soul" : "Connector"),
    connectorHost: record.connectorHost ?? "",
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

function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== "object") {
    return JSON.stringify(value) ?? "null";
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => canonicalJson(item)).join(",")}]`;
  }
  const record = value as Record<string, unknown>;
  const keys = Object.keys(record)
    .filter((key) => record[key] !== undefined)
    .sort();
  return `{${keys
    .map((key) => `${JSON.stringify(key)}:${canonicalJson(record[key])}`)
    .join(",")}}`;
}

/** True only when the approved arguments JSON matches the arguments being run. */
export function approvalArgumentsMatch(
  approvedJson: string | null,
  actual: Record<string, unknown>,
): boolean {
  if (approvedJson === null) return false;
  let approved: unknown;
  try {
    approved = JSON.parse(approvedJson);
  } catch {
    return false;
  }
  if (!approved || typeof approved !== "object" || Array.isArray(approved)) {
    return false;
  }
  try {
    return canonicalJson(approved) === canonicalJson(actual);
  } catch {
    return false;
  }
}
