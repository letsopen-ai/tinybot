import { afterEach, describe, expect, it, vi } from "vitest";
import { codeForClipboard, copyText, formatCountdown } from "../src/lib/clipboard";

const originalClipboard = Object.getOwnPropertyDescriptor(navigator, "clipboard");
const originalExecCommand = Object.getOwnPropertyDescriptor(document, "execCommand");

afterEach(() => {
  vi.restoreAllMocks();
  if (originalClipboard) Object.defineProperty(navigator, "clipboard", originalClipboard);
  else {
    try {
      delete (navigator as unknown as Record<string, unknown>).clipboard;
    } catch {
      // ignore
    }
  }
  if (originalExecCommand) {
    Object.defineProperty(document, "execCommand", originalExecCommand);
  } else {
    try {
      delete (document as unknown as Record<string, unknown>).execCommand;
    } catch {
      // ignore
    }
  }
});

describe("clipboard helpers", () => {
  it("normalizes displayed code spacing and formats countdowns", () => {
    expect(codeForClipboard("123 456")).toBe("123456");
    expect(codeForClipboard(" AB CD EF ")).toBe("ABCDEF");
    expect(formatCountdown(15 * 60 * 1000)).toBe("15:00");
    expect(formatCountdown(61_000)).toBe("1:01");
    expect(formatCountdown(-10)).toBe("0:00");
  });

  it("uses the async Clipboard API when available", async () => {
    const writeText = vi.fn(async () => undefined);
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { writeText },
    });
    await expect(copyText("123456")).resolves.toBe(true);
    expect(writeText).toHaveBeenCalledWith("123456");
  });

  it("falls back to a hidden textarea and execCommand outside secure contexts", async () => {
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: undefined,
    });
    let copiedValue = "";
    let appended: HTMLTextAreaElement | null = null;
    const originalAppend = document.body.appendChild.bind(document.body);
    vi.spyOn(document.body, "appendChild").mockImplementation((node) => {
      if (node instanceof HTMLTextAreaElement) {
        appended = node;
        copiedValue = node.value;
      }
      return originalAppend(node);
    });
    Object.defineProperty(document, "execCommand", {
      configurable: true,
      value: vi.fn((command: string) => command === "copy"),
    });
    await expect(copyText("123456")).resolves.toBe(true);
    expect(copiedValue).toBe("123456");
    expect(appended).not.toBeNull();
    expect(document.execCommand).toHaveBeenCalledWith("copy");
    expect(document.body.contains(appended!)).toBe(false);
  });

  it("tries the fallback when Clipboard API rejects", async () => {
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { writeText: vi.fn(async () => Promise.reject(new Error("insecure"))) },
    });
    Object.defineProperty(document, "execCommand", {
      configurable: true,
      value: vi.fn(() => true),
    });
    await expect(copyText("abc")).resolves.toBe(true);
    expect(document.execCommand).toHaveBeenCalledWith("copy");
  });
});
