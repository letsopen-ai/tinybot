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

export const AI_GATEWAY_BINDING_NOTICE =
  "Cloudflare AI Gateway needs the Worker AI binding. Configure an AI binding in Cloudflare.";

export const AI_GATEWAY_DISCOVERY_HINT =
  "Named gateway discovery is unavailable. It needs the optional Cloudflare API token (AI Gateway Metadata Read) and account ID. The default gateway or a manual Gateway ID still works.";

export const AI_GATEWAY_DISCOVERY_FAILED_HINT =
  "Could not load live gateway names. Check the optional Cloudflare API token and Retry; the default gateway or a manual Gateway ID still works.";

type GatewayChoice = ApiGatewayInfo & { saved?: boolean; manual?: boolean };
type DiscoveryError = "not_configured" | "failed";

function discoveryErrorKind(error: unknown): DiscoveryError {
  const code =
    error && typeof error === "object" && "code" in error
      ? (error as { code?: unknown }).code
      : undefined;
  if (code === "cloudflare_api_not_configured") return "not_configured";
  // Any other API/transport error code is a live discovery failure. Generic
  // non-live errors (demo/static mode) use the not-configured hint.
  if (typeof code === "string" && code.length > 0) return "failed";
  return "not_configured";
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
  /** False when the Worker has no AI binding; then only the notice is shown. */
  available?: boolean;
  /** Operator-facing explanation shown when the AI binding is missing. */
  notice?: string;
  /** Effective Worker default shown/prefilled when no Gateway ID is saved. */
  defaultGatewayId?: string;
}

/**
 * Live gateway-name and model pickers shared by the live and static
 * connection screens. Gateway names use optional Cloudflare API credentials
 * and never block manual/default entry; models load through the Worker AI
 * binding plus the public catalog with a clear error and Retry on failure.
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
  available = true,
  notice,
  defaultGatewayId = "default",
}: GatewayCatalogFieldsProps) {
  const [gateways, setGateways] = useState<ApiGatewayInfo[]>([]);
  const [gatewaysLoading, setGatewaysLoading] = useState(available);
  const [gatewaysError, setGatewaysError] = useState<DiscoveryError | null>(null);
  const [gatewaysReload, setGatewaysReload] = useState(0);
  const [models, setModels] = useState<ApiGatewayModel[]>([]);
  const [modelsLoading, setModelsLoading] = useState(available);
  const [modelsError, setModelsError] = useState("");
  const [modelsReload, setModelsReload] = useState(0);
  const [search, setSearch] = useState("");
  const gatewayRequest = useRef(0);
  const modelRequest = useRef(0);
  const latestGatewayId = useRef(gatewayId);
  const gatewayTouched = useRef(false);
  const latestModelId = useRef(modelId);
  const latestSavedGatewayId = useRef(savedGatewayId);
  const latestSavedModelId = useRef(savedModelId);
  const onGatewayIdChangeRef = useRef(onGatewayIdChange);
  const onModelIdChangeRef = useRef(onModelIdChange);
  latestGatewayId.current = gatewayId;
  latestModelId.current = modelId;
  latestSavedGatewayId.current = savedGatewayId;
  latestSavedModelId.current = savedModelId;
  onGatewayIdChangeRef.current = onGatewayIdChange;
  onModelIdChangeRef.current = onModelIdChange;

  useEffect(() => {
    if (!available) {
      setGateways([]);
      setGatewaysError(null);
      setGatewaysLoading(false);
      return;
    }
    let cancelled = false;
    const requestId = ++gatewayRequest.current;
    const isCurrent = () => !cancelled && requestId === gatewayRequest.current;
    setGatewaysLoading(true);
    setGatewaysError(null);
    void loadGateways()
      .then((result) => {
        if (!isCurrent()) return;
        const list = Array.isArray(result.gateways) ? result.gateways : [];
        setGateways(list);
        const saved = latestSavedGatewayId.current.trim();
        // Auto-select only for an untouched, completely unset field. Never
        // overwrite a value the owner edited, cleared, or prefilled.
        if (
          !saved &&
          !gatewayTouched.current &&
          !latestGatewayId.current.trim() &&
          list.length > 0
        ) {
          onGatewayIdChangeRef.current(list[0]!.id);
        }
      })
      .catch((error: unknown) => {
        if (!isCurrent()) return;
        setGateways([]);
        setGatewaysError(discoveryErrorKind(error));
      })
      .finally(() => {
        if (isCurrent()) setGatewaysLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [available, loadGateways, gatewaysReload]);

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
        if (next) onModelIdChangeRef.current(next);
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

  const gatewayChoices = useMemo(() => {
    const list: GatewayChoice[] = [...gateways];
    const saved = savedGatewayId.trim();
    if (saved && !list.some((gateway) => gateway.id === saved)) {
      list.unshift({ id: saved, name: saved, saved: true });
    }
    const current = gatewayId.trim();
    if (current && !list.some((gateway) => gateway.id === current)) {
      list.unshift({ id: current, name: current, manual: true });
    }
    return list;
  }, [gateways, savedGatewayId, gatewayId]);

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
            placeholder={defaultGatewayId}
            onChange={(event) => {
              gatewayTouched.current = true;
              onGatewayIdChange(event.target.value);
            }}
          />
        </label>
        <small>
          Leave empty to use the <b>{defaultGatewayId}</b> gateway (Cloudflare creates it on
          first use), or enter any Gateway ID from your Cloudflare dashboard.
        </small>
        {gatewaysError ? (
          <div className="providerDiscoveryHint" role="status">
            <small>
              {gatewaysError === "failed"
                ? AI_GATEWAY_DISCOVERY_FAILED_HINT
                : AI_GATEWAY_DISCOVERY_HINT}
            </small>
            <Button
              className="pill"
              onPress={() => setGatewaysReload((value) => value + 1)}
              isDisabled={gatewaysLoading}
            >
              {gatewaysLoading ? "Retrying…" : "Retry"}
            </Button>
          </div>
        ) : gatewaysLoading && gateways.length === 0 ? (
          <small className="providerModelLoading" role="status">
            Loading live Cloudflare AI Gateway names…
          </small>
        ) : gateways.length > 0 ? (
          <div className="choices gatewayChoices" role="listbox" aria-label="Live AI Gateways">
            {gatewayChoices.map((gateway) => {
              const selected = gatewayId.trim() === gateway.id;
              const isSaved = gateway.saved === true;
              const isManual = gateway.manual === true;
              const label = isSaved
                ? `${gateway.name} (saved)`
                : isManual
                  ? `${gateway.name} (manual)`
                  : gateway.name === gateway.id
                    ? gateway.id
                    : `${gateway.name} (${gateway.id})`;
              return (
                <button
                  type="button"
                  key={`${gateway.id}${isSaved ? "-saved" : isManual ? "-manual" : ""}`}
                  role="option"
                  aria-label={label}
                  aria-selected={selected}
                  className={`pill${selected ? " primary" : ""}`}
                  title={gateway.id}
                  onClick={() => {
                    gatewayTouched.current = true;
                    onGatewayIdChange(gateway.id);
                  }}
                >
                  {gateway.name === gateway.id ? gateway.id : `${gateway.name} · ${gateway.id}`}
                  {isSaved ? " (saved)" : isManual ? " (manual)" : ""}
                </button>
              );
            })}
          </div>
        ) : (
          <small>No live gateway names found. The default gateway or a manual Gateway ID works.</small>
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
