import { useEffect, useState } from 'react';
import clsx from 'clsx';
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
import { TechStatus, techStatus } from '../civ/civUi.ts';
import { CloseIcon } from './ui/Icons.tsx';

// The Codex: every idea the band could ever have, laid open over the map like a book. One
// column per era; each idea shows whether it's known, being worked out, within reach, or
// still locked. Choosing one shows what it needs, what it unlocks, and the insight behind it.

const STATUS_STYLE: Record<TechStatus['kind'], string> = {
  discovered: 'bg-moss-deep text-parchment ring-moss-deep',
  researching: 'bg-ember/[0.15] text-ink ring-ember',
  available: 'bg-parchment text-ink ring-sepia/50',
  locked: 'bg-transparent text-sepia/60 ring-sepia/25',
};
const STATUS_LABEL: Record<TechStatus['kind'], string> = {
  discovered: 'Known',
  researching: 'Being worked out',
  available: 'Within reach',
  locked: 'Locked',
};
const NUMERALS = ['I', 'II', 'III', 'IV', 'V', 'VI'];

export default function Codex({ game, onClose }: { game: ServerGame; onClose: () => void }) {
  const [selected, setSelected] = useState<TechId | undefined>();
  const names = (id: string) => game.playerDescriptions.get(id as any)?.name ?? id;
  const statuses = new Map(TECH_IDS.map((t) => [t, techStatus(game.world, t, names)]));
  const current = eraIndex(game.world.civ.era);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  return (
    <div
      role="dialog"
      aria-label="The Codex"
      className="parchment absolute inset-2 sm:inset-4 z-30 flex flex-col overflow-hidden shadow-[8px_8px_0_0_rgba(0,0,0,0.55)] animate-rise"
    >
      <div className="flex items-center gap-4 border-b border-rule/70 px-5 py-3">
        <div>
          <div className="eyebrow text-sepia">The Codex</div>
          <h2 className="page-title text-[26px] leading-tight">Every idea, and who holds it</h2>
        </div>
        <div className="ml-auto hidden xl:flex gap-3 whitespace-nowrap text-[12px] text-sepia">
          {(Object.keys(STATUS_LABEL) as TechStatus['kind'][]).map((k) => (
            <span key={k} className="flex items-center gap-1.5">
              <span className={clsx('inline-block h-3 w-3 rounded-sm ring-1', STATUS_STYLE[k])} />
              {STATUS_LABEL[k]}
            </span>
          ))}
        </div>
        <button className="btn-page ml-auto xl:ml-2" onClick={onClose} aria-label="Close the Codex">
          <CloseIcon className="h-4 w-4" />
        </button>
      </div>

      <div className="flex min-h-0 flex-1">
        <div className="scroll-page min-w-0 flex-1 overflow-auto p-5">
          <div className="grid min-w-[680px] grid-cols-6 gap-3">
            {ERA_IDS.map((era, i) => (
              <section key={era} aria-label={ERAS[era].name} className="flex flex-col gap-2">
                <header
                  className={clsx(
                    'border-b-2 pb-1.5',
                    i === current ? 'border-ember' : i < current ? 'border-ochre' : 'border-rule',
                  )}
                >
                  <div className={clsx('eyebrow', i === current ? 'text-ember-deep' : 'text-sepia')}>
                    Era {NUMERALS[i]}
                  </div>
                  <div className="font-display text-[14px] leading-tight text-ink">{ERAS[era].name}</div>
                </header>
                {TECH_IDS.filter((t) => TECHS[t].era === era).map((t, j) => (
                  <TechCard
                    key={t}
                    techId={t}
                    status={statuses.get(t)!}
                    selected={t === selected}
                    delay={i * 40 + j * 25}
                    onClick={() => setSelected(t === selected ? undefined : t)}
                  />
                ))}
              </section>
            ))}
          </div>
        </div>
        <aside className="scroll-page hidden lg:block w-[300px] xl:w-[360px] shrink-0 overflow-y-auto border-l border-rule/70 bg-vellum/40 p-5">
          {selected ? (
            <TechDetail techId={selected} status={statuses.get(selected)!} statuses={statuses} onSelect={setSelected} />
          ) : (
            <div className="text-sepia">
              <p className="font-note text-[17px] leading-snug text-ink/80">
                “{ERAS[game.world.civ.era].description}”
              </p>
              <hr className="rule" />
              <p className="text-[14px]">
                Choose an idea to see what it needs, what it opens up, and the reasoning that leads to it.
              </p>
            </div>
          )}
        </aside>
      </div>
      {selected && (
        <div className="lg:hidden max-h-[45%] overflow-y-auto border-t border-rule/70 bg-vellum/50 p-4 scroll-page">
          <TechDetail techId={selected} status={statuses.get(selected)!} statuses={statuses} onSelect={setSelected} />
        </div>
      )}
    </div>
  );
}

function TechCard({
  techId,
  status,
  selected,
  delay,
  onClick,
}: {
  techId: TechId;
  status: TechStatus;
  selected: boolean;
  delay: number;
  onClick: () => void;
}) {
  const tech = TECHS[techId];
  return (
    <button
      onClick={onClick}
      style={{ animationDelay: `${delay}ms` }}
      className={clsx(
        'animate-rise px-2.5 py-2 text-left ring-2 hover:-translate-y-0.5',
        STATUS_STYLE[status.kind],
        selected && 'outline outline-2 outline-offset-2 outline-ember',
      )}
      aria-pressed={selected}
    >
      <span className="block font-display text-[13.5px] leading-tight">{tech.name}</span>
      {status.kind === 'discovered' && (
        <span className="mt-0.5 block text-[11.5px] opacity-80">
          {status.by} · {status.holders} {status.holders === 1 ? 'knows' : 'know'}
        </span>
      )}
      {status.kind === 'researching' && (
        <span className="mt-1 block">
          <span className="meter block">
            <span className="bg-ember" style={{ width: `${Math.round((status.progress / status.required) * 100)}%` }} />
          </span>
          <span className="mt-0.5 block text-[11.5px] text-sepia">{status.who.slice(0, 2).join(', ')}</span>
        </span>
      )}
    </button>
  );
}

function describeUnlock(u: TechUnlock): string {
  switch (u.kind) {
    case 'recipe':
      return `Make: ${RECIPES[u.recipe].name}`;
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
    <article aria-live="polite" className="animate-rise">
      <div className="eyebrow text-sepia">
        {ERAS[tech.era].name} · {STATUS_LABEL[status.kind]}
      </div>
      <h3 className="page-title mt-1 text-[24px] leading-tight">{tech.name}</h3>
      <p className="mt-2 text-[15px] leading-snug text-ink">{tech.description}</p>
      <blockquote className="mt-3 border-l-2 border-ember pl-3 text-[16px] leading-snug text-ink/[0.85]">
        {tech.insight}
      </blockquote>
      {status.kind === 'researching' && (
        <p className="mt-3 text-[13px] text-sepia">
          {Math.round(status.progress)}/{status.required} understood by {status.who.join(', ')}
        </p>
      )}
      {status.kind === 'discovered' && (
        <p className="mt-3 text-[13px] text-sepia">
          First worked out by {status.by}; {status.holders} {status.holders === 1 ? 'person knows' : 'people know'} it now.
        </p>
      )}
      <hr className="rule" />
      <dl className="space-y-3 text-[14px]">
        <div>
          <dt className="eyebrow text-sepia">Builds on</dt>
          <dd className="mt-1 flex flex-wrap gap-1">
            {tech.prerequisites.length === 0 ? (
              <span className="text-ink/80">Nothing: a first idea</span>
            ) : (
              tech.prerequisites.map((p) => (
                <button
                  key={p}
                  onClick={() => onSelect(p)}
                  className={clsx('chip ring-1 hover:-translate-y-px transition-transform', STATUS_STYLE[statuses.get(p)!.kind])}
                >
                  {TECHS[p].name}
                </button>
              ))
            )}
          </dd>
        </div>
        <div>
          <dt className="eyebrow text-sepia">Prototype</dt>
          <dd className="mt-1 text-ink">
            {resources.length === 0
              ? 'No materials'
              : resources.map(([item, qty]) => `${ITEMS[item].emoji} ${qty} ${ITEMS[item].name.toLowerCase()}`).join(' · ')}
            <span className="text-sepia"> · {tech.requiredCognitiveProgress} points of thought</span>
          </dd>
        </div>
        <div>
          <dt className="eyebrow text-sepia">Opens up</dt>
          <dd className="mt-1">
            <ul className="space-y-0.5 text-ink">
              {tech.unlocks.map((u, i) => (
                <li key={i}>{describeUnlock(u)}</li>
              ))}
            </ul>
          </dd>
        </div>
      </dl>
    </article>
  );
}
