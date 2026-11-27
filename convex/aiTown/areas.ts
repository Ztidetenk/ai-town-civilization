// The environment tree's middle level (Park et al. 2023, section 5.1): the world is split
// into named areas, and every object belongs to one. Areas are derived from the map rather
// than stored, so they cost nothing in world state: a 3x3 compass grid, with "the camp" for
// anything near a campfire.

import type { Point } from '../util/types';
import { distance } from '../util/geometry';

export const CAMP_RADIUS = 6;

const ROWS = ['north', '', 'south'];
const COLS = ['west', '', 'east'];

/** The compass area of a tile, e.g. "the north-west" or "the middle". */
export function compassArea(x: number, y: number, width: number, height: number) {
  const col = Math.min(2, Math.max(0, Math.floor((x / Math.max(1, width)) * 3)));
  const row = Math.min(2, Math.max(0, Math.floor((y / Math.max(1, height)) * 3)));
  const name = [ROWS[row], COLS[col]].filter(Boolean).join('-');
  return name ? `the ${name}` : 'the middle';
}

/** The area an object is in: the camp if it's near a campfire, else its compass area. */
export function areaOf(p: Point, width: number, height: number, campfires: Point[]) {
  if (campfires.some((c) => distance(c, p) <= CAMP_RADIUS)) return 'the camp';
  return compassArea(p.x, p.y, width, height);
}
