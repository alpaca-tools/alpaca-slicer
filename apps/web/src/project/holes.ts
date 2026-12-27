/** Holes in an object. Nothing can be filled in one, so who points into a hole means what is around it. */
import { frameOf } from './frame.ts';
import { itemBox, sizeOf } from './meshes.ts';
import { firstOf, middleBelow, type Place, placeOn, type Surface } from './spots.ts';
import type { Item, Vec3 } from './types.ts';

/** A line of sight. */
export interface Sight {
  from: Vec3;
  /** Of length 1. */
  way: Vec3;
  /** How far away something is in the way, or Infinity. */
  far: number;
}

/** What is around a point: the walls one after the other, as they turn around an axis. */
interface Ring {
  at: Vec3;
  axis: Vec3;
  walls: Array<Surface & { way: Vec3 }>;
}

/** So many ways to look around a point; the second half are the first ones the other way round. */
const WAYS = 16;
const HALF = WAYS / 2;
/** Millimetres. What is narrower is a gap, and nobody points into it. */
const NARROWEST = 1;
/** Millimetres to keep from a surface where a look starts. */
const SKIN = 0.01;
/** Millimetres between two looks beside a line of sight; further away from it there are more. */
const STEP = 0.3;

const ORIGIN: Vec3 = [0, 0, 0];
const dot = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const plus = (p: Vec3, way: Vec3, far = 1): Vec3 => [
  p[0] + way[0] * far,
  p[1] + way[1] * far,
  p[2] + way[2] * far,
];
const minus = (a: Vec3, b: Vec3) => plus(a, b, -1);
const back = (way: Vec3) => minus(ORIGIN, way);
const unit = (v: Vec3) => plus(ORIGIN, v, 1 / (Math.hypot(...v) || 1));
const cross = (a: Vec3, b: Vec3): Vec3 => [
  a[1] * b[2] - a[2] * b[1],
  a[2] * b[0] - a[0] * b[2],
  a[0] * b[1] - a[1] * b[0],
];

/** Two ways at right angles to an axis and to each other. */
function sidesOf(axis: Vec3): [Vec3, Vec3] {
  const u = unit(cross(axis, Math.abs(axis[2]) < 0.9 ? [0, 0, 1] : [1, 0, 0]));
  return [u, cross(axis, u)];
}

const median = (values: number[]) => values.toSorted((a, b) => a - b)[values.length >> 1];

/** Looks around a point. Null when it is open to a side, or in the object itself. */
function ringAt(item: Item, at: Vec3, axis: Vec3): Ring | null {
  const [u, v] = sidesOf(axis);
  const walls: Ring['walls'] = [];
  for (let k = 0; k < WAYS; k++) {
    // A little askew: the edges of a bore are at even angles, and a look may slip through one.
    const angle = ((k + 0.137) / WAYS) * 2 * Math.PI;
    const way = plus(plus(ORIGIN, u, Math.cos(angle)), v, Math.sin(angle));
    const wall = firstOf(item, at, way);
    if (!wall || wall.out) return null;
    walls.push({ ...wall, way });
  }
  return { at, axis, walls };
}

/** Which way a hole goes: that is what its walls turn around. */
function axisOf({ axis, walls }: Ring): Vec3 {
  const sum = walls.reduce(
    (sum, { normal }, k) => plus(sum, cross(normal, walls[(k + 1) % WAYS].normal)),
    ORIGIN,
  );
  // Between two flat walls nothing turns.
  const turn = dot(sum, axis);
  return Math.abs(turn) < 0.5 ? axis : unit(turn < 0 ? back(sum) : sum);
}

/**
 * Goes to the middle between the walls. In a round hole it is as far to one side as to the other in all
 * directions there. In a long one the short ways count, so it stays where it is along the hole.
 */
function centred(item: Item, ring: Ring): Ring {
  const [u, v] = sidesOf(ring.axis);
  for (let i = 0; i < 8; i++) {
    // Least squares for the step that would put a point into the middle of all lines through it.
    let [a, b, c, x, y] = [0, 0, 0, 0, 0];
    for (let k = 0; k < HALF; k++) {
      const { way, far } = ring.walls[k];
      const other = ring.walls[k + HALF].far;
      const weight = (far + other) ** -2;
      const [s, t, off] = [dot(way, u), dot(way, v), (far - other) / 2];
      a += weight * s * s;
      b += weight * s * t;
      c += weight * t * t;
      x += weight * s * off;
      y += weight * t * off;
    }
    const d = a * c - b * b;
    const by = plus(plus(ORIGIN, u, (x * c - y * b) / d), v, (y * a - x * b) / d);
    const next = ringAt(item, plus(ring.at, by), ring.axis);
    if (!next) break;
    ring = next;
    if (Math.hypot(...by) < 0.02) break;
  }
  return ring;
}

/** The hole that a point is in, if there is one along this axis. How wide it may be is as in `holeAt`. */
function holeAround(
  item: Item,
  at: Vec3,
  along: Vec3,
  widest: number,
  widestBore = widest,
): Place | null {
  let ring = ringAt(item, at, along);
  if (!ring) return null;
  for (let i = 0; i < 2; i++) ring = ringAt(item, at, axisOf(ring)) ?? ring;
  ring = centred(item, ring);
  const { at: middle, axis, walls } = ring;
  const across = walls.slice(0, HALF).map((w, k) => w.far + walls[k + HALF].far);
  const hole = Math.min(...across);
  const long = Math.max(...across);
  if (hole < NARROWEST || hole > Math.max(widest, widestBore)) return null;
  const around = walls.map(({ way, far }) => {
    const wall = plus(middle, way, far + SKIN);
    const thick = firstOf(item, wall, way)?.far ?? 0;
    // A little into it, for there may be a thread or a bevel at the wall.
    const inside = plus(wall, way, Math.min(thick / 2, hole / 4));
    const above = firstOf(item, inside, axis)?.far ?? 0;
    const below = firstOf(item, inside, back(axis))?.far ?? 0;
    return { thick, out: way, above, high: above + below };
  });
  const above = median(around.map((w) => w.above));
  const high = median(around.map((w) => w.high));
  const thick = median(around.map((w) => w.thick));
  const deep = above + (firstOf(item, middle, back(axis))?.far ?? Infinity);
  // Round, deeper than wide and with more than thin walls: clearly a bore.
  const bore = long < hole * 1.1 && deep >= hole && thick >= hole / 4;
  // One that doesn't go right through has a floor, and that may be meant. So it has to be no recess,
  // groove or box: at least half as deep as wide, and with more than thin walls as well.
  const open = deep >= high || (long <= widest && deep >= hole / 2 && thick >= hole / 4);
  if (!(bore && hole <= widestBore) && !(open && hole <= widest)) return null;
  return {
    point: plus(middle, axis, above),
    out: axis,
    thick: high,
    hole,
    wall: { thick, out: around.find((w) => w.thick === thick)!.out },
  };
}

/** What is seen beside a line of sight and before its end, the nearest first. Nothing if a side is open. */
function beside(item: Item, { from, way, far }: Sight, reach: number): Surface[] {
  const { min, max } = itemBox(item);
  const middle = min.map((v, i) => (v + max[i]) / 2) as Vec3;
  const aim = plus(from, way, Math.max(1, dot(minus(middle, from), way)));
  const [u, v] = sidesOf(way);
  const found: Surface[] = [];
  for (const side of [u, back(u), v, back(v)]) {
    const seen: Surface[] = [];
    let end = reach;
    for (let r = STEP; r <= end; r += Math.max(STEP, r / 8)) {
      const surface = firstOf(item, from, unit(minus(plus(aim, side, r), from)));
      if (!surface || surface.far > far) continue;
      // In a hinge there is another hole in front of the first one that shows up.
      if (!seen.length) end = Math.min(reach, r * 2);
      seen.push(surface);
    }
    if (!seen.length) return [];
    found.push(
      seen[0],
      seen.reduce((a, b) => (b.far < a.far ? b : a)),
    );
  }
  return found.sort((a, b) => a.far - b.far);
}

/**
 * The hole that someone looks into: as a place on the surface that would be there if it went on across the
 * hole. Null when they point at nothing or at the surface itself. It is no wider than `widest`, or than
 * `widestBore` where they see the inside of what is clearly a bore.
 */
export function holeAt(
  item: Item,
  sight: Sight,
  widest: number,
  widestBore = widest,
): Place | null {
  const { from, way, far } = sight;
  /** Whichever way the file has it, or the axis goes: this side is seen. */
  const facing = (v: Vec3) => (dot(v, way) > 0 ? back(v) : v);
  const axes = ({ normal, part }: Surface) => [normal, ...frameOf(item, part).sides].map(facing);

  // Seen through a hole is what lies behind it, or nothing. It is where the sight goes past the surfaces
  // that are beside it and in front.
  const reach = far < Infinity ? widest : Math.hypot(...sizeOf(itemBox(item)));
  for (const surface of beside(item, sight, reach)) {
    const inside = middleBelow(placeOn(item, surface.point, facing(surface.normal)), widest);
    for (const axis of axes(surface)) {
      const steep = dot(way, axis);
      if (steep > -0.1) continue;
      const at = plus(from, way, dot(minus(inside, from), axis) / steep);
      const hole = holeAround(item, at, axis, widest);
      if (hole) return hole;
    }
  }
  // Or its wall is seen, then it is halfway to the one across, or its floor.
  const seen = firstOf(item, from, way);
  if (!seen || seen.far > far + SKIN) return null;
  const out = facing(seen.normal);
  const room = firstOf(item, plus(seen.point, out, SKIN), out)?.far ?? Infinity;
  const at = plus(seen.point, out, room < widest ? room / 2 : SKIN * 10);
  for (const axis of axes(seen)) {
    const hole = holeAround(item, at, axis, widest, widestBore);
    if (hole) return hole;
  }
  return null;
}
