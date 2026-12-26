/**
 * Makes the example model, an alpaca with glasses: `node scripts/alpaca.ts [out.3mf]`. The body is described by
 * a function that says how far away its surface is, and is meant to print without supports.
 */
import { writeFileSync } from 'node:fs';
import { strToU8, zipSync } from 'fflate';

type V = readonly [x: number, y: number, z: number];
const { abs, cos, floor, hypot, max, min, PI, sin } = Math;

const minus = (a: V, b: V): V => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const dot = (a: V, b: V) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a: V, b: V): V => [
  a[1] * b[2] - a[2] * b[1],
  a[2] * b[0] - a[0] * b[2],
  a[0] * b[1] - a[1] * b[0],
];
const clamp = (v: number, lo = 0, hi = 1) => min(max(v, lo), hi);

// ---- bodies: below zero inside, above outside ----

function egg(p: V, c: V, r: V): number {
  const [x, y, z] = minus(p, c);
  const a = hypot(x / r[0], y / r[1], z / r[2]);
  const b = hypot(x / r[0] ** 2, y / r[1] ** 2, z / r[2] ** 2);
  return b < 1e-9 ? -min(...r) : (a * (a - 1)) / b;
}
/** From `a` to `b`, thicker or thinner towards the end. */
function rod(p: V, a: V, b: V, from: number, to = from): number {
  const [d, way] = [minus(p, a), minus(b, a)];
  const t = clamp(dot(d, way) / dot(way, way));
  return hypot(d[0] - way[0] * t, d[1] - way[1] * t, d[2] - way[2] * t) - from - (to - from) * t;
}
/** A box with round edges along x, given its middle and half its size. */
function slab(p: V, c: V, half: V, round: number): number {
  const y = abs(p[1] - c[1]) - half[1] + round;
  const z = abs(p[2] - c[2]) - half[2] + round;
  const flat = hypot(max(y, 0), max(z, 0)) + min(max(y, z), 0) - round;
  const x = abs(p[0] - c[0]) - half[0];
  return min(max(flat, x), 0) + hypot(max(flat, 0), max(x, 0));
}
/** Both together, with a soft seam. */
function join(k: number, ...all: number[]): number {
  return all.reduce((a, b) => min(a, b) - (max(k - abs(a - b), 0) ** 2 / k) * 0.25);
}
/** The first without the second, with a soft edge. */
const without = (k: number, body: number, hole: number) => -join(k, -body, hole);

const part = (v: number) => 0.2 + 0.6 * (v - floor(v));
/** Curls on a body, `high` at most: each is a point scattered in space that pushes out what is near to it. */
function curly(body: number, p: V, size: number, high: number): number {
  if (abs(body) > 2 * high) return body;
  const [x, y, z] = [p[0] / size, p[1] / size, p[2] / size];
  let near = 1;
  for (let i = floor(x) - 1; i <= x + 1; i++)
    for (let j = floor(y) - 1; j <= y + 1; j++)
      for (let k = floor(z) - 1; k <= z + 1; k++) {
        const noise = sin(i * 127.1 + j * 311.7 + k * 74.7) * 43758.5453;
        const dx = i + part(noise) - x;
        const dy = j + part(noise * 7.13) - y;
        const dz = k + part(noise * 13.77) - z;
        near = min(near, dx * dx + dy * dy + dz * dz);
      }
  return body - high * (1 - near);
}

/** The alpaca looks along x and stands on z = 0. */
function alpaca(point: V): number {
  // Left and right are the same, but for the wool.
  const p: V = [point[0], abs(point[1]), point[2]];
  const body = join(
    5,
    egg(p, [-10, 0, 11], [17, 13, 14.5]),
    egg(p, [2, 0, 11], [10.5, 11, 17]),
    rod(p, [3, 0, 20], [6, 0, 36], 9, 8),
    egg(p, [-26, 0, 15], [4.6, 4.4, 5]),
  );
  const cheeks = join(
    3,
    egg(p, [7, 6.6, 38], [6.4, 4.6, 7.4]),
    egg(p, [12.4, 0, 33.4], [5, 4.6, 4.4]),
  );
  const top = join(
    2.5,
    egg(p, [7, 0, 51], [8.6, 7.6, 7]),
    egg(p, [13, 0, 50.6], [4.8, 6, 4.2]),
    egg(p, [1, 0, 46], [6.4, 7.4, 8]),
  );
  const wool = join(2, curly(join(4, body, cheeks), point, 6, 1.6), curly(top, point, 4.8, 1.8));

  const snout = join(
    3,
    egg(p, [8, 0, 42.5], [9.6, 9, 9]),
    egg(p, [17, 0, 40], [7.2, 5.5, 5.2]),
    egg(p, [20, 1.9, 38.6], [3.6, 3.2, 3.4]),
  );
  const mouth = join(
    0.5,
    rod(p, [24.5, 0, 41], [24.3, 0, 38], 0.65),
    rod(p, [24.3, 0, 38], [22.6, 4, 38.8], 0.65),
    rod(p, [24.2, 1.9, 42.2], [23.3, 2.8, 43], 0.7),
  );
  // Flat from front to back, bent inwards at the tip, and hollow in front.
  const flat: V = [p[0] * 1.35, p[1], p[2]];
  const ear = without(
    0.8,
    join(
      3,
      rod(flat, [4, 6.6, 47], [3.4, 9.6, 53.5], 2.9, 3.5),
      rod(flat, [3.4, 9.6, 53.5], [3.4, 9.7, 58], 3.5, 2.9),
      rod(flat, [3.4, 9.7, 58], [4.4, 8.4, 61.4], 2.9, 1.9),
    ),
    rod([p[0], p[1], p[2]], [5.7, 9.5, 52.4], [5.4, 9.2, 58.6], 1.7, 1.3),
  );
  const foot = rod(p, [6, 5.6, 2.6], [15.4, 6.2, 2.4], 3.6, 3.5);

  // Glasses: a frame with a lens set back in it, an eye behind it, and an arm that goes to the ear.
  const rim = slab(p, [16.7, 6, 45.4], [1.3, 5.5, 4.5], 2.2);
  const pane = slab(p, [19, 6, 45.4], [2.2, 3.9, 2.9], 1.2);
  const face = join(2, egg(p, [11, 4.6, 45], [6.4, 5.6, 5.2]), egg(p, [12, 8, 41.6], [4, 3.4, 4]));
  const glasses = min(
    without(0.2, rim, pane),
    slab(p, [16.7, 0, 46.8], [1.3, 1.6, 1.2], 0.5),
    slab(p, [10, 10.1, 47.4], [8, 1.2, 1.5], 0.5),
  );
  const eye = egg(p, [16.8, 5.7, 45.2], [1.5, 1.8, 2.1]);

  return max(
    min(
      join(0.8, wool, without(1, join(1.5, snout, without(0.2, face, pane)), mouth), foot),
      ear,
      glasses,
      eye,
    ),
    // The plate.
    -point[2],
  );
}

// ---- from the function to a surface of triangles ----

interface Mesh {
  points: V[];
  faces: Array<[number, number, number]>;
}

const STEP = 0.45;
const [LOW, HIGH]: [V, V] = [
  [-34, -18, -STEP / 2],
  [28, 18, 66],
];

const CORNERS = [0, 1, 2, 3, 4, 5, 6, 7].map((c) => [c & 1, (c >> 1) & 1, c >> 2]);
/** The two corners of each edge of a cell: four edges along each axis. */
const EDGES = [0, 1, 2].flatMap((axis) =>
  [0, 1, 2, 3].map((side) => {
    const from = ((side & 1) << ((axis + 1) % 3)) | ((side >> 1) << ((axis + 2) % 3));
    return [from, from | (1 << axis)];
  }),
);
/** The four edges around each side of a cell. */
const SIDES = [0, 1, 2].flatMap((axis) =>
  [0, 1].map((at) =>
    EDGES.flatMap((ends, e) => (ends.every((c) => ((c >> axis) & 1) === at) ? [e] : [])),
  ),
);

/** A point for every fold of the surface in a cell, and a pair of triangles across every edge. */
function surface(shift: number): Mesh {
  const low: V = [LOW[0] + shift, LOW[1] + shift * 0.7, LOW[2]];
  const n = HIGH.map((h, i) => Math.ceil((h - LOW[i]) / STEP) + 1);
  const index = (i: number, j: number, k: number) => i + n[0] * (j + n[1] * k);
  const value = new Float64Array(n[0] * n[1] * n[2]);
  // Far from the surface one look is enough for a whole block.
  const block = 6;
  const middle = ((block - 1) / 2) * STEP;
  for (let c = 0; c < n[2]; c += block)
    for (let b = 0; b < n[1]; b += block)
      for (let a = 0; a < n[0]; a += block) {
        const start: V = [low[0] + a * STEP, low[1] + b * STEP, low[2] + c * STEP];
        const about = alpaca([start[0] + middle, start[1] + middle, start[2] + middle]);
        const far = abs(about) > 4 * middle;
        for (let k = c; k < min(c + block, n[2]); k++)
          for (let j = b; j < min(b + block, n[1]); j++)
            for (let i = a; i < min(a + block, n[0]); i++)
              value[index(i, j, k)] = far
                ? about
                : alpaca([low[0] + i * STEP, low[1] + j * STEP, low[2] + k * STEP]);
      }
  const points: V[] = [];
  const faces: Mesh['faces'] = [];
  /** For each cell the point on the surface that belongs to each of its twelve edges. */
  const cells = new Map<number, Int32Array>();
  for (let k = 0; k + 1 < n[2]; k++)
    for (let j = 0; j + 1 < n[1]; j++)
      for (let i = 0; i + 1 < n[0]; i++) {
        const v = CORNERS.map(([a, b, c]) => value[index(i + a, j + b, k + c)]);
        const crossed = EDGES.map(([a, b]) => v[a] < 0 !== v[b] < 0);
        if (!crossed.includes(true)) continue;
        // Edges that the same fold of the surface goes through: two folds in a cell get a point each.
        const fold = EDGES.map((_, e) => e);
        const same = (a: number, b: number) => {
          const [from, to] = [fold[a], fold[b]];
          fold.forEach((f, e) => {
            if (f === from) fold[e] = to;
          });
        };
        for (const side of SIDES) {
          const own = side.filter((e) => crossed[e]);
          if (own.length === 2) same(own[0], own[1]);
          else if (own.length === 4)
            for (const a of own)
              for (const b of own) {
                const inner = EDGES[a].find((c) => v[c] < 0);
                if (a < b && inner === EDGES[b].find((c) => v[c] < 0)) same(a, b);
              }
        }
        const ids = new Int32Array(12).fill(-1);
        for (const f of new Set(fold.filter((_, e) => crossed[e]))) {
          const sum = [0, 0, 0];
          let count = 0;
          EDGES.forEach(([a, b], e) => {
            if (fold[e] !== f || !crossed[e]) return;
            const t = v[a] / (v[a] - v[b]);
            for (let q = 0; q < 3; q++) sum[q] += CORNERS[a][q] * (1 - t) + CORNERS[b][q] * t;
            count++;
            ids[e] = points.length;
          });
          const [x, y, z] = sum.map((s, q) => low[q] + ([i, j, k][q] + s / count) * STEP);
          points.push(onto([x, y, k ? z : 0]));
        }
        cells.set(index(i, j, k), ids);
      }
  const steps = [1, n[0], n[0] * n[1]];
  for (let k = 0; k + 1 < n[2]; k++)
    for (let j = 1; j + 1 < n[1]; j++)
      for (let i = 1; i + 1 < n[0]; i++)
        for (let axis = 0; axis < 3; axis++) {
          const at = index(i, j, k);
          const inside = value[at] < 0;
          if (inside === value[at + steps[axis]] < 0) continue;
          const quad = [3, 2, 0, 1].map((side) => {
            const [b, c] = [side & 1, side >> 1];
            const cell = at - b * steps[(axis + 1) % 3] - c * steps[(axis + 2) % 3];
            return cells.get(cell)![axis * 4 + side];
          });
          if (!inside) quad.reverse();
          faces.push([quad[0], quad[1], quad[2]], [quad[0], quad[2], quad[3]]);
        }
  return { points, faces };
}

/** The nearest place on the surface. What lies on the plate stays there. */
function onto(start: V): V {
  let p = start;
  const flat = p[2] === 0;
  for (let i = 0; i < 6; i++) {
    const d = alpaca(flat ? [p[0], p[1], 0.12] : p);
    if (flat && d < 0) break;
    const e = 0.02;
    const z = flat ? 0.12 : p[2];
    const slope: V = [
      (alpaca([p[0] + e, p[1], z]) - alpaca([p[0] - e, p[1], z])) / (2 * e),
      (alpaca([p[0], p[1] + e, z]) - alpaca([p[0], p[1] - e, z])) / (2 * e),
      flat ? 0 : (alpaca([p[0], p[1], z + e]) - alpaca([p[0], p[1], z - e])) / (2 * e),
    ];
    const length = max(dot(slope, slope), 0.2);
    const by = clamp(d / length, -0.2, 0.2) * 0.8;
    p = [p[0] - slope[0] * by, p[1] - slope[1] * by, max(p[2] - slope[2] * by, 0)];
  }
  return hypot(...minus(p, start)) < STEP ? p : start;
}

/** Edges that don't have exactly one face on either side. */
function flaws({ faces }: Mesh): number {
  const seen = new Map<string, number>();
  for (const f of faces)
    for (let i = 0; i < 3; i++) {
      const key = `${f[i]},${f[(i + 1) % 3]}`;
      seen.set(key, (seen.get(key) ?? 0) + 1);
    }
  let bad = 0;
  for (const [key, count] of seen)
    if (count !== 1 || seen.get(key.split(',').reverse().join()) !== 1) bad++;
  return bad;
}

/** Fewer triangles where the surface is even: the edge whose loss changes the least goes first. */
function simplify({ points, faces }: Mesh, wanted: number): Mesh {
  const at = points.slice();
  const around = at.map(() => new Set<number>());
  const list: Array<[number, number, number] | null> = faces.map((f) => [...f]);
  list.forEach((f, i) => {
    for (const v of f!) around[v].add(i);
  });
  // For each point the planes of its faces, summed up so that the squared distance to all is quick to tell.
  const planes = at.map(() => new Float64Array(10));
  const plane = (f: readonly number[]) => {
    const n = cross(minus(at[f[1]], at[f[0]]), minus(at[f[2]], at[f[0]]));
    const area = hypot(...n) || 1e-12;
    const [a, b, c] = n.map((v) => v / area);
    return { area, way: [a, b, c] as V, d: -(a * at[f[0]][0] + b * at[f[0]][1] + c * at[f[0]][2]) };
  };
  for (const f of faces) {
    const { area, way, d } = plane(f);
    const q = [...way, d];
    let k = 0;
    for (let i = 0; i < 4; i++)
      for (let j = i; j < 4; j++, k++) for (const v of f) planes[v][k] += q[i] * q[j] * area;
  }
  const error = (q: Float64Array, [x, y, z]: V) =>
    q[0] * x * x +
    2 * q[1] * x * y +
    2 * q[2] * x * z +
    2 * q[3] * x +
    q[4] * y * y +
    2 * q[5] * y * z +
    2 * q[6] * y +
    q[7] * z * z +
    2 * q[8] * z +
    q[9];
  const neighbours = (v: number) => {
    const all = new Set<number>();
    for (const f of around[v]) for (const w of list[f]!) if (w !== v) all.add(w);
    return all;
  };
  const best = (a: number, b: number) => {
    const q = planes[a].map((v, i) => v + planes[b][i]);
    const [onA, onB] = [at[a][2] === 0, at[b][2] === 0];
    const shares = onA === onB ? [0.5, 0, 1, 0.25, 0.75] : [onA ? 0 : 1];
    let found = { cost: Infinity, to: at[a] };
    for (const t of shares) {
      const to = at[a].map((v, i) => v + (at[b][i] - v) * t) as unknown as V;
      const cost = error(q, to) + 1e-5 * hypot(...minus(at[a], at[b]));
      if (cost < found.cost) found = { cost, to };
    }
    return { ...found, q };
  };
  // The cheapest first; an entry counts only as long as neither of its points has changed since.
  const version = new Uint32Array(at.length);
  const heap: Array<[cost: number, a: number, b: number, stamp: number]> = [];
  const swap = (i: number, j: number) => {
    [heap[i], heap[j]] = [heap[j], heap[i]];
  };
  const push = (a: number, b: number) => {
    heap.push([best(a, b).cost, a, b, version[a] + version[b]]);
    for (let i = heap.length - 1; i && heap[i][0] < heap[(i - 1) >> 1][0]; i = (i - 1) >> 1)
      swap(i, (i - 1) >> 1);
  };
  const pop = () => {
    swap(0, heap.length - 1);
    const top = heap.pop()!;
    for (let i = 0; ; ) {
      let least = i;
      for (const c of [2 * i + 1, 2 * i + 2])
        if (c < heap.length && heap[c][0] < heap[least][0]) least = c;
      if (least === i) return top;
      swap(i, least);
      i = least;
    }
  };
  for (const f of faces)
    for (let i = 0; i < 3; i++) if (f[i] < f[(i + 1) % 3]) push(f[i], f[(i + 1) % 3]);
  let left = faces.length;
  while (left > wanted && heap.length) {
    const [, a, b, stamp] = pop();
    if (!around[a].size || !around[b].size || stamp !== version[a] + version[b]) continue;
    const shared = [...around[a]].filter((f) => around[b].has(f));
    const near = neighbours(b);
    if (shared.length !== 2 || [...neighbours(a)].filter((v) => near.has(v)).length !== 2) continue;
    const { to, q } = best(a, b);
    const kept = [...around[a], ...around[b]].filter((f) => !shared.includes(f));
    const before = kept.map((f) => plane(list[f]!).way);
    const [oldA, oldB] = [at[a], at[b]];
    at[a] = at[b] = to;
    const fine = kept.every((f, i) => {
      const now = plane(list[f]!);
      return now.area > 1e-3 && dot(now.way, before[i]) > 0.6;
    });
    [at[a], at[b]] = [oldA, oldB];
    if (!fine) continue;
    at[a] = to;
    planes[a] = q;
    for (const f of shared) {
      for (const v of list[f]!) around[v].delete(f);
      list[f] = null;
    }
    for (const f of around[b]) {
      list[f] = list[f]!.map((v) => (v === b ? a : v)) as [number, number, number];
      around[a].add(f);
    }
    around[b].clear();
    left -= 2;
    version[a]++;
    for (const v of neighbours(a)) push(a, v);
  }
  const ids = new Map<number, number>();
  const id = (v: number) => ids.get(v) ?? ids.set(v, ids.size).get(v)!;
  const rest = list.filter((f) => f !== null).map((f) => f.map(id) as [number, number, number]);
  return { points: [...ids.keys()].map((v) => at[v]), faces: rest };
}

// ---- the file ----

/** The file is smaller than the alpaca above, 50 mm high. */
const SIZE = 0.8;

function file({ points, faces }: Mesh): Uint8Array {
  // It looks at whoever opens it, a little to the side.
  const turn = (-128 * PI) / 180;
  const turned = points.map(
    ([x, y, z]): V => [
      SIZE * (x * cos(turn) - y * sin(turn)),
      SIZE * (x * sin(turn) + y * cos(turn)),
      SIZE * z,
    ],
  );
  const round = (v: number) => Number(v.toFixed(3));
  const vertices = turned.map(
    (p) => `<vertex x="${round(p[0])}" y="${round(p[1])}" z="${round(p[2])}"/>`,
  );
  const triangles = faces.map((f) => `<triangle v1="${f[0]}" v2="${f[1]}" v3="${f[2]}"/>`);
  const xml = '<?xml version="1.0" encoding="UTF-8"?>\n';
  return zipSync(
    {
      '[Content_Types].xml': strToU8(
        `${xml}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="model" ContentType="application/vnd.ms-package.3dmanufacturing-3dmodel+xml"/></Types>`,
      ),
      '_rels/.rels': strToU8(
        `${xml}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Target="/3D/3dmodel.model" Id="rel0" Type="http://schemas.microsoft.com/3dmanufacturing/2013/01/3dmodel"/></Relationships>`,
      ),
      '3D/3dmodel.model': strToU8(
        `${xml}<model unit="millimeter" xml:lang="en-US" xmlns="http://schemas.microsoft.com/3dmanufacturing/core/2015/02"><metadata name="Title">Alpaca</metadata><metadata name="Designer">Alpaca Tools</metadata><metadata name="LicenseTerms">CC0 1.0</metadata><resources><object id="1" name="Alpaca" type="model"><mesh><vertices>${vertices.join('')}</vertices><triangles>${triangles.join('')}</triangles></mesh></object></resources><build><item objectid="1"/></build></model>\n`,
      ),
    },
    { level: 9, mtime: new Date('2026-01-01T00:00:00') },
  );
}

const t0 = performance.now();
let mesh = surface(0);
console.log(`surface after ${Math.round(performance.now() - t0)} ms`);
let bad = flaws(mesh);
// Where two folds meet within a cell, another grid finds its way between them.
for (let i = 1; bad && i < 12; i++) {
  mesh = surface(i * 0.041);
  bad = flaws(mesh);
}
if (bad) throw new Error(`The surface has ${bad} edges that don't fit.`);
const small = simplify(mesh, 30_000);
if (flaws(small))
  throw new Error(`The simplified surface has ${flaws(small)} edges that don't fit.`);
const bytes = file(small);
const out = process.argv[2] ?? new URL('../apps/web/public/alpaca.3mf', import.meta.url).pathname;
writeFileSync(out, bytes);
console.log(
  `${mesh.faces.length} → ${small.faces.length} triangles, ${Math.round(bytes.length / 1024)} kB, ${Math.round(performance.now() - t0)} ms`,
);
