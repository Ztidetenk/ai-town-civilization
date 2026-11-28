import { Infer, PropertyValidators, v } from 'convex/values';
import { inputHandler } from './inputHandler';
import { generateResourceNodes } from './civilization';
import { RESOURCE_SEED } from '../constants';
import { agentId, parseGameId, playerId } from './ids';
import type { Game } from './game';
import type { Player } from './player';
import {
  collaborate,
  buyOffer,
  consumeItem,
  dropItems,
  giveItems,
  sellItems,
  learnTech,
  research,
  startBuild,
  startCraft,
  startGather,
  startMark,
  startRest,
  teach,
  tendFire,
  transferItems,
} from './civActions';
import { ActionResult, fail, ok } from './civRules';
import { movePlayer } from './movement';
import { Conversation } from './conversation';
import { DAY_LENGTH_OPTIONS_MIN, retime } from '../../data/calendar';
import { startFastForward, stopFastForward } from './fastForward';
import { die, restorePerson } from './civFamily';
import { serializedPlayer } from './player';
import { serializedAgent } from './agent';
import { serializedPlayerDescription } from './playerDescription';
import { serializedAgentDescription } from './agentDescription';
import {
  RESOURCE_TYPE_IDS,
  isEraId,
  isItemId,
  isTechId,
  techsThroughEra,
} from '../../data/techTree';

// Engine inputs for the civilization layer.
//
// Every action is a strongly typed input whose arguments are checked against these
// validators before the handler runs (`Game.handleInput`), and whose semantics are
// checked against world state by the rules in `civActions.ts`. Nothing an LLM produces
// reaches the world without passing both.
//
// There are two entry points for the same actions:
// - Individual inputs (`gatherResource`, `craftItem`, ...) for humans and debugging.
//   These throw on rejection so the UI can show the reason.
// - `finishCivAction`, which agents use to complete a cognition operation. It never throws
//   for a rejected action: it clears the agent's operation, returns the result, and writes
//   the reason to the agent's scratchpad so the next prompt can learn from it.

/** The action vocabulary agents choose from. Mirrored by the Zod schema for LLM output. */
export const civAction = v.union(
  v.object({ kind: v.literal('gather'), targetId: v.string(), quantity: v.optional(v.number()) }),
  v.object({ kind: v.literal('craft'), recipeId: v.string() }),
  v.object({
    kind: v.literal('build'),
    structureType: v.string(),
    x: v.number(),
    y: v.number(),
  }),
  v.object({ kind: v.literal('research'), techId: v.string() }),
  v.object({ kind: v.literal('collaborate'), partnerId: v.string(), techId: v.string() }),
  v.object({ kind: v.literal('teach'), learnerId: v.string(), techId: v.string() }),
  v.object({ kind: v.literal('eat'), itemId: v.string(), quantity: v.optional(v.number()) }),
  v.object({ kind: v.literal('tendFire'), structureId: v.string() }),
  v.object({
    kind: v.literal('store'),
    structureId: v.string(),
    direction: v.union(v.literal('deposit'), v.literal('withdraw')),
    itemId: v.string(),
    quantity: v.number(),
  }),
  v.object({ kind: v.literal('talk'), playerId }),
  v.object({
    kind: v.literal('sell'),
    structureId: v.string(),
    itemId: v.string(),
    quantity: v.number(),
    price: v.number(),
  }),
  v.object({ kind: v.literal('buy'), structureId: v.string(), offerId: v.number() }),
  v.object({
    kind: v.literal('give'),
    recipientId: playerId,
    itemId: v.string(),
    quantity: v.number(),
  }),
  v.object({ kind: v.literal('move'), x: v.number(), y: v.number() }),
  v.object({ kind: v.literal('wait') }),
  v.object({ kind: v.literal('rest'), structureId: v.string() }),
  v.object({ kind: v.literal('drop'), itemId: v.string(), quantity: v.number() }),
  v.object({ kind: v.literal('mark'), structureId: v.string(), text: v.string() }),
);
export type CivAction = Infer<typeof civAction>;

export function dispatchCivAction(
  game: Game,
  now: number,
  player: Player,
  action: CivAction,
): ActionResult {
  switch (action.kind) {
    case 'gather':
      return startGather(game, now, player, action);
    case 'craft':
      return startCraft(game, now, player, action);
    case 'build':
      return startBuild(game, now, player, action);
    case 'research':
      return research(game, now, player, action);
    case 'collaborate':
      return collaborate(game, now, player, action);
    case 'teach':
      return teach(game, now, player, action);
    case 'eat':
      return consumeItem(game, now, player, action);
    case 'tendFire':
      return tendFire(game, now, player, action);
    case 'store':
      return transferItems(game, now, player, action);
    case 'talk':
      return talkAction(game, now, player, action);
    case 'give':
      return giveItems(game, now, player, action);
    case 'sell':
      return sellItems(game, now, player, action);
    case 'buy':
      return buyOffer(game, now, player, action);
    case 'move':
      return moveAction(game, now, player, action);
    case 'wait':
      return ok('Waited.');
    case 'rest':
      return startRest(game, now, player, action);
    case 'drop':
      return dropItems(game, now, player, action);
    case 'mark':
      return startMark(game, now, player, action);
  }
}

function moveAction(game: Game, now: number, player: Player, args: { x: number; y: number }) {
  const { width, height } = game.worldMap;
  const x = Math.floor(args.x);
  const y = Math.floor(args.y);
  if (x < 0 || y < 0 || x >= width || y >= height) {
    return fail(`(${args.x}, ${args.y}) is off the map; it's ${width}x${height}.`);
  }
  try {
    movePlayer(game, now, player, { x, y });
  } catch (e: any) {
    return fail(e.message);
  }
  delete player.task;
  return ok(`Walking to (${x}, ${y}).`);
}

function talkAction(game: Game, now: number, player: Player, args: { playerId: string }) {
  let inviteeId;
  try {
    inviteeId = parseGameId('players', args.playerId);
  } catch {
    return fail(`There's nobody called "${args.playerId}" here.`);
  }
  const invitee = game.world.players.get(inviteeId);
  if (!invitee) return fail(`There's nobody called "${args.playerId}" here.`);
  if (invitee.id === player.id) return fail(`Talking to yourself won't teach anyone anything.`);
  const result = Conversation.start(game, now, player, invitee);
  if ('error' in result) {
    return fail(`Couldn't start a conversation: one of you is already talking to someone.`);
  }
  delete player.task;
  return ok(`Invited them to talk; walking over.`);
}

function getPlayer(game: Game, id: string) {
  const player = game.world.players.get(parseGameId('players', id));
  if (!player) {
    throw new Error(`Invalid player ID ${id}`);
  }
  return player;
}

function unwrap(result: ActionResult) {
  if (!result.ok) {
    throw new Error(result.reason);
  }
  return result.message;
}

/** A public input that runs one civ action for a player and throws if it's rejected. */
function playerAction<Fields extends PropertyValidators>(kind: CivAction['kind'], fields: Fields) {
  const args = { playerId, ...fields } as { playerId: typeof playerId } & Fields;
  return inputHandler({
    args,
    handler: (game, now, input): string => {
      const { playerId: id, ...rest } = input as any;
      const player = getPlayer(game, id);
      player.lastInput = now;
      return unwrap(dispatchCivAction(game, now, player, { kind, ...rest } as CivAction));
    },
  });
}

export const civInputs = {
  // Places the world's resource nodes. Idempotent: does nothing once the world is seeded,
  // so it's safe to send from `init` on every deploy and for worlds created before the
  // civilization layer existed.
  initCivilization: inputHandler({
    args: {},
    handler: (game, now) => {
      const civ = game.world.civ;
      civ.foundedAt ??= now;
      // A fresh world gets every resource type; an existing one only gets types added to
      // the tech tree since it was seeded (e.g. shell beds).
      const present = new Set([...game.world.resourceNodes.values()].map((n) => n.type));
      const types = civ.seeded ? RESOURCE_TYPE_IDS.filter((t) => !present.has(t)) : RESOURCE_TYPE_IDS;
      if (types.length === 0) {
        return { seeded: 0 };
      }
      const nodes = generateResourceNodes(
        game.worldMap,
        RESOURCE_SEED + (civ.seeded ? 1 : 0),
        () => game.allocId('resources'),
        {
          types,
          avoid: [...game.world.resourceNodes.values(), ...game.world.structures.values()],
        },
      );
      for (const node of nodes) {
        game.world.resourceNodes.set(node.id, node);
      }
      civ.seeded = true;
      return { seeded: nodes.length };
    },
  }),

  gatherResource: playerAction('gather', {
    targetId: v.string(),
    quantity: v.optional(v.number()),
  }),
  craftItem: playerAction('craft', { recipeId: v.string() }),
  constructStructure: playerAction('build', {
    structureType: v.string(),
    x: v.number(),
    y: v.number(),
  }),
  researchTech: playerAction('research', { techId: v.string() }),
  collaborateOnResearch: playerAction('collaborate', { partnerId: v.string(), techId: v.string() }),
  teachTech: playerAction('teach', { learnerId: v.string(), techId: v.string() }),
  consumeItem: playerAction('eat', { itemId: v.string(), quantity: v.optional(v.number()) }),
  giveItem: playerAction('give', { recipientId: v.string(), itemId: v.string(), quantity: v.number() }),
  sellItems: playerAction('sell', {
    structureId: v.string(),
    itemId: v.string(),
    quantity: v.number(),
    price: v.number(),
  }),
  buyOffer: playerAction('buy', { structureId: v.string(), offerId: v.number() }),
  tendFire: playerAction('tendFire', { structureId: v.string() }),
  rest: playerAction('rest', { structureId: v.string() }),
  dropItems: playerAction('drop', { itemId: v.string(), quantity: v.number() }),
  carveMark: playerAction('mark', { structureId: v.string(), text: v.string() }),
  transferItems: playerAction('store', {
    structureId: v.string(),
    direction: v.union(v.literal('deposit'), v.literal('withdraw')),
    itemId: v.string(),
    quantity: v.number(),
  }),

  // Changes how many real minutes a game day lasts. The clock is re-anchored so the
  // current date doesn't jump.
  setDayLength: inputHandler({
    args: { minutes: v.number() },
    handler: (game, now, args) => {
      if (!(DAY_LENGTH_OPTIONS_MIN as readonly number[]).includes(args.minutes)) {
        throw new Error(`Day length must be one of ${DAY_LENGTH_OPTIONS_MIN.join(', ')} minutes.`);
      }
      const civ = game.world.civ;
      if (civ.fastForwardUntilDay !== undefined) {
        // Mid-skip: this is the speed to return to afterwards.
        civ.fastForwardPrevDayLengthMs = args.minutes * 60_000;
        return { minutes: args.minutes };
      }
      civ.setClock(retime(civ.clock(now), now, args.minutes * 60_000));
      return { minutes: args.minutes };
    },
  }),

  // Skips ahead `days` game days with agents acting on instinct (see fastForward.ts).
  fastForward: inputHandler({
    args: { days: v.number() },
    handler: (game, now, args) => startFastForward(game, now, args.days),
  }),

  // Ends a fast-forward early; normal thinking resumes.
  stopFastForward: inputHandler({
    args: {},
    handler: (game, now) => {
      stopFastForward(game, now);
      return null;
    },
  }),

  // Completes an agent's cognition operation with the action it chose.
  finishCivAction: inputHandler({
    args: {
      operationId: v.string(),
      agentId,
      action: civAction,
      // The tech the agent says it's working toward, if it changed.
      goalTechId: v.optional(v.string()),
    },
    handler: (game, now, args) => {
      const agent = game.world.agents.get(parseGameId('agents', args.agentId));
      if (!agent) {
        throw new Error(`Couldn't find agent: ${args.agentId}`);
      }
      if (agent.inProgressOperation?.operationId !== args.operationId) {
        // Timed out or superseded; the agent has already moved on.
        return { ok: false, reason: 'stale operation' };
      }
      delete agent.inProgressOperation;
      const player = game.world.players.get(agent.playerId);
      if (!player) {
        throw new Error(`Couldn't find player: ${agent.playerId}`);
      }
      if (args.goalTechId !== undefined) {
        if (isTechId(args.goalTechId)) {
          agent.goalTechId = args.goalTechId;
        } else {
          game.logOutcome(player.id, {
            kind: 'failure',
            action: 'goal',
            text: `"${args.goalTechId}" isn't a real tech; keep goals to ids from the tech list.`,
          });
        }
      }
      const result = dispatchCivAction(game, now, player, args.action);
      if (args.action.kind === 'talk' && result.ok) {
        agent.lastInviteAttempt = now;
      }
      if (args.action.kind !== 'wait') {
        game.logOutcome(
          player.id,
          result.ok
            ? { kind: 'success', action: args.action.kind, text: result.message }
            : { kind: 'failure', action: args.action.kind, text: result.reason },
        );
      }
      return result;
    },
  }),

  // --- Debug inputs. `sendInput` refuses names starting with `debug`; only internal
  // mutations in `convex/testing.ts` can send these. ------------------------------------

  // Removes someone from the band as a death (repair / storytelling).
  debugKillPlayer: inputHandler({
    args: { playerId, cause: v.string() },
    handler: (game, now, args) => {
      const player = game.world.players.get(parseGameId('players', args.playerId));
      if (!player) throw new Error(`No player ${args.playerId}.`);
      die(game, now, player, args.cause);
      return null;
    },
  }),

  // Brings back an archived person with their knowledge (repair).
  debugRestorePlayer: inputHandler({
    args: {
      player: v.object(serializedPlayer),
      agent: v.object(serializedAgent),
      playerDescription: v.object(serializedPlayerDescription),
      agentDescription: v.object(serializedAgentDescription),
    },
    handler: (game, now, args) => restorePerson(game, now, args),
  }),

  // Marks every tech up to and including `era` as discovered and known by every player.
  debugUnlockEra: inputHandler({
    args: { era: v.string() },
    handler: (game, now, args) => {
      if (!isEraId(args.era)) {
        throw new Error(`Unknown era "${args.era}"`);
      }
      const players = [...game.world.players.values()];
      if (players.length === 0) {
        throw new Error(`No players in the world yet; run init first.`);
      }
      const techs = techsThroughEra(args.era);
      for (const techId of techs) {
        // Credit the discovery to the first player so the town-level record is complete.
        if (!players[0].knownTech.has(techId)) {
          learnTech(game, now, players[0], techId, 'debug');
        }
        for (const p of players) {
          p.knownTech.add(techId);
          delete p.researchProgress[techId];
        }
      }
      return { unlocked: techs.length, era: game.world.civ.era };
    },
  }),

  // Gives items to one player (or everyone), ignoring carry limits.
  debugGrantItems: inputHandler({
    args: { playerId: v.optional(playerId), items: v.record(v.string(), v.number()) },
    handler: (game, now, args) => {
      for (const [item, qty] of Object.entries(args.items)) {
        if (!isItemId(item)) throw new Error(`Unknown item "${item}"`);
        if (!Number.isInteger(qty) || qty < 1) throw new Error(`Bad quantity for ${item}: ${qty}`);
      }
      const players = args.playerId
        ? [getPlayer(game, args.playerId)]
        : [...game.world.players.values()];
      for (const p of players) {
        for (const [item, qty] of Object.entries(args.items)) {
          p.inventory[item] = (p.inventory[item] ?? 0) + qty;
        }
      }
      return { players: players.length };
    },
  }),
};
