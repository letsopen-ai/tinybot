import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import {
  API_THEME_COLORS,
  FRAME_TYPES,
  ORIGINS,
  RESULT_STATUSES,
  TOOL_KINDS,
  isHubToNodeFrame,
  isNodeToHubFrame,
  parseFrame,
  parseFrameJson,
  parseHubToNodeFrame,
  parseNodeToHubFrame,
  safeParseFrame,
  serializeFrame,
} from "../src/index";

interface ValidVector {
  name: string;
  direction: "node_to_hub" | "hub_to_node" | "both";
  frame: unknown;
}

interface InvalidVector {
  name: string;
  reason: string;
  frame: unknown;
}

interface VectorFile {
  version: number;
  valid: ValidVector[];
  invalid: InvalidVector[];
}

const vectorsPath = resolve(import.meta.dirname, "../test-vectors/frames.json");
const vectors = JSON.parse(readFileSync(vectorsPath, "utf8")) as VectorFile;

describe("@tinybots/protocol thin-envelope v7 §6.4", () => {
  it("declares exactly the allowed frame types", () => {
    expect(FRAME_TYPES).toEqual([
      "hello",
      "challenge",
      "auth",
      "status",
      "ping",
      "pong",
      "call",
      "result",
      "cancel",
      "revoked",
      "hub_features",
      "update",
      "update_info",
      "update_status",
    ]);
    expect(FRAME_TYPES).toHaveLength(14);
  });

  it("declares the exact tool kinds, origins, and result statuses", () => {
    expect(TOOL_KINDS).toEqual(["screen", "fs", "run", "agent"]);
    expect(ORIGINS).toEqual(["chat", "routine"]);
    expect(RESULT_STATUSES).toEqual([
      "ok",
      "rejected_local",
      "paused",
      "busy",
      "too_large",
      "cancelled",
      "timeout",
    ]);
  });

  it("covers every frame type and all result statuses in shared valid vectors", () => {
    const seenTypes = new Set<string>();
    const seenStatuses = new Set<string>();
    const seenKinds = new Set<string>();
    const seenOrigins = new Set<string>();

    for (const vector of vectors.valid) {
      const parsed = parseFrame(vector.frame);
      seenTypes.add(parsed.t);
      if (parsed.t === "result") {
        seenStatuses.add(parsed.status);
      }
      if (parsed.t === "status") {
        for (const tool of parsed.tools) {
          seenKinds.add(tool.kind);
        }
      }
      if (parsed.t === "call") {
        seenOrigins.add(parsed.origin);
      }
    }

    expect([...seenTypes].sort()).toEqual([...FRAME_TYPES].sort());
    expect([...seenStatuses].sort()).toEqual([...RESULT_STATUSES].sort());
    expect([...seenKinds].sort()).toEqual([...TOOL_KINDS].sort());
    expect([...seenOrigins].sort()).toEqual([...ORIGINS].sort());
  });

  describe("shared valid vectors round-trip", () => {
    for (const vector of vectors.valid) {
      it(`parses and round-trips '${vector.name}'`, () => {
        const parsed = parseFrame(vector.frame);
        const serialized = serializeFrame(parsed);
        const reparsed = parseFrameJson(serialized);

        expect(reparsed).toEqual(vector.frame);

        if (vector.direction === "node_to_hub") {
          expect(isNodeToHubFrame(parsed)).toBe(true);
          expect(isHubToNodeFrame(parsed)).toBe(false);
          expect(parseNodeToHubFrame(vector.frame)).toEqual(parsed);
          expect(() => parseHubToNodeFrame(vector.frame)).toThrow();
        } else if (vector.direction === "hub_to_node") {
          expect(isHubToNodeFrame(parsed)).toBe(true);
          expect(isNodeToHubFrame(parsed)).toBe(false);
          expect(parseHubToNodeFrame(vector.frame)).toEqual(parsed);
          expect(() => parseNodeToHubFrame(vector.frame)).toThrow();
        } else {
          expect(isNodeToHubFrame(parsed)).toBe(true);
          expect(isHubToNodeFrame(parsed)).toBe(true);
          expect(parseNodeToHubFrame(vector.frame)).toEqual(parsed);
          expect(parseHubToNodeFrame(vector.frame)).toEqual(parsed);
        }
      });
    }
  });

  describe("shared invalid vectors rejection", () => {
    for (const vector of vectors.invalid) {
      it(`rejects '${vector.name}' (${vector.reason})`, () => {
        const result = safeParseFrame(vector.frame);
        expect(result.success).toBe(false);
      });
    }
  });
});

describe("API theme colour catalog", () => {
  it("includes Blossom alongside the existing bot colours", () => {
    expect(API_THEME_COLORS).toEqual([
      "mint-deep",
      "apricot",
      "citron",
      "honey",
      "blossom",
    ]);
  });
});
