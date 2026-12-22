import { useAppState, useAppStore } from "@/lib/AppContext";
import type { AppState, Screen } from "@/lib/api";
import { getBot } from "@/lib/store";
import { Sheet } from "./ui/sheet";
import {
  ApprovalScreen,
  BotsSheetBody,
  ConnectionsScreen,
  MachineDetailScreen,
  MachineNotesScreen,
  ManageAccessScreen,
  PairScreen,
} from "./screens/ComputersScreens";
import {
  ChatGptSignInScreen,
  CloudScreen,
  CustomReplaceScreen,
  MemoryEditScreen,
  MemoryScreen,
  MemorySourceScreen,
  LimitsScreen,
  ModelScreen,
  SettingsScreen,
  SoulScreen,
  ThemeScreen,
} from "./screens/SettingsScreens";
import { CreateBotScreen, DevicesScreen, SessionScreen } from "./LiveScreens";
import { ConnectorDetailScreen, ConnectorListScreen } from "./ConnectorScreens";
import { RoutineEditScreen, RoutinesScreen } from "./screens/RoutinesScreens";
import { UsageScreen } from "./screens/UsageScreens";
import { ExportScreen } from "./screens/ExportScreens";
import { NotificationsScreen } from "./screens/NotificationsScreen";
import { Icon } from "./Icon";
import { BotsPanel } from "./BotsPanel";
import { AppSettingsPanel, appSettingsItem } from "./AppSettingsPanel";
import { cn } from "@/lib/utils";

function titleForScreen(screen: Screen, state: AppState): string {
  switch (screen.name) {
    case "bots": {
      if (!("view" in screen)) return "Bots and sessions";
      if (screen.view === "shared") return "Shared memory";
      if (screen.view === "bot") {
        return state.bots.find((bot) => bot.id === screen.botId)?.name ?? "Bots";
      }
      return "Bots";
    }
    case "appSettings":
      return appSettingsItem(screen.page).label;
    case "computers":
      return "Computers";
    case "botComputers":
      return `Computers for ${getBot(state, screen.botId).name}`;
    case "machine":
      return state.machines.find((machine) => machine.id === screen.machineId)?.name ?? "Computer";
    case "machineNotes":
      return "Machine notes";
    case "manageAccess":
      return "Manage agent access";
    case "settings":
    case "soul":
    case "memory":
    case "model":
    case "theme":
      return "Settings";
    case "limits":
      return "Limits";
    case "connectors":
      return "Connectors";
    case "connector":
      return (
        state.connectors?.find((connector) => connector.id === screen.connectorId)?.name ??
        "Connector"
      );
    case "cloud":
      return state.cloud[screen.connectionId].name;
    case "chatgptSignIn":
      return state.cloud.chatgpt.name;
    case "customReplace":
      return state.cloud.custom.name;
    case "memorySource":
      return "Source message";
    case "memoryEdit":
      return "Edit memory";
    case "pair":
      return "Add computer";
    case "approval":
      return "Approve computer";
    case "createBot":
      return "New bot";
    case "session":
      return "Chat settings";
    case "devices":
      return "Devices";
    case "notifications":
      return "Notifications";
    case "routines":
      return "Routines";
    case "routineEdit":
      return screen.routineId ? "Edit routine" : "New routine";
    case "usage":
      return "Usage";
    case "export":
      return "Export data";
    default:
      return "tinybots";
  }
}

function bodyForScreen(screen: Screen) {
  switch (screen.name) {
    case "bots":
      return "view" in screen ? (
        <BotsPanel view={screen.view} botId={screen.botId} page={screen.page} />
      ) : (
        <BotsSheetBody />
      );
    case "appSettings":
      return <AppSettingsPanel page={screen.page} />;
    case "computers":
      return <ConnectionsScreen />;
    case "botComputers":
      return <ConnectionsScreen forBotId={screen.botId} />;
    case "machine":
      return <MachineDetailScreen machineId={screen.machineId} />;
    case "machineNotes":
      return <MachineNotesScreen machineId={screen.machineId} />;
    case "manageAccess":
      return <ManageAccessScreen machineId={screen.machineId} />;
    case "settings":
      return <SettingsScreen />;
    case "soul":
      return <SoulScreen />;
    case "memory":
      return <MemoryScreen />;
    case "model":
      return <ModelScreen />;
    case "theme":
      return <ThemeScreen />;
    case "limits":
      return <LimitsScreen />;
    case "connectors":
      return <ConnectorListScreen />;
    case "connector":
      return <ConnectorDetailScreen connectorId={screen.connectorId} />;
    case "cloud":
      return <CloudScreen connectionId={screen.connectionId} />;
    case "chatgptSignIn":
      return <ChatGptSignInScreen />;
    case "customReplace":
      return <CustomReplaceScreen />;
    case "memorySource":
      return <MemorySourceScreen memoryId={screen.memoryId} />;
    case "memoryEdit":
      return <MemoryEditScreen memoryId={screen.memoryId} />;
    case "pair":
      return <PairScreen />;
    case "approval":
      return <ApprovalScreen />;
    case "createBot":
      return <CreateBotScreen />;
    case "session":
      return <SessionScreen />;
    case "devices":
      return <DevicesScreen />;
    case "notifications":
      return <NotificationsScreen />;
    case "routines":
      return <RoutinesScreen botId={screen.botId} />;
    case "routineEdit":
      return <RoutineEditScreen botId={screen.botId} routineId={screen.routineId} />;
    case "usage":
      return <UsageScreen />;
    case "export":
      return <ExportScreen />;
    default:
      return null;
  }
}

export function ModalHost() {
  const state = useAppState();
  const store = useAppStore();
  const screen = state.modalStack.at(-1);
  if (!screen) return null;
  const showBack = state.modalStack.length > 1;
  const isCloudDetail =
    screen.name === "cloud" || screen.name === "chatgptSignIn" || screen.name === "customReplace";
  const isLineup = screen.name === "createBot" || screen.name === "theme";
  const isSettingsPanel =
    screen.name === "appSettings" || (screen.name === "bots" && "view" in screen);

  return (
    <Sheet
      isOpen
      onOpenChange={(open) => {
        if (!open) store.closeModal();
      }}
      className={cn(
        isCloudDetail && "cloudDetail",
        isLineup && "lineupModal",
        isSettingsPanel && "settingsPanelModal",
      )}
    >
      <div className="modalHead">
        {showBack ? (
          <button
            type="button"
            className="round"
            aria-label="Back"
            onClick={() => store.backScreen()}
          >
            <Icon name="back" size={19} />
          </button>
        ) : null}
        <h2 id="modal-title">{titleForScreen(screen, state)}</h2>
        <button
          type="button"
          className="round"
          aria-label="Close"
          onClick={() => store.closeModal()}
        >
          <Icon name="x" size={19} />
        </button>
      </div>
      <div className="content">{bodyForScreen(screen)}</div>
    </Sheet>
  );
}
