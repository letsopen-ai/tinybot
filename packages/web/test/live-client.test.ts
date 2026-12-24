import { afterEach, describe, expect, it, vi } from "vitest";
import type { ApiAppEvent, ApiEvent } from "@tinybots/protocol";
import { LiveClient } from "../src/lib/live";

class FakeSocket {
  static instances: FakeSocket[] = [];
  url: string;
  readyState = 0;
  onopen: (() => void) | null = null;
  onmessage: ((event: { data: string }) => void) | null = null;
  onerror: (() => void) | null = null;
  onclose: (() => void) | null = null;
  sent: string[] = [];

  constructor(url: string) {
    this.url = url;
    FakeSocket.instances.push(this);
  }

  send(data: string): void {
    this.sent.push(data);
  }

  close(): void {
    if (this.readyState === 3) return;
    this.readyState = 3;
    this.onclose?.();
  }

  open(): void {
    this.readyState = 1;
    this.onopen?.();
  }

  message(event: unknown): void {
    this.onmessage?.({ data: JSON.stringify(event) });
  }

  rawMessage(data: string): void {
    this.onmessage?.({ data });
  }

  serverClose(): void {
    this.readyState = 3;
    this.onclose?.();
  }
}

const appState: ApiAppEvent = {
  type: "app.state",
  at: 1,
  bots: [],
  machines: [],
};

describe("LiveClient app event stream", () => {
  const originalWebSocket = globalThis.WebSocket;

  afterEach(() => {
    globalThis.WebSocket = originalWebSocket;
    FakeSocket.instances = [];
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("opens one app stream, syncs cursors, and reconnects from the latest cursor", () => {
    FakeSocket.instances = [];
    globalThis.WebSocket = FakeSocket as unknown as typeof WebSocket;
    const client = new LiveClient({ baseUrl: "https://hub.example.test" });
    const cursors: Record<string, number> = { "bot 1": 3 };
    const events: ApiEvent[] = [];
    const appEvents: ApiAppEvent[] = [];
    const statuses: string[] = [];
    const close = client.connectStream(
      () => cursors,
      {
        onEvent(botId, event) {
          if (event.seq <= (cursors[botId] ?? 0)) return;
          cursors[botId] = event.seq;
          events.push(event);
        },
        onAppEvent(event) {
          appEvents.push(event);
        },
        onStatus(status) {
          statuses.push(status);
        },
      },
    );
    expect(FakeSocket.instances).toHaveLength(1);
    expect(FakeSocket.instances[0]?.url).toBe("wss://hub.example.test/api/events");
    const first = FakeSocket.instances[0]!;
    first.open();
    expect(statuses).toEqual(["connecting"]);
    expect(JSON.parse(first.sent[0]!)).toEqual({
      type: "sync",
      cursors: { "bot 1": 3 },
    });

    first.message(appState);
    const event = {
      seq: 4,
      botId: "bot 1",
      at: 1,
      type: "run.delta",
      sessionId: "s1",
      runId: "r1",
      text: "Hi",
    } as ApiEvent;
    first.message(event);
    // Status stays connecting until the server marks catch-up complete.
    expect(statuses).toEqual(["connecting"]);
    first.message({ type: "ready", at: 2 });
    expect(statuses).toEqual(["connecting", "open"]);
    expect(appEvents).toHaveLength(1);
    expect(events).toHaveLength(1);

    // Duplicate frames are filtered by the cursor, even when replayed.
    first.message(event);
    expect(events).toHaveLength(1);

    first.serverClose();
    expect(statuses.at(-1)).toBe("closed");

    window.dispatchEvent(new Event("online"));
    expect(FakeSocket.instances).toHaveLength(2);
    const second = FakeSocket.instances[1]!;
    expect(second.url).toBe("wss://hub.example.test/api/events");
    second.open();
    expect(JSON.parse(second.sent[0]!)).toEqual({
      type: "sync",
      cursors: { "bot 1": 4 },
    });
    second.message({ type: "ready", at: 3 });
    second.message(event);
    expect(events).toHaveLength(1);
    close();
  });

  it("uses a static heartbeat and reconnects when no pong arrives", () => {
    vi.useFakeTimers();
    FakeSocket.instances = [];
    globalThis.WebSocket = FakeSocket as unknown as typeof WebSocket;
    const client = new LiveClient({ baseUrl: "https://hub.example.test" });
    const statuses: string[] = [];
    const close = client.connectStream(
      () => ({}),
      {
        onEvent() {},
        onAppEvent() {},
        onStatus(status) {
          statuses.push(status);
        },
      },
    );
    const first = FakeSocket.instances[0]!;
    first.open();
    first.message({ type: "ready", at: 1 });
    expect(statuses.at(-1)).toBe("open");

    vi.advanceTimersByTime(20_000);
    expect(first.sent).toContain('{"t":"ping"}');
    vi.advanceTimersByTime(10_000);
    expect(FakeSocket.instances).toHaveLength(2);
    expect(statuses.at(-1)).toBe("connecting");

    // A pong keeps the connection alive.
    const second = FakeSocket.instances[1]!;
    second.open();
    second.message({ type: "ready", at: 2 });
    vi.advanceTimersByTime(20_000);
    expect(second.sent.at(-1)).toBe('{"t":"ping"}');
    second.rawMessage('{"t":"pong"}');
    vi.advanceTimersByTime(10_000);
    expect(FakeSocket.instances).toHaveLength(2);
    close();
  });

  it("reconnects when ready never arrives even while pongs keep arriving", () => {
    vi.useFakeTimers();
    vi.spyOn(Math, "random").mockReturnValue(0.5);
    FakeSocket.instances = [];
    globalThis.WebSocket = FakeSocket as unknown as typeof WebSocket;
    const client = new LiveClient({ baseUrl: "https://hub.example.test" });
    const statuses: string[] = [];
    const close = client.connectStream(
      () => ({}),
      {
        onEvent() {},
        onAppEvent() {},
        onStatus(status) {
          statuses.push(status);
        },
      },
    );
    const first = FakeSocket.instances[0]!;
    first.open();
    for (let second = 0; second < 10; second += 1) {
      vi.advanceTimersByTime(1_000);
      first.rawMessage('{"t":"pong"}');
    }
    expect(statuses.at(-1)).toBe("closed");
    expect(FakeSocket.instances).toHaveLength(1);

    // First failed attempt uses attempt 0: 500ms * 0.75 = 375ms.
    vi.advanceTimersByTime(374);
    expect(FakeSocket.instances).toHaveLength(1);
    vi.advanceTimersByTime(1);
    expect(FakeSocket.instances).toHaveLength(2);
    const second = FakeSocket.instances[1]!;
    second.open();
    for (let tick = 0; tick < 10; tick += 1) {
      vi.advanceTimersByTime(1_000);
      second.rawMessage('{"t":"pong"}');
    }
    expect(statuses.at(-1)).toBe("closed");
    expect(FakeSocket.instances).toHaveLength(2);

    // The deadline did not reset the backoff counter: 1000ms * 0.75 = 750ms.
    vi.advanceTimersByTime(749);
    expect(FakeSocket.instances).toHaveLength(2);
    vi.advanceTimersByTime(1);
    expect(FakeSocket.instances).toHaveLength(3);
    close();
  });

  it("reconnects with exponential backoff and jitter", () => {
    vi.useFakeTimers();
    vi.spyOn(Math, "random").mockReturnValue(0.5);
    FakeSocket.instances = [];
    globalThis.WebSocket = FakeSocket as unknown as typeof WebSocket;
    const client = new LiveClient({ baseUrl: "https://hub.example.test" });
    const close = client.connectStream(
      () => ({}),
      { onEvent() {}, onAppEvent() {}, onStatus() {} },
    );
    const first = FakeSocket.instances[0]!;
    first.open();
    first.message({ type: "ready", at: 1 });
    first.serverClose();

    // base 500ms with random 0.5 => 375ms.
    vi.advanceTimersByTime(374);
    expect(FakeSocket.instances).toHaveLength(1);
    vi.advanceTimersByTime(1);
    expect(FakeSocket.instances).toHaveLength(2);

    const second = FakeSocket.instances[1]!;
    second.open();
    second.serverClose();
    // base 1000ms with random 0.5 => 750ms.
    vi.advanceTimersByTime(749);
    expect(FakeSocket.instances).toHaveLength(2);
    vi.advanceTimersByTime(1);
    expect(FakeSocket.instances).toHaveLength(3);
    close();
  });

  it("reconnects promptly when a hidden page becomes visible with a stale socket", () => {
    vi.useFakeTimers();
    FakeSocket.instances = [];
    globalThis.WebSocket = FakeSocket as unknown as typeof WebSocket;
    let visibility: DocumentVisibilityState = "hidden";
    const original = Object.getOwnPropertyDescriptor(document, "visibilityState");
    Object.defineProperty(document, "visibilityState", {
      configurable: true,
      get: () => visibility,
    });
    const client = new LiveClient({ baseUrl: "https://hub.example.test" });
    const close = client.connectStream(
      () => ({}),
      { onEvent() {}, onAppEvent() {}, onStatus() {} },
    );
    const first = FakeSocket.instances[0]!;
    first.open();
    first.message({ type: "ready", at: 1 });

    // Background tabs suspend timers; simulate time passing without pings.
    vi.setSystemTime(Date.now() + 45_000);
    visibility = "visible";
    document.dispatchEvent(new Event("visibilitychange"));
    expect(FakeSocket.instances).toHaveLength(2);
    close();
    if (original) Object.defineProperty(document, "visibilityState", original);
  });
});
