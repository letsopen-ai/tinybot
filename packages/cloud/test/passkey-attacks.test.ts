// Attacks tried in the security review of passkey approvals, each asserting
// what must happen instead. Everything goes through the real Worker routes.
import { runInDurableObject } from "cloudflare:test";
import { beforeEach, describe, expect, it } from "vitest";
import {
  approvalPath,
  ownerSession,
  passkeyProof,
  rawHub,
  resetOwners,
  type Owner,
  type OwnerSession,
} from "./approval-helpers";
import { TestAuthenticator } from "./webauthn-helpers";

const HOST = "attacks.example.test";
const ORIGIN = `https://${HOST}`;
const CHECK = { kind: "check" };

let mac: OwnerSession;

function post(session: OwnerSession, path: string, body: unknown = {}): Promise<Response> {
  return session.send(path, { method: "POST", body: JSON.stringify(body) });
}

async function challengeOf(session: OwnerSession, change: unknown): Promise<string> {
  const begun = await post(session, "/api/auth/passkey-changes/options", { change });
  expect(begun.status).toBe(200);
  return ((await begun.json()) as { options: { challenge: string } }).options.challenge;
}

beforeEach(async () => {
  await resetOwners();
  mac = await ownerSession(HOST, "Owner Mac");
});

describe("passkey answers", () => {
  it("accepts a synced passkey that always counts zero, once per answer", async () => {
    for (let round = 0; round < 2; round += 1) {
      const response = await mac.answer(await challengeOf(mac, CHECK), { counter: 0 });
      const send = () => post(mac, "/api/auth/passkey-changes", { change: CHECK, response });
      const statuses = (await Promise.all([send(), send()])).map(({ status }) => status);
      expect(statuses.sort()).toEqual([200, 403]);
    }
  });

  type Answer = { rawId: unknown; response: Record<string, unknown> };
  it.each<[string, { origin?: string }, (answer: Answer) => void]>([
    ["another origin", { origin: "https://evil.test" }, () => {}],
    ["another user handle", {}, (answer) => (answer.response.userHandle = "YXR0YWNrZXI")],
    ["a user handle that is not text", {}, (answer) => (answer.response.userHandle = { a: 1 })],
    ["ids that do not match", {}, (answer) => (answer.rawId = "zz")],
    ["an empty signature", {}, (answer) => (answer.response.signature = "")],
    ["broken authenticator data", {}, (answer) => (answer.response.authenticatorData = "AAAA")],
  ])("refuses %s", async (_name, options, change) => {
    const answer = (await mac.answer(await challengeOf(mac, CHECK), options)) as Answer;
    change(answer);
    const refused = await post(mac, "/api/auth/passkey-changes", {
      change: CHECK,
      response: answer,
    });
    expect(refused.status).toBe(403);
  });

  it("never moves the counter back when two sign-ins overlap", async () => {
    const hub = rawHub();
    const { id } = (await hub.getPasskeyByCredentialId(mac.authenticator.id))!;
    const signIn = (tokenHash: string, signInPasskeyCounter: number) =>
      runInDurableObject(hub, (instance) =>
        instance
          .createDevice({ label: "Phone", tokenHash, signInPasskeyId: id, signInPasskeyCounter })
          .then(() => "signed in")
          .catch((error: { code?: string }) => error.code),
      );
    expect(await signIn("overlap-9", 9)).toBe("signed in");
    expect(await signIn("overlap-4", 4)).toBe("passkey_proof_invalid");
    expect(await signIn("overlap-9-again", 9)).toBe("passkey_proof_invalid");
    expect((await hub.getPasskey(id))!.counter).toBe(9);
    expect(await hub.getDeviceByTokenHash("overlap-4")).toBeNull();
  });

  it("refuses to register a passkey from inside another site's frame", async () => {
    const added = await TestAuthenticator.create({ rpID: HOST });
    const begun = await post(mac, "/api/auth/passkeys/register/options");
    const { options } = (await begun.json()) as { options: { challenge: string } };
    const refused = await post(mac, "/api/auth/passkeys/register/verify", {
      name: "Framed",
      response: await added.registrationResponse({
        challenge: options.challenge,
        origin: ORIGIN,
        crossOrigin: true,
      }),
    });
    expect(refused.status).toBe(400);
    expect(await rawHub().countPasskeys()).toBe(1);
  });

  // Accepted in the threat model: it only annoys, and only on that device.
  it("a stolen cookie can push out open prompts on its own device only", async () => {
    const phone = await ownerSession(HOST, "iPhone", mac.authenticator);
    const here = await challengeOf(mac, CHECK);
    const there = await challengeOf(phone, CHECK);
    for (let count = 0; count < 10; count += 1) await challengeOf(mac, CHECK);
    const send = async (session: OwnerSession, challenge: string) =>
      (
        await post(session, "/api/auth/passkey-changes", {
          change: CHECK,
          response: await session.answer(challenge),
        })
      ).status;
    expect(await send(mac, here)).toBe(403);
    expect(await send(phone, there)).toBe(200);
  });
});

describe("approvals", () => {
  let botId: string;
  let owner: Owner;

  beforeEach(async () => {
    botId = (await rawHub().createBot({ name: "Attacked", themeColor: "apricot" })).id;
    owner = {
      deviceId: mac.deviceId,
      origin: ORIGIN,
      authenticator: mac.authenticator,
      counter: 100,
    };
  });

  const newApproval = () =>
    rawHub().createApproval({
      runId: "run",
      botId,
      toolName: "send",
      argsSummary: "",
      kind: "connector",
      connectorId: "conn",
      machineId: "conn",
      argumentsJson: '{"__proto__":{"x":1},"n":12345678901234567890}',
    });
  const proofFor = (approval: { id: string; argumentsJson: string | null }) =>
    passkeyProof(
      mac.send,
      owner,
      { id: approval.id, botId, arguments: JSON.parse(approval.argumentsJson!) },
      "allow_once",
    );

  it("records exactly one of three answers sent at once", async () => {
    const approval = await newApproval();
    const proof = await proofFor(approval);
    const path = approvalPath(botId, approval.id);
    const answers = await Promise.all([
      post(mac, path, { decision: "allow_once", proof }),
      post(mac, path, { decision: "deny" }),
      post(mac, path, { decision: "always_allow", proof }),
    ]);
    expect(answers.filter(({ status }) => status === 200)).toHaveLength(1);
    // The proof was for allowing once, so "always" can never be what won.
    expect(["allow_once", "deny"]).toContain((await rawHub().getApproval(approval.id))!.decision);
  });

  it("refuses old request shapes, made-up proofs and answers to other prompts", async () => {
    const used = await newApproval();
    const proof = await proofFor(used);
    const allowed = await post(mac, approvalPath(botId, used.id), { decision: "allow_once", proof });
    expect(await rawHub().getApproval(used.id)).toMatchObject({ status: "approved" });
    void allowed;

    const approval = await newApproval();
    const change = await mac.answer(await challengeOf(mac, CHECK), { counter: 500 });
    for (const body of [
      { decision: "allow_once" },
      { action: "allow_once" },
      { decision: "allow_once", proof },
      { decision: "allow_once", proof: [] },
      { decision: "always_allow", proof: { type: "delegation", delegationId: "x", signature: "" } },
      { decision: "allow_once", proof: { type: "passkey", response: change } },
    ]) {
      const refused = await post(mac, approvalPath(botId, approval.id), body);
      expect(refused.status).toBeGreaterThanOrEqual(400);
      expect(refused.status).toBeLessThan(500);
    }
    expect((await rawHub().getApproval(approval.id))!.status).toBe("pending");
  });
});
