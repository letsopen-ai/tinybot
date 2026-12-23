import { type CSSProperties, useState } from "react";
import { useAppState, useAppStore } from "@/lib/AppContext";
import {
  CLOUD_CONNECTION_IDS,
  statusOf,
  type AppSettingsPage,
  type Bot,
  type BotSettingsPage,
  type CloudConnectionId,
} from "@/lib/api";
import { getActiveBot } from "@/lib/store";
import { avatarForTheme, getBotTheme, onAccentForTheme } from "@/lib/theme";
import { cn } from "@/lib/utils";
import { botStatus } from "./BotBits";
import { ChromeIcon, type ChromeIconName } from "./Art";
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
        <BotPage bot={detailBot} page={page ?? "identity"} />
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

function providerIcon(connectionId: CloudConnectionId): ChromeIconName {
  return connectionId === "gateway" ? "model" : "connectors";
}

/** Mobile Settings hub: This bot / Tinybots scope switch over lists of pages. */
export function MobileSettingsHub() {
  const state = useAppState();
  const store = useAppStore();
  const bot = getActiveBot(state);
  const [scope, setScope] = useState<"bot" | "app">("app");

  function openPage(page: AppSettingsPage): void {
    store.openScreen({ name: "appSettings", page });
  }

  const hints: Partial<Record<AppSettingsPage, string>> = {
    connectors: state.connectors ? `${state.connectors.length} ready` : undefined,
    computers: `${state.machines.filter((machine) => machine.online).length} online`,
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
          Tinybots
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
          <div className="mGroupLabel">Connections</div>
          {CLOUD_CONNECTION_IDS.map((connectionId) => {
            const connection = state.cloud[connectionId];
            const unavailable = connectionId === "gateway" && state.aiGateway?.available === false;
            const usedBy = state.bots
              .filter(
                (candidate) => candidate.modelSet !== false && candidate.model === connectionId,
              )
              .map((candidate) => candidate.name);
            return (
              <button
                key={connectionId}
                type="button"
                className="mRow mProvider"
                disabled={unavailable}
                onClick={() => store.openScreen({ name: "cloud", connectionId })}
              >
                <ChromeIcon name={providerIcon(connectionId)} size={40} />
                <span className="grow">
                  <b>{connection.name}</b>
                  <small>
                    {unavailable
                      ? "Unavailable"
                      : [
                          statusOf(connection),
                          usedBy.length ? `Used by ${usedBy.join(", ")}` : null,
                        ]
                          .filter(Boolean)
                          .join(" · ")}
                  </small>
                </span>
                <Icon name="right" size={17} />
              </button>
            );
          })}
          {APP_SETTINGS_GROUPS.flatMap((group) => group.items)
            .filter((item) => item.page !== "providers")
            .map((item) => (
              <button
                key={item.page}
                type="button"
                className="mRow"
                onClick={() => openPage(item.page)}
              >
                <ChromeIcon name={item.icon} size={40} />
                <span className="grow">
                  <b>{item.label}</b>
                  {hints[item.page] ? <small>{hints[item.page]}</small> : null}
                </span>
                <Icon name="right" size={17} />
              </button>
            ))}
        </div>
      )}
    </div>
  );
}
