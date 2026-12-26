/**
 * Shared remote connector and approval types (Part of #13).
 *
 * Deliberately Worker-free so the Hub API, Bot DO and web app agree on what
 * crosses the wire. Secrets (tokens and custom header values) never appear in
 * these shapes.
 */

import type { ApiApprovalProof } from "./approval-proof";
import type { ApiStepApproval } from "./ask-first";

export const CONNECTOR_AUTH_KINDS = ["none", "token", "header", "oauth"] as const;
export type ConnectorAuthKind = (typeof CONNECTOR_AUTH_KINDS)[number];

export const CONNECTOR_STATUSES = ["untested", "ready", "error"] as const;
export type ConnectorStatus = (typeof CONNECTOR_STATUSES)[number];

export const CONNECTOR_TOOL_POLICIES = ["off", "ask", "allow"] as const;
export type ConnectorToolPolicy = (typeof CONNECTOR_TOOL_POLICIES)[number];

export interface ApiConnectorTool {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
  readonly: boolean;
  /** Effective policy for the bot whose connector settings are returned. */
  policy?: ConnectorToolPolicy;
}

export interface ApiConnectorBotSetting {
  botId: string;
  enabled: boolean;
  /** Tool name -> Off/Ask/Allow; missing entries default to Ask. */
  tools: Record<string, ConnectorToolPolicy>;
}

/** Plain sign-in state for a connector that uses the service's own sign-in. */
export interface ApiConnectorOAuth {
  /** Host of the connector service; never a URL with a path. */
  host: string;
  /** Host of the authorization endpoint, when it differs from the service. */
  signInHost: string;
  /** No tokens yet: show "Sign in to <host>". */
  signInNeeded: boolean;
  /** Tokens can no longer be refreshed: show "Sign in again". */
  reauthNeeded: boolean;
  /** One tool asked for more scope while the other tools still work. */
  needsMoreAccess: boolean;
}

export interface ApiConnector {
  id: string;
  name: string;
  url: string;
  authKind: ConnectorAuthKind;
  /** Name of the single optional custom header; its value is never returned. */
  headerName: string | null;
  hasSecret: boolean;
  status: ConnectorStatus;
  lastError: string | null;
  toolsSyncedAt: number | null;
  createdAt: number;
  updatedAt: number;
  tools: ApiConnectorTool[];
  /** Per-bot switches and tool policies for every bot in the account. */
  bots: ApiConnectorBotSetting[];
  /** Present only for connectors that use browser sign-in. */
  oauth?: ApiConnectorOAuth;
}

export interface ApiConnectorList {
  connectors: ApiConnector[];
}

export type ApiApprovalStatus =
  | "pending"
  | "approved"
  | "denied"
  | "expired"
  | "cancelled";

export type ApiApprovalDecision = "allow_once" | "always_allow" | "deny";

/** A trusted connector approval record; cards are built only from these. */
export interface ApiApproval {
  id: string;
  /** Present only for non-connector approvals, such as a proposed soul edit or step. */
  kind?: "soul" | "step";
  /** Structured fields for a `step` approval (ask_owner_first). */
  step?: ApiStepApproval;
  runId: string;
  botId: string;
  sessionId: string;
  connectorId: string;
  connectorName: string;
  /** Host only (no scheme or path) of the connector address shown on the card. */
  connectorHost: string;
  toolName: string;
  /** The actual tool arguments the model asked for, as JSON data. */
  arguments: Record<string, unknown>;
  argsSummary: string;
  status: ApiApprovalStatus;
  decision: ApiApprovalDecision | null;
  createdAt: number;
  expiresAt: number;
  resolvedAt: number | null;
  /** The device that answered; absent until answered or on older approvals. */
  decidedBy?: ApiApprovalDecider;
  /** Allowed before passkeys were required, and closed without running. */
  closedReason?: "before-passkeys" | "passkey-reset";
}

export interface ApiApprovalDecider {
  deviceId: string;
  label: string;
  /** How an allow was proven. Null for a deny, which needs no proof. */
  proof: "passkey" | "delegation" | "not_required" | null;
}

export interface ApiApprovalDecisionRequest {
  decision: ApiApprovalDecision;
  /** Required to allow; ignored for deny. */
  proof?: ApiApprovalProof;
}
