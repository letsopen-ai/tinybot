/**
 * Plain SVG charts with solid series colours (--reply-series-1..6, validated on
 * the dark bot surface). Every chart has a readout on hover or arrow keys and a
 * table view, so no value depends on colour or a pointer.
 */
import { useEffect, useRef, useState, type KeyboardEvent } from "react";
import type { ReplyProps } from "./text";

type ChartProps = ReplyProps<"Chart">;

const HEIGHT = 180;
const TOP = 8;
const BOTTOM = 20;
const SERIES_COUNT = 6;

const color = (index: number) => `var(--reply-series-${(index % SERIES_COUNT) + 1})`;
const compact = new Intl.NumberFormat("en", { notation: "compact", maximumFractionDigits: 1 });
const full = new Intl.NumberFormat("en", { maximumFractionDigits: 2 });
const withUnit = (value: number, unit?: string) => `${full.format(value)}${unit ? ` ${unit}` : ""}`;

function useWidth() {
  const ref = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(320);
  useEffect(() => {
    const element = ref.current;
    if (!element || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(([entry]) => {
      const next = Math.round(entry?.contentRect.width ?? 0);
      if (next > 0) setWidth(next);
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  return { ref, width };
}

/** A round step covering the range in about four intervals. */
function ticks(min: number, max: number): number[] {
  const span = max - min || Math.abs(max) || 1;
  const rough = span / 4;
  const power = 10 ** Math.floor(Math.log10(rough));
  const step = ([1, 2, 2.5, 5, 10].find((m) => m * power >= rough) ?? 10) * power;
  const first = Math.floor(min / step);
  // A flat series still needs two ticks to have a height.
  const last = Math.max(first + 1, Math.ceil(max / step));
  return Array.from({ length: Math.min(12, last - first + 1) }, (_, i) =>
    Number(((first + i) * step).toPrecision(12)),
  );
}

/** A column with its rounded end away from the baseline. */
function bar(x: number, width: number, base: number, end: number): string {
  const r = Math.min(4, width / 2, Math.abs(base - end));
  const s = end <= base ? 1 : -1;
  return `M${x},${base}V${end + s * r}Q${x},${end} ${x + r},${end}H${x + width - r}Q${x + width},${end} ${x + width},${end + s * r}V${base}Z`;
}

function Plot({ kind, labels, series, unit, title }: ChartProps) {
  const { ref, width } = useWidth();
  const [active, setActive] = useState<number | null>(null);
  const values = series.flatMap((s) => s.values.slice(0, labels.length));
  const zeroBased = kind !== "line";
  const scale = ticks(
    Math.min(...(zeroBased ? [0] : []), ...values),
    Math.max(...(zeroBased ? [0] : []), ...values),
  );
  const min = scale[0]!;
  const max = scale.at(-1)!;
  const left = Math.max(...scale.map((tick) => compact.format(tick).length)) * 7 + 14;
  const plot = Math.max(40, width - left - 4);
  const band = plot / Math.max(1, labels.length);
  const x = (index: number) => left + band * (index + 0.5);
  const y = (value: number) =>
    TOP + (1 - (value - min) / (max - min || 1)) * (HEIGHT - TOP - BOTTOM);
  const base = y(Math.min(max, Math.max(min, 0)));
  const longest = Math.max(1, ...labels.map((label) => label.length));
  const every = Math.max(1, Math.ceil((Math.min(longest, 12) * 6.5 + 6) / band));
  const barWidth = Math.max(1, Math.min(24, (band * 0.8 - 2 * (series.length - 1)) / series.length));
  const barStart = (index: number) =>
    x(index) - (barWidth * series.length + 2 * (series.length - 1)) / 2;

  const onKeyDown = (event: KeyboardEvent) => {
    const step = event.key === "ArrowRight" ? 1 : event.key === "ArrowLeft" ? -1 : 0;
    if (!step) return;
    event.preventDefault();
    setActive((value) => Math.min(labels.length - 1, Math.max(0, (value ?? -step) + step)));
  };

  return (
    <div className="replyChartPlot" ref={ref}>
      <svg
        width="100%"
        height={HEIGHT}
        viewBox={`0 0 ${width} ${HEIGHT}`}
        role="img"
        aria-label={`${title ?? "Chart"} (${kind} chart). Arrow keys read values.`}
        tabIndex={0}
        onFocus={() => setActive((value) => value ?? 0)}
        onBlur={() => setActive(null)}
        onPointerLeave={() => setActive(null)}
        onKeyDown={onKeyDown}
      >
        {scale.map((tick) => (
          <g key={tick}>
            <line className="replyChartGrid" x1={left} x2={left + plot} y1={y(tick)} y2={y(tick)} />
            <text x={left - 6} y={y(tick) + 4} textAnchor="end">
              {compact.format(tick)}
            </text>
          </g>
        ))}
        {labels.map((label, index) =>
          index % every === 0 ? (
            <text key={index} x={x(index)} y={HEIGHT - 5} textAnchor="middle">
              {label.length > 12 ? `${label.slice(0, 11)}…` : label}
            </text>
          ) : null,
        )}
        {active !== null ? (
          <rect className="replyChartBand" x={left + band * active} y={TOP} width={band} height={HEIGHT - TOP - BOTTOM} />
        ) : null}
        {series.map((item, s) => {
          if (kind === "bar") {
            return item.values.slice(0, labels.length).map((value, index) => (
              <path
                key={`${s}-${index}`}
                fill={color(s)}
                d={bar(barStart(index) + s * (barWidth + 2), barWidth, base, y(value))}
              />
            ));
          }
          const points = item.values.slice(0, labels.length).map((value, i) => [x(i), y(value)]);
          if (points.length === 0) return null;
          const path = points.map(([px, py], i) => `${i === 0 ? "M" : "L"}${px},${py}`).join("");
          return (
            <g key={s}>
              {kind === "area" ? (
                <path
                  className="replyChartArea"
                  fill={color(s)}
                  d={`${path}L${points.at(-1)![0]},${base}L${points[0]![0]},${base}Z`}
                />
              ) : null}
              <path fill="none" stroke={color(s)} strokeWidth={2} strokeLinejoin="round" strokeLinecap="round" d={path} />
              {points.map(([px, py], i) =>
                points.length === 1 || i === points.length - 1 || i === active ? (
                  <circle key={i} className="replyChartDot" cx={px} cy={py} r={4} fill={color(s)} />
                ) : null,
              )}
            </g>
          );
        })}
        {/* Hit areas as wide as each category, above the marks. */}
        {labels.map((_, index) => (
          <rect
            key={index}
            className="replyChartHit"
            x={left + band * index}
            y={0}
            width={band}
            height={HEIGHT}
            onPointerEnter={() => setActive(index)}
            onPointerDown={() => setActive(index)}
          />
        ))}
      </svg>
      {/* Below the plot, so reading a value never hides a mark. */}
      <div className="replyChartReadout" role="status">
        {active !== null && labels[active] !== undefined ? (
          <>
            <b>{labels[active]}</b>
            {series.map((item, s) =>
              item.values[active] === undefined ? null : (
                <span key={s}>
                  <i style={{ background: color(s) }} />
                  {series.length > 1 ? `${item.name}: ` : ""}
                  {withUnit(item.values[active]!, unit)}
                </span>
              ),
            )}
          </>
        ) : null}
      </div>
    </div>
  );
}

/** Slices of the first series; past six, the smallest share one "Other" slice. */
function slices(labels: string[], values: number[]) {
  const all = labels.map((label, index) => ({ label, value: Math.max(0, values[index] ?? 0) }));
  if (all.length <= SERIES_COUNT) return all;
  const kept = all.slice(0, SERIES_COUNT - 1);
  const other = all.slice(SERIES_COUNT - 1).reduce((sum, slice) => sum + slice.value, 0);
  return [...kept, { label: "Other", value: other }];
}

function Donut({ labels, series, unit, title }: ChartProps) {
  const [active, setActive] = useState<number | null>(null);
  const parts = slices(labels, series[0]?.values ?? []);
  const total = parts.reduce((sum, part) => sum + part.value, 0);
  const RADIUS = 60;
  const length = 2 * Math.PI * RADIUS;
  let offset = 0;
  const shown = active === null ? null : parts[active];
  const percent = (value: number) => (total ? `${Math.round((value / total) * 100)}%` : "0%");
  return (
    <div className="replyDonut">
      <svg viewBox="0 0 150 150" width={150} height={150} role="img" aria-label={`${title ?? "Chart"} (donut chart)`}>
        {parts.map((part, index) => {
          const size = total ? (part.value / total) * length : 0;
          const start = offset;
          offset += size;
          return (
            <circle
              key={index}
              cx={75}
              cy={75}
              r={RADIUS}
              fill="none"
              stroke={color(index)}
              strokeWidth={active === index ? 28 : 22}
              // A 2px surface gap between neighbouring slices.
              strokeDasharray={`${Math.max(0, size - (parts.length > 1 ? 2 : 0))} ${length}`}
              strokeDashoffset={-start}
              transform="rotate(-90 75 75)"
              onPointerEnter={() => setActive(index)}
              onPointerLeave={() => setActive(null)}
            />
          );
        })}
        <text className="replyDonutValue" x={75} y={76} textAnchor="middle">
          {compact.format(shown ? shown.value : total)}
        </text>
        <text x={75} y={93} textAnchor="middle">
          {shown ? percent(shown.value) : (unit ?? "total")}
        </text>
      </svg>
      <ul className="replyLegend">
        {parts.map((part, index) => (
          <li key={index}>
            <button
              type="button"
              onFocus={() => setActive(index)}
              onBlur={() => setActive(null)}
              onPointerEnter={() => setActive(index)}
              onPointerLeave={() => setActive(null)}
            >
              <i style={{ background: color(index) }} />
              <span>{part.label}</span>
              <b>{withUnit(part.value, unit)}</b>
              <small>{percent(part.value)}</small>
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
}

export function ReplyChart(props: ChartProps) {
  const [asTable, setAsTable] = useState(false);
  const { kind, title, labels, series, unit } = props;
  const columns = kind === "donut" ? series.slice(0, 1) : series;
  return (
    <figure className="replyChart replyWide">
      <div className="replyChartHead">
        <figcaption>
          {title}
          {unit && kind !== "donut" ? <small> ({unit})</small> : null}
        </figcaption>
        <button type="button" className="replyChip" aria-pressed={asTable} onClick={() => setAsTable(!asTable)}>
          Table
        </button>
      </div>
      {asTable ? (
        <div className="replyTableScroll" tabIndex={0}>
          <table aria-label={title ?? "Chart data"}>
            <thead>
              <tr>
                <th />
                {columns.map((item, index) => (
                  <th key={index} className="replyNumeric">
                    {item.name}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {labels.map((label, row) => (
                <tr key={row}>
                  <th scope="row">{label}</th>
                  {columns.map((item, index) => (
                    <td key={index} className="replyNumeric">
                      {item.values[row] === undefined ? "–" : withUnit(item.values[row]!, unit)}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : labels.length === 0 || series.every((item) => item.values.length === 0) ? (
        <p className="replyEmpty">No data to draw.</p>
      ) : kind === "donut" ? (
        <Donut {...props} />
      ) : (
        <>
          <Plot {...props} />
          {series.length > 1 ? (
            <ul className="replyLegend replyLegendRow">
              {series.map((item, index) => (
                <li key={index}>
                  <i style={{ background: color(index) }} />
                  {item.name}
                </li>
              ))}
            </ul>
          ) : null}
        </>
      )}
    </figure>
  );
}
