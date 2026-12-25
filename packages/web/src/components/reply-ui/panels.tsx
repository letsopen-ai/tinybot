import { useId, useState, type KeyboardEvent } from "react";
import { InlineMarkdown, Markdown } from "@/components/Markdown";
import { linkDestination } from "@tinybots/protocol";
import type { ReplyProps } from "./text";

export function ReplyTabs({ items }: ReplyProps<"Tabs">) {
  const id = useId();
  const [selected, setSelected] = useState(0);
  const active = Math.min(selected, items.length - 1);
  const item = items[active];
  if (!item) return null;
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const step = event.key === "ArrowRight" ? 1 : event.key === "ArrowLeft" ? -1 : 0;
    if (!step) return;
    event.preventDefault();
    const next = (active + step + items.length) % items.length;
    setSelected(next);
    event.currentTarget.querySelectorAll<HTMLButtonElement>('[role="tab"]')[next]?.focus();
  };
  return (
    <div className="replyTabs">
      <div role="tablist" className="replyTabList" onKeyDown={onKeyDown}>
        {items.map((tab, index) => (
          <button
            key={index}
            id={`${id}-tab-${index}`}
            type="button"
            role="tab"
            aria-selected={index === active}
            aria-controls={`${id}-panel`}
            tabIndex={index === active ? 0 : -1}
            onClick={() => setSelected(index)}
          >
            {tab.label}
          </button>
        ))}
      </div>
      <div role="tabpanel" id={`${id}-panel`} aria-labelledby={`${id}-tab-${active}`}>
        {item.text ? <Markdown text={item.text} links={false} /> : null}
        {item.kv?.map((row, index) => (
          <div key={index} className="replyKeyValue">
            <span>{row.label}</span>
            <b>{row.value}</b>
          </div>
        ))}
      </div>
    </div>
  );
}

export function ReplyAccordion({ items }: ReplyProps<"Accordion">) {
  const id = useId();
  // Only what the owner toggled; the rest follows the card (which may still be streaming).
  const [toggled, setToggled] = useState<Record<number, boolean>>({});
  return (
    <div className="replyAccordion">
      {items.map((item, index) => {
        const open = toggled[index] ?? item.open === true;
        return (
          <div key={index} className="replyAccordionItem">
            <button
              type="button"
              aria-expanded={open}
              aria-controls={`${id}-${index}`}
              onClick={() => setToggled((value) => ({ ...value, [index]: !open }))}
            >
              <span>{item.title}</span>
              <span aria-hidden="true">{open ? "−" : "+"}</span>
            </button>
            <div id={`${id}-${index}`} className="replyAccordionBody" hidden={!open}>
              <Markdown text={item.content} links={false} />
            </div>
          </div>
        );
      })}
    </div>
  );
}

const STATUS_NAMES = { todo: "To do", active: "In progress", done: "Done", error: "Failed" };

export function ReplySteps({ items }: ReplyProps<"Steps">) {
  return (
    <ol className="replySteps">
      {items.map((item, index) => (
        <li key={index} className={`replyStep replyStep-${item.status ?? "todo"}`}>
          <span className="replyStepMark" aria-hidden="true">
            {item.status === "done" ? "✓" : item.status === "error" ? "!" : index + 1}
          </span>
          <div>
            <b>{item.title}</b>
            {item.status ? <span className="sr-only"> ({STATUS_NAMES[item.status]})</span> : null}
            {item.detail ? (
              <p>
                <InlineMarkdown text={item.detail} />
              </p>
            ) : null}
          </div>
        </li>
      ))}
    </ol>
  );
}

export function ReplyTimeline({ items }: ReplyProps<"Timeline">) {
  return (
    <ol className="replyTimeline">
      {items.map((item, index) => (
        <li key={index} className={`replyTone-${item.tone ?? "neutral"}`}>
          <time>{item.time}</time>
          <b>{item.title}</b>
          {item.detail ? (
            <p>
              <InlineMarkdown text={item.detail} />
            </p>
          ) : null}
        </li>
      ))}
    </ol>
  );
}

export function ReplyChecklist({ items }: ReplyProps<"Checklist">) {
  const [toggled, setToggled] = useState<Record<number, boolean>>({});
  return (
    <div className="replyChecklist">
      {items.map((item, index) => {
        const checked = toggled[index] ?? item.checked === true;
        return (
          <label key={index} className={checked ? "replyChecked" : undefined}>
            <input
              type="checkbox"
              checked={checked}
              onChange={() => setToggled((value) => ({ ...value, [index]: !checked }))}
            />
            <span>{item.label}</span>
          </label>
        );
      })}
      <small>Temporary — resets on reload</small>
    </div>
  );
}

export function ReplyLinks({ items, live }: ReplyProps<"Links"> & { live: boolean }) {
  return (
    <ul className="replyLinks">
      {items.map((item, index) => {
        const destination = linkDestination(item.url);
        return (
          <li key={index}>
            {destination && !live ? (
              <a href={item.url} target="_blank" rel="noopener noreferrer">
                {item.label}
              </a>
            ) : (
              <span>{item.label}</span>
            )}
            {/* The real destination, so a label cannot pose as another site. */}
            <span className="replyLinkHost">{destination}</span>
            {item.note ? <p>{item.note}</p> : null}
          </li>
        );
      })}
    </ul>
  );
}
