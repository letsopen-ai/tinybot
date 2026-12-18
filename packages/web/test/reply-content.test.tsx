import { describe, expect, it } from "vitest";
import { CURRENT_TIMING_LARGE } from "./test-helpers";
import type { Spec } from "@json-render/core";
import { REPLY_ACTION, SAMPLE_REPLY_SPEC, validateReplyPayload } from "../src/lib/json-render";
import { ReplyContent } from "../src/components/ReplyContent";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { createAppStore } from "../src/lib/store";
import { vi } from "vitest";

void CURRENT_TIMING_LARGE;

function validSpec(message = "Check me in. I prefer window seats on evening flights."): Spec {
  return {
    root: "card",
    elements: {
      card: { type: "Card", props: { title: "Flight" }, children: ["text", "action"] },
      text: { type: "Text", props: { text: "Ready to check in." }, children: [] },
      action: {
        type: "ActionButton",
        props: { label: "Check me in" },
        children: [],
        on: { press: { action: REPLY_ACTION, params: { message } } },
      },
    },
  };
}

describe("restricted json-render validation", () => {
  it("validates the sample and a valid REPLY_ACTION reply", () => {
    expect(validateReplyPayload(SAMPLE_REPLY_SPEC).ok).toBe(true);
    const result = validateReplyPayload(validSpec());
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.allowedMessages.has("Check me in. I prefer window seats on evening flights.")).toBe(true);
    }
  });

  it.each([
    ["null payload", null],
    ["string payload", "plain string"],
    ["malformed JSON string", "{not json"],
    ["missing root", { root: "", elements: {} }],
    ["missing root element", { root: "missing", elements: { a: { type: "Text", props: { text: "x" } } } }],
    ["unknown component", { root: "a", elements: { a: { type: "ApprovalCard", props: {} } } }],
    ["unknown action", validWithAction("open_url")],
    ["watch action", validWithAction("watch")],
    ["onSuccess in binding", bindingWithExtra("onSuccess", { set: { x: 1 } })],
    ["onError in binding", bindingWithExtra("onError", { set: { x: 1 } })],
    ["element watch key", { ...validSpec(), elements: { ...validSpec().elements, action: { ...validSpec().elements.action, watch: {} } } }],
    ["arbitrary URL prop", { root: "a", elements: { a: { type: "ActionButton", props: { label: "Go", url: "https://evil.example" }, on: { press: { action: "REPLY_ACTION", params: { message: "hi" } } }, children: [] } } }],
    ["state mutation", { root: "a", elements: { a: { type: "Text", props: { text: "hi" }, children: [] } }, state: { x: 1 } }],
    ["$state param", { root: "a", elements: { a: { type: "ActionButton", props: { label: "Go" }, children: [], on: { press: { action: "REPLY_ACTION", params: { message: { $state: "/secret" } } } } } } }],
    ["ActionButton without binding", { root: "a", elements: { a: { type: "ActionButton", props: { label: "Go" }, children: [] } } }],
    ["action on non-button", { root: "a", elements: { a: { type: "Text", props: { text: "hi" }, children: [], on: { press: { action: "REPLY_ACTION", params: { message: "hi" } } } } } }],
    ["cycles", { root: "a", elements: { a: { type: "Stack", props: {}, children: ["b"] }, b: { type: "Stack", props: {}, children: ["a"] } } }],
    ["empty action message", { root: "a", elements: { a: { type: "ActionButton", props: { label: "Go" }, children: [], on: { press: { action: "REPLY_ACTION", params: { message: "   " } } } } } }],
  ])("rejects %s", (_label, payload) => {
    expect(validateReplyPayload(payload).ok).toBe(false);
  });

  function validWithAction(action: string): unknown {
    const spec = validSpec();
    const actionEl = spec.elements.action as { on?: unknown };
    actionEl.on = { press: { action, params: { message: "Hi" } } };
    return spec;
  }

  function bindingWithExtra(key: string, value: unknown): unknown {
    const spec = validSpec();
    const actionEl = spec.elements.action as { on?: Record<string, Record<string, unknown>> };
    actionEl.on = {
      press: {
        action: REPLY_ACTION,
        params: { message: "Hi" },
        [key]: value,
      },
    };
    return spec;
  }
});

describe("ReplyContent", () => {
  it("renders a valid reply and turns a clicked REPLY_ACTION into an ordinary message", async () => {
    const user = userEvent.setup();
    const onReplyAction = vi.fn();
    render(<ReplyContent payload={validSpec()} prose="Fallback prose" onReplyAction={onReplyAction} />);
    expect(screen.getByText("Ready to check in.")).toBeTruthy();
    expect(screen.queryByText("Fallback prose")).toBeNull();
    await user.click(screen.getByRole("button", { name: "Check me in" }));
    expect(onReplyAction).toHaveBeenCalledTimes(1);
    expect(onReplyAction).toHaveBeenCalledWith(
      "Check me in. I prefer window seats on evening flights.",
    );
  });

  it.each([
    ["disallowed watch action", validWithWatch()],
    ["malformed structure", { root: "x", elements: { x: { type: "Missing", props: {} } } }],
    ["success handler chain", bindingWithSuccess()],
  ])("falls back to prose without crashing for %s", (_label, payload) => {
    const { container } = render(
      <ReplyContent payload={payload} prose="Plain fallback prose" onReplyAction={() => undefined} />,
    );
    expect(screen.getByText("Plain fallback prose")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Stop" })).toBeNull();
    expect(container.textContent).not.toContain("Stop");
  });

  it("keeps presentational text non-interactive even when it says Stop or Undo", () => {
    const payload = {
      root: "card",
      elements: {
        card: {
          type: "Card",
          props: { title: "Stop" },
          children: ["badge"],
        },
        badge: { type: "Badge", props: { label: "Undo" }, children: [] },
      },
    };
    render(<ReplyContent payload={payload} prose="Fallback" />);
    expect(screen.getByText("Stop")).toBeTruthy();
    expect(screen.getByText("Undo")).toBeTruthy();
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("valid reply callback can send through the store like a user message", async () => {
    const user = userEvent.setup();
    const store = createAppStore({ timing: CURRENT_TIMING_LARGE });
    render(
      <ReplyContent
        payload={validSpec("Hello there")}
        prose="Fallback"
        onReplyAction={(message) => store.sendMessage(message)}
      />,
    );
    await user.click(screen.getByRole("button", { name: "Check me in" }));
    const session = store.getState().sessions.find((candidate) => candidate.id === "tokyo");
    expect(session?.messages.at(-2)).toMatchObject({ role: "user", text: "Hello there" });
    store.destroy();
  });
});

function validWithWatch(): unknown {
  const spec = validSpec();
  (spec.elements.action as { on?: unknown }).on = {
    press: { action: "watch", params: { message: "Stop" } },
  };
  return spec;
}

function bindingWithSuccess(): unknown {
  const spec = validSpec();
  (spec.elements.action as { on?: unknown }).on = {
    press: {
      action: REPLY_ACTION,
      params: { message: "Hi" },
      onSuccess: { set: { approved: true } },
    },
  };
  return spec;
}
