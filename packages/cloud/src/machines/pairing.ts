import type { Platform } from "@tinybots/protocol";
import type { MachineRecord } from "../hub/store";

export const MACHINE_NAME_MAX_LENGTH = 16;
export const MAX_HOSTNAME_LENGTH = 255;

export interface PairingRedeemInput {
  codeHash: string;
  pubkey: string;
  platform: Platform;
  hostname: string;
}

export type PairingRedeemResult =
  | { ok: true; machine: MachineRecord }
  | { ok: false; code: PairingRedeemErrorCode; error: string };

export type PairingRedeemErrorCode =
  | "invalid_request"
  | "pairing_code_not_found"
  | "pairing_code_used"
  | "pairing_code_expired"
  | "pairing_rate_limited"
  | "machine_name_taken";

export function baseMachineName(hostname: string): string {
  const raw = hostname.trim().toLowerCase();
  const firstLabel = raw.split(".")[0] ?? "";
  let name = firstLabel
    .replace(/[^a-z0-9-]+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-+|-+$/g, "");
  if (!name) {
    name = "machine";
  }
  if (!/^[a-z]/.test(name)) {
    name = `m-${name}`;
  }
  name = name.slice(0, MACHINE_NAME_MAX_LENGTH).replace(/-+$/g, "");
  return /^[a-z][a-z0-9-]{0,15}$/.test(name) ? name : "machine";
}

export function machineNameWithSuffix(base: string, suffixNumber: number): string {
  const suffix = `-${suffixNumber}`;
  const trimmed = base
    .slice(0, Math.max(1, MACHINE_NAME_MAX_LENGTH - suffix.length))
    .replace(/-+$/g, "");
  return `${trimmed || "m"}${suffix}`;
}
