/**
 * Shared memory API types. Worker-free so both the cloud Worker and web app
 * can import them from `@tinybots/protocol`.
 */

export const API_MEMORY_SCOPES = ["bot", "global"] as const;
export type ApiMemoryScope = (typeof API_MEMORY_SCOPES)[number];

export const API_MEMORY_KINDS = ["preference", "fact", "convention"] as const;
export type ApiMemoryKind = (typeof API_MEMORY_KINDS)[number];

export const API_MEMORY_ACTIONS = [
  "saved",
  "replaced",
  "forgotten",
  "restored",
] as const;
export type ApiMemoryAction = (typeof API_MEMORY_ACTIONS)[number];

export interface ApiMemory {
  id: string;
  botId: string | null;
  scope: ApiMemoryScope;
  kind: ApiMemoryKind;
  text: string;
  /** The chat it was learned in, when known. */
  sourceSessionId: string | null;
  /** The run that saved it, when known. */
  sourceRunId?: string | null;
  /** Who wrote it. Null for older notes where that was never recorded. */
  author?: "bot" | "owner" | null;
  /** The bot that saved it, when `author` is "bot". */
  authorBotId?: string | null;
  createdAt: number;
  updatedAt: number;
}

/** A trusted memory change receipt, stored in the bot event stream and history. */
export interface ApiMemoryReceipt {
  sessionId: string;
  runId: string;
  messageId?: string;
  action: ApiMemoryAction;
  memory: ApiMemory;
  replaced?: ApiMemory;
  at?: number;
}

export interface ApiCreateMemoryRequest {
  text: string;
  kind: ApiMemoryKind;
  scope: ApiMemoryScope;
}

export interface ApiUpdateMemoryRequest {
  text: string;
}
