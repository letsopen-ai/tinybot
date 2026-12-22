import { Button } from "@/components/ui/button";
import { useAppState, useAppStore } from "@/lib/AppContext";
import { cn } from "@/lib/utils";
import { ChromeIcon } from "./Art";
import { Icon } from "./Icon";

type MobileTabKey = "chat" | "bots" | "settings";

const TABS: ReadonlyArray<{ key: MobileTabKey; label: string }> = [
  { key: "chat", label: "Chat" },
  { key: "bots", label: "Bots" },
  { key: "settings", label: "Settings" },
];

function activeTab(modalStack: { name: string }[]): MobileTabKey {
  const root = modalStack[0]?.name;
  if (root === "bots") return "bots";
  if (root === "appSettings") return "settings";
  return "chat";
}

export function MobileTabs() {
  const state = useAppState();
  const store = useAppStore();
  const active = activeTab(state.modalStack);

  function navigate(key: MobileTabKey): void {
    if (key === "chat") store.closeModal();
    else if (key === "bots") store.openBots("overview");
    else store.openAppSettings("providers");
  }

  return (
    <nav className="mobileTabs" aria-label="Workspace">
      {TABS.map((tab) => (
        <Button
          key={tab.key}
          className={cn("mobileTab", active === tab.key && "active")}
          aria-current={active === tab.key ? "page" : undefined}
          onPress={() => navigate(tab.key)}
        >
          {tab.key === "bots" ? (
            <ChromeIcon name="bots" size={18} />
          ) : (
            <Icon name={tab.key} size={17} />
          )}
          {tab.label}
        </Button>
      ))}
    </nav>
  );
}
