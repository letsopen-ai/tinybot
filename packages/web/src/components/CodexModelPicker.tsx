import { useEffect, useState } from "react";
import type { ApiCodexModelCatalog } from "@tinybots/protocol";
import { Button } from "@/components/ui/button";
import { Icon } from "./Icon";

export interface CodexModelPickerProps {
  catalog: ApiCodexModelCatalog | null;
  /** Currently saved model on the ChatGPT connection. */
  currentModelId?: string;
  /** Live catalog error, shown instead of any built-in model list. */
  error?: string | null;
  /** True while the live catalog request is in flight. */
  loading?: boolean;
  /** Re-fetches the live catalog after an error. */
  onRetry?: () => void;
  /** Resolves to null on success, or a readable error message. */
  onSave: (modelId: string) => Promise<string | null>;
}

/** Codex model selector shared by the live and static connection screens. */
export function CodexModelPicker({
  catalog,
  currentModelId,
  error = null,
  loading = false,
  onRetry,
  onSave,
}: CodexModelPickerProps) {
  const savedModelId =
    currentModelId?.trim() || catalog?.defaultModelId?.trim() || "";
  const [selected, setSelected] = useState(savedModelId);
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState("");

  useEffect(() => {
    setSelected(savedModelId);
  }, [savedModelId]);

  const catalogModels = (catalog?.models ?? [])
    .slice()
    .sort((a, b) => a.priority - b.priority);
  const savedInCatalog = catalogModels.some((model) => model.id === savedModelId);
  const hasMissingSavedModel = Boolean(savedModelId) && !savedInCatalog;
  const models = !hasMissingSavedModel
    ? catalogModels
    : [
        {
          id: savedModelId,
          displayName: savedModelId,
          description:
            "Saved on this connection. Not in the current Codex list; choose an available model to replace it.",
          priority: Number.MIN_SAFE_INTEGER,
        },
        ...catalogModels,
      ];
  const selectedInCatalog = catalogModels.some((model) => model.id === selected);
  const savedModel = catalogModels.find((model) => model.id === savedModelId);
  const savedLabel = savedModel?.displayName ?? savedModelId;
  const selectedModel = models.find((model) => model.id === selected);
  const selectedLabel = selectedModel?.displayName ?? selected;

  async function save(): Promise<void> {
    if (!selected || !selectedInCatalog) return;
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
          {savedLabel || "No model selected"}
        </span>
      </div>
      <p className="modelHelp">
        {savedModelId ? (
          <>
            Choose which Codex model new and existing chats use on this connection. The current
            selection is <b>{savedModelId}</b>.
          </>
        ) : (
          "Choose which Codex model new and existing chats use on this connection."
        )}
      </p>
      {error ? (
        <div className="notice modelError" role="alert">
          <span>{error}</span>
          <Button
            className="pill primary wide"
            onPress={() => onRetry?.()}
            isDisabled={loading || !onRetry}
          >
            {loading ? "Retrying…" : "Retry"}
          </Button>
        </div>
      ) : catalog ? (
        <>
          {hasMissingSavedModel ? (
            <p className="modelWarning" role="status">
              Saved model <b>{savedModelId}</b> is not in the current Codex list. Choose an
              available model to replace it.
            </p>
          ) : null}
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
          <small className="modelSource">Live list from ChatGPT.</small>
          {message ? (
            <p className="modelMessage" role="status">
              {message}
            </p>
          ) : null}
          <Button
            className="pill primary wide"
            onPress={() => void save()}
            isDisabled={saving || !selected || !selectedInCatalog}
          >
            {saving ? "Saving model…" : "Save model"}
          </Button>
        </>
      ) : (
        <p className="modelHelp">{loading ? "Loading ChatGPT models…" : "ChatGPT models have not loaded."}</p>
      )}
    </section>
  );
}
