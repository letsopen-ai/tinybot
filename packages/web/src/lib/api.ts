import type {
  ApiApproval,
  ApiApprovalDecision,
  ApiBlocked,
  ApiCodexModel,
  ApiCodexModelCatalog,
  ApiConnection,
  ApiConnectionKind,
  ApiConnectionStatus,
  ApiConnector,
  ApiImage,
  ApiMessageOutcome,
  ApiPushConfig,
  ApiRoutine,
  ApiRunStatus,
  ConnectorAuthKind,
  ConnectorToolPolicy,
  ApiUsageNotice,
  ApiUsageSummary,
} from "@tinybots/protocol";
import type { BotThemeToken } from "./theme";

export type ThemeId = BotThemeToken["id"];
export type BotGlyph = "sun" | "cube";
export type MachineOs = "macOS" | "Windows" | "Linux";
export type CloudConnectionId = "gateway" | "chatgpt" | "custom" | "opencode" | "openrouter";
export type GatewayState = "off" | "keys" | "credits";
export type ChatGptState = "off" | "connected" | "expired";
export type CustomState = "off" | "settings" | "stored" | "unreachable" | "rejected";
export type ModelState = GatewayState | ChatGptState | CustomState;
export type TaskMode = "flight" | "folder" | "cli" | "screen";

export interface LocalTools {
  screen: boolean;
  folders: boolean;
  commands: boolean;
  agentCli: boolean;
}

export interface MachineNote {
  id: string;
  machineId: string;
  authorBotId: string;
  text: string;
  example?: boolean;
  createdAt: number;
}

/**
 * A paired desktop computer registered with the Hub DO.
 * `botAccess === null` grants every current and future bot access.
 * An explicit list (including `[]`) restricts access to exactly those bot IDs.
 */
export interface Machine {
  id: string;
  name: string;
  os: MachineOs;
  online: boolean;
  lastSeenHoursAgo?: number;
  lastSeen?: number | null;
  tools: LocalTools;
  botAccess: string[] | null;
  notes: MachineNote[];
  state?: "pending" | "active" | "revoked";
}

export interface Bot {
  id: string;
  name: string;
  role: string;
  personality: string;
  soul: string;
  glyph: BotGlyph;
  theme: ThemeId;
  model: CloudConnectionId;
  autoMemory: boolean;
  maxTurns?: number | null;
  runTokenLimit?: number | null;
  runMoneyLimitUsd?: number | null;
  routineCaps?: boolean;
  delegateToCodex: boolean;
  pin: string | null;
  lastUsed: Record<string, number>;
  expanded: boolean;
  run: TaskRun | null;
  modelSet?: boolean;
}

export interface MemoryItem {
  id: string;
  ownerBotId: string | null;
  text: string;
  source: string;
  deleted: boolean;
  createdAt: number;
  kind?: "preference" | "fact" | "convention";
  scope?: "bot" | "global";
  sourceSessionId?: string | null;
  updatedAt?: number;
}

export interface MemoryReceipt {
  id: string;
  memoryId: string;
  afterMessageId: string;
  createdAt: number;
  action?: "saved" | "replaced" | "forgotten" | "restored";
  memoryText?: string;
}

export interface TaskReceipt {
  id: string;
  kind: "completed" | "stopped" | "info";
  text: string;
  afterMessageId?: string;
  createdAt: number;
}

/**
 * A chat message. `text` is plain prose and `rich` is an untrusted,
 * presentational-only json-render payload validated by ReplyContent.
 * Receipts and notices intentionally live outside Message so model payloads can
 * never fabricate trusted app controls.
 */
export interface Message {
  id: string;
  role: "user" | "assistant";
  text: string;
  rich?: unknown;
  images?: ApiImage[];
  ticket?: boolean;
  createdAt: number;
  outcome?: ApiMessageOutcome;
  runId?: string;
}

export interface Session {
  id: string;
  botId: string;
  title: string;
  messages: Message[];
  draft: string;
  blocked: boolean;
  blockedResult?: ApiBlocked;
  sample?: boolean;
  lastOpenedAt: number;
  memoryReceipts: MemoryReceipt[];
  taskReceipts: TaskReceipt[];
  approvals?: ApiApproval[];
  liveImages?: Array<ApiImage & { runId: string }>;
  streamText?: string;
  streamRunId?: string;
  loaded?: boolean;
  sending?: boolean;
}

export interface TaskRun {
  id: string;
  botId: string;
  sessionId: string;
  machines: string[];
  mode: TaskMode;
  title: string;
  toolLabel: string;
  steps: [string, string, string];
  step: number;
  totalSteps: 3;
  paused: boolean;
  retrying?: boolean;
  startedAt: number;
  dueAt: number;
  remainingMs: number;
  live?: boolean;
  status?: ApiRunStatus;
  sourceSessionTitle?: string;
  currentTool?: string;
}

export interface UsageMark {
  botId: string;
  botName: string;
  botGlyph: BotGlyph;
  machineId: string;
  state: "working" | "paused";
}

export interface ModelConnection {
  id: CloudConnectionId;
  name: string;
  short: string;
  state: ModelState;
  model?: string;
  gatewayId?: string;
  gatewayModel?: string;
  baseUrl?: string;
  keyStored?: boolean;
  apiStatus?: ApiConnectionStatus;
  hasSecret?: boolean;
  apiKind?: ApiConnectionKind;
  config?: ApiConnection["config"];
  updatedAt?: number;
}

export type Screen =
  | { name: "bots" }
  | { name: "computers" }
  | { name: "botComputers"; botId: string }
  | { name: "machine"; machineId: string }
  | { name: "machineNotes"; machineId: string }
  | { name: "manageAccess"; machineId: string }
  | { name: "settings" }
  | { name: "soul" }
  | { name: "memory" }
  | { name: "model" }
  | { name: "theme" }
  | { name: "connectors" }
  | { name: "connector"; connectorId: string }
  | { name: "cloud"; connectionId: CloudConnectionId }
  | { name: "chatgptSignIn" }
  | { name: "customReplace" }
  | { name: "memorySource"; memoryId: string }
  | { name: "memoryEdit"; memoryId: string }
  | { name: "pair" }
  | { name: "approval" }
  | { name: "createBot" }
  | { name: "session" }
  | { name: "devices" }
  | { name: "notifications" }
  | { name: "limits" }
  | { name: "routines"; botId?: string }
  | { name: "routineEdit"; botId: string; routineId?: string }
  | { name: "usage" }
  | { name: "export" };

export interface PairingMachineSummary {
  id: string;
  name: string;
}

export interface PairingState {
  code: string;
  expiresAt: number;
  /** Opaque id linking this code to the machine created by redeeming it. */
  pairingId?: string;
  /** Machines already present when this code was created. */
  knownMachineIds?: string[];
  /** A new computer appeared after pairing but is not online yet. */
  pendingMachine?: PairingMachineSummary | null;
  /** A new computer finished the node handshake and connected. */
  connectedMachine?: PairingMachineSummary | null;
}

export interface DeviceInfo {
  id: string;
  label: string;
  createdAt: number;
  lastSeenAt: number | null;
  revokedAt: number | null;
  current?: boolean;
}

export interface PasskeyUseInfo {
  deviceId: string;
  label: string;
}

export interface PasskeyInfo {
  id: string;
  name: string;
  createdAt: number;
  lastUsedAt: number | null;
  deviceId: string;
  usedBy: PasskeyUseInfo[];
  unknownUse: boolean;
}

export interface DeviceInvite {
  code: string;
  url: string;
  expiresAt: number;
}

export interface AppState {
  bots: Bot[];
  sessions: Session[];
  machines: Machine[];
  memories: MemoryItem[];
  cloud: Record<CloudConnectionId, ModelConnection>;
  activeBotId: string;
  openSessionByBot: Record<string, string>;
  modalStack: Screen[];
  modalNotice: string;
  toast: string | null;
  pairing: PairingState | null;
  mode?: "mock" | "live";
  auth?: "loading" | "signin" | "ready" | "error";
  bootError?: string | null;
  online?: boolean;
  reconnecting?: boolean;
  memoriesAvailable?: boolean;
  machinesAvailable?: boolean;
  devices?: DeviceInfo[];
  push?: ApiPushConfig | null;
  focusApprovalId?: string | null;
  passkeys?: PasskeyInfo[];
  passkeyAvailable?: boolean | null;
  passkeyCheckFailed?: boolean;
  invite?: DeviceInvite | null;
  connectors?: ApiConnector[];
  routines?: ApiRoutine[];
  routinesAvailable?: boolean;
  usage?: ApiUsageSummary | null;
  usageAvailable?: boolean;
  usageNotices?: ApiUsageNotice[];
}

export type {
  ApiApproval,
  ApiApprovalDecision,
  ApiConnector,
  ApiPushConfig,
  ConnectorAuthKind,
  ConnectorToolPolicy,
};

/** Trusted Hub DO events. Controls, receipts and notices derive from these. */
export type HubEvent =
  | { type: "machine.status"; machineId: string; online: boolean }
  | { type: "machine.access"; machineId: string; botAccess: string[] | null }
  | { type: "machine.note.added"; machineId: string; note: MachineNote }
  | { type: "machine.paired"; machine: Machine }
  | { type: "cloud.updated"; connection: ModelConnection }
  | { type: "session.blocked"; botId: string; sessionId: string; issue: string }
  | { type: "session.unblocked"; botId: string; sessionId: string };

/** Trusted Bot DO events. Memory receipts and task receipts derive from these. */
export type BotEvent =
  | { type: "task.started"; run: TaskRun }
  | { type: "task.paused"; botId: string; runId: string }
  | { type: "task.resumed"; botId: string; runId: string }
  | { type: "task.step"; botId: string; runId: string; step: number }
  | { type: "task.completed"; botId: string; runId: string; text: string }
  | { type: "task.stopped"; botId: string; runId: string; text: string }
  | { type: "memory.saved"; memory: MemoryItem; sessionId: string; afterMessageId: string }
  | { type: "memory.undone"; memoryId: string }
  | { type: "memory.restored"; memoryId: string };

export type TinybotsEvent = HubEvent | BotEvent;

export interface AppSnapshot {
  bots: Bot[];
  sessions: Session[];
  machines: Machine[];
  memories: MemoryItem[];
  cloud: Record<CloudConnectionId, ModelConnection>;
  activeBotId: string;
  openSessionByBot: Record<string, string>;
}

/**
 * Typed API adapter boundary. The default MockTinybotsApi keeps the full Card
 * Studio PWA interactive with no backend; a live transport can later plug into
 * the Worker's `/api/*` and WebSocket endpoints behind the same interface.
 */
export interface TinybotsApi {
  readonly mode: "mock" | "live";
  loadSnapshot(): AppSnapshot;
  subscribe(listener: (event: TinybotsEvent) => void): () => void;
}

const hoursAgo = (now: number, hours: number): number => now - hours * 3_600_000;
const minutesAgo = (now: number, minutes: number): number => now - minutes * 60_000;

export const GROUPS = ["Screen", "Files", "Commands", "AI Agents"] as const;
export const GROUP_ICONS = ["screen", "folder", "commands", "cli"] as const;

export const CLOUD_CONNECTION_IDS: readonly CloudConnectionId[] = [
  "gateway",
  "chatgpt",
  "custom",
  "opencode",
  "openrouter",
];
export const CHATGPT_CONNECTION_LABEL = "ChatGPT (Codex)";
export const CHATGPT_DEFAULT_MODEL = "gpt-6.2-sol";

export const DEFAULT_CODEX_MODELS: readonly ApiCodexModel[] = [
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

export const DEFAULT_CODEX_CATALOG: ApiCodexModelCatalog = {
  models: [...DEFAULT_CODEX_MODELS],
  defaultModelId: CHATGPT_DEFAULT_MODEL,
  source: "bundled",
  status: "fallback",
};

export function connectionDisplayLabel(
  kind: ApiConnectionKind,
  label: string | undefined,
): string {
  if (kind === "chatgpt_legacy") {
    return !label || /legacy/i.test(label) ? CHATGPT_CONNECTION_LABEL : label;
  }
  if (kind === "ai_gateway") return label ?? "Cloudflare AI Gateway";
  if (kind === "opencode_go") return label ?? "OpenCode Go";
  if (kind === "openrouter") return label ?? "OpenRouter";
  return label ?? "Custom OpenAI-compatible API";
}

export function createDemoSnapshot(now: number = Date.now()): AppSnapshot {
  const sunnyId = "sunny";
  const pipId = "pip";

  const projectRich = {
    root: "project-card",
    elements: {
      "project-card": {
        type: "Card",
        props: { title: "Shared work folder" },
        children: ["project-text", "project-action"],
      },
      "project-text": {
        type: "Text",
        props: { text: "The latest drafts and design assets live in the shared Projects folder." },
        children: [],
      },
      "project-action": {
        type: "ActionButton",
        props: { label: "Open shared folder" },
        children: [],
        on: {
          press: {
            action: "REPLY_ACTION",
            params: { message: "Find the latest draft in my project folder." },
          },
        },
      },
    },
  };

  const mbp = "mbp";
  const win = "win";
  const office = "office";
  const travel = "travel";
  const home = "home";
  const archive = "archive";

  const machines: Machine[] = [
    {
      id: mbp,
      name: "MacBook Pro",
      os: "macOS",
      online: true,
      tools: { screen: true, folders: true, commands: false, agentCli: true },
      botAccess: null,
      notes: [
        {
          id: "note-mbp-1",
          machineId: mbp,
          authorBotId: sunnyId,
          example: true,
          text: "Safari is signed in to the airline account.",
          createdAt: hoursAgo(now, 4),
        },
        {
          id: "note-mbp-2",
          machineId: mbp,
          authorBotId: pipId,
          example: true,
          text: "The Projects folder holds the latest drafts and design assets.",
          createdAt: hoursAgo(now, 3),
        },
      ],
    },
    {
      id: win,
      name: "Studio PC",
      os: "Windows",
      online: false,
      lastSeenHoursAgo: 4,
      tools: { screen: false, folders: true, commands: false, agentCli: false },
      botAccess: null,
      notes: [],
    },
    {
      id: office,
      name: "Office PC",
      os: "Windows",
      online: true,
      tools: { screen: false, folders: true, commands: false, agentCli: false },
      botAccess: null,
      notes: [],
    },
    {
      id: travel,
      name: "Travel Mac",
      os: "macOS",
      online: true,
      tools: { screen: false, folders: true, commands: false, agentCli: false },
      botAccess: null,
      notes: [],
    },
    {
      id: home,
      name: "Home PC",
      os: "Windows",
      online: true,
      tools: { screen: false, folders: true, commands: false, agentCli: false },
      botAccess: null,
      notes: [],
    },
    {
      id: archive,
      name: "Archive Mac",
      os: "macOS",
      online: true,
      tools: { screen: false, folders: false, commands: false, agentCli: false },
      botAccess: null,
      notes: [],
    },
  ];

  const bots: Bot[] = [
    {
      id: sunnyId,
      name: "Sunny",
      role: "Travel helper",
      personality: "Warm, practical travel helper.",
      soul: "You are Sunny, a warm travel helper.\nBe concise and practical, confirm details before booking, and never invent a reservation.",
      glyph: "sun",
      theme: "apricot",
      model: "gateway",
      autoMemory: true,
      delegateToCodex: false,
      pin: null,
      lastUsed: {
        [mbp]: hoursAgo(now, 1),
        [win]: hoursAgo(now, 6),
        [travel]: hoursAgo(now, 12),
        [office]: hoursAgo(now, 24),
      },
      expanded: false,
      run: null,
    },
    {
      id: pipId,
      name: "Pip",
      role: "Project helper",
      personality: "Calm, organised project helper.",
      soul: "You are Pip, a calm project helper.\nKeep notes tidy, ask before changing shared files, and always say what you changed.",
      glyph: "cube",
      theme: "mint-deep",
      model: "chatgpt",
      autoMemory: true,
      delegateToCodex: false,
      pin: null,
      lastUsed: {
        [office]: hoursAgo(now, 2),
        [mbp]: hoursAgo(now, 3),
        [win]: hoursAgo(now, 8),
      },
      expanded: false,
      run: null,
    },
  ];

  const sessions: Session[] = [
    {
      id: "tokyo",
      botId: sunnyId,
      title: "Tokyo flight",
      lastOpenedAt: minutesAgo(now, 1),
      draft: "",
      blocked: false,
      sample: true,
      messages: [
        {
          id: "tokyo-u1",
          role: "user",
          text: "Can you find my flight to Tokyo tomorrow?",
          createdAt: minutesAgo(now, 1),
        },
        {
          id: "tokyo-a1",
          role: "assistant",
          text: "You’re flying nonstop to Haneda. Check-in is open.",
          ticket: true,
          createdAt: minutesAgo(now, 1),
        },
      ],
      memoryReceipts: [],
      taskReceipts: [],
    },
    {
      id: "kyoto",
      botId: sunnyId,
      title: "Hotel in Kyoto",
      lastOpenedAt: minutesAgo(now, 2),
      draft: "",
      blocked: false,
      messages: [
        {
          id: "kyoto-u1",
          role: "user",
          text: "How far is my hotel from Kyoto Station?",
          createdAt: minutesAgo(now, 2),
        },
        {
          id: "kyoto-a1",
          role: "assistant",
          text: "It’s a ten-minute walk from the central exit. The hotel can hold your bags until check-in at 3 PM.",
          createdAt: minutesAgo(now, 2),
        },
      ],
      memoryReceipts: [],
      taskReceipts: [],
    },
    {
      id: "passport",
      botId: sunnyId,
      title: "Passport renewal",
      lastOpenedAt: minutesAgo(now, 3),
      draft: "",
      blocked: false,
      messages: [
        {
          id: "passport-u1",
          role: "user",
          text: "Where did I save my passport renewal receipt?",
          createdAt: minutesAgo(now, 3),
        },
        {
          id: "passport-a1",
          role: "assistant",
          text: "It’s in the Travel folder on your MacBook Pro, under Receipts.",
          createdAt: minutesAgo(now, 3),
        },
      ],
      memoryReceipts: [],
      taskReceipts: [],
    },
    {
      id: "project-notes",
      botId: pipId,
      title: "Project notes",
      lastOpenedAt: minutesAgo(now, 1),
      draft: "",
      blocked: false,
      sample: true,
      messages: [
        {
          id: "project-u1",
          role: "user",
          text: "Where did I leave the project notes?",
          createdAt: minutesAgo(now, 1),
        },
        {
          id: "project-a1",
          role: "assistant",
          text: "You keep your project notes in the shared work folder. I can look for the latest draft.",
          rich: projectRich,
          createdAt: minutesAgo(now, 1),
        },
      ],
      memoryReceipts: [],
      taskReceipts: [],
    },
    {
      id: "weekly-report",
      botId: pipId,
      title: "Weekly report",
      lastOpenedAt: minutesAgo(now, 2),
      draft: "",
      blocked: false,
      messages: [
        {
          id: "weekly-u1",
          role: "user",
          text: "What still needs to go in my weekly report?",
          createdAt: minutesAgo(now, 2),
        },
        {
          id: "weekly-a1",
          role: "assistant",
          text: "You’ve covered the launch and the design review. Add next week’s milestones before you share it.",
          createdAt: minutesAgo(now, 2),
        },
      ],
      memoryReceipts: [],
      taskReceipts: [],
    },
  ];

  const memories: MemoryItem[] = [
    {
      id: "mem-sfo",
      ownerBotId: null,
      text: "Home airport is San Francisco (SFO).",
      source: "I usually fly out of SFO.",
      deleted: false,
      createdAt: hoursAgo(now, 30),
    },
    {
      id: "mem-nonstop",
      ownerBotId: sunnyId,
      text: "Prefer nonstop flights.",
      source: "Try to find nonstop flights whenever possible.",
      deleted: false,
      createdAt: hoursAgo(now, 20),
    },
    {
      id: "mem-markdown",
      ownerBotId: pipId,
      text: "Use Markdown for project notes.",
      source: "Please keep project notes in Markdown.",
      deleted: false,
      createdAt: hoursAgo(now, 10),
    },
  ];

  const cloud: Record<CloudConnectionId, ModelConnection> = {
    gateway: {
      id: "gateway",
      name: "Cloudflare AI Gateway",
      short: "AI Gateway",
      state: "keys",
      model: "google/sample",
      gatewayId: "sample-main",
      gatewayModel: "google/sample",
    },
    chatgpt: {
      id: "chatgpt",
      name: CHATGPT_CONNECTION_LABEL,
      short: "ChatGPT",
      state: "connected",
      model: CHATGPT_DEFAULT_MODEL,
      config: { modelId: CHATGPT_DEFAULT_MODEL },
    },
    custom: {
      id: "custom",
      name: "Custom OpenAI-compatible API",
      short: "Custom API",
      state: "stored",
      baseUrl: "https://llm.example.com/v1",
      model: "sample-model",
      keyStored: true,
    },
    opencode: {
      id: "opencode",
      name: "OpenCode Go",
      short: "OpenCode Go",
      state: "off",
      model: "deepseek-v4.1-flash",
      keyStored: false,
      hasSecret: false,
      apiKind: "opencode_go",
      apiStatus: "not_configured",
      config: { modelId: "deepseek-v4.1-flash" },
    },
    openrouter: {
      id: "openrouter",
      name: "OpenRouter",
      short: "OpenRouter",
      state: "off",
      model: "deepseek/deepseek-v4.1-flash-1214",
      keyStored: false,
      hasSecret: false,
      apiKind: "openrouter",
      apiStatus: "not_configured",
      config: { modelId: "deepseek/deepseek-v4.1-flash-1214" },
    },
  };

  return {
    bots,
    sessions,
    machines,
    memories,
    cloud,
    activeBotId: sunnyId,
    openSessionByBot: { [sunnyId]: "tokyo", [pipId]: "project-notes" },
  };
}

export class MockTinybotsApi implements TinybotsApi {
  readonly mode = "mock" as const;
  private readonly listeners = new Set<(event: TinybotsEvent) => void>();

  loadSnapshot(): AppSnapshot {
    return createDemoSnapshot();
  }

  subscribe(listener: (event: TinybotsEvent) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  emit(event: TinybotsEvent): void {
    for (const listener of this.listeners) listener(event);
  }
}

export function createApiAdapter(options: { endpoint?: string } = {}): TinybotsApi {
  // The standalone PWA uses the in-memory demo transport until a live Worker
  // endpoint is attached. Keep the same TinybotsApi contract for that switch.
  if (!options.endpoint) return new MockTinybotsApi();
  return new MockTinybotsApi();
}

export function canUseMachine(machine: Machine, botId: string): boolean {
  return machine.botAccess === null || machine.botAccess.includes(botId);
}

export function hasCliAccess(machine: Machine): boolean {
  return machine.tools.agentCli && machine.tools.folders;
}

export function sortedSessionsForBot(sessions: readonly Session[], botId: string): Session[] {
  return sessions
    .map((session, index) => ({ session, index }))
    .filter(({ session }) => session.botId === botId)
    .sort((a, b) => {
      const delta = b.session.lastOpenedAt - a.session.lastOpenedAt;
      return delta !== 0 ? delta : a.index - b.index;
    })
    .map(({ session }) => session);
}

export function computersForBot(
  machines: readonly Machine[],
  bots: readonly Bot[],
  botId: string,
): Machine[] {
  const bot = bots.find((candidate) => candidate.id === botId);
  const lastUsed = (machine: Machine): number => bot?.lastUsed[machine.id] ?? 0;
  return machines
    .filter((machine) => canUseMachine(machine, botId))
    .sort((a, b) => lastUsed(b) - lastUsed(a));
}

export function usageMarksForMachine(
  machines: readonly Machine[],
  bots: readonly Bot[],
  machineId: string,
): UsageMark[] {
  if (!machines.some((machine) => machine.id === machineId)) return [];
  const marks: UsageMark[] = [];
  for (const bot of bots) {
    if (bot.run?.machines.includes(machineId)) {
      marks.push({
        botId: bot.id,
        botName: bot.name,
        botGlyph: bot.glyph,
        machineId,
        state: bot.run.paused ? "paused" : "working",
      });
    }
  }
  return marks;
}

export function accessSummary(botAccess: string[] | null, bots: readonly Bot[]): string {
  if (botAccess === null) {
    return `All bots (default) · ${bots.map((bot) => bot.name).join(", ")}`;
  }
  if (botAccess.length === 0) return "No bots have access";
  return `Restricted to ${botAccess
    .map((id) => bots.find((bot) => bot.id === id)?.name ?? id)
    .join(", ")}`;
}

export function accessHint(botAccess: string[] | null): string {
  if (botAccess === null) {
    return "Every agent can use this computer by default. Uncheck an agent to remove its access.";
  }
  if (botAccess.length === 0) {
    return "No agent can use this computer until you allow one.";
  }
  return "Only selected agents can use this computer. You can allow new agents later.";
}

const STATUS_TEXT: Record<CloudConnectionId, Record<string, string>> = {
  gateway: {
    off: "Not configured",
    keys: "Stored provider keys",
    credits: "Cloudflare credits",
  },
  chatgpt: {
    off: "Not connected",
    connected: "Connected",
    expired: "Expired · Reconnect needed",
  },
  custom: {
    off: "Not configured",
    settings: "Key missing",
    stored: "Key stored",
    unreachable: "Endpoint unreachable",
    rejected: "Key rejected",
  },
  opencode: {
    off: "Not configured",
    settings: "API key missing",
    stored: "Connected · key hidden",
    unreachable: "Unreachable",
    rejected: "Key rejected",
  },
  openrouter: {
    off: "Not configured",
    settings: "API key missing",
    stored: "Connected · key hidden",
    unreachable: "Unreachable",
    rejected: "Key rejected",
  },
};

const API_STATUS_TEXT: Record<string, string> = {
  not_configured: "Not configured",
  ready: "Ready",
  connected: "Connected",
  expired: "Expired · Reconnect needed",
  disconnected: "Not connected",
  key_missing: "Key missing",
  key_stored: "Key stored",
  unreachable: "Endpoint unreachable",
  key_rejected: "Key rejected",
};

export function statusOf(connection: ModelConnection): string {
  if (connection.apiStatus) {
    return API_STATUS_TEXT[connection.apiStatus] ?? connection.apiStatus;
  }
  return STATUS_TEXT[connection.id][connection.state] ?? connection.state;
}

export function cloudIssue(connection: ModelConnection): string {
  switch (connection.id) {
    case "gateway":
      return connection.state === "off" ? "Configure Cloudflare AI Gateway" : "";
    case "chatgpt":
      if (connection.state === "off") return "Connect ChatGPT";
      if (connection.state === "expired") return "Your ChatGPT connection expired. Reconnect ChatGPT";
      return "";
    case "custom":
      if (connection.state === "off") return "Configure the custom API";
      if (connection.state === "settings") return "Save a key for the custom API";
      if (connection.state === "unreachable") return "The custom endpoint is unreachable. Check the endpoint";
      if (connection.state === "rejected") return "The custom endpoint rejected the key. Replace it";
      return "";
    case "opencode":
      if (connection.state === "off") return "Configure OpenCode Go";
      if (connection.state === "settings") return "Save an API key for OpenCode Go";
      if (connection.state === "unreachable") return "OpenCode Go is unreachable";
      if (connection.state === "rejected") return "OpenCode Go rejected the key. Replace it";
      return "";
    case "openrouter":
      if (connection.state === "off") return "Configure OpenRouter";
      if (connection.state === "settings") return "Save an API key for OpenRouter";
      if (connection.state === "unreachable") return "OpenRouter is unreachable";
      if (connection.state === "rejected") return "OpenRouter rejected the key. Replace it";
      return "";
    default:
      return "";
  }
}

export function connectionIssue(cloud: Record<CloudConnectionId, ModelConnection>, id: CloudConnectionId): string {
  return cloudIssue(cloud[id]);
}

export function noneConnected(cloud: Record<CloudConnectionId, ModelConnection>): boolean {
  return CLOUD_CONNECTION_IDS.every((id) => {
    const state = cloud[id].state;
    return state === "off" || state === "settings";
  });
}

export function modelLabelForBot(
  bot: Bot,
  cloud: Record<CloudConnectionId, ModelConnection>,
): string {
  if (noneConnected(cloud)) return "None connected";
  const connection = cloud[bot.model];
  const issue = cloudIssue(connection);
  if (issue) return statusOf(connection);
  return `${connection.short} · ${connection.model ?? "default model"}`;
}

export function machineToolSummary(machine: Machine): string {
  const enabled: string[] = [];
  if (machine.tools.screen) enabled.push("Screen");
  if (machine.tools.folders) enabled.push("Files");
  if (machine.tools.commands) enabled.push("Commands");
  if (machine.tools.agentCli) enabled.push("AI Agents");
  return enabled.length ? enabled.join(" · ") : "No tools enabled";
}

export function updateCloudConnection(
  cloud: Record<CloudConnectionId, ModelConnection>,
  id: CloudConnectionId,
  patch: Partial<ModelConnection>,
): Record<CloudConnectionId, ModelConnection> {
  return {
    ...cloud,
    [id]: { ...cloud[id], ...patch },
  };
}
