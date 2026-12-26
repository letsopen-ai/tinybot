import { env, runInDurableObject } from "cloudflare:test";
import { expect } from "vitest";
import type { Platform } from "@tinybots/protocol";
import type { HubDO } from "../src/hub-do";
import type { MachineRecord } from "../src/hub/store";
import { TestAuthenticator, base64Url } from "./webauthn-helpers";

export type HubStub = ReturnType<typeof env.HUB.get>;

export const TEST_PASSKEY_HOST = "tinybot.test";
export const TEST_PASSKEY_SITE = {
  rpID: TEST_PASSKEY_HOST,
  origin: `https://${TEST_PASSKEY_HOST}`,
};

const stubOwners = new WeakMap<
  object,
  { deviceId: string; authenticator: TestAuthenticator; counter: number }
>();
const authCounters = new WeakMap<TestAuthenticator, number>();

export function hubStub(name: string): HubStub {
  return env.HUB.get(env.HUB.idFromName(name));
}

/**
 * Ensures a device + real test passkey exist on `stub` and returns an
 * `AccessProofInput` signed over `change` through `stub.beginAccessChange`.
 */
export async function realAccessProof(
  stub: HubStub,
  change: Record<string, unknown>,
  options: { deviceId?: string; host?: string; label?: string } = {},
): Promise<{
  deviceId: string;
  proof: { type: "passkey"; response: unknown } | undefined;
  site: { rpID: string; origin: string };
}> {
  const host = options.host ?? TEST_PASSKEY_HOST;
  const origin = `https://${host}`;
  const site = { rpID: host, origin };
  const deviceId = options.deviceId ?? "dev_test_owner";
  if (!(await stub.getDevice(deviceId))) {
    await stub.createDevice({
      id: deviceId,
      label: options.label ?? "Test Mac",
      tokenHash: `hash_${deviceId}_${Math.random().toString(36).slice(2)}`,
    });
  }
  let passkeyCount = await stub.countPasskeys();
  let cached = stubOwners.get(stub);
  if (!cached || cached.deviceId !== deviceId || passkeyCount === 0) {
    const existing = await stub.listPasskeys();
    if (existing.length > 0 && cached && cached.deviceId === deviceId) {
      // Reuse cached authenticator.
    } else {
      const authenticator = await TestAuthenticator.create({ rpID: host });
      await runInDurableObject(stub, (_hub, state) => {
        state.storage.sql.exec(
          `INSERT INTO passkeys (id, credential_id, public_key, device_id, name, created_at)
           VALUES (?, ?, ?, ?, 'Test passkey', ?)`,
          `pk_${authenticator.id}`,
          authenticator.id,
          base64Url(authenticator.publicKeyCose),
          deviceId,
          Date.now(),
        );
      });
      cached = { deviceId, authenticator, counter: 0 };
      stubOwners.set(stub, cached);
    }
  }
  const begun = await stub.beginAccessChange({ deviceId, change, site });
  if (!begun.ok) {
    throw new Error(`beginAccessChange failed: ${begun.code} ${begun.error}`);
  }
  if (begun.result.mode === "free") {
    return { deviceId, proof: undefined, site };
  }
  if (begun.result.mode !== "passkey") {
    throw new Error(`unexpected mode: ${begun.result.mode}`);
  }
  const counter = (authCounters.get(cached.authenticator) ?? 0) + 1;
  authCounters.set(cached.authenticator, counter);
  const response = await cached.authenticator.authenticationResponse({
    challenge: begun.result.options.challenge,
    origin,
    counter,
  });
  return { deviceId, proof: { type: "passkey", response }, site };
}

export async function addActiveMachine(
  stub: HubStub,
  input: {
    id: string;
    name: string;
    codeHash?: string;
    platform?: Platform;
    bots?: readonly string[] | null;
    pubkey?: string;
    createdAt?: number;
  },
): Promise<MachineRecord> {
  const codeHash = input.codeHash ?? `code_${input.id}`;
  const now = input.createdAt ?? 1000;
  const auth = await realAccessProof(stub, { kind: "pairing-code" });
  const created = await stub.createPairingCode(
    {
      codeHash,
      expiresAt: now + 10 * 60 * 1000,
      createdAt: now,
    },
    auth,
  );
  if (!created.ok) {
    throw new Error(`createPairingCode failed: ${created.code} ${created.error}`);
  }
  await stub.pairMachine({
    pairingCodeHash: codeHash,
    id: input.id,
    name: input.name,
    pubkey: input.pubkey ?? `pubkey_${input.id}`,
    platform: input.platform ?? "macos",
    bots: input.bots,
    now,
  });
  return stub.approveMachine(input.id);
}

/**
 * Asserts that a HubDO method rejects with an expected error message.
 * Calls the DO instance through runInDurableObject so a rejected promise is
 * not double-reported as an uncaught RPC exception by the vitest workers
 * bridge.
 */
export async function expectHubError(
  stub: HubStub,
  invoke: (hub: HubDO) => unknown,
  pattern: RegExp | string,
): Promise<void> {
  await runInDurableObject(stub, async (instance) => {
    try {
      await invoke(instance);
    } catch (error) {
      expect(error).toBeInstanceOf(Error);
      expect((error as Error).message).toMatch(pattern);
      return;
    }
    throw new Error(`Expected rejection matching ${String(pattern)}`);
  });
}
