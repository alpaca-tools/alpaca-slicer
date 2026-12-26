/** Turns Orca's settings into the numbers the live engine works with, by OrcaSlicer's own rules. */
import { type FeatureName, feature, type Mat4, type PartType } from '@alpaca/formats';

/** Orca's spelling of values; lists hold one entry per filament or nozzle. */
export type Values = Record<string, string | string[]>;

export interface LivePart {
  type: PartType;
  /** Stands for the mesh, which never changes. */
  mesh: string;
  /** Mesh to the object's own place: its centre lies above the origin, its height is that on the bed. */
  matrix: Mat4;
  config: Values;
}

export interface LiveObject {
  /** The first part is the object's own body. */
  parts: LivePart[];
  config: Values;
  /** [z, height, …] when the layers are not even. */
  heights?: number[];
  /** Size in its own place. */
  min: [number, number, number];
  max: [number, number, number];
  /** Where its copies stand. */
  at: Array<[number, number]>;
}

export interface LiveJob {
  config: Values;
  objects: LiveObject[];
}

const entry = (v: string | string[] | undefined, i = 0) =>
  (Array.isArray(v) ? (v[i] ?? v[0]) : v) ?? '';

export const num = (c: Values, key: string, fallback = 0, i = 0): number => {
  const n = Number.parseFloat(entry(c[key], i));
  return Number.isFinite(n) ? n : fallback;
};
/** A number that may be written as a share of another. */
export const share = (c: Values, key: string, of: number, fallback = 0, i = 0): number => {
  const s = entry(c[key], i);
  const n = Number.parseFloat(s);
  if (!Number.isFinite(n)) return fallback;
  return s.trim().endsWith('%') ? (n / 100) * of : n;
};
export const on = (c: Values, key: string, i = 0): boolean => /^(1|true)$/i.test(entry(c[key], i));
export const word = (c: Values, key: string): string => entry(c[key]);

const ROUND = 1 - Math.PI / 4;

/** A printed line: how wide it is, how far neighbours lie apart, and its cross section in mm². */
export interface Line {
  width: number;
  height: number;
  spacing: number;
  area: number;
}

export function flat(width: number, height: number): Line {
  const spacing = width - height * ROUND;
  return { width, height, spacing, area: height * spacing };
}

/** A line in the air is a round thread. */
export function thread(diameter: number): Line {
  const area = (Math.PI / 4) * diameter * diameter;
  return { width: diameter, height: diameter, spacing: diameter + 0.05, area };
}

/** How a kind of line is printed. */
export interface Pen {
  kind: number;
  /** Counted from 0. */
  tool: number;
  line: Line;
  /** mm² of filament that the line really gets. */
  area: number;
  speed: number;
  acceleration: number;
}

export interface WallPlan {
  key: string;
  count: number;
  outer: Line;
  inner: Line;
  /** From the outer wall to the second one, and between the others. */
  first: number;
  step: number;
  /** Walls may come this close before the inner one is left out. */
  squeeze: number;
  /** Shares by which the infill runs into the walls. */
  overlap: number;
  topOverlap: number;
  solid: number;
  sparse: number;
  /** One wall under open sky: the least width of what counts as open, or 0. */
  open: number;
  /** Places this near to a bridge keep all walls. */
  bridge: number;
  /** Lines this far beyond the layer below hang in the air; 0 to ignore that. */
  hang: number;
  /** Gaps between walls from this width on get a line of their own; 0 leaves them open. */
  gap: number;
}

export interface ShellPlan {
  key: string;
  /** Width and spacing of the outer wall. */
  wall: number;
  reach: number;
  top: number;
  topDepth: number;
  bottom: number;
  bottomDepth: number;
  /** Fills what the layers above and below leave open along slopes. */
  ensure: boolean;
  solid: number;
  density: number;
  /** How far top, bottom and bridges reach into solid and into sparse infill. */
  intoSolid: number;
  intoSparse: number;
  /** Sparse areas up to this size in mm² are printed solid. */
  small: number;
  /** Line of a bridge over sparse infill. */
  bridge: Line;
  filter: boolean;
}

export type FillKind = 'sparse' | 'solid' | 'top' | 'bottom' | 'bridge' | 'innerBridge' | 'ironing';

export interface FillPlan {
  key: string;
  pen: Pen;
  pattern: string;
  /** 0 to 1 */
  density: number;
  spacing: number;
  /** Degrees; `fixed` ones don't turn with each layer. */
  angle: number;
  fixed: boolean;
  /** Ends on a wall are joined along it if they are this close; longer ways get an anchor. */
  anchor: number;
  anchorMax: number;
  /** Thickness of layers, for patterns that grow with the height. */
  layer: number;
}

/** What one material or modifier asks for on a layer. */
export interface RegionPlan {
  key: string;
  /** Names how lines are printed, but not which areas get which. */
  look: string;
  /** Regions with the same walls get them together. */
  wallKey: string;
  walls: WallPlan;
  shells: ShellPlan;
  fills: Record<FillKind, FillPlan | null>;
  pens: { outer: Pen; inner: Pen; hang: Pen };
  /** For a gap of some width. */
  gapPen: (width: number) => Pen;
  /** Narrow solid areas are filled along their edges. */
  narrow: boolean;
  /** Walls are printed from the inside out. */
  inwardOut: boolean;
  infillFirst: boolean;
}

export interface Region {
  /** Regions with the same settings have the same number. */
  id: string;
  config: Values;
  plans: Map<string, RegionPlan>;
}

const PATTERNS_OF_LINES = new Set(['monotonic', 'monotonicline']);

const names = new Map<string, string>();
/** A short name for a value; equal values have the same one. */
export function nameOf(value: unknown): string {
  const text = JSON.stringify(value);
  let name = names.get(text);
  if (!name) {
    name = names.size.toString(36);
    names.set(text, name);
  }
  return name;
}

export const regionOf = (config: Values): Region => ({
  id: nameOf(
    Object.keys(config)
      .sort()
      .flatMap((k) => [k, config[k]]),
  ),
  config,
  plans: new Map(),
});

/** `layer` counts from 0; `last` is the object's topmost layer. */
export function planRegion(
  region: Region,
  layer: number,
  height: number,
  first: boolean,
  last: boolean,
): RegionPlan {
  const c = region.config;
  const extra =
    on(c, 'alternate_extra_wall') && layer % 2 === 1 && num(c, 'sparse_infill_density') > 0;
  const slow = Math.min(layer, num(c, 'slow_down_layers'));
  const id = `${height.toFixed(4)}|${+first}${+last}${+extra}|${slow}`;
  let plan = region.plans.get(id);
  if (!plan) {
    plan = makePlan(c, height, first, last, extra, slow);
    region.plans.set(id, plan);
  }
  return plan;
}

function makePlan(
  c: Values,
  height: number,
  first: boolean,
  last: boolean,
  extra: boolean,
  layer: number,
): RegionPlan {
  const own = Math.max(1, num(c, 'extruder', 1));
  const toolOf = (key: string) => (num(c, key) > 0 ? num(c, key) : own) - 1;
  const nozzle = num(c, 'nozzle_diameter', 0.4);
  const width = (key: string, start = first) => {
    let w = start ? share(c, 'initial_layer_line_width', nozzle) : 0;
    if (!(w > 0)) w = share(c, key, nozzle);
    if (!(w > 0)) w = share(c, 'line_width', nozzle);
    return w > 0 ? w : nozzle * 1.125;
  };
  const outer = flat(width('outer_wall_line_width'), height);
  const inner = flat(width('inner_wall_line_width'), height);
  const solid = flat(width('internal_solid_infill_line_width'), height);
  const top = flat(width('top_surface_line_width'), height);
  const sparse = flat(width('sparse_infill_line_width'), height);

  // A vase is a single wall on a closed bottom.
  const vase = on(c, 'spiral_mode');
  const density = vase ? 0 : Math.min(1, Math.max(0, num(c, 'sparse_infill_density', 15) / 100));
  const tops = vase ? 0 : Math.round(num(c, 'top_shell_layers'));
  const bottoms = Math.round(num(c, 'bottom_shell_layers'));
  let count = Math.round(num(c, 'wall_loops', 2)) + (extra && !vase ? 1 : 0);
  if (vase) count = Math.min(count, 1);
  if (first && bottoms > 0 && on(c, 'only_one_wall_first_layer')) count = Math.min(count, 1);
  const oneOnTop = tops > 0 && on(c, 'only_one_wall_top');
  if (last && oneOnTop) count = Math.min(count, 1);
  const order = word(c, 'wall_sequence');
  const precise = on(c, 'precise_outer_wall') && order === 'inner wall/outer wall';

  const walls: Omit<WallPlan, 'key'> = {
    count,
    outer,
    inner,
    first: precise ? (outer.width + inner.width) / 2 : (outer.spacing + inner.spacing) / 2,
    step: inner.spacing,
    squeeze: inner.spacing * 0.6,
    overlap: share(c, first || last ? 'top_bottom_infill_wall_overlap' : 'infill_wall_overlap', 1),
    topOverlap: share(c, 'top_bottom_infill_wall_overlap', 1),
    solid: solid.spacing,
    sparse: sparse.width,
    open:
      oneOnTop && !last && count > 1
        ? Math.max(outer.spacing / 2, share(c, 'min_width_top_surface', inner.width))
        : 0,
    bridge:
      1.5 * Math.max(outer.spacing, inner.width) +
      Math.min(3, (nozzle * 3) / 0.4) +
      inner.spacing / 2,
    hang: on(c, 'detect_overhang_wall') && !first ? nozzle / 2 : 0,
    gap:
      num(c, 'gap_infill_speed') > 0 && density > 0 ? 0.12 * Math.min(outer.width, inner.width) : 0,
  };

  const roundThread = (ratioKey: string) => {
    const w = share(c, 'bridge_line_width', nozzle) || nozzle;
    return thread(w * Math.sqrt(num(c, ratioKey, 1) || 1));
  };
  const flatBridge = (ratio: number) => {
    const w = share(c, 'bridge_line_width', nozzle);
    const l = w > 0 ? flat(w, height) : solid;
    return { ...l, area: l.area * ratio };
  };
  const bridge = on(c, 'thick_bridges')
    ? roundThread('bridge_flow')
    : flatBridge(num(c, 'bridge_flow', 1));
  const innerBridge = on(c, 'thick_internal_bridges')
    ? roundThread('internal_bridge_flow')
    : flatBridge(num(c, 'internal_bridge_flow', 1));

  const depth =
    outer.width / 2 +
    outer.spacing +
    inner.spacing * Math.max(0, Math.round(num(c, 'wall_loops', 2)) - 1);
  const shells: Omit<ShellPlan, 'key'> = {
    wall: outer.width,
    reach: outer.spacing,
    top: tops,
    topDepth: num(c, 'top_shell_thickness'),
    bottom: bottoms,
    bottomDepth: num(c, 'bottom_shell_thickness'),
    ensure: !/^(none|0|disabled)$/.test(word(c, 'ensure_vertical_shell_thickness')),
    solid: solid.spacing,
    density,
    intoSolid: count ? depth * Math.SQRT2 : 0,
    intoSparse: count ? inner.spacing : 0,
    small: vase ? 0 : num(c, 'minimum_sparse_infill_area'),
    bridge: innerBridge,
    filter: !/^(limited|nofilter)$/.test(word(c, 'dont_filter_internal_bridges')),
  };

  const base = num(c, 'default_acceleration', 6000) || 6000;
  const startAcceleration = num(c, 'initial_layer_acceleration');
  const accelerate = (key: string, of = base) => {
    if (first && startAcceleration > 0) return startAcceleration;
    const a = share(c, key, of);
    return a > 0 ? a : base;
  };
  const slowFor = num(c, 'slow_down_layers');
  const pen = (
    name: FeatureName,
    line: Line,
    toolKey: string,
    speed: number,
    acceleration: number,
    ratio = 1,
  ): Pen => {
    const tool = toolOf(toolKey);
    let v = speed;
    const start =
      name === 'Outer wall' || name === 'Inner wall' || name === 'Overhang wall'
        ? num(c, 'initial_layer_speed')
        : num(c, 'initial_layer_infill_speed');
    if (first && start > 0) v = start;
    else if (slowFor > 1 && layer < slowFor && start > 0 && v > start)
      v = start + ((v - start) * layer) / slowFor;
    const area = line.area * ratio * num(c, 'print_flow_ratio', 1);
    const most = num(c, 'filament_max_volumetric_speed', 0, tool);
    if (most > 0) v = Math.min(v, most / area);
    return { kind: feature(name), tool, line, area, speed: Math.max(v, 1), acceleration };
  };
  const outerAcceleration = share(c, 'outer_wall_acceleration', base) || base;
  const bridgeSpeed = num(c, 'bridge_speed', 25);
  const pens = {
    outer: pen(
      'Outer wall',
      outer,
      'outer_wall_filament_id',
      num(c, 'outer_wall_speed', 60),
      accelerate('outer_wall_acceleration'),
    ),
    inner: pen(
      'Inner wall',
      inner,
      'inner_wall_filament_id',
      num(c, 'inner_wall_speed', 60),
      accelerate('inner_wall_acceleration'),
    ),
    hang: pen(
      'Overhang wall',
      on(c, 'thick_bridges') ? roundThread('bridge_flow') : outer,
      'outer_wall_filament_id',
      num(c, 'overhang_4_4_speed') || bridgeSpeed,
      accelerate('bridge_acceleration', outerAcceleration),
    ),
  };

  const gapPens = new Map<number, Pen>();
  const gapPen = (width: number): Pen => {
    const key = Math.max(2, Math.round(width * 50));
    let p = gapPens.get(key);
    if (!p) {
      p = pen(
        'Gap infill',
        flat(key / 50 + height * ROUND, height),
        'inner_wall_filament_id',
        num(c, 'gap_infill_speed', 60),
        first ? accelerate('') : base,
      );
      gapPens.set(key, p);
    }
    return p;
  };

  const angle = num(c, 'solid_infill_direction', 45);
  const full = { density: 1, angle, fixed: false, anchor: 1000, anchorMax: 1000, layer: height };
  const topPattern = word(c, 'top_surface_pattern') || 'monotonicline';
  const fixedTo = (key: string) =>
    num(c, key, -1) >= 0 ? { angle: num(c, key), fixed: true } : {};
  const bridgePattern = PATTERNS_OF_LINES.has(topPattern) ? 'monotonic' : 'rectilinear';
  const regular = flat(
    width('sparse_infill_line_width', false),
    num(c, 'layer_height', height),
  ).spacing;
  const anchorMax = share(c, 'infill_anchor_max', regular, 20);
  const plans: Record<FillKind, Omit<FillPlan, 'key'> | null> = {
    sparse: density
      ? {
          pen: pen(
            'Sparse infill',
            sparse,
            'sparse_infill_filament_id',
            num(c, 'sparse_infill_speed', 60),
            accelerate('sparse_infill_acceleration'),
          ),
          pattern: word(c, 'sparse_infill_pattern') || 'grid',
          density,
          spacing: regular,
          angle: num(c, 'infill_direction', 45),
          fixed: false,
          anchor: Math.min(share(c, 'infill_anchor', regular, 4 * regular), anchorMax),
          anchorMax,
          layer: height,
        }
      : null,
    solid: {
      ...full,
      pen: pen(
        'Internal solid infill',
        solid,
        'internal_solid_filament_id',
        num(c, 'internal_solid_infill_speed', 60),
        accelerate('internal_solid_infill_acceleration'),
      ),
      pattern: word(c, 'internal_solid_infill_pattern') || 'monotonic',
      spacing: solid.spacing,
    },
    top: {
      ...full,
      ...fixedTo('top_layer_direction'),
      pen: pen(
        'Top surface',
        top,
        'top_surface_filament_id',
        num(c, 'top_surface_speed', 60),
        accelerate('top_surface_acceleration'),
        num(c, 'top_solid_infill_flow_ratio', 1),
      ),
      pattern: topPattern,
      density: num(c, 'top_surface_density', 100) / 100,
      spacing: top.spacing,
    },
    bottom: {
      ...full,
      ...fixedTo('bottom_layer_direction'),
      pen: pen(
        'Bottom surface',
        solid,
        'bottom_surface_filament_id',
        num(c, 'internal_solid_infill_speed', 60),
        accelerate('internal_solid_infill_acceleration'),
        num(c, 'bottom_solid_infill_flow_ratio', 1),
      ),
      pattern: word(c, 'bottom_surface_pattern') || 'monotonic',
      density: num(c, 'bottom_surface_density', 100) / 100 || 1,
      spacing: solid.spacing,
    },
    bridge: {
      ...full,
      pen: pen(
        'Bridge',
        bridge,
        'internal_solid_filament_id',
        bridgeSpeed,
        accelerate('bridge_acceleration', outerAcceleration),
      ),
      pattern: bridgePattern,
      density: num(c, 'bridge_density', 100) / 100 || 1,
      spacing: bridge.spacing,
    },
    innerBridge: {
      ...full,
      pen: pen(
        'Internal bridge',
        innerBridge,
        'internal_solid_filament_id',
        share(c, 'internal_bridge_speed', bridgeSpeed, bridgeSpeed),
        accelerate('internal_bridge_acceleration', outerAcceleration),
      ),
      pattern: bridgePattern,
      density: num(c, 'internal_bridge_density', 100) / 100 || 1,
      spacing: innerBridge.spacing,
    },
    ironing: null,
  };
  const ironing = word(c, 'ironing_type');
  if (ironing && ironing !== 'no ironing' && num(c, 'ironing_spacing') > 0) {
    const line = flat(Math.max(num(c, 'ironing_spacing'), height * ROUND + 0.02), height);
    const area = (num(c, 'ironing_flow', 10) / 100) * height * num(c, 'ironing_spacing', 0.15);
    plans.ironing = {
      ...full,
      pen: {
        ...pen(
          'Ironing',
          line,
          'top_surface_filament_id',
          num(c, 'ironing_speed', 30),
          accelerate('top_surface_acceleration'),
        ),
        area,
      },
      pattern: 'rectilinear',
      spacing: num(c, 'ironing_spacing', 0.15),
    };
  }

  const keyed = <T extends object>(o: T): T & { key: string } => ({ ...o, key: nameOf(o) });
  const plan = {
    wallKey: nameOf([walls, pens, gapPen(0.1), gapPen(0.6)]),
    walls: keyed(walls),
    shells: keyed(shells),
    fills: Object.fromEntries(Object.entries(plans).map(([k, v]) => [k, v && keyed(v)])) as Record<
      FillKind,
      FillPlan | null
    >,
    pens,
    narrow: on(c, 'detect_narrow_internal_solid_infill'),
    inwardOut: order !== 'outer wall/inner wall',
    infillFirst: on(c, 'is_infill_first'),
  };
  const { shells: _, ...look } = plan;
  return { ...keyed(plan), look: nameOf(look), gapPen };
}

/** For lines that don't belong to an object's own body. */
export function plainPen(
  c: Values,
  name: FeatureName,
  line: Line,
  tool: number,
  speed: number,
  first: boolean,
  ratio = 1,
): Pen {
  const area = line.area * ratio * num(c, 'print_flow_ratio', 1);
  const most = num(c, 'filament_max_volumetric_speed', 0, tool);
  const base = num(c, 'default_acceleration', 6000) || 6000;
  return {
    kind: feature(name),
    tool,
    line,
    area,
    speed: Math.max(1, most > 0 ? Math.min(speed, most / area) : speed),
    acceleration: (first && num(c, 'initial_layer_acceleration')) || base,
  };
}

/** For the lines around the objects. */
export function edgePen(c: Values, name: 'Skirt' | 'Brim', height: number, first: boolean): Pen {
  const nozzle = num(c, 'nozzle_diameter', 0.4);
  const width =
    share(c, 'initial_layer_line_width', nozzle) ||
    share(c, 'inner_wall_line_width', nozzle) ||
    nozzle * 1.125;
  const tool = Math.max(1, num(c, 'extruder', 1)) - 1;
  const ratio = name === 'Brim' ? num(c, 'brim_flow_ratio', 1) || 1 : 1;
  const speed = num(c, first ? 'initial_layer_speed' : 'skirt_speed') || 50;
  return plainPen(c, name, flat(width, height), tool, speed, first, ratio);
}

/** Heights at which layers end, by the same steps that Orca takes. */
export function layersOf(top: number, c: Values, profile?: number[]): number[] {
  const first = num(c, 'initial_layer_print_height', 0.2) || 0.2;
  const even = Math.max(0.01, num(c, 'layer_height', 0.2));
  const least = profile?.length ? Math.max(0.01, num(c, 'min_layer_height', 0.07) || 0.07) : even;
  const out = [first];
  if (first / 2 >= top) return top > 0 ? out : [];
  let z = first;
  let i = 0;
  while (z + least / 2 < top && out.length < 20000) {
    let h = even;
    if (profile?.length) {
      const at = z + least / 2;
      while (i + 2 < profile.length && at >= profile[i + 2]) i += 2;
      h = profile[i + 1];
      if (i + 2 < profile.length) {
        const [z1, h1, z2, h2] = profile.slice(i, i + 4);
        h = z2 > z1 ? h1 + ((h2 - h1) * (at - z1)) / (z2 - z1) : h2;
      }
      h = Math.max(h, 0.01);
    }
    if (z + h / 2 >= top) break;
    z += h;
    out.push(z);
  }
  return out;
}
