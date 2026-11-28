import clsx from 'clsx';
import { Id } from '../../convex/_generated/dataModel';
import { ERAS, ERA_IDS, EraId, TECH_IDS, eraIndex } from '../../data/techTree.ts';
import { ServerGame } from '../hooks/serverGame.ts';
import Button from './buttons/Button.tsx';
import InteractButton from './buttons/InteractButton.tsx';
import MusicButton from './buttons/MusicButton.tsx';
import FreezeButton from './FreezeButton.tsx';
import { GameClock } from './GameClock.tsx';
import { BookIcon, FlameMark, HelpIcon } from './ui/Icons.tsx';

// The frame across the top of the world: the name, the band's progress through the eras
// (which opens the Codex), the calendar, and the controls.

const SHORT: Record<EraId, string> = {
  foraging: 'Foraging',
  fire: 'Fire',
  tools: 'Tools',
  transport: 'Wheel',
  agriculture: 'Farming',
  metallurgy: 'Metal',
};
const NUMERALS = ['I', 'II', 'III', 'IV', 'V', 'VI'];

export default function TopBar({
  game,
  engineId,
  codexOpen,
  onToggleCodex,
  onHelp,
}: {
  game?: ServerGame;
  engineId?: Id<'engines'>;
  codexOpen: boolean;
  onToggleCodex: () => void;
  onHelp: () => void;
}) {
  return (
    <header className="relative z-20 flex h-16 shrink-0 items-center gap-4 border-b-4 border-ink bg-soot px-3 sm:px-5 shadow-[0_4px_0_0_#a0662f]">
      <div className="flex items-center gap-2.5 animate-rise">
        <FlameMark className="h-10 w-10 animate-flicker" />
        <div className="leading-none">
          <div className="wordmark text-[24px]">AI Town</div>
          <div className="eyebrow mt-1 text-ember-soft">Civilization</div>
        </div>
      </div>

      {game && (
        <EraTrack
          era={game.world.civ.era}
          discovered={game.world.civ.discovered.size}
          onClick={onToggleCodex}
          open={codexOpen}
        />
      )}

      <div className="ml-auto flex items-center gap-4 animate-rise [animation-delay:120ms]">
        {game && engineId && (
          <GameClock
            clock={game.world.civ.foundedAt === undefined ? undefined : game.world.civ.clock(Date.now())}
            population={game.world.players.size}
            engineId={engineId}
            fastForwardUntilDay={game.world.civ.fastForwardUntilDay}
            returnDayLengthMs={game.world.civ.fastForwardPrevDayLengthMs}
          />
        )}
        <div className="hidden sm:block h-8 w-px bg-char" />
        <nav className="flex items-center gap-1" aria-label="Controls">
          <Button
            icon={<BookIcon className="h-[18px] w-[18px]" />}
            onClick={onToggleCodex}
            pressed={codexOpen}
            title="The Codex: every idea and who knows it"
          >
            Codex
          </Button>
          <InteractButton />
          <MusicButton />
          <FreezeButton />
          <Button icon={<HelpIcon className="h-[18px] w-[18px]" />} onClick={onHelp}>
            Help
          </Button>
        </nav>
      </div>
    </header>
  );
}

function EraTrack({
  era,
  discovered,
  onClick,
  open,
}: {
  era: EraId;
  discovered: number;
  onClick: () => void;
  open: boolean;
}) {
  const current = eraIndex(era);
  return (
    <button
      type="button"
      onClick={onClick}
      aria-expanded={open}
      aria-label={`Era ${NUMERALS[current]}: ${ERAS[era].name}. ${discovered} of ${TECH_IDS.length} ideas discovered. Open the Codex.`}
      className="group hidden lg:flex min-w-0 flex-1 max-w-xl flex-col gap-1.5 px-3 py-1.5 text-left hover:bg-bark animate-rise [animation-delay:60ms]"
    >
      <div className="flex items-baseline gap-2">
        <span className="eyebrow shrink-0 whitespace-nowrap text-ember">Era {NUMERALS[current]}</span>
        <span className="truncate font-display text-[10px] text-bone">{ERAS[era].name}</span>
        <span className="ml-auto shrink-0 text-[18px] text-ash tabular-nums">
          {discovered}/{TECH_IDS.length} ideas
        </span>
      </div>
      <ol className="flex gap-1" aria-hidden>
        {ERA_IDS.map((id, i) => (
          <li key={id} className="flex-1">
            <div
              className={clsx(
                'h-2.5 ring-2 ring-ink',
                i < current && 'bg-ochre/80',
                i === current && 'bg-ember animate-blink',
                i > current && 'bg-char',
              )}
            />
            <div
              className={clsx(
                'mt-1 hidden truncate text-[16px] uppercase tracking-wider xl:block',
                i === current ? 'text-ember-soft' : i < current ? 'text-ash' : 'text-char group-hover:text-ash/60',
              )}
            >
              {SHORT[id]}
            </div>
          </li>
        ))}
      </ol>
    </button>
  );
}
