/**
 * The in-game calendar. Game time runs faster than real time: one game day passes every
 * `dayLengthMs` of engine time (8 real minutes by default, adjustable from the UI). A year
 * is four seasons of seven days, and the world's first day starts at dawn (06:00) on Day 1
 * of Spring, Year 1.
 *
 * Changing the day length "re-anchors" the clock at the current moment, so the date never
 * jumps: days elapsed = anchorDay + (now - anchorTime) / dayLengthMs. Ages and cooldowns
 * are stored in game days (not engine timestamps) so they stay correct at any speed.
 *
 * Pure functions only, shared by the engine, agent prompts and the UI.
 */

export const GAME_DAY_MS = 8 * 60_000;
/** Day lengths (in real minutes) offered by the speed control. */
export const DAY_LENGTH_OPTIONS_MIN = [2, 4, 8, 16] as const;
/** Fast-forward skips offered in the UI, in game days (convex/aiTown/fastForward.ts). */
export const FAST_FORWARD_OPTIONS_DAYS = [1, 7] as const;
/** Real time a game day lasts while fast-forwarding. */
export const FAST_FORWARD_DAY_MS = 60_000;
export const SEASONS = ['Spring', 'Summer', 'Autumn', 'Winter'] as const;
export type Season = (typeof SEASONS)[number];
/** How fast wild plants and farms regrow in each season (1 = normal). */
export const SEASON_GROWTH: Record<Season, number> = { Spring: 1.25, Summer: 1.5, Autumn: 1, Winter: 0.2 };
export const DAYS_PER_SEASON = 7;
export const DAYS_PER_YEAR = DAYS_PER_SEASON * SEASONS.length;
// The world begins at 06:00 rather than midnight.
const START_HOUR = 6;

/** The calendar state a world stores. */
export type Clock = {
  foundedAt: number;
  dayLengthMs?: number;
  anchorTime?: number;
  anchorDay?: number;
};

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

export function dayLength(clock: Clock): number {
  return clock.dayLengthMs ?? GAME_DAY_MS;
}

/** Game days elapsed since the founding (Day 1, 06:00), as a fraction. */
export function elapsedDays(clock: Clock, now: number): number {
  const days =
    clock.anchorTime !== undefined && clock.anchorDay !== undefined
      ? clock.anchorDay + (now - clock.anchorTime) / dayLength(clock)
      : (now - clock.foundedAt) / dayLength(clock);
  return Math.max(0, days);
}

/** A new clock running at `dayLengthMs` from `now`, without moving the current date. */
export function retime(clock: Clock, now: number, dayLengthMs: number): Clock {
  return {
    foundedAt: clock.foundedAt,
    dayLengthMs,
    anchorTime: now,
    anchorDay: elapsedDays(clock, now),
  };
}

/** The calendar date for a number of elapsed game days (may be negative for founders). */
export function dateFromDays(days: number): GameDate {
  const total = days + START_HOUR / 24;
  const dayIndex = Math.floor(total);
  const minutesOfDay = Math.floor((total - dayIndex) * 24 * 60);
  const hour = Math.floor(minutesOfDay / 60);
  const dayOfYear = ((dayIndex % DAYS_PER_YEAR) + DAYS_PER_YEAR) % DAYS_PER_YEAR;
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

export function gameDate(clock: Clock, now: number): GameDate {
  return dateFromDays(elapsedDays(clock, now));
}

export function phaseOf(hour: number): Phase {
  if (hour >= 5 && hour < 7) return 'dawn';
  if (hour >= 7 && hour < 18) return 'day';
  if (hour >= 18 && hour < 20) return 'dusk';
  return 'night';
}

export const PHASE_ICON: Record<Phase, string> = { dawn: '🌅', day: '☀️', dusk: '🌇', night: '🌙' };

/** e.g. "Day 3 of Spring, Year 1" (years before the founding read as "before Year 1"). */
export function formatDate(d: GameDate): string {
  if (d.year < 1) return `${d.season}, ${1 - d.year} year${d.year === 0 ? '' : 's'} before Year 1`;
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

/** Whole game days of age, from a birth day and today's elapsed days. */
export function ageInDays(bornDay: number, today: number): number {
  return Math.max(0, Math.floor(today - bornDay));
}
