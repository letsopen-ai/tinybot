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

/**
 * Bots with a run whose current step is on this computer. The given bot comes
 * first, so its own Deck shows it even on a shared computer.
 */
export function botsUsingMachine(state: AppState, machineId: string, firstBotId?: string): Bot[] {
  const machine = state.machines.find((candidate) => candidate.id === machineId);
  const using = new Set<string>();
  if (machine?.screenLease && machine.online !== false) {
    using.add(machine.screenLease.botId);
  }
  for (const session of state.sessions) {
    const run = session.run;
    if (!run || run.waitingOn) continue;
    const active = getActiveRunComputer(state, session);
    if (!active) continue;
    // Newer Workers say which computer this very step uses, or that none does.
    const current = run.computer === undefined ? active.id : run.computer?.id;
    if (current === machineId) using.add(session.botId);
  }
  return state.bots
    .filter((bot) => using.has(bot.id))
    .sort((a, b) => Number(b.id === firstBotId) - Number(a.id === firstBotId));
}

export type ComputerArt = "laptop" | "desktop" | "tower";

/**
 * Which drawing fits a computer. Only the system is reported, so the name gives
 * the shape when it says so; otherwise a Mac is a laptop and the rest a tower.
 */
export function computerArt(machine: Pick<Machine, "name" | "os">): ComputerArt {
  if (/book|laptop|thinkpad|surface|framework/i.test(machine.name)) return "laptop";
  if (/\b(imac|mini|nuc|all-in-one)\b/i.test(machine.name)) return "desktop";
  if (machine.os === "macOS" && /studio/i.test(machine.name)) return "desktop";
  if (/mac[ _-]?pro|tower|desktop|server/i.test(machine.name)) return "tower";
  return machine.os === "macOS" ? "laptop" : "tower";
}
