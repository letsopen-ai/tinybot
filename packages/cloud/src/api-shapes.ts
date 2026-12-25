import type { ApiBot, ApiMachine, ToolDescriptor } from "@tinybots/protocol";
import type { BotRecord } from "./hub/store";

/** Wire shape accepted by RpcMachineInfo (kept structural to avoid a cycle). */
interface MachineInfoLike {
  id: string;
  name: string;
  state: ApiMachine["state"];
  pairingId: string | null;
  platform: ApiMachine["platform"];
  bots: string[] | null;
  toolsHash: string | null;
  paused: boolean;
  nodeVersion: string | null;
  online: boolean;
  lastSeen: number | null;
  createdAt: number;
  updatedAt: number;
  toolsJson: string;
  update?: ApiMachine["update"];
}

export function toApiBot(bot: BotRecord, activeRuns?: ApiBot["activeRuns"]): ApiBot {
  return {
    id: bot.id,
    name: bot.name,
    themeColor: bot.themeColor,
    avatar: bot.avatar,
    modelConnectionId: bot.modelConnectionId,
    modelId: bot.modelId,
    personality: bot.personality,
    soul: bot.soul,
    soulVersion: bot.soulVersion,
    autoMemory: bot.autoMemory,
    computerMode: bot.computerMode,
    pinnedMachineId: bot.pinnedMachineId,
    maxTurns: bot.maxTurns,
    runTokenLimit: bot.runTokenLimit,
    runMoneyLimitUsd: bot.runMoneyLimitUsd,
    routineCaps: bot.routineCaps,
    createdAt: bot.createdAt,
    updatedAt: bot.updatedAt,
    ...(activeRuns === undefined
      ? {}
      : { activeRuns, activeRun: activeRuns[0] ?? null }),
  };
}

export function toApiMachine(record: MachineInfoLike): ApiMachine {
  let tools: ToolDescriptor[] = [];
  try {
    const parsed: unknown = JSON.parse(record.toolsJson);
    if (Array.isArray(parsed)) {
      tools = parsed as ToolDescriptor[];
    }
  } catch {
    tools = [];
  }
  const { toolsJson: _toolsJson, ...rest } = record;
  return { ...rest, tools };
}
