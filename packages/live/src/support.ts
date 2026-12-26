/**
 * Simple supports: a grid of lines under everything that hangs out too far, with denser layers where it
 * meets the object. They are worked out from the top down, since each layer carries what lies above it.
 * Tree supports are left to OrcaSlicer.
 */
import { type Area, type Bounds, boundsOf, type Island, islandsOf, NOTHING } from './area.ts';
import type { Clip } from './clip.ts';
import {
  type FillPlan,
  flat,
  nameOf,
  num,
  on,
  plainPen,
  share,
  type Values,
  word,
} from './plan.ts';

export interface SupportPlan {
  /** Finds what needs support by itself; otherwise only places that are marked get it. */
  auto: boolean;
  /** Supports may only stand on the plate, not on the object. */
  plateOnly: boolean;
  /** A layer may stick out by this share of the height below it, or by `overlap` if this is 0. */
  slope: number;
  overlap: number;
  /** Layers at the bottom that are supported wherever they stick out at all. */
  enforced: number;
  /** Width of the outer wall. */
  wall: number;
  skipSmall: boolean;
  grow: number;
  /** Room between supports and object: over and under them, beside them, and on the first layer. */
  above: number;
  below: number;
  beside: number;
  besideFirst: number;
  /** Supports are made of whole cells of this size. */
  grid: number;
  /** They follow the outline instead. */
  snug: boolean;
  /** Lines run on the borders of the cells too, so supports stick out by half a line. */
  edge: number;
  /** Thickness of the dense part under an overhang and on top of the object. */
  roof: number;
  floor: number;
  /** The first layer is this much wider. */
  foot: number;
  /** Supports may have thicker layers than the object, so they take less time than it looks. */
  haste: (height: number) => number;
  fills: (height: number, first: boolean) => { base: FillPlan; dense: FillPlan };
}

export function planSupport(c: Values): SupportPlan | null {
  if (!on(c, 'enable_support') || !word(c, 'support_type').startsWith('normal')) return null;
  const nozzle = num(c, 'nozzle_diameter', 0.4);
  const width = (key: string) =>
    share(c, key, nozzle) || share(c, 'line_width', nozzle) || nozzle * 1.125;
  const own = Math.max(1, num(c, 'extruder', 1));
  const toolOf = (key: string) => (num(c, key) || own) - 1;
  const even = num(c, 'layer_height', 0.2);
  const line = width('support_line_width');
  const { spacing } = flat(line, even);
  const angle = num(c, 'support_threshold_angle');
  const wall = width('outer_wall_line_width');
  const most = Math.max(even, num(c, 'max_layer_height', even));
  const thick = on(c, 'independent_support_layer_height') ? most : even;
  const roofs = num(c, 'support_interface_top_layers');
  const floors = num(c, 'support_interface_bottom_layers', -1);
  const grid = num(c, 'support_base_pattern_spacing', 2.5) + spacing;
  const turn = num(c, 'support_angle');

  const known = new Map<string, { base: FillPlan; dense: FillPlan }>();
  const fills = (height: number, first: boolean) => {
    const id = `${height.toFixed(4)}|${first}`;
    let made = known.get(id);
    if (!made) {
      const l = flat(first ? share(c, 'initial_layer_line_width', nozzle) || line : line, height);
      // Lines hold as much as in the thicker layers that are really printed.
      const real = first ? height : Math.max(thick, height);
      const area = flat(first ? l.width : line, real).area;
      const fill = (dense: boolean): FillPlan => {
        const step = first
          ? l.spacing / (num(c, 'raft_first_layer_density', 90) / 100 || 1)
          : dense
            ? num(c, 'support_interface_spacing', 0.5) + l.spacing
            : grid;
        const tool = toolOf(dense ? 'support_interface_filament' : 'support_filament');
        const most = num(c, 'filament_max_volumetric_speed', 0, tool);
        const speed = num(
          c,
          first
            ? 'initial_layer_infill_speed'
            : dense
              ? 'support_interface_speed'
              : 'support_speed',
          80,
        );
        const pen = plainPen(
          c,
          dense ? 'Support interface' : 'Support',
          l,
          tool,
          most > 0 ? Math.min(speed, most / area) : speed,
          first,
          (area * height) / real / l.area,
        );
        const plan = {
          pen,
          pattern: 'alignedrectilinear',
          density: Math.min(1, l.spacing / step),
          spacing: l.spacing,
          angle: turn + (dense || first ? 90 : 0),
          fixed: true,
          anchor: 1000,
          anchorMax: 1000,
          layer: height,
        };
        return { ...plan, key: nameOf(plan) };
      };
      made = { base: fill(false), dense: fill(true) };
      known.set(id, made);
    }
    return made;
  };

  return {
    auto: word(c, 'support_type').includes('auto'),
    plateOnly: on(c, 'support_on_build_plate_only'),
    slope: angle > 0 ? 1 / Math.tan(((angle + 1) * Math.PI) / 180) : 0,
    overlap: Math.max(0, wall - share(c, 'support_threshold_overlap', wall, wall / 2)),
    enforced: num(c, 'enforce_support_layers'),
    wall,
    skipSmall: on(c, 'support_remove_small_overhang'),
    grow: num(c, 'support_expansion'),
    above: num(c, 'support_top_z_distance', 0.2),
    below: num(c, 'support_bottom_z_distance', 0.2),
    beside: num(c, 'support_object_xy_distance', 0.35),
    besideFirst: num(c, 'support_object_first_layer_gap', 0.2),
    grid,
    snug: word(c, 'support_style') === 'snug',
    edge: spacing / 2 + 0.005,
    roof: roofs * thick,
    floor: (floors < 0 ? roofs : floors) * thick,
    foot: num(c, 'raft_first_layer_expansion', 2),
    haste: (height) => Math.min(1, height / thick),
    fills,
  };
}

/** The object that is held up. */
export interface Held {
  c: Clip;
  memo<T>(key: string, make: () => T): T;
  /** Where its layers end. */
  tops: readonly number[];
  outline(layer: number): Area;
  /** Where supports are asked for, and where they are not wanted. */
  asked(layer: number): Area;
  barred(layer: number): Area;
}

/** What supports cover on a layer. */
export interface Props {
  base: Area;
  dense: Area;
}

const NONE: Props = { base: NOTHING, dense: NOTHING };
const EPS = 1e-4;
/** Outlines are simplified a little, which must not hide slopes that are just too flat. */
const ROUGH = 0.02;
/** Memory for areas is freed after this many layers. */
const OFTEN = 32;

/** Works out the supports of an object for all of its layers. Gives up when `stop` says so. */
export function propUp(o: Held, p: SupportPlan, stop?: () => boolean): Props[] | null {
  const { c, tops } = o;
  const covers = p.plateOnly ? coversOf(o) : null;
  const hangs = overhangs(o, p, covers, stop);
  if (!hangs) return null;
  const join = (...list: Area[]): Area => {
    const some = [...new Set(list)].filter((a) => a.id);
    if (some.length < 2) return some[0] ?? NOTHING;
    return o.memo(`u${some.map((a) => a.id)}`, () => c.area(c.union(...some.map((a) => c.raw(a)))));
  };

  const out = tops.map(() => NONE);
  let carried = NOTHING;
  let next = tops.length - 1;
  let roofs: Array<{ area: Area; bottom: number }> = [];
  for (let i = tops.length - 2; i >= 0; i--) {
    if (stop?.()) return null;
    if (i % OFTEN === 0) c.free();
    // Overhangs that this layer is the first to hold.
    for (; next > 0 && tops[next - 1] - p.above >= tops[i] - EPS; next--) {
      const hang = hangs[next];
      if (!hang.id) continue;
      const under = o.outline(next - 1);
      carried = join(carried, snap(o, p, hang, under), hang);
      if (p.roof > 0)
        roofs.push({ area: snap(o, p, steep(o, p, hang, under), under), bottom: tops[i] - p.roof });
    }
    if (!carried.id) continue;
    const outline = o.outline(i);
    carried = snap(o, p, carried, covers ? join(outline, covers[i]) : outline);
    roofs = roofs.filter((r) => r.bottom < tops[i] - EPS);
    if (!carried.id) continue;
    if (i === 0) {
      const base = o.memo(`foot${carried.id}|${outline.id}|${p.foot}|${p.besideFirst}`, () =>
        c.area(c.minus(c.offset(c.raw(carried), p.foot), c.offset(c.raw(outline), p.besideFirst))),
      );
      out[0] = { base, dense: NOTHING };
      break;
    }
    const bottom = tops[i - 1];
    const near = [outline];
    for (let k = i - 1; k >= 0 && tops[k] > bottom - p.below + EPS; k--) near.push(o.outline(k));
    for (let k = i + 1; k < tops.length && tops[k - 1] < tops[i] + p.above - EPS; k++)
      near.push(o.outline(k));
    const floor: Area[] = [];
    if (p.floor > 0)
      for (let k = i - 1; k >= 0 && tops[k] > bottom - p.below - p.floor + EPS; k--)
        if (!near.includes(o.outline(k))) floor.push(o.outline(k));
    const body = join(...near);
    const roof = join(...roofs.map((r) => r.area));
    const top = join(...floor);
    out[i] = o.memo(
      `prop${carried.id}|${body.id}|${roof.id}|${top.id}|${p.beside}|${p.edge}`,
      () => {
        const all = c.minus(c.offset(c.raw(carried), p.edge), c.offset(c.raw(body), p.beside));
        if (!roof.id && !top.id) return { base: c.area(all), dense: NOTHING };
        const thick = c.union(c.offset(c.raw(roof), p.edge), c.raw(top));
        return { base: c.area(c.minus(all, thick)), dense: c.area(c.and(all, thick)) };
      },
    );
  }
  return out;
}

/** What lies on each layer above some part of the object further down. */
function coversOf(o: Held): Area[] {
  const { c } = o;
  let all = NOTHING;
  return o.tops.map((_, i) => {
    if (!i) return NOTHING;
    if (i % OFTEN === 0) c.free();
    const under = o.outline(i - 1);
    const before = all;
    all = o.memo(`u${before.id},${under.id}`, () => c.area(c.union(c.raw(before), c.raw(under))));
    return all;
  });
}

/** What of each layer has too little under it. */
function overhangs(
  o: Held,
  p: SupportPlan,
  covers: Area[] | null,
  stop?: () => boolean,
): Area[] | null {
  const { c, tops } = o;
  const out = tops.map(() => NOTHING);
  for (let i = 1; i < tops.length; i++) {
    if (stop?.()) return null;
    if (i % OFTEN === 0) c.free();
    const own = o.outline(i);
    const under = o.outline(i - 1);
    if (!own.id || own.id === under.id) continue;
    const asked = o.asked(i);
    if (!p.auto && !asked.id) continue;
    const barred = o.barred(i);
    const cover = covers?.[i] ?? NOTHING;
    const below = tops[i - 1] - (tops[i - 2] ?? 0);
    const limit = p.slope ? p.slope * below - ROUGH : p.overlap;
    const reach = i < p.enforced ? 0 : Math.max(0, limit);
    const ids = [own, under, asked, barred, cover].map((a) => a.id);
    out[i] = o.memo(`hang${ids}|${p.auto}|${reach.toFixed(4)}|${p.wall}|${p.grow}`, () => {
      const layer = c.raw(own);
      const low = c.raw(under);
      const parts = [];
      if (p.auto) {
        let found = c.minus(layer, c.offset(low, reach));
        // Back to all that sticks out at these places.
        if (reach > 0 && !c.empty(found))
          found = c.minus(c.and(c.offset(found, reach), layer), low);
        found = c.minus(c.minus(found, c.raw(barred)), c.raw(cover));
        if (!c.empty(c.offset(found, -0.1 * p.wall))) parts.push(found);
      }
      if (asked.id) parts.push(c.minus(c.and(layer, c.raw(asked)), c.offset(low, 0.05 * p.wall)));
      if (!parts.length) return NOTHING;
      return c.area(c.offset(c.union(...parts), p.grow));
    });
  }
  return p.skipSmall ? withoutSmall(o, p, out) : out;
}

/** Overhangs of neighbouring layers that belong together. */
interface Cluster {
  box: Bounds;
  last: number;
  members: Array<[layer: number, island: Island]>;
}

/** Drops overhangs that are too slender to sag, except where they reach far out or begin in the air. */
function withoutSmall(o: Held, p: SupportPlan, hangs: Area[]): Area[] {
  const { c } = o;
  const least = 2 * p.wall;
  let open: Cluster[] = [];
  const small: Cluster[] = [];
  const close = (k: Cluster) => {
    if (Math.min(k.box[2] - k.box[0], k.box[3] - k.box[1]) >= least) return;
    const needed = k.members.some(([i, island]) => {
      const raw = c.send(island.paths);
      const low = c.raw(o.outline(i - 1));
      return (
        !c.empty(c.minus(raw, c.offset(low, 3))) || c.empty(c.and(c.offset(raw, p.wall / 2), low))
      );
    });
    if (!needed) small.push(k);
  };
  hangs.forEach((h, i) => {
    open = open.filter((k) => {
      if (k.last >= i - 1) return true;
      close(k);
      return false;
    });
    for (const island of islandsOf(h)) {
      const b = island.bounds;
      let home = open.find(
        ({ box }) =>
          box[0] < b[2] + least &&
          box[2] > b[0] - least &&
          box[1] < b[3] + least &&
          box[3] > b[1] - least,
      );
      if (!home) {
        home = { box: [...b], last: i, members: [] };
        open.push(home);
      }
      const { box } = home;
      home.box = [
        Math.min(box[0], b[0]),
        Math.min(box[1], b[1]),
        Math.max(box[2], b[2]),
        Math.max(box[3], b[3]),
      ];
      home.last = i;
      home.members.push([i, island]);
    }
  });
  open.forEach(close);
  const gone = new Map<number, Set<Island>>();
  for (const { members } of small)
    for (const [i, island] of members) gone.set(i, (gone.get(i) ?? new Set()).add(island));
  return hangs.map((h, i) => {
    const drop = gone.get(i);
    if (!drop) return h;
    const rest = islandsOf(h).filter((k) => !drop.has(k));
    return rest.length ? c.area(c.send(rest.flatMap((k) => k.paths))) : NOTHING;
  });
}

/** The part of an overhang that sticks out by more than half a line; only this needs a dense layer. */
function steep(o: Held, p: SupportPlan, hang: Area, under: Area): Area {
  if (p.above <= 0) return hang;
  const { c } = o;
  return o.memo(`steep${hang.id}|${under.id}|${p.wall}`, () => {
    const rest = c.minus(c.raw(hang), c.offset(c.open(c.raw(under), p.wall / 2), 0.6 * p.wall));
    return c.area(c.minus(c.offset(rest, 0.1 * p.wall), c.raw(under)));
  });
}

/** The cells of the grid that an area touches, without what lies inside the object. */
function snap(o: Held, p: SupportPlan, area: Area, body: Area): Area {
  if (!area.id) return area;
  const { c } = o;
  return o.memo(`snap${area.id}|${body.id}|${p.snug ? 0 : p.grid}`, () => {
    const wide = p.snug
      ? c.close(c.raw(area), 2)
      : c.clean(c.send(cellsUnder(area.paths, p.grid)), 0);
    const free = c.area(c.minus(wide, c.raw(body)));
    const parts = islandsOf(free);
    if (parts.length < 2) return free;
    // Beyond a wall there is nothing to hold.
    const some = parts.filter((k) => !c.empty(c.and(c.send(k.paths), c.raw(area))));
    if (some.length === parts.length) return free;
    return c.area(c.send(some.flatMap((k) => k.paths)));
  });
}

/** A cell counts if the area covers one of the points that lie in it, this many each way. */
const POINTS = 6;

/** Rows of cells as rectangles that overlap a hair, so that they grow together. */
export function cellsUnder(paths: readonly Float64Array[], size: number): Float64Array[] {
  const step = size / POINTS;
  const [x0, y0, x1, y1] = boundsOf(paths);
  const low = Math.floor(y0 / size);
  const rows = Math.floor(y1 / size) - low + 1;
  const left = Math.floor(x0 / size);
  const width = Math.floor(x1 / size) - left + 1;
  // Where the outlines cross each line of points.
  const lines: number[][] = Array.from({ length: rows * POINTS }, () => []);
  for (const p of paths) {
    let ax = p[p.length - 2];
    let ay = p[p.length - 1];
    for (let i = 0; i < p.length; i += 2) {
      const bx = p[i];
      const by = p[i + 1];
      const from = Math.ceil(Math.min(ay, by) / step - 0.5) - low * POINTS;
      const to = Math.max(ay, by) / step - 0.5 - low * POINTS;
      for (let n = from; n < to; n++) {
        const y = (low * POINTS + n + 0.5) * step;
        lines[n].push(ax + ((bx - ax) * (y - ay)) / (by - ay));
      }
      ax = bx;
      ay = by;
    }
  }
  const out: Float64Array[] = [];
  const full = new Uint8Array(width + 1);
  for (let row = 0; row < rows; row++) {
    full.fill(0);
    for (let n = 0; n < POINTS; n++) {
      const xs = lines[row * POINTS + n].sort((a, b) => a - b);
      for (let i = 0; i + 1 < xs.length; i += 2) {
        const a = Math.ceil(xs[i] / step - 0.5);
        const b = Math.floor(xs[i + 1] / step - 0.5);
        if (a <= b) full.fill(1, Math.floor(a / POINTS) - left, Math.floor(b / POINTS) - left + 1);
      }
    }
    for (let k = 0; k < width; k++) {
      if (!full[k]) continue;
      const start = k;
      while (full[k + 1]) k++;
      const xa = (left + start) * size - 0.002;
      const xb = (left + k + 1) * size + 0.002;
      const ya = (low + row) * size - 0.002;
      const yb = (low + row + 1) * size + 0.002;
      out.push(Float64Array.of(xa, ya, xb, ya, xb, yb, xa, yb));
    }
  }
  return out;
}
