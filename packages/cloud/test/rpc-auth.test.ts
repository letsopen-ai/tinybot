import { runInDurableObject } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import {
  RUN_TOKEN_SETTING_KEY,
  RunTokenError,
  RunTokenService,
  issueRunToken,
  verifyRunToken,
} from "../src/hub/rpc-auth";
import { addActiveMachine, expectHubError, hubStub } from "./helpers";

async function expectTokenError(promise: Promise<unknown>, code: string): Promise<void> {
  try {
    await promise;
    throw new Error("expected RunTokenError");
  } catch (error) {
    expect(error).toBeInstanceOf(RunTokenError);
    expect((error as RunTokenError).code).toBe(code);
  }
}

describe("Scoped per-run Bot DO → Hub DO RPC tokens", () => {
  it("issues HMAC-signed tokens carrying exact run scope and verifies them", async () => {
    let now = 100_000;
    const service = new RunTokenService({
      secret: "test-secret-key",
      now: () => now,
    });

    const token = await service.issueRunToken({
      runId: "run_1",
      botId: "bot_a",
      sessionId: "sess_1",
      allowedMachineIds: ["m_1", "m_2", "m_1"],
      allowedTools: ["click", "fs_read", "click"],
      ttlMs: 60_000,
    });
    expect(token.startsWith("v1.")).toBe(true);
    expect(token.split(".")).toHaveLength(3);

    const verified = await service.verifyRunToken(token, {
      requiredBotId: "bot_a",
      machineId: "m_2",
      toolName: "fs_read",
    });
    expect(verified.runId).toBe("run_1");
    expect(verified.botId).toBe("bot_a");
    expect(verified.sessionId).toBe("sess_1");
    expect(verified.allowedMachineIds).toEqual(["m_1", "m_2"]);
    expect(verified.allowedTools).toEqual(["click", "fs_read"]);
    expect(verified.iat).toBe(100_000);
    expect(verified.exp).toBe(160_000);
    expect(verified.jti.length).toBeGreaterThan(10);

    const second = await service.issueRunToken({
      runId: "run_1",
      botId: "bot_a",
      sessionId: "sess_1",
      allowedMachineIds: ["m_1", "m_2"],
      allowedTools: ["click", "fs_read"],
      ttlMs: 60_000,
    });
    expect(second).not.toBe(token);

    now = 159_999;
    await expect(service.verifyRunToken(token, { requiredBotId: "bot_a" })).resolves.toMatchObject({
      runId: "run_1",
    });
  });

  it("rejects wrong bot, wrong machine, wrong tool, wrong signature and expired tokens", async () => {
    let now = 200_000;
    const service = new RunTokenService({
      secret: "test-secret-key",
      now: () => now,
    });
    const token = await service.issueRunToken({
      runId: "run_1",
      botId: "bot_a",
      sessionId: "sess_1",
      allowedMachineIds: ["m_1"],
      allowedTools: ["click"],
      ttlMs: 10_000,
    });

    await expectTokenError(
      service.verifyRunToken(token, { requiredBotId: "bot_b" }),
      "bot_mismatch",
    );
    await expectTokenError(
      service.verifyRunToken(token, {
        requiredBotId: "bot_a",
        machineId: "m_2",
      }),
      "machine_not_allowed",
    );
    await expectTokenError(
      service.verifyRunToken(token, {
        requiredBotId: "bot_a",
        toolName: "run_exec",
      }),
      "tool_not_allowed",
    );

    // Tampering with claims invalidates the HMAC.
    const [, payload, sig] = token.split(".");
    const tamperedPayload = btoa(
      JSON.stringify({
        v: 1,
        jti: "x",
        runId: "run_1",
        botId: "bot_b",
        sessionId: "sess_1",
        allowedMachineIds: ["m_1"],
        allowedTools: ["click"],
        iat: 200_000,
        exp: 999_999_999,
      }),
    )
      .replace(/\+/g, "-")
      .replace(/\//g, "_")
      .replace(/=+$/g, "");
    await expectTokenError(
      service.verifyRunToken(`v1.${tamperedPayload}.${sig}`, {
        requiredBotId: "bot_b",
      }),
      "invalid_signature",
    );

    // Corrupt signature / malformed token.
    await expectTokenError(
      service.verifyRunToken(`v1.${payload}.${"A".repeat(43)}`, {
        requiredBotId: "bot_a",
      }),
      "invalid_signature",
    );
    await expectTokenError(
      service.verifyRunToken("not-a-token", { requiredBotId: "bot_a" }),
      "invalid_token",
    );
    await expectTokenError(
      service.verifyRunToken(`v1.${payload}.!!!`, { requiredBotId: "bot_a" }),
      "invalid_token",
    );

    // Expiry boundary: exp <= now is expired.
    now = 210_000;
    await expectTokenError(service.verifyRunToken(token, { requiredBotId: "bot_a" }), "expired");

    // Invalid issuance inputs.
    await expectTokenError(
      service.issueRunToken({
        runId: "",
        botId: "bot_a",
        sessionId: "s",
        allowedMachineIds: [],
        allowedTools: [],
      }),
      "invalid_token",
    );
    await expectTokenError(
      service.issueRunToken({
        runId: "r",
        botId: "bot_a",
        sessionId: "s",
        allowedMachineIds: [],
        allowedTools: [],
        ttlMs: 0,
      }),
      "invalid_token",
    );
  });

  it("persists its signing key in Hub SQLite and works across service instances and HubDO RPC", async () => {
    const stub = hubStub("rpc-token-persistence");
    await stub.createBot({ id: "bot_a", name: "A" });
    await addActiveMachine(stub, { id: "m_1", name: "mac-one", bots: ["bot_a"] });
    let issued = "";

    const base = Date.now();
    await runInDurableObject(stub, async (_instance, state) => {
      const sql = state.storage.sql;
      const first = new RunTokenService({ sql, now: () => base });
      issued = await first.issueRunToken({
        runId: "run_persist",
        botId: "bot_a",
        sessionId: "sess_1",
        allowedMachineIds: ["m_1"],
        allowedTools: ["click"],
        ttlMs: 60_000,
      });
      const rows = sql
        .exec<{
          value_json: string;
        }>("SELECT value_json FROM hub_settings WHERE key = ?", RUN_TOKEN_SETTING_KEY)
        .toArray();
      expect(rows.length).toBe(1);

      const second = new RunTokenService({ sql, now: () => base + 10_000 });
      const claims = await second.verifyRunToken(issued, {
        requiredBotId: "bot_a",
        machineId: "m_1",
        toolName: "click",
      });
      expect(claims.runId).toBe("run_persist");
    });

    // The same persisted key verifies through the DO's internal RPC layer.
    const claims = await stub.verifyRunToken(issued, {
      requiredBotId: "bot_a",
      machineId: "m_1",
      toolName: "click",
    });
    expect(claims.runId).toBe("run_persist");

    const newToken = await stub.issueRunToken({
      runId: "run_rpc",
      botId: "bot_a",
      sessionId: "sess_1",
      allowedMachineIds: ["m_1"],
      allowedTools: ["click"],
      ttlMs: 10_000,
    });
    await expectHubError(
      stub,
      (hub) => hub.verifyRunToken(newToken, { requiredBotId: "bot_a", toolName: "nope" }),
      /tool|scope/i,
    );

    // Standalone convenience helpers delegate to the service.
    const service = new RunTokenService({ secret: "helper", now: () => 1_000 });
    const helperToken = await issueRunToken(service, {
      runId: "r",
      botId: "b",
      sessionId: "s",
      allowedMachineIds: [],
      allowedTools: [],
      ttlMs: 5_000,
    });
    const helperClaims = await verifyRunToken(service, helperToken, {
      requiredBotId: "b",
    });
    expect(helperClaims.runId).toBe("r");
  });

  it("rejects a scoped token once machine access is removed or the machine is revoked", async () => {
    const stub = hubStub("rpc-token-live-access");
    await stub.createBot({ id: "bot_a", name: "A" });
    await addActiveMachine(stub, {
      id: "m_1",
      name: "mac-one",
      bots: ["bot_a"],
    });

    const token = await stub.issueRunToken({
      runId: "run_live",
      botId: "bot_a",
      sessionId: "sess_1",
      allowedMachineIds: ["m_1"],
      allowedTools: ["click"],
      ttlMs: 60_000,
    });
    await expect(
      stub.verifyRunToken(token, {
        requiredBotId: "bot_a",
        machineId: "m_1",
        toolName: "click",
      }),
    ).resolves.toMatchObject({ runId: "run_live" });

    // Removing the bot's access invalidates live machine-scoped checks.
    await stub.setMachineAllowedBots("m_1", []);
    await expectHubError(
      stub,
      (hub) =>
        hub.verifyRunToken(token, {
          requiredBotId: "bot_a",
          machineId: "m_1",
          toolName: "click",
        }),
      /no longer has access/,
    );

    // Restoring access makes the unexpired token usable again.
    await stub.setMachineAllowedBots("m_1", ["bot_a"]);
    await expect(
      stub.verifyRunToken(token, { requiredBotId: "bot_a", machineId: "m_1" }),
    ).resolves.toMatchObject({ runId: "run_live" });

    // Revoking the machine also fails closed.
    await stub.revokeMachine("m_1");
    await expectHubError(
      stub,
      (hub) => hub.verifyRunToken(token, { requiredBotId: "bot_a", machineId: "m_1" }),
      /no longer has access/,
    );
  });

  it("reserves the run-token signing key and internal settings from generic setting RPCs", async () => {
    const stub = hubStub("rpc-token-reserved-settings");
    const token = await stub.issueRunToken({
      runId: "run_reserved",
      botId: "bot_a",
      sessionId: "sess_1",
      allowedMachineIds: [],
      allowedTools: [],
      ttlMs: 60_000,
    });

    await expectHubError(stub, (hub) => hub.getSetting(RUN_TOKEN_SETTING_KEY), /reserved/);
    await expectHubError(
      stub,
      (hub) => hub.setSetting(RUN_TOKEN_SETTING_KEY, "attacker-secret"),
      /reserved/,
    );
    await expectHubError(stub, (hub) => hub.deleteSetting(RUN_TOKEN_SETTING_KEY), /reserved/);
    await expectHubError(stub, (hub) => hub.setSetting("__internal_test", 1), /reserved/);

    // The original signing key still verifies the previously issued token.
    await expect(stub.verifyRunToken(token, { requiredBotId: "bot_a" })).resolves.toMatchObject({
      runId: "run_reserved",
    });
  });
});
