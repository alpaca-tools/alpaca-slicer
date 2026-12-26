/**
 * Shows a change at once: the live engine works out the layers of the shown plate while the exact one is
 * still waiting or busy. It starts with the layer that is looked at.
 */
import { BLOCK, type Handlers, type LiveJob, type Piece, Pool, type Stack } from '@alpaca/live';
import wasmUrl from 'clipper2-wasm/dist/es/clipper2z.wasm?url';
import { getMesh } from '../project/meshes.ts';
import { app, type LiveNumbers, type LiveResult, set, useApp } from '../project/store.ts';
import type { Project } from '../project/types.ts';
import { canUseThreads } from './client.ts';
import { jobKey, printed } from './job.ts';
import { liveJobFor, onlyExact } from './live-job.ts';
import { shownPreview } from './preview.ts';

/** While objects are being moved about, their numbers can wait for a moment. */
const REST_MS = 120;

let pool: Pool | null = null;
/** What the pool is or was busy with. `finish` lets go whoever waits for it. */
let current: { plate: string; key: string; done: Promise<void>; finish: () => void } | null = null;
let timer = 0;

const store = (plate: string, live: LiveResult) =>
  set((s) => ({ live: { ...s.live, [plate]: live } }));

/** Leaves two cores to the page and the graphics. */
const size = () => Math.max(1, Math.min(6, (navigator.hardwareConcurrency || 4) - 2));

async function open(): Promise<Pool> {
  const module = await WebAssembly.compileStreaming(fetch(wasmUrl));
  const make = () =>
    new Worker(new URL('./live-worker.ts', import.meta.url), { type: 'module', name: 'live' });
  return new Pool(make, module, size(), canUseThreads());
}

const meshesOf = (project: Project) => [
  ...new Set(project.items.flatMap((i) => i.parts.map((p) => p.mesh))),
];

/** Shows up in the browser's profiler, and scripts/measure.ts reads it. */
function timed(name: string, start: number) {
  performance.clearMeasures(name);
  performance.measure(name, { start });
}

const focusOf = (layers: number) => Math.min(app().layers.to ?? layers - 1, layers - 1);

function numbersOf(job: LiveJob, stack: Stack, pieces: readonly Piece[]): LiveNumbers {
  const tools = Math.max(1, (job.config.filament_diameter as string[] | undefined)?.length ?? 1);
  const layers = stack.z.length;
  const volume = new Array<number>(tools).fill(0);
  const used = new Uint8Array(layers * tools);
  let seconds = 0;
  for (const p of pieces) {
    for (const s of p.path.layerSeconds) seconds += s;
    p.volume.forEach((v, i) => {
      volume[i % p.tools] += v;
      if (v > 0) used[p.first * tools + i] = 1;
    });
  }
  let changes = 0;
  let last = -1;
  for (let l = 0; l < layers; l++) {
    const here = [...volume.keys()].filter((t) => used[l * tools + t]);
    if (!here.length) continue;
    // Each layer starts with the filament that the last one ended with, if it needs it.
    changes += here.length - (last < 0 || here.includes(last) ? 1 : 0);
    last = here.filter((t) => t !== last).pop() ?? last;
  }
  const supports = pieces.some((p) => p.support && p.volume.some((v) => v > 0));
  return { seconds, layers, height: stack.z[layers - 1] ?? 0, volume, changes, supports };
}

const same = (a: ArrayLike<number>, b: ArrayLike<number>) => {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (Math.abs(a[i] - b[i]) > 1e-4) return false;
  return true;
};

function run() {
  clearTimeout(timer);
  timer = 0;
  const { project, plate, schema, catalog } = app();
  if (!pool || !schema || !catalog) return;
  const key = jobKey(project, plate);
  if (current?.plate === plate && current.key === key) return;
  current?.finish();
  current = null;
  const old = app().live[plate];
  if (!printed(project, plate).length) {
    pool.stop();
    if (old) set((s) => ({ live: { ...s.live, [plate]: undefined } }));
    return;
  }

  const start = performance.now();
  const job = liveJobFor(project, plate, schema, catalog);
  const missing = onlyExact(project, plate, job.config);
  let stack: Stack;
  /** In printing order: supports come before the layers that they belong to. */
  const props: Array<Piece | undefined> = [];
  const pieces: Array<Piece | undefined> = [];
  const add = (p: Piece) => {
    (p.support ? props : pieces)[p.first / BLOCK] = p;
  };
  const all = () => [...props, ...pieces].filter((p) => !!p);
  let frame = 0;
  let begun = false;
  let finish = () => {};
  const done = new Promise<void>((resolve) => {
    finish = resolve;
  });
  const show = (numbers: LiveNumbers | null) => {
    if (frame) cancelAnimationFrame(frame);
    frame = 0;
    store(plate, {
      key,
      preview: { z: stack.z, pieces: all() },
      // The old numbers stay until the new ones are complete.
      numbers: numbers ?? app().live[plate]?.numbers ?? null,
      counted: numbers ? key : (app().live[plate]?.counted ?? ''),
      missing,
    });
  };
  const on: Handlers = {
    piece(piece) {
      const focus = focusOf(stack.z.length) - piece.first;
      if (focus >= 0 && focus < BLOCK && !piece.support) timed('live first', start);
      if (!begun) {
        begun = true;
        // What is there already stays until its turn comes, as long as the layers are the same ones.
        if (old && same(old.preview.z, stack.z))
          for (const p of old.preview.pieces as Piece[]) if (!p.support || stack.supports) add(p);
      }
      add(piece);
      frame ||= requestAnimationFrame(() => show(null));
    },
    done() {
      show(numbersOf(job, stack, all()));
      timed('live all', start);
      finish();
    },
    failed(message) {
      console.warn('[live]', message);
      finish();
    },
  };
  current = { plate, key, done, finish };
  const layers = old?.preview.z.length ?? Number.MAX_SAFE_INTEGER;
  stack = pool.slice(job, meshesOf(project), getMesh, focusOf(layers), on);
  pool.focus(focusOf(stack.z.length));
}

/** Resolves when the layers of the shown plate are those of the project as it is now. */
export async function liveSettled(): Promise<void> {
  let last: typeof current;
  do {
    run();
    last = current;
    await last?.done;
  } while (last !== current);
}

/** Keeps the cut at the same height when the layers become thicker or thinner. */
function keepHeight() {
  let z: ArrayLike<number> | null = null;
  let plate = '';
  return () => {
    const s = app();
    const now = shownPreview(s)?.z ?? null;
    if (!now || now === z) return;
    const before = plate === s.plate ? z : null;
    z = now;
    plate = s.plate;
    if (!before || same(before, now)) return;
    const { from, to } = s.layers;
    const at = (i: number) => {
      const height = before[Math.min(i, before.length - 1)];
      let k = 0;
      while (k < now.length - 1 && now[k] < height - 1e-3) k++;
      return k;
    };
    const top = to === null ? null : at(to);
    set({ layers: { from: from ? at(from) : 0, to: top === now.length - 1 ? null : top } });
  };
}

export function startLive() {
  open().then(
    (p) => {
      pool = p;
      run();
    },
    (e: unknown) => console.warn('[live]', e),
  );
  useApp.subscribe(keepHeight());
  useApp.subscribe((s, before) => {
    if (s.layers !== before.layers && pool) {
      const layers = s.live[s.plate]?.preview.z.length;
      if (layers) pool.focus(focusOf(layers));
    }
    if (s.project === before.project && s.plate === before.plate && s.mode === before.mode) return;
    if (s.mode === 'preview' || !s.live[s.plate]) run();
    else {
      clearTimeout(timer);
      timer = self.setTimeout(run, REST_MS);
    }
  });
}
