import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { describe, expect, it } from "vitest";
import {
  PUSH_MESSAGE_TYPE,
  RUN_MESSAGE_TYPE,
  isIosWithoutHomeScreen,
  parsePushTargetMessage,
  pushTargetUrl,
  readPushTargetFromSearch,
} from "../src/lib/push";

const TARGET = {
  botId: "bot_1",
  sessionId: "sess_1",
  approvalId: "apr_1",
};

interface FakeWindowClient {
  url: string;
  focused: boolean;
  messages: unknown[];
  focus(): Promise<void>;
  postMessage(message: unknown): void;
}

function loadServiceWorker(windows: FakeWindowClient[] = []) {
  const source = fs.readFileSync(path.join(process.cwd(), "public", "sw.js"), "utf8");
  const listeners = new Map<string, (event: unknown) => void>();
  const notifications: Array<{ title: string; options: Record<string, unknown> }> = [];
  const opened: string[] = [];
  const workerSelf = {
    location: { origin: "https://hub.example.test" },
    registration: {
      showNotification: async (title: string, options: Record<string, unknown>) => {
        notifications.push({ title, options });
      },
    },
    clients: {
      matchAll: async () => windows,
      openWindow: async (url: string) => {
        opened.push(url);
        return {};
      },
    },
    addEventListener: (type: string, listener: (event: unknown) => void) => {
      listeners.set(type, listener);
    },
  };
  const context = vm.createContext({
    self: workerSelf,
    URL,
    Promise,
    console,
    setTimeout,
  });
  vm.runInContext(source, context);
  return { listeners, notifications, opened, source };
}

function pushEvent(payload: unknown) {
  let done: Promise<unknown> = Promise.resolve();
  return {
    data: { json: () => payload },
    waitUntil: (promise: Promise<unknown>) => {
      done = promise;
    },
    settled: () => done,
  };
}

function clickEvent(data: unknown) {
  let done: Promise<unknown> = Promise.resolve();
  let closed = false;
  return {
    notification: {
      data,
      close: () => {
        closed = true;
      },
    },
    waitUntil: (promise: Promise<unknown>) => {
      done = promise;
    },
    settled: () => done,
    closed: () => closed,
  };
}

describe("push click destination", () => {
  it("reads and writes approval and chat destinations", () => {
    expect(readPushTargetFromSearch("?bot=bot_1&session=sess_1&approval=apr_1")).toEqual(TARGET);
    expect(readPushTargetFromSearch("?bot=bot_1&session=sess_1")).toEqual({
      botId: "bot_1",
      sessionId: "sess_1",
    });
    expect(readPushTargetFromSearch("?bot=bot_1")).toBeNull();
    expect(readPushTargetFromSearch("")).toBeNull();
    const url = new URL(pushTargetUrl(TARGET, "https://hub.example.test"));
    expect(url.origin).toBe("https://hub.example.test");
    expect(readPushTargetFromSearch(url.search)).toEqual(TARGET);
    const chatUrl = new URL(
      pushTargetUrl({ botId: "bot_1", sessionId: "sess_1" }, "https://hub.example.test"),
    );
    expect(chatUrl.searchParams.get("approval")).toBeNull();
    expect(readPushTargetFromSearch(chatUrl.search)).toEqual({
      botId: "bot_1",
      sessionId: "sess_1",
    });
  });

  it("accepts only our own service worker message shape", () => {
    expect(parsePushTargetMessage({ type: PUSH_MESSAGE_TYPE, target: TARGET })).toEqual(TARGET);
    expect(
      parsePushTargetMessage({
        type: RUN_MESSAGE_TYPE,
        target: { botId: "bot_1", sessionId: "sess_1" },
      }),
    ).toEqual({ botId: "bot_1", sessionId: "sess_1" });
    expect(parsePushTargetMessage({ type: "other", target: TARGET })).toBeNull();
    expect(parsePushTargetMessage({ type: PUSH_MESSAGE_TYPE, target: { botId: "bot_1" } })).toBeNull();
    expect(parsePushTargetMessage(null)).toBeNull();
  });

  it("knows iPhone and iPad need the Home Screen app", () => {
    const ios = { userAgent: "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X)", platform: "iPhone", maxTouchPoints: 5 } as Navigator;
    expect(isIosWithoutHomeScreen(ios)).toBe(true);
    const standalone = { ...ios, standalone: true } as unknown as Navigator;
    expect(isIosWithoutHomeScreen(standalone)).toBe(false);
    const mac = { userAgent: "Mozilla/5.0 (Macintosh; Intel Mac OS X 14_0)", platform: "MacIntel", maxTouchPoints: 0 } as Navigator;
    expect(isIosWithoutHomeScreen(mac)).toBe(false);
  });
});

describe("service worker", () => {
  it("shows a notification from a push and has no offline or fetch handler", async () => {
    const worker = loadServiceWorker();
    expect(worker.listeners.has("fetch")).toBe(false);
    expect(worker.listeners.has("push")).toBe(true);
    expect(worker.listeners.has("notificationclick")).toBe(true);
    expect(worker.source).not.toContain("caches");
    expect(worker.source).not.toContain("addEventListener(\"fetch\"");

    const event = pushEvent({
      title: "Sunny needs your approval",
      body: "Open tinybots to review it.",
      tag: "approval-apr_1",
      data: { type: "approval", ...TARGET },
    });
    worker.listeners.get("push")!(event);
    await event.settled();
    expect(worker.notifications[0]?.title).toBe("Sunny needs your approval");
    expect(worker.notifications[0]?.options).toMatchObject({
      body: "Open tinybots to review it.",
      tag: "approval-apr_1",
      data: { type: "approval", ...TARGET },
    });
  });

  it("focuses an open window and posts the approval target", async () => {
    const client: FakeWindowClient = {
      url: "https://hub.example.test/",
      focused: false,
      messages: [],
      focus: async () => {
        client.focused = true;
      },
      postMessage: (message) => {
        client.messages.push(message);
      },
    };
    const worker = loadServiceWorker([client]);
    const event = clickEvent({ type: "approval", ...TARGET });
    worker.listeners.get("notificationclick")!(event);
    await event.settled();
    expect(event.closed()).toBe(true);
    expect(client.focused).toBe(true);
    expect(client.messages[0]).toEqual({ type: PUSH_MESSAGE_TYPE, target: TARGET });
    expect(worker.opened).toEqual([]);
  });

  it("focuses an open window and posts a finished-chat target without an approval", async () => {
    const client: FakeWindowClient = {
      url: "https://hub.example.test/",
      focused: false,
      messages: [],
      focus: async () => {
        client.focused = true;
      },
      postMessage: (message) => {
        client.messages.push(message);
      },
    };
    const worker = loadServiceWorker([client]);
    const event = clickEvent({ type: "run", botId: "bot_1", sessionId: "sess_1" });
    worker.listeners.get("notificationclick")!(event);
    await event.settled();
    expect(event.closed()).toBe(true);
    expect(client.focused).toBe(true);
    expect(client.messages[0]).toEqual({
      type: RUN_MESSAGE_TYPE,
      target: { botId: "bot_1", sessionId: "sess_1" },
    });
    expect(worker.opened).toEqual([]);
  });

  it("opens a window on the chat from a finished-chat notification", async () => {
    const worker = loadServiceWorker([]);
    const event = clickEvent({ type: "run", botId: "bot_1", sessionId: "sess_1" });
    worker.listeners.get("notificationclick")!(event);
    await event.settled();
    expect(worker.opened).toHaveLength(1);
    const opened = new URL(worker.opened[0]!);
    expect(readPushTargetFromSearch(opened.search)).toEqual({
      botId: "bot_1",
      sessionId: "sess_1",
    });
  });

  it("opens a window with the same destination when none is open, e.g. after signing out", async () => {
    const worker = loadServiceWorker([]);
    const event = clickEvent({ type: "approval", ...TARGET });
    worker.listeners.get("notificationclick")!(event);
    await event.settled();
    expect(worker.opened).toHaveLength(1);
    const opened = new URL(worker.opened[0]!);
    expect(opened.origin).toBe("https://hub.example.test");
    expect(readPushTargetFromSearch(opened.search)).toEqual(TARGET);
  });
});
