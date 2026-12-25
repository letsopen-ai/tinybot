import {
  defineTool,
  type ToolExecutionResult,
  type ToolPark,
  type ToolRegistration,
} from "@earendil-works/pi-durable";
import { arr, bool, num, obj, oneOf, opt, str } from "@earendil-works/pi-schema";
import type { Origin } from "@tinybots/protocol";
import type { MemoryToolOutcome } from "../bot/tools";

export interface RoutineToolRun {
  id: string;
  sessionId: string;
  timeZone: string;
  origin: Origin;
}

export interface RoutineToolDeps {
  currentRun(conversationId?: string | number): RoutineToolRun | null;
  verifyRunToken(runId: string, toolName?: string): Promise<boolean>;
  checkCeiling?(runId: string): Promise<string | null>;
  recordToolCall(input: {
    runId: string | null;
    callId: string;
    toolName: string;
    status: "started" | "finished" | "error";
    output?: string;
    machineName?: string;
  }): void;
  createRoutineFromTool(input: {
    callId: string;
    runId: string;
    sessionId: string;
    name: string;
    prompt: string;
    schedule: unknown;
    timeZone?: string;
    ownerTimeZone: string;
  }): Promise<MemoryToolOutcome>;
  listRoutinesFromTool(input: {
    callId: string;
    runId: string;
    sessionId: string;
    ownerTimeZone: string;
  }): Promise<MemoryToolOutcome>;
  updateRoutineFromTool(input: {
    callId: string;
    runId: string;
    sessionId: string;
    id: string;
    name?: string;
    prompt?: string;
    schedule?: unknown;
    timeZone?: string;
    enabled?: boolean;
    ownerTimeZone: string;
  }): Promise<MemoryToolOutcome>;
  deleteRoutineFromTool(input: {
    callId: string;
    runId: string;
    sessionId: string;
    id: string;
  }): Promise<MemoryToolOutcome>;
}

export type RoutineToolName =
  | "routine_create"
  | "routine_list"
  | "routine_update"
  | "routine_delete";

export const ROUTINE_TOOL_NAMES: readonly RoutineToolName[] = [
  "routine_create",
  "routine_list",
  "routine_update",
  "routine_delete",
];

export const ROUTINE_MUTATION_TOOL_NAMES: readonly RoutineToolName[] = [
  "routine_create",
  "routine_update",
  "routine_delete",
];

const scheduleParameters = obj({
  kind: oneOf(["once", "daily", "weekdays", "monthly", "every"] as const),
  at: opt(
    str({
      description:
        "For once: YYYY-MM-DDTHH:MM in the routine's time zone, or an ISO time with an offset.",
    }),
  ),
  time: opt(str()),
  days: opt(arr(num())),
  day: opt(num()),
  minutes: opt(num()),
  hours: opt(num()),
});

type ToolOutcome = ToolExecutionResult | ToolPark;

async function runTool(
  deps: RoutineToolDeps,
  toolName: RoutineToolName,
  api: { callId: string; conversationId: string | number },
  mutating: boolean,
  execute: (run: RoutineToolRun) => Promise<MemoryToolOutcome>,
): Promise<ToolOutcome> {
  const run = deps.currentRun(api.conversationId);
  const runId = run?.id ?? null;
  if (!run) {
    const text = "No active run.";
    deps.recordToolCall({ runId, callId: api.callId, toolName, status: "error", output: text });
    return { isError: true, output: [{ type: "text", text }] };
  }
  if (mutating && run.origin === "routine") {
    const text = "Routines cannot be created or changed during a routine run.";
    deps.recordToolCall({ runId, callId: api.callId, toolName, status: "error", output: text });
    return { isError: true, output: [{ type: "text", text }] };
  }
  if (!(await deps.verifyRunToken(run.id, toolName))) {
    const text = "Run credential is missing or expired.";
    deps.recordToolCall({ runId, callId: api.callId, toolName, status: "error", output: text });
    return { isError: true, output: [{ type: "text", text }] };
  }
  const ceiling = await deps.checkCeiling?.(run.id);
  if (ceiling) {
    deps.recordToolCall({ runId, callId: api.callId, toolName, status: "error", output: ceiling });
    return { isError: true, output: [{ type: "text", text: ceiling }] };
  }
  deps.recordToolCall({ runId, callId: api.callId, toolName, status: "started" });
  const outcome = await execute(run);
  deps.recordToolCall({
    runId,
    callId: api.callId,
    toolName,
    status: outcome.ok ? "finished" : "error",
    output: outcome.text,
  });
  return outcome.ok
    ? { output: [{ type: "text", text: outcome.text }] }
    : { isError: true, output: [{ type: "text", text: outcome.text }] };
}

function cancelled(
  deps: RoutineToolDeps,
  toolName: RoutineToolName,
  api: { callId: string; conversationId: string | number },
): void {
  deps.recordToolCall({
    runId: deps.currentRun(api.conversationId)?.id ?? null,
    callId: api.callId,
    toolName,
    status: "error",
    output: "cancelled",
  });
}

export function createRoutineTools(
  deps: RoutineToolDeps,
): Record<RoutineToolName, ToolRegistration> {
  const routineCreate = defineTool({
    name: "routine_create",
    description:
      "Schedule work for this bot. The bot runs the prompt at that time without the owner present. For something to do one time ('do this at 4 PM', 'remind me tomorrow') use kind once: it runs a single time and then leaves the schedule. Use the repeating kinds only when the owner asks for a repeat ('every morning'). For relative times like 'in 10 minutes', call current_time first to get the current time before computing the schedule. Schedule kinds: once {kind:'once',at:'YYYY-MM-DDTHH:MM'} in the routine's time zone or with an offset, daily {kind:'daily',time:'HH:MM'}, weekdays {kind:'weekdays',days:[0..6],time:'HH:MM'} (0=Sunday), monthly {kind:'monthly',day:1..31,time:'HH:MM'}, or every {kind:'every',minutes:>=15} (or hours). timeZone defaults to the owner's time zone.",
    replay: "safe",
    parameters: obj({
      name: str(),
      prompt: str(),
      schedule: scheduleParameters,
      timeZone: opt(str()),
    }),
    execute: async (args, api): Promise<ToolOutcome> =>
      runTool(deps, "routine_create", api, true, (run) =>
        deps.createRoutineFromTool({
          callId: api.callId,
          runId: run.id,
          sessionId: run.sessionId,
          name: args.name,
          prompt: args.prompt,
          schedule: args.schedule,
          ...(args.timeZone ? { timeZone: args.timeZone } : {}),
          ownerTimeZone: run.timeZone,
        }),
      ),
    cancel: async (_args, api) => cancelled(deps, "routine_create", api),
  });

  const routineList = defineTool({
    name: "routine_list",
    description:
      "List this bot's one-time tasks and routines with each schedule in plain words, the next run time in the owner's time zone, and the last outcome.",
    replay: "safe",
    parameters: obj({}),
    execute: async (_args, api): Promise<ToolOutcome> =>
      runTool(deps, "routine_list", api, false, (run) =>
        deps.listRoutinesFromTool({
          callId: api.callId,
          runId: run.id,
          sessionId: run.sessionId,
          ownerTimeZone: run.timeZone,
        }),
      ),
    cancel: async (_args, api) => cancelled(deps, "routine_list", api),
  });

  const routineUpdate = defineTool({
    name: "routine_update",
    description:
      "Update one of this bot's routines by id: rename it, change its prompt or schedule, or pause/resume it with enabled true or false. Omitted fields stay unchanged. The result states the schedule in plain words and the next run time in the owner's time zone.",
    replay: "safe",
    parameters: obj({
      id: str(),
      name: opt(str()),
      prompt: opt(str()),
      schedule: opt(scheduleParameters),
      timeZone: opt(str()),
      enabled: opt(bool()),
    }),
    execute: async (args, api): Promise<ToolOutcome> =>
      runTool(deps, "routine_update", api, true, (run) =>
        deps.updateRoutineFromTool({
          callId: api.callId,
          runId: run.id,
          sessionId: run.sessionId,
          id: args.id,
          ...(args.name !== undefined ? { name: args.name } : {}),
          ...(args.prompt !== undefined ? { prompt: args.prompt } : {}),
          ...(args.schedule !== undefined ? { schedule: args.schedule } : {}),
          ...(args.timeZone !== undefined ? { timeZone: args.timeZone } : {}),
          ...(args.enabled !== undefined ? { enabled: args.enabled } : {}),
          ownerTimeZone: run.timeZone,
        }),
      ),
    cancel: async (_args, api) => cancelled(deps, "routine_update", api),
  });

  const routineDelete = defineTool({
    name: "routine_delete",
    description: "Cancel a one-time task or delete a routine by id.",
    replay: "safe",
    parameters: obj({
      id: str(),
    }),
    execute: async (args, api): Promise<ToolOutcome> =>
      runTool(deps, "routine_delete", api, true, (run) =>
        deps.deleteRoutineFromTool({
          callId: api.callId,
          runId: run.id,
          sessionId: run.sessionId,
          id: args.id,
        }),
      ),
    cancel: async (_args, api) => cancelled(deps, "routine_delete", api),
  });

  return {
    routine_create: routineCreate,
    routine_list: routineList,
    routine_update: routineUpdate,
    routine_delete: routineDelete,
  };
}
