import {
  accessChangeSignaturePayload,
  approvalArgumentsDigest,
  approvalSignaturePayload,
  type ApiAccessChangeProof,
  type ApiApproval,
  type ApiApprovalDecision,
  type ApiApprovalDevice,
  type ApiApprovalProof,
  type ApprovalWindowChoice,
} from "@tinybots/protocol";
import type { AuthenticationResponseJSON } from "@simplewebauthn/browser";
import { LiveApiError, type LiveTransport, type PasskeyPromptOptions } from "./live";

/**
 * The one way this app answers an approval. Every surface that shows one calls
 * the store's decideApproval, which calls answerApproval here.
 * See docs/decisions/passkey-approvals.md.
 */

interface ApprovalKey {
  /** Non-extractable. It cannot be read out, saved or sent anywhere. */
  privateKey: CryptoKey;
  delegationId: string;
  deviceId: string;
  windowChoice: ApprovalWindowChoice;
  /** Epoch ms expiry for timed windows, or null for "session" (no time limit). */
  endsAt: number | null;
  savedAt: number;
  timer: ReturnType<typeof setTimeout> | null;
}

function approvalWindowOf(device: ApiApprovalDevice): ApprovalWindowChoice {
  return device.approvalWindow ?? device.approvalWindowMinutes;
}

/**
 * The only place the approval key ever lives. Never put it in app state,
 * storage, a worker, a message or a log. A reload loses it on purpose: the
 * next approval simply asks for the passkey again.
 */
let held: ApprovalKey | null = null;
/** One passkey prompt serves every approval answered while it is open. */
let opening: Promise<void> | null = null;
/** Goes up on every drop, so a prompt that finishes late keeps nothing. */
let generation = 0;
const listeners = new Set<() => void>();

function notify(): void {
  for (const listener of listeners) listener();
}

export function subscribeApprovalWindow(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** When this page next needs a passkey to approve, or null when it does now or has no time limit. */
export function approvalWindowEndsAt(): number | null {
  return held?.endsAt ?? null;
}

/** True when this page holds an active approval key (timed or trusted session). */
export function approvalWindowOpen(): boolean {
  return held !== null && (held.endsAt === null || held.endsAt > Date.now());
}

/** Forgets the key. Call it on sign-out and whenever passkeys change. */
export function dropApprovalKey(): void {
  generation += 1;
  opening = null;
  if (!held) return;
  if (held.timer !== null) clearTimeout(held.timer);
  held = null;
  notify();
}

/**
 * Drops a key that no longer fits what the Hub says about this device: its id,
 * its setting, or a window the Hub has ended, for example because the passkey
 * behind it was removed. `askedAt` is when that answer was asked for; a window
 * opened after that is missing from it for a good reason.
 */
export function matchApprovalKey(device: ApiApprovalDevice | null, askedAt: number): void {
  if (!held) return;
  const ended =
    device?.windowIds !== undefined &&
    held.savedAt <= askedAt &&
    !device.windowIds.includes(held.delegationId);
  if (ended || !usableKey(device)) dropApprovalKey();
}

function usableKey(device: ApiApprovalDevice | null): ApprovalKey | null {
  return held &&
    device &&
    held.deviceId === device.id &&
    held.windowChoice === approvalWindowOf(device) &&
    (held.endsAt === null || held.endsAt > Date.now())
    ? held
    : null;
}

function base64Url(buffer: ArrayBuffer): string {
  return btoa(String.fromCharCode(...new Uint8Array(buffer)))
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");
}

export type PasskeyPrompt = (options: PasskeyPromptOptions) => Promise<AuthenticationResponseJSON>;

export interface AnswerApprovalInput {
  transport: LiveTransport;
  /** The approval exactly as the card shows it; the proof covers this. */
  approval: ApiApproval;
  decision: ApiApprovalDecision;
  /** This device and its setting. Null asks for the passkey every time. */
  device(): ApiApprovalDevice | null;
  /** Account-wide "Require passkey" setting. Defaults to true when omitted. */
  requirePasskey?(): boolean;
  /** Reads the setting again after the Hub says it changed. */
  reloadDevice(): Promise<unknown>;
  prompt: PasskeyPrompt;
}

async function openWindow(input: AnswerApprovalInput, device: ApiApprovalDevice): Promise<void> {
  const started = generation;
  const pair = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, false, [
    "sign",
    "verify",
  ]);
  const publicKey = base64Url(await crypto.subtle.exportKey("raw", pair.publicKey));
  const windowChoice = approvalWindowOf(device);
  const { options } = await input.transport.beginApprovalWindow(publicKey, windowChoice);
  const response = await input.prompt(options);
  // Counting from before the request keeps this clock ahead of the Hub's.
  const sentAt = Date.now();
  const { delegation } = await input.transport.finishApprovalWindow(response);
  if (started !== generation) {
    throw new LiveApiError(403, "approval_delegation_invalid", "The passkey window was closed.");
  }
  const endsAt = delegation.expiresInMs === null ? null : sentAt + delegation.expiresInMs;
  held = {
    privateKey: pair.privateKey,
    delegationId: delegation.id,
    deviceId: device.id,
    windowChoice,
    endsAt,
    savedAt: Date.now(),
    timer: endsAt === null ? null : setTimeout(dropApprovalKey, Math.max(0, endsAt - Date.now())),
  };
  notify();
}

async function windowProof(
  input: AnswerApprovalInput,
  device: ApiApprovalDevice,
  argumentsDigest: string,
): Promise<ApiApprovalProof> {
  if (!usableKey(device)) {
    if (held) dropApprovalKey();
    if (!opening) {
      const attempt: Promise<void> = openWindow(input, device).finally(() => {
        if (opening === attempt) opening = null;
      });
      opening = attempt;
    }
    await opening;
  }
  const key = usableKey(device);
  if (!key) {
    throw new LiveApiError(403, "approval_delegation_invalid", "The passkey window ended.");
  }
  const signature = await crypto.subtle.sign(
    { name: "ECDSA", hash: "SHA-256" },
    key.privateKey,
    approvalSignaturePayload({
      approvalId: input.approval.id,
      decision: input.decision as Exclude<ApiApprovalDecision, "deny">,
      argumentsDigest,
      delegationId: key.delegationId,
      deviceId: key.deviceId,
    }),
  );
  return {
    type: "delegation",
    delegationId: key.delegationId,
    signature: base64Url(signature),
  };
}

async function proofFor(input: AnswerApprovalInput): Promise<ApiApprovalProof | undefined> {
  const { transport, approval, decision } = input;
  if (decision === "deny") return undefined;
  if (input.requirePasskey && !input.requirePasskey()) return undefined;
  const argumentsDigest = await approvalArgumentsDigest(approval.arguments ?? {});
  const device = input.device();
  if (device && approvalWindowOf(device) !== 0) {
    return windowProof(input, device, argumentsDigest);
  }
  const { options } = await transport.beginApproval(
    approval.botId,
    approval.id,
    decision,
    argumentsDigest,
  );
  return { type: "passkey", response: await input.prompt(options) };
}

/** Answers one approval. Allowing always carries a proof or digest; denying never does. */
export async function answerApproval(input: AnswerApprovalInput): Promise<ApiApproval> {
  const { transport, approval, decision } = input;
  const argumentsDigest =
    decision === "deny" ? undefined : await approvalArgumentsDigest(approval.arguments ?? {});
  const send = (proof?: ApiApprovalProof) =>
    transport.decideApproval(approval.botId, approval.id, decision, proof, argumentsDigest);
  try {
    return (await send(await proofFor(input))).approval;
  } catch (error) {
    if (!(error instanceof LiveApiError)) throw error;
    // Another tab or device answered first. Repeating the same answer without
    // a proof changes nothing and gives back what was recorded.
    if (error.code === "approval_already_resolved") return (await send()).approval;
    // The window ended early: the passkey was removed, or the setting changed
    // in another tab. Ask once more with what holds now.
    if (
      error.code === "approval_delegation_invalid" ||
      error.code === "approval_window_invalid" ||
      error.code === "approval_proof_required"
    ) {
      dropApprovalKey();
      await input.reloadDevice();
      return (await send(await proofFor(input))).approval;
    }
    throw error;
  }
}

export interface RunAccessChangeInput<T> {
  transport: LiveTransport;
  change: Record<string, unknown>;
  device(): ApiApprovalDevice | null;
  /** Account-wide "Require passkey" setting. Defaults to true when omitted. */
  requirePasskey?(): boolean;
  reloadDevice(): Promise<unknown>;
  prompt: PasskeyPrompt;
  send(proof?: ApiAccessChangeProof): Promise<T>;
}

async function ensureWindowKey(
  input: Pick<AnswerApprovalInput, "transport" | "prompt">,
  device: ApiApprovalDevice,
): Promise<ApprovalKey> {
  if (!usableKey(device)) {
    if (held) dropApprovalKey();
    if (!opening) {
      const attempt: Promise<void> = openWindow(
        {
          ...input,
          approval: {} as ApiApproval,
          decision: "allow_once",
          device: () => device,
          reloadDevice: async () => undefined,
        },
        device,
      ).finally(() => {
        if (opening === attempt) opening = null;
      });
      opening = attempt;
    }
    await opening;
  }
  const key = usableKey(device);
  if (!key) {
    throw new LiveApiError(403, "approval_delegation_invalid", "The passkey window ended.");
  }
  return key;
}

async function accessChangeProofFor<T>(
  input: RunAccessChangeInput<T>,
): Promise<ApiAccessChangeProof | undefined> {
  const { transport, change } = input;
  if (input.requirePasskey && !input.requirePasskey()) return undefined;
  const device = input.device();
  if (device && approvalWindowOf(device) !== 0) {
    // If no key is open yet, check whether the Hub even wants a proof before
    // opening a window (avoids prompting when the page is stale and Hub is OFF).
    let key = usableKey(device);
    if (!key) {
      const check = await transport.beginAccessChange(change);
      if (check.mode === "free") return undefined;
      key = await ensureWindowKey(input, device);
    }
    const begun = await transport.beginAccessChange(change, key.delegationId);
    if (begun.mode === "free") return undefined;
    if (begun.mode === "passkey") {
      return { type: "passkey", response: await input.prompt(begun.options) };
    }
    const signature = await crypto.subtle.sign(
      { name: "ECDSA", hash: "SHA-256" },
      key.privateKey,
      accessChangeSignaturePayload({
        changeDigest: begun.changeDigest,
        challenge: begun.challenge,
        delegationId: key.delegationId,
        deviceId: key.deviceId,
      }),
    );
    return {
      type: "delegation",
      delegationId: key.delegationId,
      challenge: begun.challenge,
      signature: base64Url(signature),
    };
  }
  const begun = await transport.beginAccessChange(change);
  if (begun.mode === "free") return undefined;
  if (begun.mode === "delegation") {
    throw new LiveApiError(403, "approval_delegation_invalid", "The passkey window ended.");
  }
  return { type: "passkey", response: await input.prompt(begun.options) };
}

/**
 * Runs one access-widening change with a passkey answer ("every time") or a
 * single-use delegation signature (`tinybots/access-change/v1`). Free / no-op
 * changes run without prompting.
 */
export async function runAccessChange<T>(input: RunAccessChangeInput<T>): Promise<T> {
  try {
    return await input.send(await accessChangeProofFor(input));
  } catch (error) {
    if (!(error instanceof LiveApiError)) throw error;
    if (
      error.code === "approval_delegation_invalid" ||
      error.code === "approval_window_invalid" ||
      error.code === "approval_proof_required" ||
      error.code === "passkey_proof_required"
    ) {
      dropApprovalKey();
      await input.reloadDevice();
      return input.send(await accessChangeProofFor(input));
    }
    throw error;
  }
}
