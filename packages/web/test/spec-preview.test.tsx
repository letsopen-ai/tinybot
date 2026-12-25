import { afterEach, describe, expect, it } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import App from "../src/App";
import { SAMPLE_REPLY_SPEC } from "../src/lib/json-render";
import { createAppStore, type AppStore } from "../src/lib/store";
import { FakeLiveServer } from "./fake-live";

const stores: AppStore[] = [];

afterEach(() => {
  for (const store of stores.splice(0)) store.destroy();
  localStorage.clear();
});

function setup() {
  const server = new FakeLiveServer();
  server.connections[0] = {
    ...server.connections[0]!,
    status: "ready",
    config: { gatewayId: "gw", modelId: "fake-model" },
  };
  server.bots.push({
    id: "bot_1",
    name: "Sunny",
    themeColor: "apricot",
    personality: "Warm and concise.",
    soul: "You are Sunny.",
    modelConnectionId: "ai_gateway",
    modelId: "fake-model",
    autoMemory: true,
    computerMode: "auto",
    pinnedMachineId: null,
    createdAt: 1,
    updatedAt: 1,
  });
  server.sessions.set("bot_1", [
    { id: "sess_1", botId: "bot_1", title: "Cards", lastOpenedAt: 1, createdAt: 1, updatedAt: 1 },
  ]);
  server.messages.set("sess_1", []);
  server.config.autoReply = false;
  const data = new Map<string, string>();
  const store = createAppStore({
    transport: server,
    storage: {
      getItem: (key: string) => data.get(key) ?? null,
      setItem: (key: string, value: string) => void data.set(key, value),
      removeItem: (key: string) => void data.delete(key),
    },
  });
  stores.push(store);
  return { server, store };
}

const LINE_1 = '{"op":"add","path":"/root","value":"card"}\n';
const LINE_2 = '{"op":"add","path":"/elements/card","value":{"type":"Card"}}\n';

async function startRun() {
  const { server, store } = setup();
  const user = userEvent.setup();
  const view = render(<App store={store} />);
  await screen.findByRole("button", { name: "App settings" });
  await user.type(screen.getByLabelText("Message"), "Draw a card");
  await user.click(screen.getByRole("button", { name: "Send message" }));
  await waitFor(() => expect(store.getState().bots[0]?.run).toBeTruthy());
  const runId = store.getState().bots[0]!.run!.id;
  const spec = (text: string, extra: { replace?: boolean; done?: boolean } = {}) =>
    server.emit("bot_1", { type: "run.spec", sessionId: "sess_1", runId, text, ...extra });
  const session = () => store.getState().sessions.find((item) => item.id === "sess_1")!;
  return { server, store, user, view, runId, spec, session };
}

const toggle = () => screen.getByRole("button", { name: /View source|Hide source/ });
const status = (container: HTMLElement) =>
  container.querySelector(".specPreviewBar")?.textContent ?? "";

describe("live spec preview", () => {
  it("appends, replaces and removes the streamed spec, apart from the prose", async () => {
    const { spec, session } = await startRun();
    spec(LINE_1);
    spec(LINE_2);
    await waitFor(() => expect(session().streamSpec).toEqual({ text: LINE_1 + LINE_2, done: false }));
    expect(session().streamText).toBeUndefined();
    spec(LINE_2, { replace: true, done: true });
    await waitFor(() => expect(session().streamSpec).toEqual({ text: LINE_2, done: true }));
    spec("", { replace: true });
    await waitFor(() => expect(session().streamSpec).toBeUndefined());
    expect(screen.queryByRole("button", { name: /View source/ })).toBeNull();
  });

  it("keeps the source collapsed until asked and says when the card is ready", async () => {
    const { server, runId, user, view, spec } = await startRun();
    server.emit("bot_1", { type: "run.delta", sessionId: "sess_1", runId, text: "Here it comes." });
    spec(LINE_1);
    await waitFor(() => expect(status(view.container)).toContain("Drawing your card"));
    expect(toggle().getAttribute("aria-expanded")).toBe("false");
    expect(view.container.querySelector("pre.specPreviewJson")).toBeNull();
    // The text cursor gives way to the preview's own live dot.
    expect(view.container.querySelector(".streamingBubble.withText")).toBeNull();

    await user.click(toggle());
    const pre = view.container.querySelector("pre.specPreviewJson")!;
    expect(pre.getAttribute("aria-live")).toBe("off");
    spec(LINE_2);
    await waitFor(() => expect(pre.textContent).toBe(LINE_1 + LINE_2));

    spec("", { done: true });
    await waitFor(() => expect(status(view.container)).toContain("Card ready — wrapping up"));
    expect(toggle().getAttribute("aria-expanded")).toBe("true");
    await user.click(toggle());
    expect(view.container.querySelector("pre.specPreviewJson")).toBeNull();
  });

  it("draws the card while it streams, then keeps it in place when stored", async () => {
    const { server, runId, view, spec } = await startRun();
    const elements = {
      card: { type: "Card", props: { title: "Trip" }, children: ["seat", "go"] },
      seat: { type: "KeyValue", props: { label: "Seat", value: "14A" }, children: [] },
      go: {
        type: "ActionButton",
        props: { label: "Check in" },
        children: [],
        on: { press: { action: "REPLY_ACTION", params: { message: "Check in" } } },
      },
    };
    const line = (id: keyof typeof elements) =>
      `${JSON.stringify({ op: "add", path: `/elements/${id}`, value: elements[id] })}\n`;

    spec(`\u001e0\n${LINE_1}${line("card")}`);
    await screen.findByText("Trip");
    expect(view.container.querySelectorAll(".replyPending")).toHaveLength(2);
    expect(view.container.textContent).not.toContain('"op"');

    spec(line("seat"));
    spec(line("go"));
    const button = await screen.findByRole("button", { name: "Check in" });
    expect(button.hasAttribute("disabled")).toBe(true);
    expect(view.container.querySelectorAll(".replyPending")).toHaveLength(0);
    const cardNode = view.container.querySelector(".replyCard")!;

    server.emit("bot_1", {
      type: "run.finished",
      sessionId: "sess_1",
      runId,
      status: "done",
      message: {
        id: "msg_card",
        sessionId: "sess_1",
        role: "assistant",
        text: "Trip",
        blocks: [{ id: "b1", type: "ui", spec: { root: "card", elements } }],
        runId,
        createdAt: Date.now(),
      },
    });
    await waitFor(() => expect(view.container.querySelector(".specPreview")).toBeNull());
    expect(view.container.querySelector(".replyCard")).toBe(cardNode);
    expect(
      screen.getByRole("button", { name: "Check in" }).hasAttribute("disabled"),
    ).toBe(false);
    expect(view.container.querySelector(".streamingEntry")).toBeNull();
  });

  it("swaps to the finished card", async () => {
    const { server, runId, view, spec, session } = await startRun();
    spec(LINE_1, { done: true });
    await waitFor(() => expect(toggle()).toBeTruthy());
    server.emit("bot_1", {
      type: "run.finished",
      sessionId: "sess_1",
      runId,
      status: "done",
      message: {
        id: "msg_card",
        sessionId: "sess_1",
        role: "assistant",
        text: "",
        rich: SAMPLE_REPLY_SPEC,
        runId,
        createdAt: Date.now(),
      },
    });
    await screen.findByText("Interactive replies ready");
    expect(session().streamSpec).toBeUndefined();
    expect(view.container.querySelector(".specPreview")).toBeNull();
  });

  it("discards the preview when the run is stopped", async () => {
    const { server, view, spec, session } = await startRun();
    spec(LINE_1);
    await waitFor(() => expect(toggle()).toBeTruthy());
    await server.stop("bot_1", "sess_1");
    await waitFor(() => expect(session().streamSpec).toBeUndefined());
    expect(view.container.querySelector(".specPreview")).toBeNull();
  });

  it("restores the preview from history after a reload", async () => {
    const { server } = setup();
    server.activeRuns.set("sess_1", {
      id: "run_1",
      botId: "bot_1",
      sessionId: "sess_1",
      sessionTitle: "Cards",
      sourceSessionId: "sess_1",
      sourceSessionTitle: "Cards",
      status: "running",
      startedAt: 1,
      updatedAt: 1,
      streamSpec: { text: LINE_1, done: false },
    });
    const store = createAppStore({
      transport: server,
      storage: { getItem: () => null, setItem: () => {}, removeItem: () => {} },
    });
    stores.push(store);
    render(<App store={store} />);
    await screen.findByText("Drawing your card…");
  });
});
