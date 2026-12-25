import { useAppState, useAppStore } from "@/lib/AppContext";
import {
  CLOUD_CONNECTION_IDS,
  statusOf,
  type AppSettingsPage,
  type CloudConnectionId,
} from "@/lib/api";
import { cn } from "@/lib/utils";
import {
  APPEARANCE_OPTIONS,
  setAppearance,
  useAppearancePreference,
} from "@/lib/appearance";
import { ChromeIcon, type ChromeIconName } from "./Art";
import { Icon } from "./Icon";
import { ConnectorListScreen } from "./ConnectorScreens";
import { ConnectionsScreen } from "./screens/ComputersScreens";
import { DevicesScreen } from "./LiveScreens";
import { NotificationsScreen } from "./screens/NotificationsScreen";
import { UsageScreen } from "./screens/UsageScreens";
import { ExportScreen } from "./screens/ExportScreens";
import { SecretsScreen } from "./screens/SecretsScreen";

interface AppSettingsItem {
  page: AppSettingsPage;
  label: string;
  icon: ChromeIconName;
}

export const APP_SETTINGS_GROUPS: ReadonlyArray<{
  label: string;
  items: ReadonlyArray<AppSettingsItem>;
}> = [
  {
    label: "Connections",
    items: [
      { page: "providers", label: "AI providers", icon: "model" },
      { page: "connectors", label: "Connectors", icon: "connectors" },
      { page: "secrets", label: "Secrets", icon: "permissions" },
      { page: "computers", label: "Computers", icon: "computers" },
    ],
  },
  {
    label: "Personal & security",
    items: [
      { page: "security", label: "Sign-in & security", icon: "permissions" },
      { page: "notifications", label: "Notifications", icon: "chat" },
      { page: "appearance", label: "Appearance", icon: "theme" },
    ],
  },
  {
    label: "Shared data & usage",
    items: [
      { page: "usage", label: "Usage & budget", icon: "usage" },
      { page: "export", label: "Data & export", icon: "files" },
    ],
  },
];

export function appSettingsItem(page: AppSettingsPage): AppSettingsItem {
  for (const group of APP_SETTINGS_GROUPS) {
    const found = group.items.find((item) => item.page === page);
    if (found) return found;
  }
  return { page, label: "App settings", icon: "settings" };
}

function providerIcon(connectionId: CloudConnectionId): ChromeIconName {
  return connectionId === "gateway" ? "model" : "connectors";
}

function AppearanceScreen() {
  const preference = useAppearancePreference();
  return (
    <>
      <p>Choose how tinybots looks on this device.</p>
      <div className="choices" role="group" aria-label="Appearance">
        {APPEARANCE_OPTIONS.map((option) => (
          <button
            key={option.value}
            type="button"
            className={cn("pill", preference === option.value && "primary")}
            aria-pressed={preference === option.value}
            onClick={() => setAppearance(option.value)}
          >
            {option.label}
          </button>
        ))}
      </div>
    </>
  );
}

/** Every connection at a glance, with the bots that use it. Read-only: the
 * detail screen owns keys, models and disconnect. */
function ProvidersPage() {
  const state = useAppState();
  const store = useAppStore();

  return (
    <>
      {CLOUD_CONNECTION_IDS.map((connectionId) => {
        const connection = state.cloud[connectionId];
        const unavailable = connectionId === "gateway" && state.aiGateway?.available === false;
        const usedBy = state.bots
          .filter((bot) => bot.modelSet !== false && bot.model === connectionId)
          .map((bot) => bot.name);
        return (
          <button
            key={connectionId}
            type="button"
            className="row appSettingsProvider"
            disabled={unavailable}
            aria-disabled={unavailable}
            onClick={() => {
              if (!unavailable) store.openScreen({ name: "cloud", connectionId });
            }}
          >
            <ChromeIcon name={providerIcon(connectionId)} size={38} />
            <span className="grow">
              <b>{connection.name}</b>
              <small>
                {unavailable
                  ? state.aiGateway?.notice ??
                    "Cloudflare AI Gateway needs the Worker AI binding. Configure an AI binding in Cloudflare."
                  : `${statusOf(connection)}${connection.model ? ` · ${connection.model}` : ""}`}
              </small>
              <small className="appSettingsUsedBy">
                {usedBy.length ? `Used by ${usedBy.join(", ")}` : "Unused"}
              </small>
            </span>
            <Icon name="right" size={17} />
          </button>
        );
      })}
    </>
  );
}

export function AppSettingsPageBody({ page }: { page: AppSettingsPage }) {
  switch (page) {
    case "providers":
      return <ProvidersPage />;
    case "connectors":
      return <ConnectorListScreen />;
    case "secrets":
      return <SecretsScreen />;
    case "computers":
      return <ConnectionsScreen />;
    case "security":
      return <DevicesScreen />;
    case "notifications":
      return <NotificationsScreen />;
    case "appearance":
      return <AppearanceScreen />;
    case "usage":
      return <UsageScreen />;
    case "export":
      return <ExportScreen />;
    default:
      return null;
  }
}

export function AppSettingsPanel({ page }: { page: AppSettingsPage }) {
  const store = useAppStore();
  const active = appSettingsItem(page);

  return (
    <div className="appSettingsPanel">
      <nav className="appSettingsRail" aria-label="App settings">
        <div className="appSettingsRailScroll">
          {APP_SETTINGS_GROUPS.map((group) => (
            <div className="appSettingsGroup" key={group.label}>
              <div className="appSettingsGroupLabel">{group.label}</div>
              {group.items.map((item) => (
                <button
                  key={item.page}
                  type="button"
                  className={cn("appSettingsNav", page === item.page && "active")}
                  aria-current={page === item.page ? "page" : undefined}
                  onClick={() => store.openAppSettings(item.page)}
                >
                  <ChromeIcon name={item.icon} size={26} />
                  <span>{item.label}</span>
                </button>
              ))}
            </div>
          ))}
        </div>
      </nav>
      <section
        className="appSettingsBody"
        aria-label={active.label}
        data-testid="app-settings-page"
      >
        <h3 className="settingsPaneTitle">{active.label}</h3>
        <AppSettingsPageBody page={page} />
      </section>
    </div>
  );
}
