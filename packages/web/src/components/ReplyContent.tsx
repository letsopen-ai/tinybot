import { Component, type ReactNode, useMemo } from "react";
import { JSONUIProvider, Renderer } from "@json-render/react";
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

/**
 * Renders a bot reply using the restricted json-render catalog when the
 * payload is valid; malformed or disallowed payloads fall back to plain prose.
 */
export function ReplyContent({ payload, prose, onReplyAction, onReplyClick }: ReplyContentProps) {
  const validation = useMemo(
    () => (payload === undefined ? null : validateReplyPayload(payload)),
    [payload],
  );

  const fallbackText =
    prose.trim().length > 0
      ? prose
      : "Interactive view unavailable — the card did not render. Ask me again and I will show it in plain text.";
  const fallback = <p className="replyProse">{fallbackText}</p>;

  if (!validation || !validation.ok) return fallback;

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

  return (
    <ReplyErrorBoundary fallback={fallback}>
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
