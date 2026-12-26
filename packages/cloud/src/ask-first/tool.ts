/**
 * Native `ask_owner_first` tool.
 *
 * Creates a `kind: "step"` approval in the Hub's existing `approvals` table,
 * with the same passkey proof, digest over all shown facts, 24h expiry, push,
 * Inbox, and chat card. Allows only "Allow once" and "Don't allow".
 *
 * On "Allow once", resumes the run, activates a 10-minute single-use grant
 * scoped to (bot, chat, run, computer, kind), and marks the screen as needing
 * a fresh look before the next changing screen action.
 */

import {
  defineTool,
  type TaskId,
  type ToolExecutionResult,
  type ToolPark,
} from "@earendil-works/pi-durable";
import { arr, obj, oneOf, opt, str } from "@earendil-works/pi-schema";
import {
  STEP_KINDS,
  STEP_KIND_LABELS,
  canonicalJson,
  stepHeadline,
  validateStepInput,
  type ApiApproval,
  type StepKind,
} from "@tinybots/protocol";
import type { ApprovalRecord } from "../hub/store";
import { ApprovalSignal, APPROVAL_TTL_MS, toApiApproval } from "../connectors/approval";
import { PauseSignal, type ToolDeps, type ToolRun } from "../bot/tools";

export const ASK_OWNER_FIRST_TOOL = "ask_owner_first" as const;

export interface StepApprovalToolDeps {
  resolveStepMachine(
    run: ToolRun,
    machineHint?: string,
  ): Promise<{ ok: true; id: string; name: string } | { ok: false; error: string }>;
  createStepApproval(input: {
    runId: string;
    sessionId: string;
    callId: string;
    machineId: string;
    machineName: string;
    stepKind: StepKind;
    question: string;
    target: string;
    argsSummary: string;
    argumentsJson: string;
    createdAt: number;
    expiresAt: number;
  }): Promise<ApprovalRecord>;
  getApproval(approvalId: string): Promise<ApprovalRecord | null>;
  expireApproval(approvalId: string, resolvedAt: number): Promise<ApprovalRecord | null>;
  cancelApproval(approvalId: string, resolvedAt: number): Promise<ApprovalRecord | null>;
  activateStepGrant(approvalId: string): Promise<ApprovalRecord | null>;
  rememberStepApproval(input: {
    approvalId: string;
    taskId: TaskId;
    runId: string;
    callId: string;
  }): void;
  forgetStepApproval(approvalId: string): void;
  appendApprovalEvent(kind: "requested" | "resolved", approval: ApiApproval): void;
  approvalTtlMs(): number;
}

const DESCRIPTION = [
  "Ask the owner before the last step of paying or booking, sending or posting to other people, deleting something that cannot be restored, or changing an account or its security.",
  "Call this right before the final click or command — even when the owner gave exact details.",
  "Do not use it for reading, drafts, saving, or working on your own files.",
  "One question per step with all key facts (amount, recipient, item). Wait for the answer. If denied, do not try another way; say what was not done.",
].join(" ");

type StepCheckpoint =
  | { stage: "step_approval"; approvalId: string }
  | { stage: "step_resume_pause"; approvalId: string };

function isStepCheckpoint(checkpoint: unknown): checkpoint is StepCheckpoint {
  if (!checkpoint || typeof checkpoint !== "object") return false;
  const stage = (checkpoint as Record<string, unknown>).stage;
  return (
    (stage === "step_approval" || stage === "step_resume_pause") &&
    typeof (checkpoint as Record<string, unknown>).approvalId === "string"
  );
}

export const askOwnerFirstTool = (deps: ToolDeps) =>
  defineTool({
    name: ASK_OWNER_FIRST_TOOL,
    description: DESCRIPTION,
    replay: "safe",
    parameters: obj({
      kind: oneOf(STEP_KINDS),
      question: str({
        description: "One short question for the owner (max 160 chars).",
      }),
      facts: opt(
        arr(
          obj({
            label: str({ description: "Short fact label (max 40 chars)." }),
            value: str({ description: "Short fact value (max 120 chars)." }),
          }),
          { description: "Up to 8 key facts such as amount, recipient, or item." },
        ),
      ),
      machine: opt(
        str({
          description: "Computer name from list_computers (optional if only one is available).",
        }),
      ),
      target: str({
        description: "Name of the button or command you will run next (max 120 chars).",
      }),
    }),
    execute: async (args, api, context): Promise<ToolExecutionResult | ToolPark> => {
      const stepDeps = deps.stepApprovals;
      const run = deps.currentRun(api.conversationId);
      const record = (status: "started" | "finished" | "error", output?: string) =>
        deps.recordToolCall({
          runId: run?.id ?? null,
          callId: api.callId,
          toolName: ASK_OWNER_FIRST_TOOL,
          status,
          ...(output === undefined ? {} : { output }),
        });
      const fail = (text: string): ToolExecutionResult => {
        record("error", text);
        return { isError: true, output: [{ type: "text", text }] };
      };
      if (!stepDeps) return fail("ask_owner_first is not available.");
      if (!run) return fail("No active run.");
      if (!(await deps.verifyRunToken(run.id, ASK_OWNER_FIRST_TOOL))) {
        return fail("Run credential is missing or expired.");
      }

      // Resuming from a parked step approval (or waiting out a pause after allow).
      if (isStepCheckpoint(api.checkpoint)) {
        const approvalId = api.checkpoint.approvalId;
        const waitingOnPause = api.checkpoint.stage === "step_resume_pause";
        if (waitingOnPause) {
          await api.readSignal(PauseSignal, run.id, context);
          deps.clearParkedTool(run.id, api.callId);
        }
        const current = await stepDeps.getApproval(approvalId).catch(() => null);
        if (!current) {
          stepDeps.forgetStepApproval(approvalId);
          deps.clearParkedTool(run.id, api.callId);
          return fail("The approval could not be found. Nothing was allowed; do not proceed.");
        }
        const now = deps.now().getTime();
        if (current.status === "pending") {
          const expiresAt = current.expiresAt ?? current.createdAt + APPROVAL_TTL_MS;
          if (expiresAt > now) {
            // Spurious wake while still pending — stay parked.
            return {
              kind: "sleep",
              checkpoint: { stage: "step_approval", approvalId },
              signals: [ApprovalSignal.key(approvalId)],
              until: expiresAt,
            };
          }
          const expired = (await stepDeps.expireApproval(approvalId, now).catch(() => null)) ?? current;
          stepDeps.forgetStepApproval(approvalId);
          deps.clearParkedTool(run.id, api.callId);
          stepDeps.appendApprovalEvent("resolved", toApiApproval(expired));
          const msg = `The owner did not answer in time (expired after 24 hours). "${current.argsSummary}" was not allowed. Stop and report what was not done.`;
          record("finished", msg);
          return { output: [{ type: "text", text: msg }] };
        }

        if (!waitingOnPause) {
          stepDeps.forgetStepApproval(approvalId);
          deps.clearParkedTool(run.id, api.callId);
        }

        if (current.status === "approved" && current.decision === "allow_once") {
          // Do not start the 10-minute grant clock while the run is paused (F13).
          if (run.paused || deps.isPaused(run.id)) {
            deps.parkTool({
              runId: run.id,
              taskId: api.taskId as unknown as TaskId,
              callId: api.callId,
              toolName: ASK_OWNER_FIRST_TOOL,
            });
            return {
              kind: "sleep",
              checkpoint: { stage: "step_resume_pause", approvalId },
              signals: [PauseSignal.key(run.id)],
            };
          }
          let activated: ApprovalRecord | null = null;
          let activateError: unknown = null;
          try {
            activated = await stepDeps.activateStepGrant(approvalId);
          } catch (error) {
            activateError = error;
          }
          const machineName = current.connectorName ?? "the computer";
          const kindLabel = current.stepKind ? STEP_KIND_LABELS[current.stepKind] : "step";
          if (activateError || !activated) {
            const msg =
              `The owner allowed ${kindLabel} on ${machineName}, but the 10-minute grant window could not be started yet. ` +
              `Do not act yet. Retry or ask the owner again.`;
            record("error", msg);
            return { isError: true, output: [{ type: "text", text: msg }] };
          }
          // Emit the resolved event AFTER activation so grantExpiresAt is populated (F15).
          stepDeps.appendApprovalEvent("resolved", toApiApproval(activated));
          if (
            activated.stepGrantResult === "expired" ||
            (activated.stepGrantExpiresAt !== null && activated.stepGrantExpiresAt <= now)
          ) {
            const msg = `The 10-minute window for "${kindLabel}" on ${machineName} expired before continuing. Ask the owner again with ask_owner_first if you still need to do it.`;
            record("finished", msg);
            return { output: [{ type: "text", text: msg }] };
          }
          if (activated.stepGrantResult === "used") {
            const msg = `This allow for "${kindLabel}" on ${machineName} was already used. Ask the owner again if you need another step.`;
            record("finished", msg);
            return { output: [{ type: "text", text: msg }] };
          }
          if (activated.stepGrantExpiresAt === null) {
            const msg =
              `The owner allowed ${kindLabel} on ${machineName}, but the grant is not active (${activated.stepGrantResult ?? "inactive"}). ` +
              `Do not act yet. Ask the owner again if you still need to do it.`;
            record("error", msg);
            return { isError: true, output: [{ type: "text", text: msg }] };
          }
          const msg =
            `Allowed once for ${kindLabel} on ${machineName} (valid for 10 minutes from now, single use). ` +
            `If you are using the screen, take a fresh look first before clicking or pressing a key, because time has passed.`;
          record("finished", msg);
          return { output: [{ type: "text", text: msg }] };
        }

        stepDeps.appendApprovalEvent("resolved", toApiApproval(current));
        if (current.status === "denied") {
          const msg = `Denied by the owner. Do not try another way to do this step. Tell the owner plainly what was not done.`;
          record("finished", msg);
          return { output: [{ type: "text", text: msg }] };
        }

        const msg = `This approval is ${current.status}. Nothing was allowed; do not proceed.`;
        record("finished", msg);
        return { output: [{ type: "text", text: msg }] };
      }

      const ceiling = await deps.checkCeiling(run.id);
      if (ceiling) return fail(ceiling);

      const validated = validateStepInput({
        kind: args.kind,
        question: args.question,
        facts: args.facts,
        target: args.target,
      });
      if (!validated.ok) return fail(validated.error);

      const machine = await stepDeps.resolveStepMachine(run, args.machine);
      if (!machine.ok) return fail(machine.error);

      const createdAt = deps.now().getTime();
      const ttlMs = stepDeps.approvalTtlMs();
      const expiresAt = createdAt + ttlMs;
      const canonicalArgs = {
        kind: validated.kind,
        question: validated.question,
        facts: validated.facts,
        machineId: machine.id,
        machineName: machine.name,
        target: validated.target,
      };
      const argumentsJson = canonicalJson(canonicalArgs);

      record("started");
      let created: ApprovalRecord;
      try {
        created = await stepDeps.createStepApproval({
          runId: run.id,
          sessionId: run.sessionId,
          callId: api.callId,
          machineId: machine.id,
          machineName: machine.name,
          stepKind: validated.kind,
          question: validated.question,
          target: validated.target,
          argsSummary: `${stepHeadline(validated.kind, machine.name)}: ${validated.question}`,
          argumentsJson,
          createdAt,
          expiresAt,
        });
      } catch (error) {
        return fail(
          `Could not ask the owner: ${error instanceof Error ? error.message : "approval could not be stored"}`,
        );
      }

      stepDeps.rememberStepApproval({
        approvalId: created.id,
        taskId: api.taskId as unknown as TaskId,
        runId: run.id,
        callId: api.callId,
      });
      deps.parkTool({
        runId: run.id,
        taskId: api.taskId as unknown as TaskId,
        callId: api.callId,
        toolName: ASK_OWNER_FIRST_TOOL,
      });
      deps.onRunParked?.(run.id);
      stepDeps.appendApprovalEvent("requested", toApiApproval(created));

      return {
        kind: "sleep",
        checkpoint: { stage: "step_approval", approvalId: created.id },
        signals: [ApprovalSignal.key(created.id)],
        until: created.expiresAt ?? expiresAt,
      };
    },
    cancel: async (_args, api) => {
      const stepDeps = deps.stepApprovals;
      const run = deps.currentRun(api.conversationId);
      if (stepDeps && isStepCheckpoint(api.checkpoint)) {
        const approvalId = api.checkpoint.approvalId;
        const cancelled = await stepDeps.cancelApproval(approvalId, deps.now().getTime()).catch(() => null);
        stepDeps.forgetStepApproval(approvalId);
        if (cancelled) stepDeps.appendApprovalEvent("resolved", toApiApproval(cancelled));
      }
      if (run) deps.clearParkedTool(run.id, api.callId);
      deps.recordToolCall({
        runId: run?.id ?? null,
        callId: api.callId,
        toolName: ASK_OWNER_FIRST_TOOL,
        status: "error",
        output: "cancelled",
      });
    },
  });
