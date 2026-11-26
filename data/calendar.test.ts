import {
  DAYS_PER_YEAR,
  GAME_DAY_MS,
  ageInDays,
  darkness,
  dateFromDays,
  elapsedDays,
  formatDate,
  formatTime,
  gameDate,
  retime,
} from './calendar';

const F = 1_700_000_000_000;
const HOUR = GAME_DAY_MS / 24;
const clock = { foundedAt: F };

describe('calendar', () => {
  test('the world starts at dawn on Day 1 of Spring, Year 1', () => {
    const d = gameDate(clock, F);
    expect(formatDate(d)).toBe('Day 1 of Spring, Year 1');
    expect(formatTime(d)).toBe('06:00');
    expect(d.phase).toBe('dawn');
    expect(d.day).toBe(1);
  });

  test('time advances through phases, days, seasons and years', () => {
    expect(gameDate(clock, F + 6 * HOUR).phase).toBe('day'); // 12:00
    expect(formatTime(gameDate(clock, F + 13 * HOUR))).toBe('19:00');
    expect(gameDate(clock, F + 13 * HOUR).phase).toBe('dusk');
    expect(gameDate(clock, F + 17 * HOUR).phase).toBe('night'); // 23:00
    expect(gameDate(clock, F + 18 * HOUR).day).toBe(2); // midnight rolls over
    expect(formatDate(gameDate(clock, F + 7 * GAME_DAY_MS))).toBe('Day 1 of Summer, Year 1');
    expect(formatDate(gameDate(clock, F + DAYS_PER_YEAR * GAME_DAY_MS))).toBe('Day 1 of Spring, Year 2');
  });

  test('changing speed never moves the current date, then runs at the new rate', () => {
    const now = F + 3.5 * GAME_DAY_MS;
    const before = elapsedDays(clock, now);
    const fast = retime(clock, now, GAME_DAY_MS / 4);
    expect(elapsedDays(fast, now)).toBeCloseTo(before);
    expect(elapsedDays(fast, now + GAME_DAY_MS)).toBeCloseTo(before + 4);
    const slow = retime(fast, now + GAME_DAY_MS, GAME_DAY_MS * 2);
    expect(elapsedDays(slow, now + GAME_DAY_MS)).toBeCloseTo(before + 4);
    expect(elapsedDays(slow, now + 3 * GAME_DAY_MS)).toBeCloseTo(before + 5);
  });

  test('darkness is zero by day and deepest at night', () => {
    expect(darkness(gameDate(clock, F + 6 * HOUR))).toBe(0);
    expect(darkness(gameDate(clock, F + 17 * HOUR))).toBeCloseTo(0.45);
    const dusk = darkness(gameDate(clock, F + 13 * HOUR));
    expect(dusk).toBeGreaterThan(0);
    expect(dusk).toBeLessThan(0.45);
  });

  test('ages count whole game days, and founders can be born before Year 1', () => {
    expect(ageInDays(1, 3.5)).toBe(2);
    expect(ageInDays(5, 4)).toBe(0);
    // 16 days before the founding is day 13 of the previous year: Summer.
    expect(formatDate(dateFromDays(-16))).toBe('Summer, 1 year before Year 1');
  });
});
