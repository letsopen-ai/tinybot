import type {
  AuthenticationResponseJSON,
  PublicKeyCredentialCreationOptionsJSON,
  PublicKeyCredentialRequestOptionsJSON,
  RegistrationResponseJSON,
} from "@simplewebauthn/browser";
import {
  APPROVAL_WINDOW_SESSION,
  API_APP_EVENT_TYPES,
  API_EVENT_STREAM_PING,
  API_EVENT_STREAM_PONG,
  type ApiAppEvent,
  type ApiAppStreamSync,
  type ApiFormSubmitRequest,
} from "@tinybots/protocol";
import type {
  ApiAccessChangeProof,
  ApiApproval,
  ApiApprovalDelegation,
  ApiApprovalDevice,
  ApiApprovalProof,
  ApiPasskeyNotice,
  ApiPasskeyStep,
  ApprovalWindowChoice,
  ApprovalWindowMinutes,
  ApiApprovalDecision,
  ApiSecretConfirmBody,
  ApiSecretFulfilRequest,
  ApiSecretList,
  ApiSecretRequest,
  SecretConsumerKind,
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
  ApiInboxCallDetails,
  ApiInboxPage,
  ApiLearnedPage,
  ApiLearnedSoul,
  ApiResolveUnknownResult,
  ApiUnknownDecision,
  ApiWorkPage,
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

/** What the Hub sends for a passkey check; the browser library reads it as is. */
export type PasskeyPromptOptions = PublicKeyCredentialRequestOptionsJSON;

/** A change the Hub makes only with a fresh passkey check for exactly it. */
export type LivePasskeyChange =
  | { kind: "add" }
  | { kind: "check" }
  | { kind: "approval-window"; minutes: ApprovalWindowMinutes }
  | { kind: "approval-window"; window: typeof APPROVAL_WINDOW_SESSION }
  | { kind: "remove"; passkeyIds: string[]; targetDeviceId: string | null }
  | { kind: "sign-out"; deviceIds: string[] }
  | { kind: "undo"; noticeId: string; passkeyIds: string[]; deviceIds: string[] };

export interface LivePasskeyChangeResult {
  device: ApiApprovalDevice;
  passkey?: LivePasskey;
  /** This change signed out the device that asked for it. */
  signedOut?: boolean;
}

export interface LivePasskeyList {
  passkeys: LivePasskey[];
  /** What this device must do before the app opens, if anything. */
  step?: ApiPasskeyStep | null;
  device?: ApiApprovalDevice | null;
  /** Passkey changes this device has not dismissed yet, newest first. */
  notices?: ApiPasskeyNotice[];
  /** Account-wide "Require passkey" setting. Missing defaults to true (ON). */
  requirePasskey?: boolean;
}

export interface LiveDevice {
  id: string;
  label: string;
  createdAt: number;
  lastSeenAt: number | null;
  revokedAt: number | null;
  current?: boolean;
  trusted?: boolean;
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
  holdUntil?: number | null;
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
  /** The passkey check. Only signing out this device on its own needs none. */
  response?: AuthenticationResponseJSON;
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

export interface LiveStreamHandlers {
  onEvent(botId: string, event: ApiEvent): void;
  onAppEvent(event: ApiAppEvent): void;
  onStatus(status: "connecting" | "open" | "closed"): void;
}

export interface LivePageQuery {
  cursor?: string;
  limit?: number;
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
    computerMode?: ApiBot["computerMode"];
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
      /** The version this soul was written from. */
      soulVersion?: number;
      modelConnectionId?: string | null;
      modelId?: string | null;
      autoMemory?: boolean;
      computerMode?: ApiBot["computerMode"];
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
    blockId?: string,
    option?: number,
  ): Promise<ApiSendResult>;
  submitForm(
    botId: string,
    sessionId: string,
    messageId: string,
    body: ApiFormSubmitRequest,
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
  listPasskeys(): Promise<LivePasskeyList>;
  beginPasskeyRegistration(
    name?: string,
  ): Promise<{ options: PublicKeyCredentialCreationOptionsJSON }>;
  finishPasskeyRegistration(
    response: RegistrationResponseJSON,
    name?: string,
  ): Promise<{ passkey: LivePasskey } | { confirm: PasskeyPromptOptions }>;
  beginPasskeyChange(
    change: Exclude<LivePasskeyChange, { kind: "add" }>,
  ): Promise<{ options: PasskeyPromptOptions }>;
  applyPasskeyChange(
    change: LivePasskeyChange,
    response: AuthenticationResponseJSON,
  ): Promise<LivePasskeyChangeResult>;
  dismissPasskeyNotice(noticeId: string): Promise<{ dismissed: true }>;
  deletePasskey(
    passkeyId: string,
    knownUsedBy: string[] | undefined,
    response: AuthenticationResponseJSON,
  ): Promise<{ deleted: boolean }>;
  beginRequirePasskeyOff(): Promise<{ options: PasskeyPromptOptions }>;
  setRequirePasskey(
    enabled: boolean,
    response?: AuthenticationResponseJSON,
  ): Promise<{ requirePasskey: boolean }>;
  beginApprovalWindow(
    publicKey: string,
    window: ApprovalWindowChoice,
  ): Promise<{ options: PasskeyPromptOptions }>;
  finishApprovalWindow(
    response: AuthenticationResponseJSON,
  ): Promise<{ delegation: ApiApprovalDelegation }>;
  beginAccessChange(
    change: Record<string, unknown>,
    delegationId?: string,
  ): Promise<
    | { mode: "free" }
    | { mode: "passkey"; options: PasskeyPromptOptions }
    | { mode: "delegation"; challenge: string; changeDigest: string }
  >;
  getMachines(): Promise<MachineListResponse>;
  createPairingCode(proof?: ApiAccessChangeProof): Promise<PairingCodeResponse>;
  renameMachine(machineId: string, name: string): Promise<MachineResponse>;
  deleteMachine(machineId: string): Promise<MachineDeleteResponse>;
  updateMachine(machineId: string, version: string): Promise<MachineResponse>;
  getMemories(botId: string): Promise<{ memories: ApiMemory[] }>;
  getConnectors(): Promise<{ connectors: ApiConnector[] }>;
  createConnector(
    input: {
      name: string;
      url: string;
      authKind: string;
      token?: string;
      headerName?: string;
      headerValue?: string;
      enableBotId?: string;
    },
    proof?: ApiAccessChangeProof,
  ): Promise<{ connector: ApiConnector }>;
  updateConnector(
    connectorId: string,
    patch: {
      name?: string;
      url?: string;
      authKind?: string;
      token?: string;
      headerName?: string;
      headerValue?: string;
      enableBotId?: string;
    },
    proof?: ApiAccessChangeProof,
  ): Promise<{ connector: ApiConnector }>;
  deleteConnector(connectorId: string): Promise<{ deleted: boolean }>;
  testConnector(connectorId: string): Promise<{ connector: ApiConnector }>;
  beginConnectorSignIn(
    connectorId: string,
    proof?: ApiAccessChangeProof,
  ): Promise<{ authorizationUrl: string }>;
  signOutConnector(connectorId: string): Promise<{ connector: ApiConnector }>;
  setConnectorBotEnabled(
    connectorId: string,
    botId: string,
    enabled: boolean,
    proof?: ApiAccessChangeProof,
  ): Promise<{ connector: ApiConnector }>;
  setConnectorToolPolicy(
    connectorId: string,
    botId: string,
    toolName: string,
    policy: string,
    proof?: ApiAccessChangeProof,
  ): Promise<{ connector: ApiConnector }>;
  beginApproval(
    botId: string,
    approvalId: string,
    decision: ApiApprovalDecision,
    argumentsDigest: string,
  ): Promise<{ options: PasskeyPromptOptions }>;
  decideApproval(
    botId: string,
    approvalId: string,
    decision: ApiApprovalDecision,
    proof?: ApiApprovalProof,
    argumentsDigest?: string,
  ): Promise<{ approval: ApiApproval }>;
  listApprovals(
    botId: string,
    status?: ApiApproval["status"],
  ): Promise<{ approvals: ApiApproval[] }>;
  getSecrets(): Promise<ApiSecretList>;
  /** Plain HTTPS requests. A secret value never goes over the live socket. */
  fulfilSecretRequest(
    requestId: string,
    input: ApiSecretFulfilRequest,
    proof?: ApiAccessChangeProof,
  ): Promise<{ request: ApiSecretRequest } | LiveSecretRefusal>;
  cancelSecretRequest(
    requestId: string,
  ): Promise<{ request: ApiSecretRequest } | LiveSecretRefusal>;
  replaceSecret(
    kind: SecretConsumerKind,
    id: string,
    input: { value: string; confirmDomain?: string },
    proof?: ApiAccessChangeProof,
  ): Promise<{ testedOk: boolean | null } | LiveSecretRefusal>;
  deleteSecret(kind: SecretConsumerKind, id: string): Promise<{ deleted: boolean }>;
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
  /** Cancels a one-time task that has not started; `restoreTask` undoes it. */
  cancelTask(id: string): Promise<{ routine: ApiRoutine }>;
  restoreTask(id: string): Promise<{ routine: ApiRoutine }>;
  getWork(botId: string, query?: LivePageQuery): Promise<ApiWorkPage>;
  getInbox(botId: string, query?: LivePageQuery): Promise<ApiInboxPage>;
  getLearned(botId: string, query?: LivePageQuery): Promise<ApiLearnedPage>;
  getInboxCallDetails(botId: string, itemId: string): Promise<ApiInboxCallDetails>;
  resolveInboxItem(
    botId: string,
    itemId: string,
    decision: ApiUnknownDecision,
  ): Promise<ApiResolveUnknownResult>;
  undoSoulChange(
    botId: string,
    changeId: string,
  ): Promise<{ change: ApiLearnedSoul; soul: string; soulVersion: number }>;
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
  connectStream(
    getCursors: () => Readonly<Record<string, number>>,
    handlers: LiveStreamHandlers,
  ): () => void;
}

/** A refused save. The Hub says what the owner still has to confirm; never the value. */
export type LiveSecretRefusal =
  | ApiSecretConfirmBody
  | {
      error: { code: Exclude<string, "secret_confirm_domain">; message: string };
      request?: ApiSecretRequest;
    };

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
    computerMode?: ApiBot["computerMode"];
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
      /** The version this soul was written from. */
      soulVersion?: number;
      modelConnectionId?: string | null;
      modelId?: string | null;
      autoMemory?: boolean;
      computerMode?: ApiBot["computerMode"];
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
    blockId?: string,
    option?: number,
  ): Promise<ApiSendResult> {
    return this.request(
      `/api/bots/${encodeURIComponent(botId)}/sessions/${encodeURIComponent(sessionId)}/messages/${encodeURIComponent(messageId)}/click`,
      {
        method: "POST",
        body: this.jsonBody({
          elementId,
          ...(blockId ? { blockId } : {}),
          ...(option === undefined ? {} : { option }),
        }),
      },
      [400, 409],
    );
  }

  submitForm(
    botId: string,
    sessionId: string,
    messageId: string,
    body: ApiFormSubmitRequest,
  ): Promise<ApiSendResult> {
    return this.request(
      `/api/bots/${encodeURIComponent(botId)}/sessions/${encodeURIComponent(sessionId)}/messages/${encodeURIComponent(messageId)}/submit`,
      { method: "POST", body: this.jsonBody(body) },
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

  listPasskeys(): Promise<LivePasskeyList> {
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
  ): Promise<{ passkey: LivePasskey } | { confirm: PasskeyPromptOptions }> {
    return this.request("/api/auth/passkeys/register/verify", {
      method: "POST",
      body: this.jsonBody({ response, name }),
    });
  }

  beginPasskeyChange(
    change: Exclude<LivePasskeyChange, { kind: "add" }>,
  ): Promise<{ options: PasskeyPromptOptions }> {
    return this.request("/api/auth/passkey-changes/options", {
      method: "POST",
      body: this.jsonBody({ change }),
    });
  }

  applyPasskeyChange(
    change: LivePasskeyChange,
    response: AuthenticationResponseJSON,
  ): Promise<LivePasskeyChangeResult> {
    return this.request("/api/auth/passkey-changes", {
      method: "POST",
      body: this.jsonBody({ change, response }),
    });
  }

  dismissPasskeyNotice(noticeId: string): Promise<{ dismissed: true }> {
    return this.request(`/api/auth/passkey-notices/${encodeURIComponent(noticeId)}/dismiss`, {
      method: "POST",
    });
  }

  deletePasskey(
    passkeyId: string,
    knownUsedBy: string[] | undefined,
    response: AuthenticationResponseJSON,
  ): Promise<{ deleted: boolean }> {
    return this.request(`/api/auth/passkeys/${encodeURIComponent(passkeyId)}`, {
      method: "DELETE",
      body: this.jsonBody({ knownUsedBy, response }),
    });
  }

  beginRequirePasskeyOff(): Promise<{ options: PasskeyPromptOptions }> {
    return this.request("/api/auth/require-passkey/options", {
      method: "POST",
      body: this.jsonBody({}),
    });
  }

  setRequirePasskey(
    enabled: boolean,
    response?: AuthenticationResponseJSON,
  ): Promise<{ requirePasskey: boolean }> {
    return this.request("/api/auth/require-passkey", {
      method: "POST",
      body: this.jsonBody(response ? { enabled, response } : { enabled }),
    });
  }

  beginApprovalWindow(
    publicKey: string,
    window: ApprovalWindowChoice,
  ): Promise<{ options: PasskeyPromptOptions }> {
    return this.request("/api/auth/approval-delegations/options", {
      method: "POST",
      body: this.jsonBody(
        window === APPROVAL_WINDOW_SESSION
          ? { publicKey, window }
          : { publicKey, window, windowMinutes: window },
      ),
    });
  }

  finishApprovalWindow(
    response: AuthenticationResponseJSON,
  ): Promise<{ delegation: ApiApprovalDelegation }> {
    return this.request("/api/auth/approval-delegations", {
      method: "POST",
      body: this.jsonBody({ response }),
    });
  }

  getMachines(): Promise<MachineListResponse> {
    return this.request("/api/machines");
  }

  beginAccessChange(
    change: Record<string, unknown>,
    delegationId?: string,
  ): Promise<
    | { mode: "free" }
    | { mode: "passkey"; options: PasskeyPromptOptions }
    | { mode: "delegation"; challenge: string; changeDigest: string }
  > {
    return this.request("/api/auth/access-changes/options", {
      method: "POST",
      body: this.jsonBody({ change, ...(delegationId ? { delegationId } : {}) }),
    });
  }

  createPairingCode(proof?: ApiAccessChangeProof): Promise<PairingCodeResponse> {
    return this.request("/api/machines/pairing-codes", {
      method: "POST",
      ...(proof ? { body: this.jsonBody({ proof }) } : {}),
    });
  }

  renameMachine(machineId: string, name: string): Promise<MachineResponse> {
    return this.request(`/api/machines/${encodeURIComponent(machineId)}`, {
      method: "PATCH",
      body: this.jsonBody({ name }),
    });
  }

  updateMachine(machineId: string, version: string): Promise<MachineResponse> {
    return this.request(`/api/machines/${encodeURIComponent(machineId)}/update`, {
      method: "POST",
      body: this.jsonBody({ version }),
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

  createConnector(
    input: {
      name: string;
      url: string;
      authKind: string;
      token?: string;
      headerName?: string;
      headerValue?: string;
      enableBotId?: string;
    },
    proof?: ApiAccessChangeProof,
  ): Promise<{ connector: ApiConnector }> {
    return this.request("/api/connectors", {
      method: "POST",
      body: this.jsonBody({ ...input, ...(proof ? { proof } : {}) }),
    });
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
      enableBotId?: string;
    },
    proof?: ApiAccessChangeProof,
  ): Promise<{ connector: ApiConnector }> {
    return this.request(`/api/connectors/${encodeURIComponent(connectorId)}`, {
      method: "PATCH",
      body: this.jsonBody({ ...patch, ...(proof ? { proof } : {}) }),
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

  beginConnectorSignIn(
    connectorId: string,
    proof?: ApiAccessChangeProof,
  ): Promise<{ authorizationUrl: string }> {
    return this.request(`/api/connectors/${encodeURIComponent(connectorId)}/sign-in`, {
      method: "POST",
      ...(proof ? { body: this.jsonBody({ proof }) } : {}),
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
    proof?: ApiAccessChangeProof,
  ): Promise<{ connector: ApiConnector }> {
    return this.request(
      `/api/connectors/${encodeURIComponent(connectorId)}/bots/${encodeURIComponent(botId)}`,
      { method: "PUT", body: this.jsonBody({ enabled, ...(proof ? { proof } : {}) }) },
    );
  }

  setConnectorToolPolicy(
    connectorId: string,
    botId: string,
    toolName: string,
    policy: string,
    proof?: ApiAccessChangeProof,
  ): Promise<{ connector: ApiConnector }> {
    return this.request(
      `/api/connectors/${encodeURIComponent(connectorId)}/bots/${encodeURIComponent(botId)}/tools/${encodeURIComponent(toolName)}`,
      { method: "PUT", body: this.jsonBody({ policy, ...(proof ? { proof } : {}) }) },
    );
  }

  beginApproval(
    botId: string,
    approvalId: string,
    decision: ApiApprovalDecision,
    argumentsDigest: string,
  ): Promise<{ options: PasskeyPromptOptions }> {
    return this.request(
      `/api/bots/${encodeURIComponent(botId)}/approvals/${encodeURIComponent(approvalId)}/challenge`,
      { method: "POST", body: this.jsonBody({ decision, argumentsDigest }) },
    );
  }

  decideApproval(
    botId: string,
    approvalId: string,
    decision: ApiApprovalDecision,
    proof?: ApiApprovalProof,
    argumentsDigest?: string,
  ): Promise<{ approval: ApiApproval }> {
    return this.request(
      `/api/bots/${encodeURIComponent(botId)}/approvals/${encodeURIComponent(approvalId)}`,
      {
        method: "POST",
        body: this.jsonBody({
          decision,
          proof,
          ...(argumentsDigest !== undefined ? { argumentsDigest } : {}),
        }),
      },
    );
  }

  listApprovals(
    botId: string,
    status?: ApiApproval["status"],
  ): Promise<{ approvals: ApiApproval[] }> {
    const query = status ? `?status=${encodeURIComponent(status)}` : "";
    return this.request(`/api/bots/${encodeURIComponent(botId)}/approvals${query}`);
  }

  getSecrets(): Promise<ApiSecretList> {
    return this.request("/api/secrets");
  }

  fulfilSecretRequest(
    requestId: string,
    input: ApiSecretFulfilRequest,
    proof?: ApiAccessChangeProof,
  ): Promise<{ request: ApiSecretRequest } | LiveSecretRefusal> {
    return this.request(
      `/api/secret-requests/${encodeURIComponent(requestId)}/fulfil`,
      { method: "POST", body: this.jsonBody({ ...input, ...(proof ? { proof } : {}) }) },
      [400, 409],
    );
  }

  cancelSecretRequest(
    requestId: string,
  ): Promise<{ request: ApiSecretRequest } | LiveSecretRefusal> {
    return this.request(
      `/api/secret-requests/${encodeURIComponent(requestId)}/cancel`,
      { method: "POST" },
      [409],
    );
  }

  replaceSecret(
    kind: SecretConsumerKind,
    id: string,
    input: { value: string; confirmDomain?: string },
    proof?: ApiAccessChangeProof,
  ): Promise<{ testedOk: boolean | null } | LiveSecretRefusal> {
    return this.request(
      `/api/secrets/${kind}/${encodeURIComponent(id)}/replace`,
      { method: "POST", body: this.jsonBody({ ...input, ...(proof ? { proof } : {}) }) },
      [400, 409],
    );
  }

  deleteSecret(kind: SecretConsumerKind, id: string): Promise<{ deleted: boolean }> {
    return this.request(`/api/secrets/${kind}/${encodeURIComponent(id)}`, { method: "DELETE" });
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

  cancelTask(id: string): Promise<{ routine: ApiRoutine }> {
    return this.request(`/api/routines/${encodeURIComponent(id)}/cancel`, { method: "POST" });
  }

  restoreTask(id: string): Promise<{ routine: ApiRoutine }> {
    return this.request(`/api/routines/${encodeURIComponent(id)}/restore`, { method: "POST" });
  }

  private deckPage<T>(botId: string, list: string, query: LivePageQuery = {}): Promise<T> {
    const params = new URLSearchParams();
    if (query.cursor) params.set("cursor", query.cursor);
    if (query.limit) params.set("limit", String(query.limit));
    const suffix = params.size > 0 ? `?${params}` : "";
    return this.request(`/api/bots/${encodeURIComponent(botId)}/${list}${suffix}`);
  }

  getWork(botId: string, query?: LivePageQuery): Promise<ApiWorkPage> {
    return this.deckPage(botId, "work", query);
  }

  getInbox(botId: string, query?: LivePageQuery): Promise<ApiInboxPage> {
    return this.deckPage(botId, "inbox", query);
  }

  getLearned(botId: string, query?: LivePageQuery): Promise<ApiLearnedPage> {
    return this.deckPage(botId, "learned", query);
  }

  getInboxCallDetails(botId: string, itemId: string): Promise<ApiInboxCallDetails> {
    return this.request(
      `/api/bots/${encodeURIComponent(botId)}/inbox/${encodeURIComponent(itemId)}`,
    );
  }

  resolveInboxItem(
    botId: string,
    itemId: string,
    decision: ApiUnknownDecision,
  ): Promise<ApiResolveUnknownResult> {
    return this.request(
      `/api/bots/${encodeURIComponent(botId)}/inbox/${encodeURIComponent(itemId)}`,
      { method: "POST", body: this.jsonBody({ decision }) },
    );
  }

  undoSoulChange(
    botId: string,
    changeId: string,
  ): Promise<{ change: ApiLearnedSoul; soul: string; soulVersion: number }> {
    return this.request(
      `/api/bots/${encodeURIComponent(botId)}/soul-changes/${encodeURIComponent(changeId)}/undo`,
      { method: "POST" },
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

  connectStream(
    getCursors: () => Readonly<Record<string, number>>,
    handlers: LiveStreamHandlers,
  ): () => void {
    let closed = false;
    let socket: WebSocket | null = null;
    let retryTimer: ReturnType<typeof setTimeout> | null = null;
    let pingTimer: ReturnType<typeof setInterval> | null = null;
    let pongTimer: ReturnType<typeof setTimeout> | null = null;
    let readyTimer: ReturnType<typeof setTimeout> | null = null;
    let attempt = 0;
    let lastInboundAt = 0;
    let ready = false;
    let hiddenAt: number | null = null;

    const PING_INTERVAL_MS = 20_000;
    const PONG_TIMEOUT_MS = 10_000;
    const READY_TIMEOUT_MS = 10_000;
    const MAX_RECONNECT_MS = 15_000;

    const resolveUrl = (): string => {
      const base = this.baseUrl
        ? new URL(this.baseUrl, typeof location !== "undefined" ? location.origin : "http://localhost")
        : typeof location !== "undefined"
          ? new URL(location.href)
          : new URL("http://localhost");
      const protocol = base.protocol === "https:" ? "wss:" : "ws:";
      return `${protocol}//${base.host}/api/events`;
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
      if (pongTimer !== null) {
        clearTimeout(pongTimer);
        pongTimer = null;
      }
      if (readyTimer !== null) {
        clearTimeout(readyTimer);
        readyTimer = null;
      }
    };

    const scheduleReconnect = () => {
      if (closed || retryTimer !== null) return;
      const base = Math.min(MAX_RECONNECT_MS, 500 * 2 ** attempt);
      attempt += 1;
      // Full-range jitter in [base/2, base] avoids synchronized retries.
      const delay = Math.round(base * (0.5 + Math.random() * 0.5));
      retryTimer = setTimeout(() => {
        retryTimer = null;
        connect();
      }, delay);
    };

    const markAlive = () => {
      lastInboundAt = Date.now();
      if (pongTimer !== null) {
        clearTimeout(pongTimer);
        pongTimer = null;
      }
    };

    const sendPing = (next: WebSocket) => {
      const sentAt = Date.now();
      try {
        next.send(API_EVENT_STREAM_PING);
      } catch {
        forceReconnect();
        return;
      }
      if (pongTimer !== null) clearTimeout(pongTimer);
      pongTimer = setTimeout(() => {
        pongTimer = null;
        if (closed || socket !== next || next.readyState !== 1) return;
        if (lastInboundAt < sentAt) forceReconnect();
      }, PONG_TIMEOUT_MS);
    };

    const armReadyDeadline = (next: WebSocket) => {
      if (readyTimer !== null) clearTimeout(readyTimer);
      readyTimer = setTimeout(() => {
        readyTimer = null;
        if (closed || socket !== next || ready) return;
        if (pingTimer !== null) {
          clearInterval(pingTimer);
          pingTimer = null;
        }
        if (pongTimer !== null) {
          clearTimeout(pongTimer);
          pongTimer = null;
        }
        socket = null;
        try {
          next.close();
        } catch {
          // Ignore.
        }
        handlers.onStatus("closed");
        // Timeout is a failed attempt: keep the backoff counter so repeated
        // "connected but never ready" sockets do not spin at minimum delay.
        scheduleReconnect();
      }, READY_TIMEOUT_MS);
    };

    const forceReconnect = () => {
      if (closed) return;
      clearTimers();
      const old = socket;
      socket = null;
      ready = false;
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

    const connect = () => {
      if (closed) return;
      if (pingTimer !== null) {
        clearInterval(pingTimer);
        pingTimer = null;
      }
      if (pongTimer !== null) {
        clearTimeout(pongTimer);
        pongTimer = null;
      }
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
      ready = false;
      lastInboundAt = Date.now();
      armReadyDeadline(next);
      next.onopen = () => {
        if (closed || socket !== next) return;
        markAlive();
        const sync: ApiAppStreamSync = { type: "sync", cursors: { ...getCursors() } };
        try {
          next.send(JSON.stringify(sync));
        } catch {
          forceReconnect();
          return;
        }
        pingTimer = setInterval(() => {
          if (closed || socket !== next || next.readyState !== 1) return;
          sendPing(next);
        }, PING_INTERVAL_MS);
      };
      next.onmessage = (message) => {
        if (closed || socket !== next) return;
        markAlive();
        const raw = typeof message.data === "string" ? message.data : String(message.data);
        if (raw === API_EVENT_STREAM_PONG || raw === "pong") return;
        let frame: unknown;
        try {
          frame = JSON.parse(raw);
        } catch {
          return;
        }
        if (!frame || typeof frame !== "object") return;
        const record = frame as Record<string, unknown>;
        if (record.type === "ready") {
          if (!ready) {
            ready = true;
            attempt = 0;
            if (readyTimer !== null) {
              clearTimeout(readyTimer);
              readyTimer = null;
            }
            handlers.onStatus("open");
          }
          return;
        }
        if (
          typeof record.type === "string" &&
          typeof record.seq === "number" &&
          typeof record.botId === "string"
        ) {
          handlers.onEvent(record.botId, frame as ApiEvent);
          return;
        }
        if (
          typeof record.type === "string" &&
          (API_APP_EVENT_TYPES as readonly string[]).includes(record.type)
        ) {
          handlers.onAppEvent(frame as ApiAppEvent);
        }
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
        ready = false;
        if (pingTimer !== null) {
          clearInterval(pingTimer);
          pingTimer = null;
        }
        if (pongTimer !== null) {
          clearTimeout(pongTimer);
          pongTimer = null;
        }
        if (readyTimer !== null) {
          clearTimeout(readyTimer);
          readyTimer = null;
        }
        handlers.onStatus("closed");
        if (closed) return;
        scheduleReconnect();
      };
    };

    const maybeReconnectNow = () => {
      if (closed) return;
      const current = socket;
      if (!current || current.readyState !== 1) {
        forceReconnect();
        return;
      }
      if (Date.now() - lastInboundAt >= PING_INTERVAL_MS + PONG_TIMEOUT_MS) {
        forceReconnect();
        return;
      }
      sendPing(current);
    };

    const onVisibility = () => {
      if (typeof document === "undefined") return;
      if (document.visibilityState === "hidden") {
        hiddenAt = Date.now();
        return;
      }
      if (hiddenAt !== null && Date.now() - hiddenAt >= 5_000) {
        hiddenAt = null;
        forceReconnect();
        return;
      }
      hiddenAt = null;
      maybeReconnectNow();
    };
    const onPageShow = () => forceReconnect();
    const onOnline = () => forceReconnect();

    if (typeof document !== "undefined") {
      document.addEventListener("visibilitychange", onVisibility);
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
        document.removeEventListener("visibilitychange", onVisibility);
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
