import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { IDENTITY } from '@alpaca/formats';
import { describe, expect, it, vi } from 'vitest';
import type { Schema, SliceJob } from '../src/engine/types.ts';
import { addMesh } from '../src/project/meshes.ts';
import { shapeMesh } from '../src/project/shapes.ts';
import { app, emptyProject, set } from '../src/project/store.ts';
import type { Project } from '../src/project/types.ts';
import { Catalog } from '../src/settings/catalog.ts';

/** Every job waits until it is let go. */
const { jobs, towers } = vi.hoisted(() => ({
  jobs: [] as Array<{ job: SliceJob; finish(): void }>,
  towers: [] as Array<() => void>,
}));
vi.mock('../src/engine/client.ts', async (original) => ({
  ...(await original<typeof import('../src/engine/client.ts')>()),
  sliceJob: (job: SliceJob) =>
    new Promise((resolve) => {
      jobs.push({ job, finish: () => resolve({ job }) });
    }),
}));
vi.mock('../src/engine/tower.ts', () => ({
  towerFor: () => new Promise((resolve) => towers.push(() => resolve(null))),
}));
vi.mock('../src/engine/result.ts', () => ({ learn: () => {} }));

const { cancelSlice, slicePlate } = await import('../src/engine/slicing.ts');

const pub = join(import.meta.dirname, '../public');
const read = (path: string) => JSON.parse(readFileSync(join(pub, path), 'utf8'));
const rest = () => new Promise((resolve) => setTimeout(resolve));

/** Written by `npm run engine`. */
describe.skipIf(!existsSync(join(pub, 'engine/schema.json')))('slicing', () => {
  const schema: Schema = read('engine/schema.json');
  const catalog = new Catalog(read('presets/bambu.json'), schema);
  const project = (walls: string): Project => ({
    ...emptyProject(),
    items: [
      {
        id: 'a',
        name: 'a',
        plate: 'p1',
        parts: [
          {
            id: 'a1',
            name: 'a',
            type: 'part',
            mesh: addMesh(shapeMesh('box', [10, 10, 10]), 'box'),
            matrix: IDENTITY,
            settings: {},
            paint: {},
          },
        ],
        position: [100, 100, 5],
        rotation: [0, 0, 0, 1],
        scale: [1, 1, 1],
        settings: {},
        printable: true,
      },
    ],
    printer: { preset: 'Bambu Lab A1 0.4 nozzle', changes: {} },
    process: { preset: '0.20mm Standard @BBL A1', changes: { wall_loops: walls } },
    filaments: [{ preset: 'Bambu PLA Basic @BBL A1', changes: {}, color: '#FFFFFF' }],
  });
  const start = () => {
    jobs.length = towers.length = 0;
    set({ schema, catalog, plate: 'p1', results: {}, live: {}, project: project('2') });
  };

  it('answers everyone who asks for the same with one run', async () => {
    start();
    const both = [slicePlate('p1'), slicePlate('p1')];
    for (const go of towers) go();
    await rest();
    expect(jobs).toHaveLength(1);
    jobs[0].finish();
    const [a, b] = await Promise.all(both);
    expect(a).toBe(b);
    // The result stays until something changes.
    expect(await slicePlate('p1')).toBe(app().results.p1);
    expect(jobs).toHaveLength(1);
  });

  it('starts anew when a run for the same was called off and has not ended yet', async () => {
    start();
    const first = slicePlate('p1');
    cancelSlice();
    const second = slicePlate('p1');
    for (const go of towers) go();
    await expect(first).rejects.toThrow('Cancelled');
    await rest();
    expect(jobs).toHaveLength(1);
    jobs[0].finish();
    expect((await second).exact).toBeTruthy();
    expect(app().job).toBeNull();
  });

  it('drops a run once something else is wanted', async () => {
    start();
    const first = slicePlate('p1');
    set({ project: project('3') });
    const second = slicePlate('p1');
    for (const go of towers) go();
    await expect(first).rejects.toThrow('Cancelled');
    await rest();
    expect(jobs.map((j) => j.job.config.wall_loops)).toEqual(['3']);
    jobs[0].finish();
    expect((await second).error).toBeNull();
  });
});
