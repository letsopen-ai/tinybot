/**
 * The reply component catalog: one schema, one description and one tiny example
 * per component. The validator, the web registry, the system prompt, the
 * `ui_help` tool and the docs check are all built from this table, so they
 * cannot drift apart.
 */
import { z } from "zod";
import { mcpSetupProviderSchema } from "../mcp-setup";
import {
  FORM_FIELD_KINDS,
  MAX_FORM_FIELDS,
  MAX_FORM_LONG_TEXT,
  MAX_FORM_OPTIONS,
  formFieldProblems,
} from "./form";
import { linkDestination } from "./links";

const str = (max: number) => z.string().max(max);
const list = <T extends z.ZodType>(item: T, max: number) => z.array(item).max(max);

export const REPLY_TONES = ["neutral", "ok", "warn", "error"] as const;
const tone = z.enum(REPLY_TONES).optional();
const keyValue = z.strictObject({ label: str(120), value: str(500) });
const cell = z.union([str(500), z.number()]);
const scalar = z.union([str(500), z.number(), z.boolean()]);
const formField = z.strictObject({
  name: z.string().min(1).max(40),
  label: z.string().min(1).max(120),
  kind: z.enum(FORM_FIELD_KINDS),
  placeholder: str(200).optional(),
  required: z.boolean().optional(),
  options: list(z.string().min(1).max(120), MAX_FORM_OPTIONS).optional(),
  min: z.number().optional(),
  max: z.number().optional(),
  step: z.number().positive().optional(),
  defaultValue: z
    .union([str(MAX_FORM_LONG_TEXT), z.number(), z.boolean(), list(str(120), MAX_FORM_OPTIONS)])
    .optional(),
  showWhen: z.strictObject({ field: str(40), equals: scalar }).optional(),
});

export const REPLY_COMPONENT_SCHEMAS = {
  Card: z.strictObject({ title: str(120).optional() }),
  Stack: z.strictObject({
    gap: z.enum(["sm", "md", "lg"]).optional(),
    direction: z.enum(["vertical", "horizontal"]).optional(),
  }),
  Grid: z.strictObject({ columns: z.literal([2, 3, 4]).optional() }),
  Section: z.strictObject({ title: str(120).optional(), subtitle: str(200).optional() }),
  Tabs: z.strictObject({
    items: list(
      z.strictObject({
        label: str(40),
        text: str(4000).optional(),
        kv: list(keyValue, 20).optional(),
      }),
      8,
    ),
  }),
  Accordion: z.strictObject({
    items: list(
      z.strictObject({ title: str(160), content: str(4000), open: z.boolean().optional() }),
      20,
    ),
  }),
  Text: z.strictObject({ text: str(2000) }),
  Heading: z.strictObject({ text: str(200), level: z.literal([1, 2, 3]).optional() }),
  Callout: z.strictObject({
    title: str(120).optional(),
    text: str(2000),
    tone: z.enum(["info", "ok", "warn", "error"]).optional(),
  }),
  Code: z.strictObject({
    code: str(20_000),
    language: str(40).optional(),
    title: str(120).optional(),
  }),
  Diff: z.strictObject({
    title: str(120).optional(),
    before: str(10_000).optional(),
    after: str(10_000).optional(),
    patch: str(20_000).optional(),
  }),
  Quote: z.strictObject({ text: str(2000), attribution: str(120).optional() }),
  Badge: z.strictObject({
    label: str(120),
    tone: z.enum([...REPLY_TONES, "info"]).optional(),
  }),
  KeyValue: keyValue,
  KeyValues: z.strictObject({
    items: list(
      z.strictObject({ label: str(120), value: str(500), hint: str(200).optional() }),
      40,
    ),
  }),
  Table: z.strictObject({
    columns: list(str(80), 8),
    rows: list(list(cell, 8), 100),
    caption: str(200).optional(),
    searchable: z.boolean().optional(),
  }),
  Metrics: z.strictObject({
    items: list(
      z.strictObject({ label: str(80), value: str(80), delta: str(80).optional(), tone }),
      12,
    ),
  }),
  Chart: z.strictObject({
    kind: z.enum(["bar", "line", "area", "donut"]),
    title: str(120).optional(),
    labels: list(str(60), 50),
    series: list(z.strictObject({ name: str(60), values: list(z.number(), 50) }), 6),
    unit: str(16).optional(),
  }),
  Progress: z.strictObject({
    label: str(120).optional(),
    value: z.number(),
    max: z.number().positive().optional(),
    tone,
    showPercent: z.boolean().optional(),
  }),
  Steps: z.strictObject({
    items: list(
      z.strictObject({
        title: str(200),
        detail: str(1000).optional(),
        status: z.enum(["todo", "active", "done", "error"]).optional(),
      }),
      30,
    ),
  }),
  Timeline: z.strictObject({
    items: list(
      z.strictObject({ time: str(60), title: str(200), detail: str(1000).optional(), tone }),
      30,
    ),
  }),
  Checklist: z.strictObject({
    items: list(z.strictObject({ label: str(300), checked: z.boolean().optional() }), 40),
  }),
  Links: z.strictObject({
    items: list(
      z.strictObject({
        label: str(200),
        url: str(2000).refine((url) => linkDestination(url) !== null, "https or mailto only"),
        note: str(300).optional(),
      }),
      20,
    ),
  }),
  List: z.strictObject({ items: list(str(500), 20) }),
  Divider: z.strictObject({}),
  ActionButton: z.strictObject({
    label: z.string().min(1).max(80),
    variant: z.enum(["primary", "subtle"]).optional(),
  }),
  ConnectorSecret: z.strictObject({ provider: mcpSetupProviderSchema }),
  Choices: z.strictObject({
    title: str(120).optional(),
    options: list(
      z.strictObject({
        label: z.string().trim().min(1).max(80),
        description: str(200).optional(),
        message: z.string().trim().min(1).max(1500).optional(),
        primary: z.boolean().optional(),
      }),
      8,
    ).min(1),
  }),
  Form: z.strictObject({
    title: str(120).optional(),
    description: str(500).optional(),
    submitLabel: z.string().trim().min(1).max(80).optional(),
    fields: list(formField, MAX_FORM_FIELDS)
      .min(1)
      .superRefine((fields, context) => {
        for (const message of formFieldProblems(fields)) {
          context.addIssue({ code: "custom", message });
        }
      }),
  }),
};

export type ReplyComponentName = keyof typeof REPLY_COMPONENT_SCHEMAS;

interface ComponentInfo {
  description: string;
  /** `core` signatures are in the system prompt; `more` are behind `ui_help`. */
  tier: "core" | "more";
  /** A tiny valid props object, returned by `ui_help`. */
  example: Record<string, unknown>;
}

/** In prompt order. */
export const REPLY_COMPONENT_INFO: Record<ReplyComponentName, ComponentInfo> = {
  Card: {
    tier: "core",
    description: "Optional titled surface that groups related elements; has children.",
    example: { title: "Weekend plan" },
  },
  Stack: {
    tier: "core",
    description: "Plain layout of its children; horizontal wraps on narrow screens.",
    example: { direction: "horizontal" },
  },
  Grid: {
    tier: "core",
    description: "Equal columns for its children; one column on phones.",
    example: { columns: 2 },
  },
  Text: { tier: "core", description: "Paragraph.", example: { text: "Rain is likely after 3pm." } },
  Callout: {
    tier: "core",
    description: "Highlighted note, warning or result.",
    example: { tone: "warn", title: "Heads up", text: "The office closes at noon." },
  },
  Badge: {
    tier: "core",
    description: "Small status label.",
    example: { label: "On track", tone: "ok" },
  },
  KeyValues: {
    tier: "core",
    description: "Labelled values; use one element for all rows.",
    example: { items: [{ label: "Seat", value: "14A", hint: "window" }] },
  },
  Table: {
    tier: "core",
    description: "Sortable table; rows are arrays of cells in column order.",
    example: { columns: ["Plan", "Price"], rows: [["Basic", 5], ["Pro", 12]], searchable: true },
  },
  Metrics: {
    tier: "core",
    description: "Headline figures as tiles.",
    example: { items: [{ label: "Users", value: "12,480", delta: "+4%", tone: "ok" }] },
  },
  Chart: {
    tier: "core",
    description: "Chart; each series has one value per label. A donut uses the first series.",
    example: {
      kind: "bar",
      labels: ["Mon", "Tue"],
      series: [{ name: "Visits", values: [30, 45] }],
    },
  },
  Steps: {
    tier: "core",
    description: "Numbered how-to or plan with status.",
    example: { items: [{ title: "Back up", status: "done" }, { title: "Upgrade", status: "active" }] },
  },
  Code: {
    tier: "core",
    description: "Code or command with a Copy button.",
    example: { language: "sh", code: "npm test" },
  },
  ActionButton: {
    tier: "core",
    description: "Sends its message as the owner's next chat message.",
    example: { label: "Show details", variant: "subtle" },
  },
  Choices: {
    tier: "core",
    description: "Single-tap answers; a tap sends the option's message (or label).",
    example: {
      title: "Which day?",
      options: [
        { label: "Friday", primary: true },
        { label: "Saturday", description: "Cheaper", message: "Book Saturday" },
      ],
    },
  },
  Form: {
    tier: "core",
    description: "Several answers submitted at once. Never for passwords, keys or tokens.",
    example: {
      title: "Trip details",
      submitLabel: "Plan my trip",
      fields: [
        { name: "city", label: "City", kind: "text", required: true },
        { name: "hotel", label: "Need a hotel", kind: "toggle" },
        {
          name: "nights",
          label: "Nights",
          kind: "number",
          min: 1,
          showWhen: { field: "hotel", equals: true },
        },
      ],
    },
  },
  List: { tier: "core", description: "Short bulleted list.", example: { items: ["Milk", "Eggs"] } },
  ConnectorSecret: {
    tier: "core",
    description: "Secure token setup card for a supported provider.",
    example: { provider: "github" },
  },
  Section: {
    tier: "more",
    description: "Titled group of children, lighter than a Card.",
    example: { title: "Costs", subtitle: "Per month" },
  },
  Tabs: {
    tier: "more",
    description: "Switchable panels; each has Markdown text and/or label-value rows.",
    example: {
      items: [
        { label: "Train", text: "4 h 30 min, **no** security queue." },
        { label: "Flight", kv: [{ label: "Time", value: "4 h" }] },
      ],
    },
  },
  Accordion: {
    tier: "more",
    description: "Collapsible sections with Markdown content.",
    example: { items: [{ title: "Why?", content: "Because it is cheaper.", open: true }] },
  },
  Heading: {
    tier: "more",
    description: "Section heading.",
    example: { text: "Next week", level: 2 },
  },
  Diff: {
    tier: "more",
    description: "Changed lines: give a unified patch, or before and after.",
    example: { title: "config", before: "port = 80", after: "port = 8080" },
  },
  Quote: {
    tier: "more",
    description: "Quoted words.",
    example: { text: "Ship it.", attribution: "Release notes" },
  },
  Progress: {
    tier: "more",
    description: "Progress bar; max defaults to 100.",
    example: { label: "Packed", value: 3, max: 10, showPercent: true },
  },
  Timeline: {
    tier: "more",
    description: "Events in time order.",
    example: { items: [{ time: "09:00", title: "Check in", tone: "ok" }] },
  },
  Checklist: {
    tier: "more",
    description: "Tickable list; ticks are temporary and reset on reload.",
    example: { items: [{ label: "Passport", checked: true }, { label: "Charger" }] },
  },
  Links: {
    tier: "more",
    description: "Links; https: and mailto: only, the real host is shown.",
    example: { items: [{ label: "Docs", url: "https://example.com/docs", note: "Setup" }] },
  },
  KeyValue: {
    tier: "more",
    description: "One labelled value; prefer KeyValues.",
    example: { label: "Seat", value: "14A" },
  },
  Divider: { tier: "more", description: "Separator line.", example: {} },
};

export const REPLY_COMPONENT_NAMES = Object.keys(REPLY_COMPONENT_INFO) as ReplyComponentName[];

/** The only components with child ids. */
export const CONTAINER_COMPONENTS: ReadonlySet<string> = new Set([
  "Card",
  "Stack",
  "Grid",
  "Section",
]);

type JsonSchema = {
  type?: string;
  properties?: Record<string, JsonSchema>;
  required?: string[];
  items?: JsonSchema;
  enum?: unknown[];
  anyOf?: JsonSchema[];
};

/** Compact type notation. A field written without a type is a string. */
function typeText(schema: JsonSchema): string {
  if (schema.enum) return schema.enum.join("|");
  if (schema.anyOf) return schema.anyOf.map(typeText).join("|");
  if (schema.type === "array") return `[${typeText(schema.items ?? {})}]`;
  if (schema.type === "object") {
    const required = new Set(schema.required ?? []);
    const fields = Object.entries(schema.properties ?? {}).map(([key, value]) => {
      const name = required.has(key) ? key : `${key}?`;
      return value.type === "string" && !value.enum ? name : `${name}: ${typeText(value)}`;
    });
    return `{${fields.join(", ")}}`;
  }
  return schema.type === "boolean" ? "bool" : (schema.type ?? "value");
}

/** e.g. `Callout {title?, text, tone?: info|ok|warn|error}` */
export function componentSignature(name: ReplyComponentName): string {
  const schema = z.toJSONSchema(REPLY_COMPONENT_SCHEMAS[name], { io: "input" }) as JsonSchema;
  return `${name} ${typeText(schema)}`;
}

export const SIGNATURE_NOTATION =
  "In signatures ? means optional, a field without a type is a string, [x] is an array and a|b is one of.";

/** What the `ui_help` tool returns: exact props and one example per component. */
export function uiHelpText(names: readonly string[]): string {
  const sections: string[] = [];
  const unknown: string[] = [];
  for (const requested of new Set(names)) {
    const name = REPLY_COMPONENT_NAMES.find(
      (candidate) => candidate.toLowerCase() === requested.trim().toLowerCase(),
    );
    if (!name) {
      unknown.push(requested.slice(0, 40));
      continue;
    }
    const element = {
      type: name,
      props: REPLY_COMPONENT_INFO[name].example,
      children: CONTAINER_COMPONENTS.has(name) ? ["child-id"] : [],
      ...(name === "ActionButton"
        ? { on: { press: { action: "REPLY_ACTION", params: { message: "Show the details" } } } }
        : {}),
    };
    sections.push(
      [
        `${componentSignature(name)} — ${REPLY_COMPONENT_INFO[name].description}`,
        `Example element: ${JSON.stringify(element)}`,
      ].join("\n"),
    );
  }
  if (sections.length === 0 || unknown.length > 0) {
    const missing = unknown.length > 0 ? `No component named ${unknown.join(", ")}. ` : "";
    sections.push(`${missing}Components: ${REPLY_COMPONENT_NAMES.join(", ")}.`);
  }
  return [SIGNATURE_NOTATION, ...sections].join("\n\n");
}
