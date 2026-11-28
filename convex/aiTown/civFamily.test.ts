import * as gentle from '../../data/gentle';
import { FAST_FORWARD_DAY_MS, GAME_DAY_MS, dayLength, gameDate } from '../../data/calendar';
import { isFastForwarding, spendTimeTogether, startFastForward, tickFastForward } from './fastForward';
import { proveReflex } from './civActions';
import { RESOURCE_TYPES, RESOURCE_TYPE_IDS, goodsValue, itemValue } from '../../data/techTree';
import { ELDER_AGE_DAYS, MAX_POPULATION, RESEARCH_COOLDOWN_MS } from '../constants';
import {
  buildCognitionContext,
  buildCognitionMessages,
  extractResearchTag,
  isHoarding,
  parseDecision,
  roomMakingDrop,
} from '../agent/cognition';
import { Agent } from './agent';
import { ageOf, birthProblem, considerBirth, lifeStage, lifespanDays, tickLife, tickNewcomers } from './civFamily';
import { Structure, tileIsOpen } from './civilization';
import { Conversation } from './conversation';
import { Game } from './game';
import { GameId } from './ids';
import { blocked } from './movement';
import { Player } from './player';
import { PlayerDescription } from './playerDescription';

const T0 = 1_700_000_000_000;

function makeGame(seed = true) {
  const engine = { _id: 'e', _creationTime: 0, currentTime: T0, generationNumber: 0, running: true, processedInputNumber: 0 };
  const game = new Game(engine as any, 'w' as any, {
    world: { nextId: 100, conversations: [], players: [], agents: [] },
    playerDescriptions: [],
    agentDescriptions: [],
    worldMap: {
      width: gentle.mapwidth,
      height: gentle.mapheight,
      tileSetUrl: '',
      tileSetDimX: 0,
      tileSetDimY: 0,
      tileDim: 32,
      bgTiles: [],
      objectTiles: gentle.objmap as number[][][],
      animatedSprites: [],
    },
  });
  if (seed) game.handleInput(T0, 'initCivilization', {});
  return game;
}

let nextSprite = 1;
function addPerson(game: Game, n: number, name: string, position: { x: number; y: number }) {
  const playerId = `p:${n}` as GameId<'players'>;
  game.world.players.set(playerId, new Player({ id: playerId, lastInput: T0, position, facing: { dx: 1, dy: 0 }, speed: 0 }));
  game.playerDescriptions.set(
    playerId,
    new PlayerDescription({ playerId, name, character: `f${nextSprite++}`, description: '' }),
  );
  const agentId = `a:${n}` as GameId<'agents'>;
  game.world.agents.set(agentId, new Agent({ id: agentId, playerId }));
  return game.world.players.get(playerId)!;
}

function openTileNear(game: Game, x: number, y: number) {
  for (let r = 0; r < 20; r++) {
    for (let dx = -r; dx <= r; dx++) {
      for (let dy = -r; dy <= r; dy++) {
        const t = { x: x + dx, y: y + dy };
        if (tileIsOpen(game.worldMap, t.x, t.y) && !blocked(game, T0, t)) return t;
      }
    }
  }
  throw new Error('no open tile');
}

/** Two band members finishing a real conversation next to a lit campfire. */
function familyScene() {
  nextSprite = 1;
  const game = makeGame();
  const home = openTileNear(game, 20, 14);
  const ada = addPerson(game, 0, 'Ada', home);
  const bo = addPerson(game, 1, 'Bo', openTileNear(game, home.x + 2, home.y));
  ada.knownTech = new Set(['observation', 'foraging', 'fire']);
  bo.knownTech = new Set(['observation', 'fire', 'stone_knapping']);
  const fire = new Structure({
    id: 's:1',
    type: 'campfire',
    x: home.x,
    y: home.y + 3,
    builtBy: ada.id,
    builtAt: T0,
    fuelUntil: T0 + 600_000,
  });
  game.world.structures.set(fire.id, fire);
  const conversation = new Conversation({
    id: 'c:9',
    creator: ada.id,
    created: T0,
    numMessages: 4,
    participants: [
      { playerId: ada.id, invited: T0, status: { kind: 'participating', started: T0 } },
      { playerId: bo.id, invited: T0, status: { kind: 'participating', started: T0 } },
    ],
  });
  game.world.conversations.set(conversation.id, conversation);
  return { game, ada, bo, fire, conversation };
}

const always = () => 0;
const never = () => 0.99;

describe('births', () => {
  test('a well-fed pair by the fire can have a child who inherits shared knowledge', () => {
    const { game, ada, bo, conversation } = familyScene();
    considerBirth(game, T0, conversation, always);
    expect(game.world.players.size).toBe(3);
    const child = [...game.world.players.values()].find((p) => p.id !== ada.id && p.id !== bo.id)!;
    expect([...child.knownTech].sort()).toEqual(['fire', 'observation']);
    expect(child.bornDay).toBeCloseTo(0);
    expect(child.parents).toEqual([ada.id, bo.id]);
    const desc = game.playerDescriptions.get(child.id)!;
    expect(desc.name).toBe('Ash');
    expect(desc.description).toMatch(/born on Day 1 of Spring, Year 1 to Ada and Bo/);
    // A sprite nobody else uses.
    expect(['f1', 'f2']).not.toContain(desc.character);
    expect([...game.world.agents.values()].some((a) => a.playerId === child.id)).toBe(true);
    expect(game.descriptionsModified).toBe(true);
    expect(game.pendingCivEvents.at(-1)).toMatchObject({ kind: 'born', playerId: child.id, parentIds: [ada.id, bo.id] });
    expect(ada.energy).toBe(75);
    expect(ada.lastBirthDay).toBeCloseTo(0);
    expect(blocked(game, T0, child.position, child.id)).toBeNull();
  });

  test('ending a conversation goes through the hook, and chance can say no', () => {
    const { game, ada, conversation } = familyScene();
    const random = Math.random;
    Math.random = never;
    try {
      conversation.leave(game, T0, ada);
    } finally {
      Math.random = random;
    }
    expect(game.world.conversations.size).toBe(0);
    expect(game.world.players.size).toBe(2);
  });

  test('needs food, rest, a burning fire, a real conversation, and respects cooldown and cap', () => {
    let s = familyScene();
    expect(birthProblem(s.game, T0, s.ada, s.bo)).toBeNull();

    s.ada.hunger = 60;
    expect(birthProblem(s.game, T0, s.ada, s.bo)).toMatch(/well fed/);

    s = familyScene();
    s.fire.fuelUntil = T0 - 1;
    expect(birthProblem(s.game, T0, s.ada, s.bo)).toMatch(/campfire/);

    s = familyScene();
    s.ada.lastBirthDay = -0.5;
    expect(birthProblem(s.game, T0, s.ada, s.bo)).toMatch(/too recently/);
    expect(birthProblem(s.game, T0 + GAME_DAY_MS, s.ada, s.bo)).toBeNull();

    s = familyScene();
    s.conversation.numMessages = 1;
    considerBirth(s.game, T0, s.conversation, always);
    expect(s.game.world.players.size).toBe(2);

    s = familyScene();
    for (let i = 2; i < MAX_POPULATION; i++) addPerson(s.game, i, `X${i}`, openTileNear(s.game, 10 + i * 2, 30));
    expect(birthProblem(s.game, T0, s.ada, s.bo)).toMatch(/limit of 8/);
  });
});

describe('giving and money', () => {
  test('shells can be handed to a conversation partner, and the tag is parsed from messages', () => {
    const { game, ada, bo } = familyScene();
    ada.inventory = { shells: 10 };
    expect(game.handleInput(T0, 'giveItem', { playerId: ada.id, recipientId: bo.id, itemId: 'shells', quantity: 4 })).toBe(
      'Gave 4 shells.',
    );
    expect(ada.inventory.shells).toBe(6);
    expect(bo.inventory.shells).toBe(4);
    expect(() =>
      game.handleInput(T0, 'giveItem', { playerId: ada.id, recipientId: bo.id, itemId: 'shells', quantity: 50 }),
    ).toThrow(/don't have 50 shells/);

    expect(extractResearchTag('Here, for the flint. [[GIVE:shells:3]]')).toEqual({
      text: 'Here, for the flint.',
      gift: { itemId: 'shells', quantity: 3 },
    });
    expect(extractResearchTag('Take these [[GIVE:Wild berries:2]] [[TEACH:fire]]')).toEqual({
      text: 'Take these',
      gift: { itemId: 'berries', quantity: 2 },
      research: { kind: 'teach', techId: 'fire' },
    });
  });

  test('gifts attached to a conversation message are applied before leaving', () => {
    const { game, ada, bo } = familyScene();
    ada.inventory = { shells: 5 };
    const agent = [...game.world.agents.values()].find((a) => a.playerId === ada.id)!;
    agent.inProgressOperation = { name: 'agentGenerateMessage', operationId: 'o:1', started: T0 };
    game.handleInput(T0, 'agentFinishSendingMessage', {
      agentId: agent.id,
      conversationId: 'c:9',
      timestamp: T0,
      operationId: 'o:1',
      leaveConversation: false,
      gift: { itemId: 'shells', quantity: 2 },
    });
    expect(bo.inventory.shells).toBe(2);
    expect(game.pendingScratchpad.map((e) => e.text)).toContain('Ada gave you 2 shells.');
  });
});

describe('calendar and new resources in existing worlds', () => {
  test('init adds resource types missing from an already-seeded world, and dates it', () => {
    const game = makeGame(false);
    game.world.civ.seeded = true; // an old world seeded before shell beds existed
    game.handleInput(T0, 'initCivilization', {});
    expect(game.world.civ.foundedAt).toBe(T0);
    const counts = new Map<string, number>();
    for (const n of game.world.resourceNodes.values()) counts.set(n.type, (counts.get(n.type) ?? 0) + 1);
    for (const t of RESOURCE_TYPE_IDS) expect(counts.get(t)).toBe(RESOURCE_TYPES[t].seedCount);
    expect(game.handleInput(T0, 'initCivilization', {})).toEqual({ seeded: 0 });
  });

  test('prompts carry the date, money and population', () => {
    const { game, ada } = familyScene();
    ada.inventory = { shells: 7 };
    const ctx = buildCognitionContext(
      {
        world: game.world.serialize(),
        map: game.worldMap,
        playerId: ada.id,
        names: { 'p:0': 'Ada', 'p:1': 'Bo' },
        identity: '',
        plan: '',
        scratchpad: [],
      },
      T0 + GAME_DAY_MS / 4,
    );
    const system = buildCognitionMessages(ctx, [])[0].content as string;
    expect(system).toMatch(/It is Day 1 of Spring, Year 1, 12:00 \(day\)\. The band has 2 people\./);
    expect(system).toMatch(/Money: 7 shells/);
    expect(system).toMatch(/may start a family/);
  });
});

function contextFor(
  game: Game,
  playerId: string,
  now: number,
  extra: Partial<Parameters<typeof buildCognitionContext>[0]> = {},
) {
  return buildCognitionContext(
    {
      world: game.world.serialize(),
      map: game.worldMap,
      playerId,
      names: { 'p:0': 'Ada', 'p:1': 'Bo', 'p:2': 'Cy' },
      identity: '',
      plan: '',
      scratchpad: [],
      ...extra,
    },
    now,
  );
}

describe('ageing and death', () => {
  test('founders arrive as adults, children grow up, and elders emerge with age', () => {
    const { game, ada } = familyScene();
    tickLife(game, T0);
    expect(ada.bornDay).toBe(-16);
    expect(lifeStage(game, ada, T0)).toBe('adult');
    ada.bornDay = -1;
    expect(lifeStage(game, ada, T0)).toBe('child');
    ada.bornDay = -ELDER_AGE_DAYS;
    expect(lifeStage(game, ada, T0)).toBe('elder');
    expect(ageOf(game, ada, T0 + 2 * GAME_DAY_MS)).toBe(ELDER_AGE_DAYS + 2);
  });

  test('children and elders cannot start families', () => {
    const { game, ada, bo } = familyScene();
    ada.bornDay = -1;
    bo.bornDay = -16;
    expect(birthProblem(game, T0, ada, bo)).toMatch(/adults in their prime/);
    ada.bornDay = -ELDER_AGE_DAYS;
    expect(birthProblem(game, T0, ada, bo)).toMatch(/adults in their prime/);
  });

  test('old age is fatal; belongings pass to a child, and the death is recorded', () => {
    const { game, ada, bo, conversation } = familyScene();
    const cy = addPerson(game, 2, 'Cy', openTileNear(game, 30, 30));
    cy.parents = [ada.id, bo.id];
    // Old age only takes people from a band bigger than BAND_FLOOR.
    addPerson(game, 3, 'Di', openTileNear(game, 34, 30));
    addPerson(game, 4, 'Ed', openTileNear(game, 26, 30));
    ada.inventory = { shells: 9, flint: 2 };
    ada.bornDay = -lifespanDays(ada.id);
    tickLife(game, T0);
    expect(game.world.players.has(ada.id)).toBe(false);
    expect([...game.world.agents.values()].some((a) => a.playerId === ada.id)).toBe(false);
    // Her conversation with Bo ended with her.
    expect(game.world.conversations.has(conversation.id)).toBe(false);
    expect(cy.inventory).toEqual({ shells: 9, flint: 2 });
    expect(game.pendingCivEvents.at(-1)).toMatchObject({
      kind: 'died',
      playerId: ada.id,
      otherPlayerId: cy.id,
      detail: expect.stringMatching(/^old age, aged \d+ days$/),
    });
    expect(game.pendingScratchpad.some((e) => e.playerId === cy.id && /inherited/.test(e.text))).toBe(true);
  });

  test('a full day of starvation is fatal, but recovering in time resets it', () => {
    const { game, ada, bo } = familyScene();
    addPerson(game, 2, 'Cy', openTileNear(game, 30, 30));
    ada.energy = 0;
    ada.hunger = 100;
    tickLife(game, T0);
    expect(ada.starvingSinceDay).toBeCloseTo(0);
    ada.energy = 10; // ate something
    tickLife(game, T0 + GAME_DAY_MS / 2);
    expect(ada.starvingSinceDay).toBeUndefined();
    bo.energy = 0;
    bo.hunger = 100;
    tickLife(game, T0 + GAME_DAY_MS / 2);
    tickLife(game, T0 + 1.6 * GAME_DAY_MS);
    expect(game.world.players.has(bo.id)).toBe(false);
    expect(game.pendingCivEvents.at(-1)?.detail).toMatch(/^starvation/);
  });

  test('nobody dies if it would leave fewer than two people', () => {
    const { game, ada } = familyScene();
    ada.bornDay = -1000;
    tickLife(game, T0);
    expect(game.world.players.has(ada.id)).toBe(true);
  });

  test('elders teach half again as well', () => {
    const { game, ada, bo } = familyScene();
    ada.knownTech.add('pottery');
    bo.knownTech.add('foraging');
    game.handleInput(T0, 'teachTech', { playerId: ada.id, learnerId: bo.id, techId: 'pottery' });
    const adult = bo.researchProgress.pottery;
    delete bo.researchProgress.pottery;
    ada.bornDay = -ELDER_AGE_DAYS;
    game.handleInput(T0 + RESEARCH_COOLDOWN_MS, 'teachTech', { playerId: ada.id, learnerId: bo.id, techId: 'pottery' });
    expect(bo.researchProgress.pottery).toBeCloseTo(adult * 1.5);
  });
});

describe('game speed and history', () => {
  test('changing the day length keeps the date and changes how fast days pass', () => {
    const { game } = familyScene();
    const later = T0 + 2 * GAME_DAY_MS;
    expect(game.today(later)).toBeCloseTo(2);
    game.handleInput(later, 'setDayLength', { minutes: 2 });
    expect(game.today(later)).toBeCloseTo(2);
    expect(game.today(later + 2 * 60_000)).toBeCloseTo(3);
    expect(() => game.handleInput(later, 'setDayLength', { minutes: 5 })).toThrow(/2, 4, 8, 16/);
  });

  test('one history snapshot is recorded per game day', () => {
    const { game, ada } = familyScene();
    ada.inventory = { shells: 4 };
    game.world.civ.lastArrivalDay = 0; // no wanderer joins during this test
    game.tick(T0);
    game.tick(T0 + 1000);
    expect(game.pendingCivHistory).toEqual([
      expect.objectContaining({ day: 1, population: 2, shells: 4, structures: 1 }),
    ]);
    // Tick through the day (one big jump would look like the servers were off).
    for (let t = T0 + 60_000; t <= T0 + GAME_DAY_MS; t += 60_000) game.tick(t);
    expect(game.pendingCivHistory.map((h) => h.day)).toEqual([1, 2]);
  });

  test('the calendar pauses while the engine is stopped', () => {
    const { game } = familyScene();
    game.tick(T0);
    const before = game.today(T0);
    const later = T0 + 10 * 60 * 60_000; // servers off overnight
    game.tick(later);
    expect(game.today(later)).toBeCloseTo(before, 3);
  });
});

describe('agent suggestions for fire and family', () => {
  test('without a burning fire, those who know fire are steered to build or fetch for one', () => {
    const { game, ada, fire } = familyScene();
    game.world.structures.delete(fire.id);
    ada.knownTech = new Set(['observation', 'foraging', 'fire']);
    let ctx = contextFor(game, ada.id, T0);
    expect(ctx.suggestion?.action).toMatchObject({ kind: 'gather' });
    expect(ctx.suggestion?.why).toMatch(/needs a burning fire/);
    ada.inventory = { wood: 4, stone: 3 };
    ctx = contextFor(game, ada.id, T0);
    expect(ctx.suggestion?.action).toMatchObject({ kind: 'build', structureType: 'campfire' });
  });

  test('a burnt-out fire nearby gets relit', () => {
    const { game, ada, fire } = familyScene();
    fire.fuelUntil = T0 - 1;
    ada.knownTech = new Set(['observation', 'foraging', 'fire']);
    ada.inventory = { wood: 2 };
    ada.position = { x: fire.x, y: fire.y - 1 };
    expect(contextFor(game, ada.id, T0).suggestion?.action).toEqual({ kind: 'tendFire', structureId: fire.id });
  });

  test('eligible adults by a burning fire are nudged to spend time together', () => {
    const { game, ada, bo } = familyScene();
    game.world.conversations.clear();
    expect(contextFor(game, ada.id, T0).suggestion).toMatchObject({
      action: { kind: 'talk', playerId: bo.id },
      why: expect.stringMatching(/start a family/),
    });
  });

  test('prompts carry age and life stage, and the worth of goods', () => {
    const { game, ada } = familyScene();
    ada.inventory = { shells: 2, flint: 3 };
    ada.bornDay = -ELDER_AGE_DAYS;
    const system = buildCognitionMessages(contextFor(game, ada.id, T0), [])[0].content as string;
    expect(system).toMatch(new RegExp(String.raw`You are ${ELDER_AGE_DAYS} days old \(elder\)\. As an elder`));
    expect(system).toMatch(new RegExp(`Money: 2 shells; your goods are worth about ${3 * itemValue('flint')} shells`));
  });
});

describe('repairing malformed decisions', () => {
  const action = (text: string) => {
    const r = parseDecision(text);
    if (!r.ok) throw new Error(r.reason);
    return r.decision.action;
  };

  test('handles the shapes smaller models produce', () => {
    expect(action('{"action":"research","techId":"fire"}')).toEqual({ kind: 'research', techId: 'fire' });
    expect(action('{"thought":"x","action":"research fire"}')).toEqual({ kind: 'research', techId: 'fire' });
    expect(action('{"action":"craft(stone axe)"}')).toEqual({ kind: 'craft', recipeId: 'stone_axe' });
    expect(action('{"action":{"type":"collect","target":"r:4","quantity":2}}')).toEqual({
      kind: 'gather',
      targetId: 'r:4',
      quantity: 2,
    });
    expect(action('{"action":{"kind":"Walk","position":{"x":3,"y":9}}}')).toEqual({ kind: 'move', x: 3, y: 9 });
    expect(action('{"action":{"kind":"talk","id":"p:2"}}')).toEqual({ kind: 'talk', playerId: 'p:2' });
    expect(action('{"action":{"kind":"rest"}}')).toEqual({ kind: 'wait' });
  });

  test('still rejects nonsense with a reason', () => {
    expect(parseDecision('{"action":"fly to the moon"}').ok).toBe(false);
    expect(parseDecision('{"action":{"kind":"build","structureType":"campfire"}}').ok).toBe(false);
  });
});

describe('prices', () => {
  test('shells are the unit and crafted goods cost more than their inputs', () => {
    expect(itemValue('shells')).toBe(1);
    expect(itemValue('berries')).toBeGreaterThanOrEqual(1);
    expect(itemValue('rope')).toBeGreaterThan(itemValue('fiber') * 3 - 1);
    expect(itemValue('cart')).toBeGreaterThan(itemValue('wheel') * 2);
    expect(goodsValue({ shells: 50, flint: 2 })).toBe(2 * itemValue('flint'));
  });
});

describe('knowledge spreading', () => {
  test('a long conversation passes some understanding each way, even without a lesson', () => {
    const { game, ada, bo, conversation } = familyScene();
    // Ada knows Foraging (25 points) and Bo doesn't; Bo knows Stone Knapping (50) and Ada
    // doesn't. Each picks up 30 points of the other's idea.
    conversation.leave(game, T0, ada);
    expect(bo.knownTech.has('foraging')).toBe(true);
    expect(ada.knownTech.has('stone_knapping')).toBe(false);
    expect(ada.researchProgress.stone_knapping).toBe(30);
    expect(game.pendingScratchpad.some((e) => e.playerId === ada.id && /some Stone Knapping \(30\/50\)/.test(e.text))).toBe(true);
    expect(game.pendingScratchpad.some((e) => e.playerId === bo.id && /came to understand Systematic Foraging/.test(e.text))).toBe(true);
  });

  test('passive learning completes an idea once enough has been understood', () => {
    const { game, ada, bo, conversation } = familyScene();
    ada.researchProgress.stone_knapping = 40; // needs 50
    conversation.leave(game, T0, ada);
    expect(ada.knownTech.has('stone_knapping')).toBe(true);
    expect(game.pendingCivEvents.some((e) => e.kind === 'taught' && e.playerId === ada.id && e.otherPlayerId === bo.id)).toBe(true);
  });

  test('short conversations pass nothing on', () => {
    const { game, ada, conversation } = familyScene();
    conversation.numMessages = 2;
    conversation.leave(game, T0, ada);
    expect(ada.researchProgress.stone_knapping).toBeUndefined();
  });

  test('agents are nudged to learn from, or teach, whoever is nearby', () => {
    const { game, ada, bo, fire } = familyScene();
    game.world.conversations.clear();
    game.world.structures.delete(fire.id); // no family nudge
    ada.knownTech = new Set(['observation']);
    bo.knownTech = new Set(['observation', 'foraging', 'stone_knapping']);
    ada.hunger = 42; // not eligible for a family either
    let ctx = contextFor(game, ada.id, T0);
    expect(ctx.suggestion).toMatchObject({ action: { kind: 'talk', playerId: bo.id }, why: expect.stringMatching(/understands/) });
    ctx = contextFor(game, bo.id, T0);
    expect(ctx.suggestion).toMatchObject({ action: { kind: 'talk', playerId: ada.id }, why: expect.stringMatching(/teach them/) });
  });
});

describe('seasons', () => {
  test('wild plants barely regrow in winter, while wood is unaffected', () => {
    const { game } = familyScene();
    const bush = [...game.world.resourceNodes.values()].find((n) => n.type === 'berry_bush')!;
    const tree = [...game.world.resourceNodes.values()].find((n) => n.type === 'tree')!;
    bush.quantity = 0;
    tree.quantity = 0;
    // Jump to winter (day 22) and let a minute of game time pass.
    const winter = T0 + 21.5 * GAME_DAY_MS;
    game.tick(winter);
    game.tick(winter + 5000);
    const winterBerries = bush.quantity;
    const winterWood = tree.quantity;
    bush.quantity = 0;
    tree.quantity = 0;
    const summer = T0 + 8 * GAME_DAY_MS;
    game.lastCivTick = undefined;
    game.tick(summer);
    game.tick(summer + 5000);
    expect(bush.quantity / winterBerries).toBeCloseTo(1.5 / 0.2, 1);
    expect(tree.quantity).toBeCloseTo(winterWood, 5);
  });

  test('agents are warned before and during winter', () => {
    const { game, ada } = familyScene();
    const lateAutumn = T0 + 19.5 * GAME_DAY_MS; // Day 6 of Autumn
    expect(contextFor(game, ada.id, lateAutumn).bottlenecks.join(' ')).toMatch(/Winter starts in 2 days/);
    expect(contextFor(game, ada.id, T0 + 22 * GAME_DAY_MS).bottlenecks.join(' ')).toMatch(/It is winter/);
  });
});

describe('markets', () => {
  function marketScene() {
    const scene = familyScene();
    const { game, ada } = scene;
    const market = new Structure({
      id: 's:7',
      type: 'market',
      x: Math.round(ada.position.x) + 1,
      y: Math.round(ada.position.y),
      builtBy: ada.id,
      builtAt: T0,
    });
    game.world.structures.set(market.id, market);
    scene.bo.position = { ...ada.position };
    return { ...scene, market };
  }

  test('goods are escrowed for sale, bought with shells, and the seller is paid', () => {
    const { game, ada, bo, market } = marketScene();
    ada.inventory = { flint: 5 };
    bo.inventory = { shells: 10 };
    expect(
      game.handleInput(T0, 'sellItems', { playerId: ada.id, structureId: market.id, itemId: 'flint', quantity: 3, price: 7 }),
    ).toMatch(/offer 1/);
    expect(ada.inventory.flint).toBe(2);
    expect(() => game.handleInput(T0, 'buyOffer', { playerId: bo.id, structureId: market.id, offerId: 9 })).toThrow(
      /no offer 9/,
    );
    expect(game.handleInput(T0, 'buyOffer', { playerId: bo.id, structureId: market.id, offerId: 1 })).toBe(
      'Bought 3 flint for 7 shells.',
    );
    expect(bo.inventory).toEqual({ shells: 3, flint: 3 });
    expect(ada.inventory.shells).toBe(7);
    expect(market.offers).toEqual([]);
    expect(game.pendingScratchpad.some((e) => e.playerId === ada.id && /bought your 3 flint/.test(e.text))).toBe(true);
  });

  test('sellers can take goods back; limits and money are enforced', () => {
    const { game, ada, bo, market } = marketScene();
    ada.inventory = { flint: 9, shells: 1 };
    for (let i = 0; i < 3; i++) {
      game.handleInput(T0, 'sellItems', { playerId: ada.id, structureId: market.id, itemId: 'flint', quantity: 1, price: 2 });
    }
    expect(() =>
      game.handleInput(T0, 'sellItems', { playerId: ada.id, structureId: market.id, itemId: 'flint', quantity: 1, price: 2 }),
    ).toThrow(/already have 3 things for sale/);
    expect(() =>
      game.handleInput(T0, 'sellItems', { playerId: ada.id, structureId: market.id, itemId: 'shells', quantity: 1, price: 2 }),
    ).toThrow(/can't sell "shells"/);
    expect(game.handleInput(T0, 'buyOffer', { playerId: ada.id, structureId: market.id, offerId: 2 })).toBe('Took back 1 flint.');
    expect(ada.inventory.flint).toBe(7);
    bo.inventory = {};
    expect(() => game.handleInput(T0, 'buyOffer', { playerId: bo.id, structureId: market.id, offerId: 1 })).toThrow(
      /costs 2 shells and you have 0/,
    );
    bo.position = { x: ada.position.x + 15, y: ada.position.y };
    expect(() => game.handleInput(T0, 'buyOffer', { playerId: bo.id, structureId: market.id, offerId: 1 })).toThrow(
      /next to the market/,
    );
  });

  test('agents see nearby offers with fair prices, and can choose to buy', () => {
    const { game, ada, bo, market } = marketScene();
    market.offers = [{ id: 4, sellerId: bo.id, itemId: 'flint', quantity: 2, price: 5 }];
    const ctx = contextFor(game, ada.id, T0);
    expect(ctx.market?.offers[0]).toMatch(new RegExp(`offer 4: 2 flint for 5 shells \\(fair price ~${2 * itemValue('flint')}\\) from Bo`));
    const r = parseDecision(`{"action":{"kind":"buy","structureId":"${market.id}","offerId":4}}`);
    expect(r.ok && r.decision.action).toEqual({ kind: 'buy', structureId: market.id, offerId: 4 });
  });
});

describe('following through and staying fed', () => {
  test('hungry with no food: the hint is to gather wild food', () => {
    const { game, ada } = familyScene();
    ada.inventory = {};
    ada.hunger = 60;
    const ctx = contextFor(game, ada.id, T0);
    expect(ctx.suggestion?.action).toMatchObject({ kind: 'gather' });
    expect(ctx.suggestion?.why).toMatch(/carry no food/);
  });

  test('a plan agreed in conversation becomes the next step, and no new talk is suggested', () => {
    const { game, ada } = familyScene();
    game.world.conversations.clear();
    ada.knownTech = new Set(['observation', 'foraging', 'stone_knapping']);
    ada.inventory = {};
    const ctx = contextFor(game, ada.id, T0, { agreedPlan: { text: 'gather 4 flint', with: ['p:1'] } });
    expect(ctx.suggestion?.action).toMatchObject({ kind: 'gather', quantity: 4 });
    const node = game.world.resourceNodes.get((ctx.suggestion!.action as any).targetId);
    expect(node?.type).toBe('flint_deposit');
    expect(ctx.agreedPlan).toEqual({ text: 'gather 4 flint', withNames: 'Bo' });
  });

  test('failures repeated in the scratchpad are called out', () => {
    const { game, ada } = familyScene();
    const fail = { kind: 'failure', action: 'craft', text: "You don't know how to twist rope yet." };
    const ctx = contextFor(game, ada.id, T0, { scratchpad: [fail, fail] });
    expect(ctx.repeatedFailures).toEqual(["craft: You don't know how to twist rope yet."]);
  });
});

describe('daily plans in decisions', () => {
  test("today's plan shows in the context and its current block becomes the hint", () => {
    const { game, ada, fire } = familyScene();
    game.world.conversations.clear();
    game.world.structures.delete(fire.id); // no family nudge
    ada.knownTech = new Set(['observation', 'foraging', 'stone_knapping']);
    ada.inventory = {};
    ada.hunger = 10;
    const day = gameDate(game.world.civ.clock(T0), T0).day;
    const hour = gameDate(game.world.civ.clock(T0), T0).hour;
    const dayPlan = { day, summary: 'Tools day', blocks: [{ from: hour, to: hour + 3, activity: 'gather 3 flint for knives' }] };
    const ctx = contextFor(game, ada.id, T0, { dayPlan });
    expect(ctx.dayPlan?.current?.activity).toBe('gather 3 flint for knives');
    expect(ctx.suggestion?.action).toMatchObject({ kind: 'gather', quantity: 3 });
    expect(ctx.suggestion?.why).toMatch(/your plan for/);
    // Yesterday's plan is ignored.
    expect(contextFor(game, ada.id, T0, { dayPlan: { ...dayPlan, day: day - 1 } }).dayPlan).toBeUndefined();
  });

  test('a plan block about teaching someone by name means talking to them', () => {
    const { game, ada, bo, fire } = familyScene();
    game.world.conversations.clear();
    game.world.structures.delete(fire.id);
    // Without Fire Making there's no fire to build first.
    ada.knownTech = new Set(['observation', 'foraging']);
    bo.knownTech = new Set(['observation', 'foraging']);
    ada.hunger = 42;
    const { day, hour } = gameDate(game.world.civ.clock(T0), T0);
    const dayPlan = { day, summary: 'Teach', blocks: [{ from: hour, to: hour + 2, activity: 'teach Bo what I know' }] };
    expect(contextFor(game, ada.id, T0, { dayPlan }).suggestion?.action).toEqual({ kind: 'talk', playerId: bo.id });
  });
});

describe('what agents know of places', () => {
  test('things in sight show their state; out of sight only if remembered, as last seen', () => {
    const { game, ada } = familyScene();
    const nodes = [...game.world.resourceNodes.values()];
    const far = nodes.filter((n) => Math.hypot(n.x - ada.position.x, n.y - ada.position.y) > 12);
    const remembered = far[0];
    const ctxAll = contextFor(game, ada.id, T0);
    const ctx = contextFor(game, ada.id, T0, {
      knownPlaces: [{ objectId: remembered.id, state: '3 wild berries left', seenAt: T0 - 60_000 }],
    });
    // Without known places the agent sees everything (backwards compatible).
    expect(ctxAll.entities.length).toBeGreaterThan(0);
    const listed = new Set(ctx.entities.map((e) => e.id));
    for (const n of far) if (n.id !== remembered.id) expect(listed.has(n.id)).toBe(false);
    const rem = ctx.entities.find((e) => e.id === remembered.id);
    if (rem) expect(rem.note).toMatch(/^as last seen 3h ago: 3 wild berries left/);
    expect(ctx.entities.every((e) => typeof e.area === 'string')).toBe(true);
  });
});

describe('a full pack', () => {
  test('with no room to carry more, the hint is to set down what is not needed, not to gather', () => {
    const { game, ada, bo, fire } = familyScene();
    game.world.conversations.clear();
    game.world.structures.delete(fire.id);
    ada.knownTech = new Set(['observation', 'foraging', 'stone_knapping']);
    bo.knownTech = new Set(ada.knownTech); // nothing to teach either way
    ada.hunger = 10;
    ada.lastResearchAt = T0; // just researched, so the next step is fetching materials
    // Cordage needs fiber; the pack is full of stone and wood that nothing needs.
    ada.inventory = { stone: 6, wood: 9, berries: 1 };
    const ctx = contextFor(game, ada.id, T0, {});
    const action = ctx.suggestion?.action as any;
    if (ctx.suggestion?.action.kind === 'gather') throw new Error('should not suggest gathering');
    expect(action).toMatchObject({ kind: 'drop' });
    expect(['stone', 'wood']).toContain(action.itemId);
    expect(ctx.suggestion?.why).toMatch(/can't carry any more/);
  });

  test("a gather the model picks anyway becomes a drop before it can fail", () => {
    const { game, ada } = familyScene();
    ada.inventory = { stone: 6, wood: 9, berries: 1 };
    const node = [...game.world.resourceNodes.values()].find((n) => RESOURCE_TYPES[n.type].yields === 'wood')!;
    const ctx = contextFor(game, ada.id, T0, {});
    const raw = { world: game.world.serialize(), playerId: ada.id };
    expect(roomMakingDrop(raw, ctx, { kind: 'gather', targetId: node.id, quantity: 5 })?.action).toMatchObject({
      kind: 'drop',
    });
    // With room to spare, the gather goes ahead unchanged.
    ada.inventory = { berries: 1 };
    const light = { world: game.world.serialize(), playerId: ada.id };
    expect(roomMakingDrop(light, ctx, { kind: 'gather', targetId: node.id, quantity: 5 })).toBeUndefined();
    expect(roomMakingDrop(light, ctx, { kind: 'wait' })).toBeUndefined();
  });
});

describe('fetching what a discovery still needs', () => {
  function haftingScene(inventory: Record<string, number>) {
    const { game, ada, bo, fire } = familyScene();
    game.world.conversations.clear();
    game.world.structures.delete(fire.id);
    ada.knownTech = new Set(['observation', 'foraging', 'stone_knapping', 'cordage']);
    bo.knownTech = new Set(ada.knownTech);
    ada.hunger = 10;
    ada.lastResearchAt = T0; // just researched: the next step is materials
    ada.researchProgress = { hafting: 80 };
    ada.inventory = inventory;
    return { game, ada };
  }
  const yields = (game: Game, id: string) => {
    const node = game.world.resourceNodes.get(id as any);
    return node && RESOURCE_TYPES[node.type].yields;
  };

  test('a gatherable material comes first', () => {
    const { game, ada } = haftingScene({ wood: 3 });
    const ctx = contextFor(game, ada.id, T0, { goalTechId: 'hafting' });
    expect(ctx.suggestion?.action.kind).toBe('gather');
    expect(yields(game, (ctx.suggestion!.action as any).targetId)).toBe('stone');
  });

  test('a crafted material is made when its inputs are carried', () => {
    const { game, ada } = haftingScene({ wood: 3, stone: 2, fiber: 3 });
    const ctx = contextFor(game, ada.id, T0, { goalTechId: 'hafting' });
    expect(ctx.suggestion?.action).toEqual({ kind: 'craft', recipeId: 'rope' });
  });

  test("otherwise the crafted material's inputs are fetched", () => {
    const { game, ada } = haftingScene({ wood: 3, stone: 2 });
    const ctx = contextFor(game, ada.id, T0, { goalTechId: 'hafting' });
    expect(ctx.suggestion?.action.kind).toBe('gather');
    expect(yields(game, (ctx.suggestion!.action as any).targetId)).toBe('fiber');
    expect(ctx.suggestion?.why).toMatch(/twist rope/);
  });

  test('an agreed plan to fetch what is already carried is treated as done', () => {
    const { game, ada } = haftingScene({ wood: 6 });
    const ctx = contextFor(game, ada.id, T0, {
      goalTechId: 'hafting',
      agreedPlan: { text: 'gather 3 strong branches for the axe', with: ['p:1'] },
    });
    expect(yields(game, (ctx.suggestion!.action as any).targetId)).toBe('stone');
  });

  test('a plan whose materials are already carried does not send them to research too early', () => {
    const { game, ada } = haftingScene({ wood: 6 });
    const ctx = contextFor(game, ada.id, T0, {
      goalTechId: 'hafting',
      agreedPlan: { text: 'gather 5 sturdy pieces of wood for hafting.', with: ['p:1'] },
    });
    expect(ctx.suggestion?.action.kind).not.toBe('research');
    expect(yields(game, (ctx.suggestion!.action as any).targetId)).toBe('stone');
  });

  test('a plan naming branches still means wood when there is too little', () => {
    const { game, ada } = haftingScene({ wood: 1 });
    const ctx = contextFor(game, ada.id, T0, {
      agreedPlan: { text: 'gather 3 strong branches for the axe', with: ['p:1'] },
    });
    expect(ctx.suggestion?.action).toMatchObject({ kind: 'gather', quantity: 3 });
    expect(yields(game, (ctx.suggestion!.action as any).targetId)).toBe('wood');
  });

  test("a full pack never sets down the goal's materials once they are in hand", () => {
    const { game, ada } = haftingScene({ stone: 2, wood: 12, fiber: 3 });
    const ctx = contextFor(game, ada.id, T0, { goalTechId: 'hafting' });
    const stone = [...game.world.resourceNodes.values()].find((n) => RESOURCE_TYPES[n.type].yields === 'fiber')!;
    const drop = roomMakingDrop({ world: game.world.serialize(), playerId: ada.id }, ctx, {
      kind: 'gather',
      targetId: stone.id,
      quantity: 5,
    });
    expect(drop?.action).toMatchObject({ kind: 'drop', itemId: 'wood' });
    expect((drop!.action as any).quantity).toBeLessThanOrEqual(10); // keeps the 2 hafting needs
  });

  test('gathering more of something already carried in plenty is hoarding', () => {
    const { game, ada } = haftingScene({ wood: 8 });
    const ctx = contextFor(game, ada.id, T0, { goalTechId: 'hafting' });
    const raw = { world: game.world.serialize(), playerId: ada.id };
    const nodeFor = (item: string) =>
      [...game.world.resourceNodes.values()].find((n) => RESOURCE_TYPES[n.type].yields === item)!.id;
    expect(isHoarding(raw, ctx, { kind: 'gather', targetId: nodeFor('wood') })).toBe(true);
    expect(isHoarding(raw, ctx, { kind: 'gather', targetId: nodeFor('stone') })).toBe(false);
    ada.inventory = { wood: 2 };
    const light = { world: game.world.serialize(), playerId: ada.id };
    expect(isHoarding(light, ctx, { kind: 'gather', targetId: nodeFor('wood') })).toBe(false);
  });

  test('people who know the same things are described as having nothing to teach', () => {
    const { game, ada } = haftingScene({});
    const ctx = contextFor(game, ada.id, T0);
    const prompt = buildCognitionMessages(ctx, []).map((m) => m.content).join('\n');
    expect(prompt).toMatch(/Bo, .*knows everything you know/);
  });
});

describe('fast-forward', () => {
  test('skipping a day shortens days, agents act on instinct with no LLM call, then it ends', () => {
    const { game, ada } = familyScene();
    game.world.conversations.clear();
    ada.hunger = 70; // instinct: go and eat
    ada.inventory = { berries: 3 };
    const before = dayLength(game.world.civ.clock(T0));
    startFastForward(game, T0, 1);
    expect(isFastForwarding(game)).toBe(true);
    expect(dayLength(game.world.civ.clock(T0))).toBe(FAST_FORWARD_DAY_MS);

    const agent = [...game.world.agents.values()].find((a) => a.playerId === ada.id)!;
    agent.tick(game, T0 + 10);
    expect(agent.inProgressOperation).toBeUndefined();
    expect(game.pendingOperations).toHaveLength(0);
    expect(ada.hunger).toBeLessThan(70);

    // One shortened day later the skip ends and the old day length is back.
    tickFastForward(game, T0 + FAST_FORWARD_DAY_MS + 1_000);
    expect(isFastForwarding(game)).toBe(false);
    expect(dayLength(game.world.civ.clock(T0 + FAST_FORWARD_DAY_MS + 2_000))).toBe(before);
  });

  test('no conversations while fast-forwarding', () => {
    const { game, ada } = familyScene();
    startFastForward(game, T0, 7);
    const agent = [...game.world.agents.values()].find((a) => a.playerId === ada.id)!;
    if (game.world.playerConversation(ada)) {
      agent.tick(game, T0 + 10);
      expect(game.world.playerConversation(ada)?.participants.has(ada.id) ?? false).toBe(false);
    }
    expect(() => startFastForward(game, T0, 3)).toThrow(/skip/);
  });
});

describe('a growing band', () => {
  test('a wanderer joins a small band, near the camp, knowing only the basics', () => {
    const { game } = familyScene();
    const before = game.world.players.size;
    const id = tickNewcomers(game, T0, () => 0.1);
    expect(id).toBeDefined();
    expect(game.world.players.size).toBe(before + 1);
    const p = game.world.players.get(id!)!;
    expect([...p.knownTech].sort()).toEqual(['foraging', 'observation']);
    expect(game.pendingCivEvents.at(-1)).toMatchObject({ kind: 'arrived', playerId: id });
    // Not another one the same day.
    expect(tickNewcomers(game, T0 + 1000, () => 0.1)).toBeUndefined();
  });

  test('old age spares people while the band is small', () => {
    const { game, ada } = familyScene();
    ada.bornDay = -lifespanDays(ada.id);
    tickLife(game, T0);
    expect(game.world.players.has(ada.id)).toBe(true);
  });

  test('during a skip, people together teach each other without a conversation', () => {
    const { game, ada, bo } = familyScene();
    game.world.conversations.clear();
    ada.knownTech = new Set(['observation', 'foraging', 'fire']);
    bo.knownTech = new Set(['observation', 'foraging']);
    spendTimeTogether(game, T0, ada, bo, () => 0.99);
    expect((bo.researchProgress as any).fire ?? (bo.knownTech.has('fire') ? Infinity : 0)).toBeGreaterThan(0);
  });
});

describe('camp objects', () => {
  test('spare food goes on a nearby drying rack', () => {
    const { game, ada, bo, fire } = familyScene();
    game.world.conversations.clear();
    fire.fuelUntil = T0 + GAME_DAY_MS; // a fire is burning, so no fire errands
    ada.knownTech = new Set(['observation', 'foraging', 'fire', 'cooking']);
    ada.hunger = 10;
    ada.energy = 40; // too tired to start a family
    bo.knownTech = new Set(ada.knownTech); // nothing to teach either way
    ada.inventory = { berries: 8 };
    const rack = new Structure({
      id: 's:90' as GameId<'structures'>,
      type: 'drying_rack',
      x: Math.round(ada.position.x) + 2,
      y: Math.round(ada.position.y),
      builtBy: ada.id,
      builtAt: T0,
      contents: {},
    } as any);
    game.world.structures.set(rack.id, rack);
    const ctx = contextFor(game, ada.id, T0);
    expect(ctx.suggestion?.action).toMatchObject({ kind: 'store', structureId: rack.id, direction: 'deposit', itemId: 'berries', quantity: 5 });
  });
});

describe('proving a finished idea', () => {
  test('with the theory done and the materials in hand, it is proved on the spot', () => {
    const { game, ada } = familyScene();
    game.world.conversations.clear();
    ada.knownTech = new Set(['observation', 'foraging', 'stone_knapping', 'cordage']);
    ada.researchProgress = { hafting: 80 };
    ada.inventory = { wood: 2 };
    expect(proveReflex(game, T0, ada)).toBe(false); // stone and rope still missing
    ada.inventory = { wood: 2, stone: 2, rope: 1 };
    expect(proveReflex(game, T0, ada)).toBe(true);
    expect(ada.knownTech.has('hafting')).toBe(true);
    expect(game.pendingCivEvents).toContainEqual(expect.objectContaining({ kind: 'breakthrough', techId: 'hafting' }));
  });
});
