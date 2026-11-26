import { useQuery } from 'convex/react';
import { api } from '../../convex/_generated/api';
import { Id } from '../../convex/_generated/dataModel';
import { ITEMS, TECHS, goodsValue, inventoryWeight, isItemId, isTechId } from '../../data/techTree.ts';
import { MAX_ENERGY, MAX_HUNGER } from '../../convex/constants.ts';
import { carryCapacity, knownTechs } from '../../convex/aiTown/civRules.ts';
import type { Player } from '../../convex/aiTown/player.ts';
import { ServerGame } from '../hooks/serverGame.ts';
import { taskLabel } from '../civ/civUi.ts';
import { ADULT_AGE_DAYS, ELDER_AGE_DAYS } from '../../convex/constants.ts';
import { ageInDays, dateFromDays, elapsedDays, formatDate } from '../../data/calendar.ts';

// Per-agent civilization inspector, shown in the side panel for the selected player:
// needs, what they're doing and thinking, what they carry, and what they know.

function Bar({ label, value, max, color }: { label: string; value: number; max: number; color: string }) {
  const pct = Math.max(0, Math.min(100, (value / max) * 100));
  return (
    <div>
      <div className="flex justify-between text-xs">
        <span>{label}</span>
        <span>
          {Math.round(value)}/{max}
        </span>
      </div>
      <div
        className="h-2 rounded bg-brown-900"
        role="meter"
        aria-label={label}
        aria-valuemin={0}
        aria-valuemax={max}
        aria-valuenow={Math.round(value)}
      >
        <div className={`h-full rounded ${color}`} style={{ width: `${pct}%` }} />
      </div>
    </div>
  );
}

export default function CivPlayerInfo({
  worldId,
  game,
  player,
}: {
  worldId: Id<'worlds'>;
  game: ServerGame;
  player: Player;
}) {
  const agent = [...game.world.agents.values()].find((a) => a.playerId === player.id);
  const mind = useQuery(api.world.agentMind, agent ? { worldId, playerId: player.id } : 'skip');
  const now = Date.now();
  const known = [...knownTechs(game.world, player)];
  const inventory = Object.entries(player.inventory).filter(([i, q]) => q > 0 && i !== 'shells');
  const research = Object.entries(player.researchProgress).filter(([t]) => isTechId(t));
  const task = taskLabel(game.world, player, now);
  const goal = agent?.goalTechId && isTechId(agent.goalTechId) ? agent.goalTechId : undefined;
  const wellFed = (player.wellFedUntil ?? 0) > now;
  const age =
    player.bornDay === undefined ? 0 : ageInDays(player.bornDay, elapsedDays(game.world.civ.clock(now), now));
  const stage = age < ADULT_AGE_DAYS ? 'child' : age >= ELDER_AGE_DAYS ? 'elder' : 'adult';

  return (
    <div className="box mb-6">
      <div className="bg-brown-700 p-3 text-sm space-y-3">
        <div className="grid grid-cols-2 gap-3">
          <Bar label="⚡ Energy" value={player.energy} max={MAX_ENERGY} color="bg-emerald-400" />
          <Bar label="🍖 Hunger" value={player.hunger} max={MAX_HUNGER} color="bg-red-400" />
        </div>
        {wellFed && <p className="text-xs text-amber-200">Well fed: thinking faster</p>}

        <div className="flex flex-wrap items-baseline gap-x-4 gap-y-1">
          <p>
            <span className="text-brown-300">💰 Money: </span>
            <span className="font-bold">🐚 {player.inventory.shells ?? 0}</span> shells
          </p>
          <p className="text-xs">
            <span className="text-brown-300">Goods worth </span>~{goodsValue(player.inventory)} shells
          </p>
          {player.bornDay !== undefined && game.world.civ.foundedAt !== undefined && (
            <p className="text-xs">
              <span className="text-brown-300">Born </span>
              {formatDate(dateFromDays(player.bornDay))}
              {' · '}
              {age === 0 ? 'a newborn' : `${age} day${age === 1 ? '' : 's'} old`}
              {` · ${stage}`}
            </p>
          )}
        </div>

        {(task || goal || mind?.hypothesis) && (
          <div className="space-y-1">
            {task && (
              <p>
                <span className="text-brown-300">Doing: </span>
                {task}
              </p>
            )}
            {goal && (
              <p>
                <span className="text-brown-300">Goal: </span>
                {TECHS[goal].name}
                {player.researchProgress[goal] !== undefined &&
                  ` (${Math.round(player.researchProgress[goal])}/${TECHS[goal].requiredCognitiveProgress})`}
              </p>
            )}
            {mind?.hypothesis && (
              <p className="italic text-brown-200">
                <span className="not-italic text-brown-300">Hypothesis: </span>“{mind.hypothesis.text}”
              </p>
            )}
          </div>
        )}

        <div>
          <h3 className="text-brown-300">
            Carrying ({Math.round(inventoryWeight(player.inventory) * 10) / 10}/
            {Math.round(carryCapacity(game.world, player) * 10) / 10})
          </h3>
          {inventory.length === 0 ? (
            <p className="text-brown-300 italic">Empty-handed</p>
          ) : (
            <ul className="flex flex-wrap gap-1 mt-1">
              {inventory.map(([item, qty]) => (
                <li
                  key={item}
                  className="rounded bg-brown-800 px-1.5 py-0.5 text-xs"
                  title={isItemId(item) ? ITEMS[item].name : item}
                >
                  {isItemId(item) ? ITEMS[item].emoji : '❔'} {qty}
                </li>
              ))}
            </ul>
          )}
        </div>

        <div>
          <h3 className="text-brown-300">Knows ({known.length})</h3>
          {known.length === 0 ? (
            <p className="text-brown-300 italic">Nothing yet beyond instinct</p>
          ) : (
            <ul className="flex flex-wrap gap-1 mt-1">
              {known.map((t) => (
                <li
                  key={t}
                  className="rounded bg-emerald-900 px-1.5 py-0.5 text-xs"
                  title={game.world.civ.publicKnowledge.has(t) ? 'Public knowledge' : TECHS[t].description}
                >
                  {TECHS[t].name}
                  {game.world.civ.publicKnowledge.has(t) && !player.knownTech.has(t) && ' 📣'}
                </li>
              ))}
            </ul>
          )}
        </div>

        {research.length > 0 && (
          <div>
            <h3 className="text-brown-300">Researching</h3>
            <ul className="space-y-1 mt-1">
              {research.map(([t, points]) => {
                const required = TECHS[t as keyof typeof TECHS].requiredCognitiveProgress;
                return (
                  <li key={t}>
                    <Bar label={TECHS[t as keyof typeof TECHS].name} value={points} max={required} color="bg-amber-300" />
                  </li>
                );
              })}
            </ul>
          </div>
        )}

        {mind && mind.scratchpad.length > 0 && (
          <div>
            <h3 className="text-brown-300">Recent outcomes</h3>
            <ul className="space-y-0.5 mt-1 text-xs">
              {mind.scratchpad.map((s) => (
                <li key={s._id} className="flex gap-1">
                  <span aria-label={s.kind}>{s.kind === 'failure' ? '✗' : s.kind === 'success' ? '✓' : '·'}</span>
                  <span className={s.kind === 'failure' ? 'text-red-200' : ''}>{s.text}</span>
                </li>
              ))}
            </ul>
          </div>
        )}
      </div>
    </div>
  );
}
