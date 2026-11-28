import {
  ITEMS,
  RECIPES,
  STRUCTURES,
  SEASONAL_RESOURCES,
  isRecipeId,
  isStructureTypeId,
  techMultiplier,
} from '../../data/techTree';
import {
  ENERGY_DECAY_PER_MINUTE,
  HUNGER_PER_MINUTE,
  MAX_HUNGER,
  REACH_DISTANCE,
  STARVATION_ENERGY_PER_MINUTE,
  WORK_ENERGY_PER_MINUTE,
} from '../constants';
import {
  MARK_MS,
  REST_MS,
  completeBuild,
  completeCraft,
  completeMark,
  completeRest,
  findGatherSource,
  gatherDurationMs,
  gatherProblem,
  inConversation,
  structureReach,
} from './civActions';
import { ActionResult, energyFactor, inReach, knownTechs } from './civRules';
import { tickLife, tickNewcomers } from './civFamily';
import { SEASON_GROWTH, elapsedDays, gameDate } from '../../data/calendar';
import type { Game } from './game';
import { parseGameId } from './ids';
import type { Player } from './player';
import { tickFastForward } from './fastForward';

// Cap on simulated elapsed time per tick, so a long pause never applies a huge jump.
const MAX_TICK_DT = 5_000;

/** Advances all civilization systems by one engine tick. */
// A gap this long between ticks means the engine was stopped (servers off), not slow.
export const CLOCK_GAP_MS = 2 * 60_000;

/**
 * Time doesn't pass in the world while nobody is running it: after a gap, the calendar
 * carries on from where it stopped. (Otherwise a night with the servers off ages
 * everyone hundreds of days at once.)
 */
export function pauseClockOverGaps(game: Game, now: number) {
  const civ = game.world.civ;
  if (civ.lastTickAt !== undefined && now - civ.lastTickAt > CLOCK_GAP_MS) {
    const clock = civ.clock(now);
    civ.setClock({ ...clock, anchorTime: now, anchorDay: elapsedDays(clock, civ.lastTickAt) });
    console.log(`The engine was stopped for ${Math.round((now - civ.lastTickAt) / 60_000)} min; the calendar resumes where it paused.`);
  }
  civ.lastTickAt = now;
}

export function tickCivilization(game: Game, now: number) {
  const dt =
    game.lastCivTick === undefined ? 0 : Math.max(0, Math.min(MAX_TICK_DT, now - game.lastCivTick));
  game.lastCivTick = now;
  // Worlds created before the calendar existed start counting days now.
  game.world.civ.foundedAt ??= now;
  pauseClockOverGaps(game, now);

  if (dt > 0) {
    // Wild plants and farms follow the seasons; wood, stone and ore don't.
    const growth = SEASON_GROWTH[gameDate(game.world.civ.clock(now), now).season];
    for (const node of game.world.resourceNodes.values()) {
      node.regenerate(SEASONAL_RESOURCES.has(node.type) ? dt * growth : dt);
    }
    for (const structure of game.world.structures.values()) {
      const produces = STRUCTURES[structure.type].produces;
      if (produces && (structure.stock ?? 0) < produces.max) {
        structure.stock = Math.min(
          produces.max,
          (structure.stock ?? 0) + (produces.perMinute / 60_000) * dt * growth,
        );
      }
    }
  }
  for (const player of game.world.players.values()) {
    if (dt > 0) tickNeeds(game, player, dt);
    tickTask(game, now, player);
  }
  tickLife(game, now);
  tickNewcomers(game, now);
  recordDailySnapshot(game, now);
  tickFastForward(game, now);
}

/** Records population, ideas, money and buildings once per game day for the history chart. */
function recordDailySnapshot(game: Game, now: number) {
  const day = Math.floor(game.today(now)) + 1;
  const civ = game.world.civ;
  if (civ.lastSnapshotDay !== undefined && civ.lastSnapshotDay >= day) return;
  civ.lastSnapshotDay = day;
  let shells = 0;
  for (const p of game.world.players.values()) shells += p.inventory.shells ?? 0;
  for (const s of game.world.structures.values()) shells += s.contents?.shells ?? 0;
  game.recordCivHistory({
    day,
    population: game.world.players.size,
    techs: civ.discovered.size,
    shells,
    structures: game.world.structures.size,
    time: now,
  });
}

function isWorking(player: Player) {
  const task = player.task;
  if (!task) return false;
  return task.kind === 'gather' ? task.nextUnitAt > 0 : task.until > 0;
}

function tickNeeds(game: Game, player: Player, dt: number) {
  const minutes = dt / 60_000;
  player.hunger = Math.min(MAX_HUNGER, player.hunger + HUNGER_PER_MINUTE * minutes);
  let drain =
    ENERGY_DECAY_PER_MINUTE * techMultiplier(knownTechs(game.world, player), 'energyDecay');
  if (isWorking(player)) drain += WORK_ENERGY_PER_MINUTE;
  if (player.hunger >= MAX_HUNGER) drain += STARVATION_ENERGY_PER_MINUTE;
  player.energy = Math.max(0, player.energy - drain * minutes);
}

function finishTask(game: Game, player: Player, result: ActionResult) {
  const action = player.task?.kind ?? 'task';
  delete player.task;
  game.logOutcome(
    player.id,
    result.ok
      ? { kind: 'success', action, text: result.message }
      : { kind: 'failure', action, text: result.reason },
  );
}

function tickTask(game: Game, now: number, player: Player) {
  const task = player.task;
  if (!task) return;
  if (inConversation(game, player)) {
    finishTask(game, player, { ok: false, reason: `Stopped ${task.kind}ing to talk with someone.` });
    return;
  }
  const unreachable = { ok: false as const, reason: `Couldn't find a way to get there.` };

  if (task.kind === 'gather') {
    const source = findGatherSource(game, task.targetId);
    if (!source) {
      finishTask(game, player, { ok: false, reason: `What you were gathering from is gone.` });
      return;
    }
    const itemName = ITEMS[source.item].name.toLowerCase();
    if (task.nextUnitAt === 0) {
      if (inReach(player, source.position, REACH_DISTANCE)) {
        task.nextUnitAt = now + gatherDurationMs(game, player, source);
      } else if (!player.pathfinding) {
        finishTask(game, player, unreachable);
      }
      return;
    }
    if (!inReach(player, source.position, REACH_DISTANCE)) {
      finishTask(game, player, { ok: false, reason: `Wandered away while gathering ${itemName}.` });
      return;
    }
    if (now < task.nextUnitAt) return;
    const problem = gatherProblem(game, player, source);
    if (problem) {
      finishTask(
        game,
        player,
        task.gathered > 0
          ? { ok: true, message: `Gathered ${task.gathered} ${itemName}, then stopped: ${problem}` }
          : { ok: false, reason: problem },
      );
      return;
    }
    if (source.kind === 'node') {
      source.node.quantity -= 1;
    } else {
      source.structure.stock = (source.structure.stock ?? 0) - 1;
    }
    player.inventory[source.item] = (player.inventory[source.item] ?? 0) + 1;
    task.gathered += 1;
    task.remaining -= 1;
    if (task.remaining <= 0) {
      finishTask(game, player, { ok: true, message: `Gathered ${task.gathered} ${itemName}.` });
    } else {
      task.nextUnitAt = now + gatherDurationMs(game, player, source);
    }
    return;
  }

  if (task.kind === 'craft') {
    if (!isRecipeId(task.recipeId)) {
      finishTask(game, player, { ok: false, reason: `Unknown recipe.` });
      return;
    }
    const recipe = RECIPES[task.recipeId];
    let target = undefined;
    let reach = REACH_DISTANCE;
    if (task.structureId) {
      const structure = game.world.structures.get(parseGameId('structures', task.structureId));
      if (!structure) {
        finishTask(game, player, { ok: false, reason: `The structure you were crafting at is gone.` });
        return;
      }
      target = structure;
      reach = structureReach(structure);
    }
    if (task.until === 0) {
      if (!target || inReach(player, target, reach)) {
        task.until = now + recipe.craftMs / energyFactor(player);
      } else if (!player.pathfinding) {
        finishTask(game, player, unreachable);
      }
      return;
    }
    if (target && !inReach(player, target, reach)) {
      finishTask(game, player, { ok: false, reason: `Wandered away while crafting.` });
      return;
    }
    if (now >= task.until) {
      finishTask(game, player, completeCraft(game, now, player, task.recipeId));
    }
    return;
  }

  if (task.kind === 'rest' || task.kind === 'mark') {
    const structure = game.world.structures.get(parseGameId('structures', task.structureId));
    if (!structure) {
      finishTask(game, player, { ok: false, reason: `The ${task.kind === 'rest' ? 'sleeping mat' : 'message stone'} is gone.` });
      return;
    }
    const reach = structureReach(structure);
    if (task.until === 0) {
      if (inReach(player, structure, reach)) {
        task.until = now + (task.kind === 'rest' ? REST_MS : MARK_MS);
      } else if (!player.pathfinding) {
        finishTask(game, player, unreachable);
      }
      return;
    }
    if (!inReach(player, structure, reach)) {
      finishTask(game, player, { ok: false, reason: `Wandered away.` });
      return;
    }
    if (now >= task.until) {
      finishTask(
        game,
        player,
        task.kind === 'rest'
          ? completeRest(game, player, task.structureId)
          : completeMark(game, now, player, task.structureId, task.text),
      );
    }
    return;
  }

  if (task.kind === 'build') {
    const site = { x: task.x, y: task.y };
    if (task.until === 0) {
      if (inReach(player, site, REACH_DISTANCE)) {
        if (!isStructureTypeId(task.structureType)) {
          finishTask(game, player, { ok: false, reason: `Unknown structure type.` });
          return;
        }
        task.until = now + STRUCTURES[task.structureType].buildMs / energyFactor(player);
      } else if (!player.pathfinding) {
        finishTask(game, player, unreachable);
      }
      return;
    }
    if (!inReach(player, site, REACH_DISTANCE)) {
      finishTask(game, player, { ok: false, reason: `Wandered away from the build site.` });
      return;
    }
    if (now >= task.until) {
      finishTask(game, player, completeBuild(game, now, player, task.structureType, task.x, task.y));
    }
  }
}
