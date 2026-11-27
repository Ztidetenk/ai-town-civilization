import { useState } from 'react';
import { useQuery } from 'convex/react';
import { api } from '../../convex/_generated/api';
import { Id } from '../../convex/_generated/dataModel';
import { ITEMS, TECHS, goodsValue, inventoryWeight, isItemId, isTechId } from '../../data/techTree.ts';
import { ADULT_AGE_DAYS, ELDER_AGE_DAYS, MAX_ENERGY, MAX_HUNGER } from '../../convex/constants.ts';
import { carryCapacity, knownTechs } from '../../convex/aiTown/civRules.ts';
import type { Player } from '../../convex/aiTown/player.ts';
import { ageInDays, dateFromDays, elapsedDays, formatDate } from '../../data/calendar.ts';
import { ServerGame } from '../hooks/serverGame.ts';
import { taskLabel } from '../civ/civUi.ts';
import MindPanel from './MindPanel.tsx';

// The body of a person's page: how they're faring, what they own, what they're doing and
// thinking, and what they know.

function Need({ label, value, max, tone }: { label: string; value: number; max: number; tone: string }) {
  const pct = Math.max(0, Math.min(100, (value / max) * 100));
  return (
    <div>
      <div className="flex justify-between text-[18px]">
        <span className="text-sepia">{label}</span>
        <span className="font-bold text-ink tabular-nums">{Math.round(value)}</span>
      </div>
      <div
        className="meter mt-1 h-2"
        role="meter"
        aria-label={label}
        aria-valuemin={0}
        aria-valuemax={max}
        aria-valuenow={Math.round(value)}
      >
        <span className={tone} style={{ width: `${pct}%` }} />
      </div>
    </div>
  );
}

function Section({ title, aside, children }: { title: string; aside?: React.ReactNode; children: React.ReactNode }) {
  return (
    <section>
      <div className="flex items-baseline justify-between">
        <h3 className="eyebrow text-sepia">{title}</h3>
        {aside !== undefined && <span className="text-[18px] text-sepia tabular-nums">{aside}</span>}
      </div>
      <div className="mt-1.5">{children}</div>
    </section>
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
  const [view, setView] = useState<'life' | 'mind'>('life');
  const mind = useQuery(api.world.agentMind, agent ? { worldId, playerId: player.id } : 'skip');
  // Repeated outcomes collapse into one line with a count.
  const lately: Array<{ _id: string; kind: string; text: string; count: number }> = [];
  for (const s of mind?.scratchpad ?? []) {
    const last = lately[lately.length - 1];
    if (last && last.kind === s.kind && last.text === s.text) last.count += 1;
    else lately.push({ _id: s._id, kind: s.kind, text: s.text, count: 1 });
  }
  const now = Date.now();
  const known = [...knownTechs(game.world, player)];
  const inventory = Object.entries(player.inventory).filter(([i, q]) => q > 0 && i !== 'shells');
  const research = Object.entries(player.researchProgress).filter(([t]) => isTechId(t));
  const task = taskLabel(game.world, player, now);
  const goal = agent?.goalTechId && isTechId(agent.goalTechId) ? agent.goalTechId : undefined;
  const wellFed = (player.wellFedUntil ?? 0) > now;
  const age =
    player.bornDay === undefined ? undefined : ageInDays(player.bornDay, elapsedDays(game.world.civ.clock(now), now));
  const stage = age === undefined ? undefined : age < ADULT_AGE_DAYS ? 'child' : age >= ELDER_AGE_DAYS ? 'elder' : 'adult';
  const parents = (player.parents ?? []).map((id) => game.playerDescriptions.get(id as any)?.name ?? 'someone');

  const switcher = agent && (
    <div className="flex gap-2" role="tablist" aria-label="Page">
      {(['life', 'mind'] as const).map((v) => (
        <button
          key={v}
          type="button"
          role="tab"
          aria-selected={view === v}
          aria-pressed={view === v}
          onClick={() => setView(v)}
          className="btn-page flex-1"
        >
          {v === 'life' ? 'Life' : 'Mind'}
        </button>
      ))}
    </div>
  );

  if (agent && view === 'mind') {
    return (
      <div className="space-y-5">
        {switcher}
        <MindPanel worldId={worldId} game={game} playerId={player.id} />
      </div>
    );
  }

  return (
    <div className="space-y-5">
      {switcher}
      {/* Life and body */}
      <div className="card grid grid-cols-2 gap-x-4 gap-y-3">
        <Need label="Energy" value={player.energy} max={MAX_ENERGY} tone="bg-moss" />
        <Need label="Hunger" value={player.hunger} max={MAX_HUNGER} tone={player.hunger >= 70 ? 'bg-rust' : 'bg-ochre'} />
        <div className="col-span-2 flex flex-wrap items-baseline gap-x-4 gap-y-1 text-[18px]">
          {age !== undefined && (
            <span>
              <span className="text-sepia">Age </span>
              <span className="font-bold text-ink">{age === 0 ? 'newborn' : `${age} day${age === 1 ? '' : 's'}`}</span>
              {stage && <span className="text-sepia"> · {stage}</span>}
            </span>
          )}
          {player.bornDay !== undefined && player.bornDay >= 0 && (
            <span className="text-sepia">
              born {formatDate(dateFromDays(player.bornDay))}
              {parents.length === 2 ? ` to ${parents[0]} and ${parents[1]}` : ''}
            </span>
          )}
          {wellFed && <span className="chip bg-ember/20 text-ember-deep">well fed · thinking faster</span>}
        </div>
      </div>

      {/* Purse */}
      <div className="flex items-end justify-between px-1">
        <div>
          <div className="eyebrow text-sepia">Money</div>
          <div className="font-display text-[16px] leading-none text-ink tabular-nums">
            🐚 {player.inventory.shells ?? 0}
            <span className="ml-1 font-body text-[20px] text-sepia">shells</span>
          </div>
        </div>
        <div className="text-right text-[18px] text-sepia">
          goods worth
          <div className="font-bold text-ink tabular-nums">~{goodsValue(player.inventory)} shells</div>
        </div>
      </div>

      {/* Mind */}
      {(task || goal || mind?.hypothesis) && (
        <Section title="On their mind">
          <div className="space-y-1.5 text-[20px] text-ink">
            {task && <p>{task}</p>}
            {goal && (
              <p>
                <span className="text-sepia">Working toward </span>
                <span className="font-bold">{TECHS[goal].name}</span>
                {player.researchProgress[goal] !== undefined && (
                  <span className="text-sepia tabular-nums">
                    {' '}
                    ({Math.round(player.researchProgress[goal])}/{TECHS[goal].requiredCognitiveProgress})
                  </span>
                )}
              </p>
            )}
            {mind?.hypothesis && (
              <blockquote className="border-l-2 border-ember/70 pl-3 text-[20px] leading-snug text-ink/[0.85]">
                {mind.hypothesis.text}
              </blockquote>
            )}
          </div>
        </Section>
      )}

      <Section
        title="Carrying"
        aside={`${Math.round(inventoryWeight(player.inventory) * 10) / 10} / ${
          Math.round(carryCapacity(game.world, player) * 10) / 10
        }`}
      >
        {inventory.length === 0 ? (
          <p className="text-[20px] text-sepia">Empty-handed</p>
        ) : (
          <ul className="flex flex-wrap gap-1.5">
            {inventory.map(([item, qty]) => (
              <li
                key={item}
                className="chip bg-parchment text-ink ring-1 ring-rule"
                title={isItemId(item) ? ITEMS[item].name : item}
              >
                <span aria-hidden>{isItemId(item) ? ITEMS[item].emoji : '❔'}</span>
                <span className="tabular-nums">{qty}</span>
                <span className="text-sepia">{isItemId(item) ? ITEMS[item].name.toLowerCase() : item}</span>
              </li>
            ))}
          </ul>
        )}
      </Section>

      <Section title="Understands" aside={known.length}>
        {known.length === 0 ? (
          <p className="text-[20px] text-sepia">Nothing yet beyond instinct</p>
        ) : (
          <ul className="flex flex-wrap gap-1.5">
            {known.map((t) => {
              const shared = game.world.civ.publicKnowledge.has(t) && !player.knownTech.has(t);
              return (
                <li
                  key={t}
                  className="chip bg-moss-deep text-parchment"
                  title={shared ? 'Learned from a monument or library' : TECHS[t].description}
                >
                  {TECHS[t].name}
                  {shared && ' 📣'}
                </li>
              );
            })}
          </ul>
        )}
      </Section>

      {research.length > 0 && (
        <Section title="Working out">
          <ul className="space-y-2">
            {research.map(([t, points]) => {
              const tech = TECHS[t as keyof typeof TECHS];
              return (
                <li key={t}>
                  <div className="flex justify-between text-[18px]">
                    <span className="text-ink">{tech.name}</span>
                    <span className="text-sepia tabular-nums">
                      {Math.round(points)}/{tech.requiredCognitiveProgress}
                    </span>
                  </div>
                  <div className="meter mt-1">
                    <span className="bg-ember" style={{ width: `${(points / tech.requiredCognitiveProgress) * 100}%` }} />
                  </div>
                </li>
              );
            })}
          </ul>
        </Section>
      )}

      {lately.length > 0 && (
        <Section title="Lately">
          <ul className="space-y-1 text-[18px] leading-snug">
            {lately.map((s) => (
              <li key={s._id} className="flex gap-2">
                <span
                  aria-label={s.kind}
                  className={s.kind === 'failure' ? 'text-rust' : s.kind === 'success' ? 'text-moss-deep' : 'text-sepia'}
                >
                  {s.kind === 'failure' ? '✗' : s.kind === 'success' ? '✓' : '·'}
                </span>
                <span className={s.kind === 'failure' ? 'text-rust' : 'text-ink/90'}>
                  {s.text}
                  {s.count > 1 && <span className="ml-1 text-sepia tabular-nums">×{s.count}</span>}
                </span>
              </li>
            ))}
          </ul>
        </Section>
      )}
    </div>
  );
}
