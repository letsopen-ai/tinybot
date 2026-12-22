import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { useAppState, useAppStore } from "@/lib/AppContext";
import type { MemoryItem } from "@/lib/api";
import { cn } from "@/lib/utils";

type MemoryKind = "preference" | "fact" | "convention";

const KINDS: readonly MemoryKind[] = ["preference", "fact", "convention"];

/**
 * Owner-wide memories keep the legacy `ownerBotId: null` global scope. Bot
 * memories stay private to one bot; the server contract never changes.
 */
export function isGlobalMemory(memory: MemoryItem): boolean {
  return memory.scope === "global" || (memory.scope !== "bot" && memory.ownerBotId === null);
}

export function sharedMemoryCount(memories: readonly MemoryItem[]): number {
  return memories.filter((memory) => !memory.deleted && isGlobalMemory(memory)).length;
}

/** One memory row with inline edit, delete and restore. */
export function MemoryRow({
  memory,
  scopeLabel,
}: {
  memory: MemoryItem;
  scopeLabel: string;
}) {
  const store = useAppStore();
  const [editing, setEditing] = useState(false);
  const [text, setText] = useState(memory.text);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!editing) setText(memory.text);
  }, [editing, memory.text]);

  async function save(): Promise<void> {
    setBusy(true);
    const ok = await Promise.resolve(store.editMemory(memory.id, text));
    setBusy(false);
    if (!ok) {
      setError("Keep it short and free of secrets.");
      return;
    }
    setError("");
    setEditing(false);
  }

  return (
    <li className={cn("sharedMemoryRow", memory.deleted && "deleted")}>
      <div className="sharedMemoryMeta">
        <span className="sharedMemoryKind">{memory.kind ?? "fact"}</span>
        <span className="sharedMemoryScope">{memory.deleted ? "Removed" : scopeLabel}</span>
      </div>
      {editing ? (
        <>
          <textarea
            className="sharedMemoryEdit"
            aria-label="Memory text"
            rows={2}
            maxLength={300}
            value={text}
            onChange={(event) => setText(event.target.value)}
          />
          {error ? (
            <p className="sharedMemoryError" role="alert">
              {error}
            </p>
          ) : null}
          <div className="sharedMemoryActions">
            <button
              type="button"
              className="sharedMemoryAction primary"
              disabled={busy}
              onClick={() => void save()}
            >
              Save
            </button>
            <button
              type="button"
              className="sharedMemoryAction"
              onClick={() => {
                setText(memory.text);
                setError("");
                setEditing(false);
              }}
            >
              Cancel
            </button>
          </div>
        </>
      ) : (
        <>
          <b className="sharedMemoryText">{memory.text}</b>
          <div className="sharedMemoryActions">
            {memory.deleted ? (
              <button
                type="button"
                className="sharedMemoryAction"
                onClick={() => store.restoreMemory(memory.id)}
              >
                Restore
              </button>
            ) : (
              <>
                <button
                  type="button"
                  className="sharedMemoryAction"
                  onClick={() => setEditing(true)}
                >
                  Edit
                </button>
                <button
                  type="button"
                  className="sharedMemoryAction"
                  onClick={() => store.deleteMemory(memory.id)}
                >
                  Delete
                </button>
              </>
            )}
          </div>
        </>
      )}
    </li>
  );
}

/** Shared memory list and add form; every bot inherits these entries. */
export function SharedMemoryScreen() {
  const state = useAppState();
  const store = useAppStore();
  const [text, setText] = useState("");
  const [kind, setKind] = useState<MemoryKind>("fact");
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    store.loadMemories();
  }, [store]);

  const shared = state.memories
    .filter(isGlobalMemory)
    .slice()
    .sort((a, b) => a.createdAt - b.createdAt);

  async function add(): Promise<void> {
    if (!text.trim()) return;
    setBusy(true);
    const failure = await Promise.resolve(
      store.addMemory({ text, kind, scope: "global" }),
    );
    setBusy(false);
    if (failure) {
      setMessage(failure);
      return;
    }
    setText("");
    setMessage("Shared memory saved.");
  }

  if (state.memoriesAvailable === false) {
    return (
      <section className="botsPage sharedMemory" aria-label="Shared memory">
        <p className="botsEmpty">Memory is not available on this server yet.</p>
      </section>
    );
  }

  return (
    <section className="botsPage sharedMemory" aria-label="Shared memory">
      <div className="sharedMemoryForm">
        <label className="sharedMemoryField">
          <span>Memory</span>
          <textarea
            aria-label="New shared memory"
            rows={2}
            maxLength={300}
            placeholder="One short sentence"
            value={text}
            onChange={(event) => setText(event.target.value)}
          />
        </label>
        <div className="sharedMemoryFormRow">
          <div className="choices" role="group" aria-label="Memory kind">
            {KINDS.map((option) => (
              <button
                type="button"
                key={option}
                className={`pill${kind === option ? " primary" : ""}`}
                aria-pressed={kind === option}
                onClick={() => setKind(option)}
              >
                {option}
              </button>
            ))}
          </div>
          <Button
            className="pill primary small"
            onPress={() => void add()}
            isDisabled={busy || !text.trim()}
          >
            Save memory
          </Button>
        </div>
        {message ? (
          <p className="sharedMemoryStatus" role="status">
            {message}
          </p>
        ) : null}
      </div>

      <h3 className="sharedMemoryTitle">
        Shared with all bots <small>{sharedMemoryCount(state.memories)}</small>
      </h3>
      {shared.length === 0 ? (
        <p className="botsEmpty">No shared memories yet.</p>
      ) : (
        <ul className="sharedMemoryList" aria-label="Shared memories">
          {shared.map((memory) => (
            <MemoryRow key={memory.id} memory={memory} scopeLabel="All bots" />
          ))}
        </ul>
      )}
    </section>
  );
}
