import { useEffect, useState } from 'react';
import {
  Clock,
  DAY_LENGTH_OPTIONS_MIN,
  PHASE_ICON,
  dayLength,
  formatDate,
  formatTime,
  gameDate,
} from '../../data/calendar.ts';
import { Id } from '../../convex/_generated/dataModel';
import { useSendInput } from '../hooks/sendInput.ts';
import { toastOnError } from '../toasts.ts';

// In-game date and time, shown over the map, with a control for how many real minutes a
// game day lasts. Re-renders every second.
export function GameClock({
  clock,
  population,
  engineId,
}: {
  clock?: Clock;
  population: number;
  engineId: Id<'engines'>;
}) {
  const [now, setNow] = useState(() => Date.now());
  const setDayLength = useSendInput(engineId, 'setDayLength');
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(id);
  }, []);
  if (!clock) return null;
  const d = gameDate(clock, now);
  const minutes = Math.round(dayLength(clock) / 60_000);
  return (
    <div className="absolute top-2 right-2 z-10 rounded bg-brown-900/85 border-2 border-brown-700 px-2 py-1 text-brown-100 text-sm leading-tight shadow-solid">
      <div className="flex items-center gap-1.5" aria-label={`${formatDate(d)}, ${formatTime(d)}`}>
        <span aria-hidden>{PHASE_ICON[d.phase]}</span>
        <span className="font-bold tabular-nums">{formatTime(d)}</span>
        <span className="text-brown-300">· Day {d.day}</span>
      </div>
      <div className="text-xs text-brown-200">
        {d.season}, Year {d.year} · 👥 {population}
      </div>
      <label className="mt-1 flex items-center gap-1 text-xs text-brown-300">
        <span>Day lasts</span>
        <select
          className="rounded bg-brown-800 border border-brown-700 text-brown-100 text-xs py-0 pl-1 pr-6 pointer-events-auto"
          value={minutes}
          onChange={(e) => void toastOnError(setDayLength({ minutes: Number(e.target.value) }))}
          aria-label="Real minutes per game day"
        >
          {DAY_LENGTH_OPTIONS_MIN.map((m) => (
            <option key={m} value={m}>
              {m} min{m === 8 ? ' (default)' : ''}
            </option>
          ))}
        </select>
      </label>
    </div>
  );
}
