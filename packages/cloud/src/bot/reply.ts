import {
  applySpecPatch,
  splitSpecText,
  validateSpec,
  type Spec,
} from "@json-render/core";

/**
 * Presentational catalog accepted from the model. Authority controls
 * (approvals, pause/stop, receipts, undo) are rendered only from Bot DO / Hub
 * events, never from a reply.
 */
export const ALLOWED_CATALOG_TYPES = new Set([
  "ReplyStack",
  "TextBlock",
  "ReplyCard",
  "Itinerary",
  "OptionSelect",
  "SimpleForm",
  "ComparisonTable",
  "SuggestedReply",
  "Card",
  "KeyValue",
  "Badge",
  "Text",
  "ActionButton",
]);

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

const FORBIDDEN_KEYS = new Set(["__proto__", "prototype", "constructor"]);

export interface ValidatedReply {
  /** Prose safe to show even when the interactive block was rejected. */
  text: string;
  /** Present only when the whole block passed validation. */
  rich?: Spec;
}

export interface ReplyValidationResult extends ValidatedReply {
  valid: boolean;
  fenceCount: number;
  errors: string[];
}

function own(object: object, key: string): unknown {
  return Object.prototype.hasOwnProperty.call(object, key) ? (object as Record<string, unknown>)[key] : undefined;
}

function stripSpecFences(text: string): string {
  return text
    .replace(/```spec\b[\s\S]*?```/g, "")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

/**
 * Validate a model reply containing at most one ```spec block. Any failure
 * falls back to the prose around the block; it never throws.
 */
export function validateReply(text: string): ReplyValidationResult {
  const prose = stripSpecFences(text);
  const fenceCount = (text.match(/```spec\b/g) ?? []).length;
  if (fenceCount === 0) {
    return { valid: true, fenceCount, errors: [], text: text.trim() };
  }

  const errors: string[] = [];
  if (fenceCount > 1) {
    errors.push(`multiple spec fences (${fenceCount})`);
  }

  const { segments, invalid } = splitSpecText(text);
  if (invalid.length > 0) {
    errors.push(`${invalid.length} invalid spec patch lines`);
  }
  const patches = segments.filter((segment) => segment.type === "patch");
  if (patches.length === 0) {
    errors.push("no JSON Patch lines inside the spec fence");
  }

  const spec: Spec = { root: "", elements: {} };
  try {
    for (const segment of patches) {
      applySpecPatch(spec, segment.patch);
    }
  } catch (error) {
    errors.push(`spec patch failed: ${error instanceof Error ? error.message : String(error)}`);
  }

  if (errors.length === 0) {
    const core = validateSpec(spec);
    if (!core.valid) {
      for (const issue of core.issues) {
        errors.push(`json-render: ${issue.message}`);
      }
    }
  }

  const root = typeof spec.root === "string" ? own(spec.elements, spec.root) : undefined;
  if (!root || typeof root !== "object") {
    errors.push("root element is missing");
  } else if (own(root, "type") !== "ReplyStack") {
    errors.push(`root element must be ReplyStack (got ${String(own(root, "type"))})`);
  }

  for (const [id, rawElement] of Object.entries(spec.elements)) {
    if (FORBIDDEN_KEYS.has(id)) {
      errors.push(`element id "${id}" is not allowed`);
      continue;
    }
    if (!rawElement || typeof rawElement !== "object") {
      errors.push(`element "${id}" is not an object`);
      continue;
    }
    const element = rawElement as unknown as Record<string, unknown>;
    const type = own(element, "type");
    if (typeof type !== "string" || !ALLOWED_CATALOG_TYPES.has(type)) {
      errors.push(`element "${id}" uses disallowed type "${String(type)}"`);
    }

    if (own(element, "watch") !== undefined) {
      errors.push(`element "${id}" contains a forbidden watch`);
    }

    const on = own(element, "on");
    if (on !== undefined) {
      if (!on || typeof on !== "object" || Array.isArray(on)) {
        errors.push(`element "${id}" has a malformed action map`);
      } else {
        for (const [eventName, rawBinding] of Object.entries(on)) {
          const bindings = Array.isArray(rawBinding) ? rawBinding : [rawBinding];
          for (const binding of bindings) {
            if (!binding || typeof binding !== "object" || Array.isArray(binding)) {
              errors.push(`element "${id}" event "${eventName}" has a malformed binding`);
              continue;
            }
            if (own(binding, "action") !== "REPLY_ACTION") {
              errors.push(
                `element "${id}" event "${eventName}" uses disallowed action "${String(own(binding, "action"))}"`,
              );
            }
            if (own(binding, "onSuccess") !== undefined || own(binding, "onError") !== undefined) {
              errors.push(`element "${id}" event "${eventName}" contains an action chain`);
            }
          }
        }
      }
    }

    const props = own(element, "props");
    if (props !== undefined) {
      if (!props || typeof props !== "object" || Array.isArray(props)) {
        errors.push(`element "${id}" has malformed props`);
      } else {
        for (const key of ["label", "title", "buttonLabel"] as const) {
          const value = own(props, key);
          if (typeof value === "string" && RESERVED_AUTHORITY_LABELS.has(value.trim().toLowerCase())) {
            errors.push(`element "${id}" uses reserved authority label "${value}"`);
          }
        }
      }
    }
  }

  if (errors.length > 0) {
    return { valid: false, fenceCount, errors, text: prose };
  }
  return { valid: true, fenceCount, errors: [], text: prose, rich: spec };
}

export interface ReplyClick {
  message: string;
  elementId: string;
}

/**
 * Validate a click against the stored reply. Only a REPLY_ACTION on an
 * element that exists in the stored, already-validated spec may become input.
 */
export function validateReplyClick(storedSpec: unknown, elementId: string): ReplyClick | null {
  if (!storedSpec || typeof storedSpec !== "object" || FORBIDDEN_KEYS.has(elementId)) {
    return null;
  }
  const spec = storedSpec as Record<string, unknown>;
  const elements = own(spec, "elements");
  if (!elements || typeof elements !== "object" || Array.isArray(elements)) {
    return null;
  }
  const element = own(elements, elementId);
  if (!element || typeof element !== "object" || Array.isArray(element)) {
    return null;
  }
  const on = own(element, "on");
  if (!on || typeof on !== "object" || Array.isArray(on)) {
    return null;
  }
  const bindings: unknown[] = [];
  for (const value of Object.values(on)) {
    if (Array.isArray(value)) {
      bindings.push(...value);
    } else {
      bindings.push(value);
    }
  }
  for (const binding of bindings) {
    if (!binding || typeof binding !== "object" || Array.isArray(binding)) {
      continue;
    }
    if (own(binding, "action") !== "REPLY_ACTION") {
      continue;
    }
    const params = own(binding, "params");
    if (!params || typeof params !== "object" || Array.isArray(params)) {
      continue;
    }
    const message = own(params, "message");
    if (typeof message === "string" && message.trim().length > 0) {
      return { message: message.trim(), elementId };
    }
  }
  return null;
}
