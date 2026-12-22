import type {
  AuthenticationResponseJSON,
  PublicKeyCredentialCreationOptionsJSON,
  PublicKeyCredentialRequestOptionsJSON,
  RegistrationResponseJSON,
} from "@simplewebauthn/browser";
import type {
  ApiApproval,
  ApiApprovalDecision,
  ApiBlocked,
  ApiBot,
  ApiChatGptDeviceLogin,
  ApiCodexModelCatalog,
  ApiConnection,
  ApiConnector,
  ApiCreateRoutineRequest,
  ApiEvent,
  ApiGatewayList,
  ApiGatewayModelCatalog,
  ApiHistory,
  ApiMemory,
  ApiModelConnectionsResponse,
  ApiPushConfig,
  ApiPushSubscription,
  ApiProviderModelCatalog,
  ApiPushTestResult,
  ApiRunRoutineResult,
  ApiRoutine,
  ApiSendResult,
  ApiSession,
  ApiUpdateRoutineRequest,
  ApiUsageSettings,
  ApiUsageSettingsPatch,
  ApiUsageSummary,
  MachineDeleteResponse,
  MachineListResponse,
  MachineResponse,
  PairingCodeResponse,
} from "@tinybots/protocol";

export class LiveApiError extends Error {
  readonly status: number;
  readonly code: string;

  constructor(status: number, code: string, message: string) {
    super(message);
    this.name = "LiveApiError";
    this.status = status;
    this.code = code;
  }
}

export interface LiveDevice {
  id: string;
  label: string;
  createdAt: number;
  lastSeenAt: number | null;
  revokedAt: number | null;
  current?: boolean;
}

export interface LivePasskeyUse {
  deviceId: string;
  label: string;
}

export interface LivePasskey {
  id: string;
  name: string;
  createdAt: number;
  lastUsedAt: number | null;
  deviceId?: string;
  usedBy?: LivePasskeyUse[];
  unknownUse?: boolean;
}

export interface LivePasskeyChoice {
  passkeyIds: string[];
  knownUse: Array<{ passkeyId: string; deviceIds: string[] }>;
}

export interface LiveDeviceRemovalChoice {
  /** Omitting the choice keeps the passkeys, as older clients do. */
  passkeys?: "keep" | "remove";
  passkeyIds?: string[];
  knownUse?: Array<{ passkeyId: string; deviceIds: string[] }>;
}

export interface LiveDeviceRemovalResult {
  device: LiveDevice;
  removedPasskeys?: number;
}

export interface LiveInvite {
  code: string;
  url: string;
  expiresAt: number;
}

export interface LiveEventHandlers {
  onEvent(event: ApiEvent): void;
  onStatus(status: "connecting" | "open" | "closed"): void;
}

export interface LiveTransport {
  readonly baseUrl?: string;
  getBots(): Promise<{ bots: ApiBot[] }>;
  getBot(botId: string): Promise<{ bot: ApiBot }>;
  createBot(input: {
    name: string;
    themeColor?: string;
    avatar?: string;
    personality?: string;
    soul?: string;
    modelConnectionId?: string | null;
    modelId?: string | null;
    autoMemory?: boolean;
    maxTurns?: number | null;
    runTokenLimit?: number | null;
    runMoneyLimitUsd?: number | null;
    routineCaps?: boolean;
  }): Promise<{ bot: ApiBot }>;
  updateBot(
    botId: string,
    patch: {
      name?: string;
      themeColor?: string;
      avatar?: string;
      personality?: string;
      soul?: string;
      modelConnectionId?: string | null;
      modelId?: string | null;
      autoMemory?: boolean;
      pinnedMachineId?: string | null;
      maxTurns?: number | null;
      runTokenLimit?: number | null;
      runMoneyLimitUsd?: number | null;
      routineCaps?: boolean;
    },
  ): Promise<{ bot: ApiBot }>;
  getSessions(botId: string): Promise<{ sessions: ApiSession[] }>;
  createSession(botId: string, title?: string): Promise<{ session: ApiSession }>;
  renameSession(botId: string, sessionId: string, title: string): Promise<{ session: ApiSession }>;
  deleteSession(botId: string, sessionId: string): Promise<{ deleted: boolean }>;
  getHistory(botId: string, sessionId: string): Promise<ApiHistory>;
  sendMessage(
    botId: string,
    sessionId: string,
    body: { text: string; clientId?: string; timeZone?: string },
  ): Promise<ApiSendResult>;
  setSessionPresence(
    botId: string,
    sessionId: string,
    viewing: boolean,
  ): Promise<{ ok: boolean; viewing: boolean }>;
  clickReply(
    botId: string,
    sessionId: string,
    messageId: string,
    elementId: string,
  ): Promise<ApiSendResult>;
  stop(botId: string, sessionId: string): Promise<{ stopped: boolean; runId?: string }>;
  pause(botId: string, sessionId: string): Promise<{ paused: boolean; runId?: string }>;
  resume(botId: string, sessionId: string): Promise<{ resumed: boolean; runId?: string }>;
  getConnections(): Promise<ApiModelConnectionsResponse>;
  getChatGptModels(): Promise<ApiCodexModelCatalog>;
  updateChatGptModel(modelId: string): Promise<{ connection: ApiConnection }>;
  putConnection(id: string, body: Record<string, unknown>): Promise<{ connection: ApiConnection }>;
  refreshConnection(id: string): Promise<{ connection: ApiConnection }>;
  deleteConnection(id: string): Promise<{ connection: ApiConnection }>;
  getConnectionModels(id: string): Promise<ApiProviderModelCatalog>;
  getGatewayGateways(): Promise<ApiGatewayList>;
  getGatewayModels(): Promise<ApiGatewayModelCatalog>;
  startChatGptDeviceLogin(): Promise<ApiChatGptDeviceLogin>;
  getChatGptDeviceLoginStatus(): Promise<ApiChatGptDeviceLogin>;
  cancelChatGptDeviceLogin(): Promise<ApiChatGptDeviceLogin>;
  getDevices(): Promise<{ devices: LiveDevice[] }>;
  createInvite(): Promise<LiveInvite>;
  revokeDevice(
    deviceId: string,
    choice?: LiveDeviceRemovalChoice,
  ): Promise<LiveDeviceRemovalResult>;
  logout(choice?: LiveDeviceRemovalChoice): Promise<{ ok: true }>;
  passkeyAvailable(): Promise<{ available: boolean }>;
  beginPasskeySignIn(): Promise<{ options: PublicKeyCredentialRequestOptionsJSON }>;
  finishPasskeySignIn(
    response: AuthenticationResponseJSON,
    label?: string,
  ): Promise<{ device: LiveDevice }>;
  listPasskeys(): Promise<{ passkeys: LivePasskey[] }>;
  beginPasskeyRegistration(
    name?: string,
  ): Promise<{ options: PublicKeyCredentialCreationOptionsJSON }>;
  finishPasskeyRegistration(
    response: RegistrationResponseJSON,
    name?: string,
  ): Promise<{ passkey: LivePasskey }>;
  deletePasskey(passkeyId: string, knownUsedBy?: string[]): Promise<{ deleted: boolean }>;
  getMachines(): Promise<MachineListResponse>;
  createPairingCode(): Promise<PairingCodeResponse>;
  renameMachine(machineId: string, name: string): Promise<MachineResponse>;
  deleteMachine(machineId: string): Promise<MachineDeleteResponse>;
  getMemories(botId: string): Promise<{ memories: ApiMemory[] }>;
  getConnectors(): Promise<{ connectors: ApiConnector[] }>;
  createConnector(input: {
    name: string;
    url: string;
    authKind: string;
    token?: string;
    headerName?: string;
    headerValue?: string;
  }): Promise<{ connector: ApiConnector }>;
  updateConnector(
    connectorId: string,
    patch: {
      name?: string;
      url?: string;
      authKind?: string;
      token?: string;
      headerName?: string;
      headerValue?: string;
    },
  ): Promise<{ connector: ApiConnector }>;
  deleteConnector(connectorId: string): Promise<{ deleted: boolean }>;
  testConnector(connectorId: string): Promise<{ connector: ApiConnector }>;
  beginConnectorSignIn(connectorId: string): Promise<{ authorizationUrl: string }>;
  signOutConnector(connectorId: string): Promise<{ connector: ApiConnector }>;
  setConnectorBotEnabled(
    connectorId: string,
    botId: string,
    enabled: boolean,
  ): Promise<{ connector: ApiConnector }>;
  setConnectorToolPolicy(
    connectorId: string,
    botId: string,
    toolName: string,
    policy: string,
  ): Promise<{ connector: ApiConnector }>;
  decideApproval(
    botId: string,
    approvalId: string,
    decision: ApiApprovalDecision,
  ): Promise<{ approval: ApiApproval }>;
  listApprovals(
    botId: string,
    status?: ApiApproval["status"],
  ): Promise<{ approvals: ApiApproval[] }>;
  createMemory(
    botId: string,
    input: { text: string; kind: string; scope: string },
  ): Promise<{ memory?: ApiMemory } & Partial<ApiMemory>>;
  updateMemory(memoryId: string, text: string): Promise<{ memory?: ApiMemory } & Partial<ApiMemory>>;
  deleteMemory(memoryId: string): Promise<{ memory?: ApiMemory } & Partial<ApiMemory>>;
  restoreMemory(memoryId: string): Promise<{ memory?: ApiMemory } & Partial<ApiMemory>>;
  getRoutines(botId?: string): Promise<{ routines: ApiRoutine[] }>;
  createRoutine(botId: string, input: ApiCreateRoutineRequest): Promise<{ routine: ApiRoutine }>;
  updateRoutine(id: string, patch: ApiUpdateRoutineRequest): Promise<{ routine: ApiRoutine }>;
  deleteRoutine(id: string): Promise<{ deleted: boolean; routine?: ApiRoutine }>;
  pauseRoutine(id: string): Promise<{ routine: ApiRoutine }>;
  resumeRoutine(id: string): Promise<{ routine: ApiRoutine }>;
  runRoutine(id: string): Promise<ApiRunRoutineResult>;
  getUsage(timeZone?: string): Promise<{ usage: ApiUsageSummary }>;
  saveUsageSettings(
    patch: ApiUsageSettingsPatch,
  ): Promise<{ usage: ApiUsageSummary; settings: ApiUsageSettings }>;
  acknowledgeUsageNotices(ids: string[]): Promise<{ ok: boolean; acknowledged: number }>;
  getPushConfig(endpoint?: string | null): Promise<ApiPushConfig>;
  savePushSubscription(
    subscription: ApiPushSubscription,
  ): Promise<ApiPushConfig & { subscribed: boolean }>;
  deletePushSubscription(
    endpoint: string | null,
  ): Promise<ApiPushConfig & { subscribed: boolean }>;
  sendTestPush(): Promise<ApiPushTestResult>;
  setRunNotifications(enabled: boolean, endpoint?: string | null): Promise<ApiPushConfig>;
  connectEvents(botId: string, getAfter: () => number, handlers: LiveEventHandlers): () => void;
}

export class LiveClient implements LiveTransport {
  readonly baseUrl: string;

  constructor(options: { baseUrl?: string } = {}) {
    this.baseUrl = options.baseUrl ?? "";
  }

  private async request<T>(
    path: string,
    init: RequestInit = {},
    tolerateStatuses: readonly number[] = [],
  ): Promise<T> {
    const headers = new Headers(init.headers);
    if (init.body !== undefined && !headers.has("content-type")) {
      headers.set("content-type", "application/json");
    }
    let response: Response;
    try {
      response = await fetch(`${this.baseUrl}${path}`, {
        ...init,
        headers,
        credentials: "include",
      });
    } catch {
      throw new LiveApiError(0, "network_error", "Network error. Check your connection.");
    }
    if (!response.ok && !tolerateStatuses.includes(response.status)) {
      let code = `http_${response.status}`;
      let message = response.statusText || "Request failed";
      try {
        const body = (await response.json()) as {
          error?: { code?: string; message?: string } | string;
          message?: string;
          code?: string;
        };
        if (body.error && typeof body.error === "object") {
          code = body.error.code ?? code;
          message = body.error.message ?? message;
        } else if (typeof body.error === "string") {
          code = typeof body.code === "string" ? body.code : code;
          message = body.error;
        } else if (typeof body.message === "string") {
          message = body.message;
        }
      } catch {
        // Keep the status fallback.
      }
      throw new LiveApiError(response.status, code, message);
    }
    return (await response.json()) as T;
  }

  private jsonBody(body: unknown): string {
    return JSON.stringify(body);
  }

  getBots(): Promise<{ bots: ApiBot[] }> {
    return this.request("/api/bots");
  }

  getBot(botId: string): Promise<{ bot: ApiBot }> {
    return this.request(`/api/bots/${encodeURIComponent(botId)}`);
  }

  createBot(input: {
    name: string;
    themeColor?: string;
    avatar?: string;
    personality?: string;
    soul?: string;
    modelConnectionId?: string | null;
    modelId?: string | null;
    autoMemory?: boolean;
    maxTurns?: number | null;
    runTokenLimit?: number | null;
    runMoneyLimitUsd?: number | null;
    routineCaps?: boolean;
  }): Promise<{ bot: ApiBot }> {
    return this.request("/api/bots", { method: "POST", body: this.jsonBody(input) });
  }

  updateBot(
    botId: string,
    patch: {
      name?: string;
      themeColor?: string;
      avatar?: string;
      personality?: string;
      soul?: string;
      modelConnectionId?: string | null;
      modelId?: string | null;
      autoMemory?: boolean;
      pinnedMachineId?: string | null;
      maxTurns?: number | null;
      runTokenLimit?: number | null;
      runMoneyLimitUsd?: number | null;
      routineCaps?: boolean;
    },
  ): Promise<{ bot: ApiBot }> {
    return this.request(`/api/bots/${encodeURIComponent(botId)}`, {
      method: "PATCH",
      body: this.jsonBody(patch),
    });
  }

  getSessions(botId: string): Promise<{ sessions: ApiSession[] }> {
    return this.request(`/api/bots/${encodeURIComponent(botId)}/sessions`);
  }

  createSession(botId: string, title = "New chat"): Promise<{ session: ApiSession }> {
    return this.request(`/api/bots/${encodeURIComponent(botId)}/sessions`, {
      method: "POST",
      body: this.jsonBody({ title }),
    });
  }

  renameSession(botId: string, sessionId: string, title: string): Promise<{ session: ApiSession }> {
    return this.request(`/api/bots/${encodeURIComponent(botId)}/sessions/${encodeURIComponent(sessionId)}`, {
      method: "PATCH",
      body: this.jsonBody({ title }),
    });
  }

  deleteSession(botId: string, sessionId: string): Promise<{ deleted: boolean }> {
    return this.request(`/api/bots/${encodeURIComponent(botId)}/sessions/${encodeURIComponent(sessionId)}`, {
      method: "DELETE",
    });
  }

  getHistory(botId: string, sessionId: string): Promise<ApiHistory> {
    return this.request(
      `/api/bots/${encodeURIComponent(botId)}/sessions/${encodeURIComponent(sessionId)}/messages`,
    );
  }

  sendMessage(
    botId: string,
    sessionId: string,
    body: { text: string; clientId?: string; timeZone?: string },
  ): Promise<ApiSendResult> {
    return this.request(
      `/api/bots/${encodeURIComponent(botId)}/sessions/${encodeURIComponent(sessionId)}/messages`,
      { method: "POST", body: this.jsonBody(body) },
      [400, 409],
    );
  }

  setSessionPresence(
    botId: string,
    sessionId: string,
    viewing: boolean,
  ): Promise<{ ok: boolean; viewing: boolean }> {
    return this.request(
      `/api/bots/${encodeURIComponent(botId)}/sessions/${encodeURIComponent(sessionId)}/presence`,
      { method: "POST", body: this.jsonBody({ viewing }) },
    );
  }

  clickReply(
    botId: string,
    sessionId: string,
    messageId: string,
    elementId: string,
  ): Promise<ApiSendResult> {
    return this.request(
      `/api/bots/${encodeURIComponent(botId)}/sessions/${encodeURIComponent(sessionId)}/messages/${encodeURIComponent(messageId)}/click`,
      { method: "POST", body: this.jsonBody({ elementId }) },
      [400, 409],
    );
  }

  stop(botId: string, sessionId: string): Promise<{ stopped: boolean; runId?: string }> {
    return this.request(
      `/api/bots/${encodeURIComponent(botId)}/sessions/${encodeURIComponent(sessionId)}/stop`,
      { method: "POST" },
    );
  }

  pause(botId: string, sessionId: string): Promise<{ paused: boolean; runId?: string }> {
    return this.request(
      `/api/bots/${encodeURIComponent(botId)}/sessions/${encodeURIComponent(sessionId)}/pause`,
      { method: "POST" },
    );
  }

  resume(botId: string, sessionId: string): Promise<{ resumed: boolean; runId?: string }> {
    return this.request(
      `/api/bots/${encodeURIComponent(botId)}/sessions/${encodeURIComponent(sessionId)}/resume`,
      { method: "POST" },
    );
  }

  getConnections(): Promise<ApiModelConnectionsResponse> {
    return this.request("/api/model/connections");
  }

  getChatGptModels(): Promise<ApiCodexModelCatalog> {
    return this.request("/api/model/connections/chatgpt_legacy/models");
  }

  updateChatGptModel(modelId: string): Promise<{ connection: ApiConnection }> {
    return this.request("/api/model/connections/chatgpt_legacy/model", {
      method: "PUT",
      body: this.jsonBody({ modelId }),
    });
  }

  putConnection(id: string, body: Record<string, unknown>): Promise<{ connection: ApiConnection }> {
    return this.request(`/api/model/connections/${encodeURIComponent(id)}`, {
      method: "PUT",
      body: this.jsonBody(body),
    });
  }

  refreshConnection(id: string): Promise<{ connection: ApiConnection }> {
    return this.request(
      `/api/model/connections/${encodeURIComponent(id)}/refresh`,
      { method: "POST" },
      [409],
    );
  }

  deleteConnection(id: string): Promise<{ connection: ApiConnection }> {
    return this.request(`/api/model/connections/${encodeURIComponent(id)}`, {
      method: "DELETE",
    });
  }

  getConnectionModels(id: string): Promise<ApiProviderModelCatalog> {
    return this.request(`/api/model/connections/${encodeURIComponent(id)}/models`);
  }

  getGatewayGateways(): Promise<ApiGatewayList> {
    return this.request("/api/model/connections/ai_gateway/gateways");
  }

  getGatewayModels(): Promise<ApiGatewayModelCatalog> {
    return this.request("/api/model/connections/ai_gateway/models");
  }

  startChatGptDeviceLogin(): Promise<ApiChatGptDeviceLogin> {
    return this.request("/api/model/connections/chatgpt_legacy/device/start", {
      method: "POST",
      body: this.jsonBody({}),
    });
  }

  getChatGptDeviceLoginStatus(): Promise<ApiChatGptDeviceLogin> {
    return this.request("/api/model/connections/chatgpt_legacy/device/status");
  }

  cancelChatGptDeviceLogin(): Promise<ApiChatGptDeviceLogin> {
    return this.request("/api/model/connections/chatgpt_legacy/device/cancel", {
      method: "POST",
      body: this.jsonBody({}),
    });
  }

  getDevices(): Promise<{ devices: LiveDevice[] }> {
    return this.request("/api/auth/devices");
  }

  createInvite(): Promise<LiveInvite> {
    return this.request("/api/auth/invites", { method: "POST" });
  }

  revokeDevice(
    deviceId: string,
    choice?: LiveDeviceRemovalChoice,
  ): Promise<LiveDeviceRemovalResult> {
    return this.request(`/api/auth/devices/${encodeURIComponent(deviceId)}`, {
      method: "DELETE",
      body: choice ? this.jsonBody(choice) : undefined,
    });
  }

  logout(choice?: LiveDeviceRemovalChoice): Promise<{ ok: true }> {
    return this.request("/api/auth/logout", {
      method: "POST",
      body: choice ? this.jsonBody(choice) : undefined,
    });
  }

  passkeyAvailable(): Promise<{ available: boolean }> {
    return this.request("/api/auth/passkey/available");
  }

  beginPasskeySignIn(): Promise<{ options: PublicKeyCredentialRequestOptionsJSON }> {
    return this.request("/api/auth/passkey/signin/options", { method: "POST" });
  }

  finishPasskeySignIn(
    response: AuthenticationResponseJSON,
    label?: string,
  ): Promise<{ device: LiveDevice }> {
    return this.request("/api/auth/passkey/signin/verify", {
      method: "POST",
      body: this.jsonBody({ response, label }),
    });
  }

  listPasskeys(): Promise<{ passkeys: LivePasskey[] }> {
    return this.request("/api/auth/passkeys");
  }

  beginPasskeyRegistration(
    name?: string,
  ): Promise<{ options: PublicKeyCredentialCreationOptionsJSON }> {
    return this.request("/api/auth/passkeys/register/options", {
      method: "POST",
      body: this.jsonBody({ name }),
    });
  }

  finishPasskeyRegistration(
    response: RegistrationResponseJSON,
    name?: string,
  ): Promise<{ passkey: LivePasskey }> {
    return this.request("/api/auth/passkeys/register/verify", {
      method: "POST",
      body: this.jsonBody({ response, name }),
    });
  }

  deletePasskey(passkeyId: string, knownUsedBy?: string[]): Promise<{ deleted: boolean }> {
    return this.request(`/api/auth/passkeys/${encodeURIComponent(passkeyId)}`, {
      method: "DELETE",
      body: knownUsedBy ? this.jsonBody({ knownUsedBy }) : undefined,
    });
  }

  getMachines(): Promise<MachineListResponse> {
    return this.request("/api/machines");
  }

  createPairingCode(): Promise<PairingCodeResponse> {
    return this.request("/api/machines/pairing-codes", { method: "POST" });
  }

  renameMachine(machineId: string, name: string): Promise<MachineResponse> {
    return this.request(`/api/machines/${encodeURIComponent(machineId)}`, {
      method: "PATCH",
      body: this.jsonBody({ name }),
    });
  }

  deleteMachine(machineId: string): Promise<MachineDeleteResponse> {
    return this.request(`/api/machines/${encodeURIComponent(machineId)}`, {
      method: "DELETE",
    });
  }

  getMemories(botId: string): Promise<{ memories: ApiMemory[] }> {
    return this.request(`/api/bots/${encodeURIComponent(botId)}/memories`);
  }

  createMemory(
    botId: string,
    input: { text: string; kind: string; scope: string },
  ): Promise<{ memory?: ApiMemory } & Partial<ApiMemory>> {
    return this.request(`/api/bots/${encodeURIComponent(botId)}/memories`, {
      method: "POST",
      body: this.jsonBody(input),
    });
  }

  updateMemory(
    memoryId: string,
    text: string,
  ): Promise<{ memory?: ApiMemory } & Partial<ApiMemory>> {
    return this.request(`/api/memories/${encodeURIComponent(memoryId)}`, {
      method: "PATCH",
      body: this.jsonBody({ text }),
    });
  }

  deleteMemory(memoryId: string): Promise<{ memory?: ApiMemory } & Partial<ApiMemory>> {
    return this.request(`/api/memories/${encodeURIComponent(memoryId)}`, { method: "DELETE" });
  }

  restoreMemory(
    memoryId: string,
  ): Promise<{ memory?: ApiMemory } & Partial<ApiMemory>> {
    return this.request(`/api/memories/${encodeURIComponent(memoryId)}/restore`, {
      method: "POST",
    });
  }

  getConnectors(): Promise<{ connectors: ApiConnector[] }> {
    return this.request("/api/connectors");
  }

  createConnector(input: {
    name: string;
    url: string;
    authKind: string;
    token?: string;
    headerName?: string;
    headerValue?: string;
  }): Promise<{ connector: ApiConnector }> {
    return this.request("/api/connectors", { method: "POST", body: this.jsonBody(input) });
  }

  updateConnector(
    connectorId: string,
    patch: {
      name?: string;
      url?: string;
      authKind?: string;
      token?: string;
      headerName?: string;
      headerValue?: string;
    },
  ): Promise<{ connector: ApiConnector }> {
    return this.request(`/api/connectors/${encodeURIComponent(connectorId)}`, {
      method: "PATCH",
      body: this.jsonBody(patch),
    });
  }

  deleteConnector(connectorId: string): Promise<{ deleted: boolean }> {
    return this.request(`/api/connectors/${encodeURIComponent(connectorId)}`, {
      method: "DELETE",
    });
  }

  testConnector(connectorId: string): Promise<{ connector: ApiConnector }> {
    return this.request(`/api/connectors/${encodeURIComponent(connectorId)}/test`, {
      method: "POST",
    });
  }

  beginConnectorSignIn(connectorId: string): Promise<{ authorizationUrl: string }> {
    return this.request(`/api/connectors/${encodeURIComponent(connectorId)}/sign-in`, {
      method: "POST",
    });
  }

  signOutConnector(connectorId: string): Promise<{ connector: ApiConnector }> {
    return this.request(`/api/connectors/${encodeURIComponent(connectorId)}/sign-out`, {
      method: "POST",
    });
  }

  setConnectorBotEnabled(
    connectorId: string,
    botId: string,
    enabled: boolean,
  ): Promise<{ connector: ApiConnector }> {
    return this.request(
      `/api/connectors/${encodeURIComponent(connectorId)}/bots/${encodeURIComponent(botId)}`,
      { method: "PUT", body: this.jsonBody({ enabled }) },
    );
  }

  setConnectorToolPolicy(
    connectorId: string,
    botId: string,
    toolName: string,
    policy: string,
  ): Promise<{ connector: ApiConnector }> {
    return this.request(
      `/api/connectors/${encodeURIComponent(connectorId)}/bots/${encodeURIComponent(botId)}/tools/${encodeURIComponent(toolName)}`,
      { method: "PUT", body: this.jsonBody({ policy }) },
    );
  }

  decideApproval(
    botId: string,
    approvalId: string,
    decision: ApiApprovalDecision,
  ): Promise<{ approval: ApiApproval }> {
    return this.request(
      `/api/bots/${encodeURIComponent(botId)}/approvals/${encodeURIComponent(approvalId)}`,
      { method: "POST", body: this.jsonBody({ decision }) },
    );
  }

  listApprovals(
    botId: string,
    status?: ApiApproval["status"],
  ): Promise<{ approvals: ApiApproval[] }> {
    const query = status ? `?status=${encodeURIComponent(status)}` : "";
    return this.request(`/api/bots/${encodeURIComponent(botId)}/approvals${query}`);
  }

  getRoutines(botId?: string): Promise<{ routines: ApiRoutine[] }> {
    const query = botId ? `?botId=${encodeURIComponent(botId)}` : "";
    return this.request(`/api/routines${query}`);
  }

  createRoutine(botId: string, input: ApiCreateRoutineRequest): Promise<{ routine: ApiRoutine }> {
    return this.request(`/api/bots/${encodeURIComponent(botId)}/routines`, {
      method: "POST",
      body: this.jsonBody(input),
    });
  }

  updateRoutine(id: string, patch: ApiUpdateRoutineRequest): Promise<{ routine: ApiRoutine }> {
    return this.request(`/api/routines/${encodeURIComponent(id)}`, {
      method: "PATCH",
      body: this.jsonBody(patch),
    });
  }

  deleteRoutine(id: string): Promise<{ deleted: boolean; routine?: ApiRoutine }> {
    return this.request(`/api/routines/${encodeURIComponent(id)}`, { method: "DELETE" });
  }

  pauseRoutine(id: string): Promise<{ routine: ApiRoutine }> {
    return this.request(`/api/routines/${encodeURIComponent(id)}/pause`, { method: "POST" });
  }

  resumeRoutine(id: string): Promise<{ routine: ApiRoutine }> {
    return this.request(`/api/routines/${encodeURIComponent(id)}/resume`, { method: "POST" });
  }

  runRoutine(id: string): Promise<ApiRunRoutineResult> {
    return this.request(
      `/api/routines/${encodeURIComponent(id)}/run`,
      { method: "POST" },
      [409],
    );
  }

  getUsage(timeZone?: string): Promise<{ usage: ApiUsageSummary }> {
    const query = timeZone ? `?timeZone=${encodeURIComponent(timeZone)}` : "";
    return this.request(`/api/usage${query}`);
  }

  saveUsageSettings(
    patch: ApiUsageSettingsPatch,
  ): Promise<{ usage: ApiUsageSummary; settings: ApiUsageSettings }> {
    return this.request("/api/usage/settings", {
      method: "PUT",
      body: this.jsonBody(patch),
    });
  }

  acknowledgeUsageNotices(ids: string[]): Promise<{ ok: boolean; acknowledged: number }> {
    return this.request("/api/usage/notices/ack", {
      method: "POST",
      body: this.jsonBody({ ids }),
    });
  }

  getPushConfig(endpoint?: string | null): Promise<ApiPushConfig> {
    const query = endpoint ? `?endpoint=${encodeURIComponent(endpoint)}` : "";
    return this.request(`/api/push${query}`);
  }

  savePushSubscription(
    subscription: ApiPushSubscription,
  ): Promise<ApiPushConfig & { subscribed: boolean }> {
    return this.request("/api/push/subscription", {
      method: "POST",
      body: this.jsonBody(subscription),
    });
  }

  deletePushSubscription(
    endpoint: string | null,
  ): Promise<ApiPushConfig & { subscribed: boolean }> {
    return this.request("/api/push/subscription", {
      method: "DELETE",
      body: this.jsonBody({ endpoint: endpoint ?? "" }),
    });
  }

  sendTestPush(): Promise<ApiPushTestResult> {
    return this.request("/api/push/test", { method: "POST" });
  }

  setRunNotifications(enabled: boolean, endpoint?: string | null): Promise<ApiPushConfig> {
    const query = endpoint ? `?endpoint=${encodeURIComponent(endpoint)}` : "";
    return this.request(`/api/push/preferences${query}`, {
      method: "PUT",
      body: this.jsonBody({ runNotifications: enabled }),
    });
  }

  connectEvents(
    botId: string,
    getAfter: () => number,
    handlers: LiveEventHandlers,
  ): () => void {
    let closed = false;
    let socket: WebSocket | null = null;
    let retryTimer: ReturnType<typeof setTimeout> | null = null;
    let pingTimer: ReturnType<typeof setInterval> | null = null;
    let attempt = 0;

    const resolveUrl = (): string => {
      const base = this.baseUrl
        ? new URL(this.baseUrl, typeof location !== "undefined" ? location.origin : "http://localhost")
        : typeof location !== "undefined"
          ? new URL(location.href)
          : new URL("http://localhost");
      const protocol = base.protocol === "https:" ? "wss:" : "ws:";
      return `${protocol}//${base.host}/api/bots/${encodeURIComponent(botId)}/events?after=${Math.max(0, Math.floor(getAfter()))}`;
    };

    const clearTimers = () => {
      if (retryTimer !== null) {
        clearTimeout(retryTimer);
        retryTimer = null;
      }
      if (pingTimer !== null) {
        clearInterval(pingTimer);
        pingTimer = null;
      }
    };

    const scheduleReconnect = () => {
      if (closed || retryTimer !== null) return;
      const delay = Math.min(5000, 500 * 2 ** attempt);
      attempt += 1;
      retryTimer = setTimeout(() => {
        retryTimer = null;
        connect();
      }, delay);
    };

    const connect = () => {
      if (closed) return;
      clearTimers();
      handlers.onStatus("connecting");
      let next: WebSocket;
      try {
        next = new WebSocket(resolveUrl());
      } catch {
        handlers.onStatus("closed");
        scheduleReconnect();
        return;
      }
      socket = next;
      next.onopen = () => {
        if (closed || socket !== next) return;
        attempt = 0;
        handlers.onStatus("open");
        pingTimer = setInterval(() => {
          if (socket === next && next.readyState === 1) {
            try {
              next.send("ping");
            } catch {
              // Ignore; close will trigger reconnect.
            }
          }
        }, 25_000);
      };
      next.onmessage = (message) => {
        if (closed || socket !== next) return;
        const raw = typeof message.data === "string" ? message.data : String(message.data);
        if (raw === "pong") return;
        let event: ApiEvent;
        try {
          event = JSON.parse(raw) as ApiEvent;
        } catch {
          return;
        }
        handlers.onEvent(event);
      };
      next.onerror = () => {
        if (socket === next) {
          try {
            next.close();
          } catch {
            // Ignore.
          }
        }
      };
      next.onclose = () => {
        if (socket !== next) return;
        socket = null;
        if (closed) return;
        handlers.onStatus("closed");
        scheduleReconnect();
      };
    };

    const reconnectNow = () => {
      if (closed) return;
      clearTimers();
      const old = socket;
      socket = null;
      if (old) {
        try {
          old.close();
        } catch {
          // Ignore.
        }
      }
      attempt = 0;
      connect();
    };

    const onVisible = () => {
      if (typeof document !== "undefined" && document.visibilityState === "visible") {
        reconnectNow();
      }
    };
    const onPageShow = () => reconnectNow();
    const onOnline = () => reconnectNow();

    if (typeof document !== "undefined") {
      document.addEventListener("visibilitychange", onVisible);
    }
    if (typeof window !== "undefined") {
      window.addEventListener("pageshow", onPageShow);
      window.addEventListener("online", onOnline);
    }

    connect();

    return () => {
      closed = true;
      clearTimers();
      if (typeof document !== "undefined") {
        document.removeEventListener("visibilitychange", onVisible);
      }
      if (typeof window !== "undefined") {
        window.removeEventListener("pageshow", onPageShow);
        window.removeEventListener("online", onOnline);
      }
      const old = socket;
      socket = null;
      if (old) {
        try {
          old.close();
        } catch {
          // Ignore.
        }
      }
    };
  }
}

export type { ApiBlocked, ApiEvent };
