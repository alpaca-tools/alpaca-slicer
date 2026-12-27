/** Bodies as functions: below zero inside, above outside, about the way to the surface in mm. */
export type V = readonly [x: number, y: number, z: number];
export const { abs, atan2, cos, floor, hypot, max, min, PI, sin } = Math;
export const minus = (a: V, b: V): V => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
export const cross = (a: V, b: V): V => [
  a[1] * b[2] - a[2] * b[1],
  a[2] * b[0] - a[0] * b[2],
  a[0] * b[1] - a[1] * b[0],
];
export const unit = (a: V): V => {
  const l = hypot(a[0], a[1], a[2]) || 1;
  return [a[0] / l, a[1] / l, a[2] / l];
};
export const clamp = (v: number, lo = 0, hi = 1) => min(max(v, lo), hi);
export const smooth = (a: number, b: number, v: number) => {
  const t = clamp((v - a) / (b - a));
  return t * t * (3 - 2 * t);
};

/** Turns a point around an axis through `c`. To turn a BODY by +a, turn the point by −a. */
export const turnZ = (p: V, a: number, c: V = [0, 0, 0]): V => {
  const [x, y, s, k] = [p[0] - c[0], p[1] - c[1], sin(a), cos(a)];
  return [c[0] + x * k - y * s, c[1] + x * s + y * k, p[2]];
};
export const turnY = (p: V, a: number, c: V = [0, 0, 0]): V => {
  const [x, z, s, k] = [p[0] - c[0], p[2] - c[2], sin(a), cos(a)];
  return [c[0] + x * k + z * s, p[1], c[2] - x * s + z * k];
};
export const ball = (p: V, c: V, r: number) => hypot(p[0] - c[0], p[1] - c[1], p[2] - c[2]) - r;
export function egg(p: V, c: V, r: V): number {
  const x = p[0] - c[0],
    y = p[1] - c[1],
    z = p[2] - c[2];
  const a = hypot(x / r[0], y / r[1], z / r[2]);
  const b = hypot(x / r[0] ** 2, y / r[1] ** 2, z / r[2] ** 2);
  return b < 1e-9 ? -min(r[0], r[1], r[2]) : (a * (a - 1)) / b;
}
/** A round rod from `a` to `b`, `from` thick (radius) at a and `to` at b. */
export function rod(p: V, a: V, b: V, from: number, to = from): number {
  const dx = p[0] - a[0],
    dy = p[1] - a[1],
    dz = p[2] - a[2],
    wx = b[0] - a[0],
    wy = b[1] - a[1],
    wz = b[2] - a[2];
  const t = clamp((dx * wx + dy * wy + dz * wz) / (wx * wx + wy * wy + wz * wz || 1));
  return hypot(dx - wx * t, dy - wy * t, dz - wz * t) - from - (to - from) * t;
}
/** A box with its middle at `c`, half its size, all edges rounded by `r`. */
export function box(p: V, c: V, half: V, r = 0): number {
  const x = abs(p[0] - c[0]) - half[0] + r,
    y = abs(p[1] - c[1]) - half[1] + r,
    z = abs(p[2] - c[2]) - half[2] + r;
  return hypot(max(x, 0), max(y, 0), max(z, 0)) + min(max(x, y, z), 0) - r;
}
/** An upright cylinder (axis z) with edges rounded by `r`. */
export function drum(p: V, c: V, radius: number, half: number, r = 0): number {
  const a = hypot(p[0] - c[0], p[1] - c[1]) - radius + r,
    z = abs(p[2] - c[2]) - half + r;
  return hypot(max(a, 0), max(z, 0)) + min(max(a, z), 0) - r;
}
/** Both together with a soft seam `k` mm wide. */
export function join(k: number, ...all: number[]): number {
  let a = all[0];
  for (let i = 1; i < all.length; i++) {
    const b = all[i],
      h = max(k - abs(a - b), 0);
    a = min(a, b) - ((h * h) / k) * 0.25;
  }
  return a;
}
/** The first without the second, soft edge. */
export const without = (k: number, body: number, hole: number) => {
  const h = max(k - abs(-body - hole), 0);
  return max(body, -hole) + ((h * h) / k) * 0.25;
};
/** What both share, soft edge. */
export const common = (k: number, a: number, b: number) => {
  const h = max(k - abs(a - b), 0);
  return max(a, b) + ((h * h) / k) * 0.25;
};

/** Only works out a body near to it: far from the ball around it the way to that ball is enough. */
export const near = (p: V, c: V, r: number, body: () => number, from = 6) => {
  const d = hypot(p[0] - c[0], p[1] - c[1], p[2] - c[2]) - r;
  return d > from ? d : body();
};

export const chance = (i: number, j: number, k: number) => {
  const v = sin(i * 127.1 + j * 311.7 + k * 74.7) * 43758.5453;
  return v - floor(v);
};
export const mix = (a: number, b: number, t: number) => a + (b - a) * t;
/** A flat outline `d` (distance in the plane) as a slab between two heights. */
export const slab = (d: number, z: number, from: number, to: number) => {
  const h = max(from - z, z - to);
  return min(max(d, h), 0) + hypot(max(d, 0), max(h, 0));
};
export const rect = (x: number, y: number, a: number, b: number, r = 0) => {
  const u = abs(x) - a + r,
    v = abs(y) - b + r;
  return hypot(max(u, 0), max(v, 0)) + min(max(u, v), 0) - r;
};
export const line = (x: number, y: number, ax: number, ay: number, bx: number, by: number) => {
  const wx = bx - ax,
    wy = by - ay,
    t = clamp(((x - ax) * wx + (y - ay) * wy) / (wx * wx + wy * wy || 1));
  return hypot(x - ax - wx * t, y - ay - wy * t);
};
/** The way out of a body, from its distance. */
export const outward = (f: (p: V) => number, p: V, d = f(p), e = 0.3): V =>
  unit([
    f([p[0] + e, p[1], p[2]]) - d,
    f([p[0], p[1] + e, p[2]]) - d,
    f([p[0], p[1], p[2] + e]) - d,
  ]);
