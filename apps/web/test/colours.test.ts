import type { Mat4, PlateGcode } from '@alpaca/formats';
import { describe, expect, it } from 'vitest';
import { costOf, countChanges } from '../src/engine/changes.ts';
import type { Config } from '../src/engine/types.ts';
import { filamentAt, heeded, obstacle, tidied } from '../src/project/events.ts';
import { filamentsIn } from '../src/project/filaments.ts';
import type { Item, Part } from '../src/project/types.ts';

const ONE: Mat4 = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
const part = (more: Partial<Part> = {}): Part => ({
  id: 'p',
  name: 'p',
  type: 'part',
  mesh: 'm',
  matrix: ONE,
  settings: {},
  paint: {},
  ...more,
});
const item = (settings: Record<string, string> = {}, parts = [part()]): Item => ({
  id: 'i',
  name: 'i',
  plate: 'p1',
  parts,
  position: [0, 0, 0],
  rotation: [0, 0, 0, 1],
  scale: [1, 1, 1],
  settings,
  printable: true,
});

/** From the first to the second filament 100 mm³ are purged, back again 200, as the printer needs none. */
const AMS: Config = {
  flush_volumes_matrix: ['0', '100', '200', '0'],
  flush_multiplier: ['1'],
  nozzle_diameter: ['0.4'],
  enable_prime_tower: '1',
  machine_load_filament_time: '25',
  machine_unload_filament_time: '29',
  change_filament_gcode: 'G1 E[flush_length_1]',
};

describe('changes of filament', () => {
  /** One string for each layer with the filaments it needs. */
  const count = (...layers: string[]) =>
    countChanges(
      Uint8Array.from(layers.flatMap((l) => ['1', '2'].map((t) => +l.includes(t)))),
      2,
      AMS,
    );

  it('are none in a single filament', () => {
    expect(count('1', '1', '1')).toEqual({ count: 0, purged: [0, 0], tower: 0, built: [0, 0] });
  });

  it('are one when a part sits on another', () => {
    // The prime tower grows with every layer, and ends with the last change.
    expect(count('1', '1', '2', '2')).toEqual({
      count: 1,
      purged: [0, 100],
      tower: 3,
      built: [38, 45],
    });
  });

  it('are one on each layer with both, which begins with what is loaded', () => {
    expect(count('12', '12', '12')).toEqual({
      count: 3,
      purged: [200, 200],
      tower: 3,
      built: [45, 90],
    });
  });

  it('purge less where the printer pushes filament out anyway, but never just a little', () => {
    const purged = (config: Config) =>
      countChanges(Uint8Array.of(1, 0, 0, 1, 1, 0), 2, { ...AMS, ...config }).purged;
    // 300 and 600 mm³ on an A1 become 258 and 558.
    const volumes = { flush_volumes_matrix: ['0', '300', '600', '0'], grab_length: ['17.4'] };
    expect(purged(volumes).map(Math.round)).toEqual([558, 258]);
    expect(purged({ ...volumes, flush_multiplier: ['0.4'] }).map(Math.round)).toEqual([198, 100]);
    expect(purged({ ...volumes, flush_multiplier: ['0.1'] }).map(Math.round)).toEqual([100, 0]);
  });

  it('take the longest with a single nozzle that is purged', () => {
    const once = { ...count('1', '2'), paint: '' };
    const c = costOf(once, AMS);
    expect(c.change).toBeCloseTo(25 + 29 + 20 + 0.125 * 100, 6);
    expect(c.purged).toEqual([0, 100]);
    // With a filament in each nozzle nothing is purged.
    const two = costOf(once, { ...AMS, nozzle_diameter: ['0.4', '0.4'] });
    expect(two.change).toBeLessThan(c.change / 3);
    expect(two.purged).toEqual([0, 0]);
    expect(costOf(once, { ...AMS, enable_prime_tower: '0' })).toMatchObject({
      tower: 0,
      built: [],
    });
  });
});

const change = (z: number, extruder: number): PlateGcode => ({ z, type: 'tool_change', extruder });
const pause = (z: number): PlateGcode => ({ z, type: 'pause', extruder: 1, extra: '' });

describe('events at layers', () => {
  const two = [item(), item({ extruder: '2' })];

  it('come true from the plate up', () => {
    expect(heeded([pause(9), change(3, 2)], [item()], {})).toEqual([change(3, 2), pause(9)]);
  });

  it('are left to the exact engine only where it heeds them', () => {
    expect(obstacle(two, 'tool_change', {})).toBe('several filaments');
    expect(obstacle(two, 'pause', {})).toBe('');
    expect(heeded([pause(9), change(3, 2)], two, {})).toEqual([pause(9)]);
    const inTurn = { print_sequence: 'by object' };
    expect(obstacle([item()], 'pause', inTurn)).toBe('in turn');
    expect(heeded([pause(9), change(3, 2)], [item()], inTurn)).toEqual([]);
  });

  it('leave out a change to the filament that is on anyway', () => {
    expect(tidied([change(5, 1), change(3, 1), change(8, 2), change(9, 2)], [item()])).toEqual([
      change(8, 2),
    ]);
    // When the first of two is gone, the second has nothing left to change.
    expect(tidied([pause(6), change(6, 1)], [item()])).toEqual([pause(6)]);
    expect(tidied([change(6, 1)], [item({ extruder: '2' })])).toEqual([change(6, 1)]);
  });

  it('say which filament a layer has', () => {
    const events = [change(3, 2), pause(4), change(6, 1)];
    expect([2.8, 3, 5.8, 6, 20].map((top) => filamentAt(events, top))).toEqual([0, 2, 2, 1, 1]);
  });
});

describe('the filaments of objects', () => {
  it('come from the object, its parts and the paint on them', () => {
    expect(filamentsIn([item()])).toEqual([1]);
    expect(filamentsIn([item({ extruder: '3' })])).toEqual([3]);
    const parts = [
      part({ settings: { extruder: '2' } }),
      part({ paint: { color: [[0, '0C']] } }),
      part({ type: 'modifier' }),
      part({ type: 'negative_part', settings: { extruder: '9' } }),
    ];
    // “0C” is the third filament.
    expect(filamentsIn([item({ extruder: '4' }, parts)])).toEqual([2, 3, 4]);
  });

  it('also come from settings for some kinds of lines', () => {
    expect(filamentsIn([item()], { outer_wall_filament_id: '2' })).toEqual([1, 2]);
    expect(filamentsIn([item()], { outer_wall_filament_id: '0' })).toEqual([1]);
    expect(
      filamentsIn([item({ outer_wall_filament_id: '3' })], { outer_wall_filament_id: '2' }),
    ).toEqual([1, 3]);
  });
});
