/** Makes one closed body out of several that stick in each other. For bodies of few faces. */
import type { V } from './shapes.ts';
import { flaws, type Mesh, simplify } from './solid.ts';

export interface Shell {
  points: V[];
  /** Three points each, counter-clockwise seen from outside. */
  faces: V[];
}

export const sub = (a: V, b: V): V => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
export const dot = (a: V, b: V) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
export const cross = (a: V, b: V): V => [
  a[1] * b[2] - a[2] * b[1],
  a[2] * b[0] - a[0] * b[2],
  a[0] * b[1] - a[1] * b[0],
];
const mix = (a: V, b: V, t: number): V => [
  a[0] + (b[0] - a[0]) * t,
  a[1] + (b[1] - a[1]) * t,
  a[2] + (b[2] - a[2]) * t,
];

export const middleOf = (points: V[]): V => {
  const at = (k: 0 | 1 | 2) => points.reduce((sum, p) => sum + p[k], 0) / points.length;
  return [at(0), at(1), at(2)];
};

interface Plane {
  n: V;
  d: number;
}
interface Face extends Plane {
  corners: V[];
}
const NEAR = 1e-6;

const planeOf = (a: V, b: V, c: V): Plane => {
  const n = cross(sub(b, a), sub(c, a));
  const long = Math.hypot(...n);
  const unit: V = [n[0] / long, n[1] / long, n[2] / long];
  return { n: unit, d: dot(unit, a) };
};
const above = ({ n, d }: Plane, p: V) => dot(n, p) - d;

/** The two sides of a flat piece that a plane goes through, or the piece itself. */
function split(piece: V[], plane: Plane): V[][] {
  const at = piece.map((p) => above(plane, p));
  if (at.every((v) => v < NEAR) || at.every((v) => v > -NEAR)) return [piece];
  const [over, under]: [V[], V[]] = [[], []];
  piece.forEach((p, i) => {
    const j = (i + 1) % piece.length;
    if (at[i] > -NEAR) over.push(p);
    if (at[i] < NEAR) under.push(p);
    if ((at[i] > NEAR && at[j] < -NEAR) || (at[i] < -NEAR && at[j] > NEAR)) {
      const cut = mix(p, piece[j], at[i] / (at[i] - at[j]));
      over.push(cut);
      under.push(cut);
    }
  });
  return [over, under];
}

const inOnePlane = (a: Plane, b: Face) => b.corners.every((p) => Math.abs(above(a, p)) < NEAR);
/** The planes that stand on the edges of a face, and look out of it. */
const walls = ({ corners, n }: Face): Plane[] =>
  corners.map((a, i) => {
    const out = cross(sub(corners[(i + 1) % 3], a), n);
    const long = Math.hypot(...out);
    const unit: V = [out[0] / long, out[1] / long, out[2] / long];
    return { n: unit, d: dot(unit, a) };
  });

const facesOf = ({ points, faces }: Shell) =>
  faces.map((f): Face => {
    const corners = f.map((v) => points[v]);
    return { corners, ...planeOf(corners[0], corners[1], corners[2]) };
  });

/** Whether a point is on the surface of a body, give or take what fusing moves it. */
export const touches = (shell: Shell, p: V) =>
  facesOf(shell).some(
    (f) => Math.abs(above(f, p)) < 0.05 && walls(f).every((w) => above(w, p) < 0.05),
  );

const apart = (a: V[], b: V[]) =>
  [0, 1, 2].some((k) => {
    const [p, q] = [a.map((v) => v[k]), b.map((v) => v[k])];
    return Math.min(...p) > Math.max(...q) + NEAR || Math.min(...q) > Math.max(...p) + NEAR;
  });

/** A direction that no edge of a drawing has. */
const RAY: V = [0.5377, 0.3129, 0.7831];

/** Whether a piece in a face of one body is hidden by another body, or already part of its surface. */
function hidden(piece: V[], of: Face, body: Face[], first: boolean): boolean {
  const middle = middleOf(piece);
  let inside = false;
  for (const face of body) {
    const away = above(face, middle);
    const beside = walls(face);
    if (Math.abs(away) < NEAR && inOnePlane(of, face)) {
      if (beside.some((w) => above(w, middle) > 0)) continue;
      // Both have this piece: it stays once, or not at all when they only touch.
      return first || dot(of.n, face.n) < 0;
    }
    const along = -away / dot(face.n, RAY);
    if (along <= 0) continue;
    const hit = mix(middle, [middle[0] + RAY[0], middle[1] + RAY[1], middle[2] + RAY[2]], along);
    if (beside.every((w) => above(w, hit) < 0)) inside = !inside;
  }
  return inside;
}

export function fuse(shells: Shell[]): Mesh {
  const bodies = shells.map(facesOf);
  const pieces: V[][] = [];
  bodies.forEach((body, i) => {
    for (const face of body) {
      let own = [face.corners];
      bodies.forEach((other, j) => {
        if (i === j) return;
        for (const cutter of other) {
          if (apart(face.corners, cutter.corners)) continue;
          const planes = inOnePlane(face, cutter) ? walls(cutter) : [cutter];
          for (const plane of planes)
            own = own.flatMap((p) => (apart(p, cutter.corners) ? [p] : split(p, plane)));
        }
      });
      pieces.push(
        ...own.filter((p) => !bodies.some((b, j) => i !== j && hidden(p, face, b, j < i))),
      );
    }
  });

  // Points that are the same, and edges that end in the middle of others.
  const points: V[] = [];
  const idOf = (p: V) => {
    const found = points.findIndex((q) => Math.hypot(...sub(p, q)) < 1e-4);
    return found < 0 ? points.push(p) - 1 : found;
  };
  const loops = pieces.map((p) => p.map(idOf).filter((v, i, all) => v !== all.at(i - 1)));
  const faces: number[] = [];
  for (const loop of loops) {
    if (loop.length < 3) continue;
    const full = loop.flatMap((a, i) => {
      const b = loop[(i + 1) % loop.length];
      const way = sub(points[b], points[a]);
      const long = dot(way, way);
      const between = points.flatMap((p, v) => {
        const t = dot(sub(p, points[a]), way) / long;
        if (v === a || v === b || t <= 0 || t >= 1) return [];
        return Math.hypot(...sub(p, mix(points[a], points[b], t))) < 1e-4 ? [{ v, t }] : [];
      });
      return [a, ...between.sort((p, q) => p.t - q.t).map((p) => p.v)];
    });
    if (full.length === 3) {
      faces.push(...full);
      continue;
    }
    const middle = points.push(middleOf(loop.map((v) => points[v]))) - 1;
    full.forEach((v, i) => {
      faces.push(middle, v, full[(i + 1) % full.length]);
    });
  }
  const mesh: Mesh = {
    points: Float64Array.from(points.flat()),
    faces: Int32Array.from(faces),
  };
  if (flaws(mesh)) throw new Error(`The bodies don’t fuse: ${flaws(mesh)} edges don’t fit.`);
  // What was cut without need grows together again.
  return simplify(mesh, 0, 0.01);
}
