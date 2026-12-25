import { describe, expect, it } from "vitest";
import {
  ARTIFACT_STREAM_NOTES,
  MAX_ARTIFACT_BYTES,
  MAX_REPLY_BLOCKS,
  extractStreamingSpec,
  parseReplyText,
  parseStreamingReply,
  replyBlocksToText,
  stripSpecFences,
} from "../src";

const fence = (info: string, body: string) => `\`\`\`${info}\n${body}\n\`\`\``;
const CARD = fence(
  "spec",
  '{"op":"add","path":"/root","value":"c"}\n{"op":"add","path":"/elements/c","value":{"type":"Card","props":{"title":"Hi"},"children":["t"]}}\n{"op":"add","path":"/elements/t","value":{"type":"Text","props":{"text":"Hello"}}}',
);

describe("artifact fences", () => {
  it("keeps prose, cards, pages and diagrams in order, with content outside the blocks", () => {
    const parsed = parseReplyText(
      `Before.\n${fence("artifact Tip calculator height=420", "<p>tip</p>")}\nMiddle.\n${CARD}\n${fence("mermaid", "%% title: The plan\nflowchart TD\n  A-->B")}\nAfter.`,
    );
    expect(parsed.valid).toBe(true);
    expect(parsed.fenceCount).toBe(3);
    expect(parsed.blocks).toMatchObject([
      { type: "text", markdown: "Before." },
      { type: "artifact", kind: "html", title: "Tip calculator", height: 420, artifactId: "artifact-1" },
      { type: "text", markdown: "Middle." },
      { type: "ui" },
      { type: "artifact", kind: "mermaid", title: "The plan", artifactId: "artifact-2" },
      { type: "text", markdown: "After." },
    ]);
    expect(JSON.stringify(parsed.blocks)).not.toContain("<p>tip</p>");
    expect(parsed.artifacts.map((artifact) => [artifact.id, artifact.kind])).toEqual([
      ["artifact-1", "html"],
      ["artifact-2", "mermaid"],
    ]);
    expect(parsed.artifacts[0]!.content).toBe("<p>tip</p>");
    expect(replyBlocksToText(parsed.blocks)).toContain("[Interactive: Tip calculator]");
    expect(replyBlocksToText(parsed.blocks)).toContain("[Diagram: The plan]");
  });

  it("leaves ordinary code examples as prose", () => {
    for (const reply of [
      fence("html", "<script>alert(1)</script>"),
      fence("artifacts", "<p>x</p>"),
      fence("js", "x"),
      `> ${fence("artifact", "<p>x</p>").replace(/\n/g, "\n> ")}`,
      `\`\`\`\`md\n${fence("artifact", "<p>x</p>")}\n\`\`\`\``,
      "Use ```artifact for that.",
      "~~~mermaid\nflowchart TD\n~~~",
    ]) {
      const parsed = parseReplyText(reply);
      expect(parsed.fenceCount, reply).toBe(0);
      expect(parsed.artifacts).toEqual([]);
      expect(stripSpecFences(reply, { holdPartialFence: true, artifactNotes: true })).toBe(reply);
    }
  });

  it("reads titles and heights, and cleans what it reads", () => {
    const title = (info: string, body = "<p>x</p>") => {
      const block = parseReplyText(fence(info, body)).blocks[0]!;
      return block.type === "artifact" ? [block.title, block.height] : [block.type];
    };
    expect(title("artifact")).toEqual(["Interactive page", undefined]);
    expect(title("mermaid", "flowchart TD")).toEqual(["Diagram", undefined]);
    expect(title('ARTIFACT title="My game" height=99999')).toEqual(["My game", 1200]);
    expect(title("artifact height=1 Tiny")).toEqual(["Tiny", 120]);
    expect(title("artifact", "<!-- title: From comment -->\n<p>x</p>")).toEqual(["From comment", undefined]);
    expect(title("artifact Safe\u202Etxt.exe")).toEqual(["Safe txt.exe", undefined]);
    expect((title(`artifact ${"x".repeat(500)}`)[0] as string).length).toBe(120);
  });

  it("rejects empty and oversized content without losing the rest", () => {
    const big = `Before.\n${fence("artifact Big", "é".repeat(MAX_ARTIFACT_BYTES / 2 + 1))}\nAfter.`;
    const parsed = parseReplyText(big);
    expect(parsed.valid).toBe(false);
    expect(parsed.artifacts).toEqual([]);
    expect(parsed.blocks).toMatchObject([
      { type: "text", markdown: "Before." },
      { type: "broken", source: "artifact", reason: "It is larger than 128 KB." },
      { type: "text", markdown: "After." },
    ]);
    expect(parseReplyText(fence("artifact", "a".repeat(MAX_ARTIFACT_BYTES))).valid).toBe(true);
    expect(parseReplyText(fence("mermaid", "")).blocks[0]).toMatchObject({ type: "broken", reason: "It was empty." });
  });

  it("keeps artifacts past the block cap as code, and stores only the shown ones", () => {
    const reply = Array.from({ length: 8 }, (_, index) =>
      fence(`artifact Page ${index + 1}`, `<p>${index + 1}</p><!-- \`\`\` -->`),
    ).join("\n");
    const parsed = parseReplyText(reply);
    expect(parsed.blocks).toHaveLength(MAX_REPLY_BLOCKS);
    expect(parsed.artifacts).toHaveLength(MAX_REPLY_BLOCKS - 1);
    const rest = parsed.blocks.at(-1)!;
    expect(rest.type === "text" && rest.markdown).toContain("Page 8:\n\n````html\n<p>8</p><!-- ``` -->\n````");
  });

  it("never streams artifact source, at any cut point", () => {
    const reply = `Before.\n\n${fence("artifact Game", "<p>SECRET</p>")}\n\nMiddle.\n\n${fence("mermaid", "flowchart SECRET")}\n\nAfter.`;
    let previous = "";
    for (let length = 1; length <= reply.length; length += 1) {
      const shown = stripSpecFences(reply.slice(0, length), { holdPartialFence: true, artifactNotes: true });
      expect(shown).not.toMatch(/SECRET|`|Game|flowchart/);
      expect(shown.startsWith(previous), `cut at ${length}`).toBe(true);
      previous = shown;
    }
    expect(previous).toBe(
      `Before.\n\n${ARTIFACT_STREAM_NOTES.html}\n\nMiddle.\n\n${ARTIFACT_STREAM_NOTES.mermaid}\n\nAfter.`,
    );
    expect(extractStreamingSpec(reply)).toBeNull();
  });

  it("places a live card after an artifact that is standing in as a note", () => {
    const reply = `Before.\n\n${fence("artifact Game", "<p>x</p>")}\n\nMiddle.\n\n${CARD}\n\nAfter.`;
    const prose = stripSpecFences(reply, { holdPartialFence: true, artifactNotes: true });
    expect(parseStreamingReply(prose, extractStreamingSpec(reply)!)).toMatchObject([
      { type: "text", markdown: `Before.\n\n${ARTIFACT_STREAM_NOTES.html}\n\nMiddle.` },
      { type: "ui" },
      { type: "text", markdown: "After." },
    ]);
  });
});
