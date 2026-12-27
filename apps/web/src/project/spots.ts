/** Strong spots: places in an object that are filled more, so that it doesn't break there. */
import { invert, type Mat4, multiply } from '@alpaca/formats';
import type { Config } from '../engine/types.ts';
import { Canvas, nearest } from '../paint/brush.ts';
import { firstHit } from '../paint/surface.ts';
import { num } from '../settings/values.ts';
import { frameOf } from './frame.ts';
import { getMesh, itemBox, meshBox, partOnPlate, sizeOf } from './meshes.ts';
import { type Shape, shapeOf } from './shapes.ts';
import type { Item, Part, Vec3 } from './types.ts';

/**
 * All that is different in a strong spot. It has no more walls than the rest: with others the outer wall
 * would end at the spot and start again behind it. That shows, and it is where things break.
 */
const FILL = 'sparse_infill_density';
/** With less than this, in per cent, an area is there for something else. */
export const LEAST_FILL = 40;

/** How much of a spot is filled, in per cent. */
export const fillOf = (part: Part): number => Number.parseFloat(part.settings[FILL]) || 0;

export const filled = (percent: number): Record<string, string> => ({ [FILL]: `${percent}%` });

/** Clearly more than the rest of the object has, but with less filament than a solid spot. */
export const halfway = (rest: number): number =>
  Math.max(LEAST_FILL, Math.round((rest + (100 - rest) * 0.4) / 5) * 5);

export const isSpot = (part: Part): boolean =>
  part.type === 'modifier' &&
  Object.keys(part.settings).join() === FILL &&
  fillOf(part) >= LEAST_FILL &&
  !!shapeOf(getMesh(part.mesh));

export const spotsOf = (item: Item): Part[] => item.parts.filter(isSpot);

/** How far a spot goes across. */
export const acrossOf = (item: Item, spot: Part): number => Math.max(...frameOf(item, spot).size);

/** From end to end, for something as large as the object. */
export const spanOf = (item: Item): number => Math.hypot(...sizeOf(itemBox(item)));

/** How large the first spot of an object is. */
export const usualSize = (item: Item): number =>
  Math.round(Math.min(40, Math.max(6, spanOf(item) / 4)));

const turned = (m: Mat4, [x, y, z]: Vec3): Vec3 => [
  m[0] * x + m[4] * y + m[8] * z,
  m[1] * x + m[5] * y + m[9] * z,
  m[2] * x + m[6] * y + m[10] * z,
];
const moved = (m: Mat4, p: Vec3): Vec3 => turned(m, p).map((v, i) => v + m[12 + i]) as Vec3;

/** From the plate into a spot, which reaches from −1 to 1 there. */
export function intoSpot(item: Item, spot: Part): Mat4 {
  const { min, max } = meshBox(spot.mesh);
  const [w, d, h] = min.map((v, i) => (max[i] - v) / 2 || 1);
  const [x, y, z] = min.map((v, i) => (v + max[i]) / 2);
  return invert(
    multiply(partOnPlate(item, spot), [w, 0, 0, 0, 0, d, 0, 0, 0, 0, h, 0, x, y, z, 1]),
  );
}

/** How far out a point is in a body that reaches from −1 to 1: 0 in the middle, 1 on its surface. */
function outward(shape: Shape, [x, y, z]: Vec3): number {
  const round = Math.hypot(x, y);
  if (shape === 'sphere') return Math.hypot(round, z);
  if (shape === 'box') return Math.max(Math.abs(x), Math.abs(y), Math.abs(z));
  return Math.max(shape === 'cone' ? (round * 2) / Math.max(1 - z, 1e-3) : round, Math.abs(z));
}

/** The spot that a point is in; of several the one with its middle closest. */
export function spotAt(item: Item, point: Vec3): Part | null {
  let found: Part | null = null;
  let least = 1;
  for (const spot of spotsOf(item)) {
    const out = outward(shapeOf(getMesh(spot.mesh))!, moved(intoSpot(item, spot), point));
    if (out <= least) [found, least] = [spot, out];
  }
  return found;
}

interface Solid {
  part: Part;
  canvas: Canvas;
  /** From the plate to the mesh. */
  back: Mat4;
}
const bodies = new WeakMap<Item, Solid[]>();
function solids(item: Item): Solid[] {
  let found = bodies.get(item);
  if (!found) {
    found = item.parts
      .filter((p) => p.type === 'part')
      .map((part) => {
        const matrix = partOnPlate(item, part);
        return { part, canvas: new Canvas(getMesh(part.mesh), matrix), back: invert(matrix) };
      });
    bodies.set(item, found);
  }
  return found;
}

/** Where a way meets the surface of an object. */
export interface Surface {
  /** How long the way is until there. */
  far: number;
  point: Vec3;
  /** Where the surface looks. */
  normal: Vec3;
  /** Whether the way leads out there. */
  out: boolean;
  part: Part;
}

/** The first surface on the way from a point. */
export function firstOf(item: Item, from: Vec3, way: Vec3): Surface | null {
  let first: Surface | null = null;
  for (const { part, canvas, back } of solids(item)) {
    const hit = firstHit(canvas.mesh, moved(back, from), turned(back, way));
    if (!hit || (first && first.far <= hit.far)) continue;
    const point = from.map((v, i) => v + way[i] * hit.far) as Vec3;
    const normal = canvas.normal(hit.facet);
    const out = normal[0] * way[0] + normal[1] * way[1] + normal[2] * way[2] > 0;
    first = { far: hit.far, point, normal, out, part };
  }
  return first;
}

/** Where someone points at an object: a place on its surface, or a hole in it. */
export interface Place {
  /** On the surface; of a hole the middle of its opening. */
  point: Vec3;
  /** Where the surface looks there, or would without the hole. */
  out: Vec3;
  /** How thick the object is below, or beside the hole. */
  thick: number;
  /** How wide the hole is, if there is one. */
  hole?: number;
  /** How thick the object is around the hole, and which way. */
  wall?: { thick: number; out: Vec3 };
}

/** The place at a point on the surface, which looks `out`. */
export function placeOn(item: Item, point: Vec3, out: Vec3): Place {
  const skin = 0.01;
  const from = point.map((v, i) => v - out[i] * skin) as Vec3;
  const below = firstOf(item, from, out.map((v) => -v) as Vec3);
  return { point, out, thick: (below?.far ?? 0) + skin };
}

/**
 * Where the middle of a spot goes when someone points at a place: a little below the surface, for most of
 * the load is near it, but in the middle of what is thin.
 */
export function middleBelow({ point, out, thick }: Place, size: number): Vec3 {
  const depth = Math.min(thick / 2, size / 4);
  return point.map((v, i) => Math.round((v - out[i] * depth) * 100) / 100) as Vec3;
}

/** Whether a point is inside of an object. Looks a slanted way, which hardly ever meets an edge. */
export const isIn = (item: Item, point: Vec3): boolean =>
  !!firstOf(item, point, [0.531, 0.313, 0.787])?.out;

/** How far a point is from the object; 0 inside of it. */
export const distanceTo = (item: Item, point: Vec3): number =>
  isIn(item, point) ? 0 : Math.min(...solids(item).map(({ canvas }) => nearest(canvas, point).far));

/** Whether walls and closed layers leave nothing to fill where an object is only so thick. */
export function isFull(thickness: number, out: Vec3, config: Config): boolean {
  if (num(config[FILL]) >= 100) return true;
  const line = num(config.nozzle_diameter, 0, 0.4) * 1.08;
  const shell = (side: string) =>
    Math.max(
      num(config[`${side}_shell_layers`]) * num(config.layer_height),
      num(config[`${side}_shell_thickness`]),
    );
  const across = thickness / Math.max(1e-6, Math.hypot(out[0], out[1]));
  const upright = thickness / Math.max(1e-6, Math.abs(out[2]));
  return across < 2 * line * num(config.wall_loops) || upright < shell('top') + shell('bottom');
}
