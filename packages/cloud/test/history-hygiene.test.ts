import { describe, expect, it } from "vitest";
import type { Message } from "@earendil-works/pi-ai";
import {
  CONCISE_RESULT_MAX_BYTES,
  FULL_RESULT_MAX_BYTES,
  capArtifactText,
  formatToolTextResult,
} from "../src/bot/tool-results";
import {
  MAX_ARTIFACT_READ_BYTES,
  RunArtifactCache,
  sliceArtifactBytes,
} from "../src/bot/artifacts";
import {
  DEFAULT_HISTORY_HYGIENE_OPTIONS,
  clearOldToolResults,
  estimateHistoryTokens,
  renderImagesForRequest,
} from "../src/bot/history";

function bytes(text: string): number {
  return new TextEncoder().encode(text).length;
}

function toolResult(
  index: number,
  text: string,
  options: { isError?: boolean; artifactId?: string } = {},
): Extract<Message, { role: "toolResult" }> {
  return {
    role: "toolResult",
    toolCallId: `call_${index}`,
    toolName: `tool_${index}`,
    content: [
      {
        type: "text",
        text: options.artifactId ? `${text} artifact ${options.artifactId}` : text,
      },
    ],
    isError: options.isError ?? false,
    timestamp: index,
  };
}

function userMessage(text: string, index = 0): Message {
  return { role: "user", content: text, timestamp: index };
}

function assistantMessage(text: string, index = 0): Message {
  return {
    role: "assistant",
    content: [{ type: "text", text }],
    api: "openai-completions",
    provider: "test",
    model: "test",
    usage: {
      input: 0,
      output: 0,
      cacheRead: 0,
      cacheWrite: 0,
      totalTokens: 0,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
    },
    stopReason: "stop",
    timestamp: index,
  };
}

describe("concise tool results and artifacts", () => {
  it("leaves short results unchanged and registers no artifact", () => {
    let registered: string | null = null;
    const text = "Short clean output.";
    const formatted = formatToolTextResult(text, {
      registerArtifact: (capped) => {
        registered = capped;
        return "art_should_not_happen";
      },
    });
    expect(formatted).toBe(text);
    expect(registered).toBeNull();
  });

  it("bounds default results to 8 KiB with a head+tail marker and artifact pointer", () => {
    const head = "HEAD_MARKER_";
    const tail = "_TAIL_MARKER";
    const middle = "M".repeat(20_000);
    const raw = `${head}${middle}${tail}`;
    const artifacts: string[] = [];
    const formatted = formatToolTextResult(raw, {
      registerArtifact: (capped) => {
        artifacts.push(capped);
        return "art_test_0001";
      },
    });
    expect(artifacts).toHaveLength(1);
    expect(artifacts[0]).toBe(raw);
    expect(bytes(formatted)).toBeLessThanOrEqual(CONCISE_RESULT_MAX_BYTES);
    expect(formatted).toContain("[Output truncated.]");
    expect(formatted).toContain("artifact_read");
    expect(formatted).toContain("art_test_0001");
    expect(formatted).toContain(head);
    expect(formatted).toContain(tail);
    expect(formatted).toMatch(/bytes omitted/i);
  });

  it("caps the preserved artifact at 64 KiB and keeps both ends", () => {
    const raw = `START_${"a".repeat(70_000)}_END`;
    const artifacts: string[] = [];
    const formatted = formatToolTextResult(raw, {
      registerArtifact: (capped) => {
        artifacts.push(capped);
        return "art_capped";
      },
    });
    expect(bytes(artifacts[0]!)).toBeLessThanOrEqual(FULL_RESULT_MAX_BYTES);
    expect(artifacts[0]).toContain("START_");
    expect(artifacts[0]).toContain("_END");
    expect(bytes(formatted)).toBeLessThanOrEqual(CONCISE_RESULT_MAX_BYTES);
    expect(formatted).toContain("64 KiB cap");
    expect(formatted).toContain("art_capped");
  });

  it("handles multibyte text without splitting UTF-8 code points", () => {
    const raw = `开始${"中文数据".repeat(3000)}结束`;
    const artifacts: string[] = [];
    const formatted = formatToolTextResult(raw, {
      registerArtifact: (capped) => {
        artifacts.push(capped);
        return "art_utf8";
      },
    });
    expect(bytes(formatted)).toBeLessThanOrEqual(CONCISE_RESULT_MAX_BYTES);
    expect(formatted).toContain("开始");
    expect(formatted).toContain("结束");
    // Decoding round-trip must be valid UTF-8 (no replacement chunks).
    expect(formatted).not.toContain("\uFFFD");
  });

  it("slices artifacts by byte offset and limit with a bounded next offset", () => {
    const text = `αβγ${"x".repeat(100)}ω`;
    const first = sliceArtifactBytes(text, 0, 20);
    expect(first.totalBytes).toBe(bytes(text));
    expect(first.start).toBe(0);
    expect(first.end).toBeLessThanOrEqual(20);
    expect(first.nextOffset).toBe(first.end);
    expect(text.startsWith(first.text)).toBe(true);
    const rest = sliceArtifactBytes(text, first.end!, MAX_ARTIFACT_READ_BYTES);
    expect(first.text + rest.text).toBe(text);
    expect(rest.nextOffset).toBeNull();
    expect(rest.text.endsWith("ω")).toBe(true);
  });

  it("bounds the in-memory artifact cache by count and bytes and clears by run/session", () => {
    const cache = new RunArtifactCache({ maxArtifacts: 2, maxBytes: 100 });
    const a = cache.add({
      runId: "run_a",
      sessionId: "sess_a",
      text: "a".repeat(50),
      source: "computer",
      sourceLabel: "mbp",
    });
    const b = cache.add({
      runId: "run_a",
      sessionId: "sess_a",
      text: "b".repeat(40),
      source: "computer",
      sourceLabel: "mbp",
    });
    const c = cache.add({
      runId: "run_a",
      sessionId: "sess_a",
      text: "c".repeat(30),
      source: "connector",
      sourceLabel: "docs",
    });
    expect(a.ok && b.ok && c.ok).toBe(true);
    if (!a.ok || !b.ok || !c.ok) return;
    expect(cache.get("run_a", a.artifact.id, "sess_a")).toBeNull();
    expect(cache.get("run_a", c.artifact.id, "sess_a")).not.toBeNull();
    expect(cache.get("run_a", c.artifact.id, "sess_other")).toBeNull();
    expect(cache.stats("run_a")).toMatchObject({ count: 2 });
    cache.clearSession("sess_a");
    expect(cache.get("run_a", b.artifact.id, "sess_a")).toBeNull();
    const d = cache.add({
      runId: "run_b",
      sessionId: "sess_b",
      text: "d",
      source: "connector",
      sourceLabel: "docs",
    });
    expect(d.ok).toBe(true);
    cache.clearRun("run_b");
    expect(cache.stats("run_b")).toEqual({ count: 0, bytes: 0 });
  });

  it("capArtifactText drops the noisy middle for oversized raw output", () => {
    const capped = capArtifactText(`HEAD${"z".repeat(80_000)}TAIL`);
    expect(bytes(capped)).toBeLessThanOrEqual(FULL_RESULT_MAX_BYTES);
    expect(capped).toMatch(/^HEAD/);
    expect(capped).toMatch(/TAIL$/);
    expect(capped).toContain("bytes omitted at the 64 KiB output cap");
  });
});

describe("cache-aware batch history clearing", () => {
  // ~4 KiB text per bulky result => ~1024 estimated tokens each.
  const bulkyText = (index: number) => `RESULT_${index}_${"b".repeat(4096)}`;

  function bulkyHistory(count: number): Message[] {
    const messages: Message[] = [userMessage("Please run many tools.")];
    for (let index = 0; index < count; index += 1) {
      messages.push(assistantMessage(`calling tool ${index}`, index));
      messages.push(toolResult(index, bulkyText(index), { artifactId: `art_id_${index}` }));
    }
    return messages;
  }

  it("does nothing below the high-water mark", () => {
    const messages = bulkyHistory(4);
    const result = clearOldToolResults(messages, {
      highWaterTokens: 100_000,
      minClearTokens: 4_000,
      keepRecentToolPairs: 6,
    });
    expect(result.changed).toBe(false);
    expect(result.messages).toBe(messages);
    expect(result.clearedCount).toBe(0);
  });

  it("does not clear when only a tiny batch can be freed", () => {
    const messages: Message[] = [
      userMessage("hello"),
      assistantMessage("calling", 1),
      toolResult(0, bulkyText(0), { artifactId: "art_small" }),
      assistantMessage("calling recent", 2),
      toolResult(1, bulkyText(1), { artifactId: "art_recent" }),
    ];
    const total = estimateHistoryTokens(messages);
    const result = clearOldToolResults(messages, {
      highWaterTokens: total - 100,
      minClearTokens: 5_000,
      keepRecentToolPairs: 1,
      bulkyResultMinBytes: 512,
    });
    expect(total).toBeGreaterThan(total - 100);
    expect(result.changed).toBe(false);
    expect(result.messages).toBe(messages);
  });

  it("clears a meaningful batch of oldest bulky results, keeping recent pairs and text", () => {
    const messages = bulkyHistory(16);
    // Add a failed bulky result early; failures are preserved.
    messages.splice(3, 0, toolResult(999, bulkyText(999), { isError: true }));
    const totalBefore = estimateHistoryTokens(messages);
    const options = {
      highWaterTokens: 10_000,
      minClearTokens: 4_000,
      keepRecentToolPairs: 4,
      bulkyResultMinBytes: 1_000,
    };
    const result = clearOldToolResults(messages, options);
    expect(result.changed).toBe(true);
    expect(result.totalBefore).toBe(totalBefore);
    expect(result.freedTokens).toBeGreaterThanOrEqual(options.minClearTokens);
    expect(result.totalAfter).toBeLessThan(result.totalBefore);
    expect(result.totalAfter).toBeLessThanOrEqual(options.highWaterTokens);

    const cleared = result.messages.filter(
      (message) =>
        message.role === "toolResult" &&
        message.content.some(
          (block) => block.type === "text" && block.text.startsWith("[Earlier tool result cleared"),
        ),
    );
    expect(cleared.length).toBe(result.clearedCount);
    expect(result.clearedCount).toBeGreaterThanOrEqual(4);
    for (const message of cleared) {
      if (message.role !== "toolResult") continue;
      const text = message.content.map((block) => (block.type === "text" ? block.text : "")).join("");
      expect(text).toContain(`tool=${message.toolName}`);
      expect(text).toContain(`callId=${message.toolCallId}`);
      expect(text).toMatch(/artifact=art_/);
    }
    // All recent 4 tool results stay byte-for-byte intact.
    const allToolResults = result.messages.filter(
      (message): message is Extract<Message, { role: "toolResult" }> =>
        message.role === "toolResult",
    );
    const lastFour = allToolResults.slice(-4);
    for (const message of lastFour) {
      expect(message.content[0]).toMatchObject({ type: "text" });
      expect(
        (message.content[0] as { text: string }).text.startsWith("[Earlier tool result cleared"),
      ).toBe(false);
    }
    // User/assistant text and the original error result are preserved.
    expect(result.messages.some((message) => message.role === "user" && message.content === "Please run many tools.")).toBe(true);
    expect(result.messages.filter((message) => message.role === "assistant").length).toBe(16);
    const errorResult = result.messages.find(
      (message) => message.role === "toolResult" && message.isError,
    );
    expect(errorResult).toBeDefined();
    if (errorResult?.role === "toolResult") {
      expect(JSON.stringify(errorResult.content)).toContain("RESULT_999_");
    }

    // Re-running on the cleared history is stable and frees nothing more.
    const again = clearOldToolResults(result.messages, options);
    expect(again.changed).toBe(false);
    expect(again.messages).toBe(result.messages);
  });

  it("keeps cleared placeholders stable across later turns and waits for a new meaningful batch", () => {
    const firstMessages = bulkyHistory(16);
    const options = {
      highWaterTokens: 10_000,
      minClearTokens: 4_000,
      keepRecentToolPairs: 4,
      bulkyResultMinBytes: 1_000,
    };
    const first = clearOldToolResults(firstMessages, options);
    expect(first.changed).toBe(true);
    expect(first.newlyClearedToolCallIds.length).toBeGreaterThan(0);
    const clearedIds = first.newlyClearedToolCallIds;

    // Same raw history on the next request: persisted ids reapply the exact
    // same placeholders and free nothing new.
    const replayed = clearOldToolResults(firstMessages, {
      ...options,
      clearedToolResultIds: clearedIds,
    });
    expect(replayed.changed).toBe(true);
    expect(replayed.clearedCount).toBe(0);
    expect(replayed.newlyClearedToolCallIds).toEqual([]);
    expect(JSON.stringify(replayed.messages)).toBe(JSON.stringify(first.messages));

    // Appending one more small tool result does not churn an extra old result.
    const extended: Message[] = [
      ...firstMessages,
      assistantMessage("calling one more", 99),
      toolResult(100, bulkyText(100), { artifactId: "art_id_100" }),
    ];
    const afterOne = clearOldToolResults(extended, {
      ...options,
      clearedToolResultIds: clearedIds,
    });
    expect(afterOne.newlyClearedToolCallIds).toEqual([]);
    // Only the trailing appended message is new compared with the first cleared preview.
    expect(JSON.stringify(afterOne.messages.slice(0, first.messages.length))).toBe(
      JSON.stringify(first.messages),
    );

    // Once history grows enough again, a second full batch clears and persists.
    const muchLater: Message[] = [
      ...firstMessages,
      ...Array.from({ length: 6 }, (_, i) => {
        const index = 100 + i;
        return [
          assistantMessage(`calling ${index}`, index),
          toolResult(index, bulkyText(index), { artifactId: `art_id_${index}` }),
        ];
      }).flat(),
    ];
    const second = clearOldToolResults(muchLater, {
      ...options,
      clearedToolResultIds: clearedIds,
    });
    expect(second.changed).toBe(true);
    expect(second.newlyClearedToolCallIds.length).toBeGreaterThan(0);
    expect(second.freedTokens).toBeGreaterThanOrEqual(options.minClearTokens);
    // Previously cleared messages keep the identical placeholder rendering.
    for (const id of clearedIds) {
      const before = first.messages.find(
        (message) => message.role === "toolResult" && message.toolCallId === id,
      );
      const after = second.messages.find(
        (message) => message.role === "toolResult" && message.toolCallId === id,
      );
      expect(JSON.stringify(after)).toBe(JSON.stringify(before));
    }
  });

  it("keeps cleared-placeholder text stable when a later run cannot read the artifact", () => {
    const messages = bulkyHistory(16);
    const options = {
      highWaterTokens: 10_000,
      minClearTokens: 4_000,
      keepRecentToolPairs: 4,
      bulkyResultMinBytes: 1_000,
    };
    const first = clearOldToolResults(messages, options);
    expect(first.changed).toBe(true);
    expect(first.newlyClearedToolCallIds.length).toBeGreaterThan(0);
    // The next run has no live artifacts any more; clearing must still render
    // byte-identical placeholders (no wording flip that busts the prefix).
    const second = clearOldToolResults(messages, {
      ...options,
      clearedToolResultIds: first.newlyClearedToolCallIds,
    });
    for (const id of first.newlyClearedToolCallIds) {
      const before = first.messages.find(
        (message) => message.role === "toolResult" && message.toolCallId === id,
      );
      const after = second.messages.find(
        (message) => message.role === "toolResult" && message.toolCallId === id,
      );
      expect(JSON.stringify(after)).toBe(JSON.stringify(before));
      if (after?.role !== "toolResult") continue;
      const text = after.content
        .map((block) => (block.type === "text" ? block.text : ""))
        .join("");
      expect(text).toMatch(/artifact=art_id_/);
      expect(text).toContain("artifact_read");
      expect(text).not.toContain("no longer available");
    }
  });

  it("preserves image markers in cleared placeholders and protects newest screenshots", () => {
    // Old screenshot result plus several newer bulky non-image results.
    const screenshotResult: Message = {
      role: "toolResult",
      toolCallId: "call_shot_old",
      toolName: "cua_screenshot",
      content: [
        {
          type: "text",
          text: `Screenshot: [[tinybot-image:img_old]] artifact art_shot_old ${"o".repeat(4096)}`,
        },
      ],
      isError: false,
      timestamp: 1,
    };
    const newestImages: Message[] = Array.from({ length: 3 }, (_, index) => ({
      role: "toolResult",
      toolCallId: `call_shot_new_${index}`,
      toolName: "cua_screenshot",
      content: [
        {
          type: "text",
          text: `Screenshot: [[tinybot-image:img_new_${index}]] ${"n".repeat(2000)}`,
        },
      ],
      isError: false,
      timestamp: 2 + index,
    }));
    const bulkyOthers: Message[] = Array.from({ length: 10 }, (_, index) =>
      toolResult(100 + index, bulkyText(100 + index), { artifactId: `art_other_${index}` }),
    );
    const messages: Message[] = [
      userMessage("shots"),
      screenshotResult,
      ...newestImages,
      assistantMessage("more", 3),
      ...bulkyOthers,
    ];
    const result = clearOldToolResults(messages, {
      highWaterTokens: 5_000,
      minClearTokens: 2_000,
      keepRecentToolPairs: 2,
      bulkyResultMinBytes: 1_000,
    });
    expect(result.changed).toBe(true);
    // The newest 3 screenshot results are never cleared.
    for (const image of newestImages) {
      expect(
        result.messages.some((message) => JSON.stringify(message) === JSON.stringify(image)),
      ).toBe(true);
    }
    // If an older screenshot was cleared, its marker survives in the placeholder.
    const clearedShot = result.messages.find(
      (message): message is Extract<Message, { role: "toolResult" }> =>
        message.role === "toolResult" && message.toolCallId === "call_shot_old",
    );
    if (
      clearedShot?.role === "toolResult" &&
      JSON.stringify(clearedShot.content).includes("[Earlier tool result cleared")
    ) {
      expect(JSON.stringify(clearedShot.content)).toContain("[[tinybot-image:img_old]]");
    }
    // Rendering after clearing still sees every marker and attaches newest 3.
    const rendered = renderImagesForRequest(result.messages, {
      supportsImages: true,
      getImage: (id) => (id.startsWith("img_") ? { data: "AAAA", mimeType: "image/png" } : null),
      maxAttached: 3,
    });
    const trailing = rendered.at(-1);
    expect(trailing?.role).toBe("user");
    if (trailing?.role === "user") {
      const images = (
        trailing.content as unknown as Array<Record<string, unknown>>
      ).filter((block) => block.type === "image");
      expect(images).toHaveLength(3);
    }
  });

  it("keeps the declared default knobs sensible (4-8k token batch, 4-6 pairs)", () => {
    expect(DEFAULT_HISTORY_HYGIENE_OPTIONS.minClearTokens).toBeGreaterThanOrEqual(4_000);
    expect(DEFAULT_HISTORY_HYGIENE_OPTIONS.minClearTokens).toBeLessThanOrEqual(8_000);
    expect(DEFAULT_HISTORY_HYGIENE_OPTIONS.keepRecentToolPairs).toBeGreaterThanOrEqual(4);
    expect(DEFAULT_HISTORY_HYGIENE_OPTIONS.keepRecentToolPairs).toBeLessThanOrEqual(6);
  });
});

describe("cache-safe image rendering", () => {
  const image = { data: "iVBORw0KGgo=", mimeType: "image/png" };
  const getImage = (id: string) => (id.startsWith("img_") ? image : null);

  function markerMessage(index: number): Message {
    return toolResult(index, `Screenshot ${index}: [[tinybot-image:img_${index}]]`);
  }

  it("renders old tool-result image text identically as newer screenshots arrive", () => {
    const four = [userMessage("shots"), markerMessage(1), markerMessage(2), markerMessage(3), markerMessage(4)];
    const five = [...four, markerMessage(5)];
    const renderFour = renderImagesForRequest(four, {
      supportsImages: true,
      getImage,
      maxAttached: 3,
    });
    const renderFive = renderImagesForRequest(five, {
      supportsImages: true,
      getImage,
      maxAttached: 3,
    });
    const firstFour = renderFour.find(
      (message): message is Extract<Message, { role: "toolResult" }> =>
        message.role === "toolResult" && message.toolCallId === "call_1",
    )!;
    const firstFive = renderFive.find(
      (message): message is Extract<Message, { role: "toolResult" }> =>
        message.role === "toolResult" && message.toolCallId === "call_1",
    )!;
    expect(JSON.stringify(firstFour.content)).toBe(JSON.stringify(firstFive.content));
    expect(JSON.stringify(firstFive.content)).toContain("[image id: img_1]");
    expect(JSON.stringify(firstFive.content)).not.toContain("[[tinybot-image:");

    const trailingFour = renderFour.at(-1);
    const trailingFive = renderFive.at(-1);
    expect(trailingFour?.role).toBe("user");
    expect(trailingFive?.role).toBe("user");
    if (trailingFour?.role !== "user" || trailingFive?.role !== "user") return;
    const contentFour = trailingFour.content as unknown as Array<Record<string, unknown>>;
    const contentFive = trailingFive.content as unknown as Array<Record<string, unknown>>;
    expect(contentFour.filter((block) => block.type === "image")).toHaveLength(3);
    expect(contentFive.filter((block) => block.type === "image")).toHaveLength(3);
    expect(JSON.stringify(contentFour[0])).toContain("earlier screenshot omitted");
    expect(JSON.stringify(contentFive[0])).toContain("earlier screenshot omitted");
    // Newest window shifted only in the trailing message (old tool results stayed put).
    expect(JSON.stringify(contentFour[0])).not.toContain("img_5");
    expect(JSON.stringify(contentFive[0])).toContain("img_5");
  });

  it("attaches no image bytes for text-only models and keeps stable id guidance", () => {
    const rendered = renderImagesForRequest([markerMessage(1)], {
      supportsImages: false,
      getImage,
    });
    expect(rendered).toHaveLength(1);
    const message = rendered[0]!;
    expect(message.role).toBe("toolResult");
    if (message.role !== "toolResult") return;
    const text = JSON.stringify(message.content);
    expect(text).toContain("[image id: img_1");
    expect(text).toContain("call show_image with this id");
    expect(text).not.toContain('"type":"image"');
  });

  it("leaves messages without image markers untouched", () => {
    const messages = [userMessage("hi"), toolResult(1, "no marker")];
    expect(renderImagesForRequest(messages, { supportsImages: true, getImage })).toBe(messages);
  });
});
