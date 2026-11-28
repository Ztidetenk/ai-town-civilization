import { useQuery } from 'convex/react';
import { api } from '../../convex/_generated/api';
import { Id } from '../../convex/_generated/dataModel';
import { dateFromDays, elapsedDays, formatTime, gameDate } from '../../data/calendar.ts';
import { ServerGame } from '../hooks/serverGame.ts';
import { CivEventDoc, describeEvent } from '../civ/civUi.ts';
import HistoryChart from './HistoryChart.tsx';

// The Chronicle page of the journal: how the band has changed day by day, and the record of
// what happened, newest first.
export default function Chronicle({ worldId, game }: { worldId: Id<'worlds'>; game: ServerGame }) {
  const events = useQuery(api.world.civEvents, { worldId }) as CivEventDoc[] | undefined;
  const history = useQuery(api.world.civHistory, { worldId });
  const names = (id: string) => game.playerDescriptions.get(id as any)?.name ?? id;
  const clock = game.world.civ.clock(Date.now());

  return (
    <div className="space-y-6">
      <section>
        <h2 className="page-title text-[16px]">The band over time</h2>
        <p className="text-[18px] text-sepia">One entry per day.</p>
        <div className="mt-3">
          {history === undefined ? <p className="text-[20px] text-sepia">Reading the record…</p> : <HistoryChart rows={history} />}
        </div>
      </section>

      <section>
        <h2 className="page-title text-[16px]">Chronicle</h2>
        {events === undefined ? (
          <p className="mt-2 text-[20px] text-sepia">Reading the record…</p>
        ) : events.length === 0 ? (
          <p className="mt-2 text-[22px] text-ink/80">
            Nothing worth writing down yet. The band is still finding its feet.
          </p>
        ) : (
          <ol className="relative mt-3 space-y-3 border-l border-rule pl-5">
            {events.map((e, i) => {
              const { icon, text } = describeEvent(e, names);
              const when = gameDate(clock, e.time);
              const major = e.kind === 'breakthrough' || e.kind === 'era' || e.kind === 'born' || e.kind === 'died' || e.kind === 'arrived';
              return (
                <li key={e._id} className="relative animate-rise" style={{ animationDelay: `${Math.min(i, 10) * 30}ms` }}>
                  <span
                    className={
                      'absolute -left-[27px] top-0.5 flex h-[18px] w-[18px] items-center justify-center rounded-full text-[16px] ' +
                      (major ? 'bg-ember/20 ring-1 ring-ember' : 'bg-vellum ring-1 ring-rule')
                    }
                    aria-hidden
                  >
                    {icon}
                  </span>
                  <p className={major ? 'text-[20px] font-bold text-ink' : 'text-[20px] text-ink'}>{text}</p>
                  <p className="text-[18px] text-sepia">
                    Day {when.day} · {formatTime(when)}
                    {e.time > Date.now() - 1000 * 60 ? ' · just now' : ''}
                  </p>
                </li>
              );
            })}
          </ol>
        )}
      </section>

      <p className="text-[18px] text-sepia/80">
        Founded {formatFounding(clock, game)}.
      </p>
    </div>
  );
}

function formatFounding(clock: ReturnType<ServerGame['world']['civ']['clock']>, game: ServerGame) {
  const days = Math.floor(elapsedDays(clock, Date.now()));
  const first = dateFromDays(0);
  return `on Day ${first.dayOfSeason} of ${first.season}, Year ${first.year}, ${days} ${days === 1 ? 'day' : 'days'} ago${
    game.world.civ.discovered.size > 0 ? `; ${game.world.civ.discovered.size} ideas discovered since` : ''
  }`;
}
