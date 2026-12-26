import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { useAppState, useAppStore } from "@/lib/AppContext";
import { usePasskeyPromptOpen } from "@/lib/passkey-prompt";
import {
  accessHint,
  accessSummary,
  botHasNoComputer,
  canUseMachine,
  GROUPS,
  machineConnectionStatus,
  machineStatusText,
  machineToolSummary,
} from "@/lib/api";
import { getActiveBot, getActiveSession, getBot, getBotComputers } from "@/lib/store";
import { BotCard } from "../BotCard";
import { ChromeIcon, type ChromeIconName } from "../Art";
import { MachineStatus, MascotMoment, Stamp, UsageMarks } from "../BotBits";
import { Icon } from "../Icon";
import { buildPairingLink, formatPairingCode } from "@tinybots/protocol";
import { PasskeyLine } from "../ApprovalCard";
import { CopyButton } from "../CopyButton";
import { MachineUpdateLine, MachineUpdateSection } from "../MachineUpdate";

export function BotsSheetBody() {
  const state = useAppState();
  const store = useAppStore();
  const session = getActiveSession(state);
  return (
    <>
      <div className="sheetCards">
        {state.bots.map((bot) => (
          <BotCard key={bot.id} bot={bot} />
        ))}
      </div>
      <button
        type="button"
        className="row"
        onClick={() => store.openScreen({ name: "session" })}
      >
        <ChromeIcon name="chat" size={40} />
        <span className="grow">
          <b>Chat settings</b>
          <small>{session.title}</small>
        </span>
        <Icon name="right" size={17} />
      </button>
      {state.mode === "live" ? (
        <Button className="pill primary wide" onPress={() => store.openScreen({ name: "createBot" })}>
          <ChromeIcon name="plus" size={24} />
          New bot
        </Button>
      ) : null}
    </>
  );
}

export function ConnectionsScreen({ forBotId }: { forBotId?: string }) {
  const state = useAppState();
  const store = useAppStore();
  const bot = forBotId ? getBot(state, forBotId) : null;
  const list = bot ? getBotComputers(state, bot.id) : state.machines;
  const pinned = bot ? state.machines.find((machine) => machine.id === bot.pin) : undefined;
  const noComputer = bot ? botHasNoComputer(bot) : false;

  function openMachine(machineId: string): void {
    if (bot) store.openMachineFromBot(bot.id, machineId);
    else store.openMachineFromComputers(machineId);
  }

  if (state.mode === "live" && state.machinesAvailable === false) {
    return (
      <>
        <div className="notice" role="status">
          Computers are not available on this server yet. Update the Worker to enable paired
          computers.
        </div>
      </>
    );
  }

  return (
    <>
      <p>
        {bot
          ? noComputer
            ? `${bot.name} has no computer. Chat, memory and connectors still work.`
            : `${bot.name} can use several computers per task. A pin marks ${bot.name}’s preference; the bot may still use another allowed computer when a task needs it.`
          : "All bots can use paired computers by default. Each bot picks its preferred computer in its own list."}
      </p>
      {bot && noComputer ? (
        <div className="pinStatus">
          <Icon name="laptop" size={15} />
          <span>No computer for {bot.name}</span>
        </div>
      ) : bot && pinned ? (
        <div className="pinStatus">
          <Icon name="pin" size={15} />
          <span>
            Pinned for {bot.name}: <b>{pinned.name}</b>
          </span>
        </div>
      ) : null}

      {list.length === 0 && !bot ? (
        <MascotMoment
          family
          title="No computers paired yet."
          body="Install tinybots on a Mac and pair it with a one-time code. Your bots can then use it from any chat."
        />
      ) : null}

      {list.map((machine) => {
        const pinnedThis = bot ? !noComputer && bot.pin === machine.id : false;
        const status = machineStatusText(machine);
        return (
          <div className="connection" key={machine.id}>
            <div className="computerRow">
              <button
                type="button"
                className="row"
                aria-label={`${machine.name}, ${status}, ${machine.os}`}
                onClick={() => openMachine(machine.id)}
              >
                <ChromeIcon name="computers" size={38} />
                <span className="grow">
                  <b>{machine.name}</b>
                  <small className="computerMeta">
                    <MachineStatus machine={machine} />
                    <span className="computerOs">{machine.os}</span>
                  </small>
                  <MachineUpdateLine machine={machine} />
                  <UsageMarks machineId={machine.id} />
                </span>
              </button>
              {bot ? (
                <Button
                  className={`pill pin${pinnedThis ? " on" : ""}`}
                  aria-label={
                    pinnedThis
                      ? `Unpin ${machine.name} for ${bot.name}`
                      : `Pin ${machine.name} for ${bot.name}`
                  }
                  onPress={() => store.togglePin(bot.id, machine.id)}
                >
                  <Icon name="pin" size={16} />
                  <span>{pinnedThis ? "Pinned" : "Pin"}</span>
                </Button>
              ) : null}
            </div>
            <button
              type="button"
              className="accessLine"
              onClick={() => openMachine(machine.id)}
            >
              <Icon name="lock" size={15} />
              <span className="grow">{accessSummary(machine.botAccess, state.bots)}</span>
              <Icon name="right" size={15} />
            </button>
            <button
              type="button"
              className="tools"
              aria-label={`View ${machine.name} permissions`}
              onClick={() => openMachine(machine.id)}
            >
              <span className="grow">{machineToolSummary(machine)}</span>
              <Icon name="right" size={15} />
            </button>
          </div>
        );
      })}

      {bot && list.length === 0 && !noComputer ? (
        <div className="notice">{bot.name} has no computer access.</div>
      ) : null}

      {bot ? (
        <Button className="pill wide" onPress={() => store.openAppSettings("computers")}>
          All computers
          <Icon name="right" size={16} />
        </Button>
      ) : (
        <Button
          className="pill primary wide"
          onPress={() => store.openScreen({ name: "pair" })}
        >
          <ChromeIcon name="plus" size={24} />
          Add computer
        </Button>
      )}
    </>
  );
}

const TOOL_KEYS = ["screen", "folders", "commands", "agentCli"] as const;

// The four local tool groups share the liquid-chrome primary icon set; the
// local coding CLIs are one AI Agents group.
const TOOL_CHROME: readonly ChromeIconName[] = ["screen", "files", "commands", "ai-agents"];

function toolBadge(
  machine: { tools: Record<(typeof TOOL_KEYS)[number], boolean>; agentNames?: string[] },
  index: number,
): string {
  const key = TOOL_KEYS[index]!;
  if (!machine.tools[key]) return "Off";
  if (index === 3) {
    const names = machine.agentNames ?? [];
    if (names.length === 1) return names[0]!;
    if (names.length === 2) return names.join(" · ");
    if (names.length > 2) return `${names.length} on`;
    return "On";
  }
  return "On";
}

export function MachineDetailScreen({ machineId }: { machineId: string }) {
  const state = useAppState();
  const store = useAppStore();
  const machine = state.machines.find((candidate) => candidate.id === machineId);
  const bot = getActiveBot(state);
  const [name, setName] = useState(machine?.name ?? "");
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    setName(machine?.name ?? "");
  }, [machine?.id, machine?.name]);

  if (!machine) return <p>Computer not found.</p>;
  const allowed = canUseMachine(machine, bot.id);
  const live = state.mode === "live";

  async function rename(): Promise<void> {
    if (!machine) return;
    setBusy(true);
    const error = await store.renameMachine(machine.id, name);
    setBusy(false);
    setMessage(error ?? "Computer renamed.");
  }

  async function remove(): Promise<void> {
    if (!machine) return;
    setBusy(true);
    try {
      const ok = await store.removeMachine(machine.id);
      setBusy(false);
      if (ok) store.closeModal();
      else setMessage("Could not remove this computer.");
    } catch (error) {
      setBusy(false);
      setMessage(error instanceof Error ? error.message : "Could not remove this computer.");
    }
  }

  return (
    <>
      {state.modalNotice ? (
        <div className="notice" role="status">
          {state.modalNotice}
        </div>
      ) : null}
      <div className="machineDetailMeta">
        <MachineStatus machine={machine} />
        <span>
          {machine.os} · {machine.id}
        </span>
      </div>
      <UsageMarks machineId={machine.id} />
      <MachineUpdateSection machine={machine} />
      {!live ? (
        allowed ? (
          <button
            type="button"
            className="row"
            onClick={() => store.openScreen({ name: "machineNotes", machineId: machine.id })}
          >
            <ChromeIcon name="notes" size={38} />
            <span className="grow">
              <b>Machine notes</b>
              <small>Shared with agents that can use {machine.name}</small>
            </span>
            <Icon name="right" size={17} />
          </button>
        ) : (
          <p>Unavailable to {bot.name}</p>
        )
      ) : null}
      {!live ? (
        <button
          type="button"
          className="row"
          onClick={() => store.openScreen({ name: "manageAccess", machineId: machine.id })}
        >
          <ChromeIcon name="permissions" size={38} />
          <span className="grow">
            <b>Manage agent access</b>
            <small>{accessSummary(machine.botAccess, state.bots)}</small>
          </span>
          <Icon name="right" size={17} />
        </button>
      ) : (
        <>
          <div className="item">
            <small>Agent access</small>
            <b>{accessSummary(machine.botAccess, state.bots)}</b>
          </div>
          <label>
            Computer name
            <input
              aria-label="Computer name"
              value={name}
              maxLength={16}
              onChange={(event) => setName(event.target.value)}
            />
          </label>
          {message ? (
            <p role="status">{message}</p>
          ) : null}
          <Button className="pill wide" onPress={() => void rename()} isDisabled={busy}>
            Save name
          </Button>
          <Button className="pill wide danger" onPress={() => void remove()} isDisabled={busy}>
            Remove computer
          </Button>
        </>
      )}

      <h3 className="categoryHead">
        <ChromeIcon name="permissions" size={44} />
        Local permissions
      </h3>
      <p>
        Read-only here. Change the local rules only in the tinybots desktop app on {machine.name}.
        Files and Commands start on; Screen and AI Agents start off.
      </p>
      <div className="list">
        {GROUPS.map((group, index) => {
          const badge = toolBadge(machine, index);
          const on = machine.tools[TOOL_KEYS[index]!];
          return (
            <div className="row" key={group}>
              <ChromeIcon name={TOOL_CHROME[index]!} size={38} />
              <b className="grow">{group}</b>
              <span className={`badge${on ? " on" : ""}`}>{badge}</span>
            </div>
          );
        })}
      </div>
      <p>
        {machineConnectionStatus(machine) === "connected"
          ? "Derived from tools reported by the desktop app."
          : machineConnectionStatus(machine) === "disconnected"
            ? "Showing the last reported tools. Nothing is queued while this computer is not connected."
            : "Checking the live connection. Tools shown are the last reported ones."}{" "}
        Denied folders, denied commands and local rules stay on this computer.
      </p>
    </>
  );
}

export function MachineNotesScreen({ machineId }: { machineId: string }) {
  const state = useAppState();
  const store = useAppStore();
  const machine = state.machines.find((candidate) => candidate.id === machineId);
  const bot = getActiveBot(state);
  const [text, setText] = useState("");
  const [error, setError] = useState("");

  if (!machine) return null;
  if (!canUseMachine(machine, bot.id)) return <p>Unavailable to {bot.name}</p>;

  function submit(): void {
    if (!machine) return;
    const result = store.addMachineNote(machine.id, text);
    if (result) {
      setError(result);
    } else {
      setError("");
      setText("");
    }
  }

  return (
    <>
      <h3>{machine.name}</h3>
      <p>
        Agents with access to this computer can read and add notes here. Keep credentials out of
        notes.
      </p>
      {machine.notes.length === 0 ? (
        <MascotMoment
          bot={bot}
          title="No notes yet."
          body={`Notes help ${bot.name} remember what this computer is for.`}
        />
      ) : null}
      {machine.notes.map((note) => {
        const author = state.bots.find((candidate) => candidate.id === note.authorBotId);
        return (
          <div className="item" key={note.id}>
            <div className="author">
              {author ? (
                <span className="authorStamp">
                  <Stamp bot={author} size={14} />
                </span>
              ) : null}
              <b>{author?.name ?? note.authorBotId}</b>
              {note.example ? <small>Example</small> : null}
            </div>
            {note.text}
          </div>
        );
      })}
      <label className="newNote">
        New note as {bot.name}
        <textarea
          id="note"
          maxLength={300}
          placeholder="What’s on this computer?"
          value={text}
          onChange={(event) => setText(event.target.value)}
        />
      </label>
      {error ? (
        <p id="error" role="alert">
          {error}
        </p>
      ) : null}
      <Button className="pill primary wide" onPress={submit}>
        Add note
      </Button>
    </>
  );
}

export function ManageAccessScreen({ machineId }: { machineId: string }) {
  const state = useAppState();
  const store = useAppStore();
  const machine = state.machines.find((candidate) => candidate.id === machineId);
  const [selected, setSelected] = useState<Set<string>>(() => {
    if (!machine) return new Set();
    return new Set(
      state.bots.filter((bot) => canUseMachine(machine, bot.id)).map((bot) => bot.id),
    );
  });

  if (!machine) return null;

  const access =
    selected.size === state.bots.length
      ? null
      : state.bots.filter((bot) => selected.has(bot.id)).map((bot) => bot.id);

  function toggle(botId: string): void {
    setSelected((previous) => {
      const next = new Set(previous);
      if (next.has(botId)) next.delete(botId);
      else next.add(botId);
      return next;
    });
  }

  return (
    <>
      <p>{machine.name} · Selecting everyone includes future agents.</p>
      <h3 className="categoryHead">
        <ChromeIcon name="ai-agents" size={36} />
        Allowed agents
      </h3>
      <p id="accessHint" role="status">
        {accessHint(access)}
      </p>
      <div className="checkboxGrid">
        {state.bots.map((bot) => (
          <label className="row" key={bot.id}>
            <input
              type="checkbox"
              name="agent"
              value={bot.id}
              checked={selected.has(bot.id)}
              onChange={() => toggle(bot.id)}
            />
            {bot.name}
          </label>
        ))}
      </div>
      <p>
        Removing access clears that agent’s pin and ends access to machine notes. Local tool
        permissions stay unchanged.
      </p>
      {state.sessions.some((session) => session.run?.machines.includes(machine.id)) ? (
        <p>
          Removing access stops that agent’s work here. The task continues on any remaining
          computers.
        </p>
      ) : null}
      <Button
        className="pill primary wide"
        onPress={() => store.saveMachineAccess(machine.id, access)}
      >
        Save access
      </Button>
    </>
  );
}

export function PairScreen() {
  const state = useAppState();
  const store = useAppStore();
  const promptOpen = usePasskeyPromptOpen();
  const pairing = state.pairing;
  const live = state.mode === "live";
  const [currentTime, setCurrentTime] = useState(() => Date.now());
  const hubAddress =
    typeof window !== "undefined" && window.location?.origin ? window.location.origin : "";

  useEffect(() => {
    if (!live) return;
    const timer = window.setInterval(() => setCurrentTime(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [live]);

  useEffect(() => {
    if (!live || state.machinesAvailable === false) return;
    const timer = window.setInterval(() => store.loadMachines(), 2500);
    return () => window.clearInterval(timer);
  }, [live, state.machinesAvailable, store]);

  if (live && state.machinesAvailable === false) {
    return (
      <div className="notice" role="status">
        Computers are not available on this server yet.
      </div>
    );
  }

  const pairingLink = pairing ? buildPairingLink(hubAddress, pairing.code) : "";

  if (live) {
    if (pairing?.connectedMachine) {
      const connected = pairing.connectedMachine;
      return (
        <>
          <div className="notice pairConnected" role="status" aria-live="polite">
            <b>
              <Icon name="check" size={17} />
              {connected.name} is connected.
            </b>
            <p>tinybots is paired and online. Your bots can now use this computer.</p>
          </div>
          <Button
            className="pill primary wide"
            onPress={() => store.openMachineFromComputers(connected.id)}
          >
            Open {connected.name}
          </Button>
          <Button className="pill wide" onPress={() => store.closeModal()}>
            Done
          </Button>
        </>
      );
    }

    const remainingMs = pairing ? pairing.expiresAt - currentTime : 0;
    const remaining = Math.min(600, Math.max(0, Math.ceil(remainingMs / 1000)));
    const minutes = Math.floor(remaining / 60);
    const seconds = String(remaining % 60).padStart(2, "0");
    const hasCode = pairing !== null;
    const expired = hasCode && remaining <= 0;
    const busy = state.pairingBusy === true;

    return (
      <>
        <p>
          Install tinybots on the new computer. Open its tray menu, choose Pair, and paste this
          pairing link. It carries the Hub address and a one-time code valid for 10 minutes.
        </p>
        {hasCode && !expired ? (
          <div className="item inviteItem pairLinkItem">
            <small>Pairing link</small>
            <div className="hubAddressField">
              <code>{pairingLink}</code>
              <CopyButton
                text={pairingLink}
                label="Copy pairing link"
                iconOnly
                className="copyIconButton"
              />
            </div>
            <small className="pairLinkExpiry">
              {`Valid for ${minutes}:${seconds} · Code ${formatPairingCode(pairing.code)}`}
            </small>
          </div>
        ) : null}
        {expired ? (
          <div className="item inviteItem pairLinkItem">
            <small className="pairLinkExpiry">Code expired</small>
          </div>
        ) : null}
        {pairing?.pendingMachine ? (
          <p className="pairWaiting" role="status">
            Paired with {pairing.pendingMachine.name}. Waiting for it to connect…
          </p>
        ) : null}
        {!hasCode || expired ? (
          <>
            <Button
              className="pill primary wide"
              onPress={() => store.startPairing()}
              isDisabled={busy}
            >
              {busy
                ? promptOpen
                  ? "Waiting for your passkey…"
                  : "Creating code…"
                : expired
                  ? "Get a new code"
                  : "Show pairing code"}
            </Button>
            <PasskeyLine hideWhenOpen />
          </>
        ) : null}
        <p>The new computer appears in Computers after it connects.</p>
      </>
    );
  }

  return (
    <>
      <p>
        Install tinybots on the new computer. In its tray menu, choose Pair and paste this pairing
        link. It carries the Hub address and a one-time code.
      </p>
      <div className="item inviteItem pairLinkItem">
        <small>Pairing link</small>
        <div className="hubAddressField">
          <code>{pairingLink || "Creating a pairing link…"}</code>
          {pairing && pairingLink ? (
            <CopyButton
              text={pairingLink}
              label="Copy pairing link"
              iconOnly
              className="copyIconButton"
            />
          ) : null}
        </div>
        <small className="pairLinkExpiry">Valid for 10 minutes</small>
      </div>
      <p>This demo simulates pasting the pairing link in the desktop app on a new Mac.</p>
      <Button
        className="pill primary wide"
        onPress={() => {
          if (!pairing) store.startPairing();
          else store.simulateCodeEntry();
        }}
      >
        Simulate code entry
      </Button>
    </>
  );
}

export function ApprovalScreen() {
  const state = useAppState();
  const store = useAppStore();
  const [shortName, setShortName] = useState(`mac${Math.max(0, state.machines.length - 1)}`);
  const [selected, setSelected] = useState<Set<string>>(
    () => new Set(state.bots.map((bot) => bot.id)),
  );
  const [error, setError] = useState("");

  const access =
    selected.size === state.bots.length
      ? null
      : state.bots.filter((bot) => selected.has(bot.id)).map((bot) => bot.id);

  function toggle(botId: string): void {
    setSelected((previous) => {
      const next = new Set(previous);
      if (next.has(botId)) next.delete(botId);
      else next.add(botId);
      return next;
    });
  }

  return (
    <>
      <p>Pending · macOS desktop app</p>
      <label>
        Short name
        <input
          id="shortname"
          value={shortName}
          maxLength={16}
          onChange={(event) => setShortName(event.target.value)}
        />
      </label>
      <p>Start with a lowercase letter. Use up to 16 lowercase letters, numbers or hyphens.</p>
      <h3 className="categoryHead">
        <ChromeIcon name="ai-agents" size={36} />
        Allowed agents
      </h3>
      <p id="accessHint" role="status">
        {accessHint(access)}
      </p>
      <div className="checkboxGrid">
        {state.bots.map((bot) => (
          <label className="row" key={bot.id}>
            <input
              type="checkbox"
              name="agent"
              value={bot.id}
              checked={selected.has(bot.id)}
              onChange={() => toggle(bot.id)}
            />
            {bot.name}
          </label>
        ))}
      </div>
      <p>
        All four tool groups stay off until you enable them in the tinybots desktop app on this Mac.
      </p>
      {error ? (
        <p id="error" role="alert">
          {error}
        </p>
      ) : null}
      <Button
        className="pill primary wide"
        onPress={() => {
          const result = store.approveComputer(shortName, access);
          setError(result ?? "");
        }}
      >
        Approve computer
      </Button>
    </>
  );
}
