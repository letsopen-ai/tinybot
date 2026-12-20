import { env, runInDurableObject } from "cloudflare:test";
import { expect } from "vitest";
import type { Platform } from "@tinybots/protocol";
import type { HubDO } from "../src/hub-do";
import type { MachineRecord } from "../src/hub/store";

export type HubStub = ReturnType<typeof env.HUB.get>;

export function hubStub(name: string): HubStub {
  return env.HUB.get(env.HUB.idFromName(name));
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
  await stub.createPairingCode({
    codeHash,
    expiresAt: now + 10 * 60 * 1000,
    createdAt: now,
  });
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
