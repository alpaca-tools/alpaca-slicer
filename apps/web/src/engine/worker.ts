/**
 * Hosts one engine and answers its requests one at a time. With threads there is one instance that stays,
 * because starting its thread pool takes a while; without, every slice gets a fresh one.
 */
import { modelSeconds, parseGcode, toolpathBuffers } from '@alpaca/formats';
import { type Weak, weakPlaces } from './air.ts';
import {
  arrange,
  checkVersion,
  type EngineModule,
  EngineStall,
  orient,
  slice,
  tool,
} from './core.ts';
import { guessPreparation, shiftByNozzle } from './others.ts';
import type { Init, Reply, Request } from './types.ts';

const scope = self as unknown as DedicatedWorkerGlobalScope;
const reply = (r: Reply, transfer: Transferable[] = []) => scope.postMessage(r, transfer);

type Factory = (options: Record<string, unknown>) => Promise<EngineModule>;

/** Memory never shrinks, so an instance this large is replaced once it is idle. */
const RECYCLE_BYTES = 2560 * 1024 * 1024;
const START_MS = 20_000;
const FIRST_PROGRESS_MS = 45_000;
const PROGRESS_GAP_MS = 180_000;

let init: Init;
let factory: Promise<Factory> | null = null;
let kept: Promise<EngineModule> | null = null;
let onProgress: ((percent: number, message: string) => void) | null = null;
let onCrash: ((e: Error) => void) | null = null;
let progressAt = 0;
let progressSeen = false;
let progressKey = '';

async function instance(): Promise<EngineModule> {
  factory ??= import(/* @vite-ignore */ `${init.base}slicer.mjs`).then((m) => m.default);
  const make = await factory;
  const mod = await make({
    locateFile: (f: string) => init.base + f,
    ...(init.threads ? { mainScriptUrlOrBlob: `${init.base}slicer.mjs` } : {}),
    ...(init.threadCount ? { csThreads: init.threadCount } : {}),
    instantiateWasm: (
      imports: WebAssembly.Imports,
      done: (i: WebAssembly.Instance, m: WebAssembly.Module) => void,
    ) => {
      WebAssembly.instantiate(init.wasm, imports).then((i) => done(i, init.wasm));
      return {};
    },
    getPreloadedPackage: (name: string) =>
      init.data && name.endsWith('.data') ? init.data.slice(0) : undefined,
    print: () => {},
    printErr: (m: string) => m.trim() && console.debug('[engine]', m),
    onAbort: (what: unknown) =>
      onCrash?.(new WebAssembly.RuntimeError(`engine aborted: ${String(what)}`)),
    csProgress: (percent: number, message: string) => {
      const key = `${percent}|${message}`;
      if (message && key !== progressKey) {
        progressKey = key;
        progressAt = performance.now();
        if (percent > 0) progressSeen = true;
      }
      onProgress?.(percent, message);
    },
  });
  checkVersion(mod);
  return mod;
}

/** A worker that fails to load reports a bare event. */
const reason = (e: unknown) =>
  e instanceof Error ? e.message : ((e as ErrorEvent)?.message ?? String((e as Event)?.type ?? e));

function keptInstance(): Promise<EngineModule> {
  if (!kept) {
    // Whatever keeps threads from starting, the client then goes on without them.
    const started = instance().catch((e: unknown) => {
      throw init.threads ? new EngineStall(`threads did not start: ${reason(e)}`) : e;
    });
    let timer = 0;
    const late = new Promise<never>((_, reject) => {
      timer = self.setTimeout(() => reject(new EngineStall('The engine did not start.')), START_MS);
    });
    kept = Promise.race([started, late]).finally(() => clearTimeout(timer));
    kept.catch(() => {
      kept = null;
    });
  }
  return kept;
}

function wait(mod: EngineModule, state: number): Promise<number> {
  return new Promise((resolve, reject) => {
    let settled = false;
    const finish = (error: Error | null, code = 0) => {
      if (settled) return;
      settled = true;
      onCrash = null;
      scope.removeEventListener('error', crashed);
      if (error) reject(error);
      else resolve(code);
    };
    const crashed = (e: ErrorEvent) => {
      e.preventDefault();
      finish(new WebAssembly.RuntimeError(e.message || 'engine thread crashed'));
    };
    scope.addEventListener('error', crashed);
    onCrash = finish;
    progressAt = performance.now();
    progressSeen = false;
    const i = state >>> 2;
    const poll = async () => {
      while (!settled) {
        mod.csSyncHeap?.();
        const heap = mod.HEAP32;
        if (Atomics.load(heap, i)) return finish(null, Atomics.load(heap, i + 1));
        const idle = performance.now() - progressAt;
        if (idle > (progressSeen ? PROGRESS_GAP_MS : FIRST_PROGRESS_MS))
          return finish(new EngineStall('The engine stopped responding.'));
        const w = (Atomics as any).waitAsync?.(heap, i, 0, 500);
        if (w?.async) await w.value;
        else if (!w) await new Promise((r) => setTimeout(r, 10));
      }
    };
    poll().catch(finish);
  });
}

async function handle(q: Request): Promise<void> {
  if (q.type === 'slice') {
    let last = -1;
    onProgress = (percent, message) => {
      if (percent === last && percent < 100) return;
      last = percent;
      reply({ type: 'progress', id: q.id, percent, message });
    };
    const mod = await (init.threads ? keptInstance() : instance());
    try {
      const { gcode, report } = await slice(mod, q.job, init.threads ? wait : undefined);
      if (!report.ok || !gcode) {
        const message = report.error || 'The engine produced no G-code.';
        return reply({ type: 'error', id: q.id, message, report, fatal: false });
      }
      const toolpath = parseGcode(gcode);
      shiftByNozzle(toolpath, q.job.config);
      const { printTimeSec, usage } = report.stats!;
      const { layers } = usage.seconds;
      // The engine knows better than the paths: it has the acceleration, and what happens between lines.
      if (layers.length === toolpath.layerSeconds.length) {
        const model = modelSeconds(gcode);
        const before =
          model === null ? guessPreparation(layers, toolpath.layerSeconds) : printTimeSec - model;
        toolpath.layerSeconds.set(layers);
        toolpath.layerSeconds[0] -= before;
      }
      let weak: Weak[] = [];
      try {
        weak = weakPlaces(toolpath, q.job, report.stats!.sliceInfo);
      } catch (e) {
        // It is only advice, and no reason to lose the slice.
        console.warn('[engine]', e);
      }
      reply({ type: 'slice', id: q.id, gcode, toolpath, report, weak }, [
        gcode.buffer as ArrayBuffer,
        ...toolpathBuffers(toolpath),
      ]);
    } finally {
      onProgress = null;
      if (init.threads) {
        mod.csSyncHeap?.();
        if (mod.HEAPU8.byteLength > RECYCLE_BYTES) {
          kept = null;
          mod.csTerminateThreads?.();
        }
      }
    }
    return;
  }
  const mod = await keptInstance();
  if (q.type === 'orient')
    return reply({ type: 'orient', id: q.id, rotation: orient(mod, q.object) });
  if (q.type === 'arrange')
    return reply({
      type: 'tool',
      id: q.id,
      result: arrange(mod, q.config, q.objects, q.args),
      meshes: [],
    });
  const { result, meshes } = tool(mod, q.op, q.args, q.meshes);
  reply(
    { type: 'tool', id: q.id, result, meshes },
    meshes.flatMap((m) => [m.positions.buffer as ArrayBuffer, m.indices.buffer as ArrayBuffer]),
  );
}

const isCrash = (e: unknown) =>
  e instanceof WebAssembly.RuntimeError ||
  (e instanceof Error && /abort|unreachable|out of bounds|memory access/i.test(e.message));

let queue = Promise.resolve();
scope.onmessage = (event: MessageEvent<Init | Request>) => {
  const q = event.data;
  if (q.type === 'init') {
    init = q;
    return;
  }
  queue = queue.then(() =>
    handle(q).catch((e: unknown) => {
      const stalled = e instanceof EngineStall;
      const fatal = stalled || isCrash(e);
      if (fatal) kept = null;
      const message = reason(e);
      reply({
        type: 'error',
        id: q.id,
        fatal,
        stalled,
        message: fatal ? `The slicing engine crashed (${message}).` : message,
      });
    }),
  );
};
