/**
 * The prime tower: which filaments a plate needs, how large its tower gets, and where it can stand. The
 * engine knows the size and the edge of the bed; keeping clear of the objects is done here.
 */
import { paintStates } from '@alpaca/formats';
import { bedOf } from '../project/import.ts';
import { itemBox } from '../project/meshes.ts';
import type { Project } from '../project/types.ts';
import type { Catalog } from '../settings/catalog.ts';
import { at, bool, list, num } from '../settings/values.ts';
import { engineTool } from './client.ts';
import { jobFor, jobKey, printed } from './job.ts';
import type { Config, Schema, SliceJob } from './types.ts';

type Point = [number, number];

export interface Tower {
  /** The corner the engine calls the tower's position, in millimetres on the bed. */
  position: Point;
  /** Its ground with the brim, and without, relative to the position. */
  ground: Point[];
  body: Point[];
  height: number;
  /** False when there is no room for it on the plate. */
  fits: boolean;
}

const WHOLE_OBJECT = [
  'outer_wall_filament_id',
  'inner_wall_filament_id',
  'sparse_infill_filament_id',
  'internal_solid_filament_id',
  'top_surface_filament_id',
  'bottom_surface_filament_id',
];
const SUPPORT = ['support_filament', 'support_interface_filament'];

/** The filaments that a plate prints with, starting at 1. */
export function filamentsOf(job: SliceJob): number[] {
  const count = list(job.config.filament_colour).length || 1;
  const used = new Set<number>();
  const add = (v: unknown) => {
    const n = Number(v);
    if (n >= 1 && n <= count) used.add(n);
  };
  for (const o of job.objects) {
    const own = (key: string) => at(o.config[key]) ?? at(job.config[key]);
    const base = at(o.config.extruder) || '1';
    for (const p of o.parts) {
      if (p.type !== 'part' && p.type !== 'modifier') continue;
      if (p.type === 'part' || p.config.extruder) add(at(p.config.extruder) || base);
      const states = new Set<number>();
      for (const [, code] of p.paint?.color ?? []) paintStates(code, states);
      for (const s of states) add(s);
    }
    for (const key of WHOLE_OBJECT) add(own(key));
    if (own('enable_support') === '1' || Number(own('raft_layers')) > 0)
      for (const key of SUPPORT) add(own(key));
  }
  for (const e of job.customGcodes ?? []) if (e.type === 'tool_change') add(e.extruder);
  return [...used].sort((a, b) => a - b);
}

const mayPrint = (config: Config, filaments: number[]) =>
  bool(config.enable_prime_tower) &&
  (filaments.length > 1 || /smooth/i.test(at(config.timelapse_type) ?? ''));

/** Room between the tower and an object, for its brim and the nozzle. */
const CLEAR = 3;

interface Box2 {
  min: Point;
  max: Point;
}

const boxOf = (points: Point[]): Box2 => ({
  min: [Math.min(...points.map((p) => p[0])), Math.min(...points.map((p) => p[1]))],
  max: [Math.max(...points.map((p) => p[0])), Math.max(...points.map((p) => p[1]))],
});

/** The free spot for a box that is nearest to where it is wanted; null when there is none. */
export function nearestFree(want: Point, ground: Box2, area: Box2, taken: Box2[]): Point | null {
  const lo = [0, 1].map((a) => area.min[a] - ground.min[a]);
  const hi = [0, 1].map((a) => area.max[a] - ground.max[a]);
  if (lo[0] > hi[0] || lo[1] > hi[1]) return null;
  const clamp = (v: number, a: number) => Math.min(hi[a], Math.max(lo[a], v));
  // The nearest free spot touches something: the wanted line, an edge of the bed, or an object.
  const lines = [0, 1].map((a) => {
    const at = [clamp(want[a], a), lo[a], hi[a]];
    for (const b of taken) at.push(b.min[a] - ground.max[a], b.max[a] - ground.min[a]);
    return at.filter((v) => v >= lo[a] - 1e-6 && v <= hi[a] + 1e-6);
  });
  let best: Point | null = null;
  let distance = Infinity;
  for (const x of lines[0])
    for (const y of lines[1]) {
      const far = Math.hypot(x - want[0], y - want[1]);
      if (far >= distance) continue;
      const free = taken.every(
        (b) =>
          x + ground.max[0] <= b.min[0] + 1e-6 ||
          x + ground.min[0] >= b.max[0] - 1e-6 ||
          y + ground.max[1] <= b.min[1] + 1e-6 ||
          y + ground.min[1] >= b.max[1] - 1e-6,
      );
      if (!free) continue;
      distance = far;
      best = [x, y];
    }
  return best;
}

type Call = (op: string, args: unknown) => Promise<{ result: any }>;

/** Measured and placed anew; `towerFor` remembers the answer. */
export async function placeTower(
  project: Project,
  plate: string,
  schema: Schema,
  catalog: Catalog,
  call: Call = engineTool,
): Promise<Tower | null> {
  const job = jobFor(project, plate, schema, catalog);
  const filaments = filamentsOf(job);
  if (!mayPrint(job.config, filaments)) return null;
  const items = printed(project, plate);
  const boxes = items.map(itemBox);
  const heights = items.flatMap((i) => [
    num(i.settings.layer_height ?? job.config.layer_height),
    ...(i.layerHeights ?? []).filter((_, k) => k % 2 === 1),
  ]);
  const args = {
    config: job.config,
    filaments,
    maxHeight: Math.max(...boxes.map((b) => b.max[2])),
    layerHeight: Math.min(...heights.filter((h) => h > 0)),
    objects: items.length,
    plate: 0,
    printerModelId: catalog.modelId(project.printer.preset),
  };
  const chosen = project.plates.find((p) => p.id === plate)?.tower;
  const { result } = await call('wipe_tower_footprint', {
    ...args,
    ...(chosen ? { position: chosen } : {}),
  });
  if (!result.printed) return null;
  const spot = chosen ? result.placement : result.defaultPosition;
  const bed = bedOf(catalog.values('machine', project.printer.preset));
  const areas: Box2[] = (result.printableArea ?? []).map(boxOf);
  const area = areas[0] ?? { min: [0, 0], max: [bed.width, bed.depth] };
  const taken = [
    ...boxes.map(
      (b): Box2 => ({
        min: [b.min[0] - CLEAR, b.min[1] - CLEAR],
        max: [b.max[0] + CLEAR, b.max[1] + CLEAR],
      }),
    ),
    ...bed.keepOut,
  ];
  const free = nearestFree([spot.x, spot.y], boxOf(result.footprint), area, taken);
  const round = (v: number) => Math.round(v * 1000) / 1000;
  const position: Point = free ?? [spot.x, spot.y];
  return {
    position: [round(position[0]), round(position[1])],
    ground: result.footprint,
    body: result.outline,
    height: result.height,
    fits: !!free,
  };
}

const known = new Map<string, Promise<Tower | null>>();
/** The tower of a plate as it is now. Asked again for the same state, it answers at once. */
export function towerFor(
  project: Project,
  plate: string,
  schema: Schema,
  catalog: Catalog,
): Promise<Tower | null> {
  const key = jobKey(project, plate);
  let tower = known.get(key);
  if (!tower) {
    tower = placeTower(project, plate, schema, catalog);
    known.set(key, tower);
    tower.catch(() => known.delete(key));
    if (known.size > 30) known.delete(known.keys().next().value!);
  }
  return tower;
}
