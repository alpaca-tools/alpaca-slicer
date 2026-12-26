/** Keeps a result for the shown plate: as soon as the project rests for a moment, it is sliced again. */
import { app, notify, type PlateResult, set, useApp } from '../project/store.ts';
import { Cancelled, loadEngine, SliceError, sliceJob } from './client.ts';
import { jobFor, jobKey, printed } from './job.ts';
import { learn } from './result.ts';
import { towerFor } from './tower.ts';

/** How long the project has to rest before the exact engine starts. */
const PAUSE_MS = 700;

let running: {
  plate: string;
  key: string;
  abort: AbortController;
  done: Promise<PlateResult>;
} | null = null;
let timer = 0;

const store = (plate: string, result: PlateResult) =>
  set((s) => ({ results: { ...s.results, [plate]: result } }));

export function cancelSlice() {
  clearTimeout(timer);
  running?.abort.abort();
}

/** Slices a plate, or returns the result it already has. */
export function slicePlate(plate: string): Promise<PlateResult> {
  clearTimeout(timer);
  const s = app();
  if (!s.schema || !s.catalog) return Promise.reject(new Error('The app is still loading.'));
  if (!printed(s.project, plate).length)
    return Promise.reject(
      new Error('There is nothing to print on this plate. Open a model first.'),
    );
  const key = jobKey(s.project, plate);
  const old = s.results[plate];
  if (old?.key === key && (old.exact || old.error)) return Promise.resolve(old);
  // One that was called off may take a moment to end, so its answer is of no use any more.
  const goes = running && !running.abort.signal.aborted;
  if (goes && running?.plate === plate && running.key === key) return running.done;
  running?.abort.abort();

  const abort = new AbortController();
  const job = jobFor(s.project, plate, s.schema, s.catalog);
  set({ job: { plate, percent: 0, message: '' } });
  const done = towerFor(s.project, plate, s.schema, s.catalog)
    .then((tower) => {
      if (abort.signal.aborted) throw new Cancelled();
      if (tower) {
        job.config.wipe_tower_x = [String(tower.position[0])];
        job.config.wipe_tower_y = [String(tower.position[1])];
      }
      return sliceJob(job, abort.signal, (percent, message) => {
        if (!abort.signal.aborted) set({ job: { plate, percent, message } });
      });
    })
    .then(
      (exact): PlateResult => ({ key, exact, error: null }),
      (e: unknown): PlateResult => {
        if (e instanceof Cancelled || abort.signal.aborted) throw new Cancelled();
        const message = e instanceof Error ? e.message : String(e);
        const report = e instanceof SliceError ? e.report : null;
        return { key, exact: null, error: { message, report } };
      },
    )
    .then((result) => {
      const live = app().live[plate];
      if (result.exact && live?.counted === key)
        learn(live, result.exact, job.config, s.project.printer.preset, plate);
      store(plate, result);
      return result;
    })
    .finally(() => {
      if (running?.abort === abort) {
        running = null;
        set({ job: null });
      }
    });
  running = { plate, key, abort, done };
  return done;
}

let measuring = 0;
/** Keeps the tower that is shown up to date. Soon, but not on every step of a drag. */
function measureTower() {
  clearTimeout(measuring);
  measuring = self.setTimeout(async () => {
    const { project, plate, schema, catalog, engine } = app();
    if (!schema || !catalog || engine !== 'ready') return;
    const tower = printed(project, plate).length
      ? await towerFor(project, plate, schema, catalog).catch(() => null)
      : null;
    const s = app();
    if (s.project === project && s.towers[plate] !== tower)
      set({ towers: { ...s.towers, [plate]: tower } });
  }, 80);
}

function schedule() {
  clearTimeout(timer);
  measureTower();
  const { project, plate, autoSlice, ready, engine } = app();
  if (!ready || !autoSlice || engine !== 'ready') return;
  const key = jobKey(project, plate);
  if (running && (running.plate !== plate || running.key !== key)) running.abort.abort();
  if (!printed(project, plate).length || app().results[plate]?.key === key) return;
  timer = self.setTimeout(() => slicePlate(plate).catch(() => {}), PAUSE_MS);
}

export function startSlicing() {
  loadEngine().then(
    () => {
      set({ engine: 'ready' });
      schedule();
    },
    (e: Error) => {
      set({ engine: 'failed' });
      notify(e.message, { error: true });
    },
  );
  useApp.subscribe((s, before) => {
    if (
      s.project !== before.project ||
      s.plate !== before.plate ||
      s.autoSlice !== before.autoSlice ||
      s.ready !== before.ready
    )
      schedule();
  });
}
