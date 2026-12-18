import { Component, type ReactNode, useMemo } from "react";
import { JSONUIProvider, Renderer } from "@json-render/react";
import {
  REPLY_ACTION,
  tinybotReplyRegistry,
  validateReplyPayload,
} from "@/lib/json-render";

export interface ReplyContentProps {
  /** Untrusted presentational json-render payload from a bot reply. */
  payload?: unknown;
  /** Plain prose shown when there is no rich payload or it fails validation. */
  prose: string;
  /** Receives a validated REPLY_ACTION message to send as the user. */
  onReplyAction?: (message: string) => void;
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
export function ReplyContent({ payload, prose, onReplyAction }: ReplyContentProps) {
  const validation = useMemo(
    () => (payload === undefined ? null : validateReplyPayload(payload)),
    [payload],
  );

  const fallback = <p className="replyProse">{prose}</p>;

  if (!validation || !validation.ok) return fallback;

  const handlers = {
    [REPLY_ACTION]: (params: Record<string, unknown>) => {
      const message = typeof params.message === "string" ? params.message : "";
      if (validation.allowedMessages.has(message)) {
        onReplyAction?.(message);
      }
    },
  };

  return (
    <ReplyErrorBoundary fallback={fallback}>
      <div className="replyContent">
        <JSONUIProvider registry={tinybotReplyRegistry} handlers={handlers}>
          <Renderer spec={validation.spec} registry={tinybotReplyRegistry} />
        </JSONUIProvider>
      </div>
    </ReplyErrorBoundary>
  );
}
