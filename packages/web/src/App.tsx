import { type CSSProperties, useEffect } from "react";
import { AppStoreContext, useAppState, useAppStore } from "@/lib/AppContext";
import { createAppStore, getActiveBot, type AppStore } from "@/lib/store";
import { getBotTheme } from "@/lib/theme";
import { Header } from "@/components/Header";
import { Sidebar } from "@/components/Sidebar";
import { Thread } from "@/components/Thread";
import { Composer } from "@/components/Composer";
import { MobileTabs } from "@/components/MobileTabs";
import { ModalHost } from "@/components/ModalHost";
import { BootScreen, OnboardingScreen, SignInPage } from "@/components/LiveScreens";

let defaultStore: AppStore | null = null;
function getDefaultStore(): AppStore {
  if (!defaultStore) defaultStore = createAppStore();
  return defaultStore;
}

function Toast() {
  const state = useAppState();
  const store = useAppStore();
  useEffect(() => {
    if (!state.toast) return;
    const timer = setTimeout(() => store.setToast(null), 2800);
    return () => clearTimeout(timer);
  }, [state.toast, store]);
  if (!state.toast) return null;
  return (
    <div id="toast" role="status" className="show">
      {state.toast}
    </div>
  );
}

function AppView() {
  const state = useAppState();
  const bot = getActiveBot(state);
  const theme = getBotTheme(bot.theme);
  const style = {
    "--accent": theme.hex,
    "--tint": `color-mix(in srgb, ${theme.hex} 14%, var(--paper))`,
  } as CSSProperties;

  useEffect(() => {
    document.documentElement.style.setProperty("--accent", theme.hex);
    document.documentElement.style.setProperty(
      "--tint",
      `color-mix(in srgb, ${theme.hex} 14%, var(--paper))`,
    );
  }, [theme.hex]);

  return (
    <div className="appRoot" style={style} data-bot={bot.id}>
      <div className="frame">
        <Sidebar />
        <main>
          <Header />
          <Thread />
          <footer>
            <Composer />
            <MobileTabs />
          </footer>
        </main>
      </div>
      <ModalHost />
    </div>
  );
}

function AppGate() {
  const state = useAppState();
  if (state.mode === "live") {
    if (state.auth === "loading" || state.auth === "error") return <BootScreen />;
    if (state.auth === "signin") return <SignInPage />;
    if (state.bots.length === 0) return <OnboardingScreen />;
  }
  return <AppView />;
}

export function App({ store }: { store?: AppStore } = {}) {
  const appStore = store ?? getDefaultStore();
  return (
    <AppStoreContext.Provider value={appStore}>
      <AppGate />
      <Toast />
    </AppStoreContext.Provider>
  );
}

export default App;
