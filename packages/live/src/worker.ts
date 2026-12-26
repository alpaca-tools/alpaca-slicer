/** One of the live engine's workers: takes meshes and jobs, gives back printed layers. */
import { toolpathBuffers } from '@alpaca/formats';
import factory from 'clipper2-wasm/dist/es/clipper2z.js';
import type { FromWorker, ToWorker } from './messages.ts';
import { Slicer } from './slice.ts';

let slicer: Slicer;
let now: Int32Array | null = null;

const say = (message: FromWorker, give: Transferable[] = []) =>
  (self as unknown as Worker).postMessage(message, give);

async function handle(m: ToWorker) {
  if (m.type === 'start') {
    now = m.now;
    slicer = new Slicer(
      await factory({
        instantiateWasm(imports, done) {
          WebAssembly.instantiate(m.module, imports).then((i) => done(i, m.module));
          return {};
        },
      }),
    );
  } else if (m.type === 'mesh') slicer.setMesh(m.id, m.mesh);
  else if (m.type === 'job') {
    slicer.keepMeshes(new Set(m.keep));
    slicer.setJob(m.job);
  } else {
    const stale = () => now !== null && Atomics.load(now, 0) !== m.number;
    const { from, to, support, have } = m;
    const piece = slicer.slice(from, to, { stop: stale, have, support });
    say(
      { type: 'piece', number: m.number, piece },
      piece && piece !== 'same' ? [...toolpathBuffers(piece.path), piece.volume.buffer] : [],
    );
  }
}

// One after the other, also while the engine is still starting.
let last: Promise<void> = Promise.resolve();
self.onmessage = (e: MessageEvent<ToWorker>) => {
  const m = e.data;
  last = last
    .then(() => handle(m))
    .catch((error: unknown) =>
      say({
        type: 'failed',
        number: 'number' in m ? m.number : 0,
        message: error instanceof Error ? error.message : String(error),
      }),
    );
};
