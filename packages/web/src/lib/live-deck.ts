import type { ApiApproval, ApiEvent, ApiInboxPage, ApiUnknownDecision, ApiWorkItem } from "@tinybots/protocol";
import { DECK_PAGE_DEFAULT, DECK_PAGE_MAX } from "@tinybots/protocol";
import type { AppState, TaskRun } from "./api";
import {
  type DeckList,
  applyLearnedPage,
  applyWorkPage,
  deckFor,
  markForgotten,
  putLearned,
  putLearnedMemory,
  putSoul,
  putWork,
  setDeckRead,
} from "./deck";
import { LiveApiError, type LiveTransport } from "./live";

const LISTS: readonly DeckList[] = ["work", "inbox", "learned"];
const RETRY_ANSWER_MS = [500, 1500];

/** `repeatInChat`: nothing was tried again, because the exact call is gone. */
export type UnknownAnswer = { ok: true; repeatInChat: boolean } | { ok: false; message: string };

export type InboxCallDetails =
  | { ok: true; arguments: Record<string, unknown> }
  | { ok: false; message: string };

export interface LiveDeckDeps {
  transport: LiveTransport;
  getState(): AppState;
  setState(updater: (draft: AppState) => void): void;
  now(): number;
  /** True when the error signed the owner out, so nothing else should be said. */
  handleAuthError(error: unknown): boolean;
  isDestroyed(): boolean;
  /** Adds approvals this device has not heard of. Known ones stay as they are. */
  addApprovals(draft: AppState, approvals: readonly ApiApproval[]): void;
}

/** Loads the Deck lists of the live store and keeps them current from events. */
export function createLiveDeck(deps: LiveDeckDeps) {
  const { transport, getState, setState } = deps;
  /** Reads in flight. `again` means something changed since that read began. */
  const reads = new Map<string, { again: boolean }>();

  function setCount(draft: AppState, botId: string, pending: number): void {
    draft.inboxCounts = { ...draft.inboxCounts, [botId]: pending };
  }

  /** An approval's details come by another way, and can be missing when an event was missed. */
  async function missingApprovals(botId: string, page: ApiInboxPage): Promise<ApiApproval[]> {
    const known = new Set(
      getState().sessions.flatMap((session) => session.approvals ?? []).map(({ id }) => id),
    );
    const missing = new Set(
      page.items.filter((item) => item.type === "approval" && !known.has(item.id)).map(({ id }) => id),
    );
    if (missing.size === 0) return [];
    try {
      const { approvals } = await transport.listApprovals(botId, "pending");
      return approvals.filter((approval) => missing.has(approval.id));
    } catch {
      // The Inbox still lists the item, and says that its details are missing.
      return [];
    }
  }

  function applyInbox(
    botId: string,
    page: ApiInboxPage,
    approvals: readonly ApiApproval[],
    more: boolean,
  ): void {
    setState((draft) => {
      deps.addApprovals(draft, approvals);
      const deck = deckFor(draft, botId);
      const kept = more ? deck.inbox : [];
      const known = new Set(kept.map((item) => item.id));
      deck.inbox = [...kept, ...page.items.filter((item) => !known.has(item.id))];
      deck.cursor.inbox = page.nextCursor;
      deck.loaded.inbox = true;
      setCount(draft, botId, page.pending);
    });
  }

  async function read(botId: string, list: DeckList, more: boolean): Promise<void> {
    const deck = getState().decks?.[botId];
    const cursor = more ? deck?.cursor[list] : null;
    if (more && !cursor) return;
    // A reload keeps as much of the inbox on screen as one page can hold.
    const limit =
      list === "inbox" && !more
        ? Math.min(DECK_PAGE_MAX, Math.max(DECK_PAGE_DEFAULT, deck?.inbox.length ?? 0))
        : DECK_PAGE_DEFAULT;
    const query = { limit, ...(cursor ? { cursor } : {}) };
    const gone = (): boolean =>
      deps.isDestroyed() || !getState().bots.some((bot) => bot.id === botId);
    if (list === "work") {
      const page = await transport.getWork(botId, query);
      if (!gone()) setState((draft) => applyWorkPage(deckFor(draft, botId), page, more));
    } else if (list === "inbox") {
      const page = await transport.getInbox(botId, query);
      const approvals = await missingApprovals(botId, page);
      if (!gone()) applyInbox(botId, page, approvals, more);
    } else {
      const page = await transport.getLearned(botId, query);
      if (!gone()) setState((draft) => applyLearnedPage(deckFor(draft, botId), page, more));
    }
  }

  /** One read per list at a time; a change during a read makes it run once more. */
  async function load(botId: string, list: DeckList, more = false): Promise<void> {
    const key = `${list}:${botId}`;
    const running = reads.get(key);
    if (running) {
      if (!more) running.again = true;
      return;
    }
    const current = { again: false };
    reads.set(key, current);
    try {
      await read(botId, list, more);
      if (getState().decks?.[botId]?.failed[list]) {
        setState((draft) => setDeckRead(draft, botId, list, true));
      }
    } catch (error) {
      // The list keeps what it has; `loaded` stays false when it never loaded.
      if (deps.handleAuthError(error)) current.again = false;
      else if (!deps.isDestroyed() && getState().bots.some((bot) => bot.id === botId)) {
        setState((draft) => setDeckRead(draft, botId, list, false));
      }
    } finally {
      reads.delete(key);
    }
    if (current.again && !deps.isDestroyed()) await load(botId, list);
  }

  function reload(lists: readonly DeckList[]): void {
    for (const [botId, deck] of Object.entries(getState().decks ?? {})) {
      for (const list of lists) if (deck.loaded[list] || deck.failed[list]) void load(botId, list);
    }
  }

  /** The chat's own progress line shows the same clock and step as the Deck. */
  function applyToRun(draft: AppState, item: ApiWorkItem): void {
    const session = draft.sessions.find((candidate) => candidate.id === item.sessionId);
    if (session?.run?.id !== item.runId) return;
    const next: TaskRun = {
      ...session.run,
      activeMs: item.activeMs,
      clockStartedAt: item.clockStartedAt,
      action: item.action,
      waitingOn: item.waitingOn,
      computer: item.computer,
    };
    session.run = next;
    const bot = draft.bots.find((candidate) => candidate.id === item.botId);
    if (bot?.run?.id === item.runId) bot.run = next;
  }

  return {
    load(botId: string): Promise<void> {
      return Promise.all(LISTS.map((list) => load(botId, list))).then(() => undefined);
    },

    loadMore(botId: string, list: DeckList): Promise<void> {
      return load(botId, list, true);
    },

    /** After a full refresh, which moves the event cursor past what was loaded. */
    reloadAll(): void {
      reload(LISTS);
    },

    /** Each (re)connection starts with this; bot events are replayed after it. */
    onAppState(at: number, counts: Record<string, number> | undefined): void {
      setState((draft) => {
        draft.clockOffsetMs = at - deps.now();
        draft.inboxCounts = counts;
        const known = new Set(draft.bots.map((bot) => bot.id));
        for (const botId of Object.keys(draft.decks ?? {})) {
          if (!known.has(botId)) delete draft.decks![botId];
        }
      });
      // `inbox.changed` is not replayed, so one may have been missed.
      reload(["inbox"]);
    },

    onInboxChanged(botId: string, pending: number): void {
      setState((draft) => setCount(draft, botId, pending));
      if (getState().decks?.[botId]?.loaded.inbox || reads.has(`inbox:${botId}`)) {
        void load(botId, "inbox");
      }
    },

    /** Runs once per new event, before the chat's own bookkeeping. */
    onEvent(botId: string, event: ApiEvent): void {
      if (event.type === "work.changed") {
        setState((draft) => {
          applyToRun(draft, event.item);
          const deck = deckFor(draft, botId);
          if (event.seq <= deck.workSeq) return;
          deck.workSeqByRun[event.runId] = event.seq;
          putWork(deck, event.item);
        });
      } else if (event.type === "work.removed") {
        setState((draft) => {
          const deck = draft.decks?.[botId];
          if (deck) deck.work = deck.work.filter((item) => item.sessionId !== event.sessionId);
        });
        const reading = reads.get(`work:${botId}`);
        if (reading) reading.again = true;
      } else if (event.type === "memory.changed" || event.type === "soul.changed") {
        setState((draft) => {
          if (event.type === "soul.changed") {
            const bot = draft.bots.find((candidate) => candidate.id === botId);
            // After a reconnect an event from before the owner's last edit is replayed.
            if (bot) putSoul(bot, event.soul, event.soulVersion);
            const deck = draft.decks?.[botId];
            if (deck) putLearned(deck, event.change);
            return;
          }
          if (event.replaced) markForgotten(draft, event.replaced.id, true);
          if (event.action === "forgotten") markForgotten(draft, event.memory.id, true);
          else putLearnedMemory(draft, event.memory);
        });
        const reading = reads.get(`learned:${botId}`);
        if (reading) reading.again = true;
      }
    },

    /** Read on request and never stored: it holds what the bot was about to send. */
    async callDetails(botId: string, itemId: string): Promise<InboxCallDetails> {
      try {
        const { arguments: args } = await transport.getInboxCallDetails(botId, itemId);
        return args
          ? { ok: true, arguments: args }
          : { ok: false, message: "I can't find exactly what was sent any more." };
      } catch (error) {
        if (deps.handleAuthError(error)) return { ok: false, message: "Signed out." };
        return {
          ok: false,
          message: error instanceof Error ? error.message : "Could not load the details.",
        };
      }
    },

    async resolveUnknown(
      botId: string,
      itemId: string,
      decision: ApiUnknownDecision,
    ): Promise<UnknownAnswer> {
      for (let attempt = 0; ; attempt += 1) {
        try {
          const { pending, repeatInChat } = await transport.resolveInboxItem(botId, itemId, decision);
          setState((draft) => {
            const deck = deckFor(draft, botId);
            deck.inbox = deck.inbox.filter((item) => item.id !== itemId);
            setCount(draft, botId, pending);
          });
          return { ok: true, repeatInChat: repeatInChat === true };
        } catch (error) {
          if (deps.handleAuthError(error)) return { ok: false, message: "Signed out." };
          const wait = RETRY_ANSWER_MS[attempt];
          // The answer is saved once; repeating it only makes sure the bot hears it.
          if (error instanceof LiveApiError && error.code === "bot_unreachable" && wait) {
            await new Promise((resolve) => setTimeout(resolve, wait));
            continue;
          }
          void load(botId, "inbox");
          return {
            ok: false,
            message: error instanceof Error ? error.message : "Could not save that answer.",
          };
        }
      }
    },

    async undoSoulChange(botId: string, changeId: string): Promise<string | null> {
      try {
        const { change, soul, soulVersion } = await transport.undoSoulChange(botId, changeId);
        setState((draft) => {
          const bot = draft.bots.find((candidate) => candidate.id === botId);
          if (bot) putSoul(bot, soul, soulVersion);
          putLearned(deckFor(draft, botId), change);
        });
        return null;
      } catch (error) {
        if (deps.handleAuthError(error)) return "Signed out.";
        void load(botId, "learned");
        return error instanceof Error ? error.message : "Could not undo that.";
      }
    },
  };
}
