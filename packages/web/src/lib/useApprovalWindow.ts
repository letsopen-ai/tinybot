import { useEffect, useState, useSyncExternalStore } from "react";
import { approvalWindowEndsAt, subscribeApprovalWindow } from "./approve";

/** Milliseconds this page can still approve without a passkey, every second. */
export function useApprovalWindowLeft(): number {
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
  return endsAt === null ? 0 : Math.max(0, endsAt - now);
}
