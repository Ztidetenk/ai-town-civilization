import * as gentle from '../../data/gentle';
import {
  ITEM_IDS,
  RESOURCE_TYPES,
  RESOURCE_TYPE_IDS,
  STRUCTURES,
  STRUCTURE_TYPE_IDS,
  TECH_IDS,
} from '../../data/techTree';
import {
  MAX_INVENTORY_STACKS,
  MAX_STRUCTURES,
  RESOURCE_SEED,
  WORLD_STATE_BUDGET_BYTES,
} from '../constants';
import { Civilization, ResourceNode, generateResourceNodes, tileIsOpen } from './civilization';
import { GameId, allocGameId } from './ids';
import { SerializedWorld, World } from './world';

const map = {
  width: gentle.mapwidth,
  height: gentle.mapheight,
  objectTiles: gentle.objmap as number[][][],
};

function idAllocator<T extends 'resources' | 'structures' | 'players' | 'agents'>(type: T) {
  let n = 0;
  return () => allocGameId(type, n++) as GameId<T>;
}

function seedNodes(seed = RESOURCE_SEED) {
  return generateResourceNodes(map, seed, idAllocator('resources'));
}

describe('resource seeding', () => {
  test('places every type on open, interior, well-spaced tiles', () => {
    const nodes = seedNodes();
    const expected = RESOURCE_TYPE_IDS.reduce((n, t) => n + RESOURCE_TYPES[t].seedCount, 0);
    expect(nodes.length).toBe(expected);
    for (const type of RESOURCE_TYPE_IDS) {
      expect(nodes.filter((n) => n.type === type).length).toBe(RESOURCE_TYPES[type].seedCount);
    }
    for (const node of nodes) {
      expect(tileIsOpen(map, node.x, node.y)).toBe(true);
      expect(node.x).toBeGreaterThan(0);
      expect(node.y).toBeGreaterThan(0);
      expect(node.x).toBeLessThan(map.width - 1);
      expect(node.y).toBeLessThan(map.height - 1);
      expect(node.quantity).toBe(RESOURCE_TYPES[node.type].maxQuantity);
    }
    for (let i = 0; i < nodes.length; i++) {
      for (let j = i + 1; j < nodes.length; j++) {
        const d = Math.max(Math.abs(nodes[i].x - nodes[j].x), Math.abs(nodes[i].y - nodes[j].y));
        expect(d).toBeGreaterThanOrEqual(2);
      }
    }
  });

  test('is deterministic per seed', () => {
    const a = seedNodes().map((n) => n.serialize());
    const b = seedNodes().map((n) => n.serialize());
    const c = seedNodes(RESOURCE_SEED + 1).map((n) => n.serialize());
    expect(a).toEqual(b);
    expect(a).not.toEqual(c);
  });

  test('places fewer nodes instead of failing on a crowded map', () => {
    const tiny = { width: 4, height: 4, objectTiles: [[...Array(4)].map(() => Array(4).fill(-1))] };
    const nodes = generateResourceNodes(tiny, 1, idAllocator('resources'));
    expect(nodes.length).toBeGreaterThan(0);
    expect(nodes.length).toBeLessThanOrEqual(1);
  });

  test('regeneration is capped and fractional', () => {
    const node = new ResourceNode({ id: 'r:0', type: 'berry_bush', x: 1, y: 1, quantity: 0 });
    node.regenerate(20_000); // 1.5/min for 20s = 0.5
    expect(node.quantity).toBeCloseTo(0.5);
    expect(node.available).toBe(0);
    node.regenerate(60 * 60_000);
    expect(node.quantity).toBe(RESOURCE_TYPES.berry_bush.maxQuantity);
  });
});

describe('world serialization', () => {
  // A world document as saved before the civilization layer existed.
  const legacyWorld: SerializedWorld = {
    nextId: 3,
    conversations: [],
    players: [
      {
        id: 'p:0',
        lastInput: 0,
        position: { x: 1, y: 1 },
        facing: { dx: 1, dy: 0 },
        speed: 0,
      },
    ],
    agents: [{ id: 'a:1', playerId: 'p:0' }],
  };

  test('loads documents saved before the civilization layer', () => {
    const world = new World(legacyWorld);
    expect(world.resourceNodes.size).toBe(0);
    expect(world.structures.size).toBe(0);
    expect(world.civ.seeded).toBe(false);
    expect(world.civ.era).toBe('foraging');
    const player = world.players.get('p:0' as GameId<'players'>)!;
    expect(player.energy).toBe(100);
    expect(player.hunger).toBe(0);
    expect(player.inventory).toEqual({});
    expect(player.knownTech.size).toBe(0);
  });

  test('round-trips civilization state and drops empty stacks', () => {
    const world = new World(legacyWorld);
    const player = world.players.get('p:0' as GameId<'players'>)!;
    player.inventory = { wood: 3, stone: 0 };
    player.knownTech.add('fire');
    player.hunger = 12.3456;
    world.civ.discovered.set('fire', { by: player.id, at: 5 });
    for (const node of seedNodes().slice(0, 3)) world.resourceNodes.set(node.id, node);

    const serialized = world.serialize();
    expect(serialized.players[0].inventory).toEqual({ wood: 3 });
    expect(serialized.players[0].hunger).toBe(12.35);

    const reloaded = new World(serialized);
    expect(reloaded.serialize()).toEqual(serialized);
    expect(reloaded.civ.era).toBe('fire');
  });

  test('ignores tech IDs that no longer exist in the tree', () => {
    const civ = new Civilization({
      discovered: [{ techId: 'removed_tech', by: 'p:0', at: 1 }],
      publicKnowledge: ['removed_tech', 'fire'],
      seeded: true,
    });
    expect(civ.discovered.size).toBe(0);
    expect([...civ.publicKnowledge]).toEqual(['fire']);
  });
});

describe('world state budget', () => {
  test(`a maxed-out late-game world stays under ${WORLD_STATE_BUDGET_BYTES} bytes`, () => {
    const world = new World({ nextId: 0, conversations: [], players: [], agents: [] });
    const nextPlayer = idAllocator('players');
    const nextAgent = idAllocator('agents');
    const nextStructure = idAllocator('structures');
    for (const node of seedNodes()) world.resourceNodes.set(node.id, node);

    const fullInventory: Record<string, number> = {};
    for (const item of ITEM_IDS.slice(0, MAX_INVENTORY_STACKS)) fullInventory[item] = 99;
    const almostEverything = Object.fromEntries(TECH_IDS.slice(-6).map((t) => [t, 123.45]));

    // Upstream ships 8 agent characters; allow for a few humans on top.
    const NUM_PLAYERS = 12;
    for (let i = 0; i < NUM_PLAYERS; i++) {
      const playerId = nextPlayer();
      const agentId = nextAgent();
      const world0 = new World({
        nextId: 0,
        conversations: [],
        agents: [
          {
            id: agentId,
            playerId,
            lastCognitionAt: 1_700_000_000_000,
            goalTechId: 'scientific_method',
            inProgressOperation: { name: 'agentThink', operationId: 'o:123456', started: 1 },
          },
        ],
        players: [
          {
            id: playerId,
            lastInput: 1_700_000_000_000,
            position: { x: 12.345, y: 23.456 },
            facing: { dx: 1, dy: 0 },
            speed: 0,
            activity: { description: 'gathering', emoji: '🪓', until: 1_700_000_000_000 },
            inventory: fullInventory,
            energy: 55.55,
            hunger: 44.44,
            knownTech: [...TECH_IDS],
            researchProgress: almostEverything,
            task: {
              kind: 'build',
              structureType: 'observatory',
              x: 10,
              y: 10,
              started: 1_700_000_000_000,
              until: 1_700_000_040_000,
            },
            wellFedUntil: 1_700_000_300_000,
          },
        ],
      });
      world.players.set(playerId, world0.players.get(playerId)!);
      world.agents.set(agentId, world0.agents.get(agentId)!);
    }

    const builder = [...world.players.keys()][0];
    for (let i = 0; i < MAX_STRUCTURES; i++) {
      const type = STRUCTURE_TYPE_IDS[i % STRUCTURE_TYPE_IDS.length];
      const id = nextStructure();
      const structureWorld = new World({
        nextId: 0,
        conversations: [],
        players: [],
        agents: [],
        structures: [
          {
            id,
            type,
            x: i,
            y: i,
            builtBy: builder,
            builtAt: 1_700_000_000_000,
            fuelUntil: type === 'campfire' ? 1_700_000_600_000 : undefined,
            contents: STRUCTURES[type].storageWeight ? fullInventory : undefined,
            stock: STRUCTURES[type].produces ? 12.345 : undefined,
          },
        ],
      });
      world.structures.set(id, structureWorld.structures.get(id)!);
    }

    for (const techId of TECH_IDS) {
      world.civ.discovered.set(techId, { by: builder, at: 1_700_000_000_000 });
      world.civ.publicKnowledge.add(techId);
    }
    world.civ.seeded = true;

    const bytes = new TextEncoder().encode(JSON.stringify(world.serialize())).length;
    console.log(`Maxed-out world state: ${(bytes / 1024).toFixed(1)} KiB`);
    expect(bytes).toBeLessThan(WORLD_STATE_BUDGET_BYTES);
  });
});
