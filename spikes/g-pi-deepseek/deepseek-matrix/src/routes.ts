export type RouteId = "A" | "B" | "C";

export interface RouteConfig {
  readonly id: RouteId;
  readonly name: string;
  readonly endpointUrl: string;
  readonly model: string;
  readonly thinkingDisabledParams: Record<string, unknown>;
  readonly headers: Record<string, string>;
  readonly billingNotes: string;
}

export interface RouteDetectionResult {
  readonly configured: RouteConfig[];
  readonly skipped: Array<{
    readonly id: RouteId;
    readonly name: string;
    readonly missingEnvVars: string[];
    readonly reason: string;
  }>;
}

/**
 * Inspects environment variables non-destructively to assemble all runnable
 * DeepSeek 4.1 Flash 1214 routes from SkyDive v3 §7.
 * Never returns or logs raw secret values in error messages or summaries.
 */
export function detectRoutes(
  env: Record<string, string | undefined> = process.env
): RouteDetectionResult {
  const configured: RouteConfig[] = [];
  const skipped: RouteDetectionResult["skipped"] = [];

  // Route A: Custom OpenAI-compatible API -> https://api.deepseek.com
  const deepseekKey = env.DEEPSEEK_API_KEY?.trim();
  const deepseekBase = (env.DEEPSEEK_BASE_URL?.trim() || "https://api.deepseek.com").replace(/\/+$/, "");
  if (deepseekKey) {
    configured.push({
      id: "A",
      name: "Custom API -> api.deepseek.com",
      endpointUrl: `${deepseekBase}/v1/chat/completions`,
      model: env.DEEPSEEK_MODEL?.trim() || "deepseek-flash",
      thinkingDisabledParams: { thinking: { type: "disabled" } },
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${deepseekKey}`,
      },
      billingNotes: "Direct DeepSeek billing; 2x peak pricing weekdays 09:00-12:00 & 14:00-18:00 Asia/Shanghai.",
    });
  } else {
    skipped.push({
      id: "A",
      name: "Custom API -> api.deepseek.com",
      missingEnvVars: ["DEEPSEEK_API_KEY"],
      reason: "DEEPSEEK_API_KEY is not set in the environment.",
    });
  }

  const cfAccountId = env.CLOUDFLARE_ACCOUNT_ID?.trim();
  const cfGatewayId = env.CLOUDFLARE_GATEWAY_ID?.trim();
  const cfApiToken = env.CLOUDFLARE_API_TOKEN?.trim();
  const cfAigToken = env.CF_AIG_TOKEN?.trim() || cfApiToken;
  const cfGatewayBase = (
    env.CLOUDFLARE_GATEWAY_BASE_URL?.trim() || "https://gateway.ai.cloudflare.com"
  ).replace(/\/+$/, "");

  // Route B: AI Gateway -> Cloudflare-hosted Workers AI (@cf/deepseek-ai/deepseek-v4.1-flash-1214)
  const missingB: string[] = [];
  if (!cfAccountId) missingB.push("CLOUDFLARE_ACCOUNT_ID");
  if (!cfGatewayId) missingB.push("CLOUDFLARE_GATEWAY_ID");
  if (!cfApiToken) missingB.push("CLOUDFLARE_API_TOKEN");

  if (missingB.length === 0) {
    configured.push({
      id: "B",
      name: "AI Gateway -> Cloudflare Workers AI (@cf/deepseek-ai/deepseek-v4.1-flash-1214)",
      endpointUrl: `${cfGatewayBase}/v1/${cfAccountId}/${cfGatewayId}/workers-ai/v1/chat/completions`,
      model: env.CLOUDFLARE_WORKERS_AI_MODEL?.trim() || "@cf/deepseek-ai/deepseek-v4.1-flash-1214",
      thinkingDisabledParams: { reasoning_effort: "none" },
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${cfApiToken}`,
        ...(cfAigToken ? { "cf-aig-authorization": `Bearer ${cfAigToken}` } : {}),
      },
      billingNotes: "Flat peak-equivalent Workers AI rate ($0.30/M in, $1.20/M out, $0.006/M cached); pinned 1214, ZDR.",
    });
  } else {
    skipped.push({
      id: "B",
      name: "AI Gateway -> Cloudflare Workers AI (@cf/deepseek-ai/deepseek-v4.1-flash-1214)",
      missingEnvVars: missingB,
      reason: `Missing required Cloudflare env vars: ${missingB.join(", ")}.`,
    });
  }

  // Route C: AI Gateway -> DeepSeek BYOK (deepseek/deepseek-flash, default stored key alias)
  const missingC: string[] = [];
  if (!cfAccountId) missingC.push("CLOUDFLARE_ACCOUNT_ID");
  if (!cfGatewayId) missingC.push("CLOUDFLARE_GATEWAY_ID");
  if (!cfAigToken) missingC.push("CF_AIG_TOKEN (or CLOUDFLARE_API_TOKEN)");

  if (missingC.length === 0) {
    const useProviderNative = env.CLOUDFLARE_ROUTE_C_MODE?.trim() === "provider-native";
    configured.push({
      id: "C",
      name: useProviderNative
        ? "AI Gateway -> DeepSeek BYOK (provider-native /deepseek)"
        : "AI Gateway -> DeepSeek BYOK (compat deepseek/deepseek-flash)",
      endpointUrl: useProviderNative
        ? `${cfGatewayBase}/v1/${cfAccountId}/${cfGatewayId}/deepseek/chat/completions`
        : `${cfGatewayBase}/v1/${cfAccountId}/${cfGatewayId}/compat/chat/completions`,
      model: useProviderNative
        ? env.DEEPSEEK_MODEL?.trim() || "deepseek-flash"
        : env.CLOUDFLARE_BYOK_MODEL?.trim() || "deepseek/deepseek-flash",
      thinkingDisabledParams: { thinking: { type: "disabled" } },
      headers: {
        "Content-Type": "application/json",
        "cf-aig-authorization": `Bearer ${cfAigToken}`,
        // Note: Stored BYOK 'default' key alias is injected by Cloudflare AI Gateway;
        // if an owner tests with an explicit passthrough key, they can also set DEEPSEEK_API_KEY.
        ...(deepseekKey ? { Authorization: `Bearer ${deepseekKey}` } : {}),
      },
      billingNotes: "BYOK via stored 'default' alias in AI Gateway; direct DeepSeek billing with off-peak savings.",
    });
  } else {
    skipped.push({
      id: "C",
      name: "AI Gateway -> DeepSeek BYOK (deepseek/deepseek-flash)",
      missingEnvVars: missingC,
      reason: `Missing required Cloudflare AI Gateway env vars: ${missingC.join(", ")}.`,
    });
  }

  return { configured, skipped };
}
