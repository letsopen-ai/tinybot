import { type CSSProperties, type RefObject, useEffect, useRef } from "react";
import { useAppState, useAppStore } from "@/lib/AppContext";
import type { Bot, BotSettingsPage, BotsView, MemoryItem } from "@/lib/api";
import { modelLabelForBot } from "@/lib/api";
import { avatarForTheme, getBotTheme, onAccentForTheme } from "@/lib/theme";
import { cn } from "@/lib/utils";
import { botStatus } from "./BotBits";
import { ChromeIcon, type ChromeIconName } from "./Art";
import { Icon } from "./Icon";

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

/** Shared memory keeps the legacy `ownerBotId: null` global scope. */
export function isSharedMemory(memory: MemoryItem): boolean {
  return (
    !memory.deleted &&
    (memory.scope === "global" || (memory.scope !== "bot" && memory.ownerBotId === null))
  );
}

function sharedMemoryCount(memories: MemoryItem[]): number {
  return memories.filter(isSharedMemory).length;
}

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

function SharedMemory() {
  const state = useAppState();
  const shared = state.memories.filter(isSharedMemory);
  return (
    <section className="botsPage" aria-label="Shared memory">
      <h3>Shared memory</h3>
      {shared.length === 0 ? (
        <p className="botsEmpty">Nothing shared yet.</p>
      ) : (
        <ul className="botsMemoryList" aria-label="Shared memories">
          {shared.map((memory) => (
            <li key={memory.id}>{memory.text}</li>
          ))}
        </ul>
      )}
    </section>
  );
}

function BotPage({ bot, page }: { bot: Bot; page: BotSettingsPage }) {
  const state = useAppState();
  const label = botSettingsPageLabel(page);
  const memories = state.memories.filter(
    (memory) => !isSharedMemory(memory) && memory.ownerBotId === bot.id,
  );
  const routines = (state.routines ?? []).filter((routine) => routine.botId === bot.id);
  const computers = state.machines.filter(
    (machine) => machine.botAccess === null || machine.botAccess.includes(bot.id),
  );
  const rows: Array<[string, string]> = [];
  if (page === "identity") rows.push(["Role", bot.role], ["Theme", getBotTheme(bot.theme).label]);
  if (page === "model") rows.push(["Model", modelLabelForBot(bot, state.cloud)]);
  if (page === "memory") rows.push(["Saved", String(memories.length)]);
  if (page === "access") rows.push(["Computers", String(computers.length)]);
  if (page === "routines") {
    const active = routines.filter((routine) => routine.enabled).length;
    rows.push(["Routines", String(routines.length)], ["Active", String(active)]);
  }
  if (page === "limits") {
    rows.push(
      ["Turns", bot.maxTurns ? String(bot.maxTurns) : "Default"],
      ["Tokens", bot.runTokenLimit ? String(bot.runTokenLimit) : "Default"],
      ["Cost", bot.runMoneyLimitUsd ? `$${bot.runMoneyLimitUsd}` : "Default"],
    );
  }
  return (
    <section className="botsPage" aria-label={`${bot.name} ${label}`} data-testid="bot-page">
      <div className="botsPageHead">
        <img src={avatarForTheme(bot.theme)} alt="" />
        <div>
          <b>{bot.name}</b>
          <h3>{label}</h3>
        </div>
      </div>
      <dl className="botsPageRows">
        {rows.map(([name, value]) => (
          <div key={name}>
            <dt>{name}</dt>
            <dd>{value}</dd>
          </div>
        ))}
      </dl>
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
      <div className="botsContent">
        {expanded ? (
          <BotPage bot={expanded} page={activePage} />
        ) : view === "shared" ? (
          <SharedMemory />
        ) : (
          <BotsOverview />
        )}
      </div>
    </div>
  );
}
