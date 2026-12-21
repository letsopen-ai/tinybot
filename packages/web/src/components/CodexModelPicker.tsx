import { useEffect, useState } from "react";
import type { ApiCodexModelCatalog } from "@tinybots/protocol";
import { Button } from "@/components/ui/button";
import { CHATGPT_DEFAULT_MODEL } from "@/lib/api";
import { Icon } from "./Icon";

export interface CodexModelPickerProps {
  catalog: ApiCodexModelCatalog | null;
  /** Currently saved model on the ChatGPT connection. */
  currentModelId?: string;
  /** Resolves to null on success, or a readable error message. */
  onSave: (modelId: string) => Promise<string | null>;
}

/** Codex model selector shared by the live and static connection screens. */
export function CodexModelPicker({
  catalog,
  currentModelId,
  onSave,
}: CodexModelPickerProps) {
  const savedModelId = currentModelId?.trim() || catalog?.defaultModelId || CHATGPT_DEFAULT_MODEL;
  const [selected, setSelected] = useState(savedModelId);
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState("");

  useEffect(() => {
    setSelected(savedModelId);
  }, [savedModelId]);

  const models = (catalog?.models ?? [])
    .slice()
    .sort((a, b) => a.priority - b.priority);
  const savedModel = models.find((model) => model.id === savedModelId);
  const savedLabel = savedModel?.displayName ?? savedModelId;
  const selectedModel = models.find((model) => model.id === selected);
  const selectedLabel = selectedModel?.displayName ?? selected;

  async function save(): Promise<void> {
    if (!selected) return;
    setSaving(true);
    setMessage("");
    const failure = await onSave(selected);
    setSaving(false);
    setMessage(failure ?? `Saved ${selectedLabel}.`);
  }

  return (
    <section className="modelPicker" aria-label="Codex model">
      <div className="modelPickerHead">
        <div>
          <small>Codex model</small>
          <b>Model for ChatGPT</b>
        </div>
        <span className="modelCurrent" title={savedModelId}>
          {savedLabel}
        </span>
      </div>
      <p className="modelHelp">
        Choose which Codex model new and existing chats use on this connection. The current
        selection is <b>{savedModelId}</b>.
      </p>
      {catalog ? (
        <>
          <div className="modelList" role="group" aria-label="Available Codex models">
            {models.map((model) => {
              const active = selected === model.id;
              return (
                <button
                  type="button"
                  key={model.id}
                  className={`modelOption${active ? " selected" : ""}`}
                  aria-pressed={active}
                  onClick={() => {
                    setSelected(model.id);
                    setMessage("");
                  }}
                >
                  <span className="grow">
                    <b>{model.displayName}</b>
                    <small>{model.description}</small>
                  </span>
                  {active ? <Icon name="check" size={18} /> : null}
                </button>
              );
            })}
          </div>
          <small className="modelSource">
            {catalog.source === "live"
              ? "Live list from ChatGPT."
              : catalog.message ?? "Showing built-in models."}
          </small>
          {message ? (
            <p className="modelMessage" role="status">
              {message}
            </p>
          ) : null}
          <Button
            className="pill primary wide"
            onPress={() => void save()}
            isDisabled={saving || !selected}
          >
            {saving ? "Saving model…" : "Save model"}
          </Button>
        </>
      ) : (
        <p className="modelHelp">Loading ChatGPT models…</p>
      )}
    </section>
  );
}
