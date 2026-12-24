import {
  type AppState,
  type Bot,
  type Machine,
  type MemoryItem,
  type ModelConnection,
  type Session,
  canUseMachine,
  cloudIssue,
  computersForBot,
  sortedSessionsForBot,
  statusOf,
} from "./api";

export function getBot(state: AppState, botId: string): Bot {
  const bot = state.bots.find((candidate) => candidate.id === botId);
  if (!bot) throw new Error(`Unknown bot: ${botId}`);
  return bot;
}

export function getSession(state: AppState, sessionId: string): Session | undefined {
  return state.sessions.find((session) => session.id === sessionId);
}

export function getTopSessionForBot(state: AppState, botId: string): Session {
  const sessions = sortedSessionsForBot(state.sessions, botId);
  const preferredId = state.openSessionByBot[botId];
  const preferred = preferredId ? sessions.find((session) => session.id === preferredId) : undefined;
  const top = preferred ?? sessions[0];
  if (!top) throw new Error(`No sessions for bot: ${botId}`);
  return top;
}

export function getActiveBot(state: AppState): Bot {
  return getBot(state, state.activeBotId);
}

export function getActiveSession(state: AppState): Session {
  return getTopSessionForBot(state, state.activeBotId);
}

export function getPinnedMachine(state: AppState, bot: Bot): Machine | undefined {
  if (!bot.pin) return undefined;
  return state.machines.find((machine) => machine.id === bot.pin);
}

export function getBotComputers(state: AppState, botId: string): Machine[] {
  return computersForBot(state.machines, state.bots, botId);
}

export interface ActiveRunComputer {
  id: string;
  name: string;
}

/**
 * Returns the paired computer a session's active run is currently using.
 * Returns null while disconnected/reconnecting, paused, stopping, or when the
 * machine is known to be offline.
 */
export function getActiveRunComputer(
  state: AppState,
  session: Session | undefined,
): ActiveRunComputer | null {
  if (state.reconnecting) return null;
  const run = session?.run ?? null;
  if (!run || run.paused || run.status === "stopping") return null;
  const machineId = run.activeMachineId ?? run.machines.at(-1);
  if (!machineId) return null;
  const machine = state.machines.find((candidate) => candidate.id === machineId);
  if (machine && machine.online === false) return null;
  const name = machine?.name ?? run.activeMachineName;
  if (!name) return null;
  return { id: machineId, name };
}

export function usageStateForBot(
  bot: Bot,
  machineId: string,
  sessions?: readonly Session[],
): "working" | "paused" | null {
  const runs = sessions
    ? sessions
        .filter((session) => session.botId === bot.id && session.run)
        .map((session) => session.run!)
        .filter((run) => run.machines.includes(machineId))
    : bot.run && bot.run.machines.includes(machineId)
      ? [bot.run]
      : [];
  if (runs.length === 0) return null;
  return runs.some((run) => !run.paused) ? "working" : "paused";
}

export function modelStatusForConnection(connection: ModelConnection): string {
  return statusOf(connection);
}

export function machineById(state: AppState, machineId: string): Machine | undefined {
  return state.machines.find((machine) => machine.id === machineId);
}

export function memoryById(state: AppState, memoryId: string): MemoryItem | undefined {
  return state.memories.find((memory) => memory.id === memoryId);
}

export function issueForBot(state: AppState, bot: Bot): string {
  return cloudIssue(state.cloud[bot.model]);
}

export { canUseMachine };
