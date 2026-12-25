import { describe, expect, it } from "vitest";
import {
  STREAMING_PENDING_TYPE,
  extractStreamingSpec,
  parseReplyText,
  parseStreamingReply,
  streamingSpecSource,
  stripSpecFences,
} from "../src/reply";

const LINE = '{"op":"add","path":"/root","value":"card"}';

describe("extractStreamingSpec", () => {
  it("only ever grows as the reply streams in", () => {
    const reply = `Intro.\n\`\`\`\`spec\n${LINE}\n${LINE}\n\`\`\`\`\nBetween.\n  \`\`\`spec\n  ${LINE}\n  \`\`\`\nDone.`;
    let previous = "";
    for (let length = 0; length <= reply.length; length += 1) {
      const next = extractStreamingSpec(reply.slice(0, length))?.text ?? "";
      expect(next.startsWith(previous)).toBe(true);
      previous = next;
    }
    expect(extractStreamingSpec(reply)).toEqual({
      text: `\u001e6\n${LINE}\n${LINE}\n\u001e16\n${LINE}\n`,
      done: true,
    });
  });

  it("reports an unclosed fence as not done and ignores other fences", () => {
    expect(extractStreamingSpec("```spec")).toBeNull();
    expect(extractStreamingSpec("```spec\n")).toEqual({ text: "\u001e0\n", done: false });
    expect(extractStreamingSpec("```json\n{}\n```\n")).toBeNull();
    expect(extractStreamingSpec("````md\n```spec\n```\n````\n")).toBeNull();
  });
});

const add = (id: string, value: object) =>
  JSON.stringify({ op: "add", path: `/elements/${id}`, value });
const card = (title: string, children: string[]) =>
  add("card", { type: "Card", props: { title }, children });
const text = (value: string) => ({ type: "Text", props: { text: value }, children: [] });
const button = (label: string) => ({
  type: "ActionButton",
  props: { label },
  children: [],
  on: { press: { action: "REPLY_ACTION", params: { message: label } } },
});

/** What a client draws for this much of a reply. */
function live(reply: string) {
  const spec = extractStreamingSpec(reply);
  const prose = stripSpecFences(reply, { holdPartialFence: true });
  return spec ? parseStreamingReply(prose, spec) : [];
}

function types(block: ReturnType<typeof live>[number]) {
  if (block.type !== "ui") return [];
  return Object.values(block.spec.elements).map((element) => element.type);
}

describe("parseStreamingReply", () => {
  it("draws elements as their lines complete, with placeholders for listed children", () => {
    const start = `\`\`\`spec\n${LINE}\n`;
    expect(types(live(start)[0]!)).toEqual(["Card", STREAMING_PENDING_TYPE]);
    const withCard = `${start}${card("Trip", ["a", "b"])}\n`;
    expect(types(live(withCard)[0]!)).toEqual(["Card", STREAMING_PENDING_TYPE, STREAMING_PENDING_TYPE]);
    // A half-written line is not drawn yet.
    const half = `${withCard}${add("a", text("Seat 14A")).slice(0, -1)}`;
    expect(types(live(half)[0]!)).toEqual(types(live(withCard)[0]!));
    expect(types(live(`${withCard}${add("a", text("Seat 14A"))}\n`)[0]!)).toEqual([
      "Card",
      "Text",
      STREAMING_PENDING_TYPE,
    ]);
  });

  it("ends with the same block ids, order and specs as the finished reply", () => {
    const fence = (title: string) =>
      `\`\`\`spec\n${LINE}\n${card(title, ["a"])}\n${add("a", text(title))}\n\`\`\`\n`;
    const reply = `First.\n\n${fence("One")}${fence("Two")}\nThen.\n\n${fence("Three")}Done.`;
    const drawn = live(reply);
    const stored = parseReplyText(reply).blocks;
    expect(drawn.map((block) => [block.id, block.type])).toEqual(
      stored.map((block) => [block.id, block.type]),
    );
    expect(JSON.parse(JSON.stringify(drawn))).toEqual(JSON.parse(JSON.stringify(stored)));
    // Block ids never move while the reply streams.
    const seen = new Map<string, string>();
    for (let length = 1; length <= reply.length; length += 1) {
      for (const block of live(reply.slice(0, length))) {
        expect(seen.get(block.id) ?? block.type).toBe(block.type);
        seen.set(block.id, block.type);
      }
    }
  });

  it("skips bad lines and never draws a reserved or unbound button", () => {
    const reply = `\`\`\`spec\n${LINE}\n${card("T", ["ok", "bad", "unbound", "evil", "x"])}\nnot json\n${add(
      "ok",
      button("Check in"),
    )}\n${add("bad", button("Approve"))}\n${add("unbound", { type: "ActionButton", props: { label: "Go" } })}\n${add(
      "evil",
      { type: "Iframe", props: {} },
    )}\n`;
    const [block] = live(reply);
    expect(block?.type === "ui" && block.spec.elements.card?.children).toEqual(["ok", "x"]);
    expect(types(block!).sort()).toEqual(["ActionButton", "Card", STREAMING_PENDING_TYPE].sort());
  });

  it("drops placeholders once a fence has closed", () => {
    const reply = `\`\`\`spec\n${LINE}\n${card("T", ["missing"])}\n\`\`\`\n`;
    expect(types(live(reply)[0]!)).toEqual(["Card"]);
  });

  it("shows the source without fence headers", () => {
    const spec = extractStreamingSpec(`\`\`\`spec\n${LINE}\n\`\`\`\n\`\`\`spec\n${LINE}\n`)!;
    expect(streamingSpecSource(spec.text)).toBe(`${LINE}\n\n${LINE}\n`);
  });
});
