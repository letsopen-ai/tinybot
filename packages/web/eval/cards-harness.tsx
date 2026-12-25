import { createRoot } from "react-dom/client";
import {
  extractStreamingSpec,
  parseReplyText,
  parseStreamingReply,
  stripSpecFences,
} from "@tinybots/protocol";
import {
  CARD_FIXTURES,
  REPLY_SCENARIOS,
  cardFixture,
  renderCardReply,
} from "../../protocol/test/fixtures/cards";
import { ReplyBlocks } from "@/components/ReplyContent";
import { SpecPreview } from "@/components/SpecPreview";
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
/** A reply caught mid-stream: buttons drawn, one listed row not arrived yet. */
function streamingReply(): string {
  const add = (id: string, value: object) =>
    JSON.stringify({ op: "add", path: `/elements/${id}`, value });
  const row = (label: string, value: string) => ({
    type: "KeyValue",
    props: { label, value },
    children: [],
  });
  const button = (label: string, variant: "primary" | "subtle", message: string) => ({
    type: "ActionButton",
    props: { label, variant },
    children: [],
    on: { press: { action: "REPLY_ACTION", params: { message } } },
  });
  return [
    "Take the train: it is about as fast and far less hassle.",
    "",
    "```spec",
    '{"op":"add","path":"/root","value":"card"}',
    add("card", {
      type: "Card",
      props: { title: "Train vs flight" },
      children: ["train", "flight", "book", "more", "note"],
    }),
    add("train", row("Train", "4 h 30 min")),
    add("flight", row("Flight", "4 h with airport")),
    add("book", button("Find train times", "primary", "Find train times")),
    add("more", button("Compare prices", "subtle", "Compare the ticket prices for both")),
    "",
  ].join("\n");
}

/** A form the owner has already sent. */
const answered =
  cardId === "form_answered"
    ? {
        city: "Kyoto",
        people: 2,
        seat: "Window",
        likes: ["Food", "Hiking"],
        hotel: true,
        nights: 3,
        budget: 1400,
        day: "2026-06-12",
      }
    : undefined;
const streaming = cardId === "streaming_card" ? streamingReply() : null;
const streamSpec = streaming ? extractStreamingSpec(streaming) : null;
const scenario = REPLY_SCENARIOS[cardId];
const fixtureId = answered ? "form_card" : cardId;
const blocks =
  streaming && streamSpec
    ? parseStreamingReply(stripSpecFences(streaming, { holdPartialFence: true }), streamSpec)
    : parseReplyText(
        scenario
          ? scenario()
          : renderCardReply(cardFixture(fixtureId).spec, { prose: "Here is your card." }),
      ).blocks;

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
          {/* The thread column bubbles are sized against. */}
          <div style={{ maxWidth: "680px", margin: "0 auto" }}>
          <div
            className="bubble"
            style={{ whiteSpace: "normal" }}
          >
            <ReplyBlocks
              blocks={blocks}
              forms={{ answer: () => answered, submit: async () => ({ ok: true }) }}
              {...(streamSpec ? { live: true } : {})}
            />
            {streamSpec ? <SpecPreview {...streamSpec} /> : null}
          </div>
          </div>
        </main>
      </div>
    </AppStoreContext.Provider>
  );
}

createRoot(document.getElementById("root")!).render(<App />);
window.__cardsReady = true;
window.__cardInfo = { id: cardId, scheme: params.get("scheme") ?? "light" };
