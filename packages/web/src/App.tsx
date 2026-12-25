import { type CSSProperties, useEffect } from "react";
import { AppStoreContext, useAppState, useAppStore } from "@/lib/AppContext";
import { createAppStore, getActiveBot, getActiveSession, type AppStore } from "@/lib/store";
import { useAppearanceSync } from "@/lib/appearance";
import { saveLastBotId } from "@/lib/last-bot";
import { darkSurfaceAccent, getBotTheme, lightSurfaceAccent, onAccentForTheme } from "@/lib/theme";
import { Header } from "@/components/Header";
import { MobileChatHeader } from "@/components/MobileChatHeader";
import { MOBILE_QUERY, useMediaQuery } from "@/lib/useMediaQuery";
import { Sidebar } from "@/components/Sidebar";
import { Thread } from "@/components/Thread";
import { Deck } from "@/components/deck/Deck";
import { Composer } from "@/components/Composer";
import { ModalHost } from "@/components/ModalHost";
import { BootScreen, OnboardingScreen, SignInPage } from "@/components/LiveScreens";
import { PasskeyNotices } from "@/components/PasskeyNotices";
import { PasskeyStepScreen } from "@/components/PasskeyStepScreen";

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

function UsageNotices() {
  const state = useAppState();
  const store = useAppStore();
  const notices = state.usageNotices ?? [];
  if (notices.length === 0) return null;
  return (
    <div className="usageNotices" aria-label="Usage notices">
      {notices.map((notice) => (
        <div className="usageNotice" role="status" key={notice.id}>
          <span>
            <b>Usage notice</b> Today reached {notice.level}% of your daily{" "}
            {notice.kind === "tokens" ? "token" : "cost"} limit. Runs stop only when the
            hard stop is on.
          </span>
          <button
            type="button"
            aria-label="Dismiss usage notice"
            onClick={() => void store.acknowledgeUsageNotices([notice.id])}
          >
            Dismiss
          </button>
        </div>
      ))}
    </div>
  );
}

function AppView() {
  const state = useAppState();
  const store = useAppStore();
  const isMobile = useMediaQuery(MOBILE_QUERY);
  const bot = getActiveBot(state);
  const theme = getBotTheme(bot.theme);
  const style = {
    "--accent": theme.hex,
    "--accent-ink": lightSurfaceAccent(theme.id),
    "--accent-bright": darkSurfaceAccent(theme.id),
    "--tint": `color-mix(in srgb, ${theme.hex} 14%, var(--paper))`,
    "--on-accent": onAccentForTheme(theme.id),
  } as CSSProperties;

  useEffect(() => {
    document.documentElement.style.setProperty("--accent", theme.hex);
    document.documentElement.style.setProperty(
      "--tint",
      `color-mix(in srgb, ${theme.hex} 14%, var(--paper))`,
    );
  }, [theme.hex]);

  // The next loading or sign-in page shows this bot's character.
  useEffect(() => {
    if (state.mode === "live" && state.auth === "ready" && bot.id) saveLastBotId(theme.id);
  }, [state.mode, state.auth, bot.id, theme.id]);

  // Track the visual viewport so the mobile shell shrinks with the software
  // keyboard instead of letting the composer hide behind it.
  useEffect(() => {
    const viewport = window.visualViewport;
    if (!viewport) return;
    const update = () => {
      document.documentElement.style.setProperty(
        "--mobile-vh",
        `${Math.round(viewport.height)}px`,
      );
    };
    update();
    viewport.addEventListener("resize", update);
    viewport.addEventListener("scroll", update);
    return () => {
      viewport.removeEventListener("resize", update);
      viewport.removeEventListener("scroll", update);
      document.documentElement.style.removeProperty("--mobile-vh");
    };
  }, []);

  const session = getActiveSession(state);
  const sessionId = session?.id ?? "";
  const deckOpen = state.deckOpen === true;
  useEffect(() => {
    if (state.mode !== "live" || state.auth !== "ready" || !bot.id || !sessionId) return;
    // On the Deck no chat is on screen, so none counts as being read.
    if (deckOpen) return;
    let visible = document.visibilityState === "visible";
    const send = () => store.setSessionPresence(bot.id, sessionId, visible);
    send();
    const onVisibility = () => {
      visible = document.visibilityState === "visible";
      send();
    };
    const timer = window.setInterval(() => {
      if (visible) send();
    }, 30_000);
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", onVisibility);
      store.setSessionPresence(bot.id, sessionId, false);
    };
  }, [store, state.mode, state.auth, bot.id, sessionId, deckOpen]);

  return (
    <div className="appRoot" style={style} data-bot={bot.id} data-theme={theme.id}>
      <div className="frame">
        <Sidebar />
        <main>
          {deckOpen ? null : isMobile ? <MobileChatHeader /> : <Header />}
          <PasskeyNotices />
          <UsageNotices />
          {deckOpen ? (
            <Deck key={bot.id} bot={bot} />
          ) : (
            <>
              <Thread />
              <footer>
                <Composer />
              </footer>
            </>
          )}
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
    if (state.passkeyStep) return <PasskeyStepScreen step={state.passkeyStep} />;
    if (state.bots.length === 0) {
      return (
        <>
          <PasskeyNotices />
          <OnboardingScreen />
          <ModalHost />
        </>
      );
    }
  }
  return <AppView />;
}

export function App({ store }: { store?: AppStore } = {}) {
  useAppearanceSync();
  const appStore = store ?? getDefaultStore();
  return (
    <AppStoreContext.Provider value={appStore}>
      <AppGate />
      <Toast />
    </AppStoreContext.Provider>
  );
}

export default App;
