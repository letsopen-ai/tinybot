import { useEffect, useRef, useState } from "react";

/**
 * Live view of the card JSON a bot is still writing. Collapsed by default; the
 * finished card replaces it, so the open state is never carried over.
 */
export function SpecPreview({ text, done }: { text: string; done: boolean }) {
  const [open, setOpen] = useState(false);
  const preRef = useRef<HTMLPreElement>(null);
  const followRef = useRef(true);
  const lines = text.split("\n").filter((line) => line.trim()).length;

  useEffect(() => {
    const element = preRef.current;
    if (element && followRef.current) element.scrollTop = element.scrollHeight;
  }, [open, text]);

  return (
    <div className="specPreview">
      <button
        type="button"
        className="specPreviewToggle"
        aria-expanded={open}
        onClick={() => {
          followRef.current = true;
          setOpen((value) => !value);
        }}
      >
        <span className={`specPreviewDot${done ? " done" : ""}`} aria-hidden="true" />
        <span>{done ? "Card ready — wrapping up" : "Drawing your card…"}</span>
        {/* Hidden from the polite live region so each new line is not announced. */}
        {!done && lines > 0 ? (
          <span className="specPreviewCount" aria-hidden="true">
            · {lines} {lines === 1 ? "line" : "lines"}
          </span>
        ) : null}
        <span className="specPreviewHint" aria-hidden="true">
          {open ? "Hide" : "Peek"}
        </span>
      </button>
      {open ? (
        <pre
          ref={preRef}
          className="specPreviewJson"
          aria-live="off"
          tabIndex={0}
          onScroll={(event) => {
            const element = event.currentTarget;
            followRef.current =
              element.scrollHeight - element.scrollTop - element.clientHeight <= 24;
          }}
        >
          {text}
        </pre>
      ) : null}
    </div>
  );
}
