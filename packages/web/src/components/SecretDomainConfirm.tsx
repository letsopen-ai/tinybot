import { useId, useState } from "react";
import type { ApiSecretWarning } from "@tinybots/protocol";
import { Button } from "@/components/ui/button";

/**
 * The last stop before a secret goes to an address nobody verified, or to one
 * that does not match the key. Cancel is the default; continuing needs the
 * exact hostname, which the Hub checks again.
 */
export function SecretDomainConfirm({
  hostname,
  warnings,
  busy,
  onConfirm,
  onCancel,
}: {
  hostname: string;
  warnings: readonly ApiSecretWarning[];
  busy: boolean;
  onConfirm: (hostname: string) => void;
  onCancel: () => void;
}) {
  const id = useId();
  const [typed, setTyped] = useState("");
  const matches = typed.trim().toLowerCase() === hostname;
  const mismatch = warnings.find((warning) => warning.kind === "key_shape");
  return (
    <div className="secretConfirm" role="alertdialog" aria-labelledby={`${id}-title`} aria-describedby={`${id}-text`}>
      <b id={`${id}-title`} className="secretConfirmTitle">
        {mismatch ? `This looks like a ${mismatch.provider} key` : "Check this address"}
      </b>
      <p id={`${id}-text`}>
        {mismatch
          ? `It would be sent to ${hostname}, which is not a ${mismatch.provider} address. Whoever runs that site could use your key.`
          : `tinybots cannot verify ${hostname}. Whoever runs that site will receive this secret.`}
        {mismatch && warnings.some((warning) => warning.kind === "unverified")
          ? " tinybots cannot verify this address either."
          : ""}
      </p>
      <label className="secretField" htmlFor={id}>
        <span>
          To continue, type <code>{hostname}</code>
        </span>
        <input
          id={id}
          type="text"
          autoComplete="off"
          autoCapitalize="off"
          autoCorrect="off"
          spellCheck={false}
          value={typed}
          disabled={busy}
          onChange={(event) => setTyped(event.target.value)}
        />
      </label>
      <div className="secretActions">
        <Button className="pill primary" onPress={onCancel} isDisabled={busy} autoFocus>
          Cancel, don't send
        </Button>
        <Button
          className="pill secretRisky"
          onPress={() => onConfirm(typed.trim().toLowerCase())}
          isDisabled={busy || !matches}
        >
          {busy ? "Saving…" : "Send it to this address"}
        </Button>
      </div>
    </div>
  );
}
