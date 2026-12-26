/** Slices a plate a few layers at a time and keeps what it worked out, so that a change costs little. */
import { FEATURES, type Mesh, type Toolpath, ToolpathBuilder, TRAVEL } from '@alpaca/formats';
import type { MainModule } from 'clipper2-wasm/dist/clipper2z';
import { type Area, areaOf, islandsOf, Memo, NOTHING } from './area.ts';
import { Clip, type Raw } from './clip.ts';
import { BLOCK, Body, lighter } from './cut.ts';
import { layersOf } from './heights.ts';
import { type FillPlace, familiesOf, fillArea, type Stroke } from './infill.ts';
import { arrange, type Loop, type Seam } from './order.ts';
import {
  type FillKind,
  type FillPlan,
  type LiveJob,
  type LiveObject,
  type LivePart,
  nameOf,
  num,
  on,
  type Pen,
  planRegion,
  type Region,
  type RegionPlan,
  regionOf,
  type ShellPlan,
  type Values,
  word,
} from './plan.ts';
import {
  type Exposed,
  exposed,
  innerBridges,
  makeShells,
  NO_SURFACES,
  type Surfaces,
} from './shells.ts';
import { brims, EDGE_SETTINGS, hasSkirt, type Standing, skirt, turned } from './skirt.ts';
import { type Props, planSupport, propUp, type SupportPlan } from './support.ts';
import { strokesOf } from './thin.ts';
import { limitsOf, Moves } from './time.ts';
import { makeWalls, type Walls } from './walls.ts';

/** The layers of a plate: every height at which one of its objects ends a layer. */
export interface Stack {
  z: Float64Array;
  /** For each object the number of its layer at each height, or -1. */
  own: Int32Array[];
  /** Some object has supports, which come in pieces of their own. */
  supports: boolean;
}

export function stackOf(job: LiveJob): Stack {
  const configs = job.objects.map((o) => ({ ...job.config, ...o.config }));
  const tops = job.objects.map((o, n) => layersOf(o.max[2], configs[n], o.heights));
  const known = new Map<number, number>();
  for (const list of tops) for (const z of list) known.set(Math.round(z * 1e4), z);
  const keys = [...known.keys()].sort((a, b) => a - b);
  const index = new Map(keys.map((k, i) => [k, i]));
  return {
    z: Float64Array.from(keys, (k) => known.get(k)!),
    own: tops.map((list) => {
      const own = new Int32Array(keys.length).fill(-1);
      list.forEach((z, i) => {
        own[index.get(Math.round(z * 1e4))!] = i;
      });
      return own;
    }),
    supports: configs.some((c) => planSupport(c)),
  };
}

/** Some layers of a plate, printed. */
export interface Piece {
  /** The first of its layers. */
  first: number;
  path: Toolpath;
  tools: number;
  /** mm³ for each layer and tool. */
  volume: Float64Array;
  /** Pieces from one slicer with the same mark are the same. */
  mark: string;
  /** It holds the supports of these layers, and nothing else. */
  support: boolean;
}

/** A part of a layer with settings of its own. */
interface Zone {
  region: Region;
  area: Area;
}

interface Room {
  plan: RegionPlan;
  walls: Walls;
}

interface Rooms {
  walls: Room[];
  /** What the walls leave for infill, for each zone and altogether. */
  fills: Area[];
  fill: Area;
}

interface Solid {
  part: LivePart;
  region: Region;
  key: string;
}

/** Steps whose results are kept. */
type Step =
  | 'cut'
  | 'zones'
  | 'trim'
  | 'walls'
  | 'open'
  | 'shells'
  | 'over'
  | 'fill'
  | 'sheet'
  | 'edge'
  | 'prop';

/** Strokes and the places where they are printed. */
interface Print {
  strokes: Stroke[];
  at: ReadonlyArray<readonly [number, number]>;
  /** Share of the time that it really takes. */
  haste: number;
}

const HERE = [[0, 0]] as const;
const NO_STROKES: Stroke[] = [];

/**
 * Outlines may be off by this much, which can't be seen and saves a third of the time. In small objects,
 * where a hair decides whether one more line fits, they may be off by half of it.
 */
const FINE = 0.025;
const SMALL = 40;

const numbers = new WeakMap<Stroke[], number>();
let count = 0;
/** Strokes that were worked out once stay one list, so a number can stand for them. */
function numberOf(strokes: Stroke[]): number {
  let n = numbers.get(strokes);
  if (n === undefined) {
    n = ++count;
    numbers.set(strokes, n);
  }
  return n;
}

export class Slicer {
  readonly c: Clip;
  private meshes = new Map<string, Mesh>();
  private bodies = new Map<string, Body>();
  private memos = new Map<Step, Memo<unknown>>();
  private shapes: Shape[] = [];
  private config: Values = {};
  private moves = new Moves();
  stack: Stack = { z: new Float64Array(), own: [], supports: false };

  constructor(module: MainModule) {
    this.c = new Clip(module);
  }

  setMesh(id: string, mesh: Mesh) {
    this.meshes.set(id, mesh);
  }

  /** Forgets meshes that are not in the list. */
  keepMeshes(ids: ReadonlySet<string>) {
    for (const id of this.meshes.keys()) if (!ids.has(id)) this.meshes.delete(id);
  }

  setJob(job: LiveJob) {
    this.config = job.config;
    this.stack = stackOf(job);
    const before = this.shapes;
    this.shapes = job.objects.map((o) => new Shape(this, o, job.config));
    const used = new Set([...before, ...this.shapes].flatMap((s) => s.bodyKeys()));
    for (const key of this.bodies.keys()) if (!used.has(key)) this.bodies.delete(key);
  }

  memo<T>(step: Step, key: string, make: () => T): T {
    let m = this.memos.get(step);
    if (!m) {
      m = new Memo<unknown>(step === 'fill' || step === 'prop' ? 12000 : 3000);
      this.memos.set(step, m);
    }
    return m.get(key, make) as T;
  }

  body(key: string, part: LivePart, planes: Float64Array): Body | null {
    let body = this.bodies.get(key);
    if (!body) {
      const mesh = this.meshes.get(part.mesh);
      if (!mesh) return null;
      body = new Body(mesh.positions, mesh.indices, part.matrix, planes);
      this.bodies.set(key, body);
    }
    return body;
  }

  /** Brim and skirt of a layer of the plate. */
  private edge(l: number): Stroke[] {
    const { config, stack, shapes, c } = this;
    const skirted = hasSkirt(config, l);
    if (l > 0 && !skirted) return NO_STROKES;
    const standing = shapes.filter((_, n) => stack.own[n][0] === 0).map((s) => s.standing());
    const height = stack.z[l] - (stack.z[l - 1] ?? 0);
    const key = [
      height.toFixed(4),
      skirted ? Math.min(l, 1) : '-',
      ...standing.map(({ object: o, config, outline }) =>
        [outline.id, nameOf([o.at, o.min, o.max, EDGE_SETTINGS.map((k) => config[k])])].join(':'),
      ),
    ].join('|');
    return this.memo('edge', key, () => {
      const brim = brims(c, standing, stack.z[0]);
      const around = skirted ? skirt(c, config, standing, brim, height, l) : [];
      return l ? around : [...around, ...brim];
    });
  }

  /**
   * Works out the layers from `from` up to `to`, or their supports. Gives up when `stop` says so, and
   * answers "same" when the piece would get the mark that the other side already has.
   */
  slice(
    from: number,
    to: number,
    {
      stop,
      have,
      support = false,
    }: { stop?: () => boolean; have?: string; support?: boolean } = {},
  ): Piece | 'same' | null {
    const layers: Print[][] = [];
    for (let l = from; l < to; l++) {
      const sheets = stop?.() ? null : support ? this.props(l, stop) : this.sheets(l);
      if (!sheets) {
        this.c.free();
        return null;
      }
      layers.push(sheets);
    }
    this.c.free();
    return this.print(layers, from, support, have);
  }

  private sheets(l: number): Print[] {
    const { stack, shapes } = this;
    const sheets: Print[] = [{ strokes: this.edge(l), at: HERE, haste: 1 }];
    shapes.forEach((s, n) => {
      const i = stack.own[n][l];
      if (i >= 0) sheets.push({ strokes: s.sheet(i), at: s.object.at, haste: 1 });
    });
    return sheets;
  }

  private props(l: number, stop?: () => boolean): Print[] | null {
    const sheets: Print[] = [];
    for (const [n, s] of this.shapes.entries()) {
      const i = this.stack.own[n][l];
      if (i < 0) continue;
      const print = s.prop(i, stop);
      if (!print) return null;
      sheets.push({ ...print, at: s.object.at });
    }
    return sheets;
  }

  /** Lines up what is printed on some layers. */
  private print(layers: Print[][], from: number, support: boolean, have?: string): Piece | 'same' {
    const { config, stack, moves } = this;
    const limits = limitsOf(config);
    const tools = Math.max(1, (config.filament_diameter as string[] | undefined)?.length ?? 1);
    const cools = !support && on(config, 'slow_down_for_layer_cooling');
    // Objects that are printed one after the other each have to cool on their own.
    const single = config.print_sequence === 'by object';
    const to = from + layers.length;
    const mark = [
      nameOf([limits, tools, cools, single, COOLING.map((k) => config[k])]),
      ...layers.flatMap((sheets, n) => [
        stack.z[from + n],
        ...sheets.flatMap((s) => [numberOf(s.strokes), nameOf([s.at, s.haste])]),
      ]),
    ].join('|');
    if (mark === have) return 'same';

    const out = new ToolpathBuilder(16384);
    const seconds: number[] = [];
    const volume = new Float64Array((to - from) * tools);
    const filament = (Math.PI / 4) * num(config, 'filament_diameter', 1.75) ** 2;
    const pens: Pen[] = [];
    let x = Number.NaN;
    let y = 0;
    let last = 0;
    let before = 0;
    for (let l = from; l < to; l++) {
      const z = stack.z[l];
      const all = layers[l - from];
      const rounds = single
        ? all.flatMap((s) => (s.strokes.length ? s.at.map((at) => [{ ...s, at: [at] }]) : []))
        : [all];
      out.beginLayer(z);
      let time = 0;
      for (const sheets of rounds) {
        const used = [...new Set(sheets.flatMap((s) => s.strokes.map((k) => k.pen.tool)))].sort(
          (a, b) => a - b,
        );
        const start = used.indexOf(last);
        if (start > 0) used.unshift(...used.splice(start, 1));
        moves.clear();
        pens.length = 0;
        const index = new Map<Pen, number>();
        let far = 0;
        for (const tool of used)
          for (const sheet of sheets) {
            const strokes =
              used.length > 1 ? sheet.strokes.filter((s) => s.pen.tool === tool) : sheet.strokes;
            if (!strokes.length) continue;
            for (const [dx, dy] of sheet.at)
              for (const { points: p, pen } of strokes) {
                let k = index.get(pen);
                if (k === undefined) {
                  k = pens.push(pen) - 1;
                  index.set(pen, k);
                }
                const px = p[0] + dx;
                const py = p[1] + dy;
                if (Number.isNaN(x)) out.startAt(px, py, z);
                else {
                  const way = Math.hypot(px - x, py - y);
                  if (way > 0.02) {
                    moves.add(x, y, px, py, limits.travelSpeed, limits.travelAcceleration, 0, -1);
                    const hidden = limits.hidden && INFILL.has(before) && INFILL.has(pen.kind);
                    if (way > limits.farTravel && !hidden) far++;
                  }
                }
                x = px;
                y = py;
                before = pen.kind;
                const feed = pen.area / filament;
                const acceleration = Math.min(pen.acceleration, limits.extruding);
                let length = 0;
                for (let i = 2; i < p.length; i += 2) {
                  const qx = p[i] + dx;
                  const qy = p[i + 1] + dy;
                  moves.add(x, y, qx, qy, pen.speed, acceleration, feed, k);
                  length += moves.length[moves.count - 1];
                  x = qx;
                  y = qy;
                }
                volume[(l - from) * tools + Math.min(tool, tools - 1)] += length * pen.area;
              }
            last = tool;
          }
        if (cools)
          moves.cool(
            num(config, 'slow_down_layer_time', 0, last),
            num(config, 'slow_down_min_speed', 10, last) || 10,
            limits.asideCools + far * limits.retractionCools,
          );
        let tool = last;
        for (let i = 0; i < moves.count; i++) {
          const k = moves.pen[i];
          const speed = moves.speed[i];
          if (k < 0) out.move(moves.x[i], moves.y[i], z, TRAVEL, tool, 0, 0, speed);
          else {
            const { kind, line } = pens[k];
            tool = pens[k].tool;
            out.move(moves.x[i], moves.y[i], z, kind, tool, line.width, line.height, speed);
          }
        }
        const haste = Math.min(1, ...sheets.map((s) => s.haste));
        time += (moves.time(limits) + far * limits.retraction) * haste;
      }
      seconds.push(support ? time : time + limits.aside);
    }
    const path = out.done();
    path.layerSeconds = Float32Array.from(seconds);
    return { first: from, path, tools, volume, mark, support };
  }
}

/** What lies between the walls and the shells. */
const INFILL = new Set(
  (['Sparse infill', 'Internal solid infill', 'Internal bridge', 'Gap infill'] as const).map((n) =>
    FEATURES.indexOf(n),
  ),
);

/** Settings that slow lines down so that a layer can cool. */
const COOLING = ['slow_down_layer_time', 'slow_down_min_speed', 'filament_diameter'];

/** Patterns that look the same on every layer, or on every second one. */
const STEADY = new Set([
  'monotonic',
  'monotonicline',
  'rectilinear',
  'alignedrectilinear',
  'zigzag',
  'line',
  'grid',
  'triangles',
  'tri-hexagon',
  'concentric',
]);

/** One of the objects on a plate; its copies share it. */
class Shape {
  readonly object: LiveObject;
  readonly tops: number[];
  private s: Slicer;
  private c: Clip;
  private config: Values;
  private planes: Float64Array;
  private solids: Solid[];
  private zoned: Zone[][] = [];
  private whole: Area[] = [];
  private rooms: Rooms[] = [];
  private airs: Exposed[][] = [];
  private shells: Surfaces[][] = [];
  private floors: Surfaces[][] = [];
  private sheets: Stroke[][] = [];
  private mixes = new Map<string, Region>();
  private support: SupportPlan | null;
  private propped: Props[] | null = null;
  private fine: number;

  constructor(s: Slicer, object: LiveObject, config: Values) {
    this.s = s;
    this.c = s.c;
    this.object = object;
    this.config = { ...config, ...object.config };
    this.support = planSupport(this.config);
    const size = Math.max(object.max[0] - object.min[0], object.max[1] - object.min[1]);
    this.fine = Math.max(size < SMALL ? FINE / 2 : FINE, num(this.config, 'resolution'));
    this.tops = layersOf(object.max[2], this.config, object.heights);
    // In the middle of each layer; a hair lower, so that a face at just this height still counts.
    this.planes = Float64Array.from(this.tops, (z, i) => (z + (this.tops[i - 1] ?? 0)) / 2 - 5e-5);
    const planes = nameOf([this.tops[0], this.tops[1], this.tops.length, object.heights ?? 0]);
    this.solids = object.parts.map((part) => ({
      part,
      region: regionOf({ ...this.config, ...part.config }),
      key: `${part.mesh}|${nameOf(part.matrix)}|${planes}`,
    }));
  }

  bodyKeys = (): string[] => this.solids.map((s) => s.key);

  get count(): number {
    return this.tops.length;
  }

  standing = (): Standing => ({
    object: this.object,
    config: this.config,
    outline: this.outline(0) ?? NOTHING,
  });

  private heightOf = (i: number) => this.tops[i] - (this.tops[i - 1] ?? 0);

  private plan(region: Region, i: number): RegionPlan {
    return planRegion(region, i, this.heightOf(i), i === 0, i === this.count - 1);
  }

  /** The outline of a part on a layer. */
  private cut(solid: Solid, i: number): Area {
    const { c, s, fine } = this;
    const k = Math.floor(i / BLOCK);
    const mode = word(this.config, 'slicing_mode');
    const block = s.memo('cut', `${solid.key}|${k}|${mode}|${fine}`, () => {
      const body = s.body(solid.key, solid.part, this.planes);
      if (!body) return [];
      return body.block(k).map((loops) => {
        if (!loops.length) return NOTHING;
        const light = c.send(loops.map((l) => lighter(l, fine)));
        const area = c.area(c.clean(light, 0, mode === 'even_odd'));
        return mode === 'close_holes' && area.paths.some((p) => areaOf(p) < 0)
          ? c.area(c.clean(c.send(area.paths.filter((p) => areaOf(p) > 0)), 0))
          : area;
      });
    });
    return block[i % BLOCK] ?? NOTHING;
  }

  /** The layer's parts with settings of their own. */
  private zones(i: number): Zone[] {
    let zones = this.zoned[i];
    if (!zones) {
      zones = this.makeZones(i);
      this.zoned[i] = zones;
    }
    return zones;
  }

  private makeZones(i: number): Zone[] {
    const { c, s, solids } = this;
    const found = solids
      .filter((b) => !b.part.type.startsWith('support'))
      .map((b) => ({ type: b.part.type, region: b.region, area: this.cut(b, i) }))
      .filter((b) => b.area.id);
    const parts = found.filter((b) => b.type === 'part');
    if (!parts.length) return [];
    if (found.length === 1)
      return [{ region: parts[0].region, area: this.trim(parts[0].area, i) }].filter(
        (z) => z.area.id,
      );
    const key = found.map((b) => `${b.type[0]}${b.region.id}:${b.area.id}`).join('|');
    const merged = s.memo('zones', key, () => {
      let raws = parts.map((p) => ({ region: p.region, raw: c.raw(p.area) }));
      // Where parts overlap, the later one counts.
      raws = raws.map((r, n) => {
        let { raw } = r;
        for (const later of raws.slice(n + 1))
          if (later.region.id !== r.region.id) raw = c.minus(raw, later.raw);
        return { region: r.region, raw };
      });
      for (const m of found) {
        if (m.type === 'negative') {
          raws = raws.map((r) => ({ ...r, raw: c.minus(r.raw, c.raw(m.area)) }));
        } else if (m.type === 'modifier') {
          raws = raws.flatMap((r) => {
            const inside = c.and(r.raw, c.raw(m.area));
            if (c.empty(inside)) return [r];
            const region = this.mix(r.region, m.region);
            return [
              { region, raw: inside },
              { ...r, raw: c.minus(r.raw, c.raw(m.area)) },
            ];
          });
        }
      }
      const byRegion = new Map<string, { region: Region; raws: Raw[] }>();
      for (const { region, raw } of raws) {
        if (c.empty(raw)) continue;
        const same = byRegion.get(region.id);
        if (same) same.raws.push(raw);
        else byRegion.set(region.id, { region, raws: [raw] });
      }
      return [...byRegion.values()].map((r) => ({
        region: r.region,
        area: c.area(c.union(...r.raws)),
      }));
    });
    if (merged.length === 1) return [{ ...merged[0], area: this.trim(merged[0].area, i) }];
    const whole = c.area(c.union(...merged.map((z) => c.raw(z.area))));
    const trimmed = this.trim(whole, i);
    if (trimmed === whole) return merged;
    return merged
      .map((z) => ({ ...z, area: c.area(c.and(c.raw(z.area), c.raw(trimmed))) }))
      .filter((z) => z.area.id);
  }

  /** A modifier's own settings on top of those of what it lies in. */
  private mix(under: Region, modifier: Region): Region {
    const key = `${under.id}|${modifier.id}`;
    let region = this.mixes.get(key);
    if (!region) {
      const part = this.solids.find((b) => b.region === modifier)!.part;
      region = regionOf({ ...under.config, ...part.config });
      this.mixes.set(key, region);
    }
    return region;
  }

  /** Makes up for plastic that spreads: on the first layer, and wherever the settings ask for it. */
  private trim(area: Area, i: number): Area {
    const { c, config } = this;
    const layers = Math.max(1, num(config, 'elefant_foot_compensation_layers', 1));
    const foot = i < layers ? num(config, 'elefant_foot_compensation') * (1 - i / layers) : 0;
    const grow = num(config, 'xy_contour_compensation');
    const holes = num(config, 'xy_hole_compensation');
    if (!foot && !grow && !holes) return area;
    return this.s.memo('trim', `${area.id}|${foot}|${grow}|${holes}`, () => {
      let raw = c.raw(area);
      if (grow === -holes) raw = c.offset(raw, grow);
      else {
        raw = c.offset(c.send(area.paths.filter((p) => areaOf(p) > 0)), grow);
        const inner = area.paths.filter((p) => areaOf(p) < 0).map(turned);
        if (inner.length) raw = c.minus(raw, c.offset(c.send(inner), holes));
      }
      return c.area(c.offset(raw, -foot));
    });
  }

  /** The outline of the whole object on a layer, null above and below it. */
  outline(i: number): Area | null {
    if (i < 0 || i >= this.count) return null;
    let area = this.whole[i];
    if (!area) {
      const zones = this.zones(i);
      const { c } = this;
      area =
        zones.length === 1
          ? zones[0].area
          : c.area(c.clean(c.union(...zones.map((z) => c.offset(c.raw(z.area), 0.002))), 0.002));
      this.whole[i] = area;
    }
    return area;
  }

  private room(i: number): Rooms {
    let rooms = this.rooms[i];
    if (!rooms) {
      rooms = this.makeRooms(i);
      this.rooms[i] = rooms;
    }
    return rooms;
  }

  private makeRooms(i: number): Rooms {
    const { c, s } = this;
    const zones = this.zones(i);
    const above = this.outline(i + 1);
    const below = this.outline(i - 1);
    const groups = new Map<string, { plan: RegionPlan; members: number[] }>();
    zones.forEach((z, n) => {
      const plan = this.plan(z.region, i);
      const group = groups.get(plan.wallKey);
      if (group) group.members.push(n);
      else groups.set(plan.wallKey, { plan, members: [n] });
    });
    const fills: Area[] = zones.map(() => NOTHING);
    const walls: Room[] = [];
    for (const { plan, members } of groups.values()) {
      const areas = members.map((n) => zones[n].area);
      const outline =
        areas.length === 1 ? areas[0] : c.area(c.union(...areas.map((a) => c.raw(a))));
      const p = plan.walls;
      const over = p.open && above ? above : null;
      const under = (p.open || p.hang) && below ? below : null;
      const made = s.memo(
        'walls',
        `${p.key}|${outline.id}|${over?.id ?? '-'}|${under?.id ?? '-'}`,
        () => makeWalls(c, p, outline, over, under),
      );
      walls.push({ plan, walls: made });
      for (const n of members)
        fills[n] =
          members.length === 1 ? made.fill : c.area(c.and(c.raw(made.fill), c.raw(zones[n].area)));
    }
    let fill = fills[0] ?? NOTHING;
    if (fills.length > 1) {
      // Shells go on where one part meets another, as if all were printed as one.
      const plan = this.plan(zones[0].region, i);
      const { outer, inner, count } = plan.walls;
      const edge = count ? (outer.width + outer.spacing) / 2 + (count - 1) * inner.spacing : 0;
      const whole = c.offset(c.raw(this.outline(i)!), -edge);
      fill = c.area(c.union(whole, ...fills.map((f) => c.raw(f))));
    }
    return { walls, fills, fill };
  }

  /** What of each zone lies open above and below. */
  private air(i: number): Exposed[] {
    let airs = this.airs[i];
    if (!airs) {
      const above = this.outline(i + 1);
      const below = this.outline(i - 1);
      airs = this.zones(i).map(({ region, area }) => {
        const { wall } = this.plan(region, i).shells;
        return this.s.memo(
          'open',
          `${wall}|${area.id}|${above?.id ?? '-'}|${below?.id ?? '-'}`,
          () => exposed(this.c, area, above, below, wall),
        );
      });
      this.airs[i] = airs;
    }
    return airs;
  }

  /** Top, bottom, solid and sparse areas of each zone. */
  private shell(i: number): Surfaces[] {
    let shells = this.shells[i];
    if (!shells) {
      const room = this.room(i);
      const air = this.air(i);
      shells = this.zones(i).map((z, n) => {
        const plan = this.plan(z.region, i).shells;
        const fill = room.fills[n];
        if (!fill.id) return NO_SURFACES;
        const { shell, fills } = this.carried(i, plan, air[n]);
        const own = air[n];
        const key = [
          plan.key,
          fill.id,
          own.top.id,
          own.bottom.id,
          i ? 'h' : 'b',
          ...new Set(shell.map((a) => a.id)),
          '/',
          ...new Set(fills.map((a) => a.id)),
        ].join('|');
        return this.s.memo('shells', key, () =>
          makeShells(this.c, plan, { fill, shell, fills, own, hangs: i > 0 }),
        );
      });
      this.shells[i] = shells;
    }
    return shells;
  }

  /** The tops above and the bottoms below that a layer has to thicken, and the infill of those layers. */
  private carried(i: number, p: ShellPlan, own: Exposed): { shell: Area[]; fills: Area[] } {
    const { c, tops } = this;
    const shell: Area[] = [];
    const fills: Area[] = [this.room(i).fill];
    if (p.top > 0) {
      let any = false;
      for (let j = i + 1; j < this.count; j++) {
        if (j >= i + p.top && tops[j] - tops[i] >= p.topDepth - 1e-4) break;
        any = true;
        shell.push(...this.air(j).map((a) => a.top));
        fills.push(this.room(j).fill);
      }
      const next = this.outline(i + 1);
      if (!any && next && own.top.id)
        shell.push(c.area(c.and(c.offset(c.raw(own.top), p.reach), c.raw(next))));
    }
    if (p.bottom > 0) {
      let any = false;
      const under = (k: number) => tops[k - 1] ?? 0;
      for (let j = i - 1; j >= 0; j--) {
        if (j <= i - p.bottom && under(i) - under(j) >= p.bottomDepth - 1e-4) break;
        any = true;
        shell.push(...this.air(j).map((a) => a.bottom));
        fills.push(this.room(j).fill);
      }
      const next = this.outline(i - 1);
      if (!any && next && own.bottom.id)
        shell.push(c.area(c.and(c.offset(c.raw(own.bottom), p.reach), c.raw(next))));
    }
    return { shell, fills };
  }

  /** The areas of each zone, now with bridges over sparse infill. */
  private floor(i: number): Surfaces[] {
    let floors = this.floors[i];
    if (!floors) {
      const zones = this.zones(i);
      floors = this.shell(i).map((s, n) => {
        const p = this.plan(zones[n].region, i).shells;
        if (i === 0 || !s.solid.id || p.density >= 0.9999 || p.density <= 0) return s;
        const under = this.shell(i - 1);
        if (!under.some((u) => u.sparse.id)) return s;
        const deep: Area[] = [];
        const sag = this.tops[i] - 0.81 * p.bridge.height - 1e-4;
        for (let j = i - 1; j >= 0 && (j === i - 1 || this.tops[j] >= sag); j--)
          deep.push(this.sparse(j));
        // One bridge right above another is not needed. To keep blocks apart, each starts afresh.
        const filled: Area[] = [];
        const near = this.tops[i] - 0.9 * p.bridge.height - 1e-4;
        for (let j = i - 1; j >= i - (i % BLOCK) && this.tops[j] >= near; j--)
          filled.push(...this.floor(j).flatMap((f) => f.over.map((b) => b.area)));
        const m = under.findIndex((u) => u.sparse.id);
        const lines = this.plan(this.zones(i - 1)[m].region, i - 1).fills.sparse;
        const at = this.place(i - 1);
        const key = [
          p.key,
          s.solid.id,
          s.sparse.id,
          this.room(i - 1).fill.id,
          ...under.flatMap((u) => [
            u.top.id,
            u.bottom.id,
            u.solid.id,
            ...u.bridges.map((b) => b.area.id),
          ]),
          '/',
          ...deep.map((a) => a.id),
          '/',
          ...filled.map((a) => a.id),
          lines ? `${lines.key}|${this.phase(lines, i - 1)}` : '-',
        ].join('|');
        return this.s.memo('over', key, () =>
          innerBridges(this.c, p, s, {
            fill: this.room(i - 1).fill,
            solids: under.flatMap((u) => [
              u.top,
              u.bottom,
              u.solid,
              ...u.bridges.map((b) => b.area),
            ]),
            sparse: deep,
            filled,
            lines: lines ? familiesOf(lines, at) : [],
          }),
        );
      });
      this.floors[i] = floors;
    }
    return floors;
  }

  private sparse(i: number): Area {
    const areas = this.shell(i)
      .map((s) => s.sparse)
      .filter((a) => a.id);
    if (areas.length < 2) return areas[0] ?? NOTHING;
    return this.c.area(this.c.union(...areas.map((a) => this.c.raw(a))));
  }

  private place(i: number): FillPlace {
    const { min, max } = this.object;
    return {
      layer: i,
      z: this.tops[i],
      centre: [(min[0] + max[0]) / 2, (min[1] + max[1]) / 2],
    };
  }

  private phase(p: FillPlan, i: number): string {
    if (STEADY.has(p.pattern)) return String(i % 2);
    if (p.pattern === 'honeycomb') return String(i % 3);
    return `z${i}|${this.tops[i]}`;
  }

  private lines(p: FillPlan, area: Area, i: number, bridge?: number): Stroke[] {
    if (!area.id) return [];
    const { centre } = this.place(i);
    const key = `${p.key}|${area.id}|${bridge?.toFixed(3) ?? this.phase(p, i)}|${centre}`;
    return this.s.memo('fill', key, () => {
      const out: Stroke[] = [];
      fillArea(this.c, p, area, { ...this.place(i), bridge }, out);
      return out;
    });
  }

  private fillZone(plan: RegionPlan, s: Surfaces, i: number): Stroke[] {
    const { fills } = plan;
    const out: Stroke[] = [];
    const add = (kind: FillKind, area: Area, angle?: number) => {
      const p = fills[kind];
      if (p) out.push(...this.lines(p, area, i, angle));
    };
    for (const b of s.bridges) add('bridge', b.area, b.angle);
    for (const b of s.over) add('innerBridge', b.area, b.angle);
    add('bottom', s.bottom);
    if (s.solid.id && fills.solid) {
      let wide = s.solid;
      if (plan.narrow && fills.solid.pattern !== 'concentric') {
        const parts = this.byWidth(s.solid, fills.solid.spacing);
        wide = parts.wide;
        out.push(
          ...this.lines(
            { ...fills.solid, key: `${fills.solid.key}n`, pattern: 'concentric' },
            parts.narrow,
            i,
          ),
        );
      }
      add('solid', wide);
    }
    add('sparse', s.sparse);
    add('top', s.top);
    if (fills.ironing) add('ironing', s.top);
    return out;
  }

  /** Narrow solid areas are filled along their edges, as a zig-zag would shake the printer. */
  private byWidth(area: Area, s: number): { wide: Area; narrow: Area } {
    const { c } = this;
    return this.s.memo('open', `n${s}|${area.id}`, () => {
      const whole = c.raw(area);
      const wide = c.offset(c.offset(whole, -2 * s), 3 * s);
      if (c.empty(wide)) return { wide: NOTHING, narrow: area };
      const rest = c.area(c.minus(whole, wide));
      const narrow = islandsOf(rest).filter((n) => !c.empty(c.offset(c.send(n.paths), -s / 2)));
      if (!narrow.length) return { wide: area, narrow: NOTHING };
      const lean = c.send(narrow.flatMap((n) => n.paths));
      return { wide: c.area(c.minus(whole, lean)), narrow: c.area(lean) };
    });
  }

  /** The parts of some type on a layer. */
  private marked(type: LivePart['type'], i: number): Area {
    const { c } = this;
    const areas = this.solids
      .filter((b) => b.part.type === type)
      .map((b) => this.cut(b, i))
      .filter((a) => a.id);
    return areas.length < 2
      ? (areas[0] ?? NOTHING)
      : c.area(c.union(...areas.map((a) => c.raw(a))));
  }

  /** The supports of a layer; null if `stop` said so before they were worked out. */
  prop(i: number, stop?: () => boolean): Omit<Print, 'at'> | null {
    const { c, s, support: plan } = this;
    if (!plan) return { strokes: NO_STROKES, haste: 1 };
    this.propped ??= propUp(
      {
        c,
        memo: (key, make) => s.memo('prop', key, make),
        tops: this.tops,
        outline: (k) => this.outline(k) ?? NOTHING,
        asked: (k) => this.marked('support_enforcer', k),
        barred: (k) => this.marked('support_blocker', k),
      },
      plan,
      stop,
    );
    if (!this.propped) return null;
    const { base, dense } = this.propped[i];
    const height = this.heightOf(i);
    const haste = plan.haste(height);
    if (!base.id && !dense.id) return { strokes: NO_STROKES, haste };
    const fills = plan.fills(height, i === 0);
    const key = `p${fills.base.key}|${fills.dense.key}|${base.id}|${dense.id}`;
    const strokes = s.memo('sheet', key, () => {
      const out: Stroke[] = [];
      // Lines run along the borders of the grid's cells.
      const place: FillPlace = { ...this.place(i), centre: [0, 0] };
      fillArea(c, fills.base, base, place, out);
      fillArea(c, fills.dense, dense, place, out);
      return out;
    });
    return { strokes, haste };
  }

  /** Everything that is printed on a layer, in order. */
  sheet(i: number): Stroke[] {
    let sheet = this.sheets[i];
    if (!sheet) {
      const outline = this.outline(i)!;
      const room = this.room(i);
      const floor = this.floor(i);
      const plans = this.zones(i).map((z) => this.plan(z.region, i));
      const seam = (word(this.config, 'seam_position') || 'aligned').replace(/_.*/, '') as Seam;
      const phases = plans.map((p) => (p.fills.sparse ? this.phase(p.fills.sparse, i) : i % 2));
      const key = [
        seam,
        outline.id,
        i % 2,
        ...plans.map((p, n) => `${p.look}~${phases[n]}`),
        ...room.walls.flatMap(({ walls: w }) => [
          ...w.loops.map((l) => l.id),
          `h${w.hanging.id}`,
          `g${w.fill.id}`,
        ]),
        ...floor.flatMap((f) => [
          f.top.id,
          f.bottom.id,
          f.solid.id,
          f.sparse.id,
          ...[...f.bridges, ...f.over].map((b) => `${b.area.id}@${b.angle.toFixed(3)}`),
        ]),
      ].join('|');
      sheet = this.s.memo('sheet', key, () => {
        const loops: Loop[] = room.walls.flatMap(({ plan, walls }) =>
          walls.loops.flatMap((area, depth) =>
            area.paths.map((ring) => ({
              ring,
              depth,
              pen: depth ? plan.pens.inner : plan.pens.outer,
              hang: { ...plan.pens.hang, tool: (depth ? plan.pens.inner : plan.pens.outer).tool },
              hanging: walls.hanging,
              inwardOut: plan.inwardOut,
              infillFirst: plan.infillFirst,
            })),
          ),
        );
        const gaps = room.walls.flatMap((r) => strokesOf(r.walls.gaps, r.plan.gapPen));
        const fills = floor.flatMap((f, n) => this.fillZone(plans[n], f, i));
        return arrange(outline, loops, [...gaps, ...fills], seam);
      });
      this.sheets[i] = sheet;
    }
    return sheet;
  }
}
