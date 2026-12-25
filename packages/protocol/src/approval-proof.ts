/**
 * What an approval proof covers, shared by the page that signs it and the Hub
 * that checks it. See docs/decisions/passkey-approvals.md.
 *
 * Changing any byte produced here breaks verification, so a change needs a new
 * version in the domain string.
 */
import type { ApiApprovalDecision } from "./connectors";

/** Minutes one passkey check lasts on a device. 0 asks every time. */
export const APPROVAL_WINDOW_MINUTES = [0, 5, 15] as const;
export type ApprovalWindowMinutes = (typeof APPROVAL_WINDOW_MINUTES)[number];
export const DEFAULT_APPROVAL_WINDOW_MINUTES: ApprovalWindowMinutes = 5;
/** The Hub never honours a longer window, whatever a client asks for. */
export const MAX_APPROVAL_WINDOW_MS = 15 * 60 * 1000;

export const APPROVAL_SIGNATURE_DOMAIN = "tinybots/approval-decision/v1";

export function isApprovalWindowMinutes(value: unknown): value is ApprovalWindowMinutes {
  return (APPROVAL_WINDOW_MINUTES as readonly unknown[]).includes(value);
}

/** JSON with sorted keys, so equal data always gives equal text. */
export function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== "object") {
    return JSON.stringify(value) ?? "null";
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => canonicalJson(item)).join(",")}]`;
  }
  const record = value as Record<string, unknown>;
  const keys = Object.keys(record)
    .filter((key) => record[key] !== undefined)
    .sort();
  return `{${keys
    .map((key) => `${JSON.stringify(key)}:${canonicalJson(record[key])}`)
    .join(",")}}`;
}

/** SHA-256 (hex) of the canonical arguments the owner is looking at. */
export async function approvalArgumentsDigest(
  args: Record<string, unknown>,
): Promise<string> {
  const bytes = new TextEncoder().encode(canonicalJson(args));
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
  return Array.from(digest, (byte) => byte.toString(16).padStart(2, "0")).join("");
}

export interface ApprovalSignatureInput {
  approvalId: string;
  decision: Exclude<ApiApprovalDecision, "deny">;
  argumentsDigest: string;
  delegationId: string;
  deviceId: string;
}

/**
 * The exact bytes a delegated key signs. A JSON array of strings cannot be
 * read two ways, unlike joined text.
 */
export function approvalSignaturePayload(
  input: ApprovalSignatureInput,
): Uint8Array<ArrayBuffer> {
  return new TextEncoder().encode(
    JSON.stringify([
      APPROVAL_SIGNATURE_DOMAIN,
      input.approvalId,
      input.decision,
      input.argumentsDigest,
      input.delegationId,
      input.deviceId,
    ]),
  );
}

/** Proof sent with an allow decision. Deny needs none. */
export type ApiApprovalProof =
  | {
      type: "passkey";
      /** WebAuthn assertion over the challenge issued for this decision. */
      response: unknown;
    }
  | {
      type: "delegation";
      delegationId: string;
      /** base64url ECDSA P-256 / SHA-256 signature (raw r||s). */
      signature: string;
    };

/**
 * What the device still has to do before the app opens.
 * - `add`: this tinybots has no passkey yet.
 * - `recover`: signed in with a fresh setup link; may add one passkey.
 * - `check`: passkeys exist; prove one works here.
 */
export type ApiPasskeyStep = "add" | "recover" | "check";

export interface ApiApprovalDevice {
  id: string;
  /** How long one passkey check lasts on this device. */
  approvalWindowMinutes: ApprovalWindowMinutes;
  /** Windows still open for this device. A page holding another one drops it. */
  windowIds?: string[];
}

export interface ApiApprovalDelegation {
  id: string;
  /** Time left by the server clock when it answered. */
  expiresInMs: number;
}
