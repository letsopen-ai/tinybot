import { describe, expect, it } from "vitest";
import { env } from "cloudflare:workers";
import { evictDurableObject, runDurableObjectAlarm, runInDurableObject } from "cloudflare:test";
import type { EntryRecord } from "@earendil-works/pi-durable";
import type { ToolResultMessage } from "@earendil-works/pi-ai";
import {
  ApprovalSignal,
  AsyncJobSignal,
  BotDO,
  type BrokerToolSpec,
} from "../src/worker";

function findToolResult(messages: readonly EntryRecord[], toolCallId: string): ToolResultMessage | undefined {
  return messages
    .flatMap((e) => e.model ?? [])
    .filter((m): m is ToolResultMessage => m.role === "toolResult")
    .find((m) => m.toolCallId === toolCallId);
}

async function waitUntil(
  predicate: () => Promise<boolean> | boolean,
  timeoutMs = 5000,
  intervalMs = 15
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await predicate()) return;
    await new Promise((r) => setTimeout(r, intervalMs));
  }
  throw new Error(`Condition not met within ${timeoutMs}ms`);
}

describe("Gate G-pi: Cloudflare agents + @earendil-works/pi-durable inside BotDO", () => {
  it("1. Broker-only surface: model sees ONLY broker stubs (no Workspace, Container, or shell) and unoffered tools fail closed", async () => {
    const stub = env.BOT_DO.get(env.BOT_DO.idFromName("bot-broker-only"));

    const result = await runInDurableObject(stub, async (bot: BotDO) => {
      await bot.lifecycle.start();

      bot.scriptModelTurns([
        { kind: "toolCall", name: "cua_screenshot", args: { machine: "mbp" }, id: "call_shot_1" },
        {
          kind: "toolCall",
          name: "bash",
          args: { target: "rm -rf /" },
          id: "call_hallucinated_bash",
        },
        { kind: "text", text: "Completed using broker tools only." },
      ]);

      const response = await bot.pi.prompt("Take a screenshot of mbp.");
      return {
        response,
        requests: bot.getRecordedRequests(),
        observedEnv: bot.getObservedEnvInsideTool(),
        audit: bot.getAuditRows(),
      };
    });

    expect(result.response.status).toBe("done");
    expect(result.response.text).toBe("Completed using broker tools only.");

    expect(result.requests).toHaveLength(3);
    for (const req of result.requests) {
      expect(req.toolNames).toEqual([
        "cua_screenshot",
        "cua_click",
        "fs_read",
        "memory_save",
      ]);
      expect(req.toolNames).not.toContain("bash");
      expect(req.toolNames).not.toContain("exec");
      expect(req.toolNames).not.toContain("read");
      expect(req.toolNames).not.toContain("write");
      expect(req.toolNames).not.toContain("edit");
      expect(req.systemPrompt).toContain("Available machines: mbp");
    }

    expect(result.observedEnv).toBeUndefined();
    expect(result.audit.map((r) => r.tool_name)).toEqual(["cua_screenshot"]);

    const toolResults = result.response.messages
      .flatMap((e) => e.model ?? [])
      .filter((m) => m.role === "toolResult");
    const bashResult = toolResults.find((m) => m.toolCallId === "call_hallucinated_bash");
    expect(bashResult).toBeDefined();
    expect(bashResult?.isError).toBe(true);
    const bashText = bashResult?.content
      .filter((c) => c.type === "text")
      .map((c) => c.text)
      .join("\n");
    expect(bashText).toContain("Tool bash is not available");
  });

  it("2. Dynamic ToolRegistration per run: hot-updating tools via registry.install() before each run without reopening Harness", async () => {
    const stub = env.BOT_DO.get(env.BOT_DO.idFromName("bot-dynamic-tools"));

    const outcome = await runInDurableObject(stub, async (bot: BotDO) => {
      await bot.lifecycle.start();

      // Run 1: only screen + folders enabled on mbp
      const run1Specs: BrokerToolSpec[] = [
        { name: "cua_screenshot", description: "Screenshot", replay: "safe", behavior: "instant_ok" },
        { name: "fs_read", description: "Read file", replay: "safe", behavior: "instant_ok" },
      ];
      bot.setBrokerTools(run1Specs, "Available machines: mbp (macOS, online; screen · folders)");
      bot.scriptModelTurns([{ kind: "text", text: "Run 1 done" }]);
      const r1 = await bot.pi.prompt("Run 1");

      // Run 2: user enables Commands + Codex in local settings.toml -> node sends new status
      const run2Specs: BrokerToolSpec[] = [
        ...run1Specs,
        { name: "run_exec", description: "Run allowlisted cmd", replay: "unsafe", behavior: "instant_ok" },
        { name: "agent_codex", description: "Delegate to Codex", replay: "unsafe", behavior: "instant_ok" },
      ];
      bot.setBrokerTools(
        run2Specs,
        "Available machines: mbp (macOS, online; screen · folders · commands · codex)"
      );
      bot.scriptModelTurns([
        {
          kind: "toolCall",
          name: "agent_codex",
          args: { machine: "mbp", target: "run tests" },
          id: "call_codex_1",
        },
        { kind: "text", text: "Run 2 done" },
      ]);
      const r2 = await bot.pi.prompt("Run 2");

      // Run 3: user disables Screen locally -> cua_screenshot removed before run 3
      const run3Specs: BrokerToolSpec[] = run2Specs.filter((s) => s.name !== "cua_screenshot");
      bot.setBrokerTools(
        run3Specs,
        "Available machines: mbp (macOS, online; folders · commands · codex)"
      );
      bot.scriptModelTurns([
        { kind: "toolCall", name: "cua_screenshot", args: { machine: "mbp" }, id: "call_removed_shot" },
        { kind: "text", text: "Run 3 handled removal" },
      ]);
      const r3 = await bot.pi.prompt("Run 3");

      return {
        r1,
        r2,
        r3,
        requests: bot.getRecordedRequests(),
        audit: bot.getAuditRows(),
      };
    });

    expect(outcome.r1.status).toBe("done");
    expect(outcome.r2.status).toBe("done");
    expect(outcome.r3.status).toBe("done");

    expect(outcome.requests[0].toolNames).toEqual(["cua_screenshot", "fs_read"]);
    expect(outcome.requests[0].systemPrompt).toContain("screen · folders");

    expect(outcome.requests[1].toolNames).toEqual([
      "cua_screenshot",
      "fs_read",
      "run_exec",
      "agent_codex",
    ]);
    expect(outcome.requests[1].systemPrompt).toContain("commands · codex");

    expect(outcome.requests[3].toolNames).toEqual(["fs_read", "run_exec", "agent_codex"]);
    expect(outcome.requests[3].toolNames).not.toContain("cua_screenshot");

    expect(outcome.audit.map((a) => a.tool_name)).toEqual(["agent_codex"]);

    const removedToolResult = findToolResult(outcome.r3.messages, "call_removed_shot");
    expect(removedToolResult?.isError).toBe(true);
  });

  it("2b. Per-session modelTools scoping isolates offered tools without mutating shared Registry under a parked sibling session", async () => {
    const stub = env.BOT_DO.get(env.BOT_DO.idFromName("bot-per-session-tools"));

    const outcome = await runInDurableObject(stub, async (bot: BotDO) => {
      await bot.lifecycle.start();
      bot.setBrokerTools([
        { name: "cua_click", description: "Click (approval)", replay: "unsafe", behavior: "park_for_approval" },
        { name: "fs_read", description: "Read file", replay: "safe", behavior: "instant_ok" },
      ]);

      // Session A gets both tools and parks on cua_click
      const sessionA = await bot.pi.sessions.create();
      // Session B is restricted via agent.modelTools to ONLY fs_read
      const sessionB = await bot.pi.sessions.create({
        agent: { modelTools: bot.getRegisteredTools(["fs_read"]) },
      });

      bot.scriptModelTurns([
        { kind: "toolCall", name: "cua_click", args: { machine: "mbp", target: "Save" }, id: "call_sibling_park_1" },
        { kind: "text", text: "Session B answered with fs_read only." },
        { kind: "text", text: "Session A finished after approval." },
      ]);

      const receiptA = await sessionA.submit("Click Save");
      await waitUntil(async () => {
        const t = bot.inspectPiTasksSql().find((row) => row.kind === "pi.tool");
        return t?.status === "sleeping";
      });

      // While Session A is parked on cua_click, run Session B with restricted modelTools
      const respB = await sessionB.prompt("Read README");

      // Now approve Session A's parked cua_click — still resolves cleanly because Registry kept cua_click!
      const handle = bot.getParkedHandles()[0];
      await bot.pi.signal(handle.taskId, ApprovalSignal, handle.callId, {
        approved: true,
        surface: "pwa",
      });
      const settledA = await sessionA.wait(receiptA.operationId);

      return {
        respB,
        settledA,
        requests: bot.getRecordedRequests(),
        audit: bot.getAuditRows(),
      };
    });

    expect(outcome.respB.status).toBe("done");
    expect(outcome.settledA.status).toBe("done");
    // Session A saw both tools; Session B saw ONLY fs_read!
    expect(outcome.requests[0].toolNames).toEqual(["cua_click", "fs_read"]);
    expect(outcome.requests[1].toolNames).toEqual(["fs_read"]);
    expect(
      outcome.audit.filter((a) => a.call_id === "call_sibling_park_1").map((a) => a.event)
    ).toEqual(["approval_requested", "executed_after_approval"]);
  });

  it("3a. Eviction during in-flight replay: 'unsafe' tool call NEVER executes twice and preserves tool_call_id", async () => {
    const stub = env.BOT_DO.get(env.BOT_DO.idFromName("bot-evict-unsafe"));

    const beforeEviction = await runInDurableObject(stub, async (bot: BotDO) => {
      await bot.lifecycle.start();
      bot.setBrokerTools([
        {
          name: "cua_click",
          description: "Click button (unsafe/mutating)",
          replay: "unsafe",
          behavior: "slow_blocking",
        },
      ]);

      bot.scriptModelTurns([
        {
          kind: "toolCall",
          name: "cua_click",
          args: { machine: "mbp", target: "Submit" },
          id: "call_unsafe_click_1",
        },
        { kind: "text", text: "Observed interrupted click; not retrying blindly." },
      ]);

      const receipt = await bot.pi.submit("Click Submit on mbp");
      await bot.waitForSlowCallDispatched("call_unsafe_click_1");

      const tasksBefore = bot.inspectPiTasksSql();
      const auditBefore = bot.getAuditRows();

      // Simulate abrupt mid-call DO eviction while tool is in flight
      await bot.simulateInFlightEviction();

      return { receipt, tasksBefore, auditBefore };
    });

    expect(beforeEviction.auditBefore.filter((r) => r.event === "dispatched")).toHaveLength(1);
    const toolTaskBefore = beforeEviction.tasksBefore.find((t) => t.kind === "pi.tool");
    expect(toolTaskBefore?.status).toBe("running");
    expect(toolTaskBefore?.state).toContain('"phase":"execute"');
    expect(toolTaskBefore?.state).toContain('"replay":"unsafe"');

    // Wake DO via real Durable Object alarm
    await runDurableObjectAlarm(stub);

    const afterWake = await runInDurableObject(stub, async (bot: BotDO) => {
      const settled = await bot.pi.wait(beforeEviction.receipt.operationId);
      const messages = await bot.pi.messages();
      return {
        settled,
        messages,
        audit: bot.getAuditRows(),
        requests: bot.getRecordedRequests(),
      };
    });

    expect(afterWake.settled.status).toBe("done");
    expect(afterWake.settled.text).toBe("Observed interrupted click; not retrying blindly.");

    // CRITICAL INVARIANT: External Hub dispatch happened STRICTLY ONCE — never replayed!
    const dispatches = afterWake.audit.filter(
      (r) => r.call_id === "call_unsafe_click_1" && r.event === "dispatched"
    );
    expect(dispatches).toHaveLength(1);

    const toolResult = findToolResult(afterWake.messages, "call_unsafe_click_1");
    expect(toolResult).toBeDefined();
    expect(toolResult?.isError).toBe(true);
    const resultText = toolResult?.content
      .filter((c) => c.type === "text")
      .map((c) => c.text)
      .join("\n");
    expect(resultText).toContain("was interrupted and may have partially run");
    expect(afterWake.requests[1].toolResultCallIds).toContain("call_unsafe_click_1");
  });

  it("3b. Eviction during in-flight replay: 'safe' tool call automatically replays with identical tool_call_id", async () => {
    const stub = env.BOT_DO.get(env.BOT_DO.idFromName("bot-evict-safe"));

    const beforeEviction = await runInDurableObject(stub, async (bot: BotDO) => {
      await bot.lifecycle.start();
      bot.setBrokerTools([
        {
          name: "cua_screenshot",
          description: "Screenshot (safe/readonly)",
          replay: "safe",
          behavior: "slow_blocking",
        },
      ]);

      bot.scriptModelTurns([
        { kind: "toolCall", name: "cua_screenshot", args: { machine: "mbp" }, id: "call_safe_shot_1" },
        { kind: "text", text: "Got screenshot after eviction recovery." },
      ]);

      const receipt = await bot.pi.submit("Take a screenshot");
      await bot.waitForSlowCallDispatched("call_safe_shot_1");
      await bot.simulateInFlightEviction();

      return { receipt };
    });

    await runDurableObjectAlarm(stub);

    const afterWake = await runInDurableObject(stub, async (bot: BotDO) => {
      const settled = await bot.pi.wait(beforeEviction.receipt.operationId);
      const messages = await bot.pi.messages();
      return {
        settled,
        messages,
        audit: bot.getAuditRows(),
      };
    });

    expect(afterWake.settled.status).toBe("done");
    expect(afterWake.settled.text).toBe("Got screenshot after eviction recovery.");

    const safeEvents = afterWake.audit.filter((r) => r.call_id === "call_safe_shot_1");
    expect(safeEvents.map((e) => e.event)).toEqual(["dispatched", "dispatched", "replayed_safe"]);

    const toolResult = findToolResult(afterWake.messages, "call_safe_shot_1");
    expect(toolResult?.isError).toBe(false);
    const resultText = toolResult?.content
      .filter((c) => c.type === "text")
      .map((c) => c.text)
      .join("");
    expect(resultText).toContain('"callId":"call_safe_shot_1"');
    expect(resultText).toContain('"recovered":true');
  });

  it("3c. REAL DO eviction (evictDurableObject) during approval wait: hibernates cleanly, reconstructs fresh BotDO, resumes on ApprovalSignal, executes ONCE", async () => {
    const stub = env.BOT_DO.get(env.BOT_DO.idFromName("bot-real-evict-approval"));

    const parked = await runInDurableObject(stub, async (bot: BotDO) => {
      await bot.lifecycle.start();
      bot.setBrokerTools([
        {
          name: "cua_click",
          description: "Click requiring owner approval",
          replay: "unsafe",
          behavior: "park_for_approval",
        },
      ]);

      bot.scriptModelTurns([
        {
          kind: "toolCall",
          name: "cua_click",
          args: { machine: "mbp", target: "Pay $10" },
          id: "call_approval_1",
        },
        { kind: "text", text: "Payment click approved and executed." },
      ]);

      const receipt = await bot.pi.submit("Click Pay $10 on mbp");
      await waitUntil(async () => {
        const tasks = bot.inspectPiTasksSql();
        const t = tasks.find((row) => row.kind === "pi.tool");
        return t?.status === "sleeping";
      });

      const pi = await bot.pi.pi();
      const wakeWhileParked = pi.wake();
      const handle = bot.getParkedHandles()[0];
      return { receipt, wakeWhileParked, handle, instanceIdBefore: bot.instanceId };
    });

    expect(parked.wakeWhileParked.active).toBe(false);
    expect(parked.handle.callId).toBe("call_approval_1");

    // REAL Cloudflare Durable Object teardown & memory wipe via Miniflare!
    await evictDurableObject(stub);

    // Owner approves later on phone PWA -> Hub delivers signal to freshly reconstructed BotDO
    const signalOutcome = await runInDurableObject(stub, async (bot: BotDO) => {
      const result = await bot.pi.signal(
        parked.handle.taskId,
        ApprovalSignal,
        parked.handle.callId,
        {
          approved: true,
          surface: "pwa",
        }
      );
      return { result, instanceIdAfter: bot.instanceId };
    });

    expect(signalOutcome.result).toBe("delivered");
    // Proves a brand-new Durable Object JS instance was constructed after real eviction!
    expect(signalOutcome.instanceIdAfter).not.toBe(parked.instanceIdBefore);

    await runDurableObjectAlarm(stub);

    const finished = await runInDurableObject(stub, async (bot: BotDO) => {
      const settled = await bot.pi.wait(parked.receipt.operationId);
      const messages = await bot.pi.messages();
      return { settled, messages, audit: bot.getAuditRows() };
    });

    expect(finished.settled.status).toBe("done");
    expect(finished.settled.text).toBe("Payment click approved and executed.");
    expect(
      finished.audit.filter((a) => a.call_id === "call_approval_1").map((a) => a.event)
    ).toEqual(["approval_requested", "executed_after_approval"]);
  });

  it("3d. REAL DO eviction (evictDurableObject) during long-running async node job (agent_codex): dispatches ONCE, resumes on AsyncJobSignal", async () => {
    const stub = env.BOT_DO.get(env.BOT_DO.idFromName("bot-real-evict-long-job"));

    const parked = await runInDurableObject(stub, async (bot: BotDO) => {
      await bot.lifecycle.start();
      bot.setBrokerTools([
        {
          name: "agent_codex",
          description: "Long-running Codex CLI delegation on paired machine",
          replay: "unsafe",
          behavior: "park_for_async_job",
        },
      ]);

      bot.scriptModelTurns([
        {
          kind: "toolCall",
          name: "agent_codex",
          args: { machine: "mbp", target: "refactor module" },
          id: "call_codex_long_1",
        },
        { kind: "text", text: "Codex finished refactoring." },
      ]);

      const receipt = await bot.pi.submit("Run codex refactor on mbp");
      await waitUntil(async () => {
        const t = bot.inspectPiTasksSql().find((row) => row.kind === "pi.tool");
        return t?.status === "sleeping";
      });

      return { receipt, handle: bot.getParkedHandles()[0], instanceIdBefore: bot.instanceId };
    });

    // REAL Durable Object eviction while local Codex CLI runs for tens of minutes
    await evictDurableObject(stub);

    const signalRes = await runInDurableObject(stub, async (bot: BotDO) => {
      const sig = await bot.pi.signal(parked.handle.taskId, AsyncJobSignal, parked.handle.callId, {
        status: "ok",
        output: "Exit 0: 14 tests passed",
      });
      return { sig, instanceIdAfter: bot.instanceId };
    });
    expect(signalRes.sig).toBe("delivered");
    expect(signalRes.instanceIdAfter).not.toBe(parked.instanceIdBefore);

    await runDurableObjectAlarm(stub);

    const finished = await runInDurableObject(stub, async (bot: BotDO) => {
      const settled = await bot.pi.wait(parked.receipt.operationId);
      return { settled, audit: bot.getAuditRows() };
    });

    expect(finished.settled.status).toBe("done");
    expect(finished.settled.text).toBe("Codex finished refactoring.");
    expect(
      finished.audit.filter((a) => a.call_id === "call_codex_long_1").map((a) => a.event)
    ).toEqual(["async_dispatched", "async_completed"]);
  });

  it("4. Run cancellation: session.abort() invokes tool.cancel(), withdraws queued follow-ups, and leaves session reusable", async () => {
    const stub = env.BOT_DO.get(env.BOT_DO.idFromName("bot-cancel"));

    const result = await runInDurableObject(stub, async (bot: BotDO) => {
      await bot.lifecycle.start();
      bot.setBrokerTools([
        {
          name: "cua_click",
          description: "Parked click",
          replay: "unsafe",
          behavior: "park_for_approval",
        },
      ]);

      bot.scriptModelTurns([
        {
          kind: "toolCall",
          name: "cua_click",
          args: { machine: "mbp", target: "Delete" },
          id: "call_cancel_1",
        },
        { kind: "text", text: "Fresh turn succeeded after cancellation." },
      ]);

      const firstReceipt = await bot.pi.submit("Delete the draft");
      await waitUntil(async () => {
        const t = bot.inspectPiTasksSql().find((row) => row.kind === "pi.tool");
        return t?.status === "sleeping";
      });

      const queuedReceipt = await bot.pi.submit("Follow-up message while busy", {
        whenBusy: "followUp",
      });

      await bot.pi.abort();

      const firstSettled = await bot.pi.wait(firstReceipt.operationId);
      const queuedSettled = await bot.pi.wait(queuedReceipt.operationId);
      const busyAfterAbort = await bot.pi.session().busy();

      const freshPrompt = await bot.pi.prompt("Are you ready now?");

      return {
        firstSettled,
        queuedSettled,
        busyAfterAbort,
        freshPrompt,
        audit: bot.getAuditRows(),
      };
    });

    expect(result.firstSettled.status).toBe("unanswered");
    expect(result.firstSettled.reason).toBe("aborted");
    expect(result.queuedSettled.status).toBe("unanswered");
    expect(result.queuedSettled.reason).toBe("aborted");
    expect(result.busyAfterAbort).toBe(false);

    expect(
      result.audit.filter((a) => a.call_id === "call_cancel_1").map((a) => a.event)
    ).toEqual(["approval_requested", "cancelled"]);

    expect(result.freshPrompt.status).toBe("done");
    expect(result.freshPrompt.text).toBe("Fresh turn succeeded after cancellation.");
  });

  it("5. Multi-session transcript isolation inside a single Bot DO (15 Dec addendum)", async () => {
    const stub = env.BOT_DO.get(env.BOT_DO.idFromName("bot-multi-session"));

    const result = await runInDurableObject(stub, async (bot: BotDO) => {
      await bot.lifecycle.start();

      const root = (await bot.pi.root()).session;
      const sessionA = await bot.pi.sessions.create();
      const sessionB = await bot.pi.sessions.create();

      bot.scriptModelTurns([
        { kind: "text", text: "Reply in root session" },
        { kind: "text", text: "Reply in session A" },
        { kind: "text", text: "Reply in session B" },
        { kind: "text", text: "Second reply in session B" },
      ]);

      await root.prompt("Root secret: ALPHA");
      await sessionA.prompt("Session A secret: BRAVO");
      await sessionB.prompt("Session B secret: CHARLIE");

      await sessionA.reset("New handoff for A");
      await sessionB.prompt("Follow-up in session B");

      return {
        sessions: await bot.pi.sessions.list(),
        rootMsgs: await root.messages(),
        aMsgs: await sessionA.messages(),
        bMsgs: await sessionB.messages(),
        aId: sessionA.id,
        bId: sessionB.id,
      };
    });

    expect(result.sessions.map((s) => s.id)).toEqual(["1", result.aId, result.bId]);

    const stringifyMsgs = (msgs: typeof result.rootMsgs) => JSON.stringify(msgs);
    expect(stringifyMsgs(result.rootMsgs)).toContain("ALPHA");
    expect(stringifyMsgs(result.rootMsgs)).not.toContain("BRAVO");
    expect(stringifyMsgs(result.rootMsgs)).not.toContain("CHARLIE");

    expect(stringifyMsgs(result.aMsgs)).not.toContain("BRAVO");
    expect(stringifyMsgs(result.aMsgs)).toContain("New handoff for A");
    expect(stringifyMsgs(result.aMsgs)).not.toContain("CHARLIE");

    expect(stringifyMsgs(result.bMsgs)).toContain("CHARLIE");
    expect(stringifyMsgs(result.bMsgs)).toContain("Second reply in session B");
    expect(stringifyMsgs(result.bMsgs)).not.toContain("ALPHA");
    expect(stringifyMsgs(result.bMsgs)).not.toContain("BRAVO");
  });

  it("6. Memory headroom: 4x 1 MiB raw (~1.33 MiB base64 each) screenshots stay cleanly under DO SQLite 2 MiB row limit and 128 MB DO memory limit", async () => {
    const stub = env.BOT_DO.get(env.BOT_DO.idFromName("bot-memory-1mib"));
    const ONE_MIB = 1_048_576;
    const EXPECTED_B64_LEN = Math.ceil(ONE_MIB / 3) * 4;

    const result = await runInDurableObject(stub, async (bot: BotDO) => {
      await bot.lifecycle.start();
      bot.setBrokerTools([
        {
          name: "cua_screenshot",
          description: "Returns a 1 MiB PNG screenshot",
          replay: "safe",
          behavior: "screenshot_1mib",
          payloadBytes: ONE_MIB,
        },
      ]);

      bot.scriptModelTurns([
        { kind: "toolCall", name: "cua_screenshot", args: { machine: "mbp" }, id: "call_shot_1" },
        { kind: "toolCall", name: "cua_screenshot", args: { machine: "mbp" }, id: "call_shot_2" },
        { kind: "toolCall", name: "cua_screenshot", args: { machine: "mbp" }, id: "call_shot_3" },
        { kind: "toolCall", name: "cua_screenshot", args: { machine: "mbp" }, id: "call_shot_4" },
        { kind: "text", text: "Analyzed all four 1 MiB screenshots without OOM." },
      ]);

      const t0 = Date.now();
      const response = await bot.pi.prompt("Inspect 4 screens sequentially");
      const elapsedMs = Date.now() - t0;

      return {
        response,
        elapsedMs,
        requests: bot.getRecordedRequests(),
        entrySizes: bot.inspectPiEntriesSizes(),
      };
    });

    expect(result.response.status).toBe("done");
    expect(result.response.text).toBe("Analyzed all four 1 MiB screenshots without OOM.");

    const finalReq = result.requests[4];
    expect(finalReq.imagePayloadSizes).toEqual([
      EXPECTED_B64_LEN,
      EXPECTED_B64_LEN,
      EXPECTED_B64_LEN,
      EXPECTED_B64_LEN,
    ]);

    const toolResultRows = result.entrySizes.filter((r) => r.kind === "pi.tool-result");
    expect(toolResultRows).toHaveLength(4);
    for (const row of toolResultRows) {
      expect(row.bytes).toBeGreaterThan(EXPECTED_B64_LEN);
      expect(row.bytes).toBeLessThan(2 * 1024 * 1024);
    }
  });
});
