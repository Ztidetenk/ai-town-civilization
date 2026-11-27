import { FormEvent, useState } from 'react';
import clsx from 'clsx';
import { useAction, useQuery } from 'convex/react';
import { api } from '../../convex/_generated/api';
import { Id } from '../../convex/_generated/dataModel';
import type { InspectedMemory } from '../../convex/inspector';
import { gameDate } from '../../data/calendar.ts';
import { RECENCY_DECAY_PER_GAME_HOUR } from '../../convex/agent/memoryStream.ts';
import { REFLECTION_THRESHOLD } from '../../convex/agent/reflectionPrompts.ts';
import { ServerGame } from '../hooks/serverGame.ts';

// The inspector: a look inside one agent's head, following Park et al.'s architecture.
// Today's plan, what they're thinking right now, their memory stream with the scores that
// decide what they recall, and the reflection trees they've built from it.

const TYPE_LABEL: Record<string, { glyph: string; label: string; tone: string }> = {
  observation: { glyph: '👁', label: 'saw or did', tone: 'text-sepia' },
  conversation: { glyph: '💬', label: 'conversation', tone: 'text-ember-deep' },
  reflection: { glyph: '✦', label: 'reflection', tone: 'text-moss-deep' },
  plan: { glyph: '🗓', label: 'plan', tone: 'text-ink' },
  relationship: { glyph: '♥', label: 'relationship', tone: 'text-rust' },
};

function ago(ms: number, hourMs: number) {
  const hours = Math.max(0, Math.round(ms / hourMs));
  if (hours < 1) return 'just now';
  if (hours < 24) return `${hours}h ago`;
  const days = Math.round(hours / 24);
  return `${days}d ago`;
}

/** Ten pips for importance, filled from the left. */
function Pips({ value }: { value: number }) {
  return (
    <span className="inline-flex gap-[2px]" title={`Importance ${value}/10`} aria-label={`importance ${value} of 10`}>
      {Array.from({ length: 10 }, (_, i) => (
        <span key={i} className={clsx('inline-block h-[6px] w-[4px]', i < value ? 'bg-ember' : 'bg-rule')} />
      ))}
    </span>
  );
}

/** A tiny labelled bar for one retrieval factor (0..1). */
function Factor({ label, value, tone }: { label: string; value: number; tone: string }) {
  return (
    <span className="flex items-center gap-1" title={`${label} ${value.toFixed(2)}`}>
      <span className="w-3 text-[16px] text-sepia">{label[0]}</span>
      <span className="meter !h-[6px] w-10">
        <span className={tone} style={{ width: `${Math.round(value * 100)}%` }} />
      </span>
    </span>
  );
}

function MemoryRow({ m, now, hourMs }: { m: InspectedMemory; now: number; hourMs: number }) {
  const type = TYPE_LABEL[m.type] ?? TYPE_LABEL.observation;
  const recency = RECENCY_DECAY_PER_GAME_HOUR ** Math.max(0, (now - m.lastAccess) / hourMs);
  return (
    <li className="flex gap-2 py-1">
      <span aria-hidden className={clsx('w-5 shrink-0 text-center', type.tone)} title={type.label}>
        {type.glyph}
      </span>
      <span className="min-w-0 flex-1">
        <span className="block text-[18px] leading-snug text-ink">{m.description}</span>
        <span className="mt-0.5 flex flex-wrap items-center gap-x-3 text-[16px] text-sepia">
          <span>{ago(now - m.createdAt, hourMs)}</span>
          <Pips value={m.importance} />
          <Factor label="Recency" value={recency} tone="bg-moss" />
          {!m.embedded && <span title="Not embedded yet, so it can't be found by meaning">· unindexed</span>}
        </span>
      </span>
    </li>
  );
}

/** A reflection and the memories it rests on, unfolding into earlier reflections. */
function ReflectionNode({
  m,
  evidence,
  depth = 0,
}: {
  m: InspectedMemory;
  evidence: Record<string, InspectedMemory>;
  depth?: number;
}) {
  const support = (m.evidence ?? []).map((id) => evidence[id]).filter(Boolean);
  return (
    <li>
      <details className="group" open={depth === 0 ? undefined : true}>
        <summary className="flex cursor-pointer list-none gap-2 py-1 text-[18px] leading-snug text-ink">
          <span aria-hidden className="w-5 shrink-0 text-center text-moss-deep">
            ✦
          </span>
          <span className="flex-1">
            {m.description}
            <span className="ml-2 whitespace-nowrap text-[16px] text-sepia">
              <Pips value={m.importance} /> · {support.length} source{support.length === 1 ? '' : 's'}
              <span className="ml-1 group-open:hidden">▸</span>
              <span className="ml-1 hidden group-open:inline">▾</span>
            </span>
          </span>
        </summary>
        {support.length > 0 && (
          <ul className="ml-[9px] border-l-2 border-dotted border-sepia/60 pl-3">
            {support.map((s) =>
              s.type === 'reflection' && depth < 1 ? (
                <ReflectionNode key={s.id} m={s} evidence={evidence} depth={depth + 1} />
              ) : (
                <li key={s.id} className="flex gap-2 py-0.5 text-[16px] leading-snug text-ink/80">
                  <span aria-hidden className={clsx('w-5 shrink-0 text-center', (TYPE_LABEL[s.type] ?? TYPE_LABEL.observation).tone)}>
                    {(TYPE_LABEL[s.type] ?? TYPE_LABEL.observation).glyph}
                  </span>
                  <span>{s.description}</span>
                </li>
              ),
            )}
          </ul>
        )}
      </details>
    </li>
  );
}

function Heading({ children, aside }: { children: React.ReactNode; aside?: React.ReactNode }) {
  return (
    <div className="flex items-baseline justify-between">
      <h3 className="eyebrow text-sepia">{children}</h3>
      {aside !== undefined && <span className="text-[16px] text-sepia tabular-nums">{aside}</span>}
    </div>
  );
}

export default function MindPanel({
  worldId,
  game,
  playerId,
}: {
  worldId: Id<'worlds'>;
  game: ServerGame;
  playerId: string;
}) {
  const mind = useQuery(api.inspector.mind, { worldId, playerId });
  const search = useAction(api.inspector.searchMind);
  const [query, setQuery] = useState('');
  const [results, setResults] = useState<
    Array<InspectedMemory & { scores: { recency: number; importance: number; relevance: number; score: number } }>
  >();
  const [searching, setSearching] = useState(false);
  const [searchError, setSearchError] = useState<string>();

  if (mind === undefined) return <p className="text-[18px] text-sepia">Reading their mind…</p>;
  if (mind === null) return null;

  const now = Date.now();
  const hourMs = mind.dayLengthMs / 24;
  const today = gameDate(game.world.civ.clock(now), now);
  const plan = mind.plan && mind.plan.day === today.day ? mind.plan : undefined;
  const current = plan?.blocks.find((b) => today.hour >= b.from && today.hour < b.to);
  const book = mind.bookkeeping;
  const toReflect = Math.min(1, book.importanceSinceReflection / REFLECTION_THRESHOLD);

  const onSearch = async (e: FormEvent) => {
    e.preventDefault();
    if (query.trim().length < 2) return;
    setSearching(true);
    setSearchError(undefined);
    try {
      setResults(await search({ worldId, playerId, query }));
    } catch (err: any) {
      setSearchError('Their memory is out of reach right now (is the embedding model running?).');
    } finally {
      setSearching(false);
    }
  };

  return (
    <div className="space-y-5">
      {/* Right now */}
      {mind.thought && (
        <section>
          <Heading aside={ago(now - mind.thought.time, hourMs)}>Thinking</Heading>
          <blockquote className="card mt-1.5 text-[20px] leading-snug text-ink">
            “{mind.thought.thought}”
            <div className="mt-1 text-[16px] text-sepia">then: {mind.thought.action}</div>
          </blockquote>
        </section>
      )}

      {/* Today's plan */}
      <section>
        <Heading aside={plan?.reason ? 're-planned' : plan ? `day ${plan.day}` : undefined}>Today's plan</Heading>
        {plan ? (
          <div className="mt-1.5">
            <p className="text-[18px] leading-snug text-ink">{plan.summary}</p>
            {plan.reason && <p className="mt-0.5 text-[16px] text-rust">Changed after: {plan.reason}</p>}
            <ol className="mt-2 space-y-1">
              {plan.blocks.map((b) => {
                const isNow = b === current;
                const done = today.hour >= b.to;
                return (
                  <li
                    key={`${b.from}-${b.to}`}
                    className={clsx(
                      'flex gap-3 px-2 py-0.5 text-[18px]',
                      isNow ? 'bg-ember/20 ring-2 ring-ember' : done ? 'text-sepia line-through decoration-sepia/50' : 'text-ink',
                    )}
                  >
                    <span className="w-[72px] shrink-0 tabular-nums text-sepia">
                      {String(b.from).padStart(2, '0')}–{String(b.to).padStart(2, '0')}h
                    </span>
                    <span className="flex-1">{b.activity}</span>
                    {isNow && <span className="text-[16px] text-ember-deep">now</span>}
                  </li>
                );
              })}
            </ol>
          </div>
        ) : (
          <p className="mt-1.5 text-[18px] text-sepia">No plan yet today; they'll make one when they're next free.</p>
        )}
      </section>

      {/* Reflection progress */}
      <section>
        <Heading aside={`${book.importanceSinceReflection} / ${REFLECTION_THRESHOLD}`}>Next reflection</Heading>
        <div className="meter mt-1.5" role="meter" aria-valuenow={book.importanceSinceReflection} aria-valuemax={REFLECTION_THRESHOLD}>
          <span className="bg-moss" style={{ width: `${toReflect * 100}%` }} />
        </div>
        <p className="mt-1 text-[16px] text-sepia">
          Each memory adds its importance; at {REFLECTION_THRESHOLD} they step back and reflect.
          {book.reactPending ? ' Something important just happened: they may rethink today.' : ''}
          {` Knows ${book.placesKnown} places.`}
        </p>
      </section>

      {/* Ask their memory */}
      <section>
        <Heading>Ask their memory</Heading>
        <form onSubmit={onSearch} className="mt-1.5 flex gap-2">
          <input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            maxLength={200}
            placeholder="e.g. fire, Pete, winter food"
            aria-label="Search their memories"
            className="min-w-0 flex-1 bg-parchment px-2 py-1 text-[18px] text-ink placeholder:text-sepia/70"
            style={{ boxShadow: '0 0 0 2px #2b1a10, inset 2px 2px 0 0 #c9a96a' }}
          />
          <button type="submit" className="btn-page" disabled={searching}>
            {searching ? '…' : 'Recall'}
          </button>
        </form>
        {searchError && <p className="mt-1 text-[16px] text-rust">{searchError}</p>}
        {results && (
          <ol className="mt-2 space-y-1.5">
            {results.length === 0 && <li className="text-[18px] text-sepia">Nothing comes to mind.</li>}
            {results.map((r, i) => (
              <li key={r.id} className="card !p-2">
                <div className="flex gap-2 text-[18px] leading-snug text-ink">
                  <span className="w-5 shrink-0 text-center text-sepia tabular-nums">{i + 1}</span>
                  <span>{r.description}</span>
                </div>
                <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 pl-7">
                  <Factor label="Recency" value={r.scores.recency} tone="bg-moss" />
                  <Factor label="Importance" value={r.scores.importance} tone="bg-ember" />
                  <Factor label="Relevance" value={r.scores.relevance} tone="bg-ochre" />
                  <span className="text-[16px] text-sepia tabular-nums">= {r.scores.score.toFixed(2)}</span>
                </div>
              </li>
            ))}
          </ol>
        )}
      </section>

      {/* Reflections */}
      <section>
        <Heading aside={mind.reflections.length || undefined}>Reflections</Heading>
        {mind.reflections.length === 0 ? (
          <p className="mt-1.5 text-[18px] text-sepia">None yet.</p>
        ) : (
          <ul className="mt-1.5">
            {mind.reflections.map((r) => (
              <ReflectionNode key={r.id} m={r} evidence={mind.evidence} />
            ))}
          </ul>
        )}
      </section>

      {/* Memory stream */}
      <section>
        <Heading aside={`${mind.memories.length} newest`}>Memory stream</Heading>
        <ul className="mt-1.5 divide-y divide-dotted divide-rule">
          {mind.memories.map((m) => (
            <MemoryRow key={m.id} m={m} now={now} hourMs={hourMs} />
          ))}
        </ul>
      </section>
    </div>
  );
}
