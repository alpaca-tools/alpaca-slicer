/** What settings are called. Orca's own names often need the heading they stand under. */
import type { OptionDef } from '../engine/types.ts';

/** Where Orca's name says too little, or stands twice in one group. */
const BETTER: Record<string, string> = {
  accel_to_decel_factor: 'Ratio of acceleration to deceleration',
  additional_cooling_fan_speed: 'Auxiliary fan speed',
  additional_fan_full_speed_layer: 'Auxiliary fan at full speed from layer',
  bridge_speed: 'Bridge speed',
  close_additional_fan_first_x_layers: 'No auxiliary fan for the first',
  complete_print_exhaust_fan_speed: 'Exhaust fan speed after printing',
  during_print_exhaust_fan_speed: 'Exhaust fan speed while printing',
  enable_prime_tower: 'Prime tower',
  extruder_clearance_radius: 'Clearance radius',
  fan_cooling_layer_time: 'Layer time for the lowest fan speed',
  fan_max_speed: 'Highest fan speed',
  fan_min_speed: 'Lowest fan speed',
  filament_change_length_nc: 'Extra extrusion at a hotend change',
  filament_flush_temp_fast: 'Flush temperature in fast purge mode',
  filament_pre_cooling_temperature: 'Cooling before an extruder change',
  filament_pre_cooling_temperature_nc: 'Cooling before a hotend change',
  filament_prime_volume_nc: 'Prime volume at a hotend change',
  filament_ramming_travel_time: 'Ramming travel time at an extruder change',
  filament_ramming_travel_time_nc: 'Ramming travel time at a hotend change',
  filament_ramming_volumetric_speed: 'Ramming speed at an extruder change',
  filament_ramming_volumetric_speed_nc: 'Ramming speed at a hotend change',
  first_x_layer_fan_speed: 'Auxiliary fan speed on the first layers',
  input_shaping_damp_x: 'X damping',
  input_shaping_damp_y: 'Y damping',
  input_shaping_freq_x: 'X frequency',
  input_shaping_freq_y: 'Y frequency',
  internal_bridge_speed: 'Internal bridge speed',
  max_layer_height: 'Highest layer height',
  max_resonance_avoidance_speed: 'Highest speed to avoid',
  min_layer_height: 'Lowest layer height',
  min_resonance_avoidance_speed: 'Lowest speed to avoid',
  nozzle_temperature_range_high: 'Highest nozzle temperature',
  nozzle_temperature_range_low: 'Lowest nozzle temperature',
  ooze_prevention: 'Ooze prevention',
  prime_tower_brim_width: 'Prime tower brim width',
  slow_down_layer_time: 'Layer time for the highest fan speed',
};

/** The same, only for a name without its heading. */
const FULL: Record<string, string> = {
  filament_cost: 'Filament price',
  filament_diameter: 'Filament diameter',
  filament_end_gcode: 'End G-code of the filament',
  filament_flow_ratio: 'Filament flow ratio',
  filament_start_gcode: 'Start G-code of the filament',
  filament_type: 'Filament type',
  filament_vendor: 'Filament vendor',
  overhang_1_4_speed: 'Overhang speed from 10 %',
  overhang_2_4_speed: 'Overhang speed from 25 %',
  overhang_3_4_speed: 'Overhang speed from 50 %',
  overhang_4_4_speed: 'Overhang speed from 75 %',
  print_flow_ratio: 'Flow ratio of the print',
  support_style: 'Support style',
  support_type: 'Support type',
};

/** “Outer wall” is a speed, a width, an acceleration and a jerk. */
const KINDS: Array<[RegExp, string]> = [
  [/_speed$/, 'speed'],
  [/_acceleration$/, 'acceleration'],
  [/_jerk$/, 'jerk'],
  [/line_width$/, 'line width'],
  [/_filament(_id)?$/, 'filament'],
];

/** The setting with the temperature of each build plate. */
export const PLATE_TEMPERATURE: Record<string, string> = {
  'Cool Plate': 'cool_plate_temp',
  'Engineering Plate': 'eng_plate_temp',
  'High Temp Plate': 'hot_plate_temp',
  'Supertack Plate': 'supertack_plate_temp',
  'Textured Cool Plate': 'textured_cool_plate_temp',
  'Textured PEI Plate': 'textured_plate_temp',
};

/** The name under its heading. */
export const labelOf = (key: string, def: OptionDef | undefined): string =>
  BETTER[key] ?? (def?.fullLabel || def?.label || key.replaceAll('_', ' '));

/** The name on its own. */
export function nameOf(key: string, def: OptionDef | undefined): string {
  const label = FULL[key] ?? labelOf(key, def);
  // What a filament may set for itself is a setting of the printer or the process, too.
  if (def?.nullable && key.startsWith('filament_')) return `${label}, this filament`;
  if (/^tree_support_.*_organic$/.test(key)) return `${label}, organic`;
  const plate = Object.entries(PLATE_TEMPERATURE).find(
    ([, k]) => key === k || key === `${k}_initial_layer`,
  );
  if (plate) return `${label}, ${plate[0]}`;
  const kind = KINDS.find(([pattern]) => pattern.test(key))?.[1];
  return kind && !label.toLowerCase().includes(kind) && !/^enable_/.test(key)
    ? `${label} ${kind}`
    : label;
}
