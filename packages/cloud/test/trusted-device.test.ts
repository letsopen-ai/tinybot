// Trusted device ("session" / "Until restart or sign-out"): no time limit on
// the open page's non-extractable delegation key, ended immediately on any
// revocation event, never valid for passkey changes, capped at 10 newest rows
// per device, and additive from schema v28. See docs/decisions/passkey-approvals.md.
import { evictDurableObject, runInDurableObject } from "cloudflare:test";
import { beforeEach, describe, expect, it } from "vitest";
import {
  APPROVAL_WINDOW_SESSION,
  accessChangeSignaturePayload,
  approvalArgumentsDigest,
  approvalSignaturePayload,
  type ApiApprovalDevice,
  type ApiPasskeyNotice,
  type ApprovalWindowChoice,
} from "@tinybots/protocol";
import { initializeSchema, getSchemaVersion } from "../src/hub/schema";
import { HubStore } from "../src/hub/store";
import {
  approvalPath,
  ownerSession,
  rawHub,
  resetOwners,
  type OwnerSession,
} from "./approval-helpers";
import { TestAuthenticator, base64Url } from "./webauthn-helpers";

const HOST = "trusted.example.test";

let owner: OwnerSession;
let botId: string;

interface TrustedWindow {
  id: string;
  expiresInMs: number | null;
  privateKey: CryptoKey;
}

async function newKey(): Promise<{ publicKey: string; privateKey: CryptoKey }> {
  const pair = (await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, false, [
    "sign",
    "verify",
  ])) as CryptoKeyPair;
  const raw = (await crypto.subtle.exportKey("raw", pair.publicKey)) as ArrayBuffer;
  return { publicKey: base64Url(new Uint8Array(raw)), privateKey: pair.privateKey };
}

async function errorCode(response: Response): Promise<string | undefined> {
  const body = (await response.json()) as {
    error?: string | { code?: string };
    code?: string;
  };
  if (typeof body.error === "string") return body.error;
  return body.error?.code ?? body.code;
}

async function setWindow(
  session: OwnerSession,
  choice: ApprovalWindowChoice,
  auth?: { counter: number; authenticator: TestAuthenticator },
): Promise<Response> {
  const change =
    choice === APPROVAL_WINDOW_SESSION
      ? { kind: "approval-window", window: APPROVAL_WINDOW_SESSION }
      : { kind: "approval-window", minutes: choice };
  const begun = await session.send("/api/auth/passkey-changes/options", {
    method: "POST",
    body: JSON.stringify({ change }),
  });
  expect(begun.status).toBe(200);
  const { options } = (await begun.json()) as { options: { challenge: string } };
  const response = auth
    ? await session.answer(options.challenge, {}, auth.authenticator)
    : await session.answer(options.challenge);
  return session.send("/api/auth/passkey-changes", {
    method: "POST",
    body: JSON.stringify({ change, response }),
  });
}

async function openTrustedWindow(
  session: OwnerSession,
  window: ApprovalWindowChoice = APPROVAL_WINDOW_SESSION,
  auth?: { counter: number; authenticator: TestAuthenticator },
): Promise<TrustedWindow> {
  const key = await newKey();
  const begun = await session.send("/api/auth/approval-delegations/options", {
    method: "POST",
    body: JSON.stringify({ publicKey: key.publicKey, window }),
  });
  expect(begun.status).toBe(200);
  const { options } = (await begun.json()) as { options: { challenge: string } };
  const response = auth
    ? await session.answer(options.challenge, {}, auth.authenticator)
    : await session.answer(options.challenge);
  const finished = await session.send("/api/auth/approval-delegations", {
    method: "POST",
    body: JSON.stringify({ response }),
  });
  expect(finished.status).toBe(201);
  const { delegation } = (await finished.json()) as {
    delegation: { id: string; expiresInMs: number | null };
  };
  return { id: delegation.id, expiresInMs: delegation.expiresInMs, privateKey: key.privateKey };
}

async function newApproval(args: Record<string, unknown> = { to: "ada@example.test" }) {
  const record = await rawHub().createApproval({
    runId: `run_${crypto.randomUUID()}`,
    botId,
    toolName: "send",
    argsSummary: "Send a mail",
    kind: "connector",
    connectorId: "conn",
    machineId: "conn",
    argumentsJson: JSON.stringify(args),
  });
  return { id: record.id, arguments: args };
}

async function signApproval(
  session: OwnerSession,
  window: TrustedWindow,
  approval: { id: string; arguments: Record<string, unknown> },
  decision: "allow_once" | "always_allow" = "allow_once",
): Promise<Response> {
  const signature = await crypto.subtle.sign(
    { name: "ECDSA", hash: "SHA-256" },
    window.privateKey,
    approvalSignaturePayload({
      approvalId: approval.id,
      decision,
      argumentsDigest: await approvalArgumentsDigest(approval.arguments),
      delegationId: window.id,
      deviceId: session.deviceId,
    }),
  );
  return session.send(approvalPath(botId, approval.id), {
    method: "POST",
    body: JSON.stringify({
      decision,
      proof: {
        type: "delegation",
        delegationId: window.id,
        signature: base64Url(new Uint8Array(signature)),
      },
    }),
  });
}

async function signAccessChange(
  session: OwnerSession,
  window: TrustedWindow,
  change: Record<string, unknown>,
): Promise<{ ok: boolean; status: number; code?: string }> {
  const begun = await session.send("/api/auth/access-changes/options", {
    method: "POST",
    body: JSON.stringify({ change, delegationId: window.id }),
  });
  if (!begun.ok) {
    return { ok: false, status: begun.status, code: await errorCode(begun) };
  }
  const body = (await begun.json()) as {
    mode: string;
    challenge: string;
    changeDigest: string;
  };
  expect(body.mode).toBe("delegation");
  const signature = await crypto.subtle.sign(
    { name: "ECDSA", hash: "SHA-256" },
    window.privateKey,
    accessChangeSignaturePayload({
      changeDigest: body.changeDigest,
      challenge: body.challenge,
      delegationId: window.id,
      deviceId: session.deviceId,
    }),
  );
  const created = await session.send("/api/machines/pairing-codes", {
    method: "POST",
    body: JSON.stringify({
      proof: {
        type: "delegation",
        delegationId: window.id,
        challenge: body.challenge,
        signature: base64Url(new Uint8Array(signature)),
      },
    }),
  });
  if (!created.ok) {
    return { ok: false, status: created.status, code: await errorCode(created) };
  }
  return { ok: true, status: created.status };
}

async function addSecondPasskey(session: OwnerSession, name = "Backup key") {
  const second = await TestAuthenticator.create({ rpID: HOST });
  const regOptions = await session.send("/api/auth/passkeys/register/options", {
    method: "POST",
    body: JSON.stringify({}),
  });
  expect(regOptions.status).toBe(200);
  const { options } = (await regOptions.json()) as { options: { challenge: string } };
  const registration = await second.registrationResponse({
    challenge: options.challenge,
    origin: `https://${HOST}`,
  });
  const verify = await session.send("/api/auth/passkeys/register/verify", {
    method: "POST",
    body: JSON.stringify({ name, response: registration }),
  });
  expect(verify.status).toBe(202);
  const { confirm } = (await verify.json()) as { confirm: { challenge: string } };
  const confirmed = await session.send("/api/auth/passkey-changes", {
    method: "POST",
    body: JSON.stringify({ change: { kind: "add" }, response: await session.answer(confirm.challenge) }),
  });
  expect(confirmed.status).toBe(200);
  const { passkey } = (await confirmed.json()) as { passkey: { id: string } };
  return { id: passkey.id, authenticator: second, counter: 0 };
}

beforeEach(async () => {
  await resetOwners();
  owner = await ownerSession(HOST, "dev_trusted");
  botId = (await rawHub().createBot({ name: "Sunny" })).id;
});

describe("trusted device approval window", () => {
  it("defaults to 5 minutes, switches to session with a passkey check, and marks the device trusted", async () => {
    const initial = (await (await owner.send("/api/auth/passkeys")).json()) as {
      device: ApiApprovalDevice;
    };
    expect(initial.device.approvalWindowMinutes).toBe(5);
    expect(initial.device.approvalWindow).toBe(5);

    const switched = await setWindow(owner, APPROVAL_WINDOW_SESSION);
    expect(switched.status).toBe(200);
    const body = (await switched.json()) as { device: ApiApprovalDevice };
    // Older numeric field fails closed to 0 while the new field reports "session".
    expect(body.device.approvalWindowMinutes).toBe(0);
    // M06: verify raw SQL column is 0 (not left at 5/15 and merely masked by rowToDevice).
    await runInDurableObject(rawHub(), (_hub, state) => {
      const row = state.storage.sql
        .exec<{ approval_window_mode: string; approval_window_minutes: number }>(
          "SELECT approval_window_mode, approval_window_minutes FROM devices WHERE id = ?",
          owner.deviceId,
        )
        .one();
      expect(row.approval_window_mode).toBe("session");
      expect(row.approval_window_minutes).toBe(0);
    });
    expect(body.device.approvalWindow).toBe(APPROVAL_WINDOW_SESSION);

    const devices = (await (await owner.send("/api/auth/devices")).json()) as {
      devices: Array<{ id: string; trusted?: boolean }>;
    };
    expect(devices.devices.find((d) => d.id === owner.deviceId)?.trusted).toBe(true);
  });

  it("stays usable after a long fake time and across a Hub restart, for approvals and access changes", async () => {
    expect((await setWindow(owner, APPROVAL_WINDOW_SESSION)).status).toBe(200);
    const window = await openTrustedWindow(owner);
    expect(window.expiresInMs).toBeNull();

    // Simulate a Hub restart (evicting the Durable Object instance).
    await evictDurableObject(rawHub() as never);

    // Confirm the delegation has NULL expires_at and survives 30 days later.
    const usableLater = await runInDurableObject(rawHub(), (_hub, state) => {
      const store = new HubStore(state.storage.sql, {
        transactionSync: (fn) => state.storage.transactionSync(fn),
      });
      const row = store.getDelegation(window.id);
      expect(row?.expiresAt).toBeNull();
      const thirtyDaysLater = Date.now() + 30 * 24 * 60 * 60 * 1000;
      return store.usableDelegation(window.id, owner.deviceId, thirtyDaysLater)?.id ?? null;
    });
    expect(usableLater).toBe(window.id);

    // Works over real HTTP routes after restart for both approvals and access changes.
    const approval = await newApproval();
    expect((await signApproval(owner, window, approval)).status).toBe(200);

    const accessResult = await signAccessChange(owner, window, {
      kind: "pairing-code",
    });
    expect(accessResult).toEqual({ ok: true, status: 201 });
  });

  it("ends immediately on sign-out, removal, passkey removal, passkey undo, setting change, and reset (including after Hub restart)", async () => {
    // 1. Setting change from session -> 5 ends open delegation across restart.
    expect((await setWindow(owner, APPROVAL_WINDOW_SESSION)).status).toBe(200);
    const wSetting = await openTrustedWindow(owner);
    expect((await setWindow(owner, 5)).status).toBe(200);
    await evictDurableObject(rawHub() as never);
    const afterSetting = await signApproval(owner, wSetting, await newApproval());
    expect(afterSetting.status).toBe(403);
    expect(await errorCode(afterSetting)).toBe("approval_delegation_invalid");

    // 2. Setting change from session -> 15 and session -> 0 also end open delegations.
    expect((await setWindow(owner, APPROVAL_WINDOW_SESSION)).status).toBe(200);
    const wTo15 = await openTrustedWindow(owner);
    expect((await setWindow(owner, 15)).status).toBe(200);
    expect(await errorCode(await signApproval(owner, wTo15, await newApproval()))).toBe(
      "approval_delegation_invalid",
    );

    expect((await setWindow(owner, APPROVAL_WINDOW_SESSION)).status).toBe(200);
    const wTo0 = await openTrustedWindow(owner);
    expect((await setWindow(owner, 0)).status).toBe(200);
    expect(await errorCode(await signApproval(owner, wTo0, await newApproval()))).toBe(
      "approval_delegation_invalid",
    );

    // 3. Removing the passkey that created the delegation ends it immediately.
    const backup = await addSecondPasskey(owner, "Second");
    expect((await setWindow(owner, APPROVAL_WINDOW_SESSION)).status).toBe(200);
    const wPasskey = await openTrustedWindow(owner, APPROVAL_WINDOW_SESSION, backup);
    const rmOpts = await owner.send("/api/auth/passkey-changes/options", {
      method: "POST",
      body: JSON.stringify({
        change: { kind: "remove", passkeyIds: [backup.id], targetDeviceId: null },
      }),
    });
    expect(rmOpts.status).toBe(200);
    const { options: rmChallenge } = (await rmOpts.json()) as { options: { challenge: string } };
    const removed = await owner.send("/api/auth/passkey-changes", {
      method: "POST",
      body: JSON.stringify({
        change: { kind: "remove", passkeyIds: [backup.id], targetDeviceId: null },
        response: await owner.answer(rmChallenge.challenge),
      }),
    });
    expect(removed.status).toBe(200);
    await evictDurableObject(rawHub() as never);
    expect(await errorCode(await signApproval(owner, wPasskey, await newApproval()))).toBe(
      "approval_delegation_invalid",
    );

    // 4. Undoing the passkey that created the delegation ends it immediately.
    const undoOwner = await ownerSession(HOST, "dev_undo_owner");
    expect((await setWindow(undoOwner, APPROVAL_WINDOW_SESSION)).status).toBe(200);
    const third = await addSecondPasskey(undoOwner, "Third");
    const wUndo = await openTrustedWindow(undoOwner, APPROVAL_WINDOW_SESSION, third);
    const notices = (await (await owner.send("/api/auth/passkeys")).json()) as {
      notices: ApiPasskeyNotice[];
    };
    const addedNotice = notices.notices.find(
      (n) => n.kind === "added" && n.passkeyName === "Third",
    )!;
    const undoChange = {
      kind: "undo",
      noticeId: addedNotice.id,
      passkeyIds: addedNotice.undoes!.passkeys.map((p) => p.id),
      deviceIds: addedNotice.undoes!.devices.map((d) => d.id),
    };
    const undoOpts = await owner.send("/api/auth/passkey-changes/options", {
      method: "POST",
      body: JSON.stringify({ change: undoChange }),
    });
    expect(undoOpts.status).toBe(200);
    const { options: undoChallenge } = (await undoOpts.json()) as {
      options: { challenge: string };
    };
    const undone = await owner.send("/api/auth/passkey-changes", {
      method: "POST",
      body: JSON.stringify({ change: undoChange, response: await owner.answer(undoChallenge.challenge) }),
    });
    expect(undone.status).toBe(200);
    await evictDurableObject(rawHub() as never);
    // The delegation row itself is gone even after restart.
    expect(
      await runInDurableObject(rawHub(), (_hub, state) => {
        const store = new HubStore(state.storage.sql, {
          transactionSync: (fn) => state.storage.transactionSync(fn),
        });
        return {
          row: store.getDelegation(wUndo.id),
          usable: store.usableDelegation(wUndo.id, undoOwner.deviceId),
        };
      }),
    ).toEqual({ row: null, usable: null });

    // 5. Device sign-out ends its trusted delegation immediately.
    const wSignOut = await openTrustedWindow(owner);
    expect((await owner.send("/api/auth/logout", { method: "POST" })).status).toBe(200);
    await evictDurableObject(rawHub() as never);
    expect(
      await runInDurableObject(rawHub(), (_hub, state) => {
        const store = new HubStore(state.storage.sql, {
          transactionSync: (fn) => state.storage.transactionSync(fn),
        });
        return store.usableDelegation(wSignOut.id, owner.deviceId);
      }),
    ).toBeNull();

    // 6. Removing a device ends its trusted delegation immediately.
    const other = await ownerSession(HOST, "dev_other");
    expect((await setWindow(other, APPROVAL_WINDOW_SESSION)).status).toBe(200);
    const wOther = await openTrustedWindow(other);
    const removeDevChange = {
      kind: "sign-out",
      deviceIds: [other.deviceId],
    };
    const remDevOpts = await owner.send("/api/auth/passkey-changes/options", {
      method: "POST",
      body: JSON.stringify({ change: removeDevChange }),
    });
    // Re-seed owner as active first because step 5 signed owner out.
    const admin = await ownerSession(HOST, "dev_admin");
    const adminOpts = await admin.send("/api/auth/passkey-changes/options", {
      method: "POST",
      body: JSON.stringify({ change: removeDevChange }),
    });
    expect(adminOpts.status).toBe(200);
    expect(remDevOpts.status).toBe(401);
    const { options: adminChallenge } = (await adminOpts.json()) as {
      options: { challenge: string };
    };
    expect(
      (
        await admin.send("/api/auth/passkey-changes", {
          method: "POST",
          body: JSON.stringify({
            change: removeDevChange,
            response: await admin.answer(adminChallenge.challenge),
          }),
        })
      ).status,
    ).toBe(200);
    await evictDurableObject(rawHub() as never);
    expect(
      await runInDurableObject(rawHub(), (_hub, state) => {
        const store = new HubStore(state.storage.sql, {
          transactionSync: (fn) => state.storage.transactionSync(fn),
        });
        return store.usableDelegation(wOther.id, other.deviceId);
      }),
    ).toBeNull();

    // 7. Passkey reset clears all trusted delegations immediately.
    expect((await setWindow(admin, APPROVAL_WINDOW_SESSION)).status).toBe(200);
    const wReset = await openTrustedWindow(admin);
    await runInDurableObject(rawHub(), (_hub, state) => {
      const store = new HubStore(state.storage.sql, {
        transactionSync: (fn) => state.storage.transactionSync(fn),
      });
      const reset = store.resetPasskeys({
        expiresAt: Date.now() + 60_000,
        setupCodeHash: null,
        label: "Reset Mac",
        tokenHash: "reset_hash",
      });
      expect(reset).not.toBeNull();
    });
    await evictDurableObject(rawHub() as never);
    expect(
      await runInDurableObject(rawHub(), (_hub, state) => {
        const store = new HubStore(state.storage.sql, {
          transactionSync: (fn) => state.storage.transactionSync(fn),
        });
        return store.getDelegation(wReset.id);
      }),
    ).toBeNull();
  });

  it("refuses a trusted delegation for every passkey change", async () => {
    expect((await setWindow(owner, APPROVAL_WINDOW_SESSION)).status).toBe(200);
    const window = await openTrustedWindow(owner);
    const changes: Array<Record<string, unknown>> = [
      { kind: "add" },
      { kind: "remove", passkeyIds: ["pk_fake"], targetDeviceId: null },
      { kind: "undo", noticeId: "pkn_fake", passkeyIds: [], deviceIds: [] },
      { kind: "sign-out", deviceIds: ["dev_other"] },
      { kind: "approval-window", minutes: 5 },
      { kind: "approval-window", window: APPROVAL_WINDOW_SESSION },
    ];
    for (const change of changes) {
      const refused = await owner.send("/api/auth/passkey-changes", {
        method: "POST",
        body: JSON.stringify({
          change,
          proof: { type: "delegation", delegationId: window.id, signature: "AAAA" },
        }),
      });
      expect(refused.status).toBe(403);
    }
  });

  it("keeps trusted setting per-device and refuses cross-device delegation use", async () => {
    const other = await ownerSession(HOST, "dev_second");
    expect((await setWindow(owner, APPROVAL_WINDOW_SESSION)).status).toBe(200);
    const window = await openTrustedWindow(owner);

    // Other device stays at the default 5 minutes (not trusted).
    const devices = (await (await owner.send("/api/auth/devices")).json()) as {
      devices: Array<{ id: string; trusted?: boolean }>;
    };
    expect(devices.devices.find((d) => d.id === owner.deviceId)?.trusted).toBe(true);
    expect(devices.devices.find((d) => d.id === other.deviceId)?.trusted).toBe(false);

    // Other device cannot open a session delegation while its own setting is 5.
    const key = await newKey();
    const refusedBegin = await other.send("/api/auth/approval-delegations/options", {
      method: "POST",
      body: JSON.stringify({ publicKey: key.publicKey, window: APPROVAL_WINDOW_SESSION }),
    });
    expect(refusedBegin.status).toBe(400);
    expect(await errorCode(refusedBegin)).toBe("approval_window_invalid");

    // Other device cannot use owner's trusted delegation.
    const approval = await newApproval();
    const signature = await crypto.subtle.sign(
      { name: "ECDSA", hash: "SHA-256" },
      window.privateKey,
      approvalSignaturePayload({
        approvalId: approval.id,
        decision: "allow_once",
        argumentsDigest: await approvalArgumentsDigest(approval.arguments),
        delegationId: window.id,
        deviceId: other.deviceId,
      }),
    );
    const stolen = await other.send(approvalPath(botId, approval.id), {
      method: "POST",
      body: JSON.stringify({
        decision: "allow_once",
        proof: {
          type: "delegation",
          delegationId: window.id,
          signature: base64Url(new Uint8Array(signature)),
        },
      }),
    });
    expect(stolen.status).toBe(403);
    expect(await errorCode(stolen)).toBe("approval_delegation_invalid");
  });

  it("keeps only the 10 newest delegations per device so reloads cannot pile up rows", async () => {
    expect((await setWindow(owner, APPROVAL_WINDOW_SESSION)).status).toBe(200);
    const windows: TrustedWindow[] = [];
    for (let i = 0; i < 11; i += 1) {
      windows.push(await openTrustedWindow(owner));
    }

    const storedIds = await runInDurableObject(rawHub(), (_hub, state) =>
      state.storage.sql
        .exec<{ id: string }>(
          "SELECT id FROM approval_delegations WHERE device_id = ? ORDER BY issued_at ASC, rowid ASC",
          owner.deviceId,
        )
        .toArray()
        .map((row) => row.id),
    );
    expect(storedIds).toHaveLength(10);
    expect(storedIds).not.toContain(windows[0]!.id);
    expect(storedIds).toContain(windows[10]!.id);

    // Oldest (dropped) fails; newest succeeds.
    expect(await errorCode(await signApproval(owner, windows[0]!, await newApproval()))).toBe(
      "approval_delegation_invalid",
    );
    expect((await signApproval(owner, windows[10]!, await newApproval())).status).toBe(200);
  });

  it("supports legacy numeric clients and rejects magic numbers", async () => {
    // Legacy numeric change body still works.
    expect((await setWindow(owner, 15)).status).toBe(200);

    // Legacy windowMinutes field still works.
    const key = await newKey();
    const legacyBegin = await owner.send("/api/auth/approval-delegations/options", {
      method: "POST",
      body: JSON.stringify({ publicKey: key.publicKey, windowMinutes: 15 }),
    });
    expect(legacyBegin.status).toBe(200);

    // Magic numbers and misplaced "session" strings are refused.
    for (const bad of [
      { kind: "approval-window", minutes: 999999 },
      { kind: "approval-window", window: 999999 },
      { kind: "approval-window", minutes: "session" },
    ]) {
      const response = await owner.send("/api/auth/passkey-changes/options", {
        method: "POST",
        body: JSON.stringify({ change: bad }),
      });
      expect(response.status).toBe(400);
    }
  });

  it("upgrades cleanly from schema v28 without losing existing devices or timed delegations", async () => {
    await runInDurableObject(rawHub(), (_hub, state) => {
      const sql = state.storage.sql;
      sql.exec(`
        DROP TABLE approval_delegations;
        CREATE TABLE approval_delegations (
          id            TEXT PRIMARY KEY,
          device_id     TEXT NOT NULL,
          passkey_id    TEXT NOT NULL,
          credential_id TEXT NOT NULL,
          public_key    TEXT NOT NULL,
          issued_at     INTEGER NOT NULL,
          expires_at    INTEGER NOT NULL
        );
        INSERT INTO approval_delegations
          (id, device_id, passkey_id, credential_id, public_key, issued_at, expires_at)
        VALUES ('adl_legacy', 'dev_legacy', 'pk_legacy', 'cred_legacy', 'pub_legacy', 100, 900);
        CREATE TABLE devices_v28 (
          id                      TEXT PRIMARY KEY,
          label                   TEXT NOT NULL,
          token_hash              TEXT NOT NULL UNIQUE,
          created_at              INTEGER NOT NULL,
          last_seen_at            INTEGER,
          revoked_at              INTEGER,
          sign_in_passkey_id      TEXT,
          passkey_signin_unknown  INTEGER NOT NULL DEFAULT 0,
          approval_window_minutes INTEGER NOT NULL DEFAULT 5 CHECK (approval_window_minutes IN (0, 5, 15)),
          passkey_step            TEXT CHECK (passkey_step IN ('setup', 'invite')),
          passkey_recovery_until  INTEGER,
          invited_by_device_id    TEXT
        );
        INSERT INTO devices_v28
          (id, label, token_hash, created_at, approval_window_minutes)
        VALUES ('dev_legacy', 'Old Mac', 'legacy_tok', 1, 15);
        DROP TABLE devices;
        ALTER TABLE devices_v28 RENAME TO devices;
        DELETE FROM schema_migrations WHERE version = 29;
      `);

      const upgraded = initializeSchema(sql, {
        transactionSync: (fn) => state.storage.transactionSync(fn),
      });
      expect(upgraded.appliedVersions).toEqual([29]);
      expect(upgraded.version).toBe(30);
      expect(getSchemaVersion(sql)).toBe(30);

      const store = new HubStore(sql, {
        transactionSync: (fn) => state.storage.transactionSync(fn),
      });
      const legacyDevice = store.getDevice("dev_legacy")!;
      expect(legacyDevice.approvalWindow).toBe(15);
      expect(legacyDevice.approvalWindowMinutes).toBe(15);

      const legacyDelegation = store.getDelegation("adl_legacy")!;
      expect(legacyDelegation.expiresAt).toBe(900);

      // Nullable expires_at now works for session delegations.
      sql.exec(
        `INSERT INTO approval_delegations
           (id, device_id, passkey_id, credential_id, public_key, issued_at, expires_at)
         VALUES ('adl_session', 'dev_legacy', 'pk_legacy', 'cred_legacy', 'pub_session', 200, NULL)`,
      );
      expect(store.getDelegation("adl_session")?.expiresAt).toBeNull();
    });
  });

  it("broadcasts passkeys.changed when changing the approval window", async () => {
    const upgrade = await rawHub().fetch("https://hub/api/events", {
      headers: { Upgrade: "websocket", "x-tinybot-device-id": owner.deviceId },
    });
    const socket = upgrade.webSocket!;
    const seen: string[] = [];
    socket.accept();
    socket.addEventListener("message", (event) => {
      seen.push((JSON.parse(String(event.data)) as { type: string }).type);
    });
    socket.send(JSON.stringify({ type: "sync", cursors: {} }));
    await expect.poll(() => seen).toContain("app.state");

    expect((await setWindow(owner, APPROVAL_WINDOW_SESSION)).status).toBe(200);
    await expect.poll(() => seen).toContain("passkeys.changed");
    socket.close();
  });
});
