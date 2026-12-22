import { useEffect, useMemo, useRef, useState } from "react";
import type { ApiGatewayModel, ApiGatewayModelCatalog } from "@tinybots/protocol";
import { Button } from "@/components/ui/button";
import { Icon } from "./Icon";

function formatContext(tokens: number | undefined): string {
  if (!tokens || tokens <= 0) return "";
  if (tokens >= 1_000_000) {
    const value = tokens / 1_000_000;
    return `${Number.isInteger(value) ? value : value.toFixed(1)}M context`;
  }
  if (tokens >= 1_000) return `${Math.round(tokens / 1_000)}K context`;
  return `${tokens} context`;
}

function errorMessage(error: unknown, fallback: string): string {
  return error instanceof Error && error.message.trim() ? error.message : fallback;
}

export const AI_GATEWAY_BINDING_NOTICE =
  "Cloudflare AI Gateway needs the Worker AI binding. Configure an AI binding in Cloudflare.";

export interface GatewayCatalogFieldsProps {
  gatewayId: string;
  modelId: string;
  savedModelId: string;
  onGatewayIdChange: (gatewayId: string) => void;
  onModelIdChange: (modelId: string) => void;
  loadModels: () => Promise<ApiGatewayModelCatalog>;
  /** False when the Worker has no AI binding; then only the notice is shown. */
  available?: boolean;
  /** Operator-facing explanation shown when the AI binding is missing. */
  notice?: string;
}

/**
 * Manual Gateway ID entry plus the live Workers AI / public catalog model
 * picker for Cloudflare AI Gateway. Models load through the Worker AI binding
 * with no Cloudflare API token; failures show an error with Retry instead of a
 * hardcoded list. Without an AI binding the form is replaced by a clear notice.
 */
export function GatewayCatalogFields({
  gatewayId,
  modelId,
  savedModelId,
  onGatewayIdChange,
  onModelIdChange,
  loadModels,
  available = true,
  notice,
}: GatewayCatalogFieldsProps) {
  const [models, setModels] = useState<ApiGatewayModel[]>([]);
  const [modelsLoading, setModelsLoading] = useState(available);
  const [modelsError, setModelsError] = useState("");
  const [modelsReload, setModelsReload] = useState(0);
  const [search, setSearch] = useState("");
  const modelRequest = useRef(0);
  const latestModelId = useRef(modelId);
  const latestSavedModelId = useRef(savedModelId);
  latestModelId.current = modelId;
  latestSavedModelId.current = savedModelId;

  useEffect(() => {
    if (!available) {
      setModels([]);
      setModelsError("");
      setModelsLoading(false);
      return;
    }
    let cancelled = false;
    const requestId = ++modelRequest.current;
    const isCurrent = () => !cancelled && requestId === modelRequest.current;
    setModelsLoading(true);
    setModelsError("");
    void loadModels()
      .then((catalog) => {
        if (!isCurrent()) return;
        const liveModels = Array.isArray(catalog.models) ? catalog.models : [];
        setModels(liveModels);
        const saved = latestSavedModelId.current.trim();
        if (saved) return;
        const current = latestModelId.current.trim();
        // Preserve manual input typed while the live list was loading.
        if (current) return;
        const next = catalog.defaultModelId || liveModels[0]?.id || "";
        if (next) onModelIdChange(next);
      })
      .catch((error: unknown) => {
        if (!isCurrent()) return;
        setModels([]);
        setModelsError(
          errorMessage(error, "Could not load the live AI Gateway model list. Try again."),
        );
      })
      .finally(() => {
        if (isCurrent()) setModelsLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [available, loadModels, modelsReload]);

  const savedModelMissing =
    Boolean(savedModelId.trim()) && !models.some((model) => model.id === savedModelId.trim());
  const savedPlaceholderId = savedModelMissing ? savedModelId.trim() : null;
  const filteredModels = useMemo(() => {
    const query = search.trim().toLowerCase();
    const matches = (model: ApiGatewayModel) =>
      !query ||
      model.id.toLowerCase().includes(query) ||
      model.name.toLowerCase().includes(query) ||
      model.provider.toLowerCase().includes(query);
    const live = models.filter(matches);
    if (savedPlaceholderId) {
      const placeholder: ApiGatewayModel = {
        id: savedPlaceholderId,
        name: savedPlaceholderId,
        provider: "Saved",
        source: "catalog",
        recommended: false,
      };
      if (matches(placeholder)) return [placeholder, ...live];
    }
    return live;
  }, [models, savedPlaceholderId, search]);

  if (!available) {
    return (
      <div className="notice" role="status">
        {notice?.trim() || AI_GATEWAY_BINDING_NOTICE}
      </div>
    );
  }

  return (
    <>
      <section aria-label="AI Gateway ID">
        <label>
          Gateway ID
          <input
            aria-label="Gateway ID"
            value={gatewayId}
            placeholder="e.g. default"
            onChange={(event) => onGatewayIdChange(event.target.value)}
          />
        </label>
        <small>
          Enter the AI Gateway ID from your Cloudflare dashboard (for example default). It is
          saved on this connection.
        </small>
      </section>

      <section aria-label="AI Gateway model">
        <h3>Model</h3>
        <label>
          Model ID
          <input
            aria-label="Model ID"
            value={modelId}
            placeholder="provider/model or @cf/..."
            onChange={(event) => onModelIdChange(event.target.value)}
          />
        </label>
        <small>
          Pick a model loaded through the Worker AI binding, or enter any provider/model or
          @cf/... ID manually.
        </small>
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
        {modelsError ? (
          <div className="notice providerModelError" role="alert">
            <span>{modelsError}</span>
            <Button
              className="pill primary wide"
              onPress={() => setModelsReload((value) => value + 1)}
              isDisabled={modelsLoading}
            >
              {modelsLoading ? "Retrying…" : "Retry"}
            </Button>
          </div>
        ) : modelsLoading && models.length === 0 ? (
          <small className="providerModelLoading" role="status">
            Loading live AI Gateway models…
          </small>
        ) : (
          <div
            className="providerModelList"
            role="listbox"
            aria-label="Live AI Gateway models"
          >
            {filteredModels.length === 0 ? (
              <small>
                {search.trim()
                  ? `No models match “${search.trim()}”. You can still enter the Model ID above.`
                  : "No live chat models found. Enter the Model ID above."}
              </small>
            ) : (
              filteredModels.map((model) => {
                const selected = modelId === model.id;
                const isSavedPlaceholder = model.id === savedPlaceholderId;
                const meta = [
                  `${model.id}`,
                  isSavedPlaceholder ? "Saved on this connection. Not in the current live catalog." : model.provider,
                  !isSavedPlaceholder && model.source === "workers_ai" ? "Workers AI" : null,
                  !isSavedPlaceholder && model.source === "catalog" ? "AI Gateway catalog" : null,
                  !isSavedPlaceholder ? formatContext(model.contextWindow) : null,
                  !isSavedPlaceholder && model.supportsTools ? "tools" : null,
                  !isSavedPlaceholder && model.reasoning ? "reasoning" : null,
                  !isSavedPlaceholder && model.input?.includes("image") ? "vision" : null,
                ].filter(Boolean);
                return (
                  <button
                    type="button"
                    key={model.id}
                    role="option"
                    aria-selected={selected}
                    aria-label={`${model.name}${model.recommended ? ", Recommended" : ""} (${model.id})`}
                    className={`row providerModelOption${selected ? " selected" : ""}`}
                    onClick={() => onModelIdChange(model.id)}
                  >
                    <span className="grow">
                      <b>
                        {model.name}
                        {model.recommended ? (
                          <span className="badge on">Recommended</span>
                        ) : null}
                      </b>
                      <small>{meta.join(" · ")}</small>
                    </span>
                    {selected ? <Icon name="check" size={17} /> : null}
                  </button>
                );
              })
            )}
          </div>
        )}
      </section>
    </>
  );
}
