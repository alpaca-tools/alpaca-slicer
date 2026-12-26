/**
 * Fills areas that are too narrow for walls or infill with single lines along their middle, each as wide
 * as the area is there. The area is cut into triangles: going from one to the next through the sides they
 * share leads along the middle.
 */
import type { Island } from './area.ts';
import type { Clip } from './clip.ts';
import { type Stroke, shortest } from './infill.ts';
import type { Pen } from './plan.ts';

export interface Spine {
  /** xy pairs. */
  points: number[];
  /** The width between each two points. */
  widths: number[];
  /** Whether one of its ends is a real one, not just the place where it meets others. */
  loose: boolean;
}

/** Long edges get points this far apart, so that the triangles stay short. */
const STEP = 0.8;

interface Branch {
  points: number[];
  widths: number[];
  length: number;
  /** For both ends the forking triangle that they lead to, or -1, and the side they pass. */
  fork: [number, number];
  side: [number, number];
  ring?: boolean;
}

/**
 * The lines for one connected area, nowhere wider than twice `reach`. There are none if the area is not
 * at least twice as long as it is wide: infill does better there.
 */
export function spinesOf(c: Clip, { paths, size }: Island, reach: number): Spine[] {
  const half = Math.sqrt(size / 8);
  if (half < reach && !c.empty(c.offset(c.send(paths), -half, true))) return [];
  const t = c.triangles(c.send(paths.map(refined)));
  const count = t.length / 6;
  if (!count) return [];

  const corners = new Map<number, number>();
  const ids = new Int32Array(count * 3);
  for (let i = 0; i < count * 3; i++) {
    const x = Math.round(t[i * 2] * 1e4) + 4194304;
    const y = Math.round(t[i * 2 + 1] * 1e4) + 4194304;
    const key = x * 8388608 + y;
    let id = corners.get(key);
    if (id === undefined) {
      id = corners.size;
      corners.set(key, id);
    }
    ids[i] = id;
  }
  // Side 3i+k of triangle i joins its corners k and k+1; `twin` is the same side of its neighbour.
  const twin = new Int32Array(count * 3).fill(-1);
  const degree = new Uint8Array(count);
  const sides = new Map<number, number>();
  const after = (s: number) => (s % 3 === 2 ? s - 2 : s + 1);
  for (let s = 0; s < count * 3; s++) {
    const a = ids[s];
    const b = ids[after(s)];
    const key = Math.min(a, b) * corners.size + Math.max(a, b);
    const other = sides.get(key);
    if (other === undefined) sides.set(key, s);
    else {
      twin[s] = other;
      twin[other] = s;
      degree[(s / 3) | 0]++;
      degree[(other / 3) | 0]++;
    }
  }
  const midX = (s: number) => (t[s * 2] + t[after(s) * 2]) / 2;
  const midY = (s: number) => (t[s * 2 + 1] + t[after(s) * 2 + 1]) / 2;
  const across = (s: number) =>
    Math.hypot(t[after(s) * 2] - t[s * 2], t[after(s) * 2 + 1] - t[s * 2 + 1]);
  const sizeOf = (i: number) => {
    const p = i * 6;
    return (
      Math.abs(
        (t[p + 2] - t[p]) * (t[p + 5] - t[p + 1]) - (t[p + 4] - t[p]) * (t[p + 3] - t[p + 1]),
      ) / 2
    );
  };
  /** Adds a point; the triangle it leads through gives the width. */
  const go = (b: Branch, x: number, y: number, triangle: number) => {
    const n = b.points.length;
    const way = Math.hypot(x - b.points[n - 2], y - b.points[n - 1]);
    if (way < 1e-4) return;
    b.points.push(x, y);
    b.widths.push(sizeOf(triangle) / way);
    b.length += way;
  };
  /**
   * Where a line ends that enters a triangle through a side: in its tip, or on the side ahead. The line
   * comes from the point at `k` of the branch, if there is one.
   */
  const tipOf = (s: number, p: number[], k: number): [number, number] => {
    const one = after(s);
    const two = after(one);
    const [a, b] = [across(one), across(two)];
    if (2 * sizeOf((s / 3) | 0) < 0.6 * a * b && Math.min(a, b) > 0.5 * Math.max(a, b))
      return [t[two * 2], t[two * 2 + 1]];
    const x = midX(s);
    const y = midY(s);
    const ahead = (q: number) => (midX(q) - x) * (x - p[k]) + (midY(q) - y) * (y - p[k + 1]);
    const first = k in p ? ahead(one) > ahead(two) : a < b;
    return first ? [midX(one), midY(one)] : [midX(two), midY(two)];
  };

  const branches: Branch[] = [];
  const passed = new Uint8Array(count * 3);
  /** Follows the triangles from a side on. */
  const walk = (from: number, start: Branch) => {
    let s = from;
    for (;;) {
      const enter = twin[s];
      passed[s] = 1;
      passed[enter] = 1;
      const i = (enter / 3) | 0;
      if (degree[i] === 3) {
        start.fork[1] = i;
        start.side[1] = enter;
        break;
      }
      if (degree[i] === 1) {
        const [x, y] = tipOf(enter, start.points, start.points.length - 4);
        go(start, x, y, i);
        break;
      }
      const one = after(enter);
      s = twin[one] >= 0 ? one : after(one);
      go(start, midX(s), midY(s), i);
      if (passed[s]) break;
    }
    branches.push(start);
  };
  const begin = (x: number, y: number, fork = -1, side = -1): Branch => ({
    points: [x, y],
    widths: [],
    length: 0,
    fork: [fork, -1],
    side: [side, -1],
  });
  const doorOf = (i: number) => [3 * i, 3 * i + 1, 3 * i + 2].find((s) => twin[s] >= 0)!;
  for (let i = 0; i < count; i++) {
    if (degree[i] === 0) {
      // A lone triangle: from its shortest side to the corner across.
      const all = [3 * i, 3 * i + 1, 3 * i + 2].sort((a, b) => across(a) - across(b));
      const far = after(after(all[0])) * 2;
      const b = begin(midX(all[0]), midY(all[0]));
      go(b, (t[far] + b.points[0]) / 2, (t[far + 1] + b.points[1]) / 2, i);
      if (b.widths.length) branches.push(b);
    } else if (degree[i] === 1) {
      const s = doorOf(i);
      if (passed[s]) continue;
      const b = begin(midX(s), midY(s));
      walk(s, b);
      const [x, y] = tipOf(s, b.points, 2);
      const way = Math.hypot(b.points[0] - x, b.points[1] - y);
      if (way < 1e-4) continue;
      b.points.unshift(x, y);
      b.widths.unshift(sizeOf(i) / way);
      b.length += way;
    }
  }
  for (let s = 0; s < count * 3; s++)
    if (twin[s] >= 0 && !passed[s] && degree[(s / 3) | 0] === 3)
      walk(s, begin(midX(s), midY(s), (s / 3) | 0, s));
  // What is left are rings.
  for (let s = 0; s < count * 3; s++)
    if (twin[s] >= 0 && !passed[s]) walk(s, { ...begin(midX(s), midY(s)), ring: true });

  const spines = joined(branches, (fork) => ({
    x: (t[fork * 6] + t[fork * 6 + 2] + t[fork * 6 + 4]) / 3,
    y: (t[fork * 6 + 1] + t[fork * 6 + 3] + t[fork * 6 + 5]) / 3,
    size: sizeOf(fork),
    width: Math.max(across(fork * 3), across(fork * 3 + 1), across(fork * 3 + 2)),
  }));
  // Short stubs beside the main lines are left out.
  return spines.filter(({ points: p, widths, loose }) => {
    if (!loose || spines.length < 2) return true;
    let length = 0;
    for (let i = 2; i < p.length; i += 2)
      length += Math.hypot(p[i] - p[i - 2], p[i + 1] - p[i - 1]);
    return length >= 2 * Math.max(...widths);
  });
}

interface Fork {
  x: number;
  y: number;
  size: number;
  width: number;
}

/** Drops spurs, and leads the straightest two of the branches that meet through each fork. */
function joined(branches: Branch[], forkOf: (triangle: number) => Fork): Spine[] {
  const meet = new Map<number, number[]>();
  branches.forEach((b, i) => {
    for (const end of [0, 1])
      if (b.fork[end] >= 0) {
        const list = meet.get(b.fork[end]);
        if (list) list.push(i * 2 + end);
        else meet.set(b.fork[end], [i * 2 + end]);
      }
  });
  const partner = new Map<number, number>();
  const gone = new Set<number>();
  for (const [triangle, ends] of meet) {
    const fork = forkOf(triangle);
    ends.sort((a, b) => branches[b >> 1].length - branches[a >> 1].length);
    const left = ends.filter((e, i) => {
      const b = branches[e >> 1];
      const spur = i > 1 && b.fork[(e & 1) ^ 1] < 0 && b.length < fork.width;
      if (spur) gone.add(e >> 1);
      return !spur;
    });
    if (left.length < 2) continue;
    let best: [number, number] = [left[0], left[1]];
    let least = Infinity;
    const away = left.map((e) => {
      // The way a branch takes shows at some distance.
      const p = branches[e >> 1].points;
      const step = e & 1 ? -2 : 2;
      let k = e & 1 ? p.length - 2 : 0;
      let x = 0;
      let y = 0;
      let l = 0;
      for (; k >= 0 && k < p.length && l < 2 * fork.width; k += step) {
        x = p[k] - fork.x;
        y = p[k + 1] - fork.y;
        l = Math.hypot(x, y);
      }
      return [x / (l || 1), y / (l || 1)];
    });
    for (let i = 0; i < left.length; i++)
      for (let j = 0; j < i; j++) {
        const turn = away[i][0] * away[j][0] + away[i][1] * away[j][1];
        if (turn < least) {
          least = turn;
          best = [left[i], left[j]];
        }
      }
    if (best[0] >> 1 === best[1] >> 1) continue;
    partner.set(best[0], best[1]);
    partner.set(best[1], best[0]);
  }

  const out: Spine[] = [];
  const used = new Set<number>(gone);
  const chain = (start: number, ring = false) => {
    let end = start;
    const spine: Spine = {
      points: [],
      widths: [],
      loose: !ring && branches[end >> 1].fork[end & 1] < 0,
    };
    for (;;) {
      const b = branches[end >> 1];
      used.add(end >> 1);
      const turned = (end & 1) === 1;
      const n = b.points.length;
      if (spine.points.length) {
        const m = spine.points.length;
        const fork = forkOf(b.fork[end & 1]);
        const x = b.points[turned ? n - 2 : 0];
        const y = b.points[turned ? n - 1 : 1];
        const way =
          Math.hypot(fork.x - spine.points[m - 2], fork.y - spine.points[m - 1]) +
          Math.hypot(x - fork.x, y - fork.y);
        const near = spine.widths.at(-1) ?? b.widths[turned ? b.widths.length - 1 : 0] ?? 0.4;
        const width = Math.min(fork.size / Math.max(way, 1e-3), near * 1.3);
        spine.points.push(fork.x, fork.y, x, y);
        spine.widths.push(width, width);
      } else spine.points.push(b.points[turned ? n - 2 : 0], b.points[turned ? n - 1 : 1]);
      if (turned)
        for (let i = n - 4; i >= 0; i -= 2) {
          spine.points.push(b.points[i], b.points[i + 1]);
          spine.widths.push(b.widths[i / 2]);
        }
      else {
        for (let i = 2; i < n; i++) spine.points.push(b.points[i]);
        spine.widths.push(...b.widths);
      }
      const next = partner.get(end ^ 1);
      if (next === undefined) spine.loose ||= !ring && b.fork[(end & 1) ^ 1] < 0;
      if (next === undefined || used.has(next >> 1)) break;
      end = next;
    }
    if (spine.widths.length) out.push(spine);
  };
  branches.forEach((b, i) => {
    if (used.has(i) || b.ring) return;
    if (!partner.has(i * 2)) chain(i * 2);
    else if (!partner.has(i * 2 + 1)) chain(i * 2 + 1);
  });
  branches.forEach((_, i) => {
    if (!used.has(i)) chain(i * 2, true);
  });
  return out;
}

/** Strokes along the spines; where the width changes, another pen takes over. */
export function strokesOf(spines: readonly Spine[], penOf: (width: number) => Pen): Stroke[] {
  const out: Stroke[] = [];
  for (const [i, turn] of shortest(spines.map((s) => s.points))) {
    const { points: p, widths } = spines[i];
    const n = widths.length;
    const at = (k: number) => 2 * (turn ? n - k : k);
    const widthOf = (k: number) => widths[turn ? n - 1 - k : k];
    let run = [p[at(0)], p[at(0) + 1]];
    let length = 0;
    let size = 0;
    const done = () => {
      if (length > 1e-3) out.push({ points: run, pen: penOf(size / length) });
      run = run.slice(-2);
      length = 0;
      size = 0;
    };
    for (let k = 0; k < n; k++) {
      const [x, y] = [p[at(k + 1)], p[at(k + 1) + 1]];
      const m = run.length;
      const way = Math.hypot(x - run[m - 2], y - run[m - 1]);
      const w = widthOf(k);
      if (length > 0.4 && Math.abs(w - size / length) > 0.06) done();
      // Points that hardly bend the line are left out.
      if (run.length > 2 && straight(run, x, y)) run.length -= 2;
      run.push(x, y);
      length += way;
      size += way * w;
    }
    done();
  }
  return out;
}

/** Whether a run's last point lies on the way from the one before it to the next. */
function straight(run: number[], x: number, y: number): boolean {
  const n = run.length;
  const [ax, ay, bx, by] = run.slice(n - 4);
  const l = Math.hypot(x - ax, y - ay);
  if (l < 1e-6) return false;
  const off = Math.abs((bx - ax) * (y - ay) - (by - ay) * (x - ax)) / l;
  return off < 0.004 && (bx - ax) * (x - bx) + (by - ay) * (y - by) > 0;
}

/** Puts points on long edges, a hair off the line, as those right on it would be left out again. */
function refined(p: Float64Array): Float64Array {
  let count = 0;
  const n = p.length;
  const parts = new Int32Array(n / 2);
  for (let i = 0; i < n; i += 2) {
    const j = i + 2 === n ? 0 : i + 2;
    parts[i / 2] = Math.max(1, Math.ceil(Math.hypot(p[j] - p[i], p[j + 1] - p[i + 1]) / STEP));
    count += parts[i / 2];
  }
  if (count === n / 2) return p;
  const out = new Float64Array(count * 2);
  let k = 0;
  for (let i = 0; i < n; i += 2) {
    const j = i + 2 === n ? 0 : i + 2;
    const dx = p[j] - p[i];
    const dy = p[j + 1] - p[i + 1];
    const hair = 5e-4 / (Math.hypot(dx, dy) || 1);
    const many = parts[i / 2];
    for (let q = 0; q < many; q++) {
      const side = q === 0 ? 0 : q % 2 ? hair : -hair;
      out[k++] = p[i] + (dx * q) / many - dy * side;
      out[k++] = p[i + 1] + (dy * q) / many + dx * side;
    }
  }
  return out;
}
