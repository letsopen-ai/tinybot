import { z } from "zod";

/**
 * Compile-time catalog of MCP setup providers. The reply card can only name
 * one of these allowlisted providers; the destination, host, auth type and
 * guidance are always displayed from this catalog, never from model-authored
 * props or prose.
 */
export interface McpSetupProviderCatalogEntry {
  readonly id: string;
  readonly name: string;
  readonly url: string;
  readonly host: string;
  readonly authKind: "token";
  readonly authLabel: string;
  readonly tokenLabel: string;
  readonly tokenPlaceholder: string;
  readonly steps: readonly string[];
  readonly scopeNote: string;
}

export const MCP_SETUP_PROVIDERS = {
  github: {
    id: "github",
    name: "GitHub",
    url: "https://api.githubcopilot.com/mcp/",
    host: "api.githubcopilot.com",
    authKind: "token",
    authLabel: "Access token · Bearer",
    tokenLabel: "GitHub access token",
    tokenPlaceholder: "ghp_... or github_pat_...",
    steps: [
      "In GitHub, open Settings → Developer settings → Personal access tokens.",
      "Create a fine-grained token with read-only access to only the repositories this bot needs.",
      "Paste it here once; tinybots encrypts it in your Hub and never shows it again.",
    ],
    scopeNote:
      "Least privilege: select only the repositories and read permissions this bot needs. Tools start at Ask, so write actions still wait for your approval.",
  },
} as const satisfies Record<string, McpSetupProviderCatalogEntry>;

export const MCP_SETUP_PROVIDER_IDS = ["github"] as const;

/** Strict allowlist for the only providers a reply card may reference. */
export const mcpSetupProviderSchema = z.enum(MCP_SETUP_PROVIDER_IDS);

export type McpSetupProviderId = z.infer<typeof mcpSetupProviderSchema>;

export function isMcpSetupProviderId(value: unknown): value is McpSetupProviderId {
  return (
    typeof value === "string" &&
    (MCP_SETUP_PROVIDER_IDS as readonly string[]).includes(value)
  );
}

export function mcpSetupProvider(id: McpSetupProviderId): McpSetupProviderCatalogEntry {
  return MCP_SETUP_PROVIDERS[id];
}

/**
 * True only when an existing Hub connector resolves to the exact trusted host
 * of the allowlisted provider. The provider id comes from the compile-time
 * catalog, never from the reply or model output.
 */
export function connectorMatchesMcpProvider(
  connectorUrl: string,
  providerId: McpSetupProviderId,
): boolean {
  const provider = MCP_SETUP_PROVIDERS[providerId];
  try {
    const parsed = new URL(connectorUrl);
    return parsed.protocol === "https:" && parsed.host === provider.host;
  } catch {
    return false;
  }
}
