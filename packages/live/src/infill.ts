/**
 * Fills areas with lines. Every pattern is made of families of lines that never cross each other: straight
 * ones, or ones that all bend alike, as in a gyroid. Where they meet the edge they are joined along it.
 */
import { feature } from '@alpaca/formats';
import { type Area, contains, islandsOf } from './area.ts';
import type { Clip } from './clip.ts';
import { type FillPlan, flat, type Pen, thread } from './plan.ts';

/** One stroke of the nozzle: xy pairs. */
export interface Stroke {
  points: ArrayLike<number>;
  pen: Pen;
}

type Ring = ArrayLike<number>;

export interface Family {
  /** Direction of the lines in radians. */
  angle: number;
  /** Where line 0 runs, measured across, and how far apart the lines are. */
  from: number;
  step: number;
  /** How far line k is off its place, for lines that are not straight. */
  bend?: (k: number, along: number) => number;
  /** Pieces of the edge up to this long may be treated as straight next to a bent line. */
  fine?: number;
  /** Bent lines repeat after this way; `corners` are the places in it where line k turns. */
  period?: number;
  corners?: (k: number) => number[];
}

/** Ends of lines on the rings around an area, in the order in which they lie on the rings. */
export interface Ends {
  count: number;
  line: number[];
  along: number[];
  x: number[];
  y: number[];
  ring: number[];
  /** Index of the ring's point before the end, and the way from the ring's first point. */
  edge: number[];
  at: number[];
  /** The other end of the same piece of line. */
  mate: Int32Array;
  /** Pieces of lines, from left to right. */
  pieces: Int32Array;
}

const floorOf = (f: Family, u: number, along: number): number => {
  const k = Math.floor(u);
  if (!f.bend) return k;
  let i = k + 2;
  while (i > k - 3 && u < i + f.bend(i, along) / f.step) i--;
  return i;
};

export function cross(rings: readonly Ring[], f: Family): Ends {
  const dx = Math.cos(f.angle);
  const dy = Math.sin(f.angle);
  const e: Omit<Ends, 'mate' | 'pieces'> = {
    count: 0,
    line: [],
    along: [],
    x: [],
    y: [],
    ring: [],
    edge: [],
    at: [],
  };
  let low = Infinity;
  let high = -Infinity;
  for (let r = 0; r < rings.length; r++) {
    const p = rings[r];
    const n = p.length;
    let way = 0;
    let x0 = p[0];
    let y0 = p[1];
    let a0 = x0 * dx + y0 * dy;
    let u0 = (y0 * dx - x0 * dy - f.from) / f.step;
    let k0 = floorOf(f, u0, a0);
    for (let i = 0; i < n; i += 2) {
      const j = i + 2 === n ? 0 : i + 2;
      const ex = p[j] - p[i];
      const ey = p[j + 1] - p[i + 1];
      const length = Math.hypot(ex, ey);
      const parts = f.fine ? Math.max(1, Math.ceil(length / f.fine)) : 1;
      for (let q = 1; q <= parts; q++) {
        const x1 = q === parts ? p[j] : p[i] + (ex * q) / parts;
        const y1 = q === parts ? p[j + 1] : p[i + 1] + (ey * q) / parts;
        const a1 = x1 * dx + y1 * dy;
        const u1 = (y1 * dx - x1 * dy - f.from) / f.step;
        const k1 = floorOf(f, u1, a1);
        if (k1 !== k0) {
          const up = k1 > k0;
          const count = Math.abs(k1 - k0);
          for (let m = 0; m < count; m++) {
            const k = up ? k0 + 1 + m : k0 - m;
            let g0 = u0 - k;
            let g1 = u1 - k;
            if (f.bend) {
              g0 -= f.bend(k, a0) / f.step;
              g1 -= f.bend(k, a1) / f.step;
            }
            const t = g0 === g1 ? 0 : Math.min(1, Math.max(0, g0 / (g0 - g1)));
            const x = x0 + (x1 - x0) * t;
            const y = y0 + (y1 - y0) * t;
            e.line.push(k);
            e.along.push(x * dx + y * dy);
            e.x.push(x);
            e.y.push(y);
            e.ring.push(r);
            e.edge.push(i);
            e.at.push(way + (length * (q - 1 + t)) / parts);
            if (k < low) low = k;
            if (k > high) high = k;
          }
        }
        x0 = x1;
        y0 = y1;
        a0 = a1;
        u0 = u1;
        k0 = k1;
      }
      way += length;
    }
  }
  const count = e.line.length;
  const mate = new Int32Array(count);
  const order = new Int32Array(count);
  if (count) {
    const starts = new Int32Array(high - low + 2);
    for (let i = 0; i < count; i++) starts[e.line[i] - low + 1]++;
    for (let k = 1; k < starts.length; k++) starts[k] += starts[k - 1];
    const next = starts.slice();
    for (let i = 0; i < count; i++) {
      // Lines hold few ends, so putting each in its place by hand is quick.
      const k = e.line[i] - low;
      let s = next[k]++;
      const a = e.along[i];
      while (s > starts[k] && e.along[order[s - 1]] > a) {
        order[s] = order[s - 1];
        s--;
      }
      order[s] = i;
    }
    for (let i = 0; i + 1 < count; i += 2) {
      mate[order[i]] = order[i + 1];
      mate[order[i + 1]] = order[i];
    }
  }
  return { ...e, count, mate, pieces: order };
}

/** Adds the ring's points on the way from one end to another. */
function follow(out: number[], p: Ring, from: number, to: number, ahead: boolean, wraps: boolean) {
  const n = p.length;
  if (ahead) {
    if (from === to && !wraps) return;
    let i = from;
    do {
      i = i + 2 === n ? 0 : i + 2;
      out.push(p[i], p[i + 1]);
    } while (i !== to);
  } else {
    if (from === to && !wraps) return;
    let i = from;
    do {
      out.push(p[i], p[i + 1]);
      i = i === 0 ? n - 2 : i - 2;
    } while (i !== to);
  }
}

const perimeter = (p: Ring): number => {
  let sum = 0;
  let x = p[p.length - 2];
  let y = p[p.length - 1];
  for (let i = 0; i < p.length; i += 2) {
    sum += Math.hypot(p[i] - x, p[i + 1] - y);
    x = p[i];
    y = p[i + 1];
  }
  return sum;
};

/**
 * How far along each line the ends may go when nothing joins them: up to the edge, short of `gap`. Pieces
 * that only the shrunk area keeps apart become one.
 */
function freeEnds(e: Ends, edge: Ends, gap: number, used: Uint8Array): Float64Array {
  const far = Float64Array.from(e.along);
  let t = 0;
  let open = -1;
  let last = -1;
  for (let s = 0; s + 1 < e.count; s += 2) {
    const a = e.pieces[s];
    const b = e.pieces[s + 1];
    const line = e.line[a];
    while (
      t + 1 < edge.count &&
      (edge.line[edge.pieces[t]] < line ||
        (edge.line[edge.pieces[t]] === line && edge.along[edge.pieces[t + 1]] < e.along[a]))
    )
      t += 2;
    if (t + 1 >= edge.count) break;
    const from = edge.pieces[t];
    const to = edge.pieces[t + 1];
    if (edge.line[from] !== line || edge.along[from] > e.along[a] + 1e-3) continue;
    if (last === t) {
      // The same way goes on: the ends in between are passed.
      const before = e.mate[open];
      used[before] = 1;
      used[a] = 1;
      e.mate[open] = b;
      e.mate[b] = open;
    } else {
      open = a;
      last = t;
      far[a] = Math.min(e.along[a], edge.along[from] + gap);
    }
    far[b] = Math.max(e.along[b], edge.along[to] - gap);
  }
  return far;
}

/** Goes to and fro from line to line, always in the same direction across. */
function sweep(
  rings: readonly Ring[],
  edge: readonly Ring[],
  f: Family,
  join: boolean,
  longest: number,
  gap: number,
): number[][] {
  const e = cross(rings, f);
  const out: number[][] = [];
  if (!e.count) return out;
  const used = new Uint8Array(e.count);
  const far = freeEnds(e, cross(edge, f), gap, used);
  const dx = Math.cos(f.angle);
  const dy = Math.sin(f.angle);
  const endOf = (i: number): [number, number] => [
    e.x[i] + dx * (far[i] - e.along[i]),
    e.y[i] + dy * (far[i] - e.along[i]),
  ];
  const finish = (stroke: number[], i: number) => {
    stroke.splice(-2, 2, ...endOf(i));
    out.push(stroke);
  };
  const firsts = new Int32Array(rings.length).fill(-1);
  const lasts = new Int32Array(rings.length);
  for (let i = 0; i < e.count; i++) {
    if (firsts[e.ring[i]] < 0) firsts[e.ring[i]] = i;
    lasts[e.ring[i]] = i;
  }
  const lengths = rings.map(perimeter);
  let hx = 0;
  let hy = 0;
  for (let s = 0; s + 1 < e.count; s += 2) {
    const a = e.pieces[s];
    const b = e.pieces[s + 1];
    if (used[a]) continue;
    const near = (i: number) => (e.x[i] - hx) ** 2 + (e.y[i] - hy) ** 2;
    let from = out.length && near(b) < near(a) && !used[b] && e.mate[a] === b ? b : a;
    let stroke: number[] = endOf(from);
    let to = from;
    for (;;) {
      to = e.mate[from];
      used[from] = 1;
      used[to] = 1;
      stroke.push(e.x[to], e.y[to]);
      hx = e.x[to];
      hy = e.y[to];
      const r = e.ring[to];
      const ahead = to === lasts[r] ? firsts[r] : to + 1;
      const back = to === firsts[r] ? lasts[r] : to - 1;
      let next = -1;
      let forward = true;
      if (!used[ahead] && e.line[ahead] === e.line[to] + 1) next = ahead;
      else if (!used[back] && e.line[back] === e.line[to] + 1) {
        next = back;
        forward = false;
      }
      if (next < 0) break;
      let way = forward ? e.at[next] - e.at[to] : e.at[to] - e.at[next];
      const wraps = way < 0;
      if (wraps) way += lengths[r];
      if (join && way <= longest) {
        follow(stroke, rings[r], e.edge[to], e.edge[next], forward, wraps);
        stroke.push(e.x[next], e.y[next]);
      } else {
        finish(stroke, to);
        stroke = endOf(next);
      }
      from = next;
    }
    finish(stroke, to);
  }
  return out;
}

/** Pieces of lines and where their ends lie on the rings. Piece n has the ends 2n and 2n + 1. */
interface Strands {
  rings: readonly Ring[];
  strands: number[][];
  ring: number[];
  edge: number[];
  /** The way to an end from its ring's first point. */
  at: number[];
  /** The ends in their order round the rings, and the neighbours of each. */
  order: number[];
  ahead: Int32Array;
  back: Int32Array;
  /** The way from an end to the next one. */
  gap: (i: number) => number;
  /** Joined pieces have the same number. */
  group: (i: number) => number;
  /** The end that each one is joined to, or -1. */
  link: Int32Array;
  join: (a: number, b: number) => void;
}

function strandsOf(rings: readonly Ring[], families: Family[]): Strands {
  const strands: number[][] = [];
  const ring: number[] = [];
  const edge: number[] = [];
  const at: number[] = [];
  for (const f of families) {
    const e = cross(rings, f);
    for (let s = 0; s + 1 < e.count; s += 2) {
      const a = e.pieces[s];
      const b = e.pieces[s + 1];
      const points = [e.x[a], e.y[a]];
      if (f.bend) bent(points, f, e.line[a], e.along[a], e.along[b]);
      points.push(e.x[b], e.y[b]);
      strands.push(points);
      for (const i of [a, b]) {
        ring.push(e.ring[i]);
        edge.push(e.edge[i]);
        at.push(e.at[i]);
      }
    }
  }
  const count = ring.length;
  const lengths = rings.map(perimeter);
  const order = Array.from({ length: count }, (_, i) => i).sort(
    (a, b) => ring[a] - ring[b] || at[a] - at[b],
  );
  const ahead = new Int32Array(count);
  const back = new Int32Array(count);
  for (let i = 0; i < count; ) {
    let j = i;
    while (j < count && ring[order[j]] === ring[order[i]]) j++;
    for (let k = i; k < j; k++) {
      const next = order[k + 1 < j ? k + 1 : i];
      ahead[order[k]] = next;
      back[next] = order[k];
    }
    i = j;
  }
  const link = new Int32Array(count).fill(-1);
  const groups = Int32Array.from(strands, (_, i) => i);
  const group = (i: number): number => {
    let g = i >> 1;
    while (groups[g] !== g) {
      groups[g] = groups[groups[g]];
      g = groups[g];
    }
    return g;
  };
  return {
    rings,
    strands,
    ring,
    edge,
    at,
    order,
    ahead,
    back,
    gap(i) {
      const way = at[ahead[i]] - at[i];
      return way > 0 ? way : way + lengths[ring[i]];
    },
    group,
    link,
    join(a, b) {
      groups[group(a)] = group(b);
      link[a] = b;
      link[b] = a;
    },
  };
}

/** The first `left` millimetres of the way along the wall from an end, without the end itself. */
function along(s: Strands, i: number, forward: boolean, left: number): number[] {
  const p = s.rings[s.ring[i]];
  const line = s.strands[i >> 1];
  let x = line[i & 1 ? line.length - 2 : 0];
  let y = line[i & 1 ? line.length - 1 : 1];
  let k = forward ? (s.edge[i] + 2) % p.length : s.edge[i];
  const out: number[] = [];
  for (let n = 0; n <= p.length && left > 1e-6; n += 2) {
    const way = Math.hypot(p[k] - x, p[k + 1] - y);
    const f = way > left ? left / way : 1;
    x += (p[k] - x) * f;
    y += (p[k + 1] - y) * f;
    out.push(x, y);
    left -= way;
    k = forward ? (k + 2) % p.length : (k || p.length) - 2;
  }
  return out;
}

/** Makes strokes of the joined pieces. `hold` tells how a loose end goes on. */
function strokesOf(s: Strands, hold: (i: number) => number[]): number[][] {
  const { strands, rings, ring, edge, at, ahead, back, gap, link } = s;
  const used = new Uint8Array(strands.length);
  const out: number[][] = [];
  for (let i = 0; i < ring.length; i++) {
    if (used[i >> 1] || link[i] >= 0) continue;
    const start = hold(i);
    const stroke: number[] = [];
    for (let k = start.length - 2; k >= 0; k -= 2) stroke.push(start[k], start[k + 1]);
    let from = i;
    for (;;) {
      const piece = strands[from >> 1];
      used[from >> 1] = 1;
      if (from & 1)
        for (let k = piece.length - 2; k >= 0; k -= 2) stroke.push(piece[k], piece[k + 1]);
      else for (let k = 0; k < piece.length; k++) stroke.push(piece[k]);
      const to = from ^ 1;
      const next = link[to];
      if (next < 0) {
        for (const v of hold(to)) stroke.push(v);
        break;
      }
      const forward = ahead[to] === next && (back[to] !== next || gap(to) <= gap(next));
      const wraps = forward ? at[next] < at[to] : at[next] > at[to];
      follow(stroke, rings[ring[to]], edge[to], edge[next], forward, wraps);
      from = next;
    }
    out.push(stroke);
  }
  return out;
}

/** Joins the ends of all families along the rings, the closest first, as Orca anchors sparse infill. */
function weave(
  rings: readonly Ring[],
  families: Family[],
  anchor: number,
  anchorMax: number,
): number[][] {
  const s = strandsOf(rings, families);
  const { order, ahead, back, gap, link } = s;
  const reach = Math.max(anchorMax, 2 * anchor);
  const gaps = order.map((a) => gap(a));
  const byGap = order
    .map((_, i) => i)
    .filter((i) => gaps[i] <= reach && ahead[order[i]] !== order[i])
    .sort((a, b) => gaps[a] - gaps[b]);
  for (const i of byGap) {
    const a = order[i];
    const b = ahead[a];
    if (link[a] < 0 && link[b] < 0 && s.group(a) !== s.group(b)) s.join(a, b);
  }
  // A loose end runs along the wall for a bit.
  return strokesOf(s, (i) => {
    if (anchor <= 0) return [];
    const free = (way: number, other: number) => (link[other] < 0 && other !== i ? way / 2 : way);
    const forth = free(gap(i), ahead[i]);
    const behind = free(gap(back[i]), back[i]);
    const left = Math.min(anchor, Math.max(forth, behind) - 0.4);
    return left > 0.2 ? along(s, i, forth >= behind, left) : [];
  });
}

/**
 * Joins the lines of supports. They go to and fro, but long ways round the object come first, so that its
 * shape is followed. Nothing runs along a line that is there already, and a loose end goes on only to
 * meet another part or to close a wide gap.
 */
function trace(rings: readonly Ring[], f: Family, width: number): number[][] {
  const s = strandsOf(rings, [f]);
  const { order, ahead, back, gap, link, ring } = s;
  const dx = Math.cos(f.angle);
  const dy = Math.sin(f.angle);
  const rowOf = (x: number, y: number) => (y * dx - x * dy - f.from) / f.step;

  /** The points on the way from an end to its neighbour, up to where they meet a line. */
  const clear = (i: number, forward: boolean): { way: number; whole: boolean; bulge: number } => {
    const full = gap(forward ? i : back[i]);
    const line = s.strands[i >> 1];
    const x0 = line[i & 1 ? line.length - 2 : 0];
    const y0 = line[i & 1 ? line.length - 1 : 1];
    const points = along(s, i, forward, full);
    let x = x0;
    let y = y0;
    let way = 0;
    let whole = true;
    let n = 0;
    for (; n + 2 < points.length; n += 2) {
      way += Math.hypot(points[n] - x, points[n + 1] - y);
      x = points[n];
      y = points[n + 1];
      const row = rowOf(x, y);
      if (Math.abs(row - Math.round(row)) * f.step > 0.02) continue;
      if (way > 0.02 && full - way > 0.02) {
        if (n === 0 && Math.round(row) === Math.round(rowOf(x0, y0))) way = 0;
        whole = false;
        break;
      }
    }
    if (whole) way = full;
    // How far it strays from the straight way.
    const last = Math.min(n + 2, points.length);
    const ex = points[last - 2] - x0;
    const ey = points[last - 1] - y0;
    const chord = Math.hypot(ex, ey);
    let bulge = 0;
    for (let k = 0; k < last; k += 2) {
      const px = points[k] - x0;
      const py = points[k + 1] - y0;
      const t = chord > 1e-6 ? Math.min(1, Math.max(0, (px * ex + py * ey) / chord ** 2)) : 0;
      bulge = Math.max(bulge, Math.hypot(px - ex * t, py - ey * t));
    }
    return { way, whole, bulge };
  };
  const forth = order.map((i) => clear(i, true));
  const numbers = new Int32Array(order.length);
  order.forEach((i, n) => {
    numbers[i] = n;
  });

  const ways = order.map((_, n) => n).filter((n) => forth[n].whole && ahead[order[n]] !== order[n]);
  const long = (n: number) => forth[n].bulge > 1.3 * f.step;
  for (const n of [
    ...ways.filter(long).sort((a, b) => forth[b].bulge - forth[a].bulge),
    ...ways.filter((n) => !long(n)),
  ]) {
    const a = order[n];
    const b = ahead[a];
    if (link[a] < 0 && link[b] < 0 && s.group(a) !== s.group(b)) s.join(a, b);
  }

  const out = strokesOf(s, (i) => {
    let best = 0;
    let forward = true;
    for (const side of [true, false]) {
      const other = side ? ahead[i] : back[i];
      const { way, whole, bulge } = side ? forth[numbers[i]] : clear(i, false);
      if (s.group(i) === s.group(other) && bulge < 2 * f.step) continue;
      const left = whole && link[other] < 0 && other !== i ? way / 2 : way;
      if (left <= best) continue;
      best = left;
      forward = side;
    }
    return best > width / 2 ? along(s, i, forward, best - 0.15 * width) : [];
  });
  // Rings between two lines.
  rings.forEach((r, n) => {
    if (!ring.includes(n) && perimeter(r) > f.step / 2) out.push([...Array.from(r), r[0], r[1]]);
  });
  return out;
}

/** The points of a bent line between two places. */
function bent(out: number[], f: Family, k: number, from: number, to: number) {
  const dx = Math.cos(f.angle);
  const dy = Math.sin(f.angle);
  const period = f.period!;
  const corners = f.corners?.(k) ?? TWELFTHS.map((t) => t * period);
  for (let n = Math.floor(from / period); n * period < to; n++)
    for (const corner of corners) {
      const a = n * period + corner;
      if (a <= from || a >= to) continue;
      const v = f.from + k * f.step + f.bend!(k, a);
      out.push(a * dx - v * dy, a * dy + v * dx);
    }
}

const TWELFTHS = Array.from({ length: 12 }, (_, i) => i / 12);

export interface FillPlace {
  /** Counted from 0. */
  layer: number;
  /** Height of the layer's top. */
  z: number;
  /** The middle of the object, which patterns line up with. */
  centre: readonly [number, number];
  /** Degrees; only for bridges. */
  bridge?: number;
}

const DEGREE = Math.PI / 180;

/** Puts the strokes that fill an area at the end of `out`. */
export function fillArea(c: Clip, p: FillPlan, area: Area, at: FillPlace, out: Stroke[]) {
  if (!area.id || p.density <= 0) return;
  if (p.pattern === 'concentric') return concentric(c, p, area, out);
  if (LOOSE.has(p.pen.kind) && p.density < 0.9999) return sparse(c, p, area, at, out);

  const turned = p.fixed || at.bridge !== undefined || p.pattern === 'alignedrectilinear';
  const angle = (at.bridge ?? p.angle + (!turned && at.layer % 2 ? 90 : 0)) * DEGREE;
  const join = p.pattern !== 'monotonicline';
  const inner = c.area(c.offset(c.raw(area), -p.spacing / 2));
  if (!inner.id) return;
  const nx = -Math.sin(angle);
  const ny = Math.cos(angle);
  const homes = islandsOf(area);
  const rooms = islandsOf(inner);
  for (const home of homes) {
    const rings = (
      homes.length === 1 ? rooms : rooms.filter((r) => within(r.paths[0], home.paths))
    ).flatMap((r) => r.paths);
    if (!rings.length) continue;
    let low = Infinity;
    let high = -Infinity;
    const outline = home.paths[0];
    for (let i = 0; i < outline.length; i += 2) {
      const u = outline[i] * nx + outline[i + 1] * ny;
      if (u < low) low = u;
      if (u > high) high = u;
    }
    let step = p.spacing / p.density;
    let from: number;
    let pen = p.pen;
    if (at.bridge !== undefined || p.density < 0.9999) {
      const ref = at.centre[0] * nx + at.centre[1] * ny;
      from = ref + step / 2;
    } else {
      // Whole lines have to fit in, so they get a little wider.
      const lines = Math.floor((high - low) / step);
      const fitted = lines ? Math.min((high - low) / lines, step * 1.2) : step;
      pen = widened(pen, fitted / step);
      step = fitted;
      from = low + step / 2;
    }
    const strokes = sweep(
      rings,
      home.paths,
      { angle, from, step },
      join,
      3 * p.spacing,
      0.05 * p.spacing,
    );
    for (const points of strokes) out.push({ points, pen });
  }
}

const SPARSE = feature('Sparse infill');
/** Lines that lie apart from each other and are tied together along the edge. */
const LOOSE = new Set([SPARSE, feature('Support'), feature('Support interface')]);

const within = (ring: Ring, home: Float64Array[]) =>
  contains(home[0], ring[0], ring[1]) && !home.slice(1).some((h) => contains(h, ring[0], ring[1]));

/** The same pen with lines whose distance has changed by a factor. */
function widened(pen: Pen, by: number): Pen {
  if (Math.abs(by - 1) < 1e-4) return pen;
  const { line } = pen;
  const spacing = line.spacing * by;
  const round = Math.abs(line.width - line.height) < 1e-9 && line.spacing > line.width;
  const next = round
    ? thread(spacing - 0.05)
    : flat(line.width + spacing - line.spacing, line.height);
  return { ...pen, line: next, area: (pen.area * next.area) / line.area };
}

function concentric(c: Clip, p: FillPlan, area: Area, out: Stroke[]) {
  const step = p.spacing / p.density;
  for (const home of islandsOf(area)) {
    const loops: Float64Array[] = [];
    let length = 0;
    let ring = c.offset(c.send(home.paths), -p.spacing / 2);
    for (let i = 0; i < 2000 && !c.empty(ring); i++) {
      for (const loop of c.area(ring).paths) {
        const points = new Float64Array(loop.length + 2);
        points.set(loop);
        points[loop.length] = loop[0];
        points[loop.length + 1] = loop[1];
        loops.push(points);
        length += perimeter(loop);
      }
      ring = c.offset(c.offset(ring, -step - p.spacing / 2), p.spacing / 2);
    }
    // Lines get a little wider or narrower so that they fill the area.
    const fit = length ? (home.size * p.density) / (length * p.spacing) : 1;
    const pen = widened(p.pen, Math.min(1.5, Math.max(0.6, fit)));
    for (const points of loops) out.push({ points, pen });
  }
}

function sparse(c: Clip, p: FillPlan, area: Area, at: FillPlace, out: Stroke[]) {
  const rings = c.area(c.offset(c.raw(area), -p.spacing / 2)).paths;
  if (!rings.length) return;
  const families = familiesOf(p, at);
  const lines =
    p.pen.kind === SPARSE
      ? weave(rings, families, p.anchor, p.anchorMax)
      : trace(rings, families[0], p.spacing);
  for (const points of nearestFirst(lines)) out.push({ points, pen: p.pen });
}

/**
 * Sorts lines so that the ways between them are short: their numbers in order, and whether each is
 * turned round.
 */
export function shortest(
  lines: readonly ArrayLike<number>[],
): Array<[line: number, turn: boolean]> {
  const n = lines.length;
  if (n < 2 || n > 800) return lines.map((_, i) => [i, false]);
  const rest = lines.map((_, i) => i);
  const out: Array<[number, boolean]> = [[rest.shift()!, false]];
  let x = lines[0][lines[0].length - 2];
  let y = lines[0][lines[0].length - 1];
  while (rest.length) {
    let best = 0;
    let least = Infinity;
    let turn = false;
    for (let i = 0; i < rest.length; i++) {
      const l = lines[rest[i]];
      const a = (l[0] - x) ** 2 + (l[1] - y) ** 2;
      const b = (l[l.length - 2] - x) ** 2 + (l[l.length - 1] - y) ** 2;
      if (a < least) {
        least = a;
        best = i;
        turn = false;
      }
      if (b < least) {
        least = b;
        best = i;
        turn = true;
      }
    }
    const [next] = rest.splice(best, 1);
    const l = lines[next];
    x = l[turn ? 0 : l.length - 2];
    y = l[turn ? 1 : l.length - 1];
    out.push([next, turn]);
  }
  return out;
}

export function nearestFirst(lines: number[][]): number[][] {
  return shortest(lines).map(([i, turn]) => {
    const line = lines[i];
    if (!turn) return line;
    const back = new Array<number>(line.length);
    for (let k = 0; k < line.length; k += 2) {
      back[k] = line[line.length - 2 - k];
      back[k + 1] = line[line.length - 1 - k];
    }
    return back;
  });
}

/** The families of lines that make up a pattern of sparse infill on a layer. */
export function familiesOf(p: FillPlan, at: FillPlace): Family[] {
  const { spacing, density } = p;
  const across = (angle: number) => at.centre[1] * Math.cos(angle) - at.centre[0] * Math.sin(angle);
  const straight = (degrees: number[], shifts: number[] = []): Family[] => {
    const step = (spacing * degrees.length) / density;
    return degrees.map((d, i) => {
      const angle = (p.angle + d) * DEGREE;
      return { angle, step, from: across(angle) - (shifts[i] ?? 0) };
    });
  };
  const odd = at.layer % 2 ? 90 : 0;
  switch (p.pattern) {
    case 'grid':
      return straight([0, 90]);
    case 'triangles':
      return straight([0, 60, 120]);
    case 'tri-hexagon':
      return straight([0, 60, 120], [0, 0, (1.5 * spacing) / density]);
    case 'cubic':
    case 'adaptivecubic':
    case 'supportcubic':
    case 'quartercubic': {
      const dx = Math.SQRT1_2 * at.z;
      return straight([0, 60, 120], [dx, -dx, dx]);
    }
    case 'gyroid':
    case 'tpmsd':
    case 'tpmsfk':
      return [gyroid(p, at)];
    case 'honeycomb':
    case '3dhoneycomb':
      return [honeycomb(p, at)];
    case 'crosshatch':
      return [crosshatch(p, at)];
    case 'alignedrectilinear':
    case 'zigzag':
    case 'crosszag':
    case 'lockedzag':
      return straight([0]);
    default:
      return straight([odd]);
  }
}

/** Follows OrcaSlicer's FillGyroid: at each height the surface is cut into waves along one of two directions. */
function gyroid(p: FillPlan, at: FillPlace): Family {
  const unit = p.spacing / (p.density * 2.44);
  const z = at.z / unit;
  const sin = Math.sin(z);
  const cos = Math.cos(z);
  const upright = Math.abs(sin) <= Math.abs(cos);
  const PI = Math.PI;
  const wave = (x: number, flip: boolean): number => {
    if (upright) {
      const phase = (cos < 0 ? PI : 0) + PI;
      const a = Math.sin(x + phase);
      const b = -cos;
      const res = sin * Math.cos(x + phase + (flip ? PI : 0));
      const r = Math.hypot(a, b);
      return Math.asin(a / r) + Math.asin(Math.min(1, Math.max(-1, res / r))) + PI;
    }
    const phase = sin < 0 ? PI : 0;
    const a = Math.cos(x + phase);
    const b = -sin;
    const res = cos * Math.sin(x + phase + (flip ? 0 : PI));
    const r = Math.hypot(a, b);
    return Math.asin(a / r) + Math.asin(Math.min(1, Math.max(-1, res / r))) + PI / 2;
  };
  const base = (p.angle - 45) * DEGREE;
  const shift = -10 * p.spacing;
  const period = 2 * PI * unit;
  return upright
    ? {
        // Seen along the second direction, across runs against x.
        angle: base + PI / 2,
        from: PI * unit - shift,
        step: PI * unit,
        bend: (k, along) => -wave((along - shift) / unit, k % 2 !== 0) * unit,
        fine: unit / 2,
        period,
      }
    : {
        angle: base,
        from: shift,
        step: PI * unit,
        bend: (k, along) => wave((along - shift) / unit, k % 2 === 0) * unit,
        fine: unit / 2,
        period,
      };
}

function honeycomb(p: FillPlan, at: FillPlace): Family {
  const step = p.spacing / p.density;
  const side = (step * 2) / Math.sqrt(3);
  const short = step / Math.sqrt(3);
  const inset = p.spacing / 2;
  const slip = inset / Math.sqrt(3);
  const period = 2 * (short + side);
  const wide = step - 2 * inset;
  return {
    angle: -(p.angle + (at.layer % 3) * 60) * DEGREE,
    from: 0,
    step,
    bend: (k, along) => {
      const y = along - Math.floor(along / period) * period;
      // From one side to the other, along it, back, and along that.
      let f: number;
      if (y < slip) f = 1;
      else if (y < short - slip) f = 1 - (y - slip) / (short - 2 * slip);
      else if (y < short + side + slip) f = 0;
      else if (y < 2 * short + side - slip) f = (y - short - side - slip) / (short - 2 * slip);
      else f = 1;
      return inset + wide * (k % 2 ? 1 - f : f);
    },
    fine: short / 3,
    period,
    corners: () => [slip, short - slip, short + side + slip, 2 * short + side - slip],
  };
}

/** Straight lines that turn by a right angle every few layers, with bends in between. */
function crosshatch(p: FillPlan, at: FillPlace): Family {
  const step = (p.spacing / p.density) * 1.08;
  const ratio = p.density < 0.3 ? Math.min(1, Math.max(0.2, 1 - Math.exp(-5 * p.density))) : 1;
  const turning = step * 0.4;
  const steady = step * ratio;
  const period = turning + steady;
  const z = at.z + steady / 2 + turning;
  const rest = z - Math.floor(z / period) * period;
  let across = z - Math.floor(z / (2 * period)) * 2 * period < period;
  const base = p.angle * DEGREE;
  const progress = (rest - steady) / turning;
  if (progress < 0) return { angle: base + (across ? Math.PI / 2 : 0), from: 0, step };
  if (progress >= 0.5) across = !across;
  const grade = progress < 0.5 ? (progress + 0.1) * 2 : (1.1 - progress) * 2;
  const length = 2 * step;
  const off = (grade * length) / 8;
  return {
    angle: base + (across ? Math.PI / 2 : 0),
    from: 0,
    step,
    bend: (k, along) => {
      const x = along + (k % 2 ? step : 0);
      const y = Math.abs(((x / length) % 1) + 1) % 1;
      // Up around a quarter of the way, down around three quarters.
      const d = Math.abs(y - 0.5) * length - length / 4;
      return (
        (y < 0.5 ? 1 : -1) *
        off *
        Math.min(1, Math.max(0, (length / 4 - Math.abs(d)) / Math.max(1e-6, length / 4 - off)))
      );
    },
    fine: step / 6,
    period: length,
    corners: () => [
      length / 4 - off,
      length / 4 + off,
      (3 * length) / 4 - off,
      (3 * length) / 4 + off,
    ],
  };
}
