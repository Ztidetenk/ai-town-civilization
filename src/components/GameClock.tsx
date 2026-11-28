import { useEffect, useState } from 'react';
import {
  Clock,
  DAY_LENGTH_OPTIONS_MIN,
  FAST_FORWARD_OPTIONS_DAYS,
  dateFromDays,
  elapsedDays,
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
  fastForwardUntilDay,
  returnDayLengthMs,
}: {
  clock?: Clock;
  population: number;
  engineId: Id<'engines'>;
  /** Set while fast-forwarding: the game day the skip ends on. */
  fastForwardUntilDay?: number;
  /** The day length to return to after the skip. */
  returnDayLengthMs?: number;
}) {
  const [now, setNow] = useState(() => Date.now());
  const setDayLength = useSendInput(engineId, 'setDayLength');
  const fastForward = useSendInput(engineId, 'fastForward');
  const stopFastForward = useSendInput(engineId, 'stopFastForward');
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(id);
  }, []);
  if (!clock) return null;
  const d = gameDate(clock, now);
  const skipping = fastForwardUntilDay !== undefined;
  // Mid-skip the clock runs fast; the select shows the speed it will return to.
  const minutes = Math.round((skipping && returnDayLengthMs ? returnDayLengthMs : dayLength(clock)) / 60_000);
  const left = skipping ? Math.max(0, fastForwardUntilDay - elapsedDays(clock, now)) : 0;
  return (
    <div className="flex items-center gap-3">
      <div className="text-right leading-tight" aria-label={`${formatDate(d)}, ${formatTime(d)}`}>
        <div className="flex items-baseline justify-end gap-1.5">
          <span aria-hidden className="text-[20px]">
            {PHASE_ICON[d.phase]}
          </span>
          <span className="font-display text-[12px] tabular-nums text-bone">{formatTime(d)}</span>
        </div>
        <div className="whitespace-nowrap text-[18px] text-ash">
          Day {d.dayOfSeason} of {d.season} · Year {d.year}
        </div>
      </div>
      <div className="hidden xl:block h-8 w-px bg-char" />
      <div className="hidden xl:block leading-tight">
        <div className="text-[18px] text-ash">Band</div>
        <div className="text-[20px] font-bold text-bone tabular-nums">{population} people</div>
      </div>
      <div className="hidden md:flex flex-col leading-tight">
        <span className="text-[18px] text-ash">{skipping ? 'Skipping ahead' : 'Skip ahead'}</span>
        {skipping ? (
          <div className="mt-0.5 flex items-center gap-2">
            <span
              className="text-[18px] font-bold text-ember tabular-nums"
              title="Agents act on instinct (no AI calls, no talking) until then"
            >
              ⏩ to {formatDate(dateFromDays(fastForwardUntilDay!)).replace(/, Year.*/, '')} · {left < 1 ? `${Math.ceil(left * 24)}h` : `${left.toFixed(1)}d`} left
            </span>
            <button
              type="button"
              className="btn-ghost px-2 py-0 text-[18px]"
              onClick={() => void toastOnError(stopFastForward({}))}
            >
              Stop
            </button>
          </div>
        ) : (
          <div className="mt-0.5 flex gap-1.5">
            {FAST_FORWARD_OPTIONS_DAYS.map((days) => (
              <button
                key={days}
                type="button"
                className="btn-ghost px-2 py-0 text-[18px]"
                title={`Fast-forward ${days === 1 ? 'a day' : 'a week'}: days last 1 real minute and everyone acts on instinct, with no AI calls or conversations, then normal thinking resumes.`}
                onClick={() => void toastOnError(fastForward({ days }))}
              >
                ⏩ {days === 1 ? '1 day' : '1 week'}
              </button>
            ))}
          </div>
        )}
      </div>
      <label className="hidden md:flex flex-col leading-tight">
        <span className="text-[18px] text-ash">A day lasts</span>
        <select
          className="mt-0.5 rounded border-0 bg-bark py-0 pl-1.5 pr-7 text-[18px] font-bold text-bone ring-1 ring-char focus:ring-ember"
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
