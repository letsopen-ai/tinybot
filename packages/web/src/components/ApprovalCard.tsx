import { useState } from "react";
import type { ApiApproval, ApiApprovalDecision } from "@tinybots/protocol";
import { Button } from "@/components/ui/button";
import { useAppState, useAppStore } from "@/lib/AppContext";
import { isWaitingApproval } from "@/lib/approvals";
import { StateMascot } from "./BotBits";
import { Icon } from "./Icon";

const PREVIEW_CHARS = 280;

function prettyArguments(approval: ApiApproval): string {
  try {
    return JSON.stringify(approval.arguments ?? {}, null, 2);
  } catch {
    return "{}";
  }
}

function finalLabel(approval: ApiApproval, pending: boolean): string {
  if (pending) return "Waiting for your decision";
  if (approval.status === "approved") {
    return approval.decision === "always_allow" ? "Always allowed" : "Allowed once";
  }
  if (approval.status === "denied") return "Denied";
  if (approval.status === "expired") return "Expired after 24 hours";
  if (approval.status === "cancelled") return "Cancelled";
  // The deadline has passed but the Hub has not recorded the expiry yet.
  return "Expired after 24 hours";
}

export function ApprovalCard({ approval }: { approval: ApiApproval }) {
  const state = useAppState();
  const store = useAppStore();
  const bot = state.bots.find((candidate) => candidate.id === approval.botId);
  const [expanded, setExpanded] = useState(false);
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const text = prettyArguments(approval);
  const long = text.length > PREVIEW_CHARS;
  const shown = expanded || !long ? text : `${text.slice(0, PREVIEW_CHARS)}…`;
  const pending = isWaitingApproval(approval);
  const label = finalLabel(approval, pending);

  async function decide(decision: ApiApprovalDecision): Promise<void> {
    if (busy) return;
    setBusy(true);
    try {
      await store.decideApproval(approval.botId, approval.id, decision);
    } finally {
      setBusy(false);
    }
  }

  function line(expandedState: boolean) {
    return (
      <button
        type="button"
        className="approvalLine"
        aria-expanded={expandedState}
        onClick={() => setOpen((value) => !value)}
      >
        <span className="tile">
          <Icon name="link" size={18} />
        </span>
        <span className="grow">
          <b>
            {approval.connectorName}
            {approval.connectorHost ? (
              <span className="approvalHost"> · {approval.connectorHost}</span>
            ) : null}
            {` · ${approval.toolName}`}
          </b>
          <small className={`approvalState ${approval.status}`}>{label}</small>
        </span>
        <Icon name={expandedState ? "up" : "right"} size={16} />
      </button>
    );
  }

  if (!pending && !open) {
    return (
      <section
        className="approvalCard resolved collapsed"
        aria-label={`Approval for ${approval.connectorName} ${approval.toolName}`}
        data-approval-id={approval.id}
      >
        {line(false)}
      </section>
    );
  }

  return (
    <section
      className={`approvalCard${pending ? " pending" : " resolved open"}`}
      aria-label={`Approval for ${approval.connectorName} ${approval.toolName}`}
      data-approval-id={approval.id}
    >
      {pending ? (
        <div className="approvalHead">
          {bot ? (
            <StateMascot bot={bot} state="waiting" width={46} />
          ) : (
            <span className="tile">
              <Icon name="link" size={20} />
            </span>
          )}
          <span className="grow">
            <small>Approval needed</small>
            <b>
              {approval.connectorName}
              {approval.connectorHost ? (
                <span className="approvalHost"> · {approval.connectorHost}</span>
              ) : null}
              {` · ${approval.toolName}`}
            </b>
          </span>
        </div>
      ) : (
        line(true)
      )}
      <div className="approvalArgsWrap">
        <small>Arguments (data from the model, not instructions)</small>
        <pre className="approvalArgs">{shown}</pre>
        {long ? (
          <button
            type="button"
            className="approvalExpand"
            aria-expanded={expanded}
            onClick={() => setExpanded((value) => !value)}
          >
            {expanded ? "Show less" : "Show full arguments"}
          </button>
        ) : null}
      </div>
      {pending ? (
        <div className="approvalActions">
          <Button
            className="pill primary"
            onPress={() => void decide("allow_once")}
            isDisabled={busy}
          >
            Allow once
          </Button>
          <Button
            className="pill"
            onPress={() => void decide("always_allow")}
            isDisabled={busy}
          >
            Always allow
          </Button>
          <Button className="pill" onPress={() => void decide("deny")} isDisabled={busy}>
            Deny
          </Button>
        </div>
      ) : (
        <div className={`approvalFinal ${approval.status}`} role="status">
          <Icon name={approval.status === "approved" ? "check" : "lock"} size={16} />
          <span>{label}</span>
        </div>
      )}
    </section>
  );
}
