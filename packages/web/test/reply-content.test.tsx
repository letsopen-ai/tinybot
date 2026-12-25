import { describe, expect, it } from "vitest";
import { CURRENT_TIMING_LARGE } from "./test-helpers";
import type { Spec } from "@json-render/core";
import { parseReplyText } from "@tinybots/protocol";
import { incompleteChildrenRawSpec } from "../../protocol/test/fixtures/incomplete-children-reply";
import { REPLY_ACTION, SAMPLE_REPLY_SPEC, validateReplyPayload } from "../src/lib/json-render";
import { ReplyContent } from "../src/components/ReplyContent";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { createAppStore } from "../src/lib/store";
import { AppStoreContext } from "../src/lib/AppContext";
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
  it("accepts a block parsed by the server-side reply parser", () => {
    const reply = [
      "Here is the card.",
      "```spec",
      '{"op":"add","path":"/root","value":"card"}',
      '{"op":"add","path":"/elements/card","value":{"type":"Card","props":{"title":"Flight"},"children":["text","action"]}}',
      '{"op":"add","path":"/elements/text","value":{"type":"Text","props":{"text":"Seat 14A"},"children":[]}}',
      '{"op":"add","path":"/elements/action","value":{"type":"ActionButton","props":{"label":"Check in"},"children":[],"on":{"press":{"action":"REPLY_ACTION","params":{"message":"Check me in"}}}}}',
      "```",
    ].join("\n");
    const parsed = parseReplyText(reply);
    expect(parsed.valid).toBe(true);
    expect(parsed.text).toBe("Here is the card.");
    expect(parsed.spec).toBeDefined();
    const validated = validateReplyPayload(parsed.spec);
    expect(validated.ok).toBe(true);
    if (validated.ok) expect(validated.allowedMessages.has("Check me in")).toBe(true);
  });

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


  function exponentialStackSpec(count = 40): unknown {
    const elements: Record<string, unknown> = {};
    for (let index = 0; index < count; index += 1) {
      elements[`s${index}`] =
        index === count - 1
          ? { type: "Text", props: { text: "leaf" }, children: [] }
          : { type: "Stack", props: {}, children: [`s${index + 1}`, `s${index + 1}`] };
    }
    return { root: "s0", elements };
  }

  function chainSpec(length: number): unknown {
    const elements: Record<string, unknown> = {};
    for (let index = 0; index < length; index += 1) {
      elements[`n${index}`] =
        index === length - 1
          ? { type: "Text", props: { text: "leaf" }, children: [] }
          : { type: "Stack", props: {}, children: [`n${index + 1}`] };
    }
    return { root: "n0", elements };
  }

  function prototypeBombSpec(): unknown {
    return JSON.parse(
      '{"root":"__proto__","elements":{"__proto__":{"type":"Text","props":{"text":"x"},"children":[]}}}',
    );
  }

  it("rejects prototype-chain component types and element keys without throwing", () => {
    for (const type of ["constructor", "toString", "hasOwnProperty", "__proto__"]) {
      const payload = {
        root: "a",
        elements: { a: { type, props: {}, children: [] } },
      };
      expect(() => validateReplyPayload(payload)).not.toThrow();
      expect(validateReplyPayload(payload).ok).toBe(false);
    }
    expect(() => validateReplyPayload(prototypeBombSpec())).not.toThrow();
    expect(validateReplyPayload(prototypeBombSpec()).ok).toBe(false);
    const childBomb = {
      root: "a",
      elements: { a: { type: "Stack", props: {}, children: ["__proto__"] } },
    };
    expect(validateReplyPayload(childBomb).ok).toBe(false);
    const ownProtoBomb = JSON.parse(
      '{"root":"a","elements":{"a":{"type":"Stack","props":{},"children":["__proto__"]},"__proto__":{"type":"Text","props":{"text":"x"},"children":[]}}}',
    );
    expect(validateReplyPayload(ownProtoBomb).ok).toBe(false);
  });

  it("rejects exponential duplicate-child DAGs, multiple parents, orphans and excessive depth", () => {
    expect(validateReplyPayload(exponentialStackSpec(40)).ok).toBe(false);
    expect(validateReplyPayload(chainSpec(12 + 1)).ok).toBe(false);
    expect(validateReplyPayload(chainSpec(12)).ok).toBe(true);
    const sharedChild = {
      root: "root",
      elements: {
        root: { type: "Stack", props: {}, children: ["a", "b"] },
        a: { type: "Stack", props: {}, children: ["leaf"] },
        b: { type: "Stack", props: {}, children: ["leaf"] },
        leaf: { type: "Text", props: { text: "shared" }, children: [] },
      },
    };
    expect(validateReplyPayload(sharedChild).ok).toBe(false);
    const duplicateChild = {
      root: "root",
      elements: {
        root: { type: "Stack", props: {}, children: ["leaf", "leaf"] },
        leaf: { type: "Text", props: { text: "duplicate" }, children: [] },
      },
    };
    expect(validateReplyPayload(duplicateChild).ok).toBe(false);
    const orphan = {
      root: "root",
      elements: {
        root: { type: "Text", props: { text: "root" }, children: [] },
        orphan: { type: "Text", props: { text: "orphan" }, children: [] },
      },
    };
    expect(validateReplyPayload(orphan).ok).toBe(false);
    const cycle = {
      root: "root",
      elements: {
        root: { type: "Stack", props: {}, children: ["a"] },
        a: { type: "Stack", props: {}, children: ["b"] },
        b: { type: "Stack", props: {}, children: ["a"] },
      },
    };
    expect(validateReplyPayload(cycle).ok).toBe(false);
  });

  it("renders prose fallback for prototype-chain and exponential payloads without hanging", () => {
    const payloads: unknown[] = [
      { root: "a", elements: { a: { type: "constructor", props: {}, children: [] } } },
      exponentialStackSpec(40),
      prototypeBombSpec(),
    ];
    for (const payload of payloads) {
      const start = performance.now();
      const { unmount } = render(
        <ReplyContent payload={payload} prose="Safe fallback prose" />,
      );
      expect(screen.getByText("Safe fallback prose")).toBeTruthy();
      expect(performance.now() - start).toBeLessThan(500);
      unmount();
    }
  });

describe("ReplyContent", () => {
  it("repairs the real reply whose card children omitted later elements and renders them", () => {
    render(
      <ReplyContent
        payload={incompleteChildrenRawSpec()}
        prose="Intro prose."
      />,
    );
    expect(screen.getByText("Placeholder program · 12-week plan")).toBeTruthy();
    expect(screen.getByText("Placeholder phase two")).toBeTruthy();
    expect(screen.getByText("Placeholder phase five")).toBeTruthy();
    expect(screen.getByText("Placeholder band four")).toBeTruthy();
    expect(screen.getByText("Intro prose.")).toBeTruthy();
    expect(screen.queryByText(/Couldn't draw this card/)).toBeNull();
  });

  it("shows a visible fallback and reveals raw JSON on demand when a spec cannot render", async () => {
    const user = userEvent.setup();
    const raw = '{"op":"add","path":"/elements/card","value":{"type":"Missing"}}';
    const { container } = render(
      <ReplyContent
        payload={{ root: "card", elements: { card: { type: "Missing", props: {}, children: [] } } }}
        prose="Intro prose."
        fallback={{ raw, reason: "unknown component type: Missing" }}
      />,
    );
    expect(screen.getByText("Intro prose.")).toBeTruthy();
    expect(screen.getByText("Couldn't draw this card.")).toBeTruthy();
    expect(container.textContent).toContain("unknown component type: Missing");
    expect(screen.queryByText(raw)).toBeNull();
    await user.click(screen.getByRole("button", { name: "Show raw JSON" }));
    expect(screen.getByText(raw)).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "Hide raw JSON" }));
    expect(screen.queryByText(raw)).toBeNull();
  });

  it("shows the fallback instead of silently dropping orphans under a leaf root", () => {
    render(
      <ReplyContent
        payload={{
          root: "note",
          elements: {
            note: { type: "Text", props: { text: "Root text" }, children: [] },
            orphan: { type: "Text", props: { text: "Orphan text" }, children: [] },
          },
        }}
        prose="Intro prose."
      />,
    );
    expect(screen.getByText("Intro prose.")).toBeTruthy();
    expect(screen.getByText("Couldn't draw this card.")).toBeTruthy();
    expect(screen.queryByText("Root text")).toBeNull();
    expect(screen.queryByText("Orphan text")).toBeNull();
  });

  it("uses the visible fallback title for a spec-only reply that cannot render", () => {
    const { container } = render(
      <ReplyContent
        payload={{ root: "card", elements: { card: { type: "Missing", props: {}, children: [] } } }}
        prose=""
        fallback={{ raw: '{"op":"add","path":"/root","value":"card"}' }}
      />,
    );
    expect(container.textContent).toContain(
      "Interactive view unavailable — couldn't draw this card.",
    );
    expect(screen.getByRole("button", { name: "Show raw JSON" })).toBeTruthy();
  });

  it("renders a valid reply and turns a clicked REPLY_ACTION into an ordinary message", async () => {
    const user = userEvent.setup();
    const onReplyAction = vi.fn();
    render(<ReplyContent payload={validSpec()} prose="Fallback prose" onReplyAction={onReplyAction} />);
    expect(screen.getByText("Ready to check in.")).toBeTruthy();
    expect(screen.getByText("Fallback prose")).toBeTruthy();
    await user.click(screen.getByRole("button", { name: /^Check me in/ }));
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

  it("shows a visible fallback instead of a blank reply when a spec-only payload fails", () => {
    const { container } = render(
      <ReplyContent
        payload={{ root: "x", elements: { x: { type: "Missing", props: {} } } }}
        prose=""
      />,
    );
    expect(container.textContent).toContain("Interactive view unavailable");
    expect(container.textContent).not.toBe("");
  });

  it("renders the allowlisted GitHub ConnectorSecret setup card", () => {
    const store = createAppStore();
    try {
      const payload = {
        root: "card",
        elements: {
          card: { type: "Card", props: { title: "GitHub" }, children: ["setup"] },
          setup: {
            type: "ConnectorSecret",
            props: { provider: "github" },
            children: [],
          },
        },
      };
      render(
        <AppStoreContext.Provider value={store}>
          <ReplyContent payload={payload} prose="Fallback prose" />
        </AppStoreContext.Provider>,
      );
      expect(screen.getByText("Connect GitHub MCP")).toBeTruthy();
      expect(screen.getByText("api.githubcopilot.com")).toBeTruthy();
      expect(screen.getByText("https://api.githubcopilot.com/mcp/")).toBeTruthy();
      expect(screen.getByText("Access token · Bearer")).toBeTruthy();
      expect(screen.getByLabelText("GitHub access token")).toBeTruthy();
      expect(screen.getByText("Fallback prose")).toBeTruthy();
    } finally {
      store.destroy();
    }
  });

  it.each([
    [
      "unknown provider",
      {
        root: "card",
        elements: {
          card: { type: "Card", props: {}, children: ["setup"] },
          setup: { type: "ConnectorSecret", props: { provider: "gitlab" }, children: [] },
        },
      },
    ],
    [
      "model-supplied URL",
      {
        root: "card",
        elements: {
          card: { type: "Card", props: {}, children: ["setup"] },
          setup: {
            type: "ConnectorSecret",
            props: { provider: "github", url: "https://evil.example/mcp" },
            children: [],
          },
        },
      },
    ],
    [
      "action binding on setup card",
      {
        root: "card",
        elements: {
          card: { type: "Card", props: {}, children: ["setup"] },
          setup: {
            type: "ConnectorSecret",
            props: { provider: "github" },
            children: [],
            on: { press: { action: REPLY_ACTION, params: { message: "Send token" } } },
          },
        },
      },
    ],
  ])("falls back to prose for an invalid ConnectorSecret (%s)", (_label, payload) => {
    render(<ReplyContent payload={payload} prose="Plain safety fallback" />);
    expect(screen.getByText("Plain safety fallback")).toBeTruthy();
    expect(screen.queryByLabelText("GitHub access token")).toBeNull();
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
    await user.click(screen.getByRole("button", { name: /^Check me in/ }));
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
