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
  /** From the mesh's coordinates to the plane's, and back. */
  matrix: Mat4;
  back: Mat4;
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
        return { part, mesh, matrix: m, back: invert(m), rings };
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
function toSurface({ mesh, back: m }: Face, x: number, y: number, way: 1 | -1): number {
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
interface Grid {
  x: number;
  y: number;
  step: number;
  width: number;
  height: number;
}

interface Room extends Grid {
  /** How far each point is from the edge, 0 outside. */
  far: Float32Array;
}

/** Finds the points of a grid inside of a face, as runs in its rows. */
function cover(
  { rings }: Face,
  { x, y, step, width, height }: Grid,
  run: (from: number, end: number) => void,
) {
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
      if (to >= from) run(k * width + from, k * width + to + 1);
    }
  });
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
  const grid: Grid = { x, y, step, width, height };
  const solid = new Uint8Array(width * height);
  for (const f of section.solids) cover(f, grid, (from, end) => solid.fill(1, from, end));
  for (const f of section.holes) cover(f, grid, (from, end) => solid.fill(0, from, end));
  return { ...grid, far: distances(solid, width, step) };
}

/** From each point of a grid to the nearest surface of a part, straight up and down. */
function surfaces({ mesh, matrix: m }: Face, { x, y, step, width, height }: Grid) {
  const above = new Float32Array(width * height).fill(Infinity);
  const below = new Float32Array(width * height).fill(Infinity);
  const { positions: p, indices: t } = mesh;
  // In steps of the grid.
  const v = new Float64Array(p.length);
  for (let i = 0; i < p.length; i += 3) {
    v[i] = (m[0] * p[i] + m[4] * p[i + 1] + m[8] * p[i + 2] + m[12] - x) / step;
    v[i + 1] = (m[1] * p[i] + m[5] * p[i + 1] + m[9] * p[i + 2] + m[13] - y) / step;
    v[i + 2] = m[2] * p[i] + m[6] * p[i + 1] + m[10] * p[i + 2] + m[14];
  }
  for (let i = 0; i < t.length; i += 3) {
    const a = t[i] * 3;
    const b = t[i + 1] * 3;
    const c = t[i + 2] * 3;
    // Most triangles of a fine mesh lie between the points.
    const ay = v[a + 1];
    const by = v[b + 1];
    const cy = v[c + 1];
    const first = Math.max(0, Math.ceil(Math.min(ay, by, cy)));
    const end = Math.min(height, Math.ceil(Math.max(ay, by, cy)));
    if (first >= end) continue;
    const ax = v[a];
    const bx = v[b];
    const cx = v[c];
    if (Math.ceil(Math.min(ax, bx, cx)) > Math.max(ax, bx, cx)) continue;
    const [az, bz, cz] = [v[a + 2], v[b + 2], v[c + 2]];
    const area = (bx - ax) * (cy - ay) - (by - ay) * (cx - ax);
    if (Math.abs(area) < 1e-9) continue;
    const dx = ((bz - az) * (cy - ay) - (cz - az) * (by - ay)) / area;
    const dy = ((cz - az) * (bx - ax) - (bz - az) * (cx - ax)) / area;
    for (let k = first; k < end; k++) {
      let [lo, hi] = [Infinity, -Infinity];
      const meet = (px: number, py: number, qx: number, qy: number) => {
        if (py <= k === qy <= k) return;
        const at = px + ((k - py) * (qx - px)) / (qy - py);
        lo = Math.min(lo, at);
        hi = Math.max(hi, at);
      };
      meet(ax, ay, bx, by);
      meet(bx, by, cx, cy);
      meet(cx, cy, ax, ay);
      const last = Math.min(width - 1, Math.floor(hi));
      for (let j = Math.max(0, Math.ceil(lo)); j <= last; j++) {
        const z = az + (j - ax) * dx + (k - ay) * dy;
        const n = k * width + j;
        if (z >= 0 && z < above[n]) above[n] = z;
        if (z <= 0 && -z < below[n]) below[n] = -z;
      }
    }
  }
  return { above, below };
}

/** About how deep a thin connector can go at each point of a grid. */
function depths(section: Section, grid: Grid, type: ConnectorType): Float32Array {
  const up = new Float32Array(grid.width * grid.height);
  const down = new Float32Array(up.length);
  for (const f of section.solids) {
    const { above, below } = surfaces(f, grid);
    cover(f, grid, (from, end) => {
      for (let n = from; n < end; n++) {
        up[n] = Math.max(up[n], above[n]);
        down[n] = Math.max(down[n], below[n]);
      }
    });
  }
  for (const f of section.holes) {
    const { above, below } = surfaces(f, grid);
    for (let n = 0; n < up.length; n++) {
      up[n] = Math.min(up[n], above[n]);
      down[n] = Math.min(down[n], below[n]);
    }
  }
  return up.map((v, n) => usable(type, v, down[n]));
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
/** How deep a connector can go with this much material above and below. */
const usable = (type: ConnectorType, above: number, below: number) =>
  type === 'pin' ? Math.min(above, below) - FLOOR : below >= FLOOR ? above - FLOOR : 0;
const half = (v: number) => Math.floor(v * 2 + 1e-6) / 2;

/** As many of the wished connectors as fit into the cut face; null when none does. */
export function connectorsFor(section: Section, wish: Wish): Fit | null {
  const room = roomIn(section);
  if (!room) return null;
  const widest = room.far.reduce((a, b) => Math.max(a, b), 0);
  // Thin walls need every bit of it.
  const most = Math.max(1, Math.min(1.5, widest / 2 + 0.1), widest * 0.3 + 0.05);
  const radii = wish.radius ? [wish.radius] : RADII.filter((r) => r <= most);
  // Where a connector is wanted is all there is to look at, and most walls are too thin anyway.
  const looks = !wish.places && radii.some((r) => widest >= fromEdge(r));
  const depth = looks ? depths(section, room, wish.type) : null;
  let best: Fit | null = null;
  const goal = wish.places?.length ?? wish.count ?? 2;
  for (const least of wish.places ? [SHALLOW] : [Infinity, SHALLOW])
    for (const radius of radii) {
      const wanted = wish.depth ?? usualDepth(radius);
      const need = Math.min(least, wanted) - 1e-6;
      const free = (at: Place) => {
        const [above, below] = [1, -1].map((way) => depthAt(section, at, radius, way as 1 | -1));
        const deep = usable(wish.type, above, below);
        return deep >= need ? deep : 0;
      };
      const spots = wish.places
        ? wish.places
            .filter((at) => farAt(room, at) >= radius + 0.4)
            .map((at): Spot => ({ at, free: free(at) }))
            .filter((s) => s.free > 0)
        : depth
          ? spread(room, radius, wish.count, depth, need, free)
          : [];
      if (spots.length <= (best?.places.length ?? 0)) continue;
      // All go equally deep, so that every pin fits everywhere.
      const all = Math.min(wanted, ...spots.map((s) => s.free));
      best = { radius, depth: all < 1 ? all : half(all), places: spots.map((s) => s.at) };
      if (spots.length >= goal) return best;
    }
  return best;
}

function farAt({ x, y, step, width, far }: Room, at: Place): number {
  const i = Math.round((at[0] - x) / step);
  const j = Math.round((at[1] - y) / step);
  return i >= 0 && i < width && j >= 0 ? (far[j * width + i] ?? 0) : 0;
}

/** How far the middle of a connector should be from the edge. */
const fromEdge = (radius: number) => radius + Math.max(0.8, radius / 2);

/** Spots far from each other and not too near to the edge. */
function spread(
  { x, y, step, width, far }: Room,
  radius: number,
  count: number | undefined,
  depth: Float32Array,
  need: number,
  free: (at: Place) => number,
): Spot[] {
  // The grid is a little coarse: it looks further than needed, and `free` has the last word.
  const enough = need - 1e-3;
  const around = Array.from({ length: 8 }, (_, k) => {
    const a = (k * Math.PI) / 4;
    const [i, j] = [Math.cos(a), Math.sin(a)].map(
      (v) => Math.sign(v) * Math.ceil((Math.abs(v) * radius) / step - 1e-6),
    );
    return j * width + i;
  });
  const inner = fromEdge(radius);
  const xs: number[] = [];
  const ys: number[] = [];
  const wide: number[] = [];
  let [mx, my] = [0, 0];
  for (let i = 0; i < far.length; i++) {
    if (far[i] < inner || depth[i] < enough || around.some((o) => depth[i + o] < enough)) continue;
    xs.push(x + (i % width) * step);
    ys.push(y + Math.floor(i / width) * step);
    wide.push(far[i]);
    mx += xs[xs.length - 1];
    my += ys[ys.length - 1];
  }
  mx /= xs.length;
  my /= xs.length;
  // The outside is better than the middle, and when it is all the same, left and right.
  const liked = xs.map((a, n) => Math.hypot(a - mx, ys[n] - my) * 0.3 + Math.abs(a - mx) * 0.02);
  const apart = new Float64Array(xs.length).fill(1e6);
  const spots: Spot[] = [];
  let last = 0;
  for (let tries = 0; tries < 50 && spots.length < (count ?? 4); tries++) {
    let k = -1;
    for (let n = 0; n < xs.length; n++)
      if (apart[n] >= 0 && (k < 0 || apart[n] + liked[n] > apart[k] + liked[k] + 1e-6)) k = n;
    if (k < 0) break;
    const gap = apart[k];
    if (gap < 3 * radius) break;
    if (!count && spots.length > 1 && (gap < APART || (spots.length > 2 && gap < last * 0.6)))
      break;
    const at: Place = [xs[k], ys[k]];
    const deep = free(at);
    for (let n = 0; n < xs.length; n++) {
      const d = Math.hypot(xs[n] - at[0], ys[n] - at[1]);
      if (deep) apart[n] = Math.min(apart[n], d);
      else if (d < 1.5 * step) apart[n] = -1;
    }
    if (!deep) continue;
    last = gap;
    spots.push({ at, free: deep });
  }
  if (spots.length !== 1) return spots;
  // One alone belongs in the middle, where there is much room.
  let [k, best] = [0, -Infinity];
  for (let n = 0; n < xs.length; n++) {
    const value = wide[n] - Math.hypot(xs[n] - mx, ys[n] - my) * 0.1;
    if (value > best) [k, best] = [n, value];
  }
  const middle: Place = [xs[k], ys[k]];
  const deep = free(middle);
  return deep ? [{ at: middle, free: deep }] : spots;
}
