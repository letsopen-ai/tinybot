import {
  canonicalJson,
  type ConnectorAuthKind,
} from "@tinybots/protocol";
import {
  validateHeaderName,
  validateHeaderValue,
  validateRemoteUrl,
} from "../connectors/address";
import { HubError } from "../hub/store";

const textEncoder = new TextEncoder();

export const ACCESS_CHANGE_SECRET_DOMAIN = "tinybots/access-change-secret/v1";
const ACCESS_CHANGE_SECRET_KEY_DOMAIN = "tinybots/access-change-secret-key/v1";

/**
 * The canonical, secret-free description of an access-widening change.
 * Tokens and header values are never placed here directly: only an HMAC
 * under a server key is included before hashing to `changeDigest`.
 */
export type AccessChangeSpec =
  | {
      kind: "connector-create";
      name: string;
      url: string;
      authKind: ConnectorAuthKind;
      headerName: string | null;
      secretMac: string | null;
      enableBotId: string | null;
    }
  | {
      kind: "connector-update";
      connectorId: string;
      name?: string;
      url?: string;
      authKind?: ConnectorAuthKind;
      headerName?: string | null;
      secretMac?: string;
      enableBotId?: string;
    }
  | {
      kind: "connector-bot-enable";
      connectorId: string;
      botId: string;
      enabled: true;
    }
  | {
      kind: "connector-tool-policy";
      connectorId: string;
      botId: string;
      toolName: string;
      policy: "allow";
    }
  | {
      kind: "connector-sign-in";
      connectorId: string;
      url: string;
    }
  | {
      kind: "pairing-code";
    }
  | {
      kind: "secret-fulfil";
      requestId: string;
      connectorId: string | null;
      botId: string;
      name: string;
      url: string;
      authKind: "token" | "header";
      headerName: string | null;
      secretMac: string;
    }
  | {
      kind: "secret-replace";
      connectorId: string;
      url: string;
      authKind: "token" | "header";
      headerName: string | null;
      secretMac: string;
    };

function toHex(bytes: Uint8Array): string {
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
}

/** SHA-256 hex digest of the canonical secret-free change spec. */
export async function accessChangeDigest(spec: AccessChangeSpec): Promise<string> {
  const bytes = textEncoder.encode(canonicalJson(spec));
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
  return toHex(digest);
}

/**
 * Binds a connector token or header value with HMAC-SHA256 under a derived
 * server key. Neither the value nor a plain hash of it is ever stored.
 */
export async function hmacAccessSecret(
  serverKey: string | undefined,
  kind: "token" | "header",
  value: string,
): Promise<string> {
  if (!serverKey || serverKey.trim().length === 0) {
    throw new HubError("passkey_unavailable", "passkeys are not available on this server");
  }
  const rootKey = await crypto.subtle.importKey(
    "raw",
    textEncoder.encode(serverKey) as Uint8Array<ArrayBuffer>,
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const subKeyBytes = await crypto.subtle.sign(
    "HMAC",
    rootKey,
    textEncoder.encode(ACCESS_CHANGE_SECRET_KEY_DOMAIN) as Uint8Array<ArrayBuffer>,
  );
  const subKey = await crypto.subtle.importKey(
    "raw",
    subKeyBytes,
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const mac = await crypto.subtle.sign(
    "HMAC",
    subKey,
    textEncoder.encode(
      canonicalJson([ACCESS_CHANGE_SECRET_DOMAIN, kind, value]),
    ) as Uint8Array<ArrayBuffer>,
  );
  return toHex(new Uint8Array(mac));
}

export function normalizeTrimmedField(value: unknown): string | undefined {
  return typeof value === "string" && value.trim().length > 0 ? value.trim() : undefined;
}

export function normalizeConnectorToken(raw: Record<string, unknown>): string | undefined {
  return normalizeTrimmedField(raw.token) ?? normalizeTrimmedField(raw.accessToken);
}

function normalizeName(raw: string): string {
  const name = raw.trim();
  if (!name || name.length > 80) {
    throw new HubError("connector_invalid", "connector name must be 1-80 characters");
  }
  return name;
}

function normalizeAuthKind(value: unknown): ConnectorAuthKind {
  if (value === "none" || value === "token" || value === "header" || value === "oauth") {
    return value;
  }
  throw new HubError("connector_invalid", "authKind must be none, token, header, or oauth");
}

function validId(value: unknown): value is string {
  return typeof value === "string" && value.length > 0 && value.length <= 128;
}

export interface ConnectorCreateInput {
  name: string;
  url: string;
  authKind: unknown;
  token?: string;
  headerName?: string;
  headerValue?: string;
  enableBotId?: string;
}

export interface ConnectorUpdatePatch {
  name?: string;
  url?: string;
  authKind?: unknown;
  token?: string;
  headerName?: string;
  headerValue?: string;
  enableBotId?: string;
}

export async function connectorCreateChangeSpec(
  input: ConnectorCreateInput,
  serverKey: string | undefined,
): Promise<AccessChangeSpec> {
  const name = normalizeName(input.name);
  const checkedUrl = validateRemoteUrl(input.url);
  if (!checkedUrl.ok) {
    throw new HubError("connector_invalid", `connector address: ${checkedUrl.message}`);
  }
  const authKind = normalizeAuthKind(input.authKind);
  let headerName: string | null = null;
  let secretMac: string | null = null;
  if (authKind === "token") {
    const token = normalizeTrimmedField(input.token) ?? "";
    if (!token || /[\r\n]/.test(token)) {
      throw new HubError("connector_invalid", "access token is required and must be one line");
    }
    secretMac = await hmacAccessSecret(serverKey, "token", token);
  } else if (authKind === "header") {
    const checkedHeader = validateHeaderName(input.headerName ?? "");
    if (!checkedHeader.ok) {
      throw new HubError("connector_invalid", checkedHeader.message);
    }
    const checkedValue = validateHeaderValue(input.headerValue ?? "");
    if (!checkedValue.ok) {
      throw new HubError("connector_invalid", checkedValue.message);
    }
    headerName = checkedHeader.name;
    secretMac = await hmacAccessSecret(serverKey, "header", checkedValue.value);
  }
  const enableBotId = normalizeTrimmedField(input.enableBotId) ?? null;
  return {
    kind: "connector-create",
    name,
    url: checkedUrl.url,
    authKind,
    headerName,
    secretMac,
    enableBotId,
  };
}

export interface ConnectorUpdateState {
  id: string;
  name: string;
  url: string;
  authKind: ConnectorAuthKind;
  headerName: string | null;
  isBotEnabled(botId: string): boolean;
}

export interface ConnectorUpdateEvaluation {
  widens: boolean;
  spec: Extract<AccessChangeSpec, { kind: "connector-update" }>;
}

/**
 * Evaluates a connector PATCH against the Hub's stored state.
 * A PATCH that mixes a rename with any widening field needs proof for the
 * whole patch. Supplying a non-empty token or header value always widens so
 * the endpoint can never be used as a secret-guessing oracle.
 */
export async function evaluateConnectorUpdate(
  current: ConnectorUpdateState,
  patch: ConnectorUpdatePatch,
  serverKey: string | undefined,
): Promise<ConnectorUpdateEvaluation> {
  const spec: Extract<AccessChangeSpec, { kind: "connector-update" }> = {
    kind: "connector-update",
    connectorId: current.id,
  };

  if (patch.name !== undefined) {
    spec.name = normalizeName(patch.name);
  }

  let urlChanged = false;
  if (patch.url !== undefined) {
    const checkedUrl = validateRemoteUrl(patch.url);
    if (!checkedUrl.ok) {
      throw new HubError("connector_invalid", `connector address: ${checkedUrl.message}`);
    }
    spec.url = checkedUrl.url;
    urlChanged = checkedUrl.url !== current.url;
  }

  const effectiveAuthKind =
    patch.authKind === undefined ? current.authKind : normalizeAuthKind(patch.authKind);
  const authKindChanged = effectiveAuthKind !== current.authKind;
  if (patch.authKind !== undefined) {
    spec.authKind = effectiveAuthKind;
  }

  let headerNameChanged = false;
  let secretSupplied = false;
  if (effectiveAuthKind === "token") {
    const token = normalizeTrimmedField(patch.token);
    if (token !== undefined) {
      if (/[\r\n]/.test(token)) {
        throw new HubError("connector_invalid", "access token must be one line");
      }
      spec.secretMac = await hmacAccessSecret(serverKey, "token", token);
      secretSupplied = true;
    }
  } else if (effectiveAuthKind === "header") {
    const candidateHeaderName =
      patch.headerName !== undefined ? patch.headerName : current.headerName ?? "";
    const checkedHeader = validateHeaderName(candidateHeaderName);
    if (!checkedHeader.ok) {
      throw new HubError("connector_invalid", checkedHeader.message);
    }
    if (patch.headerName !== undefined) {
      spec.headerName = checkedHeader.name;
    }
    headerNameChanged =
      current.authKind === "header" && checkedHeader.name !== current.headerName;
    if (patch.headerValue !== undefined && patch.headerValue !== "") {
      const checkedValue = validateHeaderValue(patch.headerValue);
      if (!checkedValue.ok) {
        throw new HubError("connector_invalid", checkedValue.message);
      }
      spec.secretMac = await hmacAccessSecret(serverKey, "header", checkedValue.value);
      secretSupplied = true;
    }
  }

  let enablesBot = false;
  if (patch.enableBotId !== undefined) {
    const enableBotId = normalizeTrimmedField(patch.enableBotId);
    if (!enableBotId || !validId(enableBotId)) {
      throw new HubError("connector_invalid", "invalid bot id");
    }
    spec.enableBotId = enableBotId;
    enablesBot = !current.isBotEnabled(enableBotId);
  }

  return {
    widens: urlChanged || authKindChanged || headerNameChanged || secretSupplied || enablesBot,
    spec,
  };
}

export function connectorBotEnableSpec(connectorId: string, botId: string): AccessChangeSpec {
  if (!validId(connectorId) || !validId(botId)) {
    throw new HubError("connector_invalid", "invalid connector or bot id");
  }
  return { kind: "connector-bot-enable", connectorId, botId, enabled: true };
}

export function connectorToolPolicySpec(
  connectorId: string,
  botId: string,
  toolName: string,
): AccessChangeSpec {
  if (!validId(connectorId) || !validId(botId) || !toolName) {
    throw new HubError("connector_invalid", "invalid connector, bot or tool name");
  }
  return { kind: "connector-tool-policy", connectorId, botId, toolName, policy: "allow" };
}

export function connectorSignInSpec(connectorId: string, url: string): AccessChangeSpec {
  if (!validId(connectorId) || !url) {
    throw new HubError("connector_invalid", "invalid connector id or address");
  }
  return { kind: "connector-sign-in", connectorId, url };
}

export function pairingCodeSpec(): AccessChangeSpec {
  return { kind: "pairing-code" };
}

export async function secretFulfilSpec(
  input: {
    requestId: string;
    connectorId: string | null;
    botId: string;
    name: string;
    url: string;
    auth:
      | { authKind: "token"; token: string }
      | { authKind: "header"; headerName: string; headerValue: string };
  },
  serverKey: string | undefined,
): Promise<AccessChangeSpec> {
  if (input.auth.authKind === "token") {
    return {
      kind: "secret-fulfil",
      requestId: input.requestId,
      connectorId: input.connectorId,
      botId: input.botId,
      name: input.name,
      url: input.url,
      authKind: "token",
      headerName: null,
      secretMac: await hmacAccessSecret(serverKey, "token", input.auth.token),
    };
  }
  return {
    kind: "secret-fulfil",
    requestId: input.requestId,
    connectorId: input.connectorId,
    botId: input.botId,
    name: input.name,
    url: input.url,
    authKind: "header",
    headerName: input.auth.headerName,
    secretMac: await hmacAccessSecret(serverKey, "header", input.auth.headerValue),
  };
}

export async function secretReplaceSpec(
  input: {
    connectorId: string;
    url: string;
    auth:
      | { authKind: "token"; token: string }
      | { authKind: "header"; headerName: string; headerValue: string };
  },
  serverKey: string | undefined,
): Promise<AccessChangeSpec> {
  if (input.auth.authKind === "token") {
    return {
      kind: "secret-replace",
      connectorId: input.connectorId,
      url: input.url,
      authKind: "token",
      headerName: null,
      secretMac: await hmacAccessSecret(serverKey, "token", input.auth.token),
    };
  }
  return {
    kind: "secret-replace",
    connectorId: input.connectorId,
    url: input.url,
    authKind: "header",
    headerName: input.auth.headerName,
    secretMac: await hmacAccessSecret(serverKey, "header", input.auth.headerValue),
  };
}
