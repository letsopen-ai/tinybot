import {
  WebAuthnError,
  browserSupportsWebAuthn,
  startAuthentication,
  startRegistration,
  type PublicKeyCredentialCreationOptionsJSON,
  type PublicKeyCredentialRequestOptionsJSON,
} from "@simplewebauthn/browser";
import type {
  AppActions,
  AppStore,
  DeviceRemovalResult,
  LogoutResult,
  PasskeyAddResult,
  PasskeyRemovalResult,
  SecretSaveResult,
} from "./store";
import {
  markForgotten,
  pauseClock,
  putLearnedMemory,
  putRoutine,
  putSoul,
  resumeClock,
  serverNow,
  setDeckRead,
} from "./deck";
import { createLiveDeck } from "./live-deck";
import type { FormSubmitResult } from "@/components/reply-ui/context";
import { answerApproval, dropApprovalKey, matchApprovalKey, runAccessChange } from "./approve";
import { withPasskeyPrompt } from "./passkey-prompt";
import { RESET_PASSKEYS_COMMAND, passkeyDeviceLabel } from "./passkey-label";
import {
  PasskeyCeremonyTimeoutError,
  linkAbortSignals,
  runPasskeyCeremony,
} from "./passkey-ceremony";
import {
  CHATGPT_CONNECTION_LABEL,
  CHATGPT_DEFAULT_MODEL,
  connectionDisplayLabel,
  type AppSettingsPage,
  type AppState,
  type Bot,
  type ConnectProviderInput,
  type ConnectProviderResult,
  type ConnectProviderStage,
  type ProviderConnectorSummary,
  type BotsView,
  type BotSettingsPage,
  type CloudConnectionId,
  type ComputerChoice,
  type DeviceInfo,
  type Machine,
  type MemoryItem,
  type MemoryReceipt,
  type Message,
  type PasskeyInfo,
  type ModelConnection,
  type Screen,
  type Session,
  type TaskRun,
  type ThemeId,
} from "./api";
import {
  APPROVAL_WINDOW_SESSION,
  API_THEME_COLORS,
  MCP_SETUP_PROVIDERS,
  PAIRING_CODE_TTL_MS,
  connectorMatchesMcpProvider,
  isMcpSetupProviderId,
  type ApiFormSubmitRequest,
  type ApiPasskeyNotice,
  type ApprovalWindowChoice,
  type ApprovalWindowMinutes,
} from "@tinybots/protocol";
import {
  LiveApiError,
  type LiveDevice,
  type LiveDeviceRemovalChoice,
  type LiveInvite,
  type LivePasskey,
  type LivePasskeyChange,
  type LiveSecretRefusal,
  type LiveTransport,
  type PasskeyPromptOptions,
} from "./live";
import {
  closeApprovalNotification,
  currentBrowserPushEndpoint,
  parsePushTargetMessage,
  readPushTargetFromSearch,
  subscribeBrowserPush,
  unsubscribeBrowserPush,
  type PushTarget,
} from "./push";
import type {
  ApiAppEvent,
  ApiApproval,
  ApiApprovalDecision,
  ApiSecretRequest,
  ApiBot,
  ApiChatGptDeviceLogin,
  ApiConnection,
  ApiConnector,
  ApiEvent,
  ApiHistory,
  ApiMachine,
  ApiMemory,
  ApiMemoryReceipt,
  ApiMessage,
  ApiRoutine,
  ApiRun,
  ApiRunRoutineResult,
  ApiSendResult,
  ApiSession,
  ApiUsageSettingsPatch,
} from "@tinybots/protocol";

export interface LiveStoreOptions {
  now?: () => number;
  storage?: Pick<Storage, "getItem" | "setItem" | "removeItem"> | null;
}

interface PendingSend {
  clientId: string;
  text: string;
  createdAt: number;
}

// Kept from the pre-rebrand build so unsent drafts survive the upgrade. This is
// a local browser key, not a brand surface.
const DRAFTS_KEY = "tinybot.drafts.v1";

const API_TO_UI: Record<string, CloudConnectionId> = {
  ai_gateway: "gateway",
  chatgpt_legacy: "chatgpt",
  custom_openai: "custom",
  opencode_go: "opencode",
  openrouter: "openrouter",
};

const UI_TO_API: Record<CloudConnectionId, string> = {
  gateway: "ai_gateway",
  chatgpt: "chatgpt_legacy",
  custom: "custom_openai",
  opencode: "opencode_go",
  openrouter: "openrouter",
};

const SHORT_LABEL: Record<CloudConnectionId, string> = {
  gateway: "AI Gateway",
  chatgpt: "ChatGPT",
  custom: "Custom API",
  opencode: "OpenCode Go",
  openrouter: "OpenRouter",
};

const PROVIDER_RECOMMENDED_MODELS: Partial<Record<CloudConnectionId, string>> = {
  opencode: "deepseek-v4.1-flash",
  openrouter: "deepseek/deepseek-v4.1-flash-1214",
};

function defaultCloud(): Record<CloudConnectionId, ModelConnection> {
  return {
    gateway: {
      id: "gateway",
      name: "Cloudflare AI Gateway",
      short: SHORT_LABEL.gateway,
      state: "off",
      apiStatus: "not_configured",
    },
    chatgpt: {
      id: "chatgpt",
      name: CHATGPT_CONNECTION_LABEL,
      short: SHORT_LABEL.chatgpt,
      state: "off",
      apiStatus: "not_configured",
      config: { modelId: CHATGPT_DEFAULT_MODEL },
    },
    custom: {
      id: "custom",
      name: "Custom OpenAI-compatible API",
      short: SHORT_LABEL.custom,
      state: "off",
      apiStatus: "not_configured",
    },
    opencode: {
      id: "opencode",
      name: "OpenCode Go",
      short: SHORT_LABEL.opencode,
      state: "off",
      model: PROVIDER_RECOMMENDED_MODELS.opencode,
      apiStatus: "not_configured",
      config: { modelId: PROVIDER_RECOMMENDED_MODELS.opencode },
    },
    openrouter: {
      id: "openrouter",
      name: "OpenRouter",
      short: SHORT_LABEL.openrouter,
      state: "off",
      model: PROVIDER_RECOMMENDED_MODELS.openrouter,
      apiStatus: "not_configured",
      config: { modelId: PROVIDER_RECOMMENDED_MODELS.openrouter },
    },
  };
}

function mapConnection(connection: ApiConnection): ModelConnection {
  const id = API_TO_UI[connection.kind] ?? "gateway";
  const status = connection.status;
  let state: ModelConnection["state"];
  if (id === "gateway") {
    state = status === "not_configured" ? "off" : "keys";
  } else if (id === "chatgpt") {
    state = status === "connected" ? "connected" : status === "expired" ? "expired" : "off";
  } else if (id === "opencode" || id === "openrouter") {
    state =
      status === "connected" || status === "key_stored"
        ? "stored"
        : status === "key_missing"
          ? "settings"
          : status === "unreachable"
            ? "unreachable"
            : status === "key_rejected"
              ? "rejected"
              : "off";
  } else {
    state =
      status === "key_stored"
        ? "stored"
        : status === "key_missing"
          ? "settings"
          : status === "unreachable"
            ? "unreachable"
            : status === "key_rejected"
              ? "rejected"
              : "off";
  }
  return {
    id,
    name: connectionDisplayLabel(connection.kind, connection.label),
    short: SHORT_LABEL[id],
    state,
    model: connection.config.modelId,
    gatewayId: connection.config.gatewayId,
    gatewayModel: connection.config.modelId,
    baseUrl: connection.config.baseUrl,
    keyStored:
      status === "key_stored" ||
      ((id === "opencode" || id === "openrouter") && connection.hasSecret),
    apiStatus: status,
    hasSecret: connection.hasSecret,
    apiKind: connection.kind,
    config: connection.config,
    updatedAt: connection.updatedAt,
  };
}

function apiToUiConnection(id: string | null | undefined): CloudConnectionId | null {
  if (!id) return null;
  return API_TO_UI[id] ?? null;
}

function mapApiRun(run: ApiRun, existing?: TaskRun | null): TaskRun {
  const paused = run.status === "paused";
  const sameRun = existing?.id === run.id;
  const activeMachineId =
    run.activeMachineId ?? (sameRun ? existing?.activeMachineId : undefined);
  const activeMachineName =
    run.activeMachineName ??
    (run.activeMachineId ? undefined : sameRun ? existing?.activeMachineName : undefined);
  return {
    id: run.id,
    botId: run.botId,
    sessionId: run.sourceSessionId ?? run.sessionId,
    machines: [],
    mode: "screen",
    title: run.retrying ? "Retrying…" : paused ? "Paused" : "Working",
    toolLabel: existing?.currentTool ?? "tinybots",
    paused,
    retrying: run.retrying === true,
    startedAt: run.startedAt,
    ...(run.activeMs !== undefined
      ? { activeMs: run.activeMs, clockStartedAt: run.clockStartedAt ?? null, action: run.action }
      : sameRun
        ? {
            activeMs: existing?.activeMs,
            clockStartedAt: existing?.clockStartedAt,
            action: existing?.action,
          }
        : {}),
    ...(run.waitingOn !== undefined
      ? { waitingOn: run.waitingOn }
      : sameRun
        ? { waitingOn: existing?.waitingOn }
        : {}),
    ...(sameRun ? { computer: existing?.computer } : {}),
    live: true,
    status: run.status,
    sourceSessionTitle: run.sourceSessionTitle ?? run.sessionTitle,
    currentTool: existing?.currentTool,
    ...(activeMachineId ? { activeMachineId } : {}),
    ...(activeMachineName ? { activeMachineName } : {}),
  };
}

function mapApiBot(
  bot: ApiBot,
  existing: Bot | undefined,
  index: number,
): Bot {
  const theme: ThemeId =
    bot.avatar === "obsidian"
      ? "obsidian"
      : (API_THEME_COLORS as readonly string[]).includes(bot.themeColor)
        ? (bot.themeColor as ThemeId)
        : "mint-deep";
  const model = apiToUiConnection(bot.modelConnectionId);
  const activeRun =
    bot.activeRuns !== undefined
      ? bot.activeRuns[0]
        ? mapApiRun(bot.activeRuns[0])
        : null
      : bot.activeRun === undefined
        ? existing?.run ?? null
        : bot.activeRun
          ? mapApiRun(bot.activeRun, existing?.run)
          : null;
  return {
    id: bot.id,
    name: bot.name,
    role: bot.personality || "Assistant",
    personality: bot.personality ?? "",
    // A list read before the last change must not bring the older soul back.
    ...((existing?.soulVersion ?? 0) > (bot.soulVersion ?? Infinity)
      ? { soul: existing!.soul, soulVersion: existing!.soulVersion }
      : { soul: bot.soul ?? "", soulVersion: bot.soulVersion }),
    glyph: existing?.glyph ?? (index % 2 === 0 ? "sun" : "cube"),
    theme,
    model: model ?? "gateway",
    modelSet: bot.modelConnectionId !== null,
    autoMemory: bot.autoMemory,
    computerMode: bot.computerMode ?? "auto",
    maxTurns: bot.maxTurns ?? null,
    runTokenLimit: bot.runTokenLimit ?? null,
    runMoneyLimitUsd: bot.runMoneyLimitUsd ?? null,
    routineCaps: bot.routineCaps !== false,
    delegateToCodex: false,
    pin: bot.pinnedMachineId,
    lastUsed: existing?.lastUsed ?? {},
    expanded: existing?.expanded ?? false,
    run: activeRun,
  };
}

function mapApiMessage(message: ApiMessage): Message {
  return {
    id: message.id,
    role: message.role,
    text: message.text,
    ...(message.blocks !== undefined ? { blocks: message.blocks } : {}),
    ...(message.via ? { via: message.via } : {}),
    ...(message.formRef ? { formRef: message.formRef } : {}),
    ...(message.rich !== undefined ? { rich: message.rich } : {}),
    ...(message.richFallback !== undefined ? { richFallback: message.richFallback } : {}),
    ...(message.images !== undefined ? { images: message.images } : {}),
    ...(message.outcome ? { outcome: message.outcome } : {}),
    ...(message.runId ? { runId: message.runId } : {}),
    createdAt: message.createdAt,
  };
}

function mapApiSession(session: ApiSession, draft: string, existing?: Session): Session {
  return {
    id: session.id,
    botId: session.botId,
    title: session.title,
    messages: existing?.messages ?? [],
    draft: existing?.draft ?? draft,
    blocked: existing?.blocked ?? false,
    ...(existing?.blockedResult ? { blockedResult: existing.blockedResult } : {}),
    lastOpenedAt: session.lastOpenedAt,
    memoryReceipts: existing?.memoryReceipts ?? [],
    taskReceipts: existing?.taskReceipts ?? [],
    approvals: existing?.approvals ?? [],
    ...(existing?.streamText !== undefined ? { streamText: existing.streamText } : {}),
    ...(existing?.streamSpec !== undefined ? { streamSpec: existing.streamSpec } : {}),
    ...(existing?.streamRunId !== undefined ? { streamRunId: existing.streamRunId } : {}),
    loaded: existing?.loaded ?? false,
    sending: existing?.sending ?? false,
    run: null,
  };
}

/** Keep the legacy bot-level mirror for card badges while chats own their runs. */
function syncBotRun(draft: AppState, botId: string): void {
  const bot = draft.bots.find((candidate) => candidate.id === botId);
  if (!bot) return;
  const runs: TaskRun[] = [];
  for (const session of draft.sessions) {
    if (session.botId === botId && session.run) runs.push(session.run);
  }
  if (runs.length === 0) {
    bot.run = null;
    return;
  }
  runs.sort((a, b) => b.startedAt - a.startedAt);
  bot.run = runs[0]!;
}

/** Apply every active run from a bot detail response to its own chat. */
function applyActiveRunsToDraft(
  draft: AppState,
  botId: string,
  activeRuns: ApiRun[],
): void {
  for (const run of activeRuns) {
    const sessionId = run.sourceSessionId ?? run.sessionId;
    const session = draft.sessions.find(
      (candidate) => candidate.id === sessionId && candidate.botId === botId,
    );
    if (session) session.run = mapApiRun(run, session.run);
  }
  syncBotRun(draft, botId);
}

function mapApiMemory(memory: ApiMemory): MemoryItem {
  return {
    id: memory.id,
    ownerBotId: memory.scope === "global" ? null : memory.botId,
    text: memory.text,
    source: memory.sourceSessionId ?? "",
    deleted: false,
    createdAt: memory.createdAt,
    kind: memory.kind,
    scope: memory.scope,
    sourceSessionId: memory.sourceSessionId,
    updatedAt: memory.updatedAt,
  };
}

const LOCAL_AGENT_TOOL_LABELS: ReadonlyArray<readonly [string, string]> = [
  ["agent_codex", "Codex"],
  ["agent_claude", "Claude"],
  ["agent_antigravity", "Antigravity"],
  ["agent_opencode", "opencode"],
  ["agent_pi", "Pi"],
];

function mapApiMachine(machine: ApiMachine, now: number): Machine {
  const os = machine.platform === "macos" ? "macOS" : machine.platform === "windows" ? "Windows" : "Linux";
  const kinds = new Set(machine.tools.map((tool) => tool.kind));
  const names = machine.tools.map((tool) => tool.def.name.toLowerCase());
  const nameSet = new Set(names);
  const agentNames = LOCAL_AGENT_TOOL_LABELS.filter(([toolName]) => nameSet.has(toolName)).map(
    ([, label]) => label,
  );
  const agentCli =
    kinds.has("agent") ||
    agentNames.length > 0 ||
    names.some(
      (name) =>
        name.startsWith("agent_") ||
        name.includes("codex") ||
        name.includes("claude") ||
        name.includes("antigravity") ||
        name.includes("opencode") ||
        name.includes("agent"),
    );
  const lastSeenHoursAgo =
    machine.lastSeen === null
      ? undefined
      : Math.max(1, Math.round((now - machine.lastSeen) / 3_600_000));
  return {
    id: machine.id,
    name: machine.name,
    os,
    online: typeof machine.online === "boolean" ? machine.online : null,
    ...(lastSeenHoursAgo !== undefined ? { lastSeenHoursAgo } : {}),
    lastSeen: machine.lastSeen,
    tools: {
      screen: kinds.has("screen"),
      folders: kinds.has("fs"),
      commands: kinds.has("run"),
      agentCli,
    },
    ...(agentNames.length > 0 ? { agentNames } : {}),
    botAccess: machine.bots,
    notes: [],
    state: machine.state,
    version: machine.nodeVersion,
    ...(machine.update ? { update: machine.update } : {}),
    ...(machine.screenLease !== undefined ? { screenLease: machine.screenLease } : {}),
  };
}

function mapLivePasskey(passkey: LivePasskey): PasskeyInfo {
  return {
    id: passkey.id,
    name: passkey.name,
    createdAt: passkey.createdAt,
    lastUsedAt: passkey.lastUsedAt,
    deviceId: passkey.deviceId ?? "",
    usedBy: passkey.usedBy ?? [],
    unknownUse: passkey.unknownUse ?? false,
    holdUntil: passkey.holdUntil ?? null,
  };
}

/**
 * Browsers use NotAllowedError for a cancelled or timed-out prompt. The pinned
 * browser library passes that error through as a WebAuthnError with
 * ERROR_PASSTHROUGH_SEE_CAUSE_PROPERTY and keeps NotAllowedError as its name
 * and cause name; programmatic aborts use ERROR_CEREMONY_ABORTED. Plain
 * AbortError is included because Android Chrome can surface it directly.
 */
function isPasskeyCancellation(error: unknown): boolean {
  if (!(error instanceof WebAuthnError)) {
    return (
      error instanceof Error &&
      (error.name === "NotAllowedError" || error.name === "AbortError")
    );
  }
  const cause = (error as { cause?: unknown }).cause;
  return (
    error.code === "ERROR_CEREMONY_ABORTED" ||
    error.name === "NotAllowedError" ||
    error.name === "AbortError" ||
    (cause instanceof Error &&
      (cause.name === "NotAllowedError" || cause.name === "AbortError"))
  );
}

function passkeyErrorDetail(error: unknown): string {
  if (error instanceof LiveApiError) {
    const code = error.code && error.code !== `http_${error.status}` ? ` ${error.code}` : "";
    const message = error.message && error.message !== error.code ? `: ${error.message}` : "";
    return `HTTP ${error.status}${code}${message}`;
  }
  if (error instanceof WebAuthnError) {
    const cause = (error as { cause?: unknown }).cause;
    if (cause && typeof cause === "object") {
      const name = (cause as { name?: unknown }).name;
      const message = (cause as { message?: unknown }).message;
      if (typeof message === "string" && message) {
        return `${typeof name === "string" && name ? name : error.name}: ${message}`;
      }
    }
    return `${error.name}: ${error.message}`;
  }
  if (error instanceof Error) {
    return `${error.name}: ${error.message}`;
  }
  if (typeof error === "string") return error;
  return "";
}

function withPasskeyDetail(message: string, error: unknown): string {
  const detail = passkeyErrorDetail(error);
  return detail ? `${message} (${detail})` : message;
}

function passkeySignInMessage(error: unknown): string {
  if (
    error instanceof PasskeyCeremonyTimeoutError ||
    (error instanceof Error && error.name === "TimeoutError")
  ) {
    return withPasskeyDetail(
      "Passkey sign-in timed out before the passkey prompt completed. Try again, or use your setup or invite link below.",
      error,
    );
  }
  if (isPasskeyCancellation(error)) {
    return withPasskeyDetail(
      "Passkey sign-in was cancelled or timed out. Try again, or use your setup or invite link below.",
      error,
    );
  }
  if (error instanceof WebAuthnError) {
    if (error.code === "ERROR_INVALID_DOMAIN" || error.code === "ERROR_INVALID_RP_ID") {
      return withPasskeyDetail(
        "This address can’t use passkeys. Open tinybots on its usual domain and try again.",
        error,
      );
    }
  }
  if (error instanceof LiveApiError) {
    if (error.status === 0) {
      return withPasskeyDetail("Network error. Check your connection and try again.", error);
    }
    if (error.status === 429) {
      return withPasskeyDetail("Too many attempts. Try again shortly.", error);
    }
    if (error.status === 404 || error.status === 503) {
      return withPasskeyDetail(
        "No passkey is available on this server yet. Use your setup or invite link below.",
        error,
      );
    }
  }
  return withPasskeyDetail(
    "That passkey didn’t work. Try again, or use your setup or invite link below.",
    error,
  );
}

function passkeyRegistrationMessage(error: unknown): string {
  if (
    error instanceof PasskeyCeremonyTimeoutError ||
    (error instanceof Error && error.name === "TimeoutError")
  ) {
    return withPasskeyDetail(
      "Passkey setup timed out before the prompt completed. Try again when you are ready.",
      error,
    );
  }
  if (isPasskeyCancellation(error)) {
    return withPasskeyDetail(
      "Passkey setup was cancelled or timed out. Try again when you are ready.",
      error,
    );
  }
  if (error instanceof WebAuthnError) {
    if (error.code === "ERROR_AUTHENTICATOR_PREVIOUSLY_REGISTERED") {
      return withPasskeyDetail("This device already has a passkey for tinybots.", error);
    }
    if (
      error.code === "ERROR_INVALID_DOMAIN" ||
      error.code === "ERROR_INVALID_RP_ID" ||
      error.code === "ERROR_AUTHENTICATOR_MISSING_DISCOVERABLE_CREDENTIAL_SUPPORT"
    ) {
      return withPasskeyDetail(
        "This browser can’t add a passkey for this address. Open tinybots on its usual domain and try again.",
        error,
      );
    }
  }
  if (error instanceof LiveApiError) {
    if (error.code === "passkey_removed") {
      return "That passkey was removed less than 7 days ago. Bring it back with Undo, or add a different one.";
    }
    if (error.code === "passkey_exists") return "That passkey is already in your list.";
    if (error.status === 0) {
      return withPasskeyDetail("Network error. Check your connection and try again.", error);
    }
    if (error.status === 503) {
      return withPasskeyDetail("Passkeys are not available on this server yet.", error);
    }
  }
  return withPasskeyDetail("Could not add that passkey. Try again.", error);
}

function wasCancelled(error: unknown): boolean {
  return (
    error instanceof PasskeyCeremonyTimeoutError ||
    (error instanceof Error && error.name === "TimeoutError") ||
    isPasskeyCancellation(error)
  );
}

/**
 * Why a passkey check did not go through. `kept` says what stayed the same, so
 * a closed prompt is never mistaken for a yes.
 */
function passkeyCheckMessage(error: unknown, kept: string): string {
  if (wasCancelled(error)) return `The passkey check was closed or timed out. ${kept}`;
  if (error instanceof LiveApiError) {
    switch (error.code) {
      case "last_passkey":
        return "That’s your only passkey. Add another one first, then remove this one.";
      case "passkey_recovery_hold":
        return `A passkey from a setup link can’t remove older ones or sign out other devices on its first day. Use an older one, or wait. Lost them all? On the computer you deploy from, run ${RESET_PASSKEYS_COMMAND}`;
      case "passkey_undo_same":
        return "That’s the passkey this is about. Use another one.";
      case "no_other_passkey":
        return `Undo needs another passkey, and there isn’t one. On the computer you deploy from, run ${RESET_PASSKEYS_COMMAND}`;
      case "passkey_exists":
        return "It can’t come back while another passkey uses the same id. Remove that one first, then press Undo again.";
      case "passkey_undo_expired":
        return "It was removed more than 7 days ago, so it can’t come back.";
      case "passkey_undo_changed":
        return "This changed while you were looking. Press Undo again to see the new list.";
      case "passkey_undo_done":
        return "That’s already undone.";
      case "no_passkey":
        return `This needs a passkey, and there isn’t one yet. Add one first. ${kept}`;
      case "passkey_step_required":
        return "Check your passkey on this device first.";
      case "approval_changed":
        return `This changed while you were looking. Check it and answer again. ${kept}`;
      case "passkey_unavailable":
        return `Passkeys don’t work on this address. Open tinybots on its usual one. ${kept}`;
      case "approval_proof_invalid":
      case "approval_proof_required":
      case "approval_delegation_invalid":
      case "passkey_proof_invalid":
      case "passkey_proof_required":
        return `That passkey check didn’t work. ${kept} Try again.`;
      default:
        if (error.status === 0) return `No connection. ${kept} Try again.`;
    }
  }
  if (error instanceof WebAuthnError) {
    if (error.code === "ERROR_INVALID_DOMAIN" || error.code === "ERROR_INVALID_RP_ID") {
      return `Passkeys don’t work on this address. Open tinybots on its usual one. ${kept}`;
    }
  }
  return `Something went wrong. ${kept} Try again.`;
}

async function authenticateWithPasskey(options: PublicKeyCredentialRequestOptionsJSON) {
  let dispose = () => {};
  try {
    return await withPasskeyPrompt(() =>
      runPasskeyCeremony((timeoutSignal) =>
      startAuthentication({
        optionsJSON: options,
        overrideGetOptions(getOptions) {
          const linked = linkAbortSignals(getOptions.signal, timeoutSignal);
          dispose = linked.dispose;
          // Leave mediation at the browser/library default ("optional"), matching
          // the standard SimpleWebAuthn flow used by working passkey sites.
          return {
            ...getOptions,
            signal: linked.signal,
          };
        },
      }),
      ),
    );
  } finally {
    dispose();
  }
}

async function registerWithPasskey(options: PublicKeyCredentialCreationOptionsJSON) {
  let dispose = () => {};
  try {
    return await withPasskeyPrompt(() =>
      runPasskeyCeremony((timeoutSignal) =>
      startRegistration({
        optionsJSON: options,
        overrideCreateOptions(createOptions) {
          const linked = linkAbortSignals(createOptions.signal, timeoutSignal);
          dispose = linked.dispose;
          return {
            ...createOptions,
            signal: linked.signal,
          };
        },
      }),
      ),
    );
  } finally {
    dispose();
  }
}

function mapLiveDevice(device: LiveDevice): DeviceInfo {
  return {
    id: device.id,
    label: device.label,
    createdAt: device.createdAt,
    lastSeenAt: device.lastSeenAt,
    revokedAt: device.revokedAt,
    current: device.current,
    trusted: device.trusted,
  };
}

function randomId(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }
  return `c_${Date.now().toString(36)}_${Math.random().toString(36).slice(2)}`;
}

function timeZone(): string {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
  } catch {
    return "UTC";
  }
}

function memoryReceiptFromEvent(
  event: Extract<ApiEvent, { type: "memory.changed" }>,
  session: Session,
): MemoryReceipt {
  // User actions from Settings have an empty run id and no message id; keep
  // those receipts as standalone entries at the end of the open chat.
  const afterMessageId =
    event.messageId ?? (event.runId ? session.messages.at(-1)?.id : undefined) ?? "";
  return {
    id: `mr-${event.seq}`,
    memoryId: event.memory.id,
    afterMessageId,
    createdAt: event.at,
    action: event.action,
    memoryText: event.memory.text,
  };
}

function memoryReceiptFromHistory(
  receipt: ApiMemoryReceipt,
  index: number,
  session: Session,
): MemoryReceipt {
  const at = receipt.at ?? receipt.memory.updatedAt;
  const afterMessageId =
    receipt.messageId ?? (receipt.runId ? session.messages.at(-1)?.id : undefined) ?? "";
  return {
    id: `mr-hist-${index}-${receipt.memory.id}-${receipt.action}`,
    memoryId: receipt.memory.id,
    afterMessageId,
    createdAt: at,
    action: receipt.action,
    memoryText: receipt.memory.text,
  };
}

function messageMatches(a: Message, b: Message): boolean {
  return a.id === b.id;
}

function upsertMessage(session: Session, message: Message): void {
  const index = session.messages.findIndex((candidate) => messageMatches(candidate, message));
  if (index === -1) {
    session.messages.push(message);
  } else {
    session.messages[index] = { ...session.messages[index], ...message };
  }
}

/**
 * Removes the optimistic bubble for a client id unless the Hub already echoed
 * it. A run id or outcome means the message is server truth now, so it stays
 * even when the HTTP response was lost.
 */
function discardOptimisticMessage(session: Session, clientId: string): boolean {
  const index = session.messages.findIndex((message) => message.id === clientId);
  if (index === -1) return false;
  const message = session.messages[index];
  if (message?.runId || message?.outcome) return false;
  session.messages.splice(index, 1);
  return true;
}

function upsertApproval(session: Session, approval: ApiApproval): void {
  const list = session.approvals ?? (session.approvals = []);
  const index = list.findIndex((candidate) => candidate.id === approval.id);
  if (index === -1) list.push(approval);
  else list[index] = { ...list[index], ...approval };
}

function upsertSecretRequest(session: Session, request: ApiSecretRequest): void {
  const list = session.secretRequests ?? (session.secretRequests = []);
  const index = list.findIndex((candidate) => candidate.id === request.id);
  if (index === -1) list.push(request);
  // An answered request never becomes pending again, whatever arrives late.
  else if (request.status !== "pending" || list[index]!.status === "pending") list[index] = request;
}

/**
 * Applies one bot's successful pending list to every session of that bot.
 * The list is authoritative for approvals that were still pending, so a local
 * pending entry missing from it is dropped (it was answered, stopped or
 * expired elsewhere). Resolved entries stay for their cards.
 */
function reconcilePendingApprovals(
  draft: AppState,
  botId: string,
  pending: readonly ApiApproval[],
): void {
  const pendingIds = new Set(pending.map((approval) => approval.id));
  for (const session of draft.sessions) {
    if (session.botId !== botId) continue;
    const kept = (session.approvals ?? []).filter(
      (approval) => approval.status !== "pending" || pendingIds.has(approval.id),
    );
    for (const approval of pending) {
      if (approval.sessionId !== session.id) continue;
      if (!kept.some((candidate) => candidate.id === approval.id)) kept.push(approval);
    }
    session.approvals = kept;
  }
}

function statusMessageForConnection(connection: ApiConnection): string {
  switch (connection.kind) {
    case "ai_gateway":
      return connection.status === "ready"
        ? "Saved. Cloudflare AI Gateway is ready."
        : "Saved. Add a model ID to make the gateway ready.";
    case "chatgpt_legacy":
      if (connection.status === "connected") {
        return "Connected. The ChatGPT token is saved encrypted and never shown again.";
      }
      if (connection.status === "expired") return "The ChatGPT connection expired. Reconnect with a new token.";
      return "ChatGPT is not connected.";
    case "opencode_go":
    case "openrouter": {
      const name = connection.kind === "opencode_go" ? "OpenCode Go" : "OpenRouter";
      const article = connection.kind === "openrouter" ? "an" : "a";
      if (connection.status === "connected") {
        return `Saved. ${name} API key is stored encrypted and never shown again.`;
      }
      if (connection.status === "key_missing") {
        return `Saved. Add ${article} ${name} API key to connect.`;
      }
      if (connection.status === "key_rejected") {
        return `Saved, but ${name} rejected the API key. Replace it.`;
      }
      if (connection.status === "unreachable") {
        return `Saved, but ${name} is unreachable from Cloudflare.`;
      }
      return `Saved. ${name} is not configured yet.`;
    }
    case "custom_openai":
      if (connection.status === "key_stored") {
        return "Saved. Settings stored and CUSTOM_API_KEY is present in Workers Secrets.";
      }
      if (connection.status === "key_missing") {
        return "Saved. CUSTOM_API_KEY is missing. Set it as a Worker secret: fill CUSTOM_API_KEY from a hidden prompt and run `pnpm run deploy -- --host hub.example.com`, or run `pnpm exec cf workers secrets update CUSTOM_API_KEY --worker tinybots-cloud`, then reload.";
      }
      if (connection.status === "key_rejected") return "Saved, but the endpoint rejected the key. Replace the Worker secret.";
      if (connection.status === "unreachable") return "Saved, but the endpoint is unreachable from Cloudflare.";
      return "Saved. The custom API is not configured yet.";
    default:
      return "Saved.";
  }
}

export function createLiveStore(
  transport: LiveTransport,
  options: LiveStoreOptions = {},
): AppStore {
  const now = options.now ?? (() => Date.now());
  const storage = options.storage ?? (typeof localStorage !== "undefined" ? localStorage : null);

  function applyChatGptDeviceResult(result: ApiChatGptDeviceLogin): ApiChatGptDeviceLogin {
    if (result.status === "connected" && result.connection) {
      const mapped = mapConnection(result.connection);
      setState((draft) => {
        draft.cloud = { ...draft.cloud, chatgpt: mapped };
      });
    }
    return result;
  }

  function readDrafts(): Record<string, string> {
    if (!storage) return {};
    try {
      const raw = storage.getItem(DRAFTS_KEY);
      if (!raw) return {};
      const parsed = JSON.parse(raw) as unknown;
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
      const result: Record<string, string> = {};
      for (const [key, value] of Object.entries(parsed as Record<string, unknown>)) {
        if (typeof value === "string") result[key] = value;
      }
      return result;
    } catch {
      return {};
    }
  }

  let drafts = readDrafts();

  function writeDrafts(): void {
    if (!storage) return;
    try {
      if (Object.keys(drafts).length === 0) storage.removeItem(DRAFTS_KEY);
      else storage.setItem(DRAFTS_KEY, JSON.stringify(drafts));
    } catch {
      // Storage can be unavailable in private browsing; drafts stay in memory.
    }
  }

  function draftFor(sessionId: string): string {
    return drafts[sessionId] ?? "";
  }

  function setDraftValue(sessionId: string, value: string): void {
    if (value) drafts = { ...drafts, [sessionId]: value };
    else {
      const next = { ...drafts };
      delete next[sessionId];
      drafts = next;
    }
    writeDrafts();
  }

  let state: AppState = {
    bots: [],
    sessions: [],
    machines: [],
    memories: [],
    cloud: defaultCloud(),
    aiGateway: { available: true, defaultGatewayId: "default" },
    activeBotId: "",
    openSessionByBot: {},
    modalStack: [],
    modalNotice: "",
    toast: null,
    pairing: null,
    mode: "live",
    auth: "loading",
    bootError: null,
    online: typeof navigator === "undefined" ? true : navigator.onLine,
    reconnecting: false,
    memoriesAvailable: false,
    machinesAvailable: false,
    devices: [],
    push: null,
    focusApprovalId: null,
    passkeys: undefined,
    passkeyStep: null,
    approvalDevice: null,
    requirePasskey: true,
    passkeyAvailable: null,
    passkeyCheckFailed: false,
    invite: null,
    routines: [],
    routinesAvailable: false,
    usage: null,
    usageAvailable: false,
    usageNotices: [],
  };

  const onServiceWorkerMessage = (event: MessageEvent): void => {
    const target = parsePushTargetMessage(event.data);
    if (target) applyPushTarget(target);
  };
  if (typeof navigator !== "undefined" && "serviceWorker" in navigator) {
    navigator.serviceWorker.addEventListener("message", onServiceWorkerMessage);
  }

  const listeners = new Set<() => void>();
  const cursorByBot = new Map<string, number>();
  const includedSeqBySession = new Map<string, number>();
  const earlyEventsByBot = new Map<string, ApiEvent[]>();
  const finishedRunIds = new Set<string>();
  // One in-flight send per session, keyed by session id. The entry keeps the
  // optimistic message visible across a history refresh and rejects a second
  // submit while the first round trip is still open.
  const pendingSends = new Map<string, PendingSend>();
  // Per-bot request sequence for the Computer setting, so a late success or
  // failure from an older choice cannot overwrite a newer one.
  const computerChoiceSeqByBot = new Map<string, number>();
  let streamCloser: (() => void) | null = null;
  let streamStatus: "connecting" | "open" | "closed" = "closed";
  let streamActive = false;
  let hadOpenStream = false;
  let destroyed = false;
  let pendingPushTarget: PushTarget | null = null;
  let pushTargetResolving = false;
  const MACHINE_RELOAD_COALESCE_MS = 25;
  let machineRequestCounter = 0;
  let latestAppliedMachineRequest = 0;
  let machineReloadTimer: ReturnType<typeof setTimeout> | null = null;
  let machineReloadQueued = false;
  let machineReloadInFlight = false;

  function emitChange(): void {
    for (const listener of listeners) listener();
  }

  function setState(updater: (draft: AppState) => void): void {
    const draft = structuredClone(state);
    updater(draft);
    state = draft;
    emitChange();
  }

  function updateReconnecting(): void {
    const reconnecting = hadOpenStream && streamStatus !== "open";
    if (state.reconnecting !== reconnecting) {
      state = { ...state, reconnecting };
      emitChange();
    }
  }

  function closeStreams(): void {
    const close = streamCloser;
    streamCloser = null;
    streamActive = false;
    streamStatus = "closed";
    hadOpenStream = false;
    earlyEventsByBot.clear();
    if (state.reconnecting) {
      state = { ...state, reconnecting: false };
      emitChange();
    }
    if (close) close();
  }

  /** Coalesce machine change signals (and stream opens) into one reload. */
  function scheduleMachinesReload(): void {
    if (destroyed) return;
    machineReloadQueued = true;
    if (machineReloadTimer !== null || machineReloadInFlight) return;
    machineReloadTimer = setTimeout(() => {
      machineReloadTimer = null;
      void runQueuedMachinesReload();
    }, MACHINE_RELOAD_COALESCE_MS);
  }

  async function runQueuedMachinesReload(): Promise<void> {
    if (destroyed || !machineReloadQueued || machineReloadInFlight) return;
    machineReloadQueued = false;
    machineReloadInFlight = true;
    try {
      await loadMachines();
    } finally {
      machineReloadInFlight = false;
      if (!destroyed && machineReloadQueued && machineReloadTimer === null) {
        machineReloadTimer = setTimeout(() => {
          machineReloadTimer = null;
          void runQueuedMachinesReload();
        }, MACHINE_RELOAD_COALESCE_MS);
      }
    }
  }

  function updateToast(text: string | null): void {
    setState((draft) => {
      draft.toast = text;
    });
  }

  /** Nothing that can approve outlives the sign-in it belongs to. */
  function forgetPasskeyState(): void {
    dropApprovalKey();
    pendingPasskeyConfirm = null;
    passkeyStepClosed = false;
    setState((draft) => {
      draft.passkeyStep = null;
      draft.passkeyNotices = [];
      draft.approvalDevice = null;
    });
  }

  function handleAuthError(error: unknown): boolean {
    if (error instanceof LiveApiError && error.status === 401) {
      closeStreams();
      forgetPasskeyState();
      setState((draft) => {
        draft.auth = "signin";
        draft.bots = [];
        draft.sessions = [];
        draft.machines = [];
        draft.memories = [];
        draft.activeBotId = "";
        draft.openSessionByBot = {};
        draft.modalStack = [];
        delete draft.deckOpen;
        delete draft.deckDrafts;
        delete draft.decks;
        delete draft.inboxCounts;
        draft.routines = [];
        draft.cancelledTasks = [];
      });
      return true;
    }
    return false;
  }

  const deck = createLiveDeck({
    transport,
    getState: () => state,
    setState,
    now,
    handleAuthError,
    isDestroyed: () => destroyed,
    addApprovals: (draft, approvals) => {
      for (const approval of approvals) {
        const session = ensureSession(draft, approval.botId, approval.sessionId);
        // An answer that arrived meanwhile is newer than this list.
        if (!session.approvals?.some(({ id }) => id === approval.id)) upsertApproval(session, approval);
      }
    },
  });

  function ensureSession(draft: AppState, botId: string, sessionId: string, title?: string): Session {
    let session = draft.sessions.find((candidate) => candidate.id === sessionId);
    if (!session) {
      session = {
        id: sessionId,
        botId,
        title: title ?? "New chat",
        messages: [],
        draft: draftFor(sessionId),
        blocked: false,
        lastOpenedAt: now(),
        memoryReceipts: [],
        taskReceipts: [],
        loaded: false,
        run: null,
      };
      draft.sessions.push(session);
    } else if (title && session.title === "New chat") {
      // Events for a newly created routine chat arrive as session.message
      // before run.started carries the real title; fill the placeholder.
      session.title = title;
    }
    return session;
  }

  /**
   * Resolve a run action target. New callers pass the chat's session id;
   * legacy callers pass a bot id and get that bot's open or active chat.
   */
  function runSessionForTarget(draft: AppState, target?: string): Session | undefined {
    if (target) {
      const direct = draft.sessions.find((candidate) => candidate.id === target);
      if (direct) return direct;
    }
    const botId = target ?? draft.activeBotId;
    const bot = draft.bots.find((candidate) => candidate.id === botId);
    if (!bot) return undefined;
    const sessions = draft.sessions.filter((candidate) => candidate.botId === bot.id);
    const open = sessions.find(
      (candidate) => candidate.id === draft.openSessionByBot[bot.id],
    );
    if (open?.run) return open;
    const running = sessions.filter((candidate) => candidate.run);
    if (running.length > 0) {
      running.sort((a, b) => (b.run?.startedAt ?? 0) - (a.run?.startedAt ?? 0));
      return running[0];
    }
    return open;
  }

  function applyHistoryToDraft(
    draft: AppState,
    botId: string,
    history: ApiHistory,
    options: { initial?: boolean } = {},
  ): void {
    if (options.initial || !streamActive) {
      cursorByBot.set(botId, Math.max(cursorByBot.get(botId) ?? 0, history.lastSeq));
    }
    includedSeqBySession.set(
      history.session.id,
      Math.max(includedSeqBySession.get(history.session.id) ?? 0, history.lastSeq),
    );
    const session = ensureSession(draft, botId, history.session.id, history.session.title);
    const existingStreamRunId = session.streamRunId;
    session.title = history.session.title;
    session.lastOpenedAt = history.session.lastOpenedAt;
    session.messages = history.messages.map(mapApiMessage);
    session.blocked = false;
    delete session.blockedResult;
    session.loaded = true;
    session.sending = false;
    const pending = pendingSends.get(session.id);
    if (pending && !session.messages.some((message) => message.id === pending.clientId)) {
      // A history refresh can land while a send is still in flight; keep the
      // optimistic bubble and the sending state until the round trip settles.
      session.messages.push({
        id: pending.clientId,
        role: "user",
        text: pending.text,
        createdAt: pending.createdAt,
      });
    }
    session.sending = pending !== undefined;
    const receipts = (history.memoryReceipts ?? []).map((receipt, index) =>
      memoryReceiptFromHistory(receipt, index, session),
    );
    session.memoryReceipts = receipts;
    session.approvals = (history.approvals ?? []).slice();
    session.secretRequests = (history.secretRequests ?? []).slice();
    const activeRun = history.activeRun;
    if (activeRun && activeRun.sourceSessionId === session.id) {
      session.streamRunId = activeRun.id;
      session.run = mapApiRun(activeRun, session.run);
      if (activeRun.streamText !== undefined) {
        session.streamText = activeRun.streamText;
      } else if (existingStreamRunId !== activeRun.id) {
        delete session.streamText;
        delete session.liveImages;
      }
      if (activeRun.streamSpec !== undefined) {
        session.streamSpec = activeRun.streamSpec;
      } else if (existingStreamRunId !== activeRun.id) {
        delete session.streamSpec;
      }
    } else {
      delete session.streamText;
      delete session.streamSpec;
      delete session.streamRunId;
      delete session.liveImages;
      session.run = null;
    }
    syncBotRun(draft, botId);
  }

  function upsertRoutine(draft: AppState, routine: ApiRoutine): void {
    putRoutine(draft, routine);
    draft.routinesAvailable = true;
  }

  async function loadRoutines(botId?: string): Promise<void> {
    try {
      const { routines } = await transport.getRoutines(botId);
      setState((draft) => {
        draft.routinesAvailable = true;
        if (botId) {
          const kept = (draft.routines ?? []).filter((routine) => routine.botId !== botId);
          draft.routines = [...kept, ...routines];
        } else {
          draft.routines = routines;
        }
        for (const bot of draft.bots) {
          if (!botId || bot.id === botId) setDeckRead(draft, bot.id, "scheduled", true);
        }
      });
    } catch (error) {
      if (error instanceof LiveApiError && error.status === 404) {
        setState((draft) => {
          draft.routinesAvailable = false;
          draft.routines = [];
          for (const bot of draft.bots) setDeckRead(draft, bot.id, "scheduled", true);
        });
        return;
      }
      if (handleAuthError(error)) return;
      setState((draft) => {
        for (const bot of draft.bots) {
          if (!botId || bot.id === botId) setDeckRead(draft, bot.id, "scheduled", false);
        }
      });
    }
  }

  async function loadUsage(options: { silent?: boolean } = {}): Promise<void> {
    try {
      const { usage } = await transport.getUsage(timeZone());
      const notices = usage.notices ?? [];
      setState((draft) => {
        draft.usage = usage;
        draft.usageAvailable = true;
        draft.usageNotices = notices;
      });
      if (usage.settings.timeZone !== timeZone()) {
        try {
          const saved = await transport.saveUsageSettings({ timeZone: timeZone() });
          setState((draft) => {
            draft.usage = saved.usage;
          });
        } catch {
          // A time-zone sync is best effort.
        }
      }
    } catch (error) {
      if (error instanceof LiveApiError && error.status === 404) {
        setState((draft) => {
          draft.usageAvailable = false;
        });
        return;
      }
      if (handleAuthError(error)) return;
      if (!options.silent) {
        // Usage is optional; never interrupt chat with a fetch error.
      }
    }
  }

  async function refreshBotSessions(botId: string): Promise<void> {
    try {
      const { sessions } = await transport.getSessions(botId);
      setState((draft) => {
        for (const apiSession of sessions) {
          const existing = draft.sessions.find(
            (candidate) => candidate.id === apiSession.id && candidate.botId === botId,
          );
          if (existing) {
            // Keep titles and recency in sync when a routine or another device
            // creates or renames a chat before this client fetched the list.
            existing.title = apiSession.title;
            existing.lastOpenedAt = apiSession.lastOpenedAt;
            continue;
          }
          draft.sessions.push({
            ...mapApiSession(apiSession, draftFor(apiSession.id)),
            loaded: false,
          });
        }
      });
      settlePendingPushTarget();
    } catch (error) {
      handleAuthError(error);
    }
  }

  function handleEvent(botId: string, event: ApiEvent): void {
    if (destroyed) return;
    if (!state.bots.some((bot) => bot.id === botId)) {
      const queued = earlyEventsByBot.get(botId) ?? [];
      if (queued.length < 1_000) queued.push(event);
      earlyEventsByBot.set(botId, queued);
      return;
    }
    if (event.type === "run.finished") finishedRunIds.add(event.runId);
    const cursor = cursorByBot.get(botId) ?? 0;
    // A chat's history can be newer than a Deck list, so this comes before the
    // check that skips events the open chat already contains.
    if (event.seq > cursor) deck.onEvent(botId, event);
    const eventSessionId = "sessionId" in event ? event.sessionId : undefined;
    if (eventSessionId && streamActive) {
      const included = includedSeqBySession.get(eventSessionId) ?? 0;
      if (event.seq <= included) {
        cursorByBot.set(botId, Math.max(cursor, event.seq));
        return;
      }
    }
    if (event.seq <= cursor) return;
    cursorByBot.set(botId, event.seq);

    if (event.type === "connection.status") {
      setState((draft) => {
        const mapped = mapConnection(event.connection);
        draft.cloud = { ...draft.cloud, [mapped.id]: mapped };
      });
      return;
    }

    if (event.type === "memory.changed") {
      setState((draft) => {
        // Memory route receipts use an empty sessionId for user actions. Show
        // those as standalone receipts in the bot's open (or first) chat.
        const existingReceipts = draft.sessions.filter((candidate) =>
          candidate.memoryReceipts.some((receipt) => receipt.memoryId === event.memory.id),
        );
        if (
          (event.action === "forgotten" || event.action === "restored") &&
          existingReceipts.length > 0
        ) {
          for (const candidate of existingReceipts) {
            for (const receipt of candidate.memoryReceipts) {
              if (receipt.memoryId === event.memory.id) {
                receipt.action = event.action;
                receipt.memoryText = event.memory.text;
              }
            }
          }
        } else {
          const openId = draft.openSessionByBot[botId];
          const targetSessionId =
            event.sessionId ||
            (openId && draft.sessions.some((candidate) => candidate.id === openId)
              ? openId
              : undefined) ||
            draft.sessions.find((candidate) => candidate.botId === botId)?.id;
          if (targetSessionId) {
            const session = ensureSession(draft, botId, targetSessionId);
            session.memoryReceipts.push(memoryReceiptFromEvent(event, session));
          }
        }
        const mapped = mapApiMemory(event.memory);
        const memory: MemoryItem = { ...mapped, deleted: event.action === "forgotten" };
        const index = draft.memories.findIndex((candidate) => candidate.id === event.memory.id);
        if (event.action === "forgotten") {
          memory.deleted = true;
          if (index === -1) draft.memories.push(memory);
          else draft.memories[index] = { ...draft.memories[index]!, text: event.memory.text, deleted: true };
        } else if (event.action === "restored") {
          memory.deleted = false;
          if (index === -1) draft.memories.push(memory);
          else draft.memories[index] = { ...draft.memories[index]!, ...memory, deleted: false };
        } else {
          if (event.replaced) {
            const replacedIndex = draft.memories.findIndex((candidate) => candidate.id === event.replaced!.id);
            if (replacedIndex !== -1) {
              draft.memories[replacedIndex] = {
                ...draft.memories[replacedIndex]!,
                deleted: true,
              };
            }
          }
          if (index === -1) draft.memories.push(memory);
          else draft.memories[index] = { ...draft.memories[index]!, ...memory };
        }
      });
      return;
    }

    if (event.type === "routine.changed") {
      setState((draft) => {
        draft.routinesAvailable = true;
        if (event.action === "deleted") {
          draft.routines = (draft.routines ?? []).filter(
            (routine) => routine.id !== event.routineId,
          );
          draft.cancelledTasks = (draft.cancelledTasks ?? []).filter(
            (routine) => routine.id !== event.routineId,
          );
        } else if (event.routine) {
          upsertRoutine(draft, event.routine);
        }
      });
      return;
    }

    if (event.type === "routine.fired") {
      setState((draft) => {
        const routine = (draft.routines ?? []).find((item) => item.id === event.routineId);
        if (!routine) return;
        if (event.sessionId) routine.sessionId = event.sessionId;
        if (event.status !== "started") {
          routine.lastOutcome = event.status;
          routine.lastReason = event.reason ?? null;
          routine.lastRunAt = event.scheduledFor;
        }
      });
      void loadRoutines(botId);
      if (event.sessionId) void refreshBotSessions(botId);
      return;
    }

    setState((draft) => {
      switch (event.type) {
        case "session.message": {
          const session = ensureSession(draft, botId, event.sessionId);
          const message = mapApiMessage(event.message);
          upsertMessage(session, message);
          if (message.role === "assistant" && message.images?.length) {
            const shown = new Set(message.images.map((image) => image.id));
            session.liveImages = session.liveImages?.filter((image) => !shown.has(image.id));
            if (session.liveImages?.length === 0) delete session.liveImages;
          }
          break;
        }
        case "run.started": {
          const session = ensureSession(draft, botId, event.sessionId, event.run.sessionTitle);
          if (session.streamRunId && session.streamRunId !== event.run.id) {
            delete session.streamText;
            delete session.streamSpec;
            delete session.liveImages;
          }
          session.streamRunId = event.run.id;
          session.run = mapApiRun(event.run, session.run);
          syncBotRun(draft, botId);
          break;
        }
        case "run.delta": {
          const session = ensureSession(draft, botId, event.sessionId);
          session.streamRunId = event.runId;
          session.streamText = event.replace
            ? event.text
            : `${session.streamText ?? ""}${event.text}`;
          if (session.streamText === "") delete session.streamText;
          if (session.run?.id === event.runId) {
            session.run = {
              ...session.run,
              status: session.run.paused ? "paused" : "running",
            };
            syncBotRun(draft, botId);
          }
          break;
        }
        case "run.spec": {
          const session = ensureSession(draft, botId, event.sessionId);
          session.streamRunId = event.runId;
          if (event.replace && !event.text && !event.done) {
            delete session.streamSpec;
            break;
          }
          session.streamSpec = {
            text: event.replace ? event.text : `${session.streamSpec?.text ?? ""}${event.text}`,
            done: event.done === true,
          };
          break;
        }
        case "run.image": {
          const session = ensureSession(draft, botId, event.sessionId);
          session.streamRunId = event.runId;
          const live = session.liveImages ?? [];
          if (!live.some((image) => image.id === event.image.id)) {
            session.liveImages = [...live, { ...event.image, runId: event.runId }];
          }
          break;
        }
        case "run.tool": {
          const session = ensureSession(draft, botId, event.sessionId);
          if (session.run?.id === event.runId) {
            const base = event.machineName
              ? `${event.toolName} · ${event.machineName}`
              : event.toolName;
            const label = event.status === "started" ? base : `${base} (${event.status})`;
            const nextActive =
              event.machineId && event.status === "started"
                ? {
                    activeMachineId: event.machineId,
                    activeMachineName:
                      event.machineName ??
                      draft.machines.find((candidate) => candidate.id === event.machineId)?.name,
                  }
                : null;
            session.run = {
              ...session.run,
              currentTool: label,
              toolLabel: label,
              ...(nextActive ?? {}),
            };
            syncBotRun(draft, botId);
          }
          break;
        }
        case "run.paused": {
          const session = ensureSession(draft, botId, event.sessionId);
          if (session.run?.id === event.runId) {
            session.run = {
              ...session.run,
              ...pauseClock(session.run, event.at),
              paused: true,
              status: "paused",
              title: "Paused",
            };
            syncBotRun(draft, botId);
          }
          break;
        }
        case "run.resumed": {
          const session = ensureSession(draft, botId, event.sessionId);
          if (session.run?.id === event.runId) {
            session.run = {
              ...session.run,
              ...resumeClock(session.run, event.at),
              paused: false,
              status: "running",
              title: "Working",
            };
            syncBotRun(draft, botId);
          }
          break;
        }
        case "run.retrying": {
          const session = ensureSession(draft, botId, event.sessionId);
          if (session.run?.id === event.runId) {
            session.run = {
              ...session.run,
              retrying: event.retrying,
              title: event.retrying ? "Retrying…" : session.run.paused ? "Paused" : "Working",
            };
            syncBotRun(draft, botId);
          }
          break;
        }
        case "run.finished": {
          finishedRunIds.add(event.runId);
          const session = ensureSession(draft, botId, event.sessionId);
          if (event.message) upsertMessage(session, mapApiMessage(event.message));
          delete session.streamText;
          delete session.streamSpec;
          delete session.streamRunId;
          session.liveImages = session.liveImages?.filter(
            (image) => image.runId !== event.runId,
          );
          if (session.liveImages?.length === 0) delete session.liveImages;
          if (event.status !== "done") {
            const text =
              event.text ??
              (event.status === "stopped"
                ? "Stopped before an answer."
                : "The model could not complete the reply.");
            let target: Message | undefined;
            for (let index = session.messages.length - 1; index >= 0; index -= 1) {
              const candidate = session.messages[index];
              if (candidate?.role === "user" && candidate.runId === event.runId) {
                target = candidate;
                break;
              }
            }
            target ??= [...session.messages].reverse().find((candidate) => candidate.role === "user");
            if (target) {
              target.outcome = { status: event.status, text };
            }
          }
          if (session.run?.id === event.runId) session.run = null;
          syncBotRun(draft, botId);
          break;
        }
        case "run.blocked": {
          const session = ensureSession(draft, botId, event.sessionId);
          session.blocked = true;
          session.blockedResult = event.blocked;
          if (event.blocked.reason === "bot_busy" && event.blocked.activeRun) {
            session.run = mapApiRun(event.blocked.activeRun, session.run);
            syncBotRun(draft, botId);
          }
          break;
        }
        case "approval.requested": {
          const session = ensureSession(draft, botId, event.sessionId);
          upsertApproval(session, event.approval);
          if (session.run?.id === event.runId) {
            session.run = {
              ...session.run,
              currentTool: `Approval: ${event.approval.connectorName} · ${event.approval.toolName}`,
            };
            syncBotRun(draft, botId);
          }
          break;
        }
        case "approval.resolved": {
          const session = ensureSession(draft, botId, event.sessionId);
          upsertApproval(session, event.approval);
          void closeApprovalNotification(event.approval.id);
          if (session.run?.id === event.runId) {
            session.run = {
              ...session.run,
              currentTool: `${event.approval.connectorName} · ${event.approval.toolName}`,
            };
            syncBotRun(draft, botId);
          }
          break;
        }
        case "secret.requested": {
          upsertSecretRequest(ensureSession(draft, botId, event.sessionId), event.request);
          break;
        }
        case "secret.resolved": {
          const session = ensureSession(draft, botId, event.sessionId);
          const { requestId, status, testedOk } = event.resolution;
          const known = session.secretRequests?.find((request) => request.id === requestId);
          if (known) {
            upsertSecretRequest(session, { ...known, status, testedOk, resolvedAt: event.at });
          }
          break;
        }
        default:
          break;
      }
    });
    if (event.type === "secret.resolved" && event.resolution.status === "saved") {
      void refreshSecretConsumers();
    }
    settlePendingPushTarget();
    if (event.type === "run.finished") void loadUsage({ silent: true });
  }

  function connectAppStream(): void {
    if (streamCloser || destroyed) return;
    streamActive = true;
    const close = transport.connectStream(
      () => Object.fromEntries(cursorByBot),
      {
        onEvent: (botId, event) => handleEvent(botId, event),
        onAppEvent: (event) => handleAppEvent(event),
        onStatus: (status) => {
          streamStatus = status;
          if (status === "open") {
            hadOpenStream = true;
            if (pendingPushTarget) void resolvePushTarget(pendingPushTarget);
          }
          updateReconnecting();
        },
      },
    );
    streamCloser = close;
  }

  function flushEarlyEvents(botId: string): void {
    const queued = earlyEventsByBot.get(botId);
    if (!queued) return;
    earlyEventsByBot.delete(botId);
    for (const event of queued) handleEvent(botId, event);
  }

  function upsertBotFromEvent(apiBot: ApiBot): void {
    const existing = state.bots.find((candidate) => candidate.id === apiBot.id);
    if (existing) {
      setState((draft) => {
        const index = draft.bots.findIndex((candidate) => candidate.id === apiBot.id);
        if (index !== -1) {
          draft.bots[index] = mapApiBot(apiBot, draft.bots[index], index);
        }
      });
      return;
    }
    const stable =
      state.bots.length > 0 &&
      state.activeBotId !== "" &&
      state.sessions.some((session) => session.botId === state.activeBotId);
    if (stable) {
      const mapped = mapApiBot(apiBot, undefined, state.bots.length);
      setState((draft) => {
        if (draft.bots.some((candidate) => candidate.id === apiBot.id)) return;
        draft.bots = [...draft.bots, mapped];
      });
      flushEarlyEvents(apiBot.id);
      void refreshBotSessions(apiBot.id);
      return;
    }
    // Onboarding has no active chat yet, and the app view requires a bot with
    // at least one session. Wait for the creator's session instead of briefly
    // rendering a bot with no chat (the same client's REST createBot flow adds
    // both atomically).
    void (async () => {
      for (let attempt = 0; attempt < 6; attempt += 1) {
        if (destroyed || state.bots.some((bot) => bot.id === apiBot.id)) return;
        try {
          const { sessions } = await transport.getSessions(apiBot.id);
          if (destroyed || state.bots.some((bot) => bot.id === apiBot.id)) return;
          if (sessions.length > 0) {
            const mappedSessions = sessions.map((session) =>
              mapApiSession(session, draftFor(session.id)),
            );
            const first = mappedSessions[0]!;
            setState((draft) => {
              if (draft.bots.some((bot) => bot.id === apiBot.id)) return;
              const mapped = mapApiBot(apiBot, undefined, draft.bots.length);
              draft.bots = [...draft.bots, mapped];
              const known = new Set(draft.sessions.map((session) => session.id));
              for (const session of mappedSessions) {
                if (!known.has(session.id)) draft.sessions.push(session);
              }
              draft.activeBotId = apiBot.id;
              draft.openSessionByBot = {
                ...draft.openSessionByBot,
                [apiBot.id]: first.id,
              };
            });
            flushEarlyEvents(apiBot.id);
            void loadHistory(apiBot.id, first.id);
            void loadMemories(apiBot.id);
            return;
          }
        } catch {
          return;
        }
        await new Promise((resolve) => setTimeout(resolve, 250));
      }
    })();
  }

  function removeBotFromEvent(botId: string): void {
    cursorByBot.delete(botId);
    earlyEventsByBot.delete(botId);
    setState((draft) => {
      draft.bots = draft.bots.filter((candidate) => candidate.id !== botId);
      draft.sessions = draft.sessions.filter((session) => session.botId !== botId);
      const open = { ...draft.openSessionByBot };
      delete open[botId];
      draft.openSessionByBot = open;
      delete draft.decks?.[botId];
      delete draft.inboxCounts?.[botId];
      if (draft.activeBotId === botId) {
        draft.activeBotId = draft.bots[0]?.id ?? "";
      }
    });
  }

  function applyMachinesSnapshot(machines: ApiMachine[]): void {
    if (destroyed) return;
    const requestId = ++machineRequestCounter;
    if (requestId < latestAppliedMachineRequest) return;
    latestAppliedMachineRequest = requestId;
    const stamp = now();
    const active = machines.filter((machine) => machine.state !== "revoked");
    setState((draft) => {
      applyMachinesToDraft(draft, active, stamp);
    });
  }

  function applyAppState(event: Extract<ApiAppEvent, { type: "app.state" }>): void {
    if (destroyed) return;
    const nextBotIds = new Set(event.bots.map((bot) => bot.id));
    const hasLoadedSession = state.sessions.some((session) => nextBotIds.has(session.botId));
    if (event.bots.length > 0 && !hasLoadedSession) {
      // Another device created the first bot while this client was away: fetch
      // its sessions before switching from onboarding to the chat view.
      applyMachinesSnapshot(event.machines);
      void (async () => {
        const fetched = await Promise.all(
          event.bots.map(async (bot) => {
            try {
              return (await transport.getSessions(bot.id)).sessions;
            } catch {
              return [];
            }
          }),
        );
        if (destroyed) return;
        applyAppStateWithSessions(event, fetched);
      })();
      return;
    }
    const fetched = event.bots.map(() => [] as ApiSession[]);
    applyAppStateWithSessions(event, fetched);
    applyMachinesSnapshot(event.machines);
  }

  function applyAppStateWithSessions(
    event: Extract<ApiAppEvent, { type: "app.state" }>,
    fetchedSessions: ApiSession[][],
  ): void {
    const previousBotIds = new Set(state.bots.map((bot) => bot.id));
    const nextBots = event.bots.map((apiBot, index) =>
      mapApiBot(
        apiBot,
        state.bots.find((candidate) => candidate.id === apiBot.id),
        index,
      ),
    );
    const nextBotIds = new Set(nextBots.map((bot) => bot.id));
    for (const botId of [...cursorByBot.keys()]) {
      if (!nextBotIds.has(botId)) cursorByBot.delete(botId);
    }
    setState((draft) => {
      draft.bots = nextBots;
      const keptSessions = draft.sessions.filter((session) => nextBotIds.has(session.botId));
      const knownSessions = new Set(keptSessions.map((session) => session.id));
      for (let index = 0; index < event.bots.length; index += 1) {
        for (const apiSession of fetchedSessions[index] ?? []) {
          if (knownSessions.has(apiSession.id)) continue;
          knownSessions.add(apiSession.id);
          keptSessions.push(mapApiSession(apiSession, draftFor(apiSession.id)));
        }
      }
      draft.sessions = keptSessions;
      const open: Record<string, string> = {};
      for (const [botId, sessionId] of Object.entries(draft.openSessionByBot)) {
        if (nextBotIds.has(botId)) open[botId] = sessionId;
      }
      draft.openSessionByBot = open;
      let active = nextBotIds.has(draft.activeBotId) ? draft.activeBotId : "";
      if (!active || !keptSessions.some((session) => session.botId === active)) {
        active =
          nextBots.find((bot) => keptSessions.some((session) => session.botId === bot.id))?.id ??
          nextBots[0]?.id ??
          "";
      }
      draft.activeBotId = active;
      if (active && !open[active]) {
        const top = keptSessions
          .filter((session) => session.botId === active)
          .sort((a, b) => b.lastOpenedAt - a.lastOpenedAt)[0];
        if (top) draft.openSessionByBot = { ...open, [active]: top.id };
      }
    });
    const appliedSessions = state.sessions;
    for (let index = 0; index < event.bots.length; index += 1) {
      const bot = event.bots[index]!;
      flushEarlyEvents(bot.id);
      if (previousBotIds.has(bot.id)) continue;
      const firstSession = appliedSessions
        .filter((session) => session.botId === bot.id)
        .sort((a, b) => b.lastOpenedAt - a.lastOpenedAt)[0];
      if (firstSession) {
        void loadHistory(bot.id, firstSession.id);
      } else {
        void refreshBotSessions(bot.id);
      }
    }
    if (state.activeBotId && !previousBotIds.has(state.activeBotId)) {
      void loadMemories(state.activeBotId);
    }
  }
  function handleAppEvent(event: ApiAppEvent): void {
    if (destroyed) return;
    switch (event.type) {
      case "app.state":
        applyAppState(event);
        deck.onAppState(event.at, event.inboxCounts);
        // A reconnect may have missed a passkey change.
        void loadPasskeys();
        return;
      case "inbox.changed":
        deck.onInboxChanged(event.botId, event.pending);
        return;
      case "passkeys.changed":
        void loadPasskeys();
        if (devicesLoaded) void loadDevices();
        return;
      case "machine.status":
      case "machines.changed":
        scheduleMachinesReload();
        return;
      case "screen.lease":
        setState((draft) => {
          const machine = draft.machines.find((candidate) => candidate.id === event.machineId);
          if (machine) machine.screenLease = event.holder;
        });
        return;
      case "bot.created":
        upsertBotFromEvent(event.bot);
        return;
      case "bot.deleted":
        removeBotFromEvent(event.botId);
        return;
    }
  }

  async function loadConnectionsIntoState(): Promise<{
    cloud: Record<CloudConnectionId, ModelConnection>;
    aiGateway: { available: boolean; notice?: string; defaultGatewayId?: string };
  }> {
    const result = await transport.getConnections();
    const cloud = defaultCloud();
    for (const connection of result.connections) {
      const mapped = mapConnection(connection);
      cloud[mapped.id] = mapped;
    }
    const capability = result.capabilities?.ai_gateway;
    // Older Workers omit capabilities; do not disable a working connection.
    const aiGateway =
      capability && typeof capability.available === "boolean"
        ? {
            available: capability.available,
            ...(capability.notice ? { notice: capability.notice } : {}),
            ...(capability.defaultGatewayId
              ? { defaultGatewayId: capability.defaultGatewayId }
              : {}),
          }
        : { available: true, defaultGatewayId: "default" };
    return { cloud, aiGateway };
  }

  /**
   * The bot's pending approvals, or null when the list could not be fetched.
   * Null is not the same as an empty list: on failure the caller keeps the
   * approvals it already knows instead of clearing every waiting mark.
   */
  async function fetchPendingApprovals(
    botIds: readonly string[],
  ): Promise<Map<string, ApiApproval[] | null>> {
    const results = await Promise.all(
      botIds.map(async (botId) => {
        try {
          const { approvals } = await transport.listApprovals(botId, "pending");
          return [botId, approvals] as const;
        } catch {
          // An older Worker without the approvals list must not stop boot; the
          // open chat still gets its approvals from history and live events.
          return [botId, null] as const;
        }
      }),
    );
    return new Map(results);
  }

  function removePushParamsFromUrl(): void {
    if (typeof window === "undefined") return;
    try {
      const url = new URL(window.location.href);
      for (const key of ["bot", "session", "approval"]) url.searchParams.delete(key);
      window.history.replaceState({}, "", `${url.pathname}${url.search}${url.hash}`);
    } catch {
      // The app still lands on the approval for this visit.
    }
  }

  function knownPushTarget(target: PushTarget): Session | null {
    if (!state.bots.some((candidate) => candidate.id === target.botId)) return null;
    return (
      state.sessions.find(
        (candidate) =>
          candidate.id === target.sessionId && candidate.botId === target.botId,
      ) ?? null
    );
  }

  function openPushTarget(target: PushTarget, session: Session): void {
    pendingPushTarget = null;
    setState((draft) => {
      draft.activeBotId = target.botId;
      draft.openSessionByBot[target.botId] = target.sessionId;
      draft.deckOpen = false;
      draft.modalStack = [];
      draft.focusApprovalId = target.approvalId ?? null;
      const item = draft.sessions.find((candidate) => candidate.id === target.sessionId);
      if (item) item.lastOpenedAt = now();
    });
    if (!session.loaded) void loadHistory(target.botId, target.sessionId);
    removePushParamsFromUrl();
  }

  /**
   * Fetches one bot's sessions for a notification target. "unavailable" means
   * the app is offline or signed out, so the target stays pending.
   */
  async function fetchPushTargetSessions(
    target: PushTarget,
  ): Promise<"found" | "missing" | "unavailable"> {
    try {
      const { sessions } = await transport.getSessions(target.botId);
      setState((draft) => {
        for (const apiSession of sessions) {
          const existing = draft.sessions.find(
            (candidate) =>
              candidate.id === apiSession.id && candidate.botId === target.botId,
          );
          if (existing) {
            existing.title = apiSession.title;
            existing.lastOpenedAt = apiSession.lastOpenedAt;
            continue;
          }
          draft.sessions.push({
            ...mapApiSession(apiSession, draftFor(apiSession.id)),
            loaded: false,
          });
        }
      });
      return sessions.some((session) => session.id === target.sessionId)
        ? "found"
        : "missing";
    } catch (error) {
      if (handleAuthError(error)) return "unavailable";
      return "unavailable";
    }
  }

  async function resolvePushTarget(target: PushTarget): Promise<void> {
    if (destroyed) return;
    const known = knownPushTarget(target);
    if (known) {
      openPushTarget(target, known);
      return;
    }
    pendingPushTarget = target;
    if (pushTargetResolving) return;
    pushTargetResolving = true;
    try {
      if (!state.bots.some((candidate) => candidate.id === target.botId)) {
        await refresh();
      }
      if (destroyed) return;
      const afterRefresh = knownPushTarget(target);
      if (afterRefresh) {
        openPushTarget(target, afterRefresh);
        return;
      }
      if (state.auth !== "ready") return;
      if (!state.bots.some((candidate) => candidate.id === target.botId)) {
        pendingPushTarget = null;
        removePushParamsFromUrl();
        updateToast("That chat is no longer available.");
        return;
      }
      const outcome = await fetchPushTargetSessions(target);
      if (destroyed) return;
      const afterFetch = knownPushTarget(target);
      if (afterFetch) {
        openPushTarget(target, afterFetch);
        return;
      }
      if (outcome === "missing") {
        pendingPushTarget = null;
        removePushParamsFromUrl();
        updateToast("That chat is no longer available.");
      }
      // "unavailable" keeps the target; online/reconnect/event handling retries.
    } finally {
      pushTargetResolving = false;
    }
  }

  /** Opens a notification target, fetching a bot or chat the window does not know. */
  function applyPushTarget(target: PushTarget): void {
    void resolvePushTarget(target);
  }

  function settlePendingPushTarget(): void {
    if (!pendingPushTarget) return;
    if (!knownPushTarget(pendingPushTarget)) return;
    void resolvePushTarget(pendingPushTarget);
  }

  function applyPendingPushNavigation(): void {
    if (typeof window === "undefined") return;
    const fromUrl = readPushTargetFromSearch(window.location.search);
    if (fromUrl) {
      applyPushTarget(fromUrl);
      return;
    }
    if (pendingPushTarget) applyPushTarget(pendingPushTarget);
  }

  async function loadPushConfig(): Promise<void> {
    try {
      const endpoint = await currentBrowserPushEndpoint();
      const config = await transport.getPushConfig(endpoint);
      setState((draft) => {
        draft.push = config;
      });
    } catch {
      setState((draft) => {
        draft.push = {
          available: false,
          publicKey: null,
          deviceSubscriptions: 0,
          deviceSubscribed: false,
          subscriptions: 0,
          runNotifications: true,
        };
      });
    }
  }

  async function enablePushNotifications(): Promise<string | null> {
    let config = state.push ?? null;
    if (!config) {
      try {
        config = await transport.getPushConfig();
        setState((draft) => {
          draft.push = config;
        });
      } catch {
        return "Could not reach notifications on this server.";
      }
    }
    if (!config.available || !config.publicKey) {
      return "Notifications are not configured on this server.";
    }
    const subscribed = await subscribeBrowserPush(config.publicKey);
    if ("error" in subscribed) return subscribed.error;
    try {
      const saved = await transport.savePushSubscription(subscribed.subscription);
      setState((draft) => {
        draft.push = saved;
      });
      return null;
    } catch (error) {
      await unsubscribeBrowserPush();
      if (handleAuthError(error)) return "Sign in again to turn on notifications.";
      return error instanceof Error ? error.message : "Could not turn on notifications.";
    }
  }

  async function disablePushNotifications(): Promise<string | null> {
    const endpoint = await currentBrowserPushEndpoint();
    try {
      const saved = await transport.deletePushSubscription(endpoint);
      await unsubscribeBrowserPush();
      setState((draft) => {
        draft.push = saved;
      });
      return null;
    } catch (error) {
      if (handleAuthError(error)) return "Sign in again to turn off notifications.";
      return error instanceof Error ? error.message : "Could not turn off notifications.";
    }
  }

  async function sendTestPushNotification(): Promise<string | null> {
    try {
      const result = await transport.sendTestPush();
      if (result.sent > 0) return null;
      if (result.failed > 0) {
        // A rejected key removes the subscription on the Hub; show Off.
        await loadPushConfig();
        return "The push service did not accept the test notification.";
      }
      return "Turn on notifications for this device first.";
    } catch (error) {
      if (handleAuthError(error)) return "Sign in again to send a test notification.";
      return error instanceof Error ? error.message : "Could not send a test notification.";
    }
  }

  async function saveBotLimits(
    botId: string,
    patch: {
      maxTurns?: number | null;
      runTokenLimit?: number | null;
      runMoneyLimitUsd?: number | null;
      routineCaps?: boolean;
    },
  ): Promise<string | null> {
    try {
      await transport.updateBot(botId, patch);
      setState((draft) => {
        const bot = draft.bots.find((candidate) => candidate.id === botId);
        if (!bot) return;
        if (patch.maxTurns !== undefined) bot.maxTurns = patch.maxTurns;
        if (patch.runTokenLimit !== undefined) bot.runTokenLimit = patch.runTokenLimit;
        if (patch.runMoneyLimitUsd !== undefined) {
          bot.runMoneyLimitUsd = patch.runMoneyLimitUsd;
        }
        if (patch.routineCaps !== undefined) bot.routineCaps = patch.routineCaps;
      });
      return null;
    } catch (error) {
      if (handleAuthError(error)) return "Sign in again to save the limits.";
      return error instanceof Error ? error.message : "Could not save the limits.";
    }
  }

  async function saveRunNotifications(enabled: boolean): Promise<string | null> {
    try {
      const endpoint = await currentBrowserPushEndpoint();
      const config = await transport.setRunNotifications(enabled, endpoint);
      setState((draft) => {
        draft.push = config;
      });
      return null;
    } catch (error) {
      if (handleAuthError(error)) return "Sign in again to change notifications.";
      return error instanceof Error
        ? error.message
        : "Could not change notification settings.";
    }
  }

  function sendSessionPresence(botId: string, sessionId: string, viewing: boolean): void {
    if (destroyed) return;
    void transport.setSessionPresence(botId, sessionId, viewing).catch(() => undefined);
  }

  async function refresh(): Promise<void> {
    if (destroyed) return;
    setState((draft) => {
      draft.auth = draft.auth === "ready" ? "ready" : "loading";
      draft.bootError = null;
    });
    try {
      const { bots: apiBots } = await transport.getBots();
      const passkeysLoaded = loadPasskeys();
      const machinesRequestId = ++machineRequestCounter;
      const [connectionsResult, machinesResult] = await Promise.allSettled([
        loadConnectionsIntoState(),
        transport.getMachines(),
      ]);
      let cloud = defaultCloud();
      let aiGateway: { available: boolean; notice?: string; defaultGatewayId?: string } = {
        available: true,
        defaultGatewayId: "default",
      };
      if (connectionsResult.status === "fulfilled") {
        cloud = connectionsResult.value.cloud;
        aiGateway = connectionsResult.value.aiGateway;
      } else if (handleAuthError(connectionsResult.reason)) {
        return;
      }
      let machines: Machine[] = structuredClone(state.machines);
      let machinesAvailable = state.machinesAvailable ?? false;
      if (machinesResult.status === "fulfilled") {
        if (machinesRequestId >= latestAppliedMachineRequest) {
          latestAppliedMachineRequest = machinesRequestId;
          machinesAvailable = true;
          const stamp = now();
          machines = machinesResult.value.machines
            .filter((machine) => machine.state !== "revoked")
            .map((machine) => mapApiMachine(machine, stamp));
        }
      } else if (machinesResult.reason instanceof LiveApiError && machinesResult.reason.status === 404) {
        if (machinesRequestId >= latestAppliedMachineRequest) {
          latestAppliedMachineRequest = machinesRequestId;
          machines = [];
          machinesAvailable = false;
        }
      } else if (handleAuthError(machinesResult.reason)) {
        return;
      }

      // Before anything opens: this device may have to add or check a passkey.
      await passkeysLoaded;
      if (state.auth === "signin") return;

      if (apiBots.length === 0) {
        closeStreams();
        cursorByBot.clear();
        includedSeqBySession.clear();
        setState((draft) => {
          draft.cloud = cloud;
          draft.aiGateway = aiGateway;
          draft.machines = machines;
          draft.machinesAvailable = machinesAvailable;
          draft.memoriesAvailable = false;
          draft.bots = [];
          draft.sessions = [];
          draft.activeBotId = "";
          draft.openSessionByBot = {};
          draft.auth = "ready";
          draft.pairing = null;
        });
        connectAppStream();
        return;
      }

      const details = await Promise.all(
        apiBots.map(async (bot) => {
          const [detail, sessions] = await Promise.all([
            transport.getBot(bot.id),
            transport.getSessions(bot.id),
          ]);
          return { detail: detail.bot, sessions: sessions.sessions };
        }),
      );

      const nextBots = details.map((entry, index) =>
        mapApiBot(entry.detail, state.bots.find((candidate) => candidate.id === entry.detail.id), index),
      );
      const nextSessions: Session[] = [];
      const openSessionByBot: Record<string, string> = {};
      const historyRequests: Array<{ botId: string; sessionId: string }> = [];
      for (const entry of details) {
        const existingSessions = new Map(
          state.sessions
            .filter((session) => session.botId === entry.detail.id)
            .map((session) => [session.id, session]),
        );
        const sorted = entry.sessions
          .slice()
          .sort((a, b) => b.lastOpenedAt - a.lastOpenedAt);
        for (const apiSession of sorted) {
          const existing = existingSessions.get(apiSession.id);
          const mapped = mapApiSession(apiSession, draftFor(apiSession.id), existing);
          mapped.loaded = false;
          nextSessions.push(mapped);
        }
        const preferred = state.openSessionByBot[entry.detail.id];
        const chosen = sorted.find((session) => session.id === preferred) ?? sorted[0];
        if (chosen) {
          openSessionByBot[entry.detail.id] = chosen.id;
          historyRequests.push({ botId: entry.detail.id, sessionId: chosen.id });
        }
      }

      const histories = await Promise.all(
        historyRequests.map(async (request) => {
          const history = await transport.getHistory(request.botId, request.sessionId);
          return { ...request, history };
        }),
      );

      // Read the pending list after the histories above. The histories carry
      // the event sequence this refresh resumes from, so an approval answered
      // between the two reads is either absent from this list (and clears the
      // stale mark) or its resolved event is replayed by the new stream.
      const pendingByBot = await fetchPendingApprovals(apiBots.map((bot) => bot.id));

      let activeBotId = nextBots.some((bot) => bot.id === state.activeBotId)
        ? state.activeBotId
        : nextBots[0]!.id;

      const nextState: AppState = {
        ...structuredClone(state),
        bots: nextBots,
        sessions: nextSessions,
        cloud,
        aiGateway,
        machines,
        machinesAvailable,
        activeBotId,
        openSessionByBot,
        auth: "ready",
        bootError: null,
      };
      cursorByBot.clear();
      includedSeqBySession.clear();
      // The bot detail lists every active run, so chats that are not open
      // still know their own run is working. Open histories then confirm it.
      {
        const draft = structuredClone(nextState);
        for (const entry of details) {
          applyActiveRunsToDraft(draft, entry.detail.id, entry.detail.activeRuns ?? []);
        }
        nextState.bots = draft.bots;
        nextState.sessions = draft.sessions;
      }
      for (const { botId, history } of histories) {
        // Build against a temporary state so the shared reducer stays consistent.
        const draft = structuredClone(nextState);
        applyHistoryToDraft(draft, botId, history, { initial: true });
        nextState.bots = draft.bots;
        nextState.sessions = draft.sessions;
      }
      // A session that is not open has no history yet, so the bot's pending
      // list is the truth for it. Drop local pending entries the list no
      // longer has, and add the pending entries it does have.
      for (const [botId, approvals] of pendingByBot) {
        if (approvals === null) continue;
        reconcilePendingApprovals(nextState, botId, approvals);
      }
      activeBotId = nextState.activeBotId;
      closeStreams();
      state = nextState;
      connectAppStream();
      emitChange();
      deck.reloadAll();

      await loadMemories(activeBotId);
      await loadConnectors();
      applySignInReturn();
      applyPendingPushNavigation();
      void loadRoutines();
      void loadUsage({ silent: true });
    } catch (error) {
      if (handleAuthError(error)) return;
      const message =
        error instanceof LiveApiError
          ? error.message
          : "Could not reach tinybots. Check your connection and try again.";
      setState((draft) => {
        draft.auth = "error";
        draft.bootError = message;
      });
    }
  }

  async function loadHistory(botId: string, sessionId: string): Promise<void> {
    try {
      const history = await transport.getHistory(botId, sessionId);
      setState((draft) => {
        applyHistoryToDraft(draft, botId, history);
      });
    } catch (error) {
      if (handleAuthError(error)) return;
      updateToast(error instanceof Error ? error.message : "Could not load this chat.");
    }
  }

  async function loadMemories(botId?: string): Promise<void> {
    const targetBotId = botId ?? state.activeBotId;
    if (!targetBotId) {
      setState((draft) => {
        draft.memories = [];
        draft.memoriesAvailable = false;
      });
      return;
    }
    try {
      const { memories } = await transport.getMemories(targetBotId);
      setState((draft) => {
        draft.memoriesAvailable = true;
        const deleted = draft.memories.filter((memory) => memory.deleted);
        const active = memories.map(mapApiMemory);
        const merged = active.slice();
        for (const forgotten of deleted) {
          if (!merged.some((memory) => memory.id === forgotten.id)) merged.push(forgotten);
        }
        draft.memories = merged;
      });
    } catch (error) {
      if (error instanceof LiveApiError && error.status === 404) {
        setState((draft) => {
          draft.memoriesAvailable = false;
          draft.memories = [];
        });
        return;
      }
      if (handleAuthError(error)) return;
    }
  }

  function applyMachinesToDraft(
    draft: AppState,
    active: ApiMachine[],
    stamp: number,
  ): void {
    draft.machinesAvailable = true;
    draft.machines = active.map((machine) => mapApiMachine(machine, stamp));
    const pairing = draft.pairing;
    if (!pairing || pairing.connectedMachine) return;
    if (pairing.pairingId) {
      const matched = active.find((machine) => machine.pairingId === pairing.pairingId);
      if (matched) {
        draft.pairing = matched.online
          ? {
              ...pairing,
              connectedMachine: { id: matched.id, name: matched.name },
              pendingMachine: null,
            }
          : {
              ...pairing,
              pendingMachine: { id: matched.id, name: matched.name },
            };
      } else if (pairing.pendingMachine) {
        draft.pairing = { ...pairing, pendingMachine: null };
      }
      return;
    }
    // Fallback for a Hub that did not return a pairingId. Track one
    // candidate after the baseline so another machine cannot hijack it.
    if (pairing.pendingMachine) {
      const tracked = active.find((machine) => machine.id === pairing.pendingMachine!.id);
      if (!tracked) {
        draft.pairing = { ...pairing, pendingMachine: null };
      } else if (tracked.online) {
        draft.pairing = {
          ...pairing,
          connectedMachine: { id: tracked.id, name: tracked.name },
          pendingMachine: null,
        };
      } else if (tracked.name !== pairing.pendingMachine.name) {
        draft.pairing = {
          ...pairing,
          pendingMachine: { id: tracked.id, name: tracked.name },
        };
      }
      return;
    }
    const known = new Set(pairing.knownMachineIds ?? []);
    const pairingCreatedAt = pairing.expiresAt - PAIRING_CODE_TTL_MS;
    const fresh = active.filter(
      (machine) => !known.has(machine.id) && machine.createdAt >= pairingCreatedAt,
    );
    if (fresh.length === 0) return;
    const candidate = fresh.find((machine) => machine.online) ?? fresh[0]!;
    draft.pairing = candidate.online
      ? {
          ...pairing,
          connectedMachine: { id: candidate.id, name: candidate.name },
          pendingMachine: null,
        }
      : {
          ...pairing,
          pendingMachine: { id: candidate.id, name: candidate.name },
        };
  }

  async function loadMachines(): Promise<void> {
    if (destroyed) return;
    const requestId = ++machineRequestCounter;
    try {
      const result = await transport.getMachines();
      if (destroyed || requestId < latestAppliedMachineRequest) return;
      latestAppliedMachineRequest = requestId;
      const stamp = now();
      const active = result.machines.filter((machine) => machine.state !== "revoked");
      setState((draft) => {
        applyMachinesToDraft(draft, active, stamp);
      });
    } catch (error) {
      if (destroyed) return;
      if (handleAuthError(error)) return;
      if (requestId < latestAppliedMachineRequest) return;
      if (error instanceof LiveApiError && error.status === 404) {
        latestAppliedMachineRequest = requestId;
        setState((draft) => {
          draft.machinesAvailable = false;
          draft.machines = [];
          draft.pairing = null;
        });
        return;
      }
      updateToast(error instanceof Error ? error.message : "Could not load computers.");
    }
  }

  let devicesLoaded = false;
  async function loadDevices(): Promise<boolean> {
    try {
      const result = await transport.getDevices();
      devicesLoaded = true;
      setState((draft) => {
        draft.devices = result.devices.map(mapLiveDevice);
      });
      return true;
    } catch (error) {
      if (handleAuthError(error)) return false;
      updateToast(error instanceof Error ? error.message : "Could not load devices.");
      return false;
    }
  }

  let passkeyRequestCounter = 0;
  /** The owner left the step; a later reload must not bring it back. */
  let passkeyStepClosed = false;

  async function loadPasskeys(): Promise<boolean> {
    const requestId = ++passkeyRequestCounter;
    const askedAt = Date.now();
    try {
      const result = await transport.listPasskeys();
      // A newer read is on its way, and this one may miss the latest change.
      if (requestId !== passkeyRequestCounter) return true;
      if (result.requirePasskey === false) dropApprovalKey();
      else matchApprovalKey(result.device ?? null, askedAt);
      setState((draft) => {
        draft.passkeys = result.passkeys.map(mapLivePasskey);
        draft.approvalDevice = result.device ?? null;
        draft.requirePasskey = result.requirePasskey ?? true;
        draft.passkeyNotices = result.notices ?? [];
        // Keep "Passkey added" on screen until the owner moves on.
        if (draft.passkeyStep !== "added" && draft.passkeyStep !== "checked") {
          const step = result.step ?? null;
          // Without any passkey there is no way around the step.
          draft.passkeyStep = passkeyStepClosed && step !== "add" ? null : step;
        }
      });
      return true;
    } catch (error) {
      if (handleAuthError(error)) return false;
      // Leave the list unknown so the app does not imply there are no passkeys.
      return false;
    }
  }

  async function loadPasskeyStatus(): Promise<void> {
    setState((draft) => {
      draft.passkeyAvailable = null;
      draft.passkeyCheckFailed = false;
    });
    try {
      const result = await transport.passkeyAvailable();
      setState((draft) => {
        draft.passkeyAvailable = result.available;
        draft.passkeyCheckFailed = false;
      });
    } catch {
      setState((draft) => {
        draft.passkeyAvailable = null;
        draft.passkeyCheckFailed = true;
      });
    }
  }

  /** A made passkey waiting for one the owner already has to say yes. */
  let pendingPasskeyConfirm: PasskeyPromptOptions | null = null;

  function passkeyAdded(passkey: LivePasskey): void {
    pendingPasskeyConfirm = null;
    setState((draft) => {
      const existing = draft.passkeys ?? [];
      draft.passkeys = [
        ...existing.filter((candidate) => candidate.id !== passkey.id),
        mapLivePasskey(passkey),
      ];
      if (draft.passkeyStep) draft.passkeyStep = "added";
    });
    // Refresh device approval settings right away so pairing/changes right
    // after onboarding know the new passkey and window setting immediately.
    void loadPasskeys();
  }

  let pairingInFlight = false;

  /**
   * Runs one access-widening request with a passkey answer or single-use
   * delegation signature. If the Hub reports no passkey exists yet, reloads
   * passkey state so the app leads straight to "Add your passkey".
   */
  async function withAccessProof<T>(
    change: Record<string, unknown>,
    send: (proof?: import("@tinybots/protocol").ApiAccessChangeProof) => Promise<T>,
  ): Promise<T> {
    try {
      return await runAccessChange({
        transport,
        change,
        device: () => state.approvalDevice ?? null,
        requirePasskey: () => state.requirePasskey !== false,
        reloadDevice: loadPasskeys,
        prompt: authenticateWithPasskey,
        send,
      });
    } catch (error) {
      if (error instanceof LiveApiError && error.code === "no_passkey") {
        void loadPasskeys();
      }
      throw error;
    }
  }

  function accessChangeErrorMessage(error: unknown, fallback: string): string {
    if (error instanceof LiveApiError && error.code === "no_passkey") {
      return "Add your passkey first to change this setting.";
    }
    if (error instanceof LiveApiError && error.code === "passkey_step_required") {
      return "Check your passkey on this device first.";
    }
    if (error instanceof LiveApiError) {
      if (
        error.code === "passkey_proof_invalid" ||
        error.code === "passkey_proof_required" ||
        error.code === "approval_delegation_invalid" ||
        error.code === "approval_window_invalid"
      ) {
        return passkeyCheckMessage(error, "Nothing changed.");
      }
      if (error.code === "passkey_unavailable") {
        return "Passkeys don’t work on this address. Open tinybots on its usual one.";
      }
    }
    return error instanceof Error ? error.message : fallback;
  }

  function connectorPatchMayWiden(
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
  ): boolean {
    const current = (state.connectors ?? []).find((candidate) => candidate.id === connectorId);
    if (!current) return true;
    if (patch.url !== undefined && patch.url.trim() !== current.url) return true;
    if (patch.authKind !== undefined && patch.authKind !== current.authKind) return true;
    if (
      patch.headerName !== undefined &&
      (patch.authKind ?? current.authKind) === "header" &&
      patch.headerName.trim() !== (current.headerName ?? "")
    ) {
      return true;
    }
    if (patch.token !== undefined && patch.token.trim() !== "") return true;
    if (patch.headerValue !== undefined && patch.headerValue !== "") return true;
    if (patch.enableBotId !== undefined) {
      const enabled = current.bots.find((entry) => entry.botId === patch.enableBotId)?.enabled;
      if (!enabled) return true;
    }
    return false;
  }

  async function addPasskey(name: string): Promise<PasskeyAddResult> {
    pendingPasskeyConfirm = null;
    if (!browserSupportsWebAuthn()) {
      return {
        status: "failed",
        message:
          "This browser can’t add a passkey. Use a browser that supports passkeys or a security key.",
      };
    }
    try {
      const { options } = await transport.beginPasskeyRegistration(name);
      const response = await registerWithPasskey(options);
      const result = await transport.finishPasskeyRegistration(response, name);
      if ("confirm" in result) {
        // A browser wants one tap per prompt, so the second one waits for it.
        pendingPasskeyConfirm = result.confirm;
        return { status: "confirm" };
      }
      passkeyAdded(result.passkey);
      return { status: "added" };
    } catch (error) {
      handleAuthError(error);
      return { status: "failed", message: passkeyRegistrationMessage(error) };
    }
  }

  async function confirmPasskey(): Promise<PasskeyAddResult> {
    const options = pendingPasskeyConfirm;
    if (!options) {
      return { status: "failed", message: "That took too long. Add the passkey again." };
    }
    try {
      const response = await authenticateWithPasskey(options);
      // The Hub takes each answer once, so a refused one means starting over.
      pendingPasskeyConfirm = null;
      const result = await transport.applyPasskeyChange({ kind: "add" }, response);
      if (result.passkey) passkeyAdded(result.passkey);
      return { status: "added" };
    } catch (error) {
      handleAuthError(error);
      if (pendingPasskeyConfirm) {
        return {
          status: "confirm",
          message: passkeyCheckMessage(error, "The new passkey is not saved yet."),
        };
      }
      return {
        status: "failed",
        message: "That passkey check didn’t work or took too long. Add the passkey again.",
      };
    }
  }

  /** A fresh passkey answer for exactly this change. */
  async function answerFor(change: Exclude<LivePasskeyChange, { kind: "add" }>) {
    const { options } = await transport.beginPasskeyChange(change);
    return authenticateWithPasskey(options);
  }

  async function changePasskeySetting(
    change:
      | { kind: "check" }
      | { kind: "approval-window"; minutes: ApprovalWindowMinutes }
      | { kind: "approval-window"; window: typeof APPROVAL_WINDOW_SESSION },
  ): Promise<string | null> {
    try {
      const result = await transport.applyPasskeyChange(change, await answerFor(change));
      if (change.kind === "approval-window") dropApprovalKey();
      setState((draft) => {
        draft.approvalDevice = result.device;
        if (change.kind === "check" && draft.passkeyStep) draft.passkeyStep = "checked";
      });
      if (change.kind === "approval-window") void loadDevices();
      return null;
    } catch (error) {
      handleAuthError(error);
      return passkeyCheckMessage(error, "Nothing changed.");
    }
  }

  async function removePasskey(
    passkeyId: string,
    knownUsedBy?: string[],
  ): Promise<PasskeyRemovalResult> {
    try {
      const response = await answerFor({
        kind: "remove",
        passkeyIds: [passkeyId],
        targetDeviceId: null,
      });
      await transport.deletePasskey(passkeyId, knownUsedBy, response);
      dropApprovalKey();
      setState((draft) => {
        draft.passkeys = (draft.passkeys ?? []).filter((passkey) => passkey.id !== passkeyId);
      });
      return { ok: true, conflict: false };
    } catch (error) {
      return removalFailure(error);
    }
  }

  /** Undoes a notice as it was shown: anything the owner did not see is refused. */
  async function undoPasskeyNotice(notice: ApiPasskeyNotice): Promise<string | null> {
    const noticeId = notice.id;
    try {
      const change: LivePasskeyChange = {
        kind: "undo",
        noticeId,
        passkeyIds: notice.undoes?.passkeys.map(({ id }) => id) ?? [],
        deviceIds: notice.undoes?.devices.map(({ id }) => id) ?? [],
      };
      const result = await transport.applyPasskeyChange(change, await answerFor(change));
      dropApprovalKey();
      if (result.signedOut) {
        endSession();
        return null;
      }
      hidePasskeyNotice(noticeId);
      await loadPasskeys();
      return null;
    } catch (error) {
      if (handleAuthError(error)) return null;
      // Another device may have been faster; show what is true now.
      if (error instanceof LiveApiError) void loadPasskeys();
      const message = passkeyCheckMessage(error, "Nothing changed.");
      return wasCancelled(error)
        ? `${message} Undo needs one of your other passkeys. Lost them all? On the computer you deploy from, run ${RESET_PASSKEYS_COMMAND}`
        : message;
    }
  }

  function hidePasskeyNotice(noticeId: string): void {
    setState((draft) => {
      draft.passkeyNotices = (draft.passkeyNotices ?? []).filter(({ id }) => id !== noticeId);
    });
  }

  async function dismissPasskeyNotice(noticeId: string): Promise<void> {
    try {
      await transport.dismissPasskeyNotice(noticeId);
      hidePasskeyNotice(noticeId);
    } catch (error) {
      if (handleAuthError(error)) return;
      updateToast("Could not dismiss that notice.");
    }
  }

  function removalFailure(error: unknown): PasskeyRemovalResult {
    if (error instanceof LiveApiError && error.code === "device_passkeys_changed") {
      return { ok: false, conflict: true };
    }
    if (handleAuthError(error)) return { ok: false, conflict: false };
    const passkeyProblem = !(error instanceof LiveApiError) || error.code.includes("passkey");
    return {
      ok: false,
      conflict: false,
      ...(passkeyProblem ? { message: passkeyCheckMessage(error, "Nothing was removed.") } : {}),
    };
  }

  /**
   * Adds the passkey check a sign-out needs. Leaving on your own needs none,
   * unless passkeys go too; signing out another device always needs one.
   */
  async function withRemovalAnswer(
    deviceId: string | undefined,
    current: boolean,
    choice?: LiveDeviceRemovalChoice,
  ): Promise<LiveDeviceRemovalChoice | undefined> {
    const passkeyIds = choice?.passkeys === "remove" ? (choice.passkeyIds ?? []) : [];
    if (!deviceId || (current && passkeyIds.length === 0)) return choice;
    const response = await answerFor(
      choice?.passkeys === "remove"
        ? { kind: "remove", passkeyIds, targetDeviceId: deviceId }
        : { kind: "sign-out", deviceIds: [deviceId] },
    );
    return { ...choice, response };
  }

  async function removeDevice(
    deviceId: string,
    choice?: LiveDeviceRemovalChoice,
  ): Promise<DeviceRemovalResult> {
    const current = state.devices?.find((device) => device.id === deviceId)?.current === true;
    try {
      const result = await transport.revokeDevice(
        deviceId,
        await withRemovalAnswer(deviceId, current, choice),
      );
      const removed = new Set(choice?.passkeys === "remove" ? (choice.passkeyIds ?? []) : []);
      if (current || removed.size > 0) dropApprovalKey();
      if (current) {
        closeStreams();
        forgetPasskeyState();
        setState((draft) => {
          draft.auth = "signin";
          draft.bots = [];
          draft.sessions = [];
          draft.devices = [];
          draft.passkeys = [];
          draft.modalStack = [];
        });
        return { ok: true, conflict: false, signedOut: true };
      }
      setState((draft) => {
        draft.devices = (draft.devices ?? []).map((device) =>
          device.id === deviceId ? { ...device, ...mapLiveDevice(result.device) } : device,
        );
        draft.passkeys = (draft.passkeys ?? []).filter(
          (passkey) => !removed.has(passkey.id),
        );
      });
      return { ok: true, conflict: false, signedOut: false };
    } catch (error) {
      return { ...removalFailure(error), signedOut: false };
    }
  }

  async function logout(choice?: LiveDeviceRemovalChoice): Promise<LogoutResult> {
    try {
      const self = state.devices?.find((device) => device.current)?.id;
      await transport.logout(await withRemovalAnswer(self, true, choice));
    } catch (error) {
      const failure = removalFailure(error);
      if (!failure.conflict && !failure.message) updateToast("Could not sign out.");
      return failure;
    }
    endSession();
    return { ok: true, conflict: false };
  }

  /** Clears everything a signed-out browser should not show. */
  function endSession(): void {
    closeStreams();
    forgetPasskeyState();
    cursorByBot.clear();
    includedSeqBySession.clear();
    finishedRunIds.clear();
    setState((draft) => {
      draft.auth = "signin";
      draft.bots = [];
      draft.sessions = [];
      draft.machines = [];
      draft.memories = [];
      draft.devices = [];
      draft.invite = null;
      draft.connectors = undefined;
      draft.cloud = defaultCloud();
      draft.activeBotId = "";
      draft.openSessionByBot = {};
      draft.modalStack = [];
      draft.pairing = null;
      delete draft.deckOpen;
      delete draft.deckDrafts;
      delete draft.decks;
      delete draft.inboxCounts;
      draft.routines = [];
      draft.cancelledTasks = [];
    });
  }

  async function signInWithPasskey(): Promise<string | null> {
    if (!browserSupportsWebAuthn()) {
      return "This browser can’t use passkeys. Use your setup or invite link below, or open tinybots in a browser that supports passkeys or a security key.";
    }
    try {
      const { options } = await transport.beginPasskeySignIn();
      const response = await authenticateWithPasskey(options);
      await transport.finishPasskeySignIn(response, passkeyDeviceLabel());
      setState((draft) => {
        draft.auth = "loading";
        draft.bootError = null;
      });
      await refresh();
      return null;
    } catch (error) {
      if (handleAuthError(error)) return passkeySignInMessage(error);
      return passkeySignInMessage(error);
    }
  }

  async function loadConnectors(): Promise<void> {
    try {
      const result = await transport.getConnectors();
      setState((draft) => {
        draft.connectors = result.connectors;
      });
    } catch (error) {
      if (handleAuthError(error)) return;
      if (error instanceof LiveApiError && error.status === 404) {
        setState((draft) => {
          draft.connectors = [];
        });
        return;
      }
      updateToast(error instanceof Error ? error.message : "Could not load connectors.");
    }
  }

  async function loadSecrets(): Promise<void> {
    try {
      const secrets = await transport.getSecrets();
      setState((draft) => {
        draft.secrets = secrets;
      });
    } catch (error) {
      if (handleAuthError(error)) return;
      if (error instanceof LiveApiError && error.status === 404) {
        setState((draft) => {
          draft.secrets = { secrets: [], requests: [] };
        });
        return;
      }
      updateToast(error instanceof Error ? error.message : "Could not load secrets.");
    }
  }

  /** A saved secret changes a connector or a model connection; show it everywhere. */
  async function refreshSecretConsumers(): Promise<void> {
    if (state.secrets) void loadSecrets();
    try {
      const [{ connectors }, connections] = await Promise.all([
        transport.getConnectors(),
        loadConnectionsIntoState(),
      ]);
      setState((draft) => {
        draft.connectors = connectors;
        draft.cloud = connections.cloud;
        draft.aiGateway = connections.aiGateway;
      });
    } catch (error) {
      // The secret is saved; the next refresh shows the rest.
      handleAuthError(error);
    }
  }

  function applySecretRequest(request: ApiSecretRequest): void {
    setState((draft) => {
      const session = draft.sessions.find((candidate) => candidate.id === request.sessionId);
      if (session) upsertSecretRequest(session, request);
      if (draft.secrets && request.status !== "pending") {
        draft.secrets.requests = draft.secrets.requests.filter((item) => item.id !== request.id);
      }
    });
  }

  function secretRefusal(refusal: LiveSecretRefusal): Extract<SecretSaveResult, { ok: false }> {
    if ("request" in refusal && refusal.request) applySecretRequest(refusal.request);
    return {
      ok: false,
      message: refusal.error.message,
      ...("warnings" in refusal
        ? { confirm: { hostname: refusal.hostname, warnings: refusal.warnings } }
        : {}),
      ...(refusal.error.code === "secret_confirm_overwrite" ? { overwrite: true as const } : {}),
    };
  }

  /** Never repeats what was sent: messages come from the Hub or are fixed. */
  function secretFailure(error: unknown): string {
    if (handleAuthError(error)) return "Sign in again, then save the secret.";
    return error instanceof LiveApiError ? error.message : "Could not reach your Hub. Nothing was saved.";
  }

  function applySignInReturn(): void {
    if (typeof window === "undefined") return;
    const params = new URLSearchParams(window.location.search);
    const signin = params.get("signin");
    if (!signin) return;
    const connectorId = params.get("connector");
    const message =
      signin === "ready"
        ? "Signed in. The connector is ready."
        : signin === "cancelled"
          ? "Sign-in was cancelled. You can try again."
          : signin === "expired"
            ? "That sign-in expired. Try again."
            : "Sign-in didn't finish. Try again.";
    window.history.replaceState({}, "", window.location.pathname);
    setState((draft) => {
      draft.modalStack = connectorId
        ? [
            { name: "appSettings", page: "connectors" },
            { name: "connector", connectorId },
          ]
        : [{ name: "appSettings", page: "connectors" }];
    });
    updateToast(message);
  }

  function replaceConnector(connector: ApiConnector): void {
    setState((draft) => {
      const existing = draft.connectors ?? [];
      const index = existing.findIndex((candidate) => candidate.id === connector.id);
      if (index === -1) draft.connectors = [...existing, connector];
      else draft.connectors = existing.map((candidate, at) => (at === index ? connector : candidate));
    });
  }

  function summarizeProviderConnector(
    connector: ApiConnector,
    providerId: keyof typeof MCP_SETUP_PROVIDERS,
  ): ProviderConnectorSummary {
    return {
      id: connector.id,
      name: connector.name,
      host: MCP_SETUP_PROVIDERS[providerId].host,
      updatedAt: typeof connector.updatedAt === "number" ? connector.updatedAt : null,
    };
  }

  function connectProviderResult(
    partial: Partial<ConnectProviderResult> = {},
  ): ConnectProviderResult {
    return {
      ok: false,
      failure: null,
      saved: false,
      needsConfirmation: false,
      existing: null,
      connectorId: null,
      name: null,
      host: null,
      toolCount: null,
      testError: null,
      enabledForBot: false,
      ...partial,
    };
  }

  /**
   * Orchestrates the typed provider secret flow entirely in the live client:
   * resolve the trusted catalog target, create or explicitly overwrite the
   * connector, test it and enable it for the active bot. The token is only
   * passed through to the connector write request; it is never written to
   * store state, toasts, events or error strings.
   */
  async function connectProvider(
    input: ConnectProviderInput,
    options?: { onProgress?: (stage: ConnectProviderStage) => void },
  ): Promise<ConnectProviderResult> {
    if (!isMcpSetupProviderId(input.provider)) {
      return connectProviderResult({ failure: "This connector provider is not supported." });
    }
    const providerId = input.provider;
    const provider = MCP_SETUP_PROVIDERS[providerId];
    const rawInput = typeof input.token === "string" ? input.token : "";
    const secret = rawInput.trim();
    const redact = (message: string): string => {
      let safe = message;
      for (const value of [rawInput, secret]) {
        if (value) safe = safe.split(value).join("[redacted]");
      }
      return safe;
    };
    const notify = (stage: ConnectProviderStage): void => {
      try {
        options?.onProgress?.(stage);
      } catch {
        // A progress callback must never interrupt saving.
      }
    };
    const failure = (
      message: string,
      extra: Partial<ConnectProviderResult> = {},
    ): ConnectProviderResult => connectProviderResult({ failure: redact(message), ...extra });
    const missingToken = (extra: Partial<ConnectProviderResult> = {}) =>
      failure(`Enter your ${provider.name} access token.`, extra);

    try {
      const listed = await transport.getConnectors();
      setState((draft) => {
        draft.connectors = listed.connectors;
      });

      const matches = listed.connectors.filter((candidate) =>
        connectorMatchesMcpProvider(candidate.url, providerId),
      );
      let target: ApiConnector | null = null;
      if (input.connectorId) {
        target =
          listed.connectors.find((candidate) => candidate.id === input.connectorId) ?? null;
        if (!target || !connectorMatchesMcpProvider(target.url, providerId)) {
          return failure("The saved connector could not be found for this provider.");
        }
        if (secret && !input.confirmOverwrite) {
          return connectProviderResult({
            failure: "Confirm replacing the saved token first.",
            needsConfirmation: true,
            existing: summarizeProviderConnector(target, providerId),
          });
        }
      } else if (matches.length > 0) {
        const existing = matches[0]!;
        if (!secret) return missingToken({ existing: summarizeProviderConnector(existing, providerId) });
        if (!input.confirmOverwrite) {
          return connectProviderResult({
            failure: "Confirm replacing the saved token first.",
            needsConfirmation: true,
            existing: summarizeProviderConnector(existing, providerId),
          });
        }
        target = existing;
      } else if (!secret) {
        return missingToken();
      }

      let enabledForBot = false;
      if (secret) {
        notify("saving");
        try {
          if (target) {
            const patch = {
              url: provider.url,
              authKind: provider.authKind,
              token: secret,
              enableBotId: input.botId,
            };
            const result = await withAccessProof(
              { kind: "connector-update", connectorId: target.id, ...patch },
              (proof) => transport.updateConnector(target!.id, patch, proof),
            );
            replaceConnector(result.connector);
            target = result.connector;
          } else {
            const payload = {
              name: provider.name,
              url: provider.url,
              authKind: provider.authKind,
              token: secret,
              enableBotId: input.botId,
            };
            const result = await withAccessProof(
              { kind: "connector-create", ...payload },
              (proof) => transport.createConnector(payload, proof),
            );
            replaceConnector(result.connector);
            target = result.connector;
          }
          enabledForBot =
            target.bots.find((entry) => entry.botId === input.botId)?.enabled ?? false;
        } catch (error) {
          if (wasCancelled(error)) {
            return connectProviderResult({ failure: null, cancelled: true });
          }
          if (handleAuthError(error)) {
            return failure("Signed out.");
          }
          return failure(redact(accessChangeErrorMessage(error, "Could not save the connector.")));
        }
        notify("saved");
      }

      if (!target) return missingToken();
      const connectorId = target.id;
      const connectorName = target.name || provider.name;
      const base = {
        saved: true,
        connectorId,
        name: connectorName,
        host: provider.host,
      };

      notify("testing");
      let tested = target;
      let testError: string | null = null;
      try {
        const result = await transport.testConnector(connectorId);
        replaceConnector(result.connector);
        tested = result.connector;
        if (tested.status !== "ready") {
          testError = tested.lastError ?? "GitHub MCP did not become ready.";
        }
      } catch (error) {
        if (handleAuthError(error)) {
          return connectProviderResult({ ...base, failure: "Signed out." });
        }
        testError = redact(
          error instanceof Error && error.message
            ? error.message
            : "Could not test the GitHub connection.",
        );
      }

      let enabledConnector = tested;
      if (!enabledForBot) {
        notify("enabling");
        try {
          const result = await withAccessProof(
            { kind: "connector-bot-enable", connectorId, botId: input.botId },
            (proof) => transport.setConnectorBotEnabled(connectorId, input.botId, true, proof),
          );
          replaceConnector(result.connector);
          enabledConnector = result.connector;
        } catch (error) {
          if (wasCancelled(error)) {
            return connectProviderResult({
              ...base,
              failure: null,
              cancelled: true,
              toolCount: tested.tools.length,
              testError,
              enabledForBot: false,
            });
          }
          if (handleAuthError(error)) {
            return connectProviderResult({ ...base, failure: "Signed out.", testError, toolCount: tested.tools.length });
          }
          const message = redact(
            accessChangeErrorMessage(error, "Could not enable GitHub for this bot."),
          );
          return connectProviderResult({
            ...base,
            failure: message,
            toolCount: tested.tools.length,
            testError,
            enabledForBot: false,
          });
        }
      }
      const toolCount =
        enabledConnector.tools.length > 0 ? enabledConnector.tools.length : tested.tools.length;
      if (testError) {
        return connectProviderResult({
          ...base,
          failure: testError,
          toolCount,
          testError,
          enabledForBot: true,
        });
      }
      return connectProviderResult({
        ...base,
        ok: true,
        toolCount,
        enabledForBot: true,
      });
    } catch (error) {
      if (handleAuthError(error)) return failure("Signed out.");
      const message =
        error instanceof Error && error.message
          ? error.message
          : "Could not save the GitHub connector.";
      return failure(message);
    }
  }

  function handleSendResult(
    botId: string,
    sessionId: string,
    result: ApiSendResult,
    sentText: string,
    clientId: string,
  ): void {
    let restoreDraft: string | null = null;
    setState((draft) => {
      const session = ensureSession(draft, botId, sessionId);
      session.sending = false;
      if (result.accepted) {
        session.blocked = false;
        delete session.blockedResult;
        const message = mapApiMessage(result.message);
        if (!message.id) message.id = clientId;
        // The optimistic bubble already holds the client id. A Hub that
        // echoes a different id must not leave both behind.
        if (message.id !== clientId) discardOptimisticMessage(session, clientId);
        upsertMessage(session, message);
        if (session.title === "New chat") {
          const title = sentText.replace(/\s+/g, " ").trim().slice(0, 60);
          if (title) session.title = title;
        }
        // The composer was cleared when the send started; do not clear it
        // again here or a draft typed during the round trip would be lost.
        if (!finishedRunIds.has(result.run.id)) {
          session.streamRunId = result.run.id;
          session.run = mapApiRun(result.run, session.run);
          syncBotRun(draft, botId);
        }
      } else {
        session.blocked = true;
        session.blockedResult = result.blocked;
        discardOptimisticMessage(session, clientId);
        // Restore the refused text only when the composer is still empty.
        const restored = result.draft ?? sentText;
        if (!session.draft && restored) {
          session.draft = restored;
          restoreDraft = restored;
        }
        if (result.blocked.reason === "bot_busy" && result.blocked.activeRun) {
          session.run = mapApiRun(result.blocked.activeRun, session.run);
          syncBotRun(draft, botId);
        }
      }
    });
    if (restoreDraft !== null) setDraftValue(sessionId, restoreDraft);
  }

  async function sendToSession(botId: string, sessionId: string, rawText: string): Promise<void> {
    const text = rawText.trim();
    if (!text) return;
    if (state.auth === "signin") return;
    if (pendingSends.has(sessionId)) return;
    const clientId = randomId();
    const createdAt = now();
    pendingSends.set(sessionId, { clientId, text, createdAt });
    // Atomic send: the thread entry and the cleared composer are one state
    // update, so nothing on screen waits for the Hub round trip. The Hub uses
    // the client id as the message id, so its echo and the acceptance response
    // reconcile onto this bubble instead of adding a duplicate.
    setState((draft) => {
      const session = ensureSession(draft, botId, sessionId);
      session.sending = true;
      if (!session.messages.some((message) => message.id === clientId)) {
        session.messages.push({ id: clientId, role: "user", text, createdAt });
      }
      session.draft = "";
      if (session.title === "New chat") {
        const title = text.replace(/\s+/g, " ").trim().slice(0, 60);
        if (title) session.title = title;
      }
    });
    setDraftValue(sessionId, "");
    await deliverSend(botId, sessionId, text, clientId);
  }

  async function deliverSend(
    botId: string,
    sessionId: string,
    text: string,
    clientId: string,
  ): Promise<void> {
    try {
      const result = await transport.sendMessage(botId, sessionId, {
        text,
        clientId,
        timeZone: timeZone(),
      });
      handleSendResult(botId, sessionId, result, text, clientId);
    } catch (error) {
      if (handleAuthError(error)) return;
      let restoreDraft: string | null = null;
      setState((draft) => {
        const session = draft.sessions.find((candidate) => candidate.id === sessionId);
        if (!session) return;
        session.sending = false;
        // Drop the local bubble only when the Hub never echoed it, and give
        // the text back to the composer only if the user has not typed since.
        const discarded = discardOptimisticMessage(session, clientId);
        if (discarded && !session.draft) {
          session.draft = text;
          restoreDraft = text;
        }
      });
      if (restoreDraft !== null) setDraftValue(sessionId, restoreDraft);
      updateToast(error instanceof Error ? error.message : "Could not send. Your draft is kept.");
    } finally {
      pendingSends.delete(sessionId);
    }
  }

  async function clickReplyInSession(
    botId: string,
    sessionId: string,
    messageId: string,
    elementId: string,
    blockId?: string,
    option?: number,
  ): Promise<void> {
    setState((draft) => {
      const session = ensureSession(draft, botId, sessionId);
      session.sending = true;
    });
    try {
      const result = await transport.clickReply(
        botId,
        sessionId,
        messageId,
        elementId,
        blockId,
        option,
      );
      setState((draft) => {
        const session = ensureSession(draft, botId, sessionId);
        session.sending = false;
        if (!result.accepted) {
          session.blocked = true;
          session.blockedResult = result.blocked;
        }
      });
      if (result.accepted) {
        handleSendResult(botId, sessionId, result, result.message.text, result.message.id);
      }
    } catch (error) {
      if (handleAuthError(error)) return;
      setState((draft) => {
        const session = ensureSession(draft, botId, sessionId);
        session.sending = false;
      });
      updateToast(error instanceof Error ? error.message : "Could not send that reply.");
    }
  }

  /** A refused form is reported to the form itself, which keeps its values. */
  async function submitFormInSession(
    botId: string,
    sessionId: string,
    messageId: string,
    body: ApiFormSubmitRequest,
  ): Promise<FormSubmitResult> {
    try {
      const result = await transport.submitForm(botId, sessionId, messageId, body);
      if (!result.accepted) {
        const { message, recovery } = result.blocked;
        return { ok: false, message: [message, recovery].filter(Boolean).join(" ") };
      }
      handleSendResult(botId, sessionId, result, result.message.text, result.message.id);
      return { ok: true };
    } catch (error) {
      if (handleAuthError(error)) return { ok: false, message: "Sign in again to send this." };
      return {
        ok: false,
        message: error instanceof Error ? error.message : "Could not send the form.",
      };
    }
  }

  async function updateBotPatch(
    botId: string,
    patch: Parameters<LiveTransport["updateBot"]>[1],
  ): Promise<ApiBot | null> {
    try {
      const result = await transport.updateBot(botId, patch);
      return result.bot;
    } catch (error) {
      if (handleAuthError(error)) return null;
      updateToast(error instanceof Error ? error.message : "Could not save the change.");
      return null;
    }
  }

  function chooseComputer(botId: string, choice: ComputerChoice): void {
    const bot = state.bots.find((candidate) => candidate.id === botId);
    if (!bot) return;
    if (choice.kind === "machine") {
      const machine = state.machines.find((candidate) => candidate.id === choice.machineId);
      if (!machine) return;
      if (machine.botAccess !== null && !machine.botAccess.includes(botId)) return;
    }
    const previousMode = bot.computerMode;
    const previousPin = bot.pin;
    const requestSeq = (computerChoiceSeqByBot.get(botId) ?? 0) + 1;
    computerChoiceSeqByBot.set(botId, requestSeq);
    const patch: Parameters<LiveTransport["updateBot"]>[1] =
      choice.kind === "none"
        ? { computerMode: "none", pinnedMachineId: null }
        : choice.kind === "auto"
          ? { computerMode: "auto", pinnedMachineId: null }
          : { computerMode: "auto", pinnedMachineId: choice.machineId };
    const nextMode = patch.computerMode ?? "auto";
    const nextPin = patch.pinnedMachineId ?? null;
    setState((draft) => {
      const target = draft.bots.find((candidate) => candidate.id === botId);
      if (!target) return;
      target.computerMode = nextMode;
      target.pin = nextPin;
    });
    void updateBotPatch(botId, patch).then((updated) => {
      if (computerChoiceSeqByBot.get(botId) !== requestSeq) return;
      if (!updated) {
        setState((draft) => {
          const target = draft.bots.find((candidate) => candidate.id === botId);
          if (!target) return;
          target.computerMode = previousMode;
          target.pin = previousPin;
        });
        return;
      }
      setState((draft) => {
        const target = draft.bots.find((candidate) => candidate.id === botId);
        if (!target) return;
        target.computerMode = updated.computerMode ?? "auto";
        target.pin = updated.pinnedMachineId;
      });
    });
  }

  /** Cancels or restores a one-time task. Returns an error to show, or null. */
  async function taskAction(
    request: Promise<{ routine: ApiRoutine }>,
    fallback: string,
  ): Promise<string | null> {
    try {
      const { routine } = await request;
      setState((draft) => upsertRoutine(draft, routine));
      return null;
    } catch (error) {
      if (handleAuthError(error)) return "Signed out.";
      return error instanceof Error ? error.message : fallback;
    }
  }

  const actions: AppActions = {
    selectSession(sessionId) {
      const session = state.sessions.find((candidate) => candidate.id === sessionId);
      if (!session) return;
      const currentTime = now();
      setState((draft) => {
        const target = draft.sessions.find((candidate) => candidate.id === sessionId);
        if (!target) return;
        const maxOpened = draft.sessions.reduce(
          (max, candidate) => Math.max(max, candidate.lastOpenedAt),
          0,
        );
        target.lastOpenedAt = Math.max(currentTime, maxOpened + 1);
        draft.activeBotId = target.botId;
        draft.openSessionByBot[target.botId] = target.id;
        draft.deckOpen = false;
        if (draft.modalStack.at(-1)?.name === "bots") {
          draft.modalStack = [];
        }
      });
      if (!session.loaded) {
        void loadHistory(session.botId, session.id);
      }
      if (state.activeBotId !== session.botId) {
        void loadMemories(session.botId);
      }
    },

    selectBotTopSession(botId) {
      const sessions = state.sessions
        .filter((session) => session.botId === botId)
        .sort((a, b) => b.lastOpenedAt - a.lastOpenedAt);
      const preferredId = state.openSessionByBot[botId];
      const preferred = preferredId
        ? sessions.find((session) => session.id === preferredId)
        : undefined;
      const top = preferred ?? sessions[0];
      if (top) actions.selectSession(top.id);
    },

    setDraft(sessionId, draftText) {
      setDraftValue(sessionId, draftText);
      setState((draft) => {
        const session = draft.sessions.find((candidate) => candidate.id === sessionId);
        if (session) session.draft = draftText;
      });
    },

    toggleSessions(botId) {
      setState((draft) => {
        const bot = draft.bots.find((candidate) => candidate.id === botId);
        if (bot) bot.expanded = !bot.expanded;
      });
    },

    sendMessage(rawText, explicitSessionId) {
      const text = rawText.trim();
      if (!text) return;
      const bot = state.bots.find((candidate) => candidate.id === state.activeBotId);
      if (!bot) return;
      const session = explicitSessionId
        ? state.sessions.find((candidate) => candidate.id === explicitSessionId)
        : state.sessions.find((candidate) => candidate.id === state.openSessionByBot[bot.id]);
      if (!session) return;
      if (session.sending || pendingSends.has(session.id)) return;
      void sendToSession(session.botId, session.id, text);
    },

    retryMessage(sessionId, messageId) {
      const session = state.sessions.find((candidate) => candidate.id === sessionId);
      const message = session?.messages.find((candidate) => candidate.id === messageId);
      if (!session || !message || message.role !== "user") return;
      void sendToSession(session.botId, session.id, message.text);
    },

    clickReply(sessionId, messageId, elementId, blockId, option) {
      const session = state.sessions.find((candidate) => candidate.id === sessionId);
      if (!session) return;
      void clickReplyInSession(session.botId, session.id, messageId, elementId, blockId, option);
    },

    async submitForm(sessionId, messageId, body) {
      const session = state.sessions.find((candidate) => candidate.id === sessionId);
      if (!session) return { ok: false, message: "This chat is no longer open." };
      return submitFormInSession(session.botId, session.id, messageId, body);
    },

    pauseRun(target) {
      const session = runSessionForTarget(state, target);
      const run = session?.run;
      if (!session || !run) return;
      const sessionId = session.id;
      const botId = session.botId;
      if (run.live) {
        setState((draft) => {
          const current = draft.sessions.find((candidate) => candidate.id === sessionId);
          if (current?.run) {
            current.run = {
              ...current.run,
              ...pauseClock(current.run, serverNow(draft, now())),
              paused: true,
              status: "paused",
              title: "Paused",
            };
            syncBotRun(draft, botId);
          }
        });
        void transport.pause(botId, sessionId).catch((error) => {
          if (!handleAuthError(error)) updateToast("Could not pause the run.");
        });
        return;
      }
      // Demo runs are handled by the mock store.
    },

    resumeRun(target) {
      const session = runSessionForTarget(state, target);
      const run = session?.run;
      if (!session || !run) return;
      const sessionId = session.id;
      const botId = session.botId;
      if (run.live) {
        setState((draft) => {
          const current = draft.sessions.find((candidate) => candidate.id === sessionId);
          if (current?.run) {
            current.run = {
              ...current.run,
              ...resumeClock(current.run, serverNow(draft, now())),
              paused: false,
              status: "running",
              title: "Working",
            };
            syncBotRun(draft, botId);
          }
        });
        void transport.resume(botId, sessionId).catch((error) => {
          if (!handleAuthError(error)) updateToast("Could not resume the run.");
        });
      }
    },

    stopRun(target) {
      const session = runSessionForTarget(state, target);
      const run = session?.run;
      if (!session || !run) return;
      const sessionId = session.id;
      const botId = session.botId;
      if (run.live) {
        setState((draft) => {
          const current = draft.sessions.find((candidate) => candidate.id === sessionId);
          if (current?.run) {
            current.run = { ...current.run, status: "stopping", title: "Stopping…" };
            syncBotRun(draft, botId);
          }
        });
        void transport.stop(botId, sessionId).catch((error) => {
          if (!handleAuthError(error)) updateToast("Could not stop the run.");
        });
      }
    },

    togglePin(botId, machineId) {
      const bot = state.bots.find((candidate) => candidate.id === botId);
      const machine = state.machines.find((candidate) => candidate.id === machineId);
      if (!bot || !machine) return;
      if (machine.botAccess !== null && !machine.botAccess.includes(botId)) return;
      const wasPinned = bot.computerMode === "auto" && bot.pin === machineId;
      chooseComputer(
        botId,
        wasPinned ? { kind: "auto" } : { kind: "machine", machineId },
      );
    },

    chooseComputer,

    setTheme(botId, theme) {
      setState((draft) => {
        const bot = draft.bots.find((candidate) => candidate.id === botId);
        if (bot) bot.theme = theme;
      });
      void updateBotPatch(botId, {
        themeColor: theme === "obsidian" ? "mint-deep" : theme,
        avatar: theme === "obsidian" ? "obsidian" : "auto",
      });
    },

    selectModel(botId, connectionId) {
      const connection = state.cloud[connectionId];
      if (!connection) return false;
      setState((draft) => {
        const bot = draft.bots.find((candidate) => candidate.id === botId);
        if (!bot) return;
        bot.model = connectionId;
        bot.modelSet = true;
      });
      void updateBotPatch(botId, { modelConnectionId: UI_TO_API[connectionId] }).then((updated) => {
        if (!updated) return;
        setState((draft) => {
          const bot = draft.bots.find((candidate) => candidate.id === botId);
          if (bot) {
            bot.model = apiToUiConnection(updated.modelConnectionId) ?? bot.model;
            bot.modelSet = updated.modelConnectionId !== null;
          }
        });
      });
      return true;
    },

    setAutoMemory(botId, enabled) {
      setState((draft) => {
        const bot = draft.bots.find((candidate) => candidate.id === botId);
        if (bot) bot.autoMemory = enabled;
      });
      void updateBotPatch(botId, { autoMemory: enabled });
    },

    updateBotLimits(botId, patch) {
      return saveBotLimits(botId, patch);
    },

    setRunNotifications(enabled) {
      return saveRunNotifications(enabled);
    },

    setSessionPresence(botId, sessionId, viewing) {
      sendSessionPresence(botId, sessionId, viewing);
    },

    setDelegateToCodex() {
      // Local CLI delegation has no backend route yet; hidden in live builds.
    },

    undoMemory(memoryId) {
      actions.deleteMemory(memoryId);
    },

    deleteMemory(memoryId) {
      setState((draft) => {
        const memory = draft.memories.find((candidate) => candidate.id === memoryId);
        if (memory) memory.deleted = true;
        markForgotten(draft, memoryId, true);
      });
      void transport
        .deleteMemory(memoryId)
        .then((result) => {
          const updated = result.memory ?? (result.id ? (result as ApiMemory) : null);
          if (updated) {
            setState((draft) => {
              const memory = draft.memories.find((candidate) => candidate.id === memoryId);
              if (memory) {
                memory.deleted = true;
                memory.text = updated.text;
              }
            });
          }
        })
        .catch((error) => {
          if (handleAuthError(error)) return;
          setState((draft) => {
            const memory = draft.memories.find((candidate) => candidate.id === memoryId);
            if (memory) memory.deleted = false;
            markForgotten(draft, memoryId, false);
          });
          updateToast("Could not forget that memory.");
        });
    },

    restoreMemory(memoryId) {
      setState((draft) => {
        const memory = draft.memories.find((candidate) => candidate.id === memoryId);
        if (memory) memory.deleted = false;
        markForgotten(draft, memoryId, false);
      });
      void transport
        .restoreMemory(memoryId)
        .then((result) => {
          const updated = result.memory ?? (result.id ? (result as ApiMemory) : null);
          if (updated) {
            setState((draft) => {
              const index = draft.memories.findIndex((candidate) => candidate.id === memoryId);
              const mapped = mapApiMemory(updated);
              if (index === -1) draft.memories.push(mapped);
              else draft.memories[index] = { ...draft.memories[index]!, ...mapped, deleted: false };
              putLearnedMemory(draft, updated);
            });
          }
        })
        .catch((error) => {
          if (handleAuthError(error)) return;
          setState((draft) => {
            const memory = draft.memories.find((candidate) => candidate.id === memoryId);
            if (memory) memory.deleted = true;
            markForgotten(draft, memoryId, true);
          });
          updateToast("Could not restore that memory.");
        });
    },

    editMemory(memoryId, rawText) {
      const text = rawText.trim();
      if (!text) return Promise.resolve(false);
      setState((draft) => {
        const memory = draft.memories.find((candidate) => candidate.id === memoryId);
        if (memory) memory.text = text;
      });
      return transport
        .updateMemory(memoryId, text)
        .then((result) => {
          const updated = result.memory ?? (result.id ? (result as ApiMemory) : null);
          if (updated) {
            setState((draft) => {
              const memory = draft.memories.find((candidate) => candidate.id === memoryId);
              if (memory) memory.text = updated.text;
              putLearnedMemory(draft, updated);
            });
          }
          return true;
        })
        .catch((error) => {
          if (!handleAuthError(error)) updateToast("Could not save that memory.");
          return false;
        });
    },

    loadRoutines(botId) {
      void loadRoutines(botId);
    },

    createRoutine(botId, input) {
      return transport
        .createRoutine(botId, input)
        .then(({ routine }) => {
          setState((draft) => {
            upsertRoutine(draft, routine);
          });
          return null;
        })
        .catch((error) => {
          if (handleAuthError(error)) return "Signed out.";
          return error instanceof Error ? error.message : "Could not create the routine.";
        });
    },

    updateRoutine(id, patch) {
      return transport
        .updateRoutine(id, patch)
        .then(({ routine }) => {
          setState((draft) => {
            upsertRoutine(draft, routine);
          });
          return null;
        })
        .catch((error) => {
          if (handleAuthError(error)) return "Signed out.";
          return error instanceof Error ? error.message : "Could not update the routine.";
        });
    },

    deleteRoutine(id) {
      return transport
        .deleteRoutine(id)
        .then(() => {
          setState((draft) => {
            draft.routines = (draft.routines ?? []).filter((routine) => routine.id !== id);
          });
          return true;
        })
        .catch((error) => {
          if (handleAuthError(error)) return false;
          updateToast("Could not delete the routine.");
          return false;
        });
    },

    pauseRoutine(id) {
      return transport
        .pauseRoutine(id)
        .then(({ routine }) => {
          setState((draft) => upsertRoutine(draft, routine));
          return true;
        })
        .catch((error) => {
          if (handleAuthError(error)) return false;
          updateToast("Could not pause the routine.");
          return false;
        });
    },

    resumeRoutine(id) {
      return transport
        .resumeRoutine(id)
        .then(({ routine }) => {
          setState((draft) => upsertRoutine(draft, routine));
          return true;
        })
        .catch((error) => {
          if (handleAuthError(error)) return false;
          updateToast("Could not resume the routine.");
          return false;
        });
    },

    runRoutine(id) {
      return transport
        .runRoutine(id)
        .then((result: ApiRunRoutineResult) => {
          setState((draft) => {
            upsertRoutine(draft, result.routine);
          });
          if (!result.started) {
            const message =
              result.reason === "bot_busy"
                ? "This bot is busy, so the routine did not run. Try again when the bot is free."
                : `The routine did not run: ${result.reason ?? "it could not start"}.`;
            updateToast(message);
            return message;
          }
          updateToast("Routine started.");
          return null;
        })
        .catch((error) => {
          if (handleAuthError(error)) return "Signed out.";
          return error instanceof Error ? error.message : "Could not run the routine.";
        });
    },

    cancelTask(id) {
      return taskAction(transport.cancelTask(id), "Could not cancel that task.");
    },

    restoreTask(id) {
      return taskAction(transport.restoreTask(id), "Could not bring that task back.");
    },

    openDeck(botId) {
      if (!state.bots.some((bot) => bot.id === botId)) return;
      const changed = state.activeBotId !== botId;
      setState((draft) => {
        clearConnectedPairing(draft);
        draft.activeBotId = botId;
        draft.deckOpen = true;
        draft.modalStack = [];
        draft.modalNotice = "";
      });
      if (changed) void loadMemories(botId);
    },

    closeDeck() {
      // Also loads the chat's history when it was never opened.
      actions.selectBotTopSession(state.activeBotId);
    },

    setDeckDraft(botId, text) {
      setState((draft) => {
        draft.deckDrafts = { ...draft.deckDrafts, [botId]: text };
      });
    },

    async startChat(botId, rawText) {
      const text = rawText.trim();
      if (!text) return null;
      try {
        const { session } = await transport.createSession(botId, "New chat");
        setState((draft) => {
          if (!draft.sessions.some((candidate) => candidate.id === session.id)) {
            draft.sessions.push({ ...mapApiSession(session, ""), loaded: true });
          }
          draft.deckDrafts = { ...draft.deckDrafts, [botId]: "" };
        });
        actions.selectSession(session.id);
        void sendToSession(botId, session.id, text);
        return null;
      } catch (error) {
        if (handleAuthError(error)) return "Signed out.";
        return error instanceof Error ? error.message : "Could not start a chat.";
      }
    },

    loadDeck(botId) {
      void loadRoutines(botId);
      return deck.load(botId);
    },

    loadMoreDeck(botId, list) {
      return deck.loadMore(botId, list);
    },

    resolveUnknown(botId, itemId, decision) {
      return deck.resolveUnknown(botId, itemId, decision);
    },

    inboxCallDetails(botId, itemId) {
      return deck.callDetails(botId, itemId);
    },

    undoSoulChange(botId, changeId) {
      return deck.undoSoulChange(botId, changeId);
    },

    openRoutineChat(botId, sessionId) {
      void (async () => {
        let session = state.sessions.find(
          (candidate) => candidate.id === sessionId && candidate.botId === botId,
        );
        if (!session) {
          await refreshBotSessions(botId);
          session = state.sessions.find(
            (candidate) => candidate.id === sessionId && candidate.botId === botId,
          );
        }
        if (!session) {
          updateToast("That routine chat is not available yet.");
          return;
        }
        actions.selectSession(sessionId);
        actions.closeModal();
      })();
    },

    loadUsage() {
      void loadUsage();
    },

    saveUsageSettings(patch: ApiUsageSettingsPatch) {
      return transport
        .saveUsageSettings(patch)
        .then(({ usage }) => {
          setState((draft) => {
            draft.usage = usage;
            draft.usageAvailable = true;
          });
          return null;
        })
        .catch((error) => {
          if (handleAuthError(error)) return "Signed out.";
          return error instanceof Error ? error.message : "Could not save usage settings.";
        });
    },

    acknowledgeUsageNotices(ids) {
      setState((draft) => {
        draft.usageNotices = (draft.usageNotices ?? []).filter(
          (notice) => !ids.includes(notice.id),
        );
      });
      return transport
        .acknowledgeUsageNotices(ids)
        .then(() => undefined)
        .catch((error) => {
          if (handleAuthError(error)) return;
          updateToast("Could not dismiss that notice.");
        });
    },

    openScreen(screen, openOptions) {
      setState((draft) => {
        if (screen.name === "pair") ensurePairingState(draft);
        else clearConnectedPairing(draft);
        if (openOptions?.replace && draft.modalStack.length > 0) {
          draft.modalStack = [...draft.modalStack.slice(0, -1), screen];
        } else {
          draft.modalStack = [...draft.modalStack, screen];
        }
        draft.modalNotice = "";
      });
      if (screen.name === "devices") void loadDevices();
      if (screen.name === "connector") void loadConnectors();
      if (screen.name === "appSettings") {
        if (screen.page === "connectors") void loadConnectors();
        if (screen.page === "secrets") void loadSecrets();
        if (screen.page === "computers") void loadMachines();
        if (screen.page === "security") void loadDevices();
        if (screen.page === "usage") void loadUsage();
      }
      if (screen.name === "botComputers") void loadMachines();
      if (screen.name === "usage") void loadUsage();
    },

    openRoot(screen) {
      setState((draft) => {
        if (screen.name === "pair") ensurePairingState(draft);
        else clearConnectedPairing(draft);
        draft.modalStack = [screen];
        draft.modalNotice = "";
      });
      if (screen.name === "devices") void loadDevices();
      if (screen.name === "connector") void loadConnectors();
      if (screen.name === "appSettings") {
        if (screen.page === "connectors") void loadConnectors();
        if (screen.page === "secrets") void loadSecrets();
        if (screen.page === "computers") void loadMachines();
        if (screen.page === "security") void loadDevices();
        if (screen.page === "usage") void loadUsage();
      }
      if (screen.name === "usage") void loadUsage();
    },

    openBots(view: BotsView = "overview", botId?: string, page?: BotSettingsPage) {
      const targetId = view === "bot" ? (botId ?? state.activeBotId) : botId;
      if (view === "bot" && !state.bots.some((bot) => bot.id === targetId)) return;
      setState((draft) => {
        clearConnectedPairing(draft);
        draft.modalStack =
          view === "bot"
            ? [{ name: "bots", view, botId: targetId, page: page ?? "identity" }]
            : [{ name: "bots", view, page }];
        draft.modalNotice = "";
      });
      if (view === "shared" || page === "memory") void loadMemories();
      if (page === "access") void loadMachines();
      if (page === "routines") void loadRoutines(targetId);
    },

    expandBotsBot(botId: string, page?: BotSettingsPage) {
      if (!state.bots.some((bot) => bot.id === botId)) return;
      setState((draft) => {
        clearConnectedPairing(draft);
        const screen: Screen = { name: "bots", view: "bot", botId, page: page ?? "identity" };
        const top = draft.modalStack.at(-1);
        // A single Bots screen: expanding a bot updates it in place instead of
        // stacking a second disconnected layout.
        draft.modalStack =
          top?.name === "bots" ? [...draft.modalStack.slice(0, -1), screen] : [screen];
        draft.modalNotice = "";
      });
      if (page === "memory") void loadMemories();
      if (page === "access") void loadMachines();
      if (page === "routines") void loadRoutines(botId);
    },

    openAppSettings(page: AppSettingsPage = "providers") {
      setState((draft) => {
        clearConnectedPairing(draft);
        const screen: Screen = { name: "appSettings", page };
        const top = draft.modalStack.at(-1);
        if (top?.name === "appSettings") {
          draft.modalStack = [...draft.modalStack.slice(0, -1), screen];
        } else if (top?.name === "bots") {
          // Keep Bots underneath so back returns to the Bots rail.
          draft.modalStack = [...draft.modalStack, screen];
        } else {
          draft.modalStack = [screen];
        }
        draft.modalNotice = "";
      });
      if (page === "connectors") void loadConnectors();
      if (page === "secrets") void loadSecrets();
      if (page === "computers") void loadMachines();
      if (page === "security") void loadDevices();
      if (page === "usage") void loadUsage();
    },

    replaceScreen(screen) {
      setState((draft) => {
        if (screen.name === "pair") ensurePairingState(draft);
        else clearConnectedPairing(draft);
        if (draft.modalStack.length > 0) {
          draft.modalStack = [...draft.modalStack.slice(0, -1), screen];
        } else {
          draft.modalStack = [screen];
        }
        draft.modalNotice = "";
      });
      if (screen.name === "devices") void loadDevices();
      if (screen.name === "connector") void loadConnectors();
      if (screen.name === "usage") void loadUsage();
    },

    backScreen() {
      setState((draft) => {
        clearConnectedPairing(draft);
        draft.modalStack = draft.modalStack.slice(0, -1);
        draft.modalNotice = "";
      });
    },

    closeModal() {
      setState((draft) => {
        clearConnectedPairing(draft);
        draft.modalStack = [];
        draft.modalNotice = "";
      });
    },

    openBotComputers(botId) {
      const targetId = botId ?? state.activeBotId;
      if (!state.bots.some((bot) => bot.id === targetId)) return;
      if (state.activeBotId !== targetId) actions.selectBotTopSession(targetId);
      setState((draft) => {
        clearConnectedPairing(draft);
        draft.modalStack = [{ name: "botComputers", botId: targetId }];
        draft.modalNotice = "";
      });
      void loadMachines();
    },

    openMachineFromComputers(machineId) {
      setState((draft) => {
        clearConnectedPairing(draft);
        // The machine detail sits on top of App settings → Computers, so Back
        // returns to the computer list it was opened from.
        draft.modalStack = [...draft.modalStack, { name: "machine", machineId }];
        draft.modalNotice = "";
      });
    },

    openMachineFromBot(botId, machineId) {
      if (!state.bots.some((bot) => bot.id === botId)) return;
      if (!state.machines.some((machine) => machine.id === machineId)) return;
      if (state.activeBotId !== botId) actions.selectBotTopSession(botId);
      setState((draft) => {
        draft.modalStack = [
          { name: "botComputers", botId },
          { name: "machine", machineId },
        ];
        draft.modalNotice = "";
      });
    },

    saveMachineAccess() {
      // Access changes have no backend route yet; hidden in live builds.
    },

    addMachineNote() {
      return "Machine notes are not available yet.";
    },

    startPairing() {
      if (!state.machinesAvailable) {
        updateToast("Computers are not available on this server yet.");
        return;
      }
      if (pairingInFlight) return;
      pairingInFlight = true;
      setState((draft) => {
        draft.pairingBusy = true;
      });
      void withAccessProof({ kind: "pairing-code" }, (proof) =>
        transport.createPairingCode(proof),
      )
        .then((result) => {
          setState((draft) => {
            draft.pairing = {
              code: result.code,
              expiresAt: result.expiresAt,
              pairingId: result.pairingId,
              knownMachineIds: draft.machines.map((machine) => machine.id),
              pendingMachine: null,
              connectedMachine: null,
            };
            draft.modalNotice = "";
          });
        })
        .catch((error) => {
          if (wasCancelled(error)) return;
          if (error instanceof LiveApiError && error.status === 404) {
            setState((draft) => {
              draft.machinesAvailable = false;
            });
            return;
          }
          if (handleAuthError(error)) return;
          updateToast(accessChangeErrorMessage(error, "Could not create a pairing code."));
        })
        .finally(() => {
          pairingInFlight = false;
          setState((draft) => {
            draft.pairingBusy = false;
          });
        });
    },

    simulateCodeEntry() {
      return false;
    },

    approveComputer() {
      return "Pair from the tinybots desktop app to add this computer.";
    },

    setGatewayBilling() {
      // Cloudflare billing is configured in the Cloudflare dashboard, not Hub.
    },

    setGatewayId(gatewayId) {
      setState((draft) => {
        draft.cloud = {
          ...draft.cloud,
          gateway: { ...draft.cloud.gateway, gatewayId },
        };
      });
    },

    setGatewayModel(model) {
      setState((draft) => {
        draft.cloud = {
          ...draft.cloud,
          gateway: {
            ...draft.cloud.gateway,
            model,
            gatewayModel: model,
          },
        };
      });
    },

    setChatGptState(nextState) {
      setState((draft) => {
        draft.cloud = {
          ...draft.cloud,
          chatgpt: { ...draft.cloud.chatgpt, state: nextState },
        };
      });
    },

    setCustomState(nextState) {
      setState((draft) => {
        draft.cloud = {
          ...draft.cloud,
          custom: { ...draft.cloud.custom, state: nextState },
        };
      });
    },

    disconnectConnection(id) {
      setState((draft) => {
        draft.cloud = {
          ...draft.cloud,
          [id]: { ...draft.cloud[id], state: "off", apiStatus: "not_configured", config: {}, hasSecret: false },
        };
      });
      void transport
        .deleteConnection(UI_TO_API[id])
        .then((result) => {
          const mapped = mapConnection(result.connection);
          setState((draft) => {
            draft.cloud = { ...draft.cloud, [mapped.id]: mapped };
          });
        })
        .catch((error) => {
          if (handleAuthError(error)) return;
          updateToast("Could not disconnect the connection.");
        });
    },

    setToast(text) {
      setState((draft) => {
        draft.toast = text;
      });
    },

    dispatch() {
      // Live events arrive over the single Hub app event stream.
    },

    destroy() {
      destroyed = true;
      dropApprovalKey();
      closeStreams();
      if (machineReloadTimer !== null) {
        clearTimeout(machineReloadTimer);
        machineReloadTimer = null;
      }
      machineReloadQueued = false;
      machineReloadInFlight = false;
      if (typeof navigator !== "undefined" && "serviceWorker" in navigator) {
        navigator.serviceWorker.removeEventListener("message", onServiceWorkerMessage);
      }
      if (typeof window !== "undefined") {
        window.removeEventListener("online", onWindowOnline);
        window.removeEventListener("offline", onWindowOffline);
      }
      listeners.clear();
    },

    refresh() {
      void refresh();
    },

    createBot(input) {
      void (async () => {
        try {
          const { bot } = await transport.createBot({
            name: input.name.trim(),
            themeColor: input.theme === "obsidian" ? "mint-deep" : input.theme,
            avatar: input.theme === "obsidian" ? "obsidian" : "auto",
            modelConnectionId: UI_TO_API[input.connectionId],
          });
          const { session } = await transport.createSession(bot.id, "New chat");
          const mappedBot = mapApiBot(
            bot,
            state.bots.find((candidate) => candidate.id === bot.id),
            state.bots.length,
          );
          const mappedSession: Session = {
            ...mapApiSession(session, ""),
            loaded: true,
            blocked: false,
          };
          if (!cursorByBot.has(bot.id)) cursorByBot.set(bot.id, 0);
          setState((draft) => {
            const existing = draft.bots.findIndex((candidate) => candidate.id === bot.id);
            if (existing === -1) draft.bots = [...draft.bots, mappedBot];
            else draft.bots[existing] = mappedBot;
            if (!draft.sessions.some((candidate) => candidate.id === session.id)) {
              draft.sessions = [...draft.sessions, mappedSession];
            }
            draft.activeBotId = bot.id;
            draft.openSessionByBot = { ...draft.openSessionByBot, [bot.id]: session.id };
            draft.modalStack = [];
            draft.auth = "ready";
            draft.bootError = null;
          });
          flushEarlyEvents(bot.id);
          void loadMemories(bot.id);
        } catch (error) {
          if (handleAuthError(error)) return;
          updateToast(error instanceof Error ? error.message : "Could not create the bot.");
        }
      })();
    },

    renameBot(botId, name) {
      const cleaned = name.trim();
      if (!cleaned) return Promise.resolve(false);
      return updateBotPatch(botId, { name: cleaned }).then((updated) => {
        if (!updated) return false;
        setState((draft) => {
          const bot = draft.bots.find((candidate) => candidate.id === botId);
          if (!bot) return;
          bot.name = updated.name;
          // A default soul names the bot, so it changes along.
          putSoul(bot, updated.soul, updated.soulVersion);
        });
        return true;
      });
    },

    saveSoul(botId, input) {
      const personality = input.personality.trim();
      const soul = input.soul.trim();
      if (!soul) return Promise.resolve(false);
      const base = input.soulVersion;
      return updateBotPatch(botId, {
        personality,
        soul,
        ...(base === undefined ? {} : { soulVersion: base }),
      }).then((updated) => {
        if (!updated) {
          // It may be refused because of a newer soul that this page has not seen.
          if (base !== undefined) void refresh();
          return false;
        }
        setState((draft) => {
          const bot = draft.bots.find((candidate) => candidate.id === botId);
          if (bot) {
            bot.personality = updated.personality;
            putSoul(bot, updated.soul, updated.soulVersion);
            bot.role = updated.personality || "Assistant";
          }
        });
        return true;
      });
    },

    createSession(botId, title = "New chat") {
      void (async () => {
        try {
          const { session } = await transport.createSession(botId, title);
          const mapped: Session = { ...mapApiSession(session, ""), loaded: true };
          setState((draft) => {
            draft.sessions.push(mapped);
            draft.activeBotId = botId;
            draft.openSessionByBot[botId] = session.id;
            draft.deckOpen = false;
            if (draft.modalStack.at(-1)?.name === "bots") draft.modalStack = [];
            draft.modalNotice = "";
          });
        } catch (error) {
          if (handleAuthError(error)) return;
          updateToast(error instanceof Error ? error.message : "Could not create a chat.");
        }
      })();
    },

    renameSession(sessionId, title) {
      const cleaned = title.trim();
      if (!cleaned) return Promise.resolve("Enter a title.");
      const session = state.sessions.find((candidate) => candidate.id === sessionId);
      if (!session) return Promise.resolve("Chat not found.");
      return transport
        .renameSession(session.botId, sessionId, cleaned)
        .then((result) => {
          setState((draft) => {
            const target = draft.sessions.find((candidate) => candidate.id === sessionId);
            if (target) target.title = result.session.title;
          });
          return null;
        })
        .catch((error) => {
          if (handleAuthError(error)) return "Signed out.";
          return error instanceof Error ? error.message : "Could not rename this chat.";
        });
    },

    deleteSession(sessionId) {
      const session = state.sessions.find((candidate) => candidate.id === sessionId);
      if (!session) return false;
      return transport
        .deleteSession(session.botId, sessionId)
        .then(async () => {
          setDraftValue(sessionId, "");
          const remaining = state.sessions
            .filter((candidate) => candidate.id !== sessionId && candidate.botId === session.botId)
            .sort((a, b) => b.lastOpenedAt - a.lastOpenedAt);
          let nextSessionId = remaining[0]?.id;
          if (!nextSessionId) {
            try {
              const created = await transport.createSession(session.botId, "New chat");
              nextSessionId = created.session.id;
              const mapped: Session = { ...mapApiSession(created.session, ""), loaded: true };
              setState((draft) => {
                draft.sessions = draft.sessions.filter((candidate) => candidate.id !== sessionId);
                draft.sessions.push(mapped);
                draft.openSessionByBot[session.botId] = mapped.id;
              });
            } catch {
              setState((draft) => {
                draft.sessions = draft.sessions.filter((candidate) => candidate.id !== sessionId);
              });
            }
            return;
          }
          setState((draft) => {
            draft.sessions = draft.sessions.filter((candidate) => candidate.id !== sessionId);
            if (draft.openSessionByBot[session.botId] === sessionId) {
              draft.openSessionByBot[session.botId] = nextSessionId;
            }
          });
          const next = state.sessions.find((candidate) => candidate.id === nextSessionId);
          if (next && !next.loaded) void loadHistory(next.botId, next.id);
          return;
        })
        .then(() => true)
        .catch((error) => {
          if (handleAuthError(error)) return false;
          throw error;
        });
    },

    loadDevices() {
      return loadDevices();
    },

    loadPasskeys() {
      return loadPasskeys();
    },

    loadPasskeyStatus() {
      void loadPasskeyStatus();
    },

    addPasskey(name) {
      return addPasskey(name);
    },

    confirmPasskey() {
      return confirmPasskey();
    },

    checkPasskey() {
      return changePasskeySetting({ kind: "check" });
    },

    closePasskeyStep() {
      pendingPasskeyConfirm = null;
      passkeyStepClosed = true;
      setState((draft) => {
        draft.passkeyStep = null;
      });
    },

    undoPasskeyNotice(notice) {
      return undoPasskeyNotice(notice);
    },

    dismissPasskeyNotice(noticeId) {
      return dismissPasskeyNotice(noticeId);
    },

    setApprovalWindow(choice: ApprovalWindowChoice) {
      return changePasskeySetting(
        choice === APPROVAL_WINDOW_SESSION
          ? { kind: "approval-window", window: APPROVAL_WINDOW_SESSION }
          : { kind: "approval-window", minutes: choice },
      );
    },

    async setRequirePasskey(enabled: boolean) {
      try {
        if (enabled) {
          const result = await transport.setRequirePasskey(true);
          setState((draft) => {
            draft.requirePasskey = result.requirePasskey;
          });
          void loadPasskeys();
          return { cancelled: false, failure: null };
        }
        const { options } = await transport.beginRequirePasskeyOff();
        const response = await authenticateWithPasskey(options);
        const result = await transport.setRequirePasskey(false, response);
        dropApprovalKey();
        setState((draft) => {
          draft.requirePasskey = result.requirePasskey;
        });
        void loadPasskeys();
        return { cancelled: false, failure: null };
      } catch (error) {
        if (isPasskeyCancellation(error)) {
          return { cancelled: true, failure: null };
        }
        handleAuthError(error);
        return { cancelled: false, failure: passkeyCheckMessage(error, "Nothing changed.") };
      }
    },

    removePasskey(passkeyId, knownUsedBy) {
      return removePasskey(passkeyId, knownUsedBy);
    },

    signInWithPasskey() {
      return signInWithPasskey();
    },

    createInvite() {
      void transport
        .createInvite()
        .then((invite: LiveInvite) => {
          setState((draft) => {
            draft.invite = { code: invite.code, url: invite.url, expiresAt: invite.expiresAt };
            draft.devices = draft.devices ?? [];
          });
        })
        .catch((error) => {
          if (handleAuthError(error)) return;
          updateToast("Could not create an invite link.");
        });
    },

    revokeDevice(deviceId, choice) {
      return removeDevice(deviceId, choice);
    },

    logout(choice) {
      return logout(choice);
    },

    loadPushConfig() {
      void loadPushConfig();
    },

    enablePushNotifications() {
      return enablePushNotifications();
    },

    disablePushNotifications() {
      return disablePushNotifications();
    },

    sendTestPushNotification() {
      return sendTestPushNotification();
    },

    openApprovalTarget(target) {
      applyPushTarget(target);
    },

    loadMachines() {
      return loadMachines();
    },

    renameMachine(machineId, name) {
      const cleaned = name.trim();
      if (!cleaned) return Promise.resolve("Enter a name.");
      return transport
        .renameMachine(machineId, cleaned)
        .then((result) => {
          const stamp = now();
          setState((draft) => {
            const index = draft.machines.findIndex((machine) => machine.id === machineId);
            const mapped = mapApiMachine(result.machine, stamp);
            if (index === -1) draft.machines.push(mapped);
            else draft.machines[index] = mapped;
          });
          return null;
        })
        .catch((error) => {
          if (handleAuthError(error)) return "Signed out.";
          return error instanceof Error ? error.message : "Could not rename this computer.";
        });
    },

    updateMachine(machineId, version) {
      return transport
        .updateMachine(machineId, version)
        .then(async () => {
          await loadMachines();
          return null;
        })
        .catch(async (error: unknown) => {
          await loadMachines();
          return error instanceof Error ? error.message : "Could not start the update.";
        });
    },

    removeMachine(machineId) {
      return transport
        .deleteMachine(machineId)
        .then(async () => {
          const pinnedBots = state.bots.filter((bot) => bot.pin === machineId);
          setState((draft) => {
            draft.machines = draft.machines.filter((machine) => machine.id !== machineId);
            for (const bot of draft.bots) {
              if (bot.pin === machineId) bot.pin = null;
            }
          });
          await Promise.all(
            pinnedBots.map((bot) => updateBotPatch(bot.id, { pinnedMachineId: null })),
          );
          return true;
        })
        .catch((error) => {
          if (handleAuthError(error)) return false;
          throw error;
        });
    },

    loadMemories(botId) {
      void loadMemories(botId);
    },

    addMemory(input) {
      const text = input.text.trim();
      if (!text) return Promise.resolve("Enter a memory.");
      const botId = input.botId ?? state.activeBotId;
      if (!botId) return Promise.resolve("Choose a bot first.");
      return transport
        .createMemory(botId, { text, kind: input.kind, scope: input.scope })
        .then((result) => {
          const memory = result.memory ?? (result.id ? (result as ApiMemory) : null);
          if (memory) {
            setState((draft) => {
              const mapped = mapApiMemory(memory);
              const existing = draft.memories.findIndex((candidate) => candidate.id === mapped.id);
              if (existing === -1) draft.memories.push(mapped);
              else draft.memories[existing] = mapped;
            });
          } else {
            void loadMemories(botId);
          }
          return null;
        })
        .catch((error) => {
          if (handleAuthError(error)) return "Signed out.";
          return error instanceof Error ? error.message : "Could not save that memory.";
        });
    },

    saveGatewayConnection(gatewayId, modelId) {
      return transport
        .putConnection("ai_gateway", { gatewayId, modelId })
        .then((result) => {
          const mapped = mapConnection(result.connection);
          setState((draft) => {
            draft.cloud = { ...draft.cloud, gateway: mapped };
          });
          return statusMessageForConnection(result.connection);
        })
        .catch((error) => {
          if (handleAuthError(error)) return "Signed out.";
          return error instanceof Error ? error.message : "Could not save the gateway.";
        });
    },

    saveChatGptConnection(input) {
      const body: Record<string, unknown> = { accessToken: input.accessToken.trim() };
      if (input.refreshToken?.trim()) body.refreshToken = input.refreshToken.trim();
      if (input.modelId?.trim()) body.modelId = input.modelId.trim();
      if (input.accountId?.trim()) body.accountId = input.accountId.trim();
      if (input.expiresAt !== undefined) body.expiresAt = input.expiresAt;
      return transport
        .putConnection("chatgpt_legacy", body)
        .then((result) => {
          const mapped = mapConnection(result.connection);
          setState((draft) => {
            draft.cloud = { ...draft.cloud, chatgpt: mapped };
          });
          return statusMessageForConnection(result.connection);
        })
        .catch((error) => {
          if (handleAuthError(error)) return "Signed out.";
          return error instanceof Error ? error.message : "Could not save the ChatGPT connection.";
        });
    },

    loadChatGptModels() {
      return transport.getChatGptModels().catch((error) => {
        handleAuthError(error);
        throw error;
      });
    },

    loadGatewayGateways() {
      return transport.getGatewayGateways().catch((error) => {
        handleAuthError(error);
        throw error;
      });
    },

    loadGatewayModels() {
      return transport.getGatewayModels().catch((error) => {
        handleAuthError(error);
        throw error;
      });
    },

    saveChatGptModel(modelId) {
      return transport
        .updateChatGptModel(modelId)
        .then((result) => {
          const mapped = mapConnection(result.connection);
          setState((draft) => {
            draft.cloud = { ...draft.cloud, chatgpt: mapped };
          });
          return null;
        })
        .catch((error) => {
          if (handleAuthError(error)) return "Signed out.";
          return error instanceof Error ? error.message : "Could not save the model.";
        });
    },

    refreshChatGptConnection() {
      return transport
        .refreshConnection("chatgpt_legacy")
        .then((result) => {
          const mapped = mapConnection(result.connection);
          setState((draft) => {
            draft.cloud = { ...draft.cloud, chatgpt: mapped };
          });
          return result.connection.status === "connected"
            ? "Refreshed. ChatGPT is connected."
            : "Couldn't refresh. Reconnect ChatGPT with a new token.";
        })
        .catch((error) => {
          if (handleAuthError(error)) return "Signed out.";
          return error instanceof Error ? error.message : "Could not refresh ChatGPT.";
        });
    },

    startChatGptDeviceLogin() {
      return transport
        .startChatGptDeviceLogin()
        .then((result) => applyChatGptDeviceResult(result))
        .catch((error) => {
          if (handleAuthError(error)) {
            return { status: "failed", message: "Signed out." } as ApiChatGptDeviceLogin;
          }
          return {
            status: "failed",
            message:
              error instanceof Error ? error.message : "Could not start ChatGPT sign-in.",
          } as ApiChatGptDeviceLogin;
        });
    },

    pollChatGptDeviceLogin() {
      return transport
        .getChatGptDeviceLoginStatus()
        .then((result) => applyChatGptDeviceResult(result))
        .catch((error) => {
          if (handleAuthError(error)) {
            return { status: "failed", message: "Signed out." } as ApiChatGptDeviceLogin;
          }
          return {
            status: "failed",
            message:
              error instanceof Error ? error.message : "Could not check ChatGPT sign-in.",
          } as ApiChatGptDeviceLogin;
        });
    },

    async cancelChatGptDeviceLogin() {
      try {
        const result = await transport.cancelChatGptDeviceLogin();
        applyChatGptDeviceResult(result);
      } catch (error) {
        handleAuthError(error);
      }
    },

    loadConnectors() {
      void loadConnectors();
    },

    async createConnector(input) {
      try {
        const result = await withAccessProof(
          { kind: "connector-create", ...input },
          (proof) => transport.createConnector(input, proof),
        );
        replaceConnector(result.connector);
        return { failure: null, connector: result.connector };
      } catch (error) {
        if (wasCancelled(error)) return { failure: null, connector: null, cancelled: true };
        if (handleAuthError(error)) return { failure: "Signed out.", connector: null };
        return {
          failure: accessChangeErrorMessage(error, "Could not add the connector."),
          connector: null,
        };
      }
    },

    async updateConnector(connectorId, patch) {
      try {
        const result = connectorPatchMayWiden(connectorId, patch)
          ? await withAccessProof(
              { kind: "connector-update", connectorId, ...patch },
              (proof) => transport.updateConnector(connectorId, patch, proof),
            )
          : await transport.updateConnector(connectorId, patch);
        replaceConnector(result.connector);
        return null;
      } catch (error) {
        if (wasCancelled(error)) return { failure: null, cancelled: true };
        if (handleAuthError(error)) return "Signed out.";
        return accessChangeErrorMessage(error, "Could not save the connector.");
      }
    },

    async deleteConnector(connectorId) {
      try {
        await transport.deleteConnector(connectorId);
        setState((draft) => {
          draft.connectors = (draft.connectors ?? []).filter(
            (connector) => connector.id !== connectorId,
          );
        });
        return null;
      } catch (error) {
        if (handleAuthError(error)) return "Signed out.";
        return error instanceof Error ? error.message : "Could not remove the connector.";
      }
    },

    async testConnector(connectorId) {
      try {
        const result = await transport.testConnector(connectorId);
        replaceConnector(result.connector);
        return null;
      } catch (error) {
        if (handleAuthError(error)) return "Signed out.";
        return error instanceof Error ? error.message : "Could not test the connector.";
      }
    },

    async beginConnectorSignIn(connectorId) {
      try {
        const result = await withAccessProof(
          { kind: "connector-sign-in", connectorId },
          (proof) => transport.beginConnectorSignIn(connectorId, proof),
        );
        window.location.assign(result.authorizationUrl);
        return null;
      } catch (error) {
        if (wasCancelled(error)) return { failure: null, cancelled: true };
        if (handleAuthError(error)) return "Signed out.";
        return accessChangeErrorMessage(error, "Could not start sign-in.");
      }
    },

    async signOutConnector(connectorId) {
      try {
        const result = await transport.signOutConnector(connectorId);
        replaceConnector(result.connector);
        return null;
      } catch (error) {
        if (handleAuthError(error)) return "Signed out.";
        return error instanceof Error ? error.message : "Could not sign out the connector.";
      }
    },

    async setConnectorBotEnabled(connectorId, botId, enabled) {
      const current = (state.connectors ?? []).find((candidate) => candidate.id === connectorId);
      const alreadyEnabled = current?.bots.find((entry) => entry.botId === botId)?.enabled === true;
      try {
        const result =
          enabled && !alreadyEnabled
            ? await withAccessProof(
                { kind: "connector-bot-enable", connectorId, botId },
                (proof) => transport.setConnectorBotEnabled(connectorId, botId, enabled, proof),
              )
            : await transport.setConnectorBotEnabled(connectorId, botId, enabled);
        replaceConnector(result.connector);
      } catch (error) {
        if (wasCancelled(error)) return;
        if (handleAuthError(error)) return;
        updateToast(accessChangeErrorMessage(error, "Could not change connector access."));
      }
    },

    async setConnectorToolPolicy(connectorId, botId, toolName, policy) {
      const current = (state.connectors ?? []).find((candidate) => candidate.id === connectorId);
      const currentPolicy = current?.bots.find((entry) => entry.botId === botId)?.tools[toolName];
      try {
        const result =
          policy === "allow" && currentPolicy !== "allow"
            ? await withAccessProof(
                { kind: "connector-tool-policy", connectorId, botId, toolName },
                (proof) =>
                  transport.setConnectorToolPolicy(connectorId, botId, toolName, policy, proof),
              )
            : await transport.setConnectorToolPolicy(connectorId, botId, toolName, policy);
        replaceConnector(result.connector);
      } catch (error) {
        if (wasCancelled(error)) return;
        if (handleAuthError(error)) return;
        updateToast(accessChangeErrorMessage(error, "Could not save the tool policy."));
      }
    },

    connectProvider,

    async fulfilSecretRequest(requestId, input) {
      const pendingRequest =
        state.secrets?.requests.find((candidate) => candidate.id === requestId) ??
        state.sessions
          .flatMap((session) => session.secretRequests ?? [])
          .find((candidate) => candidate.id === requestId);
      const isModel = pendingRequest?.target.kind === "model";
      try {
        const result = isModel
          ? await transport.fulfilSecretRequest(requestId, input)
          : await withAccessProof(
              { kind: "secret-fulfil", requestId, values: input.values },
              (proof) => transport.fulfilSecretRequest(requestId, input, proof),
            );
        if ("error" in result) return secretRefusal(result);
        applySecretRequest(result.request);
        await refreshSecretConsumers();
        return { ok: true, testedOk: result.request.testedOk };
      } catch (error) {
        if (wasCancelled(error)) return { ok: false, message: "", cancelled: true };
        return { ok: false, message: secretFailure(error) };
      }
    },

    async cancelSecretRequest(requestId) {
      try {
        const result = await transport.cancelSecretRequest(requestId);
        if ("error" in result) return secretRefusal(result).message;
        applySecretRequest(result.request);
        return null;
      } catch (error) {
        return secretFailure(error);
      }
    },

    loadSecrets() {
      void loadSecrets();
    },

    async replaceSecret(kind, id, input) {
      try {
        const result =
          kind === "model"
            ? await transport.replaceSecret(kind, id, input)
            : await withAccessProof(
                { kind: "secret-replace", secretKind: kind, secretId: id, value: input.value },
                (proof) => transport.replaceSecret(kind, id, input, proof),
              );
        if ("error" in result) return secretRefusal(result);
        await refreshSecretConsumers();
        return { ok: true, testedOk: result.testedOk };
      } catch (error) {
        if (wasCancelled(error)) return { ok: false, message: "", cancelled: true };
        return { ok: false, message: secretFailure(error) };
      }
    },

    async deleteSecret(kind, id) {
      try {
        await transport.deleteSecret(kind, id);
        await refreshSecretConsumers();
        return null;
      } catch (error) {
        return secretFailure(error);
      }
    },

    async decideApproval(botId, approvalId, decision: ApiApprovalDecision) {
      // The proof covers what is on screen right now, not what the Hub holds.
      const shown = state.sessions
        .filter((session) => session.botId === botId)
        .flatMap((session) => session.approvals ?? [])
        .find((candidate) => candidate.id === approvalId);
      if (!shown) return "This is no longer waiting for you.";
      try {
        const approval = await answerApproval({
          transport,
          approval: shown,
          decision,
          device: () => state.approvalDevice ?? null,
          requirePasskey: () => state.requirePasskey !== false,
          reloadDevice: loadPasskeys,
          prompt: authenticateWithPasskey,
        });
        setState((draft) => {
          for (const session of draft.sessions) {
            if (session.botId !== botId) continue;
            if (session.approvals?.some((candidate) => candidate.id === approvalId)) {
              upsertApproval(session, approval);
            }
          }
        });
        return null;
      } catch (error) {
        if (handleAuthError(error)) return null;
        if (error instanceof LiveApiError && error.status === 409) {
          void loadHistory(botId, shown.sessionId);
          if (error.code === "approval_already_resolved") return null;
        }
        return passkeyCheckMessage(error, "Nothing was allowed; this still waits for you.");
      }
    },

    saveProviderConnection(id, input) {
      const body: Record<string, unknown> = {};
      const apiKey = typeof input.apiKey === "string" ? input.apiKey.trim() : "";
      const modelId = typeof input.modelId === "string" ? input.modelId.trim() : "";
      if (apiKey) body.apiKey = apiKey;
      if (modelId) body.modelId = modelId;
      return transport
        .putConnection(UI_TO_API[id], body)
        .then((result) => {
          const mapped = mapConnection(result.connection);
          setState((draft) => {
            draft.cloud = { ...draft.cloud, [mapped.id]: mapped };
          });
          if (apiKey) {
            return { ok: true, message: statusMessageForConnection(result.connection) };
          }
          return {
            ok: true,
            message:
              result.connection.status === "key_missing"
                ? statusMessageForConnection(result.connection)
                : `Saved. ${mapped.name} model updated to ${mapped.model ?? modelId}.`,
          };
        })
        .catch((error) => {
          if (handleAuthError(error)) return { ok: false, message: "Signed out." };
          return {
            ok: false,
            message: error instanceof Error ? error.message : `Could not save ${id}.`,
          };
        });
    },

    loadProviderModels(id) {
      return transport.getConnectionModels(UI_TO_API[id]).catch((error) => {
        handleAuthError(error);
        throw error;
      });
    },

    saveCustomConnection(baseUrl, modelId) {
      return transport
        .putConnection("custom_openai", { baseUrl: baseUrl.trim(), modelId: modelId.trim() })
        .then((result) => {
          const mapped = mapConnection(result.connection);
          setState((draft) => {
            draft.cloud = { ...draft.cloud, custom: mapped };
          });
          return statusMessageForConnection(result.connection);
        })
        .catch((error) => {
          if (handleAuthError(error)) return "Signed out.";
          return error instanceof Error ? error.message : "Could not save the custom API.";
        });
    },
  };

  function clearConnectedPairing(draft: AppState): void {
    if (draft.pairing?.connectedMachine) draft.pairing = null;
  }

  function ensurePairingState(draft: AppState): void {
    if (!draft.machinesAvailable) return;
    const current = draft.pairing;
    if (current && !current.connectedMachine && now() < current.expiresAt) return;
    // Never create a pairing code on load or expiry: making a code needs the
    // owner's passkey, so the pairing screen waits for the button press.
    draft.pairing = null;
  }

  function onWindowOnline(): void {
    setState((draft) => {
      draft.online = true;
    });
    if (pendingPushTarget) void resolvePushTarget(pendingPushTarget);
  }

  function onWindowOffline(): void {
    setState((draft) => {
      draft.online = false;
    });
  }

  if (typeof window !== "undefined") {
    window.addEventListener("online", onWindowOnline);
    window.addEventListener("offline", onWindowOffline);
  }

  void refresh();

  return {
    ...actions,
    getState: () => state,
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}

