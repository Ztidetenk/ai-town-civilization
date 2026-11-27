import clsx from 'clsx';
import { characters } from '../../../data/characters.ts';

// A person's portrait: their front-facing frame cropped straight from the game's sprite
// sheet, scaled up with crisp pixels.
const SHEET_W = 384;
const SHEET_H = 256;

export function Avatar({
  character,
  size = 40,
  className,
  ring,
}: {
  character?: string;
  size?: number;
  className?: string;
  // e.g. an ember ring for the selected person.
  ring?: boolean;
}) {
  const def = characters.find((c) => c.name === character);
  const frame = def?.spritesheetData.frames.down?.frame;
  const scale = size / 32;
  return (
    <span
      className={clsx(
        'relative inline-block shrink-0 overflow-hidden rounded-full bg-vellum',
        ring ? 'ring-2 ring-ember ring-offset-2 ring-offset-parchment' : 'ring-1 ring-ink/20',
        className,
      )}
      style={{ width: size, height: size }}
      aria-hidden
    >
      {def && frame && (
        <span
          className="absolute inset-0"
          style={{
            backgroundImage: `url(${def.textureUrl})`,
            backgroundSize: `${SHEET_W * scale}px ${SHEET_H * scale}px`,
            backgroundPosition: `${-frame.x * scale}px ${-frame.y * scale + size * 0.08}px`,
            imageRendering: 'pixelated',
          }}
        />
      )}
    </span>
  );
}
