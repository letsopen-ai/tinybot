import { describe, expect, it } from "vitest";
import {
  INTERACTIVE_FALLBACK_TEXT,
  MAX_REPLY_BLOCKS,
  UNAVAILABLE_ITEM_TEXT,
  isReservedAuthorityLabel,
  parseReplyText,
  replyBlocksToText,
  validateReplyPayload,
} from "../src/index";
import { cardFixture, renderCardReply, specToPatchLines } from "./fixtures/cards";

const fence = (...lines: string[]) => ["```spec", ...lines, "```"].join("\n");
const ROOT = '{"op":"add","path":"/root","value":"card"}';
const element = (id: string, value: unknown) =>
  JSON.stringify({ op: "add", path: `/elements/${id}`, value });
const cardWith = (children: Record<string, unknown>, props: unknown = {}) =>
  fence(
    ROOT,
    element("card", { type: "Card", props, children: Object.keys(children) }),
    ...Object.entries(children).map(([id, value]) => element(id, value)),
  );
const textEl = (text: unknown, extra: Record<string, unknown> = {}) => ({
  type: "Text",
  props: { text, ...extra },
  children: [],
});
const button = (label: string, props: Record<string, unknown> = {}) => ({
  type: "ActionButton",
  props: { label, ...props },
  children: [],
  on: { press: { action: "REPLY_ACTION", params: { message: "Go on" } } },
});
const broken = fence(ROOT, element("card", { type: "Mystery", props: {}, children: [] }));

function firstSpec(reply: string) {
  const block = parseReplyText(reply).blocks.find((item) => item.type === "ui");
  if (block?.type !== "ui") throw new Error("no card block");
  return block.spec;
}

describe("ordered reply blocks", () => {
  const basic = renderCardReply(cardFixture("card_basic").spec);
  const list = renderCardReply(cardFixture("list_card").spec);

  it("keeps prose before, between and after cards, across assistant turns", () => {
    const parsed = parseReplyText([`Before.\n${basic}`, `Between.\n${list}\nAfter.`]);
    expect(parsed.blocks.map((block) => block.type)).toEqual(["text", "ui", "text", "ui", "text"]);
    expect(parsed.blocks.map((block) => block.id)).toEqual(["b1", "b2", "b3", "b4", "b5"]);
    expect(parsed.text).toBe("Before.\n\nBetween.\n\nAfter.");
    const projection = replyBlocksToText(parsed.blocks);
    expect(projection).toContain("Before.\n\nTrip overview\nConfirmed\n");
    expect(projection).toContain("- Milk");
    expect(projection.endsWith("After.")).toBe(true);
  });

  it("does not let a fence left open in one turn swallow the next", () => {
    const parsed = parseReplyText([`Start.\n\`\`\`spec\n${ROOT}`, `Then.\n${basic}`]);
    expect(parsed.blocks.map((block) => block.type)).toEqual(["text", "broken", "text", "ui"]);
  });

  it("keeps a valid card and the prose beside a broken one", () => {
    const parsed = parseReplyText(`**Intro**\n${basic}\nMiddle.\n${broken}\nEnd.`);
    expect(parsed.valid).toBe(false);
    expect(parsed.blocks.map((block) => block.type)).toEqual(["text", "ui", "text", "broken", "text"]);
    expect(parsed.blocks[3]).toMatchObject({ reason: "unknown component type: Mystery" });
    expect(replyBlocksToText(parsed.blocks)).not.toContain("Mystery");
  });

  it("gives a card-only reply readable text", () => {
    expect(replyBlocksToText(parseReplyText(basic).blocks)).toBe(
      "Trip overview\nConfirmed\nYour window seat is confirmed for the evening flight.",
    );
    expect(replyBlocksToText(parseReplyText(broken).blocks)).toBe("");
    expect(INTERACTIVE_FALLBACK_TEXT.length).toBeGreaterThan(0);
  });

  it(`caps a reply at ${MAX_REPLY_BLOCKS} blocks without dropping content`, () => {
    const reply = Array.from({ length: 5 }, (_, index) => `Part ${index}.\n${basic}`).join("\n");
    const parsed = parseReplyText(`${reply}\nThe very end.`);
    expect(parsed.blocks).toHaveLength(MAX_REPLY_BLOCKS);
    const last = parsed.blocks.at(-1)!;
    expect(last.type).toBe("text");
    const text = replyBlocksToText(parsed.blocks);
    for (const expected of ["Part 0.", "Part 4.", "The very end."]) expect(text).toContain(expected);
    expect(text.match(/Trip overview/g)).toHaveLength(5);
  });
});

describe("missing closing braces", () => {
  const lines = specToPatchLines(cardFixture("card_basic").spec);

  it.each([1, 2, 3])("completes a line missing %i", (count) => {
    const cut = lines.map((line) =>
      line.includes('"/elements/badge"')
        ? '{"op":"add","path":"/elements/badge","value":{"type":"Badge","children":[],"props":{"label":"Confirmed"}}}'.slice(0, count === 1 ? -1 : -2)
        : line,
    );
    if (count === 3) {
      const index = cut.findIndex((line) => line.includes('"/elements/card"'));
      cut[index] = '{"op":"add","path":"/elements/card","value":{"type":"Card","children":["badge","summary","rule"],"props":{"title":"Trip"';
    }
    const parsed = parseReplyText(fence(...cut));
    expect(parsed.errors).toEqual([]);
    expect(parsed.repaired).toBe(true);
  });

  it("rejects a line needing four, or whose completion does not validate", () => {
    for (const bad of [
      '{"op":"add","path":"/elements/card","value":{"type":"Card","props":{"x":{"y":"z"',
      '{"op":"add","path":"/elements/card","value":{"type":"Card","props":{"title":5}}',
      '{"op":"add","path":"/elements/card","value":{"type":"Card","props":{"title":"cut off',
    ]) {
      const parsed = parseReplyText(fence(ROOT, bad));
      expect(parsed.valid, bad).toBe(false);
      expect(parsed.errors[0], bad).toContain("invalid spec patch lines");
    }
  });

  it("never completes a button or a secret card line", () => {
    for (const value of [button("Go"), { type: "ConnectorSecret", props: { provider: "github" } }]) {
      const reply = fence(
        ROOT,
        element("card", { type: "Card", props: {}, children: ["x"] }),
        element("x", value).slice(0, -1),
      );
      expect(parseReplyText(reply).valid).toBe(false);
    }
  });
});

describe("per-element degradation", () => {
  it("turns numbers into strings and drops unknown props", () => {
    const spec = firstSpec(
      cardWith(
        {
          kv: { type: "KeyValue", props: { label: "Seats", value: 42 }, children: [] },
          text: textEl("Hello", { size: "xl" }),
          badge: { type: "Badge", props: { label: true }, children: [] },
          list: { type: "List", props: { items: [1, "two"] }, children: [] },
        },
        { title: 7, subtitle: "x" },
      ),
    );
    expect(spec.elements.card?.props).toEqual({ title: "7" });
    expect(spec.elements.kv?.props).toEqual({ label: "Seats", value: "42" });
    expect(spec.elements.text?.props).toEqual({ text: "Hello" });
    expect(spec.elements.badge?.props).toEqual({ label: "true" });
    expect(spec.elements.list?.props).toEqual({ items: ["1", "two"] });
    // What gets stored passes the strict validator used for clicks.
    expect(validateReplyPayload(spec).ok).toBe(true);
  });

  it("isolates one unreadable leaf", () => {
    const spec = firstSpec(cardWith({ ok: textEl("Fine"), bad: textEl({ $state: "/secret" }) }));
    expect(spec.elements.ok?.props).toEqual({ text: "Fine" });
    expect(spec.elements.bad).toMatchObject({ type: "Text", props: { text: UNAVAILABLE_ITEM_TEXT } });
    expect(validateReplyPayload(spec).ok).toBe(true);
  });

  it("rejects a card with nothing readable", () => {
    expect(parseReplyText(cardWith({ bad: textEl(null) })).valid).toBe(false);
  });

  it.each([
    ["extra ActionButton prop", { b: button("Go", { url: "https://example.com" }) }],
    ["numeric ActionButton label", { b: button(1 as unknown as string) }],
    ["extra ConnectorSecret prop", { s: { type: "ConnectorSecret", props: { provider: "github", url: "x" }, children: [] } }],
    ["binding on Text", { t: { ...textEl("x"), on: button("Go").on } }],
    ["binding inside Text props", { t: textEl("x", { on: button("Go").on }) }],
    ["over-long text", { t: textEl("x".repeat(2001)) }],
  ])("stays strict for %s", (_label, children) => {
    expect(parseReplyText(cardWith({ ok: textEl("Fine"), ...children })).valid).toBe(false);
  });

  it("stays strict for dangerous keys", () => {
    const reply = fence(
      ROOT,
      '{"op":"add","path":"/elements/card","value":{"type":"Card","props":{"constructor":1},"children":[]}}',
    );
    expect(parseReplyText(reply).valid).toBe(false);
  });
});

describe("reserved authority labels", () => {
  it.each([
    "Approve",
    "Allow once",
    "Always allow",
    "Allow always",
    "✅ Approve",
    "Approve now!",
    "Grant  access",
    "Authorize",
    "批准",
    "同 意",
    "允许",
    "拒绝",
    "App\u200Brove",
    "Approve\u200B",
    "\u0410pprove",
    "Ａｐｐｒｏｖｅ",
    "Dény",
  ])("rejects %j", (label) => {
    expect(isReservedAuthorityLabel(label)).toBe(true);
    expect(parseReplyText(cardWith({ b: button(label) })).valid).toBe(false);
  });

  it("leaves ordinary labels alone", () => {
    for (const label of ["Stop the timer", "Show details", "Check me in", "查看详情"]) {
      expect(isReservedAuthorityLabel(label), label).toBe(false);
    }
  });
});
