import type {
  ConnectorAuthKind,
  ConnectorStatus,
  ConnectorToolPolicy,
} from "@tinybots/protocol";
import type { SqlDatabase } from "../hub/schema";
import type {
  ConnectorToolsForBot,
  StoredConnectorTool,
} from "./model";
import type { OAuthStateInput } from "./oauth";

export interface ConnectorRecord {
  id: string;
  name: string;
  url: string;
  authKind: ConnectorAuthKind;
  /** True when this connector uses browser sign-in. */
  oauth: boolean;
  /** Bumped whenever a sign-in write must no longer land. */
  oauthGeneration: number;
  /** Non-secret sign-in endpoints and registration; never tokens. */
  oauthJson: string | null;
  headerName: string | null;
  hasSecret: boolean;
  status: ConnectorStatus;
  lastError: string | null;
  toolsSyncedAt: number | null;
  createdAt: number;
  updatedAt: number;
  lastUsedAt: number | null;
}

export interface ConnectorRow extends Record<string, SqlStorageValue> {
  id: string;
  name: string;
  url: string;
  auth_kind: string;
  oauth: number;
  oauth_generation: number;
  oauth_json: string | null;
  header_name: string | null;
  encrypted_secret: string | null;
  status: string;
  last_error: string | null;
  tools_synced_at: number | null;
  created_at: number;
  updated_at: number;
  last_used_at: number | null;
}

interface ConnectorToolRow extends Record<string, SqlStorageValue> {
  connector_id: string;
  name: string;
  description: string;
  input_schema_json: string;
  readonly: number;
  ordinal: number;
}

export interface OAuthStateRow extends Record<string, SqlStorageValue> {
  state_hash: string;
  binding_hash: string;
  device_id: string;
  connector_id: string;
  issuer: string;
  generation: number;
  resource: string | null;
  encrypted_verifier: string;
  redirect_uri: string;
  scope: string | null;
  created_at: number;
  expires_at: number;
}

export interface ConnectorBotSettingsRow {
  botId: string;
  enabled: boolean;
  tools: Record<string, ConnectorToolPolicy>;
}

export interface ConnectorToolAccess {
  connector: ConnectorRecord;
  tool: StoredConnectorTool;
  policy: ConnectorToolPolicy;
}

export function newConnectorId(): string {
  return `conn_${crypto.randomUUID()}`;
}

function parsePolicy(value: unknown): ConnectorToolPolicy {
  return value === "off" || value === "allow" ? value : "ask";
}

function parseSchema(json: string): Record<string, unknown> {
  try {
    const parsed: unknown = JSON.parse(json);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : { type: "object", properties: {} };
  } catch {
    return { type: "object", properties: {} };
  }
}

function rowToConnector(row: ConnectorRow): ConnectorRecord {
  const oauth = row.oauth === 1;
  const authKind: ConnectorAuthKind = oauth
    ? "oauth"
    : row.auth_kind === "token" || row.auth_kind === "header"
      ? row.auth_kind
      : "none";
  const status: ConnectorStatus =
    row.status === "ready" || row.status === "error" ? row.status : "untested";
  return {
    id: row.id,
    name: row.name,
    url: row.url,
    authKind,
    oauth,
    oauthGeneration: row.oauth_generation ?? 0,
    oauthJson: row.oauth_json ?? null,
    headerName: row.header_name,
    hasSecret: Boolean(row.encrypted_secret),
    status,
    lastError: row.last_error,
    toolsSyncedAt: row.tools_synced_at,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    lastUsedAt: row.last_used_at ?? null,
  };
}

export class ConnectorStore {
  constructor(
    private readonly sql: SqlDatabase,
    private readonly options: {
      now?: () => number;
      transactionSync?: <T>(fn: () => T) => T;
    } = {},
  ) {}

  #now(): number {
    return this.options.now ? this.options.now() : Date.now();
  }

  #tx<T>(fn: () => T): T {
    return this.options.transactionSync ? this.options.transactionSync(fn) : fn();
  }

  createConnector(input: {
    id?: string;
    name: string;
    url: string;
    authKind: ConnectorAuthKind;
    oauth?: boolean;
    oauthJson?: string | null;
    headerName?: string | null;
    encryptedSecret?: string | null;
    status?: ConnectorStatus;
  }): ConnectorRecord {
    const name = input.name.trim();
    if (!name || name.length > 80) {
      throw new Error("connector name must be 1-80 characters");
    }
    const id = input.id ?? newConnectorId();
    const now = this.#now();
    this.sql.exec(
      `INSERT INTO connectors
         (id, name, url, auth_kind, oauth, oauth_json, header_name, encrypted_secret, status,
          last_error, tools_synced_at, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, NULL, ?, ?)`,
      id,
      name,
      input.url,
      input.oauth ? "token" : input.authKind,
      input.oauth ? 1 : 0,
      input.oauthJson ?? null,
      input.headerName ?? null,
      input.encryptedSecret ?? null,
      input.status ?? "untested",
      now,
      now,
    );
    return this.getConnector(id)!;
  }

  getConnector(id: string): ConnectorRecord | null {
    const row = this.sql
      .exec<ConnectorRow>("SELECT * FROM connectors WHERE id = ?", id)
      .toArray()[0];
    return row ? rowToConnector(row) : null;
  }

  getConnectorRow(id: string): ConnectorRow | null {
    return (
      this.sql.exec<ConnectorRow>("SELECT * FROM connectors WHERE id = ?", id).toArray()[0] ?? null
    );
  }

  getConnectorSecret(id: string): string | null {
    return this.getConnectorRow(id)?.encrypted_secret ?? null;
  }

  listConnectors(): ConnectorRecord[] {
    return this.sql
      .exec<ConnectorRow>("SELECT * FROM connectors ORDER BY created_at ASC, rowid ASC")
      .toArray()
      .map(rowToConnector);
  }

  updateConnector(
    id: string,
    patch: {
      name?: string;
      url?: string;
      authKind?: ConnectorAuthKind;
      oauth?: boolean;
      oauthJson?: string | null;
      headerName?: string | null;
      encryptedSecret?: string | null;
      status?: ConnectorStatus;
      lastError?: string | null;
      toolsSyncedAt?: number | null;
    },
  ): ConnectorRecord {
    const current = this.getConnector(id);
    if (!current) throw new Error("connector does not exist");
    const row = this.getConnectorRow(id)!;
    const name = patch.name === undefined ? current.name : patch.name.trim();
    if (!name || name.length > 80) {
      throw new Error("connector name must be 1-80 characters");
    }
    const url = patch.url ?? current.url;
    const oauth = patch.oauth === undefined ? current.oauth : patch.oauth;
    const authKind = patch.authKind ?? current.authKind;
    const oauthJson =
      patch.oauthJson === undefined ? current.oauthJson : patch.oauthJson;
    const headerName = patch.headerName === undefined ? current.headerName : patch.headerName;
    const encryptedSecret =
      patch.encryptedSecret === undefined ? row.encrypted_secret : patch.encryptedSecret;
    const status = patch.status ?? current.status;
    const lastError = patch.lastError === undefined ? current.lastError : patch.lastError;
    const toolsSyncedAt =
      patch.toolsSyncedAt === undefined ? current.toolsSyncedAt : patch.toolsSyncedAt;
    this.sql.exec(
      `UPDATE connectors
         SET name = ?, url = ?, auth_kind = ?, oauth = ?, oauth_json = ?,
             header_name = ?, encrypted_secret = ?,
             status = ?, last_error = ?, tools_synced_at = ?, updated_at = ?
       WHERE id = ?`,
      name,
      url,
      oauth ? "token" : authKind === "oauth" ? "token" : authKind,
      oauth ? 1 : 0,
      oauthJson,
      headerName,
      encryptedSecret,
      status,
      lastError,
      toolsSyncedAt,
      this.#now(),
      id,
    );
    return this.getConnector(id)!;
  }

  markConnectorUsed(id: string): void {
    this.sql.exec("UPDATE connectors SET last_used_at = ? WHERE id = ?", this.#now(), id);
  }

  deleteConnector(id: string): boolean {
    if (!this.getConnector(id)) return false;
    return this.#tx(() => {
      this.sql.exec("DELETE FROM connector_tools WHERE connector_id = ?", id);
      this.sql.exec("DELETE FROM bot_connectors WHERE connector_id = ?", id);
      this.sql.exec("DELETE FROM bot_connector_tools WHERE connector_id = ?", id);
      this.sql.exec("DELETE FROM connector_oauth_states WHERE connector_id = ?", id);
      this.sql.exec("DELETE FROM connectors WHERE id = ?", id);
      return true;
    });
  }

  clearConnectorTools(id: string, status: ConnectorStatus = "untested"): void {
    this.#tx(() => {
      this.sql.exec("DELETE FROM connector_tools WHERE connector_id = ?", id);
      this.sql.exec("DELETE FROM bot_connector_tools WHERE connector_id = ?", id);
      this.sql.exec(
        "UPDATE connectors SET status = ?, last_error = NULL, tools_synced_at = NULL, updated_at = ? WHERE id = ?",
        status,
        this.#now(),
        id,
      );
    });
  }

  replaceConnectorTools(
    connectorId: string,
    tools: readonly StoredConnectorTool[],
    result: { status: ConnectorStatus; lastError: string | null },
  ): void {
    const now = this.#now();
    this.#tx(() => {
      this.sql.exec("DELETE FROM connector_tools WHERE connector_id = ?", connectorId);
      const kept = new Set<string>();
      for (let index = 0; index < tools.length; index += 1) {
        const tool = tools[index]!;
        kept.add(tool.name);
        this.sql.exec(
          `INSERT INTO connector_tools
             (connector_id, name, description, input_schema_json, readonly, ordinal)
           VALUES (?, ?, ?, ?, ?, ?)`,
          connectorId,
          tool.name,
          tool.description,
          JSON.stringify(tool.inputSchema),
          tool.readonly ? 1 : 0,
          index,
        );
      }
      const policies = this.sql
        .exec<{ tool_name: string }>(
          "SELECT tool_name FROM bot_connector_tools WHERE connector_id = ?",
          connectorId,
        )
        .toArray();
      for (const policy of policies) {
        if (!kept.has(policy.tool_name)) {
          this.sql.exec(
            "DELETE FROM bot_connector_tools WHERE connector_id = ? AND tool_name = ?",
            connectorId,
            policy.tool_name,
          );
        }
      }
      this.sql.exec(
        `UPDATE connectors
           SET status = ?, last_error = ?, tools_synced_at = ?, updated_at = ?
         WHERE id = ?`,
        result.status,
        result.lastError,
        result.status === "ready" ? now : null,
        now,
        connectorId,
      );
    });
  }

  setConnectorStatus(
    connectorId: string,
    result: { status: ConnectorStatus; lastError: string | null },
  ): void {
    this.sql.exec(
      `UPDATE connectors
         SET status = ?, last_error = ?, updated_at = ?
       WHERE id = ?`,
      result.status,
      result.lastError,
      this.#now(),
      connectorId,
    );
  }

  getConnectorTools(connectorId: string): StoredConnectorTool[] {
    return this.sql
      .exec<ConnectorToolRow>(
        `SELECT * FROM connector_tools WHERE connector_id = ?
         ORDER BY ordinal ASC, name ASC`,
        connectorId,
      )
      .toArray()
      .map((row) => ({
        name: row.name,
        description: row.description,
        inputSchema: parseSchema(row.input_schema_json),
        readonly: row.readonly === 1,
      }));
  }

  getConnectorTool(connectorId: string, toolName: string): StoredConnectorTool | null {
    const row = this.sql
      .exec<ConnectorToolRow>(
        "SELECT * FROM connector_tools WHERE connector_id = ? AND name = ?",
        connectorId,
        toolName,
      )
      .toArray()[0];
    return row
      ? {
          name: row.name,
          description: row.description,
          inputSchema: parseSchema(row.input_schema_json),
          readonly: row.readonly === 1,
        }
      : null;
  }

  #policyFor(connectorId: string, botId: string, toolName: string): ConnectorToolPolicy {
    const row = this.sql
      .exec<{ policy: string }>(
        "SELECT policy FROM bot_connector_tools WHERE connector_id = ? AND bot_id = ? AND tool_name = ?",
        connectorId,
        botId,
        toolName,
      )
      .toArray()[0];
    return parsePolicy(row?.policy);
  }

  isBotConnectorEnabled(connectorId: string, botId: string): boolean {
    const row = this.sql
      .exec<{ enabled: number }>(
        "SELECT enabled FROM bot_connectors WHERE connector_id = ? AND bot_id = ?",
        connectorId,
        botId,
      )
      .toArray()[0];
    return row?.enabled === 1;
  }

  listConnectorToolsForBot(botId: string): ConnectorToolsForBot[] {
    const connectors = this.sql
      .exec<ConnectorRow & { enabled: number }>(
        `SELECT c.*, bc.enabled AS enabled
           FROM bot_connectors bc
           JOIN connectors c ON c.id = bc.connector_id
          WHERE bc.bot_id = ? AND bc.enabled = 1
          ORDER BY c.created_at ASC, c.rowid ASC`,
        botId,
      )
      .toArray();
    const out: ConnectorToolsForBot[] = [];
    for (const row of connectors) {
      const connector = rowToConnector(row);
      const tools = this.getConnectorTools(connector.id).map((tool) => ({
        ...tool,
        policy: this.#policyFor(connector.id, botId, tool.name),
      }));
      out.push({
        connectorId: connector.id,
        connectorName: connector.name,
        tools,
      });
    }
    return out;
  }

  getConnectorToolAccess(
    connectorId: string,
    botId: string,
    toolName: string,
  ):
    | { ok: true; access: ConnectorToolAccess }
    | { ok: false; code: string; message: string } {
    const connector = this.getConnector(connectorId);
    if (!connector) {
      return { ok: false, code: "connector_not_found", message: "connector does not exist" };
    }
    const tool = this.getConnectorTool(connectorId, toolName);
    if (!tool) {
      return {
        ok: false,
        code: "connector_tool_not_found",
        message: `tool '${toolName}' does not exist on connector '${connector.name}'`,
      };
    }
    if (!this.isBotConnectorEnabled(connectorId, botId)) {
      return {
        ok: false,
        code: "connector_disabled",
        message: `connector '${connector.name}' is off for this bot`,
      };
    }
    const policy = this.#policyFor(connectorId, botId, toolName);
    if (policy === "off") {
      return {
        ok: false,
        code: "connector_tool_off",
        message: `tool '${toolName}' is off for this bot`,
      };
    }
    return { ok: true, access: { connector, tool, policy } };
  }

  listConnectorBotSettings(connectorId: string): ConnectorBotSettingsRow[] {
    const enabledRows = this.sql
      .exec<{ bot_id: string; enabled: number }>(
        "SELECT bot_id, enabled FROM bot_connectors WHERE connector_id = ?",
        connectorId,
      )
      .toArray();
    const enabledByBot = new Map(enabledRows.map((row) => [row.bot_id, row.enabled === 1]));
    const policyRows = this.sql
      .exec<{ bot_id: string; tool_name: string; policy: string }>(
        "SELECT bot_id, tool_name, policy FROM bot_connector_tools WHERE connector_id = ?",
        connectorId,
      )
      .toArray();
    const byBot = new Map<string, Record<string, ConnectorToolPolicy>>();
    for (const row of policyRows) {
      const tools = byBot.get(row.bot_id) ?? {};
      tools[row.tool_name] = parsePolicy(row.policy);
      byBot.set(row.bot_id, tools);
    }
    const botIds = new Set<string>([...enabledByBot.keys(), ...byBot.keys()]);
    return [...botIds].map((botId) => ({
      botId,
      enabled: enabledByBot.get(botId) ?? false,
      tools: byBot.get(botId) ?? {},
    }));
  }

  setBotConnectorEnabled(connectorId: string, botId: string, enabled: boolean): void {
    if (!this.getConnector(connectorId)) throw new Error("connector does not exist");
    this.sql.exec(
      `INSERT INTO bot_connectors (connector_id, bot_id, enabled)
       VALUES (?, ?, ?)
       ON CONFLICT(connector_id, bot_id) DO UPDATE SET enabled = excluded.enabled`,
      connectorId,
      botId,
      enabled ? 1 : 0,
    );
  }

  setBotConnectorToolPolicy(
    connectorId: string,
    botId: string,
    toolName: string,
    policy: ConnectorToolPolicy,
  ): void {
    if (!this.getConnector(connectorId)) throw new Error("connector does not exist");
    if (!this.getConnectorTool(connectorId, toolName)) {
      throw new Error(`connector tool '${toolName}' does not exist`);
    }
    this.sql.exec(
      `INSERT INTO bot_connector_tools (connector_id, bot_id, tool_name, policy)
       VALUES (?, ?, ?, ?)
       ON CONFLICT(connector_id, bot_id, tool_name) DO UPDATE SET policy = excluded.policy`,
      connectorId,
      botId,
      toolName,
      policy,
    );
  }

  getBotConnectorToolPolicy(
    connectorId: string,
    botId: string,
    toolName: string,
  ): ConnectorToolPolicy {
    return this.#policyFor(connectorId, botId, toolName);
  }

  // -------------------------------------------------------------------------
  // Browser sign-in state and tokens
  // -------------------------------------------------------------------------

  setConnectorOAuth(
    id: string,
    input: {
      oauthJson: string | null;
      encryptedSecret?: string | null;
      status?: ConnectorStatus;
      lastError?: string | null;
      toolsSyncedAt?: number | null;
    },
  ): void {
    const current = this.getConnector(id);
    if (!current) throw new Error("connector does not exist");
    const row = this.getConnectorRow(id)!;
    this.sql.exec(
      `UPDATE connectors
         SET auth_kind = 'token', oauth = 1, oauth_json = ?, header_name = NULL,
             encrypted_secret = ?, status = ?, last_error = ?, tools_synced_at = ?,
             updated_at = ?
       WHERE id = ?`,
      input.oauthJson,
      input.encryptedSecret === undefined ? row.encrypted_secret : input.encryptedSecret,
      input.status ?? current.status,
      input.lastError === undefined ? current.lastError : input.lastError,
      input.toolsSyncedAt === undefined ? current.toolsSyncedAt : input.toolsSyncedAt,
      this.#now(),
      id,
    );
  }

  clearConnectorOAuth(id: string, status: ConnectorStatus = "untested"): void {
    this.sql.exec(
      `UPDATE connectors
         SET oauth = 1, oauth_json = NULL, auth_kind = 'token', header_name = NULL,
             encrypted_secret = NULL, status = ?, last_error = NULL,
             tools_synced_at = NULL, updated_at = ?
       WHERE id = ?`,
      status,
      this.#now(),
      id,
    );
    this.sql.exec("DELETE FROM connector_oauth_states WHERE connector_id = ?", id);
  }

  createOAuthState(input: OAuthStateInput): void {
    this.sql.exec(
      `INSERT OR REPLACE INTO connector_oauth_states
         (state_hash, binding_hash, device_id, connector_id, issuer, generation,
          resource, encrypted_verifier, redirect_uri, scope, created_at, expires_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      input.stateHash,
      input.bindingHash,
      input.deviceId,
      input.connectorId,
      input.issuer,
      input.generation,
      input.resource,
      input.encryptedVerifier,
      input.redirectUri,
      input.scope,
      input.createdAt,
      input.expiresAt,
    );
  }

  bumpOAuthGeneration(id: string): number {
    return this.#tx(() => {
      this.sql.exec(
        "UPDATE connectors SET oauth_generation = oauth_generation + 1, updated_at = ? WHERE id = ?",
        this.#now(),
        id,
      );
      return this.getConnector(id)?.oauthGeneration ?? 0;
    });
  }

  /**
   * Stores tokens or reauthentication state only when the connector still has
   * the generation the in-flight work started with. The read and write are one
   * synchronous transaction; callers encrypt before entering it.
   */
  setConnectorOAuthIfGeneration(
    id: string,
    expectedGeneration: number,
    input: {
      oauthJson: string | null;
      encryptedSecret?: string | null;
      status?: ConnectorStatus;
      lastError?: string | null;
      toolsSyncedAt?: number | null;
      /** Completing a sign-in invalidates older in-flight refreshes. */
      advanceGeneration?: boolean;
    },
  ): boolean {
    return this.#tx(() => {
      const row = this.getConnectorRow(id);
      if (!row || (row.oauth_generation ?? 0) !== expectedGeneration) {
        return false;
      }
      this.setConnectorOAuth(id, input);
      if (input.advanceGeneration) {
        this.sql.exec(
          "UPDATE connectors SET oauth_generation = oauth_generation + 1, updated_at = ? WHERE id = ?",
          this.#now(),
          id,
        );
      }
      return true;
    });
  }

  deleteOAuthStates(connectorId: string): void {
    this.sql.exec(
      "DELETE FROM connector_oauth_states WHERE connector_id = ?",
      connectorId,
    );
  }

  isDeviceActive(deviceId: string): boolean {
    return (
      this.sql
        .exec<{ id: string }>(
          "SELECT id FROM devices WHERE id = ? AND revoked_at IS NULL",
          deviceId,
        )
        .toArray().length > 0
    );
  }

  takeOAuthState(stateHash: string): OAuthStateRow | null {
    return this.#tx(() => {
      const row =
        this.sql
          .exec<OAuthStateRow>(
            "SELECT * FROM connector_oauth_states WHERE state_hash = ?",
            stateHash,
          )
          .toArray()[0] ?? null;
      if (row) {
        this.sql.exec("DELETE FROM connector_oauth_states WHERE state_hash = ?", stateHash);
      }
      return row;
    });
  }

  deleteExpiredOAuthStates(now: number): void {
    this.sql.exec("DELETE FROM connector_oauth_states WHERE expires_at <= ?", now);
  }

  listBotIds(): string[] {
    return this.sql
      .exec<{ id: string }>("SELECT id FROM bots ORDER BY created_at ASC, rowid ASC")
      .toArray()
      .map((row) => row.id);
  }

  botExists(botId: string): boolean {
    return (
      this.sql.exec<{ id: string }>("SELECT id FROM bots WHERE id = ?", botId).toArray().length > 0
    );
  }
}
