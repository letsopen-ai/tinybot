import { Button } from "@/components/ui/button";
import { useAppState, useAppStore } from "@/lib/AppContext";
import { cn } from "@/lib/utils";
import { Icon, type IconName } from "./Icon";

const TABS: ReadonlyArray<{ key: string; label: string; icon: IconName }> = [
  { key: "chat", label: "Chat", icon: "chat" },
  { key: "computers", label: "Computers", icon: "screen" },
  { key: "model", label: "Model", icon: "model" },
  { key: "memory", label: "Memory", icon: "memory" },
];

export function MobileTabs() {
  const state = useAppState();
  const store = useAppStore();
  const top = state.modalStack.at(-1)?.name;
  const active =
    top === undefined
      ? "chat"
      : top === "computers" || top === "botComputers" || top === "machine"
        ? "computers"
        : top === "model" || top === "cloud" || top === "chatgptSignIn" || top === "customReplace"
          ? "model"
          : top === "memory" || top === "memorySource" || top === "memoryEdit"
            ? "memory"
            : top === "theme"
              ? "model"
              : "chat";

  function navigate(key: string): void {
    if (key === "chat") store.closeModal();
    else if (key === "computers") store.openRoot({ name: "computers" });
    else if (key === "model") store.openSettingsSection("model", true);
    else if (key === "memory") store.openSettingsSection("memory", true);
  }

  const tabs =
    state.mode === "live" && state.memoriesAvailable === false
      ? TABS.filter((tab) => tab.key !== "memory")
      : TABS;
  return (
    <nav className="mobileTabs" aria-label="Workspace">
      {tabs.map((tab) => (
        <Button
          key={tab.key}
          className={cn("mobileTab", active === tab.key && "active")}
          aria-current={active === tab.key ? "page" : undefined}
          onPress={() => navigate(tab.key)}
        >
          <Icon name={tab.icon} size={17} />
          {tab.label}
        </Button>
      ))}
    </nav>
  );
}
