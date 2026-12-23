import { applySpecPatch, splitSpecText, type Spec, type UIElement } from "@json-render/core";
import { z } from "zod";
import { mcpSetupProviderSchema } from "./mcp-setup";

/**
 * The one reply catalog and validator shared by the cloud Bot DO and the web
 * client. Components are presentational only, except the strictly typed
 * ConnectorSecret setup card whose masked field writes directly from the
 * browser to the Hub; its secret never enters the spec. The sole action is
 * REPLY_ACTION, which becomes an ordinary user message after validation.
 */
export const REPLY_ACTION = "REPLY_ACTION" as const;

export const REPLY_COMPONENT_SCHEMAS = {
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
  ConnectorSecret: z
    .object({
      provider: mcpSetupProviderSchema,
    })
    .strict(),
} as const;

export type ReplyComponentName = keyof typeof REPLY_COMPONENT_SCHEMAS;

export const REPLY_ACTION_PARAMS_SCHEMA = z
  .object({ message: z.string().min(1).max(1500) })
  .strict();

/** Catalog description shared by the web registry and the server prompt. */
export const REPLY_CATALOG_COMPONENTS = {
  Card: {
    props: REPLY_COMPONENT_SCHEMAS.Card,
    description: "A Card Studio surface grouping presentational reply content.",
  },
  Stack: {
    props: REPLY_COMPONENT_SCHEMAS.Stack,
    description: "Vertical layout for reply content.",
  },
  Text: {
    props: REPLY_COMPONENT_SCHEMAS.Text,
    description: "A paragraph of prose inside a reply.",
  },
  Badge: {
    props: REPLY_COMPONENT_SCHEMAS.Badge,
    description: "A small status label.",
  },
  KeyValue: {
    props: REPLY_COMPONENT_SCHEMAS.KeyValue,
    description: "A labelled value row.",
  },
  List: {
    props: REPLY_COMPONENT_SCHEMAS.List,
    description: "A short list of text items.",
  },
  Divider: {
    props: REPLY_COMPONENT_SCHEMAS.Divider,
    description: "A visual separator.",
  },
  ActionButton: {
    props: REPLY_COMPONENT_SCHEMAS.ActionButton,
    description: "Sends a validated REPLY_ACTION message as an ordinary user message.",
  },
  ConnectorSecret: {
    props: REPLY_COMPONENT_SCHEMAS.ConnectorSecret,
    description:
      "A typed setup card for an allowlisted provider; its masked field saves a token directly to the Hub, never through chat.",
  },
} as const;

/** Labels that would impersonate an authority control. */
export const RESERVED_AUTHORITY_LABELS = new Set([
  "approve",
  "deny",
  "pause",
  "resume",
  "stop",
  "undo",
  "restore",
  "retry",
  "pin",
  "unpin",
  "reconnect",
  "receipt",
]);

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
      !own(REPLY_COMPONENT_SCHEMAS as unknown as Record<string, unknown>, type)
    ) {
      return invalid(`unknown component type: ${String(type)}`);
    }
    const schemaForType = REPLY_COMPONENT_SCHEMAS[type as ReplyComponentName];
    if (!schemaForType || typeof schemaForType.safeParse !== "function") {
      return invalid(`unknown component type: ${String(type)}`);
    }
    if (!isPlainObject(candidate.props)) return invalid(`element ${key} props must be an object`);
    const propsResult = schemaForType.safeParse(candidate.props);
    if (!propsResult.success) return invalid(`invalid props for ${type}`);
    const props = propsResult.data as Record<string, unknown>;
    if (type === "ActionButton") {
      const label = props.label;
      if (typeof label === "string" && RESERVED_AUTHORITY_LABELS.has(label.trim().toLowerCase())) {
        return invalid(`reserved authority label: ${label}`);
      }
    }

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
      const paramsResult = REPLY_ACTION_PARAMS_SCHEMA.safeParse(binding.params);
      if (!paramsResult.success) return invalid("invalid action params");
      if (!paramsResult.data.message.trim()) return invalid("empty action message");
      allowedMessages.add(paramsResult.data.message);
      on = { press: { action: REPLY_ACTION, params: { message: paramsResult.data.message } } };
    } else if (type === "ActionButton") {
      return invalid("ActionButton requires a REPLY_ACTION binding");
    }

    const element: UIElement = {
      type,
      props,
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

  return { ok: true, spec: { root: raw.root, elements: validatedElements }, allowedMessages };
}

/**
 * Validates an untrusted json-render payload. Any structural issue, unknown
 * component, disallowed action, control-plane key or non-tree rejects the
 * whole payload so the caller can fall back to prose.
 */
export function validateReplyPayload(payload: unknown): ReplyValidation {
  try {
    return validateReplyPayloadUnsafe(payload);
  } catch {
    return invalid("reply payload validation failed");
  }
}

export interface ParsedReply {
  valid: boolean;
  fenceCount: number;
  errors: string[];
  text: string;
  spec?: Spec;
  allowedMessages?: ReadonlySet<string>;
}

function stripSpecFences(text: string): string {
  let prose = text.replace(/```spec\b[\s\S]*?```/g, "");
  const unclosed = prose.indexOf("```spec");
  if (unclosed !== -1) prose = prose.slice(0, unclosed);
  return prose.replace(/\n{3,}/g, "\n\n").trim();
}

/**
 * Parse a model reply with at most one ```spec fence. A valid block is parsed,
 * validated against the catalog, and removed from the prose. Any failure
 * falls back to the prose around the block.
 */
export function parseReplyText(replyText: string): ParsedReply {
  const prose = stripSpecFences(replyText);
  const fenceCount = (replyText.match(/```spec\b/g) ?? []).length;
  if (fenceCount === 0) {
    return { valid: true, fenceCount, errors: [], text: replyText.trim() };
  }

  const errors: string[] = [];
  if (fenceCount > 1) errors.push(`multiple spec fences (${fenceCount})`);

  const { segments, invalid: invalidLines } = splitSpecText(replyText);
  if (invalidLines.length > 0) errors.push(`${invalidLines.length} invalid spec patch lines`);
  const patches = segments.filter((segment) => segment.type === "patch");
  if (patches.length === 0) errors.push("no JSON Patch lines inside the spec fence");

  const spec: Spec = { root: "", elements: {} };
  try {
    for (const segment of patches) {
      applySpecPatch(spec, segment.patch);
    }
  } catch (error) {
    errors.push(`spec patch failed: ${error instanceof Error ? error.message : String(error)}`);
  }

  if (errors.length === 0) {
    const validation = validateReplyPayload(spec);
    if (validation.ok) {
      return {
        valid: true,
        fenceCount,
        errors: [],
        text: prose,
        spec: validation.spec,
        allowedMessages: validation.allowedMessages,
      };
    }
    errors.push(validation.reason);
  }

  return { valid: false, fenceCount, errors, text: prose };
}

/** A small valid block used by tests and examples. */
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
