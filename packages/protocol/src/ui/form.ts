/**
 * `Form` rules shared by the catalog, the Bot DO and the web client: which
 * fields may exist, which are visible, and what values a submission may hold.
 */
import { filterMemoryText } from "../secret-filter";

export const FORM_FIELD_KINDS = [
  "text",
  "textarea",
  "number",
  "select",
  "multiselect",
  "toggle",
  "slider",
  "date",
] as const;
export type FormFieldKind = (typeof FORM_FIELD_KINDS)[number];

export type FormValue = string | number | boolean | string[];
export type FormValues = Record<string, FormValue>;

export interface FormField {
  name: string;
  label: string;
  kind: FormFieldKind;
  placeholder?: string | undefined;
  required?: boolean | undefined;
  options?: string[] | undefined;
  min?: number | undefined;
  max?: number | undefined;
  step?: number | undefined;
  defaultValue?: FormValue | undefined;
  showWhen?: { field: string; equals: string | number | boolean } | undefined;
}

export const MAX_FORM_FIELDS = 16;
export const MAX_FORM_OPTIONS = 30;
export const MAX_FORM_TEXT = 500;
export const MAX_FORM_LONG_TEXT = 4000;

const UNSAFE_NAMES = new Set(["on", "action", "params", "__proto__", "constructor", "prototype"]);

export const SECRET_FIELD_REASON =
  "forms can't ask for passwords, keys or tokens; use a secret card instead";
export const SECRET_VALUE_REASON =
  "That looks like a secret. Don't paste passwords, keys or tokens into forms.";

const SECRET_WORDS =
  /\b(?:password|passwd|pwd|passphrase|passcode|secret|secrets|token|credential|credentials|otp|cvv|cvc)\b|\b(?:api|access|private|secret|auth|client) ?keys?\b|\b(?:api|access|auth|refresh|bearer) ?tokens\b/;
/** Run together, e.g. `newpassword` or `myapikey`. */
const SECRET_SUBSTRINGS = /password|passphrase|passcode|apikey|privatekey|secretkey|accesstoken/;
const SECRET_CJK = /密码|密碼|口令|密钥|密鑰|私钥|私鑰|令牌|验证码|驗證碼/;

/** True when a field name, label or placeholder asks for a credential. */
export function asksForSecret(text: string): boolean {
  const folded = text
    .normalize("NFKD")
    .replace(/[\p{Default_Ignorable_Code_Point}\p{M}]/gu, "")
    // apiKey -> api Key, APIKey -> API Key
    .replace(/(\p{Ll})(\p{Lu})/gu, "$1 $2")
    .replace(/(\p{Lu}+)(\p{Lu}\p{Ll})/gu, "$1 $2")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
  return (
    SECRET_WORDS.test(folded) ||
    SECRET_SUBSTRINGS.test(folded.replace(/ /g, "")) ||
    SECRET_CJK.test(text)
  );
}

/** Every problem with a form's field list, as short sentences. */
export function formFieldProblems(fields: readonly FormField[]): string[] {
  const problems: string[] = [];
  const earlier = new Map<string, FormField>();
  for (const field of fields) {
    const { name, kind } = field;
    const bad = (text: string) => problems.push(`field "${name.slice(0, 40)}" ${text}`);
    if (!/^[A-Za-z][A-Za-z0-9_]{0,39}$/.test(name) || UNSAFE_NAMES.has(name)) {
      bad("has an unsafe name");
    }
    if (earlier.has(name)) bad("is repeated");
    if ([name, field.label, field.placeholder ?? ""].some(asksForSecret)) {
      problems.push(`field "${name.slice(0, 40)}": ${SECRET_FIELD_REASON}`);
    }
    const choice = kind === "select" || kind === "multiselect";
    if (choice && !field.options?.length) bad("needs options");
    if (field.options && new Set(field.options).size !== field.options.length) {
      bad("repeats an option");
    }
    if (field.min !== undefined && field.max !== undefined && field.min > field.max) {
      bad("has min above max");
    }
    if (field.defaultValue !== undefined && !fits(field, field.defaultValue)) {
      bad("has a default that does not fit");
    }
    if (field.showWhen && !earlier.has(field.showWhen.field)) {
      bad("may only depend on an earlier field");
    }
    earlier.set(name, field);
  }
  return problems;
}

export function sliderRange(field: FormField): { min: number; max: number } {
  const min = field.min ?? 0;
  return { min, max: field.max ?? Math.max(100, min) };
}

function isDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const time = Date.parse(`${value}T00:00:00Z`);
  return !Number.isNaN(time) && new Date(time).toISOString().startsWith(value);
}

/** Whether one non-empty value is of this field's type and within its limits. */
function fits(field: FormField, value: unknown): boolean {
  switch (field.kind) {
    case "text":
      return typeof value === "string" && value.length <= MAX_FORM_TEXT;
    case "textarea":
      return typeof value === "string" && value.length <= MAX_FORM_LONG_TEXT;
    case "number":
    case "slider": {
      if (typeof value !== "number" || !Number.isFinite(value)) return false;
      const { min, max } =
        field.kind === "slider"
          ? sliderRange(field)
          : { min: field.min ?? -Infinity, max: field.max ?? Infinity };
      return value >= min && value <= max;
    }
    case "select":
      return typeof value === "string" && field.options?.includes(value) === true;
    case "multiselect":
      return (
        Array.isArray(value) &&
        new Set(value).size === value.length &&
        value.every((entry) => typeof entry === "string" && field.options?.includes(entry))
      );
    case "toggle":
      return typeof value === "boolean";
    case "date":
      return typeof value === "string" && isDate(value);
  }
}

function isEmpty(value: unknown): boolean {
  return (
    value === undefined ||
    value === null ||
    (typeof value === "string" && value.trim() === "") ||
    (Array.isArray(value) && value.length === 0)
  );
}

/** Names of the fields shown for these values. A hidden field hides its dependants. */
export function visibleFormFields(
  fields: readonly FormField[],
  values: Readonly<Record<string, unknown>>,
): Set<string> {
  const visible = new Set<string>();
  for (const field of fields) {
    const when = field.showWhen;
    if (when) {
      if (!visible.has(when.field)) continue;
      const current = Object.hasOwn(values, when.field) ? values[when.field] : undefined;
      const matches = Array.isArray(current)
        ? current.includes(when.equals)
        : current === when.equals;
      if (!matches) continue;
    }
    visible.add(field.name);
  }
  return visible;
}

/** What a form holds before the owner touches it. */
export function initialFormValues(fields: readonly FormField[]): FormValues {
  const values: FormValues = {};
  for (const field of fields) {
    if (field.defaultValue !== undefined) values[field.name] = field.defaultValue;
    else if (field.kind === "toggle") values[field.name] = false;
    else if (field.kind === "slider") values[field.name] = sliderRange(field).min;
  }
  return values;
}

export type FormCheck =
  | { ok: true; values: FormValues }
  | { ok: false; reason: string; field?: string };

/**
 * Strictly checks submitted values against the form's fields. The result holds
 * only visible, filled fields, in field order.
 */
export function checkFormValues(fields: readonly FormField[], input: unknown): FormCheck {
  if (typeof input !== "object" || input === null || Array.isArray(input)) {
    return { ok: false, reason: "The form values are missing." };
  }
  const raw = input as Record<string, unknown>;
  const known = new Set(fields.map((field) => field.name));
  if (Object.keys(raw).some((name) => !known.has(name))) {
    return { ok: false, reason: "The form has a field it should not have." };
  }
  const visible = visibleFormFields(fields, raw);
  const values: FormValues = {};
  for (const field of fields) {
    if (!visible.has(field.name)) continue;
    const value = Object.hasOwn(raw, field.name) ? raw[field.name] : undefined;
    const fail = (reason: string): FormCheck => ({ ok: false, reason, field: field.name });
    const required = field.required === true;
    if (isEmpty(value) || (required && field.kind === "toggle" && value === false)) {
      if (required) return fail(`${field.label} is required.`);
      continue;
    }
    if (!fits(field, value)) return fail(`${field.label} has a value that isn't allowed.`);
    const typed = field.kind === "text" || field.kind === "textarea";
    if (typed && !filterMemoryText(value as string).allowed) return fail(SECRET_VALUE_REASON);
    values[field.name] = value as FormValue;
  }
  return { ok: true, values };
}

function shownValue(value: FormValue): string {
  if (typeof value === "boolean") return value ? "Yes" : "No";
  return Array.isArray(value) ? value.join(", ") : String(value);
}

/** One "Label: value" line per submitted field. */
export function formSummaryLines(fields: readonly FormField[], values: FormValues): string[] {
  return fields
    .filter((field) => Object.hasOwn(values, field.name))
    .map((field) => `${field.label}: ${shownValue(values[field.name]!)}`);
}

/** The owner's chat message for a submission. */
export function formSummaryText(
  form: { title?: string | undefined; fields: readonly FormField[] },
  values: FormValues,
): string {
  const lines = formSummaryLines(form.fields, values).map((line) => `- ${line}`);
  return [form.title?.trim() || "Form answers", ...(lines.length ? lines : ["- (nothing filled in)"])]
    .join("\n");
}
