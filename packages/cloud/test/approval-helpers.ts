// An owner with a real (test) passkey, for tests that need to say yes. It goes
// through the same routes and cryptography as the app; only the first passkey
// row is written directly, because sign-in is covered elsewhere.
import { env, runInDurableObject } from "cloudflare:test";
import { approvalArgumentsDigest, type ApiApprovalDecision } from "@tinybots/protocol";
import worker from "../src/index";
import {
  HUB_INSTANCE_NAME,
  createSessionCookie,
  hashDeviceToken,
  newDeviceToken,
} from "../src/auth/session";
import type { Env } from "../src/env";
import { TestAuthenticator, base64Url } from "./webauthn-helpers";

export type Send = (path: string, init?: RequestInit) => Promise<Response>;

export interface Owner {
  deviceId: string;
  origin: string;
  authenticator: TestAuthenticator;
  counter: number;
}

export function rawHub() {
  return env.HUB.get(env.HUB.idFromName(HUB_INSTANCE_NAME));
}

/** Passkeys need a configured host; plain test env has none. */
export function envWithHost(host: string): Env {
  return { ...env, PUBLIC_HOST: host } as unknown as Env;
}

export async function seedDevice(deviceId: string, label = "Mac"): Promise<void> {
  const hub = rawHub();
  if (!(await hub.getDevice(deviceId))) {
    await hub.createDevice({ id: deviceId, label, tokenHash: `hash_${deviceId}` });
  }
}

export async function seedPasskey(deviceId: string, authenticator: TestAuthenticator): Promise<string> {
  const id = `pk_${authenticator.id}`;
  await runInDurableObject(rawHub(), (_hub, state) => {
    state.storage.sql.exec(
      `INSERT INTO passkeys (id, credential_id, public_key, device_id, name, created_at)
       VALUES (?, ?, ?, ?, 'Test passkey', ?)`,
      id,
      authenticator.id,
      base64Url(authenticator.publicKeyCose),
      deviceId,
      Date.now(),
    );
  });
  return id;
}

export async function seedOwner(host: string, deviceId: string, label?: string): Promise<Owner> {
  await seedDevice(deviceId, label);
  const authenticator = await TestAuthenticator.create({ rpID: host });
  await seedPasskey(deviceId, authenticator);
  return { deviceId, origin: `https://${host}`, authenticator, counter: 0 };
}

export async function assertionFor(owner: Owner, options: { challenge: string }): Promise<unknown> {
  owner.counter += 1;
  return owner.authenticator.authenticationResponse({
    challenge: options.challenge,
    origin: owner.origin,
    counter: owner.counter,
  });
}

export function approvalPath(botId: string, approvalId: string): string {
  return `/api/bots/${encodeURIComponent(botId)}/approvals/${encodeURIComponent(approvalId)}`;
}

/** The passkey proof for one approval, as "every time" makes it. */
export async function passkeyProof(
  send: Send,
  owner: Owner,
  approval: { id: string; botId: string; arguments: Record<string, unknown> },
  decision: ApiApprovalDecision,
): Promise<unknown> {
  const begun = await send(`${approvalPath(approval.botId, approval.id)}/challenge`, {
    method: "POST",
    body: JSON.stringify({
      decision,
      argumentsDigest: await approvalArgumentsDigest(approval.arguments),
    }),
  });
  if (!begun.ok) return undefined;
  const { options } = (await begun.json()) as { options: { challenge: string } };
  return { type: "passkey", response: await assertionFor(owner, options) };
}

/** Answers an approval the way the app does: deny plainly, allow with proof. */

/** The passkey proof for one access-widening change, as "every time" makes it. */
export async function accessChangePasskeyProof(
  send: Send,
  owner: Owner,
  change: Record<string, unknown>,
): Promise<unknown> {
  const begun = await send("/api/auth/access-changes/options", {
    method: "POST",
    body: JSON.stringify({ change }),
  });
  if (!begun.ok) return undefined;
  const body = (await begun.json()) as { mode: string; options?: { challenge: string } };
  if (body.mode !== "passkey" || !body.options) return undefined;
  return { type: "passkey", response: await assertionFor(owner, body.options) };
}

/** A real-passkey `AccessProofInput` for direct Hub RPC calls in tests. */
export async function hubAccessProof(
  stub: ReturnType<typeof rawHub>,
  owner: Owner,
  change: Record<string, unknown>,
): Promise<{
  deviceId: string;
  proof: unknown;
  site: { rpID: string; origin: string };
}> {
  const site = { rpID: new URL(owner.origin).hostname, origin: owner.origin };
  const begun = await stub.beginAccessChange({ deviceId: owner.deviceId, change, site });
  if (!begun.ok) {
    throw new Error(`beginAccessChange failed: ${begun.code} ${begun.error}`);
  }
  if (begun.result.mode === "free") {
    return { deviceId: owner.deviceId, proof: undefined, site };
  }
  if (begun.result.mode !== "passkey") {
    throw new Error(`unexpected beginAccessChange mode: ${begun.result.mode}`);
  }
  return {
    deviceId: owner.deviceId,
    proof: { type: "passkey", response: await assertionFor(owner, begun.result.options) },
    site,
  };
}
export async function decideWithPasskey(
  send: Send,
  owner: Owner,
  botId: string,
  approvalId: string,
  decision: ApiApprovalDecision,
): Promise<Response> {
  const stored = await rawHub().getApproval(approvalId);
  const proof =
    decision === "deny"
      ? undefined
      : await passkeyProof(
          send,
          owner,
          {
            id: approvalId,
            botId,
            arguments: JSON.parse(stored?.argumentsJson ?? "{}") as Record<string, unknown>,
          },
          decision,
        );
  return send(approvalPath(botId, approvalId), {
    method: "POST",
    body: JSON.stringify({ decision, ...(proof ? { proof } : {}) }),
  });
}

type AnswerOptions = Partial<Parameters<TestAuthenticator["authenticationResponse"]>[0]>;

/** A signed-in browser that talks to the real Worker with its own cookie. */
export interface OwnerSession {
  deviceId: string;
  /** The passkey this browser answers prompts with. */
  authenticator: TestAuthenticator;
  send: Send;
  answer(challenge: string, options?: AnswerOptions, by?: TestAuthenticator): Promise<unknown>;
  /** Makes one passkey change with a fresh check, and expects it to work. */
  change(change: unknown, by?: TestAuthenticator): Promise<void>;
  /** Adds another passkey, vouched for by this browser's own. */
  addPasskey(by?: TestAuthenticator): Promise<TestAuthenticator>;
}

/** Counters live here because one synced passkey can serve many sessions. */
const counters = new WeakMap<TestAuthenticator, number>();
let ownerIp = 0;

/**
 * Signs a browser in. Pass an authenticator to share an existing passkey, or
 * null for a browser that has none; by default it brings the first passkey.
 */
export async function ownerSession(
  host: string,
  label: string,
  passkey?: TestAuthenticator | null,
  method: "setup" | "invite" | "none" = "none",
): Promise<OwnerSession> {
  const testEnv = envWithHost(host);
  const token = newDeviceToken();
  const setCookie = (await createSessionCookie(testEnv, token))!;
  const { id: deviceId } = await rawHub().createDevice({
    label,
    tokenHash: await hashDeviceToken(token),
    // A sign-in from before passkeys were required has no step of its own.
    passkeyStep: method === "none" ? null : method,
  });
  const authenticator = passkey ?? (await TestAuthenticator.create({ rpID: host }));
  if (passkey === undefined) await seedPasskey(deviceId, authenticator);
  const origin = `https://${host}`;
  const cookie = setCookie.split(";")[0]!;
  ownerIp += 1;
  const ip = `198.19.0.${(ownerIp % 250) + 1}`;

  const send: Send = (path, init = {}) =>
    worker.fetch!(
      new Request(`${origin}${path}`, {
        ...init,
        headers: { cookie, origin, "content-type": "application/json", "cf-connecting-ip": ip },
      }) as unknown as Parameters<NonNullable<typeof worker.fetch>>[0],
      testEnv,
      { waitUntil() {}, passThroughOnException() {} } as unknown as ExecutionContext,
    ) as Promise<Response>;

  const answer: OwnerSession["answer"] = (challenge, options = {}, by = authenticator) => {
    const counter = (counters.get(by) ?? 0) + 1;
    counters.set(by, counter);
    return by.authenticationResponse({ challenge, origin, counter, ...options });
  };
  const json = async <T>(response: Response, status: number): Promise<T> => {
    if (response.status !== status) {
      throw new Error(`expected ${status}, got ${response.status}: ${await response.text()}`);
    }
    return (await response.json()) as T;
  };
  const post = (path: string, body: unknown) =>
    send(path, { method: "POST", body: JSON.stringify(body) });

  return {
    deviceId,
    authenticator,
    send,
    answer,
    async change(change, by) {
      const { options } = await json<{ options: { challenge: string } }>(
        await post("/api/auth/passkey-changes/options", { change }),
        200,
      );
      const response = await answer(options.challenge, {}, by);
      await json(await post("/api/auth/passkey-changes", { change, response }), 200);
    },
    async addPasskey(by) {
      const added = await TestAuthenticator.create({ rpID: host });
      const { options } = await json<{ options: { challenge: string } }>(
        await post("/api/auth/passkeys/register/options", {}),
        200,
      );
      const { confirm } = await json<{ confirm: { challenge: string } }>(
        await post("/api/auth/passkeys/register/verify", {
          name: "Another passkey",
          response: await added.registrationResponse({ challenge: options.challenge, origin }),
        }),
        202,
      );
      const response = await answer(confirm.challenge, {}, by);
      await json(await post("/api/auth/passkey-changes", { change: { kind: "add" }, response }), 200);
      return added;
    },
  };
}

/** Forgets every device, passkey and proof in the Hub these tests share. */
export async function resetOwners(): Promise<void> {
  await rawHub().listDevices();
  await runInDurableObject(rawHub(), (_hub, state) => {
    for (const table of [
      "approval_delegations",
      "passkey_event_dismissals",
      "passkey_events",
      "removed_passkeys",
      "push_subscriptions",
      "passkey_challenges",
      "webauthn_challenges",
      "passkeys",
      "device_invites",
      "devices",
    ]) {
      state.storage.sql.exec(`DELETE FROM ${table}`);
    }
  });
}
