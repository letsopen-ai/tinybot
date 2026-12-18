import {
  applySpecPatch,
  splitSpecText,
  validateSpec,
  type Spec,
} from "@json-render/core";

/** Presentational catalog per tinyBot Opus Round 4 (addendum-2026-12-16). */
export const ALLOWED_CATALOG_TYPES = new Set([
  "ReplyStack",
  "TextBlock",
  "ReplyCard",
  "Itinerary",
  "OptionSelect",
  "SimpleForm",
  "ComparisonTable",
  "SuggestedReply",
]);

/** Authoritative controls that MUST NEVER appear in model-generated json-render specs. */
export const RESERVED_AUTHORITY_LABELS = new Set([
  "approve",
  "pause",
  "resume",
  "stop",
  "undo",
  "restore",
  "retry",
  "pin",
  "reconnect",
]);

export interface JsonRenderValidationResult {
  readonly valid: boolean;
  readonly fenceCount: number;
  readonly patchCount: number;
  readonly invalidLines: string[];
  readonly errors: string[];
  readonly spec?: Spec;
}

/**
 * Validates a model reply containing an inline ```spec json-render block
 * against both `@json-render/core` structural rules and tinyBot's Bot DO
 * security constraints (Opus Round 4: single fence, presentational catalog only,
 * no watch/onSuccess/onError chains, only REPLY_ACTION, no reserved authority labels).
 */
export function validateTinyBotJsonRenderReply(replyText: string): JsonRenderValidationResult {
  const errors: string[] = [];

  const fenceMatches = replyText.match(/```spec\b/g) ?? [];
  const fenceCount = fenceMatches.length;
  if (fenceCount === 0) {
    errors.push("No ```spec fence found in reply.");
    return { valid: false, fenceCount, patchCount: 0, invalidLines: [], errors };
  }
  if (fenceCount > 1) {
    errors.push(`Multiple \`\`\`spec fences found (${fenceCount}); tinyBot allows at most 1.`);
  }

  const { segments, invalid } = splitSpecText(replyText);
  if (invalid.length > 0) {
    errors.push(`Invalid spec patch lines: ${invalid.length}`);
  }

  const patches = segments.filter((s) => s.type === "patch");
  if (patches.length === 0) {
    errors.push("No valid JSON Patch lines found inside ```spec fence.");
    return { valid: false, fenceCount, patchCount: 0, invalidLines: invalid, errors };
  }

  const spec: Spec = { root: "", elements: {} };
  for (const seg of patches) {
    applySpecPatch(spec, seg.patch);
  }

  const coreCheck = validateSpec(spec);
  if (!coreCheck.valid) {
    for (const issue of coreCheck.issues) {
      errors.push(`json-render core: ${issue.message}`);
    }
  }

  const rootEl = spec.elements[spec.root];
  if (!rootEl || rootEl.type !== "ReplyStack") {
    errors.push(`Root element must be ReplyStack (got ${rootEl?.type ?? "missing"}).`);
  }

  for (const [id, el] of Object.entries(spec.elements)) {
    if (!ALLOWED_CATALOG_TYPES.has(el.type)) {
      errors.push(`Element "${id}" uses disallowed component type "${el.type}".`);
    }

    const rawEl = el as unknown as Record<string, unknown>;
    if ("watch" in rawEl && rawEl.watch !== undefined) {
      errors.push(`Element "${id}" contains forbidden "watch" trigger.`);
    }

    // Validate `on` action bindings: only REPLY_ACTION, no onSuccess / onError chains
    const onMap = rawEl.on as Record<string, unknown> | undefined;
    if (onMap && typeof onMap === "object") {
      for (const [eventName, binding] of Object.entries(onMap)) {
        const list = Array.isArray(binding) ? binding : [binding];
        for (const item of list) {
          if (!item || typeof item !== "object") continue;
          const b = item as Record<string, unknown>;
          if (b.action !== "REPLY_ACTION") {
            errors.push(
              `Element "${id}" event "${eventName}" uses disallowed action "${String(b.action)}" (only REPLY_ACTION allowed).`
            );
          }
          if ("onSuccess" in b && b.onSuccess !== undefined) {
            errors.push(`Element "${id}" event "${eventName}" contains forbidden "onSuccess" chain.`);
          }
          if ("onError" in b && b.onError !== undefined) {
            errors.push(`Element "${id}" event "${eventName}" contains forbidden "onError" chain.`);
          }
        }
      }
    }

    // Check reserved authoritative control labels in props
    const props = (el.props ?? {}) as Record<string, unknown>;
    for (const key of ["label", "title", "buttonLabel"]) {
      const val = props[key];
      if (typeof val === "string" && RESERVED_AUTHORITY_LABELS.has(val.trim().toLowerCase())) {
        errors.push(`Element "${id}" prop "${key}" uses reserved authoritative label "${val}".`);
      }
    }
  }

  return {
    valid: errors.length === 0,
    fenceCount,
    patchCount: patches.length,
    invalidLines: invalid,
    errors,
    spec,
  };
}
