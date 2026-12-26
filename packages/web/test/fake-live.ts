import type {
  ApiFormSubmitRequest,
  ApiInboxItem,
  ApiInboxCallDetails,
  ApiInboxPage,
  ApiLearnedItem,
  ApiLearnedPage,
  ApiLearnedSoul,
  ApiResolveUnknownResult,
  ApiUnknownDecision,
  ApiWorkItem,
  ApiWorkPage,
  ApiAppEvent,
  ApiApproval,
  ApiApprovalDecision,
  ApiApprovalDevice,
  ApiApprovalProof,
  ApiPasskeyNotice,
  ApiPasskeyStep,
  ApiBot,
  ApiBlocked,
  ApiChatGptDeviceLogin,
  ApiCodexModelCatalog,
  ApiConnection,
  ApiConnector,
  ApiConnectorTool,
  ApiCreateRoutineRequest,
  ApiEvent,
  ApiGatewayList,
  ApiGatewayModel,
  ApiGatewayModelCatalog,
  ApiHistory,
  ApiMachine,
  ApiMemory,
  ApiMessage,
  ApiModelConnectionsResponse,
  ApiPushConfig,
  ApiPushSubscription,
  ApiProviderCatalogKind,
  ApiProviderModel,
  ApiProviderModelCatalog,
  ApiPushTestResult,
  ApiRoutine,
  ApiRun,
  ApiRunRoutineResult,
  ApiSecretEntry,
  ApiSecretFulfilRequest,
  ApiSecretList,
  ApiSecretRequest,
  ApiSecretWarning,
  ApiSendResult,
  ApiSession,
  ApiUpdateRoutineRequest,
  ApiUsageSettings,
  ApiUsageSettingsPatch,
  ApiUsageSummary,
  ApiUsageTotals,
  SecretConsumerKind,
} from "@tinybots/protocol";
import { mismatchedKeyProvider } from "@tinybots/protocol";
import type {
  AuthenticationResponseJSON,
  PublicKeyCredentialCreationOptionsJSON,
  PublicKeyCredentialRequestOptionsJSON,
  RegistrationResponseJSON,
} from "@simplewebauthn/browser";
import { CHATGPT_DEFAULT_MODEL } from "../src/lib/api";
import {
  LiveApiError,
  type LiveDevice,
  type LiveDeviceRemovalChoice,
  type LiveDeviceRemovalResult,
  type LiveStreamHandlers,
  type LiveInvite,
  type LivePageQuery,
  type LivePasskey,
  type LivePasskeyChange,
  type LivePasskeyChangeResult,
  type LivePasskeyList,
  type LiveTransport,
} from "../src/lib/live";

type DistributiveOmit<T, K extends PropertyKey> = T extends unknown ? Omit<T, K> : never;

const API_IDS: Record<string, { kind: ApiConnection["kind"]; label: string }> = {
  ai_gateway: { kind: "ai_gateway", label: "Cloudflare AI Gateway" },
  chatgpt_legacy: { kind: "chatgpt_legacy", label: "ChatGPT (Codex)" },
  custom_openai: { kind: "custom_openai", label: "Custom OpenAI-compatible API" },
  opencode_go: { kind: "opencode_go", label: "OpenCode Go" },
  openrouter: { kind: "openrouter", label: "OpenRouter" },
};

const FAKE_CODEX_MODELS: ApiCodexModelCatalog["models"] = [
  {
    id: "gpt-6.3-astra",
    displayName: "GPT-6.3-Astra",
    description: "Our most capable and intuitive model.",
    priority: 1,
    defaultReasoningLevel: "low",
  },
  {
    id: "gpt-6.2-astra",
    displayName: "GPT-6.2-Astra",
    description: "Previous generation model for complex coding and professional work.",
    priority: 2,
    defaultReasoningLevel: "low",
  },
  {
    id: "gpt-6.2-sol",
    displayName: "GPT-6.2-Sol",
    description: "Fast, go-to model for coding and everyday work.",
    priority: 3,
    defaultReasoningLevel: "low",
  },
  {
    id: "gpt-6.1-terra",
    displayName: "GPT-6.1 Terra",
    description: "Efficient model that excels at visual understanding and computer use.",
    priority: 5,
    defaultReasoningLevel: "low",
  },
  {
    id: "gpt-6.1-sol",
    displayName: "GPT-6.1-Sol",
    description: "Previous generation model for coding and everyday work.",
    priority: 6,
    defaultReasoningLevel: "low",
  },
  {
    id: "gpt-6-astra",
    displayName: "GPT-6-Astra",
    description: "Previous generation model for complex coding and professional work.",
    priority: 7,
    defaultReasoningLevel: "low",
  },
  {
    id: "gpt-6-sol",
    displayName: "GPT-6-Sol",
    description: "Earlier model for coding and everyday work.",
    priority: 8,
    defaultReasoningLevel: "medium",
  },
  {
    id: "gpt-6-luna",
    displayName: "GPT-6-Luna",
    description: "Fast and affordable model for easier tasks.",
    priority: 9,
    defaultReasoningLevel: "medium",
  },
  {
    id: "gpt-5.6-luna",
    displayName: "GPT-5.6-Luna",
    description: "Earlier fast model for simpler tasks.",
    priority: 12,
    defaultReasoningLevel: "medium",
  },
];

function fakeModel(
  id: string,
  name: string,
  description: string,
  contextWindow: number,
  maxTokens: number,
  input: ApiProviderModel["input"],
  options: { recommended?: boolean; free?: boolean; supportsTools?: boolean } = {},
): ApiProviderModel {
  return {
    id,
    name,
    displayName: name,
    description,
    contextWindow,
    maxTokens,
    input,
    supportsTools: options.supportsTools ?? true,
    recommended: options.recommended ?? false,
    free: options.free ?? false,
  };
}

export const FAKE_PROVIDER_CATALOGS: Record<ApiProviderCatalogKind, ApiProviderModelCatalog> = {
  opencode_go: {
    provider: "opencode_go",
    models: [
      fakeModel(
        "deepseek-v4.1-flash",
        "DeepSeek V4.1 Flash 1214",
        "December 14 update of DeepSeek V4.1 Flash for long-horizon agentic work, coding and computer use.",
        1_000_000,
        384_000,
        ["text", "image"],
        { recommended: true },
      ),
      fakeModel(
        "deepseek-v4-pro",
        "DeepSeek V4 Pro",
        "Flagship DeepSeek model for coding, reasoning and agentic work.",
        1_000_000,
        384_000,
        ["text"],
      ),
      fakeModel(
        "iceman-contributor-free",
        "Iceman Contributor Free",
        "Free community chat model.",
        128_000,
        32_000,
        ["text"],
        { free: true },
      ),
      fakeModel(
        "beam-contributor",
        "Beam Contributor",
        "Free contributor chat model.",
        128_000,
        32_000,
        ["text"],
        { free: true },
      ),
      fakeModel(
        "subq-savant-1.4-free",
        "SubQ Savant 1.4 Free",
        "Free Savant chat model.",
        128_000,
        32_000,
        ["text"],
        { free: true },
      ),
    ],
    defaultModelId: "deepseek-v4.1-flash",
    recommendedModelId: "deepseek-v4.1-flash",
    source: "live",
    status: "ok",
  },
  openrouter: {
    provider: "openrouter",
    models: [
      fakeModel(
        "deepseek/deepseek-v4.1-flash-1214",
        "DeepSeek: DeepSeek V4.1 Flash 1214",
        "Inexpensive, tool-capable DeepSeek V4.1 Flash with a 1M context window.",
        1_048_576,
        943_718,
        ["text", "image"],
        { recommended: true },
      ),
      fakeModel(
        "openai/gpt-6.2-sol",
        "OpenAI: GPT-6.2 Sol",
        "Fast OpenAI model for coding and everyday agentic work, with tool calling.",
        1_050_000,
        128_000,
        ["text", "image"],
      ),
      fakeModel(
        "openai/gpt-6.3-astra",
        "OpenAI: GPT-6.3 Astra",
        "OpenAI flagship model for complex coding and professional work, with tools.",
        1_050_000,
        128_000,
        ["text", "image"],
      ),
    ],
    defaultModelId: "deepseek/deepseek-v4.1-flash-1214",
    recommendedModelId: "deepseek/deepseek-v4.1-flash-1214",
    source: "live",
    status: "ok",
  },
};



const FAKE_GATEWAY_GATEWAYS: ApiGatewayList = {
  gateways: [
    { id: "gw", name: "Default Gateway" },
    { id: "gw-lab", name: "Lab Gateway" },
    { id: "tinybot", name: "tinybot" },
  ],
  source: "live",
  status: "ok",
};

const FAKE_GATEWAY_MODELS: ApiGatewayModel[] = [
  {
    id: "@cf/deepseek-ai/deepseek-v4.1-flash-1214",
    name: "DeepSeek V4.1 Flash 1214",
    provider: "DeepSeek",
    source: "workers_ai",
    recommended: true,
    contextWindow: 1_000_000,
    maxTokens: 384_000,
    input: ["text", "image"],
    supportsTools: true,
  },
  {
    id: "@cf/deepseek-ai/deepseek-v4.1-flash-1017",
    name: "DeepSeek V4.1 Flash 1017",
    provider: "DeepSeek",
    source: "workers_ai",
    recommended: false,
    contextWindow: 1_000_000,
    maxTokens: 384_000,
    input: ["text", "image"],
    supportsTools: true,
  },
  {
    id: "openai/gpt-6.2-sol",
    name: "GPT-6.2 Sol",
    provider: "OpenAI",
    source: "catalog",
    recommended: false,
    supportsTools: true,
  },
  {
    id: "anthropic/claude-sonnet-5-5",
    name: "Claude Sonnet 5.5",
    provider: "Anthropic",
    source: "catalog",
    recommended: false,
    supportsTools: true,
  },
  {
    id: "openai/gpt-6.3-astra",
    name: "GPT-6.3 Astra",
    provider: "OpenAI",
    source: "catalog",
    recommended: false,
    supportsTools: true,
  },
];

const FAKE_GATEWAY_MODEL_CATALOG: ApiGatewayModelCatalog = {
  models: FAKE_GATEWAY_MODELS,
  defaultModelId: "@cf/deepseek-ai/deepseek-v4.1-flash-1214",
  recommendedModelId: "@cf/deepseek-ai/deepseek-v4.1-flash-1214",
  source: "live",
  status: "ok",
};

export class FakeLiveServer implements LiveTransport {
  private counter = 0;
  pairingCodeCalls = 0;
  bots: ApiBot[] = [];
  sessions = new Map<string, ApiSession[]>();
  messages = new Map<string, ApiMessage[]>();
  runs = new Map<string, ApiRun>();
  events = new Map<string, ApiEvent[]>();
  listeners = new Set<{
    getCursors: () => Readonly<Record<string, number>>;
    handlers: LiveStreamHandlers;
    connected: boolean;
  }>();
  streamConnections = 0;
  connections: ApiConnection[] = [
    {
      id: "ai_gateway",
      kind: "ai_gateway",
      label: "Cloudflare AI Gateway",
      status: "not_configured",
      config: {},
      hasSecret: false,
      updatedAt: 1,
    },
    {
      id: "chatgpt_legacy",
      kind: "chatgpt_legacy",
      label: "ChatGPT (Codex)",
      status: "not_configured",
      config: {},
      hasSecret: false,
      updatedAt: 1,
    },
    {
      id: "custom_openai",
      kind: "custom_openai",
      label: "Custom OpenAI-compatible API",
      status: "not_configured",
      config: {},
      hasSecret: false,
      updatedAt: 1,
    },
    {
      id: "opencode_go",
      kind: "opencode_go",
      label: "OpenCode Go",
      status: "not_configured",
      config: { modelId: "deepseek-v4.1-flash" },
      hasSecret: false,
      updatedAt: 1,
    },
    {
      id: "openrouter",
      kind: "openrouter",
      label: "OpenRouter",
      status: "not_configured",
      config: { modelId: "deepseek/deepseek-v4.1-flash-1214" },
      hasSecret: false,
      updatedAt: 1,
    },
  ];
  memories: ApiMemory[] = [];
  connectors: ApiConnector[] = [];
  connectorTools: ApiConnectorTool[] = [];
  approvals = new Map<string, ApiApproval>();
  machines: ApiMachine[] = [];
  routines: ApiRoutine[] = [];
  work: ApiWorkItem[] = [];
  inbox: ApiInboxItem[] = [];
  learned: ApiLearnedItem[] = [];
  usage: ApiUsageSummary | null = null;
  devices: LiveDevice[] = [];
  passkeys: LivePasskey[] = [];
  passkeyStep: ApiPasskeyStep | null = null;
  passkeyNotices: ApiPasskeyNotice[] = [];
  /** Undo answers as if this device had made the change. */
  undoSignsOut = false;
  approvalDevice: ApiApprovalDevice | null = null;
  /** Adding needs an existing passkey to say yes, as the Hub does. */
  passkeyConfirm = false;
  private waitingPasskey: LivePasskey | null = null;
  invites: LiveInvite[] = [];
  calls: Array<{ method: string; args: unknown[] }> = [];
  activeRuns = new Map<string, ApiRun>();
  pushSubscriptions: ApiPushSubscription[] = [];
  pushTestResult: ApiPushTestResult = { sent: 1, failed: 0 };
  runNotifications = true;
  presence: Array<{ botId: string; sessionId: string; viewing: boolean }> = [];
  chatGptDevice: ApiChatGptDeviceLogin = { status: "not_started" };
  chatGptDeviceStart: ApiChatGptDeviceLogin | null = null;
  chatGptDevicePolls: ApiChatGptDeviceLogin[] = [];
  chatGptModels: ApiCodexModelCatalog = {
    models: FAKE_CODEX_MODELS.map((model) => ({ ...model })),
    defaultModelId: CHATGPT_DEFAULT_MODEL,
    source: "live",
    status: "ok",
  };

  config = {
    auth401: false,
    memories404: false,
    machines404: false,
    autoReply: true,
    replyChunks: ["Hello", " from the Hub."],
    nextBlocked: null as ApiBlocked | null,
    failSend: false,
    failUpdateBot: null as string | null,
    /** Delays the response (and the echo) so tests can inspect the pending state. */
    sendWait: null as Promise<void> | null,
    tokenExpired: false,
    finishBeforeResponse: null as { status: "done" | "failed" | "stopped"; text: string } | null,
    connectorTestError: null as string | null,
    connectorOAuth: null as null | "sign_in" | "reauth" | "unsupported",
    connectorSignInUrl: "https://auth.example.test/authorize",
    failRunRoutine: null as string | null,
    unreachableAnswers: 0,
    /** The bot can no longer find the exact call of an unknown result. */
    callsAreGone: false,
    failPasskey: false,
    /** What the Hub answers a passkey check with, by its stable code. */
    passkeyProofError: null as { status: number; code: string } | null,
    passkeyAvailableError: null as number | null,
    failListPasskeys: false,
    listPasskeysWait: null as Promise<void> | null,
    failListApprovals: false,
    failRemoveDevice: false,
    deviceRemovalConflict: false,
    failRemovePasskey: false,
    passkeyRemovalConflict: false,
    failChatGptDeviceStart: null as string | null,
    failPutConnection: null as string | null,
    providerCatalogs: {} as Partial<Record<ApiProviderCatalogKind, ApiProviderModelCatalog>>,
    failProviderCatalogs: {} as Partial<Record<ApiProviderCatalogKind, string>>,
    failChatGptModels: null as string | null,
    failGatewayGateways: null as string | null,
    /** Simulate missing optional Cloudflare API discovery credentials. */
    gatewayDiscoveryUnavailable: false,
    gatewayGateways: null as ApiGatewayList | null,
    failGatewayModels: null as string | null,
    gatewayModels: null as ApiGatewayModelCatalog | null,
    /** Simulate a Worker without an AI binding. */
    gatewayAvailable: true,
    gatewayNotice: null as string | null,
    /** Simulate a Worker AI_GATEWAY_ID default. */
    gatewayDefaultId: "default",
  };

  /** Runs before getHistory takes its snapshot, for ordering tests. */
  beforeHistory: ((botId: string, sessionId: string) => void) | null = null;

  private id(prefix: string): string {
    this.counter += 1;
    return `${prefix}_${this.counter}`;
  }

  private record(method: string, ...args: unknown[]): void {
    this.calls.push({ method, args });
  }

  private requireAuth(): void {
    if (this.config.auth401) {
      throw new LiveApiError(401, "unauthorized", "unauthorized");
    }
  }

  activeRunsForBot(botId: string): ApiRun[] {
    return [...this.activeRuns.values()].filter((run) => run.botId === botId);
  }

  private withActiveRuns(bot: ApiBot): ApiBot {
    return { ...bot, activeRuns: this.activeRunsForBot(bot.id) };
  }

  async getBots(): Promise<{ bots: ApiBot[] }> {
    this.record("getBots");
    this.requireAuth();
    return { bots: this.bots.map((bot) => this.withActiveRuns(bot)) };
  }

  async getBot(botId: string): Promise<{ bot: ApiBot }> {
    this.record("getBot", botId);
    this.requireAuth();
    const bot = this.bots.find((candidate) => candidate.id === botId);
    if (!bot) throw new LiveApiError(404, "bot_not_found", "bot not found");
    return { bot: this.withActiveRuns(bot) };
  }

  async createBot(input: {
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
    this.record("createBot", input);
    this.requireAuth();
    const now = Date.now();
    let botId = this.id("bot");
    while (this.bots.some((candidate) => candidate.id === botId)) botId = this.id("bot");
    const bot: ApiBot = {
      id: botId,
      name: input.name,
      themeColor: (input.themeColor ?? "mint-deep") as ApiBot["themeColor"],
      avatar: (input.avatar ?? "auto") as ApiBot["avatar"],
      personality: input.personality ?? "Warm, curious and concise.",
      soul: input.soul ?? `You are ${input.name}, a helpful personal assistant.`,
      modelConnectionId: input.modelConnectionId ?? null,
      modelId: input.modelId ?? null,
      autoMemory: input.autoMemory !== false,
      computerMode: input.computerMode ?? "auto",
      pinnedMachineId: null,
      maxTurns: input.maxTurns ?? null,
      runTokenLimit: input.runTokenLimit ?? null,
      runMoneyLimitUsd: input.runMoneyLimitUsd ?? null,
      routineCaps: input.routineCaps !== false,
      createdAt: now,
      updatedAt: now,
    };
    this.bots.push(bot);
    this.sessions.set(bot.id, []);
    return { bot };
  }

  async updateBot(
    botId: string,
    patch: {
      name?: string;
      themeColor?: string;
      avatar?: string;
      personality?: string;
      soul?: string;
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
    this.record("updateBot", botId, patch);
    this.requireAuth();
    if (this.config.failUpdateBot) {
      throw new LiveApiError(500, "update_failed", this.config.failUpdateBot);
    }
    const bot = this.bots.find((candidate) => candidate.id === botId);
    if (!bot) throw new LiveApiError(404, "bot_not_found", "bot not found");
    if (patch.name !== undefined) bot.name = patch.name;
    if (patch.themeColor !== undefined) bot.themeColor = patch.themeColor as ApiBot["themeColor"];
    if (patch.avatar !== undefined) bot.avatar = patch.avatar as ApiBot["avatar"];
    if (patch.personality !== undefined) bot.personality = patch.personality;
    if (patch.soul !== undefined && patch.soul !== bot.soul) {
      const version = bot.soulVersion ?? 1;
      if (patch.soulVersion !== undefined && patch.soulVersion !== version) {
        throw new LiveApiError(409, "soul_stale", "The soul changed since you opened it. Nothing was saved.");
      }
      bot.soul = patch.soul;
      bot.soulVersion = version + 1;
    }
    if (patch.modelConnectionId !== undefined) bot.modelConnectionId = patch.modelConnectionId;
    if (patch.modelId !== undefined) bot.modelId = patch.modelId;
    if (patch.autoMemory !== undefined) bot.autoMemory = patch.autoMemory;
    if (patch.computerMode !== undefined) bot.computerMode = patch.computerMode;
    if (patch.pinnedMachineId !== undefined) {
      bot.pinnedMachineId = patch.pinnedMachineId;
      if (patch.pinnedMachineId !== null && patch.computerMode === undefined) {
        bot.computerMode = "auto";
      }
    }
    if (bot.computerMode === "none") bot.pinnedMachineId = null;
    if (patch.maxTurns !== undefined) bot.maxTurns = patch.maxTurns;
    if (patch.runTokenLimit !== undefined) bot.runTokenLimit = patch.runTokenLimit;
    if (patch.runMoneyLimitUsd !== undefined) bot.runMoneyLimitUsd = patch.runMoneyLimitUsd;
    if (patch.routineCaps !== undefined) bot.routineCaps = patch.routineCaps;
    bot.updatedAt = Date.now();
    return { bot: this.withActiveRuns(bot) };
  }

  async getSessions(botId: string): Promise<{ sessions: ApiSession[] }> {
    this.record("getSessions", botId);
    this.requireAuth();
    return {
      sessions: (this.sessions.get(botId) ?? []).slice().sort((a, b) => b.lastOpenedAt - a.lastOpenedAt),
    };
  }

  async createSession(botId: string, title = "New chat"): Promise<{ session: ApiSession }> {
    this.record("createSession", botId, title);
    this.requireAuth();
    const now = Date.now();
    const existingIds = new Set<string>();
    for (const list of this.sessions.values()) {
      for (const item of list) existingIds.add(item.id);
    }
    let sessionId = this.id("sess");
    while (existingIds.has(sessionId)) sessionId = this.id("sess");
    const session: ApiSession = {
      id: sessionId,
      botId,
      title,
      lastOpenedAt: now,
      createdAt: now,
      updatedAt: now,
    };
    const list = this.sessions.get(botId) ?? [];
    list.push(session);
    this.sessions.set(botId, list);
    this.messages.set(session.id, []);
    return { session };
  }

  async renameSession(botId: string, sessionId: string, title: string): Promise<{ session: ApiSession }> {
    this.record("renameSession", botId, sessionId, title);
    this.requireAuth();
    const session = (this.sessions.get(botId) ?? []).find((item) => item.id === sessionId);
    if (!session) throw new LiveApiError(404, "session_not_found", "session not found");
    session.title = title;
    return { session };
  }

  async deleteSession(botId: string, sessionId: string): Promise<{ deleted: boolean }> {
    this.record("deleteSession", botId, sessionId);
    this.requireAuth();
    const active = this.activeRuns.get(sessionId);
    if (active && active.botId === botId) {
      throw new LiveApiError(409, "session_busy", "cannot delete a session with an active run");
    }
    this.sessions.set(
      botId,
      (this.sessions.get(botId) ?? []).filter((item) => item.id !== sessionId),
    );
    this.messages.delete(sessionId);
    return { deleted: true };
  }

  async getHistory(botId: string, sessionId: string): Promise<ApiHistory> {
    this.record("getHistory", botId, sessionId);
    this.requireAuth();
    this.beforeHistory?.(botId, sessionId);
    const session = (this.sessions.get(botId) ?? []).find((item) => item.id === sessionId);
    if (!session) throw new LiveApiError(404, "session_not_found", "session not found");
    const activeRun = this.activeRuns.get(sessionId) ?? null;
    const receipts = (this.events.get(botId) ?? [])
      .filter(
        (event): event is Extract<ApiEvent, { type: "memory.changed" }> =>
          event.type === "memory.changed" && event.sessionId === sessionId,
      )
      .map((event) => ({
        sessionId: event.sessionId,
        runId: event.runId,
        ...(event.messageId ? { messageId: event.messageId } : {}),
        action: event.action,
        memory: event.memory,
        ...(event.replaced ? { replaced: event.replaced } : {}),
        at: event.at,
      }));
    const history: ApiHistory = {
      session,
      messages: (this.messages.get(sessionId) ?? []).slice(),
      activeRun: activeRun
        ? {
            ...activeRun,
            ...(activeRun.streamText !== undefined ? { streamText: activeRun.streamText } : {}),
          }
        : null,
      lastSeq: (this.events.get(botId) ?? []).at(-1)?.seq ?? 0,
      memoryReceipts: receipts,
      approvals: [...this.approvals.values()]
        .filter((approval) => approval.sessionId === sessionId && approval.botId === botId)
        .sort((a, b) => a.createdAt - b.createdAt),
      secretRequests: structuredClone(
        this.secretRequests.filter((request) => request.sessionId === sessionId),
      ),
    };
    return history;
  }

  emit(
    botId: string,
    event: DistributiveOmit<ApiEvent, "seq" | "botId" | "at"> & { at?: number },
    deliver = true,
  ): ApiEvent {
    const list = this.events.get(botId) ?? [];
    const seq = (list.at(-1)?.seq ?? 0) + 1;
    const full = { ...event, seq, botId, at: event.at ?? Date.now() } as ApiEvent;
    list.push(full);
    this.events.set(botId, list);
    if (deliver) this.deliverEvent(botId, full);
    return full;
  }

  deliverEvent(botId: string, event: ApiEvent): void {
    for (const listener of this.listeners) {
      if (!listener.connected) continue;
      if (event.seq > (listener.getCursors()[botId] ?? 0)) {
        listener.handlers.onEvent(botId, event);
      }
    }
  }

  /** Deliver a frame without cursor filtering, as a server replay could. */
  deliverDuplicate(botId: string, event: ApiEvent): void {
    for (const listener of this.listeners) {
      if (listener.connected) listener.handlers.onEvent(botId, event);
    }
  }

  emitApp(event: ApiAppEvent): void {
    if (event.type === "bot.created" && !this.bots.some((bot) => bot.id === event.bot.id)) {
      this.bots.push(event.bot);
    }
    if (event.type === "bot.deleted") {
      this.bots = this.bots.filter((bot) => bot.id !== event.botId);
    }
    for (const listener of this.listeners) {
      if (listener.connected) listener.handlers.onAppEvent(event);
    }
  }

  private appStateEvent(): ApiAppEvent {
    return {
      type: "app.state",
      at: Date.now(),
      bots: this.bots.map((bot) => ({ ...bot })),
      machines: this.machines.map((machine) => ({ ...machine })),
      inboxCounts: Object.fromEntries(
        this.bots.map((bot) => [bot.id, this.inbox.filter((item) => item.botId === bot.id).length]),
      ),
    };
  }

  setActiveRun(run: ApiRun): void {
    this.activeRuns.set(run.sessionId, run);
  }

  completeReply(botId: string, sessionId: string, runId: string, text: string): void {
    const run = this.activeRuns.get(sessionId);
    if (!run) return;
    const assistant: ApiMessage = {
      id: this.id("msg"),
      sessionId,
      role: "assistant",
      text,
      runId,
      createdAt: Date.now(),
    };
    this.messages.set(sessionId, [...(this.messages.get(sessionId) ?? []), assistant]);
    this.activeRuns.delete(sessionId);
    this.emit(botId, { type: "session.message", sessionId, message: assistant });
    this.emit(botId, {
      type: "run.finished",
      sessionId,
      runId,
      status: "done",
      text,
      message: assistant,
    });
  }

  async sendMessage(
    botId: string,
    sessionId: string,
    body: { text: string; clientId?: string; timeZone?: string },
  ): Promise<ApiSendResult> {
    this.record("sendMessage", botId, sessionId, body);
    this.requireAuth();
    if (this.config.sendWait) await this.config.sendWait;
    if (this.config.failSend) {
      throw new LiveApiError(0, "network_error", "Network error. Check your connection.");
    }
    if (this.config.nextBlocked) {
      const blocked = this.config.nextBlocked;
      this.config.nextBlocked = null;
      this.emit(botId, { type: "run.blocked", sessionId, blocked });
      return { accepted: false, blocked, draft: body.text };
    }
    const existing = this.activeRuns.get(sessionId);
    if (existing) {
      const blocked: ApiBlocked = {
        reason: "bot_busy",
        message: "This chat is already running a task. Stop it or wait for it to finish.",
        recovery: "Open the running chat",
        nothingRan: true,
        activeRun: existing,
      };
      return { accepted: false, blocked, draft: body.text };
    }
    if (this.activeRunsForBot(botId).length >= 3) {
      const blocked: ApiBlocked = {
        reason: "too_many_runs",
        message:
          "Too many chats running at once for this bot (limit 3). Stop one or wait for a chat to finish, then send again.",
        recovery: "Try again",
        nothingRan: true,
      };
      return { accepted: false, blocked, draft: body.text };
    }
    const session = (this.sessions.get(botId) ?? []).find((item) => item.id === sessionId);
    if (!session) throw new LiveApiError(404, "session_not_found", "session not found");
    const now = Date.now();
    const runId = this.id("run");
    const userMessage: ApiMessage = {
      id: body.clientId ?? this.id("msg"),
      sessionId,
      role: "user",
      text: body.text,
      runId,
      createdAt: now,
    };
    if (session.title === "New chat") session.title = body.text.slice(0, 60);
    this.messages.set(sessionId, [...(this.messages.get(sessionId) ?? []), userMessage]);
    const run: ApiRun = {
      id: runId,
      botId,
      sessionId,
      sessionTitle: session.title,
      sourceSessionId: sessionId,
      sourceSessionTitle: session.title,
      status: "running",
      startedAt: now,
      updatedAt: now,
      streamText: "",
    };
    this.activeRuns.set(sessionId, run);
    this.emit(botId, { type: "session.message", sessionId, message: userMessage });
    this.emit(botId, { type: "run.started", sessionId, run });
    const finishEarly = this.config.finishBeforeResponse;
    if (finishEarly) {
      if (finishEarly.status === "done") {
        this.completeReply(botId, sessionId, runId, finishEarly.text);
      } else {
        userMessage.outcome = { status: finishEarly.status, text: finishEarly.text };
        this.activeRuns.delete(sessionId);
        this.emit(botId, {
          type: "run.finished",
          sessionId,
          runId,
          status: finishEarly.status,
          text: finishEarly.text,
        });
      }
    }
    const replyChunks = this.config.replyChunks;
    if (this.config.autoReply) {
      for (const chunk of replyChunks) {
        setTimeout(() => {
          const current = this.activeRuns.get(sessionId);
          if (!current || current.id !== runId) return;
          current.streamText = `${current.streamText ?? ""}${chunk}`;
          this.emit(botId, { type: "run.delta", sessionId, runId, text: chunk });
        }, 0);
      }
      setTimeout(() => {
        this.completeReply(botId, sessionId, runId, replyChunks.join(""));
      }, 5);
    }
    return { accepted: true, message: userMessage, run };
  }

  async clickReply(
    botId: string,
    sessionId: string,
    messageId: string,
    elementId: string,
    blockId?: string,
  ): Promise<ApiSendResult> {
    this.record("clickReply", botId, sessionId, messageId, elementId, ...(blockId ? [blockId] : []));
    this.requireAuth();
    const message = (this.messages.get(sessionId) ?? []).find((item) => item.id === messageId);
    const block = message?.blocks?.find((item) => item.id === blockId);
    const spec = (block?.type === "ui" ? block.spec : message?.rich) as { elements?: Record<string, { on?: { press?: { params?: { message?: string } } } }> } | undefined;
    const text = spec?.elements?.[elementId]?.on?.press?.params?.message ?? "clicked";
    return this.sendMessage(botId, sessionId, { text });
  }

  /** Set to refuse the next form as a busy bot would. */
  refuseForms = false;

  async submitForm(
    botId: string,
    sessionId: string,
    messageId: string,
    body: ApiFormSubmitRequest,
  ): Promise<ApiSendResult> {
    this.record("submitForm", botId, sessionId, messageId, body);
    this.requireAuth();
    if (this.refuseForms) {
      return {
        accepted: false,
        blocked: {
          reason: "bot_busy",
          message: "This chat is still working.",
          recovery: "Wait for it to finish.",
          nothingRan: true,
        },
        draft: "",
      };
    }
    const result = await this.sendMessage(botId, sessionId, { text: Object.values(body.values).join(", ") });
    if (result.accepted) {
      result.message.via = "form";
      result.message.formRef = { messageId, ...body };
    }
    return result;
  }

  async stop(botId: string, sessionId: string): Promise<{ stopped: boolean; runId?: string }> {
    this.record("stop", botId, sessionId);
    this.requireAuth();
    const run = this.activeRuns.get(sessionId);
    if (!run || run.botId !== botId) return { stopped: false };
    run.status = "stopping";
    this.activeRuns.delete(sessionId);
    const user = [...(this.messages.get(sessionId) ?? [])].reverse().find((item) => item.role === "user" && item.runId === run.id);
    if (user) user.outcome = { status: "stopped", text: "Stopped before an answer." };
    this.emit(botId, { type: "run.finished", sessionId, runId: run.id, status: "stopped", text: "Stopped before an answer." });
    // The real Bot DO cancels waiting approvals with the run.
    for (const approval of this.approvals.values()) {
      if (approval.botId !== botId || approval.runId !== run.id || approval.status !== "pending") {
        continue;
      }
      approval.status = "cancelled";
      approval.resolvedAt = Date.now();
      this.emit(botId, {
        type: "approval.resolved",
        sessionId: approval.sessionId,
        runId: approval.runId,
        approval: { ...approval },
      });
    }
    return { stopped: true, runId: run.id };
  }

  async pause(botId: string, sessionId: string): Promise<{ paused: boolean; runId?: string }> {
    this.record("pause", botId, sessionId);
    this.requireAuth();
    const run = this.activeRuns.get(sessionId);
    if (!run || run.botId !== botId) return { paused: false };
    run.status = "paused";
    this.emit(botId, { type: "run.paused", sessionId, runId: run.id });
    return { paused: true, runId: run.id };
  }

  async resume(botId: string, sessionId: string): Promise<{ resumed: boolean; runId?: string }> {
    this.record("resume", botId, sessionId);
    this.requireAuth();
    const run = this.activeRuns.get(sessionId);
    if (!run || run.botId !== botId) return { resumed: false };
    run.status = "running";
    this.emit(botId, { type: "run.resumed", sessionId, runId: run.id });
    return { resumed: true, runId: run.id };
  }

  async getConnections(): Promise<ApiModelConnectionsResponse> {
    this.record("getConnections");
    this.requireAuth();
    return {
      connections: this.connections.map((connection) => ({ ...connection })),
      capabilities: {
        ai_gateway: {
          ...(this.config.gatewayAvailable
            ? { available: true }
            : {
                available: false,
                notice:
                  this.config.gatewayNotice ??
                  "Cloudflare AI Gateway needs the Worker AI binding. Configure an AI binding in Cloudflare.",
              }),
          defaultGatewayId: this.config.gatewayDefaultId?.trim() || "default",
        },
      },
    };
  }

  async getChatGptModels(): Promise<ApiCodexModelCatalog> {
    this.record("getChatGptModels");
    this.requireAuth();
    if (this.config.failChatGptModels) {
      throw new LiveApiError(502, "codex_catalog_unavailable", this.config.failChatGptModels);
    }
    return {
      ...this.chatGptModels,
      models: this.chatGptModels.models.map((model) => ({ ...model })),
    };
  }

  async updateChatGptModel(modelId: string): Promise<{ connection: ApiConnection }> {
    this.record("updateChatGptModel", modelId);
    this.requireAuth();
    const known = this.chatGptModels.models.some((model) => model.id === modelId);
    if (!modelId.trim() || !known) {
      throw new LiveApiError(400, "invalid_model", `Unknown Codex model ${modelId}`);
    }
    const existing = this.connections.find((connection) => connection.id === "chatgpt_legacy")!;
    const connection: ApiConnection = {
      ...existing,
      config: { ...existing.config, modelId },
      updatedAt: Date.now(),
    };
    this.connections = this.connections.map((item) =>
      item.id === "chatgpt_legacy" ? connection : item,
    );
    return { connection };
  }

  async putConnection(id: string, body: Record<string, unknown>): Promise<{ connection: ApiConnection }> {
    this.record("putConnection", id, body);
    this.requireAuth();
    if (this.config.failPutConnection) {
      throw new LiveApiError(400, "connector_master_key_missing", this.config.failPutConnection);
    }
    const meta = API_IDS[id];
    if (!meta) throw new LiveApiError(404, "model_connection_not_found", "unknown connection");
    const existing = this.connections.find((connection) => connection.id === id)!;
    const config = { ...existing.config };
    let status: ApiConnection["status"] = "not_configured";
    let hasSecret = existing.hasSecret;
    if (meta.kind === "ai_gateway") {
      if (!this.config.gatewayAvailable) {
        throw new LiveApiError(
          400,
          "ai_binding_not_configured",
          "Cloudflare AI Gateway needs the Worker AI binding. Configure an AI binding in Cloudflare.",
        );
      }
      const defaultGatewayId = this.config.gatewayDefaultId?.trim() || "default";
      if (typeof body.gatewayId === "string") {
        config.gatewayId = body.gatewayId.trim() || defaultGatewayId;
      } else if (!config.gatewayId?.trim()) {
        config.gatewayId = defaultGatewayId;
      }
      if (typeof body.modelId === "string") config.modelId = body.modelId;
      status = config.gatewayId && config.modelId ? "ready" : "not_configured";
    } else if (meta.kind === "custom_openai") {
      if (typeof body.baseUrl === "string") config.baseUrl = body.baseUrl;
      if (typeof body.modelId === "string") config.modelId = body.modelId;
      status = config.baseUrl && config.modelId ? "key_stored" : "not_configured";
    } else if (meta.kind === "opencode_go" || meta.kind === "openrouter") {
      const hasModelIdField = Object.hasOwn(body, "modelId");
      const hasApiKeyField = Object.hasOwn(body, "apiKey");
      if (!hasModelIdField && !hasApiKeyField) {
        throw new LiveApiError(400, "invalid_setting", "apiKey or modelId is required");
      }
      let nextModelId: string | undefined;
      if (hasModelIdField) {
        if (typeof body.modelId !== "string" || body.modelId.trim().length === 0) {
          throw new LiveApiError(400, "invalid_model", "modelId must be a non-empty string");
        }
        nextModelId = body.modelId.trim();
        if (
          nextModelId.length > 256 ||
          !/^[A-Za-z0-9][A-Za-z0-9._:/-]*$/.test(nextModelId)
        ) {
          throw new LiveApiError(400, "invalid_model", "modelId is not a valid model id");
        }
      }
      let apiKey: string | undefined;
      if (hasApiKeyField) {
        if (typeof body.apiKey !== "string") {
          throw new LiveApiError(400, "invalid_setting", "apiKey must be a non-empty string");
        }
        apiKey = body.apiKey.trim();
        if (apiKey.length === 0) {
          throw new LiveApiError(400, "invalid_setting", "apiKey must be a non-empty string");
        }
        if (apiKey.length > 1024 || /[\s\u0000-\u001f\u007f]/.test(apiKey)) {
          throw new LiveApiError(400, "invalid_setting", "apiKey is not valid");
        }
      }
      if (!apiKey && !existing.hasSecret) {
        throw new LiveApiError(
          400,
          "invalid_setting",
          "apiKey is required before saving a model",
        );
      }
      if (nextModelId) config.modelId = nextModelId;
      if (!config.modelId) {
        config.modelId =
          meta.kind === "opencode_go"
            ? "deepseek-v4.1-flash"
            : "deepseek/deepseek-v4.1-flash-1214";
      }
      if (apiKey) hasSecret = true;
      status = "connected";
    } else {
      if (typeof body.accountId === "string") config.accountId = body.accountId;
      if (typeof body.modelId === "string") config.modelId = body.modelId;
      if (typeof body.expiresAt === "number") config.expiresAt = body.expiresAt;
      hasSecret = typeof body.accessToken === "string" && body.accessToken.length > 0;
      status = hasSecret ? "connected" : "not_configured";
    }
    const connection: ApiConnection = {
      id,
      kind: meta.kind,
      label: meta.label,
      status,
      config,
      hasSecret,
      updatedAt: Date.now(),
    };
    this.connections = this.connections.map((item) => (item.id === id ? connection : item));
    return { connection };
  }

  private applyChatGptDeviceResult(result: ApiChatGptDeviceLogin): ApiChatGptDeviceLogin {
    this.chatGptDevice = result;
    if (result.status === "connected") {
      const existing = this.connections.find((connection) => connection.id === "chatgpt_legacy")!;
      const connection: ApiConnection =
        result.connection ??
        {
          ...existing,
          status: "connected",
          hasSecret: true,
          config: {
            modelId: CHATGPT_DEFAULT_MODEL,
            accountId: "acct_device",
            expiresAt: Date.now() + 3_600_000,
          },
          updatedAt: Date.now(),
        };
      this.connections = this.connections.map((item) =>
        item.id === "chatgpt_legacy" ? connection : item,
      );
      return { status: "connected", connection };
    }
    return result;
  }

  async startChatGptDeviceLogin(): Promise<ApiChatGptDeviceLogin> {
    this.record("startChatGptDeviceLogin");
    this.requireAuth();
    if (this.config.failChatGptDeviceStart) {
      throw new LiveApiError(502, "chatgpt_device_unavailable", this.config.failChatGptDeviceStart);
    }
    const pending: ApiChatGptDeviceLogin = this.chatGptDeviceStart ?? {
      status: "pending",
      userCode: "ABCD-EFGH",
      verificationUri: "https://auth.openai.com/codex/device",
      expiresAt: Date.now() + 15 * 60 * 1000,
      intervalSeconds: 5,
    };
    return this.applyChatGptDeviceResult(pending);
  }

  async getChatGptDeviceLoginStatus(): Promise<ApiChatGptDeviceLogin> {
    this.record("getChatGptDeviceLoginStatus");
    this.requireAuth();
    const next = this.chatGptDevicePolls.shift();
    return this.applyChatGptDeviceResult(next ?? this.chatGptDevice);
  }

  async cancelChatGptDeviceLogin(): Promise<ApiChatGptDeviceLogin> {
    this.record("cancelChatGptDeviceLogin");
    this.requireAuth();
    return this.applyChatGptDeviceResult({ status: "not_started" });
  }

  async refreshConnection(id: string): Promise<{ connection: ApiConnection }> {
    this.record("refreshConnection", id);
    this.requireAuth();
    const connection = this.connections.find((item) => item.id === id) ?? this.connections[1]!;
    const status: ApiConnection["status"] = this.config.tokenExpired ? "expired" : "connected";
    const updated = { ...connection, status };
    this.connections = this.connections.map((item) => (item.id === id ? updated : item));
    return { connection: updated };
  }

  async deleteConnection(id: string): Promise<{ connection: ApiConnection }> {
    this.record("deleteConnection", id);
    this.requireAuth();
    const meta = API_IDS[id];
    if (!meta) throw new LiveApiError(404, "model_connection_not_found", "unknown connection");
    const connection: ApiConnection = {
      id,
      kind: meta.kind,
      label: meta.label,
      status: "not_configured",
      config: {},
      hasSecret: false,
      updatedAt: Date.now(),
    };
    this.connections = this.connections.map((item) => (item.id === id ? connection : item));
    return { connection };
  }

  async getGatewayGateways(): Promise<ApiGatewayList> {
    this.record("getGatewayGateways");
    this.requireAuth();
    if (this.config.gatewayDiscoveryUnavailable) {
      throw new LiveApiError(
        400,
        "cloudflare_api_not_configured",
        "Live AI Gateway name discovery needs the optional Cloudflare API credentials. The default gateway or a manual Gateway ID still works.",
      );
    }
    if (this.config.failGatewayGateways) {
      throw new LiveApiError(502, "gateway_catalog_unavailable", this.config.failGatewayGateways);
    }
    const list = this.config.gatewayGateways ?? FAKE_GATEWAY_GATEWAYS;
    return { ...list, gateways: list.gateways.map((gateway) => ({ ...gateway })) };
  }

  async getGatewayModels(): Promise<ApiGatewayModelCatalog> {
    this.record("getGatewayModels");
    this.requireAuth();
    if (!this.config.gatewayAvailable) {
      throw new LiveApiError(
        400,
        "ai_binding_not_configured",
        "Cloudflare AI Gateway needs the Worker AI binding. Configure an AI binding in Cloudflare.",
      );
    }
    if (this.config.failGatewayModels) {
      throw new LiveApiError(502, "gateway_catalog_unavailable", this.config.failGatewayModels);
    }
    const catalog = this.config.gatewayModels ?? FAKE_GATEWAY_MODEL_CATALOG;
    return {
      ...catalog,
      models: catalog.models.map((model) => ({
        ...model,
        ...(model.input ? { input: [...model.input] } : {}),
      })),
    };
  }

  async getConnectionModels(id: string): Promise<ApiProviderModelCatalog> {
    this.record("getConnectionModels", id);
    this.requireAuth();
    const meta = API_IDS[id];
    if (!meta || (meta.kind !== "opencode_go" && meta.kind !== "openrouter")) {
      throw new LiveApiError(404, "model_connection_not_found", "unknown connection");
    }
    const failure = this.config.failProviderCatalogs[meta.kind];
    if (failure) {
      throw new LiveApiError(502, "provider_catalog_unavailable", failure);
    }
    const catalog = this.config.providerCatalogs[meta.kind] ?? FAKE_PROVIDER_CATALOGS[meta.kind];
    return {
      ...catalog,
      models: catalog.models.map((model) => ({ ...model, input: [...model.input] })),
    };
  }

  async getDevices(): Promise<{ devices: LiveDevice[] }> {
    this.record("getDevices");
    this.requireAuth();
    return { devices: this.devices.map((device) => ({ ...device })) };
  }

  async createInvite(): Promise<LiveInvite> {
    this.record("createInvite");
    this.requireAuth();
    const invite: LiveInvite = {
      code: "invite-code",
      url: "https://hub.example.test/invite#invite-code",
      expiresAt: Date.now() + 600_000,
    };
    this.invites.push(invite);
    return invite;
  }

  async revokeDevice(
    deviceId: string,
    choice?: LiveDeviceRemovalChoice,
  ): Promise<LiveDeviceRemovalResult> {
    this.record("revokeDevice", deviceId, choice);
    this.requireAuth();
    if (this.config.deviceRemovalConflict) {
      throw new LiveApiError(409, "device_passkeys_changed", "passkeys changed");
    }
    if (this.config.failRemoveDevice) {
      throw new LiveApiError(500, "remove_failed", "could not remove device");
    }
    const device = this.devices.find((item) => item.id === deviceId);
    if (!device) throw new LiveApiError(404, "device_not_found", "device not found");
    let removedPasskeys = 0;
    if (!device.current) this.requireProof(choice?.response);
    if (choice?.passkeys === "remove") {
      const ids = new Set(choice.passkeyIds ?? []);
      const before = this.passkeys.length;
      this.passkeys = this.passkeys.filter(
        (passkey) => !(ids.has(passkey.id) && passkey.deviceId === deviceId),
      );
      removedPasskeys = before - this.passkeys.length;
    }
    device.revokedAt = Date.now();
    return { device: { ...device }, removedPasskeys };
  }

  async logout(choice?: LiveDeviceRemovalChoice): Promise<{ ok: true }> {
    this.record("logout", choice);
    if (this.config.deviceRemovalConflict) {
      throw new LiveApiError(409, "device_passkeys_changed", "passkeys changed");
    }
    if (this.config.failRemoveDevice) {
      throw new LiveApiError(500, "remove_failed", "could not remove device");
    }
    if (choice?.passkeys === "remove") {
      this.requireProof(choice.response);
      const ids = new Set(choice.passkeyIds ?? []);
      this.passkeys = this.passkeys.filter((passkey) => !ids.has(passkey.id));
    }
    return { ok: true };
  }

  async passkeyAvailable(): Promise<{ available: boolean }> {
    this.record("passkeyAvailable");
    if (this.config.passkeyAvailableError !== null) {
      throw new LiveApiError(
        this.config.passkeyAvailableError,
        "availability_failed",
        "Could not check for passkeys.",
      );
    }
    return { available: this.passkeys.length > 0 };
  }

  async beginPasskeySignIn(): Promise<{ options: PublicKeyCredentialRequestOptionsJSON }> {
    this.record("beginPasskeySignIn");
    if (this.config.failPasskey) throw new LiveApiError(401, "invalid_passkey", "invalid_passkey");
    return {
      options: {
        challenge: "fake-challenge",
        rpId: "hub.example.test",
        timeout: 60_000,
        userVerification: "required",
      },
    };
  }

  async finishPasskeySignIn(
    response: AuthenticationResponseJSON,
    label?: string,
  ): Promise<{ device: LiveDevice }> {
    this.record("finishPasskeySignIn", response, label);
    if (this.config.failPasskey) throw new LiveApiError(401, "invalid_passkey", "invalid_passkey");
    const device: LiveDevice = {
      id: this.id("dev"),
      label: label ?? "Passkey device",
      createdAt: Date.now(),
      lastSeenAt: Date.now(),
      revokedAt: null,
      current: true,
    };
    this.devices = this.devices.map((entry) => ({ ...entry, current: false }));
    this.devices.push(device);
    return { device };
  }

  private requireProof(response: unknown): void {
    if (this.config.passkeyProofError) {
      const { status, code } = this.config.passkeyProofError;
      throw new LiveApiError(status, code, code);
    }
    if (!response) throw new LiveApiError(403, "passkey_proof_required", "needs a passkey");
  }

  private promptOptions(challenge: string): PublicKeyCredentialRequestOptionsJSON {
    return { challenge, rpId: "hub.example.test", timeout: 60_000, userVerification: "required" };
  }

  async beginPasskeyChange(
    change: LivePasskeyChange,
  ): Promise<{ options: PublicKeyCredentialRequestOptionsJSON }> {
    this.record("beginPasskeyChange", change);
    this.requireAuth();
    return { options: this.promptOptions("change-challenge") };
  }

  applyPasskeyChange(
    change: LivePasskeyChange,
    response: AuthenticationResponseJSON,
  ): Promise<LivePasskeyChangeResult> {
    return this.#applyPasskeyChange(change, response);
  }

  async #applyPasskeyChange(
    change: LivePasskeyChange,
    response: AuthenticationResponseJSON,
  ): Promise<LivePasskeyChangeResult> {
    this.record("applyPasskeyChange", change, response);
    this.requireAuth();
    this.requireProof(response);
    this.approvalDevice ??= { id: "dev_self", approvalWindowMinutes: 5, approvalWindow: 5 };
    if (change.kind === "approval-window") {
      const next = "window" in change ? change.window : change.minutes;
      this.approvalDevice = {
        ...this.approvalDevice,
        approvalWindowMinutes: next === "session" ? 0 : next,
        approvalWindow: next,
      };
      this.devices = this.devices.map((device) =>
        device.id === this.approvalDevice!.id
          ? { ...device, trusted: next === "session" }
          : device,
      );
    }
    if (change.kind === "undo") {
      this.passkeyNotices = this.passkeyNotices.filter(({ id }) => id !== change.noticeId);
      return { device: this.approvalDevice, ...(this.undoSignsOut ? { signedOut: true } : {}) };
    }
    this.passkeyStep = null;
    const passkey = change.kind === "add" ? this.waitingPasskey : null;
    if (passkey) this.passkeys.push(passkey);
    return { device: this.approvalDevice, ...(passkey ? { passkey } : {}) };
  }

  async beginApprovalWindow(
    publicKey: string,
    window: number | "session",
  ): Promise<{ options: PublicKeyCredentialRequestOptionsJSON }> {
    this.record("beginApprovalWindow", publicKey, window);
    this.requireAuth();
    return { options: this.promptOptions("window-challenge") };
  }

  async finishApprovalWindow(
    response: AuthenticationResponseJSON,
  ): Promise<{ delegation: { id: string; expiresInMs: number | null } }> {
    this.record("finishApprovalWindow", response);
    this.requireAuth();
    this.requireProof(response);
    const choice =
      this.approvalDevice?.approvalWindow ?? this.approvalDevice?.approvalWindowMinutes ?? 5;
    return {
      delegation: {
        id: this.id("adl"),
        expiresInMs: choice === "session" ? null : choice * 60_000,
      },
    };
  }

  async beginApproval(
    botId: string,
    approvalId: string,
    decision: ApiApprovalDecision,
    argumentsDigest: string,
  ): Promise<{ options: PublicKeyCredentialRequestOptionsJSON }> {
    this.record("beginApproval", botId, approvalId, decision, argumentsDigest);
    this.requireAuth();
    if (this.approvals.get(approvalId)?.status !== "pending") {
      throw new LiveApiError(409, "approval_already_resolved", "approval already resolved");
    }
    return { options: this.promptOptions("approval-challenge") };
  }

  requirePasskey = true;

  async beginRequirePasskeyOff(): Promise<{ options: PublicKeyCredentialRequestOptionsJSON }> {
    this.record("beginRequirePasskeyOff");
    this.requireAuth();
    return { options: this.promptOptions("require-passkey-off-challenge") };
  }

  async setRequirePasskey(
    enabled: boolean,
    response?: AuthenticationResponseJSON,
  ): Promise<{ requirePasskey: boolean }> {
    this.record("setRequirePasskey", enabled, response);
    this.requireAuth();
    if (!enabled) this.requireProof(response);
    this.requirePasskey = enabled;
    return { requirePasskey: enabled };
  }

  async listPasskeys(): Promise<LivePasskeyList> {
    this.record("listPasskeys");
    this.requireAuth();
    if (this.config.listPasskeysWait) await this.config.listPasskeysWait;
    if (this.config.failListPasskeys) {
      throw new LiveApiError(500, "passkeys_unavailable", "could not load passkeys");
    }
    return {
      passkeys: this.passkeys.map((passkey) => ({ ...passkey })),
      step: this.passkeyStep,
      device: this.approvalDevice,
      notices: this.passkeyNotices.map((notice) => ({ ...notice })),
      requirePasskey: this.requirePasskey,
    };
  }

  async dismissPasskeyNotice(noticeId: string): Promise<{ dismissed: true }> {
    this.record("dismissPasskeyNotice", noticeId);
    this.requireAuth();
    this.passkeyNotices = this.passkeyNotices.filter(({ id }) => id !== noticeId);
    return { dismissed: true };
  }

  async beginPasskeyRegistration(
    name?: string,
  ): Promise<{ options: PublicKeyCredentialCreationOptionsJSON }> {
    this.record("beginPasskeyRegistration", name);
    this.requireAuth();
    if (this.config.failPasskey) throw new LiveApiError(503, "passkey_unavailable", "unavailable");
    return {
      options: {
        challenge: "fake-registration-challenge",
        rp: { id: "hub.example.test", name: "tinybots" },
        user: { id: "dGlueWJvdC1vd25lcg", name: "tinybots owner", displayName: "tinybots owner" },
        pubKeyCredParams: [{ type: "public-key", alg: -7 }],
        timeout: 60_000,
        attestation: "none",
        authenticatorSelection: {
          residentKey: "required",
          requireResidentKey: true,
          userVerification: "required",
        },
        excludeCredentials: [],
      },
    };
  }

  async finishPasskeyRegistration(
    response: RegistrationResponseJSON,
    name?: string,
  ): Promise<{ passkey: LivePasskey } | { confirm: PublicKeyCredentialRequestOptionsJSON }> {
    this.record("finishPasskeyRegistration", response, name);
    this.requireAuth();
    if (this.config.failPasskey) throw new LiveApiError(400, "invalid_passkey", "invalid_passkey");
    const passkey: LivePasskey = {
      id: this.id("pk"),
      name: name ?? "Passkey",
      createdAt: Date.now(),
      lastUsedAt: null,
      deviceId: this.devices.find((device) => device.current)?.id ?? "",
      usedBy: [],
      unknownUse: false,
    };
    if (this.passkeyConfirm) {
      this.waitingPasskey = passkey;
      return { confirm: this.promptOptions("confirm-challenge") };
    }
    this.passkeys.push(passkey);
    this.passkeyStep = null;
    return { passkey };
  }

  async deletePasskey(
    passkeyId: string,
    knownUsedBy: string[] | undefined,
    response: AuthenticationResponseJSON,
  ): Promise<{ deleted: boolean }> {
    this.record("deletePasskey", passkeyId, knownUsedBy, response);
    this.requireAuth();
    this.requireProof(response);
    if (this.config.passkeyRemovalConflict) {
      throw new LiveApiError(409, "device_passkeys_changed", "passkeys changed");
    }
    if (this.config.failRemovePasskey) {
      throw new LiveApiError(500, "remove_failed", "could not remove passkey");
    }
    this.passkeys = this.passkeys.filter((passkey) => passkey.id !== passkeyId);
    return { deleted: true };
  }

  async getMachines(): Promise<{ machines: ApiMachine[] }> {
    this.record("getMachines");
    this.requireAuth();
    if (this.config.machines404) throw new LiveApiError(404, "not_found", "not found");
    return { machines: this.machines.map((machine) => ({ ...machine })) };
  }

  async beginAccessChange(
    change: Record<string, unknown>,
    delegationId?: string,
  ): Promise<
    | { mode: "free" }
    | { mode: "passkey"; options: PublicKeyCredentialRequestOptionsJSON }
    | { mode: "delegation"; challenge: string; changeDigest: string }
  > {
    this.record("beginAccessChange", change, delegationId);
    this.requireAuth();
    if (delegationId) {
      return {
        mode: "delegation",
        challenge: `acc_chal_${++this.counter}`,
        changeDigest: `acc_digest_${this.counter}`,
      };
    }
    return { mode: "passkey", options: this.promptOptions("access-change-challenge") };
  }

  async createPairingCode(): Promise<{ code: string; expiresAt: number; pairingId?: string }> {
    this.record("createPairingCode");
    this.requireAuth();
    if (this.config.machines404) throw new LiveApiError(404, "not_found", "not found");
    this.pairingCodeCalls += 1;
    return {
      code: "K7M9Q2X48RTV",
      expiresAt: Date.now() + 600_000,
      pairingId: `pair_${this.pairingCodeCalls}`,
    };
  }

  async renameMachine(machineId: string, name: string): Promise<{ machine: ApiMachine }> {
    this.record("renameMachine", machineId, name);
    this.requireAuth();
    const machine = this.machines.find((item) => item.id === machineId);
    if (!machine) throw new LiveApiError(404, "machine_not_found", "machine not found");
    machine.name = name;
    return { machine: { ...machine } };
  }

  /** Set to make the next update request fail like the Hub would. */
  updateRefusal: string | null = null;

  async updateMachine(machineId: string, version: string): Promise<{ machine: ApiMachine }> {
    this.record("updateMachine", machineId, version);
    this.requireAuth();
    const machine = this.machines.find((item) => item.id === machineId);
    if (!machine?.update) throw new LiveApiError(404, "machine_not_found", "machine not found");
    if (this.updateRefusal) {
      throw new LiveApiError(409, "release_changed", this.updateRefusal);
    }
    machine.update = {
      ...machine.update,
      job: { phase: "requested", version, progress: null, error: null, updatedAt: Date.now() },
    };
    return { machine: { ...machine } };
  }

  async deleteMachine(machineId: string): Promise<{ ok: true }> {
    this.record("deleteMachine", machineId);
    this.requireAuth();
    this.machines = this.machines.filter((machine) => machine.id !== machineId);
    return { ok: true };
  }

  async getMemories(botId: string): Promise<{ memories: ApiMemory[] }> {
    this.record("getMemories", botId);
    this.requireAuth();
    if (this.config.memories404) throw new LiveApiError(404, "not_found", "not found");
    return { memories: this.memories.filter((memory) => memory.scope === "global" || memory.botId === botId) };
  }

  async createMemory(
    botId: string,
    input: { text: string; kind: string; scope: string },
  ): Promise<{ memory: ApiMemory }> {
    this.record("createMemory", botId, input);
    this.requireAuth();
    const now = Date.now();
    const memory: ApiMemory = {
      id: this.id("mem"),
      botId: input.scope === "global" ? null : botId,
      scope: input.scope as ApiMemory["scope"],
      kind: input.kind as ApiMemory["kind"],
      text: input.text,
      sourceSessionId: null,
      createdAt: now,
      updatedAt: now,
    };
    this.memories.push(memory);
    return { memory };
  }

  async updateMemory(memoryId: string, text: string): Promise<{ memory: ApiMemory }> {
    this.record("updateMemory", memoryId, text);
    this.requireAuth();
    const memory = this.memories.find((item) => item.id === memoryId);
    if (!memory) throw new LiveApiError(404, "memory_not_found", "memory not found");
    memory.text = text;
    memory.updatedAt = Date.now();
    return { memory: { ...memory } };
  }

  async deleteMemory(memoryId: string): Promise<{ memory: ApiMemory }> {
    this.record("deleteMemory", memoryId);
    this.requireAuth();
    const memory = this.memories.find((item) => item.id === memoryId);
    if (!memory) throw new LiveApiError(404, "memory_not_found", "memory not found");
    return { memory: { ...memory } };
  }

  async restoreMemory(memoryId: string): Promise<{ memory: ApiMemory }> {
    this.record("restoreMemory", memoryId);
    this.requireAuth();
    const memory = this.memories.find((item) => item.id === memoryId);
    if (!memory) throw new LiveApiError(404, "memory_not_found", "memory not found");
    return { memory: { ...memory } };
  }

  async getConnectors(): Promise<{ connectors: ApiConnector[] }> {
    this.record("getConnectors");
    this.requireAuth();
    return { connectors: this.connectors.map((connector) => structuredClone(connector)) };
  }

  async createConnector(input: {
    name: string;
    url: string;
    authKind: string;
    token?: string;
    headerName?: string;
    headerValue?: string;
    enableBotId?: string;
  }): Promise<{ connector: ApiConnector }> {
    this.record("createConnector", input);
    this.requireAuth();
    if (!input.url.startsWith("https://")) {
      throw new LiveApiError(400, "connector_invalid", "address must use HTTPS");
    }
    const now = Date.now();
    const connector: ApiConnector = {
      id: this.id("conn"),
      name: input.name,
      url: input.url,
      authKind: input.authKind as ApiConnector["authKind"],
      headerName: input.authKind === "header" ? (input.headerName ?? null) : null,
      hasSecret: input.authKind !== "none",
      status: "untested",
      lastError: null,
      toolsSyncedAt: null,
      createdAt: now,
      updatedAt: now,
      tools: [],
      bots: this.bots.map((bot) => ({
        botId: bot.id,
        enabled: input.enableBotId === bot.id,
        tools: {},
      })),
    };
    this.connectors.push(connector);
    return { connector: structuredClone(connector) };
  }

  async updateConnector(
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
  ): Promise<{ connector: ApiConnector }> {
    this.record("updateConnector", connectorId, patch);
    this.requireAuth();
    const connector = this.connectors.find((item) => item.id === connectorId);
    if (!connector) throw new LiveApiError(404, "connector_not_found", "connector not found");
    if (patch.url && !patch.url.startsWith("https://")) {
      throw new LiveApiError(400, "connector_invalid", "address must use HTTPS");
    }
    const changed =
      (patch.url !== undefined && patch.url !== connector.url) ||
      (patch.authKind !== undefined && patch.authKind !== connector.authKind) ||
      (patch.headerName !== undefined &&
        patch.headerName !== (connector.headerName ?? "")) ||
      Boolean(patch.token) ||
      Boolean(patch.headerValue);
    if (patch.name !== undefined) connector.name = patch.name;
    if (patch.url !== undefined) connector.url = patch.url;
    if (patch.authKind !== undefined) connector.authKind = patch.authKind as ApiConnector["authKind"];
    if (patch.headerName !== undefined) connector.headerName = patch.headerName || null;
    if (patch.token || patch.headerValue) connector.hasSecret = true;
    if (patch.enableBotId) {
      let setting = connector.bots.find((entry) => entry.botId === patch.enableBotId);
      if (!setting) {
        setting = { botId: patch.enableBotId, enabled: true, tools: {} };
        connector.bots.push(setting);
      } else {
        setting.enabled = true;
      }
    }
    if (connector.authKind === "none") {
      connector.headerName = null;
      connector.hasSecret = false;
    }
    if (changed) {
      connector.status = "untested";
      connector.lastError = null;
      connector.toolsSyncedAt = null;
      connector.tools = [];
      for (const bot of connector.bots) bot.tools = {};
    }
    connector.updatedAt = Date.now();
    return { connector: structuredClone(connector) };
  }

  async deleteConnector(connectorId: string): Promise<{ deleted: boolean }> {
    this.record("deleteConnector", connectorId);
    this.requireAuth();
    this.connectors = this.connectors.filter((item) => item.id !== connectorId);
    return { deleted: true };
  }

  async testConnector(connectorId: string): Promise<{ connector: ApiConnector }> {
    this.record("testConnector", connectorId);
    this.requireAuth();
    const connector = this.connectors.find((item) => item.id === connectorId);
    if (!connector) throw new LiveApiError(404, "connector_not_found", "connector not found");
    const host = new URL(connector.url).host;
    if (this.config.connectorOAuth === "unsupported") {
      connector.status = "error";
      connector.lastError =
        "This service is not supported yet. Use an access token if the service offers one.";
    } else if (this.config.connectorOAuth === "sign_in") {
      connector.authKind = "oauth";
      connector.status = "untested";
      connector.lastError = null;
      connector.hasSecret = false;
      connector.oauth = {
        host,
        signInHost: host,
        signInNeeded: true,
        reauthNeeded: false,
        needsMoreAccess: false,
      };
    } else if (this.config.connectorOAuth === "reauth") {
      connector.authKind = "oauth";
      connector.status = "error";
      connector.lastError = `Sign in again to ${host}.`;
      connector.hasSecret = false;
      connector.oauth = {
        host,
        signInHost: `auth.${host}`,
        signInNeeded: true,
        reauthNeeded: true,
        needsMoreAccess: false,
      };
    } else if (this.config.connectorTestError) {
      connector.status = "error";
      connector.lastError = this.config.connectorTestError;
    } else {
      connector.status = "ready";
      connector.lastError = null;
      connector.tools = structuredClone(this.connectorTools);
      connector.toolsSyncedAt = Date.now();
      for (const bot of connector.bots) {
        for (const tool of connector.tools) {
          if (!bot.tools[tool.name]) bot.tools[tool.name] = "ask";
        }
      }
    }
    connector.updatedAt = Date.now();
    return { connector: structuredClone(connector) };
  }

  async beginConnectorSignIn(
    connectorId: string,
  ): Promise<{ authorizationUrl: string }> {
    this.record("beginConnectorSignIn", connectorId);
    this.requireAuth();
    const connector = this.connectors.find((item) => item.id === connectorId);
    if (!connector) throw new LiveApiError(404, "connector_not_found", "connector not found");
    return { authorizationUrl: this.config.connectorSignInUrl };
  }

  async signOutConnector(connectorId: string): Promise<{ connector: ApiConnector }> {
    this.record("signOutConnector", connectorId);
    this.requireAuth();
    const connector = this.connectors.find((item) => item.id === connectorId);
    if (!connector) throw new LiveApiError(404, "connector_not_found", "connector not found");
    connector.hasSecret = false;
    connector.status = "untested";
    connector.lastError = null;
    connector.toolsSyncedAt = null;
    connector.tools = [];
    connector.oauth = connector.oauth
      ? { ...connector.oauth, signInNeeded: true, reauthNeeded: false, needsMoreAccess: false }
      : connector.oauth;
    connector.updatedAt = Date.now();
    return { connector: structuredClone(connector) };
  }

  async setConnectorBotEnabled(
    connectorId: string,
    botId: string,
    enabled: boolean,
  ): Promise<{ connector: ApiConnector }> {
    this.record("setConnectorBotEnabled", connectorId, botId, enabled);
    this.requireAuth();
    const connector = this.connectors.find((item) => item.id === connectorId);
    if (!connector) throw new LiveApiError(404, "connector_not_found", "connector not found");
    let setting = connector.bots.find((entry) => entry.botId === botId);
    if (!setting) {
      setting = { botId, enabled: false, tools: {} };
      connector.bots.push(setting);
    }
    setting.enabled = enabled;
    for (const tool of connector.tools) {
      if (!setting.tools[tool.name]) setting.tools[tool.name] = "ask";
    }
    connector.updatedAt = Date.now();
    return { connector: structuredClone(connector) };
  }

  async setConnectorToolPolicy(
    connectorId: string,
    botId: string,
    toolName: string,
    policy: string,
  ): Promise<{ connector: ApiConnector }> {
    this.record("setConnectorToolPolicy", connectorId, botId, toolName, policy);
    this.requireAuth();
    const connector = this.connectors.find((item) => item.id === connectorId);
    if (!connector) throw new LiveApiError(404, "connector_not_found", "connector not found");
    const setting = connector.bots.find((entry) => entry.botId === botId);
    if (!setting) throw new LiveApiError(404, "bot_not_found", "bot not found");
    setting.tools[toolName] = policy as "off" | "ask" | "allow";
    connector.updatedAt = Date.now();
    return { connector: structuredClone(connector) };
  }

  secretRequests: ApiSecretRequest[] = [];
  secrets: ApiSecretEntry[] = [];
  secretTestedOk: boolean | null = true;

  async getSecrets(): Promise<ApiSecretList> {
    this.record("getSecrets");
    this.requireAuth();
    return structuredClone({
      secrets: this.secrets,
      requests: this.secretRequests.filter((request) => request.status === "pending"),
    });
  }

  /** The same rules as the Hub. Records what was asked, never the value itself. */
  async fulfilSecretRequest(requestId: string, input: ApiSecretFulfilRequest) {
    this.record("fulfilSecretRequest", requestId, {
      hasSecret: Boolean(input.values.secret),
      modelId: input.values.modelId,
      confirmDomain: input.confirmDomain,
      confirmOverwrite: input.confirmOverwrite,
    });
    this.requireAuth();
    const request = this.secretRequests.find((item) => item.id === requestId);
    if (!request) throw new LiveApiError(404, "secret_request_not_found", "This request no longer exists.");
    const provider = mismatchedKeyProvider(input.values.secret ?? "", request.target.hostname);
    const warnings: ApiSecretWarning[] = [
      ...(request.target.verified ? [] : [{ kind: "unverified" as const }]),
      ...(provider ? [{ kind: "key_shape" as const, provider }] : []),
    ];
    if (warnings.length > 0 && input.confirmDomain !== request.target.hostname) {
      return {
        error: { code: "secret_confirm_domain" as const, message: "Confirm the address." },
        hostname: request.target.hostname,
        warnings,
      };
    }
    return { request: this.resolveSecret(request, "saved") };
  }

  async cancelSecretRequest(requestId: string) {
    this.record("cancelSecretRequest", requestId);
    this.requireAuth();
    const request = this.secretRequests.find((item) => item.id === requestId);
    if (!request) throw new LiveApiError(404, "secret_request_not_found", "This request no longer exists.");
    return { request: this.resolveSecret(request, "cancelled") };
  }

  requestSecret(request: ApiSecretRequest): void {
    this.secretRequests.push(request);
    this.emit(request.botId, {
      type: "secret.requested",
      sessionId: request.sessionId,
      runId: request.runId,
      request: structuredClone(request),
    });
  }

  resolveSecret(request: ApiSecretRequest, status: "saved" | "cancelled"): ApiSecretRequest {
    request.status = status;
    request.resolvedAt = Date.now();
    request.testedOk = status === "saved" ? this.secretTestedOk : null;
    this.emit(request.botId, {
      type: "secret.resolved",
      sessionId: request.sessionId,
      runId: request.runId,
      resolution: {
        requestId: request.id,
        targetLabel: request.target.label,
        targetOrigin: request.target.origin,
        status,
        testedOk: request.testedOk,
      },
    });
    return structuredClone(request);
  }

  async replaceSecret(
    kind: SecretConsumerKind,
    id: string,
    input: { value: string; confirmDomain?: string },
  ) {
    this.record("replaceSecret", kind, id, { hasSecret: Boolean(input.value), confirmDomain: input.confirmDomain });
    this.requireAuth();
    const entry = this.secrets.find((item) => item.kind === kind && item.id === id);
    if (!entry) throw new LiveApiError(404, "secret_not_found", "This secret no longer exists.");
    const hostname = new URL(entry.origin).hostname;
    const provider = mismatchedKeyProvider(input.value, hostname);
    if (provider && input.confirmDomain !== hostname) {
      return {
        error: { code: "secret_confirm_domain" as const, message: "Confirm the address." },
        hostname,
        warnings: [{ kind: "key_shape" as const, provider }],
      };
    }
    entry.updatedAt = Date.now();
    return { testedOk: this.secretTestedOk };
  }

  async deleteSecret(kind: SecretConsumerKind, id: string): Promise<{ deleted: boolean }> {
    this.record("deleteSecret", kind, id);
    this.requireAuth();
    this.secrets = this.secrets.filter((item) => item.kind !== kind || item.id !== id);
    return { deleted: true };
  }

  async listApprovals(
    botId: string,
    status?: ApiApproval["status"],
  ): Promise<{ approvals: ApiApproval[] }> {
    this.record("listApprovals", botId, status);
    this.requireAuth();
    if (this.config.failListApprovals) {
      throw new LiveApiError(503, "approvals_unavailable", "approval list unavailable");
    }
    return {
      approvals: [...this.approvals.values()]
        .filter(
          (approval) =>
            approval.botId === botId && (!status || approval.status === status),
        )
        .sort((a, b) => a.createdAt - b.createdAt),
    };
  }

  async decideApproval(
    botId: string,
    approvalId: string,
    decision: ApiApprovalDecision,
    proof?: ApiApprovalProof,
    argumentsDigest?: string,
  ): Promise<{ approval: ApiApproval }> {
    if (argumentsDigest !== undefined) {
      this.record("decideApproval", botId, approvalId, decision, proof, argumentsDigest);
    } else {
      this.record("decideApproval", botId, approvalId, decision, proof);
    }
    this.requireAuth();
    const approval = this.approvals.get(approvalId);
    if (!approval || approval.botId !== botId) {
      throw new LiveApiError(404, "approval_not_found", "approval not found");
    }
    if (approval.status !== "pending") {
      if (approval.decision === decision) return { approval: { ...approval } };
      throw new LiveApiError(409, "approval_already_resolved", "approval already resolved");
    }
    if (decision !== "deny") this.requireProof(proof);
    approval.status = decision === "deny" ? "denied" : "approved";
    approval.decision = decision;
    approval.resolvedAt = Date.now();
    this.emit(botId, {
      type: "approval.resolved",
      sessionId: approval.sessionId,
      runId: approval.runId,
      approval: { ...approval },
    });
    return { approval: { ...approval } };
  }

  async getRoutines(botId?: string): Promise<{ routines: ApiRoutine[] }> {
    this.record("getRoutines", botId);
    this.requireAuth();
    return {
      routines: botId
        ? this.routines.filter((routine) => routine.botId === botId)
        : this.routines.slice(),
    };
  }

  private scheduleText(schedule: ApiRoutine["schedule"], timeZone: string): string {
    if (!schedule) return "custom schedule";
    if (schedule.kind === "daily") return `every day at ${schedule.time} (${timeZone})`;
    if (schedule.kind === "weekdays") {
      return `every weekdays at ${schedule.time} (${timeZone})`;
    }
    if (schedule.kind === "monthly") {
      return `on day ${schedule.day} of each month at ${schedule.time} (${timeZone})`;
    }
    if (schedule.kind === "once") {
      return `once at ${new Date(schedule.at).toISOString()} (${timeZone})`;
    }
    return `every ${schedule.minutes} minutes`;
  }

  async createRoutine(
    botId: string,
    input: ApiCreateRoutineRequest,
  ): Promise<{ routine: ApiRoutine }> {
    this.record("createRoutine", botId, input);
    this.requireAuth();
    const now = Date.now();
    const timeZone = input.timeZone ?? "UTC";
    const schedule =
      input.schedule.kind === "once" && typeof input.schedule.at === "string"
        ? { kind: "once" as const, at: Date.parse(input.schedule.at) || now + 3_600_000 }
        : input.schedule;
    const nextRunAt =
      schedule.kind === "once"
        ? schedule.at > now
          ? schedule.at
          : null
        : now + 3_600_000;
    const routine: ApiRoutine = {
      id: this.id("rt"),
      botId,
      name: input.name,
      schedule,
      scheduleText: this.scheduleText(schedule, timeZone),
      timeZone,
      prompt: input.prompt,
      enabled: true,
      nextRunAt,
      lastRunAt: null,
      lastOutcome: null,
      lastReason: null,
      sessionId: null,
      createdAt: now,
    };
    this.routines.push(routine);
    this.emit(botId, {
      type: "routine.changed",
      action: "created",
      routineId: routine.id,
      routine,
    });
    return { routine: { ...routine } };
  }

  async updateRoutine(
    id: string,
    patch: ApiUpdateRoutineRequest,
  ): Promise<{ routine: ApiRoutine }> {
    this.record("updateRoutine", id, patch);
    this.requireAuth();
    const routine = this.routines.find((item) => item.id === id);
    if (!routine) throw new LiveApiError(404, "routine_not_found", "routine not found");
    if (patch.name !== undefined) routine.name = patch.name;
    if (patch.prompt !== undefined) routine.prompt = patch.prompt;
    if (patch.timeZone !== undefined) routine.timeZone = patch.timeZone;
    if (patch.schedule !== undefined) {
      const schedule =
        patch.schedule.kind === "once" && typeof patch.schedule.at === "string"
          ? { kind: "once" as const, at: Date.parse(patch.schedule.at) || Date.now() + 3_600_000 }
          : patch.schedule;
      routine.schedule = schedule;
      routine.scheduleText = this.scheduleText(schedule, routine.timeZone);
      if (routine.enabled) {
        routine.nextRunAt =
          schedule.kind === "once"
            ? schedule.at > Date.now()
              ? schedule.at
              : null
            : Date.now() + 3_600_000;
      }
    }
    if (patch.enabled !== undefined) {
      routine.enabled = patch.enabled;
      if (!patch.enabled) routine.nextRunAt = null;
      else if (routine.schedule?.kind === "once") {
        routine.nextRunAt =
          routine.schedule.at > Date.now() ? routine.schedule.at : null;
      } else routine.nextRunAt = Date.now() + 3_600_000;
    }
    routine.scheduleText = this.scheduleText(routine.schedule, routine.timeZone);
    this.emit(routine.botId, {
      type: "routine.changed",
      action: patch.enabled === false ? "paused" : patch.enabled === true ? "resumed" : "updated",
      routineId: routine.id,
      routine: { ...routine },
    });
    return { routine: { ...routine } };
  }

  async deleteRoutine(id: string): Promise<{ deleted: boolean; routine?: ApiRoutine }> {
    this.record("deleteRoutine", id);
    this.requireAuth();
    const routine = this.routines.find((item) => item.id === id);
    if (!routine) throw new LiveApiError(404, "routine_not_found", "routine not found");
    this.routines = this.routines.filter((item) => item.id !== id);
    this.emit(routine.botId, {
      type: "routine.changed",
      action: "deleted",
      routineId: id,
      routine: null,
    });
    return { deleted: true, routine: { ...routine } };
  }

  async pauseRoutine(id: string): Promise<{ routine: ApiRoutine }> {
    this.record("pauseRoutine", id);
    this.requireAuth();
    return this.updateRoutine(id, { enabled: false });
  }

  async resumeRoutine(id: string): Promise<{ routine: ApiRoutine }> {
    this.record("resumeRoutine", id);
    this.requireAuth();
    return this.updateRoutine(id, { enabled: true });
  }

  private async setTaskCancelled(id: string, cancelled: boolean): Promise<{ routine: ApiRoutine }> {
    this.requireAuth();
    const routine = this.routines.find((item) => item.id === id);
    if (!routine) throw new LiveApiError(404, "routine_not_found", "routine not found");
    const at = routine.schedule?.kind === "once" ? routine.schedule.at : null;
    if (cancelled && routine.nextRunAt === null && routine.missedAt == null) {
      throw new LiveApiError(409, "task_conflict", "this task has already started");
    }
    routine.cancelledAt = cancelled ? Date.now() : null;
    routine.enabled = !cancelled;
    routine.nextRunAt = cancelled ? null : at;
    this.emit(routine.botId, {
      type: "routine.changed",
      action: "updated",
      routineId: id,
      routine: { ...routine },
    });
    return { routine: { ...routine } };
  }

  async cancelTask(id: string): Promise<{ routine: ApiRoutine }> {
    this.record("cancelTask", id);
    return this.setTaskCancelled(id, true);
  }

  async restoreTask(id: string): Promise<{ routine: ApiRoutine }> {
    this.record("restoreTask", id);
    return this.setTaskCancelled(id, false);
  }

  private deckPage<T>(rows: T[], query: LivePageQuery = {}): { rows: T[]; nextCursor: string | null } {
    const start = Number(query.cursor ?? 0);
    const end = start + (query.limit ?? 20);
    return { rows: structuredClone(rows.slice(start, end)), nextCursor: end < rows.length ? String(end) : null };
  }

  /** Lets a test change things while a read is on its way back. */
  holdDeckReads: Promise<void> | null = null;

  async getWork(botId: string, query?: LivePageQuery): Promise<ApiWorkPage> {
    this.record("getWork", botId, query);
    this.requireAuth();
    const rows = this.work.filter((item) => item.botId === botId);
    const { rows: finished, nextCursor } = this.deckPage(
      rows.filter((item) => item.finishedAt !== null),
      query,
    );
    const page: ApiWorkPage = {
      seq: this.events.get(botId)?.at(-1)?.seq ?? 0,
      at: Date.now(),
      active: query?.cursor ? [] : structuredClone(rows.filter((item) => item.finishedAt === null)),
      finished,
      nextCursor,
    };
    await this.holdDeckReads;
    return page;
  }

  async getInbox(botId: string, query?: LivePageQuery): Promise<ApiInboxPage> {
    this.record("getInbox", botId, query);
    this.requireAuth();
    const all = this.inbox.filter((item) => item.botId === botId);
    const { rows: items, nextCursor } = this.deckPage(all, query);
    await this.holdDeckReads;
    return { items, nextCursor, pending: all.length };
  }

  async getLearned(botId: string, query?: LivePageQuery): Promise<ApiLearnedPage> {
    this.record("getLearned", botId, query);
    this.requireAuth();
    const { rows: items, nextCursor } = this.deckPage(
      this.learned.filter((item) => item.botId === botId),
      query,
    );
    await this.holdDeckReads;
    return { items, nextCursor };
  }

  async resolveInboxItem(
    botId: string,
    itemId: string,
    decision: ApiUnknownDecision,
  ): Promise<ApiResolveUnknownResult> {
    this.record("resolveInboxItem", botId, itemId, decision);
    this.requireAuth();
    if (this.config.unreachableAnswers > 0) {
      this.config.unreachableAnswers -= 1;
      throw new LiveApiError(503, "bot_unreachable", "Saved, but the bot did not hear it yet. Try again.");
    }
    const item = this.inbox.find((candidate) => candidate.id === itemId);
    if (item?.type !== "unknown") {
      throw new LiveApiError(409, "unknown_result_already_resolved", "That was already answered.");
    }
    this.inbox = this.inbox.filter((candidate) => candidate.id !== itemId);
    return {
      item: { ...item, status: decision, resolvedAt: Date.now() },
      pending: this.inbox.filter((candidate) => candidate.botId === botId).length,
      ...(this.config.callsAreGone ? { repeatInChat: true as const } : {}),
    };
  }

  async getInboxCallDetails(botId: string, itemId: string): Promise<ApiInboxCallDetails> {
    this.record("getInboxCallDetails", botId, itemId);
    this.requireAuth();
    return { arguments: this.config.callsAreGone ? null : { to: "anna@example.com" } };
  }

  async undoSoulChange(
    botId: string,
    changeId: string,
  ): Promise<{ change: ApiLearnedSoul; soul: string; soulVersion: number }> {
    this.record("undoSoulChange", botId, changeId);
    this.requireAuth();
    const change = this.learned.find((item) => item.id === changeId);
    if (change?.type !== "soul") throw new LiveApiError(404, "soul_change_not_found", "gone");
    this.learned = this.learned.filter((item) => item !== change);
    const bot = this.bots.find((candidate) => candidate.id === botId)!;
    bot.soul = change.previousSoul;
    bot.soulVersion = (bot.soulVersion ?? 1) + 1;
    return {
      change: { ...change, undoneAt: Date.now(), canUndo: false },
      soul: bot.soul,
      soulVersion: bot.soulVersion,
    };
  }

  async runRoutine(id: string): Promise<ApiRunRoutineResult> {
    this.record("runRoutine", id);
    this.requireAuth();
    if (this.config.failRunRoutine) {
      throw new LiveApiError(503, "run_failed", this.config.failRunRoutine);
    }
    const routine = this.routines.find((item) => item.id === id);
    if (!routine) throw new LiveApiError(404, "routine_not_found", "routine not found");
    if (this.activeRunsForBot(routine.botId).length > 0) {
      return { started: false, routine: { ...routine }, reason: "bot_busy" };
    }
    if (!routine.sessionId) {
      const created = await this.createSession(routine.botId, routine.name);
      routine.sessionId = created.session.id;
    }
    routine.lastRunAt = Date.now();
    routine.lastOutcome = null;
    this.emit(routine.botId, {
      type: "routine.fired",
      routineId: routine.id,
      sessionId: routine.sessionId,
      scheduledFor: Date.now(),
      status: "started",
      runId: this.id("run"),
    });
    return { started: true, routine: { ...routine }, sessionId: routine.sessionId };
  }

  private emptyUsageTotals(): ApiUsageTotals {
    return {
      inputTokens: 0,
      outputTokens: 0,
      cachedTokens: 0,
      totalTokens: 0,
      recordCount: 0,
      routineInputTokens: 0,
      routineOutputTokens: 0,
      routineCachedTokens: 0,
      routineTotalTokens: 0,
      routineRecordCount: 0,
      costUsd: 0,
      hasCost: false,
      reportedCostUsd: 0,
      pricedCostUsd: 0,
      missingCostCount: 0,
    };
  }

  private defaultUsage(timeZone = "UTC"): ApiUsageSummary {
    const now = Date.now();
    const totals = this.emptyUsageTotals();
    return {
      timeZone,
      todayDate: new Date().toISOString().slice(0, 10),
      settings: { timeZone, dailyLimit: null, hardStop: false, prices: {} },
      today: { from: now - 86_400_000, to: now + 86_400_000, ...totals },
      last7: { from: now - 7 * 86_400_000, to: now + 86_400_000, ...totals },
      last30: { from: now - 30 * 86_400_000, to: now + 86_400_000, ...totals },
      bots: this.bots.map((bot) => ({
        botId: bot.id,
        botName: bot.name,
        today: { ...totals },
        last7: { ...totals },
        last30: { ...totals },
      })),
      days: [],
      notices: [],
    };
  }

  async getUsage(timeZone?: string): Promise<{ usage: ApiUsageSummary }> {
    this.record("getUsage", timeZone);
    this.requireAuth();
    if (!this.usage) this.usage = this.defaultUsage(timeZone);
    const usage = structuredClone(this.usage);
    usage.notices = usage.notices.filter((notice) => notice.acknowledgedAt === null);
    return { usage };
  }

  async saveUsageSettings(
    patch: ApiUsageSettingsPatch,
  ): Promise<{ usage: ApiUsageSummary; settings: ApiUsageSettings }> {
    this.record("saveUsageSettings", patch);
    this.requireAuth();
    if (!this.usage) this.usage = this.defaultUsage();
    const next: ApiUsageSettings = {
      timeZone: patch.timeZone ?? this.usage.settings.timeZone,
      dailyLimit:
        patch.dailyLimit !== undefined ? patch.dailyLimit : this.usage.settings.dailyLimit,
      hardStop:
        patch.hardStop !== undefined ? patch.hardStop : this.usage.settings.hardStop === true,
      prices: patch.prices !== undefined ? patch.prices : this.usage.settings.prices,
    };
    this.usage = { ...this.usage, settings: next, timeZone: next.timeZone };
    return { usage: structuredClone(this.usage), settings: next };
  }

  async acknowledgeUsageNotices(ids: string[]): Promise<{ ok: boolean; acknowledged: number }> {
    this.record("acknowledgeUsageNotices", ids);
    this.requireAuth();
    let acknowledged = 0;
    if (this.usage) {
      this.usage.notices = this.usage.notices.map((notice) => {
        if (!ids.includes(notice.id)) return notice;
        acknowledged += 1;
        return { ...notice, acknowledgedAt: Date.now() };
      });
    }
    return { ok: true, acknowledged };
  }

  async getPushConfig(endpoint?: string | null): Promise<ApiPushConfig> {
    this.record("getPushConfig", endpoint ?? null);
    this.requireAuth();
    return {
      available: true,
      publicKey: "BPublicVapidKeyForTests",
      deviceSubscriptions: this.pushSubscriptions.length,
      deviceSubscribed: endpoint
        ? this.pushSubscriptions.some((entry) => entry.endpoint === endpoint)
        : false,
      subscriptions: this.pushSubscriptions.length,
      runNotifications: this.runNotifications,
    };
  }

  async savePushSubscription(
    subscription: ApiPushSubscription,
  ): Promise<ApiPushConfig & { subscribed: boolean }> {
    this.record("savePushSubscription", subscription);
    this.requireAuth();
    this.pushSubscriptions = [
      ...this.pushSubscriptions.filter((entry) => entry.endpoint !== subscription.endpoint),
      subscription,
    ];
    return {
      ...(await this.getPushConfig(subscription.endpoint)),
      subscribed: true,
    };
  }

  async deletePushSubscription(
    endpoint: string | null,
  ): Promise<ApiPushConfig & { subscribed: boolean }> {
    this.record("deletePushSubscription", endpoint);
    this.requireAuth();
    this.pushSubscriptions = endpoint
      ? this.pushSubscriptions.filter((entry) => entry.endpoint !== endpoint)
      : [];
    return {
      ...(await this.getPushConfig(endpoint)),
      subscribed: endpoint
        ? this.pushSubscriptions.some((entry) => entry.endpoint === endpoint)
        : false,
    };
  }

  async sendTestPush(): Promise<ApiPushTestResult> {
    this.record("sendTestPush");
    this.requireAuth();
    return this.pushTestResult;
  }

  async setRunNotifications(enabled: boolean, endpoint?: string | null): Promise<ApiPushConfig> {
    this.record("setRunNotifications", enabled, endpoint ?? null);
    this.requireAuth();
    this.runNotifications = enabled;
    return this.getPushConfig(endpoint ?? null);
  }

  async setSessionPresence(
    botId: string,
    sessionId: string,
    viewing: boolean,
  ): Promise<{ ok: boolean; viewing: boolean }> {
    this.record("setSessionPresence", botId, sessionId, viewing);
    this.requireAuth();
    this.presence.push({ botId, sessionId, viewing });
    return { ok: true, viewing };
  }

  connectStream(
    getCursors: () => Readonly<Record<string, number>>,
    handlers: LiveStreamHandlers,
  ): () => void {
    this.record("connectStream");
    this.streamConnections += 1;
    const listener = { getCursors, handlers, connected: true };
    this.listeners.add(listener);
    handlers.onAppEvent(this.appStateEvent());
    const cursors = getCursors();
    for (const [botId, list] of this.events) {
      for (const event of list) {
        if (event.seq > (cursors[botId] ?? 0)) handlers.onEvent(botId, event);
      }
    }
    handlers.onStatus("open");
    return () => {
      listener.connected = false;
      this.listeners.delete(listener);
    };
  }

  simulateDisconnect(_botId?: string): void {
    for (const listener of this.listeners) {
      listener.connected = false;
      listener.handlers.onStatus("closed");
    }
  }

  /** Replays app state and the events the client missed, as the real socket does. */
  simulateReconnect(_botId?: string): void {
    for (const listener of this.listeners) {
      listener.connected = true;
      listener.handlers.onAppEvent(this.appStateEvent());
      listener.handlers.onStatus("connecting");
      const cursors = listener.getCursors();
      for (const [botId, list] of this.events) {
        for (const event of list) {
          if (event.seq > (cursors[botId] ?? 0)) listener.handlers.onEvent(botId, event);
        }
      }
      listener.handlers.onStatus("open");
    }
  }
}
