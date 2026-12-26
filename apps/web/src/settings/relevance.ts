/**
 * Settings that do nothing right now, so that neither people nor agents have to read them. The rules
 * are OrcaSlicer's own (src/slic3r/GUI/ConfigManipulation.cpp), as far as they concern Bambu printers.
 */
import type { Config } from '../engine/types.ts';
import { PLATE_TEMPERATURE } from './names.ts';
import { at, bool, num } from './values.ts';

type Test = (c: Config) => boolean;
type Rule = [pattern: RegExp, matters: Test];

const on =
  (key: string): Test =>
  (c) =>
    bool(c[key]);
const some =
  (key: string): Test =>
  (c) =>
    num(c[key]) > 0;
const is =
  (key: string, ...values: string[]): Test =>
  (c) =>
    values.includes(at(c[key]) ?? '');
const not =
  (test: Test): Test =>
  (c) =>
    !test(c);
const all =
  (...tests: Test[]): Test =>
  (c) =>
    tests.every((t) => t(c));
const either =
  (...tests: Test[]): Test =>
  (c) =>
    tests.some((t) => t(c));

const severalFilaments: Test = (c) => [c.filament_colour ?? []].flat().length > 1;
const tower = all(on('enable_prime_tower'), severalFilaments);

const raft = some('raft_layers');
const supports = either(on('enable_support'), raft, some('enforce_support_layers'));
const tree: Test = (c) => (at(c.support_type) ?? '').startsWith('tree');
const automatic: Test = (c) => (at(c.support_type) ?? '').endsWith('(auto)');
const organic = is('support_style', 'default', 'organic');

const infill = some('sparse_infill_density');
const pattern = (...names: string[]) => all(infill, is('sparse_infill_pattern', ...names));
const adaptive = pattern('gyroid', 'tpmsd', 'tpmsfk');
const centred = ['concentric', 'spiralinset', 'archimedeanchords', 'octagramspiral'];
const top = either(some('top_shell_layers'), on('spiral_mode'));
const bottom = some('bottom_shell_layers');

const RULES: Rule[] = [
  // Supports
  [
    /^(support_(?!filament|interface_filament|cooling|fast|parallel|chamber|air|object|multi|ironing_)|tree_support_|enforce_support)/,
    supports,
  ],
  [/^(support_object_(xy|first)|raft_first_layer|small_support_perimeter)/, supports],
  [/^tree_support_/, tree],
  [/^tree_support_(branch_(angle|distance|diameter)|auto_brim|brim_width)$/, not(organic)],
  [/^tree_support_(.*_organic|angle_slow|tip_diameter|top_rate|branch_diameter_angle)$/, organic],
  [/^tree_support_brim_width$/, not(on('tree_support_auto_brim'))],
  [/^max_bridge_length$/, all(supports, tree)],
  [/^bridge_no_support$/, all(supports, not(tree))],
  [/^independent_support_layer_height$/, all(supports, not(all(tree, organic)))],
  [/^support_threshold_angle$/, automatic],
  [/^support_critical_regions_only$/, all(automatic, tree)],
  [
    /^support_threshold_overlap$/,
    all(automatic, not(tree), (c) => num(c.support_threshold_angle) === 0),
  ],
  [/^support_interface_not_for_body$/, some('support_interface_filament')],
  [/^support_ironing_/, on('support_ironing')],
  [/^raft_(expansion|contact)/, raft],

  // Seam, surfaces, infill
  [/^(seam_slope_(?!type)|scarf_)/, not(is('seam_slope_type', 'none'))],
  [/^scarf_(angle|overhang)_threshold$/, on('seam_slope_conditional')],
  [/^seam_slope_min_length$/, not(on('seam_slope_entire_loop'))],
  [/^wipe_speed$/, not(on('role_based_wipe_speed'))],
  [/^wipe_inward_distance$/, on('wipe_inward')],
  [/^ironing_(?!type|speed|fan)/, not(is('ironing_type', 'no ironing'))],
  [/^ironing_speed$/, either(not(is('ironing_type', 'no ironing')), on('support_ironing'))],
  [/^ironing_angle/, is('ironing_pattern', 'rectilinear')],
  [/^ironing_expansion$/, on('zaa_enabled')],
  [/^zaa_(?!enabled)/, on('zaa_enabled')],
  [
    /^(wall_transition_|wall_distribution_|wall_maximum_|min_feature_size|min_bead_width|min_length_factor|initial_layer_min_bead)/,
    is('wall_generator', 'arachne'),
  ],
  [/^detect_thin_wall$/, not(is('wall_generator', 'arachne'))],
  [
    /^(first_layer|outer_wall|inner_wall|overhang|sparse_infill|internal_solid_infill|gap_fill|support|support_interface)_flow_ratio$/,
    on('set_other_flow_ratios'),
  ],
  [/^max_travel_detour_distance$/, on('reduce_crossing_wall')],
  [/^small_area_infill_flow_compensation_model$/, on('small_area_infill_flow_compensation')],
  [/^hole_to_polyhole_/, on('hole_to_polyhole')],
  [/^make_overhang_printable_/, on('make_overhang_printable')],
  [/^unsupported_wall_last$/, on('detect_overhang_wall')],
  [/^overhang_reverse_/, on('overhang_reverse')],
  [/^overhang_reverse_threshold$/, not(on('overhang_reverse_internal_only'))],
  [/^top_(shell_thickness|surface_(?!speed|acc|jerk|line|fil|flow))|^top_layer_direction$/, top],
  [/^bottom_(shell_thickness|surface_(?!fil|flow))|^bottom_layer_direction$/, bottom],
  [/^top_surface_expansion_/, some('top_surface_expansion')],
  [/^top_surface_fill_order$/, is('top_surface_pattern', ...centred)],
  [/^bottom_surface_fill_order$/, is('bottom_surface_pattern', ...centred)],
  [
    /^center_of_surface_pattern$/,
    either(
      is('top_surface_pattern', ...centred.slice(2)),
      is('bottom_surface_pattern', ...centred.slice(2)),
    ),
  ],
  [
    /^(sparse_infill_(?!density|speed|acc|flow)|infill_(combination|anchor|direction)|fill_multiline|minimum_sparse_infill)/,
    infill,
  ],
  [/^infill_direction$/, (c) => !at(c.sparse_infill_rotate_template)],
  [/^solid_infill_direction$/, (c) => !at(c.solid_infill_rotate_template)],
  [/^infill_anchor/, not(is('sparse_infill_pattern', 'concentric', 'line'))],
  [/^infill_anchor$/, some('infill_anchor_max')],
  [/^infill_combination_max/, on('infill_combination')],
  [/^adaptive_infill_/, adaptive],
  [/^adaptive_infill_(?!mode)/, not(is('adaptive_infill_mode', 'disabled'))],
  [/^gyroid_optimized$/, all(pattern('gyroid'), is('adaptive_infill_mode', 'disabled'))],
  [/^lateral_lattice/, pattern('lateral-lattice')],
  [/^infill_overhang_angle$/, pattern('lateral-honeycomb')],
  [/^lightning_/, pattern('lightning')],
  [/^infill_complete_top$/, pattern('3dhoneycomb')],
  [/^infill_shift_step$/, pattern('crosszag', 'lockedzag')],
  [/^symmetric_infill/, pattern('zigzag', 'crosszag', 'lockedzag')],
  [/^(skin|skeleton)_infill|^infill_lock/, pattern('lockedzag')],
  [
    /^separated_infills$/,
    not(is('sparse_infill_pattern', 'adaptivecubic', 'supportcubic', 'lightning', 'concentric')),
  ],
  [
    /^sparse_infill_smooth_factor$/,
    either(
      pattern(
        'hilbertcurve',
        'octagramspiral',
        'lightning',
        'honeycomb',
        '3dhoneycomb',
        'concentric',
        'crosshatch',
      ),
      all(pattern('grid', 'triangles', 'tri-hexagon', 'cubic'), (c) => num(c.fill_multiline) > 1),
    ),
  ],

  // Speed
  [/^(overhang_\d|slowdown_for_curled)/, on('enable_overhang_speed')],
  [/^(?!default_).*_jerk$/, some('default_jerk')],
  [/^accel_to_decel_|^exclude_object_tolerance$/, is('gcode_flavor', 'klipper')],
  [/^default_junction_deviation$/, is('gcode_flavor', 'marlin2')],
  [
    /^max_volumetric_extrusion_rate_slope_seg|^extrusion_rate_smoothing/,
    some('max_volumetric_extrusion_rate_slope'),
  ],

  // Around the print
  [/^brim_(?!type|ears)|^combine_brims$/, not(is('brim_type', 'no_brim'))],
  [/^brim_width$/, not(is('brim_type', 'auto_brim', 'painted'))],
  [/^brim_ears_/, is('brim_type', 'brim_ears')],
  [/^brim_ears_outer_only$/, is('brim_type', 'brim_ears', 'painted')],
  [/^skirt_(?!loops)|^min_skirt|^single_loop_draft|^draft_shield$/, some('skirt_loops')],
  [/^elefant_foot_compensation_layers$/, some('elefant_foot_compensation')],
  [/^spiral_(?!mode$)/, on('spiral_mode')],
  [/^spiral_mode_max/, on('spiral_mode_smooth')],
  [/^print_order$/, not(is('print_sequence', 'by object'))],
  [/^fuzzy_skin_/, not(is('fuzzy_skin', 'disabled_fuzzy'))],
  [/^fuzzy_skin_scale$/, not(is('fuzzy_skin_noise_type', 'classic', 'ripple'))],
  [/^fuzzy_skin_octaves$/, is('fuzzy_skin_noise_type', 'perlin', 'billow', 'ridgedmulti')],
  [/^fuzzy_skin_persistence$/, is('fuzzy_skin_noise_type', 'perlin', 'billow')],
  [/^fuzzy_skin_(ripple|layers_between)/, is('fuzzy_skin_noise_type', 'ripple')],

  // Several filaments
  [/^(prime_tower_|wipe_tower_(?!type|x|y)|enable_tower_interface)/, tower],
  [/^enable_tower_interface_cooldown/, on('enable_tower_interface_features')],
  [/^wipe_tower_(extra_rib|rib|fillet)/, is('wipe_tower_wall_type', 'rib')],
  [/^prime_tower_width$/, not(is('wipe_tower_wall_type', 'rib'))],
  [/^wipe_tower_sparse_layers_combination$/, not(on('wipe_tower_no_sparse_layers'))],
  [
    /^(enable_prime_tower$|flush_into_|toolchange_|interlocking_|mmu_segmented_|interface_shells$)/,
    severalFilaments,
  ],
  [/^(?!wipe_tower).*_filament(_id)?$/, severalFilaments],
  [/^interlocking_(?!beam$)/, on('interlocking_beam')],
  [/^toolchange_cyclic/, is('toolchange_ordering', 'cyclic')],
  [/^ooze_prevention$/, not(on('single_extruder_multi_material'))],
  [/^(standby_temperature|preheat_)/, on('ooze_prevention')],
  // For the tower of printers by others.
  [
    /^(wipe_tower_(rotation_angle|cone_angle|extra_spacing|max_purge_speed|bridging|extra_flow)|single_extruder_multi_material_priming|prime_volume|leading_brim_length|extra_brim_width)$/,
    (c) => !/bambu/i.test(at(c.printer_model) ?? ''),
  ],

  // Filament
  ...Object.entries(PLATE_TEMPERATURE).map(
    ([plate, key]): Rule => [new RegExp(`^${key}(_initial_layer)?$`), is('curr_bed_type', plate)],
  ),
];

/** `rough` says whether a rough surface is painted on something: only then “only where painted” counts. */
export const matters = (key: string, config: Config, rough = false): boolean =>
  RULES.every(([p, test]) => !p.test(key) || test(config)) &&
  !(!rough && key.startsWith('fuzzy_skin_') && at(config.fuzzy_skin) === 'none');
