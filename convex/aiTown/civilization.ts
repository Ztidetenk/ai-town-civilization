import { Infer, ObjectType, v } from 'convex/values';
import { GameId, parseGameId, playerId } from './ids';
import {
  RESOURCE_TYPES,
  RESOURCE_TYPE_IDS,
  ResourceTypeId,
  StructureTypeId,
  TechId,
  isResourceTypeId,
  isStructureTypeId,
  isTechId,
  townEra,
} from '../../data/techTree';
import type { WorldMap } from './worldMap';
import type { Clock } from '../../data/calendar';

// Engine-side civilization state. Everything here lives in the `worlds` document and is
// loaded and saved every step, so it only holds compact IDs, coordinates and numbers.
// Names, descriptions and costs come from `data/techTree.ts`; free-form text (hypotheses,
// research logs) lives in the `researchLogs` table.

/** `item id -> count`. Item IDs are validated against `data/techTree.ts` by handlers. */
export const inventory = v.record(v.string(), v.number());
export type Inventory = Infer<typeof inventory>;

/** A multi-tick action a player is busy with. Advanced by the civilization tick. */
export const playerTask = v.union(
  v.object({
    kind: v.literal('gather'),
    // A resource node ID, or a structure ID for structures that `produce` items.
    targetId: v.string(),
    started: v.number(),
    // Game time when the next unit is gathered; 0 while still walking over.
    nextUnitAt: v.number(),
    // How many more units to gather before stopping, and how many so far.
    remaining: v.number(),
    gathered: v.number(),
  }),
  v.object({
    kind: v.literal('craft'),
    recipeId: v.string(),
    // The structure the recipe needs, if any.
    structureId: v.optional(v.string()),
    started: v.number(),
    // Completion time; 0 while still walking over.
    until: v.number(),
  }),
  v.object({
    kind: v.literal('build'),
    structureType: v.string(),
    x: v.number(),
    y: v.number(),
    started: v.number(),
    // Completion time; 0 while still walking over.
    until: v.number(),
  }),
  // Resting on a sleeping mat. Whoever has this task occupies the mat.
  v.object({
    kind: v.literal('rest'),
    structureId: v.string(),
    started: v.number(),
    until: v.number(),
  }),
  // Carving a short message on a message stone (the text is stored in `stoneMarks` on
  // completion; it only sits here for the few seconds the carving takes).
  v.object({
    kind: v.literal('mark'),
    structureId: v.string(),
    text: v.string(),
    started: v.number(),
    until: v.number(),
  }),
);
export type PlayerTask = Infer<typeof playerTask>;

// Rows the engine queues in its step diff for `saveWorld` to insert (the engine itself
// never writes tables). Shared by the diff validator and the table schemas.
export const civEventFields = {
  kind: v.union(
    v.literal('breakthrough'),
    v.literal('era'),
    v.literal('taught'),
    v.literal('built'),
    v.literal('broadcast'),
    v.literal('born'),
    v.literal('died'),
    v.literal('arrived'),
  ),
  playerId: v.optional(playerId),
  // For births: the two parents.
  parentIds: v.optional(v.array(playerId)),
  // Free-text detail, e.g. the cause of a death.
  detail: v.optional(v.string()),
  otherPlayerId: v.optional(playerId),
  // Compact IDs from `data/techTree.ts`; the UI looks up names.
  techId: v.optional(v.string()),
  era: v.optional(v.string()),
  structureType: v.optional(v.string()),
  // Engine (game) time the event happened.
  time: v.number(),
};
export type CivEvent = ObjectType<typeof civEventFields>;

export const scratchpadEntryFields = {
  playerId,
  kind: v.union(v.literal('failure'), v.literal('success'), v.literal('observation')),
  // The action name, e.g. `craft`.
  action: v.string(),
  text: v.string(),
};
export type ScratchpadEntry = ObjectType<typeof scratchpadEntryFields>;

// ---------------------------------------------------------------------------
// Resource nodes
// ---------------------------------------------------------------------------

export const serializedResourceNode = {
  id: v.string(),
  type: v.string(),
  x: v.number(),
  y: v.number(),
  // Fractional so slow regeneration accumulates between whole units.
  quantity: v.number(),
};
export type SerializedResourceNode = ObjectType<typeof serializedResourceNode>;

export class ResourceNode {
  id: GameId<'resources'>;
  type: ResourceTypeId;
  x: number;
  y: number;
  quantity: number;

  constructor(serialized: SerializedResourceNode) {
    if (!isResourceTypeId(serialized.type)) {
      throw new Error(`Invalid resource type: ${serialized.type}`);
    }
    this.id = parseGameId('resources', serialized.id);
    this.type = serialized.type;
    this.x = serialized.x;
    this.y = serialized.y;
    this.quantity = serialized.quantity;
  }

  get maxQuantity() {
    return RESOURCE_TYPES[this.type].maxQuantity;
  }

  /** Whole units available to gather right now. */
  get available() {
    return Math.floor(this.quantity);
  }

  regenerate(dtMs: number) {
    if (this.quantity >= this.maxQuantity) return;
    const perMs = RESOURCE_TYPES[this.type].regenPerMinute / 60_000;
    this.quantity = Math.min(this.maxQuantity, this.quantity + perMs * dtMs);
  }

  serialize(): SerializedResourceNode {
    // Round so sub-step float noise doesn't bloat the document.
    return {
      id: this.id,
      type: this.type,
      x: this.x,
      y: this.y,
      quantity: Math.round(this.quantity * 1000) / 1000,
    };
  }
}

// ---------------------------------------------------------------------------
// Structures
// ---------------------------------------------------------------------------

export const marketOffer = v.object({
  id: v.number(),
  sellerId: playerId,
  itemId: v.string(),
  quantity: v.number(),
  // Total price in shells for the whole lot.
  price: v.number(),
});
export type MarketOffer = Infer<typeof marketOffer>;

export const serializedStructure = {
  id: v.string(),
  type: v.string(),
  x: v.number(),
  y: v.number(),
  builtBy: playerId,
  builtAt: v.number(),
  // Campfires: game time when the fire goes out.
  fuelUntil: v.optional(v.number()),
  // Storage structures: shared contents.
  contents: v.optional(inventory),
  // Producing structures (farm plots): fractional stock that grows over time.
  stock: v.optional(v.number()),
  // Markets: goods left for sale (held by the market until bought or withdrawn).
  offers: v.optional(v.array(marketOffer)),
  nextOfferId: v.optional(v.number()),
  // Message stones: how many marks are carved, and when the latest was (texts live in the
  // `stoneMarks` table).
  markCount: v.optional(v.number()),
  lastMarkAt: v.optional(v.number()),
};
export type SerializedStructure = ObjectType<typeof serializedStructure>;

export class Structure {
  id: GameId<'structures'>;
  type: StructureTypeId;
  x: number;
  y: number;
  builtBy: GameId<'players'>;
  builtAt: number;
  fuelUntil?: number;
  contents?: Inventory;
  stock?: number;
  offers?: MarketOffer[];
  nextOfferId?: number;
  markCount?: number;
  lastMarkAt?: number;

  constructor(serialized: SerializedStructure) {
    if (!isStructureTypeId(serialized.type)) {
      throw new Error(`Invalid structure type: ${serialized.type}`);
    }
    this.id = parseGameId('structures', serialized.id);
    this.type = serialized.type;
    this.x = serialized.x;
    this.y = serialized.y;
    this.builtBy = parseGameId('players', serialized.builtBy);
    this.builtAt = serialized.builtAt;
    this.fuelUntil = serialized.fuelUntil;
    this.contents = serialized.contents;
    this.stock = serialized.stock;
    this.offers = serialized.offers;
    this.nextOfferId = serialized.nextOfferId;
    this.markCount = serialized.markCount;
    this.lastMarkAt = serialized.lastMarkAt;
  }

  serialize(): SerializedStructure {
    return {
      id: this.id,
      type: this.type,
      x: this.x,
      y: this.y,
      builtBy: this.builtBy,
      builtAt: this.builtAt,
      fuelUntil: this.fuelUntil,
      contents: this.contents,
      stock: this.stock === undefined ? undefined : Math.round(this.stock * 1000) / 1000,
      offers: this.offers,
      nextOfferId: this.nextOfferId,
      markCount: this.markCount,
      lastMarkAt: this.lastMarkAt,
    };
  }
}

// ---------------------------------------------------------------------------
// Town-wide knowledge
// ---------------------------------------------------------------------------

export const serializedCivilization = {
  // First breakthrough of each tech anywhere in town.
  discovered: v.array(v.object({ techId: v.string(), by: playerId, at: v.number() })),
  // Techs broadcast by monuments/libraries: every player knows these.
  publicKnowledge: v.array(v.string()),
  // Set once resource nodes have been seeded, so seeding is idempotent.
  seeded: v.boolean(),
  // Engine time of Day 1, 06:00 on the in-game calendar (data/calendar.ts).
  foundedAt: v.optional(v.number()),
  // Adjustable day length, re-anchored whenever it changes so the date never jumps.
  dayLengthMs: v.optional(v.number()),
  anchorTime: v.optional(v.number()),
  anchorDay: v.optional(v.number()),
  // The last game day a history snapshot was recorded for.
  lastSnapshotDay: v.optional(v.number()),
  // While fast-forwarding: the game day to stop at, and the day length to return to.
  fastForwardUntilDay: v.optional(v.number()),
  fastForwardPrevDayLengthMs: v.optional(v.number()),
  // When (engine time and game day) the current skip began, and the last finished skip,
  // for the "while you were away" summary.
  skipFromTime: v.optional(v.number()),
  skipFromDay: v.optional(v.number()),
  lastSkip: v.optional(
    v.object({ fromTime: v.number(), toTime: v.number(), fromDay: v.number(), toDay: v.number() }),
  ),
  // The game day the last wanderer joined the band.
  lastArrivalDay: v.optional(v.number()),
  // Engine time of the last civilization tick, so the calendar can pause while the
  // engine is stopped (servers off) instead of jumping ahead when it restarts.
  lastTickAt: v.optional(v.number()),
};

// One row per game day in the `civHistory` table, for the history chart.
export const civHistoryFields = {
  day: v.number(),
  population: v.number(),
  techs: v.number(),
  shells: v.number(),
  structures: v.number(),
  time: v.number(),
};
export type CivHistoryEntry = ObjectType<typeof civHistoryFields>;
export type SerializedCivilization = ObjectType<typeof serializedCivilization>;

export class Civilization {
  discovered: Map<TechId, { by: GameId<'players'>; at: number }>;
  publicKnowledge: Set<TechId>;
  seeded: boolean;
  foundedAt?: number;
  dayLengthMs?: number;
  anchorTime?: number;
  anchorDay?: number;
  lastSnapshotDay?: number;
  fastForwardUntilDay?: number;
  fastForwardPrevDayLengthMs?: number;
  skipFromTime?: number;
  skipFromDay?: number;
  lastSkip?: { fromTime: number; toTime: number; fromDay: number; toDay: number };
  lastArrivalDay?: number;
  lastTickAt?: number;

  constructor(serialized: SerializedCivilization) {
    this.discovered = new Map();
    for (const d of serialized.discovered) {
      // Drop IDs that no longer exist in the tech tree rather than failing to load.
      if (isTechId(d.techId)) {
        this.discovered.set(d.techId, { by: parseGameId('players', d.by), at: d.at });
      }
    }
    this.publicKnowledge = new Set(serialized.publicKnowledge.filter(isTechId));
    this.seeded = serialized.seeded;
    this.foundedAt = serialized.foundedAt;
    this.dayLengthMs = serialized.dayLengthMs;
    this.anchorTime = serialized.anchorTime;
    this.anchorDay = serialized.anchorDay;
    this.lastSnapshotDay = serialized.lastSnapshotDay;
    this.fastForwardUntilDay = serialized.fastForwardUntilDay;
    this.fastForwardPrevDayLengthMs = serialized.fastForwardPrevDayLengthMs;
    this.skipFromTime = serialized.skipFromTime;
    this.skipFromDay = serialized.skipFromDay;
    this.lastSkip = serialized.lastSkip;
    this.lastArrivalDay = serialized.lastArrivalDay;
    this.lastTickAt = serialized.lastTickAt;
  }

  /** Calendar state for data/calendar.ts (founded "now" if the world predates it). */
  clock(now: number): Clock {
    return {
      foundedAt: this.foundedAt ?? now,
      dayLengthMs: this.dayLengthMs,
      anchorTime: this.anchorTime,
      anchorDay: this.anchorDay,
    };
  }

  setClock(clock: Clock) {
    this.foundedAt = clock.foundedAt;
    this.dayLengthMs = clock.dayLengthMs;
    this.anchorTime = clock.anchorTime;
    this.anchorDay = clock.anchorDay;
  }

  static empty(): Civilization {
    return new Civilization({ discovered: [], publicKnowledge: [], seeded: false });
  }

  get era() {
    return townEra(this.discovered.keys());
  }

  serialize(): SerializedCivilization {
    return {
      discovered: [...this.discovered.entries()].map(([techId, d]) => ({
        techId,
        by: d.by,
        at: d.at,
      })),
      publicKnowledge: [...this.publicKnowledge],
      seeded: this.seeded,
      foundedAt: this.foundedAt,
      dayLengthMs: this.dayLengthMs,
      anchorTime: this.anchorTime,
      anchorDay: this.anchorDay,
      lastSnapshotDay: this.lastSnapshotDay,
      fastForwardUntilDay: this.fastForwardUntilDay,
      fastForwardPrevDayLengthMs: this.fastForwardPrevDayLengthMs,
      skipFromTime: this.skipFromTime,
      skipFromDay: this.skipFromDay,
      lastSkip: this.lastSkip,
      lastArrivalDay: this.lastArrivalDay,
      lastTickAt: this.lastTickAt,
    };
  }
}

// ---------------------------------------------------------------------------
// Seeding
// ---------------------------------------------------------------------------

/** Small deterministic PRNG so a given seed always produces the same map. */
export function mulberry32(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** True if no object layer occupies the tile. */
export function tileIsOpen(map: Pick<WorldMap, 'width' | 'height' | 'objectTiles'>, x: number, y: number) {
  if (x < 0 || y < 0 || x >= map.width || y >= map.height) return false;
  return map.objectTiles.every((layer) => layer[x][y] === -1);
}

/** Minimum Chebyshev distance between seeded nodes, so they don't clump into walls. */
const MIN_NODE_SPACING = 2;

/**
 * Picks open tiles for every resource type's `seedCount` nodes. Nodes stay off the map's
 * outer ring and at least MIN_NODE_SPACING apart. If the map is too crowded, fewer nodes
 * are placed rather than failing.
 */
export function generateResourceNodes(
  map: Pick<WorldMap, 'width' | 'height' | 'objectTiles'>,
  seed: number,
  allocId: () => GameId<'resources'>,
  // Only seed these types (e.g. ones added after the world was created), keeping clear of
  // anything already on the map.
  options: { types?: readonly ResourceTypeId[]; avoid?: Array<{ x: number; y: number }> } = {},
): ResourceNode[] {
  const rng = mulberry32(seed);
  const open: Array<{ x: number; y: number }> = [];
  for (let x = 1; x < map.width - 1; x++) {
    for (let y = 1; y < map.height - 1; y++) {
      if (tileIsOpen(map, x, y)) open.push({ x, y });
    }
  }
  // Fisher-Yates shuffle with the seeded RNG.
  for (let i = open.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [open[i], open[j]] = [open[j], open[i]];
  }
  const placed: ResourceNode[] = [];
  const avoid = options.avoid ?? [];
  let cursor = 0;
  for (const type of options.types ?? RESOURCE_TYPE_IDS) {
    const def = RESOURCE_TYPES[type];
    for (let n = 0; n < def.seedCount; n++) {
      while (cursor < open.length) {
        const tile = open[cursor++];
        const tooClose = [...placed, ...avoid].some(
          (p) => Math.max(Math.abs(p.x - tile.x), Math.abs(p.y - tile.y)) < MIN_NODE_SPACING,
        );
        if (tooClose) continue;
        placed.push(
          new ResourceNode({
            id: allocId(),
            type,
            x: tile.x,
            y: tile.y,
            quantity: def.maxQuantity,
          }),
        );
        break;
      }
    }
  }
  return placed;
}
