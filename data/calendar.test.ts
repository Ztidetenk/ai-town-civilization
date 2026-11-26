import {
  DAYS_PER_YEAR,
  GAME_DAY_MS,
  ageInDays,
  darkness,
  formatDate,
  formatTime,
  gameDate,
} from './calendar';

const F = 1_700_000_000_000;
const HOUR = GAME_DAY_MS / 24;

describe('calendar', () => {
  test('the world starts at dawn on Day 1 of Spring, Year 1', () => {
    const d = gameDate(F, F);
    expect(formatDate(d)).toBe('Day 1 of Spring, Year 1');
    expect(formatTime(d)).toBe('06:00');
    expect(d.phase).toBe('dawn');
    expect(d.day).toBe(1);
  });

  test('time advances through phases, days, seasons and years', () => {
    expect(gameDate(F, F + 6 * HOUR).phase).toBe('day'); // 12:00
    expect(formatTime(gameDate(F, F + 13 * HOUR))).toBe('19:00');
    expect(gameDate(F, F + 13 * HOUR).phase).toBe('dusk');
    expect(gameDate(F, F + 17 * HOUR).phase).toBe('night'); // 23:00
    expect(gameDate(F, F + 18 * HOUR).day).toBe(2); // midnight rolls over
    expect(formatDate(gameDate(F, F + 7 * GAME_DAY_MS))).toBe('Day 1 of Summer, Year 1');
    expect(formatDate(gameDate(F, F + DAYS_PER_YEAR * GAME_DAY_MS))).toBe('Day 1 of Spring, Year 2');
  });

  test('darkness is zero by day and deepest at night', () => {
    expect(darkness(gameDate(F, F + 6 * HOUR))).toBe(0);
    expect(darkness(gameDate(F, F + 17 * HOUR))).toBeCloseTo(0.45);
    const dusk = darkness(gameDate(F, F + 13 * HOUR));
    expect(dusk).toBeGreaterThan(0);
    expect(dusk).toBeLessThan(0.45);
  });

  test('ages count whole game days', () => {
    expect(ageInDays(F, F + 2.5 * GAME_DAY_MS)).toBe(2);
    expect(ageInDays(F, F - 1)).toBe(0);
  });
});
