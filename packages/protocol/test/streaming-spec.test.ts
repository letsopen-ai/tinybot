import { describe, expect, it } from "vitest";
import { extractStreamingSpec } from "../src/reply";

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
      text: `${LINE}\n${LINE}\n\n${LINE}\n`,
      done: true,
    });
  });

  it("reports an unclosed fence as not done and ignores other fences", () => {
    expect(extractStreamingSpec("```spec")).toBeNull();
    expect(extractStreamingSpec("```spec\n")).toEqual({ text: "", done: false });
    expect(extractStreamingSpec("```json\n{}\n```\n")).toBeNull();
    expect(extractStreamingSpec("````md\n```spec\n```\n````\n")).toBeNull();
  });
});
