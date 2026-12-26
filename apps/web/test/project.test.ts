import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { ProjectFile } from '@alpaca/formats';
import { describe, expect, it } from 'vitest';
import type { Schema } from '../src/engine/types.ts';
import { projectSettings } from '../src/project/export.ts';
import { withoutFilament } from '../src/project/filaments.ts';
import { projectFrom, readSetup } from '../src/project/import.ts';
import { Catalog } from '../src/settings/catalog.ts';
import { parseSetting, readable, valueAt, withSetting } from '../src/settings/edit.ts';
import { resolve, type Setup } from '../src/settings/resolve.ts';

const pub = join(import.meta.dirname, '../public');
const read = (path: string) => JSON.parse(readFileSync(join(pub, path), 'utf8'));
const A1 = 'Bambu Lab A1 0.4 nozzle';
const PROCESS = '0.20mm Standard @BBL A1';
const PLA = 'Bambu PLA Basic @BBL A1';
const PETG = 'Bambu PETG HF @BBL A1';

/** Written by `npm run engine`. */
describe.skipIf(!existsSync(join(pub, 'engine/schema.json')))('projects', () => {
  const schema: Schema = read('engine/schema.json');
  const catalog = new Catalog(read('presets/bambu.json'), schema);
  const fallback: Setup = {
    printer: { preset: A1, changes: {} },
    process: { preset: PROCESS, changes: {} },
    filaments: [{ preset: PLA, changes: {}, color: '#FFFFFF' }],
    bedType: 'Textured PEI Plate',
  };
  const file = (settings: Record<string, string | string[]>): ProjectFile => ({
    objects: [],
    plates: [{ name: '', settings: {} }],
    settings: {
      printer_settings_id: A1,
      print_settings_id: PROCESS,
      filament_settings_id: [PLA, PETG],
      filament_colour: ['#FFFFFF', '#000000'],
      inherits_group: ['', '', '', ''],
      ...settings,
    },
    application: 'BambuStudio',
  });

  it('gives each filament its own value, also where it is a choice', () => {
    const { setup } = readSetup(file({}), schema, catalog, fallback);
    const config = resolve(schema, catalog, setup);
    expect(config.overhang_fan_threshold).toEqual(['50%', '10%']);
    expect(config.nozzle_temperature).toEqual(['220', '240']);
    expect(config.filament_ids).toEqual(['GFA00', 'GFG02']);
  });

  it('shows what the printer gives a filament without a value of its own', () => {
    const { project } = projectFrom(file({}), 'Test', schema, catalog, fallback);
    const key = 'filament_retraction_length';
    const where = { kind: 'filament' as const };
    const read = (p: typeof project) => {
      const { value, inherited } = valueAt(schema, catalog, p, key, where);
      return readable(schema.options[key], value, inherited);
    };
    const set = (p: typeof project, input: string) =>
      withSetting(schema, catalog, p, key, parseSetting(schema, key, input), where);
    expect(read(project)).toBe('Default (0.8 mm)');
    const own = set(project, '1.2');
    expect(read(own)).toBe('1.2 mm');
    expect(set(own, 'default').filaments[0].changes).toEqual({});
    // Only what has a counterpart can be left open.
    expect(() => parseSetting(schema, 'filament_flow_ratio', 'default')).toThrow('number');
  });

  it('knows settings of presets under their older names', () => {
    const config = resolve(schema, catalog, fallback);
    expect(config.extruder_clearance_radius).toBe('73');
  });

  it("keeps a designer's changes from Bambu Studio", () => {
    const { setup } = readSetup(
      file({
        wall_filament: '2',
        top_one_wall_type: 'not apply',
        ironing_pattern: 'zig-zag',
        ironing_type: 'top',
        wall_loops: '4',
        // Differs from the preset without being listed, as it does between two versions of the presets.
        outer_wall_speed: ['150'],
        // Not in the presets at all: Bambu Studio starts with this, and Orca with 10 %.
        seam_gap: '15%',
        different_settings_to_system: [
          'wall_filament;top_one_wall_type;ironing_type;wall_loops',
          '',
          '',
          '',
        ],
      }),
      schema,
      catalog,
      fallback,
    );
    expect(setup.process.changes).toEqual({
      outer_wall_filament_id: '2',
      inner_wall_filament_id: '2',
      only_one_wall_top: '0',
      ironing_type: 'top',
      wall_loops: '4',
    });
    expect(setup.process.base).toEqual({ outer_wall_speed: ['150'], seam_gap: '15%' });
  });

  it('renumbers whatever names a filament when one is removed', () => {
    const { project } = projectFrom(file({}), 'Test', schema, catalog, fallback);
    const part = {
      id: 't1',
      name: 'Part',
      type: 'part' as const,
      mesh: '',
      matrix: [],
      settings: { extruder: '3', outer_wall_filament_id: '2' },
      // Whole facets in filaments 1, 2 and 3, and one split between 2 and 3.
      paint: {
        support: [[0, '4']] as Array<[number, string]>,
        color: [
          [0, '4'],
          [1, '8'],
          [2, '0C'],
          [3, '80C1'],
        ] as Array<[number, string]>,
      },
    };
    const before = {
      ...project,
      process: { ...project.process, changes: { support_filament: '3', wall_loops: '3' } },
      filaments: [PLA, PETG, PLA].map((preset) => ({ preset, changes: {}, color: '#FFFFFF' })),
      items: [
        {
          id: 'o1',
          name: 'Object',
          plate: project.plates[0].id,
          parts: [part],
          position: [0, 0, 0] as [number, number, number],
          rotation: [0, 0, 0, 1] as [number, number, number, number],
          scale: [1, 1, 1] as [number, number, number],
          settings: { extruder: '2' },
          printable: true,
        },
      ],
      plates: [
        {
          ...project.plates[0],
          events: [
            { z: 1, type: 'tool_change' as const, extruder: 2 },
            { z: 2, type: 'tool_change' as const, extruder: 3 },
          ],
        },
      ],
    };
    const after = withoutFilament(before, 2);
    expect(after.filaments).toHaveLength(2);
    expect(after.process.changes).toEqual({ support_filament: '2', wall_loops: '3' });
    expect(after.items[0].settings).toEqual({ extruder: '1' });
    expect(after.items[0].parts[0].settings).toEqual({
      extruder: '2',
      outer_wall_filament_id: '0',
    });
    expect(after.items[0].parts[0].paint).toEqual({
      support: [[0, '4']],
      color: [
        [0, '4'],
        [2, '8'],
        [3, '081'],
      ],
    });
    expect(after.plates[0].events).toEqual([{ z: 2, type: 'tool_change', extruder: 2 }]);
  });

  it('writes what it can read again, for both apps', () => {
    const { project } = projectFrom(file({}), 'Test', schema, catalog, fallback);
    const changes = { outer_wall_filament_id: '2', only_one_wall_top: '0', support_ironing: '1' };
    const own = { ...project, process: { ...project.process, changes } };
    const written = projectSettings(own, schema, catalog);
    expect(written).toMatchObject({
      wall_filament: '2',
      top_one_wall_type: 'not apply',
      enable_support_ironing: '1',
      ironing_pattern: 'zig-zag',
      filament_ids: ['GFA00', 'GFG02'],
    });
    expect(written.different_settings_to_system).toEqual([
      'enable_support_ironing;only_one_wall_top;outer_wall_filament_id;support_ironing;top_one_wall_type;wall_filament',
      '',
      '',
      '',
    ]);
    const { setup } = readSetup(
      { objects: [], plates: [], settings: written, application: 'BambuStudio' },
      schema,
      catalog,
      fallback,
    );
    expect(setup.process.changes).toEqual(changes);
    expect(setup.filaments.map((f) => f.changes)).toEqual([{}, {}]);
    expect(resolve(schema, catalog, setup)).toEqual(resolve(schema, catalog, own));
  });
});
