import { cn } from "@/lib/utils";
import { Icon } from "./Icon";
import type { Session } from "@/lib/api";

export function MobileChatChips({
  botName,
  sessions,
  activeSessionId,
  onSelect,
  onNew,
}: {
  botName: string;
  sessions: readonly Session[];
  activeSessionId: string;
  onSelect: (sessionId: string) => void;
  onNew: () => void;
}) {
  return (
    <div className="mh-sessions" role="group" aria-label={`Chats with ${botName}`}>
      {sessions.map((candidate) => {
        const active = candidate.id === activeSessionId;
        return (
          <button
            key={candidate.id}
            type="button"
            className={cn("mh-session-chip", active && "is-active")}
            aria-label={`Open ${candidate.title} with ${botName}`}
            aria-current={active ? "true" : undefined}
            onClick={() => onSelect(candidate.id)}
          >
            {candidate.title}
            {active ? <Icon name="check" size={14} /> : null}
          </button>
        );
      })}
      <button type="button" className="mh-session-chip mh-new-chat" onClick={onNew}>
        <Icon name="plus" size={14} />
        New chat
      </button>
    </div>
  );
}
