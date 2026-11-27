import {
  ITEMS,
  ItemCounts,
  ItemId,
  TechId,
  TECHS,
  equipmentMultiplier,
  inventoryWeight,
  isTechId,
  techMultiplier,
} from '../../data/techTree';
import {
  EXHAUSTED_ENERGY,
  MAX_CARRY_WEIGHT,
  MAX_INVENTORY_STACKS,
  REACH_DISTANCE,
} from '../constants';
import { distance } from '../util/geometry';
import type { Point } from '../util/types';
import type { Player } from './player';
import type { World } from './world';

// Pure rules shared by the action handlers, the tick, pathfinding and the UI. This file
// must not import movement or game code so that `movement.ts` can use it without cycles.

export type ActionResult = { ok: true; message: string } | { ok: false; reason: string };

export const ok = (message: string): ActionResult => ({ ok: true, message });
export const fail = (reason: string): ActionResult => ({ ok: false, reason });

/** Techs a player can use: personal knowledge plus anything broadcast publicly. */
export function knownTechs(world: World, player: Player): Set<TechId> {
  const known = new Set<TechId>();
  for (const t of player.knownTech) if (isTechId(t)) known.add(t);
  for (const t of world.civ.publicKnowledge) known.add(t);
  return known;
}

export function knows(world: World, player: Player, techId: TechId): boolean {
  return player.knownTech.has(techId) || world.civ.publicKnowledge.has(techId);
}

export function techName(id: TechId) {
  return TECHS[id].name;
}

/** 1 normally; 0.5 when exhausted. Slows work, research and walking. */
export function energyFactor(player: Player) {
  return player.energy < EXHAUSTED_ENERGY ? 0.5 : 1;
}

export function carryCapacity(world: World, player: Player) {
  return (
    MAX_CARRY_WEIGHT *
    techMultiplier(knownTechs(world, player), 'carryCapacity') *
    equipmentMultiplier(player.inventory, 'carryMultiplier')
  );
}

/** Multiplier on base walking speed (carts, roads, exhaustion). */
export function speedMultiplier(world: World, player: Player) {
  const tired = player.energy < EXHAUSTED_ENERGY ? 0.6 : 1;
  return (
    techMultiplier(knownTechs(world, player), 'moveSpeed') *
    equipmentMultiplier(player.inventory, 'speedMultiplier') *
    tired
  );
}

export function inReach(player: Player, target: Point, reach = REACH_DISTANCE) {
  return distance(player.position, target) <= reach + 1e-6;
}

export function hasItems(inventory: Record<string, number>, items: ItemCounts) {
  return Object.entries(items).every(([item, qty]) => (inventory[item] ?? 0) >= qty!);
}

export function describeItems(items: ItemCounts | Array<{ item: ItemId; missing: number }>) {
  const entries = Array.isArray(items)
    ? items.map(({ item, missing }) => [item, missing] as const)
    : (Object.entries(items) as Array<[ItemId, number]>);
  return entries.map(([item, qty]) => `${qty} ${ITEMS[item].name.toLowerCase()}`).join(', ');
}

/**
 * Checks that adding `add` (after removing `remove`) keeps the inventory within its weight
 * and stack limits. Returns a reason string, or null if it fits.
 */
export function inventoryFitProblem(
  world: World,
  player: Player,
  add: ItemCounts,
  remove: ItemCounts = {},
): string | null {
  const next: Record<string, number> = { ...player.inventory };
  for (const [item, qty] of Object.entries(remove)) next[item] = (next[item] ?? 0) - qty!;
  for (const [item, qty] of Object.entries(add)) next[item] = (next[item] ?? 0) + qty!;
  const stacks = Object.values(next).filter((q) => q > 0).length;
  if (stacks > MAX_INVENTORY_STACKS) {
    return `Can't carry more than ${MAX_INVENTORY_STACKS} different kinds of item; drop or use something first.`;
  }
  const capacity = carryCapacity(world, player);
  const weight = inventoryWeight(next);
  if (weight > capacity + 1e-9) {
    return `Too heavy: that would be ${round1(weight)} of ${round1(capacity)} carry weight. Drop, store or eat something you don't need first (or build a cart).`;
  }
  return null;
}

export function addItems(inventory: Record<string, number>, items: ItemCounts) {
  for (const [item, qty] of Object.entries(items)) {
    inventory[item] = (inventory[item] ?? 0) + qty!;
  }
}

export function removeItems(inventory: Record<string, number>, items: ItemCounts) {
  for (const [item, qty] of Object.entries(items)) {
    const left = (inventory[item] ?? 0) - qty!;
    if (left < 0) throw new Error(`Inventory underflow for ${item}`);
    if (left === 0) delete inventory[item];
    else inventory[item] = left;
  }
}

export function round1(n: number) {
  return Math.round(n * 10) / 10;
}

/** Food first, then money, then the lightest things: the order a sensible person keeps. */
function keepOrder(item: string) {
  const def = ITEMS[item as ItemId];
  if (!def) return 3;
  if (def.food) return 0;
  if (item === 'shells') return 1;
  return 2;
}

/**
 * Moves as much of `items` into `player`'s inventory as their carry limits allow (food
 * first, then shells, then lighter goods). Returns whatever didn't fit.
 */
export function addWhatFits(world: World, player: Player, items: ItemCounts): ItemCounts {
  const leftover: Record<string, number> = {};
  const order = (Object.entries(items) as Array<[ItemId, number]>)
    .filter(([, q]) => q > 0)
    .sort(
      ([a], [b]) =>
        keepOrder(a) - keepOrder(b) || (ITEMS[a]?.weight ?? 1) - (ITEMS[b]?.weight ?? 1),
    );
  for (const [item, qty] of order) {
    let taken = 0;
    // Weight is linear, so find the most that fits with a quick search.
    let lo = 0;
    let hi = qty;
    while (lo < hi) {
      const mid = Math.ceil((lo + hi) / 2);
      if (inventoryFitProblem(world, player, { [item]: mid }) === null) lo = mid;
      else hi = mid - 1;
    }
    taken = lo;
    if (taken > 0) addItems(player.inventory, { [item]: taken });
    if (qty - taken > 0) leftover[item] = qty - taken;
  }
  return leftover as ItemCounts;
}

/**
 * Sets down the heaviest non-food goods until `player` has room for `room` more carry
 * weight. Returns what was put down (empty if nothing needed to go).
 */
export function shedLoad(world: World, player: Player, room: number): ItemCounts {
  const capacity = carryCapacity(world, player);
  const dropped: Record<string, number> = {};
  const candidates = (Object.keys(player.inventory) as ItemId[])
    .filter((i) => keepOrder(i) >= 2 && (player.inventory[i] ?? 0) > 0)
    .sort((a, b) => (ITEMS[b]?.weight ?? 1) - (ITEMS[a]?.weight ?? 1));
  for (const item of candidates) {
    while (inventoryWeight(player.inventory) + room > capacity + 1e-9 && (player.inventory[item] ?? 0) > 0) {
      removeItems(player.inventory, { [item]: 1 });
      dropped[item] = (dropped[item] ?? 0) + 1;
    }
  }
  return dropped as ItemCounts;
}
