import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { feature, type Mesh, type Toolpath, TRAVEL } from '@alpaca/formats';
import { beforeEach, describe, expect, it } from 'vitest';
import { viewPlate } from '../src/agent/plate.ts';
import { paintObject } from '../src/commands/paint.ts';
import { execute } from '../src/commands/registry.ts';
import { jobKey } from '../src/engine/job.ts';
import type { Schema } from '../src/engine/types.ts';
import {
  type Grid,
  type PlateView,
  packMesh,
  packPath,
  snap,
  unpackMesh,
  unpackPath,
} from '../src/plate/pack.ts';
import { legendOf, numbersOf, warningsOf } from '../src/plate/words.ts';
import { addMesh } from '../src/project/meshes.ts';
import { shapeMesh } from '../src/project/shapes.ts';
import { app, emptyProject, set } from '../src/project/store.ts';
import type { Item, Part } from '../src/project/types.ts';
import { Catalog } from '../src/settings/catalog.ts';

const pub = join(import.meta.dirname, '../public');
const read = (path: string) => JSON.parse(readFileSync(join(pub, path), 'utf8'));

const cornersOf = ({ positions, indices }: Mesh) =>
  Float32Array.from(
    indices.length ? [...indices].flatMap((v) => [0, 1, 2].map((c) => positions[v * 3 + c])) : [],
  );

/** What comes out of it at the other end. */
const sent = (corners: Float32Array, grid: Grid) =>
  unpackMesh(JSON.parse(JSON.stringify(packMesh(snap(corners, grid), grid))));

const [OUTER, INNER] = [feature('Outer wall'), feature('Inner wall')];

type Move = [x: number, y: number, z: number, feature: number, tool?: number, width?: number];

/** Before the first layer the nozzle goes to its start, as in every G-code. */
function pathOf(...layers: Move[][]): Toolpath {
  const moves = [[0, 0, 0.2, TRAVEL] as Move, ...layers.flat()];
  const starts = layers.map((_, i) => 1 + layers.slice(0, i).flat().length);
  const count = moves.length;
  return {
    count,
    positions: Float32Array.from(moves.flatMap((m) => m.slice(0, 3))),
    feature: Uint8Array.from(moves, (m) => m[3]),
    tool: Uint8Array.from(moves, (m) => m[4] ?? 0),
    width: Float32Array.from(moves, (m) => m[5] ?? 0.42),
    height: new Float32Array(count).fill(0.2),
    speed: new Float32Array(count).fill(100),
    layerStart: Uint32Array.from([...starts, count]),
    layerZ: Float32Array.from(layers, (_, i) => 0.2 * (i + 1)),
    layerSeconds: new Float32Array(layers.length),
  };
}

const travelled = (path: Toolpath, tolerance?: number) =>
  unpackPath(JSON.parse(JSON.stringify(packPath(path, tolerance))));

describe('a plate as text', () => {
  it('keeps meshes', () => {
    const corners = cornersOf(shapeMesh('sphere', [20, 20, 20]));
    const { positions, indices } = sent(corners, { min: [-10, -10, -10], step: 0.01 });
    expect(indices).toHaveLength(corners.length / 3);
    const off = cornersOf({ positions, indices }).map((v, i) => Math.abs(v - corners[i]));
    expect(Math.max(...off)).toBeLessThan(0.006);
    // Corners that are in the same place are the same corner.
    expect(positions.length).toBeLessThan(corners.length / 3);
  });

  it('keeps places from one end of the grid to the other', () => {
    const corners = Float32Array.of(
      0,
      0,
      65535,
      65535,
      0,
      0,
      0,
      65535,
      0,
      65535,
      65535,
      1,
      1,
      0,
      2,
      0,
      3,
      65534,
    );
    expect(cornersOf(sent(corners, { min: [0, 0, 0], step: 1 }))).toEqual(corners);
  });

  it('leaves out triangles that are too small', () => {
    const corners = Float32Array.of(0, 0, 0, 0.1, 0, 0, 0, 0.1, 0, 0, 0, 0, 9, 0, 0, 0, 9, 0);
    expect(sent(corners, { min: [0, 0, 0], step: 1 }).indices).toHaveLength(3);
    expect(sent(new Float32Array(), { min: [0, 0, 0], step: 1 }).indices).toHaveLength(0);
  });

  it('keeps lines with their layers, filaments and widths', () => {
    const path = pathOf(
      [
        [20, 0, 0.2, TRAVEL],
        [250, 0, 0.2, OUTER],
        [250, 40, 0.2, OUTER, 0, 0.5],
        [250, 80, 0.2, INNER, 1],
      ],
      [
        [-40, 300, 0.4, TRAVEL],
        [0, 300, 0.4, OUTER, 3],
        [0, 300, 0.3, INNER],
      ],
    );
    const back = travelled(path);
    expect(back.count).toBe(path.count);
    for (const key of ['feature', 'layerStart'] as const)
      expect([...back[key]]).toEqual([...path[key]]);
    for (const key of ['positions', 'layerZ'] as const)
      back[key].forEach((v, i) => {
        expect(v).toBeCloseTo(path[key][i], 4);
      });
    path.feature.forEach((f, i) => {
      if (f === TRAVEL) return;
      expect(back.tool[i]).toBe(path.tool[i]);
      expect(back.width[i]).toBeCloseTo(path.width[i]);
      expect(back.height[i]).toBeCloseTo(0.2);
    });
  });

  it('leaves out points that nobody would miss', () => {
    const round = Array.from({ length: 721 }, (_, i): Move => {
      const a = (i * Math.PI) / 360;
      return [100 + 20 * Math.cos(a), 100 + 20 * Math.sin(a), 0.2, i ? OUTER : TRAVEL];
    });
    const back = travelled(pathOf(round));
    expect(back.count).toBeLessThan(150);
    // The middle of each line lies on the circle, too.
    for (let i = 2; i < back.count; i++) {
      const [x, y] = [0, 1].map(
        (c) => (back.positions[i * 3 + c] + back.positions[i * 3 - 3 + c]) / 2,
      );
      expect(Math.abs(Math.hypot(x - 100, y - 100) - 20)).toBeLessThan(0.035);
    }
    expect(travelled(pathOf(round), 0.2).count).toBeLessThan(back.count / 2);
  });

  it('keeps a path without lines', () => {
    const back = travelled(pathOf([]));
    expect([back.layerZ.length, back.feature.every((f) => f === TRAVEL)]).toEqual([1, true]);
  });
});

/** Written by `npm run engine`. */
describe.skipIf(!existsSync(join(pub, 'engine/schema.json')))('view_plate', () => {
  const schema: Schema = read('engine/schema.json');
  const catalog = new Catalog(read('presets/bambu.json'), schema);
  const box = addMesh(shapeMesh('box', [10, 10, 10]));
  const part = (id: string, more: Partial<Part> = {}): Part => ({
    id,
    name: id,
    type: 'part',
    mesh: box,
    matrix: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1],
    settings: {},
    paint: {},
    ...more,
  });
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
  const start = (...items: Item[]) =>
    set({
      schema,
      catalog,
      selection: [],
      plate: 'p1',
      results: {},
      project: {
        ...emptyProject(),
        name: 'Boxes',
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
  const look = async (input = {}) => {
    const { data, said } = (await execute(viewPlate, input)) as { data: string; said: any };
    return { view: JSON.parse(data) as PlateView, said };
  };
  beforeEach(() => start(item('box')));

  it('packs what stands on the plate', async () => {
    const { view, said } = await look();
    expect(view).toMatchObject({
      version: 1,
      plate: 1,
      plates: 1,
      name: 'Boxes',
      bed: { width: 256, depth: 256 },
      filaments: [
        { color: '#FFFFFF', name: 'PLA Basic' },
        { color: '#FF0000', name: 'PLA Basic' },
      ],
    });
    expect(view.path).toBeUndefined();
    expect(unpackMesh(view.meshes[0]).indices).toHaveLength(36);
    expect(view.bodies).toHaveLength(1);
    expect(view.bodies[0].matrix.slice(12, 15)).toEqual([105, 105, 5]);
    expect(said).toEqual({
      plate: 1,
      project: 'Boxes',
      objects: [{ name: 'box', size_mm: [10, 10, 10] }],
      sliced: false,
    });
  });

  it('packs copies once, and tells which ones are left out', async () => {
    start(
      item('one'),
      item('two', { position: [140, 105, 5], printable: false }),
      item('three', { position: [500, 105, 5] }),
    );
    const { view, said } = await look();
    expect(view.meshes).toHaveLength(1);
    expect(view.bodies.map((b) => [b.mesh, b.look])).toEqual([
      [0, undefined],
      [0, 'skipped'],
      [0, 'outside'],
    ]);
    expect(said.objects[1]).toMatchObject({ name: 'two', printable: false });
  });

  it('shows only what is printed', async () => {
    start(
      item('box', {
        parts: [part('a', { settings: { extruder: '2' } }), part('hole', { type: 'negative' })],
      }),
    );
    const { view } = await look();
    expect(view.bodies).toHaveLength(1);
    expect(view.bodies[0].color).toMatch(/^#ff0000/i);
  });

  it('keeps the paint on the parts', async () => {
    await paintObject({ filament: 2, facing: 'up' });
    const { view } = await look();
    const [body] = view.bodies;
    expect(body.paint).toEqual([{ mesh: 1, color: expect.stringMatching(/^#ff0000/i) }]);
    const { positions } = unpackMesh(view.meshes[1]);
    expect(positions.length).toBeGreaterThan(0);
    // Exactly in the plane of the body's own top.
    const top = Math.max(...unpackMesh(view.meshes[0]).positions.filter((_, i) => i % 3 === 2));
    expect([...positions].filter((_, i) => i % 3 === 2).every((z) => z === top)).toBe(true);
  });

  it('adds the layers as long as they are of the plate as it is', async () => {
    const toolpath = pathOf(
      [
        [100, 100, 0.2, TRAVEL],
        [110, 100, 0.2, OUTER],
      ],
      [[110, 110, 0.4, OUTER]],
    );
    const none = { model: [0], support: [0], flushed: [0] };
    const stats = {
      ...{ printTimeSec: 600, layers: 2, maxZ: 0.4 },
      ...{ filamentG: [5], filamentMm: [1700], filamentCm3: [4], filamentCost: [0] },
      usage: { seconds: { roles: {}, layers: [], travel: 0, change: 0 }, volumes: none },
    };
    const report = { stats, warnings: [] };
    const key = jobKey(app().project, 'p1');
    set({
      results: {
        p1: {
          key,
          error: null,
          exact: { report, toolpath, weak: [], gcode: new Uint8Array() },
        } as any,
      },
    });
    const before = await look();
    expect(unpackPath(before.view.path!).layerZ).toHaveLength(2);
    expect(before.said).toMatchObject({
      sliced: true,
      print_time: '10 min',
      filament_g: 5,
      layers: 2,
    });
    await paintObject({ filament: 2, facing: 'up' });
    const { view, said } = await look();
    expect([view.path, view.result, said.sliced]).toEqual([undefined, undefined, false]);
  });

  it('says what to do about an empty plate', async () => {
    start();
    await expect(look()).rejects.toThrow('There is nothing on plate 1 yet. Open a model first.');
  });

  it('stays small with a model of many triangles', async () => {
    const rows = 460;
    const corners = new Float32Array(rows * rows * 18);
    let at = 0;
    const height = (x: number, y: number) => Math.sin(x / 9) * Math.cos(y / 7) * 4;
    for (let x = 0; x < rows; x++)
      for (let y = 0; y < rows; y++)
        for (const [dx, dy] of [
          [0, 0],
          [1, 0],
          [1, 1],
          [0, 0],
          [1, 1],
          [0, 1],
        ]) {
          corners.set([(x + dx) / 5, (y + dy) / 5, height(x + dx, y + dy)], at);
          at += 3;
        }
    const mesh = addMesh(snap(corners, { min: [0, 0, 0], step: 1 / 1000 }));
    start(item('hills', { parts: [part('a', { mesh })], scale: [0.001, 0.001, 0.001] }));
    const { view } = await look();
    expect(view.meshes[0].corners / 3).toBeLessThanOrEqual(400_000);
    expect(view.meshes[0].corners / 3).toBeGreaterThan(50_000);
  }, 60_000);
});

describe('words of the view', () => {
  const view = (more: Partial<PlateView>) => ({ pauses: [], filaments: [], ...more }) as any;
  const said = (more: Partial<PlateView>) => numbersOf(view(more)).join('');

  it('says what a print takes', () => {
    const result = { ok: true, print_time: '47 min', filament_g: 11.33 } as any;
    expect(said({ result })).toBe('Takes 47 min and 11 g.');
    const filament_changes = { count: 2, time: '10 min', purged_g: 3, prime_tower_g: 1.3 };
    expect(said({ result: { ...result, filament_changes }, pauses: ['10.2 mm', '20 mm'] })).toBe(
      'Takes 47 min and 11 g, 10 min and 4.3 g of it for 2 filament changes. Pauses at 10.2 mm and 20 mm.',
    );
  });

  it('says how sure it is', () => {
    expect(said({})).toBe('Not sliced yet.');
    const estimate = { time: '40 min', grams: 9.2, without: ['supports'] };
    expect(said({ estimate })).toBe('Takes about 40 min and 9.2 g, not counting supports.');
  });

  it('passes on what is wrong', () => {
    const result = { ok: true, warnings: ['One.'], hanging: ['Two.'] } as any;
    expect(warningsOf(view({ result }))).toBe('One. Two.');
    expect(warningsOf(view({ result: { ok: false, error: 'Too tall.' } }))).toBe('Too tall.');
  });

  it('names only colours that are there', () => {
    const kinds = { features: new Set([INNER, OUTER]), tools: new Set([1]) };
    const filaments = [
      { color: '#111111', name: 'PLA Basic' },
      { color: '#222222', name: 'PETG HF' },
    ];
    expect(legendOf('feature', kinds, view({ filaments })).map((e) => e.name)).toEqual([
      'Outer wall',
      'Inner wall',
      'Seam',
    ]);
    expect(legendOf('filament', kinds, view({ filaments }))).toEqual([
      { key: 1, name: '2 PETG HF', color: '#222222' },
    ]);
  });
});
