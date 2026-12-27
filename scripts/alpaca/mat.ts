/** The cutting mat that everything stands on, with a grid and rulers. */

import { text } from './letters.ts';
import { abs, clamp, max, min, rect, slab, type V } from './shapes.ts';

/** Half its side, its corners, its thickness, and how deep its lines are cut. */
export const T = 3.6;
const MAT = 81,
  CORNER = 12,
  LINE = 0.6;

const NAME = text('ALPACA SLICER', 6);
const NUMBERS = ['1', '2', '3', '4', '5', '6'].map((n) => text(n, 3.8));
/** The frame around the grid, and how far from the middle the numbers of the rulers and the name stand. */
const FRAME = 66.5,
  BAND = 72;

export function mat(p: V): number {
  const flat = rect(p[0], p[1], MAT, MAT, CORNER);
  // Rounded above, a small chamfer below against the elephant's foot.
  const body = max(slab(flat + 1, p[2], 1, T - 1) - 1, flat + max(0, 0.5 - p[2]));
  if (abs(p[2] - T) > 2.5 || flat > 1) return body;
  const [ax, ay] = [abs(p[0]), abs(p[1])];
  // The grid within its frame.
  const inner = rect(p[0], p[1], FRAME, FRAME, 3);
  let cut = abs(inner) - 0.65;
  if (inner < 2) {
    const gx = abs(p[0] - 10 * Math.round(p[0] / 10)),
      gy = abs(p[1] - 10 * Math.round(p[1] / 10));
    cut = min(cut, max(min(gx, gy) - 0.45, inner));
  }
  // Rulers along the four sides: a mark every 2.5 mm, longer at 5 and 10.
  const along = ax > ay ? p[1] : p[0],
    edge = MAT - max(ax, ay);
  let raised = 9;
  if (inner > -1) {
    const n = Math.round(along / 2.5),
      long = n % 4 === 0 ? 5 : n % 2 === 0 ? 3.7 : 2.4;
    if (abs(n) < 27)
      cut = min(cut, max(abs(along - n * 2.5) - 0.44, edge - 1.5 - long, 1.5 - edge));
    if (p[0] > ay) raised = NAME.at(p[1] - 4.5, BAND - p[0]) - 0.62;
    else {
      // Read from outside, from left to right.
      const [u, v] = ay > ax ? [p[1] > 0 ? -p[0] : p[0], BAND - ay] : [-p[1], BAND + p[0]];
      const i = clamp(Math.round((u + 60) / 20), 0, 5);
      raised = NUMBERS[i].at(u + 60 - i * 20 + 4.6, v) - 0.52;
    }
  }
  const top = max(body, min(-cut, p[2] - T + LINE));
  return min(top, max(raised, p[2] - T - 0.85, T - 1 - p[2]));
}
