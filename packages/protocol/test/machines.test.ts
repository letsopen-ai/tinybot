import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import {
  PAIRING_CODE_ALPHABET,
  PAIRING_CODE_LENGTH,
  buildPairingLink,
  formatPairingCode,
  generatePairingCode,
  isValidPairingCode,
  normalizePairingCode,
  parsePairingLink,
} from "../src/index";

describe("@tinybots/protocol pairing codes and links", () => {
  it("generates 12-character Crockford base32 codes with 60 bits of entropy", () => {
    expect(PAIRING_CODE_ALPHABET).toHaveLength(32);
    expect(PAIRING_CODE_LENGTH).toBe(12);
    const seen = new Set<string>();
    for (let i = 0; i < 100; i += 1) {
      const code = generatePairingCode();
      expect(code).toHaveLength(12);
      expect([...code].every((char) => PAIRING_CODE_ALPHABET.includes(char))).toBe(true);
      expect(code).not.toMatch(/[ILOU]/);
      seen.add(code);
    }
    expect(seen.size).toBeGreaterThan(95);
  });

  it("normalizes visual separators and confusable letters before validating", () => {
    expect(normalizePairingCode(" k7m9 q2x4-8rtv ")).toBe("K7M9Q2X48RTV");
    expect(normalizePairingCode("o1il-2345-6789")).toBe("011123456789");
    expect(formatPairingCode("K7M9Q2X48RTV")).toBe("K7M9-Q2X4-8RTV");
    expect(isValidPairingCode("K7M9-Q2X4-8RTV")).toBe(true);
    expect(isValidPairingCode("K7M9Q2X48RT")).toBe(false);
    expect(isValidPairingCode("K7M9Q2X48RTU")).toBe(false);
    expect(isValidPairingCode("123456")).toBe(false);
  });

  it("builds and parses a single pairing link with hub and code", () => {
    const link = buildPairingLink("https://hub.example.test/", "K7M9Q2X48RTV");
    expect(link).toBe("https://hub.example.test/#pair=K7M9-Q2X4-8RTV");
    expect(parsePairingLink(link)).toEqual({
      hubAddress: "https://hub.example.test",
      code: "K7M9Q2X48RTV",
    });
    expect(parsePairingLink("https://hub.example.test/?code=K7M9Q2X48RTV")).toEqual({
      hubAddress: "https://hub.example.test",
      code: "K7M9Q2X48RTV",
    });
    expect(parsePairingLink("https://hub.example.test/#pair=short")).toBeNull();
    expect(parsePairingLink("https://user:pass@hub.example.test/#pair=K7M9Q2X48RTV")).toBeNull();
    expect(parsePairingLink("https://hub.example.test/path#pair=K7M9Q2X48RTV")).toBeNull();
    expect(parsePairingLink("K7M9-Q2X4-8RTV")).toBeNull();
  });

  it("matches the shared TS/Rust pairing code test vectors", () => {
    const vectors = JSON.parse(
      readFileSync(resolve(import.meta.dirname, "../test-vectors/pairing-codes.json"), "utf8"),
    ) as {
      version: number;
      alphabet: string;
      length: number;
      valid: Array<{ input: string; normalized: string }>;
      invalid: Array<{ input: string; reason: string }>;
      links: Array<{
        hubAddress: string;
        input: string;
        normalized: string;
        link: string;
        queryLink: string;
      }>;
    };
    expect(vectors.version).toBe(1);
    expect(vectors.alphabet).toBe(PAIRING_CODE_ALPHABET);
    expect(vectors.length).toBe(PAIRING_CODE_LENGTH);
    for (const vector of vectors.valid) {
      expect(normalizePairingCode(vector.input)).toBe(vector.normalized);
      expect(isValidPairingCode(vector.input)).toBe(true);
    }
    for (const vector of vectors.invalid) {
      expect(isValidPairingCode(vector.input), vector.reason).toBe(false);
    }
    for (const vector of vectors.links) {
      expect(buildPairingLink(vector.hubAddress, vector.input)).toBe(vector.link);
      expect(parsePairingLink(vector.link)).toEqual({
        hubAddress: vector.hubAddress,
        code: vector.normalized,
      });
      expect(parsePairingLink(vector.queryLink)).toEqual({
        hubAddress: vector.hubAddress,
        code: vector.normalized,
      });
    }
  });
});
