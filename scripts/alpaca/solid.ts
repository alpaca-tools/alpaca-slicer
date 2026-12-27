/**
 * Makes a printable mesh of a body that is described by a function: below zero inside, above outside, and about
 * as large as the way to the surface. The mesh is closed, and stands on z = 0.
 */
import { availableParallelism } from 'node:os';
import { isMainThread, parentPort, Worker, workerData } from 'node:worker_threads';
import { strToU8, zipSync } from 'fflate';
import type { V } from './shapes.ts';

export interface Solid {
  distance(p: V): number;
  low: V;
  high: V;
}

export interface Mesh {
  /** Three numbers for each point. */
  points: Float64Array;
  /** Three points for each triangle, counter-clockwise seen from outside. */
  faces: Int32Array;
}

const { abs, ceil, hypot, max, min } = Math;

// ---- in several threads: the values on a grid, and points moved onto the surface ----

interface Task {
  shape: string;
  name: string;
  step: number;
  low: V;
  n: V;
  value: Float32Array<SharedArrayBuffer>;
  points: Float64Array<SharedArrayBuffer>;
  next: Int32Array<SharedArrayBuffer>;
}

const BLOCK = 6;

function fill({ step, low, n, value, next }: Task, { distance }: Solid) {
  const middle = ((BLOCK - 1) / 2) * step;
  for (;;) {
    const c = Atomics.add(next, 0, 1) * BLOCK;
    if (c >= n[2]) return;
    for (let b = 0; b < n[1]; b += BLOCK)
      for (let a = 0; a < n[0]; a += BLOCK) {
        const [x, y, z] = [low[0] + a * step, low[1] + b * step, low[2] + c * step];
        // Far from the surface one look is enough for a whole block.
        const about = distance([x + middle, y + middle, z + middle]);
        const far = abs(about) > 4 * middle;
        for (let k = c; k < min(c + BLOCK, n[2]); k++)
          for (let j = b; j < min(b + BLOCK, n[1]); j++)
            for (let i = a; i < min(a + BLOCK, n[0]); i++) {
              const d = far
                ? about
                : distance([low[0] + i * step, low[1] + j * step, low[2] + k * step]);
              // Nothing below the plate.
              value[i + n[0] * (j + n[1] * k)] = k ? d : max(d, step / 2);
            }
      }
  }
}

/** Moves points to the nearest place on the surface. What lies on the plate stays there. */
function settle({ step, points, next }: Task, { distance }: Solid) {
  const e = 0.02;
  for (;;) {
    const from = Atomics.add(next, 0, 1000) * 3;
    if (from >= points.length) return;
    for (let at = from; at < min(from + 3000, points.length); at += 3) {
      const start: V = [points[at], points[at + 1], points[at + 2]];
      const flat = start[2] === 0;
      let [x, y, z] = [start[0], start[1], flat ? step / 4 : start[2]];
      for (let i = 0; i < 5; i++) {
        const d = distance([x, y, z]);
        if (abs(d) < 0.004 || (flat && d < 0)) break;
        const sx = (distance([x + e, y, z]) - d) / e;
        const sy = (distance([x, y + e, z]) - d) / e;
        const sz = flat ? 0 : (distance([x, y, z + e]) - d) / e;
        const by = min(max(d / max(sx * sx + sy * sy + sz * sz, 0.2), -step / 2), step / 2) * 0.85;
        x -= sx * by;
        y -= sy * by;
        z = max(z - sz * by, 0.02);
      }
      if (hypot(x - start[0], y - start[1], flat ? 0 : z - start[2]) > step) continue;
      points[at] = x;
      points[at + 1] = y;
      if (!flat) points[at + 2] = z;
    }
  }
}

// Without waiting for the shape here: its file imports this one.
if (!isMainThread && workerData?.solid)
  import(workerData.solid.shape).then((shapes: Record<string, Solid>) => {
    parentPort!.on('message', (work: 'fill' | 'settle') => {
      (work === 'fill' ? fill : settle)(workerData.solid, shapes[workerData.solid.name]);
      parentPort!.postMessage('done');
    });
  });

function together(task: Task, work: 'fill' | 'settle'): Promise<void> {
  task.next[0] = 0;
  const one = () =>
    new Promise<void>((resolve, reject) => {
      const worker = new Worker(new URL(import.meta.url), { workerData: { solid: task } });
      worker.on('error', reject);
      worker.on('message', () => worker.terminate().then(() => resolve()));
      worker.postMessage(work);
    });
  return Promise.all(Array.from({ length: availableParallelism() }, one)).then(() => {});
}

// ---- from the values to triangles ----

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

/**
 * Where only two opposite corners of a square of the grid are inside, two surfaces would touch in it. Filling
 * one more corner joins them, and every edge gets exactly two triangles.
 */
function unite(value: Float32Array, n: V) {
  const steps = [1, n[0], n[0] * n[1]];
  let again: number[] | null = null;
  const look = (at: number, found: number[]) => {
    for (const [s, t] of [
      [steps[0], steps[1]],
      [steps[1], steps[2]],
      [steps[2], steps[0]],
    ]) {
      const [a, b, c, d] = [
        value[at] < 0,
        value[at + s] < 0,
        value[at + t] < 0,
        value[at + s + t] < 0,
      ];
      if (a !== d || b !== c || a === b) continue;
      const [p, q] = a ? [at + s, at + t] : [at, at + s + t];
      const corner = value[p] < value[q] ? p : q;
      value[corner] = -1e-3;
      found.push(corner);
    }
  };
  for (;;) {
    const found: number[] = [];
    if (again)
      for (const at of again)
        for (const s of [0, ...steps])
          for (const t of [0, ...steps]) for (const u of [0, ...steps]) look(at - s - t - u, found);
    else
      for (let k = 0; k + 1 < n[2]; k++)
        for (let j = 0; j + 1 < n[1]; j++)
          for (let i = 0; i + 1 < n[0]; i++) look(i + n[0] * (j + n[1] * k), found);
    if (!found.length) return;
    again = found;
  }
}

/** A point for every fold of the surface in a cell, and a pair of triangles across every edge. */
function surface(value: Float32Array, n: V, low: V, step: number): Mesh {
  const steps = [1, n[0], n[0] * n[1]];
  const corner = CORNERS.map(([a, b, c]) => a + b * steps[1] + c * steps[2]);
  const points: number[] = [];
  const faces: number[] = [];
  /** For each cell the point that belongs to each of its twelve edges. */
  const cells = new Map<number, Int32Array>();
  const v = new Float64Array(8);
  for (let k = 0; k + 1 < n[2]; k++)
    for (let j = 0; j + 1 < n[1]; j++)
      for (let i = 0; i + 1 < n[0]; i++) {
        const at = i + n[0] * (j + n[1] * k);
        let inside = 0;
        for (let c = 0; c < 8; c++) {
          v[c] = value[at + corner[c]];
          if (v[c] < 0) inside++;
        }
        if (!inside || inside === 8) continue;
        const crossed = EDGES.map(([a, b]) => v[a] < 0 !== v[b] < 0);
        const fold = EDGES.map((_, e) => e);
        for (const side of SIDES) {
          const own = side.filter((e) => crossed[e]);
          if (!own.length) continue;
          const [from, to] = [fold[own[0]], fold[own[1]]];
          fold.forEach((f, e) => {
            if (f === from) fold[e] = to;
          });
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
            ids[e] = points.length / 3;
          });
          const [x, y, z] = sum.map((s, q) => low[q] + ([i, j, k][q] + s / count) * step);
          points.push(x, y, k ? max(z, 0.02) : 0);
        }
        cells.set(at, ids);
      }
  for (const at of cells.keys())
    for (let axis = 0; axis < 3; axis++) {
      const inside = value[at] < 0;
      if (inside === value[at + steps[axis]] < 0) continue;
      const quad = [3, 2, 0, 1].map((side) => {
        const [b, c] = [side & 1, side >> 1];
        const cell = at - b * steps[(axis + 1) % 3] - c * steps[(axis + 2) % 3];
        return cells.get(cell)![axis * 4 + side];
      });
      if (!inside) quad.reverse();
      faces.push(quad[0], quad[1], quad[2], quad[0], quad[2], quad[3]);
    }
  return { points: Float64Array.from(points), faces: Int32Array.from(faces) };
}

/** Bodies that hang together, with their volumes. Hollows inside have a volume below zero. */
function bodies({ points: p, faces }: Mesh): Array<{ volume: number; faces: number[] }> {
  const root = new Int32Array(p.length / 3).map((_, i) => i);
  const find = (v: number) => {
    while (root[v] !== v) {
      root[v] = root[root[v]];
      v = root[v];
    }
    return v;
  };
  for (let f = 0; f < faces.length; f += 3) {
    root[find(faces[f])] = find(faces[f + 1]);
    root[find(faces[f + 1])] = find(faces[f + 2]);
  }
  const all = new Map<number, { volume: number; faces: number[] }>();
  for (let f = 0; f < faces.length; f += 3) {
    const [a, b, c] = [faces[f] * 3, faces[f + 1] * 3, faces[f + 2] * 3];
    const key = find(faces[f]);
    const body = all.get(key) ?? { volume: 0, faces: [] };
    all.set(key, body);
    body.faces.push(f);
    body.volume +=
      (p[a] * (p[b + 1] * p[c + 2] - p[b + 2] * p[c + 1]) -
        p[a + 1] * (p[b] * p[c + 2] - p[b + 2] * p[c]) +
        p[a + 2] * (p[b] * p[c + 1] - p[b + 1] * p[c])) /
      6;
  }
  return [...all.values()].sort((a, b) => b.volume - a.volume);
}

/** Edges that don't have exactly one face on either side. */
export function flaws({ points, faces }: Mesh): number {
  const count = points.length / 3;
  const seen = new Set<number>();
  let bad = 0;
  for (let f = 0; f < faces.length; f += 3)
    for (let i = 0; i < 3; i++) {
      const key = faces[f + i] * count + faces[f + ((i + 1) % 3)];
      if (seen.has(key)) bad++;
      seen.add(key);
    }
  for (const key of seen) if (!seen.has((key % count) * count + Math.floor(key / count))) bad++;
  return bad;
}

// ---- fewer triangles where the surface is even ----

/**
 * The edge whose loss changes the surface the least goes first, until only the `wanted` triangles are left, or
 * until that costs more than `most`: the area around it in mm² times the square of how far the surface moves.
 */
export function simplify({ points, faces }: Mesh, wanted: number, most = Infinity): Mesh {
  const at = points.slice();
  const list = faces.slice();
  const count = at.length / 3;
  const around: number[][] = Array.from({ length: count }, () => []);
  for (let i = 0; i < list.length; i++) around[list[i]].push((i / 3) | 0);
  const alive = new Uint8Array(list.length / 3).fill(1);
  /** For each point the planes of its faces, summed up so that the squared distance to all is quick to tell. */
  const planes = new Float64Array(count * 10);
  const normal = new Float64Array(4);
  const plane = (a: number, b: number, c: number) => {
    const [x, y, z] = [at[a * 3], at[a * 3 + 1], at[a * 3 + 2]];
    const [ux, uy, uz] = [at[b * 3] - x, at[b * 3 + 1] - y, at[b * 3 + 2] - z];
    const [wx, wy, wz] = [at[c * 3] - x, at[c * 3 + 1] - y, at[c * 3 + 2] - z];
    const [nx, ny, nz] = [uy * wz - uz * wy, uz * wx - ux * wz, ux * wy - uy * wx];
    const area = Math.sqrt(nx * nx + ny * ny + nz * nz) || 1e-12;
    normal[0] = nx / area;
    normal[1] = ny / area;
    normal[2] = nz / area;
    normal[3] = -(normal[0] * x + normal[1] * y + normal[2] * z);
    return area;
  };
  for (let f = 0; f < list.length; f += 3) {
    const area = plane(list[f], list[f + 1], list[f + 2]);
    let k = 0;
    for (let i = 0; i < 4; i++)
      for (let j = i; j < 4; j++, k++)
        for (let v = 0; v < 3; v++) planes[list[f + v] * 10 + k] += normal[i] * normal[j] * area;
  }
  const q = new Float64Array(10);
  const to = new Float64Array(3);
  /** Where the two points should meet, in `to`, and what that costs. */
  const meet = (a: number, b: number) => {
    for (let i = 0; i < 10; i++) q[i] = planes[a * 10 + i] + planes[b * 10 + i];
    const [flatA, flatB] = [at[a * 3 + 2] === 0, at[b * 3 + 2] === 0];
    const shares = flatA === flatB ? [0.5, 0, 1, 0.25, 0.75] : [flatA ? 0 : 1];
    const [ax, ay, az] = [at[a * 3], at[a * 3 + 1], at[a * 3 + 2]];
    const [dx, dy, dz] = [at[b * 3] - ax, at[b * 3 + 1] - ay, at[b * 3 + 2] - az];
    const long = 1e-5 * Math.sqrt(dx * dx + dy * dy + dz * dz);
    let least = Infinity;
    for (const t of shares) {
      const [x, y, z] = [ax + dx * t, ay + dy * t, az + dz * t];
      const cost =
        long +
        q[0] * x * x +
        q[4] * y * y +
        q[7] * z * z +
        2 * (q[1] * x * y + q[2] * x * z + q[5] * y * z + q[3] * x + q[6] * y + q[8] * z) +
        q[9];
      if (cost >= least) continue;
      least = cost;
      to[0] = x;
      to[1] = y;
      to[2] = z;
    }
    return least;
  };
  // The cheapest first; an entry counts only as long as neither of its points has changed since.
  const version = new Uint32Array(count);
  const heap: number[] = [];
  const [cost, ends, stamp]: [number[], number[], number[]] = [[], [], []];
  const push = (a: number, b: number) => {
    const id = cost.length;
    cost.push(meet(a, b));
    ends.push(a, b);
    stamp.push(version[a] + version[b]);
    let i = heap.length;
    for (; i && cost[id] < cost[heap[(i - 1) >> 1]]; i = (i - 1) >> 1) heap[i] = heap[(i - 1) >> 1];
    heap[i] = id;
  };
  const pop = () => {
    const top = heap[0];
    const last = heap.pop()!;
    if (!heap.length) return top;
    let i = 0;
    for (;;) {
      let c = 2 * i + 1;
      if (c >= heap.length) break;
      if (c + 1 < heap.length && cost[heap[c + 1]] < cost[heap[c]]) c++;
      if (cost[heap[c]] >= cost[last]) break;
      heap[i] = heap[c];
      i = c;
    }
    heap[i] = last;
    return top;
  };
  const neighbours = (v: number) => {
    const all: number[] = [];
    for (const f of around[v])
      for (let i = 0; i < 3; i++) {
        const w = list[f * 3 + i];
        if (w !== v && !all.includes(w)) all.push(w);
      }
    return all;
  };
  for (let f = 0; f < list.length; f += 3)
    for (let i = 0; i < 3; i++) {
      const [a, b] = [list[f + i], list[f + ((i + 1) % 3)]];
      if (a < b) push(a, b);
    }
  /** Whether the faces of `v` other than the shared ones still look the same way when `v` goes to `to`. */
  const fine = (v: number, shared: number[]) => {
    const old = [at[v * 3], at[v * 3 + 1], at[v * 3 + 2]];
    let good = true;
    for (const f of around[v]) {
      if (shared.includes(f)) continue;
      plane(list[f * 3], list[f * 3 + 1], list[f * 3 + 2]);
      const [x, y, z] = normal;
      at.set(to, v * 3);
      const area = plane(list[f * 3], list[f * 3 + 1], list[f * 3 + 2]);
      at.set(old, v * 3);
      if (area < 2e-3 || normal[0] * x + normal[1] * y + normal[2] * z < 0.6) {
        good = false;
        break;
      }
    }
    return good;
  };
  let left = list.length / 3;
  while (left > wanted && heap.length) {
    const id = pop();
    if (cost[id] > most) break;
    const [a, b] = [ends[id * 2], ends[id * 2 + 1]];
    if (!around[a].length || !around[b].length || stamp[id] !== version[a] + version[b]) continue;
    const shared = around[a].filter((f) => around[b].includes(f));
    const near = neighbours(b);
    if (shared.length !== 2 || neighbours(a).filter((v) => near.includes(v)).length !== 2) continue;
    meet(a, b);
    if (!fine(a, shared) || !fine(b, shared)) continue;
    at.set(to, a * 3);
    planes.set(q, a * 10);
    for (const f of shared) {
      alive[f] = 0;
      for (let i = 0; i < 3; i++) {
        const v = list[f * 3 + i];
        around[v] = around[v].filter((other) => other !== f);
      }
    }
    for (const f of around[b]) {
      for (let i = 0; i < 3; i++) if (list[f * 3 + i] === b) list[f * 3 + i] = a;
      around[a].push(f);
    }
    around[b] = [];
    left -= 2;
    version[a]++;
    for (const v of neighbours(a)) push(a, v);
  }
  return pick({ points: at, faces: list }, (f) => alive[f] === 1);
}

/** Some of the faces, with only the points that they need. */
function pick({ points, faces }: Mesh, wanted: (face: number) => boolean): Mesh {
  const ids = new Map<number, number>();
  const rest: number[] = [];
  for (let f = 0; f < faces.length; f += 3) {
    if (!wanted(f / 3)) continue;
    for (let i = 0; i < 3; i++) {
      const v = faces[f + i];
      if (!ids.has(v)) ids.set(v, ids.size);
      rest.push(ids.get(v)!);
    }
  }
  const kept = new Float64Array(ids.size * 3);
  for (const [v, id] of ids) kept.set(points.subarray(v * 3, v * 3 + 3), id * 3);
  return { points: kept, faces: Int32Array.from(rest) };
}

/** The mesh of a solid that the file at `shape` exports as `name`. */
export async function meshOf(
  shape: string,
  name: string,
  { low, high }: Solid,
  { step, wanted }: { step: number; wanted: number },
  say: (text: string) => void = () => {},
): Promise<Mesh> {
  const from: V = [low[0], low[1], -step / 2];
  const n = high.map((h, i) => ceil((h - from[i]) / step) + 2) as unknown as V;
  const task: Task = {
    shape,
    name,
    step,
    low: from,
    n,
    value: new Float32Array(new SharedArrayBuffer(n[0] * n[1] * n[2] * 4)),
    points: new Float64Array(new SharedArrayBuffer(0)),
    next: new Int32Array(new SharedArrayBuffer(4)),
  };
  await together(task, 'fill');
  say(`values on ${n.join(' × ')} points`);
  unite(task.value, n);
  const rough = surface(task.value, n, from, step);
  task.value = new Float32Array(new SharedArrayBuffer(0));
  say(`${rough.faces.length / 3} triangles`);
  task.points = new Float64Array(new SharedArrayBuffer(rough.points.byteLength));
  task.points.set(rough.points);
  await together(task, 'settle');
  say('moved onto the surface');
  let mesh: Mesh = { points: Float64Array.from(task.points), faces: rough.faces };
  const [body, ...others] = bodies(mesh);
  const loose = others.filter((b) => b.volume > 0);
  if (loose.length)
    say(
      `WARNING: ${loose.length} loose bodies, dropped: ${loose
        .slice(0, 5)
        .map((b) => {
          const v = mesh.faces[b.faces[0]] * 3;
          return `${b.volume.toFixed(2)} mm³ at ${[0, 1, 2].map((i) => mesh.points[v + i].toFixed(1))}`;
        })
        .join('; ')}`,
    );
  // Hollows inside can't be seen, and would only cost time.
  if (others.length) {
    const own = new Set(body.faces);
    mesh = pick(mesh, (f) => own.has(f * 3));
  }
  if (mesh.faces.length / 3 > wanted) mesh = simplify(mesh, wanted);
  say(`${mesh.faces.length / 3} triangles kept`);
  if (flaws(mesh)) throw new Error(`The surface has ${flaws(mesh)} edges that don’t fit.`);
  return mesh;
}

// ---- the file ----

/** A 3MF file with the mesh as its only object. */
export function threeMf(name: string, { points, faces }: Mesh): Uint8Array {
  const round = (v: number) => Number(v.toFixed(2));
  const xml = '<?xml version="1.0" encoding="UTF-8"?>\n';
  const vertices: string[] = [];
  for (let i = 0; i < points.length; i += 3)
    vertices.push(
      `<vertex x="${round(points[i])}" y="${round(points[i + 1])}" z="${round(points[i + 2])}"/>`,
    );
  const triangles: string[] = [];
  for (let f = 0; f < faces.length; f += 3)
    triangles.push(`<triangle v1="${faces[f]}" v2="${faces[f + 1]}" v3="${faces[f + 2]}"/>`);
  return zipSync(
    {
      '[Content_Types].xml': strToU8(
        `${xml}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="model" ContentType="application/vnd.ms-package.3dmanufacturing-3dmodel+xml"/></Types>`,
      ),
      '_rels/.rels': strToU8(
        `${xml}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Target="/3D/3dmodel.model" Id="rel0" Type="http://schemas.microsoft.com/3dmanufacturing/2013/01/3dmodel"/></Relationships>`,
      ),
      '3D/3dmodel.model': strToU8(
        `${xml}<model unit="millimeter" xml:lang="en-US" xmlns="http://schemas.microsoft.com/3dmanufacturing/core/2015/02"><metadata name="Title">${name}</metadata><metadata name="Designer">Alpaca Tools</metadata><metadata name="LicenseTerms">CC0 1.0</metadata><resources><object id="1" name="${name}" type="model"><mesh><vertices>${vertices.join('')}</vertices><triangles>${triangles.join('')}</triangles></mesh></object></resources><build><item objectid="1"/></build></model>\n`,
      ),
    },
    { level: 9, mtime: new Date('2026-01-01T00:00:00') },
  );
}
