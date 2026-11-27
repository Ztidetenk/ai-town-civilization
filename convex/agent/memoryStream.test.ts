import {
  MAX_IMPORTANCE,
  RECENCY_DECAY_PER_GAME_HOUR,
  clampImportance,
  cosineSimilarity,
  gameHoursBetween,
  normalizeAll,
  observationFromEvent,
  observationFromOutcome,
  rankMemories,
  recencyScore,
} from './memoryStream';

const DAY = 8 * 60_000; // 8 real minutes per game day
const HOUR = DAY / 24;
const NOW = 1_700_000_000_000;

describe('retrieval scoring', () => {
  test('recency decays by 0.995 per game hour, not per real hour', () => {
    expect(gameHoursBetween(NOW - 10 * HOUR, NOW, DAY)).toBeCloseTo(10);
    expect(recencyScore(NOW, NOW, DAY)).toBe(1);
    expect(recencyScore(NOW - 10 * HOUR, NOW, DAY)).toBeCloseTo(RECENCY_DECAY_PER_GAME_HOUR ** 10);
    // A game week ago is clearly faded.
    expect(recencyScore(NOW - 7 * DAY, NOW, DAY)).toBeLessThan(0.45);
  });

  test('normalisation maps to [0, 1] and never divides by zero', () => {
    expect(normalizeAll([2, 4, 6])).toEqual([0, 0.5, 1]);
    expect(normalizeAll([3, 3])).toEqual([0.5, 0.5]);
  });

  test('cosine similarity', () => {
    expect(cosineSimilarity([1, 0], [1, 0])).toBeCloseTo(1);
    expect(cosineSimilarity([1, 0], [0, 1])).toBeCloseTo(0);
    expect(cosineSimilarity([0, 0], [1, 1])).toBe(0);
  });

  test('the three factors are summed with equal weight', () => {
    const ranked = rankMemories(
      [
        { item: 'old but relevant', lastAccess: NOW - 48 * HOUR, importance: 2, relevance: 0.9 },
        { item: 'fresh and important', lastAccess: NOW, importance: 9, relevance: 0.3 },
        { item: 'dull', lastAccess: NOW - 24 * HOUR, importance: 1, relevance: 0.2 },
      ],
      NOW,
      DAY,
    );
    expect(ranked.map((r) => r.item)).toEqual(['fresh and important', 'old but relevant', 'dull']);
    const top = ranked[0];
    expect(top.score).toBeCloseTo(top.recency + top.importance + top.relevance);
    expect(top.recency).toBe(1);
    expect(top.importance).toBe(1);
  });

  test('memories without an embedding count as least relevant, not as an error', () => {
    const ranked = rankMemories(
      [
        { item: 'embedded', lastAccess: NOW, importance: 5, relevance: 0.8 },
        { item: 'not yet', lastAccess: NOW, importance: 5 },
      ],
      NOW,
      DAY,
    );
    expect(ranked[0].item).toBe('embedded');
    expect(ranked[1].relevance).toBe(0);
    expect(ranked.every((r) => Number.isFinite(r.score))).toBe(true);
  });

  test('importance is clamped to the paper’s 1–10 scale', () => {
    expect(clampImportance(0)).toBe(1);
    expect(clampImportance(42)).toBe(MAX_IMPORTANCE);
    expect(clampImportance(NaN)).toBe(5);
  });
});

describe('observations', () => {
  const name = (id: string | undefined) => ({ 'p:1': 'Ada', 'p:2': 'Bo' })[id ?? ''] ?? 'someone';
  const thing = (id: string | undefined) => (id === 'fire' ? 'Fire Making' : id ?? 'something');

  test('routine outcomes become low-importance observations; failures and walking are dropped', () => {
    expect(
      observationFromOutcome({ playerId: 'p:1', kind: 'success', action: 'gather', text: 'Gathered 5 berries.' }),
    ).toMatchObject({ importance: 2, source: 'action', kind: 'gather' });
    expect(observationFromOutcome({ playerId: 'p:1', kind: 'failure', action: 'craft', text: 'Nope.' })).toBeNull();
    expect(
      observationFromOutcome({ playerId: 'p:1', kind: 'success', action: 'gather', text: 'Walking over to gather.' }),
    ).toBeNull();
    expect(
      observationFromOutcome({ playerId: 'p:1', kind: 'observation', action: 'inherit', text: 'Bo died.' })!
        .importance,
    ).toBeGreaterThanOrEqual(8);
  });

  test('events are phrased from the witness’s point of view and matter more to those involved', () => {
    const event = { kind: 'taught', playerId: 'p:1', otherPlayerId: 'p:2', techId: 'fire' };
    const bo = observationFromEvent(event, 'p:2', name, thing)!;
    const cy = observationFromEvent(event, 'p:3', name, thing)!;
    expect(bo.description).toBe('Ada taught me Fire Making.');
    expect(cy.description).toBe('Ada taught Bo Fire Making.');
    expect(bo.importance).toBeGreaterThan(cy.importance);
    expect(observationFromEvent({ kind: 'died', playerId: 'p:1' }, 'p:1', name, thing)).toBeNull();
    expect(observationFromEvent({ kind: 'died', playerId: 'p:1', detail: 'starvation' }, 'p:2', name, thing))
      .toMatchObject({ description: 'Ada died (starvation).', importance: 9 });
  });
});
