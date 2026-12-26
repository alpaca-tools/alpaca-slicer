import { readFileSync } from 'node:fs';
import type { Spool } from '@alpaca/local/types';
import { describe, expect, it } from 'vitest';
import { difference, obstacle, presetFor, spoolsFor } from '../src/local/fit.ts';
import { Catalog } from '../src/settings/catalog.ts';

const read = (path: string) =>
  JSON.parse(readFileSync(new URL(`../public/${path}`, import.meta.url), 'utf8'));
const catalog = new Catalog(read('presets/bambu.json'), read('engine/schema.json'));
const A1 = 'Bambu Lab A1 0.4 nozzle';

const spool = (slot: number, color?: string, more: Partial<Spool> = {}): Spool => ({
  slot,
  place: `slot ${slot + 1}`,
  type: 'PLA',
  id: 'GFA00',
  color,
  ...more,
});
const need = (color: string, more = {}) => ({ slot: 0, type: 'PLA', id: 'GFA00', color, ...more });

describe('whether a printer can take a plate', () => {
  const plate = { id: A1, model: 'Bambu Lab A1', nozzle: '0.4' };
  const p = { name: 'a1', model: 'Bambu Lab A1', takes_jobs: false };

  it('needs the model and the nozzle that it was sliced for', () => {
    expect(obstacle(p, null, plate)).toBeNull();
    expect(obstacle({ ...p, model: 'Bambu Lab A1 mini' }, null, plate)).toBe('sliced for the A1');
    expect(obstacle({ ...p, nozzle_mm: 0.6 }, null, plate)).toBe('0.6 mm nozzle, sliced for 0.4');
    // What the printer says counts more than what was written down once.
    const now = { state: 'ready' as const, nozzle_mm: 0.4, spools: [] };
    expect(obstacle({ ...p, nozzle_mm: 0.6 }, now, plate)).toBeNull();
    // A list that doesn't name the model leaves that to the user.
    expect(obstacle({ ...p, model: '' }, null, plate)).toBeNull();
  });

  it('needs a printer that is free', () => {
    const state = (state: 'printing' | 'paused' | 'unknown') =>
      obstacle(p, { state, percent: 35, spools: [] }, plate);
    expect(state('printing')).toBe('printing, 35 % done');
    expect(state('paused')).toBe('a print is paused');
    expect(state('unknown')).toBeNull();
  });
});

describe('which spool prints what', () => {
  const slots = (needs: ReturnType<typeof need>[], spools: Spool[]) =>
    spoolsFor(needs, spools).map((s) => s?.slot ?? null);

  it('goes by colour, and by the look of it', () => {
    expect(difference('#FFFFFF', '#000000')).toBeGreaterThan(760);
    expect(difference('#101010', '#000000')).toBeLessThan(difference('#101010', '#FEC600'));
    const loaded = [spool(0, '#FEC600'), spool(1, '#000000'), spool(3, '#FFFFFF')];
    expect(slots([need('#111111'), need('#FFD000')], loaded)).toEqual([1, 0]);
    // The better match goes first, whichever comes first in the project.
    expect(slots([need('#333333'), need('#000000')], loaded)).toEqual([0, 1]);
  });

  it('never takes another material, and no spool twice', () => {
    const loaded = [
      spool(0, '#FFFFFF', { type: 'PETG' }),
      spool(1, '#FF0000'),
      spool(2, undefined, { type: 'PLA-S', id: 'GFS05' }),
    ];
    expect(slots([need('#FFFFFF')], loaded)).toEqual([1]);
    expect(slots([need('#FFFFFF', { type: 'PLA-S' })], loaded)).toEqual([2]);
    expect(slots([need('#FF0000'), need('#FF0000')], loaded)).toEqual([1, null]);
    expect(slots([need('#FFFFFF')], [])).toEqual([null]);
  });

  it('prefers the very product when colours are close', () => {
    const loaded = [spool(0, '#FFFFFF', { id: 'GFA19' }), spool(1, '#FAFAFA')];
    expect(slots([need('#FFFFFF')], loaded)).toEqual([1]);
    expect(slots([need('#FFFFFF', { id: 'GFA19' })], loaded)).toEqual([0]);
  });
});

describe('the preset for a loaded spool', () => {
  it.each([
    [{ id: 'GFA00' }, 'Bambu PLA Basic @BBL A1'],
    [{ id: 'GFS05', type: 'PLA-S' }, 'Bambu Support For PLA/PETG @BBL A1'],
    [{ id: 'GFL99' }, 'Generic PLA @BBL A1'],
    // A spool that someone else made, with a number of its own.
    [{ id: 'P1234567' }, 'Generic PLA @BBL A1'],
    [{ id: undefined, type: 'PETG' }, 'Generic PETG @BBL A1'],
    [{ id: undefined, type: 'UNOBTAINIUM' }, null],
  ])('%o', (more, preset) => {
    expect(presetFor(catalog, A1, spool(0, '#FFFFFF', more))).toBe(preset);
  });
});
