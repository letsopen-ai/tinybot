import { Component, type ReactNode, useMemo, useState } from "react";
import { JSONUIProvider, Renderer } from "@json-render/react";
import { INTERACTIVE_FALLBACK_TEXT } from "@tinybots/protocol";
import {
  REPLY_ACTION,
  ReplyActionContext,
  tinybotsReplyRegistry,
  validateReplyPayload,
} from "@/lib/json-render";

export interface ReplyContentProps {
  /** Untrusted presentational json-render payload from a bot reply. */
  payload?: unknown;
  /** Plain prose shown when there is no rich payload or it fails validation. */
  prose: string;
  /** Raw spec text kept when a ```spec block could not be rendered. */
  fallback?: { raw?: string; reason?: string };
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
}: {
  prose: string;
  raw?: string;
  reason?: string;
}) {
  const [showRaw, setShowRaw] = useState(false);
  const trimmed = prose.trim();
  const defaultProse = trimmed === INTERACTIVE_FALLBACK_TEXT;
  const customProse = trimmed.length > 0 && !defaultProse;
  const hasRaw = raw !== undefined && raw.trim().length > 0;
  return (
    <div className="replyFallback">
      {customProse ? <p className="replyProse">{trimmed}</p> : null}
      <p className="replyFallbackTitle" role="status">
        {trimmed.length === 0 || defaultProse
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
            {showRaw ? "Hide raw JSON" : "Show raw JSON"}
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
}: ReplyContentProps) {
  const validation = useMemo(
    () => (payload === undefined ? null : validateReplyPayload(payload, { repair: true })),
    [payload],
  );

  const rawFromPayload = payload === undefined ? undefined : stringifyRaw(payload);
  const fallbackNode = (
    <ReplyFallback
      prose={prose}
      raw={fallback?.raw ?? rawFromPayload}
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

  return (
    <ReplyErrorBoundary fallback={errorFallback}>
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
