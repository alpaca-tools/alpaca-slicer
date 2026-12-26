import { describe, expect, it } from 'vitest';
import type { OptionDef } from '../src/engine/types.ts';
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
  scope: 'object',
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
