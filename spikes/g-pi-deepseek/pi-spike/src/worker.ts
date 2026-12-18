import { DurableObject } from "cloudflare:workers";
import { Lifecycle } from "agents/lifecycle";
import { PiHarness } from "agents/harness/pi";
import {
  createRegistry,
  defineExtension,
  defineSignal,
  defineTool,
  Harness,
  section,
  type Extension,
  type TaskId,
  type ToolExecutionResult,
  type ToolPark,
  type ToolRegistration,
} from "@earendil-works/pi-durable";
import {
  createModels,
  fauxAssistantMessage,
  fauxProvider,
  fauxToolCall,
  getCurrentSystemPrompt,
  getCurrentTools,
  type AssistantMessage,
  type FauxProviderHandle,
  type TranscriptContext,
} from "@earendil-works/pi-ai";
import { bool, num, obj, opt, str } from "@earendil-works/pi-schema";

export interface Env {
  BOT_DO: DurableObjectNamespace<BotDO>;
}

/** Durable signal delivered by Hub when an owner approves/denies an Ask tool. */
export const ApprovalSignal = defineSignal({
  name: "tinybot.approval",
  version: 1,
  schema: obj({
    approved: bool(),
    surface: str(),
  }),
});

/** Durable signal delivered by Hub when a long-running node job finishes. */
export const AsyncJobSignal = defineSignal({
  name: "tinybot.async_job",
  version: 1,
  schema: obj({
    status: str(),
    output: str(),
  }),
});

export type BrokerToolBehavior =
  | "instant_ok"
  | "slow_blocking"
  | "park_for_approval"
  | "park_for_async_job"
  | "screenshot_1mib";

export interface BrokerToolSpec {
  readonly name: string;
  readonly description: string;
  readonly replay: "safe" | "unsafe";
  readonly behavior: BrokerToolBehavior;
  /** Optional raw byte size for screenshot_1mib behavior (defaults to 1 MiB = 1_048_576 bytes). */
  readonly payloadBytes?: number;
}

export interface RecordedModelRequest {
  readonly callIndex: number;
  readonly toolNames: string[];
  readonly systemPrompt: string;
  readonly messageCount: number;
  readonly imagePayloadSizes: number[];
  readonly toolResultCallIds: string[];
}

export interface BrokerAuditRow {
  readonly id: number;
  readonly call_id: string;
  readonly task_id: number;
  readonly tool_name: string;
  readonly event: string;
  readonly detail: string;
}

export interface ParkedHandle {
  readonly taskId: TaskId;
  readonly callId: string;
  readonly toolName: string;
}

export type ScriptedTurn =
  | { readonly kind: "text"; readonly text: string }
  | {
      readonly kind: "toolCall";
      readonly name: string;
      readonly args: Record<string, string | number | boolean | null>;
      readonly id: string;
    };

const DEFAULT_BROKER_SPECS: readonly BrokerToolSpec[] = [
  {
    name: "cua_screenshot",
    description: "Capture a screenshot from a paired machine (read-only broker stub).",
    replay: "safe",
    behavior: "instant_ok",
  },
  {
    name: "cua_click",
    description: "Click a target on a paired machine (mutating broker stub).",
    replay: "unsafe",
    behavior: "instant_ok",
  },
  {
    name: "fs_read",
    description: "Read a file from an authorized folder alias on a paired machine.",
    replay: "safe",
    behavior: "instant_ok",
  },
  {
    name: "memory_save",
    description: "Save a durable bot or global memory entry via the Hub.",
    replay: "unsafe",
    behavior: "instant_ok",
  },
];

/**
 * Generates deterministic valid-base64 payload representing a binary screenshot
 * of `rawByteLength` bytes (base64 length = 4 * ceil(rawByteLength / 3)).
 */
export function makeSyntheticScreenshotBase64(rawByteLength: number): string {
  const bytes = new Uint8Array(rawByteLength);
  const pngHeader = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
  bytes.set(pngHeader, 0);
  for (let i = pngHeader.length; i < rawByteLength; i++) {
    bytes[i] = (i * 31 + 17) & 0xff;
  }
  const chunkSize = 0x8000;
  let binary = "";
  for (let offset = 0; offset < bytes.length; offset += chunkSize) {
    const slice = bytes.subarray(offset, offset + chunkSize);
    binary += String.fromCharCode(...slice);
  }
  return btoa(binary);
}

function buildAssistantMessage(turn: ScriptedTurn): AssistantMessage {
  if (turn.kind === "text") {
    return fauxAssistantMessage(turn.text);
  }
  return fauxAssistantMessage([fauxToolCall(turn.name, turn.args, { id: turn.id })], {
    stopReason: "toolUse",
  });
}

/**
 * Minimal Bot Durable Object validating Gate G-pi:
 * - Hosts `PiHarness` (`agents/harness/pi`) over DO SQLite (`pi_*` tables)
 * - Registers ONLY broker tool stubs (zero Workspace, Container, or shell `env`)
 * - Supports dynamic `ToolRegistration` replacement per run
 * - Exercises replay: safe|unsafe, durable signal parks across REAL DO eviction
 *   (`evictDurableObject`), cancellation, multi-session isolation, and 1 MiB screenshot headroom.
 */
export class BotDO extends DurableObject<Env> {
  readonly #registry = createRegistry();
  readonly #faux: FauxProviderHandle;
  readonly #models = createModels();
  readonly instanceId = crypto.randomUUID();

  #machinePromptLine = "Available machines: mbp (macOS, online; screen · folders) · default mbp";
  #observedEnvInsideTool: unknown = "UNSET";
  #slowCallHolders = new Map<
    string,
    { started: Promise<void>; resolveStarted: () => void; release: () => void }
  >();

  readonly pi: PiHarness;
  readonly lifecycle: Lifecycle<Env>;

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);

    this.#ensureSpikeTables();

    // Restore persisted broker specs and prompt line after a real DO eviction!
    const savedSpecs = this.#getKv("broker_specs");
    const initialSpecs: readonly BrokerToolSpec[] = savedSpecs
      ? (JSON.parse(savedSpecs) as BrokerToolSpec[])
      : DEFAULT_BROKER_SPECS;
    const savedPrompt = this.#getKv("machine_prompt");
    if (savedPrompt !== undefined) {
      this.#machinePromptLine = savedPrompt;
    }

    this.#faux = fauxProvider({
      provider: "mock-deepseek",
      models: [
        {
          id: "deepseek-flash",
          name: "Mock DeepSeek 4.1 Flash 1214",
          reasoning: true,
          input: ["text", "image"],
          contextWindow: 1_000_000,
          maxTokens: 64_000,
        },
      ],
    });
    this.#models.setProvider(this.#faux.provider);

    // Re-hydrate any remaining scripted model turns after a real DO eviction!
    this.#bindFauxQueueFromSqlite();

    // Install broker-only extension (no Workspace, no Container, no ExecutionEnv).
    this.#registry.install(this.#buildBrokerExtension(initialSpecs));

    this.pi = new PiHarness({
      defaults: {
        model: { provider: "mock-deepseek", id: "deepseek-flash" },
        thinkingLevel: "off",
      },
      harness: ({ storage, context, instrument }) =>
        Harness.open(
          storage,
          instrument({
            models: this.#models,
            registry: this.#registry,
            // Explicitly omit `env`: cloud Pi harness has no ExecutionEnv / shell.
            settings: {
              toolExecution: "sequential",
              retry: { enabled: false, maxRetries: 0, baseDelayMs: 10 },
            },
          }),
          context
        ),
    });

    this.lifecycle = Lifecycle.install(this).use(this.pi);
  }

  #ensureSpikeTables(): void {
    this.ctx.storage.sql.exec(`
      CREATE TABLE IF NOT EXISTS broker_audit (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        call_id TEXT NOT NULL,
        task_id INTEGER NOT NULL,
        tool_name TEXT NOT NULL,
        event TEXT NOT NULL,
        detail TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS spike_kv (
        k TEXT PRIMARY KEY,
        v TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS spike_script_queue (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        turn_json TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS spike_model_requests (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        req_json TEXT NOT NULL
      );
    `);
  }

  #getKv(key: string): string | undefined {
    const rows = this.ctx.storage.sql
      .exec<{ v: string }>("SELECT v FROM spike_kv WHERE k = ?", key)
      .toArray();
    return rows[0]?.v;
  }

  #setKv(key: string, value: string): void {
    this.ctx.storage.sql.exec(
      "INSERT INTO spike_kv (k, v) VALUES (?, ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v",
      key,
      value
    );
  }

  #recordAudit(
    callId: string,
    taskId: number,
    toolName: string,
    event: string,
    detail: Record<string, unknown> = {}
  ): void {
    this.ctx.storage.sql.exec(
      "INSERT INTO broker_audit (call_id, task_id, tool_name, event, detail) VALUES (?, ?, ?, ?, ?)",
      callId,
      taskId,
      toolName,
      event,
      JSON.stringify(detail)
    );
  }

  #bindFauxQueueFromSqlite(): void {
    const queuedCount =
      this.ctx.storage.sql
        .exec<{ cnt: number }>("SELECT COUNT(*) AS cnt FROM spike_script_queue")
        .toArray()[0]?.cnt ?? 0;

    if (queuedCount === 0) {
      return;
    }

    const steps = Array.from({ length: queuedCount }, () => (ctx: TranscriptContext) => {
      const nextRow = this.ctx.storage.sql
        .exec<{ id: number; turn_json: string }>(
          "SELECT id, turn_json FROM spike_script_queue ORDER BY id ASC LIMIT 1"
        )
        .toArray()[0];
      if (!nextRow) {
        return fauxAssistantMessage("No scripted response remaining.");
      }
      this.ctx.storage.sql.exec("DELETE FROM spike_script_queue WHERE id = ?", nextRow.id);

      const imagePayloadSizes: number[] = [];
      const toolResultCallIds: string[] = [];
      for (const msg of ctx.messages) {
        if (msg.role === "toolResult") {
          toolResultCallIds.push(msg.toolCallId);
          for (const block of msg.content) {
            if (block.type === "image") {
              imagePayloadSizes.push(block.data.length);
            }
          }
        }
      }

      const existingCount =
        this.ctx.storage.sql
          .exec<{ cnt: number }>("SELECT COUNT(*) AS cnt FROM spike_model_requests")
          .toArray()[0]?.cnt ?? 0;

      const recorded: RecordedModelRequest = {
        callIndex: existingCount,
        toolNames: getCurrentTools(ctx.messages).map((t) => t.name),
        systemPrompt: getCurrentSystemPrompt(ctx.messages),
        messageCount: ctx.messages.length,
        imagePayloadSizes,
        toolResultCallIds,
      };
      this.ctx.storage.sql.exec(
        "INSERT INTO spike_model_requests (req_json) VALUES (?)",
        JSON.stringify(recorded)
      );

      const turn = JSON.parse(nextRow.turn_json) as ScriptedTurn;
      return buildAssistantMessage(turn);
    });

    this.#faux.setResponses(steps);
  }

  #buildBrokerExtension(specs: readonly BrokerToolSpec[]): Extension {
    const tools: ToolRegistration[] = specs.map((spec) =>
      defineTool({
        name: spec.name,
        description: spec.description,
        replay: spec.replay,
        parameters: obj({
          machine: opt(str()),
          target: opt(str()),
          payloadBytes: opt(num()),
        }),
        execute: async (args, api, context): Promise<ToolExecutionResult | ToolPark> => {
          this.#observedEnvInsideTool = api.env;

          if (spec.behavior === "instant_ok") {
            this.#recordAudit(api.callId, api.taskId, spec.name, "executed", {
              machine: args.machine ?? "mbp",
              target: args.target ?? null,
              wake: api.wake ?? null,
            });
            return {
              output: [
                {
                  type: "text",
                  text: JSON.stringify({
                    ok: true,
                    tool: spec.name,
                    callId: api.callId,
                    machine: args.machine ?? "mbp",
                  }),
                },
              ],
            };
          }

          if (spec.behavior === "slow_blocking") {
            // Check durable audit log to distinguish first attempt vs safe replay after eviction.
            const priorDispatches =
              this.ctx.storage.sql
                .exec<{ cnt: number }>(
                  "SELECT COUNT(*) AS cnt FROM broker_audit WHERE call_id = ? AND event = 'dispatched'",
                  api.callId
                )
                .toArray()[0]?.cnt ?? 0;

            this.#recordAudit(api.callId, api.taskId, spec.name, "dispatched", {
              replay: spec.replay,
              machine: args.machine ?? "mbp",
              attempt: priorDispatches + 1,
            });

            if (priorDispatches === 0) {
              let resolveStarted!: () => void;
              let release!: () => void;
              const started = new Promise<void>((r) => {
                resolveStarted = r;
              });
              const waitRelease = new Promise<void>((r) => {
                release = r;
              });
              const holder = { started, resolveStarted, release };
              this.#slowCallHolders.set(api.callId, holder);
              holder.resolveStarted();
              await new Promise<void>((resolve, reject) => {
                if (context.abortSignal?.aborted) {
                  reject(new Error("aborted"));
                  return;
                }
                const onAbort = () => reject(new Error("aborted"));
                context.abortSignal?.addEventListener("abort", onAbort, { once: true });
                waitRelease.then(() => {
                  context.abortSignal?.removeEventListener("abort", onAbort);
                  resolve();
                });
              });
            } else {
              // On safe replay after eviction, Hub returns idempotent cached result immediately!
              this.#recordAudit(api.callId, api.taskId, spec.name, "replayed_safe", {
                callId: api.callId,
              });
            }

            return {
              output: [
                {
                  type: "text",
                  text: JSON.stringify({
                    ok: true,
                    tool: spec.name,
                    callId: api.callId,
                    recovered: true,
                  }),
                },
              ],
            };
          }

          if (spec.behavior === "park_for_approval") {
            const checkpoint = api.checkpoint as { stage?: string } | undefined;
            if (checkpoint?.stage !== "awaiting_approval") {
              this.#recordAudit(api.callId, api.taskId, spec.name, "approval_requested", {
                target: args.target ?? null,
                instanceId: this.instanceId,
              });
              this.#appendParkedHandle({
                taskId: api.taskId,
                callId: api.callId,
                toolName: spec.name,
              });
              return {
                kind: "sleep",
                checkpoint: { stage: "awaiting_approval", callId: api.callId },
                signals: [ApprovalSignal.key(api.callId)],
              };
            }

            const sig = await api.readSignal(ApprovalSignal, api.callId, context);
            if (sig?.kind === "value" && sig.value.approved) {
              this.#recordAudit(api.callId, api.taskId, spec.name, "executed_after_approval", {
                surface: sig.value.surface,
                instanceId: this.instanceId,
              });
              return {
                output: [
                  {
                    type: "text",
                    text: JSON.stringify({
                      ok: true,
                      approved: true,
                      surface: sig.value.surface,
                      callId: api.callId,
                    }),
                  },
                ],
              };
            }

            this.#recordAudit(api.callId, api.taskId, spec.name, "approval_denied", {});
            return {
              isError: true,
              output: [{ type: "text", text: "Action denied by owner." }],
            };
          }

          if (spec.behavior === "park_for_async_job") {
            const checkpoint = api.checkpoint as { dispatched?: boolean } | undefined;
            if (!checkpoint?.dispatched) {
              this.#recordAudit(api.callId, api.taskId, spec.name, "async_dispatched", {
                machine: args.machine ?? "mbp",
                instanceId: this.instanceId,
              });
              this.#appendParkedHandle({
                taskId: api.taskId,
                callId: api.callId,
                toolName: spec.name,
              });
              return {
                kind: "sleep",
                checkpoint: { dispatched: true, callId: api.callId },
                signals: [AsyncJobSignal.key(api.callId)],
              };
            }

            const sig = await api.readSignal(AsyncJobSignal, api.callId, context);
            if (sig?.kind === "value") {
              this.#recordAudit(api.callId, api.taskId, spec.name, "async_completed", {
                status: sig.value.status,
                instanceId: this.instanceId,
              });
              return {
                isError: sig.value.status !== "ok",
                output: [{ type: "text", text: sig.value.output }],
              };
            }

            return {
              isError: true,
              output: [{ type: "text", text: "Async job signal missing or expired." }],
            };
          }

          if (spec.behavior === "screenshot_1mib") {
            const byteLen = args.payloadBytes ?? spec.payloadBytes ?? 1_048_576;
            const b64 = makeSyntheticScreenshotBase64(byteLen);
            this.#recordAudit(api.callId, api.taskId, spec.name, "screenshot_captured", {
              rawBytes: byteLen,
              base64Chars: b64.length,
            });
            return {
              output: [
                {
                  type: "text",
                  text: `Captured ${byteLen}-byte screenshot from ${args.machine ?? "mbp"}.`,
                },
                { type: "image", mimeType: "image/png", data: b64 },
              ],
            };
          }

          return { output: [{ type: "text", text: "ok" }] };
        },
        cancel: async (_args, api) => {
          this.#recordAudit(api.callId, api.taskId, spec.name, "cancelled", {
            checkpoint: api.checkpoint ?? null,
          });
        },
      })
    );

    return defineExtension({
      name: "hub-broker",
      tools,
      sections: [section("machines", () => this.#machinePromptLine)],
    });
  }

  #appendParkedHandle(handle: ParkedHandle): void {
    const existing = this.getParkedHandles();
    existing.push(handle);
    this.#setKv("parked_handles", JSON.stringify(existing));
  }

  /** Look up a currently registered ToolRegistration by name (for per-session modelTools filtering). */
  getRegisteredTools(names: readonly string[]): ToolRegistration[] {
    const allowed = new Set(names);
    return this.#registry
      .snapshot()
      .tools()
      .map((entry) => entry.tool)
      .filter((t) => allowed.has(t.name));
  }

  /** Replace the dynamic broker tool set before a run starts (no Harness reopen required). */
  setBrokerTools(specs: readonly BrokerToolSpec[], machinePromptLine?: string): void {
    this.#setKv("broker_specs", JSON.stringify(specs));
    if (machinePromptLine !== undefined) {
      this.#machinePromptLine = machinePromptLine;
      this.#setKv("machine_prompt", machinePromptLine);
    }
    this.#registry.install(this.#buildBrokerExtension(specs));
  }

  /** Persist scripted model turns in SQLite so they survive real DO eviction. */
  scriptModelTurns(turns: readonly ScriptedTurn[]): void {
    this.ctx.storage.sql.exec("DELETE FROM spike_script_queue");
    for (const turn of turns) {
      this.ctx.storage.sql.exec(
        "INSERT INTO spike_script_queue (turn_json) VALUES (?)",
        JSON.stringify(turn)
      );
    }
    this.#bindFauxQueueFromSqlite();
  }

  getRecordedRequests(): RecordedModelRequest[] {
    return this.ctx.storage.sql
      .exec<{ req_json: string }>("SELECT req_json FROM spike_model_requests ORDER BY id ASC")
      .toArray()
      .map((row) => JSON.parse(row.req_json) as RecordedModelRequest);
  }

  getObservedEnvInsideTool(): unknown {
    return this.#observedEnvInsideTool;
  }

  getAuditRows(): BrokerAuditRow[] {
    const rows = this.ctx.storage.sql
      .exec<{
        id: number;
        call_id: string;
        task_id: number;
        tool_name: string;
        event: string;
        detail: string;
      }>("SELECT id, call_id, task_id, tool_name, event, detail FROM broker_audit ORDER BY id ASC")
      .toArray();
    return rows.map((r) => ({ ...r }));
  }

  getParkedHandles(): ParkedHandle[] {
    const raw = this.#getKv("parked_handles");
    return raw ? (JSON.parse(raw) as ParkedHandle[]) : [];
  }

  async waitForSlowCallDispatched(callId: string, timeoutMs = 5000): Promise<void> {
    const deadline = Date.now() + timeoutMs;
    while (!this.#slowCallHolders.has(callId)) {
      if (Date.now() > deadline) {
        throw new Error(`Timed out waiting for slow call ${callId} to dispatch`);
      }
      await new Promise((r) => setTimeout(r, 10));
    }
    await this.#slowCallHolders.get(callId)!.started;
  }

  /**
   * Simulate abrupt mid-call eviction by disposing PiHarness while a tool is
   * in flight (leaving `status='running'`, `phase='execute'` in DO SQLite).
   */
  async simulateInFlightEviction(): Promise<void> {
    await this.pi.dispose();
  }

  inspectPiTasksSql(): Array<{ id: number; kind: string; status: string; state: string }> {
    return this.ctx.storage.sql
      .exec<{ id: number; kind: string; status: string; state: string }>(
        "SELECT id, kind, status, record AS state FROM pi_tasks ORDER BY id ASC"
      )
      .toArray()
      .map((r) => ({ ...r }));
  }

  inspectPiEntriesSizes(): Array<{ id: number; kind: string; bytes: number }> {
    return this.ctx.storage.sql
      .exec<{ id: number; kind: string; bytes: number }>(
        "SELECT id, CAST(json_extract(record, '$.kind') AS TEXT) AS kind, LENGTH(CAST(record AS BLOB)) AS bytes FROM pi_entries ORDER BY id ASC"
      )
      .toArray()
      .map((r) => ({ ...r }));
  }

  async fetch(request: Request): Promise<Response> {
    return this.lifecycle.fetch(request);
  }
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    const botId = url.searchParams.get("bot") ?? "default";
    const stub = env.BOT_DO.get(env.BOT_DO.idFromName(botId));
    return stub.fetch(request);
  },
};
