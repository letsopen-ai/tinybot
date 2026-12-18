import { Button } from "@/components/ui/button";
import { useAppState, useAppStore } from "@/lib/AppContext";
import { cloudIssue, noneConnected, type MemoryReceipt, type Message } from "@/lib/api";
import { getActiveBot, getActiveSession, getPinnedMachine, memoryById } from "@/lib/store";
import { ActivityPanel } from "./ActivityPanel";
import { ReplyContent } from "./ReplyContent";
import { Icon } from "./Icon";

function MemoryReceiptStrip({ receipt }: { receipt: MemoryReceipt }) {
  const state = useAppState();
  const store = useAppStore();
  const memory = memoryById(state, receipt.memoryId);
  if (!memory) return null;
  return (
    <div className={`saved${memory.deleted ? " deleted" : ""}`}>
      <Icon name="memory" size={17} />
      <span>
        {memory.deleted ? (
          "Forgotten"
        ) : (
          <>
            <b>Remembered:</b> {memory.text}
          </>
        )}
      </span>
      {memory.deleted ? (
        <Button size="sm" onPress={() => store.restoreMemory(memory.id)}>
          Restore
        </Button>
      ) : (
        <Button size="sm" onPress={() => store.undoMemory(memory.id)}>
          Undo
        </Button>
      )}
    </div>
  );
}

function FlightTicket() {
  return (
    <div className="ticket">
      <div className="scene" />
      <div className="route">
        <div>
          SFO
          <small>San Francisco</small>
        </div>
        <span />
        <div>
          HND
          <small>Tokyo Haneda</small>
        </div>
      </div>
      <div className="flight">
        <span>
          Departure<b>Tomorrow, 6:20 PM</b>
        </span>
        <span>
          Flight<b>TB 104</b>
        </span>
        <span>
          Cabin<b>Economy</b>
        </span>
      </div>
    </div>
  );
}

function MessageEntry({
  message,
  isLast,
  onReplyAction,
}: {
  message: Message;
  isLast: boolean;
  onReplyAction: (message: string) => void;
}) {
  const mine = message.role === "user";
  return (
    <div className={`entry${mine ? " mine" : ""}`}>
      <div className="bubble">
        {message.role === "assistant" && message.rich !== undefined ? (
          <ReplyContent
            payload={message.rich}
            prose={message.text}
            onReplyAction={onReplyAction}
          />
        ) : (
          message.text
        )}
      </div>
      {message.ticket && isLast ? <FlightTicket /> : null}
    </div>
  );
}

export function Thread() {
  const state = useAppState();
  const store = useAppStore();
  const bot = getActiveBot(state);
  const session = getActiveSession(state);
  const pin = getPinnedMachine(state, bot);
  const issue = cloudIssue(state.cloud[bot.model]);
  const noCloud = noneConnected(state.cloud);
  const lastMessageIndex = session.messages.length - 1;

  const sampleLabel = bot.delegateToCodex
    ? "Ask Codex to review my project"
    : bot.id === "sunny"
      ? "Check me in"
      : "Find the latest draft";
  const samplePrompt = bot.delegateToCodex
    ? "Review my project with Codex."
    : bot.id === "sunny"
      ? "Check me in. I prefer window seats on evening flights."
      : "Find the latest draft in my project folder.";
  const sampleIcon = bot.delegateToCodex
    ? "cli"
    : httpSampleIcon(bot.id);

  return (
    <div id="thread" role="log" aria-label={`${session.title} with ${bot.name}`}>
      <div className="today">Today</div>
      {session.messages.map((message, index) => {
        const receipts = session.memoryReceipts.filter(
          (receipt) => receipt.afterMessageId === message.id,
        );
        return (
          <div key={message.id}>
            <MessageEntry
              message={message}
              isLast={index === lastMessageIndex}
              onReplyAction={(text) => store.sendMessage(text, session.id)}
            />
            {receipts.map((receipt) => (
              <div className="entry receiptEntry" key={receipt.id}>
                <MemoryReceiptStrip receipt={receipt} />
              </div>
            ))}
          </div>
        );
      })}

      {session.taskReceipts.map((receipt) => (
        <div className="entry receiptEntry" key={receipt.id}>
          <div className="bubble taskReceipt">{receipt.text}</div>
        </div>
      ))}

      {bot.run ? (
        <ActivityPanel run={bot.run} bot={bot} activeSession={session} />
      ) : null}

      {session.blocked && issue ? (
        <div className="notice blocked" role="alert">
          <b>Nothing ran</b>{" "}
          {noCloud ? "No cloud connection is configured. Set one up" : issue} in Settings → Model,
          then send again.
          <Button
            className="pill primary"
            onPress={() => {
              store.openRoot({ name: "settings" });
              store.openSettingsSection("model");
            }}
          >
            Open Model
            <Icon name="right" size={15} />
          </Button>
        </div>
      ) : null}

      {session.sample &&
      session.messages.length === 2 &&
      !bot.run &&
      !session.blocked ? (
        <div className="suggest">
          <Button
            className="pill primary"
            onPress={() => store.sendMessage(samplePrompt, session.id)}
          >
            <Icon name={sampleIcon} size={17} />
            {sampleLabel}
            <Icon name="right" size={15} />
          </Button>
        </div>
      ) : null}

      {pin && !pin.online && !bot.run && !issue ? (
        <div className="notice">
          {pin.name} is offline. It stays pinned for {bot.name}.
        </div>
      ) : null}
    </div>
  );
}

function httpSampleIcon(botId: string): "plane" | "folder" {
  return botId === "sunny" ? "plane" : "folder";
}
