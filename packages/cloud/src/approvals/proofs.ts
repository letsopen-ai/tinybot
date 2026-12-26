import { generateAuthenticationOptions } from "@simplewebauthn/server";
import {
  APPROVAL_WINDOW_SESSION,
  accessChangeSignaturePayload,
  approvalArgumentsDigest,
  approvalSignaturePayload,
  canonicalJson,
  isApprovalWindowChoice,
  isApprovalWindowMinutes,
  type ApiApprovalDecision,
  type ApiPasskeyUndo,
  type ApprovalWindowChoice,
} from "@tinybots/protocol";
import { verifyOwnerAssertion, type VerifiedAssertion } from "../auth/assertion";
import { base64UrlDecode } from "../auth/crypto";
import {
  WEBAUTHN_TIMEOUT_MS,
  challengeFromCredentialResponse,
  credentialIdFromResponse,
  type WebAuthnConfig,
} from "../auth/webauthn";
import { parseApprovalArguments } from "../connectors/approval";
import {
  HubError,
  type ApprovalDelegationRecord,
  type ApprovalRecord,
  type HubErrorCode,
  type HubStore,
  type NewPasskey,
  type PasskeyChallengePurpose,
  type PasskeyChange,
  type PasskeyChangeResult,
  type PasskeyRecord,
  type PasskeyRemovalChoice,
  type VerifiedAccessProof,
  type VerifiedApprovalProof,
} from "../hub/store";

/** A little longer than the browser prompt, which gives up after a minute. */
export const PASSKEY_CHALLENGE_TTL_MS = 2 * 60 * 1000;

type AllowDecision = Exclude<ApiApprovalDecision, "deny">;

/** The parts of PublicKeyCredentialRequestOptionsJSON used here, plain for RPC. */
export interface RequestOptions {
  challenge: string;
  rpId: string;
  timeout: number;
  userVerification: "required";
  allowCredentials: Array<{ id: string; type: "public-key"; transports: string[] }>;
}

/** Digest of the arguments as they are stored, exactly as a card shows them. */
export function storedArgumentsDigest(argumentsJson: string | null): Promise<string> {
  return approvalArgumentsDigest(parseApprovalArguments(argumentsJson));
}

/** An uncompressed P-256 point that WebCrypto accepts, or null. */
async function importApprovalKey(publicKey: unknown): Promise<CryptoKey | null> {
  if (typeof publicKey !== "string" || publicKey.length !== 87) return null;
  const raw = base64UrlDecode(publicKey);
  if (!raw || raw.byteLength !== 65 || raw[0] !== 4) return null;
  try {
    return await crypto.subtle.importKey(
      "raw",
      raw as Uint8Array<ArrayBuffer>,
      { name: "ECDSA", namedCurve: "P-256" },
      false,
      ["verify"],
    );
  } catch {
    return null;
  }
}

const UNDO_REFUSALS: Record<ApiPasskeyUndo, HubErrorCode | null> = {
  ready: null,
  done: "passkey_undo_done",
  none: "passkey_undo_done",
  expired: "passkey_undo_expired",
  "no-other-passkey": "no_other_passkey",
  "recovery-hold": "passkey_recovery_hold",
};

/** The change as the owner asked for it. A new passkey is only in the challenge. */
export type RequestedChange = Exclude<PasskeyChange, { kind: "add" }> | { kind: "add" };

const MAX_UNDO_IDS = 10_000;

/** Checks a change sent by a page. Null means it is not one the Hub knows. */
export function parsePasskeyChange(value: unknown): RequestedChange | null {
  const raw = (value && typeof value === "object" ? value : {}) as Record<string, unknown>;
  const validId = (id: unknown) => typeof id === "string" && id.length > 0 && id.length <= 128;
  const validIds = (ids: unknown, max = 100): ids is string[] =>
    Array.isArray(ids) &&
    ids.length <= max &&
    ids.every(validId) &&
    new Set(ids).size === ids.length;
  switch (raw.kind) {
    case "add":
    case "check":
      return { kind: raw.kind };
    case "approval-window":
      if ("window" in raw) {
        if (raw.window === APPROVAL_WINDOW_SESSION) {
          return { kind: "approval-window", window: APPROVAL_WINDOW_SESSION };
        }
        return isApprovalWindowMinutes(raw.window)
          ? { kind: "approval-window", minutes: raw.window }
          : null;
      }
      return isApprovalWindowMinutes(raw.minutes)
        ? { kind: "approval-window", minutes: raw.minutes }
        : null;
    case "remove": {
      const ids = raw.passkeyIds;
      const target = raw.targetDeviceId ?? null;
      if (!validIds(ids) || (target !== null && !validId(target))) return null;
      // Removing a device that has no passkeys says so with an empty list.
      if (ids.length === 0 && target === null) return null;
      return {
        kind: "remove",
        passkeyIds: [...ids].sort(),
        targetDeviceId: target as string | null,
      };
    }
    case "undo":
      // A thief can add many, and that must not make an undo too big to send.
      return validId(raw.noticeId) &&
        validIds(raw.passkeyIds, MAX_UNDO_IDS) &&
        validIds(raw.deviceIds, MAX_UNDO_IDS)
        ? {
            kind: "undo",
            noticeId: raw.noticeId as string,
            passkeyIds: [...raw.passkeyIds].sort(),
            deviceIds: [...raw.deviceIds].sort(),
          }
        : null;
    case "sign-out":
      return validIds(raw.deviceIds) && raw.deviceIds.length > 0
        ? { kind: "sign-out", deviceIds: [...raw.deviceIds].sort() }
        : null;
    default:
      return null;
  }
}

/**
 * The passkey side of approvals and passkey changes, inside the Hub.
 *
 * Every method follows the same three steps: consume the single-use challenge,
 * verify the cryptography (async), then commit in one store transaction that
 * checks every row again. See docs/decisions/passkey-approvals.md.
 */
export class PasskeyProofService {
  constructor(
    private readonly store: HubStore,
    private readonly now: () => number,
  ) {}

  async #challenge(
    purpose: PasskeyChallengePurpose,
    deviceId: string,
    subject: object,
    site: WebAuthnConfig,
    /** A passkey that may not answer this, so the prompt leaves it out. */
    exceptPasskeyId: string | null = null,
  ): Promise<RequestOptions> {
    const { challenge } = await generateAuthenticationOptions({ rpID: site.rpID });
    this.store.createPasskeyChallenge({
      challenge,
      purpose,
      deviceId,
      subject,
      ttlMs: PASSKEY_CHALLENGE_TTL_MS,
    });
    return {
      challenge,
      rpId: site.rpID,
      timeout: WEBAUTHN_TIMEOUT_MS,
      userVerification: "required",
      allowCredentials: this.store
        .listPasskeys()
        .filter(({ id }) => id !== exceptPasskeyId)
        .map((passkey) => ({
          id: passkey.credentialId,
          type: "public-key",
          transports: passkey.transports,
        })),
    };
  }

  /** Consumes the challenge first, so a failed answer cannot be sent again. */
  async #answer(
    purpose: PasskeyChallengePurpose,
    deviceId: string,
    response: unknown,
    site: WebAuthnConfig,
  ): Promise<{ subject: Record<string, unknown>; assertion: VerifiedAssertion } | null> {
    const challenge = challengeFromCredentialResponse(response);
    const credentialId = credentialIdFromResponse(response);
    if (!challenge || !credentialId) return null;
    const subject = this.store.consumePasskeyChallenge({ challenge, purpose, deviceId });
    if (!subject) return null;
    const passkey = this.store.getPasskeyByCredentialId(credentialId);
    if (!passkey) return null;
    const assertion = await verifyOwnerAssertion({ response, challenge, passkey, site });
    return assertion ? { subject, assertion } : null;
  }

  // ---- Approvals ----------------------------------------------------------

  #approval(id: string, botId: string): ApprovalRecord {
    const approval = this.store.getApproval(id);
    if (!approval || approval.botId !== botId) {
      throw new HubError("approval_not_found", `approval ${id} does not exist`);
    }
    if (approval.status !== "pending") {
      throw new HubError("approval_already_resolved", `approval ${id} is already resolved`);
    }
    return approval;
  }

  /** "Every time": a challenge for this one approval, decision and arguments. */
  async beginApproval(input: {
    approvalId: string;
    botId: string;
    deviceId: string;
    decision: AllowDecision;
    argumentsDigest: unknown;
    site: WebAuthnConfig;
  }): Promise<RequestOptions> {
    const approval = this.#approval(input.approvalId, input.botId);
    if (approval.kind === "step" && input.decision === "always_allow") {
      throw new HubError(
        "approval_invalid_decision",
        "step approvals only support allow_once or deny",
      );
    }
    const digest = await storedArgumentsDigest(approval.argumentsJson);
    // The page sends the digest of what it shows, so a stale card cannot
    // approve something the owner has not seen.
    if (input.argumentsDigest !== digest) {
      throw new HubError("approval_changed", "the action changed after you looked at it");
    }
    return this.#challenge(
      "approval",
      input.deviceId,
      { approvalId: approval.id, decision: input.decision, argumentsDigest: digest },
      input.site,
    );
  }

  /** The owner's answer. An allow without a valid proof throws. */
  async decide(input: {
    approvalId: string;
    botId: string;
    deviceId: string;
    decision: ApiApprovalDecision;
    argumentsDigest?: unknown;
    proof?: unknown;
    site: WebAuthnConfig | null;
  }): Promise<ApprovalRecord> {
    const approval = this.#approval(input.approvalId, input.botId);
    const { decision, deviceId } = input;
    if (approval.kind === "step" && decision === "always_allow") {
      throw new HubError(
        "approval_invalid_decision",
        "step approvals only support allow_once or deny",
      );
    }
    const expired = approval.expiresAt !== null && approval.expiresAt <= this.now();
    // An expired approval is recorded as expired whatever the proof says.
    if (decision === "deny" || expired) {
      return this.store.decideApproval(approval.id, { decision, deviceId });
    }
    if (!this.store.isPasskeyRequired()) {
      const digest = await storedArgumentsDigest(approval.argumentsJson);
      if (typeof input.argumentsDigest !== "string" || input.argumentsDigest !== digest) {
        throw new HubError("approval_changed", "the action changed after you looked at it");
      }
      return this.store.decideApproval(approval.id, {
        decision,
        deviceId,
        proof: { type: "not_required", argumentsJson: approval.argumentsJson },
      });
    }
    const proof = await this.#verifyProof(approval, decision, deviceId, input.proof, input.site);
    return this.store.decideApproval(approval.id, { decision, deviceId, proof });
  }

  async #verifyProof(
    approval: ApprovalRecord,
    decision: AllowDecision,
    deviceId: string,
    raw: unknown,
    site: WebAuthnConfig | null,
  ): Promise<VerifiedApprovalProof> {
    const proof = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
    const { argumentsJson } = approval;
    const argumentsDigest = await storedArgumentsDigest(argumentsJson);

    if (proof.type === "passkey" && site) {
      const answer = await this.#answer("approval", deviceId, proof.response, site);
      if (
        !answer ||
        answer.subject.approvalId !== approval.id ||
        answer.subject.decision !== decision
      ) {
        throw new HubError("approval_proof_invalid", "that passkey answer does not fit this action");
      }
      if (answer.subject.argumentsDigest !== argumentsDigest) {
        throw new HubError("approval_changed", "the action changed after you looked at it");
      }
      return { type: "passkey", assertion: answer.assertion, argumentsJson };
    }

    if (proof.type === "delegation") {
      const delegation =
        typeof proof.delegationId === "string"
          ? this.store.usableDelegation(proof.delegationId, deviceId)
          : null;
      const key = delegation ? await importApprovalKey(delegation.publicKey) : null;
      if (!delegation || !key) {
        throw new HubError("approval_delegation_invalid", "the passkey window ended");
      }
      const signature =
        typeof proof.signature === "string" ? base64UrlDecode(proof.signature) : null;
      const valid =
        signature !== null &&
        signature.byteLength === 64 &&
        (await crypto.subtle.verify(
          { name: "ECDSA", hash: "SHA-256" },
          key,
          signature as Uint8Array<ArrayBuffer>,
          approvalSignaturePayload({
            approvalId: approval.id,
            decision,
            argumentsDigest,
            delegationId: delegation.id,
            deviceId,
          }),
        ));
      if (!valid) {
        throw new HubError("approval_proof_invalid", "that signature does not fit this action");
      }
      return { type: "delegation", delegation, argumentsJson };
    }

    throw new HubError("approval_proof_required", "allowing an action needs your passkey");
  }

  // ---- The approval window ------------------------------------------------

  async beginDelegation(input: {
    deviceId: string;
    publicKey: unknown;
    window?: unknown;
    windowMinutes?: unknown;
    site: WebAuthnConfig;
  }): Promise<RequestOptions> {
    const requested = input.window !== undefined ? input.window : input.windowMinutes;
    if (!(await importApprovalKey(input.publicKey))) {
      throw new HubError("approval_proof_invalid", "that approval key cannot be used");
    }
    // Reading the device's own setting here means a longer window than the
    // owner chose, or any window at all for "every time", never gets a challenge.
    const device = this.store.getDevice(input.deviceId);
    if (
      !isApprovalWindowChoice(requested) ||
      requested === 0 ||
      device?.approvalWindow !== requested
    ) {
      throw new HubError("approval_window_invalid", "the passkey setting for this device changed");
    }
    return this.#challenge(
      "approval-delegation",
      input.deviceId,
      { publicKey: input.publicKey, window: requested },
      input.site,
    );
  }

  async finishDelegation(input: {
    deviceId: string;
    response: unknown;
    site: WebAuthnConfig;
  }): Promise<{ delegation: ApprovalDelegationRecord; expiresInMs: number | null }> {
    const answer = await this.#answer(
      "approval-delegation",
      input.deviceId,
      input.response,
      input.site,
    );
    if (!answer) {
      throw new HubError("approval_proof_invalid", "that passkey answer was not accepted");
    }
    // The key and the window come from the challenge row, never the answer.
    const window = (
      answer.subject.window !== undefined ? answer.subject.window : answer.subject.windowMinutes
    ) as ApprovalWindowChoice;
    const delegation = this.store.createDelegation({
      deviceId: input.deviceId,
      assertion: answer.assertion,
      publicKey: answer.subject.publicKey as string,
      window,
    });
    return {
      delegation,
      expiresInMs: delegation.expiresAt === null ? null : delegation.expiresAt - this.now(),
    };
  }

  // ---- Changing passkeys --------------------------------------------------

  /**
   * Saves a new passkey, or returns the challenge an existing passkey must
   * answer first. That challenge names this exact credential and key.
   */
  async addPasskey(input: {
    deviceId: string;
    passkey: NewPasskey;
    site: WebAuthnConfig;
  }): Promise<{ added: PasskeyRecord } | { confirm: RequestOptions }> {
    const added = this.store.addPasskeyWithoutCheck(input.deviceId, input.passkey);
    if (added) return { added };
    this.store.requireNewCredential(input.passkey.credentialId);
    const change: PasskeyChange = { kind: "add", passkey: input.passkey };
    return { confirm: await this.#challenge("passkey-change", input.deviceId, change, input.site) };
  }

  /** The passkey prompt for one change. New passkeys start in addPasskey. */
  async beginChange(input: {
    deviceId: string;
    change: Exclude<PasskeyChange, { kind: "add" }>;
    site: WebAuthnConfig;
  }): Promise<RequestOptions> {
    const { change } = input;
    if (this.store.countPasskeys() === 0) {
      throw new HubError("no_passkey", "add a passkey first");
    }
    if (change.kind === "remove") {
      // Say so before the prompt. The store enforces it in the transaction.
      const left = this.store.listPasskeys().filter(({ id }) => !change.passkeyIds.includes(id));
      if (left.length === 0) {
        throw new HubError("last_passkey", "add another passkey before removing the last one");
      }
    }
    if (change.kind === "remove" || change.kind === "sign-out") {
      const [passkeyIds, devices] =
        change.kind === "remove"
          ? [change.passkeyIds, [change.targetDeviceId]]
          : [[], change.deviceIds];
      const others = devices.some((id) => id !== null && id !== input.deviceId);
      if (!this.store.canTakeAway(passkeyIds, others)) {
        throw new HubError(
          "passkey_recovery_hold",
          "a passkey from a setup link cannot remove older ones or sign out others for a day",
        );
      }
    }
    if (change.kind === "undo") {
      const event = this.store.getPasskeyEvent(change.noticeId);
      if (!event) {
        throw new HubError("passkey_notice_not_found", "that notice does not exist");
      }
      const refusal = UNDO_REFUSALS[this.store.passkeyUndoState(event, input.deviceId)];
      if (refusal) throw new HubError(refusal, "this change cannot be undone now");
      this.store.requireFullUndo(event, change, input.deviceId);
      return this.#challenge(
        "passkey-change",
        input.deviceId,
        change,
        input.site,
        event.passkeyId,
      );
    }
    return this.#challenge("passkey-change", input.deviceId, change, input.site);
  }

  /** Applies one change, only with a fresh passkey check for exactly it. */
  async applyChange(input: {
    deviceId: string;
    change: RequestedChange;
    response: unknown;
    site: WebAuthnConfig | null;
    removal?: Pick<PasskeyRemovalChoice, "knownUsedBy">;
  }): Promise<PasskeyChangeResult> {
    if (!input.response || !input.site) {
      throw new HubError("passkey_proof_required", "this change needs one of your passkeys");
    }
    const answer = await this.#answer(
      "passkey-change",
      input.deviceId,
      input.response,
      input.site,
    );
    if (!answer) {
      throw new HubError("passkey_proof_invalid", "that passkey answer was not accepted");
    }
    const change = answer.subject as unknown as PasskeyChange;
    const asked =
      input.change.kind === "add"
        ? change.kind === "add"
        : canonicalJson(change) === canonicalJson(input.change);
    if (!asked) {
      throw new HubError("passkey_proof_invalid", "that passkey answer was for another change");
    }
    return this.store.applyPasskeyChange(
      { deviceId: input.deviceId, change, assertion: answer.assertion },
      { removal: input.removal },
    );
  }

  // ---- Account-wide "Require passkey" switch ------------------------------

  /** Issues a single-use challenge dedicated solely to turning Require passkey OFF. */
  async beginRequirePasskeyOff(input: {
    deviceId: string;
    site: WebAuthnConfig;
  }): Promise<RequestOptions> {
    if (this.store.countPasskeys() === 0) {
      throw new HubError("no_passkey", "add a passkey first");
    }
    return this.#challenge(
      "passkey-setting",
      input.deviceId,
      { setting: "require-passkey", newValue: false },
      input.site,
    );
  }

  /**
   * Turning ON is free from any signed-in device (refused if no passkey exists).
   * Turning OFF always requires a fresh `passkey-setting` WebAuthn assertion,
   * never a window/delegation key or a proof issued for another purpose.
   */
  async setRequirePasskey(input: {
    deviceId: string;
    enabled: boolean;
    response?: unknown;
    site: WebAuthnConfig | null;
  }): Promise<{ requirePasskey: boolean }> {
    if (input.enabled) {
      this.store.setRequirePasskey(true, input.deviceId);
      return { requirePasskey: true };
    }
    if (!input.response || !input.site) {
      throw new HubError("passkey_proof_required", "turning this off needs your passkey");
    }
    const answer = await this.#answer(
      "passkey-setting",
      input.deviceId,
      input.response,
      input.site,
    );
    if (
      !answer ||
      answer.subject.setting !== "require-passkey" ||
      answer.subject.newValue !== false
    ) {
      throw new HubError("passkey_proof_invalid", "that passkey answer does not fit this change");
    }
    this.store.setRequirePasskey(false, input.deviceId, answer.assertion);
    return { requirePasskey: false };
  }

  // ---- Access-widening setting changes ------------------------------------

  /**
   * Starts a proof for one exact access-widening change. With an active
   * delegation window it issues a single-use nonce to sign under the
   * `tinybots/access-change/v1` domain; otherwise it issues a WebAuthn prompt.
   * Only the digest (with secrets bound via HMAC) is ever stored.
   */
  async beginAccessChange(input: {
    deviceId: string;
    changeDigest: string;
    delegationId?: string;
    site: WebAuthnConfig;
  }): Promise<
    | { mode: "free" }
    | { mode: "passkey"; options: RequestOptions }
    | { mode: "delegation"; challenge: string; changeDigest: string }
  > {
    if (!this.store.isPasskeyRequired()) {
      return { mode: "free" };
    }
    if (this.store.countPasskeys() === 0) {
      throw new HubError("no_passkey", "add a passkey first");
    }
    if (input.delegationId) {
      const delegation = this.store.usableDelegation(input.delegationId, input.deviceId);
      if (!delegation) {
        throw new HubError("approval_delegation_invalid", "the passkey window ended");
      }
      const { challenge } = await generateAuthenticationOptions({ rpID: input.site.rpID });
      this.store.createPasskeyChallenge({
        challenge,
        purpose: "access-change-nonce",
        deviceId: input.deviceId,
        subject: { changeDigest: input.changeDigest },
        ttlMs: PASSKEY_CHALLENGE_TTL_MS,
      });
      return { mode: "delegation", challenge, changeDigest: input.changeDigest };
    }
    const options = await this.#challenge(
      "access-change",
      input.deviceId,
      { changeDigest: input.changeDigest },
      input.site,
    );
    return { mode: "passkey", options };
  }

  /**
   * Verifies a passkey assertion or single-use delegation signature for one
   * exact access-widening change. The challenge/nonce is consumed first so a
   * failed, replayed, expired, altered or parallel attempt can never succeed twice.
   */
  async verifyAccessChange(input: {
    deviceId: string;
    changeDigest: string;
    proof: unknown;
    site: WebAuthnConfig | null;
  }): Promise<VerifiedAccessProof> {
    if (!this.store.isPasskeyRequired()) {
      return {
        type: "not_required",
        deviceId: input.deviceId,
        changeDigest: input.changeDigest,
      };
    }
    if (this.store.countPasskeys() === 0) {
      throw new HubError("no_passkey", "add a passkey first");
    }
    const proof = (input.proof && typeof input.proof === "object" ? input.proof : {}) as Record<
      string,
      unknown
    >;

    if (proof.type === "passkey") {
      if (!input.site) {
        throw new HubError("passkey_unavailable", "passkeys do not work on this address");
      }
      const answer = await this.#answer("access-change", input.deviceId, proof.response, input.site);
      if (!answer || answer.subject.changeDigest !== input.changeDigest) {
        throw new HubError("passkey_proof_invalid", "that passkey answer does not fit this change");
      }
      return {
        type: "passkey",
        deviceId: input.deviceId,
        changeDigest: input.changeDigest,
        assertion: answer.assertion,
      };
    }

    if (proof.type === "delegation") {
      const delegationId = typeof proof.delegationId === "string" ? proof.delegationId : "";
      const challenge = typeof proof.challenge === "string" ? proof.challenge : "";
      const signatureBytes =
        typeof proof.signature === "string" ? base64UrlDecode(proof.signature) : null;
      if (!delegationId || !challenge || !signatureBytes || signatureBytes.byteLength !== 64) {
        throw new HubError("passkey_proof_invalid", "that signature does not fit this change");
      }
      // Consume the single-use challenge first, even if verification fails later.
      const subject = this.store.consumePasskeyChallenge({
        challenge,
        purpose: "access-change-nonce",
        deviceId: input.deviceId,
      });
      if (!subject || subject.changeDigest !== input.changeDigest) {
        throw new HubError("passkey_proof_invalid", "that signature does not fit this change");
      }
      const delegation = this.store.usableDelegation(delegationId, input.deviceId);
      const key = delegation ? await importApprovalKey(delegation.publicKey) : null;
      if (!delegation || !key) {
        throw new HubError("approval_delegation_invalid", "the passkey window ended");
      }
      const valid = await crypto.subtle.verify(
        { name: "ECDSA", hash: "SHA-256" },
        key,
        signatureBytes as Uint8Array<ArrayBuffer>,
        accessChangeSignaturePayload({
          changeDigest: input.changeDigest,
          challenge,
          delegationId: delegation.id,
          deviceId: input.deviceId,
        }),
      );
      if (!valid) {
        throw new HubError("passkey_proof_invalid", "that signature does not fit this change");
      }
      return {
        type: "delegation",
        deviceId: input.deviceId,
        changeDigest: input.changeDigest,
        delegation,
      };
    }

    throw new HubError("passkey_proof_required", "this change needs your passkey");
  }
}
