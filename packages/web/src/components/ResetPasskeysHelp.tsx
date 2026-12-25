import { RESET_PASSKEYS_COMMAND } from "@/lib/passkey-label";

/** The way back when passkeys cannot settle it: whoever can deploy decides. */
export function ResetPasskeysHelp() {
  return (
    <p className="resetPasskeysHelp">
      On the computer you deploy from, run <code>{RESET_PASSKEYS_COMMAND}</code>. It removes every
      passkey, signs everyone out and lets only you back in.
    </p>
  );
}
