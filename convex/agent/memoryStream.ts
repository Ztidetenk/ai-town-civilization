// The memory stream's pure rules (Park et al. 2023, "Generative Agents", section 4.1):
// what an agent observes, how important it is, and how memories are ranked for retrieval.
// Nothing here touches the database or the LLM, so it can be unit tested and shared by the
// engine (which writes observations) and the agent actions (which retrieve them).

/** Per game hour since a memory was last accessed (the paper's decay factor). */
export const RECENCY_DECAY_PER_GAME_HOUR = 0.995;

/** Weights for the three retrieval factors. The paper uses 1 for all three. */
export const RETRIEVAL_WEIGHTS = { recency: 1, importance: 1, relevance: 1 };

/** Importance runs from 1 (mundane) to 10 (life-changing), as in the paper. */
export const MIN_IMPORTANCE = 1;
export const MAX_IMPORTANCE = 10;

/** Observation memories kept per person; older ones go unless a reflection cites them. */
export const MAX_OBSERVATIONS_PER_PLAYER = 300;

/** How far (in tiles) people notice what others around them do. */
export const PERCEPTION_RADIUS = 10;

export function clampImportance(n: number) {
  if (!Number.isFinite(n)) return 5;
  return Math.min(MAX_IMPORTANCE, Math.max(MIN_IMPORTANCE, Math.round(n)));
}

/** Game hours between two engine timestamps at the given day length. */
export function gameHoursBetween(from: number, to: number, dayLengthMs: number) {
  return Math.max(0, to - from) / (dayLengthMs / 24);
}

export function recencyScore(lastAccess: number, now: number, dayLengthMs: number) {
  return RECENCY_DECAY_PER_GAME_HOUR ** gameHoursBetween(lastAccess, now, dayLengthMs);
}

export function cosineSimilarity(a: number[], b: number[]) {
  let dot = 0;
  let na = 0;
  let nb = 0;
  for (let i = 0; i < Math.min(a.length, b.length); i++) {
    dot += a[i] * b[i];
    na += a[i] * a[i];
    nb += b[i] * b[i];
  }
  return na === 0 || nb === 0 ? 0 : dot / Math.sqrt(na * nb);
}

/** Min-max normalisation to [0, 1]. When every value is equal they all score 0.5. */
export function normalizeAll(values: number[]) {
  const min = Math.min(...values);
  const max = Math.max(...values);
  return values.map((v) => (max - min < 1e-12 ? 0.5 : (v - min) / (max - min)));
}

export type RetrievalCandidate<T> = {
  item: T;
  lastAccess: number;
  importance: number;
  /** Cosine similarity to the query, or undefined if the memory has no embedding yet. */
  relevance?: number;
};

export type ScoredMemory<T> = {
  item: T;
  recency: number;
  importance: number;
  relevance: number;
  score: number;
};

/**
 * Ranks candidates by the paper's retrieval score: each factor is min-max normalised over
 * the candidate set and the weighted sum decides the order. Memories without an embedding
 * yet count as the least relevant candidate.
 */
export function rankMemories<T>(
  candidates: RetrievalCandidate<T>[],
  now: number,
  dayLengthMs: number,
  weights = RETRIEVAL_WEIGHTS,
): ScoredMemory<T>[] {
  if (candidates.length === 0) return [];
  const recency = normalizeAll(candidates.map((c) => recencyScore(c.lastAccess, now, dayLengthMs)));
  const importance = normalizeAll(candidates.map((c) => c.importance));
  // Not embedded yet: treat as unrelated (cosine 0), or as the least related if any
  // candidate scores below that.
  const known = candidates.map((c) => c.relevance).filter((r): r is number => r !== undefined);
  const floor = Math.min(0, ...known);
  const relevance = normalizeAll(candidates.map((c) => c.relevance ?? floor));
  return candidates
    .map((c, i) => ({
      item: c.item,
      recency: recency[i],
      importance: importance[i],
      relevance: relevance[i],
      score:
        weights.recency * recency[i] +
        weights.importance * importance[i] +
        weights.relevance * relevance[i],
    }))
    .sort((a, b) => b.score - a.score);
}

// ---------------------------------------------------------------------------
// Observations
// ---------------------------------------------------------------------------

export type Observation = {
  playerId: string;
  description: string;
  importance: number;
  /** What produced it: the person's own action, or something they saw happen. */
  source: 'action' | 'event';
  kind: string;
};

// Engine-scored importance, so routine observations never cost an LLM call.
const ACTION_IMPORTANCE: Record<string, number> = {
  inherit: 8,
  forage: 4,
  eat: 2,
  gather: 2,
  craft: 3,
  build: 5,
  research: 4,
  collaborate: 5,
  teach: 5,
  learn: 6,
  give: 3,
  sell: 3,
  buy: 3,
  tendFire: 2,
  store: 1,
  rest: 2,
  mark: 5,
};

/**
 * Turns an action outcome into an observation memory, or null if it's noise (failures,
 * plain walking, "starting to" messages): failures already live in the scratchpad.
 */
export function observationFromOutcome(entry: {
  playerId: string;
  kind: 'failure' | 'success' | 'observation';
  action: string;
  text: string;
}): Observation | null {
  if (entry.kind === 'failure' || entry.action === 'move' || entry.action === 'wait') return null;
  if (/^(walking|invited them)/i.test(entry.text)) return null;
  let importance = ACTION_IMPORTANCE[entry.action] ?? 3;
  if (/breakthrough|discover/i.test(entry.text)) importance = Math.max(importance, 8);
  if (/died|starv/i.test(entry.text)) importance = Math.max(importance, 8);
  return {
    playerId: entry.playerId,
    description: entry.text,
    importance: clampImportance(importance),
    source: 'action',
    kind: entry.action,
  };
}

export type CivEventLike = {
  kind: string;
  playerId?: string;
  otherPlayerId?: string;
  parentIds?: string[];
  techId?: string;
  structureType?: string;
  era?: string;
  detail?: string;
};

const EVENT_IMPORTANCE: Record<string, number> = {
  died: 9,
  born: 8,
  arrived: 7,
  era: 9,
  breakthrough: 7,
  built: 5,
  taught: 4,
  broadcast: 5,
};

/**
 * What a witness remembers of a town event, phrased from their point of view. `name` and
 * `thing` turn ids into readable names.
 */
export function observationFromEvent(
  event: CivEventLike,
  witness: string,
  name: (id: string | undefined) => string,
  thing: (id: string | undefined) => string,
): Observation | null {
  const who = event.playerId === witness ? 'I' : name(event.playerId);
  const other = event.otherPlayerId === witness ? 'me' : name(event.otherPlayerId);
  let description: string;
  switch (event.kind) {
    case 'died':
      if (event.playerId === witness) return null;
      description = `${who} died${event.detail ? ` (${event.detail})` : ''}.`;
      break;
    case 'born': {
      const parents = (event.parentIds ?? [])
        .map((p) => (p === witness ? 'me' : name(p)))
        .join(' and ');
      description =
        event.playerId === witness ? `I was born to ${parents}.` : `${who} was born to ${parents}.`;
      break;
    }
    case 'arrived':
      description =
        event.playerId === witness ? 'I joined the band from afar.' : `${who} came from afar and joined the band.`;
      break;
    case 'breakthrough':
      description = `${who} worked out ${thing(event.techId)}.`;
      break;
    case 'era':
      description = `The band entered a new era: ${thing(event.era)}.`;
      break;
    case 'built':
      description = `${who} built a ${thing(event.structureType)}.`;
      break;
    case 'taught':
      description = `${who} taught ${other} ${thing(event.techId)}.`;
      break;
    case 'broadcast':
      description = `${who} made ${thing(event.techId)} known to everyone.`;
      break;
    default:
      return null;
  }
  const involved = event.playerId === witness || event.otherPlayerId === witness;
  const base = EVENT_IMPORTANCE[event.kind] ?? 4;
  return {
    playerId: witness,
    description,
    importance: clampImportance(involved ? base + 1 : base),
    source: 'event',
    kind: event.kind,
  };
}
