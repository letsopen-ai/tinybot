import { useEffect, useLayoutEffect, useRef } from "react";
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
} from "./screens/SettingsScreens";
import { CreateBotScreen, DevicesScreen, SessionScreen } from "./LiveScreens";
import { ConnectorDetailScreen } from "./ConnectorScreens";
import { RoutineEditScreen } from "./screens/RoutinesScreens";
import { UsageScreen } from "./screens/UsageScreens";
import { Icon } from "./Icon";
import { BotsPanel } from "./BotsPanel";
import { botSettingsPageLabel } from "./bots/BotPages";
import { AppSettingsPageBody, AppSettingsPanel, appSettingsItem } from "./AppSettingsPanel";
import { MobileBotsPanel, MobileSettingsHub } from "./MobileSettings";
import { ChromeIcon, DeckIcon } from "./Art";
import { DeckScreen } from "./DeckScreen";
import { MOBILE_QUERY, useMediaQuery } from "@/lib/useMediaQuery";
import { cn } from "@/lib/utils";

function titleForScreen(screen: Screen, state: AppState, isMobile: boolean): string {
  switch (screen.name) {
    case "bots": {
      if (!("view" in screen)) return "Bots and sessions";
      if (!isMobile) return "Bots";
      if (screen.view === "shared") return "Shared memory";
      if (screen.view === "bot") {
        // Mobile pages name themselves; the bot is shown by the page content.
        return botSettingsPageLabel(screen.page ?? "identity");
      }
      return "Bots";
    }
    case "appSettings":
      if (!isMobile) return "App settings";
      return screen.hub ? "Settings" : appSettingsItem(screen.page).label;
    case "botComputers":
      return `Computers for ${getBot(state, screen.botId).name}`;
    case "machine":
      return state.machines.find((machine) => machine.id === screen.machineId)?.name ?? "Computer";
    case "machineNotes":
      return "Machine notes";
    case "manageAccess":
      return "Manage agent access";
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
    case "routineEdit":
      return screen.routineId ? "Edit routine" : "New routine";
    case "usage":
      return "Usage";
    case "deck":
      return "Deck";
    default:
      return "tinybots";
  }
}

/** Mobile full-screen Bots and Settings: hubs and pages, not the desktop rail layout. */
function mobileBodyForScreen(screen: Screen) {
  if (screen.name === "bots" && "view" in screen) {
    return <MobileBotsPanel view={screen.view} botId={screen.botId} page={screen.page} />;
  }
  if (screen.name === "deck") return <DeckScreen />;
  if (screen.name === "appSettings") {
    return screen.hub ? (
      <MobileSettingsHub scope={screen.scope} />
    ) : (
      <section
        className="appSettingsBody"
        aria-label={appSettingsItem(screen.page).label}
        data-testid="app-settings-page"
      >
        <AppSettingsPageBody page={screen.page} />
      </section>
    );
  }
  return null;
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
    case "botComputers":
      return <ConnectionsScreen forBotId={screen.botId} />;
    case "machine":
      return <MachineDetailScreen machineId={screen.machineId} />;
    case "machineNotes":
      return <MachineNotesScreen machineId={screen.machineId} />;
    case "manageAccess":
      return <ManageAccessScreen machineId={screen.machineId} />;
    case "connector":
      return <ConnectorDetailScreen connectorId={screen.connectorId} />;
    case "cloud":
      return <CloudScreen connectionId={screen.connectionId} />;
    case "chatgptSignIn":
      return <ChatGptSignInScreen />;
    case "customReplace":
      return <CustomReplaceScreen />;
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
    case "routineEdit":
      return <RoutineEditScreen botId={screen.botId} routineId={screen.routineId} />;
    case "usage":
      return <UsageScreen />;
    default:
      return null;
  }
}

/** Screens that own the full-screen mobile chrome (hubs and pages, not sheets). */
function isFullScreenRoot(screen: Screen): boolean {
  return (
    screen.name === "appSettings" ||
    screen.name === "deck" ||
    (screen.name === "bots" && "view" in screen)
  );
}

export function ModalHost() {
  const state = useAppState();
  const store = useAppStore();
  const isMobile = useMediaQuery(MOBILE_QUERY);
  const screen = state.modalStack.at(-1);
  const deckOnDesktop = !isMobile && screen?.name === "deck";
  const contentRef = useRef<HTMLDivElement | null>(null);
  const screenKey = screen ? JSON.stringify(screen) : "";

  useLayoutEffect(() => {
    if (contentRef.current) contentRef.current.scrollTop = 0;
  }, [screenKey]);

  // Deck is a mobile surface. If the viewport widens past the breakpoint while
  // it is open, drop it instead of leaving an empty modal.
  useEffect(() => {
    if (deckOnDesktop) store.closeModal();
  }, [deckOnDesktop, store]);

  if (!screen || deckOnDesktop) return null;
  const showBack = state.modalStack.length > 1;
  const isCloudDetail =
    screen.name === "cloud" || screen.name === "chatgptSignIn" || screen.name === "customReplace";
  const isLineup = screen.name === "createBot";
  const isSettingsPanel =
    screen.name === "appSettings" || (screen.name === "bots" && "view" in screen);
  const isCompactModal =
    screen.name === "session" ||
    screen.name === "pair" ||
    screen.name === "chatgptSignIn" ||
    screen.name === "customReplace";
  const isMediumModal =
    screen.name === "botComputers" ||
    screen.name === "machine" ||
    screen.name === "machineNotes" ||
    screen.name === "manageAccess" ||
    screen.name === "approval" ||
    screen.name === "routineEdit" ||
    screen.name === "devices" ||
    screen.name === "cloud";
  const isWideModal = screen.name === "connector" || screen.name === "usage";
  const isBotsSheet = screen.name === "bots" && !("view" in screen);

  // Once a full-screen hub/page is in the stack on mobile, everything above it
  // (machine detail, connector detail, provider forms...) keeps the same
  // full-screen chrome so it does not flip back to a sheet mid-flow.
  const isMobileFull = isMobile && state.modalStack.some(isFullScreenRoot);
  const useMobileBody = isMobile && isFullScreenRoot(screen);
  const isHub =
    screen.name === "appSettings"
      ? Boolean(screen.hub)
      : screen.name === "bots" && "view" in screen && screen.view === "overview";

  return (
    <Sheet
      isOpen
      onOpenChange={(open) => {
        if (!open) store.closeModal();
      }}
      className={cn(
        isCloudDetail && "cloudDetail",
        isLineup && "lineupModal",
        isSettingsPanel && !isMobile && "settingsPanelModal",
        isCompactModal && "modalCompact",
        isMediumModal && "modalMedium",
        isWideModal && "modalWide",
        isBotsSheet && "modalSheet",
        isMobileFull && "mobileFullModal",
      )}
    >
      {isMobileFull ? (
        <div className="modalHead mobileFullHead">
          <button
            type="button"
            className="round"
            aria-label="Back"
            onClick={() => (showBack ? store.backScreen() : store.closeModal())}
          >
            <Icon name="back" size={19} />
          </button>
          {screen.name === "deck" ? <DeckIcon size={34} /> : null}
          {isHub ? (
            <ChromeIcon name={screen.name === "bots" ? "bots" : "settings"} size={34} />
          ) : null}
          <h2 id="modal-title">{titleForScreen(screen, state, isMobile)}</h2>
        </div>
      ) : (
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
          <h2 id="modal-title">{titleForScreen(screen, state, isMobile)}</h2>
          <button
            type="button"
            className="round"
            aria-label="Close"
            onClick={() => store.closeModal()}
          >
            <Icon name="x" size={19} />
          </button>
        </div>
      )}
      <div ref={contentRef} className={cn("content", isMobileFull && "mobileFullContent")}>
        {useMobileBody ? mobileBodyForScreen(screen) : bodyForScreen(screen)}
      </div>
    </Sheet>
  );
}
