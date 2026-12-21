import { useEffect, useId, useState } from "react";
import { Dialog, Modal, ModalOverlay } from "react-aria-components";
import { browserSupportsWebAuthn } from "@simplewebauthn/browser";
import { Button } from "@/components/ui/button";
import {
  API_AI_GATEWAY_RECOMMENDED_MODELS,
  type ApiChatGptDeviceLogin,
  type ApiCodexModelCatalog,
} from "@tinybots/protocol";
import { useAppState, useAppStore } from "@/lib/AppContext";
import {
  CHATGPT_DEFAULT_MODEL,
  CLOUD_CONNECTION_IDS,
  statusOf,
  type CloudConnectionId,
  type DeviceInfo,
  type MemoryItem,
  type ModelConnection,
  type PasskeyInfo,
} from "@/lib/api";
import { getActiveBot, getActiveSession } from "@/lib/store";
import { BOT_THEMES, getBotTheme, type BotThemeToken } from "@/lib/theme";
import { MascotMoment, Stamp } from "./BotBits";
import { ChromeIcon, type ChromeIconName } from "./Art";
import { Identity } from "./Brand";
import { Icon } from "./Icon";
import { CopyButton } from "./CopyButton";
import { CodexModelPicker } from "./CodexModelPicker";
import { codeForClipboard, formatCountdown } from "@/lib/clipboard";
import { ProviderKeyBody } from "./ProviderConnectionForm";

export function PasskeyOffer() {
  const state = useAppState();
  const store = useAppStore();
  const [hidden, setHidden] = useState(false);
  if (typeof window === "undefined") return null;
  const offer =
    !hidden &&
    new URLSearchParams(window.location.search).get("passkey") === "offer" &&
    state.passkeys !== undefined &&
    state.passkeys.length === 0;
  if (!offer) return null;

  function removeOfferParam(): void {
    try {
      const url = new URL(window.location.href);
      url.searchParams.delete("passkey");
      window.history.replaceState({}, "", `${url.pathname}${url.search}${url.hash}`);
    } catch {
      // The banner still hides for this visit.
    }
    setHidden(true);
  }

  return (
    <div className="passkeyOffer" role="status">
      <span>
        <b>Sign in faster next time.</b> Add a passkey to use Face ID or Touch ID on your other
        devices.
      </span>
      <button
        type="button"
        onClick={() => {
          removeOfferParam();
          store.openScreen({ name: "devices" });
        }}
      >
        Add passkey
      </button>
      <button type="button" onClick={removeOfferParam}>
        Not now
      </button>
    </div>
  );
}

export function SignInPage() {
  const state = useAppState();
  const store = useAppStore();
  const [supported, setSupported] = useState<boolean | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    setSupported(browserSupportsWebAuthn());
    store.loadPasskeyStatus();
  }, [store]);

  async function signIn(): Promise<void> {
    setBusy(true);
    setError("");
    const failure = await store.signInWithPasskey();
    setBusy(false);
    if (failure) setError(failure);
  }

  const canUsePasskey = supported === true && state.passkeyAvailable === true;
  const showNoPasskey =
    supported === true && state.passkeyAvailable === false && !state.passkeyCheckFailed;
  const checkFailed = state.passkeyCheckFailed === true;
  const checking =
    supported === null ||
    (supported === true && state.passkeyAvailable === null && !checkFailed);

  return (
    <div className="signInPage">
      <main className="signInCard">
        <Identity />
        <h1>Sign in to tinybots</h1>
        {canUsePasskey ? (
          <>
            <Button
              className="pill primary wide"
              onPress={() => void signIn()}
              isDisabled={busy}
            >
              <Icon name="lock" size={17} />
              {busy ? "Waiting for Face ID or Touch ID…" : "Sign in with passkey"}
            </Button>
            <p className="passkeyHint">Use Face ID, Touch ID or your screen lock.</p>
          </>
        ) : null}
        {supported === false ? (
          <p className="passkeyHint">
            This browser can’t use passkeys. Use your setup or invite link below, or open tinybots
            in a browser with Face ID, Touch ID or a security key.
          </p>
        ) : null}
        {showNoPasskey ? (
          <p className="passkeyHint">
            No passkey has been added yet. Sign in with your setup or invite link below, then add
            one in <b>Settings → Devices</b>.
          </p>
        ) : null}
        {checkFailed ? (
          <div className="passkeyCheck">
            <p className="passkeyHint">
              Could not check for passkeys. Check your connection and try again.
            </p>
            <Button className="pill" onPress={() => store.loadPasskeyStatus()}>
              Retry
            </Button>
          </div>
        ) : null}
        {checking ? <p className="passkeyHint">Checking for passkeys…</p> : null}
        {error ? (
          <p className="passkeyError" role="alert">
            {error}
          </p>
        ) : null}
        <p>
          {canUsePasskey
            ? "Or open a setup link or an invite link from a device that is already signed in."
            : "Open the setup link from your tinybots deploy, or an invite link from a device that is already signed in. The link signs this browser in once."}
        </p>
        {!canUsePasskey ? <p>If you just used a link, reload this page.</p> : null}
        <Button className="pill wide" onPress={() => store.refresh()}>
          Reload
        </Button>
      </main>
    </div>
  );
}

export function BootScreen() {
  const state = useAppState();
  const store = useAppStore();
  if (state.auth === "error") {
    return (
      <div className="signInPage">
        <main className="signInCard">
          <Identity />
          <h1>Can’t reach tinybots</h1>
          <p>{state.bootError ?? "Check your connection and try again."}</p>
          <Button className="pill primary wide" onPress={() => store.refresh()}>
            Try again
          </Button>
        </main>
      </div>
    );
  }
  return (
    <div className="signInPage">
      <main className="signInCard">
        <Identity />
        <h1>Loading tinybots…</h1>
      </main>
    </div>
  );
}

function CreateBotForm({ onDone }: { onDone?: () => void }) {
  const state = useAppState();
  const store = useAppStore();
  const [name, setName] = useState("");
  const [theme, setTheme] = useState<BotThemeToken["id"]>("mint-deep");
  const [connectionId, setConnectionId] = useState<CloudConnectionId>("gateway");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  function submit(): void {
    const cleaned = name.trim();
    if (!cleaned) {
      setError("Give your bot a name.");
      return;
    }
    setError("");
    setBusy(true);
    store.createBot({ name: cleaned, theme, connectionId });
    // The store closes the modal and opens the new chat; onboarding leaves this form.
    window.setTimeout(() => setBusy(false), 400);
    onDone?.();
  }

  return (
    <form
      className="createBotForm"
      onSubmit={(event) => {
        event.preventDefault();
        submit();
      }}
    >
      <label>
        Bot name
        <input
          aria-label="Bot name"
          value={name}
          maxLength={60}
          placeholder="e.g. Sunny"
          onChange={(event) => setName(event.target.value)}
        />
      </label>
      <h3>Colour</h3>
      <div className="choices">
        {BOT_THEMES.map((candidate) => {
          const selected = theme === candidate.id;
          return (
            <button
              type="button"
              key={candidate.id}
              className={`pill${selected ? " primary" : ""}`}
              aria-pressed={selected}
              onClick={() => setTheme(candidate.id)}
            >
              {selected ? <Icon name="check" size={17} /> : null}
              <img
                className="choiceAvatar"
                src={candidate.avatar}
                width={30}
                height={30}
                alt=""
                aria-hidden="true"
                loading="lazy"
                decoding="async"
              />
              {candidate.label}
            </button>
          );
        })}
      </div>
      <h3>Model connection</h3>
      <div className="choices modelChoices">
        {CLOUD_CONNECTION_IDS.map((id) => {
          const connection = state.cloud[id];
          const selected = connectionId === id;
          return (
            <button
              type="button"
              key={id}
              className={`pill${selected ? " primary" : ""}`}
              aria-pressed={selected}
              onClick={() => setConnectionId(id)}
            >
              {connection.name}
            </button>
          );
        })}
      </div>
      <p>
        You can change this later in Settings → Model. The selected service receives task content.
      </p>
      {error ? (
        <p id="error" role="alert">
          {error}
        </p>
      ) : null}
      <Button type="submit" className="pill primary wide" isDisabled={busy}>
        Create bot
      </Button>
    </form>
  );
}

export function OnboardingScreen() {
  return (
    <div className="signInPage onboarding">
      <main className="signInCard">
        <Identity />
        <PasskeyOffer />
        <img
          className="onboardingHero"
          src="/assets/brand/family-5-lineup.webp"
          width={1200}
          height={675}
          alt="Five tinybots plush characters in obsidian black, emerald green, apricot orange, citron lime and honey gold"
          loading="lazy"
          decoding="async"
        />
        <h1>Name your first bot</h1>
        <CreateBotForm />
      </main>
    </div>
  );
}

export function CreateBotScreen() {
  const store = useAppStore();
  return (
    <>
      <p>
        Create another bot with its own name, colour, model connection and soul. It starts with
        a sensible soul you can edit in Settings → Soul.
      </p>
      <CreateBotForm onDone={() => store.setToast("Creating your bot…")} />
    </>
  );
}

export function SessionScreen() {
  const state = useAppState();
  const store = useAppStore();
  const session = getActiveSession(state);
  const [title, setTitle] = useState(session.title);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    setTitle(session.title);
  }, [session.id, session.title]);

  async function save(): Promise<void> {
    setBusy(true);
    const result = await store.renameSession(session.id, title);
    setBusy(false);
    if (result) {
      setError(result);
      setMessage("");
    } else {
      setError("");
      setMessage("Saved in the Hub.");
    }
  }

  async function remove(): Promise<void> {
    setBusy(true);
    try {
      const ok = await store.deleteSession(session.id);
      if (!ok) {
        setError("Could not delete this chat. Stop its active task first.");
        return;
      }
      store.closeModal();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not delete this chat.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <label>
        Chat name
        <input
          aria-label="Chat name"
          value={title}
          maxLength={120}
          onChange={(event) => setTitle(event.target.value)}
        />
      </label>
      {error ? (
        <p id="error" role="alert">
          {error}
        </p>
      ) : message ? (
        <p role="status">{message}</p>
      ) : null}
      <Button className="pill primary wide" onPress={() => void save()} isDisabled={busy}>
        Save name
      </Button>
      <Button className="pill wide danger" onPress={() => void remove()} isDisabled={busy}>
        Delete chat
      </Button>
      <p>Delete removes the chat and its messages from the Hub. An active task blocks deletion.</p>
    </>
  );
}

function passkeyDate(value: number | null): string {
  if (value === null) return "Not used yet";
  return new Date(value).toLocaleDateString(undefined, {
    month: "short",
    day: "numeric",
    year: "numeric",
  });
}

type RemovalState =
  | {
      kind: "device";
      device: DeviceInfo;
      signOut: boolean;
      passkeysChecked: boolean;
    }
  | {
      kind: "passkeys";
      device: DeviceInfo;
      signOut: boolean;
      passkeys: PasskeyInfo[];
    }
  | { kind: "passkey"; passkey: PasskeyInfo };

function passkeyUsers(passkey: PasskeyInfo, excludeDeviceId?: string) {
  return passkey.usedBy.filter((device) => device.deviceId !== excludeDeviceId);
}

function deviceName(device: { deviceId: string; label: string }, currentDeviceId?: string) {
  return device.deviceId === currentDeviceId
    ? `${device.label} (the one you are using)`
    : device.label;
}

function KnownUseText({
  users,
  currentDeviceId,
}: {
  users: Array<{ deviceId: string; label: string }>;
  currentDeviceId?: string;
}) {
  if (users.length === 0) {
    return <p className="confirmUse">No other device is known to use this passkey.</p>;
  }
  return (
    <div className="knownUse">
      <p className="knownUseLabel">Known to be used by:</p>
      <ul className="knownUseNames">
        {users.map((device) => (
          <li key={device.deviceId}>{deviceName(device, currentDeviceId)}</li>
        ))}
      </ul>
    </div>
  );
}

function KnownUseSentence({ count }: { count: number }) {
  if (count === 0) return null;
  return (
    <p>
      {count === 1
        ? "That device stays signed in, but this passkey will no longer sign it in."
        : "Those devices stay signed in, but this passkey will no longer sign them in."}
    </p>
  );
}

function SyncNote() {
  return (
    <p className="confirmNote">
      Passkeys can sync to your other devices. A removed passkey no longer works on any of them.
    </p>
  );
}

function LastPasskeyNote({
  count,
  conditional = false,
}: {
  count: number;
  conditional?: boolean;
}) {
  const singular = count === 1;
  const opening = conditional
    ? singular
      ? "If you also remove this passkey, you will have none left."
      : "If you also remove these passkeys, you will have none left."
    : singular
      ? "This removes your last passkey."
      : "This removes your last passkeys.";
  return (
    <p className="confirmWarning">
      {opening} You can still sign in with a setup link or an invite link from a signed-in device.
    </p>
  );
}

export function DevicesScreen() {
  const state = useAppState();
  const store = useAppStore();
  const [copied, setCopied] = useState(false);
  const [passkeyName, setPasskeyName] = useState("");
  const [passkeyBusy, setPasskeyBusy] = useState(false);
  const [passkeyMessage, setPasskeyMessage] = useState("");
  const [passkeyError, setPasskeyError] = useState("");
  const [passkeyLoadStatus, setPasskeyLoadStatus] = useState<
    "loading" | "ready" | "failed"
  >("loading");
  const [removal, setRemoval] = useState<RemovalState | null>(null);
  const [removalBusy, setRemovalBusy] = useState(false);
  const [removalLoading, setRemovalLoading] = useState<{
    deviceId: string;
    signOut: boolean;
  } | null>(null);
  const [removalError, setRemovalError] = useState("");
  const [supported, setSupported] = useState<boolean | null>(null);
  const removalTitleId = useId();
  const devices = state.devices ?? [];
  const passkeys = state.passkeys ?? [];
  const invite = state.invite;
  const currentDevice = devices.find((device) => device.current) ?? null;

  useEffect(() => {
    setSupported(browserSupportsWebAuthn());
    void loadPasskeyList();
  }, [store]);

  async function loadPasskeyList(): Promise<void> {
    setPasskeyLoadStatus("loading");
    const loaded = await store.loadPasskeys();
    setPasskeyLoadStatus(loaded ? "ready" : "failed");
  }

  async function copyInvite(): Promise<void> {
    if (!invite) return;
    try {
      await navigator.clipboard.writeText(invite.url);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1800);
    } catch {
      setCopied(false);
    }
  }

  async function addPasskey(): Promise<void> {
    setPasskeyBusy(true);
    setPasskeyError("");
    setPasskeyMessage("");
    const failure = await store.addPasskey(passkeyName.trim() || "Passkey");
    setPasskeyBusy(false);
    if (failure) {
      setPasskeyError(failure);
      return;
    }
    setPasskeyName("");
    setPasskeyLoadStatus("ready");
    setPasskeyMessage(
      "Passkey added. It also works on devices that share your iCloud Keychain or passkey manager.",
    );
  }

  async function startDeviceRemoval(
    device: DeviceInfo,
    signOut: boolean,
    keepDialogOpen = false,
  ): Promise<void> {
    if (removalLoading) return;
    if (!keepDialogOpen) setRemoval(null);
    setPasskeyError("");
    setRemovalError("");
    setRemovalLoading({ deviceId: device.id, signOut });
    const [, passkeysChecked] = await Promise.all([
      store.loadDevices(),
      store.loadPasskeys(),
    ]);
    setPasskeyLoadStatus(passkeysChecked ? "ready" : "failed");
    const fresh =
      store
        .getState()
        .devices?.find(
          (candidate) => candidate.id === device.id && candidate.revokedAt === null,
        ) ?? device;
    const targetPasskeys = (store.getState().passkeys ?? []).filter(
      (passkey) => passkey.deviceId === fresh.id,
    );
    if (signOut && passkeysChecked && targetPasskeys.length === 0) {
      await store.logout();
      setRemovalLoading(null);
      return;
    }
    setRemovalLoading(null);
    setRemoval({ kind: "device", device: fresh, signOut, passkeysChecked });
  }

  function openPasskeyRemoval(passkey: PasskeyInfo): void {
    setPasskeyError("");
    setRemovalError("");
    setRemoval({ kind: "passkey", passkey });
  }

  function closeRemoval(): void {
    if (removalBusy) return;
    setRemoval(null);
    setRemovalError("");
  }

  async function refreshDeviceAndPasskeys(): Promise<boolean> {
    const [, passkeysChecked] = await Promise.all([
      store.loadDevices(),
      store.loadPasskeys(),
    ]);
    setPasskeyLoadStatus(passkeysChecked ? "ready" : "failed");
    return passkeysChecked;
  }

  async function finishDeviceRemoval(
    choice: { passkeys: "keep" } | {
      passkeys: "remove";
      passkeyIds: string[];
      knownUse: Array<{ passkeyId: string; deviceIds: string[] }>;
    },
  ): Promise<void> {
    if (!removal || removal.kind === "passkey") return;
    const target = removal;
    setRemovalBusy(true);
    setRemovalError("");
    const result = target.signOut
      ? await store.logout(choice)
      : await store.revokeDevice(target.device.id, choice);
    setRemovalBusy(false);
    if (result.ok) {
      setRemoval(null);
      return;
    }
    if (result.conflict) {
      const passkeysChecked = await refreshDeviceAndPasskeys();
      const fresh = store
        .getState()
        .devices?.find(
          (device) => device.id === target.device.id && device.revokedAt === null,
        );
      if (fresh) {
        setRemoval({
          kind: "device",
          device: fresh,
          signOut: target.signOut,
          passkeysChecked,
        });
        setRemovalError("Something changed. Check the list and choose again.");
      } else {
        setRemoval(null);
        setPasskeyError("That device changed. Nothing was removed.");
      }
      return;
    }
    setRemovalError(
      target.signOut
        ? "Could not sign out. Nothing changed. Try again."
        : "Could not remove that device. Nothing changed. Try again.",
    );
  }

  function chooseRemovePasskeys(): void {
    if (!removal || removal.kind !== "device") return;
    const devicePasskeys = passkeys.filter(
      (passkey) => passkey.deviceId === removal.device.id,
    );
    if (devicePasskeys.length === 0) {
      void finishDeviceRemoval({ passkeys: "keep" });
      return;
    }
    setRemoval({
      kind: "passkeys",
      device: removal.device,
      signOut: removal.signOut,
      passkeys: devicePasskeys,
    });
    setRemovalError("");
  }

  function confirmRemovePasskeys(): void {
    if (!removal || removal.kind !== "passkeys") return;
    void finishDeviceRemoval({
      passkeys: "remove",
      passkeyIds: removal.passkeys.map((passkey) => passkey.id),
      knownUse: removal.passkeys.map((passkey) => ({
        passkeyId: passkey.id,
        deviceIds: passkeyUsers(passkey, removal.device.id).map(
          (device) => device.deviceId,
        ),
      })),
    });
  }

  async function confirmRemovePasskey(): Promise<void> {
    if (!removal || removal.kind !== "passkey") return;
    const target = removal.passkey;
    setRemovalBusy(true);
    setRemovalError("");
    setPasskeyError("");
    setPasskeyMessage("");
    const result = await store.removePasskey(
      target.id,
      target.usedBy.map((device) => device.deviceId),
    );
    setRemovalBusy(false);
    if (result.ok) {
      setRemoval(null);
      setPasskeyMessage("Passkey removed. Signed-in devices stay signed in.");
      return;
    }
    if (result.conflict) {
      const passkeysChecked = await store.loadPasskeys();
      setPasskeyLoadStatus(passkeysChecked ? "ready" : "failed");
      const fresh = passkeysChecked
        ? store.getState().passkeys?.find((passkey) => passkey.id === target.id)
        : null;
      if (fresh) {
        setRemoval({ kind: "passkey", passkey: fresh });
        setRemovalError(
          "Another device started using this passkey. Check the list and confirm again.",
        );
      } else {
        setRemoval(null);
        setPasskeyError(
          passkeysChecked
            ? "That passkey changed. Nothing was removed."
            : "Could not check the passkeys. Nothing was removed.",
        );
      }
      return;
    }
    setRemovalError("Could not remove that passkey. Nothing changed. Try again.");
  }

  const removalDevicePasskeys =
    removal && removal.kind === "passkeys"
      ? removal.passkeys
      : removal?.kind === "device" && removal.passkeysChecked
        ? passkeys.filter((passkey) => passkey.deviceId === removal.device.id)
        : [];
  const removalRemovesLastPasskey =
    removalDevicePasskeys.length > 0 && removalDevicePasskeys.length === passkeys.length;
  const stepTwoKnownUse =
    removal?.kind === "passkeys" &&
    removal.passkeys.some(
      (passkey) => passkeyUsers(passkey, removal.device.id).length > 0,
    );

  return (
    <>
      <p>Signed-in browsers for this tinybots. Removing a device signs it out.</p>
      <h3>Devices</h3>
      {devices.filter((device) => device.revokedAt === null).length === 0 ? (
        <p>No devices loaded yet.</p>
      ) : null}
      {devices
        .filter((device) => device.revokedAt === null)
        .map((device) => (
          <div className="item" key={device.id}>
            <small>{device.current ? "This device" : "Device"}</small>
            <b>{device.label}</b>
            {!device.current ? (
              <div className="links">
                <button
                  type="button"
                  disabled={removalLoading !== null}
                  onClick={() => void startDeviceRemoval(device, false)}
                >
                  {removalLoading?.deviceId === device.id && !removalLoading.signOut
                    ? "Checking…"
                    : "Remove"}
                </button>
              </div>
            ) : null}
          </div>
        ))}
      <h3>Passkeys</h3>
      <p>
        Sign in on your other devices with Face ID or Touch ID. Removing a passkey does not sign
        out devices that used it; it only stops passkey sign-in with that passkey. Removing a
        device can remove the passkeys it added.
      </p>
      {passkeyLoadStatus === "loading" ? <p>Loading passkeys…</p> : null}
      {passkeyLoadStatus === "failed" ? (
        <div className="passkeyLoadError">
          <p>Could not load your passkeys.</p>
          <Button className="pill" onPress={() => void loadPasskeyList()}>
            Try again
          </Button>
        </div>
      ) : null}
      {passkeyLoadStatus === "ready" && passkeys.length === 0 ? (
        <p>No passkey yet. Add one to sign in without a setup or invite link.</p>
      ) : null}
      {passkeyLoadStatus === "ready"
        ? passkeys.map((passkey) => (
            <div className="item" key={passkey.id}>
              <small>Passkey</small>
              <b>{passkey.name}</b>
              <small>
                Added {passkeyDate(passkey.createdAt)} ·{" "}
                {passkey.lastUsedAt === null
                  ? "Not used yet"
                  : `Last used ${passkeyDate(passkey.lastUsedAt)}`}
              </small>
              <div className="links">
                <button type="button" onClick={() => openPasskeyRemoval(passkey)}>
                  Remove
                </button>
              </div>
            </div>
          ))
        : null}
      {supported === false ? (
        <p>
          This browser can’t add a passkey. Use a browser with Face ID, Touch ID or a security key.
        </p>
      ) : null}
      {supported ? (
        <>
          <label htmlFor="passkey-name">Name this passkey</label>
          <input
            id="passkey-name"
            aria-label="Passkey name"
            placeholder="e.g. My phone"
            value={passkeyName}
            maxLength={64}
            onChange={(event) => setPasskeyName(event.target.value)}
          />
          <Button
            className="pill primary wide"
            onPress={() => void addPasskey()}
            isDisabled={passkeyBusy}
          >
            <Icon name="lock" size={17} />
            {passkeyBusy ? "Waiting for Face ID or Touch ID…" : "Add passkey"}
          </Button>
        </>
      ) : null}
      {passkeyMessage ? (
        <p className="passkeySuccess" role="status">
          {passkeyMessage}
        </p>
      ) : null}
      {passkeyError ? (
        <p className="passkeyError" role="alert">
          {passkeyError}
        </p>
      ) : null}
      <h3>Invite another device</h3>
      <p>Create a one-time link valid for ten minutes. Open it on the phone or computer you want to add.</p>
      <Button className="pill wide" onPress={() => store.createInvite()}>
        <Icon name="link" size={17} />
        Create invite link
      </Button>
      {invite ? (
        <div className="item inviteItem">
          <small>One-time invite link</small>
          <code>{invite.url}</code>
          <div className="links">
            <button type="button" onClick={() => void copyInvite()}>
              {copied ? "Copied" : "Copy link"}
            </button>
          </div>
        </div>
      ) : null}
      <h3>Sign out</h3>
      <p>Signing out revokes this device’s session cookie.</p>
      <Button
        className="pill wide"
        isDisabled={removalLoading !== null}
        onPress={() => {
          if (currentDevice) {
            void startDeviceRemoval(currentDevice, true);
            return;
          }
          void store.logout();
        }}
      >
        {removalLoading?.signOut ? "Checking…" : "Sign out"}
      </Button>

      {removal ? (
        <ModalOverlay
          isOpen
          isDismissable={!removalBusy}
          onOpenChange={(open) => {
            if (!open) closeRemoval();
          }}
          className="modalOverlay"
        >
          <Modal className="appModal confirmModal bottomSheet">
            <Dialog aria-labelledby={removalTitleId} className="dialog">
              <div className="confirmBody">
                {removal.kind === "passkey" ? (
                  <>
                    <h2 id={removalTitleId}>Remove this passkey?</h2>
                    <p>
                      <b>{removal.passkey.name}</b> will be removed.
                    </p>
                    <KnownUseText
                      users={removal.passkey.usedBy}
                      currentDeviceId={currentDevice?.id}
                    />
                    <KnownUseSentence count={passkeyUsers(removal.passkey).length} />
                    {removal.passkey.unknownUse ? (
                      <p className="confirmNote">
                        Some devices signed in before this was tracked, so others may use it too.
                      </p>
                    ) : null}
                    <SyncNote />
                    {passkeys.length === 1 ? <LastPasskeyNote count={1} /> : null}
                    <div className="confirmActions">
                      <Button
                        className="pill danger"
                        onPress={() => void confirmRemovePasskey()}
                        isDisabled={removalBusy}
                      >
                        Remove passkey
                      </Button>
                      <Button
                        className="pill"
                        onPress={closeRemoval}
                        isDisabled={removalBusy}
                        autoFocus
                      >
                        Cancel
                      </Button>
                    </div>
                  </>
                ) : removal.kind === "device" ? (
                  <>
                    <h2 id={removalTitleId}>
                      {removal.signOut ? "Sign out this device?" : `Remove ${removal.device.label}?`}
                    </h2>
                    <p>
                      {removal.signOut
                        ? "Signing out removes this device’s session and notifications."
                        : "Removing this device signs it out and deletes its notifications."}
                    </p>
                    {!removal.passkeysChecked ? (
                      <>
                        <p className="confirmWarning">
                          Could not check this device’s passkeys. Nothing was removed.
                        </p>
                        <div className="confirmActions">
                          <Button
                            className="pill"
                            onPress={() =>
                              void startDeviceRemoval(
                                removal.device,
                                removal.signOut,
                                true,
                              )
                            }
                            isDisabled={removalBusy || removalLoading !== null}
                          >
                            {removalLoading ? "Checking…" : "Try again"}
                          </Button>
                          <Button
                            className="pill"
                            onPress={() => void finishDeviceRemoval({ passkeys: "keep" })}
                            isDisabled={removalBusy || removalLoading !== null}
                          >
                            {removal.signOut ? "Sign out only" : "Remove device only"}
                          </Button>
                          <Button
                            className="pill"
                            onPress={closeRemoval}
                            isDisabled={removalBusy || removalLoading !== null}
                            autoFocus
                          >
                            Cancel
                          </Button>
                        </div>
                      </>
                    ) : removalDevicePasskeys.length > 0 ? (
                      <>
                        <p>
                          This device added{" "}
                          {removalDevicePasskeys.length === 1
                            ? "this passkey"
                            : "these passkeys"}
                          :{" "}
                          <b>
                            {removalDevicePasskeys
                              .map((passkey) => passkey.name)
                              .join(", ")}
                          </b>
                          .
                        </p>
                        <SyncNote />
                        <p className="confirmNote">
                          {removal.signOut
                            ? "Signing out only keeps the passkeys able to sign in."
                            : "Removing only the device keeps its passkeys able to sign in."}
                        </p>
                        {removalRemovesLastPasskey ? (
                          <LastPasskeyNote
                            count={removalDevicePasskeys.length}
                            conditional
                          />
                        ) : null}
                        <div className="confirmActions">
                          <Button
                            className="pill danger"
                            onPress={chooseRemovePasskeys}
                            isDisabled={removalBusy}
                          >
                            {removal.signOut
                              ? "Sign out and remove passkeys"
                              : "Remove device and passkeys"}
                          </Button>
                          <Button
                            className="pill"
                            onPress={() => void finishDeviceRemoval({ passkeys: "keep" })}
                            isDisabled={removalBusy}
                          >
                            {removal.signOut ? "Sign out only" : "Remove device only"}
                          </Button>
                          <Button
                            className="pill"
                            onPress={closeRemoval}
                            isDisabled={removalBusy}
                            autoFocus
                          >
                            Cancel
                          </Button>
                        </div>
                      </>
                    ) : (
                      <>
                        <p>This device has no passkeys.</p>
                        <div className="confirmActions">
                          <Button
                            className="pill danger"
                            onPress={() => void finishDeviceRemoval({ passkeys: "keep" })}
                            isDisabled={removalBusy}
                          >
                            {removal.signOut ? "Sign out" : "Remove device"}
                          </Button>
                          <Button
                            className="pill"
                            onPress={closeRemoval}
                            isDisabled={removalBusy}
                            autoFocus
                          >
                            Cancel
                          </Button>
                        </div>
                      </>
                    )}
                  </>
                ) : (
                  <>
                    <h2 id={removalTitleId}>Remove the device and its passkeys?</h2>
                    <p>
                      This removes {removal.device.label} and the passkeys it added.{" "}
                      {stepTwoKnownUse
                        ? "The other devices known to use them stay signed in now, but cannot use these passkeys to sign in again."
                        : "They can no longer be used to sign in."}
                    </p>
                    <ul className="passkeyConfirmList">
                      {removal.passkeys.map((passkey) => {
                        const users = passkeyUsers(passkey, removal.device.id);
                        return (
                          <li key={passkey.id}>
                            <b>{passkey.name}</b>
                            <KnownUseText
                              users={users}
                              currentDeviceId={currentDevice?.id}
                            />
                            {passkey.unknownUse ? (
                              <span>
                                Some devices signed in before this was tracked, so others may use
                                it too.
                              </span>
                            ) : null}
                          </li>
                        );
                      })}
                    </ul>
                    <SyncNote />
                    {removalRemovesLastPasskey ? (
                      <LastPasskeyNote count={removal.passkeys.length} />
                    ) : null}
                    <div className="confirmActions">
                      <Button
                        className="pill danger"
                        onPress={confirmRemovePasskeys}
                        isDisabled={removalBusy}
                      >
                        {removal.signOut
                          ? "Sign out and remove passkeys"
                          : "Remove device and passkeys"}
                      </Button>
                      <Button
                        className="pill"
                        onPress={closeRemoval}
                        isDisabled={removalBusy}
                        autoFocus
                      >
                        Cancel
                      </Button>
                    </div>
                  </>
                )}

                {removalError ? (
                  <p className="passkeyError" role="alert">
                    {removalError}
                  </p>
                ) : null}
              </div>
            </Dialog>
          </Modal>
        </ModalOverlay>
      ) : null}
    </>
  );
}

export function LiveThemeScreen() {
  const state = useAppState();
  const store = useAppStore();
  const bot = getActiveBot(state);
  const [name, setName] = useState(bot.name);
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    setName(bot.name);
  }, [bot.id, bot.name]);

  async function saveName(): Promise<void> {
    setBusy(true);
    const ok = await store.renameBot(bot.id, name);
    setBusy(false);
    setMessage(ok ? "Bot name saved." : "Enter a name to save.");
  }

  return (
    <>
      <div className="preview">
        <Stamp bot={bot} size={29} />
        <h2>{bot.name}</h2>
        <small>{bot.personality || "Assistant"}</small>
      </div>
      <label>
        Bot name
        <input
          aria-label="Bot name"
          value={name}
          maxLength={60}
          onChange={(event) => setName(event.target.value)}
        />
      </label>
      {message ? <p role="status">{message}</p> : null}
      <Button className="pill wide" onPress={() => void saveName()} isDisabled={busy}>
        Save name
      </Button>
      <h3>Accent stamp</h3>
      <p>
        The accent and plush avatar follow this choice. Switch bots to see each bot’s own
        character. The choice is saved in the Hub.
      </p>
      <div className="choices">
        {BOT_THEMES.map((theme) => {
          const selected = bot.theme === theme.id;
          return (
            <button
              type="button"
              key={theme.id}
              className={`pill${selected ? " primary" : ""}`}
              aria-pressed={selected}
              onClick={() => store.setTheme(bot.id, theme.id)}
            >
              {selected ? <Icon name="check" size={17} /> : null}
              <span className="swatch" style={{ background: theme.hex }} aria-hidden="true" />
              {theme.label}
            </button>
          );
        })}
      </div>
      <p>
        Active accent: {getBotTheme(bot.theme).label}. Saved for {bot.name} across all chats.
      </p>
    </>
  );
}

export function LiveSettingsTabs({ current }: { current: "soul" | "memory" | "model" | "theme" }) {
  const store = useAppStore();
  return (
    <div className="tabs">
      {(
        [
          { key: "soul", label: "Soul" },
          { key: "memory", label: "Memory" },
          { key: "model", label: "Model" },
          { key: "theme", label: "Theme" },
        ] as const
      ).map((tab) => (
        <button
          type="button"
          key={tab.key}
          className={current === tab.key ? "active" : ""}
          onClick={() => store.openSettingsSection(tab.key)}
        >
          {tab.label}
        </button>
      ))}
    </div>
  );
}

export function LiveMemoryScreen() {
  const state = useAppState();
  const store = useAppStore();
  const bot = getActiveBot(state);
  const [text, setText] = useState("");
  const [kind, setKind] = useState<"preference" | "fact" | "convention">("fact");
  const [scope, setScope] = useState<"bot" | "global">("bot");
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    store.loadMemories(bot.id);
  }, [bot.id, store]);

  const memories = state.memories
    .filter((memory) => !memory.deleted || memory.ownerBotId === null || memory.ownerBotId === bot.id)
    .slice()
    .sort((a, b) => a.createdAt - b.createdAt);
  const ownMemories = memories.filter(
    (memory) => memory.scope !== "global" && memory.ownerBotId === bot.id,
  );
  const sharedMemories = memories.filter(
    (memory) =>
      memory.scope === "global" || (memory.scope !== "bot" && memory.ownerBotId === null),
  );

  async function add(): Promise<void> {
    if (!text.trim()) return;
    setBusy(true);
    const error = await store.addMemory({ text, kind, scope });
    setBusy(false);
    if (error) setMessage(error);
    else {
      setText("");
      setMessage("Memory saved.");
    }
  }

  return (
    <>
      <LiveSettingsTabs current="memory" />
      <button
        type="button"
        className="row"
        role="switch"
        aria-checked={bot.autoMemory}
        onClick={() => store.setAutoMemory(bot.id, !bot.autoMemory)}
      >
        <span className="grow">
          <b>Automatic memory</b>
          <small>Save useful details for {bot.name}. Saved in the Hub.</small>
        </span>
        <span className="switch" />
      </button>

      <h3>Add a memory</h3>
      <label>
        Memory text
        <textarea
          maxLength={300}
          aria-label="New memory text"
          value={text}
          placeholder="One short sentence"
          onChange={(event) => setText(event.target.value)}
        />
      </label>
      <div className="choices">
        {(["preference", "fact", "convention"] as const).map((option) => (
          <button
            type="button"
            key={option}
            className={`pill${kind === option ? " primary" : ""}`}
            aria-pressed={kind === option}
            onClick={() => setKind(option)}
          >
            {option}
          </button>
        ))}
      </div>
      <div className="choices scopeChoices">
        {(["bot", "global"] as const).map((option) => (
          <button
            type="button"
            key={option}
            className={`pill${scope === option ? " primary" : ""}`}
            aria-pressed={scope === option}
            onClick={() => setScope(option)}
          >
            {option === "bot" ? `Only ${bot.name}` : "Shared with all bots"}
          </button>
        ))}
      </div>
      {message ? <p role="status">{message}</p> : null}
      <Button className="pill primary wide" onPress={() => void add()} isDisabled={busy}>
        Save memory
      </Button>

      <h3>Memories for {bot.name}</h3>
      <p className="sectionHint">Only {bot.name} sees these. Other bots cannot read them.</p>
      {ownMemories.length === 0 ? (
        <MascotMoment
          bot={bot}
          title="No saved memories yet."
          body={`Save a preference or fact and ${bot.name} keeps it for later chats.`}
        />
      ) : null}
      {ownMemories.map((memory) => (
        <LiveMemoryRow key={memory.id} memory={memory} botName={bot.name} shared={false} />
      ))}
      <h3>Shared with all bots</h3>
      <p className="sectionHint">Owner-wide memories every bot can read.</p>
      {sharedMemories.length === 0 ? (
        <p className="emptyHint">No shared memories yet.</p>
      ) : null}
      {sharedMemories.map((memory) => (
        <LiveMemoryRow key={memory.id} memory={memory} botName={bot.name} shared />
      ))}
      <p>Deleted memories can be restored from their chat receipt or this list.</p>
    </>
  );
}

function LiveMemoryRow({
  memory,
  botName,
  shared,
}: {
  memory: MemoryItem;
  botName: string;
  shared: boolean;
}) {
  const state = useAppState();
  const store = useAppStore();
  const owner = shared
    ? "Shared with all bots"
    : memory.ownerBotId === null
      ? "Shared with all bots"
      : (state.bots.find((bot) => bot.id === memory.ownerBotId)?.name ?? botName);
  return (
    <div className={`item${memory.deleted ? " deleted" : ""}`} key={memory.id}>
      <small>
        {shared ? (
          <span className="sharedTag">Shared with all bots</span>
        ) : (
          `${owner} · `
        )}
        {memory.kind ?? "fact"}
        {memory.deleted ? " · Removed" : ""}
      </small>
      <b>{memory.text}</b>
      <div className="links">
        {!memory.deleted ? (
          <>
            <button
              type="button"
              onClick={() => store.openScreen({ name: "memorySource", memoryId: memory.id })}
            >
              Source
            </button>
            <button
              type="button"
              onClick={() => store.openScreen({ name: "memoryEdit", memoryId: memory.id })}
            >
              Edit
            </button>
          </>
        ) : null}
        <button
          type="button"
          onClick={() =>
            memory.deleted ? store.restoreMemory(memory.id) : store.deleteMemory(memory.id)
          }
        >
          {memory.deleted ? "Restore" : "Delete"}
        </button>
      </div>
    </div>
  );
}

export function LiveMemorySourceScreen({ memoryId }: { memoryId: string }) {
  const state = useAppState();
  const memory = state.memories.find((candidate) => candidate.id === memoryId);
  if (!memory) return null;
  const session = memory.sourceSessionId
    ? state.sessions.find((candidate) => candidate.id === memory.sourceSessionId)
    : undefined;
  return (
    <>
      <p>
        {memory.ownerBotId === null
          ? "Shared with all bots"
          : `Saved for ${state.bots.find((bot) => bot.id === memory.ownerBotId)?.name ?? "this bot"}`}
      </p>
      <div className="item">
        {session
          ? `From the chat “${session.title}”.`
          : memory.sourceSessionId
            ? `From chat session ${memory.sourceSessionId}.`
            : "No source chat was recorded."}
      </div>
    </>
  );
}

export function LiveMemoryEditScreen({ memoryId }: { memoryId: string }) {
  const state = useAppState();
  const store = useAppStore();
  const memory = state.memories.find((candidate) => candidate.id === memoryId);
  const [text, setText] = useState(memory?.text ?? "");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  if (!memory) return null;
  const memoryIdSafe = memory.id;
  async function save(): Promise<void> {
    setBusy(true);
    const ok = await store.editMemory(memoryIdSafe, text);
    setBusy(false);
    if (ok) {
      setError("");
      store.backScreen();
    } else {
      setError("Enter a short memory without sensitive information.");
    }
  }
  return (
    <>
      <p>{memory.ownerBotId === null ? "Shared with all bots" : "For this bot"}</p>
      <textarea
        maxLength={300}
        aria-label="Memory text"
        value={text}
        onChange={(event) => setText(event.target.value)}
      />
      {error ? (
        <p id="error" role="alert">
          {error}
        </p>
      ) : null}
      <Button className="pill primary wide" onPress={() => void save()} isDisabled={busy}>
        Save changes
      </Button>
    </>
  );
}

function tick(active: boolean) {
  return (
    <span className={active ? "tick" : "empty"}>
      {active ? <Icon name="check" size={17} /> : null}
    </span>
  );
}

function isUsable(connection: ModelConnection): boolean {
  return (
    connection.apiStatus === "ready" ||
    connection.apiStatus === "connected" ||
    connection.apiStatus === "key_stored" ||
    (!connection.apiStatus && connection.state !== "off" && connection.state !== "settings")
  );
}

export function LiveModelScreen() {
  const state = useAppState();
  const store = useAppStore();
  const bot = getActiveBot(state);
  const noCloud = CLOUD_CONNECTION_IDS.every((id) => !isUsable(state.cloud[id]));

  return (
    <>
      <LiveSettingsTabs current="model" />
      <div className="modelHead">
        <h3>Cloud connection</h3>
        <span className="badge on">{bot.name}</span>
      </div>
      {noCloud ? (
        <div className="notice">
          No cloud connection is ready. Open one below to configure it, then choose it for{" "}
          {bot.name}.
        </div>
      ) : null}
      {CLOUD_CONNECTION_IDS.map((id) => {
        const connection = state.cloud[id];
        const selected = bot.modelSet !== false && bot.model === id;
        const usable = isUsable(connection);
        const sub = connection.model ?? connection.config?.modelId ?? "";
        return (
          <div className="row cloudRow" key={id}>
            <button
              type="button"
              className="pick"
              aria-pressed={selected}
              aria-label={`Use ${connection.name} for ${bot.name}`}
              onClick={() => {
                if (usable) store.selectModel(bot.id, id);
                else store.openScreen({ name: "cloud", connectionId: id });
              }}
            >
              {tick(selected)}
            </button>
            <button
              type="button"
              className="inspect"
              aria-label={`${connection.name}, ${statusOf(connection)}${sub ? ` · ${sub}` : ""}`}
              onClick={() => store.openScreen({ name: "cloud", connectionId: id })}
            >
              <span className="grow">
                <b>{connection.name}</b>
                <small>
                  {statusOf(connection)}
                  {sub ? ` · ${sub}` : ""}
                </small>
              </span>
              <Icon name="right" size={17} />
            </button>
          </div>
        );
      })}
      <p>
        The selected service receives task content. tinybots never falls back to another connection
        automatically.
      </p>
    </>
  );
}

const DEFAULT_GATEWAY_MODEL = API_AI_GATEWAY_RECOMMENDED_MODELS[0]!.id;

function GatewayBodyLive({ connection }: { connection: ModelConnection }) {
  const store = useAppStore();
  const [gatewayId, setGatewayId] = useState(connection.config?.gatewayId ?? connection.gatewayId ?? "");
  const [modelId, setModelId] = useState(
    connection.config?.modelId ?? connection.model ?? DEFAULT_GATEWAY_MODEL,
  );
  const [result, setResult] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    setGatewayId(connection.config?.gatewayId ?? connection.gatewayId ?? "");
    setModelId(connection.config?.modelId ?? connection.model ?? DEFAULT_GATEWAY_MODEL);
  }, [connection.config?.gatewayId, connection.config?.modelId, connection.gatewayId, connection.model]);

  async function save(): Promise<void> {
    setBusy(true);
    const message = await store.saveGatewayConnection(gatewayId, modelId);
    setBusy(false);
    setResult(message);
  }

  return (
    <>
      <p>
        Your Worker calls the AI Gateway through its Cloudflare AI binding. Provider keys live in
        AI Gateway under the <b>default</b> alias, or Unified Billing uses Cloudflare credits.
      </p>
      <label>
        Gateway ID
        <input
          aria-label="Gateway ID"
          value={gatewayId}
          placeholder="e.g. default"
          onChange={(event) => setGatewayId(event.target.value)}
        />
      </label>
      <h3>Recommended models</h3>
      <div className="choices" role="group" aria-label="Recommended gateway models">
        {API_AI_GATEWAY_RECOMMENDED_MODELS.map((model) => (
          <button
            type="button"
            key={model.id}
            className={`pill${modelId === model.id ? " primary" : ""}`}
            aria-pressed={modelId === model.id}
            title={model.id}
            onClick={() => setModelId(model.id)}
          >
            {model.recommended ? <span className="badge on">Recommended</span> : null}
            {model.label}
          </button>
        ))}
      </div>
      <small>
        Pick a verified Workers AI model above or enter any provider/model or @cf/... ID below.
      </small>
      <label>
        Model ID
        <input
          aria-label="Model ID"
          value={modelId}
          placeholder="provider/model or @cf/..."
          onChange={(event) => setModelId(event.target.value)}
        />
      </label>
      {result ? (
        <div className="notice" role="status">
          {result}
        </div>
      ) : null}
      <Button className="pill primary wide" onPress={() => void save()} isDisabled={busy}>
        Save gateway
      </Button>
    </>
  );
}

const CHATGPT_DEVICE_POLL_MS = 2000;

function ChatGptBodyLive({ connection }: { connection: ModelConnection }) {
  const store = useAppStore();
  const [login, setLogin] = useState<ApiChatGptDeviceLogin | null>(null);
  const [result, setResult] = useState("");
  const [busy, setBusy] = useState(false);
  const [now, setNow] = useState(() => Date.now());
  const [catalog, setCatalog] = useState<ApiCodexModelCatalog | null>(null);

  const expiresAt = login?.expiresAt;
  const remainingMs = expiresAt ? Math.max(0, expiresAt - now) : 0;
  const loginExpired =
    login?.status === "pending" && expiresAt !== undefined && remainingMs <= 0;
  const connected = connection.apiStatus === "connected";
  const pending = login?.status === "pending" && !loginExpired;
  const expired =
    connection.apiStatus === "expired" || login?.status === "expired" || loginExpired;
  const actionLabel =
    login?.status === "failed"
      ? "Try again"
      : expired
        ? "Reconnect ChatGPT"
        : "Connect ChatGPT";

  useEffect(() => {
    let cancelled = false;
    void store.pollChatGptDeviceLogin().then((next) => {
      if (cancelled) return;
      if (next.status === "pending") {
        setLogin(next);
        return;
      }
      if (next.status === "expired" || next.status === "failed") {
        setLogin(next);
        if (next.message) setResult(next.message);
      }
    });
    return () => {
      cancelled = true;
    };
  }, [store]);

  useEffect(() => {
    if (!pending || !login) return;
    setNow(Date.now());
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [pending, login?.expiresAt]);

  useEffect(() => {
    let cancelled = false;
    void store.loadChatGptModels().then((next) => {
      if (!cancelled) setCatalog(next);
    });
    return () => {
      cancelled = true;
    };
  }, [store, connected]);

  useEffect(() => {
    if (!pending || !login || login.status !== "pending") return;
    let cancelled = false;
    const timer = window.setInterval(() => {
      void store.pollChatGptDeviceLogin().then((next) => {
        if (cancelled) return;
        if (next.status === "connected") {
          setLogin(null);
          setResult("Connected. The ChatGPT token is saved encrypted and never shown again.");
          return;
        }
        if (next.status === "pending") {
          setLogin((current) =>
            current && current.status === "pending"
              ? {
                  ...current,
                  ...next,
                  userCode: next.userCode ?? current.userCode,
                  verificationUri: next.verificationUri ?? current.verificationUri,
                  expiresAt: next.expiresAt ?? current.expiresAt,
                  intervalSeconds: next.intervalSeconds ?? current.intervalSeconds,
                }
              : current,
          );
          return;
        }
        setLogin(next);
        if (next.status === "expired") {
          setResult(next.message ?? "The ChatGPT sign-in code expired. Try again.");
        } else if (next.status === "failed") {
          setResult(next.message ?? "ChatGPT sign-in failed. Try again.");
        }
      });
    }, CHATGPT_DEVICE_POLL_MS);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [pending, login?.status, store]);

  async function startSignIn(): Promise<void> {
    setBusy(true);
    setResult("");
    const next = await store.startChatGptDeviceLogin();
    setBusy(false);
    if (next.status === "pending") {
      setLogin(next);
      setNow(Date.now());
      return;
    }
    if (next.status === "connected") {
      setLogin(null);
      setResult("Connected. The ChatGPT token is saved encrypted and never shown again.");
      return;
    }
    setLogin(next);
    if (next.status === "failed") {
      setResult(next.message ?? "Could not start ChatGPT sign-in. Try again.");
    } else if (next.status === "expired") {
      setResult(next.message ?? "The ChatGPT sign-in code expired. Try again.");
    }
  }

  async function cancelSignIn(): Promise<void> {
    setBusy(true);
    await store.cancelChatGptDeviceLogin();
    setBusy(false);
    setLogin(null);
    setResult("");
  }

  async function refresh(): Promise<void> {
    setBusy(true);
    const message = await store.refreshChatGptConnection();
    setBusy(false);
    setResult(message);
  }

  const currentModelId =
    connection.config?.modelId ?? connection.model ?? catalog?.defaultModelId ?? CHATGPT_DEFAULT_MODEL;

  return (
    <>
      <div className="notice chatGptNotice">
        <b>Unofficial connection</b>
        <br />
        Terms and availability can change at any time. Usage counts against your ChatGPT plan.
      </div>
      <p className="chatGptPrivacy">
        Sign in with your ChatGPT account in a new tab using a one-time code. Tokens are encrypted
        at rest in your Cloudflare account and never shown to this browser.
      </p>
      {connection.apiStatus === "expired" && !pending ? (
        <div className="notice" role="status">
          The ChatGPT connection expired. Reconnect with ChatGPT to continue.
        </div>
      ) : null}
      {loginExpired && !result ? (
        <div className="notice" role="status">
          The ChatGPT sign-in code expired. Try again.
        </div>
      ) : null}
      {connected && !pending ? (
        <>
          <div className="item chatGptStatus">
            <small>Status</small>
            <b>Connected · token hidden</b>
            <small>Model: {connection.config?.modelId ?? connection.model ?? CHATGPT_DEFAULT_MODEL}</small>
          </div>
          {result ? (
            <div className="notice" role="status">
              {result}
            </div>
          ) : null}
          <div className="chatGptActions">
            <Button className="pill wide" onPress={() => void refresh()} isDisabled={busy}>
              Refresh token
            </Button>
            <Button
              className="pill primary wide"
              onPress={() => void startSignIn()}
              isDisabled={busy}
            >
              Reconnect ChatGPT
            </Button>
          </div>
        </>
      ) : null}
      {pending && login ? (
        <>
          <div className="deviceCodeCard">
            <small>Sign in with ChatGPT</small>
            <h3>Enter this one-time code on the ChatGPT sign-in page</h3>
            <p className="deviceCodeHelp">
              Open the ChatGPT sign-in page in a new tab, then enter this code before it expires.
            </p>
            <div className="deviceCodeRow">
              <b className="deviceCode" aria-label="ChatGPT sign-in code">
                {login.userCode ?? ""}
              </b>
              <CopyButton
                text={codeForClipboard(login.userCode ?? "")}
                label="Copy ChatGPT sign-in code"
                copyLabel="Copy code"
                className="pill copyCodeButton"
              />
            </div>
            {login.verificationUri ? (
              <a
                className="pill primary wide deviceCodeLink"
                href={login.verificationUri}
                target="_blank"
                rel="noreferrer"
              >
                <Icon name="link" size={17} />
                Open ChatGPT sign-in
              </a>
            ) : null}
            <div className="deviceCodeMeta" role="status" aria-live="polite">
              <span>Waiting for you to finish signing in…</span>
              <small>
                {expiresAt
                  ? `Code expires in ${formatCountdown(remainingMs)}`
                  : "Code expires in 15:00"}
              </small>
            </div>
          </div>
          <Button className="pill wide" onPress={() => void cancelSignIn()} isDisabled={busy}>
            Cancel sign-in
          </Button>
        </>
      ) : null}
      {!connected && !pending ? (
        <>
          {result ? (
            <div className="notice" role="status">
              {result}
            </div>
          ) : null}
          <Button
            className="pill primary wide"
            onPress={() => void startSignIn()}
            isDisabled={busy}
          >
            {actionLabel}
          </Button>
        </>
      ) : null}
      <CodexModelPicker
        catalog={catalog}
        currentModelId={currentModelId}
        onSave={(modelId) => store.saveChatGptModel(modelId)}
      />
    </>
  );
}

function CustomBodyLive({ connection }: { connection: ModelConnection }) {
  const store = useAppStore();
  const [baseUrl, setBaseUrl] = useState(connection.config?.baseUrl ?? connection.baseUrl ?? "");
  const [modelId, setModelId] = useState(connection.config?.modelId ?? connection.model ?? "");
  const [result, setResult] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    setBaseUrl(connection.config?.baseUrl ?? connection.baseUrl ?? "");
    setModelId(connection.config?.modelId ?? connection.model ?? "");
  }, [connection.config?.baseUrl, connection.config?.modelId, connection.baseUrl, connection.model]);

  async function save(): Promise<void> {
    setBusy(true);
    const message = await store.saveCustomConnection(baseUrl, modelId);
    setBusy(false);
    setResult(message);
  }

  return (
    <>
      <p>
        Use a trusted HTTPS endpoint reachable from Cloudflare. Its operator receives task
        content, including screenshots, and bills for usage. Localhost and private LAN addresses
        need a public tunnel or proxy.
      </p>
      <label>
        Base endpoint URL
        <input
          aria-label="Base endpoint URL"
          value={baseUrl}
          placeholder="https://llm.example.com/v1"
          onChange={(event) => setBaseUrl(event.target.value)}
        />
      </label>
      <label>
        Model ID
        <input
          aria-label="Custom model ID"
          value={modelId}
          placeholder="model-name"
          onChange={(event) => setModelId(event.target.value)}
        />
      </label>
      <div className="item">
        <small>CUSTOM_API_KEY is a Worker secret</small>
        <b>
          {connection.apiStatus === "key_stored" || connection.hasSecret
            ? "Key stored in Workers Secrets · hidden"
            : "Key not detected in Workers Secrets"}
        </b>
        <small>
          Set it outside tinybots. Fill <code>CUSTOM_API_KEY</code> from a hidden prompt and run{" "}
          <code>pnpm run deploy -- --host hub.example.com</code>, or run{" "}
          <code>pnpm exec cf workers secrets update CUSTOM_API_KEY --worker tinybots-cloud</code>.
          It is never shown or entered here.
        </small>
      </div>
      {connection.apiStatus === "unreachable" ? (
        <div className="notice">The endpoint is unreachable from Cloudflare. Check the URL.</div>
      ) : null}
      {connection.apiStatus === "key_rejected" ? (
        <div className="notice">The endpoint rejected CUSTOM_API_KEY. Replace the Worker secret.</div>
      ) : null}
      {result ? (
        <div className="notice" role="status">
          {result}
        </div>
      ) : null}
      <Button className="pill primary wide" onPress={() => void save()} isDisabled={busy}>
        Save custom API
      </Button>
    </>
  );
}

export function LiveCloudScreen({ connectionId }: { connectionId: CloudConnectionId }) {
  const state = useAppState();
  const store = useAppStore();
  const bot = getActiveBot(state);
  const connection = state.cloud[connectionId];
  const users = state.bots
    .filter((candidate) => candidate.modelSet !== false && candidate.model === connectionId)
    .map((candidate) => candidate.name);
  const selected = bot.modelSet !== false && bot.model === connectionId;
  const usable = isUsable(connection);

  return (
    <>
      <div className="row">
        <ChromeIcon
          name={connectionId === "gateway" ? "model" : "connectors"}
          size={40}
        />
        <span className="grow">
          <b>{statusOf(connection)}</b>
          <small>
            {users.length
              ? `Selected for ${users.join(" and ")}`
              : "No bot uses this connection"}
          </small>
        </span>
        {selected ? tick(true) : null}
      </div>

      {connectionId === "gateway" ? <GatewayBodyLive connection={connection} /> : null}
      {connectionId === "chatgpt" ? <ChatGptBodyLive connection={connection} /> : null}
      {connectionId === "custom" ? <CustomBodyLive connection={connection} /> : null}
      {connectionId === "opencode" ? (
        <ProviderKeyBody connection={connection} providerKind="opencode_go" />
      ) : null}
      {connectionId === "openrouter" ? (
        <ProviderKeyBody connection={connection} providerKind="openrouter" />
      ) : null}

      {!selected && usable ? (
        <Button
          className="pill primary wide"
          onPress={() => store.selectModel(bot.id, connectionId)}
        >
          Use for {bot.name}
        </Button>
      ) : null}
      {connection.apiStatus !== "not_configured" ? (
        <Button className="pill wide" onPress={() => store.disconnectConnection(connectionId)}>
          Disconnect
        </Button>
      ) : null}
    </>
  );
}

function SettingsRowLive({
  chrome,
  title,
  sub,
  onPress,
}: {
  chrome: ChromeIconName;
  title: string;
  sub?: string;
  onPress: () => void;
}) {
  return (
    <button type="button" className="row" onClick={onPress}>
      <ChromeIcon name={chrome} size={40} />
      <span className="grow">
        <b>{title}</b>
        {sub ? <small>{sub}</small> : null}
      </span>
      <Icon name="right" size={17} />
    </button>
  );
}

export function LiveSettingsScreen() {
  const state = useAppState();
  const store = useAppStore();
  const bot = getActiveBot(state);
  const session = getActiveSession(state);
  const theme = getBotTheme(bot.theme);
  const model = state.cloud[bot.model];
  return (
    <>
      <p>Manage {bot.name} and your computers.</p>
      <SettingsRowLive
        chrome="chat"
        title="Soul"
        sub={bot.personality.trim() || "Personality and instructions for this bot"}
        onPress={() => store.openScreen({ name: "soul" })}
      />
      {state.memoriesAvailable !== false ? (
        <SettingsRowLive
          chrome="memory"
          title="Memory"
          sub={bot.autoMemory ? "Automatic memory on" : "Automatic memory off"}
          onPress={() => store.openScreen({ name: "memory" })}
        />
      ) : null}
      <SettingsRowLive
        chrome="model"
        title="Model"
        sub={
          bot.modelSet === false || !model
            ? "No connection selected"
            : `${statusOf(model)}${model.model ? ` · ${model.model}` : ""}`
        }
        onPress={() => store.openScreen({ name: "model" })}
      />
      <SettingsRowLive
        chrome="usage"
        title="Limits"
        sub="Turns, per-run caps and routine guards"
        onPress={() => store.openScreen({ name: "limits" })}
      />
      <SettingsRowLive
        chrome="computers"
        title="Computers"
        sub={
          state.machinesAvailable === false
            ? "Unavailable on this server"
            : `${state.machines.length} paired computers`
        }
        onPress={() => store.openScreen({ name: "computers" })}
      />
      <SettingsRowLive
        chrome="connectors"
        title="Connectors"
        sub={`${state.connectors?.length ?? 0} configured`}
        onPress={() => store.openScreen({ name: "connectors" })}
      />
      <SettingsRowLive
        chrome="theme"
        title="Theme"
        sub={theme.label}
        onPress={() => store.openScreen({ name: "theme" })}
      />
      <SettingsRowLive
        chrome="settings"
        title="Notifications"
        sub="Approval alerts on this device"
        onPress={() => store.openScreen({ name: "notifications" })}
      />
      <SettingsRowLive
        chrome="routines"
        title="Routines"
        sub={`Scheduled tasks for ${bot.name}`}
        onPress={() => store.openScreen({ name: "routines", botId: bot.id })}
      />
      <SettingsRowLive
        chrome="usage"
        title="Usage"
        sub="Today, 7 days and 30 days of tokens"
        onPress={() => store.openScreen({ name: "usage" })}
      />
      <SettingsRowLive
        chrome="files"
        title="Export data"
        sub="Download chats, memories, routines, notes and bot settings"
        onPress={() => store.openScreen({ name: "export" })}
      />
      <SettingsRowLive
        chrome="chat"
        title="Chat"
        sub={`Rename or delete “${session.title}”`}
        onPress={() => store.openScreen({ name: "session" })}
      />
      <SettingsRowLive
        chrome="permissions"
        title="Devices"
        sub="Invite a device, remove one, or sign out"
        onPress={() => store.openScreen({ name: "devices" })}
      />
      <SettingsRowLive
        chrome="plus"
        title="New bot"
        sub="Create another bot with its own soul, colour and model"
        onPress={() => store.openScreen({ name: "createBot" })}
      />
      <p>
        Open source · No tinybots subscription. Your Cloudflare account stores your data. The
        selected model service receives task content, including any screenshots used.
      </p>
      <p>
        <a href="/THIRD_PARTY_NOTICES.md" target="_blank" rel="noreferrer">
          Third-party notices and license texts
        </a>
      </p>
    </>
  );
}
