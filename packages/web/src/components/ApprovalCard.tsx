import { useState, type ReactNode } from "react";
import { stepHeadline, type ApiApproval, type ApiApprovalDecision } from "@tinybots/protocol";
import { Button } from "@/components/ui/button";
import { useAppState, useAppStore } from "@/lib/AppContext";
import { isWaitingApproval } from "@/lib/approvals";
import { deviceNoun } from "@/lib/passkey-label";
import { useApprovalWindow } from "@/lib/useApprovalWindow";
import { formatCountdown } from "@/lib/clipboard";
import { ChromeIcon } from "./Art";
import { StateMascot } from "./BotBits";
import { Icon } from "./Icon";

const PREVIEW_CHARS = 280;

export function prettyArguments(args: ApiApproval["arguments"]): string {
  try {
    return JSON.stringify(args ?? {}, null, 2);
  } catch {
    return "{}";
  }
}

/** "Allowed once, from this Mac", or the other device by its name. */
function withDecider(label: string, approval: ApiApproval, ownDeviceId?: string): string {
  const decider = approval.decidedBy;
  if (!decider) return label;
  const from = decider.deviceId === ownDeviceId ? `this ${deviceNoun()}` : decider.label;
  return `${label}, from ${from}`;
}

/** Says before the tap whether allowing will ask for the passkey. */
export function PasskeyLine({ hideWhenOpen = false }: { hideWhenOpen?: boolean }) {
  const state = useAppState();
  const { active, leftMs } = useApprovalWindow();
  if (state.requirePasskey === false) return null;
  if (hideWhenOpen && active) return null;
  return (
    <p className="approvalKey">
      <Icon name="lock" size={16} />
      <span>
        {active ? (
          leftMs !== null ? (
            <>
              No passkey needed on this {deviceNoun()} for{" "}
              <span className="approvalKeyTime">{formatCountdown(leftMs)}</span>
            </>
          ) : (
            <>No passkey needed on this {deviceNoun()}</>
          )
        ) : (
          "Needs your passkey"
        )}
      </span>
    </p>
  );
}

export function finalLabel(approval: ApiApproval, pending: boolean): string {
  // Bots change their own soul without asking now; older chats still show these.
  const soul = approval.kind === "soul";
  const step = approval.kind === "step";
  if (pending) return "Waiting for your decision";
  if (approval.status === "approved") {
    if (soul) return "Soul updated";
    if (step) {
      return approval.step?.result === "unused"
        ? "Allowed once — didn’t use it"
        : "Allowed once";
    }
    return approval.decision === "always_allow" ? "Always allowed" : "Allowed once";
  }
  if (approval.status === "denied") {
    if (soul) return "Kept current soul";
    return step ? "Not allowed" : "Denied";
  }
  if (approval.status === "expired") return "Expired after 24 hours";
  if (approval.closedReason === "before-passkeys") return "Allowed before passkeys, so it didn’t run";
  if (approval.closedReason === "passkey-reset") return "Passkeys were reset, so it didn’t run";
  if (approval.status === "cancelled") return "Cancelled";
  // The deadline has passed but the Hub has not recorded the expiry yet.
  return "Expired after 24 hours";
}

/**
 * The one place an owner answers an approval, used by the chat card and the
 * Deck's Inbox. Anything about how an answer is given belongs in here.
 */
export function ApprovalActions({
  approval,
  isDisabled = false,
  onAnswered,
  children,
}: {
  approval: ApiApproval;
  isDisabled?: boolean;
  /** Runs after the answer was sent, also when it did not go through. */
  onAnswered?: () => void;
  /** Extra buttons after the answers. */
  children?: ReactNode;
}) {
  const store = useAppStore();
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState("");
  const off = busy || isDisabled;

  async function decide(decision: ApiApprovalDecision): Promise<void> {
    if (off) return;
    setBusy(true);
    setProblem("");
    try {
      const failure = await store.decideApproval(approval.botId, approval.id, decision);
      if (failure) setProblem(failure);
      onAnswered?.();
    } finally {
      setBusy(false);
    }
  }

  const step = approval.kind === "step";
  return (
    <>
      <div className="approvalActions">
        <Button
          className="pill primary"
          onPress={() => void decide("allow_once")}
          isDisabled={off}
        >
          Allow once
        </Button>
        {step ? null : (
          <Button className="pill" onPress={() => void decide("always_allow")} isDisabled={off}>
            Always allow
          </Button>
        )}
        <Button className="pill" onPress={() => void decide("deny")} isDisabled={off}>
          {step ? "Don’t allow" : "Deny"}
        </Button>
        {children}
      </div>
      <PasskeyLine />
      {problem ? (
        <p className="approvalProblem" role="alert">
          {problem}
        </p>
      ) : null}
    </>
  );
}

export function ApprovalCard({ approval }: { approval: ApiApproval }) {
  const state = useAppState();
  const bot = state.bots.find((candidate) => candidate.id === approval.botId);
  const [expanded, setExpanded] = useState(false);
  const [open, setOpen] = useState(false);
  const text = prettyArguments(approval.arguments);
  const long = text.length > PREVIEW_CHARS;
  const shown = expanded || !long ? text : `${text.slice(0, PREVIEW_CHARS)}…`;
  const pending = isWaitingApproval(approval);
  const label = withDecider(
    finalLabel(approval, pending),
    approval,
    state.approvalDevice?.id,
  );
  const soul = approval.kind === "soul";
  const isStep = approval.kind === "step";
  const step = isStep && approval.step ? approval.step : null;
  const botName = bot?.name ?? "this bot";
  const headline = step
    ? stepHeadline(step.kind, step.machineName)
    : isStep
      ? "Step approval unavailable"
      : null;
  const cardLabel = soul
    ? `Soul update for ${botName}`
    : isStep && headline
      ? headline
      : `Approval for ${approval.connectorName} ${approval.toolName}`;

  function line(expandedState: boolean) {
    return (
      <button
        type="button"
        className="approvalLine"
        aria-expanded={expandedState}
        onClick={() => setOpen((value) => !value)}
      >
        <ChromeIcon name={soul ? "chat" : isStep ? "computers" : "connectors"} size={32} />
        <span className="grow">
          <b>
            {soul || isStep ? (
              cardLabel
            ) : (
              <>
                {approval.connectorName}
                {approval.connectorHost ? (
                  <span className="approvalHost"> · {approval.connectorHost}</span>
                ) : null}
                {` · ${approval.toolName}`}
              </>
            )}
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
        aria-label={cardLabel}
        data-approval-id={approval.id}
      >
        {line(false)}
      </section>
    );
  }

  return (
    <section
      className={`approvalCard${pending ? " pending" : " resolved open"}`}
      aria-label={cardLabel}
      data-approval-id={approval.id}
    >
      {pending ? (
        <div className="approvalHead">
          {bot ? (
            <StateMascot bot={bot} state="waiting" className="approvalActor" />
          ) : (
            <ChromeIcon name={soul ? "chat" : isStep ? "computers" : "connectors"} size={36} />
          )}
          <span className="grow">
            <small>{isStep && headline ? headline : "Approval needed"}</small>
            <b>
              {step ? (
                step.question
              ) : isStep ? (
                "This request could not be shown safely."
              ) : soul ? (
                cardLabel
              ) : (
                <>
                  {approval.connectorName}
                  {approval.connectorHost ? (
                    <span className="approvalHost"> · {approval.connectorHost}</span>
                  ) : null}
                  {` · ${approval.toolName}`}
                </>
              )}
            </b>
            {step ? <small className="approvalBotTag">Bot’s words</small> : null}
          </span>
        </div>
      ) : (
        line(true)
      )}
      {step ? (
        <div className="approvalArgsWrap">
          {pending ? null : (
            <>
              <p className="approvalStepQuestion">{step.question}</p>
              <small className="approvalBotTag">Bot’s words</small>
            </>
          )}
          {step.facts.length > 0 ? (
            <dl className="dkFacts">
              {step.facts.map((fact, index) => (
                <div
                  key={`${fact.label}-${index}`}
                  className={fact.value.length > 18 ? "isWide" : undefined}
                >
                  <dt>{fact.label}</dt>
                  <dd>{fact.value}</dd>
                </div>
              ))}
            </dl>
          ) : null}
          <p className="approvalTarget">
            Next step: <span>{step.target}</span>
          </p>
        </div>
      ) : isStep ? (
        <div className="approvalArgsWrap">
          <small className="approvalBotTag">Details unavailable</small>
          <p className="approvalStepQuestion">
            The details for this step could not be read. Deny it and ask the bot to try again.
          </p>
        </div>
      ) : (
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
      )}
      {pending ? <ApprovalActions approval={approval} /> : null}
      {pending ? null : (
        <div className={`approvalFinal ${approval.status}`} role="status">
          <Icon name={approval.status === "approved" ? "check" : "lock"} size={16} />
          <span>{label}</span>
        </div>
      )}
    </section>
  );
}
