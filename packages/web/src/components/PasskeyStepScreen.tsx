import { type ReactNode, useEffect, useState } from "react";
import {
  browserSupportsWebAuthn,
  platformAuthenticatorIsAvailable,
} from "@simplewebauthn/browser";
import { Button } from "@/components/ui/button";
import { useAppState, useAppStore } from "@/lib/AppContext";
import type { AppState } from "@/lib/api";
import { deviceNoun, passkeyDeviceLabel, screenLockName } from "@/lib/passkey-label";
import { ChromeIcon } from "./Art";
import { BrandMark, Wordmark } from "./Brand";
import { CopyButton } from "./CopyButton";

type Step = NonNullable<AppState["passkeyStep"]>;

/** "Touch ID" and friends, only when this device really has it set up. */
function useScreenLock(): string | null {
  const [name, setName] = useState<string | null>(null);
  useEffect(() => {
    let current = true;
    platformAuthenticatorIsAvailable()
      .then((available) => {
        if (current && available) setName(screenLockName());
      })
      .catch(() => undefined);
    return () => {
      current = false;
    };
  }, []);
  return name;
}

/** One-time link to finish on a phone or in another browser. */
function OtherDevice() {
  const state = useAppState();
  const store = useAppStore();
  const url = state.invite?.url;
  return url ? (
    <div className="passkeyStepLink">
      <p>Open this link there within ten minutes. It works once.</p>
      <code>{url}</code>
      <CopyButton text={url} label="Copy link" copyLabel="Copy link" className="pill" />
    </div>
  ) : (
    <Button className="pill passkeyStepButton" onPress={() => store.createInvite()}>
      Get a link for another device
    </Button>
  );
}

/**
 * The step between signing in and the app. With no passkey yet there is no way
 * to skip it, but there is always a way to do it somewhere else. The Hub
 * refuses approvals without a passkey whatever this screen shows.
 */
export function PasskeyStepScreen({ step }: { step: Step }) {
  const state = useAppState();
  const store = useAppStore();
  const lock = useScreenLock();
  const [supported] = useState(() => browserSupportsWebAuthn());
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [confirming, setConfirming] = useState(false);
  const [checkInstead, setCheckInstead] = useState(false);
  const device = deviceNoun();
  const withLock = lock ? ` with ${lock}` : "";

  async function run(action: () => Promise<string | null>): Promise<void> {
    setBusy(true);
    setError("");
    const failure = await action();
    setBusy(false);
    if (failure) setError(failure);
  }

  /** Makes the passkey, or finishes one that waits for an existing passkey. */
  const add = () =>
    run(async () => {
      const result = confirming
        ? await store.confirmPasskey()
        : await store.addPasskey(passkeyDeviceLabel());
      setConfirming(result.status === "confirm");
      return result.status === "added" ? null : (result.message ?? null);
    });
  const check = () => run(() => store.checkPasskey());

  const main = (label: string, action: () => void) => (
    <Button className="pill passkeyStepButton ink" onPress={action} isDisabled={busy}>
      {busy ? "Waiting for your passkey…" : label}
    </Button>
  );
  const other = (label: string, action: () => void) => (
    <Button className="pill passkeyStepButton" onPress={action} isDisabled={busy}>
      {label}
    </Button>
  );
  const open = () => store.closePasskeyStep();
  const openLabel = state.bots.length === 0 ? "Create your first bot" : "Open tinybots";

  let title: string;
  let text: string;
  let actions: ReactNode;

  if (confirming && step !== "added") {
    title = "One more tap";
    text = "Say yes with a passkey you already have, so nobody else can add one.";
    actions = main("Confirm with a passkey you have", () => void add());
  } else if (step === "added") {
    title = "Passkey added";
    text = "You can approve from any device that has it.";
    actions = main(openLabel, open);
  } else if (step === "checked") {
    title = "Your passkey works here";
    text = `You can approve from this ${device} now.`;
    actions = (
      <>
        {main(openLabel, open)}
        {other(`Also add one on this ${device}`, () => void add())}
      </>
    );
  } else if (!supported && step === "add") {
    title = "This browser can’t add a passkey";
    text =
      "Your passkey is how you say yes to your bots. Add it on your phone or in another browser. A security key works there too.";
    actions = (
      <>
        <OtherDevice />
        {other("I added it, check again", () => store.refresh())}
      </>
    );
  } else if (!supported) {
    title = "This browser can’t use passkeys";
    text =
      "You can chat here and say no to your bots. To say yes, use your phone, another browser or a security key there.";
    actions = (
      <>
        {main(openLabel, open)}
        <OtherDevice />
      </>
    );
  } else if (step === "check" || (step === "recover" && checkInstead)) {
    title = "Check your passkey";
    text = `Use a passkey you already have to approve from this ${device}. It can be on your phone or a security key.`;
    actions = (
      <>
        {main("Use my passkey", () => void check())}
        {step === "recover"
          ? other("I lost it, add a new one", () => {
              setError("");
              setCheckInstead(false);
            })
          : null}
        {error ? other("Open tinybots anyway", open) : null}
        {error ? (
          <p className="passkeyStepNote">
            Without a passkey you can chat and say no, but not yes. If you lost every passkey, make
            a new setup link from your deploy.
          </p>
        ) : null}
      </>
    );
  } else {
    title = step === "recover" ? "Add a new passkey" : "Add your passkey";
    text =
      step === "recover"
        ? "Your setup link lets you add one passkey on this device. Your old ones stay, and this one can’t remove them for a day."
        : "Your bots ask before they spend, send or delete. Your passkey is how you say yes.";
    actions = (
      <>
        {main(`Add passkey${withLock}`, () => void add())}
        {step === "recover"
          ? other("I still have a passkey", () => {
              setError("");
              setCheckInstead(true);
            })
          : null}
        {error && step === "add" ? (
          <>
            <p className="passkeyStepNote">
              No luck here? Your phone, another browser or a security key works too.
            </p>
            <OtherDevice />
          </>
        ) : null}
      </>
    );
  }

  return (
    <div className="passkeyStep">
      <div className="passkeyStepBrand">
        <BrandMark size={36} />
        <Wordmark className="word" />
      </div>
      <main className="passkeyStepBody">
        <ChromeIcon name="permissions" size={104} />
        <h1>{title}</h1>
        <p>{text}</p>
        <div className="passkeyStepActions">
          {error ? (
            <p className="passkeyError" role="alert">
              {error}
            </p>
          ) : null}
          {actions}
        </div>
      </main>
    </div>
  );
}
