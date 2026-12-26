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
/** Trusted device: ask once per running page, until reload, restart or sign-out. */
export const APPROVAL_WINDOW_SESSION = "session" as const;
export const APPROVAL_WINDOW_CHOICES = [0, 5, 15, APPROVAL_WINDOW_SESSION] as const;
export type ApprovalWindowChoice = (typeof APPROVAL_WINDOW_CHOICES)[number];
export const DEFAULT_APPROVAL_WINDOW_MINUTES: ApprovalWindowMinutes = 5;
/** The Hub never honours a longer timed window, whatever a client asks for. */
export const MAX_APPROVAL_WINDOW_MS = 15 * 60 * 1000;

export const APPROVAL_SIGNATURE_DOMAIN = "tinybots/approval-decision/v1";
export const ACCESS_CHANGE_SIGNATURE_DOMAIN = "tinybots/access-change/v1";

export function isApprovalWindowMinutes(value: unknown): value is ApprovalWindowMinutes {
  return (APPROVAL_WINDOW_MINUTES as readonly unknown[]).includes(value);
}

export function isApprovalWindowChoice(value: unknown): value is ApprovalWindowChoice {
  return (APPROVAL_WINDOW_CHOICES as readonly unknown[]).includes(value);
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

export interface AccessChangeSignatureInput {
  changeDigest: string;
  challenge: string;
  delegationId: string;
  deviceId: string;
}

/**
 * The exact bytes a delegated key signs for a setting change that widens access.
 * Uses its own domain and a single-use Hub challenge so neither an approval
 * signature nor a replayed access-change signature can be accepted.
 */
export function accessChangeSignaturePayload(
  input: AccessChangeSignatureInput,
): Uint8Array<ArrayBuffer> {
  return new TextEncoder().encode(
    JSON.stringify([
      ACCESS_CHANGE_SIGNATURE_DOMAIN,
      input.changeDigest,
      input.challenge,
      input.delegationId,
      input.deviceId,
    ]),
  );
}

/** Proof sent with a setting change that widens access. */
export type ApiAccessChangeProof =
  | {
      type: "passkey";
      /** WebAuthn assertion over the challenge issued for this exact change. */
      response: unknown;
    }
  | {
      type: "delegation";
      delegationId: string;
      /** Single-use challenge returned by the Hub for this exact change. */
      challenge: string;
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
  /** Numeric window length for older clients. 0 when set to "session". */
  approvalWindowMinutes: ApprovalWindowMinutes;
  /** Full setting: 0, 5, 15 or "session" (trusted until restart or sign-out). */
  approvalWindow?: ApprovalWindowChoice;
  /** Windows still open for this device. A page holding another one drops it. */
  windowIds?: string[];
}

export interface ApiApprovalDelegation {
  id: string;
  /** Time left by the server clock when it answered, or null for "session". */
  expiresInMs: number | null;
}

/**
 * Something that happened to the owner's passkeys, shown on every device.
 * - `setup-signin`: a sign-in with the one-time setup link.
 * - `invite-signin`: a sign-in with an invite from another device.
 * - `upgrade`: passkeys from before they could approve can approve now.
 */
export type ApiPasskeyNoticeKind =
  | "added"
  | "removed"
  | "restored"
  | "setup-signin"
  | "invite-signin"
  | "upgrade"
  | "require-passkey-off"
  | "require-passkey-on";

/**
 * Whether this change can still be undone, and if not, why.
 * - `no-other-passkey`: only the passkey in question is left to ask.
 * - `recovery-hold`: every other passkey came from a setup link too recently.
 * - `expired`: the removed passkey is past its restore time.
 * - `done`: it was undone already, or there is nothing left to undo.
 * - `none`: this kind has no undo; Settings has what the owner may want to do.
 */
export type ApiPasskeyUndo =
  | "ready"
  | "no-other-passkey"
  | "recovery-hold"
  | "expired"
  | "done"
  | "none";

export interface ApiPasskeyNotice {
  id: string;
  kind: ApiPasskeyNoticeKind;
  /**
   * Set when one line stands for several: passkeys one device added and
   * removed again, or devices that signed in with an invite.
   */
  count?: number;
  at: number;
  /** The device that did it. `current` is the one asking. */
  device: { id: string; label: string; current: boolean };
  /** Null for a sign-in. */
  passkeyName: string | null;
  /** A one-time setup link was used. */
  recovery: boolean;
  undo: ApiPasskeyUndo;
  /**
   * Everything Undo takes away, when it is `ready`. The owner sees all of it
   * first, and the request sends the ids back.
   */
  undoes?: {
    passkeys: Array<{ id: string; name: string }>;
    devices: Array<{ id: string; label: string; current: boolean }>;
  };
}
