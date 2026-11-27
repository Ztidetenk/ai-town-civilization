import { useState } from 'react';

// Civilization history as small multiples: one stat tile per measure (current value, change
// since the previous day, and a sparkline over game days). The measures have different
// units, so they never share an axis. Each tile is a single series, so the title names it
// and no legend is needed; values stay in text colors, and the line carries the one
// series color (validated against the panel surface). Hovering shows the exact day and
// value, and "Show table" gives the same numbers as text.

type Row = { day: number; population: number; techs: number; shells: number; structures: number };

// Red ochre, validated against the tile's paper fill (light mode) with the data-viz validator.
const SERIES = '#b8412c';
const SURFACE = '#e6cf98';
const MEASURES: Array<{ key: keyof Omit<Row, 'day'>; title: string; unit: string }> = [
  { key: 'population', title: 'Population', unit: 'people' },
  { key: 'techs', title: 'Ideas discovered', unit: 'ideas' },
  { key: 'shells', title: 'Shells in circulation', unit: 'shells' },
  { key: 'structures', title: 'Structures', unit: 'built' },
];

const W = 120;
const H = 36;
const PAD = 4;

export default function HistoryChart({ rows }: { rows: Row[] }) {
  const [showTable, setShowTable] = useState(false);
  if (rows.length === 0) {
    return <p className="text-[14px] text-sepia">The first day's record will appear shortly.</p>;
  }
  return (
    <div>
      <div className="grid grid-cols-2 gap-2">
        {MEASURES.map((m) => (
          <Tile key={m.key} rows={rows} measure={m} />
        ))}
      </div>
      <button
        className="mt-2 text-[12px] underline decoration-rule underline-offset-2 text-sepia hover:text-ink"
        onClick={() => setShowTable((s) => !s)}
        aria-expanded={showTable}
      >
        {showTable ? 'Hide table' : 'Show table'}
      </button>
      {showTable && (
        <div className="mt-1 max-h-48 overflow-y-auto">
          <table className="w-full text-[12px] tabular-nums text-ink">
            <thead className="text-sepia">
              <tr>
                <th className="text-left font-normal">Day</th>
                {MEASURES.map((m) => (
                  <th key={m.key} className="text-right font-normal">
                    {m.title}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {[...rows].reverse().map((r) => (
                <tr key={r.day}>
                  <td>{r.day}</td>
                  {MEASURES.map((m) => (
                    <td key={m.key} className="text-right">
                      {r[m.key]}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

function Tile({ rows, measure }: { rows: Row[]; measure: (typeof MEASURES)[number] }) {
  const [hover, setHover] = useState<number | undefined>();
  const values = rows.map((r) => r[measure.key]);
  const last = values[values.length - 1];
  const delta = values.length > 1 ? last - values[values.length - 2] : 0;
  // Baseline at zero so growth reads honestly; at least a range of 1 to avoid a flat divide.
  const max = Math.max(1, ...values);
  const x = (i: number) => (rows.length === 1 ? W / 2 : PAD + (i * (W - 2 * PAD)) / (rows.length - 1));
  const y = (v: number) => H - PAD - (v / max) * (H - 2 * PAD);
  const points = values.map((v, i) => `${x(i).toFixed(1)},${y(v).toFixed(1)}`).join(' ');
  const shown = hover ?? values.length - 1;

  const onMove = (e: React.PointerEvent<SVGRectElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    const fx = ((e.clientX - rect.left) / rect.width) * W;
    let best = 0;
    for (let i = 1; i < rows.length; i++) if (Math.abs(x(i) - fx) < Math.abs(x(best) - fx)) best = i;
    setHover(best);
  };

  return (
    <figure className="card">
      <figcaption className="text-[12px] text-sepia">{measure.title}</figcaption>
      <div className="flex items-baseline gap-2">
        <span className="font-display text-[24px] leading-none text-ink tabular-nums">{last}</span>
        {values.length > 1 && (
          <span className="text-[12px] text-sepia tabular-nums">
            {delta > 0 ? `▲ ${delta}` : delta < 0 ? `▼ ${-delta}` : '–'} since yesterday
          </span>
        )}
      </div>
      <div className="relative">
        <svg
          viewBox={`0 0 ${W} ${H}`}
          className="w-full h-10 overflow-visible"
          shapeRendering="crispEdges"
          role="img"
          aria-label={`${measure.title} over ${rows.length} days, now ${last} ${measure.unit}`}
        >
          {/* Recessive zero baseline. */}
          <line x1={PAD} x2={W - PAD} y1={H - PAD} y2={H - PAD} stroke="#c9b48c" strokeWidth={1} />
          {rows.length > 1 ? (
            <polyline
              points={points}
              fill="none"
              stroke={SERIES}
              strokeWidth={2}
              strokeLinejoin="miter"
              strokeLinecap="square"
              vectorEffect="non-scaling-stroke"
            />
          ) : null}
          {hover !== undefined && (
            <line x1={x(shown)} x2={x(shown)} y1={PAD} y2={H - PAD} stroke="#6b5440" strokeWidth={1} strokeDasharray="2 2" />
          )}
          {/* End (or hovered) point: a square marker with a surface ring, like a map pin. */}
          <rect
            x={x(shown) - 3}
            y={y(values[shown]) - 3}
            width={6}
            height={6}
            fill={SERIES}
            stroke={SURFACE}
            strokeWidth={1.5}
          />
          {/* Hit target spans the whole plot, bigger than the line itself. */}
          <rect
            x={0}
            y={0}
            width={W}
            height={H}
            fill="transparent"
            className="pointer-events-auto cursor-crosshair"
            onPointerMove={onMove}
            onPointerLeave={() => setHover(undefined)}
          />
        </svg>
        {hover !== undefined && (
          <div
            className="pointer-events-none absolute -top-7 z-10 rounded bg-ink px-1.5 py-0.5 text-[12px] text-parchment whitespace-nowrap tabular-nums shadow"
            style={{ left: `${(x(shown) / W) * 100}%`, transform: 'translateX(-50%)' }}
            role="tooltip"
          >
            Day {rows[shown].day}: {values[shown]} {measure.unit}
          </div>
        )}
      </div>
    </figure>
  );
}
