import { useEffect, useState } from "react";
import type {
  ApiConnectionKind,
  ApiUsagePrice,
  ApiUsagePrices,
  ApiUsageTotals,
} from "@tinybots/protocol";
import { Button } from "@/components/ui/button";
import { useAppState, useAppStore } from "@/lib/AppContext";
import { getBotTheme } from "@/lib/theme";
import { Icon } from "../Icon";

const CONNECTIONS: ReadonlyArray<{ kind: ApiConnectionKind; label: string }> = [
  { kind: "ai_gateway", label: "Cloudflare AI Gateway" },
  { kind: "chatgpt_legacy", label: "ChatGPT (Codex)" },
  { kind: "custom_openai", label: "Custom OpenAI-compatible API" },
  { kind: "opencode_go", label: "OpenCode Go" },
  { kind: "openrouter", label: "OpenRouter" },
];

const numberFormat = new Intl.NumberFormat("en-US");

export function formatTokenCount(value: number): string {
  return numberFormat.format(value);
}

export function formatUsd(value: number): string {
  if (value === 0) return "$0.00";
  if (value < 0.01) return `$${value.toFixed(6)}`;
  return `$${value.toFixed(4)}`;
}

function TokenLines({ totals }: { totals: ApiUsageTotals }) {
  return (
    <dl className="usageTokenGrid">
      <div>
        <dt>Input</dt>
        <dd>{formatTokenCount(totals.inputTokens)}</dd>
      </div>
      <div>
        <dt>Output</dt>
        <dd>{formatTokenCount(totals.outputTokens)}</dd>
      </div>
      <div>
        <dt>Cached</dt>
        <dd>{formatTokenCount(totals.cachedTokens)}</dd>
      </div>
    </dl>
  );
}

function CostLine({ totals }: { totals: ApiUsageTotals }) {
  if (!totals.hasCost) {
    return <small className="usageCost">Cost: no reported or set price</small>;
  }
  return (
    <small className="usageCost">
      Cost: {formatUsd(totals.costUsd)}
      {totals.missingCostCount > 0 ? " · some connections have no price" : ""}
    </small>
  );
}

function RoutineLine({ totals }: { totals: ApiUsageTotals }) {
  if (totals.recordCount === 0) return null;
  return (
    <small className="usageRoutine">
      From routines: {formatTokenCount(totals.routineTotalTokens)} tokens
      {totals.routineRecordCount > 0 ? ` (${totals.routineRecordCount} runs)` : ""}
    </small>
  );
}

function PeriodCard({
  title,
  totals,
}: {
  title: string;
  totals: ApiUsageTotals;
}) {
  return (
    <div className="item usagePeriod">
      <small>{title}</small>
      <TokenLines totals={totals} />
      <RoutineLine totals={totals} />
      <CostLine totals={totals} />
    </div>
  );
}

function priceText(price: ApiUsagePrice | undefined): string {
  if (!price) return "No price set";
  return `$${price.inputPerMillion}/M input · $${price.outputPerMillion}/M output`;
}

export function UsageScreen() {
  const state = useAppState();
  const store = useAppStore();
  const usage = state.usage ?? null;
  const settings = usage?.settings ?? null;
  const settingsKey = settings ? JSON.stringify(settings) : "";

  const [limitKind, setLimitKind] = useState<"none" | "tokens" | "money">("none");
  const [limitAmount, setLimitAmount] = useState("");
  const [hardStop, setHardStop] = useState(false);
  const [priceInputs, setPriceInputs] = useState<Record<string, { input: string; output: string }>>(
    {},
  );
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    store.loadUsage();
  }, [store]);

  useEffect(() => {
    if (!settings) return;
    setLimitKind(settings.dailyLimit?.kind ?? "none");
    setLimitAmount(settings.dailyLimit ? String(settings.dailyLimit.amount) : "");
    setHardStop(settings.hardStop === true);
    const next: Record<string, { input: string; output: string }> = {};
    for (const { kind } of CONNECTIONS) {
      const price = settings.prices[kind];
      next[kind] = {
        input: price ? String(price.inputPerMillion) : "",
        output: price ? String(price.outputPerMillion) : "",
      };
    }
    setPriceInputs(next);
  }, [settingsKey]);

  if (!usage && state.usageAvailable === false) {
    return (
      <>
        <p>Usage tracking is not available on this server yet.</p>
      </>
    );
  }

  if (!usage) {
    return <p>Loading usage…</p>;
  }

  function setPrice(kind: string, field: "input" | "output", value: string): void {
    setPriceInputs((current) => ({
      ...current,
      [kind]: {
        input: current[kind]?.input ?? "",
        output: current[kind]?.output ?? "",
        [field]: value,
      },
    }));
  }

  function hasAnyPrice(): boolean {
    return CONNECTIONS.some(({ kind }) => {
      const entry = priceInputs[kind];
      return Boolean(entry?.input.trim() || entry?.output.trim());
    });
  }

  async function save(): Promise<void> {
    setError("");
    setMessage("");
    const prices: ApiUsagePrices = {};
    for (const { kind, label } of CONNECTIONS) {
      const entry = priceInputs[kind];
      const inputRaw = entry?.input.trim() ?? "";
      const outputRaw = entry?.output.trim() ?? "";
      if (!inputRaw && !outputRaw) continue;
      const inputPerMillion = Number(inputRaw || "0");
      const outputPerMillion = Number(outputRaw || "0");
      if (
        !Number.isFinite(inputPerMillion) ||
        inputPerMillion < 0 ||
        !Number.isFinite(outputPerMillion) ||
        outputPerMillion < 0
      ) {
        setError(`Enter non-negative prices for ${label}.`);
        return;
      }
      prices[kind] = { inputPerMillion, outputPerMillion };
    }
    let dailyLimit: { kind: "tokens" | "money"; amount: number } | null = null;
    if (limitKind !== "none") {
      const amount = Number(limitAmount);
      if (!Number.isFinite(amount) || amount <= 0) {
        setError("Enter a positive daily limit.");
        return;
      }
      if (limitKind === "money" && Object.keys(prices).length === 0) {
        setError("Set a price per million tokens for a connection before using a money limit.");
        return;
      }
      dailyLimit = { kind: limitKind, amount };
    }
    setBusy(true);
    const failure = await store.saveUsageSettings({
      dailyLimit,
      hardStop: limitKind !== "none" && hardStop,
      prices,
    });
    setBusy(false);
    if (failure) {
      setError(failure);
      return;
    }
    setMessage("Usage settings saved.");
  }

  const moneyAllowed = hasAnyPrice();
  return (
    <>
      <p>
        Token usage is stored in your Hub for each run, including routine runs. Days follow your
        time zone: <b>{usage.timeZone}</b>.
      </p>

      <h3>Today</h3>
      <PeriodCard title={`Today · ${usage.todayDate}`} totals={usage.today} />

      <h3>Last 7 days</h3>
      <PeriodCard title="Last 7 days" totals={usage.last7} />

      <h3>Last 30 days</h3>
      <PeriodCard title="Last 30 days" totals={usage.last30} />

      <h3>Per bot</h3>
      {usage.bots.map((bot) => (
        <div className="item usageBot" key={bot.botId}>
          <div className="usageBotHead">
            {state.bots.some((candidate) => candidate.id === bot.botId) ? (
              <span className="usageBotAvatar">
                <img
                  src={getBotTheme(
                    state.bots.find((candidate) => candidate.id === bot.botId)?.theme ?? "obsidian",
                  ).avatar}
                  alt=""
                  aria-hidden="true"
                  loading="lazy"
                  decoding="async"
                />
              </span>
            ) : null}
            <b>{bot.botName}</b>
          </div>
          <div className="usageBotGrid">
            <div>
              <small>Today</small>
              <TokenLines totals={bot.today} />
              <RoutineLine totals={bot.today} />
              <CostLine totals={bot.today} />
            </div>
            <div>
              <small>Last 7 days</small>
              <TokenLines totals={bot.last7} />
              <RoutineLine totals={bot.last7} />
              <CostLine totals={bot.last7} />
            </div>
            <div>
              <small>Last 30 days</small>
              <TokenLines totals={bot.last30} />
              <RoutineLine totals={bot.last30} />
              <CostLine totals={bot.last30} />
            </div>
          </div>
        </div>
      ))}

      <h3>Daily limit</h3>
      <p>
        Optional. tinybots shows a notice at 80% and 100% of the day’s limit. By default it is a
        soft notice and never blocks a run. A money limit uses reported charges or your prices
        below.
      </p>
      <div className="choices" role="group" aria-label="Daily limit kind">
        {(
          [
            ["none", "No daily limit"],
            ["tokens", "Tokens"],
            ["money", "Money"],
          ] as const
        ).map(([kind, label]) => (
          <button
            type="button"
            key={kind}
            className={`pill${limitKind === kind ? " primary" : ""}`}
            aria-pressed={limitKind === kind}
            disabled={kind === "money" && !moneyAllowed}
            onClick={() => setLimitKind(kind)}
          >
            {label}
          </button>
        ))}
      </div>
      {limitKind !== "none" ? (
        <label>
          Daily limit amount {limitKind === "money" ? "(USD)" : "(tokens)"}
          <input
            type="number"
            min={0}
            step="any"
            aria-label="Daily limit amount"
            value={limitAmount}
            onChange={(event) => setLimitAmount(event.target.value)}
          />
        </label>
      ) : null}
      {limitKind !== "none" ? (
        <button
          type="button"
          className="row"
          role="switch"
          aria-checked={hardStop}
          aria-label="Hard stop at the daily limit"
          onClick={() => setHardStop((current) => !current)}
        >
          <span className="grow">
            <b>Hard stop at the daily limit</b>
            <small>
              {hardStop
                ? "New runs and runs that cross the limit stop when the daily limit is reached."
                : "Off by default: the daily limit only shows a notice."}
            </small>
          </span>
          <span className="switch" />
        </button>
      ) : null}
      {!moneyAllowed ? (
        <small className="usagePriceHint">
          Set a price per million input and output tokens below to allow a money limit.
        </small>
      ) : null}

      <h3>Prices per connection</h3>
      <p>
        Optional. Used only when you set them and the model service does not report a charge.
        Cached tokens use the input price. tinybots never invents prices.
      </p>
      {CONNECTIONS.map(({ kind, label }) => (
        <div className="usagePriceRow" key={kind}>
          <b>{label}</b>
          <small>{priceText(settings?.prices[kind])}</small>
          <div className="routineGrid">
            <label>
              Input USD per million tokens
              <input
                type="number"
                min={0}
                step="any"
                aria-label={`${label} input price per million tokens`}
                value={priceInputs[kind]?.input ?? ""}
                placeholder="0"
                onChange={(event) => setPrice(kind, "input", event.target.value)}
              />
            </label>
            <label>
              Output USD per million tokens
              <input
                type="number"
                min={0}
                step="any"
                aria-label={`${label} output price per million tokens`}
                value={priceInputs[kind]?.output ?? ""}
                placeholder="0"
                onChange={(event) => setPrice(kind, "output", event.target.value)}
              />
            </label>
          </div>
        </div>
      ))}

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
        Save usage settings
      </Button>
    </>
  );
}
