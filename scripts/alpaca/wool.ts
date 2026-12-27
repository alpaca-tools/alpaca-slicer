/** Wool: locks that lie on a body side by side. Each is wound into a curl, or hangs down as a strand. */
import {
  abs,
  atan2,
  chance,
  clamp,
  cos,
  cross,
  floor,
  hypot,
  max,
  mix,
  outward,
  PI,
  sin,
  smooth,
  unit,
  type V,
} from './shapes.ts';

interface Fleece {
  /** How high the wool stands at a point near the body, from about -0.2 between locks to 1 on top of one. */
  at(p: V): number;
}
/** How long and how wide a strand is, compared to a curl. */
const LONG = 1.75,
  SLIM = 0.66;
/**
 * Scatters locks on a body so evenly that they fill it, `size(p)` mm from one to the next. `body` is how far the
 * bare skin is, `low` and `high` the room to look at, `tries` how often a place is drawn, and `hangs(p)` where the
 * wool hangs down in strands instead of curling up.
 */
export function fleeceOn(
  body: (p: V) => number,
  size: (p: V) => number,
  hangs: (p: V) => boolean,
  low: V,
  high: V,
  tries: number,
  seed: number,
): Fleece {
  const locks: number[][] = [];
  const CELL = 5,
    n = low.map((l, i) => Math.ceil((high[i] - l) / CELL));
  const near: number[][] = Array.from({ length: n[0] * n[1] * n[2] }, () => []);
  const cell = (x: number, y: number, z: number) => {
    const i = floor((x - low[0]) / CELL),
      j = floor((y - low[1]) / CELL),
      k = floor((z - low[2]) / CELL);
    return i < 0 || j < 0 || k < 0 || i >= n[0] || j >= n[1] || k >= n[2]
      ? -1
      : i + n[0] * (j + n[1] * k);
  };
  /** Where a point is in a lock: across, down, out of the wool, all by its size. */
  const own = (l: number[], p: V): V => {
    const x = (p[0] - l[0]) / l[3],
      y = (p[1] - l[1]) / l[3],
      z = (p[2] - l[2]) / l[3];
    const a = x * l[4] + y * l[5] + z * l[6],
      b = x * l[7] + y * l[8] + z * l[9],
      c = x * l[13] + y * l[14] + z * l[15];
    if (!l[12]) return [a, b, c];
    const v = b / LONG;
    // It swings to one side and back, and gets slimmer to its tip.
    return [(a / SLIM + l[10] * 0.34 * sin(v * 4.2)) / (1 - 0.3 * clamp(v, -0.6, 0.8)), v, c];
  };
  for (let t = 0; t < tries; t++) {
    let p: V = [
      mix(low[0], high[0], chance(t, seed, 1)),
      mix(low[1], high[1], chance(t, seed, 2)),
      mix(low[2], high[2], chance(t, seed, 3)),
    ];
    let d = body(p);
    if (abs(d) > 14) continue;
    let way: V = [0, 0, 1];
    for (let i = 0; i < 3; i++) {
      way = outward(body, p, d);
      p = [p[0] - way[0] * d, p[1] - way[1] * d, p[2] - way[2] * d];
      d = body(p);
    }
    const at = cell(p[0], p[1], p[2]);
    if (abs(d) > 0.4 || at < 0) continue;
    // Some locks are larger than others.
    const big = size(p) * (0.84 + 0.32 * chance(t, seed, 4)),
      hang = hangs(p);
    const u = unit(abs(way[2]) > 0.96 ? cross(way, [1, 0, 0]) : cross(way, [0, 0, 1])),
      w = cross(way, u);
    const lock = [
      p[0],
      p[1],
      p[2],
      big,
      ...u,
      ...w,
      chance(t, seed, 5) < 0.5 ? 1 : -1,
      6.28 * chance(t, seed, 6),
      hang ? 1 : 0,
      ...way,
    ];
    let free = true;
    for (const id of near[at]) {
      const l = locks[id];
      if (
        hypot(...own(l, p)) < 0.46 * (1 + big / l[3]) ||
        (hang !== !!l[12] && hypot(...own(lock, [l[0], l[1], l[2]])) < 0.8)
      ) {
        free = false;
        break;
      }
    }
    if (!free) continue;
    locks.push(lock);
    // Every cell knows the locks that may be the nearest or the next one for a point in it.
    const far = big * 1.3 * (hang ? LONG : 1) + CELL;
    for (let k = floor((p[2] - far - low[2]) / CELL); k <= (p[2] + far - low[2]) / CELL; k++)
      for (let j = floor((p[1] - far - low[1]) / CELL); j <= (p[1] + far - low[1]) / CELL; j++)
        for (let i = floor((p[0] - far - low[0]) / CELL); i <= (p[0] + far - low[0]) / CELL; i++)
          if (i >= 0 && j >= 0 && k >= 0 && i < n[0] && j < n[1] && k < n[2])
            near[i + n[0] * (j + n[1] * k)].push(locks.length - 1);
  }
  return {
    at(p) {
      const here = cell(p[0], p[1], p[2]);
      if (here < 0) return 0;
      let best = 9,
        next = 9,
        l = locks[0],
        a = 0,
        b = 0;
      for (const id of near[here]) {
        const o = locks[id],
          q = own(o, p),
          d = hypot(q[0], q[1], q[2]);
        if (d < best) {
          next = best;
          best = d;
          l = o;
          a = q[0];
          b = q[1];
        } else if (d < next) next = d;
      }
      if (best > 1.2) return 0;
      const edge = next - best;
      if (l[12]) {
        // A strand: a few cords side by side, highest above its tip.
        const cords = 0.5 - 0.5 * cos(a * 2 * PI * 2.3 + l[11]);
        return (
          max(0, 1 - 1.5 * best * best) * (1 + 0.35 * b) -
          CORDS * cords * smooth(0, 0.2, edge) -
          CREASE * (1 - smooth(0, 0.24, edge))
        );
      }
      const r = hypot(a, b),
        wave = cos(l[10] * atan2(b, a) + r * TURNS * 2 * PI + l[11]);
      return (
        max(0, 1 - 1.9 * best * best) -
        SPIRAL * (0.5 - 0.5 * wave) * smooth(0.05, 0.17, r) * smooth(0.02, 0.22, edge) -
        CREASE * (1 - smooth(0, 0.24, edge))
      );
    },
  };
}
/** How often the spiral goes around within the size of a lock, how deep it is, and how deep the crease around it. */
const TURNS = 2.2,
  SPIRAL = 0.34,
  CREASE = 0.18,
  CORDS = 0.3;
