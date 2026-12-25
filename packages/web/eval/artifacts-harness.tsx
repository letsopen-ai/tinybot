import type { CSSProperties } from "react";
import { createRoot } from "react-dom/client";
import type { ReplyBlock } from "@tinybots/protocol";
import { Composer } from "@/components/Composer";
import { ReplyBlocks } from "@/components/ReplyContent";
import { AppStoreContext } from "@/lib/AppContext";
import { applyAppearance, setAppearance } from "@/lib/appearance";
import { createApiAdapter } from "@/lib/api";
import { createDraftSuggester } from "@/lib/artifact-bridge";
import { createAppStore, getActiveSession } from "@/lib/store";
import { onAccentForTheme } from "@/lib/theme";
import "@/index.css";

// Used only by scripts/check-artifacts.mjs, which serves the frames.
window.addEventListener("error", (event) => {
  window.__error ??= String(event.error?.stack ?? event.message);
});
const params = new URLSearchParams(window.location.search);
setAppearance(params.get("scheme") === "dark" ? "dark" : "light");
applyAppearance();

const store = createAppStore({ api: createApiAdapter() });
const suggestDraft = createDraftSuggester();
const session = () => getActiveSession(store.getState());
store.setDraft(session().id, "");
const block: ReplyBlock = {
  id: "b2",
  type: "artifact",
  artifactId: params.get("artifact") ?? "",
  title: params.get("title") ?? "Artifact",
  kind: params.get("kind") === "mermaid" ? "mermaid" : "html",
};

declare global {
  interface Window {
    __error?: string;
    __artifacts?: {
      setScheme: (scheme: "light" | "dark") => void;
      draft: () => string;
      messages: () => number;
    };
  }
}

function App() {
  return (
    <AppStoreContext.Provider value={store}>
      <div
        className="appRoot"
        data-theme="mint-deep"
        style={{ "--accent": "#05CA47", "--on-accent": onAccentForTheme("mint-deep") } as CSSProperties}
      >
        <main style={{ minHeight: "100vh", padding: "16px", display: "block", background: "var(--paper)" }}>
          <div style={{ maxWidth: "860px", margin: "0 auto" }}>
            <div className="bubble">
              <ReplyBlocks
                blocks={[
                  { id: "b1", type: "text", markdown: params.get("prose") ?? "Here it is." },
                  block,
                ]}
                artifactHost={{
                  botId: "bot_harness",
                  botName: "Sunny",
                  onSuggest: (text) => store.setDraft(session().id, suggestDraft(session().draft, text)),
                }}
              />
            </div>
            <div style={{ marginTop: "16px" }}>
              <Composer />
            </div>
          </div>
        </main>
      </div>
    </AppStoreContext.Provider>
  );
}

createRoot(document.getElementById("root")!).render(<App />);
window.__artifacts = {
  setScheme: setAppearance,
  draft: () => session().draft,
  messages: () => session().messages.length,
};
