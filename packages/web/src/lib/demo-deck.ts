import type { ApiLearnedMemory, ApiRoutine, ApiWorkItem } from "@tinybots/protocol";
import type { AppSnapshot, AppState, TaskRun } from "./api";
import { type DeckData, emptyDeck } from "./deck";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

/** What the demo's unknown result was about to send. */
export const DEMO_CALL_ARGUMENTS = {
  to: "passport-office@example.com",
  subject: "Renewal appointment",
};

/** Deck data for the demo bots, matching the chats in the demo snapshot. */
export function createDemoDecks(
  snapshot: AppSnapshot,
  now: number,
): Pick<AppState, "decks" | "routines" | "cancelledTasks" | "inboxCounts"> {
  const title = (sessionId: string): string =>
    snapshot.sessions.find((session) => session.id === sessionId)?.title ?? "";
  const finished = (
    botId: string,
    sessionId: string,
    minutesAgo: number,
    activeMs: number,
    result: string,
    extra: Partial<ApiWorkItem> = {},
  ): ApiWorkItem => ({
    runId: `demo-work-${sessionId}-${minutesAgo}`,
    botId,
    sessionId,
    sessionTitle: title(sessionId),
    origin: "chat",
    state: "done",
    waitingOn: null,
    startedAt: now - minutesAgo * MINUTE - activeMs,
    activeMs,
    clockStartedAt: null,
    action: null,
    computer: null,
    finishedAt: now - minutesAgo * MINUTE,
    result,
    offlineComputers: [],
    ...extra,
  });
  const learned = (memoryId: string, botId: string, sessionId: string): ApiLearnedMemory[] => {
    const memory = snapshot.memories.find((candidate) => candidate.id === memoryId);
    if (!memory) return [];
    return [
      {
        type: "memory",
        id: memory.id,
        botId,
        scope: memory.ownerBotId === null ? "global" : "bot",
        text: memory.text,
        at: memory.createdAt,
        sessionId,
        sessionTitle: title(sessionId),
      },
    ];
  };
  const scheduled = (
    routine: Pick<ApiRoutine, "id" | "botId" | "name" | "prompt" | "schedule" | "scheduleText"> &
      Partial<ApiRoutine>,
  ): ApiRoutine => ({
    timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
    enabled: true,
    nextRunAt: null,
    lastRunAt: null,
    lastOutcome: null,
    lastReason: null,
    sessionId: null,
    createdAt: now - 72 * HOUR,
    ...routine,
  });
  const ready = (deck: Partial<DeckData>): DeckData => ({
    ...emptyDeck(),
    loaded: { work: true, inbox: true, learned: true, scheduled: true },
    ...deck,
  });

  const decks: Record<string, DeckData> = {};
  const routines: ApiRoutine[] = [];
  for (const bot of snapshot.bots) decks[bot.id] = ready({});

  const sunny = snapshot.bots.find((bot) => bot.id === "sunny");
  if (sunny) {
    const rule = "confirm details before booking, ";
    decks.sunny = ready({
      work: [
        finished("sunny", "kyoto", 2, 9_000, "Your hotel is a ten-minute walk from Kyoto Station."),
        finished("sunny", "passport", 3, 21_000, "Found your passport renewal receipt."),
      ],
      inbox: [
        {
          type: "approval",
          id: "demo-step-approval",
          botId: "sunny",
          sessionId: "tokyo",
          sessionTitle: title("tokyo"),
          runId: "demo-work-tokyo",
          kind: "step",
          stepKind: "pay",
          machineName: "MacBook Pro",
          question: "Book this flight for $842?",
          toolName: "ask_owner_first",
          connectorName: "MacBook Pro",
          createdAt: now - 2 * MINUTE,
          expiresAt: now + 24 * HOUR,
        },
        {
          type: "approval",
          id: "demo-approval",
          botId: "sunny",
          sessionId: "kyoto",
          sessionTitle: title("kyoto"),
          runId: "demo-work-kyoto",
          toolName: "create_event",
          connectorName: "Calendar",
          createdAt: now - 4 * MINUTE,
          expiresAt: now + 24 * HOUR,
        },
        {
          type: "unknown",
          id: "demo-unknown",
          botId: "sunny",
          sessionId: "passport",
          sessionTitle: title("passport"),
          runId: "demo-work-passport",
          toolName: "send_email",
          target: { kind: "connector", id: "demo-mail", name: "Mail" },
          summary: "Send email in Mail",
          reason: "disconnected",
          status: "pending",
          createdAt: now - 12 * MINUTE,
          resolvedAt: null,
        },
      ],
      learned: [
        ...(sunny.soul.includes(rule)
          ? [
              {
                type: "soul" as const,
                id: "demo-soul",
                botId: "sunny",
                text: "Confirm details before booking.",
                at: now - 2 * HOUR,
                sessionId: "tokyo",
                sessionTitle: title("tokyo"),
                previousSoul: sunny.soul.replace(rule, ""),
                soul: sunny.soul,
                undoneAt: null,
                canUndo: true,
              },
            ]
          : []),
        ...learned("mem-nonstop", "sunny", "tokyo"),
        ...learned("mem-sfo", "sunny", "tokyo"),
      ],
    });
    routines.push(
      scheduled({
        id: "demo-task",
        botId: "sunny",
        name: "Check in for Tokyo",
        prompt: "Check me in for the Tokyo flight.",
        schedule: { kind: "once", at: now + 2 * HOUR },
        scheduleText: "once, in two hours",
        nextRunAt: now + 2 * HOUR,
      }),
      scheduled({
        id: "demo-routine",
        botId: "sunny",
        name: "Morning weather",
        prompt: "Tell me the weather in Tokyo.",
        schedule: { kind: "daily", time: "08:00" },
        scheduleText: "every day at 08:00",
        nextRunAt: now + 14 * HOUR,
      }),
      scheduled({
        id: "demo-routine-off",
        botId: "sunny",
        name: "Fare watch",
        prompt: "Look for cheaper fares.",
        schedule: { kind: "weekdays", days: [1], time: "09:00" },
        scheduleText: "every Monday at 09:00",
        enabled: false,
      }),
    );
  }
  if (snapshot.bots.some((bot) => bot.id === "pip")) {
    decks.pip = ready({
      work: [finished("pip", "weekly-report", 2, 14_000, "Only next week’s milestones are missing.")],
      learned: learned("mem-markdown", "pip", "project-notes"),
    });
    routines.push(
      scheduled({
        id: "demo-task-missed",
        botId: "pip",
        name: "Back up the drafts",
        prompt: "Copy the drafts to the shared folder.",
        schedule: { kind: "once", at: now - 5 * HOUR },
        scheduleText: "once, five hours ago",
        lastRunAt: now - 5 * HOUR,
        lastOutcome: "skipped",
        lastReason: "missed by more than an hour",
        missedAt: now - 3 * HOUR,
      }),
    );
  }

  return {
    decks,
    routines,
    cancelledTasks: [],
    inboxCounts: Object.fromEntries(
      Object.entries(decks).map(([botId, deck]) => [botId, deck.inbox.length]),
    ),
  };
}

/** The Work row for a demo run, built the way the backend builds a real one. */
export function demoWorkItem(
  state: AppState,
  run: TaskRun,
  end?: { state: "done" | "stopped"; result: string; at: number },
): ApiWorkItem {
  return {
    runId: run.id,
    botId: run.botId,
    sessionId: run.sessionId,
    sessionTitle: state.sessions.find((session) => session.id === run.sessionId)?.title ?? "",
    origin: "chat",
    state: end?.state ?? (run.paused ? "paused" : "running"),
    waitingOn: null,
    startedAt: run.startedAt,
    activeMs: run.activeMs ?? null,
    clockStartedAt: end ? null : (run.clockStartedAt ?? null),
    action: end ? null : (run.action ?? null),
    computer: end ? null : (run.computer ?? null),
    finishedAt: end?.at ?? null,
    result: end?.result ?? null,
    offlineComputers: [],
  };
}

/** The cards of the approvals in the demo's Inbox. */
export function addDemoApproval(state: AppState): void {
  const tokyo = state.sessions.find((session) => session.id === "tokyo");
  const stepItem = state.decks?.sunny?.inbox.find(
    (candidate) => candidate.type === "approval" && candidate.id === "demo-step-approval",
  );
  if (tokyo && stepItem?.type === "approval") {
    tokyo.approvals = [
      {
        id: stepItem.id,
        kind: "step",
        runId: stepItem.runId,
        botId: stepItem.botId,
        sessionId: stepItem.sessionId,
        connectorId: "mac",
        connectorName: "MacBook Pro",
        connectorHost: "",
        toolName: stepItem.toolName,
        arguments: {
          kind: "pay",
          question: "Book this flight for $842?",
          facts: [
            { label: "Flight", value: "TB 104 · Nonstop" },
            { label: "Route", value: "SFO to HND" },
            { label: "Seat", value: "14A (window)" },
            { label: "Total", value: "$842" },
          ],
          machineId: "mac",
          machineName: "MacBook Pro",
          target: "Book TB 104 for $842",
        },
        argsSummary: "Pay on MacBook Pro: Book this flight for $842?",
        step: {
          kind: "pay",
          question: "Book this flight for $842?",
          facts: [
            { label: "Flight", value: "TB 104 · Nonstop" },
            { label: "Route", value: "SFO to HND" },
            { label: "Seat", value: "14A (window)" },
            { label: "Total", value: "$842" },
          ],
          machineId: "mac",
          machineName: "MacBook Pro",
          target: "Book TB 104 for $842",
          grantExpiresAt: null,
          result: null,
        },
        status: "pending",
        decision: null,
        createdAt: stepItem.createdAt,
        expiresAt: stepItem.expiresAt,
        resolvedAt: null,
      },
    ];
  }
  const kyoto = state.sessions.find((session) => session.id === "kyoto");
  const item = state.decks?.sunny?.inbox.find(
    (candidate) => candidate.type === "approval" && candidate.id === "demo-approval",
  );
  if (!kyoto || item?.type !== "approval") return;
  kyoto.approvals = [
    {
      id: item.id,
      runId: item.runId,
      botId: item.botId,
      sessionId: item.sessionId,
      connectorId: "demo-calendar",
      connectorName: item.connectorName,
      connectorHost: "calendar.example.com",
      toolName: item.toolName,
      arguments: { title: "Hotel check-in", day: "Friday", start: "3:00 PM", place: "Kyoto" },
      argsSummary: "Hotel check-in",
      status: "pending",
      decision: null,
      createdAt: item.createdAt,
      expiresAt: item.expiresAt,
      resolvedAt: null,
    },
  ];
}

/**
 * A busy moment for `?demo=1&bots=4`: runs on two computers, one of them
 * waiting on the screen lease held by Pip. The other bots stay idle or empty.
 */
export function addBusyDemo(state: AppState, now: number): void {
  const start = (
    botId: string,
    sessionId: string,
    seconds: number,
    action: string,
    machineId: string,
    waitingOnHolder?: { botId: string; sessionId: string },
  ): void => {
    const session = state.sessions.find((candidate) => candidate.id === sessionId);
    const machine = state.machines.find((candidate) => candidate.id === machineId);
    const deck = state.decks?.[botId];
    if (!session || !machine || !deck) return;
    const holderBot = waitingOnHolder
      ? state.bots.find((candidate) => candidate.id === waitingOnHolder.botId)
      : undefined;
    const holderSession = waitingOnHolder
      ? state.sessions.find((candidate) => candidate.id === waitingOnHolder.sessionId)
      : undefined;
    const waitingOn =
      waitingOnHolder && holderBot && holderSession
        ? {
            kind: "screen" as const,
            machineId: machine.id,
            machineName: machine.name,
            holderBotId: holderBot.id,
            holderBotName: holderBot.name,
            holderSessionId: holderSession.id,
            holderSessionTitle: holderSession.title,
            sameBot: holderBot.id === botId,
          }
        : null;
    const run: TaskRun = {
      id: `demo-run-${sessionId}`,
      botId,
      sessionId,
      machines: [machineId],
      mode: "screen",
      title: waitingOn ? "Waiting for the screen" : "Working",
      toolLabel: action,
      paused: false,
      startedAt: now - seconds * 1000,
      activeMs: waitingOn ? seconds * 1000 : 0,
      clockStartedAt: waitingOn ? null : now - seconds * 1000,
      action,
      waitingOn,
      computer: { id: machine.id, name: machine.name },
    };
    session.run = run;
    const bot = state.bots.find((candidate) => candidate.id === botId);
    if (bot) {
      bot.run = run;
      if (!waitingOn) {
        machine.screenLease = {
          botId: bot.id,
          botName: bot.name,
          sessionId: session.id,
          sessionTitle: session.title,
          runId: run.id,
          acquiredAt: run.startedAt,
          idleExpiresAt: now + 60_000,
        };
      }
    }
    deck.work.push({
      ...demoWorkItem(state, run),
      ...(waitingOn ? { state: "waiting" as const, waitingOn } : {}),
    });
  };
  start("pip", "weekly-report", 372, "Filling in the report", "office");
  start("sunny", "tokyo", 134, "Comparing flights in Safari", "mbp");
  start("sunny", "passport", 41, "Filling in a form", "office", {
    botId: "pip",
    sessionId: "weekly-report",
  });

  const memories = [
    "Late check-in emails go out in English and Japanese",
    "Keep hotels under $220 a night",
    "Morning brief should fit on one screen",
  ];
  memories.forEach((text, index) => {
    state.decks?.sunny?.learned.push({
      type: "memory",
      id: `demo-memory-${index}`,
      botId: "sunny",
      scope: "bot",
      text,
      at: now - (26 + index * 24) * HOUR,
      sessionId: "kyoto",
      sessionTitle: "Hotel in Kyoto",
    });
  });
}
