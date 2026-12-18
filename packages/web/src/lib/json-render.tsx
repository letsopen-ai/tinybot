import { defineCatalog, type Spec, type UIElement } from "@json-render/core";
import { defineRegistry, schema } from "@json-render/react";
import { z } from "zod";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

/**
 * Restricted presentational catalog for Vercel json-render reply blocks.
 *
 * The only permitted action is REPLY_ACTION, which the app turns into an
 * ordinary user message after validating it against the stored reply.
 * Model payloads can never render approvals, task controls, receipts or
 * notices — those come strictly from trusted Hub/Bot event state.
 */
export const REPLY_ACTION = "REPLY_ACTION" as const;

const componentSchemas = {
  Card: z.object({ title: z.string().max(120).optional() }).strict(),
  Stack: z.object({ gap: z.enum(["sm", "md", "lg"]).optional() }).strict(),
  Text: z.object({ text: z.string().max(2000) }).strict(),
  Badge: z.object({ label: z.string().max(120) }).strict(),
  KeyValue: z.object({ label: z.string().max(120), value: z.string().max(500) }).strict(),
  List: z.object({ items: z.array(z.string().max(500)).max(20) }).strict(),
  Divider: z.object({}).strict(),
  ActionButton: z
    .object({
      label: z.string().min(1).max(80),
      variant: z.enum(["primary", "subtle"]).optional(),
    })
    .strict(),
} as const;

export type ReplyComponentName = keyof typeof componentSchemas;

const replyActionParamsSchema = z.object({ message: z.string().min(1).max(1500) }).strict();

export const tinybotReplyCatalog = defineCatalog(schema, {
  components: {
    Card: {
      props: componentSchemas.Card,
      description: "A Card Studio surface grouping presentational reply content.",
    },
    Stack: {
      props: componentSchemas.Stack,
      description: "Vertical layout for reply content.",
    },
    Text: {
      props: componentSchemas.Text,
      description: "A paragraph of prose inside a reply.",
    },
    Badge: {
      props: componentSchemas.Badge,
      description: "A small status label.",
    },
    KeyValue: {
      props: componentSchemas.KeyValue,
      description: "A labelled value row.",
    },
    List: {
      props: componentSchemas.List,
      description: "A short list of text items.",
    },
    Divider: {
      props: componentSchemas.Divider,
      description: "A visual separator.",
    },
    ActionButton: {
      props: componentSchemas.ActionButton,
      description: "Sends a validated REPLY_ACTION message as an ordinary user message.",
    },
  },
  actions: {
    REPLY_ACTION: {
      description: "Send a single validated reply message as the user.",
      params: replyActionParamsSchema,
    },
  },
});

export const { registry: tinybotReplyRegistry } = defineRegistry(tinybotReplyCatalog, {
  components: {
    Card: ({ props, children }) => (
      <div className="replyCard">
        {props.title ? <div className="replyCardTitle">{props.title}</div> : null}
        <div className="replyStack">{children}</div>
      </div>
    ),
    Stack: ({ props, children }) => (
      <div
        className={cn(
          "replyStack",
          props.gap === "sm" && "gap-1.5",
          props.gap === "lg" && "gap-4",
        )}
      >
        {children}
      </div>
    ),
    Text: ({ props }) => <p className="replyText">{props.text}</p>,
    Badge: ({ props }) => <span className="replyBadge">{props.label}</span>,
    KeyValue: ({ props }) => (
      <div className="replyKeyValue">
        <span>{props.label}</span>
        <b>{props.value}</b>
      </div>
    ),
    List: ({ props }) => (
      <ul className="replyList">
        {(props.items ?? []).map((item, index) => (
          <li key={index}>{item}</li>
        ))}
      </ul>
    ),
    Divider: () => <hr className="replyDivider" />,
    ActionButton: ({ props, emit }) => (
      <Button
        size="sm"
        variant={props.variant === "subtle" ? "surface" : "solid"}
        className="replyAction self-start rounded-full"
        onPress={() => emit("press")}
      >
        {props.label}
      </Button>
    ),
  },
  actions: {
    REPLY_ACTION: async () => {
      // The live handler is supplied by ReplyContent via JSONUIProvider.
    },
  },
});

const FORBIDDEN_KEYS = new Set(["watch", "onSuccess", "onError"]);
const DANGEROUS_KEYS = new Set(["__proto__", "constructor", "prototype"]);
const ALLOWED_ELEMENT_KEYS = new Set(["type", "props", "children", "on"]);
const ALLOWED_BINDING_KEYS = new Set(["action", "params"]);
const ALLOWED_SPEC_KEYS = new Set(["root", "elements"]);
const MAX_ELEMENTS = 80;
const MAX_DEPTH = 12;

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function hasForbiddenKey(value: unknown, depth = 0): boolean {
  if (depth > MAX_DEPTH) return true;
  if (Array.isArray(value)) return value.some((entry) => hasForbiddenKey(entry, depth + 1));
  if (!isPlainObject(value)) return false;
  for (const [key, entry] of Object.entries(value)) {
    if (FORBIDDEN_KEYS.has(key) || DANGEROUS_KEYS.has(key)) return true;
    if (hasForbiddenKey(entry, depth + 1)) return true;
  }
  return false;
}

function own(obj: Record<string, unknown>, key: string): boolean {
  return Object.hasOwn(obj, key);
}

export interface ValidatedReply {
  ok: true;
  spec: Spec;
  allowedMessages: ReadonlySet<string>;
}

export interface InvalidReply {
  ok: false;
  reason: string;
}

export type ReplyValidation = ValidatedReply | InvalidReply;

function invalid(reason: string): InvalidReply {
  return { ok: false, reason };
}

function validateReplyPayloadUnsafe(payload: unknown): ReplyValidation {
  let raw: unknown = payload;
  if (typeof raw === "string") {
    try {
      raw = JSON.parse(raw);
    } catch {
      return invalid("malformed JSON payload");
    }
  }
  if (!isPlainObject(raw)) return invalid("payload must be an object");
  if (hasForbiddenKey(raw)) return invalid("control-plane keys are not allowed");
  for (const key of Object.keys(raw)) {
    if (!ALLOWED_SPEC_KEYS.has(key)) return invalid(`unsupported spec key: ${key}`);
  }
  if (typeof raw.root !== "string" || !raw.root) return invalid("missing root");
  if (DANGEROUS_KEYS.has(raw.root)) return invalid("disallowed root key");
  if (!isPlainObject(raw.elements)) return invalid("missing elements");
  const elementEntries = Object.entries(raw.elements);
  if (elementEntries.length === 0 || elementEntries.length > MAX_ELEMENTS) {
    return invalid("invalid element count");
  }
  if (!own(raw.elements, raw.root)) return invalid("root element is missing");

  const allowedMessages = new Set<string>();
  const validatedElements = Object.create(null) as Record<string, UIElement>;
  const parentByChild = new Map<string, string>();

  for (const [key, candidate] of elementEntries) {
    if (DANGEROUS_KEYS.has(key)) return invalid("disallowed element key");
    if (!isPlainObject(candidate)) return invalid(`element ${key} must be an object`);
    for (const field of Object.keys(candidate)) {
      if (!ALLOWED_ELEMENT_KEYS.has(field)) {
        return invalid(`element ${key} has disallowed field ${field}`);
      }
    }
    const type = candidate.type;
    if (
      typeof type !== "string" ||
      DANGEROUS_KEYS.has(type) ||
      !own(componentSchemas as unknown as Record<string, unknown>, type)
    ) {
      return invalid(`unknown component type: ${String(type)}`);
    }
    const schemaForType = componentSchemas[type as ReplyComponentName];
    if (!schemaForType || typeof schemaForType.safeParse !== "function") {
      return invalid(`unknown component type: ${String(type)}`);
    }
    if (!isPlainObject(candidate.props)) return invalid(`element ${key} props must be an object`);
    const propsResult = schemaForType.safeParse(candidate.props);
    if (!propsResult.success) return invalid(`invalid props for ${type}`);

    let children: string[] | undefined;
    if (candidate.children !== undefined) {
      if (!Array.isArray(candidate.children)) return invalid(`element ${key} children must be an array`);
      if (candidate.children.length > MAX_ELEMENTS) return invalid(`element ${key} has too many children`);
      const seenChildren = new Set<string>();
      for (const child of candidate.children) {
        if (typeof child !== "string" || DANGEROUS_KEYS.has(child) || !own(raw.elements, child)) {
          return invalid(`element ${key} references a missing child`);
        }
        if (seenChildren.has(child)) return invalid(`element ${key} lists a duplicate child`);
        seenChildren.add(child);
        if (child === raw.root) return invalid("root cannot be a child");
        if (parentByChild.has(child)) return invalid("element has more than one parent");
        parentByChild.set(child, key);
      }
      children = candidate.children as string[];
    }

    let on: UIElement["on"];
    if (candidate.on !== undefined) {
      if (type !== "ActionButton") return invalid(`${type} cannot have action bindings`);
      if (!isPlainObject(candidate.on)) return invalid(`element ${key} on must be an object`);
      const events = Object.keys(candidate.on);
      if (events.length !== 1 || events[0] !== "press") {
        return invalid(`element ${key} may only bind press`);
      }
      const binding = candidate.on.press;
      if (!isPlainObject(binding)) return invalid(`element ${key} binding must be an object`);
      for (const bindingKey of Object.keys(binding)) {
        if (!ALLOWED_BINDING_KEYS.has(bindingKey)) {
          return invalid(`action binding has disallowed field ${bindingKey}`);
        }
      }
      if (binding.action !== REPLY_ACTION) {
        return invalid(`action ${String(binding.action)} is not allowed`);
      }
      if (!isPlainObject(binding.params)) return invalid("action params must be an object");
      const paramsResult = replyActionParamsSchema.safeParse(binding.params);
      if (!paramsResult.success) return invalid("invalid action params");
      if (!paramsResult.data.message.trim()) return invalid("empty action message");
      allowedMessages.add(paramsResult.data.message);
      on = { press: { action: REPLY_ACTION, params: { message: paramsResult.data.message } } };
    } else if (type === "ActionButton") {
      return invalid("ActionButton requires a REPLY_ACTION binding");
    }

    const element: UIElement = {
      type,
      props: propsResult.data as Record<string, unknown>,
      children: children ?? [],
    };
    if (on) element.on = on;
    validatedElements[key] = element;
  }

  // Require a real rooted tree: every non-root element has exactly one parent,
  // every element is reachable from the root, and nesting is depth-capped.
  for (const [key] of elementEntries) {
    if (key === raw.root) continue;
    if (!parentByChild.has(key)) return invalid("element is not reachable from the root");
  }
  const visited = new Set<string>();
  const stack: Array<{ key: string; depth: number }> = [{ key: raw.root, depth: 1 }];
  while (stack.length > 0) {
    const current = stack.pop();
    if (!current) break;
    if (current.depth > MAX_DEPTH) return invalid("element tree is too deep");
    if (visited.has(current.key)) return invalid("element tree contains a cycle");
    visited.add(current.key);
    const element = validatedElements[current.key];
    if (!element) return invalid("element tree is incomplete");
    const children = element.children ?? [];
    for (let index = children.length - 1; index >= 0; index -= 1) {
      const child = children[index];
      if (child !== undefined) stack.push({ key: child, depth: current.depth + 1 });
    }
  }
  if (visited.size !== elementEntries.length) {
    return invalid("element tree contains unreachable elements");
  }

  const spec: Spec = { root: raw.root, elements: validatedElements };
  const catalogResult = tinybotReplyCatalog.validate(spec);
  if (!catalogResult.success) return invalid("catalog validation failed");

  return { ok: true, spec, allowedMessages };
}

/**
 * Validates an untrusted json-render payload before it reaches the Renderer.
 * Any structural issue, unknown component, disallowed action, control-plane
 * key (watch/onSuccess/onError), non-tree or unexpected exception rejects the
 * whole payload so ReplyContent can fall back safely to plain prose.
 */
export function validateReplyPayload(payload: unknown): ReplyValidation {
  try {
    return validateReplyPayloadUnsafe(payload);
  } catch {
    return invalid("reply payload validation failed");
  }
}

export const SAMPLE_REPLY_SPEC: Spec = {
  root: "welcome-card",
  elements: {
    "welcome-card": {
      type: "Card",
      props: { title: "Interactive replies ready" },
      children: ["welcome-text", "welcome-action"],
    },
    "welcome-text": {
      type: "Text",
      props: { text: "Rendered with Vercel json-render inside the Card Studio PWA shell." },
      children: [],
    },
    "welcome-action": {
      type: "ActionButton",
      props: { label: "Continue", variant: "primary" },
      children: [],
      on: {
        press: {
          action: REPLY_ACTION,
          params: { message: "Continue" },
        },
      },
    },
  },
};
