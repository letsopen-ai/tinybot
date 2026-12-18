import { useEffect, useRef } from "react";
import { Button } from "@/components/ui/button";
import { useAppState, useAppStore } from "@/lib/AppContext";
import { cloudIssue, noneConnected, type MemoryReceipt, type Message } from "@/lib/api";
import { getActiveBot, getActiveSession, getPinnedMachine, memoryById } from "@/lib/store";
import { ActivityPanel } from "./ActivityPanel";
import { Markdown } from "./Markdown";
import { ReplyContent } from "./ReplyContent";
import { Icon } from "./Icon";
import { ApprovalCard } from "./ApprovalCard";

function MemoryReceiptStrip({ receipt }: { receipt: MemoryReceipt }) {
  const state = useAppState();
  const store = useAppStore();
  if (state.mode === "live" && state.memoriesAvailable === false) return null;
  const memory = memoryById(state, receipt.memoryId);
  const memoryText = receipt.memoryText ?? memory?.text ?? "";
  if (!receipt.action && !memory) return null;
  const forgotten = receipt.action === "forgotten" || (!receipt.action && memory?.deleted);
  const restored = receipt.action === "restored";
  const label = forgotten ? "Forgotten" : restored ? "Restored" : "Remembered";
  return (
    <div className={`saved${forgotten ? " deleted" : ""}`}>
      <Icon name="memory" size={17} />
      <span>
        {forgotten ? (
          <>
            <b>{label}</b>
            {receipt.action ? ` ${memoryText}` : null}
          </>
        ) : (
          <>
            <b>{label}:</b> {memoryText}
          </>
        )}
      </span>
      {forgotten ? (
        <Button size="sm" onPress={() => store.restoreMemory(receipt.memoryId)}>
          Restore
        </Button>
      ) : (
        <Button size="sm" onPress={() => store.undoMemory(receipt.memoryId)}>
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
  sessionId,
  onReplyAction,
  onReplyClick,
  receipts,
}: {
  message: Message;
  isLast: boolean;
  sessionId: string;
  onReplyAction: (message: string) => void;
  onReplyClick?: ((elementId: string, message: string) => void) | undefined;
  receipts: MemoryReceipt[];
}) {
  const store = useAppStore();
  const mine = message.role === "user";
  return (
    <div className={`entry${mine ? " mine" : ""}`}>
      <div className="bubble">
        {message.role === "assistant" ? (
          message.rich !== undefined ? (
            <ReplyContent
              payload={message.rich}
              prose={message.text}
              onReplyAction={onReplyAction}
              onReplyClick={onReplyClick}
            />
          ) : (
            <Markdown text={message.text} />
          )
        ) : (
          message.text
        )}
      </div>
      {message.outcome ? (
        <div className="outcome" role="status">
          <span>{message.outcome.text}</span>
          <Button size="sm" onPress={() => store.retryMessage(sessionId, message.id)}>
            Try again
          </Button>
        </div>
      ) : null}
      {message.ticket && isLast ? <FlightTicket /> : null}
      {receipts.map((receipt) => (
        <MemoryReceiptStrip key={receipt.id} receipt={receipt} />
      ))}
    </div>
  );
}

function recoveryConnection(reason: string): "gateway" | "chatgpt" | "custom" | null {
  if (reason.startsWith("gateway")) return "gateway";
  if (reason.startsWith("chatgpt")) return "chatgpt";
  if (reason.startsWith("custom") || reason === "endpoint_unreachable" || reason === "key_rejected") {
    return "custom";
  }
  return null;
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
  const blocked = session.blockedResult;
  const threadRef = useRef<HTMLDivElement>(null);
  const followRef = useRef(true);
  const lastSessionRef = useRef<string | null>(null);
  const lastMessageCountRef = useRef(0);
  const lastStreamTextRef = useRef<string | undefined>(undefined);

  useEffect(() => {
    const element = threadRef.current;
    if (!element) return;
    if (lastSessionRef.current !== session.id) {
      lastSessionRef.current = session.id;
      followRef.current = true;
      lastMessageCountRef.current = session.messages.length;
      lastStreamTextRef.current = session.streamText;
      element.scrollTop = element.scrollHeight;
      return;
    }
    const countIncreased = session.messages.length > lastMessageCountRef.current;
    const lastMessage = session.messages.at(-1);
    const sentByUser = countIncreased && lastMessage?.role === "user";
    const streamChanged = session.streamText !== lastStreamTextRef.current;
    lastMessageCountRef.current = session.messages.length;
    lastStreamTextRef.current = session.streamText;
    if (sentByUser) followRef.current = true;
    if (followRef.current && (countIncreased || streamChanged || session.loaded === true)) {
      element.scrollTop = element.scrollHeight;
    }
  }, [session.id, session.messages, session.streamText, session.loaded]);

  const handleThreadScroll = () => {
    const element = threadRef.current;
    if (!element) return;
    followRef.current =
      element.scrollHeight - element.scrollTop - element.clientHeight <= 80;
  };

  const orphanReceipts = session.memoryReceipts.filter(
    (receipt) => !session.messages.some((message) => message.id === receipt.afterMessageId),
  );
  const showMemoryReceipts = !(state.mode === "live" && state.memoriesAvailable === false);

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

  function openRecovery(): void {
    if (!blocked) return;
    if (blocked.reason === "bot_busy" && blocked.activeRun?.sourceSessionId) {
      store.selectSession(blocked.activeRun.sourceSessionId);
      return;
    }
    if (blocked.reason === "invalid_request") {
      if (session.draft.trim()) store.sendMessage(session.draft, session.id);
      return;
    }
    const connection = recoveryConnection(blocked.reason);
    store.openRoot({ name: "settings" });
    store.openSettingsSection("model");
    if (connection) store.openScreen({ name: "cloud", connectionId: connection });
  }

  return (
    <div
      id="thread"
      role="log"
      aria-label={`${session.title} with ${bot.name}`}
      ref={threadRef}
      onScroll={handleThreadScroll}
    >
      <div className="today">Today</div>
      {state.mode === "live" && (state.online === false || state.reconnecting) ? (
        <div className="offlineNotice" role="status">
          {state.online === false ? "Offline — reconnecting when your connection returns." : "Reconnecting to the live stream…"}
        </div>
      ) : null}
      {session.messages.map((message, index) => {
        const receipts = showMemoryReceipts
          ? session.memoryReceipts.filter((receipt) => receipt.afterMessageId === message.id)
          : [];
        return (
          <MessageEntry
            key={message.id}
            message={message}
            isLast={index === lastMessageIndex}
            sessionId={session.id}
            onReplyAction={(text) => store.sendMessage(text, session.id)}
            onReplyClick={
              state.mode === "live"
                ? (elementId) => store.clickReply(session.id, message.id, elementId)
                : undefined
            }
            receipts={receipts}
          />
        );
      })}

      {(session.approvals ?? []).map((approval) => (
        <div className="entry approvalEntry" key={approval.id}>
          <ApprovalCard approval={approval} />
        </div>
      ))}

      {session.streamText ? (
        <div className="entry streamingEntry" aria-live="polite">
          <div className="bubble streamingBubble">
            <Markdown text={session.streamText} />
          </div>
        </div>
      ) : null}

      {showMemoryReceipts
        ? orphanReceipts.map((receipt) => (
            <div className="entry receiptEntry" key={receipt.id}>
              <MemoryReceiptStrip receipt={receipt} />
            </div>
          ))
        : null}

      {session.taskReceipts.map((receipt) => (
        <div className="entry receiptEntry" key={receipt.id}>
          <div className="bubble taskReceipt">{receipt.text}</div>
        </div>
      ))}

      {bot.run ? (
        <ActivityPanel run={bot.run} bot={bot} activeSession={session} />
      ) : null}

      {blocked ? (
        <div className="notice blocked" role="alert">
          <b>Nothing ran</b> {blocked.message}
          <Button className="pill primary" onPress={openRecovery}>
            {blocked.recovery}
            <Icon name="right" size={15} />
          </Button>
        </div>
      ) : session.blocked && issue ? (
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
