import type { Spec } from "@json-render/core";
import { REPLY_ACTION } from "../../src/reply";

export interface CardFixture {
  id: string;
  title: string;
  description: string;
  /** Which catalog component or combination this golden fixture covers. */
  covers: readonly string[];
  spec: Spec;
  /** Text content the web renderer must show. */
  contains: readonly string[];
  /** Accessible button labels the web renderer must render. */
  buttons?: readonly string[];
  /** Allowed REPLY_ACTION messages produced by ActionButtons in this fixture. */
  messages?: readonly string[];
}

const action = (message: string) => ({
  press: { action: REPLY_ACTION, params: { message } },
});

/** One field of each kind, with `showWhen` already met. */
export const TRIP_FORM = {
  title: "Trip details",
  description: "I'll plan around your answers.",
  submitLabel: "Plan my trip",
  fields: [
    { name: "city", label: "Destination", kind: "text", required: true, placeholder: "Kyoto" },
    { name: "people", label: "Travellers", kind: "number", min: 1, max: 9, defaultValue: 2 },
    { name: "seat", label: "Seat", kind: "select", options: ["Window", "Aisle"] },
    { name: "likes", label: "Interests", kind: "multiselect", options: ["Food", "Museums", "Hiking"], defaultValue: ["Food"] },
    { name: "hotel", label: "Need a hotel", kind: "toggle", defaultValue: true },
    { name: "nights", label: "Hotel nights", kind: "number", min: 1, showWhen: { field: "hotel", equals: true } },
    { name: "budget", label: "Budget", kind: "slider", min: 100, max: 3000, step: 100, defaultValue: 1200 },
    { name: "day", label: "Departure", kind: "date", defaultValue: "2026-06-12" },
    { name: "notes", label: "Anything else", kind: "textarea" },
  ],
};

const longText =
  "This is a deliberately long paragraph used to verify that a card wraps long content without overflowing its bubble or dropping trailing text. ".repeat(
    8,
  ) + "End of long content.";

export const CARD_FIXTURES: readonly CardFixture[] = [
  {
    id: "card_basic",
    title: "Basic card",
    description: "Card, Text, Badge and Divider.",
    covers: ["Card", "Text", "Badge", "Divider"],
    spec: {
      root: "card",
      elements: {
        card: {
          type: "Card",
          props: { title: "Trip overview" },
          children: ["badge", "summary", "rule"],
        },
        badge: { type: "Badge", props: { label: "Confirmed" }, children: [] },
        summary: {
          type: "Text",
          props: { text: "Your window seat is confirmed for the evening flight." },
          children: [],
        },
        rule: { type: "Divider", props: {}, children: [] },
      },
    },
    contains: [
      "Trip overview",
      "Confirmed",
      "Your window seat is confirmed for the evening flight.",
    ],
  },
  {
    id: "stack_layout",
    title: "Stack layout",
    description: "Stack root with nested Stack and gap variants.",
    covers: ["Stack", "Text", "Badge"],
    spec: {
      root: "stack",
      elements: {
        stack: {
          type: "Stack",
          props: { gap: "lg" },
          children: ["heading", "nested"],
        },
        heading: { type: "Text", props: { text: "Release checklist" }, children: [] },
        nested: {
          type: "Stack",
          props: { gap: "sm" },
          children: ["status", "detail"],
        },
        status: { type: "Badge", props: { label: "Ready" }, children: [] },
        detail: {
          type: "Text",
          props: { text: "All checks passed before publishing." },
          children: [],
        },
      },
    },
    contains: [
      "Release checklist",
      "Ready",
      "All checks passed before publishing.",
    ],
  },
  {
    id: "list_card",
    title: "List card",
    description: "Card with a List of short items.",
    covers: ["Card", "List"],
    spec: {
      root: "card",
      elements: {
        card: {
          type: "Card",
          props: { title: "Groceries" },
          children: ["items"],
        },
        items: {
          type: "List",
          props: { items: ["Milk", "Coffee beans", "Blueberries"] },
          children: [],
        },
      },
    },
    contains: ["Groceries", "Milk", "Coffee beans", "Blueberries"],
  },
  {
    id: "metrics_rows",
    title: "Metric rows",
    description: "Card with KeyValue metric rows and a status Badge.",
    covers: ["Card", "KeyValue", "Badge"],
    spec: {
      root: "card",
      elements: {
        card: {
          type: "Card",
          props: { title: "Weekly metrics" },
          children: ["status", "users", "latency", "cost"],
        },
        status: { type: "Badge", props: { label: "Healthy" }, children: [] },
        users: {
          type: "KeyValue",
          props: { label: "Active users", value: "12,480" },
          children: [],
        },
        latency: {
          type: "KeyValue",
          props: { label: "p95 latency", value: "184 ms" },
          children: [],
        },
        cost: {
          type: "KeyValue",
          props: { label: "Daily cost", value: "$42.10" },
          children: [],
        },
      },
    },
    contains: ["Weekly metrics", "Healthy", "Active users", "12,480", "p95 latency", "184 ms", "Daily cost", "$42.10"],
  },
  {
    id: "actions_card",
    title: "Action buttons",
    description: "Card with primary and subtle ActionButtons bound to REPLY_ACTION.",
    covers: ["Card", "Text", "ActionButton"],
    spec: {
      root: "card",
      elements: {
        card: {
          type: "Card",
          props: { title: "Check in" },
          children: ["copy", "primary", "subtle"],
        },
        copy: {
          type: "Text",
          props: { text: "Seat 14A is ready to check in." },
          children: [],
        },
        primary: {
          type: "ActionButton",
          props: { label: "Check me in", variant: "primary" },
          children: [],
          on: action("Check me in"),
        },
        subtle: {
          type: "ActionButton",
          props: { label: "Change seat", variant: "subtle" },
          children: [],
          on: action("Help me change my seat"),
        },
      },
    },
    contains: ["Check in", "Seat 14A is ready to check in."],
    buttons: ["Check me in", "Change seat"],
    messages: ["Check me in", "Help me change my seat"],
  },
  {
    id: "connector_secret",
    title: "ConnectorSecret setup",
    description: "Allowlisted GitHub ConnectorSecret setup card.",
    covers: ["Card", "ConnectorSecret"],
    spec: {
      root: "card",
      elements: {
        card: {
          type: "Card",
          props: { title: "GitHub setup" },
          children: ["setup"],
        },
        setup: {
          type: "ConnectorSecret",
          props: { provider: "github" },
          children: [],
        },
      },
    },
    contains: ["GitHub setup", "Connect GitHub MCP", "api.githubcopilot.com"],
  },
  {
    id: "plan_report",
    title: "Plan report",
    description: "Combined plan card with sections, badge, divider, list, key values and text.",
    covers: [
      "Card",
      "Text",
      "Badge",
      "Divider",
      "List",
      "KeyValue",
    ],
    spec: {
      root: "card",
      elements: {
        card: {
          type: "Card",
          props: { title: "12-week launch plan" },
          children: ["status", "summary", "d1", "h_goals", "goals", "d2", "h_plan", "steps", "d3", "h_dates", "start", "end"],
        },
        status: { type: "Badge", props: { label: "On track" }, children: [] },
        summary: {
          type: "Text",
          props: { text: "A concise plan with milestones and timing." },
          children: [],
        },
        d1: { type: "Divider", props: {}, children: [] },
        h_goals: { type: "Text", props: { text: "Goals" }, children: [] },
        goals: {
          type: "List",
          props: { items: ["Ship the beta", "Collect feedback", "Publish the report"] },
          children: [],
        },
        d2: { type: "Divider", props: {}, children: [] },
        h_plan: { type: "Text", props: { text: "Modules" }, children: [] },
        steps: {
          type: "List",
          props: { items: ["Discovery", "Build", "Launch"] },
          children: [],
        },
        d3: { type: "Divider", props: {}, children: [] },
        h_dates: { type: "Text", props: { text: "Timeline" }, children: [] },
        start: { type: "KeyValue", props: { label: "Start", value: "Week 1" }, children: [] },
        end: { type: "KeyValue", props: { label: "Launch", value: "Week 12" }, children: [] },
      },
    },
    contains: [
      "12-week launch plan",
      "On track",
      "Goals",
      "Ship the beta",
      "Modules",
      "Launch",
      "Start",
      "Week 1",
      "Week 12",
    ],
  },
  {
    id: "chinese_report",
    title: "Chinese card",
    description: "Chinese prose, list, badge and metric rows.",
    covers: ["Card", "Badge", "Text", "List", "KeyValue", "Divider"],
    spec: {
      root: "card",
      elements: {
        card: {
          type: "Card",
          props: { title: "周末露营计划" },
          children: ["badge", "summary", "rule", "items", "metric"],
        },
        badge: { type: "Badge", props: { label: "已打包" }, children: [] },
        summary: {
          type: "Text",
          props: { text: "周六早上八点出发，记得带上帐篷和防潮垫。" },
          children: [],
        },
        rule: { type: "Divider", props: {}, children: [] },
        items: {
          type: "List",
          props: { items: ["充电宝和头灯", "折叠椅两把"] },
          children: [],
        },
        metric: {
          type: "KeyValue",
          props: { label: "装备数量", value: "14 件" },
          children: [],
        },
      },
    },
    contains: [
      "周末露营计划",
      "已打包",
      "周六早上八点出发，记得带上帐篷和防潮垫。",
      "充电宝和头灯",
      "折叠椅两把",
      "装备数量",
      "14 件",
    ],
  },
  {
    id: "long_content",
    title: "Long content",
    description: "Long Text and a large List that must wrap and stay inside the card.",
    covers: ["Card", "Text", "List"],
    spec: {
      root: "card",
      elements: {
        card: {
          type: "Card",
          props: { title: "Long content check" },
          children: ["long", "items"],
        },
        long: { type: "Text", props: { text: longText }, children: [] },
        items: {
          type: "List",
          props: {
            items: Array.from({ length: 12 }, (_, index) => `Checklist item ${index + 1}`),
          },
          children: [],
        },
      },
    },
    contains: ["Long content check", "End of long content.", "Checklist item 12"],
  },
  ...displayFixtures(),
];

export function cardFixture(id: string): CardFixture {
  const found = CARD_FIXTURES.find((fixture) => fixture.id === id);
  if (!found) throw new Error(`Unknown card fixture: ${id}`);
  return found;
}

/** Convert a Spec into the agreed JSONL JSON Patch lines (one op per line). */
export function specToPatchLines(spec: Spec): string[] {
  const lines = [
    JSON.stringify({ op: "add", path: "/root", value: spec.root }),
  ];
  for (const [id, element] of Object.entries(spec.elements)) {
    lines.push(
      JSON.stringify({
        op: "add",
        path: `/elements/${id}`,
        value: element,
      }),
    );
  }
  return lines;
}

export interface ReplyTextOptions {
  prose?: string;
  after?: string;
  /** Opening fence language tag; defaults to the agreed `spec`. */
  tag?: string;
  /** Omit the closing fence (streaming/unclosed reply). */
  unclosed?: boolean;
  /** Insert a blank line between patch operations, as real models often do. */
  spaced?: boolean;
}

/** Build the canonical reply text for a golden spec fixture. */
export function renderCardReply(spec: Spec, options: ReplyTextOptions = {}): string {
  const tag = options.tag ?? "spec";
  const lines = specToPatchLines(spec);
  const body = options.spaced ? lines.join("\n\n") : lines.join("\n");
  return [
    ...(options.prose ? [options.prose, ""] : []),
    `\`\`\`${tag}`,
    body,
    ...(options.unclosed ? [] : ["```"]),
    ...(options.after ? ["", options.after] : []),
  ].join("\n");
}

const patchFence = (spec: Spec) => ["```spec", ...specToPatchLines(spec), "```"].join("\n");

const buttonsSpec: Spec = {
  root: "card",
  elements: {
    card: { type: "Card", props: { title: "Next step" }, children: ["seat", "same", "other"] },
    seat: {
      type: "KeyValue",
      props: {
        label: "Booking reference",
        value: "A deliberately long value that has to wrap onto more than one line",
      },
      children: [],
    },
    same: {
      type: "ActionButton",
      props: { label: "Check me in", variant: "primary" },
      children: [],
      on: action("Check me in"),
    },
    other: {
      type: "ActionButton",
      props: { label: "See details", variant: "subtle" },
      children: [],
      on: action("Show me every detail of the booking, including the baggage rules"),
    },
  },
};

/** Whole replies (prose plus one or more fences) for the visual check. */
export const REPLY_SCENARIOS: Readonly<Record<string, () => string>> = {
  prose_and_card: () =>
    `Your trip is **confirmed**. Details below.\n\n${patchFence(cardFixture("card_basic").spec)}\n\nTell me if anything looks wrong.`,
  two_cards: () =>
    `Here are both.\n\n${patchFence(cardFixture("metrics_rows").spec)}\n\nAnd the shopping list:\n\n${patchFence(cardFixture("list_card").spec)}`,
  broken_card: () =>
    `**Before** the card, with a list:\n\n- one\n- two\n\n\`\`\`spec\nnot-json\n\`\`\`\n\n_After_ the card.`,
  differing_button: () => patchFence(buttonsSpec),
};

/** Fixtures for the native display components. Written as flat element lists. */
function displayFixtures(): CardFixture[] {
  const leaf = (type: string, props: Record<string, unknown>) => ({ type, props, children: [] });
  const box = (type: string, props: Record<string, unknown>, children: string[]) => ({
    type,
    props,
    children,
  });
  const fixture = (
    id: string,
    spec: Spec,
    contains: readonly string[],
    extra: Partial<CardFixture> = {},
  ): CardFixture => ({
    id,
    title: id,
    description: id,
    covers: [...new Set(Object.values(spec.elements).map((element) => element.type))],
    spec,
    contains,
    ...extra,
  });
  const stack = (elements: Spec["elements"]): Spec => ({
    root: "root",
    elements: { root: box("Stack", { gap: "lg" }, Object.keys(elements)), ...elements },
  });
  return [
    fixture(
      "metrics_callouts",
      stack({
        metrics: leaf("Metrics", {
          items: [
            { label: "Active users", value: "12,480", delta: "+4.2%", tone: "ok" },
            { label: "p95 latency", value: "184 ms", delta: "+31 ms", tone: "warn" },
            { label: "Errors", value: "0.8%", delta: "+0.5%", tone: "error" },
            { label: "Daily cost", value: "$42.10" },
          ],
        }),
        info: leaf("Callout", { title: "Note", text: "Figures cover the last 7 days." }),
        ok: leaf("Callout", { tone: "ok", title: "Healthy", text: "Uptime is **99.98%**." }),
        warn: leaf("Callout", { tone: "warn", title: "Watch latency", text: "Above target since Tuesday." }),
        error: leaf("Callout", { tone: "error", text: "One backup failed last night." }),
        progress: leaf("Progress", { label: "Migration", value: 3, max: 10, showPercent: true }),
        done: leaf("Progress", { label: "Tests", value: 100, tone: "ok", showPercent: true }),
      }),
      ["Active users", "12,480", "+4.2%", "Watch latency", "Uptime is 99.98%", "Migration", "30%"],
    ),
    fixture(
      "table_root",
      {
        root: "table",
        elements: {
          table: leaf("Table", {
            caption: "Hosting plans",
            searchable: true,
            columns: ["Plan", "Price per month", "Storage", "Support"],
            rows: [
              ["Starter", 5, "10 GB", "Community"],
              ["Team", 24, "200 GB", "Email"],
              ["Business", 90, "2 TB", "Priority phone and email"],
            ],
          }),
        },
      },
      ["Hosting plans", "Price per month", "Starter", "Priority phone and email"],
    ),
    fixture(
      "charts",
      stack({
        bar: leaf("Chart", {
          kind: "bar",
          title: "Visits by day",
          labels: ["Mon", "Tue", "Wed", "Thu", "Fri"],
          series: [
            { name: "Web", values: [30, 45, 38, 52, 61] },
            { name: "Mobile", values: [18, 22, 41, 33, 29] },
          ],
        }),
        line: leaf("Chart", {
          kind: "line",
          title: "Temperature",
          unit: "°C",
          labels: ["6am", "9am", "12pm", "3pm", "6pm"],
          series: [{ name: "Kyoto", values: [-2, 4, 11, 13, 7] }],
        }),
        area: leaf("Chart", {
          kind: "area",
          title: "Storage used",
          unit: "GB",
          labels: ["Jan", "Feb", "Mar", "Apr"],
          series: [{ name: "Photos", values: [120, 150, 210, 260] }],
        }),
        donut: leaf("Chart", {
          kind: "donut",
          title: "Monthly spend",
          unit: "USD",
          labels: ["Rent", "Food", "Transport", "Subscriptions"],
          series: [{ name: "Spend", values: [1800, 420, 130, 90] }],
        }),
      }),
      ["Visits by day", "Temperature", "Storage used", "Monthly spend", "Subscriptions"],
    ),
    fixture(
      "steps_timeline",
      stack({
        steps: leaf("Steps", {
          items: [
            { title: "Back up the database", status: "done" },
            { title: "Run the migration", detail: "Takes about **five minutes**.", status: "active" },
            { title: "Check the logs", status: "error" },
            { title: "Announce it", status: "todo" },
          ],
        }),
        timeline: leaf("Timeline", {
          items: [
            { time: "Mar 6", title: "Arrive in Kyoto", tone: "ok" },
            { time: "Mar 7", title: "Temple walk", detail: "Start early to avoid crowds." },
            { time: "Mar 8", title: "Train home", tone: "warn" },
          ],
        }),
      }),
      ["Back up the database", "Run the migration", "Mar 6", "Temple walk"],
    ),
    fixture(
      "code_diff_quote",
      stack({
        heading: leaf("Heading", { text: "Config change", level: 2 }),
        code: leaf("Code", {
          title: "Deploy",
          language: "sh",
          code: "pnpm install --frozen-lockfile\npnpm run build && pnpm run deploy -- --region auto --confirm",
        }),
        diff: leaf("Diff", {
          title: "server.toml",
          before: "port = 80\nworkers = 2\nlog = \"info\"",
          after: "port = 8080\nworkers = 2\nlog = \"warn\"",
        }),
        patch: leaf("Diff", { patch: "@@ -1,2 +1,2 @@\n-old line\n+new line\n same line" }),
        quote: leaf("Quote", { text: "Make it work, then make it right.", attribution: "Kent Beck" }),
      }),
      ["Config change", "Deploy", "pnpm install", "port = 8080", "new line", "Kent Beck"],
    ),
    fixture(
      "tabs_accordion",
      stack({
        tabs: leaf("Tabs", {
          items: [
            { label: "Train", text: "4 h 30 min, centre to centre.\n\n- No security queue\n- Work on the way" },
            { label: "Flight", kv: [{ label: "Time", value: "4 h" }, { label: "Price", value: "$120" }] },
            { label: "Drive", text: "6 h 45 min plus parking." },
          ],
        }),
        accordion: leaf("Accordion", {
          items: [
            { title: "Why the train?", content: "It is **about as fast** door to door.", open: true },
            { title: "What about luggage?", content: "Two bags each are fine." },
          ],
        }),
      }),
      ["Train", "Flight", "Why the train?", "about as fast", "What about luggage?"],
    ),
    fixture(
      "checklist_links",
      stack({
        checklist: leaf("Checklist", {
          items: [
            { label: "Passport", checked: true },
            { label: "Phone charger and a plug adapter" },
            { label: "Travel insurance" },
          ],
        }),
        links: leaf("Links", {
          items: [
            { label: "Booking", url: "https://example.com/booking/reference/with/a/very/long/path", note: "Keep the reference" },
            { label: "Email the host", url: "mailto:host@example.com" },
          ],
        }),
      }),
      ["Passport", "Temporary — resets on reload", "example.com", "host@example.com"],
    ),
    fixture(
      "grid_nested",
      {
        root: "outer",
        elements: {
          outer: box("Card", { title: "Office move" }, ["row", "grid", "section", "rule"]),
          row: box("Stack", { direction: "horizontal", gap: "sm" }, ["b1", "b2", "b3", "b4", "b5"]),
          b1: leaf("Badge", { label: "Neutral", tone: "neutral" }),
          b2: leaf("Badge", { label: "Done", tone: "ok" }),
          b3: leaf("Badge", { label: "At risk", tone: "warn" }),
          b4: leaf("Badge", { label: "Blocked", tone: "error" }),
          b5: leaf("Badge", { label: "Info", tone: "info" }),
          grid: box("Grid", { columns: 2 }, ["left", "right"]),
          left: box("Card", { title: "Old office" }, ["leftValues"]),
          right: box("Card", { title: "New office" }, ["rightValues"]),
          leftValues: leaf("KeyValues", {
            items: [
              { label: "Desks", value: "24" },
              { label: "Rent", value: "$6,200", hint: "per month" },
            ],
          }),
          rightValues: leaf("KeyValues", {
            items: [
              { label: "Desks", value: "40" },
              { label: "Rent", value: "$7,900", hint: "per month" },
            ],
          }),
          section: box("Section", { title: "Open items", subtitle: "Before Friday" }, ["items"]),
          items: leaf("List", { items: ["Order the router", "Label the boxes"] }),
          rule: leaf("Divider", {}),
        },
      },
      ["Office move", "Old office", "New office", "Open items", "Blocked", "per month"],
    ),
    fixture(
      "multi_primary",
      {
        root: "card",
        elements: {
          card: box("Card", { title: "Pick one" }, ["a", "b", "c"]),
          a: { ...leaf("ActionButton", { label: "Train", variant: "primary" }), on: action("Take the train") },
          b: { ...leaf("ActionButton", { label: "Flight", variant: "primary" }), on: action("Take the flight") },
          c: { ...leaf("ActionButton", { label: "Drive", variant: "primary" }), on: action("Drive there") },
        },
      },
      ["Pick one"],
      { buttons: ["Train", "Flight", "Drive"], messages: ["Take the train", "Take the flight", "Drive there"] },
    ),
    fixture(
      "choices_card",
      {
        root: "card",
        elements: {
          card: box("Card", { title: "Weekend" }, ["pick", "more"]),
          pick: leaf("Choices", {
            title: "Which day works?",
            options: [
              { label: "Friday", description: "Quieter, rain likely", primary: true },
              { label: "Saturday", message: "Book Saturday at 10:00 for two", primary: true },
              { label: "Sunday" },
            ],
          }),
          more: {
            ...leaf("ActionButton", { label: "Show the forecast", variant: "primary" }),
            on: action("Show the forecast"),
          },
        },
      },
      ["Weekend", "Which day works?", "Friday", "Quieter, rain likely", "Sends “Book Saturday at 10:00 for two”"],
      { messages: ["Friday", "Book Saturday at 10:00 for two", "Sunday", "Show the forecast"] },
    ),
    fixture(
      "form_card",
      {
        root: "form",
        elements: { form: leaf("Form", TRIP_FORM) },
      },
      ["Trip details", "Destination", "Travellers", "Seat", "Interests", "Need a hotel", "Hotel nights", "Budget", "Departure", "Plan my trip"],
    ),
  ];
}
