import { useEffect, useRef } from 'react';
import { useQuery } from 'convex/react';
import { toast } from 'react-toastify';
import { api } from '../../convex/_generated/api';
import { Id } from '../../convex/_generated/dataModel';
import { CivEventDoc, describeEvent } from '../civ/civUi.ts';
import { ServerGame } from './serverGame.ts';

// Pops a toast for each new breakthrough, era change, lesson, or knowledge broadcast.
// Events that already existed when the page loaded are not toasted.
const TOASTED_KINDS = new Set<CivEventDoc['kind']>(['breakthrough', 'era', 'taught', 'broadcast', 'born', 'died', 'arrived']);

export function useCivToasts(worldId: Id<'worlds'> | undefined, game: ServerGame | undefined) {
  const events = useQuery(api.world.civEvents, worldId ? { worldId } : 'skip') as
    | CivEventDoc[]
    | undefined;
  const seen = useRef<Set<string> | null>(null);
  useEffect(() => {
    if (!events || !game) return;
    if (seen.current === null) {
      seen.current = new Set(events.map((e) => e._id));
      return;
    }
    const names = (id: string) => game.playerDescriptions.get(id as any)?.name ?? id;
    // Oldest first, so toasts stack in the order things happened.
    for (const e of [...events].reverse()) {
      if (seen.current.has(e._id)) continue;
      seen.current.add(e._id);
      if (!TOASTED_KINDS.has(e.kind)) continue;
      const { icon, text } = describeEvent(e, names);
      toast(text, { icon: () => icon, autoClose: e.kind === 'era' ? 8000 : 5000 });
    }
  }, [events, game]);
}
