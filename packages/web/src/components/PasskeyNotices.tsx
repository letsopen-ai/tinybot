import { useState } from "react";
import type { ApiPasskeyNotice } from "@tinybots/protocol";
import { Button } from "@/components/ui/button";
import { useAppState, useAppStore } from "@/lib/AppContext";
import { deviceNoun } from "@/lib/passkey-label";
import { Icon } from "./Icon";
import { ResetPasskeysHelp } from "./ResetPasskeysHelp";

const TITLES: Record<ApiPasskeyNotice["kind"], string> = {
  added: "Passkey added",
  removed: "Passkey removed",
  restored: "Passkey is back",
  "setup-signin": "New sign-in with a setup link",
  "invite-signin": "New device signed in",
  upgrade: "Your passkeys can approve now",
  "require-passkey-off": "Require passkey turned off",
  "require-passkey-on": "Require passkey turned on",
};

function title({ kind, count = 1 }: ApiPasskeyNotice): string {
  if (count > 1) {
    return kind === "invite-signin" ? `${count} new devices signed in` : "Passkeys came and went";
  }
  return TITLES[kind];
}

function when(at: number): string {
  return new Date(at).toLocaleString(undefined, {
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  });
}

function whatHappened(notice: ApiPasskeyNotice): string {
  const device = notice.device.current ? `this ${deviceNoun()}` : `“${notice.device.label}”`;
  const { count = 1 } = notice;
  switch (notice.kind) {
    case "setup-signin":
      return `On ${device}, ${when(notice.at)}.`;
    case "invite-signin":
      return count > 1
        ? `With invites. The latest is ${device}, ${when(notice.at)}.`
        : `With an invite, on ${device}, ${when(notice.at)}.`;
    case "upgrade":
      return "Each one can now say yes to what your bots ask for. These are yours:";
    case "require-passkey-off":
      return `On ${device}, ${when(notice.at)}.`;
    case "require-passkey-on":
      return `On ${device}, ${when(notice.at)}.`;
    default:
      if (count > 1) {
        return `${count} passkeys were added and removed again, from ${device}. Last one ${when(notice.at)}.`;
      }
  }
  const link = notice.recovery ? " with a setup link" : "";
  return `“${notice.passkeyName ?? "Passkey"}”, from ${device}${link}, ${when(notice.at)}.`;
}

function undoNote(notice: ApiPasskeyNotice): string {
  switch (notice.undo) {
    case "ready": {
      if (notice.kind === "removed") return "Not you? Undo brings it back.";
      return "Not you? Undo removes what it let in. You see the list first.";
    }
    case "no-other-passkey":
      return "Undo needs another passkey, and there isn’t one. Not you? Take tinybots back:";
    case "recovery-hold":
      return "Undo needs an older passkey. Yours came from a setup link less than a day ago. Lost the older ones? Take tinybots back:";
    case "expired":
      return "It was removed more than 7 days ago, so it can’t come back.";
    case "done":
      return "This is already undone.";
    case "none":
      if (notice.kind === "require-passkey-off" || notice.kind === "require-passkey-on") {
        return "Not you? Check your devices in Sign-in & security.";
      }
      return notice.kind === "upgrade"
        ? "Don’t recognise one? Remove it in Sign-in & security."
        : notice.count
          ? "Don’t know one? Remove it in Sign-in & security."
          : "Not you? Remove it in Sign-in & security.";
  }
}

/** Everything an undo takes away, before the owner agrees to it. */
function UndoList({ undoes }: { undoes: NonNullable<ApiPasskeyNotice["undoes"]> }) {
  const { passkeys, devices } = undoes;
  return (
    <>
      {passkeys.length > 0 ? (
        <>
          <p>{passkeys.length === 1 ? "Removes this passkey:" : "Removes these passkeys:"}</p>
          <ul aria-label="Passkeys to remove">
            {passkeys.map(({ id, name }) => (
              <li key={id}>{name}</li>
            ))}
          </ul>
        </>
      ) : null}
      {devices.length > 0 ? (
        <>
          <p>{devices.length === 1 ? "Signs out this device:" : "Signs out these devices:"}</p>
          <ul aria-label="Devices to sign out">
            {devices.map(({ id, label, current }) => (
              <li key={id}>{current ? `${label} (this ${deviceNoun()})` : label}</li>
            ))}
          </ul>
        </>
      ) : null}
      <p>Use another passkey to say yes. The one you use stays.</p>
    </>
  );
}

function Notice({ notice, more }: { notice: ApiPasskeyNotice; more: number }) {
  const store = useAppStore();
  const passkeys = useAppState().passkeys ?? [];
  const [busy, setBusy] = useState<"undo" | "other" | null>(null);
  const [error, setError] = useState("");
  // Kept as it was shown, so a list that grows meanwhile needs a new look.
  const [asking, setAsking] = useState<ApiPasskeyNotice | null>(null);

  function startUndo(): void {
    setError("");
    // Bringing one back takes nothing away.
    if (notice.kind === "removed") void undo(notice);
    else setAsking(notice);
  }

  async function undo(shown: ApiPasskeyNotice): Promise<void> {
    setBusy("undo");
    const failure = await store.undoPasskeyNotice(shown);
    setBusy(null);
    setAsking(null);
    if (failure) setError(failure);
  }

  async function other(action: () => Promise<unknown>): Promise<void> {
    setBusy("other");
    await action();
    setBusy(null);
  }

  return (
    <section className="passkeyNotice" aria-label={title(notice)}>
      <div className="passkeyNoticeText" role="status">
        <b>
          <Icon name="lock" size={16} />
          {title(notice)}
          {more > 0 ? <small>{more} more</small> : null}
        </b>
        <p>{whatHappened(notice)}</p>
        {notice.kind === "upgrade" ? (
          <ul>
            {passkeys
              .filter((passkey) => passkey.createdAt <= notice.at)
              .map((passkey) => (
                <li key={passkey.id}>
                  {passkey.name}, added {when(passkey.createdAt)}
                </li>
              ))}
          </ul>
        ) : null}
        {asking?.undoes ? <UndoList undoes={asking.undoes} /> : <p>{undoNote(notice)}</p>}
        {notice.undo === "no-other-passkey" || notice.undo === "recovery-hold" ? (
          <ResetPasskeysHelp />
        ) : null}
      </div>
      {error ? (
        <p className="passkeyError" role="alert">
          {error}
        </p>
      ) : null}
      {asking ? (
        <div className="passkeyNoticeActions">
          <Button className="pill" onPress={() => void undo(asking)} isDisabled={busy !== null}>
            {busy === "undo" ? "Waiting for your passkey…" : "Yes, undo it all"}
          </Button>
          <Button
            className="pill"
            autoFocus
            onPress={() => setAsking(null)}
            isDisabled={busy !== null}
          >
            Cancel
          </Button>
        </div>
      ) : (
      <div className="passkeyNoticeActions">
        {notice.undo === "ready" ? (
          <Button className="pill" onPress={startUndo} isDisabled={busy !== null}>
            {busy === "undo" ? "Waiting for your passkey…" : "Undo"}
          </Button>
        ) : null}
        {notice.undo === "none" ? (
          <Button className="pill" onPress={() => store.openAppSettings("security")}>
            Check devices and passkeys
          </Button>
        ) : null}
        <Button
          className="pill"
          onPress={() => void other(() => store.logout({ passkeys: "keep" }))}
          isDisabled={busy !== null}
        >
          Sign out this {deviceNoun()}
        </Button>
        <Button
          className="pill"
          onPress={() => void other(() => store.dismissPasskeyNotice(notice.id))}
          isDisabled={busy !== null}
        >
          Dismiss
        </Button>
      </div>
      )}
    </section>
  );
}

/** One line at a time, setup links before anything else, until this device dismisses it. */
export function PasskeyNotices() {
  const notices = useAppState().passkeyNotices ?? [];
  const [latest] = notices;
  if (!latest) return null;
  return (
    <div className="passkeyNotices">
      <Notice key={latest.id} notice={latest} more={notices.length - 1} />
    </div>
  );
}
