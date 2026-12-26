import type { Mesh, Toolpath } from '@alpaca/formats';
import { beforeEach, describe, expect, it } from 'vitest';
import {
  BLOCK,
  type LiveJob,
  type LiveObject,
  type Piece,
  Pool,
  type Values,
} from '../src/index.ts';
import type { FromWorker, ToWorker } from '../src/messages.ts';
import { A1, UNMOVED } from './helpers.ts';

type Layers = Extract<ToWorker, { type: 'layers' }>;

/** Notes what it is told and answers when it is asked to. */
class FakeWorker {
  onmessage: (e: { data: FromWorker }) => void = () => {};
  onerror: (e: { message: string; preventDefault(): void }) => void = () => {};
  heard: ToWorker[] = [];
  asked: Layers[] = [];
  gone = false;

  postMessage(m: ToWorker) {
    this.heard.push(m);
    if (m.type === 'layers') this.asked.push(m);
  }

  terminate() {
    this.gone = true;
  }

  /** Hands over what it was asked for first. */
  answer(mark = 'new') {
    const { number, from, support, have } = this.asked.shift()!;
    const piece: Piece | 'same' =
      have === mark
        ? 'same'
        : {
            first: from,
            path: {} as Toolpath,
            tools: 1,
            volume: new Float64Array(1),
            mark,
            support,
          };
    this.onmessage({ data: { type: 'piece', number, piece } });
  }
}

const cube: Mesh = { positions: new Float32Array(9), indices: new Uint32Array(3) };
const object = (height: number): LiveObject => ({
  parts: [{ type: 'part', mesh: 'cube', matrix: UNMOVED, config: {} }],
  config: {},
  min: [-5, -5, 0],
  max: [5, 5, height],
  at: [[0, 0]],
});
const job = (blocks: number, config: Values = {}): LiveJob => ({
  config: { ...A1, ...config },
  objects: [object(blocks * BLOCK * 0.2)],
});

describe('the pool', () => {
  let workers: FakeWorker[];
  let log: string[];
  let pieces: Piece[];
  let pool: Pool;
  const on = {
    piece: (p: Piece) => {
      pieces.push(p);
      log.push(`${p.support ? 's' : 'p'}${p.first / BLOCK}`);
    },
    done: () => log.push('done'),
    failed: (message: string) => log.push(`failed: ${message}`),
  };
  const open = (size: number, shared = false) => {
    workers = [];
    log = [];
    pieces = [];
    const make = () => {
      const w = new FakeWorker();
      workers.push(w);
      return w as unknown as Worker;
    };
    pool = new Pool(make, {} as WebAssembly.Module, size, shared);
  };
  const slice = (j: LiveJob, focus: number | ((z: ArrayLike<number>) => number) = 0) => {
    const focusIn = typeof focus === 'number' ? () => focus : focus;
    return pool.slice(j, ['cube'], () => cube, focusIn, on);
  };
  /** Lets the workers take turns until nothing is left to do. */
  const work = (mark?: string) => {
    for (let busy = true; busy; ) {
      busy = false;
      for (const w of workers) {
        if (w.gone || !w.asked.length) continue;
        w.answer(mark);
        busy = true;
      }
    }
  };
  const blocksAsked = (w: FakeWorker) => w.asked.map((m) => m.from / BLOCK);

  beforeEach(() => open(2));

  it('answers every block once and then says that it is done', () => {
    const { z } = slice(job(7));
    expect(z).toHaveLength(56);
    work();
    expect(log.pop()).toBe('done');
    expect(log.sort()).toEqual(['p0', 'p1', 'p2', 'p3', 'p4', 'p5', 'p6']);
  });

  it('begins next to the layer that is looked at', () => {
    slice(job(8), 5 * BLOCK + 3);
    expect(workers.map(blocksAsked)).toEqual([
      [3, 2],
      [5, 4],
    ]);
    pool.focus(0);
    workers[0].answer();
    expect(blocksAsked(workers[0])).toEqual([2, 0]);
  });

  it('finds that layer among the new ones, of which there may be more or fewer', () => {
    slice(job(8), (z) => z.length - 1);
    expect(workers.map((w) => blocksAsked(w)[0])).toEqual([3, 7]);
    slice(job(6), (z) => z.length - 1);
    expect(workers.map((w) => blocksAsked(w).at(-2))).toEqual([3, 5]);
  });

  it('gives work to whoever has none left', () => {
    slice(job(8));
    const [quick, slow] = workers;
    while (quick.asked.length) quick.answer();
    // The slow one keeps only the two blocks that it has in hand.
    expect(log).toHaveLength(6);
    expect(blocksAsked(slow)).toEqual([4, 5]);
    work();
    expect(log.pop()).toBe('done');
    expect(new Set(log).size).toBe(8);
  });

  it('hands back the very same piece where nothing changed', () => {
    slice(job(4));
    work('a');
    const before = [...pieces].sort((a, b) => a.first - b.first);
    pieces = [];
    slice(job(4, { wall_loops: '3' }));
    work('a');
    const after = [...pieces].sort((a, b) => a.first - b.first);
    expect(after).toHaveLength(4);
    after.forEach((p, i) => {
      expect(p).toBe(before[i]);
    });
  });

  it('does not ask a worker for changes to what another one made', () => {
    slice(job(8));
    const [quick, slow] = workers;
    while (quick.asked.length) quick.answer('q');
    work('s');
    slice(job(8));
    // Blocks 6 and 7 went over to the quick one, which made them itself.
    for (const m of [...quick.asked]) expect(m.have).toBe('q');
    for (const m of [...slow.asked]) expect(m.have).toBe('s');
  });

  it('keeps supports together and shows them after their layers', () => {
    const { supports } = slice(job(4, { enable_support: '1' }));
    expect(supports).toBe(true);
    const [first, second] = workers;
    while (second.asked.length) second.answer();
    // Even without anything to do the second one leaves the supports alone.
    expect(log.filter((l) => l.startsWith('s'))).toEqual([]);
    expect(second.heard.some((m) => m.type === 'layers' && m.support)).toBe(false);
    work();
    expect(first.heard.filter((m) => m.type === 'layers' && m.support)).toHaveLength(4);
    expect(log.pop()).toBe('done');
    expect(log).toHaveLength(8);
    expect(log.indexOf('p0')).toBeLessThan(log.indexOf('s0'));
  });

  it('drops a job when the next one comes', () => {
    slice(job(4));
    const old = workers.map((w) => w.asked.splice(0));
    slice(job(2));
    for (const [i, w] of workers.entries()) {
      const { number } = old[i][0];
      const late = { first: 0, mark: 'late', support: false } as Piece;
      w.onmessage({ data: { type: 'piece', number, piece: late } });
    }
    expect(log).toEqual([]);
    work();
    expect(log.sort()).toEqual(['done', 'p0', 'p1']);
  });

  it('is also done when there is no layer at all', async () => {
    const flat = job(1);
    flat.objects[0].max[2] = 0;
    expect(slice(flat).z).toHaveLength(0);
    expect(log).toEqual([]);
    await Promise.resolve();
    expect(log).toEqual(['done']);
  });

  it('starts over with a new worker after a crash', () => {
    slice(job(4));
    workers[1].onerror({ message: 'out of memory', preventDefault() {} });
    expect(log).toEqual(['failed: out of memory']);
    expect(workers[1].gone).toBe(true);
    expect(workers).toHaveLength(3);
    log = [];
    slice(job(4));
    // The new one doesn't know the mesh yet.
    expect(workers[2].heard.map((m) => m.type).slice(0, 3)).toEqual(['start', 'mesh', 'job']);
    work();
    expect(log.pop()).toBe('done');
    expect(log).toHaveLength(4);
  });

  it('tries again with the next job, and no sooner, when a worker doesn’t load', () => {
    slice(job(4));
    for (const w of workers) w.onerror({ message: '', preventDefault() {} });
    expect(log).toEqual(['failed: A worker of the live engine doesn’t load.']);
    expect(workers).toHaveLength(2);
    log = [];
    slice(job(4));
    expect(workers).toHaveLength(4);
    workers.splice(0, 2);
    work();
    expect(log.pop()).toBe('done');
    expect(log).toHaveLength(4);
  });

  it('hands over each mesh once and forgets those that are gone', () => {
    slice(job(2));
    slice(job(2));
    const meshes = () => workers[0].heard.filter((m) => m.type === 'mesh');
    expect(meshes()).toHaveLength(1);
    pool.slice(
      { config: A1, objects: [] },
      [],
      () => cube,
      () => 0,
      on,
    );
    slice(job(2));
    expect(meshes()).toHaveLength(2);
  });

  it('lets all workers read the same copy where memory can be shared', () => {
    open(2, true);
    slice(job(2));
    const [a, b] = workers.map((w) => w.heard.find((m) => m.type === 'mesh'));
    expect(a!.mesh.positions.buffer).toBeInstanceOf(SharedArrayBuffer);
    expect(a!.mesh).toBe(b!.mesh);
    const start = workers[0].heard[0];
    const now = start.type === 'start' ? start.now! : null;
    const { number } = workers[0].asked[0];
    expect(now![0]).toBe(number);
    pool.stop();
    expect(now![0]).not.toBe(number);
  });
});
