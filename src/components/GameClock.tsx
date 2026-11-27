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

// The calendar in the top bar: time of day, date and season, how many people there are, and
// how many real minutes a game day lasts. Re-renders every second.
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
    <div className="flex items-center gap-3">
      <div className="text-right leading-tight" aria-label={`${formatDate(d)}, ${formatTime(d)}`}>
        <div className="flex items-baseline justify-end gap-1.5">
          <span aria-hidden className="text-[15px]">
            {PHASE_ICON[d.phase]}
          </span>
          <span className="font-display text-[20px] tabular-nums text-bone">{formatTime(d)}</span>
        </div>
        <div className="whitespace-nowrap text-[12px] text-ash">
          Day {d.dayOfSeason} of {d.season} · Year {d.year}
        </div>
      </div>
      <div className="hidden xl:block h-8 w-px bg-char" />
      <div className="hidden xl:block leading-tight">
        <div className="text-[12px] text-ash">Band</div>
        <div className="text-[14px] font-bold text-bone tabular-nums">{population} people</div>
      </div>
      <label className="hidden md:flex flex-col leading-tight">
        <span className="text-[12px] text-ash">A day lasts</span>
        <select
          className="mt-0.5 rounded border-0 bg-bark py-0 pl-1.5 pr-7 text-[13px] font-bold text-bone ring-1 ring-char focus:ring-ember"
          value={minutes}
          onChange={(e) => void toastOnError(setDayLength({ minutes: Number(e.target.value) }))}
          aria-label="Real minutes per game day"
        >
          {DAY_LENGTH_OPTIONS_MIN.map((m) => (
            <option key={m} value={m}>
              {m} min{m === 8 ? ' ·default' : ''}
            </option>
          ))}
        </select>
      </label>
    </div>
  );
}
