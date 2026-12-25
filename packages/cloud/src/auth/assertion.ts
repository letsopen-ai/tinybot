import {
  verifyAuthenticationResponse,
  type AuthenticationResponseJSON,
} from "@simplewebauthn/server";
import type { PasskeyRecord } from "../hub/store";
import { base64UrlDecode, base64UrlEncode } from "./crypto";
import { PASSKEY_USER_ID, type WebAuthnConfig } from "./webauthn";

const OWNER_USER_HANDLE = base64UrlEncode(new TextEncoder().encode(PASSKEY_USER_ID));

/** A passkey assertion whose signature, origin, rpID, UV and counter passed. */
export interface VerifiedAssertion {
  passkeyId: string;
  credentialId: string;
  /** The stored key it was checked against, so a commit can re-check the row. */
  publicKey: string;
  newCounter: number;
}

/**
 * True for a passkey prompt made inside a frame of another site. tinybots is
 * never framed. The library accepts crossOrigin without topOrigin, which some
 * browsers still send, so every ceremony checks it here. Throws on bad JSON.
 */
export function isCrossOrigin(response: unknown): boolean {
  const { clientDataJSON } = (response as { response: { clientDataJSON: string } }).response;
  const clientData = JSON.parse(
    new TextDecoder().decode(base64UrlDecode(clientDataJSON)!),
  ) as { crossOrigin?: unknown };
  return clientData.crossOrigin === true;
}

/**
 * WebAuthn Level 3 §7.2 for the one owner. The caller has already consumed the
 * single-use challenge and looked up the stored passkey. Returns null for any
 * failure so callers cannot leak which step failed.
 */
export async function verifyOwnerAssertion(input: {
  response: unknown;
  challenge: string;
  passkey: PasskeyRecord;
  site: WebAuthnConfig;
}): Promise<VerifiedAssertion | null> {
  const { passkey, site } = input;
  const publicKey = base64UrlDecode(passkey.publicKey);
  if (!publicKey) return null;
  try {
    const response = input.response as AuthenticationResponseJSON;
    // One owner, one user handle. Authenticators may leave it out when the
    // request named the credentials.
    const userHandle = response.response.userHandle;
    if (userHandle && userHandle !== OWNER_USER_HANDLE) return null;
    if (isCrossOrigin(response)) return null;

    const verification = await verifyAuthenticationResponse({
      response,
      expectedChallenge: input.challenge,
      expectedOrigin: site.origin,
      expectedRPID: site.rpID,
      credential: {
        id: passkey.credentialId,
        publicKey: publicKey as Uint8Array<ArrayBuffer>,
        counter: passkey.counter,
      },
      requireUserVerification: true,
    });
    if (!verification.verified) return null;
    return {
      passkeyId: passkey.id,
      credentialId: passkey.credentialId,
      publicKey: passkey.publicKey,
      newCounter: verification.authenticationInfo.newCounter,
    };
  } catch {
    return null;
  }
}
