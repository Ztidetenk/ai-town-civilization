import { useQuery } from 'convex/react';
import { api } from '../../convex/_generated/api';
import { Id } from '../../convex/_generated/dataModel';
import { ServerGame } from '../hooks/serverGame.ts';
import { CivEventDoc, describeEvent } from '../civ/civUi.ts';

// The latest line of the chronicle, set into the bottom of the map like a caption. It slides
// in whenever something new happens and fades back once it's old news.
export default function ChronicleTicker({ worldId, game }: { worldId: Id<'worlds'>; game: ServerGame }) {
  const events = useQuery(api.world.civEvents, { worldId }) as CivEventDoc[] | undefined;
  const latest = events?.[0];
  if (!latest) return null;
  const names = (id: string) => game.playerDescriptions.get(id as any)?.name ?? id;
  const { icon, text } = describeEvent(latest, names);
  const fresh = Date.now() - latest._creationTime < 60_000;
  return (
    <div className="pointer-events-none absolute inset-x-0 bottom-4 flex justify-center px-4">
      <div
        key={latest._id}
        role="status"
        aria-live="polite"
        className={
          'panel-dark flex max-w-[90%] items-center gap-3 rounded-full px-4 py-2 animate-slidein transition-opacity duration-1000 ' +
          (fresh ? 'opacity-100' : 'opacity-70')
        }
      >
        <span aria-hidden className="text-[16px]">
          {icon}
        </span>
        <span className="truncate text-[15.5px] text-bone">{text}</span>
      </div>
    </div>
  );
}
