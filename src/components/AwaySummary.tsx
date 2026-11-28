import { useEffect, useState } from 'react';
import { useQuery } from 'convex/react';
import { api } from '../../convex/_generated/api';
import { Id } from '../../convex/_generated/dataModel';
import { ServerGame } from '../hooks/serverGame.ts';
import { CivEventDoc, describeEvent } from '../civ/civUi.ts';
import { dateFromDays, formatDate } from '../../data/calendar.ts';

// "While you were away": after a skip ends, or when you come back after a while, a page
// listing what the band discovered, who arrived, was born or died, what was built and
// what was taught in the meantime.

// Coming back after this long counts as having been away.
const AWAY_AFTER_MS = 10 * 60_000;
// A finished skip is summarised if it ended at most this long ago.
const SKIP_RECENT_MS = 30 * 60_000;
const SEEN_EVERY_MS = 30_000;

type Window = { from: number; to: number; title: string; subtitle: string };

export default function AwaySummary({ worldId, game }: { worldId: Id<'worlds'>; game: ServerGame }) {
  const [shown, setShown] = useState<Window | null>(null);
  const seenKey = `aitown:lastSeen:${worldId}`;
  const skipKey = `aitown:skipSeen:${worldId}`;

  // Back after a while: summarise since the last visit.
  useEffect(() => {
    const last = Number(localStorage.getItem(seenKey) ?? 0);
    const now = Date.now();
    if (last && now - last > AWAY_AFTER_MS) {
      setShown({ from: last, to: now, title: 'While you were away', subtitle: 'Since your last visit' });
    }
    const mark = () => localStorage.setItem(seenKey, String(Date.now()));
    mark();
    const id = setInterval(mark, SEEN_EVERY_MS);
    window.addEventListener('beforeunload', mark);
    return () => {
      clearInterval(id);
      window.removeEventListener('beforeunload', mark);
    };
  }, [seenKey]);

  // A skip just finished: summarise the skipped days.
  const skip = game.world.civ.lastSkip;
  useEffect(() => {
    if (!skip || Date.now() - skip.toTime > SKIP_RECENT_MS) return;
    if (localStorage.getItem(skipKey) === String(skip.toTime)) return;
    const day = (d: number) => formatDate(dateFromDays(d)).replace(/, Year.*/, '');
    setShown({
      from: skip.fromTime,
      to: skip.toTime,
      title: 'While you were away',
      subtitle: `${day(skip.fromDay)} → ${day(skip.toDay)}`,
    });
  }, [skip?.toTime, skipKey]);

  const events = useQuery(
    api.world.civEventsBetween,
    shown ? { worldId, from: shown.from, to: shown.to } : 'skip',
  ) as CivEventDoc[] | undefined;

  if (!shown) return null;
  const close = () => {
    if (skip) localStorage.setItem(skipKey, String(skip.toTime));
    setShown(null);
  };
  const names = (id: string) => game.playerDescriptions.get(id as any)?.name ?? id;
  const pick = (...kinds: CivEventDoc['kind'][]) => (events ?? []).filter((e) => kinds.includes(e.kind));
  const sections: Array<{ title: string; items: CivEventDoc[]; limit: number }> = [
    { title: 'Discoveries', items: pick('breakthrough', 'era'), limit: 8 },
    { title: 'New faces', items: pick('born', 'arrived'), limit: 8 },
    { title: 'Lost', items: pick('died'), limit: 8 },
    { title: 'Built', items: pick('built', 'broadcast'), limit: 6 },
    { title: 'Lessons', items: pick('taught'), limit: 5 },
  ].filter((s) => s.items.length > 0);

  return (
    <div
      className="fixed inset-0 z-40 flex items-center justify-center bg-night/80 p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="away-title"
      onClick={close}
    >
      <div
        className="parchment w-full max-w-lg max-h-[80vh] overflow-y-auto scroll-page p-5 animate-rise"
        onClick={(e) => e.stopPropagation()}
      >
        <p className="eyebrow text-sepia">{shown.subtitle}</p>
        <h2 id="away-title" className="page-title mt-1 text-[16px]">
          {shown.title}
        </h2>
        <hr className="rule" />
        {events === undefined ? (
          <p className="text-[20px] text-sepia">Reading the record…</p>
        ) : sections.length === 0 ? (
          <p className="text-[22px] text-ink/80">Nothing worth writing down happened. The band kept busy.</p>
        ) : (
          <div className="space-y-4">
            {sections.map((s) => (
              <section key={s.title}>
                <h3 className="eyebrow text-ink">
                  {s.title} <span className="text-sepia tabular-nums">· {s.items.length}</span>
                </h3>
                <ul className="mt-1 space-y-0.5 text-[20px] leading-snug">
                  {s.items.slice(-s.limit).map((e) => {
                    const { icon, text } = describeEvent(e, names);
                    return (
                      <li key={e._id} className="flex gap-2">
                        <span aria-hidden>{icon}</span>
                        <span>{text}</span>
                      </li>
                    );
                  })}
                  {s.items.length > s.limit && (
                    <li className="text-sepia">…and {s.items.length - s.limit} more</li>
                  )}
                </ul>
              </section>
            ))}
          </div>
        )}
        <div className="mt-5 flex justify-end">
          <button type="button" className="btn-ember px-4 py-1 text-[20px]" onClick={close} autoFocus>
            Back to the band
          </button>
        </div>
      </div>
    </div>
  );
}
