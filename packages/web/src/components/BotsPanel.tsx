import { type CSSProperties, type RefObject, useEffect, useRef } from "react";
import { useAppState, useAppStore } from "@/lib/AppContext";
import type { Bot, BotSettingsPage, BotsView } from "@/lib/api";
import { avatarForTheme, getBotTheme, onAccentForTheme } from "@/lib/theme";
import { cn } from "@/lib/utils";
import { botStatus } from "./BotBits";
import { ChromeIcon } from "./Art";
import { Icon } from "./Icon";
import { BOT_SETTINGS_PAGES, BotPage } from "./bots/BotPages";
import { SharedMemoryScreen, sharedMemoryCount } from "./bots/SharedMemoryScreen";

function themeStyle(bot: Bot): CSSProperties {
  const theme = getBotTheme(bot.theme);
  return {
    "--bot-accent": theme.hex,
    "--on-accent": onAccentForTheme(theme.id),
  } as CSSProperties;
}

function AccordionRow({
  bot,
  expanded,
  activePage,
  expandedRef,
}: {
  bot: Bot;
  expanded: boolean;
  activePage: BotSettingsPage;
  expandedRef: RefObject<HTMLDivElement | null>;
}) {
  const store = useAppStore();
  return (
    <div
      ref={expanded ? expandedRef : undefined}
      className={cn("botAccordion", expanded && "expanded")}
      style={themeStyle(bot)}
    >
      <button
        type="button"
        className={cn("botAccordionHead", expanded && "active")}
        aria-label={`${bot.name} settings`}
        aria-expanded={expanded}
        aria-controls={`bot-subnav-${bot.id}`}
        onClick={() =>
          expanded ? store.openBots("overview") : store.expandBotsBot(bot.id)
        }
      >
        <img
          className="botAccordionAvatar"
          src={avatarForTheme(bot.theme)}
          width={30}
          height={30}
          alt=""
        />
        <span className="botAccordionText">
          <b>{bot.name}</b>
          <small>{botStatus(bot) || bot.role}</small>
        </span>
        <Icon name="down" size={16} className={cn("botAccordionChev", expanded && "open")} />
      </button>
      {expanded ? (
        <div
          className="botSubnav"
          id={`bot-subnav-${bot.id}`}
          role="group"
          aria-label={`${bot.name} settings pages`}
        >
          {BOT_SETTINGS_PAGES.map((item) => (
            <button
              key={item.page}
              type="button"
              className={cn("botSubitem", activePage === item.page && "active")}
              aria-current={activePage === item.page ? "page" : undefined}
              onClick={() => store.expandBotsBot(bot.id, item.page)}
            >
              <ChromeIcon name={item.icon} size={24} />
              <span>{item.label}</span>
            </button>
          ))}
        </div>
      ) : null}
    </div>
  );
}

function BotsOverview() {
  const state = useAppState();
  const store = useAppStore();
  return (
    <section className="botsOverview" aria-label="Bots overview">
      {state.bots.map((bot) => (
        <button
          key={bot.id}
          type="button"
          className="botsPickCard"
          style={themeStyle(bot)}
          onClick={() => store.expandBotsBot(bot.id)}
        >
          <img className="botsPickAvatar" src={avatarForTheme(bot.theme)} alt="" />
          <span className="grow">
            <b>
              {bot.name}
              {state.activeBotId === bot.id ? (
                <span className="botsCurrentChip">Current chat</span>
              ) : null}
            </b>
            <small>{botStatus(bot) || bot.role}</small>
          </span>
          <span className="botsPickGo">Settings ›</span>
        </button>
      ))}
    </section>
  );
}

export function BotsPanel({
  view,
  botId,
  page,
}: {
  view: BotsView;
  botId?: string;
  page?: BotSettingsPage;
}) {
  const state = useAppState();
  const store = useAppStore();
  const expanded = view === "bot" ? state.bots.find((bot) => bot.id === botId) : undefined;
  const activePage = page ?? "identity";
  const expandedRef = useRef<HTMLDivElement | null>(null);

  // Keep the expanded bot and all six of its sub-items inside the rail.
  useEffect(() => {
    expandedRef.current?.scrollIntoView?.({ block: "nearest" });
  }, [expanded?.id, activePage]);

  return (
    <div className="botsPanel">
      <div className="botsRail">
        <div className="botsRailHead">
          <ChromeIcon name="bots" size={32} />
          <div>
            <div className="kicker">tinybots Hub</div>
            <h3>Bots</h3>
          </div>
        </div>
        <div className="botsRailScroll">
          <button
            type="button"
            className={cn("botsSharedRow", view === "shared" && "active")}
            aria-current={view === "shared" ? "page" : undefined}
            onClick={() => store.openBots("shared")}
          >
            <ChromeIcon name="memory" size={26} />
            <span className="grow">Shared memory</span>
            <small>{sharedMemoryCount(state.memories)}</small>
          </button>
          <div className="botsSep" />
          <div className="botsGroupLabel">Bots</div>
          {state.bots.map((bot) => (
            <AccordionRow
              key={bot.id}
              bot={bot}
              expanded={expanded?.id === bot.id}
              activePage={activePage}
              expandedRef={expandedRef}
            />
          ))}
        </div>
      </div>
      <div className="botsContent" style={expanded ? themeStyle(expanded) : undefined}>
        {expanded ? (
          <BotPage bot={expanded} page={activePage} />
        ) : view === "shared" ? (
          <SharedMemoryScreen />
        ) : (
          <BotsOverview />
        )}
      </div>
    </div>
  );
}
