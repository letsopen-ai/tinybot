import { useEffect, useRef, useState } from "react";
import { copyText } from "@/lib/clipboard";
import { cn } from "@/lib/utils";
import { Icon } from "./Icon";

export interface CopyButtonProps {
  /** Text written to the clipboard (already normalized for display spacing). */
  text: string;
  /** Stable accessible name, for example "Copy pairing code". */
  label: string;
  /** Optional visible label before copying. Defaults to "Copy". */
  copyLabel?: string;
  copiedLabel?: string;
  iconOnly?: boolean;
  className?: string;
}

/** Copy control with brief "Copied"/check feedback and clipboard fallback. */
export function CopyButton({
  text,
  label,
  copyLabel = "Copy",
  copiedLabel = "Copied",
  iconOnly = false,
  className,
}: CopyButtonProps) {
  const [copied, setCopied] = useState(false);
  const timer = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (timer.current !== null) window.clearTimeout(timer.current);
    };
  }, []);

  async function copy(): Promise<void> {
    const ok = await copyText(text);
    if (!ok) return;
    setCopied(true);
    if (timer.current !== null) window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => {
      timer.current = null;
      setCopied(false);
    }, 1800);
  }

  const icon = <Icon name={copied ? "check" : "copy"} size={16} />;
  return (
    <button
      type="button"
      className={cn("copyButton", copied && "copied", className)}
      aria-label={label}
      onClick={() => void copy()}
    >
      {icon}
      {iconOnly ? (
        <span className="srOnly" aria-live="polite">
          {copied ? copiedLabel : ""}
        </span>
      ) : (
        <span aria-live="polite">{copied ? copiedLabel : copyLabel}</span>
      )}
    </button>
  );
}
