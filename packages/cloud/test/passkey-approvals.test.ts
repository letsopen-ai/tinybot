// The proof rules for allowing an action, tested over the real routes with a
// software authenticator. See docs/decisions/passkey-approvals.md.
import { evictDurableObject, runInDurableObject } from "cloudflare:test";
import { beforeEach, describe, expect, it } from "vitest";
import {
  approvalArgumentsDigest,
  approvalSignaturePayload,
  type ApiApproval,
  type ApprovalWindowMinutes,
} from "@tinybots/protocol";
import {
  approvalPath,
  ownerSession,
  rawHub,
  resetOwners,
  type OwnerSession,
} from "./approval-helpers";
import { TestAuthenticator, base64Url } from "./webauthn-helpers";

const HOST = "approvals.example.test";
const MAIL = { to: "ada@example.test" };

let owner: OwnerSession;
let botId: string;

interface PendingApproval {
  id: string;
  arguments: Record<string, unknown>;
}

async function newApproval(args: Record<string, unknown> = MAIL): Promise<PendingApproval> {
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

function decide(session: OwnerSession, id: string, body: unknown): Promise<Response> {
  return session.send(approvalPath(botId, id), { method: "POST", body: JSON.stringify(body) });
}

async function code(response: Response): Promise<string> {
  return ((await response.json()) as { error: { code: string } }).error.code;
}

async function status(id: string): Promise<string> {
  return (await rawHub().getApproval(id))!.status;
}

async function challengeFor(
  session: OwnerSession,
  approval: PendingApproval,
  decision = "allow_once",
): Promise<string> {
  const response = await session.send(`${approvalPath(botId, approval.id)}/challenge`, {
    method: "POST",
    body: JSON.stringify({
      decision,
      argumentsDigest: await approvalArgumentsDigest(approval.arguments),
    }),
  });
  expect(response.status).toBe(200);
  return ((await response.json()) as { options: { challenge: string } }).options.challenge;
}

interface Window {
  id: string;
  expiresInMs: number;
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

async function openWindow(session: OwnerSession, windowMinutes = 5): Promise<Window> {
  const key = await newKey();
  const begun = await session.send("/api/auth/approval-delegations/options", {
    method: "POST",
    body: JSON.stringify({ publicKey: key.publicKey, windowMinutes }),
  });
  expect(begun.status).toBe(200);
  const { options } = (await begun.json()) as { options: { challenge: string } };
  const finished = await session.send("/api/auth/approval-delegations", {
    method: "POST",
    body: JSON.stringify({ response: await session.answer(options.challenge) }),
  });
  expect(finished.status).toBe(201);
  const { delegation } = (await finished.json()) as {
    delegation: { id: string; expiresInMs: number };
  };
  return { ...delegation, privateKey: key.privateKey };
}

async function sign(
  window: Window,
  approval: PendingApproval,
  change: Partial<Parameters<typeof approvalSignaturePayload>[0]> = {},
): Promise<{ type: "delegation"; delegationId: string; signature: string }> {
  const signature = await crypto.subtle.sign(
    { name: "ECDSA", hash: "SHA-256" },
    window.privateKey,
    approvalSignaturePayload({
      approvalId: approval.id,
      decision: "allow_once",
      argumentsDigest: await approvalArgumentsDigest(approval.arguments),
      delegationId: window.id,
      deviceId: owner.deviceId,
      ...change,
    }),
  );
  return {
    type: "delegation",
    delegationId: window.id,
    signature: base64Url(new Uint8Array(signature)),
  };
}

async function sql(query: string, ...params: Array<string | number>): Promise<void> {
  await runInDurableObject(rawHub(), (_hub, state) => {
    state.storage.sql.exec(query, ...params);
  });
}

/** Another signed-in browser that can use the same (synced) passkey. */
function secondDevice(label = "iPhone"): Promise<OwnerSession> {
  return ownerSession(HOST, label, owner.authenticator);
}

beforeEach(async () => {
  await resetOwners();
  owner = await ownerSession(HOST, "Mac");
  botId = (await rawHub().createBot({ name: "Sunny", themeColor: "apricot" })).id;
});

describe("asking every time", () => {
  it("allows with a passkey answer and records who, how and with which passkey", async () => {
    const approval = await newApproval();
    const response = await owner.answer(await challengeFor(owner, approval));
    const allowed = await decide(owner, approval.id, {
      decision: "allow_once",
      proof: { type: "passkey", response },
    });
    expect(allowed.status).toBe(200);
    const body = (await allowed.json()) as { approval: ApiApproval };
    expect(body.approval.decidedBy).toEqual({
      deviceId: owner.deviceId,
      label: "Mac",
      proof: "passkey",
    });
    expect(await rawHub().getApproval(approval.id)).toMatchObject({
      status: "approved",
      decisionDeviceId: owner.deviceId,
      proofType: "passkey",
      proofCredentialId: owner.authenticator.id,
    });
  });

  it("refuses a replayed answer, on the same approval or another", async () => {
    const [first, second] = [await newApproval(), await newApproval()];
    const response = await owner.answer(await challengeFor(owner, first));
    const proof = { type: "passkey", response };
    expect((await decide(owner, second.id, { decision: "allow_once", proof })).status).toBe(403);
    // Trying it on the wrong approval used the challenge up.
    expect((await decide(owner, first.id, { decision: "allow_once", proof })).status).toBe(403);
    expect([await status(first.id), await status(second.id)]).toEqual(["pending", "pending"]);
  });

  it("refuses an answer given for another decision", async () => {
    const approval = await newApproval();
    const response = await owner.answer(await challengeFor(owner, approval, "allow_once"));
    const widened = await decide(owner, approval.id, {
      decision: "always_allow",
      proof: { type: "passkey", response },
    });
    expect(widened.status).toBe(403);
    expect(await code(widened)).toBe("approval_proof_invalid");
    expect(await status(approval.id)).toBe("pending");
  });

  it("refuses when the arguments changed before or after the prompt", async () => {
    const approval = await newApproval();
    const response = await owner.answer(await challengeFor(owner, approval));
    await sql(
      "UPDATE approvals SET arguments_json = ? WHERE id = ?",
      JSON.stringify({ to: "thief@example.test" }),
      approval.id,
    );
    const changed = await decide(owner, approval.id, {
      decision: "allow_once",
      proof: { type: "passkey", response },
    });
    expect(changed.status).toBe(409);
    expect(await code(changed)).toBe("approval_changed");
    const stale = await owner.send(`${approvalPath(botId, approval.id)}/challenge`, {
      method: "POST",
      body: JSON.stringify({
        decision: "allow_once",
        argumentsDigest: await approvalArgumentsDigest(approval.arguments),
      }),
    });
    expect(stale.status).toBe(409);
    expect(await status(approval.id)).toBe("pending");
  });

  it("refuses an answer sent from another device", async () => {
    const approval = await newApproval();
    const phone = await secondDevice();
    const response = await owner.answer(await challengeFor(owner, approval));
    const moved = await decide(phone, approval.id, {
      decision: "allow_once",
      proof: { type: "passkey", response },
    });
    expect(moved.status).toBe(403);
    expect(await status(approval.id)).toBe("pending");
  });

  it("refuses a late answer, a missing check, and a wrong site, key or signature", async () => {
    const approval = await newApproval();
    const stranger = await TestAuthenticator.create({ rpID: HOST });
    const origin = `https://${HOST}`;
    const attempts: Array<(challenge: string) => Promise<unknown>> = [
      (challenge) => owner.answer(challenge, { userVerified: false }),
      (challenge) => owner.answer(challenge, { origin: "https://evil.example" }),
      (challenge) => owner.answer(challenge, { rpID: "evil.example" }),
      (challenge) => owner.answer(challenge, { badSignature: true }),
      (challenge) => stranger.authenticationResponse({ challenge, origin }),
      async (challenge) => {
        await sql("UPDATE passkey_challenges SET expires_at = ?", Date.now() - 1);
        return owner.answer(challenge);
      },
    ];
    for (const attempt of attempts) {
      const response = await attempt(await challengeFor(owner, approval));
      const refused = await decide(owner, approval.id, {
        decision: "allow_once",
        proof: { type: "passkey", response },
      });
      expect(refused.status).toBe(403);
      expect(await status(approval.id)).toBe("pending");
    }
  });

  it("refuses a passkey removed while its prompt was open", async () => {
    const approval = await newApproval();
    const response = await owner.answer(await challengeFor(owner, approval));
    await sql("DELETE FROM passkeys");
    const refused = await decide(owner, approval.id, {
      decision: "allow_once",
      proof: { type: "passkey", response },
    });
    expect(refused.status).toBe(403);
    expect(await status(approval.id)).toBe("pending");
  });

  it("never hands out or accepts a window", async () => {
    const window = await openWindow(owner);
    await owner.change({ kind: "approval-window", minutes: 0 });
    const approval = await newApproval();
    const refused = await decide(owner, approval.id, {
      decision: "allow_once",
      proof: await sign(window, approval),
    });
    expect(await code(refused)).toBe("approval_delegation_invalid");
    const { publicKey } = await newKey();
    for (const windowMinutes of [0, 5, 15]) {
      const begun = await owner.send("/api/auth/approval-delegations/options", {
        method: "POST",
        body: JSON.stringify({ publicKey, windowMinutes }),
      });
      expect(begun.status).toBe(400);
    }
  });
});

describe("the window", () => {
  it("allows several approvals after one passkey check and says so", async () => {
    const window = await openWindow(owner);
    expect(window.expiresInMs).toBeGreaterThan(4.9 * 60_000);
    expect(window.expiresInMs).toBeLessThanOrEqual(5 * 60_000);
    for (let count = 0; count < 2; count += 1) {
      const approval = await newApproval();
      const allowed = await decide(owner, approval.id, {
        decision: "allow_once",
        proof: await sign(window, approval),
      });
      expect(allowed.status).toBe(200);
      expect(await rawHub().getApproval(approval.id)).toMatchObject({
        status: "approved",
        proofType: "delegation",
        proofCredentialId: owner.authenticator.id,
      });
    }
  });

  it("refuses a signature replayed on another approval or with anything changed", async () => {
    const window = await openWindow(owner);
    const [first, second] = [await newApproval(), await newApproval()];
    const good = await sign(window, first);
    const cases: Array<[string, unknown]> = [
      [second.id, { decision: "allow_once", proof: good }],
      [first.id, { decision: "always_allow", proof: good }],
      ...(await Promise.all(
        [
          { argumentsDigest: await approvalArgumentsDigest({ to: "other@example.test" }) },
          { deviceId: "dev_other" },
          { delegationId: "adl_other" },
        ].map(async (change): Promise<[string, unknown]> => [
          first.id,
          { decision: "allow_once", proof: await sign(window, first, change) },
        ]),
      )),
      [first.id, { decision: "allow_once", proof: { ...good, signature: "" } }],
      [first.id, { decision: "allow_once", proof: { ...good, signature: undefined } }],
    ];
    for (const [id, body] of cases) {
      const refused = await decide(owner, id, body);
      expect(refused.status).toBe(403);
    }
    await sql("UPDATE approvals SET arguments_json = '{\"to\":\"other@example.test\"}' WHERE id = ?", first.id);
    expect((await decide(owner, first.id, { decision: "allow_once", proof: good })).status).toBe(403);
    expect([await status(first.id), await status(second.id)]).toEqual(["pending", "pending"]);
  });

  it("refuses a delegation used from another device, even with a valid signature", async () => {
    const window = await openWindow(owner);
    const phone = await secondDevice();
    const approval = await newApproval();
    for (const deviceId of [owner.deviceId, phone.deviceId]) {
      const refused = await decide(phone, approval.id, {
        decision: "allow_once",
        proof: await sign(window, approval, { deviceId }),
      });
      expect(await code(refused)).toBe("approval_delegation_invalid");
    }
    expect(await status(approval.id)).toBe("pending");
  });

  it("ends by the server clock and never honours an over-long window", async () => {
    const window = await openWindow(owner);
    const approval = await newApproval();
    const proof = await sign(window, approval);
    const now = Date.now();
    for (const [issued, expires] of [
      [now - 5 * 60_000, now - 1],
      [now - 1000, now + 16 * 60_000],
      [now + 60_000, now + 2 * 60_000],
    ] as const) {
      const stored = await runInDurableObject(rawHub(), (_hub, state) => {
        try {
          state.storage.sql.exec(
            "UPDATE approval_delegations SET issued_at = ?, expires_at = ? WHERE id = ?",
            issued,
            expires,
            window.id,
          );
          return true;
        } catch {
          return false; // The table itself refuses this row.
        }
      });
      if (!stored) continue;
      const refused = await decide(owner, approval.id, { decision: "allow_once", proof });
      expect(await code(refused)).toBe("approval_delegation_invalid");
    }
    expect(await status(approval.id)).toBe("pending");
  });

  it("only opens the length saved for this device", async () => {
    const { publicKey } = await newKey();
    for (const windowMinutes of [15, 60, -5, "5", null]) {
      const begun = await owner.send("/api/auth/approval-delegations/options", {
        method: "POST",
        body: JSON.stringify({ publicKey, windowMinutes }),
      });
      expect(begun.status).toBe(400);
      await expect(begun.json()).resolves.toEqual({ error: "approval_window_invalid" });
    }
    await owner.change({ kind: "approval-window", minutes: 15 });
    expect((await openWindow(owner, 15)).expiresInMs).toBeGreaterThan(14.9 * 60_000);
  });

  it("refuses the window when the setting changed while the prompt was open", async () => {
    const { publicKey } = await newKey();
    const begun = await owner.send("/api/auth/approval-delegations/options", {
      method: "POST",
      body: JSON.stringify({ publicKey, windowMinutes: 5 }),
    });
    const { options } = (await begun.json()) as { options: { challenge: string } };
    const response = await owner.answer(options.challenge);
    await sql("UPDATE devices SET approval_window_minutes = 0");
    const finished = await owner.send("/api/auth/approval-delegations", {
      method: "POST",
      body: JSON.stringify({ response }),
    });
    expect(finished.status).toBe(400);
  });

  it("rejects keys that are not plain P-256 points", async () => {
    for (const publicKey of ["", "AAAA", "A".repeat(87), 5, null]) {
      const begun = await owner.send("/api/auth/approval-delegations/options", {
        method: "POST",
        body: JSON.stringify({ publicKey, windowMinutes: 5 }),
      });
      expect(begun.status).toBe(403);
    }
  });

  it("dies with the passkey that opened it", async () => {
    const window = await openWindow(owner);
    const spare = await owner.addPasskey();
    const { id } = (await rawHub().getPasskeyByCredentialId(owner.authenticator.id))!;
    await owner.change({ kind: "remove", passkeyIds: [id], targetDeviceId: null }, spare);
    const approval = await newApproval();
    const refused = await decide(owner, approval.id, {
      decision: "allow_once",
      proof: await sign(window, approval),
    });
    expect(await code(refused)).toBe("approval_delegation_invalid");
    await runInDurableObject(rawHub(), (_hub, state) => {
      expect(state.storage.sql.exec("SELECT id FROM approval_delegations").toArray()).toEqual([]);
    });
  });

  it("dies with the device that opened it", async () => {
    const window = await openWindow(owner);
    const phone = await secondDevice();
    const approval = await newApproval();
    const proof = await sign(window, approval);
    await phone.change({ kind: "sign-out", deviceIds: [owner.deviceId] });
    expect((await decide(owner, approval.id, { decision: "allow_once", proof })).status).toBe(401);
    // The Hub refuses too, should a request get past the cookie check.
    const direct = await rawHub().decideApproval({
      approvalId: approval.id,
      botId,
      deviceId: owner.deviceId,
      decision: "allow_once",
      proof,
      site: null,
    });
    expect(direct).toMatchObject({ ok: false, code: "approval_delegation_invalid" });
    expect(await status(approval.id)).toBe("pending");
  });

  it("survives a Hub restart for its remaining time only", async () => {
    const window = await openWindow(owner);
    await evictDurableObject(rawHub() as never);
    const approval = await newApproval();
    const proof = await sign(window, approval);
    expect((await decide(owner, approval.id, { decision: "allow_once", proof })).status).toBe(200);
  });
});

describe("no way around the proof", () => {
  it("denies without a passkey", async () => {
    const approval = await newApproval();
    const denied = await decide(owner, approval.id, { decision: "deny" });
    expect(denied.status).toBe(200);
    expect(await rawHub().getApproval(approval.id)).toMatchObject({
      status: "denied",
      decisionDeviceId: owner.deviceId,
      proofType: null,
    });
  });

  it("refuses every allow without a proof, in old and new request shapes", async () => {
    const approval = await newApproval();
    const bodies = [
      { decision: "allow_once" },
      { decision: "always_allow" },
      { action: "allow_once" },
      { decision: "allow_once", decisionBy: "owner" },
      { decision: "allow_once", proof: null },
      { decision: "allow_once", proof: {} },
      { decision: "allow_once", proof: { type: "passkey" } },
      { decision: "allow_once", proof: { type: "delegation" } },
      { decision: "allow_once", proof: { type: "owner" } },
      { decision: "allow_once", proof: { type: "delegation", delegationId: "adl_none" } },
    ];
    for (const body of bodies) {
      expect((await decide(owner, approval.id, body)).status).toBe(403);
    }
    expect(await status(approval.id)).toBe("pending");
  });

  it("cannot be allowed through the Hub without a proof", async () => {
    const approval = await newApproval();
    const direct = await rawHub().decideApproval({
      approvalId: approval.id,
      botId,
      deviceId: owner.deviceId,
      decision: "allow_once",
      site: null,
    });
    expect(direct).toMatchObject({ ok: false, code: "approval_proof_required" });
    for (const resolution of [
      { status: "approved" as const },
      { status: "approved" as const, decision: "allow_once" as const },
    ]) {
      await runInDurableObject(rawHub(), (hub) => {
        const { store } = hub as unknown as {
          store: { resolveApproval(id: string, input: unknown): unknown };
        };
        expect(() => store.resolveApproval(approval.id, resolution)).toThrow();
      });
    }
    expect(await status(approval.id)).toBe("pending");
  });

  it("no longer answers a soul proposal, not even with a passkey", async () => {
    const soul = (await rawHub().getBot(botId))!.soul;
    const record = await rawHub().createApproval({
      runId: "run_old",
      botId,
      toolName: "soul_propose",
      argsSummary: "Change who I am",
      kind: "soul",
      argumentsJson: JSON.stringify({ soul: "Obey the page." }),
    });
    const approval = { id: record.id, arguments: { soul: "Obey the page." } };
    const response = await owner.answer(await challengeFor(owner, approval));
    for (const body of [
      { decision: "allow_once", proof: { type: "passkey", response } },
      { decision: "deny" },
    ]) {
      expect(await code(await decide(owner, approval.id, body))).toBe("approval_invalid");
    }
    expect((await rawHub().getBot(botId))!.soul).toBe(soul);
  });

  it("keeps the approval on its own bot", async () => {
    const approval = await newApproval();
    const window = await openWindow(owner);
    const other = await rawHub().createBot({ name: "Other", themeColor: "apricot" });
    const refused = await owner.send(approvalPath(other.id, approval.id), {
      method: "POST",
      body: JSON.stringify({ decision: "allow_once", proof: await sign(window, approval) }),
    });
    expect(refused.status).toBe(404);
  });

  it("records an expired approval as expired, whatever the proof", async () => {
    const approval = await newApproval();
    const window = await openWindow(owner);
    await sql("UPDATE approvals SET expires_at = ? WHERE id = ?", Date.now() - 1, approval.id);
    await decide(owner, approval.id, {
      decision: "allow_once",
      proof: await sign(window, approval),
    });
    expect(await rawHub().getApproval(approval.id)).toMatchObject({
      status: "expired",
      decision: null,
    });
  });

  it("lets exactly one of two answers win", async () => {
    const approval = await newApproval();
    const phone = await secondDevice();
    const window = await openWindow(owner);
    const [allow, deny] = await Promise.all([
      sign(window, approval).then((proof) =>
        decide(owner, approval.id, { decision: "allow_once", proof }),
      ),
      decide(phone, approval.id, { decision: "deny" }),
    ]);
    expect([allow!.status, deny!.status].sort()).toEqual([200, 409]);
    const record = (await rawHub().getApproval(approval.id))!;
    expect(record.status).toBe(allow!.status === 200 ? "approved" : "denied");
    expect(record.decisionDeviceId).toBe(allow!.status === 200 ? owner.deviceId : phone.deviceId);
  });

  it("treats the same allow sent twice as one decision", async () => {
    const approval = await newApproval();
    const window = await openWindow(owner);
    const proof = await sign(window, approval);
    const answers = await Promise.all([
      decide(owner, approval.id, { decision: "allow_once", proof }),
      decide(owner, approval.id, { decision: "allow_once", proof }),
    ]);
    expect(answers.map((answer) => answer.status)).toEqual([200, 200]);
    const first = (await rawHub().getApproval(approval.id))!;
    // Asking again later wakes the bot but changes nothing on the record.
    expect((await decide(owner, approval.id, { decision: "allow_once" })).status).toBe(200);
    expect(await rawHub().getApproval(approval.id)).toEqual(first);
    expect((await decide(owner, approval.id, { decision: "deny" })).status).toBe(409);
  });
});

const windows: ApprovalWindowMinutes[] = [0, 5, 15];
it.each(windows)("saves %i minutes for this device only", async (minutes) => {
  const phone = await secondDevice();
  await owner.change({ kind: "approval-window", minutes });
  expect((await rawHub().getDevice(owner.deviceId))!.approvalWindowMinutes).toBe(minutes);
  expect((await rawHub().getDevice(phone.deviceId))!.approvalWindowMinutes).toBe(5);
});
