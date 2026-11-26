/**
 * The in-game calendar. Game time runs faster than real time: one game day passes every
 * GAME_DAY_MS of engine time. A year is four seasons of seven days, and the world's first
 * day starts at dawn (06:00) on Day 1 of Spring, Year 1.
 *
 * Pure functions only, shared by the engine, agent prompts and the UI.
 */

export const GAME_DAY_MS = 8 * 60_000;
export const SEASONS = ['Spring', 'Summer', 'Autumn', 'Winter'] as const;
export type Season = (typeof SEASONS)[number];
export const DAYS_PER_SEASON = 7;
export const DAYS_PER_YEAR = DAYS_PER_SEASON * SEASONS.length;
// The world begins at 06:00 rather than midnight.
const START_HOUR = 6;

export type Phase = 'dawn' | 'day' | 'dusk' | 'night';

export type GameDate = {
  /** 1-based count of days since the world was founded. */
  day: number;
  year: number;
  season: Season;
  /** 1-based day within the season. */
  dayOfSeason: number;
  hour: number;
  minute: number;
  phase: Phase;
};

export function gameDate(foundedAt: number, now: number): GameDate {
  const elapsedDays = Math.max(0, now - foundedAt) / GAME_DAY_MS + START_HOUR / 24;
  const dayIndex = Math.floor(elapsedDays);
  const minutesOfDay = Math.floor((elapsedDays - dayIndex) * 24 * 60);
  const hour = Math.floor(minutesOfDay / 60);
  const dayOfYear = dayIndex % DAYS_PER_YEAR;
  return {
    day: dayIndex + 1,
    year: Math.floor(dayIndex / DAYS_PER_YEAR) + 1,
    season: SEASONS[Math.floor(dayOfYear / DAYS_PER_SEASON)],
    dayOfSeason: (dayOfYear % DAYS_PER_SEASON) + 1,
    hour,
    minute: minutesOfDay % 60,
    phase: phaseOf(hour),
  };
}

export function phaseOf(hour: number): Phase {
  if (hour >= 5 && hour < 7) return 'dawn';
  if (hour >= 7 && hour < 18) return 'day';
  if (hour >= 18 && hour < 20) return 'dusk';
  return 'night';
}

export const PHASE_ICON: Record<Phase, string> = { dawn: '🌅', day: '☀️', dusk: '🌇', night: '🌙' };

/** e.g. "Day 3 of Spring, Year 1" */
export function formatDate(d: GameDate): string {
  return `Day ${d.dayOfSeason} of ${d.season}, Year ${d.year}`;
}

/** e.g. "06:40" */
export function formatTime(d: GameDate): string {
  return `${String(d.hour).padStart(2, '0')}:${String(d.minute).padStart(2, '0')}`;
}

/** How dark the map should look, 0 (noon) .. 0.45 (midnight), easing through dusk/dawn. */
export function darkness(d: GameDate): number {
  const t = d.hour + d.minute / 60;
  if (t >= 7 && t < 18) return 0;
  if (t >= 18 && t < 20) return ((t - 18) / 2) * 0.45;
  if (t >= 5 && t < 7) return ((7 - t) / 2) * 0.45;
  return 0.45;
}

/** Whole game days between two engine times. */
export function ageInDays(bornAt: number, now: number): number {
  return Math.max(0, Math.floor((now - bornAt) / GAME_DAY_MS));
}
