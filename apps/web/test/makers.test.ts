/** Printers of other makers than Bambu Lab. */
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Toolpath } from '@alpaca/formats';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { meets, unsupported } from '../../../scripts/presets.ts';
import { bed } from '../src/commands/objects.ts';
import { onlyBambu } from '../src/commands/print.ts';
import { changeSettings, choosePrinter } from '../src/commands/settings.ts';
import { guessPreparation, shiftByNozzle } from '../src/engine/others.ts';
import type { Config, Schema } from '../src/engine/types.ts';
import { obstacle } from '../src/local/fit.ts';
import { app, emptyProject, set, step } from '../src/project/store.ts';
import { Catalog } from '../src/settings/catalog.ts';
import { readable } from '../src/settings/edit.ts';
import { bring } from '../src/settings/makers.ts';
import { findByName } from '../src/settings/match.ts';
import { resolve } from '../src/settings/resolve.ts';

const pub = join(import.meta.dirname, '../public');
const read = (path: string) => JSON.parse(readFileSync(join(pub, path), 'utf8'));

describe('conditions of Prusa’s presets', () => {
  const printer = {
    printer_notes: 'PRINTER_MODEL_MK4S\nPG',
    nozzle_diameter: ['0.4'],
    single_extruder_multi_material: '0',
  };
  it.each([
    ['printer_notes=~/.*MK4S.*/ and nozzle_diameter[0]==0.4', true],
    ['printer_notes=~/.*MK4S.*/ and nozzle_diameter[0]!=0.4', false],
    ['printer_notes!~/.*MINI.*/', true],
    ['nozzle_diameter[0]==0.40', true],
    ['single_extruder_multi_material', false],
    ['! single_extruder_multi_material', true],
  ])('%s is %s', (condition, is) => expect(meets(printer, condition)).toBe(is));

  it('says when it can’t read one, instead of leaving presets out', () => {
    expect(() => meets(printer, 'a==1 or (b==2)')).toThrow('Can’t read the condition');
  });
});

it('knows the printers that the app can’t show yet', () => {
  const square = ['0x0', '220x0', '220x220', '0x220'];
  const why = (more: object) =>
    unsupported({ printable_area: square, nozzle_diameter: ['0.4'], ...more });
  expect(why({})).toBeNull();
  expect(why({ printable_area: ['-110x-110', '110x-110', '110x110', '-110x110'] })).toBe(
    'other origin',
  );
  expect(why({ printable_area: Array.from({ length: 36 }, (_, i) => `${i}x${i}`) })).toBe(
    'round bed',
  );
  expect(why({ nozzle_diameter: ['0.4', '0.4'] })).toBe('several nozzles');
  expect(why({ belt_printer: '1' })).toBe('belt');
  expect(why({ printable_area: [] })).toBe('no bed');
});

it('puts lines back where the plastic ends up', () => {
  const path = () => ({ positions: Float32Array.of(68, 100, 0.2, 78, 100, 0.2) }) as Toolpath;
  const shifted = (config: Config) => {
    const p = path();
    shiftByNozzle(p, config);
    return [p.positions[0], p.positions[1], p.positions[3]];
  };
  expect(shifted({ printer_model: 'CoLiDo DIY 4.0', extruder_offset: ['-32x5'] })).toEqual([
    36, 105, 46,
  ]);
  expect(shifted({ printer_model: 'Bambu Lab P1S', extruder_offset: ['0x2'] })).toEqual([
    68, 100, 78,
  ]);
});

it('finds out how long a printer prepares itself', () => {
  // The other layers take twice as long as their paths alone.
  expect(guessPreparation([140, 20, 20], [20, 10, 10])).toBe(100);
  expect(guessPreparation([20, 20], [10, 10])).toBe(0);
  expect(guessPreparation([], [])).toBe(0);
});

/** Written by `npm run engine`. */
describe.skipIf(!existsSync(join(pub, 'presets/index.json')))('the presets of all makers', () => {
  const schema: Schema = read('engine/schema.json');
  const fresh = () => new Catalog(read('presets/bambu.json'), schema, read('presets/index.json'));
  let catalog: Catalog;
  const A1 = 'Bambu Lab A1 0.4 nozzle';
  const MK4S = 'Prusa MK4S 0.4 nozzle';
  const GENERIC = 'MyKlipper 0.4 nozzle';
  let online = true;

  beforeEach(() => {
    online = true;
    vi.stubGlobal('fetch', async (url: string) => {
      if (!online) throw new TypeError('Failed to fetch');
      return { ok: true, json: async () => read(url.replace(/^\//, '')) };
    });
    catalog = fresh();
    set({
      schema,
      catalog,
      selection: [],
      plate: 'p1',
      past: [],
      future: [],
      project: {
        ...emptyProject(),
        printer: { preset: A1, changes: {} },
        process: { preset: '0.20mm Standard @BBL A1', changes: {} },
        filaments: [{ preset: 'Bambu PLA Basic @BBL A1', changes: {}, color: '#FFFFFF' }],
        bedType: 'Textured PEI Plate',
      },
    });
  });
  afterEach(() => vi.unstubAllGlobals());

  it('are only fetched for the printer that needs them', async () => {
    expect(catalog.lacks(A1)).toEqual([]);
    expect(catalog.lacks(MK4S)).toEqual(['library', 'prusa']);
    expect(catalog.lacks('no such printer')).toEqual([]);
    await bring(catalog, MK4S);
    expect(catalog.lacks(MK4S)).toEqual([]);
    expect(catalog.lacks('Creality K1 (0.4 nozzle)')).toEqual(['creality']);
  });

  it('switch to a printer, and back as it was', async () => {
    const before = app().project;
    await choosePrinter({ printer: 'MK4S' });
    const { project } = app();
    expect(project.printer.preset).toBe(MK4S);
    expect(project.process.preset).toContain('MK4S');
    expect(project.filaments[0].preset).toContain('PLA');
    expect(project.bedType).toBe('High Temp Plate');
    expect(onlyBambu).toThrow('save the plate as “gcode”');
    const config = resolve(schema, app().catalog!, project);
    expect(config.printer_model).toBe('Prusa MK4S');
    expect(String(config.machine_start_gcode)).toContain('M862.3');
    expect(Number([config.nozzle_temperature].flat()[0])).toBeGreaterThan(180);
    step(true);
    expect(app().project).toEqual(before);
    expect(onlyBambu).not.toThrow();
  });

  it('leave everything as it is without a network', async () => {
    online = false;
    const before = app().project;
    await expect(choosePrinter({ printer: 'MK4S' })).rejects.toThrow('Check your connection');
    expect(app().project).toBe(before);
    online = true;
    await choosePrinter({ printer: 'MK4S' });
    expect(app().project.printer.preset).toBe(MK4S);
  });

  it('let a bed have another size', async () => {
    await choosePrinter({ printer: 'Generic Klipper Printer' });
    expect(app().project.printer.preset).toBe(GENERIC);
    // As list_presets has it, and as the project does.
    for (const printer of [
      'MyKlipper 0.6 nozzle (Generic Klipper Printer)',
      'MyKlipper 0.6 nozzle',
    ]) {
      await choosePrinter({ printer: GENERIC });
      await choosePrinter({ printer });
      expect(app().project.printer.preset).toBe('MyKlipper 0.6 nozzle');
    }
    const area = (w: number, d: number, from = 0) =>
      `${from}x${from},${w}x${from},${w}x${d},${from}x${d}`;
    await changeSettings({ settings: { printable_area: area(180, 160), printable_height: 170 } });
    expect(bed()).toMatchObject({ width: 180, depth: 160, height: 170 });
    expect(readable(schema.options.printable_area, area(180, 160))).toBe('180 × 160 mm');
    // The app would show things in another place than the printer prints them.
    await expect(
      changeSettings({ settings: { printable_area: area(90, 90, -90) } }),
    ).rejects.toThrow('front left corner');
  });

  it.each([
    ['A1', A1],
    ['X1C', 'Bambu Lab X1 Carbon 0.4 nozzle'],
    ['P1S', 'Bambu Lab P1S 0.4 nozzle'],
    ['A1 mini', 'Bambu Lab A1 mini 0.4 nozzle'],
    ['H2D', 'Bambu Lab H2D 0.4 nozzle'],
    ['P1S 0.4 nozzle', 'Bambu Lab P1S 0.4 nozzle'],
    ['Prusa MK4S', MK4S],
    ['MK4S 0.6', 'Prusa MK4S 0.6 nozzle'],
    ['K1', 'Creality K1 (0.4 nozzle)'],
    ['Creality K1 0.4 nozzle', 'Creality K1 (0.4 nozzle)'],
    ['K1 Max', 'Creality K1 Max (0.4 nozzle)'],
    ['Ender-3 V3', 'Creality Ender-3 V3 0.4 nozzle'],
    ['Centauri Carbon', 'Elegoo Centauri Carbon 0.4 nozzle'],
    ['Kobra 3', 'Anycubic Kobra 3 0.4 nozzle'],
    ['0.6 nozzle', 'Bambu Lab A1 0.6 nozzle'],
  ])('“%s” is %s', (wanted, id) => {
    const names = catalog.printers().map((p) => p.id);
    expect(findByName(names, wanted, A1)).toBe(id);
  });

  it('changes the nozzle of a printer that has a number in its name', () => {
    const names = catalog.printers().map((p) => p.id);
    const now = 'Anycubic Kobra 3 0.4 nozzle';
    expect(findByName(names, '0.6 nozzle', now)).toBe('Anycubic Kobra 3 0.6 nozzle');
    expect(findByName(names, 'Kobra 3', 'Anycubic Kobra 3 0.6 nozzle')).toBe(
      'Anycubic Kobra 3 0.6 nozzle',
    );
  });

  it('only sends plates to the printers they are for', async () => {
    await bring(catalog, MK4S);
    const printer = { name: 'a1', model: '', takes_jobs: true };
    expect(obstacle(printer, null, { model: 'MK4S', nozzle: '0.4' })).toBeTruthy();
    expect(obstacle(printer, null, { model: 'Bambu Lab A1', nozzle: '0.4' })).toBeNull();
  });
});
