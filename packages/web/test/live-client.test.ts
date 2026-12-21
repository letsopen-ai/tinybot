import { afterEach, describe, expect, it, vi } from "vitest";
import type { ApiEvent } from "@tinybots/protocol";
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
    this.readyState = 3;
    this.onclose?.();
  }

  open(): void {
    this.readyState = 1;
    this.onopen?.();
  }

  message(event: ApiEvent): void {
    this.onmessage?.({ data: JSON.stringify(event) });
  }
}

describe("LiveClient event stream", () => {
  const originalWebSocket = globalThis.WebSocket;

  afterEach(() => {
    globalThis.WebSocket = originalWebSocket;
    FakeSocket.instances = [];
    vi.restoreAllMocks();
  });

  it("reconnects from the last sequence on wake without duplicating events", () => {
    FakeSocket.instances = [];
    globalThis.WebSocket = FakeSocket as unknown as typeof WebSocket;
    const client = new LiveClient({ baseUrl: "https://hub.example.test" });
    let lastSeq = 0;
    const events: ApiEvent[] = [];
    const statuses: string[] = [];
    const close = client.connectEvents(
      "bot 1",
      () => lastSeq,
      {
        onEvent(event) {
          if (event.seq <= lastSeq) return;
          lastSeq = event.seq;
          events.push(event);
        },
        onStatus(status) {
          statuses.push(status);
        },
      },
    );
    expect(FakeSocket.instances[0]?.url).toBe(
      "wss://hub.example.test/api/bots/bot%201/events?after=0",
    );
    FakeSocket.instances[0]?.open();
    const event = {
      seq: 3,
      botId: "bot 1",
      at: 1,
      type: "run.delta",
      sessionId: "s1",
      runId: "r1",
      text: "Hi",
    } as ApiEvent;
    FakeSocket.instances[0]?.message(event);
    expect(events).toHaveLength(1);
    FakeSocket.instances[0]?.close();
    expect(statuses.at(-1)).toBe("closed");

    window.dispatchEvent(new Event("online"));
    expect(FakeSocket.instances).toHaveLength(2);
    expect(FakeSocket.instances[1]?.url).toBe(
      "wss://hub.example.test/api/bots/bot%201/events?after=3",
    );
    FakeSocket.instances[1]?.open();
    FakeSocket.instances[1]?.message(event);
    expect(events).toHaveLength(1);
    close();
  });
});
