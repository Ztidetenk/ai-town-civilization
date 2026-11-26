import { useEffect, useState } from 'react';
import { PHASE_ICON, formatDate, formatTime, gameDate } from '../../data/calendar.ts';

// In-game date and time, shown over the map. Re-renders every second; one game day lasts
// GAME_DAY_MS of real time (data/calendar.ts).
export function GameClock({ foundedAt, population }: { foundedAt?: number; population: number }) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(id);
  }, []);
  if (foundedAt === undefined) return null;
  const d = gameDate(foundedAt, now);
  return (
    <div
      className="absolute top-2 right-2 z-10 rounded bg-brown-900/85 border-2 border-brown-700 px-2 py-1 text-brown-100 text-sm leading-tight shadow-solid pointer-events-none"
      aria-label={`${formatDate(d)}, ${formatTime(d)}`}
    >
      <div className="flex items-center gap-1.5">
        <span aria-hidden>{PHASE_ICON[d.phase]}</span>
        <span className="font-bold tabular-nums">{formatTime(d)}</span>
        <span className="text-brown-300">· Day {d.day}</span>
      </div>
      <div className="text-xs text-brown-200">
        {d.season}, Year {d.year} · 👥 {population}
      </div>
    </div>
  );
}
