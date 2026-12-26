import { useEffect, useState } from "react";
import {
  stepHeadline,
  type ApiInboxUnknown,
  type ApiUnknownDecision,
} from "@tinybots/protocol";
import { useAppState, useAppStore } from "@/lib/AppContext";
import type { ApiApproval, Bot } from "@/lib/api";
import type { InboxCallDetails } from "@/lib/live-deck";
import { agoLabel } from "@/lib/when";
import { type InboxRow, selectDeckRead, selectInbox, selectInboxCount, serverNow } from "@/lib/deck";
import { ApprovalActions, finalLabel, prettyArguments } from "../ApprovalCard";
import { Icon } from "../Icon";
import { DeckBody, DeckSectionBox, useFocusNext, useMore, useNow, useOffline } from "./parts";

const ROWS = 5;
const MAX_FACTS = 8;
const FACT_CHARS = 60;
/** Longer values get a line of their own. */
const WIDE_CHARS = 18;

function inWords(name: string): string {
  const words = name.replace(/([a-z0-9])([A-Z])/g, "$1 $2").replace(/[_-]+/g, " ").trim().toLowerCase();
  return words.charAt(0).toUpperCase() + words.slice(1);
}

function rowTitle(row: InboxRow): string {
  if (row.type === "unknown" && row.status === "already_ran") return `${row.summary}: already done`;
  if (row.type === "unknown") return `${row.summary}: did it happen?`;
  if (row.kind === "step") {
    if (row.question) return row.question;
    if (row.stepKind) return stepHeadline(row.stepKind, row.machineName ?? row.connectorName);
  }
  return `${inWords(row.toolName)} in ${row.connectorName}?`;
}

function whyUnknown(row: ApiInboxUnknown, botName: string): string {
  if (row.status === "already_ran") {
    return `You asked to try again, but ${row.target.name} says this step had already run. Nothing was repeated.`;
  }
  if (row.reportedError) {
    return `The computer reported an error, so part of it may have happened. ${botName} hasn’t tried again.`;
  }
  const happened =
    row.reason === "disconnected"
      ? `${row.target.name} disconnected before it could answer.`
      : row.reason === "timed_out"
        ? `${row.target.name} took too long to answer.`
        : `${botName} restarted before ${row.target.name} could answer.`;
  return `${happened} ${botName} hasn’t tried again.`;
}

/** Simple arguments as label and value; null when they need the full text. */
export function simpleFacts(
  args: ApiApproval["arguments"],
): Array<[string, string]> | null {
  const entries = Object.entries(args ?? {});
  if (entries.length === 0 || entries.length > MAX_FACTS) return null;
  const facts: Array<[string, string]> = [];
  for (const [key, value] of entries) {
    if (typeof value !== "string" && typeof value !== "number" && typeof value !== "boolean") {
      return null;
    }
    const text = String(value);
    if (text.length > FACT_CHARS || text.trim() === "" || text.includes("\n")) return null;
    facts.push([inWords(key), text]);
  }
  return facts;
}

function Details({ args, label }: { args: ApiApproval["arguments"]; label: string }) {
  const facts = simpleFacts(args);
  if (facts) {
    return (
      <dl className="dkFacts">
        {facts.map(([key, value]) => (
          <div key={key} className={value.length > WIDE_CHARS ? "isWide" : undefined}>
            <dt>{key}</dt>
            <dd>{value}</dd>
          </div>
        ))}
      </dl>
    );
  }
  return (
    // Focusable, so the keyboard can scroll a long value to its end.
    <pre className="dkArgs" tabIndex={0} aria-label={label}>
      {prettyArguments(args)}
    </pre>
  );
}

/** What was sent for an unknown result. Read when asked, and gone with the card. */
function SentDetails({ botId, itemId }: { botId: string; itemId: string }) {
  const store = useAppStore();
  const offline = useOffline();
  const [open, setOpen] = useState(false);
  const [details, setDetails] = useState<InboxCallDetails | null>(null);

  function press(): void {
    setOpen(!open);
    if (open || details?.ok) return;
    setDetails(null);
    void store.inboxCallDetails(botId, itemId).then(setDetails);
  }

  return (
    <div className="dkSent">
      <button
        type="button"
        className="dkText"
        aria-expanded={open}
        disabled={offline && !details?.ok}
        onClick={press}
      >
        {open ? "Hide what was sent" : "What was sent?"}
      </button>
      {open ? (
        <div role="status">
          {!details ? (
            <p className="dkWhy">Loading…</p>
          ) : !details.ok ? (
            <p className="dkWhy">{details.message}</p>
          ) : Object.keys(details.arguments).length === 0 ? (
            <p className="dkWhy">No details were sent.</p>
          ) : (
            <Details args={details.arguments} label="What was sent" />
          )}
        </div>
      ) : null}
    </div>
  );
}

/** An answered item, kept in its place for as long as this Deck is open. */
interface Receipt {
  id: string;
  createdAt: number;
  title: string;
  answer: string;
}

export function DeckInbox({ bot, announce }: { bot: Bot; announce: (text: string) => void }) {
  const state = useAppState();
  const store = useAppStore();
  const offline = useOffline();
  const now = serverNow(state, useNow(60_000));
  const inbox = selectInbox(state, bot.id);
  const pending = selectInboxCount(state, bot.id);
  const [openId, setOpenId] = useState<string | null>(null);
  const [receipts, setReceipts] = useState<Receipt[]>([]);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [problem, setProblem] = useState<{ id: string; text: string } | null>(null);
  const [root, focusNext] = useFocusNext<HTMLElement>();

  const open = inbox.items.find((item) => item.id === openId) ?? inbox.items[0];
  const shownId = open?.id ?? null;
  // A newer item must never swap the open card for another one under the pointer.
  useEffect(() => setOpenId(shownId), [shownId]);
  const waitingIds = new Set(inbox.items.map((item) => item.id));
  const rows = [
    ...inbox.items.map((item) => ({ id: item.id, createdAt: item.createdAt, item, receipt: null })),
    ...receipts
      .filter((receipt) => !waitingIds.has(receipt.id))
      .map((receipt) => ({ id: receipt.id, createdAt: receipt.createdAt, item: null, receipt })),
  ].sort((a, b) => b.createdAt - a.createdAt || (a.id < b.id ? 1 : -1));
  const { shown, button } = useMore(rows, ROWS, inbox.hasMore, () =>
    store.loadMoreDeck(bot.id, "inbox"),
  );

  function settle(row: InboxRow, answer: string): void {
    const title = rowTitle(row);
    setReceipts((list) => [
      ...list.filter((receipt) => receipt.id !== row.id),
      { id: row.id, createdAt: row.createdAt, title, answer },
    ]);
    const next = selectInbox(store.getState(), bot.id).items.find((item) => item.id !== row.id);
    setOpenId(next?.id ?? null);
    announce(`${answer}: ${title}`);
    focusNext(next ? `ask:${next.id}` : "heading");
  }

  function approvalAnswered(row: InboxRow): void {
    const after = store.getState();
    // A failed answer leaves the item waiting; ApprovalActions says why.
    if (selectInbox(after, bot.id).items.some((item) => item.id === row.id)) return;
    const approval = after.sessions
      .find((session) => session.id === row.sessionId)
      ?.approvals?.find((candidate) => candidate.id === row.id);
    settle(row, approval ? finalLabel(approval, false) : "Answered");
  }

  async function answerUnknown(row: InboxRow, decision: ApiUnknownDecision): Promise<void> {
    setBusyId(row.id);
    setProblem(null);
    const result = await store.resolveUnknown(bot.id, row.id, decision);
    setBusyId(null);
    if (!result.ok) setProblem({ id: row.id, text: result.message });
    else if (row.type === "unknown" && row.status === "already_ran") settle(row, "Not repeated");
    else if (decision === "happened") settle(row, "Marked as done");
    else if (!result.repeatInChat) settle(row, `${bot.name} will try again`);
    else settle(row, `${bot.name} can’t find exactly what was sent. Say it again in the chat`);
  }

  function card(row: InboxRow) {
    const approval = row.type === "approval" ? row.approval : null;
    const openChat = (
      <button type="button" className="dkText" onClick={() => store.selectSession(row.sessionId)}>
        Open chat
      </button>
    );
    return (
      <article className="dkAsk" key={row.id} data-inbox-id={row.id}>
        <h3 tabIndex={-1} data-focus={`ask:${row.id}`}>
          {rowTitle(row)}
        </h3>
        <p className="dkWhy">
          {row.type === "unknown"
            ? `${agoLabel(row.createdAt, now)} · ${row.sessionTitle}. ${whyUnknown(row, bot.name)}`
            : approval?.step
              ? `${stepHeadline(approval.step.kind, approval.step.machineName)} · ${row.sessionTitle}`
              : [row.sessionTitle, approval?.connectorHost].filter(Boolean).join(" · ")}
        </p>
        {approval?.step ? (
          <div className="approvalArgsWrap">
            <small className="approvalBotTag">Bot’s words</small>
            {approval.step.facts.length > 0 ? (
              <dl className="dkFacts">
                {approval.step.facts.map((fact, index) => (
                  <div
                    key={`${fact.label}-${index}`}
                    className={fact.value.length > WIDE_CHARS ? "isWide" : undefined}
                  >
                    <dt>{fact.label}</dt>
                    <dd>{fact.value}</dd>
                  </div>
                ))}
              </dl>
            ) : null}
            <p className="approvalTarget">
              Next step: <span>{approval.step.target}</span>
            </p>
          </div>
        ) : approval ? (
          <Details args={approval.arguments} label="What it wants to send" />
        ) : row.type === "unknown" ? (
          <SentDetails key={row.id} botId={bot.id} itemId={row.id} />
        ) : (
          <p className="dkWhy">The details didn’t load. Open the chat to answer.</p>
        )}
        {row.type === "unknown" && row.status === "already_ran" ? (
          <div className="approvalActions">
            <button
              type="button"
              className="pill primary"
              disabled={busyId === row.id || offline}
              onClick={() => void answerUnknown(row, "happened")}
            >
              Got it
            </button>
            {openChat}
          </div>
        ) : row.type === "unknown" ? (
          <div className="approvalActions">
            <button
              type="button"
              className="pill primary"
              disabled={busyId === row.id || offline}
              onClick={() => void answerUnknown(row, "happened")}
            >
              It happened
            </button>
            <button
              type="button"
              className="pill"
              disabled={busyId === row.id || offline}
              onClick={() => void answerUnknown(row, "retry")}
            >
              It didn’t, try again
            </button>
            {openChat}
          </div>
        ) : approval ? (
          <ApprovalActions
            approval={approval}
            isDisabled={offline}
            onAnswered={() => approvalAnswered(row)}
          >
            {openChat}
          </ApprovalActions>
        ) : (
          <div className="approvalActions">{openChat}</div>
        )}
        {problem?.id === row.id ? (
          <p className="dkError" role="alert">
            {problem.text}
          </p>
        ) : null}
      </article>
    );
  }

  return (
    <DeckSectionBox
      icon="inbox"
      title="Inbox"
      note={pending ? `${pending} waiting for you` : undefined}
      sectionRef={root}
    >
      <DeckBody
        read={selectDeckRead(state, bot.id, "inbox")}
        botId={bot.id}
        isEmpty={rows.length === 0}
        empty="Nothing needs you."
      >
        <div className="dkRows">
          {shown.map(({ item, receipt }) =>
            receipt ? (
              <div className="dkRow dkDone" key={receipt.id}>
                <span className="dkTick">
                  <Icon name="check" size={18} />
                </span>
                <span className="grow">
                  <b>{receipt.title}</b>
                  <small>{receipt.answer}</small>
                </span>
              </div>
            ) : item && item.id === open?.id ? (
              card(item)
            ) : item ? (
              <button
                type="button"
                className="dkRow"
                key={item.id}
                aria-expanded={false}
                onClick={() => {
                  setOpenId(item.id);
                  focusNext(`ask:${item.id}`);
                }}
              >
                <span className="grow">
                  <b>{rowTitle(item)}</b>
                  {item.type === "unknown" ? <small>{agoLabel(item.createdAt, now)}</small> : null}
                </span>
                <Icon name="down" size={18} />
              </button>
            ) : null,
          )}
        </div>
        {button}
      </DeckBody>
    </DeckSectionBox>
  );
}
