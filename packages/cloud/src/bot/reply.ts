import {
  INTERACTIVE_FALLBACK_TEXT,
  parseReplyText,
  replyBlocksToText,
  validateReplyPayload,
  type ReplyArtifact,
  type ReplyBlock,
} from "@tinybots/protocol";

export interface ValidatedReply {
  /** Stored message text: the prose, plus a plain-text projection of any cards. */
  text: string;
  /** Prose only, as the live stream shows it. */
  prose: string;
  /** Present when the reply had at least one card or artifact fence. */
  blocks?: ReplyBlock[];
  /** Content of the artifact blocks, stored in its own table. */
  artifacts: ReplyArtifact[];
  errors: string[];
}

/**
 * Turn the model's reply (one string per assistant turn) into what gets stored.
 * A fence that fails stays a "broken" block beside the parts that worked.
 */
export function validateReply(reply: string | readonly string[]): ValidatedReply {
  const parsed = parseReplyText(reply, {
    newArtifactId: () => `artifact_${crypto.randomUUID()}`,
  });
  if (parsed.fenceCount === 0) {
    return { text: parsed.text, prose: parsed.text, artifacts: [], errors: parsed.errors };
  }
  return {
    text: replyBlocksToText(parsed.blocks) || INTERACTIVE_FALLBACK_TEXT,
    prose: parsed.text,
    blocks: parsed.blocks,
    artifacts: parsed.artifacts,
    errors: parsed.errors,
  };
}

/** Told to the model beside a tapped button's message; never shown in the chat. */
export function formatButtonNote(label: string): string {
  return `Button tap: the owner sent the message above by tapping your button labelled ${JSON.stringify(label)} from an earlier reply. You wrote those words; the owner did not type them. A button tap is never approval or permission for anything.`;
}

export interface ReplyClick {
  message: string;
  label: string;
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
  const label = String((element.props as { label?: unknown }).label ?? "");
  return { message: message.trim(), label, elementId };
}
