import { type CSSProperties, Fragment, useState } from "react";
import { useAppState, useAppStore } from "@/lib/AppContext";
import {
  CLOUD_CONNECTION_IDS,
  machineConnectionStatus,
  type AppSettingsPage,
  type AppState,
  type Bot,
  type BotSettingsPage,
} from "@/lib/api";
import { getActiveBot } from "@/lib/store";
import { avatarForTheme, getBotTheme, onAccentForTheme } from "@/lib/theme";
import { notificationPermission } from "@/lib/push";
import { cn } from "@/lib/utils";
import { botStatus } from "./BotBits";
import { ChromeIcon } from "./Art";
import { Icon } from "./Icon";
import { BOT_SETTINGS_PAGES, BotPage } from "./bots/BotPages";
import { SharedMemoryScreen, sharedMemoryCount } from "./bots/SharedMemoryScreen";
import { APP_SETTINGS_GROUPS } from "./AppSettingsPanel";

function themeStyle(bot: Bot): CSSProperties {
  const theme = getBotTheme(bot.theme);
  return {
    "--bot-accent": theme.hex,
    "--on-accent": onAccentForTheme(theme.id),
  } as CSSProperties;
}

/** Mobile Bots: Shared memory first, then one card per bot with a 2x3 page grid. */
export function MobileBotsPanel({
  view,
  botId,
  page,
}: {
  view: "overview" | "shared" | "bot";
  botId?: string;
  page?: BotSettingsPage;
}) {
  const state = useAppState();
  const store = useAppStore();
  const [openId, setOpenId] = useState<string | null>(null);

  if (view === "shared") return <SharedMemoryScreen />;
  const detailBot = view === "bot" ? state.bots.find((bot) => bot.id === botId) : undefined;
  if (detailBot) {
    return (
      <div className="mBotDetail" style={themeStyle(detailBot)}>
        <BotPage bot={detailBot} page={page ?? "identity"} hideHead />
      </div>
    );
  }

  const sharedCount = sharedMemoryCount(state.memories);
  return (
    <div className="mBots">
      <button
        type="button"
        className="mSharedRow"
        onClick={() => store.openScreen({ name: "bots", view: "shared" })}
      >
        <ChromeIcon name="memory" size={36} />
        <span className="grow">
          <b>Shared memory</b>
          <small>
            All bots · {sharedCount} {sharedCount === 1 ? "note" : "notes"}
          </small>
        </span>
        <span className="mCount" aria-hidden="true">
          {sharedCount}
        </span>
        <Icon name="right" size={17} />
      </button>
      <div className="mGroupLabel">Your bots</div>
      {state.bots.map((bot) => {
        const expanded = openId === bot.id;
        return (
          <div
            key={bot.id}
            className={cn("mBotCard", expanded && "is-open")}
            style={themeStyle(bot)}
          >
            <button
              type="button"
              className="mBotHead"
              aria-label={`${bot.name} settings`}
              aria-expanded={expanded}
              onClick={() => setOpenId(expanded ? null : bot.id)}
            >
              <img src={avatarForTheme(bot.theme)} alt="" width={44} height={44} />
              <span className="grow">
                <b>{bot.name}</b>
                <small>{botStatus(bot) || bot.role}</small>
              </span>
              <Icon name="down" size={17} className={cn("mChev", expanded && "open")} />
            </button>
            {expanded ? (
              <div className="mBotGrid" role="group" aria-label={`${bot.name} settings pages`}>
                {BOT_SETTINGS_PAGES.map((item) => (
                  <button
                    key={item.page}
                    type="button"
                    className="mBotTile"
                    onClick={() =>
                      store.openScreen({
                        name: "bots",
                        view: "bot",
                        botId: bot.id,
                        page: item.page,
                      })
                    }
                  >
                    <ChromeIcon name={item.icon} size={26} />
                    <span>{item.label}</span>
                  </button>
                ))}
              </div>
            ) : null}
          </div>
        );
      })}
    </div>
  );
}

function computersHint(state: Pick<AppState, "machines" | "machinesAvailable">): string | undefined {
  if (!state.machinesAvailable) return undefined;
  if (state.machines.length === 0) return "No computers yet";
  let connected = 0;
  let disconnected = 0;
  let checking = 0;
  for (const machine of state.machines) {
    const status = machineConnectionStatus(machine);
    if (status === "connected") connected += 1;
    else if (status === "disconnected") disconnected += 1;
    else checking += 1;
  }
  const parts: string[] = [];
  if (connected) parts.push(`${connected} connected`);
  if (disconnected) parts.push(`${disconnected} not connected`);
  if (checking) parts.push(`${checking} checking`);
  return parts.join(" · ");
}

/** Mobile Settings hub: This bot / All bots scope switch over the same groups as desktop. */
export function MobileSettingsHub({ scope = "app" }: { scope?: "bot" | "app" }) {
  const state = useAppState();
  const store = useAppStore();
  const bot = getActiveBot(state);

  // The scope lives on the hub's stack entry so Back from a page restores it.
  function setScope(next: "bot" | "app"): void {
    store.replaceScreen({ name: "appSettings", page: "providers", hub: true, scope: next });
  }

  const connections = CLOUD_CONNECTION_IDS.map((id) => state.cloud[id].state);
  const connected = connections.filter((s) => ["connected", "keys", "credits", "stored"].includes(s));
  const attention = connections.filter((s) => ["expired", "rejected", "unreachable"].includes(s));
  const { push, usage } = state;
  const limit = usage?.settings.dailyLimit;
  // Hints only use state that is already loaded; unloaded data shows no hint.
  const hints: Partial<Record<AppSettingsPage, string>> = {
    providers: [
      connected.length ? `${connected.length} connected` : null,
      attention.length ? `${attention.length} ${attention.length === 1 ? "needs" : "need"} attention` : null,
    ]
      .filter(Boolean)
      .join(" · "),
    connectors: state.connectors
      ? state.connectors.length
        ? `${state.connectors.filter((connector) => connector.status === "ready").length} ready`
        : "None yet"
      : undefined,
    secrets: state.secrets?.requests.length
      ? `${state.secrets.requests.length} waiting`
      : undefined,
    computers: computersHint(state),
    notifications:
      push?.available && push.deviceSubscribed && notificationPermission() === "granted"
        ? "On"
        : undefined,
    usage:
      usage && limit
        ? `Today ${Math.round(((limit.kind === "tokens" ? usage.today.totalTokens : usage.today.costUsd) / limit.amount) * 100)}%`
        : undefined,
  };

  return (
    <div className="mSettings">
      <div className="mScope" role="tablist" aria-label="Settings scope">
        <button
          type="button"
          role="tab"
          aria-selected={scope === "bot"}
          className={cn("mScopeTab", scope === "bot" && "is-on")}
          onClick={() => setScope("bot")}
        >
          <img src={avatarForTheme(bot.theme)} alt="" width={26} height={26} />
          This bot
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={scope === "app"}
          className={cn("mScopeTab", scope === "app" && "is-on")}
          onClick={() => setScope("app")}
        >
          {state.bots.length > 0 ? (
            <span className="mScopeFaces" aria-hidden="true">
              {state.bots.slice(0, state.bots.length > 5 ? 4 : 5).map((b) => (
                <img key={b.id} src={avatarForTheme(b.theme)} alt="" width={18} height={18} />
              ))}
              {state.bots.length > 5 ? <i>+{state.bots.length - 4}</i> : null}
            </span>
          ) : null}
          All bots
        </button>
      </div>

      {scope === "bot" ? (
        <div className="mList" style={themeStyle(bot)}>
          <div className="mGroupLabel">{bot.name}</div>
          {BOT_SETTINGS_PAGES.map((item) => (
            <button
              key={item.page}
              type="button"
              className="mRow"
              onClick={() =>
                store.openScreen({ name: "bots", view: "bot", botId: bot.id, page: item.page })
              }
            >
              <ChromeIcon name={item.icon} size={40} />
              <span className="grow">
                <b>{item.label}</b>
              </span>
              <Icon name="right" size={17} />
            </button>
          ))}
        </div>
      ) : (
        <div className="mList">
          {APP_SETTINGS_GROUPS.map((group) => (
            <Fragment key={group.label}>
              <div className="mGroupLabel">{group.label}</div>
              {group.items.map((item) => (
                <button
                  key={item.page}
                  type="button"
                  className="mRow"
                  onClick={() => store.openScreen({ name: "appSettings", page: item.page })}
                >
                  <ChromeIcon name={item.icon} size={40} />
                  <span className="grow">
                    <b>{item.label}</b>
                    {hints[item.page] ? <small>{hints[item.page]}</small> : null}
                  </span>
                  <Icon name="right" size={17} />
                </button>
              ))}
            </Fragment>
          ))}
        </div>
      )}
    </div>
  );
}
