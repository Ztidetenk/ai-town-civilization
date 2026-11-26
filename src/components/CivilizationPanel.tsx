import { useState } from 'react';
import { useQuery } from 'convex/react';
import clsx from 'clsx';
import { api } from '../../convex/_generated/api';
import { Id } from '../../convex/_generated/dataModel';
import {
  ERAS,
  ERA_IDS,
  ITEMS,
  RECIPES,
  RESOURCE_TYPES,
  STRUCTURES,
  TECHS,
  TECH_IDS,
  TechId,
  TechUnlock,
  eraIndex,
} from '../../data/techTree.ts';
import { ServerGame } from '../hooks/serverGame.ts';
import HistoryChart from './HistoryChart.tsx';
import { CivEventDoc, TechStatus, describeEvent, techStatus } from '../civ/civUi.ts';

// Town-level view: current era, the whole tech tree with each idea's status, and a
// timeline of recent breakthroughs. Opened from a button over the map.

const STATUS_STYLE: Record<TechStatus['kind'], string> = {
  discovered: 'bg-emerald-800 border-emerald-400 text-emerald-50',
  researching: 'bg-amber-800 border-amber-400 text-amber-50',
  available: 'bg-clay-700 border-clay-300 text-clay-100',
  locked: 'bg-brown-900 border-brown-800 text-brown-500 opacity-60',
};

const STATUS_LABEL: Record<TechStatus['kind'], string> = {
  discovered: 'Discovered',
  researching: 'Being researched',
  available: 'Within reach',
  locked: 'Locked',
};

export default function CivilizationPanel({
  worldId,
  game,
  onClose,
}: {
  worldId: Id<'worlds'>;
  game: ServerGame;
  onClose: () => void;
}) {
  const [selected, setSelected] = useState<TechId | undefined>();
  const events = useQuery(api.world.civEvents, { worldId }) as CivEventDoc[] | undefined;
  const history = useQuery(api.world.civHistory, { worldId });
  const names = (id: string) => game.playerDescriptions.get(id as any)?.name ?? id;
  const era = game.world.civ.era;
  const statuses = new Map(TECH_IDS.map((t) => [t, techStatus(game.world, t, names)]));
  const discoveredCount = game.world.civ.discovered.size;

  return (
    <div className="absolute inset-y-0 left-0 z-10 w-full sm:w-[36rem] max-w-full overflow-y-auto bg-brown-800/95 text-brown-100 border-r-4 border-brown-900 p-4 font-body">
      <div className="flex items-start gap-3">
        <div className="flex-grow">
          <h2 className="font-display text-3xl tracking-wider shadow-solid">Civilization</h2>
          <p className="text-sm text-brown-200">
            {discoveredCount} of {TECH_IDS.length} ideas discovered
            {game.world.civ.publicKnowledge.size > 0 &&
              ` · ${game.world.civ.publicKnowledge.size} shared publicly`}
          </p>
        </div>
        <button
          className="button text-white shadow-solid text-lg pointer-events-auto"
          onClick={onClose}
          aria-label="Close civilization panel"
        >
          <div className="h-full bg-clay-700 px-2">✕</div>
        </button>
      </div>

      {/* Era progression */}
      <ol className="mt-4 grid grid-cols-6 gap-1" aria-label="Eras">
        {ERA_IDS.map((id) => {
          const reached = eraIndex(id) <= eraIndex(era);
          return (
            <li
              key={id}
              title={ERAS[id].description}
              className={clsx(
                'rounded px-1 py-1 text-center text-[0.65rem] leading-tight border',
                id === era
                  ? 'bg-amber-600 border-amber-300 text-white font-bold'
                  : reached
                  ? 'bg-emerald-900 border-emerald-700'
                  : 'bg-brown-900 border-brown-700 text-brown-500',
              )}
            >
              {ERAS[id].name}
            </li>
          );
        })}
      </ol>
      <p className="mt-2 text-sm italic text-brown-200">{ERAS[era].description}</p>

      {selected && (
        <TechDetail techId={selected} status={statuses.get(selected)!} statuses={statuses} onSelect={setSelected} />
      )}

      {/* Tech tree, one column per era */}
      <div className="mt-4 overflow-x-auto">
        <div className="grid grid-cols-6 gap-2 min-w-[34rem]">
          {ERA_IDS.map((eraId) => (
            <div key={eraId} className="flex flex-col gap-1">
              {TECH_IDS.filter((t) => TECHS[t].era === eraId).map((t) => (
                <TechChip
                  key={t}
                  techId={t}
                  status={statuses.get(t)!}
                  selected={t === selected}
                  onClick={() => setSelected(t === selected ? undefined : t)}
                />
              ))}
            </div>
          ))}
        </div>
      </div>
      <div className="mt-2 flex flex-wrap gap-3 text-xs">
        {(Object.keys(STATUS_LABEL) as TechStatus['kind'][]).map((k) => (
          <span key={k} className="flex items-center gap-1">
            <span className={clsx('inline-block w-3 h-3 rounded border', STATUS_STYLE[k])} />
            {STATUS_LABEL[k]}
          </span>
        ))}
      </div>

      {/* History, one stat tile per measure */}
      <h3 className="mt-6 font-display text-xl tracking-wide">The band over time</h3>
      <div className="mt-2">
        {history === undefined ? <p className="text-sm text-brown-300">Loading…</p> : <HistoryChart rows={history} />}
      </div>

      {/* Timeline */}
      <h3 className="mt-6 font-display text-xl tracking-wide">Recent history</h3>
      {events === undefined ? (
        <p className="text-sm text-brown-300">Loading…</p>
      ) : events.length === 0 ? (
        <p className="text-sm text-brown-300">Nothing yet. The band is still working things out.</p>
      ) : (
        <ul className="mt-1 space-y-1">
          {events.map((e) => {
            const { icon, text } = describeEvent(e, names);
            return (
              <li key={e._id} className="flex gap-2 text-sm">
                <span aria-hidden>{icon}</span>
                <span className="flex-grow">{text}</span>
                <time className="text-brown-300 text-xs whitespace-nowrap">
                  {new Date(e.time).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
                </time>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}

function TechChip({
  techId,
  status,
  selected,
  onClick,
}: {
  techId: TechId;
  status: TechStatus;
  selected: boolean;
  onClick: () => void;
}) {
  const tech = TECHS[techId];
  return (
    <button
      onClick={onClick}
      title={`${tech.name}: ${tech.description}`}
      className={clsx(
        'rounded border px-1.5 py-1 text-left text-[0.7rem] leading-tight pointer-events-auto',
        STATUS_STYLE[status.kind],
        selected && 'ring-2 ring-white',
      )}
    >
      <span className="block font-bold">{tech.name}</span>
      {status.kind === 'discovered' && (
        <span className="block opacity-80">
          {status.by} · {status.holders} know
        </span>
      )}
      {status.kind === 'researching' && (
        <span className="mt-0.5 block h-1.5 rounded bg-amber-950">
          <span
            className="block h-full rounded bg-amber-300"
            style={{ width: `${Math.round((status.progress / status.required) * 100)}%` }}
          />
        </span>
      )}
    </button>
  );
}

function describeUnlock(u: TechUnlock): string {
  switch (u.kind) {
    case 'recipe':
      return `Recipe: ${RECIPES[u.recipe].name}`;
    case 'structure':
      return `Build: ${STRUCTURES[u.structure].emoji} ${STRUCTURES[u.structure].name}`;
    case 'gather':
      return `Harvest: ${RESOURCE_TYPES[u.resource].emoji} ${RESOURCE_TYPES[u.resource].name}`;
    case 'modifier': {
      const pct = Math.round((u.multiplier - 1) * 100);
      const stat = u.stat.replace(/([A-Z])/g, ' $1').toLowerCase();
      return `${pct >= 0 ? '+' : ''}${pct}% ${stat}`;
    }
  }
}

function TechDetail({
  techId,
  status,
  statuses,
  onSelect,
}: {
  techId: TechId;
  status: TechStatus;
  statuses: Map<TechId, TechStatus>;
  onSelect: (t: TechId) => void;
}) {
  const tech = TECHS[techId];
  const resources = Object.entries(tech.requiredResources) as Array<[keyof typeof ITEMS, number]>;
  return (
    <section className="mt-4 rounded border-2 border-brown-700 bg-brown-900/80 p-3 text-sm" aria-live="polite">
      <div className="flex items-baseline gap-2">
        <h3 className="font-display text-xl tracking-wide flex-grow">{tech.name}</h3>
        <span className="text-xs text-brown-300">
          {ERAS[tech.era].name} · {STATUS_LABEL[status.kind]}
        </span>
      </div>
      <p className="mt-1">{tech.description}</p>
      <p className="mt-1 italic text-brown-200">“{tech.insight}”</p>
      {status.kind === 'researching' && (
        <p className="mt-1 text-amber-200">
          {Math.round(status.progress)}/{status.required} understood · {status.who.join(', ')}
        </p>
      )}
      <dl className="mt-2 grid grid-cols-[auto_1fr] gap-x-3 gap-y-1">
        <dt className="text-brown-300">Needs</dt>
        <dd className="flex flex-wrap gap-1">
          {tech.prerequisites.length === 0
            ? 'Nothing: a first idea'
            : tech.prerequisites.map((p) => (
                <button
                  key={p}
                  onClick={() => onSelect(p)}
                  className={clsx('rounded border px-1 text-xs pointer-events-auto', STATUS_STYLE[statuses.get(p)!.kind])}
                >
                  {TECHS[p].name}
                </button>
              ))}
        </dd>
        <dt className="text-brown-300">Prototype</dt>
        <dd>
          {resources.length === 0
            ? 'No materials'
            : resources.map(([item, qty]) => `${ITEMS[item].emoji} ${qty} ${ITEMS[item].name.toLowerCase()}`).join(', ')}
          {' · '}
          {tech.requiredCognitiveProgress} research points
        </dd>
        <dt className="text-brown-300">Unlocks</dt>
        <dd>
          <ul>
            {tech.unlocks.map((u, i) => (
              <li key={i}>{describeUnlock(u)}</li>
            ))}
          </ul>
        </dd>
      </dl>
    </section>
  );
}
