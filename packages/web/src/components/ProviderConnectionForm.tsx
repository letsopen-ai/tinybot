import { useEffect, useMemo, useState } from "react";
import {
  API_RECOMMENDED_MODELS,
  type ApiProviderCatalogKind,
  type ApiProviderModel,
  type ApiProviderModelCatalog,
} from "@tinybots/protocol";
import { Button } from "@/components/ui/button";
import { useAppStore } from "@/lib/AppContext";
import type { ModelConnection } from "@/lib/api";
import { Icon } from "./Icon";

function formatContext(tokens: number): string {
  if (tokens >= 1_000_000) {
    const value = tokens / 1_000_000;
    return `${Number.isInteger(value) ? value : value.toFixed(1)}M context`;
  }
  if (tokens >= 1_000) return `${Math.round(tokens / 1_000)}K context`;
  return `${tokens} context`;
}

function catalogErrorMessage(error: unknown, label: string): string {
  if (error instanceof Error && error.message.trim()) return error.message;
  return `Could not load the live ${label} model list. Try again.`;
}

/**
 * Shared API-key + model picker body for first-party key providers. Used by
 * both the live app and the static demo screens. The stored key is never read
 * back into the input or rendered anywhere. Model lists are fetched live; on
 * failure the picker shows an error with Retry instead of built-in models.
 */
export function ProviderKeyBody({
  connection,
  providerKind,
}: {
  connection: ModelConnection;
  providerKind: ApiProviderCatalogKind;
}) {
  const store = useAppStore();
  const connectionId = connection.id === "opencode" ? "opencode" : "openrouter";
  const recommendedId = API_RECOMMENDED_MODELS[providerKind];
  const savedModelId = (connection.config?.modelId ?? connection.model ?? "").trim();
  const [apiKey, setApiKey] = useState("");
  const [modelId, setModelId] = useState(savedModelId || recommendedId);
  const [search, setSearch] = useState("");
  const [models, setModels] = useState<ApiProviderModel[]>([]);
  const [loading, setLoading] = useState(true);
  const [catalogError, setCatalogError] = useState("");
  const [reloadToken, setReloadToken] = useState(0);
  const [result, setResult] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const searchable = providerKind === "openrouter";
  const label = providerKind === "opencode_go" ? "OpenCode Go" : "OpenRouter";

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setCatalogError("");
    setModels([]);
    Promise.resolve(store.loadProviderModels(connectionId))
      .then((catalog: ApiProviderModelCatalog) => {
        if (cancelled) return;
        const liveModels = Array.isArray(catalog.models) ? catalog.models : [];
        setModels(liveModels);
        setCatalogError("");
        setModelId((current) => {
          const trimmed = current.trim();
          const saved = (connection.config?.modelId ?? connection.model ?? "").trim();
          if (saved) return current;
          if (trimmed && liveModels.some((model) => model.id === trimmed)) return current;
          return catalog.defaultModelId || liveModels[0]?.id || "";
        });
      })
      .catch((err: unknown) => {
        if (cancelled) return;
        setModels([]);
        setCatalogError(catalogErrorMessage(err, label));
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [connectionId, providerKind, reloadToken, store, label, connection.config?.modelId, connection.model]);

  useEffect(() => {
    const saved = connection.config?.modelId ?? connection.model;
    if (saved && saved.trim()) setModelId(saved);
  }, [connection.config?.modelId, connection.model]);

  const filteredModels = useMemo(() => {
    const query = search.trim().toLowerCase();
    const matches = (model: ApiProviderModel) =>
      !query ||
      model.id.toLowerCase().includes(query) ||
      model.name.toLowerCase().includes(query) ||
      model.description.toLowerCase().includes(query);
    const live = models.filter(matches);
    if (savedModelId && !models.some((model) => model.id === savedModelId)) {
      const savedPlaceholder: ApiProviderModel = {
        id: savedModelId,
        name: savedModelId,
        displayName: savedModelId,
        description: "Saved on this connection. Not in the current live catalog.",
        contextWindow: 0,
        maxTokens: 0,
        input: ["text"],
        supportsTools: true,
        recommended: false,
        free: false,
      };
      if (matches(savedPlaceholder)) return [savedPlaceholder, ...live];
    }
    return live;
  }, [models, savedModelId, search]);

  const hasSecret = connection.hasSecret === true || connection.keyStored === true;
  const savedPlaceholderId =
    savedModelId && !models.some((model) => model.id === savedModelId) ? savedModelId : null;

  async function saveKey(): Promise<void> {
    setError("");
    setResult("");
    const trimmed = apiKey.trim();
    if (!trimmed) {
      setError(`Enter a ${label} API key.`);
      return;
    }
    if (!modelId.trim()) {
      setError("Choose a model.");
      return;
    }
    setBusy(true);
    const outcome = await Promise.resolve(
      store.saveProviderConnection(connectionId, { apiKey: trimmed, modelId: modelId.trim() }),
    );
    setBusy(false);
    if (!outcome.ok) {
      setError(outcome.message);
      return;
    }
    setApiKey("");
    setResult(outcome.message);
  }

  async function saveModel(): Promise<void> {
    setError("");
    setResult("");
    if (!modelId.trim()) {
      setError("Choose a model.");
      return;
    }
    setBusy(true);
    const outcome = await Promise.resolve(
      store.saveProviderConnection(connectionId, { modelId: modelId.trim() }),
    );
    setBusy(false);
    if (!outcome.ok) {
      setError(outcome.message);
      return;
    }
    setResult(outcome.message);
  }

  return (
    <>
      <p>
        {providerKind === "opencode_go"
          ? "Use your OpenCode Go subscription with an OpenAI-compatible endpoint. Task content goes to OpenCode Go."
          : "Use your OpenRouter account with any supported model. Task content goes to OpenRouter and the selected model provider."}
      </p>

      <div className="item">
        <small>Status</small>
        <b>{hasSecret ? "Configured · API key hidden" : "API key not configured"}</b>
        {connection.config?.modelId || connection.model ? (
          <small>Model: {connection.config?.modelId ?? connection.model}</small>
        ) : null}
      </div>

      <label>
        API key
        <input
          type="password"
          aria-label={`${label} API key`}
          value={apiKey}
          autoComplete="off"
          autoCapitalize="none"
          spellCheck={false}
          placeholder={hasSecret ? "Enter a new key to replace the stored key" : `Paste your ${label} API key`}
          onChange={(event) => setApiKey(event.target.value)}
        />
      </label>
      <small>
        {hasSecret
          ? "A key is stored encrypted. Leave blank and save the model to keep it."
          : "The key is stored encrypted and never shown again."}
      </small>

      <h3>Model</h3>
      {searchable ? (
        <label>
          Search models
          <input
            type="search"
            aria-label="Search models"
            value={search}
            placeholder="Search by name, provider or model ID"
            onChange={(event) => setSearch(event.target.value)}
          />
        </label>
      ) : null}
      {catalogError ? (
        <div className="notice providerModelError" role="alert">
          <span>{catalogError}</span>
          <Button
            className="pill primary wide"
            onPress={() => setReloadToken((token) => token + 1)}
            isDisabled={loading}
          >
            {loading ? "Retrying…" : "Retry"}
          </Button>
        </div>
      ) : loading && models.length === 0 ? (
        <small className="providerModelLoading" role="status">
          Loading live {label} models…
        </small>
      ) : (
        <div
          className="providerModelList"
          role="listbox"
          aria-label={`${label} models`}
        >
          {filteredModels.length === 0 ? (
            <small>
              {search.trim() ? `No models match “${search.trim()}”.` : "No chat models available."}
            </small>
          ) : (
            filteredModels.map((model) => {
              const selected = modelId === model.id;
              const isSavedPlaceholder = model.id === savedPlaceholderId;
              return (
                <button
                  type="button"
                  key={model.id}
                  role="option"
                  aria-selected={selected}
                  aria-label={`${model.name}${model.recommended ? ", Recommended" : ""}${model.free ? ", Free" : ""}${isSavedPlaceholder ? ", saved" : ""} (${model.id})`}
                  className={`row providerModelOption${selected ? " selected" : ""}`}
                  onClick={() => setModelId(model.id)}
                >
                  <span className="grow">
                    <b>
                      {model.name}
                      {model.recommended ? <span className="badge on">Recommended</span> : null}
                      {model.free ? <span className="badge free">Free</span> : null}
                    </b>
                    <small>
                      {isSavedPlaceholder
                        ? model.description
                        : `${model.id} · ${formatContext(model.contextWindow)}${model.supportsTools ? " · tools" : ""}${model.input.includes("image") ? " · vision" : ""}`}
                    </small>
                  </span>
                  {selected ? <Icon name="check" size={17} /> : null}
                </button>
              );
            })
          )}
        </div>
      )}

      {error ? (
        <p id="error" role="alert">
          {error}
        </p>
      ) : null}
      {result ? (
        <div className="notice" role="status">
          {result}
        </div>
      ) : null}
      <Button className="pill primary wide" onPress={() => void saveKey()} isDisabled={busy}>
        Save key
      </Button>
      <Button className="pill primary wide" onPress={() => void saveModel()} isDisabled={busy}>
        Save model
      </Button>
    </>
  );
}
