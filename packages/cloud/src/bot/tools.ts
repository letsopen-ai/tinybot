import {
  defineExtension,
  defineSignal,
  defineTool,
  type Extension,
  type TaskId,
  type ToolExecutionResult,
  type ToolPark,
  type ToolRegistration,
} from "@earendil-works/pi-durable";
import { bool, obj, opt, str } from "@earendil-works/pi-schema";

/** Delivered when a paused run resumes, or a test releases a held tool call. */
export const PauseSignal = defineSignal({
  name: "tinybot.pause",
  version: 1,
  schema: obj({ resume: bool() }),
});

export interface ToolRun {
  id: string;
  sessionId: string;
  paused: boolean;
  /** The browser's IANA time zone for this run, or UTC. */
  timeZone: string;
}

/**
 * Everything tools may use. There is no cloud shell, Workspace, or
 * ExecutionEnv: tools are broker stubs that talk to the Hub or return local
 * facts only.
 */
export interface ToolDeps {
  now(): Date;
  currentRun(): ToolRun | null;
  isPaused(runId: string): boolean;
  shouldHoldTool(runId: string): boolean;
  verifyRunToken(runId: string): Promise<boolean>;
  parkTool(input: { runId: string; taskId: TaskId; callId: string; toolName: string }): void;
  clearParkedTool(callId: string): void;
  recordToolCall(input: {
    runId: string | null;
    callId: string;
    toolName: string;
    status: "started" | "finished" | "error";
    output?: string;
  }): void;
}

export type BotToolName = "current_time";

/** Typed registry that later tasks extend with memory, MCP and computer tools. */
export interface BotToolRegistry {
  readonly names: readonly BotToolName[];
  readonly tools: Readonly<Record<BotToolName, ToolRegistration>>;
  readonly extension: Extension;
}

const currentTimeTool = (deps: ToolDeps): ToolRegistration =>
  defineTool({
    name: "current_time",
    description: "Return the current local date and time for a named IANA time zone.",
    replay: "safe",
    parameters: obj({
      timezone: opt(str()),
    }),
    execute: async (args, api, context): Promise<ToolExecutionResult | ToolPark> => {
      const run = deps.currentRun();
      const runId = run?.id ?? null;
      const shouldPause =
        run !== null && (run.paused || deps.isPaused(run.id) || deps.shouldHoldTool(run.id));
      const checkpoint = api.checkpoint as { stage?: string } | undefined;

      if (shouldPause && checkpoint?.stage !== "paused" && run) {
        deps.parkTool({
          runId: run.id,
          taskId: api.taskId,
          callId: api.callId,
          toolName: "current_time",
        });
        return {
          kind: "sleep",
          checkpoint: { stage: "paused" },
          signals: [PauseSignal.key(run.id)],
        };
      }

      if (checkpoint?.stage === "paused" && run) {
        await api.readSignal(PauseSignal, run.id, context);
        deps.clearParkedTool(api.callId);
        if (run.paused || deps.isPaused(run.id) || deps.shouldHoldTool(run.id)) {
          deps.parkTool({
            runId: run.id,
            taskId: api.taskId,
            callId: api.callId,
            toolName: "current_time",
          });
          return {
            kind: "sleep",
            checkpoint: { stage: "paused" },
            signals: [PauseSignal.key(run.id)],
          };
        }
      }

      if (run && !(await deps.verifyRunToken(run.id))) {
        deps.recordToolCall({
          runId,
          callId: api.callId,
          toolName: "current_time",
          status: "error",
          output: "Run credential is missing or expired.",
        });
        return {
          isError: true,
          output: [{ type: "text", text: "Run credential is missing or expired." }],
        };
      }
      deps.recordToolCall({
        runId,
        callId: api.callId,
        toolName: "current_time",
        status: "started",
      });
      const now = deps.now();
      const timeZone = args.timezone ?? run?.timeZone ?? "UTC";
      let local: string;
      let zoneName: string;
      try {
        const formatter = new Intl.DateTimeFormat("en-CA", {
          timeZone,
          year: "numeric",
          month: "2-digit",
          day: "2-digit",
          hour: "2-digit",
          minute: "2-digit",
          second: "2-digit",
          hour12: false,
          timeZoneName: "short",
        });
        const parts = formatter.formatToParts(now);
        const get = (type: Intl.DateTimeFormatPartTypes): string =>
          parts.find((part) => part.type === type)?.value ?? "";
        local = `${get("year")}-${get("month")}-${get("day")} ${get("hour")}:${get("minute")}:${get("second")}`;
        zoneName = get("timeZoneName");
      } catch {
        const text = `Unknown time zone: ${timeZone}`;
        deps.recordToolCall({
          runId,
          callId: api.callId,
          toolName: "current_time",
          status: "error",
          output: text,
        });
        return { isError: true, output: [{ type: "text", text }] };
      }
      const text = JSON.stringify({
        local,
        timeZone,
        timeZoneName: zoneName,
        utc: now.toISOString(),
        epochMs: now.getTime(),
      });
      deps.recordToolCall({
        runId,
        callId: api.callId,
        toolName: "current_time",
        status: "finished",
        output: text,
      });
      return { output: [{ type: "text", text }] };
    },
    cancel: async (_args, api) => {
      deps.recordToolCall({
        runId: deps.currentRun()?.id ?? null,
        callId: api.callId,
        toolName: "current_time",
        status: "error",
        output: "cancelled",
      });
    },
  });

export function createToolRegistry(deps: ToolDeps): BotToolRegistry {
  const tools = {
    current_time: currentTimeTool(deps),
  } as const;
  return {
    names: Object.keys(tools) as BotToolName[],
    tools,
    extension: defineExtension({
      name: "tinybot-tools",
      tools: Object.values(tools),
    }),
  };
}
