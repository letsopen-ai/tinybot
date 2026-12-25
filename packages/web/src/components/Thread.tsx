import { useEffect, useMemo, useRef, useState } from "react";
import { parseStreamingReply, type ReplyBlock } from "@tinybots/protocol";
import { Button } from "@/components/ui/button";
import { useAppState, useAppStore } from "@/lib/AppContext";
import {
  cloudIssue,
  machineConnectionStatus,
  machineStatusText,
  noneConnected,
  type Bot,
  type CloudConnectionId,
  type MemoryReceipt,
  type Message,
} from "@/lib/api";
import { createDraftSuggester } from "@/lib/artifact-bridge";
import { getActiveBot, getActiveSession, getPinnedMachine, memoryById } from "@/lib/store";
import { ActivityPanel } from "./ActivityPanel";
import { Markdown } from "./Markdown";
import { ReplyBlocks, ReplyContent } from "./ReplyContent";
import { SpecPreview } from "./SpecPreview";
import { BotActor } from "./BotActor";
import { StateMascot } from "./BotBits";
import { Icon } from "./Icon";
import { ApprovalCard } from "./ApprovalCard";
import { SecretCard } from "./SecretCard";
import { ImageGallery, ImageLightboxProvider } from "./BotImages";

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
  botId,
  botName,
  isLast,
  sessionId,
  onReplyAction,
  onReplyClick,
  forms,
  receipts,
  streaming,
}: {
  message: Message;
  botId: string;
  botName: string;
  isLast: boolean;
  sessionId: string;
  onReplyAction: (message: string) => void;
  onReplyClick?: ((elementId: string, blockId?: string, option?: number) => void) | undefined;
  forms?: Parameters<typeof ReplyBlocks>[0]["forms"];
  receipts: MemoryReceipt[];
  /**
   * Set while the reply is still being written. The finished message takes over
   * this same element, so its cards are updated in place instead of remounted.
   */
  streaming?:
    | { blocks?: ReplyBlock[]; spec?: { text: string; done: boolean } }
    | undefined;
}) {
  const store = useAppStore();
  const [suggestDraft] = useState(createDraftSuggester);
  const mine = message.role === "user";
  const imageOnly =
    !mine &&
    (message.images?.length ?? 0) > 0 &&
    message.text.length === 0 &&
    streaming?.spec === undefined &&
    message.blocks === undefined &&
    message.rich === undefined &&
    message.richFallback === undefined;
  return (
    <div
      className={`entry${mine ? " mine" : ""}${streaming ? " streamingEntry" : ""}`}
      aria-live={streaming ? "polite" : undefined}
    >
      <div
        className={`bubble${imageOnly ? " imageOnlyBubble" : ""}${
          streaming ? " streamingBubble" : ""
        }${streaming && message.text && !streaming.spec ? " withText" : ""}`}
      >
        {message.role === "assistant" ? (
          <>
            {message.images?.length ? (
              <ImageGallery botId={botId} images={message.images} />
            ) : null}
            {streaming?.blocks !== undefined || message.blocks !== undefined ? (
              <ReplyBlocks
                blocks={streaming?.blocks ?? message.blocks ?? []}
                {...(streaming ? { live: true } : {})}
                artifactHost={{
                  botId,
                  botName,
                  onSuggest: (text) => {
                    const session = store
                      .getState()
                      .sessions.find((candidate) => candidate.id === sessionId);
                    if (session) store.setDraft(sessionId, suggestDraft(session.draft, text));
                  },
                }}
                onReplyAction={onReplyAction}
                {...(onReplyClick
                  ? {
                      onReplyClick: (
                        blockId: string,
                        elementId: string,
                        _message: string,
                        option?: number,
                      ) => onReplyClick(elementId, blockId, option),
                    }
                  : {})}
                {...(forms ? { forms } : {})}
              />
            ) : message.rich !== undefined || message.richFallback !== undefined ? (
              <ReplyContent
                payload={message.rich}
                prose={message.text}
                fallback={message.richFallback}
                onReplyAction={onReplyAction}
                {...(onReplyClick
                  ? { onReplyClick: (elementId: string) => onReplyClick(elementId) }
                  : {})}
              />
            ) : message.text ? (
              <Markdown text={message.text} />
            ) : null}
            {streaming?.spec ? <SpecPreview key={message.runId} {...streaming.spec} /> : null}
          </>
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

function welcomeLine(bot: Bot): string {
  if (bot.delegateToCodex) return "Ask me to review a project, find a file or check your screen.";
  if (bot.id === "sunny") return "Ask me to check a flight, find a file or read your screen.";
  return "Ask me to find a file, read your screen or run a command.";
}

/**
 * Joyful first-run moment for a thread with no messages, receipts or runs.
 * Plain static DOM only: no effects, timers or requests, so the live chat can
 * never wait on it.
 */
function WelcomeThread({ bot }: { bot: Bot }) {
  return (
    <div className="emptyThread">
      <BotActor botId={bot.theme} mode="idle" className="emptyThreadActor" />
      <h2>Hi, I’m {bot.name}.</h2>
      <p>{welcomeLine(bot)}</p>
    </div>
  );
}

/** Shown while an opened chat's history is still on its way. */
function LoadingThread({ bot }: { bot: Bot }) {
  return (
    <div className="emptyThread chatLoading">
      <BotActor botId={bot.theme} mode="working" className="chatLoadingActor" />
      <p role="status">Loading chat…</p>
    </div>
  );
}

function recoveryConnection(reason: string): CloudConnectionId | null {
  if (reason.startsWith("gateway")) return "gateway";
  if (reason.startsWith("chatgpt")) return "chatgpt";
  if (reason.startsWith("custom") || reason === "endpoint_unreachable" || reason === "key_rejected") {
    return "custom";
  }
  if (reason.startsWith("opencode_go")) return "opencode";
  if (reason.startsWith("openrouter")) return "openrouter";
  return null;
}

export function Thread() {
  const state = useAppState();
  const store = useAppStore();
  const bot = getActiveBot(state);
  const session = getActiveSession(state);
  const run = session.run ?? null;
  const pin = getPinnedMachine(state, bot);
  const issue = cloudIssue(state.cloud[bot.model]);
  const noCloud = noneConnected(state.cloud);
  const lastMessageIndex = session.messages.length - 1;
  const blocked = session.blockedResult;
  const liveBlocks = useMemo(
    () =>
      session.streamSpec
        ? parseStreamingReply(session.streamText ?? "", session.streamSpec)
        : undefined,
    [session.streamText, session.streamSpec],
  );
  const threadRef = useRef<HTMLDivElement>(null);
  const followRef = useRef(true);
  const lastSessionRef = useRef<string | null>(null);
  const lastMessageCountRef = useRef(0);
  const lastStreamTextRef = useRef<string | undefined>(undefined);
  const lastStreamSpecRef = useRef<string | undefined>(undefined);
  const lastPendingApprovalRef = useRef<string | null>(null);
  const lastFocusApprovalRef = useRef<string | null>(null);
  const pendingApprovalId =
    session.approvals?.find((approval) => approval.status === "pending")?.id ?? null;
  const focusApprovalId = state.focusApprovalId ?? null;

  // A notification click can land on an approval that was already answered;
  // scroll to its card so the result is visible instead of only the chat end.
  useEffect(() => {
    if (!focusApprovalId || lastFocusApprovalRef.current === focusApprovalId) return;
    if (!session.loaded) return;
    const element = threadRef.current;
    if (!element) return;
    if (scrollApprovalToTop(element, focusApprovalId)) {
      lastFocusApprovalRef.current = focusApprovalId;
    }
  }, [focusApprovalId, session.id, session.loaded, session.approvals]);

  useEffect(() => {
    const element = threadRef.current;
    if (!element) return;
    if (lastSessionRef.current !== session.id) {
      lastSessionRef.current = session.id;
      followRef.current = true;
      lastMessageCountRef.current = session.messages.length;
      lastStreamTextRef.current = session.streamText;
      lastStreamSpecRef.current = session.streamSpec?.text;
      lastPendingApprovalRef.current = pendingApprovalId;
      // Opening a session that waits for the owner lands on the approval, so
      // the card is never left above the activity panel or off screen.
      if (!pendingApprovalId || !scrollApprovalToTop(element, pendingApprovalId)) {
        element.scrollTop = element.scrollHeight;
      }
      return;
    }
    const countIncreased = session.messages.length > lastMessageCountRef.current;
    const lastMessage = session.messages.at(-1);
    const sentByUser = countIncreased && lastMessage?.role === "user";
    const streamChanged =
      session.streamText !== lastStreamTextRef.current ||
      session.streamSpec?.text !== lastStreamSpecRef.current;
    const pendingChanged = pendingApprovalId !== lastPendingApprovalRef.current;
    lastMessageCountRef.current = session.messages.length;
    lastStreamTextRef.current = session.streamText;
    lastStreamSpecRef.current = session.streamSpec?.text;
    lastPendingApprovalRef.current = pendingApprovalId;
    if (sentByUser || (pendingChanged && pendingApprovalId)) followRef.current = true;
    if (
      followRef.current &&
      (countIncreased ||
        streamChanged ||
        session.loaded === true ||
        (pendingChanged && pendingApprovalId !== null))
    ) {
      if (
        pendingChanged &&
        pendingApprovalId &&
        scrollApprovalToTop(element, pendingApprovalId)
      ) {
        return;
      }
      element.scrollTop = element.scrollHeight;
    }
  }, [
    session.id,
    session.messages,
    session.streamText,
    session.streamSpec,
    session.loaded,
    pendingApprovalId,
  ]);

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
  // Keep messages in their authoritative array order even when a client clock
  // is behind the server. Only approval cards are inserted by timestamp.
  let previousMessageAt = Number.NEGATIVE_INFINITY;
  const messageEntries = session.messages.map((message, index) => {
    const at = Math.max(message.createdAt, previousMessageAt);
    previousMessageAt = at;
    return {
      kind: "message" as const,
      at,
      tie: index,
      message,
      index,
    };
  });
  const approvalEntries = (session.approvals ?? []).map((approval, index) => ({
    kind: "approval" as const,
    at: approval.createdAt,
    tie: session.messages.length + index,
    approval,
  }));
  // Built only from the Hub's own requests, never from anything a bot wrote.
  const secretEntries = (session.secretRequests ?? []).map((request, index) => ({
    kind: "secret" as const,
    at: request.createdAt,
    tie: session.messages.length + approvalEntries.length + index,
    request,
  }));
  const orderedEntries = [...messageEntries, ...approvalEntries, ...secretEntries].sort(
    (a, b) => a.at - b.at || a.tie - b.tie,
  );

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
    if (blocked.reason === "daily_limit") {
      store.openScreen({ name: "usage" });
      return;
    }
    if (blocked.reason === "too_many_runs") {
      if (session.draft.trim()) store.sendMessage(session.draft, session.id);
      return;
    }
    const connection = recoveryConnection(blocked.reason);
    store.openBots("bot", bot.id, "model");
    if (connection) store.openScreen({ name: "cloud", connectionId: connection });
  }

  // A run's stored reply takes the key its stream was drawn under, so React
  // keeps the same cards on screen instead of building them again.
  const replyKeys = new Map<string, string>();
  const storedRunIds = new Set<string>();
  for (const message of session.messages) {
    if (message.role !== "assistant" || !message.runId || storedRunIds.has(message.runId)) continue;
    storedRunIds.add(message.runId);
    replyKeys.set(message.id, replyKey(message.runId));
  }
  const showStream =
    Boolean(session.streamText || session.streamSpec || session.liveImages?.length) &&
    !(session.streamRunId && storedRunIds.has(session.streamRunId));

  // Nothing to show yet: no history, receipts, live reply or run.
  const blank =
    session.messages.length === 0 &&
    session.memoryReceipts.length === 0 &&
    session.taskReceipts.length === 0 &&
    (session.approvals?.length ?? 0) === 0 &&
    (session.secretRequests?.length ?? 0) === 0 &&
    (session.liveImages?.length ?? 0) === 0 &&
    !session.streamText &&
    !session.streamSpec &&
    !session.sending &&
    !run &&
    !blocked;
  // The welcome is for a genuinely empty thread only. A loading session shows
  // the loading character instead, so no request ever waits on the welcome.
  const loading = blank && session.loaded === false;
  const welcome = blank && !loading;

  return (
    <ImageLightboxProvider>
    <div
      id="thread"
      role="log"
      aria-label={`${session.title} with ${bot.name}`}
      ref={threadRef}
      onScroll={handleThreadScroll}
    >
      <div className="today" hidden={blank}>
        Today
      </div>
      {welcome ? <WelcomeThread bot={bot} /> : null}
      {loading ? <LoadingThread bot={bot} /> : null}
      {state.mode === "live" && (state.online === false || state.reconnecting) ? (
        <div className="offlineNotice" role="status">
          {state.online === false ? "Offline — reconnecting when your connection returns." : "Reconnecting to the live stream…"}
        </div>
      ) : null}
      {[
        ...orderedEntries.map((entry) => {
          if (entry.kind === "message") {
            const { message, index } = entry;
            const receipts = showMemoryReceipts
              ? session.memoryReceipts.filter((receipt) => receipt.afterMessageId === message.id)
              : [];
            return (
              <MessageEntry
                key={replyKeys.get(message.id) ?? message.id}
                message={message}
                botId={bot.id}
                botName={bot.name}
                isLast={index === lastMessageIndex}
                sessionId={session.id}
                onReplyAction={(text) => store.sendMessage(text, session.id)}
                onReplyClick={
                  state.mode === "live"
                    ? (elementId, blockId, option) =>
                        store.clickReply(session.id, message.id, elementId, blockId, option)
                    : undefined
                }
                forms={
                  state.mode === "live"
                    ? {
                        answer: (blockId, elementId) =>
                          session.messages.findLast(
                            (candidate) =>
                              candidate.formRef?.messageId === message.id &&
                              candidate.formRef.blockId === blockId &&
                              candidate.formRef.elementId === elementId,
                          )?.formRef?.values,
                        submit: (blockId, elementId, values, submissionId) =>
                          store.submitForm(session.id, message.id, {
                            blockId,
                            elementId,
                            values,
                            submissionId,
                          }),
                      }
                    : undefined
                }
                receipts={receipts}
              />
            );
          }
          if (entry.kind === "secret") {
            return (
              <div className="entry approvalEntry" key={entry.request.id}>
                <SecretCard request={entry.request} />
              </div>
            );
          }
          return (
            <div className="entry approvalEntry" key={approvalKey(entry.approval.id)}>
              <ApprovalCard approval={entry.approval} />
            </div>
          );
        }),
        showStream ? (
          <MessageEntry
            key={replyKey(session.streamRunId)}
            message={{
              id: "streaming",
              role: "assistant",
              text: session.streamText ?? "",
              createdAt: 0,
              ...(session.streamRunId ? { runId: session.streamRunId } : {}),
              ...(session.liveImages?.length ? { images: session.liveImages } : {}),
            }}
            botId={bot.id}
            botName={bot.name}
            isLast={false}
            sessionId={session.id}
            onReplyAction={ignoreReplyAction}
            receipts={[]}
            streaming={{
              ...(liveBlocks ? { blocks: liveBlocks } : {}),
              ...(session.streamSpec ? { spec: session.streamSpec } : {}),
            }}
          />
        ) : null,
      ]}

      {showMemoryReceipts
        ? orphanReceipts.map((receipt) => (
            <div className="entry receiptEntry" key={receipt.id}>
              <MemoryReceiptStrip receipt={receipt} />
            </div>
          ))
        : null}

      {session.taskReceipts.map((receipt) => (
        <div className="entry receiptEntry" key={receipt.id}>
          <div className={`bubble taskReceipt${receipt.kind === "completed" ? " completed" : ""}`}>
            {receipt.kind === "completed" ? (
              <StateMascot bot={bot} state="done" className="receiptActor" />
            ) : null}
            <span>
              {receipt.kind === "completed" ? <small className="receiptKind">Completed</small> : null}
              {receipt.text}
            </span>
          </div>
        </div>
      ))}

      {run ? (
        <ActivityPanel run={run} bot={bot} activeSession={session} />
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
          {noCloud ? "No cloud connection is configured. Set one up" : issue} in Bots → Model,
          then send again.
          <Button
            className="pill primary"
            onPress={() => store.openBots("bot", bot.id, "model")}
          >
            Open Model
            <Icon name="right" size={15} />
          </Button>
        </div>
      ) : null}

      {session.sample &&
      session.messages.length === 2 &&
      !run &&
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

      {pin && machineConnectionStatus(pin) === "disconnected" && !run && !issue ? (
        <div className="notice">
          {pin.name}: {machineStatusText(pin)}. It stays pinned for {bot.name}.
        </div>
      ) : null}
    </div>
    </ImageLightboxProvider>
  );
}

function replyKey(runId: string | undefined): string {
  return `reply-${runId ?? "streaming"}`;
}

/** A streaming card's buttons are disabled; nothing is sent from one. */
function ignoreReplyAction(): void {}

function approvalKey(id: string): string {
  return `approval-${id}`;
}

function findApprovalCard(thread: HTMLElement, approvalId: string): HTMLElement | null {
  const selectorId = approvalId.replace(/\\/g, "\\\\").replace(/"/g, '\\"');
  return thread.querySelector<HTMLElement>(`[data-approval-id="${selectorId}"]`);
}

function scrollApprovalToTop(thread: HTMLElement, approvalId: string): boolean {
  const card = findApprovalCard(thread, approvalId);
  if (!card) return false;
  const offset = card.getBoundingClientRect().top - thread.getBoundingClientRect().top;
  thread.scrollTop = Math.max(0, thread.scrollTop + offset - 12);
  return true;
}

function httpSampleIcon(botId: string): "plane" | "folder" {
  return botId === "sunny" ? "plane" : "folder";
}
