// Pixel icons, placed by hand on small grids and drawn with crisp edges so they match the
// world's sprites. In a grid, '#' is the current text color, '.' is empty, and any other
// letter is a fixed color from the palette below.

type P = { className?: string };

const PALETTE: Record<string, string> = {
  o: '#f07a22', // ember
  y: '#ffc061', // flame core
  r: '#a8460c', // deep ember
  w: '#8a5a2b', // wood
  d: '#5a3818', // dark wood
  s: '#8f8a80', // stone
  k: '#2b1a10', // outline
};

function Pixels({ rows, className }: { rows: string[]; className?: string }) {
  const h = rows.length;
  const w = rows[0].length;
  const rects: JSX.Element[] = [];
  rows.forEach((row, y) =>
    [...row].forEach((ch, x) => {
      if (ch === '.') return;
      rects.push(
        <rect key={`${x}-${y}`} x={x} y={y} width={1} height={1} fill={ch === '#' ? 'currentColor' : PALETTE[ch]} />,
      );
    }),
  );
  return (
    <svg
      viewBox={`0 0 ${w} ${h}`}
      className={className}
      shapeRendering="crispEdges"
      aria-hidden
      style={{ imageRendering: 'pixelated' }}
    >
      {rects}
    </svg>
  );
}

/** A pixel campfire: the town's mark. */
export function FlameMark({ className }: P) {
  return (
    <Pixels
      className={className}
      rows={[
        '......o.......',
        '.....oo.......',
        '.....ooo..o...',
        '....oyoo.oo...',
        '...ooyyooooo..',
        '...oyyyyyooo..',
        '..ooyyyyyyoo..',
        '..ooyyyyyyroo.',
        '..rooyyyyoor..',
        '...rrooooorr..',
        '.ks.wwwwww.sk.',
        'ksswdwwwwdwssk',
        '.kssssssssssk.',
        '..kkkkkkkkkk..',
      ]}
    />
  );
}

export function BookIcon({ className }: P) {
  return (
    <Pixels
      className={className}
      rows={['.........', '##.....##', '#.##.##.#', '#...#...#', '#.#.#.#.#', '#...#...#', '#.#.#.#.#', '##.###.##', '...#.#...']}
    />
  );
}

export function PeopleIcon({ className }: P) {
  return (
    <Pixels
      className={className}
      rows={['.##...##.', '#..#.#..#', '.##...##.', '.........', '####.####', '#..#.#..#', '#..#.#..#', '.........', '.........']}
    />
  );
}

export function ScrollIcon({ className }: P) {
  return (
    <Pixels
      className={className}
      rows={['.#######.', '#.......#', '.#.###.#.', '.#.....#.', '.#.###.#.', '.#.....#.', '.#.##..#.', '#.......#', '.#######.']}
    />
  );
}

export function SoundIcon({ on, className }: P & { on: boolean }) {
  return (
    <Pixels
      className={className}
      rows={
        on
          ? ['....#....', '...##..#.', '####.#..#', '#..#.#..#', '#..#..#.#', '#..#.#..#', '####.#..#', '...##..#.', '....#....']
          : ['....#....', '...##....', '####.#...', '#..#.#.#.', '#..#..#..', '#..#.#.#.', '####.#...', '...##....', '....#....']
      }
    />
  );
}

export function PauseIcon({ paused, className }: P & { paused: boolean }) {
  return paused ? (
    <Pixels
      className={className}
      rows={['.........', '.##......', '.####....', '.######..', '.#######.', '.######..', '.####....', '.##......', '.........']}
    />
  ) : (
    <Pixels
      className={className}
      rows={['.........', '.##...##.', '.##...##.', '.##...##.', '.##...##.', '.##...##.', '.##...##.', '.##...##.', '.........']}
    />
  );
}

export function HelpIcon({ className }: P) {
  return (
    <Pixels
      className={className}
      rows={['..#####..', '.##...##.', '.......##', '.....##..', '....##...', '....##...', '.........', '....##...', '....##...']}
    />
  );
}

export function JoinIcon({ joined, className }: P & { joined: boolean }) {
  return (
    <Pixels
      className={className}
      rows={
        joined
          ? ['..##.....', '.#..#....', '.#..#....', '..##.....', '.####.###', '#....#...', '#....#...', '######...', '.........']
          : ['..##.....', '.#..#....', '.#..#..#.', '..##..###', '.####..#.', '#....#...', '#....#...', '######...', '.........']
      }
    />
  );
}

export function CloseIcon({ className }: P) {
  return (
    <Pixels
      className={className}
      rows={['##.....##', '###...###', '.###.###.', '..#####..', '...###...', '..#####..', '.###.###.', '###...###', '##.....##']}
    />
  );
}

export function BackIcon({ className }: P) {
  return (
    <Pixels
      className={className}
      rows={['.....##..', '....##...', '...##....', '..##.....', '.##......', '..##.....', '...##....', '....##...', '.....##..']}
    />
  );
}
