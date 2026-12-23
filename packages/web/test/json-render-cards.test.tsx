import { describe, expect, it } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { parseReplyText } from "@tinybots/protocol";
import { CARD_FIXTURES, cardFixture, renderCardReply } from "../../protocol/test/fixtures/cards";
import { ReplyContent } from "../src/components/ReplyContent";
import { AppStoreContext } from "../src/lib/AppContext";
import { createAppStore } from "../src/lib/store";

function renderParsed(child: React.ReactNode, store = createAppStore()) {
  return {
    store,
    ...render(<AppStoreContext.Provider value={store}>{child}</AppStoreContext.Provider>),
  };
}

describe("golden reply cards render end to end", () => {
  it.each(CARD_FIXTURES)("renders $id parsed from its ```spec JSONL reply", (fixture) => {
    const parsed = parseReplyText(
      renderCardReply(fixture.spec, {
        prose: "Here is your card:",
        after: "Hope this helps.",
      }),
    );
    expect(parsed.valid).toBe(true);
    const store = createAppStore();
    try {
      const { container } = renderParsed(
        <ReplyContent payload={parsed.spec} prose={parsed.text} />,
        store,
      );
      expect(container.querySelector(".replyContent")).toBeTruthy();
      expect(container.querySelector(".replyFallback")).toBeNull();
      expect(screen.queryByText("Couldn't draw this card.")).toBeNull();
      expect(container.textContent).not.toContain("Here is your card:");
      for (const text of fixture.contains) {
        expect(container.textContent).toContain(text);
      }
      for (const label of fixture.buttons ?? []) {
        expect(screen.getByRole("button", { name: label })).toBeTruthy();
      }
      expect(container.querySelectorAll(".replyContent *").length).toBeGreaterThan(0);
    } finally {
      store.destroy();
    }
  });

  it("renders a card with surrounding prose and inline backtick mentions", () => {
    const fixture = cardFixture("list_card");
    const reply = [
      "I used a real ```spec fence this time (not a bare ``` block).",
      "",
      renderCardReply(fixture.spec),
      "",
      "Inline `code` and a ``` mention stay in the prose.",
    ].join("\n");
    const parsed = parseReplyText(reply);
    expect(parsed.valid).toBe(true);
    const store = createAppStore();
    try {
      const { container } = renderParsed(
        <ReplyContent payload={parsed.spec} prose={parsed.text} />,
        store,
      );
      expect(container.querySelector(".replyContent")).toBeTruthy();
      expect(screen.getByText("Groceries")).toBeTruthy();
      expect(screen.getByText("Milk")).toBeTruthy();
      expect(container.textContent).not.toContain("Inline `code`");
    } finally {
      store.destroy();
    }
  });
});

describe("fallback shows the actual spec text", () => {
  it("shows prose plus the failed spec instead of prose inside the raw JSON panel", async () => {
    const user = userEvent.setup();
    const reply = [
      "这里是一段与卡片无关的说明文字：",
      "",
      "```spec",
      '{"op":"add","path":"/root","value":"card"}',
      '{"op":"add","path":"/elements/card","value":{"type":"MissingWidget","props":{},"children":[]}}',
      "```",
      "",
      "结尾：这是一张示例卡片。",
    ].join("\n");
    const parsed = parseReplyText(reply);
    expect(parsed.valid).toBe(false);
    const raw = parsed.rawSpec!;
    expect(raw).toContain('"path":"/elements/card"');
    expect(raw).not.toContain("这里是一段与卡片无关的说明文字");

    const store = createAppStore();
    try {
      const { container } = renderParsed(
        <ReplyContent
          payload={undefined}
          prose={parsed.text}
          fallback={{ raw, reason: parsed.errors[0] }}
        />,
        store,
      );
      expect(container.textContent).toContain(
        "这里是一段与卡片无关的说明文字：",
      );
      expect(container.textContent).toContain("结尾：这是一张示例卡片。");
      expect(screen.getByText("Couldn't draw this card.")).toBeTruthy();
      expect(container.textContent).toContain("unknown component type");
      expect(container.querySelector(".replyFallbackJson")).toBeNull();
      await user.click(screen.getByRole("button", { name: "Show raw JSON" }));
      expect(container.querySelector(".replyFallbackJson")?.textContent).toBe(raw);
    } finally {
      store.destroy();
    }
  });

  it("shows both real cards in the raw panel for a multiple-fences failure", async () => {
    const user = userEvent.setup();
    const first = renderCardReply(cardFixture("card_basic").spec);
    const second = renderCardReply(cardFixture("list_card").spec);
    const reply = ["First:", first, "Second:", second, "End prose."].join("\n");
    const parsed = parseReplyText(reply);
    expect(parsed.valid).toBe(false);
    expect(parsed.errors).toContain("multiple spec fences (2)");
    const raw = parsed.rawSpec!;
    expect(raw).toContain('"path":"/elements/summary"');
    expect(raw).toContain('"path":"/elements/items"');
    expect(raw).not.toContain("First:");

    const store = createAppStore();
    try {
      const { container } = renderParsed(
        <ReplyContent
          payload={undefined}
          prose={parsed.text}
          fallback={{ raw, reason: parsed.errors[0] }}
        />,
        store,
      );
      expect(container.querySelector(".replyFallback")).toBeTruthy();
      expect(container.textContent).toContain("First:");
      expect(container.textContent).toContain("End prose.");
      await user.click(screen.getByRole("button", { name: "Show raw JSON" }));
      expect(container.querySelector(".replyFallbackJson")?.textContent).toBe(raw);
    } finally {
      store.destroy();
    }
  });

  it("shows the partial spec raw text for an unclosed mid-stream card", async () => {
    const user = userEvent.setup();
    const raw = [
      '{"op":"add","path":"/root","value":"card"}',
      '{"op":"add","path":"/elements/card","value":{"type":"Card"',
    ].join("\n");
    const reply = `Building the card:\n\`\`\`spec\n${raw}`;
    const parsed = parseReplyText(reply);
    expect(parsed.valid).toBe(false);
    expect(parsed.rawSpec).toBe(raw);

    const store = createAppStore();
    try {
      const { container } = renderParsed(
        <ReplyContent
          payload={undefined}
          prose={parsed.text}
          fallback={{ raw: parsed.rawSpec, reason: parsed.errors[0] }}
        />,
        store,
      );
      expect(screen.getByText("Building the card:")).toBeTruthy();
      await user.click(screen.getByRole("button", { name: "Show raw JSON" }));
      expect(container.querySelector(".replyFallbackJson")?.textContent).toBe(raw);
    } finally {
      store.destroy();
    }
  });
});


describe("invalid roots, leaf children and raw text safety", () => {
  it("shows fallback for a leaf root and for children on a leaf component", () => {
    const cases = [
      {
        root: "text",
        elements: {
          text: { type: "Text", props: { text: "Leaf root" }, children: [] },
        },
      },
      {
        root: "card",
        elements: {
          card: { type: "Card", props: { title: "Card" }, children: ["text"] },
          text: { type: "Text", props: { text: "Parent" }, children: ["badge"] },
          badge: { type: "Badge", props: { label: "Ignored child" }, children: [] },
        },
      },
    ];
    for (const payload of cases) {
      const store = createAppStore();
      try {
        const { container } = renderParsed(
          <ReplyContent payload={payload} prose="Plain fallback prose." />,
          store,
        );
        expect(container.querySelector(".replyFallback")).toBeTruthy();
        expect(container.textContent).toContain("Plain fallback prose.");
        expect(container.querySelector(".replyContent")).toBeNull();
      } finally {
        store.destroy();
      }
    }
  });

  it("keeps HTML in the raw fallback escaped as text", async () => {
    const user = userEvent.setup();
    const raw = JSON.stringify({
      op: "add",
      path: "/elements/card",
      value: {
        type: "MissingWidget",
        props: { html: '<img src=x onerror=alert(1)> & <script>alert(1)</script>' },
        children: [],
      },
    });
    const reply = ["Before.", "```spec", '{"op":"add","path":"/root","value":"card"}', raw, "```"].join(
      "\n",
    );
    const parsed = parseReplyText(reply);
    expect(parsed.valid).toBe(false);
    expect(parsed.rawSpec).toBe(`{"op":"add","path":"/root","value":"card"}\n${raw}`);

    const store = createAppStore();
    try {
      const { container } = renderParsed(
        <ReplyContent
          payload={undefined}
          prose={parsed.text}
          fallback={{ raw: parsed.rawSpec, reason: parsed.errors[0] }}
        />,
        store,
      );
      await user.click(screen.getByRole("button", { name: "Show raw JSON" }));
      const pre = container.querySelector(".replyFallbackJson");
      expect(pre).toBeTruthy();
      expect(pre?.textContent).toBe(parsed.rawSpec);
      expect(pre?.querySelector("img")).toBeNull();
      expect(pre?.querySelector("script")).toBeNull();
      expect(pre?.innerHTML).toContain("&lt;img");
      expect(pre?.innerHTML).toContain("&lt;script&gt;");
    } finally {
      store.destroy();
    }
  });
});
