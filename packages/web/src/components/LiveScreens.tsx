import { useEffect, useId, useState } from "react";
import { Dialog, Modal, ModalOverlay, Radio, RadioGroup } from "react-aria-components";
import { browserSupportsWebAuthn } from "@simplewebauthn/browser";
import { Button } from "@/components/ui/button";
import {
  APPROVAL_WINDOW_SESSION,
  type ApiChatGptDeviceLogin,
  type ApiCodexModelCatalog,
  type ApprovalWindowChoice,
} from "@tinybots/protocol";
import { useAppState, useAppStore } from "@/lib/AppContext";
import { usePasskeyPromptOpen } from "@/lib/passkey-prompt";
import {
  CLOUD_CONNECTION_IDS,
  statusOf,
  type CloudConnectionId,
  type DeviceInfo,
  type ModelConnection,
  type PasskeyInfo,
} from "@/lib/api";
import { getActiveBot, getActiveSession } from "@/lib/store";
import type { BotThemeToken } from "@/lib/theme";
import { readLastBotId } from "@/lib/last-bot";
import { deviceNoun } from "@/lib/passkey-label";
import { BotActor } from "./BotActor";
import { LineupBotPicker } from "./LineupBotPicker";
import { ChromeIcon } from "./Art";
import { Identity, Wordmark } from "./Brand";
import { Icon } from "./Icon";
import { CopyButton } from "./CopyButton";
import { CodexModelPicker } from "./CodexModelPicker";
import { codeForClipboard, formatCountdown } from "@/lib/clipboard";
import { ProviderKeyBody } from "./ProviderConnectionForm";
import { GatewayCatalogFields } from "./GatewayConnectionForm";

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
    try {
      const failure = await store.signInWithPasskey();
      if (failure) setError(failure);
    } catch (failure) {
      setError(
        failure instanceof Error
          ? `Passkey sign-in failed. ${failure.name}: ${failure.message}`
          : "Passkey sign-in failed. Try again.",
      );
    } finally {
      setBusy(false);
    }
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
        <BotActor botId={readLastBotId()} mode="idle" className="gateActor signInActor" />
        <h1>Sign in to tinybots</h1>
        {canUsePasskey ? (
          <>
            <Button
              className="pill primary wide"
              onPress={() => void signIn()}
              isDisabled={busy}
            >
              <Icon name="lock" size={17} />
              {busy ? "Waiting for your passkey or screen lock…" : "Sign in with passkey"}
            </Button>
            <p className="passkeyHint">Use your passkey, screen lock or security key.</p>
          </>
        ) : null}
        {supported === false ? (
          <p className="passkeyHint">
            This browser can’t use passkeys. Use your setup or invite link below, or open tinybots
            in a browser that supports passkeys or a security key.
          </p>
        ) : null}
        {showNoPasskey ? (
          <p className="passkeyHint">
            No passkey has been added yet. Sign in with your setup or invite link below. Adding a
            passkey is the next step.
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
          <div className="passkeyCheck">
            <p className="passkeyError" role="alert">
              {error}
            </p>
            <Button className="pill" onPress={() => void signIn()}>
              Retry passkey sign-in
            </Button>
          </div>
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
  const failed = state.auth === "error";
  return (
    <div className="signInPage">
      <main className="signInCard bootCard">
        <Wordmark className="bootWord" />
        <BotActor
          botId={readLastBotId()}
          mode={failed ? "idle" : "working"}
          className="gateActor bootActor"
        />
        {failed ? (
          <>
            <h1>Can’t reach tinybots</h1>
            <p>{state.bootError ?? "Check your connection and try again."}</p>
            <Button className="pill primary wide" onPress={() => store.refresh()}>
              Try again
            </Button>
          </>
        ) : (
          <h1>Loading tinybots…</h1>
        )}
      </main>
    </div>
  );
}

function CreateBotForm({ onDone }: { onDone?: () => void }) {
  const state = useAppState();
  const store = useAppStore();
  const [name, setName] = useState("");
  const [theme, setTheme] = useState<BotThemeToken["id"]>("mint-deep");
  const gatewayAvailable = state.aiGateway?.available !== false;
  const [connectionId, setConnectionId] = useState<CloudConnectionId>(
    gatewayAvailable ? "gateway" : "chatgpt",
  );
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  // The capability can arrive after the form mounts (connections load during
  // boot) or change on refresh, so never submit the unavailable gateway.
  useEffect(() => {
    if (!gatewayAvailable && connectionId === "gateway") {
      setConnectionId("chatgpt");
    }
  }, [gatewayAvailable, connectionId]);

  function submit(): void {
    const cleaned = name.trim();
    if (!cleaned) {
      setError("Give your bot a name.");
      return;
    }
    const chosen = connectionId === "gateway" && !gatewayAvailable ? "chatgpt" : connectionId;
    setError("");
    setBusy(true);
    if (chosen !== connectionId) setConnectionId(chosen);
    store.createBot({ name: cleaned, theme, connectionId: chosen });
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
      <LineupBotPicker value={theme} onChange={setTheme} />
      <h3>Model connection</h3>
      <div className="choices modelChoices">
        {CLOUD_CONNECTION_IDS.filter((id) => id !== "gateway" || gatewayAvailable).map((id) => {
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
      {gatewayAvailable ? null : (
        <div className="notice" role="status">
          {state.aiGateway?.notice ??
            "Cloudflare AI Gateway needs the Worker AI binding. Configure an AI binding in Cloudflare."}
        </div>
      )}
      <p>
        You can change this later in <b>Bots → Model</b>. The selected service receives task
        content.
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
      <main className="signInCard onboardingCard">
        <Identity />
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
        a sensible soul you can edit in <b>Bots → Identity</b>.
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

/** The last passkey can only be replaced, never just removed. */
function LastPasskeyNote({ count }: { count: number }) {
  return (
    <p className="confirmWarning">
      {count === 1
        ? "This is your only passkey, so it stays. Add another one first, then remove this one."
        : "These are your only passkeys, so they stay. Add another one first, then remove these."}
    </p>
  );
}

const APPROVAL_WINDOW_LABELS: ReadonlyArray<[ApprovalWindowChoice, string]> = [
  [0, "Every time"],
  [5, "Once every 5 minutes"],
  [15, "Once every 15 minutes"],
  [APPROVAL_WINDOW_SESSION, "Until restart or sign-out"],
];

function parseApprovalWindowChoice(value: string): ApprovalWindowChoice {
  return value === APPROVAL_WINDOW_SESSION ? APPROVAL_WINDOW_SESSION : (Number(value) as ApprovalWindowChoice);
}

/** Account-wide switch for requiring a passkey on approvals and widening changes. */
function RequirePasskeySetting() {
  const state = useAppState();
  const store = useAppStore();
  const [confirmingOff, setConfirmingOff] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const promptOpen = usePasskeyPromptOpen();
  const enabled = state.requirePasskey !== false;
  useEffect(() => {
    if (!enabled) setConfirmingOff(false);
  }, [enabled]);
  if (state.mode === "live" && (state.passkeys?.length ?? 0) === 0) return null;

  async function apply(next: boolean): Promise<void> {
    if (busy) return;
    if (!next && !enabled) {
      setConfirmingOff(false);
      return;
    }
    setBusy(true);
    setError("");
    const result = await store.setRequirePasskey(next);
    setBusy(false);
    setConfirmingOff(false);
    if (!result.cancelled && result.failure) setError(result.failure);
  }

  function toggle(): void {
    if (busy) return;
    setError("");
    if (enabled) {
      setConfirmingOff(true);
    } else {
      void apply(true);
    }
  }

  return (
    <div className="passkeyRequire">
      <div className="item">
        <div className="connectorBotHead">
          <span className="grow">
            <b>Require passkey</b>
            <small>
              Ask for your passkey before approving requests or giving bots more access.
            </small>
          </span>
          <button
            type="button"
            className="connectionSwitch"
            role="switch"
            aria-checked={enabled}
            aria-label="Require passkey"
            disabled={busy}
            onClick={toggle}
          >
            <span className="switch" aria-hidden="true" />
            <span>{enabled ? "On" : "Off"}</span>
          </button>
        </div>
        {confirmingOff ? (
          <div className="passkeyConfirm">
            <p>
              When this is off, anyone using a signed-in device can approve requests and give bots
              more access.
            </p>
            <div className="passkeyRequireActions">
              <Button
                className="pill primary"
                variant="solid"
                isDisabled={busy}
                onPress={() => void apply(false)}
              >
                {busy && promptOpen ? "Waiting for your passkey…" : "Turn off"}
              </Button>
              <Button
                className="pill"
                variant="surface"
                isDisabled={busy}
                onPress={() => {
                  setConfirmingOff(false);
                  setError("");
                }}
              >
                Keep on
              </Button>
            </div>
          </div>
        ) : null}
      </div>
      {error ? (
        <p className="passkeyError" role="alert">
          {error}
        </p>
      ) : null}
    </div>
  );
}

/** How often approving asks for the passkey, for this device only. */
function ApprovalWindowSetting() {
  const state = useAppState();
  const store = useAppStore();
  const [saving, setSaving] = useState<ApprovalWindowChoice | null>(null);
  const [error, setError] = useState("");
  const current = state.approvalDevice?.approvalWindow ?? state.approvalDevice?.approvalWindowMinutes;
  if (state.requirePasskey === false || current === undefined || (state.passkeys?.length ?? 0) === 0) {
    return null;
  }
  const title = `Ask for my passkey on this ${deviceNoun()}`;
  const selected = saving ?? current;

  async function choose(choice: ApprovalWindowChoice): Promise<void> {
    if (saving !== null || choice === current) return;
    setSaving(choice);
    setError("");
    const failure = await store.setApprovalWindow(choice);
    setSaving(null);
    if (failure) setError(failure);
  }

  return (
    <>
      <h3>{title}</h3>
      <RadioGroup
        className="radioRows"
        aria-label={title}
        value={String(selected)}
        isDisabled={saving !== null}
        onChange={(value) => void choose(parseApprovalWindowChoice(value))}
      >
        {APPROVAL_WINDOW_LABELS.map(([choice, label]) => (
          <Radio key={String(choice)} value={String(choice)} className="radioRow">
            <span className="radioDot" aria-hidden="true" />
            <b>{label}</b>
          </Radio>
        ))}
      </RadioGroup>
      {selected === APPROVAL_WINDOW_SESSION ? (
        <p>Anyone using this unlocked device can approve.</p>
      ) : null}
      <p>
        {saving !== null
          ? "Waiting for your passkey…"
          : "This is about saying yes to your bots. Saying no never needs a passkey. Changing it does."}
      </p>
      {error ? (
        <p className="passkeyError" role="alert">
          {error}
        </p>
      ) : null}
    </>
  );
}

export function DevicesScreen() {
  const state = useAppState();
  const store = useAppStore();
  const [copied, setCopied] = useState(false);
  const [passkeyName, setPasskeyName] = useState("");
  const [passkeyBusy, setPasskeyBusy] = useState(false);
  const [confirming, setConfirming] = useState(false);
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
    const result = confirming
      ? await store.confirmPasskey()
      : await store.addPasskey(passkeyName.trim() || "Passkey");
    setPasskeyBusy(false);
    setConfirming(result.status === "confirm");
    if (result.status !== "added") {
      setPasskeyError(result.message ?? "");
      return;
    }
    setPasskeyName("");
    setPasskeyLoadStatus("ready");
    setPasskeyMessage("Passkey added. It also works on devices that share your passkey manager.");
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
    if (result.message) {
      setRemovalError(result.message);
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
    setRemovalError(
      result.message ?? "Could not remove that passkey. Nothing changed. Try again.",
    );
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
            <small>
              {device.current ? "This device" : "Device"}
              {device.trusted ? " · Trusted" : ""}
            </small>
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
        Your passkey signs you in and says yes to your bots. Adding or removing one asks for a
        passkey you already have. Removing a passkey does not sign out devices that used it.
        Removing another device asks for a passkey too, and can remove the passkeys it added.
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
        <p>No passkey yet. Add one to approve what your bots ask for.</p>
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
              {passkey.holdUntil !== null ? (
                <small>
                  Added with a setup link. It can’t remove your older
                  passkeys or sign out other devices until{" "}
                  {new Date(passkey.holdUntil).toLocaleString(undefined, {
                    month: "short",
                    day: "numeric",
                    hour: "numeric",
                    minute: "2-digit",
                  })}
                  .
                </small>
              ) : null}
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
          This browser can’t add a passkey. Use a browser that supports passkeys or a security key.
        </p>
      ) : null}
      {supported && confirming ? (
        <div className="passkeyConfirm">
          <p>
            <b>One more tap.</b> Say yes with a passkey you already have, so nobody else can add
            one.
          </p>
          <Button
            className="pill primary wide"
            onPress={() => void addPasskey()}
            isDisabled={passkeyBusy}
          >
            <Icon name="lock" size={17} />
            {passkeyBusy ? "Waiting for your passkey…" : "Confirm with a passkey you have"}
          </Button>
        </div>
      ) : supported ? (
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
            {passkeyBusy ? "Waiting for your passkey or screen lock…" : "Add passkey"}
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
      <RequirePasskeySetting />
      <ApprovalWindowSetting />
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
                    {passkeys.length === 1 ? (
                      <LastPasskeyNote count={1} />
                    ) : (
                      <p className="confirmNote">You’ll confirm this with a passkey.</p>
                    )}
                    <div className="confirmActions">
                      {passkeys.length === 1 ? null : (
                        <Button
                          className="pill danger"
                          onPress={() => void confirmRemovePasskey()}
                          isDisabled={removalBusy}
                        >
                          Remove passkey
                        </Button>
                      )}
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
                        : "Removing this device signs it out and deletes its notifications. You’ll confirm this with a passkey."}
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
                          <LastPasskeyNote count={removalDevicePasskeys.length} />
                        ) : null}
                        <div className="confirmActions">
                          {removalRemovesLastPasskey ? null : (
                            <Button
                              className="pill danger"
                              onPress={chooseRemovePasskeys}
                              isDisabled={removalBusy}
                            >
                              {removal.signOut
                                ? "Sign out and remove passkeys"
                                : "Remove device and passkeys"}
                            </Button>
                          )}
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
                            // An empty list, so a passkey it adds meanwhile is not missed.
                            onPress={() =>
                              void finishDeviceRemoval({
                                passkeys: "remove",
                                passkeyIds: [],
                                knownUse: [],
                              })
                            }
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
                    <p className="confirmNote">You’ll confirm this with a passkey.</p>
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

function GatewayBodyLive({ connection }: { connection: ModelConnection }) {
  const state = useAppState();
  const store = useAppStore();
  const aiGateway = state.aiGateway ?? { available: true };
  const defaultGatewayId = aiGateway.defaultGatewayId?.trim() || "default";
  const savedGatewayId = (connection.config?.gatewayId ?? connection.gatewayId ?? "").trim();
  const savedModelId = (connection.config?.modelId ?? connection.model ?? "").trim();
  const [gatewayId, setGatewayId] = useState(savedGatewayId || defaultGatewayId);
  const [modelId, setModelId] = useState(savedModelId);
  const [result, setResult] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    setGatewayId((current) => savedGatewayId || current || defaultGatewayId);
    setModelId((current) => savedModelId || current);
  }, [savedGatewayId, savedModelId, defaultGatewayId]);

  async function save(): Promise<void> {
    setBusy(true);
    const message = await store.saveGatewayConnection(gatewayId, modelId);
    setBusy(false);
    setResult(message);
  }

  const canSave = modelId.trim().length > 0;

  return (
    <>
      <p>
        Your Worker calls the AI Gateway through its Cloudflare AI binding. Provider keys live in
        AI Gateway under the <b>default</b> alias, or Unified Billing uses Cloudflare credits.
      </p>
      <GatewayCatalogFields
        gatewayId={gatewayId}
        modelId={modelId}
        savedGatewayId={savedGatewayId}
        savedModelId={savedModelId}
        onGatewayIdChange={setGatewayId}
        onModelIdChange={setModelId}
        loadGateways={store.loadGatewayGateways}
        loadModels={store.loadGatewayModels}
        available={aiGateway.available}
        notice={aiGateway.notice}
        defaultGatewayId={defaultGatewayId}
      />
      {aiGateway.available ? (
        <>
          {result ? (
            <div className="notice" role="status">
              {result}
            </div>
          ) : null}
          <Button
            className="pill primary wide"
            onPress={() => void save()}
            isDisabled={busy || !canSave}
          >
            Save gateway
          </Button>
        </>
      ) : null}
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
  const [catalogError, setCatalogError] = useState<string | null>(null);
  const [catalogLoading, setCatalogLoading] = useState(true);
  const [catalogReload, setCatalogReload] = useState(0);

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
    setCatalogLoading(true);
    setCatalogError(null);
    void store
      .loadChatGptModels()
      .then((next) => {
        if (cancelled) return;
        setCatalog(next);
      })
      .catch((error: unknown) => {
        if (cancelled) return;
        setCatalog(null);
        setCatalogError(
          error instanceof Error && error.message.trim()
            ? error.message
            : "Could not load the live ChatGPT model list. Try again.",
        );
      })
      .finally(() => {
        if (!cancelled) setCatalogLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [store, connected, catalogReload]);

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
    connection.config?.modelId ?? connection.model ?? catalog?.defaultModelId;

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
            <small>
              Model: {connection.config?.modelId ?? connection.model ?? catalog?.defaultModelId ?? "Not selected"}
            </small>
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
        error={catalogError}
        loading={catalogLoading}
        onRetry={() => setCatalogReload((value) => value + 1)}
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
      {connection.config?.keySource === "hub" ? (
        <div className="item customApiKeyCard">
          <small>API key</small>
          <b>Key stored in your Hub · hidden</b>
          <small>
            It is sent only to this address. Replace or delete it in App settings → Secrets. To use
            another address, delete the key first.
          </small>
        </div>
      ) : (
      <div className="item customApiKeyCard">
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
      )}
      {connection.apiStatus === "unreachable" ? (
        <div className="notice">The endpoint is unreachable from Cloudflare. Check the URL.</div>
      ) : null}
      {connection.apiStatus === "key_rejected" ? (
        <div className="notice">The endpoint rejected the saved key. Replace it.</div>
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
  const gatewayUnavailable =
    connectionId === "gateway" && state.aiGateway?.available === false;
  const usable = isUsable(connection) && !gatewayUnavailable;
  const headerStatus = gatewayUnavailable
    ? "Unavailable · AI binding not configured"
    : statusOf(connection);

  return (
    <>
      <div className="row">
        <ChromeIcon
          name={connectionId === "gateway" ? "model" : "connectors"}
          size={40}
        />
        <span className="grow">
          <b>{headerStatus}</b>
          <small>
            {users.length
              ? `Selected for ${users.join(" and ")}`
              : "No bot uses this connection"}
          </small>
        </span>
        {selected && !gatewayUnavailable ? tick(true) : null}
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
          className="pill wide"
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
