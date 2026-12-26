import { useEffect, useState } from "react";
import {
  DEFAULT_BOT_PERSONALITY,
  MAX_BOT_PERSONALITY_CHARS,
  MAX_BOT_SOUL_CHARS,
  defaultBotSoul,
} from "@tinybots/protocol";
import { Button } from "@/components/ui/button";
import { useAppState, useAppStore } from "@/lib/AppContext";
import {
  botHasNoComputer,
  CLOUD_CONNECTION_IDS,
  canUseMachine,
  computersForBot,
  hasCliAccess,
  machineToolSummary,
  modelLabelForBot,
  statusOf,
  type Bot,
  type BotSettingsPage,
  type CloudConnectionId,
  type MemoryItem,
  type ModelConnection,
} from "@/lib/api";
import { avatarForTheme, getBotTheme } from "@/lib/theme";
import { cn } from "@/lib/utils";
import { ChromeIcon, type ChromeIconName } from "../Art";
import { BotActor } from "../BotActor";
import { MachineStatus } from "../BotBits";
import { Icon } from "../Icon";
import { LineupBotPicker } from "../LineupBotPicker";
import { RoutinesScreen } from "../screens/RoutinesScreens";
import { MemoryRow, isGlobalMemory } from "./SharedMemoryScreen";

export const BOT_SETTINGS_PAGES: ReadonlyArray<{
  page: BotSettingsPage;
  label: string;
  icon: ChromeIconName;
}> = [
  { page: "identity", label: "Identity", icon: "chat" },
  { page: "model", label: "Model", icon: "model" },
  { page: "memory", label: "Memory", icon: "memory" },
  { page: "access", label: "Access", icon: "permissions" },
  { page: "routines", label: "Routines", icon: "routines" },
  { page: "limits", label: "Run limits", icon: "usage" },
];

export function botSettingsPageLabel(page: BotSettingsPage): string {
  return BOT_SETTINGS_PAGES.find((item) => item.page === page)?.label ?? "Identity";
}

type MemoryKind = "preference" | "fact" | "convention";
const MEMORY_KINDS: readonly MemoryKind[] = ["preference", "fact", "convention"];
const POLICIES: ReadonlyArray<{ value: string; label: string }> = [
  { value: "off", label: "Off" },
  { value: "ask", label: "Ask" },
  { value: "allow", label: "Allow" },
];

/** Limits text by Unicode code points, matching the server and the counter. */
function clampCodePoints(value: string, max: number): string {
  const chars = [...value];
  return chars.length > max ? chars.slice(0, max).join("") : value;
}

function connectionUsable(connection: ModelConnection): boolean {
  return (
    connection.apiStatus === "ready" ||
    connection.apiStatus === "connected" ||
    connection.apiStatus === "key_stored" ||
    (!connection.apiStatus &&
      connection.state !== "off" &&
      connection.state !== "settings")
  );
}

function currentModel(connection: ModelConnection): string {
  return connection.model ?? connection.config?.modelId ?? "Default model";
}

function IdentityPage({ bot }: { bot: Bot }) {
  const store = useAppStore();
  const [name, setName] = useState(bot.name);
  const [personality, setPersonality] = useState(bot.personality);
  const [soul, setSoul] = useState(bot.soul);
  /** The soul this draft started from. */
  const [base, setBase] = useState({ botId: bot.id, soul: bot.soul, version: bot.soulVersion });
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    setName(bot.name);
    setPersonality(bot.personality);
    setMessage("");
  }, [bot.id, bot.name, bot.personality]);

  const stale =
    base.botId === bot.id &&
    base.soul !== bot.soul &&
    soul !== base.soul &&
    soul.trim() !== bot.soul;

  function loadSoul(): void {
    setSoul(bot.soul);
    setBase({ botId: bot.id, soul: bot.soul, version: bot.soulVersion });
  }

  // A newer soul replaces the text here, unless the owner is in the middle of an edit.
  useEffect(() => {
    if (!stale) loadSoul();
  }, [bot.id, bot.soul, bot.soulVersion]);

  async function save(): Promise<void> {
    if (!soul.trim()) {
      setMessage("Write a soul first.");
      return;
    }
    if (stale) return;
    setBusy(true);
    const nextName = name.trim();
    // The soul goes first: renaming can change a default soul, and so its version.
    const saved = await Promise.resolve(
      store.saveSoul(bot.id, { personality, soul, soulVersion: base.version }),
    );
    if (saved && nextName && nextName !== bot.name) {
      const renamed = await Promise.resolve(store.renameBot(bot.id, nextName));
      if (!renamed) {
        setBusy(false);
        setMessage("Enter a name to save.");
        return;
      }
    }
    setBusy(false);
    setMessage(saved ? "Identity saved." : "Could not save the soul. Check the length limits.");
  }

  async function resetSoul(): Promise<void> {
    setBusy(true);
    const saved = await Promise.resolve(
      store.saveSoul(bot.id, {
        personality: DEFAULT_BOT_PERSONALITY,
        soul: defaultBotSoul(bot.name),
        soulVersion: bot.soulVersion,
      }),
    );
    setBusy(false);
    if (!saved) {
      setMessage("Could not restore the default soul.");
      return;
    }
    setPersonality(DEFAULT_BOT_PERSONALITY);
    setMessage("Default soul restored.");
  }

  const personalityCount = [...personality].length;
  const soulCount = [...soul].length;

  return (
    <div className="botPage">
      <div className="botPagePreview">
        <BotActor
          botId={getBotTheme(bot.theme).id}
          mode="idle"
          className="botPagePreviewActor"
        />
        <div className="grow">
          <b>{name.trim() || bot.name}</b>
          <small>{personality.trim() || "Assistant"}</small>
          <span className="botPageChip">{getBotTheme(bot.theme).label}</span>
        </div>
      </div>

      <label className="botPageField">
        <span>Bot name</span>
        <input
          aria-label="Bot name"
          maxLength={60}
          value={name}
          onChange={(event) => setName(event.target.value)}
        />
      </label>

      <label className="botPageField">
        <span>Personality</span>
        <input
          aria-label="Bot personality"
          maxLength={MAX_BOT_PERSONALITY_CHARS}
          placeholder="A few words about how this bot feels"
          value={personality}
          onChange={(event) =>
            setPersonality(clampCodePoints(event.target.value, MAX_BOT_PERSONALITY_CHARS))
          }
        />
        <small className="botPageCount">
          {personalityCount} / {MAX_BOT_PERSONALITY_CHARS}
        </small>
      </label>

      <div className="botPageSection">Plush &amp; accent</div>
      <LineupBotPicker
        value={bot.theme}
        onChange={(theme) => store.setTheme(bot.id, theme)}
        ariaLabel={`Theme for ${bot.name}`}
      />

      <label className="botPageField">
        <span>Soul instructions</span>
        <textarea
          aria-label="Soul instructions"
          rows={4}
          placeholder={defaultBotSoul(bot.name)}
          value={soul}
          onChange={(event) =>
            setSoul(clampCodePoints(event.target.value, MAX_BOT_SOUL_CHARS))
          }
        />
        <small className="botPageCount">
          {soulCount} / {MAX_BOT_SOUL_CHARS}
        </small>
      </label>

      {stale ? (
        <div className="botPageStatus" role="status">
          The soul changed while you were writing. Your text is still here, but saving it would undo
          that change.{" "}
          <Button className="pill" onPress={loadSoul}>
            Show the new soul
          </Button>
        </div>
      ) : null}
      {message ? (
        <p className="botPageStatus" role="status">
          {message}
        </p>
      ) : null}
      <div className="botPageActions">
        <Button
          className="pill primary"
          onPress={() => void save()}
          isDisabled={busy || stale || !soul.trim()}
        >
          Save changes
        </Button>
        <Button className="pill" onPress={() => void resetSoul()} isDisabled={busy}>
          Use default soul
        </Button>
      </div>
    </div>
  );
}

function ModelPage({ bot }: { bot: Bot }) {
  const state = useAppState();
  const store = useAppStore();
  const cliComputers = state.machines.filter(
    (machine) => canUseMachine(machine, bot.id) && machine.online && hasCliAccess(machine),
  );

  function pick(id: CloudConnectionId, usable: boolean): void {
    if (usable) {
      store.selectModel(bot.id, id);
      return;
    }
    store.openAppSettings("providers");
  }

  return (
    <div className="botPage">
      <div className="botPageCurrent">
        <ChromeIcon name="model" size={30} />
        <div className="grow">
          <b>{modelLabelForBot(bot, state.cloud)}</b>
          <small>{bot.name} uses this connection for every chat</small>
        </div>
      </div>

      <div className="botPageList" aria-label={`Connections for ${bot.name}`}>
        {CLOUD_CONNECTION_IDS.map((id) => {
          const connection = state.cloud[id];
          const unavailable = id === "gateway" && state.aiGateway?.available === false;
          const usable = connectionUsable(connection) && !unavailable;
          const selected = bot.modelSet !== false && bot.model === id;
          return (
            <div
              className={cn("botPageRow", selected && "active")}
              key={id}
              data-testid={`bot-model-${id}`}
            >
              <button
                type="button"
                className="botPagePick"
                aria-pressed={selected}
                aria-label={`Use ${connection.name} for ${bot.name}`}
                disabled={unavailable}
                aria-disabled={unavailable}
                onClick={() => pick(id, usable)}
              >
                <span className={cn("botPageTick", selected && "on")}>
                  {selected ? <Icon name="check" size={15} /> : null}
                </span>
                <span className="grow">
                  <b>{connection.name}</b>
                  <small>
                    {unavailable
                      ? state.aiGateway?.notice ??
                        "Cloudflare AI Gateway needs the Worker AI binding. Configure an AI binding in Cloudflare."
                      : usable
                        ? `${statusOf(connection)} · ${currentModel(connection)}`
                        : statusOf(connection)}
                  </small>
                </span>
                {usable ? null : <Icon name="right" size={16} />}
              </button>
            </div>
          );
        })}
      </div>

      {cliComputers.length > 0 ? (
        <button
          type="button"
          className="botPageSwitchRow"
          role="switch"
          aria-checked={bot.delegateToCodex}
          aria-label="Delegate to Codex"
          onClick={() => store.setDelegateToCodex(bot.id, !bot.delegateToCodex)}
        >
          <span className="grow">
            <b>Delegate to Codex</b>
            <small>On {cliComputers.map((machine) => machine.name).join(", ")}</small>
          </span>
          <span className="switch" aria-hidden="true" />
        </button>
      ) : null}

      <div className="botPageActions">
        <Button className="pill" onPress={() => store.openAppSettings("providers")}>
          <ChromeIcon name="connectors" size={24} />
          Manage connections
        </Button>
      </div>
    </div>
  );
}

function BotMemoryPage({ bot }: { bot: Bot }) {
  const state = useAppState();
  const store = useAppStore();
  const [text, setText] = useState("");
  const [kind, setKind] = useState<MemoryKind>("fact");
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    store.loadMemories(bot.id);
  }, [bot.id, store]);

  const own = state.memories
    .filter(
      (memory: MemoryItem) =>
        !isGlobalMemory(memory) && memory.ownerBotId === bot.id,
    )
    .slice()
    .sort((a, b) => a.createdAt - b.createdAt);
  const inherited = state.memories
    .filter((memory) => isGlobalMemory(memory) && !memory.deleted)
    .slice()
    .sort((a, b) => a.createdAt - b.createdAt);

  async function add(): Promise<void> {
    if (!text.trim()) return;
    setBusy(true);
    const failure = await Promise.resolve(
      store.addMemory({ text, kind, scope: "bot", botId: bot.id }),
    );
    setBusy(false);
    if (failure) {
      setMessage(failure);
      return;
    }
    setText("");
    setMessage("Memory saved.");
  }

  if (state.memoriesAvailable === false) {
    return (
      <div className="botPage">
        <p className="botsEmpty">Memory is not available on this server yet.</p>
      </div>
    );
  }

  return (
    <div className="botPage">
      <button
        type="button"
        className="botPageSwitchRow"
        role="switch"
        aria-checked={bot.autoMemory}
        aria-label="Automatic memory"
        onClick={() => store.setAutoMemory(bot.id, !bot.autoMemory)}
      >
        <span className="grow">
          <b>Automatic memory</b>
          <small>Save useful details for {bot.name}.</small>
        </span>
        <span className="switch" aria-hidden="true" />
      </button>

      <div className="botPageCard">
        <label className="botPageField">
          <span>Memory</span>
          <textarea
            aria-label="New memory"
            rows={2}
            maxLength={300}
            placeholder="One short sentence"
            value={text}
            onChange={(event) => setText(event.target.value)}
          />
        </label>
        <div className="botPageCardRow">
          <div className="choices" role="group" aria-label="Memory kind">
            {MEMORY_KINDS.map((option) => (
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
          <span className="botPageChip">Only {bot.name}</span>
          <Button
            className="pill primary small"
            onPress={() => void add()}
            isDisabled={busy || !text.trim()}
          >
            Save memory
          </Button>
        </div>
        {message ? (
          <p className="botPageStatus" role="status">
            {message}
          </p>
        ) : null}
      </div>

      <h3 className="botPageTitle">
        Memories for {bot.name} <small>{own.filter((memory) => !memory.deleted).length}</small>
      </h3>
      {own.length === 0 ? (
        <p className="botsEmpty">No saved memories yet.</p>
      ) : (
        <ul className="sharedMemoryList" aria-label={`Memories for ${bot.name}`}>
          {own.map((memory) => (
            <MemoryRow key={memory.id} memory={memory} scopeLabel={`Only ${bot.name}`} />
          ))}
        </ul>
      )}

      <h3 className="botPageTitle">
        Shared with all bots <small>Read-only</small>
      </h3>
      {inherited.length === 0 ? (
        <p className="botsEmpty">No shared memories yet.</p>
      ) : (
        <ul className="sharedMemoryList" aria-label="Inherited shared memories">
          {inherited.map((memory) => (
            <li className="sharedMemoryRow readOnly" key={memory.id}>
              <div className="sharedMemoryMeta">
                <span className="sharedMemoryKind">{memory.kind ?? "fact"}</span>
                <span className="sharedMemoryScope">All bots</span>
              </div>
              <b className="sharedMemoryText">{memory.text}</b>
            </li>
          ))}
        </ul>
      )}

      <div className="botPageActions">
        <Button className="pill" onPress={() => store.openBots("shared")}>
          <ChromeIcon name="memory" size={24} />
          Shared memory
        </Button>
      </div>
    </div>
  );
}

function AccessPage({ bot }: { bot: Bot }) {
  const state = useAppState();
  const store = useAppStore();
  const computers = computersForBot(state.machines, state.bots, bot.id);
  const pinned = state.machines.find((machine) => machine.id === bot.pin);
  const noComputer = botHasNoComputer(bot);
  const connectors = state.connectors ?? [];
  const [pendingKeys, setPendingKeys] = useState<ReadonlySet<string>>(() => new Set());
  const [passkeyKeys, setPasskeyKeys] = useState<ReadonlySet<string>>(() => new Set());

  async function toggleConnector(connectorId: string, enabled: boolean): Promise<void> {
    const key = `conn:${connectorId}`;
    if (pendingKeys.has(key)) return;
    setPendingKeys((prev) => new Set(prev).add(key));
    if (enabled) setPasskeyKeys((prev) => new Set(prev).add(key));
    try {
      await store.setConnectorBotEnabled(connectorId, bot.id, enabled);
    } finally {
      setPendingKeys((prev) => {
        const next = new Set(prev);
        next.delete(key);
        return next;
      });
      if (enabled) {
        setPasskeyKeys((prev) => {
          const next = new Set(prev);
          next.delete(key);
          return next;
        });
      }
    }
  }

  async function changeToolPolicy(
    connectorId: string,
    toolName: string,
    policy: string,
  ): Promise<void> {
    const key = `tool:${connectorId}:${toolName}`;
    if (pendingKeys.has(key)) return;
    const widens = policy === "allow";
    setPendingKeys((prev) => new Set(prev).add(key));
    if (widens) setPasskeyKeys((prev) => new Set(prev).add(key));
    try {
      await store.setConnectorToolPolicy(connectorId, bot.id, toolName, policy);
    } finally {
      setPendingKeys((prev) => {
        const next = new Set(prev);
        next.delete(key);
        return next;
      });
      if (widens) {
        setPasskeyKeys((prev) => {
          const next = new Set(prev);
          next.delete(key);
          return next;
        });
      }
    }
  }

  return (
    <div className="botPage">
      <h3 className="botPageTitle">Computers</h3>
      <div className="botPageCurrent">
        <Icon name={noComputer ? "laptop" : "pin"} size={16} />
        <span className="grow">
          {noComputer
            ? "No computer"
            : pinned
              ? `Pinned to ${pinned.name}`
              : `${bot.name} chooses per task`}
        </span>
        {noComputer ? (
          <button
            type="button"
            className="botPageLink"
            aria-label={`Let ${bot.name} choose a computer`}
            onClick={() => store.chooseComputer(bot.id, { kind: "auto" })}
          >
            Let {bot.name} choose
          </button>
        ) : pinned ? (
          <button
            type="button"
            className="botPageLink"
            aria-label={`Let ${bot.name} choose a computer`}
            onClick={() => store.chooseComputer(bot.id, { kind: "auto" })}
          >
            Let {bot.name} choose
          </button>
        ) : (
          <button
            type="button"
            className="botPageLink"
            aria-label={`Use no computer for ${bot.name}`}
            onClick={() => store.chooseComputer(bot.id, { kind: "none" })}
          >
            No computer
          </button>
        )}
      </div>
      {computers.length === 0 ? (
        <p className="botsEmpty">No computers yet.</p>
      ) : (
        <div className="botPageList" aria-label={`Allowed computers for ${bot.name}`}>
          {computers.map((machine) => {
            const isPinned = bot.pin === machine.id;
            return (
              <div
                className="botPageRow"
                key={machine.id}
                data-testid={`bot-computer-${machine.id}`}
              >
                <ChromeIcon name="computers" size={30} />
                <div className="grow">
                  <b>{machine.name}</b>
                  <small className="botPageStatusLine">
                    <MachineStatus machine={machine} />
                    <span>{machineToolSummary(machine)}</span>
                  </small>
                </div>
                <button
                  type="button"
                  className={cn("botPagePin", isPinned && "on")}
                  aria-pressed={isPinned}
                  aria-label={`${isPinned ? "Unpin" : "Pin"} ${machine.name} for ${bot.name}`}
                  onClick={() => store.togglePin(bot.id, machine.id)}
                >
                  <Icon name="pin" size={15} />
                  {isPinned ? "Pinned" : "Pin"}
                </button>
              </div>
            );
          })}
        </div>
      )}

      <h3 className="botPageTitle">Connectors</h3>
      {connectors.length === 0 ? (
        <p className="botsEmpty">No connectors yet.</p>
      ) : (
        connectors.map((connector) => {
          const setting = connector.bots.find((entry) => entry.botId === bot.id);
          const enabled = setting?.enabled ?? false;
          const connectorKey = `conn:${connector.id}`;
          const connectorWaiting = pendingKeys.has(connectorKey);
          const connectorWaitingPasskey = passkeyKeys.has(connectorKey);
          return (
            <div
              className="botPageCard"
              key={connector.id}
              data-testid={`bot-connector-${connector.id}`}
            >
              <div className="botPageRow flat">
                <ChromeIcon name="connectors" size={30} />
                <div className="grow">
                  <b>{connector.name}</b>
                  <small>
                    {connectorWaitingPasskey
                      ? "Waiting for your passkey…"
                      : `${enabled ? "On" : "Off"} · ${connector.tools.length} tools`}
                  </small>
                </div>
                <button
                  type="button"
                  className="botPageSwitch"
                  role="switch"
                  aria-checked={enabled}
                  aria-label={`${connector.name} for ${bot.name}`}
                  disabled={connectorWaiting}
                  onClick={() => void toggleConnector(connector.id, !enabled)}
                >
                  <span className="switch" aria-hidden="true" />
                </button>
              </div>
              {enabled
                ? connector.tools.map((tool) => {
                    const policy = setting?.tools[tool.name] ?? "ask";
                    const toolKey = `tool:${connector.id}:${tool.name}`;
                    const toolWaiting = pendingKeys.has(toolKey);
                    const toolWaitingPasskey = passkeyKeys.has(toolKey);
                    return (
                      <div className="botPageTool" key={tool.name}>
                        <span className="grow">
                          <b>{tool.name}</b>
                          <small>
                            {toolWaitingPasskey
                              ? "Waiting for your passkey…"
                              : tool.readonly
                                ? "Read-only"
                                : "Write"}
                          </small>
                        </span>
                        <div
                          className="choices"
                          role="group"
                          aria-label={`${tool.name} policy for ${bot.name}`}
                        >
                          {POLICIES.map((option) => (
                            <button
                              type="button"
                              key={option.value}
                              className={`pill${policy === option.value ? " primary" : ""}`}
                              aria-pressed={policy === option.value}
                              disabled={toolWaiting}
                              onClick={() =>
                                void changeToolPolicy(connector.id, tool.name, option.value)
                              }
                            >
                              {option.label}
                            </button>
                          ))}
                        </div>
                      </div>
                    );
                  })
                : null}
            </div>
          );
        })
      )}

      <div className="botPageActions">
        <Button className="pill" onPress={() => store.openAppSettings("computers")}>
          <ChromeIcon name="computers" size={24} />
          Manage computers
        </Button>
        <Button className="pill" onPress={() => store.openAppSettings("connectors")}>
          <ChromeIcon name="connectors" size={24} />
          Manage connectors
        </Button>
      </div>
    </div>
  );
}

function LimitsPage({ bot }: { bot: Bot }) {
  const store = useAppStore();
  const [maxTurns, setMaxTurns] = useState("");
  const [tokenLimit, setTokenLimit] = useState("");
  const [moneyLimit, setMoneyLimit] = useState("");
  const [routineCaps, setRoutineCaps] = useState(bot.routineCaps !== false);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);

  const savedKey = `${bot.id}:${bot.maxTurns ?? ""}:${bot.runTokenLimit ?? ""}:${bot.runMoneyLimitUsd ?? ""}:${bot.routineCaps !== false}`;
  useEffect(() => {
    setMaxTurns(bot.maxTurns === null || bot.maxTurns === undefined ? "" : String(bot.maxTurns));
    setTokenLimit(
      bot.runTokenLimit === null || bot.runTokenLimit === undefined
        ? ""
        : String(bot.runTokenLimit),
    );
    setMoneyLimit(
      bot.runMoneyLimitUsd === null || bot.runMoneyLimitUsd === undefined
        ? ""
        : String(bot.runMoneyLimitUsd),
    );
    setRoutineCaps(bot.routineCaps !== false);
    setError("");
    setMessage("");
  }, [savedKey]);

  async function save(): Promise<void> {
    setError("");
    setMessage("");
    let parsedTurns: number | null = null;
    if (maxTurns.trim()) {
      const value = Number(maxTurns);
      if (!Number.isInteger(value) || value < 1 || value > 1000) {
        setError("Turn limit must be a whole number from 1 to 1000, or blank for the default.");
        return;
      }
      parsedTurns = value;
    }
    let parsedTokens: number | null = null;
    if (tokenLimit.trim()) {
      const value = Number(tokenLimit);
      if (!Number.isInteger(value) || value < 1) {
        setError("Token cap must be a positive whole number, or blank for the default.");
        return;
      }
      parsedTokens = value;
    }
    let parsedMoney: number | null = null;
    if (moneyLimit.trim()) {
      const value = Number(moneyLimit);
      if (!Number.isFinite(value) || value <= 0) {
        setError("Cost cap must be a positive number, or blank for the default.");
        return;
      }
      parsedMoney = value;
    }
    setBusy(true);
    const failure = await Promise.resolve(
      store.updateBotLimits(bot.id, {
        maxTurns: parsedTurns,
        runTokenLimit: parsedTokens,
        runMoneyLimitUsd: parsedMoney,
        routineCaps,
      }),
    );
    setBusy(false);
    if (failure) {
      setError(failure);
      return;
    }
    setMessage("Limits saved.");
  }

  return (
    <div className="botPage">
      <label className="botPageField">
        <span>Turn limit</span>
        <input
          type="number"
          min={1}
          max={1000}
          step={1}
          inputMode="numeric"
          aria-label="Turn limit"
          placeholder="Chat 50 · routine 20"
          value={maxTurns}
          onChange={(event) => setMaxTurns(event.target.value)}
        />
      </label>
      <label className="botPageField">
        <span>Token cap</span>
        <input
          type="number"
          min={1}
          step={1}
          inputMode="numeric"
          aria-label="Per-run token cap"
          placeholder="Chat off · routine 250,000"
          value={tokenLimit}
          onChange={(event) => setTokenLimit(event.target.value)}
        />
      </label>
      <label className="botPageField">
        <span>Cost cap (USD)</span>
        <input
          type="number"
          min={0}
          step="any"
          inputMode="decimal"
          aria-label="Per-run cost cap in USD"
          placeholder="Chat off · routine $2"
          value={moneyLimit}
          onChange={(event) => setMoneyLimit(event.target.value)}
        />
      </label>
      <button
        type="button"
        className="botPageSwitchRow"
        role="switch"
        aria-checked={routineCaps}
        aria-label="Default caps for routines"
        onClick={() => setRoutineCaps((current) => !current)}
      >
        <span className="grow">
          <b>Routine defaults</b>
          <small>250,000 tokens and $2 per routine run.</small>
        </span>
        <span className="switch" aria-hidden="true" />
      </button>
      {error ? (
        <p className="botPageError" role="alert">
          {error}
        </p>
      ) : null}
      {message ? (
        <p className="botPageStatus" role="status">
          {message}
        </p>
      ) : null}
      <div className="botPageActions">
        <Button className="pill primary" onPress={() => void save()} isDisabled={busy}>
          Save limits
        </Button>
        <Button className="pill" onPress={() => store.openAppSettings("usage")}>
          <ChromeIcon name="usage" size={24} />
          Usage &amp; budget
        </Button>
      </div>
    </div>
  );
}

/** One real page inside an expanded bot in the Bots accordion. */
export function BotPage({
  bot,
  page,
  hideHead,
}: {
  bot: Bot;
  page: BotSettingsPage;
  /** Mobile: the screen header already names the page. */
  hideHead?: boolean;
}) {
  const label = botSettingsPageLabel(page);
  return (
    <section
      className="botsPage"
      aria-label={`${bot.name} ${label}`}
      data-testid="bot-page"
    >
      {hideHead ? null : (
        <div className="botsPageHead">
          <img src={avatarForTheme(bot.theme)} alt="" />
          <div>
            <b>{bot.name}</b>
            <h3>{label}</h3>
          </div>
        </div>
      )}
      {page === "identity" ? <IdentityPage bot={bot} /> : null}
      {page === "model" ? <ModelPage bot={bot} /> : null}
      {page === "memory" ? <BotMemoryPage bot={bot} /> : null}
      {page === "access" ? <AccessPage bot={bot} /> : null}
      {page === "routines" ? <RoutinesScreen botId={bot.id} hideBotTabs /> : null}
      {page === "limits" ? <LimitsPage bot={bot} /> : null}
    </section>
  );
}
