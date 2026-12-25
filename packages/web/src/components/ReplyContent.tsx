import { Component, type ReactNode, useMemo, useState } from "react";
import { JSONUIProvider, Renderer } from "@json-render/react";
import {
  INTERACTIVE_FALLBACK_TEXT,
  choiceMessage,
  formSummaryText,
  type FormValues,
  type ReplyBlock,
} from "@tinybots/protocol";
import type { FormSubmitResult, ReplyFormsContext } from "@/components/reply-ui/context";
import { ArtifactViewer, type ArtifactHost } from "@/components/ArtifactViewer";
import type { Spec, UIElement } from "@json-render/core";
import { Markdown } from "@/components/Markdown";
import {
  REPLY_ACTION,
  ReplyActionContext,
  tinybotsReplyRegistry,
  validateReplyPayload,
  type ReplyValidation,
} from "@/lib/json-render";

export interface ReplyContentProps {
  /** Untrusted presentational json-render payload from a bot reply. */
  payload?: unknown;
  /** Markdown prose shown with the card, or alone with a fallback. */
  prose: string;
  /** Raw spec text kept when a ```spec block could not be rendered. */
  fallback?: { raw?: string; reason?: string; source?: "artifact" };
  /** Receives a validated REPLY_ACTION message to send as the user. */
  onReplyAction?: (message: string) => void;
  /** Live path: receives the stored element id and its validated message. */
  onReplyClick?: (elementId: string, message: string, option?: number) => void;
  /** Live path for `Form`. Without it a submission is sent like a reply button. */
  forms?: ReplyFormsContext;
}

class ReplyErrorBoundary extends Component<
  { fallback: ReactNode; children: ReactNode },
  { failed: boolean }
> {
  override state = { failed: false };

  static getDerivedStateFromError(): { failed: boolean } {
    return { failed: true };
  }

  override render(): ReactNode {
    return this.state.failed ? this.props.fallback : this.props.children;
  }
}

/** Replies stored before the wording changed carry this as their text. */
const LEGACY_FALLBACK_TEXT =
  "Interactive view unavailable — the card did not render. Ask me again and I will show it in plain text.";

function isFallbackText(text: string): boolean {
  return text === INTERACTIVE_FALLBACK_TEXT || text === LEGACY_FALLBACK_TEXT;
}

function stringifyRaw(value: unknown): string | undefined {
  if (typeof value === "string") return value;
  try {
    return JSON.stringify(value, null, 2);
  } catch {
    return undefined;
  }
}

function ReplyFallback({
  prose,
  raw,
  reason,
  source,
}: {
  prose: string;
  raw?: string;
  reason?: string;
  /** Set when an interactive page or diagram failed, not a card. */
  source?: "artifact";
}) {
  const [showRaw, setShowRaw] = useState(false);
  const trimmed = prose.trim();
  const customProse = trimmed.length > 0 && !isFallbackText(trimmed);
  const hasRaw = raw !== undefined && raw.trim().length > 0;
  return (
    <div className="replyFallback">
      {customProse ? <Markdown text={trimmed} /> : null}
      <p className="replyFallbackTitle" role="status">
        {source === "artifact" ? "Couldn't show this artifact." : INTERACTIVE_FALLBACK_TEXT}
      </p>
      {reason ? <p className="replyFallbackReason">{reason}</p> : null}
      {hasRaw ? (
        <div className="replyFallbackRaw">
          <button
            type="button"
            className="replyFallbackToggle"
            aria-expanded={showRaw}
            onClick={() => setShowRaw((value) => !value)}
          >
            {showRaw ? "Hide" : "Show"} {source === "artifact" ? "source" : "raw JSON"}
          </button>
          {showRaw ? <pre className="replyFallbackJson">{raw}</pre> : null}
        </div>
      ) : null}
    </div>
  );
}

/** Whether an element draws a primary button. */
function isPrimaryButton(element: UIElement | undefined): boolean {
  if (element?.type === "ActionButton") return element.props?.variant !== "subtle";
  if (element?.type === "Choices") {
    return (element.props as { options?: Array<{ primary?: boolean }> }).options?.some(
      (option) => option.primary,
    ) === true;
  }
  return element?.type === "Form";
}

/** Primary button ids in the order they are drawn. */
function primaryButtons(spec: Spec): string[] {
  const found: string[] = [];
  const seen = new Set<string>();
  const visit = (id: string): void => {
    const element = spec.elements?.[id];
    if (!element || seen.has(id)) return;
    seen.add(id);
    if (isPrimaryButton(element)) found.push(id);
    if (Array.isArray(element.children)) element.children.forEach(visit);
  };
  visit(spec.root);
  return found;
}

/** The element with at most `keep` of its buttons primary (0 or 1). */
function demoted(element: UIElement, keep: boolean): UIElement {
  const props = element.props as Record<string, unknown>;
  if (element.type === "Choices") {
    let left = keep ? 1 : 0;
    const options = (props.options as Array<{ primary?: boolean }>).map((option) =>
      option.primary && left-- <= 0 ? { ...option, primary: false } : option,
    );
    return { ...element, props: { ...props, options } };
  }
  if (keep) return element;
  // `subtle` is not a Form prop models can set; it is only added here, to draw.
  return {
    ...element,
    props: { ...props, ...(element.type === "Form" ? { subtle: true } : { variant: "subtle" }) },
  };
}

/**
 * One primary button per reply, however many the model asked for: the rest are
 * drawn as subtle. Labels, messages and element ids are untouched.
 */
function demoteExtraPrimaries(spec: Spec, allowPrimary: boolean): Spec {
  const primaries = primaryButtons(spec);
  if (primaries.length === 0) return spec;
  const elements = { ...spec.elements };
  primaries.forEach((id, index) => {
    elements[id] = demoted(elements[id]!, allowPrimary && index === 0);
  });
  return { ...spec, elements };
}

/**
 * Renders a bot reply using the restricted json-render catalog when the
 * payload is valid after safe structural repair; malformed or disallowed
 * payloads show a visible fallback with the raw JSON instead of a silent gap.
 */
export function ReplyContent({
  payload,
  prose,
  fallback,
  onReplyAction,
  onReplyClick,
  forms,
  live,
  allowPrimary = true,
}: ReplyContentProps & {
  /** False when an earlier card of the same reply already has the primary button. */
  allowPrimary?: boolean;
  /** A card still being written: already checked element by element, and inert. */
  live?: boolean;
}) {
  const validation = useMemo<ReplyValidation | null>(() => {
    if (payload === undefined) return null;
    if (live) return { ok: true, spec: payload as Spec, allowedMessages: new Set<string>() };
    return validateReplyPayload(payload, { repair: true });
  }, [payload, live]);

  const rawFromPayload = payload === undefined ? undefined : stringifyRaw(payload);
  const fallbackNode = (
    <ReplyFallback
      prose={prose}
      raw={fallback?.raw ?? rawFromPayload}
      source={fallback?.source}
      reason={fallback?.reason ?? (validation && !validation.ok ? validation.reason : undefined)}
    />
  );

  if (!validation || !validation.ok) return fallbackNode;
  const spec = demoteExtraPrimaries(validation.spec, allowPrimary);

  const handlers = {
    [REPLY_ACTION]: (params: Record<string, unknown>) => {
      const message = typeof params.message === "string" ? params.message : "";
      if (validation.allowedMessages.has(message)) {
        onReplyAction?.(message);
      }
    },
  };

  const elementIds = new Map<object, string>();
  for (const [id, element] of Object.entries(spec.elements)) {
    elementIds.set(element, id);
  }
  const findElementId = (element: unknown): string | undefined => {
    if (!element || typeof element !== "object") return undefined;
    const known = elementIds.get(element);
    if (known) return known;
    const { type, props } = element as { type?: unknown; props?: unknown };
    const propsKey = JSON.stringify(props ?? null);
    return Object.entries(spec.elements).find(
      ([, stored]) =>
        (type === undefined || stored.type === type) &&
        JSON.stringify(stored.props ?? null) === propsKey,
    )?.[0];
  };
  const pressElement = (element: unknown, option?: number) => {
    const elementId = findElementId(element);
    if (!elementId) return;
    const stored = spec.elements[elementId];
    let message = "";
    if (stored?.type === "Choices") {
      const options = (stored.props as { options: Array<{ label: string; message?: string }> })
        .options;
      const chosen = option === undefined ? undefined : options[option];
      message = chosen ? choiceMessage(chosen) : "";
    } else {
      const rawBinding = stored?.on?.press;
      const binding = Array.isArray(rawBinding) ? rawBinding[0] : rawBinding;
      if (!binding || binding.action !== REPLY_ACTION) return;
      const value = (binding.params as { message?: unknown } | undefined)?.message;
      message = typeof value === "string" ? value : "";
    }
    if (!validation.allowedMessages.has(message)) return;
    if (!onReplyClick) onReplyAction?.(message);
    else if (option === undefined) onReplyClick(elementId, message);
    else onReplyClick(elementId, message, option);
  };
  const formsContext: ReplyFormsContext = forms ?? {
    answer: () => undefined,
    submit: async (elementId, values) => {
      const stored = spec.elements[elementId];
      if (stored?.type !== "Form" || !onReplyAction) {
        return { ok: false, message: "This form can't be sent from here." };
      }
      onReplyAction(formSummaryText(stored.props as Parameters<typeof formSummaryText>[0], values));
      return { ok: true };
    },
  };

  const errorFallback = (
    <ReplyFallback
      prose={prose}
      raw={fallback?.raw ?? stringifyRaw(validation.spec)}
      reason="The card renderer stopped unexpectedly."
    />
  );

  const lead = isFallbackText(prose.trim()) ? "" : prose.trim();

  return (
    <ReplyErrorBoundary fallback={errorFallback}>
      {lead ? <Markdown text={lead} /> : null}
      <ReplyActionContext.Provider
        value={{
          pressElement,
          elementId: findElementId,
          forms: formsContext,
          ...(live ? { live } : {}),
        }}
      >
        <div className="replyContent">
          <JSONUIProvider registry={tinybotsReplyRegistry} handlers={handlers}>
            <Renderer
              spec={spec}
              registry={tinybotsReplyRegistry}
              loading={live === true}
            />
          </JSONUIProvider>
        </div>
      </ReplyActionContext.Provider>
    </ReplyErrorBoundary>
  );
}

function isBlock(value: unknown): value is ReplyBlock {
  if (!value || typeof value !== "object") return false;
  const block = value as Record<string, unknown>;
  if (typeof block.id !== "string") return false;
  if (block.type === "text") return typeof block.markdown === "string";
  if (block.type === "ui") return typeof block.spec === "object" && block.spec !== null;
  if (block.type === "artifact") {
    return (
      typeof block.artifactId === "string" &&
      typeof block.title === "string" &&
      (block.kind === "html" || block.kind === "mermaid")
    );
  }
  return block.type === "broken" && typeof block.raw === "string" && typeof block.reason === "string";
}

/** The ordered prose, cards and artifacts of one reply. Each fails on its own. */
export function ReplyBlocks({
  blocks,
  artifactHost,
  onReplyAction,
  onReplyClick,
  forms,
  live,
}: {
  blocks: readonly unknown[];
  /** The bot these artifacts belong to. Without it only their titles show. */
  artifactHost?: ArtifactHost;
  /** The reply is still streaming; see `parseStreamingReply`. */
  live?: boolean;
  onReplyAction?: (message: string) => void;
  /** Live path: receives the stored block and element ids. */
  onReplyClick?: (blockId: string, elementId: string, message: string, option?: number) => void;
  /** Live path for `Form`, by stored block and element ids. */
  forms?: {
    answer: (blockId: string, elementId: string) => FormValues | undefined;
    submit: (
      blockId: string,
      elementId: string,
      values: FormValues,
      submissionId: string,
    ) => Promise<FormSubmitResult>;
  };
}) {
  const primaryBlock = blocks
    .filter(isBlock)
    .find((block) => block.type === "ui" && primaryButtons(block.spec).length > 0)?.id;
  return (
    <div className="replyBlocks">
      {blocks.filter(isBlock).map((block) => {
        if (block.type === "text") return <Markdown key={block.id} text={block.markdown} />;
        if (block.type === "artifact") {
          return artifactHost ? (
            <ArtifactViewer key={block.id} block={block} host={artifactHost} />
          ) : (
            <p key={block.id}>{block.title}</p>
          );
        }
        return (
          <ReplyContent
            key={block.id}
            allowPrimary={block.id === primaryBlock}
            {...(live ? { live } : {})}
            prose=""
            {...(block.type === "ui"
              ? { payload: block.spec }
              : { fallback: { raw: block.raw, reason: block.reason, source: block.source } })}
            {...(onReplyAction ? { onReplyAction } : {})}
            {...(onReplyClick
              ? {
                  onReplyClick: (elementId: string, message: string, option?: number) =>
                    option === undefined
                      ? onReplyClick(block.id, elementId, message)
                      : onReplyClick(block.id, elementId, message, option),
                }
              : {})}
            {...(forms
              ? {
                  forms: {
                    answer: (elementId: string) => forms.answer(block.id, elementId),
                    submit: (elementId: string, values: FormValues, submissionId: string) =>
                      forms.submit(block.id, elementId, values, submissionId),
                  },
                }
              : {})}
          />
        );
      })}
    </div>
  );
}
