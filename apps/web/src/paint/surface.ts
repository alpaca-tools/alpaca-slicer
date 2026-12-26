/** What painting needs to know about a mesh: which triangles touch, and which one a ray hits first. */
import { firstAt, type Mesh } from '@alpaca/formats';

const next = (i: number) => (i % 3 === 2 ? i - 2 : i + 1);
const before = (i: number) => (i % 3 === 0 ? i + 2 : i - 1);

/** Corners at the same place count as one, also when the file lists them twice. */
const corners = new WeakMap<Mesh, Uint32Array>();
export function cornersOf(mesh: Mesh): Uint32Array {
  let c = corners.get(mesh);
  if (!c) {
    const first = firstAt(mesh.positions);
    c = mesh.indices.map((v) => first[v]);
    corners.set(mesh, c);
  }
  return c;
}

const besides = new WeakMap<Mesh, Int32Array>();
/** The triangle behind each side of each triangle, or −1. Side k lies between the corners k and k + 1. */
export function besidesOf(mesh: Mesh): Int32Array {
  let found = besides.get(mesh);
  if (found) return found;
  const c = cornersOf(mesh);
  const n = c.length;
  // The sides that start at each corner, one corner after the other.
  const start = new Uint32Array(mesh.positions.length / 3 + 1);
  for (let i = 0; i < n; i++) start[c[i] + 1]++;
  for (let v = 1; v < start.length; v++) start[v] += start[v - 1];
  const sides = new Uint32Array(n);
  const fill = start.slice();
  for (let i = 0; i < n; i++) sides[fill[c[i]]++] = i;
  found = new Int32Array(n).fill(-1);
  for (let i = 0; i < n; i++) {
    const a = c[i];
    const b = c[next(i)];
    // From the other triangle the side runs from b to a. The corner with fewer triangles is asked.
    if (start[b + 1] - start[b] <= start[a + 1] - start[a]) {
      for (let k = start[b]; k < start[b + 1]; k++)
        if (c[next(sides[k])] === a) {
          found[i] = (sides[k] / 3) | 0;
          break;
        }
    } else
      for (let k = start[a]; k < start[a + 1]; k++)
        if (c[before(sides[k])] === b) {
          found[i] = (sides[k] / 3) | 0;
          break;
        }
  }
  besides.set(mesh, found);
  return found;
}

/** Triangles in a leaf of the tree. */
const LEAF = 6;

/** A tree of boxes over the triangles. Each box is followed by its first half; the second one is noted. */
class Tree {
  private order: Uint32Array;
  /** Six numbers for each box: the lowest and the highest corner. */
  private boxes: Float32Array;
  /** For a leaf the first triangle, else the second half. */
  private at: Uint32Array;
  /** Triangles in a leaf, 0 for all others. */
  private count: Uint8Array;
  private mesh: Mesh;

  constructor(mesh: Mesh) {
    this.mesh = mesh;
    const { positions: p, indices } = mesh;
    const n = indices.length / 3;
    const order = new Uint32Array(n);
    const middle = new Float32Array(n * 3);
    for (let t = 0; t < n; t++) {
      order[t] = t;
      for (let k = 0; k < 3; k++)
        middle[t * 3 + k] =
          (p[indices[t * 3] * 3 + k] +
            p[indices[t * 3 + 1] * 3 + k] +
            p[indices[t * 3 + 2] * 3 + k]) /
          3;
    }
    const most = Math.max(1, 2 * n);
    const boxes = new Float32Array(most * 6);
    const at = new Uint32Array(most);
    const count = new Uint8Array(most);
    let used = 0;
    const build = (from: number, to: number) => {
      const node = used++;
      let [x0, y0, z0, x1, y1, z1] = [
        Infinity,
        Infinity,
        Infinity,
        -Infinity,
        -Infinity,
        -Infinity,
      ];
      for (let i = from; i < to; i++) {
        const m = order[i] * 3;
        x0 = Math.min(x0, middle[m]);
        x1 = Math.max(x1, middle[m]);
        y0 = Math.min(y0, middle[m + 1]);
        y1 = Math.max(y1, middle[m + 1]);
        z0 = Math.min(z0, middle[m + 2]);
        z1 = Math.max(z1, middle[m + 2]);
      }
      const b = node * 6;
      if (to - from <= LEAF) {
        at[node] = from;
        count[node] = to - from;
        boxes.set([Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity], b);
        for (let i = from; i < to; i++)
          for (let c = 0; c < 3; c++) {
            const v = indices[order[i] * 3 + c] * 3;
            for (let k = 0; k < 3; k++) {
              if (p[v + k] < boxes[b + k]) boxes[b + k] = p[v + k];
              if (p[v + k] > boxes[b + 3 + k]) boxes[b + 3 + k] = p[v + k];
            }
          }
        return node;
      }
      const [w, d, h] = [x1 - x0, y1 - y0, z1 - z0];
      const axis = w >= d && w >= h ? 0 : d >= h ? 1 : 2;
      const cut = axis === 0 ? (x0 + x1) / 2 : axis === 1 ? (y0 + y1) / 2 : (z0 + z1) / 2;
      let split = from;
      for (let i = from; i < to; i++) {
        const t = order[i];
        if (middle[t * 3 + axis] < cut) {
          order[i] = order[split];
          order[split++] = t;
        }
      }
      if (split === from || split === to) split = (from + to) >> 1;
      const one = build(from, split) * 6;
      const two = build(split, to);
      at[node] = two;
      for (let k = 0; k < 3; k++) {
        boxes[b + k] = Math.min(boxes[one + k], boxes[two * 6 + k]);
        boxes[b + 3 + k] = Math.max(boxes[one + 3 + k], boxes[two * 6 + 3 + k]);
      }
      return node;
    };
    if (n) build(0, n);
    this.order = order;
    this.boxes = boxes.slice(0, used * 6);
    this.at = at.slice(0, used);
    this.count = count.slice(0, used);
  }

  /** The first triangle on the way from `o` in the direction `d`, and how many times `d` it is away. */
  hit(o: ArrayLike<number>, d: ArrayLike<number>): { facet: number; far: number } | null {
    const { boxes, order, at, count } = this;
    const { positions: p, indices } = this.mesh;
    if (!count.length) return null;
    const [ox, oy, oz, dx, dy, dz] = [o[0], o[1], o[2], d[0], d[1], d[2]];
    const [ix, iy, iz] = [1 / dx, 1 / dy, 1 / dz];
    let far = Infinity;
    let facet = -1;
    const enters = (node: number) => {
      const b = node * 6;
      const ax = (boxes[b] - ox) * ix;
      const bx = (boxes[b + 3] - ox) * ix;
      const ay = (boxes[b + 1] - oy) * iy;
      const by = (boxes[b + 4] - oy) * iy;
      const az = (boxes[b + 2] - oz) * iz;
      const bz = (boxes[b + 5] - oz) * iz;
      const t0 = Math.max(Math.min(ax, bx), Math.min(ay, by), Math.min(az, bz), 0);
      // A ray inside the plane of a box side gives no number; such a box is looked into.
      const t1 = Math.min(Math.max(ax, bx), Math.max(ay, by), Math.max(az, bz));
      return Number.isNaN(t0) || Number.isNaN(t1) ? 0 : t0 <= t1 ? t0 : Infinity;
    };
    const nodes = [0];
    const starts = [enters(0)];
    while (nodes.length) {
      const node = nodes.pop()!;
      if (starts.pop()! >= far) continue;
      if (!count[node]) {
        let [a, b] = [node + 1, at[node]];
        let [ta, tb] = [enters(a), enters(b)];
        // The nearer half is looked at first.
        if (ta > tb) [a, b, ta, tb] = [b, a, tb, ta];
        if (tb < far) {
          nodes.push(b);
          starts.push(tb);
        }
        if (ta < far) {
          nodes.push(a);
          starts.push(ta);
        }
        continue;
      }
      for (let i = at[node]; i < at[node] + count[node]; i++) {
        const t = order[i] * 3;
        const a = indices[t] * 3;
        const b = indices[t + 1] * 3;
        const c = indices[t + 2] * 3;
        const e1x = p[b] - p[a];
        const e1y = p[b + 1] - p[a + 1];
        const e1z = p[b + 2] - p[a + 2];
        const e2x = p[c] - p[a];
        const e2y = p[c + 1] - p[a + 1];
        const e2z = p[c + 2] - p[a + 2];
        const px = dy * e2z - dz * e2y;
        const py = dz * e2x - dx * e2z;
        const pz = dx * e2y - dy * e2x;
        const det = e1x * px + e1y * py + e1z * pz;
        if (!det) continue;
        const sx = ox - p[a];
        const sy = oy - p[a + 1];
        const sz = oz - p[a + 2];
        const u = (sx * px + sy * py + sz * pz) / det;
        if (!(u >= 0 && u <= 1)) continue;
        const qx = sy * e1z - sz * e1y;
        const qy = sz * e1x - sx * e1z;
        const qz = sx * e1y - sy * e1x;
        const v = (dx * qx + dy * qy + dz * qz) / det;
        if (!(v >= 0 && u + v <= 1)) continue;
        const t1 = (e2x * qx + e2y * qy + e2z * qz) / det;
        if (t1 > 0 && t1 < far) {
          far = t1;
          facet = order[i];
        }
      }
    }
    return facet < 0 ? null : { facet, far };
  }
}

const trees = new WeakMap<Mesh, Tree>();
export function firstHit(mesh: Mesh, from: ArrayLike<number>, way: ArrayLike<number>) {
  let tree = trees.get(mesh);
  if (!tree) {
    tree = new Tree(mesh);
    trees.set(mesh, tree);
  }
  return tree.hit(from, way);
}
