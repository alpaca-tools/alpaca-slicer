/**
 * Spreads a job over several workers. Each of them keeps to its own layers as long as it can, because it
 * remembers what it worked out there: after a change most of that still holds. All start with the layers
 * nearest to the one that is looked at, and whoever is done takes over work from the busiest.
 */
import type { Mesh } from '@alpaca/formats';
import { BLOCK } from './cut.ts';
import type { FromWorker, ToWorker } from './messages.ts';
import type { LiveJob } from './plan.ts';
import { type Piece, type Stack, stackOf } from './slice.ts';

/** Pieces that a worker has in hand, so that it never waits for the page. */
const AHEAD = 2;

export interface Handlers {
  piece(piece: Piece): void;
  done(): void;
  failed(message: string): void;
}

interface Task {
  block: number;
  support: boolean;
}

interface Member {
  worker: Worker;
  meshes: Set<string>;
  /** What is still to be done, the most urgent last. */
  todo: Task[];
  /** What it has in hand, in this order. */
  sent: Task[];
  /** It didn't load, so there has to be another one before the next job. */
  absent?: boolean;
}

interface Run {
  job: LiveJob;
  keep: string[];
  layers: number;
  /** Pieces that are not back yet. */
  left: number;
  focus: number;
  on: Handlers;
}

export class Pool {
  private members: Member[];
  private make: () => Worker;
  private module: WebAssembly.Module;
  private shared: boolean;
  private now: Int32Array | null;
  private meshes = new Map<string, Mesh>();
  /** Which worker did a block last, and what came out. Supports are all done by the first one. */
  private owner: number[] = [];
  private pieces: Array<Piece | undefined> = [];
  private props: Array<Piece | undefined> = [];
  private number = 0;
  private run: Run | null = null;

  constructor(make: () => Worker, module: WebAssembly.Module, size: number, shared: boolean) {
    this.make = make;
    this.module = module;
    this.shared = shared;
    this.now = shared ? new Int32Array(new SharedArrayBuffer(4)) : null;
    this.members = Array.from({ length: size }, (_, i) => this.start(i));
  }

  private start(index: number): Member {
    const worker = this.make();
    const member: Member = { worker, meshes: new Set(), todo: [], sent: [] };
    worker.onmessage = (e: MessageEvent<FromWorker>) => this.hear(index, member, e.data);
    worker.onerror = (e) => {
      e.preventDefault();
      // There are no words for a file that doesn't load. It wouldn't at once again either.
      this.fail(index, e.message || 'A worker of the live engine doesn’t load.', !!e.message);
    };
    this.tell(member, { type: 'start', module: this.module, now: this.now });
    return member;
  }

  private tell(member: Member, message: ToWorker) {
    member.worker.postMessage(message);
  }

  /** Meshes are handed over once; where memory can be shared, all workers read the same copy. */
  private meshFor(id: string, meshOf: (id: string) => Mesh): Mesh {
    let mesh = this.meshes.get(id);
    if (!mesh) {
      const { positions, indices } = meshOf(id);
      if (this.shared) {
        mesh = {
          positions: new Float32Array(new SharedArrayBuffer(positions.byteLength)),
          indices: new Uint32Array(new SharedArrayBuffer(indices.byteLength)),
        };
        mesh.positions.set(positions);
        mesh.indices.set(indices);
      } else mesh = { positions, indices };
      this.meshes.set(id, mesh);
    }
    return mesh;
  }

  /**
   * Starts a job; the one before is dropped. Returns its layers, before any of the handlers is called.
   * `keep` names the project's meshes, and `focusIn` the layer that is looked at. What didn't change since
   * the last job comes back as the very same piece.
   */
  slice(
    job: LiveJob,
    keep: string[],
    meshOf: (id: string) => Mesh,
    focusIn: (z: ArrayLike<number>) => number,
    on: Handlers,
  ): Stack {
    this.stop();
    const stack = stackOf(job);
    const layers = stack.z.length;
    const blocks = Math.ceil(layers / BLOCK);
    const kept = new Set(keep);
    for (const id of this.meshes.keys()) if (!kept.has(id)) this.meshes.delete(id);
    const used = new Set(job.objects.flatMap((o) => o.parts.map((p) => p.mesh)));
    this.members = this.members.map((m, i) => (m.absent ? this.start(i) : m));
    for (const m of this.members) {
      for (const id of m.meshes) if (!kept.has(id)) m.meshes.delete(id);
      for (const id of used) {
        if (m.meshes.has(id)) continue;
        m.meshes.add(id);
        this.tell(m, { type: 'mesh', id, mesh: this.meshFor(id, meshOf) });
      }
      this.tell(m, { type: 'job', number: this.number, job, keep });
      m.sent = [];
      m.todo = [];
    }
    const { supports } = stack;
    const left = supports ? 2 * blocks : blocks;
    this.run = { job, keep, layers, left, focus: focusIn(stack.z), on };
    const size = this.members.length;
    this.owner.length = Math.min(this.owner.length, blocks);
    this.pieces.length = Math.min(this.pieces.length, blocks);
    this.props.length = supports ? Math.min(this.props.length, blocks) : 0;
    for (let block = 0; block < blocks; block++) {
      this.owner[block] ??= Math.floor((block * size) / blocks);
      this.members[this.owner[block]].todo.push({ block, support: false });
      if (supports) this.members[0].todo.push({ block, support: true });
    }
    this.sort();
    for (let i = 0; i < size; i++) this.feed(i);
    // Too flat for a single layer.
    if (!blocks) queueMicrotask(() => this.finish(on));
    return stack;
  }

  /** The layer that is looked at has changed. */
  focus(layer: number) {
    if (!this.run || this.run.focus === layer) return;
    this.run.focus = layer;
    this.sort();
  }

  /** The nearest blocks come last, because they are taken from there; supports follow their block. */
  private sort() {
    const at = (this.run!.focus - (BLOCK - 1) / 2) / BLOCK;
    const rank = (t: Task) => Math.abs(t.block - at) + (t.support ? 0.5 : 0);
    for (const m of this.members) m.todo.sort((a, b) => rank(b) - rank(a));
  }

  private feed(index: number) {
    const { run } = this;
    const m = this.members[index];
    while (run && m.sent.length < AHEAD) {
      if (!m.todo.length) this.steal(index);
      const task = m.todo.pop();
      if (!task) return;
      m.sent.push(task);
      const { block, support } = task;
      if (!support && this.owner[block] !== index) {
        this.owner[block] = index;
        this.pieces[block] = undefined;
      }
      const from = block * BLOCK;
      const to = Math.min(run.layers, from + BLOCK);
      const have = (support ? this.props : this.pieces)[block]?.mark;
      this.tell(m, { type: 'layers', number: this.number, from, to, support, have });
    }
  }

  /** Takes over the less urgent half of the blocks that the busiest worker has left. */
  private steal(index: number) {
    const lists = this.members.map((m) => m.todo.filter((t) => !t.support));
    const most = lists.reduce((best, l, i) => (l.length > lists[best].length ? i : best), 0);
    const taken = new Set(lists[most].slice(0, Math.ceil(lists[most].length / 2)));
    const busiest = this.members[most];
    busiest.todo = busiest.todo.filter((t) => !taken.has(t));
    this.members[index].todo = [...taken];
  }

  private hear(index: number, member: Member, m: FromWorker) {
    const { run } = this;
    if (this.members[index] !== member || m.number !== this.number || !run) return;
    if (m.type === 'failed') return this.fail(index, m.message);
    if (!m.piece) return;
    const { block, support } = member.sent.shift()!;
    const list = support ? this.props : this.pieces;
    if (m.piece !== 'same') list[block] = m.piece;
    run.left--;
    this.feed(index);
    run.on.piece(list[block]!);
    if (!run.left) this.finish(run.on);
  }

  private finish(on: Handlers) {
    if (this.run?.on !== on) return;
    this.run = null;
    on.done();
  }

  /** After a failure the engine's memory can't be trusted, so the worker goes. */
  private fail(index: number, message: string, again = true) {
    const { run } = this;
    const member = this.members[index];
    member.worker.terminate();
    if (again) this.members[index] = this.start(index);
    else member.absent = true;
    this.pieces = [];
    this.props = [];
    this.stop();
    run?.on.failed(message);
  }

  /** Drops the current job. */
  stop() {
    this.number++;
    if (this.now) Atomics.store(this.now, 0, this.number);
    this.run = null;
  }
}
