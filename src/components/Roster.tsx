import clsx from 'clsx';
import { GameId } from '../../convex/aiTown/ids.ts';
import { ADULT_AGE_DAYS, ELDER_AGE_DAYS, MAX_POPULATION } from '../../convex/constants.ts';
import { knownTechs } from '../../convex/aiTown/civRules.ts';
import { ageInDays, elapsedDays } from '../../data/calendar.ts';
import { ServerGame } from '../hooks/serverGame.ts';
import { taskLabel } from '../civ/civUi.ts';
import { Avatar } from './ui/Avatar.tsx';

// The first page of the journal: everyone in the band at a glance, with what they're doing
// and how they're faring. Choosing someone opens their page.
export default function Roster({
  game,
  humanToken,
  selected,
  onSelect,
}: {
  game: ServerGame;
  humanToken?: string | null;
  selected?: GameId<'players'>;
  onSelect: (id: GameId<'players'>) => void;
}) {
  const now = Date.now();
  const today = elapsedDays(game.world.civ.clock(now), now);
  const people = [...game.world.players.values()].sort((a, b) => {
    // You first, then by name.
    if (a.human === humanToken) return -1;
    if (b.human === humanToken) return 1;
    const na = game.playerDescriptions.get(a.id)?.name ?? '';
    const nb = game.playerDescriptions.get(b.id)?.name ?? '';
    return na.localeCompare(nb);
  });
  const conversations = [...game.world.conversations.values()];

  return (
    <div>
      <div className="flex items-baseline justify-between">
        <h2 className="page-title text-[22px]">The band</h2>
        <span className="text-[13px] text-sepia tabular-nums">
          {people.length} of {MAX_POPULATION}
        </span>
      </div>
      <p className="text-[13px] text-sepia">Choose someone to read their page, or click them on the map.</p>
      <ul className="mt-3 space-y-2">
        {people.map((p, i) => {
          const desc = game.playerDescriptions.get(p.id);
          const agent = [...game.world.agents.values()].find((a) => a.playerId === p.id);
          const isYou = !!humanToken && p.human === humanToken;
          const age = p.bornDay === undefined ? undefined : ageInDays(p.bornDay, today);
          const stage = age === undefined ? undefined : age < ADULT_AGE_DAYS ? 'child' : age >= ELDER_AGE_DAYS ? 'elder' : 'adult';
          const convo = conversations.find((c) => c.participants.has(p.id));
          const partner = convo && [...convo.participants.keys()].find((id) => id !== p.id);
          const status = convo
            ? `Talking with ${game.playerDescriptions.get(partner!)?.name ?? 'someone'}`
            : taskLabel(game.world, p, now) ??
              (agent?.inProgressOperation?.name === 'agentThink' ? 'Thinking…' : p.pathfinding ? 'Walking' : 'Resting');
          return (
            <li key={p.id} className="animate-rise" style={{ animationDelay: `${i * 35}ms` }}>
              <button
                type="button"
                onClick={() => onSelect(p.id)}
                aria-current={selected === p.id}
                className={clsx(
                  'flex w-full items-center gap-3 rounded-md px-2.5 py-2 text-left transition-colors',
                  selected === p.id ? 'bg-vellum ring-1 ring-ember' : 'hover:bg-vellum/70',
                )}
              >
                <Avatar character={desc?.character} size={40} ring={isYou} />
                <span className="min-w-0 flex-1">
                  <span className="flex items-baseline gap-2">
                    <span className="truncate font-display text-[16px] text-ink">{desc?.name ?? p.id}</span>
                    {isYou && <span className="chip bg-ember/20 text-ember-deep">you</span>}
                    {stage && stage !== 'adult' && (
                      <span className="chip bg-ink/10 text-sepia">
                        {stage === 'child' ? 'child' : 'elder'}
                      </span>
                    )}
                    <span className="ml-auto shrink-0 text-[12px] text-sepia tabular-nums">
                      {age !== undefined ? `${age}d` : ''}
                    </span>
                  </span>
                  <span className="block truncate text-[13px] text-sepia">{status}</span>
                  <span className="mt-1 flex items-center gap-2">
                    <span className="meter max-w-[90px]" title={`Energy ${Math.round(p.energy)}/100`}>
                      <span className="bg-moss" style={{ width: `${p.energy}%` }} />
                    </span>
                    <span className="meter max-w-[90px]" title={`Hunger ${Math.round(p.hunger)}/100`}>
                      <span className={p.hunger >= 70 ? 'bg-rust' : 'bg-ochre'} style={{ width: `${p.hunger}%` }} />
                    </span>
                    <span className="ml-auto flex shrink-0 gap-2 text-[12px] text-sepia tabular-nums">
                      <span title="Ideas understood">💡{knownTechs(game.world, p).size}</span>
                      <span title="Shells">🐚{p.inventory.shells ?? 0}</span>
                    </span>
                  </span>
                </span>
              </button>
            </li>
          );
        })}
      </ul>
      <div className="mt-3 flex gap-4 text-[11.5px] text-sepia">
        <span className="flex items-center gap-1.5">
          <span className="inline-block h-1.5 w-5 rounded-full bg-moss" /> energy
        </span>
        <span className="flex items-center gap-1.5">
          <span className="inline-block h-1.5 w-5 rounded-full bg-ochre" /> hunger
        </span>
      </div>
    </div>
  );
}
