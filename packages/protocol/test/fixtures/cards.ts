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
