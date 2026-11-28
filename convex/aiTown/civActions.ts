import {
  ERAS,
  GATHER_TECH,
  ITEMS,
  RECIPES,
  RECIPE_TECH,
  RESOURCE_TYPES,
  STRUCTURES,
  STRUCTURE_TECH,
  TECHS,
  TechId,
  bestToolMultiplier,
  canBuildStructure,
  canGatherResource,
  canUseRecipe,
  isItemId,
  isRecipeId,
  isStructureTypeId,
  isTechId,
  missingItems,
  missingPrerequisites,
  techMultiplier,
  ItemId,
  StructureTypeId,
  ResourceTypeId,
} from '../../data/techTree';
import {
  COLLABORATION_MULTIPLIER,
  ELDER_TEACH_MULTIPLIER,
  MAX_MARKET_OFFERS,
  MAX_OFFER_PRICE,
  MAX_OFFERS_PER_SELLER,
  PASSIVE_LEARNING_MIN_MESSAGES,
  PASSIVE_LEARNING_POINTS,
  FIRE_FUEL_PER_WOOD_MS,
  MAX_ENERGY,
  MAX_FIRE_FUEL_MS,
  MAX_GATHER_BATCH,
  MAX_STRUCTURES,
  REACH_DISTANCE,
  RESEARCH_COOLDOWN_MS,
  RESEARCH_ENERGY_COST,
  RESEARCH_POINTS_PER_ACTION,
  TEACH_ENERGY_COST,
  TEACH_POINTS_PER_SESSION,
  WELL_FED_RESEARCH_MULTIPLIER,
} from '../constants';
import { distance } from '../util/geometry';
import { Point } from '../util/types';
import {
  ActionResult,
  addItems,
  describeItems,
  energyFactor,
  fail,
  hasItems,
  inReach,
  inventoryFitProblem,
  knownTechs,
  knows,
  ok,
  removeItems,
  round1,
  shedLoad,
  techName,
} from './civRules';
import { ResourceNode, Structure, tileIsOpen } from './civilization';
import type { Game } from './game';
import { GameId, parseGameId } from './ids';
import { blocked, movePlayer } from './movement';
import { lifeStage } from './civFamily';
import type { Conversation } from './conversation';
import type { Player } from './player';

// The civilization game rules. Every function validates its inputs against the current
// world state and either applies the action or returns a reason it was rejected; none of
// them throw for bad input. Callers decide whether a rejection is an error (human UI) or
// feedback (agents, via their scratchpad).
//
// Location-bound actions (gather, craft at a structure, build) start a `task`: the player
// walks over if needed, then `civTick` advances the work over time.

// ---------------------------------------------------------------------------
// Shared helpers
// ---------------------------------------------------------------------------

export function inConversation(game: Game, player: Player) {
  const conversation = game.world.playerConversation(player);
  return conversation?.participants.get(player.id)?.status.kind === 'participating'
    ? conversation
    : undefined;
}

function tryParse<T extends 'resources' | 'structures' | 'players'>(type: T, id: string) {
  try {
    return parseGameId(type, id);
  } catch {
    return undefined;
  }
}

export function isLit(structure: Structure, now: number) {
  return structure.type !== 'campfire' || (structure.fuelUntil ?? 0) > now;
}

/** Nearest structure of a type (lit, for campfires), or undefined. */
export function nearestStructure(
  game: Game,
  from: Point,
  type: StructureTypeId,
  now: number,
): Structure | undefined {
  let best: Structure | undefined;
  let bestDistance = Infinity;
  for (const s of game.world.structures.values()) {
    if (s.type !== type || !isLit(s, now)) continue;
    const d = distance(from, s);
    if (d < bestDistance) {
      best = s;
      bestDistance = d;
    }
  }
  return best;
}

export function structureReach(structure: Structure) {
  return Math.max(REACH_DISTANCE, STRUCTURES[structure.type].useRadius);
}

/**
 * Starts walking within `reach` of `target`. Returns 'here' if already in reach,
 * 'walking' if a move was started, or a failure.
 */
export function walkWithinReach(
  game: Game,
  now: number,
  player: Player,
  target: Point,
  reach: number,
  canStandOnTarget: boolean,
): 'here' | 'walking' | ActionResult {
  if (inReach(player, target, reach)) {
    return 'here';
  }
  const r = Math.ceil(reach);
  const candidates: Point[] = [];
  for (let dx = -r; dx <= r; dx++) {
    for (let dy = -r; dy <= r; dy++) {
      const tile = { x: target.x + dx, y: target.y + dy };
      if (dx === 0 && dy === 0 && !canStandOnTarget) continue;
      if (distance(tile, target) > reach) continue;
      if (blocked(game, now, tile, player.id)) continue;
      candidates.push(tile);
    }
  }
  if (candidates.length === 0) {
    return fail(`There's no open ground next to (${target.x}, ${target.y}) to stand on.`);
  }
  candidates.sort((a, b) => distance(a, player.position) - distance(b, player.position));
  try {
    movePlayer(game, now, player, candidates[0]);
  } catch (e: any) {
    return fail(e.message);
  }
  return 'walking';
}

function cancelTask(game: Game, player: Player, why: string) {
  if (!player.task) return;
  game.logOutcome(player.id, { kind: 'observation', action: player.task.kind, text: why });
  delete player.task;
}

function researchMultiplier(game: Game, player: Player, now: number) {
  const wellFed = (player.wellFedUntil ?? 0) > now ? WELL_FED_RESEARCH_MULTIPLIER : 1;
  return (
    techMultiplier(knownTechs(game.world, player), 'researchSpeed') * wellFed * energyFactor(player)
  );
}

// ---------------------------------------------------------------------------
// Gathering
// ---------------------------------------------------------------------------

export type GatherSource =
  | { kind: 'node'; node: ResourceNode; item: ItemId; position: Point }
  | { kind: 'structure'; structure: Structure; item: ItemId; position: Point };

export function findGatherSource(game: Game, targetId: string): GatherSource | undefined {
  const nodeId = tryParse('resources', targetId);
  if (nodeId) {
    const node = game.world.resourceNodes.get(nodeId);
    return node && { kind: 'node', node, item: RESOURCE_TYPES[node.type].yields, position: node };
  }
  const structureId = tryParse('structures', targetId);
  if (structureId) {
    const structure = game.world.structures.get(structureId);
    const produces = structure && STRUCTURES[structure.type].produces;
    return produces && { kind: 'structure', structure: structure!, item: produces.item, position: structure! };
  }
  return undefined;
}

export function sourceAvailable(source: GatherSource) {
  return source.kind === 'node'
    ? source.node.available
    : Math.floor(source.structure.stock ?? 0);
}

/** Why `player` can't gather from `source` right now, or null if they can. */
export function gatherProblem(game: Game, player: Player, source: GatherSource): string | null {
  if (source.kind === 'node') {
    const type = source.node.type;
    const def = RESOURCE_TYPES[type];
    if (!canGatherResource(type, knownTechs(game.world, player))) {
      const tech = GATHER_TECH.get(type)!;
      return `You don't know how to work a ${def.name.toLowerCase()} yet; that takes ${techName(tech)}.`;
    }
    if (def.requiresTool && bestToolMultiplier(player.inventory, type) === 0) {
      return `A ${def.name.toLowerCase()} can't be worked by hand; carry a suitable tool (e.g. a pickaxe).`;
    }
  }
  if (sourceAvailable(source) < 1) {
    const name =
      source.kind === 'node'
        ? RESOURCE_TYPES[source.node.type].name
        : STRUCTURES[source.structure.type].name;
    return `The ${name.toLowerCase()} is exhausted for now; it will regrow over time.`;
  }
  return inventoryFitProblem(game.world, player, { [source.item]: 1 });
}

export function gatherDurationMs(game: Game, player: Player, source: GatherSource) {
  const known = knownTechs(game.world, player);
  let base = 2500;
  let tool = 1;
  if (source.kind === 'node') {
    const type: ResourceTypeId = source.node.type;
    base = RESOURCE_TYPES[type].gatherMs;
    tool = Math.max(1, bestToolMultiplier(player.inventory, type));
  }
  return base / (tool * techMultiplier(known, 'gatherSpeed') * energyFactor(player));
}

export function startGather(
  game: Game,
  now: number,
  player: Player,
  args: { targetId: string; quantity?: number },
): ActionResult {
  if (inConversation(game, player)) {
    return fail(`You're in a conversation; finish it before gathering.`);
  }
  const source = findGatherSource(game, args.targetId);
  if (!source) {
    return fail(`There's nothing to gather at "${args.targetId}". Pick a resource from the nearby list.`);
  }
  const problem = gatherProblem(game, player, source);
  if (problem) return fail(problem);
  const quantity = Math.max(1, Math.min(MAX_GATHER_BATCH, Math.floor(args.quantity ?? 5)));

  const canStandOn = source.kind === 'node' || !STRUCTURES[source.structure.type].blocksMovement;
  const walk = walkWithinReach(game, now, player, source.position, REACH_DISTANCE, canStandOn);
  if (typeof walk !== 'string') return walk;

  if (player.task) cancelTask(game, player, `Stopped ${player.task.kind} to gather instead.`);
  player.task = {
    kind: 'gather',
    targetId: args.targetId,
    started: now,
    nextUnitAt: walk === 'here' ? now + gatherDurationMs(game, player, source) : 0,
    remaining: quantity,
    gathered: 0,
  };
  const itemName = ITEMS[source.item].name.toLowerCase();
  return ok(
    walk === 'here'
      ? `Gathering up to ${quantity} ${itemName}.`
      : `Walking over to gather up to ${quantity} ${itemName}.`,
  );
}

// ---------------------------------------------------------------------------
// Crafting
// ---------------------------------------------------------------------------

/** Why `player` can't craft `recipeId` (ignoring location), or null if they can. */
export function craftProblem(game: Game, player: Player, recipeId: string, now: number): string | null {
  if (!isRecipeId(recipeId)) {
    if (isTechId(recipeId)) {
      return `"${recipeId}" is an idea, not something you craft: use {"kind":"research","techId":"${recipeId}"} to work it out.`;
    }
    return `"${recipeId}" isn't a known recipe. Only craft recipes listed under "You could do right now".`;
  }
  const recipe = RECIPES[recipeId];
  if (!canUseRecipe(recipeId, knownTechs(game.world, player))) {
    return `You don't know how to ${recipe.name.toLowerCase()} yet; that takes ${techName(RECIPE_TECH.get(recipeId)!)}.`;
  }
  const missing = missingItems(player.inventory, recipe.inputs);
  if (missing.length > 0) {
    return `To ${recipe.name.toLowerCase()} you still need ${describeItems(missing)}.`;
  }
  if (
    recipe.requiresToolOneOf &&
    !recipe.requiresToolOneOf.some((t) => (player.inventory[t] ?? 0) > 0)
  ) {
    return `To ${recipe.name.toLowerCase()} you need to carry one of: ${recipe.requiresToolOneOf
      .map((t) => ITEMS[t].name.toLowerCase())
      .join(', ')}.`;
  }
  if (recipe.requiresStructure && !nearestStructure(game, player.position, recipe.requiresStructure, now)) {
    const s = recipe.requiresStructure;
    return `To ${recipe.name.toLowerCase()} you need a ${s === 'campfire' ? 'lit campfire' : STRUCTURES[s].name.toLowerCase()}, and there isn't one${
      STRUCTURE_TECH.get(s) ? ` (building one takes ${techName(STRUCTURE_TECH.get(s)!)})` : ''
    }.`;
  }
  return inventoryFitProblem(
    game.world,
    player,
    { [recipe.output.item]: recipe.output.quantity },
    recipe.inputs,
  );
}

export function startCraft(
  game: Game,
  now: number,
  player: Player,
  args: { recipeId: string },
): ActionResult {
  if (inConversation(game, player)) {
    return fail(`You're in a conversation; finish it before crafting.`);
  }
  const problem = craftProblem(game, player, args.recipeId, now);
  if (problem) return fail(problem);
  const recipe = RECIPES[args.recipeId as keyof typeof RECIPES];

  let structure: Structure | undefined;
  let walk: 'here' | 'walking' = 'here';
  if (recipe.requiresStructure) {
    structure = nearestStructure(game, player.position, recipe.requiresStructure, now)!;
    const result = walkWithinReach(
      game,
      now,
      player,
      structure,
      structureReach(structure),
      !STRUCTURES[structure.type].blocksMovement,
    );
    if (typeof result !== 'string') return result;
    walk = result;
  }
  if (player.task) cancelTask(game, player, `Stopped ${player.task.kind} to craft instead.`);
  player.task = {
    kind: 'craft',
    recipeId: args.recipeId,
    structureId: structure?.id,
    started: now,
    until: walk === 'here' ? now + recipe.craftMs / energyFactor(player) : 0,
  };
  return ok(walk === 'here' ? `Started: ${recipe.name}.` : `Walking to the ${STRUCTURES[structure!.type].name.toLowerCase()} to ${recipe.name.toLowerCase()}.`);
}

/** Applies a finished craft. Re-checks everything since time has passed. */
export function completeCraft(game: Game, now: number, player: Player, recipeId: string): ActionResult {
  const problem = craftProblem(game, player, recipeId, now);
  if (problem) return fail(problem);
  const recipe = RECIPES[recipeId as keyof typeof RECIPES];
  removeItems(player.inventory, recipe.inputs);
  addItems(player.inventory, { [recipe.output.item]: recipe.output.quantity });
  return ok(`Made ${describeItems({ [recipe.output.item]: recipe.output.quantity })}.`);
}

// ---------------------------------------------------------------------------
// Construction
// ---------------------------------------------------------------------------

const NEIGHBORS4 = [
  { dx: 1, dy: 0 },
  { dx: -1, dy: 0 },
  { dx: 0, dy: 1 },
  { dx: 0, dy: -1 },
];

/**
 * Whether a structure may be placed at (x, y). Rules:
 * - on an open map tile inside the map's outer ring, not on a node or another structure;
 * - movement-blocking structures need a clear 1-tile perimeter: no other blocking
 *   structure, resource node or player adjacent (so nothing is walled in and nobody is
 *   built over);
 * - a blocking structure must not disconnect the walkable tiles around it.
 */
/** The parts of the game placement checks need, so prompts can suggest sites too. */
export type PlacementView = Pick<Game, 'worldMap' | 'world' | 'structureBlocks'>;

export function placementProblem(
  game: PlacementView,
  now: number,
  type: StructureTypeId,
  x: number,
  y: number,
  // The builder stands beside the site while working, so they don't count as in the way.
  builderId?: GameId<'players'>,
): string | null {
  const map = game.worldMap;
  if (!Number.isInteger(x) || !Number.isInteger(y)) {
    return `Build sites must be whole tile coordinates, not (${x}, ${y}).`;
  }
  if (x < 1 || y < 1 || x >= map.width - 1 || y >= map.height - 1) {
    return `(${x}, ${y}) is off the map or on its edge; the map is ${map.width}x${map.height}.`;
  }
  if (!tileIsOpen(map, x, y)) {
    return `(${x}, ${y}) is solid ground (a wall, tree line or water); pick an open tile.`;
  }
  for (const s of game.world.structures.values()) {
    if (s.x === x && s.y === y) return `There's already a ${STRUCTURES[s.type].name.toLowerCase()} at (${x}, ${y}).`;
  }
  for (const n of game.world.resourceNodes.values()) {
    if (n.x === x && n.y === y) return `(${x}, ${y}) is a ${RESOURCE_TYPES[n.type].name.toLowerCase()}; build beside it instead.`;
  }
  if (!STRUCTURES[type].blocksMovement) {
    return null;
  }
  const adjacent = (p: { x: number; y: number }) =>
    Math.max(Math.abs(p.x - x), Math.abs(p.y - y)) <= 1;
  for (const s of game.world.structures.values()) {
    if (STRUCTURES[s.type].blocksMovement && adjacent(s)) {
      return `Too close to the ${STRUCTURES[s.type].name.toLowerCase()} at (${s.x}, ${s.y}); leave a walkable tile between buildings.`;
    }
  }
  for (const n of game.world.resourceNodes.values()) {
    if (adjacent(n)) {
      return `Too close to the ${RESOURCE_TYPES[n.type].name.toLowerCase()} at (${n.x}, ${n.y}); people need room to reach it.`;
    }
  }
  for (const p of game.world.players.values()) {
    if (p.id === builderId) {
      if (Math.floor(p.position.x) === x && Math.floor(p.position.y) === y) {
        return `You're standing on the build site; step beside it.`;
      }
      continue;
    }
    if (Math.max(Math.abs(p.position.x - x), Math.abs(p.position.y - y)) < 1.5) {
      return `Someone is standing at or next to (${x}, ${y}).`;
    }
  }
  if (!staysConnected(game, x, y)) {
    return `Building at (${x}, ${y}) would cut off the paths around it.`;
  }
  return null;
}

/** True if the open tiles around (x, y) can still reach each other once it's blocked. */
function staysConnected(game: PlacementView, x: number, y: number): boolean {
  const map = game.worldMap;
  const walkable = (tx: number, ty: number) =>
    !(tx === x && ty === y) && tileIsOpen(map, tx, ty) && !game.structureBlocks(tx, ty);
  const sides = NEIGHBORS4.map(({ dx, dy }) => ({ x: x + dx, y: y + dy })).filter((p) =>
    walkable(p.x, p.y),
  );
  if (sides.length <= 1) return true;
  const key = (tx: number, ty: number) => tx * map.height + ty;
  const targets = new Set(sides.slice(1).map((p) => key(p.x, p.y)));
  const seen = new Set([key(sides[0].x, sides[0].y)]);
  const queue = [sides[0]];
  while (queue.length > 0 && targets.size > 0) {
    const cur = queue.pop()!;
    targets.delete(key(cur.x, cur.y));
    for (const { dx, dy } of NEIGHBORS4) {
      const nx = cur.x + dx;
      const ny = cur.y + dy;
      const k = key(nx, ny);
      if (seen.has(k) || !walkable(nx, ny)) continue;
      seen.add(k);
      queue.push({ x: nx, y: ny });
    }
  }
  return targets.size === 0;
}

/** Why `player` can't build `type` at (x, y), or null if they can. */
export function buildProblem(
  game: Game,
  now: number,
  player: Player,
  type: string,
  x: number,
  y: number,
): string | null {
  if (!isStructureTypeId(type)) {
    return `"${type}" isn't a known kind of structure.`;
  }
  const def = STRUCTURES[type];
  if (!canBuildStructure(type, knownTechs(game.world, player))) {
    return `You don't know how to build a ${def.name.toLowerCase()} yet; that takes ${techName(STRUCTURE_TECH.get(type)!)}.`;
  }
  if (game.world.structures.size >= MAX_STRUCTURES) {
    return `The town can't support more than ${MAX_STRUCTURES} structures.`;
  }
  const missing = missingItems(player.inventory, def.cost);
  if (missing.length > 0) {
    return `To build a ${def.name.toLowerCase()} you still need ${describeItems(missing)}.`;
  }
  return placementProblem(game, now, type, x, y, player.id);
}

export function startBuild(
  game: Game,
  now: number,
  player: Player,
  args: { structureType: string; x: number; y: number },
): ActionResult {
  if (inConversation(game, player)) {
    return fail(`You're in a conversation; finish it before building.`);
  }
  const problem = buildProblem(game, now, player, args.structureType, args.x, args.y);
  if (problem) return fail(problem);
  const type = args.structureType as StructureTypeId;
  const def = STRUCTURES[type];
  const site = { x: args.x, y: args.y };
  const walk = walkWithinReach(game, now, player, site, REACH_DISTANCE, !def.blocksMovement);
  if (typeof walk !== 'string') return walk;
  if (player.task) cancelTask(game, player, `Stopped ${player.task.kind} to build instead.`);
  player.task = {
    kind: 'build',
    structureType: type,
    x: site.x,
    y: site.y,
    started: now,
    until: walk === 'here' ? now + def.buildMs / energyFactor(player) : 0,
  };
  return ok(
    walk === 'here'
      ? `Building a ${def.name.toLowerCase()} at (${site.x}, ${site.y}).`
      : `Walking to (${site.x}, ${site.y}) to build a ${def.name.toLowerCase()}.`,
  );
}

export function completeBuild(
  game: Game,
  now: number,
  player: Player,
  type: string,
  x: number,
  y: number,
): ActionResult {
  // Re-check everything: materials or the site may have changed while working.
  const problem = buildProblem(game, now, player, type, x, y);
  if (problem) return fail(problem);
  const structureType = type as StructureTypeId;
  const def = STRUCTURES[structureType];
  removeItems(player.inventory, def.cost);
  const structure = new Structure({
    id: game.allocId('structures'),
    type: structureType,
    x,
    y,
    builtBy: player.id,
    builtAt: now,
    fuelUntil: def.fuelMs !== undefined ? now + def.fuelMs : undefined,
    contents: def.storageWeight !== undefined ? {} : undefined,
    stock: def.produces ? 0 : undefined,
  });
  game.world.structures.set(structure.id, structure);
  game.invalidateStructureCache();
  game.recordCivEvent({ kind: 'built', playerId: player.id, structureType, time: now });

  let message = `Built a ${def.name.toLowerCase()} at (${x}, ${y}).`;
  if (def.broadcastsKnowledge) {
    const added = [...player.knownTech].filter(
      (t): t is TechId => isTechId(t) && !game.world.civ.publicKnowledge.has(t),
    );
    for (const t of added) game.world.civ.publicKnowledge.add(t);
    if (added.length > 0) {
      game.recordCivEvent({ kind: 'broadcast', playerId: player.id, structureType, time: now });
      message += ` Everyone in town can now learn: ${added.map(techName).join(', ')}.`;
    }
  }
  return ok(message);
}

// ---------------------------------------------------------------------------
// Fire & storage
// ---------------------------------------------------------------------------

function structureInReach(game: Game, player: Player, structureId: string) {
  const id = tryParse('structures', structureId);
  const structure = id && game.world.structures.get(id);
  if (!structure) return fail(`There's no structure "${structureId}".`);
  if (!inReach(player, structure, structureReach(structure))) {
    return fail(`You need to be next to the ${STRUCTURES[structure.type].name.toLowerCase()} at (${structure.x}, ${structure.y}) first.`);
  }
  return structure;
}

export function tendFire(game: Game, now: number, player: Player, args: { structureId: string }): ActionResult {
  const structure = structureInReach(game, player, args.structureId);
  if (!(structure instanceof Structure)) return structure;
  if (structure.type !== 'campfire') return fail(`Only campfires take fuel.`);
  if ((player.inventory.wood ?? 0) < 1) return fail(`You need wood to feed the fire.`);
  const burningUntil = Math.max(now, structure.fuelUntil ?? now);
  if (burningUntil - now >= MAX_FIRE_FUEL_MS) return fail(`The fire is already well stocked.`);
  removeItems(player.inventory, { wood: 1 });
  structure.fuelUntil = Math.min(now + MAX_FIRE_FUEL_MS, burningUntil + FIRE_FUEL_PER_WOOD_MS);
  return ok(`The fire will burn for about ${Math.round((structure.fuelUntil - now) / 60_000)} more minutes.`);
}

export function transferItems(
  game: Game,
  now: number,
  player: Player,
  args: { structureId: string; direction: 'deposit' | 'withdraw'; itemId: string; quantity: number },
): ActionResult {
  const structure = structureInReach(game, player, args.structureId);
  if (!(structure instanceof Structure)) return structure;
  const capacity = STRUCTURES[structure.type].storageWeight;
  if (capacity === undefined || !structure.contents) {
    return fail(`A ${STRUCTURES[structure.type].name.toLowerCase()} doesn't store things.`);
  }
  if (!isItemId(args.itemId)) return fail(`"${args.itemId}" isn't a known item.`);
  const quantity = Math.floor(args.quantity);
  if (quantity < 1) return fail(`Quantity must be at least 1.`);
  const item = args.itemId;
  const counts = { [item]: quantity };
  if (args.direction === 'deposit' && STRUCTURES[structure.type].foodOnly && !ITEMS[item].food) {
    return fail(`The ${STRUCTURES[structure.type].name.toLowerCase()} is only for food.`);
  }
  if (args.direction === 'deposit') {
    if ((player.inventory[item] ?? 0) < quantity) return fail(`You don't have ${describeItems(counts)}.`);
    const stored = Object.entries(structure.contents).reduce(
      (w, [i, q]) => w + (isItemId(i) ? ITEMS[i].weight * q : 0),
      0,
    );
    if (stored + ITEMS[item].weight * quantity > capacity) {
      return fail(`The ${STRUCTURES[structure.type].name.toLowerCase()} is too full.`);
    }
    removeItems(player.inventory, counts);
    addItems(structure.contents, counts);
    return ok(`Stored ${describeItems(counts)}.`);
  }
  if ((structure.contents[item] ?? 0) < quantity) {
    return fail(`The ${STRUCTURES[structure.type].name.toLowerCase()} doesn't hold ${describeItems(counts)}.`);
  }
  const fit = inventoryFitProblem(game.world, player, counts);
  if (fit) return fail(fit);
  removeItems(structure.contents, counts);
  addItems(player.inventory, counts);
  return ok(`Took ${describeItems(counts)}.`);
}

/** Sets items down for good, to free carry weight. */
export function dropItems(
  game: Game,
  now: number,
  player: Player,
  args: { itemId: string; quantity: number },
): ActionResult {
  if (!isItemId(args.itemId)) return fail(`"${args.itemId}" isn't a known item.`);
  const quantity = Math.floor(args.quantity);
  if (quantity < 1) return fail(`Quantity must be at least 1.`);
  const have = player.inventory[args.itemId] ?? 0;
  if (have < 1) return fail(`You aren't carrying any ${ITEMS[args.itemId].name.toLowerCase()}.`);
  const counts = { [args.itemId]: Math.min(quantity, have) };
  removeItems(player.inventory, counts);
  return ok(`Set down ${describeItems(counts)} to lighten your load.`);
}

// ---------------------------------------------------------------------------
// Eating
// ---------------------------------------------------------------------------

export function consumeItem(
  game: Game,
  now: number,
  player: Player,
  args: { itemId: string; quantity?: number },
): ActionResult {
  if (!isItemId(args.itemId)) return fail(`"${args.itemId}" isn't a known item.`);
  const food = ITEMS[args.itemId].food;
  if (!food) return fail(`${ITEMS[args.itemId].name} isn't edible.`);
  const quantity = Math.max(1, Math.min(5, Math.floor(args.quantity ?? 1)));
  if ((player.inventory[args.itemId] ?? 0) < quantity) {
    return fail(`You don't have ${describeItems({ [args.itemId]: quantity })}.`);
  }
  removeItems(player.inventory, { [args.itemId]: quantity });
  player.energy = Math.min(MAX_ENERGY, player.energy + food.energy * quantity);
  player.hunger = Math.max(0, player.hunger - food.hunger * quantity);
  if (food.wellFedMs) {
    player.wellFedUntil = Math.max(player.wellFedUntil ?? 0, now) + food.wellFedMs * quantity;
  }
  return ok(
    `Ate ${describeItems({ [args.itemId]: quantity })}: energy ${round1(player.energy)}, hunger ${round1(player.hunger)}${
      food.wellFedMs ? ', and your mind feels sharp' : ''
    }.`,
  );
}

// ---------------------------------------------------------------------------
// Research, collaboration, teaching
// ---------------------------------------------------------------------------

/** Why `player` can't work on `techId` right now, or null. */
function researchProblem(game: Game, now: number, player: Player, techId: string): string | null {
  if (!isTechId(techId)) {
    if (isItemId(techId) || isRecipeId(techId)) {
      return `"${techId}" is a thing you make or gather, not an idea to research. Pick an idea id from the research list.`;
    }
    return `"${techId}" isn't an idea anyone has a name for. Pick from the techs you could research.`;
  }
  if (knows(game.world, player, techId)) return `Already understood: ${techName(techId)}.`;
  const missing = missingPrerequisites(techId, knownTechs(game.world, player));
  if (missing.length > 0) {
    return `${techName(techId)} builds on ideas not yet understood: ${missing.map(techName).join(', ')}.`;
  }
  if (player.lastResearchAt !== undefined && now < player.lastResearchAt + RESEARCH_COOLDOWN_MS) {
    return `Still mulling over the last idea; wait ${Math.ceil((player.lastResearchAt + RESEARCH_COOLDOWN_MS - now) / 1000)}s.`;
  }
  if (player.energy < RESEARCH_ENERGY_COST) {
    return `Too exhausted to think clearly; eat first.`;
  }
  return null;
}

/**
 * Adds research points and, if the theory is complete and the prototype materials are
 * carried, makes the breakthrough. Returns a message describing what happened.
 */
function applyResearchPoints(game: Game, now: number, player: Player, techId: TechId, points: number): string {
  const tech = TECHS[techId];
  const before = player.researchProgress[techId] ?? 0;
  const progress = Math.min(tech.requiredCognitiveProgress, before + points);
  player.researchProgress[techId] = Math.round(progress * 100) / 100;
  if (progress < tech.requiredCognitiveProgress) {
    return `${techName(techId)}: ${Math.round(progress)}/${tech.requiredCognitiveProgress} understood.`;
  }
  const missing = missingItems(player.inventory, tech.requiredResources);
  if (missing.length > 0) {
    return `${techName(techId)}: the theory is complete; to prove it, build a prototype with ${describeItems(missing)} more.`;
  }
  removeItems(player.inventory, tech.requiredResources);
  return learnTech(game, now, player, techId, 'invented');
}

/** Gives `player` a tech, recording a town-wide breakthrough / era change if it's new. */
export function learnTech(
  game: Game,
  now: number,
  player: Player,
  techId: TechId,
  how: 'invented' | 'taught' | 'debug',
  teacher?: Player,
): string {
  player.knownTech.add(techId);
  delete player.researchProgress[techId];
  const civ = game.world.civ;
  if (civ.discovered.has(techId)) {
    return how === 'taught'
      ? `Learned ${techName(techId)}.`
      : `Independently worked out ${techName(techId)}.`;
  }
  const eraBefore = civ.era;
  civ.discovered.set(techId, { by: teacher?.id ?? player.id, at: now });
  // `teach` records its own event and debug unlocks stay quiet; only inventions are
  // breakthroughs.
  if (how === 'invented') {
    game.recordCivEvent({ kind: 'breakthrough', playerId: player.id, techId, time: now });
  }
  const eraAfter = civ.era;
  if (eraAfter !== eraBefore) {
    game.recordCivEvent({ kind: 'era', playerId: player.id, era: eraAfter, techId, time: now });
    return `BREAKTHROUGH: ${techName(techId)}! The town enters a new era: ${ERAS[eraAfter].name}.`;
  }
  return `BREAKTHROUGH: ${techName(techId)}!`;
}

export function research(game: Game, now: number, player: Player, args: { techId: string }): ActionResult {
  const problem = researchProblem(game, now, player, args.techId);
  if (problem) return fail(problem);
  const techId = args.techId as TechId;
  player.lastResearchAt = now;
  player.energy -= RESEARCH_ENERGY_COST;
  const points = RESEARCH_POINTS_PER_ACTION * researchMultiplier(game, player, now);
  return ok(applyResearchPoints(game, now, player, techId, points));
}

function sharedConversation(game: Game, a: Player, b: Player) {
  const conversation = inConversation(game, a);
  if (!conversation || conversation.participants.get(b.id)?.status.kind !== 'participating') {
    return undefined;
  }
  return conversation;
}

function findPartner(game: Game, player: Player, partnerId: string) {
  const id = tryParse('players', partnerId);
  const partner = id && game.world.players.get(id);
  if (!partner) return fail(`There's nobody called "${partnerId}" here.`);
  if (partner.id === player.id) return fail(`You can't do that with yourself.`);
  if (!sharedConversation(game, player, partner)) {
    return fail(`You can only do that with someone you're currently talking to.`);
  }
  return partner;
}

export function collaborate(
  game: Game,
  now: number,
  player: Player,
  args: { partnerId: string; techId: string },
): ActionResult {
  const partner = findPartner(game, player, args.partnerId);
  if ('ok' in partner) return partner;
  if (isTechId(args.techId)) {
    if (knows(game.world, partner, args.techId) && !knows(game.world, player, args.techId)) {
      return fail(`Your partner already understands ${techName(args.techId)}; ask them to teach it to you instead.`);
    }
    if (knows(game.world, player, args.techId) && !knows(game.world, partner, args.techId)) {
      return fail(`You already understand ${techName(args.techId)}; teach it to your partner instead.`);
    }
  }
  const own = researchProblem(game, now, player, args.techId);
  if (own) return fail(own);
  const theirs = researchProblem(game, now, partner, args.techId);
  if (theirs) return fail(`Your partner can't work on it: ${theirs}`);

  const techId = args.techId as TechId;
  const messages = [];
  for (const p of [player, partner]) {
    p.lastResearchAt = now;
    p.energy -= RESEARCH_ENERGY_COST;
    const points = RESEARCH_POINTS_PER_ACTION * COLLABORATION_MULTIPLIER * researchMultiplier(game, p, now);
    messages.push(applyResearchPoints(game, now, p, techId, points));
  }
  game.logOutcome(partner.id, { kind: 'success', action: 'collaborate', text: `Worked on it together: ${messages[1]}` });
  return ok(`Worked on it together. You: ${messages[0]} Partner: ${messages[1]}`);
}

export function teach(
  game: Game,
  now: number,
  teacher: Player,
  args: { learnerId: string; techId: string },
): ActionResult {
  const learner = findPartner(game, teacher, args.learnerId);
  if ('ok' in learner) return learner;
  return giveLesson(game, now, teacher, learner, args.techId);
}

/**
 * One lesson from `teacher` to `learner` (who must be together; `teach` checks they're
 * talking, fast-forward that they're standing side by side).
 */
export function giveLesson(
  game: Game,
  now: number,
  teacher: Player,
  learner: Player,
  techIdArg: string,
): ActionResult {
  if (!isTechId(techIdArg)) return fail(`"${techIdArg}" isn't a known idea.`);
  const techId = techIdArg;
  if (!knows(game.world, teacher, techId)) return fail(`You can't teach ${techName(techId)}; you don't understand it yourself.`);
  if (knows(game.world, learner, techId)) return fail(`Your partner already understands ${techName(techId)}.`);
  const missing = missingPrerequisites(techId, knownTechs(game.world, learner));
  if (missing.length > 0) {
    return fail(`Your partner needs to understand ${missing.map(techName).join(', ')} before ${techName(techId)} will make sense.`);
  }
  if (teacher.lastResearchAt !== undefined && now < teacher.lastResearchAt + RESEARCH_COOLDOWN_MS) {
    return fail(`Give the last lesson a moment to sink in; wait a few seconds.`);
  }
  teacher.lastResearchAt = now;
  teacher.energy = Math.max(0, teacher.energy - TEACH_ENERGY_COST);
  const tech = TECHS[techId];
  const points =
    TEACH_POINTS_PER_SESSION *
    techMultiplier(knownTechs(game.world, teacher), 'teachSpeed') *
    (lifeStage(game, teacher, now) === 'elder' ? ELDER_TEACH_MULTIPLIER : 1) *
    energyFactor(learner);
  const progress = Math.min(tech.requiredCognitiveProgress, (learner.researchProgress[techId] ?? 0) + points);
  if (progress >= tech.requiredCognitiveProgress) {
    // Taught knowledge needs no prototype: the teacher already proved it works.
    const message = learnTech(game, now, learner, techId, 'taught', teacher);
    game.recordCivEvent({ kind: 'taught', playerId: learner.id, otherPlayerId: teacher.id, techId, time: now });
    game.logOutcome(learner.id, { kind: 'success', action: 'learn', text: message });
    return ok(`Your partner now understands ${techName(techId)}.`);
  }
  learner.researchProgress[techId] = Math.round(progress * 100) / 100;
  const text = `${techName(techId)}: ${Math.round(progress)}/${tech.requiredCognitiveProgress} understood after a lesson.`;
  game.logOutcome(learner.id, { kind: 'success', action: 'learn', text });
  return ok(`Taught part of ${techName(techId)}; ${text}`);
}

// ---------------------------------------------------------------------------
// Interactive objects: sleeping mats, drying racks, message stones
// ---------------------------------------------------------------------------

/** How long a rest on a sleeping mat takes. */
export const REST_MS = 20_000;
/** How long carving a message takes. */
export const MARK_MS = 6_000;
export const MAX_MARK_CHARS = 80;

/** A short description of an object's current state, as someone looking at it would see. */
export function objectState(game: Game, now: number, s: Structure): string {
  const def = STRUCTURES[s.type];
  if (s.type === 'campfire') {
    return (s.fuelUntil ?? 0) > now ? 'burning' : 'burnt out';
  }
  if (def.restEnergy) {
    const occupant = matOccupant(game, s.id);
    return occupant ? `occupied by ${game.playerDescriptions.get(occupant.id)?.name ?? 'someone'}` : 'free';
  }
  if (def.holdsMarks) {
    const n = s.markCount ?? 0;
    return n === 0 ? 'blank' : `${n} mark${n === 1 ? '' : 's'} carved`;
  }
  if (def.produces) return `${Math.floor(s.stock ?? 0)} ${ITEMS[def.produces.item].name.toLowerCase()} ready`;
  if (def.storageWeight !== undefined) {
    const held = Object.entries(s.contents ?? {}).filter(([, q]) => q > 0);
    return held.length === 0
      ? 'empty'
      : `holds ${held.map(([i, q]) => `${q} ${isItemId(i) ? ITEMS[i].name.toLowerCase() : i}`).join(', ')}`;
  }
  if (def.market) return `${s.offers?.length ?? 0} goods for sale`;
  return 'standing';
}

/** Who is resting on a sleeping mat right now, if anyone. */
export function matOccupant(game: Game, structureId: string): Player | undefined {
  for (const p of game.world.players.values()) {
    if (p.task?.kind === 'rest' && p.task.structureId === structureId) return p;
  }
  return undefined;
}

export function startRest(game: Game, now: number, player: Player, args: { structureId: string }): ActionResult {
  if (inConversation(game, player)) return fail(`You're in a conversation; finish it before resting.`);
  const id = tryParse('structures', args.structureId);
  const mat = id && game.world.structures.get(id);
  if (!mat || !STRUCTURES[mat.type].restEnergy) {
    return fail(`There's no sleeping mat at "${args.structureId}". Build one, or pick one from the nearby list.`);
  }
  const occupant = matOccupant(game, mat.id);
  if (occupant && occupant.id !== player.id) {
    const name = game.playerDescriptions.get(occupant.id)?.name ?? 'Someone';
    return fail(`${name} is already resting on that mat.`);
  }
  if (player.energy >= 95) return fail(`You're not tired.`);
  const walk = walkWithinReach(game, now, player, mat, structureReach(mat), true);
  if (typeof walk !== 'string') return walk;
  if (player.task) cancelTask(game, player, `Stopped ${player.task.kind} to rest instead.`);
  player.task = { kind: 'rest', structureId: mat.id, started: now, until: walk === 'here' ? now + REST_MS : 0 };
  return ok(walk === 'here' ? `Lying down to rest.` : `Walking to the sleeping mat to rest.`);
}

export function completeRest(game: Game, player: Player, structureId: string): ActionResult {
  const id = tryParse('structures', structureId);
  const mat = id && game.world.structures.get(id);
  const energy = (mat && STRUCTURES[mat.type].restEnergy) || 0;
  player.energy = Math.min(MAX_ENERGY, player.energy + energy);
  return ok(`Rested on the sleeping mat and woke refreshed: energy ${round1(player.energy)}.`);
}

/** Keeps a message short, single-line and printable. */
export function cleanMark(text: string) {
  return text
    .replace(/[\u0000-\u001f\u007f]/g, ' ')
    .replace(/\[\[[^\]]*\]\]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, MAX_MARK_CHARS);
}

export function startMark(
  game: Game,
  now: number,
  player: Player,
  args: { structureId: string; text: string },
): ActionResult {
  if (inConversation(game, player)) return fail(`You're in a conversation; finish it before carving.`);
  if (!knows(game.world, player, 'symbolic_marking')) {
    return fail(`You can't carve messages yet; that takes Symbolic Marking.`);
  }
  const id = tryParse('structures', args.structureId);
  const stone = id && game.world.structures.get(id);
  if (!stone || !STRUCTURES[stone.type].holdsMarks) {
    return fail(`There's no message stone at "${args.structureId}".`);
  }
  const text = cleanMark(args.text ?? '');
  if (text.length < 3) return fail(`Say what to carve: a few words for whoever passes by.`);
  const walk = walkWithinReach(game, now, player, stone, structureReach(stone), false);
  if (typeof walk !== 'string') return walk;
  if (player.task) cancelTask(game, player, `Stopped ${player.task.kind} to carve instead.`);
  player.task = { kind: 'mark', structureId: stone.id, text, started: now, until: walk === 'here' ? now + MARK_MS : 0 };
  return ok(walk === 'here' ? `Carving "${text}".` : `Walking to the message stone to carve.`);
}

export function completeMark(game: Game, now: number, player: Player, structureId: string, text: string): ActionResult {
  const id = tryParse('structures', structureId);
  const stone = id && game.world.structures.get(id);
  if (!stone) return fail(`The message stone is gone.`);
  stone.markCount = (stone.markCount ?? 0) + 1;
  stone.lastMarkAt = now;
  game.recordMark({ structureId: stone.id, playerId: player.id, text, time: now });
  return ok(`Carved on the message stone: "${text}".`);
}

/** The nearest drying rack (or other food-only store) holding food, within `range`. */
export function nearestFoodStore(game: Game, player: Player, range: number): Structure | undefined {
  let best: Structure | undefined;
  let bestDistance = Infinity;
  for (const s of game.world.structures.values()) {
    if (!STRUCTURES[s.type].foodOnly || !s.contents) continue;
    if (!Object.entries(s.contents).some(([i, q]) => q > 0 && isItemId(i) && ITEMS[i].food)) continue;
    const d = distance(player.position, s);
    if (d <= range && d < bestDistance) {
      best = s;
      bestDistance = d;
    }
  }
  return best;
}

/** Eats straight from a food store in reach: the most nourishing food it holds. */
export function eatFromStore(game: Game, now: number, player: Player, store: Structure): ActionResult {
  if (!inReach(player, store, structureReach(store))) return fail(`The food store is out of reach.`);
  const food = Object.keys(store.contents ?? {})
    .filter((i): i is ItemId => isItemId(i) && !!ITEMS[i].food && (store.contents![i] ?? 0) > 0)
    .sort((a, b) => ITEMS[b].food!.energy - ITEMS[a].food!.energy)[0];
  if (!food) return fail(`The food store is empty.`);
  const wanted = Math.ceil(Math.max(0, player.hunger - SATED_HUNGER) / ITEMS[food].food!.hunger);
  const quantity = Math.max(1, Math.min(3, wanted, store.contents![food] ?? 0));
  removeItems(store.contents!, { [food]: quantity });
  addItems(player.inventory, { [food]: quantity });
  return consumeItem(game, now, player, { itemId: food, quantity });
}

// ---------------------------------------------------------------------------
// Reflexes
// ---------------------------------------------------------------------------

// Eat carried food on instinct from here.
const REFLEX_HUNGER = 55;
const REFLEX_ENERGY = 30;
// With nothing to eat, drop everything and go find food from here.
export const FORAGE_HUNGER = 70;
export const FORAGE_ENERGY = 25;
// Hungry or tired enough to walk out of a conversation to deal with it.
export const STARVING_HUNGER = 80;
export const STARVING_ENERGY = 15;
// Eat until hunger is about this low.
const SATED_HUNGER = 25;
// How far a hungry person will walk to the band's food store before foraging instead.
const FOOD_STORE_RANGE = 25;
const FORAGE_BATCH = 5;

export function bestCarriedFood(player: Player): ItemId | undefined {
  let best: ItemId | undefined;
  for (const [item, qty] of Object.entries(player.inventory)) {
    if (qty < 1 || !isItemId(item)) continue;
    const food = ITEMS[item].food;
    if (food && (!best || food.energy > ITEMS[best].food!.energy)) best = item;
  }
  return best;
}

export function isStarving(player: Player) {
  return player.hunger >= STARVING_HUNGER || player.energy <= STARVING_ENERGY;
}

/** The nearest wild food this player can gather right now, if any. */
export function nearestFoodSource(game: Game, player: Player): ResourceNode | undefined {
  const known = knownTechs(game.world, player);
  let best: ResourceNode | undefined;
  let bestDistance = Infinity;
  for (const node of game.world.resourceNodes.values()) {
    const def = RESOURCE_TYPES[node.type];
    if (!ITEMS[def.yields].food || node.available < 1) continue;
    if (!canGatherResource(node.type, known)) continue;
    if (def.requiresTool && bestToolMultiplier(player.inventory, node.type) === 0) continue;
    const d = distance(player.position, node);
    if (d < bestDistance) {
      best = node;
      bestDistance = d;
    }
  }
  return best;
}

/**
 * Keeps people alive without an LLM call: eats carried food once getting hungry, and when
 * there's nothing to eat and hunger or exhaustion gets serious, sets down whatever is too
 * heavy and walks to the nearest wild food to gather some. Returns true if it acted.
 */
/**
 * The moment of proof needs no deliberation: when someone has fully worked out an idea and
 * carries everything its prototype takes, they build it now, without an LLM call. (Small
 * models otherwise get distracted and sit on a finished discovery for days.)
 */
export function proveReflex(game: Game, now: number, player: Player): boolean {
  if (inConversation(game, player)) return false;
  for (const [techId, progress] of Object.entries(player.researchProgress)) {
    if (!isTechId(techId) || progress < TECHS[techId].requiredCognitiveProgress) continue;
    if (missingItems(player.inventory, TECHS[techId].requiredResources).length > 0) continue;
    if (researchProblem(game, now, player, techId)) continue;
    const result = research(game, now, player, { techId });
    if (!result.ok) continue;
    game.logOutcome(player.id, { kind: 'success', action: 'research', text: `Proved it on the spot. ${result.message}` });
    return true;
  }
  return false;
}

export function survivalReflex(game: Game, now: number, player: Player): boolean {
  if (player.hunger < REFLEX_HUNGER && player.energy > REFLEX_ENERGY) return false;
  const best = bestCarriedFood(player);
  if (best) {
    const food = ITEMS[best].food!;
    const wanted = Math.ceil(Math.max(0, player.hunger - SATED_HUNGER) / food.hunger);
    const quantity = Math.max(1, Math.min(5, wanted, player.inventory[best] ?? 0));
    const result = consumeItem(game, now, player, { itemId: best, quantity });
    if (result.ok) {
      game.logOutcome(player.id, { kind: 'observation', action: 'eat', text: `Ate on instinct. ${result.message}` });
    }
    return result.ok;
  }
  if (player.hunger < FORAGE_HUNGER && player.energy > FORAGE_ENERGY) return false;
  if (inConversation(game, player)) return false;
  // The band's shared food store comes first, if there's one nearby with food in it.
  const store = nearestFoodStore(game, player, FOOD_STORE_RANGE);
  if (store) {
    if (inReach(player, store, structureReach(store))) {
      const result = eatFromStore(game, now, player, store);
      if (result.ok) {
        game.logOutcome(player.id, { kind: 'observation', action: 'eat', text: `Ate from the drying rack. ${result.message}` });
      }
      return result.ok;
    }
    const walk = walkWithinReach(game, now, player, store, structureReach(store), false);
    if (walk === 'walking') return true;
  }
  const node = nearestFoodSource(game, player);
  if (!node) return false;
  const yields = RESOURCE_TYPES[node.type].yields;
  const dropped = shedLoad(game.world, player, ITEMS[yields].weight * FORAGE_BATCH);
  if (Object.keys(dropped).length > 0) {
    game.logOutcome(player.id, {
      kind: 'observation',
      action: 'forage',
      text: `Too weighed down to forage, so you set down ${describeItems(dropped)}.`,
    });
  }
  const result = startGather(game, now, player, { targetId: node.id, quantity: FORAGE_BATCH });
  // Failures aren't logged: this runs every tick, and the agent's own thinking takes over.
  if (result.ok) {
    game.logOutcome(player.id, {
      kind: 'observation',
      action: 'forage',
      text: `Starving with nothing to eat, you went foraging. ${result.message}`,
    });
  }
  return result.ok;
}

// ---------------------------------------------------------------------------
// Giving and paying
// ---------------------------------------------------------------------------

/**
 * Hands items (including shells, the band's money) to the person you're talking to. Trade
 * emerges from two gifts: one pays shells, the other hands over the goods.
 */
export function giveItems(
  game: Game,
  now: number,
  giver: Player,
  args: { recipientId: string; itemId: string; quantity: number },
): ActionResult {
  const recipient = findPartner(game, giver, args.recipientId);
  if ('ok' in recipient) return recipient;
  if (!isItemId(args.itemId)) return fail(`"${args.itemId}" isn't a known item.`);
  const quantity = Math.floor(args.quantity);
  if (quantity < 1 || quantity > 100) return fail(`You can give between 1 and 100 at a time.`);
  const counts = { [args.itemId]: quantity };
  if ((giver.inventory[args.itemId] ?? 0) < quantity) {
    return fail(`You don't have ${describeItems(counts)} to give.`);
  }
  const fit = inventoryFitProblem(game.world, recipient, counts);
  if (fit) return fail(`They can't take it: ${fit}`);
  removeItems(giver.inventory, counts);
  addItems(recipient.inventory, counts);
  const giverName = game.playerDescriptions.get(giver.id)?.name ?? 'Someone';
  game.logOutcome(recipient.id, {
    kind: 'success',
    action: 'receive',
    text: `${giverName} gave you ${describeItems(counts)}.`,
  });
  return ok(`Gave ${describeItems(counts)}.`);
}

// ---------------------------------------------------------------------------
// Passive learning
// ---------------------------------------------------------------------------

/** The easiest idea `teacher` understands that `learner` doesn't yet but is ready for. */
export function easiestToTeach(game: Game, teacher: Player, learner: Player): TechId | undefined {
  const learnerKnows = knownTechs(game.world, learner);
  return [...knownTechs(game.world, teacher)]
    .filter((t) => !learnerKnows.has(t) && missingPrerequisites(t, learnerKnows).length === 0)
    .sort((x, y) => TECHS[x].requiredCognitiveProgress - TECHS[y].requiredCognitiveProgress)[0];
}

/**
 * A long conversation passes some understanding of one idea each way, even if nobody
 * tagged a lesson: each person picks up the easiest idea the other knows that they're
 * ready for. Elders pass on more.
 */
export function passiveLearning(game: Game, now: number, conversation: Conversation) {
  if (conversation.numMessages < PASSIVE_LEARNING_MIN_MESSAGES) return;
  const members = [...conversation.participants.values()];
  if (members.length !== 2 || !members.every((m) => m.status.kind === 'participating')) return;
  const [a, b] = members.map((m) => game.world.players.get(m.playerId));
  if (!a || !b) return;
  for (const [teacher, learner] of [
    [a, b],
    [b, a],
  ] as const) {
    const candidate = easiestToTeach(game, teacher, learner);
    if (!candidate) continue;
    const tech = TECHS[candidate];
    const points =
      PASSIVE_LEARNING_POINTS * (lifeStage(game, teacher, now) === 'elder' ? ELDER_TEACH_MULTIPLIER : 1);
    const progress = Math.min(tech.requiredCognitiveProgress, (learner.researchProgress[candidate] ?? 0) + points);
    const teacherName = game.playerDescriptions.get(teacher.id)?.name ?? 'Someone';
    if (progress >= tech.requiredCognitiveProgress) {
      learnTech(game, now, learner, candidate, 'taught', teacher);
      game.recordCivEvent({ kind: 'taught', playerId: learner.id, otherPlayerId: teacher.id, techId: candidate, time: now });
      game.logOutcome(learner.id, {
        kind: 'success',
        action: 'learn',
        text: `Talking with ${teacherName}, you came to understand ${techName(candidate)}.`,
      });
    } else {
      learner.researchProgress[candidate] = Math.round(progress * 100) / 100;
      game.logOutcome(learner.id, {
        kind: 'success',
        action: 'learn',
        text: `Talking with ${teacherName} taught you some ${techName(candidate)} (${Math.round(progress)}/${tech.requiredCognitiveProgress}).`,
      });
    }
  }
}

// ---------------------------------------------------------------------------
// Markets
// ---------------------------------------------------------------------------

function marketInReach(game: Game, player: Player, structureId: string) {
  const structure = structureInReach(game, player, structureId);
  if (!(structure instanceof Structure)) return structure;
  if (!STRUCTURES[structure.type].market) return fail(`A ${STRUCTURES[structure.type].name.toLowerCase()} isn't a market.`);
  structure.offers ??= [];
  return structure;
}

/** Leaves goods at a market for sale at a total price in shells. */
export function sellItems(
  game: Game,
  now: number,
  seller: Player,
  args: { structureId: string; itemId: string; quantity: number; price: number },
): ActionResult {
  const market = marketInReach(game, seller, args.structureId);
  if (!(market instanceof Structure)) return market;
  if (!isItemId(args.itemId) || args.itemId === 'shells') return fail(`You can't sell "${args.itemId}" here.`);
  const quantity = Math.floor(args.quantity);
  const price = Math.floor(args.price);
  if (quantity < 1) return fail('Sell at least one.');
  if (price < 1 || price > MAX_OFFER_PRICE) return fail(`Prices run from 1 to ${MAX_OFFER_PRICE} shells.`);
  const counts = { [args.itemId]: quantity };
  if ((seller.inventory[args.itemId] ?? 0) < quantity) return fail(`You don't have ${describeItems(counts)}.`);
  const offers = market.offers!;
  if (offers.length >= MAX_MARKET_OFFERS) return fail('The market is full; wait for something to sell.');
  if (offers.filter((o) => o.sellerId === seller.id).length >= MAX_OFFERS_PER_SELLER) {
    return fail(`You already have ${MAX_OFFERS_PER_SELLER} things for sale here.`);
  }
  removeItems(seller.inventory, counts);
  const id = market.nextOfferId ?? 1;
  market.nextOfferId = id + 1;
  offers.push({ id, sellerId: seller.id, itemId: args.itemId, quantity, price });
  return ok(`Put ${describeItems(counts)} up for sale for ${price} shells (offer ${id}).`);
}

/** Buys an offer at a market; buying your own offer takes it back. */
export function buyOffer(
  game: Game,
  now: number,
  buyer: Player,
  args: { structureId: string; offerId: number },
): ActionResult {
  const market = marketInReach(game, buyer, args.structureId);
  if (!(market instanceof Structure)) return market;
  const offer = market.offers!.find((o) => o.id === args.offerId);
  if (!offer) return fail(`There's no offer ${args.offerId} at this market.`);
  if (!isItemId(offer.itemId)) return fail('That offer is spoiled.');
  const counts = { [offer.itemId]: offer.quantity };
  const own = offer.sellerId === buyer.id;
  if (!own && (buyer.inventory.shells ?? 0) < offer.price) {
    return fail(`That costs ${offer.price} shells and you have ${buyer.inventory.shells ?? 0}.`);
  }
  const fit = inventoryFitProblem(game.world, buyer, counts, own ? {} : { shells: offer.price });
  if (fit) return fail(fit);
  market.offers = market.offers!.filter((o) => o !== offer);
  addItems(buyer.inventory, counts);
  if (own) return ok(`Took back ${describeItems(counts)}.`);
  removeItems(buyer.inventory, { shells: offer.price });
  const seller = game.world.players.get(offer.sellerId as GameId<'players'>);
  if (seller) {
    addItems(seller.inventory, { shells: offer.price });
    const buyerName = game.playerDescriptions.get(buyer.id)?.name ?? 'Someone';
    game.logOutcome(seller.id, {
      kind: 'success',
      action: 'sell',
      text: `${buyerName} bought your ${describeItems(counts)} for ${offer.price} shells.`,
    });
  }
  return ok(`Bought ${describeItems(counts)} for ${offer.price} shells.`);
}
