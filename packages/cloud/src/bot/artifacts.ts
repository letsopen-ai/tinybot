import { utf8ByteLength } from "../hub/capabilities";

/** Bounded in-memory artifacts for one run; never persisted in DO SQLite. */
export const MAX_ARTIFACTS_PER_RUN = 32;
export const MAX_ARTIFACT_BYTES_PER_RUN = 4 * 1024 * 1024;
export const MAX_ARTIFACT_READ_BYTES = 8 * 1024;
export const DEFAULT_ARTIFACT_READ_BYTES = 4 * 1024;

export interface CachedRunArtifact {
  id: string;
  runId: string;
  sessionId: string;
  text: string;
  bytes: number;
  source: "computer" | "connector";
  sourceLabel: string;
  createdAt: number;
}

export interface RegisterRunArtifactInput {
  runId: string;
  sessionId: string;
  text: string;
  source: "computer" | "connector";
  sourceLabel: string;
}

export type RegisterRunArtifactResult =
  | { ok: true; artifact: CachedRunArtifact }
  | { ok: false; error: string };

export interface ArtifactSlice {
  text: string;
  totalBytes: number;
  start: number;
  end: number;
  nextOffset: number | null;
}

const encoder = new TextEncoder();
const decoder = new TextDecoder("utf-8", { fatal: false });

/** UTF-8-safe bounded slice. Offsets and limits are bytes. */
export function sliceArtifactBytes(
  text: string,
  offset: number,
  limit: number,
): ArtifactSlice {
  const bytes = encoder.encode(text);
  const totalBytes = bytes.length;
  const safeLimit = Math.max(1, Math.floor(limit));
  let start = Math.min(totalBytes, Math.max(0, Math.floor(offset)));
  // Never begin inside a UTF-8 continuation sequence.
  while (start < totalBytes && (bytes[start]! & 0xc0) === 0x80) start += 1;
  let end = Math.min(totalBytes, start + safeLimit);
  // Do not cut a multi-byte code point in half.
  while (end > start && end < totalBytes && (bytes[end]! & 0xc0) === 0x80) end -= 1;
  const sliced = decoder.decode(bytes.slice(start, end));
  return {
    text: sliced,
    totalBytes,
    start,
    end,
    nextOffset: end < totalBytes ? end : null,
  };
}

/**
 * Run-scoped artifact cache patterned after RunImageCache: memory only, bounded
 * by both count and total bytes, and cleared when the run/session ends.
 */
export class RunArtifactCache {
  readonly #runs = new Map<string, Map<string, CachedRunArtifact>>();
  readonly #maxArtifacts: number;
  readonly #maxBytes: number;

  constructor(options: { maxArtifacts?: number; maxBytes?: number } = {}) {
    this.#maxArtifacts = Math.max(1, options.maxArtifacts ?? MAX_ARTIFACTS_PER_RUN);
    this.#maxBytes = Math.max(1, options.maxBytes ?? MAX_ARTIFACT_BYTES_PER_RUN);
  }

  add(input: RegisterRunArtifactInput): RegisterRunArtifactResult {
    const bytes = utf8ByteLength(input.text);
    if (bytes > this.#maxBytes) {
      return { ok: false, error: "The artifact is larger than this run's artifact budget." };
    }
    const artifact: CachedRunArtifact = {
      id: `art_${crypto.randomUUID()}`,
      runId: input.runId,
      sessionId: input.sessionId,
      text: input.text,
      bytes,
      source: input.source,
      sourceLabel: input.sourceLabel,
      createdAt: Date.now(),
    };
    let artifacts = this.#runs.get(input.runId);
    if (!artifacts) {
      artifacts = new Map();
      this.#runs.set(input.runId, artifacts);
    }
    artifacts.set(artifact.id, artifact);
    const totalBytes = () => {
      let total = 0;
      for (const cached of artifacts!.values()) total += cached.bytes;
      return total;
    };
    while (
      artifacts.size > this.#maxArtifacts ||
      (artifacts.size > 0 && totalBytes() > this.#maxBytes)
    ) {
      const oldest = artifacts.keys().next().value as string | undefined;
      if (oldest === undefined) break;
      artifacts.delete(oldest);
    }
    return { ok: true, artifact };
  }

  get(runId: string, id: string, sessionId: string): CachedRunArtifact | null {
    const artifact = this.#runs.get(runId)?.get(id) ?? null;
    if (!artifact || artifact.sessionId !== sessionId) return null;
    return artifact;
  }

  stats(runId: string): { count: number; bytes: number } {
    const artifacts = this.#runs.get(runId);
    if (!artifacts) return { count: 0, bytes: 0 };
    let bytes = 0;
    for (const artifact of artifacts.values()) bytes += artifact.bytes;
    return { count: artifacts.size, bytes };
  }

  clearRun(runId: string): void {
    this.#runs.delete(runId);
  }

  clearSession(sessionId: string): void {
    for (const [runId, artifacts] of this.#runs) {
      for (const [id, artifact] of artifacts) {
        if (artifact.sessionId === sessionId) artifacts.delete(id);
      }
      if (artifacts.size === 0) this.#runs.delete(runId);
    }
  }
}
