import { beforeAll, describe, expect, it } from 'vitest';
import {
  defaultSetup,
  hasEngine,
  loadCatalog,
  loadEngine,
  runSlice,
} from '../../../scripts/node-engine.ts';
import type { EngineModule } from '../src/engine/core.ts';
import { jobFor } from '../src/engine/job.ts';
import { addMesh } from '../src/project/meshes.ts';
import { shapeMesh } from '../src/project/shapes.ts';
import { emptyProject } from '../src/project/store.ts';
import type { Item, Project } from '../src/project/types.ts';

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
});
