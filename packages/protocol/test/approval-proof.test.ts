import { describe, expect, it } from "vitest";
import {
  approvalArgumentsDigest,
  approvalSignaturePayload,
  canonicalJson,
  isApprovalWindowMinutes,
} from "../src/index";

describe("approval proof payload", () => {
  it("gives equal data equal text, whatever the key order", () => {
    expect(canonicalJson({ b: [1, { d: null, c: "x" }], a: true, skip: undefined })).toBe(
      '{"a":true,"b":[1,{"c":"x","d":null}]}',
    );
  });

  it("changes the digest when any value changes", async () => {
    const digest = await approvalArgumentsDigest({ to: "a@example.com", amount: 1 });
    expect(digest).toMatch(/^[0-9a-f]{64}$/);
    expect(await approvalArgumentsDigest({ amount: 1, to: "a@example.com" })).toBe(digest);
    expect(await approvalArgumentsDigest({ to: "a@example.com", amount: "1" })).not.toBe(digest);
  });

  it("keeps the signed bytes fixed; a change here needs a new version", () => {
    const payload = approvalSignaturePayload({
      approvalId: "apr_1",
      decision: "allow_once",
      argumentsDigest: "ab",
      delegationId: "adl_1",
      deviceId: "dev_1",
    });
    expect(new TextDecoder().decode(payload)).toBe(
      '["tinybots/approval-decision/v1","apr_1","allow_once","ab","adl_1","dev_1"]',
    );
  });

  it("knows only the three window lengths", () => {
    expect([0, 5, 15].every(isApprovalWindowMinutes)).toBe(true);
    expect([1, 60, "5", null, undefined, -5].some(isApprovalWindowMinutes)).toBe(false);
  });
});
