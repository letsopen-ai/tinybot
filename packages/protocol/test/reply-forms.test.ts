import { describe, expect, it } from "vitest";
import {
  asksForSecret,
  checkFormValues,
  formSummaryText,
  parseReplyText,
  replyBlocksToText,
  validateReplyPayload,
  visibleFormFields,
  type FormField,
} from "../src/index";
import { TRIP_FORM, cardFixture, renderCardReply } from "./fixtures/cards";

const leaf = (type: string, props: unknown) => ({
  root: "x",
  elements: { x: { type, props, children: [] } },
});
const valid = (type: string, props: unknown) => validateReplyPayload(leaf(type, props), { repair: true });
const field = (extra: Partial<FormField> = {}): FormField => ({
  name: "a",
  label: "A",
  kind: "text",
  ...extra,
});
const fields = TRIP_FORM.fields as FormField[];
const filled = { city: "Kyoto", hotel: true, nights: 3, likes: ["Food"], budget: 500 };

describe("Choices", () => {
  it("allows each option's message, or its label", () => {
    const result = valid("Choices", {
      options: [{ label: "Friday" }, { label: "Saturday", message: "Book Saturday" }],
    });
    expect(result.ok && [...result.allowedMessages]).toEqual(["Friday", "Book Saturday"]);
  });

  it.each(["Approve", "Аllow once", "同意", "✅ Deny"])("refuses the reserved label %s", (label) => {
    expect(valid("Choices", { options: [{ label: "Fine" }, { label }] }).ok).toBe(false);
  });

  it.each([
    { options: [] },
    { options: [{ label: "a", extra: 1 }] },
    { options: [{ label: 3 }] },
    { options: [{ label: " " }] },
    { options: [{ label: "a", on: {} }] },
    { options: [{ label: "a" }], color: "red" },
    { options: Array.from({ length: 9 }, () => ({ label: "a" })) },
  ])("is never repaired or degraded: %j", (props) => {
    expect(valid("Choices", props).ok).toBe(false);
  });
});

describe("Form", () => {
  it("accepts every field kind", () => {
    expect(valid("Form", TRIP_FORM).ok).toBe(true);
  });

  it("refuses a reserved submit label", () => {
    expect(valid("Form", { submitLabel: "Approve", fields: [field()] }).ok).toBe(false);
  });

  it.each([
    "password",
    "Password",
    "new_password",
    "userPassword",
    "api_key",
    "apikey",
    "apiKey",
    "API key",
    "APIKey",
    "secret",
    "client_secret",
    "token",
    "access token",
    "private_key",
    "passphrase",
    "ｐａｓｓｗｏｒｄ",
    "pass\u200bword",
    "密码",
    "验证码",
  ])("refuses a field asking for %j", (text) => {
    expect(asksForSecret(text)).toBe(true);
    for (const bad of [{ label: text }, { placeholder: text }]) {
      const result = valid("Form", { fields: [field(bad)] });
      expect(result.ok ? "" : result.reason).toContain("use a secret card");
    }
  });

  it.each(["Secretary", "Max tokens", "Keyboard layout", "Favourite key", "Passport number", "Destination"])(
    "allows %j",
    (label) => expect(valid("Form", { fields: [field({ label })] }).ok).toBe(true),
  );

  it.each(["on", "action", "params", "__proto__", "constructor", "prototype", "a b", "1a", ""])(
    "refuses the field name %j",
    (name) => expect(valid("Form", { fields: [field({ name })] }).ok).toBe(false),
  );

  it.each<[string, FormField[]]>([
    ["no fields", []],
    ["too many", Array.from({ length: 17 }, (_, i) => field({ name: `f${i}` }))],
    ["repeated name", [field(), field()]],
    ["select without options", [field({ kind: "select" })]],
    ["repeated option", [field({ kind: "select", options: ["x", "x"] })]],
    ["min above max", [field({ kind: "number", min: 2, max: 1 })]],
    ["bad default", [field({ kind: "toggle", defaultValue: "yes" })]],
    ["later dependency", [field({ showWhen: { field: "b", equals: true } }), field({ name: "b" })]],
    ["self dependency", [field({ showWhen: { field: "a", equals: true } })]],
    ["a password kind", [field({ kind: "password" as never })]],
  ])("refuses %s", (_name, list) => {
    expect(valid("Form", { fields: list }).ok).toBe(false);
  });

  it("is never repaired, and a broken one says why", () => {
    const reply = [
      "```spec",
      '{"op":"add","path":"/root","value":"x"}',
      '{"op":"add","path":"/elements/x","value":{"type":"Form","props":{"fields":[{"name":"password","label":"Password","kind":"text"}]},"children":[]}}',
      "```",
    ].join("\n");
    const parsed = parseReplyText(reply);
    expect(parsed.blocks[0]).toMatchObject({ type: "broken", reason: expect.stringContaining("secret card") });
  });

  it("projects to readable plain text", () => {
    for (const id of ["form_card", "choices_card"]) {
      const text = replyBlocksToText(parseReplyText(renderCardReply(cardFixture(id).spec)).blocks);
      expect(text).toContain(id === "form_card" ? "Form: Destination, Travellers" : "- Friday — Quieter");
    }
  });
});

describe("form values", () => {
  const check = (values: unknown, list = fields) => checkFormValues(list, values);

  it("keeps visible filled fields and writes a summary", () => {
    const result = check({ ...filled, notes: "  " });
    expect(result).toEqual({ ok: true, values: filled });
    expect(result.ok && formSummaryText(TRIP_FORM as never, result.values)).toBe(
      "Trip details\n- Destination: Kyoto\n- Interests: Food\n- Need a hotel: Yes\n- Hotel nights: 3\n- Budget: 500",
    );
  });

  it("ignores a hidden field, even an invalid one", () => {
    expect(check({ city: "Kyoto", hotel: false, nights: -5 })).toEqual({
      ok: true,
      values: { city: "Kyoto", hotel: false },
    });
  });

  it("hides dependants of hidden fields, and matches inside a multiselect", () => {
    const list = [
      field({ name: "a", kind: "multiselect", options: ["x", "y"] }),
      field({ name: "b", kind: "toggle", showWhen: { field: "a", equals: "x" } }),
      field({ name: "c", showWhen: { field: "b", equals: true } }),
    ];
    expect([...visibleFormFields(list, { a: ["x"], b: true })]).toEqual(["a", "b", "c"]);
    expect([...visibleFormFields(list, { a: ["y"], b: true })]).toEqual(["a"]);
  });

  it.each([
    ["missing required", {}],
    ["blank required", { city: " " }],
    ["unknown field", { city: "a", extra: 1 }],
    ["bad option", { city: "a", seat: "Middle" }],
    ["bad multiselect", { city: "a", likes: ["Food", "Golf"] }],
    ["repeated choice", { city: "a", likes: ["Food", "Food"] }],
    ["below min", { city: "a", people: 0 }],
    ["above max", { city: "a", budget: 9999 }],
    ["number as text", { city: "a", people: "2" }],
    ["not finite", { city: "a", people: Number.NaN }],
    ["impossible date", { city: "a", day: "2026-02-30" }],
    ["too long", { city: "a".repeat(501) }],
    ["wrong type", { city: 7 }],
    ["not an object", []],
  ])("refuses %s", (_name, values) => {
    expect(check(values).ok).toBe(false);
  });

  it("requires a required toggle to be on", () => {
    const list = [field({ kind: "toggle", required: true })];
    expect(check({ a: false }, list).ok).toBe(false);
    expect(check({ a: true }, list).ok).toBe(true);
  });

  it.each([
    `sk-${"a1".repeat(12)}`,
    `ghp_${"Ab1".repeat(10)}`,
    "password: hunter2!",
    "-----BEGIN PRIVATE KEY-----",
    "my password is Tr0ub4dor&3",
  ])("refuses a pasted secret: %s", (secret) => {
    const result = check({ city: "a", notes: secret });
    expect(result.ok ? "" : result.reason).toContain("looks like a secret");
    expect(result.ok ? "" : result.reason).not.toContain(secret);
  });
});
