import type { ApiMemory } from "@tinybots/protocol";
import type { FrozenBrokerPrefix } from "../broker/model";
import type { FrozenConnectorPrefix } from "../connectors/model";
import {
  formatNewMemoryContext,
  formatRuntimeContextHeader,
} from "./system-prompt";

export const CONVERSATION_PREFIX_VERSION = 1;

/**
 * Persisted immutable prefix for one Hub session/conversation. Built on the
 * first run of that conversation and reused verbatim (same leading system
 * prompt, same model-facing tools in the same order) for its whole lifetime.
 * Runtime/volatile state never rewrites this object; it arrives as appended
 * context notes and the memory/tool keys only track what was already injected.
 */
export interface FrozenConversationPrefix {
  version: number;
  instructions: string;
  broker: FrozenBrokerPrefix;
  connectors: FrozenConnectorPrefix;
  toolOrder: string[];
  memoryEnabled: boolean;
  supportsImages: boolean;
  initialMemoryKeys: string[];
  injectedMemoryKeys: string[];
  /** Last base runtime-context note body (date, status, notes, routine). */
  lastBaseNote: string | null;
  /** Last emitted context note, for observability/tests. */
  lastContextNote: string | null;
  /** Tool call ids whose bulky results were deliberately cleared in batches. */
  clearedToolResultIds: string[];
}

export function memorySnapshotKey(
  memory: Pick<ApiMemory, "id"> & { updatedAt?: number; createdAt?: number },
): string {
  return `${memory.id}:${memory.updatedAt ?? memory.createdAt ?? 0}`;
}

export function composeRuntimeContextNote(
  baseBody: string | null,
  newMemories: readonly ApiMemory[],
): string | null {
  const sections: string[] = [];
  const header = formatRuntimeContextHeader();
  if (baseBody) sections.push(`${header}\n${baseBody}`);
  if (newMemories.length > 0) {
    const memoryBlock = formatNewMemoryContext(newMemories);
    if (sections.length === 0) sections.push(header);
    sections.push(memoryBlock);
  }
  return sections.length > 0 ? sections.join("\n\n") : null;
}

export function isValidFrozenPrefix(value: unknown): value is FrozenConversationPrefix {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const prefix = value as Partial<FrozenConversationPrefix>;
  return (
    prefix.version === CONVERSATION_PREFIX_VERSION &&
    typeof prefix.instructions === "string" &&
    Array.isArray(prefix.toolOrder) &&
    !!prefix.broker &&
    typeof prefix.broker === "object" &&
    Array.isArray(prefix.broker.specs) &&
    !!prefix.connectors &&
    typeof prefix.connectors === "object" &&
    Array.isArray(prefix.connectors.specs) &&
    Array.isArray(prefix.injectedMemoryKeys)
  );
}
