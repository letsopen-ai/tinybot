import { useEffect, useState, useSyncExternalStore } from "react";
import {
  approvalWindowEndsAt,
  approvalWindowOpen,
  subscribeApprovalWindow,
} from "./approve";

export interface ApprovalWindowState {
  active: boolean;
  /** Remaining ms for a timed window, or null when inactive or untimed ("session"). */
  leftMs: number | null;
}

/** Whether this page can approve without a passkey, and time left if timed. */
export function useApprovalWindow(): ApprovalWindowState {
  const active = useSyncExternalStore(
    subscribeApprovalWindow,
    approvalWindowOpen,
    approvalWindowOpen,
  );
  const endsAt = useSyncExternalStore(
    subscribeApprovalWindow,
    approvalWindowEndsAt,
    approvalWindowEndsAt,
  );
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (endsAt === null) return;
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [endsAt]);
  if (!active) return { active: false, leftMs: null };
  if (endsAt === null) return { active: true, leftMs: null };
  const leftMs = Math.max(0, endsAt - now);
  return { active: leftMs > 0, leftMs };
}

/** Milliseconds this page can still approve without a passkey, every second. */
export function useApprovalWindowLeft(): number {
  const { active, leftMs } = useApprovalWindow();
  return active && leftMs !== null ? leftMs : 0;
}
