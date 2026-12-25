/**
 * PASSKEY_RESET_CODE as `scripts/deploy.mjs --reset-passkeys` stores it:
 * `v1.<expiry in ms>.<SHA-256 of the code>`. The expiry is set when the link
 * is made, not when it is opened. The code itself is only in the link.
 */
export function parsePasskeyResetCode(
  value: string | undefined,
): { codeHash: string; expiresAt: number } | null {
  const match = /^v1\.(\d{13})\.([0-9a-f]{64})$/.exec(value?.trim() ?? "");
  return match ? { expiresAt: Number(match[1]), codeHash: match[2]! } : null;
}
