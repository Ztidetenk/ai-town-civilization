import { useEffect, useRef, useState } from 'react';
import clsx from 'clsx';
import PixiGame from './PixiGame.tsx';

import { useElementSize } from 'usehooks-ts';
import { Stage } from '@pixi/react';
import { ConvexProvider, useConvex, useQuery } from 'convex/react';
import PlayerDetails from './PlayerDetails.tsx';
import { api } from '../../convex/_generated/api';
import { useWorldHeartbeat } from '../hooks/useWorldHeartbeat.ts';
import { useHistoricalTime } from '../hooks/useHistoricalTime.ts';
import { DebugTimeManager } from './DebugTimeManager.tsx';
import { GameId } from '../../convex/aiTown/ids.ts';
import { useServerGame } from '../hooks/serverGame.ts';
import { useCivToasts } from '../hooks/useCivToasts.ts';
import TopBar from './TopBar.tsx';
import Codex from './Codex.tsx';
import AwaySummary from './AwaySummary.tsx';
import Chronicle from './Chronicle.tsx';
import Roster from './Roster.tsx';
import ChronicleTicker from './ChronicleTicker.tsx';
import { FlameMark, PeopleIcon, ScrollIcon } from './ui/Icons.tsx';

export const SHOW_DEBUG_UI = !!import.meta.env.VITE_SHOW_DEBUG_UI;

type JournalTab = 'people' | 'chronicle';

// The whole screen: the top bar, the world on its firelit stage, and the field journal.
export default function Game({ onHelp }: { onHelp: () => void }) {
  const convex = useConvex();
  const [selectedElement, setSelectedElement] = useState<{
    kind: 'player';
    id: GameId<'players'>;
  }>();
  const [tab, setTab] = useState<JournalTab>('people');
  const [codexOpen, setCodexOpen] = useState(false);
  const [gameWrapperRef, { width, height }] = useElementSize();

  const worldStatus = useQuery(api.world.defaultWorldStatus);
  const worldId = worldStatus?.worldId;
  const engineId = worldStatus?.engineId;

  const game = useServerGame(worldId);
  const humanToken = useQuery(api.world.userStatus, worldId ? { worldId } : 'skip');

  // Send a periodic heartbeat to our world to keep it alive.
  useWorldHeartbeat();

  const worldState = useQuery(api.world.worldState, worldId ? { worldId } : 'skip');
  const { historicalTime, timeManager } = useHistoricalTime(worldState?.engine);

  const scrollViewRef = useRef<HTMLDivElement>(null);
  useCivToasts(worldId, game);
  // Each journal tab opens at its top, not at the previous tab's scroll position.
  useEffect(() => {
    scrollViewRef.current?.scrollTo({ top: 0 });
  }, [tab]);

  const select: typeof setSelectedElement = (element) => {
    setSelectedElement(element);
    if (element) setTab('people');
  };

  // Your conversation partner's page opens automatically while you're talking.
  const humanPlayer = game && [...game.world.players.values()].find((p) => p.human && p.human === humanToken);
  const inHumanConversation = !!humanPlayer && !!game?.world.playerConversation(humanPlayer);
  const showPerson = !!selectedElement || inHumanConversation;

  return (
    <div className="flex h-full flex-col">
      {SHOW_DEBUG_UI && <DebugTimeManager timeManager={timeManager} width={200} height={100} />}
      <TopBar
        game={game}
        engineId={engineId}
        codexOpen={codexOpen}
        onToggleCodex={() => setCodexOpen((o) => !o)}
        onHelp={onHelp}
      />

      <main className="flex min-h-0 flex-1 flex-col lg:flex-row">
        {/* The world */}
        <section
          className="relative min-h-[55vh] flex-1 overflow-hidden bg-night lg:min-h-0"
          ref={gameWrapperRef}
          aria-label="The world"
        >
          {worldId && engineId && game ? (
            <>
              <div className="absolute inset-0">
                <Stage width={width} height={height} options={{ backgroundColor: 0x14100d }}>
                  {/* Re-propagate context because contexts are not shared between renderers.
https://github.com/michalochman/react-pixi-fiber/issues/145#issuecomment-531549215 */}
                  <ConvexProvider client={convex}>
                    <PixiGame
                      game={game}
                      worldId={worldId}
                      engineId={engineId}
                      width={width}
                      height={height}
                      historicalTime={historicalTime}
                      setSelectedElement={select}
                    />
                  </ConvexProvider>
                </Stage>
              </div>
              <div className="stage-vignette" />
              <p className="pointer-events-none absolute left-3 top-3 bg-night/[0.8] px-2 py-0.5 text-[18px] text-bone/[0.85] animate-rise [animation-delay:300ms]">
                Drag to look around · scroll to zoom · click someone to read about them
              </p>
              <ChronicleTicker worldId={worldId} game={game} />
            </>
          ) : (
            <Kindling />
          )}
        </section>

        {/* The field journal */}
        <aside
          className="parchment relative flex min-h-0 flex-col lg:w-[440px] lg:shrink-0 animate-rise [animation-delay:180ms]"
          aria-label="Field journal"
        >
          <nav className="flex shrink-0 gap-1 border-b border-rule/70 px-4 pt-3" role="tablist">
            <JournalTabButton
              active={tab === 'people'}
              onClick={() => setTab('people')}
              icon={<PeopleIcon className="h-4 w-4" />}
            >
              {showPerson ? 'Person' : 'The band'}
            </JournalTabButton>
            <JournalTabButton
              active={tab === 'chronicle'}
              onClick={() => setTab('chronicle')}
              icon={<ScrollIcon className="h-4 w-4" />}
            >
              Chronicle
            </JournalTabButton>
          </nav>
          <div ref={scrollViewRef} className="scroll-page min-h-0 flex-1 overflow-y-auto px-5 py-5">
            {!worldId || !engineId || !game ? (
              <p className="font-note text-[22px] text-sepia">Opening the journal…</p>
            ) : tab === 'chronicle' ? (
              <Chronicle worldId={worldId} game={game} />
            ) : showPerson ? (
              <PlayerDetails
                worldId={worldId}
                engineId={engineId}
                game={game}
                playerId={selectedElement?.id}
                setSelectedElement={select}
                scrollViewRef={scrollViewRef}
              />
            ) : (
              <Roster
                game={game}
                humanToken={humanToken}
                onSelect={(id) => select({ kind: 'player', id })}
              />
            )}
          </div>
        </aside>
      </main>

      {/* What happened during a skip, or since the last visit. */}
      {game && worldId && <AwaySummary worldId={worldId} game={game} />}

      {/* The Codex opens over the whole workspace, like a book laid on the desk. */}
      {codexOpen && game && (
        <div className="fixed inset-x-0 bottom-0 top-16 z-30 bg-night/80">
          <Codex game={game} onClose={() => setCodexOpen(false)} />
        </div>
      )}
    </div>
  );
}

function JournalTabButton({
  active,
  onClick,
  icon,
  children,
}: {
  active: boolean;
  onClick: () => void;
  icon: React.ReactNode;
  children: React.ReactNode;
}) {
  return (
    <button
      type="button"
      role="tab"
      aria-selected={active}
      onClick={onClick}
      className={clsx(
        '-mb-px inline-flex items-center gap-1.5 rounded-t-md border-b-2 px-3 py-2 text-[20px] font-bold transition-colors',
        active ? 'border-ember text-ink' : 'border-transparent text-sepia hover:text-ink',
      )}
    >
      {icon}
      {children}
    </button>
  );
}

/** Shown while the world loads: a small fire catching. */
function Kindling() {
  return (
    <div className="absolute inset-0 flex flex-col items-center justify-center gap-3 text-ash">
      <FlameMark className="h-14 w-14 animate-flicker" />
      <p className="font-note text-[22px]">Kindling the fire…</p>
      <p className="max-w-xs text-center text-[18px] text-ash/70">
        If this takes long, check that the Convex backend is running (`npx convex dev`).
      </p>
    </div>
  );
}
