/**
 * Shared model-catalog shapes and recommended defaults for provider
 * connections. Cloud Workers fetch these catalogs live from each provider;
 * nothing here is a bundled model list.
 */

export type ApiProviderCatalogKind = "opencode_go" | "openrouter";

export type ApiProviderModelInput = "text" | "image";

export interface ApiProviderModel {
  /** Wire model ID sent to the provider. */
  id: string;
  /** Human-readable display name from the catalog. */
  name: string;
  /** Alias kept for consistency with other picker catalogs. */
  displayName: string;
  description: string;
  contextWindow: number;
  maxTokens: number;
  input: ApiProviderModelInput[];
  supportsTools: boolean;
  /** True for the recommended default model when it is present live. */
  recommended: boolean;
  /** True for no-cost models (currently derived for OpenCode Go). */
  free: boolean;
}

export interface ApiProviderModelCatalog {
  provider: ApiProviderCatalogKind;
  models: ApiProviderModel[];
  /** Default for new connections: recommended when live, else first live model. */
  defaultModelId: string;
  /** Recommended model ID only when it is present in the live list. */
  recommendedModelId: string | null;
  source: "live";
  status: "ok";
}

export const API_RECOMMENDED_MODELS = {
  opencode_go: "deepseek-v4.1-flash",
  openrouter: "deepseek/deepseek-v4.1-flash-1214",
} as const satisfies Record<ApiProviderCatalogKind, string>;

export const API_OPENCODE_GO_BASE_URL = "https://opencode.ai/inference/go/openai/v1";
export const API_OPENROUTER_BASE_URL = "https://openrouter.ai/api/v1";

export const API_RECOMMENDED_GATEWAY_MODEL = "@cf/deepseek-ai/deepseek-v4.1-flash-1214";

/** One live Cloudflare AI Gateway returned by optional account discovery. */
export interface ApiGatewayInfo {
  id: string;
  name: string;
}

export interface ApiGatewayList {
  gateways: ApiGatewayInfo[];
  source: "live";
  status: "ok";
}

export interface ApiGatewayModel {
  /** Wire ID accepted by AI Gateway / Workers AI. */
  id: string;
  /** Human-readable model name. */
  name: string;
  /** Provider label from the live catalog. */
  provider: string;
  source: "workers_ai" | "catalog";
  recommended: boolean;
  contextWindow?: number;
  maxTokens?: number;
  input?: ApiProviderModelInput[];
  supportsTools?: boolean;
  /** True when the live model metadata advertises reasoning support. */
  reasoning?: boolean;
}

export interface ApiGatewayModelCatalog {
  models: ApiGatewayModel[];
  /** Recommended default when present live, else the first live option. */
  defaultModelId: string;
  /** Recommended model ID only when it is present in the live list. */
  recommendedModelId: string | null;
  source: "live";
  status: "ok";
}

/**
 * Cloudflare AI Gateway is usable only when the Worker has an AI binding.
 * `notice` explains what the operator must configure when it is unavailable.
 */
export interface ApiModelConnectionCapability {
  available: boolean;
  notice?: string;
  /** Effective Worker default Gateway ID used when a connection has none saved. */
  defaultGatewayId?: string;
}

export interface ApiModelConnectionsCapabilities {
  ai_gateway: ApiModelConnectionCapability;
}

export function isProviderCatalogKind(value: string): value is ApiProviderCatalogKind {
  return value === "opencode_go" || value === "openrouter";
}
