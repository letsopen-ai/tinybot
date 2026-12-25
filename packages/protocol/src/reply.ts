import {
  applySpecPatch,
  parseSpecStreamLine,
  type Spec,
  type SpecStreamLine,
  type UIElement,
} from "@json-render/core";
import { z } from "zod";
import {
  artifactFenceKind,
  parseArtifactFence,
  type ArtifactKind,
  type ReplyArtifact,
} from "./artifact";
import {
  CONTAINER_COMPONENTS,
  REPLY_COMPONENT_INFO,
  REPLY_COMPONENT_NAMES,
  REPLY_COMPONENT_SCHEMAS,
  type ReplyComponentName,
} from "./ui/catalog";
import { diffLines } from "./ui/diff";

/**
 * The one reply catalog and validator shared by the cloud Bot DO and the web
 * client. Components are presentational only, except the strictly typed
 * ConnectorSecret setup card whose masked field writes directly from the
 * browser to the Hub; its secret never enters the spec. The sole action is
 * REPLY_ACTION, which becomes an ordinary user message after validation.
 */
export const REPLY_ACTION = "REPLY_ACTION" as const;

export const REPLY_ACTION_PARAMS_SCHEMA = z
  .object({ message: z.string().min(1).max(1500) })
  .strict();

/** Catalog description shared by the web registry and the server prompt. */
export const REPLY_CATALOG_COMPONENTS = Object.fromEntries(
  REPLY_COMPONENT_NAMES.map((name) => [
    name,
    { props: REPLY_COMPONENT_SCHEMAS[name], description: REPLY_COMPONENT_INFO[name].description },
  ]),
) as {
  [Name in ReplyComponentName]: {
    props: (typeof REPLY_COMPONENT_SCHEMAS)[Name];
    description: string;
  };
};

/** Labels that would impersonate an authority control. */
export const RESERVED_AUTHORITY_LABELS = new Set([
  "approve",
  "approved",
  "approval",
  "approve now",
  "approve all",
  "approve once",
  "approve always",
  "always approve",
  "allow",
  "allow once",
  "allow always",
  "always allow",
  "allow all",
  "allow now",
  "allow access",
  "grant",
  "grant access",
  "grant permission",
  "authorize",
  "authorise",
  "deny",
  "reject",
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
  "批准",
  "批準",
  "同意",
  "允许",
  "允許",
  "拒绝",
  "拒絕",
  "授权",
  "授權",
  "允许一次",
  "始终允许",
  "总是允许",
  "允許一次",
  "始終允許",
  "總是允許",
]);

/** Cyrillic, Greek and Latin look-alikes, applied after NFKD and lower-casing. */
const HOMOGLYPHS: Readonly<Record<string, string>> = {
  а: "a", в: "b", с: "c", ԁ: "d", е: "e", һ: "h", н: "h", і: "i", ј: "j", к: "k",
  ӏ: "l", м: "m", о: "o", р: "p", ԛ: "q", ѕ: "s", т: "t", ѵ: "v", ԝ: "w", х: "x",
  у: "y", α: "a", ε: "e", ι: "i", κ: "k", ν: "v", ο: "o", ρ: "p", τ: "t", υ: "u",
  χ: "x", ɑ: "a", ɡ: "g", ı: "i", ȷ: "j",
};

/**
 * Comparison key for a button label: compatibility forms folded, invisible
 * characters, accents, emoji, punctuation and spaces removed, case and common
 * homoglyphs folded. Only used to compare against the reserved list.
 */
function authorityKey(label: string): string {
  const folded = label
    .normalize("NFKD")
    .replace(/[\p{Default_Ignorable_Code_Point}\p{M}]/gu, "")
    .toLowerCase();
  return Array.from(folded, (char) => HOMOGLYPHS[char] ?? char)
    .join("")
    .replace(/[^\p{L}\p{N}]/gu, "");
}

const RESERVED_AUTHORITY_KEYS: ReadonlySet<string> = new Set(
  Array.from(RESERVED_AUTHORITY_LABELS, authorityKey),
);

export function isReservedAuthorityLabel(label: string): boolean {
  return RESERVED_AUTHORITY_KEYS.has(authorityKey(label));
}

/** Shown in place of a presentational element whose props could not be read. */
export const UNAVAILABLE_ITEM_TEXT = "Part of this card couldn't be shown.";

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
/** Components that act or hold a credential field: never repaired or degraded. */
const STRICT_COMPONENTS = new Set<string>(["ActionButton", "ConnectorSecret", "Choices", "Form"]);
/** A dropped prop with one of these names would be a misplaced action binding. */
const ACTION_PROP_KEYS = new Set(["on", "action", "params"]);
const MAX_APPENDED_BRACES = 3;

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
  /** With `repair`, set false to keep element props strict. */
  degrade?: boolean;
}

type SalvagedProps =
  | { props: Record<string, unknown>; notes: string[] }
  | { unreadable: true }
  | { error: string };

interface SchemaIssue {
  code?: string;
  expected?: unknown;
  path: PropertyKey[];
  keys?: string[];
}

const NUMERIC_TEXT = /^\s*-?\d+(\.\d+)?\s*$/;

/**
 * Applies the safe fixes one schema issue allows, in place: numbers and booleans
 * become strings where text is expected, numeric text becomes a number where one
 * is expected, nulls and unknown nested keys are dropped. Returns null when the
 * issue hides a misplaced action binding.
 */
function fixIssue(
  props: Record<string, unknown>,
  issue: SchemaIssue,
  note: (text: string) => void,
): boolean | null {
  let parent: unknown = props;
  const path = issue.path as Array<string | number>;
  const walk = issue.code === "unrecognized_keys" ? path : path.slice(0, -1);
  for (const key of walk) {
    if (typeof parent !== "object" || parent === null) return false;
    parent = (parent as Record<string, unknown>)[key as string];
  }
  if (typeof parent !== "object" || parent === null) return false;
  const holder = parent as Record<string, unknown>;
  const where = path.join(".");
  if (issue.code === "unrecognized_keys") {
    for (const key of issue.keys ?? []) {
      if (ACTION_PROP_KEYS.has(key)) return null;
      delete holder[key];
      note(`dropped unknown prop "${where}.${key}"`);
    }
    return (issue.keys?.length ?? 0) > 0;
  }
  const last = path.at(-1) as string | undefined;
  if (last === undefined || !own(holder, last)) return false;
  const value = holder[last];
  if (value === null) {
    if (Array.isArray(holder)) holder[last] = "";
    else delete holder[last];
    note(`dropped empty value "${where}"`);
    return true;
  }
  const wantsNumber = issue.expected === "number" || issue.code === "invalid_value";
  if (wantsNumber && typeof value === "string" && NUMERIC_TEXT.test(value)) {
    holder[last] = Number(value);
    note(`read "${where}" as a number`);
    return true;
  }
  const wantsText = issue.expected === "string" || issue.code === "invalid_union";
  if (wantsText && ((typeof value === "number" && Number.isFinite(value)) || typeof value === "boolean")) {
    holder[last] = String(value);
    note(`read "${where}" as text`);
    return true;
  }
  return false;
}

/**
 * Forgiving prop reading for presentational components: unknown props are
 * dropped, scalar types are converted where safe, and a bad optional container
 * prop is removed. Length and count limits stay fatal.
 */
function salvageProps(type: ReplyComponentName, id: string, raw: unknown): SalvagedProps {
  const schemaForType = REPLY_COMPONENT_SCHEMAS[type];
  const shape = schemaForType.shape as Record<string, z.ZodType>;
  const isContainer = CONTAINER_COMPONENTS.has(type);
  const notes: string[] = [];
  const props: Record<string, unknown> = {};
  if (!isPlainObject(raw)) {
    if (!isContainer && type !== "Divider") return { unreadable: true };
    notes.push(`read missing props on "${id}" as empty`);
  } else {
    for (const [key, value] of Object.entries(raw)) {
      if (!own(shape, key)) {
        if (ACTION_PROP_KEYS.has(key)) return { error: `invalid props for ${type}` };
        notes.push(`dropped unknown prop "${key}" from "${id}"`);
        continue;
      }
      props[key] = structuredClone(value);
    }
  }
  const tooBig = (issues: SchemaIssue[]) => issues.some((issue) => issue.code === "too_big");
  let result = schemaForType.safeParse(props);
  // Each pass can only uncover one more layer of a nested value.
  for (let pass = 0; pass < 3 && !result.success; pass += 1) {
    const issues = result.error.issues as unknown as SchemaIssue[];
    if (tooBig(issues)) return { error: `invalid props for ${type}` };
    let changed = false;
    for (const issue of issues) {
      const fixed = fixIssue(props, issue, (text) => {
        if (notes.length < MAX_REPAIR_NOTES) notes.push(`${text} on "${id}"`);
      });
      if (fixed === null) return { error: `invalid props for ${type}` };
      changed ||= fixed;
    }
    if (!changed) break;
    result = schemaForType.safeParse(props);
  }
  if (!result.success && tooBig(result.error.issues as unknown as SchemaIssue[])) {
    return { error: `invalid props for ${type}` };
  }
  if (!result.success && isContainer) {
    for (const issue of result.error.issues) {
      const key = String(issue.path[0]);
      delete props[key];
      notes.push(`dropped unreadable prop "${key}" from "${id}"`);
    }
    result = schemaForType.safeParse(props);
  }
  if (!result.success) return isContainer ? { error: `invalid props for ${type}` } : { unreadable: true };
  return { props: result.data as Record<string, unknown>, notes };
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
  const degrade = options.repair === true && options.degrade !== false;
  let leafCount = 0;
  let unreadableCount = 0;
  const addNote = (note: string): void => {
    if (repairNotes.length < MAX_REPAIR_NOTES) repairNotes.push(note);
  };

  for (const [key, candidate] of elementEntries) {
    if (DANGEROUS_KEYS.has(key)) return invalid("disallowed element key");
    if (!isPlainObject(candidate)) return invalid(`element ${key} must be an object`);
    for (const field of Object.keys(candidate)) {
      if (!ALLOWED_ELEMENT_KEYS.has(field)) {
        return invalid(`element ${key} has disallowed field ${field}`);
      }
    }
    let type = candidate.type;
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
    let props: Record<string, unknown>;
    let unreadable = false;
    if (degrade && !STRICT_COMPONENTS.has(type)) {
      const salvaged = salvageProps(type as ReplyComponentName, key, candidate.props);
      if ("error" in salvaged) return invalid(salvaged.error);
      if ("unreadable" in salvaged) {
        unreadable = true;
        props = { text: UNAVAILABLE_ITEM_TEXT };
      } else {
        props = salvaged.props;
        salvaged.notes.forEach(addNote);
      }
    } else {
      if (!isPlainObject(candidate.props)) return invalid(`element ${key} props must be an object`);
      const propsResult = schemaForType.safeParse(candidate.props);
      if (!propsResult.success) {
        // A form's own rules say what to do instead, so keep that reason.
        const rule =
          type === "Form" ? propsResult.error.issues.find((issue) => issue.code === "custom") : null;
        return invalid(`invalid props for ${type}${rule ? `: ${rule.message}` : ""}`);
      }
      props = propsResult.data as Record<string, unknown>;
    }
    // Every label the owner can press.
    const pressable: unknown[] =
      type === "ActionButton"
        ? [props.label]
        : type === "Choices"
          ? (props as Props<"Choices">).options.map((option) => option.label)
          : type === "Form"
            ? [(props as Props<"Form">).submitLabel]
            : [];
    for (const label of pressable) {
      if (typeof label === "string" && isReservedAuthorityLabel(label)) {
        return invalid(`reserved authority label: ${label}`);
      }
    }
    if (type === "Choices") {
      for (const option of (props as Props<"Choices">).options) {
        allowedMessages.add(choiceMessage(option));
      }
    }
    if (!isContainer) leafCount += 1;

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

    if (unreadable) {
      unreadableCount += 1;
      addNote(`replaced unreadable ${type} "${key}" with a placeholder`);
      type = "Text";
    }
    const element: UIElement = {
      type: type as string,
      props,
      children: children ?? [],
    };
    if (on) element.on = on;
    validatedElements[key] = element;
  }

  if (unreadableCount > 0 && unreadableCount === leafCount) {
    return invalid("no readable content in the card");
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

/** What tapping one `Choices` option sends as the owner. */
export function choiceMessage(option: { label: string; message?: string | undefined }): string {
  return (option.message ?? option.label).trim();
}

export const INTERACTIVE_FALLBACK_TEXT = "Couldn't draw this card.";

/** One ordered piece of a bot reply. */
export type ReplyBlock =
  | { id: string; type: "text"; markdown: string }
  | { id: string; type: "ui"; spec: Spec; repaired?: boolean }
  | {
      id: string;
      type: "artifact";
      /** Key of the separately stored content; the block never carries it. */
      artifactId: string;
      title: string;
      kind: ArtifactKind;
      height?: number;
    }
  /** `source` is set when the block was an artifact, not a card. */
  | { id: string; type: "broken"; raw: string; reason: string; source?: "artifact" };

export const MAX_REPLY_BLOCKS = 6;
/** Stored raw text of one block that could not be rendered. */
export const MAX_BROKEN_RAW_CHARS = 64_000;

export interface ParsedReply {
  /** True when no fence had to be rejected. */
  valid: boolean;
  /** Real ```spec, ```artifact and ```mermaid fences. */
  fenceCount: number;
  errors: string[];
  /** Prose only, with every such fence removed. */
  text: string;
  blocks: ReplyBlock[];
  /** Content of the artifact blocks, to be stored separately. */
  artifacts: ReplyArtifact[];
  /** The first card that validated. */
  spec?: Spec;
  /** Messages any card in this reply may send. */
  allowedMessages?: ReadonlySet<string>;
  /** Raw inner text of the ```spec fence(s). */
  rawSpec?: string;
  repaired?: boolean;
  repairNotes?: readonly string[];
}

/** One real fenced block found in model reply text. */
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

interface ReplyFence extends SpecFenceBlock {
  /** Null for a ```spec fence. */
  artifact: ArtifactKind | null;
  info: string;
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
  artifact: ArtifactKind | null;
  info: string;
  openStart: number;
  innerLines: string[];
}

interface OpeningFence {
  char: "`" | "~";
  length: number;
  indent: number;
  spec: boolean;
  /** Set for ```artifact and ```mermaid. */
  artifact: ArtifactKind | null;
  info: string;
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
    artifact: char === "`" ? artifactFenceKind(rest) : null,
    info: rest,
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

/** Every real ```spec, ```artifact and ```mermaid fence, in order. */
function findReplyFences(text: string): ReplyFence[] {
  const blocks: ReplyFence[] = [];
  let active: ActiveFence | null = null;
  const push = (fence: ActiveFence, closed: boolean, end: number): void => {
    if (!fence.spec && !fence.artifact) return;
    blocks.push({
      text: fence.innerLines.join("\n").trim(),
      closed,
      start: fence.openStart,
      end,
      artifact: fence.artifact,
      info: fence.info,
    });
  };

  for (const line of lineSlices(text)) {
    if (active) {
      if (closesFence(line.content, active)) {
        push(active, true, line.end);
        active = null;
        continue;
      }
      if (active.spec || active.artifact) {
        active.innerLines.push(stripOpeningIndent(line.content, active.indent));
      }
      continue;
    }
    const open = openingFence(line.content);
    if (!open) continue;
    active = { ...open, openStart: line.start, innerLines: [] };
  }
  if (active) push(active, false, text.length);
  return blocks;
}

/**
 * Find every real fenced ```spec block. Inline backticks, prose mentions such
 * as "```spec", fences with any other tag (` ``` `, ` ```json `), fences
 * inside a blockquote and fences nested inside another code block are not spec
 * fences. Every real spec block is reported independently.
 */
export function findSpecFences(text: string): SpecFenceBlock[] {
  return findReplyFences(text)
    .filter((fence) => fence.artifact === null)
    .map(({ text: inner, closed, start, end }) => ({ text: inner, closed, start, end }));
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

const HIDDEN_FENCE_TAGS = ["spec", "artifact", "mermaid"];

function partialSpecFenceStart(text: string): number | null {
  let end = text.length;
  if (end > 0 && text[end - 1] === "\n") end -= 1;
  if (end > 0 && text[end - 1] === "\r") end -= 1;
  const lineStart = text.lastIndexOf("\n", Math.max(0, end - 1)) + 1;
  const line = text.slice(lineStart, end);
  // Only a line that could grow into an opening fence we hide is held. A
  // candidate line that would close an already-open other code block is
  // never held back.
  const tag = /^[ \t]*`+([a-z]*)[ \t]*$/i.exec(line)?.[1]?.toLowerCase();
  if (tag === undefined || !HIDDEN_FENCE_TAGS.some((hidden) => hidden.startsWith(tag))) {
    return null;
  }
  if (scanOpenFence(text.slice(0, lineStart)) !== null) return null;
  return lineStart;
}

export interface StreamingSpec {
  /**
   * Raw inner text of the spec fence(s), untrimmed, capped. Each fence starts
   * with a header line: `STREAM_FENCE_MARK` plus the number of prose characters
   * that come before it in the streamed (visible) text.
   */
  text: string;
  /** True once every fence opened so far has closed. */
  done: boolean;
}

/** Upper bound on the live spec preview. The final parser has its own limits. */
export const MAX_STREAM_SPEC_CHARS = 64_000;
/** Starts a fence header line. A JSON Patch line can never contain it raw. */
export const STREAM_FENCE_MARK = "\u001e";

/**
 * Raw ```spec fence text for a reply that is still streaming, or null when no
 * fence has opened. As reply text grows, the returned text only grows: an
 * unfinished line that could still become the closing fence is held back.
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
    if (open.spec) {
      done = false;
      // Measured in the prose the stream shows, artifact notes included.
      const proseBefore = stripSpecFences(text.slice(0, line.start), { artifactNotes: true }).length;
      active.inner = `${STREAM_FENCE_MARK}${proseBefore}\n`;
    }
  }
  if (active?.spec) blocks.push(active.inner);
  if (blocks.length === 0) return null;
  return { text: blocks.join("").slice(0, MAX_STREAM_SPEC_CHARS), done };
}

/** The preview text without its fence headers, for a "View source" panel. */
export function streamingSpecSource(text: string): string {
  return text
    .split(new RegExp(`${STREAM_FENCE_MARK}\\d*\n?`))
    .filter((part) => part.length > 0)
    .join("\n");
}

/** Element type of a listed child that has not arrived yet. Never a catalog type. */
export const STREAMING_PENDING_TYPE = "ReplyPending";

/**
 * One element checked on its own by the same rules as a finished card, or null
 * when it cannot be shown. Children are resolved by the caller.
 */
function streamingElement(raw: unknown): UIElement | null {
  if (!isPlainObject(raw)) return null;
  const result = validateReplyPayload(
    {
      root: "wrap",
      elements: {
        wrap: { type: "Card", props: {}, children: ["item", "filler"] },
        item: { ...raw, children: [] },
        // Lets an unreadable element degrade instead of failing "no content".
        filler: { type: "Divider", props: {}, children: [] },
      },
    },
    { repair: true },
  );
  return result.ok ? (result.spec.elements.item ?? null) : null;
}

/**
 * The tree that can be drawn from the complete lines of one unfinished fence.
 * Bad lines and elements are skipped; the final parser decides what is kept.
 */
function streamingSpecTree(body: string, closed: boolean): Spec {
  const complete = closed ? body : body.slice(0, body.lastIndexOf("\n") + 1);
  const draft: Spec = { root: "", elements: {} };
  for (const patch of parseSpecPatchLines(complete).patches) {
    try {
      applySpecPatch(draft, patch);
    } catch {
      // A patch that cannot apply is skipped.
    }
  }

  const elements = Object.create(null) as Record<string, UIElement>;
  const pending = (): UIElement => ({ type: STREAMING_PENDING_TYPE, props: {}, children: [] });
  const rootId = draft.root && !DANGEROUS_KEYS.has(draft.root) ? draft.root : "pending-root";
  const visit = (id: string, depth: number): boolean => {
    if (depth > MAX_DEPTH || DANGEROUS_KEYS.has(id) || own(elements, id)) return false;
    if (!own(draft.elements, id)) {
      if (closed) return false;
      elements[id] = pending();
      return true;
    }
    const raw = draft.elements[id] as unknown;
    const element = streamingElement(raw);
    if (!element) return false;
    elements[id] = element;
    const listed = isPlainObject(raw) ? raw.children : undefined;
    if (CONTAINER_COMPONENTS.has(element.type) && Array.isArray(listed)) {
      element.children = listed
        .slice(0, MAX_ELEMENTS)
        .filter(
          (child): child is string =>
            typeof child === "string" && child !== rootId && visit(child, depth + 1),
        );
    }
    return true;
  };

  const root = own(draft.elements, rootId) ? streamingElement(draft.elements[rootId]) : null;
  if (root) {
    visit(rootId, 1);
  } else {
    let childId = "pending-child";
    if (childId === rootId) childId = "pending-child-2";
    elements[rootId] = { type: "Card", props: {}, children: [childId] };
    elements[childId] = pending();
  }
  return { root: rootId, elements };
}

/**
 * The ordered blocks of a reply that is still streaming, with the same block
 * ids the finished reply will have. Cards here are for display only: nothing in
 * them may act until the server has stored the reply.
 */
export function parseStreamingReply(prose: string, spec: StreamingSpec): ReplyBlock[] {
  const header = new RegExp(`${STREAM_FENCE_MARK}(\\d+)\n`, "g");
  const marks = [...spec.text.matchAll(header)];
  const blocks: NewBlock[] = [];
  let cursor = 0;
  const addProse = (slice: string): void => {
    const markdown = tidyProse(slice);
    if (!markdown) return;
    const last = blocks.at(-1);
    if (last?.type === "text") last.markdown = `${last.markdown}\n\n${markdown}`;
    else blocks.push({ type: "text", markdown });
  };
  marks.forEach((mark, index) => {
    const offset = Math.max(cursor, Number(mark[1]));
    addProse(prose.slice(cursor, offset));
    cursor = offset;
    const next = marks[index + 1];
    const body = spec.text.slice(mark.index + mark[0].length, next?.index ?? spec.text.length);
    blocks.push({ type: "ui", spec: streamingSpecTree(body, next !== undefined || spec.done) });
  });
  addProse(prose.slice(cursor));
  return capBlocks(blocks);
}

/** What the live stream shows where an artifact is being written. */
export const ARTIFACT_STREAM_NOTES: Record<ArtifactKind, string> = {
  html: "*Making something interactive…*",
  mermaid: "*Drawing a diagram…*",
};

/**
 * Remove real ```spec, ```artifact and ```mermaid fences from model reply text,
 * leaving ordinary prose (including other code fences and inline backticks)
 * untouched. With `holdPartialFence`, hold back only a trailing partial
 * possible opening line while a reply is still streaming. `artifactNotes`
 * leaves a fixed line where each artifact is, so a long one is not silence.
 */
export function stripSpecFences(
  text: string,
  options: { holdPartialFence?: boolean; artifactNotes?: boolean } = {},
): string {
  const blocks = findReplyFences(text);
  let prose = text;
  if (options.holdPartialFence) {
    // Fences are cut from the end, so an earlier offset stays valid.
    const last = blocks.at(-1);
    const partialStart = !last || last.closed ? partialSpecFenceStart(prose) : null;
    if (partialStart !== null) prose = prose.slice(0, partialStart);
  }
  for (let index = blocks.length - 1; index >= 0; index -= 1) {
    const block = blocks[index]!;
    // An opening line without its newline could still turn into another tag.
    const settled = block.closed || text.slice(block.start).includes("\n");
    const note =
      options.artifactNotes && block.artifact && settled
        ? `\n${ARTIFACT_STREAM_NOTES[block.artifact]}\n`
        : "";
    // Keep a paragraph break where the block used to be so prose before and
    // after the card stays visually separated.
    prose = `${prose.slice(0, block.start)}\n${note}${prose.slice(block.end)}`;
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
  | { patch: SpecStreamLine; repaired: boolean; appendedBraces?: boolean }
  | { error: string };

/**
 * The most common broken line leaves "props" open, so "children" lands inside
 * it. Moves it back out, only on elements that cannot act: never on a button, a
 * secret card or anything carrying an action binding.
 */
function liftNestedChildren(value: Record<string, unknown>): Record<string, unknown> | null {
  const { type, props } = value;
  if (typeof type !== "string" || STRICT_COMPONENTS.has(type)) return null;
  if (own(value, "on") || own(value, "children") || !isPlainObject(props)) return null;
  if (Object.keys(props).some((key) => ACTION_PROP_KEYS.has(key))) return null;
  const { children, ...rest } = props;
  if (!Array.isArray(children) || !children.every((child) => typeof child === "string")) return null;
  return { ...value, props: rest, children };
}

/** True when a patch carries something that acts, so its line is never completed by guessing. */
function patchActs(patch: unknown): boolean {
  if (!isPlainObject(patch)) return true;
  const value = patch.value;
  if (!isPlainObject(value)) return false;
  const props = value.props;
  return (
    own(patch, "on") ||
    own(value, "on") ||
    (isPlainObject(props) && Object.keys(props).some((key) => ACTION_PROP_KEYS.has(key))) ||
    (typeof value.type === "string" && STRICT_COMPONENTS.has(value.type))
  );
}

function parseSpecPatchLine(line: string): ParsedSpecPatchLine {
  let parsed = parseSpecStreamLine(line);
  let repaired = false;
  let appendedBraces = false;
  if (!parsed && line.startsWith("{")) {
    // A common small-model mistake is one extra closing brace after a value
    // that already closed itself, often with `children` placed next to value.
    if (line.endsWith("}")) parsed = parseSpecStreamLine(line.slice(0, -1).trimEnd());
    // The other one is a missing closing brace or three.
    for (let count = 1; !parsed && count <= MAX_APPENDED_BRACES; count += 1) {
      parsed = parseSpecStreamLine(line + "}".repeat(count));
      if (parsed && patchActs(parsed)) return { error: "malformed JSON Patch line" };
      appendedBraces = parsed !== null;
    }
    repaired = parsed !== null;
  }
  if (!parsed) return { error: "malformed JSON Patch line" };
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
    const lifted = liftNestedChildren(record.value);
    if (lifted) {
      record.value = lifted;
      repaired = true;
    }
  }
  return { patch: normalized, repaired, ...(appendedBraces ? { appendedBraces } : {}) };
}

interface ParsedSpecPatchLines {
  patches: SpecStreamLine[];
  invalidLines: string[];
  errors: string[];
  repairs: string[];
  /** Lines accepted only after appending closing braces. */
  completedLines?: number;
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
  let completedLines = 0;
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
    if (parsed.appendedBraces) completedLines += 1;
    if (parsed.repaired) {
      repairs.push(
        `repaired malformed JSON Patch line for ${String(
          (parsed.patch as { path?: unknown }).path ?? "element",
        )}`,
      );
    }
  }
  return { patches, invalidLines, errors, repairs, completedLines };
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

type ParsedSpecBlock =
  | {
      ok: true;
      spec: Spec;
      allowedMessages: ReadonlySet<string>;
      repairNotes: string[];
      repaired: boolean;
    }
  | { ok: false; errors: string[] };

/**
 * One fence: every non-blank line must be one JSON Patch `add` operation
 * (json-render's JSONL format). The patches are applied and the tree is
 * validated against the catalog.
 */
function parseSpecBlock(fenceText: string): ParsedSpecBlock {
  const {
    patches,
    invalidLines,
    errors: patchErrors,
    repairs,
    completedLines = 0,
  } = parseSpecPatchLines(fenceText);
  const errors: string[] = [];
  if (invalidLines.length > 0) errors.push(`${invalidLines.length} invalid spec patch lines`);
  errors.push(...patchErrors);
  if (patches.length === 0 && errors.length === 0) {
    errors.push("no JSON Patch lines inside the spec fence");
  }
  if (errors.length > 0) return { ok: false, errors };

  const spec: Spec = { root: "", elements: {} };
  try {
    for (const patch of patches) applySpecPatch(spec, patch);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return { ok: false, errors: [`spec patch failed: ${message}`] };
  }
  const validation = validateReplyPayload(spec, {
    repair: true,
    previouslyListed: collectPreviouslyListed(patches),
    // A completed line is a guess, so the result has to be valid as it stands.
    degrade: completedLines === 0,
  });
  if (!validation.ok) {
    return {
      ok: false,
      errors: [completedLines > 0 ? `${completedLines} invalid spec patch lines` : validation.reason],
    };
  }
  return {
    ok: true,
    spec: validation.spec,
    allowedMessages: validation.allowedMessages,
    repairNotes: [...repairs, ...(validation.repairNotes ?? [])],
    repaired: validation.repaired === true || repairs.length > 0,
  };
}

function tidyProse(text: string): string {
  return text.replace(/\r\n?/g, "\n").replace(/\n{3,}/g, "\n\n").trim();
}

/** Readable plain text of a validated card, for search, previews and notifications. */
export function replySpecToText(spec: Spec): string {
  const lines: string[] = [];
  const visit = (id: string, depth: number): void => {
    const element = spec.elements[id];
    if (!element || depth > MAX_DEPTH) return;
    lines.push(...elementText(element));
    for (const child of element.children ?? []) visit(child, depth + 1);
  };
  visit(spec.root, 1);
  return lines.filter((line) => line.trim().length > 0).join("\n");
}

type Props<Name extends ReplyComponentName> = z.output<(typeof REPLY_COMPONENT_SCHEMAS)[Name]>;

const joined = (parts: ReadonlyArray<string | undefined>, separator: string): string =>
  parts.filter(Boolean).join(separator);

/** The lines one validated element contributes to the plain-text projection. */
function elementText(element: UIElement): string[] {
  const raw = (element.props ?? {}) as unknown;
  switch (element.type as ReplyComponentName) {
    case "Card":
      return [(raw as Props<"Card">).title ?? ""];
    case "Section": {
      const props = raw as Props<"Section">;
      return [props.title ?? "", props.subtitle ?? ""];
    }
    case "Text": {
      const { text } = raw as Props<"Text">;
      return text === UNAVAILABLE_ITEM_TEXT ? [] : [text];
    }
    case "Heading":
      return [(raw as Props<"Heading">).text];
    case "Callout": {
      const props = raw as Props<"Callout">;
      return [joined([props.title, props.text], ": ")];
    }
    case "Quote": {
      const props = raw as Props<"Quote">;
      return [joined([`“${props.text}”`, props.attribution], " — ")];
    }
    case "Code": {
      const props = raw as Props<"Code">;
      return [props.title ?? "", props.code];
    }
    case "Diff": {
      const props = raw as Props<"Diff">;
      const changes = diffLines(props)
        .map((line) => (line.kind === "add" ? "+" : line.kind === "remove" ? "-" : " ") + line.text);
      return [props.title ?? "", ...changes];
    }
    case "Badge":
      return [(raw as Props<"Badge">).label];
    case "KeyValue": {
      const props = raw as Props<"KeyValue">;
      return [`${props.label}: ${props.value}`];
    }
    case "KeyValues":
      return (raw as Props<"KeyValues">).items.map(
        (item) => `${item.label}: ${item.value}${item.hint ? ` (${item.hint})` : ""}`,
      );
    case "Metrics":
      return (raw as Props<"Metrics">).items.map(
        (item) => `${item.label}: ${item.value}${item.delta ? ` (${item.delta})` : ""}`,
      );
    case "Table": {
      const props = raw as Props<"Table">;
      return [
        props.caption ?? "",
        props.columns.join(" | "),
        ...props.rows.map((row) => row.join(" | ")),
      ];
    }
    case "Chart": {
      const props = raw as Props<"Chart">;
      const unit = props.unit ? ` ${props.unit}` : "";
      return [
        props.title ?? "",
        ...props.labels.map((label, index) => {
          const values = props.series.flatMap((series) => {
            const value = series.values[index];
            if (value === undefined) return [];
            return [`${props.series.length > 1 ? `${series.name} ` : ""}${value}${unit}`];
          });
          return `${label}: ${values.join(", ")}`;
        }),
      ];
    }
    case "Progress": {
      const props = raw as Props<"Progress">;
      return [joined([props.label, `${props.value} of ${props.max ?? 100}`], ": ")];
    }
    case "Steps":
      return (raw as Props<"Steps">).items.map(
        (item, index) =>
          `${index + 1}. ${joined([item.title, item.detail], " — ")}${
            item.status ? ` [${item.status}]` : ""
          }`,
      );
    case "Timeline":
      return (raw as Props<"Timeline">).items.map((item) =>
        joined([item.time, joined([item.title, item.detail], ": ")], " — "),
      );
    case "Checklist":
      return (raw as Props<"Checklist">).items.map(
        (item) => `[${item.checked ? "x" : " "}] ${item.label}`,
      );
    case "Tabs":
      return (raw as Props<"Tabs">).items.flatMap((item) => [
        item.label,
        item.text ?? "",
        ...(item.kv ?? []).map((row) => `${row.label}: ${row.value}`),
      ]);
    case "Accordion":
      return (raw as Props<"Accordion">).items.flatMap((item) => [item.title, item.content]);
    case "Links":
      return (raw as Props<"Links">).items.map(
        (item) => `${item.label}: ${item.url}${item.note ? ` (${item.note})` : ""}`,
      );
    case "List":
      return (raw as Props<"List">).items.map((item) => `- ${item}`);
    case "ActionButton":
      return [`[${(raw as Props<"ActionButton">).label}]`];
    case "ConnectorSecret":
      return ["Connector setup card"];
    case "Choices": {
      const props = raw as Props<"Choices">;
      return [
        props.title ?? "",
        ...props.options.map((option) => `- ${joined([option.label, option.description], " — ")}`),
      ];
    }
    case "Form": {
      const props = raw as Props<"Form">;
      return [
        props.title ?? "",
        props.description ?? "",
        `Form: ${props.fields.map((field) => field.label).join(", ")}`,
      ];
    }
    case "Stack":
    case "Grid":
    case "Divider":
      return [];
  }
  return [];
}

/** Plain-text projection of a whole reply. Blocks that could not be drawn add nothing. */
export function replyBlocksToText(blocks: readonly ReplyBlock[]): string {
  return blocks
    .map((block) =>
      block.type === "text"
        ? block.markdown
        : block.type === "ui"
          ? replySpecToText(block.spec)
          : block.type === "artifact"
            ? `[${block.kind === "mermaid" ? "Diagram" : "Interactive"}: ${block.title}]`
            : "",
    )
    .filter((part) => part.length > 0)
    .join("\n\n");
}

type NewBlock =
  | { type: "text"; markdown: string }
  | { type: "ui"; spec: Spec; repaired?: boolean }
  | { type: "artifact"; artifactId: string; title: string; kind: ArtifactKind; height?: number }
  | { type: "broken"; raw: string; reason: string; source?: "artifact" };

/** An artifact past the block cap stays readable as an ordinary code block. */
function artifactAsCode(
  block: { artifactId: string; title: string; kind: ArtifactKind },
  artifacts: readonly ReplyArtifact[],
): string {
  const content = artifacts.find((artifact) => artifact.id === block.artifactId)?.content ?? "";
  // Longer than any backtick run inside, so the content cannot close the block.
  const longest = Math.max(2, ...[...content.matchAll(/`+/g)].map((run) => run[0].length));
  const fence = "`".repeat(longest + 1);
  return `${block.title}:\n\n${fence}${block.kind}\n${content}\n${fence}`;
}

/** Past the block cap, the rest of the reply is kept as one plain text block. */
function capBlocks(
  blocks: NewBlock[],
  artifacts: readonly ReplyArtifact[] = [],
): ReplyBlock[] {
  let capped = blocks;
  if (blocks.length > MAX_REPLY_BLOCKS) {
    const rest = blocks
      .slice(MAX_REPLY_BLOCKS - 1)
      .map((block) =>
        block.type === "text"
          ? block.markdown
          : block.type === "ui"
            ? replySpecToText(block.spec)
            : block.type === "artifact"
              ? artifactAsCode(block, artifacts)
              : "(A card couldn't be shown.)",
      )
      .join("\n\n");
    capped = [...blocks.slice(0, MAX_REPLY_BLOCKS - 1), { type: "text", markdown: rest }];
  }
  return capped.map((block, index) => ({ id: `b${index + 1}`, ...block }));
}

/**
 * Split a model reply into ordered blocks. Every real fence is parsed
 * on its own, so a bad one never takes another card or the prose with it. Pass
 * one string per assistant turn: a fence left open in one turn then cannot
 * swallow the next.
 */
export function parseReplyText(
  reply: string | readonly string[],
  options: { newArtifactId?: () => string } = {},
): ParsedReply {
  const parts = typeof reply === "string" ? [reply] : reply;
  const total = parts.reduce((sum, part) => sum + part.length, 0);
  if (total > MAX_PATCH_TOTAL_CHARS) {
    const text = parts.join("\n\n").slice(0, MAX_PATCH_LINE_CHARS);
    return {
      valid: false,
      fenceCount: 0,
      errors: [`spec patch text too large (max ${MAX_PATCH_TOTAL_CHARS} characters)`],
      text,
      blocks: [{ id: "b1", type: "text", markdown: text }],
      artifacts: [],
    };
  }

  const blocks: NewBlock[] = [];
  const prose: string[] = [];
  const raw: string[] = [];
  const errors: string[] = [];
  const repairNotes: string[] = [];
  const allowedMessages = new Set<string>();
  const artifacts: ReplyArtifact[] = [];
  let spec: Spec | undefined;
  let repaired = false;
  let fenceCount = 0;

  const addProse = (slice: string): void => {
    const markdown = tidyProse(slice);
    if (!markdown) return;
    prose.push(markdown);
    const last = blocks.at(-1);
    if (last?.type === "text") last.markdown = `${last.markdown}\n\n${markdown}`;
    else blocks.push({ type: "text", markdown });
  };

  for (const part of parts) {
    let cursor = 0;
    for (const fence of findReplyFences(part)) {
      addProse(part.slice(cursor, fence.start));
      cursor = fence.end;
      fenceCount += 1;
      if (fence.artifact) {
        const made = parseArtifactFence(fence.info, fence.text);
        if (!made.ok) {
          errors.push(made.reason);
          blocks.push({
            type: "broken",
            raw: fence.text.slice(0, MAX_BROKEN_RAW_CHARS),
            reason: made.reason,
            source: "artifact",
          });
          continue;
        }
        const { kind, title, height, content } = made;
        const id = options.newArtifactId?.() ?? `artifact-${artifacts.length + 1}`;
        artifacts.push({ id, kind, title, content });
        blocks.push({
          type: "artifact",
          artifactId: id,
          title,
          kind,
          ...(height === undefined ? {} : { height }),
        });
        continue;
      }
      raw.push(fence.text);
      const parsed = parseSpecBlock(fence.text);
      if (!parsed.ok) {
        errors.push(...parsed.errors);
        blocks.push({
          type: "broken",
          raw: fence.text.slice(0, MAX_BROKEN_RAW_CHARS),
          reason: parsed.errors[0] ?? "The card spec could not be rendered.",
        });
        continue;
      }
      spec ??= parsed.spec;
      for (const message of parsed.allowedMessages) allowedMessages.add(message);
      repairNotes.push(...parsed.repairNotes);
      repaired ||= parsed.repaired;
      blocks.push({ type: "ui", spec: parsed.spec, ...(parsed.repaired ? { repaired: true } : {}) });
    }
    addProse(part.slice(cursor));
  }

  const capped = capBlocks(blocks, artifacts);
  const kept = new Set(
    capped.map((block) => (block.type === "artifact" ? block.artifactId : undefined)),
  );
  return {
    valid: errors.length === 0,
    fenceCount,
    errors,
    text: prose.join("\n\n"),
    blocks: capped,
    artifacts: artifacts.filter((artifact) => kept.has(artifact.id)),
    ...(spec ? { spec, allowedMessages } : {}),
    ...(raw.length > 0 ? { rawSpec: raw.join("\n\n") } : {}),
    ...(repaired ? { repaired: true, repairNotes } : {}),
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
