/** Puts the lines of a layer in the order in which they are printed. */
import { type Area, type Bounds, contains, type Island, islandsOf } from './area.ts';
import type { Stroke } from './infill.ts';
import type { Pen } from './plan.ts';

export interface Loop {
  ring: Float64Array;
  /** 0 is the outer wall. */
  depth: number;
  pen: Pen;
  /** For the parts of the loop that hang in the air. */
  hang: Pen;
  hanging: Area;
  inwardOut: boolean;
  infillFirst: boolean;
}

/** A piece of a layer that is printed without interruption. */
interface Plot {
  loops: Loop[];
  fills: Stroke[];
}

export type Seam = 'aligned' | 'back' | 'nearest' | 'random';

/** Finds the island that a point belongs to. */
function finder(homes: Island[]): (x: number, y: number) => number {
  if (homes.length < 2) return () => 0;
  return (x, y) => {
    let best = -1;
    for (let i = 0; i < homes.length; i++) {
      const b = homes[i].bounds;
      if (x < b[0] || y < b[1] || x > b[2] || y > b[3]) continue;
      if (best >= 0 && homes[best].size < homes[i].size) continue;
      if (contains(homes[i].paths[0], x, y)) best = i;
    }
    return Math.max(best, 0);
  };
}

export function arrange(outline: Area, loops: Loop[], fills: Stroke[], seam: Seam): Stroke[] {
  const homes = islandsOf(outline);
  const find = finder(homes);
  const plots: Plot[] = Array.from({ length: Math.max(1, homes.length) }, () => ({
    loops: [],
    fills: [],
  }));
  for (const l of loops) plots[find(l.ring[0], l.ring[1])].loops.push(l);
  for (const f of fills) plots[find(f.points[0], f.points[1])].fills.push(f);

  const out: Stroke[] = [];
  let x = homes.length ? homes[0].bounds[0] : 0;
  let y = homes.length ? homes[0].bounds[1] : 0;
  const go = (s: Stroke) => {
    out.push(s);
    const n = s.points.length;
    x = s.points[n - 2];
    y = s.points[n - 1];
  };
  const walls = (plot: Plot) => {
    const depths = [...new Set(plot.loops.map((l) => l.depth))];
    depths.sort((a, b) => (plot.loops[0].inwardOut ? b - a : a - b));
    for (const depth of depths) {
      const rest = plot.loops
        .filter((l) => l.depth === depth)
        .map((l) => ({ l, at: seamOf(l.ring, seam) }));
      while (rest.length) {
        const best = nearest(rest.length, (i) => {
          const { ring } = rest[i].l;
          return (ring[rest[i].at] - x) ** 2 + (ring[rest[i].at + 1] - y) ** 2;
        });
        const [{ l, at }] = rest.splice(best, 1);
        for (const s of traced(l, seam === 'nearest' ? closest(l.ring, x, y) : at)) go(s);
      }
    }
  };
  const left = plots.map((_, i) => i).filter((i) => plots[i].loops.length || plots[i].fills.length);
  while (left.length) {
    const best = nearest(left.length, (i) =>
      homes.length ? away(homes[left[i]].bounds, x, y) : 0,
    );
    const plot = plots[left.splice(best, 1)[0]];
    const first = plot.loops[0]?.infillFirst;
    if (!first && plot.loops.length) walls(plot);
    for (const f of plot.fills) go(f);
    if (first) walls(plot);
  }
  return out;
}

function nearest(count: number, distance: (i: number) => number): number {
  let best = 0;
  let least = Infinity;
  for (let i = 0; i < count; i++) {
    const d = distance(i);
    if (d < least) {
      least = d;
      best = i;
    }
  }
  return best;
}

const away = (b: Bounds, x: number, y: number) =>
  Math.max(b[0] - x, 0, x - b[2]) ** 2 + Math.max(b[1] - y, 0, y - b[3]) ** 2;

const closest = (p: Float64Array, x: number, y: number) =>
  2 * nearest(p.length / 2, (i) => (p[i * 2] - x) ** 2 + (p[i * 2 + 1] - y) ** 2);

/**
 * Where a loop starts: at its sharpest inner corner, else at its sharpest outer one, else at the back.
 * Only the loop itself decides, so that pieces that are worked out apart agree.
 */
function seamOf(p: Float64Array, seam: Seam): number {
  const n = p.length;
  let back = 0;
  for (let i = 2; i < n; i += 2)
    if (p[i + 1] > p[back + 1] + 1e-6 || (p[i + 1] > p[back + 1] - 1e-6 && p[i] < p[back]))
      back = i;
  if (seam === 'back' || seam === 'nearest') return back;
  if (seam === 'random') {
    const h = Math.imul(Math.round((p[0] + p[1] * 7) * 1e4) ^ n, 0x9e3779b1) >>> 0;
    return (h % (n / 2)) * 2;
  }
  let best = back;
  let most = 0.5;
  for (let i = 0; i < n; i += 2) {
    const a = i ? i - 2 : n - 2;
    const b = i + 2 === n ? 0 : i + 2;
    const ux = p[i] - p[a];
    const uy = p[i + 1] - p[a + 1];
    const vx = p[b] - p[i];
    const vy = p[b + 1] - p[i + 1];
    const l = Math.sqrt((ux * ux + uy * uy) * (vx * vx + vy * vy));
    if (l < 1e-9) continue;
    const sin = (ux * vy - uy * vx) / l;
    const cos = (ux * vx + uy * vy) / l;
    // Sharpness from 0 (straight on) to 2 (back again); inner corners hide a seam better.
    let sharp = 1 - cos;
    if (sin < 0) sharp *= 1.5;
    // Of equal corners the rear one is taken, then the left one.
    sharp += p[i + 1] * 1e-4 - p[i] * 1e-6;
    if (sharp > most) {
      most = sharp;
      best = i;
    }
  }
  return best;
}

/** A loop from its seam on, as one stroke or, where it hangs in the air at places, as several. */
function traced(l: Loop, at: number): Stroke[] {
  const n = l.ring.length;
  const points = new Float64Array(n + 2);
  points.set(l.ring.subarray(at));
  points.set(l.ring.subarray(0, at), n - at);
  points[n] = points[0];
  points[n + 1] = points[1];
  if (!l.hanging.id) return [{ points, pen: l.pen }];
  const homes = islandsOf(l.hanging);
  const out: Stroke[] = [];
  let run: number[] = [points[0], points[1]];
  let hangs: boolean | null = null;
  const add = (x: number, y: number, inside: boolean) => {
    if (hangs !== null && hangs !== inside) {
      out.push({ points: run, pen: hangs ? l.hang : l.pen });
      run = run.slice(-2);
    }
    hangs = inside;
    run.push(x, y);
  };
  for (let i = 0; i < n; i += 2) {
    const x0 = points[i];
    const y0 = points[i + 1];
    const x1 = points[i + 2];
    const y1 = points[i + 3];
    const near = homes.filter(
      ({ bounds: b }) =>
        Math.max(x0, x1) > b[0] &&
        Math.min(x0, x1) < b[2] &&
        Math.max(y0, y1) > b[1] &&
        Math.min(y0, y1) < b[3],
    );
    if (!near.length) {
      add(x1, y1, false);
      continue;
    }
    const cuts: number[] = [];
    for (const { paths } of near) for (const p of paths) cross(p, x0, y0, x1, y1, cuts);
    cuts.sort((a, b) => a - b);
    cuts.push(1);
    let from = 0;
    for (const t of cuts) {
      if (t - from < 1e-6 && t < 1) continue;
      const m = (from + t) / 2;
      const mx = x0 + (x1 - x0) * m;
      const my = y0 + (y1 - y0) * m;
      const inside = near.some(
        ({ paths }) =>
          contains(paths[0], mx, my) && !paths.slice(1).some((p) => contains(p, mx, my)),
      );
      add(x0 + (x1 - x0) * t, y0 + (y1 - y0) * t, inside);
      from = t;
    }
  }
  out.push({ points: run, pen: hangs ? l.hang : l.pen });
  return out;
}

/** Adds the places at which a ring crosses a straight way, as shares of its length. */
function cross(p: Float64Array, x0: number, y0: number, x1: number, y1: number, out: number[]) {
  const dx = x1 - x0;
  const dy = y1 - y0;
  let ax = p[p.length - 2];
  let ay = p[p.length - 1];
  let a = (ax - x0) * dy - (ay - y0) * dx;
  for (let i = 0; i < p.length; i += 2) {
    const bx = p[i];
    const by = p[i + 1];
    const b = (bx - x0) * dy - (by - y0) * dx;
    if (a > 0 !== b > 0) {
      const f = a / (a - b);
      const x = ax + (bx - ax) * f;
      const y = ay + (by - ay) * f;
      const t = ((x - x0) * dx + (y - y0) * dy) / (dx * dx + dy * dy);
      if (t > 0 && t < 1) out.push(t);
    }
    ax = bx;
    ay = by;
    a = b;
  }
}
