import { describe, expect, it } from 'vitest';
import { defaultSetup, hasEngine, loadCatalog } from '../../../scripts/node-engine.ts';
import type { Project } from '../src/project/types.ts';
import { isEditable, relevant, searchSettings } from '../src/settings/edit.ts';
import { nameOf } from '../src/settings/names.ts';

describe.skipIf(!hasEngine())('settings', () => {
  const { schema, catalog } = hasEngine() ? loadCatalog() : ({} as ReturnType<typeof loadCatalog>);
  const project = (changes: Record<string, string>, filaments = 1): Project => {
    const setup = defaultSetup(schema, catalog);
    return {
      ...setup,
      process: { ...setup.process, changes },
      filaments: Array.from({ length: filaments }, () => setup.filaments[0]),
      items: [],
      plates: [],
    } as unknown as Project;
  };
  const counts = (key: string, changes: Record<string, string> = {}, filaments = 1) =>
    relevant(schema, catalog, project(changes, filaments), key);

  it('each have a name of their own', () => {
    const names = Object.entries(schema.options)
      .filter(([k, d]) => isEditable(k, d))
      .map(([k, d]) => nameOf(k, d));
    expect(names.length).toBeGreaterThan(600);
    expect(names.filter((n, i) => names.indexOf(n) !== i)).toEqual([]);
  });

  it('are found by their full name', () => {
    const first = (query: string) => searchSettings(schema, query)[0];
    expect(first('outer wall speed')).toBe('outer_wall_speed');
    expect(first('outer wall line width')).toBe('outer_wall_line_width');
    expect(first('support type')).toBe('support_type');
  });

  it('of the print come before the limits of the printer', () => {
    const found = searchSettings(schema, 'speed').slice(0, 12);
    expect(found.filter((k) => schema.options[k].scope !== 'print')).toEqual([]);
  });

  it('come first if they do something', () => {
    const found = searchSettings(schema, 'bed temperature', (k) => counts(k)).slice(0, 2);
    expect(found.toSorted()).toEqual(['textured_plate_temp', 'textured_plate_temp_initial_layer']);
  });

  it.each<[string, Record<string, string>, number?]>([
    ['support_threshold_angle', { enable_support: '1' }],
    ['tree_support_tip_diameter', { enable_support: '1', support_type: 'tree(auto)' }],
    [
      'tree_support_branch_angle',
      { enable_support: '1', support_type: 'tree(auto)', support_style: 'tree_slim' },
    ],
    ['ironing_flow', { ironing_type: 'top' }],
    ['brim_width', { brim_type: 'outer_only' }],
    ['adaptive_infill_mode', { sparse_infill_pattern: 'gyroid' }],
    ['outer_wall_flow_ratio', { set_other_flow_ratios: '1' }],
    ['wall_transition_angle', { wall_generator: 'arachne' }],
    ['prime_tower_brim_width', {}, 2],
    ['outer_wall_filament_id', {}, 2],
  ])('%s matters only with %j', (key, changes, filaments) => {
    expect(counts(key)).toBe(false);
    expect(counts(key, changes, filaments)).toBe(true);
  });
});
