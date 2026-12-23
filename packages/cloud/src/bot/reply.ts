import type { Spec } from "@json-render/core";
import { parseReplyText, validateReplyPayload } from "@tinybots/protocol";

export interface ValidatedReply {
  /** Prose safe to show even when the interactive block was rejected. */
  text: string;
  /** Present when the block passed validation, after safe structural repair if needed. */
  rich?: Spec;
  /** Present when a ```spec block existed but could not be validated. */
  fallback?: { raw: string; reason?: string };
  /** True when safe tree-shape repairs (missing children, orphans) were applied. */
  repaired?: boolean;
}

export interface ReplyValidationResult extends ValidatedReply {
  valid: boolean;
  fenceCount: number;
  errors: string[];
}

/**
 * Validate a model reply with the shared protocol catalog and fall back to the
 * surrounding prose on any failure.
 */
export function validateReply(text: string): ReplyValidationResult {
  const parsed = parseReplyText(text);
  const fallback =
    !parsed.valid && parsed.rawSpec !== undefined
      ? {
          raw: parsed.rawSpec,
          reason: parsed.errors[0] ?? "The card spec could not be rendered.",
        }
      : undefined;
  return {
    valid: parsed.valid,
    fenceCount: parsed.fenceCount,
    errors: parsed.errors,
    text: parsed.text,
    ...(parsed.spec ? { rich: parsed.spec } : {}),
    ...(fallback ? { fallback } : {}),
    ...(parsed.repaired ? { repaired: true } : {}),
  };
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
  const validation = validateReplyPayload(storedSpec);
  if (!validation.ok || !Object.hasOwn(validation.spec.elements, elementId)) {
    return null;
  }
  const element = validation.spec.elements[elementId];
  if (!element || element.type !== "ActionButton" || !element.on) {
    return null;
  }
  const rawBinding = element.on.press;
  const binding = Array.isArray(rawBinding) ? rawBinding[0] : rawBinding;
  if (!binding || binding.action !== "REPLY_ACTION") {
    return null;
  }
  const message = binding.params?.message;
  if (typeof message !== "string" || !message.trim()) {
    return null;
  }
  if (!validation.allowedMessages.has(message)) {
    return null;
  }
  return { message: message.trim(), elementId };
}
