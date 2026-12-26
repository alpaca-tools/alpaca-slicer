/**
 * Lines around the objects: a brim holds the first layer down, a skirt gets the plastic flowing. Both are
 * laid out for the whole plate at once, in its own coordinates.
 */
import { type Area, areaOf, boundsOf, type Island, islandsOf } from './area.ts';
import type { Clip, Raw } from './clip.ts';
import type { Stroke } from './infill.ts';
import { edgePen, type LiveObject, num, type Pen, type Values, word } from './plan.ts';

/** An object as it stands on the plate. */
export interface Standing {
  object: LiveObject;
  /** Its settings on top of the plate's. */
  config: Values;
  /** Its first layer, in its own place. */
  outline: Area;
}

/** How well materials stick, and how long a piece of them may get before it warps (200 mm for the others). */
const STICKS: Record<string, [adhesion: number, length: number]> = {
  FLEX: [0.5, 1000],
  TPU: [0.5, 1000],
  PETG: [2, 100],
  PET: [2, 100],
  PCTG: [2, 200],
  PC: [1, 40],
  ABS: [1, 100],
  ASA: [1, 100],
  PA: [1, 100],
};

function sticks(material: string): [adhesion: number, length: number] {
  const [base, more] = material.toUpperCase().split('-');
  const known = STICKS[base] ?? (/^PA\d/.test(base) ? STICKS.PA : undefined) ?? [1, 200];
  // Fibres make PETG stick like the others.
  return base === 'PETG' && more ? [1, known[1]] : known;
}

/** How wide a brim has to be, by OrcaSlicer's rule: tall and slender or large first layers need one. */
function autoWidth({ object, config, outline }: Standing): number {
  const [x0, y0, x1, y1] = boundsOf(outline.paths);
  const height = object.max[2] - object.min[2];
  const length = Math.hypot(x1 - x0, y1 - y0);
  const [xx, yy] = stiffness(outline);
  const fastest = Math.max(
    250,
    ...['outer_wall_speed', 'inner_wall_speed', 'sparse_infill_speed'].map((k) => num(config, k)),
  );
  const tool = Math.max(1, num(config, 'extruder', 1)) - 1;
  const [adhesion, limit] = sticks(config.filament_type?.[tool] ?? 'PLA');
  const topples = (Math.max(((y1 - y0) * height) / xx, ((x1 - x0) * height) / yy) * height) / 1920;
  const warps = ((length * 8) / limit) * (Math.min(height, 30) / 30);
  const width = adhesion * Math.min(Math.max(topples * fastest, warps), 18, 1.5 * length);
  return width < 5 && width < 1.5 * length ? 0 : Math.min(width, 18);
}

/** Second moments of an area about its own centre, against tipping forwards and sideways. */
function stiffness(a: Area): [number, number] {
  let size = 0;
  let sx = 0;
  let sy = 0;
  let xx = 0;
  let yy = 0;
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
      yy += (f * (x * x + x * u + u * u)) / 12;
      xx += (f * (y * y + y * v + v * v)) / 12;
      x = u;
      y = v;
    }
  }
  return [Math.max(1e-6, xx - (sy * sy) / size), Math.max(1e-6, yy - (sx * sx) / size)];
}

/** The settings that decide about brim and skirt. */
export const EDGE_SETTINGS = [
  'brim_type',
  'brim_width',
  'brim_object_gap',
  'brim_flow_ratio',
  'skirt_type',
  'skirt_loops',
  'skirt_distance',
  'skirt_height',
  'skirt_speed',
  'draft_shield',
  'initial_layer_line_width',
  'initial_layer_speed',
  'initial_layer_acceleration',
  'inner_wall_line_width',
  'inner_wall_speed',
  'outer_wall_speed',
  'sparse_infill_speed',
  'default_acceleration',
  'print_flow_ratio',
  'filament_max_volumetric_speed',
  'filament_type',
  'nozzle_diameter',
  'extruder',
];

const moved = (paths: readonly Float64Array[], [dx, dy]: readonly [number, number]) =>
  paths.map((p) => p.map((v, i) => v + (i % 2 ? dy : dx)));

/** The area that an object's brim covers, in the object's own place. */
function brimArea(c: Clip, s: Standing, spacing: number): Raw | null {
  const type = word(s.config, 'brim_type');
  const auto = type === 'auto_brim' || type === '';
  const outside = auto || type === 'outer_only' || type === 'outer_and_inner';
  const within = type === 'inner_only' || type === 'outer_and_inner';
  if (!s.outline.id || !(outside || within)) return null;
  const gap = num(s.config, 'brim_object_gap');
  const whole = (w: number) => Math.floor(w / spacing / 2 + 1e-9) * spacing * 2;
  const width = whole(auto ? autoWidth(s) : num(s.config, 'brim_width'));
  const height = s.object.max[2] - s.object.min[2];
  /** Small feet of tall objects get a brim even if the whole doesn't need one. */
  const widthOf = (i: Island): number => {
    if (!auto) return width;
    const [x0, y0, x1, y1] = i.bounds;
    const slim = height > 10 && width < spacing && i.size / around(i.paths[0]) < 1.1;
    return whole(Math.min(slim ? width + whole(5) : width, Math.max(x1 - x0, y1 - y0)));
  };
  const parts: Raw[] = [];
  if (outside)
    for (const i of islandsOf(s.outline)) {
      const w = widthOf(i);
      if (!w) continue;
      const edge = c.offset(c.send([i.paths[0]]), gap, true);
      parts.push(c.minus(c.offset(edge, w, true), edge));
    }
  if (within && width) {
    const holes = s.outline.paths.filter((p) => areaOf(p) < 0).map((p) => turned(p));
    if (holes.length) {
      const edge = c.offset(c.send(holes), -gap, true);
      parts.push(c.minus(edge, c.offset(edge, -width, true)));
    }
  }
  return parts.length ? c.union(...parts) : null;
}

/** The brims of all objects; where they meet, they share their lines. */
export function brims(c: Clip, standing: Standing[], height: number): Stroke[] {
  const out: Stroke[] = [];
  const islands: Float64Array[] = [];
  const byTool = new Map<number, { pen: Pen; paths: Float64Array[] }>();
  for (const s of standing) {
    if (!s.outline.id) continue;
    const pen = edgePen(s.config, 'Brim', height, true);
    const area = brimArea(c, s, pen.line.spacing);
    let edge = c.offset(c.raw(s.outline), num(s.config, 'brim_object_gap'), true);
    const holes = s.outline.paths.filter((p) => areaOf(p) < 0).map(turned);
    if (holes.length && !/inner/.test(word(s.config, 'brim_type'))) {
      // The brim of something that stands in a hole keeps clear of the hole's edge.
      const all = c.send(holes);
      edge = c.union(edge, c.minus(all, c.offset(all, -pen.line.spacing, true)));
    }
    for (const at of s.object.at) islands.push(...moved(c.area(edge).paths, at));
    if (!area) continue;
    const { paths } = c.area(area);
    let group = byTool.get(pen.tool);
    if (!group) {
      group = { pen, paths: [] };
      byTool.set(pen.tool, group);
    }
    for (const at of s.object.at) group.paths.push(...moved(paths, at));
  }
  if (!byTool.size) return out;
  let taken = c.send(islands);
  for (const { pen, paths } of byTool.values()) {
    const free = c.minus(c.clean(c.send(paths), 0), taken);
    taken = c.union(taken, free);
    const { spacing } = pen.line;
    for (const island of islandsOf(c.area(free))) {
      let ring = c.offset(c.send(island.paths), -spacing / 2, true);
      while (!c.empty(ring)) {
        ring = c.clean(ring, 0.0125);
        for (const p of c.area(ring).paths) out.push({ points: closed(p), pen });
        ring = c.offset(c.offset(ring, -1.3 * spacing, true), 0.3 * spacing, true);
      }
    }
  }
  return out;
}

/** Whether a layer, counted from 0, has a skirt. */
export const hasSkirt = (config: Values, layer: number): boolean =>
  num(config, 'skirt_loops') > 0 &&
  (layer < num(config, 'skirt_height', 1) || word(config, 'draft_shield') === 'enabled');

/** Loops around everything that stands on the plate, brims included. */
export function skirt(
  c: Clip,
  config: Values,
  standing: Standing[],
  brim: Stroke[],
  height: number,
  layer: number,
): Stroke[] {
  const pen = edgePen(config, 'Skirt', height, layer === 0);
  const { spacing } = pen.line;
  const loops = Math.round(num(config, 'skirt_loops'));
  const tall = num(config, 'skirt_height', 1) > 1 || word(config, 'draft_shield') === 'enabled';
  const groups: Float64Array[][] = [];
  for (const s of standing)
    for (const at of s.object.at) {
      const [x0, y0] = s.object.min;
      const [x1, y1] = s.object.max;
      // Higher up, an object may be wider than its first layer.
      const all = tall ? [Float64Array.of(x0, y0, x1, y0, x1, y1, x0, y1)] : s.outline.paths;
      if (all.length) groups.push(moved(all, at));
    }
  const brimmed = brim.map((s) => s.points);
  const each = word(config, 'skirt_type') === 'perobject';
  const out: Stroke[] = [];
  for (const group of each ? groups : [[...groups.flat(), ...brimmed]]) {
    if (!group.length) continue;
    const hull = c.send([hullOf(group)]);
    for (let k = 0; k < loops; k++) {
      const by = num(config, 'skirt_distance', 2) + (k + 0.5) * spacing;
      for (const p of c.area(c.offset(hull, by, true)).paths) out.push({ points: closed(p), pen });
    }
  }
  return out;
}

function around(p: Float64Array): number {
  let sum = 0;
  let x = p[p.length - 2];
  let y = p[p.length - 1];
  for (let i = 0; i < p.length; i += 2) {
    sum += Math.hypot(p[i] - x, p[i + 1] - y);
    x = p[i];
    y = p[i + 1];
  }
  return sum;
}

function closed(p: Float64Array): Float64Array {
  const out = new Float64Array(p.length + 2);
  out.set(p);
  out[p.length] = p[0];
  out[p.length + 1] = p[1];
  return out;
}

export function turned(p: Float64Array): Float64Array {
  const out = new Float64Array(p.length);
  for (let i = 0; i < p.length; i += 2) {
    out[i] = p[p.length - 2 - i];
    out[i + 1] = p[p.length - 1 - i];
  }
  return out;
}

/** The outline of a rubber band around some points, counter-clockwise. */
export function hullOf(paths: readonly ArrayLike<number>[]): Float64Array {
  const points: Array<[number, number]> = [];
  for (const p of paths) for (let i = 0; i < p.length; i += 2) points.push([p[i], p[i + 1]]);
  points.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const half = (list: Array<[number, number]>) => {
    const out: Array<[number, number]> = [];
    for (const p of list) {
      while (out.length > 1) {
        const [a, b] = out.slice(-2);
        if ((b[0] - a[0]) * (p[1] - a[1]) - (b[1] - a[1]) * (p[0] - a[0]) > 1e-9) break;
        out.pop();
      }
      out.push(p);
    }
    out.pop();
    return out;
  };
  return Float64Array.from([...half(points), ...half(points.reverse())].flat());
}
