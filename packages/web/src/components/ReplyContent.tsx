import { Component, type ReactNode, useMemo, useState } from "react";
import { JSONUIProvider, Renderer } from "@json-render/react";
import { INTERACTIVE_FALLBACK_TEXT, type ReplyBlock } from "@tinybots/protocol";
import { ArtifactViewer, type ArtifactHost } from "@/components/ArtifactViewer";
import { Markdown } from "@/components/Markdown";
import {
  REPLY_ACTION,
  ReplyActionContext,
  tinybotsReplyRegistry,
  validateReplyPayload,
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
  onReplyClick?: (elementId: string, message: string) => void;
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
  inReply,
}: {
  prose: string;
  raw?: string;
  reason?: string;
  /** Set when an interactive page or diagram failed, not a card. */
  source?: "artifact";
  /** True when other blocks of the same reply carry the content. */
  inReply?: boolean;
}) {
  const [showRaw, setShowRaw] = useState(false);
  const trimmed = prose.trim();
  const defaultProse = trimmed === INTERACTIVE_FALLBACK_TEXT;
  const customProse = trimmed.length > 0 && !defaultProse;
  const hasRaw = raw !== undefined && raw.trim().length > 0;
  return (
    <div className="replyFallback">
      {customProse ? <Markdown text={trimmed} /> : null}
      <p className="replyFallbackTitle" role="status">
        {source === "artifact"
          ? "Couldn't show this artifact."
          : (trimmed.length === 0 && !inReply) || defaultProse
          ? "Interactive view unavailable — couldn't draw this card."
          : "Couldn't draw this card."}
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
  inReply,
}: ReplyContentProps & { inReply?: boolean }) {
  const validation = useMemo(
    () => (payload === undefined ? null : validateReplyPayload(payload, { repair: true })),
    [payload],
  );

  const rawFromPayload = payload === undefined ? undefined : stringifyRaw(payload);
  const fallbackNode = (
    <ReplyFallback
      prose={prose}
      {...(inReply ? { inReply } : {})}
      raw={fallback?.raw ?? rawFromPayload}
      source={fallback?.source}
      reason={fallback?.reason ?? (validation && !validation.ok ? validation.reason : undefined)}
    />
  );

  if (!validation || !validation.ok) return fallbackNode;

  const handlers = {
    [REPLY_ACTION]: (params: Record<string, unknown>) => {
      const message = typeof params.message === "string" ? params.message : "";
      if (validation.allowedMessages.has(message)) {
        onReplyAction?.(message);
      }
    },
  };

  const elementIds = new Map<object, string>();
  for (const [id, element] of Object.entries(validation.spec.elements)) {
    elementIds.set(element, id);
  }
  const pressElement = (element: unknown) => {
    if (!element || typeof element !== "object") return;
    let elementId = elementIds.get(element);
    if (!elementId) {
      const candidate = element as { props?: unknown };
      const propsKey = JSON.stringify(candidate.props ?? null);
      elementId = Object.entries(validation.spec.elements).find(
        ([, stored]) =>
          stored.type === "ActionButton" && JSON.stringify(stored.props ?? null) === propsKey,
      )?.[0];
    }
    if (!elementId) return;
    const stored = validation.spec.elements[elementId];
    const rawBinding = stored?.on?.press;
    const binding = Array.isArray(rawBinding) ? rawBinding[0] : rawBinding;
    if (!binding || binding.action !== REPLY_ACTION) return;
    const params = binding.params;
    const message =
      typeof params === "object" && params !== null && typeof (params as { message?: unknown }).message === "string"
        ? (params as { message: string }).message
        : "";
    if (!validation.allowedMessages.has(message)) return;
    if (onReplyClick) onReplyClick(elementId, message);
    else onReplyAction?.(message);
  };

  const errorFallback = (
    <ReplyFallback
      prose={prose}
      raw={fallback?.raw ?? stringifyRaw(validation.spec)}
      reason="The card renderer stopped unexpectedly."
    />
  );

  const lead = prose.trim() === INTERACTIVE_FALLBACK_TEXT ? "" : prose.trim();

  return (
    <ReplyErrorBoundary fallback={errorFallback}>
      {lead ? <Markdown text={lead} /> : null}
      <ReplyActionContext.Provider value={{ pressElement }}>
        <div className="replyContent">
          <JSONUIProvider registry={tinybotsReplyRegistry} handlers={handlers}>
            <Renderer spec={validation.spec} registry={tinybotsReplyRegistry} />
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
}: {
  blocks: readonly unknown[];
  /** The bot these artifacts belong to. Without it only their titles show. */
  artifactHost?: ArtifactHost;
  onReplyAction?: (message: string) => void;
  /** Live path: receives the stored block and element ids. */
  onReplyClick?: (blockId: string, elementId: string, message: string) => void;
}) {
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
            inReply={blocks.length > 1}
            prose=""
            {...(block.type === "ui"
              ? { payload: block.spec }
              : { fallback: { raw: block.raw, reason: block.reason, source: block.source } })}
            {...(onReplyAction ? { onReplyAction } : {})}
            {...(onReplyClick
              ? {
                  onReplyClick: (elementId: string, message: string) =>
                    onReplyClick(block.id, elementId, message),
                }
              : {})}
          />
        );
      })}
    </div>
  );
}
