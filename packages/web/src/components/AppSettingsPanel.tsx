import { useAppStore } from "@/lib/AppContext";
import type { AppSettingsPage } from "@/lib/api";
import { cn } from "@/lib/utils";
import { ChromeIcon, type ChromeIconName } from "./Art";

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
      { page: "computers", label: "Computers", icon: "computers" },
    ],
  },
  {
    label: "Personal & security",
    items: [
      { page: "security", label: "Sign-in & security", icon: "permissions" },
      { page: "notifications", label: "Notifications", icon: "settings" },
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

export function AppSettingsPanel({ page }: { page: AppSettingsPage }) {
  const store = useAppStore();
  const active = appSettingsItem(page);

  return (
    <div className="appSettingsPanel">
      <nav className="appSettingsRail" aria-label="App settings">
        <div className="appSettingsRailHead">
          <ChromeIcon name="settings" size={30} />
          <div>
            <div className="kicker">tinybots Hub</div>
            <h3>App settings</h3>
          </div>
        </div>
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
        <div className="appSettingsPlaceholder">
          <ChromeIcon name={active.icon} size={56} />
          <b>{active.label}</b>
        </div>
      </section>
    </div>
  );
}
