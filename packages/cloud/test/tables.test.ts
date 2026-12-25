import { describe, expect, it } from "vitest";
import { expectHubError, hubStub } from "./helpers";

describe("HubStore: devices, invites, model connections and settings", () => {
  it("manages devices and one-time device invites", async () => {
    const stub = hubStub("tables-devices");
    const device = await stub.createDevice({
      id: "dev_1",
      label: "Sunny's iPhone",
      tokenHash: "token_hash_1",
      createdAt: 1_000,
    });
    expect(device.label).toBe("Sunny's iPhone");
    expect(device.revokedAt).toBeNull();
    expect((await stub.getDeviceByTokenHash("token_hash_1"))?.id).toBe("dev_1");

    await expectHubError(
      stub,
      (hub) => hub.createDevice({ label: "Dup", tokenHash: "token_hash_1" }),
      /already exists/,
    );

    const touched = await stub.touchDevice("dev_1", 2_000);
    expect(touched.lastSeenAt).toBe(2_000);

    const invite = await stub.createDeviceInvite({
      codeHash: "invite_hash",
      createdByDeviceId: "dev_1",
      expiresAt: 10_000,
      createdAt: 2_000,
    });
    expect(invite.usedAt).toBeNull();
    await expectHubError(
      stub,
      (hub) =>
        hub.createDeviceInvite({
          codeHash: "invite_bad",
          createdByDeviceId: "missing_device",
          expiresAt: 10_000,
        }),
      /does not exist/,
    );

    const consumed = await stub.consumeDeviceInvite("invite_hash", 3_000);
    expect(consumed.usedAt).toBe(3_000);
    await expectHubError(
      stub,
      (hub) => hub.consumeDeviceInvite("invite_hash", 3_001),
      /already used/,
    );

    await stub.createDeviceInvite({
      codeHash: "invite_expired",
      createdByDeviceId: "dev_1",
      expiresAt: 5_000,
    });
    await expectHubError(
      stub,
      (hub) => hub.consumeDeviceInvite("invite_expired", 5_000),
      /expired/,
    );

    const left = await stub.signOutThisDevice("dev_1");
    expect(left).toMatchObject({ ok: true, result: { id: "dev_1" } });
    expect((await stub.getDevice("dev_1"))!.revokedAt).not.toBeNull();
  });

  it("seeds three cloud model connections, preserves omitted fields and protects secrets", async () => {
    const stub = hubStub("tables-model-connections");
    const seeded = await stub.listModelConnections();
    expect(seeded.map((c) => c.id)).toEqual([
      "ai_gateway",
      "chatgpt_legacy",
      "custom_openai",
      "opencode_go",
      "openrouter",
    ]);
    expect(seeded.map((c) => c.kind)).toEqual([
      "ai_gateway",
      "chatgpt_legacy",
      "custom_openai",
      "opencode_go",
      "openrouter",
    ]);
    expect(seeded.every((c) => c.status === "not_configured")).toBe(true);
    expect(seeded.every((c) => c.hasSecret === false)).toBe(true);
    for (const connection of seeded) {
      expect(connection).not.toHaveProperty("encryptedSecret");
    }

    const initialConfig = JSON.stringify({
      baseUrl: "https://llm.example.com/v1",
      modelId: "sample-model",
    });
    const updated = await stub.upsertModelConnection({
      id: "custom_openai",
      kind: "custom_openai",
      label: "Custom API",
      configJson: initialConfig,
      encryptedSecret: "initial-encrypted-secret",
      status: "key_stored",
      updatedAt: 5_000,
    });
    expect(updated.status).toBe("key_stored");
    expect(updated.hasSecret).toBe(true);
    expect(updated).not.toHaveProperty("encryptedSecret");
    expect(JSON.parse(updated.configJson).baseUrl).toBe("https://llm.example.com/v1");
    expect(await stub.getModelConnectionSecret("custom_openai")).toBe("initial-encrypted-secret");

    // Omitted encryptedSecret and configJson preserve stored values on status updates.
    const statusOnly = await stub.upsertModelConnection({
      id: "custom_openai",
      kind: "custom_openai",
      label: "Custom API",
      status: "connected",
      updatedAt: 6_000,
    });
    expect(statusOnly.hasSecret).toBe(true);
    expect(statusOnly.configJson).toBe(initialConfig);
    expect(await stub.getModelConnectionSecret("custom_openai")).toBe("initial-encrypted-secret");

    // Explicit configJson updates config while omitted secret still preserves the secret.
    const nextConfig = JSON.stringify({ baseUrl: "https://new.example/v1", modelId: "m2" });
    const configChanged = await stub.upsertModelConnection({
      id: "custom_openai",
      kind: "custom_openai",
      label: "Custom API",
      configJson: nextConfig,
      status: "connected",
      updatedAt: 7_000,
    });
    expect(configChanged.configJson).toBe(nextConfig);
    expect(configChanged.hasSecret).toBe(true);
    expect(await stub.getModelConnectionSecret("custom_openai")).toBe("initial-encrypted-secret");

    // Explicit null clears the secret while omitted configJson preserves config.
    const cleared = await stub.upsertModelConnection({
      id: "custom_openai",
      kind: "custom_openai",
      label: "Custom API",
      encryptedSecret: null,
      status: "key_missing",
      updatedAt: 8_000,
    });
    expect(cleared.hasSecret).toBe(false);
    expect(cleared.configJson).toBe(nextConfig);
    expect(await stub.getModelConnectionSecret("custom_openai")).toBeNull();

    // listModelConnections only exposes hasSecret, never the stored secret.
    const listed = await stub.listModelConnections();
    expect(listed.length).toBe(5);
    for (const connection of listed) {
      expect(connection).not.toHaveProperty("encryptedSecret");
      expect(typeof connection.hasSecret).toBe("boolean");
    }

    await expectHubError(
      stub,
      (hub) =>
        hub.upsertModelConnection({
          id: "bad",
          kind: "not_a_kind" as never,
          label: "Bad",
          status: "ready",
        }),
      /unsupported model connection kind/,
    );

    const gateway = await stub.upsertModelConnection({
      id: "ai_gateway",
      kind: "ai_gateway",
      label: "Cloudflare AI Gateway",
      configJson: JSON.stringify({ gatewayId: "default", model: "deepseek/flash" }),
      status: "connected",
      updatedAt: 9_000,
    });
    expect(gateway.status).toBe("connected");
    expect((await stub.listModelConnections()).length).toBe(5);
  });

  it("stores typed hub settings, including daily soft budget and bootstrap state", async () => {
    const stub = hubStub("tables-settings");
    expect(await stub.getSetting("missing")).toBeNull();
    await stub.setSetting("bootstrap", { completed: true, version: 1 });
    expect(await stub.getSetting("bootstrap")).toEqual({
      completed: true,
      version: 1,
    });
    expect(await stub.deleteSetting("bootstrap")).toBe(true);
    expect(await stub.getSetting("bootstrap")).toBeNull();
    expect(await stub.deleteSetting("bootstrap")).toBe(false);

    expect(await stub.getDailySoftBudgetUsd()).toBeNull();
    await stub.setDailySoftBudgetUsd(5.5);
    expect(await stub.getDailySoftBudgetUsd()).toBe(5.5);
    await stub.setDailySoftBudgetUsd(null);
    expect(await stub.getDailySoftBudgetUsd()).toBeNull();
    await expectHubError(stub, (hub) => hub.setDailySoftBudgetUsd(-1), /non-negative/);
  });
});

describe("HubStore: routines, approvals, actions and usage records", () => {
  it("manages routine CRUD and run bookkeeping", async () => {
    const stub = hubStub("tables-routines");
    await stub.createBot({ id: "bot_r", name: "Routine Bot" });
    const routine = await stub.createRoutine({
      id: "rt_1",
      botId: "bot_r",
      sessionId: "sess_1",
      name: "Morning brief",
      scheduleCron: "0 9 * * *",
      prompt: "Summarize overnight messages",
      nextRunAt: 10_000,
      createdAt: 1_000,
    });
    expect(routine.enabled).toBe(true);
    expect(routine.nextRunAt).toBe(10_000);
    expect((await stub.listRoutines("bot_r")).map((r) => r.id)).toEqual(["rt_1"]);

    const updated = await stub.updateRoutine("rt_1", {
      enabled: false,
      scheduleCron: "30 8 * * 1-5",
    });
    expect(updated.enabled).toBe(false);
    expect(updated.scheduleCron).toBe("30 8 * * 1-5");

    const ran = await stub.markRoutineRun("rt_1", {
      lastRunAt: 20_000,
      lastStatus: "ok",
      nextRunAt: 30_000,
    });
    expect(ran.lastRunAt).toBe(20_000);
    expect(ran.lastStatus).toBe("ok");
    expect(ran.nextRunAt).toBe(30_000);

    await expectHubError(
      stub,
      (hub) =>
        hub.createRoutine({
          botId: "bot_r",
          name: "Empty prompt",
          scheduleCron: "* * * * *",
          prompt: "  ",
        }),
      /requires name/,
    );

    expect(await stub.deleteRoutine("rt_1")).toBe(true);
    expect(await stub.getRoutine("rt_1")).toBeNull();
  });

  it("creates and resolves approvals only once", async () => {
    const stub = hubStub("tables-approvals");
    const approval = await stub.createApproval({
      id: "apr_1",
      runId: "run_1",
      botId: "bot_a",
      machineId: "m_1",
      toolName: "click",
      argsSummary: "click at 100,200",
      createdAt: 1_000,
    });
    expect(approval.status).toBe("pending");
    expect((await stub.listApprovals({ runId: "run_1", status: "pending" })).length).toBe(1);

    // Only an owner's proven answer can allow; this path can only end one.
    await expectHubError(
      stub,
      (hub) => hub.resolveApproval("apr_1", { status: "approved" as never }),
      /needs a passkey proof/,
    );
    await expectHubError(
      stub,
      (hub) => hub.resolveApproval("apr_1", { status: "denied", decision: "allow_once" }),
      /needs a passkey proof/,
    );
    const resolved = await stub.resolveApproval("apr_1", {
      status: "denied",
      decisionBy: "device_1",
      resolvedAt: 2_000,
    });
    expect(resolved.status).toBe("denied");
    expect(resolved.decisionBy).toBe("device_1");
    expect(resolved.resolvedAt).toBe(2_000);
    expect((await stub.listApprovals({ status: "pending" })).length).toBe(0);

    await expectHubError(
      stub,
      (hub) => hub.resolveApproval("apr_1", { status: "denied" }),
      /already resolved/,
    );
    await expectHubError(
      stub,
      (hub) =>
        hub.createApproval({
          runId: "",
          botId: "b",
          machineId: "m",
          toolName: "t",
          argsSummary: "x",
        }),
      /requires/,
    );
  });

  it("records and updates actions with run/bot/machine filters", async () => {
    const stub = hubStub("tables-actions");
    const action = await stub.createAction({
      callId: "run_1:call_1",
      runId: "run_1",
      botId: "bot_a",
      machineId: "m_1",
      origin: "chat",
      toolName: "click",
      status: "dispatching",
      createdAt: 1_000,
    });
    expect(action.origin).toBe("chat");
    expect(action.durationMs).toBeNull();

    const updated = await stub.updateAction("run_1:call_1", {
      status: "ok",
      durationMs: 250,
      resultJson: JSON.stringify({ ok: true }),
      updatedAt: 1_250,
    });
    expect(updated.status).toBe("ok");
    expect(updated.durationMs).toBe(250);
    expect(updated.resultJson).toContain("true");

    await stub.createAction({
      callId: "run_2:call_1",
      runId: "run_2",
      botId: "bot_b",
      machineId: "m_1",
      origin: "routine",
      toolName: "fs_read",
      status: "ok",
      createdAt: 2_000,
    });
    expect((await stub.listActions({ machineId: "m_1" })).length).toBe(2);
    expect((await stub.listActions({ botId: "bot_a" })).map((a) => a.callId)).toEqual([
      "run_1:call_1",
    ]);
    expect((await stub.listActions({ runId: "run_2" })).length).toBe(1);

    await expectHubError(
      stub,
      (hub) =>
        hub.createAction({
          callId: "bad",
          runId: "r",
          botId: "b",
          machineId: "m",
          origin: "other" as never,
          toolName: "t",
          status: "ok",
        }),
      /origin/,
    );
  });

  it("records usage and aggregates token/cost totals per UTC day and bot", async () => {
    const stub = hubStub("tables-usage");
    await stub.recordUsage({
      id: "usg_1",
      dayUtc: "2026-12-18",
      botId: "bot_a",
      runId: "run_1",
      connectionKind: "ai_gateway",
      modelId: "deepseek/flash",
      inputTokens: 1_000,
      outputTokens: 200,
      cachedTokens: 100,
      estimatedCostUsd: 0.0015,
      createdAt: 1_000,
    });
    await stub.recordUsage({
      id: "usg_2",
      dayUtc: "2026-12-18",
      botId: "bot_a",
      runId: "run_2",
      connectionKind: "custom_openai",
      modelId: "sample-model",
      inputTokens: 500,
      outputTokens: 50,
      cachedTokens: 0,
      estimatedCostUsd: 0.0005,
      createdAt: 2_000,
    });
    await stub.recordUsage({
      id: "usg_3",
      dayUtc: "2026-12-19",
      botId: "bot_b",
      connectionKind: "chatgpt_legacy",
      modelId: "gpt-legacy",
      inputTokens: 100,
      outputTokens: 10,
      createdAt: 3_000,
    });

    const daySum = await stub.sumUsage({ dayUtc: "2026-12-18" });
    expect(daySum.inputTokens).toBe(1_500);
    expect(daySum.outputTokens).toBe(250);
    expect(daySum.cachedTokens).toBe(100);
    expect(daySum.estimatedCostUsd).toBeCloseTo(0.002, 10);
    expect(daySum.recordCount).toBe(2);
    const botSum = await stub.sumUsage({ botId: "bot_a" });
    expect(botSum.recordCount).toBe(2);
    expect((await stub.listUsage({ dayUtc: "2026-12-19" })).map((u) => u.id)).toEqual(["usg_3"]);

    await expectHubError(
      stub,
      (hub) =>
        hub.recordUsage({
          dayUtc: "18/12/2026",
          botId: "bot_a",
          connectionKind: "ai_gateway",
          modelId: "m",
        }),
      /YYYY-MM-DD/,
    );
    await expectHubError(
      stub,
      (hub) =>
        hub.recordUsage({
          dayUtc: "2026-12-18",
          botId: "bot_a",
          connectionKind: "ai_gateway",
          modelId: "m",
          inputTokens: -1,
        }),
      /non-negative/,
    );
  });
});
