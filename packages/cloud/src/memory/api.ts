import type { ApiMemory, ApiMemoryAction, ApiMemoryReceipt } from "@tinybots/protocol";
import type { MemoryRecord } from "../hub/store";

export function toApiMemory(record: MemoryRecord): ApiMemory {
  return {
    id: record.id,
    botId: record.botId,
    scope: record.scope,
    kind: record.kind,
    text: record.text,
    sourceSessionId: record.sourceSessionId,
    sourceRunId: record.sourceRunId,
    author: record.author,
    authorBotId: record.authorBotId,
    createdAt: record.createdAt,
    updatedAt: record.updatedAt,
  };
}

export function memoryReceiptFromEvent(
  data: Record<string, unknown>,
  at: number,
): ApiMemoryReceipt | null {
  if (typeof data.sessionId !== "string" || typeof data.runId !== "string") return null;
  const action = data.action;
  if (
    action !== "saved" &&
    action !== "replaced" &&
    action !== "forgotten" &&
    action !== "restored"
  ) {
    return null;
  }
  const memory = data.memory as ApiMemory | undefined;
  if (!memory || typeof memory !== "object" || typeof memory.id !== "string") return null;
  return {
    sessionId: data.sessionId,
    runId: data.runId,
    ...(typeof data.messageId === "string" ? { messageId: data.messageId } : {}),
    action: action as ApiMemoryAction,
    memory,
    ...(data.replaced && typeof data.replaced === "object"
      ? { replaced: data.replaced as ApiMemory }
      : {}),
    at,
  };
}
