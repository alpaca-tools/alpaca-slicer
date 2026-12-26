/** Areas belong to the body that they are set up in: where it goes, they go. */
import { boxOf, invert, type Mat4, multiply } from '@alpaca/formats';
import { frameOf, type Reframe, reframed } from './frame.ts';
import { getMesh, partOnPlate } from './meshes.ts';
import { isIn } from './spots.ts';
import type { Item, Part } from './types.ts';

const isBody = (part: Part) => part.type === 'part';

/** Bodies first, for an area only changes what comes before it. The first one stands for the object. */
export const inOrder = (parts: Part[]): Part[] => [
  ...parts.filter(isBody),
  ...parts.filter((p) => !isBody(p)),
];

/** The body with the middle of an area in it, or else the one that is closest to it. */
function homeOf(item: Item, area: Part, bodies: Part[]): Part {
  const { center } = frameOf(item, area);
  // Where bodies share a place, the later one is printed.
  const around = bodies.findLast((body) => isIn({ ...item, parts: [body] }, center));
  if (around) return around;
  const far = bodies.map((body) => {
    const { min, max } = boxOf(getMesh(body.mesh), partOnPlate(item, body));
    return Math.hypot(...center.map((v, i) => Math.max(min[i] - v, v - max[i], 0)));
  });
  return bodies[far.lastIndexOf(Math.min(...far))];
}

const homes = new WeakMap<Item, Map<Part, Part>>();

/** What is set up in a body: areas with other settings, holes, and places with or without supports. */
export function areasOf(item: Item, body: Part): Part[] {
  if (!isBody(body)) return [];
  const areas = item.parts.filter((p) => !isBody(p));
  const bodies = item.parts.filter(isBody);
  if (bodies.length === 1) return areas;
  let known = homes.get(item);
  if (!known) {
    known = new Map(areas.map((area) => [area, homeOf(item, area, bodies)]));
    homes.set(item, known);
  }
  return areas.filter((area) => known.get(area) === body);
}

/** The parts of an object after one of them went from one placement to another, but itself as it was. */
export function carried(item: Item, part: Part, from: Mat4, to: Mat4): Part[] {
  const along = from === to ? [] : areasOf(item, part);
  if (!along.length) return item.parts;
  const change = multiply(to, invert(from));
  return item.parts.map((p) =>
    along.includes(p) ? { ...p, matrix: multiply(change, p.matrix) } : p,
  );
}

/** The parts of an object after one of them was moved, resized or turned. */
export function reshaped(item: Item, part: Part, to: Reframe): Part[] {
  const next = reframed(item, part, to);
  return carried(item, part, part.matrix, next.matrix).map((p) => (p === part ? next : p));
}
