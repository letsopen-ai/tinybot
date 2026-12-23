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
const MAX_REPAIR_NOTES = 32;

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
  /** True when safe structural repairs were applied before validation. */
  repaired?: boolean;
  /** Human-readable description of each structural repair for tests/debugging. */
  repairNotes?: readonly string[];
}

export interface InvalidReply {
  ok: false;
  reason: string;
}

export type ReplyValidation = ValidatedReply | InvalidReply;

function invalid(reason: string): InvalidReply {
  return { ok: false, reason };
}

interface SpecRepairResult {
  payload: Record<string, unknown>;
  notes: string[];
}

/**
 * Leniently repairs only safe tree-shape mistakes a model commonly makes:
 * child ids that point at elements it never added, duplicate child ids, and
 * elements it added without listing them in a parent's children array (those
 * are attached to the root near their declared neighbours when the root is a
 * Card or Stack that renders children). Everything else — unknown components,
 * disallowed props/actions, cycles, multiple parents, bad keys — is left for
 * the strict validator to reject.
 */
function repairSpecStructure(raw: Record<string, unknown>): SpecRepairResult | null {
  if (typeof raw.root !== "string" || !raw.root) return null;
  if (!isPlainObject(raw.elements)) return null;
  const root = raw.root;
  if (DANGEROUS_KEYS.has(root)) return null;
  const elementEntries = Object.entries(raw.elements);
  if (elementEntries.length === 0 || elementEntries.length > MAX_ELEMENTS) return null;
  if (!own(raw.elements, root)) return null;

  const elementIds = new Set<string>();
  const candidates: Array<[string, Record<string, unknown>]> = [];
  for (const [key, candidate] of elementEntries) {
    if (DANGEROUS_KEYS.has(key) || !isPlainObject(candidate)) return null;
    for (const field of Object.keys(candidate)) {
      if (!ALLOWED_ELEMENT_KEYS.has(field) || DANGEROUS_KEYS.has(field)) return null;
    }
    if (candidate.children !== undefined) {
      if (!Array.isArray(candidate.children)) return null;
      if (candidate.children.length > MAX_ELEMENTS) return null;
      for (const child of candidate.children) {
        if (typeof child !== "string") return null;
      }
    }
    elementIds.add(key);
    candidates.push([key, candidate]);
  }

  const notes: string[] = [];
  const addNote = (note: string): void => {
    if (notes.length < MAX_REPAIR_NOTES) notes.push(note);
  };
  const repairedElements = Object.create(null) as Record<string, Record<string, unknown>>;
  for (const [key, candidate] of candidates) {
    const copy = Object.create(null) as Record<string, unknown>;
    for (const [field, value] of Object.entries(candidate)) copy[field] = value;
    if (Array.isArray(candidate.children)) {
      const seen = new Set<string>();
      const children: string[] = [];
      for (const child of candidate.children as string[]) {
        if (!elementIds.has(child)) {
          addNote(`removed missing child "${child}" from "${key}"`);
          continue;
        }
        if (seen.has(child)) {
          addNote(`removed duplicate child "${child}" from "${key}"`);
          continue;
        }
        seen.add(child);
        children.push(child);
      }
      copy.children = children;
    }
    repairedElements[key] = copy;
  }

  const reachable = new Set<string>();
  const stack = [root];
  while (stack.length > 0) {
    const id = stack.pop()!;
    if (reachable.has(id)) continue;
    reachable.add(id);
    const children = repairedElements[id]?.children;
    if (Array.isArray(children)) {
      for (const child of children) {
        if (typeof child === "string") stack.push(child);
      }
    }
  }

  const parentCounts = new Map<string, number>();
  for (const element of Object.values(repairedElements)) {
    const children = element.children;
    if (!Array.isArray(children)) continue;
    for (const child of children) {
      if (typeof child === "string") {
        parentCounts.set(child, (parentCounts.get(child) ?? 0) + 1);
      }
    }
  }

  const elementOrder = elementEntries.map(([key]) => key);
  const orderIndex = new Map(elementOrder.map((key, index) => [key, index]));
  const orphanRoots = elementOrder.filter(
    (key) => !reachable.has(key) && !parentCounts.has(key),
  );
  const rootType = repairedElements[root]?.type;
  const rootRendersChildren = rootType === "Card" || rootType === "Stack";
  if (orphanRoots.length > 0 && rootRendersChildren) {
    const rootElement = repairedElements[root]!;
    const rootChildren = Array.isArray(rootElement.children)
      ? ([...rootElement.children] as string[])
      : [];
    for (const id of orphanRoots) {
      const index = orderIndex.get(id) ?? elementOrder.length;
      let insertAt = rootChildren.length;
      for (let previous = index - 1; previous >= 0; previous -= 1) {
        const candidate = elementOrder[previous]!;
        const at = rootChildren.lastIndexOf(candidate);
        if (at !== -1) {
          insertAt = at + 1;
          break;
        }
      }
      if (insertAt === rootChildren.length) {
        for (let next = index + 1; next < elementOrder.length; next += 1) {
          const candidate = elementOrder[next]!;
          const at = rootChildren.indexOf(candidate);
          if (at !== -1) {
            insertAt = at;
            break;
          }
        }
      }
      rootChildren.splice(Math.min(insertAt, rootChildren.length), 0, id);
      addNote(`attached unreachable element "${id}" to root "${root}"`);
    }
    rootElement.children = rootChildren;
  }

  return {
    payload: { root, elements: repairedElements },
    notes,
  };
}

function validateReplyPayloadUnsafe(
  payload: unknown,
  options: { repair?: boolean } = {},
): ReplyValidation {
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
  const initialElementEntries = Object.entries(raw.elements);
  if (initialElementEntries.length === 0 || initialElementEntries.length > MAX_ELEMENTS) {
    return invalid("invalid element count");
  }
  if (!own(raw.elements, raw.root)) return invalid("root element is missing");

  let specRaw: Record<string, unknown> = raw;
  let repairNotes: string[] = [];
  if (options.repair) {
    const repaired = repairSpecStructure(specRaw);
    if (repaired) {
      if (repaired.notes.length > 0) repairNotes = repaired.notes;
      specRaw = repaired.payload;
    }
  }
  const rootId = specRaw.root as string;
  const rawElements = specRaw.elements as Record<string, unknown>;
  const elementEntries = Object.entries(rawElements);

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
        if (typeof child !== "string" || DANGEROUS_KEYS.has(child) || !own(rawElements, child)) {
          return invalid(`element ${key} references a missing child`);
        }
        if (seenChildren.has(child)) return invalid(`element ${key} lists a duplicate child`);
        seenChildren.add(child);
        if (child === rootId) return invalid("root cannot be a child");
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
    if (key === rootId) continue;
    if (!parentByChild.has(key)) return invalid("element is not reachable from the root");
  }
  const visited = new Set<string>();
  const stack: Array<{ key: string; depth: number }> = [{ key: rootId, depth: 1 }];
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

  return {
    ok: true,
    spec: { root: rootId, elements: validatedElements },
    allowedMessages,
    ...(repairNotes.length > 0 ? { repaired: true, repairNotes } : {}),
  };
}

/**
 * Validates an untrusted json-render payload. Any structural issue, unknown
 * component, disallowed action, control-plane key or non-tree rejects the
 * whole payload so the caller can fall back to prose. With `repair: true`,
 * safe tree-shape mistakes (missing child ids, duplicate child ids, unreachable
 * elements) are repaired first and the final tree is still strictly validated.
 */
export function validateReplyPayload(
  payload: unknown,
  options: { repair?: boolean } = {},
): ReplyValidation {
  try {
    return validateReplyPayloadUnsafe(payload, options);
  } catch {
    return invalid("reply payload validation failed");
  }
}

export const INTERACTIVE_FALLBACK_TEXT =
  "Interactive view unavailable — the card did not render. Ask me again and I will show it in plain text.";

export interface ParsedReply {
  valid: boolean;
  fenceCount: number;
  errors: string[];
  text: string;
  spec?: Spec;
  allowedMessages?: ReadonlySet<string>;
  /** Raw inner text of the ```spec fence(s), kept for a visible fallback. */
  rawSpec?: string;
  repaired?: boolean;
  repairNotes?: readonly string[];
}

/** Raw inner text of every ```spec fence, including an unclosed final one. */
function extractSpecText(replyText: string): string | undefined {
  const blocks: string[] = [];
  const fence = /```spec\b/g;
  let match: RegExpExecArray | null;
  while ((match = fence.exec(replyText)) !== null) {
    const afterTag = match.index + match[0].length;
    const newline = replyText.indexOf("\n", afterTag);
    const start = newline === -1 ? afterTag : newline + 1;
    const close = replyText.indexOf("```", start);
    const end = close === -1 ? replyText.length : close;
    blocks.push(replyText.slice(start, end).trim());
    if (close === -1) break;
    fence.lastIndex = close + 3;
  }
  return blocks.length > 0 ? blocks.join("\n\n") : undefined;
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
  const rawSpec = extractSpecText(replyText);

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
    const validation = validateReplyPayload(spec, { repair: true });
    if (validation.ok) {
      return {
        valid: true,
        fenceCount,
        errors: [],
        text: prose,
        spec: validation.spec,
        allowedMessages: validation.allowedMessages,
        ...(rawSpec !== undefined ? { rawSpec } : {}),
        ...(validation.repaired
          ? { repaired: true, repairNotes: validation.repairNotes ?? [] }
          : {}),
      };
    }
    errors.push(validation.reason);
  }

  return {
    valid: false,
    fenceCount,
    errors,
    text: prose,
    ...(rawSpec !== undefined ? { rawSpec } : {}),
  };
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
