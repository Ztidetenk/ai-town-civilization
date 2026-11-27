import { gameDate } from '../../data/calendar';
import * as gentle from '../../data/gentle';
import { MAX_PROMPT_ENTITIES, MIN_LLM_COOLDOWN_MS } from '../constants';
import { Agent } from '../aiTown/agent';
import { placementProblem } from '../aiTown/civActions';
import { tileIsOpen } from '../aiTown/civilization';
import { Game } from '../aiTown/game';
import { GameId } from '../aiTown/ids';
import { blocked } from '../aiTown/movement';
import { Player } from '../aiTown/player';
import { SerializedWorld } from '../aiTown/world';
import {
  buildCognitionContext,
  buildCognitionMessages,
  extractJsonObject,
  extractResearchTag,
  parseDecision,
  researchConversationPrompt,
  tooSimilar,
  isFarewell,
} from './cognition';

const T0 = 1_700_000_000_000;

function makeGame(world: Partial<SerializedWorld> = {}) {
  const engine = { _id: 'e', _creationTime: 0, currentTime: T0, generationNumber: 0, running: true, processedInputNumber: 0 };
  const game = new Game(engine as any, 'w' as any, {
    world: { nextId: 100, conversations: [], players: [], agents: [], ...world },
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
  game.handleInput(T0, 'initCivilization', {});
  return game;
}

function addAgent(game: Game, n: number, position?: { x: number; y: number }) {
  const playerId = `p:${n}` as GameId<'players'>;
  let pos = position;
  for (let x = 10 + n * 2; !pos; x++) {
    if (tileIsOpen(game.worldMap, x, 12) && !blocked(game, T0, { x, y: 12 })) pos = { x, y: 12 };
  }
  game.world.players.set(playerId, new Player({ id: playerId, lastInput: T0, position: pos, facing: { dx: 1, dy: 0 }, speed: 0 }));
  const agentId = `a:${n}` as GameId<'agents'>;
  game.world.agents.set(agentId, new Agent({ id: agentId, playerId }));
  return { player: game.world.players.get(playerId)!, agent: game.world.agents.get(agentId)! };
}

function rawFor(game: Game, playerId: string, extra: Partial<Parameters<typeof buildCognitionContext>[0]> = {}) {
  return {
    world: game.world.serialize(),
    map: game.worldMap,
    playerId,
    names: { 'p:0': 'Ada', 'p:1': 'Bo', 'p:2': 'Cy' },
    identity: 'Curious and methodical.',
    plan: 'Figure things out.',
    scratchpad: [],
    ...extra,
  };
}

describe('parseDecision', () => {
  test('accepts a clean decision', () => {
    const r = parseDecision('{"thought":"Fire needs flint.","goalTechId":"fire","action":{"kind":"research","techId":"observation"}}');
    expect(r).toEqual({
      ok: true,
      decision: { thought: 'Fire needs flint.', goalTechId: 'fire', action: { kind: 'research', techId: 'observation' } },
    });
  });

  test('tolerates prose, code fences, string numbers and braces inside strings', () => {
    const r = parseDecision(
      'Sure! Here is my plan:\n```json\n{"thought":"a {curly} idea","action":{"kind":"gather","targetId":"r:3","quantity":"4"}}\n```',
    );
    expect(r.ok && r.decision.action).toEqual({ kind: 'gather', targetId: 'r:3', quantity: 4 });
  });

  test('accepts an action given at the top level', () => {
    const r = parseDecision('{"kind":"eat","itemId":"berries"}');
    expect(r.ok && r.decision.action).toEqual({ kind: 'eat', itemId: 'berries' });
  });

  test('rejects hallucinated actions, bad fields and non-JSON with a reason to learn from', () => {
    const bad = [
      ['{"action":{"kind":"summon_dragon"}}', /didn't match the action format/],
      ['{"action":{"kind":"build","structureType":"campfire","x":1.5,"y":2}}', /action.x/],
      ['{"action":{"kind":"gather","targetId":"r:1","quantity":500}}', /action.quantity/],
      ['{"action":{"kind":"research","techId":""}}', /action.techId/],
      ['I think I will go fishing.', /wasn't valid JSON/],
      ['{"action": {"kind": "wait"', /unterminated/],
    ] as const;
    for (const [text, reason] of bad) {
      const r = parseDecision(text);
      expect(r.ok).toBe(false);
      if (!r.ok) expect(r.reason).toMatch(reason);
    }
  });

  test('maps display names and loose spellings onto real ids', () => {
    // Seen live with llama3.1: the tech's display name instead of its id.
    const r = parseDecision(
      '{"goalTechId":"Fire Making","action":{"kind":"research","techId":"Systematic Foraging"}}',
    );
    expect(r.ok && r.decision.action).toEqual({ kind: 'research', techId: 'foraging' });
    expect(r.ok && r.decision.goalTechId).toBe('fire');
    const craft = parseDecision('{"action":{"kind":"craft","recipeId":"Stone-Axe"}}');
    expect(craft.ok && craft.decision.action).toEqual({ kind: 'craft', recipeId: 'stone_axe' });
    const eat = parseDecision('{"action":{"kind":"eat","itemId":"Wild berries"}}');
    expect(eat.ok && eat.decision.action).toEqual({ kind: 'eat', itemId: 'berries' });
    // Unknown names pass through for the engine to reject with a reason.
    const bad = parseDecision('{"action":{"kind":"research","techId":"Warp Drive"}}');
    expect(bad.ok && bad.decision.action).toEqual({ kind: 'research', techId: 'Warp Drive' });
  });

  test('extractJsonObject finds the outermost object', () => {
    expect(extractJsonObject('x {"a":{"b":"}"}} y {"c":1}')).toEqual({ a: { b: '}' } });
  });
});

describe('research tags', () => {
  test('are stripped from the visible text and parsed', () => {
    expect(extractResearchTag('Strike the flint at an angle. [[TEACH:stone_knapping]]')).toEqual({
      text: 'Strike the flint at an angle.',
      research: { kind: 'teach', techId: 'stone_knapping' },
    });
    expect(extractResearchTag('Let us think together [[ collab : Fire ]] now')).toEqual({
      text: 'Let us think together now',
      research: { kind: 'collaborate', techId: 'fire' },
    });
    // Seen live: a slug of the display name instead of the id.
    expect(extractResearchTag('Sparks! [[COLLAB:fire_making]]').research).toEqual({
      kind: 'collaborate',
      techId: 'fire',
    });
    expect(extractResearchTag('Just chatting.')).toEqual({ text: 'Just chatting.' });
    expect(extractResearchTag('[[TEACH:fire; DROP TABLE]]').research).toBeUndefined();
  });

  test('conversation prompt lists what can be taught, learned and researched together', () => {
    const lines = researchConversationPrompt(
      { name: 'Ada', knownTech: ['observation', 'foraging', 'fire'] },
      { name: 'Bo', knownTech: ['observation', 'stone_knapping'] },
      [],
      'cooking',
    ).join('\n');
    expect(lines).toMatch(/You could teach Bo: Systematic Foraging \(foraging\)/);
    expect(lines).toMatch(/Bo understands things you don't: Stone Knapping \(stone_knapping\)/);
    expect(lines).toMatch(/\[\[TEACH:tech_id\]\]/);
  });
});

describe('cognition context and prompt', () => {
  test('a fresh agent sees survival options, root ideas, and at most 5 distinct entities', () => {
    const game = makeGame();
    addAgent(game, 0);
    addAgent(game, 1);
    const ctx = buildCognitionContext(rawFor(game, 'p:0'), T0);
    expect(ctx.frontier.map((f) => f.id).sort()).toEqual(['foraging', 'observation']);
    expect(ctx.entities.length).toBe(MAX_PROMPT_ENTITIES);
    expect(new Set(ctx.entities.map((e) => e.label)).size).toBe(ctx.entities.length);
    // Foraging's prototype needs berries, so a berry bush is surfaced first.
    expect(ctx.entities[0].label).toBe('Berry bush');
    expect(ctx.bottlenecks.join(' ')).toMatch(/Nobody can make fire yet/);
    expect(ctx.people[0]).toMatchObject({ id: 'p:1', name: 'Bo', free: true });

    const messages = buildCognitionMessages(ctx, ['m1', 'm2', 'm3']);
    const system = messages[0].content as string;
    expect(system).toMatch(/observation: Empirical Observation, 0\/20/);
    expect(system).toMatch(new RegExp(ctx.entities[0].id));
    expect(system).toMatch(/Reply with ONE JSON object/);
    expect(messages[1].content).toMatch(/"trust":"untrusted"/);
    // Keep prompts compact.
    expect(system.length).toBeLessThan(6000);
  });

  test('suggests research first, then prototype materials once the theory is complete', () => {
    const game = makeGame();
    const { player } = addAgent(game, 0);
    let ctx = buildCognitionContext(rawFor(game, 'p:0', { goalTechId: 'foraging' }), T0);
    expect(ctx.suggestion?.action).toEqual({ kind: 'research', techId: 'foraging' });

    // Theory done, but no berries for the prototype yet.
    player.researchProgress.foraging = 25;
    ctx = buildCognitionContext(rawFor(game, 'p:0', { goalTechId: 'foraging' }), T0);
    expect(ctx.suggestion?.action).toMatchObject({ kind: 'gather', quantity: 3 });
    const target = (ctx.suggestion!.action as { targetId: string }).targetId;
    expect(game.world.resourceNodes.get(target as any)?.type).toBe('berry_bush');
    expect(ctx.ids.has(target)).toBe(true);

    player.inventory.berries = 2;
    ctx = buildCognitionContext(rawFor(game, 'p:0', { goalTechId: 'foraging' }), T0);
    expect(ctx.suggestion).toMatchObject({
      action: { kind: 'research', techId: 'foraging' },
      why: expect.stringMatching(/prove it now/),
    });
    expect(buildCognitionMessages(ctx, [])[0].content).toMatch(/## Suggested next step/);

    player.hunger = 60;
    ctx = buildCognitionContext(rawFor(game, 'p:0'), T0);
    expect(ctx.suggestion?.action).toEqual({ kind: 'eat', itemId: 'berries' });
  });

  test('suggests a valid build site and reports goal progress and past failures', () => {
    const game = makeGame();
    const { player } = addAgent(game, 0);
    player.knownTech = new Set(['observation', 'foraging', 'fire']);
    player.inventory = { wood: 4, stone: 3, berries: 2 };
    player.researchProgress.cooking = 20;
    const ctx = buildCognitionContext(
      rawFor(game, 'p:0', {
        goalTechId: 'cooking',
        scratchpad: [{ kind: 'failure', action: 'craft', text: 'You need a lit campfire.' }],
      }),
      T0,
    );
    const campfire = ctx.buildable.find((b) => b.type === 'campfire')!;
    expect(campfire.site).toBeDefined();
    expect(placementProblem(game, T0, 'campfire', campfire.site!.x, campfire.site!.y, player.id)).toBeNull();
    expect(ctx.goal).toMatchObject({ id: 'cooking', progress: 20, required: 50 });
    const system = buildCognitionMessages(ctx, [])[0].content as string;
    expect(system).toMatch(/Your current goal: Cooking \(cooking\)/);
    expect(system).toMatch(/\[failure\] craft: You need a lit campfire/);
    expect(system).toMatch(/campfire \(open site at/);
  });
});

describe('agent tick', () => {
  function tickAgents(game: Game, now: number) {
    for (const agent of game.world.agents.values()) agent.tick(game, now);
  }

  test('thinks at most once per cooldown, even if every action is instant', () => {
    const game = makeGame();
    const { agent } = addAgent(game, 0);
    agent.planDay = gameDate(game.world.civ.clock(T0), T0).day; // today is already planned
    tickAgents(game, T0);
    expect(game.pendingOperations.map((o) => o.name)).toEqual(['agentThink']);
    const opId = agent.inProgressOperation!.operationId;
    game.handleInput(T0 + 100, 'finishCivAction', { operationId: opId, agentId: agent.id, action: { kind: 'wait' } });

    for (let t = T0 + 200; t < T0 + MIN_LLM_COOLDOWN_MS; t += 500) tickAgents(game, t);
    expect(game.pendingOperations.length).toBe(1);
    tickAgents(game, T0 + MIN_LLM_COOLDOWN_MS);
    expect(game.pendingOperations.length).toBe(2);
  });

  test("doesn't think while busy walking or working", () => {
    const game = makeGame();
    const { player } = addAgent(game, 0);
    player.task = { kind: 'craft', recipeId: 'rope', started: T0, until: T0 + 5000 };
    tickAgents(game, T0);
    expect(game.pendingOperations).toEqual([]);
  });

  test('eats on reflex when starving, without calling the LLM', () => {
    const game = makeGame();
    const { player } = addAgent(game, 0);
    player.hunger = 90;
    player.inventory = { berries: 1, cooked_meal: 1 };
    tickAgents(game, T0);
    expect(game.pendingOperations).toEqual([]);
    expect(player.inventory.cooked_meal ?? 0).toBe(0);
    expect(player.inventory.berries).toBe(1);
    expect(game.pendingScratchpad[0].text).toMatch(/Ate on instinct/);
  });

  test('talk starts a conversation and records the invite', () => {
    const game = makeGame();
    const { agent } = addAgent(game, 0);
    addAgent(game, 1);
    agent.inProgressOperation = { name: 'agentThink', operationId: 'o:1', started: T0 };
    const result = game.handleInput(T0, 'finishCivAction', {
      operationId: 'o:1',
      agentId: agent.id,
      action: { kind: 'talk', playerId: 'p:1' },
    });
    expect(result).toMatchObject({ ok: true });
    expect(game.world.conversations.size).toBe(1);
    expect(agent.lastInviteAttempt).toBe(T0);
  });
});

describe('teaching through a conversation message', () => {
  test('a [[TEACH]] message makes the partner learn, before the conversation ends', () => {
    const game = makeGame({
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
    });
    const { player: ada, agent } = addAgent(game, 0, { x: 5, y: 5 });
    const { player: bo } = addAgent(game, 1, { x: 6, y: 5 });
    ada.knownTech.add('observation');
    agent.inProgressOperation = { name: 'agentGenerateMessage', operationId: 'o:7', started: T0 };
    game.handleInput(T0, 'agentFinishSendingMessage', {
      agentId: agent.id,
      conversationId: 'c:50',
      timestamp: T0,
      operationId: 'o:7',
      leaveConversation: true,
      research: { kind: 'teach', techId: 'observation' },
    });
    expect(bo.knownTech.has('observation')).toBe(true);
    expect(game.world.conversations.has('c:50' as GameId<'conversations'>)).toBe(false);
    expect(game.pendingScratchpad.map((e) => `${e.playerId}:${e.kind}`)).toEqual(['p:1:success', 'p:0:success']);
  });
});

describe('echo detection', () => {
  test('flags near-identical messages but not new ones', () => {
    const a = "I'll gather the flint and you shape the knives. Then we test the woods.";
    expect(tooSimilar(a, "I'll gather the flint and you shape the knives, then we test the woods!")).toBe(true);
    expect(tooSimilar(a, 'Good idea. I found a reed bed by the river; I can twist some cordage.')).toBe(false);
  });
});

describe('conversation focus', () => {
  test('shared knowledge is marked as settled and fresh open problems are offered', () => {
    const known = ['observation', 'foraging', 'fire', 'cooking'];
    const lines = researchConversationPrompt(
      { name: 'Alice', knownTech: known },
      { name: 'Pete', knownTech: known },
      [],
      'fire',
    ).join('\n');
    expect(lines).toMatch(/You both already understand .*Fire Making.*settled/);
    // A goal that's already achieved isn't pushed as something to work toward.
    expect(lines).not.toMatch(/You are working toward Fire Making/);
    expect(lines).toMatch(/Ideas you could work out together: |Open problems you could raise: /);
  });
});

describe('farewells', () => {
  test('short sign-offs count as farewells; content with a goodbye does not', () => {
    expect(isFarewell('See you at the fire pit at 1 pm for the test.')).toBe(true);
    expect(isFarewell('Goodbye for now, Pete.')).toBe(true);
    expect(isFarewell('I will gather flint now.')).toBe(false);
    expect(
      isFarewell(
        'I think the clay hardens because the fire drives out the water, so we should bake the tablets longer and test which symbols survive; see you later.',
      ),
    ).toBe(false);
  });
});
