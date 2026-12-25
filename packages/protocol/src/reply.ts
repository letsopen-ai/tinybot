import {
  applySpecPatch,
  parseSpecStreamLine,
  type Spec,
  type SpecStreamLine,
  type UIElement,
} from "@json-render/core";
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
  "approval",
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
  "watch",
]);

const FORBIDDEN_KEYS = new Set(["watch", "onSuccess", "onError"]);
const DANGEROUS_KEYS = new Set(["__proto__", "constructor", "prototype"]);
const ALLOWED_ELEMENT_KEYS = new Set(["type", "props", "children", "on"]);
const ALLOWED_BINDING_KEYS = new Set(["action", "params"]);
const ALLOWED_SPEC_KEYS = new Set(["root", "elements"]);
const MAX_ELEMENTS = 80;
const MAX_DEPTH = 12;
const MAX_REPAIR_NOTES = 32;
const MAX_PATCH_LINES = 160;
const MAX_PATCH_LINE_CHARS = 32_768;
const MAX_PATCH_PATH_CHARS = 256;
const MAX_PATCH_TOTAL_CHARS = MAX_PATCH_LINES * (MAX_PATCH_LINE_CHARS + 2);
const CONTAINER_COMPONENTS = new Set<string>(["Card", "Stack"]);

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
 * elements that were clearly forgotten (never referenced by any children list,
 * including earlier patch edits) when their intended Card/Stack container can
 * be inferred from their declared neighbours. Elements that were removed from
 * a parent on purpose or whose container is ambiguous are left for the strict
 * validator to reject. Unknown components, leaf children, disallowed
 * props/actions, cycles, multiple parents and bad keys are never repaired.
 */
function repairSpecStructure(
  raw: Record<string, unknown>,
  options: { previouslyListed?: ReadonlySet<string> } = {},
): SpecRepairResult | null {
  if (typeof raw.root !== "string" || !raw.root) return null;
  if (!isPlainObject(raw.elements)) return null;
  const root = raw.root;
  if (DANGEROUS_KEYS.has(root)) return null;
  const elementEntries = Object.entries(raw.elements);
  if (elementEntries.length === 0 || elementEntries.length > MAX_ELEMENTS) return null;
  if (!own(raw.elements, root)) return null;

  const elementIds = new Set<string>();
  const listedIds = new Set<string>(options.previouslyListed ?? []);
  const candidates: Array<[string, Record<string, unknown>]> = [];
  for (const [key, candidate] of elementEntries) {
    if (DANGEROUS_KEYS.has(key) || !isPlainObject(candidate)) return null;
    for (const field of Object.keys(candidate)) {
      if (!ALLOWED_ELEMENT_KEYS.has(field) || DANGEROUS_KEYS.has(field)) return null;
    }
    const candidateType = candidate.type;
    const isContainer =
      typeof candidateType === "string" && CONTAINER_COMPONENTS.has(candidateType);
    if (candidate.children !== undefined) {
      if (!Array.isArray(candidate.children)) return null;
      if (candidate.children.length > MAX_ELEMENTS) return null;
      if (!isContainer && candidate.children.length > 0) return null;
      for (const child of candidate.children) {
        if (typeof child !== "string") return null;
        listedIds.add(child);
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

  const parentOf = new Map<string, string>();
  const parentCounts = new Map<string, number>();
  for (const [key, element] of Object.entries(repairedElements)) {
    const children = element.children;
    if (!Array.isArray(children)) continue;
    for (const child of children) {
      if (typeof child !== "string" || child === root) continue;
      parentCounts.set(child, (parentCounts.get(child) ?? 0) + 1);
      if (!parentOf.has(child)) parentOf.set(child, key);
    }
  }

  const reachable = new Set<string>();
  const markReachable = (startId: string): void => {
    const stack = [startId];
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
  };
  markReachable(root);

  const elementOrder = elementEntries.map(([key]) => key);
  const orphanRoots = elementOrder.filter(
    (key) => !reachable.has(key) && !parentCounts.has(key),
  );
  if (orphanRoots.length === 0) {
    return { payload: { root, elements: repairedElements }, notes };
  }

  for (const id of orphanRoots) {
    // An element that was listed in any earlier patch was deliberately
    // unlinked or moved out of its parent; never resurrect it.
    if (listedIds.has(id)) return null;
    const index = elementOrder.indexOf(id);
    let previousId: string | undefined;
    for (let cursor = index - 1; cursor >= 0; cursor -= 1) {
      const candidate = elementOrder[cursor]!;
      if (reachable.has(candidate)) {
        previousId = candidate;
        break;
      }
    }
    let nextId: string | undefined;
    for (let cursor = index + 1; cursor < elementOrder.length; cursor += 1) {
      const candidate = elementOrder[cursor]!;
      if (reachable.has(candidate)) {
        nextId = candidate;
        break;
      }
    }
    const previousParent =
      previousId && previousId !== root ? parentOf.get(previousId) : undefined;
    const nextParent = nextId && nextId !== root ? parentOf.get(nextId) : undefined;
    let intendedParent: string | undefined;
    const previousType = previousId ? repairedElements[previousId]?.type : undefined;
    const previousIsContainer =
      typeof previousType === "string" && CONTAINER_COMPONENTS.has(previousType);
    if (
      previousIsContainer &&
      !(previousId && nextParent && previousId === nextParent)
    ) {
      // An orphan after a container could be its last child or a sibling
      // after the container; unless the next element identifies that
      // container, placement is ambiguous and must fall back.
      return null;
    }
    if (previousId && nextParent && previousId === nextParent && previousIsContainer) {
      // The previous element is the container that owns the next element, so
      // the orphan declared between them belongs at the start of that container.
      intendedParent = nextParent;
    } else if (previousParent && nextParent) {
      if (previousParent !== nextParent) return null;
      intendedParent = previousParent;
    } else if (previousParent) {
      // After a container itself the placement (inside vs after it) is
      // ambiguous; only rescue after a leaf sibling whose parent is known.
      if (previousIsContainer) return null;
      intendedParent = previousParent;
    } else if (nextParent) {
      intendedParent = nextParent;
    }
    if (!intendedParent) return null;
    const parentElement = repairedElements[intendedParent];
    const parentType = parentElement?.type;
    if (
      typeof parentType !== "string" ||
      !CONTAINER_COMPONENTS.has(parentType) ||
      !parentElement
    ) {
      return null;
    }
    const parentChildren = Array.isArray(parentElement.children)
      ? ([...parentElement.children] as string[])
      : [];
    let insertAt: number | null = null;
    if (previousId && parentOf.get(previousId) === intendedParent) {
      const at = parentChildren.lastIndexOf(previousId);
      if (at !== -1) insertAt = at + 1;
    }
    if (insertAt === null && nextId && parentOf.get(nextId) === intendedParent) {
      const at = parentChildren.indexOf(nextId);
      if (at !== -1) insertAt = at;
    }
    if (insertAt === null) return null;
    parentChildren.splice(insertAt, 0, id);
    parentElement.children = parentChildren;
    parentOf.set(id, intendedParent);
    markReachable(id);
    addNote(
      intendedParent === root
        ? `attached unreachable element "${id}" to root "${root}"`
        : `attached unreachable element "${id}" to container "${intendedParent}"`,
    );
  }

  return {
    payload: { root, elements: repairedElements },
    notes,
  };
}

export interface ReplyValidationOptions {
  repair?: boolean;
  /** Element ids that appeared in a children list in earlier patch operations. */
  previouslyListed?: ReadonlySet<string>;
}

function validateReplyPayloadUnsafe(
  payload: unknown,
  options: ReplyValidationOptions = {},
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
    const repaired = repairSpecStructure(specRaw, {
      ...(options.previouslyListed
        ? { previouslyListed: options.previouslyListed }
        : {}),
    });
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
    const isContainer = CONTAINER_COMPONENTS.has(type);
    if (key === rootId && !isContainer) {
      return invalid("root must be a Card or Stack");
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
      if (!isContainer && candidate.children.length > 0) {
        return invalid(`${type} is a leaf component and cannot have children`);
      }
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
  options: ReplyValidationOptions = {},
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

/** One real fenced ```spec block found in model reply text. */
export interface SpecFenceBlock {
  /** Inner text between the opening and closing fence lines (trimmed). */
  text: string;
  /** False for an opening fence that never closes before the end of the text. */
  closed: boolean;
  /** Offset of the opening fence line. */
  start: number;
  /** Offset just after the closing fence line, or the end of the text. */
  end: number;
}

interface LineSlice {
  start: number;
  end: number;
  content: string;
}

interface ActiveFence {
  char: "`" | "~";
  length: number;
  indent: number;
  spec: boolean;
  openStart: number;
  innerLines: string[];
}

interface OpeningFence {
  char: "`" | "~";
  length: number;
  indent: number;
  spec: boolean;
}

function lineSlices(text: string): LineSlice[] {
  const lines: LineSlice[] = [];
  let start = 0;
  while (start < text.length) {
    const newline = text.indexOf("\n", start);
    const end = newline === -1 ? text.length : newline + 1;
    const contentEnd = newline === -1 ? text.length : newline;
    lines.push({
      start,
      end,
      content: text.slice(start, contentEnd).replace(/\r$/, ""),
    });
    start = end;
  }
  return lines;
}

// Simplified documented fence rule:
// - a spec fence may be indented by any whitespace, but is never recognised
//   inside a blockquote (a leading `>` is not whitespace);
// - it closes only on a line holding just a matching fence of the same
//   character and at least the same length;
// - inside an open fence, strip nothing except the opening indentation.
const FENCE_OPEN = /^([ \t]*)(`{3,}|~{3,})(.*)$/;
const FENCE_CLOSE = /^[ \t]*(`{3,}|~{3,})[ \t]*$/;

function openingFence(content: string): OpeningFence | null {
  const match = FENCE_OPEN.exec(content);
  if (!match) return null;
  const indent = match[1] ?? "";
  const marker = match[2] ?? "";
  const rest = match[3] ?? "";
  const char = marker[0] as "`" | "~";
  // CommonMark forbids backticks in the info string of a backtick fence.
  if (char === "`" && rest.includes("`")) return null;
  return {
    char,
    length: marker.length,
    indent: indent.length,
    spec: char === "`" && rest.trim().toLowerCase() === "spec",
  };
}

function closesFence(content: string, fence: { char: "`" | "~"; length: number }): boolean {
  const match = FENCE_CLOSE.exec(content);
  if (!match) return false;
  const marker = match[1] ?? "";
  return marker[0] === fence.char && marker.length >= fence.length;
}

function stripOpeningIndent(content: string, indent: number): string {
  let index = 0;
  while (
    index < content.length &&
    index < indent &&
    (content[index] === " " || content[index] === "\t")
  ) {
    index += 1;
  }
  return content.slice(index);
}

/**
 * Find every real fenced ```spec block. Inline backticks, prose mentions such
 * as "```spec", fences with any other tag (` ``` `, ` ```json `), fences
 * inside a blockquote and fences nested inside another code block are not spec
 * fences. Every real spec block is reported independently.
 */
export function findSpecFences(text: string): SpecFenceBlock[] {
  const blocks: SpecFenceBlock[] = [];
  let active: ActiveFence | null = null;

  for (const line of lineSlices(text)) {
    if (active) {
      if (closesFence(line.content, active)) {
        if (active.spec) {
          blocks.push({
            text: active.innerLines.join("\n").trim(),
            closed: true,
            start: active.openStart,
            end: line.end,
          });
        }
        active = null;
        continue;
      }
      if (active.spec) {
        active.innerLines.push(stripOpeningIndent(line.content, active.indent));
      }
      continue;
    }
    const open = openingFence(line.content);
    if (!open) continue;
    active = {
      ...open,
      openStart: line.start,
      innerLines: [],
    };
  }
  if (active?.spec) {
    blocks.push({
      text: active.innerLines.join("\n").trim(),
      closed: false,
      start: active.openStart,
      end: text.length,
    });
  }
  return blocks;
}

function scanOpenFence(text: string): { char: "`" | "~"; length: number } | null {
  let active: { char: "`" | "~"; length: number } | null = null;
  for (const line of lineSlices(text)) {
    if (active) {
      if (closesFence(line.content, active)) active = null;
      continue;
    }
    const open = openingFence(line.content);
    if (open) active = { char: open.char, length: open.length };
  }
  return active;
}

function partialSpecFenceStart(text: string): number | null {
  let end = text.length;
  if (end > 0 && text[end - 1] === "\n") end -= 1;
  if (end > 0 && text[end - 1] === "\r") end -= 1;
  const lineStart = text.lastIndexOf("\n", Math.max(0, end - 1)) + 1;
  const line = text.slice(lineStart, end);
  // Only a line that could grow into an opening ```spec fence is held. A
  // candidate line that would close an already-open non-spec code block is
  // never held back.
  if (!/^[ \t]*`{1,}(?:s(?:p(?:e(?:c)?)?)?)?[ \t]*$/i.test(line)) {
    return null;
  }
  if (scanOpenFence(text.slice(0, lineStart)) !== null) return null;
  return lineStart;
}

export interface StreamingSpec {
  /** Raw inner text of the spec fence(s), untrimmed, capped. */
  text: string;
  /** True once every fence opened so far has closed. */
  done: boolean;
}

/** Upper bound on the live spec preview. The final parser has its own limits. */
export const MAX_STREAM_SPEC_CHARS = 64_000;

/**
 * Raw ```spec fence text for a reply that is still streaming, or null when no
 * fence has opened. As reply text grows, the returned text only grows: an
 * unfinished line that could still become the closing fence is held back.
 * Multiple fences are joined with a newline.
 */
export function extractStreamingSpec(text: string): StreamingSpec | null {
  const blocks: string[] = [];
  let done = true;
  let active: (OpeningFence & { inner: string }) | null = null;
  for (const line of lineSlices(text)) {
    const complete = text[line.end - 1] === "\n";
    if (active) {
      if (closesFence(line.content, active)) {
        if (active.spec) {
          blocks.push(active.inner);
          done = true;
        }
        active = null;
      } else if (active.spec && (complete || !/^[ \t]*`*$/.test(line.content))) {
        active.inner += stripOpeningIndent(line.content, active.indent) + (complete ? "\n" : "");
      }
      continue;
    }
    const open = openingFence(line.content);
    // An opening line without its newline could still turn into another tag.
    if (!open || !complete) continue;
    active = { ...open, inner: "" };
    if (open.spec) done = false;
  }
  if (active?.spec) blocks.push(active.inner);
  if (blocks.length === 0) return null;
  return { text: blocks.join("\n").slice(0, MAX_STREAM_SPEC_CHARS), done };
}

/**
 * Remove real ```spec fences from model reply text, leaving ordinary prose
 * (including other code fences and inline backticks) untouched. With
 * `holdPartialFence`, hold back only a trailing partial possible opening
 * ```spec line while a reply is still streaming.
 */
export function stripSpecFences(
  text: string,
  options: { holdPartialFence?: boolean } = {},
): string {
  const blocks = findSpecFences(text);
  let prose = text;
  for (let index = blocks.length - 1; index >= 0; index -= 1) {
    const block = blocks[index]!;
    // Keep a paragraph break where the block used to be so prose before and
    // after the card stays visually separated.
    prose = `${prose.slice(0, block.start)}\n${prose.slice(block.end)}`;
  }
  if (options.holdPartialFence) {
    const partialStart = partialSpecFenceStart(prose);
    if (partialStart !== null) prose = prose.slice(0, partialStart);
  }
  return prose.replace(/\r\n?/g, "\n").replace(/\n{3,}/g, "\n\n").trim();
}

function normalizeElementPatch(entry: SpecStreamLine): SpecStreamLine | null {
  if (!isPlainObject(entry)) return null;
  const record = entry as unknown as Record<string, unknown>;
  if (
    typeof record.path !== "string" ||
    !record.path.startsWith("/elements/") ||
    !isPlainObject(record.value)
  ) {
    return entry;
  }
  const misplaced = ["children", "on"].filter((key) => own(record, key));
  if (misplaced.length === 0) return entry;
  const value = { ...(record.value as Record<string, unknown>) };
  for (const key of misplaced) {
    if (own(value, key)) return null;
    value[key] = record[key];
  }
  const normalized = Object.create(null) as Record<string, unknown>;
  for (const [key, entryValue] of Object.entries(record)) {
    if (key === "children" || key === "on") continue;
    normalized[key] = key === "value" ? value : entryValue;
  }
  return normalized as unknown as SpecStreamLine;
}

type ParsedSpecPatchLine =
  | { patch: SpecStreamLine; repaired: boolean }
  | { error: string };

function parseSpecPatchLine(line: string): ParsedSpecPatchLine {
  let parsed = parseSpecStreamLine(line);
  let repaired = false;
  if (!parsed) {
    if (!line.startsWith("{") || !line.endsWith("}")) {
      return { error: "malformed JSON Patch line" };
    }
    // A common small-model mistake is one extra closing brace after a value
    // that already closed itself, often with `children` placed next to value.
    parsed = parseSpecStreamLine(line.slice(0, -1).trimEnd());
    if (!parsed) return { error: "malformed JSON Patch line" };
    repaired = true;
  }
  if (!isPlainObject(parsed)) return { error: "malformed JSON Patch line" };
  const raw = parsed as unknown as Record<string, unknown>;
  for (const key of Object.keys(raw)) {
    if (DANGEROUS_KEYS.has(key)) {
      return { error: `disallowed spec patch field: ${key}` };
    }
  }
  if (raw.op !== "add") {
    return { error: `unsupported spec patch op: ${String(raw.op)}` };
  }
  const normalized = normalizeElementPatch(parsed);
  if (!normalized || !isPlainObject(normalized)) {
    return { error: "disallowed element patch fields" };
  }
  const record = normalized as unknown as Record<string, unknown>;
  for (const key of Object.keys(record)) {
    if (key !== "op" && key !== "path" && key !== "value") {
      return { error: `unsupported spec patch field: ${key}` };
    }
  }
  if (typeof record.path !== "string" || !record.path) {
    return { error: "spec patch path must be a string" };
  }
  if (record.path.length > MAX_PATCH_PATH_CHARS) {
    return { error: `spec patch path too long (max ${MAX_PATCH_PATH_CHARS})` };
  }
  if (record.path === "/root") {
    if (typeof record.value !== "string" || !record.value) {
      return { error: "root patch value must be a non-empty element id" };
    }
    if (DANGEROUS_KEYS.has(record.value)) {
      return { error: `disallowed root key: ${record.value}` };
    }
  } else {
    const match = /^\/elements\/([^/]+)$/.exec(record.path);
    if (!match) {
      return { error: `unsupported spec patch path: ${record.path}` };
    }
    const id = match[1]!;
    if (DANGEROUS_KEYS.has(id)) {
      return { error: `disallowed element key: ${id}` };
    }
    if (!isPlainObject(record.value)) {
      return { error: "element patch value must be an object" };
    }
    if (hasForbiddenKey(record.value)) {
      return { error: "control-plane keys are not allowed" };
    }
  }
  return { patch: normalized, repaired };
}

interface ParsedSpecPatchLines {
  patches: SpecStreamLine[];
  invalidLines: string[];
  errors: string[];
  repairs: string[];
}

function parseSpecPatchLines(text: string): ParsedSpecPatchLines {
  if (text.length > MAX_PATCH_TOTAL_CHARS) {
    return {
      patches: [],
      invalidLines: [],
      errors: [`spec patch text too large (max ${MAX_PATCH_TOTAL_CHARS} characters)`],
      repairs: [],
    };
  }
  // Check line count and line sizes before parsing or applying any patch.
  // Blank lines count towards the line limit.
  let lineCount = 0;
  let cursor = 0;
  while (cursor < text.length) {
    const newline = text.indexOf("\n", cursor);
    const lineEnd = newline === -1 ? text.length : newline;
    let contentEnd = lineEnd;
    if (contentEnd > cursor && text.charCodeAt(contentEnd - 1) === 13) contentEnd -= 1;
    const length = contentEnd - cursor;
    if (length > MAX_PATCH_LINE_CHARS) {
      return {
        patches: [],
        invalidLines: [],
        errors: [`spec patch line too long (max ${MAX_PATCH_LINE_CHARS} characters)`],
        repairs: [],
      };
    }
    lineCount += 1;
    if (lineCount > MAX_PATCH_LINES) {
      return {
        patches: [],
        invalidLines: [],
        errors: [`too many spec patch lines (max ${MAX_PATCH_LINES})`],
        repairs: [],
      };
    }
    if (newline === -1) break;
    cursor = newline + 1;
  }

  const patches: SpecStreamLine[] = [];
  const invalidLines: string[] = [];
  const errors: string[] = [];
  const repairs: string[] = [];
  let lineNumber = 0;
  let elementPatchCount = 0;
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) continue;
    lineNumber += 1;
    const parsed = parseSpecPatchLine(line);
    if ("error" in parsed) {
      if (parsed.error === "malformed JSON Patch line") {
        invalidLines.push(rawLine);
      } else {
        errors.push(`line ${lineNumber}: ${parsed.error}`);
      }
      continue;
    }
    if (
      typeof (parsed.patch as { path?: unknown }).path === "string" &&
      (parsed.patch as { path: string }).path.startsWith("/elements/")
    ) {
      elementPatchCount += 1;
      if (elementPatchCount > MAX_ELEMENTS) {
        return {
          patches: [],
          invalidLines: [],
          errors: [`too many element patches (max ${MAX_ELEMENTS})`],
          repairs: [],
        };
      }
    }
    patches.push(parsed.patch);
    if (parsed.repaired) {
      repairs.push(
        `repaired malformed JSON Patch line for ${String(
          (parsed.patch as { path?: unknown }).path ?? "element",
        )}`,
      );
    }
  }
  return { patches, invalidLines, errors, repairs };
}

function collectPreviouslyListed(patches: readonly SpecStreamLine[]): Set<string> {
  const listed = new Set<string>();
  for (const patch of patches) {
    const value = (patch as unknown as { value?: unknown }).value;
    if (!isPlainObject(value) || !Array.isArray(value.children)) continue;
    for (const child of value.children) {
      if (typeof child === "string") listed.add(child);
    }
  }
  return listed;
}

/**
 * Parse a model reply with at most one real ```spec fence. Inside the fence
 * every non-blank line must be one JSON Patch `add` operation (json-render's
 * JSONL streaming format), bounded by line count, line size and path length.
 * A valid block is applied, validated against the catalog (with safe
 * structural repair), and removed from the prose. Any failure falls back to
 * the prose around the block while preserving the actual spec text for the
 * visible fallback panel.
 */
export function parseReplyText(replyText: string): ParsedReply {
  if (replyText.length > MAX_PATCH_TOTAL_CHARS) {
    return {
      valid: false,
      fenceCount: 0,
      errors: [`spec patch text too large (max ${MAX_PATCH_TOTAL_CHARS} characters)`],
      text: replyText.slice(0, MAX_PATCH_LINE_CHARS),
    };
  }
  const fences = findSpecFences(replyText);
  const fenceCount = fences.length;
  if (fenceCount === 0) {
    return { valid: true, fenceCount, errors: [], text: replyText.trim() };
  }
  const rawSpec = fences.map((fence) => fence.text).join("\n\n");
  const prose = stripSpecFences(replyText);

  const errors: string[] = [];
  if (fenceCount > 1) errors.push(`multiple spec fences (${fenceCount})`);

  if (fenceCount === 1) {
    const {
      patches,
      invalidLines,
      errors: patchErrors,
      repairs,
    } = parseSpecPatchLines(fences[0]!.text);
    if (invalidLines.length > 0) {
      errors.push(`${invalidLines.length} invalid spec patch lines`);
    }
    errors.push(...patchErrors);
    if (patches.length === 0 && invalidLines.length === 0 && patchErrors.length === 0) {
      errors.push("no JSON Patch lines inside the spec fence");
    }

    const spec: Spec = { root: "", elements: {} };
    if (errors.length === 0) {
      try {
        for (const patch of patches) {
          applySpecPatch(spec, patch);
        }
      } catch (error) {
        errors.push(`spec patch failed: ${error instanceof Error ? error.message : String(error)}`);
      }
    }

    if (errors.length === 0) {
      const previouslyListed = collectPreviouslyListed(patches);
      const validation = validateReplyPayload(spec, { repair: true, previouslyListed });
      if (validation.ok) {
        const repairNotes = [...repairs, ...(validation.repairNotes ?? [])];
        return {
          valid: true,
          fenceCount,
          errors: [],
          text: prose,
          spec: validation.spec,
          allowedMessages: validation.allowedMessages,
          rawSpec,
          ...(validation.repaired || repairs.length > 0
            ? { repaired: true, repairNotes }
            : {}),
        };
      }
      errors.push(validation.reason);
    }
  }

  return {
    valid: false,
    fenceCount,
    errors,
    text: prose,
    rawSpec,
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
