import { useEffect, useRef, useState } from "react";
import { streamingSpecSource } from "@tinybots/protocol";

/**
 * Status line under a card a bot is still writing. The raw JSON stays behind a
 * collapsed "View source" toggle and goes away with the finished reply.
 */
export function SpecPreview({ text, done }: { text: string; done: boolean }) {
  const [open, setOpen] = useState(false);
  const preRef = useRef<HTMLPreElement>(null);
  const followRef = useRef(true);
  const source = streamingSpecSource(text);

  useEffect(() => {
    const element = preRef.current;
    if (element && followRef.current) element.scrollTop = element.scrollHeight;
  }, [open, text]);

  return (
    <div className="specPreview">
      <div className="specPreviewBar">
        <span className={`specPreviewDot${done ? " done" : ""}`} aria-hidden="true" />
        <span>{done ? "Card ready — wrapping up" : "Drawing your card…"}</span>
        <button
          type="button"
          className="specPreviewToggle"
          aria-expanded={open}
          onClick={() => {
            followRef.current = true;
            setOpen((value) => !value);
          }}
        >
          {open ? "Hide source" : "View source"}
        </button>
      </div>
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
          {source}
        </pre>
      ) : null}
    </div>
  );
}
