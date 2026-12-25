import { createRoot } from "react-dom/client";
import { parseReplyText } from "@tinybots/protocol";
import {
  CARD_FIXTURES,
  REPLY_SCENARIOS,
  cardFixture,
  renderCardReply,
} from "../../protocol/test/fixtures/cards";
import { ReplyBlocks } from "@/components/ReplyContent";
import { AppStoreContext } from "@/lib/AppContext";
import { applyAppearance } from "@/lib/appearance";
import { createAppStore } from "@/lib/store";
import "@/index.css";

const params = new URLSearchParams(window.location.search);
const requestedScheme = params.get("scheme");
if (requestedScheme === "light" || requestedScheme === "dark") {
  try {
    localStorage.setItem("tinybots.appearance", requestedScheme);
  } catch {
    // The harness still renders with the requested CSS attributes below.
  }
  document.documentElement.dataset.scheme = requestedScheme;
  document.documentElement.style.colorScheme = requestedScheme;
}
applyAppearance();
const cardId = params.get("card") ?? CARD_FIXTURES[0]!.id;
const store = createAppStore();
const scenario = REPLY_SCENARIOS[cardId];
const parsed = parseReplyText(
  scenario
    ? scenario()
    : renderCardReply(cardFixture(cardId).spec, { prose: "Here is your card." }),
);

declare global {
  interface Window {
    __cardsReady?: boolean;
    __cardInfo?: { id: string; scheme: string };
  }
}

function App() {
  return (
    <AppStoreContext.Provider value={store}>
      <div className="appRoot" data-theme="mint-deep">
        <main
          style={{
            minHeight: "100vh",
            padding: "24px",
            display: "block",
            background: "var(--frost)",
          }}
        >
          <div
            className="bubble"
            style={{ maxWidth: "520px", margin: "0 auto", whiteSpace: "normal" }}
          >
            <ReplyBlocks blocks={parsed.blocks} />
          </div>
        </main>
      </div>
    </AppStoreContext.Provider>
  );
}

createRoot(document.getElementById("root")!).render(<App />);
window.__cardsReady = true;
window.__cardInfo = { id: cardId, scheme: params.get("scheme") ?? "light" };
