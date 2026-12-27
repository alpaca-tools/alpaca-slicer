import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { IDENTITY } from '@alpaca/formats';
import { describe, expect, it } from 'vitest';
import { varyLayerHeight } from '../src/commands/settings.ts';
import { describeItem } from '../src/commands/shared.ts';
import { heightsOn, jobFor, jobKey } from '../src/engine/job.ts';
import { endsOf, wholeLayers } from '../src/engine/layers.ts';
import type { Schema } from '../src/engine/types.ts';
import { addMesh, itemBox } from '../src/project/meshes.ts';
import { shapeMesh } from '../src/project/shapes.ts';
import { app, emptyProject, set, step } from '../src/project/store.ts';
import type { Item, Project } from '../src/project/types.ts';
import { Catalog } from '../src/settings/catalog.ts';

const pub = join(import.meta.dirname, '../public');
const read = (path: string) => JSON.parse(readFileSync(join(pub, path), 'utf8'));

type Size = [number, number, number];
const item = (id: string, mesh: string, height: number, more: Partial<Item> = {}): Item => ({
  id,
  name: id,
  plate: 'p1',
  parts: [
    { id: `${id}1`, name: id, type: 'part', mesh, matrix: IDENTITY, settings: {}, paint: {} },
  ],
  position: [128, 128, height / 2],
  rotation: [0, 0, 0, 1],
  scale: [1, 1, 1],
  settings: {},
  printable: true,
  ...more,
});
const ball = (id: string, size: Size, more?: Partial<Item>) =>
  item(id, addMesh(shapeMesh('sphere', size)), size[2], more);
const block = (id: string, size: Size, more?: Partial<Item>) =>
  item(id, addMesh(shapeMesh('box', size)), size[2], more);

/** Written by `npm run engine`. */
describe.skipIf(!existsSync(join(pub, 'engine/schema.json')))('variable layer height', () => {
  const schema: Schema = read('engine/schema.json');
  const catalog = new Catalog(read('presets/bambu.json'), schema);
  const start = (
    items: Item[],
    process: Record<string, string> = {},
    more: Partial<Project> = {},
  ) =>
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
        process: { preset: '0.20mm Standard @BBL A1', changes: process },
        filaments: ['#FFFFFF', '#FF0000'].map((color) => ({
          preset: 'Bambu PLA Basic @BBL A1',
          changes: {},
          color,
        })),
        ...more,
      },
    });
  const job = () => jobFor(app().project, 'p1', schema, catalog);
  const profiles = () => job().objects.map((o) => o.layerHeightProfile);
  const ends = () => app().project.items.map((i) => endsOf(i, app().project, schema, catalog));

  it('is a command that can be undone', async () => {
    start([ball('a', [20, 20, 20])]);
    const even = jobKey(app().project, 'p1');
    expect(describeItem(app().project.items[0])).not.toHaveProperty('layers');
    const { pace, objects } = await varyLayerHeight({});
    expect(pace).toBe(0.5);
    expect(objects).toEqual([
      { name: 'a', layers: { count: ends()[0].length, thinnest_mm: 0.08, thickest_mm: 0.28 } },
    ]);
    expect(describeItem(app().project.items[0]).layers).toEqual(objects[0].layers);
    expect(jobKey(app().project, 'p1')).not.toBe(even);
    await varyLayerHeight({ on: false });
    expect(jobKey(app().project, 'p1')).toBe(even);
    const purge = { factor: 0.5, volumes: {} };
    expect(jobKey({ ...app().project, purge }, 'p1')).not.toBe(even);
    step(true);
    expect(app().project.adaptive).toBe(0.5);
    step(true);
    expect(app().project.adaptive).toBeUndefined();
  });

  it('takes a whole pull at the slider for one step', async () => {
    start([ball('a', [20, 20, 20])]);
    await varyLayerHeight({});
    const counts: number[] = [];
    for (const pace of [0.6, 0.8, 1]) {
      await varyLayerHeight({ pace, merge: 'pace' });
      counts.push(ends()[0].length);
    }
    expect(counts).toEqual([...counts].sort((a, b) => b - a));
    // Turned on again it goes on at the same pace.
    expect((await varyLayerHeight({})).pace).toBe(1);
    step(true);
    expect(app().project.adaptive).toBe(0.5);
  });

  it('gives the engine profiles that it takes', async () => {
    // It drops them without a word unless they begin with the first layer and end at the top.
    start([ball('a', [20, 20, 17.3]), ball('b', [30, 30, 11])], {
      initial_layer_print_height: '0.24',
    });
    await varyLayerHeight({ pace: 0.3 });
    app().project.items.forEach((i, k) => {
      const profile = profiles()[k]!;
      expect(profile.length % 2).toBe(0);
      expect(profile.slice(0, 2)).toEqual([0, 0.24]);
      expect(Math.abs(profile[profile.length - 2] - itemBox(i).max[2])).toBeLessThan(1e-3);
    });
  });

  it('is shared by small objects, as they need not wait to cool then', async () => {
    start([ball('a', [14, 14, 14]), ball('b', [18, 18, 18]), ball('c', [12, 16, 22])]);
    await varyLayerHeight({});
    const [a, b, c] = ends();
    expect(b.slice(0, a.length - 1)).toEqual(a.slice(0, -1));
    expect(c.slice(0, b.length - 1)).toEqual(b.slice(0, -1));
  });

  it('stays each object’s own where thin layers would take long for another one', async () => {
    start([ball('a', [40, 40, 40]), block('b', [150, 150, 40])]);
    await varyLayerHeight({ pace: 0 });
    const [a, b] = ends();
    expect(a.length).toBeGreaterThan(b.length * 1.2);
  });

  it('is the same for all objects next to a prime tower', async () => {
    const red = { settings: { extruder: '2' } };
    start([ball('a', [20, 20, 40]), block('b', [150, 150, 40], red), block('c', [9, 9, 12])]);
    await varyLayerHeight({});
    const [a, b, c] = profiles();
    expect(a).toEqual(b);
    expect(c).toEqual(a!.slice(0, c!.length));
    // Printed one after the other they get no tower.
    await start([ball('a', [20, 20, 40]), block('b', [150, 150, 40], red)], {
      print_sequence: 'by object',
    });
    await varyLayerHeight({});
    expect(profiles()[0]).not.toEqual(profiles()[1]);
  });

  it('leaves an object alone that has a layer height of its own', async () => {
    start([
      ball('a', [20, 20, 20]),
      ball('b', [20, 20, 20], { settings: { layer_height: '0.12' } }),
    ]);
    const { objects } = await varyLayerHeight({});
    expect(objects.map((o) => o.name)).toEqual(['a']);
    expect(profiles()[1]).toBeUndefined();
  });

  it('chooses trees that can stand beside uneven layers', async () => {
    const trees = { enable_support: '1', support_type: 'tree(auto)' };
    const style = () => job().objects[0].config.support_style;
    start([ball('a', [20, 20, 20])], trees);
    expect(style()).toBeUndefined();
    await varyLayerHeight({});
    expect(style()).toBe('tree_hybrid');
    start([ball('a', [20, 20, 20])], { ...trees, support_style: 'tree_slim' }, { adaptive: 0.5 });
    expect(style()).toBeUndefined();
    start([ball('a', [20, 20, 20])], { enable_support: '1', support_type: 'normal(auto)' });
    await varyLayerHeight({});
    expect(style()).toBeUndefined();
  });

  it('shows whole layers however thick they are', async () => {
    start([ball('a', [20, 20, 20])]);
    await varyLayerHeight({});
    const [z] = ends();
    const [a] = app().project.items;
    const band = wholeLayers(a, 9.9, 10.4);
    expect(z).toContain(band.low);
    expect(z).toContain(band.high);
    expect(band.layer).toBeCloseTo(0.28);
    expect(wholeLayers(a, 19, 25).high).toBeGreaterThanOrEqual(20 - 1e-6);
  });

  describe('from a file', () => {
    const layerHeights = [0, 0.2, 0.2, 0.2, 5, 0.2, 6, 0.12, 20, 0.12];
    const count = () => ends()[0].length;

    it('is used as it is while it fits', () => {
      start([ball('a', [20, 20, 20], { layerHeights })]);
      expect(profiles()[0]).toBe(layerHeights);
      expect(count()).toBeGreaterThan(130);
      // Once the object is scaled, the heights are for another one.
      start([
        ball('a', [20, 20, 20], { layerHeights, scale: [1, 1, 2], position: [128, 128, 20] }),
      ]);
      expect(profiles()[0]).toBeUndefined();
    });

    it('begins with the first layer as it is set now', () => {
      start([ball('a', [20, 20, 20], { layerHeights })], { initial_layer_print_height: '0.28' });
      const profile = profiles()[0]!;
      expect(profile.slice(0, 6)).toEqual([0, 0.28, 0.28, 0.28, 0.28, 0.2]);
      expect(profile.slice(-4)).toEqual(layerHeights.slice(-4));
    });

    it('makes way for even layers and for those that follow the shape', async () => {
      start([ball('a', [20, 20, 20], { layerHeights })]);
      await varyLayerHeight({ on: false });
      expect(heightsOn(app().project, 'p1', schema, catalog).size).toBe(0);
      expect(count()).toBe(100);
      step(true);
      expect(profiles()[0]).toBe(layerHeights);
      await varyLayerHeight({});
      expect(app().project.items[0].layerHeights).toBeUndefined();
      expect(app().project.adaptive).toBe(0.5);
    });
  });
});
