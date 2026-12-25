import { useEffect, useRef, useState } from "react";
import { diffLines, type REPLY_COMPONENT_SCHEMAS } from "@tinybots/protocol";
import type { z } from "zod";
import { InlineMarkdown } from "@/components/Markdown";
import { copyText } from "@/lib/clipboard";

export type ReplyProps<Name extends keyof typeof REPLY_COMPONENT_SCHEMAS> = z.output<
  (typeof REPLY_COMPONENT_SCHEMAS)[Name]
>;

export function ReplyHeading({ text, level }: ReplyProps<"Heading">) {
  const Tag = level === 1 ? "h3" : level === 3 ? "h5" : "h4";
  return <Tag className={`replyHeading replyHeading${level ?? 2}`}>{text}</Tag>;
}

export function ReplyCallout({ title, text, tone = "info" }: ReplyProps<"Callout">) {
  return (
    <div className={`replyCallout replyTone-${tone}`} role="note">
      {title ? <b>{title}</b> : null}
      <p>
        <InlineMarkdown text={text} />
      </p>
    </div>
  );
}

export function ReplyQuote({ text, attribution }: ReplyProps<"Quote">) {
  return (
    <figure className="replyQuote">
      <blockquote>{text}</blockquote>
      {attribution ? <figcaption>— {attribution}</figcaption> : null}
    </figure>
  );
}

export function ReplyCode({ code, language, title }: ReplyProps<"Code">) {
  const [status, setStatus] = useState<"idle" | "copied" | "failed">("idle");
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);
  const copy = async () => {
    setStatus((await copyText(code)) ? "copied" : "failed");
    clearTimeout(timer.current);
    timer.current = setTimeout(() => setStatus("idle"), 2000);
  };
  return (
    <div className="replyCode replyWide">
      <div className="replyBlockBar">
        <span>{title ?? language ?? "Code"}</span>
        {title && language ? <span className="replyBlockMeta">{language}</span> : null}
        <button type="button" className="replyChip" onClick={() => void copy()}>
          {status === "copied" ? "Copied" : status === "failed" ? "Couldn’t copy" : "Copy"}
        </button>
      </div>
      <pre tabIndex={0}>
        <code>{code}</code>
      </pre>
    </div>
  );
}

const DIFF_MARKS = { add: "+", remove: "−", same: " ", meta: "" } as const;
const DIFF_NAMES = { add: "Added", remove: "Removed" } as const;

export function ReplyDiff(props: ReplyProps<"Diff">) {
  return (
    <div className="replyDiff replyWide">
      <div className="replyBlockBar">
        <span>{props.title ?? "Changes"}</span>
      </div>
      <pre tabIndex={0}>
        {diffLines(props).map((line, index) => (
          <span key={index} className={`replyDiffLine replyDiff-${line.kind}`}>
            <span aria-hidden="true" className="replyDiffMark">
              {DIFF_MARKS[line.kind]}
            </span>
            {line.kind === "add" || line.kind === "remove" ? (
              <span className="sr-only">{DIFF_NAMES[line.kind]}: </span>
            ) : null}
            {line.text || " "}
          </span>
        ))}
      </pre>
    </div>
  );
}
