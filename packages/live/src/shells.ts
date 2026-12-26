/** Sorts the area inside the walls into top, bottom, bridges, solid and sparse infill. */
import { type Area, boundsOf, contains, islandsOf, NOTHING, sizeOf } from './area.ts';
import type { Clip, Raw } from './clip.ts';
import { cross, type Family } from './infill.ts';
import type { Line, ShellPlan } from './plan.ts';

/** What of a layer lies open to the air above and below. */
export interface Exposed {
  top: Area;
  bottom: Area;
}

export function exposed(
  c: Clip,
  outline: Area,
  above: Area | null,
  below: Area | null,
  width: number,
): Exposed {
  const open = (next: Area | null) => {
    if (!next) return outline;
    if (next === outline) return NOTHING;
    const d = c.minus(c.raw(outline), c.raw(next));
    return c.empty(d) ? NOTHING : c.area(c.open(d, width / 10));
  };
  const bottom = open(below);
  let top = open(above);
  if (top.id && bottom.id)
    top = top === bottom ? NOTHING : c.area(c.minus(c.raw(top), c.raw(bottom)));
  return { top, bottom };
}

export interface Bridge {
  area: Area;
  /** Direction of the lines in degrees. */
  angle: number;
}

export interface Surfaces {
  top: Area;
  bottom: Area;
  solid: Area;
  sparse: Area;
  bridges: Bridge[];
  /** Bridges over sparse infill. */
  over: Bridge[];
}

export const NO_SURFACES: Surfaces = {
  top: NOTHING,
  bottom: NOTHING,
  solid: NOTHING,
  sparse: NOTHING,
  bridges: [],
  over: [],
};

export interface ShellInput {
  /** The area inside the walls of this region. */
  fill: Area;
  /** Tops of the layers above and bottoms of those below that this layer has to carry. */
  shell: Area[];
  /** The areas inside the walls of this layer and of the layers that `shell` comes from. */
  fills: Area[];
  own: Exposed;
  /** Whether what lies open below hangs in the air. */
  hangs: boolean;
}

export function makeShells(c: Clip, p: ShellPlan, input: ShellInput): Surfaces {
  const { fill, own, hangs } = input;
  if (!fill.id) return NO_SURFACES;
  const F = c.raw(fill);
  const none = c.send([]);
  let bottom = p.bottom && own.bottom.id ? c.and(F, c.raw(own.bottom)) : none;
  let top = p.top && own.top.id ? c.and(F, c.raw(own.top)) : none;
  let inside = F;
  if (!c.empty(bottom)) inside = c.minus(inside, bottom);
  if (!c.empty(top)) inside = c.minus(inside, top);
  let solid = none;
  let sparse = inside;
  if (p.density >= 0.9999) {
    solid = inside;
    sparse = none;
  } else if (!c.empty(inside)) {
    const carried = [...new Set(input.shell)].filter((a) => a.id);
    let shell = carried.length ? c.and(c.union(...carried.map((a) => c.raw(a))), inside) : none;
    if (p.ensure) {
      const fills = [...new Set(input.fills)].filter((a) => a !== fill);
      if (fills.length) {
        const holes = fills.some((a) => !a.id)
          ? none
          : c.all(
              [F, ...fills.map((a) => c.raw(a))],
              boundsOf([...fill.paths, ...fills.flatMap((a) => a.paths)]),
            );
        shell = c.union(shell, c.minus(inside, holes));
      }
    }
    if (!c.empty(shell)) {
      // Nothing narrower than a line, no gaps too narrow for sparse infill, and a little overlap.
      const m = 1.05 * p.solid;
      const tidy = c.offset(
        c.offset(c.offset(shell, -0.325 * m), (0.325 + 0.6) * m),
        -(0.6 - 0.2) * m,
      );
      const kept = dropSpecks(c, tidy, m, inside);
      if (!c.empty(kept)) {
        solid = c.and(inside, kept);
        sparse = c.minus(inside, kept);
      }
    }
  }

  const bridges: Bridge[] = [];
  const close = 0.55 * 0.65 * 1.05 * p.solid;
  /** Lets a surface reach into its neighbours, which gives it something to hold on to. */
  const grow = (area: Raw, zones: Array<[zone: Raw, by: number]>): Raw => {
    const reach = zones
      .filter(([zone, by]) => by > 0 && !c.empty(zone))
      .map(([zone, by]) => c.and(c.offset(area, by), zone));
    return reach.every((r) => c.empty(r)) ? area : c.close(c.union(area, ...reach), close);
  };
  if (!c.empty(bottom) && hangs) {
    const grown = grow(bottom, [
      [solid, p.intoSolid],
      [sparse, p.intoSparse],
      [top, p.intoSolid],
    ]);
    const loose = c.area(bottom);
    for (const { paths } of islandsOf(c.area(c.and(grown, F)))) {
      const area = c.areas.of(paths);
      const own = c.area(c.and(c.raw(area), bottom));
      if (own.id) bridges.push({ area, angle: bridgeAngle(own, loose, fill) });
    }
    solid = c.minus(solid, grown);
    sparse = c.minus(sparse, grown);
    top = c.minus(top, grown);
    bottom = none;
  } else if (!c.empty(bottom)) {
    bottom = grow(bottom, [
      [solid, p.intoSolid],
      [sparse, p.intoSparse],
    ]);
    solid = c.minus(solid, bottom);
    sparse = c.minus(sparse, bottom);
  }
  if (!c.empty(top)) {
    top = grow(top, [
      [solid, p.intoSolid],
      [sparse, p.intoSparse],
    ]);
    solid = c.minus(solid, top);
    sparse = c.minus(sparse, top);
  }

  let rest = c.area(sparse);
  if (p.small > 0 && p.density > 0) {
    const small = islandsOf(rest).filter((i) => i.size <= p.small);
    if (small.length) {
      solid = c.union(solid, c.send(small.flatMap((i) => i.paths)));
      rest = c.areas.of(
        islandsOf(rest)
          .filter((i) => i.size > p.small)
          .flatMap((i) => i.paths),
      );
    }
  }
  return {
    top: c.area(top),
    bottom: c.area(bottom),
    solid: c.area(solid),
    sparse: rest,
    bridges,
    over: [],
  };
}

/** Leaves out tiny spots of solid infill, unless they fill all the room there is. */
function dropSpecks(c: Clip, tidy: Raw, m: number, inside: Raw): Raw {
  const area = c.area(tidy);
  const pieces = islandsOf(area);
  const small = pieces.filter((i) => i.size < 1.5 * m);
  if (!small.length) return tidy;
  const rooms = islandsOf(c.area(inside));
  const kept = pieces.filter((i) => {
    if (i.size >= 1.5 * m) return true;
    const [x, y] = i.paths[0];
    const room = rooms.find((r) => contains(r.paths[0], x, y));
    return !!room && room.size < i.size * 1.5;
  });
  return kept.length === pieces.length ? tidy : c.send(kept.flatMap((i) => i.paths));
}

/**
 * The direction in which a bridge's lines hang in the air the least. `loose` is all that hangs, `fill` the
 * area inside the walls: edges of the bridge that border on more infill are held, the others are not.
 */
function bridgeAngle(own: Area, loose: Area, fill: Area): number {
  const free: Array<[number, number]> = [];
  let held = 0;
  for (const p of own.paths) {
    let x = p[p.length - 2];
    let y = p[p.length - 1];
    for (let i = 0; i < p.length; i += 2) {
      const dx = p[i] - x;
      const dy = p[i + 1] - y;
      const length = Math.hypot(dx, dy);
      if (length > 0.01) {
        const parts = Math.min(20, Math.ceil(length / 2));
        for (let k = 0; k < parts; k++) {
          const f = (k + 0.5) / parts;
          // The area lies on the left, so this is just outside of it.
          const px = x + dx * f + (dy / length) * 0.05;
          const py = y + dy * f - (dx / length) * 0.05;
          if (inside(fill, px, py) && !inside(loose, px, py)) held += length / parts;
          else free.push([dx / parts, dy / parts]);
        }
      }
      x = p[i];
      y = p[i + 1];
    }
  }
  const loosely = free.reduce((sum, [x, y]) => sum + Math.hypot(x, y), 0);
  if (loosely < 0.02 * (held + loosely) || !free.length) return shortWay(own);
  let best = 0;
  let least = Infinity;
  const tried = new Set<number>();
  for (const [x, y] of free) {
    const degrees = Math.round((((Math.atan2(y, x) * 180) / Math.PI + 360) % 180) / 5) * 5;
    if (tried.has(degrees)) continue;
    tried.add(degrees);
    const a = Math.atan2(y, x);
    const nx = -Math.sin(a);
    const ny = Math.cos(a);
    let cost = 0;
    for (const [u, v] of free) cost += Math.abs(u * nx + v * ny);
    if (cost < least - 1e-6) {
      least = cost;
      best = a;
    }
  }
  return (best * 180) / Math.PI;
}

const inside = (a: Area, x: number, y: number): boolean => {
  let n = 0;
  for (const p of a.paths) if (contains(p, x, y)) n++;
  return n % 2 === 1;
};

/** Across the narrower side of an area. */
export function shortWay(a: Area): number {
  let size = 0;
  let sx = 0;
  let sy = 0;
  let xx = 0;
  let yy = 0;
  let xy = 0;
  for (const p of a.paths) {
    let x = p[p.length - 2];
    let y = p[p.length - 1];
    for (let i = 0; i < p.length; i += 2) {
      const u = p[i];
      const v = p[i + 1];
      const f = x * v - u * y;
      size += f / 2;
      sx += (f * (x + u)) / 6;
      sy += (f * (y + v)) / 6;
      xx += (f * (x * x + x * u + u * u)) / 12;
      yy += (f * (y * y + y * v + v * v)) / 12;
      xy += (f * (2 * x * y + x * v + u * y + 2 * u * v)) / 24;
      x = u;
      y = v;
    }
  }
  if (size < 1e-9) return 0;
  const cx = sx / size;
  const cy = sy / size;
  const a11 = xx / size - cx * cx;
  const a22 = yy / size - cy * cy;
  const a12 = xy / size - cx * cy;
  // The long axis, turned by a right angle.
  return (Math.atan2(2 * a12, a11 - a22) / 2) * (180 / Math.PI) + 90;
}

/** What lies below an area that may need a bridge. */
export interface Below {
  /** The area inside the walls of the next layer below, and what of it is solid. */
  fill: Area;
  solids: Area[];
  /** Sparse infill of all the layers that a bridge sags into. */
  sparse: Area[];
  /** Bridges in those layers, which have filled the room already. */
  filled: Area[];
  /** The lines of that infill, which can carry a bridge. */
  lines: Family[];
}

/**
 * Bridges over sparse infill, by the rules of Orca's `bridge_over_infill`: they run across the lines below
 * and reach from one of them to another. What they cover is taken out of the solid and the sparse area.
 */
export function innerBridges(c: Clip, p: ShellPlan, s: Surfaces, below: Below): Surfaces {
  const worth = overSparse(c, p, s.solid, below);
  if (!worth || !below.lines.length || below.sparse.some((a) => !a.id)) return s;
  const w = p.solid;
  let hollow = c.all(
    below.sparse.map((a) => c.raw(a)),
    boundsOf(below.sparse.flatMap((a) => a.paths)),
  );
  if (below.filled.length) hollow = c.minus(hollow, c.union(...below.filled.map((a) => c.raw(a))));
  const deep = c.offset(hollow, 1.5 * w);
  const area = c.and(c.offset(worth, p.bridge.spacing), deep);
  const core = c.offset(deep, -4.5 * w);
  if (c.empty(area) || c.empty(core)) return s;
  const room = c.union(area, c.and(c.raw(s.sparse), deep));
  let taken: Raw | null = null;
  const over: Bridge[] = [];
  for (const island of islandsOf(c.area(area))) {
    const piece = c.areas.of(island.paths);
    if (c.empty(c.and(c.raw(piece), core))) continue;
    const angle = acrossLines(piece, below.lines);
    let held = c.and(heldBy(c, piece, below.lines, angle, p.bridge), room);
    if (taken) held = c.minus(held, taken);
    if (c.empty(held)) continue;
    taken = taken ? c.union(taken, held) : held;
    over.push({ area: c.area(held), angle: (angle * 180) / Math.PI });
  }
  if (!taken) return s;
  return {
    ...s,
    solid: c.area(c.minus(c.raw(s.solid), taken)),
    sparse: c.area(c.minus(c.raw(s.sparse), taken)),
    over,
  };
}

/** The direction across those lines below that the area's edge is closest to. */
function acrossLines(area: Area, lines: Family[]): number {
  if (lines.length === 1) return lines[0].angle + Math.PI / 2;
  const votes = lines.map(() => 0);
  for (const p of area.paths) {
    let x = p[p.length - 2];
    let y = p[p.length - 1];
    for (let i = 0; i < p.length; i += 2) {
      const dx = p[i] - x;
      const dy = p[i + 1] - y;
      const parts = Math.max(1, Math.ceil(Math.hypot(dx, dy) / 2));
      for (let k = 0; k < parts; k++) {
        const px = x + (dx * k) / parts;
        const py = y + (dy * k) / parts;
        let best = 0;
        let near = Infinity;
        for (let n = 0; n < lines.length; n++) {
          const u = place(lines[n], px, py);
          const d = Math.abs(u - Math.round(u)) * lines[n].step;
          if (d < near) {
            near = d;
            best = n;
          }
        }
        votes[best]++;
      }
      x = p[i];
      y = p[i + 1];
    }
  }
  return lines[votes.indexOf(Math.max(...votes))].angle + Math.PI / 2;
}

/** Which line of a family a point is at; in between, a fraction. */
const place = (f: Family, x: number, y: number): number =>
  (y * Math.cos(f.angle) - x * Math.sin(f.angle) - f.from) / f.step;

/** Widens an area along a direction until its ends lie on lines below. */
function heldBy(c: Clip, area: Area, lines: Family[], angle: number, bridge: Line): Raw {
  const dx = Math.cos(angle);
  const dy = Math.sin(angle);
  const step = bridge.spacing;
  const ends = cross(area.paths, { angle, from: 0, step });
  const rates = lines.map((f) => Math.sin(angle - f.angle) / f.step);
  /** The way from a point to the next line, forwards or backwards. */
  const toLine = (x: number, y: number, way: 1 | -1): number => {
    let near = Infinity;
    for (let n = 0; n < lines.length; n++) {
      const rate = rates[n] * way;
      if (Math.abs(rate) < 1e-6) continue;
      const u = place(lines[n], x, y);
      const next = rate > 0 ? Math.ceil(u) : Math.floor(u);
      near = Math.min(near, (next - u) / rate);
    }
    return (Number.isFinite(near) ? near : 0) + bridge.width;
  };
  const strips: Float64Array[] = [];
  const half = step / 2 + 0.01;
  for (let i = 0; i + 1 < ends.count; i += 2) {
    const a = ends.pieces[i];
    const b = ends.pieces[i + 1];
    const back = toLine(ends.x[a], ends.y[a], -1);
    const on = toLine(ends.x[b], ends.y[b], 1);
    const x0 = ends.x[a] - dx * back;
    const y0 = ends.y[a] - dy * back;
    const x1 = ends.x[b] + dx * on;
    const y1 = ends.y[b] + dy * on;
    strips.push(
      Float64Array.of(
        x0 + dy * half,
        y0 - dx * half,
        x1 + dy * half,
        y1 - dx * half,
        x1 - dy * half,
        y1 + dx * half,
        x0 - dy * half,
        y0 + dx * half,
      ),
    );
  }
  return c.clean(c.send(strips), 0);
}

/** Solid areas above sparse infill that are worth a bridge. */
function overSparse(
  c: Clip,
  p: ShellPlan,
  solid: Area,
  below: { fill: Area; solids: Area[] },
): Raw | null {
  if (!solid.id || p.density >= 0.9999) return null;
  const s = p.solid;
  const n = p.filter ? 3 : 1;
  let loose = c.offset(c.raw(below.fill), -n * s);
  const solids = below.solids.filter((a) => a.id).map((a) => c.raw(a));
  if (solids.length)
    loose = c.minus(loose, c.offset(c.offset(c.union(...solids), -s), (1 + n) * s));
  if (c.empty(loose)) return null;
  const found: Raw[] = [];
  for (const island of islandsOf(solid)) {
    const area = c.areas.of(island.paths);
    const free = c.area(c.and(c.raw(area), loose));
    if (!free.id) continue;
    const size = sizeOf(free);
    if (size < island.size - 1e-3 && size <= 9 * s * s) continue;
    found.push(c.and(c.raw(area), c.offset(c.raw(free), 4 * s)));
  }
  return found.length ? c.union(...found) : null;
}
