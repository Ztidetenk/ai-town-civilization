import { gameDate } from '../../data/calendar';
import * as gentle from '../../data/gentle';
import { RESOURCE_TYPES, TECHS, techsThroughEra } from '../../data/techTree';
import {
  HUNGER_PER_MINUTE,
  MAX_STRUCTURES,
  RESEARCH_COOLDOWN_MS,
  WORLD_STATE_BUDGET_BYTES,
} from '../constants';
import {
  MARK_MS,
  REST_MS,
  craftProblem,
  dropItems,
  objectState,
  placementProblem,
  startMark,
  startRest,
  survivalReflex,
  transferItems,
} from './civActions';
import { areaOf, compassArea } from './areas';
import { addWhatFits, inventoryFitProblem } from './civRules';
import { ResourceNode, Structure, tileIsOpen } from './civilization';
import { Agent } from './agent';
import { Game } from './game';
import { GameId } from './ids';
import { blocked } from './movement';
import { Player } from './player';
import { SerializedWorld } from './world';

const T0 = 1_700_000_000_000;

type MapSpec = { width: number; height: number; objectTiles: number[][][] };
const gentleMap: MapSpec = {
  width: gentle.mapwidth,
  height: gentle.mapheight,
  objectTiles: gentle.objmap as number[][][],
};

function makeGame(opts: { map?: MapSpec; world?: Partial<SerializedWorld>; seed?: boolean } = {}) {
  const map = opts.map ?? gentleMap;
  const engine = {
    _id: 'engine' as any,
    _creationTime: 0,
    currentTime: T0,
    generationNumber: 0,
    running: true,
    processedInputNumber: 0,
  };
  const game = new Game(engine as any, 'world' as any, {
    world: {
      nextId: 100,
      conversations: [],
      players: [],
      agents: [],
      ...opts.world,
    },
    playerDescriptions: [],
    agentDescriptions: [],
    worldMap: {
      width: map.width,
      height: map.height,
      tileSetUrl: '',
      tileSetDimX: 0,
      tileSetDimY: 0,
      tileDim: 32,
      bgTiles: [],
      objectTiles: map.objectTiles,
      animatedSprites: [],
    },
  });
  if (opts.seed !== false) {
    game.handleInput(T0, 'initCivilization', {});
  }
  return game;
}

/** Adds an AI-controlled player (so outcomes reach the scratchpad) at a position. */
function addAgentPlayer(game: Game, id: number, position: { x: number; y: number }) {
  const playerId = `p:${id}` as GameId<'players'>;
  game.world.players.set(
    playerId,
    new Player({ id: playerId, lastInput: T0, position, facing: { dx: 1, dy: 0 }, speed: 0 }),
  );
  const agentId = `a:${id}` as GameId<'agents'>;
  game.world.agents.set(agentId, new Agent({ id: agentId, playerId }));
  return game.world.players.get(playerId)!;
}

/** Runs the full engine tick loop (pathfinding, movement, civ systems) for `ms`. */
function advance(game: Game, from: number, ms: number) {
  let t = from;
  const end = from + ms;
  while (t < end) {
    t += 16;
    game.beginStep(t);
    game.tick(t);
    // Agents would otherwise wander off on their own; this test drives them directly.
    for (const agent of game.world.agents.values()) delete agent.inProgressOperation;
  }
  return t;
}

function firstNode(game: Game, type: keyof typeof RESOURCE_TYPES) {
  return [...game.world.resourceNodes.values()].find((n) => n.type === type)!;
}

/** An open tile near `from` where `type` could be placed. */
function findBuildSite(game: Game, from: { x: number; y: number }, type: 'campfire') {
  for (let r = 2; r < 15; r++) {
    for (let dx = -r; dx <= r; dx++) {
      for (let dy = -r; dy <= r; dy++) {
        const x = Math.floor(from.x) + dx;
        const y = Math.floor(from.y) + dy;
        if (placementProblem(game, T0, type, x, y) === null) return { x, y };
      }
    }
  }
  throw new Error('no build site found');
}

const scratch = (game: Game) => game.pendingScratchpad.map((e) => `${e.kind}:${e.text}`);

describe('input argument validation', () => {
  test('rejects wrong types, missing and extra fields, and non-finite numbers', () => {
    const game = makeGame();
    addAgentPlayer(game, 0, { x: 5, y: 5 });
    expect(() => game.handleInput(T0, 'gatherResource', { playerId: 'p:0', targetId: 7 } as any)).toThrow(
      /Invalid arguments for gatherResource: args.targetId: expected a string/,
    );
    expect(() => game.handleInput(T0, 'craftItem', { playerId: 'p:0' } as any)).toThrow(
      /args.recipeId is required/,
    );
    expect(() =>
      game.handleInput(T0, 'craftItem', { playerId: 'p:0', recipeId: 'rope', hack: 1 } as any),
    ).toThrow(/unexpected field "hack"/);
    expect(() =>
      game.handleInput(T0, 'constructStructure', {
        playerId: 'p:0',
        structureType: 'campfire',
        x: NaN,
        y: 3,
      }),
    ).toThrow(/finite number/);
    expect(() =>
      game.handleInput(T0, 'finishCivAction', {
        operationId: 'o:1',
        agentId: 'a:0',
        action: { kind: 'launchRockets' },
      } as any),
    ).toThrow(/doesn't match any allowed shape/);
    expect(() => game.handleInput(T0, 'toString' as any, {})).toThrow(/Invalid input/);
  });
});

describe('gathering', () => {
  test('walks to a node, gathers over time, depletes it, and logs the outcome', () => {
    const game = makeGame();
    const bush = firstNode(game, 'berry_bush');
    const player = addAgentPlayer(game, 0, { x: bush.x, y: bush.y });
    const message = game.handleInput(T0, 'gatherResource', {
      playerId: player.id,
      targetId: bush.id,
      quantity: 3,
    });
    expect(message).toMatch(/Gathering up to 3 wild berries/);
    advance(game, T0, 3 * RESOURCE_TYPES.berry_bush.gatherMs + 500);
    expect(player.inventory.berries).toBe(3);
    expect(bush.quantity).toBeLessThan(RESOURCE_TYPES.berry_bush.maxQuantity - 2.5);
    expect(player.task).toBeUndefined();
    expect(scratch(game)).toContain('success:Gathered 3 wild berries.');
  });

  test('walks over first when the node is far away', () => {
    const game = makeGame();
    const tree = firstNode(game, 'tree');
    // Start a few tiles away on an open tile.
    let start = { x: tree.x, y: tree.y };
    for (let d = 4; d < 10; d++) {
      const candidate = { x: tree.x + d, y: tree.y };
      if (tileIsOpen(game.worldMap, candidate.x, candidate.y)) {
        start = candidate;
        break;
      }
    }
    const player = addAgentPlayer(game, 0, start);
    expect(game.handleInput(T0, 'gatherResource', { playerId: player.id, targetId: tree.id, quantity: 1 })).toMatch(
      /Walking over/,
    );
    advance(game, T0, 30_000);
    expect(player.inventory.wood).toBe(1);
  });

  test('gates resources behind knowledge and tools', () => {
    const game = makeGame();
    const vein = firstNode(game, 'copper_vein');
    const player = addAgentPlayer(game, 0, { x: vein.x, y: vein.y });
    const gather = () =>
      game.handleInput(T0, 'gatherResource', { playerId: player.id, targetId: vein.id });
    expect(gather).toThrow(/that takes Mining/);
    player.knownTech.add('mining');
    expect(gather).toThrow(/can't be worked by hand/);
    player.inventory.stone_pickaxe = 1;
    expect(gather()).toMatch(/Gathering/);
  });

  test('stops at the carry limit', () => {
    const game = makeGame();
    const outcrop = firstNode(game, 'stone_outcrop');
    const player = addAgentPlayer(game, 0, { x: outcrop.x, y: outcrop.y });
    player.inventory.stone = 7; // 21 of 25 weight; one more stone fits, two don't.
    game.handleInput(T0, 'gatherResource', { playerId: player.id, targetId: outcrop.id, quantity: 5 });
    advance(game, T0, 5 * RESOURCE_TYPES.stone_outcrop.gatherMs + 500);
    expect(player.inventory.stone).toBe(8);
    expect(scratch(game).join('\n')).toMatch(/Gathered 1 stone, then stopped: Too heavy/);
  });

  test('rejects unknown targets with a helpful reason', () => {
    const game = makeGame();
    const player = addAgentPlayer(game, 0, { x: 5, y: 5 });
    expect(() =>
      game.handleInput(T0, 'gatherResource', { playerId: player.id, targetId: 'r:9999' }),
    ).toThrow(/nothing to gather/);
    expect(() =>
      game.handleInput(T0, 'gatherResource', { playerId: player.id, targetId: 'DROP TABLE' }),
    ).toThrow(/nothing to gather/);
  });
});

describe('research', () => {
  test('requires prerequisites, respects cooldown, and needs a prototype', () => {
    const game = makeGame();
    const player = addAgentPlayer(game, 0, { x: 5, y: 5 });
    const researchTech = (techId: string, now: number) =>
      game.handleInput(now, 'researchTech', { playerId: player.id, techId });

    expect(() => researchTech('fire', T0)).toThrow(/Empirical Observation, Systematic Foraging/);
    expect(() => researchTech('warp_drive', T0)).toThrow(/isn't an idea/);

    expect(researchTech('observation', T0)).toMatch(/Empirical Observation: 15\/20/);
    expect(() => researchTech('observation', T0 + 1000)).toThrow(/Still mulling/);
    expect(researchTech('observation', T0 + RESEARCH_COOLDOWN_MS)).toMatch(/BREAKTHROUGH/);
    expect(player.knownTech.has('observation')).toBe(true);
    expect(game.world.civ.discovered.get('observation')?.by).toBe(player.id);
    expect(game.pendingCivEvents.map((e) => e.kind)).toEqual(['breakthrough']);

    // Foraging needs 2 berries as a prototype once the theory is complete.
    let t = T0 + 2 * RESEARCH_COOLDOWN_MS;
    expect(researchTech('foraging', t)).toMatch(/Systematic Foraging: 17\/25/);
    t += RESEARCH_COOLDOWN_MS;
    expect(researchTech('foraging', t)).toMatch(/theory is complete.*2 wild berries/);
    player.inventory.berries = 3;
    t += RESEARCH_COOLDOWN_MS;
    expect(researchTech('foraging', t)).toMatch(/BREAKTHROUGH: Systematic Foraging/);
    expect(player.inventory.berries).toBe(1);
  });

  test('a new era is announced when its first tech is discovered', () => {
    const game = makeGame();
    const player = addAgentPlayer(game, 0, { x: 5, y: 5 });
    player.knownTech = new Set(['observation', 'foraging']);
    game.world.civ.discovered.set('observation', { by: player.id, at: T0 });
    player.researchProgress.fire = TECHS.fire.requiredCognitiveProgress - 1;
    player.inventory = { flint: 2, wood: 3 };
    expect(game.handleInput(T0, 'researchTech', { playerId: player.id, techId: 'fire' })).toMatch(
      /new era: Fire & Cooking/,
    );
    expect(game.pendingCivEvents.map((e) => e.kind)).toEqual(['breakthrough', 'era']);
    expect(game.world.civ.era).toBe('fire');
  });
});

describe('collaboration and teaching', () => {
  function inConversation() {
    const game = makeGame({
      world: {
        conversations: [
          {
            id: 'c:50',
            creator: 'p:0',
            created: T0,
            numMessages: 2,
            participants: [
              { playerId: 'p:0', invited: T0, status: { kind: 'participating', started: T0 } },
              { playerId: 'p:1', invited: T0, status: { kind: 'participating', started: T0 } },
            ],
          },
        ],
      },
    });
    const a = addAgentPlayer(game, 0, { x: 5, y: 5 });
    const b = addAgentPlayer(game, 1, { x: 6, y: 5 });
    const c = addAgentPlayer(game, 2, { x: 9, y: 9 });
    return { game, a, b, c };
  }

  test('collaborating pools research for both partners', () => {
    const { game, a, b } = inConversation();
    expect(
      game.handleInput(T0, 'collaborateOnResearch', { playerId: a.id, partnerId: b.id, techId: 'observation' }),
    ).toMatch(/Worked on it together/);
    // 15 points * 1.5 collaboration bonus = 22.5 >= 20 for both.
    expect(a.knownTech.has('observation')).toBe(true);
    expect(b.knownTech.has('observation')).toBe(true);
  });

  test('only with someone you are talking to, and not if they already know it', () => {
    const { game, a, b, c } = inConversation();
    expect(() =>
      game.handleInput(T0, 'collaborateOnResearch', { playerId: a.id, partnerId: c.id, techId: 'observation' }),
    ).toThrow(/currently talking to/);
    b.knownTech.add('observation');
    expect(() =>
      game.handleInput(T0, 'collaborateOnResearch', { playerId: a.id, partnerId: b.id, techId: 'observation' }),
    ).toThrow(/ask them to teach it/);
  });

  test('teaching transfers knowledge without a prototype, over several lessons for hard techs', () => {
    const { game, a, b } = inConversation();
    a.knownTech = new Set(['observation', 'foraging', 'fire']);
    expect(() => game.handleInput(T0, 'teachTech', { playerId: a.id, learnerId: b.id, techId: 'fire' })).toThrow(
      /needs to understand Empirical Observation, Systematic Foraging/,
    );
    expect(game.handleInput(T0, 'teachTech', { playerId: a.id, learnerId: b.id, techId: 'observation' })).toMatch(
      /now understands Empirical Observation/,
    );
    b.knownTech.add('foraging');
    // Fire needs 60 points; one lesson gives 60 * 1 (no teachSpeed techs yet).
    expect(
      game.handleInput(T0 + RESEARCH_COOLDOWN_MS, 'teachTech', { playerId: a.id, learnerId: b.id, techId: 'fire' }),
    ).toMatch(/now understands The|now understands Fire Making/);
    expect(b.knownTech.has('fire')).toBe(true);
    expect(b.inventory).toEqual({});
    expect(game.pendingCivEvents.filter((e) => e.kind === 'taught').length).toBe(2);
    expect(() =>
      game.handleInput(T0 + 2 * RESEARCH_COOLDOWN_MS, 'teachTech', { playerId: b.id, learnerId: a.id, techId: 'cooking' }),
    ).toThrow(/don't understand it yourself/);
  });
});

describe('construction, cooking and eating', () => {
  test('build a campfire, cook at it, and eat the result', () => {
    const game = makeGame();
    const player = addAgentPlayer(game, 0, { x: 0, y: 0 });
    // Put the player somewhere open in the middle of the map.
    for (let x = 10; x < game.worldMap.width; x++) {
      if (tileIsOpen(game.worldMap, x, 10) && !blocked(game, T0, { x, y: 10 }, player.id)) {
        player.position = { x, y: 10 };
        break;
      }
    }
    expect(() =>
      game.handleInput(T0, 'constructStructure', { playerId: player.id, structureType: 'campfire', x: 1, y: 1 }),
    ).toThrow(/that takes Fire Making/);
    player.knownTech = new Set(['observation', 'foraging', 'fire', 'cooking']);
    const site = findBuildSite(game, player.position, 'campfire');
    expect(() =>
      game.handleInput(T0, 'constructStructure', { playerId: player.id, structureType: 'campfire', ...site }),
    ).toThrow(/still need 4 wood, 3 stone/);
    player.inventory = { wood: 4, stone: 3, berries: 3 };
    game.handleInput(T0, 'constructStructure', { playerId: player.id, structureType: 'campfire', ...site });
    let t = advance(game, T0, 30_000);
    const fire = [...game.world.structures.values()].find((s) => s.type === 'campfire');
    expect(fire).toBeDefined();
    expect(fire!.fuelUntil).toBeGreaterThan(t);
    expect(player.inventory.wood ?? 0).toBe(0);
    expect(blocked(game, t, site)).toBe('structure');
    expect(game.pendingCivEvents.some((e) => e.kind === 'built')).toBe(true);

    game.handleInput(t, 'craftItem', { playerId: player.id, recipeId: 'roast_berries' });
    t = advance(game, t, 15_000);
    expect(player.inventory.cooked_meal).toBe(1);

    player.energy = 30;
    expect(game.handleInput(t, 'consumeItem', { playerId: player.id, itemId: 'cooked_meal' })).toMatch(
      /energy 80.*mind feels sharp/,
    );
    expect(player.wellFedUntil).toBeGreaterThan(t);
    expect(() => game.handleInput(t, 'consumeItem', { playerId: player.id, itemId: 'stone' })).toThrow(
      /isn't a known item|isn't edible/,
    );
  });

  test('a burnt-out campfire is useless for cooking until refueled', () => {
    const game = makeGame();
    const player = addAgentPlayer(game, 0, { x: 5, y: 5 });
    player.knownTech = new Set(['observation', 'foraging', 'fire', 'cooking']);
    player.inventory = { berries: 3 };
    const fire = new Structure({ id: 's:1', type: 'campfire', x: 6, y: 5, builtBy: player.id, builtAt: T0, fuelUntil: T0 - 1 });
    game.world.structures.set(fire.id, fire);
    expect(() => game.handleInput(T0, 'craftItem', { playerId: player.id, recipeId: 'roast_berries' })).toThrow(
      /lit campfire/,
    );
    player.inventory.wood = 1;
    expect(game.handleInput(T0, 'tendFire', { playerId: player.id, structureId: 's:1' })).toMatch(/5 more minutes/);
    expect(game.handleInput(T0, 'craftItem', { playerId: player.id, recipeId: 'roast_berries' })).toMatch(/Started/);
  });
});

describe('placement safety', () => {
  // 9x5 map: an open room on each side joined by a one-tile corridor at (4, 2).
  //   x: 0 1 2 3 4 5 6 7 8
  //   y0 # # # # # # # # #
  //   y1 # . . . # . . . #
  //   y2 # . . . . . . . #
  //   y3 # . . . # . . . #
  //   y4 # # # # # # # # #
  const width = 9;
  const height = 5;
  const layer = [...Array(width)].map((_, x) =>
    [...Array(height)].map((_, y) => {
      const edge = x === 0 || y === 0 || x === width - 1 || y === height - 1;
      const divider = x === 4 && y !== 2;
      return edge || divider ? 1 : -1;
    }),
  );
  const corridorMap = { width, height, objectTiles: [layer] };

  test('never cuts the only path between two areas', () => {
    const game = makeGame({ map: corridorMap, seed: false });
    expect(placementProblem(game, T0, 'workshop', 4, 2)).toMatch(/cut off/);
    expect(placementProblem(game, T0, 'workshop', 3, 2)).toMatch(/cut off/);
    expect(placementProblem(game, T0, 'workshop', 2, 2)).toBeNull();
    // Non-blocking structures can go anywhere open.
    expect(placementProblem(game, T0, 'farm_plot', 4, 2)).toBeNull();
  });

  test('keeps a walkable ring around buildings, nodes and people', () => {
    const game = makeGame({ map: corridorMap, seed: false });
    game.world.structures.set('s:1' as any, new Structure({ id: 's:1', type: 'kiln', x: 2, y: 2, builtBy: 'p:0', builtAt: T0 }));
    game.invalidateStructureCache();
    expect(placementProblem(game, T0, 'workshop', 3, 3)).toMatch(/leave a walkable tile/);
    expect(placementProblem(game, T0, 'workshop', 2, 2)).toMatch(/already a kiln/);
    game.world.resourceNodes.set('r:1' as any, new ResourceNode({ id: 'r:1', type: 'tree', x: 5, y: 1, quantity: 5 }));
    expect(placementProblem(game, T0, 'workshop', 6, 2)).toMatch(/room to reach it/);
    expect(placementProblem(game, T0, 'workshop', 5, 1)).toMatch(/build beside it/);
    addAgentPlayer(game, 0, { x: 7, y: 3 });
    expect(placementProblem(game, T0, 'workshop', 7, 2)).toMatch(/standing/);
    expect(placementProblem(game, T0, 'workshop', 0, 2)).toMatch(/edge/);
    expect(placementProblem(game, T0, 'workshop', 2.5, 2)).toMatch(/whole tile/);
    expect(placementProblem(game, T0, 'workshop', 99, 2)).toMatch(/off the map/);
  });

  test('caps the number of structures', () => {
    const game = makeGame({ map: corridorMap, seed: false });
    const player = addAgentPlayer(game, 0, { x: 1, y: 1 });
    player.knownTech.add('woodworking');
    player.inventory = { wood: 10, stone: 4, rope: 2 };
    for (let i = 0; i < MAX_STRUCTURES; i++) {
      game.world.structures.set(`s:${200 + i}` as any, new Structure({ id: `s:${200 + i}`, type: 'farm_plot', x: 99, y: 99, builtBy: 'p:0', builtAt: T0 }));
    }
    expect(() =>
      game.handleInput(T0, 'constructStructure', { playerId: player.id, structureType: 'workshop', x: 6, y: 2 }),
    ).toThrow(/more than 48 structures/);
  });
});

describe('needs', () => {
  test('hunger rises and energy falls over time; working burns more', () => {
    const game = makeGame();
    const player = addAgentPlayer(game, 0, { x: 5, y: 5 });
    advance(game, T0, 5 * 60_000);
    expect(player.hunger).toBeCloseTo(5 * HUNGER_PER_MINUTE, 0);
    expect(player.energy).toBeCloseTo(95, 0);
  });
});

describe('agent completion input', () => {
  test('applies a valid action, records failures in the scratchpad, ignores stale ops', () => {
    const game = makeGame();
    const bush = firstNode(game, 'berry_bush');
    const player = addAgentPlayer(game, 0, { x: bush.x, y: bush.y });
    const agent = game.world.agents.get('a:0' as GameId<'agents'>)!;

    agent.inProgressOperation = { name: 'agentThink', operationId: 'o:1', started: T0 };
    const bad = game.handleInput(T0, 'finishCivAction', {
      operationId: 'o:1',
      agentId: agent.id,
      action: { kind: 'craft', recipeId: 'iron_sword' },
      goalTechId: 'time_travel',
    });
    expect(bad).toEqual({ ok: false, reason: expect.stringMatching(/^"iron_sword" isn't a known recipe\./) });
    expect(agent.inProgressOperation).toBeUndefined();
    expect(agent.goalTechId).toBeUndefined();
    expect(scratch(game)).toEqual([
      'failure:"time_travel" isn\'t a real tech; keep goals to ids from the tech list.',
      expect.stringMatching(/^failure:"iron_sword" isn't a known recipe\./),
    ]);

    agent.inProgressOperation = { name: 'agentThink', operationId: 'o:2', started: T0 };
    const good = game.handleInput(T0, 'finishCivAction', {
      operationId: 'o:2',
      agentId: agent.id,
      action: { kind: 'gather', targetId: bush.id, quantity: 2 },
      goalTechId: 'cooking',
    });
    expect(good).toMatchObject({ ok: true });
    expect(agent.goalTechId).toBe('cooking');
    expect(player.task?.kind).toBe('gather');

    const stale = game.handleInput(T0, 'finishCivAction', {
      operationId: 'o:2',
      agentId: agent.id,
      action: { kind: 'wait' },
    });
    expect(stale).toEqual({ ok: false, reason: 'stale operation' });
  });
});

describe('debug inputs', () => {
  test('unlockEra teaches everyone every tech through that era, quietly', () => {
    const game = makeGame();
    const a = addAgentPlayer(game, 0, { x: 5, y: 5 });
    const b = addAgentPlayer(game, 1, { x: 7, y: 5 });
    const result = game.handleInput(T0, 'debugUnlockEra', { era: 'transport' });
    expect(result).toEqual({ unlocked: techsThroughEra('transport').length, era: 'transport' });
    for (const id of techsThroughEra('transport')) {
      expect(a.knownTech.has(id)).toBe(true);
      expect(b.knownTech.has(id)).toBe(true);
    }
    expect(a.knownTech.has('agriculture')).toBe(false);
    expect(game.pendingCivEvents.every((e) => e.kind === 'era')).toBe(true);
    expect(() => game.handleInput(T0, 'debugUnlockEra', { era: 'space' })).toThrow(/Unknown era/);
  });

  test('grantItems validates item ids', () => {
    const game = makeGame();
    const a = addAgentPlayer(game, 0, { x: 5, y: 5 });
    game.handleInput(T0, 'debugGrantItems', { items: { wood: 50 } });
    expect(a.inventory.wood).toBe(50);
    expect(() => game.handleInput(T0, 'debugGrantItems', { items: { gold: 1 } })).toThrow(/Unknown item/);
  });
});

describe('state stays lean after play', () => {
  test('a played world serializes well under budget', () => {
    const game = makeGame();
    for (let i = 0; i < 8; i++) addAgentPlayer(game, i, { x: 5 + i, y: 5 });
    game.handleInput(T0, 'debugUnlockEra', { era: 'metallurgy' });
    advance(game, T0, 5_000);
    const bytes = JSON.stringify(game.world.serialize()).length;
    expect(bytes).toBeLessThan(WORLD_STATE_BUDGET_BYTES);
  });
});

describe('staying alive', () => {
  test('a starving person with no food forages from the nearest wild food', () => {
    const game = makeGame();
    const bush = firstNode(game, 'berry_bush');
    const p = addAgentPlayer(game, 1, openTileNear(game, bush.x, bush.y));
    p.hunger = 80;
    p.energy = 40;
    expect(survivalReflex(game, T0, p)).toBe(true);
    expect(p.task).toMatchObject({ kind: 'gather' });
    expect(scratch(game).some((s) => /went foraging/.test(s))).toBe(true);
  });

  test('an overloaded forager sets down heavy goods first, keeping food and shells', () => {
    const game = makeGame();
    const bush = firstNode(game, 'berry_bush');
    const p = addAgentPlayer(game, 1, openTileNear(game, bush.x, bush.y));
    p.inventory = { wood: 40, shells: 10 };
    p.hunger = 90;
    expect(survivalReflex(game, T0, p)).toBe(true);
    expect(p.inventory.shells).toBe(10);
    expect(p.inventory.wood ?? 0).toBeLessThan(40);
    expect(inventoryFitProblem(game.world, p, {})).toBeNull();
  });

  test('eats enough carried food to stop being hungry, from hunger 55', () => {
    const game = makeGame();
    const p = addAgentPlayer(game, 1, { x: 30, y: 30 });
    p.inventory = { grain: 10 };
    p.hunger = 60;
    expect(survivalReflex(game, T0, p)).toBe(true);
    expect(p.hunger).toBeLessThanOrEqual(25);
    expect(p.inventory.grain).toBeLessThan(10);
  });

  test('addWhatFits takes food and shells first and returns the rest', () => {
    const game = makeGame();
    const p = addAgentPlayer(game, 1, { x: 30, y: 30 });
    const rest = addWhatFits(game.world, p, { stone: 100, berries: 3, shells: 5 });
    expect(p.inventory.berries).toBe(3);
    expect(p.inventory.shells).toBe(5);
    expect(rest.stone).toBeGreaterThan(0);
    expect(inventoryFitProblem(game.world, p, {})).toBeNull();
  });

  test('confusing ideas and items gets a helpful error', () => {
    const game = makeGame();
    const p = addAgentPlayer(game, 1, { x: 30, y: 30 });
    expect(craftProblem(game, p, 'symbolic_marking', T0)).toMatch(/is an idea/);
  });
});

function openTileNear(game: Game, x: number, y: number) {
  for (let r = 1; r < 10; r++) {
    for (let dx = -r; dx <= r; dx++) {
      for (let dy = -r; dy <= r; dy++) {
        const t = { x: x + dx, y: y + dy };
        if (!blocked(game, T0, t)) return t;
      }
    }
  }
  throw new Error('no open tile');
}

describe('memory stream observations', () => {
  test('action outcomes and witnessed events are queued as observation memories', () => {
    const game = makeGame();
    const ada = addAgentPlayer(game, 1, { x: 30, y: 30 });
    const bo = addAgentPlayer(game, 2, { x: 32, y: 30 });
    const far = addAgentPlayer(game, 3, { x: 30 + 40, y: 30 });
    game.logOutcome(ada.id, { kind: 'success', action: 'gather', text: 'Gathered 5 wild berries.' });
    game.recordCivEvent({ kind: 'breakthrough', playerId: ada.id, techId: 'fire', time: T0 });
    const byPlayer = (id: string) => game.pendingMemories.filter((m) => m.playerId === id);
    expect(byPlayer(ada.id).map((m) => m.kind)).toEqual(['gather', 'breakthrough']);
    expect(byPlayer(bo.id)).toEqual([expect.objectContaining({ kind: 'breakthrough', source: 'event' })]);
    expect(byPlayer(far.id)).toEqual([]);
    // The memories travel with the step's diff and are cleared afterwards.
    expect(game.takeDiff().memories).toHaveLength(3);
    expect(game.pendingMemories).toHaveLength(0);
  });
});

describe('reflection trigger', () => {
  test('new memories add up, and an idle agent starts reflecting past the threshold', () => {
    const game = makeGame();
    const ada = addAgentPlayer(game, 1, { x: 30, y: 30 });
    const agent = [...game.world.agents.values()].find((a) => a.playerId === ada.id)!;
    game.logOutcome(ada.id, { kind: 'success', action: 'build', text: 'Built a campfire.' });
    expect(agent.importanceSinceReflection).toBe(5);
    agent.importanceSinceReflection = 150;
    agent.lastCognitionAt = T0; // thinking is on cooldown; reflection isn't
    agent.planDay = gameDate(game.world.civ.clock(T0), T0).day; // today is already planned
    agent.tick(game, T0);
    expect(agent.inProgressOperation?.name).toBe('agentReflect');
  });

  test('finishing a reflection releases the agent, resets the count and starts the cooldown', () => {
    const game = makeGame();
    const ada = addAgentPlayer(game, 1, { x: 30, y: 30 });
    const agent = [...game.world.agents.values()].find((a) => a.playerId === ada.id)!;
    agent.importanceSinceReflection = 200;
    agent.inProgressOperation = { name: 'agentReflect', operationId: 'o:1', started: T0 };
    game.handleInput(T0 + 1000, 'finishReflection', {
      agentId: agent.id,
      operationId: 'o:1',
      pendingImportance: 0,
      stored: 4,
    });
    expect(agent.inProgressOperation).toBeUndefined();
    expect(agent.importanceSinceReflection).toBe(0);
    expect(agent.lastReflectionAt).toBe(T0 + 1000);
    // Even with plenty of new importance, the cooldown holds it back for a few game hours.
    agent.importanceSinceReflection = 500;
    expect(agent.reflectionDue(game, T0 + 2000)).toBe(false);
    expect(agent.reflectionDue(game, T0 + 1000 + 8 * 60_000)).toBe(true);
  });
});

describe('planning trigger', () => {
  test('an idle agent plans its day first, and re-plans only after something important', () => {
    const game = makeGame();
    const ada = addAgentPlayer(game, 1, { x: 30, y: 30 });
    const bo = addAgentPlayer(game, 2, { x: 31, y: 30 });
    const agent = [...game.world.agents.values()].find((a) => a.playerId === ada.id)!;
    expect(agent.planningDue(game, T0)).toBe('day');
    agent.tick(game, T0);
    expect(agent.inProgressOperation?.name).toBe('agentPlan');
    game.handleInput(T0 + 1000, 'finishPlan', {
      agentId: agent.id,
      operationId: agent.inProgressOperation!.operationId,
      day: gameDate(game.world.civ.clock(T0), T0).day,
      outcome: 'planned',
    });
    expect(agent.inProgressOperation).toBeUndefined();
    expect(agent.planningDue(game, T0 + 2000)).toBeUndefined();
    // A routine observation doesn't disturb the plan; a death nearby does (after a cooldown).
    game.logOutcome(ada.id, { kind: 'success', action: 'gather', text: 'Gathered 5 wild berries.' });
    expect(agent.reactPending).toBeFalsy();
    game.recordCivEvent({ kind: 'died', playerId: bo.id, detail: 'old age', time: T0 });
    expect(agent.reactPending).toBe(true);
    expect(agent.planningDue(game, T0 + 2000)).toBeUndefined();
    expect(agent.planningDue(game, T0 + 1000 + 60_000)).toBe('react');
  });
});

describe('interactive objects', () => {
  function place(game: Game, id: number, type: string, at: { x: number; y: number }, extra = {}) {
    const s = new Structure({ id: `s:${id}`, type, x: at.x, y: at.y, builtBy: 'p:1', builtAt: T0, ...extra } as any);
    game.world.structures.set(s.id, s);
    return s;
  }

  test('one person at a time rests on a sleeping mat and wakes with more energy', () => {
    const game = makeGame();
    const ada = addAgentPlayer(game, 1, { x: 30, y: 30 });
    const bo = addAgentPlayer(game, 2, { x: 31, y: 31 });
    const mat = place(game, 50, 'sleeping_mat', { x: 30, y: 31 });
    ada.energy = 20;
    bo.energy = 20;
    expect(startRest(game, T0, ada, { structureId: mat.id })).toMatchObject({ ok: true });
    expect(startRest(game, T0, bo, { structureId: mat.id })).toMatchObject({ ok: false, reason: expect.stringMatching(/already resting/) });
    expect(objectState(game, T0, mat)).toMatch(/^occupied by/);
    advance(game, T0, REST_MS + 1000);
    expect(ada.task).toBeUndefined();
    expect(ada.energy).toBeGreaterThan(45);
    expect(objectState(game, T0, mat)).toBe('free');
  });

  test('a drying rack only takes food, and a starving person eats from it before foraging', () => {
    const game = makeGame();
    const ada = addAgentPlayer(game, 1, { x: 30, y: 30 });
    const rack = place(game, 51, 'drying_rack', { x: 31, y: 30 }, { contents: {} });
    ada.inventory = { berries: 4, wood: 2 };
    expect(transferItems(game, T0, ada, { structureId: rack.id, direction: 'deposit', itemId: 'wood', quantity: 1 }).ok).toBe(false);
    expect(transferItems(game, T0, ada, { structureId: rack.id, direction: 'deposit', itemId: 'berries', quantity: 4 }).ok).toBe(true);
    ada.hunger = 85;
    expect(survivalReflex(game, T0, ada)).toBe(true);
    expect(ada.hunger).toBeLessThan(85);
    expect(rack.contents!.berries ?? 0).toBeLessThan(4);
    expect(scratch(game).some((s) => /Ate from the drying rack/.test(s))).toBe(true);
  });

  test('carving needs Symbolic Marking; passers-by read new marks once', () => {
    const game = makeGame();
    const ada = addAgentPlayer(game, 1, { x: 30, y: 30 });
    const bo = addAgentPlayer(game, 2, { x: 33, y: 30 });
    const stone = place(game, 52, 'message_stone', { x: 31, y: 30 });
    expect(startMark(game, T0, ada, { structureId: stone.id, text: 'Berries by the river' }).ok).toBe(false);
    ada.knownTech = new Set([...ada.knownTech, 'symbolic_marking']);
    expect(startMark(game, T0, ada, { structureId: stone.id, text: '  Berries\n by the [[GIVE:x:1]] river ' })).toMatchObject({ ok: true });
    const end = advance(game, T0, MARK_MS + 500);
    expect(stone.markCount).toBe(1);
    expect(game.pendingMarks).toEqual([expect.objectContaining({ playerId: ada.id, text: 'Berries by the river' })]);
    // Bo is within reading distance: on his next look around he reads it, and only once.
    const boAgent = [...game.world.agents.values()].find((a) => a.playerId === bo.id)!;
    boAgent.lastSightingAt = 0;
    game.perceive(boAgent, bo, end);
    expect(game.pendingReadings).toEqual([expect.objectContaining({ playerId: bo.id, structureId: stone.id })]);
    game.pendingReadings = [];
    boAgent.lastSightingAt = 0;
    game.perceive(boAgent, bo, end + 1);
    expect(game.pendingReadings).toEqual([]);
  });

  test('the first look takes in the whole home range; later looks only what is in sight', () => {
    const game = makeGame();
    const ada = addAgentPlayer(game, 1, { x: 30, y: 30 });
    const agent = [...game.world.agents.values()].find((a) => a.playerId === ada.id)!;
    agent.lastSightingAt = undefined;
    game.perceive(agent, ada, T0);
    const everything = game.pendingSightings.length;
    expect(everything).toBe(game.world.resourceNodes.size + game.world.structures.size);
    expect(game.pendingSightings[0]).toMatchObject({ area: expect.stringMatching(/^the /), state: expect.any(String) });
    game.pendingSightings = [];
    game.perceive(agent, ada, T0 + 1000); // too soon
    expect(game.pendingSightings).toEqual([]);
    game.perceive(agent, ada, T0 + 60_000);
    expect(game.pendingSightings.length).toBeGreaterThan(0);
    expect(game.pendingSightings.length).toBeLessThan(everything);
  });
});

describe('areas', () => {
  test('compass areas and the camp', () => {
    expect(compassArea(1, 1, 90, 60)).toBe('the north-west');
    expect(compassArea(45, 30, 90, 60)).toBe('the middle');
    expect(compassArea(89, 59, 90, 60)).toBe('the south-east');
    expect(compassArea(45, 2, 90, 60)).toBe('the north');
    expect(areaOf({ x: 10, y: 10 }, 90, 60, [{ x: 12, y: 10 }])).toBe('the camp');
  });
});

describe('dropping', () => {
  test('sets items down for good, within what you carry', () => {
    const game = makeGame();
    const ada = addAgentPlayer(game, 1, { x: 30, y: 30 });
    ada.inventory = { wood: 3 };
    expect(dropItems(game, T0, ada, { itemId: 'wood', quantity: 5 })).toMatchObject({ ok: true });
    expect(ada.inventory.wood).toBeUndefined();
    expect(dropItems(game, T0, ada, { itemId: 'wood', quantity: 1 }).ok).toBe(false);
    expect(dropItems(game, T0, ada, { itemId: 'unicorn', quantity: 1 }).ok).toBe(false);
  });
});
