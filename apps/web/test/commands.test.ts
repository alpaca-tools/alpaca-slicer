import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Mat4 } from '@alpaca/formats';
import { beforeEach, describe, expect, it } from 'vitest';
import { addPlate, moveToPlate, removePlate, showPlate } from '../src/commands/objects.ts';
import {
  clearPaint,
  paintedAbove,
  paintObject,
  paintRough,
  paintSeam,
  paintSupports,
  startPainting,
} from '../src/commands/paint.ts';
import { fileName } from '../src/commands/print.ts';
import {
  assignFilament,
  changeSettings,
  savePresetAs,
  setFilament,
} from '../src/commands/settings.ts';
import { wholeLayers } from '../src/engine/layers.ts';
import type { Schema } from '../src/engine/types.ts';
import { addMesh } from '../src/project/meshes.ts';
import { app, emptyProject, itemsOn, set, step } from '../src/project/store.ts';
import type { Item, Part } from '../src/project/types.ts';
import { Catalog } from '../src/settings/catalog.ts';
import { configOf } from '../src/settings/edit.ts';
import { savedPresets } from '../src/settings/saved.ts';

const pub = join(import.meta.dirname, '../public');
const read = (path: string) => JSON.parse(readFileSync(join(pub, path), 'utf8'));
const PLA = 'Bambu PLA Basic @BBL A1';

const ONE: Mat4 = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
/** A cube of 10 mm; facets 0 and 1 are its underside, 2 and 3 the top. */
const cube = addMesh({
  positions: new Float32Array([-5, 5].flatMap((z) => [-5, -5, z, 5, -5, z, 5, 5, z, -5, 5, z])),
  indices: new Uint32Array(
    [
      [0, 2, 1, 0, 3, 2],
      [4, 5, 6, 4, 6, 7],
      [0, 1, 5, 0, 5, 4],
      [1, 2, 6, 1, 6, 5],
      [2, 3, 7, 2, 7, 6],
      [3, 0, 4, 3, 4, 7],
    ].flat(),
  ),
});
const part = (id: string, more: Partial<Part> = {}): Part => ({
  id,
  name: id,
  type: 'part',
  mesh: cube,
  matrix: ONE,
  settings: {},
  paint: {},
  ...more,
});
/** Stands on the plate, in the corner from 100 to 110 mm. */
const item = (id: string, more: Partial<Item> = {}): Item => ({
  id,
  name: id,
  plate: 'p1',
  parts: [part(`${id}1`)],
  position: [105, 105, 5],
  rotation: [0, 0, 0, 1],
  scale: [1, 1, 1],
  settings: {},
  printable: true,
  ...more,
});

/** Written by `npm run engine`. */
describe.skipIf(!existsSync(join(pub, 'engine/schema.json')))('commands', () => {
  const schema: Schema = read('engine/schema.json');
  const catalog = new Catalog(read('presets/bambu.json'), schema);
  const start = (...items: Item[]) =>
    set({
      schema,
      catalog,
      selection: [],
      plate: 'p1',
      past: [],
      future: [],
      project: {
        ...emptyProject(),
        items,
        printer: { preset: 'Bambu Lab A1 0.4 nozzle', changes: {} },
        process: { preset: '0.20mm Standard @BBL A1', changes: {} },
        filaments: ['#FFFFFF', '#FF0000', '#00FF00'].map((color) => ({
          preset: PLA,
          changes: {},
          color,
        })),
      },
    });
  const paintOn = (i = 0, p = 0) => app().project.items[i].parts[p].paint.color;
  beforeEach(() => start(item('cube')));

  describe('marks for supports, the seam and a rough surface', () => {
    const now = (key: string) => {
      const { project } = app();
      return configOf(schema, catalog, project)[key];
    };

    it('switches supports on for the marked places only', async () => {
      const r = await paintSupports({ mark: 'support', facing: 'left' });
      expect(r).toEqual({
        object: 'cube',
        surface: [
          { mark: 'automatic', mm2: 500, share: '83.3 %' },
          { mark: 'support', mm2: 100, share: '16.7 %' },
        ],
        note: 'Supports are printed only where they are marked.',
      });
      expect(app().project.items[0].parts[0].paint.support).toHaveLength(2);
      expect([now('enable_support'), now('support_type')]).toEqual(['1', 'tree(manual)']);
      // All of that was one step.
      expect(step(true)).toBe('Paint supports');
      expect(now('enable_support')).toBe('0');
      expect(app().project.items[0].parts[0].paint.support).toBeUndefined();
    });

    it('leaves supports that are on as they are', async () => {
      await changeSettings({ settings: { enable_support: true, support_type: 'normal(auto)' } });
      const r = await paintSupports({ mark: 'support', facing: 'left' });
      expect(r).not.toHaveProperty('note');
      expect(now('support_type')).toBe('normal(auto)');
    });

    it('says when marks have no effect', async () => {
      const r = await paintSupports({ mark: 'no_support', facing: 'left' });
      expect(r.note).toMatch(/Supports are off/);
      expect(now('enable_support')).toBe('0');
      expect(await paintSupports({ mark: 'automatic' })).toMatchObject({
        surface: [{ mark: 'automatic', share: '100 %' }],
      });
    });

    it('lets walls be rough where they are marked', async () => {
      await changeSettings({ settings: { fuzzy_skin: 'disabled_fuzzy' } });
      await paintRough({ mark: 'rough', from_height: 4, to_height: 6 });
      expect(now('fuzzy_skin')).toBe('none');
      await clearPaint({ what: 'fuzzy_skin' });
      expect(app().project.items[0].parts[0].paint).toEqual({});
    });

    it('keeps each kind of paint to itself', async () => {
      await paintSeam({ mark: 'seam', facing: 'back' });
      await paintObject({ filament: 2, facing: 'back' });
      const { paint } = app().project.items[0].parts[0];
      expect(Object.keys(paint).sort()).toEqual(['color', 'seam']);
      expect(paint.seam).toEqual([
        [8, '4'],
        [9, '4'],
      ]);
      await clearPaint({ what: 'seam' });
      expect(Object.keys(app().project.items[0].parts[0].paint)).toEqual(['color']);
      expect(await clearPaint({ what: 'seam' })).toMatchObject({ cleared: false });
    });

    it('opens the brush with what is most likely wanted', async () => {
      set({ selection: [] });
      await startPainting.support({});
      expect(app()).toMatchObject({ tool: 'paint', selection: ['cube'] });
      expect(app().paint).toMatchObject({ layer: 'support', state: 1 });
      await changeSettings({ settings: { enable_support: true, support_type: 'tree(auto)' } });
      await startPainting.color({});
      set((s) => ({ paint: { ...s.paint, brush: 'height' } }));
      await startPainting.support({});
      expect(app().paint).toMatchObject({ layer: 'support', state: 2, brush: 'circle' });
      expect(app().hidden).toContain('Seam');
      await startPainting.seam({});
      expect(app().hidden).not.toContain('Seam');
    });
  });

  describe('paint_object', () => {
    it('paints what faces a way, in one step that can be undone', async () => {
      const r = await paintObject({ filament: 2, facing: 'up' });
      expect(r).toEqual({
        object: 'cube',
        surface: [
          { filament: 1, mm2: 500, share: '83.3 %' },
          { filament: 2, mm2: 100, share: '16.7 %' },
        ],
      });
      expect(paintOn()).toEqual([
        [2, '8'],
        [3, '8'],
      ]);
      expect(step(true)).toBe('Paint');
      expect(paintOn()).toBeUndefined();
    });

    it('measures heights, boxes and lines on the plate', async () => {
      const share = async (input: Parameters<typeof paintObject>[0]) => {
        start(item('cube'));
        const { surface } = await paintObject(input);
        return surface.find((s) => 'filament' in s && s.filament === 2)?.mm2;
      };
      expect(await share({ filament: 2, from_height: 4, to_height: 6 })).toBeCloseTo(80, -1);
      const box = { min: [100, 100, 9.9], max: [105, 105, 10.1] };
      expect(await share({ filament: 2, box, facing: 'up' })).toBeCloseTo(25, -0.5);
      const line = {
        points: [
          [100, 105, 10],
          [110, 105, 10],
        ],
        width: 2,
      };
      expect(await share({ filament: 2, line, facing: 'up' })).toBeCloseTo(20, -0.5);
      // Up to its edges a side of a cube is one surface.
      expect(await share({ filament: 2, surface_at: [110, 103, 4] })).toBeCloseTo(100, 6);
      expect(await share({ filament: 2, surface_at: [110, 103, 4], edge_angle: 90 })).toBeCloseTo(
        600,
        6,
      );
    });

    it('takes the paint off with 0, and with the filament of the object', async () => {
      await paintObject({ filament: 2 });
      expect(paintOn()).toHaveLength(12);
      await paintObject({ filament: 0, facing: 'up' });
      expect(paintOn()).toHaveLength(10);
      await paintObject({ filament: 1 });
      expect(paintOn()).toBeUndefined();
      const before = app().project;
      expect(await paintObject({ filament: 1 })).toMatchObject({
        note: expect.stringContaining('Nothing changed'),
      });
      expect(app().project).toBe(before);
    });

    it('knows that parts can have filaments of their own', async () => {
      const parts = [part('a'), part('b', { settings: { extruder: '2' } })];
      start(item('two', { parts }));
      await paintObject({ filament: 2, facing: 'up' });
      expect(paintOn(0, 0)).toHaveLength(2);
      expect(paintOn(0, 1)).toBeUndefined();
      await paintObject({ filament: 3, part: 'b' });
      expect(paintOn(0, 0)).toHaveLength(2);
      expect(paintOn(0, 1)).toHaveLength(12);
      await clearPaint({});
      expect([paintOn(0, 0), paintOn(0, 1)]).toEqual([undefined, undefined]);
    });

    it('says what is wrong', async () => {
      await expect(paintObject({ filament: 4 })).rejects.toThrow('The last filament is number 3');
      await expect(paintObject({ filament: 2, part: 'x' })).rejects.toThrow('has no part “x”');
      await expect(paintObject({ filament: 2, colour: 'red' } as never)).rejects.toThrow('colour');
      start(item('a'), item('b'));
      await expect(paintObject({ filament: 2 })).rejects.toThrow('Say which object');
    });
  });

  it('paints everything above a height', () => {
    const above = paintedAbove(app().project.items[0], 5, 2);
    const facets = above.parts[0].paint.color!.map(([facet]) => facet);
    expect(facets).toEqual([2, 3, 4, 5, 6, 7, 8, 9, 10, 11]);
    expect(paintedAbove(above, 0, 1).parts[0].paint).toEqual({});
  });

  it('finds the layers next to a stretch of height', () => {
    const at = (from: number, to: number) => {
      const { low, high } = wholeLayers(app().project.items[0], from, to);
      return [low, high].map((z) => Number(z.toFixed(4)));
    };
    expect(at(1.02, 1.45)).toEqual([1, 1.4]);
    expect(at(0.01, 0.02)).toEqual([0, 0.2]);
    expect(at(2, 2)).toEqual([2, 2.2]);
  });

  describe('assign_filament', () => {
    it('gives one to objects, and their parts follow', async () => {
      const parts = [part('a', { settings: { extruder: '3' } }), part('b')];
      start(item('one', { parts }), item('two'), item('three'));
      expect(await assignFilament({ objects: ['one', 'two'], filament: 2 })).toEqual({
        objects: ['one', 'two'],
        filament: 2,
        color: '#FF0000',
      });
      const { items } = app().project;
      expect(items.map((i) => i.settings.extruder)).toEqual(['2', '2', undefined]);
      expect(items[0].parts.map((p) => p.settings)).toEqual([{}, {}]);
    });

    it('gives one to a single part', async () => {
      start(item('one', { parts: [part('a'), part('b')] }));
      await assignFilament({ part: 'b', filament: 3 });
      const [one] = app().project.items;
      expect(one.settings).toEqual({});
      expect(one.parts.map((p) => p.settings.extruder)).toEqual([undefined, '3']);
      await expect(assignFilament({ part: 'c', filament: 3 })).rejects.toThrow('has no part c');
      await expect(assignFilament({ filament: 4 })).rejects.toThrow(
        'The last filament is number 3',
      );
    });
  });

  describe('plates', () => {
    const ids = () => app().project.plates.map((p) => p.id);
    const onThem = () => ids().map((id) => itemsOn(app().project, id).map((i) => i.id));

    it('take objects, and a new one is added for them', async () => {
      start(item('a'), item('b', { position: [125, 105, 5] }));
      await moveToPlate({ objects: ['b'], number: 2 });
      expect(onThem()).toEqual([['a'], ['b']]);
      expect(app()).toMatchObject({ plate: ids()[1], selection: ['b'] });
      await moveToPlate({ objects: ['a'], number: 2 });
      expect(onThem()).toEqual([[], ['a', 'b']]);
      const [a, b] = app().project.items.map((i) => i.position);
      expect(Math.hypot(a[0] - b[0], a[1] - b[1])).toBeGreaterThan(10);
      await expect(moveToPlate({ objects: ['a'], number: 4 })).rejects.toThrow('are 2 plates');
    });

    it('leave another one in view when they go, the one that takes their place', async () => {
      for (let n = 0; n < 3; n++) await addPlate({});
      const [first, second, third, last] = ids();
      expect(app().plate).toBe(last);
      await showPlate({ number: 2 });
      await removePlate({ number: 2 });
      expect(app().plate).toBe(third);
      // That one stays in view when others go.
      await removePlate({ number: 3 });
      expect([ids(), app().plate]).toEqual([[first, third], third]);
      await removePlate({ number: 2 });
      expect(app().plate).toBe(first);
      await expect(removePlate({ number: 1 })).rejects.toThrow('can’t be removed');
      for (let n = 0; n < 3; n++) step(true);
      expect([ids(), onThem()[0]]).toEqual([[first, second, third, last], ['cube']]);
    });
  });

  it('save_preset keeps what the user has saved from agents', async () => {
    const save = (more: object) => savePresetAs({ kind: 'quality', name: 'Mine' }, more);
    const kept = () => savedPresets('process').map((p) => p.changes.wall_loops);
    await changeSettings({ settings: { wall_loops: 4 } });
    await save({});
    await changeSettings({ settings: { wall_loops: 5 } });
    await expect(save({ byAgent: true })).rejects.toThrow('has a preset “Mine” already');
    expect(kept()).toEqual(['4']);
    await save({});
    expect(kept()).toEqual(['5']);
  });

  it('gives files a name that every disk takes', () => {
    const name = (wanted: string) => fileName('gcode.3mf', 1, wanted);
    expect(name('Hook: left/right.stl')).toBe('Hook- left-right.gcode.3mf');
    expect(name('.hidden')).toBe('hidden.gcode.3mf');
    expect(name('a'.repeat(200))).toBe(`${'a'.repeat(80)}.gcode.3mf`);
    // Never half a letter, and not too long for a disk that counts in bytes.
    expect(name('🦙'.repeat(60))).toBe(`${'🦙'.repeat(40)}.gcode.3mf`);
    expect(name('a\ud83e')).toBe('a\ufffd.gcode.3mf');
    app().project.name = '///';
    expect(name('')).toBe('-.gcode.3mf');
  });

  it('set_filament adds one, and changes the material or the colour', async () => {
    await expect(setFilament({ number: 5 })).rejects.toThrow('Add number 4 first');
    await setFilament({ number: 4, preset: 'Bambu PETG HF', color: '#123456' });
    const { filaments } = app().project;
    expect(filaments).toHaveLength(4);
    expect(filaments[3]).toMatchObject({ preset: 'Bambu PETG HF @BBL A1', color: '#123456' });
    await setFilament({ number: 4, color: '#654321' });
    expect(app().project.filaments[3]).toMatchObject({
      preset: 'Bambu PETG HF @BBL A1',
      color: '#654321',
    });
  });
});
