/** An indexed triangle mesh in millimetres: xyz triples and vertex-index triples, wound outward. */
export interface Mesh {
  positions: Float32Array;
  indices: Uint32Array;
}

export interface Box {
  min: [number, number, number];
  max: [number, number, number];
}

/** Column-major 4x4, as three.js and the engine use it. */
export type Mat4 = number[];

export const IDENTITY: Mat4 = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];

export function multiply(a: Mat4, b: Mat4): Mat4 {
  const out = new Array<number>(16);
  for (let c = 0; c < 4; c++) {
    for (let r = 0; r < 4; r++) {
      let sum = 0;
      for (let k = 0; k < 4; k++) sum += a[k * 4 + r] * b[c * 4 + k];
      out[c * 4 + r] = sum;
    }
  }
  return out;
}

export function determinant(m: Mat4): number {
  return (
    m[0] * (m[5] * m[10] - m[9] * m[6]) -
    m[4] * (m[1] * m[10] - m[9] * m[2]) +
    m[8] * (m[1] * m[6] - m[5] * m[2])
  );
}

/** Undoes a placement: a turn, a size, a skew and a shift. */
export function invert(m: Mat4): Mat4 {
  const d = determinant(m);
  if (!d) throw new Error('A flat placement can’t be undone.');
  const [a, b, c, , e, f, g, , h, i, j, , x, y, z] = m;
  const r = [
    (f * j - i * g) / d,
    (i * c - b * j) / d,
    (b * g - f * c) / d,
    (h * g - e * j) / d,
    (a * j - h * c) / d,
    (e * c - a * g) / d,
    (e * i - h * f) / d,
    (h * b - a * i) / d,
    (a * f - e * b) / d,
  ];
  const shift = (k: number) => -(r[k] * x + r[3 + k] * y + r[6 + k] * z);
  // biome-ignore format: one column per line
  return [
    r[0], r[1], r[2], 0,
    r[3], r[4], r[5], 0,
    r[6], r[7], r[8], 0,
    shift(0), shift(1), shift(2), 1,
  ];
}

export function emptyBox(): Box {
  return { min: [Infinity, Infinity, Infinity], max: [-Infinity, -Infinity, -Infinity] };
}

export function growBox(box: Box, positions: Float32Array, m?: Mat4): Box {
  const { min, max } = box;
  for (let i = 0; i < positions.length; i += 3) {
    let x = positions[i];
    let y = positions[i + 1];
    let z = positions[i + 2];
    if (m) {
      const tx = m[0] * x + m[4] * y + m[8] * z + m[12];
      const ty = m[1] * x + m[5] * y + m[9] * z + m[13];
      z = m[2] * x + m[6] * y + m[10] * z + m[14];
      x = tx;
      y = ty;
    }
    if (x < min[0]) min[0] = x;
    if (y < min[1]) min[1] = y;
    if (z < min[2]) min[2] = z;
    if (x > max[0]) max[0] = x;
    if (y > max[1]) max[1] = y;
    if (z > max[2]) max[2] = z;
  }
  return box;
}

export function boxOf(mesh: Mesh, m?: Mat4): Box {
  return growBox(emptyBox(), mesh.positions, m);
}

/** Signed volume in mm³; positive for a closed mesh wound outward. */
export function volumeOf({ positions: p, indices: t }: Mesh): number {
  let v = 0;
  for (let i = 0; i < t.length; i += 3) {
    const a = t[i] * 3;
    const b = t[i + 1] * 3;
    const c = t[i + 2] * 3;
    v +=
      p[a] * (p[b + 1] * p[c + 2] - p[b + 2] * p[c + 1]) -
      p[a + 1] * (p[b] * p[c + 2] - p[b + 2] * p[c]) +
      p[a + 2] * (p[b] * p[c + 1] - p[b + 1] * p[c]);
  }
  return v / 6;
}

/** Several placed meshes as one. Mirrored ones are turned inside out again. */
export function joinMeshes(list: Array<{ mesh: Mesh; matrix: Mat4 }>): Mesh {
  const positions = new Float32Array(list.reduce((n, { mesh }) => n + mesh.positions.length, 0));
  const indices = new Uint32Array(list.reduce((n, { mesh }) => n + mesh.indices.length, 0));
  let v = 0;
  let t = 0;
  for (const { mesh, matrix: m } of list) {
    const p = mesh.positions;
    const base = v / 3;
    for (let i = 0; i < p.length; i += 3)
      for (let r = 0; r < 3; r++)
        positions[v++] = m[r] * p[i] + m[4 + r] * p[i + 1] + m[8 + r] * p[i + 2] + m[12 + r];
    const [second, third] = determinant(m) < 0 ? [2, 1] : [1, 2];
    for (let i = 0; i < mesh.indices.length; i += 3) {
      indices[t++] = base + mesh.indices[i];
      indices[t++] = base + mesh.indices[i + second];
      indices[t++] = base + mesh.indices[i + third];
    }
  }
  return { positions, indices };
}

const scratchF = new Float32Array(3);
const scratchU = new Uint32Array(scratchF.buffer);

/** For each point the first one with the same coordinates. */
export function firstAt(points: Float32Array): Uint32Array {
  const count = points.length / 3;
  let bits = 4;
  while (1 << bits < count * 1.5) bits++;
  const mask = (1 << bits) - 1;
  const table = new Int32Array(1 << bits).fill(-1);
  const first = new Uint32Array(count);
  for (let i = 0; i < count; i++) {
    // + 0 turns -0 into 0, so both hash alike.
    const x = points[i * 3] + 0;
    const y = points[i * 3 + 1] + 0;
    const z = points[i * 3 + 2] + 0;
    scratchF[0] = x;
    scratchF[1] = y;
    scratchF[2] = z;
    let h = Math.imul(scratchU[0], 73856093);
    h ^= Math.imul(scratchU[1], 19349663);
    h ^= Math.imul(scratchU[2], 83492791);
    h ^= h >>> 15;
    let slot = h & mask;
    for (;;) {
      const at = table[slot];
      if (at < 0) {
        table[slot] = first[i] = i;
        break;
      }
      if (points[at * 3] === x && points[at * 3 + 1] === y && points[at * 3 + 2] === z) {
        first[i] = at;
        break;
      }
      slot = (slot + 1) & mask;
    }
  }
  return first;
}

/** Joins corners with identical coordinates (an STL repeats every corner) and drops collapsed triangles. */
export function weld(corners: Float32Array): Mesh {
  const count = corners.length / 3;
  const remap = firstAt(corners);
  const positions = new Float32Array(corners.length);
  let unique = 0;
  for (let i = 0; i < count; i++) {
    if (remap[i] !== i) {
      // The first one has its new number already.
      remap[i] = remap[remap[i]];
      continue;
    }
    positions.set(corners.subarray(i * 3, i * 3 + 3), unique * 3);
    remap[i] = unique++;
  }
  const indices = new Uint32Array(count);
  let n = 0;
  for (let i = 0; i + 2 < count; i += 3) {
    const a = remap[i];
    const b = remap[i + 1];
    const c = remap[i + 2];
    if (a === b || b === c || a === c) continue;
    indices[n++] = a;
    indices[n++] = b;
    indices[n++] = c;
  }
  return { positions: positions.slice(0, unique * 3), indices: indices.slice(0, n) };
}

export interface Body {
  mesh: Mesh;
  /** Which of the facets of the whole mesh these are. */
  facets: Uint32Array;
}

/** Splits a mesh into its connected bodies, largest first. */
export function splitBodies(mesh: Mesh): Body[] {
  const { positions, indices } = mesh;
  const parent = new Uint32Array(positions.length / 3);
  for (let i = 0; i < parent.length; i++) parent[i] = i;
  const find = (x: number) => {
    let v = x;
    while (parent[v] !== v) {
      parent[v] = parent[parent[v]];
      v = parent[v];
    }
    return v;
  };
  for (let i = 0; i < indices.length; i += 3) {
    const a = find(indices[i]);
    parent[find(indices[i + 1])] = a;
    parent[find(indices[i + 2])] = a;
  }
  const groups = new Map<number, number[]>();
  for (let i = 0; i < indices.length; i += 3) {
    const root = find(indices[i]);
    const g = groups.get(root);
    if (g) g.push(i);
    else groups.set(root, [i]);
  }
  const remap = new Int32Array(parent.length).fill(-1);
  return [...groups.values()]
    .sort((a, b) => b.length - a.length)
    .map((triangles) => {
      const pos: number[] = [];
      const idx = new Uint32Array(triangles.length * 3);
      let n = 0;
      for (const t of triangles) {
        for (let k = 0; k < 3; k++) {
          const v = indices[t + k];
          if (remap[v] < 0) {
            remap[v] = pos.length / 3;
            pos.push(positions[v * 3], positions[v * 3 + 1], positions[v * 3 + 2]);
          }
          idx[n++] = remap[v];
        }
      }
      return {
        mesh: { positions: new Float32Array(pos), indices: idx },
        facets: Uint32Array.from(triangles, (t) => t / 3),
      };
    });
}
