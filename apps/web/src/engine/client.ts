/**
 * The page's side of the engine. Two workers share one compiled engine: one slices, the other answers
 * quick questions (orient, arrange, cut, paint), so a brush stroke never waits for a slice.
 */
import type { Mesh } from '@alpaca/formats';
import { failureOf } from '../late.ts';
import type {
  Config,
  Init,
  JobObject,
  Lane,
  Reply,
  Request,
  SliceJob,
  SliceReport,
  SliceResult,
} from './types.ts';

export class SliceError extends Error {
  report: SliceReport | null;
  constructor(message: string, report: SliceReport | null = null) {
    super(message);
    this.report = report;
  }
}

export class Cancelled extends Error {
  constructor() {
    super('Cancelled');
  }
}

export const canUseThreads = () =>
  globalThis.crossOriginIsolated === true && typeof SharedArrayBuffer === 'function';

const root = () => new URL(`${import.meta.env.BASE_URL}engine/`, location.href).href;

interface Files {
  base: string;
  threads: boolean;
  wasm: WebAssembly.Module;
  data: ArrayBuffer | null;
}

const files: { [kind in 'mt' | 'st']?: Promise<Files> } = {};
let threadsFailed = false;

async function loadFrom(base: string, threads: boolean): Promise<Files> {
  const [wasm, data] = await Promise.all([
    WebAssembly.compileStreaming(fetch(`${base}slicer.wasm`)),
    fetch(`${base}slicer.data`).then((r) => (r.ok ? r.arrayBuffer() : null)),
  ]);
  return { base, threads, wasm, data };
}

/** Loads and compiles the engine, once. */
async function loadEngine(threads = true): Promise<Files> {
  if (threads && canUseThreads() && !threadsFailed) {
    try {
      files.mt ??= loadFrom(`${root()}mt/`, true);
      return await files.mt;
    } catch (e) {
      console.warn('The multithreaded engine is unavailable:', e);
      threadsFailed = true;
    }
  }
  try {
    files.st ??= loadFrom(`${root()}st/`, false);
    return await files.st;
  } catch (e) {
    files.st = undefined;
    throw new SliceError(
      `The slicing engine could not be loaded. Check your connection and reload the page. (${e instanceof Error ? e.message : e})`,
    );
  }
}

interface Pending {
  resolve(r: Reply): void;
  reject(e: unknown): void;
  progress?(percent: number, message: string): void;
}

class EngineWorker {
  private worker: Promise<Worker> | null = null;
  private pending = new Map<number, Pending>();
  private seq = 0;
  private threaded = false;
  private lane: Lane;
  private threads: boolean;

  constructor(lane: Lane, threads = true) {
    this.lane = lane;
    this.threads = threads;
  }

  start(): Promise<Worker> {
    this.worker ??= loadEngine(this.threads).then((f) => {
      this.threaded = f.threads;
      const w = new Worker(new URL('./worker.ts', import.meta.url), {
        type: 'module',
        name: `engine-${this.lane}`,
      });
      w.onmessage = (e: MessageEvent<Reply>) => {
        const r = e.data;
        const p = this.pending.get(r.id);
        if (r.type === 'progress') return p?.progress?.(r.percent, r.message);
        this.pending.delete(r.id);
        p?.resolve(r);
      };
      w.onerror = (e) => {
        e.preventDefault();
        this.stop(new SliceError(failureOf(e, 'The slicing engine crashed.')));
      };
      const threadCount = this.lane === 'tools' ? 2 : 0;
      w.postMessage({ type: 'init', ...f, threadCount } satisfies Init);
      return w;
    });
    this.worker.catch(() => {
      this.worker = null;
    });
    return this.worker;
  }

  stop(reason: unknown) {
    this.worker?.then((w) => w.terminate()).catch(() => {});
    this.worker = null;
    const waiting = [...this.pending.values()];
    this.pending.clear();
    for (const p of waiting) p.reject(reason);
  }

  async ask(
    request: { type: Request['type'] } & Record<string, unknown>,
    signal?: AbortSignal,
    progress?: Pending['progress'],
  ): Promise<Reply> {
    const w = await this.start();
    const threaded = this.threaded;
    if (signal?.aborted) throw new Cancelled();
    const id = ++this.seq;
    const r = await new Promise<Reply>((resolve, reject) => {
      this.pending.set(id, { resolve, reject, progress });
      // A running slice can't be interrupted from outside, so its worker goes. Compiled code is reused.
      signal?.addEventListener('abort', () => this.pending.has(id) && this.stop(new Cancelled()), {
        once: true,
      });
      w.postMessage({ ...request, id });
    });
    if (r.type !== 'error') return r;
    if (r.fatal) this.stop(new SliceError(r.message));
    if (r.fatal && threaded) {
      // Threads need more memory, and some browsers don't let them start. One thread gets there too.
      console.warn('[engine] Again without threads:', r.message);
      if (r.stalled) threadsFailed = true;
      single ??= new EngineWorker(this.lane, false);
      return single.ask(request, signal, progress);
    }
    throw new SliceError(r.message, r.report ?? null);
  }
}

let single: EngineWorker | null = null;
const lanes = { slice: new EngineWorker('slice'), tools: new EngineWorker('tools') };

/** Loads the engine and has a worker ready for the first plate. */
export const startEngine = () => lanes.slice.start();

export async function sliceJob(
  job: SliceJob,
  signal?: AbortSignal,
  progress?: (percent: number, message: string) => void,
): Promise<SliceResult> {
  const r = await lanes.slice.ask({ type: 'slice', job }, signal, progress);
  if (r.type !== 'slice') throw new SliceError('The engine gave an unexpected answer.');
  return r;
}

export async function orientObject(object: JobObject): Promise<number[]> {
  const r = await lanes.tools.ask({ type: 'orient', object });
  if (r.type !== 'orient') throw new SliceError('The engine gave an unexpected answer.');
  return r.rotation;
}

export async function arrangeObjects(config: Config, objects: JobObject[], args: unknown) {
  const r = await lanes.tools.ask({ type: 'arrange', config, objects, args });
  if (r.type !== 'tool') throw new SliceError('The engine gave an unexpected answer.');
  return r.result;
}

export async function engineTool(op: string, args: unknown, meshes: Mesh[] = []) {
  const r = await lanes.tools.ask({ type: 'tool', op, args, meshes });
  if (r.type !== 'tool') throw new SliceError('The engine gave an unexpected answer.');
  return { result: r.result, meshes: r.meshes };
}
