import { describe, expect, it } from 'vitest';
import type { OptionDef } from '../src/engine/types.ts';
import { findByName } from '../src/settings/match.ts';
import { purgeVolume, purgeVolumes } from '../src/settings/resolve.ts';
import { joinStrings, parseInput, same, shape, splitStrings } from '../src/settings/values.ts';

const def = (d: Partial<OptionDef>): OptionDef => ({
  type: 'float',
  label: 'Test',
  fullLabel: 'Test',
  category: '',
  tooltip: '',
  sidetext: '',
  mode: 'simple',
  min: null,
  max: null,
  default: '0',
  scope: 'print',
  ...d,
});

describe('purge volumes', () => {
  // Stored by Bambu Studio 2.9 in a two-colour project for the A1.
  it.each([
    ['#0069B1', '#000000', 117],
    ['#000000', '#0069B1', 407],
  ])('%s to %s takes %i mm³', (from, to, volume) => {
    expect(purgeVolume(from, to, 48)).toBe(volume);
  });

  it('purges support material as much as Bambu Studio does', () => {
    // The matrix Bambu Studio 2.9 wrote for blue PETG, black PETG and black support for PLA.
    const purged = purgeVolumes([
      { color: '#0069B1', support: false, left: 48 },
      { color: '#000000', support: false, left: 48 },
      { color: '#000000', support: true, left: 92 },
    ]);
    expect(purged.join()).toBe('0,117,230,407,0,230,700,700,0');
  });
});

describe('values', () => {
  it('round-trips lists of strings', () => {
    for (const s of [['a'], [''], ['a b', 'c;d', 'e"f\n'], ['x', '', 'y']])
      expect(splitStrings(joinStrings(s))).toEqual(s);
  });

  it('compares numbers by value', () => {
    expect(same('0.20', '0.2')).toBe(true);
    expect(same('15%', '15')).toBe(false);
    expect(same(['1', '2'], ['1', '3'])).toBe(false);
  });

  it('reads what people type', () => {
    expect(parseInput(def({ type: 'percent' }), 15)).toBe('15%');
    expect(parseInput(def({ type: 'bool' }), 'on')).toBe('1');
    expect(parseInput(def({ type: 'float' }), '0,2 mm')).toBe('0.2');
    const pattern = def({
      type: 'enum',
      enumValues: ['gyroid', 'grid'],
      enumLabels: ['Gyroid', 'Grid'],
    });
    expect(parseInput(pattern, 'Gyroid')).toBe('gyroid');
    expect(() => parseInput(pattern, 'waves')).toThrow('Test is one of: gyroid, grid.');
    expect(() => parseInput(def({ min: 1 }), 0)).toThrow('Test must be at least 1.');
  });

  it('replaces choices that Orca does not have', () => {
    const pattern = def({ type: 'enum', enumValues: ['rectilinear', 'grid'], default: 'grid' });
    expect(shape(pattern, 'rectilinear')).toBe('rectilinear');
    expect(shape(pattern, 'unknown')).toBe('grid');
    const lift = def({
      type: 'enums',
      enumValues: ['Slope Lift', 'Spiral Lift'],
      default: 'Slope Lift',
      nullable: true,
    });
    expect(shape(lift, ['nil', 'Spiral Lift', 'unknown'])).toEqual([
      'nil',
      'Spiral Lift',
      'Slope Lift',
    ]);
  });
});

describe('short names of presets', () => {
  const NOZZLES = ['0.2', '0.4', '0.6', '0.8'];
  const PRINTERS = ['A1', 'A1 mini', 'H2D', 'H2D Pro', 'P1S', 'X1', 'X1 Carbon'].flatMap((m) =>
    NOZZLES.map((n) => `Bambu Lab ${m} ${n} nozzle`),
  );
  const A1 = 'Bambu Lab A1 0.4 nozzle';
  const printer = (name: string, now = A1) => findByName(PRINTERS, name, now);

  it('finds a printer and leaves the size of the nozzle as it is', () => {
    expect(printer('A1')).toBe(A1);
    expect(printer('a1 mini')).toBe('Bambu Lab A1 mini 0.4 nozzle');
    expect(printer('Bambu Lab P1S')).toBe('Bambu Lab P1S 0.4 nozzle');
    expect(printer('A1', 'Bambu Lab A1 mini 0.6 nozzle')).toBe('Bambu Lab A1 0.6 nozzle');
    expect(printer('A1', '')).toBe(A1);
    expect(printer('H2D')).toBe('Bambu Lab H2D 0.4 nozzle');
  });

  it('knows the short names that people use', () => {
    expect(printer('X1C')).toBe('Bambu Lab X1 Carbon 0.4 nozzle');
    expect(printer('A1mini')).toBe('Bambu Lab A1 mini 0.4 nozzle');
    expect(printer('P1S with 0.6 mm nozzle')).toBe('Bambu Lab P1S 0.6 nozzle');
    expect(printer('K1')).toBeUndefined();
    expect(printer('mm')).toBeUndefined();
  });

  it('changes only the nozzle when nothing else is named', () => {
    expect(printer('0.6 nozzle', 'Bambu Lab P1S 0.4 nozzle')).toBe('Bambu Lab P1S 0.6 nozzle');
    expect(printer('0.8')).toBe('Bambu Lab A1 0.8 nozzle');
  });

  const QUALITIES = [
    '0.08mm Extra Fine @BBL A1',
    '0.08mm High Quality @BBL A1',
    '0.12mm Fine @BBL A1',
    '0.12mm High Quality @BBL A1',
    '0.16mm High Quality @BBL A1',
    '0.16mm Optimal @BBL A1',
    '0.20mm Standard @BBL A1',
    '0.20mm Strength @BBL A1',
    '0.24mm Draft @BBL A1',
  ];
  const quality = (name: string, now = '0.20mm Standard @BBL A1') =>
    findByName(QUALITIES, name, now)?.replace(' @BBL A1', '');

  it('reads layer heights as numbers', () => {
    for (const name of ['0.2', '0.20', '0.2mm', '0.2 mm', '0.2 mm layers'])
      expect(quality(name)).toBe('0.20mm Standard');
    expect(quality('0.2', '0.20mm Strength @BBL A1')).toBe('0.20mm Strength');
    expect(quality('0.16')).toBe('0.16mm Optimal');
    expect(quality('0.3')).toBeUndefined();
  });

  it('takes the quality next to the present one when several have the name', () => {
    expect(quality('fine')).toBe('0.12mm Fine');
    expect(quality('high quality')).toBe('0.16mm High Quality');
    expect(quality('high quality', '0.08mm Extra Fine @BBL A1')).toBe('0.08mm High Quality');
  });

  const FILAMENTS = [
    'Bambu PLA Basic @BBL A1',
    'Bambu PLA Matte @BBL A1',
    'Bambu PLA-CF @BBL A1',
    'Bambu Support For PLA @BBL A1',
    'eSUN PLA+ @BBL A1',
    'Generic PLA @BBL A1',
    'Bambu PETG HF @BBL A1',
    'SUNLU PETG @BBL A1',
    'Generic PETG @BBL A1',
  ];
  const filament = (name: string) => findByName(FILAMENTS, name)?.replace(' @BBL A1', '');

  it('prefers plain filaments', () => {
    expect(filament('PLA')).toBe('Generic PLA');
    expect(filament('petg')).toBe('Generic PETG');
    expect(filament('Bambu PLA')).toBe('Bambu PLA Basic');
    expect(filament('PLA matte')).toBe('Bambu PLA Matte');
    expect(filament('support for PLA')).toBe('Bambu Support For PLA');
    expect(filament('PLA+')).toBe('eSUN PLA+');
    expect(filament('Bambu PLA Basic @BBL X1C')).toBe('Bambu PLA Basic');
  });
});
