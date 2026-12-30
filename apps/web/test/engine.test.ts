import { FEATURES, IDENTITY, type Mesh, parseGcode } from '@alpaca/formats';
import { layersOf } from '@alpaca/live';
import { beforeAll, describe, expect, it } from 'vitest';
import {
  defaultSetup,
  hasEngine,
  loadCatalog,
  loadEngine,
  runSlice,
} from '../../../scripts/node-engine.ts';
import { weakPlaces } from '../src/engine/air.ts';
import { type EngineModule, tool } from '../src/engine/core.ts';
import { jobFor } from '../src/engine/job.ts';
import { endsOf, endsOn } from '../src/engine/layers.ts';
import { overAir, summarize, whereWeak } from '../src/engine/result.ts';
import type { SliceResult } from '../src/engine/types.ts';
import { placedAt } from '../src/project/frame.ts';
import { addMesh, getMesh, partOnPlate } from '../src/project/meshes.ts';
import { ringMesh, shapeMesh } from '../src/project/shapes.ts';
import { filled } from '../src/project/spots.ts';
import { emptyProject } from '../src/project/store.ts';
import type { Item, Part, Project, Vec3 } from '../src/project/types.ts';
import { bored, itemOf, round, square } from './bodies.ts';

/** Where a filament is laid down inside of a square on the bed. */
function space(gcode: string, tool: number, min: number, max: number) {
  let [now, x, y] = [0, 0, 0];
  const box = { min: [Infinity, Infinity], max: [-Infinity, -Infinity] };
  for (const line of gcode.split('\n')) {
    now = Number(line.match(/^T(\d)\b/)?.[1] ?? now);
    const move = line.match(/^G1 ([^;]*)/)?.[1];
    if (!move) continue;
    const from = [x, y];
    x = Number(move.match(/X(-?[\d.]+)/)?.[1] ?? x);
    y = Number(move.match(/Y(-?[\d.]+)/)?.[1] ?? y);
    if (now !== tool || !/E\.?\d/.test(move)) continue;
    const ends = [from, [x, y]];
    if (ends.flat().some((v) => v < min || v > max)) continue;
    for (const end of ends)
      end.forEach((v, i) => {
        box.min[i] = Math.min(box.min[i], v);
        box.max[i] = Math.max(box.max[i], v);
      });
  }
  return box;
}

/** How many mm² the lines cover of a place on the layer at a height. */
function covered(gcode: Uint8Array, z: number, place: (x: number, y: number) => boolean) {
  const path = parseGcode(gcode);
  const layer = path.layerZ.findIndex((top) => top > z);
  let sum = 0;
  for (let i = path.layerStart[layer]; i < path.layerStart[layer + 1]; i++) {
    if (FEATURES[path.feature[i]] === 'Travel') continue;
    const [x, y, , u, v] = path.positions.subarray(i * 3 - 3, i * 3 + 2);
    const length = Math.hypot(u - x, v - y);
    const steps = Math.ceil(length / 0.1);
    for (let k = 0.5; k < steps; k++)
      if (place(x + ((u - x) * k) / steps, y + ((v - y) * k) / steps))
        sum += (length / steps) * path.width[i];
  }
  return sum;
}

describe.skipIf(!hasEngine())('the engine', () => {
  let engine: EngineModule;
  beforeAll(async () => {
    engine = await loadEngine();
  });

  it.each([
    ['as it is', 1, [115, 100], [130, 115]],
    ['mirrored', -1, [100, 100], [115, 115]],
  ])('prints paint where it is seen on an object that is %s', async (_, x, min, max) => {
    const { schema, catalog } = loadCatalog();
    const setup = defaultSetup(schema, catalog);
    const [filament] = setup.filaments;
    // One quarter of the upper side's first triangle, which is the corner at the front right.
    const color: Array<[number, string]> = [[2, '8006']];
    const item: Item = {
      id: 'a',
      name: 'Tile',
      plate: 'p1',
      parts: [
        {
          id: 'b',
          name: 'Tile',
          type: 'part',
          mesh: addMesh(shapeMesh('box', [30, 30, 2])),
          matrix: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1],
          settings: {},
          paint: { color },
        },
      ],
      position: [115, 115, 1],
      rotation: [0, 0, 0, 1],
      scale: [x, 1, 1],
      settings: {},
      printable: true,
    };
    const project: Project = {
      ...emptyProject(),
      ...setup,
      process: { ...setup.process, changes: { enable_prime_tower: '0' } },
      filaments: [filament, { ...filament, color: '#ffffff' }],
      items: [item],
    };
    const { gcode } = await runSlice(engine, jobFor(project, 'p1', schema, catalog));
    const box = space(new TextDecoder().decode(gcode!), 1, 100, 130);
    for (const i of [0, 1]) {
      expect(box.min[i]).toBeGreaterThan(min[i] - 0.1);
      expect(box.min[i]).toBeLessThan(min[i] + 1);
      expect(box.max[i]).toBeLessThan(max[i] + 0.1);
      expect(box.max[i]).toBeGreaterThan(max[i] - 1);
    }
  });

  it('fills a strong spot and leaves the outer wall in one piece', async () => {
    const { schema, catalog } = loadCatalog();
    const box: Item = {
      id: 'a',
      name: 'Box',
      plate: 'p1',
      parts: [
        {
          id: 'b',
          name: 'Box',
          type: 'part',
          mesh: addMesh(shapeMesh('box', [30, 30, 12])),
          matrix: IDENTITY,
          settings: {},
          paint: {},
        },
      ],
      position: [128, 128, 6],
      rotation: [0, 0, 0, 1],
      scale: [1, 1, 1],
      settings: {},
      printable: true,
    };
    // On the right side of the box, and through its wall.
    box.parts.push({
      ...box.parts[0],
      id: 'c',
      name: 'Strong spot 1',
      type: 'modifier',
      mesh: addMesh(shapeMesh('sphere', [12, 12, 12])),
      matrix: placedAt(box, [139, 128, 6]),
      settings: filled(100),
    });
    const project: Project = {
      ...emptyProject(),
      ...defaultSetup(schema, catalog),
      items: [box],
    };
    const { gcode } = await runSlice(engine, jobFor(project, 'p1', schema, catalog));
    const path = parseGcode(gcode!);
    const half = path.layerZ.findIndex((z) => z > 6);
    let pieces = 0;
    for (let i = path.layerStart[half]; i < path.layerStart[half + 1]; i++) {
      const [before, kind] = [i - 1, i].map((k) => FEATURES[path.feature[k]]);
      if (kind === 'Outer wall' && before !== kind) pieces++;
    }
    expect(pieces).toBe(1);
    // A square of 6 mm in the spot, and one as large on the other side.
    const share = (middle: number) =>
      covered(gcode!, 6, (x, y) => Math.abs(x - middle) < 3 && Math.abs(y - 128) < 3) / 36;
    expect(share(139)).toBeGreaterThan(0.95);
    expect(share(256 - 139)).toBeLessThan(0.3);
  });

  it('fills what is around a bore, and leaves the bore open', async () => {
    const { schema, catalog } = loadCatalog();
    const plate = bored(square(40), 8, [
      [8, round(10)],
      [0, round(10)],
    ]);
    const item = itemOf(plate, { position: [128, 128, 0] });
    // As a click into the bore makes it, with its middle where there is nothing.
    item.parts.push({
      ...item.parts[0],
      id: 'spot',
      name: 'Strong spot 1',
      type: 'modifier',
      mesh: addMesh(shapeMesh('sphere', [20, 20, 20])),
      matrix: placedAt(item, [128, 128, 4]),
      settings: filled(100),
    });
    const project = { ...emptyProject(), ...defaultSetup(schema, catalog), items: [item] };
    const { gcode } = await runSlice(engine, jobFor(project, 'p1', schema, catalog));
    const ring = (from: number, to: number) =>
      covered(gcode!, 4, (x, y) => {
        const far = Math.hypot(x - 128, y - 128);
        return far > from && far < to;
      }) /
      (Math.PI * (to ** 2 - from ** 2));
    expect(ring(0, 5)).toBe(0);
    expect(ring(5, 9.5)).toBeGreaterThan(0.95);
    expect(ring(11, 18)).toBeLessThan(0.3);
  });

  const partOf = (id: string, mesh: Mesh, x = 0, z = 0, type: Part['type'] = 'part'): Part => ({
    id,
    name: id,
    type,
    mesh: addMesh(mesh),
    matrix: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, x, 0, z, 1],
    settings: {},
    paint: {},
  });
  const box = (id: string, size: Vec3, x: number, z: number, type?: Part['type']) =>
    partOf(id, shapeMesh('box', size), x, z, type);

  it('says what hangs in the air, and at which height', async () => {
    const { schema, catalog } = loadCatalog();
    const gallows: Item = {
      id: 'a',
      name: 'Gallows',
      plate: 'p1',
      parts: [box('post', [10, 10, 24], 0, 12), box('arm', [25, 10, 4], 17.5, 22)],
      position: [128, 128, 0],
      rotation: [0, 0, 0, 1],
      scale: [1, 1, 1],
      settings: {},
      printable: true,
    };
    const setup = defaultSetup(schema, catalog);
    const told = async (changes: Record<string, string>) => {
      const process = { ...setup.process, changes };
      const project: Project = { ...emptyProject(), ...setup, process, items: [gallows] };
      const job = jobFor(project, 'p1', schema, catalog);
      const { report, gcode } = await runSlice(engine, job);
      const toolpath = parseGcode(gcode!);
      const { hanging, warnings } = summarize(
        { report, gcode, toolpath, weak: weakPlaces(toolpath, job) } as SliceResult,
        job.config,
      );
      return { hanging, warnings, at: overAir(toolpath) };
    };
    expect(await told({})).toEqual({
      hanging: ['Something on Gallows sticks out with nothing below it, so it will sag.'],
      warnings: [],
      at: [{ height_mm: '20.2', x_mm: expect.any(String), y_mm: expect.any(String) }],
    });
    const [{ x_mm, y_mm }] = (await told({})).at;
    // The arm reaches from 133 to 158 mm, and is 10 mm wide.
    const [x, y] = [x_mm, y_mm].map((v) => v.split(' to ').map(Number));
    expect({ x, y }).toEqual({
      x: [expect.closeTo(133, -0.5), expect.closeTo(157.8, 0)],
      y: [expect.closeTo(123.2, 0), expect.closeTo(132.8, 0)],
    });
    expect((await told({ enable_support: '1' })).hanging).toEqual([]);
  });

  describe('finds what the engine doesn’t say', () => {
    const { schema, catalog } = loadCatalog();
    const setup = defaultSetup(schema, catalog);
    const table = (gap: number) => [
      box('left', [10, 10, 20], -(gap / 2 + 5), 10),
      box('right', [10, 10, 20], gap / 2 + 5, 10),
      box('top', [gap + 20, 10, 4], 0, 22),
    ];
    /** On a foot, with walls that rise by so many degrees. */
    const bowl = (degrees: number) => {
      const up = 15 * Math.tan((degrees * Math.PI) / 180);
      const rings: Array<[number, number]> = [
        [10, 0],
        [10, 3],
        [25, 3 + up],
        [25, 5 + up],
      ];
      return [partOf('bowl', ringMesh(rings, 96))];
    };
    const arm = [box('post', [10, 10, 24], 0, 12), box('arm', [25, 10, 4], 17.5, 22)];
    const ball = (size: number) => [
      partOf('ball', shapeMesh('sphere', [size, size, size]), 0, size / 2),
    ];
    const body = (name: string, parts: Part[], x = 128): Item => ({
      ...itemOf(shapeMesh('box', [1, 1, 1]), { id: name, name, position: [x, 128, 0] }),
      parts,
    });
    const supports = { enable_support: '1' };
    const noBrim = { brim_type: 'no_brim' };
    const told = async (items: Item[], changes: Record<string, string> = {}) => {
      const process = { ...setup.process, changes };
      const project: Project = { ...emptyProject(), ...setup, process, items };
      const job = jobFor(project, 'p1', schema, catalog);
      const { report, gcode } = await runSlice(engine, job);
      const toolpath = parseGcode(gcode!);
      const weak = weakPlaces(toolpath, job, report.stats!.sliceInfo);
      const result = { report, gcode, toolpath, weak } as SliceResult;
      return { ...summarize(result, job.config), where: whereWeak(result) };
    };

    it.each([
      ['a wide bridge', table(40), {}, /^It has a bridge of 40 mm/],
      ['a shallow slope', bowl(17), {}, /^It has a surface that rises so little/],
      ['a ball on a point', ball(40), noBrim, /^It touches the bed with only 11 mm²/],
      [
        'a bridge that supports leave out',
        [...table(40), box('no', [44, 14, 22], 0, 11, 'support_blocker')],
        supports,
        /^It has a bridge of 40 mm/,
      ],
      [
        'an arm that supports leave out',
        [...arm, box('no', [30, 14, 22], 21, 11, 'support_blocker')],
        supports,
        /^Something on It sticks out/,
      ],
    ] as Array<[string, Part[], Record<string, string>, RegExp]>)('like %s', async (...args) => {
      const [, parts, changes, says] = args;
      const { hanging, where } = await told([body('It', parts)], changes);
      expect(hanging[0]).toMatch(says);
      expect(where[0]).toMatchObject({ object: 'It', x_mm: expect.stringMatching(/ to /) });
    });

    it.each([
      ['a short bridge', table(20), {}],
      ['a bridge on supports', table(40), supports],
      ['a steeper slope', bowl(35), {}],
      ['a shallow slope on trees', bowl(17), supports],
      [
        'a shallow slope on straight supports',
        bowl(17),
        { ...supports, support_type: 'normal(auto)' },
      ],
      ['a ball that supports hold', ball(40), supports],
      ['a small ball with a brim', ball(12), {}],
      ['a box', [box('box', [20, 20, 20], 0, 10)], {}],
      ['a thin wall', [box('wall', [60, 1.2, 30], 0, 15)], {}],
    ] as Array<[string, Part[], Record<string, string>]>)('but not %s', async (...args) => {
      const [, parts, changes] = args;
      expect((await told([body('It', parts)], changes)).hanging).toEqual([]);
    });

    it('for each object, and only once', async () => {
      const { hanging, where } = await told([body('Arm', arm, 60), body('Table', table(40), 160)]);
      expect(hanging).toEqual([
        'Something on Arm sticks out with nothing below it, so it will sag.',
        'Table has a bridge of 40 mm with nothing below it, so it will sag.',
      ]);
      expect(where).toHaveLength(2);
      expect(where).toContainEqual({
        what: 'long bridge',
        object: 'Table',
        height_mm: '20.2',
        x_mm: '140 to 180',
        y_mm: '123.2 to 132.8',
      });
    });
  });

  describe('with layers that follow the shape', () => {
    const { schema, catalog } = loadCatalog();
    const setup = defaultSetup(schema, catalog);
    const ball = (id: string, x: number, size: number, settings = {}): Item => ({
      id,
      name: id,
      plate: 'p1',
      parts: [
        {
          id: `${id}1`,
          name: id,
          type: 'part',
          mesh: addMesh(shapeMesh('sphere', [size, size, size])),
          matrix: IDENTITY,
          settings: {},
          paint: {},
        },
      ],
      position: [x, 128, size / 2],
      rotation: [0, 0, 0, 1],
      scale: [1, 1, 1],
      settings,
      printable: true,
    });
    const projectOf = (items: Item[], changes = {}, adaptive = 0.5): Project => ({
      ...emptyProject(),
      ...setup,
      process: { ...setup.process, changes },
      filaments: [setup.filaments[0], { ...setup.filaments[0], color: '#ff0000' }],
      items,
      adaptive,
    });

    it.each([0, 0.3, 0.5, 1])('agrees on where they end, at pace %d', (pace) => {
      const item = ball('a', 128, 16);
      const project = projectOf([item], {}, pace);
      const { config } = jobFor(project, 'p1', schema, catalog);
      const [part] = item.parts;
      const args = { transform: partOnPlate(item, part), config, quality: pace };
      const { result } = tool(engine, 'layer_profile_adaptive', args, [getMesh(part.mesh)]);
      const theirs = layersOf(16, config, (result as { profile: number[] }).profile);
      const ours = endsOf(item, project, schema, catalog);
      expect(ours).toHaveLength(theirs.length);
      ours.forEach((z, i) => {
        expect(z).toBeCloseTo(theirs[i], 3);
      });
    });

    it.each([
      ['alone', [ball('a', 128, 12)], {}],
      ['on trees', [ball('a', 128, 12)], { enable_support: '1', support_type: 'tree(auto)' }],
      ['beside a tower', [ball('a', 100, 12), ball('b', 140, 9, { extruder: '2' })], {}],
    ])('prints them %s', async (_, items, changes) => {
      const project = projectOf(items, changes);
      const job = jobFor(project, 'p1', schema, catalog);
      const { report, gcode } = await runSlice(engine, job);
      expect(report.error).toBeFalsy();
      const printed = [...parseGcode(gcode!).layerZ];
      const wanted = endsOn(project, 'p1', schema, catalog);
      for (const z of wanted) expect(printed.some((p) => Math.abs(p - z) < 2e-3)).toBe(true);
      // Supports may have layers of their own in between.
      if (!('enable_support' in changes)) expect(printed).toHaveLength(wanted.length);
    });
  });
});
