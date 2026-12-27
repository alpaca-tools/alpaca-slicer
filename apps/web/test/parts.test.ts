import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { boxOf, IDENTITY, invert, multiply } from '@alpaca/formats';
import { beforeEach, describe, expect, it } from 'vitest';
import { splitObject } from '../src/commands/objects.ts';
import {
  addPart,
  changePart,
  copyPart,
  deletePart,
  mergeObjects,
  placePart,
} from '../src/commands/parts.ts';
import { changeSettings, findSettings, resetSettings } from '../src/commands/settings.ts';
import { describeItem } from '../src/commands/shared.ts';
import { moveSpot, strengthen, strengthenAt } from '../src/commands/strengthen.ts';
import type { Schema } from '../src/engine/types.ts';
import { frameOf } from '../src/project/frame.ts';
import { holeAt } from '../src/project/holes.ts';
import {
  addMesh,
  areaOnBed,
  axisAngle,
  dropped,
  getMesh,
  itemBox,
  matrixOf,
  partOnPlate,
} from '../src/project/meshes.ts';
import { SHAPES, shapeMesh, shapeOf } from '../src/project/shapes.ts';
import { halfway, isFull, isSpot, middleBelow, placeOn, spotAt } from '../src/project/spots.ts';
import { app, emptyProject, set, step } from '../src/project/store.ts';
import type { Item, Part } from '../src/project/types.ts';
import { Catalog } from '../src/settings/catalog.ts';
import { bored, itemOf, round, square } from './bodies.ts';

const pub = join(import.meta.dirname, '../public');
const read = (path: string) => JSON.parse(readFileSync(join(pub, path), 'utf8'));

const body = addMesh(shapeMesh('box', [30, 20, 12]));
const part = (id: string, more: Partial<Part> = {}): Part => ({
  id,
  name: id,
  type: 'part',
  mesh: body,
  matrix: IDENTITY,
  settings: {},
  paint: {},
  ...more,
});
/** 30 × 20 × 12 mm around x = 100, y = 100, on the plate. */
const item = (id: string, more: Partial<Item> = {}): Item => ({
  id,
  name: id,
  plate: 'p1',
  parts: [part(`${id}1`)],
  position: [100, 100, 6],
  rotation: [0, 0, 0, 1],
  scale: [1, 1, 1],
  settings: {},
  printable: true,
  ...more,
});
const near = (a: ArrayLike<number>, b: number[]) => {
  expect(a).toHaveLength(b.length);
  b.forEach((v, i) => {
    expect(a[i]).toBeCloseTo(v, 4);
  });
};

describe('placements', () => {
  it('can be undone', () => {
    const m = matrixOf([3, -4, 5], axisAngle([1, 2, 3], 40), [2, -1.5, 0.5]);
    near(multiply(m, invert(m)), IDENTITY);
    near(multiply(invert(m), m), IDENTITY);
    expect(() => invert(matrixOf([0, 0, 0], [0, 0, 0, 1], [1, 0, 1]))).toThrow('flat');
  });

  it('know how much of an object lies flat on the bed', () => {
    expect(areaOnBed(item('a'))).toBeCloseTo(600, 3);
    // Marks don't count, and neither does what is higher up.
    const mark = part('mark', { type: 'modifier' });
    const above = part('above', { matrix: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 12, 1] });
    expect(areaOnBed(item('a', { parts: [part('a1'), mark, above] }))).toBeCloseTo(600, 3);
    const large = item('a', { scale: [2, 1, 1], rotation: axisAngle([0, 0, 1], 30) });
    expect(areaOnBed(large)).toBeCloseTo(1200, 3);
    expect(areaOnBed(item('a', { position: [100, 100, 9] }))).toBe(0);
    const onItsEdge = dropped(item('a', { rotation: axisAngle([0, 1, 0], 45) }));
    expect(areaOnBed(onItsEdge)).toBe(0);
  });

  it.each(SHAPES)('recognises a %s', (shape) => {
    expect(shapeOf(shapeMesh(shape, [10, 20, 30]))).toBe(shape);
    expect(shapeOf(shapeMesh(shape, [70, 70, 3]))).toBe(shape);
  });

  it('takes nothing else for a simple body', () => {
    const { positions, indices } = shapeMesh('box', [10, 10, 10]);
    expect(shapeOf({ positions: positions.with(0, -3), indices })).toBeNull();
    const cup = shapeMesh('cylinder', [10, 10, 10]);
    expect(shapeOf({ ...cup, indices: cup.indices.slice(3) })).toBeNull();
  });
});

/** Written by `npm run engine`. */
describe.skipIf(!existsSync(join(pub, 'engine/schema.json')))('parts', () => {
  const schema: Schema = read('engine/schema.json');
  const catalog = new Catalog(read('presets/bambu.json'), schema);
  const start = (...items: Item[]) =>
    set({
      schema,
      catalog,
      selection: [],
      part: null,
      plate: 'p1',
      past: [],
      future: [],
      project: {
        ...emptyProject(),
        items,
        printer: { preset: 'Bambu Lab A1 0.4 nozzle', changes: {} },
        process: { preset: '0.20mm Standard @BBL A1', changes: {} },
        filaments: ['#FFFFFF', '#FF0000'].map((color) => ({
          preset: 'Bambu PLA Basic @BBL A1',
          changes: {},
          color,
        })),
      },
    });
  const now = (i = 0) => app().project.items[i];
  const last = () => now().parts.at(-1)!;
  /** The space a part takes up on the plate. */
  const space = (p: Part) => boxOf(getMesh(p.mesh), partOnPlate(now(), p));
  beforeEach(() => start(item('body')));

  it('puts an area where it is told to, in one step', async () => {
    const r = await addPart({
      type: 'modifier',
      size_mm: [10, 8, 6],
      center_mm: [95, 104, 3],
      settings: { sparse_infill_density: 80, wall_loops: 4 },
      filament: 2,
    });
    expect(r).toEqual({
      object: 'body',
      part: {
        id: last().id,
        name: 'Area',
        type: 'modifier',
        shape: 'box',
        size_mm: [10, 8, 6],
        center_mm: [95, 104, 3],
        filament: 2,
        settings: { sparse_infill_density: '80%', wall_loops: '4' },
      },
    });
    near(space(last()).min, [90, 100, 0]);
    near(space(last()).max, [100, 108, 6]);
    expect(app()).toMatchObject({ selection: ['body'], part: last().id });
    // The object stays where it is, whatever sticks out of it.
    near(itemBox(now()).min, [85, 90, 0]);
    expect(step(true)).toBe('Add area');
    expect(now().parts).toHaveLength(1);
  });

  it('has useful defaults for each kind', async () => {
    const add = async (type: 'modifier' | 'negative' | 'support_blocker' | 'support_enforcer') =>
      (await addPart({ type })).part;
    expect(await add('modifier')).toMatchObject({ size_mm: [32, 22, 4], center_mm: [100, 100, 6] });
    expect(await add('negative')).toMatchObject({ name: 'Hole', shape: 'cylinder' });
    expect(await add('support_blocker')).toMatchObject({
      name: 'No supports',
      size_mm: [15, 10, 6],
    });
    expect(await add('support_enforcer')).toMatchObject({ name: 'Supports' });
    expect(await add('modifier')).toMatchObject({ name: 'Area 2' });
  });

  it('works the same on an object that is turned, mirrored and stretched', async () => {
    start(
      item('body', {
        rotation: axisAngle([1, 0, 0], 90),
        scale: [-2, 1, 1.5],
        position: [100, 100, 10],
      }),
    );
    const { part: made } = await addPart({
      type: 'negative',
      shape: 'box',
      size_mm: [10, 8, 6],
      center_mm: [95, 104, 3],
    });
    expect(made).toMatchObject({ size_mm: [10, 8, 6], center_mm: [95, 104, 3] });
    near(space(last()).min, [90, 100, 0]);
    await changePart({ part: 'Hole', by_mm: [1, 2, 3], size_mm: [10, 8, 12] });
    near(space(last()).min, [91, 102, 0]);
    near(space(last()).max, [101, 110, 12]);
  });

  it('turns, resizes and reshapes a part around its middle', async () => {
    await addPart({ type: 'modifier', size_mm: [10, 8, 6], center_mm: [95, 104, 5] });
    await changePart({ part: 'Area', rotate: { axis: 'z', degrees: 90 } });
    near(space(last()).min, [91, 99, 2]);
    // Sizes go by the axes of the bed, whichever side of the part that is now.
    near(frameOf(now(), last()).size, [8, 10, 6]);
    const r = await changePart({ part: 'Area', size_mm: [20, 10, 6], shape: 'cylinder' });
    expect(r.part).toMatchObject({ shape: 'cylinder', size_mm: [20, 10, 6] });
    near(frameOf(now(), last()).center, [95, 104, 5]);
    const angled = await changePart({ part: 'Area', rotate: { axis: 'z', degrees: 30 } });
    expect(angled.part.size_mm).toEqual([20, 10, 6]);
  });

  it('makes a part another kind, but keeps something to print', async () => {
    await addPart({ type: 'modifier', settings: { wall_loops: 4 } });
    const { part: hole } = await changePart({ part: 'Area', type: 'negative' });
    expect(hole).toMatchObject({ name: 'Hole', type: 'negative' });
    expect(hole).not.toHaveProperty('settings');
    await expect(changePart({ part: 'body1', type: 'negative' })).rejects.toThrow('at least one');
    await expect(deletePart({ part: 'body1' })).rejects.toThrow('at least one');
    expect(await deletePart({ part: 'hole' })).toEqual({ object: 'body', deleted: 'Hole' });
    expect(app().part).toBeNull();
    await expect(deletePart({ part: 'Hole' })).rejects.toThrow('has no part “Hole”');
  });

  it('keeps the object on the bed and its origin in the middle when it grows', async () => {
    await addPart({ type: 'part', size_mm: [10, 10, 10], center_mm: [120, 100, 0] });
    near(itemBox(now()).min, [85, 90, 0]);
    near(itemBox(now()).max, [125, 110, 17]);
    near(now().position, [105, 100, 8.5]);
  });

  it('counts the steps of a drag as one', async () => {
    await addPart({ type: 'modifier', size_mm: [10, 10, 10], center_mm: [100, 100, 5] });
    const id = last().id;
    for (const x of [101, 104, 109])
      await placePart({ object: 'body', part: id, center: [x, 100, 5], merge: 'drag 1' });
    near(frameOf(now(), last()).center, [109, 100, 5]);
    expect(step(true)).toBe('Move part');
    near(frameOf(now(), last()).center, [100, 100, 5]);
  });

  it('switches supports on where they are wanted, and says when they are off', async () => {
    const off = await addPart({ type: 'support_blocker' });
    expect(off.note).toContain('Supports are off');
    const on = await addPart({ type: 'support_enforcer' });
    expect(on.note).toBe('Supports are printed only where they are marked.');
    expect(app().project.process.changes).toEqual({
      enable_support: '1',
      support_type: 'tree(manual)',
    });
    // One step takes both back.
    expect(step(true)).toBe('Add supports');
    expect(app().project.process.changes).toEqual({});
  });

  it('copies the chosen part beside itself', async () => {
    await addPart({ type: 'negative', size_mm: [5, 5, 20], center_mm: [90, 100, 6] });
    await copyPart({});
    expect(last()).toMatchObject({ name: 'Hole 2', type: 'negative' });
    near(frameOf(now(), last()).center, [97, 100, 6]);
    // There is no room to the right any more.
    await changePart({ part: 'Hole 2', center_mm: [113, 100, 6] });
    await copyPart({});
    near(frameOf(now(), last()).center, [106, 100, 6]);
    expect(app().part).toBe(last().id);
    await deletePart({});
    expect(now().parts.map((p) => p.name)).toEqual(['body1', 'Hole', 'Hole 2']);
    await expect(deletePart({})).rejects.toThrow('Say which part');
  });

  describe('that are set up in a body', () => {
    /** Where a point of the body, as shares of its size, is on the plate. */
    const inBody = (of: Part, x: number, y: number, z: number) => {
      const { min, max } = space(of);
      return [x, y, z].map((v, i) => min[i] + v * (max[i] - min[i]));
    };
    const named = (name: string) => now().parts.find((p) => p.name === name)!;
    const middle = (name: string) => frameOf(now(), named(name)).center;

    it('go where it goes, and change their size with it', async () => {
      await strengthen({ center_mm: [94, 95, 9], size_mm: 5 });
      await addPart({ type: 'negative', size_mm: [4, 4, 20], center_mm: [106, 100, 6] });
      const [body] = now().parts;
      const r = await changePart({ part: body.id, by_mm: [20, -10, 0] });
      expect(r.went_along).toEqual(['Strong spot 1', 'Hole']);
      near(middle('Strong spot 1'), [114, 85, 9]);
      near(middle('Hole'), [126, 90, 6]);
      // As with the handles in the view, and as with the fields in the toolbar.
      await placePart({ object: 'body', part: body.id, size: [60, 20, 24] });
      const large = now().parts[0];
      near(space(large).min, [90, 80, 0]);
      near(middle('Strong spot 1'), inBody(large, 0.3, 0.25, 0.75));
      near(frameOf(now(), named('Strong spot 1')).size, [10, 5, 10]);
      near(middle('Hole'), inBody(large, 0.7, 0.5, 0.5));
      await placePart({ object: 'body', part: body.id, turn: axisAngle([0, 0, 1], 90) });
      near(middle('Hole'), inBody(now().parts[0], 0.5, 0.7, 0.5));
      expect(isSpot(named('Strong spot 1'))).toBe(true);
    });

    it('stay when they are what is moved, or when it only gets a name', async () => {
      await strengthen({ center_mm: [94, 95, 9], size_mm: 5 });
      await addPart({ type: 'negative', size_mm: [4, 4, 20], center_mm: [106, 100, 6] });
      const [body, spot] = now().parts;
      expect(await changePart({ part: 'Hole', by_mm: [-2, 0, 0] })).not.toHaveProperty(
        'went_along',
      );
      expect(now().parts.slice(0, 2)).toEqual([body, spot]);
      await changePart({ part: body.id, name: 'Lid' });
      expect(now().parts[0]).toEqual({ ...body, name: 'Lid' });
      expect(now().parts[1]).toEqual(spot);
    });

    it('are those with their middle in it when there are several bodies', async () => {
      // 30 mm wide from 85 to 115, and beside it another from 125 to 155.
      const beside = part('beside', { matrix: matrixOf([40, 0, 0], [0, 0, 0, 1], [1, 1, 1]) });
      start(item('body', { parts: [part('left'), beside] }));
      const size_mm: [number, number, number] = [6, 6, 6];
      for (const [name, x, z] of [
        ['in left', 100, 6],
        ['in beside', 140, 6],
        ['over beside', 135, 16],
        ['into both', 118, 6],
      ] as const)
        await addPart({
          type: 'modifier',
          name,
          center_mm: [x, 100, z],
          size_mm: name === 'into both' ? [20, 6, 6] : size_mm,
        });
      const r = await changePart({ part: 'beside', by_mm: [0, 30, 0] });
      expect(r.went_along).toEqual(['in beside', 'over beside']);
      near(middle('in left'), [100, 100, 6]);
      near(middle('into both'), [118, 100, 6]);
      near(middle('over beside'), [135, 130, 16]);
    });

    it('are copied with it', async () => {
      await strengthen({ center_mm: [94, 95, 9], size_mm: 5 });
      await addPart({ type: 'negative', size_mm: [4, 4, 20], center_mm: [106, 100, 6] });
      set({ part: now().parts[0].id, selection: ['body'] });
      await copyPart({});
      expect(now().parts.map((p) => p.name)).toEqual([
        'body1',
        'Strong spot 1',
        'Hole',
        'body1 2',
        'Strong spot 2',
        'Hole 2',
      ]);
      expect(app().part).toBe(now().parts[3].id);
      expect(new Set(now().parts.map((p) => p.id)).size).toBe(6);
      near(middle('Hole 2'), [106 - 32, 100, 6]);
      near(middle('Hole'), [106, 100, 6]);
    });
  });

  it('gives each piece the areas that lie in it when an object is split', async () => {
    start(
      item('two', {
        parts: [
          part('left'),
          part('right', { matrix: matrixOf([50, 0, 0], [0, 0, 0, 1], [1, 1, 1]) }),
        ],
      }),
    );
    await addPart({ type: 'negative', size_mm: [5, 5, 20], center_mm: [150, 100, 6] });
    await addPart({ type: 'modifier', size_mm: [100, 40, 4], center_mm: [125, 100, 2] });
    await splitObject({ objects: ['two'] });
    expect(app().project.items.map((i) => [i.name, ...i.parts.map((p) => p.name)])).toEqual([
      ['left', 'left', 'Area'],
      ['right', 'right', 'Hole', 'Area'],
    ]);
    near(space(now().parts[1]).min, [75, 80, 0]);
    near(itemBox(now(1)).min, [135, 90, 0]);
  });

  it('merges objects without moving anything', async () => {
    start(
      item('a', { settings: { wall_loops: '3', layer_height: '0.1' } }),
      item('b', {
        position: [160, 120, 10],
        rotation: axisAngle([1, 0, 0], 90),
        settings: { wall_loops: '5', extruder: '2', layer_height: '0.3' },
      }),
    );
    const was = app().project.items.map(itemBox);
    const r = await mergeObjects({ objects: ['a', 'b'], name: 'both' });
    expect(app().project.items).toHaveLength(1);
    expect(r).toMatchObject({ name: 'both', filaments: [1, 2] });
    // What only a whole object can have comes from the first one.
    expect(now().settings).toEqual({ wall_loops: '3', layer_height: '0.1' });
    expect(now().parts.map((p) => [p.name, p.settings])).toEqual([
      ['a', { extruder: '1' }],
      ['b', { wall_loops: '5', extruder: '2' }],
    ]);
    now().parts.forEach((p, i) => {
      near(space(p).min, was[i].min);
      near(space(p).max, was[i].max);
    });
    await expect(mergeObjects({})).rejects.toThrow('at least two');
  });

  describe('settings of their own', () => {
    it('go to objects and parts, as far as the engine allows it', async () => {
      await addPart({ type: 'modifier' });
      await changeSettings({ settings: { layer_height: 0.12, wall_loops: 3 }, object: 'body' });
      expect(now().settings).toEqual({ layer_height: '0.12', wall_loops: '3' });
      const r = await changeSettings({
        settings: { wall_loops: 6 },
        object: 'body',
        part: 'Area',
      });
      expect(r.changed).toEqual([{ key: 'wall_loops', name: 'Wall loops', from: '3', to: '6' }]);
      expect(last().settings).toEqual({ wall_loops: '6' });
      const wrong = (settings: Record<string, number>, part?: string) =>
        expect(changeSettings({ settings, object: 'body', part })).rejects;
      await wrong({ skirt_loops: 2 }).toThrow('applies to the whole print');
      await wrong({ layer_height: 0.1 }, 'Area').toThrow('applies to a whole object');
      await changePart({ part: 'Area', type: 'support_blocker' });
      await wrong({ wall_loops: 2 }, 'No supports').toThrow('is not printed');
      await expect(changeSettings({ settings: { wall_loops: 2 }, part: 'x' })).rejects.toThrow(
        'Say which object',
      );
    });

    it('go back to those of the print, but the filament stays', async () => {
      start(item('body', { settings: { extruder: '2', wall_loops: '4' } }));
      await resetSettings({ object: 'body' });
      expect(now().settings).toEqual({ extruder: '2' });
    });

    it('are judged by what holds there', async () => {
      // Supports are off for the print, but on for this object.
      const quiet = await changeSettings({
        settings: { enable_support: true, support_threshold_angle: 40 },
        object: 'body',
      });
      expect(quiet).not.toHaveProperty('note');
      expect(await changeSettings({ settings: { support_threshold_angle: 40 } })).toMatchObject({
        note: expect.stringContaining('support_threshold_angle has no effect'),
      });
    });

    it('are announced by the search', async () => {
      const own = async (query: string) =>
        (await findSettings({ query, limit: 1 })).settings[0].own_value_for;
      expect(await own('wall_loops')).toBe('objects and parts');
      expect(await own('layer_height')).toBe('objects');
      expect(await own('skirt_loops')).toBe('none');
      expect(await own('nozzle_temperature')).toBe('none');
    });
  });

  describe('strong spots', () => {
    const names = () => now().parts.map((p) => p.name);

    it('are balls that are filled, and have a number each', async () => {
      const { part: first } = await strengthen({ center_mm: [115, 100, 6] });
      expect(first).toMatchObject({
        name: 'Strong spot 1',
        type: 'modifier',
        shape: 'sphere',
        size_mm: [10, 10, 10],
        center_mm: [115, 100, 6],
        settings: { sparse_infill_density: '100%' },
      });
      expect(app()).toMatchObject({ tool: 'strengthen', selection: ['body'], part: first.id });
      await strengthen({ center_mm: [85, 100, 6], size_mm: 14, infill_percent: 50 });
      // One like the last, and the number of the one that is gone.
      await deletePart({ part: 'Strong spot 1' });
      const { part: next } = await strengthen({ center_mm: [100, 90, 6] });
      expect(next).toMatchObject({
        size_mm: [14, 14, 14],
        settings: { sparse_infill_density: '50%' },
      });
      expect(names()).toEqual(['body1', 'Strong spot 2', 'Strong spot 1']);
      expect(step(true)).toBe('Strengthen a spot');
      expect(names()).toEqual(['body1', 'Strong spot 2']);
    });

    it('are changed one by one', async () => {
      await strengthen({ center_mm: [115, 100, 6] });
      await strengthen({ center_mm: [85, 100, 6] });
      const other = last();
      const { part: made } = await strengthen({ existing_spot: 'Strong spot 1', size_mm: 20 });
      expect(made).toMatchObject({ size_mm: [20, 20, 20], center_mm: [115, 100, 6] });
      await strengthen({ existing_spot: made.id, center_mm: [110, 100, 6], infill_percent: 60 });
      expect(describeItem(now()).parts![1]).toMatchObject({
        name: 'Strong spot 1',
        size_mm: [20, 20, 20],
        center_mm: [110, 100, 6],
        settings: { sparse_infill_density: '60%' },
      });
      expect(last()).toBe(other);
      await copyPart({});
      expect(last().name).toBe('Strong spot 3');
    });

    it('have to touch the object', async () => {
      await expect(strengthen({})).rejects.toThrow('center_mm');
      const beside = strengthen({ center_mm: [135, 100, 6], size_mm: 10 });
      await expect(beside).rejects.toThrow('20 mm away from [135, 100, 6]');
      await expect(beside).rejects.toThrow('from [85, 90, 0] to [115, 110, 12]');
      await strengthen({ center_mm: [119, 100, 6], size_mm: 10 });
      await expect(strengthen({ existing_spot: 'body1' })).rejects.toThrow('no strong spot');
    });

    it('go around a hole that someone points into', async () => {
      const plate = bored(square(40), 8, [
        [8, round(10)],
        [0, round(10)],
      ]);
      start(itemOf(plate, { position: [100, 100, 0] }));
      const down = (x: number, y: number) =>
        holeAt(now(), { from: [x, y, 99], way: [0, 0, -1], far: Infinity }, 40)!;
      const spot = () => describeItem(now()).parts![1];
      strengthenAt(now(), down(102, 99));
      await expect.poll(spot).toMatchObject({ size_mm: [20, 20, 20], center_mm: [100, 100, 4] });
      expect(spot().settings).toEqual({ sparse_infill_density: '100%' });

      // Dragged there it keeps its size.
      await strengthen({ existing_spot: spot().id, center_mm: [115, 100, 4], size_mm: 16 });
      moveSpot(now(), last(), down(98, 101), 'drag');
      await expect.poll(spot).toMatchObject({ size_mm: [16, 16, 16], center_mm: [100, 100, 4] });
      await expect(strengthen({ existing_spot: spot().id, size_mm: 9 })).rejects.toThrow(
        'Nothing of “body” is in there: it is 5 mm away from [100, 100, 4].',
      );
    });

    it('are no other areas', async () => {
      const like = async (settings: Record<string, number>) => {
        await addPart({ type: 'modifier', settings });
        return isSpot(last());
      };
      expect(await like({ sparse_infill_density: 80 })).toBe(true);
      expect(await like({ sparse_infill_density: 5 })).toBe(false);
      expect(await like({ sparse_infill_density: 80, wall_loops: 4 })).toBe(false);
      expect(await like({})).toBe(false);
    });

    it('lie a little below the surface, but in the middle of what is thin', () => {
      near(middleBelow(placeOn(now(), [115, 100, 6], [1, 0, 0]), 8), [113, 100, 6]);
      near(middleBelow(placeOn(now(), [100, 100, 12], [0, 0, 1]), 40), [100, 100, 6]);
      start(item('body', { scale: [0.1, 1, 1] }));
      near(middleBelow(placeOn(now(), [101.5, 100, 6], [1, 0, 0]), 12), [100, 100, 6]);
    });

    it('are found where they show', async () => {
      await strengthen({ center_mm: [100, 100, 12], size_mm: 12 });
      await strengthen({ center_mm: [108, 100, 12], size_mm: 12 });
      const at = (x: number) => spotAt(now(), [x, 100, 12])?.name;
      expect([93, 95, 103, 105, 113, 115].map(at)).toEqual([
        undefined,
        'Strong spot 1',
        'Strong spot 1',
        'Strong spot 2',
        'Strong spot 2',
        undefined,
      ]);
    });

    it('know where there is nothing to fill', () => {
      const config = {
        nozzle_diameter: ['0.4'],
        layer_height: '0.2',
        wall_loops: '2',
        top_shell_layers: '5',
        top_shell_thickness: '1',
        bottom_shell_layers: '3',
        bottom_shell_thickness: '0',
        sparse_infill_density: '15%',
      };
      // Two walls on either side, and closed layers above and below.
      expect(isFull(1.6, [1, 0, 0], config)).toBe(true);
      expect(isFull(3, [0, 1, 0], config)).toBe(false);
      expect(isFull(1.5, [0, 0, 1], config)).toBe(true);
      expect(isFull(3, [0, 0, -1], config)).toBe(false);
      expect(isFull(30, [0, 0, 1], { ...config, sparse_infill_density: '100%' })).toBe(true);
    });

    it('can be filled halfway', () => {
      expect([0, 10, 15, 25, 60, 100].map(halfway)).toEqual([40, 45, 50, 55, 75, 100]);
    });
  });

  it('describes parts with their place', async () => {
    await addPart({ type: 'support_enforcer', size_mm: [4, 5, 6], center_mm: [90, 95, 3] });
    const parts = describeItem(now()).parts!;
    expect(parts[0]).toEqual({
      id: 'body1',
      name: 'body1',
      type: 'part',
      size_mm: [30, 20, 12],
      center_mm: [100, 100, 6],
    });
    expect(parts[1].size_mm).toEqual([4, 5, 6]);
  });
});
