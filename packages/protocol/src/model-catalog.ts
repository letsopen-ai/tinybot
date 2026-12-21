/**
 * Shared model-catalog shapes and bundled fallbacks for provider connections.
 * The cloud Worker returns live catalogs when reachable; the web app uses the
 * bundled lists for its static demo screens and as an offline safety net.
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
  /** True for the recommended default model for new connections. */
  recommended: boolean;
}

export interface ApiProviderModelCatalog {
  provider: ApiProviderCatalogKind;
  models: ApiProviderModel[];
  /** Recommended model for new connections (always present in models). */
  defaultModelId: string;
  recommendedModelId: string;
  source: "live" | "bundled";
  status: "ok" | "fallback";
  message?: string;
  refreshed?: boolean;
}

export const API_RECOMMENDED_MODELS = {
  opencode_go: "deepseek-v4.1-flash",
  openrouter: "deepseek/deepseek-v4.1-flash-1214",
} as const satisfies Record<ApiProviderCatalogKind, string>;

export const API_OPENCODE_GO_BASE_URL = "https://opencode.ai/inference/go/openai/v1";
export const API_OPENROUTER_BASE_URL = "https://openrouter.ai/api/v1";

function model(
  id: string,
  name: string,
  description: string,
  contextWindow: number,
  maxTokens: number,
  input: ApiProviderModelInput[],
  recommended = false,
): ApiProviderModel {
  return {
    id,
    name,
    displayName: name,
    description,
    contextWindow,
    maxTokens,
    input,
    supportsTools: true,
    recommended,
  };
}

export const API_OPENCODE_GO_FALLBACK_MODELS: readonly ApiProviderModel[] = Object.freeze([
  model(
    "deepseek-v4.1-flash",
    "DeepSeek V4.1 Flash 1214",
    "December 14 update of DeepSeek V4.1 Flash for long-horizon agentic work, coding and computer use.",
    1_000_000,
    384_000,
    ["text", "image"],
    true,
  ),
  model(
    "deepseek-v4-pro",
    "DeepSeek V4 Pro",
    "Flagship DeepSeek model for coding, reasoning and agentic work.",
    1_000_000,
    384_000,
    ["text"],
  ),
  model("glm-5.4", "GLM-5.4", "Strong general coding and reasoning model from Z.ai.", 1_000_000, 131_072, [
    "text",
    "image",
  ]),
  model("glm-5.3", "GLM-5.3", "Coding and agentic model from Z.ai.", 1_000_000, 131_072, ["text"]),
  model("glm-5.3-flash", "GLM-5.3-Flash", "Fast GLM coding model with image input.", 1_000_000, 131_072, [
    "text",
    "image",
  ]),
  model("kimi-k3", "Kimi K3", "Long-context agentic model from Moonshot.", 1_048_576, 1_048_576, [
    "text",
    "image",
  ]),
  model("kimi-k3.1-pro", "Kimi K3.1 Pro", "Kimi K3.1 Pro for deep coding and agentic tasks.", 1_048_576, 1_048_576, [
    "text",
    "image",
  ]),
  model("qwen3.8-max", "Qwen3.8 Max", "Qwen flagship multimodal model for coding and reasoning.", 1_000_000, 131_072, [
    "text",
    "image",
  ]),
  model("qwen3.8-flash", "Qwen3.8 Flash", "Fast Qwen multimodal model for everyday coding.", 1_000_000, 131_072, [
    "text",
    "image",
  ]),
  model(
    "minimax-m3.1-flash",
    "MiniMax M3.1 Flash",
    "Fast multimodal MiniMax model for coding and agentic tasks.",
    1_000_000,
    524_288,
    ["text", "image"],
  ),
  model("gpt-6.2-sol", "GPT-6.2 Sol", "OpenAI GPT-6.2 Sol for coding and professional work.", 1_050_000, 128_000, [
    "text",
    "image",
  ]),
  model("claude-sonnet-5-5", "Claude Sonnet 5.5", "Anthropic Claude Sonnet for coding and agentic work.", 1_000_000, 128_000, [
    "text",
    "image",
  ]),
  model("grok-4.7", "Grok 4.7", "xAI Grok multimodal model with long context.", 500_000, 500_000, [
    "text",
    "image",
  ]),
]);

export const API_OPENROUTER_FALLBACK_MODELS: readonly ApiProviderModel[] = Object.freeze([
  model(
    "deepseek/deepseek-v4.1-flash-1214",
    "DeepSeek: DeepSeek V4.1 Flash 1214",
    "Inexpensive, tool-capable DeepSeek V4.1 Flash with a 1M context window.",
    1_048_576,
    943_718,
    ["text", "image"],
    true,
  ),
  model(
    "openai/gpt-6.2-sol",
    "OpenAI: GPT-6.2 Sol",
    "Fast OpenAI model for coding and everyday agentic work, with tool calling.",
    1_050_000,
    128_000,
    ["text", "image"],
  ),
  model(
    "openai/gpt-6.3-astra",
    "OpenAI: GPT-6.3 Astra",
    "OpenAI flagship model for complex coding and professional work, with tools.",
    1_050_000,
    128_000,
    ["text", "image"],
  ),
  model(
    "anthropic/claude-sonnet-5-5",
    "Anthropic: Claude Sonnet 5.5",
    "Anthropic Claude Sonnet for coding and tool-driven agent workflows.",
    1_000_000,
    128_000,
    ["text", "image"],
  ),
  model(
    "google/gemini-3.8-flash",
    "Google: Gemini 3.8 Flash",
    "Fast Gemini multimodal model with tool calling and long context.",
    1_048_576,
    65_536,
    ["text", "image"],
  ),
  model(
    "x-ai/grok-4.7",
    "xAI: Grok 4.7",
    "xAI Grok with image understanding and tool calling.",
    1_000_000,
    128_000,
    ["text", "image"],
  ),
  model(
    "deepseek/deepseek-v4-pro",
    "DeepSeek: DeepSeek V4 Pro",
    "Flagship DeepSeek model for coding, reasoning and agentic work.",
    1_048_576,
    131_072,
    ["text"],
  ),
]);

export const API_PROVIDER_FALLBACK_MODELS: Record<
  ApiProviderCatalogKind,
  readonly ApiProviderModel[]
> = {
  opencode_go: API_OPENCODE_GO_FALLBACK_MODELS,
  openrouter: API_OPENROUTER_FALLBACK_MODELS,
};

export interface ApiGatewayRecommendedModel {
  id: string;
  label: string;
  description: string;
  recommended: boolean;
}

/** Verified Workers AI / AI Gateway chat models offered as quick picks. */
export const API_AI_GATEWAY_RECOMMENDED_MODELS: readonly ApiGatewayRecommendedModel[] =
  Object.freeze([
    {
      id: "@cf/deepseek-ai/deepseek-v4.1-flash-1214",
      label: "DeepSeek V4.1 Flash 1214",
      description: "Recommended · Workers AI, 1M context, vision and tools",
      recommended: true,
    },
    {
      id: "@cf/deepseek-ai/deepseek-v4.1-flash-1017",
      label: "DeepSeek V4.1 Flash 1017",
      description: "Previous DeepSeek V4.1 Flash snapshot",
      recommended: false,
    },
    {
      id: "@cf/zai-org/glm-4.7-flash",
      label: "GLM-4.7 Flash",
      description: "Fast Z.ai coding model on Workers AI",
      recommended: false,
    },
    {
      id: "@cf/zai-org/glm-5.3",
      label: "GLM-5.3",
      description: "Z.ai GLM 5.3 on Workers AI",
      recommended: false,
    },
  ]);

export function bundledProviderModelCatalog(
  provider: ApiProviderCatalogKind,
  message?: string,
): ApiProviderModelCatalog {
  const defaultModelId = API_RECOMMENDED_MODELS[provider];
  return {
    provider,
    models: API_PROVIDER_FALLBACK_MODELS[provider].map((entry) => ({
      ...entry,
      recommended: entry.id === defaultModelId,
    })),
    defaultModelId,
    recommendedModelId: defaultModelId,
    source: "bundled",
    status: "fallback",
    ...(message ? { message } : {}),
  };
}

export function isProviderCatalogKind(value: string): value is ApiProviderCatalogKind {
  return value === "opencode_go" || value === "openrouter";
}
