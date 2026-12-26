import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { IDENTITY, type Mat4, type Mesh } from '@alpaca/formats';
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { hasEngine, loadEngine } from '../../../scripts/node-engine.ts';
import {
  cutFace,
  cutNow,
  cutObject,
  cutRange,
  cutting,
  moveCut,
  placeConnectors,
  setCut,
  startCutting,
  turnCut,
} from '../src/commands/cut.ts';
import { type EngineModule, tool } from '../src/engine/core.ts';
import { addMesh, axisAngle, getMesh, itemBox, partOnPlate } from '../src/project/meshes.ts';
import {
  connectorsFor,
  depthAt,
  isCut,
  type Plane,
  partAt,
  sectionOf,
} from '../src/project/section.ts';
import { shapeMesh } from '../src/project/shapes.ts';
import { app, emptyProject, set, step } from '../src/project/store.ts';
import type { Item, Part, Vec3 } from '../src/project/types.ts';
import { Catalog } from '../src/settings/catalog.ts';

let engine: EngineModule;
vi.mock('../src/engine/client.ts', async (actual) => ({
  ...(await actual<object>()),
  engineTool: async (op: string, args: unknown, meshes: Mesh[]) => tool(engine, op, args, meshes),
}));

let ids = 0;
const part = (mesh: Mesh, more: Partial<Part> = {}): Part => ({
  id: `t${++ids}`,
  name: 'Body',
  type: 'part',
  mesh: addMesh(mesh),
  matrix: IDENTITY,
  settings: {},
  paint: {},
  ...more,
});
/** 40 mm high, on the bed, around x = 100, y = 100. */
const item = (parts: Part[], more: Partial<Item> = {}): Item => ({
  id: `i${++ids}`,
  name: 'Thing',
  plate: 'p1',
  parts,
  position: [100, 100, 20],
  rotation: [0, 0, 0, 1],
  scale: [1, 1, 1],
  settings: {},
  printable: true,
  ...more,
});
const move = (x: number, y: number, z: number): Mat4 => [
  ...[1, 0, 0, 0],
  ...[0, 1, 0, 0],
  ...[0, 0, 1, 0],
  ...[x, y, z, 1],
];
const block = (...size: Vec3) => shapeMesh('box', size);
const level = (z = 20): Plane => ({ point: [100, 100, z], normal: [0, 0, 1] });

describe('the cut face', () => {
  const tower = item([part(block(30, 20, 40))]);

  it('is where the plane meets the object', () => {
    const section = sectionOf(tower, level(5));
    expect(isCut(section)).toBe(true);
    expect(partAt(section, [14, 9])).toBe(tower.parts[0]);
    expect(partAt(section, [16, 0])).toBeNull();
    expect(depthAt(section, [0, 0], 2, 1)).toBeCloseTo(35, 3);
    expect(depthAt(section, [0, 0], 2, -1)).toBeCloseTo(5, 3);
    // Part of a connector here would stick out at the side.
    expect(depthAt(section, [14, 0], 2, 1)).toBe(0);
    expect(isCut(sectionOf(tower, level(41)))).toBe(false);
  });

  it('gets connectors that are easy to find and far from each other', () => {
    const fit = connectorsFor(sectionOf(tower, level()), { type: 'pin' })!;
    expect(fit).toMatchObject({ radius: 3, depth: 6 });
    const [a, b] = fit.places;
    expect(fit.places).toHaveLength(2);
    expect(a[0] + b[0]).toBeCloseTo(0, 5);
    expect(a[1] + b[1]).toBeCloseTo(0, 5);
    expect(Math.hypot(a[0] - b[0], a[1] - b[1])).toBeGreaterThan(20);
  });

  it('gets shorter connectors where there is little material', () => {
    const low = connectorsFor(sectionOf(tower, level(5)), { type: 'pin' })!;
    expect(low.depth).toBe(4);
    // Pegs only go into the upper half.
    expect(connectorsFor(sectionOf(tower, level(5)), { type: 'peg' })!.depth).toBe(6);
    expect(connectorsFor(sectionOf(tower, level(1.5)), { type: 'pin' })).toBeNull();
  });

  it('gets thinner connectors in thin walls, and none where nothing fits', () => {
    const tube = item([
      part(shapeMesh('cylinder', [60, 60, 40])),
      part(shapeMesh('cylinder', [50, 50, 60]), { type: 'negative' }),
    ]);
    const fit = connectorsFor(sectionOf(tube, level()), { type: 'pin' })!;
    expect(fit.radius).toBe(1.25);
    expect(fit.places).toHaveLength(4);
    for (const at of fit.places) expect(Math.hypot(...at)).toBeCloseTo(27.5, 0);
    const sheet = item([part(block(2, 60, 40))]);
    expect(connectorsFor(sectionOf(sheet, level()), { type: 'pin' })).toBeNull();
  });

  it('gets connectors in the one place with enough material', () => {
    const plate = part(block(100, 100, 3), { matrix: move(0, 0, -8.5) });
    const post = part(block(8, 8, 20), { matrix: move(12, -7, 0) });
    const low = item([plate, post], { position: [100, 100, 10] });
    const section = sectionOf(low, level(1.5));
    // Two hold better than one, even when they are thinner.
    expect(connectorsFor(section, { type: 'peg' })!.places).toHaveLength(2);
    const fit = connectorsFor(section, { type: 'peg', count: 1 })!;
    expect(fit).toMatchObject({ radius: 3.5, depth: 7 });
    expect(Math.hypot(fit.places[0][0] - 12, fit.places[0][1] + 7)).toBeLessThan(0.6);
    // Under a hole there is less of it.
    const hole = part(block(8, 8, 10), { type: 'negative', matrix: move(12, -7, 0) });
    const hollow = item([plate, post, hole], { position: [100, 100, 10] });
    expect(connectorsFor(sectionOf(hollow, level(1.5)), { type: 'peg' })!.depth).toBe(2.5);
  });

  it('gets what was asked for, as far as it fits', () => {
    const section = sectionOf(tower, level());
    const [[x, y]] = connectorsFor(section, { type: 'pin', count: 1 })!.places;
    expect(Math.hypot(x, y)).toBeLessThan(0.2);
    const four = connectorsFor(section, { type: 'pin', count: 4, radius: 2, depth: 11 })!;
    expect(four).toMatchObject({ radius: 2, depth: 11 });
    expect(four.places).toHaveLength(4);
    const chosen = connectorsFor(section, {
      type: 'peg',
      places: [
        [-5, 0],
        [5, 3],
        [14.5, 0],
      ],
    })!;
    // The last one is too close to the edge.
    expect(chosen.places).toEqual([
      [-5, 0],
      [5, 3],
    ]);
    expect(connectorsFor(section, { type: 'pin', places: [[30, 0]] })).toBeNull();
  });
});

describe.skipIf(!hasEngine())('cutting', () => {
  const read = (path: string) =>
    JSON.parse(readFileSync(join(import.meta.dirname, '../public', path), 'utf8'));
  const start = (...items: Item[]) => {
    const schema = read('engine/schema.json');
    set({
      schema,
      catalog: new Catalog(read('presets/bambu.json'), schema),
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
      },
    });
  };
  const items = () => app().project.items;
  const named = (name: string) => items().find((i) => i.name === name)!;
  const parts = (name: string) => named(name).parts.map((p) => `${p.name}: ${p.type}`);
  const box = (name: string) => {
    const { min, max } = itemBox(named(name));
    return [...min, ...max].map((v) => Number(v.toFixed(2)) + 0);
  };
  /** How much is printed, and that no part is inside out. */
  const volume = (item: Item) =>
    item.parts.reduce((sum, p) => {
      if (p.type !== 'part') return sum;
      const { positions, indices } = getMesh(p.mesh);
      const m = partOnPlate(item, p);
      const at = (i: number) =>
        [0, 1, 2].map(
          (k) =>
            m[k] * positions[i * 3] +
            m[k + 4] * positions[i * 3 + 1] +
            m[k + 8] * positions[i * 3 + 2] +
            m[k + 12],
        );
      let v = 0;
      for (let i = 0; i < indices.length; i += 3) {
        const [a, b, c] = [at(indices[i]), at(indices[i + 1]), at(indices[i + 2])];
        v += a[0] * (b[1] * c[2] - b[2] * c[1]);
        v += a[1] * (b[2] * c[0] - b[0] * c[2]);
        v += a[2] * (b[0] * c[1] - b[1] * c[0]);
      }
      return sum + v / 6;
    }, 0);

  beforeAll(async () => {
    engine = await loadEngine();
  });
  beforeEach(() => start(item([part(block(30, 20, 40))], { settings: { brim_type: 'no_brim' } })));

  it('makes two objects, the lower one where it was', async () => {
    const { objects } = await cutObject({
      axis: 'z',
      keep: 'both',
      into: 'objects',
      lay_on_cut: false,
    });
    expect(objects.map((o) => o.name).sort()).toEqual(['Thing bottom', 'Thing top']);
    expect(box('Thing bottom')).toEqual([85, 90, 0, 115, 110, 20]);
    const top = box('Thing top');
    expect(top.slice(2, 3)).toEqual([0]);
    expect(top[5]).toBe(20);
    // They don't stand in each other.
    expect(top[0] >= 115 || top[3] <= 85 || top[1] >= 110 || top[4] <= 90).toBe(true);
    for (const i of items()) {
      expect(volume(i)).toBeCloseTo(12_000, 0);
      expect(i.settings).toEqual({ brim_type: 'no_brim' });
    }
    expect(app().selection).toHaveLength(2);
    step(true);
    expect(items().map((i) => i.name)).toEqual(['Thing']);
  });

  it('cuts at a place, and lays the halves on the cut', async () => {
    await cutObject({ axis: 'x', at_mm: 95, keep: 'both', into: 'objects', lay_on_cut: true });
    expect(volume(named('Thing left'))).toBeCloseTo(8000, 0);
    expect(volume(named('Thing right'))).toBeCloseTo(16_000, 0);
    expect(box('Thing left')[5]).toBe(10);
    expect(box('Thing right')[5]).toBe(20);
  });

  it('cuts on a slant and keeps only one half', async () => {
    await cutObject({
      axis: 'z',
      normal: [3, 0, 4],
      through_mm: [100, 100, 20],
      keep: 'below',
      into: 'objects',
      lay_on_cut: false,
    });
    expect(items().map((i) => i.name)).toEqual(['Thing bottom']);
    expect(volume(items()[0])).toBeCloseTo(12_000, 0);
    // 15 mm to the side, the plane is 11.25 mm lower or higher.
    expect(box('Thing bottom')[5]).toBeCloseTo(31.25, 2);
  });

  it('keeps parts with their settings and their paint', async () => {
    const color: Array<[number, string]> = [
      [2, '8'],
      [3, '8006'],
    ];
    start(
      item([
        part(block(30, 20, 40), { name: 'Tower', settings: { extruder: '1' }, paint: { color } }),
        part(block(30, 6, 40), {
          name: 'Side',
          settings: { extruder: '2' },
          matrix: move(0, 13, 0),
        }),
        part(block(10, 10, 4), { name: 'Hat', matrix: move(0, 0, 22), paint: { color } }),
        part(shapeMesh('cylinder', [6, 6, 60]), { name: 'Bore', type: 'negative' }),
        part(block(40, 40, 10), { name: 'Area', type: 'modifier', matrix: move(0, 0, 14) }),
      ]),
    );
    const [before] = items();
    await cutObject({ axis: 'z', at_mm: 20, keep: 'both', into: 'objects', lay_on_cut: false });
    expect(parts('Thing bottom')).toEqual(['Tower: part', 'Side: part', 'Bore: negative']);
    expect(parts('Thing top')).toEqual([
      'Tower: part',
      'Side: part',
      'Hat: part',
      'Bore: negative',
      'Area: modifier',
    ]);
    const [tower, side, hat] = named('Thing top').parts;
    expect([tower, side].map((p) => p.settings)).toEqual([{ extruder: '1' }, { extruder: '2' }]);
    expect(tower.paint.color?.length).toBeGreaterThan(1);
    // It touches the painted top of the tower.
    expect(side.paint).toEqual({});
    expect(hat).toMatchObject({ mesh: before.parts[2].mesh, paint: { color } });
    expect(named('Thing bottom').parts.map((p) => p.paint)).toEqual([{}, {}, {}]);
    expect(items().reduce((sum, i) => sum + volume(i), 0)).toBeCloseTo(volume(before), 0);
  });

  it('can leave the halves together, as parts', async () => {
    const [{ id }] = items();
    await cutObject({ axis: 'z', at_mm: 12, keep: 'both', into: 'parts', lay_on_cut: false });
    expect(items()).toHaveLength(1);
    expect(items()[0]).toMatchObject({ id, name: 'Thing' });
    expect(parts('Thing')).toEqual(['Body top: part', 'Body bottom: part']);
    expect(box('Thing')).toEqual([85, 90, 0, 115, 110, 40]);
  });

  it('adds loose pins, and holes in both halves', async () => {
    const r = await cutObject({
      axis: 'z',
      keep: 'both',
      into: 'objects',
      lay_on_cut: true,
      connectors: { type: 'pin', gap_mm: 0.1, shape: 'round' },
    });
    expect(r.connectors).toEqual({ count: 2, size_mm: 6, depth_mm: 6 });
    expect(parts('Thing top')).toEqual(['Body: part', 'Hole 1: negative', 'Hole 2: negative']);
    expect(parts('Thing bottom')).toEqual(parts('Thing top'));
    expect(parts('Thing pins')).toEqual(['Pin 1: part', 'Pin 2: part']);
    expect(box('Thing pins')[5]).toBe(12);
    // The holes open at the cut, which lies on the bed.
    for (const name of ['Thing top', 'Thing bottom'])
      for (const hole of named(name).parts.slice(1)) {
        const { min, max } = itemBox({ ...named(name), parts: [{ ...hole, type: 'part' }] });
        expect([min[2], max[2]].map((v) => Number(v.toFixed(2)))).toEqual([-1, 6.3]);
      }
  });

  it('adds pegs that point up', async () => {
    await cutObject({
      axis: 'y',
      keep: 'both',
      into: 'objects',
      lay_on_cut: true,
      connectors: { type: 'peg', gap_mm: 0.1, shape: 'hexagon', size_mm: 5, depth_mm: 4 },
    });
    expect(parts('Thing front')).toEqual(['Body: part', 'Peg 1: part', 'Peg 2: part']);
    expect(parts('Thing back')).toEqual(['Body: part', 'Hole 1: negative', 'Hole 2: negative']);
    expect(box('Thing front')[5]).toBe(14);
    expect(box('Thing back')[5]).toBe(10);
  });

  it('adds snaps where it is told to', async () => {
    const r = await cutObject({
      axis: 'z',
      keep: 'both',
      into: 'objects',
      lay_on_cut: false,
      connectors: { type: 'snap', gap_mm: 0.1, shape: 'round', at_mm: [[95, 100, 0]] },
    });
    expect(r.connectors?.count).toBe(1);
    expect(parts('Thing top')).toEqual(['Body: part', 'Hole: negative']);
    expect(parts('Thing bottom')).toEqual(['Body: part', 'Snap: part']);
  });

  it('manages objects that are turned, mirrored and stretched', async () => {
    start(
      item([part(block(30, 20, 40), { paint: { support: [[2, '4']] } })], {
        rotation: axisAngle([1, 2, 3], 40),
        scale: [-1.5, 1, 0.5],
      }),
    );
    const [before] = items();
    const whole = volume(before);
    await cutObject({ axis: 'z', keep: 'both', into: 'objects', lay_on_cut: false });
    expect(items()).toHaveLength(2);
    for (const i of items()) expect(Math.abs(volume(i) / whole)).toBeCloseTo(0.5, 2);
  });

  describe('set up with the mouse', () => {
    const at = () => cutRange(cutting()!, app().cut).at;
    const fitted = () => cutFace(cutting()!, app().cut).fitted;
    beforeEach(async () => {
      set({ selection: [items()[0].id], mode: 'prepare', tool: null });
      setCut({ keep: 'both', together: false, lay: false, type: null, size: null, depth: null });
      await startCutting({});
    });

    it('starts in the middle and stays inside the object', () => {
      expect(cutting()).toBe(items()[0]);
      expect(at()).toBe(20);
      moveCut(12.5);
      expect(app().cut.plane.point[2]).toBeCloseTo(12.5, 9);
      moveCut(200);
      expect(at()).toBeCloseTo(39.9, 9);
      moveCut(-3);
      expect(at()).toBeCloseTo(0.1, 9);
      moveCut(Number.NaN);
      expect(at()).toBeCloseTo(0.1, 9);
      // From the left side.
      turnCut([1, 0, 0], false);
      expect(at()).toBe(15);
      expect(app().cut.plane.point[0]).toBe(100);
      // From the middle, once it leans.
      turnCut([0.6, 0, 0.8], true);
      expect(at()).toBeCloseTo(0, 9);
    });

    it('starts across the side that is too long', async () => {
      start(item([part(block(300, 20, 40))], { position: [150, 100, 20] }));
      set({ selection: [items()[0].id], tool: null });
      await startCutting({});
      expect(app().cut.plane.normal).toEqual([1, 0, 0]);
    });

    it('puts connectors where they are wanted, if there is room', async () => {
      setCut({ type: 'peg' });
      expect(fitted()?.places).toHaveLength(2);
      expect(placeConnectors([[-5, 0]])).toBe(true);
      expect(app().cut).toMatchObject({ size: 6, places: [[-5, 0]] });
      expect(
        placeConnectors([
          [-5, 0],
          [14, 0],
        ]),
      ).toBe(false);
      expect(fitted()?.places).toEqual([[-5, 0]]);
      turnCut([0, 0, 1], false);
      expect(app().cut.places).toEqual([[-5, 0]]);
      moveCut(25);
      await cutNow();
      expect(parts('Thing bottom')).toEqual(['Body: part', 'Peg 1: part']);
      expect(box('Thing bottom')[5]).toBe(31);
      const [, peg] = named('Thing bottom').parts;
      const { min, max } = itemBox({ ...named('Thing bottom'), parts: [peg] });
      expect((min[0] + max[0]) / 2).toBeCloseTo(95, 3);
      expect(app().tool).toBeNull();
    });

    it('takes the last connector away with a click', () => {
      setCut({ type: 'pin' });
      expect(placeConnectors([])).toBe(true);
      expect(app().cut).toMatchObject({ type: null, places: null, size: null });
    });

    it('is called off when the object changes or another one is selected', async () => {
      set({ mode: 'preview' });
      expect(cutting()).toBeNull();
      await Promise.resolve();
      set({ mode: 'prepare' });
      expect(cutting()).toBe(items()[0]);
      const { project } = app();
      set({
        project: { ...project, items: items().map((i) => ({ ...i, position: [120, 100, 20] })) },
      });
      await Promise.resolve();
      expect(app().tool).toBeNull();
      await startCutting({});
      set({ selection: [] });
      await Promise.resolve();
      expect(app().tool).toBeNull();
    });
  });

  it('says why it can’t cut', async () => {
    const cut = (more: Partial<Parameters<typeof cutObject>[0]>) =>
      cutObject({ axis: 'z', keep: 'both', into: 'objects', lay_on_cut: false, ...more });
    await expect(cut({ at_mm: 60 })).rejects.toThrow('reaches from 0 to 40 mm');
    await expect(cut({ normal: [0, 0, 0] })).rejects.toThrow('direction');
    const connectors = { type: 'pin' as const, gap_mm: 0.1, shape: 'round' as const };
    await expect(cut({ into: 'parts', connectors })).rejects.toThrow('two objects');
    start(item([part(block(2, 60, 40))]));
    await expect(cut({ connectors })).rejects.toThrow('too narrow');
    expect(items()).toHaveLength(1);
  });
});
