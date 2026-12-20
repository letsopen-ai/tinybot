import type { Spec } from "@json-render/core";
import { parseReplyText, validateReplyPayload } from "@tinybots/protocol";

export interface ValidatedReply {
  /** Prose safe to show even when the interactive block was rejected. */
  text: string;
  /** Present only when the whole block passed the shared catalog validator. */
  rich?: Spec;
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
  return {
    valid: parsed.valid,
    fenceCount: parsed.fenceCount,
    errors: parsed.errors,
    text: parsed.text,
    ...(parsed.spec ? { rich: parsed.spec } : {}),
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
