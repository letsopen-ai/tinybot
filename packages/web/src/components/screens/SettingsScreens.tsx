import { useEffect, useState } from "react";
import {
  API_AI_GATEWAY_RECOMMENDED_MODELS,
  DEFAULT_BOT_PERSONALITY,
  MAX_BOT_PERSONALITY_CHARS,
  MAX_BOT_SOUL_CHARS,
  defaultBotSoul,
} from "@tinybots/protocol";
import { Button } from "@/components/ui/button";
import { useAppState, useAppStore } from "@/lib/AppContext";
import type { ApiCodexModelCatalog } from "@tinybots/protocol";
import {
  CHATGPT_DEFAULT_MODEL,
  CLOUD_CONNECTION_IDS,
  DEFAULT_CODEX_CATALOG,
  canUseMachine,
  cloudIssue,
  hasCliAccess,
  modelLabelForBot,
  noneConnected,
  statusOf,
  type CloudConnectionId,
  type MemoryItem,
  type ModelConnection,
} from "@/lib/api";
import { getActiveBot, getActiveSession, memoryById } from "@/lib/store";
import { BOT_THEMES, getBotTheme } from "@/lib/theme";
import { ChromeIcon, type ChromeIconName } from "../Art";
import { MascotMoment, Stamp } from "../BotBits";
import { Icon } from "../Icon";
import { CopyButton } from "../CopyButton";
import { CodexModelPicker } from "../CodexModelPicker";
import { codeForClipboard, formatCountdown } from "@/lib/clipboard";
import { ProviderKeyBody } from "../ProviderConnectionForm";
import {
  LiveCloudScreen,
  LiveMemoryEditScreen,
  LiveMemoryScreen,
  LiveMemorySourceScreen,
  LiveModelScreen,
  LiveSettingsScreen,
  LiveSettingsTabs,
  LiveThemeScreen,
} from "../LiveScreens";

/** Limits text by Unicode code points, matching the server and the counter. */
function clampCodePoints(value: string, max: number): string {
  const chars = [...value];
  return chars.length > max ? chars.slice(0, max).join("") : value;
}

const DEMO_NOTE = (
  <small className="demoNote">
    <Icon name="lock" size={15} />
    Demo only · no real credentials
  </small>
);

function SettingsTabs({ current }: { current: "soul" | "memory" | "model" | "theme" }) {
  const store = useAppStore();
  const tabs: ReadonlyArray<{ key: "soul" | "memory" | "model" | "theme"; label: string }> = [
    { key: "soul", label: "Soul" },
    { key: "memory", label: "Memory" },
    { key: "model", label: "Model" },
    { key: "theme", label: "Theme" },
  ];
  return (
    <div className="tabs">
      {tabs.map((tab) => (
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

function SettingsRow({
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

export function SoulScreen() {
  const state = useAppState();
  const store = useAppStore();
  const bot = getActiveBot(state);
  const [personality, setPersonality] = useState(bot.personality);
  const [soul, setSoul] = useState(bot.soul);
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    setPersonality(bot.personality);
    setSoul(bot.soul);
    setMessage("");
  }, [bot.id, bot.personality, bot.soul]);

  async function save(next?: { personality: string; soul: string }): Promise<void> {
    const value = next ?? { personality, soul };
    if (!value.soul.trim()) {
      setMessage("Write a soul before saving.");
      return;
    }
    setBusy(true);
    const ok = await Promise.resolve(store.saveSoul(bot.id, value));
    setBusy(false);
    setMessage(ok ? "Soul saved." : "Could not save the soul. Check the length limits.");
  }

  const personalityCount = [...personality].length;
  const soulCount = [...soul].length;

  return (
    <>
      {state.mode === "live" ? (
        <LiveSettingsTabs current="soul" />
      ) : (
        <SettingsTabs current="soul" />
      )}
      <div className="preview soulPreview">
        <Stamp bot={bot} size={29} />
        <h2>{bot.name}</h2>
        <small>{personality.trim() || "No personality yet"}</small>
      </div>
      <p>
        This is {bot.name}’s own character. It is used in every chat and routine run and is not
        shared with other bots.
      </p>
      <label>
        Personality
        <input
          aria-label="Bot personality"
          value={personality}
          placeholder="A few words about how this bot feels"
          onChange={(event) =>
            setPersonality(clampCodePoints(event.target.value, MAX_BOT_PERSONALITY_CHARS))
          }
        />
      </label>
      <small className="charCount">
        {personalityCount} / {MAX_BOT_PERSONALITY_CHARS} characters
      </small>
      <label>
        Soul instructions
        <textarea
          aria-label="Soul instructions"
          className="soulEditor"
          rows={4}
          value={soul}
          placeholder={defaultBotSoul(bot.name)}
          onChange={(event) => setSoul(clampCodePoints(event.target.value, MAX_BOT_SOUL_CHARS))}
        />
      </label>
      <small className="charCount">
        {soulCount} / {MAX_BOT_SOUL_CHARS} characters · like a SOUL.md: who it is, how it works,
        what it never does
      </small>
      {message ? <p role="status">{message}</p> : null}
      <Button
        className="pill primary wide"
        onPress={() => void save()}
        isDisabled={busy || !soul.trim()}
      >
        Save soul
      </Button>
      <Button
        className="pill wide"
        onPress={() =>
          void save({ personality: DEFAULT_BOT_PERSONALITY, soul: defaultBotSoul(bot.name) })
        }
        isDisabled={busy}
      >
        Use default soul
      </Button>
      <p>
        {bot.name} can propose a soul edit with the soul_propose tool, but a proposal only takes
        effect after you confirm it in chat. A proposal never writes silently.
      </p>
    </>
  );
}

export function SettingsScreen() {
  const state = useAppState();
  if (state.mode === "live") return <LiveSettingsScreen />;
  const store = useAppStore();
  const bot = getActiveBot(state);
  const theme = getBotTheme(bot.theme);

  return (
    <>
      <p>Manage {bot.name} and your computers.</p>
      <SettingsRow
        chrome="chat"
        title="Soul"
        sub={bot.personality.trim() || "Personality and instructions for this bot"}
        onPress={() => store.openScreen({ name: "soul" })}
      />
      <SettingsRow
        chrome="memory"
        title="Memory"
        sub={bot.autoMemory ? "Automatic memory on" : "Automatic memory off"}
        onPress={() => store.openScreen({ name: "memory" })}
      />
      <SettingsRow
        chrome="model"
        title="Model"
        sub={modelLabelForBot(bot, state.cloud)}
        onPress={() => store.openScreen({ name: "model" })}
      />
      <SettingsRow
        chrome="usage"
        title="Limits"
        sub="Turns, per-run caps and routine guards"
        onPress={() => store.openScreen({ name: "limits" })}
      />
      <SettingsRow
        chrome="computers"
        title="Computers"
        sub={`${state.machines.length} paired computers`}
        onPress={() => store.openScreen({ name: "computers" })}
      />
      <SettingsRow
        chrome="connectors"
        title="Connectors"
        sub={`${state.connectors?.length ?? 0} configured`}
        onPress={() => store.openScreen({ name: "connectors" })}
      />
      <SettingsRow
        chrome="theme"
        title="Theme"
        sub={theme.label}
        onPress={() => store.openScreen({ name: "theme" })}
      />
      <SettingsRow
        chrome="settings"
        title="Notifications"
        sub="Approval alerts on this device"
        onPress={() => store.openScreen({ name: "notifications" })}
      />
      <SettingsRow
        chrome="routines"
        title="Routines"
        sub={`Scheduled tasks for ${bot.name}`}
        onPress={() => store.openScreen({ name: "routines", botId: bot.id })}
      />
      <SettingsRow
        chrome="usage"
        title="Usage"
        sub="Today, 7 days and 30 days of tokens"
        onPress={() => store.openScreen({ name: "usage" })}
      />
      <SettingsRow
        chrome="files"
        title="Export data"
        sub="Download chats, memories, routines, notes and bot settings"
        onPress={() => store.openScreen({ name: "export" })}
      />
      <SettingsRow
        chrome="chat"
        title="Chat"
        sub={`Rename or delete “${getActiveSession(state).title}”`}
        onPress={() => store.openScreen({ name: "session" })}
      />
      <SettingsRow
        chrome="permissions"
        title="Devices"
        sub="Invite a device, remove one, or sign out"
        onPress={() => store.openScreen({ name: "devices" })}
      />
      <SettingsRow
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

export function LimitsScreen() {
  const state = useAppState();
  const store = useAppStore();
  const bot = getActiveBot(state);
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
      bot.runTokenLimit === null || bot.runTokenLimit === undefined ? "" : String(bot.runTokenLimit),
    );
    setMoneyLimit(
      bot.runMoneyLimitUsd === null || bot.runMoneyLimitUsd === undefined
        ? ""
        : String(bot.runMoneyLimitUsd),
    );
    setRoutineCaps(bot.routineCaps !== false);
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
    const failure = await store.updateBotLimits(bot.id, {
      maxTurns: parsedTurns,
      runTokenLimit: parsedTokens,
      runMoneyLimitUsd: parsedMoney,
      routineCaps,
    });
    setBusy(false);
    if (failure) {
      setError(failure);
      return;
    }
    setMessage("Limits saved.");
  }

  return (
    <>
      <p>
        Keep chat and unattended routine runs bounded for {bot.name}. Limits apply to each run,
        not the whole day.
      </p>
      <label>
        Turn limit
        <input
          type="number"
          min={1}
          max={1000}
          step={1}
          inputMode="numeric"
          aria-label="Turn limit"
          placeholder="50 chat · 20 routine"
          value={maxTurns}
          onChange={(event) => setMaxTurns(event.target.value)}
        />
      </label>
      <small>Default: 50 tool rounds for chats and 20 for routines.</small>
      <label>
        Per-run token cap
        <input
          type="number"
          min={1}
          step={1}
          inputMode="numeric"
          aria-label="Per-run token cap"
          placeholder="Routine default 250,000 · chat off"
          value={tokenLimit}
          onChange={(event) => setTokenLimit(event.target.value)}
        />
      </label>
      <small>
        Checked during the run. Blank uses 250,000 tokens for routines and no cap for chats.
      </small>
      <label>
        Per-run cost cap (USD)
        <input
          type="number"
          min={0}
          step="any"
          inputMode="decimal"
          aria-label="Per-run cost cap in USD"
          placeholder="Routine default $2 · chat off"
          value={moneyLimit}
          onChange={(event) => setMoneyLimit(event.target.value)}
        />
      </label>
      <small>
        Checked during the run using reported charges or the prices in Usage. Blank uses $2 for
        routines when prices are set and no cap for chats.
      </small>
      <button
        type="button"
        className="row"
        role="switch"
        aria-checked={routineCaps}
        aria-label="Default caps for routines"
        onClick={() => setRoutineCaps((current) => !current)}
      >
        <span className="grow">
          <b>Default caps for routines</b>
          <small>
            Keep the built-in 250,000 token and $2 routine defaults on for new routine runs.
          </small>
        </span>
        <span className="switch" />
      </button>
      {error ? (
        <p id="error" role="alert">
          {error}
        </p>
      ) : null}
      {message ? (
        <p role="status">
          <Icon name="check" size={16} /> {message}
        </p>
      ) : null}
      <Button className="pill primary wide" onPress={() => void save()} isDisabled={busy}>
        Save limits
      </Button>
    </>
  );
}

export function MemoryScreen() {
  const state = useAppState();
  if (state.mode === "live") {
    if (state.memoriesAvailable === false) return <p>Memory is not available on this server yet.</p>;
    return <LiveMemoryScreen />;
  }
  const store = useAppStore();
  const bot = getActiveBot(state);
  const ownMemories = state.memories
    .filter((memory) => memory.ownerBotId === bot.id && memory.scope !== "global")
    .slice()
    .reverse();
  const sharedMemories = state.memories
    .filter(
      (memory) =>
        memory.scope === "global" ||
        (memory.scope !== "bot" && memory.ownerBotId === null),
    )
    .slice()
    .reverse();

  return (
    <>
      <SettingsTabs current="memory" />
      <button
        type="button"
        className="row"
        role="switch"
        aria-checked={bot.autoMemory}
        onClick={() => store.setAutoMemory(bot.id, !bot.autoMemory)}
      >
        <span className="grow">
          <b>Automatic memory</b>
          <small>Save useful details for {bot.name}.</small>
        </span>
        <span className="switch" />
      </button>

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
        <MemoryRow key={memory.id} memory={memory} owner={bot.name} />
      ))}
      <h3>Shared with all bots</h3>
      <p className="sectionHint">Owner-wide memories every bot can read.</p>
      {sharedMemories.length === 0 ? (
        <p className="emptyHint">No shared memories yet.</p>
      ) : null}
      {sharedMemories.map((memory) => (
        <MemoryRow key={memory.id} memory={memory} owner="Shared with all bots" shared />
      ))}
      <p>
        Deleted memories can be restored for 30 days. Turning memory off stops new automatic
        saves.
      </p>
    </>
  );
}

function MemoryRow({
  memory,
  owner,
  shared = false,
}: {
  memory: MemoryItem;
  owner: string;
  shared?: boolean;
}) {
  const store = useAppStore();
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

export function MemorySourceScreen({ memoryId }: { memoryId: string }) {
  const state = useAppState();
  if (state.mode === "live") return <LiveMemorySourceScreen memoryId={memoryId} />;
  const memory = memoryById(state, memoryId);
  if (!memory) return null;
  const owner =
    memory.ownerBotId === null
      ? null
      : state.bots.find((bot) => bot.id === memory.ownerBotId);
  return (
    <>
      <p>
        {owner ? `From your chat with ${owner.name}` : "Shared with all bots"}
      </p>
      <div className="item">{memory.source}</div>
    </>
  );
}

export function MemoryEditScreen({ memoryId }: { memoryId: string }) {
  const state = useAppState();
  if (state.mode === "live") return <LiveMemoryEditScreen memoryId={memoryId} />;
  const store = useAppStore();
  const memory = memoryById(state, memoryId);
  const [text, setText] = useState(memory?.text ?? "");
  const [error, setError] = useState("");
  const bot = getActiveBot(state);
  if (!memory) return null;

  return (
    <>
      <p>{memory.ownerBotId === null ? "Shared with all bots" : `For ${bot.name}`}</p>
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
      <Button
        className="pill primary wide"
        onPress={() => {
          if (store.editMemory(memory.id, text)) {
            setError("");
            store.backScreen();
          } else {
            setError("Enter a short memory without sensitive information.");
          }
        }}
      >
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

export function ModelScreen() {
  const state = useAppState();
  if (state.mode === "live") return <LiveModelScreen />;
  const store = useAppStore();
  const bot = getActiveBot(state);
  const available = state.machines.filter(
    (machine) => canUseMachine(machine, bot.id) && machine.online && hasCliAccess(machine),
  );
  const noCloud = noneConnected(state.cloud);

  return (
    <>
      <SettingsTabs current="model" />
      <div className="modelHead">
        <h3>Cloud connection</h3>
        <span className="badge on">{bot.name}</span>
      </div>
      {DEMO_NOTE}
      {noCloud ? (
        <div className="notice">
          None connected. Configure a cloud connection to start a task.
        </div>
      ) : null}

      {CLOUD_CONNECTION_IDS.map((id) => {
        const connection = state.cloud[id];
        const selected = bot.model === id;
        const issue = cloudIssue(connection);
        const sub = issue ? "" : (connection.model ?? connection.short);
        return (
          <div className="row cloudRow" key={id}>
            <button
              type="button"
              className="pick"
              aria-pressed={selected}
              aria-label={`Use ${connection.name} for ${bot.name}`}
              onClick={() => {
                if (issue) store.openScreen({ name: "cloud", connectionId: id });
                else store.selectModel(bot.id, id);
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

      <h3>Use a subscription</h3>
      <p>
        The local agent CLI runs on your computer with its own sign-in and quota. {bot.name} still
        needs a cloud connection for chat and dispatch.
      </p>
      {available.length === 0 ? (
        <button type="button" className="row" onClick={() => store.openRoot({ name: "computers" })}>
          <ChromeIcon name="computers" size={40} />
          <span className="grow">
            <b>No available CLI</b>
            <small>
              Codex needs an online computer with local CLI access; it can work in any folder that is not denied.
            </small>
          </span>
        </button>
      ) : (
        <>
          <button
            type="button"
            className="row"
            role="switch"
            aria-checked={bot.delegateToCodex}
            onClick={() => store.setDelegateToCodex(bot.id, !bot.delegateToCodex)}
          >
            <span className="grow">
              <b>Delegate to Codex</b>
              <small>
                Available on {available.map((machine) => machine.name).join(", ")}. {bot.name}{" "}
                chooses per task.
              </small>
            </span>
            <span className="switch" />
          </button>
          {available.map((machine) => (
            <SettingsRow
              key={machine.id}
              chrome="computers"
              title={machine.name}
              sub="View reported tools"
              onPress={() => store.openScreen({ name: "machine", machineId: machine.id })}
            />
          ))}
        </>
      )}
    </>
  );
}

function CloudChoices({
  values,
  selected,
  onSelect,
}: {
  values: readonly string[];
  selected: string | undefined;
  onSelect: (value: string) => void;
}) {
  return (
    <div className="choices">
      {values.map((value) => (
        <button
          type="button"
          key={value}
          className={`pill${selected === value ? " primary" : ""}`}
          aria-pressed={selected === value}
          onClick={() => onSelect(value)}
        >
          {value}
        </button>
      ))}
    </div>
  );
}

function GatewayBody({ connection }: { connection: ModelConnection }) {
  const store = useAppStore();
  const recommended = API_AI_GATEWAY_RECOMMENDED_MODELS[0]!;
  const modelValue = connection.model ?? connection.gatewayModel ?? recommended.id;
  return (
    <>
      <p>
        Your Worker uses the AI binding in your Cloudflare account. No separate Cloudflare token
        is needed.
      </p>
      <h3>Gateway ID</h3>
      <CloudChoices
        values={["sample-main", "sample-lab"]}
        selected={connection.gatewayId}
        onSelect={(value) => store.setGatewayId(value)}
      />
      <h3>Recommended models</h3>
      <div className="choices" role="group" aria-label="Recommended gateway models">
        {API_AI_GATEWAY_RECOMMENDED_MODELS.map((model) => (
          <button
            type="button"
            key={model.id}
            className={`pill${modelValue === model.id ? " primary" : ""}`}
            aria-pressed={modelValue === model.id}
            title={model.id}
            onClick={() => store.setGatewayModel(model.id)}
          >
            {model.recommended ? <span className="badge on">Recommended</span> : null}
            {model.label}
          </button>
        ))}
      </div>
      <label>
        Model ID
        <input
          aria-label="Model ID"
          value={modelValue}
          placeholder="provider/model or @cf/..."
          onChange={(event) => store.setGatewayModel(event.target.value)}
        />
      </label>
      <h3>{connection.state === "off" ? "Choose billing to connect" : "Gateway billing"}</h3>
      <button
        type="button"
        className="row"
        aria-pressed={connection.state === "keys"}
        onClick={() => store.setGatewayBilling("keys")}
      >
        <ChromeIcon name="permissions" size={38} />
        <span className="grow">
          <b>Stored provider keys</b>
          <small>Only the default alias is used.</small>
        </span>
        {tick(connection.state === "keys")}
      </button>
      <button
        type="button"
        className="row"
        aria-pressed={connection.state === "credits"}
        onClick={() => store.setGatewayBilling("credits")}
      >
        <ChromeIcon name="model" size={38} />
        <span className="grow">
          <b>Cloudflare credits</b>
          <small>
            Unified Billing when no default key is stored. Provider rates apply, plus 5% on credit
            purchases.
          </small>
        </span>
        {tick(connection.state === "credits")}
      </button>
    </>
  );
}

function ChatGptBody({ connection }: { connection: ModelConnection }) {
  const store = useAppStore();
  const [catalog, setCatalog] = useState<ApiCodexModelCatalog>(DEFAULT_CODEX_CATALOG);

  useEffect(() => {
    let cancelled = false;
    void store.loadChatGptModels().then((next) => {
      if (!cancelled) setCatalog(next);
    });
    return () => {
      cancelled = true;
    };
  }, [store]);

  const currentModelId =
    connection.config?.modelId ?? connection.model ?? catalog.defaultModelId ?? CHATGPT_DEFAULT_MODEL;

  return (
    <>
      <div className="notice chatGptNotice">
        <b>Unofficial connection</b>
        <br />
        Terms and availability can change at any time. Usage counts against your ChatGPT plan.
      </div>
      <p className="chatGptPrivacy">
        Sign in with your ChatGPT account in a new tab using a one-time code. Tokens stay encrypted
        at rest in your Cloudflare account and are never shown in this browser.
      </p>
      {connection.state === "connected" ? (
        <>
          <div className="item chatGptStatus">
            <small>Status</small>
            <b>Connected · token hidden</b>
            <small>Model: {currentModelId}</small>
          </div>
          <div className="chatGptActions">
            <Button
              className="pill primary wide"
              onPress={() => store.openScreen({ name: "chatgptSignIn" })}
            >
              Reconnect ChatGPT
            </Button>
            <Button className="pill wide" onPress={() => store.setChatGptState("expired")}>
              Mark as expired
            </Button>
          </div>
        </>
      ) : connection.state === "expired" ? (
        <>
          <div className="notice" role="status">
            The ChatGPT connection expired. Reconnect with ChatGPT to continue.
          </div>
          <Button
            className="pill primary wide"
            onPress={() => store.openScreen({ name: "chatgptSignIn" })}
          >
            Reconnect ChatGPT
          </Button>
        </>
      ) : (
        <Button
          className="pill primary wide"
          onPress={() => store.openScreen({ name: "chatgptSignIn" })}
        >
          Connect ChatGPT
        </Button>
      )}
      <CodexModelPicker
        catalog={catalog}
        currentModelId={currentModelId}
        onSave={(modelId) => store.saveChatGptModel(modelId)}
      />
    </>
  );
}

function CustomFields({ connection }: { connection: ModelConnection }) {
  return (
    <div className="item">
      <small>Base endpoint URL</small>
      <b>{connection.baseUrl ?? "https://llm.example.com/v1"}</b>
      <small>Model ID</small>
      <b>{connection.model ?? "sample-model"}</b>
    </div>
  );
}

function CustomBody({ connection }: { connection: ModelConnection }) {
  const store = useAppStore();
  if (connection.state === "off") {
    return (
      <>
        <p>
          Use a trusted HTTPS endpoint reachable from Cloudflare. Its operator receives task
          content, including screenshots, and bills for usage.
        </p>
        <Button className="pill primary wide" onPress={() => store.setCustomState("settings")}>
          Use sample settings
        </Button>
      </>
    );
  }
  if (connection.state === "settings") {
    return (
      <>
        <p>
          Use a trusted HTTPS endpoint reachable from Cloudflare. Its operator receives task
          content, including screenshots, and bills for usage.
        </p>
        <CustomFields connection={connection} />
        <Button className="pill primary wide" onPress={() => store.setCustomState("stored")}>
          Simulate saving key
        </Button>
      </>
    );
  }
  return (
    <>
      <p>
        Use a trusted HTTPS endpoint reachable from Cloudflare. Its operator receives task
        content, including screenshots, and bills for usage.
      </p>
      <CustomFields connection={connection} />
      <div className="item">
        <small>API key stored in Workers Secrets · hidden</small>
        <div className="links">
          <button
            type="button"
            onClick={() => store.openScreen({ name: "customReplace" })}
          >
            Replace
          </button>
          <button type="button" onClick={() => store.setCustomState("settings")}>
            Remove
          </button>
        </div>
      </div>
      {connection.state === "unreachable" ? (
        <>
          <div className="notice">Check that the Worker can reach the HTTPS endpoint.</div>
          <Button className="pill primary wide" onPress={() => store.setCustomState("stored")}>
            Simulate retry
          </Button>
        </>
      ) : null}
      {connection.state === "rejected" ? (
        <div className="notice">The endpoint rejected the key. Replace it to continue.</div>
      ) : null}
      {connection.state === "stored" ? (
        <>
          <h3>Demo errors</h3>
          <div className="choices">
            <button
              type="button"
              className="pill"
              onClick={() => store.setCustomState("unreachable")}
            >
              Endpoint unreachable
            </button>
            <button
              type="button"
              className="pill"
              onClick={() => store.setCustomState("rejected")}
            >
              Key rejected
            </button>
          </div>
        </>
      ) : null}
    </>
  );
}

export function CloudScreen({ connectionId }: { connectionId: CloudConnectionId }) {
  const state = useAppState();
  if (state.mode === "live") return <LiveCloudScreen connectionId={connectionId} />;
  const store = useAppStore();
  const bot = getActiveBot(state);
  const connection = state.cloud[connectionId];
  const users = state.bots
    .filter((candidate) => candidate.model === connectionId)
    .map((candidate) => candidate.name);
  const selected = bot.model === connectionId;
  const issue = cloudIssue(connection);
  const chrome: ChromeIconName = connectionId === "gateway" ? "model" : "connectors";

  return (
    <>
      {DEMO_NOTE}
      <div className="row">
        <ChromeIcon name={chrome} size={40} />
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

      {connectionId === "gateway" ? <GatewayBody connection={connection} /> : null}
      {connectionId === "chatgpt" ? <ChatGptBody connection={connection} /> : null}
      {connectionId === "custom" ? <CustomBody connection={connection} /> : null}
      {connectionId === "opencode" ? (
        <ProviderKeyBody connection={connection} providerKind="opencode_go" />
      ) : null}
      {connectionId === "openrouter" ? (
        <ProviderKeyBody connection={connection} providerKind="openrouter" />
      ) : null}

      {!selected && !issue ? (
        <Button
          className="pill primary wide"
          onPress={() => store.selectModel(bot.id, connectionId)}
        >
          Use for {bot.name}
        </Button>
      ) : null}
      {connection.state !== "off" ? (
        <Button className="pill wide" onPress={() => store.disconnectConnection(connectionId)}>
          Disconnect
        </Button>
      ) : null}
    </>
  );
}

export function ChatGptSignInScreen() {
  const store = useAppStore();
  const [now, setNow] = useState(() => Date.now());
  const [expiresAt] = useState(() => Date.now() + 15 * 60 * 1000);

  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, []);

  const remainingMs = Math.max(0, expiresAt - now);

  return (
    <>
      {DEMO_NOTE}
      <div className="deviceCodeCard">
        <small>Sign in with ChatGPT</small>
        <h3>Enter this one-time code on the ChatGPT sign-in page</h3>
        <p className="deviceCodeHelp">
          Open the ChatGPT sign-in page in a new tab, then enter this code before it expires.
        </p>
        <div className="deviceCodeRow">
          <b className="deviceCode" aria-label="ChatGPT sign-in code">
            ABCD-EFGH
          </b>
          <CopyButton
            text={codeForClipboard("ABCD-EFGH")}
            label="Copy ChatGPT sign-in code"
            copyLabel="Copy code"
            className="pill copyCodeButton"
          />
        </div>
        <a
          className="pill primary wide deviceCodeLink"
          href="https://auth.openai.com/codex/device"
          target="_blank"
          rel="noreferrer"
        >
          <Icon name="link" size={17} />
          Open ChatGPT sign-in
        </a>
        <div className="deviceCodeMeta" role="status" aria-live="polite">
          <span>Waiting for you to finish signing in…</span>
          <small>
            {remainingMs > 0 ? `Code expires in ${formatCountdown(remainingMs)}` : "Code expired"}
          </small>
        </div>
      </div>
      <Button className="pill wide" onPress={() => store.backScreen()}>
        Cancel sign-in
      </Button>
      <Button
        className="pill primary wide"
        onPress={() => {
          store.setChatGptState("connected");
          store.backScreen();
        }}
      >
        Simulate sign-in
      </Button>
    </>
  );
}

export function CustomReplaceScreen() {
  const state = useAppState();
  const store = useAppStore();
  const connection = state.cloud.custom;
  return (
    <>
      <p>
        Use a trusted HTTPS endpoint reachable from Cloudflare. Its operator receives task
        content, including screenshots, and bills for usage.
      </p>
      <CustomFields connection={connection} />
      <Button
        className="pill primary wide"
        onPress={() => {
          store.setCustomState("stored");
          store.backScreen();
        }}
      >
        Simulate saving key
      </Button>
    </>
  );
}

export function ThemeScreen() {
  const state = useAppState();
  if (state.mode === "live") return <LiveThemeScreen />;
  const store = useAppStore();
  const bot = getActiveBot(state);

  return (
    <>
      <SettingsTabs current="theme" />
      <div className="preview">
        <Stamp bot={bot} size={29} />
        <h2>{bot.name}</h2>
        <small>{bot.role}</small>
      </div>
      <h3>Accent stamp</h3>
      <p>
        The accent and plush avatar follow this choice. Switch bots to see each bot’s own character.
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
              {theme.label}
            </button>
          );
        })}
      </div>
    </>
  );
}
