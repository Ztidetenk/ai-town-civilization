import { characters } from '../../data/characters';
import { formatDate, gameDate, GAME_DAY_MS } from '../../data/calendar';
import { isTechId } from '../../data/techTree';
import {
  BIRTH_CHANCE,
  BIRTH_ENERGY_COST,
  BIRTH_HUNGER_COST,
  BIRTH_MAX_HUNGER,
  BIRTH_MIN_ENERGY,
  FAMILY_FIRE_RADIUS,
  MAX_POPULATION,
} from '../constants';
import { distance } from '../util/geometry';
import { Agent } from './agent';
import { AgentDescription } from './agentDescription';
import type { Conversation } from './conversation';
import type { Game } from './game';
import { blocked } from './movement';
import { Player } from './player';
import { PlayerDescription } from './playerDescription';

// Population growth. When two well-fed, rested adults finish a real conversation near a
// burning campfire, they may have a child. The child joins the band as a new agent with
// its own character sprite and name, and grows up knowing the ideas both parents share,
// so knowledge passes down the generations. Growth stops at MAX_POPULATION, since every
// person is another LLM-driven agent.

const CHILD_NAMES = ['Ash', 'Wren', 'Flint', 'Moss', 'Reed', 'Fern', 'Ember', 'Rook', 'Sage', 'Brook', 'Hazel', 'Clay'];

const CHILD_TRAITS = [
  'endlessly curious and always asking why things happen',
  'quiet and watchful, noticing details everyone else misses',
  'bold and restless, eager to try things no one has tried',
  'patient and careful, happiest perfecting one thing at a time',
  'warm and talkative, quick to share whatever they learn',
];

/** Game time a parent must wait between children. */
export const BIRTH_COOLDOWN_MS = GAME_DAY_MS;

/** Why these two can't have a child right now, or null if they could. */
export function birthProblem(game: Game, now: number, a: Player, b: Player): string | null {
  if (game.world.players.size >= MAX_POPULATION) {
    return `The band is at its limit of ${MAX_POPULATION} people.`;
  }
  const agents = [...game.world.agents.values()];
  if (![a, b].every((p) => agents.some((ag) => ag.playerId === p.id))) {
    return 'Only members of the band can start a family.';
  }
  for (const p of [a, b]) {
    if (p.lastBirthAt !== undefined && now < p.lastBirthAt + BIRTH_COOLDOWN_MS) {
      return 'One of you had a child too recently.';
    }
    if (p.energy < BIRTH_MIN_ENERGY || p.hunger > BIRTH_MAX_HUNGER) {
      return 'You both need to be well fed and rested.';
    }
  }
  const nearFire = [...game.world.structures.values()].some(
    (s) =>
      s.type === 'campfire' &&
      (s.fuelUntil ?? 0) > now &&
      [a, b].some((p) => distance(p.position, s) <= FAMILY_FIRE_RADIUS),
  );
  if (!nearFire) {
    return 'A family needs the warmth and safety of a burning campfire nearby.';
  }
  return null;
}

/** Called when a conversation ends; may result in a birth. */
export function considerBirth(
  game: Game,
  now: number,
  conversation: Conversation,
  rng: () => number = Math.random,
) {
  if (conversation.numMessages < 2 || conversation.participants.size !== 2) return;
  const members = [...conversation.participants.values()];
  if (!members.every((m) => m.status.kind === 'participating')) return;
  const [a, b] = members.map((m) => game.world.players.get(m.playerId));
  if (!a || !b || birthProblem(game, now, a, b) !== null) return;
  if (rng() >= BIRTH_CHANCE) return;
  bearChild(game, now, a, b, rng);
}

export function bearChild(game: Game, now: number, a: Player, b: Player, rng: () => number = Math.random) {
  const names = new Set([...game.playerDescriptions.values()].map((d) => d.name));
  const name = CHILD_NAMES.find((n) => !names.has(n)) ?? `Child ${game.world.players.size + 1}`;
  const usedSprites = new Set([...game.playerDescriptions.values()].map((d) => d.character));
  const freeSprites = characters.filter((c) => !usedSprites.has(c.name));
  const pool = freeSprites.length > 0 ? freeSprites : characters;
  const character = pool[Math.floor(rng() * pool.length)].name;

  const position = spawnNear(game, now, a) ?? spawnNear(game, now, b);
  if (!position) {
    // Nowhere to stand: skip rather than place someone inside a wall.
    return undefined;
  }

  const nameA = game.playerDescriptions.get(a.id)?.name ?? a.id;
  const nameB = game.playerDescriptions.get(b.id)?.name ?? b.id;
  const born = formatDate(gameDate(game.world.civ.foundedAt ?? now, now));
  const trait = CHILD_TRAITS[Math.floor(rng() * CHILD_TRAITS.length)];
  // Children grow up knowing what both parents personally understand.
  const inherited = [...a.knownTech].filter((t) => isTechId(t) && b.knownTech.has(t));

  const playerId = game.allocId('players');
  game.world.players.set(
    playerId,
    new Player({
      id: playerId,
      lastInput: now,
      position,
      facing: { dx: 0, dy: 1 },
      speed: 0,
      knownTech: inherited,
      bornAt: now,
    }),
  );
  const identity = `${name} was born on ${born} to ${nameA} and ${nameB}, and is ${trait}.`;
  game.playerDescriptions.set(
    playerId,
    new PlayerDescription({ playerId, character, name, description: identity }),
  );
  const agentId = game.allocId('agents');
  game.world.agents.set(agentId, new Agent({ id: agentId, playerId }));
  game.agentDescriptions.set(
    agentId,
    new AgentDescription({
      agentId,
      identity,
      plan: `You want to learn everything ${nameA} and ${nameB} know, then discover something new of your own.`,
    }),
  );
  game.descriptionsModified = true;

  for (const parent of [a, b]) {
    parent.lastBirthAt = now;
    parent.energy = Math.max(0, parent.energy - BIRTH_ENERGY_COST);
    parent.hunger = Math.min(100, parent.hunger + BIRTH_HUNGER_COST);
    game.logOutcome(parent.id, {
      kind: 'success',
      action: 'family',
      text: `Your child ${name} was born. Teach them what you know.`,
    });
  }
  game.recordCivEvent({ kind: 'born', playerId, parentIds: [a.id, b.id], time: now });
  return playerId;
}

function spawnNear(game: Game, now: number, parent: Player) {
  const cx = Math.round(parent.position.x);
  const cy = Math.round(parent.position.y);
  for (let r = 1; r <= 4; r++) {
    for (let dx = -r; dx <= r; dx++) {
      for (let dy = -r; dy <= r; dy++) {
        if (Math.max(Math.abs(dx), Math.abs(dy)) !== r) continue;
        const tile = { x: cx + dx, y: cy + dy };
        if (!blocked(game, now, tile)) return tile;
      }
    }
  }
  return undefined;
}

