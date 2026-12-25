import { useState } from "react";
import type { ReplyProps } from "./text";

export function ReplyKeyValues({ items }: ReplyProps<"KeyValues">) {
  return (
    <dl className="replyKeyValues">
      {items.map((item, index) => (
        <div key={index} className="replyKeyValue">
          <dt>{item.label}</dt>
          <dd>
            <b>{item.value}</b>
            {item.hint ? <small>{item.hint}</small> : null}
          </dd>
        </div>
      ))}
    </dl>
  );
}

export function ReplyMetrics({ items }: ReplyProps<"Metrics">) {
  return (
    <dl className="replyMetrics replyWide">
      {items.map((item, index) => (
        <div key={index} className={`replyMetric replyTone-${item.tone ?? "neutral"}`}>
          <dt>{item.label}</dt>
          <dd>
            <b>{item.value}</b>
            {item.delta ? <span>{item.delta}</span> : null}
          </dd>
        </div>
      ))}
    </dl>
  );
}

export function ReplyProgress({ label, value, max = 100, tone, showPercent }: ReplyProps<"Progress">) {
  const percent = Math.round(Math.min(1, Math.max(0, value / max)) * 100);
  return (
    <div className="replyProgress">
      {label || showPercent ? (
        <div>
          <span>{label}</span>
          {showPercent ? <b>{percent}%</b> : null}
        </div>
      ) : null}
      <div
        role="progressbar"
        aria-label={label ?? "Progress"}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={percent}
        className={`replyProgressTrack replyTone-${tone ?? "info"}`}
      >
        <span style={{ width: `${percent}%` }} />
      </div>
    </div>
  );
}

/** A figure written as text ("$1,200", "45%"), or null when it is not one. */
function numeric(value: string | number): number | null {
  if (typeof value === "number") return value;
  const cleaned = value.trim().replace(/^[$€£¥]|[%]$|,/g, "");
  return /^-?\d+(\.\d+)?$/.test(cleaned) ? Number(cleaned) : null;
}

function compareCells(a: string | number, b: string | number): number {
  const left = numeric(a);
  const right = numeric(b);
  if (left !== null && right !== null) return left - right;
  return String(a).localeCompare(String(b), undefined, { numeric: true });
}

export function ReplyTable({ columns, rows, caption, searchable }: ReplyProps<"Table">) {
  const [query, setQuery] = useState("");
  const [sort, setSort] = useState<{ column: number; descending: boolean } | null>(null);
  const needle = query.trim().toLowerCase();
  let shown = needle
    ? rows.filter((row) => row.some((cell) => String(cell).toLowerCase().includes(needle)))
    : rows;
  if (sort) {
    const direction = sort.descending ? -1 : 1;
    shown = [...shown].sort(
      (a, b) => direction * compareCells(a[sort.column] ?? "", b[sort.column] ?? ""),
    );
  }
  const numericColumn = columns.map(
    (_, column) => rows.length > 0 && rows.every((row) => numeric(row[column] ?? "") !== null),
  );
  // A column cycles through ascending, descending and the order the bot wrote.
  const toggle = (column: number) =>
    setSort((value) =>
      value?.column !== column
        ? { column, descending: false }
        : value.descending
          ? null
          : { column, descending: true },
    );
  return (
    <div className="replyTableBlock replyWide">
      {caption ? <div className="replyTableCaption">{caption}</div> : null}
      {searchable ? (
        <input
          type="search"
          className="replyTableSearch"
          placeholder="Search"
          aria-label={`Search ${caption ?? "table"}`}
          value={query}
          onChange={(event) => setQuery(event.target.value)}
        />
      ) : null}
      <div className="replyTableScroll" tabIndex={0}>
        <table aria-label={caption ?? "Table"}>
          <thead>
            <tr>
              {columns.map((column, index) => (
                <th
                  key={index}
                  className={numericColumn[index] ? "replyNumeric" : undefined}
                  aria-sort={
                    sort?.column === index ? (sort.descending ? "descending" : "ascending") : "none"
                  }
                >
                  <button type="button" onClick={() => toggle(index)}>
                    {column}
                    <span aria-hidden="true">
                      {sort?.column === index ? (sort.descending ? " ↓" : " ↑") : ""}
                    </span>
                  </button>
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {shown.map((row, rowIndex) => (
              <tr key={rowIndex}>
                {columns.map((_, index) => (
                  <td key={index} className={numericColumn[index] ? "replyNumeric" : undefined}>
                    <div className="replyCell">{row[index] ?? ""}</div>
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {needle && shown.length === 0 ? <p className="replyEmpty">No matching rows.</p> : null}
    </div>
  );
}
