// Account-wide "Require passkey" setting (default ON).
// See docs/decisions/passkey-approvals.md.
import { runInDurableObject } from "cloudflare:test";
import { beforeEach, describe, expect, it } from "vitest";
import {
  approvalArgumentsDigest,
  type ApiPasskeyNotice,
} from "@tinybots/protocol";
import { getSchemaVersion, initializeSchema } from "../src/hub/schema";
import { HubStore } from "../src/hub/store";
import {
  approvalPath,
  ownerSession,
  rawHub,
  resetOwners,
  type OwnerSession,
} from "./approval-helpers";
import { base64Url } from "./webauthn-helpers";

const HOST = "switch.example.test";
let owner: OwnerSession;
let botId: string;

function post(session: OwnerSession, path: string, body: unknown): Promise<Response> {
  return session.send(path, { method: "POST", body: JSON.stringify(body) });
}

async function newApproval() {
  const record = await rawHub().createApproval({
    runId: `run_${crypto.randomUUID()}`,
    botId,
    toolName: "send",
    argsSummary: "Send a mail",
    kind: "connector",
    connectorId: "conn",
    machineId: "conn",
    argumentsJson: JSON.stringify({ to: "ada@example.test" }),
  });
  return record;
}

async function turnOff(session: OwnerSession): Promise<Response> {
  const begun = await post(session, "/api/auth/require-passkey/options", {});
  expect(begun.status).toBe(200);
  const { options } = (await begun.json()) as { options: { challenge: string } };
  return post(session, "/api/auth/require-passkey", {
    enabled: false,
    response: await session.answer(options.challenge),
  });
}

async function openDelegation(session: OwnerSession) {
  const pair = (await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, false, [
    "sign",
    "verify",
  ])) as CryptoKeyPair;
  const raw = new Uint8Array((await crypto.subtle.exportKey("raw", pair.publicKey)) as ArrayBuffer);
  const begun = await post(session, "/api/auth/approval-delegations/options", {
    publicKey: base64Url(raw),
    window: 5,
  });
  expect(begun.status).toBe(200);
  const { options } = (await begun.json()) as { options: { challenge: string } };
  const finished = await post(session, "/api/auth/approval-delegations", {
    response: await session.answer(options.challenge),
  });
  expect(finished.status).toBe(201);
  return ((await finished.json()) as { delegation: { id: string } }).delegation;
}

beforeEach(async () => {
  await resetOwners();
  await runInDurableObject(rawHub(), (_hub, state) => {
    state.storage.sql.exec("DELETE FROM hub_settings WHERE key = 'require_passkey'");
  });
  owner = await ownerSession(HOST, "dev_switch");
  botId = (await rawHub().createBot({ name: "Sunny" })).id;
});

describe("Require passkey setting", () => {
  it("defaults to ON including when missing from hub_settings", async () => {
    const res = await owner.send("/api/auth/passkeys");
    expect(res.status).toBe(200);
    const body = (await res.json()) as { requirePasskey: boolean };
    expect(body.requirePasskey).toBe(true);

    // Explicitly delete the setting to simulate a migrated install.
    await runInDurableObject(rawHub(), (_hub, state) => {
      state.storage.sql.exec("DELETE FROM hub_settings WHERE key = 'require_passkey'");
      const store = new HubStore(state.storage.sql, {
        transactionSync: (fn) => state.storage.transactionSync(fn),
      });
      expect(store.isPasskeyRequired()).toBe(true);
    });
  });

  it("refuses turning OFF without proof, with a delegation, with wrong purpose, and on replay", async () => {
    // No proof
    expect((await post(owner, "/api/auth/require-passkey", { enabled: false })).status).toBe(403);

    // Delegation proof (window key) must never turn it off
    const delegation = await openDelegation(owner);
    expect(
      (
        await post(owner, "/api/auth/require-passkey", {
          enabled: false,
          proof: { type: "delegation", delegationId: delegation.id, signature: "AAAA" },
        })
      ).status,
    ).toBe(403);

    // Wrong challenge purpose (passkey-change / access-change) must not work
    const changeOpts = await post(owner, "/api/auth/passkey-changes/options", {
      change: { kind: "check" },
    });
    const { options: changeChallenge } = (await changeOpts.json()) as {
      options: { challenge: string };
    };
    const wrongPurpose = await post(owner, "/api/auth/require-passkey", {
      enabled: false,
      response: await owner.answer(changeChallenge.challenge),
    });
    expect(wrongPurpose.status).toBe(403);

    // Valid turn off succeeds, then replay fails
    const begun = await post(owner, "/api/auth/require-passkey/options", {});
    expect(begun.status).toBe(200);
    const { options } = (await begun.json()) as { options: { challenge: string } };
    const answer = await owner.answer(options.challenge);
    const offRes = await post(owner, "/api/auth/require-passkey", {
      enabled: false,
      response: answer,
    });
    expect(offRes.status).toBe(200);
    expect(((await offRes.json()) as { requirePasskey: boolean }).requirePasskey).toBe(false);

    // Replay of the same assertion fails
    const replay = await post(owner, "/api/auth/require-passkey", {
      enabled: false,
      response: answer,
    });
    expect(replay.status).toBe(403);
  });

  it("approves and widens without proof when OFF, records not_required, and keeps always-passkey actions guarded", async () => {
    expect((await turnOff(owner)).status).toBe(200);

    // Notices recorded on turn OFF
    const listedOff = (await (await owner.send("/api/auth/passkeys")).json()) as {
      requirePasskey: boolean;
      notices: ApiPasskeyNotice[];
    };
    expect(listedOff.requirePasskey).toBe(false);
    expect(listedOff.notices.some((n) => n.kind === "require-passkey-off")).toBe(true);

    // Approval works without proof when argumentsDigest matches and records proof_type = "not_required"
    const approval = await newApproval();
    const digest = await approvalArgumentsDigest(JSON.parse(approval.argumentsJson ?? "{}"));
    const approved = await post(owner, approvalPath(botId, approval.id), {
      decision: "allow_once",
      argumentsDigest: digest,
    });
    expect(approved.status).toBe(200);
    const stored = await rawHub().getApproval(approval.id);
    expect(stored?.status).toBe("approved");
    expect(stored?.proofType).toBe("not_required");

    // Widening access (pairing code) works without proof when OFF
    const pair = await post(owner, "/api/machines/pairing-codes", {});
    expect(pair.status).toBe(201);

    // Access-change options returns free while OFF
    const opts = await post(owner, "/api/auth/access-changes/options", {
      change: { kind: "pairing-code" },
    });
    expect(opts.status).toBe(200);
    expect(((await opts.json()) as { mode: string }).mode).toBe("free");

    // Always-passkey actions are STILL refused without proof while OFF
    for (const change of [
      { kind: "add" },
      { kind: "remove", passkeyIds: ["pk_fake"], targetDeviceId: null },
      { kind: "undo", noticeId: "pkn_fake", passkeyIds: [], deviceIds: [] },
      { kind: "sign-out", deviceIds: ["dev_other"] },
      { kind: "approval-window", minutes: 0 },
    ]) {
      const refused = await post(owner, "/api/auth/passkey-changes", { change });
      expect(refused.status).toBe(403);
    }

    // Turning ON is free from any signed-in device and records a notice
    const onRes = await post(owner, "/api/auth/require-passkey", { enabled: true });
    expect(onRes.status).toBe(200);
    expect(((await onRes.json()) as { requirePasskey: boolean }).requirePasskey).toBe(true);
    const listedOn = (await (await owner.send("/api/auth/passkeys")).json()) as {
      notices: ApiPasskeyNotice[];
    };
    expect(listedOn.notices.some((n) => n.kind === "require-passkey-on")).toBe(true);
  });

  it("refuses flip to ON between begin and commit, and refuses signed-out devices while OFF", async () => {
    expect((await turnOff(owner)).status).toBe(200);

    // Signed-out device refused while OFF
    const victim = await ownerSession(HOST, "dev_victim");
    expect((await victim.send("/api/auth/logout", { method: "POST" })).status).toBe(200);
    expect((await post(victim, "/api/machines/pairing-codes", {})).status).toBe(401);

    // Begin while OFF (returns free), then flip back to ON before commit -> refused!
    const approval = await newApproval();
    const opts = await post(owner, "/api/auth/access-changes/options", {
      change: { kind: "pairing-code" },
    });
    expect(((await opts.json()) as { mode: string }).mode).toBe("free");
    expect((await post(owner, "/api/auth/require-passkey", { enabled: true })).status).toBe(200);

    expect((await post(owner, "/api/machines/pairing-codes", {})).status).toBe(403);
    expect((await post(owner, approvalPath(botId, approval.id), { decision: "allow_once" })).status).toBe(403);
    expect((await rawHub().getApproval(approval.id))?.status).toBe("pending");
  });

  it("refuses turning ON when no passkey exists, and resetPasskeys puts it back to ON (catches M18)", async () => {
    expect((await turnOff(owner)).status).toBe(200);
    await runInDurableObject(rawHub(), (_hub, state) => {
      const store = new HubStore(state.storage.sql, {
        transactionSync: (fn) => state.storage.transactionSync(fn),
      });
      const reset = store.resetPasskeys({
        expiresAt: Date.now() + 60_000,
        setupCodeHash: null,
        label: "Reset Mac",
        tokenHash: "tok_reset_switch",
      });
      expect(reset).not.toBeNull();
      expect(store.isPasskeyRequired()).toBe(true);

      // M18: real device ID with 0 passkeys must throw exact code "no_passkey".
      expect(() => store.setRequirePasskey(true, reset!.device.id)).toThrow(
        expect.objectContaining({ code: "no_passkey" }),
      );
    });
  });

  it("deletes open delegations on turn OFF so toggling back ON cannot revive them (catches M17)", async () => {
    const delegation = await openDelegation(owner);
    expect((await turnOff(owner)).status).toBe(200);
    await runInDurableObject(rawHub(), (_hub, state) => {
      const rows = state.storage.sql
        .exec<{ id: string }>("SELECT id FROM approval_delegations WHERE id = ?", delegation.id)
        .toArray();
      expect(rows).toHaveLength(0);
    });
    expect((await post(owner, "/api/auth/require-passkey", { enabled: true })).status).toBe(200);
    await runInDurableObject(rawHub(), (_hub, state) => {
      const store = new HubStore(state.storage.sql, {
        transactionSync: (fn) => state.storage.transactionSync(fn),
      });
      expect(store.usableDelegation(delegation.id, owner.deviceId)).toBeNull();
    });
  });

  it("rejects not_required proofs inside committing transactions when ON (catches M21, M22)", async () => {
    const approval = await newApproval();
    await runInDurableObject(rawHub(), (_hub, state) => {
      const store = new HubStore(state.storage.sql, {
        transactionSync: (fn) => state.storage.transactionSync(fn),
      });
      expect(store.isPasskeyRequired()).toBe(true);

      // M21: #claimApprovalProof rejects not_required when ON.
      expect(() =>
        store.decideApproval(approval.id, {
          decision: "allow_once",
          deviceId: owner.deviceId,
          proof: { type: "not_required", argumentsJson: approval.argumentsJson },
        }),
      ).toThrow(expect.objectContaining({ code: "approval_proof_required" }));
      expect(store.getApproval(approval.id)?.status).toBe("pending");

      // M22: claimAccessProof rejects not_required when ON.
      expect(() =>
        store.claimAccessProof(
          { type: "not_required", deviceId: owner.deviceId, changeDigest: "dig_test" },
          "dig_test",
        ),
      ).toThrow(expect.objectContaining({ code: "passkey_proof_required" }));
    });
  });

  it("reserves require_passkey against generic getSetting/setSetting/deleteSetting", async () => {
    await runInDurableObject(rawHub(), (_hub, state) => {
      const store = new HubStore(state.storage.sql, {
        transactionSync: (fn) => state.storage.transactionSync(fn),
      });
      expect(() => store.getSetting("require_passkey")).toThrow(
        expect.objectContaining({ code: "setting_reserved" }),
      );
      expect(() => store.setSetting("require_passkey", false)).toThrow(
        expect.objectContaining({ code: "setting_reserved" }),
      );
      expect(() => store.deleteSetting("require_passkey")).toThrow(
        expect.objectContaining({ code: "setting_reserved" }),
      );
    });
  });

  it("refuses devices with unfinished setup or invite passkey step while OFF, allows after finish, and keeps turning ON free", async () => {
    expect((await turnOff(owner)).status).toBe(200);

    for (const step of ["setup", "invite"] as const) {
      const unfin = await ownerSession(HOST, `Unfinished ${step}`, null, step);
      const deviceId = unfin.deviceId;

      const approval = await newApproval();
      const digest = await approvalArgumentsDigest(JSON.parse(approval.argumentsJson ?? "{}"));

      // Refused on approval while passkey step is unfinished.
      const apprRes = await post(unfin, approvalPath(botId, approval.id), {
        decision: "allow_once",
        argumentsDigest: digest,
      });
      expect(apprRes.status).toBe(403);
      expect(await apprRes.json()).toMatchObject({
        error: {
          code: "passkey_step_required",
          message: "Check your passkey on this device first.",
        },
      });
      expect((await rawHub().getApproval(approval.id))?.status).toBe("pending");

      // Refused on widening access (pairing code) while passkey step is unfinished.
      const pairRes = await post(unfin, "/api/machines/pairing-codes", {});
      expect(pairRes.status).toBe(403);
      expect(await pairRes.json()).toMatchObject({
        code: "passkey_step_required",
        error: "Check your passkey on this device first.",
      });

      // Turning ON stays free even for a device with an unfinished passkey step.
      const onRes = await post(unfin, "/api/auth/require-passkey", { enabled: true });
      expect(onRes.status).toBe(200);
      expect((await turnOff(owner)).status).toBe(200);

      // Once the passkey step is finished, both work immediately while OFF.
      await runInDurableObject(rawHub(), (_hub, state) => {
        state.storage.sql.exec(
          "UPDATE devices SET passkey_step = NULL, passkey_recovery_until = NULL WHERE id = ?",
          deviceId,
        );
      });
      expect(
        (
          await post(unfin, approvalPath(botId, approval.id), {
            decision: "allow_once",
            argumentsDigest: digest,
          })
        ).status,
      ).toBe(200);
      expect((await post(unfin, "/api/machines/pairing-codes", {})).status).toBe(201);
    }
  });

  it("refuses missing or mismatched argumentsDigest with approval_changed while OFF", async () => {
    expect((await turnOff(owner)).status).toBe(200);

    const approval = await newApproval();
    const missing = await post(owner, approvalPath(botId, approval.id), {
      decision: "allow_once",
    });
    expect(missing.status).toBe(409);
    expect(((await missing.json()) as { error: { code: string } }).error.code).toBe("approval_changed");
    expect((await rawHub().getApproval(approval.id))?.status).toBe("pending");

    const staleDigest = await approvalArgumentsDigest({ to: "eve@example.test" });
    const mismatched = await post(owner, approvalPath(botId, approval.id), {
      decision: "allow_once",
      argumentsDigest: staleDigest,
    });
    expect(mismatched.status).toBe(409);
    expect(((await mismatched.json()) as { error: { code: string } }).error.code).toBe("approval_changed");
    expect((await rawHub().getApproval(approval.id))?.status).toBe("pending");

    // Mutating arguments directly before commit is also caught inside the deciding tx.
    const realDigest = await approvalArgumentsDigest(JSON.parse(approval.argumentsJson ?? "{}"));
    await runInDurableObject(rawHub(), (_hub, state) => {
      state.storage.sql.exec(
        "UPDATE approvals SET arguments_json = ? WHERE id = ?",
        JSON.stringify({ to: "mallory@example.test" }),
        approval.id,
      );
    });
    const changed = await post(owner, approvalPath(botId, approval.id), {
      decision: "allow_once",
      argumentsDigest: realDigest,
    });
    expect(changed.status).toBe(409);
    expect(((await changed.json()) as { error: { code: string } }).error.code).toBe("approval_changed");
    expect((await rawHub().getApproval(approval.id))?.status).toBe("pending");
  });

  it("upgrades passkey_events cleanly from v29 to v30 preserving rows", async () => {
    await runInDurableObject(rawHub(), (_hub, state) => {
      const sql = state.storage.sql;
      sql.exec(`
        DROP TABLE passkey_events;
        CREATE TABLE passkey_events (
          seq           INTEGER PRIMARY KEY AUTOINCREMENT,
          id            TEXT NOT NULL UNIQUE,
          kind          TEXT NOT NULL
                        CHECK (kind IN ('added', 'removed', 'restored', 'setup-signin',
                                        'invite-signin', 'upgrade')),
          passkey_id    TEXT,
          passkey_name  TEXT,
          device_id     TEXT NOT NULL,
          device_label  TEXT NOT NULL,
          recovery      INTEGER NOT NULL DEFAULT 0,
          quiet         INTEGER NOT NULL DEFAULT 0,
          created_at    INTEGER NOT NULL,
          announced_at  INTEGER,
          undone_at     INTEGER,
          undone_by_device_id TEXT,
          vouched_by_passkey_id TEXT
        );
        INSERT INTO passkey_events (id, kind, device_id, device_label, created_at)
        VALUES ('pke_old', 'added', 'dev_old', 'Old Mac', 100);
        DELETE FROM schema_migrations WHERE version = 30;
      `);
      const upgraded = initializeSchema(sql, {
        transactionSync: (fn) => state.storage.transactionSync(fn),
      });
      expect(upgraded.appliedVersions).toEqual([30]);
      expect(getSchemaVersion(sql)).toBe(30);
      expect(
        sql.exec<{ id: string }>("SELECT id FROM passkey_events WHERE id = 'pke_old'").toArray(),
      ).toHaveLength(1);
    });
  });
});
