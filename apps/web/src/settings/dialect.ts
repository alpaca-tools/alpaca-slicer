/**
 * Bambu Studio and Orca grew from one program but name some settings and values differently. What is
 * read is translated to Orca's names; projects are written with both, so either app finds every change.
 */

type Values = Record<string, string>;

interface Name {
  /** What Orca calls it. Bambu Studio has one setting for what Orca sometimes splits up. */
  orca: string[];
  /** Bambu Studio's value to Orca's, where they differ. Null is a value that Orca doesn't have. */
  read?: Record<string, string | null>;
  write?: Values;
}

/** Bambu Studio's names for settings of Orca. */
const NAMES: Record<string, Name> = {
  wall_filament: { orca: ['outer_wall_filament_id', 'inner_wall_filament_id'] },
  sparse_infill_filament: { orca: ['sparse_infill_filament_id'] },
  solid_infill_filament: {
    orca: ['internal_solid_filament_id', 'top_surface_filament_id', 'bottom_surface_filament_id'],
  },
  top_one_wall_type: {
    orca: ['only_one_wall_top'],
    read: { 'not apply': '0', 'all top': '1', topmost: '1' },
    write: { 0: 'not apply', 1: 'all top' },
  },
  initial_layer_flow_ratio: { orca: ['bottom_solid_infill_flow_ratio'] },
  ironing_direction: { orca: ['ironing_angle'] },
  sparse_infill_anchor: { orca: ['infill_anchor'] },
  sparse_infill_anchor_max: { orca: ['infill_anchor_max'] },
  sparse_infill_lattice_angle_1: { orca: ['lateral_lattice_angle_1'] },
  sparse_infill_lattice_angle_2: { orca: ['lateral_lattice_angle_2'] },
  enable_support_ironing: { orca: ['support_ironing'] },
  role_base_wipe_speed: { orca: ['role_based_wipe_speed'] },
  reduce_infill_retraction_mode: {
    orca: ['reduce_infill_retraction'],
    read: { Enabled: '1', Disabled: '0', Auto: null },
    write: { 0: 'Disabled', 1: 'Enabled' },
  },
  prime_tower_rib_wall: {
    orca: ['wipe_tower_wall_type'],
    read: { 0: 'rectangle', 1: 'rib' },
    write: { rectangle: '0', cone: '0', rib: '1' },
  },
  prime_tower_rib_width: { orca: ['wipe_tower_rib_width'] },
  prime_tower_extra_rib_length: { orca: ['wipe_tower_extra_rib_length'] },
  prime_tower_fillet_wall: { orca: ['wipe_tower_fillet_wall'] },
  chamber_temperatures: { orca: ['chamber_temperature'] },
  no_slow_down_for_cooling_on_outwalls: { orca: ['dont_slow_down_outer_wall'] },
  extruder_clearance_max_radius: { orca: ['extruder_clearance_radius'] },
  machine_switch_extruder_time: { orca: ['machine_tool_change_time'] },
};

const SEQUENCE = {
  'inner wall/outer wall/infill': 'inner wall/outer wall',
  'infill/inner wall/outer wall': 'inner wall/outer wall',
  'outer wall/inner wall/infill': 'outer wall/inner wall',
  'infill/outer wall/inner wall': 'outer wall/inner wall',
  'inner-outer-inner wall/infill': 'inner-outer-inner wall',
};

/** Names from older versions of both apps. */
const OLD_NAMES: Record<string, Name> = {
  wall_infill_order: { orca: ['wall_sequence'], read: SEQUENCE },
  wall_filament_id: { orca: ['outer_wall_filament_id', 'inner_wall_filament_id'] },
  outer_wall_filament: { orca: ['outer_wall_filament_id'] },
  inner_wall_filament: { orca: ['inner_wall_filament_id'] },
  top_solid_infill_filament: { orca: ['top_surface_filament_id'] },
  bottom_solid_infill_filament: { orca: ['bottom_surface_filament_id'] },
  counterbole_hole_bridging: { orca: ['counterbore_hole_bridging'] },
  bridge_fan_speed: { orca: ['overhang_fan_speed'] },
};

const LINES = { 'zig-zag': 'rectilinear' };

/** Bambu Studio's values to Orca's, for settings that both call the same. */
const VALUES: Record<string, Values> = {
  enable_arc_fitting: { 1: 'enabled', 0: 'disabled' },
  ensure_vertical_shell_thickness: {
    enabled: 'ensure_all',
    partial: 'ensure_moderate',
    disabled: 'ensure_critical_only',
  },
  support_style: { tree_organic: 'organic' },
  sparse_infill_pattern: { ...LINES, '2dlattice': 'lateral-lattice' },
  top_surface_pattern: LINES,
  bottom_surface_pattern: LINES,
  internal_solid_infill_pattern: LINES,
  ironing_pattern: LINES,
  support_ironing_pattern: LINES,
};

const OLD_VALUES: Record<string, Values> = {
  timelapse_type: { 2: '0' },
  support_type: { normal: 'normal(manual)', tree: 'tree(manual)', 'hybrid(auto)': 'tree(auto)' },
  support_base_pattern: { none: 'hollow' },
  tree_support_wall_count: { '-1': '0' },
  overhang_fan_threshold: { '5%': '10%' },
  enable_arc_fitting: { true: 'enabled', false: 'disabled' },
  ensure_vertical_shell_thickness: { 1: 'ensure_all', 0: 'ensure_moderate' },
  draft_shield: { limited: 'disabled' },
  filament_map_mode: { Auto: 'Auto For Flush' },
};

const inverse = (values: Values): Values =>
  Object.fromEntries(Object.entries(values).map(([bambu, orca]) => [orca, bambu]));

const WRITE: Record<string, Values> = Object.fromEntries(
  Object.entries(VALUES).map(([key, values]) => [key, inverse(values)]),
);
WRITE.ensure_vertical_shell_thickness.none = 'disabled';

/** Bambu Studio reads this one as the volume of every filament, which has a setting of its own. */
const NOT_FOR_BAMBU = new Set(['prime_volume']);

/** Names come from files, so one like “constructor” must not find anything. */
const get = <T>(table: Record<string, T> | undefined, key: string): T | undefined =>
  table && Object.hasOwn(table, key) ? table[key] : undefined;

const nameOf = (key: string) => get(NAMES, key) ?? get(OLD_NAMES, key);

/** Orca's names of a setting: one, or several where Bambu Studio has one for all of them. */
export const orcaNames = (key: string): string[] => nameOf(key)?.orca ?? [key];

/** Setting whose value is the number of a filament, with 0 for the object's own. */
export const isFilamentNumber = (key: string) => /_filament(_id)?$/.test(key);

/**
 * Settings as Orca writes them. Where a file has both names, Orca's counts. Presets and projects of
 * older versions say 1 for “the object's filament”, which is 0 now; on an object, 1 is filament 1.
 */
export function toOrca<T>(values: Record<string, T>, on: 'project' | 'object'): Record<string, T> {
  const out: Record<string, T> = {};
  for (const [key, value] of Object.entries(values)) {
    const name = nameOf(key);
    const read = (v: unknown) => {
      if (typeof v !== 'string') return v;
      if (!name) return get(get(VALUES, key), v) ?? get(get(OLD_VALUES, key), v) ?? v;
      if (isFilamentNumber(key)) return on === 'project' && v === '1' ? '0' : v;
      const translated = get(name.read, v);
      return translated === undefined ? v : translated;
    };
    const translated = Array.isArray(value) ? value.map(read) : read(value);
    if (translated === null) continue;
    if (!name) out[key] = translated as T;
    else for (const k of name.orca) if (!Object.hasOwn(values, k)) out[k] = translated as T;
  }
  return out;
}

const mapped = <T extends string | string[]>(value: T, values: Values | undefined): T => {
  const one = (v: string) => get(values, v) ?? v;
  return (Array.isArray(value) ? value.map(one) : one(value)) as T;
};

/** Settings under the names of both apps, with values that both read. */
export function forBoth<T extends string | string[]>(settings: Record<string, T>) {
  const out: Record<string, T> = {};
  for (const [bambu, { orca, write }] of Object.entries(NAMES)) {
    const value = settings[orca[0]];
    if (value !== undefined) out[bambu] = mapped(value, write);
  }
  for (const [key, value] of Object.entries(settings))
    if (!NOT_FOR_BAMBU.has(key)) out[key] = mapped(value, get(WRITE, key));
  return out;
}

/** The names under which `forBoth` writes these settings. */
export function bothNames(keys: Iterable<string>): string[] {
  const out = new Set(keys);
  for (const [bambu, { orca }] of Object.entries(NAMES)) if (out.has(orca[0])) out.add(bambu);
  return [...out].filter((k) => !NOT_FOR_BAMBU.has(k)).sort();
}
