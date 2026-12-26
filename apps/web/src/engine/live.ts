/**
 * Shows a change at once: the live engine works out the layers of the shown plate while the exact one is
 * still waiting or busy. It starts with the layer that is looked at.
 */

import type { PlateGcode } from '@alpaca/formats';
import { BLOCK, type Handlers, type LiveJob, type Piece, Pool, type Stack } from '@alpaca/live';
import wasmUrl from 'clipper2-wasm/dist/es/clipper2z.wasm?url';
import { eventsOn, filamentAt, heeded, inTurn } from '../project/events.ts';
import { filamentsIn } from '../project/filaments.ts';
import { getMesh } from '../project/meshes.ts';
import { app, type LiveNumbers, type LiveResult, set, useApp } from '../project/store.ts';
import type { Item, Project } from '../project/types.ts';
import { countChanges, isPainted, markUsed, NONE, paintOf } from './changes.ts';
import { canUseThreads } from './client.ts';
import { jobKey, printed } from './job.ts';
import { liveJobFor, onlyExact } from './live-job.ts';
import { shownPreview } from './preview.ts';

/** While objects are being moved about, their numbers can wait for a moment. */
const REST_MS = 120;

let pool: Pool | null = null;
/** What the pool is or was busy with. `finish` lets go whoever waits for it. */
let current: {
  plate: string;
  key: string;
  z: ArrayLike<number>;
  done: Promise<void>;
  finish: () => void;
} | null = null;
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

/** The layer in which something of this height is printed. */
function layerAt(z: ArrayLike<number>, height: number): number {
  let l = 0;
  while (l < z.length - 1 && z[l] < height - 1e-3) l++;
  return l;
}

/** The layer that is looked at. When others are about to take the place of the shown ones, the height counts. */
function focusIn(z: ArrayLike<number>): number {
  const { to } = app().layers;
  const shown = shownPreview()?.z;
  return to === null || !shown?.length
    ? z.length - 1
    : layerAt(z, shown[Math.min(to, shown.length - 1)]);
}

const recolored = new WeakMap<Piece, { key: string; piece: Piece }>();
/**
 * Lines above a change of filament get the new one; the live engine itself knows nothing of heights.
 * `own` is the filament of the objects; supports may have another one, which they keep.
 */
function changed(piece: Piece, z: ArrayLike<number>, changes: PlateGcode[], own: number): Piece {
  const { first, path, tools, volume } = piece;
  const count = path.layerSeconds.length;
  const on = Array.from({ length: count }, (_, l) => filamentAt(changes, z[first + l]));
  if (!on.some(Boolean)) return piece;
  const key = `${own}:${on}`;
  const known = recolored.get(piece);
  if (known?.key === key) return known.piece;
  const next = { ...piece, path: { ...path, tool: path.tool.slice() }, volume: volume.slice() };
  on.forEach((filament, l) => {
    if (!filament || filament > tools || filament === own) return;
    for (let i = path.layerStart[l]; i < path.layerStart[l + 1]; i++)
      if (path.tool[i] === own - 1) next.path.tool[i] = filament - 1;
    next.volume[l * tools + filament - 1] += volume[l * tools + own - 1];
    next.volume[l * tools + own - 1] = 0;
  });
  recolored.set(piece, { key, piece: next });
  return next;
}

function numbersOf(job: LiveJob, items: Item[], { z }: Stack, pieces: Piece[]): LiveNumbers {
  const { config } = job;
  const tools = Math.max(1, (config.filament_diameter as string[] | undefined)?.length ?? 1);
  const volume = new Array<number>(tools).fill(0);
  const used = new Uint8Array(z.length * tools);
  // One after the other, objects only change where their own colours do, and between them. There is no
  // prime tower then.
  const single = inTurn(config) && items.length > 1;
  const painted = single || items.some(isPainted);
  let seconds = 0;
  for (const p of pieces) {
    for (const s of p.path.layerSeconds) seconds += s;
    p.volume.forEach((v, i) => {
      volume[i % p.tools] += v;
      if (v > 0 && (!painted || p.support)) used[p.first * tools + i] = 1;
    });
  }
  let order = used;
  if (single) order = new Uint8Array(used.length * items.length);
  if (painted)
    items.forEach((item, i) => {
      markUsed(single ? order.subarray(i * used.length) : used, tools, item, z, config);
    });
  const changes = tools > 1 ? countChanges(order, tools, config) : NONE;
  return {
    seconds,
    layers: z.length,
    height: z[z.length - 1] ?? 0,
    volume,
    changes: { ...changes, ...(single && { tower: 0, built: [] }), paint: paintOf(items) },
    supports: pieces.some((p) => p.support && p.volume.some((v) => v > 0)),
  };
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
  const items = printed(project, plate);
  if (!items.length) {
    pool.stop();
    if (old) set((s) => ({ live: { ...s.live, [plate]: undefined } }));
    return;
  }

  const start = performance.now();
  const job = liveJobFor(project, plate, schema, catalog);
  const missing = onlyExact(project, plate, job.config);
  const events = heeded(eventsOn(project, plate), items, job.config);
  const changes = events.filter((e) => e.type === 'tool_change');
  const [own = 1] = filamentsIn(items, job.config);
  let stack: Stack;
  /** In printing order: supports come before the layers that they belong to. */
  const props: Array<Piece | undefined> = [];
  const pieces: Array<Piece | undefined> = [];
  const add = (p: Piece) => {
    const lines = changes.length ? changed(p, stack.z, changes, own) : p;
    (p.support ? props : pieces)[p.first / BLOCK] = lines;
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
      const focus = focusIn(stack.z) - piece.first;
      if (focus >= 0 && focus < BLOCK && !piece.support) timed('live first', start);
      if (!begun) {
        begun = true;
        // What is there already stays until its turn comes, as long as the layers are the same ones.
        if (old && same(old.preview.z, stack.z))
          for (const p of old.preview.pieces as Piece[])
            if (!p.support || stack.supports) (p.support ? props : pieces)[p.first / BLOCK] = p;
      }
      add(piece);
      frame ||= requestAnimationFrame(() => show(null));
    },
    done() {
      show(numbersOf(job, items, stack, all()));
      timed('live all', start);
      finish();
    },
    failed(message) {
      console.warn('[live]', message);
      finish();
    },
  };
  stack = pool.slice(job, meshesOf(project), getMesh, focusIn, on);
  current = { plate, key, z: stack.z, done, finish };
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
    const at = (i: number) => layerAt(now, before[Math.min(i, before.length - 1)]);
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
    if (s.layers !== before.layers && current) pool?.focus(focusIn(current.z));
    if (s.project === before.project && s.plate === before.plate && s.mode === before.mode) return;
    if (s.mode === 'preview' || !s.live[s.plate]) run();
    else {
      clearTimeout(timer);
      timer = self.setTimeout(run, REST_MS);
    }
  });
}
