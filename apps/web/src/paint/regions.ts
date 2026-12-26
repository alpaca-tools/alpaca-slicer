/** Where paint goes: shapes in space, in millimetres on the plate. */

/** Three corners one after the other, nine numbers. */
export type Triangle = ArrayLike<number>;
export type Point = ArrayLike<number>;

export interface Region {
  /** 0 when nothing of the triangle is inside, 2 when all of it is, else 1. `up`: it looks upward. */
  covers(t: Triangle, up: boolean): 0 | 1 | 2;
  has(x: number, y: number, z: number): boolean;
}

export const everywhere: Region = { covers: () => 2, has: () => true };

/** Heights that are nearer than this are the same one. */
const SAME = 1e-4;

/** The layers between two heights. */
export const between = (low: number, high: number): Region => ({
  covers(t, up) {
    const top = Math.max(t[2], t[5], t[8]);
    const bottom = Math.min(t[2], t[5], t[8]);
    // A flat face on a border belongs to the layers on its solid side: a top to those below it.
    if (top - bottom < SAME) {
      const within = up
        ? top > low + SAME && top <= high + SAME
        : top >= low - SAME && top < high - SAME;
      return within ? 2 : 0;
    }
    if (top <= low + SAME || bottom >= high - SAME) return 0;
    return bottom >= low - SAME && top <= high + SAME ? 2 : 1;
  },
  has: (_x, _y, z) => z >= low && z <= high,
});

export function box(min: Point, max: Point): Region {
  const inside = (x: number, y: number, z: number) =>
    x >= min[0] && x <= max[0] && y >= min[1] && y <= max[1] && z >= min[2] && z <= max[2];
  return {
    covers(t) {
      for (let k = 0; k < 3; k++)
        if (
          Math.max(t[k], t[3 + k], t[6 + k]) < min[k] ||
          Math.min(t[k], t[3 + k], t[6 + k]) > max[k]
        )
          return 0;
      const all = [0, 3, 6].every((i) => inside(t[i], t[i + 1], t[i + 2]));
      return all ? 2 : 1;
    },
    has: inside,
  };
}

export const both = (a: Region, b: Region): Region => ({
  covers(t, up) {
    const one = a.covers(t, up);
    return one ? (Math.min(one, b.covers(t, up)) as 0 | 1 | 2) : 0;
  },
  has: (x, y, z) => a.has(x, y, z) && b.has(x, y, z),
});

/** The distance from a point to a straight line between two others, squared. */
function apart(p: Point, i: number, a: Point, d: number[], dd: number): number {
  const x = p[i] - a[0];
  const y = p[i + 1] - a[1];
  const z = p[i + 2] - a[2];
  const t = dd ? Math.min(1, Math.max(0, (x * d[0] + y * d[1] + z * d[2]) / dd)) : 0;
  return (x - t * d[0]) ** 2 + (y - t * d[1]) ** 2 + (z - t * d[2]) ** 2;
}

/** The distance between a side of a triangle and the line from `a` along `d`, squared. */
function sideApart(t: Triangle, i: number, j: number, a: Point, d: number[], dd: number): number {
  const e = [t[j] - t[i], t[j + 1] - t[i + 1], t[j + 2] - t[i + 2]];
  const r = [t[i] - a[0], t[i + 1] - a[1], t[i + 2] - a[2]];
  const ee = e[0] * e[0] + e[1] * e[1] + e[2] * e[2];
  if (!ee) return apart(t, i, a, d, dd);
  const er = e[0] * r[0] + e[1] * r[1] + e[2] * r[2];
  const ed = e[0] * d[0] + e[1] * d[1] + e[2] * d[2];
  const dr = d[0] * r[0] + d[1] * r[1] + d[2] * r[2];
  const clamp = (v: number) => Math.min(1, Math.max(0, v));
  const flat = ee * dd - ed * ed;
  let s = flat > 1e-12 * ee * dd ? clamp((ed * dr - er * dd) / flat) : 0;
  let q = dd ? (ed * s + dr) / dd : 0;
  if (q < 0 || q > 1 || !dd) {
    q = clamp(q);
    s = clamp((ed * q - er) / ee);
  }
  return (
    (r[0] + s * e[0] - q * d[0]) ** 2 +
    (r[1] + s * e[1] - q * d[1]) ** 2 +
    (r[2] + s * e[2] - q * d[2]) ** 2
  );
}

/** Whether the point straight above or below `p` on the triangle's plane is inside it and near enough. */
function touches(t: Triangle, p: Point, rr: number): boolean {
  const u = [t[3] - t[0], t[4] - t[1], t[5] - t[2]];
  const v = [t[6] - t[0], t[7] - t[1], t[8] - t[2]];
  const w = [p[0] - t[0], p[1] - t[1], p[2] - t[2]];
  const n = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]];
  const nn = n[0] * n[0] + n[1] * n[1] + n[2] * n[2];
  if (!nn) return false;
  const off = w[0] * n[0] + w[1] * n[1] + w[2] * n[2];
  if (off * off > rr * nn) return false;
  const along = (a: number[], b: number[]) =>
    (a[1] * b[2] - a[2] * b[1]) * n[0] +
    (a[2] * b[0] - a[0] * b[2]) * n[1] +
    (a[0] * b[1] - a[1] * b[0]) * n[2];
  const b = along(w, v);
  const c = along(u, w);
  return b >= 0 && c >= 0 && b + c <= nn;
}

/** All that is nearer than `radius` to the way from `a` to `b`: a ball that is moved. */
export function ball(a: Point, b: Point, radius: number): Region {
  const rr = radius * radius;
  const d = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
  const dd = d[0] * d[0] + d[1] * d[1] + d[2] * d[2];
  return {
    covers(t) {
      let inside = 0;
      for (let i = 0; i < 9; i += 3) if (apart(t, i, a, d, dd) <= rr) inside++;
      if (inside) return inside === 3 ? 2 : 1;
      const near =
        sideApart(t, 0, 3, a, d, dd) <= rr ||
        sideApart(t, 3, 6, a, d, dd) <= rr ||
        sideApart(t, 6, 0, a, d, dd) <= rr ||
        touches(t, a, rr) ||
        touches(t, b, rr);
      return near ? 1 : 0;
    },
    has: (x, y, z) => apart([x, y, z], 0, a, d, dd) <= rr,
  };
}

/** All that is nearer than `radius` to a line through several points. */
export function along(points: Point[], radius: number): Region {
  const balls = points.map((p, i) => ball(points[Math.max(0, i - 1)], p, radius));
  return {
    covers(t, up) {
      let most: 0 | 1 | 2 = 0;
      for (const b of balls) {
        const covered = b.covers(t, up);
        if (covered === 2) return 2;
        if (covered) most = 1;
      }
      return most;
    },
    has: (x, y, z) => balls.some((b) => b.has(x, y, z)),
  };
}

/** How far a point is from a triangle. */
export function distanceTo(t: Triangle, p: Point): number {
  if (touches(t, p, Number.MAX_VALUE)) {
    const u = [t[3] - t[0], t[4] - t[1], t[5] - t[2]];
    const v = [t[6] - t[0], t[7] - t[1], t[8] - t[2]];
    const n = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]];
    const off = (p[0] - t[0]) * n[0] + (p[1] - t[1]) * n[1] + (p[2] - t[2]) * n[2];
    return Math.abs(off) / Math.hypot(...n);
  }
  let least = Infinity;
  for (let i = 0; i < 9; i += 3) {
    const j = (i + 3) % 9;
    const d = [t[j] - t[i], t[j + 1] - t[i + 1], t[j + 2] - t[i + 2]];
    const dd = d[0] ** 2 + d[1] ** 2 + d[2] ** 2;
    least = Math.min(least, apart(p, 0, [t[i], t[i + 1], t[i + 2]], d, dd));
  }
  return Math.sqrt(least);
}

/** What a round brush covers on its way from `a` to `b` for someone who looks along `way`. */
export function disc(a: Point, b: Point, radius: number, way: Point): Region {
  // Everything is pushed along the view onto the plane through `a`, where the brush is a ball again.
  const length = Math.hypot(way[0], way[1], way[2]) || 1;
  const w = [way[0] / length, way[1] / length, way[2] / length];
  const flat = (p: Point, i: number, out: number[]) => {
    const off = (p[i] - a[0]) * w[0] + (p[i + 1] - a[1]) * w[1] + (p[i + 2] - a[2]) * w[2];
    for (let k = 0; k < 3; k++) out[i + k] = p[i + k] - off * w[k];
    return out;
  };
  const pushed = ball(a, flat(b, 0, [0, 0, 0]), radius);
  const t9 = new Array<number>(9);
  return {
    covers(t, up) {
      for (let i = 0; i < 9; i += 3) flat(t, i, t9);
      return pushed.covers(t9, up);
    },
    has(x, y, z) {
      const [px, py, pz] = flat([x, y, z], 0, [0, 0, 0]);
      return pushed.has(px, py, pz);
    },
  };
}
