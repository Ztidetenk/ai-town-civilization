import { useState } from 'react';
import ReactModal from 'react-modal';
import { ToastContainer } from 'react-toastify';
import Game from './components/Game.tsx';
import { MAX_HUMAN_PLAYERS, MAX_POPULATION } from '../convex/constants.ts';
import { CloseIcon, FlameMark } from './components/ui/Icons.tsx';

export default function Home() {
  const [helpOpen, setHelpOpen] = useState(false);
  return (
    <div className="h-full">
      <Game onHelp={() => setHelpOpen(true)} />
      <HelpDialog open={helpOpen} onClose={() => setHelpOpen(false)} />
      <ToastContainer position="bottom-left" autoClose={5000} closeOnClick hideProgressBar={false} theme="light" />
    </div>
  );
}

function HelpDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  return (
    <ReactModal
      isOpen={open}
      onRequestClose={onClose}
      contentLabel="How to watch and play"
      ariaHideApp={false}
      className="parchment absolute left-1/2 top-1/2 max-h-[85vh] w-[min(640px,92vw)] -translate-x-1/2 -translate-y-1/2 overflow-y-auto rounded-lg p-7 outline-none scroll-page"
    >
      <div className="flex items-start gap-3">
        <FlameMark className="h-10 w-10 shrink-0" />
        <div>
          <div className="eyebrow text-sepia">How to watch and play</div>
          <h1 className="page-title text-[30px] leading-tight">AI Town</h1>
        </div>
        <button className="btn-page ml-auto" onClick={onClose} aria-label="Close">
          <CloseIcon className="h-4 w-4" />
        </button>
      </div>
      <p className="mt-4 text-[17px] leading-snug text-ink/[0.85]">
        A small band of early humans starts with nothing. They gather, reason about cause and
        effect, invent, build, trade, teach one another, raise children and grow old, working
        their way from foraging to metallurgy.
      </p>
      <hr className="rule" />
      <div className="space-y-4 text-[15px] leading-relaxed text-ink">
        <section>
          <h2 className="page-title text-[19px]">Watching</h2>
          <p>
            Drag the map to look around and scroll to zoom. Click anyone, on the map or in{' '}
            <b>The band</b>, to read their page: how they're faring, what they carry, what they
            understand, and what they're thinking. The <b>Chronicle</b> keeps the record, and the{' '}
            <b>Codex</b> (or the era track at the top) shows every idea and who holds it.
          </p>
        </section>
        <section>
          <h2 className="page-title text-[19px]">Time</h2>
          <p>
            The clock in the top bar runs the band's calendar: seasons matter (little regrows in
            winter), and night falls over the map. Change how long a day lasts to speed things up.
          </p>
        </section>
        <section>
          <h2 className="page-title text-[19px]">Joining in</h2>
          <p>
            Press <b>Join</b> and you appear on the map. Click the ground to walk. Your page shows{' '}
            <b>What will you do?</b>: gather, research, craft, build and eat like everyone else.
            To talk, open someone's page and start a conversation; you can give them shells while
            you talk. Up to {MAX_HUMAN_PLAYERS} people can join at once, and you're removed after
            five idle minutes.
          </p>
        </section>
        <section>
          <h2 className="page-title text-[19px]">The band</h2>
          <p>
            Well-fed adults who spend time together near a burning fire may have children, up to{' '}
            {MAX_POPULATION} people. Ideas pass on through teaching and long conversations; what
            nobody was taught dies with its inventor.
          </p>
        </section>
        <p className="text-[13px] text-sepia">Press M to play or mute the music.</p>
      </div>
    </ReactModal>
  );
}
