/** Where a plane meets an object: the outlines of the cut face, and where connectors fit on it. */
import { invert, type Mat4, type Mesh, multiply } from '@alpaca/formats';
import { Body } from '@alpaca/live';
import { firstHit } from '../paint/surface.ts';
import { getMesh, matrixOf, partOnPlate, rotationBetween } from './meshes.ts';
import type { Item, Part, Vec3 } from './types.ts';

/** In bed coordinates. */
export interface Plane {
  point: Vec3;
  /** Of length 1; it points to the half that is called the upper one. */
  normal: Vec3;
}

/** From the plane's own coordinates, where its normal is the z axis, to the bed's. */
export const planeMatrix = ({ point, normal }: Plane): Mat4 =>
  matrixOf(point, rotationBetween([0, 0, 1], normal), [1, 1, 1]);

/** A point on the plane, in its own coordinates. */
export type Place = [number, number];

interface Face {
  part: Part;
  mesh: Mesh;
  /** From the plane's coordinates to the mesh's. */
  matrix: Mat4;
  /** Closed outlines in the plane's coordinates, with the solid on their left. */
  rings: Float64Array[];
}

export interface Section {
  solids: Face[];
  /** Of the parts that are holes. */
  holes: Face[];
}

const HERE = Float64Array.of(0);

export function sectionOf(item: Item, plane: Plane): Section {
  const back = invert(planeMatrix(plane));
  const faces = (type: Part['type']) =>
    item.parts
      .filter((p) => p.type === type)
      .map((part): Face => {
        const mesh = getMesh(part.mesh);
        const m = multiply(back, partOnPlate(item, part));
        const [rings] = new Body(mesh.positions, mesh.indices, m, HERE).block(0);
        return { part, mesh, matrix: invert(m), rings };
      });
  return { solids: faces('part'), holes: faces('negative') };
}

export const isCut = (section: Section): boolean => section.solids.some((f) => f.rings.length > 0);

function within({ rings }: Face, x: number, y: number): boolean {
  let turns = 0;
  for (const r of rings)
    for (let i = 0, j = r.length - 2; i < r.length; j = i, i += 2) {
      const up = r[i + 1] > y;
      if (r[j + 1] > y === up) continue;
      const side = (r[i] - r[j]) * (y - r[j + 1]) - (x - r[j]) * (r[i + 1] - r[j + 1]);
      if (up ? side > 0 : side < 0) turns += up ? 1 : -1;
    }
  return turns !== 0;
}

/** The solid part that is cut at a place, if there is one. */
export function partAt(section: Section, [x, y]: Place): Part | null {
  if (section.holes.some((f) => within(f, x, y))) return null;
  return section.solids.find((f) => within(f, x, y))?.part ?? null;
}

/** How far it is from a place of the plane to the surface of a part, straight up or down. */
function toSurface({ mesh, matrix: m }: Face, x: number, y: number, way: 1 | -1): number {
  const from = [0, 1, 2].map((i) => m[i] * x + m[i + 4] * y + m[i + 12]);
  const hit = firstHit(
    mesh,
    from,
    [8, 9, 10].map((i) => m[i] * way),
  );
  return hit?.far ?? Infinity;
}

/** How deep a hole of this radius can be before it comes out somewhere. */
export function depthAt(section: Section, [x, y]: Place, radius: number, way: 1 | -1): number {
  let least = Infinity;
  for (let k = 0; k <= 8 && least > 0; k++) {
    const r = k ? radius : 0;
    const px = x + Math.cos((k * Math.PI) / 4) * r;
    const py = y + Math.sin((k * Math.PI) / 4) * r;
    let deep = 0;
    if (partAt(section, [px, py])) {
      for (const f of section.solids)
        if (within(f, px, py)) deep = Math.max(deep, toSurface(f, px, py, way));
      for (const f of section.holes) deep = Math.min(deep, toSurface(f, px, py, way));
    }
    least = Math.min(least, deep);
  }
  return least;
}

/** A grid over the cut face. */
interface Room {
  x: number;
  y: number;
  step: number;
  width: number;
  /** How far each point is from the edge, 0 outside. */
  far: Float32Array;
}

const FINE = 240;

export function roomIn(section: Section): Room | null {
  let [x0, y0, x1, y1] = [Infinity, Infinity, -Infinity, -Infinity];
  for (const { rings } of section.solids)
    for (const r of rings)
      for (let i = 0; i < r.length; i += 2) {
        x0 = Math.min(x0, r[i]);
        x1 = Math.max(x1, r[i]);
        y0 = Math.min(y0, r[i + 1]);
        y1 = Math.max(y1, r[i + 1]);
      }
  if (!(x1 > x0 && y1 > y0)) return null;
  const step = Math.max(0.1, Math.max(x1 - x0, y1 - y0) / FINE);
  // With a border around it that is outside for sure.
  const width = Math.ceil((x1 - x0) / step - 1e-6) + 2;
  const height = Math.ceil((y1 - y0) / step - 1e-6) + 2;
  const x = (x0 + x1) / 2 - ((width - 1) / 2) * step;
  const y = (y0 + y1) / 2 - ((height - 1) / 2) * step;
  const solid = new Uint8Array(width * height);
  const fill = ({ rings }: Face, value: 0 | 1) => {
    const rows: Array<Array<[number, number]>> = Array.from({ length: height }, () => []);
    for (const r of rings)
      for (let i = 0, j = r.length - 2; i < r.length; j = i, i += 2) {
        const [ax, ay, bx, by] = [r[j], r[j + 1], r[i], r[i + 1]];
        const slope = (bx - ax) / (by - ay);
        const last = (Math.max(ay, by) - y) / step;
        for (let k = Math.ceil((Math.min(ay, by) - y) / step); k < last; k++)
          rows[k].push([ax + (y + k * step - ay) * slope, by > ay ? 1 : -1]);
      }
    rows.forEach((row, k) => {
      row.sort((a, b) => a[0] - b[0]);
      let turns = 0;
      for (let i = 0; i + 1 < row.length; i++) {
        turns += row[i][1];
        if (!turns) continue;
        const from = Math.ceil((row[i][0] - x) / step);
        const to = Math.floor((row[i + 1][0] - x) / step);
        if (to >= from) solid.fill(value, k * width + from, k * width + to + 1);
      }
    });
  };
  for (const f of section.solids) fill(f, 1);
  for (const f of section.holes) fill(f, 0);
  return { x, y, step, width, far: distances(solid, width, step) };
}

/** From each solid point of a grid to the nearest one that isn't; the border must not be solid. */
function distances(solid: Uint8Array, width: number, step: number): Float32Array {
  const height = solid.length / width;
  const up = new Float32Array(solid.length);
  for (let i = width; i < solid.length; i++) up[i] = solid[i] ? up[i - width] + 1 : 0;
  for (let i = solid.length - width - 1; i >= 0; i--) up[i] = Math.min(up[i], up[i + width] + 1);
  const out = new Float32Array(solid.length);
  // Each column of a row is the lowest point of a parabola; the lowest of them all counts.
  const best = new Int32Array(width);
  const from = new Float64Array(width + 1);
  for (let row = 0; row < height; row++) {
    const g = up.subarray(row * width, (row + 1) * width);
    let n = 0;
    from[0] = -Infinity;
    for (let q = 1; q < width; q++) {
      const cross = (p: number) => (q * q + g[q] ** 2 - p * p - g[p] ** 2) / (2 * (q - p));
      while (n >= 0 && cross(best[n]) <= from[n]) n--;
      from[n + 1] = n < 0 ? -Infinity : cross(best[n]);
      best[++n] = q;
    }
    from[n + 1] = Infinity;
    for (let q = 0, k = 0; q < width; q++) {
      while (from[k + 1] < q) k++;
      if (!g[q]) continue;
      out[row * width + q] = (Math.hypot(q - best[k], g[best[k]]) - 0.5) * step;
    }
  }
  return out;
}

export type ConnectorType = 'pin' | 'peg' | 'snap';

export interface Wish {
  /** Pins go into both halves; pegs and snaps stick out of the lower one. */
  type: ConnectorType;
  /** What is left out is chosen to fit. */
  radius?: number;
  depth?: number;
  count?: number;
  places?: Place[];
}

export interface Fit {
  radius: number;
  /** In each half. */
  depth: number;
  places: Place[];
}

/** A place and how deep a connector can go there. */
interface Spot {
  at: Place;
  free: number;
}

/** What has to be left between a hole and the surface behind it. */
const FLOOR = 1;
const SHALLOW = 2;
const RADII = [4, 3.5, 3, 2.5, 2, 1.75, 1.5, 1.25, 1];
/** More than two connectors only when they are this far from each other. */
const APART = 30;

const usualDepth = (radius: number) => Math.min(8, Math.max(3, radius * 2));
const half = (v: number) => Math.floor(v * 2 + 1e-6) / 2;

/** As many of the wished connectors as fit into the cut face; null when none does. */
export function connectorsFor(section: Section, wish: Wish): Fit | null {
  const room = roomIn(section);
  if (!room) return null;
  const widest = room.far.reduce((a, b) => Math.max(a, b), 0);
  // Thin walls need every bit of it.
  const most = Math.max(1, Math.min(1.5, widest / 2 + 0.1), widest * 0.3 + 0.05);
  const deep = (at: Place, radius: number) => {
    const below = depthAt(section, at, radius, -1) - FLOOR;
    const above = depthAt(section, at, radius, 1) - FLOOR;
    return wish.type === 'pin' ? Math.min(above, below) : below >= 0 ? above : 0;
  };
  let best: Fit | null = null;
  const goal = wish.places?.length ?? wish.count ?? 2;
  for (const least of wish.places ? [SHALLOW] : [Infinity, SHALLOW])
    for (const radius of wish.radius ? [wish.radius] : RADII.filter((r) => r <= most)) {
      const wanted = wish.depth ?? usualDepth(radius);
      const free = (at: Place) => {
        const depth = deep(at, radius);
        return depth >= Math.min(least, wanted) ? depth : 0;
      };
      const spots = wish.places
        ? wish.places
            .filter((at) => farAt(room, at) >= radius + 0.4)
            .map((at): Spot => ({ at, free: free(at) }))
            .filter((s) => s.free > 0)
        : spread(room, radius, wish.count, free);
      if (spots.length <= (best?.places.length ?? 0)) continue;
      // All go equally deep, so that every pin fits everywhere.
      const depth = Math.min(wanted, ...spots.map((s) => s.free));
      best = { radius, depth: depth < 1 ? depth : half(depth), places: spots.map((s) => s.at) };
      if (spots.length >= goal) return best;
    }
  return best;
}

function farAt({ x, y, step, width, far }: Room, at: Place): number {
  const i = Math.round((at[0] - x) / step);
  const j = Math.round((at[1] - y) / step);
  return i >= 0 && i < width && j >= 0 ? (far[j * width + i] ?? 0) : 0;
}

/** Spots far from each other and not too near to the edge. */
function spread(
  { x, y, step, width, far }: Room,
  radius: number,
  count: number | undefined,
  free: (at: Place) => number,
): Spot[] {
  const inner = radius + Math.max(0.8, radius / 2);
  const cells: Place[] = [];
  const wide: number[] = [];
  let [mx, my] = [0, 0];
  far.forEach((d, i) => {
    if (d < inner) return;
    const at: Place = [x + (i % width) * step, y + Math.floor(i / width) * step];
    cells.push(at);
    wide.push(d);
    mx += at[0];
    my += at[1];
  });
  mx /= cells.length;
  my /= cells.length;
  // The outside is better than the middle, and when it is all the same, left and right.
  const liked = cells.map(([a, b]) => Math.hypot(a - mx, b - my) * 0.3 + Math.abs(a - mx) * 0.02);
  const apart = new Float64Array(cells.length).fill(1e6);
  const spots: Spot[] = [];
  let last = 0;
  for (let tries = 0; tries < 200 && spots.length < (count ?? 4); tries++) {
    let k = -1;
    for (let n = 0; n < cells.length; n++)
      if (apart[n] >= 0 && (k < 0 || apart[n] + liked[n] > apart[k] + liked[k] + 1e-6)) k = n;
    if (k < 0) break;
    const gap = apart[k];
    if (gap < 3 * radius) break;
    if (!count && spots.length > 1 && (gap < APART || (spots.length > 2 && gap < last * 0.6)))
      break;
    const at = cells[k];
    const depth = free(at);
    const reach = Math.max(step, radius / 2);
    cells.forEach(([a, b], n) => {
      const d = Math.hypot(a - at[0], b - at[1]);
      if (depth) apart[n] = Math.min(apart[n], d);
      else if (d <= reach) apart[n] = -1;
    });
    if (!depth) continue;
    last = gap;
    spots.push({ at, free: depth });
  }
  if (spots.length !== 1) return spots;
  // One alone belongs in the middle, where there is much room.
  let [middle, best] = [spots[0].at, -Infinity];
  cells.forEach(([a, b], n) => {
    const value = wide[n] - Math.hypot(a - mx, b - my) * 0.1;
    if (value > best) [middle, best] = [[a, b], value];
  });
  const depth = free(middle);
  return depth ? [{ at: middle, free: depth }] : spots;
}
