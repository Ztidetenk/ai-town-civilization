import {
  FAST_FORWARD_DAY_MS,
  FAST_FORWARD_OPTIONS_DAYS,
  dayLength,
  elapsedDays,
  retime,
} from '../../data/calendar';
import { buildCognitionContext } from '../agent/cognition';
import { BIRTH_CHANCE } from '../constants';
import { distance } from '../util/geometry';
import { easiestToTeach, giveLesson } from './civActions';
import { bearChild, birthProblem, isBandMember } from './civFamily';
import type { Agent } from './agent';
import { dispatchCivAction } from './civInputs';
import type { Game } from './game';
import type { Player } from './player';

// Fast-forward: skip ahead a day or a week without waiting on the language model.
//
// Game time is mostly real time here (hunger, walking, gathering and above all LLM calls
// run on the wall clock), so jumping the calendar alone would change nothing but the date.
// Instead, while fast-forwarding, days are shortened and agents act on instinct: each idle
// agent takes the computed hint (eat, fetch materials, research, build) straight away,
// with no LLM call, no conversations, no planning and no reflection. When the hint is to
// talk to someone, they walk over and spend time together instead: a lesson each way,
// and sometimes the start of a family. When the target day arrives the old day length
// comes back and normal thinking resumes.
//
// Every instinctive action still goes through `dispatchCivAction`, the same validated
// path an LLM decision takes, so the rules of the world are unchanged.

/** How often an idle agent acts on instinct while fast-forwarding. */
export const INSTINCT_COOLDOWN_MS = 1_500;

export function isFastForwarding(game: Game) {
  return game.world.civ.fastForwardUntilDay !== undefined;
}

export function startFastForward(game: Game, now: number, days: number) {
  if (!(FAST_FORWARD_OPTIONS_DAYS as readonly number[]).includes(days)) {
    throw new Error(`Can only skip ${FAST_FORWARD_OPTIONS_DAYS.join(' or ')} days.`);
  }
  const civ = game.world.civ;
  const clock = civ.clock(now);
  const today = elapsedDays(clock, now);
  // Extending a skip already under way keeps the original day length to return to.
  civ.fastForwardPrevDayLengthMs ??= dayLength(clock);
  if (civ.fastForwardUntilDay === undefined) {
    civ.skipFromTime = now;
    civ.skipFromDay = today;
  }
  civ.fastForwardUntilDay = Math.max(civ.fastForwardUntilDay ?? 0, today) + days;
  civ.setClock(retime(clock, now, FAST_FORWARD_DAY_MS));
  return { untilDay: civ.fastForwardUntilDay };
}

export function stopFastForward(game: Game, now: number) {
  const civ = game.world.civ;
  if (civ.fastForwardUntilDay === undefined) return;
  const today = elapsedDays(civ.clock(now), now);
  civ.lastSkip = {
    fromTime: civ.skipFromTime ?? now,
    toTime: now,
    fromDay: civ.skipFromDay ?? today,
    toDay: today,
  };
  civ.setClock(retime(civ.clock(now), now, civ.fastForwardPrevDayLengthMs ?? dayLength(civ.clock(now))));
  delete civ.fastForwardUntilDay;
  delete civ.fastForwardPrevDayLengthMs;
  delete civ.skipFromTime;
  delete civ.skipFromDay;
}

/** Ends the skip once the target day has arrived. Called every engine tick. */
export function tickFastForward(game: Game, now: number) {
  const civ = game.world.civ;
  if (civ.fastForwardUntilDay === undefined) return;
  if (elapsedDays(civ.clock(now), now) >= civ.fastForwardUntilDay) {
    console.log(`Fast-forward reached day ${civ.fastForwardUntilDay}; back to normal thinking.`);
    stopFastForward(game, now);
  }
}

/** How close two people must be to spend time together during a skip. */
export const TOGETHER_DISTANCE = 2.5;
/** Chance per meeting that an eligible couple starts a family during a skip. */
export const SKIP_BIRTH_CHANCE = BIRTH_CHANCE / 5;

/**
 * Time together without words: each teaches the other the easiest idea they're ready for,
 * and a well-fed couple by a fire may start a family.
 */
export function spendTimeTogether(
  game: Game,
  now: number,
  a: Player,
  b: Player,
  rng: () => number = Math.random,
) {
  for (const [teacher, learner] of [
    [a, b],
    [b, a],
  ] as const) {
    const techId = easiestToTeach(game, teacher, learner);
    if (!techId) continue;
    const result = giveLesson(game, now, teacher, learner, techId);
    if (result.ok) {
      const name = game.playerDescriptions.get(learner.id)?.name ?? 'them';
      game.logOutcome(teacher.id, { kind: 'success', action: 'teach', text: `Showed ${name}: ${result.message}` });
    }
  }
  if (birthProblem(game, now, a, b) === null && rng() < SKIP_BIRTH_CHANCE) {
    bearChild(game, now, a, b, rng);
  }
}

/** The idle agent does whatever its instinct (the computed hint) says, without an LLM. */
export function actOnInstinct(game: Game, now: number, agent: Agent, player: Player) {
  if (agent.lastInstinctAt !== undefined && now < agent.lastInstinctAt + INSTINCT_COOLDOWN_MS) return;
  agent.lastInstinctAt = now;
  const names: Record<string, string> = {};
  for (const [id, d] of game.playerDescriptions) names[id] = d.name;
  let context;
  try {
    context = buildCognitionContext(
      {
        world: game.world.serialize(),
        map: game.worldMap,
        playerId: player.id,
        names,
        identity: '',
        plan: '',
        goalTechId: agent.goalTechId,
        scratchpad: [],
      },
      now,
    );
  } catch (e: any) {
    console.warn(`No instinct for ${player.id}: ${e.message}`);
    return;
  }
  let action = context.suggestion?.action;
  if (!action || action.kind === 'wait') return;
  if (action.kind === 'talk') {
    const other = game.world.players.get(action.playerId as any);
    if (!other || !isBandMember(game, other)) return;
    if (distance(player.position, other.position) <= TOGETHER_DISTANCE) {
      spendTimeTogether(game, now, player, other);
      return;
    }
    // Walk over first.
    action = { kind: 'move', x: Math.round(other.position.x), y: Math.round(other.position.y) };
  }
  const result = dispatchCivAction(game, now, player, action);
  game.logOutcome(
    player.id,
    result.ok
      ? { kind: 'success', action: action.kind, text: result.message }
      : { kind: 'failure', action: action.kind, text: result.reason },
  );
}
