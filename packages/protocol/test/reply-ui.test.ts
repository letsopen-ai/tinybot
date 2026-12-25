import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  REPLY_COMPONENT_INFO,
  REPLY_COMPONENT_NAMES,
  REPLY_COMPONENT_SCHEMAS,
  UNAVAILABLE_ITEM_TEXT,
  componentSignature,
  diffLines,
  linkDestination,
  parseReplyText,
  replyBlocksToText,
  uiHelpText,
  validateReplyPayload,
} from "../src/index";
import { CARD_FIXTURES, renderCardReply } from "./fixtures/cards";

const fence = (...lines: string[]) => ["```spec", ...lines, "```"].join("\n");
const ROOT = '{"op":"add","path":"/root","value":"x"}';
const single = (type: string, props: unknown) =>
  fence(
    ROOT,
    JSON.stringify({ op: "add", path: "/elements/x", value: { type, props, children: [] } }),
  );
const props = (reply: string) => {
  const parsed = parseReplyText(reply);
  expect(parsed.errors).toEqual([]);
  return parsed.spec!.elements.x!.props;
};

describe("catalog metadata", () => {
  it.each(REPLY_COMPONENT_NAMES)("has a valid example and a signature for %s", (name) => {
    expect(REPLY_COMPONENT_SCHEMAS[name].safeParse(REPLY_COMPONENT_INFO[name].example).success).toBe(true);
    expect(componentSignature(name).startsWith(`${name} {`)).toBe(true);
  });

  it("matches the signatures written in the docs", () => {
    const docs = readFileSync(new URL("../../../docs/json-render-cards.md", import.meta.url), "utf8");
    for (const name of REPLY_COMPONENT_NAMES) {
      expect(docs).toContain(`\`${componentSignature(name).replace(/\|/g, "\\|")}\``);
    }
  });

  it("writes compact signatures from the schema", () => {
    expect(componentSignature("Callout")).toBe("Callout {title?, text, tone?: info|ok|warn|error}");
    expect(componentSignature("Table")).toBe(
      "Table {columns: [string], rows: [[string|number]], caption?, searchable?: bool}",
    );
    expect(componentSignature("Grid")).toBe("Grid {columns?: 2|3|4}");
  });

  it("answers ui_help for known and unknown names", () => {
    const help = uiHelpText(["tabs", "Links", "Carousel"]);
    expect(help).toContain(componentSignature("Tabs"));
    expect(help).toContain('"type":"Links"');
    expect(help).toContain("No component named Carousel.");
    expect(uiHelpText([])).toContain("Components: Card, Stack");
  });
});

describe("forgiving data props", () => {
  it("converts scalars and drops unknown nested keys", () => {
    expect(
      props(single("KeyValues", { items: [{ label: "Seats", value: 42, color: "red" }] })),
    ).toEqual({ items: [{ label: "Seats", value: "42" }] });
    expect(
      props(single("Table", { columns: ["a", 2], rows: [[true, null]], searchable: null })),
    ).toEqual({ columns: ["a", "2"], rows: [["true", ""]] });
    expect(
      props(single("Chart", { kind: "bar", labels: [1], series: [{ name: "n", values: ["4.5"] }] })),
    ).toEqual({ kind: "bar", labels: ["1"], series: [{ name: "n", values: [4.5] }] });
    expect(props(single("Progress", { value: "3", max: "10" }))).toEqual({ value: 3, max: 10 });
    expect(props(single("Heading", { text: "Hi", level: "2" }))).toEqual({ text: "Hi", level: 2 });
  });

  it("stays strict for action bindings hidden in nested data", () => {
    const reply = single("KeyValues", {
      items: [{ label: "a", value: "b", on: { press: {} } }],
    });
    expect(parseReplyText(reply).valid).toBe(false);
  });

  it("keeps count and length limits fatal", () => {
    const rows = Array.from({ length: 101 }, () => ["x"]);
    expect(parseReplyText(single("Table", { columns: ["a"], rows })).valid).toBe(false);
  });

  it("does not change the stored input", () => {
    const payload = {
      root: "x",
      elements: {
        x: { type: "KeyValues", props: { items: [{ label: "a", value: 1 }] }, children: [] },
      },
    };
    expect(validateReplyPayload(payload, { repair: true }).ok).toBe(true);
    expect(payload.elements.x.props.items[0]!.value).toBe(1);
  });
});

describe("link destinations", () => {
  it.each([
    ["https://example.com/a?b=1", "example.com"],
    ["https://пример.example/", "xn--e1afmkfd.example"],
    ["mailto:a@example.com?subject=Hi", "a@example.com"],
  ])("allows %s", (url, shown) => expect(linkDestination(url)).toBe(shown));

  it.each([
    "http://example.com",
    "javascript:alert(1)",
    "data:text/html,x",
    "//example.com",
    "/relative",
    "https://bank.com@evil.example",
    "https://exa\nmple.com",
    " https://example.com",
    "https:\\\\evil.example",
    "mailto:a@example.com?bcc=evil@example.org",
    "mailto:a@example.com,evil@example.org",
  ])("rejects %j", (url) => {
    expect(linkDestination(url)).toBeNull();
    const parsed = parseReplyText(
      fence(
        '{"op":"add","path":"/root","value":"card"}',
        '{"op":"add","path":"/elements/card","value":{"type":"Card","props":{},"children":["t","l"]}}',
        '{"op":"add","path":"/elements/t","value":{"type":"Text","props":{"text":"ok"},"children":[]}}',
        JSON.stringify({
          op: "add",
          path: "/elements/l",
          value: { type: "Links", props: { items: [{ label: "x", url }] }, children: [] },
        }),
      ),
    );
    expect(parsed.spec?.elements.l?.props).toEqual({ text: UNAVAILABLE_ITEM_TEXT });
    // The click validator is strict and refuses the raw value outright.
    expect(
      validateReplyPayload({
        root: "l",
        elements: { l: { type: "Links", props: { items: [{ label: "x", url }] }, children: [] } },
      }).ok,
    ).toBe(false);
  });
});

describe("children left inside props", () => {
  const list = '{"op":"add","path":"/elements/x","value":{"type":"List","props":{"items":["a"],"children":[]}}';
  it.each([list, `${list}}`, `${list}}}`.slice(0, -1), list.slice(0, -1)])("repairs %s", (line) => {
    const parsed = parseReplyText(fence(ROOT, line));
    expect(parsed.errors).toEqual([]);
    expect(parsed.repaired).toBe(true);
    expect(parsed.spec!.elements.x).toEqual({ type: "List", props: { items: ["a"] }, children: [] });
  });

  it("lifts a container's child ids out of props", () => {
    const parsed = parseReplyText(
      fence(
        '{"op":"add","path":"/root","value":"card"}',
        '{"op":"add","path":"/elements/card","value":{"type":"Card","props":{"title":"T","children":["t"]}}',
        '{"op":"add","path":"/elements/t","value":{"type":"Text","props":{"text":"hi"},"children":[]}}',
      ),
    );
    expect(parsed.errors).toEqual([]);
    expect(parsed.spec!.elements.card?.children).toEqual(["t"]);
  });

  it.each([
    '{"op":"add","path":"/elements/x","value":{"type":"ActionButton","props":{"label":"Go","children":[]},"on":{"press":{"action":"REPLY_ACTION","params":{"message":"Go"}}}}}',
    '{"op":"add","path":"/elements/x","value":{"type":"ConnectorSecret","props":{"provider":"github","children":[]}}',
    '{"op":"add","path":"/elements/x","value":{"type":"List","props":{"items":["a"],"children":[],"on":{}}}',
  ])("never repairs a line that can act: %s", (line) => {
    expect(parseReplyText(fence(ROOT, line)).valid).toBe(false);
  });
});

describe("diff", () => {
  it("compares before and after line by line", () => {
    expect(diffLines({ before: "a\nb\nc", after: "a\nB\nc" })).toEqual([
      { kind: "same", text: "a" },
      { kind: "remove", text: "b" },
      { kind: "add", text: "B" },
      { kind: "same", text: "c" },
    ]);
  });

  it("reads a unified patch, keeping dashes inside a hunk as removals", () => {
    expect(diffLines({ patch: "--- a\n+++ b\n@@ -1 +1 @@\n--- x\n+y" }).map((l) => l.kind)).toEqual([
      "meta",
      "meta",
      "meta",
      "remove",
      "add",
    ]);
  });
});

describe("plain text", () => {
  it.each(CARD_FIXTURES)("carries the content of $id", (fixture) => {
    const text = replyBlocksToText(parseReplyText(renderCardReply(fixture.spec)).blocks);
    expect(text.trim().length).toBeGreaterThan(0);
    expect(text).not.toContain("[object Object]");
    expect(text).not.toContain("undefined");
  });

  it("reads tables and charts as rows", () => {
    const text = (type: string, value: unknown) =>
      replyBlocksToText(parseReplyText(single(type, value)).blocks);
    expect(text("Table", { columns: ["A", "B"], rows: [["x", 1]] })).toBe("A | B\nx | 1");
    expect(
      text("Chart", { kind: "line", unit: "h", labels: ["Mon"], series: [{ name: "s", values: [2] }] }),
    ).toBe("Mon: 2 h");
  });
});
