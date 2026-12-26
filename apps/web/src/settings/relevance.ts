/** Settings that do nothing right now, so that neither people nor agents have to read them. */
import type { Config } from '../engine/types.ts';
import { at, bool, num } from './values.ts';

type Rule = [pattern: RegExp, matters: (c: Config) => boolean];

const RULES: Rule[] = [
  [
    /^(support_(?!filament|interface_filament|cooling|fast|parallel|chamber|air|object|multi|ironing_)|tree_support_|enforce_support)/,
    (c) => bool(c.enable_support) || num(c.raft_layers) > 0 || num(c.enforce_support_layers) > 0,
  ],
  [/^tree_support_/, (c) => (at(c.support_type) ?? '').startsWith('tree')],
  [/^support_ironing_/, (c) => bool(c.support_ironing)],
  [/^raft_(?!layers)/, (c) => num(c.raft_layers) > 0],
  [/^ironing_(?!type)/, (c) => at(c.ironing_type) !== 'no ironing'],
  [/^(seam_slope_(?!type)|scarf_)/, (c) => at(c.seam_slope_type) !== 'none'],
  [/^fuzzy_skin_/, (c) => at(c.fuzzy_skin) !== 'disabled_fuzzy'],
  [
    /^(prime_tower_|wipe_tower_(?!type|x|y))/,
    (c) => bool(c.enable_prime_tower) && [c.filament_colour ?? []].flat().length > 1,
  ],
  [/^flush_into_/, (c) => [c.filament_colour ?? []].flat().length > 1],
  [/^brim_(?!type|ears)/, (c) => at(c.brim_type) !== 'no_brim'],
  [/^brim_ears_/, (c) => at(c.brim_type) === 'brim_ears'],
  [/^skirt_(?!loops)|^min_skirt|^single_loop_draft/, (c) => num(c.skirt_loops) > 0],
  [/^spiral_mode_/, (c) => bool(c.spiral_mode)],
  [/^zaa_(?!enabled)/, (c) => bool(c.zaa_enabled)],
  [/^interlocking_(?!beam$)/, (c) => bool(c.interlocking_beam)],
  [/^overhang_\d/, (c) => bool(c.enable_overhang_speed)],
  [
    /^(wall_transition_|wall_distribution_|min_feature_size|min_bead_width|min_length_factor|initial_layer_min_bead)/,
    (c) => at(c.wall_generator) === 'arachne',
  ],
  [/^gyroid_optimized/, (c) => at(c.sparse_infill_pattern) === 'gyroid'],
  [
    /^(lateral_lattice|infill_overhang_angle)/,
    (c) => /lateral/.test(at(c.sparse_infill_pattern) ?? ''),
  ],
  [
    /^skin_infill|^skeleton_infill|^infill_lock|^symmetric_infill/,
    (c) => at(c.sparse_infill_pattern) === 'lockedzag',
  ],
  [
    /^max_volumetric_extrusion_rate_slope_seg|^extrusion_rate_smoothing/,
    (c) => num(c.max_volumetric_extrusion_rate_slope) > 0,
  ],
  [/^(standby_temperature|preheat_)/, (c) => bool(c.ooze_prevention)],
  [/^toolchange_cyclic/, (c) => at(c.toolchange_ordering) === 'cyclic'],
];

/** `rough` says whether a rough surface is painted on something: only then “only where painted” counts. */
export const matters = (key: string, config: Config, rough = false): boolean =>
  RULES.every(([pattern, rule]) => !pattern.test(key) || rule(config)) &&
  !(!rough && key.startsWith('fuzzy_skin_') && at(config.fuzzy_skin) === 'none');
