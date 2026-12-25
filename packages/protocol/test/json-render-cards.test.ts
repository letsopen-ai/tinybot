import { describe, expect, it } from "vitest";
import {
  REPLY_COMPONENT_SCHEMAS,
  findSpecFences,
  parseReplyText,
  stripSpecFences,
  validateReplyPayload,
} from "../src/index";
import {
  CARD_FIXTURES,
  cardFixture,
  renderCardReply,
  specToPatchLines,
} from "./fixtures/cards";

const AGREED_TAG = "spec";

describe("supported card catalog", () => {
  it("has a golden fixture for every catalog component", () => {
    const catalog = Object.keys(REPLY_COMPONENT_SCHEMAS);
    const covered = new Set(CARD_FIXTURES.flatMap((fixture) => [...fixture.covers]));
    for (const component of catalog) {
      expect(covered.has(component), `missing fixture for ${component}`).toBe(true);
    }
  });

  it.each(CARD_FIXTURES)(
    "parses and validates the $id golden fixture (closed fence)",
    (fixture) => {
      const reply = renderCardReply(fixture.spec);
      const parsed = parseReplyText(reply);
      expect(parsed.valid).toBe(true);
      expect(parsed.fenceCount).toBe(1);
      expect(parsed.text).toBe("");
      expect(parsed.rawSpec).toBe(specToPatchLines(fixture.spec).join("\n"));
      expect(parsed.spec).toBeDefined();
      const validated = validateReplyPayload(parsed.spec);
      expect(validated.ok).toBe(true);
      if (validated.ok) {
        expect(validated.spec.root).toBe(fixture.spec.root);
        expect(Object.keys(validated.spec.elements).sort()).toEqual(
          Object.keys(fixture.spec.elements).sort(),
        );
      }
      for (const message of fixture.messages ?? []) {
        expect(parsed.allowedMessages?.has(message)).toBe(true);
      }
    },
  );

  it.each(CARD_FIXTURES)(
    "parses the $id golden fixture with prose before/after and blank lines",
    (fixture) => {
      const reply = renderCardReply(fixture.spec, {
        prose: "Here is the card you asked for:",
        after: "Tell me if you want anything changed.",
        spaced: true,
      });
      const parsed = parseReplyText(reply);
      expect(parsed.valid).toBe(true);
      expect(parsed.fenceCount).toBe(1);
      expect(parsed.text).toBe(
        "Here is the card you asked for:\n\nTell me if you want anything changed.",
      );
      expect(parsed.spec).toBeDefined();
      expect(validateReplyPayload(parsed.spec).ok).toBe(true);
    },
  );

  it("accepts an unclosed final fence when all patch lines are complete", () => {
    const fixture = cardFixture("actions_card");
    const parsed = parseReplyText(renderCardReply(fixture.spec, { unclosed: true }));
    expect(parsed.valid).toBe(true);
    expect(parsed.spec?.root).toBe("card");
    expect(parsed.allowedMessages?.has("Check me in")).toBe(true);
  });

  it("covers Chinese text and very long valid content end to end", () => {
    for (const id of ["chinese_report", "long_content"]) {
      const parsed = parseReplyText(renderCardReply(cardFixture(id).spec));
      expect(parsed.valid).toBe(true);
      expect(validateReplyPayload(parsed.spec).ok).toBe(true);
    }
  });
});

describe("spec fence detection", () => {
  it("ignores inline backticks, prose mentions and blockquote fences", () => {
    const reply = [
      "Use `backticks` and mention ```spec without a newline.",
      "I also sent a ``` code block in JSON Patch format earlier.",
      "The tag looks like ```spec but this line is prose.",
      "> ```spec",
      '> {"op":"add","path":"/root","value":"card"}',
      "> ```",
      "",
      "No real fence here.",
    ].join("\n");
    expect(findSpecFences(reply)).toEqual([]);
    const parsed = parseReplyText(reply);
    expect(parsed.valid).toBe(true);
    expect(parsed.fenceCount).toBe(0);
    expect(parsed.spec).toBeUndefined();
    expect(parsed.text).toBe(reply.trim());
  });

  it("ignores an inline code span that contains a full spec example", () => {
    const reply =
      "Example mention: ```` ```spec\n{\"op\":\"add\",\"path\":\"/root\",\"value\":\"card\"}\n``` ```` in prose.";
    const parsed = parseReplyText(reply);
    expect(parsed.valid).toBe(true);
    expect(parsed.fenceCount).toBe(0);
    expect(parsed.text).toBe(reply);
  });

  it("does not treat bare or json fences as spec fences", () => {
    for (const tag of ["", "json", "JSON", "specx"]) {
      const reply = renderCardReply(cardFixture("card_basic").spec, { tag });
      const parsed = parseReplyText(reply);
      expect(parsed.valid).toBe(true);
      expect(parsed.fenceCount).toBe(0);
      expect(parsed.spec).toBeUndefined();
      expect(parsed.text).toContain("```");
    }
  });

  it("ignores a ```spec line inside another fenced code block", () => {
    const reply = [
      "Here is what the old format looked like:",
      "````markdown",
      "```spec",
      '{"op":"add","path":"/root","value":"card"}',
      "```",
      "````",
      "Nothing to render.",
    ].join("\n");
    expect(findSpecFences(reply)).toEqual([]);
    const parsed = parseReplyText(reply);
    expect(parsed.valid).toBe(true);
    expect(parsed.fenceCount).toBe(0);
    expect(parsed.text).toContain("```spec");
  });

  it("finds a real spec fence with up to 3 leading spaces and longer closing fence", () => {
    const fixture = cardFixture("card_basic");
    const body = specToPatchLines(fixture.spec).join("\n");
    const reply = `   \`\`\`\`${AGREED_TAG}\n${body}\n\`\`\`\`\`\nAfter.`;
    const parsed = parseReplyText(reply);
    expect(parsed.valid).toBe(true);
    expect(parsed.fenceCount).toBe(1);
    expect(parsed.text).toBe("After.");
  });

  it("still renders one real card when surrounding prose mentions ```spec", () => {
    const fixture = cardFixture("card_basic");
    const reply = [
      "I used a ```spec block this time, not a bare ``` fence.",
      "",
      renderCardReply(fixture.spec),
      "",
      "The backtick examples in this sentence are prose: `foo` and ```spec.",
    ].join("\n");
    const parsed = parseReplyText(reply);
    expect(parsed.valid).toBe(true);
    expect(parsed.fenceCount).toBe(1);
    expect(parsed.text).toContain("I used a ```spec block this time");
    expect(parsed.text).toContain("The backtick examples");
    expect(parsed.spec?.root).toBe("card");
  });

  it("leaves a non-spec code block in prose next to a real card", () => {
    const fixture = cardFixture("list_card");
    const reply = [
      "Some shell context:",
      "```sh",
      "echo hello",
      "```",
      renderCardReply(fixture.spec),
    ].join("\n");
    const parsed = parseReplyText(reply);
    expect(parsed.valid).toBe(true);
    expect(parsed.fenceCount).toBe(1);
    expect(parsed.text).toContain("```sh\necho hello\n```");
    expect(parsed.spec?.root).toBe("card");
  });
});

describe("parser edge cases and fallback", () => {
  it("parses two real spec fences independently and keeps the prose", () => {
    const first = specToPatchLines(cardFixture("card_basic").spec).join("\n");
    const second = specToPatchLines(cardFixture("list_card").spec).join("\n");
    const reply = [
      "First card:",
      "```spec",
      first,
      "```",
      "Second card:",
      "```spec",
      second,
      "```",
      "Trailing prose with `inline` backticks.",
    ].join("\n");
    const parsed = parseReplyText(reply);
    expect(parsed.valid).toBe(true);
    expect(parsed.fenceCount).toBe(2);
    expect(parsed.blocks.map((block) => block.type)).toEqual(["text", "ui", "text", "ui", "text"]);
    expect(parsed.rawSpec).toBe(`${first}\n\n${second}`);
    expect(parsed.rawSpec).not.toContain("First card");
    expect(parsed.rawSpec).not.toContain("Trailing prose");
    expect(parsed.text).not.toContain("```spec");
    expect(parsed.text).toContain("Trailing prose with `inline` backticks.");
  });

  it("keeps the actual malformed spec text for the fallback, never the prose", () => {
    const reply = [
      "这里是一段与卡片无关的说明文字：",
      "",
      "```spec",
      '{"op":"add","path":"/root","value":"card"}',
      '{"op":"add","path":"/elements/card","value":{"type":"UnknownWidget","props":{},"children":[]}}',
      "```",
      "",
      "结尾：这是一张示例卡片。",
    ].join("\n");
    const parsed = parseReplyText(reply);
    expect(parsed.valid).toBe(false);
    expect(parsed.rawSpec).toBe(
      [
        '{"op":"add","path":"/root","value":"card"}',
        '{"op":"add","path":"/elements/card","value":{"type":"UnknownWidget","props":{},"children":[]}}',
      ].join("\n"),
    );
    expect(parsed.rawSpec).not.toContain("这里是一段与卡片无关的说明文字");
    expect(parsed.text).toContain("这里是一段与卡片无关的说明文字");
    expect(parsed.text).toContain("结尾：这是一张示例卡片。");
    expect(parsed.errors.join(" ")).toContain("unknown component type");
  });

  it("treats a bare JSONL line outside a spec fence as prose, not a card", () => {
    const reply = [
      "I wrote this example in a sentence:",
      '{"op":"add","path":"/root","value":"card"}',
      '{"op":"add","path":"/elements/card","value":{"type":"Card","props":{},"children":[]}}',
    ].join("\n");
    const parsed = parseReplyText(reply);
    expect(parsed.valid).toBe(true);
    expect(parsed.fenceCount).toBe(0);
    expect(parsed.spec).toBeUndefined();
    expect(parsed.text).toBe(reply);
  });

  it("reports invalid patch lines and partial JSON mid-stream", () => {
    const reply = [
      "Building the card:",
      "```spec",
      '{"op":"add","path":"/root","value":"card"}',
      '{"op":"add","path":"/elements/card","value":{"type":"Card"',
    ].join("\n");
    const parsed = parseReplyText(reply);
    expect(parsed.valid).toBe(false);
    expect(parsed.fenceCount).toBe(1);
    expect(parsed.errors.join(" ")).toContain("invalid spec patch lines");
    expect(parsed.rawSpec).toBe(
      '{"op":"add","path":"/root","value":"card"}\n{"op":"add","path":"/elements/card","value":{"type":"Card"',
    );
    expect(parsed.text).toBe("Building the card:");
  });

  it("reports an empty spec fence and rejects a JSON object instead of JSONL patches", () => {
    const empty = parseReplyText("Before.\n```spec\n\n```\nAfter.");
    expect(empty.valid).toBe(false);
    expect(empty.errors).toContain("no JSON Patch lines inside the spec fence");

    const fixture = cardFixture("card_basic");
    const wholeJson = renderCardReply(fixture.spec).replace(
      specToPatchLines(fixture.spec).join("\n"),
      JSON.stringify(fixture.spec, null, 2),
    );
    const parsed = parseReplyText(wholeJson);
    expect(parsed.valid).toBe(false);
    expect(parsed.rawSpec).toContain('"elements"');
    expect(parsed.errors.join(" ")).toContain("invalid spec patch lines");
  });

  it("rejects an unclosed partial card and preserves partial raw spec", () => {
    const full = specToPatchLines(cardFixture("plan_report").spec);
    const truncated = `${full[0]}\n${full[1]}\n${full[2]!.slice(0, 40)}`;
    const reply = ["Streaming:", "```spec", truncated].join("\n");
    const parsed = parseReplyText(reply);
    expect(parsed.valid).toBe(false);
    expect(parsed.fenceCount).toBe(1);
    expect(parsed.rawSpec).toBe(truncated);
    expect(parsed.text).toBe("Streaming:");
  });

  it("shows fallback for disallowed actions, invalid props, and leaf-root orphans", () => {
    const cases = [
      [
        "disallowed action",
        '{"op":"add","path":"/root","value":"root"}\n{"op":"add","path":"/elements/root","value":{"type":"Card","props":{},"children":["bad"]}}\n{"op":"add","path":"/elements/bad","value":{"type":"ActionButton","props":{"label":"Go"},"children":[],"on":{"press":{"action":"APPROVE"}}}}',
      ],
      [
        "invalid props",
        '{"op":"add","path":"/root","value":"root"}\n{"op":"add","path":"/elements/root","value":{"type":"Text","props":{"text":1},"children":[]}}',
      ],
      [
        "orphan under leaf root",
        '{"op":"add","path":"/root","value":"root"}\n{"op":"add","path":"/elements/root","value":{"type":"Text","props":{"text":"Root"},"children":[]}}\n{"op":"add","path":"/elements/orphan","value":{"type":"Text","props":{"text":"Orphan"},"children":[]}}',
      ],
    ] as const;
    for (const [label, body] of cases) {
      const parsed = parseReplyText(`检查：\n\`\`\`spec\n${body}\n\`\`\`\n结束`);
      expect(parsed.valid, label).toBe(false);
      expect(parsed.rawSpec, label).toBe(body);
      expect(parsed.text, label).toContain("检查：");
      expect(parsed.text, label).toContain("结束");
    }
  });

  it("repairs common small model mistakes before rendering", () => {
    const payload = {
      op: "add",
      path: "/elements/card",
      value: {
        type: "Card",
        props: { title: "Repair me" },
        children: ["first", "missing", "first"],
      },
    };
    const reply = [
      "Here is the repaired card:",
      "```spec",
      '{"op":"add","path":"/root","value":"card"}',
      JSON.stringify(payload),
      '{"op":"add","path":"/elements/first","value":{"type":"Text","props":{"text":"First"},"children":[]}}',
      '{"op":"add","path":"/elements/orphan","value":{"type":"Text","props":{"text":"Orphan"},"children":[]}}',
      "```",
    ].join("\n");
    const parsed = parseReplyText(reply);
    expect(parsed.valid).toBe(true);
    expect(parsed.repaired).toBe(true);
    expect(parsed.spec?.elements.card?.children).toEqual(["first", "orphan"]);
    expect(parsed.repairNotes).toEqual(
      expect.arrayContaining([
        'removed missing child "missing" from "card"',
        'removed duplicate child "first" from "card"',
        'attached unreachable element "orphan" to root "card"',
      ]),
    );
  });

  it("repairs misplaced children and one extra closing brace in element patch lines", () => {
    const reply = [
      "Here is the card:",
      "```spec",
      '{"op":"add","path":"/root","value":"card"}',
      '{"op":"add","path":"/elements/card","value":{"type":"Card","props":{"title":"Repaired line"},"children":["text","div"]}}',
      '{"op":"add","path":"/elements/text","value":{"type":"Text","props":{"text":"Hello"},"children":[]}}',
      '{"op":"add","path":"/elements/div","value":{"type":"Divider","props":{}},"children":[]}}',
      "```",
    ].join("\n");
    const parsed = parseReplyText(reply);
    expect(parsed.valid).toBe(true);
    expect(parsed.repaired).toBe(true);
    expect(parsed.repairNotes?.some((note) => note.includes("repaired malformed JSON Patch line"))).toBe(true);
    expect(parsed.spec?.elements.div).toEqual({
      type: "Divider",
      props: {},
      children: [],
    });
  });

  it("repairs the real reply with omitted children from a JSONL fence", () => {
    const fixture = cardFixture("plan_report");
    const lines = specToPatchLines(fixture.spec);
    const cardLineIndex = lines.findIndex((line) => line.includes('"/elements/card"'));
    const cardLine = JSON.parse(lines[cardLineIndex]!) as {
      op: string;
      path: string;
      value: { children: string[] };
    };
    cardLine.value.children = cardLine.value.children.slice(0, 4);
    lines[cardLineIndex] = JSON.stringify(cardLine);
    const reply = renderCardReply(fixture.spec).replace(
      specToPatchLines(fixture.spec).join("\n"),
      lines.join("\n"),
    );
    const parsed = parseReplyText(reply);
    expect(parsed.valid).toBe(true);
    expect(parsed.repaired).toBe(true);
    expect(parsed.spec?.elements.card?.children).toEqual(fixture.spec.elements.card!.children);
  });

  it("keeps fallback for oversized props/content", () => {
    const spec = cardFixture("card_basic").spec;
    const withOverflow = {
      ...spec,
      elements: {
        ...spec.elements,
        summary: {
          type: "Text",
          props: { text: "x".repeat(2001) },
          children: [],
        },
      },
    };
    const parsed = parseReplyText(renderCardReply(withOverflow));
    expect(parsed.valid).toBe(false);
    expect(parsed.errors.join(" ")).toContain("invalid props for Text");
    expect(parsed.rawSpec).toContain('"text":"' + "x".repeat(50));
  });
});

describe("streaming prose stripping", () => {
  it("hides complete and unclosed spec fences but keeps surrounding prose", () => {
    const fixture = cardFixture("card_basic");
    const closed = renderCardReply(fixture.spec, {
      prose: "Before.",
      after: "After.",
    });
    expect(stripSpecFences(closed, { holdPartialFence: true })).toBe("Before.\n\nAfter.");

    const unclosed = renderCardReply(fixture.spec, { prose: "Before.", unclosed: true });
    expect(stripSpecFences(unclosed, { holdPartialFence: true })).toBe("Before.");
  });

  it("holds a partial opening fence at the end of a line", () => {
    for (const partial of ["`", "``", "```", "```s", "```sp", "```spe", "```spec"]) {
      expect(stripSpecFences(`Before.\n${partial}`, { holdPartialFence: true })).toBe(
        "Before.",
      );
    }
  });

  it("does not hide prose mentions, inline backticks, or non-spec fences", () => {
    const texts = [
      "Before.\nI sent a ``` code block in prose.\nAfter.",
      "Before.\nUse `inline` backticks.\nAfter.",
      "Before.\n```json\n{\"a\":1}\n```\nAfter.",
    ];
    for (const text of texts) {
      expect(stripSpecFences(text, { holdPartialFence: true })).toBe(text);
    }
  });
});

describe("list-indented, blockquoted and CRLF fences", () => {
  it("parses a valid spec fence indented inside a list item", () => {
    const fixture = cardFixture("list_card");
    const lines = specToPatchLines(fixture.spec);
    const reply = [
      "- Here is the card:",
      "",
      "  ```spec",
      ...lines.map((line) => `  ${line}`),
      "  ```",
      "- Done.",
    ].join("\n");
    const parsed = parseReplyText(reply);
    expect(parsed.valid).toBe(true);
    expect(parsed.fenceCount).toBe(1);
    expect(parsed.spec?.elements.items?.type).toBe("List");
    expect(parsed.text).toContain("- Here is the card:");
    expect(parsed.text).toContain("- Done.");
  });

  it("parses a list-indented fence with 4 spaces after a numbered item", () => {
    const fixture = cardFixture("card_basic");
    const lines = specToPatchLines(fixture.spec);
    const reply = [
      "1. Card:",
      "",
      "    ```spec",
      ...lines.map((line) => `    ${line}`),
      "    ```",
      "After the list.",
    ].join("\n");
    const parsed = parseReplyText(reply);
    expect(parsed.valid).toBe(true);
    expect(parsed.spec?.root).toBe("card");
    expect(parsed.text).toContain("1. Card:");
    expect(parsed.text).toContain("After the list.");
  });

  it("accepts a 4-space-indented closing fence and still parses cleanly", () => {
    const fixture = cardFixture("card_basic");
    const lines = specToPatchLines(fixture.spec);
    const reply = [
      "Before.",
      "```spec",
      ...lines,
      "    ```",
      "After.",
    ].join("\n");
    const parsed = parseReplyText(reply);
    expect(parsed.valid).toBe(true);
    expect(parsed.spec?.root).toBe("card");
    expect(parsed.rawSpec).toBe(lines.join("\n"));
    expect(parsed.text).toBe("Before.\n\nAfter.");
  });

  it("never recognises a spec fence inside a blockquote", () => {
    const fixture = cardFixture("metrics_rows");
    const lines = specToPatchLines(fixture.spec);
    const reply = [
      "> Here is the card:",
      ">",
      "> ```spec",
      ...lines.map((line) => `> ${line}`),
      "> ```",
      "Outside.",
    ].join("\n");
    expect(findSpecFences(reply)).toEqual([]);
    const parsed = parseReplyText(reply);
    expect(parsed.valid).toBe(true);
    expect(parsed.fenceCount).toBe(0);
    expect(parsed.spec).toBeUndefined();
    expect(parsed.text).toBe(reply);
  });

  it("accepts any whitespace indentation for opening and closing spec fences", () => {
    const fixture = cardFixture("card_basic");
    const lines = specToPatchLines(fixture.spec);
    for (const prefix of ["    ", "\t", "        "]) {
      const reply = [
        "Example card:",
        `${prefix}\`\`\`spec`,
        ...lines.map((line) => `${prefix}${line}`),
        `${prefix}\`\`\``,
      ].join("\n");
      const parsed = parseReplyText(reply);
      expect(parsed.valid, JSON.stringify(prefix)).toBe(true);
      expect(parsed.rawSpec, JSON.stringify(prefix)).toBe(lines.join("\n"));
      expect(parsed.spec?.root, JSON.stringify(prefix)).toBe("card");
    }
  });

  it("does not close a top-level spec fence on a quoted fence line inside its body", () => {
    const fixture = cardFixture("card_basic");
    const lines = specToPatchLines(fixture.spec);
    const reply = [
      "Before.",
      "```spec",
      ...lines,
      "> ```",
      "Still inside the body.",
      "```",
      "After.",
    ].join("\n");
    const parsed = parseReplyText(reply);
    expect(parsed.valid).toBe(false);
    expect(parsed.fenceCount).toBe(1);
    expect(parsed.rawSpec).toContain("> ```");
    expect(parsed.rawSpec).toContain("Still inside the body.");
    expect(parsed.errors.join(" ")).toContain("invalid spec patch lines");
    expect(parsed.text).toBe("Before.\n\nAfter.");
  });

  it("reports two real spec blocks in the same list independently", () => {
    const first = cardFixture("card_basic");
    const second = cardFixture("list_card");
    const reply = [
      "- First card:",
      "",
      "  ```spec",
      ...specToPatchLines(first.spec).map((line) => `  ${line}`),
      "  ```",
      "",
      "- Second card:",
      "",
      "  ```spec",
      ...specToPatchLines(second.spec).map((line) => `  ${line}`),
      "  ```",
    ].join("\n");
    expect(findSpecFences(reply)).toHaveLength(2);
    const parsed = parseReplyText(reply);
    expect(parsed.valid).toBe(true);
    expect(parsed.fenceCount).toBe(2);
    expect(parsed.blocks.filter((block) => block.type === "ui")).toHaveLength(2);
    expect(parsed.rawSpec).toContain('"title":"Trip overview"');
    expect(parsed.rawSpec).toContain('"title":"Groceries"');
  });

  it("parses valid cards and fallback specs with CRLF line endings", () => {
    const fixture = cardFixture("plan_report");
    const crlfReply = renderCardReply(fixture.spec, {
      prose: "Before.",
      after: "After.",
    }).replace(/\n/g, "\r\n");
    const parsed = parseReplyText(crlfReply);
    expect(parsed.valid).toBe(true);
    expect(parsed.fenceCount).toBe(1);
    expect(parsed.rawSpec).toBe(specToPatchLines(fixture.spec).join("\n"));
    expect(parsed.text).toBe("Before.\n\nAfter.");

    const bad = [
      "Before.",
      "```spec",
      '{"op":"add","path":"/root","value":"card"}',
      '{"op":"add","path":"/elements/card","value":{"type":"MissingWidget","props":{},"children":[]}}',
      "```",
      "After.",
    ]
      .join("\r\n");
    const badParsed = parseReplyText(bad);
    expect(badParsed.valid).toBe(false);
    expect(badParsed.rawSpec).not.toContain("\r");
    expect(badParsed.rawSpec).toContain('"path":"/elements/card"');
    expect(badParsed.text).toBe("Before.\n\nAfter.");
  });
});

describe("strict patch format, limits, roots and leaves", () => {
  it("rejects replace, remove, move, copy, test and unknown JSON Patch ops explicitly", () => {
    for (const op of ["replace", "remove", "move", "copy", "test", "merge", "bogus"]) {
      const line =
        op === "remove"
          ? JSON.stringify({ op, path: "/elements/card" })
          : JSON.stringify({
              op,
              path: "/elements/card",
              value: { type: "Text", props: { text: "Hi" }, children: [] },
            });
      const reply = [
        "Before.",
        "```spec",
        '{"op":"add","path":"/root","value":"card"}',
        line,
        "```",
      ].join("\n");
      const parsed = parseReplyText(reply);
      expect(parsed.valid, op).toBe(false);
      expect(parsed.errors.join(" "), op).toContain(`unsupported spec patch op: ${op}`);
      expect(parsed.rawSpec, op).toContain(`"op":"${op}"`);
      expect(parsed.text, op).toBe("Before.");
    }
  });

  it("rejects unsupported patch paths, __proto__ and constructor keys before applying", () => {
    const cases = [
      ['{"op":"add","path":"/elements/__proto__","value":{"type":"Text","props":{"text":"x"},"children":[]}}', "disallowed element key"],
      ['{"op":"add","path":"/elements/constructor","value":{"type":"Text","props":{"text":"x"},"children":[]}}', "disallowed element key"],
      ['{"op":"add","path":"/prototype","value":{}}', "unsupported spec patch path"],
      ['{"op":"add","path":"/elements/card/children/0","value":{"type":"Text","props":{"text":"x"},"children":[]}}', "unsupported spec patch path"],
      ['{"op":"add","path":"/elements/card","value":{"type":"Text","props":{"text":"x"},"children":[],"__proto__":{"polluted":true}}}', "control-plane keys"],
      [`{"op":"add","path":"/elements/${"a".repeat(300)}","value":{"type":"Text","props":{"text":"x"},"children":[]}}`, "spec patch path too long"],
      ['{"op":"add","path":"/elements/card/children/0/children/1","value":{}}', "unsupported spec patch path"],
    ] as const;
    for (const [line, expected] of cases) {
      const parsed = parseReplyText(`Before.\n\`\`\`spec\n${line}\n\`\`\`\nAfter.`);
      expect(parsed.valid, expected).toBe(false);
      expect(parsed.errors.join(" "), expected).toContain(expected);
      expect(({} as Record<string, unknown>).polluted, expected).toBeUndefined();
      expect(parsed.text, expected).toBe("Before.\n\nAfter.");
    }
  });

  it("enforces patch line count, line size and total patch text limits before applying", () => {
    const tooMany = Array.from({ length: 161 }, (_, index) =>
      JSON.stringify({ op: "add", path: `/elements/e${index}`, value: { type: "Text", props: { text: "x" }, children: [] } }),
    ).join("\n");
    const many = parseReplyText(`Before.\n\`\`\`spec\n${tooMany}\n\`\`\`\nAfter.`);
    expect(many.valid).toBe(false);
    expect(many.errors.join(" ")).toContain("too many spec patch lines");

    const tooManyElements = Array.from({ length: 81 }, (_, index) =>
      JSON.stringify({
        op: "add",
        path: `/elements/e${index}`,
        value: { type: "Text", props: { text: "x" }, children: [] },
      }),
    ).join("\n");
    const manyElements = parseReplyText(
      `Before.\n\`\`\`spec\n${tooManyElements}\n\`\`\`\nAfter.`,
    );
    expect(manyElements.valid).toBe(false);
    expect(manyElements.errors.join(" ")).toContain("too many element patches");

    const longLine = JSON.stringify({
      op: "add",
      path: "/elements/card",
      value: { type: "Card", props: { title: "x".repeat(40_000) }, children: [] },
    });
    const long = parseReplyText(`Before.\n\`\`\`spec\n${longLine}\n\`\`\`\nAfter.`);
    expect(long.valid).toBe(false);
    expect(long.errors.join(" ")).toContain("spec patch line too long");

    const hugeText = "x".repeat(160 * 32_770 + 1);
    const huge = parseReplyText(`Before.\n\`\`\`spec\n${hugeText}\n\`\`\`\nAfter.`);
    expect(huge.valid).toBe(false);
    expect(huge.errors.join(" ")).toContain("spec patch text too large");
  });

  it("allows only Card or Stack as root and rejects leaf children with fallback", () => {
    const rootCases = [
      ['{"op":"add","path":"/root","value":"text"}', '{"op":"add","path":"/elements/text","value":{"type":"Text","props":{"text":"Root"},"children":[]}}'],
      ['{"op":"add","path":"/root","value":"badge"}', '{"op":"add","path":"/elements/badge","value":{"type":"Badge","props":{"label":"Root"},"children":[]}}'],
      ['{"op":"add","path":"/root","value":"div"}', '{"op":"add","path":"/elements/div","value":{"type":"Divider","props":{},"children":[]}}'],
    ] as const;
    for (const [rootLine, elementLine] of rootCases) {
      const parsed = parseReplyText(`Before.\n\`\`\`spec\n${rootLine}\n${elementLine}\n\`\`\`\nAfter.`);
      expect(parsed.valid).toBe(false);
      expect(parsed.errors.join(" ")).toContain("root must be a Card or Stack");
    }
    const leafChild = [
      '{"op":"add","path":"/root","value":"card"}',
      '{"op":"add","path":"/elements/card","value":{"type":"Card","props":{},"children":["text"]}}',
      '{"op":"add","path":"/elements/text","value":{"type":"Text","props":{"text":"Parent"},"children":["badge"]}}',
      '{"op":"add","path":"/elements/badge","value":{"type":"Badge","props":{"label":"Ignored child"},"children":[]}}',
    ].join("\n");
    const parsed = parseReplyText(`Before.\n\`\`\`spec\n${leafChild}\n\`\`\`\nAfter.`);
    expect(parsed.valid).toBe(false);
    expect(parsed.errors.join(" ")).toContain("leaf component");
    expect(parsed.rawSpec).toContain('"children":["badge"]');
  });

  it("repairs forgotten orphans into their intended nested Stack, but not ambiguous or removed orphans", () => {
    const nested = [
      "Here is the card:",
      "```spec",
      '{"op":"add","path":"/root","value":"card"}',
      '{"op":"add","path":"/elements/card","value":{"type":"Card","props":{},"children":["stack"]}}',
      '{"op":"add","path":"/elements/stack","value":{"type":"Stack","props":{"gap":"sm"},"children":["first"]}}',
      '{"op":"add","path":"/elements/first","value":{"type":"Text","props":{"text":"First"},"children":[]}}',
      '{"op":"add","path":"/elements/orphan","value":{"type":"Text","props":{"text":"Forgotten in stack"},"children":[]}}',
      "```",
    ].join("\n");
    const nestedParsed = parseReplyText(nested);
    expect(nestedParsed.valid).toBe(true);
    expect(nestedParsed.spec?.elements.stack?.children).toEqual(["first", "orphan"]);
    expect(nestedParsed.repairNotes).toEqual(
      expect.arrayContaining(['attached unreachable element "orphan" to container "stack"']),
    );

    const beforeFirstChild = [
      '{"op":"add","path":"/root","value":"card"}',
      '{"op":"add","path":"/elements/card","value":{"type":"Card","props":{},"children":["stack"]}}',
      '{"op":"add","path":"/elements/stack","value":{"type":"Stack","props":{},"children":["inside"]}}',
      '{"op":"add","path":"/elements/orphan","value":{"type":"Text","props":{"text":"Before first child"},"children":[]}}',
      '{"op":"add","path":"/elements/inside","value":{"type":"Text","props":{"text":"Inside"},"children":[]}}',
    ].join("\n");
    const beforeFirstParsed = parseReplyText(
      `Before.\n\`\`\`spec\n${beforeFirstChild}\n\`\`\`\nAfter.`,
    );
    expect(beforeFirstParsed.valid).toBe(true);
    expect(beforeFirstParsed.spec?.elements.stack?.children).toEqual(["orphan", "inside"]);

    const emptyStack = [
      '{"op":"add","path":"/root","value":"card"}',
      '{"op":"add","path":"/elements/card","value":{"type":"Card","props":{},"children":["stack"]}}',
      '{"op":"add","path":"/elements/stack","value":{"type":"Stack","props":{},"children":[]}}',
      '{"op":"add","path":"/elements/orphan","value":{"type":"Text","props":{"text":"Could be root or stack"},"children":[]}}',
    ].join("\n");
    const emptyStackParsed = parseReplyText(
      `Before.\n\`\`\`spec\n${emptyStack}\n\`\`\`\nAfter.`,
    );
    expect(emptyStackParsed.valid).toBe(false);
    expect(emptyStackParsed.errors.join(" ")).toContain("not reachable");

    const emptyStackWithSibling = [
      '{"op":"add","path":"/root","value":"card"}',
      '{"op":"add","path":"/elements/card","value":{"type":"Card","props":{},"children":["stack","sibling"]}}',
      '{"op":"add","path":"/elements/stack","value":{"type":"Stack","props":{},"children":[]}}',
      '{"op":"add","path":"/elements/orphan","value":{"type":"Text","props":{"text":"Could be stack child or root sibling"},"children":[]}}',
      '{"op":"add","path":"/elements/sibling","value":{"type":"Text","props":{"text":"Sibling"},"children":[]}}',
    ].join("\n");
    const emptySiblingParsed = parseReplyText(
      `Before.\n\`\`\`spec\n${emptyStackWithSibling}\n\`\`\`\nAfter.`,
    );
    expect(emptySiblingParsed.valid).toBe(false);
    expect(emptySiblingParsed.errors.join(" ")).toContain("not reachable");
    expect(emptySiblingParsed.spec).toBeUndefined();

    const ambiguous = [
      '{"op":"add","path":"/root","value":"card"}',
      '{"op":"add","path":"/elements/card","value":{"type":"Card","props":{},"children":["stack","rootSibling"]}}',
      '{"op":"add","path":"/elements/stack","value":{"type":"Stack","props":{},"children":["inside"]}}',
      '{"op":"add","path":"/elements/inside","value":{"type":"Text","props":{"text":"Inside"},"children":[]}}',
      '{"op":"add","path":"/elements/orphan","value":{"type":"Text","props":{"text":"Ambiguous"},"children":[]}}',
      '{"op":"add","path":"/elements/rootSibling","value":{"type":"Text","props":{"text":"Root sibling"},"children":[]}}',
    ].join("\n");
    const ambiguousParsed = parseReplyText(`Before.\n\`\`\`spec\n${ambiguous}\n\`\`\`\nAfter.`);
    expect(ambiguousParsed.valid).toBe(false);
    expect(ambiguousParsed.errors.join(" ")).toContain("not reachable");

    const removed = [
      '{"op":"add","path":"/root","value":"card"}',
      '{"op":"add","path":"/elements/card","value":{"type":"Card","props":{},"children":["keep","removed"]}}',
      '{"op":"add","path":"/elements/keep","value":{"type":"Text","props":{"text":"Keep"},"children":[]}}',
      '{"op":"add","path":"/elements/removed","value":{"type":"Text","props":{"text":"Removed on purpose"},"children":[]}}',
      '{"op":"add","path":"/elements/card","value":{"type":"Card","props":{},"children":["keep"]}}',
    ].join("\n");
    const removedParsed = parseReplyText(`Before.\n\`\`\`spec\n${removed}\n\`\`\`\nAfter.`);
    expect(removedParsed.valid).toBe(false);
    expect(removedParsed.errors.join(" ")).toContain("not reachable");
    expect(removedParsed.spec).toBeUndefined();
    expect(removedParsed.rawSpec).toContain('"text":"Removed on purpose"');
  });
});

describe("streaming partial fence edge cases", () => {
  it("holds partial fences that are terminated by a newline too", () => {
    for (const partial of ["```", "```s", "```sp", "```spe", "```spec"]) {
      const text = `Before.\n${partial}\n`;
      expect(stripSpecFences(text, { holdPartialFence: true })).toBe("Before.");
    }
  });

  it("holds indented partial fences but never a blockquote fence", () => {
    expect(stripSpecFences("Before.\n    ```sp\n", { holdPartialFence: true })).toBe(
      "Before.",
    );
    expect(stripSpecFences("Before.\n> ```sp\n", { holdPartialFence: true })).toBe(
      "Before.\n> ```sp",
    );
  });

  it("never hides the closing fence of an ordinary code block", () => {
    for (const suffix of ["```", "```\n"]) {
      const text = `Before.\n\`\`\`json\n{"a":1}\n${suffix}`;
      expect(stripSpecFences(text, { holdPartialFence: true })).toBe(text.trim());
    }
    // The same line after a completed code block is a new possible spec opening.
    expect(
      stripSpecFences("Before.\n```json\n{}\n```\n```\n", { holdPartialFence: true }),
    ).toBe("Before.\n```json\n{}\n```");
  });
});


describe("re-review regressions", () => {
  it("rejects dangerous top-level patch keys before normalizing", () => {
    for (const key of ["__proto__", "constructor", "prototype"]) {
      const line = `{"op":"add","path":"/elements/card","value":{"type":"Card","props":{},"children":[]},"children":[],"${key}":{"polluted":true}}`;
      const parsed = parseReplyText(`Before.\n\`\`\`spec\n${line}\n\`\`\`\nAfter.`);
      expect(parsed.valid, key).toBe(false);
      expect(parsed.errors.join(" "), key).toContain(`disallowed spec patch field: ${key}`);
      expect(parsed.repaired, key).toBeUndefined();
      expect(({} as Record<string, unknown>).polluted, key).toBeUndefined();
    }
  });

  it("shares the reserved authority label list with the prompt", () => {
    for (const label of ["approval", "watch", "approve", "deny", "stop"]) {
      const lines = [
        '{"op":"add","path":"/root","value":"card"}',
        '{"op":"add","path":"/elements/card","value":{"type":"Card","props":{},"children":["action"]}}',
        JSON.stringify({
          op: "add",
          path: "/elements/action",
          value: {
            type: "ActionButton",
            props: { label },
            children: [],
            on: {
              press: { action: "REPLY_ACTION", params: { message: "Go" } },
            },
          },
        }),
      ].join("\n");
      const parsed = parseReplyText(`\`\`\`spec\n${lines}\n\`\`\``);
      expect(parsed.valid, label).toBe(false);
      expect(parsed.errors.join(" "), label).toContain("reserved authority label");
    }
  });

  it("counts blank lines towards the patch line limit", () => {
    const lines = [
      '{"op":"add","path":"/root","value":"card"}',
      ...Array.from({ length: 159 }, () => ""),
      '{"op":"add","path":"/elements/card","value":{"type":"Card","props":{},"children":[]}}',
    ].join("\n");
    const parsed = parseReplyText(`\`\`\`spec\n${lines}\n\`\`\``);
    expect(parsed.valid).toBe(false);
    expect(parsed.errors.join(" ")).toContain("too many spec patch lines");
  });

  it("checks total reply size before scanning and rejects huge non-fence replies too", () => {
    const hugeProse = "x".repeat(160 * 32_770 + 100);
    const parsed = parseReplyText(hugeProse);
    expect(parsed.valid).toBe(false);
    expect(parsed.fenceCount).toBe(0);
    expect(parsed.errors.join(" ")).toContain("spec patch text too large");
    expect(parsed.text.length).toBeLessThan(100_000);
  });

  it("streams every golden fixture split at every character without leaking spec", () => {
    for (const fixture of CARD_FIXTURES) {
      const reply = renderCardReply(fixture.spec, {
        prose: "Before the card.",
        after: "After the card.",
      });
      const whole = parseReplyText(reply);
      expect(whole.valid, fixture.id).toBe(true);
      expect(whole.text, fixture.id).toBe("Before the card.\n\nAfter the card.");
      const patchLines = specToPatchLines(fixture.spec);
      for (let length = 0; length <= reply.length; length += 1) {
        const streamed = stripSpecFences(reply.slice(0, length), {
          holdPartialFence: true,
        });
        expect(whole.text.startsWith(streamed), `${fixture.id}@${length}: ${JSON.stringify(streamed)}`).toBe(true);
        expect(streamed, `${fixture.id}@${length} leaked op`).not.toContain('{"op":"add"');
        expect(streamed, `${fixture.id}@${length} leaked path`).not.toContain('"path":"/');
        for (const line of patchLines) {
          expect(streamed.includes(line), `${fixture.id}@${length} leaked patch line`).toBe(false);
        }
      }
      expect(
        stripSpecFences(reply, { holdPartialFence: true }),
        `${fixture.id} final stream`,
      ).toBe(whole.text);
    }
  });
});
