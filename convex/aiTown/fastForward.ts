import {
  FAST_FORWARD_DAY_MS,
  FAST_FORWARD_OPTIONS_DAYS,
  dayLength,
  elapsedDays,
  retime,
} from '../../data/calendar';
import { buildCognitionContext } from '../agent/cognition';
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
// with no LLM call, no conversations, no planning and no reflection. When the target day
// arrives the old day length comes back and normal thinking resumes.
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
  civ.fastForwardUntilDay = Math.max(civ.fastForwardUntilDay ?? 0, today) + days;
  civ.setClock(retime(clock, now, FAST_FORWARD_DAY_MS));
  return { untilDay: civ.fastForwardUntilDay };
}

export function stopFastForward(game: Game, now: number) {
  const civ = game.world.civ;
  if (civ.fastForwardUntilDay === undefined) return;
  civ.setClock(retime(civ.clock(now), now, civ.fastForwardPrevDayLengthMs ?? dayLength(civ.clock(now))));
  delete civ.fastForwardUntilDay;
  delete civ.fastForwardPrevDayLengthMs;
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
        noTalk: true,
      },
      now,
    );
  } catch (e: any) {
    console.warn(`No instinct for ${player.id}: ${e.message}`);
    return;
  }
  const action = context.suggestion?.action;
  if (!action || action.kind === 'wait' || action.kind === 'talk') return;
  const result = dispatchCivAction(game, now, player, action);
  game.logOutcome(
    player.id,
    result.ok
      ? { kind: 'success', action: action.kind, text: result.message }
      : { kind: 'failure', action: action.kind, text: result.reason },
  );
}
