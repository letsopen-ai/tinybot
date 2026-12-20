import { useEffect, useState } from "react";
import { browserSupportsWebAuthn } from "@simplewebauthn/browser";
import { Button } from "@/components/ui/button";
import { useAppState, useAppStore } from "@/lib/AppContext";
import {
  CLOUD_CONNECTION_IDS,
  statusOf,
  type CloudConnectionId,
  type MemoryItem,
  type ModelConnection,
} from "@/lib/api";
import { getActiveBot, getActiveSession } from "@/lib/store";
import { BOT_THEMES, getBotTheme, type BotThemeToken } from "@/lib/theme";
import { Stamp } from "./BotBits";
import { Icon, TinyBotMark } from "./Icon";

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
        <div className="identity">
          <TinyBotMark className="logo" size={51} />
          <div>
            <div className="word">
              tiny<b>Bot</b>
            </div>
            <small>Your agent. Your machine.</small>
          </div>
        </div>
        <h1>Sign in to tinyBot</h1>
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
            This browser can’t use passkeys. Use your setup or invite link below, or open tinyBot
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
            : "Open the setup link from your tinyBot deploy, or an invite link from a device that is already signed in. The link signs this browser in once."}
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
          <div className="identity">
            <TinyBotMark className="logo" size={51} />
            <div>
              <div className="word">
                tiny<b>Bot</b>
              </div>
              <small>Your agent. Your machine.</small>
            </div>
          </div>
          <h1>Can’t reach tinyBot</h1>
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
        <div className="identity">
          <TinyBotMark className="logo" size={51} />
          <div>
            <div className="word">
              tiny<b>Bot</b>
            </div>
            <small>Your agent. Your machine.</small>
          </div>
        </div>
        <h1>Loading tinyBot…</h1>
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
              <span
                className="swatch"
                style={{ background: candidate.hex }}
                aria-hidden="true"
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
        <div className="identity">
          <TinyBotMark className="logo" size={51} />
          <div>
            <div className="word">
              tiny<b>Bot</b>
            </div>
            <small>Your agent. Your machine.</small>
          </div>
        </div>
        <PasskeyOffer />
        <h1>Create your first bot</h1>
        <CreateBotForm />
      </main>
    </div>
  );
}

export function CreateBotScreen() {
  const store = useAppStore();
  return (
    <>
      <p>Create another bot with its own name, colour and model connection.</p>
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

export function DevicesScreen() {
  const state = useAppState();
  const store = useAppStore();
  const [copied, setCopied] = useState(false);
  const [passkeyName, setPasskeyName] = useState("");
  const [passkeyBusy, setPasskeyBusy] = useState(false);
  const [passkeyMessage, setPasskeyMessage] = useState("");
  const [passkeyError, setPasskeyError] = useState("");
  const [supported, setSupported] = useState<boolean | null>(null);
  const devices = state.devices ?? [];
  const passkeys = state.passkeys ?? [];
  const invite = state.invite;

  useEffect(() => {
    setSupported(browserSupportsWebAuthn());
    store.loadPasskeys();
  }, [store]);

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
    setPasskeyMessage(
      "Passkey added. It also works on devices that share your iCloud Keychain or passkey manager.",
    );
  }

  async function removePasskey(passkeyId: string): Promise<void> {
    setPasskeyError("");
    setPasskeyMessage("");
    const removed = await store.removePasskey(passkeyId);
    if (removed) setPasskeyMessage("Passkey removed. Signed-in devices stay signed in.");
  }

  return (
    <>
      <p>Signed-in browsers for this tinyBot. Removing a device signs it out.</p>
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
                <button type="button" onClick={() => store.revokeDevice(device.id)}>
                  Remove
                </button>
              </div>
            ) : null}
          </div>
        ))}
      <h3>Passkeys</h3>
      <p>
        Sign in on your other devices with Face ID or Touch ID. Removing a passkey does not sign
        out devices that used it; it only stops passkey sign-in with that passkey. Removing a
        device does not remove its passkey, so for a lost device remove both.
      </p>
      {passkeys.length === 0 ? (
        <p>No passkey yet. Add one to sign in without a setup or invite link.</p>
      ) : null}
      {passkeys.map((passkey) => (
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
            <button type="button" onClick={() => void removePasskey(passkey.id)}>
              Remove
            </button>
          </div>
        </div>
      ))}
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
      <Button className="pill wide" onPress={() => store.logout()}>
        Sign out
      </Button>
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
        <small>Assistant</small>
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
        Only {bot.name}’s accent changes. Switch bots to see each bot’s own colour. The choice is
        saved in the Hub.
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

function LiveSettingsTabs({ current }: { current: "memory" | "model" | "theme" }) {
  const store = useAppStore();
  return (
    <div className="tabs">
      {(
        [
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
            {option === "bot" ? `Only ${bot.name}` : "All bots"}
          </button>
        ))}
      </div>
      {message ? <p role="status">{message}</p> : null}
      <Button className="pill primary wide" onPress={() => void add()} isDisabled={busy}>
        Save memory
      </Button>

      <h3>Saved memories</h3>
      {memories.length === 0 ? <p>No saved memories yet.</p> : null}
      {memories.map((memory) => (
        <LiveMemoryRow key={memory.id} memory={memory} botName={bot.name} />
      ))}
      <p>Deleted memories can be restored from their chat receipt or this list.</p>
    </>
  );
}

function LiveMemoryRow({ memory, botName }: { memory: MemoryItem; botName: string }) {
  const state = useAppState();
  const store = useAppStore();
  const owner = memory.ownerBotId === null ? "All bots" : (state.bots.find((bot) => bot.id === memory.ownerBotId)?.name ?? botName);
  return (
    <div className={`item${memory.deleted ? " deleted" : ""}`} key={memory.id}>
      <small>
        {owner} · {memory.kind ?? "fact"}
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
        The selected service receives task content. tinyBot never falls back to another connection
        automatically.
      </p>
    </>
  );
}

function GatewayBodyLive({ connection }: { connection: ModelConnection }) {
  const store = useAppStore();
  const [gatewayId, setGatewayId] = useState(connection.config?.gatewayId ?? connection.gatewayId ?? "");
  const [modelId, setModelId] = useState(connection.config?.modelId ?? connection.model ?? "");
  const [result, setResult] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    setGatewayId(connection.config?.gatewayId ?? connection.gatewayId ?? "");
    setModelId(connection.config?.modelId ?? connection.model ?? "");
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

function ChatGptBodyLive({ connection }: { connection: ModelConnection }) {
  const store = useAppStore();
  const [showForm, setShowForm] = useState(connection.apiStatus !== "connected");
  const [accessToken, setAccessToken] = useState("");
  const [refreshToken, setRefreshToken] = useState("");
  const [accountId, setAccountId] = useState("");
  const [modelId, setModelId] = useState(connection.config?.modelId ?? connection.model ?? "");
  const [result, setResult] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    setShowForm(connection.apiStatus !== "connected");
  }, [connection.apiStatus]);

  async function save(): Promise<void> {
    if (!accessToken.trim()) {
      setResult("Enter the ChatGPT access token to connect.");
      return;
    }
    setBusy(true);
    const message = await store.saveChatGptConnection({
      accessToken,
      refreshToken,
      accountId,
      modelId,
    });
    setBusy(false);
    setResult(message);
    if (connection.apiStatus !== "connected") {
      setAccessToken("");
      setRefreshToken("");
    } else {
      setAccessToken("");
      setRefreshToken("");
    }
  }

  async function refresh(): Promise<void> {
    setBusy(true);
    const message = await store.refreshChatGptConnection();
    setBusy(false);
    setResult(message);
  }

  return (
    <>
      <div className="notice">
        <b>Unofficial connection</b>
        <br />
        Terms and availability can change at any time. Usage counts against your ChatGPT plan.
      </div>
      <p>
        Tokens are encrypted at rest in your Cloudflare account and never shown again. This remote
        setup falls outside OpenAI’s supported local sign-in route.
      </p>
      {connection.apiStatus === "expired" ? (
        <div className="notice">
          The ChatGPT connection expired. Reconnect with a new token to continue.
        </div>
      ) : null}
      {connection.apiStatus === "connected" && !showForm ? (
        <>
          <div className="item">
            <small>Status</small>
            <b>Connected · token hidden</b>
            {connection.config?.modelId ? <small>Model: {connection.config.modelId}</small> : null}
          </div>
          <Button className="pill wide" onPress={() => void refresh()} isDisabled={busy}>
            Refresh token
          </Button>
          <Button className="pill wide" onPress={() => setShowForm(true)}>
            Replace token
          </Button>
        </>
      ) : null}
      {showForm ? (
        <>
          <label>
            Access token
            <input
              type="password"
              aria-label="ChatGPT access token"
              autoComplete="off"
              value={accessToken}
              onChange={(event) => setAccessToken(event.target.value)}
            />
          </label>
          <label>
            Refresh token (optional)
            <input
              type="password"
              aria-label="ChatGPT refresh token"
              autoComplete="off"
              value={refreshToken}
              onChange={(event) => setRefreshToken(event.target.value)}
            />
          </label>
          <label>
            Account ID (optional)
            <input
              aria-label="ChatGPT account ID"
              autoComplete="off"
              value={accountId}
              onChange={(event) => setAccountId(event.target.value)}
            />
          </label>
          <label>
            Model ID
            <input
              aria-label="ChatGPT model ID"
              autoComplete="off"
              value={modelId}
              placeholder="gpt-5.6-luna"
              onChange={(event) => setModelId(event.target.value)}
            />
          </label>
          {result ? (
            <div className="notice" role="status">
              {result}
            </div>
          ) : null}
          <Button className="pill primary wide" onPress={() => void save()} isDisabled={busy}>
            {connection.apiStatus === "expired" ? "Reconnect ChatGPT" : "Connect ChatGPT"}
          </Button>
          {connection.apiStatus === "connected" ? (
            <Button className="pill wide" onPress={() => setShowForm(false)}>
              Cancel
            </Button>
          ) : null}
        </>
      ) : result ? (
        <div className="notice" role="status">
          {result}
        </div>
      ) : null}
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
          Set it outside tinyBot. Fill <code>CUSTOM_API_KEY</code> from a hidden prompt and run{" "}
          <code>pnpm run deploy -- --host hub.example.com</code>, or run{" "}
          <code>pnpm exec cf workers secrets update CUSTOM_API_KEY --worker tinybot-cloud</code>.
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
        <span className="tile">
          <Icon name={connectionId === "gateway" ? "model" : "link"} size={21} />
        </span>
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
  icon,
  title,
  sub,
  onPress,
}: {
  icon:
    | "memory"
    | "model"
    | "screen"
    | "theme"
    | "link"
    | "chat"
    | "plus"
    | "clock"
    | "note"
    | "up"
    | "bell";
  title: string;
  sub?: string;
  onPress: () => void;
}) {
  return (
    <button type="button" className="row" onClick={onPress}>
      <span className="tile">
        <Icon name={icon} size={21} />
      </span>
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
      {state.memoriesAvailable !== false ? (
        <SettingsRowLive
          icon="memory"
          title="Memory"
          sub={bot.autoMemory ? "Automatic memory on" : "Automatic memory off"}
          onPress={() => store.openScreen({ name: "memory" })}
        />
      ) : null}
      <SettingsRowLive
        icon="model"
        title="Model"
        sub={
          bot.modelSet === false || !model
            ? "No connection selected"
            : `${statusOf(model)}${model.model ? ` · ${model.model}` : ""}`
        }
        onPress={() => store.openScreen({ name: "model" })}
      />
      <SettingsRowLive
        icon="screen"
        title="Computers"
        sub={
          state.machinesAvailable === false
            ? "Unavailable on this server"
            : `${state.machines.length} paired computers`
        }
        onPress={() => store.openScreen({ name: "computers" })}
      />
      <SettingsRowLive
        icon="link"
        title="Connectors"
        sub={`${state.connectors?.length ?? 0} configured`}
        onPress={() => store.openScreen({ name: "connectors" })}
      />
      <SettingsRowLive
        icon="theme"
        title="Theme"
        sub={theme.label}
        onPress={() => store.openScreen({ name: "theme" })}
      />
      <SettingsRowLive
        icon="bell"
        title="Notifications"
        sub="Approval alerts on this device"
        onPress={() => store.openScreen({ name: "notifications" })}
      />
      <SettingsRowLive
        icon="clock"
        title="Routines"
        sub={`Scheduled tasks for ${bot.name}`}
        onPress={() => store.openScreen({ name: "routines", botId: bot.id })}
      />
      <SettingsRowLive
        icon="model"
        title="Usage"
        sub="Today, 7 days and 30 days of tokens"
        onPress={() => store.openScreen({ name: "usage" })}
      />
      <SettingsRowLive
        icon="up"
        title="Export data"
        sub="Download chats, memories, routines, notes and bot settings"
        onPress={() => store.openScreen({ name: "export" })}
      />
      <SettingsRowLive
        icon="chat"
        title="Chat"
        sub={`Rename or delete “${session.title}”`}
        onPress={() => store.openScreen({ name: "session" })}
      />
      <SettingsRowLive
        icon="link"
        title="Devices"
        sub="Invite a device, remove one, or sign out"
        onPress={() => store.openScreen({ name: "devices" })}
      />
      <SettingsRowLive
        icon="plus"
        title="New bot"
        sub="Create another bot with its own colour and model"
        onPress={() => store.openScreen({ name: "createBot" })}
      />
      <p>
        Open source · No tinyBot subscription. Your Cloudflare account stores your data. The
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
