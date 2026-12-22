import { useEffect, useMemo, useRef, useState } from "react";
import type {
  ApiGatewayInfo,
  ApiGatewayList,
  ApiGatewayModel,
  ApiGatewayModelCatalog,
} from "@tinybots/protocol";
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

export interface GatewayCatalogFieldsProps {
  gatewayId: string;
  modelId: string;
  savedGatewayId: string;
  savedModelId: string;
  onGatewayIdChange: (gatewayId: string) => void;
  onModelIdChange: (modelId: string) => void;
  loadGateways: () => Promise<ApiGatewayList>;
  loadModels: () => Promise<ApiGatewayModelCatalog>;
}

/**
 * Live Cloudflare AI Gateway ID and model pickers shared by the live and
 * static connection screens. Both keep manual inputs available and show a
 * clear error plus Retry instead of any hardcoded model list on failure.
 */
export function GatewayCatalogFields({
  gatewayId,
  modelId,
  savedGatewayId,
  savedModelId,
  onGatewayIdChange,
  onModelIdChange,
  loadGateways,
  loadModels,
}: GatewayCatalogFieldsProps) {
  const [gateways, setGateways] = useState<ApiGatewayInfo[]>([]);
  const [gatewaysLoading, setGatewaysLoading] = useState(true);
  const [gatewaysError, setGatewaysError] = useState("");
  const [gatewaysReload, setGatewaysReload] = useState(0);
  const [models, setModels] = useState<ApiGatewayModel[]>([]);
  const [modelsLoading, setModelsLoading] = useState(true);
  const [modelsError, setModelsError] = useState("");
  const [modelsReload, setModelsReload] = useState(0);
  const [search, setSearch] = useState("");
  const gatewayRequest = useRef(0);
  const modelRequest = useRef(0);
  const latestGatewayId = useRef(gatewayId);
  const latestModelId = useRef(modelId);
  const latestSavedGatewayId = useRef(savedGatewayId);
  const latestSavedModelId = useRef(savedModelId);
  latestGatewayId.current = gatewayId;
  latestModelId.current = modelId;
  latestSavedGatewayId.current = savedGatewayId;
  latestSavedModelId.current = savedModelId;

  useEffect(() => {
    let cancelled = false;
    const requestId = ++gatewayRequest.current;
    const isCurrent = () => !cancelled && requestId === gatewayRequest.current;
    setGatewaysLoading(true);
    setGatewaysError("");
    void loadGateways()
      .then((result) => {
        if (!isCurrent()) return;
        const list = Array.isArray(result.gateways) ? result.gateways : [];
        setGateways(list);
        const saved = latestSavedGatewayId.current.trim();
        // Auto-select only when there is still no saved/manual Gateway ID.
        if (!saved && !latestGatewayId.current.trim() && list.length > 0) {
          onGatewayIdChange(list[0]!.id);
        }
      })
      .catch((error: unknown) => {
        if (!isCurrent()) return;
        setGateways([]);
        setGatewaysError(
          errorMessage(error, "Could not load the live Cloudflare AI Gateways. Try again."),
        );
      })
      .finally(() => {
        if (isCurrent()) setGatewaysLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [loadGateways, gatewaysReload]);

  useEffect(() => {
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
  }, [loadModels, modelsReload]);

  const savedGatewayMissing =
    Boolean(savedGatewayId.trim()) && !gateways.some((gateway) => gateway.id === savedGatewayId.trim());
  const gatewayChoices = useMemo(() => {
    const list = [...gateways];
    if (savedGatewayMissing) {
      list.unshift({ id: savedGatewayId.trim(), name: savedGatewayId.trim() });
    }
    return list;
  }, [gateways, savedGatewayId, savedGatewayMissing]);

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
        {gatewaysError ? (
          <div className="notice providerModelError" role="alert">
            <span>{gatewaysError}</span>
            <Button
              className="pill primary wide"
              onPress={() => setGatewaysReload((value) => value + 1)}
              isDisabled={gatewaysLoading}
            >
              {gatewaysLoading ? "Retrying…" : "Retry"}
            </Button>
          </div>
        ) : gatewaysLoading && gateways.length === 0 ? (
          <small className="providerModelLoading" role="status">
            Loading live Cloudflare AI Gateways…
          </small>
        ) : gatewayChoices.length > 0 ? (
          <div className="choices gatewayChoices" role="listbox" aria-label="Live AI Gateways">
            {gatewayChoices.map((gateway) => {
              const selected = gatewayId === gateway.id;
              const isSaved = savedGatewayMissing && gateway.id === savedGatewayId.trim();
              return (
                <button
                  type="button"
                  key={gateway.id}
                  role="option"
                  aria-selected={selected}
                  className={`pill${selected ? " primary" : ""}`}
                  title={gateway.id}
                  onClick={() => onGatewayIdChange(gateway.id)}
                >
                  {gateway.name === gateway.id ? gateway.id : `${gateway.name} · ${gateway.id}`}
                  {isSaved ? " (saved)" : ""}
                </button>
              );
            })}
          </div>
        ) : (
          <small>
            No live gateways found. Enter the Gateway ID manually, or Retry after configuring
            CLOUDFLARE_ACCOUNT_ID and CLOUDFLARE_API_TOKEN.
          </small>
        )}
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
          Pick a model from the live Cloudflare catalog or enter any provider/model or @cf/... ID
          manually.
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
