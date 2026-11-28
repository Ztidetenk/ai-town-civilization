import { characters } from '../../data/characters';
import { dateFromDays, formatDate } from '../../data/calendar';
import { ItemCounts, isTechId } from '../../data/techTree';
import { addWhatFits, describeItems } from './civRules';
import {
  ADULT_AGE_DAYS,
  BIRTH_CHANCE,
  BIRTH_ENERGY_COST,
  BIRTH_HUNGER_COST,
  BIRTH_MAX_HUNGER,
  BIRTH_MIN_ENERGY,
  ELDER_AGE_DAYS,
  FAMILY_FIRE_RADIUS,
  FOUNDER_AGE_DAYS,
  LIFESPAN_MIN_DAYS,
  LIFESPAN_SPREAD_DAYS,
  MAX_HUNGER,
  BAND_FLOOR,
  MAX_POPULATION,
  MIN_SURVIVORS,
  NEWCOMER_INTERVAL_DAYS,
  STARVATION_DEATH_DAYS,
} from '../constants';
import { distance } from '../util/geometry';
import { Agent, SerializedAgent } from './agent';
import { AgentDescription, SerializedAgentDescription } from './agentDescription';
import { PlayerDescription, SerializedPlayerDescription } from './playerDescription';
import type { SerializedPlayer } from './player';
import type { Conversation } from './conversation';
import type { Game } from './game';
import { GameId, parseGameId } from './ids';
import { blocked } from './movement';
import { Player } from './player';

// The band's life cycle.
//
// Births: when two well-fed, rested adults finish a real conversation near a burning
// campfire, they may have a child. The child joins the band as a new agent with its own
// character sprite and name, and grows up knowing the ideas both parents share.
//
// Ageing and death: everyone ages in game days. Children can't start families, elders
// teach more effectively, and each person has a natural lifespan. People also die if they
// starve for a full game day. The dead leave their belongings to a child (or the nearest
// person), and any knowledge they never taught is lost with them.
//
// Population stays between MIN_SURVIVORS and MAX_POPULATION, since every person is another
// LLM-driven agent and an empty world would stop the simulation.

const CHILD_NAMES = ['Ash', 'Wren', 'Flint', 'Moss', 'Reed', 'Fern', 'Ember', 'Rook', 'Sage', 'Brook', 'Hazel', 'Clay'];

const CHILD_TRAITS = [
  'endlessly curious and always asking why things happen',
  'quiet and watchful, noticing details everyone else misses',
  'bold and restless, eager to try things no one has tried',
  'patient and careful, happiest perfecting one thing at a time',
  'warm and talkative, quick to share whatever they learn',
];

const NEWCOMER_NAMES = ['Tarn', 'Iska', 'Oren', 'Lume', 'Kesh', 'Mara', 'Juno', 'Bram', 'Nell', 'Corin', 'Yara', 'Dov'];

const NEWCOMER_TRAITS = [
  'a wanderer who has seen far-off valleys and misses having people around',
  'a lone hunter, tough and practical, who came looking for a fire to share',
  'a forager from a scattered band, full of questions about how things work',
  'a quiet traveller who learns fast by watching others closely',
];

export type LifeStage = 'child' | 'adult' | 'elder';

/** Whether a player is one of the band's agents (humans don't age, breed or die). */
export function isBandMember(game: Game, player: Player) {
  return [...game.world.agents.values()].some((a) => a.playerId === player.id);
}

export function ageOf(game: Game, player: Player, now: number): number {
  return Math.max(0, Math.floor(game.today(now) - (player.bornDay ?? -FOUNDER_AGE_DAYS)));
}

export function lifeStage(game: Game, player: Player, now: number): LifeStage {
  const age = ageOf(game, player, now);
  if (age < ADULT_AGE_DAYS) return 'child';
  if (age >= ELDER_AGE_DAYS) return 'elder';
  return 'adult';
}

/** A stable per-person lifespan, so everyone doesn't die on the same day. */
export function lifespanDays(playerId: string): number {
  let h = 0;
  for (const ch of playerId) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  return LIFESPAN_MIN_DAYS + (h % (LIFESPAN_SPREAD_DAYS + 1));
}

// ---------------------------------------------------------------------------
// Births
// ---------------------------------------------------------------------------

/** Why these two can't have a child right now, or null if they could. */
export function birthProblem(game: Game, now: number, a: Player, b: Player): string | null {
  if (game.world.players.size >= MAX_POPULATION) {
    return `The band is at its limit of ${MAX_POPULATION} people.`;
  }
  if (![a, b].every((p) => isBandMember(game, p))) {
    return 'Only members of the band can start a family.';
  }
  const today = game.today(now);
  for (const p of [a, b]) {
    if (lifeStage(game, p, now) !== 'adult') {
      return 'Only adults in their prime can start a family.';
    }
    if (p.lastBirthDay !== undefined && today < p.lastBirthDay + 1) {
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

/** A sprite nobody is using yet, if there is one. */
function pickSprite(game: Game, rng: () => number) {
  const usedSprites = new Set(
    [...game.world.players.keys()].map((id) => game.playerDescriptions.get(id)?.character),
  );
  const freeSprites = characters.filter((c) => !usedSprites.has(c.name));
  const pool = freeSprites.length > 0 ? freeSprites : characters;
  return pool[Math.floor(rng() * pool.length)].name;
}

/** Adds a new member of the band: a player, its description and an agent to drive it. */
function addPerson(
  game: Game,
  now: number,
  person: {
    name: string;
    character: string;
    position: { x: number; y: number };
    knownTech: string[];
    bornDay: number;
    parents?: GameId<'players'>[];
    identity: string;
    plan: string;
  },
) {
  const playerId = game.allocId('players');
  game.world.players.set(
    playerId,
    new Player({
      id: playerId,
      lastInput: now,
      position: person.position,
      facing: { dx: 0, dy: 1 },
      speed: 0,
      knownTech: person.knownTech,
      bornDay: person.bornDay,
      parents: person.parents,
    }),
  );
  game.playerDescriptions.set(
    playerId,
    new PlayerDescription({ playerId, character: person.character, name: person.name, description: person.identity }),
  );
  const agentId = game.allocId('agents');
  game.world.agents.set(agentId, new Agent({ id: agentId, playerId }));
  game.agentDescriptions.set(
    agentId,
    new AgentDescription({ agentId, identity: person.identity, plan: person.plan }),
  );
  game.descriptionsModified = true;
  return playerId;
}

function unusedName(game: Game, names: string[], fallback: string) {
  const taken = new Set([...game.playerDescriptions.values()].map((d) => d.name));
  return names.find((n) => !taken.has(n)) ?? `${fallback} ${game.world.nextId}`;
}

export function bearChild(game: Game, now: number, a: Player, b: Player, rng: () => number = Math.random) {
  const name = unusedName(game, CHILD_NAMES, 'Child');
  const character = pickSprite(game, rng);

  const position = spawnNear(game, now, a) ?? spawnNear(game, now, b);
  if (!position) {
    // Nowhere to stand: skip rather than place someone inside a wall.
    return undefined;
  }

  const today = game.today(now);
  const nameA = game.playerDescriptions.get(a.id)?.name ?? a.id;
  const nameB = game.playerDescriptions.get(b.id)?.name ?? b.id;
  const born = formatDate(dateFromDays(today));
  const trait = CHILD_TRAITS[Math.floor(rng() * CHILD_TRAITS.length)];
  // Children grow up knowing what both parents personally understand.
  const inherited = [...a.knownTech].filter((t) => isTechId(t) && b.knownTech.has(t));

  const playerId = addPerson(game, now, {
    name,
    character,
    position,
    knownTech: inherited,
    bornDay: today,
    parents: [a.id, b.id],
    identity: `${name} was born on ${born} to ${nameA} and ${nameB}, and is ${trait}.`,
    plan: `You want to learn everything ${nameA} and ${nameB} know, then discover something new of your own.`,
  });

  for (const parent of [a, b]) {
    parent.lastBirthDay = today;
    parent.energy = Math.max(0, parent.energy - BIRTH_ENERGY_COST);
    parent.hunger = Math.min(MAX_HUNGER, parent.hunger + BIRTH_HUNGER_COST);
    game.logOutcome(parent.id, {
      kind: 'success',
      action: 'family',
      text: `Your child ${name} was born. Teach them what you know.`,
    });
  }
  game.recordCivEvent({ kind: 'born', playerId, parentIds: [a.id, b.id], time: now });
  return playerId;
}

/**
 * A small band grows by more than births: while it's below BAND_FLOOR, a wanderer joins
 * every NEWCOMER_INTERVAL_DAYS, near the camp. They know only the basics, so there is
 * plenty to teach them. Runs every tick.
 */
export function tickNewcomers(game: Game, now: number, rng: () => number = Math.random) {
  const civ = game.world.civ;
  const today = game.today(now);
  const band = [...game.world.players.values()].filter((p) => isBandMember(game, p));
  if (band.length === 0 || band.length >= BAND_FLOOR || game.world.players.size >= MAX_POPULATION) return;
  if (civ.lastArrivalDay !== undefined && today < civ.lastArrivalDay + NEWCOMER_INTERVAL_DAYS) return;
  // Arrive by the camp: next to whoever is nearest a campfire, else anyone.
  const fires = [...game.world.structures.values()].filter((s) => s.type === 'campfire');
  const host =
    band
      .map((p) => ({ p, d: Math.min(Infinity, ...fires.map((f) => distance(f, p.position))) }))
      .sort((x, y) => x.d - y.d)[0]?.p ?? band[0];
  const position = spawnNear(game, now, host);
  if (!position) return;
  civ.lastArrivalDay = today;
  const name = unusedName(game, NEWCOMER_NAMES, 'Wanderer');
  const trait = NEWCOMER_TRAITS[Math.floor(rng() * NEWCOMER_TRAITS.length)];
  const age = ADULT_AGE_DAYS + 4 + Math.floor(rng() * 10);
  const playerId = addPerson(game, now, {
    name,
    character: pickSprite(game, rng),
    position,
    knownTech: ['observation', 'foraging'],
    bornDay: today - age,
    identity: `${name} is ${trait}, and joined the band on ${formatDate(dateFromDays(today))}.`,
    plan: 'You want to learn everything this band knows, earn your place at their fire, and then discover something new.',
  });
  console.log(`${name} came from afar and joined the band.`);
  game.recordCivEvent({ kind: 'arrived', playerId, time: now });
  return playerId;
}

/**
 * Repair tool: brings back someone exactly as archived (knowledge, research, age, needs
 * and belongings), standing next to the first band member. Used by `testing:restorePlayer`.
 */
export function restorePerson(
  game: Game,
  now: number,
  data: {
    player: SerializedPlayer;
    agent: SerializedAgent;
    playerDescription: SerializedPlayerDescription;
    agentDescription: SerializedAgentDescription;
  },
) {
  const playerId = parseGameId('players', data.player.id);
  if (game.world.players.has(playerId)) throw new Error(`${data.player.id} is already in the world.`);
  const near = [...game.world.players.values()].find((p) => isBandMember(game, p));
  const position = (near && spawnNear(game, now, near)) ?? data.player.position;
  const player = new Player({
    ...data.player,
    position,
    lastInput: now,
    speed: 0,
    pathfinding: undefined,
    activity: undefined,
    task: undefined,
    starvingSinceDay: undefined,
  });
  game.world.players.set(playerId, player);
  game.playerDescriptions.set(playerId, new PlayerDescription(data.playerDescription));
  const agentId = parseGameId('agents', data.agent.id);
  game.world.agents.set(
    agentId,
    new Agent({
      ...data.agent,
      inProgressOperation: undefined,
      toRemember: undefined,
    }),
  );
  game.agentDescriptions.set(agentId, new AgentDescription(data.agentDescription));
  game.descriptionsModified = true;
  return { playerId, knows: player.knownTech.size };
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

// ---------------------------------------------------------------------------
// Ageing and death
// ---------------------------------------------------------------------------

/** Advances ageing, starvation and natural death for the band. Runs every tick. */
export function tickLife(game: Game, now: number) {
  const today = game.today(now);
  for (const player of [...game.world.players.values()]) {
    if (!isBandMember(game, player)) continue;
    // Founders (and people from worlds created before ageing) arrive as young adults.
    player.bornDay ??= today - FOUNDER_AGE_DAYS;

    const starving = player.energy <= 0 && player.hunger >= MAX_HUNGER;
    if (!starving) {
      delete player.starvingSinceDay;
    } else {
      player.starvingSinceDay ??= today;
    }

    let cause: string | undefined;
    if (today - player.bornDay >= lifespanDays(player.id)) {
      cause = 'old age';
    } else if (
      player.starvingSinceDay !== undefined &&
      today - player.starvingSinceDay >= STARVATION_DEATH_DAYS
    ) {
      cause = 'starvation';
    }
    // Starvation can take anyone above the minimum; old age only once the band is larger
    // than BAND_FLOOR, so a newcomer arriving never costs the band an elder (and their
    // knowledge) on the spot.
    const bandSize = [...game.world.players.values()].filter((p) => isBandMember(game, p)).length;
    const floor = cause === 'old age' ? BAND_FLOOR : MIN_SURVIVORS;
    if (cause && bandSize > floor) {
      die(game, now, player, cause);
    }
  }
}

/** Removes a person from the band, passing their belongings to an heir. */
export function die(game: Game, now: number, player: Player, cause: string) {
  const living = [...game.world.players.values()].filter(
    (p) => p.id !== player.id && isBandMember(game, p),
  );
  const heir =
    living.find((p) => p.parents?.includes(player.id)) ??
    living.sort((x, y) => distance(x.position, player.position) - distance(y.position, player.position))[0];
  const estate = Object.entries(player.inventory).filter(([, q]) => q > 0);
  if (heir && estate.length > 0) {
    // The heir takes what they can carry (food and shells first), the rest is shared among
    // the others, and whatever nobody can carry is left behind, so an inheritance never
    // pins a survivor in place.
    let rest = addWhatFits(game.world, heir, Object.fromEntries(estate) as ItemCounts);
    for (const other of living) {
      if (other.id === heir.id || Object.keys(rest).length === 0) continue;
      rest = addWhatFits(game.world, other, rest);
    }
    const name = game.playerDescriptions.get(player.id)?.name ?? 'Someone';
    const lost = Object.keys(rest).length ? ` Too much to carry; left behind: ${describeItems(rest)}.` : '';
    game.logOutcome(heir.id, {
      kind: 'observation',
      action: 'inherit',
      text: `${name} died of ${cause}. You inherited what you could carry of their belongings.${lost}`,
    });
  }
  const age = ageOf(game, player, now);
  // `leave` ends any conversation and removes the player; the agent goes with them. Both
  // are archived by saveWorld.
  player.leave(game, now);
  for (const [agentId, agent] of game.world.agents.entries()) {
    if (agent.playerId === player.id) game.world.agents.delete(agentId as GameId<'agents'>);
  }
  game.recordCivEvent({
    kind: 'died',
    playerId: player.id,
    otherPlayerId: heir?.id,
    detail: `${cause}, aged ${age} days`,
    time: now,
  });
}
