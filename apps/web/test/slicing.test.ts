import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { IDENTITY } from '@alpaca/formats';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { Schema, SliceJob } from '../src/engine/types.ts';
import { addMesh } from '../src/project/meshes.ts';
import { shapeMesh } from '../src/project/shapes.ts';
import { app, emptyProject, set } from '../src/project/store.ts';
import type { Project } from '../src/project/types.ts';
import { Catalog } from '../src/settings/catalog.ts';

/** Every job waits until it is let go, or called off. */
const { jobs, towers } = vi.hoisted(() => ({
  jobs: [] as Array<{ job: SliceJob; finish(): void }>,
  towers: [] as Array<() => void>,
}));
vi.mock('../src/engine/client.ts', async (original) => {
  const client = await original<typeof import('../src/engine/client.ts')>();
  return {
    ...client,
    startEngine: async () => {},
    sliceJob: (job: SliceJob, signal: AbortSignal) =>
      new Promise((resolve, reject) => {
        jobs.push({ job, finish: () => resolve({ job }) });
        signal.addEventListener('abort', () => reject(new client.Cancelled()));
      }),
  };
});
vi.mock('../src/engine/tower.ts', () => ({
  towerFor: () => new Promise((resolve) => towers.push(() => resolve(null))),
}));
vi.mock('../src/engine/result.ts', () => ({ learn: () => {} }));
vi.stubGlobal('self', globalThis);

const { cancelSlice, slicePlate, startSlicing } = await import('../src/engine/slicing.ts');

const pub = join(import.meta.dirname, '../public');
const read = (path: string) => JSON.parse(readFileSync(join(pub, path), 'utf8'));
const rest = () => new Promise((resolve) => setTimeout(resolve));

/** Written by `npm run engine`. */
describe.skipIf(!existsSync(join(pub, 'engine/schema.json')))('slicing', () => {
  const schema: Schema = read('engine/schema.json');
  const catalog = new Catalog(read('presets/bambu.json'), schema);
  const mesh = addMesh(shapeMesh('box', [10, 10, 10]), 'box');
  /** A box on each of two plates. */
  const project = (walls: string): Project => ({
    ...emptyProject(),
    plates: ['p1', 'p2'].map((id) => ({ ...emptyProject().plates[0], id })),
    items: ['p1', 'p2'].map((plate) => ({
      id: `box on ${plate}`,
      name: plate,
      plate,
      parts: [
        {
          id: `${plate} a`,
          name: 'a',
          type: 'part' as const,
          mesh,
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
    })),
    printer: { preset: 'Bambu Lab A1 0.4 nozzle', changes: {} },
    process: { preset: '0.20mm Standard @BBL A1', changes: { wall_loops: walls } },
    filaments: [{ preset: 'Bambu PLA Basic @BBL A1', changes: {}, color: '#FFFFFF' }],
  });
  const start = () => {
    jobs.length = towers.length = 0;
    set({ schema, catalog, plate: 'p1', results: {}, live: {}, project: project('2') });
  };
  /** Lets go what waits for its tower, and the engine starts with it. */
  const begin = async () => {
    for (const go of towers.splice(0)) go();
    await rest();
  };
  const plates = () => jobs.map(({ job }) => job.objects.map((o) => o.name).join());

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
    const stop = new AbortController();
    const first = slicePlate('p1', stop.signal);
    first.catch(() => {});
    stop.abort();
    const second = slicePlate('p1');
    for (const go of towers) go();
    await expect(first).rejects.toThrow('Cancelled');
    await rest();
    expect(jobs).toHaveLength(1);
    jobs[0].finish();
    expect((await second).exact).toBeTruthy();
    expect(app().job).toBeNull();
  });

  it('gives everyone the project as it is, also when it changes while they wait', async () => {
    start();
    const first = slicePlate('p1');
    set({ project: project('3') });
    const second = slicePlate('p1');
    await begin();
    expect(jobs.map((j) => j.job.config.wall_loops)).toEqual(['3']);
    jobs[0].finish();
    expect((await second).error).toBeNull();
    expect(await first).toBe(await second);
    expect(jobs).toHaveLength(1);
  });

  it('does one plate after the other when several are wanted at once', async () => {
    start();
    const all = [slicePlate('p1'), slicePlate('p2'), slicePlate('p1')];
    await begin();
    expect(plates()).toEqual(['p1']);
    // Turning automatic slicing off is nothing to those who wait.
    cancelSlice();
    jobs[0].finish();
    await rest();
    await begin();
    expect(plates()).toEqual(['p1', 'p2']);
    jobs[1].finish();
    const [a, b, again] = await Promise.all(all);
    expect([a.exact, b.exact, again]).toEqual([{ job: jobs[0].job }, { job: jobs[1].job }, a]);
    expect(app().job).toBeNull();
  });

  it('goes on for the others when one of those who wait is called off', async () => {
    start();
    const [one, two] = [new AbortController(), new AbortController()];
    const first = slicePlate('p1', one.signal);
    const second = slicePlate('p1', two.signal);
    const third = slicePlate('p2', one.signal);
    for (const p of [first, second, third]) p.catch(() => {});
    await begin();
    one.abort();
    await expect(first).rejects.toThrow('Cancelled');
    await expect(third).rejects.toThrow('Cancelled');
    expect(app().job?.plate).toBe('p1');
    two.abort();
    await expect(second).rejects.toThrow('Cancelled');
    // Nobody is left, so the engine is free for something else.
    const next = slicePlate('p2');
    await begin();
    expect(plates()).toEqual(['p1', 'p2']);
    jobs[1].finish();
    expect((await next).error).toBeNull();
  });

  it('says at once that there is nothing on a plate, whatever else is going on', async () => {
    start();
    const { items, ...others } = project('2');
    set({ project: { ...others, items: items.slice(0, 1) } });
    slicePlate('p1').catch(() => {});
    await expect(slicePlate('p2')).rejects.toThrow('nothing to print');
    await begin();
    jobs[0].finish();
    await rest();
  });

  describe('by itself', () => {
    beforeAll(async () => {
      set({ ready: true, autoSlice: true, project: emptyProject() });
      startSlicing();
      await rest();
    });
    afterAll(() => set({ autoSlice: false }));
    const pause = () => new Promise((resolve) => setTimeout(resolve, 750));

    it('starts over for those who wait, as soon as the project rests', async () => {
      start();
      const wanted = slicePlate('p1');
      await begin();
      set({ project: project('3') });
      await begin();
      expect(jobs).toHaveLength(1);
      await pause();
      await begin();
      expect(jobs.map((j) => j.job.config.wall_loops)).toEqual(['2', '3']);
      jobs[1].finish();
      expect((await wanted).exact).toEqual({ job: jobs[1].job });
    });

    it('goes on with the shown plate when an agent takes back that it wants it', async () => {
      start();
      const stop = new AbortController();
      const wanted = slicePlate('p1', stop.signal);
      wanted.catch(() => {});
      await begin();
      stop.abort();
      await expect(wanted).rejects.toThrow('Cancelled');
      expect(app().job?.plate).toBe('p1');
      jobs[0].finish();
      await rest();
      expect(app().results.p1.exact).toEqual({ job: jobs[0].job });
      expect(jobs).toHaveLength(1);
    });

    it('keeps the shown plate up to date, but lets others go first that someone waits for', async () => {
      start();
      const wanted = slicePlate('p2');
      await begin();
      set({ project: { ...app().project, name: 'Another name' } });
      await pause();
      await begin();
      expect(plates()).toEqual(['p2']);
      jobs[0].finish();
      await wanted;
      await pause();
      await begin();
      expect(plates()).toEqual(['p2', 'p1']);
      // Nobody waits for this one, so it gives way.
      const other = { ...app().project, bedType: 'Cool Plate' };
      set({ project: other });
      await pause();
      await begin();
      expect(plates()).toEqual(['p2', 'p1', 'p1']);
      jobs[2].finish();
      await rest();
      expect(app().results.p1.exact).toEqual({ job: jobs[2].job });
    });
  });
});
