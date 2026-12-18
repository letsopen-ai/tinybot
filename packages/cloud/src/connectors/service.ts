import type {
  ApiConnector,
  ApiConnectorBotSetting,
  ApiConnectorTool,
  ConnectorAuthKind,
  ConnectorToolPolicy,
} from "@tinybot/protocol";
import type { Env } from "../env";
import { decryptSecret, encryptSecret } from "../models/crypto";
import { HubError, type ApprovalRecord } from "../hub/store";
import {
  validateHeaderName,
  validateHeaderValue,
  validateRemoteUrl,
} from "./address";
import {
  ConnectorClientError,
  StreamableHttpMcpClient,
  type ConnectorAuth,
} from "./client";
import { sanitizeConnectorTools, type ConnectorToolsForBot } from "./model";
import { approvalArgumentsMatch } from "./approval";
import type { ConnectorRecord, ConnectorStore } from "./store";

export interface ConnectorCallInput {
  connectorId: string;
  botId: string;
  runId: string;
  toolName: string;
  arguments: Record<string, unknown>;
  callId: string;
  approvalId?: string | null;
  deadlineMs?: number;
}

export type ConnectorCallResult =
  | {
      ok: true;
      text: string;
      images: Array<{ data: string; mimeType: string }>;
      isError: boolean;
    }
  | { ok: false; code: string; error: string };

function connectorName(raw: string): string {
  const name = raw.trim();
  if (!name || name.length > 80) {
    throw new HubError("connector_invalid", "connector name must be 1-80 characters");
  }
  return name;
}

function normalizeAuthKind(value: unknown): ConnectorAuthKind {
  if (value === "none" || value === "token" || value === "header") return value;
  throw new HubError("connector_invalid", "authKind must be none, token, or header");
}

function safeErrorText(error: unknown): string {
  if (error instanceof ConnectorClientError) return error.message;
  if (error instanceof HubError) return error.message;
  if (error instanceof Error && error.message) return error.message;
  return "Connector request failed.";
}

function truncateText(text: string, max = 500): string {
  return text.length <= max ? text : `${text.slice(0, max - 1)}…`;
}

export class ConnectorService {
  readonly #pending = new Map<string, AbortController>();

  constructor(
    private readonly store: ConnectorStore,
    private readonly env: Env,
    private readonly approvals: {
      getApproval(id: string): ApprovalRecord | null;
    },
  ) {}

  #masterKey(): string {
    if (!this.env.CONNECTOR_MASTER_KEY) {
      throw new HubError(
        "connector_secret_missing",
        "CONNECTOR_MASTER_KEY is required to store connector secrets",
      );
    }
    return this.env.CONNECTOR_MASTER_KEY;
  }

  async #encrypt(kind: ConnectorAuthKind, value: string): Promise<string | null> {
    if (kind === "none") return null;
    const plaintext = JSON.stringify(kind === "token" ? { token: value } : { headerValue: value });
    return encryptSecret(plaintext, this.#masterKey());
  }

  async #authFor(record: ConnectorRecord): Promise<ConnectorAuth> {
    if (record.authKind === "none") return { kind: "none" };
    const ciphertext = this.store.getConnectorSecret(record.id);
    if (!ciphertext) {
      throw new HubError("connector_secret_missing", "The connector secret is missing.");
    }
    let parsed: Record<string, unknown>;
    try {
      const plaintext = await decryptSecret(ciphertext, this.#masterKey());
      const value: unknown = JSON.parse(plaintext);
      parsed =
        value && typeof value === "object" && !Array.isArray(value)
          ? (value as Record<string, unknown>)
          : {};
    } catch {
      throw new HubError("connector_secret_missing", "The connector secret could not be read.");
    }
    if (record.authKind === "token") {
      const token = parsed.token;
      if (typeof token !== "string" || token.length === 0) {
        throw new HubError("connector_secret_missing", "The connector access token is missing.");
      }
      return { kind: "token", token };
    }
    const headerName = record.headerName ?? "";
    const headerValue = parsed.headerValue;
    if (!headerName || typeof headerValue !== "string" || headerValue.length === 0) {
      throw new HubError("connector_secret_missing", "The connector header value is missing.");
    }
    return { kind: "header", headerName, headerValue };
  }

  #redact(text: string, auth: ConnectorAuth): string {
    let out = text;
    const secrets: string[] = [];
    if (auth.kind === "token") secrets.push(auth.token);
    if (auth.kind === "header") secrets.push(auth.headerValue);
    for (const secret of secrets) {
      if (secret && secret.length > 0) out = out.split(secret).join("[redacted]");
    }
    return out;
  }

  #describeConnector(record: ConnectorRecord, botIds: readonly string[]): ApiConnector {
    const tools = this.store.getConnectorTools(record.id);
    const settings = this.store.listConnectorBotSettings(record.id);
    const settingByBot = new Map(settings.map((setting) => [setting.botId, setting]));
    const apiTools: ApiConnectorTool[] = tools.map((tool) => ({
      name: tool.name,
      description: tool.description,
      inputSchema: tool.inputSchema,
      readonly: tool.readonly,
    }));
    const bots: ApiConnectorBotSetting[] = botIds.map((botId) => {
      const setting = settingByBot.get(botId);
      const policies: Record<string, ConnectorToolPolicy> = {};
      for (const tool of tools) {
        policies[tool.name] = setting?.tools[tool.name] ?? "ask";
      }
      return { botId, enabled: setting?.enabled ?? false, tools: policies };
    });
    return {
      id: record.id,
      name: record.name,
      url: record.url,
      authKind: record.authKind,
      headerName: record.headerName,
      hasSecret: record.hasSecret,
      status: record.status,
      lastError: record.lastError,
      toolsSyncedAt: record.toolsSyncedAt,
      createdAt: record.createdAt,
      updatedAt: record.updatedAt,
      tools: apiTools,
      bots,
    };
  }

  listConnectors(): ApiConnector[] {
    const botIds = this.store.listBotIds();
    return this.store.listConnectors().map((record) => this.#describeConnector(record, botIds));
  }

  getConnector(id: string): ApiConnector {
    const record = this.store.getConnector(id);
    if (!record) {
      throw new HubError("connector_not_found", `connector ${id} does not exist`);
    }
    return this.#describeConnector(record, this.store.listBotIds());
  }

  async createConnector(input: {
    name: string;
    url: string;
    authKind: unknown;
    token?: string;
    headerName?: string;
    headerValue?: string;
  }): Promise<ApiConnector> {
    const name = connectorName(input.name);
    const checkedUrl = validateRemoteUrl(input.url);
    if (!checkedUrl.ok) {
      throw new HubError("connector_invalid", `connector address: ${checkedUrl.message}`);
    }
    const authKind = normalizeAuthKind(input.authKind);
    let headerName: string | null = null;
    let encryptedSecret: string | null = null;
    if (authKind === "token") {
      const token = input.token ?? "";
      if (!token || /[\r\n]/.test(token)) {
        throw new HubError("connector_invalid", "access token is required and must be one line");
      }
      encryptedSecret = await this.#encrypt("token", token);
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
      encryptedSecret = await this.#encrypt("header", checkedValue.value);
    }
    const record = this.store.createConnector({
      name,
      url: checkedUrl.url,
      authKind,
      headerName,
      encryptedSecret,
    });
    return this.getConnector(record.id);
  }

  async updateConnector(
    id: string,
    patch: {
      name?: string;
      url?: string;
      authKind?: unknown;
      token?: string;
      headerName?: string;
      headerValue?: string;
    },
  ): Promise<ApiConnector> {
    const current = this.store.getConnector(id);
    if (!current) {
      throw new HubError("connector_not_found", `connector ${id} does not exist`);
    }
    const name = patch.name === undefined ? current.name : connectorName(patch.name);
    let url = current.url;
    let urlChanged = false;
    if (patch.url !== undefined) {
      const checkedUrl = validateRemoteUrl(patch.url);
      if (!checkedUrl.ok) {
        throw new HubError("connector_invalid", `connector address: ${checkedUrl.message}`);
      }
      url = checkedUrl.url;
      urlChanged = url !== current.url;
    }
    const authKind =
      patch.authKind === undefined ? current.authKind : normalizeAuthKind(patch.authKind);
    const authKindChanged = authKind !== current.authKind;
    let headerName = current.headerName;
    let encryptedSecret: string | null | undefined = undefined;
    let secretChanged = false;
    let headerNameChanged = false;
    if (authKind === "none") {
      headerName = null;
      if (current.authKind !== "none" || current.hasSecret) {
        encryptedSecret = null;
        secretChanged = true;
      }
    } else if (authKind === "token") {
      headerName = null;
      if (patch.token !== undefined && patch.token !== "") {
        if (/[\r\n]/.test(patch.token)) {
          throw new HubError("connector_invalid", "access token must be one line");
        }
        encryptedSecret = await this.#encrypt("token", patch.token);
        secretChanged = true;
      } else if (authKindChanged) {
        throw new HubError("connector_invalid", "a new access token is required");
      }
    } else {
      const nextHeaderName = patch.headerName ?? current.headerName ?? "";
      const checkedHeader = validateHeaderName(nextHeaderName);
      if (!checkedHeader.ok) {
        throw new HubError("connector_invalid", checkedHeader.message);
      }
      headerName = checkedHeader.name;
      if (current.authKind === "header" && headerName !== current.headerName) {
        headerNameChanged = true;
      }
      if (patch.headerValue !== undefined && patch.headerValue !== "") {
        const checkedValue = validateHeaderValue(patch.headerValue);
        if (!checkedValue.ok) {
          throw new HubError("connector_invalid", checkedValue.message);
        }
        encryptedSecret = await this.#encrypt("header", checkedValue.value);
        secretChanged = true;
      } else if (authKindChanged) {
        throw new HubError("connector_invalid", "a new header value is required");
      }
    }
    if (authKindChanged && (authKind === "token" || authKind === "header") && !secretChanged) {
      throw new HubError("connector_invalid", "a new secret is required when changing auth");
    }
    const authChanged = authKindChanged || secretChanged || headerNameChanged;
    this.store.updateConnector(id, {
      name,
      url,
      authKind,
      headerName,
      ...(encryptedSecret !== undefined ? { encryptedSecret } : {}),
      status: urlChanged || authChanged ? "untested" : current.status,
      ...(urlChanged || authChanged ? { lastError: null, toolsSyncedAt: null } : {}),
    });
    if (urlChanged || authChanged) {
      this.store.clearConnectorTools(id, "untested");
    }
    return this.getConnector(id);
  }

  deleteConnector(id: string): boolean {
    if (!this.store.deleteConnector(id)) {
      throw new HubError("connector_not_found", `connector ${id} does not exist`);
    }
    return true;
  }

  async refreshConnector(id: string): Promise<ApiConnector> {
    const current = this.store.getConnector(id);
    if (!current) {
      throw new HubError("connector_not_found", `connector ${id} does not exist`);
    }
    let auth: ConnectorAuth = { kind: "none" };
    try {
      auth = await this.#authFor(current);
      const client = new StreamableHttpMcpClient({
        url: current.url,
        auth,
        deadlineMs: 60_000,
      });
      const listed = await client.listTools({ maxTools: 100 });
      const tools = sanitizeConnectorTools(listed);
      this.store.replaceConnectorTools(id, tools, { status: "ready", lastError: null });
    } catch (error) {
      const message = truncateText(this.#redact(safeErrorText(error), auth));
      this.store.setConnectorStatus(id, { status: "error", lastError: message });
    }
    return this.getConnector(id);
  }

  setBotEnabled(connectorId: string, botId: string, enabled: boolean): ApiConnector {
    if (!this.store.getConnector(connectorId)) {
      throw new HubError("connector_not_found", `connector ${connectorId} does not exist`);
    }
    if (!this.store.botExists(botId)) {
      throw new HubError("bot_not_found", `bot ${botId} does not exist`);
    }
    this.store.setBotConnectorEnabled(connectorId, botId, enabled);
    return this.getConnector(connectorId);
  }

  setToolPolicy(
    connectorId: string,
    botId: string,
    toolName: string,
    policy: unknown,
  ): ApiConnector {
    if (policy !== "off" && policy !== "ask" && policy !== "allow") {
      throw new HubError("connector_invalid", "tool policy must be off, ask, or allow");
    }
    if (!this.store.getConnector(connectorId)) {
      throw new HubError("connector_not_found", `connector ${connectorId} does not exist`);
    }
    if (!this.store.botExists(botId)) {
      throw new HubError("bot_not_found", `bot ${botId} does not exist`);
    }
    try {
      this.store.setBotConnectorToolPolicy(connectorId, botId, toolName, policy);
    } catch (error) {
      throw new HubError(
        "connector_tool_not_found",
        error instanceof Error ? error.message : `connector tool '${toolName}' does not exist`,
      );
    }
    return this.getConnector(connectorId);
  }

  listToolsForBot(botId: string): ConnectorToolsForBot[] {
    return this.store.listConnectorToolsForBot(botId);
  }

  getToolAccess(connectorId: string, botId: string, toolName: string) {
    return this.store.getConnectorToolAccess(connectorId, botId, toolName);
  }

  async callTool(input: ConnectorCallInput): Promise<ConnectorCallResult> {
    const access = this.store.getConnectorToolAccess(
      input.connectorId,
      input.botId,
      input.toolName,
    );
    if (!access.ok) {
      return { ok: false, code: access.code, error: access.message };
    }
    if (access.access.policy === "ask") {
      if (!input.approvalId) {
        return {
          ok: false,
          code: "approval_required",
          error: "An owner approval is required before running this connector tool.",
        };
      }
      const approval = this.approvals.getApproval(input.approvalId);
      if (
        !approval ||
        approval.kind !== "connector" ||
        approval.connectorId !== input.connectorId ||
        approval.botId !== input.botId ||
        approval.runId !== input.runId ||
        approval.toolName !== input.toolName ||
        approval.status !== "approved" ||
        (approval.decision !== "allow_once" && approval.decision !== "always_allow")
      ) {
        return {
          ok: false,
          code: "approval_required",
          error: "The connector approval is missing, denied, or expired.",
        };
      }
      if (!approvalArgumentsMatch(approval.argumentsJson, input.arguments)) {
        return {
          ok: false,
          code: "approval_arguments_mismatch",
          error:
            "The approved arguments differ from the arguments being run, so the connector tool was not run. Ask for a new approval.",
        };
      }
    }
    let auth: ConnectorAuth;
    try {
      auth = await this.#authFor(access.access.connector);
    } catch (error) {
      return {
        ok: false,
        code: "connector_secret_missing",
        error: this.#redact(safeErrorText(error), authSafeFallback()),
      };
    }
    const previous = this.#pending.get(input.callId);
    if (previous) previous.abort("cancelled");
    const controller = new AbortController();
    this.#pending.set(input.callId, controller);
    try {
      const client = new StreamableHttpMcpClient({
        url: access.access.connector.url,
        auth,
        deadlineMs: input.deadlineMs ?? 60_000,
      });
      const result = await client.callTool(input.toolName, input.arguments, {
        signal: controller.signal,
      });
      return {
        ok: true,
        text: this.#redact(result.text, auth),
        images: result.images,
        isError: result.isError,
      };
    } catch (error) {
      const message = this.#redact(safeErrorText(error), auth);
      if (error instanceof ConnectorClientError) {
        const code =
          error.code === "http_error" || error.code === "protocol_error"
            ? "connector_error"
            : error.code;
        return { ok: false, code, error: message };
      }
      return { ok: false, code: "connector_error", error: message };
    } finally {
      if (this.#pending.get(input.callId) === controller) {
        this.#pending.delete(input.callId);
      }
    }
  }

  cancelCall(callId: string): void {
    const controller = this.#pending.get(callId);
    if (controller) controller.abort("cancelled");
  }
}

function authSafeFallback(): ConnectorAuth {
  return { kind: "none" };
}
