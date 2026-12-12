// Hand-drawn SVG charts for the studio (no chart dependency).
// Specs: 2px lines, 10% area wash, hairline grid, crosshair + tooltip, keyboard
// stepping, and a table view so no value is only reachable by hovering.
import { useEffect, useId, useRef, useState } from 'react';
import { niceTicks } from './dashboard.js';

const compact = new Intl.NumberFormat('en-IN', { notation: 'compact', maximumFractionDigits: 1 });
export const formatCount = (value) => Math.round(Number(value) || 0).toLocaleString('en-IN');
export const formatTickCount = (value) => (value >= 10000 ? compact.format(value) : value.toLocaleString('en-IN'));
export const formatRupees = (value) => `₹${Math.round(Number(value) || 0).toLocaleString('en-IN')}`;
export const formatTickRupees = (value) => `₹${value >= 10000 ? compact.format(value) : value.toLocaleString('en-IN')}`;
export const chartDate = (date, options = { day: 'numeric', month: 'short' }) => new Date(`${date}T00:00:00Z`).toLocaleDateString('en-IN', { timeZone: 'UTC', ...options });

function useWidth(ref) {
  const [width, setWidth] = useState(0);
  useEffect(() => {
    const node = ref.current;
    if (!node) return undefined;
    const update = () => setWidth(node.clientWidth);
    update();
    const observer = new ResizeObserver(update);
    observer.observe(node);
    return () => observer.disconnect();
  }, [ref]);
  return width;
}

function labelIndices(count, width) {
  if (count <= 1) return [0];
  const slots = Math.max(2, Math.min(7, Math.floor(width / 84)));
  return [...new Set(Array.from({ length: slots }, (_, index) => Math.round((index * (count - 1)) / (slots - 1))))];
}

export function ChartLegend({ items }) {
  return <div className="chart-legend">{items.map((item) => <span key={item.label}><i className={`chart-key ${item.kind}`} aria-hidden="true" />{item.label}</span>)}</div>;
}

// current/previous: [{ date: 'YYYY-MM-DD', value }], same length.
// variant 'area' for continuous traffic; 'columns' for sparse daily counts (sales, bookings).
export function TrendChart({ current, previous, label, previousLabel = 'Previous period', formatValue = formatCount, formatTick = formatTickCount, height = 240, loading = false, empty = null, variant = 'area', marker = false }) {
  const wrapRef = useRef(null);
  const width = useWidth(wrapRef);
  const [active, setActive] = useState(null);
  const descriptionId = useId();
  const count = current.length;
  const values = current.map((point) => point.value);
  const previousValues = previous?.map((point) => point.value) || [];
  const max = Math.max(0, ...values, ...previousValues);
  const ticks = niceTicks(max);
  const top = ticks.at(-1) || 1;
  const showMarker = marker && variant !== 'columns' && count > 1 && max > 0;
  const pad = { top: 12, right: showMarker ? 12 + String(formatTick(values[count - 1] || 0)).length * 17 + 18 : 10, bottom: 28, left: Math.max(...ticks.map((tick) => formatTick(tick).length)) * 7 + 12 };
  const plotWidth = Math.max(0, width - pad.left - pad.right);
  const plotHeight = height - pad.top - pad.bottom;
  const columns = variant === 'columns';
  const band = count ? plotWidth / count : 0;
  const barWidth = Math.max(1, Math.min(24, band - 2));
  const x = (index) => (columns ? pad.left + band * (index + 0.5) : pad.left + (count <= 1 ? plotWidth / 2 : (index / (count - 1)) * plotWidth));
  const y = (value) => pad.top + plotHeight - (value / top) * plotHeight;
  const path = (series) => series.map((value, index) => `${index ? 'L' : 'M'}${x(index).toFixed(1)},${y(value).toFixed(1)}`).join('');
  const area = count ? `${path(values)}L${x(count - 1).toFixed(1)},${y(0)}L${x(0).toFixed(1)},${y(0)}Z` : '';
  const isEmpty = !loading && max === 0;
  const total = values.reduce((sum, value) => sum + value, 0);
  const peakIndex = values.indexOf(Math.max(...values));
  const summary = count ? `${label}: ${formatValue(total)} over ${count} days${total ? `, highest ${formatValue(values[peakIndex])} on ${chartDate(current[peakIndex].date)}` : ''}.` : '';

  function pointerMove(event) {
    if (!count || !plotWidth) return;
    const bounds = event.currentTarget.getBoundingClientRect();
    const ratio = (event.clientX - bounds.left - pad.left) / plotWidth;
    const index = columns ? Math.floor(ratio * count) : Math.round(ratio * (count - 1));
    setActive(Math.min(count - 1, Math.max(0, index)));
  }

  function keyDown(event) {
    if (!count) return;
    const moves = { ArrowLeft: -1, ArrowRight: 1, Home: -Infinity, End: Infinity };
    if (event.key === 'Escape') { setActive(null); return; }
    if (!(event.key in moves)) return;
    event.preventDefault();
    setActive((index) => Math.min(count - 1, Math.max(0, (index ?? count - 1) + moves[event.key])));
  }

  const point = active === null ? null : current[active];
  const previousPoint = active === null ? null : previous?.[active];
  const flip = active !== null && x(active) > width - 200;

  return <div
    ref={wrapRef}
    className={`trend-chart ${loading ? 'is-loading' : ''}`}
    style={{ height }}
    role="group"
    aria-label={label}
    aria-describedby={descriptionId}
    tabIndex={0}
    onKeyDown={keyDown}
    onFocus={() => setActive((index) => index ?? (count ? count - 1 : null))}
    onBlur={() => setActive(null)}
  >
    <p id={descriptionId} className="visually-hidden">{summary} Use the left and right arrow keys to read each day.</p>
    {width > 0 && <svg width={width} height={height} onPointerMove={pointerMove} onPointerLeave={() => setActive(null)} aria-hidden="true">
      {ticks.map((tick) => <g key={tick}>
        <line className="chart-grid" x1={pad.left} x2={width - pad.right} y1={y(tick)} y2={y(tick)} />
        <text className="chart-tick" x={pad.left - 8} y={y(tick)} dy="0.32em" textAnchor="end">{formatTick(tick)}</text>
      </g>)}
      {labelIndices(count, plotWidth).map((index, position, all) => <text
        key={index}
        className="chart-tick"
        x={x(index)}
        y={height - 8}
        textAnchor={all.length > 1 && position === 0 ? 'start' : position === all.length - 1 && all.length > 1 ? 'end' : 'middle'}
      >{chartDate(current[index].date)}</text>)}
      {columns ? values.map((value, index) => {
        if (!value) return null;
        const left = x(index) - barWidth / 2;
        const top = y(value);
        const radius = Math.min(4, barWidth / 2, y(0) - top);
        return <path key={index} className={`chart-column ${active === index ? 'is-active' : ''}`} d={`M${left},${y(0)}V${top + radius}Q${left},${top} ${left + radius},${top}H${left + barWidth - radius}Q${left + barWidth},${top} ${left + barWidth},${top + radius}V${y(0)}Z`} />;
      }) : <path className="chart-area" d={area} />}
      {previous && !columns && <path className="chart-line is-previous" d={path(previousValues)} />}
      {!columns && <path className="chart-line" d={path(values)} />}
      {showMarker && active === null && <g className="chart-marker">
        <circle className="chart-marker-halo" cx={x(count - 1)} cy={y(values[count - 1])} r="14" />
        <circle className="chart-marker-dot" cx={x(count - 1)} cy={y(values[count - 1])} r="5" />
        <text className="chart-marker-value" x={x(count - 1) + 16} y={y(values[count - 1])} dy="0.36em">{formatTick(values[count - 1])}</text>
      </g>}
      {active !== null && <g>
        {!columns && <line className="chart-crosshair" x1={x(active)} x2={x(active)} y1={pad.top} y2={pad.top + plotHeight} />}
        {previous && !columns && <circle className="chart-dot is-previous" cx={x(active)} cy={y(previousValues[active])} r="4" />}
        {!columns && <circle className="chart-dot" cx={x(active)} cy={y(values[active])} r="4" />}
      </g>}
    </svg>}
    {point && <div className={`chart-tooltip ${flip ? 'is-flipped' : ''}`} style={{ left: x(active), top: pad.top }} aria-live="polite">
      <time dateTime={point.date}>{chartDate(point.date, { weekday: 'short', day: 'numeric', month: 'short' })}</time>
      <div><i className="chart-key is-current" aria-hidden="true" /><b>{formatValue(point.value)}</b><span>{label}</span></div>
      {previousPoint && <div><i className="chart-key is-previous" aria-hidden="true" /><b>{formatValue(previousPoint.value)}</b><span>{chartDate(previousPoint.date, { weekday: 'short', day: 'numeric', month: 'short' })}</span></div>}
    </div>}
    {isEmpty && empty && <div className="chart-empty">{empty}</div>}
  </div>;
}

export function ChartTable({ current, previous, label, previousLabel = 'Previous period', formatValue = formatCount }) {
  return <div className="chart-table-wrap">
    <table className="chart-table">
      <thead><tr><th scope="col">Date</th><th scope="col">{label}</th>{previous && <><th scope="col">{previousLabel}</th><th scope="col">Date</th></>}</tr></thead>
      <tbody>{[...current].reverse().map((point, reverseIndex) => {
        const index = current.length - 1 - reverseIndex;
        return <tr key={point.date}>
          <th scope="row">{chartDate(point.date, { weekday: 'short', day: 'numeric', month: 'short' })}</th>
          <td>{formatValue(point.value)}</td>
          {previous && <><td>{formatValue(previous[index]?.value || 0)}</td><td>{previous[index] ? chartDate(previous[index].date) : ''}</td></>}
        </tr>;
      })}</tbody>
    </table>
  </div>;
}

export function Sparkline({ values, height = 30 }) {
  const ref = useRef(null);
  const width = useWidth(ref);
  const max = Math.max(0, ...values);
  const count = values.length;
  const x = (index) => (count <= 1 ? width / 2 : 3 + (index / (count - 1)) * (width - 6));
  const y = (value) => (max ? height - 4 - (value / max) * (height - 8) : height - 4);
  const d = values.map((value, index) => `${index ? 'L' : 'M'}${x(index).toFixed(1)},${y(value).toFixed(1)}`).join('');
  return <span ref={ref} className="sparkline" style={{ height }} aria-hidden="true">
    {width > 0 && count > 0 && <svg width={width} height={height}>
      <path d={d} />
      <circle cx={x(count - 1)} cy={y(values[count - 1])} r="3" />
    </svg>}
  </span>;
}

// Ranked rows with a thin bar: [{ key, label, value, icon?, meta? }].
export function BarList({ items, formatValue = formatCount, label }) {
  const max = Math.max(1, ...items.map((item) => item.value));
  return <ol className="bar-list" aria-label={label}>
    {items.map((item) => <li key={item.key}>
      <div className="bar-list-row">
        <span className="bar-list-label">{item.icon}<span>{item.label}</span></span>
        <span className="bar-list-value">{item.meta && <small>{item.meta}</small>}<b>{formatValue(item.value)}</b></span>
      </div>
      <span className="bar-track" aria-hidden="true"><span className="bar-fill" style={{ width: `${(item.value / max) * 100}%` }} /></span>
    </li>)}
  </ol>;
}

// Visitors -> clicks -> actions, each step as a share of the one before.
export function Funnel({ steps }) {
  const first = Math.max(1, steps[0]?.value || 0);
  return <ol className="funnel">
    {steps.map((step, index) => {
      const before = index ? steps[index - 1].value : null;
      const rate = before ? (step.value / before) * 100 : null;
      return <li key={step.label}>
        <div className="funnel-row">
          <span>{step.label}</span>
          <b>{formatCount(step.value)}</b>
        </div>
        <span className="bar-track is-tall" aria-hidden="true"><span className="bar-fill" style={{ width: `${Math.max(step.value ? 2 : 0, (step.value / first) * 100)}%` }} /></span>
        {index > 0 && <small>{rate === null ? 'No data in the step before' : `${rate >= 10 ? rate.toFixed(0) : rate.toFixed(1)}% of ${steps[index - 1].label.toLowerCase()}`}</small>}
      </li>;
    })}
  </ol>;
}

// This week, Monday first: days = [{ date, label, value (null after today), previous, isToday }].
// The tooltip rests on today, so the card always answers "how is today going?".
export function WeekChart({ days, todayIndex, label, previousLabel = 'Last week', formatValue = formatCount, height = 190 }) {
  const wrapRef = useRef(null);
  const width = useWidth(wrapRef);
  const [active, setActive] = useState(null);
  const descriptionId = useId();
  const shown = active ?? todayIndex;
  const current = days.map((day) => day.value);
  const max = Math.max(0, ...days.map((day) => Math.max(day.value || 0, day.previous || 0)));
  const ticks = niceTicks(max, 2);
  const top = ticks.at(-1) || 1;
  const pad = { top: 46, right: 14, bottom: 30, left: Math.max(...ticks.map((tick) => formatTickCount(tick).length)) * 7 + 12 };
  const plotWidth = Math.max(0, width - pad.left - pad.right);
  const plotHeight = height - pad.top - pad.bottom;
  const x = (index) => pad.left + (index / 6) * plotWidth;
  const y = (value) => pad.top + plotHeight - (value / top) * plotHeight;
  const line = (values) => values.map((value, index) => (value === null ? '' : `${index && values[index - 1] !== null ? 'L' : 'M'}${x(index).toFixed(1)},${y(value).toFixed(1)}`)).join('');
  const day = days[shown];
  const tooltipLeft = Math.min(Math.max(x(shown), 92), width - 92);

  function keyDown(event) {
    const moves = { ArrowLeft: -1, ArrowRight: 1, Home: -Infinity, End: Infinity };
    if (event.key === 'Escape') { setActive(null); return; }
    if (!(event.key in moves)) return;
    event.preventDefault();
    setActive((index) => Math.min(6, Math.max(0, (index ?? todayIndex) + moves[event.key])));
  }

  return <div ref={wrapRef} className="week-chart" style={{ height }} role="group" aria-label={label} aria-describedby={descriptionId} tabIndex={0} onKeyDown={keyDown} onBlur={() => setActive(null)}>
    <table id={descriptionId} className="visually-hidden">
      <caption>{label}, this week and {previousLabel.toLowerCase()}. Use the left and right arrow keys to read each day.</caption>
      <thead><tr><th scope="col">Day</th><th scope="col">This week</th><th scope="col">{previousLabel}</th></tr></thead>
      <tbody>{days.map((item) => <tr key={item.date}><th scope="row">{item.label}{item.isToday ? ' (today)' : ''}</th><td>{item.value === null ? 'Not yet' : formatValue(item.value)}</td><td>{formatValue(item.previous)}</td></tr>)}</tbody>
    </table>
    {width > 0 && <svg width={width} height={height} aria-hidden="true" onPointerMove={(event) => {
      const bounds = event.currentTarget.getBoundingClientRect();
      setActive(Math.min(6, Math.max(0, Math.round(((event.clientX - bounds.left - pad.left) / plotWidth) * 6))));
    }} onPointerLeave={() => setActive(null)}>
      {ticks.map((tick) => <g key={tick}>
        <line className="chart-grid" x1={pad.left} x2={width - pad.right} y1={y(tick)} y2={y(tick)} />
        <text className="chart-tick" x={pad.left - 8} y={y(tick)} dy="0.32em" textAnchor="end">{formatTickCount(tick)}</text>
      </g>)}
      {days.map((item, index) => <text key={item.date} className={`chart-tick ${index === shown ? 'is-strong' : ''}`} x={x(index)} y={height - 8} textAnchor={index === 0 ? 'start' : index === 6 ? 'end' : 'middle'}>{item.label}</text>)}
      <line className="chart-crosshair" x1={x(shown)} x2={x(shown)} y1={pad.top - 6} y2={pad.top + plotHeight} />
      <path className="chart-line is-previous" d={line(days.map((item) => item.previous))} />
      <path className="chart-line" d={line(current)} />
      <circle className="chart-dot is-previous" cx={x(shown)} cy={y(day.previous)} r="4" />
      {day.value !== null && <circle className="chart-dot" cx={x(shown)} cy={y(day.value)} r="4.5" />}
    </svg>}
    {width > 0 && <div className="week-tooltip" style={{ left: tooltipLeft }} aria-live="polite">
      <b>{day.value === null ? '—' : formatValue(day.value)}</b>
      {day.isToday ? <span className="week-chip">Today</span> : <span className="week-chip is-plain">{day.label}</span>}
      <small>{formatValue(day.previous)} {previousLabel.toLowerCase()}</small>
    </div>}
  </div>;
}

// One bar split into shares: [{ key, label, share (0..1), kind: 'is-1' | 'is-2' | 'is-rest' }].
// Every segment is named in the legend below it, so colour is never the only key.
export function ShareBar({ segments, label }) {
  return <div className="share-bar-wrap">
    <div className="share-bar" role="img" aria-label={`${label}: ${segments.map((segment) => `${segment.label} ${Math.round(segment.share * 100)}%`).join(', ')}`}>
      {segments.filter((segment) => segment.share > 0).map((segment) => <span key={segment.key} className={`share-seg ${segment.kind}`} style={{ flexGrow: segment.share }} />)}
    </div>
    <div className="share-scale" aria-hidden="true"><span>0</span><span>25%</span><span>50%</span><span>75%</span><span>100%</span></div>
    <ul className="share-legend">
      {segments.map((segment) => <li key={segment.key}>
        <span>{segment.label}</span>
        <b>{Math.round(segment.share * 100)}%</b>
        <i className={`share-mini ${segment.kind}`} aria-hidden="true"><i style={{ width: `${Math.max(segment.share ? 8 : 0, segment.share * 100)}%` }} /></i>
      </li>)}
    </ul>
  </div>;
}

// Decorative sunburst used in card corners.
export function Burst({ size = 30, rays = 16 }) {
  const c = 50;
  return <svg className="burst" width={size} height={size} viewBox="0 0 100 100" aria-hidden="true">
    {Array.from({ length: rays }, (_, index) => {
      const angle = (index / rays) * Math.PI * 2;
      const inner = index % 2 ? 20 : 14;
      return <line key={index} x1={c + Math.cos(angle) * inner} y1={c + Math.sin(angle) * inner} x2={c + Math.cos(angle) * 46} y2={c + Math.sin(angle) * 46} />;
    })}
    <circle cx={c} cy={c} r="9" />
  </svg>;
}
