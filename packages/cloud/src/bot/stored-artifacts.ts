import type { ArtifactKind, ReplyArtifact } from "@tinybots/protocol";

/** Content of ```artifact and ```mermaid blocks, kept out of bot_messages. */
export const STORED_ARTIFACT_LIMITS = {
  maxPerSession: 200,
  maxBytesPerBot: 25 * 1024 * 1024,
};
export type StoredArtifactLimits = typeof STORED_ARTIFACT_LIMITS;

export interface StoredArtifact extends ReplyArtifact {
  sessionId: string;
  messageId: string;
  createdAt: number;
}

export function ensureArtifactSchema(sql: SqlStorage): void {
  sql.exec(`
    CREATE TABLE IF NOT EXISTS bot_artifacts (
      id TEXT PRIMARY KEY,
      session_id TEXT NOT NULL,
      message_id TEXT NOT NULL,
      kind TEXT NOT NULL,
      title TEXT NOT NULL,
      content TEXT NOT NULL,
      byte_length INTEGER NOT NULL,
      created_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_bot_artifacts_session
      ON bot_artifacts (session_id, created_at ASC);
  `);
}

/** Stores one reply's artifacts, then drops the oldest ones past the limits. */
export function saveArtifacts(
  sql: SqlStorage,
  input: {
    sessionId: string;
    messageId: string;
    createdAt: number;
    artifacts: readonly ReplyArtifact[];
  },
  limits: StoredArtifactLimits = STORED_ARTIFACT_LIMITS,
): void {
  if (input.artifacts.length === 0) return;
  const encoder = new TextEncoder();
  for (const artifact of input.artifacts) {
    sql.exec(
      `INSERT INTO bot_artifacts
         (id, session_id, message_id, kind, title, content, byte_length, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      artifact.id,
      input.sessionId,
      input.messageId,
      artifact.kind,
      artifact.title,
      artifact.content,
      encoder.encode(artifact.content).length,
      input.createdAt,
    );
  }
  sql.exec(
    `DELETE FROM bot_artifacts WHERE id IN (
       SELECT id FROM bot_artifacts WHERE session_id = ?
       ORDER BY created_at DESC, rowid DESC LIMIT -1 OFFSET ?)`,
    input.sessionId,
    limits.maxPerSession,
  );
  sql.exec(
    `DELETE FROM bot_artifacts WHERE id IN (
       SELECT id FROM (
         SELECT id, SUM(byte_length) OVER (ORDER BY created_at DESC, rowid DESC) AS total
         FROM bot_artifacts)
       WHERE total > ?)`,
    limits.maxBytesPerBot,
  );
}

export function readArtifact(sql: SqlStorage, id: string): StoredArtifact | null {
  const row = sql
    .exec<{
      id: string;
      session_id: string;
      message_id: string;
      kind: string;
      title: string;
      content: string;
      created_at: number;
    }>("SELECT * FROM bot_artifacts WHERE id = ? LIMIT 1", id)
    .toArray()[0];
  if (!row) return null;
  return {
    id: row.id,
    sessionId: row.session_id,
    messageId: row.message_id,
    kind: row.kind as ArtifactKind,
    title: row.title,
    content: row.content,
    createdAt: row.created_at,
  };
}
